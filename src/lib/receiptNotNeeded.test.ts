import { describe, it, expect } from 'vitest';
import { needsReceipt, olderThan, clearOlderConfirm, isMissingColumn } from './receiptNotNeeded';

const base = { status: 'attended', payment_status: 'paid', receipt_sent_at: null };

describe('needsReceipt', () => {
  it('is paid, not sent, not cleared; a missing column counts as not cleared', () => {
    expect(needsReceipt(base)).toBe(true);
    expect(needsReceipt({ ...base, receipt_not_needed_at: null })).toBe(true);
    expect(needsReceipt({ ...base, receipt_not_needed_at: '2026-11-01T10:00:00Z' })).toBe(false);
    expect(needsReceipt({ ...base, receipt_sent_at: '2026-11-01T10:00:00Z' })).toBe(false);
    expect(needsReceipt({ ...base, payment_status: 'unpaid' })).toBe(false);
    expect(needsReceipt({ ...base, status: 'cancelled' })).toBe(false);
  });
});

describe('older than 30 days', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  it('splits on 30 days', () => {
    expect(olderThan('2026-10-31T12:00:00Z', now)).toBe(false);
    expect(olderThan('2026-10-30T12:00:00Z', now)).toBe(true);
  });
  it('words the confirm with the exact number and date', () => {
    expect(clearOlderConfirm(12, now)).toBe('Clear 12 receipts from before 31 Oct? They stay paid; nothing is emailed.');
    expect(clearOlderConfirm(1, now)).toContain('Clear 1 receipt from');
  });
});

describe('isMissingColumn', () => {
  it('recognises both Postgres and PostgREST', () => {
    expect(isMissingColumn({ code: '42703', message: 'column "receipt_not_needed_at" of relation "sessions" does not exist' })).toBe(true);
    expect(isMissingColumn({ code: 'PGRST204', message: "Could not find the 'fee_waived_at' column of 'sessions' in the schema cache" })).toBe(true);
    // some other missing column is not ours
    expect(isMissingColumn({ code: '42703', message: 'column "foo" does not exist' })).toBe(false);
    expect(isMissingColumn({ code: '23505', message: 'duplicate' })).toBe(false);
    expect(isMissingColumn(null)).toBe(false);
  });
});
