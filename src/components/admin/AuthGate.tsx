'use client';

import { resetQuestionnaireResponses } from './useQuestionnaireResponses';
import { useEffect, useState } from 'react';
import { login, logout, checkSession } from './api';
import { passkeysUsable, platformKind, PLATFORM_WORDS, signInWithPasskey, type PlatformKind } from './passkeyClient';

interface Props {
  children: React.ReactNode;
}

export function AuthGate({ children }: Props) {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [value, setValue] = useState('');
  const [code, setCode] = useState('');
  const [mfaStep, setMfaStep] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [forgotNote, setForgotNote] = useState('');
  const [forgotBusy, setForgotBusy] = useState(false);
  // Face ID / Touch ID: 'checking' until we know; only offered where the site,
  // the database and this browser all support it. Never prompts on its own.
  const [passkey, setPasskey] = useState<'checking' | 'yes' | 'no'>('checking');
  const [kind, setKind] = useState<PlatformKind>('device');
  const [usePassword, setUsePassword] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Ask the server whether this browser already holds a valid session cookie.
    checkSession().then(ok => { if (!cancelled) setAuthed(ok); });
    passkeysUsable().then(ok => {
      if (cancelled) return;
      setKind(platformKind(navigator.userAgent, navigator.maxTouchPoints ?? 0));
      setPasskey(ok ? 'yes' : 'no');
    });
    function onUnauth() {
      resetQuestionnaireResponses();
      void logout();
      setAuthed(false);
      setError('Session expired — please sign in again.');
    }
    window.addEventListener('admin-unauthorized', onUnauth);
    return () => { cancelled = true; window.removeEventListener('admin-unauthorized', onUnauth); };
  }, []);

  if (authed === null) {
    return <div className="admin-root" />;
  }

  if (!authed) {
    const passkeyView = passkey === 'yes' && !usePassword;
    const words = PLATFORM_WORDS[kind];
    return (
      <div className="admin-root" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 20px' }}>
        <div className="admin-bg-shapes" aria-hidden>
          <div className="admin-blob admin-blob-1" />
          <div className="admin-blob admin-blob-2" />
          <div className="admin-blob admin-blob-3" />
          <div className="admin-blob admin-blob-4" />
          <div className="admin-blob admin-blob-5" />
        </div>
        <div className="admin-card" style={{
          position: 'relative',
          zIndex: 1,
          padding: '40px 36px 32px',
          width: '100%',
          maxWidth: 420,
          borderRadius: 22,
        }}>
          <h1 className="admin-h1" style={{ fontSize: 28, margin: '6px 0 4px' }}>{mfaStep ? 'Verify it’s you' : 'Sign in'}</h1>
          {passkey === 'checking' ? <div style={{ minHeight: 120 }} aria-busy="true" /> : passkeyView ? (
            <div>
              <p className="admin-subline">Use {words} on this device to continue.</p>
              <button
                type="button"
                disabled={busy}
                className="admin-btn-primary"
                style={{ marginTop: 22, width: '100%', justifyContent: 'center', minHeight: 44 }}
                onClick={async () => {
                  if (busy) return;
                  setBusy(true); setError('');
                  const res = await signInWithPasskey();
                  setBusy(false);
                  if (res.ok) { setAuthed(true); } else { setError(res.error); }
                }}
              >
                {busy ? 'Waiting for ' + words + '…' : kind === 'device' ? 'Sign in with this device' : `Sign in with ${words}`}
              </button>
              {error && <p role="alert" style={{ margin: '10px 0 0', fontSize: 14, color: 'var(--sd-danger)' }}>{error}</p>}
              <button
                type="button"
                onClick={() => { setUsePassword(true); setError(''); }}
                style={{ marginTop: 14, width: '100%', minHeight: 44, background: 'none', border: 'none', color: 'var(--sd-ink)', fontSize: 14, textDecoration: 'underline', cursor: 'pointer' }}
              >
                Use password instead
              </button>
            </div>
          ) : <>
          <p className="admin-subline">{mfaStep ? 'Enter the 6-digit code from your authenticator app.' : 'Enter your password to continue.'}</p>
          <form
            onSubmit={async e => {
              e.preventDefault();
              if (busy) return;
              if (!mfaStep) {
                if (!value.trim()) return;
                setBusy(true);
                setError('');
                const res = await login(value.trim());
                setBusy(false);
                if (res.ok) { setValue(''); setCode(''); setAuthed(true); }
                else if (res.mfaRequired) { setMfaStep(true); setError(res.error && /paused/i.test(res.error) ? res.error : ''); }
                else { setError(res.error && /paused|too many/i.test(res.error) ? res.error : 'That password is not right.'); }
              } else {
                if (!code.trim()) return;
                setBusy(true);
                setError('');
                const res = await login(value.trim(), code.trim());
                setBusy(false);
                if (res.ok) { setValue(''); setCode(''); setMfaStep(false); setAuthed(true); }
                else { setError(res.error ?? 'Invalid verification code.'); }
              }
            }}
            style={{ marginTop: 22 }}
          >
            {!mfaStep ? (
              <>
              <label htmlFor="signin-pw" style={{ display: 'block', fontSize: 13, margin: '0 0 6px' }}>Password</label>
              <input
                id="signin-pw"
                type="password"
                autoComplete="current-password"
                value={value}
                onChange={e => setValue(e.target.value)}
                autoFocus
                className="admin-input"
              />
              </>
            ) : (
              <>
              <label htmlFor="signin-code" style={{ display: 'block', fontSize: 14, margin: '0 0 6px' }}>6-digit code</label>
              <input
                id="signin-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                placeholder="123456"
                value={code}
                onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                autoFocus
                className="admin-input"
                style={{ letterSpacing: '0.4em', textAlign: 'center', fontSize: 18 }}
              />
              </>
            )}
            {error && (
              <p role="alert" style={{ margin: '10px 0 0', fontSize: 14, color: /paused/i.test(error) ? 'var(--sd-ink)' : 'var(--sd-danger)' }}>{error}</p>
            )}
            <button type="submit" disabled={busy} className="admin-btn-primary" style={{ marginTop: 18, width: '100%', justifyContent: 'center' }}>
              {busy ? (mfaStep ? 'Verifying…' : 'Signing in…') : (mfaStep ? 'Verify' : 'Continue')}
            </button>
            {!mfaStep && (
              <button
                type="button"
                disabled={forgotBusy}
                onClick={async () => {
                  setForgotBusy(true); setError(''); setForgotNote('');
                  try {
                    const res = await fetch('/api/admin/password/forgot', { method: 'POST', cache: 'no-store' });
                    const json = await res.json().catch(() => ({})) as { message?: string };
                    setForgotNote(json.message ?? 'Something went wrong. Please try again later.');
                  } catch { setForgotNote('No connection. Please try again.'); }
                  setForgotBusy(false);
                }}
                style={{ marginTop: 14, width: '100%', minHeight: 44, background: 'none', border: 'none', color: 'var(--sd-ink)', fontSize: 14, textDecoration: 'underline', cursor: 'pointer' }}
              >
                {forgotBusy ? 'Sending link…' : 'Forgot password?'}
              </button>
            )}
            <p role="status" style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--sd-ink-soft)' }}>{mfaStep ? '' : forgotNote}</p>
            {mfaStep && (
              <button
                type="button"
                onClick={() => { setMfaStep(false); setCode(''); setError(''); }}
                style={{ marginTop: 12, width: '100%', background: 'none', border: 'none', color: 'var(--ink-muted)', fontSize: 12, cursor: 'pointer' }}
              >
                ← Back
              </button>
            )}
          </form>
          </>}
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
