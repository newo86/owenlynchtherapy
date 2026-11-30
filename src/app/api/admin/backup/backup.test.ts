import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  mfa: false, code: '123456', allow: true,
  sent: [] as Array<{ to?: unknown; subject?: string; text?: string }>,
}));
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/adminPassword', () => ({ verifyAdminPassword: async (p: string) => p === 'right-password' }));
vi.mock('@/lib/adminSecondFactor', () => ({
  checkSecondFactor: async (c: unknown) => (!h.mfa ? 'ok' : !c ? 'required' : c === h.code ? 'ok' : 'wrong'),
  SECOND_FACTOR_MESSAGE: { required: 'code please', wrong: 'wrong code', limited: 'limited' },
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: () => h.allow }));
vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: async () => true }));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send: async (m: { to?: unknown; subject?: string; text?: string }) => { h.sent.push(m); return { data: { id: 'e' }, error: null }; } } }) }));
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: {
    from: (name: string) => ({
      select: () => ({ range: async () => ({ data: h.tables[name] ?? [], error: null }) }),
    }),
  },
}));

import * as route from './route';
const { POST } = route;
import { PRACTICE } from '@/practice.config';

const post = (body?: unknown) => new NextRequest('http://localhost/api/admin/backup', { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  h.mfa = false; h.allow = true; h.sent = [];
  h.tables = {
    clients: [{ id: 'c1', full_name: 'Test Client' }],
    intake_tokens: [{ id: 't1', client_id: 'c1', token: 'LIVE-INTAKE-TOKEN', used: false }],
    questionnaire_tokens: [{ id: 'q1', token: 'LIVE-QUESTIONNAIRE-TOKEN', client_id: 'c1' }],
  };
});

describe('backup', () => {
  it('has no GET any more', () => {
    expect('GET' in route).toBe(false);
  });
  it('refuses without the password or with a wrong one: no file, no email', async () => {
    expect((await POST(post())).status).toBe(400);
    const res = await POST(post({ password: 'wrong' }));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('Test Client');
    expect(h.sent).toHaveLength(0);
  });
  it('with two-factor on it also needs the code', async () => {
    h.mfa = true;
    const none = await POST(post({ password: 'right-password' }));
    expect(none.status).toBe(400);
    expect((await none.json()).mfaRequired).toBe(true);
    expect((await POST(post({ password: 'right-password', code: '000000' }))).status).toBe(400);
    expect((await POST(post({ password: 'right-password', code: '123456' }))).status).toBe(200);
  });
  it('is rate limited', async () => {
    h.allow = false;
    expect((await POST(post({ password: 'right-password' }))).status).toBe(429);
  });
  it('downloads the data with live link tokens blanked, and emails a notice to the practice address', async () => {
    const res = await POST(post({ password: 'right-password' }));
    expect(res.status).toBe(200);
    const text = await res.text();
    const json = JSON.parse(text);
    expect(json.tables.clients[0].full_name).toBe('Test Client');
    expect(text).not.toContain('LIVE-INTAKE-TOKEN');
    expect(text).not.toContain('LIVE-QUESTIONNAIRE-TOKEN');
    expect(json.tables.intake_tokens[0]).toMatchObject({ id: 't1', client_id: 'c1', token: '' });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].to).toBe(PRACTICE.email);
    expect(h.sent[0].subject).toBe('Practice backup downloaded');
    expect(h.sent[0].text).not.toContain('Test Client');
  });
});
