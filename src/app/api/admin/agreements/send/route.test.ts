import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  clients: [] as Row[],
  requests: [] as Row[],
  requestsError: null as null | { code?: string; message?: string },
  insertError: null as null | { code?: string; message?: string },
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
        select: () => ({ in: (_c: string, ids: string[]) => Promise.resolve(db.requestsError
          ? { data: null, error: db.requestsError }
          : { data: db.requests.filter(r => ids.includes(r.client_id as string)), error: null }) }),
        insert: (row: Row) => {
          if (db.insertError) return Promise.resolve({ error: db.insertError });
          db.requests.push({ ...row });
          return Promise.resolve({ error: null });
        },
        update: (patch: Row) => ({ eq: (_c: string, id: string) => { Object.assign(db.requests.find(r => r.id === id) ?? {}, patch); return Promise.resolve({ error: null }); } }),
        delete: () => ({ eq: (_c: string, id: string) => { db.requests = db.requests.filter(r => r.id !== id); return Promise.resolve({ error: null }); } }),
      };
    },
  },
}));

import { POST } from './route';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/agreements/send', { method: 'POST', body: JSON.stringify(body) }));
const client = (n: number, over: Row = {}) => ({ id: uuid(n), full_name: `Test Client${n}`, email: `client${n}@example.com`, status: 'active', ...over });
const day = 86_400_000;

beforeEach(() => {
  process.env.EMAILS_ENABLED = 'true';
  db.clients = [client(1), client(2)];
  db.requests = [];
  db.requestsError = null;
  db.insertError = null;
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
    expect(payload.subject).toBe('Please read and sign my updated therapy agreement');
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

  it('leaves no row behind when the send fails or throws', async () => {
    send.mockResolvedValueOnce({ data: null, error: { name: 'x', message: 'rejected' } });
    send.mockRejectedValueOnce(new Error('network'));
    const json = await (await call({ client_ids: [uuid(1), uuid(2)] })).json();
    expect(json).toMatchObject({ sent: 0, failed: 2 });
    expect(db.requests).toHaveLength(0);
  });

  it('counts a send with no confirmed id as failed and releases it', async () => {
    send.mockResolvedValueOnce({ data: null, error: null });
    const json = await (await call({ client_ids: [uuid(1)] })).json();
    expect(json.failed).toBe(1);
    expect(db.requests).toHaveLength(0);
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
