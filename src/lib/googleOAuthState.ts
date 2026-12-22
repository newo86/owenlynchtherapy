import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { googleOAuthStateKey } from '@/lib/signingKeys';

// The `state` sent to Google when connecting the calendar. Only this server can
// make one: the callback has no admin cookie to lean on (it is SameSite=Strict
// and not sent on Google's redirect), so a matching query + cookie pair alone
// proves nothing. Format: nonce.expiryMs.signature

/** Lifetime of a state value, and of the cookie that carries it. */
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

const sign = (body: string, key: string) => createHmac('sha256', key).update(body).digest('base64url');

/** A fresh signed state, or null if no signing secret is configured. */
export function issueOAuthState(now = Date.now()): string | null {
  const key = googleOAuthStateKey();
  if (!key) return null;
  const body = `${randomBytes(24).toString('base64url')}.${now + OAUTH_STATE_TTL_SECONDS * 1000}`;
  return `${body}.${sign(body, key)}`;
}

/** True only for a state this server signed that has not expired. */
export function isValidOAuthState(state: string, now = Date.now()): boolean {
  const key = googleOAuthStateKey();
  if (!key) return false;
  const parts = state.split('.');
  if (parts.length !== 3) return false;
  const [nonce, expiry, signature] = parts;
  const given = Buffer.from(signature);
  const expected = Buffer.from(sign(`${nonce}.${expiry}`, key));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  return Number(expiry) > now;
}
