import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { createResetToken, RESET_SENT_MESSAGE as SAME_ANSWER } from '@/lib/adminPassword';
import { resetEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';

// "Forgot password?" on the dashboard sign-in screen. Takes NO input: the link
// goes only to the fixed practice address, so a stranger can't aim it anywhere.
// It always answers the same words (limited or not), so it reveals nothing.
// 3 per hour per IP and 5 per day overall. Optional migration admin_credentials.sql.
export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const HOUR = 60 * 60 * 1000;
  const allowed = rateLimit('admin-forgot-ip', ip, 3, HOUR) && await rateLimitDurable('admin-forgot-ip', ip, 3, HOUR)
    && rateLimit('admin-forgot-day', 'all', 5, 24 * HOUR) && await rateLimitDurable('admin-forgot-day', 'all', 5, 24 * HOUR);
  if (!allowed) return NextResponse.json({ message: SAME_ANSWER }, { headers: noCache });

  const now = new Date();
  const made = await createResetToken(now);
  if (!made) {
    // Migration not applied (or a database fault): nothing was made or sent.
    return NextResponse.json({ message: 'Password reset is not set up yet.' }, { status: 503, headers: noCache });
  }
  await sendAdminPasswordEmail(resetEmail(made.token, now), `admin-password-reset/${made.id}`);
  return NextResponse.json({ message: SAME_ANSWER }, { headers: noCache });
}
