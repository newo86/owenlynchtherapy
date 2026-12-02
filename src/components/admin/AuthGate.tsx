'use client';

import { resetQuestionnaireResponses } from './useQuestionnaireResponses';
import { useCallback, useEffect, useRef, useState } from 'react';
import { login, logout, checkSession } from './api';
import { fetchLoginOptions, passkeyIsHere, passkeysUsable, platformKind, PLATFORM_WORDS, signInWithPasskey, type LoginOptions, type PlatformKind } from './passkeyClient';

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
  const [usePassword, setUsePassword] = useState(true);
  const [here, setHere] = useState(false);
  const [softError, setSoftError] = useState(false); // a cancelled prompt is not an error: neutral colour
  // Sign-in options fetched BEFORE the tap, so the Face ID prompt starts straight
  // from the tap (iOS Safari refuses it otherwise). Refreshed before they expire.
  const optsRef = useRef<{ options: LoginOptions; at: number } | null>(null);
  const [optsReady, setOptsReady] = useState(false);
  const prefetch = useCallback(async () => {
    const r = await fetchLoginOptions();
    if ('options' in r) { optsRef.current = { options: r.options, at: Date.now() }; setOptsReady(true); }
    else { optsRef.current = null; setOptsReady(false); }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Ask the server whether this browser already holds a valid session cookie.
    checkSession().then(ok => { if (!cancelled) setAuthed(ok); });
    passkeysUsable().then(ok => {
      if (cancelled) return;
      setKind(platformKind(navigator.userAgent, navigator.maxTouchPoints ?? 0));
      const hereFlag = passkeyIsHere();
      setHere(hereFlag);
      // Open on the passkey view only on a device that has used one before.
      setUsePassword(!(ok && hereFlag));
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

  const showingPasskey = authed === false && passkey === 'yes' && !usePassword;
  useEffect(() => {
    if (!showingPasskey) return;
    const first = window.setTimeout(() => { void prefetch(); }, 0);
    const t = window.setInterval(() => { void prefetch(); }, 4 * 60 * 1000);
    return () => { window.clearTimeout(first); window.clearInterval(t); };
  }, [showingPasskey, prefetch]);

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
          {passkey === 'checking' ? <p className="admin-subline" role="status" style={{ minHeight: 120 }}>Checking…</p> : passkeyView ? (
            <div>
              <p className="admin-subline">{kind === 'device' ? 'Use this device to continue.' : `Use ${words} to continue.`}</p>
              <button
                type="button"
                disabled={busy || !optsReady}
                className="admin-btn-primary"
                style={{ marginTop: 22, width: '100%', justifyContent: 'center', minHeight: 44 }}
                onClick={async () => {
                  if (busy) return;
                  const cur = optsRef.current;
                  if (!cur) return;
                  // Stale (older than ~4 minutes): get fresh options and ask for another tap.
                  if (Date.now() - cur.at > 4 * 60 * 1000) { setOptsReady(false); void prefetch(); return; }
                  // Straight into the prompt: nothing is awaited before it.
                  const attempt = signInWithPasskey(cur.options, words);
                  setBusy(true); setError(''); setSoftError(false);
                  const res = await attempt;
                  setBusy(false);
                  if (res.ok) { setAuthed(true); }
                  else { setError(res.error); setSoftError(Boolean(res.cancelled)); setOptsReady(false); void prefetch(); }
                }}
              >
                {busy ? `Waiting for ${words}…` : !optsReady ? 'Getting ready…' : kind === 'device' ? 'Sign in with this device' : `Sign in with ${words}`}
              </button>
              {error && <p role="alert" style={{ margin: '10px 0 0', fontSize: 14, color: softError ? 'var(--sd-ink)' : 'var(--sd-danger)' }}>{error}</p>}
              <button
                type="button"
                onClick={() => { setUsePassword(true); setError(''); setSoftError(false); }}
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
            {!mfaStep && passkey === 'yes' && (
              <button
                type="button"
                onClick={() => { setUsePassword(false); setError(''); setSoftError(false); }}
                style={{ marginTop: 2, width: '100%', minHeight: 44, background: 'none', border: 'none', color: 'var(--sd-ink)', fontSize: 14, textDecoration: 'underline', cursor: 'pointer' }}
              >
                {here ? `Use ${words === 'this device' ? 'this device' : words} instead` : 'Sign in with Face ID / Touch ID'}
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
