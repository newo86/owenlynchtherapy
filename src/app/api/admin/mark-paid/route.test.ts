import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The route refuses an unlisted paid_via before touching the database.
const from = vi.hoisted(() => vi.fn());
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/supabase', () => ({ dbError: (e: unknown) => String(e), supabaseAdmin: { from } }));

import { POST } from './route';

const call = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/mark-paid', { method: 'POST', body: JSON.stringify(body) }));

describe('mark-paid: paid_via validation', () => {
  it('400 for a value that is not listed, and nothing is read or written', async () => {
    const res = await call({ session_id: 's1', paid_via: 'bitcoin' });
    expect(res.status).toBe(400);
    expect(from).not.toHaveBeenCalled();
  });
  it('400 for a non-string', async () => {
    const res = await call({ session_id: 's1', paid_via: 5 });
    expect(res.status).toBe(400);
  });
});

describe('mark-paid: amount_eur validation', () => {
  for (const bad of [0, 0.5, 72.5, 501, -5, 'abc', 80.123, true, {}]) {
    it(`400 for ${JSON.stringify(bad)} and nothing is read or written`, async () => {
      from.mockClear();
      const res = await call({ session_id: 's1', amount_eur: bad });
      expect(res.status).toBe(400);
      expect(from).not.toHaveBeenCalled();
    });
  }
});

describe('mark-paid: amount_eur is written atomically', () => {
  it('always puts fee in the conditional update and logs the returned fee', async () => {
    const patches: unknown[] = [];
    const ledger: unknown[] = [];
    from.mockReset();
    from.mockImplementation((table: string) => {
      if (table === 'payments') return { insert: (r: unknown) => { ledger.push(r); return Promise.resolve({ error: null }); } };
      const chain: Record<string, unknown> = {};
      chain.select = (cols: string) => (cols === '*, clients(*)'
        ? chain
        : Promise.resolve({ data: [{ id: 's1', fee: 8000 }], error: null }));
      chain.eq = () => chain;
      chain.is = () => chain;
      chain.or = () => chain;
      chain.single = async () => ({ data: { id: 's1', client_id: 'c1', fee: 7000, payment_status: 'unpaid', session_format: 'in_person', status: 'scheduled', clients: { id: 'c1' } }, error: null });
      chain.update = (p: unknown) => { patches.push(p); return chain; };
      return chain;
    });
    // Same amount as the earlier read (70) is still sent as fee.
    const res = await call({ session_id: 's1', amount_eur: 70 });
    expect(res.status).toBe(200);
    expect(patches[0]).toMatchObject({ payment_status: 'paid', fee: 7000 });
    expect(JSON.stringify(ledger)).toContain('8000'); // the returned fee, not the earlier read
  });
});

// The mark branch refuses a session whose fee cannot be paid, and the update only flips an unchanged row.
describe('mark-paid: sessions that owe no fee', () => {
  const rows = { ors: [] as string[], read: [] as Array<Record<string, unknown>>, flipEqs: [] as unknown[][], flipIs: [] as unknown[][], flips: 0, flipResult: [{ id: 's1' }] as unknown[] };
  const row = (o: Record<string, unknown> = {}) => ({
    id: 's1', client_id: 'c1', status: 'scheduled', payment_status: 'unpaid', session_format: 'in_person', fee: 8000,
    session_date: '2026-12-08T16:00:00Z', fee_waived_at: null, deleted_at: null, cancellation_notice: null, cancelled_by: null, free_pass_used: false,
    clients: { id: 'c1', is_low_cost: false }, ...o,
  });
  function setup(first: Record<string, unknown>, again?: Record<string, unknown>) {
    rows.read = [first, again ?? first]; rows.flipEqs = []; rows.flipIs = []; rows.ors = []; rows.flips = 0; rows.flipResult = [{ id: 's1' }];
    from.mockReset();
    from.mockImplementation(() => {
      const b: Record<string, unknown> = {};
      let isUpdate = false;
      b.select = () => (isUpdate ? Promise.resolve({ data: rows.flipResult, error: null }) : b);
      b.update = () => { isUpdate = true; rows.flips++; return b; };
      b.eq = (...a: unknown[]) => { if (isUpdate) rows.flipEqs.push(a); return b; };
      b.is = (...a: unknown[]) => { rows.flipIs.push(a); return b; };
      b.or = (f: string) => { rows.ors.push(f); return b; };
      b.insert = async () => ({ error: null });
      b.single = async () => ({ data: rows.read.shift() ?? null, error: null });
      return b;
    });
  }
  const mark = () => call({ session_id: 's1' });

  it.each([
    ['a free cancellation', { status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' }],
    ['cancelled by Owen', { status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'therapist' }],
    ['a free pass', { status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client', free_pass_used: true }],
    ['a waived fee', { status: 'no_show', fee_waived_at: '2026-12-01T10:00:00Z' }],
    ['a deleted session', { status: 'cancelled', deleted_at: '2026-12-01T10:00:00Z' }],
  ])('409 for %s, nothing written', async (_n, o) => {
    setup(row(o));
    const res = await mark();
    expect(res.status).toBe(409);
    expect(rows.flips).toBe(0);
  });

  it('a late client cancellation before the session time can be marked paid', async () => {
    setup(row({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }));
    const res = await mark();
    expect(res.status).toBe(200);
    expect(rows.flips).toBe(1);
  });

  it('the update only flips a row that is still unpaid, in the same status, not waived or deleted', async () => {
    setup(row());
    await mark();
    expect(rows.flipEqs).toContainEqual(['payment_status', 'unpaid']);
    expect(rows.flipEqs).toContainEqual(['status', 'scheduled']);
    expect(rows.flipIs).toContainEqual(['fee_waived_at', null]);
    expect(rows.flipIs).toContainEqual(['deleted_at', null]);
  });

  it('for a cancelled session the update also requires a late notice, not cancelled by Owen, no free pass', async () => {
    setup(row({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }));
    await mark();
    expect(rows.flipEqs).toContainEqual(['cancellation_notice', 'late']);
    expect(rows.ors).toContain('cancelled_by.is.null,cancelled_by.neq.therapist');
    expect(rows.ors).toContain('free_pass_used.is.null,free_pass_used.eq.false');
  });

  it('nothing flipped for no recognisable reason: 409, never 200 without a write', async () => {
    setup(row(), row());
    rows.flipResult = [];
    const res = await mark();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/changed/);
  });

  it('a cancellation landing at the same moment: nothing flips and the answer is 409', async () => {
    setup(row(), row({ status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' }));
    rows.flipResult = [];
    const res = await mark();
    expect(res.status).toBe(409);
  });
});
