import { describe, it, expect } from 'vitest';
import { statusLabel, clientLine, NOT_SENT } from './agreementStatus';

describe('agreement status wording', () => {
  it('reads like the dashboard promises', () => {
    expect(statusLabel(NOT_SENT('c1'))).toBe('Not sent');
    expect(statusLabel({ client_id: 'c1', state: 'sent', sent_at: '2026-12-01T10:00:00Z', signed_at: null })).toBe('Sent 1 Dec, not signed');
    expect(statusLabel({ client_id: 'c1', state: 'signed', sent_at: '2026-12-01T10:00:00Z', signed_at: '2026-12-02T10:00:00Z' })).toBe('Signed 2 Dec');
  });
  it('shows an unconfirmed send plainly', () => {
    const s = { client_id: 'c1', state: 'sending' as const, sent_at: null, signed_at: null };
    expect(statusLabel(s)).toBe('Sending, not confirmed');
    expect(clientLine(s)).toBe('Agreement: sending, not confirmed');
  });
  it('the client line is empty when never asked', () => {
    expect(clientLine(undefined)).toBeNull();
    expect(clientLine(NOT_SENT('c1'))).toBeNull();
    expect(clientLine({ client_id: 'c1', state: 'signed', sent_at: null, signed_at: '2026-12-02T10:00:00Z' })).toBe('Agreement: signed 2 Dec 2026');
    expect(clientLine({ client_id: 'c1', state: 'sent', sent_at: '2026-12-01T10:00:00Z', signed_at: null })).toBe('Agreement: sent 1 Dec, not signed yet');
  });
});
