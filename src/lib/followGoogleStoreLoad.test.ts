import { describe, it, expect, vi, beforeEach } from 'vitest';

// The real loadInput against a database fake that, like Postgres, only returns
// the columns a select names and fails on a column that does not exist: so a
// read that forgets updated_at (the bug that stopped every move) is caught.
// Made-up data only.

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  columns: {} as Record<string, string[]>,
  fail: null as { table: string; col: string; code: string } | null,
}));

vi.mock('@/lib/supabase', () => ({
  dbError: (e: { message?: string }) => ({ message: e?.message }),
  supabaseAdmin: {
    from(table: string) {
      const preds: Array<(r: Row) => boolean> = [];
      let cols = '*';
      let lim = Infinity;
      const q: Record<string, unknown> = {
        select(c: string) { cols = c; return q; },
        eq(k: string, v: unknown) { preds.push(r => r[k] === v); return q; },
        gt(k: string, v: string) { preds.push(r => String(r[k]) > v); return q; },
        gte(k: string, v: string) { preds.push(r => String(r[k]) >= v); return q; },
        lt(k: string, v: string) { preds.push(r => String(r[k]) < v); return q; },
        is(k: string, v: unknown) { preds.push(r => (r[k] ?? null) === v); return q; },
        not(k: string, op: string, v: unknown) { preds.push(r => op === 'is' ? (r[k] ?? null) !== v : true); return q; },
        in(k: string, vs: unknown[]) { preds.push(r => vs.includes(r[k])); return q; },
        order() { return q; },
        limit(n: number) { lim = n; return q; },
        then(res: (v: unknown) => unknown) {
          const names = cols === '*' ? null : cols.split(',').map(c => c.trim()).filter(Boolean);
          const known = db.columns[table];
          const bad = names?.find(n => known && !known.includes(n));
          if (db.fail && db.fail.table === table && names?.includes(db.fail.col)) return res({ data: null, error: { code: db.fail.code, message: `failed: ${db.fail.col}` } });
          if (bad) return res({ data: null, error: { code: '42703', message: `column ${table}.${bad} does not exist` } });
          const rows = (db.tables[table] ?? []).filter(r => preds.every(p => p(r))).slice(0, lim)
            .map(r => (names ? Object.fromEntries(names.map(n => [n, r[n]])) : { ...r }));
          return res({ data: rows, error: null });
        },
      };
      return q;
    },
  },
}));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send: async () => ({ error: null }) } }) }));

import { supabaseFollowStore, isMissingColumn } from './followGoogleStore';

const NOW = new Date('2026-12-03T12:00:00Z');
const base = ['id', 'client_id', 'session_date', 'status', 'gcal_event_id', 'session_format', 'location', 'fee', 'format_confirmed', 'payment_status'];

beforeEach(() => {
  db.fail = null;
  db.tables = {
    sessions: [
      { id: 's1', client_id: 'c1', session_date: '2026-12-08T16:00:00.000Z', status: 'scheduled', gcal_event_id: 'evt1', session_format: 'in_person', location: 'Rooms', fee: 8000, format_confirmed: true, payment_status: 'unpaid', updated_at: '2026-11-01T00:00:00.000Z', deleted_at: null, cancelled_at: null },
    ],
    clients: [{ id: 'c1', full_name: 'Aoife Example', session_fee: 8000, status: 'active' }],
    session_series: [{ id: 'ser1', client_id: 'c1', interval_weeks: 1, gcal_event_id: 'evt1', anchor_at: '2026-12-01T16:00:00.000Z', active: true }],
    calendar_followed_changes: [],
  };
  db.columns = {
    sessions: [...base, 'updated_at', 'deleted_at', 'cancelled_at', 'cancelled_by', 'cancellation_notice', 'fee_waived_at', 'free_pass_used'],
    clients: ['id', 'full_name', 'session_fee', 'status'],
    session_series: ['id', 'client_id', 'interval_weeks', 'gcal_event_id', 'anchor_at', 'active'],
    calendar_followed_changes: ['id', 'kind', 'session_id', 'series_id', 'before', 'after', 'undone_at', 'applied_at', 'client_id'],
  };
});

describe('supabaseFollowStore.loadInput carries the optional columns on every session list', () => {
  it('updated_at (and the cancellation columns) reach `sessions`, `clientSessions` and `allSessions`', async () => {
    const input = await supabaseFollowStore.loadInput(NOW);
    expect(input).not.toBeNull();
    expect(input!.columns).toEqual({ updated_at: true, cancelled_at: true, deleted_at: true });
    expect(input!.sessions[0].updated_at).toBe('2026-11-01T00:00:00.000Z');       // without it no move could ever fire
    expect(input!.clientSessions[0].updated_at).toBe('2026-11-01T00:00:00.000Z');
    expect(input!.allSessions![0].updated_at).toBe('2026-11-01T00:00:00.000Z');
    expect(input!.sessions[0]).toHaveProperty('deleted_at', null);
  });

  it('a column that does not exist yet is reported as missing, not hidden', async () => {
    db.columns.sessions = [...base, 'deleted_at', 'cancelled_at'];                 // updated_at migration not applied
    const input = await supabaseFollowStore.loadInput(NOW);
    expect(input!.columns).toEqual({ updated_at: false, cancelled_at: true, deleted_at: true });
    expect(input!.sessions[0].updated_at).toBeUndefined();
  });

  it('any other read error (not 42703 / PGRST204) means no action this run', async () => {
    db.fail = { table: 'sessions', col: 'deleted_at', code: '57014' };             // a timeout, say
    expect(await supabaseFollowStore.loadInput(NOW)).toBeNull();
  });

  it('isMissingColumn only accepts the two "column does not exist" codes', () => {
    expect(isMissingColumn({ code: '42703' })).toBe(true);
    expect(isMissingColumn({ code: 'PGRST204' })).toBe(true);
    expect(isMissingColumn({ code: '57014' })).toBe(false);
    expect(isMissingColumn(null)).toBe(false);
  });
});
