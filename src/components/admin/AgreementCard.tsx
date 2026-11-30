'use client';

// Forms page card "Sign the agreement again": active clients with a tick box
// each and where they are ("Signed 2 Dec", "Sent 1 Dec, not signed", "Not
// sent"). "Email N clients…" opens the confirm; it never sends in one tap.
// Shared by the desktop Forms page and the phone's Forms page.

import { useMemo, useState } from 'react';
import { AgreementConfirm, type Recipient } from './AgreementConfirm';
import { NOT_SENT, blockedReason, statusLabel } from './agreementStatus';
import { useAgreements } from './useAgreements';
import { SageButton } from './sage';
import { MAX_PER_CALL } from '@/lib/agreementCopy';
import type { ClientRow } from './types';

export function AgreementCard({ clients }: { clients: ClientRow[] }) {
  const { statuses, available, reload } = useAgreements();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Snapshot taken when the confirm opens, so names stay on the result view after the ticks are cleared.
  const [confirming, setConfirming] = useState<Recipient[] | null>(null);

  const list = useMemo(
    () => clients.filter(c => c.status === 'active').sort((a, b) => a.full_name.localeCompare(b.full_name)),
    [clients],
  );
  const blocked = (id: string) => blockedReason(statuses.get(id));
  const canTick = (c: ClientRow) => !!c.email && !blocked(c.id);
  const chosen = list.filter(c => picked.has(c.id) && canTick(c));

  function toggle(id: string) {
    setPicked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  /** Everyone not signed, skipping those asked in the last 7 days. */
  function tickUnsigned() {
    setPicked(new Set(list.filter(c => canTick(c) && statuses.get(c.id)?.state !== 'signed').slice(0, MAX_PER_CALL).map(c => c.id)));
  }

  return (
    <div className="dt-group" data-agreement-card>
      <h2 className="dt-h" id="ag-card-h" tabIndex={-1}>Sign the agreement again</h2>
      <div className="dt-card" role="group" aria-labelledby="ag-card-h">
        <p className="dt-hint" style={{ padding: '12px 18px 0' }}>Emails a private link to read and agree to the updated agreement and privacy policy. Nothing else is asked.</p>
        {list.length === 0 && <p className="dt-hint dt-empty">No active clients.</p>}
        {list.map(c => {
          const s = statuses.get(c.id) ?? NOT_SENT(c.id);
          const noEmail = !c.email;
          const why = blocked(c.id);
          const off = noEmail || !!why;
          return (
            <label key={c.id} className={`ag-row${off ? ' is-off' : ''}`}>
              <input type="checkbox" checked={picked.has(c.id) && !off} disabled={off || !available} onChange={() => toggle(c.id)} />
              <span className="dt-grow">
                <b className="pii">{c.full_name}</b>
                <span className="dt-soft" style={{ display: 'block' }}>{noEmail ? 'No email address' : why ? `${statusLabel(s)}. ${why}.` : statusLabel(s)}</span>
              </span>
            </label>
          );
        })}
        <div className="ag-foot">
          <SageButton variant="primary" disabled={chosen.length === 0 || chosen.length > MAX_PER_CALL || !available} onClick={() => setConfirming(chosen.map(c => ({ id: c.id, name: c.full_name, status: statusLabel(statuses.get(c.id) ?? NOT_SENT(c.id)) })))}>
            {chosen.length === 0 ? 'Email clients…' : chosen.length === 1 ? 'Email 1 client…' : `Email ${chosen.length} clients…`}
          </SageButton>
          <button type="button" className="dt-link" disabled={!available} onClick={tickUnsigned}>Tick everyone not signed</button>
          <span className="dt-soft" aria-live="polite">
            {!available ? 'Needs a one-off database update first.'
              : chosen.length > MAX_PER_CALL ? `Choose ${MAX_PER_CALL} or fewer at a time.`
              : 'You will see exactly who gets it before anything is sent.'}
          </span>
        </div>
      </div>
      {confirming && (
        <AgreementConfirm
          recipients={confirming}
          fallbackFocusId="ag-card-h"
          onClose={() => setConfirming(null)}
          onSent={() => { setPicked(new Set()); void reload(); }}
        />
      )}
    </div>
  );
}
