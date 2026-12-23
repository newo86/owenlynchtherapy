// The "Progress" section on a client's page: attendance over the last six
// months, the OCI-R totals over time and the chart's geometry. Pure (no React,
// no database): everything is worked out from data the dashboard already has.
// It describes; it never judges ("lower", "higher", never "better").

import { cancelKind, isDeleted, type CancelFields, type CancelKind } from './cancellations';
import {
  OCIR_SUBSCALES, OCIR_SUBSCALE_CUTOFF, OCIR_TOTAL_CUTOFF, ocirScoresOf, type OcirScores,
} from './questionnaires/ocir';

const DAY = 86_400_000;
/** "Last 6 months". */
export const WINDOW_DAYS = 183;

// ── Dates ───────────────────────────────────────────────────────────────────

const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IE', { timeZone: 'Europe/Dublin', ...opts });
const YEAR = fmt({ year: 'numeric' });
const DAY_MONTH = fmt({ day: 'numeric', month: 'short' });
const DAY_MONTH_YEAR = fmt({ day: 'numeric', month: 'short', year: 'numeric' });

/** "22 Sep", with the year when it isn't this year. */
export function dayLabel(when: string | number, now: Date): string {
  const d = new Date(when);
  return (YEAR.format(d) === YEAR.format(now) ? DAY_MONTH : DAY_MONTH_YEAR).format(d);
}

// ── Attendance ──────────────────────────────────────────────────────────────

export type MarkKind = 'came' | 'early' | 'late' | 'no_show';
export const MARK_LABEL: Record<MarkKind, string> = {
  came: 'Came', early: 'Cancelled in time', late: 'Late cancellation', no_show: 'No\u2011show',
};
const MARK_ORDER: MarkKind[] = ['came', 'early', 'late', 'no_show'];

export interface AttendanceSession extends CancelFields { session_date: string }

export interface Attendance {
  /** One per counted session in the window, oldest first. */
  marks: Array<{ t: number; kind: MarkKind }>;
  came: number;
  total: number;
  /** There are counted sessions from before the window too. */
  older: boolean;
  /** Cancellations in the window with no details: not counted, not drawn. */
  notRecorded: number;
}

/** When two rows share a time slot, the one that says most about what happened. */
function rank(s: AttendanceSession): number {
  if (s.status !== 'cancelled') {
    return 10 + (s.payment_status === 'paid' ? 4 : 0) + (s.status === 'attended' ? 2 : 0) + (s.status === 'no_show' ? 1 : 0);
  }
  const k = cancelKind(s);
  return k === 'late' || k === 'free_pass' || k === 'free' ? 3 : k === 'by_you' ? 2 : 1;
}

const MARK_OF: Partial<Record<CancelKind, MarkKind>> = { free: 'early', late: 'late', free_pass: 'late', no_show: 'no_show' };

export function attendance(sessions: AttendanceSession[], now: Date, sessionMinutes: number): Attendance {
  const slots = new Map<number, AttendanceSession>();
  for (const s of sessions) {
    const t = new Date(s.session_date).getTime();
    if (Number.isNaN(t) || t + sessionMinutes * 60_000 > now.getTime() || isDeleted(s)) continue;
    const had = slots.get(t);
    if (!had || rank(s) > rank(had)) slots.set(t, s);
  }
  const from = now.getTime() - WINDOW_DAYS * DAY;
  const out: Attendance = { marks: [], came: 0, total: 0, older: false, notRecorded: 0 };
  for (const [t, s] of [...slots].sort((a, b) => a[0] - b[0])) {
    const k = cancelKind(s);
    if (k === 'by_you') continue;
    if (k === 'not_recorded') { if (t >= from) out.notRecorded++; continue; }
    if (t < from) { out.older = true; continue; }
    const kind = (k && MARK_OF[k]) || 'came';
    out.marks.push({ t, kind });
    out.total++;
    if (kind === 'came') out.came++;
  }
  return out;
}

/** "Came to 12 of 14 sessions". Null when there is nothing to say. */
export function attendanceText(a: Attendance): string | null {
  if (a.total === 0) return a.older ? 'Last 6 months: no sessions' : null;
  const tail = `${a.came} of ${a.total} session${a.total === 1 ? '' : 's'}`;
  return a.older ? `Last 6 months: came to ${tail}` : `Came to ${tail}`;
}

/** The legend: only the kinds that are there, and none if everyone "came". */
export function legendKinds(a: Attendance): MarkKind[] {
  const present = MARK_ORDER.filter(k => a.marks.some(m => m.kind === k));
  return present.every(k => k === 'came') ? [] : present;
}

export function notRecordedText(n: number): string | null {
  if (n === 0) return null;
  return n === 1
    ? '1 cancellation isn\u2019t counted because its details aren\u2019t recorded.'
    : `${n} cancellations aren\u2019t counted because their details aren\u2019t recorded.`;
}

// ── OCI-R ───────────────────────────────────────────────────────────────────

export interface OcirPoint { id: string; t: number; at: string; total: number; scores: OcirScores }

/** Every readable completion, oldest first. */
export function ocirSeries(rows: Array<{ id: string; answers: unknown; scores: unknown; submitted_at: string }>): OcirPoint[] {
  const out: OcirPoint[] = [];
  for (const r of rows) {
    const scores = ocirScoresOf(r);
    const t = new Date(r.submitted_at).getTime();
    if (scores && !Number.isNaN(t)) out.push({ id: r.id, t, at: r.submitted_at, total: scores.total, scores });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** The words beside the big number: the latest total against the first. */
export function changeText(series: OcirPoint[], now: Date): string {
  const first = series[0], last = series[series.length - 1];
  if (series.length === 1) return `on ${dayLabel(first.at, now)}, their first`;
  const d = last.total - first.total;
  const since = dayLabel(first.at, now);
  return d === 0 ? `Same as on ${since}` : `${Math.abs(d)} ${d < 0 ? 'lower' : 'higher'} than on ${since}`;
}

const list = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export function noteText(series: OcirPoint[]): string {
  const last = series[series.length - 1];
  const earlier = series.slice(0, -1);
  const cut = OCIR_TOTAL_CUTOFF;
  const diag = 'Not a diagnosis.';
  if (last.total > cut) {
    const still = earlier.length > 0 && earlier.every(p => p.total >= cut);
    return `${still ? 'Still above' : 'Above'} ${cut}, the total that suggests OCD. ${diag}`;
  }
  if (last.total === cut) return `At ${cut}, the total that suggests OCD. ${diag}`;
  const high = OCIR_SUBSCALES.filter((_, i) => last.scores.subscales[i].mean >= OCIR_SUBSCALE_CUTOFF).map(s => s.name);
  if (high.length > 0) {
    return `Under ${cut}, but ${list(high)} ${high.length === 1 ? 'is' : 'are'} ${OCIR_SUBSCALE_CUTOFF} or more, which suggests OCD. ${diag}`;
  }
  return `Under ${cut}, the total that suggests OCD.`;
}

export interface AreaRow {
  id: string;
  name: string;
  /** 0 to 12; the bar is sum / 12. */
  sum: number;
  value: string;
  /** "was 3.3", "same", or null with only one completion. */
  was: string | null;
}

/** The latest OCI-R's six areas, highest first (ties keep the standard order). Empty if all are 0. */
export function areaRows(series: OcirPoint[]): AreaRow[] {
  const last = series[series.length - 1];
  const first = series.length > 1 ? series[0] : null;
  if (!last || last.scores.subscales.every(s => s.sum === 0)) return [];
  return OCIR_SUBSCALES.map((sc, i) => {
    const sum = last.scores.subscales[i].sum;
    const before = first ? first.scores.subscales[i].sum : null;
    // Two decimals only if one would make two different values look equal.
    const dp = before !== null && before !== sum && (before / 3).toFixed(1) === (sum / 3).toFixed(1) ? 2 : 1;
    return {
      id: sc.id, name: sc.name, sum, value: (sum / 3).toFixed(dp),
      was: before === null ? null : before === sum ? 'same' : `was ${(before / 3).toFixed(dp)}`,
    };
  }).sort((a, b) => b.sum - a.sum); // stable
}

// ── Chart geometry (pixels, at the measured width) ──────────────────────────

/** 24, 36 … 72: always high enough to show the 18 line. */
export function axisMax(totals: number[]): number {
  return Math.min(72, Math.max(24, Math.ceil(Math.max(0, ...totals) / 12) * 12));
}

/** Room for the y-axis numbers. */
export const AXIS_LEFT = 26;
/** Kept free inside the plot for the first and last points' labels. */
const LABEL_ROOM = 34;
/** Closest two session marks may sit before they stop sharing the chart's time axis. */
const MIN_MARK_GAP = 10;
/** A time axis never covers less than this, so same-day completions still draw. */
const MIN_SPAN = 14 * DAY;

export interface TimeScale { t0: number; t1: number; x: (t: number) => number }

export function timeScale(times: number[], width: number): TimeScale {
  let t0 = Math.min(...times), t1 = Math.max(...times);
  if (t1 - t0 < MIN_SPAN) {
    const mid = (t0 + t1) / 2;
    t0 = mid - MIN_SPAN / 2; t1 = mid + MIN_SPAN / 2;
  }
  const a = AXIS_LEFT + LABEL_ROOM, b = Math.max(a + 1, width - LABEL_ROOM);
  return { t0, t1, x: t => a + (t - t0) / (t1 - t0) * (b - a) };
}

/** 'shared': the session marks sit under the line on the same time axis.
 *  'split': the chart has its own axis and attendance is a separate strip.
 *  'none': fewer than two completions, so no chart. */
export function chartChoice(series: OcirPoint[], marks: Array<{ t: number }>, now: Date, width: number): 'none' | 'shared' | 'split' {
  if (series.length < 2) return 'none';
  if (marks.length === 0 || series[0].t < now.getTime() - WINDOW_DAYS * DAY) return 'split';
  const { x } = timeScale([...series.map(p => p.t), ...marks.map(m => m.t)], width);
  const crowded = marks.some((m, i) => i > 0 && x(m.t) - x(marks[i - 1].t) < MIN_MARK_GAP);
  return crowded ? 'split' : 'shared';
}

export interface MonthTick { x: number; label: string }

const CHAR = 8; // about one character at 14px
const MONTH = fmt({ month: 'short' });

/** Month names along the axis, thinned so they never overlap; years where the axis crosses one. */
export function monthTicks(scale: TimeScale, width: number): MonthTick[] {
  const start = new Date(scale.t0), end = new Date(scale.t1);
  const multiYear = start.getUTCFullYear() !== end.getUTCFullYear();
  const months: Array<{ t: number; m: number; y: number }> = [];
  for (let y = start.getUTCFullYear(), m = start.getUTCMonth() + 1; ; m++) {
    if (m > 11) { m = 0; y++; }
    const t = Date.UTC(y, m, 1, 12);
    if (t > scale.t1) break;
    months.push({ t, m, y });
  }
  const place = (t: number, label: string) => {
    const half = label.length * CHAR / 2;
    return { x: Math.min(width - half, Math.max(half, scale.x(t))), label, half };
  };
  const clear = (a: { x: number; half: number }, b: { x: number; half: number }) => b.x - b.half - (a.x + a.half) >= 6;
  const text = (t: number, m: number, y: number, step: number, leading: boolean) =>
    step >= 12 ? String(y) : multiYear && (leading || m === 0) ? `${MONTH.format(t)} ${y}` : MONTH.format(t);

  let chosen: ReturnType<typeof place>[] = [];
  let step = 1;
  for (const s of [1, 2, 3, 6, 12, 24, 60]) {
    step = s;
    chosen = months.filter(x => s >= 12 ? x.m === 0 && x.y % (s / 12) === 0 : x.m % s === 0)
      .map((x, i) => place(x.t, text(x.t, x.m, x.y, s, i === 0)));
    if (chosen.every((c, i) => i === 0 || clear(chosen[i - 1], c))) break;
  }
  // The part-month the axis starts in, if there is room for it.
  const lead = place(scale.t0, text(scale.t0, start.getUTCMonth(), start.getUTCFullYear(), step, true));
  if (chosen.length === 0 || clear(lead, chosen[0])) chosen.unshift(lead);
  return chosen.map(({ x, label }) => ({ x, label }));
}

export interface ValueLabel { x: number; y: number; anchor: 'start' | 'end'; text: string }

export interface ChartLayout {
  yMax: number;
  plotHeight: number;
  y: (v: number) => number;
  yTicks: number[];
  points: Array<{ x: number; y: number }>;
  first: ValueLabel;
  last: ValueLabel;
  /** Where "18: suggests OCD" goes (baseline, left edge): the first spot clear of the line. */
  cutoff: { x: number; y: number };
}

export const CUTOFF_TEXT = `${OCIR_TOTAL_CUTOFF}: suggests OCD`;
const CUTOFF_WIDTH = 128;

export function chartLayout(series: OcirPoint[], scale: TimeScale, width: number, plotHeight: number): ChartLayout {
  const top = 18, bottom = 8;
  const yMax = axisMax(series.map(p => p.total));
  const y = (v: number) => top + (1 - v / yMax) * (plotHeight - top - bottom);
  const points = series.map(p => ({ x: scale.x(p.t), y: y(p.total) }));
  const y18 = y(OCIR_TOTAL_CUTOFF);
  // Beside the point, stepping off the dashed line when the two would cross.
  const baseline = (py: number) => Math.abs(py - y18) >= 11 ? py + 6 : py > y18 ? py + 15 : py - 4;
  const n = points.length - 1;
  const first: ValueLabel = { x: points[0].x - 11, y: baseline(points[0].y), anchor: 'end', text: String(series[0].total) };
  const last: ValueLabel = { x: points[n].x + 12, y: baseline(points[n].y), anchor: 'start', text: String(series[n].total) };

  // Things the reference label must keep off: the line, its points, the two numbers.
  const busy: Array<{ x: number; y: number }> = [];
  points.forEach((p, i) => {
    busy.push(p);
    const q = points[i + 1];
    if (!q) return;
    const steps = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 3);
    for (let k = 1; k < steps; k++) busy.push({ x: p.x + (q.x - p.x) * k / steps, y: p.y + (q.y - p.y) * k / steps });
  });
  for (const l of [first, last]) {
    const from = l.anchor === 'end' ? l.x - 20 : l.x;
    for (let k = 0; k <= 20; k += 5) busy.push({ x: from + k, y: l.y - 6 });
  }
  const free = (c: { x: number; y: number }) =>
    !busy.some(b => b.x > c.x - 6 && b.x < c.x + CUTOFF_WIDTH + 6 && b.y > c.y - 17 && b.y < c.y + 9);
  const left = AXIS_LEFT + 4;
  const right = Math.max(left, width - 8 - CUTOFF_WIDTH);
  const middle = (left + right) / 2;
  const spots = [left, right, middle].flatMap(x => [{ x, y: y18 + 18 }, { x, y: y18 - 8 }]);
  const cutoff = spots.find(free) ?? spots[0];

  return {
    yMax, plotHeight, y, points, first, last, cutoff,
    yTicks: Array.from({ length: yMax / 12 + 1 }, (_, i) => i * 12),
  };
}
