'use client';

// One line on a client's page ("Agreement: signed 2 Dec 2026" / "sent 1 Dec,
// not signed yet" / nothing if never asked) and "Ask to sign again", which
// goes through the same confirm as the Forms page. Desktop and phone.

import { useState } from 'react';
import { AgreementConfirm } from './AgreementConfirm';
import { clientLine } from './agreementStatus';
import { useAgreements } from './useAgreements';
import type { ClientRow } from './types';

export function ClientAgreement({ client, phone = false }: { client: ClientRow; phone?: boolean }) {
  const { statuses, available, reload } = useAgreements();
  const [confirming, setConfirming] = useState(false);
  if (client.status !== 'active' || !client.email) return null;
  const line = clientLine(statuses.get(client.id));

  return (
    <div className="ag-line" data-client-agreement>
      <span>{line}</span>
      <button type="button" className={phone ? 'ph-smallbtn' : 'dt-btn'} disabled={!available}
        title={available ? undefined : 'Needs a one-off database update first'}
        onClick={() => setConfirming(true)}>Ask to sign again</button>
      {confirming && (
        <AgreementConfirm
          recipients={[{ id: client.id, name: client.full_name }]}
          onClose={() => setConfirming(false)}
          onSent={() => void reload()}
        />
      )}
    </div>
  );
}
