import { escapeHtml } from '@/lib/sanitise';

// Notice to the practice address that a Google Calendar was connected. Sent
// with sendAdminPasswordEmail (fixed recipient, through getResend()). No tokens
// or client data are ever in it.

const UNDO = "If this wasn't you: open Settings, Account and privacy. Change your password, then press Sign out everywhere. Sign back in and press Disconnect under Google Calendar.";

export function calendarConnectedEmail(account: string | null, now: Date) {
  const o = { timeZone: 'Europe/Dublin' } as const;
  const clock = now.toLocaleTimeString('en-GB', { ...o, hour12: false, hour: '2-digit', minute: '2-digit' });
  const day = now.toLocaleDateString('en-IE', { ...o, day: 'numeric', month: 'short' });
  const what = `A Google Calendar was connected to your dashboard at ${clock} on ${day}.`;
  const who = account ? `Google account: ${account}` : "The Google account's address couldn't be read.";
  const text = `${what}\n${who}\n\n${UNDO}\n`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:540px;margin:0 auto;padding:24px;color:#333;font-size:15px;line-height:1.6;"><p>${escapeHtml(what)}<br>${escapeHtml(who)}</p>
<p>${escapeHtml(UNDO)}</p></div>`;
  return { subject: 'A Google Calendar was connected to your dashboard', text, html };
}
