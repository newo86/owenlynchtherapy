// In-memory stand-in for the sessions / session_series /
// calendar_followed_changes tables, for tests only. Behaves like the
// Supabase store: conditional updates, and one live session per client + time.

import type {
  FollowStore, FollowSession, FollowSeries, FollowClient, FollowedChangeRow, NewFollowedChange, NewSessionRow, SeriesPatch, SessionRef,
} from '@/lib/followGoogle';
import { undoneMarks, cancelledInWindow, followedCancelledIds, UNDO_DAYS } from '@/lib/followGoogle';

export class MemoryFollowStore implements FollowStore {
  sessions: FollowSession[] = [];
  series: FollowSeries[] = [];
  changes: FollowedChangeRow[] = [];
  clients: FollowClient[] = [];
  /** Which optional session columns exist. */
  columns = { updated_at: true, cancelled_at: true, deleted_at: true };
  tableExists = true;
  /** False = the database does not accept the 3 Dec 2026 kinds yet. */
  newKinds = true;
  failRecord = false;
  /** Fail recording only these kinds. */
  failRecordKinds: string[] = [];
  /** The clock the lock check uses (tests pin it). */
  nowMs = () => Date.now();
  private seq = 0;

  constructor(init: { sessions?: FollowSession[]; series?: FollowSeries[]; clients?: FollowClient[] } = {}) {
    this.clients = (init.clients ?? []).map(c => ({ ...c }));
    this.sessions = (init.sessions ?? []).map(s => ({ ...s }));
    this.series = (init.series ?? []).map(s => ({ ...s }));
  }

  /** Like the database trigger: every write stamps updated_at (with the simulated clock). */
  touch(s: FollowSession) { if (this.columns.updated_at) s.updated_at = new Date(this.nowMs()).toISOString(); }

  session(id: string) { return this.sessions.find(s => s.id === id); }
  statusOf(id: string) { return this.session(id)?.status; }

  async ready() { return this.tableExists; }

  async loadInput(now: Date) {
    const nowMs = now.getTime();
    const series = this.series.filter(s => s.active);
    const clientIds = new Set(series.map(s => s.client_id));
    return {
      sessions: this.sessions.filter(s => s.status === 'scheduled' && s.gcal_event_id && new Date(s.session_date).getTime() > nowMs).map(s => ({ ...s })),
      clientSessions: this.sessions.filter(s => clientIds.has(s.client_id) && new Date(s.session_date).getTime() >= nowMs - 4 * 86_400_000).map(s => ({ ...s })),
      series: series.map(s => ({ ...s })),
      undone: undoneMarks(this.changes),
      clients: this.clients.map(c => ({ ...c })),
      allSessions: this.sessions.filter(s => new Date(s.session_date).getTime() >= nowMs).map(s => ({ ...s })),
      followedCancelled: followedCancelledIds(this.changes),
      columns: this.columns,
    };
  }

  async newKindsReady() { return this.newKinds; }

  async moveSession(id: string, to: { session_date: string; gcal_event_id: string | null; location: string | null }, expect: { session_date: string; gcal_event_id: string | null }) {
    const s = this.session(id);
    if (!s || s.status !== 'scheduled' || s.payment_status === 'paid' || s.payment_status === 'refunded' || s.deleted_at) return false;
    if (new Date(s.session_date).getTime() !== new Date(expect.session_date).getTime() || (s.gcal_event_id ?? null) !== expect.gcal_event_id) return false;
    const clash = this.sessions.some(o => o.id !== id && o.status !== 'cancelled' && o.client_id === s.client_id
      && new Date(o.session_date).getTime() === new Date(to.session_date).getTime());
    if (clash) return false;
    s.session_date = to.session_date; s.gcal_event_id = to.gcal_event_id; s.location = to.location;
    this.touch(s);
    return true;
  }

  /** Moves the follower asked to have their reminder cleared (when the day changed). */
  remindersCleared: Array<{ id: string; fromIso: string; toIso: string }> = [];

  async clearMovedReminder(id: string, fromIso: string, toIso: string) {
    this.remindersCleared.push({ id, fromIso, toIso });
  }

  async reinstateSession(id: string, gcalEventId: string) {
    const s = this.session(id);
    if (!s || s.status !== 'cancelled' || s.deleted_at || s.payment_status === 'paid' || s.payment_status === 'refunded') return false;
    const clash = this.sessions.some(o => o.id !== id && o.status !== 'cancelled' && o.client_id === s.client_id
      && new Date(o.session_date).getTime() === new Date(s.session_date).getTime());
    if (clash) return false;
    Object.assign(s, { status: 'scheduled', gcal_event_id: gcalEventId, cancelled_at: null, cancelled_by: null, cancellation_notice: null, fee_waived_at: null, format_confirmed: false });
    this.touch(s);
    return true;
  }

  async unreinstateSession(id: string, before: { gcal_event_id: string | null; cancelled_at: string | null; cancelled_by: string | null; cancellation_notice: string | null; fee_waived_at: string | null; format_confirmed: boolean | null; free_pass_used: boolean | null }, expectGcal: string) {
    const s = this.session(id);
    if (!s || s.status !== 'scheduled' || s.gcal_event_id !== expectGcal || s.payment_status === 'paid') return false;
    Object.assign(s, { status: 'cancelled', ...before, format_confirmed: before.format_confirmed ?? s.format_confirmed, free_pass_used: before.free_pass_used ?? s.free_pass_used });
    this.touch(s);
    return true;
  }

  async discardSession(id: string, now: Date, tombstone = true) {
    const s = this.session(id);
    if (!s || s.status !== 'scheduled' || (s.payment_status ?? 'unpaid') !== 'unpaid') return false;
    s.status = 'cancelled';
    if (tombstone) s.deleted_at = now.toISOString();
    this.touch(s);
    return true;
  }

  async newKindsLast24h(now: Date) {
    const rows = this.changes.filter(c => !c.undone_at && new Date(c.applied_at).getTime() >= now.getTime() - 86_400_000);
    return {
      addedReinstated: rows.filter(c => c.kind === 'added' || c.kind === 'reinstated').length,
      moved: rows.filter(c => c.kind === 'moved').length,
      googleDeleted: rows.filter(c => c.kind === 'google_deleted').length,
    };
  }

  async cancelledLast24h(now: Date) {
    return cancelledInWindow(this.changes.filter(c => new Date(c.applied_at).getTime() >= now.getTime() - 86_400_000));
  }

  async relinkSessions(moves: { id: string; from: string; to: string }[]) {
    const out: string[] = [];
    for (const mv of moves) {
      const s = this.session(mv.id);
      if (s && s.status === 'scheduled' && s.gcal_event_id === mv.from) { s.gcal_event_id = mv.to; this.touch(s); out.push(s.id); }
    }
    return out;
  }

  async cancelSessions(ids: string[], now?: Date) {
    const out: string[] = [];
    for (const s of this.sessions) {
      if (ids.includes(s.id) && s.status === 'scheduled') {
        s.status = 'cancelled'; s.cancelled_at = (now ?? new Date(this.nowMs())).toISOString(); this.touch(s); out.push(s.id);
      }
    }
    return out;
  }

  async restoreSessions(ids: string[]) {
    const out: string[] = [];
    for (const s of this.sessions) {
      if (!ids.includes(s.id) || s.status !== 'cancelled') continue;
      const clash = this.sessions.some(o => o.id !== s.id && o.status !== 'cancelled' && o.client_id === s.client_id
        && new Date(o.session_date).getTime() === new Date(s.session_date).getTime());
      if (clash) continue;
      s.status = 'scheduled';
      s.cancelled_at = null;
      this.touch(s);
      out.push(s.id);
    }
    return out;
  }

  async insertSessions(rows: NewSessionRow[]): Promise<SessionRef[]> {
    const out: SessionRef[] = [];
    for (const r of rows) {
      const clash = this.sessions.some(o => o.status !== 'cancelled' && o.client_id === r.client_id
        && new Date(o.session_date).getTime() === new Date(r.session_date).getTime());
      if (clash) continue;
      const id = `added-${++this.seq}`;
      this.sessions.push({ id, status: 'scheduled', ...r });
      out.push({ id, session_date: r.session_date });
    }
    return out;
  }

  async updateSeries(id: string, patch: SeriesPatch, expect: SeriesPatch) {
    const s = this.series.find(x => x.id === id) as (FollowSeries & Record<string, unknown>) | undefined;
    if (!s) return false;
    if (s.change_lock_until && new Date(s.change_lock_until).getTime() > this.nowMs()) return false;
    for (const [k, v] of Object.entries(expect)) if (s[k] !== v) return false;
    Object.assign(s, patch);
    return true;
  }

  async clearIntervalMarks(seriesIds: string[], now: Date) {
    for (const c of this.changes) {
      if (c.kind === 'interval_changed' && c.undone_at && c.series_id && seriesIds.includes(c.series_id)) {
        c.after = { ...c.after, mark_cleared_at: now.toISOString() };
      }
    }
  }

  async recordChange(c: NewFollowedChange, now: Date) {
    if (this.failRecord || this.failRecordKinds.includes(c.kind)) return false;
    this.changes.push({ ...c, id: `chg-${++this.seq}`, applied_at: now.toISOString(), undone_at: null });
    return true;
  }

  async listChanges(since: Date) {
    return this.changes.filter(c => new Date(c.applied_at).getTime() >= since.getTime());
  }

  async claimUndo(id: string, now: Date) {
    const c = this.changes.find(x => x.id === id);
    if (!c || c.undone_at) return null;
    if (new Date(c.applied_at).getTime() < now.getTime() - UNDO_DAYS * 86_400_000) return null;
    c.undone_at = now.toISOString();
    return { ...c };
  }

  async releaseUndo(id: string) {
    const c = this.changes.find(x => x.id === id);
    if (c) c.undone_at = null;
  }
}
