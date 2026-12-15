import { describe, it, expect } from 'vitest';
import { parseRevolutPdfItems, parseStatementDate, parseEuroCents, type PdfItem } from './revolutPdfStatement';

// Columns (left edges): Date 40, Description 120, Money out 330, Money in 410, Balance 490.
// Amounts are right-aligned under their headers (header width 50, amount width 40).
const tx = (str: string, x: number, y: number, page = 1, width?: number): PdfItem => ({ str, x, y, page, width });
const header = (y: number, page: number): PdfItem[] => [
  tx('Date', 40, y, page, 25), tx('Description', 120, y, page, 60),
  tx('Money out', 330, y, page, 50), tx('Money in', 410, y, page, 50), tx('Balance', 490, y, page, 40),
];
const out = (s: string, y: number, page = 1) => tx(s, 380 - s.length * 5, y, page, s.length * 5);
const inn = (s: string, y: number, page = 1) => tx(s, 460 - s.length * 5, y, page, s.length * 5);
const bal = (s: string, y: number, page = 1) => tx(s, 530 - s.length * 5, y, page, s.length * 5);

const page1: PdfItem[] = [
  tx('Account transactions', 40, 700, 1),
  ...header(680, 1),
  // incoming, wrapped description
  tx('4 Dec 2026', 40, 660), tx('Transfer from AOIFE EXAMPLE', 120, 660), inn('€80.00', 660), bal('€1,280.00', 660),
  tx('Ref: session fee', 120, 648),
  // outgoing
  tx('5 Dec 2026', 40, 620), tx('Card payment to Test Shop', 120, 620), out('€45.50', 620), bal('€1,234.50', 620),
  // incoming with thousands separator, other date format, date split in items
  tx('Dec', 40, 590), tx('6,', 62, 590), tx('2026', 75, 590),
  tx('Payment from TEST CLIENT', 120, 590), inn('€1,200.00', 590), bal('€2,434.50', 590),
  // no amount at all
  tx('7 Dec 2026', 40, 560), tx('Note only', 120, 560),
  // footer far below: must not join
  tx('Report lost or stolen card', 120, 300),
];
const page2: PdfItem[] = [
  ...header(750, 2),
  tx('8 Dec 2026', 40, 730, 2), tx('Transfer from TEST CLIENT', 120, 730, 2), inn('€60.00', 730, 2), bal('€2,494.50', 730, 2),
  tx('9 Dec 2026', 40, 700, 2), tx('Rent', 120, 700, 2), out('€10.00', 700, 2), bal('€2,484.50', 700, 2),
];

describe('parseRevolutPdfItems', () => {
  const txns = parseRevolutPdfItems([...page1, ...page2]);

  it('keeps only Money in rows, across two pages', () => {
    expect(txns.map(t => t.amountCents)).toEqual([8000, 120000, 6000]);
  });
  it('joins wrapped descriptions and ignores footer text', () => {
    expect(txns[0].description).toBe('Transfer from AOIFE EXAMPLE Ref: session fee');
    expect(txns[1].description).toBe('Payment from TEST CLIENT');
  });
  it('reads both date formats, including a split date', () => {
    expect(txns[0].date.getDate()).toBe(4);
    expect(txns[1].date.getMonth()).toBe(11);
    expect(txns[1].date.getDate()).toBe(6);
    expect(txns[2].date.getDate()).toBe(8);
  });
  it('never takes Balance as Money in', () => {
    const only = parseRevolutPdfItems([
      ...header(680, 1),
      tx('4 Dec 2026', 40, 660), tx('Card payment', 120, 660), out('€5.00', 660), bal('€999.00', 660),
    ]);
    expect(only).toEqual([]);
  });
  it('skips a Pending section', () => {
    const r = parseRevolutPdfItems([
      ...header(680, 1),
      tx('4 Dec 2026', 40, 660), tx('Transfer from A', 120, 660), inn('€10.00', 660),
      tx('Pending', 40, 600),
      ...header(580, 1),
      tx('5 Dec 2026', 40, 560), tx('Transfer from B', 120, 560), inn('€20.00', 560),
    ]);
    expect(r.map(t => t.amountCents)).toEqual([1000]);
  });
  it('returns nothing without a header', () => {
    expect(parseRevolutPdfItems([tx('4 Dec 2026', 40, 660), inn('€1.00', 660)])).toEqual([]);
  });
});

describe('helpers', () => {
  it('parses dates', () => {
    expect(parseStatementDate('4 Dec 2026')?.getDate()).toBe(4);
    expect(parseStatementDate('Dec 4, 2026')?.getDate()).toBe(4);
    expect(parseStatementDate('31 Feb 2026')).toBeNull();
    expect(parseStatementDate('hello')).toBeNull();
  });
  it('parses euro amounts', () => {
    expect(parseEuroCents('€1,200.00')).toBe(120000);
    expect(parseEuroCents('€80')).toBe(8000);
    expect(parseEuroCents('£80.00')).toBeNull();
    expect(parseEuroCents('Ref 12')).toBeNull();
  });
});
