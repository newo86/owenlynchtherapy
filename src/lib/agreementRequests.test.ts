import { describe, it, expect } from 'vitest';
import {
  generateToken, hashToken, isWellFormedToken, linkState, recentlyAsked, statusFor, expiryFrom,
  isMissingTable, LINK_VALID_DAYS,
} from './agreementRequests';
import { buildAgreementEmail } from './agreementEmail';

const now = new Date('2026-12-02T10:00:00Z');
const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe('token and hash', () => {
  it('is 32 random bytes as base64url (43 characters), different each time', () => {
    const a = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isWellFormedToken(a)).toBe(true);
    expect(generateToken()).not.toBe(a);
  });
  it('rejects anything that is not a 43-character base64url string', () => {
    for (const bad of ['', 'abc', 'x'.repeat(42), 'x'.repeat(44), `${'x'.repeat(42)}!`, null, undefined, 5]) {
      expect(isWellFormedToken(bad)).toBe(false);
    }
  });
  it('hashes to SHA-256 hex, never the token itself', () => {
    const t = generateToken();
    const h = hashToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(t);
    expect(hashToken(t)).toBe(h);
    expect(hashToken(generateToken())).not.toBe(h);
    expect(hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('expiry and single use', () => {
  it('a link lasts 30 days', () => {
    expect(LINK_VALID_DAYS).toBe(30);
    expect(expiryFrom(now).getTime() - now.getTime()).toBe(30 * day);
  });
  it('is open until it expires, then expired', () => {
    expect(linkState({ expires_at: iso(now.getTime() + day), signed_at: null }, now)).toBe('open');
    expect(linkState({ expires_at: iso(now.getTime()), signed_at: null }, now)).toBe('expired');
    expect(linkState({ expires_at: iso(now.getTime() - day), signed_at: null }, now)).toBe('expired');
  });
  it('once signed it is signed, even after expiry', () => {
    expect(linkState({ expires_at: iso(now.getTime() - day), signed_at: iso(now.getTime() - 2 * day) }, now)).toBe('signed');
  });
});

describe('the 7-day guard', () => {
  const row = (over: Partial<{ sent_at: string | null; expires_at: string; signed_at: string | null }>) => ({
    sent_at: iso(now.getTime() - 2 * day), expires_at: iso(now.getTime() + 28 * day), signed_at: null, ...over,
  });
  it('skips someone asked 2 days ago who has not signed', () => {
    expect(recentlyAsked([row({})], now)).toBe(true);
  });
  it('allows asking again after 8 days, after signing, or when it never went out', () => {
    expect(recentlyAsked([row({ sent_at: iso(now.getTime() - 8 * day) })], now)).toBe(false);
    expect(recentlyAsked([row({ signed_at: iso(now.getTime() - day) })], now)).toBe(false);
    expect(recentlyAsked([row({ sent_at: null })], now)).toBe(false);
    expect(recentlyAsked([], now)).toBe(false);
  });
});

describe('status for the dashboard', () => {
  it('not sent without a sent request', () => {
    expect(statusFor('c1', []).state).toBe('not_sent');
    expect(statusFor('c1', [{ sent_at: null, expires_at: iso(now.getTime()), signed_at: null }]).state).toBe('not_sent');
  });
  it('the latest sent request decides', () => {
    const older = { sent_at: iso(now.getTime() - 40 * day), expires_at: iso(now.getTime() - 10 * day), signed_at: iso(now.getTime() - 39 * day) };
    const newer = { sent_at: iso(now.getTime() - 2 * day), expires_at: iso(now.getTime() + 28 * day), signed_at: null };
    expect(statusFor('c1', [older, newer])).toMatchObject({ state: 'sent', signed_at: null });
    expect(statusFor('c1', [older])).toMatchObject({ state: 'signed' });
  });
});

describe('claims not yet marked sent', () => {
  it('count as asked by their creation time, and show as sending', () => {
    const claim = { sent_at: null, created_at: iso(now.getTime() - 2 * day), expires_at: iso(now.getTime() + 28 * day), signed_at: null };
    expect(recentlyAsked([claim], now)).toBe(true);
    expect(recentlyAsked([{ ...claim, created_at: iso(now.getTime() - 8 * day) }], now)).toBe(false);
    expect(statusFor('c1', [claim], now).state).toBe('sending');
    expect(statusFor('c1', [{ ...claim, expires_at: iso(now.getTime() - day) }], now).state).toBe('not_sent');
  });
});

describe('missing table', () => {
  it('is recognised by code or message', () => {
    expect(isMissingTable({ code: 'PGRST205' })).toBe(true);
    expect(isMissingTable({ code: '42P01' })).toBe(true);
    expect(isMissingTable({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(isMissingTable(null)).toBe(false);
  });
});

describe('the email', () => {
  it('has the agreed subject, escapes values, and has no em dashes', () => {
    const mail = buildAgreementEmail({ firstName: 'Aoife<script>', url: 'https://example.com/agreement/abc"onmouseover="x' });
    expect(mail.subject).toBe('Please read my updated therapeutic agreement and privacy policy');
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('Aoife&lt;script&gt;');
    expect(mail.html).not.toContain('"onmouseover="x');
    expect(mail.html).toContain('Read and agree');
    expect(mail.html).toContain("I&#39;ve updated my therapeutic agreement and privacy policy");
    expect(mail.html).toContain('30 days');
    expect(mail.html + mail.text).not.toContain('—');
    expect(mail.text).toContain('Hi Aoife<script>,');
  });
});
