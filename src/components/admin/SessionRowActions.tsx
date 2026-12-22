'use client';

// The "Actions" menu for one session row: Open session, Session done, Mark paid,
// Email receipt, No receipt needed, Remind, Cancelled or missed, Edit. Which of
// them show is decided by rowActions.ts. Each one uses the route and component
// the old stacked buttons and the session panel already use (mark-attended,
// mark-paid, send-receipt, receipt-not-needed, outcome; SessionDoneOptions,
// PayHow, OutcomeChooser), so nothing here is new behaviour.
//
// Email: only "Email receipt" (its step names the address and waits for a tap on
// "Send receipt"), "Mark paid" (its step names the address above "Mark paid &
// email receipt") and "Session done" (every choice says whether a receipt goes)
// can email a client; "Remind" opens the reminder preview, which has its own
// confirm. Choosing an item never sends anything by itself.

import { useMemo, useState } from 'react';
import { adminFetch, displayFee } from './api';
import { MarkPaidChoice } from './MarkPaidChoice';
import { receiptFailedText } from '@/lib/paidAction';
import { PayHow } from './PayHow';
import { defaultPayChoice, type PayChoice } from './paymentMethods';
import { OutcomeChooser, type OutcomeDone } from './OutcomeChooser';
import { RowActionsMenu, type RowAction, type RowActionApi } from './RowActionsMenu';
import { SessionDoneOptions, type SessionDoneChoice } from './SessionDoneOptions';
import { ROW_ACTION_LABEL, isLowerGroup, sessionActionIds, type RowActionId } from './rowActions';
import { setReceiptNotNeeded } from './receiptActions';
import { clockTime, dublinYmd, firstName, shortDay } from './desktopToday';
import type { ClientRow, SessionRow } from './types';

interface Props {
  session: SessionRow;
  client: ClientRow;
  /** A line to show after something changed (or failed); may carry an Undo. */
  onNote: (note: OutcomeDone) => void;
  /** Refresh the dashboard data after a change. */
  onChanged: () => void;
  onOpen?: (sessionId: string) => void;
  onEdit?: (session: SessionRow, client: ClientRow) => void;
  onRemind?: (session: SessionRow, client: ClientRow) => void;
  /** Leave these out because the row already shows them as its main button. */
  exclude?: RowActionId[];
}

const PAY_LABEL: Record<PayChoice, string> = { revolut: 'Revolut', cash: 'Cash', card: 'Card' };
const NO_CONNECTION = 'No connection. Nothing was changed.';

async function post(path: string, body: Record<string, unknown>) {
  const res = await adminFetch(path, { method: 'POST', body: JSON.stringify(body) });
  return { res, json: await res.json().catch(() => ({})) as Record<string, unknown> };
}

const sentWhen = (iso: string) => new Date(iso).toLocaleString('en-IE', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Dublin',
});

export function SessionRowActions({ session: s, client: c, onNote, onChanged, onOpen, onEdit, onRemind, exclude }: Props) {
  const [busy, setBusy] = useState(false);
  const first = firstName(c.full_name);
  const paid = s.payment_status === 'paid';

  async function done(choice: SessionDoneChoice, payVia: PayChoice | null): Promise<string | null> {
    setBusy(true);
    try {
      const { res, json } = await post('/api/admin/mark-attended', {
        session_id: s.id, ...choice, ...(choice.record_payment && !paid && payVia ? { paid_via: payVia } : {}),
      });
      if (!res.ok) return (json.error as string) ?? 'That did not work. Nothing was changed.';
      const parts = ['Marked attended'];
      if (choice.record_payment && json.paid) parts.push('payment recorded');
      if (json.receipt_sent) parts.push('receipt emailed');
      if (choice.send_receipt && json.paid && !json.receipt_sent) {
        onNote({ error: true, text: `${first}: ${receiptFailedText(undefined, choice.record_payment ? 'Marked attended and paid' : 'Marked attended')}` });
      } else onNote({ text: `${first}: ${parts.join(', ')}.` });
      onChanged();
      return null;
    } catch { return NO_CONNECTION; } finally { setBusy(false); }
  }

  async function markPaid(via: PayChoice, sendReceipt: boolean): Promise<string | null> {
    setBusy(true);
    try {
      const { res, json } = await post('/api/admin/mark-paid', { session_id: s.id, paid_via: via, ...(sendReceipt ? { send_receipt: true } : {}) });
      if (!res.ok) return (json.error as string) ?? 'That did not work. Nothing was changed.';
      if (!sendReceipt) onNote({ text: `${first}: marked paid (${PAY_LABEL[via]}). No receipt was emailed.` });
      else if (json.receipt_sent) onNote({ text: `${first}: marked paid (${PAY_LABEL[via]}) and the receipt was emailed.` });
      else onNote({ error: true, text: `${first}: ${receiptFailedText(json.receipt_error)}` });
      onChanged();
      return null;
    } catch { return NO_CONNECTION; } finally { setBusy(false); }
  }

  async function sendReceipt(force = false): Promise<string | null> {
    setBusy(true);
    try {
      const { res, json } = await post('/api/admin/send-receipt', { session_id: s.id, force });
      if (res.status === 409 && typeof json.already_sent_at === 'string') {
        setBusy(false);
        if (confirm(`A receipt for this session was already emailed on ${sentWhen(json.already_sent_at)}. Send it again?`)) return sendReceipt(true);
        return 'Not sent: a receipt already went out.';
      }
      if (!res.ok) return (json.error as string) ?? 'The receipt could not be sent.';
      onNote({ text: `${first}: receipt emailed.` });
      onChanged();
      return null;
    } catch { return 'No connection. Nothing was sent.'; } finally { setBusy(false); }
  }

  async function noReceiptNeeded() {
    const r = await setReceiptNotNeeded([s.id]);
    if (!r.ok) { onNote({ error: true, text: r.error ?? 'That did not work. Nothing was changed.' }); return; }
    onNote({
      text: `${first}: no receipt needed. Still paid; nothing was emailed.`,
      undo: async () => { await setReceiptNotNeeded([s.id], true); onChanged(); },
    });
    onChanged();
  }

  async function doneDirect() {
    const err = await done({ record_payment: false, send_receipt: false }, null);
    if (err) onNote({ error: true, text: err });
  }

  const ids = sessionActionIds(s, { canOpen: Boolean(onOpen), canEdit: Boolean(onEdit), canRemind: Boolean(onRemind), exclude });

  const actions: RowAction[] = ids.map((id): RowAction => {
    const base = { id, label: ROW_ACTION_LABEL[id], separated: false };
    switch (id) {
      case 'open': return { ...base, onSelect: () => onOpen?.(s.id) };
      case 'done':
        // Paid and receipted already: nothing left to choose, close it out.
        if (paid && s.receipt_sent_at) return { ...base, onSelect: () => void doneDirect() };
        return { ...base, view: api => <DoneStep s={s} c={c} busy={busy} api={api} onDone={done} /> };
      case 'paid': return { ...base, view: api => <PaidStep s={s} c={c} busy={busy} api={api} onPay={markPaid} /> };
      case 'receipt':
        return { ...base, label: s.receipt_sent_at ? 'Resend receipt' : 'Email receipt',
          view: api => <ReceiptStep s={s} c={c} busy={busy} api={api} onSend={() => sendReceipt()} /> };
      case 'no_receipt': return { ...base, onSelect: () => void noReceiptNeeded() };
      case 'remind': return { ...base, onSelect: () => onRemind?.(s, c) };
      case 'missed':
        return { ...base,
          view: api => (
            <OutcomeChooser session={s} clientSessions={c.sessions} who={first} hideHeading
              onCancel={api.back}
              onDone={d => { api.close(); onNote(d); onChanged(); }} />
          ) };
      case 'edit': return { ...base, onSelect: () => onEdit?.(s, c) };
    }
  }).map((a, i, all) => ({ ...a, separated: isLowerGroup(a.id as RowActionId) && i > 1 && !isLowerGroup(all[i - 1].id as RowActionId) }));

  const local = `${dublinYmd(s.session_date)}T${clockTime(s.session_date)}`;
  const sub = useMemo(() => (
    <><span className="pii">{c.full_name}</span>, {shortDay(local)}, {clockTime(s.session_date)}</>
  ), [c.full_name, local, s.session_date]);

  if (actions.length === 0) return null;
  return (
    <RowActionsMenu actions={actions} rowId={s.id} ariaLabel="Actions for this session" sheetTitle="Actions" sheetSub={sub} />
  );
}

/* ── Steps (they live inside the menu) ───────────────────────────────────── */

function Err({ text }: { text: string | null }) {
  return text ? <p className="ra-err" role="alert">{text}</p> : null;
}

function DoneStep({ s, c, busy, api, onDone }: {
  s: SessionRow; c: ClientRow; busy: boolean; api: RowActionApi;
  onDone: (choice: SessionDoneChoice, via: PayChoice | null) => Promise<string | null>;
}) {
  const [via, setVia] = useState<PayChoice>(() => defaultPayChoice(c));
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      {s.payment_status !== 'paid' && <PayHow value={via} onChange={setVia} disabled={busy} label="If they paid, how?" />}
      <SessionDoneOptions variant="panel" session={s} client={c} busy={busy}
        onChoose={async choice => { setErr(null); const e = await onDone(choice, via); if (e) setErr(e); else api.close(); }}
        onCancel={api.back} />
      <Err text={err} />
    </>
  );
}

function PaidStep({ s, c, busy, api, onPay }: {
  s: SessionRow; c: ClientRow; busy: boolean; api: RowActionApi;
  onPay: (via: PayChoice, sendReceipt: boolean) => Promise<string | null>;
}) {
  const [via, setVia] = useState<PayChoice>(() => defaultPayChoice(c));
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <PayHow value={via} onChange={setVia} disabled={busy} />
      <MarkPaidChoice client={c} receiptSentAt={s.receipt_sent_at} amountCents={s.fee} busy={busy}
        onPay={async send => { setErr(null); const e = await onPay(via, send); if (e) setErr(e); else api.close(); }} />
      <Err text={err} />
    </>
  );
}

function ReceiptStep({ s, c, busy, api, onSend }: {
  s: SessionRow; c: ClientRow; busy: boolean; api: RowActionApi; onSend: () => Promise<string | null>;
}) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="rcpt-confirm" role="group" aria-label="Confirm emailing the receipt">
      <p>Email a receipt for {displayFee(s.fee)} to <span className="pii">{c.email}</span>?</p>
      <div className="rcpt-confirm-btns">
        <button type="button" className="dt-btn" disabled={busy || !c.email}
          onClick={async () => { setErr(null); const e = await onSend(); if (e) setErr(e); else api.close(); }}>
          {busy ? 'Sending…' : s.receipt_sent_at ? 'Send it again' : 'Send receipt'}
        </button>
        <button type="button" className="dt-btn" onClick={api.back}>Not now</button>
      </div>
      <Err text={err} />
    </div>
  );
}
