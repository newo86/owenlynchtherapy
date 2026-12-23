import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

// The new-client welcome email, end to end with a fake database. Made-up client.
const send = vi.hoisted(() => vi.fn());
const inserted = vi.hoisted(() => ({ clients: null as Record<string, unknown> | null }));

vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => e,
  supabaseAdmin: {
    from: (table: string) => ({
      insert: (rows: unknown) => {
        if (table === 'clients') inserted.clients = rows as Record<string, unknown>;
        const list = (Array.isArray(rows) ? rows : [rows]).map((r, i) => ({ ...(r as object), id: `${table}-${i + 1}` }));
        const result = Promise.resolve({ data: list, error: null });
        return Object.assign(result, {
          select: () => Object.assign(Promise.resolve({ data: list, error: null }), { single: async () => ({ data: list[0], error: null }) }),
        });
      },
      update: () => ({ eq: async () => ({ error: null }), in: async () => ({ error: null }) }),
    }),
  },
}));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send } }) }));
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/googleOAuth', () => ({ createCalendarEvent: async () => null }));
vi.mock('@/lib/pdf/generateTherapeuticAgreementPDF', () => ({ generateTherapeuticAgreementPDF: async () => Buffer.from('a') }));
vi.mock('@/lib/pdf/generatePrivacyPolicyPDF', () => ({ generatePrivacyPolicyPDF: async () => Buffer.from('p') }));

import { POST } from './route';

async function welcome(extra: Record<string, unknown>) {
  const res = await POST(new Request('https://example.com', {
    method: 'POST',
    body: JSON.stringify({
      client_name: 'Nora Invented', client_email: 'nora@example.com', session_date: '2099-01-06T17:00',
      session_format: 'in_person', session_fee: 30, ...extra,
    }),
  }) as unknown as NextRequest);
  return { json: await res.json(), html: send.mock.calls[0]?.[0]?.html as string };
}

describe('welcome email payment step', () => {
  beforeEach(() => { send.mockReset().mockResolvedValue({ data: { id: 'e1' }, error: null }); inserted.clients = null; });

  it('low-cost client: cash, no payment link anywhere, and saved as low cost', async () => {
    const { json, html } = await welcome({ is_low_cost: true });
    expect(html).toContain('>cash</strong>, before or at the end of the session');
    expect(html).not.toMatch(/revolut|stripe|in advance|secure your slot/i);
    expect(json.payment_link_url).toBe('');
    expect(inserted.clients).toMatchObject({ is_low_cost: true });
  });

  it('full-fee client: can pay by Revolut, before or at the end of the session', async () => {
    const { html } = await welcome({});
    expect(html).toContain('checkout.revolut.com');
    expect(html).toContain('via Revolut, before or at the end of the session');
    expect(html).not.toMatch(/>cash<|in advance|secure your slot/i);
    expect(inserted.clients).toMatchObject({ is_low_cost: false });
  });
});
