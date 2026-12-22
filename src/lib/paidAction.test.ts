import { describe, it, expect } from 'vitest';
import { defaultPaidAction, receiptFailedText } from './paidAction';

const client = { email: 'aoife@example.com', is_low_cost: false };

describe('defaultPaidAction', () => {
  it('marks paid and emails the receipt by default', () => {
    expect(defaultPaidAction(client, { receipt_sent_at: null })).toEqual({ action: 'paid_receipt', reason: null, canEmail: true });
    expect(defaultPaidAction({ email: 'test@example.com' }, {}).action).toBe('paid_receipt');
  });
  it('low-cost: plain Mark paid, receipt still on offer', () => {
    expect(defaultPaidAction({ ...client, is_low_cost: true }, {})).toEqual({ action: 'paid_only', reason: 'low_cost', canEmail: true });
  });
  it.each([null, '', '   '])('no email (%j): plain Mark paid, no receipt on offer', email => {
    expect(defaultPaidAction({ email, is_low_cost: true }, {})).toEqual({ action: 'paid_only', reason: 'no_email', canEmail: false });
  });
  it('receipt already sent: plain Mark paid, no receipt on offer', () => {
    expect(defaultPaidAction(client, { receipt_sent_at: '2026-12-01T10:00:00Z' }))
      .toEqual({ action: 'paid_only', reason: 'already_sent', canEmail: false });
  });
});

describe('receiptFailedText', () => {
  it('says the payment was recorded and the receipt was not', () => {
    expect(receiptFailedText('emails are switched off.')).toBe('Marked paid. The receipt didn’t send: emails are switched off.');
    expect(receiptFailedText(undefined)).toMatch(/^Marked paid\. The receipt didn’t send: /);
  });
});
