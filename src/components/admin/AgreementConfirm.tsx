'use client';

// The confirm step for "Ask to sign the agreement again": it lists exactly who
// will be emailed and shows the subject and the first lines of the email.
// Nothing is sent until "Send" is pressed here. Rendered into .admin-root
// (like the "Did they pay?" sheet): focus moves in, Tab stays inside, Escape closes.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { PRACTICE } from '@/practice.config';
import { SUBJECT, agreementEmailLines } from '@/lib/agreementCopy';
import { adminFetch } from './api';
import { SageButton } from './sage';
import { SKIP_TEXT } from './agreementStatus';

export interface Recipient { id: string; name: string; /** e.g. "Signed 27 Nov" */ status?: string }

interface Result {
  sent: number; failed: number; unrecorded: number;
  sent_ids: string[]; failed_ids: string[]; unconfirmed_ids: string[]; not_sent_yet_ids: string[];
  skipped: Array<{ client_id: string; reason: string }>;
}

interface Props {
  recipients: Recipient[];
  onClose: () => void;
  /** Where focus goes on close if the opening button is gone or disabled. */
  fallbackFocusId?: string;
  /** Called after a send attempt finished, so the lists can reload. */
  onSent: () => void;
}

export function AgreementConfirm({ recipients, onClose, onSent, fallbackFocusId }: Props) {
  const sheet = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });

  // Give focus back to whatever opened this (the button, or the fallback if
  // that button is disabled or gone by then).
  const opener = useRef<HTMLElement | null>(typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null);
  useEffect(() => () => {
    const el = opener.current;
    window.setTimeout(() => {
      const usable = el && el.isConnected && !(el as HTMLButtonElement).disabled;
      (usable ? el : fallbackFocusId ? document.getElementById(fallbackFocusId) : null)?.focus();
    }, 0);
  }, [fallbackFocusId]);
  // Only mounted after a tap, so the browser is always there.
  const [root] = useState<Element | null>(() => (typeof document === 'undefined' ? null : document.querySelector('.admin-root') ?? document.body));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!root) return;
    const focusables = () => Array.from(sheet.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])') ?? []);
    (sheet.current?.querySelector<HTMLElement>('[data-first-focus]') ?? focusables()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeRef.current(); return; }
      if (e.key !== 'Tab') return;
      const els = focusables();
      if (els.length === 0) return;
      const first = els[0], last = els[els.length - 1];
      const active = document.activeElement;
      if (!sheet.current?.contains(active)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    // Capture phase, so Escape closes only this sheet and not the page behind it.
    document.addEventListener('keydown', onKey, true);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey, true); document.body.style.overflow = prev; };
  }, [root]);

  // The result view replaces the form, so move focus to its Close button.
  useEffect(() => {
    if (result) sheet.current?.querySelector<HTMLElement>('[data-first-focus]')?.focus();
  }, [result]);

  async function send() {
    if (busy || result) return;
    setBusy(true);
    setError('');
    try {
      const res = await adminFetch('/api/admin/agreements/send', {
        method: 'POST',
        body: JSON.stringify({ client_ids: recipients.map(r => r.id) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setError(json.error ?? 'Not sent. Please try again.'); return; }
      setResult(json as Result);
      onSent();
    } catch {
      setError('Network error. Nothing was confirmed as sent; check the Forms page before trying again.');
    } finally {
      setBusy(false);
    }
  }

  if (!root) return null;
  const n = recipients.length;
  const who = (id: string) => recipients.find(r => r.id === id)?.name ?? 'A client';
  // Unconfirmed ones may have gone out, so they do not count as "nothing".
  const nothingSent = !!result && result.sent === 0 && result.unconfirmed_ids.length === 0;
  const lines = agreementEmailLines('[first name]', PRACTICE.practitionerName);

  return createPortal(
    <div className="m-scrim" onClick={onClose}>
      <div className="m-sheet ag-sheet" ref={sheet} role="dialog" aria-modal="true" aria-labelledby="ag-confirm-h" onClick={e => e.stopPropagation()}>
        <div className="ph-grab" aria-hidden />
        <div className="m-sheet-head">
          <h2 className="admin-h2" id="ag-confirm-h">{result ? (nothingSent ? 'Nothing sent' : 'Done') : n === 1 ? 'Email 1 client?' : `Email ${n} clients?`}</h2>
          <button type="button" className="m-close" onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>

        {result ? (
          <div className="ag-body" role="status">
            {nothingSent && <p><b>No emails went out.</b></p>}
            <Group title="Sent" ids={result.sent_ids} who={who} />
            <Group title="Unconfirmed: the email service did not say whether these went. Check before sending again; they count as already asked for 7 days" ids={result.unconfirmed_ids} who={who} />
            <Group title="Not sent: the email service refused these. Nothing is left half-done; you can try again" ids={result.failed_ids} who={who} />
            <Group title="Not sent yet: ran out of time. Send these again" ids={result.not_sent_yet_ids} who={who} />
            {result.skipped.length > 0 && (
              <>
                <p><b>Not emailed</b></p>
                <ul className="ag-list">
                  {result.skipped.map(s => <li key={s.client_id}><span className="pii">{who(s.client_id)}</span>: {SKIP_TEXT[s.reason] ?? 'skipped'}</li>)}
                </ul>
              </>
            )}
            {result.unrecorded > 0 && <p>{result.unrecorded} went out but the sent date was not saved, so their status may read &ldquo;Sending, not confirmed&rdquo;.</p>}
            <div className="ag-actions"><SageButton variant="secondary" data-first-focus onClick={onClose}>Close</SageButton></div>
          </div>
        ) : (
          <div className="ag-body">
            <p>This emails each person below their own private link to read and agree, with both the therapeutic agreement and the privacy policy attached. Nothing is sent until you press Send.</p>
            <ul className="ag-list" aria-label="Who will be emailed">
              {recipients.map(r => <li key={r.id}><span className="pii">{r.name}</span>{r.status ? ` · ${r.status.charAt(0).toLowerCase()}${r.status.slice(1)}` : ''}</li>)}
            </ul>
            <div className="ag-preview">
              <p className="ag-sub"><b>Subject:</b> {SUBJECT}</p>
              <p>{lines[0]}</p>
              <p>{lines[1]}</p>
              <p className="ag-sub">Then a &ldquo;Read and agree&rdquo; button, and the agreement and privacy policy attached as PDFs.</p>
            </div>
            {error && <p role="alert" className="ag-error">{error}</p>}
            <div className="ag-actions">
              <SageButton variant="secondary" data-first-focus onClick={onClose} disabled={busy}>Cancel</SageButton>
              <SageButton variant="primary" onClick={() => void send()} disabled={busy}>{busy ? 'Sending…' : n === 1 ? 'Send email' : `Send ${n} emails`}</SageButton>
            </div>
          </div>
        )}
      </div>
    </div>,
    root,
  );
}

function Group({ title, ids, who }: { title: string; ids: string[]; who: (id: string) => string }) {
  if (ids.length === 0) return null;
  return (
    <>
      <p><b>{title}</b> ({ids.length})</p>
      <ul className="ag-list">{ids.map(id => <li key={id}><span className="pii">{who(id)}</span></li>)}</ul>
    </>
  );
}
