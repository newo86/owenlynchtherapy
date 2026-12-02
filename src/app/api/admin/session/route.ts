import { NextRequest, NextResponse } from 'next/server';
import {
  ADMIN_COOKIE,
  adminSecretValid,
  createSessionToken,
  requireAdmin,
  revokeAllAdminSessions,
  sessionCookieOptions,
  SESSION_TTL_SECONDS,
} from '@/lib/adminAuth';
import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { isMfaEnabled, verifyStored } from '@/lib/adminMfa';
import { loginLocked, recordFailedLogin, LOGIN_PAUSED_MESSAGE } from '@/lib/adminLoginLock';
import { sendAdminPasswordEmail, signInEmail } from '@/lib/adminPasswordEmail';
import { createHash } from 'node:crypto';

const noCache = { 'Cache-Control': 'no-store, no-cache' };

async function signedIn(): Promise<NextResponse> {
  const token = createSessionToken();
  if (!token) {
    return NextResponse.json({ error: 'Server auth not configured' }, { status: 500 });
  }

  // Tell the practice address about every sign-in. Never blocks signing in:
  // sendAdminPasswordEmail swallows failures. No IP or device is included.
  const key = createHash('sha256').update(token).digest('hex').slice(0, 32);
  await sendAdminPasswordEmail(signInEmail(new Date()), `admin-sign-in/${key}`);

  const res = NextResponse.json({ ok: true }, { headers: noCache });
  res.cookies.set(ADMIN_COOKIE, token, sessionCookieOptions(SESSION_TTL_SECONDS));
  return res;
}

/**
 * Admin session endpoint.
 *  POST   — log in: validate the typed secret and set the httpOnly session cookie.
 *  GET    — report whether the current request carries a valid session (used by
 *           the login gate to decide whether to show the sign-in screen).
 *  DELETE — log out: clear the cookie.
 *
 * The admin secret is validated here once; thereafter the browser holds only an
 * httpOnly, Secure, SameSite=Strict cookie that JavaScript cannot read.
 */
export async function POST(req: NextRequest) {
  // Throttle login attempts to slow brute-forcing of the admin secret.
  // In-memory guard is always on; the durable (Postgres) guard adds
  // cross-instance protection once its migration is applied (fail-open before).
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const allowed = rateLimit('admin-login', ip, 10, 15 * 60 * 1000)
    && await rateLimitDurable('admin-login', ip, 10, 15 * 60 * 1000);
  if (!allowed) {
    return NextResponse.json({ error: 'Too many attempts. Please try again later.' }, { status: 429, headers: noCache });
  }

  let body: { secret?: string; code?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  // Account-wide cap on wrong passwords (any IP). While it is tripped sign-in
  // is refused with ONE reply whatever was typed and whether or not two-factor
  // is on (`mfaRequired: true` always, so nothing reveals the password, the
  // code or the account's 2FA state). The one way through, with two-factor ON:
  // the right password AND a valid code (so a stranger can't lock Owen out by
  // typing junk). With 2FA off the lock is hard and the code is ignored. Both
  // checks always run, then are combined, so timing doesn't say which was
  // right. Junk during a lock uses its own limit (`admin-login-locked`), not
  // the code limit. NOTE a persistent attacker CAN keep the account paused:
  // the remedy is break-glass (docs/OPERATIONS.md): delete the rate_limits rows
  // admin-login-fail:all, admin-login-locked:admin and admin-login-mfa:admin,
  // then redeploy.
  if (await loginLocked()) {
    const paused = NextResponse.json({ error: LOGIN_PAUSED_MESSAGE, mfaRequired: true }, { status: 429, headers: noCache });
    const mfaOn = await isMfaEnabled();
    const code = (body.code ?? '').trim();
    // No code (or 2FA off) can never sign in during a pause, so answer at once:
    // plain password guessing must not use up Owen's attempts below.
    if (!mfaOn || !code) return paused;
    const allowed2 = rateLimit('admin-login-locked', 'admin', 5, 15 * 60 * 1000)
      && await rateLimitDurable('admin-login-locked', 'admin', 5, 15 * 60 * 1000);
    if (!allowed2) return paused;
    const codeOk = await verifyStored(code);
    const pwOk = await adminSecretValid(body.secret ?? '');
    if (codeOk && pwOk) return signedIn();
    return paused;
  }

  if (!(await adminSecretValid(body.secret ?? ''))) {
    if (await recordFailedLogin()) {
      return NextResponse.json({ error: LOGIN_PAUSED_MESSAGE }, { status: 429, headers: noCache });
    }
    return NextResponse.json({ error: 'Invalid secret' }, { status: 401, headers: noCache });
  }

  // Second factor: if a TOTP secret is configured, require a valid 6-digit code.
  // mfaRequired tells the client to prompt for the code after the password step.
  if (await isMfaEnabled()) {
    const code = (body.code ?? '').trim();
    if (!code) {
      return NextResponse.json({ error: 'Verification code required', mfaRequired: true }, { status: 401, headers: noCache });
    }
    // The password was right, so this caller is past the first factor. The
    // IP limit above doesn't stop someone rotating addresses to guess the
    // six-digit code, so cap code attempts on the single admin account
    // (same rule as /mfa/disable, docs/SECURITY.md #5).
    const mfaAllowed = rateLimit('admin-login-mfa', 'admin', 5, 15 * 60 * 1000)
      && await rateLimitDurable('admin-login-mfa', 'admin', 5, 15 * 60 * 1000);
    if (!mfaAllowed) {
      return NextResponse.json({ error: 'Too many codes tried. Please wait 15 minutes and try again.', mfaRequired: true }, { status: 429, headers: noCache });
    }
    if (!(await verifyStored(code))) {
      return NextResponse.json({ error: 'Invalid verification code', mfaRequired: true }, { status: 401, headers: noCache });
    }
  }

  return signedIn();
}

export async function GET(req: NextRequest) {
  const denied = await requireAdmin(req);
  return NextResponse.json({ authed: denied === null }, { headers: noCache });
}

export async function DELETE(req: NextRequest) {
  // Sign out everywhere: void every session issued up to now, so a copied
  // cookie stops working too. Only a signed-in request may do this —
  // otherwise anyone could repeatedly sign the practitioner out. If the
  // revocation can't be recorded we say so (and keep the cookie, so the
  // button can be tried again) rather than claim a sign-out that didn't happen.
  if ((await requireAdmin(req)) === null) {
    if (!(await revokeAllAdminSessions())) {
      return NextResponse.json({ error: 'Could not sign out on all devices. Nothing was changed; try again.' }, { status: 503, headers: noCache });
    }
  }
  const res = NextResponse.json({ ok: true }, { headers: noCache });
  res.cookies.set(ADMIN_COOKIE, '', sessionCookieOptions(0));
  return res;
}
