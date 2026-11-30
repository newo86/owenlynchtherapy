import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// A chainable fake of the query builder that records every call.
const calls = vi.hoisted(() => ({ log: [] as Array<[string, unknown[]]>, result: { data: [{ id: 'a' }], error: null as null | { code?: string; message?: string } } }));
const builder: Record<string, unknown> = {};
for (const m of ['update', 'in', 'eq', 'is', 'not']) {
  builder[m] = (...args: unknown[]) => { calls.log.push([m, args]); return builder; };
}
builder.select = (...args: unknown[]) => { calls.log.push(['select', args]); return Promise.resolve(calls.result); };
const from = vi.hoisted(() => vi.fn());
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/supabase', () => ({ dbError: (e: unknown) => String(e), supabaseAdmin: { from } }));

import { POST } from './route';

const ID = '3f1c2a10-1111-4222-8333-444455556666';
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/sessions/receipt-not-needed', { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => {
  calls.log.length = 0;
  calls.result = { data: [{ id: 'a' }], error: null };
  from.mockReset();
  from.mockReturnValue(builder);
});

describe('receipt-not-needed validation', () => {
  it('400 for an empty list, a non-uuid, too many, or a non-array; nothing is touched', async () => {
    for (const body of [
      { session_ids: [] }, { session_ids: ['nope'] }, { session_ids: 'x' }, {},
      { session_ids: Array.from({ length: 201 }, () => ID) },
      { session_ids: [ID], undo: 'yes' },
    ]) {
      expect((await call(body)).status).toBe(400);
    }
    expect(from).not.toHaveBeenCalled();
  });
});

describe('receipt-not-needed update', () => {
  it('only touches paid sessions with no receipt sent and none cleared yet', async () => {
    const res = await call({ session_ids: [ID, ID] });
    expect(res.status).toBe(200);
    expect((await res.json()).changed).toBe(1);
    const names = calls.log.map(c => c[0]);
    expect(names).toEqual(['update', 'in', 'eq', 'is', 'is', 'select']);
    expect(calls.log[1][1]).toEqual(['id', [ID]]);
    expect(calls.log[2][1]).toEqual(['payment_status', 'paid']);
    expect(calls.log[3][1]).toEqual(['receipt_sent_at', null]);
    expect(calls.log[4][1]).toEqual(['receipt_not_needed_at', null]);
    const set = (calls.log[0][1][0] as { receipt_not_needed_at: string }).receipt_not_needed_at;
    expect(typeof set).toBe('string');
  });
  it('undo clears it, only where it was set, and still never where a receipt went', async () => {
    await call({ session_ids: [ID], undo: true });
    expect(calls.log[0][1][0]).toEqual({ receipt_not_needed_at: null });
    expect(calls.log.map(c => c[0])).toEqual(['update', 'in', 'eq', 'is', 'not', 'select']);
    expect(calls.log[3][1]).toEqual(['receipt_sent_at', null]);
  });
  it('503 with a plain message when the column is missing', async () => {
    calls.result = { data: null as never, error: { code: '42703', message: 'column "receipt_not_needed_at" of relation "sessions" does not exist' } };
    const res = await call({ session_ids: [ID] });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('Needs a one-off database update');
  });
  it('500 for any other database error', async () => {
    calls.result = { data: null as never, error: { code: '57014', message: 'timeout' } };
    expect((await call({ session_ids: [ID] })).status).toBe(500);
  });
});
