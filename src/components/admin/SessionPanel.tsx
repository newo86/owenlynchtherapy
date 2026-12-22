'use client';

// Desktop session panel (Sage Diary stage 2): opens on the right when a client
// is clicked on Today, so the diary stays in view. It shows where the session
// stands (reminder, payment, receipt) and offers what Owen does with it: Session
// done, send the reminder, mark paid, email the receipt, move or edit, open the
// client's page. It reuses the existing routes (mark-attended, mark-paid,
// send-receipt) and components (SessionDoneOptions, SendReminderModal); the
// session editor stays the existing SessionEditModal, opened from here.
//
// Nothing is emailed by opening this panel or by any one tap here except the
// buttons that say so ("Mark paid & email receipt", "Send receipt", and the
// reminder's own preview/confirm).
// Keyboard: focus moves in on open, Tab stays inside, Escape closes (the caller
// returns focus to the row).

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Bell, CalendarX, Pencil, Receipt, Video, Wallet } from 'lucide-react';
import { PRACTICE } from '@/practice.config';
import { adminFetch, displayFee } from './api';
import { SessionDoneOptions, type SessionDoneChoice } from './SessionDoneOptions';
import { SendReminderModal } from './SendReminderModal';
import { OutcomeChooser, OutcomeNote, type OutcomeDone } from './OutcomeChooser';
import { cancelKind, KIND_LABEL, feeCanBePaid } from '@/lib/cancellations';
import { setReceiptNotNeeded } from './receiptActions';
import { PayHow } from './PayHow';
import { MarkPaidChoice, markPaidSub } from './MarkPaidChoice';
import { receiptFailedText } from '@/lib/paidAction';
import { PaidAmount, paidAmountCents } from './PaidAmount';
import { DeleteSessionConfirm } from './DeleteSessionConfirm';
import { defaultPayChoice, type PayChoice } from './paymentMethods';
import { IconChevronRight, IconChart, IconClose, IconDone, IconForms, IconMail, IconMoney, IconMove, IconTrash } from './sage';
import { BeforeSession } from './BeforeSession';
import { DtDisclosure } from './DtDisclosure';
import { RescheduleBody, SendFormsBody } from './SessionPanelExtras';
import { useSessionPrompt } from './usePaymentPrompt';
import { formatShortDay } from '@/lib/dateUtils';
import { clockTime, dublinYmd, firstName, shortDay } from './desktopToday';
import type { ClientRow, SessionRow } from './types';

export type PanelOption = 'done' | 'paid' | 'receipt' | 'missed' | 'delete' | 'reschedule' | 'forms' | 'cancel';

const PAY_LABEL: Record<PayChoice, string> = { revolut: 'Revolut', cash: 'Cash', card: 'Card' };

interface Props {
  session: SessionRow;
  client: ClientRow;
  /** Every client (the free times for Reschedule read their sessions). */
  clients: ClientRow[];
  /** Which option to open first (a row's quick action). */
  initialOption: PanelOption | null;
  onClose: () => void;
  /** Edit: the session editor (SessionEditModal). The panel closes first. */
  onEdit: () => void;
  onOpenClient: () => void;
  /** Open the client's page at their questionnaire results. */
  onOpenResults: () => void;
  /** Refresh the dashboard data after a change. */
  onChanged: () => void;
}

// 24-hour, like the rest of Today ("Tue 24 Nov, 16:00").
const when = (iso: string) => new Date(iso).toLocaleString('en-IE', {
  weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  timeZone: 'Europe/Dublin',
});

function Opt({ id, icon, title, sub, open, onToggle, children, optRef, danger, chev }: {
  chev?: boolean; id: string; icon: ReactNode; title: string; sub: string; open: boolean; danger?: boolean;
  onToggle: () => void; children: ReactNode; optRef?: (el: HTMLButtonElement | null) => void;
}) {
  const bodyId = `${useId()}-${id}`;
  return (
    <div className={`dt-opt${open ? ' is-open' : ''}${danger ? ' is-danger' : ''}`}>
      <button type="button" className="dt-opt-head" aria-expanded={open} aria-controls={bodyId} onClick={onToggle} ref={optRef}>
        <span className="dt-opt-ic" aria-hidden>{icon}</span>
        <span className="dt-opt-txt"><b>{title}</b><span>{sub}</span></span>
        {chev && <span className="dt-opt-chev" aria-hidden><IconChevronRight /></span>}
      </button>
      <div className="dt-opt-body" id={bodyId} hidden={!open}>{children}</div>
    </div>
  );
}

export function SessionPanel({ session, client, clients, initialOption, onClose, onEdit, onOpenClient, onOpenResults, onChanged }: Props) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());
  const [openOpt, setOpenOpt] = useState<PanelOption | null>(initialOption);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [outcomeNote, setOutcomeNote] = useState<OutcomeDone | null>(null);
  const reminderTile = useRef<HTMLButtonElement>(null);
  // How they paid: Revolut, or Cash for a low-cost client.
  const [payVia, setPayVia] = useState<PayChoice>(() => defaultPayChoice(client));
  // "Paid a different amount?": euros typed, sent as amount_eur only when open and valid.
  const [amountOpen, setAmountOpen] = useState(false);
  const [amountText, setAmountText] = useState('');
  const amountCents = paidAmountCents(amountOpen, amountText);
  const amountBad = amountOpen && amountCents === null;

  const prompt = useSessionPrompt(session.id, session);
  const paid = session.payment_status === 'paid';
  const viaStripe = paid && Boolean(session.stripe_payment_intent_id);
  const scheduled = session.status === 'scheduled';
  const attended = session.status === 'attended';
  const online = session.session_format === 'online';
  const first = firstName(client.full_name);
  const firstReminder = session.session_reminders?.map(r => r.sent_at).sort()[0] ?? null;
  const upcoming = scheduled && new Date(session.session_date) > new Date(Date.now() - 60 * 60_000);
  const optedOut = Boolean(client.reminders_opted_out);
  const kind = cancelKind(session);
  // A late cancellation or no-show that still owes its fee can be marked paid too.
  const canMarkPaid = feeCanBePaid(session);
  const canRecordMissed = !paid && new Date(session.session_date) <= new Date();

  // Focus: into the panel on open (the option a quick action asked for, else
  // the close button, as in the prototype).
  useEffect(() => {
    const target = initialOption ? optionRefs.current.get(initialOption) : null;
    (target ?? closeRef.current)?.focus();
    // once, on open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Escape closes (unless the reminder pop-up above is open, which handles its
  // own); Tab stays inside the panel.
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (reminderOpen) {
        // The reminder pop-up is on top: Escape closes just that, and focus comes back to its tile.
        if (e.key === 'Escape') { e.preventDefault(); setReminderOpen(false); window.setTimeout(() => reminderTile.current?.focus(), 0); }
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); onCloseRef.current(); return; }
      if (e.key !== 'Tab') return;
      const els = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? [])
        .filter(el => el.offsetParent !== null);
      if (els.length === 0) return;
      const firstEl = els[0], lastEl = els[els.length - 1];
      const active = document.activeElement;
      if (!panelRef.current?.contains(active)) { e.preventDefault(); firstEl.focus(); }
      else if (e.shiftKey && active === firstEl) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && active === lastEl) { e.preventDefault(); firstEl.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [reminderOpen]);

  const toggle = (o: PanelOption) => { setMsg(null); setOpenOpt(cur => (cur === o ? null : o)); };

  async function post(path: string, body: Record<string, unknown>) {
    const res = await adminFetch(path, { method: 'POST', body: JSON.stringify(body) });
    return { res, json: await res.json().catch(() => ({})) as Record<string, unknown> };
  }

  async function done(choice: SessionDoneChoice) {
    setBusy(true); setMsg(null);
    try {
      const { res, json } = await post('/api/admin/mark-attended', {
        session_id: session.id, ...choice, ...(choice.record_payment && !paid ? { paid_via: payVia } : {}),
      });
      if (!res.ok) { setMsg({ ok: false, text: (json.error as string) ?? 'That did not work. Nothing was changed.' }); return; }
      const parts = ['Marked attended'];
      if (choice.record_payment && json.paid) parts.push('payment recorded');
      if (json.receipt_sent) parts.push('receipt emailed');
      if (choice.send_receipt && json.paid && !json.receipt_sent) setMsg({ ok: false, text: receiptFailedText(undefined, choice.record_payment ? 'Marked attended and paid' : 'Marked attended') });
      else setMsg({ ok: true, text: parts.join(', ') + '.' });
      setOpenOpt(null);
      onChanged();
    } catch { setMsg({ ok: false, text: 'No connection. Nothing was changed.' }); }
    finally { setBusy(false); }
  }

  async function markPaid(sendReceipt: boolean) {
    setBusy(true); setMsg(null);
    try {
      const { res, json } = await post('/api/admin/mark-paid', { session_id: session.id, paid_via: payVia, ...(amountCents !== null ? { amount_eur: amountCents / 100 } : {}), ...(sendReceipt ? { send_receipt: true } : {}) });
      if (!res.ok) { setMsg({ ok: false, text: (json.error as string) ?? 'That did not work. Nothing was changed.' }); return; }
      if (!sendReceipt) setMsg({ ok: true, text: `Marked paid (${PAY_LABEL[payVia]}). No receipt was emailed.` });
      else if (json.receipt_sent) setMsg({ ok: true, text: `Marked paid (${PAY_LABEL[payVia]}) and the receipt was emailed.` });
      else setMsg({ ok: false, text: receiptFailedText(json.receipt_error) });
      setOpenOpt(null);
      onChanged();
    } catch { setMsg({ ok: false, text: 'No connection. Nothing was changed.' }); }
    finally { setBusy(false); }
  }

  async function sendReceipt(force = false): Promise<void> {
    setBusy(true); setMsg(null);
    try {
      const { res, json } = await post('/api/admin/send-receipt', { session_id: session.id, force });
      if (res.status === 409 && typeof json.already_sent_at === 'string') {
        if (confirm(`A receipt for this session was already emailed on ${when(json.already_sent_at)}. Send it again?`)) {
          setBusy(false);
          return sendReceipt(true);
        }
        setMsg({ ok: false, text: 'Not sent: a receipt already went out.' });
        return;
      }
      if (!res.ok) { setMsg({ ok: false, text: (json.error as string) ?? 'The receipt could not be sent.' }); return; }
      setMsg({ ok: true, text: 'Receipt emailed.' });
      setOpenOpt(null);
      onChanged();
    } catch { setMsg({ ok: false, text: 'No connection. Nothing was sent.' }); }
    finally { setBusy(false); }
  }

  async function receiptNotNeeded(undo: boolean) {
    setBusy(true); setMsg(null);
    try {
      const r = await setReceiptNotNeeded([session.id], undo);
      if (!r.ok) { setMsg({ ok: false, text: r.error ?? 'That did not work. Nothing was changed.' }); return; }
      setMsg({ ok: true, text: undo ? 'Put back. This session needs a receipt again.' : 'No receipt needed. Still paid; nothing was emailed.' });
      onChanged();
    } finally { setBusy(false); }
  }

  async function askTomorrow() {
    setBusy(true); setMsg(null);
    const r = await prompt.snooze();
    setMsg({ ok: r.ok, text: r.text });
    setBusy(false);
    if (r.ok) onChanged();
  }

  async function cancelSession() {
    setBusy(true); setMsg(null);
    try {
      const { res, json } = await post('/api/admin/sessions/delete', { session_id: session.id });
      if (!res.ok) { setMsg({ ok: false, text: (json.error as string) ?? 'That did not work. The session is still booked.' }); return; }
      onChanged();
      if (json.calendar === 'failed' || json.calendar === 'not_connected') {
        setOpenOpt(null);
        setMsg({ ok: false, text: 'Cancelled in the app. Google Calendar could not be updated, so remove it there too.' });
      } else onClose();
    } catch { setMsg({ ok: false, text: 'No connection. The session is still booked.' }); } finally { setBusy(false); }
  }

  // The Fix a mistake line names what is actually inside.
  const fixSub = ['Edit', scheduled && 'cancel', !paid && session.payment_status !== 'refunded' && 'delete', paid && !session.receipt_sent_at && 'no receipt needed']
    .filter(Boolean).join(', ').replace(/^./, c => c.toUpperCase()).replace(/, ([^,]*)$/, ' or $1').replace(/^Edit or /, 'Edit or ');
  const local = `${dublinYmd(session.session_date)}T${clockTime(session.session_date)}`;
  const reg = useCallback((k: string) => (el: HTMLButtonElement | null) => {
    if (el) optionRefs.current.set(k, el); else optionRefs.current.delete(k);
  }, []);

  const reminderLine = optedOut
    ? 'Reminders are turned off for this client'
    : firstReminder ? `Reminder sent ${when(firstReminder)}`
      : upcoming ? 'No reminder sent yet' : 'No reminder was sent';

  return (
    <>
      <div className="dt-scrim" onClick={onClose} aria-hidden />
      <aside className="dt-panel" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panelRef}>
        <div className="dt-panel-head">
          <div>
            <h2 id={titleId} className="pii">{client.full_name}</h2>
            <p>{shortDay(local)}, {clockTime(session.session_date)} · <span className="nowrap">{online ? 'Online' : 'In person'}</span></p>
          </div>
          <button type="button" className="dt-close" onClick={onClose} aria-label="Close" ref={closeRef}><IconClose /></button>
        </div>

        <div className="dt-panel-body">
          <BeforeSession session={session} client={client} sessions={client.sessions} onOpenResults={onOpenResults} />
          {outcomeNote && <OutcomeNote note={outcomeNote} onDismiss={() => { setOutcomeNote(null); onChanged(); }} />}
          {msg && <p className={`dt-msg${msg.ok ? '' : ' is-error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}

          <section className="dt-opt dt-status" aria-label="Where this session stands">
            <ul>
              <li className={firstReminder ? 'is-ok' : ''}><Bell size={16} aria-hidden /> {reminderLine}</li>
              <li className={paid ? 'is-ok' : ''}>
                <Wallet size={16} aria-hidden /> {paid ? (viaStripe ? 'Paid by Stripe' : 'Paid') : `Not paid yet · ${displayFee(session.fee)}`}
              </li>
              {paid && (
                <li className={session.receipt_sent_at ? 'is-ok' : ''}>
                  <Receipt size={16} aria-hidden /> {session.receipt_sent_at ? `Receipt sent ${when(session.receipt_sent_at)}` : session.receipt_not_needed_at ? 'No receipt needed' : 'No receipt sent'}
                </li>
              )}
              {attended && <li className="is-ok"><IconDone /> Attended</li>}
              {kind && <li>{KIND_LABEL[kind]}{session.fee_waived_at ? ' · not charged' : ''}</li>}
              {online && PRACTICE.telehealthUrl && (
                <li><Video size={16} aria-hidden /> <a href={PRACTICE.telehealthUrl} target="_blank" rel="noopener noreferrer">Open video room</a></li>
              )}
            </ul>
          </section>

          {scheduled && (
            <Opt id="done" icon={<IconDone />} title="Session done" sub="Then choose payment and receipt"
              open={openOpt === 'done'} onToggle={() => toggle('done')} optRef={reg('done')}>
              {!paid && <PayHow value={payVia} onChange={setPayVia} disabled={busy} label="If they paid, how?" />}
              <SessionDoneOptions variant="panel" session={session} client={client} busy={busy}
                onChoose={c => void done(c)} onCancel={() => setOpenOpt(null)} />
            </Opt>
          )}

          {!paid && canMarkPaid && (
            <>
              <Opt id="paid" icon={<IconMoney />} title="Mark as paid" sub={markPaidSub(client, session.receipt_sent_at, displayFee(session.fee))}
                open={openOpt === 'paid'} onToggle={() => toggle('paid')} optRef={reg('paid')}>
                <PayHow value={payVia} onChange={setPayVia} disabled={busy} />
                <PaidAmount open={amountOpen} text={amountText} onOpen={setAmountOpen} onText={setAmountText} usualCents={session.fee} disabled={busy} />
                <MarkPaidChoice client={client} receiptSentAt={session.receipt_sent_at} amountCents={amountCents ?? session.fee}
                  busy={busy} amountBad={amountBad} onPay={send => void markPaid(send)} />
              </Opt>
              {prompt.inPrompt && (prompt.snoozed
                ? <p className="dt-hint dt-quiet-line">Asking again tomorrow morning.</p>
                : <button type="button" className="dt-link dt-quiet-btn" disabled={busy} onClick={() => void askTomorrow()}>Ask me tomorrow</button>)}
            </>
          )}

          {paid && (
            <Opt id="receipt" icon={<IconMail />} title={session.receipt_sent_at ? 'Resend receipt' : 'Email receipt'}
              sub={session.receipt_sent_at ? `Last sent ${when(session.receipt_sent_at)}` : 'Not sent yet'}
              open={openOpt === 'receipt'} onToggle={() => toggle('receipt')} optRef={reg('receipt')}>
              <p className="dt-hint">
                Email a receipt for {displayFee(session.fee)} to <span className="pii">{client.email}</span>?
              </p>
              <button type="button" className="dt-btn is-main" disabled={busy || !client.email} onClick={() => void sendReceipt()}>
                {busy ? 'Sending…' : session.receipt_sent_at ? 'Send it again' : 'Send receipt'}
              </button>
            </Opt>
          )}

          {canRecordMissed && (
            <Opt id="missed" icon={<IconMove />} title={kind === 'not_recorded' ? 'Add cancellation details' : 'Cancelled or missed'}
              sub="Cancelled, didn’t come, or not charging"
              open={openOpt === 'missed'} onToggle={() => toggle('missed')} optRef={reg('missed')}>
              <OutcomeChooser session={session} clientSessions={client.sessions} who={first} main hideHeading onCancel={() => setOpenOpt(null)}
                onDone={d => { setOpenOpt(null); setOutcomeNote(d); onChanged(); }} />
            </Opt>
          )}

          {scheduled && (
            <Opt id="reschedule" icon={<IconMove />} title="Reschedule" sub="Pick a new free time"
              open={openOpt === 'reschedule'} onToggle={() => toggle('reschedule')} optRef={reg('reschedule')}>
              {openOpt === 'reschedule' && (
                <RescheduleBody session={session} client={client} clients={clients} first={first} onEdit={onEdit}
                  say={(ok, text) => setMsg({ ok, text })}
                  onMoved={text => { setOpenOpt(null); setMsg({ ok: true, text: `${text} Nothing was emailed.` }); onChanged(); }} />
              )}
            </Opt>
          )}

          {session.status !== 'cancelled' && (
            <Opt id="forms" icon={<IconForms />} title="Send forms" sub="Questionnaires by email"
              open={openOpt === 'forms'} onToggle={() => toggle('forms')} optRef={reg('forms')}>
              <SendFormsBody client={client} first={first} say={(ok, text) => setMsg({ ok, text })}
                onSent={text => { setOpenOpt(null); setMsg({ ok: true, text }); }} />
            </Opt>
          )}

          {upcoming && !optedOut && (
            <div className="dt-opt">
              <button type="button" className="dt-opt-head" ref={reminderTile} onClick={() => setReminderOpen(true)}>
                <span className="dt-opt-ic" aria-hidden><IconMail /></span>
                <span className="dt-opt-txt"><b>{firstReminder ? 'Resend reminder' : 'Send reminder'}</b><span>You see it before it&rsquo;s sent</span></span>
              </button>
            </div>
          )}

          <div className="dt-opt">
            <button type="button" className="dt-opt-head" onClick={onOpenClient}>
              <span className="dt-opt-ic" aria-hidden><IconChart /></span>
              <span className="dt-opt-txt"><b><span className="pii">{first}</span>&rsquo;s page</b><span>Progress, sessions and payments</span></span>
            </button>
          </div>

          <DtDisclosure id="fix-a-mistake" title="Fix a mistake" sub={fixSub} defaultOpen={initialOption === 'delete' || initialOption === 'cancel'}>
            <div className="dt-fix">
              <div className="dt-opt">
                <button type="button" className="dt-opt-head" onClick={onEdit}>
                  <span className="dt-opt-ic" aria-hidden><Pencil /></span>
                  <span className="dt-opt-txt"><b>Edit</b><span>Time, format, fee and notes</span></span>
                  <span className="dt-opt-chev" aria-hidden><IconChevronRight /></span>
                </button>
              </div>

              {scheduled && (
                <Opt id="cancel" danger chev icon={<CalendarX />} title="Cancel session" sub="Removes it from your diary, keeps the record"
                  open={openOpt === 'cancel'} onToggle={() => toggle('cancel')} optRef={reg('cancel')}>
                  <p className="dt-hint">Cancel <span className="pii">{first}</span>&rsquo;s {formatShortDay(session.session_date)} session? Their other sessions stay.</p>
                  <p className="dt-hint">It is also removed from Google Calendar; if that can&rsquo;t be done you&rsquo;ll be told. No email goes to <span className="pii">{first}</span>.</p>
                  <button type="button" className="dt-btn is-danger" disabled={busy} onClick={() => void cancelSession()}>{busy ? 'Cancelling…' : 'Cancel this session'}</button>
                </Opt>
              )}

              {!paid && session.payment_status !== 'refunded' && (
                <Opt id="delete" danger chev icon={<IconTrash />} title="Delete" sub="Booked by mistake"
                  open={openOpt === 'delete'} onToggle={() => toggle('delete')} optRef={reg('delete')}>
                  <DeleteSessionConfirm sessionId={session.id} first={first} onKeep={() => setOpenOpt(null)}
                    onDeleted={cal => {
                      onChanged();
                      if (cal === 'failed' || cal === 'not_connected') {
                        setOpenOpt(null);
                        setMsg({ ok: false, text: 'Deleted. Google Calendar could not be updated, so remove it there too.' });
                      } else onClose();
                    }} />
                </Opt>
              )}

              {paid && !session.receipt_sent_at && (
                <div className="dt-opt">
                  <button type="button" className="dt-opt-head" disabled={busy} onClick={() => void receiptNotNeeded(Boolean(session.receipt_not_needed_at))}>
                    <span className="dt-opt-ic" aria-hidden><Receipt size={18} /></span>
                    <span className="dt-opt-txt">
                      <b>{session.receipt_not_needed_at ? 'Needs a receipt again' : 'No receipt needed'}</b>
                      <span>{session.receipt_not_needed_at ? 'Puts it back in Needs receipt' : 'Stays paid; nothing is emailed'}</span>
                    </span>
                    <span className="dt-opt-chev" aria-hidden><IconChevronRight /></span>
                  </button>
                </div>
              )}
            </div>
          </DtDisclosure>
        </div>
      </aside>

      {reminderOpen && (
        <SendReminderModal session={session} client={client}
        onClose={() => { setReminderOpen(false); window.setTimeout(() => reminderTile.current?.focus(), 0); }}
        onSessionChanged={onChanged} />
      )}
    </>
  );
}
