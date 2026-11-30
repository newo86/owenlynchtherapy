// Client side of "No receipt needed": one call to the route, used by the
// Needs receipt list, the Needs a decision notice and both session panels.
// Never emails anyone.
import { adminFetch } from './api';

export interface ReceiptClearResult { ok: boolean; changed: number; error?: string }

export async function setReceiptNotNeeded(sessionIds: string[], undo = false): Promise<ReceiptClearResult> {
  try {
    const res = await adminFetch('/api/admin/sessions/receipt-not-needed', {
      method: 'POST', body: JSON.stringify({ session_ids: sessionIds, ...(undo ? { undo: true } : {}) }),
    });
    const json = await res.json().catch(() => ({})) as { changed?: number; error?: string };
    if (!res.ok) return { ok: false, changed: 0, error: json.error ?? 'That did not work. Nothing was changed.' };
    return { ok: true, changed: json.changed ?? 0 };
  } catch {
    return { ok: false, changed: 0, error: 'No connection. Nothing was changed.' };
  }
}

/** The route takes at most 200 ids; clear larger piles in chunks. */
export async function clearReceiptsInChunks(sessionIds: string[], undo = false): Promise<ReceiptClearResult> {
  let changed = 0;
  for (let i = 0; i < sessionIds.length; i += 200) {
    const r = await setReceiptNotNeeded(sessionIds.slice(i, i + 200), undo);
    if (!r.ok) return { ok: false, changed, error: r.error };
    changed += r.changed;
  }
  return { ok: true, changed };
}
