import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { memorySupabase } from './testing/memorySupabase';

const state = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./testing/memorySupabase').memorySupabase> }));
vi.mock('./supabase', () => ({ supabaseAdmin: { from: (n: string) => state.db.client.from(n) } }));
import { verifyStored } from './adminMfa';

// RFC 4226 code for a base32 secret at a given step (same maths as totp.ts).
const SECRET = 'JBSWY3DPEHPK3PXP';
function codeAt(step: number): string {
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of SECRET) { value = (value << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; } }
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', Buffer.from(out)).update(buf).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-01T12:00:10Z'));
  state.db = memorySupabase({ admin_mfa: [{ owner: 'admin', secret: SECRET, enabled: true, last_step: null }] });
});
afterEach(() => vi.useRealTimers());
const step = () => Math.floor(Date.now() / 30_000);

describe('a two-factor code can be used once', () => {
  it('the same code is refused the second time', async () => {
    expect(await verifyStored(codeAt(step()))).toBe(true);
    expect(await verifyStored(codeAt(step()))).toBe(false);
  });
  it('an older step than the last accepted one is refused; a newer one works', async () => {
    expect(await verifyStored(codeAt(step()))).toBe(true);
    expect(await verifyStored(codeAt(step() - 1))).toBe(false);
    expect(await verifyStored(codeAt(step() + 1))).toBe(true);
  });
  it('two requests with one code: only one wins', async () => {
    const code = codeAt(step());
    const [a, b] = await Promise.all([verifyStored(code), verifyStored(code)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });
  it('a wrong code is refused', async () => {
    expect(await verifyStored('000000')).toBe(false);
  });
});
