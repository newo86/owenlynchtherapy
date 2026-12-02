import { NextRequest, NextResponse } from 'next/server';
import { createHash, randomBytes } from 'node:crypto';
import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { supabaseAdmin } from '@/lib/supabase';
import { SITE_URL } from '@/practice.config';
import { passkeyPausedEmail, passkeysAllRemovedEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';

// Passkey sign-in (Face ID / Touch ID) for the dashboard. A passkey is
// "something you have" (the device's key) plus "something you are" (the
// biometric, enforced with userVerification: 'required'), so it replaces the
// password + authenticator code on a trusted device. Everything else still
// needs both. Tables: supabase/migrations/admin_passkeys.sql (optional: if
// they are missing every function here fails closed).

/** Only ES256 (-7) and RS256 (-257), which every Apple device supports. */
export const PASSKEY_ALGORITHMS = [-7, -257];
export const MAX_ACTIVE_PASSKEYS = 10;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const LABEL_MAX = 40;
export const ALLOWED_TRANSPORTS = ['internal', 'hybrid', 'usb', 'nfc', 'ble', 'smart-card'];
export const cleanTransports = (t: unknown): string[] | null =>
  Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string' && ALLOWED_TRANSPORTS.includes(x)).slice(0, 6) : null;

export const PASSKEY_UNAVAILABLE_MESSAGE = 'Passkeys are not available here. Use your password instead.';
export const PASSKEY_FAILED_MESSAGE = 'Face ID / Touch ID sign-in did not work. Use your password instead.';
export const PASSKEY_TOO_MANY_MESSAGE = 'Too many attempts. Please try again later, or use your password.';

export const noCache = { 'Cache-Control': 'no-store, no-cache' };

/**
 * Where a passkey is valid. Both values come from configuration, NEVER from
 * the request (a Host / X-Forwarded-Host header is attacker-influenced).
 *  - Live site (Vercel production): the configured site URL, e.g.
 *    https://owenlynchtherapy.com, rpID = its host name.
 *  - `next dev`: http://localhost:3000, rpID localhost.
 *  - Anything else (preview deployments, tests without VERCEL_ENV): null, so
 *    passkeys are unavailable and the password form is shown.
 */
export function passkeyRp(): { rpID: string; origin: string } | null {
  // `next dev` port: PORT if set, else 3000 (docs/OPERATIONS.md).
  if (process.env.NODE_ENV === 'development') return { rpID: 'localhost', origin: `http://localhost:${/^\d{2,5}$/.test(process.env.PORT ?? '') ? process.env.PORT : '3000'}` };
  if (process.env.VERCEL_ENV !== 'production') return null;
  try {
    const u = new URL(SITE_URL);
    if (u.protocol !== 'https:') return null;
    return { rpID: u.hostname, origin: u.origin };
  } catch {
    return null;
  }
}

export function callerIp(req: NextRequest): string {
  return req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
}

/** Per-IP limit: in-memory plus durable (the durable one fails open before its migration). */
export async function ipAllowed(bucket: string, req: NextRequest, limit: number): Promise<boolean> {
  const ip = callerIp(req);
  return rateLimit(bucket, ip, limit, 15 * 60 * 1000) && await rateLimitDurable(bucket, ip, limit, 15 * 60 * 1000);
}

/** Are the passkey tables there? (Fails closed on any error.) */
export async function passkeyTablesReady(): Promise<boolean> {
  try {
    const a = await supabaseAdmin.from('admin_passkeys').select('id').limit(1);
    if (a.error) return false;
    const b = await supabaseAdmin.from('admin_passkey_challenges').select('id').limit(1);
    return !b.error;
  } catch {
    return false;
  }
}

// ── Challenges: single use, 5 minutes, bound to a purpose ───────────────────

export type ChallengePurpose = 'register' | 'login';

export async function storeChallenge(challenge: string, purpose: ChallengePurpose, bindingHash?: string, now = new Date()): Promise<boolean> {
  try {
    // Opportunistic purge of rows long past their use.
    await supabaseAdmin.from('admin_passkey_challenges').delete().lt('expires_at', new Date(now.getTime() - 60 * 60 * 1000).toISOString());
    const { error } = await supabaseAdmin.from('admin_passkey_challenges').insert({
      challenge,
      purpose,
      binding_hash: bindingHash ?? null,
      expires_at: new Date(now.getTime() + CHALLENGE_TTL_MS).toISOString(),
    });
    return !error;
  } catch {
    return false;
  }
}

/**
 * Use a challenge up, atomically: one conditional update (not used, not
 * expired, right purpose) that returns the row. Anything else, including a
 * second use or the wrong purpose, returns false.
 */
export async function consumeChallenge(challenge: string, purpose: ChallengePurpose, bindingHash?: string, now = new Date()): Promise<boolean> {
  if (!challenge || challenge.length > 200) return false;
  if (purpose === 'register' && !bindingHash) return false; // register challenges are always browser-bound
  try {
    const iso = now.toISOString();
    let q = supabaseAdmin
      .from('admin_passkey_challenges')
      .update({ used_at: iso })
      .eq('challenge', challenge)
      .eq('purpose', purpose)
      .is('used_at', null)
      .gt('expires_at', iso);
    // A register challenge is also tied to the browser that asked for it.
    if (bindingHash) q = q.eq('binding_hash', bindingHash);
    const { data, error } = await q.select('id').maybeSingle();
    return !error && Boolean(data);
  } catch {
    return false;
  }
}

/** The challenge the browser signed, read from clientDataJSON (base64url JSON). */
export function challengeFromResponse(response: unknown): string | null {
  try {
    const cd = (response as { response?: { clientDataJSON?: unknown } })?.response?.clientDataJSON;
    if (typeof cd !== 'string' || cd.length > 4000) return null;
    const parsed = JSON.parse(Buffer.from(cd, 'base64url').toString('utf8')) as { challenge?: unknown };
    return typeof parsed.challenge === 'string' ? parsed.challenge : null;
  } catch {
    return null;
  }
}

// ── Register challenge bound to the browser (a nonce cookie) ────────────────
// register/options sets a short-lived httpOnly cookie holding a random nonce
// and stores only its SHA-256 on the challenge row; register/verify must send
// the same cookie. So a challenge made in one browser can't be completed from
// another, even by someone holding the session cookie elsewhere.
export const BINDING_COOKIE = 'ol_pk_reg';
const bindingOptions = (maxAge: number) => ({
  httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const,
  path: '/api/admin/passkey/register', maxAge,
});
export const hashNonce = (nonce: string) => createHash('sha256').update(nonce).digest('hex');
export function setBindingCookie(res: NextResponse): string {
  const nonce = randomBytes(32).toString('base64url');
  res.cookies.set(BINDING_COOKIE, nonce, bindingOptions(CHALLENGE_TTL_MS / 1000));
  return hashNonce(nonce);
}
export function clearBindingCookie(res: NextResponse): NextResponse {
  res.cookies.set(BINDING_COOKIE, '', bindingOptions(0));
  return res;
}

// ── Removing devices ────────────────────────────────────────────────────────
/**
 * Remove every passkey (password reset / change, sign out everywhere) and, if
 * any were active, tell the practice address. `ok` is false only on a real
 * failure; tables not set up counts as "nothing to remove".
 */
export async function removeAllPasskeys(now = new Date()): Promise<{ ok: boolean; removed: number }> {
  try {
    const { data, error } = await supabaseAdmin.from('admin_passkeys').update({ revoked_at: now.toISOString() }).is('revoked_at', null).select('id');
    if (error) return { ok: error.code === 'PGRST205' || error.code === '42P01', removed: 0 };
    const removed = (data ?? []).length;
    if (removed > 0) await sendAdminPasswordEmail(passkeysAllRemovedEmail(now, removed), `admin-passkeys-removed/${now.getTime()}`);
    return { ok: true, removed };
  } catch {
    return { ok: false, removed: 0 };
  }
}

/** Once per window: tell the practice address a Face ID / Touch ID cap has paused that sign-in method. */
export async function announcePasskeyPaused(now = Date.now()): Promise<void> {
  const first = rateLimit('passkey-paused-alert', 'all', 1, FAIL_WINDOW_MS) && await rateLimitDurable('passkey-paused-alert', 'all', 1, FAIL_WINDOW_MS);
  if (first) await sendAdminPasswordEmail(passkeyPausedEmail(new Date(now)), `admin-passkey-paused/${Math.floor(now / FAIL_WINDOW_MS)}`);
}

// ── Device labels ───────────────────────────────────────────────────────────

/** 1–40 characters of plain text. Returns the cleaned label or an error message. */
export function cleanLabel(raw: unknown, userAgent: string | null): { label: string } | { error: string } {
  const typed = typeof raw === 'string' ? raw.trim() : '';
  if (!typed) return { label: defaultLabel(userAgent) };
  if (typed.length > LABEL_MAX) return { error: `Use ${LABEL_MAX} characters or fewer for the device name.` };
  if (/[\u0000-\u001f\u007f<>]/.test(typed)) return { error: 'The device name can only be plain text.' };
  return { label: typed };
}

export function defaultLabel(userAgent: string | null): string {
  const ua = userAgent ?? '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Android/i.test(ua)) return 'Android phone';
  if (/Windows/i.test(ua)) return 'Windows PC';
  return 'This device';
}

// ── Account-wide cap on FAILED passkey sign-ins ─────────────────────────────
// 10 failures in 15 minutes across every IP. Only failures count, so Owen's own
// good sign-ins never use it up. Mirrors adminLoginLock: in-memory flag plus a
// durable counter in rate_limits (bucket `passkey-login-fail:all`). The
// password form is never affected. Break-glass: delete that rate_limits row.
const FAIL_BUCKET = 'passkey-login-fail';
const FAIL_LIMIT = 10;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
let memBlockedUntil = 0;

export async function passkeyLoginBlocked(now = Date.now()): Promise<boolean> {
  if (now < memBlockedUntil) return true;
  try {
    const { data, error } = await supabaseAdmin.from('rate_limits').select('count, reset_at').eq('bucket', `${FAIL_BUCKET}:all`).maybeSingle();
    if (error || !data) return false;
    return Number(data.count) > FAIL_LIMIT && new Date(data.reset_at as string).getTime() > now;
  } catch {
    return false;
  }
}

/** Count one failed signature check. When this trips the cap, the practice address is told once per window. */
export async function recordPasskeyFailure(now = Date.now()): Promise<boolean> {
  const ok = rateLimit(FAIL_BUCKET, 'all', FAIL_LIMIT, FAIL_WINDOW_MS)
    && await rateLimitDurable(FAIL_BUCKET, 'all', FAIL_LIMIT, FAIL_WINDOW_MS);
  if (ok) return false;
  memBlockedUntil = now + FAIL_WINDOW_MS;
  await announcePasskeyPaused(now);
  return true;
}

/** Test hook. */
export function resetPasskeyLockForTests() { memBlockedUntil = 0; }

