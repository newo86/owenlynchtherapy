import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
const durable = vi.fn();
let ip = '10.0.0.1';
let ipCounter = 0;

vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-forwarded-for': ip }) }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); },
}));
vi.mock('@/lib/rateLimitDurable', () => ({ rateLimitDurable: () => durable() }));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send } }) }));

import { submitContactForm } from './actions';
import { initialContactState } from './contactFormState';

const good = {
  firstName: 'Aoife', lastName: 'Example', email: 'aoife@example.com',
  phone: '000 000', message: 'A made-up message.\nSecond line.',
};
const submit = (over: Record<string, string> = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ ...good, ...over })) fd.set(k, v);
  return submitContactForm(initialContactState, fd);
};

let logged: string;
beforeEach(() => {
  ip = `10.0.0.${++ipCounter}`;
  vi.clearAllMocks();
  vi.stubEnv('TURNSTILE_SECRET_KEY', '');
  vi.stubEnv('EMAILS_ENABLED', 'true');
  durable.mockResolvedValue(true);
  send.mockResolvedValue({ data: { id: '1' }, error: null });
  logged = '';
  vi.spyOn(console, 'error').mockImplementation((...a) => { logged += a.join(' '); });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('contact form action', () => {
  it('sends and redirects to ?sent=1', async () => {
    await expect(submit()).rejects.toThrow('REDIRECT /contact?sent=1');
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].subject).toBe('New enquiry from Aoife Example');
  });

  it('treats a filled honeypot as success without sending', async () => {
    await expect(submit({ website: 'spam' })).rejects.toThrow('REDIRECT /contact?sent=1');
    expect(send).not.toHaveBeenCalled();
  });

  it('returns a message per empty field and keeps what was typed', async () => {
    const state = await submit({ firstName: ' ', message: '' });
    expect(Object.keys(state.errors)).toEqual(['firstName', 'message']);
    expect(state.values).toEqual({ ...good, firstName: ' ', message: '' });
    expect(state.formError).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('explains a bad email address', async () => {
    const state = await submit({ email: 'aoife@' });
    expect(state.errors).toEqual({ email: "That email address doesn't look right. Please check it." });
    expect(state.values).toEqual({ ...good, email: 'aoife@' });
  });

  it('keeps the message when rate limited', async () => {
    durable.mockResolvedValue(false);
    const state = await submit();
    expect(state.formError).toContain('wait 15 minutes');
    expect(state.values).toEqual(good);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the message when the security check is missing, fails or is unreachable', async () => {
    vi.stubEnv('TURNSTILE_SECRET_KEY', 'made-up');
    const missing = await submit();
    expect(missing.formError).toContain('security check');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => ({ success: false }) }));
    const failed = await submit({ 'cf-turnstile-response': 'token' });
    expect(failed.formError).toContain('security check');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const unreachable = await submit({ 'cf-turnstile-response': 'token' });
    expect(unreachable.formError).toContain("wasn't sent");
    expect(unreachable.values).toEqual(good);
    expect(send).not.toHaveBeenCalled();
  });

  it('never says thank you when emails are switched off', async () => {
    vi.stubEnv('EMAILS_ENABLED', 'false');
    const state = await submit();
    expect(state.formError).toContain("wasn't sent");
    expect(state.values).toEqual(good);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the message when the email service fails, and logs nothing typed', async () => {
    send.mockResolvedValue({ data: null, error: { name: 'api_error', message: 'bad aoife@example.com' } });
    expect((await submit()).values).toEqual(good);
    send.mockRejectedValue(new Error('A made-up message.'));
    const state = await submit();
    expect(state.formError).toContain("wasn't sent");
    expect(state.values).toEqual(good);
    expect(logged).not.toMatch(/aoife|Example|made-up message/i);
  });
});
