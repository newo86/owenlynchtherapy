'use client';

// A client's cancellations and no-shows in the last 6 months (desktop client
// page and phone client page). "Not recorded" ones (cancelled the old way) get
// "Add details". Nothing here emails anyone.

import { useEffect, useMemo, useRef, useState } from 'react';
import { KIND_LABEL, cancelKind, feeState, freePassUsedIn, freePassYear } from '@/lib/cancellations';
import { dedupeSessions } from './api';
import { recordOutcome } from './outcomeActions';
import { clockTime, dublinYmd, shortDay } from './desktopToday';
import { OutcomeChooser, OutcomeNote, type OutcomeDone } from './OutcomeChooser';
import type { ClientRow, SessionRow } from './types';

const FEE_LABEL = { due: 'Fee due', paid: 'Paid', waived: 'Not charged' } as const;

export function clientCancellations(client: ClientRow, now: Date) {
  const since = now.getTime() - 183 * 86_400_000;
  return dedupeSessions(client.sessions)
    .filter(s => cancelKind(s) !== null && new Date(s.session_date).getTime() >= since && new Date(s.session_date).getTime() <= now.getTime() + 60 * 86_400_000)
    .sort((a, b) => new Date(b.session_date).getTime() - new Date(a.session_date).getTime());
}

/** "Free pass 2026: available" or "used (Fri 13 Nov)". Owen's choice each time; never automatic. */
export function freePassLine(client: ClientRow, now: Date): string {
  const year = freePassYear(now.toISOString());
  const used = freePassUsedIn(dedupeSessions(client.sessions), year);
  return used
    ? `Free pass ${year}: used (${shortDay(dublinYmd(used.session_date))})`
    : `Free pass ${year}: available`;
}

export function ClientCancellations({ client, onChanged, phone = false }: { client: ClientRow; onChanged: () => void; phone?: boolean }) {
  const list = useMemo(() => clientCancellations(client, new Date()), [client]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState<OutcomeDone | null>(null);
  const pass = useMemo(() => freePassLine(client, new Date()), [client]);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const linkRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const confirmBtn = useRef<HTMLButtonElement | null>(null);
  const noteRef = useRef<HTMLDivElement | null>(null);
  const [backTo, setBackTo] = useState<string | null>(null);
  const [focusNote, setFocusNote] = useState(false);
  useEffect(() => { if (confirmId) confirmBtn.current?.focus(); }, [confirmId]);
  useEffect(() => {
    if (backTo) { linkRefs.current.get(backTo)?.focus(); setBackTo(null); }
  }, [backTo, confirmId]);
  useEffect(() => { if (focusNote && note) { noteRef.current?.focus(); setFocusNote(false); } }, [focusNote, note]);
  if (list.length === 0 && !note) return null;
  const passLine = client.status === 'completed' ? null : <p className={phone ? 'ph-passline' : 'dt-passline'} data-free-pass>{pass}</p>;
  const first = client.full_name.split(' ')[0];
  async function applyFreePass(s: SessionRow) {
    setBusyId(s.id);
    const r = await recordOutcome(s.id, { outcome: 'cancelled', cancelled_by: 'client', notice: 'late', free_pass: true });
    setBusyId(null); setConfirmId(null);
    setNote(r.ok
      ? { text: `${first}: late cancellation, free pass used, no charge.` }
      : { text: r.error ?? 'That did not work. Nothing was changed.', error: true });
    setFocusNote(true);
    onChanged();
  }
  const late = list.filter(s => cancelKind(s) === 'late').length;
  const missed = list.filter(s => cancelKind(s) === 'no_show').length;
  const counts = [late > 0 ? `${late} late` : '', missed > 0 ? `${missed} no-show${missed === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
  const card = phone ? 'ph-card' : 'dt-card';

  return (
    <div className={phone ? undefined : 'dt-group'} data-client-cancellations>
      <h3 className={phone ? 'ph-section-title' : 'dt-h'}>
        Cancellations <small>last 6 months and coming up{counts ? ` · ${counts}` : ''}</small>
      </h3>
      {passLine}
      {note && <div ref={noteRef} tabIndex={-1} style={{ outline: 'none' }}><OutcomeNote note={note} onDismiss={() => { setNote(null); onChanged(); }} /></div>}
      <div className={card}>
        {list.map(s => {
          const kind = cancelKind(s)!;
          return (
            <div key={s.id} className={phone ? 'ph-moneyrow' : 'dt-lrow dt-lrow-static dt-lrow-wrap'} style={phone ? { flexWrap: 'wrap' } : undefined}>
              <div className={phone ? 'ph-grow' : 'dt-grow'}>
                <b>{shortDay(dublinYmd(s.session_date))}, {clockTime(s.session_date)}</b>
                <div className={phone ? 'ph-soft' : 'dt-soft'}>{KIND_LABEL[kind]} · {FEE_LABEL[feeState(s)]}</div>
              </div>
              {kind === 'not_recorded' && openId !== s.id && (
                <button type="button" className={phone ? 'ph-smallbtn' : 'dt-btn'} aria-label={`Add details: ${shortDay(dublinYmd(s.session_date))}`}
                  onClick={() => setOpenId(s.id)}>Add details</button>
              )}
              {kind === 'late' && feeState(s) === 'due' && s.payment_status !== 'paid' && confirmId !== s.id
                && !freePassUsedIn(client.sessions, freePassYear(s.session_date), s.id) && (
                <button type="button" className={phone ? 'ph-linkbtn' : 'dt-link'} ref={el => { linkRefs.current.set(s.id, el); }}
                  aria-label={`Use free pass: ${shortDay(dublinYmd(s.session_date))}`}
                  onClick={() => setConfirmId(s.id)}>Use free pass</button>
              )}
              {confirmId === s.id && (
                <div className="oc-wrap" role="group" aria-label="Use free pass">
                  <p className={phone ? 'ph-soft' : 'dt-soft'}>
                    Use <span className="pii">{first}</span>’s free pass for {freePassYear(s.session_date)} on {shortDay(dublinYmd(s.session_date))}? No fee will be due.
                  </p>
                  <div className="oc-btns">
                    <button type="button" ref={confirmBtn} className={phone ? 'ph-smallbtn is-yellow' : 'dt-btn is-main'} disabled={busyId === s.id} onClick={() => void applyFreePass(s)}>{busyId === s.id ? 'Saving…' : 'Use free pass'}</button>
                    <button type="button" className={phone ? 'ph-smallbtn' : 'dt-btn'} disabled={busyId === s.id} onClick={() => { setBackTo(s.id); setConfirmId(null); }}>Not now</button>
                  </div>
                </div>
              )}
              {openId === s.id && (
                <div className="oc-wrap">
                  <OutcomeChooser session={s} clientSessions={client.sessions} who={client.full_name.split(' ')[0]} onCancel={() => setOpenId(null)}
                    onDone={d => { setOpenId(null); setNote(d); onChanged(); }} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
