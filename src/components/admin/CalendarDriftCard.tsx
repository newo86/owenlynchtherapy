'use client';

// "Google Calendar doesn't match the app": what the follower
// (src/lib/followGoogle.ts) could not settle by itself. Google leads (3 Dec
// 2026), so moves, new events and deletions are copied automatically; what is
// left here is a session in the app that Google doesn't have ("isn't in your
// Google Calendar": Add it to Google / Cancel session), anything involving a
// paid session, and changes held back by a safety cap. Nothing here changes by
// itself; each line offers the two sensible choices as buttons and the server
// re-checks every choice before acting.

import { useState } from 'react';
import { formatShortDay, utcToDublinLocal } from '@/lib/dateUtils';
import type { DriftItem, DriftKind } from '@/lib/calendarDrift';
import type { FixChoice } from '@/lib/calendarFix';
import { adminFetch } from './api';

const SHOW_FIRST = 4;

function when(iso?: string): string {
  if (!iso) return '';
  const local = utcToDublinLocal(new Date(iso).toISOString());
  const [y, m, d] = local.slice(0, 10).split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const [h, min] = local.slice(11, 16).split(':').map(Number);
  const t = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  return `${day}, ${t}`;
}

const COPY: Record<DriftKind, {
  line: (i: DriftItem) => string;
  /** The line starts with the client's first name instead of "Full Name ·". */
  firstName?: boolean;
  actions: Array<{ choice: FixChoice; label: string }>;
}> = {
  // Google leads (3 Dec 2026): a session the app has and Google doesn't is
  // never cancelled by itself. It is asked about, here.
  not_in_google: {
    firstName: true,
    line: i => `’s session on ${when(i.appStart)} isn’t in your Google Calendar. Your client isn’t told either way.`,
    actions: [{ choice: 'add_to_google', label: 'Add it to Google' }, { choice: 'cancel_in_app', label: 'Cancel session' }],
  },
  moved_in_google: {
    line: i => `Google has it at ${when(i.googleStart)}. The app says ${when(i.appStart)}. Your client isn't told either way.`,
    actions: [{ choice: 'keep_google', label: "Use Google's time" }, { choice: 'reset_google', label: 'Put Google back' }],
  },
  cancelled_still_in_google: {
    line: i => `${when(i.appStart)}: cancelled here, still in Google Calendar.`,
    actions: [{ choice: 'remove_from_google', label: 'Remove from Google' }, { choice: 'restore_in_app', label: 'Bring it back here' }],
  },
  only_in_google: {
    line: i => `${when(i.googleStart)}: in Google Calendar, not in the app.`,
    actions: [{ choice: 'add_to_app', label: 'Add to the app' }, { choice: 'remove_from_google', label: 'Remove from Google' }],
  },
};

interface Props {
  items: DriftItem[];
  /** Reload the dashboard after a choice is applied. */
  onResolved: () => void;
  /** Phone: a one-line banner that opens on tap, so it never pushes today's
   *  clients off the first screen. */
  compact?: boolean;
  /** Desktop "Needs a decision": no card of its own, a smaller heading. */
  bare?: boolean;
  /** Desktop: show at most this many differences (no "show more" here). */
  limit?: number;
  /** "Needs a decision": one line per difference ("Aoife E. · Tue 24 Nov · Not in Google"); tapping it opens the explanation and the choices. */
  oneLine?: boolean;
}

const SHORT: Record<DriftKind, string> = {
  not_in_google: 'Not in Google', moved_in_google: 'Moved in Google',
  cancelled_still_in_google: 'Still in Google', only_in_google: 'Only in Google',
};
/** "Aoife Example" becomes "Aoife E." */
function shortName(full: string): string {
  const [first, ...rest] = full.trim().split(/\s+/);
  const last = rest[rest.length - 1];
  return last ? `${first} ${last[0].toUpperCase()}.` : first;
}

export function CalendarDriftCard({ items, onResolved, compact = false, bare = false, limit, oneLine = false }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ key: string; msg: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);

  if ((items.length === 0 || limit === 0) && !done) return null;
  const shown = limit !== undefined ? items.slice(0, limit) : all ? items : items.slice(0, SHOW_FIRST);
  const collapsed = compact && !open && items.length > 0;

  async function apply(item: DriftItem, choice: FixChoice) {
    setBusy(item.key + choice);
    setProblem(null);
    try {
      const res = await adminFetch('/api/admin/calendar/fix', { method: 'POST', body: JSON.stringify({ key: item.key, choice }) });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        setDone(json.message ?? 'Done.');
        window.setTimeout(() => setDone(null), 6000);
        onResolved();
      } else if (json.resolved) {
        onResolved();                      // already changed elsewhere: just refresh
      } else {
        setProblem({ key: item.key, msg: json.message ?? json.error ?? 'That did not work. Nothing was changed.' });
      }
    } catch {
      setProblem({ key: item.key, msg: 'No connection. Nothing was changed.' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className={`${bare ? 'is-bare' : 'admin-card'} drift-card${collapsed ? ' is-collapsed' : ''}`} aria-label="Differences between the app and Google Calendar">
      {collapsed ? (
        <button type="button" className="drift-banner" onClick={() => setOpen(true)}>
          <span className="drift-banner-dot" aria-hidden />
          <span>{items.length} {items.length === 1 ? 'difference' : 'differences'} with Google</span>
          <span className="drift-banner-go">Review</span>
        </button>
      ) : items.length > 0 && (
        <>
          {!bare && (
            <>
              <div className="admin-card-head">
                <h2 className="admin-h2">Google Calendar doesn&apos;t match the app</h2>
              </div>
              <p className="drift-note">
                The app follows your Google Calendar. These few need you to choose; nothing changes until you tap.
              </p>
            </>
          )}
        </>
      )}
      {done && <p className="drift-done" role="status">{done}</p>}
      {!collapsed && <ul className="drift-list">
        {shown.map(i => (
          <li key={i.key} className={`drift-item${oneLine ? ' nd-li' : bare ? ' is-notice' : ''}`}>
            {oneLine && (
              <button type="button" className="nd-row" aria-expanded={openKey === i.key}
                onClick={() => setOpenKey(k => (k === i.key ? null : i.key))}>
                <span className="nd-main">
                  <b className="pii">{shortName(i.clientName)}</b>
                  <span aria-hidden> · </span>{formatShortDay((i.appStart ?? i.googleStart) as string)}
                  <span aria-hidden> · </span>{SHORT[i.kind]}
                </span>
                <span className="nd-chev" aria-hidden>›</span>
              </button>
            )}
            {bare && !oneLine && <span className="dt-ndot" aria-hidden />}
            {(!oneLine || openKey === i.key) && (
            <div className={bare && !oneLine ? 'dt-notice-body' : oneLine ? 'nd-more' : undefined}>
            {COPY[i.kind].firstName
              ? <p className="drift-line"><b className="pii">{i.clientName.trim().split(/\s+/)[0]}</b>{COPY[i.kind].line(i)}</p>
              : <p className="drift-line"><b className="pii">{i.clientName}</b> · {COPY[i.kind].line(i)}</p>}
            <div className="drift-actions">
              {COPY[i.kind].actions.map((a, n) => (
                <button
                  key={a.choice}
                  type="button"
                  className={bare ? `dt-btn${n === 0 && i.kind === 'not_in_google' ? ' is-main' : ''}` : n === 0 && i.kind === 'not_in_google' ? 'admin-btn-primary' : 'admin-btn-secondary'}
                  disabled={busy !== null}
                  onClick={() => void apply(i, a.choice)}
                >
                  {busy === i.key + a.choice ? 'Working…' : a.label}
                </button>
              ))}
            </div>
            {problem?.key === i.key && <p className="drift-problem" role="alert">{problem.msg}</p>}
            </div>
            )}
          </li>
        ))}
      </ul>}
      {!collapsed && limit === undefined && items.length > SHOW_FIRST && (
        <button type="button" className="admin-link" onClick={() => setAll(a => !a)}>
          {all ? 'Show fewer' : `Show ${items.length - SHOW_FIRST} more`}
        </button>
      )}
      {compact && open && items.length > 0 && (
        <button type="button" className="admin-link" onClick={() => setOpen(false)}>Hide</button>
      )}
    </section>
  );
}
