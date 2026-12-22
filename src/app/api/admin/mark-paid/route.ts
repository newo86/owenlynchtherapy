import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { sessionKind } from '@/lib/emailTemplates';
import { onlyIfStillPayable } from '@/lib/feePaidGuard';
import { cantBePaidMessage, feeCanBePaid } from '@/lib/cancellations';
import { insertPaymentRow, parsePaidVia } from '@/lib/paidVia';
import { WHOLE_EURO_MESSAGE, parseEuroAmount } from '@/lib/sessionFee';
import { sendReceiptEmail } from '@/lib/sendReceiptEmail';

const noCache = { 'Cache-Control': 'no-store, no-cache' };

// One-click manual payment recording. Marks the session paid and logs it in
// the payments ledger with the correct category — 'cash' for low-cost
// clients, 'manual' otherwise (e.g. a Revolut transfer recorded by hand).
// Stripe payments never come through here; the webhook handles those.
//
// action: 'unmark' reverses a manual mark: sets the session back to unpaid
// and removes its cash/manual ledger rows. Stripe ledger rows are never
// touched — a webhook-confirmed payment can't be undone from here.
//
// paid_via (optional): 'revolut' | 'cash' | 'card' | 'stripe' | 'other', how the
// client actually paid. Stored on the ledger row; anything else is a 400. Absent
// = unchanged behaviour. The `method` column keeps its old meaning.
//
// send_receipt (optional, only `true` counts): the "Mark paid & email receipt"
// button. After this request's update flips the row to paid, the receipt goes
// through the same sendReceiptEmail() as send-receipt (once only, kill switch
// respected). The payment stands if the email fails; the response then carries
// receipt_sent: false and receipt_error. Without it nothing is emailed.

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: { session_id: string; action?: 'mark' | 'unmark'; paid_via?: unknown; amount_eur?: unknown; send_receipt?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { session_id } = body;
  if (!session_id) {
    return NextResponse.json({ error: 'session_id is required' }, { status: 400 });
  }
  const via = parsePaidVia(body.paid_via);
  if (!via.ok) {
    return NextResponse.json({ error: 'paid_via must be one of revolut, cash, card, other' }, { status: 400 });
  }

  // amount_eur (optional): "Paid a different amount?". The euros Owen actually
  // received, 1–500. Absent/null = the session's own fee, unchanged behaviour.
  let amountCents: number | null = null;
  if (body.amount_eur !== undefined && body.amount_eur !== null) {
    amountCents = parseEuroAmount(body.amount_eur);
    if (amountCents === null) {
      return NextResponse.json({ error: WHOLE_EURO_MESSAGE }, { status: 400 });
    }
  }

  const { data: session, error: fetchErr } = await supabaseAdmin
    .from('sessions')
    .select('*, clients(*)')
    .eq('id', session_id)
    .single();

  if (fetchErr || !session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  if (body.action === 'unmark') {
    if (session.stripe_payment_intent_id) {
      return NextResponse.json(
        { error: 'This payment was confirmed by Stripe — it can only be changed via a refund in Stripe' },
        { status: 409 },
      );
    }
    const { error: updateErr } = await supabaseAdmin
      .from('sessions')
      .update({ payment_status: 'unpaid', paid_at: null })
      .eq('id', session_id);
    if (updateErr) {
      console.error('[mark-paid] unmark error:', dbError(updateErr));
      return NextResponse.json({ error: 'Failed to update session' }, { status: 500 });
    }
    // Remove the manual/cash ledger rows this route created; graceful if the
    // payments table doesn't exist yet.
    const { error: ledgerErr } = await supabaseAdmin
      .from('payments')
      .delete()
      .eq('session_id', session_id)
      .in('method', ['cash', 'manual']);
    if (ledgerErr) {
      console.warn('[mark-paid] Could not clean ledger (run the payments migration):', ledgerErr.message);
    }
    console.log(`[mark-paid] Session ${session_id} unmarked (back to unpaid)`);
    return NextResponse.json({ success: true, payment_status: 'unpaid' }, { headers: noCache });
  }

  if (session.payment_status === 'paid') {
    return NextResponse.json({ error: 'Session is already marked paid' }, { status: 409 });
  }

  if (session.payment_status === 'refunded') {
    return NextResponse.json({ error: 'This session was refunded, so it can\'t be marked paid here' }, { status: 409 });
  }

  if (!feeCanBePaid(session)) {
    return NextResponse.json({ error: cantBePaidMessage(session) }, { status: 409 });
  }

  const client = (session as { clients: { id: string; is_low_cost?: boolean } | null }).clients;
  const isLowCost = Boolean(client?.is_low_cost);
  const kind = sessionKind(session.session_format as string, isLowCost);
  const method = isLowCost ? 'cash' : 'manual';
  const paidAt = new Date().toISOString();

  // Conditional so a double tap can't log the payment twice: only the request
  // whose update actually flipped unpaid -> paid writes the ledger row.
  // It also only flips while the row still looks the way it did when we checked it, so a
  // cancellation or waiver landing at the same moment can't slip through.
  const flip = onlyIfStillPayable(
    supabaseAdmin.from('sessions')
      .update({ payment_status: 'paid', paid_at: paidAt, ...(amountCents !== null ? { fee: amountCents } : {}) })
      .eq('id', session_id),
    session, session.status as string);
  const { data: flipped, error: updateErr } = await flip.select('id, fee');

  if (updateErr) {
    console.error('[mark-paid] update error:', dbError(updateErr));
    return NextResponse.json({ error: 'Failed to update session' }, { status: 500 });
  }

  if (!flipped || flipped.length === 0) {
    // Nothing changed: re-read so a refund (or a payment that landed first) is reported truthfully.
    const { data: now } = await supabaseAdmin.from('sessions').select('*').eq('id', session_id).single();
    if (now && now.payment_status === 'unpaid' && !feeCanBePaid(now)) {
      return NextResponse.json({ error: cantBePaidMessage(now) }, { status: 409 });
    }
    if (now && now.payment_status === 'unpaid' && now.status !== session.status) {
      return NextResponse.json({ error: 'That session changed while you were looking. Nothing was changed.' }, { status: 409 });
    }
    if (now?.payment_status === 'refunded') {
      return NextResponse.json({ error: 'This session was refunded, so it can\'t be marked paid here' }, { status: 409 });
    }
    if (now?.payment_status === 'paid') {
      return NextResponse.json({ error: 'Session is already marked paid' }, { status: 409 });
    }
    // Nothing was written, so never answer success.
    return NextResponse.json({ error: 'That session changed while you were looking. Nothing was changed.' }, { status: 409 });
  }

  if (flipped && flipped.length > 0) {
    // Log in the finance ledger. Graceful — if the payments table hasn't been
    // created yet the session is already marked paid; we just skip the log.
    const ledgerErr = await insertPaymentRow({
      session_id,
      client_id: session.client_id,
      // From the row the conditional update returned, not the earlier read.
      amount_cents: (flipped[0] as { fee?: number | null }).fee ?? 0,
      currency: 'eur',
      session_type: kind,
      method,
      paid_at: paidAt,
    }, via.value);
    if (ledgerErr) {
      console.warn('[mark-paid] Could not log payment (run the payments migration):', ledgerErr.message);
    }
  }

  console.log(`[mark-paid] Session ${session_id} marked paid (${method}, ${kind})`);
  const receipt = body.send_receipt === true
    ? await emailReceipt(session, (flipped[0] as { fee?: number | null }).fee ?? (session.fee as number))
    : null;
  return NextResponse.json({ success: true, method, session_type: kind, paid_via: via.value ?? null, ...receipt }, { headers: noCache });
}

type ReceiptOutcome = { receipt_sent: true } | { receipt_sent: false; receipt_error: string };

/** The receipt for a session this request has just marked paid. Never throws:
 *  the payment is already recorded, so a failure is reported, not raised. */
async function emailReceipt(session: Record<string, unknown>, fee: number): Promise<ReceiptOutcome> {
  const failed = (receipt_error: string): ReceiptOutcome => ({ receipt_sent: false, receipt_error });
  const client = session.clients as { full_name: string; email: string | null } | null;
  if (!client?.email) return failed('there is no email address on file.');
  if (session.receipt_sent_at) return failed('a receipt already went out for this session.');
  try {
    const sent = await sendReceiptEmail(
      {
        id: session.id as string,
        fee,
        session_date: session.session_date as string,
        session_format: session.session_format as string,
        status: session.status as string,
        cancellation_notice: (session.cancellation_notice as string | null) ?? null,
        cancelled_by: (session.cancelled_by as string | null) ?? null,
      },
      { full_name: client.full_name, email: client.email },
    );
    if (sent === 'sent') return { receipt_sent: true };
    if (sent === 'already_sent') return failed('a receipt already went out for this session.');
  } catch (err) {
    console.error('[mark-paid] receipt error:', err instanceof Error ? err.message : err);
  }
  return failed(process.env.EMAILS_ENABLED !== 'true' ? 'emails are switched off.' : 'the email service did not accept it.');
}
