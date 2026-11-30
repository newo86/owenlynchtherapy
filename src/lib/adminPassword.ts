import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from './supabase';

// The dashboard password. While admin_credentials has no row (or the table does
// not exist yet) the password is the INTAKE_ADMIN_SECRET env var, exactly as
// before. Once a row exists it is the only password that works (break-glass:
// delete the row in Supabase to return to the env password). The hash is
// scrypt: "scrypt$N$r$p$salt$hash" (salt and hash base64). Nothing here ever
// logs a password or a hash.

const N = 2 ** 17;
const R = 8;
const P = 1;
const KEYLEN = 64;
const MAXMEM = 128 * N * R * 2; // 256 MiB for N = 2^17

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 200;

function scryptAsync(pw: string, salt: Buffer, n: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(pw, salt, keylen, { N: n, r, p, maxmem: Math.max(MAXMEM, 128 * n * r * 2) }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw, salt, N, R, P, KEYLEN);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** Constant-time check of a password against a stored hash string. False for anything malformed. */
export async function verifyHash(pw: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (![n, r, p].every(Number.isInteger) || n < 2 || n > 2 ** 18 || r < 1 || r > 32 || p < 1 || p > 4) return false;
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (salt.length < 8 || expected.length < 16) return false;
  try {
    const key = await scryptAsync(pw, salt, n, r, p, expected.length);
    return key.length === expected.length && timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

function envMatches(provided: string): boolean {
  const expected = process.env.INTAKE_ADMIN_SECRET;
  if (!expected || !provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function isMissingTable(code: string | undefined): boolean {
  return code === 'PGRST205' || code === '42P01';
}

type Stored = { kind: 'none' } | { kind: 'hash'; hash: string } | { kind: 'error' };

async function readStored(): Promise<Stored> {
  try {
    const { data, error } = await supabaseAdmin.from('admin_credentials').select('password_hash').eq('id', 1).maybeSingle();
    if (error) return isMissingTable(error.code) ? { kind: 'none' } : { kind: 'error' };
    return data?.password_hash ? { kind: 'hash', hash: data.password_hash as string } : { kind: 'none' };
  } catch {
    return { kind: 'error' };
  }
}

/** Whether a new-style password is stored (false = the env password is in use or the migration is missing). */
export async function hasStoredPassword(): Promise<boolean> {
  return (await readStored()).kind === 'hash';
}

/** Is this the current dashboard password? Fails closed if the stored password cannot be read. */
export async function verifyAdminPassword(provided: string): Promise<boolean> {
  if (!provided) return false;
  const s = await readStored();
  if (s.kind === 'error') return false;
  // The length cap is for NEW passwords; only the stored-hash path needs it (to bound the work).
  if (s.kind === 'hash') return provided.length <= MAX_PASSWORD_LENGTH && verifyHash(provided, s.hash);
  return envMatches(provided);
}

/** Plain-words problems with a new password, or null when it is fine. */
export function passwordProblem(pw: string, confirm?: string): string | null {
  if (pw.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (pw !== pw.trim()) return 'Remove any spaces at the start or end.';
  if (pw.length > MAX_PASSWORD_LENGTH) return `Use no more than ${MAX_PASSWORD_LENGTH} characters.`;
  if (confirm !== undefined && pw !== confirm) return 'The two passwords do not match.';
  return null;
}

/** Saves a new password. False if it could not be stored (for example the migration is not applied). */
export async function savePassword(pw: string): Promise<boolean> {
  const hash = await hashPassword(pw);
  const { error } = await supabaseAdmin.from('admin_credentials')
    .upsert({ id: 1, password_hash: hash, updated_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) console.error('[adminPassword] could not save password:', error.code ?? 'error');
  return !error;
}

// ── "Forgot password?" tokens ───────────────────────────────────────────────
export const RESET_SENT_MESSAGE = 'A reset link is on its way to the practice inbox. It works for 30 minutes. If nothing arrives in a few minutes, email sending may be paused.';
export const RESET_TTL_MS = 30 * 60 * 1000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A new reset token (older unused ones stop working), or null if the table is missing or the write failed. */
export async function createResetToken(now = new Date()): Promise<{ token: string; id: string } | null> {
  const token = randomBytes(32).toString('base64url');
  const { error: invErr } = await supabaseAdmin.from('admin_password_resets')
    .update({ used_at: now.toISOString() }).is('used_at', null);
  if (invErr) return null;
  const { data, error } = await supabaseAdmin.from('admin_password_resets')
    .insert({ token_hash: sha256(token), expires_at: new Date(now.getTime() + RESET_TTL_MS).toISOString() })
    .select('id').single();
  if (error || !data) return null;
  return { token, id: data.id as string };
}

/** Is there already an unexpired, unused reset link out? */
export async function hasOpenResetToken(now = new Date()): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from('admin_password_resets')
    .select('id').is('used_at', null).gt('expires_at', now.toISOString()).limit(1).maybeSingle();
  return !error && Boolean(data);
}

/** Password routes write production credentials, so they only work on the live site
 *  (or a local dev server), never on a preview deployment. */
export const LIVE_ONLY_MESSAGE = 'Password changes only work on the live site.';
export function passwordChangesAllowed(): boolean {
  return process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'development';
}
export const NEEDS_2FA_MESSAGE = 'Password reset needs two-factor sign-in turned on. Turn it on in Settings, Account, or use the break-glass steps.';
export const SIGN_OUT_FAILED_MESSAGE = 'Couldn’t sign other devices out, so nothing was changed. Please try again.';

/** Is this token known, unused and unexpired? (Does not use it up.) */
export async function resetTokenOpen(token: string, now = new Date()): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const { data, error } = await supabaseAdmin.from('admin_password_resets')
    .select('id').eq('token_hash', sha256(token)).is('used_at', null).gt('expires_at', now.toISOString()).maybeSingle();
  return !error && Boolean(data);
}

/** Uses the token up. True only for the one caller whose conditional update wins. */
export async function claimResetToken(token: string, now = new Date()): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from('admin_password_resets')
    .update({ used_at: now.toISOString() })
    .eq('token_hash', sha256(token)).is('used_at', null).gt('expires_at', now.toISOString()).select('id');
  return !error && (data?.length ?? 0) === 1;
}
