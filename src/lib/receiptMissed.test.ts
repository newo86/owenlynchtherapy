import { describe, it, expect, vi, beforeEach } from 'vitest';

// Receipts for missed sessions say what they are; normal receipts are unchanged.
// Made-up client only.
const send = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase', () => {
  const u: Record<string, unknown> = {};
  Object.assign(u, { eq: () => u, is: () => u, select: async () => ({ data: [{ id: 's1' }], error: null }), then: (r: (v: unknown) => void) => r({ error: null }) });
  return { dbError: (e: unknown) => e, supabaseAdmin: { from: () => ({ update: () => u }) } };
});
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send } }) }));

import { sendReceiptEmail } from './sendReceiptEmail';
import { buildReceiptHtml } from './emailTemplates';
import { receiptKind, isFreeCancellation, missedReceiptLine } from './cancellations';
import { needsReceipt } from './receiptNotNeeded';

const base = { id: 's1', fee: 8000, session_date: '2026-11-10T18:00:00Z', session_format: 'in_person' };
const client = { full_name: 'Test Client', email: 'test.client@example.com' };

beforeEach(() => { send.mockReset(); send.mockResolvedValue({ error: null }); process.env.EMAILS_ENABLED = 'true'; });

describe('receipt wording', () => {
  it('a normal receipt is unchanged', async () => {
    await sendReceiptEmail({ ...base, status: 'attended' }, client);
    const m = send.mock.calls[0][0];
    expect(m.subject).toMatch(/^Receipt — Psychotherapy Session with /);
    expect(m.html).toContain('Psychotherapy Session (');
    expect(m.html).toContain('>Format<');
    expect(m.html).toContain('See you at your next session.');
    // Passing the new option as undefined changes nothing.
    const input = { firstName: 'Test', fullName: 'Test Client', date: 'Tuesday, 10 November 2026', time: '6:00 pm', feeEuros: 80, sessionFormat: 'in_person' };
    expect(buildReceiptHtml({ ...input, missedKind: undefined })).toBe(buildReceiptHtml(input));
  });
  it('a late cancellation fee says so, in the subject and the line', async () => {
    await sendReceiptEmail({ ...base, status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' }, client);
    const m = send.mock.calls[0][0];
    expect(m.subject).toMatch(/^Receipt from .+: late cancellation fee$/);
    expect(m.html).toContain('>Late cancellation fee</td>');
    expect(m.html).toContain('Tuesday 10 November 2026 at 6:00 pm');
    expect(m.html).toContain('Thank you, and take care.');
    expect(m.html).not.toContain('See you at your next session');
    expect(m.html).not.toContain('Psychotherapy Session (');
    expect(m.html).not.toContain('>Format<');
  });
  it('a no-show fee says so', async () => {
    await sendReceiptEmail({ ...base, status: 'no_show' }, client);
    const m = send.mock.calls[0][0];
    expect(m.subject).toMatch(/^Receipt from .+: missed session fee$/);
    expect(m.html).toContain('>Missed session fee</td>');
  });
});

describe('who gets a receipt', () => {
  it('free cancellations never; paid late cancellations and no-shows do', () => {
    const paid = { payment_status: 'paid', receipt_sent_at: null };
    expect(needsReceipt({ ...paid, status: 'cancelled', cancellation_notice: 'early' })).toBe(false);
    expect(needsReceipt({ ...paid, status: 'cancelled' })).toBe(false);
    expect(needsReceipt({ ...paid, status: 'cancelled', cancellation_notice: 'late', cancelled_by: 'client' })).toBe(true);
    expect(needsReceipt({ ...paid, status: 'no_show' })).toBe(true);
    expect(isFreeCancellation({ status: 'cancelled', cancellation_notice: 'early' })).toBe(true);
    expect(receiptKind({ status: 'attended' })).toBeNull();
    expect(missedReceiptLine('no_show')).toBe('Missed session fee');
  });
});
