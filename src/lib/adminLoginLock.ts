import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { supabaseAdmin } from '@/lib/supabase';
import { sendAdminPasswordEmail, signInPausedEmail } from '@/lib/adminPasswordEmail';
import { verifyAdminPassword } from '@/lib/adminPassword';

// Account-wide cap on WRONG dashboard passwords: 30 an hour across every IP
// (the per-IP limit alone can be dodged by rotating addresses). Only wrong
// passwords count, so Owen's own correct sign-ins never use it up. Once
// tripped, sign-in is refused until the hour ends, even with the right password
// (the one exception, with two-factor ON: the right password AND a valid code
// still get in, so a stranger can't lock Owen out of his own dashboard). One
// alert goes to the practice address per day. A persistent attacker CAN keep
// the account paused. Break-glass: delete the rate_limits rows
// `admin-login-fail:all`, `admin-login-locked:admin` and `admin-login-mfa:admin`
// in Supabase, then redeploy (clears memory). The durable counter fails
// open if its migration is missing; the in-memory one still applies.
export const LOGIN_FAIL_LIMIT = 30;
export const LOGIN_FAIL_WINDOW_MS = 60 * 60 * 1000;
const BUCKET = 'admin-login-fail';
export const LOGIN_PAUSED_MESSAGE = 'Too many wrong passwords, so sign-in is paused for an hour. If two-factor is on, your 6-digit code still lets you in.';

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
  // The lock ends when the stored window ends (not an hour after this call).
  let until = now.getTime() + LOGIN_FAIL_WINDOW_MS;
  try {
    const { data } = await supabaseAdmin.from('rate_limits').select('reset_at').eq('bucket', `${BUCKET}:all`).maybeSingle();
    const end = data?.reset_at ? new Date(data.reset_at as string).getTime() : NaN;
    if (Number.isFinite(end) && end > now.getTime()) until = Math.min(until, end);
  } catch { /* keep the one-hour fallback */ }
  memLockedUntil = until;
  const DAY = 24 * 60 * 60 * 1000;
  const first = rateLimit('admin-login-paused-alert', 'all', 1, DAY) && await rateLimitDurable('admin-login-paused-alert', 'all', 1, DAY);
  if (first) await sendAdminPasswordEmail(signInPausedEmail(now), `admin-login-paused/${now.toISOString().slice(0, 10)}`);
  return true;
}

/**
 * Password re-entry for sensitive actions (2FA setup, backup, password change):
 * ONE shared limit of 5 per 15 minutes, and a wrong password counts toward the
 * account-wide failure counter like a wrong sign-in.
 */
export async function checkReauthPassword(password: string): Promise<'ok' | 'wrong' | 'limited'> {
  const allowed = rateLimit('admin-reauth', 'admin', 5, 15 * 60 * 1000)
    && await rateLimitDurable('admin-reauth', 'admin', 5, 15 * 60 * 1000);
  if (!allowed) return 'limited';
  if (await verifyAdminPassword(password)) return 'ok';
  await recordFailedLogin();
  return 'wrong';
}

export const REAUTH_MESSAGE = {
  wrong: 'Your password is not right.',
  limited: 'Too many attempts. Please wait 15 minutes and try again.',
} as const;

/** Test hook. */
export function resetLoginLockForTests() { memLockedUntil = 0; }
