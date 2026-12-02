// Reads the sessions a "Did they pay?" prompt may be about: past, unpaid, and
// scheduled / attended, plus no-shows and late cancellations (fee due), minus
// sessions Owen chose not to charge for. Needs the cancellation columns
// (sessions_cancellations.sql); until that is applied it falls back to the old
// query (scheduled / attended only). Read-only; never emails.
import { supabaseAdmin } from '@/lib/supabase';
import { isMissingColumn } from '@/lib/receiptNotNeeded';

export async function fetchPromptSessions(select: string, sinceIso: string, nowIso: string) {
  // Sessions deleted as "booked by mistake" (deleted_at, sessions_deleted_at.sql, while still cancelled)
  // are never prompted; if that column is not there yet, ask without the filter.
  const extendedQuery = (skipDeleted: boolean) => supabaseAdmin
    .from('sessions')
    .select(`${select}, cancellation_notice, cancelled_by, fee_waived_at`)
    // One filter: live statuses, or a late cancellation that is not deleted
    // (deleted = cancelled with deleted_at set; a deleted late cancellation
    // would otherwise still be prompted).
    .or(`status.in.(scheduled,attended,no_show),and(status.eq.cancelled,cancellation_notice.eq.late${skipDeleted ? ',deleted_at.is.null' : ''})`)
    .eq('payment_status', 'unpaid')
    .is('fee_waived_at', null)
    .gte('session_date', sinceIso)
    .lte('session_date', nowIso)
    .order('session_date', { ascending: true });
  let extended = await extendedQuery(true);
  if (extended.error && (extended.error.message ?? '').includes('deleted_at')) extended = await extendedQuery(false);
  if (!extended.error || !isMissingColumn(extended.error)) return extended;
  return supabaseAdmin
    .from('sessions')
    .select(select)
    .in('status', ['scheduled', 'attended'])
    .eq('payment_status', 'unpaid')
    .gte('session_date', sinceIso)
    .lte('session_date', nowIso)
    .order('session_date', { ascending: true });
}
