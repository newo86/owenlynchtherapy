import { describe, it, expect } from 'vitest';
import { onStatement } from './statementSessions';

const now = new Date('2026-12-22T12:00:00Z');
const past = '2026-12-15T16:00:00Z';
const future = '2026-12-29T16:00:00Z';
const s = (o: Partial<Parameters<typeof onStatement>[0]> = {}) =>
  ({ status: 'scheduled', payment_status: 'unpaid', session_date: past, ...o });

describe('onStatement', () => {
  it('lists sessions that have started, paid or not, including one starting now', () => {
    expect(onStatement(s(), now)).toBe(true);
    expect(onStatement(s({ status: 'attended', payment_status: 'paid' }), now)).toBe(true);
    expect(onStatement(s({ session_date: now.toISOString() }), now)).toBe(true);
  });

  it('leaves out future bookings unless already paid', () => {
    expect(onStatement(s({ session_date: future }), now)).toBe(false);
    expect(onStatement(s({ session_date: future, payment_status: 'refunded' }), now)).toBe(false);
    expect(onStatement(s({ session_date: future, payment_status: 'paid' }), now)).toBe(true);
  });

  it('keeps missed-session fees', () => {
    expect(onStatement(s({ status: 'no_show' }), now)).toBe(true);
    expect(onStatement(s({ status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }), now)).toBe(true);
  });

  it('leaves out free cancellations and unpaid waived fees', () => {
    expect(onStatement(s({ status: 'cancelled', cancellation_notice: 'early' }), now)).toBe(false);
    expect(onStatement(s({ status: 'cancelled', cancellation_notice: 'late', free_pass_used: true }), now)).toBe(false);
    expect(onStatement(s({ fee_waived_at: past }), now)).toBe(false);
    expect(onStatement(s({ fee_waived_at: past, payment_status: 'paid' }), now)).toBe(true);
  });
});
