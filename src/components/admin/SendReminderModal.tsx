'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { X, Mail, Phone, Receipt, Check } from 'lucide-react';
import { adminFetch, displayFee, formatDateTime } from './api';
import type { SessionRow, ClientRow } from './types';
import { PRACTICE } from '@/practice.config';
import { inPersonAddressFor } from '@/lib/emailTemplates';

interface Props {
  session: SessionRow;
  client: ClientRow;
  onClose: () => void;
  /** Called after the format is set here, so the list can refresh. */
  onSessionChanged?: () => void;
}

export function SendReminderModal({ session: initialSession, client, onClose, onSessionChanged }: Props) {
  // Local copy so setting the format here updates the banner straight away.
  const [session, setSession] = useState(initialSession);
  const formatConfirmed = session.format_confirmed !== false;
  const [savingFormat, setSavingFormat] = useState(false);

  async function setFormat(format: 'online' | 'in_person') {
    setSavingFormat(true);
    setFeedback(null);
    try {
      const res = await adminFetch('/api/admin/sessions/update', {
        method: 'POST',
        body: JSON.stringify({ session_id: session.id, client_id: client.id, session_format: format, confirm_format: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ kind: 'error', msg: json.error ?? 'Could not save the format.' });
        return;
      }
      setSession(s => ({ ...s, session_format: format, format_confirmed: true }));
      onSessionChanged?.();
    } catch {
      setFeedback({ kind: 'error', msg: 'Network error — please try again.' });
    } finally {
      setSavingFormat(false);
    }
  }
  const [channel, setChannel] = useState<'email' | null>(null);
  // Mirror of the server-side logic in lib/sendSessionReminder.ts so the
  // practitioner can see what the email will contain before sending.
  // Payment: Revolut is the main "Pay for your session" button when a Revolut
  // link is set (lib/emailTemplates.ts buildReminderHtml), with a small
  // "pay by card" Stripe line underneath; otherwise Stripe is the button.
  const payment = PRACTICE.revolutLink
    ? 'your Revolut payment link (with a small "pay by card" option underneath)'
    : 'the Stripe payment link';
  const place = session.session_format === 'online'
    ? 'Says the video link is in their calendar invite'
    : `Includes the address (${inPersonAddressFor(session.session_date)})`;
  const contents = session.payment_status === 'paid'
    ? `${place}. Nothing about payment, because it is already paid.`
    : client.is_low_cost
      ? `${place}, and that payment is cash on the day, with no payment link.`
      : `${place}, and ${payment}.`;
  const canSend = session.status === 'scheduled' && formatConfirmed;
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; msg: string } | null>(null);
  // Send Receipt reuses the existing /api/admin/send-receipt route untouched.
  const [receiptStatus, setReceiptStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');

  // Auto-close 2 s after a successful send.
  useEffect(() => {
    if (feedback?.kind !== 'success') return;
    const t = setTimeout(onClose, 2000);
    return () => clearTimeout(t);
  }, [feedback, onClose]);

  async function send(force = false) {
    if (channel !== 'email' || (sending && !force)) return;
    setSending(true);
    setFeedback(null);
    try {
      const res = await adminFetch('/api/admin/send-reminder', {
        method: 'POST',
        body: JSON.stringify({ session_id: session.id, force }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409) {
        const when = json.already_sent_at
          ? new Date(json.already_sent_at).toLocaleString('en-IE', {
              day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
              timeZone: 'Europe/Dublin',
            })
          : 'earlier';
        if (confirm(json.maybe_sent
          ? "We can't tell whether an earlier try reached the client. Check Resend first. Send it anyway?"
          : `A reminder for this session was already emailed (${when}). Send it again?`)) {
          await send(true);
          return;
        }
        setFeedback({ kind: 'error', msg: json.maybe_sent ? 'Not sent. An earlier try may have reached the client.' : 'Not sent. A reminder already went out for this session.' });
      } else if (!res.ok) {
        setFeedback({ kind: 'error', msg: json.error ?? 'Failed to send reminder.' });
      } else {
        setFeedback({ kind: 'success', msg: 'Reminder sent.' }); // no address: it would show unblurred in privacy mode
      }
    } catch {
      setFeedback({ kind: 'error', msg: 'Network error — please try again.' });
    } finally {
      setSending(false);
    }
  }

  const [receiptError, setReceiptError] = useState<string | null>(null);
  // Sending a receipt is never one click: the first tap asks, naming the address.
  const [confirmReceipt, setConfirmReceipt] = useState(false);

  // Dialog behaviour: focus moves in, Tab stays inside, Escape closes.
  const titleId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
  useEffect(() => {
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onCloseRef.current(); return; }
      if (e.key !== 'Tab') return;
      const els = Array.from(boxRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled])') ?? []);
      if (els.length === 0) return;
      const first = els[0], last = els[els.length - 1];
      const active = document.activeElement;
      if (!boxRef.current?.contains(active)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  async function sendReceipt(force = false) {
    setReceiptStatus('sending');
    setReceiptError(null);
    try {
      const res = await adminFetch('/api/admin/send-receipt', {
        method: 'POST',
        body: JSON.stringify({ session_id: session.id, force }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409 && json.already_sent_at) {
        const when = new Date(json.already_sent_at).toLocaleString('en-IE', {
          day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
          timeZone: 'Europe/Dublin',
        });
        if (confirm(`A receipt for this session was already emailed on ${when}. Send it again?`)) {
          await sendReceipt(true);
          return;
        }
        setReceiptStatus('idle');
        return;
      }
      if (!res.ok) {
        setReceiptStatus('error');
        setReceiptError(json.error ?? null);
        return;
      }
      setReceiptStatus('sent');
    } catch {
      setReceiptStatus('error');
    }
  }

  return (
    <div
      style={{
        position: 'fixed', inset: 0,
        background: 'rgba(42,77,60,0.32)',
        backdropFilter: 'blur(3px)',
        zIndex: 400,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        animation: 'admin-fade-in 150ms ease',
      }}
      onClick={onClose}
    >
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{
          background: 'white',
          borderRadius: 22,
          padding: '30px 32px',
          width: 480,
          maxWidth: 'calc(100vw - 32px)',
          boxShadow: '0 24px 64px rgba(42,77,60,0.18)',
          animation: 'admin-pop-in 180ms ease',
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 24 }}>
          <div>
            <p className="admin-eyebrow">Reminder</p>
            <h2 className="admin-h3" id={titleId} style={{ margin: '4px 0 6px' }}>Send reminder</h2>
            <p style={{ fontSize: 13, color: 'var(--ink-muted)', margin: 0 }}>
              <span className="pii">{client.full_name}</span> · {formatDateTime(session.session_date)}
            </p>
            <p style={{ fontSize: 12, color: 'var(--sd-rail)', margin: '8px 0 0', lineHeight: 1.5 }}>
              {contents}
            </p>
            {(session.session_reminders?.length ?? 0) > 0 && (
              <p style={{ fontSize: 12, color: 'var(--sd-danger)', margin: '6px 0 0', lineHeight: 1.5 }}>
                A reminder was already sent for this session — sending again will email the client twice.
              </p>
            )}
            {session.status !== 'scheduled' && (
              <p style={{ fontSize: 12, color: 'var(--sd-danger)', margin: '6px 0 0' }}>
                This session is {session.status === 'attended' ? 'already attended' : session.status === 'no_show' ? 'marked as a no-show' : session.status}. Reminders only go to scheduled sessions.
              </p>
            )}
          </div>
          <button
            ref={closeBtn}
            onClick={onClose}
            style={{
              width: 32, height: 32, borderRadius: 8,
              border: '1px solid var(--line)', background: 'white',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', color: 'var(--ink-muted)', flexShrink: 0,
            }}
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>

        {/* Format — the one thing a reminder must not get wrong. Shown large
            so it's checked before sending; if the calendar didn't say, it
            must be chosen here first. */}
        {formatConfirmed ? (
          <div style={{
            marginBottom: 20, padding: '14px 18px', borderRadius: 12,
            background: 'var(--linen, #F5F0E8)', border: '1px solid var(--line)',
          }}>
            <p style={{ margin: 0, fontSize: 11, color: 'var(--ink-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>This reminder will say</p>
            <p style={{ margin: '4px 0 0', fontSize: 22, fontWeight: 600, color: 'var(--forest-deep)', letterSpacing: '0.02em' }}>
              {session.session_format === 'online' ? 'ONLINE' : 'IN PERSON'}
              {session.session_format !== 'online' && (
                <span style={{ display: 'block', fontSize: 13, fontWeight: 400, color: 'var(--ink-muted)', letterSpacing: 0 }}>at {inPersonAddressFor(session.session_date)}</span>
              )}
            </p>
          </div>
        ) : (
          <div style={{
            marginBottom: 20, padding: '14px 18px', borderRadius: 12,
            background: 'rgba(179, 38, 30, 0.08)', border: '1px solid rgba(179, 38, 30, 0.4)',
          }}>
            <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: 'var(--sd-danger)' }}>Is this session online or in person?</p>
            <p style={{ margin: '4px 0 12px', fontSize: 12, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
              Your calendar event didn&rsquo;t say, so the reminder is held until you choose.
            </p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="admin-btn-secondary" disabled={savingFormat} onClick={() => void setFormat('online')}>Online</button>
              <button className="admin-btn-secondary" disabled={savingFormat} onClick={() => void setFormat('in_person')}>In person</button>
            </div>
          </div>
        )}

        {/* Channel option cards */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 24 }}>
          <ChannelCard
            icon={<Mail size={22} />}
            label="Email"
            description="Send a reminder to the client's email address"
            selected={channel === 'email'}
            onClick={() => setChannel(prev => prev === 'email' ? null : 'email')}
          />
          <ChannelCard
            icon={<Phone size={22} />}
            label="Text"
            description="Coming soon"
            selected={false}
            disabled
            onClick={() => {}}
          />
        </div>

        {/* Feedback */}
        {feedback && (
          <div style={{
            marginBottom: 18,
            padding: '12px 16px',
            borderRadius: 10,
            background: feedback.kind === 'success' ? 'rgba(79,138,104,0.10)' : 'rgba(179, 38, 30, 0.10)',
            border: `1px solid ${feedback.kind === 'success' ? 'rgba(79,138,104,0.35)' : 'rgba(179, 38, 30, 0.4)'}`,
            color: feedback.kind === 'success' ? '#2D5A42' : 'var(--sd-danger)',
            fontSize: 13,
          }}>
            {feedback.msg}
          </div>
        )}

        {confirmReceipt && receiptStatus !== 'sent' && (
          <div role="group" aria-label="Confirm the receipt" style={{
            marginBottom: 18, padding: '14px 16px', borderRadius: 12,
            background: 'var(--linen, #F5F0E8)', border: '1px solid var(--line)',
          }}>
            <p style={{ margin: '0 0 12px', fontSize: 14, lineHeight: 1.5 }}>
              Email a receipt for {displayFee(session.fee)} to <span className="pii">{client.email}</span>?
            </p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="admin-btn-secondary" disabled={receiptStatus === 'sending'}
                onClick={() => { setConfirmReceipt(false); void sendReceipt(); }}>
                Send receipt
              </button>
              <button className="admin-btn-secondary" onClick={() => setConfirmReceipt(false)}>Back</button>
            </div>
          </div>
        )}

        {/* Actions */}
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button onClick={onClose} className="admin-btn-secondary" disabled={sending}>
            Cancel
          </button>
          <div style={{ display: 'flex', gap: 10, marginLeft: 'auto' }}>
            {/* Send Receipt — wired to the existing /api/admin/send-receipt route. */}
            <button
              onClick={() => setConfirmReceipt(true)}
              disabled={receiptStatus === 'sending' || receiptStatus === 'sent' || confirmReceipt}
              className="admin-btn-secondary is-filled"
              style={{ background: 'var(--sage)', borderColor: 'var(--sage)' }}
              title="Email this session's receipt to the client"
            >
              {receiptStatus === 'sent'
                ? <><Check size={13} /> Receipt sent</>
                : <><Receipt size={13} /> {receiptStatus === 'sending' ? 'Sending…' : 'Send receipt'}</>}
            </button>
            <button
              onClick={() => void send()}
              disabled={channel !== 'email' || sending || !canSend}
              className="admin-btn-primary"
              style={channel !== 'email' || !canSend ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
            >
              {sending ? 'Sending…' : 'Send reminder'}
            </button>
          </div>
        </div>
        {receiptStatus === 'error' && (
          <p style={{ fontSize: 12, color: 'var(--sd-danger)', textAlign: 'right', margin: '10px 0 0' }}>
            {receiptError ?? "Couldn't send the receipt — please try again."}
          </p>
        )}
      </div>
    </div>
  );
}

function ChannelCard({
  icon, label, description, selected, disabled, onClick,
}: {
  icon: ReactNode;
  label: string;
  description: string;
  selected: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      style={{
        padding: '18px 16px',
        borderRadius: 16,
        border: `2px solid ${selected ? 'var(--sd-rail)' : 'var(--line)'}`,
        background: disabled ? 'var(--cream)' : selected ? 'rgba(179, 38, 30, 0.06)' : 'white',
        cursor: disabled ? 'default' : 'pointer',
        textAlign: 'left',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        transition: 'border-color 150ms ease, background 150ms ease',
        fontFamily: 'inherit',
        width: '100%',
        opacity: disabled ? 0.5 : 1,
      }}
      disabled={disabled}
    >
      <span style={{ color: selected ? 'var(--sd-rail)' : 'var(--ink-muted)' }}>
        {icon}
      </span>
      <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--forest-deep)', display: 'block' }}>
        {label}
      </span>
      <span style={{ fontSize: 11, color: 'var(--ink-muted)', lineHeight: 1.5, display: 'block' }}>
        {description}
      </span>
    </button>
  );
}
