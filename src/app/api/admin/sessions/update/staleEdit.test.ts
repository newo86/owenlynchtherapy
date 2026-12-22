import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// Made-up data only. A session editor left open must not undo newer changes.
const db = await vi.hoisted(async () => new (await import('@/lib/testing/reminderMemoryDb')).ReminderMemoryDb());
const google = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('@/lib/supabase', () => ({ dbError: String, supabaseAdmin: db }));
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/googleSessionEvents', () => ({
  moveSessionEvent: async () => { google.calls.push('move'); return { ok: true }; },
  removeSessionEvent: async () => { google.calls.push('remove'); return { ok: true }; },
  addSessionEvent: async () => { google.calls.push('add'); return { ok: true }; },
}));

import { POST } from './route';
import { sessionEditChanges, type EditForm, type EditOpened } from '@/components/admin/sessionEditDiff';

const OPENED: EditOpened = {
  session_date: '2026-12-08T16:00:00+00:00', fee: 8000, status: 'scheduled', payment_status: 'unpaid',
  format: 'in_person', formatConfirmed: true, notes: '',
};
const FORM: EditForm = {
  date: '2026-12-08', time: '16:00', fee: '80', status: 'scheduled', payment: 'unpaid',
  format: 'in_person', formatPicked: false, applyFormatToAll: false, notes: '',
};
const save = (form: Partial<EditForm>) => POST(new NextRequest('http://localhost/api/admin/sessions/update', {
  method: 'POST',
  body: JSON.stringify({ session_id: 's1', client_id: 'c1', ...sessionEditChanges(OPENED, { ...FORM, ...form }).body }),
}));
const row = () => db.rows('sessions')[0];

beforeEach(() => {
  google.calls = [];
  db.reset({
    sessions: [{ id: 's1', client_id: 'c1', status: 'scheduled', payment_status: 'unpaid', fee: 8000, session_format: 'in_person', format_confirmed: true,
      location: 'Old place', notes: null, gcal_event_id: 'e1', session_date: '2026-12-08T16:00:00Z' }],
    clients: [{ id: 'c1', full_name: 'Test Client' }],
    session_reminders: [{ id: 'r1', session_id: 's1', reminder_type: 'email', sent_at: '2026-12-01T06:00:00Z' }],
    payments: [],
  });
});

describe('a notes-only save from a stale editor', () => {
  it.each([
    ['a payment', { payment_status: 'paid' }],
    ['a move', { session_date: '2026-12-15T17:00:00Z' }],
    ['a cancellation', { status: 'cancelled' }],
    ['a new fee', { fee: 9000 }],
  ])('keeps %s made meanwhile', async (_name, newer) => {
    Object.assign(row(), newer);
    expect((await save({ notes: 'Test note' })).status).toBe(200);
    expect(row()).toMatchObject({ ...newer, notes: 'Test note' });
    expect(google.calls).toEqual([]);
  });
});

describe('notes', () => {
  it('newer notes are not overwritten by an old window', async () => {
    row().notes = 'Newer test note';
    expect((await save({ notes: 'Old test note' })).status).toBe(409);
    expect(row().notes).toBe('Newer test note');
  });
});

describe('a guarded change', () => {
  it('a stale fee edit is refused with nothing written and no Google call', async () => {
    row().payment_status = 'paid';
    const res = await save({ fee: '90', notes: 'Test note' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('Not saved. This session changed since you opened it. Close it and open it again to see the latest.');
    expect(row()).toMatchObject({ fee: 8000, notes: null });
    expect(google.calls).toEqual([]);
  });

  it('a change landing between the read and the write is refused too', async () => {
    db.beforeUpdate = () => { row().status = 'cancelled'; };
    const res = await save({ time: '17:00' });
    expect(res.status).toBe(409);
    expect(row().session_date).toBe('2026-12-08T16:00:00Z');
    expect(google.calls).toEqual([]);
    expect(db.rows('session_reminders')).toHaveLength(1);
  });

  it('a payment refused as stale leaves the ledger and client alone', async () => {
    row().fee = 9000;
    expect((await save({ payment: 'paid' })).status).toBe(409);
    expect(db.rows('payments')).toHaveLength(0);
  });

  it('the same instant written another way is not a change', async () => {
    expect((await save({ fee: '90' })).status).toBe(200);
    expect(row().fee).toBe(9000);
  });

  it('a move to another day sets the reminder aside and takes the new venue; a new time keeps it', async () => {
    expect((await save({ time: '18:00' })).status).toBe(200);
    expect(db.rows('session_reminders')).toHaveLength(1);
    row().session_date = OPENED.session_date;
    expect((await save({ date: '2026-12-11' })).status).toBe(200);
    expect(db.rows('session_reminders').map(r => r.reminder_type)).toEqual(['email:2026-12-08']);
    expect(row().location).not.toBe('Old place');
  });

  it('a move whose write fails keeps the reminder', async () => {
    db.failing.add('sessions.update');
    expect((await save({ date: '2026-12-11' })).status).toBe(500);
    expect(db.rows('session_reminders')).toHaveLength(1);
  });
});
