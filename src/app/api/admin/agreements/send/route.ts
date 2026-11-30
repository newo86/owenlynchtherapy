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
  MAX_PER_CALL, NEEDS_MIGRATION, expiryFrom, generateToken, hashToken, isMissingTable, recentlyAsked,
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
//   - never logs a client's name, email or link
// If the table isn't there yet it answers 503 and nothing else is affected.

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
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
    .select('client_id, sent_at, expires_at, signed_at')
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

  if (eligible.length === 0) {
    return NextResponse.json({ sent: 0, failed: 0, skipped, unrecorded: 0 }, { headers: noCache });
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

  let sent = 0;
  let failed = 0;
  let unrecorded = 0;
  for (const c of eligible) {
    const token = generateToken();
    const requestId = randomUUID();

    // 1. Claim: the row exists (hash only) before anything is emailed.
    const { error: claimErr } = await supabaseAdmin.from('agreement_requests').insert({
      id: requestId,
      client_id: c.id,
      token_hash: hashToken(token),
      expires_at: expiryFrom(now).toISOString(),
      sent_at: null,
    });
    if (claimErr) {
      if (isMissingTable(claimErr) && sent === 0 && failed === 0) {
        return NextResponse.json({ error: NEEDS_MIGRATION }, { status: 503, headers: noCache });
      }
      console.error('[agreements/send] claim error:', dbError(claimErr));
      failed += 1;
      continue;
    }

    // 2. Send. Anything but a confirmed id counts as not sent.
    const mail = buildAgreementEmail({ firstName: c.firstName, url: `${siteUrl}/agreement/${token}` });
    let ok = false;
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
      ok = !result.error && !!result.data?.id;
      if (!ok) console.error('[agreements/send] send rejected:', result.error ? JSON.stringify({ name: result.error.name, message: result.error.message }) : 'no id returned');
    } catch (err) {
      console.error('[agreements/send] send threw:', err instanceof Error ? err.message : String(err));
    }

    if (!ok) {
      // 3a. Release: nobody received this link, so it must not exist.
      const { error: releaseErr } = await supabaseAdmin.from('agreement_requests').delete().eq('id', requestId);
      if (releaseErr) console.error('[agreements/send] release error:', dbError(releaseErr));
      failed += 1;
      continue;
    }

    // 3b. Record the send time (retry once; the email has already gone).
    let recorded = false;
    for (let attempt = 0; attempt < 2 && !recorded; attempt++) {
      const { error: markErr } = await supabaseAdmin.from('agreement_requests').update({ sent_at: new Date().toISOString() }).eq('id', requestId);
      if (markErr) console.error('[agreements/send] mark-sent error:', dbError(markErr));
      else recorded = true;
    }
    sent += 1;
    if (!recorded) unrecorded += 1;
  }

  return NextResponse.json({ sent, failed, skipped, unrecorded }, { headers: noCache });
}
