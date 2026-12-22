import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// Made-up clients only. The daily run against an in-memory database: nobody is
// emailed twice, moved sessions are reminded again, and failures are reported.
const db = await vi.hoisted(async () => new (await import('@/lib/testing/reminderMemoryDb')).ReminderMemoryDb());
const mail = vi.hoisted(() => ({
  sent: [] as Array<{ to: string; subject: string; html: string; key?: string }>,
  /** Recipient -> error name to return instead of sending. */
  fail: new Map<string, string>(),
}));
vi.mock('@/lib/supabase', () => ({ dbError: String, supabaseAdmin: db }));
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null, bearerMatches: () => true }));
vi.mock('@/lib/resend', () => ({
  getResend: () => ({ emails: { send: async (m: { to: string; subject: string; html: string }, o?: { idempotencyKey?: string }) => {
    const name = mail.fail.get(m.to);
    if (name) return { data: null, error: { name, message: 'made-up' } };
    mail.sent.push({ ...m, key: o?.idempotencyKey });
    return { data: { id: 'x' }, error: null };
  } } }),
}));
vi.mock('@/lib/googleOAuth', () => ({ getAuthorizedClient: async () => ({}) }));
vi.mock('@/lib/calendarSync', () => ({
  reconcileCalendar: async () => ({ events: [], truncated: false, linked: 0 }),
  buildCalendarPresence: () => null,
  partitionByCalendarPresence: (rows: unknown[]) => ({ onCalendar: rows, ghosts: [] }),
}));
vi.mock('@/lib/reminderOptOut', () => ({ reminderOptOutUrl: () => 'https://example.com/optout' }));

import { GET } from './route';
import { CONTACT_EMAIL } from '@/lib/emailTemplates';
import { sendSessionReminder } from '@/lib/sendSessionReminder';
import { moveReminderDay } from '@/lib/reminderReset';

const A = 'aoife@example.com';
const B = 'test.client@example.com';
const run = async (at: string, backup = false) => {
  vi.setSystemTime(new Date(at));
  return (await GET(new NextRequest(`http://localhost/api/admin/reminders/run${backup ? '?backup=1' : ''}`))).json();
};
const toClient = (to: string) => mail.sent.filter(m => m.to === to);
const alerts = () => mail.sent.filter(m => m.to === CONTACT_EMAIL);
const session = (id: string, client_id: string) => ({
  id, client_id, status: 'scheduled', session_format: 'in_person', format_confirmed: true,
  payment_status: 'unpaid', gcal_event_id: null, session_date: '2026-12-08T16:00:00Z',
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  process.env.EMAILS_ENABLED = 'true';
  mail.sent = []; mail.fail.clear();
  db.reset({
    sessions: [session('s1', 'c1'), session('s2', 'c2')],
    clients: [
      { id: 'c1', full_name: 'Aoife Example', email: A, status: 'active' },
      { id: 'c2', full_name: 'Test Client', email: B, status: 'active' },
    ],
    session_reminders: [], reminder_runs: [],
  });
});
afterEach(() => vi.useRealTimers());

describe('the daily reminder run', () => {
  it('run twice on one day sends once each, keyed by session and Dublin date', async () => {
    await run('2026-12-08T06:00:00Z');
    await run('2026-12-08T06:05:00Z');
    await run('2026-12-08T06:30:00Z', true);
    expect(toClient(A)).toHaveLength(1);
    expect(toClient(B)).toHaveLength(1);
    expect(toClient(A)[0].key).toBe('session-reminder/s1/2026-12-08');
    expect(alerts()).toHaveLength(0);
  });

  it('reminded, moved, then reminded once on the new day', async () => {
    await run('2026-12-08T06:00:00Z');
    const to = '2026-12-15T16:00:00Z';
    db.rows('sessions')[0].session_date = to;
    await moveReminderDay('s1', '2026-12-08T16:00:00Z', to, new Date('2026-12-08T09:00:00Z'));
    await run('2026-12-15T06:00:00Z');
    await run('2026-12-15T06:30:00Z', true);
    expect(toClient(A)).toHaveLength(2);
    expect(toClient(A)[1].key).toBe('session-reminder/s1/2026-12-15');
    expect(toClient(B)).toHaveLength(1);
  });

  it('a partial failure: the alert gives counts, and the backup sends only to the failed one', async () => {
    mail.fail.set(B, 'application_error');
    await run('2026-12-08T06:00:00Z');
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].subject).toBe("Heads-up: 1 of today's reminders failed, 1 sent");
    expect(alerts()[0].html).toContain("Please don't send any by hand yet");
    expect(alerts()[0].html).toContain('must not be sent another');
    expect(alerts()[0].html).not.toContain('No client received');

    mail.fail.clear();
    const res = await run('2026-12-08T06:30:00Z', true);
    expect(res.sent).toBe(1);
    expect(toClient(A)).toHaveLength(1);
    expect(toClient(B)).toHaveLength(1);
    expect(alerts()).toHaveLength(1);
  });

  it('when the backup fails too, it says to send by hand', async () => {
    mail.fail.set(B, 'application_error');
    await run('2026-12-08T06:00:00Z');
    await run('2026-12-08T06:30:00Z', true);
    expect(alerts()).toHaveLength(2);
    expect(alerts()[1].subject).toBe("Heads-up: 1 of today's reminders failed on the second try");
    expect(alerts()[1].html).toContain('Before it, 1 reminder may already have gone out today.');
    expect(alerts()[1].html).toContain('no further automatic try');
    expect(toClient(A)).toHaveLength(1);
  });

  it('a key already used with other content is not retried', async () => {
    mail.fail.set(B, 'invalid_idempotent_request');
    await run('2026-12-08T06:00:00Z');
    expect(alerts()[0].html).toContain("can't tell whether the email reached the client");
    expect(alerts()[0].html).not.toContain('A second automatic try');
    mail.fail.clear();
    await run('2026-12-08T06:30:00Z', true);
    expect(toClient(B)).toHaveLength(0);
  });

  // The reviewer's case: a hand-sent reminder, a move, and the phone's Undo.
  it.each([['sent by hand the night before', '2026-12-07T20:00:00Z'], ['sent this morning', '2026-12-08T05:50:00Z']])(
    '%s, moved away and back: not reminded again', async (_n, at) => {
      const [tue, thu] = ['2026-12-08T16:00:00Z', '2026-12-10T16:00:00Z'];
      vi.setSystemTime(new Date(at));
      expect((await sendSessionReminder('s1')).success).toBe(true);
      await moveReminderDay('s1', tue, thu, new Date(Date.parse(at) + 60_000));
      await moveReminderDay('s1', thu, tue, new Date(Date.parse(at) + 65_000));
      expect((await sendSessionReminder('s1')).error).toBe('Reminder already sent');
      await run('2026-12-08T06:00:00Z');
      await run('2026-12-08T06:30:00Z', true);
      expect(toClient(A)).toHaveLength(1);
    });

  it('a move back whose bookkeeping failed half way still sends nothing', async () => {
    db.rows('session_reminders').push({ id: 'r', session_id: 's1', reminder_type: 'email:2026-12-08', sent_at: '2026-12-07T20:00:00Z' });
    await run('2026-12-08T06:00:00Z');
    expect(toClient(A)).toHaveLength(0);
    expect(toClient(B)).toHaveLength(1);
  });

  // Changes landing between reading the session and claiming its reminder.
  it.each([
    ['moved to another day', () => { db.rows('sessions')[0].session_date = '2026-12-15T16:00:00Z'; }, 0],
    ['cancelled', () => { db.rows('sessions')[0].status = 'cancelled'; }, 0],
    ['given a new time today', () => { db.rows('sessions')[0].session_date = '2026-12-08T18:00:00Z'; }, 1],
    ['reminded, away and back', () => { db.rows('session_reminders').push({ id: 'old', session_id: 's1', reminder_type: 'email:2026-12-08', sent_at: '2026-12-06T10:00:00Z' }); }, 0],
  ])('%s at the last moment: no wrong email, and no claim left behind', async (_n, change, afterBackup) => {
    let done = false;
    db.beforeInsert = (table, row) => { if (!done && table === 'session_reminders' && row.session_id === 's1') { done = true; change(); } };
    await run('2026-12-08T06:00:00Z');
    expect(toClient(A)).toHaveLength(0);
    expect(db.rows('session_reminders').filter(r => r.session_id === 's1' && r.reminder_type === 'email')).toHaveLength(0);
    await run('2026-12-08T06:30:00Z', true);
    expect(toClient(A)).toHaveLength(afterBackup);
  });

  it('a hand send carries the same key; only a confirmed repeat does not', async () => {
    vi.setSystemTime(new Date('2026-12-08T05:00:00Z'));
    await sendSessionReminder('s1');
    await sendSessionReminder('s1', { force: true });
    expect(toClient(A).map(m => m.key)).toEqual(['session-reminder/s1/2026-12-08', undefined]);
  });

  it('a claim that cannot be released is reported as not retried', async () => {
    mail.fail.set(B, 'application_error');
    db.failing.add('session_reminders.delete');
    await run('2026-12-08T06:00:00Z');
    expect(alerts()[0].html).toContain("won't be retried");
    expect(alerts()[0].html).not.toContain('A second automatic try');
  });

  it('a clean run earlier in the day does not cancel the retry', async () => {
    db.rows('reminder_runs').push({ id: 'x', outcome: 'completed', ran_at: '2026-12-08T05:00:00Z' });
    mail.fail.set(B, 'application_error');
    await run('2026-12-08T06:00:00Z');
    mail.fail.clear();
    await run('2026-12-08T06:30:00Z', true);
    expect(toClient(B)).toHaveLength(1);
  });

  it('a main run killed after sending: the backup never says nobody was reminded', async () => {
    await run('2026-12-08T06:00:00Z');
    db.tables.reminder_runs = []; // killed before it could log
    db.failing.add('sessions.select');
    await run('2026-12-08T06:30:00Z', true);
    expect(alerts()[0].html).toContain('2 reminders may already have gone out today');
  });

  it('emails Owen when the sessions query fails', async () => {
    db.failing.add('sessions.select');
    await run('2026-12-08T06:00:00Z');
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].subject).toBe("Heads-up: today's session reminders couldn't run");
  });

  it('a backup that stops after a partial run does not claim nobody was reminded', async () => {
    mail.fail.set(B, 'application_error');
    await run('2026-12-08T06:00:00Z');
    db.failing.add('sessions.select');
    await run('2026-12-08T06:30:00Z', true);
    expect(alerts()[1].html).toContain('1 reminder may already have gone out today');
    expect(alerts()[1].html).not.toContain('No client received');
  });
});
