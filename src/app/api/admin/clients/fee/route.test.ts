import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const from = vi.hoisted(() => vi.fn());
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/supabase', () => ({ dbError: (e: unknown) => String(e), supabaseAdmin: { from } }));

import { POST } from './route';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/clients/fee', { method: 'POST', body: JSON.stringify(body) }));
beforeEach(() => from.mockReset());

describe('clients/fee validation', () => {
  for (const [name, body] of [
    ['no client_id', { fee_eur: 80 }],
    ['bad client_id', { client_id: 'nope', fee_eur: 80 }],
    ['fee 0', { client_id: ID, fee_eur: 0 }],
    ['fee 501', { client_id: ID, fee_eur: 501 }],
    ['fee with cents', { client_id: ID, fee_eur: 72.5 }],
    ['fee text', { client_id: ID, fee_eur: 'lots' }],
    ['fee missing', { client_id: ID }],
  ] as const) {
    it(`400 for ${name}, nothing touched`, async () => {
      expect((await call(body)).status).toBe(400);
      expect(from).not.toHaveBeenCalled();
    });
  }
});

describe('clients/fee writes', () => {
  it('a dry run only reads, and counts scheduled unpaid sessions', async () => {
    const select = vi.fn();
    const update = vi.fn();
    const future = (d: string) => ({ session_date: d, status: 'scheduled', payment_status: 'unpaid' });
    from.mockImplementation((table: string) => {
      if (table === 'clients') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: ID }, error: null }) }) }), update };
      const chain: Record<string, unknown> = {};
      chain.select = select.mockReturnValue(chain);
      chain.eq = () => chain;
      chain.gte = () => chain;
      chain.limit = async () => ({ data: [future('2099-01-05T16:00:00Z'), future('2099-01-12T16:00:00Z')], error: null });
      chain.update = update;
      return chain;
    });
    const res = await call({ client_id: ID, fee_eur: 80, dry_run: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ count: 2, last: '2099-01-12T16:00:00Z' });
    expect(update).not.toHaveBeenCalled();
  });

  it('applying updates the client then only scheduled + unpaid sessions from today', async () => {
    const eqs: Array<[string, unknown]> = [];
    const gteArgs: unknown[] = [];
    const sessionPatch: unknown[] = [];
    const clientPatch: unknown[] = [];
    from.mockImplementation((table: string) => {
      if (table === 'clients') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: ID }, error: null }) }) }),
          update: (p: unknown) => { clientPatch.push(p); return { eq: async () => ({ error: null }) }; },
        };
      }
      const chain: Record<string, unknown> = {};
      chain.update = (p: unknown) => { sessionPatch.push(p); return chain; };
      chain.eq = (c: string, v: unknown) => { eqs.push([c, v]); return chain; };
      chain.gte = (...a: unknown[]) => { gteArgs.push(...a); return chain; };
      chain.select = async () => ({ data: [{ session_date: '2099-03-16T16:00:00Z' }], error: null });
      return chain;
    });
    const res = await call({ client_id: ID, fee_eur: 80 });
    expect(await res.json()).toMatchObject({ success: true, count: 1 });
    expect(clientPatch).toEqual([{ session_fee: 8000 }]);
    expect(sessionPatch).toEqual([{ fee: 8000 }]);
    expect(eqs).toEqual([['client_id', ID], ['status', 'scheduled'], ['payment_status', 'unpaid']]);
    expect(gteArgs[0]).toBe('session_date');
  });
});
