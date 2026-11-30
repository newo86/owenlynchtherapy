import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_COOKIE, createSessionToken, requireAdmin, revokeAllAdminSessions, sessionCookieOptions, SESSION_TTL_SECONDS } from '@/lib/adminAuth';
import { setEnabled, verifyStored } from '@/lib/adminMfa';
import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';

const noCache = { 'Cache-Control': 'no-store, no-cache' };

/** Confirm setup: verify a code against the pending secret, then enable MFA. */
export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  // Six-digit codes can be guessed by brute force, so cap attempts. Keyed to
  // the single admin account, not the IP: someone holding a stolen session can
  // rotate IPs, but not accounts (docs/SECURITY.md #5).
  const allowed = rateLimit('admin-mfa', 'admin', 5, 15 * 60 * 1000)
    && await rateLimitDurable('admin-mfa', 'admin', 5, 15 * 60 * 1000);
  if (!allowed) {
    return NextResponse.json({ error: 'Too many attempts. Please wait 15 minutes and try again.' }, { status: 429, headers: noCache });
  }

  let body: { code?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const code = (body.code ?? '').trim();
  if (!(await verifyStored(code))) {
    return NextResponse.json({ error: 'That code didn’t match. Check your authenticator and try again.' }, { status: 400, headers: noCache });
  }

  // End every session FIRST: if that can't be done, turn nothing on (same as
  // password/change), so we never claim a protection we didn't apply.
  if (!(await revokeAllAdminSessions())) {
    return NextResponse.json({ error: 'Could not sign your other devices out, so two-factor was not turned on. Please try again.' }, { status: 503, headers: noCache });
  }
  // A session minted in the same millisecond as the revocation would be refused.
  await new Promise(r => setTimeout(r, 5));
  const fresh = createSessionToken();
  const setCookie = (res: NextResponse) => { if (fresh) res.cookies.set(ADMIN_COOKIE, fresh, sessionCookieOptions(SESSION_TTL_SECONDS)); return res; };
  if (!(await setEnabled(true))) {
    // Sessions are already ended; keep this browser signed in so Owen can retry.
    return setCookie(NextResponse.json({ error: 'Could not turn on two-factor. Your other devices were signed out; please try again.' }, { status: 500, headers: noCache }));
  }
  return setCookie(NextResponse.json({ ok: true, enabled: true, otherDevicesSignedOut: true }, { headers: noCache }));
}
