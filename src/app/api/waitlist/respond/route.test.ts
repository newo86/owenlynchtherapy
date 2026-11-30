import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const SENT = 1_700_000_000_000;
const state = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, deleted: [] as string[], updated: null as Record<string, unknown> | null }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: () => true }));
vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: async () => true }));
vi.mock('@/lib/waitlistResponse', () => ({ verifyWaitlistToken: () => ({ id: 'w1', sentAtMs: 1_700_000_000_000 }) }));
vi.mock('@/lib/supabase', () => ({
  dbError: String,
  supabaseAdmin: {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.row, error: null }) }) }),
      delete: () => ({ eq: async (_c: string, id: string) => { state.deleted.push(id); return { error: null }; } }),
      update: (p: Record<string, unknown>) => ({ eq: async () => { state.updated = p; return { error: null }; } }),
    }),
  },
}));

import { POST } from './route';
const call = (answer: string) => POST(new NextRequest('http://localhost/api/waitlist/respond', { method: 'POST', body: JSON.stringify({ t: 'x', answer }) }));

beforeEach(() => { state.row = { id: 'w1', status: 'waiting', last_emailed_at: new Date(SENT).toISOString() }; state.deleted = []; state.updated = null; });

describe('waitlist respond', () => {
  it('no: the entry is deleted straight away and the client sees the same ok', async () => {
    const res = await call('no');
    expect(await res.json()).toEqual({ ok: true });
    expect(state.deleted).toEqual(['w1']);
    expect(state.updated).toBeNull();
  });
  it('yes: recorded with a fresh responded_at, kept waiting', async () => {
    const res = await call('yes');
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual([]);
    expect(state.updated).toMatchObject({ response: 'yes', status: 'waiting' });
    expect(state.updated!.responded_at).toBeTruthy();
  });
  it('a link from an older email changes nothing', async () => {
    state.row = { ...state.row!, last_emailed_at: new Date(SENT + 1000).toISOString() };
    expect((await call('no')).status).toBe(400);
    expect(state.deleted).toEqual([]);
  });
});
