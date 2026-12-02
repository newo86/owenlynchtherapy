import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ inserted: [] as Row[], emailedAt: [] as Row[] }));
const send = vi.hoisted(() => vi.fn());
const resendMode = vi.hoisted(() => ({ killSwitch: false }));

vi.mock('@/lib/resend', () => ({
  getResend: () => ({
    emails: {
      send: async (...a: unknown[]) => (resendMode.killSwitch ? { data: null, error: null } : send(...a)),
    },
  }),
}));
vi.mock('@/lib/supabase', () => ({
  dbError: (e: unknown) => String(e),
  supabaseAdmin: {
    from: () => ({
      insert: (rows: Row[]) => {
        const out = rows.map((r, i) => ({ id: `id-${i}`, kind: r.kind, token: r.token }));
        db.inserted.push(...rows);
        return { select: () => Promise.resolve({ data: out, error: null }) };
      },
      update: (patch: Row) => ({ in: () => { db.emailedAt.push(patch); return Promise.resolve({ error: null }); } }),
      delete: () => ({ in: () => Promise.resolve({ error: null }) }),
    }),
  },
}));

import { issueQuestionnaires, SEND_CHOICES } from './send';
import { KIND_PATHS, TOKEN_FORMAT_RE } from './tokens';

const base = {
  clientId: 'client-1', isTest: false, firstName: 'Aoife', recipientEmail: 'aoife@example.com',
};

beforeEach(() => {
  db.inserted = []; db.emailedAt = [];
  resendMode.killSwitch = false;
  send.mockReset(); send.mockResolvedValue({ data: { id: 'email-1' }, error: null });
});

describe('sending the OCI-R', () => {
  it('is a valid send choice with its own private page', () => {
    expect(SEND_CHOICES).toContain('ocir');
    expect(KIND_PATHS.ocir).toBe('/checkin');
  });

  it('makes a single-use link and emails nothing when only a link is asked for', async () => {
    const r = await issueQuestionnaires({ ...base, choice: 'ocir', email: false });
    expect(r.ok).toBe(true);
    expect(r.emailed).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(db.inserted).toHaveLength(1);
    expect(db.inserted[0]).toMatchObject({ kind: 'ocir', client_id: 'client-1', is_test: false });
    expect(TOKEN_FORMAT_RE.test(db.inserted[0].token as string)).toBe(true);
    expect(r.urls.ocir).toMatch(/\/checkin\?token=/);
  });

  it('emails the one link only on the explicit email request, to the address on the record', async () => {
    const r = await issueQuestionnaires({ ...base, choice: 'ocir', email: true });
    expect(r.emailed).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.to).toBe('aoife@example.com');
    expect(mail.html).toContain('/checkin?token=');
    expect(mail.html).toContain('about five minutes');
    expect(mail.html).not.toMatch(/OCI-R|obsessive|compulsive/i);
    expect(db.emailedAt).toHaveLength(1);
  });

  it('respects the kill switch: links made, nothing reported as emailed', async () => {
    resendMode.killSwitch = true;
    const r = await issueQuestionnaires({ ...base, choice: 'ocir', email: true });
    expect(r.killSwitch).toBe(true);
    expect(r.emailed).toBe(false);
    expect(db.emailedAt).toHaveLength(0);
  });

  it('"both" still means values and preferences only', async () => {
    const r = await issueQuestionnaires({ ...base, choice: 'both', email: false });
    expect(Object.keys(r.urls).sort()).toEqual(['cnip', 'values']);
  });
});
