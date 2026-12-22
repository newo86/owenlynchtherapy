'use client';

// The two ways to mark a session paid, used by the desktop session panel, the
// phone session page and the row menu. Which one is the main button comes from
// defaultPaidAction(). The line above the buttons states the amount and, when a
// receipt can go, the address it goes to; the button that emails says so.

import { useState } from 'react';
import { defaultPaidAction } from '@/lib/paidAction';
import { formatShortDay } from '@/lib/dateUtils';
import { displayFee } from './api';

interface Props {
  client: { email?: string | null; is_low_cost?: boolean; full_name: string };
  receiptSentAt: string | null | undefined;
  /** cents: what will be recorded and, if emailed, what the receipt says. */
  amountCents: number;
  busy: boolean;
  /** The "different amount" box is open and not valid yet. */
  amountBad?: boolean;
  /** Phone page classes; otherwise the desktop ones. */
  phone?: boolean;
  onPay: (sendReceipt: boolean) => void;
}

export function MarkPaidChoice({ client, receiptSentAt, amountCents, busy, amountBad = false, phone = false, onPay }: Props) {
  const { action, reason, canEmail } = defaultPaidAction(client, { receipt_sent_at: receiptSentAt });
  const [pressed, setPressed] = useState<boolean | null>(null);
  const primaryEmails = action === 'paid_receipt';
  const amount = amountBad ? 'the amount' : displayFee(amountCents);
  const address = <span className="pii">{client.email}</span>;
  const label = (emails: boolean) => (busy && pressed === emails ? 'Saving…' : emails ? 'Mark paid & email receipt' : emails === primaryEmails ? 'Mark paid' : 'Mark paid without receipt');
  const button = (emails: boolean, className: string) => (
    <button type="button" className={className} disabled={busy || amountBad}
      onClick={() => { setPressed(emails); onPay(emails); }}>
      {label(emails)}
    </button>
  );
  const note = phone ? 'ph-note' : 'dt-hint';

  return (
    <>
      <p className={note}>
        {primaryEmails ? <>Records {amount} as paid and emails the receipt to {address}.</>
          : reason === 'low_cost' ? <>Records {amount} as paid. No receipt for low-cost clients unless you want one; it would go to {address}.</>
            : reason === 'no_email' ? <>Records {amount} as paid. No email address on file, so no receipt can be sent.</>
              : <>Records {amount} as paid. A receipt already went{receiptSentAt ? ` on ${formatShortDay(receiptSentAt)}` : ''}, so none is sent.</>}
      </p>
      {button(primaryEmails, phone ? 'ph-do' : 'dt-btn is-main')}
      {canEmail && button(!primaryEmails, phone ? 'ph-quiet' : 'dt-btn')}
    </>
  );
}

/** The quiet line under an option's title. */
export function markPaidSub(client: Props['client'], receiptSentAt: string | null | undefined, fee: string): string {
  const { action, reason } = defaultPaidAction(client, { receipt_sent_at: receiptSentAt });
  if (action === 'paid_receipt') return `${fee} · and email the receipt`;
  return `${fee} · ${reason === 'no_email' ? 'no email on file' : reason === 'already_sent' ? 'receipt already sent' : 'low-cost, no receipt by default'}`;
}
