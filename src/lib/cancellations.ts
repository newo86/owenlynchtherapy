// Cancelled and missed sessions. Owen's therapeutic agreement: more than 48
// hours' notice = no charge; within 48 hours (or not turning up) = the full
// fee. One set of rules, shared by Money, Needs a decision, the payment
// prompts, the session panels and the client page. Pure: no database, no email.
//
// The columns (sessions_cancellations.sql) may not exist yet; every field here
// is optional and a missing one counts as null.

export type CancelledBy = 'client' | 'therapist';
export type CancelNotice = 'early' | 'late';
export type OutcomeKind = 'cancelled' | 'no_show' | 'waive' | 'unwaive';

export interface CancelFields {
  status: string;
  payment_status: string;
  session_date: string;
  cancelled_at?: string | null;
  cancelled_by?: CancelledBy | string | null;
  cancellation_notice?: CancelNotice | string | null;
  fee_waived_at?: string | null;
}

/** The five choices in the "Cancelled or missed" chooser. */
export type OutcomeChoiceId = 'early' | 'late' | 'by_you' | 'no_show' | 'waive';
export interface OutcomeChoice {
  id: OutcomeChoiceId;
  label: string;
  body: { outcome: OutcomeKind; cancelled_by?: CancelledBy; notice?: CancelNotice };
}
export const OUTCOME_CHOICES: OutcomeChoice[] = [
  { id: 'early', label: 'They cancelled more than 48 hours before (no charge)', body: { outcome: 'cancelled', cancelled_by: 'client', notice: 'early' } },
  { id: 'late', label: 'They cancelled within 48 hours (fee due)', body: { outcome: 'cancelled', cancelled_by: 'client', notice: 'late' } },
  { id: 'by_you', label: 'I cancelled (no charge)', body: { outcome: 'cancelled', cancelled_by: 'therapist' } },
  { id: 'no_show', label: 'They didn’t come (fee due)', body: { outcome: 'no_show' } },
  { id: 'waive', label: 'Not charging for this session', body: { outcome: 'waive' } },
];

/** What kind of cancelled or missed session this is, or null for an ordinary one. */
export type CancelKind = 'late' | 'free' | 'by_you' | 'no_show' | 'not_recorded';
export function cancelKind(s: CancelFields): CancelKind | null {
  if (s.status === 'no_show') return 'no_show';
  if (s.status !== 'cancelled') return null;
  if (s.cancelled_by === 'therapist') return 'by_you';
  if (s.cancellation_notice === 'late') return 'late';
  if (s.cancellation_notice === 'early') return 'free';
  return 'not_recorded';
}

export const KIND_LABEL: Record<CancelKind, string> = {
  late: 'Late cancellation', free: 'Cancelled in time', by_you: 'Cancelled by you',
  no_show: 'No-show', not_recorded: 'Not recorded',
};

/** The small label on a "Not paid yet" row, or null. */
export function owedLabel(s: CancelFields): string | null {
  const k = cancelKind(s);
  return k === 'late' ? 'Late cancellation' : k === 'no_show' ? 'No-show' : null;
}

/** Past, unpaid, not waived, and either an ordinary session, a late
 *  cancellation or a no-show. Free cancellations and waived sessions drop out. */
export function owesFee(s: CancelFields, now: Date): boolean {
  if (s.payment_status === 'paid' || s.payment_status === 'refunded') return false;
  if (s.fee_waived_at) return false;
  if (new Date(s.session_date).getTime() > now.getTime()) return false;
  if (s.status === 'attended' || s.status === 'scheduled' || s.status === 'no_show') return true;
  return s.status === 'cancelled' && s.cancellation_notice === 'late' && s.cancelled_by !== 'therapist';
}

/** The database patch for an outcome. Pure, so the rules are tested. */
export function outcomePatch(
  outcome: OutcomeKind, opts: { cancelled_by?: CancelledBy; notice?: CancelNotice },
  now: Date, existingCancelledAt?: string | null,
): Record<string, unknown> {
  const iso = now.toISOString();
  if (outcome === 'waive') return { fee_waived_at: iso };
  if (outcome === 'unwaive') return { fee_waived_at: null };
  if (outcome === 'no_show') {
    return { status: 'no_show', cancelled_at: null, cancelled_by: null, cancellation_notice: null, fee_waived_at: null };
  }
  const free = opts.cancelled_by === 'therapist' || opts.notice === 'early';
  return {
    status: 'cancelled',
    cancelled_at: existingCancelledAt ?? iso,
    cancelled_by: opts.cancelled_by ?? 'client',
    cancellation_notice: opts.cancelled_by === 'therapist' ? null : (opts.notice ?? null),
    fee_waived_at: free ? iso : null,
  };
}

export interface CancelRow<S extends CancelFields = CancelFields, C = { full_name: string }> { s: S; c: C }

export interface CancelStats { late: number; free: number; byYou: number; noShow: number; notRecorded: number }
const empty = (): CancelStats => ({ late: 0, free: 0, byYou: 0, noShow: 0, notRecorded: 0 });

/** Counts for a period, by the session's own date (Dublin year-month / year prefix). */
export function cancelStats(rows: Array<{ s: CancelFields }>, ymPrefix: string, dublinYm: (iso: string) => string): CancelStats {
  const out = empty();
  for (const { s } of rows) {
    if (!dublinYm(s.session_date).startsWith(ymPrefix)) continue;
    const k = cancelKind(s);
    if (k === 'late') out.late++;
    else if (k === 'free') out.free++;
    else if (k === 'by_you') out.byYou++;
    else if (k === 'no_show') out.noShow++;
    else if (k === 'not_recorded') out.notRecorded++;
  }
  return out;
}

/** "Fee due", "Paid" or "Not charged" for the Cancelled and missed list. */
export function feeState(s: CancelFields): 'paid' | 'waived' | 'due' {
  if (s.payment_status === 'paid') return 'paid';
  const k = cancelKind(s);
  if (s.fee_waived_at || k === 'free' || k === 'by_you' || k === 'not_recorded') return 'waived';
  return 'due';
}

/** A prompt may be about this session: scheduled, attended, a no-show or a late cancellation; not waived. */
export function promptableStatus(s: { status: string; cancellation_notice?: string | null; cancelled_by?: string | null; fee_waived_at?: string | null }): boolean {
  if (s.fee_waived_at) return false;
  if (s.status === 'scheduled' || s.status === 'attended' || s.status === 'no_show') return true;
  return s.status === 'cancelled' && s.cancellation_notice === 'late' && s.cancelled_by !== 'therapist';
}

/** What saving a choice will do, in plain words (shown before Save). Never emails. */
export function outcomeSummary(id: OutcomeChoiceId, hasGoogleEvent: boolean): string {
  const g = hasGoogleEvent ? ' It is removed from Google Calendar.' : '';
  const end = ' Nothing is emailed.';
  switch (id) {
    case 'early': return `Saving marks it cancelled, no charge.${g}${end}`;
    case 'late': return `Saving marks it a late cancellation. The fee stays due.${g}${end}`;
    case 'by_you': return `Saving marks it cancelled by you, no charge.${g}${end}`;
    case 'no_show': return `Saving marks it a no-show. The fee stays due.${end}`;
    case 'waive': return `Saving removes the fee and takes it off Not paid yet. You can undo this.${end}`;
  }
}

/** What was recorded, for the line after Save ("Aoife: late cancellation, fee due."). */
export const OUTCOME_DONE: Record<OutcomeChoiceId, string> = {
  early: 'cancelled, no charge',
  late: 'late cancellation, fee due',
  by_you: 'cancelled by you, no charge',
  no_show: 'no-show, fee due',
  waive: 'not charged',
};

/** A late cancellation or no-show whose fee is due (not waived, not cancelled by Owen). Counts as billed work on the "attended" basis. */
export function feeDueMissed(s: CancelFields): boolean {
  if (s.fee_waived_at) return false;
  const k = cancelKind(s);
  return k === 'late' || k === 'no_show';
}

/** Whether a session is income on Revenue / the accountant CSV. A paid late-cancellation or no-show fee is income;
 *  an unpaid cancellation never is; refunds never are. "attended" basis also counts fees that are due. */
export function incomeCounts(s: CancelFields, basis: 'paid' | 'attended'): boolean {
  if (s.payment_status === 'refunded') return false;
  if (s.status === 'cancelled' && s.payment_status !== 'paid') return basis === 'attended' && feeDueMissed(s);
  return basis === 'paid' ? s.payment_status === 'paid' : (s.status === 'attended' || feeDueMissed(s));
}

// ── Receipts for missed sessions ────────────────────────────────────────────
// A paid late-cancellation or no-show fee may get a receipt (clients can claim
// it), but it must say what it is. Free cancellations never get one.
export type ReceiptKind = 'late_cancellation' | 'no_show';
export function receiptKind(s: { status: string; cancellation_notice?: string | null; cancelled_by?: string | null }): ReceiptKind | null {
  if (s.status === 'no_show') return 'no_show';
  if (s.status === 'cancelled' && s.cancellation_notice === 'late' && s.cancelled_by !== 'therapist') return 'late_cancellation';
  return null;
}
/** "Late cancellation fee: session booked for Friday, 20 November 2026, 5:00 pm" */
export function missedReceiptLine(kind: ReceiptKind, date: string, time: string): string {
  return `${kind === 'late_cancellation' ? 'Late cancellation fee' : 'Missed session fee'}: session booked for ${date}, ${time}`;
}
export function missedReceiptSubject(kind: ReceiptKind, practitioner: string): string {
  return `Receipt: ${kind === 'late_cancellation' ? 'late cancellation fee' : 'missed session fee'} with ${practitioner}`;
}
/** Short label for the statement. */
export const MISSED_STATEMENT_LABEL: Record<ReceiptKind, string> = { late_cancellation: 'Late cancellation', no_show: 'Missed session' };
/** A cancelled session that is not a late cancellation was free: no receipt, nothing on a statement. */
export function isFreeCancellation(s: { status: string; cancellation_notice?: string | null; cancelled_by?: string | null }): boolean {
  return s.status === 'cancelled' && receiptKind(s) === null;
}
