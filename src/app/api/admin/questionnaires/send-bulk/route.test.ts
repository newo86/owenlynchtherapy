import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

const send = vi.hoisted(() => vi.fn());
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: async () => null }));
vi.mock('@/lib/resend', () => ({ getResend: () => ({ emails: { send } }) }));
vi.mock('@/lib/supabase', () => ({ dbError: (e: unknown) => String(e), supabaseAdmin: { from: () => { throw new Error('no database use expected'); } } }));

import { POST } from './route';

const uuid = '00000000-0000-4000-8000-000000000001';
const call = (kind: string) => POST(new NextRequest('http://localhost/api/admin/questionnaires/send-bulk', {
  method: 'POST', body: JSON.stringify({ client_ids: [uuid], kind }), headers: { 'x-real-ip': '10.3.0.1' },
}));

describe('POST /api/admin/questionnaires/send-bulk', () => {
  it('refuses the OCI-R (one client at a time): 400, nothing read or sent', async () => {
    const res = await call('ocir');
    expect(res.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});
