import { lookupRequest } from '@/lib/agreementLookup';
import AgreementForm from '@/components/agreement/AgreementForm';
import AgreementMessage from '@/components/agreement/AgreementMessage';

// The private page a client reaches from "Read and agree" in the email.
// The token in the path is the credential; it is looked up by its hash.
// Shows only the first name. Never indexed, never passes the URL on.

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Read and agree',
  robots: 'noindex, nofollow',
  referrer: 'no-referrer' as const,
};

export default async function AgreementPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const found = await lookupRequest(token);

  if (found.state !== 'open') return <AgreementMessage kind={found.state} />;
  return <AgreementForm token={token} firstName={found.firstName} />;
}
