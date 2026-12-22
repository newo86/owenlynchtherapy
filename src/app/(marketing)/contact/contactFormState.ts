// Shapes shared by the contact form and its server action (a 'use server'
// file may only export async functions, so these live here).

export const CONTACT_FIELDS = ['firstName', 'lastName', 'email', 'phone', 'message'] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];

export interface ContactState {
  /** What the visitor typed, handed back so a failed attempt loses nothing. */
  values: Record<ContactField, string>;
  errors: Partial<Record<ContactField, string>>;
  /** A problem that isn't about one field. */
  formError: string | null;
}

export const initialContactState: ContactState = {
  values: { firstName: '', lastName: '', email: '', phone: '', message: '' },
  errors: {},
  formError: null,
};

export const NOT_SENT = "Sorry, your message wasn't sent. Please try again.";
/** The connection dropped: the message may in fact have arrived. */
export const MAYBE_NOT_SENT = 'Sorry, the connection dropped and your message may not have been sent. Please try again.';

export function typedValues(formData: FormData): ContactState['values'] {
  const values = { ...initialContactState.values };
  for (const field of CONTACT_FIELDS) {
    const v = formData.get(field);
    if (typeof v === 'string') values[field] = v;
  }
  return values;
}
