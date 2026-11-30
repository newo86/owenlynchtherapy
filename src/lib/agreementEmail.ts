// The email that asks a client to read and sign the updated agreement.
// Client-facing: Irish English, warm and plain. Every interpolated value is
// escaped. No times appear in it. Sent only after Owen confirms.

import { escapeHtml } from '@/lib/sanitise';
import { CONTACT_EMAIL } from '@/lib/emailTemplates';
import { PRACTICE, SITE_URL } from '@/practice.config';
import { LINK_VALID_DAYS, SUBJECT, agreementEmailLines } from '@/lib/agreementCopy';

export interface AgreementEmailInput {
  firstName: string;
  url: string;
}

export function buildAgreementEmail({ firstName, url }: AgreementEmailInput): { subject: string; html: string; text: string } {
  const name = escapeHtml(firstName);
  const safeUrl = escapeHtml(url);
  const logoUrl = `${SITE_URL}/images/logo-horizontal-dark-bg.svg`;
  const p = 'color:#555;font-size:14px;line-height:1.7;margin:0 0 18px;';
  const html = `
<div style="background-color:#F5F0E8;padding:40px 20px;font-family:Arial,sans-serif;max-width:580px;margin:0 auto;">
  <div style="background-color:#2A4D3C;padding:24px 30px;text-align:center;border-radius:8px 8px 0 0;">
    <img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(PRACTICE.businessName)}" width="200" style="max-width:200px;height:auto;display:inline-block;" />
  </div>
  <div style="background-color:#FFFFFF;padding:40px;border-radius:0 0 8px 8px;">
    <p style="color:#2A4D3C;font-size:16px;margin:0 0 16px;">Hi ${name},</p>
    <p style="${p}">As you're now seeing me at a new location, I'd ask you to read my updated therapeutic agreement and privacy policy and confirm you agree. Both are attached, and it takes about a minute.</p>
    <p style="margin:0 0 24px;">
      <a href="${safeUrl}" style="display:inline-block;background-color:#C85A1A;color:#FFFFFF;padding:14px 32px;border-radius:6px;text-decoration:none;font-size:14px;font-weight:600;">Read and agree</a>
    </p>
    <p style="${p}">The link works for ${LINK_VALID_DAYS} days. If you have any questions, just reply to this email.</p>
    <p style="${p}margin-bottom:4px;">Thank you, and take care,</p>
    <p style="color:#2A4D3C;font-size:14px;margin:0;font-weight:500;">${escapeHtml(PRACTICE.practitionerName)}<br>
    <span style="font-weight:400;font-size:13px;color:#666;">${escapeHtml(PRACTICE.businessName)}<br>
    <a href="mailto:${escapeHtml(CONTACT_EMAIL)}" style="color:#666;">${escapeHtml(CONTACT_EMAIL)}</a></span></p>
  </div>
</div>`;
  const [hi, intro, validity, thanks, who] = agreementEmailLines(firstName, PRACTICE.practitionerName);
  const text = `${hi}\n\n${intro}\n\nRead and agree: ${url}\n\n${validity}\n\n${thanks}\n${who}\n`;
  return { subject: SUBJECT, html, text };
}
