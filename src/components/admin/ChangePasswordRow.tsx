'use client';

import { useEffect, useRef, useState } from 'react';
import { adminFetch } from './api';

// Settings > Account > Change password: current password, new twice, and the
// 6-digit code when two-factor is on. Other devices are signed out; this one stays.
export function ChangePasswordRow() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [show, setShow] = useState(false);
  const [removeDevices, setRemoveDevices] = useState(false);
  const [mfa, setMfa] = useState(false);
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState<'current' | 'pw' | 'confirm' | 'code' | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const refs = { current: useRef<HTMLInputElement>(null), pw: useRef<HTMLInputElement>(null), confirm: useRef<HTMLInputElement>(null), code: useRef<HTMLInputElement>(null) };

  // The code box only appears when two-factor is on.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    adminFetch('/api/admin/mfa').then(r => r.json()).then(j => { if (!cancelled) setMfa(Boolean(j?.enabled)); }).catch(() => { if (!cancelled) setMfa(true); });
    return () => { cancelled = true; };
  }, [open]);

  const backToButton = () => window.setTimeout(() => btn.current?.focus(), 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setNote(''); setInvalid(null);
    try {
      const res = await adminFetch('/api/admin/password/change', { method: 'POST', body: JSON.stringify({ current, password, confirm, code, removePasskeys: removeDevices }) });
      const json = await res.json().catch(() => ({})) as { error?: string; mfaRequired?: boolean };
      if (res.ok) {
        setOpen(false); setCurrent(''); setPassword(''); setConfirm(''); setCode(''); setRemoveDevices(false);
        setNote('Password changed. You stay signed in here; your other devices have been signed out.');
        backToButton();
      } else {
        const msg = json.error ?? 'That did not work. Nothing was changed.';
        setError(msg);
        const field = json.mfaRequired ? 'code' : /current password/i.test(msg) ? 'current' : /match/i.test(msg) ? 'confirm' : 'pw';
        if (json.mfaRequired) setMfa(true);
        setInvalid(field);
        window.setTimeout(() => refs[field].current?.focus(), 0);
      }
    } catch { setError('No connection. Nothing was changed.'); }
    setBusy(false);
  }

  const label = (id: string, text: string) => <label htmlFor={id} style={{ display: 'block', fontSize: 13, margin: '12px 0 6px' }}>{text}</label>;
  const type = show ? 'text' : 'password';
  return (
    <div className="sd-account-row" style={{ flexWrap: 'wrap' }}>
      <div><b>Change password</b><span role="status">{note || 'Signs your other devices out.'}</span></div>
      {!open && <button type="button" ref={btn} className="admin-btn-secondary" onClick={() => { setOpen(true); setNote(''); }}>Change</button>}
      {open && (
        <form onSubmit={save} style={{ flexBasis: '100%', maxWidth: 360 }}>
          {label('cp-current', 'Current password')}
          <input id="cp-current" ref={refs.current} type="password" autoComplete="current-password" className="admin-input" value={current} onChange={e => setCurrent(e.target.value)} aria-invalid={invalid === 'current' || undefined} autoFocus />
          {label('cp-new', 'New password (at least 12 characters)')}
          <input id="cp-new" ref={refs.pw} type={type} autoComplete="new-password" className="admin-input" value={password} onChange={e => setPassword(e.target.value)} aria-invalid={invalid === 'pw' || undefined} />
          {label('cp-confirm', 'Type it again')}
          <input id="cp-confirm" ref={refs.confirm} type={type} autoComplete="new-password" className="admin-input" value={confirm} onChange={e => setConfirm(e.target.value)} aria-invalid={invalid === 'confirm' || undefined} />
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, margin: '10px 0 0', minHeight: 44 }}>
            <input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} style={{ width: 20, height: 20 }} /> Show passwords
          </label>
          {mfa && <>
            {label('cp-code', '6-digit code from your authenticator app')}
            <input id="cp-code" ref={refs.code} type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="admin-input" value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} aria-invalid={invalid === 'code' || undefined} />
          </>}
          {error && <p role="alert" style={{ margin: '10px 0 0', fontSize: 13, color: 'var(--sd-danger)' }}>{error}</p>}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, margin: '4px 0 0', minHeight: 44 }}>
            <input type="checkbox" checked={removeDevices} onChange={e => setRemoveDevices(e.target.checked)} style={{ width: 20, height: 20, flexShrink: 0 }} /> Also remove all Face ID / Touch ID devices
          </label>
          <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
            <button type="submit" className="admin-btn-primary">{busy ? 'Saving…' : 'Save new password'}</button>
            <button type="button" className="admin-btn-secondary" onClick={() => { setOpen(false); setError(''); backToButton(); }}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
