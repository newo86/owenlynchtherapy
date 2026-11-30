'use client';

import { useEffect, useState } from 'react';
import { OCIR_ITEMS, OCIR_RESPONSES, OCIR_LABELS, type OcirResponse } from '@/lib/questionnaires/ocir';
import { QShell, QCard, QHeading, QProgress, PrimaryButton, NavRow, QInvalid, QMessage } from './ui';

// OCI-R © Edna B. Foa 2002. Statements and the 0–4 labels are shown exactly as
// on the form ("Circle the number" reads "Choose the number" on a screen).
// Six statements per screen for phones. The client never sees a score:
// results go to the therapist's dashboard only.

const PER_PAGE = 6;
const PAGES = Math.ceil(OCIR_ITEMS.length / PER_PAGE); // 3

export default function OcirForm({ token, firstName }: { token: string; firstName: string }) {
  const [page, setPage] = useState(0); // 0 intro, 1..PAGES statements
  const [items, setItems] = useState<Record<string, OcirResponse>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [linkProblem, setLinkProblem] = useState<'expired' | 'invalid' | null>(null);

  useEffect(() => { window.scrollTo({ top: 0, behavior: 'smooth' }); }, [page]);

  async function submit() {
    setSubmitting(true); setError(null);
    try {
      const res = await fetch('/api/questionnaires/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, kind: 'ocir', answers: { items } }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (json.reason === 'expired' || json.reason === 'invalid') setLinkProblem(json.reason);
        setError(json.error ?? 'Something went wrong. Please try again.');
        return;
      }
      setDone(true);
    } catch {
      setError('Couldn’t reach the server. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (linkProblem) return <QInvalid reason={linkProblem} />;
  if (done) {
    return (
      <QMessage
        heading={firstName ? `Thank you, ${firstName}` : 'Thank you'}
        body={<>Your answers have been sent securely, so there’s nothing more you need to do. If anything in the questionnaire brought something up for you, you’re welcome to bring it to our next session.</>}
      />
    );
  }

  const pageItems = page >= 1 ? OCIR_ITEMS.slice((page - 1) * PER_PAGE, page * PER_PAGE) : [];
  const pageDone = pageItems.every(it => items[String(it.n)] !== undefined);

  return (
    <QShell>
      {page === 0 && (
        <>
          <QHeading
            title="How things have been"
            lead={firstName ? `Hi ${firstName}. This takes about five minutes.` : 'This takes about five minutes.'}
          />
          <QCard className="flex flex-col gap-4 text-base leading-relaxed text-forest/90">
            <p>
              The following statements refer to experiences that many people have in their everyday lives.
              Choose the number that best describes <b className="font-semibold">how much</b> that experience has <b className="font-semibold">distressed or bothered</b> you during the <b className="font-semibold">past month</b>.
              The numbers refer to the following verbal labels:
            </p>
            <ul className="grid gap-1 sm:grid-cols-2 text-forest">
              {OCIR_RESPONSES.map(n => <li key={n}><b className="font-medium tabular-nums">{n}</b> = {OCIR_LABELS[n]}</li>)}
            </ul>
            <p className="text-ink-soft">There are no right or wrong answers. Go with your first sense of it.</p>
          </QCard>
          <div className="flex justify-end"><PrimaryButton onClick={() => setPage(1)}>Begin</PrimaryButton></div>
        </>
      )}

      {page >= 1 && (
        <>
          <QProgress step={page} total={PAGES} label="During the past month" />
          <p className="sm:hidden -mt-4 text-sm text-ink-soft flex flex-wrap gap-x-3 gap-y-1">
            {OCIR_RESPONSES.map(r => <span key={r} className="whitespace-nowrap"><b className="font-medium tabular-nums">{r}</b> {OCIR_LABELS[r]}</span>)}
          </p>
          <div className="flex flex-col gap-4">
            {pageItems.map(it => (
              <ItemRow key={it.n} n={it.n} text={it.text} value={items[String(it.n)]}
                onChange={v => setItems(p => ({ ...p, [String(it.n)]: v }))} />
            ))}
          </div>
          {page === PAGES && error && <p role="alert" className="text-base text-[#A04714]">{error}</p>}
          <NavRow onBack={() => setPage(p => p - 1)}>
            {page < PAGES
              ? <PrimaryButton disabled={!pageDone} onClick={() => setPage(p => p + 1)}>Next</PrimaryButton>
              : <PrimaryButton disabled={!pageDone || submitting} onClick={submit}>{submitting ? 'Sending…' : 'Send my answers'}</PrimaryButton>}
          </NavRow>
        </>
      )}

      <p className="text-sm text-ink-soft">OCI-R. Copyright by Edna B. Foa 2002.</p>
    </QShell>
  );
}

function ItemRow({ n, text, value, onChange }: { n: number; text: string; value?: OcirResponse; onChange: (v: OcirResponse) => void }) {
  const labelId = `ocir-${n}`;
  return (
    <div className="bg-white rounded-lg border border-[#E9E2D6] px-4 py-5 md:px-6 flex flex-col gap-4">
      <p id={labelId} className="text-base font-medium text-forest [text-wrap:pretty]">
        <span className="text-ink-soft tabular-nums">{n}.</span> {text}
      </p>
      <div role="radiogroup" aria-labelledby={labelId} className="grid grid-cols-5 gap-1.5 md:gap-2">
        {OCIR_RESPONSES.map(r => {
          const on = value === r;
          return (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={`${r}, ${OCIR_LABELS[r]}`}
              onClick={() => onChange(r)}
              className={`min-h-12 sm:min-h-14 rounded-md border flex flex-col items-center justify-center gap-0.5 px-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest ${on ? 'bg-forest text-white border-forest' : 'bg-white text-forest border-[#D9D0C2]'}`}
            >
              <span className="text-base tabular-nums">{r}</span>
              <span className={`hidden sm:block text-xs leading-tight text-center ${on ? 'text-white/85' : 'text-ink-soft'}`}>{OCIR_LABELS[r]}</span>
            </button>
          );
        })}
      </div>
      <p className="sm:hidden -mt-2 text-sm text-ink-soft min-h-5" aria-hidden>{value !== undefined ? `${value} = ${OCIR_LABELS[value]}` : ''}</p>
    </div>
  );
}
