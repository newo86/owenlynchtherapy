import { describe, it, expect } from 'vitest';
import {
  areaRows, attendance, attendanceText, axisMax, changeText, chartChoice, chartLayout, dayLabel, legendKinds,
  monthTicks, notRecordedText, noteText, ocirSeries, timeScale, AXIS_LEFT, type AttendanceSession,
} from './progress';
import { OCIR_SUBSCALES } from './questionnaires/ocir';

const now = new Date('2026-12-22T15:20:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
const s = (days: number, over: Partial<AttendanceSession> = {}): AttendanceSession =>
  ({ session_date: ago(days), status: 'attended', payment_status: 'unpaid', ...over });
const cancelled = (days: number, over: Partial<AttendanceSession> = {}) => s(days, { status: 'cancelled', ...over });
const client = (notice: 'early' | 'late') => ({ cancelled_by: 'client', cancellation_notice: notice });

function row(date: string, sums: number[]) {
  const items = Array<number>(18).fill(0);
  OCIR_SUBSCALES.forEach((sc, i) => sc.items.forEach((n, j) => { items[n - 1] = Math.floor((sums[i] + j) / 3); }));
  return { id: `${date}-${sums.join('')}`, answers: { items }, scores: null, submitted_at: date };
}
const A = row('2026-09-22T10:00:00Z', [2, 10, 5, 4, 3, 10]);   // 34
const B = row('2026-10-20T10:00:00Z', [2, 8, 4, 3, 2, 8]);     // 27
const D = row('2026-12-15T10:00:00Z', [2, 6, 3, 2, 2, 6]);     // 21

describe('attendance', () => {
  it('counts past sessions, leaving out deleted ones and ones I cancelled', () => {
    const a = attendance([
      s(7), s(14, { status: 'scheduled' }), s(-7, { status: 'scheduled' }),
      cancelled(21, client('early')), cancelled(28, client('late')),
      cancelled(35, { ...client('late'), free_pass_used: true }), s(42, { status: 'no_show' }),
      cancelled(49, { cancelled_by: 'therapist' }), cancelled(56, { deleted_at: ago(1) }),
    ], now, 50);
    expect(a.marks.map(m => m.kind)).toEqual(['no_show', 'late', 'late', 'early', 'came', 'came']);
    expect([a.came, a.total, a.older, a.notRecorded]).toEqual([2, 6, false, 0]);
    expect(attendanceText(a)).toBe('Came to 2 of 6 sessions');
    expect(legendKinds(a)).toEqual(['came', 'early', 'late', 'no_show']);
  });
  it('waits for a session to end', () => {
    const at = (mins: number) => ({ ...s(0), session_date: new Date(now.getTime() - mins * 60_000).toISOString() });
    expect(attendance([at(49)], now, 50).total).toBe(0);
    expect(attendance([at(50)], now, 50).total).toBe(1);
  });
  it('counts one per time slot: the live row beats a cancelled twin', () => {
    const a = attendance([cancelled(7, client('early')), s(7), s(7), cancelled(14, {}), cancelled(14, client('late'))], now, 50);
    expect(a.marks.map(m => m.kind)).toEqual(['late', 'came']);
    expect(a.notRecorded).toBe(0);
  });
  it('does not count cancellations with no details, and says so', () => {
    const a = attendance([s(7), cancelled(14), cancelled(400)], now, 50);
    expect([a.total, a.notRecorded, a.older]).toEqual([1, 1, false]);
    expect(attendanceText(a)).toBe('Came to 1 of 1 session');
    expect(notRecordedText(1)).toBe('1 cancellation isn’t counted because its details aren’t recorded.');
    expect(notRecordedText(2)).toBe('2 cancellations aren’t counted because their details aren’t recorded.');
    expect(notRecordedText(0)).toBeNull();
  });
  it('says "Last 6 months" when older sessions fall outside the window', () => {
    expect(attendanceText(attendance([s(7), s(184)], now, 50))).toBe('Last 6 months: came to 1 of 1 session');
    expect(attendanceText(attendance([s(182)], now, 50))).toBe('Came to 1 of 1 session');
    expect(attendanceText(attendance([s(200)], now, 50))).toBe('Last 6 months: no sessions');
    expect(attendanceText(attendance([], now, 50))).toBeNull();
  });
  it('has no legend when everyone came', () => {
    expect(legendKinds(attendance([s(7), s(14)], now, 50))).toEqual([]);
  });
});

describe('OCI-R words', () => {
  it('reads completions oldest first and skips unreadable ones', () => {
    const series = ocirSeries([D, A, { id: 'x', answers: { items: [1] }, scores: null, submitted_at: ago(1) }, B]);
    expect(series.map(p => p.total)).toEqual([34, 27, 21]);
  });
  it('compares the latest with the first, with the year when it is not this one', () => {
    expect(changeText(ocirSeries([A, B, D]), now)).toMatch(/^13 lower than on 22 Sept?$/);
    expect(changeText(ocirSeries([D, { ...A, submitted_at: '2026-12-16T10:00:00Z' }]), now)).toBe('13 higher than on 15 Dec');
    expect(changeText(ocirSeries([D, { ...D, id: 'y', submitted_at: ago(1) }]), now)).toBe('Same as on 15 Dec');
    expect(changeText(ocirSeries([D]), now)).toBe('on 15 Dec, their first');
    expect(dayLabel('2025-09-22T10:00:00Z', now)).toMatch(/^22 Sept? 2025$/);
  });
  const note = (...sums: number[][]) => noteText(ocirSeries(sums.map((x, i) => row(ago(100 - i), x))));
  it('words the note by where the latest total sits', () => {
    const t34 = [2, 10, 5, 4, 3, 10], t18 = [3, 3, 3, 3, 3, 3], t12 = [2, 2, 2, 2, 2, 2];
    expect(note(t34)).toBe('Above 18, the total that suggests OCD. Not a diagnosis.');
    expect(note(t18, t34)).toBe('Still above 18, the total that suggests OCD. Not a diagnosis.');
    expect(note(t12, t34, t34)).toBe('Above 18, the total that suggests OCD. Not a diagnosis.');
    expect(note(t34, t18)).toBe('At 18, the total that suggests OCD. Not a diagnosis.');
    expect(note(t12)).toBe('Under 18, the total that suggests OCD.');
    expect(note([0, 8, 0, 0, 0, 0])).toBe('Under 18, but Checking is 2.5 or more, which suggests OCD. Not a diagnosis.');
    expect(note([0, 8, 0, 0, 8, 0])).toBe('Under 18, but Checking and Washing are 2.5 or more, which suggests OCD. Not a diagnosis.');
  });
});

describe('highest areas', () => {
  it('sorts high to low, ties in the standard order, with the first as "was"', () => {
    const rows = areaRows(ocirSeries([A, B, D]));
    expect(rows.map(r => [r.name, r.value, r.was])).toEqual([
      ['Checking', '2.0', 'was 3.3'], ['Obsessing', '2.0', 'was 3.3'], ['Ordering', '1.0', 'was 1.7'],
      ['Hoarding', '0.7', 'same'], ['Neutralising', '0.7', 'was 1.3'], ['Washing', '0.7', 'was 1.0'],
    ]);
  });
  it('has no "was" with one completion, and nothing when every area is 0', () => {
    expect(areaRows(ocirSeries([D]))[0].was).toBeNull();
    expect(areaRows(ocirSeries([row(ago(1), [0, 0, 0, 0, 0, 0])]))).toEqual([]);
  });
  it('shows two decimals when one would make different values look equal', () => {
    const [first, last] = ocirSeries([A, D]);
    const bump = (p: typeof first, sum: number) => ({ ...p, scores: { ...p.scores, subscales: p.scores.subscales.map((x, i) => i ? x : { ...x, sum }) } });
    const hoarding = areaRows([bump(first, 6.1), bump(last, 6)]).find(r => r.name === 'Hoarding')!;
    expect([hoarding.value, hoarding.was]).toEqual(['2.00', 'was 2.03']);
  });
});

describe('chart', () => {
  it('picks an axis maximum in twelves that always shows the 18 line', () => {
    expect([axisMax([0]), axisMax([21]), axisMax([34]), axisMax([36]), axisMax([37]), axisMax([72])])
      .toEqual([24, 24, 36, 36, 48, 72]);
  });
  const weekly = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => ({ t: now.getTime() - (from - i) * 7 * DAY }));
  it('chooses a shared axis, a separate strip, or no chart', () => {
    const series = ocirSeries([A, B, D]);
    expect(chartChoice(series.slice(0, 1), weekly(14, 1), now, 600)).toBe('none');
    expect(chartChoice(series, weekly(14, 1), now, 300)).toBe('shared');
    expect(chartChoice(series, weekly(25, 1), now, 248)).toBe('split');   // dots would overlap
    expect(chartChoice(series, weekly(25, 1), now, 800)).toBe('shared');
    expect(chartChoice(series, [], now, 600)).toBe('split');
    expect(chartChoice(ocirSeries([row(ago(200), [2, 2, 2, 2, 2, 2]), D]), weekly(14, 1), now, 600)).toBe('split');
  });
  it('draws same-day completions without dividing by nothing', () => {
    const series = ocirSeries([D, { ...A, submitted_at: D.submitted_at }]);
    const c = chartLayout(series, timeScale(series.map(p => p.t), 248), 248, 190);
    for (const p of c.points) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });
  it('keeps both numbers inside the chart and off the y-axis, at any width', () => {
    for (const width of [248, 321, 700]) {
      for (const series of [ocirSeries([A, D]), ocirSeries([row(ago(80), [12, 12, 12, 12, 12, 12]), D])]) {
        const c = chartLayout(series, timeScale(series.map(p => p.t), width), width, 190);
        expect(c.first.x - 20).toBeGreaterThanOrEqual(AXIS_LEFT);
        expect(c.last.x + 20).toBeLessThanOrEqual(width);
        expect(c.first.y - 12).toBeGreaterThanOrEqual(0);
      }
    }
  });
  it('moves the "18" label when the line runs through its usual place', () => {
    const low = ocirSeries([row(ago(60), [2, 2, 2, 2, 2, 2]), D]); // starts at 12, under the 18 line on the left
    const c = chartLayout(low, timeScale(low.map(p => p.t), 320), 320, 190);
    expect(c.cutoff).not.toEqual({ x: AXIS_LEFT + 4, y: c.y(18) + 18 });
  });
  it('never overlaps month names, and shows years when the axis crosses one', () => {
    for (const [from, width] of [['2026-09-12', 248], ['2025-02-01', 248], ['2023-01-10', 248], ['2025-11-30', 700], ['2026-12-10', 248]] as const) {
      const scale = timeScale([Date.parse(from), now.getTime()], width);
      const ticks = monthTicks(scale, width);
      expect(ticks.length).toBeGreaterThan(0);
      ticks.forEach((t, i) => {
        if (i) expect(t.x - t.label.length * 4 - (ticks[i - 1].x + ticks[i - 1].label.length * 4)).toBeGreaterThanOrEqual(6);
      });
      if (from.startsWith('2025')) expect(ticks.some(t => /20\d\d/.test(t.label))).toBe(true);
    }
  });
});
