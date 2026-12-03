import { describe, it, expect } from 'vitest';
import { FakeGoogleCalendar } from './testing/fakeGoogleCalendar';
import { MemoryFollowStore } from './testing/memoryFollowStore';
import {
  followGoogle, undoFollowedChange, parseRrule, hideFollowedDrift, followedLine, toFollowedItems,
  MAX_CANCEL_PER_RUN, type FollowSession, type FollowSeries,
} from './followGoogle';
import { listCalendarEvents, planLinks } from './calendarSync';
import vercelJson from '../../vercel.json';
import { findCalendarDrift } from './calendarDrift';
import { resolveEventId, patchEvent, deleteEvent } from './googleSessionEvents';
import { localDublinToUtcIso, utcToDublinLocal } from './dateUtils';
import { addDaysLocal, planExtension, planIntervalChange, sameRhythm, type SeriesSession } from './sessionSeries';
import {
  readRepeat, startNewRepeat, endOldRepeat, describeIntervalPlan, withUntil, changeSeriesInterval,
  type IntervalDb, type SeriesSessionRow,
} from './seriesInterval';

// The calendar test bench: a fake Google Calendar (with Google's id formats,
// deleted-occurrence behaviour and paging) plus an in-memory database, driven
// through the real read → decide → apply code. Made-up clients only.

const NOW = new Date('2026-11-28T12:00:00Z');           // Saturday
const DAY = 86_400_000;
const AOIFE = { id: 'c-aoife', full_name: 'Aoife Example' };
const TEST = { id: 'c-test', full_name: 'Test Client' };
const ORLA = { id: 'c-orla', full_name: 'Orla Sample' };
const CLIENTS = [AOIFE, TEST, ORLA];

let sid = 0;
function session(client_id: string, local: string, gcal_event_id: string | null, over: Partial<FollowSession> = {}): FollowSession {
  return {
    id: `s${++sid}`, client_id, session_date: localDublinToUtcIso(local), status: 'scheduled', gcal_event_id,
    session_format: 'in_person', location: 'Test Rooms', fee: 8000, format_confirmed: true, updated_at: '2026-11-01T00:00:00.000Z', ...over,
  };
}

/** Book an ongoing series the way the app does: one repeating Google event
 *  (stored as the series id on every row) plus N session rows. */
function book(cal: FakeGoogleCalendar, client: { id: string; full_name: string }, firstLocal: string, weeks: number, count: number, opts: { series?: boolean } = {}) {
  const gid = cal.addSeries({ summary: `Session — ${client.full_name}`, startLocal: firstLocal, rrule: weeks === 1 ? 'RRULE:FREQ=WEEKLY' : `RRULE:FREQ=WEEKLY;INTERVAL=${weeks}` });
  const sessions = Array.from({ length: count }, (_, k) => session(client.id, addDaysLocal(firstLocal, 7 * weeks * k), gid));
  const series: FollowSeries[] = opts.series === false ? [] : [{
    id: `ser-${client.id}-${gid}`, client_id: client.id, interval_weeks: weeks, gcal_event_id: gid,
    anchor_at: sessions[0].session_date, active: true,
  }];
  return { gid, sessions, series };
}

async function run(cal: FakeGoogleCalendar, store: MemoryFollowStore, now = NOW) {
  const windowEnd = new Date(now.getTime() + 70 * DAY);
  store.nowMs = () => now.getTime();                       // the simulated clock the "trigger" stamps updated_at with
  const alerts: number[] = [];
  const { events, truncated } = await listCalendarEvents(cal.api, new Date(now.getTime() - 7 * DAY).toISOString(), windowEnd.toISOString());
  const outcome = await followGoogle({
    cal: cal.api, events, truncated, now, windowEnd, store,
    alert: async p => { alerts.push(p.wouldCancel); },
  });
  return { outcome, alerts, events, windowEnd };
}

const writes = (cal: FakeGoogleCalendar) => cal.calls.filter(c => ['patch', 'delete', 'insert'].includes(c.op));
const scheduled = (store: MemoryFollowStore) => store.sessions.filter(s => s.status === 'scheduled');

describe('follow Google: one occurrence deleted', () => {
  it('cancels exactly that session, records it, and writes nothing to Google', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 8);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.deleteOccurrence(b.gid, '2026-12-08T16:00');

    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    expect(store.statusOf(b.sessions[1].id)).toBe('cancelled');
    expect(scheduled(store)).toHaveLength(7);
    expect(store.changes).toHaveLength(1);
    expect(store.changes[0]).toMatchObject({ kind: 'cancelled_occurrence', session_id: b.sessions[1].id, client_id: AOIFE.id });
    expect(writes(cal)).toEqual([]);
    expect(store.series[0]).toMatchObject({ interval_weeks: 1, active: true });
  });

  it('a deleted one-off event cancels its session', async () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-04T15:00' });
    const s = session(TEST.id, '2026-12-04T15:00', gid);
    const store = new MemoryFollowStore({ sessions: [s] });
    cal.deleteEvent(gid);
    await run(cal, store);
    expect(store.statusOf(s.id)).toBe('cancelled');
    expect(store.changes.map(c => c.kind)).toEqual(['cancelled_occurrence']);   // C9: not "series ended"
  });

  it('a session stored with an INSTANCE id is followed too', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    const iid = cal.instanceId(b.gid, '2026-12-15T16:00');
    b.sessions[2].gcal_event_id = iid;
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.deleteOccurrence(b.gid, '2026-12-15T16:00');
    await run(cal, store);
    expect(store.statusOf(b.sessions[2].id)).toBe('cancelled');
    expect(scheduled(store)).toHaveLength(3);
  });

  it('a 404 (event unknown to Google) is never read as a deletion', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    cal.purge(b.gid);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('nothing');
    expect(scheduled(store)).toHaveLength(4);
  });
});

describe('follow Google: whole series deleted', () => {
  it('cancels every future session of the series and ends it', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 20);       // 10 inside the window, 10 beyond
    const past = session(AOIFE.id, '2026-11-24T16:00', b.gid, { status: 'attended' });
    const store = new MemoryFollowStore({ sessions: [past, ...b.sessions], series: b.series });
    cal.deleteEvent(b.gid);

    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    expect(scheduled(store)).toHaveLength(0);
    expect(store.statusOf(past.id)).toBe('attended');            // past never touched
    expect(store.series[0].active).toBe(false);
    expect(store.changes).toHaveLength(1);
    expect(store.changes[0].kind).toBe('series_ended');
    expect(followedLine(store.changes[0], 'Aoife E.')).toBe('Cancelled Aoife E.’s 20 sessions from Tue 1 Dec, 16:00. The series was deleted in Google.');
  });

  it('"delete this and following" in Google ends the series from that date', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 12);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.endBefore(b.gid, '2026-12-22T16:00');
    await run(cal, store);
    expect(scheduled(store).map(s => utcToDublinLocal(s.session_date))).toEqual(['2026-12-01T16:00', '2026-12-08T16:00', '2026-12-15T16:00']);
    expect(store.series[0].active).toBe(false);
    expect(store.changes[0]).toMatchObject({ kind: 'series_ended', after: { how: 'ended' } });
  });
});

describe('follow Google: repeat changed', () => {
  it('weekly → every 2 weeks (edited for all events): interval follows, off weeks cancelled', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 8);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');

    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    expect(store.series[0].interval_weeks).toBe(2);
    expect(scheduled(store).map(s => utcToDublinLocal(s.session_date))).toEqual([
      '2026-12-01T16:00', '2026-12-15T16:00', '2026-12-29T16:00', '2027-01-12T16:00',
    ]);
    expect(store.changes[0]).toMatchObject({ kind: 'interval_changed', before: { interval_weeks: 1 }, after: { interval_weeks: 2 } });
    expect(writes(cal)).toEqual([]);
  });

  it('weekly → every 2 weeks from a date ("this and following"): earlier weeks stay', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 8);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    const split = cal.splitSeries(b.gid, '2026-12-15T16:00', 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store);
    expect(store.series[0]).toMatchObject({ interval_weeks: 2, gcal_event_id: split, anchor_at: localDublinToUtcIso('2026-12-15T16:00') });
    expect(scheduled(store).map(s => utcToDublinLocal(s.session_date))).toEqual([
      '2026-12-01T16:00', '2026-12-08T16:00', '2026-12-15T16:00', '2026-12-29T16:00', '2027-01-12T16:00',
    ]);

    // The daily top-up then carries on every 2 weeks from the new anchor.
    const series = store.series[0];
    const rows = store.sessions.filter(s => s.client_id === AOIFE.id) as unknown as SeriesSession[];
    const next = planExtension({ ...series }, rows, new Set(rows.map(r => new Date(r.session_date).getTime())), NOW, true);
    expect(next.slice(0, 2).map(utcToDublinLocal)).toEqual(['2027-01-26T16:00', '2027-02-09T16:00']);
  });

  it('every 2 weeks → weekly: interval follows and the in-between weeks are added', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, TEST, '2026-12-04T15:00', 2, 4);         // Fri 4, 18 Dec, 1, 15 Jan
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY');
    await run(cal, store);
    expect(store.series[0].interval_weeks).toBe(1);
    expect(scheduled(store).map(s => utcToDublinLocal(s.session_date)).sort()).toEqual([
      '2026-12-04T15:00', '2026-12-11T15:00', '2026-12-18T15:00', '2026-12-25T15:00',
      '2027-01-01T15:00', '2027-01-08T15:00', '2027-01-15T15:00',
    ]);
    const added = store.sessions.filter(s => s.id.startsWith('added-'));
    expect(added.every(s => s.gcal_event_id === b.gid && s.session_format === 'in_person' && s.fee === 8000)).toBe(true);
  });

  it('a repeat moved to another weekday ("this and following"): Tuesdays after the split end with it', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);          // Tue 1 Dec .. Tue 5 Jan
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.splitSeries(b.gid, '2026-12-16T16:00', 'RRULE:FREQ=WEEKLY;INTERVAL=2');   // Wednesdays now
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    expect(scheduled(store).map(s => utcToDublinLocal(s.session_date))).toEqual(['2026-12-01T16:00', '2026-12-08T16:00', '2026-12-15T16:00']);
    expect(store.changes.map(c => c.kind)).toEqual(['series_ended']);
    expect(store.series[0].active).toBe(true);                     // the newer part carries on
  });

  it('a monthly or 5-weekly rule is left for the difference card', async () => {
    for (const rule of ['RRULE:FREQ=MONTHLY', 'RRULE:FREQ=WEEKLY;INTERVAL=5', 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH']) {
      const cal = new FakeGoogleCalendar();
      const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
      const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
      cal.setRule(b.gid, rule);
      await run(cal, store);
      expect(scheduled(store)).toHaveLength(6);
      expect(store.series[0].interval_weeks).toBe(1);
    }
  });
});

describe('follow Google: what is never followed', () => {
  it('one occurrence moved in Google is followed (Google leads), with no write to Google', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 11);       // covers the whole window
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-09T17:00');
    const { outcome, events, windowEnd } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-09T17:00');
    expect(scheduled(store)).toHaveLength(11);
    expect(writes(cal)).toEqual([]);
    const drift = findCalendarDrift({
      sessions: store.sessions.map(s => ({ ...s, created_at: '2026-06-01T00:00:00Z' })), events, clients: CLIENTS, now: NOW, timeMax: windowEnd,
    });
    expect(drift).toEqual([]);
  });

  it('a personal event "Walk Orla" is never touched, whatever happens to it', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, ORLA, '2026-12-01T16:00', 1, 4);
    const walk = cal.addOneOff({ summary: 'Walk Orla', startLocal: '2026-12-02T09:00' });
    const unlinked = session(ORLA.id, '2026-12-02T09:00', null);
    const store = new MemoryFollowStore({ sessions: [...b.sessions, unlinked], series: b.series });
    cal.deleteEvent(walk);
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('nothing');
    expect(scheduled(store)).toHaveLength(5);
    expect(cal.calls.some(c => c.eventId === walk)).toBe(false);
  });

  it('all-day events are ignored', async () => {
    const cal = new FakeGoogleCalendar();
    const allDay = cal.addAllDay({ summary: 'Aoife Example session day', date: '2026-12-03' });
    const s = session(AOIFE.id, '2026-12-03T00:00', allDay);
    const store = new MemoryFollowStore({ sessions: [s] });
    cal.deleteEvent(allDay);
    await run(cal, store);
    expect(store.statusOf(s.id)).toBe('scheduled');
  });

  it('a session moved in the app (off the rhythm, not in Google) is not cancelled', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    b.sessions[1].session_date = localDublinToUtcIso('2026-12-10T18:00');   // the write to Google failed
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('nothing');
  });

  it('past sessions are never changed', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-11-17T16:00', 1, 4);         // 17, 24 Nov past; 1, 8 Dec ahead
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.deleteEvent(b.gid);
    await run(cal, store);
    expect(store.statusOf(b.sessions[0].id)).toBe('scheduled');
    expect(store.statusOf(b.sessions[1].id)).toBe('scheduled');
    expect(store.statusOf(b.sessions[2].id)).toBe('cancelled');
  });
});

describe('follow Google: safety rails', () => {
  it('a truncated calendar read → no actions', async () => {
    const cal = new FakeGoogleCalendar({ pageSize: 1 });
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 8);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.deleteOccurrence(b.gid, '2026-12-08T16:00');
    const { outcome } = await run(cal, store);
    expect(outcome).toEqual({ status: 'skipped', reason: 'truncated' });
    expect(scheduled(store)).toHaveLength(8);
  });

  it('Google down → no actions', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 8);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.deleteOccurrence(b.gid, '2026-12-08T16:00');
    const { events } = await listCalendarEvents(cal.api, NOW.toISOString(), new Date(NOW.getTime() + 70 * DAY).toISOString());
    cal.opts.down = true;
    const outcome = await followGoogle({
      cal: cal.api, events, truncated: false, now: NOW, windowEnd: new Date(NOW.getTime() + 70 * DAY), store, alert: async () => {},
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'google' });
    expect(scheduled(store)).toHaveLength(8);
  });

  it('before the migration is applied → no actions', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    store.tableExists = false;
    cal.deleteEvent(b.gid);
    expect((await run(cal, store)).outcome).toEqual({ status: 'skipped', reason: 'not_ready' });
    expect(scheduled(store)).toHaveLength(4);
  });

  it(`more than ${MAX_CANCEL_PER_RUN} cancellations → none applied, one alert, still listed as differences`, async () => {
    const cal = new FakeGoogleCalendar();
    const a = book(cal, AOIFE, '2026-12-01T16:00', 1, 8);
    const t = book(cal, TEST, '2026-12-04T15:00', 1, 8);
    const store = new MemoryFollowStore({ sessions: [...a.sessions, ...t.sessions], series: [...a.series, ...t.series] });
    cal.deleteEvent(a.gid);
    cal.deleteEvent(t.gid);
    const { outcome, alerts, events, windowEnd } = await run(cal, store);
    expect(outcome).toMatchObject({ status: 'held', wouldCancel: 16 });
    expect(alerts).toEqual([16]);
    expect(scheduled(store)).toHaveLength(16);
    expect(store.changes).toEqual([]);
    const drift = findCalendarDrift({ sessions: store.sessions.map(s => ({ ...s, created_at: '2026-06-01T00:00:00Z' })), events, clients: CLIENTS, now: NOW, timeMax: windowEnd });
    expect(drift.filter(d => d.kind === 'not_in_google')).toHaveLength(16);
  });

  it('re-running changes nothing further', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 8);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.deleteOccurrence(b.gid, '2026-12-08T16:00');
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store);
    const snapshot = JSON.stringify([store.sessions, store.series, store.changes]);
    const again = await run(cal, store);
    expect(again.outcome.status).toBe('nothing');
    expect(JSON.stringify([store.sessions, store.series, store.changes])).toBe(snapshot);
  });

  it('a change that cannot be recorded is put back', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    store.failRecord = true;
    cal.deleteOccurrence(b.gid, '2026-12-08T16:00');
    await run(cal, store);
    expect(scheduled(store)).toHaveLength(4);
  });
});

describe('follow Google: undo', () => {
  it('restores a cancelled occurrence, and the next run does not cancel it again', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.deleteOccurrence(b.gid, '2026-12-08T16:00');
    await run(cal, store);
    const res = await undoFollowedChange(store, store.changes[0].id, new Date(NOW.getTime() + DAY), () => 'Aoife E.');
    expect(res.ok).toBe(true);
    expect(res.message).toBe('Aoife E.’s Tue 8 Dec session is back in the app. Google Calendar still shows it as deleted: add it back there, or it will show under “Google Calendar doesn’t match the app”.');
    expect(res.message).not.toContain('—');
    expect(store.statusOf(b.sessions[1].id)).toBe('scheduled');
    await run(cal, store, new Date(NOW.getTime() + DAY));
    expect(store.statusOf(b.sessions[1].id)).toBe('scheduled');
    expect(writes(cal)).toEqual([]);
    // Twice is refused.
    expect((await undoFollowedChange(store, store.changes[0].id, new Date(NOW.getTime() + DAY))).ok).toBe(false);
  });

  it('restores an interval change: interval, anchor and the cancelled sessions', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store);
    expect(scheduled(store)).toHaveLength(3);
    await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(scheduled(store)).toHaveLength(6);
    expect(store.series[0]).toMatchObject({ interval_weeks: 1, gcal_event_id: b.gid, anchor_at: b.series[0].anchor_at });
    await run(cal, store);                                       // not re-applied
    expect(store.series[0].interval_weeks).toBe(1);
  });

  it('restores an ended series', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.deleteEvent(b.gid);
    await run(cal, store);
    await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(scheduled(store)).toHaveLength(4);
    expect(store.series[0].active).toBe(true);
  });

  it('refuses after 7 days', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.deleteOccurrence(b.gid, '2026-12-08T16:00');
    await run(cal, store);
    expect((await undoFollowedChange(store, store.changes[0].id, new Date(NOW.getTime() + 8 * DAY))).ok).toBe(false);
  });
});

describe('clock changes (last Sunday of October and March), weekly Tue 4pm', () => {
  it('October: no false deletions across the change, and one real one is caught', async () => {
    const now = new Date('2026-10-10T12:00:00Z');
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-10-13T16:00', 1, 6);         // 13 Oct … 17 Nov; clocks go back 25 Oct
    expect(b.sessions[1].session_date).toBe('2026-10-20T15:00:00.000Z');
    expect(b.sessions[2].session_date).toBe('2026-10-27T16:00:00.000Z');
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    expect((await run(cal, store, now)).outcome.status).toBe('nothing');
    cal.deleteOccurrence(b.gid, '2026-10-27T16:00');
    await run(cal, store, now);
    expect(store.sessions.filter(s => s.status === 'cancelled').map(s => s.id)).toEqual([b.sessions[2].id]);
  });

  it('March: no false deletions across the change, and an interval change keeps 4pm', async () => {
    const now = new Date('2027-03-10T12:00:00Z');
    const cal = new FakeGoogleCalendar();
    const b = book(cal, TEST, '2027-03-16T16:00', 1, 6);          // clocks go forward 28 Mar
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    expect((await run(cal, store, now)).outcome.status).toBe('nothing');
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store, now);
    expect(store.sessions.filter(s => s.status === 'scheduled').map(s => utcToDublinLocal(s.session_date))).toEqual([
      '2027-03-16T16:00', '2027-03-30T16:00', '2027-04-13T16:00',
    ]);
  });
});

describe('app → Google writes only that occurrence', () => {
  it('move, edit and cancel each touch one instance and leave the rest of the series alone', async () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-01T16:00', rrule: 'RRULE:FREQ=WEEKLY' });
    const before = cal.occurrences(gid, '2026-12-01T00:00', '2027-01-01T00:00');

    const moveId = await resolveEventId(cal.api, gid, '2026-12-08T16:00');
    expect(moveId).toBe(cal.instanceId(gid, '2026-12-08T16:00'));
    await patchEvent(cal.api, moveId!, { startLocal: '2026-12-08T18:00', minutes: 50 });
    const editId = await resolveEventId(cal.api, gid, '2026-12-15T16:00');
    await patchEvent(cal.api, editId!, { location: 'Online' });
    const cancelId = await resolveEventId(cal.api, gid, '2026-12-22T16:00');
    await deleteEvent(cal.api, cancelId!);

    const after = cal.occurrences(gid, '2026-12-01T00:00', '2027-01-01T00:00');
    expect(after).toEqual(before.filter(o => o !== '2026-12-22T16:00').map(o => (o === '2026-12-08T16:00' ? '2026-12-08T18:00' : o)));
    expect(writes(cal).map(c => c.eventId)).toEqual([moveId, editId, cancelId]);
    expect(writes(cal).every(c => c.eventId !== gid)).toBe(true);
    expect(cal.rawEvent(gid)!.status).toBe('confirmed');
  });
});

describe('change how often in the app (Google side)', () => {
  it('weekly → every 2 weeks: plan, split the repeat in Google, past untouched', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-11-17T16:00', 1, 10);        // 17, 24 Nov past; 1 Dec … 19 Jan ahead
    const upcoming = b.sessions.filter(s => new Date(s.session_date) > NOW);
    const plan = planIntervalChange(b.series[0], upcoming, b.sessions, 2, NOW);
    if ('error' in plan) throw new Error(plan.error);
    expect(utcToDublinLocal(plan.effectiveFrom)).toBe('2026-12-01T16:00');
    expect(plan.cancel.map(s => utcToDublinLocal(s.session_date))).toEqual(['2026-12-08T16:00', '2026-12-22T16:00', '2027-01-05T16:00', '2027-01-19T16:00']);
    expect(describeIntervalPlan(plan, 2)).toBe(
      'From Tue 1 Dec, every 2 weeks. Cancels 4 sessions: Tue 8 Dec, Tue 22 Dec, Tue 5 Jan and Tue 19 Jan. Google Calendar will be updated. Your client won’t be emailed, so let them know yourself.',
    );

    const repeat = await readRepeat(cal.api, b.gid);
    if ('error' in repeat) throw new Error(repeat.error);
    const { id, inPlace } = await startNewRepeat(cal.api, repeat, '2026-12-01T16:00', 2);
    expect(inPlace).toBe(false);
    await endOldRepeat(cal.api, repeat, '2026-12-01T16:00');
    expect(cal.occurrences(b.gid, '2026-11-01T00:00', '2027-02-01T00:00')).toEqual(['2026-11-17T16:00', '2026-11-24T16:00']);
    expect(cal.occurrences(id, '2026-11-01T00:00', '2027-02-01T00:00')).toEqual([
      '2026-12-01T16:00', '2026-12-15T16:00', '2026-12-29T16:00', '2027-01-12T16:00', '2027-01-26T16:00',
    ]);
  });

  it('every 2 weeks → weekly adds the in-between weeks, skipping a week the client already has', () => {
    const series = { interval_weeks: 2, anchor_at: localDublinToUtcIso('2026-12-04T15:00') };
    const rows = [0, 2, 4, 6].map(k => session(TEST.id, addDaysLocal('2026-12-04T15:00', 7 * k), 'g'));
    const holiday = session(TEST.id, '2026-12-24T15:00', null, { status: 'cancelled' });   // covers the 25th
    const plan = planIntervalChange(series, rows, [...rows, holiday], 1, NOW);
    if ('error' in plan) throw new Error(plan.error);
    expect(plan.cancel).toEqual([]);
    expect(plan.add.map(utcToDublinLocal)).toEqual(['2026-12-11T15:00', '2027-01-08T15:00']);
  });

  it('refuses a repeat that already has an end', async () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addSeries({ summary: 'Session — Test Client', startLocal: '2026-12-01T16:00', rrule: 'RRULE:FREQ=WEEKLY;COUNT=6' });
    expect(await readRepeat(cal.api, gid)).toHaveProperty('error');
  });

  it('UNTIL is written in UTC just before the change', () => {
    expect(withUntil(['RRULE:FREQ=WEEKLY', 'EXDATE:20261208T160000Z'], Date.UTC(2026, 11, 15, 15, 59)))
      .toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20261215T155900Z', 'EXDATE:20261208T160000Z']);
  });
});

describe('pieces', () => {
  it('parseRrule reads interval, count, until and byday', () => {
    expect(parseRrule(['RRULE:FREQ=WEEKLY;INTERVAL=2'])).toMatchObject({ freq: 'WEEKLY', interval: 2 });
    expect(parseRrule(['RRULE:FREQ=WEEKLY;UNTIL=20261215T155900Z'])?.untilMs).toBe(Date.UTC(2026, 11, 15, 15, 59));
    expect(parseRrule(['RRULE:FREQ=WEEKLY;COUNT=6'])?.count).toBe(6);
    expect(parseRrule(['RRULE:FREQ=MONTHLY;BYMONTHDAY=3'])?.extra).toBe(true);
    expect(parseRrule(['RRULE:FREQ=WEEKLY', 'RRULE:FREQ=DAILY'])).toBeNull();
    expect(parseRrule(null)).toBeNull();
  });

  it('C7: hides only what a followed change covers; never "cancelled, still in Google"; not undone ones', () => {
    const items = [
      { key: 'a', kind: 'not_in_google' as const, clientId: 'c', clientName: 'x', sessionId: 's1' },
      { key: 'b', kind: 'only_in_google' as const, clientId: 'c', clientName: 'x', eventId: 'base1_20261211T150000Z', googleStart: '2026-12-11T15:00:00.000Z' },
      { key: 'b2', kind: 'only_in_google' as const, clientId: 'c', clientName: 'x', eventId: 'base1_20261218T150000Z', googleStart: '2026-12-18T15:00:00.000Z' },
      { key: 'c', kind: 'not_in_google' as const, clientId: 'c', clientName: 'x', sessionId: 's9' },
      { key: 'd', kind: 'cancelled_still_in_google' as const, clientId: 'c', clientName: 'x', sessionId: 's1' },
    ];
    const changes = [
      { kind: 'cancelled_occurrence' as const, session_id: 's1', before: {}, after: {}, undone_at: null },
      { kind: 'interval_changed' as const, session_id: null, before: { base: 'base1' }, after: { added: [{ id: 'n1', session_date: '2026-12-11T15:00:00.000Z' }] }, undone_at: null },
      { kind: 'cancelled_occurrence' as const, session_id: 's9', before: {}, after: {}, undone_at: '2026-11-28T00:00:00Z' },
    ];
    expect(hideFollowedDrift(items, changes).map(i => i.key)).toEqual(['b2', 'c', 'd']);
  });

  it('lists the last 7 days with first name + initial and no amounts', () => {
    const rows = [
      { id: '1', kind: 'cancelled_occurrence' as const, client_id: AOIFE.id, session_id: 's', series_id: null, before: { session_date: '2026-12-01T16:00:00.000Z' }, after: {}, applied_at: '2026-11-28T10:00:00Z', undone_at: null },
      { id: '2', kind: 'interval_changed' as const, client_id: TEST.id, session_id: null, series_id: 'x', before: { interval_weeks: 1, cancelled: [{ id: 'a', session_date: 'x' }] }, after: { interval_weeks: 2, added: [] }, applied_at: '2026-11-27T10:00:00Z', undone_at: null },
      { id: '3', kind: 'cancelled_occurrence' as const, client_id: AOIFE.id, session_id: 's', series_id: null, before: {}, after: {}, applied_at: '2026-11-10T10:00:00Z', undone_at: null },
    ];
    const items = toFollowedItems(rows, id => (id === AOIFE.id ? 'Aoife E.' : 'Test C.'), NOW);
    expect(items.map(i => i.line)).toEqual([
      'Cancelled Aoife E.’s Tue 1 Dec, 16:00 session. Deleted in Google.',
      'Test C. now every 2 weeks (was weekly). Changed in Google; cancelled 1 session that no longer fit.',
    ]);
    expect(items.every(i => !i.line.includes('€') && !i.line.includes('—'))).toBe(true);
  });
});

// ── Review fixes (28 Nov 2026): one test per behaviour ─────────────────────

describe('fake calendar fidelity', () => {
  it('split parts have their own instance ids `<base>_R<split>_<stamp>Z`', async () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-01T16:00', rrule: 'RRULE:FREQ=WEEKLY' });
    const split = cal.splitSeries(gid, '2026-12-15T16:00', 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    expect(split).toMatch(new RegExp(`^${gid}_R\\d{8}T\\d{6}$`));
    expect(cal.instanceId(gid, '2026-12-29T16:00')).toBe(`${split}_20261229T160000Z`);
    expect(cal.instanceId(gid, '2026-12-08T16:00')).toBe(`${gid}_20261208T160000Z`);
    const { events } = await listCalendarEvents(cal.api, '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z');
    expect(events.map(e => e.id)).toContain(`${split}_20261215T160000Z`);
  });

  it('a deleted occurrence comes back with only id, status, recurringEventId and originalStartTime', async () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-01T16:00', rrule: 'RRULE:FREQ=WEEKLY' });
    cal.deleteOccurrence(gid, '2026-12-08T16:00');
    const { data } = await cal.api.events.instances({ calendarId: 'primary', eventId: gid, timeMin: '2026-12-01T00:00:00Z', timeMax: '2026-12-20T00:00:00Z', showDeleted: true });
    const gone = data.items!.find(i => i.status === 'cancelled')!;
    expect(Object.keys(gone).sort()).toEqual(['id', 'originalStartTime', 'recurringEventId', 'status']);
  });

  it('an "all events" rule change drops moved and deleted occurrences', () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addSeries({ summary: 'S', startLocal: '2026-12-01T16:00', rrule: 'RRULE:FREQ=WEEKLY' });
    cal.moveOccurrence(gid, '2026-12-08T16:00', '2026-12-09T10:00');
    cal.deleteOccurrence(gid, '2026-12-15T16:00');
    cal.setRule(gid, 'RRULE:FREQ=WEEKLY');
    expect(cal.occurrences(gid, '2026-12-01T00:00', '2026-12-20T00:00')).toEqual(['2026-12-01T16:00', '2026-12-08T16:00', '2026-12-15T16:00']);
  });

  it('an EXDATE date does not exist at all (not listed, get is a 404)', async () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addSeries({ summary: 'S', startLocal: '2026-12-01T16:00', rrule: 'RRULE:FREQ=WEEKLY' });
    cal.excludeDate(gid, '2026-12-08T16:00');
    const { data } = await cal.api.events.instances({ calendarId: 'primary', eventId: gid, timeMin: '2026-12-01T00:00:00Z', timeMax: '2026-12-20T00:00:00Z', showDeleted: true });
    expect(data.items!.map(i => i.id)).toEqual([`${gid}_20261201T160000Z`, `${gid}_20261215T160000Z`]);
    await expect(cal.api.events.get({ calendarId: 'primary', eventId: `${gid}_20261208T160000Z` })).rejects.toMatchObject({ code: 404 });
  });
});

describe('C2: moves are never read as deletions', () => {
  it('an occurrence moved weeks later (inside the wider read) is not cancelled', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);          // last one 22 Dec
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.moveOccurrence(b.gid, '2026-12-22T16:00', '2027-01-12T16:00');
    expect((await run(cal, store)).outcome.status).toBe('applied');
    expect(scheduled(store)).toHaveLength(4);
    expect(utcToDublinLocal(store.session(b.sessions[3].id)!.session_date)).toBe('2027-01-12T16:00');
  });

  it('an occurrence moved beyond the read is looked up by id: live = moved, not cancelled', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.moveOccurrence(b.gid, '2026-12-22T16:00', '2027-03-02T16:00');
    expect((await run(cal, store)).outcome.status).toBe('nothing');
    expect(scheduled(store)).toHaveLength(4);
    expect(cal.calls.some(c => c.op === 'get' && c.eventId === `${b.gid}_20261222T160000Z`)).toBe(true);
  });

  it('a date simply missing (no EXDATE, no deleted record, get 404) is unknown, so not followed', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.vanishOccurrence(b.gid, '2026-12-08T16:00');
    expect((await run(cal, store)).outcome.status).toBe('nothing');
    expect(scheduled(store)).toHaveLength(4);
  });
});

describe('C3 + C8: following a "this and following" split', () => {
  it('ties later sessions to the new part, and deleting that part later ends the series', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 8);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    const split = cal.splitSeries(b.gid, '2026-12-15T16:00', 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store);
    const after = scheduled(store).filter(s => new Date(s.session_date) >= new Date(localDublinToUtcIso('2026-12-15T16:00')));
    expect(after.length).toBeGreaterThan(0);
    expect(after.every(s => s.gcal_event_id === split)).toBe(true);                 // C8

    // An app cancel now finds the occurrence through the new part (C8).
    const iid = await resolveEventId(cal.api, split, '2026-12-29T16:00');
    expect(iid).toBe(`${split}_20261229T160000Z`);

    cal.deleteEvent(split);                                                          // C3
    await run(cal, store);
    expect(scheduled(store).map(s => utcToDublinLocal(s.session_date))).toEqual(['2026-12-01T16:00', '2026-12-08T16:00']);
    expect(store.series[0].active).toBe(false);
    expect(store.changes.map(c => c.kind)).toEqual(['interval_changed', 'series_ended']);
  });

  it('undoing the followed split puts the sessions back on the old event', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.splitSeries(b.gid, '2026-12-15T16:00', 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store);
    await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(store.sessions.every(s => s.gcal_event_id === b.gid)).toBe(true);
    expect(scheduled(store)).toHaveLength(6);
  });
});

describe('C4: an undo or a skip never switches following off for the series', () => {
  it('after undoing weekly → 2 weeks, a DIFFERENT later change in Google is followed', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 9);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store);
    await undoFollowedChange(store, store.changes[0].id, NOW);
    await run(cal, store);
    expect(store.series[0].interval_weeks).toBe(1);                                  // same state: not again
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=3');
    await run(cal, store);
    expect(store.series[0].interval_weeks).toBe(3);
  });

  it('when the repeat change can not be followed, an explicit deletion still is', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.splitSeries(b.gid, '2026-12-16T16:00', 'RRULE:FREQ=WEEKLY;INTERVAL=5');     // a 5-weekly rule: the app can't read it
    cal.deleteOccurrence(b.gid, '2026-12-08T16:00');
    await run(cal, store);
    expect(store.sessions.filter(s => s.status === 'cancelled').map(s => s.id)).toEqual([b.sessions[1].id]);
    expect(store.series[0].interval_weeks).toBe(1);
  });

  it('after undoing an ending, a later single deletion is still followed', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 8);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.endBefore(b.gid, '2026-12-22T16:00');
    await run(cal, store);
    await undoFollowedChange(store, store.changes[0].id, NOW);
    await run(cal, store);
    expect(scheduled(store)).toHaveLength(8);                                         // the ending isn't re-applied
    cal.deleteOccurrence(b.gid, '2026-12-08T16:00');
    await run(cal, store);
    expect(store.statusOf(b.sessions[1].id)).toBe('cancelled');
  });
});

describe('C5: a series being changed in the app is left alone', () => {
  it('the follow step skips a locked series', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    b.series[0].change_lock_until = new Date(NOW.getTime() + 60_000).toISOString();
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    expect((await run(cal, store)).outcome.status).toBe('nothing');
    expect(store.series[0].interval_weeks).toBe(1);
  });

  it('the daily top-up skips a locked series and re-checks the rhythm before adding', () => {
    const series = { id: 'x', client_id: 'c', interval_weeks: 1, gcal_event_id: 'g', anchor_at: '2026-12-01T16:00:00.000Z', active: true };
    const rows = [{ client_id: 'c', session_date: '2026-12-01T16:00:00.000Z', status: 'scheduled', gcal_event_id: 'g', session_format: 'in_person', location: null, fee: 8000 }];
    expect(planExtension({ ...series, change_lock_until: new Date(NOW.getTime() + 60_000).toISOString() }, rows, new Set(), NOW, true)).toEqual([]);
    expect(sameRhythm(series, { ...series }, NOW)).toBe(true);
    expect(sameRhythm(series, { ...series, interval_weeks: 2 }, NOW)).toBe(false);
    expect(sameRhythm(series, { ...series, anchor_at: '2026-12-15T16:00:00.000Z' }, NOW)).toBe(false);
    expect(sameRhythm(series, { ...series, change_lock_until: new Date(NOW.getTime() + 60_000).toISOString() }, NOW)).toBe(false);
  });

  it('C11: the daily top-up cron (kept while Google leads) is not on the 5-minute sync grid', () => {
    const crons = (vercelJson as { crons: { path: string; schedule: string }[] }).crons;
    const minute = Number(crons.find(c => c.path === '/api/admin/sessions/extend')!.schedule.split(' ')[0]);
    expect(minute % 5).not.toBe(0);
  });
});

// A tiny in-memory IntervalDb with the same claim rules as the Supabase one.
function intervalDb(
  series: { id: string; interval_weeks: number; gcal_event_id: string; anchor_at: string; active: boolean; change_lock_until?: string | null; change_lock_token?: string | null },
  sessions: FollowSession[],
  opts: { failRun?: boolean; loseAnswer?: boolean; unreadable?: boolean; commitOnRelease?: boolean; changedByOther?: boolean } = {},
) {
  let seq = 0;
  // commitOnRelease: the RPC call errors on the client while the transaction is
  // still running; it commits while release() waits on the row lock.
  let pending: (() => void) | null = null;
  // Same checks as apply_series_interval_change() and the route's claim.
  const db: IntervalDb & { runs: number } = {
    runs: 0,
    async claim(id, expect, until) {
      const locked = series.change_lock_until && new Date(series.change_lock_until).getTime() > NOW.getTime();
      if (id !== series.id || !series.active || locked || series.interval_weeks !== expect.interval_weeks || series.gcal_event_id !== expect.gcal_event_id) return { status: 'conflict' };
      const token = `tok-${++seq}`;
      Object.assign(series, { change_lock_until: until.toISOString(), change_lock_token: token });
      return { status: 'ok', token };
    },
    async release(_id, token) {
      if (pending) { pending(); pending = null; }
      if (opts.changedByOther) Object.assign(series, { interval_weeks: 3, gcal_event_id: 'someone-elses-repeat' });
      if (series.change_lock_token === token) Object.assign(series, { change_lock_until: null, change_lock_token: null });
    },
    async runChange(p) {
      db.runs++;
      if (opts.failRun) return { ok: false };
      if (series.change_lock_token !== p.token) return { ok: false };
      if (series.interval_weeks !== p.expect.interval_weeks || series.gcal_event_id !== p.expect.gcal_event_id) return { ok: false };
      if (opts.commitOnRelease) {
        pending = () => Object.assign(series, { interval_weeks: p.interval, anchor_at: p.anchor, gcal_event_id: p.newGcal, change_lock_until: null, change_lock_token: null });
        return { ok: false };
      }
      for (const s of sessions) {
        if (p.cancel.includes(s.id) && s.status === 'scheduled') s.status = 'cancelled';
        if (p.relink.includes(s.id)) s.gcal_event_id = p.newGcal;
      }
      Object.assign(series, { interval_weeks: p.interval, anchor_at: p.anchor, gcal_event_id: p.newGcal, change_lock_until: null, change_lock_token: null });
      if (opts.loseAnswer) throw Object.assign(new Error('fetch failed'), { committed: true });
      return { ok: true, added: p.adds.length };
    },
    async readSeries() {
      if (opts.unreadable) return null;
      return { interval_weeks: series.interval_weeks, gcal_event_id: series.gcal_event_id, anchor_at: series.anchor_at };
    },
    async setSessionEvent(id, gcal) { const s = sessions.find(x => x.id === id); if (s) s.gcal_event_id = gcal; },
  };
  // The route turns a thrown RPC call into { ok: false }; do the same here.
  const run = db.runChange.bind(db);
  db.runChange = async p => { try { return await run(p); } catch { return { ok: false }; } };
  return db;
}

async function changeSetup(opts: { failRun?: boolean; loseAnswer?: boolean; unreadable?: boolean; commitOnRelease?: boolean; changedByOther?: boolean; first?: string } = {}) {
  const cal = new FakeGoogleCalendar();
  const b = book(cal, AOIFE, opts.first ?? '2026-11-17T16:00', 1, 10);
  const row = { ...b.series[0], gcal_event_id: b.gid, change_lock_until: null as string | null, change_lock_token: null as string | null };
  const upcoming = b.sessions.filter(s => new Date(s.session_date) > NOW) as SeriesSessionRow[];
  const plan = planIntervalChange(row, upcoming, b.sessions, 2, NOW);
  if ('error' in plan) throw new Error(plan.error);
  const db = intervalDb(row, b.sessions, opts);
  const go = () => changeSeriesInterval(cal.api, db, {
    series: { id: row.id, interval_weeks: 1, gcal_event_id: b.gid }, plan, weeks: 2,
    clientName: AOIFE.full_name, upcoming, now: NOW, addressFor: () => null,
  });
  return { cal, b, row, db, go };
}

describe('C1 + C5: "How often" change, in order and once', () => {
  it('success: new repeat, app changed in one step, then the old repeat ended', async () => {
    const { cal, b, row, go } = await changeSetup();
    const res = await go();
    expect(res.ok).toBe(true);
    expect(row).toMatchObject({ interval_weeks: 2, change_lock_until: null, change_lock_token: null });
    expect(row.gcal_event_id).not.toBe(b.gid);
    expect(cal.rawEvent(b.gid)!.recurrence![0]).toContain('UNTIL=');
  });

  it('a database failure ends nothing in Google and deletes the new repeat', async () => {
    const { cal, b, row, go } = await changeSetup({ failRun: true });
    const res = await go();
    expect(res).toMatchObject({ ok: false, status: 500 });
    expect(cal.rawEvent(b.gid)!.recurrence).toEqual(['RRULE:FREQ=WEEKLY']);         // B1 untouched
    const inserted = cal.calls.find(c => c.op === 'insert')!;
    expect(inserted).toBeTruthy();
    expect(cal.calls.filter(c => c.op === 'delete')).toHaveLength(1);               // B2 deleted
    expect(row).toMatchObject({ interval_weeks: 1, gcal_event_id: b.gid, change_lock_until: null });
    expect(b.sessions.every(s => s.status === 'scheduled' && s.gcal_event_id === b.gid)).toBe(true);   // app untouched
  });

  it('an in-place change (from the first date) is put back if the database step fails', async () => {
    const { cal, b, go } = await changeSetup({ failRun: true, first: '2026-12-01T16:00' });
    const res = await go();
    expect(res.ok).toBe(false);
    expect(cal.rawEvent(b.gid)!.recurrence).toEqual(['RRULE:FREQ=WEEKLY']);
    expect(cal.calls.some(c => c.op === 'insert')).toBe(false);
  });

  it('a refused claim touches nothing in Google', async () => {
    const { cal, row, go } = await changeSetup();
    row.change_lock_until = new Date(NOW.getTime() + 60_000).toISOString();
    const res = await go();
    expect(res).toMatchObject({ ok: false, status: 409, message: 'This changed meanwhile, so nothing was done. Close the record and open it again.' });
    expect(writes(cal)).toEqual([]);
  });

  it('a double submit changes it once', async () => {
    const { cal, db, go } = await changeSetup();
    const [a, b2] = await Promise.all([go(), go()]);
    expect([a.ok, b2.ok].sort()).toEqual([false, true]);
    expect(db.runs).toBe(1);
    expect(cal.calls.filter(c => c.op === 'insert')).toHaveLength(1);
  });
});

describe('S2: undo checks the state first', () => {
  it('refuses, and touches no session, when the series changed since', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store);
    store.series[0].interval_weeks = 3;                                              // changed since
    const res = await undoFollowedChange(store, store.changes[0].id, NOW, () => 'Aoife E.');
    expect(res).toEqual({ ok: false, message: 'Aoife E.’s repeat has changed since, so nothing was undone.' });
    expect(scheduled(store)).toHaveLength(3);
    expect(store.changes[0].undone_at).toBeNull();
  });

  it('an older series change can not be undone once a newer one exists', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 9);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store);
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=3');
    await run(cal, store, new Date(NOW.getTime() + 60_000));
    expect(store.changes).toHaveLength(2);
    const items = toFollowedItems(store.changes, () => 'Aoife E.', new Date(NOW.getTime() + 120_000));
    expect(items.map(i => i.canUndo)).toEqual([true, false]);                       // newest first
    const res = await undoFollowedChange(store, store.changes[0].id, NOW, () => 'Aoife E.');
    expect(res.ok).toBe(false);
  });
});

describe('S3: only events Owen organised', () => {
  it('an invitation from someone else, deleted, never cancels a session', async () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-04T15:00', foreign: true });
    const s = session(TEST.id, '2026-12-04T15:00', gid);
    const store = new MemoryFollowStore({ sessions: [s] });
    cal.deleteEvent(gid);
    await run(cal, store);
    expect(store.statusOf(s.id)).toBe('scheduled');
  });

  it('planLinks never ties a session to an invitation', () => {
    const s = { id: 's', client_id: TEST.id, session_date: '2026-12-04T15:00:00.000Z', gcal_event_id: null };
    const ev = { id: 'inv1', title: 'Session — Test Client', start: '2026-12-04T15:00:00.000Z', end: '2026-12-04T15:50:00.000Z', foreign: true };
    expect(planLinks([s], [ev], CLIENTS, NOW).link).toEqual([]);
    expect(planLinks([s], [{ ...ev, foreign: false }], CLIENTS, NOW).link).toHaveLength(1);
  });
});

describe('S4: the cap counts a rolling 24 hours from the database', () => {
  it('holds back when today’s earlier cancellations plus this run pass 15', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    store.changes.push({ id: 'old', kind: 'series_ended', client_id: TEST.id, session_id: null, series_id: null,
      before: {}, after: { cancelled_in_window: 10 }, applied_at: new Date(NOW.getTime() - 3 * 3_600_000).toISOString(), undone_at: null });
    cal.deleteEvent(b.gid);                                                          // 6 more
    const { outcome, alerts } = await run(cal, store);
    expect(outcome).toMatchObject({ status: 'held', wouldCancel: 6, last24h: 10 });
    expect(alerts).toEqual([6]);
    expect(scheduled(store)).toHaveLength(6);
  });

  it('cancellations older than 24 hours, or undone, do not count', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    store.changes.push(
      { id: 'a', kind: 'series_ended', client_id: TEST.id, session_id: null, series_id: null, before: {}, after: { cancelled_in_window: 10 }, applied_at: new Date(NOW.getTime() - 25 * 3_600_000).toISOString(), undone_at: null },
      { id: 'b', kind: 'series_ended', client_id: TEST.id, session_id: null, series_id: null, before: {}, after: { cancelled_in_window: 10 }, applied_at: new Date(NOW.getTime() - 3_600_000).toISOString(), undone_at: NOW.toISOString() },
    );
    cal.deleteEvent(b.gid);
    expect((await run(cal, store)).outcome.status).toBe('applied');
  });
});

// ── Re-check fixes (28 Nov 2026) ───────────────────────────────────────────

describe('N3: an EXDATE (how the iPhone deletes one occurrence) is a deletion', () => {
  it('cancels exactly that session', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.excludeDate(b.gid, '2026-12-08T16:00');
    await run(cal, store);
    expect(store.sessions.filter(s => s.status === 'cancelled').map(s => s.id)).toEqual([b.sessions[1].id]);
    expect(store.changes.map(c => c.kind)).toEqual(['cancelled_occurrence']);
  });

  it('an EXDATE on a date the rule never generates changes nothing', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 4);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.rawEvent(b.gid)!.recurrence!.push('EXDATE:20261209T160000Z');                 // a Wednesday
    expect((await run(cal, store)).outcome.status).toBe('nothing');
  });
});

describe('item 4: an undo is forgotten once Google matches the app again', () => {
  it('probe E: fortnightly → weekly followed → undone → fortnightly in Google → weekly again is followed', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, TEST, '2026-12-04T15:00', 2, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY');
    await run(cal, store);
    expect(store.series[0].interval_weeks).toBe(1);
    await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(store.series[0].interval_weeks).toBe(2);
    await run(cal, store);
    expect(store.series[0].interval_weeks).toBe(2);                                  // same Google state: not again
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');                              // Google matches the app
    await run(cal, store);
    expect(store.changes[0].after.mark_cleared_at).toBeTruthy();
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY');                                         // a new, genuine change
    await run(cal, store);
    expect(store.series[0].interval_weeks).toBe(1);
  });
});

describe('item 8: a "this and following" split that only changes details', () => {
  it('probe G: sessions are tied to the new part, and an app cancel removes the right occurrence', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    const split = cal.splitSeries(b.gid, '2026-12-15T16:00', 'RRULE:FREQ=WEEKLY');   // same rhythm
    cal.rawEvent(split)!.summary = 'Session — Aoife Example (room 2)';
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('nothing');                                          // bookkeeping only
    expect(store.changes).toEqual([]);
    const target = store.sessions.find(s => utcToDublinLocal(s.session_date) === '2026-12-22T16:00')!;
    expect(target.gcal_event_id).toBe(split);
    expect(store.sessions.find(s => utcToDublinLocal(s.session_date) === '2026-12-08T16:00')!.gcal_event_id).toBe(b.gid);

    // What sessions/delete does: resolve this session's occurrence, delete it.
    const before = cal.occurrences(b.gid, '2026-12-01T00:00', '2027-01-10T00:00');
    const iid = await resolveEventId(cal.api, target.gcal_event_id!, '2026-12-22T16:00');
    expect(iid).toBe(`${split}_20261222T160000Z`);
    await deleteEvent(cal.api, iid!);
    expect(cal.occurrences(b.gid, '2026-12-01T00:00', '2027-01-10T00:00')).toEqual(before.filter(o => o !== '2026-12-22T16:00'));
  });
});

describe('minor: lookups rotate', () => {
  it('runs at different times look up different missing occurrences', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 30);
    for (const s of b.sessions) cal.vanishOccurrence(b.gid, utcToDublinLocal(s.session_date));
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    const looked = () => new Set(cal.calls.filter(c => c.op === 'get' && /_\d{8}T\d{6}Z$/.test(c.eventId ?? '')).map(c => c.eventId));
    await run(cal, store);
    expect(looked().size).toBe(20);
    await run(cal, store, new Date(NOW.getTime() + 5 * 60_000));
    expect(looked().size).toBeGreaterThan(20);
    expect(scheduled(store)).toHaveLength(30);
  });
});

describe('N1: the change saved but its answer was lost', () => {
  it('re-reads the series, sees it saved, keeps the new repeat and ends the old one', async () => {
    const { cal, b, row, go } = await changeSetup({ loseAnswer: true });
    const res = await go();
    expect(res.ok).toBe(true);
    expect(row.interval_weeks).toBe(2);
    expect(cal.calls.some(c => c.op === 'delete')).toBe(false);                     // new repeat kept
    expect(cal.rawEvent(row.gcal_event_id)!.status).toBe('confirmed');
    expect(cal.rawEvent(b.gid)!.recurrence![0]).toContain('UNTIL=');                // old repeat ended
  });

  it('when the outcome can not be read, Google is left alone', async () => {
    const { cal, b, go } = await changeSetup({ failRun: true, unreadable: true });
    const res = await go();
    expect(res).toMatchObject({ ok: false, status: 500 });
    expect(cal.calls.some(c => c.op === 'delete')).toBe(false);
    expect(cal.rawEvent(b.gid)!.recurrence).toEqual(['RRULE:FREQ=WEEKLY']);
  });

  it('a save still running on the server is waited for, not rolled back', async () => {
    const { cal, b, row, go } = await changeSetup({ commitOnRelease: true });
    const res = await go();
    expect(res.ok).toBe(true);
    expect(row.interval_weeks).toBe(2);
    expect(cal.calls.some(c => c.op === 'delete')).toBe(false);                     // new repeat kept
    expect(cal.rawEvent(b.gid)!.recurrence![0]).toContain('UNTIL=');                // old repeat ended
  });

  it('if something else changed the series meanwhile, Google is left alone', async () => {
    const { cal, b, go } = await changeSetup({ failRun: true, changedByOther: true });
    const res = await go();
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(cal.calls.some(c => c.op === 'delete')).toBe(false);
    expect(cal.rawEvent(b.gid)!.recurrence).toEqual(['RRULE:FREQ=WEEKLY']);
  });

  it('a genuine failure still rolls back', async () => {
    const { cal, go } = await changeSetup({ failRun: true });
    expect((await go()).ok).toBe(false);
    expect(cal.calls.filter(c => c.op === 'delete')).toHaveLength(1);
  });
});

describe('N2: the lock belongs to whoever claimed it', () => {
  it('a stale token can neither run the change nor release someone else’s lock', async () => {
    const { b, row, db } = await changeSetup();
    const claim = await db.claim(row.id, { interval_weeks: 1, gcal_event_id: b.gid }, new Date(NOW.getTime() + 60_000));
    if (claim.status !== 'ok') throw new Error('claim failed');
    row.change_lock_token = 'someone-else';                                          // lock lapsed and was re-taken
    await db.release(row.id, claim.token);
    expect(row.change_lock_token).toBe('someone-else');
    const res = await db.runChange({ seriesId: row.id, token: claim.token, expect: { interval_weeks: 1, gcal_event_id: b.gid },
      interval: 2, anchor: row.anchor_at, newGcal: 'x', cancel: [], relink: [], adds: [] });
    expect(res.ok).toBe(false);
    expect(row.interval_weeks).toBe(1);
  });

  it('the follow store won’t change a series while it is locked (undo refused)', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 1, 6);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: b.series });
    store.nowMs = () => NOW.getTime();
    cal.setRule(b.gid, 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    await run(cal, store);
    store.series[0].change_lock_until = new Date(NOW.getTime() + 60_000).toISOString();
    const res = await undoFollowedChange(store, store.changes[0].id, NOW, () => 'Aoife E.');
    expect(res.ok).toBe(false);
    expect(store.series[0].interval_weeks).toBe(2);
    expect(scheduled(store)).toHaveLength(3);
  });
});
