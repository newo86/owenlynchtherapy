import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { claimResetToken, passwordProblem, resetTokenOpen, savePassword, verifyAdminPassword } from '@/lib/adminPassword';
import { checkSecondFactor, SECOND_FACTOR_MESSAGE } from '@/lib/adminSecondFactor';
import { revokeAllAdminSessions } from '@/lib/adminAuth';
import { changedEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';

// Finishes "Forgot password?". Public (the emailed single-use token is the
// credential). Order: token looked up by its hash (open and unexpired), the
// 6-digit code checked when two-factor is on, the token then CLAIMED with a
// conditional update (only one request can win), and only then the new password
// written and every session ended. A wrong code never uses the token up.
// Errors are calm and generic. No password or token is ever logged or returned.
export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };
const GONE = 'This link has expired or was already used. You can ask for a new one.';

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  if (!(rateLimit('admin-reset', ip, 10, 15 * 60 * 1000) && await rateLimitDurable('admin-reset', ip, 10, 15 * 60 * 1000))) {
    return NextResponse.json({ error: 'Too many attempts. Please try again later.' }, { status: 429, headers: noCache });
  }
  let body: { t?: unknown; password?: unknown; confirm?: unknown; code?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: GONE }, { status: 400, headers: noCache }); }
  const token = typeof body.t === 'string' ? body.t : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const confirm = typeof body.confirm === 'string' ? body.confirm : '';

  if (!(await resetTokenOpen(token))) return NextResponse.json({ error: GONE }, { status: 400, headers: noCache });
  const problem = passwordProblem(password, confirm);
  if (problem) return NextResponse.json({ error: problem }, { status: 400, headers: noCache });

  const second = await checkSecondFactor(body.code);
  if (second !== 'ok') {
    return NextResponse.json({ error: SECOND_FACTOR_MESSAGE[second], mfaRequired: true }, { status: second === 'limited' ? 429 : 400, headers: noCache });
  }
  if (await verifyAdminPassword(password)) {
    return NextResponse.json({ error: 'Choose a password you are not using now.' }, { status: 400, headers: noCache });
  }

  if (!(await claimResetToken(token))) return NextResponse.json({ error: GONE }, { status: 400, headers: noCache });
  if (!(await savePassword(password))) {
    return NextResponse.json({ error: 'Could not save the new password. Please ask for a new link and try again.' }, { status: 500, headers: noCache });
  }
  await revokeAllAdminSessions();
  const now = new Date();
  await sendAdminPasswordEmail(changedEmail(now, 'every device'), `admin-password-changed/${now.getTime()}`);
  return NextResponse.json({ ok: true }, { headers: noCache });
}
