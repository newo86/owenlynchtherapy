'use client';

// One line on a client's page ("Agreement: signed 2 Dec" / "sent 1 Dec, not
// signed yet. You can ask again from 8 Dec." / "Agreement") and "Ask to sign
// the agreement again", which goes through the same confirm as the Forms page.
// Desktop and phone. Nothing in the client record says whether they agreed at
// intake, so a never-asked client just reads "Agreement".

import { useState } from 'react';
import { AgreementConfirm } from './AgreementConfirm';
import { askAgainFrom, clientLine, statusLabel, NOT_SENT } from './agreementStatus';
import { useAgreements } from './useAgreements';
import type { ClientRow } from './types';

export function ClientAgreement({ client, phone = false }: { client: ClientRow; phone?: boolean }) {
  const { statuses, available, reload } = useAgreements();
  const [confirming, setConfirming] = useState(false);
  if (client.status !== 'active' || !client.email) return null;
  const status = statuses.get(client.id);
  const waiting = askAgainFrom(status) !== null;
  const lineId = `ag-line-${client.id}`;

  return (
    <div className="ag-line" data-client-agreement>
      <span id={lineId} tabIndex={-1}>{clientLine(status)}</span>
      <button type="button" className={phone ? 'ph-smallbtn' : 'dt-btn'} disabled={!available || waiting}
        aria-describedby={lineId}
        title={available ? undefined : 'Needs a one-off database update first'}
        onClick={() => setConfirming(true)}>Ask to sign the agreement again</button>
      {confirming && (
        <AgreementConfirm
          recipients={[{ id: client.id, name: client.full_name, status: statusLabel(status ?? NOT_SENT(client.id)) }]}
          fallbackFocusId={lineId}
          onClose={() => setConfirming(false)}
          onSent={() => void reload()}
        />
      )}
    </div>
  );
}
