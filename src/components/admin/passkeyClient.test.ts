import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ next: null as unknown as () => Promise<Response> }));
vi.mock('./api', () => ({ adminFetch: () => h.next() }));
vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: async () => ({ id: 'x' }), startRegistration: async () => ({}) }));

import { fetchLoginOptions, signInWithPasskey, passkeyIsHere, rememberPasskeyHere } from './passkeyClient';

const json = (status: number, body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } });
});

describe('fetching sign-in options (the screen shows the error and "Try again" instead of a dead button)', () => {
  it('returns options on success', async () => {
    h.next = json(200, { options: { challenge: 'c' } });
    expect(await fetchLoginOptions()).toEqual({ options: { challenge: 'c' } });
  });
  it.each([[503, 'Passkeys are not available here.'], [429, 'Too many attempts.']])('returns the server\'s message for %i', async (status, error) => {
    h.next = json(status, { error });
    expect(await fetchLoginOptions()).toEqual({ error });
  });
  it('returns a calm message when offline', async () => {
    h.next = () => Promise.reject(new Error('offline'));
    expect(await fetchLoginOptions()).toEqual({ error: expect.stringMatching(/No connection/) });
  });
});

describe('the on-this-device flag', () => {
  it('is cleared when the server gives the generic not-recognised reply, kept on other failures', async () => {
    rememberPasskeyHere();
    h.next = json(429, { error: 'Too many' });
    await signInWithPasskey({ challenge: 'c' } as never, 'Face ID');
    expect(passkeyIsHere()).toBe(true);
    h.next = json(401, { error: 'nope' });
    await signInWithPasskey({ challenge: 'c' } as never, 'Face ID');
    expect(passkeyIsHere()).toBe(false);
  });
});
