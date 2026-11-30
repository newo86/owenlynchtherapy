// Which actions a session row offers in its "Actions" menu, and in what order.
// One pure rule set, used by SessionRowActions (desktop menu and phone sheet),
// so the menu only ever shows what applies to that session. The conditions are
// the ones the old stacked row buttons and the session panel already used.

import { owesFee } from '@/lib/cancellations';
import { needsReceipt } from '@/lib/receiptNotNeeded';
import type { SessionRow } from './types';

export type RowActionId = 'open' | 'done' | 'paid' | 'receipt' | 'no_receipt' | 'remind' | 'missed' | 'edit';

/** Order of usefulness. Items from 'missed' on sit below a divider. */
export const ROW_ACTION_ORDER: RowActionId[] = ['open', 'done', 'paid', 'receipt', 'no_receipt', 'remind', 'missed', 'edit'];

export const ROW_ACTION_LABEL: Record<RowActionId, string> = {
  open: 'Open session',
  done: 'Session done',
  paid: 'Mark paid',
  receipt: 'Email receipt',
  no_receipt: 'No receipt needed',
  remind: 'Remind',
  missed: 'Cancelled or missed',
  edit: 'Edit',
};

/** True for the items shown below the divider (outcomes and edits). */
export const isLowerGroup = (id: RowActionId) => id === 'missed' || id === 'edit';

export interface RowActionContext {
  /** Whether a session panel or page can be opened from here. */
  canOpen?: boolean;
  /** Whether the session editor can be opened from here. */
  canEdit?: boolean;
  /** Whether the reminder preview can be opened from here. */
  canRemind?: boolean;
  /** Leave these out (a row that already shows one of them as its main button). */
  exclude?: RowActionId[];
  now?: Date;
}

export function sessionActionIds(
  s: Pick<SessionRow, 'status' | 'payment_status' | 'receipt_sent_at' | 'receipt_not_needed_at' | 'session_date' | 'cancellation_notice' | 'cancelled_by' | 'fee_waived_at'>,
  ctx: RowActionContext = {},
): RowActionId[] {
  const now = ctx.now ?? new Date();
  const paid = s.payment_status === 'paid';
  const scheduled = s.status === 'scheduled';
  const applies: Record<RowActionId, boolean> = {
    open: Boolean(ctx.canOpen),
    done: scheduled,
    // A cancelled session can still owe its fee (late cancellation), by the same rule Money uses.
    paid: !paid && (s.status !== 'cancelled' || owesFee(s, now)),
    receipt: paid,
    no_receipt: needsReceipt(s),
    remind: scheduled && Boolean(ctx.canRemind),
    // Same rule as the session panel: not paid, and the session has started.
    missed: !paid && new Date(s.session_date) <= now,
    edit: Boolean(ctx.canEdit),
  };
  const out = new Set(ctx.exclude ?? []);
  return ROW_ACTION_ORDER.filter(id => applies[id] && !out.has(id));
}
