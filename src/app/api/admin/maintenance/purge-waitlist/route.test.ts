import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ found: [] as { id: string }[], lt: null as unknown[] | null, limit: 0, deleted: [] as string[], auth: true }));
vi.mock('@/lib/adminAuth', () => ({ bearerMatches: () => state.auth, requireAdmin: async () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({ lt: (...a: unknown[]) => { state.lt = a; return { order: () => ({ limit: (n: number) => { state.limit = n; return Promise.resolve({ data: state.found, error: null }); } }) }; } }),
      delete: () => ({ in: (_c: string, ids: string[]) => ({ select: () => { state.deleted = ids; return Promise.resolve({ data: ids.map(id => ({ id })), error: null }); } }) }),
    }),
  },
}));

import { GET } from './route';
const call = () => GET(new NextRequest('http://localhost/api/admin/maintenance/purge-waitlist'));

beforeEach(() => { state.found = []; state.lt = null; state.limit = 0; state.deleted = []; state.auth = true; });

describe('purge-waitlist', () => {
  it('401 without the cron secret or admin session', async () => {
    state.auth = false;
    expect((await call()).status).toBe(401);
    expect(state.lt).toBeNull();
  });
  it('deletes entries older than 12 months, capped at 200 per run', async () => {
    state.found = [{ id: 'a' }, { id: 'b' }];
    const res = await call();
    expect(await res.json()).toEqual({ ok: true, purged: 2 });
    expect(state.limit).toBe(200);
    expect(state.deleted).toEqual(['a', 'b']);
    const cutoff = new Date(state.lt![1] as string).getTime();
    const yearAgo = Date.now() - 365 * 86_400_000;
    expect(Math.abs(cutoff - yearAgo)).toBeLessThan(2 * 86_400_000);
  });
  it('nothing old: nothing deleted', async () => {
    expect((await (await call()).json()).purged).toBe(0);
    expect(state.deleted).toEqual([]);
  });
});
