import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  session: null as Record<string, unknown> | null,
  updateResult: { data: [{ id: 'x' }] as unknown, error: null as null | { code?: string; message?: string } },
  patch: null as Record<string, unknown> | null,
  conds: [] as Array<[string, unknown[]]>,
  eqs: [] as unknown[][],
  twinPatch: null as Record<string, unknown> | null,
  passRows: [] as unknown[],
  updateQueue: [] as Array<{ data: unknown; error: null | { code?: string; message?: string } }>,
  updates: [] as Record<string, unknown>[],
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
  state.patch = null; state.conds = []; state.eqs = []; state.twinPatch = null; state.passRows = []; state.updateQueue = []; state.updates = [];
  remove.mockReset(); remove.mockResolvedValue({ ok: true });
  from.mockReset();
  from.mockImplementation(() => {
    const b: Record<string, unknown> = {};
    b.select = (...a: unknown[]) => {
      if (state.patch) { state.conds.push(['select', a]); return Promise.resolve(state.twinPatch ? { data: [{ id: 'twin' }], error: null } : (state.updateQueue.shift() ?? state.updateResult)); }
      return b;
    };
    b.eq = (...a: unknown[]) => { state.eqs.push(a); return b; };
    b.maybeSingle = () => Promise.resolve({ data: state.session, error: null });
    b.then = (res: (v: unknown) => unknown) => res({ data: state.passRows, error: null });
    b.update = (p: Record<string, unknown>) => { state.updates.push(p); if (!state.patch) state.patch = p; else state.twinPatch = p; return b; };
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
    expect(state.twinPatch).toMatchObject({ status: 'cancelled' });
    expect(typeof state.twinPatch?.cancelled_at).toBe('string');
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

describe('yearly free pass', () => {
  const pass = { session_id: ID, outcome: 'cancelled', cancelled_by: 'client', notice: 'late', free_pass: true };
  it('uses the pass: cancelled late by the client, flag set, fee waived, no email', async () => {
    const res = await call(pass);
    expect(res.status).toBe(200);
    expect(state.patch).toMatchObject({ status: 'cancelled', cancelled_by: 'client', cancellation_notice: 'late', free_pass_used: true });
    expect(state.patch!.fee_waived_at).toBeTruthy();
    expect(state.conds[0]).toEqual(['neq', ['payment_status', 'paid']]);
  });
  it('409 with a plain message when the pass was used on another session that year; nothing written', async () => {
    state.passRows = [{ id: 'other', session_date: '2026-11-13T16:00:00Z', status: 'cancelled', free_pass_used: true }];
    const res = await call(pass);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('Their free pass for 2026 was already used on Fri, 13 Nov.');
    expect(state.patch).toBeNull();
  });
  it('a pass used last year does not block this year', async () => {
    state.passRows = [{ id: 'old', session_date: '2025-11-14T16:00:00Z', status: 'cancelled', free_pass_used: true }];
    expect((await call(pass)).status).toBe(200);
  });
  it('the same session can be saved again (it is excluded from the check)', async () => {
    state.passRows = [{ id: ID, session_date: '2026-11-10T16:00:00Z', status: 'cancelled', free_pass_used: true }];
    expect((await call(pass)).status).toBe(200);
  });
  it('race: the unique index rejects the second save with the same 409', async () => {
    state.updateResult = { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "sessions_free_pass_once_a_year"' } };
    const res = await call(pass);
    expect(res.status).toBe(409);
    expect(remove).not.toHaveBeenCalled();
  });
  it('400 when asked for a no-show, a cancellation by you, early notice or a non-cancel', async () => {
    for (const body of [
      { session_id: ID, outcome: 'no_show', free_pass: true },
      { session_id: ID, outcome: 'cancelled', cancelled_by: 'therapist', free_pass: true },
      { session_id: ID, outcome: 'cancelled', cancelled_by: 'client', notice: 'early', free_pass: true },
      { session_id: ID, outcome: 'waive', free_pass: true },
    ]) expect((await call(body)).status).toBe(400);
    expect(state.patch).toBeNull();
  });
  it('409 and no write for a paid session', async () => {
    state.session = { ...state.session!, payment_status: 'paid' };
    expect((await call(pass)).status).toBe(409);
    expect(state.patch).toBeNull();
  });
  it('charging the fee gives the pass back', async () => {
    await call({ session_id: ID, outcome: 'cancelled', cancelled_by: 'client', notice: 'late' });
    expect(state.patch).toMatchObject({ free_pass_used: false, fee_waived_at: null });
  });
  it('before the migration: other outcomes retry without the new column', async () => {
    const missing = { code: '42703', message: 'column "free_pass_used" of relation "sessions" does not exist' };
    state.updateQueue = [{ data: null, error: missing }, { data: [{ id: ID }], error: null }];
    const res = await call({ session_id: ID, outcome: 'no_show' });
    expect(res.status).toBe(200);
    expect(state.updates[0]).toHaveProperty('free_pass_used', false);
    expect(state.updates[1]).not.toHaveProperty('free_pass_used');
  });
});

describe('outcome clears a stale deleted mark', () => {
  it('a recorded cancellation or no-show also sets deleted_at null; waive does not touch it', async () => {
    await call({ session_id: ID, outcome: 'no_show' });
    expect(state.patch).toMatchObject({ deleted_at: null });
    state.patch = null;
    await call({ session_id: ID, outcome: 'waive' });
    expect(state.patch).toEqual({ fee_waived_at: expect.any(String) });
  });
  it('before the deleted_at migration the write is retried without it', async () => {
    state.updateQueue = [{ data: null, error: { message: 'column "deleted_at" of relation "sessions" does not exist' } }, { data: [{ id: ID }], error: null }];
    const res = await call({ session_id: ID, outcome: 'no_show' });
    expect(res.status).toBe(200);
    expect(state.updates[state.updates.length - 1]).not.toHaveProperty('deleted_at');
  });
});
