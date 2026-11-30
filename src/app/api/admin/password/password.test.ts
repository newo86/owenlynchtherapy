import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { memorySupabase } from '@/lib/testing/memorySupabase';

const h = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import('@/lib/testing/memorySupabase').memorySupabase>,
  mfa: false, code: '123456', loggedIn: true,
  revoked: 0, sent: [] as Array<{ to?: unknown; subject?: string; text?: string }>, allow: true, limitCalls: [] as string[],
}));
vi.mock('@/lib/supabase', () => ({ supabaseAdmin: { from: (n: string) => h.db.client.from(n) } }));
vi.mock('@/lib/adminAuth', () => ({
  ADMIN_COOKIE: 'ol_admin_session', SESSION_TTL_SECONDS: 43200,
  requireAdmin: async () => (h.loggedIn ? null : new Response(null, { status: 401 })),
  revokeAllAdminSessions: async () => { h.revoked++; return true; },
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
import { PRACTICE } from '@/practice.config';

const post = (path: string, body?: unknown) => new NextRequest(`http://localhost/api/admin/password/${path}`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
const NEW_PW = 'a long new password';

beforeEach(() => {
  h.db = memorySupabase({ admin_credentials: [], admin_password_resets: [] });
  h.mfa = false; h.loggedIn = true; h.revoked = 0; h.sent = []; h.allow = true; h.limitCalls = [];
  process.env.INTAKE_ADMIN_SECRET = 'env-secret-for-tests';
});

describe('forgot', () => {
  it('emails a 30-minute link only to the practice address, with no token in the response', async () => {
    const res = await forgot(post('forgot', { email: 'someone@example.com' }));
    const json = await res.json();
    expect(json.message).toMatch(/30 minutes/);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].to).toBe(PRACTICE.email);
    expect(h.sent[0].subject).toBe('Reset your dashboard password');
    expect(h.sent[0].text).toContain('/admin/reset?t=');
    const token = /t=([^\s&]+)/.exec(h.sent[0].text!)![1];
    expect(JSON.stringify(json)).not.toContain(token);
    expect(JSON.stringify(h.db.tables.admin_password_resets)).not.toContain(token);
  });
  it('rate limited: same answer, nothing sent; limits are per IP and overall', async () => {
    h.allow = false;
    const res = await forgot(post('forgot'));
    expect(res.status).toBe(200);
    expect((await res.json()).message).toMatch(/If email is set up/);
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

describe('reset', () => {
  it('sets the password, uses the token up, revokes every session, emails a notice without the password', async () => {
    const t = (await createResetToken())!;
    const res = await reset(post('reset', { t: t.token, password: NEW_PW, confirm: NEW_PW }));
    expect(res.status).toBe(200);
    expect(h.revoked).toBe(1);
    expect(h.sent[0].subject).toBe('Your dashboard password was changed');
    expect(h.sent[0].text).not.toContain(NEW_PW);
    expect(JSON.stringify(h.db.tables.admin_credentials)).not.toContain(NEW_PW);
    // single use
    const again = await reset(post('reset', { t: t.token, password: 'another long password', confirm: 'another long password' }));
    expect(again.status).toBe(400);
    expect((await again.json()).error).toMatch(/expired or was already used/);
    expect(h.revoked).toBe(1);
  });
  it('rejects short, mismatched, unknown-token and an unchanged password', async () => {
    const t = (await createResetToken())!;
    expect((await reset(post('reset', { t: t.token, password: 'short', confirm: 'short' }))).status).toBe(400);
    expect((await reset(post('reset', { t: t.token, password: NEW_PW, confirm: 'nope nope nope nope' }))).status).toBe(400);
    expect((await reset(post('reset', { t: 'made-up', password: NEW_PW, confirm: NEW_PW }))).status).toBe(400);
    expect((await reset(post('reset', { t: t.token, password: 'env-secret-for-tests', confirm: 'env-secret-for-tests' }))).status).toBe(400);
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
    const res = await change(post('change', { current: 'env-secret-for-tests', password: NEW_PW, confirm: NEW_PW }));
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
