import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { rateLimit, trackTokenFailure, isTokenBlocked } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { lookupRequest } from '@/lib/agreementLookup';
import { AGREEMENT_VERSION, hashToken } from '@/lib/agreementRequests';

// POST /api/agreement/sign { token, consent_therapeutic_agreement,
// consent_privacy_policy, consent_data_storage } (all three must be true).
// Public: the private link token is the credential. The token is checked by
// its hash, must be unexpired and unsigned, and the signature is recorded once
// by a conditional update (signed_at must still be null), so a double tap or
// a replay can never sign twice or overwrite the first signature.
// Rate limited per IP; repeated bad tokens block the IP for an hour.

export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  if (!rateLimit('agreement-sign', ip, 10, 15 * 60 * 1000)
      || !(await rateLimitDurable('agreement-sign', ip, 10, 15 * 60 * 1000))
      || isTokenBlocked(ip)) {
    return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429, headers: noCache });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400, headers: noCache });
  }

  const token = body.token;
  const found = await lookupRequest(token);
  if (found.state === 'invalid') {
    trackTokenFailure(ip);
    return NextResponse.json({ error: 'This link is not valid.', reason: 'invalid' }, { status: 400, headers: noCache });
  }
  if (found.state === 'unavailable') {
    return NextResponse.json({ error: 'Something went wrong. Please try again in a moment.' }, { status: 503, headers: noCache });
  }
  if (found.state === 'signed') {
    return NextResponse.json({ error: 'Already signed.', reason: 'signed' }, { status: 409, headers: noCache });
  }
  if (found.state === 'expired') {
    return NextResponse.json({ error: 'This link has expired.', reason: 'expired' }, { status: 410, headers: noCache });
  }

  if (body.consent_therapeutic_agreement !== true || body.consent_privacy_policy !== true || body.consent_data_storage !== true) {
    return NextResponse.json({ error: 'Please tick all three boxes to continue.', reason: 'consents' }, { status: 400, headers: noCache });
  }

  const nowIso = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from('agreement_requests')
    .update({
      signed_at: nowIso,
      consent_therapeutic_agreement: true,
      consent_privacy_policy: true,
      consent_data_storage: true,
      agreement_version: AGREEMENT_VERSION,
    })
    .eq('token_hash', hashToken(token as string))
    .is('signed_at', null)
    .gt('expires_at', nowIso)
    .select('id');

  if (error) {
    console.error('[agreement/sign] update error:', dbError(error));
    return NextResponse.json({ error: 'Something went wrong. Please try again in a moment.' }, { status: 500, headers: noCache });
  }
  if (!data || data.length === 0) {
    // Lost a race: someone signed (or it expired) between the check and the write.
    const again = await lookupRequest(token);
    const reason = again.state === 'expired' ? 'expired' : 'signed';
    return NextResponse.json({ error: reason === 'expired' ? 'This link has expired.' : 'Already signed.', reason }, { status: reason === 'expired' ? 410 : 409, headers: noCache });
  }
  return NextResponse.json({ ok: true }, { headers: noCache });
}
