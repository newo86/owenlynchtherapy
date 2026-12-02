import { beforeEach, describe, expect, it, vi } from 'vitest';

const adminFetch = vi.fn();
vi.mock('./api', () => ({ adminFetch: (...a: unknown[]) => adminFetch(...a) }));

import {
  ensureQuestionnaireResponses, refreshQuestionnaireResponses, resetQuestionnaireResponses,
} from './useQuestionnaireResponses';

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

describe('shared questionnaire cache', () => {
  beforeEach(() => { adminFetch.mockReset(); resetQuestionnaireResponses(); });

  it('fetches once however many readers ask, and again only on refresh', async () => {
    adminFetch.mockResolvedValue(reply({ responses: [{ id: 'r1', client_id: 'c1' }], pending: [] }));
    await Promise.all([ensureQuestionnaireResponses(), ensureQuestionnaireResponses()]);
    await ensureQuestionnaireResponses();
    expect(adminFetch).toHaveBeenCalledTimes(1);
    await refreshQuestionnaireResponses();
    expect(adminFetch).toHaveBeenCalledTimes(2);
  });

  it('tries again after a failure', async () => {
    adminFetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(reply({ responses: [], pending: [] }));
    await ensureQuestionnaireResponses();
    await ensureQuestionnaireResponses();
    expect(adminFetch).toHaveBeenCalledTimes(2);
  });
});
