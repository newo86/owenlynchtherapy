'use client';

// "Before this session": the first card on a session's page or panel. It only
// re-presents what the client already answered (C–NIP–2, values) and session
// dates, in a few lines Owen can read in the minute before the door opens.
//   - Open by default for today's and upcoming sessions when there are results,
//     closed for past ones.
//   - Always closed in privacy mode ("Tap to show"), and never puts the
//     client's name in its text: "They ...". The name appears once, in the
//     link at the bottom, and is blurred like every other name.
//   - Phone: top 3 values and "+3 more"; desktop shows all six.
import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { beforeSessionSummary, fmtMean, type SummarySession } from '@/lib/questionnaires/beforeSession';
import { useQuestionnaireResponses } from './useQuestionnaireResponses';
import { dublinYmd, shortDay } from './desktopToday';
import type { ClientRow, SessionRow } from './types';

interface Props {
  session: SessionRow;
  client: ClientRow;
  /** The client's sessions (client.sessions). */
  sessions: SessionRow[];
  phone?: boolean;
  /** Jump to this client's results section (the "All results on ..." link). Omit to hide the link. */
  onOpenResults?: () => void;
}

const dayOf = (iso: string) => shortDay(dublinYmd(iso));
const monthDay = (iso: string) => new Date(iso).toLocaleDateString('en-IE', { day: 'numeric', month: 'short', timeZone: 'Europe/Dublin' });

/** True while the surrounding .admin-root has the privacy class. */
function usePrivacyMode(ref: React.RefObject<HTMLElement | null>): boolean {
  const subscribe = (cb: () => void) => {
    const root = ref.current?.closest('.admin-root');
    if (!root) return () => {};
    const mo = new MutationObserver(cb);
    mo.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  };
  const get = () => {
    const root = ref.current?.closest('.admin-root');
    if (root) return root.classList.contains('is-private');
    // Not mounted yet (first render): the same setting the shell reads.
    try { return localStorage.getItem('ol_admin_privacy') === '1'; } catch { return false; }
  };
  return useSyncExternalStore(subscribe, get, () => false);
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className="bs-chev" data-open={open} width="22" height="22" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path d={open ? 'M5 8l5 5 5-5' : 'M7 5l5 5-5 5'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function BeforeSession({ session, client, sessions, phone = false, onOpenResults }: Props) {
  const rootRef = useRef<HTMLElement>(null);
  const privacy = usePrivacyMode(rootRef);
  const { responses, status } = useQuestionnaireResponses();
  const [moreValues, setMoreValues] = useState(false);
  // The person's own choice, remembered only while privacy mode stays as it was.
  const [choice, setChoice] = useState<{ open: boolean; privacy: boolean } | null>(null);

  const summary = useMemo(
    () => beforeSessionSummary(responses, client, sessions, { sessionId: session.id }),
    [responses, client, sessions, session.id],
  );

  // Open by default only until the session starts; closed afterwards.
  const isPast = new Date(session.session_date).getTime() <= Date.now();
  const upcoming = session.status === 'scheduled' && !isPast;
  const defaultOpen = upcoming && !privacy;
  const open = choice && choice.privacy === privacy ? choice.open : defaultOpen;
  const first = client.full_name.trim().split(/\s+/)[0] || 'their';

  // Nothing until the answers are in: no flash of an empty card, and nothing
  // visible if they fail to load (the client page still shows the results).
  if (status !== 'ok') return <section ref={rootRef} className="bs-card" hidden aria-hidden />;

  const c = summary?.context;
  const contextLine = c && (c.sessionNumber !== null || c.lastSeen || c.nextBooked) && (
    <p className="bs-context">
      {[
        c.sessionNumber !== null ? <>Session <b>{c.sessionNumber}</b></> : null,
        c.lastSeen ? <>last seen <b>{dayOf(c.lastSeen)}</b></> : null,
        c.nextBooked ? <>next booked <b>{dayOf(c.nextBooked)}</b></> : null,
      ].filter(Boolean).map((part, i) => <span key={i}>{i > 0 ? ' · ' : ''}{part}</span>)}
    </p>
  );

  // No results: one quiet line, nothing to open.
  if (!summary) {
    // A session that has already happened with no questionnaires: nothing to show.
    if (isPast) return null;
    return (
      <section ref={rootRef} className={`bs-card${phone ? ' is-phone' : ''}`} aria-labelledby={`bs-h-${session.id}`}>
        <h3 id={`bs-h-${session.id}`} className="bs-title">Before this session</h3>
        {contextLine}
        <p className="bs-quiet">No questionnaires yet.</p>
      </section>
    );
  }

  const bodyId = `bs-body-${session.id}`;
  const { cnip, values, ocir } = summary;
  const topShown = values ? (phone && !moreValues ? values.top.slice(0, 3) : values.top) : [];
  const moreCount = values ? values.top.length - topShown.length : 0;

  return (
    <section ref={rootRef} className={`bs-card${phone ? ' is-phone' : ''}`} aria-labelledby={`bs-h-${session.id}`}>
      <h3 className="bs-head">
        <button type="button" className="bs-toggle" aria-expanded={open} aria-controls={bodyId}
          onClick={() => setChoice({ open: !open, privacy })}>
          <span id={`bs-h-${session.id}`} className="bs-title">Before this session</span>
          {privacy && !open && <span className="bs-tap">{phone ? 'Tap to show' : 'Show'}</span>}
          <Chevron open={open} />
        </button>
      </h3>

      {open && (
        <div id={bodyId} className="bs-body">
          {contextLine}

          {cnip && (
            <div className="bs-sec">
              <div className="bs-sechead"><h4>How they like to work</h4><span>C–NIP–2 · {monthDay(cnip.date)}</span></div>
              {cnip.strong.length > 0 ? (
                <ul className="bs-chips" aria-label="Strong preferences">
                  {cnip.strong.map(p => (
                    <li key={p.key} className="bs-chip">{p.text}{p.isNew && <span className="bs-new">new</span>}</li>
                  ))}
                </ul>
              ) : <p className="bs-quiet">No strong preferences.</p>}
              {cnip.noLongerStrong.length > 0 && cnip.sincePrevious && (
                <p className="bs-quiet">Since {monthDay(cnip.sincePrevious)}, no longer strong: {cnip.noLongerStrong.map(t => t.toLowerCase()).join(', ')}.</p>
              )}
              {cnip.talkAbout.length > 0 && <p className="bs-line">They would like to talk about {cnip.talkAbout.join(', ')}.</p>}
              {cnip.dislike && <p className="bs-flag">They ticked “something I’d dislike happening in therapy”. Worth asking.</p>}
            </div>
          )}

          {ocir && (
            <div className="bs-sec">
              <p className="bs-line">
                <b>OCI-R {monthDay(ocir.date)}:</b> total {ocir.total}{ocir.flagged ? ' (flagged)' : ''} · highest: {ocir.highest.name} {fmtMean(ocir.highest.mean)}
              </p>
            </div>
          )}

          {values && (
            <div className="bs-sec">
              <div className="bs-sechead"><h4>What matters to them</h4><span>Values · {monthDay(values.date)}</span></div>
              <ol className="bs-chips" aria-label="Top values, most important first">
                {topShown.map((v, i) => (
                  <li key={i} className="bs-chip"><span className="bs-rank" aria-hidden>{i + 1}</span><span className="pii">{v}</span></li>
                ))}
                {moreCount > 0 && (
                  <li><button type="button" className="bs-chip bs-more" onClick={() => setMoreValues(true)}>+{moreCount} more</button></li>
                )}
              </ol>
              {values.neglected.length > 0 && <p className="bs-line">Feels neglected: <span className="pii">{values.neglected.join(', ')}</span>.</p>}
              {values.step && <p className="bs-line"><b>Their small step:</b> <span className="pii">{values.step}</span></p>}
            </div>
          )}

          {onOpenResults && (
            <button type="button" className="bs-link" onClick={onOpenResults}>
              <span>All results on <span className="pii">{first}</span>’s page</span>
              <svg width="22" height="22" viewBox="0 0 20 20" fill="none" aria-hidden><path d="M7 5l5 5-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export type { SummarySession };
