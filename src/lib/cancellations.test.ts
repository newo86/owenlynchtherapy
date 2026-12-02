import { describe, it, expect } from 'vitest';
import { incomeCounts, owesFee, cancelKind, cancelStats, feeState, owedLabel, freePassYear, freePassUsedIn, outcomePatch, receiptKind, isFreeCancellation, promptableStatus, feeCanBePaid, KIND_LABEL, OUTCOME_CHOICES } from './cancellations';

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
    expect(owedLabel(s({ status: 'no_show' }))).toBe('No\u2011show');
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

describe('yearly free pass', () => {
  const pass = s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client', free_pass_used: true });
  it('the choices: free pass sits between late and by_you, with the agreed labels', () => {
    expect(OUTCOME_CHOICES.map(c => c.id)).toEqual(['early', 'late', 'late_free_pass', 'by_you', 'no_show', 'waive']);
    expect(OUTCOME_CHOICES[1].label).toBe('They cancelled within 48 hours (fee due)');
    expect(OUTCOME_CHOICES[2].label).toBe('They cancelled within 48 hours (use their free pass)');
  });
  it('year is the Dublin calendar year', () => {
    expect(freePassYear('2026-06-15T10:00:00Z')).toBe(2026);
    expect(freePassYear('2026-12-31T23:30:00Z')).toBe(2026); // 23:30 in Dublin (GMT)
    expect(freePassYear('2026-12-31T23:30:00-05:00')).toBe(2027); // already 2027 in Dublin
    expect(freePassYear('2026-06-30T23:30:00Z')).toBe(2026);
  });
  it('finds the session that used the pass that year, ignoring the one being changed', () => {
    const list = [
      { id: 'a', session_date: '2025-12-19T16:00:00Z', status: 'cancelled', free_pass_used: true },
      { id: 'b', session_date: '2026-11-13T16:00:00Z', status: 'cancelled', free_pass_used: true },
      { id: 'c', session_date: '2026-11-20T16:00:00Z', status: 'attended', free_pass_used: false },
    ];
    expect(freePassUsedIn(list, 2026)?.id).toBe('b');
    expect(freePassUsedIn(list, 2025)?.id).toBe('a');
    expect(freePassUsedIn(list, 2026, 'b')).toBeNull();
    expect(freePassUsedIn(list, 2027)).toBeNull();
  });
  it('a free-pass session is not owed, not income, has no receipt, no prompt', () => {
    expect(cancelKind(pass)).toBe('free_pass');
    expect(KIND_LABEL.free_pass).toBe('Late cancellation (free pass)');
    expect(owesFee(pass, NOW)).toBe(false);
    expect(owedLabel(pass)).toBeNull();
    expect(feeState(pass)).toBe('waived');
    expect(incomeCounts(pass, 'attended')).toBe(false);
    expect(incomeCounts(pass, 'paid')).toBe(false);
    expect(receiptKind(pass)).toBeNull();
    expect(isFreeCancellation(pass)).toBe(true);
    expect(promptableStatus(pass)).toBe(false);
  });
  it('a late cancellation without the pass still owes', () => {
    const late = { ...pass, free_pass_used: false };
    expect(cancelKind(late)).toBe('late');
    expect(owesFee(late, NOW)).toBe(true);
    expect(receiptKind(late)).toBe('late_cancellation');
  });
  it('patch: free pass sets the flag and no fee; every other outcome gives it back', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    expect(outcomePatch('cancelled', { cancelled_by: 'client', notice: 'late', free_pass: true }, now))
      .toMatchObject({ status: 'cancelled', cancelled_by: 'client', cancellation_notice: 'late', free_pass_used: true, fee_waived_at: now.toISOString() });
    expect(outcomePatch('cancelled', { cancelled_by: 'client', notice: 'late' }, now)).toMatchObject({ free_pass_used: false, fee_waived_at: null });
    expect(outcomePatch('cancelled', { cancelled_by: 'client', notice: 'early' }, now).free_pass_used).toBe(false);
    expect(outcomePatch('cancelled', { cancelled_by: 'therapist' }, now).free_pass_used).toBe(false);
    expect(outcomePatch('no_show', {}, now).free_pass_used).toBe(false);
    // the pass never covers a cancellation by Owen or early notice, even if asked
    expect(outcomePatch('cancelled', { cancelled_by: 'therapist', free_pass: true }, now).free_pass_used).toBe(false);
    expect(outcomePatch('cancelled', { cancelled_by: 'client', notice: 'early', free_pass: true }, now).free_pass_used).toBe(false);
  });
});

describe('deleted (booked by mistake)', () => {
  const gone = s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client', deleted_at: '2026-11-30T10:00:00Z' });
  it('is never a cancellation, a fee, an income line or a prompt', () => {
    expect(cancelKind(gone)).toBeNull();
    expect(owesFee(gone, NOW)).toBe(false);
    expect(incomeCounts(gone, 'attended')).toBe(false);
    expect(promptableStatus(gone)).toBe(false);
    expect(owedLabel(gone)).toBeNull();
  });
  it('only while it is still cancelled: a session that came back to life is not deleted', () => {
    const back = { ...gone, status: 'scheduled' };
    expect(owesFee(back, NOW)).toBe(true);
    expect(cancelKind({ ...gone, status: 'no_show' })).toBe('no_show');
    expect(cancelKind({ ...gone, status: 'attended', cancellation_notice: null })).toBeNull();
    expect(promptableStatus(back)).toBe(true);
    expect(incomeCounts({ ...back, status: 'attended', payment_status: 'paid' }, 'paid')).toBe(true);
  });
  it('recording an outcome or restoring clears the mark', () => {
    expect(outcomePatch('cancelled', { cancelled_by: 'client', notice: 'late' }, NOW).deleted_at).toBeNull();
    expect(outcomePatch('no_show', {}, NOW).deleted_at).toBeNull();
  });
  it('stats ignore it', () => {
    expect(cancelStats([{ s: gone }], '2026', iso => iso.slice(0, 7))).toMatchObject({ late: 0, free: 0, noShow: 0, notRecorded: 0 });
  });
});

describe('feeCanBePaid', () => {
  const base = { status: 'scheduled', cancelled_by: null, cancellation_notice: null, fee_waived_at: null, deleted_at: null, free_pass_used: false };
  it('live sessions and no-shows can be paid', () => {
    expect(feeCanBePaid(base)).toBe(true);
    expect(feeCanBePaid({ ...base, status: 'attended' })).toBe(true);
    expect(feeCanBePaid({ ...base, status: 'no_show' })).toBe(true);
  });
  it('a late client cancellation can be paid, even before the session time', () => {
    expect(feeCanBePaid({ ...base, status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' })).toBe(true);
  });
  it('free cancellations, cancelled by Owen, free pass, waived, deleted and unrecorded cannot', () => {
    expect(feeCanBePaid({ ...base, status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' })).toBe(false);
    expect(feeCanBePaid({ ...base, status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'therapist' })).toBe(false);
    expect(feeCanBePaid({ ...base, status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client', free_pass_used: true })).toBe(false);
    expect(feeCanBePaid({ ...base, status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client', fee_waived_at: '2026-12-01T10:00:00Z' })).toBe(false);
    expect(feeCanBePaid({ ...base, status: 'no_show', fee_waived_at: '2026-12-01T10:00:00Z' })).toBe(false);
    expect(feeCanBePaid({ ...base, status: 'cancelled', deleted_at: '2026-12-01T10:00:00Z' })).toBe(false);
    expect(feeCanBePaid({ ...base, status: 'cancelled' })).toBe(false);
  });
});
