'use client';

import { startAuthentication, startRegistration } from '@simplewebauthn/browser';

// Browser side of passkey sign-in. Nothing here decides who gets in: the server
// checks everything. These helpers only run the Face ID / Touch ID prompt and
// turn the outcome into calm, plain wording.

export type PlatformKind = 'face' | 'touch' | 'device';

/** Which biometric to name on the button, from the browser's own description of itself. */
export function platformKind(ua: string, touchPoints: number): PlatformKind {
  if (/iPhone|iPad/i.test(ua)) return 'face';
  // iPadOS 13+ presents as a Mac with a touch screen.
  if (/Macintosh/i.test(ua)) return touchPoints > 1 ? 'face' : 'touch';
  return 'device';
}
export const PLATFORM_WORDS: Record<PlatformKind, string> = { face: 'Face ID', touch: 'Touch ID', device: 'this device' };

/** The sign-in screen offers a passkey only if the site, the tables and this browser all can. */
export async function passkeysUsable(): Promise<boolean> {
  try {
    if (typeof window === 'undefined' || !window.PublicKeyCredential) return false;
    const ok = await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.();
    if (!ok) return false;
    const res = await fetch('/api/admin/passkey/status', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (!res.ok) return false;
    return Boolean((await res.json()).available);
  } catch {
    return false;
  }
}

export type PasskeyResult = { ok: true } | { ok: false; cancelled?: boolean; error: string };

const NOT_WORKED = 'That did not work. You can use your password instead.';

function describe(err: unknown): { cancelled: boolean } {
  const e = err as { name?: string; code?: string; cause?: { name?: string } };
  const name = e?.cause?.name ?? e?.name;
  return { cancelled: name === 'NotAllowedError' || e?.code === 'ERROR_CEREMONY_ABORTED' };
}

export async function signInWithPasskey(): Promise<PasskeyResult> {
  try {
    const optRes = await fetch('/api/admin/passkey/login/options', { method: 'POST', cache: 'no-store' });
    const optJson = await optRes.json().catch(() => ({})) as { options?: Parameters<typeof startAuthentication>[0]['optionsJSON']; error?: string };
    if (!optRes.ok || !optJson.options) return { ok: false, error: optJson.error ?? NOT_WORKED };
    let response;
    try {
      response = await startAuthentication({ optionsJSON: optJson.options });
    } catch (err) {
      return describe(err).cancelled
        ? { ok: false, cancelled: true, error: 'Sign-in was cancelled, or no passkey was found on this device. You can try again or use your password.' }
        : { ok: false, error: NOT_WORKED };
    }
    const res = await fetch('/api/admin/passkey/login/verify', {
      method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ response }),
    });
    if (res.ok) return { ok: true };
    const json = await res.json().catch(() => ({})) as { error?: string };
    return { ok: false, error: json.error ?? NOT_WORKED };
  } catch {
    return { ok: false, error: 'No connection. You can use your password instead.' };
  }
}

/** Settings > Account: re-check the password (and code), then the Face ID / Touch ID prompt, then save. */
export async function addPasskey(input: { password: string; code: string; label: string }): Promise<PasskeyResult & { mfaRequired?: boolean }> {
  const post = (path: string, body: unknown) => fetch(path, {
    method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const optRes = await post('/api/admin/passkey/register/options', input);
    const optJson = await optRes.json().catch(() => ({})) as { options?: Parameters<typeof startRegistration>[0]['optionsJSON']; label?: string; error?: string; mfaRequired?: boolean };
    if (!optRes.ok || !optJson.options) return { ok: false, error: optJson.error ?? 'That did not work. Nothing was changed.', mfaRequired: optJson.mfaRequired };
    let response;
    try {
      response = await startRegistration({ optionsJSON: optJson.options });
    } catch (err) {
      const e = err as { code?: string };
      if (e?.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') {
        return { ok: false, error: 'This device is already added, so there is nothing to do.' };
      }
      return { ok: false, cancelled: describe(err).cancelled, error: describe(err).cancelled ? 'Cancelled. Nothing was changed.' : 'This device could not make a passkey. Nothing was changed.' };
    }
    const res = await post('/api/admin/passkey/register/verify', { response, label: optJson.label ?? input.label });
    if (res.ok) return { ok: true };
    const json = await res.json().catch(() => ({})) as { error?: string };
    return { ok: false, error: json.error ?? 'That did not work. Nothing was changed.' };
  } catch {
    return { ok: false, error: 'No connection. Nothing was changed.' };
  }
}
