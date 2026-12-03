import { NextRequest, NextResponse } from 'next/server';
import { google } from 'googleapis';
import { bearerMatches, requireAdmin } from '@/lib/adminAuth';
import { getAuthorizedClient } from '@/lib/googleOAuth';
import { extendAllSeries } from '@/lib/sessionSeries';
import { googleSeriesEnded } from '@/lib/followGoogle';
import type { CalLike } from '@/lib/googleSessionEvents';
import type { CalListLike } from '@/lib/calendarSync';

// Daily: keep ongoing clients' sessions booked about 16 weeks ahead (see
// src/lib/sessionSeries.ts). Called by Vercel Cron (vercel.json) and callable
// by hand with the admin session cookie. Reads and writes only this app's
// database, apart from READING each series' Google event: a series whose event
// has been deleted or ended in Google gets nothing added. The new sessions
// belong to the client's existing repeating Google event, so nothing is written
// to Google here.

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const valid = bearerMatches(req, process.env.CRON_SECRET) || (await requireAdmin(req)) === null;
  if (!valid) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const now = new Date();
  const auth = await getAuthorizedClient();
  const cal = auth ? (google.calendar({ version: 'v3', auth }) as unknown as CalLike & CalListLike) : null;
  const outcome = await extendAllSeries(now, cal ? { ended: id => googleSeriesEnded(cal, id, now) } : {});
  if (outcome.errors.length) console.error('[sessions/extend] errors:', outcome.errors);
  console.log(`[sessions/extend] series=${outcome.series} added=${outcome.added}`);
  return NextResponse.json({ ok: outcome.errors.length === 0, ...outcome }, { headers: { 'Cache-Control': 'no-store' } });
}
