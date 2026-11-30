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
