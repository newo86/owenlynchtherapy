import { describe, it, expect } from 'vitest';
import { cancelSentence, clampSwipe, firstFittingSlot, bookedAhead, nextScheduled, repeatClashes, repeatFor, settlesOpen, usualRepeat, startSlotFor, clashMessage, clashParts, slotAfterDateChange } from './phoneHelpers';
import type { FreeSlot } from '../freeSlots';
import type { ClientRow, SessionRow } from '../types';

const s = (id: string, iso: string, o: Partial<SessionRow> = {}): SessionRow => ({
  id, client_id: 'c1', session_date: iso, session_format: 'in_person', location: null, fee: 8000, status: 'scheduled',
  payment_status: 'unpaid', stripe_payment_link_url: null, receipt_sent_at: null, notes: null, ...o,
});
const client = (sessions: SessionRow[]): ClientRow => ({
  id: 'c1', full_name: 'Aoife Example', email: 'aoife@example.com', phone: null, date_of_birth: null,
  emergency_contact_name: null, emergency_contact_phone: null, gp_name: null, gp_phone: null,
  session_fee: 8000, status: 'active', created_at: '2026-01-01T00:00:00Z', sessions,
});
const slot = (cadence: FreeSlot['cadence']): FreeSlot => ({ local: '2026-12-08T18:00', startMs: 0, cadence });

describe('cancelSentence', () => {
  it('names the client by first name and the day, and says the others stay', () => {
    expect(cancelSentence({ full_name: 'Aoife Example' }, { session_date: '2026-12-01T16:00:00Z' }))
      .toBe('Cancel Aoife’s Tue 1 Dec session? Their other sessions stay.');
  });
});

describe('swipe', () => {
  it('settles open past a third of the actions, otherwise closed', () => {
    expect(settlesOpen(-120, 304)).toBe(true);
    expect(settlesOpen(-60, 304)).toBe(false);
    expect(settlesOpen(10, 304)).toBe(false);
  });
  it('never drags right of closed, and only a little past fully open', () => {
    expect(clampSwipe(40, 304)).toBe(0);
    expect(clampSwipe(-900, 304)).toBe(-324);
  });
});

describe('booking rules', () => {
  it('usualRepeat reads weekly or fortnightly from the last two sessions', () => {
    expect(usualRepeat(client([s('a', '2026-12-01T16:00:00Z'), s('b', '2026-12-08T16:00:00Z')]))).toBe('weekly');
    expect(usualRepeat(client([s('a', '2026-12-01T16:00:00Z'), s('b', '2026-12-15T16:00:00Z')]))).toBe('biweekly');
    expect(usualRepeat(client([]))).toBe('weekly');
  });
  it('a time free only once books once; free every 2 weeks books fortnightly', () => {
    expect(repeatFor(slot('once'), 'weekly')).toBe('once');
    expect(repeatFor(slot('fortnightly'), 'weekly')).toBe('biweekly');
    expect(repeatFor(slot('weekly'), 'biweekly')).toBe('biweekly');
  });
  it('warns when the repeat would clash', () => {
    expect(repeatClashes(slot('fortnightly'), 'weekly')).toBe(true);
    expect(repeatClashes(slot('once'), 'biweekly')).toBe(true);
    expect(repeatClashes(slot('weekly'), 'weekly')).toBe(false);
    expect(repeatClashes(undefined, 'weekly')).toBe(false);
  });
  it('nextScheduled skips cancelled and past sessions', () => {
    const c = client([
      s('past', '2026-11-20T16:00:00Z', { status: 'attended' }),
      s('cx', '2026-12-01T16:00:00Z', { status: 'cancelled' }),
      s('next', '2026-12-04T15:00:00Z'),
    ]);
    expect(nextScheduled(c, new Date('2026-11-28T10:00:00Z'))?.id).toBe('next');
  });
});

describe('no silent default time', () => {
  const slots: FreeSlot[] = [{ local: '2026-12-04T17:00', startMs: 1, cadence: 'weekly' }];
  it('preselects nothing unless a time was passed', () => {
    expect(startSlotFor(undefined, slots)).toBeUndefined();
  });
  it('uses the passed time, from the free list or as given', () => {
    expect(startSlotFor('2026-12-04T17:00', slots)).toBe(slots[0]);
    expect(startSlotFor('2026-12-11T16:00', slots)).toMatchObject({ local: '2026-12-11T16:00', cadence: 'once' });
  });
});

describe('clashMessage', () => {
  it('names a Google event, a client, or falls back', () => {
    expect(clashMessage('Ronan online (Google)')).toBe('That time clashes with \u201CRonan online\u201D in your Google Calendar.');
    expect(clashMessage('Jake')).toBe('That time clashes with Jake\u2019s session.');
    expect(clashMessage('A session')).toBe('That time clashes with another session.');
    expect(clashMessage(undefined)).toContain('clashes with something');
  });
});

describe('slotAfterDateChange', () => {
  const slot = { local: '2026-12-15T19:00' };
  it('clears a time that is not on the new date', () => {
    expect(slotAfterDateChange(slot, '2026-12-11')).toBeUndefined();
  });
  it('keeps a time on the new date, or when the date is cleared', () => {
    expect(slotAfterDateChange(slot, '2026-12-15')).toBe(slot);
    expect(slotAfterDateChange(slot, '')).toBe(slot);
    expect(slotAfterDateChange(undefined, '2026-12-15')).toBeUndefined();
  });
});

describe('clashParts', () => {
  it('separates the name so it can be blurred', () => {
    expect(clashParts('Jake')).toEqual({ before: 'That time clashes with ', name: 'Jake', after: '\u2019s session.' });
    expect(clashParts('Ronan online (Google)').name).toBe('Ronan online');
    expect(clashParts('A session').name).toBeUndefined();
  });
});

describe('firstFittingSlot', () => {
  const slot = (local: string, cadence: FreeSlot['cadence']): FreeSlot => ({ local, startMs: 0, cadence });
  const list = [slot('2026-12-01T17:00', 'once'), slot('2026-12-01T18:00', 'fortnightly'), slot('2026-12-04T15:00', 'weekly')];
  it('a weekly client gets the first time free every week', () => {
    expect(firstFittingSlot(list, 'weekly')?.local).toBe('2026-12-04T15:00');
  });
  it('a fortnightly client gets the first time free every 2 weeks', () => {
    expect(firstFittingSlot(list, 'biweekly')?.local).toBe('2026-12-01T18:00');
  });
  it('once fits any time; nothing fitting gives null', () => {
    expect(firstFittingSlot(list, 'once')?.local).toBe('2026-12-01T17:00');
    expect(firstFittingSlot([slot('2026-12-01T17:00', 'once')], 'weekly')).toBeNull();
  });
});

describe('bookedAhead', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  it('is null when nothing is booked ahead', () => {
    expect(bookedAhead(client([s('a', '2026-11-24T16:00:00Z')]), now)).toBeNull();
  });
  it('reads the weekly rhythm and the next date', () => {
    const c = client([s('a', '2026-12-08T16:00:00Z'), s('b', '2026-12-15T16:00:00Z')]);
    expect(bookedAhead(c, now)).toEqual({ next: '2026-12-08T16:00:00Z', repeat: 'weekly' });
  });
  it('reads fortnightly, and a single session as once', () => {
    expect(bookedAhead(client([s('a', '2026-12-08T16:00:00Z'), s('b', '2026-12-22T16:00:00Z')]), now)?.repeat).toBe('biweekly');
    expect(bookedAhead(client([s('a', '2026-12-08T16:00:00Z')]), now)?.repeat).toBe('once');
  });
});
