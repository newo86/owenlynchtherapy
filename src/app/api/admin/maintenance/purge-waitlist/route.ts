import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { bearerMatches, requireAdmin } from '@/lib/adminAuth';
import { isMissingCheckinColumn } from '@/lib/waitlistPurge';

const noCache = { 'Cache-Control': 'no-store, no-cache' };
const MAX_PER_RUN = 200;

// Privacy policy: waiting-list entries are deleted within 12 months if we do
// not go on to work together. The waitlist table has no link to a client (a
// person who becomes a client is removed from it by hand), so every row
// created more than 12 months ago is purged, at most 200 per run, EXCEPT anyone
// who answered "yes, still looking" in the check-in: they keep 12 months from
// that answer (response / responded_at, waitlist_checkin.sql). Only the
// count is logged, never names or emails. Daily Vercel cron; also callable with
// the admin secret. See docs/DATA-RETENTION.md.
export async function GET(req: NextRequest) {
  const valid = bearerMatches(req, process.env.CRON_SECRET)
    || (await requireAdmin(req)) === null;
  if (!valid) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const cutoff = new Date();
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);

  const iso = cutoff.toISOString();
  const find = (withResponse: boolean) => {
    let q = supabaseAdmin.from('waitlist').select('id').lt('created_at', iso);
    if (withResponse) q = q.or(`response.is.null,response.neq.yes,responded_at.is.null,responded_at.lt.${iso}`);
    return q.order('created_at', { ascending: true }).limit(MAX_PER_RUN);
  };
  let { data: old, error: findErr } = await find(true);
  // Check-in columns not there yet: nobody can have answered, so every old row goes.
  if (findErr && isMissingCheckinColumn(findErr)) ({ data: old, error: findErr } = await find(false));
  if (findErr) {
    console.error('[purge-waitlist] error:', findErr.message);
    return NextResponse.json({ error: 'Could not read the waiting list' }, { status: 500, headers: noCache });
  }
  const ids = (old ?? []).map(r => r.id as string);
  if (ids.length === 0) return NextResponse.json({ ok: true, purged: 0 }, { headers: noCache });

  const { data, error } = await supabaseAdmin.from('waitlist').delete().in('id', ids).select('id');
  if (error) {
    console.error('[purge-waitlist] error:', error.message);
    return NextResponse.json({ error: 'Could not delete old entries' }, { status: 500, headers: noCache });
  }
  const purged = data?.length ?? 0;
  console.log('[purge-waitlist] purged', purged, 'waiting-list entr' + (purged === 1 ? 'y' : 'ies'));
  return NextResponse.json({ ok: true, purged }, { headers: noCache });
}
