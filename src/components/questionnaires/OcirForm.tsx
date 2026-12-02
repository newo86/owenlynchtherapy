'use client';

import { useEffect, useState } from 'react';
import { OCIR_ITEMS, OCIR_RESPONSES, OCIR_INSTRUCTION, OCIR_COPYRIGHT, type OcirResponse } from '@/lib/questionnaires/ocir';
import { QShell, QCard, QHeading, PrimaryButton, QInvalid, QMessage } from './ui';

// The OCI-R items and 0 to 4 scale are shown exactly as published; the
// instruction says "Choose" rather than "Circle" because this is a screen.
// One short page: all 18 statements, every one required. Clients don't see
// their scores (the results are for the therapist).

type Answers = Array<OcirResponse | undefined>;
const draftKey = (token: string) => `ol_ocir_draft_${token.slice(0, 36)}`;

export default function OcirForm({ token, firstName }: { token: string; firstName: string }) {
  const [started, setStarted] = useState(false);
  const [answers, setAnswers] = useState<Answers>(() => OCIR_ITEMS.map(() => undefined));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [linkProblem, setLinkProblem] = useState<'expired' | 'invalid' | 'used' | null>(null);

  // A refresh keeps the answers for this tab only; nothing lingers once it is closed.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(draftKey(token));
      const saved = raw ? JSON.parse(raw) : null;
      if (Array.isArray(saved) && saved.length === OCIR_ITEMS.length) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- restore once on mount
        setAnswers(saved.map(v => (Number.isInteger(v) && v >= 0 && v <= 4 ? v : undefined)));
        setStarted(true);
      }
    } catch { /* storage unavailable */ }
  }, [token]);
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'smooth' }); }, [started]);

  function choose(i: number, v: OcirResponse) {
    setAnswers(prev => {
      const next = prev.slice(); next[i] = v;
      try { sessionStorage.setItem(draftKey(token), JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }

  const answered = answers.filter(a => a !== undefined).length;
  const complete = answered === OCIR_ITEMS.length;

  async function submit() {
    if (!complete) return;
    setSubmitting(true); setError(null);
    try {
      const res = await fetch('/api/questionnaires/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, kind: 'ocir', answers: { items: answers } }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (json.reason === 'expired' || json.reason === 'invalid' || json.reason === 'used') {
          setLinkProblem(json.reason);
          try { sessionStorage.removeItem(draftKey(token)); } catch { /* ignore */ }
        }
        setError(json.error ?? 'Something went wrong. Please try again.');
        return;
      }
      try { sessionStorage.removeItem(draftKey(token)); } catch { /* ignore */ }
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
        body={<>Your answers have been sent securely. There’s nothing more you need to do for now.</>}
      />
    );
  }

  return (
    <QShell wide>
      {!started ? (
        <>
          <QHeading title="A short questionnaire" lead={firstName ? `Hi ${firstName}.` : undefined} />
          <QCard className="flex flex-col gap-4 text-base leading-relaxed text-forest/90">
            <p>It asks how much some everyday experiences have bothered you in the past month. There are no right or wrong answers. It takes about five minutes.</p>
            <p>{OCIR_INSTRUCTION}</p>
          </QCard>
          <div className="flex justify-end"><PrimaryButton onClick={() => setStarted(true)}>Begin</PrimaryButton></div>
        </>
      ) : (
        <>
          <QHeading title="In the past month" lead={OCIR_INSTRUCTION} />
          <ol className="flex flex-col gap-4">
            {OCIR_ITEMS.map((text, i) => (
              <li key={i}>
                <fieldset className="bg-white rounded-lg border border-[#E9E2D6] px-4 py-5 md:px-6 flex flex-col gap-4 min-w-0">
                  <legend className="float-left w-full text-base font-medium text-forest [text-wrap:pretty]"><span className="tabular-nums text-ink-soft">{i + 1}.</span> {text}</legend>
                  <div className="clear-both grid grid-cols-1 sm:grid-cols-5 gap-1.5 md:gap-2">
                    {OCIR_RESPONSES.map(r => {
                      const on = answers[i] === r.value;
                      return (
                        <label
                          key={r.value}
                          className={`relative min-h-11 sm:min-h-14 rounded-md border px-3 sm:px-0.5 flex flex-row sm:flex-col items-center justify-start sm:justify-center gap-3 sm:gap-0.5 cursor-pointer transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-forest ${on ? 'bg-forest text-white border-forest' : 'bg-white text-forest border-[#D9D0C2]'}`}
                        >
                          <input type="radio" name={`ocir-${i}`} value={r.value} checked={on} onChange={() => choose(i, r.value)} className="sr-only" />
                          <span className="text-base tabular-nums w-4 sm:w-auto">{r.value}</span>
                          <span className="text-base sm:text-xs leading-tight">{r.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              </li>
            ))}
          </ol>
          <p className="text-sm text-ink-soft" aria-live="polite">{answered} of {OCIR_ITEMS.length} answered</p>
          {error && <p role="alert" className="text-base text-[#A04714]">{error}</p>}
          <div className="flex justify-end">
            <PrimaryButton disabled={!complete || submitting} onClick={submit}>{submitting ? 'Sending…' : 'Send my answers'}</PrimaryButton>
          </div>
        </>
      )}
      <p className="text-sm text-ink-soft">{OCIR_COPYRIGHT}</p>
    </QShell>
  );
}
