import { NextRequest, NextResponse } from 'next/server';
import { verifyRegistrationResponse, type RegistrationResponseJSON } from '@simplewebauthn/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin } from '@/lib/supabase';
import { passkeyAddedEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';
import {
  challengeFromResponse, cleanLabel, consumeChallenge, ipAllowed, MAX_ACTIVE_PASSKEYS, noCache,
  PASSKEY_ALGORITHMS, PASSKEY_TOO_MANY_MESSAGE, PASSKEY_UNAVAILABLE_MESSAGE, passkeyRp,
} from '@/lib/adminPasskeys';

// Add this device, step 2: check what Face ID / Touch ID created and save the
// public key. Needs a signed-in session and a live 'register' challenge, which
// only register/options (after the password and code) can create. The server
// stores the public key only; the private key never leaves the device.
export const dynamic = 'force-dynamic';
const FAILED = 'Could not add this device. Nothing was changed; try again.';

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const rp = passkeyRp();
  if (!rp) return NextResponse.json({ error: PASSKEY_UNAVAILABLE_MESSAGE }, { status: 403, headers: noCache });
  if (!(await ipAllowed('passkey-register-verify', req, 10))) {
    return NextResponse.json({ error: PASSKEY_TOO_MANY_MESSAGE }, { status: 429, headers: noCache });
  }

  let body: { response?: unknown; label?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: noCache }); }
  const label = cleanLabel(body.label, req.headers.get('user-agent'));
  if ('error' in label) return NextResponse.json({ error: label.error }, { status: 400, headers: noCache });

  const challenge = challengeFromResponse(body.response);
  if (!challenge || !(await consumeChallenge(challenge, 'register'))) {
    return NextResponse.json({ error: 'That took too long or was already used. Start again.' }, { status: 400, headers: noCache });
  }

  let verified;
  try {
    verified = await verifyRegistrationResponse({
      response: body.response as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      supportedAlgorithmIDs: PASSKEY_ALGORITHMS,
    });
  } catch {
    return NextResponse.json({ error: FAILED }, { status: 400, headers: noCache });
  }
  if (!verified.verified || !verified.registrationInfo) {
    return NextResponse.json({ error: FAILED }, { status: 400, headers: noCache });
  }

  const { data: active, error: countErr } = await supabaseAdmin.from('admin_passkeys').select('id').is('revoked_at', null);
  if (countErr) return NextResponse.json({ error: PASSKEY_UNAVAILABLE_MESSAGE }, { status: 503, headers: noCache });
  if ((active ?? []).length >= MAX_ACTIVE_PASSKEYS) {
    return NextResponse.json({ error: `You already have ${MAX_ACTIVE_PASSKEYS} devices. Remove one first.` }, { status: 409, headers: noCache });
  }

  const cred = verified.registrationInfo.credential;
  const transports = (body.response as RegistrationResponseJSON).response?.transports;
  const { data: row, error } = await supabaseAdmin.from('admin_passkeys').insert({
    credential_id: cred.id,
    public_key: Buffer.from(cred.publicKey).toString('base64url'),
    counter: cred.counter,
    transports: Array.isArray(transports) ? transports.filter(t => typeof t === 'string').slice(0, 8) : null,
    device_label: label.label,
  }).select('id').single();
  if (error || !row) return NextResponse.json({ error: FAILED }, { status: 400, headers: noCache });

  await sendAdminPasswordEmail(passkeyAddedEmail(label.label, new Date()), `admin-passkey-added/${row.id}`);
  return NextResponse.json({ ok: true, label: label.label }, { headers: noCache });
}
