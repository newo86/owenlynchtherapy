import { describe, it, expect, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { LEGACY_OPTOUT_END, reminderOptOutUrl, verifyOptOutToken } from './reminderOptOut';

const ID = 'client-uuid-1';
const legacyToken = (secret: string) => `${ID}.${createHmac('sha256', secret).update(`reminder-optout:${ID}`).digest('base64url')}`;

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-only-secret';
  process.env.INTAKE_ADMIN_SECRET = 'old-admin-password';
});

describe('reminder opt-out links', () => {
  it('current links work, before and after the legacy end date', () => {
    const url = reminderOptOutUrl(ID)!;
    const token = decodeURIComponent(url.split('token=')[1]);
    expect(verifyOptOutToken(token, new Date('2026-12-01T00:00:00Z'))).toBe(ID);
    expect(verifyOptOutToken(token, new Date('2030-01-01T00:00:00Z'))).toBe(ID);
  });

  it('old password-signed links work until the end of 31 Dec 2026', () => {
    const t = legacyToken('old-admin-password');
    expect(verifyOptOutToken(t, new Date('2026-12-31T23:59:59Z'))).toBe(ID);
  });

  it('old password-signed links stop working from 1 Jan 2027', () => {
    const t = legacyToken('old-admin-password');
    expect(LEGACY_OPTOUT_END.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(verifyOptOutToken(t, LEGACY_OPTOUT_END)).toBeNull();
    expect(verifyOptOutToken(t, new Date('2027-06-01T00:00:00Z'))).toBeNull();
  });

  it('a link signed with some other key never works', () => {
    expect(verifyOptOutToken(legacyToken('something-else'), new Date('2026-12-01T00:00:00Z'))).toBeNull();
  });
});
