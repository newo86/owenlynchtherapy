import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { bearerMatches, requireAdmin } from '@/lib/adminAuth';

const noCache = { 'Cache-Control': 'no-store, no-cache' };

// Clinical-record retention: keep clients, sessions and intake submissions for
// 7 years after last contact, then delete (unless the client requested earlier
// erasure — handled separately via /api/admin/clients/delete). "Last contact"
// is the most recent session; a client with no session in the window and
// created over 7 years ago is also out of retention. Intake submissions that
// belong to no client (client_id is null) are purged once they are past the
// cutoff too.
const RETENTION_YEARS = 7;
const PAGE = 1000;
const MAX_PAGES = 500; // 500,000 rows: more than this is not what we expect, so abort

// SAFETY: deletion only happens when CLINICAL_PURGE_ENABLED === 'true'. Until
// then this runs as a dry-run that only reports how many records WOULD be
// purged. Auto-deleting clinical data is irreversible, so it requires a
// deliberate opt-in. (There is also nothing old enough to delete until 2033, so
// the dry-run is the safe default for years.)
//
// The "who is still active" list is read in full, page by page (never cut off
// at 1,000 rows: a missed active client would be deleted). If any page fails,
// or the list is longer than expected, the whole run aborts and deletes nothing.
//
// Runs monthly via Vercel cron; also callable manually with the admin session.

type Page = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;

class Abort extends Error {}

/** Reads every row, PAGE at a time, until a short page. Throws Abort on any doubt. */
async function readAll(label: string, page: (from: number, to: number) => Page): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let n = 0; n < MAX_PAGES; n++) {
    const { data, error } = await page(n * PAGE, n * PAGE + PAGE - 1);
    if (error || !data) {
      console.error(`[purge-clinical] ${label} read failed:`, error ? dbError(error) : 'no data');
      throw new Abort(label);
    }
    rows.push(...(data as Record<string, unknown>[]));
    if (data.length < PAGE) return rows;
  }
  console.error(`[purge-clinical] ${label} longer than ${MAX_PAGES * PAGE} rows; aborting`);
  throw new Abort(label);
}

export async function GET(req: NextRequest) {
  const valid = bearerMatches(req, process.env.CRON_SECRET) || (await requireAdmin(req)) === null;
  if (!valid) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - RETENTION_YEARS);
  const cutoffIso = cutoff.toISOString();

  let purgeIds: string[];
  let orphanIds: string[];
  try {
    // Clients with a session on/after the cutoff are still in retention — keep all
    // their records.
    const recent = await readAll('recent sessions', (from, to) =>
      supabaseAdmin.from('sessions').select('id, client_id').gte('session_date', cutoffIso).order('id').range(from, to));
    const activeIds = new Set(recent.map(r => r.client_id as string | null).filter(Boolean));

    // Candidates: clients created before the cutoff with no recent session.
    const oldClients = await readAll('old clients', (from, to) =>
      supabaseAdmin.from('clients').select('id, created_at').lt('created_at', cutoffIso).order('id').range(from, to));
    purgeIds = oldClients.map(c => c.id as string).filter(id => !activeIds.has(id));

    // Submissions that belong to no client, past the cutoff.
    const orphans = await readAll('orphan submissions', (from, to) =>
      supabaseAdmin.from('intake_submissions').select('id').is('client_id', null).lt('submitted_at', cutoffIso).order('id').range(from, to));
    orphanIds = orphans.map(o => o.id as string);
  } catch (e) {
    if (!(e instanceof Abort)) throw e;
    return NextResponse.json({ error: 'Could not read every record safely, so nothing was deleted.' }, { status: 500, headers: noCache });
  }

  const enabled = process.env.CLINICAL_PURGE_ENABLED === 'true';
  const candidates = purgeIds.length;

  if (!enabled || (candidates === 0 && orphanIds.length === 0)) {
    console.log('[purge-clinical]', enabled ? 'no records past retention' : 'dry-run', '· candidates:', candidates, '· orphan submissions:', orphanIds.length);
    return NextResponse.json(
      { ok: true, dryRun: !enabled, retentionYears: RETENTION_YEARS, candidates, orphanSubmissions: orphanIds.length, purged: 0, purgedOrphanSubmissions: 0 },
      { headers: noCache },
    );
  }

  // Delete child rows first to satisfy FK constraints, mirroring clients/delete.
  // If a child delete fails, that client is left alone (never half-deleted by
  // pretending it worked).
  let purged = 0;
  let failed = 0;
  for (const id of purgeIds) {
    const steps = [
      await supabaseAdmin.from('sessions').delete().eq('client_id', id).lt('session_date', cutoffIso),
      // Sessions with no date at all would block the client delete; they go too.
      await supabaseAdmin.from('sessions').delete().eq('client_id', id).is('session_date', null),
      await supabaseAdmin.from('intake_submissions').delete().eq('client_id', id),
      await supabaseAdmin.from('intake_tokens').delete().eq('client_id', id),
    ];
    const bad = steps.find(s => s.error);
    if (bad?.error) {
      failed++;
      console.error('[purge-clinical] child delete error:', dbError(bad.error));
      continue;
    }
    const del = await supabaseAdmin.from('clients').delete().eq('id', id);
    if (!del.error) purged++;
    else { failed++; console.error('[purge-clinical] client delete error:', dbError(del.error)); }
  }

  let purgedOrphans = 0;
  if (orphanIds.length > 0) {
    const del = await supabaseAdmin.from('intake_submissions').delete().is('client_id', null).lt('submitted_at', cutoffIso);
    if (!del.error) purgedOrphans = orphanIds.length;
    else { failed++; console.error('[purge-clinical] orphan submissions delete error:', dbError(del.error)); }
  }

  console.log('[purge-clinical] purged', purged, 'client record(s) and', purgedOrphans, 'orphan submission(s) past', RETENTION_YEARS, 'year retention; failures:', failed);
  return NextResponse.json(
    { ok: failed === 0, dryRun: false, retentionYears: RETENTION_YEARS, candidates, orphanSubmissions: orphanIds.length, purged, purgedOrphanSubmissions: purgedOrphans, failed },
    { headers: noCache, status: failed === 0 ? 200 : 500 },
  );
}
