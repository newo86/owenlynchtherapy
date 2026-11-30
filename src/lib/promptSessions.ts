// Reads the sessions a "Did they pay?" prompt may be about: past, unpaid, and
// scheduled / attended, plus no-shows and late cancellations (fee due), minus
// sessions Owen chose not to charge for. Needs the cancellation columns
// (sessions_cancellations.sql); until that is applied it falls back to the old
// query (scheduled / attended only). Read-only; never emails.
import { supabaseAdmin } from '@/lib/supabase';
import { isMissingColumn } from '@/lib/receiptNotNeeded';

export async function fetchPromptSessions(select: string, sinceIso: string, nowIso: string) {
  const extended = await supabaseAdmin
    .from('sessions')
    .select(`${select}, cancellation_notice, cancelled_by, fee_waived_at`)
    .or('status.in.(scheduled,attended,no_show),and(status.eq.cancelled,cancellation_notice.eq.late)')
    .eq('payment_status', 'unpaid')
    .is('fee_waived_at', null)
    .gte('session_date', sinceIso)
    .lte('session_date', nowIso)
    .order('session_date', { ascending: true });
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
