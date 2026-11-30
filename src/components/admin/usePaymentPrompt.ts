'use client';

// Is this session in "Did they pay?" right now, and can Owen ask to be asked
// again tomorrow? Used by the session panel (desktop) and the session page
// (phone), where "Ask me tomorrow" now lives next to Mark as paid. Reads the
// same list the dashboard shows (GET /api/admin/payment-prompts) and saves the
// snooze through the same route (POST, choice remind_tomorrow). Nothing is
// emailed. `refreshOn` re-reads the list after the dashboard reloads.

import { useCallback, useEffect, useState } from 'react';
import { adminFetch } from './api';

export interface SessionPromptState {
  /** The session is in "Did they pay?" (and has not been paid since). */
  inPrompt: boolean;
  /** Already asked to be reminded tomorrow. */
  snoozed: boolean;
  /** Ask again tomorrow morning. Resolves with a sentence to show, and whether it worked. */
  snooze: () => Promise<{ ok: boolean; text: string }>;
}

export function useSessionPrompt(sessionId: string, refreshOn?: unknown): SessionPromptState {
  const [state, setState] = useState<{ inPrompt: boolean; snoozed: boolean }>({ inPrompt: false, snoozed: false });

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await adminFetch('/api/admin/payment-prompts');
        if (!res.ok || !alive) return;
        const json = await res.json();
        const p = (json.prompts ?? []).find((x: { session_id: string }) => x.session_id === sessionId);
        if (alive) setState({ inPrompt: Boolean(p) && !p.receipt_failed, snoozed: Boolean(p?.snoozed) });
      } catch { /* no list: the button just isn't offered */ }
    })();
    return () => { alive = false; };
  }, [sessionId, refreshOn]);

  const snooze = useCallback(async () => {
    try {
      const res = await adminFetch('/api/admin/payment-prompts', {
        method: 'POST', body: JSON.stringify({ session_id: sessionId, choice: 'remind_tomorrow' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, text: json.error ? `That didn't save. ${json.error}` : "That didn't save. Nothing was changed." };
      setState(s => ({ ...s, snoozed: true }));
      return { ok: true, text: "OK, I'll ask again tomorrow morning." };
    } catch {
      return { ok: false, text: "That didn't save: no connection. Nothing was changed." };
    }
  }, [sessionId]);

  return { ...state, snooze };
}

/** How many "Did they pay?" prompts are open: not paid yet, and receipts that did not go out. */
export function usePromptCounts(refreshOn?: unknown): { unpaid: number; failed: number } {
  const [counts, setCounts] = useState({ unpaid: 0, failed: 0 });
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await adminFetch('/api/admin/payment-prompts');
        if (!res.ok || !alive) return;
        const list: Array<{ receipt_failed?: boolean }> = (await res.json()).prompts ?? [];
        if (alive) setCounts({ failed: list.filter(p => p.receipt_failed).length, unpaid: list.filter(p => !p.receipt_failed).length });
      } catch { /* no list: the line just shows what else there is */ }
    })();
    return () => { alive = false; };
  }, [refreshOn]);
  return counts;
}

/** How many changes the app followed from Google that can still be undone (for the one quiet line on phone Today). */
export function useFollowedCount(refreshOn?: unknown): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await adminFetch('/api/admin/calendar/followed');
        if (!res.ok || !alive) return;
        const items: Array<{ undone?: boolean }> = (await res.json()).items ?? [];
        if (alive) setN(items.filter(i => !i.undone).length);
      } catch { /* no count: the line just leaves it out */ }
    })();
    return () => { alive = false; };
  }, [refreshOn]);
  return n;
}
