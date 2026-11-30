// Client-safe wording and limits for "Ask clients to sign the agreement again".
// Shared by the email builder (server) and the dashboard's confirm step
// (browser), so what Owen previews is what the client gets. No Node imports.

export const SUBJECT = 'Please read and sign my updated therapy agreement';
export const LINK_VALID_DAYS = 30;
export const MAX_PER_CALL = 25;

/** The email's text, one string per paragraph (greeting first, sign-off last). */
export function agreementEmailLines(firstName: string, practitionerName: string): string[] {
  return [
    `Hi ${firstName},`,
    "As you're now seeing me at a new location, I'd ask you to read my updated therapeutic agreement and privacy policy and confirm you agree. Both are attached, and it takes about a minute.",
    `The link works for ${LINK_VALID_DAYS} days. If you have any questions, just reply to this email.`,
    'Thank you, and take care,',
    practitionerName,
  ];
}
