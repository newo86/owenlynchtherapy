// "Ask clients to sign the agreement again": how a client's status reads on the
// dashboard. Pure; dates are Dublin, no clock times.

export interface AgreementStatus {
  client_id: string;
  state: 'not_sent' | 'sending' | 'sent' | 'signed';
  sent_at: string | null;
  signed_at: string | null;
}

export const NOT_SENT = (client_id: string): AgreementStatus => ({ client_id, state: 'not_sent', sent_at: null, signed_at: null });

/** "2 Dec" (or "2 Dec 2026" with the year). */
export function agreementDay(iso: string, withYear = false): string {
  return new Date(iso).toLocaleDateString('en-IE', {
    day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'Europe/Dublin',
  });
}

/** List wording: "Signed 2 Dec", "Sent 1 Dec, not signed", "Not sent". */
export function statusLabel(s: AgreementStatus): string {
  if (s.state === 'signed' && s.signed_at) return `Signed ${agreementDay(s.signed_at)}`;
  if (s.state === 'sent' && s.sent_at) return `Sent ${agreementDay(s.sent_at)}, not signed`;
  if (s.state === 'sending') return 'Sending, not confirmed';
  return 'Not sent';
}

/** Client page line, or null when they were never asked. */
export function clientLine(s: AgreementStatus | undefined): string | null {
  if (!s) return null;
  if (s.state === 'signed' && s.signed_at) return `Agreement: signed ${agreementDay(s.signed_at, true)}`;
  if (s.state === 'sent' && s.sent_at) return `Agreement: sent ${agreementDay(s.sent_at)}, not signed yet`;
  if (s.state === 'sending') return 'Agreement: sending, not confirmed';
  return null;
}

export const SKIP_TEXT: Record<string, string> = {
  recently_sent: 'asked in the last 7 days and not signed yet',
  no_email: 'no email address',
  not_active: 'not an active client',
  not_found: 'client not found',
};
