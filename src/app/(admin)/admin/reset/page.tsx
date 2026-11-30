import { ResetPasswordForm } from '@/components/admin/ResetPasswordForm';

// Where the "Reset your dashboard password" email leads. Reachable without a
// session; the single-use token in the link's #fragment is the credential (a
// fragment is never sent to the server or passed on in a Referer header).
// Never indexed.
export const metadata = {
  title: 'Reset password',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

export default function ResetPage() {
  return <ResetPasswordForm />;
}
