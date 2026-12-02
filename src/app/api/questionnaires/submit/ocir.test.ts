import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  token: null as null | Row,
  responses: [] as Row[],
  claimed: true,
  usedAt: null as null | string,
}));
const send = vi.hoisted(() => vi.fn());

vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send } }) }));
vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: async () => true }));
vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => String(e),
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'questionnaire_tokens') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: db.token, error: null }) }) }),
          update: (patch: Row) => ({
            eq: () => ({
              is: () => ({ select: () => Promise.resolve({ data: db.claimed ? [{ id: 'tok-1' }] : [], error: null }) }),
              then: (r: (v: unknown) => void) => { db.usedAt = (patch.used_at as string | null) ?? null; r({ error: null }); },
            }),
          }),
        };
      }
      if (table === 'questionnaire_responses') {
        return { insert: (row: Row) => { db.responses.push(row); return Promise.resolve({ error: null }); } };
      }
      // clients
      return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { full_name: 'Aoife Example', email: 'aoife@example.com' }, error: null }) }) }) };
    },
  },
}));

import { POST } from './route';

const TOKEN = '11111111-2222-4333-8444-555555555555-' + 'a'.repeat(32);
let ipN = 0;
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/questionnaires/submit', {
  method: 'POST', body: JSON.stringify(body), headers: { 'x-forwarded-for': `10.2.0.${++ipN}` },
}));
const answers = { items: Array.from({ length: 18 }, (_, i) => i % 5) };
const liveToken = (over: Row = {}) => ({
  id: 'tok-1', client_id: 'client-1', kind: 'ocir', is_test: false,
  expires_at: new Date(Date.now() + 86_400_000).toISOString(), used_at: null, clients: { full_name: 'Aoife Example' }, ...over,
});

beforeEach(() => {
  db.token = liveToken(); db.responses = []; db.claimed = true; db.usedAt = null;
  send.mockReset(); send.mockResolvedValue({ data: { id: 'email-1' }, error: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/questionnaires/submit (ocir)', () => {
  it('stores the answers with server-side scores and never emails the client', async () => {
    const res = await call({ token: TOKEN, kind: 'ocir', answers });
    expect(res.status).toBe(200);
    expect(db.responses).toHaveLength(1);
    const row = db.responses[0];
    expect(row.kind).toBe('ocir');
    expect(row.client_id).toBe('client-1');
    expect((row.scores as { total: number }).total).toBe(answers.items.reduce((a, b) => a + b, 0));
    expect(await res.json()).toEqual({ success: true, emailed_copy: false });
    // Only the notice to the practice (no answers in it); nothing to the client address.
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(send.mock.calls[0][0])).not.toContain('aoife@example.com');
    expect(JSON.stringify(send.mock.calls[0][0])).not.toMatch(/total|OCI-R|everyday/i);
    expect(send.mock.calls[0][0].subject).toBe('A questionnaire was completed');
    expect(send.mock.calls[0][0].html).toContain('has completed a questionnaire.');
  });

  it('refuses incomplete or out-of-range answers and stores nothing', async () => {
    for (const bad of [{ items: answers.items.slice(0, 17) }, { items: answers.items.map((_, i) => (i === 0 ? 5 : 1)) }, null, {}]) {
      const res = await call({ token: TOKEN, kind: 'ocir', answers: bad });
      expect(res.status).toBe(400);
    }
    expect(db.responses).toHaveLength(0);
  });

  it('rejects a bad, wrong-kind, used or expired link', async () => {
    expect((await call({ token: 'nope', kind: 'ocir', answers })).status).toBe(400);
    db.token = liveToken({ kind: 'cnip' });
    expect((await call({ token: TOKEN, kind: 'ocir', answers })).status).toBe(400);
    db.token = liveToken({ used_at: new Date().toISOString() });
    expect(((await (await call({ token: TOKEN, kind: 'ocir', answers })).json()) as { reason: string }).reason).toBe('used');
    db.token = liveToken({ expires_at: new Date(Date.now() - 1000).toISOString() });
    expect(((await (await call({ token: TOKEN, kind: 'ocir', answers })).json()) as { reason: string }).reason).toBe('expired');
    expect(db.responses).toHaveLength(0);
  });

  it('is single use: a second claim of the same link is refused', async () => {
    db.claimed = false; // someone else already flipped used_at
    const res = await call({ token: TOKEN, kind: 'ocir', answers });
    expect(res.status).toBe(400);
    expect(db.responses).toHaveLength(0);
  });

  it('rejects an unknown kind', async () => {
    expect((await call({ token: TOKEN, kind: 'bogus', answers })).status).toBe(400);
  });
});
