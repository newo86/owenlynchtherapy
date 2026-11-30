import { describe, it, expect } from 'vitest';
import { incomeCounts, owesFee, cancelKind, cancelStats, feeState, owedLabel } from './cancellations';

const NOW = new Date('2026-12-02T12:00:00Z');
const s = (o: Record<string, unknown> = {}) => ({ status: 'attended', payment_status: 'unpaid', session_date: '2026-11-20T16:00:00Z', ...o });

describe('owesFee', () => {
  it('ordinary past unpaid sessions still owe', () => {
    expect(owesFee(s(), NOW)).toBe(true);
    expect(owesFee(s({ status: 'scheduled' }), NOW)).toBe(true);
  });
  it('late cancellations and no-shows owe; free, by you, waived, paid, future do not', () => {
    expect(owesFee(s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }), NOW)).toBe(true);
    expect(owesFee(s({ status: 'no_show' }), NOW)).toBe(true);
    expect(owesFee(s({ status: 'cancelled', cancellation_notice: 'early' }), NOW)).toBe(false);
    expect(owesFee(s({ status: 'cancelled' }), NOW)).toBe(false);
    expect(owesFee(s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'therapist' }), NOW)).toBe(false);
    expect(owesFee(s({ status: 'no_show', fee_waived_at: '2026-11-25T10:00:00Z' }), NOW)).toBe(false);
    expect(owesFee(s({ payment_status: 'paid' }), NOW)).toBe(false);
    expect(owesFee(s({ session_date: '2026-12-09T16:00:00Z' }), NOW)).toBe(false);
  });
});

describe('labels and stats', () => {
  it('names the kind; sessions cancelled the old way are Not recorded', () => {
    expect(cancelKind(s({ status: 'cancelled' }))).toBe('not_recorded');
    expect(cancelKind(s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }))).toBe('late');
    expect(owedLabel(s({ status: 'no_show' }))).toBe('No-show');
    expect(owedLabel(s())).toBeNull();
  });
  it('counts by month and year, and says fee due / paid / not charged', () => {
    const rows = [
      { s: s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }) },
      { s: s({ status: 'cancelled', cancellation_notice: 'early', session_date: '2026-10-03T16:00:00Z' }) },
      { s: s({ status: 'no_show', session_date: '2026-11-03T16:00:00Z' }) },
    ];
    const ym = (iso: string) => iso.slice(0, 7);
    expect(cancelStats(rows, '2026-11', ym)).toMatchObject({ late: 1, free: 0, noShow: 1 });
    expect(cancelStats(rows, '2026', ym)).toMatchObject({ late: 1, free: 1, noShow: 1 });
    expect(feeState(rows[0].s)).toBe('due');
    expect(feeState(rows[1].s)).toBe('waived');
    expect(feeState(s({ status: 'no_show', payment_status: 'paid' }))).toBe('paid');
  });
});

describe('income', () => {
  const late = s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client', payment_status: 'paid' });
  it('a paid late-cancellation or no-show fee is income on both bases', () => {
    expect(incomeCounts(late, 'paid')).toBe(true);
    expect(incomeCounts(late, 'attended')).toBe(true);
    expect(incomeCounts(s({ status: 'no_show', payment_status: 'paid' }), 'paid')).toBe(true);
  });
  it('unpaid cancellations and refunds are not; due fees count as billed', () => {
    expect(incomeCounts(s({ status: 'cancelled', cancellation_notice: 'early' }), 'attended')).toBe(false);
    expect(incomeCounts(s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }), 'paid')).toBe(false);
    expect(incomeCounts(s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }), 'attended')).toBe(true);
    expect(incomeCounts({ ...late, payment_status: 'refunded' }, 'paid')).toBe(false);
  });
});
