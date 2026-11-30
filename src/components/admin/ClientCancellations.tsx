'use client';

// A client's cancellations and no-shows in the last 6 months (desktop client
// page and phone client page). "Not recorded" ones (cancelled the old way) get
// "Add details". Nothing here emails anyone.

import { useMemo, useState } from 'react';
import { KIND_LABEL, cancelKind, feeState, freePassUsedIn, freePassYear } from '@/lib/cancellations';
import { dedupeSessions } from './api';
import { clockTime, dublinYmd, shortDay } from './desktopToday';
import { OutcomeChooser, OutcomeNote, type OutcomeDone } from './OutcomeChooser';
import type { ClientRow } from './types';

const FEE_LABEL = { due: 'Fee due', paid: 'Paid', waived: 'Not charged' } as const;

export function clientCancellations(client: ClientRow, now: Date) {
  const since = now.getTime() - 183 * 86_400_000;
  return dedupeSessions(client.sessions)
    .filter(s => cancelKind(s) !== null && new Date(s.session_date).getTime() >= since && new Date(s.session_date).getTime() <= now.getTime() + 60 * 86_400_000)
    .sort((a, b) => new Date(b.session_date).getTime() - new Date(a.session_date).getTime());
}

/** "Free pass 2026: available" or "used on Fri 13 Nov (late cancellation)". Owen's choice each time; never automatic. */
export function freePassLine(client: ClientRow, now: Date): string {
  const year = freePassYear(now.toISOString());
  const used = freePassUsedIn(dedupeSessions(client.sessions), year);
  return used
    ? `Free pass ${year}: used on ${shortDay(dublinYmd(used.session_date))} (late cancellation)`
    : `Free pass ${year}: available`;
}

export function ClientCancellations({ client, onChanged, phone = false }: { client: ClientRow; onChanged: () => void; phone?: boolean }) {
  const list = useMemo(() => clientCancellations(client, new Date()), [client]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState<OutcomeDone | null>(null);
  const pass = useMemo(() => freePassLine(client, new Date()), [client]);
  const passLine = <p className={phone ? 'ph-soft' : 'dt-soft'} data-free-pass>{pass}</p>;
  if (list.length === 0 && !note) return <div className={phone ? undefined : 'dt-group'} data-client-cancellations>{passLine}</div>;
  const late = list.filter(s => cancelKind(s) === 'late').length;
  const missed = list.filter(s => cancelKind(s) === 'no_show').length;
  const card = phone ? 'ph-card' : 'dt-card';

  return (
    <div className={phone ? undefined : 'dt-group'} data-client-cancellations>
      <h3 className={phone ? 'ph-section-title' : 'dt-h'}>
        Cancellations <small>last 6 months{late + missed > 0 ? ` · ${late} late, ${missed} no-show${missed === 1 ? '' : 's'}` : ''}</small>
      </h3>
      {passLine}
      {note && <OutcomeNote note={note} onDismiss={() => { setNote(null); onChanged(); }} />}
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
