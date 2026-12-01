import { checkTime, type OpeningHours } from './freeSlots';
import type { CheckInput } from './useFreeTimes';
import type { ClientRow } from './types';
import { dedupeSessions } from './api';
import { utcToDublinLocal } from '@/lib/dateUtils';

/**
 * "Suggested change": a way to free one more hour every week.
 *
 * Two clients who both come every 2 weeks, on the same weekday, at different
 * times, on opposite weeks, can share one hour. Moving one of them into the
 * other's hour frees their old hour every week. This only suggests: it reads
 * the diary and writes nothing. Owen asks the client first and makes the move
 * himself.
 *
 * Checked before suggesting:
 *  - both clients have their next sessions exactly 14 days apart at one time;
 *  - the new time is inside working hours and free on every one of the moved
 *    client's coming dates (sessions and Google events both count);
 *  - the old time is then free on the other weeks too, so it really becomes
 *    free every week.
 */

export interface Suggestion {
  /** Stable id, for "Not now". */
  key: string;
  weekday: string;            // "Friday"
  /** The client to move, and their next session (to open it). */
  move: { clientId: string; name: string; nextSessionId: string; from: string; to: string; startYmd: string };
  /** Who they would share the hour with. */
  partner: { name: string };
  /** The hour that becomes free every week. */
  freed: string;
}

interface Fortnightly {
  c: ClientRow;
  weekday: string;
  time: string;               // "HH:MM" Dublin
  dates: string[];            // coming "YYYY-MM-DD" dates, 14 days apart
  nextSessionId: string;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number) => String(n).padStart(2, '0');
const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + (m || 0); };
const dayNo = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86_400_000; };
const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};
const weekdayOf = (ymd: string) => DAY_NAMES[((dayNo(ymd) % 7) + 11) % 7];   // 1 Jan 1970 was a Thursday

/** A client whose next sessions run every 14 days at one weekday and time. */
function fortnightlyOf(c: ClientRow, nowMs: number): Fortnightly | null {
  if (c.status === 'completed') return null;
  const coming = dedupeSessions(c.sessions)
    .filter(s => s.status !== 'cancelled' && new Date(s.session_date).getTime() > nowMs)
    .sort((a, b) => new Date(a.session_date).getTime() - new Date(b.session_date).getTime())
    .slice(0, 3);
  if (coming.length < 2) return null;
  const locals = coming.map(s => utcToDublinLocal(s.session_date));
  const time = locals[0].slice(11, 16);
  const dates = locals.map(l => l.slice(0, 10));
  for (let i = 0; i < locals.length; i++) {
    if (locals[i].slice(11, 16) !== time) return null;
    if (i > 0 && dayNo(dates[i]) - dayNo(dates[i - 1]) !== 14) return null;
  }
  return { c, weekday: weekdayOf(dates[0]), time, dates, nextSessionId: coming[0].id };
}

export function suggestChange(clients: ClientRow[], hours: OpeningHours[], check: CheckInput | null): Suggestion | null {
  if (!check) return null;
  const nowMs = check.now.getTime();
  const list = clients.map(c => fortnightlyOf(c, nowMs)).filter((x): x is Fortnightly => x !== null);
  const known = (ymd: string) => ymd < utcToDublinLocal(check.knownUntil.toISOString()).slice(0, 10);

  const inHours = (weekday: string, time: string) => hours.some(h =>
    h.dayOfWeek === weekday && toMin(time) >= toMin(h.opens) && toMin(time) + check.sessionMinutes <= toMin(h.closes));

  const found: Suggestion[] = [];
  for (const mover of list) {
    for (const stay of list) {
      if (mover === stay || mover.weekday !== stay.weekday || mover.time === stay.time) continue;
      // Opposite weeks: their dates are 7 days apart (mod 14).
      if (((dayNo(mover.dates[0]) - dayNo(stay.dates[0])) % 14 + 14) % 14 !== 7) continue;
      if (!inHours(mover.weekday, stay.time)) continue;
      // The mover's coming dates (two more fortnights past what's booked), all
      // free at the new time. Weeks the calendar doesn't cover yet aren't assumed free.
      const moverDates = [mover.dates[0], addDays(mover.dates[0], 14), addDays(mover.dates[0], 28)].filter(known);
      if (moverDates.length < 2) continue;
      if (!moverDates.every(d => checkTime(`${d}T${stay.time}`, check) !== null)) continue;
      // The old time must be free on the partner's weeks, so it frees every week.
      const stayDates = [stay.dates[0], addDays(stay.dates[0], 14)].filter(known);
      if (stayDates.length < 2) continue;
      if (!stayDates.every(d => checkTime(`${d}T${mover.time}`, check) !== null)) continue;
      found.push({
        key: `${mover.c.id}:${mover.time}>${stay.time}`,
        weekday: mover.weekday,
        move: { clientId: mover.c.id, name: mover.c.full_name, nextSessionId: mover.nextSessionId, from: mover.time, to: stay.time, startYmd: mover.dates[0] },
        partner: { name: stay.c.full_name },
        freed: mover.time,
      });
    }
  }
  // Prefer moving someone earlier (Owen's days finish sooner), then the soonest change.
  found.sort((a, b) =>
    Number(toMin(b.move.from) > toMin(b.move.to)) - Number(toMin(a.move.from) > toMin(a.move.to))
    || a.move.startYmd.localeCompare(b.move.startYmd));
  return found[0] ?? null;
}
