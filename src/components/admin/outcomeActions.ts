// Client side of "Cancelled or missed": one call to /api/admin/sessions/outcome.
// Never emails anyone.
import { adminFetch } from './api';
import type { OutcomeChoice } from '@/lib/cancellations';

export interface OutcomeResult { ok: boolean; error?: string; calendar?: string }

export async function recordOutcome(sessionId: string, body: OutcomeChoice['body'] | { outcome: 'unwaive' }): Promise<OutcomeResult> {
  try {
    const res = await adminFetch('/api/admin/sessions/outcome', {
      method: 'POST', body: JSON.stringify({ session_id: sessionId, ...body }),
    });
    const json = await res.json().catch(() => ({})) as { error?: string; calendar?: string };
    if (!res.ok) return { ok: false, error: json.error ?? 'That did not work. Nothing was changed.' };
    return { ok: true, calendar: json.calendar };
  } catch {
    return { ok: false, error: 'No connection. Nothing was changed.' };
  }
}
