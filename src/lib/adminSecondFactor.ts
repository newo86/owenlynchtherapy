import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { isMfaEnabled, verifyStored } from '@/lib/adminMfa';

// The 6-digit code step for password change and reset. Same attempt limit as
// sign-in (5 per 15 minutes on the single admin account, shared bucket), so
// these routes can't be used to guess codes any faster.
export type SecondFactor = 'ok' | 'required' | 'wrong' | 'limited';

export async function checkSecondFactor(code: unknown): Promise<SecondFactor> {
  if (!(await isMfaEnabled())) return 'ok';
  const c = typeof code === 'string' ? code.trim() : '';
  if (!c) return 'required';
  const allowed = rateLimit('admin-login-mfa', 'admin', 5, 15 * 60 * 1000)
    && await rateLimitDurable('admin-login-mfa', 'admin', 5, 15 * 60 * 1000);
  if (!allowed) return 'limited';
  return (await verifyStored(c)) ? 'ok' : 'wrong';
}

export const SECOND_FACTOR_MESSAGE: Record<Exclude<SecondFactor, 'ok'>, string> = {
  required: 'Enter the 6-digit code from your authenticator app.',
  wrong: 'That code is not right, or was just used. Wait for the next code and try again.',
  limited: 'Too many codes tried. Please wait 15 minutes and try again.',
};
