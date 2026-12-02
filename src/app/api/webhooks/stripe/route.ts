import { receiptKind, missedReceiptSubject } from '@/lib/cancellations';
import { NextRequest } from 'next/server';
import Stripe from 'stripe';
import { getStripe } from '@/lib/stripe';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { getResend } from '@/lib/resend';
import { PRACTICE } from '@/practice.config';
import {
  buildReceiptHtml,
  inPersonAddressFor,
  sessionKind,
  STRIPE_LINK_IN_PERSON,
  STRIPE_LINK_ONLINE, EMAIL_FROM, CONTACT_EMAIL } from '@/lib/emailTemplates';
import { escapeHtml } from '@/lib/sanitise';
import { formatClock24, formatClientTime } from '@/lib/dateUtils';

// Must be force-dynamic so Next.js never pre-renders or caches this route.
// A cached response would consume request.body before Stripe's raw-body
// verification runs, causing every signature check to fail.
export const dynamic = 'force-dynamic';

type SessionRecord = {
  id: string;
  client_id: string;
  session_date: string;
  session_format: string;
  fee: number;
  status: string;
  payment_status: string;
  receipt_sent_at: string | null;
  clients: { id: string; full_name: string; email: string; is_low_cost?: boolean } | null;
};

export async function POST(request: NextRequest) {
  // Guard env vars up-front so missing config produces a clear 500 log rather
  // than a confusing 400 "signature failed" from inside the try/catch.
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error('[stripe-webhook] STRIPE_WEBHOOK_SECRET is not set — add it to Vercel environment variables');
    return new Response('Webhook secret not configured', { status: 500 });
  }
  if (!process.env.STRIPE_SECRET_KEY) {
    console.error('[stripe-webhook] STRIPE_SECRET_KEY is not set — add it to Vercel environment variables');
    return new Response('Stripe not configured', { status: 500 });
  }

  const rawBody = await request.text();
  const signature = request.headers.get('stripe-signature');

  if (!signature) {
    console.error('[stripe-webhook] Missing stripe-signature header');
    return new Response('Missing stripe-signature header', { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[stripe-webhook] Signature verification failed:', msg);
    return new Response('Webhook signature verification failed', { status: 400 });
  }

  console.log(`[stripe-webhook] Received: ${event.type} (${event.id})`);

  // checkout.session.completed fires for card payments; async_payment_succeeded
  // covers delayed methods (e.g. bank debits) that complete later. Both are
  // gated on payment_status === 'paid' so nothing happens for pending payments.
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') {
    console.log(`[stripe-webhook] Unhandled event type: ${event.type} — ignoring`);
    return new Response('OK', { status: 200 });
  }

  const checkout = event.data.object as Stripe.Checkout.Session;

  if (checkout.payment_status !== 'paid') {
    console.log(`[stripe-webhook] payment_status=${checkout.payment_status} — skipping until payment is confirmed`);
    return new Response('OK', { status: 200 });
  }

  let session: SessionRecord | null;
  try {
    session = await matchSession(checkout);
  } catch (err) {
    // The ledger couldn't be read, so we can't tell whether this checkout was
    // already pinned to a session. Guessing could mark the wrong session
    // paid; ask Stripe to try again instead.
    console.error('[stripe-webhook] session match failed on a database error:', err instanceof Error ? err.message : String(err));
    return new Response('Ledger lookup failed', { status: 500 });
  }
  if (!session) {
    console.warn(`[stripe-webhook] Could not match checkout ${checkout.id} to a session — review manually in the dashboard`);
    // 200 so Stripe doesn't retry forever; the warning is the audit trail.
    return new Response('OK', { status: 200 });
  }

  if (session.clients?.is_low_cost) {
    // Low-cost sessions are cash-only and recorded manually — a Stripe payment
    // landing here would be unexpected, so log loudly and do nothing.
    console.warn(`[stripe-webhook] Checkout ${checkout.id} matched low-cost client session ${session.id} — skipping (cash only)`);
    return new Response('OK', { status: 200 });
  }

  const paymentIntentId =
    typeof checkout.payment_intent === 'string'
      ? checkout.payment_intent
      : checkout.payment_intent?.id ?? null;

  const alreadyPaid = session.payment_status === 'paid';

  // Short payment: less money than this session's fee — e.g. an in-person
  // session paid through the cheaper online link, or a session id reused on
  // the wrong link. The money is still recorded in the ledger below, but the
  // session is NOT auto-marked paid and no receipt goes out; the practitioner
  // is emailed to review and can mark it paid by hand. Overpayments (a client
  // on a reduced fee paying the standard link) are fine and flow as normal.
  const amountPaid = checkout.amount_total;
  const shortPaid = amountPaid != null && (session.fee ?? 0) > 0 && amountPaid < session.fee;

  // 1. Log the payment in the finance ledger FIRST. The unique constraint on
  //    stripe_checkout_session_id makes retried webhooks idempotent, and the
  //    row pins this checkout to this session: if the update below fails and
  //    Stripe retries, matchSession finds the row and returns the same
  //    session instead of re-guessing from the payer's email.
  const kind = sessionKind(session.session_format, false);
  const { error: ledgerErr } = await supabaseAdmin.from('payments').insert({
    session_id: session.id,
    client_id: session.client_id,
    amount_cents: checkout.amount_total ?? session.fee,
    currency: checkout.currency ?? 'eur',
    session_type: kind,
    method: 'stripe',
    stripe_checkout_session_id: checkout.id,
    stripe_payment_intent_id: paymentIntentId,
    paid_at: new Date().toISOString(),
  });
  if (ledgerErr) {
    if (ledgerErr.code === '23505') {
      // Already logged. Make sure it was logged against THIS session: if the
      // row points elsewhere (or can't be read), stop rather than mark a
      // second session paid for one payment.
      const { data: existing, error: readErr } = await supabaseAdmin
        .from('payments')
        .select('session_id')
        .eq('stripe_checkout_session_id', checkout.id)
        .maybeSingle();
      if (readErr) {
        console.error('[stripe-webhook] could not re-read ledger row:', readErr.message);
        return new Response('Ledger lookup failed', { status: 500 });
      }
      if (existing?.session_id !== session.id) {
        console.warn(`[stripe-webhook] Checkout ${checkout.id} is already logged against a different session — review manually`);
        return new Response('OK', { status: 200 });
      }
      console.log(`[stripe-webhook] Payment for checkout ${checkout.id} already logged — skipping (idempotency guard)`);
    } else if (ledgerErr.code === '42P01' || ledgerErr.code === 'PGRST205') {
      // No payments table (fresh install before its migration): carry on
      // without the ledger, as before.
      console.warn('[stripe-webhook] Could not log payment (run the payments migration):', ledgerErr.message);
    } else {
      // Without the ledger row a retry can't be pinned to this session, so
      // don't go further on a database fault. Stripe will retry.
      console.error('[stripe-webhook] ledger insert failed:', dbError(ledgerErr));
      return new Response('Ledger insert failed', { status: 500 });
    }
  }

  // 2. Mark the session paid in Supabase.
  if (shortPaid) {
    console.warn(`[stripe-webhook] Short payment for session ${session.id}: paid ${amountPaid}, fee ${session.fee} — not auto-marking paid`);
  } else if (!alreadyPaid) {
    const { data: updatedRows, error: updateErr } = await supabaseAdmin
      .from('sessions')
      .update({
        payment_status: 'paid',
        paid_at: new Date().toISOString(),
        ...(paymentIntentId ? { stripe_payment_intent_id: paymentIntentId } : {}),
      })
      .eq('id', session.id)
      // Never overwrite a session someone marked paid in the meantime (paid_at,
      // how they paid): only a not-yet-paid row is updated.
      .neq('payment_status', 'paid')
      .select('id');

    if (updateErr) {
      console.error('[stripe-webhook] Supabase update failed for session', session.id, dbError(updateErr));
      // 500 so Stripe retries (with backoff, for up to three days): the money
      // has been taken, so a database blip must not leave the session unpaid
      // with nothing to pick it up. Every step below is idempotent.
      return new Response('Database update failed', { status: 500 });
    }
    if (!updatedRows || updatedRows.length === 0) {
      console.log(`[stripe-webhook] Session ${session.id} already marked paid by hand — left as it was`);
    } else {
      console.log(`[stripe-webhook] Session ${session.id} marked paid (payment_intent=${paymentIntentId ?? 'none'})`);
    }
  } else {
    console.log(`[stripe-webhook] Session ${session.id} already marked paid — skipping update`);
  }

  if (shortPaid) {
    await alertShortPayment(session, amountPaid as number);
    return new Response('OK', { status: 200 });
  }

  // 3. Send the receipt — only once.
  if (!session.clients?.email) {
    console.warn(`[stripe-webhook] No client email on session ${session.id} — skipping receipt`);
  } else if (session.receipt_sent_at) {
    console.log(`[stripe-webhook] Receipt already sent for session ${session.id} — skipping (idempotency guard)`);
  } else {
    // Claim the receipt ATOMICALLY before sending: Stripe can deliver the same
    // event twice at once, and check-then-send let both copies email. Only the
    // delivery that stamps receipt_sent_at from null sends.
    const { data: claimed } = await supabaseAdmin
      .from('sessions')
      .update({ receipt_sent_at: new Date().toISOString() })
      .eq('id', session.id)
      .is('receipt_sent_at', null)
      .select('id');
    if (claimed && claimed.length > 0) {
      const ok = await sendReceipt(session.clients, session, checkout.amount_total);
      if (!ok) {
        // Release so the receipt can be sent by hand — a failed send used to
        // be stamped as sent anyway.
        await supabaseAdmin.from('sessions').update({ receipt_sent_at: null }).eq('id', session.id);
      }
    } else {
      console.log(`[stripe-webhook] Receipt for session ${session.id} claimed by a concurrent delivery — skipping`);
    }
  }

  return new Response('OK', { status: 200 });
}

/**
 * Match a Stripe checkout session to a Supabase session row. Throws if the
 * ledger can't be read (the caller turns that into a 500 for Stripe to retry).
 *  0. A ledger row for this checkout — a retried delivery; same session again.
 *  1. client_reference_id — set when the payment link was emailed in a
 *     reminder (?client_reference_id=<session_id>). Exact match.
 *  2. metadata.session_id — legacy per-session payment links.
 *  3. Fallback: payment link → session type (online vs in-person) plus the
 *     payer's email → that client's oldest unpaid, non-cancelled session of
 *     the matching type.
 */
async function matchSession(checkout: Stripe.Checkout.Session): Promise<SessionRecord | null> {
  // A retried delivery: this checkout is already in the ledger, so it belongs
  // to the session recorded there. Never re-match a retry by email — the
  // "oldest unpaid session" may have changed since the first delivery.
  const { data: logged, error: loggedErr } = await supabaseAdmin
    .from('payments')
    .select('session_id')
    .eq('stripe_checkout_session_id', checkout.id)
    .maybeSingle();
  // A failed read must not look like "not logged yet" (the caller answers
  // 500 and Stripe retries). A missing table just means no ledger exists.
  if (loggedErr && loggedErr.code !== '42P01' && loggedErr.code !== 'PGRST205') {
    throw new Error(loggedErr.message);
  }
  if (logged) {
    if (!logged.session_id) return null; // its session was deleted — manual review
    const { data, error } = await supabaseAdmin
      .from('sessions')
      .select('*, clients(*)')
      .eq('id', logged.session_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as SessionRecord | null) ?? null;
  }

  const directId = checkout.client_reference_id ?? checkout.metadata?.session_id ?? null;
  if (directId) {
    const { data, error } = await supabaseAdmin
      .from('sessions')
      .select('*, clients(*)')
      .eq('id', directId)
      .maybeSingle();
    // A failed read is not "no such session": retry rather than fall back to
    // guessing by email. (22P02 = the id isn't a uuid, i.e. genuinely no match.)
    if (error && error.code !== '22P02') throw new Error(error.message);
    if (data) return data as SessionRecord;
    console.warn(`[stripe-webhook] client_reference_id ${directId} did not match a session — falling back to email match`);
  }

  // Which session type does the payment link imply?
  const paymentLinkId =
    typeof checkout.payment_link === 'string' ? checkout.payment_link : checkout.payment_link?.id ?? null;
  let format: string | null = null;
  if (paymentLinkId) {
    try {
      const link = await getStripe().paymentLinks.retrieve(paymentLinkId);
      if (link.url === STRIPE_LINK_ONLINE) format = 'online';
      else if (link.url === STRIPE_LINK_IN_PERSON) format = 'in_person';
    } catch (err) {
      console.warn('[stripe-webhook] Could not retrieve payment link', paymentLinkId, err instanceof Error ? err.message : 'unknown');
    }
  }

  const email = checkout.customer_details?.email ?? checkout.customer_email ?? null;
  if (!email) return null;

  const { data: client, error: clientErr } = await supabaseAdmin
    .from('clients')
    .select('id')
    // Case-insensitive, but with LIKE wildcards escaped: an "_" or "%" in the
    // payer's email must not match someone else's address.
    .ilike('email', email.replace(/[\\%_]/g, '\\$&'))
    .maybeSingle();
  if (clientErr && clientErr.code !== 'PGRST116') throw new Error(clientErr.message);
  if (!client) return null;

  let query = supabaseAdmin
    .from('sessions')
    .select('*, clients(*)')
    .eq('client_id', client.id)
    .neq('payment_status', 'paid')
    .neq('status', 'cancelled')
    .order('session_date', { ascending: true })
    .limit(1);
  if (format) query = query.eq('session_format', format);

  const { data: candidates } = await query;
  return (candidates?.[0] as SessionRecord | undefined) ?? null;
}

/** Email the practitioner about a payment below the session fee. Best-effort:
 *  a failed alert must never fail the webhook (Stripe would retry forever). */
async function alertShortPayment(session: SessionRecord, amountPaid: number): Promise<void> {
  const euros = (cents: number) => `€${(cents / 100).toFixed(2)}`;
  // This alert goes to Owen (not a client), so it uses the 24-hour clock.
  const when = `${new Date(session.session_date).toLocaleDateString('en-IE', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Dublin',
  })}, ${formatClock24(session.session_date)}`;
  const name = escapeHtml(session.clients?.full_name ?? 'A client');
  try {
    await getResend().emails.send({
      from: EMAIL_FROM,
      to: CONTACT_EMAIL,
      subject: 'Payment below the session fee: please review',
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#333;line-height:1.7;max-width:560px;">
        <p>A Stripe payment came in for less than the session fee, so the session was <strong>not</strong> marked paid and no receipt was sent.</p>
        <p><strong>Client:</strong> ${name}<br>
        <strong>Session:</strong> ${when} (${session.session_format === 'online' ? 'online' : 'in person'})<br>
        <strong>Paid:</strong> ${euros(amountPaid)} &nbsp;·&nbsp; <strong>Fee:</strong> ${euros(session.fee)}</p>
        <p>The payment is recorded in your ledger. If it's fine, mark the session paid in the dashboard and send the receipt from there.</p>
      </div>`,
    });
  } catch (err) {
    console.error('[stripe-webhook] short-payment alert failed:', err instanceof Error ? err.message : String(err));
  }
}

async function sendReceipt(
  client: { full_name: string; email: string },
  session: { session_date: string; fee: number; session_format: string; status?: string; cancellation_notice?: string | null; cancelled_by?: string | null },
  amountTotal: number | null,
): Promise<boolean> {
  const firstName = client.full_name.split(' ')[0];
  const feeEuros = Math.round((amountTotal ?? session.fee) / 100);
  const sessionDate = new Date(session.session_date);
  const formattedDate = sessionDate.toLocaleDateString('en-IE', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Dublin',
  });
  const formattedTime = formatClientTime(sessionDate);
  // A paid late-cancellation or no-show fee gets a receipt that says so.
  const missedKind = receiptKind({ status: session.status ?? 'attended', cancellation_notice: session.cancellation_notice, cancelled_by: session.cancelled_by }) ?? undefined;

  // Kill switch: the disabled-send stub returns no error, which would look like
  // a successful send and leave receipt_sent_at stamped for an unsent receipt.
  if (process.env.EMAILS_ENABLED !== 'true') {
    console.warn('[stripe-webhook] Emails disabled — receipt not sent');
    return false;
  }

  let emailResult;
  try {
    emailResult = await getResend().emails.send({
    from: EMAIL_FROM,
    to: client.email,
    subject: missedKind
      ? missedReceiptSubject(missedKind, PRACTICE.practitionerName)
      : `Receipt — Psychotherapy Session with ${PRACTICE.practitionerName}`,
    html: buildReceiptHtml({
      firstName,
      fullName: client.full_name,
      date: formattedDate,
      time: formattedTime,
      feeEuros,
      sessionFormat: session.session_format,
      inPersonAddress: inPersonAddressFor(session.session_date),
      ...(missedKind ? { missedKind } : {}),
    }),
  });
  } catch (err) {
    emailResult = { error: { message: err instanceof Error ? err.message : String(err) } };
  }

  if (emailResult.error) {
    console.error('[stripe-webhook] Receipt email failed:', JSON.stringify(emailResult.error, null, 2));
    return false;
  }
  // No client email in logs (docs/DATA-RETENTION.md).
  console.log('[stripe-webhook] Receipt sent');
  return true;
}
