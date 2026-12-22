// The one rule for "Owen marks a session paid": which button is the main one.
// Every surface (desktop panel, phone session page, row menu, "Session done",
// "Did they pay?") asks here, so they cannot drift apart.
//
// Default: "Mark paid & email receipt". Plain "Mark paid" is the main choice for
// low-cost clients, when there is no email address, or when a receipt already
// went. Choosing the main button is still one explicit tap: nothing is emailed
// by this rule itself.

export type PaidAction = 'paid_receipt' | 'paid_only';
export type PaidOnlyReason = 'already_sent' | 'no_email' | 'low_cost';

export interface PaidDecision {
  action: PaidAction;
  /** Why plain "Mark paid" is the main button (null when the receipt one is). */
  reason: PaidOnlyReason | null;
  /** Whether emailing a receipt can be offered at all (main or secondary). */
  canEmail: boolean;
}

export function defaultPaidAction(
  client: { is_low_cost?: boolean | null; email?: string | null },
  session: { receipt_sent_at?: string | null },
): PaidDecision {
  if (session.receipt_sent_at) return { action: 'paid_only', reason: 'already_sent', canEmail: false };
  if (!client.email?.trim()) return { action: 'paid_only', reason: 'no_email', canEmail: false };
  if (client.is_low_cost) return { action: 'paid_only', reason: 'low_cost', canEmail: true };
  return { action: 'paid_receipt', reason: null, canEmail: true };
}

/** What Owen reads when the payment was recorded but the receipt did not go. */
export function receiptFailedText(why?: unknown, lead = 'Marked paid'): string {
  const reason = typeof why === 'string' && why ? why : 'emails may be switched off, or the email service refused it.';
  return `${lead}. The receipt didn’t send: ${reason}`;
}
