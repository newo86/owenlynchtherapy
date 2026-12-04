// Rooms that differ from the main venue by weekday (practice.config
// venuesByWeekday; none now, there is one address every day), as short phrases for the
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

/** The main in-person address as one line, skipping empty parts (no venue, no
 *  Eircode yet): "124 Baggot Street Lower, Dublin 2". */
export function addressLine(a: { venue?: string; streetAddress: string; addressLocality: string; postalCode?: string }): string {
  return [a.venue, a.streetAddress, a.addressLocality, a.postalCode].map(x => (x ?? '').trim()).filter(Boolean).join(', ');
}

/** The configured main address as one line (public-site copy). */
export const MAIN_ADDRESS_LINE = addressLine(PRACTICE.address);

/** "In person (Dublin 2)": the main address's postal district, from the Eircode
 *  routing key (D02 = Dublin 2) or a "Dublin N" locality, plus (if any) each weekday
 *  room's district. Without a district it falls back to the plain "In person". */
export function inPersonLabel(): string {
  const m = /^D0?(\d{1,2})\b/i.exec(PRACTICE.address.postalCode ?? '');
  const loc = /Dublin\s+0?(\d{1,2})\b/i.exec(PRACTICE.address.addressLocality ?? '');
  const n = m?.[1] ?? loc?.[1];
  const main = n ? `Dublin ${Number(n)}` : '';
  const others = otherVenues().map(v => {
    const d = /Dublin \d+/.exec(v.address)?.[0] ?? v.address;
    return `${d} on ${v.day}`;
  });
  const parts = [main, ...others].filter(Boolean);
  if (parts.length === 0) return 'In person';
  return `In person (${parts[0]}${parts.length > 1 ? `, or ${parts.slice(1).join(', or ')}` : ''})`;
}
