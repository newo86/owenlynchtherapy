import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

type Ctx = { patch: Record<string, unknown>; eqs: unknown[][]; neqs: unknown[][]; nots: unknown[][] };
const state = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  readError: false,
  reads: [] as Array<Record<string, unknown> | null>,
  writes: [] as Array<{ patch: Record<string, unknown>; eqs: unknown[][]; neqs: unknown[][]; nots: unknown[][] }>,
  respond: null as null | ((c: { patch: Record<string, unknown>; eqs: unknown[][] }) => { data: unknown; error: { message: string } | null } | null),
  order: [] as string[],
}));
const remove = vi.hoisted(() => vi.fn());
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/googleSessionEvents', () => ({ removeSessionEvent: remove }));
vi.mock('@/lib/supabase', () => ({
  dbError: String,
  supabaseAdmin: {
    from: () => {
      const c: Ctx = { patch: {}, eqs: [], neqs: [], nots: [] };
      let isWrite = false;
      const result = () => {
        const custom = state.respond?.({ patch: c.patch, eqs: c.eqs });
        return custom ?? { data: [{ id: 's1' }], error: null };
      };
      const b: Record<string, unknown> = {
        select: () => (isWrite ? Promise.resolve(result()) : b),
        maybeSingle: async () => (state.readError ? { data: null, error: { message: 'boom' } } : { data: state.reads.length ? state.reads.shift() : state.row, error: null }),
        update: (p: Record<string, unknown>) => { isWrite = true; c.patch = p; state.writes.push(c); state.order.push('db'); return b; },
        eq: (...a: unknown[]) => { c.eqs.push(a); return b; },
        neq: (...a: unknown[]) => { c.neqs.push(a); return b; },
        not: (...a: unknown[]) => { c.nots.push(a); return b; },
        then: (res: (v: unknown) => unknown) => res(result()),
      };
      return b;
    },
  },
}));

import { POST } from './route';
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/sessions/delete', { method: 'POST', body: JSON.stringify(body) }));
const del = () => call({ session_id: 's1', mistake: true });
const live = () => ({ id: 's1', client_id: 'c1', session_date: '2026-12-04T16:00:00Z', gcal_event_id: 'g1', payment_status: 'unpaid', status: 'scheduled' });
const byId = (w: Ctx) => w.eqs.some(e => e[0] === 'id' && e[1] === 's1');
const sweep = (w: Ctx) => w.eqs.some(e => e[0] === 'client_id');

beforeEach(() => {
  state.row = live(); state.readError = false; state.reads = []; state.writes = []; state.respond = null; state.order = [];
  remove.mockReset(); remove.mockImplementation(async () => { state.order.push('google'); return { ok: true, eventId: 'ev1' }; });
});

describe('delete session (booked by mistake)', () => {
  it('tombstones the target by id, marks deleted_at, wipes the flags, removes only this occurrence from Google', async () => {
    const res = await del();
    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledWith({ gcal_event_id: 'g1', session_date: '2026-12-04T16:00:00Z' });
    const target = state.writes.find(w => byId(w) && w.patch.status === 'cancelled')!;
    expect(target.patch.deleted_at).toBeTruthy();
    const wipe = state.writes.find(w => byId(w) && 'cancellation_notice' in w.patch)!;
    expect(wipe.patch).toMatchObject({ cancelled_by: null, fee_waived_at: null, free_pass_used: false });
  });
  it('the database is written first, Google last', async () => {
    await del();
    expect(state.order[state.order.length - 1]).toBe('google');
  });
  it('every write carries the database paid guard', async () => {
    await del();
    expect(state.writes.length).toBeGreaterThan(0);
    for (const w of state.writes) expect(w.nots).toContainEqual(['payment_status', 'in', '(paid,refunded)']);
  });
  it('a live session: only scheduled, unpaid twins at the same slot are swept, never the target', async () => {
    await del();
    const tw = state.writes.find(sweep)!;
    expect(tw.eqs).toContainEqual(['status', 'scheduled']);
    expect(tw.neqs).toContainEqual(['id', 's1']);
    expect(tw.nots).toContainEqual(['payment_status', 'in', '(paid,refunded)']);
  });
  it('an already-cancelled target: no twin sweep at all', async () => {
    state.row = { ...live(), status: 'cancelled' };
    expect((await del()).status).toBe(200);
    expect(state.writes.some(sweep)).toBe(false);
  });
  it('an already-cancelled target: Google is not touched again', async () => {
    state.row = { ...live(), status: 'cancelled' };
    expect((await del()).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
  });
  it('the older cancel on an already-cancelled row changes nothing, so Google is not touched', async () => {
    state.row = { ...live(), status: 'cancelled' };
    state.respond = () => ({ data: [], error: null });
    expect((await call({ session_id: 's1' })).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
  });
  it('the older cancel that changed this row does tell Google', async () => {
    state.row = { ...live(), status: 'cancelled' };
    state.respond = () => ({ data: [{ id: 's1' }], error: null });
    await call({ session_id: 's1' });
    expect(remove).toHaveBeenCalledTimes(1);
  });
  it('a failed read answers 500 and writes nothing; a missing row answers 404', async () => {
    state.readError = true;
    expect((await del()).status).toBe(500);
    state.readError = false; state.row = null;
    expect((await del()).status).toBe(404);
    expect(state.writes).toHaveLength(0);
    expect(remove).not.toHaveBeenCalled();
  });
  it('a database failure answers 500 and never touches Google', async () => {
    state.respond = ({ patch }) => (patch.status === 'cancelled' ? { data: null, error: { message: 'boom' } } : null);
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
  it('already paid or refunded when read: 409, no writes', async () => {
    for (const payment_status of ['paid', 'refunded']) {
      state.row = { ...live(), payment_status }; state.writes = [];
      const res = await del();
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe('This session is paid. Use Cancelled or missed, or refund it first.');
      expect(state.writes).toHaveLength(0);
    }
    expect(remove).not.toHaveBeenCalled();
  });
  it('paid in the meantime: the guarded update matches nothing, re-read says paid, 409 and Google untouched', async () => {
    state.respond = ({ patch }) => (patch.status === 'cancelled' ? { data: [], error: null } : null);
    state.reads = [live(), { ...live(), payment_status: 'paid' }];
    const res = await del();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/is paid/);
    expect(state.writes.some(sweep)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });
  it('changed in the meantime (not paid): 409 "changed", nothing else done', async () => {
    state.respond = ({ patch }) => (patch.status === 'cancelled' ? { data: [], error: null } : null);
    state.reads = [live(), live()];
    const res = await del();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/changed/);
    expect(remove).not.toHaveBeenCalled();
  });
  it('the older cancel (no mistake flag) does not set deleted_at', async () => {
    expect((await call({ session_id: 's1' })).status).toBe(200);
    expect(state.writes.every(w => !('deleted_at' in w.patch))).toBe(true);
  });
  it('before the migration: retries with the old behaviour (cancelled only), and wipes the other flags one by one', async () => {
    state.respond = ({ patch }) => {
      if ('deleted_at' in patch && 'status' in patch) return { data: null, error: { message: 'column "deleted_at" does not exist' } };
      if ('cancellation_notice' in patch) return { data: null, error: { message: 'column "cancellation_notice" does not exist' } };
      return null;
    };
    expect((await del()).status).toBe(200);
    expect(state.writes.some(w => Object.keys(w.patch).join() === 'status' && byId(w))).toBe(true);
    const single = state.writes.filter(w => Object.keys(w.patch).length === 1 && !('status' in w.patch)).map(w => Object.keys(w.patch)[0]);
    expect(single).toEqual(expect.arrayContaining(['deleted_at', 'cancellation_notice', 'cancelled_by', 'fee_waived_at', 'free_pass_used']));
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
  it('no occurrence matched: 404, not success', async () => {
    remove.mockResolvedValue({ ok: true });
    const res = await call({ gcal_event_id: 'series123', gcal_start: '2026-12-04T16:00:00Z' });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Couldn’t find that event in Google Calendar.');
  });
  it('reports a Google failure and changes nothing else', async () => {
    remove.mockResolvedValue({ ok: false, reason: 'error' });
    expect((await call({ gcal_event_id: 'x', gcal_start: '2026-12-04T16:00:00Z' })).status).toBe(502);
    expect(state.writes).toHaveLength(0);
  });
});
