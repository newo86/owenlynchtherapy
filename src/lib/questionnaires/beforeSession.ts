/**
 * "Before this session": a short, read-only re-presentation of what a client
 * has already told Owen (C–NIP–2 and the values worksheet) plus session dates.
 * It never scores, interprets or adds anything: strong preferences are the
 * ones the existing UK cut-offs already mark, and everything else is copied
 * from the answers.
 */
import {
  CNIP_SCALES, CNIP_ADDITIONAL, ADDITIONAL_PHRASES, SUMMARY_CHIPS, scoreCnip,
  type CnipAnswers, type CnipScaleScore,
} from './cnip';
import { ocirScoresOf, highestSubscale } from './ocir';
import { valueName, type ValuesAnswers } from './values';

export interface QuestionnaireResponse {
  id: string;
  client_id: string;
  kind: 'values' | 'cnip' | 'ocir' | string;
  answers: unknown;
  scores: unknown;
  submitted_at: string;
}

/** The few session fields needed (a SessionRow fits). */
export interface SummarySession {
  id: string;
  session_date: string;
  status: string;
  deleted_at?: string | null;
}

export interface BeforeSessionSummary {
  context: { sessionNumber: number | null; lastSeen: string | null; nextBooked: string | null };
  cnip: null | {
    date: string;
    strong: Array<{ key: string; text: string; isNew: boolean }>;
    /** Strong on the previous completion, not now (same short wording). */
    noLongerStrong: string[];
    /** Date of the previous completion, when there is one. */
    sincePrevious: string | null;
    talkAbout: string[];
    /** They ticked "something I'd dislike or despise happening in therapy". */
    dislike: boolean;
  };
  /** Latest OCI-R: total, the "suggests OCD, not diagnostic" flag and the highest subscale. */
  ocir: null | {
    date: string;
    total: number;
    flagged: boolean;
    highest: { name: string; mean: number };
  };
  values: null | {
    date: string;
    top: string[];
    neglected: string[];
    step: string | null;
  };
}

export function scoresOf(r: QuestionnaireResponse): CnipScaleScore[] | null {
  try {
    const s = r.scores as { scales?: CnipScaleScore[] } | null;
    if (s?.scales && s.scales.length === CNIP_SCALES.length) return s.scales;
    return scoreCnip(r.answers as CnipAnswers).scales;
  } catch { return null; }
}

/** Strong poles, keyed "scale:left" / "scale:right", with their chip text. */
function strongKeys(scales: CnipScaleScore[]): Map<string, string> {
  const m = new Map<string, string>();
  CNIP_SCALES.forEach((sc, i) => {
    const b = scales[i]?.band;
    if (b === 'strong_left') m.set(`${sc.id}:left`, SUMMARY_CHIPS[sc.id].left);
    else if (b === 'strong_right') m.set(`${sc.id}:right`, SUMMARY_CHIPS[sc.id].right);
  });
  return m;
}

/** Strong preferences now (new ones marked) and those no longer strong. */
export function cnipChange(now: CnipScaleScore[], prev: CnipScaleScore[] | null) {
  const nowKeys = strongKeys(now);
  const prevKeys = prev ? strongKeys(prev) : null;
  return {
    strong: [...nowKeys].map(([key, text]) => ({ key, text, isNew: prevKeys ? !prevKeys.has(key) : false })),
    noLongerStrong: prevKeys ? [...prevKeys].filter(([k]) => !nowKeys.has(k)).map(([, t]) => t) : [],
  };
}

const newestFirst = (a: QuestionnaireResponse, b: QuestionnaireResponse) =>
  new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime();

/**
 * @param opts.sessionId the session being opened (for "session 9" and the
 *   last-seen / next-booked dates); without it, "now" is the reference point.
 * @param opts.now defaults to the current time.
 * Returns null when the client has no questionnaire answers at all.
 */
export function beforeSessionSummary(
  responses: QuestionnaireResponse[],
  client: { id: string },
  sessions: SummarySession[],
  opts: { sessionId?: string; now?: Date } = {},
): BeforeSessionSummary | null {
  const mine = responses.filter(r => r.client_id === client.id).sort(newestFirst);
  const cnipRows = mine.filter(r => r.kind === 'cnip');
  const valuesRow = mine.find(r => r.kind === 'values');
  const ocirRow = mine.find(r => r.kind === 'ocir');

  let cnip: BeforeSessionSummary['cnip'] = null;
  const cnipNow = cnipRows[0] ? scoresOf(cnipRows[0]) : null;
  if (cnipRows[0] && cnipNow) {
    const answers = cnipRows[0].answers as CnipAnswers | null;
    const prevRow = cnipRows[1];
    const prevScores = prevRow ? scoresOf(prevRow) : null;
    const change = cnipChange(cnipNow, prevScores);
    const additional = Array.isArray(answers?.additional) ? answers.additional : [];
    cnip = {
      date: cnipRows[0].submitted_at,
      strong: change.strong,
      noLongerStrong: change.noLongerStrong,
      sincePrevious: prevRow && prevScores ? prevRow.submitted_at : null,
      talkAbout: CNIP_ADDITIONAL.filter(a => a.id !== 'dislike' && additional.includes(a.id)).map(a => ADDITIONAL_PHRASES[a.id] ?? a.id),
      dislike: additional.includes('dislike'),
    };
  }

  let values: BeforeSessionSummary['values'] = null;
  if (valuesRow) {
    const a = valuesRow.answers as ValuesAnswers | null;
    if (a && Array.isArray(a.top)) {
      const own = a.ownValues ?? {};
      const action = a.step?.action?.trim() ?? '';
      const towards = a.step?.value?.trim() ?? '';
      values = {
        date: valuesRow.submitted_at,
        top: a.top.slice(0, 6).map(id => valueName(id, own)),
        neglected: (a.neglected ?? []).map(id => valueName(id, own)),
        step: action ? (towards ? `${action} (towards ${towards})` : action) : null,
      };
    }
  }

  let ocir: BeforeSessionSummary['ocir'] = null;
  const ocirScores = ocirRow ? ocirScoresOf(ocirRow) : null;
  if (ocirRow && ocirScores) {
    ocir = { date: ocirRow.submitted_at, total: ocirScores.total, flagged: ocirScores.flagged, highest: highestSubscale(ocirScores) };
  }

  if (!cnip && !values && !ocir) return null;

  // Dates: only sessions that really count (not cancelled, missed or deleted),
  // one per time slot.
  const now = (opts.now ?? new Date()).getTime();
  const seen = new Set<number>();
  const counted = sessions
    .filter(s => !s.deleted_at && s.status !== 'cancelled' && s.status !== 'no_show')
    .map(s => ({ s, t: new Date(s.session_date).getTime() }))
    .filter(x => {
      if (Number.isNaN(x.t) || seen.has(x.t)) return false;
      seen.add(x.t);
      return true;
    })
    .sort((a, b) => a.t - b.t);
  const ref = opts.sessionId ? counted.find(x => x.s.id === opts.sessionId) : undefined;
  const refT = ref ? ref.t : now;
  const before = counted.filter(x => x.t < refT && x.t <= now);
  const after = counted.filter(x => x.t > refT && x.t > now && x.s.status === 'scheduled');

  return {
    context: {
      sessionNumber: ref ? counted.filter(x => x.t <= refT).length : null,
      lastSeen: before.length ? before[before.length - 1].s.session_date : null,
      nextBooked: after.length ? after[0].s.session_date : null,
    },
    cnip,
    ocir,
    values,
  };
}

/** "3.0" for a whole or one-decimal mean, otherwise two decimals ("2.67"). */
export function fmtMean(n: number): string {
  return Math.abs(n * 10 - Math.round(n * 10)) < 1e-9 ? n.toFixed(1) : n.toFixed(2);
}
