import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// Made-up data only. Paying a session through the edit form follows the same fee rule as mark-paid.
const state = vi.hoisted(() => ({
  existing: {} as Record<string, unknown>,
  writes: [] as Array<{ patch: Record<string, unknown>; ors: string[]; eqs: unknown[][] }>,
  flip: true,
  ledger: 0,
  ors: [] as string[],
}));
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/googleSessionEvents', () => ({
  moveSessionEvent: async () => ({ ok: true }), removeSessionEvent: async () => ({ ok: true }), addSessionEvent: async () => ({ ok: true }),
}));
vi.mock('@/lib/supabase', () => ({
  dbError: String,
  supabaseAdmin: {
    from: (table: string) => {
      const w = { patch: {} as Record<string, unknown>, ors: [] as string[], eqs: [] as unknown[][] };
      let isUpdate = false;
      const b: Record<string, unknown> = {
        select: () => (isUpdate && table === 'sessions' ? Promise.resolve({ data: state.flip ? [{ id: 's1' }] : [], error: null }) : b),
        update: (p: Record<string, unknown>) => { isUpdate = true; w.patch = p; if (table === 'sessions') state.writes.push(w); return b; },
        eq: (...a: unknown[]) => { w.eqs.push(a); return b; },
        is: () => b,
        or: (f: string) => { w.ors.push(f); return b; },
        in: () => b,
        delete: () => b,
        insert: async () => { if (table === 'payments') state.ledger++; return { error: null }; },
        maybeSingle: async () => ({ data: { full_name: 'Test Client', email: 't@example.com' }, error: null }),
        single: async () => ({ data: table === 'sessions' ? state.existing : { is_low_cost: false }, error: null }),
        then: (res: (v: unknown) => unknown) => res({ data: null, error: null }),
      };
      return b;
    },
  },
}));

import { POST } from './route';
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/sessions/update', { method: 'POST', body: JSON.stringify(body) }));
const base = () => ({
  id: 's1', client_id: 'c1', status: 'scheduled', payment_status: 'unpaid', session_format: 'in_person', fee: 8000,
  session_date: '2026-12-08T16:00:00Z', gcal_event_id: null, fee_waived_at: null, deleted_at: null, cancellation_notice: null, cancelled_by: null, free_pass_used: false,
});
const pay = () => call({ session_id: 's1', client_id: 'c1', payment_status: 'paid' });

beforeEach(() => { state.existing = base(); state.writes = []; state.flip = true; state.ledger = 0; });

describe('sessions/update: moving to paid', () => {
  it.each([
    ['a free cancellation', { status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' }],
    ['cancelled by Owen', { status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'therapist' }],
    ['a waived fee', { fee_waived_at: '2026-12-01T10:00:00Z' }],
    ['a deleted session', { status: 'cancelled', deleted_at: '2026-12-01T10:00:00Z' }],
  ])('409 for %s, nothing written', async (_n, o) => {
    state.existing = { ...base(), ...o };
    expect((await pay()).status).toBe(409);
    expect(state.writes).toHaveLength(0);
  });

  it('a late client cancellation can be paid, with the guards on the write', async () => {
    state.existing = { ...base(), status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' };
    expect((await pay()).status).toBe(200);
    expect(state.writes[0].eqs).toContainEqual(['cancellation_notice', 'late']);
    expect(state.writes[0].ors).toContain('cancelled_by.is.null,cancelled_by.neq.therapist');
  });

  it('a change landing at the same moment: nothing written, 409', async () => {
    state.flip = false;
    expect((await pay()).status).toBe(409);
  });

  it('a wrongly cancelled (free) session corrected to attended and paid in one save succeeds, with one ledger row', async () => {
    state.existing = { ...base(), status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' };
    const res = await call({ session_id: 's1', client_id: 'c1', status: 'attended', payment_status: 'paid' });
    expect(res.status).toBe(200);
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].patch).toMatchObject({ status: 'attended', payment_status: 'paid' });
    // the old cancellation conditions are not applied to the write that replaces them
    expect(state.writes[0].eqs).not.toContainEqual(['cancellation_notice', 'late']);
    expect(state.writes[0].ors).toHaveLength(0);
    expect(state.writes[0].eqs).toContainEqual(['status', 'cancelled']);
    expect(state.writes[0].eqs).toContainEqual(['payment_status', 'unpaid']);
    expect(state.ledger).toBe(1);
  });

  it('leaving cancelled clears what the cancellation recorded, so the corrected session is not left waived or free', async () => {
    state.existing = { ...base(), status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client', fee_waived_at: '2026-12-01T10:00:00Z', free_pass_used: true };
    const res = await call({ session_id: 's1', client_id: 'c1', status: 'attended', payment_status: 'paid' });
    expect(res.status).toBe(200);
    expect(state.writes[0].patch).toMatchObject({ fee_waived_at: null, cancelled_by: null, cancellation_notice: null, free_pass_used: false, deleted_at: null });
    expect(state.ledger).toBe(1);
  });

  it('leaving cancelled without paying also clears them', async () => {
    state.existing = { ...base(), status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' };
    await call({ session_id: 's1', client_id: 'c1', status: 'scheduled' });
    expect(state.writes[0].patch).toMatchObject({ fee_waived_at: null, cancelled_by: null, cancellation_notice: null, free_pass_used: false });
  });

  it('a waived no-show still cannot be paid, and the message names the waiver', async () => {
    state.existing = { ...base(), status: 'no_show', fee_waived_at: '2026-12-01T10:00:00Z' };
    const res = await pay();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/waived/);
    expect(state.writes).toHaveLength(0);
  });

  it('a free cancellation that stays cancelled names the cancellation', async () => {
    state.existing = { ...base(), status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' };
    expect((await (await pay()).json()).error).toMatch(/cancelled without a fee/);
  });

  it('a refunded session is refused with the refund message before any write', async () => {
    state.existing = { ...base(), payment_status: 'refunded' };
    const res = await pay();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/refunded/);
    expect(state.writes).toHaveLength(0);
  });

  it('other edits are not held up by the guard', async () => {
    state.existing = { ...base(), status: 'cancelled', cancellation_notice: 'early' };
    expect((await call({ session_id: 's1', client_id: 'c1', notes: 'Test note' })).status).toBe(200);
  });
});
