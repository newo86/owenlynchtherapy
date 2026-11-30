import { describe, it, expect } from 'vitest';
import { CNIP_SCALES, CNIP_ITEMS, scoreCnip, parseCnipAnswers, bandFor, type CnipResponse } from './cnip';
import { VALUES, parseValuesAnswers, areaGaps } from './values';
import { sanitiseInput } from '@/lib/sanitise';

const allItems = (v: CnipResponse) => Object.fromEntries(CNIP_ITEMS.map(i => [i.id, v]));

describe('C–NIP–2', () => {
  it('has 25 items in 7 scales and 11 additional preferences, as on the form', () => {
    expect(CNIP_SCALES).toHaveLength(7);
    expect(CNIP_ITEMS).toHaveLength(25);
    expect(CNIP_SCALES.map(s => s.items.length)).toEqual([3, 5, 3, 3, 4, 4, 3]);
  });

  it('sums each scale, with the right-hand pole negative (guidelines example)', () => {
    const items = allItems(0);
    items.pa1 = 3; items.pa2 = 0; items.pa3 = -2; // 3 + 0 − 2 = 1
    items.ws1 = -2; items.ws2 = -3; items.ws3 = 2; // −3
    const s = scoreCnip({ items, additional: [] });
    expect(s.scales.find(x => x.id === 'pa_pr')!.score).toBe(1);
    expect(s.scales.find(x => x.id === 'ws_pr')!.score).toBe(-3);
    expect(s.scales.find(x => x.id === 'tl_ntl')!.max).toBe(15);
  });

  it('applies the UK cut-offs at their exact boundaries', () => {
    const byId = (id: string) => CNIP_SCALES.find(s => s.id === id)!;
    // Pa–Pr: 9 to 4 strong past, 3 to −3 none, −4 to −9 strong present
    expect(bandFor(byId('pa_pr'), 4)).toBe('strong_left');
    expect(bandFor(byId('pa_pr'), 3)).toBe('none');
    expect(bandFor(byId('pa_pr'), -3)).toBe('none');
    expect(bandFor(byId('pa_pr'), -4)).toBe('strong_right');
    // TL–NTL: 15 to 10, 9 to 0, −1 to −15
    expect(bandFor(byId('tl_ntl'), 10)).toBe('strong_left');
    expect(bandFor(byId('tl_ntl'), 0)).toBe('none');
    expect(bandFor(byId('tl_ntl'), -1)).toBe('strong_right');
    // WS–PR: 9 to 8, 7 to 3, 2 to −9
    expect(bandFor(byId('ws_pr'), 8)).toBe('strong_left');
    expect(bandFor(byId('ws_pr'), 3)).toBe('none');
    expect(bandFor(byId('ws_pr'), 2)).toBe('strong_right');
    // BW–NBW: 9 to 6, 5 to −2, −3 to −9
    expect(bandFor(byId('bw_nbw'), 6)).toBe('strong_left');
    expect(bandFor(byId('bw_nbw'), -2)).toBe('none');
    expect(bandFor(byId('bw_nbw'), -3)).toBe('strong_right');
    // In–Ac: 12 to 6, 5 to −2, −3 to −12
    expect(bandFor(byId('in_ac'), 6)).toBe('strong_left');
    expect(bandFor(byId('in_ac'), -3)).toBe('strong_right');
    // EI–ER: 12 to 10, 9 to 3, 2 to −12
    expect(bandFor(byId('ei_er'), 10)).toBe('strong_left');
    expect(bandFor(byId('ei_er'), 9)).toBe('none');
    expect(bandFor(byId('ei_er'), 2)).toBe('strong_right');
    // TC–NTC: 9 to 6, 5 to 1, 0 to −9
    expect(bandFor(byId('tc_ntc'), 6)).toBe('strong_left');
    expect(bandFor(byId('tc_ntc'), 1)).toBe('none');
    expect(bandFor(byId('tc_ntc'), 0)).toBe('strong_right');
  });

  it('rejects missing, extra, fractional or out-of-range answers', () => {
    expect(parseCnipAnswers({ items: allItems(0), additional: ['dislike'] })).not.toBeNull();
    const missing = allItems(0); delete (missing as Record<string, number>).tc3;
    expect(parseCnipAnswers({ items: missing })).toBeNull();
    expect(parseCnipAnswers({ items: { ...allItems(0), extra: 1 } })).toBeNull();
    expect(parseCnipAnswers({ items: { ...allItems(0), pa1: 4 } })).toBeNull();
    expect(parseCnipAnswers({ items: { ...allItems(0), pa1: 1.5 } })).toBeNull();
    expect(parseCnipAnswers({ items: allItems(0), additional: ['nope'] })).toBeNull();
  });
});

describe('Values worksheet', () => {
  const ratings = Object.fromEntries(VALUES.map(v => [v.id, 'very']));
  const base = {
    ratings,
    ownValues: {},
    top: ['honesty', 'love', 'courage', 'learning', 'fun', 'nature'],
    neglected: ['fun', 'nature'],
    areas: { health: { note: 'Move more', importance: 9, living: 3 }, fun: { note: '', importance: 6, living: 5 } },
    step: { action: 'Walk on Saturday', value: 'Nature', obstacles: '', worth: '' },
  };

  it('accepts a complete worksheet and fills blank life areas', () => {
    const r = parseValuesAnswers(base, sanitiseInput);
    expect(typeof r).toBe('object');
    if (typeof r === 'string') return;
    expect(r.areas.relationships).toEqual({ note: '', importance: null, living: null });
    expect(areaGaps(r.areas)[0]).toEqual({ id: 'health', gap: 6 });
  });

  it('requires exactly six distinct top values, none rated "not so important"', () => {
    expect(parseValuesAnswers({ ...base, top: base.top.slice(0, 5) }, sanitiseInput)).toBeTypeOf('string');
    expect(parseValuesAnswers({ ...base, top: [...base.top.slice(0, 5), 'love'] }, sanitiseInput)).toBeTypeOf('string');
    expect(parseValuesAnswers({ ...base, ratings: { ...ratings, fun: 'not' } }, sanitiseInput)).toBeTypeOf('string');
  });

  it('only allows up to three neglected values, all from the top six', () => {
    expect(parseValuesAnswers({ ...base, neglected: ['fun', 'nature', 'love', 'honesty'] }, sanitiseInput)).toBeTypeOf('string');
    expect(parseValuesAnswers({ ...base, neglected: ['trust'] }, sanitiseInput)).toBeTypeOf('string');
  });

  it('accepts a named own value in the top six, and strips markup from text', () => {
    const r = parseValuesAnswers({
      ...base,
      ownValues: { own1: '<b>Playfulness</b>' },
      ratings: { ...ratings, own1: 'very' },
      top: [...base.top.slice(0, 5), 'own1'],
      neglected: [],
    }, sanitiseInput);
    expect(typeof r).toBe('object');
    if (typeof r !== 'string') expect(r.ownValues.own1).toBe('Playfulness');
  });

  it('rejects unrated values, unknown ids and bad scores', () => {
    const partial = { ...ratings }; delete (partial as Record<string, string>).trust;
    expect(parseValuesAnswers({ ...base, ratings: partial }, sanitiseInput)).toBeTypeOf('string');
    expect(parseValuesAnswers({ ...base, ratings: { ...ratings, own2: 'very' } }, sanitiseInput)).toBeTypeOf('string');
    expect(parseValuesAnswers({ ...base, areas: { health: { importance: 11 } } }, sanitiseInput)).toBeTypeOf('string');
    expect(parseValuesAnswers({ ...base, areas: { bogus: {} } }, sanitiseInput)).toBeTypeOf('string');
  });
});

describe('Values results email', () => {
  it('escapes everything the client typed', async () => {
    const { buildValuesResultsHtml } = await import('@/lib/emailTemplates');
    const html = buildValuesResultsHtml({
      firstName: '<b>Jane</b>',
      top: [{ name: '<img src=x onerror=alert(1)>', desc: null, neglected: true }],
      areas: [{ name: 'Health and body', importance: 8, living: 3 }],
      step: { action: '<script>alert(1)</script>\nthen rest', value: 'Nature', obstacles: '', worth: '' },
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<br>then rest');
    expect(html).toContain('Wanting more room right now');
  });
});

describe('C–NIP–2 written summary', () => {
  const withBands = (bands: Record<string, 'strong_left' | 'strong_right' | 'none'>) =>
    CNIP_SCALES.map(s => ({ id: s.id, score: 0, min: -9, max: 9, band: bands[s.id] ?? 'none' }));

  it('names strong preferences, neutral scales and topics to discuss', async () => {
    const { summariseCnip } = await import('./cnip');
    const out = summariseCnip('Jane', withBands({ tl_ntl: 'strong_left', bw_nbw: 'strong_right' }), ['frequency', 'dislike']);
    expect(out[0]).toBe('Jane would like a therapist who takes the lead and gives sessions structure and doesn’t set work between sessions.');
    expect(out[1]).toMatch(/^No strong preference about focusing on the past or the present, /);
    expect(out[2]).toBe('They would like to talk about how often to meet and something they would dislike or despise happening in therapy.');
  });

  it('says so gently when there are no strong preferences', async () => {
    const { summariseCnip } = await import('./cnip');
    expect(summariseCnip('Jane', withBands({}), [])[0]).toMatch(/^Jane has no strong preferences at the moment/);
  });

  it('reports band changes since the previous completion, with "you" grammar for tests', async () => {
    const { summariseCnip } = await import('./cnip');
    const prev = { scores: withBands({ ei_er: 'strong_left' }), label: '15 Sept 2026' };
    const out = summariseCnip('You', withBands({ tc_ntc: 'strong_left' }), [], prev);
    expect(out.at(-1)).toBe('Since 15 Sept 2026: now a strong preference for therapist to challenge; no longer a strong preference for emotional intensity.');
    expect(summariseCnip('Jane', withBands({}), [], { scores: withBands({}), label: '1 Oct 2026' }).at(-1))
      .toBe('No change in strong preferences since 1 Oct 2026.');
  });
});

describe('Both-questionnaires email', () => {
  it('carries both private links, escapes the name and explains the minus side', async () => {
    const { buildQuestionnaireBundleHtml } = await import('@/lib/emailTemplates');
    const html = buildQuestionnaireBundleHtml({
      firstName: '<b>Jane</b>',
      urls: { values: 'https://example.test/values?token=aaa', cnip: 'https://example.test/preferences?token=bbb' },
      ttlDays: 14,
    });
    expect(html).toContain('href="https://example.test/values?token=aaa"');
    expect(html).toContain('href="https://example.test/preferences?token=bbb"');
    expect(html).not.toContain('<b>Jane</b>');
    expect(html).toContain('&lt;b&gt;Jane&lt;/b&gt;');
    expect(html).toContain('don&rsquo;t mean anything negative');
    expect(html).toContain('stay open for 14 days');
  });
});

describe('OCI-R', () => {
  const all = (v: number) => Object.fromEntries(Array.from({ length: 18 }, (_, i) => [String(i + 1), v]));

  it('has 18 items, each in exactly one of six three-item subscales (Foa et al. 2002)', async () => {
    const { OCIR_ITEMS, OCIR_SUBSCALES } = await import('./ocir');
    expect(OCIR_ITEMS).toHaveLength(18);
    expect(OCIR_SUBSCALES).toHaveLength(6);
    const used = OCIR_SUBSCALES.flatMap(s => s.items).sort((a, b) => a - b);
    expect(used).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    expect(OCIR_SUBSCALES.find(s => s.id === 'checking')!.items).toEqual([2, 8, 14]);
    expect(OCIR_SUBSCALES.find(s => s.id === 'hoarding')!.items).toEqual([1, 7, 13]);
  });

  it('sums the total, gives 2-dp means, and applies the manual’s cut-offs at their boundaries', async () => {
    const { scoreOcir } = await import('./ocir');
    const zero = scoreOcir({ items: all(0) as never });
    expect(zero).toMatchObject({ total: 0, mean: 0, aboveTotalCutoff: false, flagged: false });

    // Total exactly 18 (one per item): at the cut-off, no subscale near 2.5.
    const eighteen = scoreOcir({ items: all(1) as never });
    expect(eighteen.total).toBe(18);
    expect(eighteen.mean).toBe(1);
    expect(eighteen.aboveTotalCutoff).toBe(true);
    expect(eighteen.subscales.every(s => !s.above)).toBe(true);

    // Total 17 but one subscale at a mean of 2.67 (8 across items 2, 8, 14): flagged by the subscale alone.
    const items = all(0) as Record<string, number>;
    items['2'] = 3; items['8'] = 3; items['14'] = 2; // checking = 8 → 2.67
    items['1'] = 3; items['3'] = 3; items['4'] = 3;  // 9 more elsewhere → total 17
    const s = scoreOcir({ items: items as never });
    expect(s.total).toBe(17);
    expect(s.aboveTotalCutoff).toBe(false);
    expect(s.subscales.find(x => x.id === 'checking')).toMatchObject({ sum: 8, mean: 2.67, above: true });
    expect(s.flagged).toBe(true);

    // A subscale mean of exactly 2.5 cannot happen with three 0–4 items (2.33 or 2.67), so 7 stays below.
    items['14'] = 1; // checking = 7 → 2.33
    expect(scoreOcir({ items: items as never }).subscales.find(x => x.id === 'checking')!.above).toBe(false);
    expect(scoreOcir({ items: all(4) as never })).toMatchObject({ total: 72, mean: 4 });
  });

  it('rejects missing, extra, fractional or out-of-range answers', async () => {
    const { parseOcirAnswers } = await import('./ocir');
    expect(parseOcirAnswers({ items: all(2) })).not.toBeNull();
    const missing = all(2); delete (missing as Record<string, number>)['18'];
    expect(parseOcirAnswers({ items: missing })).toBeNull();
    expect(parseOcirAnswers({ items: { ...all(2), '19': 1 } })).toBeNull();
    expect(parseOcirAnswers({ items: { ...all(2), '5': 5 } })).toBeNull();
    expect(parseOcirAnswers({ items: { ...all(2), '5': -1 } })).toBeNull();
    expect(parseOcirAnswers({ items: { ...all(2), '5': 1.5 } })).toBeNull();
    expect(parseOcirAnswers({ items: [] })).toBeNull();
  });

  it('writes a plain summary, with change since the previous completion', async () => {
    const { scoreOcir, summariseOcir } = await import('./ocir');
    const now = scoreOcir({ items: all(1) as never });
    const before = scoreOcir({ items: all(2) as never });
    const out = summariseOcir('Jane', now, { scores: before, label: '1 Oct 2026' });
    expect(out[0]).toBe('Total 18 of 72 (mean 1.00 out of 4), at or above the screening cut-off of 18.');
    expect(out[1]).toBe('No subscale reaches 2.5.');
    expect(out[2]).toMatch(/suggests the presence of OCD, but it is not diagnostic/);
    expect(out.at(-1)).toBe('Total down 18 since 1 Oct 2026 (was 36).');
  });
});

describe('Choosing questionnaires to send', () => {
  it('accepts any combination, keeps the old "both", and returns canonical order', async () => {
    const { parseKinds } = await import('./send');
    expect(parseKinds({ kind: 'both' })).toEqual(['values', 'cnip']);
    expect(parseKinds({ kind: 'ocir' })).toEqual(['ocir']);
    expect(parseKinds({ kinds: ['ocir', 'values'] })).toEqual(['values', 'ocir']);
    expect(parseKinds({ kinds: ['ocir', 'ocir'] })).toEqual(['ocir']);
    expect(parseKinds({ kinds: [] })).toBeNull();
    expect(parseKinds({ kinds: ['values', 'nope'] })).toBeNull();
    expect(parseKinds({ kind: 'nope' })).toBeNull();
    expect(parseKinds({})).toBeNull();
  });
});

describe('Three-questionnaire email', () => {
  it('numbers the sections, adds the OCI-R, and keeps the minus-side note only with the C–NIP–2', async () => {
    const { buildQuestionnaireBundleHtml } = await import('@/lib/emailTemplates');
    const three = buildQuestionnaireBundleHtml({
      firstName: 'Jane',
      urls: { values: 'https://x.test/values?token=a', cnip: 'https://x.test/preferences?token=b', ocir: 'https://x.test/ocir?token=c' },
      ttlDays: 14,
    });
    expect(three).toContain('three short questionnaires');
    expect(three).toContain('3. How things have been');
    expect(three).toContain('href="https://x.test/ocir?token=c"');
    expect(three).toContain('don&rsquo;t mean anything negative');
    const noCnip = buildQuestionnaireBundleHtml({ firstName: 'Jane', urls: { values: 'https://x.test/v', ocir: 'https://x.test/o' }, ttlDays: 14 });
    expect(noCnip).toContain('2. How things have been');
    expect(noCnip).not.toContain('mean anything negative');
    expect(noCnip).not.toMatch(/OCD|obsessive/i);
  });
});
