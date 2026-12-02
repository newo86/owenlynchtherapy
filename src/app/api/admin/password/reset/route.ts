import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { claimResetToken, passwordChangesAllowed, passwordProblem, resetTokenOpen, savePassword, LIVE_ONLY_MESSAGE, NEEDS_2FA_MESSAGE, SIGN_OUT_FAILED_MESSAGE } from '@/lib/adminPassword';
import { isMfaEnabled } from '@/lib/adminMfa';
import { checkSecondFactor, SECOND_FACTOR_MESSAGE } from '@/lib/adminSecondFactor';
import { revokeAllAdminSessions } from '@/lib/adminAuth';
import { removeAllPasskeys } from '@/lib/adminPasskeys';
import { changedEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';

// Finishes "Forgot password?". Public (the emailed single-use token is the
// credential). Needs two-factor ON. Order: token looked up by its hash (open
// and unexpired), rules, the 6-digit code, every session ended (if that fails,
// nothing is changed), the token CLAIMED with a conditional update (only one
// request can win), then the new password written. A wrong code or a failed
// sign-out never uses the token up. Live site only.
// Errors are calm and generic. No password or token is ever logged or returned.
export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };
const GONE = 'This link has expired or was already used. You can ask for a new one.';
const gone = () => NextResponse.json({ error: GONE, gone: true }, { status: 400, headers: noCache });

export async function POST(req: NextRequest) {
  if (!passwordChangesAllowed()) return NextResponse.json({ error: LIVE_ONLY_MESSAGE }, { status: 403, headers: noCache });
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  if (!(rateLimit('admin-reset', ip, 10, 15 * 60 * 1000) && await rateLimitDurable('admin-reset', ip, 10, 15 * 60 * 1000))) {
    return NextResponse.json({ error: 'Too many attempts. Please try again later.' }, { status: 429, headers: noCache });
  }
  let body: { t?: unknown; password?: unknown; confirm?: unknown; code?: unknown };
  try { body = await req.json(); } catch { return gone(); }
  const token = typeof body.t === 'string' ? body.t : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const confirm = typeof body.confirm === 'string' ? body.confirm : '';

  if (!(await resetTokenOpen(token))) return gone();
  const problem = passwordProblem(password, confirm);
  if (problem) return NextResponse.json({ error: problem }, { status: 400, headers: noCache });

  if (!(await isMfaEnabled())) return NextResponse.json({ error: NEEDS_2FA_MESSAGE }, { status: 403, headers: noCache });
  const second = await checkSecondFactor(body.code);
  if (second !== 'ok') {
    return NextResponse.json({ error: SECOND_FACTOR_MESSAGE[second], mfaRequired: true }, { status: second === 'limited' ? 429 : 400, headers: noCache });
  }

  if (!(await revokeAllAdminSessions())) {
    return NextResponse.json({ error: SIGN_OUT_FAILED_MESSAGE }, { status: 503, headers: noCache });
  }
  if (!(await claimResetToken(token))) return gone();
  // A recovered account must not keep trusted devices. Only after the token is
  // really claimed, so a failed claim changes nothing.
  if (!(await removeAllPasskeys()).ok) {
    return NextResponse.json({ error: 'Could not remove the Face ID / Touch ID devices, so the password was not changed. Please ask for a new link and try again.' }, { status: 503, headers: noCache });
  }
  if (!(await savePassword(password))) {
    return NextResponse.json({ error: 'Could not save the new password. Please ask for a new link and try again.' }, { status: 500, headers: noCache });
  }
  const now = new Date();
  await sendAdminPasswordEmail(changedEmail(now, 'every device'), `admin-password-changed/${now.getTime()}`);
  return NextResponse.json({ ok: true }, { headers: noCache });
}
