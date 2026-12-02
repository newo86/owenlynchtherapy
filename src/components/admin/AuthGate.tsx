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
  const [optsState, setOptsState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [optsError, setOptsError] = useState('');
  const [readyNote, setReadyNote] = useState('');
  const runRef = useRef(0); // a newer prefetch (or leaving the view) cancels an older one
  const cancelPrefetch = useCallback(() => { runRef.current++; }, []);
  const prefetch = useCallback(async () => {
    const run = ++runRef.current;
    setOptsState('loading');
    // Up to two quiet automatic retries (2 s, then 5 s); after that, "Try again".
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetchLoginOptions();
      if (run !== runRef.current) return;
      if ('options' in r) { optsRef.current = { options: r.options, at: Date.now() }; setOptsState('ready'); setOptsError(''); return; }
      optsRef.current = null;
      setOptsState('failed'); setOptsError(r.error);
      if (attempt === 2) return;
      await new Promise(res => window.setTimeout(res, attempt === 0 ? 2000 : 5000));
      if (run !== runRef.current) return;
      setOptsState('loading');
    }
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
    const STALE = 4 * 60 * 1000;
    const stale = () => !optsRef.current || Date.now() - optsRef.current.at > STALE;
    const first = window.setTimeout(() => { void prefetch(); }, 0);
    const t = window.setInterval(() => { void prefetch(); }, STALE);
    // A phone that slept: refresh as soon as the page is visible again.
    const onVisible = () => { if (document.visibilityState === 'visible' && stale()) void prefetch(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearTimeout(first); window.clearInterval(t); cancelPrefetch(); document.removeEventListener('visibilitychange', onVisible); };
  }, [showingPasskey, prefetch, cancelPrefetch]);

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
              {optsState === 'failed' ? (
                <div style={{ marginTop: 22 }}>
                  <p role="alert" style={{ margin: '0 0 10px', fontSize: 14, color: 'var(--sd-ink)' }}>{optsError || 'Could not get ready.'} You can try again or use your password.</p>
                  <button type="button" className="admin-btn-primary" style={{ width: '100%', justifyContent: 'center', minHeight: 44 }} onClick={() => { void prefetch(); }}>Try again</button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy || optsState !== 'ready'}
                  className="admin-btn-primary"
                  style={{ marginTop: 22, width: '100%', justifyContent: 'center', minHeight: 44 }}
                  onClick={async () => {
                    if (busy) return;
                    const cur = optsRef.current;
                    if (!cur) return;
                    // Stale (older than ~4 minutes): refresh and ask for another tap.
                    if (Date.now() - cur.at > 4 * 60 * 1000) {
                      setReadyNote('');
                      await prefetch();
                      if (optsRef.current) setReadyNote('Ready, tap again.');
                      return;
                    }
                    // Straight into the prompt: nothing is awaited before it.
                    const attempt = signInWithPasskey(cur.options, words);
                    setBusy(true); setError(''); setSoftError(false); setReadyNote('');
                    const res = await attempt;
                    setBusy(false);
                    if (res.ok) { setAuthed(true); }
                    else { setError(res.error); setSoftError(Boolean(res.cancelled)); setHere(passkeyIsHere()); void prefetch(); }
                  }}
                >
                  {busy ? `Waiting for ${words}…` : optsState === 'loading' ? 'Getting ready…' : kind === 'device' ? 'Sign in with this device' : `Sign in with ${words}`}
                </button>
              )}
              {readyNote && !error && <p role="status" style={{ margin: '10px 0 0', fontSize: 14, color: 'var(--sd-ink)' }}>{readyNote}</p>}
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
                {here ? `Use ${words} instead` : kind === 'device' ? 'Sign in with this device' : `Sign in with ${words}`}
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
