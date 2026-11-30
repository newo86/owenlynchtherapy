import { describe, expect, it } from 'vitest';
import { CNIP_SCALES, type CnipAnswers, type CnipResponse } from './cnip';
import { beforeSessionSummary, type QuestionnaireResponse } from './beforeSession';
import type { ValuesAnswers } from './values';

const CLIENT = { id: 'c1' }; // "Test Client"
const NEUTRAL: Record<string, CnipResponse> = { pa_pr: 0, tl_ntl: 0, ws_pr: 1, bw_nbw: 0, in_ac: 0, ei_er: 1, tc_ntc: 1 };

function cnipAnswers(over: Record<string, CnipResponse> = {}, additional: string[] = []): CnipAnswers {
  const items: Record<string, CnipResponse> = {};
  for (const s of CNIP_SCALES) for (const it of s.items) items[it.id] = over[s.id] ?? NEUTRAL[s.id];
  return { items, additional };
}
const cnipRow = (id: string, when: string, a: CnipAnswers, client = 'c1'): QuestionnaireResponse =>
  ({ id, client_id: client, kind: 'cnip', answers: a, scores: null, submitted_at: when });

const values: ValuesAnswers = {
  ratings: {}, ownValues: { own1: 'Being outdoors' },
  top: ['acceptance', 'authenticity', 'challenge', 'creativity', 'faith', 'own1'],
  neglected: ['faith'], areas: {},
  step: { action: 'Walk with a friend', value: 'friendship', obstacles: '', worth: '' },
};
const valuesRow = (when: string): QuestionnaireResponse =>
  ({ id: 'v1', client_id: 'c1', kind: 'values', answers: values, scores: null, submitted_at: when });

const S = (id: string, date: string, status = 'attended') => ({ id, session_date: date, status });
const SESSIONS = [
  S('s1', '2026-11-10T16:00:00Z'), S('s2', '2026-11-17T16:00:00Z'), S('s3', '2026-11-24T16:00:00Z'),
  S('s4', '2026-12-01T16:00:00Z', 'scheduled'), S('s5', '2026-12-08T16:00:00Z', 'scheduled'),
];
const NOW = new Date('2026-11-30T10:00:00Z');

describe('beforeSessionSummary', () => {
  it('is null when the client has no answers (or only someone else does)', () => {
    expect(beforeSessionSummary([], CLIENT, SESSIONS)).toBeNull();
    expect(beforeSessionSummary([cnipRow('q', '2026-11-01T10:00:00Z', cnipAnswers(), 'other')], CLIENT, SESSIONS)).toBeNull();
  });

  it('lists strong preferences as chips and none for a flexible client', () => {
    const flat = beforeSessionSummary([cnipRow('q', '2026-11-01T10:00:00Z', cnipAnswers())], CLIENT, SESSIONS)!;
    expect(flat.cnip!.strong).toEqual([]);
    const lead = beforeSessionSummary([cnipRow('q', '2026-11-01T10:00:00Z', cnipAnswers({ tl_ntl: -3 }))], CLIENT, SESSIONS)!;
    expect(lead.cnip!.strong.map(c => c.text)).toEqual(['They lead, sessions unfold']);
    expect(lead.cnip!.strong[0].isNew).toBe(false); // first completion: nothing is "new"
  });

  it('marks gained preferences new and lists the ones no longer strong', () => {
    const rows = [
      cnipRow('a', '2026-10-01T10:00:00Z', cnipAnswers({ pa_pr: -3 })),
      cnipRow('b', '2026-11-01T10:00:00Z', cnipAnswers({ ei_er: -3 })),
    ];
    const s = beforeSessionSummary(rows, CLIENT, SESSIONS)!.cnip!;
    expect(s.strong).toMatchObject([{ text: 'Stay with feelings, don’t go deeper', isNew: true }]);
    expect(s.noLongerStrong).toEqual(['Focus on the present']);
    expect(s.sincePrevious).toBe('2026-10-01T10:00:00Z');
  });

  it('keeps a preference that stayed strong as not new', () => {
    const rows = [
      cnipRow('a', '2026-10-01T10:00:00Z', cnipAnswers({ pa_pr: -3 })),
      cnipRow('b', '2026-11-01T10:00:00Z', cnipAnswers({ pa_pr: -3, tl_ntl: 3 })),
    ];
    const s = beforeSessionSummary(rows, CLIENT, SESSIONS)!.cnip!;
    expect(s.strong.map(c => [c.text, c.isNew])).toEqual([['Focus on the present', false], ['Therapist leads', true]]);
    expect(s.noLongerStrong).toEqual([]);
  });

  it('separates the dislike answer from the "would like to talk about" list', () => {
    const s = beforeSessionSummary([cnipRow('q', '2026-11-01T10:00:00Z', cnipAnswers({}, ['frequency', 'dislike']))], CLIENT, SESSIONS)!.cnip!;
    expect(s.talkAbout).toEqual(['how often to meet']);
    expect(s.dislike).toBe(true);
  });

  it('reads the values worksheet: top six, neglected, small step, own values', () => {
    const v = beforeSessionSummary([valuesRow('2026-11-02T10:00:00Z')], CLIENT, SESSIONS)!;
    expect(v.cnip).toBeNull();
    expect(v.values).toEqual({
      date: '2026-11-02T10:00:00Z',
      top: ['Acceptance', 'Authenticity', 'Challenge', 'Creativity', 'Faith', 'Being outdoors'],
      neglected: ['Faith'],
      step: 'Walk with a friend (towards friendship)',
    });
  });

  it('works out session number, last seen and next booked from the dates', () => {
    const r = beforeSessionSummary([valuesRow('2026-11-02T10:00:00Z')], CLIENT, SESSIONS, { sessionId: 's4', now: NOW })!;
    expect(r.context).toEqual({ sessionNumber: 4, lastSeen: '2026-11-24T16:00:00Z', nextBooked: '2026-12-08T16:00:00Z' });
  });

  it('ignores cancelled, missed and deleted sessions and duplicates', () => {
    const sessions = [
      ...SESSIONS,
      S('x1', '2026-11-26T16:00:00Z', 'cancelled'),
      S('x2', '2026-11-27T16:00:00Z', 'no_show'),
      { ...S('x3', '2026-12-04T16:00:00Z', 'scheduled'), deleted_at: '2026-11-20T00:00:00Z' },
      S('dup', '2026-12-01T16:00:00Z', 'scheduled'),
    ];
    const r = beforeSessionSummary([valuesRow('2026-11-02T10:00:00Z')], CLIENT, sessions, { sessionId: 's4', now: NOW })!;
    expect(r.context).toEqual({ sessionNumber: 4, lastSeen: '2026-11-24T16:00:00Z', nextBooked: '2026-12-08T16:00:00Z' });
  });

  it('copes with a first-ever session and with no sessionId', () => {
    const r = beforeSessionSummary([valuesRow('2026-11-02T10:00:00Z')], CLIENT, [S('s1', '2026-12-01T16:00:00Z', 'scheduled')], { sessionId: 's1', now: NOW })!;
    expect(r.context).toEqual({ sessionNumber: 1, lastSeen: null, nextBooked: null });
    const n = beforeSessionSummary([valuesRow('2026-11-02T10:00:00Z')], CLIENT, SESSIONS, { now: NOW })!;
    expect(n.context).toEqual({ sessionNumber: null, lastSeen: '2026-11-24T16:00:00Z', nextBooked: '2026-12-01T16:00:00Z' });
  });
});
