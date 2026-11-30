import { supabaseAdmin, dbError } from '@/lib/supabase';
import { sessionKind } from '@/lib/emailTemplates';
import { sendReceiptEmail } from '@/lib/sendReceiptEmail';
import { cantBePaidMessage, feeCanBePaid } from '@/lib/cancellations';
import { onlyIfStillPayable } from '@/lib/feePaidGuard';
import { insertPaymentRow, type PaidVia } from '@/lib/paidVia';

// Shared "Session done" close-out, used by /api/admin/mark-attended and the
// "Did they pay?" prompt (/api/admin/payment-prompts). One implementation so
// the two can never drift apart:
//   - always: status -> attended
//   - record_payment: also mark paid + log to the payments ledger
//     ('cash' for low-cost clients, 'manual' otherwise), like mark-paid
//   - send_receipt: also email the receipt (only if the session ends up paid
//     and none was sent before)
// Everything is opt-in; the result states exactly what happened.

export interface CloseOutOptions {
  record_payment?: boolean;
  send_receipt?: boolean;
  /** How they paid (already validated by the caller); stored on the ledger row. */
  paid_via?: PaidVia;
}

export type CloseOutResult =
  | { ok: true; paid: boolean; receipt_sent: boolean; payment_status: string }
  | { ok: false; status: number; error: string };

export async function closeOutSession(sessionId: string, opts: CloseOutOptions): Promise<CloseOutResult> {
  const { data: session, error: fetchErr } = await supabaseAdmin
    .from('sessions')
    .select('*, clients(*)')
    .eq('id', sessionId)
    .single();

  if (fetchErr || !session) {
    return { ok: false, status: 404, error: 'Session not found' };
  }

  const client = (session as {
    clients: { id: string; full_name: string; email: string; is_low_cost?: boolean } | null;
  }).clients;

  // A session that owes no fee (free cancellation, waived, deleted) can't be paid: nothing is written.
  if (opts.record_payment && session.payment_status === 'unpaid' && !feeCanBePaid(session)) {
    return { ok: false, status: 409, error: cantBePaidMessage(session) };
  }

  // 1. Mark attended. A late cancellation or no-show (fee due) being paid
  //    keeps its status: it was not attended.
  const keepStatus = session.status === 'cancelled' || session.status === 'no_show';
  const { data: attendedRows, error: updateErr } = keepStatus ? { data: [{ id: sessionId }], error: null } : await supabaseAdmin
    .from('sessions')
    .update({ status: 'attended' })
    .eq('id', sessionId)
    .eq('status', session.status as string)
    .select('id');

  if (updateErr) {
    console.error('[close-out] update error:', dbError(updateErr));
    return { ok: false, status: 500, error: 'Failed to update session status' };
  }

  if (!attendedRows || attendedRows.length === 0) {
    return { ok: false, status: 409, error: 'That session changed while you were looking. Nothing was changed.' };
  }

  // 2. Record the payment, if asked and not already paid.
  let paid = session.payment_status === 'paid';
  if (opts.record_payment && !paid) {
    const isLowCost = Boolean(client?.is_low_cost);
    const kind = sessionKind(session.session_format as string, isLowCost);
    const method = isLowCost ? 'cash' : 'manual';
    const paidAt = new Date().toISOString();

    // Conditional: only the request that flips unpaid -> paid logs the ledger
    // row, so a double tap (or a Stripe webhook landing at the same moment)
    // can never record the payment twice.
    // (Also only while the row still owes a payable fee, so a cancellation landing now can't be paid over.)
    const statusNow = keepStatus ? (session.status as string) : 'attended';
    const { data: flipped, error: payErr } = await onlyIfStillPayable(
      supabaseAdmin.from('sessions').update({ payment_status: 'paid', paid_at: paidAt }).eq('id', sessionId),
      session, statusNow,
    ).select('id');

    if (payErr) {
      console.error('[close-out] payment update error:', dbError(payErr));
      return {
        ok: false,
        status: 500,
        error: 'Marked attended, but recording the payment failed — mark it paid separately.',
      };
    }
    const weFlipped = Boolean(flipped && flipped.length > 0);
    if (weFlipped) {
      paid = true;
    } else {
      // Nothing changed: someone else got there first, or the session was
      // refunded. Believe the database, so a refunded session is never
      // reported paid and never gets a receipt.
      const { data: now } = await supabaseAdmin
        .from('sessions').select('*').eq('id', sessionId).single();
      paid = now?.payment_status === 'paid';
      if (!paid && now?.payment_status === 'unpaid') {
        return { ok: false, status: 409, error: 'That session changed while you were looking. The payment was not recorded.' };
      }
      if (!paid) session.payment_status = now?.payment_status ?? session.payment_status;
    }

    if (weFlipped) {
      const ledgerErr = await insertPaymentRow({
        session_id: sessionId,
        client_id: session.client_id,
        amount_cents: session.fee ?? 0,
        currency: 'eur',
        session_type: kind,
        method,
        paid_at: paidAt,
      }, opts.paid_via);
      if (ledgerErr) {
        console.warn('[close-out] Could not log payment (run the payments migration):', ledgerErr.message);
      }
    }
  }

  // 3. Email the receipt, if asked — guarded exactly like send-receipt.
  let receipt_sent = false;
  if (opts.send_receipt && paid && !session.receipt_sent_at && client?.email) {
    receipt_sent = 'sent' === await sendReceiptEmail(
      {
        id: sessionId,
        fee: session.fee as number,
        session_date: session.session_date as string,
        session_format: session.session_format as string,
        status: session.status as string,
        cancellation_notice: (session.cancellation_notice as string | null) ?? null,
        cancelled_by: (session.cancelled_by as string | null) ?? null,
      },
      client,
    );
  }

  return {
    ok: true,
    paid,
    receipt_sent,
    payment_status: paid ? 'paid' : (session.payment_status ?? 'unknown'),
  };
}
