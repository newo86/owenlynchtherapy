'use client';

import { useState } from 'react';
import { PRACTICE } from '@/practice.config';
import AgreementMessage, { type MessageKind } from './AgreementMessage';

// The consent step of "sign the agreement again". The three boxes use the
// intake form's wording. Nothing is ticked for the client; "I agree" stays
// disabled until all three are. Real checkboxes with labels, visible focus.

const linkCls = 'underline underline-offset-2 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2A4D3C]';
const boxCls = 'mt-1 h-5 w-5 flex-shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2A4D3C]';

export default function AgreementForm({ token, firstName }: { token: string; firstName: string }) {
  const [agreement, setAgreement] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [storage, setStorage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [end, setEnd] = useState<MessageKind | null>(null);

  if (end) return <AgreementMessage kind={end} />;

  const all = agreement && privacy && storage;
  const docUrl = (doc: 'agreement' | 'privacy') => `/api/agreement/document?t=${encodeURIComponent(token)}&doc=${doc}`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!all || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/agreement/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, consent_therapeutic_agreement: agreement, consent_privacy_policy: privacy, consent_data_storage: storage }),
        cache: 'no-store',
      });
      if (res.ok) { setEnd('done'); return; }
      const json = await res.json().catch(() => ({}));
      if (json.reason === 'signed') { setEnd('signed'); return; }
      if (json.reason === 'invalid') { setEnd('invalid'); return; }
      if (json.reason === 'expired') { setEnd('expired'); return; }
      setError(json.error ?? 'That did not go through. Please try again.');
    } catch {
      setError('That did not go through. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="px-5 py-14 sm:py-20" style={{ backgroundColor: '#F5F0E8' }}>
      <div className="mx-auto max-w-xl">
        <span className="block w-10 h-px mb-6" style={{ backgroundColor: '#D4A843' }} aria-hidden="true" />
        <h1 className="font-heading font-light text-3xl mb-4" style={{ color: '#2A4D3C' }}>
          {firstName ? `Hi ${firstName}, please read and agree` : 'Please read and agree'}
        </h1>
        <p className="text-base mb-4" style={{ color: '#333', lineHeight: 1.8 }}>
          I have updated my therapeutic agreement and privacy policy. Please read both, then tick the boxes below to confirm you agree.
        </p>
        <ul className="mb-8 space-y-2 text-base" style={{ color: '#333' }}>
          <li><a className={linkCls} style={{ color: '#2A4D3C', fontWeight: 600 }} href={docUrl('agreement')} target="_blank" rel="noopener noreferrer">Read the Therapeutic Agreement (PDF, opens in a new tab)</a></li>
          <li><a className={linkCls} style={{ color: '#2A4D3C', fontWeight: 600 }} href={docUrl('privacy')} target="_blank" rel="noopener noreferrer">Read the Privacy Policy (PDF, opens in a new tab)</a></li>
        </ul>

        <form onSubmit={submit} className="rounded-xl bg-white p-6 sm:p-8" style={{ border: '1px solid #E0D8CE' }}>
          <fieldset className="space-y-6">
            <legend className="sr-only">Your agreement</legend>
            <div className="flex items-start gap-3">
              <input id="ag-agreement" type="checkbox" className={boxCls} style={{ accentColor: '#2A4D3C' }} checked={agreement} onChange={e => setAgreement(e.target.checked)} />
              <label htmlFor="ag-agreement" className="text-base cursor-pointer" style={{ color: '#333', lineHeight: 1.7 }}>
                I confirm I have read and agree to the <strong>Therapeutic Agreement</strong>.
              </label>
            </div>
            <div className="flex items-start gap-3">
              <input id="ag-privacy" type="checkbox" className={boxCls} style={{ accentColor: '#2A4D3C' }} checked={privacy} onChange={e => setPrivacy(e.target.checked)} />
              <label htmlFor="ag-privacy" className="text-base cursor-pointer" style={{ color: '#333', lineHeight: 1.7 }}>
                I confirm I have read and agree to the <strong>Privacy Policy</strong>.
              </label>
            </div>
            <div className="flex items-start gap-3">
              <input id="ag-storage" type="checkbox" className={boxCls} style={{ accentColor: '#2A4D3C' }} checked={storage} onChange={e => setStorage(e.target.checked)} />
              <label htmlFor="ag-storage" className="text-base cursor-pointer" style={{ color: '#333', lineHeight: 1.7 }}>
                I understand that the information I provide, including information about my health, will be stored securely and used only for my therapy with {PRACTICE.businessName}. I can ask to see it, correct it or have it deleted at any time by contacting{' '}
                <a href={`mailto:${PRACTICE.email}`} className={linkCls} style={{ color: '#2A4D3C' }}>{PRACTICE.email}</a>. Some records may need to be kept for a set time, as the Privacy Policy explains.
              </label>
            </div>
          </fieldset>

          <div aria-live="polite">
            {error && <p role="alert" className="mt-5 text-base" style={{ color: '#9B2C1D' }}>{error}</p>}
          </div>

          <button
            type="submit"
            disabled={!all || busy}
            className="mt-6 w-full rounded-lg px-6 py-4 text-base font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2A4D3C]"
            style={{ backgroundColor: '#2A4D3C', minHeight: 48 }}
          >
            {busy ? 'Saving…' : 'I agree'}
          </button>
          {!all && <p className="mt-3 text-sm" style={{ color: '#555' }}>Tick all three boxes to continue.</p>}
        </form>

        <p className="mt-6 text-sm" style={{ color: '#555', lineHeight: 1.7 }}>
          Questions? Reply to my email or write to <a href={`mailto:${PRACTICE.email}`} className={linkCls} style={{ color: '#2A4D3C' }}>{PRACTICE.email}</a>.
        </p>
      </div>
    </div>
  );
}
