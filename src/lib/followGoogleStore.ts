import { withOptionalColumns } from '@/lib/optionalColumns';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { getResend } from '@/lib/resend';
import { EMAIL_FROM, CONTACT_EMAIL } from '@/lib/emailTemplates';
import { SITE_URL } from '@/practice.config';
import { localDublinToUtcIso } from '@/lib/dateUtils';
import { moveReminderDay } from '@/lib/reminderReset';
import { promptLabel } from '@/lib/paymentPrompts';
import { escapeHtml } from '@/lib/sanitise';
import {
  undoneMarks, cancelledInWindow, followedCancelledIds, followedLine, UNDO_DAYS, MAX_CANCEL_PER_RUN, MAX_CANCEL_PER_DAY, MAX_ADDED_PER_DAY, MAX_MOVED_PER_DAY, MAX_GOOGLE_DELETES_PER_DAY,
  type FollowStore, type FollowSession, type FollowSeries, type FollowClient, type FollowedChangeRow, type NewFollowedChange,
  type NewSessionRow, type SeriesPatch, type SessionRef,
} from '@/lib/followGoogle';

// The production FollowStore (src/lib/followGoogle.ts) on Supabase, plus the
// "held back" alert. Every session write is conditional on the status it
// expects, so a change made in the app meanwhile always wins.

const TABLE = 'calendar_followed_changes';
const COLS = 'id, client_id, session_date, status, gcal_event_id, session_format, location, fee, format_confirmed, payment_status';
// Optional columns (migrations sessions_cancellations / sessions_deleted_at):
// read when they exist, never required.
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
let newKindsOk = false;
const LIMIT = 2000;
const DAY = 86_400_000;

export const supabaseFollowStore: FollowStore = {
  async ready() {
    const { error } = await supabaseAdmin.from(TABLE).select('id').limit(1);
    if (error) console.warn('[followGoogle] calendar_followed_changes not readable (migration not applied?):', dbError(error).message);
    return !error;
  },

  async loadInput(now) {
    const [{ data: sessions, error: e1 }, { data: series, error: e2 }, { data: changes, error: e3 }] = await Promise.all([
      supabaseAdmin.from('sessions').select(COLS)
        .eq('status', 'scheduled').gt('session_date', now.toISOString()).not('gcal_event_id', 'is', null)
        .order('session_date').limit(LIMIT),
      // '*' so change_lock_until is read once its migration is applied, and
      // nothing breaks before.
      supabaseAdmin.from('session_series').select('*').eq('active', true),
      supabaseAdmin.from(TABLE).select('kind, session_id, series_id, before, after, undone_at')
        .not('undone_at', 'is', null).gte('applied_at', new Date(now.getTime() - 30 * DAY).toISOString()),
    ]);
    // Any read failing → no action (a missing series row would make a series
    // look like a plain repeat).
    if (e1 || e2 || e3 || !sessions || !series || !changes) return null;
    const loadedWide = await loadWide(now);
    if (!loadedWide) return null;
    const { rows: wide, columns } = loadedWide;
    // The scheduled-with-a-link rows and the client history carry the optional
    // columns too (updated_at above all: without it no move could ever fire).
    const extras = new Map(wide.map(w => [w.id, w]));
    const withExtras = (rows: FollowSession[]) => rows.map(r => ({ ...r, ...(extras.get(r.id) ?? {}) }));
    const { data: clients, error: e4 } = await supabaseAdmin.from('clients').select('id, full_name, session_fee').eq('status', 'active');
    const since = new Date(now.getTime() - 60 * DAY).toISOString();
    const { data: live, error: e5 } = await supabaseAdmin.from(TABLE).select('kind, session_id, before, undone_at')
      .in('kind', ['cancelled_occurrence', 'series_ended', 'interval_changed']).is('undone_at', null).gte('applied_at', since);
    if (e4 || e5 || !clients || !live) return null;
    if (sessions.length >= LIMIT) return null;                 // too many to judge safely
    const activeSeries = series as FollowSeries[];
    const clientIds = [...new Set(activeSeries.map(s => s.client_id))];
    let clientSessions: FollowSession[] = [];
    if (clientIds.length) {
      const { data, error } = await supabaseAdmin.from('sessions').select(COLS)
        .in('client_id', clientIds).gte('session_date', new Date(now.getTime() - 4 * DAY).toISOString()).limit(LIMIT * 2);
      if (error || !data || data.length >= LIMIT * 2) return null;
      clientSessions = data as FollowSession[];
    }
    return {
      sessions: withExtras(sessions as FollowSession[]),
      clientSessions: withExtras(clientSessions),
      series: activeSeries,
      undone: undoneMarks(changes as FollowedChangeRow[]),
      clients: clients as FollowClient[],
      allSessions: wide,
      columns,
      followedCancelled: followedCancelledIds(live as FollowedChangeRow[]),
    };
  },

  async newKindsReady() {
    if (newKindsOk) return true;
    // Probe without writing a row: a CHECK constraint is evaluated before the
    // foreign key, so an unknown kind fails with 23514 and a known kind fails
    // with 23503 (no such client). Never inserts.
    const { error } = await supabaseAdmin.from(TABLE).insert({ client_id: ZERO_UUID, kind: 'added', before: {}, after: {} });
    const code = (error as { code?: string } | null)?.code;
    newKindsOk = code === '23503';
    if (!newKindsOk) console.warn('[followGoogle] calendar_followed_kinds migration not applied: moves, additions and reinstatements are paused');
    return newKindsOk;
  },

  async moveSession(id, to, expect) {
    // Never a paid or refunded session, never one "booked by mistake" (deleted_at is optional).
    const run = (withDeleted: boolean) => {
      let q = supabaseAdmin.from('sessions').update(to).eq('id', id).eq('status', 'scheduled').eq('payment_status', 'unpaid').eq('session_date', expect.session_date);
      q = expect.gcal_event_id === null ? q.is('gcal_event_id', null) : q.eq('gcal_event_id', expect.gcal_event_id);
      if (withDeleted) q = q.is('deleted_at', null);
      return q.select('id');
    };
    let { data, error } = await run(true);
    if (error && (error.message ?? '').includes('deleted_at')) ({ data, error } = await run(false));
    if (error) { console.warn('[followGoogle] move skipped:', dbError(error).message); return false; }
    return !!data?.length;
  },

  clearMovedReminder: moveReminderDay,

  async reinstateSession(id, gcalEventId) {
    const write = (withDeleted: boolean) => (p: Record<string, unknown>) => {
      let q = supabaseAdmin.from('sessions').update(p).eq('id', id).eq('status', 'cancelled').eq('payment_status', 'unpaid');
      if (withDeleted) q = q.is('deleted_at', null);
      return q.select('id');
    };
    // format_confirmed false: a brought-back session sends no reminder until Owen confirms it.
    const full = { status: 'scheduled', gcal_event_id: gcalEventId, format_confirmed: false, cancelled_at: null, cancelled_by: null, cancellation_notice: null, fee_waived_at: null, free_pass_used: false };
    const opt = ['cancelled_at', 'cancelled_by', 'cancellation_notice', 'fee_waived_at', 'free_pass_used'];
    let res = await withOptionalColumns(full, opt, write(true));
    if (res.error && (res.error.message ?? '').includes('deleted_at')) res = await withOptionalColumns(full, opt, write(false));
    if (res.error) { console.warn('[followGoogle] reinstate skipped:', dbError(res.error).message); return false; }
    return !!res.data?.length;
  },

  async unreinstateSession(id, before, expectGcal) {
    const write = (p: Record<string, unknown>) => supabaseAdmin.from('sessions').update(p)
      .eq('id', id).eq('status', 'scheduled').eq('gcal_event_id', expectGcal).eq('payment_status', 'unpaid').select('id');
    const patch: Record<string, unknown> = { status: 'cancelled', ...before };
    if (before.format_confirmed === null) delete patch.format_confirmed;
    if (before.free_pass_used === null) delete patch.free_pass_used;
    const { data, error } = await withOptionalColumns(patch, ['cancelled_at', 'cancelled_by', 'cancellation_notice', 'fee_waived_at', 'free_pass_used'], write);
    if (error) return false;
    return !!data?.length;
  },

  async discardSession(id, now, tombstone = true) {
    // Never had any activity (no notes, unpaid): a "booked by mistake" tombstone.
    if (tombstone) {
      const tomb = (p: Record<string, unknown>) => supabaseAdmin.from('sessions').update(p)
        .eq('id', id).eq('status', 'scheduled').eq('payment_status', 'unpaid').is('notes', null).select('id');
      const first = await withOptionalColumns({ status: 'cancelled', deleted_at: now.toISOString(), cancelled_at: now.toISOString() }, ['deleted_at', 'cancelled_at'], tomb);
      if (!first.error && first.data?.length) return true;
    }
    // Plain cancel: no tombstone, so a later run does not read it as "booked by mistake".
    const plain = (p: Record<string, unknown>) => supabaseAdmin.from('sessions').update(p)
      .eq('id', id).eq('status', 'scheduled').eq('payment_status', 'unpaid').select('id');
    const res = await withOptionalColumns({ status: 'cancelled', cancelled_at: now.toISOString() }, ['cancelled_at'], plain);
    return !res.error && !!res.data?.length;
  },

  async newKindsLast24h(now) {
    const { data, error } = await supabaseAdmin.from(TABLE).select('kind')
      .in('kind', ['added', 'reinstated', 'moved', 'google_deleted']).is('undone_at', null)
      .gte('applied_at', new Date(now.getTime() - DAY).toISOString());
    if (error || !data) return null;
    return {
      addedReinstated: data.filter(r => r.kind === 'added' || r.kind === 'reinstated').length,
      moved: data.filter(r => r.kind === 'moved').length,
      googleDeleted: data.filter(r => r.kind === 'google_deleted').length,
    };
  },

  async cancelledLast24h(now) {
    const { data, error } = await supabaseAdmin.from(TABLE).select('kind, before, after, undone_at')
      .gte('applied_at', new Date(now.getTime() - DAY).toISOString()).is('undone_at', null);
    if (error || !data) return null;
    return cancelledInWindow(data as FollowedChangeRow[]);
  },

  async relinkSessions(moves) {
    const out: string[] = [];
    for (const mv of moves) {
      const { data, error } = await supabaseAdmin.from('sessions').update({ gcal_event_id: mv.to })
        .eq('id', mv.id).eq('status', 'scheduled').eq('gcal_event_id', mv.from).select('id');
      if (!error && data?.length) out.push(mv.id);
    }
    return out;
  },

  async cancelSessions(ids, now) {
    if (!ids.length) return [];
    // cancelled_at (optional column) says WHEN, so a later Google event can be
    // told apart from the app's own cancellation.
    const { data, error } = await withOptionalColumns({ status: 'cancelled', cancelled_at: (now ?? new Date()).toISOString() }, ['cancelled_at'],
      p => supabaseAdmin.from('sessions').update(p).in('id', ids).eq('status', 'scheduled').select('id'));
    if (error) { console.error('[followGoogle] cancel failed:', dbError(error)); return []; }
    return (data ?? []).map(r => r.id as string);
  },

  async restoreSessions(ids) {
    const out: string[] = [];
    // One at a time: a slot that now has another live session (unique index)
    // fails on its own without blocking the rest.
    for (const id of ids) {
      const restore = (p: Record<string, unknown>) => supabaseAdmin.from('sessions').update(p)
        .eq('id', id).eq('status', 'cancelled').select('id');
      // free_pass_used / deleted_at are optional columns: a live session is neither.
      const { data, error } = await withOptionalColumns({ status: 'scheduled', free_pass_used: false, deleted_at: null, cancelled_at: null }, ['free_pass_used', 'deleted_at', 'cancelled_at'], restore);
      if (!error && data?.length) out.push(id);
    }
    return out;
  },

  async insertSessions(rows: NewSessionRow[]) {
    const out: SessionRef[] = [];
    for (const r of rows) {
      const { data, error } = await supabaseAdmin.from('sessions')
        .insert({ ...r, status: 'scheduled', payment_status: 'unpaid' }).select('id, session_date');
      if (error || !data?.length) { if (error) console.warn('[followGoogle] add skipped:', dbError(error).message); continue; }
      out.push({ id: data[0].id as string, session_date: new Date(data[0].session_date as string).toISOString() });
    }
    return out;
  },

  async updateSeries(id, patch: SeriesPatch, expect: SeriesPatch) {
    let q = supabaseAdmin.from('session_series').update(patch).eq('id', id);
    // Never while "How often" holds the series (once that column exists).
    if (await hasLockColumn()) q = q.or(`change_lock_until.is.null,change_lock_until.lt.${new Date().toISOString()}`);
    for (const [k, v] of Object.entries(expect)) q = v === null ? q.is(k, null) : q.eq(k, v as string | number | boolean);
    const { data, error } = await q.select('id');
    if (error) { console.error('[followGoogle] series update failed:', dbError(error)); return false; }
    return !!data?.length;
  },

  async clearIntervalMarks(seriesIds, now) {
    const { data, error } = await supabaseAdmin.from(TABLE).select('id, after')
      .eq('kind', 'interval_changed').in('series_id', seriesIds).not('undone_at', 'is', null);
    if (error || !data) return;
    for (const r of data) {
      const after = (r.after ?? {}) as Record<string, unknown>;
      if (after.mark_cleared_at) continue;
      await supabaseAdmin.from(TABLE).update({ after: { ...after, mark_cleared_at: now.toISOString() } }).eq('id', r.id);
    }
  },


  async recordChange(c: NewFollowedChange, now) {
    const { error } = await supabaseAdmin.from(TABLE).insert({ ...c, applied_at: now.toISOString() });
    if (error) console.error('[followGoogle] could not record a change:', dbError(error));
    return !error;
  },

  async listChanges(since) {
    const { data, error } = await supabaseAdmin.from(TABLE).select('*')
      .gte('applied_at', since.toISOString()).order('applied_at', { ascending: false }).limit(100);
    return error ? null : (data as FollowedChangeRow[]);
  },

  async claimUndo(id, now) {
    const { data, error } = await supabaseAdmin.from(TABLE).update({ undone_at: now.toISOString() })
      .eq('id', id).is('undone_at', null).gte('applied_at', new Date(now.getTime() - UNDO_DAYS * DAY).toISOString())
      .select('*');
    if (error || !data?.length) return null;
    return data[0] as FollowedChangeRow;
  },

  async releaseUndo(id) {
    await supabaseAdmin.from(TABLE).update({ undone_at: null }).eq('id', id);
  },
};

/** Every session from now on, any status, with the optional columns read ONE
 *  AT A TIME, so a partly applied set of migrations can't hide one of them (a
 *  missing deleted_at must never look like "not deleted"). Null when
 *  unreadable or too many to judge. `columns` says which exist. */
/** Postgres 42703 (undefined column) or PostgREST PGRST204: the column does not exist. Nothing else counts. */
export function isMissingColumn(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === '42703' || error?.code === 'PGRST204';
}

async function loadWide(now: Date): Promise<{ rows: FollowSession[]; columns: { updated_at: boolean; cancelled_at: boolean; deleted_at: boolean } } | null> {
  const read = (cols: string) => supabaseAdmin.from('sessions').select(cols)
    .gte('session_date', now.toISOString()).order('id').limit(LIMIT);
  const base = await read(COLS);
  if (base.error || !base.data || base.data.length >= LIMIT) return null;
  const rows = base.data as unknown as FollowSession[];
  const byId = new Map(rows.map(r => [r.id, r]));
  const columns = { updated_at: false, cancelled_at: false, deleted_at: false };
  const groups: { key: keyof typeof columns | null; cols: string[] }[] = [
    { key: 'deleted_at', cols: ['deleted_at'] },
    { key: 'updated_at', cols: ['updated_at'] },
    { key: 'cancelled_at', cols: ['cancelled_at'] },
    { key: null, cols: ['cancelled_by'] }, { key: null, cols: ['free_pass_used'] }, { key: null, cols: ['cancellation_notice'] }, { key: null, cols: ['fee_waived_at'] },
  ];
  for (const g of groups) {
    const res = await read(`id, ${g.cols.join(', ')}`);
    if (res.error) {
      if (isMissingColumn(res.error)) continue;                // the column is not there (yet)
      return null;                                             // any other failure: no action this run
    }
    if (!res.data) return null;
    if (g.key) columns[g.key] = true;
    for (const r of res.data as unknown as Record<string, unknown>[]) Object.assign(byId.get(r.id as string) ?? {}, r);
  }
  return { rows, columns };
}

let lockColumn: boolean | null = null;
/** Whether session_series.change_lock_until exists yet (migration
 *  session_series_change.sql). Cached once it does. */
async function hasLockColumn(): Promise<boolean> {
  if (lockColumn) return true;
  const { error } = await supabaseAdmin.from('session_series').select('change_lock_until').limit(1);
  lockColumn = !error;
  return lockColumn;
}

/** Recent changes for the drift filter; [] when unreadable (never blocks drift). */
export async function recentFollowedChanges(now: Date): Promise<FollowedChangeRow[]> {
  return (await supabaseFollowStore.listChanges(new Date(now.getTime() - UNDO_DAYS * DAY))) ?? [];
}

const wrap = (inner: string) => `<div style="font-family:Arial,sans-serif;font-size:14px;color:#333;line-height:1.7;max-width:560px;">${inner}</div>`;

async function sendToPractice(subject: string, html: string, key: string, what: string): Promise<void> {
  try {
    const result = await getResend().emails.send({ from: EMAIL_FROM, to: CONTACT_EMAIL, subject, html }, { idempotencyKey: key });
    const err = result.error as { statusCode?: number | null } | null;
    if (err && err.statusCode !== 409) console.error(`[followGoogle] ${what} was rejected:`, JSON.stringify(result.error));
  } catch (err) {
    console.error(`[followGoogle] failed to send ${what}:`, err instanceof Error ? err.message : String(err));
  }
}

const SUMMARY_LINES = 100;
const dublinDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' });

/**
 * "Held back" alert to the practice address only (never a client). Through
 * getResend(), so the kill switch applies; at most one per Dublin day and
 * reason via the idempotency key, however many 5-minute runs hit the cap. No
 * names in it.
 */
export async function sendFollowHeldAlert(p: { wouldCancel: number; touched: number; last24h: number; now: Date; reason?: 'cancellations' | 'additions' | 'moves' | 'deletes' }): Promise<void> {
  const reason = p.reason ?? 'cancellations';
  const what = reason === 'cancellations'
    ? `Following your latest Google Calendar changes would have cancelled ${p.wouldCancel} session${p.wouldCancel === 1 ? '' : 's'} in the next ten weeks${p.touched > p.wouldCancel ? ` (${p.touched} in all)` : ''}${p.last24h ? `, on top of ${p.last24h} already cancelled this way in the last 24 hours` : ''}. That is more than the safety limit (${MAX_CANCEL_PER_RUN} at once, ${MAX_CANCEL_PER_DAY} a day)`
    : reason === 'deletes'
      ? `Following your latest Google Calendar changes would have deleted more than the daily safety limit of events in Google again (${MAX_GOOGLE_DELETES_PER_DAY} in 24 hours; ${p.last24h} already today)`
    : reason === 'additions'
      ? `Following your latest Google Calendar changes would have added or brought back more than the daily safety limit (${MAX_ADDED_PER_DAY} in 24 hours; ${p.last24h} already today)`
      : `Following your latest Google Calendar changes would have moved more than the daily safety limit (${MAX_MOVED_PER_DAY} in 24 hours; ${p.last24h} already today)`;
  await sendToPractice('Heads-up: Google Calendar changes held back', wrap(`
        <p>${what}, so the app held those changes back (anything else went ahead as usual).</p>
        <p>They are listed on the dashboard under "Google Calendar doesn't match the app", where you can choose for each one: <a href="${SITE_URL}/admin/intake">${SITE_URL.replace('https://', '')}/admin/intake</a></p>
        <p>No client has been emailed.</p>`), `follow-google-held:${reason}:${dublinDay(p.now)}`, 'held-back alert');
}

/** A Google delete (for a session cancelled in the app) has failed for over a day. */
export async function sendFollowDeleteStuckAlert(p: { now: Date }): Promise<void> {
  await sendToPractice('Heads-up: a cancelled session is still in Google Calendar', wrap(`
        <p>A session you cancelled in the dashboard is still in your Google Calendar, and the app has not managed to remove it for over a day. Please delete it in Google Calendar, or check that Google is still connected: <a href="${SITE_URL}/admin/intake">${SITE_URL.replace('https://', '')}/admin/intake</a></p>
        <p>No client has been emailed.</p>`), `follow-google-delete-stuck:${dublinDay(p.now)}`, 'stuck-delete alert');
}

/**
 * Once a day (the first run after 08:00 Dublin), one email to the practice
 * address listing what the calendar job added, moved, brought back, cancelled
 * and removed in Google the day before. Nothing happened = nothing sent.
 * First name + initial only; never a client; the idempotency key is the date.
 */
export async function sendFollowDailySummary(now: Date): Promise<void> {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Dublin', hour: '2-digit', hourCycle: 'h23' }).format(now));
  if (hour < 8 || hour >= 10) return;                           // cheap: only two hours a day look
  const yesterday = new Date(now.getTime() - DAY).toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' });
  const startIso = localDublinToUtcIso(`${yesterday}T00:00`);
  const endIso = localDublinToUtcIso(`${new Date(new Date(`${yesterday}T12:00:00Z`).getTime() + DAY).toISOString().slice(0, 10)}T00:00`);
  const { data, error, count } = await supabaseAdmin.from(TABLE).select('*', { count: 'exact' })
    .gte('applied_at', startIso).lt('applied_at', endIso).order('applied_at').limit(SUMMARY_LINES);
  if (error || !data?.length) return;
  const mine = data as FollowedChangeRow[];
  const more = (count ?? mine.length) - mine.length;
  const ids = [...new Set(mine.map(r => r.client_id))];
  const { data: clients } = await supabaseAdmin.from('clients').select('id, full_name').in('id', ids);
  const names = new Map((clients ?? []).map(c => [c.id as string, c.full_name as string]));
  const lines = mine.map(r => {
    const label = promptLabel({ full_name: names.get(r.client_id) ?? '' });
    return `<li>${escapeHtml(followedLine(r, label))}${r.undone_at ? ' (undone)' : ''}</li>`;
  });
  await sendToPractice(`Google Calendar changes yesterday: ${count ?? mine.length}`, wrap(`
        <p>The app copied these changes from your Google Calendar yesterday (${yesterday}). You can undo each for 7 days under "Followed from Google": <a href="${SITE_URL}/admin/intake">${SITE_URL.replace('https://', '')}/admin/intake</a></p>
        <ul>${lines.join('')}</ul>${more > 0 ? `<p>…and ${more} more. The dashboard lists the last 7 days.</p>` : ''}
        <p>No client has been emailed.</p>`), `follow-google-summary:${yesterday}`, 'daily summary');
}
