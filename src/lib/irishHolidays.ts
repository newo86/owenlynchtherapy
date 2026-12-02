// Irish public holidays, so the free-time finder never offers one as a free
// slot. Pure (no clock, no network). Works out each year from the rules and is
// checked in the tests against the official 2026 and 2027 lists.
//
//  - New Year's Day (1 Jan), St Patrick's Day (17 Mar), Christmas Day (25 Dec),
//    St Stephen's Day (26 Dec): the date itself.
//  - St Brigid's Day: the first Monday in February, or 1 February when that is a Friday.
//  - Easter Monday; May and June bank holidays (first Monday); August bank
//    holiday (first Monday); October bank holiday (last Monday).
//
//  - Substitute days: when 1 Jan, 17 Mar, 25 Dec or 26 Dec falls on a weekend, the
//    next weekday that is not already a holiday is a holiday too (2026: Mon 28 Dec;
//    2027: Mon 27 and Tue 28 Dec).
//
// Dates are Dublin calendar dates, "YYYY-MM-DD".

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** The weekday (0 = Sunday) of a calendar date. */
const weekday = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();

/** First Monday on or after `day` of that month. */
function firstMonday(y: number, m: number): number {
  const dow = weekday(y, m, 1);
  return 1 + ((8 - dow) % 7);
}

function lastMonday(y: number, m: number): number {
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return last - ((weekday(y, m, last) + 6) % 7);
}

/** Easter Sunday (Gregorian), as [month, day]. */
function easter(y: number): [number, number] {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return [month, day];
}

/** Every Irish public holiday in a year, "YYYY-MM-DD", in date order. */
export function irishPublicHolidays(year: number): string[] {
  const [em, ed] = easter(year);
  const easterMonday = new Date(Date.UTC(year, em - 1, ed + 1));
  const brigid = weekday(year, 2, 1) === 5 ? 1 : firstMonday(year, 2);
  const days = [
    ymd(year, 1, 1),
    ymd(year, 2, brigid),
    ymd(year, 3, 17),
    ymd(easterMonday.getUTCFullYear(), easterMonday.getUTCMonth() + 1, easterMonday.getUTCDate()),
    ymd(year, 5, firstMonday(year, 5)),
    ymd(year, 6, firstMonday(year, 6)),
    ymd(year, 8, firstMonday(year, 8)),
    ymd(year, 10, lastMonday(year, 10)),
    ymd(year, 12, 25),
    ymd(year, 12, 26),
  ];
  const set = new Set(days);
  // Substitute days: 1 Jan and 17 Mar only when they fall on a Sunday (no day
  // in lieu for a Saturday, e.g. 17 Mar 2018); 25 and 26 Dec on any weekend.
  for (const [m, d] of [[1, 1], [3, 17], [12, 25], [12, 26]] as const) {
    const dow = weekday(year, m, d);
    const christmas = m === 12;
    if (christmas ? (dow !== 0 && dow !== 6) : dow !== 0) continue;
    let n = d + 1;
    for (;;) {
      const next = new Date(Date.UTC(year, m - 1, n));
      const key = ymd(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
      const w = next.getUTCDay();
      if (w !== 0 && w !== 6 && !set.has(key)) { set.add(key); break; }
      n++;
    }
  }
  return [...set].sort();
}

const cache = new Map<number, Set<string>>();

/** Is this Dublin calendar date ("YYYY-MM-DD") an Irish public holiday? */
export function isIrishPublicHoliday(date: string): boolean {
  const year = Number(date.slice(0, 4));
  if (!Number.isFinite(year)) return false;
  let set = cache.get(year);
  if (!set) { set = new Set(irishPublicHolidays(year)); cache.set(year, set); }
  return set.has(date);
}
