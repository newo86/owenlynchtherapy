// Fee rules shared by the client "Fee" change (api/admin/clients/fee) and the
// "Paid a different amount?" option of mark-paid. Money is stored in cents; the
// dashboard enters euros. Pure, so it is easy to test.

import { localDublinToUtcIso, utcToDublinLocal } from './dateUtils';

export const MIN_FEE_EUR = 1;
export const MAX_FEE_EUR = 500;

/** Euros typed or sent by the dashboard -> whole cents. Null when it isn't a
 *  number from €1 to €500 with at most two decimals (so 80, 72.5, "72,50"). */
export function parseEuroAmount(value: unknown): number | null {
  let n: number;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && /^\s*\d+([.,]\d{1,2})?\s*$/.test(value)) n = Number(value.trim().replace(',', '.'));
  else return null;
  if (!Number.isFinite(n) || n < MIN_FEE_EUR || n > MAX_FEE_EUR) return null;
  const cents = Math.round(n * 100);
  if (Math.abs(n * 100 - cents) > 1e-6) return null;
  return cents;
}

/** Start of today in Europe/Dublin, as a UTC ISO string. */
export function startOfDublinToday(now: Date = new Date()): string {
  const ymd = utcToDublinLocal(now.toISOString()).slice(0, 10);
  return localDublinToUtcIso(`${ymd}T00:00`);
}

export interface RepriceCandidate {
  session_date: string;
  status: string;
  payment_status: string | null;
}

/** The one rule for which sessions get a new fee: still scheduled, not paid
 *  (a refunded or paid one is history), and today or later in Dublin. Never
 *  past, cancelled, attended or paid sessions. The route applies the same rule
 *  in its database filter. */
export function shouldReprice(s: RepriceCandidate, fromIso: string): boolean {
  return s.status === 'scheduled'
    && (s.payment_status ?? 'unpaid') === 'unpaid'
    && new Date(s.session_date).getTime() >= new Date(fromIso).getTime();
}

/** How many sessions would change and the date of the last one. */
export function summariseReprice(sessions: RepriceCandidate[], fromIso: string): { count: number; last: string | null } {
  const hit = sessions.filter(s => shouldReprice(s, fromIso)).map(s => s.session_date).sort();
  return { count: hit.length, last: hit.length ? hit[hit.length - 1] : null };
}
