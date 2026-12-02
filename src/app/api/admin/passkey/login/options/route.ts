import { NextRequest, NextResponse } from 'next/server';
import { generateAuthenticationOptions } from '@simplewebauthn/server';
import {
  ipAllowed, noCache, PASSKEY_TOO_MANY_MESSAGE, PASSKEY_UNAVAILABLE_MESSAGE, passkeyRp, storeChallenge,
} from '@/lib/adminPasskeys';

// Sign in with Face ID / Touch ID, step 1 (no session yet). Hands back a
// one-time challenge and an EMPTY allowCredentials list: the device offers
// whichever passkey it holds for this site, so nothing here says which
// credentials exist.
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const rp = passkeyRp();
  if (!rp) return NextResponse.json({ error: PASSKEY_UNAVAILABLE_MESSAGE }, { status: 403, headers: noCache });
  if (!(await ipAllowed('passkey-login-options', req, 20))) {
    return NextResponse.json({ error: PASSKEY_TOO_MANY_MESSAGE }, { status: 429, headers: noCache });
  }
  const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required' });
  if (!(await storeChallenge(options.challenge, 'login'))) {
    return NextResponse.json({ error: PASSKEY_UNAVAILABLE_MESSAGE }, { status: 503, headers: noCache });
  }
  return NextResponse.json({ options }, { headers: noCache });
}
