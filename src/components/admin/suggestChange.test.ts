import { describe, it, expect } from 'vitest';
import { suggestChange } from './suggestChange';
import type { ClientRow, SessionRow } from './types';

// Made-up clients. Winter dates, so Dublin wall-clock = UTC.
const hours = [
  { dayOfWeek: 'Tuesday', opens: '16:00', closes: '20:00' },
  { dayOfWeek: 'Friday', opens: '15:00', closes: '19:00' },
];
const now = new Date('2026-12-01T09:00:00Z');                 // Tue
const knownUntil = new Date('2027-01-25T00:00:00Z');

let n = 0;
const every = (local: string, days: number, count = 4): SessionRow[] =>
  Array.from({ length: count }, (_, i) => {
    const d = new Date(`${local}:00Z`); d.setUTCDate(d.getUTCDate() + days * i);
    return {
      id: `s${n++}`, client_id: 'x', session_date: d.toISOString(), session_format: 'in_person', location: null, fee: 8000,
      status: 'scheduled', payment_status: 'unpaid', stripe_payment_link_url: null, receipt_sent_at: null, notes: null,
    } as SessionRow;
  });
const client = (id: string, name: string, sessions: SessionRow[]): ClientRow => ({
  id, full_name: name, email: `${id}@example.com`, phone: null, date_of_birth: null,
  emergency_contact_name: null, emergency_contact_phone: null, gp_name: null, gp_phone: null,
  session_fee: 8000, status: 'active', created_at: '2026-01-01T00:00:00Z', sessions,
});
const check = (clients: ClientRow[], events: Array<{ start: string; end: string }> = []) => ({
  sessionMinutes: 50, now, knownUntil, events,
  sessions: clients.flatMap(c => c.sessions),
});

describe('suggestChange', () => {
  // Fridays: Ann every 2 weeks at 15:00 from 4 Dec, Ben every 2 weeks at 16:00 from 11 Dec (opposite weeks).
  const ann = () => client('ann', 'Ann Example', every('2026-12-04T15:00', 14));
  const ben = () => client('ben', 'Ben Example', every('2026-12-11T16:00', 14));

  it('moves one fortnightly client into the other’s hour on opposite weeks, freeing an hour every week', () => {
    const clients = [ann(), ben()];
    const s = suggestChange(clients, hours, check(clients));
    expect(s).toMatchObject({
      weekday: 'Friday', freed: '16:00', partner: { name: 'Ann Example' },
      move: { clientId: 'ben', from: '16:00', to: '15:00', startYmd: '2026-12-11' },
    });
  });

  it('suggests nothing when the two clients come on the same weeks', () => {
    const clients = [ann(), client('ben', 'Ben Example', every('2026-12-04T16:00', 14))];
    expect(suggestChange(clients, hours, check(clients))).toBeNull();
  });

  it('suggests nothing for weekly clients', () => {
    const clients = [client('ann', 'Ann Example', every('2026-12-04T15:00', 7)), ben()];
    expect(suggestChange(clients, hours, check(clients))).toBeNull();
  });

  it('suggests nothing when a Google event blocks the new time on one of the moved client’s weeks', () => {
    const clients = [ann(), ben()];
    // Blocks 15:00 on Ben's 25 Dec; moving Ann into 16:00 is then the only option, and 16:00 on 4 Dec is free,
    // but Ann's old 15:00 would still be busy on 25 Dec, so it wouldn't free a weekly hour either.
    const events = [{ start: '2026-12-25T15:00:00Z', end: '2026-12-25T16:00:00Z' }];
    expect(suggestChange(clients, hours, check(clients, events))).toBeNull();
  });

  it('suggests nothing when the calendar can’t be read', () => {
    expect(suggestChange([ann(), ben()], hours, null)).toBeNull();
  });

  it('never suggests a time outside working hours', () => {
    // Both at 18:00 and 19:00 would need 19:00+50min, past the 19:00 close; only 19:00 → 18:00 fits.
    const clients = [
      client('ann', 'Ann Example', every('2026-12-04T18:00', 14)),
      client('ben', 'Ben Example', every('2026-12-11T19:00', 14)),
    ];
    const s = suggestChange(clients, hours, check(clients));
    expect(s?.move).toMatchObject({ clientId: 'ben', from: '19:00', to: '18:00' });
  });

  it('leaves out clients whose work has ended', () => {
    const clients = [{ ...ann(), status: 'completed' }, ben()];
    expect(suggestChange(clients, hours, check(clients))).toBeNull();
  });
});
