import { describe, it, expect, vi, beforeEach } from 'vitest';

// Made-up data only. A tiny in-memory stand-in for the sessions/payments tables.
const db = { payment_status: 'unpaid', ledger: [] as unknown[], row: {} as Record<string, unknown>, writes: [] as Array<Record<string, unknown>>, ors: [] as string[], flip: true, statusBlocked: false };

vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => String(e),
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'payments') {
        return { insert: async (row: unknown) => { db.ledger.push(row); return { error: null }; } };
      }
      const state: { patch?: Record<string, unknown>; conds: Record<string, unknown>; select?: boolean } = { conds: {} };
      const q: Record<string, unknown> = {
        select: (cols?: string) => {
          if (state.patch) { state.select = true; return q; }
          void cols;
          return q;
        },
        update: (patch: Record<string, unknown>) => { state.patch = patch; db.writes.push(patch); return q; },
        is: () => q,
        or: (f: string) => { db.ors.push(f); return q; },
        eq: (k: string, v: unknown) => { state.conds[k] = v; return q; },
        single: async () => ({
          data: { id: 's1', client_id: 'c1', status: 'scheduled', fee: 8000, session_format: 'online', payment_status: db.payment_status, receipt_sent_at: null, session_date: '2026-11-24T16:00:00Z', ...db.row, clients: { id: 'c1', full_name: 'Test Client', email: 't@example.com' } },
          error: null,
        }),
        then: (resolve: (v: unknown) => void) => {
          // Only the payment flip is conditional on payment_status.
          if (state.patch && 'payment_status' in state.patch) {
            const ok = db.flip && db.payment_status === state.conds.payment_status;
            if (ok) db.payment_status = 'paid';
            resolve({ data: ok ? [{ id: 's1' }] : [], error: null });
          } else resolve({ data: state.patch && 'status' in state.patch ? (db.statusBlocked ? [] : [{ id: 's1' }]) : null, error: null });
        },
      };
      return q;
    },
  },
}));
vi.mock('@/lib/emailTemplates', () => ({ sessionKind: () => 'online' }));
vi.mock('@/lib/sendReceiptEmail', () => ({ sendReceiptEmail: async () => 'sent' }));

import { closeOutSession } from './closeOutSession';

describe('closeOutSession: paid is recorded once', () => {
  beforeEach(() => { db.payment_status = 'unpaid'; db.ledger = []; db.row = {}; db.writes = []; db.ors = []; db.flip = true; db.statusBlocked = false; });

  it('two simultaneous taps log exactly one ledger row, and both report paid', async () => {
    const [a, b] = await Promise.all([
      closeOutSession('s1', { record_payment: true }),
      closeOutSession('s1', { record_payment: true }),
    ]);
    expect(db.ledger).toHaveLength(1);
    expect(a.ok && a.paid).toBe(true);
    expect(b.ok && b.paid).toBe(true);
  });

  it('stores how they paid on the ledger row, and leaves it out when not given', async () => {
    await closeOutSession('s1', { record_payment: true, paid_via: 'cash' });
    expect(db.ledger[0]).toMatchObject({ method: 'manual', paid_via: 'cash' });
    db.payment_status = 'unpaid'; db.ledger = [];
    await closeOutSession('s1', { record_payment: true });
    expect('paid_via' in (db.ledger[0] as object)).toBe(false);
  });

  it('a refunded session is not reported paid and gets no receipt', async () => {
    db.payment_status = 'refunded';
    const r = await closeOutSession('s1', { record_payment: true, send_receipt: true });
    expect(r.ok && r.paid).toBe(false);
    expect(r.ok && r.receipt_sent).toBe(false);
    expect(db.ledger).toHaveLength(0);
  });
});

describe('closeOutSession: the attended write', () => {
  beforeEach(() => { db.payment_status = 'unpaid'; db.ledger = []; db.row = {}; db.writes = []; db.ors = []; db.flip = true; db.statusBlocked = false; });
  it('409 and nothing more when the status changed under us', async () => {
    db.statusBlocked = true;
    const r = await closeOutSession('s1', { record_payment: true });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.status).toBe(409);
    expect(db.ledger).toHaveLength(0);
  });
});

describe('closeOutSession: sessions that owe no fee', () => {
  beforeEach(() => { db.payment_status = 'unpaid'; db.ledger = []; db.row = {}; db.writes = []; db.ors = []; db.flip = true; db.statusBlocked = false; });

  it.each([
    ['a free cancellation', { status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' }],
    ['cancelled by Owen', { status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'therapist' }],
    ['a waived fee', { status: 'no_show', fee_waived_at: '2026-12-01T10:00:00Z' }],
  ])('409 for %s, nothing written', async (_n, row) => {
    db.row = row;
    const r = await closeOutSession('s1', { record_payment: true });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.status).toBe(409);
    expect(db.writes).toHaveLength(0);
    expect(db.ledger).toHaveLength(0);
  });

  it('the message names a waiver', async () => {
    db.row = { status: 'no_show', fee_waived_at: '2026-12-01T10:00:00Z' };
    const r = await closeOutSession('s1', { record_payment: true });
    expect(!r.ok && r.error).toMatch(/waived/);
  });

  it('a late client cancellation can be paid, and the update carries the late-notice guards', async () => {
    db.row = { status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client', free_pass_used: false };
    const r = await closeOutSession('s1', { record_payment: true });
    expect(r.ok && r.paid).toBe(true);
    expect(db.ors).toContain('cancelled_by.is.null,cancelled_by.neq.therapist');
    expect(db.ors).toContain('free_pass_used.is.null,free_pass_used.eq.false');
  });

  it('a cancellation landing at the same moment: nothing flips, the answer is 409, no ledger row', async () => {
    db.flip = false;
    const r = await closeOutSession('s1', { record_payment: true });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.status).toBe(409);
    expect(db.ledger).toHaveLength(0);
  });
});
