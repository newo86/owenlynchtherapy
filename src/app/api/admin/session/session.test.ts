import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { memorySupabase } from '@/lib/testing/memorySupabase';

const h = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import('@/lib/testing/memorySupabase').memorySupabase>,
  loggedIn: true, revokeOk: true, revoked: 0, mfa: false,
  sent: [] as Array<{ to?: unknown; subject?: string; text?: string; html?: string }>,
  keys: [] as string[], sendFails: false, emailsOn: true,
}));
vi.mock('@/lib/supabase', () => ({ supabaseAdmin: { from: (n: string) => h.db.client.from(n) } }));
vi.mock('@/lib/adminAuth', () => ({
  ADMIN_COOKIE: 'ol_admin_session', SESSION_TTL_SECONDS: 43200,
  requireAdmin: async () => (h.loggedIn ? null : new Response(null, { status: 401 })),
  adminSecretValid: async (p: string) => p === 'right-password',
  createSessionToken: () => 'session-token-1',
  revokeAllAdminSessions: async () => { h.revoked++; return h.revokeOk; },
  sessionCookieOptions: () => ({}),
}));
vi.mock('@/lib/adminMfa', () => ({ isMfaEnabled: async () => h.mfa, verifyStored: async (c: string) => c === '123456' }));
vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: async () => true }));
vi.mock('@/lib/resend', () => ({
  getResend: () => ({
    emails: {
      send: async (m: { to?: unknown; subject?: string; text?: string; html?: string }, o?: { idempotencyKey?: string }) => {
        if (h.sendFails) throw new Error('resend down');
        h.sent.push(m); h.keys.push(o?.idempotencyKey ?? ''); return { data: { id: 'e1' }, error: null };
      },
    },
  }),
}));

import { PRACTICE } from '@/practice.config';

let n = 0;
const req = (method: string, body?: unknown) => new NextRequest('http://localhost/api/admin/session', {
  method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'x-forwarded-for': `203.0.113.${++n % 250}` },
});

async function routes() {
  vi.resetModules(); // fresh in-memory rate limits and lock
  return import('./route');
}

beforeEach(() => {
  h.db = memorySupabase({ rate_limits: [] });
  h.loggedIn = true; h.revokeOk = true; h.revoked = 0; h.mfa = false; h.sent = []; h.keys = []; h.sendFails = false;
  n = 0;
});

describe('sign-in alert', () => {
  it('emails only the practice address on a successful sign-in: time and next steps, no IP or device, idempotency key per session', async () => {
    const { POST } = await routes();
    const res = await POST(req('POST', { secret: 'right-password' }));
    expect(res.status).toBe(200);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].to).toBe(PRACTICE.email);
    expect(h.sent[0].subject).toBe('New sign-in to your dashboard');
    expect(h.sent[0].text).toMatch(/\d\d:\d\d on \d+ \w+/);
    expect(h.sent[0].text).toContain("If this wasn't you: Settings, Account, Sign out on all devices, then change your password.");
    expect(h.sent[0].text).not.toMatch(/203\.0\.113|Mozilla|iPhone/);
    expect(h.keys[0]).toMatch(/^admin-sign-in\/[0-9a-f]{32}$/);
    expect(h.keys[0]).not.toContain('session-token-1');
  });

  it('a failed email never blocks sign-in', async () => {
    h.sendFails = true;
    const { POST } = await routes();
    const res = await POST(req('POST', { secret: 'right-password' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('ol_admin_session=session-token-1');
  });

  it('a wrong password sends no email', async () => {
    const { POST } = await routes();
    expect((await POST(req('POST', { secret: 'nope' }))).status).toBe(401);
    expect(h.sent).toHaveLength(0);
  });
});

describe('account-wide wrong-password cap', () => {
  it('only wrong passwords count: many correct sign-ins never trip it', async () => {
    const { POST } = await routes();
    for (let i = 0; i < 40; i++) expect((await POST(req('POST', { secret: 'right-password' }))).status).toBe(200);
    expect((await POST(req('POST', { secret: 'wrong' }))).status).toBe(401);
  });

  it('after 30 wrong passwords (from any IPs) sign-in is refused, even with the right password, and one alert goes out per day', async () => {
    const { POST } = await routes();
    for (let i = 0; i < 30; i++) expect((await POST(req('POST', { secret: 'wrong-' + i }))).status).toBe(401);
    const tripped = await POST(req('POST', { secret: 'wrong-31' }));
    expect(tripped.status).toBe(429);
    expect((await tripped.json()).error).toMatch(/paused for an hour/);
    const right = await POST(req('POST', { secret: 'right-password' }));
    expect(right.status).toBe(429);
    expect(right.headers.get('set-cookie')).toBeNull();
    await POST(req('POST', { secret: 'wrong-32' }));
    const alerts = h.sent.filter(m => m.subject === 'Dashboard sign-in paused for an hour');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].to).toBe(PRACTICE.email);
    expect(h.sent.some(m => m.subject === 'New sign-in to your dashboard')).toBe(false);
  });

  it('locked with 2FA off: nothing gets in, even the right password', async () => {
    h.mfa = false;
    const { POST } = await routes();
    for (let i = 0; i < 31; i++) await POST(req('POST', { secret: 'wrong-' + i }));
    const r = await POST(req('POST', { secret: 'right-password', code: '123456' }));
    expect(r.status).toBe(429);
    // identical to the 2FA-on paused reply: always mfaRequired
    expect((await r.json())).toEqual({ error: expect.stringMatching(/paused/), mfaRequired: true });
  });

  it('junk during a lock uses its own limit and leaves the code limit alone', async () => {
    h.mfa = true;
    const { POST } = await routes();
    for (let i = 0; i < 31; i++) await POST(req('POST', { secret: 'wrong-' + i, code: '000000' }));
    for (let i = 0; i < 8; i++) await POST(req('POST', { secret: 'x', code: '000000' }));
    const { rateLimit } = await import('@/lib/rateLimit');
    // the real in-memory limiter: admin-login-mfa was never touched during the lock
    expect(rateLimit('admin-login-mfa', 'admin', 1, 1000)).toBe(true);
    expect(rateLimit('admin-login-locked', 'admin', 5, 1000)).toBe(false);
  });

  it('password-only guessing during a lock never uses up the locked-path attempts', async () => {
    h.mfa = true;
    const { POST } = await routes();
    for (let i = 0; i < 31; i++) await POST(req('POST', { secret: 'wrong-' + i }));
    for (let i = 0; i < 20; i++) expect((await POST(req('POST', { secret: 'guess-' + i }))).status).toBe(429);
    const ok = await POST(req('POST', { secret: 'right-password', code: '123456' }));
    expect(ok.status).toBe(200);
  });

  it('locked with 2FA on: the right password AND a valid code still sign in; every other mix gets the same paused answer', async () => {
    h.mfa = true;
    const { POST } = await routes();
    for (let i = 0; i < 31; i++) await POST(req('POST', { secret: 'wrong-' + i, code: '000000' }));
    const answers = [];
    for (const body of [
      { secret: 'right-password' },
      { secret: 'right-password', code: '000000' },
      { secret: 'wrong', code: '123456' },
      { secret: 'wrong', code: '000000' },
    ]) {
      const r = await POST(req('POST', body));
      expect(r.status).toBe(429);
      answers.push(JSON.stringify(await r.json()));
    }
    expect(new Set(answers).size).toBe(1);
    const ok = await POST(req('POST', { secret: 'right-password', code: '123456' }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toContain('ol_admin_session=session-token-1');
  });

  it('the in-memory lock ends when the stored window ends, not an hour after tripping', async () => {
    const resetAt = Date.now() + 10 * 60_000;
    h.db = memorySupabase({ rate_limits: [{ id: 'x', bucket: 'admin-login-fail:all', count: 1, reset_at: new Date(resetAt).toISOString() }] });
    await routes();
    const lock = await import('@/lib/adminLoginLock');
    for (let i = 0; i < 30; i++) expect(await lock.recordFailedLogin()).toBe(false);
    expect(await lock.recordFailedLogin()).toBe(true);
    expect(await lock.loginLocked(Date.now() + 5 * 60_000)).toBe(true);
    expect(await lock.loginLocked(resetAt + 1000)).toBe(false);
  });

  it('wrong passwords at the re-entry points share one limit and count toward the account-wide cap', async () => {
    process.env.INTAKE_ADMIN_SECRET = 'right-password';
    const { POST } = await routes();
    const lock = await import('@/lib/adminLoginLock');
    for (let i = 0; i < 5; i++) expect(await lock.checkReauthPassword('wrong')).toBe('wrong');
    expect(await lock.checkReauthPassword('wrong')).toBe('limited'); // shared 5 per 15 minutes
    expect(await lock.checkReauthPassword('right-password')).toBe('limited');
    for (let i = 0; i < 25; i++) expect((await POST(req('POST', { secret: 'wrong-' + i }))).status).toBe(401);
    expect((await POST(req('POST', { secret: 'wrong-x' }))).status).toBe(429); // 5 + 25 = 30, the 31st trips
  });

  it('honours a lock recorded in the durable counter (another server instance)', async () => {
    h.db = memorySupabase({ rate_limits: [{ id: 'x', bucket: 'admin-login-fail:all', count: 31, reset_at: new Date(Date.now() + 30 * 60_000).toISOString() }] });
    const { POST } = await routes();
    expect((await POST(req('POST', { secret: 'right-password' }))).status).toBe(429);
    h.db = memorySupabase({ rate_limits: [{ id: 'x', bucket: 'admin-login-fail:all', count: 31, reset_at: new Date(Date.now() - 60_000).toISOString() }] });
    expect((await POST(req('POST', { secret: 'right-password' }))).status).toBe(200);
  });
});

describe('sign out on all devices', () => {
  it('returns an error (and keeps the cookie) when revocation fails', async () => {
    h.revokeOk = false;
    const { DELETE } = await routes();
    const res = await DELETE(req('DELETE'));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/Could not sign out on all devices/);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('succeeds, revokes and clears the cookie', async () => {
    const { DELETE } = await routes();
    const res = await DELETE(req('DELETE'));
    expect(res.status).toBe(200);
    expect(h.revoked).toBe(1);
    expect(res.headers.get('set-cookie')).toContain('ol_admin_session=;');
  });

  it('removes every Face ID / Touch ID device only when asked', async () => {
    h.db = memorySupabase({ rate_limits: [], admin_passkeys: [{ id: 'p1', revoked_at: null }] });
    const { DELETE } = await routes();
    await DELETE(req('DELETE'));
    expect(h.db.tables.admin_passkeys[0].revoked_at).toBeNull();
    await DELETE(req('DELETE', { removePasskeys: true }));
    expect(h.db.tables.admin_passkeys[0].revoked_at).toBeTruthy();
  });

  it('ends sessions first, then removes devices and emails the practice once', async () => {
    h.db = memorySupabase({ rate_limits: [], admin_passkeys: [{ id: 'p1', revoked_at: null }, { id: 'p2', revoked_at: null }] });
    const { DELETE } = await routes();
    expect((await DELETE(req('DELETE', { removePasskeys: true }))).status).toBe(200);
    expect(h.revoked).toBe(1);
    const mail = h.sent.filter(m => m.subject === 'All sign-in devices were removed');
    expect(mail).toHaveLength(1);
    expect(h.keys.some(k => k.startsWith('admin-passkeys-removed/'))).toBe(true);
    await DELETE(req('DELETE', { removePasskeys: true })); // nothing left to remove: no second email
    expect(h.sent.filter(m => m.subject === 'All sign-in devices were removed')).toHaveLength(1);
  });
  it('if device removal fails after sessions ended, it says exactly that', async () => {
    h.db = memorySupabase({ rate_limits: [] }, [], ['admin_passkeys']);
    const { DELETE } = await routes();
    const res = await DELETE(req('DELETE', { removePasskeys: true }));
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toMatch(/signed out everywhere, but the Face ID/);
    expect(json.error).not.toMatch(/Nothing was changed/);
    expect(h.revoked).toBe(1);
  });

  it('a signed-out caller cannot sign anyone out', async () => {
    h.loggedIn = false;
    const { DELETE } = await routes();
    await DELETE(req('DELETE'));
    expect(h.revoked).toBe(0);
  });
});
