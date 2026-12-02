import { NextRequest, NextResponse } from 'next/server';
import { verifyRegistrationResponse, type RegistrationResponseJSON } from '@simplewebauthn/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin } from '@/lib/supabase';
import { passkeyAddedEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';
import {
  BINDING_COOKIE, challengeFromResponse, cleanLabel, cleanTransports, clearBindingCookie, consumeChallenge, hashNonce, ipAllowed, MAX_ACTIVE_PASSKEYS, noCache,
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

  // Platform authenticators only (Face ID / Touch ID on this device): a phone
  // or security key used from elsewhere reports cross-platform.
  if ((body.response as { authenticatorAttachment?: string } | undefined)?.authenticatorAttachment === 'cross-platform') {
    return NextResponse.json({ error: 'Only Face ID or Touch ID on this device can be added.' }, { status: 400, headers: noCache });
  }

  // The challenge must have been made for THIS browser (nonce cookie).
  const nonce = req.cookies.get(BINDING_COOKIE)?.value;
  const challenge = challengeFromResponse(body.response);
  if (!nonce || !challenge || !(await consumeChallenge(challenge, 'register', hashNonce(nonce)))) {
    return clearBindingCookie(NextResponse.json({ error: 'That took too long or was already used. Start again.' }, { status: 400, headers: noCache }));
  }
  const done = (payload: object, status: number) => clearBindingCookie(NextResponse.json(payload, { status, headers: noCache }));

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
    return done({ error: FAILED }, 400);
  }
  if (!verified.verified || !verified.registrationInfo) {
    return done({ error: FAILED }, 400);
  }

  const { data: active, error: countErr } = await supabaseAdmin.from('admin_passkeys').select('id').is('revoked_at', null);
  if (countErr) return done({ error: PASSKEY_UNAVAILABLE_MESSAGE }, 503);
  if ((active ?? []).length >= MAX_ACTIVE_PASSKEYS) {
    return done({ error: `You already have ${MAX_ACTIVE_PASSKEYS} devices. Remove one first.` }, 409);
  }

  const cred = verified.registrationInfo.credential;
  const transports = (body.response as RegistrationResponseJSON).response?.transports;
  const { data: row, error } = await supabaseAdmin.from('admin_passkeys').insert({
    credential_id: cred.id,
    public_key: Buffer.from(cred.publicKey).toString('base64url'),
    counter: cred.counter,
    transports: cleanTransports(transports),
    device_label: label.label,
    backed_up: Boolean(verified.registrationInfo.credentialBackedUp),
  }).select('id').single();
  if (error || !row) return done({ error: FAILED }, 400);

  await sendAdminPasswordEmail(passkeyAddedEmail(label.label, new Date()), `admin-passkey-added/${row.id}`);
  return done({ ok: true, label: label.label }, 200);
}
