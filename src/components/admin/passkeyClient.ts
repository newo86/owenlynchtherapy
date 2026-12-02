'use client';

import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { adminFetch } from './api';

// Browser side of passkey sign-in. Nothing here decides who gets in: the server
// checks everything. These helpers run the Face ID / Touch ID prompt and turn
// the outcome into calm, plain wording.
//
// IMPORTANT (iOS Safari): the WebAuthn prompt must start straight from the tap.
// So the server options are fetched BEFORE the tap (prefetch / a first step),
// and the click handler calls startAuthentication / startRegistration first,
// with no await ahead of it.

export type PlatformKind = 'face' | 'touch' | 'device';

/** Which biometric to name: "Face ID" only on an iPhone, "Touch ID" on a Mac, otherwise "this device". */
export function platformKind(ua: string, touchPoints: number): PlatformKind {
  if (/iPhone/i.test(ua)) return 'face';
  if (/iPad/i.test(ua)) return 'device';
  // iPadOS 13+ presents as a Mac with a touch screen.
  if (/Macintosh/i.test(ua)) return touchPoints > 1 ? 'device' : 'touch';
  return 'device';
}
export const PLATFORM_WORDS: Record<PlatformKind, string> = { face: 'Face ID', touch: 'Touch ID', device: 'this device' };

// Remembered on THIS device only (a convenience: which view to show first).
// It grants nothing; the server checks the passkey itself.
const HERE_KEY = 'ol_passkey_here';
export function rememberPasskeyHere() { try { localStorage.setItem(HERE_KEY, '1'); } catch { /* private mode */ } }
export function forgetPasskeyHere() { try { localStorage.removeItem(HERE_KEY); } catch { /* private mode */ } }
export function passkeyIsHere(): boolean { try { return localStorage.getItem(HERE_KEY) === '1'; } catch { return false; } }

/** Does this browser have a built-in Face ID / Touch ID style authenticator? */
export async function platformAuthenticatorAvailable(): Promise<boolean> {
  try {
    if (typeof window === 'undefined' || !window.PublicKeyCredential) return false;
    return Boolean(await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.());
  } catch {
    return false;
  }
}

/** The sign-in screen offers a passkey only if the site, the tables and this browser all can. */
export async function passkeysUsable(): Promise<boolean> {
  try {
    if (!(await platformAuthenticatorAvailable())) return false;
    const res = await adminFetch('/api/admin/passkey/status', { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return false;
    return Boolean((await res.json()).available);
  } catch {
    return false;
  }
}

export type LoginOptions = Parameters<typeof startAuthentication>[0]['optionsJSON'];
type RegOptions = Parameters<typeof startRegistration>[0]['optionsJSON'];

export const NOT_WORKED = 'That did not work. You can use your password instead.';

/** Fetch sign-in options ahead of the tap. Options last 5 minutes on the server. */
export async function fetchLoginOptions(): Promise<{ options: LoginOptions } | { error: string }> {
  try {
    const res = await adminFetch('/api/admin/passkey/login/options', { method: 'POST' });
    const json = await res.json().catch(() => ({})) as { options?: LoginOptions; error?: string };
    return res.ok && json.options ? { options: json.options } : { error: json.error ?? NOT_WORKED };
  } catch {
    return { error: 'No connection. You can use your password instead.' };
  }
}

export type PasskeyResult = { ok: true } | { ok: false; cancelled?: boolean; error: string };

/** Was the prompt dismissed, timed out, or is there nothing set up on this device? (Safari reports all of these as NotAllowedError.) */
function cancelled(err: unknown): boolean {
  const e = err as { name?: string; code?: string; cause?: { name?: string } };
  const name = e?.cause?.name ?? e?.name;
  return name === 'NotAllowedError' || e?.code === 'ERROR_CEREMONY_ABORTED';
}

/**
 * Run the prompt with options fetched earlier. Call this DIRECTLY from the
 * click handler: startAuthentication is the first thing it does.
 */
export async function signInWithPasskey(options: LoginOptions, words: string): Promise<PasskeyResult> {
  let response;
  try {
    response = await startAuthentication({ optionsJSON: options });
  } catch (err) {
    return cancelled(err)
      ? { ok: false, cancelled: true, error: `${words === 'this device' ? 'That' : words} didn’t finish, or this device isn’t set up for it yet. Try again, or use your password.` }
      : { ok: false, error: NOT_WORKED };
  }
  try {
    const res = await adminFetch('/api/admin/passkey/login/verify', { method: 'POST', body: JSON.stringify({ response }) });
    if (res.ok) { rememberPasskeyHere(); return { ok: true }; }
    // The generic "not recognised" reply (unknown, removed or refused): stop
    // defaulting to the passkey view on this device.
    if (res.status === 401) forgetPasskeyHere();
    const json = await res.json().catch(() => ({})) as { error?: string };
    return { ok: false, error: json.error ?? NOT_WORKED };
  } catch {
    return { ok: false, error: 'No connection. You can use your password instead.' };
  }
}

// ── Add this device (Settings > Account): two steps, so the prompt is a tap ──

/** Step 1: password (+ code) and a name; the server hands back options. */
export async function startAddPasskey(input: { password: string; code: string; label: string }): Promise<{ ok: true; options: RegOptions; label: string } | { ok: false; error: string; mfaRequired?: boolean }> {
  try {
    const res = await adminFetch('/api/admin/passkey/register/options', { method: 'POST', body: JSON.stringify(input) });
    const json = await res.json().catch(() => ({})) as { options?: RegOptions; label?: string; error?: string; mfaRequired?: boolean };
    if (!res.ok || !json.options) return { ok: false, error: json.error ?? 'That did not work. Nothing was changed.', mfaRequired: json.mfaRequired };
    return { ok: true, options: json.options, label: json.label ?? input.label };
  } catch {
    return { ok: false, error: 'No connection. Nothing was changed.' };
  }
}

/** Step 2: call DIRECTLY from the "Continue" tap. */
export async function finishAddPasskey(options: RegOptions, label: string, method = 'Face ID or Touch ID'): Promise<PasskeyResult> {
  let response;
  try {
    response = await startRegistration({ optionsJSON: options });
  } catch (err) {
    if ((err as { code?: string })?.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') {
      return { ok: false, error: 'This device can already sign in with Face ID or Touch ID, shared from your other Apple device. Nothing to do.' };
    }
    return cancelled(err)
      ? { ok: false, cancelled: true, error: `That didn’t finish, or this device isn’t set up for ${method} yet. Nothing was changed.` }
      : { ok: false, error: `This device couldn’t set up ${method}. Nothing was changed.` };
  }
  try {
    const res = await adminFetch('/api/admin/passkey/register/verify', { method: 'POST', body: JSON.stringify({ response, label }) });
    if (res.ok) { rememberPasskeyHere(); return { ok: true }; }
    const json = await res.json().catch(() => ({})) as { error?: string };
    return { ok: false, error: json.error ?? 'That did not work. Nothing was changed.' };
  } catch {
    return { ok: false, error: 'No connection. Nothing was changed.' };
  }
}
