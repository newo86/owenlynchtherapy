import { describe, it, expect, vi, beforeEach } from 'vitest';

// Made-up data only. Moving a session to another Dublin day lets the new day be
// reminded; a new time on the same day does not.
const db = await vi.hoisted(async () => new (await import('./testing/reminderMemoryDb')).ReminderMemoryDb());
vi.mock('@/lib/supabase', () => ({ dbError: (e: unknown) => e, supabaseAdmin: db }));

import { moveReminderDay } from './reminderReset';
import { supabaseFollowStore } from './followGoogleStore';
import { applyDriftChoice } from './calendarFix';
import type { DriftItem } from './calendarDrift';
import type { CalLike } from './googleSessionEvents';

const SENT = '2026-12-08T06:00:00Z';
/** Does the session count as reminded for the day it is on? */
const reminded = () => db.rows('session_reminders').some(r => r.reminder_type === 'email');
const types = () => db.rows('session_reminders').map(r => r.reminder_type).sort();
const clear = (from: string, to: string, started = new Date('2026-12-08T10:00:00Z')) => moveReminderDay('s1', from, to, started);
const seed = (sent_at = SENT) => db.reset({
  session_reminders: [{ id: 'r1', session_id: 's1', reminder_type: 'email', sent_at }],
  sessions: [{ id: 's1', client_id: 'c1', status: 'scheduled', payment_status: 'unpaid', gcal_event_id: 'e1', session_date: '2026-12-08T16:00:00Z', deleted_at: null }],
  clients: [{ id: 'c1', full_name: 'Aoife Example' }],
});
beforeEach(() => seed());

describe('moveReminderDay', () => {
  it('clears when the Dublin day changes', async () => {
    await clear('2026-12-08T16:00:00Z', '2026-12-15T16:00:00Z');
    expect(reminded()).toBe(false);
  });

  it('keeps it for a new time on the same day', async () => {
    await clear('2026-12-08T16:00:00Z', '2026-12-08T19:00:00Z');
    expect(reminded()).toBe(true);
  });

  // Ireland is on UTC+1 from 29 March 2026 to 25 October 2026.
  it('uses the Dublin day, not the UTC day, in summer time', async () => {
    seed('2026-06-01T06:00:00Z');
    const now = new Date('2026-06-02T10:00:00Z');
    await clear('2026-06-09T22:30:00Z', '2026-06-09T12:00:00Z', now); // both 9 June in Dublin
    expect(reminded()).toBe(true);
    await clear('2026-06-09T12:00:00Z', '2026-06-09T23:30:00Z', now); // same UTC day, 10 June in Dublin
    expect(reminded()).toBe(false);
  });

  it('handles the night the clocks go back', async () => {
    seed('2026-10-20T06:00:00Z');
    const now = new Date('2026-10-21T10:00:00Z');
    await clear('2026-10-24T23:30:00Z', '2026-10-25T23:30:00Z', now); // both 25 October in Dublin
    expect(reminded()).toBe(true);
  });

  it('keeps a claim made after the move began', async () => {
    seed('2026-12-08T10:00:05Z');
    await clear('2026-12-08T16:00:00Z', '2026-12-15T16:00:00Z');
    expect(reminded()).toBe(true);
  });

  it('keeps it when the client already had an email on the new day', async () => {
    seed('2026-12-08T06:00:00Z'); // sent by hand today for next week's session
    await clear('2026-12-15T16:00:00Z', '2026-12-08T18:00:00Z');
    expect(reminded()).toBe(true);
  });

  it('moving away and back finds the first reminder again', async () => {
    const [tue, thu] = ['2026-12-08T16:00:00Z', '2026-12-10T16:00:00Z'];
    await clear(tue, thu);
    expect(types()).toEqual(['email:2026-12-08']);
    await clear(thu, tue);
    expect(types()).toEqual(['email']);
    expect(db.rows('session_reminders')[0].sent_at).toBe(SENT);
  });

  it('reminded on both days, then moved between them: each day keeps its own', async () => {
    const [tue, thu] = ['2026-12-08T16:00:00Z', '2026-12-10T16:00:00Z'];
    await clear(tue, thu);
    db.rows('session_reminders').push({ id: 'r2', session_id: 's1', reminder_type: 'email', sent_at: '2026-12-10T06:00:00Z' });
    await clear(thu, tue, new Date('2026-12-10T10:00:00Z'));
    expect(types()).toEqual(['email', 'email:2026-12-10']);
    await clear(tue, thu, new Date('2026-12-10T10:05:00Z'));
    expect(types()).toEqual(['email', 'email:2026-12-08']);
  });

  it('emailed today about next week, moved to today and back: next week still counts', async () => {
    seed('2026-12-08T06:00:00Z');
    await clear('2026-12-15T16:00:00Z', '2026-12-08T18:00:00Z');
    await clear('2026-12-08T18:00:00Z', '2026-12-15T16:00:00Z');
    expect(types()).toEqual(['email', 'email:2026-12-08']);
  });

  it('a failed write does not throw', async () => {
    db.failing.add('session_reminders.update');
    await expect(clear('2026-12-08T16:00:00Z', '2026-12-15T16:00:00Z')).resolves.toBeUndefined();
    expect(reminded()).toBe(true);
  });
});

describe('the other places a date is written', () => {
  const item = { kind: 'moved_in_google', sessionId: 's1', clientId: 'c1', eventId: 'e1', googleStart: '2026-12-15T16:00:00Z' } as unknown as DriftItem;

  it("keep_google clears after the move, and not when the move doesn't land", async () => {
    db.beforeUpdate = () => { db.rows('sessions')[0].status = 'cancelled'; };
    expect((await applyDriftChoice({} as CalLike, item, 'keep_google')).ok).toBe(false);
    expect(reminded()).toBe(true);
    seed();
    expect((await applyDriftChoice({} as CalLike, item, 'keep_google')).ok).toBe(true);
    expect(reminded()).toBe(false);
  });

  it('the follower store clears with the same rule', async () => {
    await supabaseFollowStore.clearMovedReminder('s1', '2026-12-08T16:00:00Z', '2026-12-15T16:00:00Z', new Date('2026-12-08T10:00:00Z'));
    expect(reminded()).toBe(false);
  });
});
