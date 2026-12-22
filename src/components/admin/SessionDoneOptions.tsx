'use client';

import { defaultPaidAction } from '@/lib/paidAction';
import { displayFee } from './api';
import type { SessionRow, ClientRow } from './types';

export interface SessionDoneChoice {
  record_payment: boolean;
  send_receipt: boolean;
}

interface Props {
  session: SessionRow;
  client: ClientRow;
  busy?: boolean;
  onChoose: (choice: SessionDoneChoice) => void;
  onCancel: () => void;
  /** Inside the desktop session panel: full-size buttons from desktop.css. */
  variant?: 'panel';
}

const btn: React.CSSProperties = {
  padding: '6px 10px', fontSize: 10.5, fontWeight: 500,
  border: '1px solid rgba(79,138,104,0.35)', borderRadius: 8,
  background: 'rgba(79,138,104,0.10)', color: 'var(--forest-deep)',
  cursor: 'pointer', textAlign: 'left',
};
const btnMuted: React.CSSProperties = {
  ...btn, background: 'transparent', border: '1px solid var(--line)', color: 'var(--ink-muted)',
};

/**
 * The "Session done" inline options — one explicit choice instead of the old
 * order-dependent Mark Attended / Mark Paid / Receipt dance. Every button
 * says exactly what will happen; nothing is emailed implicitly. The main button
 * comes first and follows defaultPaidAction(): paid + receipt, except for
 * low-cost clients, no email address, or a receipt already sent.
 */
export function SessionDoneOptions({ session, client, busy, onChoose, onCancel, variant }: Props) {
  const isPaid = session.payment_status === 'paid';
  // A waived fee is not charged: no "paid" choices, only Done.
  const waived = Boolean(session.fee_waived_at);
  const hasReceipt = Boolean(session.receipt_sent_at);
  const isLowCost = Boolean(client.is_low_cost);
  const fee = displayFee(session.fee);
  const panel = variant === 'panel';
  // Inline styles for the small inline version; classes for the panel.
  const look = (mute: boolean) => panel
    ? { className: `dt-btn${mute ? '' : ' is-main'}` }
    : { style: mute ? btnMuted : btn };
  const { action, reason, canEmail } = defaultPaidAction(client, session);
  const receiptFirst = action === 'paid_receipt';
  const option = (label: string, choice: SessionDoneChoice, main: boolean) => (
    <button key={label} type="button" {...look(!main)} disabled={busy} onClick={() => onChoose(choice)}>{label}</button>
  );
  // The main choice goes first.
  const ordered = (withReceipt: React.ReactNode, without: React.ReactNode) =>
    receiptFirst ? <>{withReceipt}{without}</> : <>{without}{withReceipt}</>;
  const note = (text: React.ReactNode) => (
    <p className={panel ? 'dt-hint' : undefined} style={panel ? undefined : { margin: 0, fontSize: 10.5, color: 'var(--ink-muted)' }}>{text}</p>
  );
  const emailNote = canEmail ? note(<>A receipt goes to <span className="pii">{client.email}</span> only if the button says so.</>)
    : reason === 'no_email' ? note('No email address on file, so no receipt can be sent.')
      : reason === 'already_sent' && !isPaid ? note('A receipt already went for this session.') : null;
  const paidWords = isLowCost ? `Done, cash received (${fee})` : `Done, paid ${fee}`;

  return (
    <div
      className={panel ? 'dt-done-options' : undefined}
      style={panel ? undefined : { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}
    >
      {!waived && emailNote}
      {isPaid ? (
        ordered(
          canEmail && option('Mark attended + email receipt', { record_payment: false, send_receipt: true }, receiptFirst),
          option(hasReceipt ? 'Mark attended (paid ✓ · receipt sent ✓)' : 'Mark attended only', { record_payment: false, send_receipt: false }, !receiptFirst),
        )
      ) : waived ? (
        option('Done, not charged', { record_payment: false, send_receipt: false }, true)
      ) : (
        <>
          {ordered(
            canEmail && option(`${paidWords} + email receipt`, { record_payment: true, send_receipt: true }, receiptFirst),
            option(receiptFirst ? (isLowCost ? 'Done, cash received, no receipt' : 'Done, paid, no receipt') : `${paidWords}, no receipt`,
              { record_payment: true, send_receipt: false }, !receiptFirst),
          )}
          {option('Done, not paid yet', { record_payment: false, send_receipt: false }, false)}
        </>
      )}
      <button
        onClick={onCancel}
        disabled={busy}
        className={panel ? 'dt-link' : undefined}
        style={panel ? undefined : {
          background: 'none', border: 'none', padding: 0, fontSize: 10.5,
          color: 'var(--ink-muted)', textDecoration: 'underline', cursor: 'pointer',
        }}
      >
        Not now
      </button>
    </div>
  );
}
