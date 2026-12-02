'use client';

// Forms list, "Send" on the Therapeutic agreement or Privacy policy row: choose
// one client, then the existing "sign the agreement again" confirm opens for
// them (it emails BOTH documents with the agree link, and says so). Nothing is
// sent from this step; the confirm's own Send button is the only way out.
// Rendered into .admin-root like the confirm: focus moves in, Tab stays inside,
// Escape closes.

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { NOT_SENT, blockedReason, statusLabel } from './agreementStatus';
import { useAgreements } from './useAgreements';
import { SageButton } from './sage';
import type { Recipient } from './AgreementConfirm';
import type { ClientRow } from './types';

interface Props {
  clients: ClientRow[];
  /** Which row it was opened from, for the heading. */
  documentName: string;
  onChoose: (r: Recipient) => void;
  onClose: () => void;
}

export function AgreementSendPicker({ clients, documentName, onChoose, onClose }: Props) {
  const { statuses, available, loaded } = useAgreements();
  const sheet = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  const [root] = useState<Element | null>(() => (typeof document === 'undefined' ? null : document.querySelector('.admin-root') ?? document.body));
  const [clientId, setClientId] = useState('');

  const list = useMemo(
    () => clients.filter(c => c.status === 'active').sort((a, b) => a.full_name.localeCompare(b.full_name)),
    [clients],
  );
  const client = list.find(c => c.id === clientId);
  const why = client ? (!client.email ? 'No email address on their record.' : blockedReason(statuses.get(client.id))) : null;

  useEffect(() => {
    if (!root) return;
    const focusables = () => Array.from(sheet.current?.querySelectorAll<HTMLElement>('button:not([disabled]), select, [href]') ?? []);
    focusables()[0]?.focus();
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
    document.addEventListener('keydown', onKey, true);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey, true); document.body.style.overflow = prev; };
  }, [root]);

  if (!root) return null;
  const ready = !!client && !why && available && loaded;

  return createPortal(
    <div className="m-scrim" onClick={onClose}>
      <div className="m-sheet ag-sheet" ref={sheet} role="dialog" aria-modal="true" aria-labelledby="ag-pick-h" onClick={e => e.stopPropagation()}>
        <div className="ph-grab" aria-hidden />
        <div className="m-sheet-head">
          <h2 className="admin-h2" id="ag-pick-h">Send {documentName}</h2>
          <button type="button" className="m-close" onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>
        <div className="ag-body">
          <p>This sends the therapeutic agreement and the privacy policy together, with a link to read and agree. Choose who it goes to. You will see exactly what is sent before anything goes.</p>
          <label className="admin-qa-field">
            <span>Client</span>
            <select className="admin-qa-select pii" value={clientId} onChange={e => setClientId(e.target.value)}>
              <option value="">Choose a client</option>
              {list.map(c => <option key={c.id} value={c.id}>{c.full_name}</option>)}
            </select>
          </label>
          {client && <p className="dt-soft" aria-live="polite">{why ?? statusLabel(statuses.get(client.id) ?? NOT_SENT(client.id))}</p>}
          {!available && <p className="dt-soft">Needs a one-off database update first.</p>}
          <div className="ag-actions">
            <SageButton variant="secondary" onClick={onClose}>Cancel</SageButton>
            <SageButton
              variant="primary"
              disabled={!ready}
              onClick={() => client && onChoose({ id: client.id, name: client.full_name, status: statusLabel(statuses.get(client.id) ?? NOT_SENT(client.id)) })}
            >
              Continue…
            </SageButton>
          </div>
        </div>
      </div>
    </div>,
    root,
  );
}
