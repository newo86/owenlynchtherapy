// Rooms that differ from the main venue by weekday (practice.config
// venuesByWeekday, e.g. Fridays at Baggot Street), as short phrases for the
// public site. Generated from config so clones stay right; empty when none.
import { PRACTICE } from '@/practice.config';

const DAY_NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

export function otherVenues(): { day: string; address: string }[] {
  const by = (PRACTICE as { venuesByWeekday?: Record<number, string> }).venuesByWeekday ?? {};
  return Object.entries(by).map(([d, address]) => ({ day: DAY_NAMES[Number(d)], address }));
}

/** "on Fridays at 124 Baggot Street Lower, Dublin 2" (several joined with "and"), or "". */
export function otherVenuesPhrase(): string {
  return otherVenues().map(v => `on ${v.day} at ${v.address}`).join(' and ');
}

/** "on Fridays, 124 Baggot Street Lower, Dublin 2", for use inside brackets, or "". */
export function otherVenuesBracket(): string {
  return otherVenues().map(v => `on ${v.day}, ${v.address}`).join('; ');
}

/** "In person (Dublin 1, or Dublin 2 on Fridays)": the main room's postal district from the
 *  Eircode routing key (D01 = Dublin 1), plus each weekday room's district. Without a
 *  district it falls back to the plain "In person". */
export function inPersonLabel(): string {
  const m = /^D0?(\d{1,2})\b/i.exec(PRACTICE.address.postalCode ?? '');
  const main = m ? `Dublin ${Number(m[1])}` : '';
  const others = otherVenues().map(v => {
    const d = /Dublin \d+/.exec(v.address)?.[0] ?? v.address;
    return `${d} on ${v.day}`;
  });
  const parts = [main, ...others].filter(Boolean);
  if (parts.length === 0) return 'In person';
  return `In person (${parts[0]}${parts.length > 1 ? `, or ${parts.slice(1).join(', or ')}` : ''})`;
}
