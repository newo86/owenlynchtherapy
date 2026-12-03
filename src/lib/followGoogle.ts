import { utcToDublinLocal, localDublinToUtcIso, formatShortWhen, formatShortDay } from '@/lib/dateUtils';
import { INSTANCE_ID, deleteEvent, type CalLike, type EventLike } from '@/lib/googleSessionEvents';
import type { MappedEvent } from '@/lib/calendarSync';
import type { DriftItem } from '@/lib/calendarDrift';
import { addDaysLocal, daysBetweenLocal, onRhythmLocal, NEAR_DAYS, MAX_GAP_FILL } from '@/lib/sessionSeries';
import { matchOneActiveClient } from '@/lib/calendarSync';
import { feeForNewSession } from '@/lib/sessionFee';

/**
 * GOOGLE CALENDAR LEADS (3 Dec 2026, Owen's choice). This is the one follower:
 * what Owen changes in Google Calendar, the app copies by itself, with one log
 * (calendar_followed_changes) and one 7-day undo. Added on 3 Dec 2026, on top
 * of the three original kinds below:
 *   4. a linked occurrence or one-off MOVED in Google       → the session moves
 *      (and a Tuesday series ended + a Monday series created in Google moves
 *      each Tuesday session to its Monday: a move, not a cancel and an add)
 *   5. a NEW timed event Owen organised that names exactly one active client
 *      (strict matcher) and that no session claims       → a session is added
 *   6. cancelled in the app but still in Google: a recent app cancellation
 *      (7 days) is the app's own change whose Google delete failed, so that one
 *      occurrence is deleted in Google again; otherwise Google wins and the
 *      session is brought back
 * A session in the app that Google does not have is NOT cancelled: it is shown
 * in "Needs a decision" ("isn't in your Google Calendar. Add it to Google /
 * Cancel session"). Paid or refunded, past, deleted sessions are never touched.
 * Moves, additions and reinstatements are capped (MAX_ADD_MOVE_PER_RUN) with
 * the rest next run; each is recorded and undoable, and none is applied unless
 * the database accepts the new kinds (migration calendar_followed_kinds.sql).
 *
 * Original header (27 Nov 2026): the app copies a few changes made in Google
 * Calendar by itself.
 *
 * The 5-minute calendar job follows these kinds of change:
 *   1. one linked occurrence (or one-off event) deleted in Google
 *                                              → that session is cancelled
 *   2. a linked repeating series deleted (or ended) in Google, including just
 *      the newer part after a "this and following" edit
 *                                              → its later sessions are
 *                                                cancelled, the series ends
 *   3. a linked series' repeat changed weekly ↔ every N weeks (N = 1–4)
 *                                              → the series' interval follows;
 *                                                sessions that no longer fall
 *                                                on a Google date are
 *                                                cancelled, new in-between
 *                                                weeks are added
 *
 * The rules that keep it safe:
 *   - Only sessions tied to Google BY ID (their own event id, or the series id
 *     resolved to that slot's occurrence). Never by title or client name, so a
 *     personal event like "Walk Orla" can never touch a session.
 *   - Only events Owen organised: an invitation from someone else is never
 *     acted on.
 *   - Only future (start > now) sessions with status 'scheduled'.
 *   - A deletion counts only on explicit evidence: Google reports the event or
 *     occurrence as cancelled (or 410 Gone). An occurrence missing from the
 *     list is looked up by its id: live means it was moved (not followed),
 *     cancelled means deleted, 404 means unknown (not followed). Any error, a
 *     truncated read or "not connected" → no action at all.
 *   - A moved occurrence is NOT followed: it stays a difference on the
 *     dashboard for a tap (calendarDrift.ts).
 *   - Anything the rule can't read (monthly, several weekdays, a new weekday
 *     or time, every 5+ weeks) → only explicit deletions are followed; the
 *     difference card shows the rest.
 *   - Caps: more than MAX_CANCEL_PER_RUN sessions in the next ~10 weeks in one
 *     run, more than MAX_CANCEL_PER_DAY counting the last 24 hours (from the
 *     database), or MAX_TOUCHED_PER_RUN overall → nothing is applied, the
 *     practice address gets one alert per Dublin day, and the differences stay
 *     on the card.
 *   - A series being changed from the app (change_lock_until in the future)
 *     is left alone until that change finishes.
 *   - The apply step never writes to Google, never emails a client and never
 *     sends a reminder. Every change is recorded in calendar_followed_changes
 *     and can be undone for UNDO_DAYS; an undone change is not re-applied for
 *     the same Google state.
 *
 * decideFollowActions() is pure (every rule is unit-tested, see also
 * src/lib/testing/fakeGoogleCalendar.ts); fetchFamilies() reads Google;
 * applyFollowPlan() writes through a FollowStore (Supabase in production,
 * in memory in tests).
 */

export const MAX_CANCEL_PER_RUN = 10;
export const MAX_CANCEL_PER_DAY = 15;
export const MAX_TOUCHED_PER_RUN = 80;
export const UNDO_DAYS = 7;
/** Most moves + additions + reinstatements in one run; the rest wait for the next. */
export const MAX_ADD_MOVE_PER_RUN = 40;
/** Most Google deletes retried (an app cancellation whose Google delete failed) in one run. */
export const MAX_GOOGLE_DELETES_PER_RUN = 10;
/** An app cancellation this recent is the app's own change, never undone by Google. */
export const RECENT_APP_CANCEL_DAYS = 7;
/** A series that ends in Google is only believed ended once its last date is
 *  this far inside the read window, so a "this and following" continuation
 *  (which would show in the window) can't be missed. */
const END_MARGIN_DAYS = 28;
const INSTANCE_PAGES = 8;
/** Occurrences are read this far either side of the sessions, so one moved a
 *  few weeks away is still found (and seen as moved, not deleted). */
const READ_MARGIN_DAYS = 35;
/** Most "is this missing occurrence moved or deleted?" lookups per run. */
const MAX_PROBES = 20;
const DAY = 86_400_000;

// ── Types ───────────────────────────────────────────────────────────────────

export type FollowedKind = 'cancelled_occurrence' | 'series_ended' | 'interval_changed' | 'moved' | 'added' | 'reinstated';
/** Kinds added on 3 Dec 2026: they need migration calendar_followed_kinds.sql. */
export const NEW_FOLLOWED_KINDS: FollowedKind[] = ['moved', 'added', 'reinstated'];

export interface FollowSession {
  id: string;
  client_id: string;
  session_date: string;            // UTC ISO
  status: string;
  gcal_event_id: string | null;
  session_format?: string | null;
  location?: string | null;
  fee?: number | null;
  format_confirmed?: boolean | null;
  /** 'paid' / 'refunded' sessions are never changed automatically. */
  payment_status?: string | null;
  // Optional columns (migrations): how a cancellation was recorded.
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  cancellation_notice?: string | null;
  fee_waived_at?: string | null;
  deleted_at?: string | null;
}

export interface FollowClient { id: string; full_name: string; session_fee: number | null }

const isSettled = (s: Pick<FollowSession, 'payment_status'>) => s.payment_status === 'paid' || s.payment_status === 'refunded';

export interface FollowSeries {
  id: string;
  client_id: string;
  interval_weeks: number;
  gcal_event_id: string | null;
  anchor_at: string;
  active: boolean;
  /** Set while the app is changing this series (interval route): hands off. */
  change_lock_until?: string | null;
}

/** A repeating (or one-off) event in a Google "family": everything whose id
 *  starts with the same base (a split series is `<base>_R<stamp>`). */
export interface GMaster {
  id: string;
  /** 'unknown' = Google said 404, the event is someone else's invitation, or
   *  it is unreadable: never act on it. */
  state: 'live' | 'cancelled' | 'unknown';
  recurrence: string[] | null;
  /** Dublin wall clock of the first date, "YYYY-MM-DDTHH:MM". */
  startLocal: string | null;
  allDay: boolean;
  /** Repeats on Irish wall-clock time (Europe/Dublin or London: same rules).
   *  Only then can "a date the rule generates" be worked out exactly. */
  dublinZone: boolean;
}

export interface GInstance {
  id: string;
  masterId: string;
  cancelled: boolean;
  startMs: number | null;
  originalMs: number | null;
}

export interface GFamily { base: string; masters: GMaster[]; instances: GInstance[] }

export interface UndoneMarks {
  /** Sessions whose followed cancellation was undone: never cancelled again. */
  sessionIds: Set<string>;
  /** `${seriesId}:${interval}:${gcalAfter}:${anchorAfter}`: the exact Google
   *  repeat whose interval change was undone. */
  seriesIntervals: Set<string>;
  /** `${seriesId or base}:${mark}`: the exact Google ending that was undone. */
  seriesEnded: Set<string>;
  /** Series that have at least one interval mark: cleared once Google is seen
   *  matching the app again, so a later genuine change is followed. */
  intervalSeries: Set<string>;
  /** Google events whose session was undone (a move or an addition): never
   *  added again as a new session. */
  events: Set<string>;
}

export interface FollowInput {
  now: Date;
  /** End of the window the dashboard, differences and reminders look at. */
  windowEnd: Date;
  /** Scheduled sessions after now that have a Google id. */
  sessions: FollowSession[];
  /** Every session (any status) from a few days ago of clients with an
   *  active series: what "the client already has a session that week" uses. */
  clientSessions: FollowSession[];
  /** Active ongoing series. */
  series: FollowSeries[];
  families: Map<string, GFamily>;
  undone: UndoneMarks;
  /** The calendar window as read (all events, singleEvents). */
  events?: MappedEvent[];
  /** Active clients (for the strict name match and the fee of a new session). */
  clients?: FollowClient[];
  /** Every session from now on, any status (what "a session claims this
   *  event", "already has a session at that time" and cancelled ones use). */
  allSessions?: FollowSession[];
  /** Sessions cancelled by a followed change that is not undone: a
   *  cancellation that came from Google, not the app. */
  followedCancelled?: Set<string>;
  /** False until the database accepts the 3 Dec 2026 kinds: no moves, additions
   *  or reinstatements are decided. */
  newKinds?: boolean;
}

export interface SessionRef { id: string; session_date: string;
  /** Cancelled, but the client keeps a session within a few days from another
   *  Google event: a replacement, not a loss (not counted towards the caps). */
  replaced?: boolean }
export interface SessionTemplate { session_format: string; location: string | null; fee: number; format_confirmed: boolean }

export type FollowAction =
  | { kind: 'cancelled_occurrence'; clientId: string; seriesId: string | null; base: string; session: SessionRef }
  | {
      kind: 'series_ended'; clientId: string; seriesId: string | null; base: string; how: 'deleted' | 'ended';
      sessions: SessionRef[]; endSeries: boolean; mark: string;
    }
  | {
      kind: 'interval_changed'; clientId: string; seriesId: string; base: string;
      from: number; to: number;
      anchorBefore: string; anchorAfter: string;
      gcalBefore: string | null; gcalAfter: string;
      cancel: SessionRef[]; add: string[]; template: SessionTemplate | null;
      /** Sessions on/after the new repeat's start to tie to it. */
      relink: { id: string; gcal_event_id: string }[];
    }
  | {
      kind: 'moved'; clientId: string; base: string; session: SessionRef;
      toIso: string; gcalFrom: string | null; gcalTo: string;
      format: string | null; locationBefore: string | null;
      /** 'moved' = Google moved that event; 'replaced' = its old event ended and a new one took its place. */
      how: 'moved' | 'replaced';
    }
  | {
      kind: 'added'; clientId: string; base: string; eventId: string; startIso: string;
      format: 'online' | 'in_person'; confirmed: boolean; fee: number;
    }
  | {
      kind: 'reinstated'; clientId: string; base: string; session: SessionRef; gcalTo: string;
      gcalBefore: string | null;
      /** What the cancellation had recorded, for Undo (cancel again). */
      cancelBefore: { cancelled_at: string | null; cancelled_by: string | null; cancellation_notice: string | null; fee_waived_at: string | null };
    };

export interface FollowPlan {
  actions: FollowAction[];
  skipped: Array<{ base: string; reason: string }>;
  /** Sessions this plan cancels inside the window (what the caps count). */
  cancelInWindow: number;
  /** Every session the plan cancels or adds. */
  touched: number;
  /** Bookkeeping, not schedule changes: sessions whose occurrence now lives in
   *  a later part of a split series get that part's id, so app moves and
   *  cancels find it (like linking; not recorded, nothing to undo). */
  relinks: { id: string; from: string; to: string }[];
  /** Series whose undone interval marks can be cleared: Google matches the
   *  app's rhythm again. */
  clearMarks: string[];
  /** App cancellations (under 7 days old) whose Google occurrence is still
   *  there: delete exactly that occurrence again. Only the caller with a
   *  calendar client can do it; never recorded (it is the app's own change). */
  googleDeletes: { sessionId: string; clientId: string; eventId: string }[];
  /** Moves + additions + reinstatements decided (what MAX_ADD_MOVE_PER_RUN caps). */
  addMove: number;
}

// ── Repeat rules ────────────────────────────────────────────────────────────

export interface Rrule {
  freq: string;
  interval: number;
  count?: number;
  untilMs?: number;
  byday?: string[];
  /** Parts this module doesn't reason about (BYMONTHDAY, BYSETPOS, …). */
  extra: boolean;
}

export function parseRrule(recurrence: string[] | null | undefined): Rrule | null {
  if (!recurrence?.length) return null;
  const lines = recurrence.filter(l => /^RRULE:/i.test(l));
  if (lines.length !== 1 || recurrence.some(l => /^RDATE/i.test(l))) return null;
  const parts = new Map<string, string>();
  for (const p of lines[0].slice(6).split(';')) {
    const [k, v = ''] = p.split('=');
    if (k) parts.set(k.toUpperCase(), v.toUpperCase());
  }
  const freq = parts.get('FREQ');
  if (!freq) return null;
  const interval = parts.has('INTERVAL') ? Number(parts.get('INTERVAL')) : 1;
  if (!Number.isInteger(interval) || interval < 1) return null;
  const known = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'WKST']);
  const rr: Rrule = { freq, interval, extra: [...parts.keys()].some(k => !known.has(k)) };
  if (parts.has('COUNT')) {
    const c = Number(parts.get('COUNT'));
    if (!Number.isInteger(c) || c < 1) return null;
    rr.count = c;
  }
  if (parts.has('UNTIL')) {
    const ms = untilToMs(parts.get('UNTIL')!);
    if (ms === null) return null;
    rr.untilMs = ms;
  }
  if (parts.has('BYDAY')) rr.byday = parts.get('BYDAY')!.split(',').filter(Boolean);
  return rr;
}

function untilToMs(v: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(v);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (!h) return new Date(localDublinToUtcIso(`${y}-${mo}-${d}T23:59`)).getTime() + 59_000;
  if (z) return Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  return new Date(localDublinToUtcIso(`${y}-${mo}-${d}T${h}:${mi}`)).getTime() + Number(s) * 1000;
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
function weekdayOf(local: string): string {
  const [y, m, d] = local.slice(0, 10).split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** A plain "every N weeks on the first date's weekday and time" rule. */
export function isPlainWeekly(rr: Rrule | null, startLocal: string | null): rr is Rrule {
  if (!rr || !startLocal || rr.freq !== 'WEEKLY' || rr.extra) return false;
  if (rr.interval < 1 || rr.interval > 4) return false;
  if (rr.byday && !(rr.byday.length === 1 && rr.byday[0] === weekdayOf(startLocal))) return false;
  return true;
}

const msOfLocal = (local: string) => new Date(localDublinToUtcIso(local)).getTime();
const slotOfMs = (ms: number) => utcToDublinLocal(new Date(ms).toISOString());
const slotOfIso = (iso: string) => utcToDublinLocal(new Date(iso).toISOString());
const baseOf = (id: string) => id.split('_')[0];
const utcStamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 15);

/** EXDATE lines (UTC `…Z`, or `TZID=…:` / floating local Irish time) as UTC
 *  ms. An EXDATE is how some calendar apps (the iPhone one included) record
 *  "delete this event" on one occurrence. */
export function parseExdates(recurrence: string[] | null | undefined): number[] {
  const out: number[] = [];
  for (const line of recurrence ?? []) {
    const m = /^EXDATE(;[^:]*)?:(.+)$/i.exec(line);
    if (!m) continue;
    for (const v of m[2].split(',')) {
      const x = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v.trim());
      if (!x) continue;
      const [, y, mo, d, h, mi, sec, z] = x;
      out.push(z ? Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec) : msOfLocal(`${y}-${mo}-${d}T${h}:${mi}`) + Number(sec) * 1000);
    }
  }
  return out;
}

/** When a master starts: its first date, or for a split part whose details
 *  Google no longer gives, the stamp in its `_R<stamp>` id. */
function masterStartMs(m: GMaster): number | null {
  if (m.startLocal) return msOfLocal(m.startLocal);
  const r = /_R(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/.exec(m.id);
  return r ? Date.UTC(+r[1], +r[2] - 1, +r[3], +r[4], +r[5], +r[6]) : null;
}
const isRepeating = (m: GMaster) => !!m.recurrence?.length || /_R\d{8}T/.test(m.id);

/** Is this slot a date the master's repeat rule generates? */
function onMasterRhythm(m: GMaster, rr: Rrule, slotLocal: string): boolean {
  if (!m.startLocal || !onRhythmLocal(m.startLocal, rr.interval, slotLocal)) return false;
  const days = daysBetweenLocal(m.startLocal, slotLocal);
  if (days < 0) return false;
  if (rr.count !== undefined && days / (7 * rr.interval) >= rr.count) return false;
  if (rr.untilMs !== undefined && msOfLocal(slotLocal) > rr.untilMs) return false;
  return true;
}

/** The master's last date (ms), or Infinity when it repeats for ever. */
function lastRhythmMs(m: GMaster, rr: Rrule): number {
  if (!m.startLocal) return Infinity;
  const step = 7 * rr.interval;
  let lastK = Infinity;
  if (rr.count !== undefined) lastK = rr.count - 1;
  if (rr.untilMs !== undefined) {
    const untilLocal = slotOfMs(rr.untilMs);
    let k = Math.floor(daysBetweenLocal(m.startLocal, untilLocal) / step) + 1;
    while (k >= 0 && msOfLocal(addDaysLocal(m.startLocal, step * k)) > rr.untilMs) k--;
    lastK = Math.min(lastK, k);
  }
  if (lastK === Infinity) return Infinity;
  if (lastK < 0) return -Infinity;
  return msOfLocal(addDaysLocal(m.startLocal, step * lastK));
}

export const intervalMark = (seriesId: string, interval: number, gcalAfter: string, anchorAfterIso: string) =>
  `${seriesId}:${interval}:${gcalAfter}:${new Date(anchorAfterIso).toISOString()}`;

// ── The decision (pure) ────────────────────────────────────────────────────

const ref = (s: FollowSession): SessionRef => ({ id: s.id, session_date: new Date(s.session_date).toISOString() });

export function decideFollowActions(input: FollowInput): FollowPlan {
  const { now, sessions, families, undone } = input;
  const nowMs = now.getTime();
  const plan: FollowPlan = { actions: [], skipped: [], cancelInWindow: 0, touched: 0, relinks: [], clearMarks: [], googleDeletes: [], addMove: 0 };

  const byBase = new Map<string, FollowSession[]>();
  for (const s of sessions) {
    if (s.status !== 'scheduled' || !s.gcal_event_id) continue;
    if (isSettled(s)) continue;                    // paid or refunded: never changed automatically
    if (s.deleted_at) continue;
    if (new Date(s.session_date).getTime() <= nowMs) continue;
    if (undone.sessionIds.has(s.id)) continue;
    const b = baseOf(s.gcal_event_id);
    byBase.set(b, [...(byBase.get(b) ?? []), s]);
  }

  for (const [base, famSessions] of byBase) {
    const fam = families.get(base);
    if (!fam) { plan.skipped.push({ base, reason: 'not read' }); continue; }
    const clients = new Set(famSessions.map(s => s.client_id));
    if (clients.size !== 1) { plan.skipped.push({ base, reason: 'several clients' }); continue; }
    const clientId = famSessions[0].client_id;
    const series = input.series.find(r => r.active && r.client_id === clientId && r.gcal_event_id && baseOf(r.gcal_event_id) === base) ?? null;
    const out = decideFamily(fam, famSessions, series, clientId, input, plan);
    if (out.skip) plan.skipped.push({ base, reason: out.skip });
    plan.actions.push(...out.actions);
  }

  if (input.newKinds !== false) googleLeads(input, plan);

  const windowMs = input.windowEnd.getTime();
  for (const a of plan.actions) {
    const cancelled = cancelledBy(a);
    plan.cancelInWindow += cancelled.filter(r => !r.replaced && new Date(r.session_date).getTime() <= windowMs).length;
    plan.touched += cancelled.length + (a.kind === 'interval_changed' ? a.add.length : 0) + (isNewKind(a) ? 1 : 0);
  }
  plan.addMove = plan.actions.filter(isNewKind).length;
  return plan;
}

const cancelledBy = (a: FollowAction): SessionRef[] =>
  a.kind === 'cancelled_occurrence' ? [a.session] : a.kind === 'series_ended' ? a.sessions : a.kind === 'interval_changed' ? a.cancel : [];
const isNewKind = (a: FollowAction): a is Extract<FollowAction, { kind: 'moved' | 'added' | 'reinstated' }> =>
  a.kind === 'moved' || a.kind === 'added' || a.kind === 'reinstated';

function decideFamily(
  fam: GFamily,
  famSessions: FollowSession[],
  series: FollowSeries | null,
  clientId: string,
  input: FollowInput,
  plan: Pick<FollowPlan, 'relinks' | 'clearMarks'>,
): { actions: FollowAction[]; skip?: string } {
  const { undone } = input;
  const nowMs = input.now.getTime();
  const base = fam.base;
  if (fam.masters.length === 0) return { actions: [], skip: 'no event' };
  if (fam.masters.some(m => m.state === 'unknown')) return { actions: [], skip: 'an event could not be read, or is not Owen’s' };
  if (fam.masters.some(m => m.allDay)) return { actions: [], skip: 'all-day event' };
  if (series?.change_lock_until && new Date(series.change_lock_until).getTime() > nowMs) {
    return { actions: [], skip: 'being changed in the app' };
  }

  const seriesId = series?.id ?? null;
  const seriesKey = seriesId ?? base;
  const live = fam.masters.filter(m => m.state === 'live');

  // Where Google has an occurrence now, and where it explicitly removed one.
  const liveSlots = new Set<string>();
  const cancelledSlots = new Set<string>();
  const byId = new Map<string, GInstance>();
  const liveAt = new Map<string, GInstance>();              // unmoved live occurrence at its rule slot
  for (const i of fam.instances) {
    byId.set(i.id, i);
    if (!i.cancelled && i.originalMs !== null && i.startMs === i.originalMs) liveAt.set(slotOfMs(i.originalMs), i);
    if (i.cancelled) {
      const at = i.originalMs ?? i.startMs;
      if (at !== null) cancelledSlots.add(slotOfMs(at));
    } else {
      for (const at of [i.startMs, i.originalMs]) if (at !== null) liveSlots.add(slotOfMs(at));
    }
  }

  // Google leads (3 Dec 2026): where Google moved an occurrence, the session moves.
  const startedAt = new Set<string>();                      // slots a live occurrence starts at
  const movedFrom = new Map<string, GInstance>();           // original slot → the live occurrence moved away from it
  for (const i of fam.instances) {
    if (i.cancelled || i.startMs === null) continue;
    startedAt.add(slotOfMs(i.startMs));
    if (i.originalMs !== null && slotOfMs(i.originalMs) !== slotOfMs(i.startMs)) movedFrom.set(slotOfMs(i.originalMs), i);
  }
  const movingTo = new Set<string>();
  const moveTo = (s: FollowSession, toMs: number, gcalTo: string): FollowAction[] => {
    if (input.newKinds === false) return [];
    const toSlot = slotOfMs(toMs);
    if (toMs <= nowMs || toSlot === slotOfIso(s.session_date)) return [];
    if (movingTo.has(toSlot)) return [];
    // Never onto a time the client already has a session at.
    const taken = [...(input.allSessions ?? []), ...input.clientSessions, ...famSessions]
      .some(o => o.id !== s.id && o.client_id === s.client_id && o.status !== 'cancelled' && slotOfIso(o.session_date) === toSlot);
    if (taken) return [];
    movingTo.add(toSlot);
    return [{ kind: 'moved', clientId, base, session: ref(s), toIso: new Date(toMs).toISOString(), gcalFrom: s.gcal_event_id, gcalTo,
      format: s.session_format ?? null, locationBefore: s.location ?? null, how: 'moved' }];
  };

  // Rule 1: an explicitly deleted occurrence; and (3 Dec) a moved one.
  const explicit = (list: FollowSession[]): FollowAction[] => {
    const out: FollowAction[] = [];
    for (const s of list) {
      const slot = slotOfIso(s.session_date);
      const gid = s.gcal_event_id!;
      if (INSTANCE_ID.test(gid) && byId.has(gid)) {
        const inst = byId.get(gid)!;
        if (inst.cancelled && !liveSlots.has(slot)) out.push({ kind: 'cancelled_occurrence', clientId, seriesId, base, session: ref(s) });
        else if (!inst.cancelled && inst.startMs !== null && slotOfMs(inst.startMs) !== slot) out.push(...moveTo(s, inst.startMs, gid));
        continue;                                   // live: present
      }
      const away = movedFrom.get(slot);
      if (away && away.startMs !== null && !startedAt.has(slot)) { out.push(...moveTo(s, away.startMs, gid)); continue; }
      if (liveSlots.has(slot)) {
        // Present. If the occurrence now belongs to a later part of a split
        // series ("this and following", e.g. a new title), point the session
        // at that part so a move or cancel in the app finds it.
        const holder = liveAt.get(slot);
        if (holder && /_R\d{8}T/.test(holder.masterId) && gid !== holder.masterId && !gid.startsWith(`${holder.masterId}_`)) {
          plan.relinks.push({ id: s.id, from: gid, to: holder.masterId });
        }
        continue;
      }
      if (cancelledSlots.has(slot)) out.push({ kind: 'cancelled_occurrence', clientId, seriesId, base, session: ref(s) });
      // Missing with no answer from Google: never treated as a deletion.
    }
    return out;
  };

  const ending = (how: 'deleted' | 'ended', mark: string, list: FollowSession[], endSeriesRow = true): FollowAction[] => {
    if (!list.length) return [];
    if (undone.seriesEnded.has(`${seriesKey}:${mark}`)) return [];
    return [{ kind: 'series_ended', clientId, seriesId, base, how, sessions: list.map(ref), endSeries: !!series && endSeriesRow, mark }];
  };

  // A one-off event (nothing repeats). Deleted → one cancelled occurrence per
  // session tied to it; live → present (if Google moved it, that's drift).
  const oneOff = !series && fam.instances.length === 0 && !fam.masters.some(isRepeating)
    && !famSessions.some(s => INSTANCE_ID.test(s.gcal_event_id!));
  if (oneOff) {
    if (live.length) {
      // Live, but Google has it at another time: it was moved.
      const at = live.length === 1 && famSessions.length === 1 ? live[0].startLocal : null;
      if (at && at !== slotOfIso(famSessions[0].session_date)) return { actions: moveTo(famSessions[0], msOfLocal(at), live[0].id) };
      return { actions: [] };
    }
    return { actions: famSessions.map(s => ({ kind: 'cancelled_occurrence' as const, clientId, seriesId, base, session: ref(s) })) };
  }

  // 2a. Every part deleted in Google (explicitly cancelled / 410).
  if (live.length === 0) {
    const mark = `deleted:${fam.masters.map(m => m.id).sort().join(',')}`;
    const acts = ending('deleted', mark, famSessions);
    return { actions: acts, skip: acts.length ? undefined : 'ending was undone' };
  }

  const recurring = live.filter(m => m.recurrence?.length);
  if (recurring.length !== live.length) return { actions: explicit(famSessions), skip: 'mixed one-off and repeating events' };
  const rules = new Map<string, Rrule>();
  for (const m of recurring) {
    const rr = parseRrule(m.recurrence);
    if (!isPlainWeekly(rr, m.startLocal)) return { actions: explicit(famSessions), skip: 'repeat rule the app does not follow' };
    rules.set(m.id, rr);
  }
  const rhythmOk = recurring.every(m => m.dublinZone);

  // 2b. The newest part was deleted (e.g. the "this and following" half the
  //     app had already followed): the series ends where that part began.
  const byStart = fam.masters
    .map(m => ({ m, at: masterStartMs(m) }))
    .filter((x): x is { m: GMaster; at: number } => x.at !== null)
    .sort((a, b) => b.at - a.at);
  const newest = byStart[0];
  if (newest && newest.m.state === 'cancelled' && isRepeating(newest.m)) {
    const ended = famSessions.filter(s => new Date(s.session_date).getTime() >= newest.at && !liveSlots.has(slotOfIso(s.session_date)));
    const rest = famSessions.filter(s => !ended.includes(s));
    return { actions: [...explicit(rest), ...ending('deleted', `deleted:${newest.m.id}`, ended)] };
  }

  // 2c. The repeat now ends (UNTIL / COUNT), and the end is well inside the
  //     window so a continuation would have been seen.
  let familyEndMs = -Infinity;
  for (const m of recurring) familyEndMs = Math.max(familyEndMs, lastRhythmMs(m, rules.get(m.id)!));
  const finite = familyEndMs !== Infinity;
  if (finite) {
    const endKnown = rhythmOk && familyEndMs + END_MARGIN_DAYS * DAY < input.windowEnd.getTime();
    const after = famSessions.filter(s => new Date(s.session_date).getTime() > familyEndMs && !liveSlots.has(slotOfIso(s.session_date)));
    const rest = famSessions.filter(s => !after.includes(s));
    if (!endKnown) return { actions: explicit(rest), skip: after.length ? 'repeat ends further out than the app can be sure of yet' : undefined };
    return { actions: [...explicit(rest), ...ending('ended', `ended:${familyEndMs}`, after)] };
  }

  // 3. The series' repeat changed in Google.
  const governing = [...recurring].sort((a, b) => msOfLocal(b.startLocal!) - msOfLocal(a.startLocal!))[0];
  const gRule = rules.get(governing.id)!;

  // 2d. One part of the repeat ended (UNTIL / COUNT: "this and following" moved
  //     the series to another weekday or time) while a later part carries on.
  //     Sessions on the ended part's rhythm, after its last date, that no live
  //     occurrence covers are ended with it. A frequency change on the same
  //     weekday and time is step 3's job instead.
  const intervalPath = !!series && gRule.interval !== series.interval_weeks && rhythmOk
    && weekdayOf(utcToDublinLocal(series.anchor_at)) === weekdayOf(governing.startLocal!)
    && utcToDublinLocal(series.anchor_at).slice(11, 16) === governing.startLocal!.slice(11, 16);
  if (!intervalPath && rhythmOk) {
    const ended: FollowSession[] = [];
    const ends: number[] = [];
    for (const s of famSessions) {
      const slot = slotOfIso(s.session_date);
      if (liveSlots.has(slot)) continue;
      const ms = new Date(s.session_date).getTime();
      for (const m of recurring) {
        const last = lastRhythmMs(m, rules.get(m.id)!);
        if (!Number.isFinite(last) || ms <= last || last + END_MARGIN_DAYS * DAY >= input.windowEnd.getTime()) continue;
        if (!onRhythmLocal(m.startLocal!, rules.get(m.id)!.interval, slot)) continue;
        ended.push(s); ends.push(last);
        break;
      }
    }
    if (ended.length) {
      const rest = famSessions.filter(s => !ended.includes(s));
      return { actions: [...explicit(rest), ...ending('ended', `ended-part:${Math.max(...ends)}`, ended, false)] };
    }
  }
  if (series && gRule.interval === series.interval_weeks && undone.intervalSeries.has(series.id)) {
    plan.clearMarks.push(series.id);                         // Google matches the app again
  }
  if (series && gRule.interval !== series.interval_weeks) {
    const anchorLocal = utcToDublinLocal(series.anchor_at);
    const anchorAfter = new Date(localDublinToUtcIso(governing.startLocal!)).toISOString();
    const why = !rhythmOk ? 'repeat is not on Irish time'
      : weekdayOf(anchorLocal) !== weekdayOf(governing.startLocal!) || anchorLocal.slice(11, 16) !== governing.startLocal!.slice(11, 16)
        ? 'repeat moved to another day or time'
        : undone.seriesIntervals.has(intervalMark(series.id, gRule.interval, governing.id, anchorAfter)) ? 'interval change was undone'
          : null;
    if (why) return { actions: explicit(famSessions), skip: why };

    const cancel = famSessions.filter(s => {
      const slot = slotOfIso(s.session_date);
      return !liveSlots.has(slot) && onRhythmLocal(anchorLocal, series.interval_weeks, slot);
    });
    const coverUntil = Math.max(...famSessions.map(s => new Date(s.session_date).getTime()));
    const near = NEAR_DAYS * DAY;
    const clientTaken = input.clientSessions
      .filter(c => c.client_id === clientId)
      .map(c => new Date(c.session_date).getTime());
    const add: string[] = [];
    for (const i of fam.instances) {
      if (add.length >= MAX_GAP_FILL) break;
      if (i.cancelled || i.masterId !== governing.id || i.startMs === null) continue;
      if (i.originalMs !== null && i.originalMs !== i.startMs) continue;   // moved: not a rhythm date
      if (i.startMs <= nowMs || i.startMs > coverUntil) continue;
      if (clientTaken.some(t => Math.abs(t - i.startMs!) <= near)) continue;
      add.push(new Date(i.startMs).toISOString());
    }
    add.sort();
    const latestLive = [...input.clientSessions, ...famSessions]
      .filter(c => c.client_id === clientId && c.status !== 'cancelled' && c.gcal_event_id && baseOf(c.gcal_event_id) === base && c.session_format)
      .sort((a, b) => new Date(b.session_date).getTime() - new Date(a.session_date).getTime())[0];
    const template: SessionTemplate | null = latestLive ? {
      session_format: latestLive.session_format!,
      location: latestLive.location ?? null,
      fee: latestLive.fee ?? 0,
      format_confirmed: latestLive.format_confirmed ?? true,
    } : null;
    const startMs = msOfLocal(governing.startLocal!);
    const cancelIds = new Set(cancel.map(c => c.id));
    const relink = famSessions
      .filter(s => !cancelIds.has(s.id) && s.gcal_event_id !== governing.id && new Date(s.session_date).getTime() >= startMs)
      .map(s => ({ id: s.id, gcal_event_id: s.gcal_event_id! }));
    return {
      actions: [{
        kind: 'interval_changed', clientId, seriesId: series.id, base,
        from: series.interval_weeks, to: gRule.interval,
        anchorBefore: new Date(series.anchor_at).toISOString(),
        anchorAfter,
        gcalBefore: series.gcal_event_id, gcalAfter: governing.id,
        cancel: cancel.map(ref), add: template ? add : [], template, relink,
      }],
    };
  }

  return { actions: explicit(famSessions) };
}

// ── Google leads: new events, replaced series, cancelled-here-still-there ───

/** Format from what the event itself says. A "Format:" line in the description
 *  (what the app writes) or a word in the title is a sign; anything else is
 *  in person with `confirmed` false: no reminder goes out until Owen confirms
 *  (18 Nov 2026: a guessed format once sent the wrong reminder). */
export function formatFromEvent(e: { title?: string; description?: string }): { format: 'online' | 'in_person'; confirmed: boolean } {
  const line = /^\s*format\s*[:\-–—]\s*(online|in[ -]?person)\b/im.exec(e.description ?? '');
  if (line) return { format: /online/i.test(line[1]) ? 'online' : 'in_person', confirmed: true };
  if (/\bonline\b/i.test(e.title ?? '')) return { format: 'online', confirmed: true };
  if (/\bin[ -]?person\b/i.test(e.title ?? '')) return { format: 'in_person', confirmed: true };
  return { format: 'in_person', confirmed: false };
}

interface Candidate { e: MappedEvent; clientId: string; ms: number; base: string }

function googleLeads(input: FollowInput, plan: FollowPlan): void {
  const nowMs = input.now.getTime();
  const windowMs = input.windowEnd.getTime();
  const clients = input.clients ?? [];
  const events = input.events ?? [];
  const all = input.allSessions ?? [];
  if (!clients.length || !events.length) return;
  const { undone } = input;
  const followed = input.followedCancelled ?? new Set<string>();
  const cancelling = new Set<string>();
  for (const a of plan.actions) for (const r of cancelledBy(a)) cancelling.add(r.id);
  const live = all.filter(s => s.status !== 'cancelled' && !cancelling.has(s.id));
  const cancelled = all.filter(s => s.status === 'cancelled');
  const sessionBase = (s: FollowSession) => (s.gcal_event_id ? baseOf(s.gcal_event_id) : null);
  const used = new Set<string>(plan.actions.filter(isNewKind).map(a => (a.kind === 'moved' ? a.session.id : a.kind === 'reinstated' ? a.session.id : '')).filter(Boolean));
  const taken = new Set<string>();                           // `${client}@${slot}` claimed by this run's additions

  const reinstates: FollowAction[] = [];
  const candidates: Candidate[] = [];
  const sorted = [...events].sort((a, b) => a.start.localeCompare(b.start));
  for (const e of sorted) {
    if (e.allDay || e.free || e.foreign) continue;          // only timed events Owen organised that block time
    const ms = new Date(e.start).getTime();
    if (!(ms > nowMs && ms <= windowMs)) continue;
    const clientId = matchOneActiveClient(e.title ?? '', clients);
    if (!clientId) continue;                                  // strict: full name, or name part + "session"/"client"
    const slot = slotOfMs(ms);
    const origSlot = e.originalStart ? slotOfIso(e.originalStart) : slot;
    const base = baseOf(e.recurringEventId ?? e.id);
    if (undone.events.has(e.id)) continue;

    // Claimed by a live session: its own event, the series' occurrence at this
    // (or the original) slot, or the same client at the same time.
    const claimed = live.some(s => s.gcal_event_id === e.id
      || (sessionBase(s) === base && (slotOfIso(s.session_date) === slot || slotOfIso(s.session_date) === origSlot))
      || (s.client_id === clientId && slotOfIso(s.session_date) === slot));
    if (claimed) continue;

    // A cancelled session of this event: who cancelled it decides.
    const cancelledHere = cancelled.find(s => s.gcal_event_id === e.id
      || (sessionBase(s) === base && slotOfIso(s.session_date) === slot)
      || (s.client_id === clientId && slotOfIso(s.session_date) === slot));
    if (cancelledHere) {
      const c = cancelledHere;
      if (isSettled(c) || undone.sessionIds.has(c.id) || used.has(c.id)) continue;
      const fresh = (iso?: string | null) => !!iso && nowMs - new Date(iso).getTime() < RECENT_APP_CANCEL_DAYS * DAY && new Date(iso).getTime() <= nowMs + 60_000;
      if (c.deleted_at) {
        // "Booked by mistake" is the app's own act: retry Google if it is recent, else leave it.
        if (fresh(c.deleted_at) && (!e.recurringEventId || INSTANCE_ID.test(e.id))) plan.googleDeletes.push({ sessionId: c.id, clientId, eventId: e.id });
        continue;
      }
      if (fresh(c.cancelled_at)) {
        // The app's own cancellation, whose Google delete failed: delete ONLY this occurrence again.
        if (!e.recurringEventId || INSTANCE_ID.test(e.id)) plan.googleDeletes.push({ sessionId: c.id, clientId, eventId: e.id });
        continue;
      }
      if (c.cancelled_at || followed.has(c.id)) {
        // Cancelled a while ago (or because Google deleted it), and Google has it again: Google wins.
        used.add(c.id);
        reinstates.push({
          kind: 'reinstated', clientId, base, session: ref(c), gcalTo: e.id, gcalBefore: c.gcal_event_id ?? null,
          cancelBefore: { cancelled_at: c.cancelled_at ?? null, cancelled_by: c.cancelled_by ?? null, cancellation_notice: c.cancellation_notice ?? null, fee_waived_at: c.fee_waived_at ?? null },
        });
      } else plan.skipped.push({ base, reason: 'cancelled here, unknown when: left on the card' });
      continue;
    }

    // The same series, a few days from a session the app may have moved (its
    // write to Google failed): leave it for the card rather than add a twin.
    const nearMoved = live.some(s => s.client_id === clientId && sessionBase(s) === base
      && Math.abs(new Date(s.session_date).getTime() - ms) <= NEAR_DAYS * DAY);
    if (nearMoved) { plan.skipped.push({ base, reason: 'close to a session of the same series: maybe moved in the app' }); continue; }
    const key = `${clientId}@${slot}`;
    if (taken.has(key)) continue;
    taken.add(key);
    candidates.push({ e, clientId, ms, base });
  }

  // A cancelled session and a new event close together for the same client:
  // Google moved it (a Tuesday series ended and a Monday series created, or
  // an event deleted and made again). Pair nearest first, one to one.
  const budget = { left: Math.max(0, MAX_ADD_MOVE_PER_RUN - plan.actions.filter(isNewKind).length) };
  const take = () => (budget.left > 0 ? (budget.left--, true) : false);
  const cancelRefs: { ref: SessionRef; clientId: string }[] = [];
  for (const a of plan.actions) {
    if (a.kind === 'cancelled_occurrence') cancelRefs.push({ ref: a.session, clientId: a.clientId });
    else if (a.kind === 'series_ended') for (const r of a.sessions) cancelRefs.push({ ref: r, clientId: a.clientId });
  }
  const byId = new Map(input.sessions.map(s => [s.id, s]));
  const pairs: { ref: SessionRef; cand: Candidate; dist: number }[] = [];
  for (const cr of cancelRefs) {
    for (const cand of candidates) {
      if (cand.clientId !== cr.clientId) continue;
      const dist = Math.abs(cand.ms - new Date(cr.ref.session_date).getTime());
      if (dist <= NEAR_DAYS * DAY) pairs.push({ ref: cr.ref, cand, dist });
    }
  }
  pairs.sort((a, b) => a.dist - b.dist || a.cand.ms - b.cand.ms);
  const refDone = new Set<string>();
  const candDone = new Set<Candidate>();
  const chosen: { ref: SessionRef; cand: Candidate }[] = [];
  for (const p of pairs) {
    if (refDone.has(p.ref.id) || candDone.has(p.cand)) continue;
    refDone.add(p.ref.id); candDone.add(p.cand); chosen.push(p);
  }
  chosen.sort((a, b) => a.cand.ms - b.cand.ms);
  const moves: FollowAction[] = [];
  const leave = new Set<string>();                            // paired but over the cap: untouched until the next run
  for (const c of chosen) {
    const s = byId.get(c.ref.id);
    if (!s || !take()) { leave.add(c.ref.id); continue; }
    moves.push({ kind: 'moved', clientId: c.cand.clientId, base: baseOf(s.gcal_event_id ?? c.cand.base), session: { id: s.id, session_date: new Date(s.session_date).toISOString() },
      toIso: new Date(c.cand.ms).toISOString(), gcalFrom: s.gcal_event_id, gcalTo: c.cand.e.id,
      format: s.session_format ?? null, locationBefore: s.location ?? null, how: 'replaced' });
  }
  // Paired sessions are no longer cancelled; neither are those left for next run.
  const out = new Set<string>([...refDone, ...leave]);
  plan.actions = plan.actions.flatMap((a): FollowAction[] => {
    if (a.kind === 'cancelled_occurrence') return out.has(a.session.id) ? [] : [a];
    if (a.kind === 'series_ended') {
      const sessions = a.sessions.filter(r => !out.has(r.id));
      return sessions.length || a.endSeries ? [{ ...a, sessions }] : [];
    }
    return [a];
  });

  // A cancelled session with the client keeping a session within a few days
  // from another Google event is a replacement, not a loss.
  const keeps = [...live, ...candidates.map(c => ({ client_id: c.clientId, session_date: new Date(c.ms).toISOString(), gcal_event_id: c.e.id } as FollowSession))];
  for (const a of plan.actions) {
    const mark = (r: SessionRef, clientId: string, base: string) => {
      const t = new Date(r.session_date).getTime();
      r.replaced = keeps.some(k => k.client_id === clientId && k.gcal_event_id && baseOf(k.gcal_event_id) !== base
        && Math.abs(new Date(k.session_date).getTime() - t) <= NEAR_DAYS * DAY && new Date(k.session_date).getTime() !== t);
    };
    if (a.kind === 'cancelled_occurrence') mark(a.session, a.clientId, a.base);
    else if (a.kind === 'series_ended') for (const r of a.sessions) mark(r, a.clientId, a.base);
  }

  plan.actions.push(...moves);
  for (const r of reinstates) if (take()) plan.actions.push(r);
  for (const cand of candidates) {
    if (candDone.has(cand)) continue;
    if (!take()) break;
    const client = clients.find(c => c.id === cand.clientId)!;
    const { format, confirmed } = formatFromEvent(cand.e);
    const lastFee = [...all, ...input.clientSessions].filter(s => s.client_id === cand.clientId && s.status !== 'cancelled' && typeof s.fee === 'number')
      .sort((a, b) => b.session_date.localeCompare(a.session_date))[0]?.fee ?? 0;
    plan.actions.push({ kind: 'added', clientId: cand.clientId, base: cand.base, eventId: cand.e.id, startIso: new Date(cand.ms).toISOString(),
      format, confirmed, fee: feeForNewSession(client.session_fee, lastFee) });
  }
  plan.googleDeletes = plan.googleDeletes.slice(0, MAX_GOOGLE_DELETES_PER_RUN);
  keepSeriesInStep(input, plan);
}

/**
 * The client's `session_series` row follows a rhythm Google moved (Tuesday
 * series ended, Monday series created): re-pointed at the NEW Google series
 * (its base id, the first new occurrence as anchor, the interval of its
 * dates) so "How often" still works. Only when exactly one new repeating
 * series matches that client; otherwise the row is left to end. Recorded as
 * an interval_changed (undo puts the row back).
 */
function keepSeriesInStep(input: FollowInput, plan: FollowPlan): void {
  const clients = input.clients ?? [];
  const nowMs = input.now.getTime();
  for (const a of [...plan.actions]) {
    if (a.kind !== 'series_ended' || !a.seriesId) continue;
    const series = input.series.find(r => r.id === a.seriesId);
    if (!series || series.change_lock_until && new Date(series.change_lock_until).getTime() > nowMs) continue;
    if (plan.actions.some(x => x.kind === 'interval_changed' && x.seriesId === series.id)) continue;
    const anchorLocal = utcToDublinLocal(series.anchor_at);
    const sameRhythm = (local: string) => weekdayOf(local) === weekdayOf(anchorLocal) && local.slice(11, 16) === anchorLocal.slice(11, 16);
    const mine = (input.events ?? []).filter(e => !e.allDay && !e.free && !e.foreign && e.recurringEventId
      && new Date(e.start).getTime() > nowMs && matchOneActiveClient(e.title ?? '', clients) === series.client_id
      && !(e.originalStart && slotOfIso(e.originalStart) !== slotOfIso(e.start)))
      .filter(e => !sameRhythm(slotOfIso(e.start)));
    const groups = new Map<string, MappedEvent[]>();
    for (const e of mine) {
      const b = baseOf(e.recurringEventId!);
      groups.set(b, [...(groups.get(b) ?? []), e]);
    }
    if (groups.size !== 1) continue;                          // none, or more than one: leave it off
    const [base, evs] = [...groups.entries()][0];
    evs.sort((x, y) => x.start.localeCompare(y.start));
    if (evs.length < 2) continue;                             // can't tell the rhythm from one date
    const gaps = evs.slice(1).map((e, i) => daysBetweenLocal(slotOfIso(evs[i].start), slotOfIso(e.start)));
    const step = gaps[0];
    if (step % 7 !== 0 || step < 7 || step > 28 || gaps.some(g => g !== step)) continue;
    if (new Set(evs.map(e => slotOfIso(e.start).slice(11, 16))).size !== 1) continue;
    // The master (not an instance) id: the series row stores the repeat's own id.
    const gcalAfter = evs[0].recurringEventId!;
    if (a.endSeries) a.endSeries = false;                     // the row carries on, on the new series
    plan.actions.push({
      kind: 'interval_changed', clientId: series.client_id, seriesId: series.id, base,
      from: series.interval_weeks, to: step / 7,
      anchorBefore: new Date(series.anchor_at).toISOString(), anchorAfter: new Date(evs[0].start).toISOString(),
      gcalBefore: series.gcal_event_id, gcalAfter,
      cancel: [], add: [], template: null, relink: [],
    });
  }
}

// ── Reading Google ─────────────────────────────────────────────────────────

/** Thrown when an instance list doesn't fit the page cap: nothing is known. */
export class FollowIncomplete extends Error {}

function httpStatus(err: unknown): number | null {
  const e = err as { code?: number | string; status?: number; response?: { status?: number } };
  const n = Number(e?.code ?? e?.status ?? e?.response?.status);
  return Number.isFinite(n) ? n : null;
}

const DUBLIN_ZONES = new Set(['Europe/Dublin', 'Europe/London']);

function toMaster(id: string, e: EventLike): GMaster {
  const dt = e.start?.dateTime ?? null;
  // Someone else's invitation is never Owen's session to change.
  const foreign = !!e.organizer && e.organizer.self !== true;
  return {
    id,
    state: foreign ? 'unknown' : e.status === 'cancelled' ? 'cancelled' : 'live',
    recurrence: e.recurrence?.length ? e.recurrence : null,
    startLocal: dt ? slotOfIso(dt) : null,
    allDay: !dt && !!e.start?.date,
    dublinZone: !e.start?.timeZone || DUBLIN_ZONES.has(e.start.timeZone),
  };
}

function toInstance(i: EventLike, masterId: string): GInstance | null {
  if (!i.id) return null;
  const st = i.start?.dateTime ? new Date(i.start.dateTime).getTime() : null;
  const orig = i.originalStartTime?.dateTime ? new Date(i.originalStartTime.dateTime).getTime() : null;
  if (st === null && orig === null) return null;              // all-day or unreadable
  return { id: i.id, masterId: i.recurringEventId ?? masterId, cancelled: i.status === 'cancelled', startMs: st, originalMs: orig };
}

/**
 * Read, for each Google family the given sessions are tied to, its events and
 * every occurrence (deleted ones included) from a few weeks before now to a
 * few weeks after the family's latest session. A session on a date the rule
 * generates with no occurrence in that list is looked up by its occurrence id
 * (live = moved, cancelled = deleted, 404 = unknown). Throws on any other
 * Google error or an over-long list: the caller then does nothing.
 */
export async function fetchFamilies(
  cal: CalLike,
  sessions: FollowSession[],
  series: FollowSeries[],
  windowEvents: MappedEvent[],
  now: Date,
): Promise<Map<string, GFamily>> {
  const byBase = new Map<string, FollowSession[]>();
  for (const s of sessions) {
    if (!s.gcal_event_id) continue;
    const b = baseOf(s.gcal_event_id);
    byBase.set(b, [...(byBase.get(b) ?? []), s]);
  }
  const out = new Map<string, GFamily>();
  const lookups: { base: string; masterId: string; slot: string }[] = [];
  for (const [base, list] of byBase) {
    const masterIds = new Set<string>([base]);
    for (const s of list) if (!INSTANCE_ID.test(s.gcal_event_id!)) masterIds.add(s.gcal_event_id!);
    for (const r of series) if (r.gcal_event_id && baseOf(r.gcal_event_id) === base) masterIds.add(r.gcal_event_id);
    for (const e of windowEvents) if (e.recurringEventId && baseOf(e.recurringEventId) === base) masterIds.add(e.recurringEventId);

    // A one-off event that the window read already saw live needs no call.
    const seen = windowEvents.find(e => e.id === base && !e.recurringEventId);
    if (masterIds.size === 1 && seen) {
      out.set(base, { base, masters: [{
        id: base, state: seen.foreign ? 'unknown' : 'live', recurrence: null,
        startLocal: seen.allDay ? null : slotOfIso(seen.start), allDay: !!seen.allDay, dublinZone: true,
      }], instances: [] });
      continue;
    }

    const coverUntil = Math.max(...list.map(s => new Date(s.session_date).getTime())) + READ_MARGIN_DAYS * DAY;
    const masters: GMaster[] = [];
    const instances: GInstance[] = [];
    for (const id of masterIds) {
      let m: GMaster;
      try {
        m = toMaster(id, (await cal.events.get({ calendarId: 'primary', eventId: id })).data);
      } catch (err) {
        const code = httpStatus(err);
        if (code === 410) m = { id, state: 'cancelled', recurrence: null, startLocal: null, allDay: false, dublinZone: true };
        else if (code === 404) {
          m = { id, state: 'unknown', recurrence: null, startLocal: null, allDay: false, dublinZone: true };
        } else throw err;
      }
      masters.push(m);
      if (m.state !== 'live' || !m.recurrence) continue;
      let pageToken: string | undefined;
      for (let page = 0; ; page++) {
        if (page >= INSTANCE_PAGES) throw new FollowIncomplete(`instances of ${id} did not fit`);
        const { data } = await cal.events.instances({
          calendarId: 'primary', eventId: id, showDeleted: true, maxResults: 250, pageToken,
          timeMin: new Date(now.getTime() - READ_MARGIN_DAYS * DAY).toISOString(),
          timeMax: new Date(coverUntil).toISOString(),
        });
        for (const i of data.items ?? []) {
          const inst = toInstance(i, id);
          if (inst) instances.push(inst);
        }
        pageToken = data.nextPageToken ?? undefined;
        if (!pageToken) break;
      }
    }

    // A date the rule generates but that an EXDATE on the master removes:
    // "delete this event" as some apps (the iPhone one) record it. That is
    // explicit evidence, so it counts as a deleted occurrence.
    const covered = new Set<string>();
    for (const i of instances) for (const at of [i.startMs, i.originalMs]) if (at !== null) covered.add(slotOfMs(at));
    for (const m of masters) {
      if (m.state !== 'live' || !m.recurrence || !m.dublinZone) continue;
      const rr = parseRrule(m.recurrence);
      if (!rr || !isPlainWeekly(rr, m.startLocal)) continue;
      for (const ms of parseExdates(m.recurrence)) {
        const slot = slotOfMs(ms);
        if (covered.has(slot) || !onMasterRhythm(m, rr, slot)) continue;
        instances.push({ id: `${m.id}_${utcStamp(ms)}Z`, masterId: m.id, cancelled: true, startMs: null, originalMs: ms });
        covered.add(slot);
      }
    }

    // Sessions on a date a live rule generates but still with no occurrence:
    // ask Google about that exact occurrence (after all families are read).
    for (const s of list) {
      const slot = slotOfIso(s.session_date);
      if (covered.has(slot) || INSTANCE_ID.test(s.gcal_event_id!) && instances.some(i => i.id === s.gcal_event_id)) continue;
      for (const m of masters) {
        if (m.state !== 'live' || !m.recurrence || !m.dublinZone) continue;
        const rr = parseRrule(m.recurrence);
        if (!rr || !isPlainWeekly(rr, m.startLocal) || !onMasterRhythm(m, rr, slot)) continue;
        lookups.push({ base, masterId: m.id, slot });
        covered.add(slot);
        break;
      }
    }
    out.set(base, { base, masters, instances });
  }

  // At most MAX_PROBES lookups a run, starting at a different place each run,
  // so a few occurrences that always 404 can't crowd out all the others.
  const start = lookups.length ? Math.floor(now.getTime() / 300_000) % lookups.length : 0;
  const chosen = [...lookups.slice(start), ...lookups.slice(0, start)].slice(0, MAX_PROBES);
  for (const l of chosen) {
    const iid = `${l.masterId}_${utcStamp(msOfLocal(l.slot))}Z`;
    const fam = out.get(l.base)!;
    try {
      const inst = toInstance((await cal.events.get({ calendarId: 'primary', eventId: iid })).data, l.masterId);
      if (inst) fam.instances.push(inst);
    } catch (err) {
      const code = httpStatus(err);
      if (code === 410) fam.instances.push({ id: iid, masterId: l.masterId, cancelled: true, startMs: null, originalMs: msOfLocal(l.slot) });
      else if (code !== 404) throw err;                       // 404: unknown, no action
    }
  }
  return out;
}

// ── Applying ───────────────────────────────────────────────────────────────

export interface NewSessionRow {
  client_id: string;
  session_date: string;
  session_format: string;
  format_confirmed: boolean;
  location: string | null;
  fee: number;
  gcal_event_id: string;
}

export interface NewFollowedChange {
  kind: FollowedKind;
  client_id: string;
  session_id: string | null;
  series_id: string | null;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface FollowedChangeRow extends NewFollowedChange {
  id: string;
  applied_at: string;
  undone_at: string | null;
}

export interface SeriesPatch { interval_weeks?: number; anchor_at?: string; gcal_event_id?: string | null; active?: boolean; ended_at?: string | null }

/** Everything the follow step reads and writes in the database. */
export interface FollowStore {
  /** False until the calendar_followed_changes migration is applied: then
   *  nothing is followed (every change must be recorded to be undoable). */
  ready(): Promise<boolean>;
  loadInput(now: Date): Promise<Omit<FollowInput, 'now' | 'windowEnd' | 'families' | 'events' | 'newKinds'> | null>;
  /** Sessions cancelled by followed changes in the last 24 hours (not undone),
   *  counted inside the window at the time; null when unreadable. */
  cancelledLast24h(now: Date): Promise<number | null>;
  /** scheduled → cancelled; returns the ids actually changed. */
  cancelSessions(ids: string[]): Promise<string[]>;
  /** cancelled → scheduled; returns the ids actually changed (one booked
   *  slot can't hold two live sessions, so a clash just skips that one). */
  restoreSessions(ids: string[]): Promise<string[]>;
  insertSessions(rows: NewSessionRow[]): Promise<SessionRef[]>;
  /** Re-point scheduled sessions from one Google id to another (only where
   *  the id is still `from`); returns the ids changed. */
  relinkSessions(moves: { id: string; from: string; to: string }[]): Promise<string[]>;
  /** Conditional: applies only when every `expect` field still matches AND
   *  the series isn't locked by a change from the app. */
  updateSeries(id: string, patch: SeriesPatch, expect: SeriesPatch): Promise<boolean>;
  /** Stop honouring undone interval marks for these series (Google matches
   *  the app again, so a later change in Google is a new one). */
  clearIntervalMarks(seriesIds: string[], now: Date): Promise<void>;
  /** True when the database accepts the kinds 'moved', 'added', 'reinstated'
   *  (migration calendar_followed_kinds.sql). Until then none is decided. */
  newKindsReady(): Promise<boolean>;
  /** Conditional move: only while the session is still scheduled at `expect`. */
  moveSession(id: string, to: { session_date: string; gcal_event_id: string | null; location: string | null }, expect: { session_date: string; gcal_event_id: string | null }): Promise<boolean>;
  /** cancelled → scheduled for a session Google has again; clears what the
   *  cancellation recorded. Conditional on it still being cancelled (not deleted). */
  reinstateSession(id: string, gcalEventId: string): Promise<boolean>;
  /** Undo of a reinstatement: cancelled again, with what it recorded before. */
  unreinstateSession(id: string, before: { gcal_event_id: string | null; cancelled_at: string | null; cancelled_by: string | null; cancellation_notice: string | null; fee_waived_at: string | null }, expectGcal: string): Promise<boolean>;
  /** Undo of an addition: cancels the session (and marks it deleted when it
   *  never had any activity). Only while it is still scheduled and unpaid. */
  discardSession(id: string, now: Date): Promise<boolean>;
  recordChange(c: NewFollowedChange, now: Date): Promise<boolean>;
  listChanges(since: Date): Promise<FollowedChangeRow[] | null>;
  /** Marks a change undone if it is recent and not undone yet; returns it. */
  claimUndo(id: string, now: Date): Promise<FollowedChangeRow | null>;
  releaseUndo(id: string): Promise<void>;
}

export interface ApplyResult { applied: number; cancelled: number; added: number; moved: number; reinstated: number; errors: string[] }

export async function applyFollowPlan(
  store: FollowStore,
  plan: FollowPlan,
  now: Date,
  windowEnd: Date,
  addressFor: (utcIso: string) => string | null = () => null,
  onlineLocation: string | null = null,
): Promise<ApplyResult> {
  const res: ApplyResult = { applied: 0, cancelled: 0, added: 0, moved: 0, reinstated: 0, errors: [] };
  let newBlocked = false;
  const inWindow = (ids: Set<string>, refs: SessionRef[]) =>
    refs.filter(r => ids.has(r.id) && !r.replaced && new Date(r.session_date).getTime() <= windowEnd.getTime()).length;
  for (const a of plan.actions) {
    if (a.kind === 'cancelled_occurrence') {
      const done = await store.cancelSessions([a.session.id]);
      if (!done.length) continue;                               // changed meanwhile
      const ok = await store.recordChange({
        kind: a.kind, client_id: a.clientId, session_id: a.session.id, series_id: a.seriesId,
        before: { status: 'scheduled', session_date: a.session.session_date, base: a.base },
        after: { status: 'cancelled', reason: 'deleted_in_google', cancelled_in_window: inWindow(new Set(done), [a.session]) },
      }, now);
      if (!ok) { await store.restoreSessions(done); res.errors.push('could not record a change; undid it'); break; }
      res.applied++; res.cancelled += done.length;
    } else if (a.kind === 'series_ended') {
      const done = new Set(await store.cancelSessions(a.sessions.map(s => s.id)));
      const ended = a.endSeries && a.seriesId
        ? await store.updateSeries(a.seriesId, { active: false, ended_at: now.toISOString() }, { active: true })
        : false;
      if (!done.size && !ended) continue;
      const sessions = a.sessions.filter(s => done.has(s.id));
      const ok = await store.recordChange({
        kind: a.kind, client_id: a.clientId, session_id: null, series_id: a.seriesId,
        before: { sessions, series_active: ended ? true : null, base: a.base },
        after: { status: 'cancelled', series_active: ended ? false : null, how: a.how, mark: a.mark, cancelled_in_window: inWindow(done, a.sessions) },
      }, now);
      if (!ok) {
        await store.restoreSessions([...done]);
        if (ended && a.seriesId) await store.updateSeries(a.seriesId, { active: true, ended_at: null }, { active: false });
        res.errors.push('could not record a change; undid it');
        break;
      }
      res.applied++; res.cancelled += done.size;
    } else if (a.kind === 'moved') {
      if (newBlocked) continue;
      const locationTo = a.format === 'in_person' ? (addressFor(a.toIso) ?? a.locationBefore) : a.locationBefore;
      const to = { session_date: a.toIso, gcal_event_id: a.gcalTo, location: locationTo };
      const from = { session_date: a.session.session_date, gcal_event_id: a.gcalFrom, location: a.locationBefore };
      if (!(await store.moveSession(a.session.id, to, { session_date: from.session_date, gcal_event_id: from.gcal_event_id }))) continue;
      const ok = await store.recordChange({
        kind: 'moved', client_id: a.clientId, session_id: a.session.id, series_id: null,
        before: { ...from, base: a.base }, after: { ...to, how: a.how },
      }, now);
      if (!ok) {
        await store.moveSession(a.session.id, from, { session_date: to.session_date, gcal_event_id: to.gcal_event_id });
        res.errors.push('could not record a move; undid it'); newBlocked = true; continue;
      }
      res.applied++; res.moved++;
    } else if (a.kind === 'added') {
      if (newBlocked) continue;
      const [row] = await store.insertSessions([{
        client_id: a.clientId, session_date: a.startIso, session_format: a.format, format_confirmed: a.confirmed,
        location: a.format === 'in_person' ? addressFor(a.startIso) : onlineLocation, fee: a.fee, gcal_event_id: a.eventId,
      }]);
      if (!row) continue;                                       // a session is already there
      const ok = await store.recordChange({
        kind: 'added', client_id: a.clientId, session_id: row.id, series_id: null,
        before: { base: a.base },
        after: { added: [row], gcal_event_id: a.eventId, session_date: row.session_date, format: a.format, format_confirmed: a.confirmed },
      }, now);
      if (!ok) { await store.discardSession(row.id, now); res.errors.push('could not record an addition; undid it'); newBlocked = true; continue; }
      res.applied++; res.added++;
    } else if (a.kind === 'reinstated') {
      if (newBlocked) continue;
      if (!(await store.reinstateSession(a.session.id, a.gcalTo))) continue;
      const ok = await store.recordChange({
        kind: 'reinstated', client_id: a.clientId, session_id: a.session.id, series_id: null,
        before: { ...a.cancelBefore, gcal_event_id: a.gcalBefore, session_date: a.session.session_date, base: a.base },
        after: { status: 'scheduled', gcal_event_id: a.gcalTo, session_date: a.session.session_date },
      }, now);
      if (!ok) {
        await store.unreinstateSession(a.session.id, { ...a.cancelBefore, gcal_event_id: a.gcalBefore }, a.gcalTo);
        res.errors.push('could not record a reinstatement; undid it'); newBlocked = true; continue;
      }
      res.applied++; res.reinstated++;
    } else {
      const moved = await store.updateSeries(
        a.seriesId,
        { interval_weeks: a.to, anchor_at: a.anchorAfter, gcal_event_id: a.gcalAfter },
        { interval_weeks: a.from, gcal_event_id: a.gcalBefore, active: true },
      );
      if (!moved) continue;                                     // changed meanwhile
      const done = new Set(await store.cancelSessions(a.cancel.map(s => s.id)));
      const relinked = new Set(await store.relinkSessions(a.relink.map(r => ({ id: r.id, from: r.gcal_event_id, to: a.gcalAfter }))));
      const added = a.template && a.add.length
        ? await store.insertSessions(a.add.map(d => ({
            client_id: a.clientId, session_date: d,
            session_format: a.template!.session_format,
            format_confirmed: a.template!.format_confirmed,
            location: a.template!.session_format === 'in_person' ? (addressFor(d) ?? a.template!.location) : a.template!.location,
            fee: a.template!.fee,
            gcal_event_id: a.gcalAfter,
          })))
        : [];
      const ok = await store.recordChange({
        kind: a.kind, client_id: a.clientId, session_id: null, series_id: a.seriesId,
        before: {
          interval_weeks: a.from, anchor_at: a.anchorBefore, gcal_event_id: a.gcalBefore, base: a.base,
          cancelled: a.cancel.filter(s => done.has(s.id)),
          relinked: a.relink.filter(r => relinked.has(r.id)),
        },
        after: { interval_weeks: a.to, anchor_at: a.anchorAfter, gcal_event_id: a.gcalAfter, added, cancelled_in_window: inWindow(done, a.cancel) },
      }, now);
      if (!ok) {
        await store.updateSeries(a.seriesId, { interval_weeks: a.from, anchor_at: a.anchorBefore, gcal_event_id: a.gcalBefore }, { interval_weeks: a.to });
        await store.restoreSessions([...done]);
        await store.relinkSessions(a.relink.filter(r => relinked.has(r.id)).map(r => ({ id: r.id, from: a.gcalAfter, to: r.gcal_event_id })));
        await store.cancelSessions(added.map(s => s.id));
        res.errors.push('could not record a change; undid it');
        break;
      }
      res.applied++; res.cancelled += done.size; res.added += added.length;
    }
  }
  return res;
}

export type FollowOutcome = (
  | { status: 'skipped'; reason: 'truncated' | 'not_ready' | 'db' | 'google' }
  | { status: 'nothing'; skipped: FollowPlan['skipped'] }
  | { status: 'held'; wouldCancel: number; touched: number; last24h: number }
  | { status: 'applied'; result: ApplyResult }
) & {
  /** App cancellations whose Google delete was retried this run (one occurrence each). */
  googleDeleted?: number;
};

/**
 * One follow pass, run by the 5-minute calendar job right after it reads the
 * calendar window. Google leads (3 Dec 2026). `cal` is used to READ, and for
 * one write only: deleting a single occurrence in Google again for a session
 * the app cancelled in the last 7 days (the app's own change, whose Google
 * delete failed). It never creates, moves or edits an event.
 */
export async function followGoogle(opts: {
  cal: CalLike;
  events: MappedEvent[];
  truncated: boolean;
  now: Date;
  windowEnd: Date;
  store: FollowStore;
  /** Tell the practice a run was held back (one per Dublin day). */
  alert: (p: { wouldCancel: number; touched: number; last24h: number; now: Date }) => Promise<void>;
  addressFor?: (utcIso: string) => string | null;
  onlineLocation?: string | null;
}): Promise<FollowOutcome> {
  const { cal, events, truncated, now, windowEnd, store } = opts;
  if (truncated) return { status: 'skipped', reason: 'truncated' };
  if (!(await store.ready())) return { status: 'skipped', reason: 'not_ready' };
  const loaded = await store.loadInput(now);
  if (!loaded) return { status: 'skipped', reason: 'db' };
  let families: Map<string, GFamily>;
  try {
    families = await fetchFamilies(cal, loaded.sessions, loaded.series, events, now);
  } catch (err) {
    console.error('[followGoogle] Google read failed, nothing followed:', err instanceof Error ? err.message : String(err));
    return { status: 'skipped', reason: 'google' };
  }
  const newKinds = await store.newKindsReady();
  const plan = decideFollowActions({ ...loaded, now, windowEnd, families, events, newKinds });
  // Bookkeeping first (never a schedule change, so not capped or recorded).
  if (plan.clearMarks.length) await store.clearIntervalMarks(plan.clearMarks, now);
  if (plan.relinks.length) await store.relinkSessions(plan.relinks);

  // The app's own recent cancellations: delete just that occurrence in Google again.
  let googleDeleted = 0;
  for (const d of plan.googleDeletes) {
    try { await deleteEvent(cal, d.eventId); googleDeleted++; }
    catch (err) { console.error('[followGoogle] could not delete an event in Google:', err instanceof Error ? err.message : String(err)); }
  }
  const done = <T extends FollowOutcome>(o: T): T => (googleDeleted ? { ...o, googleDeleted } : o);

  if (plan.actions.length === 0) return done({ status: 'nothing', skipped: plan.skipped });
  const last24h = await store.cancelledLast24h(now);
  if (last24h === null) return done({ status: 'skipped', reason: 'db' });
  if (plan.cancelInWindow > MAX_CANCEL_PER_RUN || last24h + plan.cancelInWindow > MAX_CANCEL_PER_DAY || plan.touched > MAX_TOUCHED_PER_RUN) {
    await opts.alert({ wouldCancel: plan.cancelInWindow, touched: plan.touched, last24h, now });
    return done({ status: 'held', wouldCancel: plan.cancelInWindow, touched: plan.touched, last24h });
  }
  return done({ status: 'applied', result: await applyFollowPlan(store, plan, now, windowEnd, opts.addressFor, opts.onlineLocation ?? null) });
}

/** Cancellations a set of followed changes made inside the window. */
export function cancelledInWindow(rows: Pick<FollowedChangeRow, 'kind' | 'before' | 'after' | 'undone_at'>[]): number {
  let n = 0;
  for (const r of rows) {
    if (r.undone_at) continue;
    const v = Number(r.after?.cancelled_in_window);
    if (Number.isFinite(v)) { n += v; continue; }
    n += r.kind === 'cancelled_occurrence' ? 1 : r.kind === 'series_ended' ? refs(r.before?.sessions).length : refs(r.before?.cancelled).length;
  }
  return n;
}

// ── Undo ───────────────────────────────────────────────────────────────────

export interface UndoResult { ok: boolean; message: string }

const refs = (v: unknown): SessionRef[] => (Array.isArray(v) ? v.filter((x): x is SessionRef => !!x && typeof (x as SessionRef).id === 'string') : []);
const relinks = (v: unknown): { id: string; gcal_event_id: string }[] =>
  (Array.isArray(v) ? v.filter((x): x is { id: string; gcal_event_id: string } => !!x && typeof x.id === 'string' && typeof x.gcal_event_id === 'string') : []);
const DOESNT_MATCH = '“Google Calendar doesn’t match the app”';

/** A newer followed change for the same series supersedes an older one: the
 *  older can no longer be undone safely. */
function isSuperseded(row: Pick<FollowedChangeRow, 'id' | 'kind' | 'series_id' | 'applied_at'>, all: Pick<FollowedChangeRow, 'id' | 'kind' | 'series_id' | 'applied_at' | 'undone_at'>[]): boolean {
  if (row.kind === 'cancelled_occurrence' || !row.series_id) return false;
  return all.some(o => o.id !== row.id && !o.undone_at && o.series_id === row.series_id
    && o.kind !== 'cancelled_occurrence' && o.applied_at > row.applied_at);
}

/** Put back what one followed change did. Never writes to Google. Re-checks
 *  the current state first and changes nothing if it moved on. */
export async function undoFollowedChange(store: FollowStore, id: string, now: Date, labelOf: (clientId: string) => string = () => 'The client'): Promise<UndoResult> {
  const row = await store.claimUndo(id, now);
  if (!row) return { ok: false, message: `That change was already undone, or is more than ${UNDO_DAYS} days old, so nothing was changed.` };
  const who = labelOf(row.client_id);
  const refuse = async (message: string): Promise<UndoResult> => { await store.releaseUndo(id); return { ok: false, message }; };
  const recent = await store.listChanges(new Date(now.getTime() - (UNDO_DAYS + 1) * DAY));
  if (recent === null) return refuse('Couldn’t check that change just now, so nothing was undone. Try again in a moment.');
  if (isSuperseded(row, recent)) return refuse(`${who}’s repeat has changed again since, so nothing was undone.`);
  const b = row.before ?? {};
  const a = row.after ?? {};

  if (row.kind === 'cancelled_occurrence') {
    const back = row.session_id ? await store.restoreSessions([row.session_id]) : [];
    const day = typeof b.session_date === 'string' ? formatShortDay(b.session_date) : '';
    if (!back.length) return refuse(`Couldn’t bring back ${who}’s ${day} session: it has changed since, or another session is booked at that time.`);
    return { ok: true, message: `${who}’s ${day} session is back in the app. Google Calendar still shows it as deleted: add it back there, or it will show under ${DOESNT_MATCH}.` };
  }

  if (row.kind === 'series_ended') {
    if (b.series_active === true && row.series_id) {
      const ok = await store.updateSeries(row.series_id, { active: true, ended_at: null }, { active: false });
      if (!ok) return refuse(`${who}’s repeat has changed since, so nothing was undone.`);
    }
    const ids = refs(b.sessions).map(s => s.id);
    const back = await store.restoreSessions(ids);
    const missed = ids.length - back.length;
    return {
      ok: true,
      message: `${back.length === 1 ? `${who}’s session is` : `${who}’s ${back.length} sessions are`} back in the app${missed ? ` (${missed} had changed since, so were left alone)` : ''}. Google Calendar still shows the series as deleted: add it back there, or ${back.length === 1 ? 'it' : 'they'} will show under ${DOESNT_MATCH}.`,
    };
  }

  if (row.kind === 'moved') {
    const ok = row.session_id ? await store.moveSession(
      row.session_id,
      { session_date: String(b.session_date), gcal_event_id: (b.gcal_event_id as string | null) ?? null, location: (b.location as string | null) ?? null },
      { session_date: String(a.session_date), gcal_event_id: (a.gcal_event_id as string | null) ?? null },
    ) : false;
    if (!ok) return refuse(`${who}’s session has changed since, so nothing was undone.`);
    return {
      ok: true,
      message: `${who}’s session is back on ${formatShortWhen(String(b.session_date)).replace(',', '')} in the app. Google Calendar still shows the new time: move it back there, or it will show under ${DOESNT_MATCH}.`,
    };
  }

  if (row.kind === 'added') {
    const id = refs(a.added)[0]?.id ?? row.session_id;
    const ok = id ? await store.discardSession(id, now) : false;
    if (!ok) return refuse(`${who}’s added session has changed since (paid, or already cancelled), so nothing was undone.`);
    return { ok: true, message: `The session added for ${who} is gone from the app. It is still in Google Calendar: delete it there, or it will show under ${DOESNT_MATCH}.` };
  }

  if (row.kind === 'reinstated') {
    const ok = row.session_id
      ? await store.unreinstateSession(row.session_id, {
          gcal_event_id: (b.gcal_event_id as string | null) ?? null, cancelled_at: (b.cancelled_at as string | null) ?? null,
          cancelled_by: (b.cancelled_by as string | null) ?? null, cancellation_notice: (b.cancellation_notice as string | null) ?? null,
          fee_waived_at: (b.fee_waived_at as string | null) ?? null,
        }, String(a.gcal_event_id))
      : false;
    if (!ok) return refuse(`${who}’s session has changed since, so nothing was undone.`);
    return { ok: true, message: `${who}’s session is cancelled again in the app. It is still in Google Calendar: delete it there, or it will show under ${DOESNT_MATCH}.` };
  }

  // interval_changed
  if (!row.series_id) return refuse('Nothing to undo.');
  const ok = await store.updateSeries(
    row.series_id,
    { interval_weeks: Number(b.interval_weeks), anchor_at: String(b.anchor_at), gcal_event_id: (b.gcal_event_id as string | null) ?? null },
    { interval_weeks: Number(a.interval_weeks), gcal_event_id: (a.gcal_event_id as string | null) ?? null, anchor_at: String(a.anchor_at), active: true },
  );
  if (!ok) return refuse(`${who}’s repeat has changed since, so nothing was undone.`);
  await store.restoreSessions(refs(b.cancelled).map(s => s.id));
  await store.relinkSessions(relinks(b.relinked).map(r => ({ id: r.id, from: String(a.gcal_event_id), to: r.gcal_event_id })));
  await store.cancelSessions(refs(a.added).map(s => s.id));
  return {
    ok: true,
    message: `${who} is back to ${freqWords(Number(b.interval_weeks))} in the app. Google Calendar still shows ${freqWords(Number(a.interval_weeks))}: change it back there, or the dates will show under ${DOESNT_MATCH}.`,
  };
}

/** Undone changes as the decision's "don't follow this again" marks, each tied
 *  to the exact Google state that was undone. */
export function undoneMarks(rows: Pick<FollowedChangeRow, 'kind' | 'session_id' | 'series_id' | 'before' | 'after' | 'undone_at'>[]): UndoneMarks {
  const m: UndoneMarks = { sessionIds: new Set(), seriesIntervals: new Set(), seriesEnded: new Set(), intervalSeries: new Set(), events: new Set() };
  for (const r of rows) {
    if (!r.undone_at) continue;
    if (r.kind === 'cancelled_occurrence' && r.session_id) m.sessionIds.add(r.session_id);
    // Undone moves, additions, reinstatements: nothing more is done to that
    // session, and the event is never added again as a new session.
    if ((r.kind === 'moved' || r.kind === 'reinstated') && r.session_id) m.sessionIds.add(r.session_id);
    if (r.kind === 'added') for (const x of refs(r.after?.added)) m.sessionIds.add(x.id);
    if ((r.kind === 'moved' || r.kind === 'added') && typeof r.after?.gcal_event_id === 'string') m.events.add(r.after.gcal_event_id);
    if (r.kind === 'series_ended' && typeof r.after?.mark === 'string') {
      m.seriesEnded.add(`${r.series_id ?? String(r.before?.base)}:${r.after.mark}`);
    }
    if (r.kind === 'interval_changed' && r.series_id && !r.after?.mark_cleared_at
        && typeof r.after?.gcal_event_id === 'string' && typeof r.after?.anchor_at === 'string') {
      m.seriesIntervals.add(intervalMark(r.series_id, Number(r.after.interval_weeks), r.after.gcal_event_id, r.after.anchor_at));
      m.intervalSeries.add(r.series_id);
    }
  }
  return m;
}

/** Sessions cancelled by a followed change that is not undone: those
 *  cancellations came from Google. */
export function followedCancelledIds(rows: Pick<FollowedChangeRow, 'kind' | 'session_id' | 'before' | 'undone_at'>[]): Set<string> {
  const ids = new Set<string>();
  for (const r of rows) {
    if (r.undone_at) continue;
    if (r.kind === 'cancelled_occurrence' && r.session_id) ids.add(r.session_id);
    if (r.kind === 'series_ended') for (const x of refs(r.before?.sessions)) ids.add(x.id);
    if (r.kind === 'interval_changed') for (const x of refs(r.before?.cancelled)) ids.add(x.id);
  }
  return ids;
}

// ── Dashboard list ─────────────────────────────────────────────────────────

export interface FollowedItem {
  id: string;
  kind: FollowedKind;
  /** "Aoife E." */
  label: string;
  /** Plain-English line, e.g. "Cancelled Aoife E.'s Tue 2 Dec, 16:00 session. Deleted in Google." */
  line: string;
  appliedAt: string;
  undone: boolean;
  canUndo: boolean;
}

const freqWords = (n: number) => (n === 1 ? 'weekly' : `every ${n} weeks`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** One plain line per change. No money, no full names, no dashes. */
export function followedLine(row: Pick<FollowedChangeRow, 'kind' | 'before' | 'after'>, label: string): string {
  const b = row.before ?? {};
  const a = row.after ?? {};
  if (row.kind === 'cancelled_occurrence') {
    const when = typeof b.session_date === 'string' ? `${formatShortWhen(b.session_date)} ` : '';
    return `Cancelled ${label}’s ${when}session. Deleted in Google.`;
  }
  if (row.kind === 'series_ended') {
    const list = refs(b.sessions).sort((x, y) => x.session_date.localeCompare(y.session_date));
    const why = a.how === 'ended' ? 'The repeat ends in Google.' : 'The series was deleted in Google.';
    if (!list.length) return `Ended ${label}’s repeating sessions. ${why}`;
    if (list.length === 1) return `Cancelled ${label}’s ${formatShortWhen(list[0].session_date)} session. ${why}`;
    return `Cancelled ${label}’s ${list.length} sessions from ${formatShortWhen(list[0].session_date)}. ${why}`;
  }
  const short = (iso: unknown) => (typeof iso === 'string' ? formatShortWhen(iso).replace(',', '') : '');
  if (row.kind === 'moved') return `Moved ${label} to ${short(a.session_date)}. ${a.how === 'replaced' ? 'Its old event ended in Google and a new one took its place.' : 'Moved in Google.'}`;
  if (row.kind === 'added') return `Added ${short(a.session_date)} for ${label} (new in Google).`;
  if (row.kind === 'reinstated') return `Brought back ${label}’s ${short(a.session_date)} session. It is in Google Calendar again.`;
  const cancelled = refs(b.cancelled).length;
  const added = refs(a.added).length;
  const extra = [cancelled ? `cancelled ${plural(cancelled, 'session')} that no longer fit` : '', added ? `added ${plural(added, 'session')}` : '']
    .filter(Boolean).join(', ');
  return `${label} now ${freqWords(Number(a.interval_weeks))} (was ${freqWords(Number(b.interval_weeks))}). Changed in Google${extra ? `; ${extra}` : ''}.`;
}

export function toFollowedItems(rows: FollowedChangeRow[], labelOf: (clientId: string) => string, now: Date): FollowedItem[] {
  const limit = now.getTime() - UNDO_DAYS * DAY;
  return rows
    .filter(r => new Date(r.applied_at).getTime() >= limit)
    .sort((x, y) => y.applied_at.localeCompare(x.applied_at))
    .map(r => {
      const label = labelOf(r.client_id);
      return {
        id: r.id, kind: r.kind, label, line: followedLine(r, label), appliedAt: r.applied_at,
        undone: !!r.undone_at, canUndo: !r.undone_at && !isSuperseded(r, rows),
      };
    });
}

/**
 * Differences the dashboard should NOT list because a followed change already
 * covers them: a session the app just cancelled or added to follow Google,
 * and a Google-only occurrence exactly where a followed change added a
 * session. "Cancelled here, still in Google" is always shown: that is news.
 */
export function hideFollowedDrift(items: DriftItem[], changes: Pick<FollowedChangeRow, 'kind' | 'session_id' | 'before' | 'after' | 'undone_at'>[]): DriftItem[] {
  const sessionIds = new Set<string>();
  const addedAt = new Set<number>();
  for (const c of changes) {
    if (c.undone_at) continue;
    if (c.session_id) sessionIds.add(c.session_id);
    for (const s of [...refs(c.before?.sessions), ...refs(c.before?.cancelled)]) sessionIds.add(s.id);
    for (const s of refs(c.after?.added)) { sessionIds.add(s.id); addedAt.add(new Date(s.session_date).getTime()); }
  }
  if (!sessionIds.size && !addedAt.size) return items;
  return items.filter(i => {
    if (i.kind === 'cancelled_still_in_google') return true;
    if (i.sessionId && sessionIds.has(i.sessionId)) return false;
    if (i.kind === 'only_in_google' && i.googleStart && addedAt.has(new Date(i.googleStart).getTime())) return false;
    return true;
  });
}
