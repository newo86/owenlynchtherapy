import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { ADMIN_COOKIE, createSessionToken, sessionCookieOptions, SESSION_TTL_SECONDS } from '@/lib/adminAuth';
import { sendAdminPasswordEmail, signInEmail } from '@/lib/adminPasswordEmail';

const noCache = { 'Cache-Control': 'no-store, no-cache' };

/**
 * The ONE place a dashboard sign-in becomes a session: password (+ code) and
 * passkey sign-in both end here, so the cookie options, the signed token and
 * the "New sign-in" notice are identical. `via` only changes the wording of the
 * notice (e.g. "with Face ID / Touch ID on iPhone"); it is never used for
 * access decisions.
 */
export async function issueAdminSession(via?: { passkeyLabel: string | null }): Promise<NextResponse> {
  const token = createSessionToken();
  if (!token) {
    return NextResponse.json({ error: 'Server auth not configured' }, { status: 500 });
  }

  // Tell the practice address about every sign-in. Never blocks signing in:
  // sendAdminPasswordEmail swallows failures. No IP or device is included.
  const key = createHash('sha256').update(token).digest('hex').slice(0, 32);
  await sendAdminPasswordEmail(signInEmail(new Date(), via ? { label: via.passkeyLabel } : undefined), `admin-sign-in/${key}`);

  const res = NextResponse.json({ ok: true }, { headers: noCache });
  res.cookies.set(ADMIN_COOKIE, token, sessionCookieOptions(SESSION_TTL_SECONDS));
  return res;
}
