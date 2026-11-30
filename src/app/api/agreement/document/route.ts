import { NextRequest, NextResponse } from 'next/server';
import { rateLimit, trackTokenFailure, isTokenBlocked } from '@/lib/rateLimit';
import { lookupRequest } from '@/lib/agreementLookup';
import { generateTherapeuticAgreementPDF } from '@/lib/pdf/generateTherapeuticAgreementPDF';
import { generatePrivacyPolicyPDF } from '@/lib/pdf/generatePrivacyPolicyPDF';
import { PRACTICE } from '@/practice.config';

// GET /api/agreement/document?t=<token>&doc=agreement|privacy
// Public, but only with a live agreement link token (checked by hash, not
// expired, not signed). Returns the same PDF the email attaches. Never cached.

export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store, no-cache, max-age=0' };

export async function GET(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  if (!rateLimit('agreement-document', ip, 30, 15 * 60 * 1000) || isTokenBlocked(ip)) {
    return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429, headers: noStore });
  }

  const doc = req.nextUrl.searchParams.get('doc');
  if (doc !== 'agreement' && doc !== 'privacy') {
    return NextResponse.json({ error: 'Unknown document.' }, { status: 400, headers: noStore });
  }

  const found = await lookupRequest(req.nextUrl.searchParams.get('t'));
  if (found.state === 'invalid') {
    trackTokenFailure(ip);
    return NextResponse.json({ error: 'This link is not valid.' }, { status: 404, headers: noStore });
  }
  if (found.state !== 'open') {
    return NextResponse.json({ error: 'This link can no longer be used.' }, { status: found.state === 'unavailable' ? 503 : 410, headers: noStore });
  }

  try {
    const pdf = doc === 'agreement' ? await generateTherapeuticAgreementPDF() : await generatePrivacyPolicyPDF();
    const name = `${PRACTICE.businessName.replace(/\s+/g, '-')}-${doc === 'agreement' ? 'Therapeutic-Agreement' : 'Privacy-Policy'}.pdf`;
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        ...noStore,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${name}"`,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  } catch (err) {
    console.error('[agreement/document] PDF failed:', err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: 'Could not prepare the document.' }, { status: 500, headers: noStore });
  }
}
