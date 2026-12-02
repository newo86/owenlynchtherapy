import { describe, it, expect } from 'vitest';
import { findFreeSlots, checkTime, dayHours, whatsAt, eventsMentioning } from './freeSlots';

// Owen's real working hours (Settings, Nov 2026) and a winter (GMT) week, so
// Dublin wall-clock = UTC and the expectations read plainly.
const hours = [
  { dayOfWeek: 'Monday', opens: '17:00', closes: '20:00' },
  { dayOfWeek: 'Tuesday', opens: '17:00', closes: '20:00' },
  { dayOfWeek: 'Friday', opens: '15:00', closes: '20:00' },
];
const now = new Date('2026-11-19T00:10:00Z'); // Thu
const knownUntil = new Date('2027-01-11T00:00:00Z');
const base = { hours, sessionMinutes: 50, now, knownUntil, days: 14 };

const weekly = (local: string, n = 8) =>
  Array.from({ length: n }, (_, i) => {
    const d = new Date(`${local}:00Z`); d.setUTCDate(d.getUTCDate() + 7 * i);
    return { session_date: d.toISOString(), status: 'scheduled' };
  });
const fortnightly = (local: string, n = 5) =>
  Array.from({ length: n }, (_, i) => {
    const d = new Date(`${local}:00Z`); d.setUTCDate(d.getUTCDate() + 14 * i);
    return { session_date: d.toISOString(), status: 'scheduled' };
  });

describe('findFreeSlots', () => {
  it('lists every hour of an empty calendar as free every week', () => {
    const slots = findFreeSlots({ ...base, sessions: [], events: [] });
    // Fri 20 (5) + Mon 23 (3) + Tue 24 (3) + Fri 27 (5) + Mon 30 (3) + Tue 1 (3)
    expect(slots).toHaveLength(22);
    expect(slots[0]).toMatchObject({ local: '2026-11-20T15:00', cadence: 'weekly' });
    // last start must finish by closing: 19:00 + 50 min ≤ 20:00, never 20:00
    expect(slots.some(s => s.local.endsWith('T20:00'))).toBe(false);
  });

  it('never offers a slot taken by a session', () => {
    const slots = findFreeSlots({ ...base, sessions: weekly('2026-11-20T17:00'), events: [] });
    expect(slots.find(s => s.local === '2026-11-20T17:00')).toBeUndefined();
  });

  it('ignores cancelled sessions', () => {
    const slots = findFreeSlots({ ...base, sessions: [{ session_date: '2026-11-20T17:00:00Z', status: 'cancelled' }], events: [] });
    expect(slots.find(s => s.local === '2026-11-20T17:00')).toBeDefined();
  });

  it('a personal event blocks every slot it overlaps (Personal therapy Mon 17:30–18:30)', () => {
    const slots = findFreeSlots({
      ...base, sessions: [],
      events: [{ start: '2026-11-23T17:30:00Z', end: '2026-11-23T18:30:00Z' }],
    });
    const mon = slots.filter(s => s.local.startsWith('2026-11-23')).map(s => s.local.slice(11));
    expect(mon).toEqual(['19:00']);
  });

  it('all-day items and "free" events never block time', () => {
    const slots = findFreeSlots({
      ...base, sessions: [],
      events: [
        { start: '2026-11-23', end: '2026-11-24', allDay: true },
        { start: '2026-11-23T17:00:00Z', end: '2026-11-23T20:00:00Z', free: true },
      ],
    });
    expect(slots.filter(s => s.local.startsWith('2026-11-23'))).toHaveLength(3);
  });

  it('spots the alternate week of a fortnightly client as "every 2 weeks"', () => {
    // Sam-style: fortnightly Fri 15:00 from 4 Dec; 20 Nov, 4 Dec... taken on
    // the even weeks, so 27 Nov 15:00 is free every 2 weeks.
    const slots = findFreeSlots({ ...base, sessions: fortnightly('2026-12-04T15:00'), events: [] });
    expect(slots.find(s => s.local === '2026-11-27T15:00')?.cadence).toBe('fortnightly');
    // 20 Nov is free, but its fortnight (4 Dec) is taken: a one-off only.
    expect(slots.find(s => s.local === '2026-11-20T15:00')?.cadence).toBe('once');
  });

  it('calls a one-off gap "this date only"', () => {
    const slots = findFreeSlots({
      ...base,
      sessions: [...weekly('2026-11-30T17:00')], // taken every week from 30 Nov
      events: [],
    });
    expect(slots.find(s => s.local === '2026-11-23T17:00')?.cadence).toBe('once');
  });

  it('never assumes weeks beyond the known calendar are free', () => {
    const slots = findFreeSlots({ ...base, knownUntil: new Date('2026-12-05T00:00:00Z'), sessions: [], events: [] });
    // Fri 20 Nov: +3 weeks (11 Dec) is past knownUntil, so not "weekly"
    expect(slots.find(s => s.local === '2026-11-20T15:00')?.cadence).toBe('once');
  });

  it('skips slots already started today', () => {
    const slots = findFreeSlots({ ...base, now: new Date('2026-11-20T16:30:00Z'), sessions: [], events: [] });
    expect(slots[0].local).toBe('2026-11-20T17:00');
  });

  it('handles summer time: 17:00 Dublin in July is 16:00 UTC', () => {
    const slots = findFreeSlots({
      ...base, now: new Date('2027-07-05T08:00:00Z'), knownUntil: new Date('2027-09-01T00:00:00Z'),
      sessions: [{ session_date: '2027-07-05T16:00:00Z', status: 'scheduled' }], events: [],
    });
    const mon = slots.filter(s => s.local.startsWith('2027-07-05')).map(s => s.local.slice(11));
    expect(mon).toEqual(['18:00', '19:00']);
  });
});

describe('checkTime (Other time, e.g. a lunchtime one-off)', () => {
  const input = { sessionMinutes: 50, now, knownUntil, events: [], sessions: weekly('2026-11-24T16:00') };
  it('accepts a free time outside working hours', () => {
    expect(checkTime('2026-11-25T13:00', input)).toBe('weekly');
  });
  it('rejects a time that clashes with a session', () => {
    expect(checkTime('2026-11-24T16:30', input)).toBeNull();
  });
  it('rejects a time in the past', () => {
    expect(checkTime('2026-11-18T13:00', input)).toBeNull();
  });
});

describe('dayHours', () => {
  // Fri 11 Dec 2026 (GMT): every hour busy, one by a Google event for the same client.
  const day = '2026-12-11';
  const input = {
    hours, sessionMinutes: 50, now, knownUntil,
    sessions: [15, 16, 18, 19].map(h => ({ session_date: `${day}T${h}:00:00Z`, status: 'scheduled', name: 'Jake' })),
    events: [{ start: `${day}T17:00:00Z`, end: `${day}T17:50:00Z`, title: 'Ronan online' }],
  };
  it('shows every working hour, taken ones with what is there', () => {
    const r = dayHours(day, input);
    expect(r.working).toBe(true);
    expect(r.hours.map(h => h.local.slice(11))).toEqual(['15:00', '16:00', '17:00', '18:00', '19:00']);
    expect(r.hours.every(h => !h.free)).toBe(true);
    expect(r.hours[1].what).toBe('Jake');
    expect(r.hours[2].what).toBe('Ronan online (Google)');
  });
  it('lets free hours through, ignores free/all-day events and cancelled sessions', () => {
    const r = dayHours(day, {
      ...input,
      sessions: [{ session_date: `${day}T15:00:00Z`, status: 'cancelled', name: 'Jake' }],
      events: [{ start: `${day}T16:00:00Z`, end: `${day}T17:00:00Z`, free: true, title: 'x' }, { start: `${day}T00:00:00Z`, end: `${day}T23:59:00Z`, allDay: true, title: 'Day off' }],
    });
    expect(r.hours.every(h => h.free)).toBe(true);
  });
  it('says a non-working day is not working', () => {
    expect(dayHours('2026-12-12', input)).toEqual({ working: false, hours: [] });
  });
  it('leaves out hours already passed', () => {
    const r = dayHours('2026-11-20', { ...input, sessions: [], events: [], now: new Date('2026-11-20T16:30:00Z') });
    expect(r.hours.map(h => h.local.slice(11))).toEqual(['17:00', '18:00', '19:00']);
  });
});

describe('whatsAt / eventsMentioning', () => {
  const ev = [{ start: '2026-12-11T17:00:00Z', end: '2026-12-11T17:50:00Z', title: 'Ronan online' }];
  it('names a clash, and nothing when clear', () => {
    const i = { hours, sessionMinutes: 50, now, knownUntil, sessions: [], events: ev };
    expect(whatsAt('2026-12-11T17:00', i)).toBe('Ronan online (Google)');
    expect(whatsAt('2026-12-11T18:00', i)).toBeUndefined();
  });
  it('finds events mentioning a first name that day, case-insensitively', () => {
    expect(eventsMentioning('2026-12-11', 'ronan', ev)).toEqual([{ title: 'Ronan online', time: '17:00' }]);
    expect(eventsMentioning('2026-12-04', 'Ronan', ev)).toEqual([]);
    expect(eventsMentioning('2026-12-11', 'Aoife', ev)).toEqual([]);
  });
});

describe('eventsMentioning with linked sessions', () => {
  const evs = [
    { id: 'abc_20261211T160000Z', start: '2026-12-11T16:00:00Z', end: '2026-12-11T16:50:00Z', title: 'Session \u2014 Aoife Example' },
    { id: 'xyz', start: '2026-12-11T17:00:00Z', end: '2026-12-11T17:50:00Z', title: 'Aoife online' },
  ];
  it('gives no hint for an event linked to a session (exact id or same series)', () => {
    expect(eventsMentioning('2026-12-11', 'Aoife', evs, new Set(['abc_20261211T160000Z']))).toEqual([{ title: 'Aoife online', time: '17:00' }]);
    expect(eventsMentioning('2026-12-11', 'Aoife', evs, new Set(['abc']))).toEqual([{ title: 'Aoife online', time: '17:00' }]);
  });
  it('still hints for an unlinked event', () => {
    expect(eventsMentioning('2026-12-11', 'Aoife', evs)).toHaveLength(2);
    expect(eventsMentioning('2026-12-11', 'Aoife', evs, new Set(['other']))).toHaveLength(2);
  });
});

describe('public holidays', () => {
  it('never offers a free time on an Irish public holiday', () => {
    // Fri 25 Dec 2026 is Christmas Day; Tue 22 Dec and Fri 18 Dec are ordinary.
    const slots = findFreeSlots({
      hours, sessionMinutes: 50, now: new Date('2026-12-15T00:10:00Z'), knownUntil: new Date('2027-03-01T00:00:00Z'),
      days: 14, sessions: [], events: [],
    });
    expect(slots.some(s => s.local.startsWith('2026-12-25'))).toBe(false);
    expect(slots.some(s => s.local.startsWith('2026-12-22'))).toBe(true);
    expect(slots.some(s => s.local.startsWith('2026-12-18'))).toBe(true);
  });
});
