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
  const all: Array<{ s: SessionRow; c: ClientRow }> = [];
  const every: Array<{ s: SessionRow; c: ClientRow }> = [];
  for (const c of clients) for (const s of dedupeSessions(c.sessions)) { if (s.status !== 'cancelled') all.push({ s, c }); every.push({ s, c }); }

  const paidNow = all.filter(({ s }) => s.payment_status === 'paid' && dublinYmd(s.session_date).slice(0, 7) === thisMonth);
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
