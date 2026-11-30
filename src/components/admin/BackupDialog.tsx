'use client';

import { useEffect, useRef, useState } from 'react';
import { adminFetch } from './api';

// Small dialog for "Download backup": the backup holds every client record, so
// it asks for the dashboard password again (and the 6-digit code when
// two-factor is on). The file is downloaded here; nothing is kept.
interface Props {
  onClose: () => void;
  onDone: (note: { kind: 'ok' | 'error'; msg: string }) => void;
}

export function BackupDialog({ onClose, onDone }: Props) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    first.current?.focus();
    adminFetch('/api/admin/mfa').then(r => r.json()).then(j => { if (j?.enabled) setNeedCode(true); }).catch(() => setNeedCode(true));
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!password) { setError('Enter your password to continue.'); return; }
    setBusy(true); setError('');
    try {
      const res = await adminFetch('/api/admin/backup', { method: 'POST', body: JSON.stringify({ password, code }) });
      if (!res.ok) {
        const json = await res.json().catch(() => ({})) as { error?: string; mfaRequired?: boolean };
        if (json.mfaRequired) setNeedCode(true);
        setError(json.error ?? 'Backup failed, try again.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `practice-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onDone({ kind: 'ok', msg: 'Backup downloaded. Store it somewhere safe, it contains client information. A notice was sent to the practice email.' });
    } catch {
      setError('Network error. No backup was downloaded.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(42,77,60,0.32)', zIndex: 110, animation: 'admin-fade-in 150ms ease' }} />
      <form
        onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="backup-title"
        style={{
          position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
          background: 'white', borderRadius: 18, boxShadow: '0 24px 64px rgba(42,77,60,0.18)',
          zIndex: 120, width: 'min(400px, 92vw)', maxHeight: '92dvh', overflowY: 'auto', padding: 24,
          display: 'flex', flexDirection: 'column', gap: 12, animation: 'admin-pop-in 180ms ease',
        }}
      >
        <h2 id="backup-title" className="admin-h2" style={{ margin: 0 }}>Download backup</h2>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-muted)', lineHeight: 1.6 }}>
          The backup holds every client record, so please confirm it is you.
        </p>
        <label htmlFor="backup-password" style={{ fontSize: 13 }}>Your dashboard password</label>
        <input
          id="backup-password" ref={first} type="password" autoComplete="current-password" className="admin-input"
          value={password} onChange={e => { setPassword(e.target.value); setError(''); }}
        />
        {needCode && (
          <>
            <label htmlFor="backup-code" style={{ fontSize: 13 }}>6-digit code from your authenticator</label>
            <input
              id="backup-code" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="admin-input"
              value={code} onChange={e => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); }}
              style={{ letterSpacing: '0.4em', textAlign: 'center' }}
            />
          </>
        )}
        {error && <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--sd-danger)' }}>{error}</p>}
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="submit" className="admin-btn-primary" disabled={busy}>{busy ? 'Preparing…' : 'Download'}</button>
          <button type="button" className="admin-btn-secondary" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </>
  );
}
