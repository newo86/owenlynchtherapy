import { NextRequest, NextResponse } from 'next/server';
import { generateRegistrationOptions } from '@simplewebauthn/server';
import { requireAdmin } from '@/lib/adminAuth';
import { checkReauthPassword, REAUTH_MESSAGE } from '@/lib/adminLoginLock';
import { checkSecondFactor, SECOND_FACTOR_MESSAGE } from '@/lib/adminSecondFactor';
import { supabaseAdmin } from '@/lib/supabase';
import {
  cleanLabel, MAX_ACTIVE_PASSKEYS, noCache, PASSKEY_ALGORITHMS, PASSKEY_UNAVAILABLE_MESSAGE,
  passkeyRp, passkeyTablesReady, setBindingCookie, storeChallenge,
} from '@/lib/adminPasskeys';
import { PRACTICE } from '@/practice.config';

// Settings > Account > Sign-in devices > Add this device, step 1. Needs a
// signed-in session AND, in the same request, the current password (plus the
// 6-digit code when two-factor is on): a stolen session alone can't enrol its
// own device. Only after that is a one-time challenge (purpose 'register')
// created; register/verify can't succeed without one.
export const dynamic = 'force-dynamic';

// A fixed handle for the one dashboard account: adding the same synced passkey
// twice replaces it instead of piling up copies.
const USER_HANDLE = new TextEncoder().encode('dashboard-admin');

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const rp = passkeyRp();
  if (!rp || !(await passkeyTablesReady())) {
    return NextResponse.json({ error: PASSKEY_UNAVAILABLE_MESSAGE }, { status: 403, headers: noCache });
  }

  let body: { password?: unknown; code?: unknown; label?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: noCache }); }

  const label = cleanLabel(body.label, req.headers.get('user-agent'));
  if ('error' in label) return NextResponse.json({ error: label.error }, { status: 400, headers: noCache });

  const { data: active, error: listErr } = await supabaseAdmin.from('admin_passkeys').select('credential_id, transports').is('revoked_at', null);
  if (listErr) return NextResponse.json({ error: PASSKEY_UNAVAILABLE_MESSAGE }, { status: 503, headers: noCache });
  if ((active ?? []).length >= MAX_ACTIVE_PASSKEYS) {
    return NextResponse.json({ error: `You already have ${MAX_ACTIVE_PASSKEYS} devices. Remove one first.` }, { status: 409, headers: noCache });
  }

  // Fresh re-auth: same checks and limits as "Change password".
  const check = await checkReauthPassword(typeof body.password === 'string' ? body.password : '');
  if (check === 'limited') return NextResponse.json({ error: REAUTH_MESSAGE.limited }, { status: 429, headers: noCache });
  if (check !== 'ok') return NextResponse.json({ error: REAUTH_MESSAGE.wrong }, { status: 400, headers: noCache });
  const second = await checkSecondFactor(body.code);
  if (second !== 'ok') {
    return NextResponse.json({ error: SECOND_FACTOR_MESSAGE[second], mfaRequired: true }, { status: second === 'limited' ? 429 : 400, headers: noCache });
  }

  const options = await generateRegistrationOptions({
    rpName: PRACTICE.businessName,
    rpID: rp.rpID,
    userName: 'dashboard',
    userDisplayName: 'Dashboard',
    userID: USER_HANDLE,
    attestationType: 'none',
    supportedAlgorithmIDs: PASSKEY_ALGORITHMS,
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
    excludeCredentials: (active ?? []).map(c => ({ id: String(c.credential_id), transports: (c.transports as string[] | null) ?? undefined })),
  });
  // Tie the challenge to this browser: the nonce lives in an httpOnly cookie,
  // only its hash is stored.
  const res = NextResponse.json({ options: { ...options, hints: ['client-device'] }, label: label.label }, { headers: noCache });
  const bindingHash = setBindingCookie(res);
  if (!(await storeChallenge(options.challenge, 'register', bindingHash))) {
    return NextResponse.json({ error: 'Could not start. Nothing was changed; try again.' }, { status: 503, headers: noCache });
  }
  return res;
}
