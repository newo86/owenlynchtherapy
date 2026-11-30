import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  clients: [] as Row[],
  requests: [] as Row[],
  requestsError: null as null | { code?: string; message?: string },
  insertError: null as null | { code?: string; message?: string },
  afterInsert: null as null | ((row: Row) => void),
}));
const send = vi.hoisted(() => vi.fn());
const pdf = vi.hoisted(() => vi.fn());

vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send } }) }));
vi.mock('@/lib/pdf/generateTherapeuticAgreementPDF', () => ({ generateTherapeuticAgreementPDF: pdf }));
vi.mock('@/lib/pdf/generatePrivacyPolicyPDF', () => ({ generatePrivacyPolicyPDF: pdf }));
vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => String(e),
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'clients') {
        return { select: () => ({ in: (_c: string, ids: string[]) => Promise.resolve({ data: db.clients.filter(c => ids.includes(c.id as string)), error: null }) }) };
      }
      return {
        select: (_cols?: string, opts?: { head?: boolean }) => opts?.head
          ? { gte: (_c: string, since: string) => Promise.resolve({ count: db.requests.filter(r => new Date((r.created_at as string) ?? Date.now()).getTime() >= new Date(since).getTime()).length, error: null }) }
          : ({ eq: (_c: string, id: string) => Promise.resolve({ data: db.requests.filter(r => r.client_id === id), error: null }), in: (_c: string, ids: string[]) => Promise.resolve(db.requestsError
          ? { data: null, error: db.requestsError }
          : { data: db.requests.filter(r => ids.includes(r.client_id as string)), error: null }) }),
        insert: (row: Row) => {
          if (db.insertError) return Promise.resolve({ error: db.insertError });
          db.requests.push({ created_at: new Date().toISOString(), ...row });
          db.afterInsert?.(row);
          return Promise.resolve({ error: null });
        },
        update: (patch: Row) => ({ eq: (_c: string, id: string) => { Object.assign(db.requests.find(r => r.id === id) ?? {}, patch); return Promise.resolve({ error: null }); } }),
        delete: () => {
          const conds: Array<(r: Row) => boolean> = [];
          const b: Record<string, unknown> = {
            eq: (c: string, v: unknown) => { conds.push(r => r[c] === v); return b; },
            is: (c: string, v: unknown) => { conds.push(r => (r[c] ?? null) === v); return b; },
            lt: (c: string, v: string) => { conds.push(r => new Date(r[c] as string).getTime() < new Date(v).getTime()); return b; },
            then: (resolve: (v: unknown) => void) => { db.requests = db.requests.filter(r => !conds.every(f => f(r))); resolve({ error: null }); },
          };
          return b;
        },
      };
    },
  },
}));

import { POST } from './route';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let ipN = 0;
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/agreements/send', { method: 'POST', body: JSON.stringify(body), headers: { 'x-forwarded-for': `10.1.0.${++ipN}` } }));
const client = (n: number, over: Row = {}) => ({ id: uuid(n), full_name: `Test Client${n}`, email: `client${n}@example.com`, status: 'active', ...over });
const day = 86_400_000;

beforeEach(() => {
  process.env.EMAILS_ENABLED = 'true';
  db.clients = [client(1), client(2)];
  db.requests = [];
  db.requestsError = null;
  db.insertError = null;
  db.afterInsert = null;
  send.mockReset();
  send.mockResolvedValue({ data: { id: 'email-1' }, error: null });
  pdf.mockReset();
  pdf.mockResolvedValue(Buffer.from('%PDF-test'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { delete process.env.EMAILS_ENABLED; vi.restoreAllMocks(); });

describe('validation and cap', () => {
  it('400 for bad input, and for more than 25 clients; nothing is read or sent', async () => {
    for (const body of [{}, { client_ids: [] }, { client_ids: ['nope'] }, { client_ids: 'x' }]) expect((await call(body)).status).toBe(400);
    const many = Array.from({ length: 26 }, (_, i) => uuid(i + 1));
    expect((await call({ client_ids: many })).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
    expect(db.requests).toHaveLength(0);
  });
});

describe('kill switch', () => {
  it('creates nothing and sends nothing when emails are off', async () => {
    process.env.EMAILS_ENABLED = 'false';
    const res = await call({ client_ids: [uuid(1)] });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/switched off/i);
    expect(send).not.toHaveBeenCalled();
    expect(db.requests).toHaveLength(0);
  });
});

describe('sending', () => {
  it('sends one email per client, stores only a hash, records the send time', async () => {
    const res = await call({ client_ids: [uuid(1), uuid(2)] });
    const json = await res.json();
    expect(json).toMatchObject({ sent: 2, failed: 0, skipped: [], unrecorded: 0 });
    expect(send).toHaveBeenCalledTimes(2);
    const [payload, opts] = send.mock.calls[0];
    expect(payload.to).toBe('client1@example.com');
    expect(payload.replyTo).toBe('info@owenlynchtherapy.com');
    expect(payload.subject).toBe('Please read my updated therapeutic agreement and privacy policy');
    expect(payload.attachments).toHaveLength(2);
    const token = /\/agreement\/([A-Za-z0-9_-]{43})/.exec(payload.html)![1];
    const row = db.requests.find(r => r.client_id === uuid(1))!;
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.sent_at).toBeTruthy();
    expect(opts.idempotencyKey).toBe(`agreement-request/${row.id}`);
    expect(new Date(row.expires_at as string).getTime() - Date.now()).toBeGreaterThan(29 * day);
  });

  it('skips clients asked in the last 7 days, and inactive or email-less ones, and says so', async () => {
    db.clients = [client(1), client(2), client(3, { status: 'completed' }), client(4, { email: '' })];
    db.requests = [{ id: 'r1', client_id: uuid(1), sent_at: new Date(Date.now() - 2 * day).toISOString(), expires_at: new Date(Date.now() + 28 * day).toISOString(), signed_at: null }];
    const json = await (await call({ client_ids: [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)] })).json();
    expect(json.sent).toBe(1);
    expect(json.skipped).toEqual(expect.arrayContaining([
      { client_id: uuid(1), reason: 'recently_sent' },
      { client_id: uuid(3), reason: 'not_active' },
      { client_id: uuid(4), reason: 'no_email' },
      { client_id: uuid(5), reason: 'not_found' },
    ]));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].to).toBe('client2@example.com');
  });

  it('asks again after 8 days', async () => {
    db.requests = [{ id: 'r1', client_id: uuid(1), sent_at: new Date(Date.now() - 8 * day).toISOString(), expires_at: new Date(Date.now() + 22 * day).toISOString(), signed_at: null }];
    expect((await (await call({ client_ids: [uuid(1)] })).json()).sent).toBe(1);
  });

  it('releases the claim only when the provider explicitly refuses', async () => {
    send.mockResolvedValueOnce({ data: null, error: { name: 'x', message: 'rejected' } });
    const json = await (await call({ client_ids: [uuid(1)] })).json();
    expect(json).toMatchObject({ sent: 0, failed: 1, failed_ids: [uuid(1)], unconfirmed_ids: [] });
    expect(db.requests).toHaveLength(0);
  });

  it('a thrown send is unconfirmed: the row stays and the client counts as already asked', async () => {
    send.mockRejectedValueOnce(new Error('network'));
    const json = await (await call({ client_ids: [uuid(1)] })).json();
    expect(json).toMatchObject({ sent: 0, failed: 0, unconfirmed_ids: [uuid(1)] });
    expect(db.requests).toHaveLength(1);
    expect(db.requests[0].sent_at).toBeNull();
    send.mockClear();
    const again = await (await call({ client_ids: [uuid(1)] })).json();
    expect(again.skipped).toEqual([{ client_id: uuid(1), reason: 'recently_sent' }]);
    expect(send).not.toHaveBeenCalled();
  });

  it('an answer with no id is unconfirmed too, never deleted', async () => {
    send.mockResolvedValueOnce({ data: null, error: null });
    const json = await (await call({ client_ids: [uuid(1)] })).json();
    expect(json.unconfirmed_ids).toEqual([uuid(1)]);
    expect(db.requests).toHaveLength(1);
  });

  it('an unsent claim made 2 days ago counts as asked; one from 8 days ago does not', async () => {
    const claim = (ago: number) => ({ id: 'r1', client_id: uuid(1), sent_at: null, created_at: new Date(Date.now() - ago * day).toISOString(), expires_at: new Date(Date.now() + (30 - ago) * day).toISOString(), signed_at: null });
    db.requests = [claim(2)];
    expect((await (await call({ client_ids: [uuid(1)] })).json()).skipped).toEqual([{ client_id: uuid(1), reason: 'recently_sent' }]);
    db.requests = [claim(8)];
    expect((await (await call({ client_ids: [uuid(1)] })).json()).sent).toBe(1);
  });

  it('skips when another request recorded a send between our read and our claim', async () => {
    db.afterInsert = row => {
      db.requests.push({ id: 'a-first', client_id: row.client_id, sent_at: new Date().toISOString(), created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30 * day).toISOString(), signed_at: null });
    };
    const json = await (await call({ client_ids: [uuid(1)] })).json();
    expect(json.skipped).toEqual([{ client_id: uuid(1), reason: 'recently_sent' }]);
    expect(json.sent).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(db.requests.map(r => r.id)).toEqual(['a-first']);
  });

  it('clears a client\'s stale unconfirmed claim (over 7 days) before claiming', async () => {
    db.requests = [{ id: 'stale', client_id: uuid(1), sent_at: null, signed_at: null, created_at: new Date(Date.now() - 8 * day).toISOString(), expires_at: new Date(Date.now() + 22 * day).toISOString() }];
    const json = await (await call({ client_ids: [uuid(1)] })).json();
    expect(json.sent).toBe(1);
    expect(db.requests.find(r => r.id === 'stale')).toBeUndefined();
    expect(db.requests).toHaveLength(1);
  });

  it('a lost claim race (unique violation) is reported as recently_sent and sends nothing', async () => {
    db.insertError = { code: '23505', message: 'duplicate key value violates unique constraint "agreement_requests_one_open"' };
    const json = await (await call({ client_ids: [uuid(1)] })).json();
    expect(json.skipped).toEqual([{ client_id: uuid(1), reason: 'recently_sent' }]);
    expect(json.sent).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses, with a plain message, when the 24-hour cap would be passed', async () => {
    db.requests = Array.from({ length: 49 }, (_, i) => ({ id: `x${i}`, client_id: uuid(100 + i), sent_at: new Date().toISOString(), created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 29 * day).toISOString(), signed_at: null }));
    const res = await call({ client_ids: [uuid(1), uuid(2)] });
    expect(res.status).toBe(429);
    expect((await res.json()).error).toMatch(/at most 50/);
    expect(send).not.toHaveBeenCalled();
    expect(db.requests).toHaveLength(49);
  });

  it('stops at the time budget and reports the rest as not sent yet', async () => {
    const real = Date.now();
    let offset = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real + offset);
    send.mockImplementation(async () => { offset += 50_000; return { data: { id: 'e' }, error: null }; });
    const json = await (await call({ client_ids: [uuid(1), uuid(2)] })).json();
    expect(json).toMatchObject({ sent: 1, sent_ids: [uuid(1)], not_sent_yet_ids: [uuid(2)] });
    expect(send).toHaveBeenCalledTimes(1);
    expect(db.requests).toHaveLength(1);
  });

  it('sends nothing if the PDFs cannot be made', async () => {
    pdf.mockRejectedValue(new Error('boom'));
    const res = await call({ client_ids: [uuid(1)] });
    expect(res.status).toBe(500);
    expect(send).not.toHaveBeenCalled();
    expect(db.requests).toHaveLength(0);
  });
});

describe('table missing', () => {
  it('503 with a plain message, nothing sent', async () => {
    db.requestsError = { code: 'PGRST205', message: "Could not find the table 'public.agreement_requests'" };
    const res = await call({ client_ids: [uuid(1)] });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('Needs a one-off database update');
    expect(send).not.toHaveBeenCalled();
  });
  it('503 if the insert finds it missing before anything went out', async () => {
    db.insertError = { code: '42P01', message: 'relation "agreement_requests" does not exist' };
    const res = await call({ client_ids: [uuid(1)] });
    expect(res.status).toBe(503);
    expect(send).not.toHaveBeenCalled();
  });
});
