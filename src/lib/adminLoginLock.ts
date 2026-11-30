import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { supabaseAdmin } from '@/lib/supabase';
import { sendAdminPasswordEmail, signInPausedEmail } from '@/lib/adminPasswordEmail';

// Account-wide cap on WRONG dashboard passwords: 30 an hour across every IP
// (the per-IP limit alone can be dodged by rotating addresses). Only wrong
// passwords count, so Owen's own correct sign-ins never use it up. Once
// tripped, sign-in is refused for the hour, even with the right password, and
// one alert goes to the practice address per day. The durable counter fails
// open if its migration is missing; the in-memory one still applies.
export const LOGIN_FAIL_LIMIT = 30;
export const LOGIN_FAIL_WINDOW_MS = 60 * 60 * 1000;
const BUCKET = 'admin-login-fail';
export const LOGIN_PAUSED_MESSAGE = 'Sign-in is paused for an hour after too many wrong passwords. Please try again later.';

let memLockedUntil = 0;

/** Is sign-in currently refused? Reads the counter without adding to it. */
export async function loginLocked(now = Date.now()): Promise<boolean> {
  if (now < memLockedUntil) return true;
  try {
    const { data, error } = await supabaseAdmin.from('rate_limits').select('count, reset_at').eq('bucket', `${BUCKET}:all`).maybeSingle();
    if (error || !data) return false;
    return Number(data.count) > LOGIN_FAIL_LIMIT && new Date(data.reset_at as string).getTime() > now;
  } catch {
    return false;
  }
}

/** Count one wrong password. Returns true if this tripped the cap (and sends the daily alert). */
export async function recordFailedLogin(now = new Date()): Promise<boolean> {
  const ok = rateLimit(BUCKET, 'all', LOGIN_FAIL_LIMIT, LOGIN_FAIL_WINDOW_MS)
    && await rateLimitDurable(BUCKET, 'all', LOGIN_FAIL_LIMIT, LOGIN_FAIL_WINDOW_MS);
  if (ok) return false;
  memLockedUntil = now.getTime() + LOGIN_FAIL_WINDOW_MS;
  const DAY = 24 * 60 * 60 * 1000;
  const first = rateLimit('admin-login-paused-alert', 'all', 1, DAY) && await rateLimitDurable('admin-login-paused-alert', 'all', 1, DAY);
  if (first) await sendAdminPasswordEmail(signInPausedEmail(now), `admin-login-paused/${now.toISOString().slice(0, 10)}`);
  return true;
}

/** Test hook. */
export function resetLoginLockForTests() { memLockedUntil = 0; }
