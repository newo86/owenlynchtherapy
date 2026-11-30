import { ResetPasswordForm } from '@/components/admin/ResetPasswordForm';

// Where the "Reset your dashboard password" email leads. Reachable without a
// session; the single-use token in the link is the credential. Never indexed,
// and the link is never passed on in a Referer header.
export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Reset password',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

export default async function ResetPage({ searchParams }: { searchParams: Promise<{ t?: string | string[] }> }) {
  const { t } = await searchParams;
  return <ResetPasswordForm token={typeof t === 'string' ? t : ''} />;
}
