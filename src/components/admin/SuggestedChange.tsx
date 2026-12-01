'use client';

// "Suggested change" on Today (phone and desktop): a way to free one more hour
// every week, worked out by suggestChange.ts from the working hours and the
// diary. It only suggests: nothing changes and nothing is sent from this card.
// There is no button to move the client yet, on purpose: moving single
// sessions wouldn't stick (the series job keeps booking the old time), and
// changing a series' time is a separate, careful step still to be built.
// "Not now" hides this suggestion on this device for 14 days, then it can
// come back (a convenience; browser storage may be cleared).

import { useEffect, useState } from 'react';
import { firstName, shortDay } from './desktopToday';
import type { Suggestion } from './suggestChange';

const KEY = 'sd-suggestion-snoozed';
const SNOOZE_MS = 14 * 86_400_000;

/** Suggestions snoozed in the last 14 days: key -> when "Not now" was tapped (ms). */
function snoozed(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const now = Date.now();
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>)
      .filter((e): e is [string, number] => typeof e[1] === 'number' && now - e[1] < SNOOZE_MS));
  } catch { return {}; }
}

interface Props {
  suggestion: Suggestion | null;
  phone?: boolean;
}

export function SuggestedChange({ suggestion, phone }: Props) {
  const [hidden, setHidden] = useState<Record<string, number> | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- read browser storage after mount (SSR-safe)
  useEffect(() => { setHidden(snoozed()); }, []);
  if (!suggestion || hidden === null || suggestion.key in hidden) return null;

  const s = suggestion;
  const who = firstName(s.move.name);
  const partner = firstName(s.partner.name);
  const day = s.weekday.slice(0, 3);
  const notNow = () => {
    const next = { ...hidden, [s.key]: Date.now() };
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
          starting {shortDay(s.move.startYmd).replace(',', '')}. <b className="sc-name pii">{partner}</b> has that hour on the other weeks,
          so the two never clash.
        </p>
        <p className="sc-hint">
          Ask <span className="pii">{who}</span> first. This card only suggests; it changes nothing in your diary.
        </p>
        <div className="sc-btns">
          <button type="button" className="sc-quiet" onClick={notNow}>Not now (hide for 2 weeks)</button>
        </div>
      </div>
    </section>
  );
}
