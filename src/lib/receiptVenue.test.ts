import { describe, it, expect } from 'vitest';
import { buildReceiptHtml, buildReminderHtml, inPersonAddressFor } from './emailTemplates';

// Made-up client. 24 Nov 2026 is a Tuesday, 27 Nov 2026 a Friday (Dublin = UTC+0 in winter).
const receipt = (iso: string) => buildReceiptHtml({
  firstName: 'Aoife', fullName: 'Aoife Example', date: 'x', time: 'y', feeEuros: 80,
  sessionFormat: 'in_person', inPersonAddress: inPersonAddressFor(iso),
});

describe('receipt venue', () => {
  it('Monday and Friday sessions both show exactly the one address', () => {
    for (const iso of ['2026-11-23T16:00:00Z', '2026-11-27T16:00:00Z']) {   // Mon, Fri
      expect(inPersonAddressFor(iso)).toBe('124 Baggot Street Lower, Dublin 2, D02 FT67');
      const html = receipt(iso);
      expect(html).toContain('In Person &mdash; 124 Baggot Street Lower, Dublin 2, D02 FT67');
      expect(html).not.toContain('Capel');
      expect(html).not.toContain('Insight Matters');
    }
  });
  it('the reminder shows exactly the one address too', () => {
    for (const iso of ['2026-11-23T16:00:00Z', '2026-11-27T16:00:00Z']) {
      const html = buildReminderHtml({
        firstName: 'Aoife', time: '4:00 pm', dayPhrase: 'today', kind: 'in_person', sessionFormat: 'in_person',
        paymentUrl: null, alreadyPaid: true, address: inPersonAddressFor(iso),
      } as Parameters<typeof buildReminderHtml>[0]);
      expect(html).toContain('124 Baggot Street Lower, Dublin 2, D02 FT67</strong>');
      expect(html).not.toContain('Capel');
    }
  });
  it('a Tuesday in-person session shows the same address', () => {
    expect(receipt('2026-11-24T16:00:00Z')).toContain('124 Baggot Street Lower, Dublin 2, D02 FT67');
  });
});
