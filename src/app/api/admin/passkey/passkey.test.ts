import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { memorySupabase } from '@/lib/testing/memorySupabase';

const h = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import('@/lib/testing/memorySupabase').memorySupabase>,
  missing: [] as string[],
  loggedIn: true, mfa: true, allow: true, limitBuckets: [] as string[],
  sent: [] as Array<{ to?: unknown; subject?: string; text?: string; html?: string }>,
  issued: [] as unknown[],
  genReg: [] as Array<Record<string, unknown>>,
  genAuth: [] as Array<Record<string, unknown>>,
  verifyReg: [] as Array<Record<string, unknown>>,
  verifyAuth: [] as Array<Record<string, unknown>>,
  regResult: { verified: true, registrationInfo: { credential: { id: 'cred-new', publicKey: new Uint8Array([1, 2, 3]), counter: 0 } } } as unknown,
  authResult: { verified: true, authenticationInfo: { newCounter: 0 } } as unknown,
  authThrows: false,
  n: 0,
}));

vi.mock('@/lib/supabase', () => ({ supabaseAdmin: { from: (n: string) => h.db.client.from(n), rpc: async () => ({ data: true, error: null }) } }));
vi.mock('@/lib/adminAuth', () => ({
  ADMIN_COOKIE: 'ol_admin_session', SESSION_TTL_SECONDS: 43200,
  requireAdmin: async () => (h.loggedIn ? null : new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 })),
  createSessionToken: () => 'session-token',
  sessionCookieOptions: () => ({ httpOnly: true }),
}));
vi.mock('@/lib/adminPassword', () => ({ verifyAdminPassword: async (p: string) => p === 'right-password' }));
vi.mock('@/lib/adminMfa', () => ({ isMfaEnabled: async () => h.mfa, verifyStored: async (c: string) => c === '123456' }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: (b: string) => { h.limitBuckets.push(b); return h.allow; } }));
vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: async () => true }));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send: async (m: { to?: unknown; subject?: string; text?: string; html?: string }) => { h.sent.push(m); return { data: { id: 'e1' }, error: null }; } } }) }));
vi.mock('@/lib/adminSession', async orig => {
  const a = await orig<typeof import('@/lib/adminSession')>();
  return { issueAdminSession: (via?: { passkeyLabel: string }) => { h.issued.push(via); return a.issueAdminSession(via); } };
});
vi.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: async (o: Record<string, unknown>) => { h.genReg.push(o); return { challenge: `reg-chal-${++h.n}`, rp: { id: o.rpID } }; },
  generateAuthenticationOptions: async (o: Record<string, unknown>) => { h.genAuth.push(o); return { challenge: `login-chal-${++h.n}`, allowCredentials: undefined }; },
  verifyRegistrationResponse: async (o: Record<string, unknown>) => { h.verifyReg.push(o); return h.regResult; },
  verifyAuthenticationResponse: async (o: Record<string, unknown>) => { h.verifyAuth.push(o); if (h.authThrows) throw new Error('bad signature'); return h.authResult; },
}));

import { POST as regOptions } from './register/options/route';
import { POST as regVerify } from './register/verify/route';
import { POST as loginOptions } from './login/options/route';
import { POST as loginVerify } from './login/verify/route';
import { GET as list } from './list/route';
import { POST as remove } from './remove/route';
import { GET as status } from './status/route';
import { resetPasskeyLockForTests, cleanLabel } from '@/lib/adminPasskeys';
import { PRACTICE } from '@/practice.config';

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const url = (p: string) => `http://localhost/api/admin/passkey/${p}`;
const post = (p: string, body?: unknown, headers: Record<string, string> = {}) => new NextRequest(url(p), { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers });
const clientData = (challenge: string) => Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge })).toString('base64url');
const authBody = (challenge: string, id = 'cred-1') => ({ response: { id, rawId: id, type: 'public-key', response: { clientDataJSON: clientData(challenge) } } });
const regBody = (challenge: string, label = 'iPhone') => ({ label, response: { id: 'cred-new', response: { clientDataJSON: clientData(challenge), transports: ['internal'] } } });
const row = (o: Record<string, unknown> = {}) => ({ id: ID1, credential_id: 'cred-1', public_key: Buffer.from([9, 9]).toString('base64url'), counter: 0, transports: ['internal'], device_label: 'Test iPhone', created_at: '2026-12-01T10:00:00Z', last_used_at: null, revoked_at: null, ...o });
const challengeRow = (o: Record<string, unknown> = {}) => ({ challenge: 'c1', purpose: 'login', expires_at: new Date(Date.now() + 60_000).toISOString(), used_at: null, ...o });

beforeEach(() => {
  h.missing = [];
  h.db = memorySupabase({ admin_passkeys: [row()], admin_passkey_challenges: [], rate_limits: [] });
  h.loggedIn = true; h.mfa = true; h.allow = true; h.limitBuckets = []; h.sent = []; h.issued = [];
  h.genReg = []; h.genAuth = []; h.verifyReg = []; h.verifyAuth = []; h.authThrows = false; h.n = 0;
  h.regResult = { verified: true, registrationInfo: { credential: { id: 'cred-new', publicKey: new Uint8Array([1, 2, 3]), counter: 0 } } };
  h.authResult = { verified: true, authenticationInfo: { newCounter: 0 } };
  process.env.INTAKE_ADMIN_SECRET = 'env-secret-for-tests';
  process.env.VERCEL_ENV = 'production';
  resetPasskeyLockForTests();
});

describe('where passkeys are valid', () => {
  it('uses the configured site URL, not the Host headers', async () => {
    await loginOptions(post('login/options', undefined, { host: 'evil.example', 'x-forwarded-host': 'evil.example' }));
    expect(h.genAuth[0].rpID).toBe(new URL(PRACTICE.siteUrl).hostname);
    h.db.tables.admin_passkey_challenges.push(challengeRow());
    await loginVerify(post('login/verify', authBody('c1'), { host: 'evil.example', origin: 'https://evil.example', 'x-forwarded-host': 'evil.example' }));
    expect(h.verifyAuth[0].expectedOrigin).toBe(new URL(PRACTICE.siteUrl).origin);
    expect(h.verifyAuth[0].expectedRPID).toBe(new URL(PRACTICE.siteUrl).hostname);
  });
  it('is unavailable on previews', async () => {
    process.env.VERCEL_ENV = 'preview';
    expect((await loginOptions(post('login/options'))).status).toBe(403);
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(403);
    expect((await regOptions(post('register/options', { password: 'right-password', code: '123456' }))).status).toBe(403);
    expect((await (await status(new NextRequest(url('status')))).json()).available).toBe(false);
  });
  it('requires user verification, discoverable credentials, no attestation, ES256/RS256 only', async () => {
    await regOptions(post('register/options', { password: 'right-password', code: '123456', label: 'iPhone' }));
    expect(h.genReg[0].authenticatorSelection).toEqual({ residentKey: 'required', userVerification: 'required' });
    expect(h.genReg[0].attestationType).toBe('none');
    expect(h.genReg[0].supportedAlgorithmIDs).toEqual([-7, -257]);
    await loginOptions(post('login/options'));
    expect(h.genAuth[0].userVerification).toBe('required');
    expect(h.genAuth[0].allowCredentials).toBeUndefined();
  });
  it('fails closed when the tables are missing', async () => {
    h.db = memorySupabase({}, ['admin_passkeys', 'admin_passkey_challenges']);
    expect((await (await status(new NextRequest(url('status')))).json()).available).toBe(false);
    expect((await regOptions(post('register/options', { password: 'right-password', code: '123456' }))).status).toBe(403);
    expect((await loginOptions(post('login/options'))).status).toBe(503);
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(401);
    expect(await (await list(new NextRequest(url('list')))).json()).toEqual({ devices: [], available: false });
  });
});

describe('admin session and re-auth', () => {
  it('register, list and remove need an admin session', async () => {
    h.loggedIn = false;
    expect((await regOptions(post('register/options', {}))).status).toBe(401);
    expect((await regVerify(post('register/verify', regBody('x')))).status).toBe(401);
    expect((await list(new NextRequest(url('list')))).status).toBe(401);
    expect((await remove(post('remove', { id: ID1 }))).status).toBe(401);
    expect(h.db.tables.admin_passkeys[0].revoked_at).toBeNull();
  });
  it('register options needs the password and, with 2FA on, a valid code', async () => {
    expect((await regOptions(post('register/options', { code: '123456' }))).status).toBe(400);
    expect((await regOptions(post('register/options', { password: 'wrong', code: '123456' }))).status).toBe(400);
    const noCode = await regOptions(post('register/options', { password: 'right-password' }));
    expect(noCode.status).toBe(400);
    expect((await noCode.json()).mfaRequired).toBe(true);
    expect((await regOptions(post('register/options', { password: 'right-password', code: '000000' }))).status).toBe(400);
    expect(h.genReg).toHaveLength(0);
    expect(h.db.tables.admin_passkey_challenges).toHaveLength(0);
    h.mfa = false;
    expect((await regOptions(post('register/options', { password: 'right-password' }))).status).toBe(200);
  });
  it('uses the same re-auth rate limits as password change', async () => {
    h.allow = false;
    const res = await regOptions(post('register/options', { password: 'right-password', code: '123456' }));
    expect(res.status).toBe(429);
    expect(h.limitBuckets).toContain('admin-reauth');
  });
  it('register verify cannot succeed without a challenge from options', async () => {
    const res = await regVerify(post('register/verify', regBody('never-issued')));
    expect(res.status).toBe(400);
    expect(h.verifyReg).toHaveLength(0);
  });
  it('adds a device after a full flow, stores only the public key, and emails the practice', async () => {
    const o = await regOptions(post('register/options', { password: 'right-password', code: '123456', label: 'MacBook' }));
    const { options } = await o.json();
    expect(h.db.tables.admin_passkey_challenges[0]).toMatchObject({ purpose: 'register' });
    const res = await regVerify(post('register/verify', regBody(options.challenge, 'MacBook')));
    expect(res.status).toBe(200);
    expect(h.verifyReg[0]).toMatchObject({ requireUserVerification: true, supportedAlgorithmIDs: [-7, -257], expectedOrigin: new URL(PRACTICE.siteUrl).origin });
    const saved = h.db.tables.admin_passkeys.find(r => r.credential_id === 'cred-new')!;
    expect(saved).toMatchObject({ device_label: 'MacBook', counter: 0, public_key: Buffer.from([1, 2, 3]).toString('base64url') });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].to).toBe(PRACTICE.email);
    expect(h.sent[0].text).toContain('A new device was added for signing in: MacBook');
    expect(h.sent[0].text).toContain('remove it in Settings > Account and change your password');
    // the same challenge can't add a second device
    expect((await regVerify(post('register/verify', regBody(options.challenge, 'MacBook')))).status).toBe(400);
  });
  it('excludes already-registered credentials', async () => {
    await regOptions(post('register/options', { password: 'right-password', code: '123456' }));
    expect(h.genReg[0].excludeCredentials).toEqual([{ id: 'cred-1', transports: ['internal'] }]);
  });
  it('a login challenge cannot be used to register', async () => {
    h.db.tables.admin_passkey_challenges.push(challengeRow({ challenge: 'login-one' }));
    expect((await regVerify(post('register/verify', regBody('login-one')))).status).toBe(400);
    expect(h.verifyReg).toHaveLength(0);
  });
  it('a failed library check adds nothing', async () => {
    h.regResult = { verified: false };
    const { options } = await (await regOptions(post('register/options', { password: 'right-password', code: '123456' }))).json();
    expect((await regVerify(post('register/verify', regBody(options.challenge)))).status).toBe(400);
    expect(h.db.tables.admin_passkeys).toHaveLength(1);
    expect(h.sent).toHaveLength(0);
  });
});

describe('labels and the cap', () => {
  it('trims, limits to 40 characters, rejects markup, and defaults from the browser', () => {
    expect(cleanLabel('  My phone  ', null)).toEqual({ label: 'My phone' });
    expect(cleanLabel('x'.repeat(41), null)).toHaveProperty('error');
    expect(cleanLabel('x'.repeat(40), null)).toEqual({ label: 'x'.repeat(40) });
    expect(cleanLabel('<b>hi</b>', null)).toHaveProperty('error');
    expect(cleanLabel('a\nb', null)).toHaveProperty('error');
    expect(cleanLabel('', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)')).toEqual({ label: 'iPhone' });
    expect(cleanLabel(undefined, 'Mozilla/5.0 (Macintosh; Intel Mac OS X)')).toEqual({ label: 'Mac' });
  });
  it('the route refuses a bad label before checking anything else', async () => {
    const res = await regOptions(post('register/options', { password: 'right-password', code: '123456', label: 'y'.repeat(41) }));
    expect(res.status).toBe(400);
    expect(h.limitBuckets).not.toContain('admin-reauth');
  });
  it('allows at most 10 active devices (removed ones do not count)', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => row({ id: `0000000${i}-0000-4000-8000-000000000000`, credential_id: `c${i}` }));
    h.db = memorySupabase({ admin_passkeys: rows, admin_passkey_challenges: [], rate_limits: [] });
    const res = await regOptions(post('register/options', { password: 'right-password', code: '123456' }));
    expect(res.status).toBe(409);
    expect(h.genReg).toHaveLength(0);
    h.db.tables.admin_passkeys[0].revoked_at = '2026-12-01T00:00:00Z';
    expect((await regOptions(post('register/options', { password: 'right-password', code: '123456' }))).status).toBe(200);
  });
});

describe('sign in', () => {
  it('issues the session through the shared helper, naming the device in the notice', async () => {
    const { options } = await (await loginOptions(post('login/options'))).json();
    expect(h.db.tables.admin_passkey_challenges[0]).toMatchObject({ purpose: 'login' });
    const res = await loginVerify(post('login/verify', authBody(options.challenge)));
    expect(res.status).toBe(200);
    expect(h.issued).toEqual([{ passkeyLabel: 'Test iPhone' }]);
    expect(res.headers.get('set-cookie')).toContain('ol_admin_session=session-token');
    expect(h.sent[0].subject).toBe('New sign-in to your dashboard');
    expect(h.sent[0].text).toContain('with Face ID / Touch ID on Test iPhone');
    expect(h.verifyAuth[0]).toMatchObject({ requireUserVerification: true, expectedChallenge: options.challenge });
    expect(h.db.tables.admin_passkeys[0].last_used_at).toBeTruthy();
  });
  it('a challenge works once', async () => {
    h.db.tables.admin_passkey_challenges.push(challengeRow());
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(200);
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(401);
    expect(h.issued).toHaveLength(1);
  });
  it('an expired challenge is refused', async () => {
    h.db.tables.admin_passkey_challenges.push(challengeRow({ expires_at: new Date(Date.now() - 1000).toISOString() }));
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(401);
    expect(h.verifyAuth).toHaveLength(0);
  });
  it('a register challenge cannot be used to sign in', async () => {
    h.db.tables.admin_passkey_challenges.push(challengeRow({ purpose: 'register' }));
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(401);
    expect(h.verifyAuth).toHaveLength(0);
    expect(h.issued).toHaveLength(0);
  });
  it('unknown, removed and badly signed credentials all get the identical reply', async () => {
    const replies: string[] = [];
    h.db.tables.admin_passkey_challenges.push(challengeRow({ challenge: 'a' }), challengeRow({ challenge: 'b' }), challengeRow({ challenge: 'c' }));
    h.db.tables.admin_passkeys.push(row({ id: ID2, credential_id: 'cred-removed', revoked_at: '2026-12-01T00:00:00Z' }));
    const r1 = await loginVerify(post('login/verify', authBody('a', 'nobody')));
    const r2 = await loginVerify(post('login/verify', authBody('b', 'cred-removed')));
    h.authThrows = true;
    const r3 = await loginVerify(post('login/verify', authBody('c')));
    for (const r of [r1, r2, r3]) { expect(r.status).toBe(401); replies.push(JSON.stringify(await r.json())); }
    expect(new Set(replies).size).toBe(1);
    expect(h.verifyAuth).toHaveLength(1); // the removed one never reached the signature check
    expect(h.issued).toHaveLength(0);
  });
  it('accepts a counter of 0 staying 0 (Apple passkeys) and a rising counter', async () => {
    h.db.tables.admin_passkey_challenges.push(challengeRow({ challenge: 'a' }), challengeRow({ challenge: 'b' }));
    expect((await loginVerify(post('login/verify', authBody('a')))).status).toBe(200);
    h.db.tables.admin_passkeys[0].counter = 5;
    h.authResult = { verified: true, authenticationInfo: { newCounter: 6 } };
    expect((await loginVerify(post('login/verify', authBody('b')))).status).toBe(200);
    expect(h.db.tables.admin_passkeys[0].counter).toBe(6);
  });
  it('rejects a counter that goes backwards or repeats once nonzero', async () => {
    h.db.tables.admin_passkeys[0].counter = 10;
    h.db.tables.admin_passkey_challenges.push(challengeRow({ challenge: 'a' }), challengeRow({ challenge: 'b' }));
    h.authResult = { verified: true, authenticationInfo: { newCounter: 4 } };
    expect((await loginVerify(post('login/verify', authBody('a')))).status).toBe(401);
    h.authResult = { verified: true, authenticationInfo: { newCounter: 10 } };
    expect((await loginVerify(post('login/verify', authBody('b')))).status).toBe(401);
    expect(h.db.tables.admin_passkeys[0].counter).toBe(10);
    expect(h.issued).toHaveLength(0);
  });
  it('works while the wrong-password lock is tripped', async () => {
    h.db.tables.rate_limits.push({ bucket: 'admin-login-fail:all', count: 99, reset_at: new Date(Date.now() + 3600_000).toISOString() });
    h.db.tables.admin_passkey_challenges.push(challengeRow());
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(200);
  });
  it('is rate limited per IP and by account-wide failures', async () => {
    h.allow = false;
    expect((await loginOptions(post('login/options'))).status).toBe(429);
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(429);
    expect(h.limitBuckets).toEqual(expect.arrayContaining(['passkey-login-options', 'passkey-login-verify']));
    h.allow = true;
    h.db.tables.rate_limits.push({ bucket: 'passkey-login-fail:all', count: 11, reset_at: new Date(Date.now() + 600_000).toISOString() });
    h.db.tables.admin_passkey_challenges.push(challengeRow());
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(429);
    expect(h.issued).toHaveLength(0);
  });
  it('counts failures but not successes toward the account-wide cap', async () => {
    h.db.tables.admin_passkey_challenges.push(challengeRow({ challenge: 'a' }), challengeRow({ challenge: 'b' }));
    await loginVerify(post('login/verify', authBody('a')));
    expect(h.limitBuckets).not.toContain('passkey-login-fail');
    h.authThrows = true;
    await loginVerify(post('login/verify', authBody('b')));
    expect(h.limitBuckets).toContain('passkey-login-fail');
  });
  it('never puts keys or challenges in logs', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    h.authThrows = true;
    h.db.tables.admin_passkey_challenges.push(challengeRow());
    await loginVerify(post('login/verify', authBody('c1')));
    expect(JSON.stringify([spy.mock.calls, log.mock.calls])).not.toMatch(/c1|public_key/);
    spy.mockRestore(); log.mockRestore();
  });
});

describe('list and remove', () => {
  it('lists names and dates only, never keys', async () => {
    h.db.tables.admin_passkeys.push(row({ id: ID2, credential_id: 'gone', revoked_at: '2026-12-01T00:00:00Z' }));
    const json = await (await list(new NextRequest(url('list')))).json();
    expect(json.devices).toEqual([{ id: ID1, label: 'Test iPhone', created_at: '2026-12-01T10:00:00Z', last_used_at: null }]);
    expect(JSON.stringify(json)).not.toMatch(/public_key|credential_id|cred-1/);
  });
  it('removes once, emails the practice, and the device can no longer sign in', async () => {
    expect((await remove(post('remove', { id: ID1 }))).status).toBe(200);
    expect(h.db.tables.admin_passkeys[0].revoked_at).toBeTruthy();
    expect(h.sent[0].text).toContain('A sign-in device was removed: Test iPhone');
    expect((await remove(post('remove', { id: ID1 }))).status).toBe(404);
    expect(h.sent).toHaveLength(1);
    h.db.tables.admin_passkey_challenges.push(challengeRow());
    expect((await loginVerify(post('login/verify', authBody('c1')))).status).toBe(401);
  });
  it('rejects a malformed id', async () => {
    expect((await remove(post('remove', { id: "x' or 1=1" }))).status).toBe(400);
  });
  it('escapes a device name in the email HTML', async () => {
    h.db.tables.admin_passkeys[0].device_label = 'A & B';
    await remove(post('remove', { id: ID1 }));
    expect(h.sent[0].html).toContain('A &amp; B');
  });
});
