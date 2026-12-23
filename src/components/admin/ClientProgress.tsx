'use client';

// "Progress" on a client's page (desktop and phone): the OCI-R total over time
// with their attendance underneath, the highest areas, and a row for each
// questionnaire that opens the full results in place. Read-only, and worked out
// entirely from what the dashboard has already loaded (rules: lib/progress.ts).

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ClientKindResults } from './Analytics';
import { useQuestionnaireResponses, type ResponseRow } from './useQuestionnaireResponses';
import { IconChevronRight } from './sage';
import type { ClientRow } from './types';
import { PRACTICE } from '@/practice.config';
import {
  AXIS_LEFT, CUTOFF_TEXT, MARK_LABEL, areaRows, attendance, attendanceText, changeText, chartChoice, chartLayout,
  dayLabel, legendKinds, monthTicks, notRecordedText, noteText, ocirSeries, timeScale,
  type Attendance, type MarkKind, type OcirPoint, type TimeScale,
} from '@/lib/progress';
import { OCIR_TOTAL_CUTOFF } from '@/lib/questionnaires/ocir';
import { beforeSessionSummary } from '@/lib/questionnaires/beforeSession';
import { VALUES } from '@/lib/questionnaires/values';

type Kind = 'ocir' | 'cnip' | 'values';

/** A mark for one session. Shape, not only colour, says what happened. */
function Mark({ x, y, kind, r }: { x: number; y: number; kind: MarkKind; r: number }) {
  if (kind === 'came') return <circle cx={x} cy={y} r={r} fill="var(--sd-header)" />;
  if (kind === 'no_show') {
    const a = r - 0.8;
    return <path d={`M${x - a} ${y - a}L${x + a} ${y + a}M${x + a} ${y - a}L${x - a} ${y + a}`} stroke="var(--sd-ink)" strokeWidth="2.2" strokeLinecap="round" />;
  }
  const inner = r - 0.9;
  return (
    <>
      <circle cx={x} cy={y} r={inner} fill="var(--sd-card)" stroke={kind === 'early' ? 'var(--sd-ink-soft)' : 'var(--sd-ink)'} strokeWidth="1.8" />
      {kind === 'late' && <path d={`M${x} ${y - inner}a${inner} ${inner} 0 0 1 0 ${2 * inner}z`} fill="var(--sd-ink)" />}
    </>
  );
}

/** What the marks show, for a screen reader: the count, then each time they didn't come. */
function attendanceAria(a: Attendance, now: Date): string {
  const missed = a.marks.filter(m => m.kind !== 'came').map(m => `${MARK_LABEL[m.kind]} ${dayLabel(m.t, now)}`);
  return [attendanceText(a), ...missed].join('. ');
}

function Legend({ a }: { a: Attendance }) {
  const kinds = legendKinds(a);
  if (kinds.length === 0) return null;
  return (
    <div className="pg-keys">
      {kinds.map(k => (
        <span key={k} className="pg-key">
          <svg width="12" height="12" aria-hidden="true"><Mark x={6} y={6} kind={k} r={5} /></svg>
          {MARK_LABEL[k]}
        </span>
      ))}
    </div>
  );
}

/** Attendance on its own: the sentence, the marks in order (wrapping) and the legend. */
function Strip({ a, now }: { a: Attendance; now: Date }) {
  const text = attendanceText(a);
  return (
    <>
      {text && <p className="pg-strong">{text}</p>}
      {a.marks.length > 0 && (
        <div className="pg-strip" role="img" aria-label={attendanceAria(a, now)}>
          {a.marks.map(m => <svg key={m.t} width="14" height="14" aria-hidden="true"><Mark x={7} y={7} kind={m.kind} r={5.5} /></svg>)}
        </div>
      )}
      <Legend a={a} />
      {a.notRecorded > 0 && <p className="pg-quiet">{notRecordedText(a.notRecorded)}</p>}
    </>
  );
}

function useWidth(): [(el: HTMLDivElement | null) => void, number] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    const read = () => setWidth(Math.floor(el.getBoundingClientRect().width));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width];
}

/** The line chart. Drawn at the measured width so its text stays sharp. */
function OcirChart({ series, scale, width, phone, months, now }: {
  series: OcirPoint[]; scale: TimeScale; width: number; phone: boolean; months: boolean; now: Date;
}) {
  const c = chartLayout(series, scale, width, phone ? 190 : 210);
  const height = c.plotHeight + (months ? 24 : 0);
  const [active, setActive] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (active === null) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setActive(null); };
    // First in line, so closing the date doesn't also close the page behind it.
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setActive(null); } };
    document.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('keydown', esc, true); };
  }, [active]);

  /** The point nearest the finger or mouse: close points never fight over a target. */
  function pick(e: React.PointerEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    let best = 0, dist = Infinity;
    c.points.forEach((p, i) => {
      const d = Math.hypot(p.x - px, (p.y - py) / 3);
      if (d < dist) { best = i; dist = d; }
    });
    setActive(dist <= 32 ? best : null);
  }

  const describe = (p: OcirPoint) => `${dayLabel(p.at, now)}: ${p.total}`;
  const at = active === null ? null : c.points[active];
  // Completions drawn on top of each other are listed together.
  const tip = at ? series.filter((_, i) => Math.hypot(c.points[i].x - at.x, c.points[i].y - at.y) < 8).map(describe) : [];
  const n = series.length - 1;
  const gridEnd = width - 8;

  return (
    <div ref={box} className="pg-chartbox" style={{ height }}
      onPointerDown={pick}
      onPointerMove={e => { if (e.pointerType === 'mouse') pick(e); }}
      onPointerLeave={e => { if (e.pointerType === 'mouse') setActive(null); }}>
      <svg className="pg-chart" width={width} height={height} aria-hidden="true">
        {c.yTicks.map(v => (
          <g key={v}>
            <line x1={AXIS_LEFT} x2={gridEnd} y1={c.y(v)} y2={c.y(v)} stroke="var(--sd-line)" />
            <text x={AXIS_LEFT - 8} y={c.y(v) + 5} textAnchor="end" className="pg-tick">{v}</text>
          </g>
        ))}
        <line x1={AXIS_LEFT} x2={gridEnd} y1={c.y(OCIR_TOTAL_CUTOFF)} y2={c.y(OCIR_TOTAL_CUTOFF)} stroke="var(--sd-ink-soft)" strokeWidth="1.5" strokeDasharray="6 4" />
        <text x={c.cutoff.x} y={c.cutoff.y} className="pg-tick pg-halo">{CUTOFF_TEXT}</text>
        <polyline points={c.points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="var(--sd-header)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        {c.points.map((p, i) => (
          <circle key={series[i].id} cx={p.x} cy={p.y} r={i === active || i === n ? 7 : 5} fill="var(--sd-header)" stroke="var(--sd-card)" strokeWidth="2" />
        ))}
        {[c.first, c.last].map((l, i) => (
          <text key={i} x={l.x} y={l.y} textAnchor={l.anchor} className="pg-val pg-halo">{l.text}</text>
        ))}
        {months && monthTicks(scale, width).map(t => (
          <text key={t.x} x={t.x} y={c.plotHeight + 18} textAnchor="middle" className="pg-tick">{t.label}</text>
        ))}
      </svg>
      {c.points.map((p, i) => (
        <button key={series[i].id} type="button" className="pg-hit" style={{ left: p.x - 22, top: p.y - 22 }}
          aria-label={describe(series[i])} onClick={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)} />
      ))}
      {at && (
        <div className="pg-tip" aria-hidden="true"
          style={{ left: Math.min(width - 62, Math.max(62, at.x)), top: at.y < 56 ? at.y + 14 : at.y - 14, transform: `translate(-50%, ${at.y < 56 ? '0' : '-100%'})` }}>
          {tip.map((t, i) => <span key={i}>{t}</span>)}
        </div>
      )}
    </div>
  );
}

/** The session marks on the chart's own time axis, with the months underneath. */
function AxisMarks({ a, scale, width, phone, now }: { a: Attendance; scale: TimeScale; width: number; phone: boolean; now: Date }) {
  // Smaller marks when sessions sit close, so they never run together.
  const gap = Math.min(...a.marks.slice(1).map((m, i) => scale.x(m.t) - scale.x(a.marks[i].t)), 100);
  const r = Math.min(phone ? 5 : 5.5, Math.max(3.5, (gap - 3) / 2));
  return (
    <svg className="pg-chart" width={width} height={38} role="img" aria-label={attendanceAria(a, now)}>
      {a.marks.map(m => <Mark key={m.t} x={scale.x(m.t)} y={8} kind={m.kind} r={r} />)}
      {monthTicks(scale, width).map(t => (
        <text key={t.x} x={t.x} y={34} textAnchor="middle" className="pg-tick" aria-hidden="true">{t.label}</text>
      ))}
    </svg>
  );
}

function Areas({ series, now }: { series: OcirPoint[]; now: Date }) {
  const [all, setAll] = useState(false);
  const rows = areaRows(series);
  const sub = series.length > 1
    ? `out of 4, compared with ${dayLabel(series[0].at, now)}`
    : `${dayLabel(series[0].at, now)}, out of 4`;
  if (rows.length === 0) return <p>No areas scored above 0.</p>;
  return (
    <>
      <p className="pg-head"><b>Highest areas</b> <span className="pg-sub">{sub}</span></p>
      <ul className={`pg-areas${series.length > 1 ? '' : ' is-single'}`}>
        {(all ? rows : rows.slice(0, 3)).map(r => (
          <li key={r.id} className="pg-area">
            <span>{r.name}</span>
            <i aria-hidden="true"><u style={{ width: `${(r.sum / 12) * 100}%` }} /></i>
            <b>{r.value}</b>
            {r.was !== null && <em>{r.was}</em>}
          </li>
        ))}
      </ul>
      <button type="button" className="pg-more" aria-expanded={all} onClick={() => setAll(v => !v)}>
        {all ? 'Show top three' : 'Show all six areas'}
      </button>
    </>
  );
}

function MainCard({ series, a, phone, now }: { series: OcirPoint[]; a: Attendance; phone: boolean; now: Date }) {
  const [ref, width] = useWidth();
  const hasAttendance = a.total > 0 || a.older || a.notRecorded > 0;
  if (series.length === 0) return hasAttendance ? <div className="pg-card pii"><Strip a={a} now={now} /></div> : null;

  const choice = width > 0 ? chartChoice(series, a.marks, now, width) : 'none';
  const scale = choice === 'none' ? null
    : timeScale([...series.map(p => p.t), ...(choice === 'shared' ? a.marks.map(m => m.t) : [])], width);
  const latest = series[series.length - 1];

  return (
    <div className="pg-card pii">
      <p className="pg-cap">OCI-R total, out of 72</p>
      <p className="pg-big"><b>{latest.total}</b><span>{changeText(series, now)}</span></p>
      <p className="pg-note">{noteText(series)}</p>
      {series.length > 1 && (
        <div ref={ref} className="pg-plot">
          {scale && (
            <>
              <OcirChart series={series} scale={scale} width={width} phone={phone} months={choice === 'split'} now={now} />
              {choice === 'shared' && (
                <>
                  <p className="pg-strong pg-inset">{attendanceText(a)}</p>
                  <AxisMarks a={a} scale={scale} width={width} phone={phone} now={now} />
                </>
              )}
            </>
          )}
        </div>
      )}
      {series.length > 1 && (
        <table className="pg-sr">
          <caption>OCI-R totals, out of 72</caption>
          <thead><tr><th scope="col">Date</th><th scope="col">Total</th></tr></thead>
          <tbody>{series.map(p => <tr key={p.id}><td>{dayLabel(p.at, now)}</td><td>{p.total}</td></tr>)}</tbody>
        </table>
      )}
      {series.length === 1 && <p>The line starts once they’ve done a second OCI-R.</p>}
      {choice === 'shared' && (
        <>
          <Legend a={a} />
          {a.notRecorded > 0 && <p className="pg-quiet">{notRecordedText(a.notRecorded)}</p>}
        </>
      )}
      {(series.length === 1 || choice === 'split') && hasAttendance && (
        <>
          <hr />
          <Strip a={a} now={now} />
        </>
      )}
      <hr />
      <Areas series={series} now={now} />
    </div>
  );
}

interface Row { kind: Kind; title: string; date: string; summary: string; pii?: boolean }

/** One line for each questionnaire they've done. Copied from their answers, nothing added. */
function resultRows(mine: ResponseRow[], client: ClientRow, now: Date): Row[] {
  const s = beforeSessionSummary(mine, client, [], { now });
  const rows: Row[] = [];
  const newest = (kind: Kind) => mine.filter(r => r.kind === kind)
    .sort((a, b) => new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime())[0];
  const add = (kind: Kind, title: string, summary: string, pii = false) => {
    const r = newest(kind);
    if (r) rows.push({ kind, title, date: dayLabel(r.submitted_at, now), summary, pii });
  };
  add('ocir', 'OCI-R', 'Every answer and how it’s scored');
  // One short line: the first words of up to two strong preferences, then how many more.
  const strong = (s?.cnip?.strong ?? []).map(x => x.text.split(',')[0]);
  const more = strong.length > 2 ? ` And ${strong.length - 2} more.` : '';
  // Never hidden behind a tap: they ticked "something I'd dislike happening in therapy".
  const prefs = strong.length === 0 ? 'No strong preferences.' : `${strong.slice(0, 2).join('. ')}.${more}`;
  add('cnip', 'Therapy preferences', !s?.cnip ? 'Full results'
    : s.cnip.dislike ? `Ticked “something I’d dislike”. Worth asking. ${prefs}` : prefs, true);
  // Built-in value names read as a list ("Acceptance, challenge"); their own words are left as typed.
  const builtIn = new Set(VALUES.map(v => v.name));
  const top = (s?.values?.top ?? []).slice(0, 3).map((name, i) => i > 0 && builtIn.has(name) ? name.toLowerCase() : name);
  add('values', 'Values', top.join(', ') || 'Full results', true);
  return rows;
}

function Rows({ rows, client }: { rows: Row[]; client: ClientRow }) {
  const [open, setOpen] = useState<Kind[]>([]);
  const base = useId();
  if (rows.length === 0) return null;
  return (
    <div className="pg-rows">
      {rows.map(r => {
        const isOpen = open.includes(r.kind);
        const id = `${base}-${r.kind}`;
        return (
          <div key={r.kind} className="pg-item">
            <button type="button" className="pg-row" aria-expanded={isOpen} aria-controls={id}
              onClick={() => setOpen(o => isOpen ? o.filter(k => k !== r.kind) : [...o, r.kind])}>
              <span className="pg-txt"><b>{r.title}</b><span className={r.pii ? 'pii' : undefined}>{r.summary}</span></span>
              <em>{r.date}</em>
              <span className="pg-chev" aria-hidden="true"><IconChevronRight /></span>
            </button>
            <div id={id} className="pg-detail" hidden={!isOpen}>
              {isOpen && <ClientKindResults client={client} kind={r.kind} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ClientProgress({ client, phone = false }: { client: ClientRow; phone?: boolean }) {
  const { responses, status, refresh } = useQuestionnaireResponses();
  // The load keeps its error status while it retries, so say here that it is trying.
  const [retrying, setRetrying] = useState(false);
  async function retry() {
    setRetrying(true);
    try { await refresh(); } finally { setRetrying(false); }
  }
  const mine = useMemo(() => responses.filter(r => r.client_id === client.id), [responses, client.id]);
  const now = new Date();
  const a = attendance(client.sessions, now, PRACTICE.sessionMinutes);
  const series = useMemo(() => ocirSeries(mine.filter(r => r.kind === 'ocir')), [mine]);
  const rows = resultRows(mine, client, now);
  const loading = mine.length === 0 && (retrying || status === 'idle' || status === 'loading');
  const failed = !loading && mine.length === 0 && (status === 'error' || status === 'missing');

  const Heading = phone ? 'h3' : 'h2';
  return (
    <div className={`pg${phone ? ' is-phone' : ''}`}>
      <Heading className={phone ? 'ph-section-title' : 'dt-h'} id="client-results">Progress</Heading>
      <MainCard series={series} a={a} phone={phone} now={now} />
      <Rows rows={rows} client={client} />
      {loading && <p className="pg-quiet pg-outside" role="status">Loading questionnaire results…</p>}
      {failed && (
        <p className="pg-quiet pg-outside" role="alert">
          Couldn’t load questionnaire results. <button type="button" className="pg-more is-inline" onClick={() => void retry()}>Try again</button>
        </p>
      )}
      {!loading && !failed && rows.length === 0 && <p className="pg-quiet pg-outside">No questionnaires yet. Send one from Forms.</p>}
    </div>
  );
}
