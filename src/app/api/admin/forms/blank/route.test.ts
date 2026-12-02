import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ denied: false }));
vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: async () => (auth.denied ? new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }) : null),
}));

import { GET } from './route';

const get = (qs: string) => GET(new NextRequest(`http://localhost/api/admin/forms/blank${qs}`));

beforeEach(() => { auth.denied = false; });

describe('GET /api/admin/forms/blank', () => {
  it('is admin-only: 401 and no PDF without a sign-in', async () => {
    auth.denied = true;
    for (const form of ['values', 'cnip', 'ocir', 'agreement']) {
      const res = await get(`?form=${form}`);
      expect(res.status).toBe(401);
      expect(res.headers.get('content-type')).not.toContain('pdf');
    }
  });

  it('refuses an unknown form', async () => {
    expect((await get('?form=nope')).status).toBe(400);
    expect((await get('')).status).toBe(400);
  });

  it.each([
    ['values', 'values-questionnaire-blank.pdf'],
    ['cnip', 'therapy-preferences-cnip2-blank.pdf'],
    ['ocir', 'oci-r-blank.pdf'],
  ])('renders the blank %s PDF', async (form, file) => {
    const res = await get(`?form=${form}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toContain(file);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(2000);
  }, 30_000);
});
