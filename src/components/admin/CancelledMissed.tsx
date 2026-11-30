'use client';

// Money: "Cancelled and missed". Counts this month and this year (late
// cancellations, cancelled in time, cancelled by you, no-shows) and a list
// (first name and initial, date, type, fee due / paid / not charged), with
// "Show all". A session cancelled the old way (Cancel button, or following
// Google) shows "Not recorded" and an "Add details" action that opens the same
// chooser. Nothing here emails anyone.

import { useState } from 'react';
import { KIND_LABEL } from '@/lib/cancellations';
import { promptLabel } from '@/lib/paymentPrompts';
import { clockTime, dublinYmd, shortDay } from './desktopToday';
import { OutcomeChooser, OutcomeNote, type OutcomeDone } from './OutcomeChooser';
import type { MoneySummary } from './moneySummary';

const FEE_LABEL = { due: 'Fee due', paid: 'Paid', waived: 'Not charged' } as const;
const FIRST_ROWS = 5;

export function CancelledMissed({ m, onChanged, phone = false }: { m: MoneySummary; onChanged: () => void; phone?: boolean }) {
  const [showAll, setShowAll] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState<OutcomeDone | null>(null);
  const rows = showAll ? m.missed : m.missed.slice(0, FIRST_ROWS);
  const card = phone ? 'ph-card' : 'dt-card';
  const counts = [
    { label: 'Late cancellations', a: m.missedMonth.late, b: m.missedYear.late },
    { label: 'Cancelled in time', a: m.missedMonth.free, b: m.missedYear.free },
    { label: 'Cancelled by you', a: m.missedMonth.byYou, b: m.missedYear.byYou },
    { label: 'No-shows', a: m.missedMonth.noShow, b: m.missedYear.noShow },
  ];

  return (
    <div className={phone ? undefined : 'dt-group'} data-cancelled-missed>
      <h3 className={phone ? 'ph-section-title' : 'dt-h'}>Cancelled and missed</h3>
      <div className={`${card} ${phone ? 'ph-pad' : 'dt-pad'}`}>
        <table className="cm-counts">
          <caption className="sr-only">Cancelled and missed sessions</caption>
          <thead><tr><th scope="col">Type</th><th scope="col">This month</th><th scope="col">This year</th></tr></thead>
          <tbody>
            {counts.map(r => <tr key={r.label}><th scope="row">{r.label}</th><td>{r.a}</td><td>{r.b}</td></tr>)}
          </tbody>
        </table>
      </div>
      {note && <OutcomeNote note={note} onDismiss={() => { setNote(null); onChanged(); }} />}
      <div className={card}>
        {m.missed.length === 0 && <p className={phone ? 'ph-empty' : 'dt-hint dt-empty'}>No cancelled or missed sessions yet.</p>}
        {rows.map(({ s, c, kind, fee }) => (
          <div key={s.id} className={phone ? 'ph-moneyrow' : 'dt-lrow dt-lrow-static dt-lrow-wrap'} style={phone ? { flexWrap: 'wrap' } : undefined}>
            <div className={phone ? 'ph-grow' : 'dt-grow'}>
              <b className="pii">{promptLabel(c)}</b>
              <div className={phone ? 'ph-soft' : 'dt-soft'}>
                {shortDay(dublinYmd(s.session_date))}, {clockTime(s.session_date)} · {KIND_LABEL[kind]} · {FEE_LABEL[fee]}
              </div>
            </div>
            {kind === 'not_recorded' && openId !== s.id && (
              <button type="button" className={phone ? 'ph-smallbtn' : 'dt-btn'} aria-label={`Add details: ${c.full_name}, ${shortDay(dublinYmd(s.session_date))}`}
                onClick={() => setOpenId(s.id)}>Add details</button>
            )}
            {openId === s.id && (
              <div className="oc-wrap">
                <OutcomeChooser session={s} clientSessions={c.sessions} who={c.full_name.split(' ')[0]} onCancel={() => setOpenId(null)}
                  onDone={d => { setOpenId(null); setNote(d); onChanged(); }} />
              </div>
            )}
          </div>
        ))}
      </div>
      {m.missed.length > FIRST_ROWS && (
        <button type="button" className={phone ? 'ph-linkbtn' : 'dt-link'} aria-expanded={showAll} onClick={() => setShowAll(a => !a)}>
          {showAll ? 'Show fewer' : `Show all (${m.missed.length})`}
        </button>
      )}
    </div>
  );
}
