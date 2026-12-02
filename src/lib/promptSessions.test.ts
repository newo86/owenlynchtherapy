import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ calls: [] as string[][], failDeleted: false }));
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: {
    from: () => {
      const used: string[] = [];
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'or', 'eq', 'is', 'gte', 'lte', 'in']) b[m] = (...a: unknown[]) => { used.push(`${m}:${a[0]}`); return b; };
      b.order = () => {
        state.calls.push(used);
        const bad = state.failDeleted && used.join('|').includes('deleted_at.is.null');
        return Promise.resolve(bad ? { data: null, error: { code: '42703', message: 'column sessions.deleted_at does not exist' } } : { data: [], error: null });
      };
      return b;
    },
  },
}));
import { fetchPromptSessions } from './promptSessions';

beforeEach(() => { state.calls = []; state.failDeleted = false; });

describe('Did they pay? query', () => {
  it('leaves out sessions deleted as booked by mistake', async () => {
    await fetchPromptSessions('id', '2026-01-01', '2026-12-01');
    expect(state.calls[0].filter(c => c.startsWith('or:'))).toHaveLength(1);
    expect(state.calls[0].join('|')).toContain('or:status.in.(scheduled,attended,no_show),and(status.eq.cancelled,cancellation_notice.eq.late,deleted_at.is.null)');
    expect(state.calls[0]).toContain('is:fee_waived_at');
  });
  it('before the migration it asks again without that filter, keeping late cancellations and no-shows', async () => {
    state.failDeleted = true;
    await fetchPromptSessions('id', '2026-01-01', '2026-12-01');
    expect(state.calls).toHaveLength(2);
    expect(state.calls[1].join('|')).not.toContain('deleted_at');
    expect(state.calls[1]).toContain('or:status.in.(scheduled,attended,no_show),and(status.eq.cancelled,cancellation_notice.eq.late)');
  });
});
