import { describe, it, expect } from 'vitest';
import { paymentDaysAfterSession, scorePair, looksLikePersonTransfer } from './statementMatch';

const days = (pay: string, session: string) => paymentDaysAfterSession(new Date(pay), session);

describe('statement payment ↔ session window', () => {
  it('never pairs an old payment with a session months later, even by name', () => {
    const d = days('2026-03-31T12:00:00Z', '2027-01-08T16:00:00Z');
    expect(scorePair(d, true)).toMatchObject({ allowed: false, score: 0, confident: false });
  });
  it('never pairs a payment with a session months earlier', () => {
    expect(scorePair(days('2026-06-05', '2026-01-09'), true).allowed).toBe(false);
  });
  it('is confident for the name and a payment a few days after the session', () => {
    expect(scorePair(days('2026-12-07', '2026-12-04T19:00:00Z'), true).confident).toBe(true);
  });
  it('allows paying a few days ahead, but not confidently beyond 2 days', () => {
    const r = scorePair(days('2026-12-01', '2026-12-05T15:00:00Z'), true);
    expect(r.allowed).toBe(true);
    expect(r.confident).toBe(false);
  });
  it('a late payment (5 weeks) is offered to check, not pre-ticked', () => {
    const r = scorePair(days('2026-11-10', '2026-10-06T17:00:00Z'), true);
    expect(r).toMatchObject({ allowed: true, confident: false });
    expect(r.score).toBe(2);
  });
  it('never matches without the name, even on the same day (another client paying)', () => {
    expect(scorePair(days('2026-12-07', '2026-12-07T16:00:00Z'), false)).toMatchObject({ allowed: false, score: 0, confident: false });
  });
  it('lists transfers from people, not top-ups or withdrawals', () => {
    expect(looksLikePersonTransfer('Transfer from SAM TESTER Reference: Ther')).toBe(true);
    expect(looksLikePersonTransfer('Apple Pay top-up by *1234')).toBe(false);
    expect(looksLikePersonTransfer('Pocket Withdrawal')).toBe(false);
  });
});
