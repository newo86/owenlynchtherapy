'use client';

// "Suggested change" on Today (phone and desktop): a way to free one more hour
// every week, worked out by suggestChange.ts from the working hours and the
// diary. It only suggests. Nothing changes and nothing is sent from this card:
// Owen asks the client first, then moves their sessions himself. "Not now"
// hides this suggestion on this device (a convenience; it can come back if
// browser storage is cleared).

import { useEffect, useState } from 'react';
import { firstName, shortDay } from './desktopToday';
import type { Suggestion } from './suggestChange';

const KEY = 'sd-suggestion-dismissed';

function dismissed(): string[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]; } catch { return []; }
}

interface Props {
  suggestion: Suggestion | null;
  phone?: boolean;
  /** Open the moved client's next session (its page has Reschedule). */
  onOpenSession: (sessionId: string) => void;
}

export function SuggestedChange({ suggestion, phone, onOpenSession }: Props) {
  const [hidden, setHidden] = useState<string[] | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- read browser storage after mount (SSR-safe)
  useEffect(() => { setHidden(dismissed()); }, []);
  if (!suggestion || hidden === null || hidden.includes(suggestion.key)) return null;

  const s = suggestion;
  const who = firstName(s.move.name);
  const partner = firstName(s.partner.name);
  const day = s.weekday.slice(0, 3);
  const notNow = () => {
    const next = [...hidden, s.key].slice(-20);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* still hidden for this visit */ }
    setHidden(next);
  };

  return (
    <section className={phone ? 'ph-group' : 'dt-group'} aria-labelledby="sc-title">
      <h2 className={phone ? 'ph-group-title' : 'dt-h'}>Suggested change</h2>
      <div className="sc-card">
        <h3 id="sc-title" className="sc-title">Free up {day} {s.freed} every week</h3>
        <p className="sc-body">
          Move <b className="sc-name pii">{s.move.name}</b> from {s.move.from} to {s.move.to} on {s.weekday}s,
          from {shortDay(s.move.startYmd).replace(',', '')}. They come every 2 weeks on the weeks <b className="sc-name pii">{partner}</b> isn&apos;t
          there, so they&apos;d never meet.
        </p>
        <p className="sc-hint">
          Ask <span className="pii">{who}</span> first. Nothing changes from this card: if they agree, move their sessions from their session page.
        </p>
        <div className="sc-btns">
          <button type="button" className="sc-btn" onClick={() => onOpenSession(s.move.nextSessionId)}>
            Open <span className="pii">{who}</span>&apos;s next session
          </button>
          <button type="button" className="sc-quiet" onClick={notNow}>Not now</button>
        </div>
      </div>
    </section>
  );
}
