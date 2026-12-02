import { describe, it, expect } from 'vitest';
import { feeForNewSession, parseEuroAmount, shouldReprice, summariseReprice, startOfDublinToday } from './sessionFee';

describe('parseEuroAmount', () => {
  it('accepts whole euros, as numbers or typed text', () => {
    expect(parseEuroAmount(80)).toBe(8000);
    expect(parseEuroAmount('75')).toBe(7500);
    expect(parseEuroAmount(' 80 ')).toBe(8000);
    expect(parseEuroAmount(1)).toBe(100);
    expect(parseEuroAmount(500)).toBe(50000);
  });
  it('refuses decimals, out of range and non-numbers', () => {
    for (const bad of [0, 0.99, 72.5, '72.50', '72,50', 500.01, 501, -1, 80.123, NaN, Infinity, '', 'abc', '8 0', '1e2', null, undefined, true, {}]) {
      expect(parseEuroAmount(bad)).toBeNull();
    }
  });
});

describe('which sessions get the new fee', () => {
  const from = '2026-12-01T00:00:00.000Z';
  const s = (over: Partial<{ session_date: string; status: string; payment_status: string | null }> = {}) =>
    ({ session_date: '2026-12-08T16:00:00.000Z', status: 'scheduled', payment_status: 'unpaid', ...over });

  it('takes a future scheduled unpaid session, and one later today', () => {
    expect(shouldReprice(s(), from)).toBe(true);
    expect(shouldReprice(s({ session_date: '2026-12-01T18:00:00.000Z' }), from)).toBe(true);
  });
  it('never touches paid, refunded, cancelled, attended or past sessions', () => {
    expect(shouldReprice(s({ payment_status: 'paid' }), from)).toBe(false);
    expect(shouldReprice(s({ payment_status: 'refunded' }), from)).toBe(false);
    expect(shouldReprice(s({ status: 'cancelled' }), from)).toBe(false);
    expect(shouldReprice(s({ status: 'attended' }), from)).toBe(false);
    expect(shouldReprice(s({ session_date: '2026-11-24T16:00:00.000Z' }), from)).toBe(false);
  });
  it('counts and finds the last date', () => {
    const r = summariseReprice([s(), s({ session_date: '2026-12-22T16:00:00.000Z' }), s({ payment_status: 'paid' }), s({ status: 'cancelled' })], from);
    expect(r).toEqual({ count: 2, last: '2026-12-22T16:00:00.000Z' });
    expect(summariseReprice([], from)).toEqual({ count: 0, last: null });
  });
  it('start of today is Dublin midnight (winter and summer)', () => {
    expect(startOfDublinToday(new Date('2026-12-01T10:00:00Z'))).toBe('2026-12-01T00:00:00.000Z');
    expect(startOfDublinToday(new Date('2026-07-01T10:00:00Z'))).toBe('2026-06-30T23:00:00.000Z');
    // 23:30 UTC in summer is already tomorrow in Dublin
    expect(startOfDublinToday(new Date('2026-07-01T23:30:00Z'))).toBe('2026-07-01T23:00:00.000Z');
  });
});

describe('feeForNewSession (series job)', () => {
  it('uses the client\'s current fee, not the old session\'s', () => expect(feeForNewSession(9000, 8000)).toBe(9000));
  it('ignores an odd client fee and keeps the last session\'s', () => {
    expect(feeForNewSession(8050, 8000)).toBe(8000);
    expect(feeForNewSession(800000, 8000)).toBe(8000);
    expect(feeForNewSession(0, 8000)).toBe(8000);
    expect(feeForNewSession(null, 8000)).toBe(8000);
  });
  it('falls back to the template when the client has none', () => {
    expect(feeForNewSession(null, 8000)).toBe(8000);
    expect(feeForNewSession(undefined, 8000)).toBe(8000);
    expect(feeForNewSession(0, 8000)).toBe(8000);
  });
});
