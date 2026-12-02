import { getResend } from '@/lib/resend';
import { EMAIL_FROM, CONTACT_EMAIL } from '@/lib/emailTemplates';
import { escapeHtml } from '@/lib/sanitise';
import { SITE_URL } from '@/practice.config';

// The two dashboard-password emails. They go ONLY to the practice address
// (never anything from a request), through getResend() so the kill switch
// applies. No password, hash or client data is ever in them.

// "19:57 on 30 Nov" (Dublin, 24-hour).
const when = (d: Date) => {
  const o = { timeZone: 'Europe/Dublin' } as const;
  const clock = d.toLocaleTimeString('en-GB', { ...o, hour12: false, hour: '2-digit', minute: '2-digit' });
  const day = d.toLocaleDateString('en-IE', { ...o, day: 'numeric', month: 'short' });
  return `${clock} on ${day}`;
};

const wrap = (inner: string) => `<div style="font-family:Arial,sans-serif;max-width:540px;margin:0 auto;padding:24px;color:#333;font-size:15px;line-height:1.6;">${inner}</div>`;

export function resetEmail(token: string, now: Date) {
  const url = `${SITE_URL}/admin/reset#t=${encodeURIComponent(token)}`;
  const time = when(now);
  const text = `A password reset was asked for on the dashboard sign-in screen at ${time}.\n\nReset it here (the link works for 30 minutes):\n${url}\n\nIf this wasn't you, ignore this email; your password hasn't changed.\n`;
  const html = wrap(`<p>A password reset was asked for on the dashboard sign-in screen at ${escapeHtml(time)}.</p>
<p><a href="${escapeHtml(url)}" style="display:inline-block;background:#2A4D3C;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;">Reset your password</a></p>
<p>The link works for 30 minutes.</p>
<p>If this wasn't you, ignore this email; your password hasn't changed.</p>`);
  return { subject: 'Reset your dashboard password', text, html };
}

export function changedEmail(now: Date, signedOut: 'every device' | 'your other devices' = 'every device') {
  const time = when(now);
  const text = `Your dashboard password was changed at ${time}, and you were signed out on ${signedOut}.\n\nIf this wasn't you, reset it now from the sign-in screen (Forgot password?), then check two-factor is on in Settings.\n`;
  const html = wrap(`<p>Your dashboard password was changed at ${escapeHtml(time)}, and you were signed out on ${signedOut}.</p>
<p>If this wasn't you, reset it now from the sign-in screen (Forgot password?), then check two-factor is on in Settings.</p>`);
  return { subject: 'Your dashboard password was changed', text, html };
}

// ── Security notices to the practice address (sign-in, lockout, backup) ──
// Same rules: fixed recipient, through getResend(), no client data, and no IP
// or device details.

export function signInEmail(now: Date, passkeyLabel?: string) {
  const time = when(now);
  // Password sign-in wording is unchanged; a passkey sign-in says how.
  const how = passkeyLabel ? ` with Face ID / Touch ID on ${passkeyLabel}` : '';
  const text = `New sign-in to your dashboard${how} at ${time}.\n\nIf this wasn't you: Settings, Account, Sign out on all devices, then change your password.\n`;
  const html = wrap(`<p>New sign-in to your dashboard${escapeHtml(how)} at ${escapeHtml(time)}.</p>
<p>If this wasn't you: Settings, Account, Sign out on all devices, then change your password.</p>`);
  return { subject: 'New sign-in to your dashboard', text, html };
}

// Sign-in devices (passkeys). The label is typed by Owen, so it is escaped in
// the HTML. No IP or device details beyond that label.
export function passkeyAddedEmail(label: string, now: Date) {
  const time = when(now);
  const text = `A new device was added for signing in: ${label} (at ${time}).\n\nIf this wasn't you, remove it in Settings > Account and change your password.\n`;
  const html = wrap(`<p>A new device was added for signing in: <b>${escapeHtml(label)}</b> (at ${escapeHtml(time)}).</p>
<p>If this wasn't you, remove it in Settings &gt; Account and change your password.</p>`);
  return { subject: 'A new device was added for signing in', text, html };
}

export function passkeyRemovedEmail(label: string, now: Date) {
  const time = when(now);
  const text = `A sign-in device was removed: ${label} (at ${time}).\n\nIt now needs your password and authenticator code to sign in. If this wasn't you: Settings, Account, Sign out on all devices, then change your password.\n`;
  const html = wrap(`<p>A sign-in device was removed: <b>${escapeHtml(label)}</b> (at ${escapeHtml(time)}).</p>
<p>It now needs your password and authenticator code to sign in. If this wasn't you: Settings, Account, Sign out on all devices, then change your password.</p>`);
  return { subject: 'A sign-in device was removed', text, html };
}

export function signInPausedEmail(now: Date) {
  const time = when(now);
  const text = `Dashboard sign-in has been paused for an hour (from ${time}) after many wrong passwords.\n\nIf this was you, wait an hour and try again. If it wasn't, nothing was let in; consider changing your password once you are signed in.\n`;
  const html = wrap(`<p>Dashboard sign-in has been paused for an hour (from ${escapeHtml(time)}) after many wrong passwords.</p>
<p>If this was you, wait an hour and try again. If it wasn't, nothing was let in; consider changing your password once you are signed in.</p>`);
  return { subject: 'Dashboard sign-in paused for an hour', text, html };
}

export function backupEmail(now: Date) {
  const time = when(now);
  const text = `A full backup of the practice data was downloaded from your dashboard at ${time}.\n\nIf this wasn't you: Settings, Account, Sign out on all devices, then change your password.\n`;
  const html = wrap(`<p>A full backup of the practice data was downloaded from your dashboard at ${escapeHtml(time)}.</p>
<p>If this wasn't you: Settings, Account, Sign out on all devices, then change your password.</p>`);
  return { subject: 'Practice backup downloaded', text, html };
}

/** Sends to the practice address. Returns whether it was handed to the email service. */
export async function sendAdminPasswordEmail(mail: { subject: string; text: string; html: string }, idempotencyKey: string): Promise<boolean> {
  try {
    const r = await getResend().emails.send({ from: EMAIL_FROM, to: CONTACT_EMAIL, ...mail }, { idempotencyKey });
    return !r.error;
  } catch {
    console.error('[adminPassword] email failed');
    return false;
  }
}
