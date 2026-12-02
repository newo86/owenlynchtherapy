'use client';

// "Paid a different amount?" under "Mark €70 as paid" (desktop session panel and
// phone session page). A quiet link opens a euro box; the button above then
// reads "Mark €80 as paid". This is Owen recording money he already received;
// nothing is charged and nothing is emailed. The parent owns the state and
// sends `amount_eur` to mark-paid only when the box is open and valid.

import { useId, useRef } from 'react';
import { displayFee } from './api';
import { WHOLE_EURO_MESSAGE, parseEuroAmount } from '@/lib/sessionFee';

interface Props {
  open: boolean;
  text: string;
  onOpen: (open: boolean) => void;
  onText: (t: string) => void;
  /** The session's usual fee in cents, for "Use €50" and the recorded-as line. */
  usualCents: number;
  disabled?: boolean;
  phone?: boolean;
}

/** The amount to send in cents, or null when the box is closed (use the session's own fee). */
export function paidAmountCents(open: boolean, text: string): number | null {
  return open ? parseEuroAmount(text) : null;
}

export function PaidAmount({ open, text, onOpen, onText, usualCents, disabled, phone = false }: Props) {
  const id = useId();
  const errId = useId();
  const linkRef = useRef<HTMLButtonElement>(null);
  const cents = parseEuroAmount(text);
  const invalid = open && text.trim() !== '' && cents === null;
  const link = phone ? 'ph-linkbtn' : 'dt-link';
  if (!open) {
    return (
      <button type="button" ref={linkRef} className={link} disabled={disabled}
        onClick={() => { onOpen(true); window.setTimeout(() => document.getElementById(id)?.focus(), 0); }}>
        Paid a different amount?
      </button>
    );
  }
  return (
    <div className={phone ? 'ph-field' : 'dt-field'} style={phone ? undefined : { display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label htmlFor={id} className={phone ? 'ph-hint' : 'dt-hint'}>Amount they paid (euros)</label>
      <input id={id} className={phone ? 'ph-input' : 'admin-input'} style={{ minHeight: 44 }} type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off"
        value={text} disabled={disabled} aria-invalid={invalid} aria-describedby={invalid ? errId : undefined} onChange={e => onText(e.target.value)} />
      {invalid && <p id={errId} className={phone ? 'ph-warn' : 'sf-msg is-alert'} role="alert">{WHOLE_EURO_MESSAGE}</p>}
      {cents !== null && <p className={phone ? 'ph-note' : 'dt-hint'}>This session will be recorded as {displayFee(cents)}, so nothing more is owed for it.</p>}
      <button type="button" className={link} disabled={disabled}
        onClick={() => { onOpen(false); onText(''); window.setTimeout(() => linkRef.current?.focus(), 0); }}>
        Use {displayFee(usualCents)}
      </button>
    </div>
  );
}
