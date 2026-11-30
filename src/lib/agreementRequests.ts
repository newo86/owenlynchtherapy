// "Ask clients to sign the agreement again": the pure rules (token, expiry,
// single use, the 7-day "already asked" guard, status for the dashboard).
// Nothing here touches the database or sends anything.
//
// The private link carries a random token (32 bytes, base64url). Only its
// SHA-256 hash is stored, so a database read can never reveal a working link.

import { createHash, randomBytes } from 'node:crypto';

/** Bump when the agreement or privacy text changes; recorded with each signature. */
export const AGREEMENT_VERSION = '2026-12b';
export { LINK_VALID_DAYS, MAX_PER_CALL, SUBJECT } from '@/lib/agreementCopy';
import { LINK_VALID_DAYS } from '@/lib/agreementCopy';
/** Someone asked in the last 7 days who hasn't signed is not asked again. */
export const RESEND_GUARD_DAYS = 7;

const DAY_MS = 86_400_000;

/** 32 random bytes as base64url: 43 characters. */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export function isWellFormedToken(t: unknown): t is string {
  return typeof t === 'string' && TOKEN_RE.test(t);
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function expiryFrom(now: Date): Date {
  return new Date(now.getTime() + LINK_VALID_DAYS * DAY_MS);
}

export interface RequestRow {
  client_id?: string;
  sent_at: string | null;
  expires_at: string;
  signed_at: string | null;
  created_at?: string;
}

export type LinkState = 'open' | 'signed' | 'expired';

/** Signed beats expired: someone who signed is thanked, never told it expired. */
export function linkState(row: Pick<RequestRow, 'expires_at' | 'signed_at'>, now: Date): LinkState {
  if (row.signed_at) return 'signed';
  if (new Date(row.expires_at).getTime() <= now.getTime()) return 'expired';
  return 'open';
}

export const DAILY_CAP = 50;

/** When a request counts as asked: its send time, or (a claim not yet marked
 *  sent, possibly a send whose outcome is unknown) its creation time. */
function askedAt(r: RequestRow): number | null {
  const t = r.sent_at ?? r.created_at;
  return t ? new Date(t).getTime() : null;
}

/** True when this client was already asked in the last 7 days and hasn't signed.
 *  A claim row with no sent_at yet counts: it may well have gone out. */
export function recentlyAsked(rows: RequestRow[], now: Date): boolean {
  return rows.some(r => {
    const at = askedAt(r);
    return at !== null
      && !r.signed_at
      && new Date(r.expires_at).getTime() > now.getTime()
      && at > now.getTime() - RESEND_GUARD_DAYS * DAY_MS;
  });
}

export interface AgreementStatus {
  client_id: string;
  state: 'not_sent' | 'sending' | 'sent' | 'signed';
  /** When it was asked: the send time, or the claim's creation time if the send is unconfirmed. */
  asked_at: string | null;
  sent_at: string | null;
  signed_at: string | null;
}

/** The latest request decides: signed, sent and waiting, or "sending" (a claim
 *  with no confirmed send; the email may or may not have gone). Expired unsent
 *  claims are ignored. */
export function statusFor(clientId: string, rows: RequestRow[], now: Date = new Date()): AgreementStatus {
  const mine = rows
    .filter(r => r.sent_at !== null || r.signed_at || new Date(r.expires_at).getTime() > now.getTime())
    .filter(r => askedAt(r) !== null)
    .sort((a, b) => (askedAt(b) as number) - (askedAt(a) as number));
  const latest = mine[0];
  if (!latest) return { client_id: clientId, state: 'not_sent', asked_at: null, sent_at: null, signed_at: null };
  return {
    client_id: clientId,
    state: latest.signed_at ? 'signed' : latest.sent_at ? 'sent' : 'sending',
    asked_at: latest.sent_at ?? latest.created_at ?? null,
    sent_at: latest.sent_at,
    signed_at: latest.signed_at,
  };
}

/** A missing table (migration not applied yet): Supabase REST says PGRST205, Postgres 42P01. */
export function isMissingTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const msg = (err.message ?? '').toLowerCase();
  return err.code === 'PGRST205' || err.code === '42P01' || (msg.includes('agreement_requests') && (msg.includes('does not exist') || msg.includes('could not find')));
}

export const NEEDS_MIGRATION = 'Needs a one-off database update';
