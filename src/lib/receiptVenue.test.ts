import { describe, it, expect } from 'vitest';
import { buildReceiptHtml, buildReminderHtml, inPersonAddressFor } from './emailTemplates';

// Made-up client. 24 Nov 2026 is a Tuesday, 27 Nov 2026 a Friday (Dublin = UTC+0 in winter).
const receipt = (iso: string) => buildReceiptHtml({
  firstName: 'Aoife', fullName: 'Aoife Example', date: 'x', time: 'y', feeEuros: 80,
  sessionFormat: 'in_person', inPersonAddress: inPersonAddressFor(iso),
});

const NEW = '124 Baggot Street Lower, Dublin 2, D02 FT67';
const reminder = (iso: string) => buildReminderHtml({
  firstName: 'Aoife', time: '4:00 pm', dayPhrase: 'today', kind: 'in_person', sessionFormat: 'in_person',
  paymentUrl: null, alreadyPaid: true, address: inPersonAddressFor(iso),
} as Parameters<typeof buildReminderHtml>[0]);

describe('receipt venue', () => {
  it('a Monday 24 Nov receipt keeps Capel Street (where the session was)', () => {
    const html = receipt('2026-11-23T16:00:00Z');
    expect(html).toContain('Insight Matters, 106 Capel Street, Dublin, D01 WY40');
    expect(html).not.toContain('Baggot');
  });
  it('a Friday 4 Dec receipt shows Baggot Street as clients were told then', () => {
    const html = receipt('2026-12-04T16:00:00Z');
    expect(html).toContain('In Person &mdash; 124 Baggot Street Lower, Dublin 2<');
    expect(html).not.toContain('Capel');
  });
  it('a Tuesday 1 Dec session is still Capel Street', () => {
    expect(inPersonAddressFor('2026-12-01T17:00:00Z')).toContain('Capel Street');
  });
  it('from Monday 7 Dec the receipt and reminder show the full new address', () => {
    for (const iso of ['2026-12-07T16:00:00Z', '2026-12-11T16:00:00Z', '2027-03-02T16:00:00Z']) {
      expect(inPersonAddressFor(iso)).toBe(NEW);
      expect(receipt(iso)).toContain(`In Person &mdash; ${NEW}`);
      const r = reminder(iso);
      expect(r).toContain(`${NEW}</strong>`);
      expect(r).not.toContain('Capel');
    }
  });
});
