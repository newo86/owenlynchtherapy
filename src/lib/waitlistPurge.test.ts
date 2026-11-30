import { describe, it, expect } from 'vitest';
import { isMissingCheckinColumn } from './waitlistPurge';

describe('missing check-in column', () => {
  it('is recognised by code or by naming the column', () => {
    expect(isMissingCheckinColumn({ code: '42703' })).toBe(true);
    expect(isMissingCheckinColumn({ code: 'PGRST204' })).toBe(true);
    expect(isMissingCheckinColumn({ code: 'PGRST200' })).toBe(false); // a failed join, not a missing column
    expect(isMissingCheckinColumn({ message: 'column waitlist.responded_at does not exist' })).toBe(true);
    expect(isMissingCheckinColumn({ message: 'column "response" does not exist' })).toBe(true);
  });
  it('does not swallow unrelated errors', () => {
    expect(isMissingCheckinColumn({ message: 'Response body too large' })).toBe(false);
    expect(isMissingCheckinColumn({ code: '57014', message: 'canceling statement due to statement timeout' })).toBe(false);
  });
});
