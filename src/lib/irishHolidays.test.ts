import { describe, it, expect } from 'vitest';
import { irishPublicHolidays, isIrishPublicHoliday } from './irishHolidays';

describe('Irish public holidays', () => {
  it('2026 matches the official list', () => {
    expect(irishPublicHolidays(2026)).toEqual([
      '2026-01-01', '2026-02-02', '2026-03-17', '2026-04-06', '2026-05-04',
      '2026-06-01', '2026-08-03', '2026-10-26', '2026-12-25', '2026-12-26', '2026-12-28',
    ]);
  });
  it('2027 matches the official list', () => {
    expect(irishPublicHolidays(2027)).toEqual([
      '2027-01-01', '2027-02-01', '2027-03-17', '2027-03-29', '2027-05-03',
      '2027-06-07', '2027-08-02', '2027-10-25', '2027-12-25', '2027-12-26', '2027-12-27', '2027-12-28',
    ]);
  });
  it("St Brigid's Day is 1 Feb when that is a Friday (2030), else the first Monday", () => {
    expect(irishPublicHolidays(2030)).toContain('2030-02-01');
    expect(irishPublicHolidays(2028)).toContain('2028-02-07');
  });
  it('a holiday on a weekend moves to the next free weekday', () => {
    expect(isIrishPublicHoliday('2026-12-28')).toBe(true);
    expect(isIrishPublicHoliday('2027-12-27')).toBe(true);
    expect(isIrishPublicHoliday('2027-12-28')).toBe(true);
    expect(isIrishPublicHoliday('2027-12-29')).toBe(false);
    // 17 Mar 2029 is a Saturday: no day in lieu
    expect(irishPublicHolidays(2029)).not.toContain('2029-03-19');
    // 17 Mar 2024 and 1 Jan 2023 were Sundays: the Monday is off
    expect(irishPublicHolidays(2024)).toContain('2024-03-18');
    expect(irishPublicHolidays(2023)).toContain('2023-01-02');
    // 1 Jan 2022 was a Saturday: no day in lieu
    expect(irishPublicHolidays(2022)).not.toContain('2022-01-03');
    // a weekday holiday gets no substitute
    expect(isIrishPublicHoliday('2026-03-18')).toBe(false);
  });
  it('answers for single dates', () => {
    expect(isIrishPublicHoliday('2026-12-25')).toBe(true);
    expect(isIrishPublicHoliday('2026-12-26')).toBe(true);
    expect(isIrishPublicHoliday('2026-12-01')).toBe(false);
    expect(isIrishPublicHoliday('2026-10-27')).toBe(false);
  });
});
