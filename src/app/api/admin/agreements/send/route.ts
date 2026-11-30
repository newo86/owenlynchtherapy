import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { rateLimit } from '@/lib/rateLimit';
import { getResend } from '@/lib/resend';
import { EMAIL_FROM, CONTACT_EMAIL } from '@/lib/emailTemplates';
import { generateTherapeuticAgreementPDF } from '@/lib/pdf/generateTherapeuticAgreementPDF';
import { generatePrivacyPolicyPDF } from '@/lib/pdf/generatePrivacyPolicyPDF';
import { buildAgreementEmail } from '@/lib/agreementEmail';
import {
  DAILY_CAP, MAX_PER_CALL, RESEND_GUARD_DAYS, NEEDS_MIGRATION, expiryFrom, generateToken, hashToken, isMissingTable, recentlyAsked,
  type RequestRow,
} from '@/lib/agreementRequests';
import { PRACTICE, SITE_URL } from '@/practice.config';

// POST /api/admin/agreements/send { client_ids: uuid[] (1..25) }
//
// Emails each chosen client a private link to read and agree to the updated
// agreement and privacy policy. Only ever called after Owen confirms the exact
// list in the dashboard. Safety rules:
//   - KILL SWITCH: unless EMAILS_ENABLED is 'true' nothing is created or sent
//   - only active clients with an email; anyone asked in the last 7 days who
//     hasn't signed is skipped (and reported)
//   - CLAIM BEFORE SEND: the request row (with only the token's SHA-256 hash)
//     is inserted first, the email goes out with an idempotency key built from
//     the row id, and the row is deleted again if the send fails, so there is
//     never a live link nobody received
//   - one email per client, at most 25 per call, sent one after another
//   - a thrown send is "unconfirmed": the row stays, the client counts as asked
//   - stops after ~45 s and reports the rest as "not sent yet"; at most 50
//     requests per 24 hours, counted in the database
//   - never logs a client's name, email or link
// If the table isn't there yet it answers 503 and nothing else is affected.

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const SEND_BUDGET_MS = 45_000;
const noCache = { 'Cache-Control': 'no-store, no-cache' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

type SkipReason = 'recently_sent' | 'no_email' | 'not_active' | 'not_found';

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  if (!rateLimit('agreements-send', ip, 20, 60 * 60 * 1000)) {
    return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429, headers: noCache });
  }

  let body: { client_ids?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: noCache });
  }
  const ids = body.client_ids;
  if (!Array.isArray(ids) || ids.length < 1 || !ids.every(i => typeof i === 'string' && UUID.test(i))) {
    return NextResponse.json({ error: 'Choose at least one client.' }, { status: 400, headers: noCache });
  }
  const clientIds = [...new Set(ids as string[])];
  if (clientIds.length > MAX_PER_CALL) {
    return NextResponse.json({ error: `Please send to at most ${MAX_PER_CALL} clients at a time.` }, { status: 400, headers: noCache });
  }

  if (process.env.EMAILS_ENABLED !== 'true') {
    return NextResponse.json(
      { error: 'Emails are switched off at the moment, so nothing was sent.', sent: 0, failed: 0, skipped: [], unrecorded: 0 },
      { status: 409, headers: noCache },
    );
  }

  const { data: clients, error: clientsErr } = await supabaseAdmin
    .from('clients')
    .select('id, full_name, email, status')
    .in('id', clientIds);
  if (clientsErr) {
    console.error('[agreements/send] clients read error:', dbError(clientsErr));
    return NextResponse.json({ error: 'Could not load your clients. Nothing was sent.' }, { status: 500, headers: noCache });
  }
  const byId = new Map((clients ?? []).map(c => [c.id as string, c]));

  const { data: existing, error: existingErr } = await supabaseAdmin
    .from('agreement_requests')
    .select('client_id, sent_at, expires_at, signed_at, created_at')
    .in('client_id', clientIds);
  if (existingErr) {
    if (isMissingTable(existingErr)) return NextResponse.json({ error: NEEDS_MIGRATION }, { status: 503, headers: noCache });
    console.error('[agreements/send] requests read error:', dbError(existingErr));
    return NextResponse.json({ error: 'Could not check earlier requests. Nothing was sent.' }, { status: 500, headers: noCache });
  }
  const rowsByClient = new Map<string, RequestRow[]>();
  for (const r of (existing ?? []) as Array<RequestRow & { client_id: string }>) {
    rowsByClient.set(r.client_id, [...(rowsByClient.get(r.client_id) ?? []), r]);
  }

  const now = new Date();
  const skipped: Array<{ client_id: string; reason: SkipReason }> = [];
  const eligible: Array<{ id: string; firstName: string; email: string }> = [];
  for (const id of clientIds) {
    const c = byId.get(id);
    if (!c) { skipped.push({ client_id: id, reason: 'not_found' }); continue; }
    if (c.status !== 'active') { skipped.push({ client_id: id, reason: 'not_active' }); continue; }
    const email = typeof c.email === 'string' ? c.email.trim() : '';
    if (!email || !EMAIL_RE.test(email)) { skipped.push({ client_id: id, reason: 'no_email' }); continue; }
    if (recentlyAsked(rowsByClient.get(id) ?? [], now)) { skipped.push({ client_id: id, reason: 'recently_sent' }); continue; }
    const firstName = String(c.full_name ?? '').trim().split(/\s+/)[0] || 'there';
    eligible.push({ id, firstName, email });
  }

  const none = { sent: 0, failed: 0, unrecorded: 0, sent_ids: [], failed_ids: [], unconfirmed_ids: [], not_sent_yet_ids: [] };
  if (eligible.length === 0) {
    return NextResponse.json({ ...none, skipped }, { headers: noCache });
  }

  // Daily cap, counted in the database. Two overlapping requests can both read
  // the count before either claims, so this is a backstop only; the per-client
  // guard (claim, re-read, 7-day rule) is what stops a repeat email. (not in memory): at most 50 requests
  // created in any 24 hours, however many calls they come from.
  const { count: recentCount, error: capErr } = await supabaseAdmin
    .from('agreement_requests')
    .select('id', { count: 'exact', head: true })
    .gte('created_at', new Date(now.getTime() - 86_400_000).toISOString());
  if (capErr) {
    if (isMissingTable(capErr)) return NextResponse.json({ error: NEEDS_MIGRATION }, { status: 503, headers: noCache });
    console.error('[agreements/send] cap read error:', dbError(capErr));
    return NextResponse.json({ error: 'Could not check the daily limit. Nothing was sent.' }, { status: 500, headers: noCache });
  }
  if ((recentCount ?? 0) + eligible.length > DAILY_CAP) {
    return NextResponse.json(
      { error: `To be safe, at most ${DAILY_CAP} of these emails go out in 24 hours, and that limit would be passed. Nothing was sent. Try again tomorrow, or send fewer.` },
      { status: 429, headers: noCache },
    );
  }

  // The same two PDFs the welcome email attaches. The email says "attached",
  // so if they can't be made, nothing is sent.
  let agreementPdf: Buffer;
  let privacyPdf: Buffer;
  try {
    [agreementPdf, privacyPdf] = await Promise.all([generateTherapeuticAgreementPDF(), generatePrivacyPolicyPDF()]);
  } catch (err) {
    console.error('[agreements/send] PDF generation failed:', err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: 'Could not prepare the documents. Nothing was sent.' }, { status: 500, headers: noCache });
  }
  const fileBase = PRACTICE.businessName.replace(/\s+/g, '-');
  const attachments = [
    { filename: `${fileBase}-Therapeutic-Agreement.pdf`, content: agreementPdf },
    { filename: `${fileBase}-Privacy-Policy.pdf`, content: privacyPdf },
  ];
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? SITE_URL).replace(/\/$/, '');

  // Stop well inside the function limit (maxDuration is 60 s); whoever is left
  // is reported as "not sent yet" and can be sent again.
  const deadline = Date.now() + SEND_BUDGET_MS;
  const sentIds: string[] = [];
  const failedIds: string[] = [];
  const unconfirmedIds: string[] = [];
  const notSentYet: string[] = [];
  let unrecorded = 0;
  for (const c of eligible) {
    if (Date.now() > deadline) { notSentYet.push(c.id); continue; }
    const token = generateToken();
    const requestId = randomUUID();

    // 0. Clear this client's stale unconfirmed claims (never sent, never
    // signed, over 7 days old) so they cannot block a client forever.
    await supabaseAdmin.from('agreement_requests').delete()
      .eq('client_id', c.id).is('sent_at', null).is('signed_at', null)
      .lt('created_at', new Date(now.getTime() - RESEND_GUARD_DAYS * 86_400_000).toISOString());

    // 1. Claim: the row exists (hash only) before anything is emailed. The
    // partial unique index allows one open claim per client, so a concurrent
    // request for the same client loses here and sends nothing.
    const { error: claimErr } = await supabaseAdmin.from('agreement_requests').insert({
      id: requestId,
      client_id: c.id,
      token_hash: hashToken(token),
      expires_at: expiryFrom(now).toISOString(),
      sent_at: null,
    });
    if (claimErr) {
      if (claimErr.code === '23505') { skipped.push({ client_id: c.id, reason: 'recently_sent' }); continue; }
      if (isMissingTable(claimErr) && sentIds.length === 0 && failedIds.length === 0 && unconfirmedIds.length === 0) {
        return NextResponse.json({ error: NEEDS_MIGRATION }, { status: 503, headers: noCache });
      }
      console.error('[agreements/send] claim error:', dbError(claimErr));
      failedIds.push(c.id);
      continue;
    }

    // 1b. Re-read after claiming. The unique index only stops two OPEN claims;
    // a request that read the rows before another one claimed and recorded its
    // send would otherwise go on to email the client again. If any OTHER row
    // now counts as "asked", give the claim back and send nothing.
    const { data: afterClaim, error: recheckErr } = await supabaseAdmin
      .from('agreement_requests')
      .select('id, client_id, sent_at, expires_at, signed_at, created_at')
      .eq('client_id', c.id);
    const others = ((afterClaim ?? []) as Array<RequestRow & { id: string }>).filter(r => r.id !== requestId);
    if (recheckErr || recentlyAsked(others, now)) {
      await supabaseAdmin.from('agreement_requests').delete().eq('id', requestId);
      if (recheckErr) { console.error('[agreements/send] recheck error:', dbError(recheckErr)); failedIds.push(c.id); }
      else skipped.push({ client_id: c.id, reason: 'recently_sent' });
      continue;
    }

    // 2. Send. Only an explicit provider error proves nothing went out; a
    // thrown send (timeout, network) or an answer with no id is unconfirmed,
    // and its claim row is KEPT so the client counts as already asked.
    const mail = buildAgreementEmail({ firstName: c.firstName, url: `${siteUrl}/agreement/${token}` });
    let outcome: 'sent' | 'rejected' | 'unconfirmed' = 'unconfirmed';
    try {
      const result = await getResend().emails.send({
        from: EMAIL_FROM,
        to: c.email,
        replyTo: CONTACT_EMAIL,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        attachments,
      }, { idempotencyKey: `agreement-request/${requestId}` });
      if (result.error) {
        outcome = 'rejected';
        console.error('[agreements/send] send rejected:', JSON.stringify({ name: result.error.name, message: result.error.message }));
      } else if (result.data?.id) {
        outcome = 'sent';
      }
    } catch (err) {
      console.error('[agreements/send] send threw (unconfirmed):', err instanceof Error ? err.message : String(err));
    }

    if (outcome === 'rejected') {
      // 3a. Release: the provider said no, so nobody received this link.
      const { error: releaseErr } = await supabaseAdmin.from('agreement_requests').delete().eq('id', requestId);
      if (releaseErr) console.error('[agreements/send] release error:', dbError(releaseErr));
      failedIds.push(c.id);
      continue;
    }
    if (outcome === 'unconfirmed') { unconfirmedIds.push(c.id); continue; }

    // 3b. Record the send time (retry once; the email has already gone).
    let recorded = false;
    for (let attempt = 0; attempt < 2 && !recorded; attempt++) {
      const { error: markErr } = await supabaseAdmin.from('agreement_requests').update({ sent_at: new Date().toISOString() }).eq('id', requestId);
      if (markErr) console.error('[agreements/send] mark-sent error:', dbError(markErr));
      else recorded = true;
    }
    sentIds.push(c.id);
    if (!recorded) unrecorded += 1;
  }

  return NextResponse.json({
    sent: sentIds.length, failed: failedIds.length, unrecorded,
    sent_ids: sentIds, failed_ids: failedIds, unconfirmed_ids: unconfirmedIds, not_sent_yet_ids: notSentYet,
    skipped,
  }, { headers: noCache });
}
