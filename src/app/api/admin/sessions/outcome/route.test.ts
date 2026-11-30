import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  session: null as Record<string, unknown> | null,
  updateResult: { data: [{ id: 'x' }] as unknown, error: null as null | { code?: string; message?: string } },
  patch: null as Record<string, unknown> | null,
  conds: [] as Array<[string, unknown[]]>,
  eqs: [] as unknown[][],
  twinPatch: null as Record<string, unknown> | null,
}));
const remove = vi.hoisted(() => vi.fn());
const from = vi.hoisted(() => vi.fn());
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/googleSessionEvents', () => ({ removeSessionEvent: remove }));
vi.mock('@/lib/supabase', () => ({ dbError: (e: unknown) => String(e), supabaseAdmin: { from } }));

import { POST } from './route';

const ID = '3f1c2a10-1111-4222-8333-444455556666';
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/sessions/outcome', { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => {
  state.session = { id: ID, client_id: 'c1', status: 'scheduled', payment_status: 'unpaid', gcal_event_id: 'g1', session_date: '2026-11-10T16:00:00Z', cancelled_at: null };
  state.updateResult = { data: [{ id: ID }], error: null };
  state.patch = null; state.conds = []; state.eqs = []; state.twinPatch = null;
  remove.mockReset(); remove.mockResolvedValue({ ok: true });
  from.mockReset();
  from.mockImplementation(() => {
    const b: Record<string, unknown> = {};
    b.select = (...a: unknown[]) => {
      if (state.patch) { state.conds.push(['select', a]); return Promise.resolve(state.twinPatch ? { data: [{ id: 'twin' }], error: null } : state.updateResult); }
      return b;
    };
    b.eq = (...a: unknown[]) => { state.eqs.push(a); return b; };
    b.maybeSingle = () => Promise.resolve({ data: state.session, error: null });
    b.update = (p: Record<string, unknown>) => { if (!state.patch) state.patch = p; else state.twinPatch = p; return b; };
    b.neq = (...a: unknown[]) => { state.conds.push(['neq', a]); return b; };
    return b;
  });
});

describe('outcome validation', () => {
  it('400 for bad input; nothing is read', async () => {
    for (const body of [
      {}, { session_id: 'nope', outcome: 'cancelled' }, { session_id: ID, outcome: 'delete' },
      { session_id: ID, outcome: 'cancelled', cancelled_by: 'client' },
      { session_id: ID, outcome: 'cancelled', cancelled_by: 'bank', notice: 'late' },
      { session_id: ID, outcome: 'cancelled', cancelled_by: 'client', notice: 'soon' },
    ]) expect((await call(body)).status).toBe(400);
    expect(from).not.toHaveBeenCalled();
  });
});

describe('outcome rules', () => {
  it('early cancellation by the client: cancelled, fee waived, Google occurrence removed', async () => {
    const res = await call({ session_id: ID, outcome: 'cancelled', cancelled_by: 'client', notice: 'early' });
    expect(res.status).toBe(200);
    expect((await res.json()).calendar).toBe('ok');
    expect(state.patch).toMatchObject({ status: 'cancelled', cancelled_by: 'client', cancellation_notice: 'early' });
    expect(state.patch!.fee_waived_at).toBeTruthy();
    expect(remove).toHaveBeenCalledWith({ gcal_event_id: 'g1', session_date: '2026-11-10T16:00:00Z' });
    expect(state.conds[0]).toEqual(['neq', ['payment_status', 'paid']]);
  });
  it('late cancellation leaves the fee due', async () => {
    await call({ session_id: ID, outcome: 'cancelled', cancelled_by: 'client', notice: 'late' });
    expect(state.patch).toMatchObject({ status: 'cancelled', cancellation_notice: 'late', fee_waived_at: null });
  });
  it('cancelled by you is free', async () => {
    await call({ session_id: ID, outcome: 'cancelled', cancelled_by: 'therapist' });
    expect(state.patch!.fee_waived_at).toBeTruthy();
    expect(state.patch!.cancelled_by).toBe('therapist');
  });
  it('keeps the original cancelled_at and does not remove Google twice', async () => {
    state.session = { ...state.session!, status: 'cancelled', cancelled_at: '2026-11-01T10:00:00Z' };
    await call({ session_id: ID, outcome: 'cancelled', cancelled_by: 'client', notice: 'late' });
    expect(state.patch!.cancelled_at).toBe('2026-11-01T10:00:00Z');
    expect(remove).not.toHaveBeenCalled();
  });
  it('cancels unpaid scheduled twins at the same slot', async () => {
    const res = await call({ session_id: ID, outcome: 'cancelled', cancelled_by: 'therapist' });
    expect(state.twinPatch).toEqual({ status: 'cancelled' });
    expect(state.eqs).toContainEqual(['client_id', 'c1']);
    expect(state.eqs).toContainEqual(['status', 'scheduled']);
    expect((await res.json()).twins).toBe(1);
  });
  it('waive does not touch twins', async () => {
    await call({ session_id: ID, outcome: 'waive' });
    expect(state.twinPatch).toBeNull();
  });
  it('no-show: status only, fee due, Google untouched', async () => {
    await call({ session_id: ID, outcome: 'no_show' });
    expect(state.patch).toMatchObject({ status: 'no_show', fee_waived_at: null });
    expect(remove).not.toHaveBeenCalled();
  });
  it('waive and unwaive only change fee_waived_at', async () => {
    await call({ session_id: ID, outcome: 'waive' });
    expect(Object.keys(state.patch!)).toEqual(['fee_waived_at']);
    expect(state.patch!.fee_waived_at).toBeTruthy();
    state.patch = null;
    await call({ session_id: ID, outcome: 'unwaive' });
    expect(state.patch).toEqual({ fee_waived_at: null });
  });
  it('reports a Google failure but keeps the change', async () => {
    remove.mockResolvedValue({ ok: false, reason: 'error' });
    const res = await call({ session_id: ID, outcome: 'cancelled', cancelled_by: 'therapist' });
    expect(res.status).toBe(200);
    expect((await res.json()).calendar).toBe('failed');
  });
  it('409 and no write for a paid session', async () => {
    state.session = { ...state.session!, payment_status: 'paid' };
    expect((await call({ session_id: ID, outcome: 'no_show' })).status).toBe(409);
    expect(state.patch).toBeNull();
  });
  it('409 when the conditional update changed nothing', async () => {
    state.updateResult = { data: [], error: null };
    expect((await call({ session_id: ID, outcome: 'no_show' })).status).toBe(409);
    expect(remove).not.toHaveBeenCalled();
  });
  it('503 when the columns are missing, and Google is untouched', async () => {
    state.updateResult = { data: null, error: { code: '42703', message: 'column "cancelled_by" does not exist' } };
    const res = await call({ session_id: ID, outcome: 'cancelled', cancelled_by: 'therapist' });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('Needs a one-off database update');
    expect(remove).not.toHaveBeenCalled();
  });
});
