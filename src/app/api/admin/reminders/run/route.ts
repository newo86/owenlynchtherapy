import { NextRequest, NextResponse } from 'next/server';
import { escapeHtml } from '@/lib/sanitise';
import { bearerMatches, requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { sendSessionReminder } from '@/lib/sendSessionReminder';
import { getAuthorizedClient } from '@/lib/googleOAuth';
import { reconcileCalendar, buildCalendarPresence, partitionByCalendarPresence, type MappedEvent } from '@/lib/calendarSync';
import { localDublinToUtcIso, formatClock24 } from '@/lib/dateUtils';
import { getResend } from '@/lib/resend';
import { EMAIL_FROM, CONTACT_EMAIL } from '@/lib/emailTemplates';
import { SITE_URL } from '@/practice.config';

// Daily reminder run. Called by Vercel Cron each morning (see vercel.json);
// also callable manually with the admin session cookie.
//
// Sends ONE reminder, the MORNING OF the session, for each scheduled session
// happening TODAY (Europe/Dublin) — no rolling multi-day window. Layers of
// protection so the duplicate-email incident can never recur:
//
//   1. GCAL CHECK FIRST — reconcileCalendar() refreshes Supabase against the
//      live Google Calendar (cancels sessions removed from GCal, fixes moved
//      times). If Google can't be reached we ABORT and send nothing, so we
//      never email about a session that may have changed.
//   2. ONE PER SESSION PER DAY — sendSessionReminder claims a session_reminders
//      row (UNIQUE constraint) before sending; a duplicate claim can't send.
//   3. HARD CAP — if a run ever finds more than MAX_PER_RUN candidates,
//      something is wrong; we abort and send NONE rather than risk a blast.
//   4. KILL SWITCH — getResend() still honours EMAILS_ENABLED.

export const dynamic = 'force-dynamic';
// The run does a full Google Calendar reconcile plus sequential sends; the
// platform default timeout could kill it between a claim and its send, which
// would permanently burn that session's one reminder. Give it headroom.
export const maxDuration = 60;

// A normal day has a handful of sessions. If we ever see more candidates than
// this, treat it as a fault and send nothing — the circuit breaker that makes
// a mass-email physically impossible.
const MAX_PER_RUN = 25;

// MANUAL PAUSE — set true to make the daily run send NOTHING. Left in place as
// a one-line kill switch for reminders specifically. Reminders now also refuse
// to send for any session that isn't on the calendar that day (see below), so
// the ghost-session emails that prompted the 13 Jul 2026 pause can't recur.
const REMINDERS_PAUSED = false;

// Persist the outcome of EVERY run — aborts included — so the dashboard
// health strip can show "reminders went out this morning" (or that they
// didn't) without anyone reading server logs. Best-effort: a logging failure
// must never affect the run itself.
async function recordRun(entry: {
  outcome: string;
  candidates?: number;
  sent?: number;
  skipped?: number;
  failed?: number;
  detail?: unknown;
}): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from('reminder_runs').insert({
      outcome: entry.outcome,
      candidates: entry.candidates ?? 0,
      sent: entry.sent ?? 0,
      skipped: entry.skipped ?? 0,
      failed: entry.failed ?? 0,
      detail: entry.detail ?? null,
    });
    if (error) console.error('[reminders-cron] could not record run:', error.message);
  } catch (err) {
    console.error('[reminders-cron] could not record run:', err instanceof Error ? err.message : String(err));
  }
}

// Heads-up email to the practitioner when a run is held back, so silence always
// means "all good". Best-effort and routed through getResend(), so it respects
// the EMAILS_ENABLED kill-switch like every other email.
async function sendAbortAlert(reason: string, detail: string, earlierSent: Earlier = 0, retryPending = false): Promise<void> {
  // A backup run that stops after the main run got some out must not say that
  // nobody was reminded.
  const held = earlierSent !== 0
    ? `This second try did <strong>not</strong> send any emails. A safety check stopped it. ${alreadyOut(earlierSent)}`
    : `This morning's automatic reminder run did <strong>not</strong> send any emails. A safety check stopped it.`;
  const next = retryPending
    ? `<strong>Please don't send any by hand yet.</strong> A second automatic try runs at about ${backupClock()}. You'll get another email if that try is stopped too. Your dashboard:`
    : earlierSent !== 0
    ? 'Anyone who was already sent a reminder must not be sent another. Send only the missing ones by hand from the dashboard:'
    : "No client received a reminder this morning. Please review today's sessions and send any needed reminders by hand from the dashboard:";
  try {
    await getResend().emails.send({
      from: EMAIL_FROM,
      to: CONTACT_EMAIL,
      subject: "Heads-up: today's session reminders were held back",
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#333;line-height:1.7;max-width:560px;">
        <p>${held}</p>
        <p><strong>Reason:</strong> ${reason}</p>
        <p>${detail}</p>
        <p>${next}
        <a href="${SITE_URL}/admin/intake">${SITE_URL.replace("https://","")}/admin/intake</a></p>
      </div>`,
    });
  } catch (err) {
    console.error('[reminders-cron] failed to send abort alert:', err instanceof Error ? err.message : String(err));
  }
}

/** The 06:30 UTC backup (vercel.json) on Owen's clock: 06:30 in winter, 07:30 in summer. */
const backupClock = () => { const d = new Date(); d.setUTCHours(6, 30, 0, 0); return formatClock24(d); };

const plural = (n: number) => `${n} reminder${n === 1 ? '' : 's'}`;

/** Reminders logged today before a backup run; null when that couldn't be read. */
type Earlier = number | null;
const alreadyOut = (n: Earlier) => (n === null
  ? 'Some reminders may already have gone out today.'
  : `${plural(n)} may already have gone out today.`);

/** Some reminders failed: say how many went and how many did not. */
async function sendPartialFailureAlert(c: { sent: number; failed: number; maybeSent: number; retryPending: boolean; earlierSent: Earlier; isBackup: boolean }): Promise<void> {
  const unsent = c.failed - c.maybeSent;
  const lines = [`${c.isBackup ? 'The second try' : "This morning's reminders"}: <strong>${c.sent} sent</strong>, <strong>${c.failed} failed</strong>.${c.earlierSent !== 0 ? ` Before it, ${alreadyOut(c.earlierSent).replace(/^Some/, 'some')}` : ''}`];
  if (unsent > 0 && c.retryPending) {
    lines.push(`<strong>Please don't send any by hand yet.</strong> A second automatic try runs at about ${backupClock()} for the ${unsent === 1 ? 'one' : 'ones'} still unsent. You'll get another email if that try also fails.`);
  } else if (unsent > 0) {
    lines.push("There's no further automatic try today. Please send the failed ones by hand from the dashboard. A send that looked failed can occasionally still arrive, so check Resend first.");
  }
  if (c.maybeSent > 0) {
    lines.push(`${c.failed === 1 ? 'The failed one' : c.maybeSent === c.failed ? `The ${c.failed} failed ones` : `${c.maybeSent} of the ${c.failed} failed ones`} won't be retried, because we can't tell whether the email reached the client. The dashboard shows "Reminder sent" for ${c.maybeSent === 1 ? 'it' : 'them'}, but that may be wrong: check Resend, and send by hand only if nothing went out.`);
  }
  lines.push('Anyone who was already sent a reminder must not be sent another.');
  try {
    await getResend().emails.send({
      from: EMAIL_FROM,
      to: CONTACT_EMAIL,
      subject: `Heads-up: ${c.failed} of today's reminders failed${c.isBackup ? ' on the second try' : `, ${c.sent} sent`}`,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#333;line-height:1.7;max-width:560px;">
        ${lines.map(l => `<p>${l}</p>`).join('\n        ')}
        <p><a href="${SITE_URL}/admin/intake">${SITE_URL.replace('https://', '')}/admin/intake</a></p>
      </div>`,
    });
  } catch (err) {
    console.error('[reminders-cron] failed to send partial-failure alert:', err instanceof Error ? err.message : String(err));
  }
}

/** The sessions could not be read, so nothing could be sent. */
async function sendQueryFailedAlert(earlierSent: Earlier, retryPending: boolean): Promise<void> {
  const lines = [earlierSent !== 0
    ? `This second try couldn't load today's sessions, so it sent nothing. ${alreadyOut(earlierSent)}`
    : "The reminder run couldn't load today's sessions from the database, so it sent nothing."];
  lines.push(retryPending
    ? `<strong>Please don't send any by hand yet.</strong> A second automatic try runs at about ${backupClock()}. You'll get another email if that try also fails.`
    : "Please check today's sessions and send any missing reminders by hand from the dashboard.");
  if (earlierSent !== 0) lines.push('Anyone who was already sent a reminder must not be sent another.');
  try {
    await getResend().emails.send({
      from: EMAIL_FROM,
      to: CONTACT_EMAIL,
      subject: "Heads-up: today's session reminders couldn't run",
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#333;line-height:1.7;max-width:560px;">
        ${lines.map(l => `<p>${l}</p>`).join('\n        ')}
        <p><a href="${SITE_URL}/admin/intake">${SITE_URL.replace('https://', '')}/admin/intake</a></p>
      </div>`,
    });
  } catch (err) {
    console.error('[reminders-cron] failed to send query-failed alert:', err instanceof Error ? err.message : String(err));
  }
}

/** Tell the practitioner which of today's reminders were held back and why,
 *  so they can fix the session and send by hand. Best-effort. */
async function sendHeldAlert(items: Array<{ session_date: string; client_id: string; reason: string }>): Promise<void> {
  try {
    const { data: clients } = await supabaseAdmin
      .from('clients')
      .select('id, full_name')
      .in('id', items.map(i => i.client_id));
    const nameOf = new Map((clients ?? []).map(c => [c.id as string, c.full_name as string]));
    const rows = items.map(i => {
      const when = formatClock24(i.session_date); // to Owen: 24-hour
      return `<li style="margin:0 0 8px"><strong>${escapeHtml(nameOf.get(i.client_id) ?? 'A client')}</strong>, ${when}: ${escapeHtml(i.reason)}</li>`;
    }).join('');
    await getResend().emails.send({
      from: EMAIL_FROM,
      to: CONTACT_EMAIL,
      subject: `Action needed: ${items.length} reminder${items.length === 1 ? '' : 's'} held back today`,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#333;line-height:1.7;max-width:560px;">
        <p>${items.length === 1 ? 'This client' : 'These clients'} did <strong>not</strong> get this morning's reminder, because it could have told them the wrong thing:</p>
        <ul style="padding-left:18px">${rows}</ul>
        <p>Fix the session in the dashboard (set online or in person, or add a Meet link to the calendar event), then send the reminder by hand:
        <a href="${SITE_URL}/admin/intake">${SITE_URL.replace('https://', '')}/admin/intake</a></p>
      </div>`,
    });
  } catch (err) {
    console.error('[reminders-cron] failed to send held-reminder alert:', err instanceof Error ? err.message : String(err));
  }
}

export async function GET(req: NextRequest) {
  const valid = bearerMatches(req, process.env.CRON_SECRET) || (await requireAdmin(req)) === null;
  if (!valid) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // MANUAL PAUSE — checked first, before anything can select or claim a
  // reminder. While paused the run does nothing and records why, so the
  // dashboard shows reminders were deliberately held rather than failing.
  if (REMINDERS_PAUSED) {
    console.warn('[reminders-cron] PAUSED: REMINDERS_PAUSED is true — selecting and sending nothing.');
    await recordRun({
      outcome: 'aborted:paused',
      detail: { message: 'Reminders are manually paused in code (REMINDERS_PAUSED).' },
    });
    return NextResponse.json({ ok: false, aborted: 'paused', sent: 0 }, { status: 200 });
  }

  const now = new Date();
  // Today's bounds in Dublin wall-clock, as UTC instants.
  const dublinDate = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' }); // YYYY-MM-DD
  const startOfToday = localDublinToUtcIso(`${dublinDate}T00:00`);
  const endOfToday = localDublinToUtcIso(`${dublinDate}T23:59`);

  // BACKUP RUN (?backup=1, 30 min after the main one). It only does anything
  // if today's latest run didn't finish cleanly: the main run died (e.g. 20 Oct 2026,
  // killed mid-run, nothing logged), aborted, or some sends failed. It can't
  // email anyone twice: every send claims the session's one session_reminders
  // row first, and carries a Resend idempotency key.
  // After a clean run, exit without recording so the dashboard health strip
  // keeps showing that run's result.
  const isBackup = req.nextUrl.searchParams.get('backup') === '1';
  /** Reminders logged today before this backup started (for honest alerts). */
  let earlierSent: Earlier = 0;
  if (isBackup) {
    const { data: lastRun, error: lastErr } = await supabaseAdmin
      .from('reminder_runs')
      .select('id, outcome')
      .gte('ran_at', startOfToday)
      .order('ran_at', { ascending: false })
      .limit(1);
    // The LATEST run decides: a clean run earlier must not hide a later failure.
    if (!lastErr && lastRun?.[0]?.outcome === 'completed') {
      return NextResponse.json({ ok: true, backup: 'main-run-completed', sent: 0 });
    }
    // Count the reminder rows, not the run log: a run that was killed logs
    // nothing but may have emailed people first. Every type counts: a reminder
    // set aside by a move was still sent.
    const { data: logged, error: loggedErr } = await supabaseAdmin
      .from('session_reminders')
      .select('id')
      .gte('sent_at', startOfToday)
      .limit(200);
    earlierSent = loggedErr ? null : (logged ?? []).length;
    console.warn('[reminders-cron] BACKUP: no clean run recorded today — running now.');
  }
  // Is the 06:30 UTC backup (vercel.json) still to come?
  const retryPending = !isBackup && now.getUTCHours() * 60 + now.getUTCMinutes() < 6 * 60 + 30;

  // 0. KILL SWITCH — check up front, before anything can claim a reminder row.
  //    Previously a blocked send looked like a success (the resend stub returns
  //    no error), so runs during a switched-off window kept their claims and
  //    those sessions became permanently unremindable. Abort loudly instead.
  if (process.env.EMAILS_ENABLED !== 'true') {
    console.error('[reminders-cron] ABORT: EMAILS_ENABLED is not true — sending nothing.');
    await recordRun({
      outcome: 'aborted:kill-switch',
      detail: { message: 'EMAILS_ENABLED is not true; no reminders sent and no claims recorded.' },
    });
    return NextResponse.json({ ok: false, aborted: 'kill-switch', sent: 0 }, { status: 200 });
  }

  // 1. GCAL CHECK — refresh Supabase against the live calendar before sending.
  //    Fail-closed: if Google isn't connected or the sync errors, send nothing.
  const gcal = await getAuthorizedClient();
  if (!gcal) {
    console.error('[reminders-cron] ABORT: Google Calendar not connected — cannot verify sessions, sending nothing.');
    await sendAbortAlert(
      "Google Calendar isn't connected",
      "We couldn't check today's sessions against your calendar, so reminders were paused. Reconnect Google Calendar in the dashboard to resume automatic reminders.",
      earlierSent,
      retryPending,
    );
    await recordRun({ outcome: 'aborted:google-not-connected' });
    return NextResponse.json(
      { ok: false, aborted: 'google-not-connected', sent: 0 },
      { status: 200 },
    );
  }
  let calEvents: MappedEvent[] = [];
  try {
    const outcome = await reconcileCalendar(gcal, startOfToday, endOfToday);
    calEvents = outcome.events;
    console.log(`[reminders-cron] calendar read: ${outcome.events.length} event(s), linked ${outcome.linked}, truncated ${outcome.truncated}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[reminders-cron] ABORT: calendar sync failed — sending nothing:', msg);
    await sendAbortAlert(
      "Couldn't sync with Google Calendar",
      `We couldn't reach Google Calendar to verify today's sessions, so reminders were paused. (Technical detail: ${msg})`,
      earlierSent,
      retryPending,
    );
    await recordRun({ outcome: 'aborted:calendar-sync-failed', detail: { message: msg } });
    return NextResponse.json(
      { ok: false, aborted: 'calendar-sync-failed', sent: 0 },
      { status: 200 },
    );
  }

  // 2. Select TODAY's still-scheduled sessions from now onward (post-sync).
  const { data: sessions, error } = await supabaseAdmin
    .from('sessions')
    .select('id, session_date, client_id, status, gcal_event_id')
    .eq('status', 'scheduled')
    .gt('session_date', now.toISOString())
    .lte('session_date', endOfToday)
    .order('session_date', { ascending: true });

  if (error) {
    console.error('[reminders-cron] Supabase error:', dbError(error));
    await recordRun({ outcome: 'error:candidates-query', detail: { message: error.message } });
    await sendQueryFailedAlert(earlierSent, retryPending);
    return NextResponse.json({ error: 'Failed to fetch sessions' }, { status: 500 });
  }

  // Collapse duplicate rows (recurring-sync artefact) so a slot with a twin
  // row gets exactly one reminder.
  const seen = new Set<string>();
  const unique: Array<{ id: string; session_date: string; client_id: string; gcal_event_id: string | null }> = [];
  for (const s of sessions ?? []) {
    const key = `${s.client_id}@${s.session_date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({
      id: s.id as string,
      session_date: s.session_date as string,
      client_id: s.client_id as string,
      gcal_event_id: (s.gcal_event_id as string | null) ?? null,
    });
  }

  // 2b. CONFIRM AGAINST THE CALENDAR — never remind for a session that isn't on
  //     the calendar today. Real sessions always have a calendar event; a row
  //     with none is a ghost (the cause of the 13 Jul false reminders). We skip
  //     those, never claim them, and record why. Uses the same presence match
  //     the sync uses to cancel orphans, so the two can't disagree.
  const { data: activeClients } = await supabaseAdmin
    .from('clients')
    .select('id, full_name')
    .eq('status', 'active');
  const presence = buildCalendarPresence(calEvents, activeClients ?? []);
  const { onCalendar: confirmed, ghosts: notOnCalendar } = partitionByCalendarPresence(unique, presence);
  if (notOnCalendar.length > 0) {
    console.warn(`[reminders-cron] skipped ${notOnCalendar.length} scheduled session(s) with no matching calendar event (ghosts): ${notOnCalendar.map(s => s.id).join(', ')}`);
  }

  // 3. CIRCUIT BREAKER — never blast. If the confirmed count is implausibly
  //    high, something is wrong; abort and send nothing.
  if (confirmed.length > MAX_PER_RUN) {
    console.error(`[reminders-cron] ABORT: ${confirmed.length} candidates exceeds cap ${MAX_PER_RUN} — sending nothing.`);
    await sendAbortAlert(
      'Unusually high number of reminders',
      `The run found ${confirmed.length} sessions to remind today, which is above the safety limit of ${MAX_PER_RUN}. That's unexpected, so nothing was sent. Please check today's sessions in the dashboard.`,
      earlierSent,
      retryPending,
    );
    await recordRun({ outcome: 'aborted:exceeds-cap', candidates: confirmed.length });
    return NextResponse.json(
      { ok: false, aborted: 'exceeds-cap', candidates: confirmed.length, cap: MAX_PER_RUN, sent: 0 },
      { status: 200 },
    );
  }

  const results = { sent: 0, skipped: notOnCalendar.length, failed: 0 };
  let maybeSent = 0;
  const details: Array<{ session_id: string; outcome: string }> =
    notOnCalendar.map(s => ({ session_id: s.id, outcome: 'skipped: no matching calendar event' }));

  const held: Array<{ id: string; session_date: string; client_id: string; reason: string }> = [];
  for (const s of confirmed) {
    // A thrown exception (misconfigured Resend key, network fault) must not
    // kill the run for the remaining candidates — and sendSessionReminder
    // releases its claim on failure so the session stays remindable.
    let result;
    try {
      result = await sendSessionReminder(s.id, { skipIfAlreadySent: true });
    } catch (err) {
      result = { success: false as const, error: err instanceof Error ? err.message : String(err) };
    }
    // A hold that the backup will look at again is left to the failure alert,
    // so Owen isn't told to send it by hand before then.
    if ((result as { held?: boolean }).held && ((result as { skipped?: boolean }).skipped || !retryPending)) held.push({ id: s.id, session_date: s.session_date, client_id: s.client_id, reason: result.error ?? '' });
    if (result.success) {
      results.sent += 1;
      details.push({ session_id: s.id, outcome: 'sent' });
    } else if (result.skipped) {
      results.skipped += 1;
      details.push({ session_id: s.id, outcome: `skipped: ${result.error}` });
    } else {
      results.failed += 1;
      if ((result as { maybeSent?: boolean }).maybeSent) maybeSent += 1;
      details.push({ session_id: s.id, outcome: `failed: ${result.error}` });
    }
  }

  if (held.length > 0) await sendHeldAlert(held);

  console.log(`[reminders-cron] today ${dublinDate}: candidates ${unique.length}, sent ${results.sent}, skipped ${results.skipped}, failed ${results.failed}`);
  await recordRun({
    outcome: results.failed > 0 ? 'completed:with-failures' : 'completed',
    candidates: unique.length,
    ...results,
    detail: details,
  });

  // Individual send failures used to be invisible (only full aborts alerted).
  // The July 2026 outage — every send failing for days — went unnoticed
  // because of exactly that gap.
  if (results.failed > 0) {
    await sendPartialFailureAlert({ sent: results.sent, failed: results.failed, maybeSent, retryPending, earlierSent, isBackup });
  }

  return NextResponse.json({ ok: true, date: dublinDate, candidates: unique.length, ...results, details });
}
