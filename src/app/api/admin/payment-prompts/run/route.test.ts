import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// The weekly email against a small in-memory ledger. Made-up clients only.
type Row = { session_id: string; prompt_count: number; last_prompted_at: string | null; snoozed_until: string | null; resolved_at: string | null };

const state = vi.hoisted(() => ({
  ledger: new Map<string, unknown>(),
  sessions: [] as unknown[],
  send: vi.fn(),
}));

vi.mock('@/lib/adminAuth', () => ({ bearerMatches: () => true, requireAdmin: async () => null }));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send: state.send } }) }));
vi.mock('@/lib/promptSessions', () => ({ fetchPromptSessions: async () => ({ data: state.sessions, error: null }) }));
vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => e,
  supabaseAdmin: {
    from: () => {
      const rows = () => [...state.ledger.values()] as Row[];
      let patch: Partial<Row> | null = null;
      let id = '';
      let count: number | null = null;
      const run = () => {
        const row = state.ledger.get(id) as Row | undefined;
        if (!row || (count !== null && row.prompt_count !== count)) return { data: [], error: null };
        Object.assign(row, patch);
        return { data: [{ session_id: id }], error: null };
      };
      const q = {
        select: () => (patch ? Promise.resolve(run()) : q),
        gte: (_c: string, since: string) => ({
          limit: async () => ({ data: rows().filter(r => r.last_prompted_at && r.last_prompted_at >= since), error: null }),
        }),
        in: async (_c: string, ids: string[]) => ({ data: rows().filter(r => ids.includes(r.session_id)).map(r => ({ ...r })), error: null }),
        upsert: async (list: { session_id: string }[]) => {
          for (const r of list) state.ledger.set(r.session_id, { last_prompted_at: null, snoozed_until: null, resolved_at: null, prompt_count: 0, ...r });
          return { error: null };
        },
        update: (p: Partial<Row>) => { patch = p; return q; },
        eq: (c: string, v: string | number) => { if (c === 'session_id') id = v as string; else count = v as number; return q; },
        lt: () => q,
        is: () => q,
        or: () => q,
        then: (ok: (v: unknown) => unknown) => Promise.resolve(run()).then(ok),
      };
      return q;
    },
  },
}));

const { GET } = await import('./route');

const session = (id: string, session_date: string) => ({
  id, session_date, status: 'attended', payment_status: 'unpaid', fee: 8000, client_id: 'c1',
  receipt_sent_at: null, clients: { full_name: 'Aoife Example', email: 'aoife@example.com' },
});
const runAt = async (iso: string) => {
  vi.setSystemTime(new Date(iso));
  return (await GET(new NextRequest('https://example.test/api/admin/payment-prompts/run'))).json();
};

describe('weekly "Did they pay?" email', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('EMAILS_ENABLED', 'true');
    state.ledger.clear();
    state.send.mockReset().mockResolvedValue({ error: null });
    state.sessions = [session('a', '2026-11-28T16:00:00Z')]; // 8 days before Sunday 6 Dec
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('does nothing on Saturday or before 10:00 on Sunday', async () => {
    expect((await runAt('2026-12-05T12:15:00Z')).sent).toBe(0);
    expect((await runAt('2026-12-06T09:15:00Z')).sent).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
    expect(state.ledger.size).toBe(0);
  });

  it('sends once, and not again that Sunday even when another session finishes', async () => {
    expect((await runAt('2026-12-06T10:15:00Z')).sent).toBe(1);
    expect(state.send.mock.calls[0][1]).toEqual({ idempotencyKey: 'payprompt-weekly:2026-W49' });
    state.sessions = [...state.sessions, session('b', '2026-12-06T11:00:00Z')];
    expect((await runAt('2026-12-06T13:15:00Z')).skipped).toBe('already-sent-this-week');
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it('a failed send is retried by a later run the same Sunday', async () => {
    state.send.mockResolvedValueOnce({ error: { statusCode: 500, name: 'internal_server_error' } });
    expect((await runAt('2026-12-06T10:15:00Z')).aborted).toBe('send-failed');
    expect((await runAt('2026-12-06T11:15:00Z')).sent).toBe(1);
  });

  it('asks again the following Sunday, with a new key', async () => {
    state.sessions = [session('a', '2026-12-04T16:00:00Z')];
    await runAt('2026-12-06T10:15:00Z');
    expect((await runAt('2026-12-13T10:15:00Z')).sent).toBe(1);
    expect(state.send.mock.calls[1][1]).toEqual({ idempotencyKey: 'payprompt-weekly:2026-W50' });
  });

  it('lists up to 25 and counts the rest', async () => {
    state.sessions = Array.from({ length: 27 }, (_, i) => session(`s${i}`, '2026-12-04T16:00:00Z'));
    expect(await runAt('2026-12-06T10:15:00Z')).toMatchObject({ prompted: 25, more: 2 });
  });
});
