'use client';

// "Cancelled or missed": the small inline chooser on an unpaid session (Money
// rows, both session panels, the client page). Pick what happened, read what
// saving will do, then Save. Therapeutic agreement: more than 48 hours' notice =
// no charge; within 48 hours or a no-show = the fee is due. Nothing is emailed.

import { useId, useState } from 'react';
import { OUTCOME_CHOICES, OUTCOME_DONE, freePassUsedIn, freePassYear, outcomeSummary, type OutcomeChoiceId } from '@/lib/cancellations';
import { recordOutcome } from './outcomeActions';
import type { SessionRow } from './types';

export interface OutcomeDone {
  text: string;
  /** Present when the change can be put back (only "Not charging for this session"). */
  undo?: () => Promise<void>;
  /** The change did not happen: shown in the error colour. */
  error?: boolean;
}

export function OutcomeChooser({ session, clientSessions, who, onDone, onCancel, main = false, hideHeading = false }: {
  session: SessionRow;
  /** The client's sessions, to show whether this year's free pass is still there. The server checks it either way. */
  clientSessions?: SessionRow[];
  /** First name for the confirmation, e.g. "Aoife". */
  who: string;
  onDone: (d: OutcomeDone) => void;
  onCancel: () => void;
  /** Save is the one yellow button (only where nothing else on screen is yellow). */
  main?: boolean;
  /** Inside a panel or page whose option title already says it: the heading is for screen readers only. */
  hideHeading?: boolean;
}) {
  const name = useId();
  const [pick, setPick] = useState<OutcomeChoiceId | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const year = freePassYear(session.session_date);
  const passUsed = clientSessions ? freePassUsedIn(clientSessions, year, session.id) : null;
  const passUsedOn = passUsed
    ? new Date(passUsed.session_date).toLocaleDateString('en-IE', { day: 'numeric', month: 'short', timeZone: 'Europe/Dublin' }) : null;
  const choice = OUTCOME_CHOICES.find(c => c.id === pick) ?? null;

  async function save() {
    if (!choice) return;
    setBusy(true); setErr(null);
    const r = await recordOutcome(session.id, choice.body);
    setBusy(false);
    if (!r.ok) { setErr(r.error ?? 'That did not work. Nothing was changed.'); return; }
    const gcalFailed = r.calendar === 'failed' || r.calendar === 'not_connected';
    onDone({
      text: `${who}: ${OUTCOME_DONE[choice.id]}.`
        + (gcalFailed ? ' Google Calendar could not be updated, so remove it there too.' : ''),
      undo: choice.id === 'waive' ? async () => { await recordOutcome(session.id, { outcome: 'unwaive' }); } : undefined,
    });
  }

  return (
    <fieldset className="oc" disabled={busy}>
      <legend className={`oc-legend${hideHeading ? ' sr-only' : ''}`}>Cancelled or missed</legend>
      {OUTCOME_CHOICES.map(c => {
        const off = c.id === 'late_free_pass' && passUsedOn !== null;
        return (
          <label key={c.id} className={`oc-opt${pick === c.id ? ' is-on' : ''}${off ? ' is-off' : ''}`}>
            <input type="radio" name={name} value={c.id} checked={pick === c.id} disabled={off} onChange={() => { setPick(c.id); setErr(null); }} />
            <span>{c.label}{off && <small className="oc-note"> Free pass for {year} used on {passUsedOn}</small>}</span>
          </label>
        );
      })}
      {choice && <p className="oc-sum" role="status">{outcomeSummary(choice.id, Boolean(session.gcal_event_id))}</p>}
      {err && <p className="oc-err" role="alert">{err}</p>}
      <div className="oc-btns">
        <button type="button" className={`dt-btn${main ? ' is-main' : ''}`} disabled={!choice || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="dt-btn" onClick={onCancel}>Not now</button>
      </div>
    </fieldset>
  );
}

/** A line after a change, with Undo when there is one. */
export function OutcomeNote({ note, onDismiss }: { note: OutcomeDone; onDismiss: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className={`dt-msg rcpt-note${note.error ? ' is-error' : ''}`} role={note.error ? 'alert' : 'status'}>
      <span className="pii">{note.text}</span>
      {note.undo && (
        <button type="button" className="dt-link" disabled={busy}
          onClick={async () => { setBusy(true); await note.undo!(); setBusy(false); onDismiss(); }}>Undo</button>
      )}
      <button type="button" className="dt-link" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
