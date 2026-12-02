'use client';

// The Book sheet (prototype): client, how (In person / Online), repeats, time
// chips, Book. It books through the existing route (POST /api/admin/sessions)
// and keeps the old phone sheet's safety: only free times are offered, a repeat
// that would clash with something is warned about and can't be booked, and a
// time outside working hours ("Other time") is clash-checked against Google
// Calendar before it can be chosen. Nothing is emailed to the client.

import { useEffect, useMemo, useRef, useState } from 'react';
import { adminFetch } from '../api';
import { CADENCE_LABEL, checkTime, dayHours, eventsMentioning, whatsAt, type FreeSlot } from '../freeSlots';
import { shortDay, firstName, dublinYmd } from '../desktopToday';
import type { FreeTimes } from '../useFreeTimes';
import type { ClientRow } from '../types';
import { bookedAhead, lastFormat, REPEAT_LABEL, REPEAT_WORDS, repeatClashes, repeatFor, usualRepeat, startSlotFor, clashParts, slotAfterDateChange, type Repeat } from './phoneHelpers';

interface Props {
  clients: ClientRow[];
  free: FreeTimes;
  title: string;
  initialClientId?: string;
  /** A free time to start on ("YYYY-MM-DDTHH:MM"). */
  initialSlot?: string;
  /** A day to start on ("YYYY-MM-DD"): shows that day's hours, picks no time. */
  initialDate?: string;
  onClose: () => void;
  /** `ok` is false when the session saved but Google Calendar didn't take it. */
  onBooked: (message: string, ok: boolean) => void;
}

const MAX_CHIPS = 8;
/** "Fri 11 Dec": the short day without the comma. */
const sd = (local: string) => shortDay(local).replace(',', '');

export function PhoneBookSheet({ clients, free, title, initialClientId, initialSlot, initialDate, onClose, onBooked }: Props) {
  const active = useMemo(
    () => clients.filter(c => c.status === 'active' || c.status === 'new').sort((a, b) => a.full_name.localeCompare(b.full_name)),
    [clients],
  );
  const initialClient = active.find(c => c.id === initialClientId);
  // Only a time the caller passed is preselected; the sheet never picks a date or time for Owen.
  const startSlot = startSlotFor(initialSlot, free.slots);
  // Someone already booked ahead is booked Once (it would double up); only a client with nothing ahead gets their rhythm.
  const rhythmFor = (c: ClientRow): Repeat => (bookedAhead(c, new Date()) ? 'once' : usualRepeat(c));
  const startRepeat: Repeat = initialClient ? rhythmFor(initialClient) : 'weekly';
  const [clientId, setClientId] = useState(initialClient?.id ?? '');
  const [format, setFormat] = useState<'in_person' | 'online'>(initialClient ? lastFormat(initialClient) : 'in_person');
  // Start on a repeat that fits a time passed in; otherwise the client's usual one.
  const [repeat, setRepeat] = useState<Repeat>(
    startSlot ? repeatFor(startSlot, startRepeat) : startRepeat,
  );
  const [slot, setSlot] = useState<FreeSlot | undefined>(startSlot);
  const [today] = useState(() => dublinYmd(new Date().toISOString()));
  const [date, setDate] = useState(initialDate && initialDate >= today ? initialDate : '');
  const [fee, setFee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [otherOpen, setOtherOpen] = useState(false);
  const [otherDate, setOtherDate] = useState('');
  const [otherTime, setOtherTime] = useState('');
  const [otherError, setOtherError] = useState<ReturnType<typeof clashParts> | string>('');
  const firstField = useRef<HTMLSelectElement>(null);

  const client = active.find(c => c.id === clientId);
  const ahead = client ? bookedAhead(client, new Date()) : null;
  const clash = repeatClashes(slot, repeat);
  const needsFee = Boolean(client && !client.session_fee);
  const feeCents = needsFee ? Math.round(Number(fee) * 100) : client?.session_fee ?? 0;
  const ready = Boolean(client && slot && !clash && feeCents > 0);

  useEffect(() => {
    firstField.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  function pickClient(id: string) {
    setClientId(id);
    const c = active.find(x => x.id === id);
    if (!c) return;
    setFormat(lastFormat(c));
    // The client's own rhythm. Choosing a client never picks or moves a time.
    const rhythm = rhythmFor(c);
    setRepeat(slot ? repeatFor(slot, rhythm) : rhythm);
  }
  function pickHour(local: string) {
    if (!free.checkInput) return;
    const cadence = checkTime(local, free.checkInput);
    if (cadence) pickSlot({ local, startMs: 0, cadence });
  }
  function pickSlot(next: FreeSlot) { setSlot(next); setRepeat(r => repeatFor(next, r)); }

  function useOther() {
    if (!otherDate || !otherTime) { setOtherError('Pick a date and a time.'); return; }
    if (!free.checkInput) { setOtherError("Can't check your calendar right now, so this time can't be booked safely."); return; }
    const local = `${otherDate}T${otherTime}`;
    const cadence = checkTime(local, free.checkInput);
    if (!cadence) { setOtherError(clashParts(whatsAt(local, free.checkInput))); return; }
    setOtherError(''); setOtherOpen(false); setDate(otherDate);
    pickSlot({ local, startMs: 0, cadence });
  }

  async function book() {
    if (!client || !slot || !ready) return;
    setBusy(true); setError('');
    try {
      const res = await adminFetch('/api/admin/sessions', {
        method: 'POST',
        body: JSON.stringify({
          client_id: client.id, session_date: slot.local, session_format: format, fee: feeCents,
          recurrence: repeat, occurrence_count: repeat === 'once' ? 1 : 52, continuous: repeat !== 'once',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setError(json.error ?? 'Could not book that. Nothing was saved.'); return; }
      const what = `Booked: ${firstName(client.full_name)}, ${REPEAT_WORDS[repeat]} from ${shortDay(slot.local)}, ${slot.local.slice(11, 16)}.`;
      onBooked(json.calendarAdded ? what : `${what} Saved here, but Google Calendar didn't take it: check the connection.`, Boolean(json.calendarAdded));
    } catch { setError('No connection. Nothing was saved.'); } finally { setBusy(false); }
  }

  // Without a date: the next free times. The chosen time stays visible even if it isn't among them.
  const chips = free.slots.slice(0, MAX_CHIPS);
  const shown = slot && !chips.some(c => c.local === slot.local) ? [slot, ...chips] : chips;
  const linkedIds = useMemo(
    () => new Set(clients.flatMap(c => c.sessions.map(x => x.gcal_event_id).filter((g): g is string => Boolean(g)))),
    [clients],
  );
  const day = date && free.checkInput ? dayHours(date, { ...free.checkInput, hours: free.hours }) : null;
  const mentions = date && client && free.checkInput ? eventsMentioning(date, firstName(client.full_name), free.checkInput.events, linkedIds) : [];
  const bookLabel = !slot ? 'Book'
    : repeat === 'once' ? `Book ${sd(slot.local)}, ${slot.local.slice(11, 16)}`
      : `Book ${REPEAT_WORDS[repeat]} from ${sd(slot.local)}, ${slot.local.slice(11, 16)}`;

  return (
    <>
      <button type="button" className="ph-scrim" aria-label="Close the booking sheet" onClick={onClose} tabIndex={-1} />
      <div className="ph-sheet" role="dialog" aria-modal="true" aria-labelledby="ph-book-title">
        <div className="ph-grab" aria-hidden />
        <div className="ph-sheet-head">
          <h2 id="ph-book-title">{title}</h2>
          <button type="button" className="ph-quiet" onClick={onClose}>Close</button>
        </div>

        <label className="ph-field"><span className="ph-hint">Client</span>
          <select className="ph-select pii" ref={firstField} value={clientId} onChange={e => pickClient(e.target.value)}>
            <option value="">Choose a client</option>
            {active.map(c => <option key={c.id} value={c.id}>{c.full_name}</option>)}
          </select>
        </label>

        <div className="ph-field"><span className="ph-hint" id="ph-how">How</span>
          <div className="sd-seg" role="radiogroup" aria-labelledby="ph-how">
            {([['in_person', 'In person'], ['online', 'Online']] as const).map(([v, label]) => (
              <button key={v} type="button" role="radio" aria-checked={format === v} onClick={() => setFormat(v)}>{label}</button>
            ))}
          </div>
        </div>

        <div className="ph-field"><span className="ph-hint" id="ph-rep">Repeats</span>
          <div className="sd-seg" role="radiogroup" aria-labelledby="ph-rep">
            {(['once', 'weekly', 'biweekly'] as const).map(r => (
              <button key={r} type="button" role="radio" aria-checked={repeat === r} onClick={() => setRepeat(r)}>{REPEAT_LABEL[r]}</button>
            ))}
          </div>
          {ahead && (
            <p className="ph-note">
              Already booked{ahead.repeat === 'once' ? '' : ` ${REPEAT_WORDS[ahead.repeat] === 'every week' ? 'weekly' : REPEAT_WORDS[ahead.repeat]}`} · next {shortDay(dublinYmd(ahead.next))}
            </p>
          )}
          {clash && (
            <p className="ph-warn" role="alert">
              {slot?.cadence === 'fortnightly'
                ? 'This time is only free every 2 weeks. Weekly would clash with another booking.'
                : 'This time is only free on this date. Repeating it would clash with another booking.'}
            </p>
          )}
        </div>

        <div className="ph-field"><span className="ph-hint" id="ph-time">When</span>
          <label className="ph-field"><span className="ph-hint">Date</span>
            <input className="ph-input" type="date" min={today} value={date} onChange={e => { setDate(e.target.value); setSlot(cur => slotAfterDateChange(cur, e.target.value)); }} />
          </label>
          {free.loading ? <p className="ph-note">Checking your calendar…</p>
            : free.unavailable ? <p className="ph-note">Couldn&apos;t read Google Calendar, so free times aren&apos;t shown. Check it&apos;s connected.</p>
              : day ? (
                <>
                  {!day.working && <p className="ph-note">Not one of your working days. Use &ldquo;Another time&rdquo; below if you want it anyway.</p>}
                  {day.working && day.hours.length === 0 && <p className="ph-note">No working hours left on {sd(date)}.</p>}
                  {day.hours.length > 0 && (
                    <div className="ph-chips" role="group" aria-labelledby="ph-time">
                      {day.hours.map(h => {
                        const t = h.local.slice(11, 16);
                        return h.free ? (
                          <button key={h.local} type="button" className="ph-chip" aria-pressed={slot?.local === h.local}
                            aria-label={`${shortDay(h.local)}, ${t}, free`} onClick={() => pickHour(h.local)}>{t}</button>
                        ) : (
                          <button key={h.local} type="button" className="ph-chip" disabled aria-label={`${t}, taken: ${h.what}`}>
                            {t} &middot; <span className="pii">{h.what}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {mentions.map(m => (
                    <p key={`${m.time}${m.title}`} className="ph-note">
                      &ldquo;<span className="pii">{m.title}</span>&rdquo; is already in your Google Calendar at {m.time}. If it&apos;s this session, delete it in Google, then book here so the app can send reminders.
                    </p>
                  ))}
                </>
              ) : (
                <>
                  <span className="ph-hint">Next free times</span>
                  <div className="ph-chips" role="group" aria-label="Next free times">
                    {shown.length === 0 && <p className="ph-note">No free times in the next four weeks.</p>}
                    {shown.map(s => (
                      <button key={s.local} type="button" className="ph-chip" aria-pressed={slot?.local === s.local}
                        aria-label={`${shortDay(s.local)}, ${s.local.slice(11, 16)}, ${CADENCE_LABEL[s.cadence]}`}
                        onClick={() => pickSlot(s)}>
                        {shortDay(s.local)}, {s.local.slice(11, 16)}
                      </button>
                    ))}
                  </div>
                </>
              )}
          {slot && <p className="ph-note">Chosen: {sd(slot.local)}, {slot.local.slice(11, 16)}. {CADENCE_LABEL[slot.cadence]}</p>}
          {otherOpen ? (
            <div className="ph-field">
              <div className="ph-otherrow">
                <input className="ph-input" type="date" aria-label="Date" value={otherDate} onChange={e => setOtherDate(e.target.value)} />
                <input className="ph-input" type="time" aria-label="Time" step={300} value={otherTime} onChange={e => setOtherTime(e.target.value)} />
              </div>
              {otherError && (
                <p className="ph-warn" role="alert">
                  {typeof otherError === 'string' ? otherError : <>{otherError.before}{otherError.name && <span className="pii">{otherError.name}</span>}{otherError.after}</>}
                </p>
              )}
              <button type="button" className="ph-smallbtn" onClick={useOther}>Use this time</button>
            </div>
          ) : (
            <button type="button" className="ph-linkbtn" onClick={() => { setOtherOpen(true); setOtherDate(d => d || date); }}>Another time</button>
          )}
        </div>

        {needsFee && (
          <label className="ph-field"><span className="ph-hint">Fee (€)</span>
            <input className="ph-input" inputMode="numeric" value={fee} placeholder="80" onChange={e => setFee(e.target.value.replace(/[^\d.]/g, ''))} />
          </label>
        )}

        {error && <p className="ph-warn" role="alert">{error}</p>}
        <button type="button" className="ph-do" disabled={!ready || busy} onClick={() => void book()}>{busy ? 'Booking…' : bookLabel}</button>
      </div>
    </>
  );
}
