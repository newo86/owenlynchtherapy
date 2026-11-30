/**
 * Obsessive-Compulsive Inventory – Revised (OCI-R). © Edna B. Foa 2002.
 *
 * Item wording and the 0–4 response labels are copied verbatim from the form.
 * Do not reword them.
 *
 * Scoring (the practice's OCI-R manual): each item is rated 0–4 for how much
 * it distressed or bothered the person in the past month. Mean scores are
 * given for each of six subscales and overall (2 decimal places, out of 4).
 * A total score of 18 or more, or a mean of 2.5 or more on any subscale,
 * "suggests the presence of OCD, but is not diagnostic".
 *
 * The manual names the six subscales but not their items. The grouping below
 * is the published one (Foa et al., 2002, Psychological Assessment 14:485–496):
 * three items each, every third item.
 */

export type OcirResponse = 0 | 1 | 2 | 3 | 4;
export const OCIR_RESPONSES: OcirResponse[] = [0, 1, 2, 3, 4];

export const OCIR_LABELS: Record<OcirResponse, string> = {
  0: 'Not at all',
  1: 'A little',
  2: 'Moderately',
  3: 'A lot',
  4: 'Extremely',
};

export interface OcirItem { n: number; text: string }

export const OCIR_ITEMS: OcirItem[] = [
  { n: 1, text: 'I have saved up so many things that they get in the way.' },
  { n: 2, text: 'I check things more often than necessary.' },
  { n: 3, text: 'I get upset if objects are not arranged properly.' },
  { n: 4, text: 'I feel compelled to count while I am doing things.' },
  { n: 5, text: 'I find it difficult to touch an object when I know it has been touched by strangers or certain people.' },
  { n: 6, text: 'I find it difficult to control my own thoughts.' },
  { n: 7, text: 'I collect things I don’t need.' },
  { n: 8, text: 'I repeatedly check doors, windows, drawers, etc.' },
  { n: 9, text: 'I get upset if others change the way I have arranged things.' },
  { n: 10, text: 'I feel I have to repeat certain numbers.' },
  { n: 11, text: 'I sometimes have to wash or clean myself simply because I feel contaminated.' },
  { n: 12, text: 'I am upset by unpleasant thoughts that come into my mind against my will.' },
  { n: 13, text: 'I avoid throwing things away because I am afraid I might need them later.' },
  { n: 14, text: 'I repeatedly check gas and water taps and light switches after turning them off.' },
  { n: 15, text: 'I need things to be arranged in a particular order.' },
  { n: 16, text: 'I feel that there are good and bad numbers.' },
  { n: 17, text: 'I wash my hands more often and longer than necessary.' },
  { n: 18, text: 'I frequently get nasty thoughts and have difficulty in getting rid of them.' },
];

export type OcirSubscaleId = 'washing' | 'checking' | 'ordering' | 'obsessing' | 'hoarding' | 'neutralising';

export interface OcirSubscale { id: OcirSubscaleId; name: string; items: number[] }

export const OCIR_SUBSCALES: OcirSubscale[] = [
  { id: 'washing', name: 'Washing', items: [5, 11, 17] },
  { id: 'checking', name: 'Checking', items: [2, 8, 14] },
  { id: 'ordering', name: 'Ordering', items: [3, 9, 15] },
  { id: 'obsessing', name: 'Obsessing', items: [6, 12, 18] },
  { id: 'hoarding', name: 'Hoarding', items: [1, 7, 13] },
  { id: 'neutralising', name: 'Mental neutralising', items: [4, 10, 16] },
];

/** From the manual: total ≥ 18, or any subscale mean ≥ 2.5. */
export const OCIR_TOTAL_CUTOFF = 18;
export const OCIR_SUBSCALE_CUTOFF = 2.5;
export const OCIR_MAX_TOTAL = OCIR_ITEMS.length * 4; // 72

export interface OcirAnswers { items: Record<string, OcirResponse> }

export interface OcirScores {
  total: number;                       // 0–72
  mean: number;                        // 0–4, 2 dp
  aboveTotalCutoff: boolean;
  subscales: Array<{ id: OcirSubscaleId; sum: number; mean: number; above: boolean }>;
  flagged: boolean;                    // total or any subscale at/over its cut-off
}

const round2 = (x: number) => Math.round(x * 100) / 100;

export function scoreOcir(a: OcirAnswers): OcirScores {
  const v = (n: number) => a.items[String(n)] ?? 0;
  const total = OCIR_ITEMS.reduce((s, it) => s + v(it.n), 0);
  const subscales = OCIR_SUBSCALES.map(sc => {
    const sum = sc.items.reduce((s, n) => s + v(n), 0);
    const mean = round2(sum / sc.items.length);
    return { id: sc.id, sum, mean, above: mean >= OCIR_SUBSCALE_CUTOFF };
  });
  const aboveTotalCutoff = total >= OCIR_TOTAL_CUTOFF;
  return {
    total,
    mean: round2(total / OCIR_ITEMS.length),
    aboveTotalCutoff,
    subscales,
    flagged: aboveTotalCutoff || subscales.some(s => s.above),
  };
}

/** Strictly parse untrusted answers: all 18 items, integers 0–4, nothing else. */
export function parseOcirAnswers(raw: unknown): OcirAnswers | null {
  if (!raw || typeof raw !== 'object') return null;
  const itemsIn = (raw as { items?: unknown }).items;
  if (!itemsIn || typeof itemsIn !== 'object' || Array.isArray(itemsIn)) return null;
  const rec = itemsIn as Record<string, unknown>;
  if (Object.keys(rec).length !== OCIR_ITEMS.length) return null;
  const items: Record<string, OcirResponse> = {};
  for (const it of OCIR_ITEMS) {
    const x = rec[String(it.n)];
    if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x > 4) return null;
    items[String(it.n)] = x as OcirResponse;
  }
  return { items };
}

const fmt = (x: number) => x.toFixed(2);

/** A short plain-English summary for the therapist (never shown to the client). */
export function summariseOcir(
  name: string,
  s: OcirScores,
  previous?: { scores: OcirScores; label: string },
): string[] {
  const you = name === 'You';
  const out: string[] = [];
  const above = OCIR_SUBSCALES.flatMap((sc, i) =>
    s.subscales[i]?.above ? [`${sc.name.toLowerCase()} (${fmt(s.subscales[i].mean)})`] : []);

  out.push(`Total ${s.total} of ${OCIR_MAX_TOTAL} (mean ${fmt(s.mean)} out of 4), ${s.aboveTotalCutoff ? 'at or above' : 'below'} the screening cut-off of ${OCIR_TOTAL_CUTOFF}.`);
  if (above.length > 0) {
    out.push(`Subscales at or above ${OCIR_SUBSCALE_CUTOFF}: ${above.length === 1 ? above[0] : `${above.slice(0, -1).join(', ')} and ${above[above.length - 1]}`}.`);
  } else {
    out.push(`No subscale reaches ${OCIR_SUBSCALE_CUTOFF}.`);
  }
  if (s.flagged) {
    out.push(`On the manual’s guide this suggests the presence of OCD, but it is not diagnostic: worth exploring with ${you ? 'yourself' : name}.`);
  }
  if (previous) {
    const d = s.total - previous.scores.total;
    out.push(d === 0
      ? `Total unchanged since ${previous.label} (${previous.scores.total}).`
      : `Total ${d < 0 ? 'down' : 'up'} ${Math.abs(d)} since ${previous.label} (was ${previous.scores.total}).`);
  }
  return out;
}
