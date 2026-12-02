import { NextRequest, NextResponse } from 'next/server';
import { checkReauthPassword, REAUTH_MESSAGE } from '@/lib/adminLoginLock';
import { ADMIN_COOKIE, createSessionToken, requireAdmin, revokeAllAdminSessions, sessionCookieOptions, SESSION_TTL_SECONDS } from '@/lib/adminAuth';
import { passwordChangesAllowed, passwordProblem, savePassword, LIVE_ONLY_MESSAGE, SIGN_OUT_FAILED_MESSAGE } from '@/lib/adminPassword';
import { checkSecondFactor, SECOND_FACTOR_MESSAGE } from '@/lib/adminSecondFactor';
import { removeAllPasskeys } from '@/lib/adminPasskeys';
import { changedEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';

// Settings > Account > Change password. Needs a signed-in session AND the
// current password (and the 6-digit code when two-factor is on). Ends every
// session, then gives THIS browser a fresh one so Owen stays signed in here;
// every other device has to sign in again. A notice goes to the practice
// address. No password is ever logged or returned.
export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };

export async function POST(req: NextRequest) {
  if (!passwordChangesAllowed()) return NextResponse.json({ error: LIVE_ONLY_MESSAGE }, { status: 403, headers: noCache });
  const denied = await requireAdmin(req);
  if (denied) return denied;
  let body: { current?: unknown; password?: unknown; confirm?: unknown; code?: unknown; removePasskeys?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: noCache }); }
  const current = typeof body.current === 'string' ? body.current : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const confirm = typeof body.confirm === 'string' ? body.confirm : '';

  const check = await checkReauthPassword(current);
  if (check === 'limited') return NextResponse.json({ error: REAUTH_MESSAGE.limited }, { status: 429, headers: noCache });
  if (check !== 'ok') {
    return NextResponse.json({ error: 'Your current password is not right.' }, { status: 400, headers: noCache });
  }
  const problem = passwordProblem(password, confirm);
  if (problem) return NextResponse.json({ error: problem }, { status: 400, headers: noCache });
  if (password === current) {
    return NextResponse.json({ error: 'Choose a password you are not using now.' }, { status: 400, headers: noCache });
  }
  const second = await checkSecondFactor(body.code);
  if (second !== 'ok') {
    return NextResponse.json({ error: SECOND_FACTOR_MESSAGE[second], mfaRequired: true }, { status: second === 'limited' ? 429 : 400, headers: noCache });
  }

  // End every session first: if that can't be done, change nothing.
  if (!(await revokeAllAdminSessions())) {
    return NextResponse.json({ error: SIGN_OUT_FAILED_MESSAGE }, { status: 503, headers: noCache });
  }
  // A session minted in the same millisecond as the revocation would be refused.
  await new Promise(r => setTimeout(r, 5));
  const fresh = createSessionToken();
  // Optional (the checkbox): also remove every Face ID / Touch ID device. After
  // the sessions are ended, so "nothing was changed" is never untrue.
  if (body.removePasskeys === true && !(await removeAllPasskeys()).ok) {
    const res = NextResponse.json({ error: 'Your other devices were signed out, but the Face ID / Touch ID devices could not be removed, and your password was not changed. Remove them under Sign-in devices, then try again.' }, { status: 503, headers: noCache });
    if (fresh) res.cookies.set(ADMIN_COOKIE, fresh, sessionCookieOptions(SESSION_TTL_SECONDS));
    return res;
  }
  if (!(await savePassword(password))) {
    const res = NextResponse.json({ error: body.removePasskeys === true ? 'Password changes are not set up yet. Your Face ID / Touch ID devices were removed.' : 'Password changes are not set up yet.' }, { status: 503, headers: noCache });
    if (fresh) res.cookies.set(ADMIN_COOKIE, fresh, sessionCookieOptions(SESSION_TTL_SECONDS)); // stay signed in here
    return res;
  }
  const now = new Date();
  await sendAdminPasswordEmail(changedEmail(now, 'your other devices'), `admin-password-changed/${now.getTime()}`);
  const res = NextResponse.json({ ok: true }, { headers: noCache });
  if (fresh) res.cookies.set(ADMIN_COOKIE, fresh, sessionCookieOptions(SESSION_TTL_SECONDS));
  return res;
}
