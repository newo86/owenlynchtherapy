import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  failRead: null as string | null, // table whose reads fail
  failDelete: null as string | null, // table whose deletes fail
  ranges: [] as Array<[string, number, number]>,
  deletes: [] as string[],
}));
vi.mock('@/lib/adminAuth', () => ({ bearerMatches: () => true, requireAdmin: async () => null }));
vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => e,
  supabaseAdmin: {
    from: (name: string) => {
      const preds: Array<(r: Row) => boolean> = [];
      let op: 'select' | 'delete' = 'select';
      let from = 0, to = Infinity;
      const b: Record<string, unknown> = {
        select: () => b,
        delete: () => { op = 'delete'; return b; },
        gte: (c: string, v: string) => { preds.push(r => r[c] != null && String(r[c]) >= v); return b; },
        lt: (c: string, v: string) => { preds.push(r => r[c] != null && String(r[c]) < v); return b; },
        eq: (c: string, v: unknown) => { preds.push(r => r[c] === v); return b; },
        is: (c: string, v: unknown) => { preds.push(r => (r[c] ?? null) === v); return b; },
        order: () => b,
        range: (f: number, t: number) => { from = f; to = t; h.ranges.push([name, f, t]); return b; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const rows = h.tables[name] ?? [];
          if (op === 'delete') {
            if (h.failDelete === name) return Promise.resolve({ data: null, error: { message: 'boom' } }).then(res, rej);
            h.deletes.push(name);
            h.tables[name] = rows.filter(r => !preds.every(p => p(r)));
            return Promise.resolve({ data: null, error: null }).then(res, rej);
          }
          if (h.failRead === name) return Promise.resolve({ data: null, error: { message: 'boom' } }).then(res, rej);
          const hit = rows.filter(r => preds.every(p => p(r))).slice(from, to + 1);
          return Promise.resolve({ data: hit, error: null }).then(res, rej);
        },
      };
      return b;
    },
  },
}));

import { GET } from './route';
const call = () => GET(new NextRequest('http://localhost/api/admin/maintenance/purge-clinical'));
const years = (n: number) => { const d = new Date(); d.setFullYear(d.getFullYear() - n); return d.toISOString(); };
const pad = (n: number) => String(n).padStart(6, '0');

beforeEach(() => {
  h.tables = { clients: [], sessions: [], intake_submissions: [], intake_tokens: [] };
  h.failRead = null; h.failDelete = null; h.ranges = []; h.deletes = [];
  delete process.env.CLINICAL_PURGE_ENABLED;
});

describe('purge-clinical', () => {
  it('dry-run by default: reports candidates and deletes nothing', async () => {
    h.tables.clients = [{ id: 'old-1', created_at: years(9) }];
    h.tables.intake_submissions = [{ id: 's1', client_id: null, submitted_at: years(8) }];
    const json = await (await call()).json();
    expect(json).toMatchObject({ dryRun: true, candidates: 1, orphanSubmissions: 1, purged: 0 });
    expect(h.deletes).toEqual([]);
  });

  it('reads the active list past 1,000 rows: an active client beyond row 1,000 is not purged', async () => {
    process.env.CLINICAL_PURGE_ENABLED = 'true';
    // 1,200 recent sessions; the one belonging to "Test Client" is row 1,150.
    h.tables.sessions = Array.from({ length: 1200 }, (_, i) => ({ id: pad(i), client_id: i === 1150 ? 'old-active' : `other-${i}`, session_date: years(1) }));
    h.tables.clients = [
      { id: 'old-active', created_at: years(9) }, // old record, but a recent session: keep
      { id: 'old-gone', created_at: years(9) }, // nothing recent: purge
    ];
    const json = await (await call()).json();
    expect(json).toMatchObject({ dryRun: false, candidates: 1, purged: 1 });
    expect(h.tables.clients.map(c => c.id)).toEqual(['old-active']);
    expect(h.ranges.filter(r => r[0] === 'sessions').length).toBe(2); // 1,000 then a short page
  });

  it('an exact multiple of the page size reads one more (empty) page', async () => {
    h.tables.sessions = Array.from({ length: 1000 }, (_, i) => ({ id: pad(i), client_id: `c-${i}`, session_date: years(1) }));
    await call();
    expect(h.ranges.filter(r => r[0] === 'sessions').length).toBe(2);
  });

  it('aborts and deletes nothing if the active list cannot be read', async () => {
    process.env.CLINICAL_PURGE_ENABLED = 'true';
    h.tables.clients = [{ id: 'old-1', created_at: years(9) }];
    h.failRead = 'sessions';
    const res = await call();
    expect(res.status).toBe(500);
    expect(h.deletes).toEqual([]);
    expect(h.tables.clients).toHaveLength(1);
  });

  it('purges submissions with no client past the cutoff, keeps newer ones and ones with a client', async () => {
    process.env.CLINICAL_PURGE_ENABLED = 'true';
    h.tables.intake_submissions = [
      { id: 'a', client_id: null, submitted_at: years(8) },
      { id: 'b', client_id: null, submitted_at: years(1) },
      { id: 'c', client_id: 'someone', submitted_at: years(8) },
    ];
    const json = await (await call()).json();
    expect(json.purgedOrphanSubmissions).toBe(1);
    expect(h.tables.intake_submissions.map(r => r.id).sort()).toEqual(['b', 'c']);
  });

  it('sessions with no date at all are deleted with the client being purged', async () => {
    process.env.CLINICAL_PURGE_ENABLED = 'true';
    h.tables.clients = [{ id: 'old-1', created_at: years(9) }];
    h.tables.sessions = [{ id: 'undated', client_id: 'old-1', session_date: null }];
    const json = await (await call()).json();
    expect(json.purged).toBe(1);
    expect(h.tables.sessions).toHaveLength(0);
    expect(h.tables.clients).toHaveLength(0);
  });

  it('a failed child delete leaves the client in place and reports a failure', async () => {
    process.env.CLINICAL_PURGE_ENABLED = 'true';
    h.tables.clients = [{ id: 'old-1', created_at: years(9) }];
    h.failDelete = 'intake_submissions';
    const res = await call();
    expect(res.status).toBe(500);
    expect(h.tables.clients).toHaveLength(1);
  });
});
