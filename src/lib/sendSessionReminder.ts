import { CURRENT, dublinDay, reminderForDay } from '@/lib/reminderReset';
import { supabaseAdmin } from '@/lib/supabase';
import { formatClientTime } from '@/lib/dateUtils';
import { getResend } from '@/lib/resend';
import { buildReminderHtml, paymentLinkFor, sessionKind, EMAIL_FROM, inPersonAddressFor } from '@/lib/emailTemplates';
import { reminderOptOutUrl } from '@/lib/reminderOptOut';
import { PRACTICE } from '@/practice.config';
import { google } from 'googleapis';
import { getAuthorizedClient } from '@/lib/googleOAuth';

export interface ReminderResult {
  success: boolean;
  email?: string;
  error?: string;
  /** True when the reminder was deliberately not sent (already reminded /
   *  not a scheduled session) rather than failing. */
  skipped?: boolean;
  /** Manual path: set when a reminder was already sent and `force` wasn't
   *  given — the caller should confirm with the practitioner before resending. */
  alreadySentAt?: string;
  /** Set when the reminder was held back because the email could have told
   *  the client the wrong thing (format not confirmed, or an online session
   *  with no video link). The daily run alerts the practitioner about these. */
  held?: boolean;
  /** The claim is kept, so there will be no automatic retry, but whether the
   *  client got an email isn't known: Resend already has one under this key
   *  with different content, or a failed send's claim couldn't be released. */
  maybeSent?: boolean;
}

/** Whether a session's Google Calendar event carries a video (Meet) link. */
async function calendarEventHasVideo(gcalEventId: string | null): Promise<'yes' | 'no' | 'unknown'> {
  if (!gcalEventId) return 'no';
  const auth = await getAuthorizedClient();
  if (!auth) return 'unknown';
  try {
    const { data } = await google.calendar({ version: 'v3', auth }).events.get({
      calendarId: 'primary',
      eventId: gcalEventId,
    });
    if (data.status === 'cancelled') return 'no';
    return data.hangoutLink || data.conferenceData?.entryPoints?.length ? 'yes' : 'no';
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 404 || code === 410) return 'no';
    console.error('[send-reminder] could not read calendar event:', err instanceof Error ? err.message : String(err));
    return 'unknown';
  }
}

export interface ReminderOptions {
  /** When true (the cron path), silently skip sessions that already have a
   *  reminder logged in session_reminders instead of sending a duplicate. */
  skipIfAlreadySent?: boolean;
  /** Manual path only: send even though a reminder already went out (the
   *  practitioner explicitly confirmed a resend). */
  force?: boolean;
}

/**
 * Send a session reminder email to the client. The content adapts to the
 * session's billing category:
 *  - online     → video link note (calendar invite) + Stripe payment link
 *  - in person  → practice address + Stripe payment link
 *  - low cost   → practice address only, payment is cash on the day
 *
 * Reminders only go out for scheduled (confirmed) sessions — never for
 * cancelled, attended or no-show ones. Called by the manual
 * /api/admin/send-reminder route and the daily reminders cron.
 */
export async function sendSessionReminder(
  sessionId: string,
  options: ReminderOptions = {},
): Promise<ReminderResult> {
  const { data: session, error: sessionErr } = await supabaseAdmin
    .from('sessions')
    .select('*, clients(*)')
    .eq('id', sessionId)
    .single();

  if (sessionErr || !session) {
    console.error('[send-reminder] session not found:', sessionErr);
    return { success: false, error: 'Session not found' };
  }

  if (session.status !== 'scheduled') {
    return {
      success: false,
      skipped: true,
      error: `Session is ${session.status} — reminders only go to scheduled sessions`,
    };
  }

  type ClientShape = { full_name: string; email: string; is_low_cost?: boolean; reminders_opted_out?: boolean };
  const client = (session as { clients: ClientShape | null }).clients;

  if (!client?.email) {
    return { success: false, error: 'Client email not found' };
  }

  // Respect the client's choice — applies to both the cron and manual sends.
  if (client.reminders_opted_out) {
    return { success: false, skipped: true, error: 'Client has opted out of reminders' };
  }

  // Kill switch, checked BEFORE any claim is recorded. The blocked-send stub
  // in getResend() returns no error, so without this check a switched-off
  // send would look successful, keep its claim, and make the session
  // permanently unremindable once emails are re-enabled.
  if (process.env.EMAILS_ENABLED !== 'true') {
    return { success: false, error: 'Email sending is disabled (EMAILS_ENABLED is not true)' };
  }

  // Never tell a client the wrong format (18 Nov 2026: a guessed "online"
  // reminder went to an in-person client and the session was lost).
  //  1. A calendar import that couldn't tell the format is held until the
  //     practitioner sets it in the dashboard.
  //  2. An online reminder says "the video link is in your calendar invite",
  //     so it only goes out if the calendar event really has one.
  if (session.format_confirmed === false) {
    return {
      success: false, skipped: true, held: true,
      error: 'Format not confirmed — set online or in person in the dashboard first',
    };
  }
  if (session.session_format === 'online') {
    const video = await calendarEventHasVideo((session.gcal_event_id as string | null) ?? null);
    if (video === 'no') {
      return {
        success: false, skipped: true, held: true,
        error: 'Online session but its calendar event has no video link — add a Google Meet link, or change the session to in person',
      };
    }
    if (video === 'unknown') {
      return {
        success: false, held: true,
        error: "Couldn't check the calendar for this session's video link — not sending",
      };
    }
  }

  // The cron path claims a reminder row BEFORE sending (see below); manual
  // sends just log afterwards. `auto` distinguishes the two.
  const auto = options.skipIfAlreadySent === true;

  // Manual path: refuse a repeat unless explicitly forced. Previously every
  // click of Remind emailed again, so a double-click or re-opened modal sent
  // the client duplicates.
  //
  // Both paths also look for a reminder set aside under this very day (the
  // session was moved away and back): it still counts. See reminderReset.ts.
  const day = dublinDay(session.session_date as string);
  if (!options.force) {
    const { data: prior, error: priorErr } = await supabaseAdmin
      .from('session_reminders')
      .select('sent_at')
      .eq('session_id', sessionId)
      .in('reminder_type', auto ? [reminderForDay(day)] : [CURRENT, reminderForDay(day)])
      .limit(1);
    if (priorErr && auto) {
      console.error('[send-reminder] could not check earlier reminders — NOT sending:', priorErr.message);
      return { success: false, error: 'Reminder ledger unavailable — not sending' };
    }
    if (prior && prior.length > 0) {
      return {
        success: false,
        skipped: true,
        error: 'Reminder already sent',
        alreadySentAt: (prior[0].sent_at as string | null) ?? undefined,
      };
    }
  }

  const kind = sessionKind(session.session_format as string, Boolean(client.is_low_cost));
  const firstName = client.full_name.split(' ')[0];
  const sessionDate = new Date(session.session_date as string);

  const formattedTime = formatClientTime(sessionDate);
  const isToday = sessionDate.toLocaleDateString('en-IE', { timeZone: 'Europe/Dublin' })
    === new Date().toLocaleDateString('en-IE', { timeZone: 'Europe/Dublin' });
  const dayPhrase = isToday
    ? 'today'
    : 'on ' + sessionDate.toLocaleDateString('en-IE', {
        weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Dublin',
      });

  // Cron path: CLAIM the reminder before sending. The UNIQUE(session_id,
  // reminder_type) constraint makes a duplicate claim fail, so a session can
  // never be emailed twice — even if this runs twice. Fail-closed: if we
  // cannot record the claim (e.g. the table/constraint is missing), we do
  // NOT send. This is the opposite of the old behaviour that caused the flood.
  let claimId: string | null = null;
  // By id, so it still finds the claim if a move has just renamed it.
  const releaseClaim = async () => {
    const release = () => supabaseAdmin.from('session_reminders').delete().eq('id', claimId as string);
    let { error } = await release();
    if (error) ({ error } = await release());
    if (error) console.error('[send-reminder] could not release the claim for session', sessionId, error.message);
    return !error;
  };
  if (auto) {
    const { data: claim, error: claimErr } = await supabaseAdmin
      .from('session_reminders')
      .insert({ session_id: sessionId, reminder_type: CURRENT })
      .select('id')
      .single();
    if (claimErr) {
      if (claimErr.code === '23505') {
        return { success: false, skipped: true, error: 'Reminder already sent' };
      }
      console.error('[send-reminder] claim failed — NOT sending:', claimErr.message);
      return { success: false, error: 'Reminder ledger unavailable — not sending' };
    }
    claimId = claim.id as string;

    // Look again now the claim is held: the session may have been moved or
    // cancelled since it was read, or its earlier reminder just set aside.
    const [now, dated] = await Promise.all([
      supabaseAdmin.from('sessions').select('session_date, status').eq('id', sessionId).single(),
      supabaseAdmin.from('session_reminders').select('id').eq('session_id', sessionId).eq('reminder_type', reminderForDay(day)).neq('id', claimId).limit(1),
    ]);
    const readFailed = Boolean(now.error || dated.error || !now.data);
    const gone = !readFailed && (dublinDay(now.data!.session_date as string) !== day || now.data!.status !== session.status);
    const reminded = !readFailed && (dated.data?.length ?? 0) > 0;
    const newTime = !readFailed && new Date(now.data!.session_date as string).getTime() !== sessionDate.getTime();
    if (readFailed || gone || reminded || newTime) {
      const released = await releaseClaim();
      if (reminded) return { success: false, skipped: true, error: 'Reminder already sent' };
      if (gone) return { success: false, skipped: true, error: 'Session changed while its reminder was being prepared' };
      // Still due today: a failure, so the backup run tries again.
      return { success: false, maybeSent: !released, error: 'Session changed or could not be re-read — not sending' };
    }
  }

  // Any exception between claim and send (misconfigured key, network fault)
  // must release the claim, or the session becomes permanently unremindable.
  let emailResult;
  try {
    const message = {
      from: EMAIL_FROM,
      to: client.email,
      subject: isToday
        ? `Reminder — your session today with ${PRACTICE.practitionerName}`
        : `Reminder — your upcoming session with ${PRACTICE.practitionerName}`,
      html: buildReminderHtml({
        firstName,
        time: formattedTime,
        dayPhrase,
        kind,
        sessionFormat: session.session_format as string,
        paymentUrl: paymentLinkFor(kind, sessionId, client.email),
        alreadyPaid: session.payment_status === 'paid',
        optOutUrl: reminderOptOutUrl(session.client_id as string),
        address: inPersonAddressFor(session.session_date as string),
      }),
    };
    // A key per session and Dublin day: if a send that looked failed (a timeout)
    // was in fact accepted, Resend does not deliver a retry a second time, by
    // the backup run or by hand (keys last 24 hours). Only a repeat Owen has
    // confirmed goes without one.
    emailResult = !options.force
      ? await getResend().emails.send(message, { idempotencyKey: `session-reminder/${sessionId}/${day}` })
      : await getResend().emails.send(message);
  } catch (err) {
    emailResult = { error: { message: err instanceof Error ? err.message : String(err) } };
  }

  if (emailResult.error) {
    // Name and status only: the message can contain the client's address.
    const { name, statusCode } = emailResult.error as { name?: string; statusCode?: number | null };
    console.error('[send-reminder] Resend error:', name ?? 'unknown', statusCode ?? '');
    // Same key, different content (e.g. the time or payment changed since the
    // first try): that first request may have been delivered. Keep the claim.
    if (name === 'invalid_idempotent_request') {
      return { success: false, maybeSent: true, error: 'An earlier try may already have reached the client. Check Resend before sending again.' };
    }
    // Release the claim so a later run can retry this session.
    if (auto) {
      if (!(await releaseClaim())) {
        // Stuck: the backup will take this session for reminded. Say so.
        return { success: false, maybeSent: true, error: 'Failed to send reminder email, and it will not be retried' };
      }
    }
    return { success: false, error: 'Failed to send reminder email' };
  }

  // Manual path: log the send afterwards (best-effort; ignore the duplicate-key
  // conflict that happens when one was already logged).
  if (!auto) {
    const { error: logErr } = await supabaseAdmin
      .from('session_reminders')
      .insert({ session_id: sessionId, reminder_type: CURRENT });
    if (logErr && logErr.code !== '23505') {
      console.warn('[send-reminder] Could not log reminder:', logErr.message);
    }
  }

  // Log opaque IDs only — no client emails in logs (docs/DATA-RETENTION.md).
  console.log(`[send-reminder] Sent ${kind} reminder for session ${sessionId}`);
  return { success: true, email: client.email };
}
