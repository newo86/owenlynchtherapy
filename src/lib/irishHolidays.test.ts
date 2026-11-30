import { describe, it, expect } from 'vitest';
import { irishPublicHolidays, isIrishPublicHoliday } from './irishHolidays';

describe('Irish public holidays', () => {
  it('2026 matches the official list', () => {
    expect(irishPublicHolidays(2026)).toEqual([
      '2026-01-01', '2026-02-02', '2026-03-17', '2026-04-06', '2026-05-04',
      '2026-06-01', '2026-08-03', '2026-10-26', '2026-12-25', '2026-12-26',
    ]);
  });
  it('2027 matches the official list', () => {
    expect(irishPublicHolidays(2027)).toEqual([
      '2027-01-01', '2027-02-01', '2027-03-17', '2027-03-29', '2027-05-03',
      '2027-06-07', '2027-08-02', '2027-10-25', '2027-12-25', '2027-12-26',
    ]);
  });
  it("St Brigid's Day is 1 Feb when that is a Friday (2030), else the first Monday", () => {
    expect(irishPublicHolidays(2030)[1]).toBe('2030-02-01');
    expect(irishPublicHolidays(2028)[1]).toBe('2028-02-07');
  });
  it('answers for single dates', () => {
    expect(isIrishPublicHoliday('2026-12-25')).toBe(true);
    expect(isIrishPublicHoliday('2026-12-26')).toBe(true);
    expect(isIrishPublicHoliday('2026-12-01')).toBe(false);
    expect(isIrishPublicHoliday('2026-10-27')).toBe(false);
  });
});
