'use client';

// "Delete this session?" Used for a session booked by mistake: it is removed
// from the dashboard and Google Calendar and is NOT counted as a cancellation.
// Always asks first. Nothing is emailed. Shared by the desktop panel, the
// phone session page and the session editor.

import { useState } from 'react';
import { adminFetch } from './api';

export function DeleteSessionConfirm({ sessionId, first, phone = false, onDeleted, onKeep }: {
  sessionId: string;
  /** First name, for the "if they cancelled" line (kept in a .pii span). */
  first: string;
  phone?: boolean;
  /** `calendar` is 'failed' / 'not_connected' when Google could not be updated. */
  onDeleted: (calendar?: string) => void;
  onKeep: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function del() {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      const res = await adminFetch('/api/admin/sessions/delete', { method: 'POST', body: JSON.stringify({ session_id: sessionId, mistake: true }) });
      const json = await res.json().catch(() => ({})) as { error?: string; calendar?: string };
      if (!res.ok) { setErr(json.error ?? 'That did not work. Nothing was changed.'); setBusy(false); return; }
      onDeleted(json.calendar);
    } catch {
      setErr('No connection. Nothing was changed.'); setBusy(false);
    }
  }

  const btn = phone ? 'ph-smallbtn' : 'dt-btn';
  return (
    <div className="ds-confirm" role="group" aria-labelledby={`ds-h-${sessionId}`}>
      <p className="ds-h" id={`ds-h-${sessionId}`}><b>Delete this session?</b></p>
      <p className={phone ? 'ph-note' : 'dt-soft'}>
        Use this if it was booked by mistake. It&rsquo;s removed from your dashboard and Google Calendar and isn&rsquo;t counted
        as a cancellation. If <span className="pii">{first}</span> cancelled, use Cancelled or missed instead.
      </p>
      {err && <p className="oc-err" role="alert">{err}</p>}
      <div className="oc-btns">
        <button type="button" className={`${btn} ds-danger`} disabled={busy} onClick={() => void del()}>{busy ? 'Deleting…' : 'Delete session'}</button>
        <button type="button" className={btn} onClick={onKeep}>Keep it</button>
      </div>
    </div>
  );
}
