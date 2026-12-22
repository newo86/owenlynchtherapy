import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const jar = new Map<string, string>();
const scheduled: Array<() => Promise<void>> = [];
const saveTokens = vi.fn();
const getToken = vi.fn();
const send = vi.fn();
const getConnectedEmail = vi.fn();

vi.mock('next/server', async (actual) => ({
  ...(await actual<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => { scheduled.push(fn); },
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => { jar.set(n, v); },
    delete: (n: string) => { jar.delete(n); },
  }),
}));
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/googleOAuth', () => ({
  saveTokens: (...a: unknown[]) => saveTokens(...a),
  getOAuthClient: () => ({ getToken }),
  getConnectedEmail: () => getConnectedEmail(),
  buildAuthUrl: (s: string) => `https://accounts.example/auth?state=${s}`,
}));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send } }) }));

import { GET } from '@/app/api/auth/google/callback/route';
import { POST } from '@/app/api/auth/google/route';
import { issueOAuthState, OAUTH_STATE_TTL_SECONDS } from '@/lib/googleOAuthState';
import { CONTACT_EMAIL } from '@/lib/emailTemplates';

const callback = async (state: string | null) => {
  const q = new URLSearchParams({ code: 'made-up-code', ...(state ? { state } : {}) });
  const res = await GET(new NextRequest(`https://example.test/api/auth/google/callback?${q}`));
  for (const fn of scheduled.splice(0)) await fn();
  return new URL(res.headers.get('location')!);
};
const withCookie = (state: string) => { jar.set('google_oauth_state', state); return state; };

const expectRejected = (url: URL) => {
  expect(url.searchParams.get('reason')).toBe('state_mismatch');
  expect(getToken).not.toHaveBeenCalled();
  expect(saveTokens).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
};

beforeEach(() => {
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI']) vi.stubEnv(k, 'made-up');
  vi.stubEnv('SESSION_SIGNING_KEY', 'test-signing-secret');
  jar.clear();
  scheduled.length = 0;
  vi.clearAllMocks();
  getToken.mockResolvedValue({ tokens: { access_token: 'secret-access', refresh_token: 'secret-refresh' } });
  getConnectedEmail.mockResolvedValue('diary@example.com');
  send.mockResolvedValue({ data: { id: '1' }, error: null });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Google OAuth state', () => {
  it('rejects a forged matching pair', async () => {
    expectRejected(await callback(withCookie('forged-value')));
    expectRejected(await callback(withCookie(`nonce.${Date.now() + 60_000}.made-up-signature`)));
  });

  it('rejects a state signed with a different secret', async () => {
    vi.stubEnv('SESSION_SIGNING_KEY', 'someone-elses-secret');
    const foreign = issueOAuthState()!;
    vi.stubEnv('SESSION_SIGNING_KEY', 'test-signing-secret');
    expectRejected(await callback(withCookie(foreign)));
  });

  it('rejects an expired state', async () => {
    const old = issueOAuthState(Date.now() - OAUTH_STATE_TTL_SECONDS * 1000 - 1)!;
    expectRejected(await callback(withCookie(old)));
  });

  it('rejects a tampered state', async () => {
    const [nonce, expiry, sig] = issueOAuthState()!.split('.');
    expectRejected(await callback(withCookie(`${nonce}.${Number(expiry) + 1}.${sig}`)));
    expectRejected(await callback(withCookie(`x${nonce}.${expiry}.${sig}`)));
  });

  it('rejects a missing cookie, and a cookie that differs', async () => {
    expectRejected(await callback(issueOAuthState()!));
    withCookie(issueOAuthState()!);
    expectRejected(await callback(issueOAuthState()!));
  });

  it('connects with the state the start route issued, and tells the practice', async () => {
    const res = await POST(new NextRequest('https://example.test/api/auth/google', { method: 'POST' }));
    const state = new URL((await res.json()).url).searchParams.get('state')!;
    expect(jar.get('google_oauth_state')).toBe(state);

    const url = await callback(state);
    expect(url.searchParams.get('gcal')).toBe('connected');
    expect(saveTokens).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    const mail = send.mock.calls[0][0];
    expect(mail.to).toBe(CONTACT_EMAIL);
    expect(mail.text).toContain('diary@example.com');
    expect(mail.text).toContain('Change your password, then press Sign out everywhere');
    expect(JSON.stringify(mail)).not.toMatch(/secret-access|secret-refresh|made-up-code/);
    expect(jar.has('google_oauth_state')).toBe(false);
  });

  it('still sends the notice when the address cannot be read', async () => {
    getConnectedEmail.mockRejectedValue(new Error('no'));
    await callback(withCookie(issueOAuthState()!));
    expect(send.mock.calls[0][0].text).toContain("couldn't be read");
  });

  it('announces every connection, even when a state is used twice', async () => {
    const state = withCookie(issueOAuthState()!);
    await callback(state);
    await callback(withCookie(state));
    const keys = send.mock.calls.map(c => (c[1] as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  it('still connects when the email fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    send.mockRejectedValue(new Error('down'));
    const url = await callback(withCookie(issueOAuthState()!));
    expect(url.searchParams.get('gcal')).toBe('connected');
    expect(saveTokens).toHaveBeenCalledOnce();
  });
});
