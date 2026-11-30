import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { AGREEMENT_VERSION, generateToken, hashToken } from '@/lib/agreementRequests';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ rows: [] as Row[] }));

vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: async () => true }));
vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => String(e),
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'clients') {
        return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { full_name: 'Aoife Example' }, error: null }) }) }) };
      }
      return {
        select: () => ({ eq: (_c: string, hash: string) => ({ maybeSingle: () => Promise.resolve({ data: db.rows.find(r => r.token_hash === hash) ?? null, error: null }) }) }),
        update: (patch: Row) => {
          let hash = '';
          const b: Record<string, unknown> = {};
          b.eq = (_c: string, h: string) => { hash = h; return b; };
          b.is = () => b;
          b.gt = () => b;
          b.select = () => {
            const hit = db.rows.find(r => r.token_hash === hash && r.signed_at === null && new Date(r.expires_at as string).getTime() > Date.now());
            if (hit) Object.assign(hit, patch);
            return Promise.resolve({ data: hit ? [{ id: hit.id }] : [], error: null });
          };
          return b;
        },
      };
    },
  },
}));

import { POST } from './route';

let n = 0;
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/agreement/sign', {
  method: 'POST', body: JSON.stringify(body), headers: { 'x-forwarded-for': `10.0.0.${++n}` },
}));
const all = { consent_therapeutic_agreement: true, consent_privacy_policy: true, consent_data_storage: true };
const day = 86_400_000;
let token = '';

beforeEach(() => {
  token = generateToken();
  db.rows = [{ id: 'r1', client_id: 'c1', token_hash: hashToken(token), expires_at: new Date(Date.now() + 10 * day).toISOString(), signed_at: null }];
});

describe('signing', () => {
  it('records the three consents, the time and the version, once', async () => {
    const res = await call({ token, ...all });
    expect(res.status).toBe(200);
    const row = db.rows[0];
    expect(row).toMatchObject({ consent_therapeutic_agreement: true, consent_privacy_policy: true, consent_data_storage: true, agreement_version: AGREEMENT_VERSION });
    expect(row.signed_at).toBeTruthy();
  });

  it('a second use of the same link is refused and keeps the first signature', async () => {
    await call({ token, ...all });
    const first = db.rows[0].signed_at;
    const res = await call({ token, ...all });
    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe('signed');
    expect(db.rows[0].signed_at).toBe(first);
  });

  it('refuses a bad or unknown token without touching anything', async () => {
    for (const bad of [undefined, '', 'short', generateToken()]) {
      const res = await call({ token: bad, ...all });
      expect(res.status).toBe(400);
      expect((await res.json()).reason).toBe('invalid');
    }
    expect(db.rows[0].signed_at).toBeNull();
  });

  it('refuses an expired token', async () => {
    db.rows[0].expires_at = new Date(Date.now() - day).toISOString();
    const res = await call({ token, ...all });
    expect(res.status).toBe(410);
    expect((await res.json()).reason).toBe('expired');
    expect(db.rows[0].signed_at).toBeNull();
  });

  it('needs all three boxes ticked, and exactly true', async () => {
    for (const body of [{}, { ...all, consent_privacy_policy: false }, { ...all, consent_data_storage: 'true' }, { ...all, consent_therapeutic_agreement: 1 }]) {
      expect((await call({ token, ...body })).status).toBe(400);
    }
    expect(db.rows[0].signed_at).toBeNull();
  });

  it('rate limits by address', async () => {
    const ip = '203.0.113.9';
    let last = 200;
    for (let i = 0; i < 12; i++) {
      const res = await POST(new NextRequest('http://localhost/api/agreement/sign', { method: 'POST', body: JSON.stringify({ token, consent_privacy_policy: true }), headers: { 'x-forwarded-for': ip } }));
      last = res.status;
    }
    expect(last).toBe(429);
  });
});
