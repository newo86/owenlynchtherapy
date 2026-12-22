'use client';

// Edit a session (Sage Diary): time, format, fee and notes. The client's own
// details live on their page (linked from here); "Fix a mistake" holds the
// status controls. Desktop: a centred dialog; phone: a full-screen sheet.
// Nothing here emails anyone. Focus moves in on open, Tab stays inside, Escape
// closes, and focus goes back to whatever opened it.

import { useEffect, useId, useRef, useState } from 'react';
import { adminFetch } from './api';
import { sessionEditChanges, shownPayment, shownStatus } from './sessionEditDiff';
import { DtDisclosure } from './DtDisclosure';
import { DeleteSessionConfirm } from './DeleteSessionConfirm';
import { SageButton, IconClose } from './sage';
import { clockTime, dublinYmd, firstName, shortDay } from './desktopToday';
import type { ClientRow, SessionRow } from './types';

interface Props {
  session: SessionRow;
  client: ClientRow;
  onClose: () => void;
  onSuccess: () => void;
  /** Opens the client's page (no longer linked from the editor). */
  onOpenClient?: (client: ClientRow) => void;
}

type FollowUpCadence = 'none' | 'weekly' | 'fortnightly' | 'monthly';
type Field = 'date' | 'time' | 'fee';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const COUNT_PRESETS = [4, 6, 8, 10, 12];

/** Advance a "YYYY-MM-DDTHH:MM" wall-clock string by one interval. */
function addInterval(wallClock: string, cadence: 'weekly' | 'fortnightly' | 'monthly'): string {
  const [datePart, timePart = '00:00'] = wallClock.split('T');
  const [y, mo, d] = datePart.split('-').map(Number);
  const dt = cadence === 'monthly' ? new Date(Date.UTC(y, mo, d)) : new Date(Date.UTC(y, mo - 1, d + (cadence === 'weekly' ? 7 : 14)));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}T${timePart}`;
}

function Seg<T extends string>({ label, value, options, onChange }: {
  label: string; value: T | null; options: ReadonlyArray<{ id: T; label: string }>; onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <div className="sd-seg-wrap">
      <p className="sd-seg-label" id={id}>{label}</p>
      <div className="sd-seg" role="radiogroup" aria-labelledby={id}>
        {options.map(o => (
          <button key={o.id} type="button" role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id)}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

export function SessionEditModal({ session, client, onClose, onSuccess }: Props) {
  const uid = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const deleteRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const feeRef = useRef<HTMLInputElement>(null);

  // What the editor opened with, captured once (the session prop may refresh
  // while it is open). Only fields changed from this are sent, and it moves on
  // only when our own save succeeds.
  const [opened, setOpened] = useState(() => ({
    session_date: session.session_date,
    fee: session.fee,
    status: session.status,
    payment_status: session.payment_status,
    format: (session.session_format === 'online' ? 'online' : 'in_person') as 'in_person' | 'online',
    formatConfirmed: session.format_confirmed !== false,
    notes: session.notes ?? '',
    isLowCost: client.is_low_cost ?? false,
  }));
  const startYmd = dublinYmd(opened.session_date);
  const [date, setDate] = useState(startYmd);
  const [time, setTime] = useState(clockTime(opened.session_date));
  const [fee, setFee] = useState(String(Math.round(opened.fee / 100)));
  const [format, setFormat] = useState<'in_person' | 'online'>(opened.format);
  const [applyFormatToAll, setApplyFormatToAll] = useState(false);
  // A calendar import that couldn't tell the format starts unconfirmed: nothing
  // is selected until Owen picks one, and only then is it sent as confirmed.
  const formatWasConfirmed = opened.formatConfirmed;
  const [formatPicked, setFormatPicked] = useState(false);
  const [isLowCost, setIsLowCost] = useState(opened.isLowCost);
  const [paymentStatus, setPaymentStatus] = useState(() => shownPayment(opened.payment_status));
  const [status, setStatus] = useState(() => shownStatus(opened.status));
  const [notes, setNotes] = useState(opened.notes);
  const [followUpCadence, setFollowUpCadence] = useState<FollowUpCadence>('none');
  const [followUpCount, setFollowUpCount] = useState(6);
  const [followUpContinuous, setFollowUpContinuous] = useState(true);   // Ongoing is the default
  // Ongoing is for weekly and fortnightly only; monthly always has a number.
  const ongoing = followUpCadence !== 'none' && followUpCadence !== 'monthly' && followUpContinuous;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState<Field | null>(null);
  const [deleting, setDeleting] = useState(false);

  const first = firstName(client.full_name);
  const titleId = `${uid}-title`;
  const errId = `${uid}-err`;

  // Focus in on open; give it back on close.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dateRef.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
    // once, on open
  }, []);

  // Choosing Delete brings its confirmation into view (Save and Cancel are hidden meanwhile).
  useEffect(() => { if (deleting) deleteRef.current?.scrollIntoView({ block: 'center' }); }, [deleting]);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onCloseRef.current(); return; }
      if (e.key !== 'Tab') return;
      const els = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])') ?? [])
        .filter(el => el.offsetParent !== null);
      if (els.length === 0) return;
      const firstEl = els[0], lastEl = els[els.length - 1];
      const active = document.activeElement;
      if (!dialogRef.current?.contains(active)) { e.preventDefault(); firstEl.focus(); }
      else if (e.shiftKey && active === firstEl) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && active === lastEl) { e.preventDefault(); firstEl.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  function fail(msg: string, field?: Field) {
    setError(msg); setInvalid(field ?? null);
    if (field) window.setTimeout(() => (field === 'date' ? dateRef : field === 'time' ? timeRef : feeRef).current?.focus(), 0);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!date) return fail('Choose a date.', 'date');
    if (!TIME_RE.test(time)) return fail('Enter the time as 24-hour hours and minutes, like 16:00.', 'time');
    if (!fee || Number(fee) <= 0) return fail('Fee must be more than 0.', 'fee');
    // Follow-ups copy this session's format, so it must be a real choice.
    if (followUpCadence !== 'none' && !formatWasConfirmed && !formatPicked) return fail('Pick online or in person before scheduling follow-up sessions.');

    const sessionDate = `${date}T${time}`;
    const changes = sessionEditChanges(opened, {
      date, time, fee, status, payment: paymentStatus, format, formatPicked, applyFormatToAll, notes,
    });

    setBusy(true); setError(''); setInvalid(null);
    let saved = false;
    try {
      const res = await adminFetch('/api/admin/sessions/update', {
        method: 'POST',
        body: JSON.stringify({ session_id: session.id, client_id: client.id, ...changes.body }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        fail(json.error ?? "We couldn't confirm that saved. Close it and open it again to check.");
        if (res.status === 409) onSuccess(); // reload, so opening it again shows the latest
        return;
      }
      // If a later step fails and Owen saves again, compare with what is saved now.
      saved = true;
      setOpened(o => ({ ...o, ...changes.next }));

      if (isLowCost !== opened.isLowCost) {
        const lcRes = await adminFetch('/api/admin/clients/update', { method: 'POST', body: JSON.stringify({ client_id: client.id, is_low_cost: isLowCost }) });
        if (!lcRes.ok) {
          fail('Session saved, but the low cost setting did not save.');
          onSuccess();
          return;
        }
        setOpened(o => ({ ...o, isLowCost }));
      }

      if (followUpCadence !== 'none') {
        const fuRes = await adminFetch('/api/admin/sessions', {
          method: 'POST',
          body: JSON.stringify({
            client_id: client.id,
            session_date: addInterval(sessionDate, followUpCadence),
            session_format: format,
            fee: Number(fee) * 100, // sessions (create) expects CENTS
            recurrence: followUpCadence === 'fortnightly' ? 'biweekly' : followUpCadence,
            occurrence_count: ongoing ? 52 : followUpCount,
            continuous: ongoing,
          }),
        });
        if (!fuRes.ok) {
          const fuJson = await fuRes.json().catch(() => ({}));
          fail(`Session saved, but follow-ups failed: ${fuJson.error ?? 'unknown error'}`);
          onSuccess();
          return;
        }
      }
      onSuccess();
      onClose();
    } catch {
      if (saved) {
        fail('Session saved, but the connection dropped before everything finished. Check the low cost setting and any follow-up sessions before saving again.');
        onSuccess();
      } else {
        fail('The connection dropped, so this may not have saved. Close it and open it again to check.');
      }
    } finally {
      setBusy(false);
    }
  }

  const bad = (f: Field) => (invalid === f ? true : undefined);
  const describe = (f: Field) => (invalid === f ? errId : undefined);
  const shownDay = shortDay(startYmd);
  return (
    <>
      <div className="dt-scrim" onClick={onClose} aria-hidden />
      <div className="sem" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={dialogRef}>
        <div className="ph-grab sem-grab" aria-hidden />
        <div className="sem-head">
          <div>
            <h2 id={titleId} className="pii">{client.full_name}</h2>
            <p>Editing {shownDay}, {clockTime(opened.session_date)}</p>
          </div>
          <button type="button" className="dt-close" onClick={onClose} aria-label="Close" ref={closeRef}><IconClose /></button>
        </div>

        <form className="sem-body" onSubmit={save} noValidate>
          <div className="sem-row">
            <div className="sem-field">
              <label htmlFor={`${uid}-date`}>Date</label>
              <input id={`${uid}-date`} ref={dateRef} type="date" className="sem-input" value={date} onChange={e => setDate(e.target.value)}
                aria-invalid={bad('date')} aria-describedby={describe('date')} required />
            </div>
            <div className="sem-field">
              <label htmlFor={`${uid}-time`}>Time (24-hour, Dublin)</label>
              <input id={`${uid}-time`} ref={timeRef} type="text" inputMode="numeric" autoComplete="off" maxLength={5} placeholder="16:00" className="sem-input" value={time}
                onChange={e => setTime(e.target.value)} aria-invalid={bad('time')} aria-describedby={describe('time')} />
            </div>
          </div>

          <div>
            <Seg label="Format" value={formatWasConfirmed || formatPicked ? format : null}
              options={[{ id: 'in_person', label: 'In person' }, { id: 'online', label: 'Online' }]}
              onChange={v => { setFormat(v); setFormatPicked(true); }} />
            {!formatWasConfirmed && !formatPicked && (
              <p className="sem-warn" role="status">Not confirmed: your calendar event didn&rsquo;t say. Pick one. Reminders are held until you do.</p>
            )}
            {format !== opened.format && (
              <label className="sem-check">
                <input type="checkbox" checked={applyFormatToAll} onChange={e => setApplyFormatToAll(e.target.checked)} />
                Apply this format to all of <span className="pii">{first}</span>&rsquo;s sessions
              </label>
            )}
          </div>

          <div className="sem-row">
            <div className="sem-field">
              <label htmlFor={`${uid}-fee`}>Fee (€)</label>
              <input id={`${uid}-fee`} ref={feeRef} type="number" inputMode="numeric" min={1} step={1} className="sem-input" value={fee}
                onChange={e => setFee(e.target.value)} aria-invalid={bad('fee')} aria-describedby={describe('fee')} />
            </div>
            <label className="sem-check sem-lowcost">
              <input type="checkbox" checked={isLowCost} onChange={e => setIsLowCost(e.target.checked)} />
              Low cost client
            </label>
          </div>

          <div className="sem-field">
            <label htmlFor={`${uid}-notes`}>Notes</label>
            <textarea id={`${uid}-notes`} className="sem-input sem-notes" rows={3} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Private session notes" />
          </div>

          <DtDisclosure title="Status and payment" sub="Session status and payment status">
            <Seg label="Session status" value={status} onChange={setStatus} options={[
              { id: 'scheduled', label: 'Scheduled' }, { id: 'attended', label: 'Attended' },
              { id: 'cancelled', label: 'Cancelled' }, { id: 'no_show', label: 'No show' }]} />
            <Seg label="Payment status" value={paymentStatus} onChange={setPaymentStatus} options={[
              { id: 'unpaid', label: 'Unpaid' }, { id: 'paid', label: 'Paid' }, { id: 'refunded', label: 'Refunded' }]} />
          </DtDisclosure>

          <DtDisclosure title="Schedule follow-up sessions" sub="Weekly, fortnightly or monthly from this one">
            <Seg label="How often" value={followUpCadence} onChange={setFollowUpCadence} options={[
              { id: 'none', label: 'None' }, { id: 'weekly', label: 'Weekly' }, { id: 'fortnightly', label: 'Fortnightly' }, { id: 'monthly', label: 'Monthly' }]} />
            {followUpCadence !== 'none' && (
              <div className="sem-field">
                {followUpCadence !== 'monthly' && (
                  <Seg label="How long" value={followUpContinuous ? 'ongoing' : 'number'} onChange={v => setFollowUpContinuous(v === 'ongoing')}
                    options={[{ id: 'ongoing', label: 'Ongoing' }, { id: 'number', label: 'Set number' }]} />
                )}
                {!ongoing && (
                  <>
                    <div className="sem-chips">
                      {COUNT_PRESETS.map(n => (
                        <button key={n} type="button" aria-pressed={followUpCount === n} onClick={() => setFollowUpCount(n)}>{n}</button>
                      ))}
                    </div>
                    <input id={`${uid}-count`} type="number" min={1} max={200} step={1} className="sem-input" value={followUpCount}
                      aria-label="Number of sessions"
                      onChange={e => setFollowUpCount(Math.max(1, Math.min(200, Number(e.target.value) || 6)))} />
                  </>
                )}
                <p className="dt-soft">
                  {ongoing
                    ? 'Books a year ahead and keeps going. Ends when you mark the client Completed.'
                    : `Creates ${followUpCount} ${followUpCadence} ${followUpCount === 1 ? 'session' : 'sessions'} from the ${followUpCadence === 'weekly' ? 'next week' : followUpCadence === 'fortnightly' ? 'next fortnight' : 'next month'}.`}
                </p>
              </div>
            )}
          </DtDisclosure>


          {opened.payment_status === 'paid' || opened.payment_status === 'refunded' ? null : deleting ? (
            <div ref={deleteRef}>
              <DeleteSessionConfirm sessionId={session.id} first={first} phone={false} onKeep={() => setDeleting(false)}
                onDeleted={() => { onSuccess(); onClose(); }} />
            </div>
          ) : (
            <button type="button" className="dt-link sem-delete" onClick={() => setDeleting(true)}>Delete this session</button>
          )}

          {!deleting && <div className="sem-foot">
            {error && <p className="sem-err" id={errId} role="alert">{error}</p>}
            <SageButton type="submit" variant="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</SageButton>
            <SageButton type="button" variant="secondary" onClick={onClose}>Cancel</SageButton>
          </div>}
        </form>
      </div>
    </>
  );
}
