// The email that asks a client to read and sign the updated agreement.
// Client-facing: Irish English, warm and plain. Every interpolated value is
// escaped. No times appear in it. Sent only after Owen confirms.

import { escapeHtml } from '@/lib/sanitise';
import { CONTACT_EMAIL } from '@/lib/emailTemplates';
import { PRACTICE, SITE_URL } from '@/practice.config';
import { SUBJECT, agreementEmailLines } from '@/lib/agreementCopy';

export interface AgreementEmailInput {
  firstName: string;
  url: string;
}

export function buildAgreementEmail({ firstName, url }: AgreementEmailInput): { subject: string; html: string; text: string } {
  // Every paragraph comes from agreementEmailLines(), the same text the
  // dashboard previews, so the preview and the email cannot drift.
  const [hi, intro, validity, thanks, who] = agreementEmailLines(firstName, PRACTICE.practitionerName);
  const esc = escapeHtml;
  const safeUrl = escapeHtml(url);
  const logoUrl = `${SITE_URL}/images/logo-horizontal-dark-bg.svg`;
  const p = 'color:#555;font-size:14px;line-height:1.7;margin:0 0 18px;';
  const html = `
<div style="background-color:#F5F0E8;padding:40px 20px;font-family:Arial,sans-serif;max-width:580px;margin:0 auto;">
  <div style="background-color:#2A4D3C;padding:24px 30px;text-align:center;border-radius:8px 8px 0 0;">
    <img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(PRACTICE.businessName)}" width="200" style="max-width:200px;height:auto;display:inline-block;" />
  </div>
  <div style="background-color:#FFFFFF;padding:40px;border-radius:0 0 8px 8px;">
    <p style="color:#2A4D3C;font-size:16px;margin:0 0 16px;">${esc(hi)}</p>
    <p style="${p}">${esc(intro)}</p>
    <p style="margin:0 0 24px;">
      <a href="${safeUrl}" style="display:inline-block;background-color:#C85A1A;color:#FFFFFF;padding:14px 32px;border-radius:6px;text-decoration:none;font-size:14px;font-weight:600;">Read and agree</a>
    </p>
    <p style="${p}">${esc(validity)}</p>
    <p style="${p}margin-bottom:4px;">${esc(thanks)}</p>
    <p style="color:#2A4D3C;font-size:14px;margin:0;font-weight:500;">${esc(who)}<br>
    <span style="font-weight:400;font-size:13px;color:#666;">${escapeHtml(PRACTICE.businessName)}<br>
    <a href="mailto:${escapeHtml(CONTACT_EMAIL)}" style="color:#666;">${escapeHtml(CONTACT_EMAIL)}</a></span></p>
  </div>
</div>`;
  const text = `${hi}\n\n${intro}\n\nRead and agree: ${url}\n\n${validity}\n\n${thanks}\n${who}\n`;
  return { subject: SUBJECT, html, text };
}
