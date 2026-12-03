import { NextRequest, NextResponse } from 'next/server';
import { bearerMatches, requireAdmin } from '@/lib/adminAuth';
import { getAuthorizedClient } from '@/lib/googleOAuth';
import { startOfWeek } from '@/lib/dateUtils';
import { reconcileCalendar } from '@/lib/calendarSync';
import { loadDrift } from '@/lib/calendarDrift';
import { pushSessionToGoogle } from '@/lib/calendarFix';
import { withGoogle, type CalLike } from '@/lib/googleSessionEvents';
import { followGoogle } from '@/lib/followGoogle';
import { supabaseFollowStore, sendFollowHeldAlert, sendFollowDeleteStuckAlert, sendFollowDailySummary } from '@/lib/followGoogleStore';
import { getPractice } from '@/lib/practiceSettings';
import { inPersonAddressFor, ONLINE_LOCATION } from '@/lib/emailTemplates';
import { google } from 'googleapis';

// Background calendar upkeep, called by Vercel Cron every few minutes (see
// vercel.json) and callable by hand with the admin session cookie.
//
// GOOGLE CALENDAR LEADS (3 Dec 2026, Owen's choice). This job:
//   1. ties sessions to the Google events they already match (bookkeeping),
//   2. FOLLOWS GOOGLE (src/lib/followGoogle.ts): deletions, repeat changes,
//      MOVES, NEW events for exactly one active client, and sessions cancelled
//      long ago but back in Google. Never by loose name matching, never past,
//      paid or deleted sessions, never emails a client; capped, recorded and
//      undoable from the dashboard. The one write to Google it makes: deleting
//      ONE occurrence again for a session the app cancelled in the last 7 days
//      (the app's own change, whose Google delete had failed), and
//   3. RETRIES a booking whose write to Google failed: a session made in the
//      app in the last week that still has no Google event gets one.
// A session in the app that Google doesn't have is never cancelled here: the
// dashboard asks Owen ("isn't in your Google Calendar: Add it to Google /
// Cancel session").

export const dynamic = 'force-dynamic';

/** Most events this job will create in one run (a runaway guard). */
const MAX_RETRIES_PER_RUN = 10;

export async function GET(req: NextRequest) {
  const valid = bearerMatches(req, process.env.CRON_SECRET) || (await requireAdmin(req)) === null;
  if (!valid) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const client = await getAuthorizedClient();
  if (!client) {
    return NextResponse.json({ ok: true, connected: false }, { headers: { 'Cache-Control': 'no-store' } });
  }

  // Last week → 10 weeks ahead (matches the dashboard's broad window).
  const start = new Date(startOfWeek(new Date()));
  start.setDate(start.getDate() - 7);
  const end = new Date(startOfWeek(new Date()));
  end.setDate(end.getDate() + 10 * 7);

  try {
    const { events, truncated, linked } = await reconcileCalendar(client, start.toISOString(), end.toISOString());

    // Google is read here; the follow step's one write is deleting a single
    // occurrence again for a session the app cancelled (logged).
    let followed = 'unknown';
    try {
      const outcome = await followGoogle({
        cal: google.calendar({ version: 'v3', auth: client }) as unknown as CalLike,
        events, truncated, now: new Date(), windowEnd: end,
        store: supabaseFollowStore,
        alert: sendFollowHeldAlert,
        alertDeleteStuck: sendFollowDeleteStuckAlert,
        practitionerName: (await getPractice()).practitionerName,
        addressFor: inPersonAddressFor,
        onlineLocation: ONLINE_LOCATION,
      });
      followed = outcome.status === 'applied'
        ? `applied ${outcome.result.applied} (cancelled ${outcome.result.cancelled}, added ${outcome.result.added}, moved ${outcome.result.moved}, reinstated ${outcome.result.reinstated})`
        : outcome.status === 'held' ? `held back (${outcome.wouldCancel} would be cancelled)`
        : outcome.status === 'skipped' ? `skipped (${outcome.reason})` : 'nothing';
      if (outcome.googleDeleted) followed += `; deleted ${outcome.googleDeleted} in Google again`;
      if (outcome.status === 'applied' && outcome.result.errors.length) console.error('[calendar-sync-cron] follow errors:', outcome.result.errors);
    } catch (err) {
      console.error('[calendar-sync-cron] follow failed:', err instanceof Error ? err.message : err);
    }

    await sendFollowDailySummary(new Date());                 // once a day, only if something happened

    const drift = await loadDrift(events, truncated, end);

    let retried = 0;
    const toRetry = (drift ?? []).filter(d => d.kind === 'not_in_google' && d.retry && d.sessionId).slice(0, MAX_RETRIES_PER_RUN);
    if (toRetry.length > 0) {
      const res = await withGoogle(async cal => {
        for (const d of toRetry) {
          const r = await pushSessionToGoogle(cal, d.sessionId!);
          if (r.ok) retried += 1;
        }
      });
      if (!res.ok) console.error('[calendar-sync-cron] retry failed:', res.reason, res.message ?? '');
    }

    console.log(`[calendar-sync-cron] linked ${linked}, followed ${followed}, retried ${retried}, differences ${drift?.length ?? 'unknown'}`);
    return NextResponse.json(
      { ok: true, connected: true, linked, followed, retried, differences: drift?.length ?? null },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err: unknown) {
    console.error('[calendar-sync-cron] error:', err instanceof Error ? err.message : 'unknown');
    const msg = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
