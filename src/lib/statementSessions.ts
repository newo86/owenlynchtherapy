import { isFreeCancellation, type CancelFields } from '@/lib/cancellations';

/** Whether a session belongs on a client's statement: it has started (or was
 *  paid ahead), it was not a free cancellation, and it was not a fee that was
 *  waived and never paid. A future booking is not money owed. */
export function onStatement(
  s: Pick<CancelFields, 'status' | 'payment_status' | 'session_date' | 'cancelled_by' | 'cancellation_notice' | 'fee_waived_at' | 'free_pass_used'>,
  now: Date,
): boolean {
  if (isFreeCancellation(s)) return false;
  if (s.payment_status === 'paid') return true;
  if (s.fee_waived_at) return false;
  return new Date(s.session_date).getTime() <= now.getTime();
}
