import { describe, it, expect } from 'vitest';
import { cancelledYearLine, moneySummary } from './moneySummary';
import type { ClientRow, SessionRow } from './types';

// Made-up client. "Now" is Wednesday 2 Dec 2026.
const NOW = new Date('2026-12-02T12:00:00Z');
const d = (day: number) => `2026-11-${String(day).padStart(2, '0')}T16:00:00Z`;
const sess = (id: string, o: Partial<SessionRow>): SessionRow => ({
  id, client_id: 'c1', session_date: d(10), session_format: 'in_person', location: null, fee: 8000,
  status: 'attended', payment_status: 'unpaid', stripe_payment_link_url: null, receipt_sent_at: null, notes: null, ...o,
});
const client = (sessions: SessionRow[]): ClientRow => ({
  id: 'c1', full_name: 'Aoife Example', email: 'aoife@example.com', phone: null, date_of_birth: null,
  emergency_contact_name: null, emergency_contact_phone: null, gp_name: null, gp_phone: null,
  session_fee: 8000, status: 'active', created_at: d(1), sessions,
});

describe('moneySummary: cancelled and missed', () => {
  const c = client([
    sess('plain', { session_date: d(3) }),
    sess('late', { session_date: d(5), status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }),
    sess('early', { session_date: d(6), status: 'cancelled', cancellation_notice: 'early', cancelled_by: 'client' }),
    sess('old', { session_date: d(7), status: 'cancelled' }),
    sess('noshow', { session_date: d(8), status: 'no_show' }),
    sess('waived', { session_date: d(9), status: 'no_show', fee_waived_at: d(10) }),
  ]);
  const m = moneySummary([c], NOW);
  it('Not paid yet: ordinary, late cancellation and no-show; not free, old-style or waived', () => {
    expect(m.unpaid.map(r => r.s.id).sort()).toEqual(['late', 'noshow', 'plain']);
    expect(m.unpaidCents).toBe(24000);
  });
  it('tracks every cancelled or missed session with a type and fee state', () => {
    expect(m.missed.map(r => [r.s.id, r.kind, r.fee])).toEqual([
      ['waived', 'no_show', 'waived'], ['noshow', 'no_show', 'due'], ['old', 'not_recorded', 'waived'],
      ['early', 'free', 'waived'], ['late', 'late', 'due'],
    ]);
    expect(m.missedYear).toMatchObject({ late: 1, free: 1, noShow: 2, notRecorded: 1 });
  });
  it('a paid late cancellation counts as paid this month', () => {
    const paid = moneySummary([client([sess('p', { session_date: d(5), status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client', payment_status: 'paid' })])], new Date('2026-11-20T12:00:00Z'));
    expect(paid.paidNow.map(r => r.s.id)).toEqual(['p']);
    expect(paid.paidCents).toBe(8000);
  });
});

describe('cancelledYearLine', () => {
  it('lists what there is and leaves out zeros, with a non-breaking hyphen', () => {
    expect(cancelledYearLine({ late: 2, free: 2, byYou: 1, noShow: 1, notRecorded: 0 })).toBe('Cancelled this year: 2 late, 2 in time, 1 by you · 1\u00a0no\u2011show');
    expect(cancelledYearLine({ late: 0, free: 3, byYou: 0, noShow: 2, notRecorded: 1 })).toBe('Cancelled this year: 3 in time · 2\u00a0no\u2011shows');
  });
  it('says so when there is nothing', () => {
    expect(cancelledYearLine({ late: 0, free: 0, byYou: 0, noShow: 0, notRecorded: 0 })).toBe('Cancelled this year: none');
  });
});
