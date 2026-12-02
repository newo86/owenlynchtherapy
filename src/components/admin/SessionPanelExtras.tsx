'use client';

// Two bodies the desktop session panel opens: "Reschedule" (free-time chips, the
// same idea as the phone session page) and "Send forms" (the questionnaires, by
// email, after a confirm that names the address). They reuse the routes the
// phone already uses (sessions/update, questionnaires/send). Nothing is emailed
// by moving a session; the forms email waits for an explicit tap.
// The calendar is only read when Reschedule is opened (this mounts then).

import { useState } from 'react';
import { adminFetch } from './api';
import { clockTime, dublinYmd, shortDay } from './desktopToday';
import { useFreeTimes } from './useFreeTimes';
import type { ClientRow, SessionRow } from './types';

type Say = (ok: boolean, text: string) => void;

export function RescheduleBody({ session, client, clients, first, onMoved, onEdit, say }: {
  session: SessionRow; client: ClientRow; clients: ClientRow[]; first: string;
  onMoved: (text: string) => void; onEdit: () => void; say: Say;
}) {
  const free = useFreeTimes(clients, 0);
  const [slot, setSlot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const own = `${dublinYmd(session.session_date)}T${clockTime(session.session_date)}`;
  const slots = free.slots.filter(f => f.local !== own).slice(0, 6);
  const chosen = slot ?? slots[0]?.local ?? null;

  async function move() {
    if (!chosen) return;
    setBusy(true);
    try {
      const res = await adminFetch('/api/admin/sessions/update', {
        method: 'POST', body: JSON.stringify({ session_id: session.id, client_id: client.id, session_date: chosen }),
      });
      const json = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) { say(false, json.error ?? 'That did not work. Nothing was changed.'); return; }
      onMoved(`Moved to ${shortDay(chosen)}, ${chosen.slice(11, 16)}.`);
    } catch { say(false, 'No connection. Nothing was changed.'); } finally { setBusy(false); }
  }

  return (
    <>
      <p className="dt-hint">Free times</p>
      {free.loading ? <p className="dt-hint">Checking your calendar…</p>
        : free.unavailable ? <p className="dt-hint">Couldn&apos;t read Google Calendar, so free times aren&apos;t shown.</p>
          : slots.length === 0 ? <p className="dt-hint">No free times in the next four weeks.</p>
            : (
              <div className="dt-chips">
                {slots.map(f => (
                  <button key={f.local} type="button" className="dt-chip" aria-pressed={f.local === chosen} onClick={() => setSlot(f.local)}>
                    {shortDay(f.local)}, {f.local.slice(11, 16)}
                  </button>
                ))}
              </div>
            )}
      {chosen && (
        <button type="button" className="dt-btn is-main" disabled={busy} onClick={() => void move()}>
          {busy ? 'Moving…' : `Move to ${shortDay(chosen)}, ${chosen.slice(11, 16)}`}
        </button>
      )}
      <p className="dt-hint">No email goes to <span className="pii">{first}</span>; let them know yourself.</p>
      <button type="button" className="dt-link" onClick={onEdit}>Edit time, format, fee and notes</button>
    </>
  );
}

export function SendFormsBody({ client, first, onSent, say }: {
  client: ClientRow; first: string; onSent: (text: string) => void; say: Say;
}) {
  const [forms, setForms] = useState({ values: false, cnip: false });
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const count = Number(forms.values) + Number(forms.cnip);
  const names = [forms.values && 'the Values questionnaire', forms.cnip && 'the Therapy preferences questionnaire'].filter(Boolean).join(' and ');

  async function send() {
    const kind = forms.values && forms.cnip ? 'both' : forms.values ? 'values' : 'cnip';
    setBusy(true);
    try {
      const res = await adminFetch('/api/admin/questionnaires/send', {
        method: 'POST', body: JSON.stringify({ client_id: client.id, kind, email: true }),
      });
      const json = await res.json().catch(() => ({})) as { error?: string; emailed?: boolean; email_error?: string };
      if (!res.ok) { say(false, json.error ?? 'Could not send. Nothing was emailed.'); return; }
      if (json.emailed) onSent(`Forms emailed to ${first}.`);
      else say(false, typeof json.email_error === 'string' ? `Not emailed: ${json.email_error}` : 'Not emailed. Emails may be switched off.');
    } catch { say(false, 'No connection. Nothing was emailed.'); } finally { setBusy(false); setConfirm(false); }
  }
  const toggle = (k: 'values' | 'cnip', v: boolean) => { setForms(f => ({ ...f, [k]: v })); setConfirm(false); };

  return (
    <>
      <label className="dt-check"><input type="checkbox" checked={forms.values} onChange={e => toggle('values', e.target.checked)} /> Values questionnaire</label>
      <label className="dt-check"><input type="checkbox" checked={forms.cnip} onChange={e => toggle('cnip', e.target.checked)} /> Therapy preferences (C–NIP–2)</label>
      <p className="dt-hint">The intake form and agreement go out when a client is added, from Add a client.</p>
      {!client.email ? <p className="dt-hint">No email on record for <span className="pii">{first}</span>.</p>
        : confirm ? (
          <div role="group" aria-label="Confirm the email" className="dt-opt-body" style={{ padding: 0 }}>
            <p className="dt-hint">Email {names} to <span className="pii">{client.email}</span>?</p>
            <button type="button" className="dt-btn is-main" disabled={busy} onClick={() => void send()}>{busy ? 'Sending…' : 'Yes, email it'}</button>
            <button type="button" className="dt-link" disabled={busy} onClick={() => setConfirm(false)}>Back</button>
          </div>
        ) : (
          <button type="button" className="dt-btn is-main" disabled={count === 0} onClick={() => setConfirm(true)}>
            {count ? <>Email {count} form{count > 1 ? 's' : ''} to <span className="pii">{first}</span></> : 'Choose a form'}
          </button>
        )}
    </>
  );
}
