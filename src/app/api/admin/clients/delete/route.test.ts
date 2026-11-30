import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({ failTable: null as string | null, deleted: [] as string[] }));
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/googleOAuth', () => ({ deleteCalendarEvent: async () => true }));
vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => e,
  supabaseAdmin: {
    from: (table: string) => {
      let isDelete = false;
      const b: Record<string, unknown> = {
        select: () => b,
        delete: () => { isDelete = true; return b; },
        eq: () => b,
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const error = isDelete && h.failTable === table ? { message: 'boom' } : null;
          if (isDelete && !error) h.deleted.push(table);
          return Promise.resolve({ data: [], error }).then(res, rej);
        },
      };
      return b;
    },
  },
}));

import { POST } from './route';
const del = () => POST(new NextRequest('http://localhost/api/admin/clients/delete', { method: 'POST', body: JSON.stringify({ client_id: 'c1' }) }));

beforeEach(() => { h.failTable = null; h.deleted = []; });

describe('clients/delete', () => {
  it('deletes everything in order', async () => {
    const res = await del();
    expect(res.status).toBe(200);
    expect(h.deleted).toEqual(['sessions', 'intake_submissions', 'intake_tokens', 'clients']);
  });
  it('fails loudly, and does not delete the client, if the intake answers cannot be removed', async () => {
    h.failTable = 'intake_submissions';
    const res = await del();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/intake answers could not be removed/);
    expect(h.deleted).not.toContain('clients');
  });
});
