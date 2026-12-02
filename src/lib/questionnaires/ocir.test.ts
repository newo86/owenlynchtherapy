import { describe, it, expect } from 'vitest';
import {
  OCIR_ITEMS, OCIR_SUBSCALES, OCIR_RESPONSES, scoreOcir, parseOcirAnswers, ocirChange, ocirScoresOf, highestSubscale,
  type OcirAnswers, type OcirResponse,
} from './ocir';
import { beforeSessionSummary, fmtMean, type QuestionnaireResponse } from './beforeSession';

const all = (v: OcirResponse): OcirAnswers => ({ items: OCIR_ITEMS.map(() => v) });
/** All zeros except the given 1-based items. */
const only = (set: Record<number, OcirResponse>): OcirAnswers => ({ items: OCIR_ITEMS.map((_, i) => set[i + 1] ?? 0) });

describe('OCI-R content', () => {
  it('has 18 items, 6 subscales of 3 covering each item once, and a 0 to 4 scale', () => {
    expect(OCIR_ITEMS).toHaveLength(18);
    expect(OCIR_SUBSCALES.map(s => s.items.length)).toEqual([3, 3, 3, 3, 3, 3]);
    expect(OCIR_SUBSCALES.flatMap(s => s.items).sort((a, b) => a - b)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    expect(OCIR_RESPONSES.map(r => r.label)).toEqual(['Not at all', 'A little', 'Moderately', 'A lot', 'Extremely']);
  });
  it('maps the subscales to the manual\'s items', () => {
    const by = Object.fromEntries(OCIR_SUBSCALES.map(s => [s.id, s.items]));
    expect(by).toEqual({
      hoarding: [1, 7, 13], checking: [2, 8, 14], ordering: [3, 9, 15],
      neutralising: [4, 10, 16], washing: [5, 11, 17], obsessing: [6, 12, 18],
    });
  });
  it('keeps the first and last items verbatim', () => {
    expect(OCIR_ITEMS[0]).toBe('I have saved up so many things that they get in the way.');
    expect(OCIR_ITEMS[17]).toBe('I frequently get nasty thoughts and have difficulty in getting rid of them.');
  });
});

describe('scoreOcir', () => {
  it('scores all zeros and all fours (0 and 72)', () => {
    const z = scoreOcir(all(0));
    expect(z.total).toBe(0); expect(z.overallMean).toBe(0); expect(z.flagged).toBe(false);
    const f = scoreOcir(all(4));
    expect(f.total).toBe(72); expect(f.overallMean).toBe(4); expect(f.flagged).toBe(true);
    expect(f.subscales.every(s => s.sum === 12 && s.mean === 4)).toBe(true);
  });

  it('reports subscale means to two decimals', () => {
    const s = scoreOcir(only({ 2: 4, 8: 3, 14: 3 })); // checking sum 10
    const checking = s.subscales.find(x => x.id === 'checking')!;
    expect(checking.sum).toBe(10);
    expect(checking.mean).toBe(3.33);
    expect(s.total).toBe(10);
    expect(s.overallMean).toBe(0.56);
  });

  it('sums each subscale from the right items', () => {
    const s = scoreOcir(only({ 1: 1, 7: 2, 13: 3, 6: 4 }));
    expect(s.subscales.find(x => x.id === 'hoarding')!.sum).toBe(6);
    expect(s.subscales.find(x => x.id === 'obsessing')!.sum).toBe(4);
    expect(s.subscales.find(x => x.id === 'washing')!.sum).toBe(0);
  });

  it('flags at a total of 18, not 17', () => {
    // Spread over all six subscales so no subscale mean reaches 2.5: 17 = twelve 1s... use 1s and 2s.
    const seventeen = all(0).items.map((_, i) => (i < 17 ? 1 : 0)) as OcirResponse[];
    expect(scoreOcir({ items: seventeen }).total).toBe(17);
    expect(scoreOcir({ items: seventeen }).flagged).toBe(false);
    const eighteen = all(1);
    expect(scoreOcir(eighteen).total).toBe(18);
    expect(scoreOcir(eighteen).flagged).toBe(true);
  });

  it('flags a subscale mean of 2.5 or more even when the total is low, and not 2.33', () => {
    // 4 + 4 + 2 = 10 -> 3.33 ; 4 + 3 + 0 = 7 -> 2.33 ; need mean >= 2.5 => sum >= 7.5, so sum 8
    expect(scoreOcir(only({ 3: 4, 9: 4, 15: 0 })).flagged).toBe(true);   // mean 2.67, total 8
    expect(scoreOcir(only({ 3: 4, 9: 3, 15: 0 })).flagged).toBe(false);  // mean 2.33, total 7
    expect(scoreOcir(only({ 3: 4, 9: 4, 15: 0 })).total).toBe(8);
  });
});

describe('parseOcirAnswers', () => {
  it('accepts exactly 18 integers from 0 to 4', () => {
    expect(parseOcirAnswers(all(2))).toEqual(all(2));
  });
  it('rejects missing, extra, out-of-range, fractional and non-numeric answers', () => {
    expect(parseOcirAnswers(null)).toBeNull();
    expect(parseOcirAnswers({})).toBeNull();
    expect(parseOcirAnswers({ items: all(1).items.slice(0, 17) })).toBeNull();
    expect(parseOcirAnswers({ items: [...all(1).items, 1] })).toBeNull();
    expect(parseOcirAnswers({ items: all(1).items.map((v, i) => (i === 3 ? 5 : v)) })).toBeNull();
    expect(parseOcirAnswers({ items: all(1).items.map((v, i) => (i === 3 ? -1 : v)) })).toBeNull();
    expect(parseOcirAnswers({ items: all(1).items.map((v, i) => (i === 3 ? 1.5 : v)) })).toBeNull();
    expect(parseOcirAnswers({ items: all(1).items.map((v, i) => (i === 3 ? '2' : v)) })).toBeNull();
    expect(parseOcirAnswers({ items: all(1).items.map((v, i) => (i === 3 ? null : v)) })).toBeNull();
  });
});

describe('change and helpers', () => {
  it('reports change in total and per subscale since the previous completion', () => {
    const prev = scoreOcir(only({ 2: 1, 8: 1, 14: 1, 4: 2 })); // checking 1.00, neutralising 0.67
    const now = scoreOcir(only({ 2: 3, 8: 3, 14: 3, 4: 1 }));  // checking 3.00, neutralising 0.33
    const c = ocirChange(now, prev);
    expect(c.total).toBe(9 + 1 - (3 + 2));
    expect(c.subscales.find(s => s.id === 'checking')!.mean).toBe(2);
    expect(c.subscales.find(s => s.id === 'neutralising')!.mean).toBe(-0.33);
    expect(c.subscales.find(s => s.id === 'washing')!.mean).toBe(0);
  });
  it('finds the highest subscale', () => {
    expect(highestSubscale(scoreOcir(only({ 2: 4, 8: 4, 14: 4, 1: 1 })))).toEqual({ name: 'Checking', mean: 4 });
  });
  it('reads saved scores, or recomputes from the answers', () => {
    const a = only({ 5: 4 });
    expect(ocirScoresOf({ answers: a, scores: null })).toEqual(scoreOcir(a));
    expect(ocirScoresOf({ answers: a, scores: scoreOcir(a) })).toEqual(scoreOcir(a));
    expect(ocirScoresOf({ answers: { items: [] }, scores: null })).toBeNull();
  });
  it('formats means for the compact line', () => {
    expect(fmtMean(3)).toBe('3.0');
    expect(fmtMean(2.5)).toBe('2.5');
    expect(fmtMean(2.67)).toBe('2.67');
  });
});

describe('before-session summary', () => {
  const row = (id: string, when: string, a: OcirAnswers): QuestionnaireResponse =>
    ({ id, client_id: 'c1', kind: 'ocir', answers: a, scores: null, submitted_at: when });

  it('has no OCI-R line when the client never did it', () => {
    expect(beforeSessionSummary([], { id: 'c1' }, [])).toBeNull();
  });
  it('summarises the latest completion: total, flag and highest subscale', () => {
    const older = row('a', '2026-10-01T10:00:00Z', all(0));
    const newer = row('b', '2026-11-12T10:00:00Z', only({ 2: 4, 8: 4, 14: 4, 1: 4, 3: 4, 5: 4, 6: 4, 4: 0 }));
    const s = beforeSessionSummary([older, newer], { id: 'c1' }, [])!;
    expect(s.ocir).toEqual({ date: '2026-11-12T10:00:00Z', total: 28, flagged: true, highest: { name: 'Checking', mean: 4 } });
    expect(s.cnip).toBeNull();
  });
  it('ignores someone else\'s answers', () => {
    expect(beforeSessionSummary([{ ...row('x', '2026-11-12T10:00:00Z', all(4)), client_id: 'other' }], { id: 'c1' }, [])).toBeNull();
  });
});
