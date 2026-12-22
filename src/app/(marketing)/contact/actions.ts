'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { getResend } from '@/lib/resend';
import { escapeHtml } from '@/lib/sanitise';
import { EMAIL_FROM, CONTACT_EMAIL } from '@/lib/emailTemplates';
import { NOT_SENT, typedValues, type ContactState } from './contactFormState';

// Success redirects to ?sent=1. Every failure returns the typed values and a
// message, so nothing is lost. Typed values are never logged.
export async function submitContactForm(_previous: ContactState, formData: FormData): Promise<ContactState> {
  // Honeypot: if bot filled the hidden field, silently redirect as success
  const honeypot = ((formData.get('website') as string) ?? '').trim();
  if (honeypot) {
    redirect('/contact?sent=1');
  }

  const values = typedValues(formData);
  const fail = (formError: string | null, errors: ContactState['errors'] = {}): ContactState =>
    ({ values, errors, formError });

  // Rate limit per IP (same limits as the waitlist). Without it the form could
  // be scripted to flood the practice inbox — especially where Turnstile isn't
  // configured. Per-instance check first (cheap), then the durable one.
  const ip = ((await headers()).get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
  if (!rateLimit('contact', ip, 5, 15 * 60 * 1000)
      || !(await rateLimitDurable('contact', ip, 5, 15 * 60 * 1000))) {
    return fail("You've tried a few times in a short while. Please wait 15 minutes before trying again.");
  }

  // Turnstile verification — skip if secret key not configured (e.g. local dev)
  const turnstileSecret = process.env.TURNSTILE_SECRET_KEY;
  if (turnstileSecret) {
    const token = ((formData.get('cf-turnstile-response') as string) ?? '').trim();
    const notVerified = "The security check didn't go through. Please wait for it to finish, then press Send Message again.";
    if (!token) {
      return fail(notVerified);
    }
    let passed = false;
    try {
      const verifyRes = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ secret: turnstileSecret, response: token }),
        }
      );
      passed = ((await verifyRes.json()) as { success: boolean }).success;
    } catch {
      console.error('[contact form] turnstile check unreachable');
      return fail(NOT_SENT);
    }
    if (!passed) {
      return fail(notVerified);
    }
  }

  const firstName = ((formData.get('firstName') as string) ?? '').trim().slice(0, 100);
  const lastName  = ((formData.get('lastName')  as string) ?? '').trim().slice(0, 100);
  const email     = ((formData.get('email')     as string) ?? '').trim().slice(0, 254);
  const phone     = ((formData.get('phone')     as string) ?? '').trim().slice(0, 40);
  const message   = ((formData.get('message')   as string) ?? '').trim().slice(0, 5000);

  const errors: ContactState['errors'] = {};
  if (!firstName) errors.firstName = 'Please add your first name.';
  if (!lastName) errors.lastName = 'Please add your last name.';
  if (!email) errors.email = 'Please add your email address, so I can reply.';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = "That email address doesn't look right. Please check it.";
  }
  if (!message) errors.message = 'Please write a short message.';
  if (Object.keys(errors).length > 0) {
    return fail(null, errors);
  }

  // Escape everything user-supplied before it goes into the HTML email —
  // otherwise an anonymous visitor controls markup rendered in the
  // practitioner's inbox (phishing links, tracking pixels, layout breakout).
  const safe = {
    firstName: escapeHtml(firstName),
    lastName: escapeHtml(lastName),
    email: escapeHtml(email),
    phone: escapeHtml(phone),
    message: escapeHtml(message),
  };

  // The switched-off sender returns no error, which would look like success and
  // lose the message.
  if (process.env.EMAILS_ENABLED !== 'true') {
    console.error('[contact form] not sent: emails are disabled');
    return fail(NOT_SENT);
  }

  let sendFailed = false;
  try {
    const { error } = await getResend().emails.send({
      from: EMAIL_FROM,
      to: CONTACT_EMAIL,
      subject: `New enquiry from ${firstName} ${lastName}`.replace(/[\r\n]+/g, ' '),
      html: `
      <table style="font-family:sans-serif;font-size:14px;color:#333;max-width:560px;width:100%">
        <tr><td style="padding-bottom:24px">
          <h2 style="margin:0;font-size:20px;font-weight:400;color:#2a4d3c">
            New contact form submission
          </h2>
        </td></tr>
        <tr><td style="padding-bottom:8px"><strong>Name:</strong> ${safe.firstName} ${safe.lastName}</td></tr>
        <tr><td style="padding-bottom:8px"><strong>Email:</strong>
          <a href="mailto:${safe.email}" style="color:#c85a1a">${safe.email}</a>
        </td></tr>
        <tr><td style="padding-bottom:24px"><strong>Phone:</strong> ${safe.phone || 'not provided'}</td></tr>
        <tr><td style="padding-bottom:8px;border-top:1px solid #e5e5e5;padding-top:24px">
          <strong>Message:</strong>
        </td></tr>
        <tr><td style="white-space:pre-wrap;line-height:1.7">${safe.message}</td></tr>
      </table>
    `,
    });
    if (error) {
      console.error('[contact form] resend error', (error as { name?: string }).name ?? 'unknown');
      sendFailed = true;
    }
  } catch {
    console.error('[contact form] send threw');
    sendFailed = true;
  }

  if (sendFailed) {
    return fail(NOT_SENT);
  }

  redirect('/contact?sent=1');
}
