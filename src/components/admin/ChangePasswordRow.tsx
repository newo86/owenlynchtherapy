'use client';

import { useState } from 'react';
import { adminFetch } from './api';

// Settings > Account > Change password: current password, new twice, and the
// 6-digit code when two-factor is on. Other devices are signed out; this one stays.
export function ChangePasswordRow() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setNote('');
    try {
      const res = await adminFetch('/api/admin/password/change', { method: 'POST', body: JSON.stringify({ current, password, confirm, code }) });
      const json = await res.json().catch(() => ({})) as { error?: string };
      if (res.ok) {
        setOpen(false); setCurrent(''); setPassword(''); setConfirm(''); setCode('');
        setNote('Password changed. You stay signed in here; your other devices have been signed out.');
      } else setError(json.error ?? 'That did not work. Nothing was changed.');
    } catch { setError('No connection. Nothing was changed.'); }
    setBusy(false);
  }

  const label = (id: string, text: string) => <label htmlFor={id} style={{ display: 'block', fontSize: 13, margin: '12px 0 6px' }}>{text}</label>;
  return (
    <div className="sd-account-row" style={{ flexWrap: 'wrap' }}>
      <div><b>Change password</b><span role={note ? 'status' : undefined}>{note || 'At least 12 characters. Signs your other devices out.'}</span></div>
      {!open && <button type="button" className="admin-btn-secondary" onClick={() => { setOpen(true); setNote(''); }}>Change</button>}
      {open && (
        <form onSubmit={save} style={{ flexBasis: '100%', maxWidth: 360 }}>
          {label('cp-current', 'Current password')}
          <input id="cp-current" type="password" autoComplete="current-password" className="admin-input" value={current} onChange={e => setCurrent(e.target.value)} autoFocus />
          {label('cp-new', 'New password (at least 12 characters)')}
          <input id="cp-new" type="password" autoComplete="new-password" className="admin-input" value={password} onChange={e => setPassword(e.target.value)} />
          {label('cp-confirm', 'Type it again')}
          <input id="cp-confirm" type="password" autoComplete="new-password" className="admin-input" value={confirm} onChange={e => setConfirm(e.target.value)} />
          {label('cp-code', '6-digit code (only if you use two-factor)')}
          <input id="cp-code" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="admin-input" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          {error && <p role="alert" style={{ margin: '10px 0 0', fontSize: 13, color: 'var(--sd-danger)' }}>{error}</p>}
          <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
            <button type="submit" disabled={busy} className="admin-btn-primary">{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className="admin-btn-secondary" onClick={() => { setOpen(false); setError(''); }}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
