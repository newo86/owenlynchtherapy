import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  row: { id: 's1', client_id: 'c1', session_date: '2026-12-04T16:00:00Z', gcal_event_id: 'g1', payment_status: 'unpaid' } as Record<string, unknown>,
  patches: [] as Array<{ patch: Record<string, unknown>; eqs: unknown[][] }>,
  missingColumn: false,
  missingFlags: false,
  dbFails: false,
  order: [] as string[],
}));
const remove = vi.hoisted(() => vi.fn());
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/googleSessionEvents', () => ({ removeSessionEvent: remove }));
vi.mock('@/lib/supabase', () => ({
  dbError: String,
  supabaseAdmin: {
    from: () => {
      let patch: Record<string, unknown> | null = null;
      const eqs: unknown[][] = [];
      const b: Record<string, unknown> = {
        select: () => (patch ? Promise.resolve(resultFor()) : b),
        single: async () => ({ data: state.row, error: null }),
        update: (p: Record<string, unknown>) => { patch = p; state.patches.push({ patch: p, eqs }); state.order.push('db'); return b; },
        eq: (...a: unknown[]) => { eqs.push(a); return b; },
        neq: () => b,
        then: (res: (v: unknown) => unknown) => res(resultFor()),
      };
      function resultFor() {
        if (state.dbFails && patch && 'status' in patch) return { data: null, error: { message: 'boom' } };
        if (state.missingColumn && patch && 'deleted_at' in patch && 'status' in patch) {
          return { data: null, error: { message: 'column "deleted_at" of relation "sessions" does not exist' } };
        }
        if (state.missingFlags && patch && 'cancellation_notice' in patch) {
          return { data: null, error: { message: 'column "cancellation_notice" does not exist' } };
        }
        return { data: [{ id: 's1' }], error: null };
      }
      return b;
    },
  },
}));

import { POST } from './route';
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/sessions/delete', { method: 'POST', body: JSON.stringify(body) }));
const del = () => call({ session_id: 's1', mistake: true });

beforeEach(() => {
  state.patches = []; state.missingColumn = false; state.missingFlags = false; state.dbFails = false; state.order = [];
  state.row = { id: 's1', client_id: 'c1', session_date: '2026-12-04T16:00:00Z', gcal_event_id: 'g1', payment_status: 'unpaid' };
  remove.mockReset(); remove.mockImplementation(async () => { state.order.push('google'); return { ok: true }; });
});

describe('delete session (booked by mistake)', () => {
  it('tombstones as cancelled, marks deleted_at, removes only this occurrence from Google', async () => {
    const res = await del();
    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledWith({ gcal_event_id: 'g1', session_date: '2026-12-04T16:00:00Z' });
    expect(state.patches[0].patch).toMatchObject({ status: 'cancelled' });
    expect(state.patches[0].patch.deleted_at).toBeTruthy();
    const own = state.patches.find(p => 'deleted_at' in p.patch && 'cancellation_notice' in p.patch && p.eqs.some(e => e[0] === 'id' && e[1] === 's1'));
    expect(own?.patch).toMatchObject({ cancellation_notice: null, cancelled_by: null, fee_waived_at: null, free_pass_used: false });
  });
  it('the database is written first, Google second', async () => {
    await del();
    expect(state.order[state.order.length - 1]).toBe('google');
    expect(state.order.indexOf('google')).toBeGreaterThan(state.order.lastIndexOf('db') - 1);
  });
  it('a database failure answers 500, changes nothing and never touches Google', async () => {
    state.dbFails = true;
    const res = await del();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/Nothing was changed/);
    expect(remove).not.toHaveBeenCalled();
  });
  it('if Google then fails it is reported, the delete stands', async () => {
    remove.mockResolvedValue({ ok: false, reason: 'error' });
    const res = await del();
    expect(res.status).toBe(200);
    expect((await res.json()).calendar).toBe('failed');
  });
  it('refuses a paid or refunded session with 409 and writes nothing', async () => {
    for (const payment_status of ['paid', 'refunded']) {
      state.row = { ...state.row, payment_status }; state.patches = [];
      const res = await del();
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe('This session is paid. Use Cancelled or missed, or refund it first.');
      expect(state.patches).toHaveLength(0);
      expect(remove).not.toHaveBeenCalled();
    }
  });
  it('the older cancel (no mistake flag) does not set deleted_at', async () => {
    const res = await call({ session_id: 's1' });
    expect(res.status).toBe(200);
    expect(state.patches.every(p => !('deleted_at' in p.patch))).toBe(true);
  });
  it('before the migration: retries with the old behaviour (cancelled only)', async () => {
    state.missingColumn = true;
    expect((await del()).status).toBe(200);
    expect(state.patches.some(p => Object.keys(p.patch).join() === 'status')).toBe(true);
  });
  it('a missing optional column does not stop the others being wiped', async () => {
    state.missingFlags = true;
    expect((await del()).status).toBe(200);
    const single = state.patches.filter(p => Object.keys(p.patch).length === 1);
    expect(single.map(p => Object.keys(p.patch)[0])).toEqual(expect.arrayContaining(['deleted_at', 'cancellation_notice', 'cancelled_by', 'fee_waived_at', 'free_pass_used']));
  });
});

describe('Google-only delete', () => {
  it('needs the start time; without it nothing is deleted', async () => {
    expect((await call({ gcal_event_id: 'series123' })).status).toBe(400);
    expect(remove).not.toHaveBeenCalled();
  });
  it('resolves the id to that one occurrence (never the whole series)', async () => {
    const res = await call({ gcal_event_id: 'series123', gcal_start: '2026-12-04T16:00:00+00:00' });
    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledWith({ gcal_event_id: 'series123', session_date: '2026-12-04T16:00:00.000Z' });
  });
  it('reports a Google failure and changes nothing else', async () => {
    remove.mockResolvedValue({ ok: false, reason: 'error' });
    expect((await call({ gcal_event_id: 'x', gcal_start: '2026-12-04T16:00:00Z' })).status).toBe(502);
    expect(state.patches).toHaveLength(0);
  });
});
