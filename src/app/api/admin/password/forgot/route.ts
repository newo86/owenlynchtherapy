import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import {
  createResetToken, hasOpenResetToken, passwordChangesAllowed,
  LIVE_ONLY_MESSAGE, RESET_SENT_MESSAGE as SAME_ANSWER,
} from '@/lib/adminPassword';
import { isMfaEnabled } from '@/lib/adminMfa';
import { resetEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';

// "Forgot password?" on the dashboard sign-in screen. Takes NO input: the link
// goes only to the fixed practice address, so a stranger can't aim it anywhere.
// Only sends with two-factor on (a reset must not turn an email inbox into the
// only key), but the answer is the same words either way. While a link is still open nothing new is made or sent, so a
// stranger can't cancel Owen's link and there is one email per 30 minutes.
// Limited or not, the answer is the same words. 3 per hour per IP and 5 per
// day overall. Optional migration admin_credentials.sql. Live site only.
export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };
const say = (message: string, status = 200) => NextResponse.json({ message, error: status >= 400 ? message : undefined }, { status, headers: noCache });

export async function POST(req: NextRequest) {
  if (!passwordChangesAllowed()) return say(LIVE_ONLY_MESSAGE, 403);

  const now = new Date();
  if (await hasOpenResetToken(now)) return say(SAME_ANSWER);

  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const HOUR = 60 * 60 * 1000;
  const allowed = rateLimit('admin-forgot-ip', ip, 3, HOUR) && await rateLimitDurable('admin-forgot-ip', ip, 3, HOUR)
    && rateLimit('admin-forgot-day', 'all', 5, 24 * HOUR) && await rateLimitDurable('admin-forgot-day', 'all', 5, 24 * HOUR);
  if (!allowed) return say(SAME_ANSWER);

  // Only works with two-factor on, but the answer must not reveal whether it
  // is: with it off we send nothing and say the same words. (The reset page
  // itself still refuses without two-factor.)
  if (!(await isMfaEnabled())) return say(SAME_ANSWER);

  const made = await createResetToken(now);
  if (!made) return say('Password reset is not set up yet.', 503);
  await sendAdminPasswordEmail(resetEmail(made.token, now), `admin-password-reset/${made.id}`);
  return say(SAME_ANSWER);
}
