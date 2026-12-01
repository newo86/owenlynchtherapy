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
      chain.single = async () => ({ data: { id: 's1', client_id: 'c1', fee: 7000, payment_status: 'unpaid', session_format: 'in_person', clients: { id: 'c1' } }, error: null });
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
