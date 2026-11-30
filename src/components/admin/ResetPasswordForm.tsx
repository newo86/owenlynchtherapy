'use client';

import { useEffect, useRef, useState } from 'react';
import { PRACTICE } from '@/practice.config';
import { tokenFromHash } from './resetToken';

const MIN_PASSWORD_LENGTH = 12; // matches src/lib/adminPassword.ts (a server-only module, so not imported here)

// The reset screen: new password twice, plus the 6-digit code (reset needs
// two-factor on). The token is in the link's fragment; it is kept in memory and
// taken out of the address bar at once.
export function ResetPasswordForm() {
  const [t, setT] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState<'pw' | 'confirm' | 'code' | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [gone, setGone] = useState(false);
  const h1 = useRef<HTMLHeadingElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setT(tokenFromHash(window.location.hash));
    window.history.replaceState(null, '', '/admin/reset');
  }, []);
  const isGone = gone || t === '';
  useEffect(() => { if (done || isGone) h1.current?.focus(); }, [done, isGone]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !t) return;
    setBusy(true); setError(''); setInvalid(null);
    try {
      const res = await fetch('/api/admin/password/reset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ t, password, confirm, code }),
      });
      const json = await res.json().catch(() => ({})) as { error?: string; gone?: boolean; mfaRequired?: boolean };
      if (res.ok) { setDone(true); setPassword(''); setConfirm(''); setCode(''); }
      else if (json.gone) setGone(true);
      else {
        const msg = json.error ?? 'That did not work. Please try again.';
        setError(msg);
        const field = json.mfaRequired ? 'code' : /match/i.test(msg) ? 'confirm' : 'pw';
        setInvalid(field);
        window.setTimeout(() => (field === 'code' ? codeRef : field === 'confirm' ? confirmRef : pwRef).current?.focus(), 0);
      }
    } catch { setError('No connection. Please try again.'); }
    setBusy(false);
  }

  const lbl = { display: 'block', fontSize: 13, margin: '14px 0 6px' } as const;
  return (
    <div className="admin-root" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 20px' }}>
      <div className="admin-card" style={{ position: 'relative', zIndex: 1, padding: '40px 36px 32px', width: '100%', maxWidth: 420, borderRadius: 22 }}>
        <p className="admin-eyebrow" style={{ marginBottom: 10 }}>{PRACTICE.practitionerName} · Admin</p>
        <h1 ref={h1} tabIndex={-1} className="admin-h1" style={{ fontSize: 28, margin: '6px 0 4px', outline: 'none' }}>
          {done ? 'Password changed' : isGone ? 'This link no longer works' : 'Choose a new password'}
        </h1>
        {done ? (
          <>
            <p className="admin-subline">You have been signed out everywhere. Sign in with your new password.</p>
            <a href="/admin/intake" className="admin-btn-primary" style={{ marginTop: 18, display: 'flex', justifyContent: 'center', textDecoration: 'none' }}>Go to sign in</a>
          </>
        ) : isGone ? (
          <>
            <p className="admin-subline">Reset links work once, for 30 minutes. Go back to sign in and tap &ldquo;Forgot password?&rdquo; for a new one.</p>
            <a href="/admin/intake" className="admin-btn-secondary" style={{ marginTop: 18, display: 'inline-flex', textDecoration: 'none' }}>Back to sign in</a>
          </>
        ) : t === null ? (
          <p className="admin-subline">Loading…</p>
        ) : (
          <form onSubmit={submit} style={{ marginTop: 18 }}>
            <p className="admin-subline" id="pw-rules">At least {MIN_PASSWORD_LENGTH} characters. A few ordinary words in a row work well.</p>
            <label htmlFor="rp-new" style={lbl}>New password</label>
            <input id="rp-new" ref={pwRef} type={show ? 'text' : 'password'} autoComplete="new-password" className="admin-input" value={password}
              onChange={e => setPassword(e.target.value)} aria-describedby="pw-rules" aria-invalid={invalid === 'pw' || undefined} autoFocus />
            <label htmlFor="rp-confirm" style={lbl}>Type it again</label>
            <input id="rp-confirm" ref={confirmRef} type={show ? 'text' : 'password'} autoComplete="new-password" className="admin-input" value={confirm}
              onChange={e => setConfirm(e.target.value)} aria-invalid={invalid === 'confirm' || undefined} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, margin: '10px 0 0', minHeight: 44 }}>
              <input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} style={{ width: 20, height: 20 }} /> Show passwords
            </label>
            <label htmlFor="rp-code" style={lbl}>6-digit code from your authenticator app</label>
            <input id="rp-code" ref={codeRef} type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="admin-input" value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} aria-invalid={invalid === 'code' || undefined} style={{ letterSpacing: '0.3em' }} />
            {error && <p role="alert" style={{ margin: '10px 0 0', fontSize: 13, color: 'var(--sd-danger)' }}>{error}</p>}
            <button type="submit" className="admin-btn-primary" style={{ marginTop: 18, width: '100%', justifyContent: 'center' }}>
              {busy ? 'Saving…' : 'Save new password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
