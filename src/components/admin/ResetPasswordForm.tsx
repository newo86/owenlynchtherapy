'use client';

import { useEffect, useState } from 'react';
import { PRACTICE } from '@/practice.config';
const MIN_PASSWORD_LENGTH = 12; // matches src/lib/adminPassword.ts (server-only module, so not imported here)

// The reset screen: new password twice, plus the 6-digit code if two-factor is
// on. The token is kept in memory and taken out of the address bar at once.
export function ResetPasswordForm({ token }: { token: string }) {
  const [t] = useState(token);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => { window.history.replaceState(null, '', '/admin/reset'); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/admin/password/reset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ t, password, confirm, code }),
      });
      const json = await res.json().catch(() => ({})) as { error?: string };
      if (res.ok) { setDone(true); setPassword(''); setConfirm(''); setCode(''); }
      else setError(json.error ?? 'That did not work. Please try again.');
    } catch { setError('No connection. Please try again.'); }
    setBusy(false);
  }

  return (
    <div className="admin-root" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 20px' }}>
      <div className="admin-card" style={{ position: 'relative', zIndex: 1, padding: '40px 36px 32px', width: '100%', maxWidth: 420, borderRadius: 22 }}>
        <p className="admin-eyebrow" style={{ marginBottom: 10 }}>{PRACTICE.practitionerName} · Admin</p>
        <h1 className="admin-h1" style={{ fontSize: 28, margin: '6px 0 4px' }}>{done ? 'Password changed' : 'Choose a new password'}</h1>
        {done ? (
          <>
            <p className="admin-subline">You have been signed out everywhere. Sign in with your new password.</p>
            <a href="/admin/intake" className="admin-btn-primary" style={{ marginTop: 18, display: 'flex', justifyContent: 'center', textDecoration: 'none' }}>Go to sign in</a>
          </>
        ) : !t ? (
          <>
            <p className="admin-subline">This link has expired or was already used. You can ask for a new one.</p>
            <a href="/admin/intake" className="admin-btn-secondary" style={{ marginTop: 18, display: 'inline-flex', textDecoration: 'none' }}>Back to sign in</a>
          </>
        ) : (
          <form onSubmit={submit} style={{ marginTop: 18 }}>
            <p className="admin-subline" id="pw-rules">At least {MIN_PASSWORD_LENGTH} characters. A few ordinary words in a row works well.</p>
            <label htmlFor="rp-new" style={{ display: 'block', fontSize: 13, margin: '14px 0 6px' }}>New password</label>
            <input id="rp-new" type="password" autoComplete="new-password" className="admin-input" value={password} onChange={e => setPassword(e.target.value)} aria-describedby="pw-rules" autoFocus />
            <label htmlFor="rp-confirm" style={{ display: 'block', fontSize: 13, margin: '14px 0 6px' }}>Type it again</label>
            <input id="rp-confirm" type="password" autoComplete="new-password" className="admin-input" value={confirm} onChange={e => setConfirm(e.target.value)} />
            <label htmlFor="rp-code" style={{ display: 'block', fontSize: 13, margin: '14px 0 6px' }}>6-digit code (only if you use two-factor)</label>
            <input id="rp-code" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="admin-input" value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} style={{ letterSpacing: '0.3em' }} />
            {error && <p role="alert" style={{ margin: '10px 0 0', fontSize: 13, color: 'var(--sd-danger)' }}>{error}</p>}
            <button type="submit" disabled={busy} className="admin-btn-primary" style={{ marginTop: 18, width: '100%', justifyContent: 'center' }}>
              {busy ? 'Saving…' : 'Save new password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
