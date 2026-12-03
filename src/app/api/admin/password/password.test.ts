import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { memorySupabase } from '@/lib/testing/memorySupabase';

const h = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import('@/lib/testing/memorySupabase').memorySupabase>,
  mfa: false, code: '123456', loggedIn: true,
  revoked: 0, revokeOk: true, sent: [] as Array<{ to?: unknown; subject?: string; text?: string }>, allow: true, limitCalls: [] as string[],
}));
vi.mock('@/lib/supabase', () => ({ supabaseAdmin: { from: (n: string) => h.db.client.from(n) } }));
vi.mock('@/lib/adminAuth', () => ({
  ADMIN_COOKIE: 'ol_admin_session', SESSION_TTL_SECONDS: 43200,
  requireAdmin: async () => (h.loggedIn ? null : new Response(null, { status: 401 })),
  revokeAllAdminSessions: async () => { h.revoked++; return h.revokeOk; },
  createSessionToken: () => 'fresh-token',
  sessionCookieOptions: () => ({}),
}));
vi.mock('@/lib/adminMfa', () => ({ isMfaEnabled: async () => h.mfa, verifyStored: async (c: string) => c === h.code }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: (b: string) => { h.limitCalls.push(b); return h.allow; } }));
vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: async () => true }));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send: async (m: { to?: unknown; subject?: string; text?: string }) => { h.sent.push(m); return { data: { id: 'e1' }, error: null }; } } }) }));

import { POST as forgot } from './forgot/route';
import { POST as reset } from './reset/route';
import { POST as change } from './change/route';
import { createResetToken, savePassword } from '@/lib/adminPassword';
import { tokenFromHash } from '@/components/admin/resetToken';
import { PRACTICE } from '@/practice.config';

const post = (path: string, body?: unknown) => new NextRequest(`http://localhost/api/admin/password/${path}`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
const NEW_PW = 'a long new password';

beforeEach(() => {
  h.db = memorySupabase({ admin_credentials: [], admin_password_resets: [], admin_passkeys: [{ id: 'p1', revoked_at: null }, { id: 'p2', revoked_at: null }] });
  h.mfa = true; h.loggedIn = true; h.revoked = 0; h.revokeOk = true; h.sent = []; h.allow = true; h.limitCalls = [];
  process.env.INTAKE_ADMIN_SECRET = 'env-secret-for-tests';
  process.env.VERCEL_ENV = 'production';
});

describe('forgot', () => {
  it('emails a 30-minute link only to the practice address, with no token in the response', async () => {
    const res = await forgot(post('forgot', { email: 'someone@example.com' }));
    const json = await res.json();
    expect(json.message).toMatch(/30 minutes/);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].to).toBe(PRACTICE.email);
    expect(h.sent[0].subject).toBe('Reset your dashboard password');
    expect(h.sent[0].text).toContain('/admin/reset#t=');
    expect(h.sent[0].text).not.toContain('?t=');
    const token = tokenFromHash(/#t=[^\s&]+/.exec(h.sent[0].text!)![0]);
    expect(JSON.stringify(json)).not.toContain(token);
    expect(JSON.stringify(h.db.tables.admin_password_resets)).not.toContain(token);
  });
  it('rate limited: same answer, nothing sent; limits are per IP and overall', async () => {
    h.allow = false;
    const res = await forgot(post('forgot'));
    expect(res.status).toBe(200);
    expect((await res.json()).message).toMatch(/reset link is on its way/);
    expect(h.sent).toHaveLength(0);
    expect(h.limitCalls).toContain('admin-forgot-ip');
  });
  it('says so when the migration is not applied', async () => {
    h.db = memorySupabase({}, ['admin_password_resets']);
    const res = await forgot(post('forgot'));
    expect(res.status).toBe(503);
    expect(h.sent).toHaveLength(0);
  });
});

describe('passkeys on recovery', () => {
  const active = () => h.db.tables.admin_passkeys.filter(p => !p.revoked_at).length;
  it('a password reset removes every Face ID / Touch ID device', async () => {
    const t = (await createResetToken())!;
    expect((await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '123456' }))).status).toBe(200);
    expect(active()).toBe(0);
  });
  it('a reset whose token is already used removes nothing', async () => {
    const t = (await createResetToken())!;
    await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '123456' }));
    h.db.tables.admin_passkeys.push({ id: 'p3', revoked_at: null });
    const again = await reset(post('reset', { t: t.token, password: 'another long password', confirm: 'another long password', code: '123456' }));
    expect(again.status).toBe(400);
    expect(active()).toBe(1);
  });
  it('a bulk removal emails the practice', async () => {
    const t = (await createResetToken())!;
    await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '123456' }));
    const mail = h.sent.filter(m => m.subject === 'All sign-in devices were removed');
    expect(mail).toHaveLength(1);
    expect(mail[0].to).toBe(PRACTICE.email);
    expect(mail[0].text).toContain('All Face ID / Touch ID sign-in devices were removed');
  });
  it('change: sessions end first; if device removal then fails the password is NOT changed and the message says so', async () => {
    h.db = memorySupabase({ admin_credentials: [], admin_password_resets: [] }, [], ['admin_passkeys']);
    const res = await change(post('change', { current: 'env-secret-for-tests', password: NEW_PW, confirm: NEW_PW, code: '123456', removePasskeys: true }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/other devices were signed out, but .* not changed/);
    expect(h.revoked).toBe(1);
    expect(res.headers.get('set-cookie')).toContain('ol_admin_session=fresh-token');
    expect(h.db.tables.admin_credentials ?? []).toHaveLength(0);
  });
  it('reset: a failed device removal after the claim says to ask for a new link', async () => {
    h.db = memorySupabase({ admin_credentials: [], admin_password_resets: [] }, [], ['admin_passkeys']);
    const t = (await createResetToken())!;
    const res = await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '123456' }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/new link/);
    expect(h.db.tables.admin_credentials).toHaveLength(0);
  });
  it('a wrong code during reset removes nothing', async () => {
    const t = (await createResetToken())!;
    await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '000000' }));
    expect(active()).toBe(2);
  });
  it('a password change keeps devices unless asked, and removes them all when asked', async () => {
    const body = { current: 'env-secret-for-tests', password: NEW_PW, confirm: NEW_PW, code: '123456' };
    expect((await change(post('change', body))).status).toBe(200);
    expect(active()).toBe(2);
    expect((await change(post('change', { ...body, current: NEW_PW, password: 'another long password', confirm: 'another long password', removePasskeys: true }))).status).toBe(200);
    expect(active()).toBe(0);
  });
});

describe('reset', () => {
  it('sets the password, uses the token up, revokes every session, emails a notice without the password', async () => {
    const t = (await createResetToken())!;
    const res = await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '123456' }));
    expect(res.status).toBe(200);
    expect(h.revoked).toBe(1);
    const changed = h.sent.find(m => m.subject === 'Your dashboard password was changed')!;
    expect(changed.text).not.toContain(NEW_PW);
    expect(JSON.stringify(h.db.tables.admin_credentials)).not.toContain(NEW_PW);
    // single use
    const again = await reset(post('reset', { t: t.token, password: 'another long password', confirm: 'another long password', code: '123456' }));
    expect(again.status).toBe(400);
    expect((await again.json()).error).toMatch(/expired or was already used/);
    expect(h.revoked).toBe(1);
  });
  it('rejects short, mismatched, unknown-token and an unchanged password', async () => {
    const t = (await createResetToken())!;
    expect((await reset(post('reset', { t: t.token, password: 'short', confirm: 'short' }))).status).toBe(400);
    expect((await reset(post('reset', { t: t.token, password: NEW_PW, confirm: 'nope nope nope nope' }))).status).toBe(400);
    expect((await reset(post('reset', { t: 'made-up', password: NEW_PW, confirm: NEW_PW }))).status).toBe(400);
    expect(h.revoked).toBe(0);
    expect(h.db.tables.admin_credentials).toHaveLength(0);
  });
  it('two-factor on: the code is required, a wrong one does not use the token up, the right one works', async () => {
    h.mfa = true;
    const t = (await createResetToken())!;
    const none = await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW }));
    expect(none.status).toBe(400);
    expect((await none.json()).mfaRequired).toBe(true);
    expect((await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '000000' }))).status).toBe(400);
    expect(h.revoked).toBe(0);
    expect((await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '123456' }))).status).toBe(200);
    expect(h.revoked).toBe(1);
  });
  it('the code attempts share the sign-in limit', async () => {
    h.mfa = true;
    const t = (await createResetToken())!;
    await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '000000' }));
    expect(h.limitCalls).toContain('admin-login-mfa');
  });
});

describe('forgot and reset need two-factor, live site, one link at a time', () => {
  it('forgot gives the same words with 2FA on or off, and with 2FA off sends nothing', async () => {
    h.mfa = true;
    const on = await (await forgot(post('forgot'))).json();
    expect(h.sent).toHaveLength(1);
    h.sent = [];
    h.db = memorySupabase({ admin_credentials: [], admin_password_resets: [], admin_passkeys: [{ id: 'p1', revoked_at: null }, { id: 'p2', revoked_at: null }] });
    h.mfa = false;
    const off = await forgot(post('forgot'));
    expect(off.status).toBe(200);
    expect((await off.json()).message).toBe(on.message);
    h.allow = false;
    expect((await (await forgot(post('forgot'))).json()).message).toBe(on.message);
    expect(h.sent).toHaveLength(0);
    expect(h.db.tables.admin_password_resets).toHaveLength(0);
  });
  it('reset with 2FA off is refused and the token is not used up', async () => {
    const t = (await createResetToken())!;
    h.mfa = false;
    const res = await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW }));
    expect(res.status).toBe(403);
    h.mfa = true;
    expect((await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '123456' }))).status).toBe(200);
  });
  it('an open link: a second request issues, voids and sends nothing', async () => {
    await forgot(post('forgot'));
    const first = JSON.stringify(h.db.tables.admin_password_resets);
    const again = await (await forgot(post('forgot'))).json();
    expect(again.message).toMatch(/30 minutes/);
    expect(h.sent).toHaveLength(1);
    expect(JSON.stringify(h.db.tables.admin_password_resets)).toBe(first);
  });
  it('previews cannot write credentials: all three routes answer 403', async () => {
    process.env.VERCEL_ENV = 'preview';
    expect((await forgot(post('forgot'))).status).toBe(403);
    expect((await reset(post('reset', { t: 'x', password: NEW_PW, confirm: NEW_PW }))).status).toBe(403);
    expect((await change(post('change', { current: 'env-secret-for-tests', password: NEW_PW, confirm: NEW_PW, code: '123456' }))).status).toBe(403);
    expect(h.db.tables.admin_credentials).toHaveLength(0);
  });
  it('reset: if signing out fails nothing changes and the token still works', async () => {
    const t = (await createResetToken())!;
    h.revokeOk = false;
    const res = await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '123456' }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/nothing was changed/);
    expect(h.db.tables.admin_credentials).toHaveLength(0);
    h.revokeOk = true;
    expect((await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW, code: '123456' }))).status).toBe(200);
  });
  it('reset accepts a new password equal to the current one', async () => {
    const t = (await createResetToken())!;
    const res = await reset(post('reset', { t: t.token, password: 'env-secret-for-tests', confirm: 'env-secret-for-tests', code: '123456' }));
    expect(res.status).toBe(200);
  });
  it('change: if signing out fails nothing changes', async () => {
    h.revokeOk = false;
    h.mfa = false;
    const res = await change(post('change', { current: 'env-secret-for-tests', password: NEW_PW, confirm: NEW_PW }));
    expect(res.status).toBe(503);
    expect(h.db.tables.admin_credentials).toHaveLength(0);
  });
  it('the reset token is read from the fragment', () => {
    expect(tokenFromHash('#t=abc_DEF-123')).toBe('abc_DEF-123');
    expect(tokenFromHash('')).toBe('');
    expect(tokenFromHash('#other=1')).toBe('');
  });
});

describe('change', () => {
  it('needs a session', async () => {
    h.loggedIn = false;
    expect((await change(post('change', { current: 'env-secret-for-tests', password: NEW_PW, confirm: NEW_PW }))).status).toBe(401);
  });
  it('needs the right current password', async () => {
    const res = await change(post('change', { current: 'wrong password!!', password: NEW_PW, confirm: NEW_PW }));
    expect(res.status).toBe(400);
    expect(h.revoked).toBe(0);
    expect(h.db.tables.admin_credentials).toHaveLength(0);
  });
  it('changes it, revokes sessions, keeps this browser signed in, emails a notice', async () => {
    const res = await change(post('change', { current: 'env-secret-for-tests', password: NEW_PW, confirm: NEW_PW, code: '123456' }));
    expect(res.status).toBe(200);
    expect(h.revoked).toBe(1);
    expect(res.headers.get('set-cookie')).toContain('ol_admin_session=fresh-token');
    expect(h.sent[0].text).toContain('other devices');
    expect(h.db.tables.admin_credentials).toHaveLength(1);
  });
  it('asks for the code when two-factor is on, and for a different password', async () => {
    h.mfa = true;
    expect((await change(post('change', { current: 'env-secret-for-tests', password: NEW_PW, confirm: NEW_PW }))).status).toBe(400);
    expect((await change(post('change', { current: 'env-secret-for-tests', password: 'env-secret-for-tests', confirm: 'env-secret-for-tests', code: '123456' }))).status).toBe(400);
    expect((await change(post('change', { current: 'env-secret-for-tests', password: NEW_PW, confirm: NEW_PW, code: '123456' }))).status).toBe(200);
  });
  it('after a change the old password no longer works as current', async () => {
    await savePassword(NEW_PW);
    expect((await change(post('change', { current: 'env-secret-for-tests', password: 'yet another long one', confirm: 'yet another long one' }))).status).toBe(400);
  });
});
