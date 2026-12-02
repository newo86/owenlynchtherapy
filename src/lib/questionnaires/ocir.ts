/**
 * Obsessive-Compulsive Inventory – Revised (OCI-R), Foa et al. 2002.
 * "Copyright Edna B. Foa 2002". Item wording and the 0 to 4 response scale
 * are verbatim from the published inventory: do not reword, reorder or drop
 * items. The instruction is the published one, adapted for screens ("Choose
 * the number"); the printed PDF uses the published "Circle the number".
 *
 * Scoring (per the manual): total 0–72; six subscales of three items each.
 * Each subscale is reported as a MEAN out of 4 (two decimals), plus the
 * overall mean. A total of 18 or more, or any subscale mean of 2.5 or more,
 * "suggests OCD": a prompt for a proper conversation, never a diagnosis.
 * For Owen only: the instrument is never shown back to the client.
 */

export const OCIR_COPYRIGHT = 'Copyright by Edna B. Foa 2002';

export const OCIR_INSTRUCTION_PRINT =
  'The following statements refer to experiences that many people have in their everyday lives. Circle the number that best describes how much that experience has distressed or bothered you during the past month.';

/** On-screen wording ("Choose" for "Circle"). */
export const OCIR_INSTRUCTION =
  'The following statements refer to experiences that many people have in their everyday lives. Choose the number that best describes how much that experience has distressed or bothered you during the past month.';

export type OcirResponse = 0 | 1 | 2 | 3 | 4;
export const OCIR_RESPONSES: Array<{ value: OcirResponse; label: string }> = [
  { value: 0, label: 'Not at all' },
  { value: 1, label: 'A little' },
  { value: 2, label: 'Moderately' },
  { value: 3, label: 'A lot' },
  { value: 4, label: 'Extremely' },
];

/** The 18 items, in order (item n is OCIR_ITEMS[n - 1]). */
export const OCIR_ITEMS: readonly string[] = [
  'I have saved up so many things that they get in the way.',
  'I check things more often than necessary.',
  'I get upset if objects are not arranged properly.',
  'I feel compelled to count while I am doing things.',
  'I find it difficult to touch an object when I know it has been touched by strangers or certain people.',
  'I find it difficult to control my own thoughts.',
  'I collect things I don’t need.',
  'I repeatedly check doors, windows, drawers, etc.',
  'I get upset if others change the way I have arranged things.',
  'I feel I have to repeat certain numbers.',
  'I sometimes have to wash or clean myself simply because I feel contaminated.',
  'I am upset by unpleasant thoughts that come into my mind against my will.',
  'I avoid throwing things away because I am afraid I might need them later.',
  'I repeatedly check gas and water taps and light switches after turning them off.',
  'I need things to be arranged in a particular order.',
  'I feel that there are good and bad numbers.',
  'I wash my hands more often and longer than necessary.',
  'I frequently get nasty thoughts and have difficulty in getting rid of them.',
];

export type OcirSubscaleId = 'hoarding' | 'checking' | 'ordering' | 'neutralising' | 'washing' | 'obsessing';

export interface OcirSubscale {
  id: OcirSubscaleId;
  name: string;
  /** 1-based item numbers. */
  items: [number, number, number];
}

export const OCIR_SUBSCALES: readonly OcirSubscale[] = [
  { id: 'hoarding', name: 'Hoarding', items: [1, 7, 13] },
  { id: 'checking', name: 'Checking', items: [2, 8, 14] },
  { id: 'ordering', name: 'Ordering', items: [3, 9, 15] },
  { id: 'neutralising', name: 'Neutralising', items: [4, 10, 16] },
  { id: 'washing', name: 'Washing', items: [5, 11, 17] },
  { id: 'obsessing', name: 'Obsessing', items: [6, 12, 18] },
];

export const OCIR_TOTAL_CUTOFF = 18;
export const OCIR_SUBSCALE_CUTOFF = 2.5;

export interface OcirAnswers {
  /** Eighteen answers, 0 to 4, in item order. */
  items: OcirResponse[];
}

export interface OcirSubscaleScore {
  id: OcirSubscaleId;
  /** Sum of the three items, 0–12. */
  sum: number;
  /** Mean out of 4, two decimals. */
  mean: number;
}

export interface OcirScores {
  total: number;
  /** Total divided by 18, two decimals. */
  overallMean: number;
  subscales: OcirSubscaleScore[];
  /** Total >= 18 or any subscale mean >= 2.5: "suggests OCD, not diagnostic". */
  flagged: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function scoreOcir(answers: OcirAnswers): OcirScores {
  const at = (n: number) => answers.items[n - 1] ?? 0;
  const total = OCIR_ITEMS.reduce((s, _, i) => s + at(i + 1), 0);
  const subscales = OCIR_SUBSCALES.map(sc => {
    const sum = sc.items.reduce((s, n) => s + at(n), 0);
    return { id: sc.id, sum, mean: round2(sum / 3) };
  });
  return {
    total,
    overallMean: round2(total / OCIR_ITEMS.length),
    subscales,
    flagged: total >= OCIR_TOTAL_CUTOFF || subscales.some(s => s.mean >= OCIR_SUBSCALE_CUTOFF),
  };
}

/** Strictly parse untrusted answers: exactly 18 integers, each 0 to 4. Null otherwise. */
export function parseOcirAnswers(raw: unknown): OcirAnswers | null {
  if (!raw || typeof raw !== 'object') return null;
  const items = (raw as { items?: unknown }).items;
  if (!Array.isArray(items) || items.length !== OCIR_ITEMS.length) return null;
  for (const v of items) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 4) return null;
  }
  return { items: items as OcirResponse[] };
}

/** Scores from a stored row: the saved scores when they look right, else recomputed from the answers. */
export function ocirScoresOf(row: { answers: unknown; scores: unknown }): OcirScores | null {
  const s = row.scores as Partial<OcirScores> | null;
  if (s && typeof s.total === 'number' && Array.isArray(s.subscales) && s.subscales.length === OCIR_SUBSCALES.length
      && typeof s.overallMean === 'number' && typeof s.flagged === 'boolean') {
    return s as OcirScores;
  }
  const parsed = parseOcirAnswers(row.answers);
  return parsed ? scoreOcir(parsed) : null;
}

export interface OcirChange {
  total: number;
  subscales: Array<{ id: OcirSubscaleId; mean: number }>;
}

/** Now minus previous: total in points, each subscale in mean points (two decimals). */
export function ocirChange(now: OcirScores, prev: OcirScores): OcirChange {
  return {
    total: now.total - prev.total,
    subscales: now.subscales.map((s, i) => ({ id: s.id, mean: round2((s.sum - prev.subscales[i].sum) / 3) })),
  };
}

/** The subscale with the highest mean (the first, if tied). */
export function highestSubscale(scores: OcirScores): { name: string; mean: number } {
  let best = 0;
  scores.subscales.forEach((s, i) => { if (s.mean > scores.subscales[best].mean) best = i; });
  return { name: OCIR_SUBSCALES[best].name, mean: scores.subscales[best].mean };
}
