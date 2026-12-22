import { receiptKind, missedReceiptSubject, feeCanBePaid, isDeleted } from '@/lib/cancellations';
import { onlyIfStillPayable } from '@/lib/feePaidGuard';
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
  stripe_payment_intent_id?: string | null;
  // Optional columns (sessions_cancellations.sql, sessions_deleted_at.sql).
  cancelled_by?: string | null;
  cancellation_notice?: string | null;
  fee_waived_at?: string | null;
  deleted_at?: string | null;
  free_pass_used?: boolean | null;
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

  let match: Match;
  try {
    match = await matchSession(checkout);
  } catch (err) {
    // The database couldn't be read, so we can't tell which session this is.
    // Guessing could mark the wrong one paid (or call it unmatched); ask
    // Stripe to try again instead.
    console.error('[stripe-webhook] session match failed on a database error:', err instanceof Error ? err.message : String(err));
    return new Response('Ledger lookup failed', { status: 500 });
  }
  if (!match.session) {
    console.warn(`[stripe-webhook] Could not match checkout ${checkout.id} to a session — review manually in the dashboard`);
    // The alert is the only record Owen has of this money, so if it didn't go
    // out, ask Stripe to try again. Once it has, 200 so Stripe stops.
    if (!(await alertUnmatched(checkout, match.reason))) return alertNotSent();
    return new Response('OK', { status: 200 });
  }
  let session: SessionRecord = match.session;

  if (session.clients?.is_low_cost) {
    // Low-cost sessions are cash-only and recorded manually — a Stripe payment
    // landing here would be unexpected, so tell Owen and change nothing.
    console.warn(`[stripe-webhook] Checkout ${checkout.id} matched low-cost client session ${session.id} — skipping (cash only)`);
    if (!(await alertLowCost(checkout, session))) return alertNotSent(); // not in the ledger either
    return new Response('OK', { status: 200 });
  }

  const paymentIntentId =
    typeof checkout.payment_intent === 'string'
      ? checkout.payment_intent
      : checkout.payment_intent?.id ?? null;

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
  let inLedger = true;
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
      inLedger = false;
      console.warn('[stripe-webhook] Could not log payment (run the payments migration):', ledgerErr.message);
    } else {
      // Without the ledger row a retry can't be pinned to this session, so
      // don't go further on a database fault. Stripe will retry.
      console.error('[stripe-webhook] ledger insert failed:', dbError(ledgerErr));
      return new Response('Ledger insert failed', { status: 500 });
    }
  }

  // 2. Mark the session paid, if it can be. The update is conditional, so a
  //    change landing after our read finds no row; we then read the session
  //    again and decide afresh.
  const amountPaid = checkout.amount_total;
  for (let attempt = 1; ; attempt++) {
    // This very payment is already on the session: a retried delivery.
    const samePayment = Boolean(paymentIntentId) && session.stripe_payment_intent_id === paymentIntentId;

    // No fee due (free cancellation, waived, deleted) or refunded: the money
    // stays in the ledger, the session is left alone and no receipt goes out.
    if (session.payment_status === 'refunded' || !feeCanBePaid(session)) {
      console.warn(`[stripe-webhook] No fee due on session ${session.id} — not marking paid, no receipt`);
      if (!samePayment && !(await alertNoFeeDue(checkout, session, inLedger)) && !inLedger) return alertNotSent();
      return new Response('OK', { status: 200 });
    }

    // Short payment: less money than this session's fee — e.g. an in-person
    // session paid through the cheaper online link, or a session id reused on
    // the wrong link. The money is in the ledger, but the session is NOT
    // auto-marked paid and no receipt goes out; Owen is emailed to review.
    // Overpayments (a client on a reduced fee paying the standard link) are
    // fine and flow as normal.
    const shortPaid = amountPaid != null && (session.fee ?? 0) > 0 && amountPaid < session.fee;

    if (session.payment_status === 'paid') {
      // Paid by a different payment, or by hand. Said on every delivery (the
      // alert's key stops repeats): the first one may have failed before this.
      if (!samePayment) {
        const receiptNow = !shortPaid && !session.receipt_sent_at && Boolean(session.clients?.email);
        if (!(await alertAlreadyPaid(checkout, session, inLedger, receiptNow)) && !inLedger) return alertNotSent();
      }
      console.log(`[stripe-webhook] Session ${session.id} already marked paid — left as it was`);
      if (shortPaid) return new Response('OK', { status: 200 });
      break;
    }

    if (shortPaid) {
      console.warn(`[stripe-webhook] Short payment for session ${session.id}: paid ${amountPaid}, fee ${session.fee} — not auto-marking paid`);
      if (!(await alertShortPayment(checkout, session, amountPaid as number, inLedger)) && !inLedger) return alertNotSent();
      return new Response('OK', { status: 200 });
    }

    const update = supabaseAdmin
      .from('sessions')
      .update({
        payment_status: 'paid',
        paid_at: new Date().toISOString(),
        ...(paymentIntentId ? { stripe_payment_intent_id: paymentIntentId } : {}),
      })
      .eq('id', session.id);
    const { data: updatedRows, error: updateErr } = await onlyIfStillPayable(update, session, session.status).select('id');

    if (updateErr) {
      console.error('[stripe-webhook] Supabase update failed for session', session.id, dbError(updateErr));
      // 500 so Stripe retries (with backoff, for up to three days): the money
      // has been taken, so a database blip must not leave the session unpaid
      // with nothing to pick it up. Every step below is idempotent.
      return new Response('Database update failed', { status: 500 });
    }
    if (updatedRows && updatedRows.length > 0) {
      console.log(`[stripe-webhook] Session ${session.id} marked paid (payment_intent=${paymentIntentId ?? 'none'})`);
      break;
    }

    // Nothing matched: the session changed under us.
    const { data: fresh, error: freshErr } = await supabaseAdmin
      .from('sessions')
      .select('*, clients(*)')
      .eq('id', session.id)
      .maybeSingle();
    if (freshErr) {
      console.error('[stripe-webhook] could not re-read session', session.id, dbError(freshErr));
      return new Response('Database read failed', { status: 500 });
    }
    if (!fresh) {
      await alertUnmatched(checkout, 'deleted');
      return new Response('OK', { status: 200 });
    }
    session = fresh as SessionRecord;
    if (attempt >= 3) {
      console.error('[stripe-webhook] session kept changing, asking Stripe to retry:', session.id);
      return new Response('Database update failed', { status: 500 });
    }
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

type Unmatched = 'no_email' | 'no_client' | 'shared_email' | 'no_unpaid' | 'deleted';
type Match = { session: SessionRecord; reason?: never } | { session: null; reason: Unmatched };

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
async function matchSession(checkout: Stripe.Checkout.Session): Promise<Match> {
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
    if (!logged.session_id) return { session: null, reason: 'deleted' }; // manual review
    const { data, error } = await supabaseAdmin
      .from('sessions')
      .select('*, clients(*)')
      .eq('id', logged.session_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? { session: data as SessionRecord } : { session: null, reason: 'deleted' };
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
    if (data) return { session: data as SessionRecord };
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
  if (!email) return { session: null, reason: 'no_email' };

  const { data: client, error: clientErr } = await supabaseAdmin
    .from('clients')
    .select('id')
    // Case-insensitive, but with LIKE wildcards escaped: an "_" or "%" in the
    // payer's email must not match someone else's address.
    .ilike('email', email.replace(/[\\%_]/g, '\\$&'))
    .maybeSingle();
  // PGRST116 from maybeSingle = more than one client has this address.
  if (clientErr && clientErr.code !== 'PGRST116') throw new Error(clientErr.message);
  if (clientErr) return { session: null, reason: 'shared_email' };
  if (!client) return { session: null, reason: 'no_client' };

  // Only a session that can actually be paid: unpaid (not refunded), not
  // cancelled, not waived, not deleted. The last two are optional columns, so
  // leave out whichever the database says it doesn't have yet.
  const find = (columns: string[]) => {
    let query = supabaseAdmin
      .from('sessions')
      .select('*, clients(*)')
      .eq('client_id', client.id)
      .eq('payment_status', 'unpaid')
      .neq('status', 'cancelled');
    for (const column of columns) query = query.is(column, null);
    if (format) query = query.eq('session_format', format);
    return query.order('session_date', { ascending: true }).limit(1);
  };
  let columns = ['deleted_at', 'fee_waived_at'];
  let found = await find(columns);
  while (found.error && columns.some(c => found.error!.message.includes(c))) {
    columns = columns.filter(c => !found.error!.message.includes(c));
    found = await find(columns);
  }
  // A database fault must not look like "no match": the caller answers 500.
  if (found.error) throw new Error(found.error.message);
  const candidate = found.data?.[0] as SessionRecord | undefined;
  return candidate ? { session: candidate } : { session: null, reason: 'no_unpaid' };
}

// ── Alerts to Owen ──────────────────────────────────────────────────────────
// Owen's own emails (never a client's): escaped, 24-hour clock.

/** Send one alert; true when Resend took it (now or on an earlier delivery).
 *  Never throws. The key (checkout + alert type) stops retries repeating it. */
async function alertOwen(checkoutId: string, type: string, subject: string, body: string): Promise<boolean> {
  // The switched-off sender returns no error, which would look like success.
  if (process.env.EMAILS_ENABLED !== 'true') {
    console.error(`[stripe-webhook] ${type} alert not sent: emails are disabled`);
    return false;
  }
  try {
    const result = await getResend().emails.send({
      from: EMAIL_FROM,
      to: CONTACT_EMAIL,
      subject,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#333;line-height:1.7;max-width:560px;">
        ${body}
      </div>`,
    }, { idempotencyKey: `stripe-alert/${type}/${checkoutId}`.slice(0, 256) });
    const error = result?.error as { name?: string; statusCode?: number | null } | null;
    // 409: this alert already went out under the same key.
    if (!error || error.statusCode === 409) return true;
    console.error(`[stripe-webhook] ${type} alert was rejected:`, error.name ?? 'unknown');
  } catch (err) {
    console.error(`[stripe-webhook] ${type} alert failed:`, err instanceof Error ? err.message : String(err));
  }
  return false;
}

/** The alert was the only record of this money: Stripe should try again. */
const alertNotSent = () => new Response('Alert not sent', { status: 500 });

const euros = (cents: number) => `€${(cents / 100).toFixed(2)}`;

/** "Tuesday 22 December, 16:00" in Dublin. */
function when(date: string | Date): string {
  const d = new Date(date);
  return `${d.toLocaleDateString('en-IE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Dublin' })}, ${formatClock24(d)}`;
}

const sessionLines = (session: SessionRecord) =>
  `<strong>Client:</strong> ${escapeHtml(session.clients?.full_name ?? 'A client')}<br>
        <strong>Session:</strong> ${when(session.session_date)} (${session.session_format === 'online' ? 'online' : 'in person'})<br>`;

/** What Stripe says about the money. */
function paymentLines(checkout: Stripe.Checkout.Session): string {
  const email = checkout.customer_details?.email ?? checkout.customer_email ?? null;
  return `<strong>Amount:</strong> ${checkout.amount_total != null ? euros(checkout.amount_total) : 'not given'}<br>
        <strong>Payer name:</strong> ${escapeHtml(checkout.customer_details?.name ?? 'not given')}<br>
        <strong>Payer email:</strong> ${escapeHtml(email ?? 'not given')}<br>
        <strong>Date:</strong> ${checkout.created ? when(new Date(checkout.created * 1000)) : 'not given'}<br>
        <strong>Stripe checkout id:</strong> ${escapeHtml(checkout.id)}`;
}

const ledgerLine = (inLedger: boolean) => (inLedger ? 'The payment is recorded in your ledger.' : 'The payment is not recorded in your ledger.');

const UNMATCHED_REASON: Record<Unmatched, string> = {
  no_email: 'the payment had no email address to match',
  no_client: 'no client has the payer&#39;s email address',
  shared_email: 'more than one client has the payer&#39;s email address',
  no_unpaid: 'the client has no unpaid session that matches',
  deleted: 'the session it was paid for has been deleted',
};

function alertUnmatched(checkout: Stripe.Checkout.Session, reason: Unmatched): Promise<boolean> {
  return alertOwen(checkout.id, 'unmatched', 'Stripe payment not matched to a session: please check',
    `<p>A Stripe payment came in, but it could not be matched to a session: ${UNMATCHED_REASON[reason]}. No session was marked paid and no receipt was sent.</p>
        <p>${paymentLines(checkout)}</p>
        <p>Please check it in Stripe. If it belongs to a session, mark that session paid in the dashboard and send the receipt from there.</p>`);
}

function alertLowCost(checkout: Stripe.Checkout.Session, session: SessionRecord): Promise<boolean> {
  return alertOwen(checkout.id, 'low-cost', 'Stripe payment from a low-cost client: please check',
    `<p>A Stripe payment came in from a low-cost (cash only) client, so no session was marked paid and no receipt was sent. The payment was not added to your ledger.</p>
        <p><strong>Client:</strong> ${escapeHtml(session.clients?.full_name ?? 'A client')}<br>
        ${paymentLines(checkout)}</p>
        <p>Please check it in Stripe.</p>`);
}

function alertNoFeeDue(checkout: Stripe.Checkout.Session, session: SessionRecord, inLedger: boolean): Promise<boolean> {
  const why = session.payment_status === 'refunded' ? 'it is marked refunded'
    : isDeleted(session) ? 'it was deleted'
    : session.fee_waived_at ? 'the fee was waived'
    : 'it was cancelled without a fee';
  return alertOwen(checkout.id, 'no-fee-due', 'Payment for a session with no fee due: please review',
    `<p>A Stripe payment came in for a session with no fee due, because ${why}. The session was left as it was and no receipt was sent.</p>
        <p>${sessionLines(session)}
        ${paymentLines(checkout)}</p>
        <p>${ledgerLine(inLedger)} You may need to refund it in Stripe.</p>`);
}

function alertAlreadyPaid(checkout: Stripe.Checkout.Session, session: SessionRecord, inLedger: boolean, receiptNow: boolean): Promise<boolean> {
  return alertOwen(checkout.id, 'already-paid', 'Session already marked paid: please check this payment',
    `<p>A Stripe payment came in for a session that was already marked paid. It may be a double payment, or it may belong to another session.</p>
        <p>${sessionLines(session)}
        ${paymentLines(checkout)}</p>
        <p>${ledgerLine(inLedger)} ${receiptNow ? 'No receipt had gone out for this session, so the client is being sent one for this payment.' : 'No receipt was sent for this payment.'} Please check it in Stripe.</p>`);
}

function alertShortPayment(checkout: Stripe.Checkout.Session, session: SessionRecord, amountPaid: number, inLedger: boolean): Promise<boolean> {
  return alertOwen(checkout.id, 'short-payment', 'Payment below the session fee: please review',
    `<p>A Stripe payment came in for less than the session fee, so the session was <strong>not</strong> marked paid and no receipt was sent.</p>
        <p>${sessionLines(session)}
        <strong>Paid:</strong> ${euros(amountPaid)} &nbsp;·&nbsp; <strong>Fee:</strong> ${euros(session.fee)}</p>
        <p>${ledgerLine(inLedger)} If it's fine, mark the session paid in the dashboard and send the receipt from there.</p>`);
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
    // Name and status only: the message can contain the client's address.
    const { name, statusCode } = emailResult.error as { name?: string; statusCode?: number | null };
    console.error('[stripe-webhook] Receipt email failed:', name ?? 'unknown', statusCode ?? '');
    return false;
  }
  // No client email in logs (docs/DATA-RETENTION.md).
  console.log('[stripe-webhook] Receipt sent');
  return true;
}
