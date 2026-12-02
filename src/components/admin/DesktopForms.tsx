'use client';

// Desktop Forms (Sage Diary), built to the prototype's `forms()` view: one row
// per form, EVERY row with the same two buttons, "Send" and "PDF":
//  - Intake form: Send opens the existing "Add a client" flow (it makes the
//    private intake link and emails it after you confirm); PDF is the blank.
//  - Therapeutic agreement, Privacy policy: Send picks a client and opens the
//    existing "sign the agreement again" confirm (it emails BOTH documents with
//    the agree link, and says so); PDF is the document as now.
//  - Values, Therapy preferences (C-NIP-2), OCI-R: Send goes to the existing
//    "Send a questionnaire" panel below with that questionnaire chosen (link or
//    email, test mode, each with its confirm); PDF is a blank printable copy.
// Between: "Sign the agreement again" (AgreementCard). Below: that panel and the questionnaire results (also shown on each client's
// page), and the intake forms received / waiting.

import { useState } from 'react';
import { downloadAdminPdf } from './api';
import { Analytics } from './Analytics';
import { AgreementCard } from './AgreementCard';
import { AgreementConfirm, type Recipient } from './AgreementConfirm';
import { AgreementSendPicker } from './AgreementSendPicker';
import { DesktopPage } from './DesktopPage';
import { FormsTable } from './FormsTable';
import type { ClientRow, SubmissionRow, TokenRow, FormsTab } from './types';

interface Props {
  clients: ClientRow[];
  submissions: SubmissionRow[];
  tokens: TokenRow[];
  formsTab?: FormsTab;
  /** The existing intake send flow ("Add a client"). */
  onNewClient: () => void;
}

type SendKind = 'intake' | 'agreement' | 'values' | 'cnip' | 'ocir';
type Row = {
  id: string; title: string; desc: string;
  send: SendKind;
  pdf: { form: string; file: string };
};
const ROWS: Row[] = [
  { id: 'intake', title: 'Intake form', desc: 'Contact details, GP, what brings them', send: 'intake', pdf: { form: 'intake', file: 'intake-form-blank.pdf' } },
  { id: 'agreement', title: 'Therapeutic agreement', desc: 'Fees, cancellations, confidentiality', send: 'agreement', pdf: { form: 'agreement', file: 'therapeutic-agreement.pdf' } },
  { id: 'privacy', title: 'Privacy policy', desc: 'How client information is kept and deleted', send: 'agreement', pdf: { form: 'privacy', file: 'privacy-policy.pdf' } },
  { id: 'values', title: 'Values questionnaire', desc: 'What matters to them, at the start', send: 'values', pdf: { form: 'values', file: 'values-questionnaire-blank.pdf' } },
  { id: 'cnip', title: 'Therapy preferences (C–NIP–2)', desc: 'What they want from therapy', send: 'cnip', pdf: { form: 'cnip', file: 'therapy-preferences-cnip2-blank.pdf' } },
  { id: 'ocir', title: 'Everyday experiences (OCI-R)', desc: 'How much some experiences have bothered them', send: 'ocir', pdf: { form: 'ocir', file: 'everyday-experiences-blank.pdf' } },
];

export const FORM_ROW_COUNT = ROWS.length;

export function DesktopForms({ clients, submissions, tokens, formsTab, onNewClient }: Props) {
  return (
    <DesktopPage title="Forms" subtitle="Send to a client, or download a PDF">
      <FormsBody clients={clients} submissions={submissions} tokens={tokens} formsTab={formsTab} onNewClient={onNewClient} />
    </DesktopPage>
  );
}

/** The Forms page without its band (also the phone's Forms sub-page). */
export function FormsBody({ clients, submissions, tokens, formsTab, onNewClient }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [preset, setPreset] = useState<{ kind: 'values' | 'cnip' | 'ocir'; n: number } | undefined>();
  // "Send" on the agreement / privacy rows: pick a client, then the existing confirm.
  const [picking, setPicking] = useState<Row | null>(null);
  const [pickedRow, setPickedRow] = useState('agreement');
  const [confirming, setConfirming] = useState<Recipient[] | null>(null);

  function send(row: Row) {
    const kind = row.send;
    if (kind === 'intake') { onNewClient(); return; }
    if (kind === 'agreement') { setPickedRow(row.id); setPicking(row); return; }
    setPreset(p => ({ kind, n: (p?.n ?? 0) + 1 }));
    window.setTimeout(() => {
      const select = document.querySelector<HTMLElement>('.admin-qa-send select');
      select?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      select?.focus();
    }, 60);
  }

  return (
    <div className="dt-stack ph-forms">
      <div className="dt-card">
        {ROWS.map(r => (
          <div key={r.id} className="dt-lrow dt-lrow-static dt-lrow-forms">
            <div className="dt-grow"><b>{r.title}</b><div className="dt-soft">{r.desc}</div></div>
            <button type="button" id={`form-send-${r.id}`} className="dt-btn" aria-label={`Send ${r.title}`} onClick={() => send(r)}>Send</button>
            <button type="button" className="dt-btn" disabled={busy === r.id} aria-label={`${r.title} as a PDF`}
              onClick={async () => { setBusy(r.id); await downloadAdminPdf(`/api/admin/forms/blank?form=${r.pdf.form}`, r.pdf.file); setBusy(null); }}>
              {busy === r.id ? 'Preparing…' : 'PDF'}
            </button>
          </div>
        ))}
      </div>

      {picking && (
        <AgreementSendPicker
          clients={clients}
          documentName={picking.title}
          onClose={() => setPicking(null)}
          onChoose={r => { setConfirming([r]); setPicking(null); }}
        />
      )}
      {confirming && (
        <AgreementConfirm
          recipients={confirming}
          fallbackFocusId={`form-send-${pickedRow}`}
          onClose={() => setConfirming(null)}
          onSent={() => { /* the Sign-again card reloads its own statuses when it next opens */ }}
        />
      )}

      <AgreementCard clients={clients} />

      <Analytics clients={clients} embedded sendPreset={preset} />

      <div className="dt-group">
        <h2 className="dt-h">Intake forms received</h2>
        <FormsTable submissions={submissions} tokens={tokens} initialTab={formsTab} />
      </div>
    </div>
  );
}
