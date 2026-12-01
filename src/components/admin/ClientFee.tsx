'use client';

// "Fee" in the client record (desktop ClientDetail and the phone client page).
// Shows "€80 per session" with a Change button. Change asks for the new fee in
// euros, then the server says exactly what would change ("14 unpaid sessions
// from today on, to Mon 16 Mar") and nothing is saved until Owen confirms.
// Paid and cancelled sessions, past sessions and receipts already sent stay as
// they are. No email, no Google Calendar write. Route: api/admin/clients/fee.

import { useEffect, useId, useRef, useState } from 'react';
import { adminFetch, displayFee } from './api';
import { dublinYmd, firstName, shortDay } from './desktopToday';
import { WHOLE_EURO_MESSAGE, parseEuroAmount } from '@/lib/sessionFee';
import type { ClientRow } from './types';

interface Preview { cents: number; count: number; last: string | null }

const noComma = (iso: string) => shortDay(dublinYmd(iso)).replace(',', '');

export function feeConfirmText(first: string, fromCents: number, cents: number, count: number, last: string | null): string {
  const to = displayFee(cents);
  const lead = `Change ${first}’s fee from ${displayFee(fromCents)} to ${to}?`;
  const stay = 'Earlier sessions, paid, refunded or cancelled ones and receipts already sent stay as they are. Nothing is emailed.';
  if (count === 0 || !last) return `${lead} They have no unpaid sessions booked from today, so only new bookings will be ${to}. ${stay}`;
  return `${lead} Their ${count === 1 ? '1 unpaid session' : `${count} unpaid sessions`} booked from today to ${noComma(last)} will be ${to}. ${stay}`;
}

export function ClientFee({ client, onChanged, phone = false }: { client: ClientRow; onChanged: () => void; phone?: boolean }) {
  const first = firstName(client.full_name);
  const inputId = useId();
  const errId = useId();
  const [mode, setMode] = useState<'view' | 'edit' | 'confirm'>('view');
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  const msgRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => { if (mode === 'edit') inputRef.current?.focus(); if (mode === 'confirm') confirmRef.current?.focus(); }, [mode]);
  useEffect(() => { if (message) msgRef.current?.focus(); }, [message]);

  const cents = parseEuroAmount(text);
  const bad = text.trim() !== '' && cents === null;
  const c = phone
    ? { box: 'ph-card ph-feebox', input: 'ph-input', main: 'ph-do', quiet: 'ph-quiet', confirm: 'ph-confirm', note: 'ph-note', label: 'ph-hint' }
    : { box: 'sf-box', input: 'admin-input', main: 'admin-btn-primary', quiet: 'admin-btn-secondary', confirm: 'sf-confirm', note: 'sf-msg', label: 'sf-label' };

  const back = () => { setMode('view'); window.setTimeout(() => changeRef.current?.focus(), 0); };

  async function send(dry: boolean) {
    if (cents === null) return;
    setBusy(true); setMessage(null);
    try {
      const res = await adminFetch('/api/admin/clients/fee', {
        method: 'POST', body: JSON.stringify({ client_id: client.id, fee_eur: cents / 100, ...(dry ? { dry_run: true } : {}) }),
      });
      const json = await res.json().catch(() => ({})) as { error?: string; count?: number; last?: string | null; client_updated?: boolean };
      if (dry) {
        if (res.ok) { setPreview({ cents, count: json.count ?? 0, last: json.last ?? null }); setMode('confirm'); }
        else setMessage({ ok: false, text: json.error ?? 'Couldn’t work out the change. Nothing was changed.' });
        return;
      }
      if (!res.ok && json.client_updated) {
        // The fee itself was saved: show it, and say the booked sessions still need doing.
        setMessage({ ok: false, text: `${first}’s fee is now ${displayFee(cents)}, but their booked sessions didn’t update. Please try again.` });
        setMode('view');
        onChanged();
        return;
      }
      if (!res.ok) { setMessage({ ok: false, text: json.error ?? 'That did not work. Nothing was changed.' }); return; }
      const n = json.count ?? 0;
      setMessage({ ok: true, text: `${first}’s fee is now ${displayFee(cents)}.${n ? ` ${n} unpaid session${n === 1 ? '' : 's'} updated.` : ''}` });
      setMode('view');
      onChanged();
    } catch {
      setMessage({ ok: false, text: 'No connection. Nothing was changed.' });
    } finally {
      setBusy(false);
    }
  }

  const current = client.session_fee ? `${displayFee(client.session_fee)} per session` : 'Not set';

  return (
    <div className={c.box}>
      <div className="sf-head" style={{ justifyContent: 'space-between' }}>
        <div>
          <p className={c.label} style={{ margin: 0 }}>Fee</p>
          <p style={{ margin: 0, fontWeight: 500 }}>{current}</p>
        </div>
        {mode === 'view' && (
          <button type="button" ref={changeRef} className={phone ? 'ph-smallbtn' : 'admin-btn-secondary'} style={{ minHeight: 44 }}
            onClick={() => { setMessage(null); setText(client.session_fee ? String(client.session_fee / 100) : ''); setMode('edit'); }}>
            Change
          </button>
        )}
      </div>

      {mode === 'edit' && (
        <form className={c.confirm} style={{ marginTop: 12 }} onSubmit={e => { e.preventDefault(); void send(true); }}>
          <label htmlFor={inputId} className={c.label}>New fee per session (euros)</label>
          <input id={inputId} ref={inputRef} className={c.input} style={{ minHeight: 44 }} type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off"
            value={text} onChange={e => setText(e.target.value)} aria-invalid={bad} aria-describedby={bad ? errId : undefined} />
          {bad && <p id={errId} className={phone ? 'ph-warn' : 'sf-msg is-alert'} role="alert">{WHOLE_EURO_MESSAGE}</p>}
          <div className="sf-actions">
            <button type="submit" className={c.main} disabled={busy || cents === null}>{busy ? 'Checking…' : 'Review the change'}</button>
            <button type="button" className={c.quiet} disabled={busy} onClick={back}>Keep {displayFee(client.session_fee)}</button>
          </div>
        </form>
      )}

      {mode === 'confirm' && preview && (
        <div ref={confirmRef} tabIndex={-1} className={c.confirm} style={{ marginTop: 12 }} role="group" aria-label={`Change fee to ${displayFee(preview.cents)}`}>
          <p className="sf-confirm-text pii">{feeConfirmText(first, client.session_fee, preview.cents, preview.count, preview.last)}</p>
          <div className="sf-actions">
            <button type="button" className={c.main} disabled={busy} onClick={() => void send(false)}>
              {busy ? 'Changing…' : `Change fee to ${displayFee(preview.cents)}`}
            </button>
            <button type="button" className={c.quiet} disabled={busy} onClick={back}>Keep {displayFee(client.session_fee)}</button>
          </div>
        </div>
      )}

      {message && (
        <p ref={msgRef} tabIndex={-1} className={`sf-msg pii${message.ok ? '' : ' is-alert'}`} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
    </div>
  );
}
