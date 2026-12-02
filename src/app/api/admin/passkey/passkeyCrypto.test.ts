import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { createHash, generateKeyPairSync, sign, randomBytes, type KeyObject } from 'node:crypto';
import { memorySupabase } from '@/lib/testing/memorySupabase';

// Round trip with REAL @simplewebauthn/server and a software P-256 authenticator
// (attestation "none"), through the real routes and storage encodings. Protects
// the base64url / COSE key / counter handling that the mocked tests can't.

const h = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import('@/lib/testing/memorySupabase').memorySupabase>,
  sent: [] as Array<{ subject?: string }>,
}));
vi.mock('@/lib/supabase', () => ({ supabaseAdmin: { from: (n: string) => h.db.client.from(n), rpc: async () => ({ data: true, error: null }) } }));
vi.mock('@/lib/adminAuth', () => ({
  ADMIN_COOKIE: 'ol_admin_session', SESSION_TTL_SECONDS: 43200,
  requireAdmin: async () => null, createSessionToken: () => 'session-token', sessionCookieOptions: () => ({}),
}));
vi.mock('@/lib/adminPassword', () => ({ verifyAdminPassword: async (p: string) => p === 'right-password' }));
vi.mock('@/lib/adminMfa', () => ({ isMfaEnabled: async () => false, verifyStored: async () => false }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: () => true }));
vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: async () => true }));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send: async (m: { subject?: string }) => { h.sent.push(m); return { data: { id: 'e1' }, error: null }; } } }) }));

import { POST as regOptions } from './register/options/route';
import { POST as regVerify } from './register/verify/route';
import { POST as loginOptions } from './login/options/route';
import { POST as loginVerify } from './login/verify/route';
import { PRACTICE } from '@/practice.config';

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();

// Minimal CBOR (just what a "none" attestation needs).
function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
}
const cInt = (n: number) => (n >= 0 ? head(0, n) : head(1, -1 - n));
const cBytes = (b: Buffer) => Buffer.concat([head(2, b.length), b]);
const cText = (t: string) => Buffer.concat([head(3, Buffer.byteLength(t)), Buffer.from(t)]);

function authenticator() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = randomBytes(32);
  const cose = Buffer.concat([
    head(5, 5), cInt(1), cInt(2), cInt(3), cInt(-7), cInt(-1), cInt(1),
    cInt(-2), cBytes(Buffer.from(jwk.x!, 'base64url')), cInt(-3), cBytes(Buffer.from(jwk.y!, 'base64url')),
  ]);
  const rpIdHash = sha(new URL(PRACTICE.siteUrl).hostname);
  const clientData = (type: string, challenge: string) => Buffer.from(JSON.stringify({ type, challenge, origin: new URL(PRACTICE.siteUrl).origin, crossOrigin: false }));
  const counterBuf = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  return {
    credId,
    register(challenge: string, flags = 0x45) {
      const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), counterBuf(0), Buffer.alloc(16), Buffer.from([credId.length >> 8, credId.length & 255]), credId, cose]);
      const att = Buffer.concat([head(5, 3), cText('fmt'), cText('none'), cText('attStmt'), head(5, 0), cText('authData'), cBytes(authData)]);
      return { id: b64u(credId), rawId: b64u(credId), type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {},
        response: { clientDataJSON: b64u(clientData('webauthn.create', challenge)), attestationObject: b64u(att), transports: ['internal'] } };
    },
    assert(challenge: string, counter = 0, key: KeyObject = privateKey, flags = 0x05) {
      const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), counterBuf(counter)]);
      const cd = clientData('webauthn.get', challenge);
      const signature = sign('sha256', Buffer.concat([authData, sha(cd)]), key);
      return { id: b64u(credId), rawId: b64u(credId), type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {},
        response: { authenticatorData: b64u(authData), clientDataJSON: b64u(cd), signature: b64u(signature) } };
    },
  };
}

const post = (p: string, body?: unknown, headers: Record<string, string> = {}) => new NextRequest(`http://localhost/api/admin/passkey/${p}`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers });

async function addDevice(dev: ReturnType<typeof authenticator>, flags?: number) {
  const o = await regOptions(post('register/options', { password: 'right-password', label: 'Test MacBook' }));
  const { options } = await o.json();
  const nonce = /ol_pk_reg=([^;]+)/.exec(o.headers.get('set-cookie') ?? '')![1];
  return regVerify(post('register/verify', { label: 'Test MacBook', response: dev.register(options.challenge, flags) }, { cookie: `ol_pk_reg=${nonce}` }));
}
const newLoginChallenge = async () => (await (await loginOptions(post('login/options'))).json()).options.challenge as string;

beforeEach(() => {
  h.db = memorySupabase({ admin_passkeys: [], admin_passkey_challenges: [], rate_limits: [] });
  h.sent = [];
  process.env.INTAKE_ADMIN_SECRET = 'env-secret-for-tests';
  process.env.VERCEL_ENV = 'production';
});

describe('real WebAuthn round trip (software authenticator)', () => {
  it('registers, then signs in; a replayed or tampered response is refused', async () => {
    const dev = authenticator();
    expect((await addDevice(dev)).status).toBe(200);
    const saved = h.db.tables.admin_passkeys[0];
    expect(saved.credential_id).toBe(b64u(dev.credId));
    expect(saved.backed_up).toBe(false);

    const c1 = await newLoginChallenge();
    const good = dev.assert(c1);
    const ok = await loginVerify(post('login/verify', { response: good }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toContain('ol_admin_session=session-token');

    // the same signed response again: challenge already used
    expect((await loginVerify(post('login/verify', { response: good }))).status).toBe(401);

    // signed with a different key: refused
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    expect((await loginVerify(post('login/verify', { response: dev.assert(await newLoginChallenge(), 0, other) }))).status).toBe(401);

    // no user verification (Face ID / Touch ID not performed): refused
    expect((await loginVerify(post('login/verify', { response: dev.assert(await newLoginChallenge(), 0, undefined, 0x01) }))).status).toBe(401);
  });
  it('a synced passkey (backup flags) is stored as synced', async () => {
    const dev = authenticator();
    expect((await addDevice(dev, 0x5d)).status).toBe(200);
    expect(h.db.tables.admin_passkeys[0].backed_up).toBe(true);
  });
  it('a counter that rises is accepted and stored; one that falls is refused', async () => {
    const dev = authenticator();
    await addDevice(dev);
    expect((await loginVerify(post('login/verify', { response: dev.assert(await newLoginChallenge(), 5) }))).status).toBe(200);
    expect(h.db.tables.admin_passkeys[0].counter).toBe(5);
    expect((await loginVerify(post('login/verify', { response: dev.assert(await newLoginChallenge(), 3) }))).status).toBe(401);
  });
});
