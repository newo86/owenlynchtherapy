import { describe, it, expect, vi, beforeEach } from 'vitest';
import { memorySupabase } from './testing/memorySupabase';

const state = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./testing/memorySupabase').memorySupabase> }));
vi.mock('./supabase', () => ({ supabaseAdmin: { from: (n: string) => state.db.client.from(n) } }));

import { hashPassword, verifyHash, verifyAdminPassword, passwordProblem, savePassword, createResetToken, resetTokenOpen, claimResetToken, RESET_TTL_MS } from './adminPassword';

beforeEach(() => {
  state.db = memorySupabase({ admin_credentials: [], admin_password_resets: [] });
  process.env.INTAKE_ADMIN_SECRET = 'env-secret-for-tests';
});

describe('scrypt hash', () => {
  it('has the agreed format and verifies only the right password', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).toMatch(/^scrypt\$131072\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(Buffer.from(h.split('$')[5], 'base64')).toHaveLength(64);
    expect(await verifyHash('correct horse battery', h)).toBe(true);
    expect(await verifyHash('correct horse batterz', h)).toBe(false);
    expect(await verifyHash('x', 'scrypt$1$2')).toBe(false);
  });
  it('uses a fresh salt each time', async () => {
    expect(await hashPassword('same password here')).not.toBe(await hashPassword('same password here'));
  });
});

describe('which password counts', () => {
  it('no stored row: the env password, exactly as before', async () => {
    expect(await verifyAdminPassword('env-secret-for-tests')).toBe(true);
    expect(await verifyAdminPassword('nope')).toBe(false);
    expect(await verifyAdminPassword('')).toBe(false);
  });
  it('missing table: still the env password', async () => {
    state.db = memorySupabase({}, ['admin_credentials']);
    expect(await verifyAdminPassword('env-secret-for-tests')).toBe(true);
  });
  it('a stored row replaces the env password', async () => {
    expect(await savePassword('a brand new password')).toBe(true);
    expect(await verifyAdminPassword('a brand new password')).toBe(true);
    expect(await verifyAdminPassword('env-secret-for-tests')).toBe(false);
    expect(JSON.stringify(state.db.tables.admin_credentials)).not.toContain('a brand new password');
  });
  it('break-glass: deleting the row returns to the env password', async () => {
    await savePassword('a brand new password');
    state.db.tables.admin_credentials.length = 0;
    expect(await verifyAdminPassword('env-secret-for-tests')).toBe(true);
  });
});

describe('rules', () => {
  it('12 characters minimum and the two must match', () => {
    expect(passwordProblem('short')).toMatch(/12/);
    expect(passwordProblem('long enough password', 'different')).toMatch(/match/);
    expect(passwordProblem('long enough password', 'long enough password')).toBeNull();
  });
});

describe('reset tokens', () => {
  it('stores only a hash, opens, and is single use', async () => {
    const made = (await createResetToken())!;
    expect(JSON.stringify(state.db.tables.admin_password_resets)).not.toContain(made.token);
    expect(await resetTokenOpen(made.token)).toBe(true);
    expect(await claimResetToken(made.token)).toBe(true);
    expect(await claimResetToken(made.token)).toBe(false);
    expect(await resetTokenOpen(made.token)).toBe(false);
  });
  it('expires after 30 minutes', async () => {
    const t0 = new Date('2026-12-01T10:00:00Z');
    const made = (await createResetToken(t0))!;
    expect(await resetTokenOpen(made.token, new Date(t0.getTime() + RESET_TTL_MS - 1000))).toBe(true);
    expect(await resetTokenOpen(made.token, new Date(t0.getTime() + RESET_TTL_MS + 1000))).toBe(false);
    expect(await claimResetToken(made.token, new Date(t0.getTime() + RESET_TTL_MS + 1000))).toBe(false);
  });
  it('a new request invalidates older unused tokens', async () => {
    const first = (await createResetToken())!;
    const second = (await createResetToken())!;
    expect(await resetTokenOpen(first.token)).toBe(false);
    expect(await resetTokenOpen(second.token)).toBe(true);
  });
  it('a made-up token is not open; missing table gives null', async () => {
    expect(await resetTokenOpen('made-up')).toBe(false);
    state.db = memorySupabase({}, ['admin_password_resets']);
    expect(await createResetToken()).toBeNull();
  });
});
