import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  enabled: false, pending: 0, revoked: 0, valid: true, allow: true, revokeOk: true, setEnabledCalls: 0, wrongPwCount: 0,
}));
vi.mock('@/lib/adminAuth', () => ({
  ADMIN_COOKIE: 'ol_admin_session', SESSION_TTL_SECONDS: 43200,
  requireAdmin: async () => null,
  revokeAllAdminSessions: async () => { h.revoked++; return h.revokeOk; },
  createSessionToken: () => 'fresh-token',
  sessionCookieOptions: () => ({}),
}));
vi.mock('@/lib/adminPassword', () => ({ verifyAdminPassword: async (p: string) => p === 'right-password' }));
vi.mock('@/lib/adminMfa', () => ({
  isMfaEnabled: async () => h.enabled,
  savePendingSecret: async () => { h.pending++; return true; },
  verifyStored: async () => h.valid,
  setEnabled: async () => { h.setEnabledCalls++; return true; },
}));
vi.mock('@/lib/supabase', () => ({ supabaseAdmin: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) } }));
vi.mock('@/lib/adminPasswordEmail', () => ({ sendAdminPasswordEmail: async () => true, signInPausedEmail: () => ({}) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: () => h.allow }));
vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: async () => true }));

import { POST as setup } from './setup/route';
import { POST as enable } from './enable/route';

const post = (path: string, body?: unknown) => new NextRequest(`http://localhost/api/admin/mfa/${path}`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => { h.enabled = false; h.pending = 0; h.revoked = 0; h.valid = true; h.allow = true; h.revokeOk = true; h.setEnabledCalls = 0; });

describe('mfa/setup needs the current password', () => {
  it('refuses with no password or a wrong one, and stores nothing', async () => {
    expect((await setup(post('setup'))).status).toBe(400);
    expect((await setup(post('setup', { password: 'wrong' }))).status).toBe(400);
    expect(h.pending).toBe(0);
  });
  it('works with the right password', async () => {
    const res = await setup(post('setup', { password: 'right-password' }));
    expect(res.status).toBe(200);
    expect((await res.json()).qrDataUrl).toMatch(/^data:image/);
    expect(h.pending).toBe(1);
  });
  it('is rate limited', async () => {
    h.allow = false;
    expect((await setup(post('setup', { password: 'right-password' }))).status).toBe(429);
    expect(h.pending).toBe(0);
  });
  it('still refuses when two-factor is already on', async () => {
    h.enabled = true;
    expect((await setup(post('setup', { password: 'right-password' }))).status).toBe(409);
  });
});

describe('mfa/enable', () => {
  it('signs every session out and gives this browser a fresh cookie', async () => {
    const res = await enable(post('enable', { code: '123456' }));
    expect(res.status).toBe(200);
    expect(h.revoked).toBe(1);
    expect(res.headers.get('set-cookie')).toContain('ol_admin_session=fresh-token');
  });
  it('if ending the other sessions fails, two-factor is NOT turned on and it says so', async () => {
    h.revokeOk = false;
    const res = await enable(post('enable', { code: '123456' }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/was not turned on/);
    expect(h.setEnabledCalls).toBe(0);
  });
  it('a wrong code revokes nothing', async () => {
    h.valid = false;
    const res = await enable(post('enable', { code: '000000' }));
    expect(res.status).toBe(400);
    expect(h.revoked).toBe(0);
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});
