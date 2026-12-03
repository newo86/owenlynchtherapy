import { NextRequest, NextResponse } from 'next/server';
import { verifyAuthenticationResponse, type AuthenticationResponseJSON } from '@simplewebauthn/server';
import { supabaseAdmin } from '@/lib/supabase';
import { issueAdminSession } from '@/lib/adminSession';
import {
  challengeFromResponse, consumeChallenge, ipAllowed, noCache, PASSKEY_FAILED_MESSAGE,
  PASSKEY_TOO_MANY_MESSAGE, PASSKEY_UNAVAILABLE_MESSAGE, passkeyLoginBlocked, passkeyRp, recordPasskeyFailure,
} from '@/lib/adminPasskeys';

// Sign in with Face ID / Touch ID, step 2 (no session yet). On success this
// issues the session through the SAME helper as password sign-in.
//
// The wrong-password lock (adminLoginLock) is deliberately NOT checked here:
// it exists to stop password guessing, and a valid passkey signature needs
// the private key inside Owen's own device plus his face or finger, so it
// can't be guessed. Locking it too would let a stranger typing junk
// passwords lock Owen out of his own phone. Passkey attempts have their own
// limits (per IP, and 10 FAILURES per 15 minutes in total).
//
// Every failure (unknown or removed credential, used or expired challenge,
// bad signature, a non-platform authenticator, counter going backwards) gives the same reply.
export const dynamic = 'force-dynamic';

function failed(status = 401) {
  return NextResponse.json({ error: PASSKEY_FAILED_MESSAGE }, { status, headers: noCache });
}
// Plain refusal: nothing counts toward the account-wide cap, so strangers
// sending junk (no challenge, unknown key) can't pause Owen's own sign-in.
const fail = () => failed();
// A signature check against a real, active credential failed.
async function failSignature() {
  await recordPasskeyFailure();
  return failed();
}

export async function POST(req: NextRequest) {
  const rp = passkeyRp();
  if (!rp) return NextResponse.json({ error: PASSKEY_UNAVAILABLE_MESSAGE }, { status: 403, headers: noCache });
  if (!(await ipAllowed('passkey-login-verify', req, 10))) {
    return NextResponse.json({ error: PASSKEY_TOO_MANY_MESSAGE }, { status: 429, headers: noCache });
  }
  if (await passkeyLoginBlocked()) {
    return NextResponse.json({ error: PASSKEY_TOO_MANY_MESSAGE }, { status: 429, headers: noCache });
  }

  let body: { response?: unknown };
  try { body = await req.json(); } catch { return failed(400); }
  const response = body.response as AuthenticationResponseJSON | undefined;
  const credId = response && typeof response.id === 'string' ? response.id : '';
  const challenge = challengeFromResponse(response);
  if (!credId || credId.length > 1024 || !challenge) return fail();

  // Use the challenge up first, so a replayed response can never verify twice.
  if (!(await consumeChallenge(challenge, 'login'))) return fail();

  const { data: row, error } = await supabaseAdmin
    .from('admin_passkeys')
    .select('id, public_key, counter, transports, device_label, backed_up')
    .eq('credential_id', credId)
    .is('revoked_at', null)
    .maybeSingle();
  if (error || !row) return fail();
  // Refuse cross-platform (a phone or key used through a QR code or cable). A
  // missing value is accepted: older Safari may omit it, and the field is
  // unsigned, so refusing null would add no security.
  if (response?.authenticatorAttachment === 'cross-platform') return fail();
  const storedCounter = Number(row.counter);

  let result;
  try {
    result = await verifyAuthenticationResponse({
      response: response as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: {
        id: credId,
        publicKey: new Uint8Array(Buffer.from(String(row.public_key), 'base64url')),
        counter: storedCounter,
        transports: (row.transports as string[] | null) ?? undefined,
      },
    });
  } catch {
    return failSignature();
  }
  if (!result.verified) return failSignature();

  // Replay guard. Apple passkeys always report 0, so 0 -> 0 is fine; once
  // either side is non-zero the counter must go up.
  const newCounter = result.authenticationInfo.newCounter;
  if ((storedCounter > 0 || newCounter > 0) && newCounter <= storedCounter) return fail();

  // Conditional update: only if the key is still active and the counter is
  // still what we read, so a concurrent replay or a removal in between wins.
  const { data: updated, error: upErr } = await supabaseAdmin
    .from('admin_passkeys')
    .update({ counter: newCounter, last_used_at: new Date().toISOString(), backed_up: Boolean(result.authenticationInfo.credentialBackedUp) })
    .eq('id', row.id)
    .eq('counter', row.counter)
    .is('revoked_at', null)
    .select('id')
    .maybeSingle();
  if (upErr || !updated) return fail();

  // A synced passkey's device name can't be vouched for, so the notice omits it.
  return issueAdminSession({ passkeyLabel: result.authenticationInfo.credentialBackedUp ? null : String(row.device_label) });
}
