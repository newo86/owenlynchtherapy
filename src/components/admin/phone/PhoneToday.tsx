'use client';

// Phone Today, built to the prototype's Today screen: today's clients as a card
// of swipeable rows with the hint under it, then "Free this week" chips that
// open the Book sheet on that time. Below, what the old phone home also kept
// reachable: one quiet line ("3 not paid · 1 calendar difference · Review") that
// opens the full "Needs a decision" page, and a quiet line for changes followed
// from Google. A warning row shows when Google Calendar is not
// connected, and the morning reminder run shouts only when it went wrong.

import { Fragment, useEffect, useMemo, useRef } from 'react';
import { dedupeSessions } from '../api';
import { dublinYmd, freeChipHow, longDay, shortDay, slotsNextWeek } from '../desktopToday';
import { suggestChange } from '../suggestChange';
import { SuggestedChange } from '../SuggestedChange';
import { reminderStripState } from '../Dashboard';
import { attentionNotices } from '../needsAttention';
import { useFollowedCount, usePromptCounts } from '../usePaymentPrompt';
import type { FreeTimes } from '../useFreeTimes';
import type { DriftItem } from '@/lib/calendarDrift';
import type { CalendarEvent, CalendarStatus, ClientRow, ReminderHealth, SessionRow, TokenRow } from '../types';
import { PhoneBand } from './PhoneBand';
import { SwipeRow, type PhoneOption } from './SwipeRow';
import { useOpenRow } from './useOpenRow';

/** The one-time peek that shows the first row can be swiped (once per page load). */
let peeked = false;

interface Props {
  clients: ClientRow[];
  tokens: TokenRow[];
  events: CalendarEvent[];
  drift: DriftItem[];
  calendar: CalendarStatus | null;
  reminderHealth: ReminderHealth | null;
  flash: { kind: 'success' | 'error'; msg: string } | null;
  loadError: boolean;
  onRetry: () => void;
  free: FreeTimes;
  onOpenSession: (id: string, option?: PhoneOption | null) => void;
  /** Open the Book sheet, optionally on a free time ("YYYY-MM-DDTHH:MM"). */
  onBook: (slot?: string) => void;
  onReload: () => void;
  onConnectCalendar: () => void;
  /** Open the "Needs a decision" page. */
  onReview: () => void;
}

export function PhoneToday({
  clients, tokens, events, drift, calendar, reminderHealth, flash, loadError, onRetry, free,
  onOpenSession, onBook, onReload, onConnectCalendar, onReview,
}: Props) {
  const rows = useOpenRow();
  const listRef = useRef<HTMLDivElement>(null);
  const todayYmd = dublinYmd(new Date().toISOString());
  const today = useMemo(() => {
    const out: Array<{ s: SessionRow; c: ClientRow }> = [];
    for (const c of clients) for (const s of dedupeSessions(c.sessions)) {
      if (s.status !== 'cancelled' && dublinYmd(s.session_date) === todayYmd) out.push({ s, c });
    }
    return out.sort((a, b) => new Date(a.s.session_date).getTime() - new Date(b.s.session_date).getTime());
  }, [clients, todayYmd]);
  const weekSlots = useMemo(() => slotsNextWeek(free.slots, todayYmd).slice(0, 6), [free.slots, todayYmd]);
  const suggestion = useMemo(() => suggestChange(clients, free.hours, free.checkInput), [clients, free.hours, free.checkInput]);
  const strip = reminderStripState(reminderHealth);
  const pay = usePromptCounts(clients);
  const followed = useFollowedCount(clients);
  const notices = useMemo(() => attentionNotices(clients, tokens, events, new Date()), [clients, tokens, events]);
  const parts = [
    pay.unpaid > 0 && `${pay.unpaid} not paid`,
    pay.failed > 0 && `${pay.failed} receipt not sent`,
    drift.length > 0 && `${drift.length} calendar ${drift.length === 1 ? 'difference' : 'differences'}`,
    notices.length > 0 && `${notices.length} to check`,
    followed > 0 && `${followed} ${followed === 1 ? 'change' : 'changes'} followed from Google`,
  ].filter(Boolean) as string[];

  // A one-time peek so the swipe is discoverable (skipped with reduced motion).
  useEffect(() => {
    if (peeked || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let hide: number | undefined;
    const show = window.setTimeout(() => {
      const row = listRef.current?.querySelector<HTMLElement>('.ph-row');
      if (!row) return;
      peeked = true;
      row.style.transform = 'translateX(-88px)';
      hide = window.setTimeout(() => { if (row.style.transform === 'translateX(-88px)') row.style.transform = ''; }, 900);
    }, 700);
    return () => { window.clearTimeout(show); window.clearTimeout(hide); };
  }, []);

  return (
    <>
      <PhoneBand title="Today" sub={longDay(todayYmd)} />
      <div className="ph-content">
        {loadError && (
          <div className="admin-banner ph-banner is-alert" role="alert">
            Couldn&apos;t refresh the dashboard: the numbers below are from the last successful load.{' '}
            <button type="button" className="admin-link" onClick={onRetry}>Retry</button>
          </div>
        )}
        {flash && <div className={`admin-banner ph-banner is-${flash.kind === 'success' ? 'ok' : 'alert'}`} role="status">{flash.msg}</div>}
        {/* "Not connected" is a warning Owen must see. */}
        {calendar && !calendar.connected && (
          <button type="button" className="sd-notice" style={{ margin: 0 }} onClick={onConnectCalendar}>
            Google Calendar isn&apos;t connected. Tap to reconnect.
          </button>
        )}
        {strip && strip.tone !== 'ok' && (
          <div className={`admin-banner ph-banner is-${strip.tone}`} role="alert">
            <span className="admin-banner-dot" aria-hidden />{strip.msg}
          </div>
        )}

        <div className="ph-group">
          <div className="ph-card" role="list" aria-label="Today's clients" ref={listRef}>
            {today.length === 0 && <p className="ph-empty">No clients today.</p>}
            {today.map(({ s, c }) => (
              <div key={s.id} role="listitem">
                <SwipeRow s={s} c={c} {...rows.props(s.id)} onOpen={opt => onOpenSession(s.id, opt)} />
              </div>
            ))}
          </div>
          <p className="ph-hint">Swipe a client left for options, or tap them.</p>
        </div>

        <div className="ph-group">
          <h2 className="ph-group-title">Free soon</h2>
          {free.loading ? (
            <p className="ph-hint">Checking your calendar…</p>
          ) : free.unavailable ? (
            <p className="ph-hint">Couldn&apos;t read Google Calendar, so free times aren&apos;t shown. Check it&apos;s connected.</p>
          ) : weekSlots.length === 0 ? (
            <p className="ph-hint">Nothing free in the next few days.</p>
          ) : (
            <div className="ph-chips ph-free-grid">
              {weekSlots.map(f => (
                <button key={f.local} type="button" className="ph-chip ph-free"
                  aria-label={`Book ${shortDay(f.local)}, ${f.local.slice(11, 16)}. ${freeChipHow(f, true)}`}
                  onClick={() => onBook(f.local)}>
                  <b>{shortDay(f.local).replace(',', '')} · {f.local.slice(11, 16)}</b>
                  <span>{freeChipHow(f)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {parts.length > 0 && (
          <button type="button" className="ph-nd-line" onClick={onReview} data-needs-decision>
            <span>{parts.map((p, i) => <Fragment key={p}><span className="ph-nd-part">{p}{i < parts.length - 1 ? ' ·' : ''}</span>{i < parts.length - 1 ? ' ' : ''}</Fragment>)}</span>
            <span className="ph-nd-go">Review <span aria-hidden>›</span></span>
          </button>
        )}
        <SuggestedChange phone suggestion={suggestion} />
      </div>
    </>
  );
}
