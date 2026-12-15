// The one rule for pairing a bank payment with a session (Revolut import).
// A payment can only pay for a session from up to 7 days AFTER it (someone
// paying ahead) to 60 days BEFORE it (paying late). Anything further apart is
// never offered: an old payment must not "find" an unpaid session months away
// (15 Dec 2026: March payments were offered against January 2027 sessions).
// "Confident" (pre-ticked) needs the name AND a session in the usual window:
// 2 days before the payment's date to 21 days after the session.
export const MAX_DAYS_AHEAD = 7;
export const MAX_DAYS_LATE = 60;

export function paymentDaysAfterSession(paymentDate: Date, sessionDate: string): number {
  return (paymentDate.getTime() - new Date(sessionDate).getTime()) / 86_400_000;
}

export function scorePair(days: number, nameOk: boolean):
  { allowed: boolean; dateOk: boolean; score: number; confident: boolean } {
  const allowed = days >= -MAX_DAYS_AHEAD && days <= MAX_DAYS_LATE;
  const dateOk = days >= -2 && days <= 21;
  const score = allowed ? (nameOk ? 2 : 0) + (dateOk ? 1 : 0) : 0;
  return { allowed, dateOk, score, confident: allowed && nameOk && dateOk };
}
