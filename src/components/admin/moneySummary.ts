// What the Money screens show (desktop page and phone sub-page): this month's
// paid total, what is still unpaid, and how people paid. Pure, so both layouts
// agree and it is tested.
import { cancelKind, owesFee, type CancelStats, cancelStats, feeState, type CancelKind } from '@/lib/cancellations';
import { dedupeSessions } from './api';
import { dublinYmd } from './desktopToday';
import { paidByMethod } from './paymentMethods';
import type { ClientRow, SessionRow } from './types';

/** Sessions before this date predate proper payment tracking (as in Revenue). */
export const OUTSTANDING_FLOOR = new Date('2026-06-01');

export interface MoneySummary {
  paidNow: Array<{ s: SessionRow; c: ClientRow }>;
  paidCents: number;
  /** Past, unpaid, still owed (not waived; late cancellations and no-shows count); newest first. */
  unpaid: Array<{ s: SessionRow; c: ClientRow }>;
  unpaidCents: number;
  methods: ReturnType<typeof paidByMethod>;
  /** Cancelled and missed sessions, newest first, for the tracking group. */
  missed: Array<{ s: SessionRow; c: ClientRow; kind: CancelKind; fee: 'paid' | 'waived' | 'due' }>;
  missedMonth: CancelStats;
  missedYear: CancelStats;
}

export function moneySummary(clients: ClientRow[], now: Date): MoneySummary {
  const thisMonth = dublinYmd(now.toISOString()).slice(0, 7);
  const every: Array<{ s: SessionRow; c: ClientRow }> = [];
  for (const c of clients) for (const s of dedupeSessions(c.sessions)) every.push({ s, c });

  const paidNow = every.filter(({ s }) => s.payment_status === 'paid' && dublinYmd(s.session_date).slice(0, 7) === thisMonth);
  const unpaid = every
    .filter(({ s }) => owesFee(s, now) && new Date(s.session_date) >= OUTSTANDING_FLOOR)
    .sort((a, b) => new Date(b.s.session_date).getTime() - new Date(a.s.session_date).getTime());
  const missed = every
    .filter(({ s }) => new Date(s.session_date) <= now || s.status === 'cancelled')
    .map(({ s, c }) => ({ s, c, kind: cancelKind(s) as CancelKind, fee: feeState(s) }))
    .filter(r => r.kind !== null)
    .sort((a, b) => new Date(b.s.session_date).getTime() - new Date(a.s.session_date).getTime());
  const ym = (iso: string) => dublinYmd(iso).slice(0, 7);
  return {
    missed,
    missedMonth: cancelStats(missed, thisMonth, ym),
    missedYear: cancelStats(missed, thisMonth.slice(0, 4), ym),
    paidNow,
    paidCents: paidNow.reduce((n, { s }) => n + (s.fee ?? 0), 0),
    unpaid,
    unpaidCents: unpaid.reduce((n, { s }) => n + (s.fee ?? 0), 0),
    methods: paidByMethod(paidNow),
  };
}

/** One quiet line for the phone Money page: "Cancelled this year: 2 late, 2 in time, 1 by you · 1 no‑show"
 *  (non-breaking hyphen so "no-show" never splits). Zeros are left out. */
export function cancelledYearLine(y: CancelStats): string {
  const cancels = [
    y.late > 0 && `${y.late} late`,
    y.free > 0 && `${y.free} in time`,
    y.byYou > 0 && `${y.byYou} by you`,
  ].filter(Boolean) as string[];
  const noShow = y.noShow > 0 ? `${y.noShow}\u00a0no\u2011${y.noShow === 1 ? 'show' : 'shows'}` : '';
  if (cancels.length === 0 && !noShow) return 'Cancelled this year: none';
  return `Cancelled this year: ${cancels.length ? cancels.join(', ') : 'none'}${noShow ? ` · ${noShow}` : ''}`;
}
