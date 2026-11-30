// "Ask clients to sign the agreement again": how a client's status reads on the
// dashboard. Pure. One date style: "28 Nov", with the year only when it is not
// the current year (Dublin). No clock times appear here.

export interface AgreementStatus {
  client_id: string;
  state: 'not_sent' | 'sending' | 'sent' | 'signed';
  asked_at: string | null;
  sent_at: string | null;
  signed_at: string | null;
}

export const NOT_SENT = (client_id: string): AgreementStatus => ({ client_id, state: 'not_sent', asked_at: null, sent_at: null, signed_at: null });

const DAY_MS = 86_400_000;
const dublinYear = (d: Date) => Number(d.toLocaleDateString('en-GB', { year: 'numeric', timeZone: 'Europe/Dublin' }));

/** "28 Nov", or "28 Nov 2025" when that is not this year. */
export function agreementDay(iso: string | Date, now: Date = new Date()): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return d.toLocaleDateString('en-IE', {
    day: 'numeric', month: 'short', ...(dublinYear(d) === dublinYear(now) ? {} : { year: 'numeric' }), timeZone: 'Europe/Dublin',
  });
}

/** The first day Owen can ask again, or null when asking is fine (never asked,
 *  signed, or asked 7 or more days ago). Matches the server's 7-day rule. */
export function askAgainFrom(s: AgreementStatus | undefined, now: Date = new Date()): Date | null {
  if (!s || (s.state !== 'sent' && s.state !== 'sending') || !s.asked_at) return null;
  const until = new Date(new Date(s.asked_at).getTime() + 7 * DAY_MS);
  return until.getTime() > now.getTime() ? until : null;
}

/** List wording: "Signed 2 Dec", "Sent 1 Dec, not signed", "Not sent". */
export function statusLabel(s: AgreementStatus, now: Date = new Date()): string {
  if (s.state === 'signed' && s.signed_at) return `Signed ${agreementDay(s.signed_at, now)}`;
  if (s.state === 'sent' && s.sent_at) return `Sent ${agreementDay(s.sent_at, now)}, not signed`;
  if (s.state === 'sending') return 'Sending, not confirmed';
  return 'Not sent';
}

/** Why a client can't be ticked yet, or null. */
export function blockedReason(s: AgreementStatus | undefined, now: Date = new Date()): string | null {
  const from = askAgainFrom(s, now);
  return from ? `You can ask again from ${agreementDay(from, now)}` : null;
}

/** Client page line; never empty. */
export function clientLine(s: AgreementStatus | undefined, now: Date = new Date()): string {
  if (!s || s.state === 'not_sent') return 'Agreement: not asked again yet';
  if (s.state === 'signed' && s.signed_at) return `Agreement: signed ${agreementDay(s.signed_at, now)}`;
  const from = askAgainFrom(s, now);
  const tail = from ? `. You can ask again from ${agreementDay(from, now)}.` : '';
  if (s.state === 'sent' && s.sent_at) return `Agreement: sent ${agreementDay(s.sent_at, now)}, not signed yet${tail}`;
  if (s.state === 'sending') return `Agreement: sending, not confirmed${tail}`;
  return 'Agreement: not asked again yet';
}

export const SKIP_TEXT: Record<string, string> = {
  recently_sent: 'asked in the last 7 days and not signed yet',
  no_email: 'no email address',
  not_active: 'not an active client',
  not_found: 'client not found',
};
