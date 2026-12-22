import { describe, it, expect } from 'vitest';
import { FakeGoogleCalendar } from './testing/fakeGoogleCalendar';
import { MemoryFollowStore } from './testing/memoryFollowStore';
import {
  followGoogle, googleSeriesEnded, undoFollowedChange, followedLine, formatFromEvent, hideFollowedDrift, toFollowedItems,
  MAX_ADD_MOVE_PER_RUN, type FollowSession, type FollowSeries, type FollowClient,
} from './followGoogle';
import { listCalendarEvents } from './calendarSync';
import { findCalendarDrift } from './calendarDrift';
import { insertSessionEvent, type CalLike } from './googleSessionEvents';
import { sessionEventFields } from './calendarFix';
import { localDublinToUtcIso, utcToDublinLocal } from './dateUtils';
import { addDaysLocal } from './sessionSeries';
import vercelJson from '../../vercel.json';

// Google Calendar leads (3 Dec 2026), on the same fake Google and in-memory
// database as followGoogle.test.ts. Made-up clients only.

const NOW = new Date('2026-12-03T12:00:00Z');           // Thursday
const DAY = 86_400_000;
const AOIFE: FollowClient = { id: 'c-aoife', full_name: 'Aoife Example', session_fee: 8000 };
const TEST: FollowClient = { id: 'c-test', full_name: 'Test Client', session_fee: 9000 };
const ORLA: FollowClient = { id: 'c-orla', full_name: 'Orla Sample', session_fee: 7000 };
const KATE: FollowClient = { id: 'c-kate', full_name: 'Kate Example', session_fee: 6000 };
const CLIENTS = [AOIFE, TEST, ORLA, KATE];

let sid = 0;
function session(client_id: string, local: string, gcal_event_id: string | null, over: Partial<FollowSession> = {}): FollowSession {
  return {
    id: `s${++sid}`, client_id, session_date: localDublinToUtcIso(local), status: 'scheduled', gcal_event_id,
    session_format: 'in_person', location: 'Test Rooms', fee: 8000, format_confirmed: true, payment_status: 'unpaid', updated_at: '2026-11-01T00:00:00.000Z', ...over,
  };
}

/** An ongoing client booked the way the app does it: one repeating event, N rows, one series row. */
function book(cal: FakeGoogleCalendar, client: FollowClient, firstLocal: string, count: number, over: Partial<FollowSession> = {}) {
  const gid = cal.addSeries({ summary: `Session — ${client.full_name}`, startLocal: firstLocal, rrule: 'RRULE:FREQ=WEEKLY' });
  const sessions = Array.from({ length: count }, (_, k) => session(client.id, addDaysLocal(firstLocal, 7 * k), gid, over));
  const series: FollowSeries = { id: `ser-${client.id}`, client_id: client.id, interval_weeks: 1, gcal_event_id: gid, anchor_at: sessions[0].session_date, active: true };
  return { gid, sessions, series };
}

async function run(cal: FakeGoogleCalendar, store: MemoryFollowStore, now = NOW) {
  const windowEnd = new Date(now.getTime() + 70 * DAY);
  store.nowMs = () => now.getTime();                       // the simulated clock the "trigger" stamps updated_at with
  const alerts: number[] = [];
  const reasons: string[] = [];
  const { events, truncated } = await listCalendarEvents(cal.api, new Date(now.getTime() - 7 * DAY).toISOString(), windowEnd.toISOString());
  const outcome = await followGoogle({
    cal: cal.api, events, truncated, now, windowEnd, store,
    alert: async p => { alerts.push(p.wouldCancel); reasons.push(p.reason); },
    addressFor: iso => `Venue for ${new Date(iso).getUTCDay()}`, onlineLocation: 'Online (test)', practitionerName: 'Owen Lynch',
  });
  return { outcome, alerts, reasons, events, windowEnd };
}

const live = (store: MemoryFollowStore, clientId: string) =>
  store.sessions.filter(s => s.client_id === clientId && s.status === 'scheduled').map(s => utcToDublinLocal(s.session_date)).sort();
const googleWrites = (cal: FakeGoogleCalendar) => cal.calls.filter(c => ['patch', 'delete', 'insert'].includes(c.op));
const noTwins = (store: MemoryFollowStore) => {
  const keys = store.sessions.filter(s => s.status !== 'cancelled').map(s => `${s.client_id}@${s.session_date}`);
  return new Set(keys).size === keys.length;
};

describe('Tuesday series moved to Monday in Google (the real case, three clients)', () => {
  const plans = [
    { client: AOIFE, time: '18:00' }, { client: TEST, time: '19:00' }, { client: ORLA, time: '17:00' },
  ];

  function setup() {
    const cal = new FakeGoogleCalendar();
    const sessions: FollowSession[] = [];
    const series: FollowSeries[] = [];
    const olds = plans.map(p => {
      const b = book(cal, p.client, `2026-12-01T${p.time}`, 13);
      b.sessions[0].status = 'attended';                         // last Tuesday, already happened
      sessions.push(...b.sessions); series.push(b.series);
      return b;
    });
    const store = new MemoryFollowStore({ sessions, series, clients: CLIENTS });
    return { cal, store, olds };
  }

  it('Tuesday ended first, Monday created: each Tuesday becomes its Monday, no duplicates, old series ended', async () => {
    const { cal, store, olds } = setup();
    const mondays = plans.map((p, i) => {
      cal.endBefore(olds[i].gid, `2026-12-08T${p.time}`);
      return cal.addSeries({ summary: `Session — ${p.client.full_name}`, startLocal: `2026-12-07T${p.time}`, rrule: 'RRULE:FREQ=WEEKLY' });
    });

    const { outcome, alerts } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    expect(alerts).toEqual([]);
    for (const p of plans) {
      const mine = live(store, p.client.id);
      // Mondays Dec 7 .. Feb 8 (the window); the two Tuesdays beyond the window end with the old series.
      expect(mine).toHaveLength(10);
      expect(mine[0]).toBe(`2026-12-07T${p.time}`);
      expect(mine[9]).toBe(`2027-02-08T${p.time}`);
      expect(mine.every(m => new Date(`${m.slice(0, 10)}T12:00:00Z`).getUTCDay() === 1)).toBe(true);
    }
    expect(noTwins(store)).toBe(true);
    // The series rows follow to the NEW Google series (so "How often" still works), not the old weekday.
    store.series.forEach((row, i) => {
      expect(row).toMatchObject({ active: true, interval_weeks: 1, gcal_event_id: mondays[i] });
      expect(utcToDublinLocal(row.anchor_at)).toBe(`2026-12-07T${plans[i].time}`);
    });
    expect(store.changes.filter(c => c.kind === 'moved')).toHaveLength(30);
    expect(store.changes.filter(c => c.kind === 'added')).toHaveLength(0);
    expect(googleWrites(cal)).toEqual([]);

    // A moved session keeps its row (and what is on it) and is tied to its new event.
    const moved = store.sessions.find(s => s.id === olds[0].sessions[1].id)!;
    expect(utcToDublinLocal(moved.session_date)).toBe('2026-12-07T18:00');
    expect(moved.gcal_event_id).toMatch(/_20261207T180000Z$/);
    expect(moved.location).toMatch(/^Venue for 1$/);               // Monday's venue, not Tuesday's

    // Nothing left to do on the next run.
    const again = await run(cal, store);
    expect(again.outcome.status).toBe('nothing');
    expect(store.changes).toHaveLength(30 + 3 + 3);                   // 30 moves, 3 old series ending, 3 rows re-pointed
  });

  it('two new repeating series for one client: the series row is left to end, not guessed', async () => {
    const { cal, store, olds } = setup();
    cal.endBefore(olds[0].gid, '2026-12-08T18:00');
    cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-07T18:00', rrule: 'RRULE:FREQ=WEEKLY' });
    cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-10T18:00', rrule: 'RRULE:FREQ=WEEKLY' });
    await run(cal, store);
    expect(store.series[0].active).toBe(false);
  });

  it('undoing the re-pointed series row puts it back on the old series', async () => {
    const { cal, store, olds } = setup();
    cal.endBefore(olds[0].gid, '2026-12-08T18:00');
    cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-07T18:00', rrule: 'RRULE:FREQ=WEEKLY' });
    await run(cal, store);
    const ch = store.changes.find(c => c.kind === 'interval_changed')!;
    expect((await undoFollowedChange(store, ch.id, NOW)).ok).toBe(true);
    expect(store.series[0]).toMatchObject({ gcal_event_id: olds[0].gid, active: true });
  });

  it('Monday created first (imported), Tuesday ended later: Tuesdays cancelled without being held back', async () => {
    const { cal, store, olds } = setup();
    plans.forEach(p => cal.addSeries({ summary: `Session — ${p.client.full_name}`, startLocal: `2026-12-07T${p.time}`, rrule: 'RRULE:FREQ=WEEKLY' }));
    const first = await run(cal, store);
    expect(first.outcome.status).toBe('applied');
    expect(store.changes.filter(c => c.kind === 'added')).toHaveLength(30);
    // Tuesdays still there, Mondays added: two a week for now.
    expect(live(store, AOIFE.id)).toHaveLength(13 - 1 + 10);

    plans.forEach((p, i) => cal.endBefore(olds[i].gid, `2026-12-08T${p.time}`));
    const second = await run(cal, store);
    expect(second.outcome.status).toBe('applied');                 // 30 cancellations, but each has a Monday beside it: not held
    expect(second.alerts).toEqual([]);
    for (const p of plans) {
      const mine = live(store, p.client.id);
      expect(mine).toHaveLength(10);
      expect(mine.every(m => new Date(`${m.slice(0, 10)}T12:00:00Z`).getUTCDay() === 1)).toBe(true);
    }
    expect(noTwins(store)).toBe(true);
  });

  it('the old Tuesday series deleted outright (not just ended) is the same move', async () => {
    const { cal, store, olds } = setup();
    olds.forEach(o => cal.deleteEvent(o.gid));
    plans.forEach(p => cal.addSeries({ summary: `Session — ${p.client.full_name}`, startLocal: `2026-12-07T${p.time}`, rrule: 'RRULE:FREQ=WEEKLY' }));
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    expect(live(store, ORLA.id)).toHaveLength(10);
    expect(live(store, ORLA.id)[0]).toBe('2026-12-07T17:00');
    expect(store.changes.filter(c => c.kind === 'moved')).toHaveLength(30);
  });

  it('a split ("this and following" to Mondays inside the same event) ends the Tuesdays and moves them', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T18:00', 11);
    b.sessions[0].status = 'attended';
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.splitSeries(b.gid, '2026-12-14T18:00', 'RRULE:FREQ=WEEKLY');       // Mondays from 14 Dec; Tue 8 Dec is the last Tuesday
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    const mine = live(store, AOIFE.id);
    expect(mine[0]).toBe('2026-12-08T18:00');                       // the last Tuesday before the split stays
    expect(mine.slice(1).every(m => new Date(`${m.slice(0, 10)}T12:00:00Z`).getUTCDay() === 1)).toBe(true);
    expect(mine).toHaveLength(10);
    expect(noTwins(store)).toBe(true);
  });
});

describe('one occurrence or one-off moved in Google', () => {
  it('a series occurrence moved: the session moves, format and fee stay, venue follows the new weekday', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11, { session_format: 'online', fee: 7500, location: 'Online (test)' });
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-10T19:00');
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    const s = store.session(b.sessions[1].id)!;
    expect(utcToDublinLocal(s.session_date)).toBe('2026-12-10T19:00');
    expect(s).toMatchObject({ session_format: 'online', fee: 7500, location: 'Online (test)', gcal_event_id: b.gid });
    expect(store.changes[0]).toMatchObject({ kind: 'moved', session_id: s.id });
    expect(followedLine(store.changes[0], 'Aoife E.')).toBe('Moved Aoife E.’s session from Tue 8 Dec, 16:00 to Thu 10 Dec, 19:00. Changed in Google.');
    expect(googleWrites(cal)).toEqual([]);
    expect((await run(cal, store)).outcome.status).toBe('nothing');
    expect(noTwins(store)).toBe(true);
  });

  it('an in-person session moved to another weekday gets that weekday\'s venue', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-11T16:00');   // Tuesday to Friday
    await run(cal, store);
    expect(store.session(b.sessions[1].id)!.location).toBe('Venue for 5');
  });

  it('a one-off event dragged to another time moves its session', async () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T13:00' });
    const s = session(TEST.id, '2026-12-09T13:00', gid);
    const store = new MemoryFollowStore({ sessions: [s], clients: CLIENTS });
    await cal.api.events.patch({ calendarId: 'primary', eventId: gid, requestBody: { start: { dateTime: '2026-12-10T14:00:00', timeZone: 'Europe/Dublin' }, end: { dateTime: '2026-12-10T14:50:00', timeZone: 'Europe/Dublin' } } });
    cal.calls.length = 0;
    await run(cal, store);
    expect(utcToDublinLocal(store.session(s.id)!.session_date)).toBe('2026-12-10T14:00');
    expect(googleWrites(cal)).toEqual([]);
  });

  it('never onto a time the client already has, or into the past', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-15T16:00');   // onto next week's session
    await run(cal, store);
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
  });
});

describe('a new event in Google becomes a session', () => {
  it('format hints: Format line, "online" in the title, otherwise in person; every import is unconfirmed', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-09T10:00', description: 'Client: Aoife Example\nFormat: Online\nFee: €80' });
    cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T11:00', description: 'Format: In Person' });
    cal.addOneOff({ summary: 'Orla Sample session online', startLocal: '2026-12-09T12:00' });
    cal.addOneOff({ summary: 'Session — Kate Example', startLocal: '2026-12-09T13:00' });
    const store = new MemoryFollowStore({ clients: CLIENTS });
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    const by = (id: string) => store.sessions.find(s => s.client_id === id)!;
    expect(by(AOIFE.id)).toMatchObject({ session_format: 'online', format_confirmed: false, location: 'Online (test)', fee: 8000, status: 'scheduled' });
    expect(by(TEST.id)).toMatchObject({ session_format: 'in_person', format_confirmed: false, fee: 9000, location: 'Venue for 3' });
    expect(by(ORLA.id)).toMatchObject({ session_format: 'online', format_confirmed: false, fee: 7000 });
    expect(by(KATE.id)).toMatchObject({ session_format: 'in_person', format_confirmed: false, fee: 6000 });
    expect(by(KATE.id).gcal_event_id).toBeTruthy();
    expect(store.changes.map(c => c.kind)).toEqual(['added', 'added', 'added', 'added']);
    expect(followedLine(store.changes[0], 'Aoife E.')).toBe('Added Aoife E.’s session on Wed 9 Dec, 10:00. New in Google.');
    expect(googleWrites(cal)).toEqual([]);
    expect((await run(cal, store)).outcome.status).toBe('nothing');   // claimed by id now: no twin
    expect(store.sessions).toHaveLength(4);
  });

  it('formatFromEvent reads only what the event says', () => {
    expect(formatFromEvent({ title: 'x', description: 'Format: Online' })).toEqual({ format: 'online', confirmed: true });
    expect(formatFromEvent({ title: 'x', description: 'Notes\nformat - in person' })).toEqual({ format: 'in_person', confirmed: true });
    expect(formatFromEvent({ title: 'Session online' })).toEqual({ format: 'online', confirmed: true });
    expect(formatFromEvent({ title: 'Session', description: 'Fee: €80' })).toEqual({ format: 'in_person', confirmed: false });
  });

  it('matcher strictness: a bare first name, all-day, free, someone else\'s invitation, past and out-of-window events are never imported', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Walk Kate', startLocal: '2026-12-09T09:00' });
    cal.addOneOff({ summary: 'Kate Example birthday lunch', startLocal: '2026-12-09T12:30' });          // full name but not a session? full name alone counts: see below
    cal.addAllDay({ summary: 'Session — Aoife Example', date: '2026-12-10' });
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-11T10:00', free: true });
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-11T11:00', foreign: true });
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-01T11:00' });              // past
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2027-03-01T11:00' });              // beyond the window
    cal.addOneOff({ summary: 'Session — Someone Unknown', startLocal: '2026-12-12T11:00' });
    cal.addOneOff({ summary: 'Session with Aoife or Test', startLocal: '2026-12-12T12:00' });            // two clients' parts: ambiguous
    const store = new MemoryFollowStore({ clients: CLIENTS });
    await run(cal, store);
    // Only the full-name event (Kate Example, which the strict matcher accepts as a name) is added.
    expect(store.sessions.map(s => s.client_id)).toEqual([KATE.id]);
    expect(utcToDublinLocal(store.sessions[0].session_date)).toBe('2026-12-09T12:30');
  });

  it('"Walk Kate" alone never imports, "Kate session" does', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Walk Kate', startLocal: '2026-12-09T09:00' });
    const store = new MemoryFollowStore({ clients: CLIENTS });
    expect((await run(cal, store)).outcome.status).toBe('nothing');
    expect(store.sessions).toHaveLength(0);
    cal.addOneOff({ summary: 'Kate session', startLocal: '2026-12-09T10:00' });
    await run(cal, store);
    expect(store.sessions.map(s => s.client_id)).toEqual([KATE.id]);
  });

  it('never creates a twin: a live session at that slot (any link) already covers it', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-09T10:00' });
    const mine = session(AOIFE.id, '2026-12-09T10:00', null);          // booked in the app, not linked yet
    const store = new MemoryFollowStore({ sessions: [mine], clients: CLIENTS });
    expect((await run(cal, store)).outcome.status).toBe('nothing');
    expect(store.sessions).toHaveLength(1);
  });

  it('a session the app moved (Google write failed) gets no twin at the old time', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    b.sessions[1].session_date = localDublinToUtcIso('2026-12-10T18:00');   // moved in the app; Google still has 8 Dec
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('nothing');
    expect(store.sessions).toHaveLength(11);
  });

  it('a client who is not active is never matched', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-09T10:00' });
    const store = new MemoryFollowStore({ clients: [] });
    expect((await run(cal, store)).outcome.status).toBe('nothing');
  });
});

describe('in the app but not in Google: asked, never cancelled', () => {
  it('shows an "isn\'t in your Google Calendar" item; Add to Google creates one event and links it', async () => {
    const cal = new FakeGoogleCalendar();
    const mine = session(AOIFE.id, '2026-12-08T18:00', null, { created_at: '2026-11-01T00:00:00Z' } as Partial<FollowSession>);
    const store = new MemoryFollowStore({ sessions: [mine], clients: CLIENTS });
    const { outcome, events, windowEnd } = await run(cal, store);
    expect(outcome.status).toBe('nothing');
    expect(mine.status).toBe('scheduled');

    const driftOf = (evs: typeof events) => findCalendarDrift({
      sessions: store.sessions.map(s => ({ ...s, created_at: '2026-11-01T00:00:00Z' })), events: evs, clients: CLIENTS, now: NOW, timeMax: windowEnd,
    });
    const items = driftOf(events);
    expect(items.map(i => i.kind)).toEqual(['not_in_google']);
    expect(items[0].retry).toBe(false);                             // old, no link: needs Owen's tap, not a silent retry

    // "Add it to Google": the same helper and title/description the bookings use.
    const fields = sessionEventFields({ session_date: mine.session_date, session_format: 'in_person', location: 'Test Rooms', fee: 8000 }, AOIFE.full_name);
    expect(fields.summary).toBe('Session — Aoife Example');
    const eventId = await insertSessionEvent(cal.api as CalLike, fields);
    store.session(mine.id)!.gcal_event_id = eventId;
    const after = await run(cal, store);
    expect(after.outcome.status).toBe('nothing');
    expect(driftOf(after.events)).toEqual([]);
    expect(store.sessions).toHaveLength(1);                         // the event did not become a second session
    expect(cal.calls.filter(c => c.op === 'insert')).toHaveLength(1);
  });
});

describe('cancelled in the app, present in Google', () => {
  it('a recent app cancellation: deletes that one occurrence in Google again, does not reinstate', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    b.sessions[2].status = 'cancelled';                             // 15 Dec, cancelled in the app yesterday; Google delete failed
    b.sessions[2].cancelled_at = new Date(NOW.getTime() - DAY).toISOString();
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    const { outcome } = await run(cal, store);
    expect(outcome).toMatchObject({ status: 'nothing', googleDeleted: 1 });
    expect(store.statusOf(b.sessions[2].id)).toBe('cancelled');
    expect(store.changes.map(c => c.kind)).toEqual(['google_deleted']);   // logged, not undoable
    const deletes = cal.calls.filter(c => c.op === 'delete');
    expect(deletes).toHaveLength(1);
    expect(deletes[0].eventId).toBe(cal.instanceId(b.gid, '2026-12-15T16:00'));   // one occurrence, never the series
    expect(cal.occurrences(b.gid, '2026-12-01T00:00', '2027-01-31T00:00')).toHaveLength(8);   // 9 Tuesdays minus that one
    expect((await run(cal, store)).outcome.status).toBe('nothing');   // gone from Google: nothing more
    expect(cal.calls.filter(c => c.op === 'delete')).toHaveLength(1);
  });

  it('an app cancellation older than 7 days stays cancelled: its own Google event is deleted again, never reinstated', async () => {
    const cal = new FakeGoogleCalendar();
    cal.setClock('2026-11-10T09:00:00Z');                            // the event has not been touched since before the cancellation
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    Object.assign(b.sessions[2], { status: 'cancelled', cancelled_at: new Date(NOW.getTime() - 10 * DAY).toISOString(), cancelled_by: 'therapist' });
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    const { outcome } = await run(cal, store);
    expect(outcome).toMatchObject({ googleDeleted: 1 });
    expect(store.statusOf(b.sessions[2].id)).toBe('cancelled');
    expect(cal.calls.filter(c => c.op === 'delete').map(c => c.eventId)).toEqual([cal.instanceId(b.gid, '2026-12-15T16:00')]);
  });

  it('Owen CREATES a new event after the app cancelled it: Google wins, reinstated unconfirmed (no reminder), linked, cancellation cleared; undo cancels it again', async () => {
    const cal = new FakeGoogleCalendar();
    cal.setClock('2026-11-10T09:00:00Z');
    const gone = cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-15T16:00' });
    const old = session(AOIFE.id, '2026-12-15T16:00', gone, { status: 'cancelled', cancelled_at: new Date(NOW.getTime() - 10 * DAY).toISOString(), cancelled_by: 'therapist', cancellation_notice: 'early', free_pass_used: true });
    const store = new MemoryFollowStore({ sessions: [old], clients: CLIENTS });
    cal.deleteEvent(gone);
    cal.setClock('2026-12-02T10:00:00Z');
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-15T16:00' });
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    expect(store.session(old.id)).toMatchObject({ status: 'scheduled', cancelled_at: null, cancelled_by: null, cancellation_notice: null, format_confirmed: false });
    expect(store.changes.map(c => c.kind)).toEqual(['reinstated']);
    expect(googleWrites(cal)).toEqual([]);
    expect(followedLine(store.changes[0], 'Aoife E.')).toBe('Brought back Aoife E.’s session on Tue 15 Dec, 16:00. Changed in Google.');

    const res = await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(res.ok).toBe(true);
    expect(store.session(old.id)).toMatchObject({ status: 'cancelled', cancelled_by: 'therapist', cancellation_notice: 'early', format_confirmed: true, free_pass_used: true });
    expect((await run(cal, store)).outcome.status).toBe('nothing');   // not reinstated again for the same Google state
    expect(store.statusOf(old.id)).toBe('cancelled');
  });

  it('an edit to the session\'s OWN surviving event after the cancel never reinstates it: left on the card, nothing deleted', async () => {
    const cal = new FakeGoogleCalendar();
    cal.setClock('2026-11-10T09:00:00Z');
    const gid = cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-15T16:00' });
    const s = session(AOIFE.id, '2026-12-15T16:00', gid, { status: 'cancelled', cancelled_at: '2026-11-20T10:00:00.000Z' });
    const store = new MemoryFollowStore({ sessions: [s], clients: CLIENTS });
    cal.setClock('2026-12-02T10:00:00Z');
    await cal.api.events.patch({ calendarId: 'primary', eventId: gid, requestBody: { description: 'edited' } });
    cal.calls.length = 0;
    await run(cal, store);
    expect(store.statusOf(s.id)).toBe('cancelled');
    expect(cal.calls.filter(c => c.op === 'delete')).toEqual([]);
    expect(store.changes).toEqual([]);
  });

  it('only the session\'s OWN event is deleted again, never one Owen made for that slot', async () => {
    // Own event gone from Google; Owen made a NEW one at the same time after cancelling here: it wins, nothing is deleted.
    const cal = new FakeGoogleCalendar();
    cal.setClock('2026-11-10T09:00:00Z');
    const old = cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T13:00' });
    const s = session(TEST.id, '2026-12-09T13:00', old, { status: 'cancelled', cancelled_at: '2026-11-20T10:00:00.000Z' });
    const store = new MemoryFollowStore({ sessions: [s], clients: CLIENTS });
    cal.deleteEvent(old);
    cal.setClock('2026-12-02T09:00:00Z');
    cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T13:00' });
    cal.calls.length = 0;
    await run(cal, store);
    expect(cal.calls.filter(c => c.op === 'delete')).toEqual([]);
    expect(store.statusOf(s.id)).toBe('scheduled');
    expect(store.session(s.id)!.format_confirmed).toBe(false);

    // An unrelated event at that slot that predates the cancellation is not the session's own: left on the card.
    const cal2 = new FakeGoogleCalendar();
    cal2.setClock('2026-11-10T09:00:00Z');
    cal2.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T13:00' });
    const s2 = session(TEST.id, '2026-12-09T13:00', 'some-old-id', { status: 'cancelled', cancelled_at: '2026-11-20T10:00:00.000Z' });
    const store2 = new MemoryFollowStore({ sessions: [s2], clients: CLIENTS });
    await run(cal2, store2);
    expect(cal2.calls.filter(c => c.op === 'delete')).toEqual([]);
    expect(store2.statusOf(s2.id)).toBe('cancelled');
  });

  it('cancelled here because Google deleted it, then Owen puts the event back in Google: it comes back', async () => {
    const cal = new FakeGoogleCalendar();
    const gid = cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T13:00' });
    const s = session(TEST.id, '2026-12-09T13:00', gid);
    const store = new MemoryFollowStore({ sessions: [s], clients: CLIENTS });
    cal.deleteEvent(gid);
    await run(cal, store);
    expect(store.statusOf(s.id)).toBe('cancelled');
    cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T13:00' });
    await run(cal, store);
    expect(store.statusOf(s.id)).toBe('scheduled');
    expect(store.sessions).toHaveLength(1);                          // brought back, not a twin
  });

  it('cancelled with no record of when or by whom: left on the card, not reinstated', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    b.sessions[2].status = 'cancelled';
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('nothing');
    expect(store.statusOf(b.sessions[2].id)).toBe('cancelled');
    expect(googleWrites(cal)).toEqual([]);
  });

  it('a deleted ("booked by mistake") session is never brought back', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    Object.assign(b.sessions[2], { status: 'cancelled', deleted_at: new Date(NOW.getTime() - 30 * DAY).toISOString() });
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    await run(cal, store);
    expect(store.statusOf(b.sessions[2].id)).toBe('cancelled');
    expect(store.changes.map(c => c.kind)).toEqual(['google_deleted']);   // only its own event, removed again; never brought back
  });
});

describe('paid sessions are never changed automatically', () => {
  it('moved, deleted or ended in Google: a paid session stays, and no twin appears for its event', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    b.sessions[1].payment_status = 'paid';                           // 8 Dec
    b.sessions[2].payment_status = 'refunded';                       // 15 Dec
    b.sessions[3].payment_status = 'paid';                           // 22 Dec
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-09T17:00');
    cal.deleteOccurrence(b.gid, '2026-12-15T16:00');
    cal.moveOccurrence(b.gid, '2026-12-22T16:00', '2026-12-23T11:00');
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('nothing');
    expect(store.sessions).toHaveLength(11);
    expect(store.sessions.filter(s => s.status === 'scheduled')).toHaveLength(11);
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
  });

  it('they stay visible as differences for a tap', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    b.sessions[1].payment_status = 'paid';
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-09T17:00');
    const { events, windowEnd } = await run(cal, store);
    const drift = findCalendarDrift({ sessions: store.sessions.map(s => ({ ...s, created_at: '2026-06-01T00:00:00Z' })), events, clients: CLIENTS, now: NOW, timeMax: windowEnd });
    expect(drift.map(d => d.kind)).toEqual(['moved_in_google']);
  });

  it('past sessions are never moved or reinstated', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-11-17T16:00', 4);               // 17, 24 Nov past
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-11-24T16:00', '2026-11-25T10:00');
    await run(cal, store);
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-11-24T16:00');
  });
});

describe('safety rails', () => {
  it('more than the per-run cap of new events: the first 40 now; the daily cap then holds the rest with one alert, until 24 hours pass', async () => {
    const cal = new FakeGoogleCalendar();
    for (let k = 0; k < 45; k++) cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: `${addDaysLocal('2026-12-04T09:00', k).slice(0, 10)}T09:00` });
    const store = new MemoryFollowStore({ clients: CLIENTS });
    const first = await run(cal, store);
    expect(first.outcome.status).toBe('applied');
    expect(store.sessions).toHaveLength(MAX_ADD_MOVE_PER_RUN);
    const second = await run(cal, store);                            // same day: 40 + 5 is over the daily limit
    expect(second.outcome).toMatchObject({ status: 'held', reason: 'additions' });
    expect(second.reasons).toEqual(['additions']);
    expect(store.sessions).toHaveLength(MAX_ADD_MOVE_PER_RUN);
    await run(cal, store, new Date(NOW.getTime() + 25 * 3600_000));
    expect(store.sessions).toHaveLength(45);
    expect(noTwins(store)).toBe(true);
  });

  it('moves have a daily cap too: held with an alert, nothing moved', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    for (let k = 0; k < 60; k++) store.changes.push({ id: `old${k}`, kind: 'moved', client_id: AOIFE.id, session_id: null, series_id: null, before: {}, after: {}, applied_at: new Date(NOW.getTime() - 3600_000).toISOString(), undone_at: null });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-09T17:00');
    const { outcome, reasons } = await run(cal, store);
    expect(outcome).toMatchObject({ status: 'held', reason: 'moves' });
    expect(reasons).toEqual(['moves']);
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
  });

  it('a truncated Google read does nothing', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-09T10:00' });
    const store = new MemoryFollowStore({ clients: CLIENTS });
    const { events } = await listCalendarEvents(cal.api, '2026-11-26T00:00:00Z', '2027-02-11T00:00:00Z');
    const outcome = await followGoogle({
      cal: cal.api, events, truncated: true, now: NOW, windowEnd: new Date(NOW.getTime() + 70 * DAY), store, alert: async () => {},
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'truncated' });
    expect(store.sessions).toEqual([]);
  });

  it('Google down does nothing', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    const { events, truncated } = await listCalendarEvents(cal.api, '2026-11-26T00:00:00Z', '2027-02-11T00:00:00Z');
    cal.opts.down = true;
    const outcome = await followGoogle({
      cal: cal.api, events, truncated, now: NOW, windowEnd: new Date(NOW.getTime() + 70 * DAY), store, alert: async () => {},
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'google' });
  });

  it('more than 10 real cancellations is still held back with one alert, and nothing is applied', async () => {
    const cal = new FakeGoogleCalendar();
    const a = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const t = book(cal, TEST, '2026-12-01T17:00', 11);
    const store = new MemoryFollowStore({ sessions: [...a.sessions, ...t.sessions], series: [a.series, t.series], clients: CLIENTS });
    cal.deleteEvent(a.gid);
    cal.deleteEvent(t.gid);
    const { outcome, alerts } = await run(cal, store);
    expect(outcome.status).toBe('held');
    expect(alerts).toHaveLength(1);
    expect(store.sessions.every(s => s.status === 'scheduled')).toBe(true);
  });

  it('until the database accepts the new kinds, nothing new is applied (deletions still follow)', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T10:00' });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-09T17:00');
    cal.deleteOccurrence(b.gid, '2026-12-15T16:00');
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    store.newKinds = false;
    await run(cal, store);
    expect(store.statusOf(b.sessions[2].id)).toBe('cancelled');       // the old kind
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
    expect(store.sessions).toHaveLength(11);                          // nothing added
    expect(store.changes.map(c => c.kind)).toEqual(['cancelled_occurrence']);
  });

  it('a new kind that can not be recorded is put back, never left unlogged', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T10:00' });
    const store = new MemoryFollowStore({ clients: CLIENTS });
    store.failRecordKinds = ['added'];
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('applied');
    expect(store.sessions.filter(s => s.status === 'scheduled')).toEqual([]);
    expect(store.changes).toEqual([]);

    const cal2 = new FakeGoogleCalendar();
    const b = book(cal2, AOIFE, '2026-12-01T16:00', 11);
    const store2 = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    store2.failRecordKinds = ['moved'];
    cal2.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-09T17:00');
    await run(cal2, store2);
    expect(utcToDublinLocal(store2.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
  });

  it('never emails a client: the follower and its store import no email code except the practice-address alert', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('src/lib/followGoogle.ts', 'utf8')).not.toMatch(/resend|emailTemplates/i);
    expect(readFileSync('src/lib/followGoogleStore.ts', 'utf8').match(/getResend\(\)\.emails\.send/g)).toHaveLength(1);
  });
});

describe('undo for each new kind', () => {
  it('moved: back where it was, and not moved again to the same Google time', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-10T19:00');
    await run(cal, store);
    const res = await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(res.ok).toBe(true);
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
    expect(store.session(b.sessions[1].id)!.location).toBe('Test Rooms');
    await run(cal, store);
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
    expect(store.sessions).toHaveLength(11);
  });

  it('a paired move undone does not become a cancel plus an add on the next run', async () => {
    const cal = new FakeGoogleCalendar();
    const old = book(cal, AOIFE, '2026-12-01T18:00', 4);
    old.sessions[0].status = 'attended';
    const store = new MemoryFollowStore({ sessions: old.sessions, series: [old.series], clients: CLIENTS });
    cal.endBefore(old.gid, '2026-12-08T18:00');
    cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-07T18:00', rrule: 'RRULE:FREQ=WEEKLY' });
    await run(cal, store);
    const first = store.changes.find(c => c.kind === 'moved')!;
    expect((await undoFollowedChange(store, first.id, NOW)).ok).toBe(true);
    await run(cal, store);
    expect(store.statusOf(old.sessions[1].id)).toBe('scheduled');
    expect(utcToDublinLocal(store.session(old.sessions[1].id)!.session_date)).toBe('2026-12-08T18:00');
  });

  it('added: the session is gone (marked deleted), and the event is not added again', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-09T10:00' });
    const store = new MemoryFollowStore({ clients: CLIENTS });
    await run(cal, store);
    const res = await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(res.ok).toBe(true);
    expect(store.sessions[0]).toMatchObject({ status: 'cancelled' });
    expect(store.sessions[0].deleted_at).toBeTruthy();
    await run(cal, store);
    expect(store.sessions).toHaveLength(1);
    expect(store.sessions[0].status).toBe('cancelled');
  });

  it('added then paid: undo refuses and changes nothing', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-09T10:00' });
    const store = new MemoryFollowStore({ clients: CLIENTS });
    await run(cal, store);
    store.sessions[0].payment_status = 'paid';
    const res = await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(res.ok).toBe(false);
    expect(store.sessions[0].status).toBe('scheduled');
    expect(store.changes[0].undone_at).toBeNull();
  });

  it('reinstated: covered above; refuses once the session has been paid', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    Object.assign(b.sessions[2], { status: 'cancelled' });
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    store.changes.push({ id: 'prev', kind: 'cancelled_occurrence', client_id: AOIFE.id, session_id: b.sessions[2].id, series_id: null, before: {}, after: {}, applied_at: new Date(NOW.getTime() - 3 * DAY).toISOString(), undone_at: null });
    await run(cal, store);                                           // the follower cancelled it, and Google has it again
    store.session(b.sessions[2].id)!.payment_status = 'paid';
    const rid = store.changes.find(c => c.kind === 'reinstated')!.id;
    expect((await undoFollowedChange(store, rid, NOW)).ok).toBe(false);
    expect(store.statusOf(b.sessions[2].id)).toBe('scheduled');
  });
});

describe('dashboard pieces', () => {
  it('lists the new kinds in plain words, and hides drift a followed change covers', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-09T10:00' });
    const store = new MemoryFollowStore({ clients: CLIENTS });
    const { events, windowEnd } = await run(cal, store);
    const items = toFollowedItems(store.changes, () => 'Aoife E.', NOW);
    expect(items.map(i => i.line)).toEqual(['Added Aoife E.’s session on Wed 9 Dec, 10:00. New in Google.']);
    expect(items[0].canUndo).toBe(true);
    const drift = findCalendarDrift({ sessions: [], events, clients: CLIENTS, now: NOW, timeMax: windowEnd });
    expect(drift.map(d => d.kind)).toEqual(['only_in_google']);
    expect(hideFollowedDrift(drift, store.changes)).toEqual([]);
  });

  it('the daily top-up cron stays: ongoing clients keep being booked ahead from their series', () => {
    const crons = (vercelJson as { crons: { path: string }[] }).crons;
    expect(crons.some(c => c.path === '/api/admin/sessions/extend')).toBe(true);
  });
});


describe('Google-side evidence rules', () => {
  it('a failed app move is never reverted: Google\'s edit is older than the session\'s last change', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-09T17:00');      // Google edit: 2 Dec 10:00
    b.sessions[1].updated_at = '2026-12-02T11:00:00.000Z';                 // the app changed the session afterwards
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    const { outcome } = await run(cal, store);
    expect(outcome.status).toBe('nothing');
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
  });

  it('without updated_at (migration not applied) no session is moved automatically', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    b.sessions.forEach(s => { delete s.updated_at; });
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    store.columns.updated_at = false;
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-09T17:00');
    expect((await run(cal, store)).outcome.status).toBe('nothing');
  });

  it('without deleted_at known, no new kind is decided', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-09T10:00' });
    const store = new MemoryFollowStore({ clients: CLIENTS });
    store.columns.deleted_at = false;
    expect((await run(cal, store)).outcome.status).toBe('nothing');
    expect(store.sessions).toEqual([]);
  });

  it('undo, then the SAME Google state is left alone; a later DIFFERENT edit is followed', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-09T17:00');
    await run(cal, store);
    await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
    store.session(b.sessions[1].id)!.updated_at = '2026-12-02T09:00:00.000Z';     // the undo's own write
    await run(cal, store);
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T16:00');
    cal.setClock('2026-12-03T08:00:00Z');
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-10T11:00');
    await run(cal, store, new Date('2026-12-03T12:30:00Z'));
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-10T11:00');
  });

  it('a practitioner-name event is never imported; a client who shares a first name with Owen still can be by full name + session', async () => {
    const cal = new FakeGoogleCalendar();
    const OWEN_C: FollowClient = { id: 'c-owen', full_name: 'Owen Brady', session_fee: 6500 };
    cal.addOneOff({ summary: 'Owen session prep', startLocal: '2026-12-09T09:00' });         // the practitioner's own
    cal.addOneOff({ summary: 'Lynch session notes', startLocal: '2026-12-09T10:00' });
    const store = new MemoryFollowStore({ clients: [...CLIENTS, OWEN_C, { id: 'c-lynch', full_name: 'Ciara Lynch', session_fee: 6000 }] });
    await run(cal, store);
    expect(store.sessions).toEqual([]);
    cal.addOneOff({ summary: 'Session — Owen Brady', startLocal: '2026-12-09T11:00' });
    await run(cal, store);
    expect(store.sessions.map(s => s.client_id)).toEqual(['c-owen']);
  });

  it('special event types, guests-can-modify moves and invitations are left alone', async () => {
    const cal = new FakeGoogleCalendar();
    cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-09T10:00', eventType: 'outOfOffice' });
    const b = book(cal, TEST, '2026-12-01T17:00', 11);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-12-08T17:00', '2026-12-09T18:00');
    cal.rawEvent(b.gid)!.guestsCanModify = true;
    await run(cal, store);
    expect(store.sessions).toHaveLength(11);
    expect(utcToDublinLocal(store.session(b.sessions[1].id)!.session_date)).toBe('2026-12-08T17:00');
  });

  it('an event with no organiser is treated as someone else\'s', async () => {
    const raw = { id: 'x1', summary: 'Session — Aoife Example', start: { dateTime: '2026-12-09T10:00:00Z' }, end: { dateTime: '2026-12-09T10:50:00Z' }, creator: { self: true } };
    const { events } = await listCalendarEvents({ events: { list: async () => ({ data: { items: [raw] } }) } } as never, '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z');
    expect(events[0].foreign).toBe(true);
  });

  it('a series row with several new series matching by part-name is left off (full name only)', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T18:00', 4);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.endBefore(b.gid, '2026-12-08T18:00');
    cal.addSeries({ summary: 'Aoife session', startLocal: '2026-12-07T18:00', rrule: 'RRULE:FREQ=WEEKLY' });
    await run(cal, store);
    expect(store.series[0].active).toBe(false);
  });
});

describe('review round 3: evidence, independent caps, extend defence', () => {
  it('an unmodified occurrence carries the series\' stamp (bumped by another occurrence\'s edit): it still counts as untouched, so its own cancelled occurrence is deleted again', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    Object.assign(b.sessions[2], { status: 'cancelled', cancelled_at: '2026-12-02T08:00:00.000Z' });   // 15 Dec
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.setClock('2026-12-02T14:00:00Z');                                  // later than the cancellation
    cal.deleteOccurrence(b.gid, '2026-12-22T16:00');                       // Owen deletes ANOTHER occurrence: the series stamp moves on
    const { outcome } = await run(cal, store);
    expect(outcome).toMatchObject({ googleDeleted: 1 });
    expect(cal.calls.filter(c => c.op === 'delete').map(c => c.eventId)).toEqual([cal.instanceId(b.gid, '2026-12-15T16:00')]);
    expect(store.statusOf(b.sessions[2].id)).toBe('cancelled');
  });

  it('the additions cap holds additions only: a deletion in Google still cancels, one alert for that reason', async () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    cal.addOneOff({ summary: 'Session — Test Client', startLocal: '2026-12-09T10:00' });
    cal.deleteOccurrence(b.gid, '2026-12-15T16:00');
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    for (let k = 0; k < 40; k++) store.changes.push({ id: `a${k}`, kind: 'added', client_id: AOIFE.id, session_id: null, series_id: null, before: {}, after: {}, applied_at: new Date(NOW.getTime() - 3600_000).toISOString(), undone_at: null });
    const { outcome, reasons } = await run(cal, store);
    expect(outcome).toMatchObject({ status: 'applied', heldReasons: ['additions'] });
    expect(reasons).toEqual(['additions']);
    expect(store.statusOf(b.sessions[2].id)).toBe('cancelled');
    expect(store.sessions.some(s => s.client_id === TEST.id)).toBe(false);
  });

  it('the cancellation cap holds cancellations only: a new event is still added', async () => {
    const cal = new FakeGoogleCalendar();
    const a = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const t = book(cal, TEST, '2026-12-01T17:00', 11);
    cal.addOneOff({ summary: 'Session — Orla Sample', startLocal: '2026-12-09T10:00' });
    const store = new MemoryFollowStore({ sessions: [...a.sessions, ...t.sessions], series: [a.series, t.series], clients: CLIENTS });
    cal.deleteEvent(a.gid); cal.deleteEvent(t.gid);
    const { outcome, reasons } = await run(cal, store);
    expect(outcome).toMatchObject({ status: 'applied', heldReasons: ['cancellations'] });
    expect(reasons).toEqual(['cancellations']);
    expect(store.sessions.filter(s => s.client_id !== ORLA.id).every(s => s.status === 'scheduled')).toBe(true);
    expect(store.sessions.some(s => s.client_id === ORLA.id)).toBe(true);
  });

  it('Google deletes have their own daily cap (20): held with an alert, nothing deleted', async () => {
    const cal = new FakeGoogleCalendar();
    cal.setClock('2026-11-10T09:00:00Z');
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    Object.assign(b.sessions[2], { status: 'cancelled', cancelled_at: '2026-12-01T09:00:00.000Z' });
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    for (let k = 0; k < 20; k++) store.changes.push({ id: `g${k}`, kind: 'google_deleted', client_id: AOIFE.id, session_id: null, series_id: null, before: {}, after: {}, applied_at: new Date(NOW.getTime() - 3600_000).toISOString(), undone_at: null });
    const { outcome, reasons } = await run(cal, store);
    expect(outcome).toMatchObject({ status: 'held', reason: 'deletes' });
    expect(reasons).toEqual(['deletes']);
    expect(cal.calls.filter(c => c.op === 'delete')).toEqual([]);
  });

  it('the series\' Google event ended or deleted: the extend job is told so', async () => {
    const cal = new FakeGoogleCalendar();
    const live = cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-01T16:00', rrule: 'RRULE:FREQ=WEEKLY' });
    const ended = cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-01T17:00', rrule: 'RRULE:FREQ=WEEKLY' });
    cal.endBefore(ended, '2026-12-08T17:00');
    const gone = cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-01T18:00', rrule: 'RRULE:FREQ=WEEKLY' });
    cal.deleteEvent(gone);
    const later = new Date('2027-02-01T12:00:00Z');
    expect((await googleSeriesEnded(cal.api, live, later)).ended).toBe(false);
    expect((await googleSeriesEnded(cal.api, ended, later)).ended).toBe(true);
    expect((await googleSeriesEnded(cal.api, gone, later)).ended).toBe(true);
    expect((await googleSeriesEnded(cal.api, 'nosuchevent', later)).ended).toBe(false);   // unknown is not "ended"
  });

  it('a "this and following" split is NOT an ended series: the live `<base>_R…` part is named as its successor', async () => {
    const cal = new FakeGoogleCalendar();
    const orig = cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-01T16:00', rrule: 'RRULE:FREQ=WEEKLY' });
    const part = cal.splitSeries(orig, '2026-12-15T16:00', 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    const now = new Date('2026-12-20T12:00:00Z');
    expect(await googleSeriesEnded(cal.api, orig, now)).toMatchObject({ ended: false, successor: part });
    cal.deleteEvent(part);                                                    // the continuation deleted too: now it really ended
    expect((await googleSeriesEnded(cal.api, orig, now)).ended).toBe(true);
  });

  it('a series_ended held by the cancellation cap takes its interval_changed with it (no half-applied move)', async () => {
    const cal = new FakeGoogleCalendar();
    const a = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const t = book(cal, TEST, '2026-12-01T17:00', 11);
    const store = new MemoryFollowStore({ sessions: [...a.sessions, ...t.sessions], series: [a.series, t.series], clients: CLIENTS });
    cal.endBefore(a.gid, '2026-12-08T16:00');
    cal.addSeries({ summary: 'Session — Aoife Example', startLocal: '2026-12-10T16:00', rrule: 'RRULE:FREQ=WEEKLY' });
    cal.deleteEvent(t.gid);                                                   // 10 more cancellations: over the cap, so held
    const { outcome } = await run(cal, store);
    expect(outcome).toMatchObject({ heldReasons: ['cancellations'] });
    expect(store.changes.filter(c => c.kind === 'interval_changed')).toEqual([]);
    expect(store.series[0]).toMatchObject({ gcal_event_id: a.gid, active: true });
  });

  it('a new event NOT created by Owen\'s own account never reinstates a cancelled session', async () => {
    const cal = new FakeGoogleCalendar();
    cal.setClock('2026-11-10T09:00:00Z');
    const gone = cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-15T16:00' });
    const old = session(AOIFE.id, '2026-12-15T16:00', gone, { status: 'cancelled', cancelled_at: '2026-11-20T10:00:00.000Z' });
    const store = new MemoryFollowStore({ sessions: [old], clients: CLIENTS });
    cal.deleteEvent(gone);
    cal.setClock('2026-12-02T10:00:00Z');
    cal.rawEvent(cal.addOneOff({ summary: 'Session — Aoife Example', startLocal: '2026-12-15T16:00' }))!.creatorSelf = false;
    await run(cal, store);
    expect(store.statusOf(old.id)).toBe('cancelled');
  });

  it('the Google-delete cap trims to what is left of the daily allowance', async () => {
    const cal = new FakeGoogleCalendar();
    cal.setClock('2026-11-10T09:00:00Z');
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    for (const k of [1, 2, 3]) Object.assign(b.sessions[k], { status: 'cancelled', cancelled_at: '2026-12-01T09:00:00.000Z' });
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    for (let k = 0; k < 18; k++) store.changes.push({ id: `g${k}`, kind: 'google_deleted', client_id: AOIFE.id, session_id: null, series_id: null, before: {}, after: {}, applied_at: new Date(NOW.getTime() - 3600_000).toISOString(), undone_at: null });
    const { reasons } = await run(cal, store);
    expect(reasons).toEqual(['deletes']);
    expect(cal.calls.filter(c => c.op === 'delete')).toHaveLength(2);      // 20 - 18
  });
});

describe('a followed move asks for the reminder to be cleared', () => {
  const moved = () => {
    const cal = new FakeGoogleCalendar();
    const b = book(cal, AOIFE, '2026-12-01T16:00', 11);
    const store = new MemoryFollowStore({ sessions: b.sessions, series: [b.series], clients: CLIENTS });
    cal.moveOccurrence(b.gid, '2026-12-08T16:00', '2026-12-10T19:00');
    return { cal, store, id: b.sessions[1].id };
  };
  const was = localDublinToUtcIso('2026-12-08T16:00');
  const now = localDublinToUtcIso('2026-12-10T19:00');

  it('once the move is recorded, and again when it is undone', async () => {
    const { cal, store, id } = moved();
    await run(cal, store);
    expect(store.remindersCleared).toMatchObject([{ id }]);
    await undoFollowedChange(store, store.changes[0].id, NOW);
    expect(store.remindersCleared).toHaveLength(2);
    expect(new Date(store.remindersCleared[1].fromIso).getTime()).toBe(new Date(now).getTime());
    expect(new Date(store.remindersCleared[1].toIso).getTime()).toBe(new Date(was).getTime());
  });

  it('not when the move could not be recorded and was put back', async () => {
    const { cal, store } = moved();
    store.failRecordKinds = ['moved'];
    await run(cal, store);
    expect(store.remindersCleared).toEqual([]);
  });
});
