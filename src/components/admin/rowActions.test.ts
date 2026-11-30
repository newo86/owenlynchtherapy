import { describe, it, expect } from 'vitest';
import { isLowerGroup, sessionActionIds } from './rowActions';
import type { SessionRow } from './types';

const NOW = new Date('2026-11-30T12:00:00Z');
const s = (o: Partial<SessionRow> = {}): SessionRow => ({
  id: 's1', client_id: 'c1', session_date: '2026-12-04T16:00:00Z', session_format: 'in_person', location: null, fee: 8000,
  status: 'scheduled', payment_status: 'unpaid', stripe_payment_link_url: null, receipt_sent_at: null, notes: null, ...o,
});
const all = { canOpen: true, canEdit: true, canRemind: true, now: NOW };

describe('sessionActionIds', () => {
  it('upcoming unpaid session: open, done, paid, remind, edit (not missed: it has not happened)', () => {
    expect(sessionActionIds(s(), all)).toEqual(['open', 'done', 'paid', 'remind', 'edit']);
  });

  it('past unpaid scheduled session also offers Cancelled or missed, below the rest', () => {
    const ids = sessionActionIds(s({ session_date: '2026-11-24T16:00:00Z' }), all);
    expect(ids).toEqual(['open', 'done', 'paid', 'remind', 'missed', 'edit']);
    expect(ids.filter(isLowerGroup)).toEqual(['missed', 'edit']);
  });

  it('paid attended session with no receipt: open, email receipt, no receipt needed, edit', () => {
    expect(sessionActionIds(s({ status: 'attended', payment_status: 'paid', session_date: '2026-11-24T16:00:00Z' }), all))
      .toEqual(['open', 'receipt', 'no_receipt', 'edit']);
  });

  it('no receipt needed disappears once the receipt is sent or cleared', () => {
    const base = { status: 'attended', payment_status: 'paid', session_date: '2026-11-24T16:00:00Z' } as const;
    expect(sessionActionIds(s({ ...base, receipt_sent_at: '2026-11-25T09:00:00Z' }), all)).toEqual(['open', 'receipt', 'edit']);
    expect(sessionActionIds(s({ ...base, receipt_not_needed_at: '2026-11-25T09:00:00Z' }), all)).toEqual(['open', 'receipt', 'edit']);
  });

  it('a cancelled unpaid session offers no payment or reminder', () => {
    expect(sessionActionIds(s({ status: 'cancelled', session_date: '2026-11-24T16:00:00Z' }), all)).toEqual(['open', 'missed', 'edit']);
  });

  it('leaves out open and edit when the row cannot do them, and honours exclude', () => {
    expect(sessionActionIds(s(), { now: NOW })).toEqual(['done', 'paid']);
    expect(sessionActionIds(s(), { ...all, exclude: ['paid'] })).toEqual(['open', 'done', 'remind', 'edit']);
  });

  it('a late cancellation by the client still offers Mark paid; a free or therapist cancellation does not', () => {
    const base = { status: 'cancelled', session_date: '2026-11-24T16:00:00Z' } as const;
    expect(sessionActionIds(s({ ...base, cancellation_notice: 'late', cancelled_by: 'client' }), all)).toContain('paid');
    expect(sessionActionIds(s({ ...base, cancellation_notice: 'early', cancelled_by: 'client' }), all)).not.toContain('paid');
    expect(sessionActionIds(s({ ...base, cancellation_notice: 'late', cancelled_by: 'therapist' }), all)).not.toContain('paid');
  });

  it('a no-show still offers Mark paid', () => {
    expect(sessionActionIds(s({ status: 'no_show', session_date: '2026-11-24T16:00:00Z' }), all)).toContain('paid');
  });
});
