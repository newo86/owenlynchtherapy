import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// A small in-memory database that applies the filters, so conditional updates
// behave as they would for real.
type Row = Record<string, unknown>;
type Err = { code?: string; message: string };
type Mail = { to: string; subject: string; html: string };
const h = vi.hoisted(() => ({
  sessions: [] as Record<string, unknown>[],
  clients: [] as Record<string, unknown>[],
  payments: [] as Record<string, unknown>[],
  checkout: {} as Record<string, unknown>,
  mail: [] as { to: string; subject: string; html: string }[],
  keys: [] as (string | undefined)[],
  seen: new Set<string>(),
  sendFails: false,
  missingColumns: [] as string[],
  fault: null as null | ((table: string, op: string, filters: string[]) => { code?: string; message: string } | null),
  beforeUpdate: null as null | (() => void),
  updates: [] as { table: string; payload: Record<string, unknown> }[],
}));

vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    webhooks: { constructEvent: () => ({ id: 'evt_test', type: 'checkout.session.completed', data: { object: h.checkout } }) },
    paymentLinks: { retrieve: async () => ({ url: '' }) },
  }),
}));
// Like Resend: a repeated idempotency key delivers nothing new.
vi.mock('@/lib/resend', () => ({
  getResend: () => ({
    emails: {
      send: async (m: Mail, o?: { idempotencyKey?: string }) => {
        if (h.sendFails) throw new Error('send failed');
        h.keys.push(o?.idempotencyKey);
        if (o?.idempotencyKey) {
          if (h.seen.has(o.idempotencyKey)) return { data: { id: 'same' }, error: null };
          h.seen.add(o.idempotencyKey);
        }
        h.mail.push(m);
        return { data: { id: 'e' }, error: null };
      },
    },
  }),
}));
vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => e,
  supabaseAdmin: {
    from: (table: 'sessions' | 'clients' | 'payments') => {
      let op = 'select';
      let payload: Row = {};
      let limit = Infinity;
      const filters: Array<(r: Row) => boolean> = [];
      const columns: string[] = [];
      const add = (c: string, f: (r: Row) => boolean) => { columns.push(c); filters.push(f); return b; };
      const run = (single: boolean): { data: unknown; error: Err | null } => {
        const fault = h.fault?.(table, op, columns);
        if (fault) return { data: null, error: fault };
        const missing = h.missingColumns.find(c => columns.includes(c));
        if (missing) return { data: null, error: { code: '42703', message: `column sessions.${missing} does not exist` } };
        if (op === 'insert') {
          if (h.payments.some(p => p.stripe_checkout_session_id === payload.stripe_checkout_session_id)) {
            return { data: null, error: { code: '23505', message: 'duplicate' } };
          }
          h.payments.push({ ...payload });
          return { data: null, error: null };
        }
        if (op === 'update') { const hook = h.beforeUpdate; h.beforeUpdate = null; hook?.(); }
        const rows = h[table].filter(r => filters.every(f => f(r))).slice(0, limit);
        if (op === 'update') {
          if (rows.length) h.updates.push({ table, payload });
          rows.forEach(r => Object.assign(r, payload));
        }
        const out = rows.map(r => (table === 'sessions' ? { ...r, clients: h.clients.find(c => c.id === r.client_id) ?? null } : { ...r }));
        if (!single) return { data: out, error: null };
        if (out.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
        return { data: out[0] ?? null, error: null };
      };
      const b = {
        select: () => b,
        insert: (p: Row) => { op = 'insert'; payload = p; return b; },
        update: (p: Row) => { op = 'update'; payload = p; return b; },
        eq: (c: string, v: unknown) => add(c, r => r[c] === v),
        neq: (c: string, v: unknown) => add(c, r => r[c] !== v),
        is: (c: string, v: null) => add(c, r => (r[c] ?? null) === v),
        ilike: (c: string, v: string) => add(c, r => String(r[c]).toLowerCase() === v.replace(/\\/g, '').toLowerCase()),
        or: (expr: string) => {
          const parts = expr.split(',').map(p => p.split('.'));
          return add(parts[0][0], r => parts.some(([c, kind, v]) =>
            kind === 'is' ? (r[c] ?? null) === null : kind === 'neq' ? r[c] != null && r[c] !== v : String(r[c]) === v));
        },
        order: () => b,
        limit: (n: number) => { limit = n; return b; },
        maybeSingle: () => Promise.resolve(run(true)),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run(false)).then(res, rej),
      };
      return b;
    },
  },
}));

import { POST } from './route';

const CLIENT = 'test.client@example.com';
const post = () => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', body: '{}', headers: { 'stripe-signature': 'sig' } }));
const session = () => h.sessions[0];
const receipts = () => h.mail.filter(m => m.to === CLIENT);
const alerts = () => h.mail.filter(m => m.to !== CLIENT);
const byEmail = (email = CLIENT) => { h.checkout.client_reference_id = null; h.checkout.customer_details = { email, name: 'Aoife Example' }; };
const mk = (o: Row = {}): Row => ({
  id: 'sess-1', client_id: 'c-1', session_date: '2026-12-01T16:00:00Z', session_format: 'online', fee: 8000,
  status: 'scheduled', payment_status: 'unpaid', receipt_sent_at: null, stripe_payment_intent_id: null,
  fee_waived_at: null, deleted_at: null, free_pass_used: false, cancellation_notice: null, cancelled_by: null, ...o,
});

beforeEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  process.env.EMAILS_ENABLED = 'true';
  Object.assign(h, { payments: [], mail: [], keys: [], seen: new Set(), sendFails: false, missingColumns: [], fault: null, beforeUpdate: null, updates: [] });
  h.clients = [{ id: 'c-1', full_name: 'Test Client', email: CLIENT }];
  h.sessions = [mk()];
  h.checkout = {
    id: 'cs_test_1', payment_status: 'paid', client_reference_id: 'sess-1', amount_total: 8000, currency: 'eur',
    payment_intent: 'pi_test_1', created: Date.UTC(2026, 11, 22, 15, 5) / 1000,
  };
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('ordinary payment', () => {
  it('marks the session paid, logs it once and sends exactly one receipt, even when retried', async () => {
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(session()).toMatchObject({ payment_status: 'paid', stripe_payment_intent_id: 'pi_test_1' });
    expect(session().paid_at).toBeTruthy();
    expect(h.payments).toHaveLength(1);
    expect(receipts()).toHaveLength(1);
    expect(alerts()).toHaveLength(0);
  });

  it('concurrent delivery: one receipt, no alert', async () => {
    const res = await Promise.all([post(), post()]);
    expect(res.map(r => r.status)).toEqual([200, 200]);
    expect(receipts()).toHaveLength(1);
    expect(alerts()).toHaveLength(0);
  });

  it.each([
    ['late cancellation', { status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }, /late cancellation fee/],
    ['late cancellation with no canceller recorded', { status: 'cancelled', cancellation_notice: 'late' }, /late cancellation fee/],
    ['no-show', { status: 'no_show' }, /missed session fee/],
  ])('a %s is still paid and gets its own receipt', async (_n, o, subject) => {
    h.sessions = [mk(o)];
    await post();
    expect(session().payment_status).toBe('paid');
    expect(receipts()).toHaveLength(1);
    expect(receipts()[0].subject).toMatch(subject);
  });

  it('a database error on the update is a 500 with no receipt', async () => {
    h.fault = (t, op) => (t === 'sessions' && op === 'update' ? { message: 'timeout' } : null);
    expect((await post()).status).toBe(500);
    expect(h.mail).toHaveLength(0);
  });
});

describe('no fee due', () => {
  it.each([
    ['free cancellation', { status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' }, 'cancelled without a fee'],
    ['cancelled by Owen', { status: 'cancelled', cancelled_by: 'therapist' }, 'cancelled without a fee'],
    ['free pass', { status: 'cancelled', cancellation_notice: 'late', free_pass_used: true }, 'cancelled without a fee'],
    ['waived', { fee_waived_at: '2026-12-01T00:00:00Z' }, 'fee was waived'],
    ['deleted', { status: 'cancelled', deleted_at: '2026-12-01T00:00:00Z' }, 'it was deleted'],
    ['refunded', { payment_status: 'refunded' }, 'marked refunded'],
  ])('%s: ledger kept, not marked paid, no receipt, one alert', async (_n, o, why) => {
    h.sessions = [mk(o)];
    const before = session().payment_status;
    await post();
    expect((await post()).status).toBe(200);
    expect(session().payment_status).toBe(before);
    expect(h.payments).toHaveLength(1);
    expect(receipts()).toHaveLength(0);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].html).toContain(why);
    expect(h.keys[0]).toBe('stripe-alert/no-fee-due/cs_test_1');
  });

  it.each([
    ['cancelled', { status: 'cancelled', cancellation_notice: 'early' }],
    ['waived', { fee_waived_at: '2026-12-22T00:00:00Z' }],
    ['deleted', { status: 'cancelled', deleted_at: '2026-12-22T00:00:00Z' }],
    ['refunded', { payment_status: 'refunded' }],
  ])('%s between the read and the write: not paid over, no receipt', async (_n, o) => {
    h.beforeUpdate = () => Object.assign(session(), o);
    expect((await post()).status).toBe(200);
    expect(session().payment_status).not.toBe('paid');
    expect(h.updates).toHaveLength(0);
    expect(receipts()).toHaveLength(0);
    expect(alerts()[0].subject).toMatch(/no fee due/);
  });

  it('turned into a no-show between read and write: still paid, with the missed-session receipt', async () => {
    h.beforeUpdate = () => Object.assign(session(), { status: 'no_show' });
    await post();
    expect(session().payment_status).toBe('paid');
    expect(receipts()[0].subject).toMatch(/missed session fee/);
  });

  it('a session that keeps refusing the update asks Stripe to retry', async () => {
    h.sessions = [mk({ payment_status: 'pending' })];
    expect((await post()).status).toBe(500);
    expect(h.mail).toHaveLength(0);
  });
});

describe('already marked paid', () => {
  it('marked by hand between read and write: left alone, alert, receipt as before', async () => {
    h.beforeUpdate = () => Object.assign(session(), { payment_status: 'paid', paid_at: 'by-hand' });
    await post();
    expect(session().paid_at).toBe('by-hand');
    expect(receipts()).toHaveLength(1);
    expect(alerts()).toHaveLength(1);
  });

  it('marked by hand: ledger row, one alert, receipt as before; a retry adds nothing', async () => {
    h.sessions = [mk({ payment_status: 'paid', paid_at: 'by-hand' })];
    await post();
    await post();
    expect(h.payments).toHaveLength(1);
    expect(receipts()).toHaveLength(1);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].html).toContain('double payment');
    expect(alerts()[0].html).toContain('the client is being sent one');
  });

  it('a different payment from the stored one alerts once and sends no second receipt', async () => {
    h.sessions = [mk({ payment_status: 'paid', stripe_payment_intent_id: 'pi_other', receipt_sent_at: 'x' })];
    await Promise.all([post(), post()]);
    expect(alerts()).toHaveLength(1);
    expect(receipts()).toHaveLength(0);
    expect(session().stripe_payment_intent_id).toBe('pi_other');
  });

  it('first delivery fails after the ledger, Owen marks it paid by hand, the retry still alerts', async () => {
    h.fault = (t, op) => (t === 'sessions' && op === 'update' ? { message: 'down' } : null);
    expect((await post()).status).toBe(500);
    h.fault = null;
    Object.assign(session(), { payment_status: 'paid', receipt_sent_at: 'x' });
    expect((await post()).status).toBe(200);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].html).toContain('No receipt was sent for this payment');
  });

  it('paid by hand, then a short payment: alert, no receipt', async () => {
    h.sessions = [mk({ payment_status: 'paid' })];
    h.checkout.amount_total = 5000;
    await post();
    expect(receipts()).toHaveLength(0);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].subject).toMatch(/already marked paid/);
  });
});

describe('short payment', () => {
  it('not marked paid, no receipt, one keyed alert however often delivered', async () => {
    h.checkout.amount_total = 5000;
    await Promise.all([post(), post()]);
    await post();
    expect(session().payment_status).toBe('unpaid');
    expect(receipts()).toHaveLength(0);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].subject).toBe('Payment below the session fee: please review');
    expect(alerts()[0].html).toContain('16:00');
    expect(h.keys[0]).toBe('stripe-alert/short-payment/cs_test_1');
  });
});

describe('money that cannot be placed', () => {
  const expectUnmatched = async (why: string) => {
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(receipts()).toHaveLength(0);
    expect(alerts()).toHaveLength(1);
    const { html } = alerts()[0];
    for (const part of [why, '€80.00', '15:05', 'cs_test_1']) expect(html).toContain(part);
    expect(h.keys[0]).toBe('stripe-alert/unmatched/cs_test_1');
  };

  it('unknown email, with the payer details escaped', async () => {
    byEmail('other@example.com');
    h.checkout.customer_details = { email: 'other@example.com', name: '<b>Aoife</b>' };
    await expectUnmatched('no client has');
    expect(alerts()[0].html).toContain('&lt;b&gt;Aoife&lt;/b&gt;');
    expect(alerts()[0].html).toContain('other@example.com');
  });
  it('no email at all', async () => {
    h.checkout.client_reference_id = null;
    await expectUnmatched('no email address');
  });
  it('two clients share the email', async () => {
    h.clients.push({ id: 'c-2', full_name: 'Aoife Example', email: CLIENT });
    byEmail();
    await expectUnmatched('more than one client');
  });
  it.each([
    ['paid', { payment_status: 'paid' }],
    ['refunded', { payment_status: 'refunded' }],
    ['waived', { fee_waived_at: 'x' }],
    ['deleted', { deleted_at: 'x' }],
    ['cancelled', { status: 'cancelled' }],
  ])('no unpaid session (the only one is %s)', async (_n, o) => {
    h.sessions = [mk(o)];
    byEmail();
    await expectUnmatched('no unpaid session');
    expect(h.updates).toHaveLength(0);
  });
  it('the ledgered session was deleted', async () => {
    h.payments = [{ session_id: null, stripe_checkout_session_id: 'cs_test_1' }];
    await expectUnmatched('has been deleted');
  });
  it('low-cost client', async () => {
    h.clients[0].is_low_cost = true;
    await post();
    expect((await post()).status).toBe(200);
    expect(session().payment_status).toBe('unpaid');
    expect(receipts()).toHaveLength(0);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].html).toContain('low-cost');
    expect(alerts()[0].html).toContain('cs_test_1');
  });
  it.each([['the email fails', true, 'true'], ['emails are switched off', false, 'false']])(
    'when %s, Stripe is asked to retry until Owen has been told', async (_n, fails, enabled) => {
      byEmail('other@example.com');
      h.sendFails = fails; process.env.EMAILS_ENABLED = enabled;
      expect((await post()).status).toBe(500);
      h.sendFails = false; process.env.EMAILS_ENABLED = 'true';
      expect((await post()).status).toBe(200);
      expect(alerts()).toHaveLength(1);
    });
  it('with no ledger table, a failed short-payment alert asks Stripe to retry', async () => {
    h.fault = t => (t === 'payments' ? { code: '42P01', message: 'no table' } : null);
    h.checkout.amount_total = 5000;
    h.sendFails = true;
    expect((await post()).status).toBe(500);
    h.sendFails = false;
    expect((await post()).status).toBe(200);
    expect(alerts()[0].html).toContain('not recorded in your ledger');
  });
  it('a failed alert for a payment that is in the ledger does not fail the webhook', async () => {
    h.sendFails = true;
    h.sessions = [mk({ payment_status: 'paid', receipt_sent_at: 'x' })];
    expect((await post()).status).toBe(200);
  });
});

describe('matching by email', () => {
  it('pays the unpaid session', async () => {
    byEmail();
    await post();
    expect(session().payment_status).toBe('paid');
    expect(receipts()).toHaveLength(1);
  });

  it('skips a waived session for the next payable one', async () => {
    h.sessions = [mk({ fee_waived_at: 'x' }), mk({ id: 'sess-2' })];
    byEmail();
    await post();
    expect(h.sessions.map(s => s.payment_status)).toEqual(['unpaid', 'paid']);
  });

  it.each([[['deleted_at']], [['deleted_at', 'fee_waived_at']]])('works before the migrations adding %s', async (missing) => {
    h.missingColumns = missing;
    const s: Row = mk();
    for (const c of missing) delete s[c];
    h.sessions = [s];
    byEmail();
    expect((await post()).status).toBe(200);
    expect(session().payment_status).toBe('paid');
  });

  it('a database fault in the session search is a 500, not "no match"', async () => {
    h.fault = (t, op, cols) => (t === 'sessions' && op === 'select' && cols.includes('client_id') ? { code: '57014', message: 'timeout' } : null);
    byEmail();
    expect((await post()).status).toBe(500);
    expect(h.mail).toHaveLength(0);
    expect(h.payments).toHaveLength(0);
  });
});
