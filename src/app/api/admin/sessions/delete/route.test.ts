import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  row: { id: 's1', client_id: 'c1', session_date: '2026-12-04T16:00:00Z', gcal_event_id: 'g1' } as Record<string, unknown> | null,
  patches: [] as Array<{ patch: Record<string, unknown>; eqs: unknown[][] }>,
  missingColumn: false,
  missingFlags: false,
}));
const remove = vi.hoisted(() => vi.fn());
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/googleOAuth', () => ({ deleteCalendarEvent: vi.fn() }));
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
        update: (p: Record<string, unknown>) => { patch = p; state.patches.push({ patch: p, eqs }); return b; },
        eq: (...a: unknown[]) => { eqs.push(a); return b; },
        neq: () => b,
        then: (res: (v: unknown) => unknown) => res(resultFor()),
      };
      function resultFor() {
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
const call = () => POST(new NextRequest('http://localhost/api/admin/sessions/delete', { method: 'POST', body: JSON.stringify({ session_id: 's1' }) }));

beforeEach(() => { state.patches = []; state.missingColumn = false; state.missingFlags = false; remove.mockReset(); remove.mockResolvedValue({ ok: true }); });

describe('delete session (booked by mistake)', () => {
  it('tombstones as cancelled, marks deleted_at, removes only this occurrence from Google', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledWith({ gcal_event_id: 'g1', session_date: '2026-12-04T16:00:00Z' });
    expect(state.patches[0].patch).toMatchObject({ status: 'cancelled' });
    expect(state.patches[0].patch.deleted_at).toBeTruthy();
    // the session's own row: deleted_at set and every cancellation / fee / free-pass flag wiped
    const own = state.patches.find(p => 'deleted_at' in p.patch && 'cancellation_notice' in p.patch && p.eqs.some(e => e[0] === 'id' && e[1] === 's1'));
    expect(own?.patch).toMatchObject({ cancellation_notice: null, cancelled_by: null, fee_waived_at: null, free_pass_used: false });
    expect(own?.patch.deleted_at).toBeTruthy();
  });
  it('a missing optional column does not stop the others being wiped', async () => {
    state.missingFlags = true;
    const res = await call();
    expect(res.status).toBe(200);
    const single = state.patches.filter(p => Object.keys(p.patch).length === 1);
    expect(single.map(p => Object.keys(p.patch)[0])).toEqual(expect.arrayContaining(['deleted_at', 'cancellation_notice', 'cancelled_by', 'fee_waived_at', 'free_pass_used']));
  });
  it('before the migration: retries with the old behaviour (cancelled only)', async () => {
    state.missingColumn = true;
    const res = await call();
    expect(res.status).toBe(200);
    expect(state.patches.some(p => Object.keys(p.patch).join() === 'status')).toBe(true);
  });
});
