import { describe, it, expect } from 'vitest';
import { statusLabel, clientLine, askAgainFrom, blockedReason, agreementDay, NOT_SENT, type AgreementStatus } from './agreementStatus';

const now = new Date('2026-12-02T12:00:00Z');
const sent = (iso: string): AgreementStatus => ({ client_id: 'c1', state: 'sent', asked_at: iso, sent_at: iso, signed_at: null });
const signed = (iso: string): AgreementStatus => ({ client_id: 'c1', state: 'signed', asked_at: iso, sent_at: iso, signed_at: iso });

describe('one date style', () => {
  it('day and month, with the year only when it is not this year', () => {
    expect(agreementDay('2026-11-28T10:00:00Z', now)).toBe('28 Nov');
    expect(agreementDay('2025-11-28T10:00:00Z', now)).toBe('28 Nov 2025');
  });
});

describe('agreement status wording', () => {
  it('reads like the dashboard promises', () => {
    expect(statusLabel(NOT_SENT('c1'), now)).toBe('Not sent');
    expect(statusLabel(sent('2026-12-01T10:00:00Z'), now)).toBe('Sent 1 Dec, not signed');
    expect(statusLabel(signed('2026-12-02T10:00:00Z'), now)).toBe('Signed 2 Dec');
  });
  it('shows an unconfirmed send plainly', () => {
    const s: AgreementStatus = { client_id: 'c1', state: 'sending', asked_at: '2026-11-30T10:00:00Z', sent_at: null, signed_at: null };
    expect(statusLabel(s, now)).toBe('Sending, not confirmed');
    expect(clientLine(s, now)).toBe('Agreement: sending, not confirmed. You can ask again from 7 Dec.');
  });
  it('the client line is never empty', () => {
    expect(clientLine(undefined, now)).toBe('Agreement: not asked again yet');
    expect(clientLine(NOT_SENT('c1'), now)).toBe('Agreement: not asked again yet');
    expect(clientLine(signed('2026-12-02T10:00:00Z'), now)).toBe('Agreement: signed 2 Dec');
  });
});

describe('asking again', () => {
  it('is blocked for 7 days after a send, with the date', () => {
    const s = sent('2026-11-28T10:00:00Z');
    expect(askAgainFrom(s, now)?.toISOString()).toBe('2026-12-05T10:00:00.000Z');
    expect(clientLine(s, now)).toBe('Agreement: sent 28 Nov, not signed yet. You can ask again from 5 Dec.');
    expect(blockedReason(s, now)).toBe('You can ask again from 5 Dec');
  });
  it('is open after 7 days, once signed, or never asked', () => {
    expect(askAgainFrom(sent('2026-11-20T10:00:00Z'), now)).toBeNull();
    expect(askAgainFrom(signed('2026-12-01T10:00:00Z'), now)).toBeNull();
    expect(askAgainFrom(undefined, now)).toBeNull();
    expect(clientLine(sent('2026-11-20T10:00:00Z'), now)).toBe('Agreement: sent 20 Nov, not signed yet');
  });
});
