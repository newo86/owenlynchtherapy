import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

type Call = { table: string; op: string; payload?: unknown; filters: Array<[string, string, unknown]> };
const h = vi.hoisted(() => ({
  calls: [] as Array<{ table: string; op: string; payload?: unknown; filters: Array<[string, string, unknown]> }>,
  session: null as Record<string, unknown> | null,
}));

vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    webhooks: {
      constructEvent: () => ({
        id: 'evt_test', type: 'checkout.session.completed',
        data: { object: { id: 'cs_test_1', payment_status: 'paid', client_reference_id: 'sess-1', amount_total: 8000, currency: 'eur', payment_intent: 'pi_test_1' } },
      }),
    },
  }),
}));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send: async () => ({ data: { id: 'e' }, error: null }) } }) }));
vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => e,
  supabaseAdmin: {
    from: (table: string) => {
      const call: Call = { table, op: 'select', filters: [] };
      h.calls.push(call);
      const result = () => {
        if (table === 'payments' && call.op === 'insert') return { data: null, error: null };
        if (table === 'payments') return { data: null, error: null };
        if (table === 'sessions' && call.op === 'select') return { data: h.session, error: null };
        return { data: [], error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        insert: (p: unknown) => { call.op = 'insert'; call.payload = p; return b; },
        update: (p: unknown) => { call.op = 'update'; call.payload = p; return b; },
        eq: (c: string, v: unknown) => { call.filters.push(['eq', c, v]); return b; },
        neq: (c: string, v: unknown) => { call.filters.push(['neq', c, v]); return b; },
        is: (c: string, v: unknown) => { call.filters.push(['is', c, v]); return b; },
        maybeSingle: () => Promise.resolve(result()),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
      };
      return b;
    },
  },
}));

import { POST } from './route';

const post = () => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', body: '{}', headers: { 'stripe-signature': 'sig' } }));

beforeEach(() => {
  h.calls = [];
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  h.session = {
    id: 'sess-1', client_id: 'c-1', session_date: '2026-12-01T16:00:00Z', session_format: 'online', fee: 8000,
    status: 'scheduled', payment_status: 'pending', receipt_sent_at: '2026-12-01T17:00:00Z',
    clients: { id: 'c-1', full_name: 'Test Client', email: 'test.client@example.com' },
  };
});

describe('stripe webhook: marking a session paid', () => {
  it('only updates a session that is not already paid (.neq payment_status paid)', async () => {
    const res = await post();
    expect(res.status).toBe(200);
    const upd = h.calls.find(c => c.table === 'sessions' && c.op === 'update');
    expect(upd).toBeTruthy();
    expect((upd!.payload as { payment_status: string }).payment_status).toBe('paid');
    expect(upd!.filters).toContainEqual(['eq', 'id', 'sess-1']);
    expect(upd!.filters).toContainEqual(['neq', 'payment_status', 'paid']);
  });

  it('logs "already marked paid by hand" when the conditional update changed no row', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await post(); // the fake returns no rows for the update
    expect(log.mock.calls.some(c => String(c[0]).includes('already marked paid by hand'))).toBe(true);
    log.mockRestore();
  });

  it('an already-paid session is not updated at all', async () => {
    h.session!.payment_status = 'paid';
    await post();
    expect(h.calls.find(c => c.table === 'sessions' && c.op === 'update')).toBeUndefined();
  });
});
