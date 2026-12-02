// The database-side half of `feeCanBePaid` (cancellations.ts). Any write that flips a
// session from unpaid to paid goes through this, so a cancellation, waiver or deletion
// landing at the same moment finds no row to flip instead of being paid over. It only
// names optional columns (fee_waived_at, deleted_at, free_pass_used) when the row we
// read has them, so it works before those migrations are applied.

interface Filterable<F> {
  eq(column: string, value: unknown): F;
  is(column: string, value: null): F;
  or(filter: string): F;
}

/** Narrow an update to a row that is still unpaid, still in `status`, and still owes a payable fee. */
/** `replacingStatus`: the same write takes the session out of cancelled (a wrongly cancelled session corrected to attended), so the
 *  cancellation, waiver and deletion conditions, which describe the state being replaced, are left out (that write clears them). */
export function onlyIfStillPayable<F extends Filterable<F>>(q: F, row: Record<string, unknown>, status: string, replacingStatus = false): F {
  let out: F = q.eq('payment_status', 'unpaid').eq('status', status);
  if ('fee_waived_at' in row && !replacingStatus) out = out.is('fee_waived_at', null);
  if ('deleted_at' in row && !replacingStatus) out = out.is('deleted_at', null);
  if (status === 'cancelled' && !replacingStatus) {
    out = out.eq('cancellation_notice', 'late').or('cancelled_by.is.null,cancelled_by.neq.therapist');
    if ('free_pass_used' in row) out = out.or('free_pass_used.is.null,free_pass_used.eq.false');
  }
  return out;
}
