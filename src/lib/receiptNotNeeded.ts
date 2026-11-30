// "No receipt needed": one rule for what still "needs a receipt", used by the
// Needs receipt filter, the Needs a decision notice and the session panels.
// A paid session whose receipt was never emailed and which Owen has not
// cleared. receipt_not_needed_at is missing on rows until the migration
// (sessions_receipt_not_needed.sql) is applied; missing counts as null.

import { receiptKind } from '@/lib/cancellations';

export const CLEAR_OLDER_DAYS = 30;

interface ReceiptFields {
  status?: string;
  payment_status: string;
  receipt_sent_at: string | null;
  receipt_not_needed_at?: string | null;
  cancellation_notice?: string | null;
  cancelled_by?: string | null;
  free_pass_used?: boolean | null;
}

export function needsReceipt(s: ReceiptFields): boolean {
  // Paid late cancellations and no-shows still count (the receipt says what they are); free cancellations never do.
  const freeCancellation = s.status === 'cancelled' && receiptKind({ status: s.status, cancellation_notice: s.cancellation_notice, cancelled_by: s.cancelled_by, free_pass_used: s.free_pass_used }) === null;
  return s.payment_status === 'paid' && !freeCancellation
    && !s.receipt_sent_at && !s.receipt_not_needed_at;
}

/** True when the session started more than `days` days before `now`. */
export function olderThan(sessionDate: string, now: Date, days = CLEAR_OLDER_DAYS): boolean {
  return new Date(sessionDate).getTime() < now.getTime() - days * 86_400_000;
}

/** The confirm text for "Clear all older than 30 days". `cutoff` reads like "31 Oct". */
export function clearOlderConfirm(count: number, now: Date, days = CLEAR_OLDER_DAYS): string {
  const cutoff = new Date(now.getTime() - days * 86_400_000)
    .toLocaleDateString('en-IE', { day: 'numeric', month: 'short', timeZone: 'Europe/Dublin' });
  return `Clear ${count} ${count === 1 ? 'receipt' : 'receipts'} from before ${cutoff}? They stay paid; nothing is emailed.`;
}

/** Database error meaning one of the optional new columns (receipt_not_needed_at, or the cancellation ones) is not there yet. */
const NEW_COLUMNS = ['receipt_not_needed_at', 'cancelled_at', 'cancelled_by', 'cancellation_notice', 'fee_waived_at', 'free_pass_used'];
export function isMissingColumn(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const msg = (err.message ?? '').toLowerCase();
  const missing = err.code === '42703' || err.code === 'PGRST204' || msg.includes('does not exist') || msg.includes('could not find');
  return missing && NEW_COLUMNS.some(c => msg.includes(c));
}
