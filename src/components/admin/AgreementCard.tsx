'use client';

// Forms page card "Sign the agreement again": active clients with a tick box
// each and where they are ("Signed 2 Dec", "Sent 1 Dec, not signed", "Not
// sent"). "Email N clients…" opens the confirm; it never sends in one tap.
// Shared by the desktop Forms page and the phone's Forms page.

import { useMemo, useState } from 'react';
import { AgreementConfirm } from './AgreementConfirm';
import { NOT_SENT, statusLabel } from './agreementStatus';
import { useAgreements } from './useAgreements';
import { SageButton } from './sage';
import { MAX_PER_CALL } from '@/lib/agreementCopy';
import type { ClientRow } from './types';

export function AgreementCard({ clients }: { clients: ClientRow[] }) {
  const { statuses, available, reload } = useAgreements();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);

  const list = useMemo(
    () => clients.filter(c => c.status === 'active').sort((a, b) => a.full_name.localeCompare(b.full_name)),
    [clients],
  );
  const chosen = list.filter(c => picked.has(c.id) && c.email);

  function toggle(id: string) {
    setPicked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }

  return (
    <div className="dt-group" data-agreement-card>
      <h2 className="dt-h" id="ag-card-h">Sign the agreement again <small>agreement and privacy policy only</small></h2>
      <div className="dt-card" role="group" aria-labelledby="ag-card-h">
        {list.length === 0 && <p className="dt-hint dt-empty">No active clients.</p>}
        {list.map(c => {
          const s = statuses.get(c.id) ?? NOT_SENT(c.id);
          const noEmail = !c.email;
          return (
            <label key={c.id} className={`ag-row${noEmail ? ' is-off' : ''}`}>
              <input type="checkbox" checked={picked.has(c.id) && !noEmail} disabled={noEmail || !available} onChange={() => toggle(c.id)} />
              <span className="dt-grow">
                <b className="pii">{c.full_name}</b>
                <span className="dt-soft" style={{ display: 'block' }}>{noEmail ? 'No email address' : statusLabel(s)}</span>
              </span>
            </label>
          );
        })}
        <div className="ag-foot">
          <SageButton variant="primary" disabled={chosen.length === 0 || chosen.length > MAX_PER_CALL || !available} onClick={() => setConfirming(true)}>
            {chosen.length === 0 ? 'Email clients…' : chosen.length === 1 ? 'Email 1 client…' : `Email ${chosen.length} clients…`}
          </SageButton>
          <span className="dt-soft" aria-live="polite">
            {!available ? 'Needs a one-off database update first.'
              : chosen.length > MAX_PER_CALL ? `Choose ${MAX_PER_CALL} or fewer at a time.`
              : 'You will see exactly who gets it before anything is sent.'}
          </span>
        </div>
      </div>
      {confirming && (
        <AgreementConfirm
          recipients={chosen.map(c => ({ id: c.id, name: c.full_name }))}
          onClose={() => { setConfirming(false); setPicked(new Set()); }}
          onSent={() => void reload()}
        />
      )}
    </div>
  );
}
