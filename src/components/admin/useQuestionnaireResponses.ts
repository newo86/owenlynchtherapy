'use client';

// One shared copy of /api/admin/questionnaires for the whole dashboard, so
// opening a session or a client does not fetch it again each time. It loads
// once per page load (first reader), and `refresh()` reloads on demand (after
// sending a questionnaire, or when the Forms page opens). It goes through
// adminFetch, so the dev demo harness answers it with fake data.
import { useEffect, useSyncExternalStore } from 'react';
import { adminFetch } from './api';
import type { QuestionnaireResponse } from '@/lib/questionnaires/beforeSession';

export type ResponseRow = QuestionnaireResponse & { kind: 'values' | 'cnip' | 'ocir' };
export interface PendingRow {
  id: string;
  client_id: string;
  kind: 'values' | 'cnip' | 'ocir';
  created_at: string;
  expires_at: string;
  emailed_at: string | null;
}
export type QuestionnaireLoad = 'idle' | 'loading' | 'ok' | 'error' | 'missing';
export interface QuestionnaireState {
  responses: ResponseRow[];
  pending: PendingRow[];
  status: QuestionnaireLoad;
}

const INITIAL: QuestionnaireState = { responses: [], pending: [], status: 'idle' };
let state: QuestionnaireState = INITIAL;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: QuestionnaireState) {
  state = next;
  listeners.forEach(l => l());
}

async function fetchOnce(): Promise<void> {
  if (inflight) return inflight;
  // Keep showing the old results while reloading; only the first load is "loading".
  if (state.status === 'idle') set({ ...state, status: 'loading' });
  inflight = (async () => {
    try {
      const res = await adminFetch('/api/admin/questionnaires');
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) { set(INITIAL); return; }
      if (!res.ok) { set({ ...state, status: json.migration_missing ? 'missing' : 'error' }); return; }
      set({ responses: json.responses ?? [], pending: json.pending ?? [], status: 'ok' });
    } catch {
      set({ ...state, status: 'error' });
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Load if nobody has yet (or the last try failed). */
export function ensureQuestionnaireResponses(): Promise<void> {
  if (state.status === 'ok' || state.status === 'missing') return Promise.resolve();
  return fetchOnce();
}
/** Reload now. */
export function refreshQuestionnaireResponses(): Promise<void> {
  return fetchOnce();
}
/** Forget everything (sign-out, session expiry, tests, and when the demo harness swaps its fake data in). */
export function resetQuestionnaireResponses() {
  inflight = null;
  set(INITIAL);
}

const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
const getSnapshot = () => state;

export function useQuestionnaireResponses(): QuestionnaireState & { refresh: () => Promise<void> } {
  const s = useSyncExternalStore(subscribe, getSnapshot, () => INITIAL);
  useEffect(() => { void ensureQuestionnaireResponses(); }, []);
  return { ...s, refresh: refreshQuestionnaireResponses };
}
