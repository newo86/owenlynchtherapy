'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { adminFetch } from './api';
import { finishAddPasskey, platformAuthenticatorAvailable, platformKind, PLATFORM_WORDS, startAddPasskey } from './passkeyClient';

// Settings > Account > Sign-in devices. A device added here signs in with Face ID
// or Touch ID instead of the password and code; any other device still needs both.
// Adding is two steps so the Face ID prompt starts straight from a tap (iOS
// Safari requires that): 1) password (+ code) and a name, 2) "Continue".
interface Device { id: string; label: string; created_at: string; last_used_at: string | null; synced?: boolean }
type RegOptions = Extract<Awaited<ReturnType<typeof startAddPasskey>>, { ok: true }>['options'];

const short = (iso: string) => new Date(iso).toLocaleDateString('en-IE', { timeZone: 'Europe/Dublin', day: 'numeric', month: 'short' });
const kindNow = () => platformKind(navigator.userAgent, navigator.maxTouchPoints ?? 0);
const guess = () => {
  const k = kindNow();
  return k === 'face' ? 'iPhone' : k === 'touch' ? 'MacBook' : /iPad/i.test(navigator.userAgent) ? 'iPad' : '';
};
const shown = (d: Device) => (d.synced ? `${d.label} (synced to your Apple devices)` : d.label);

export function SignInDevices() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [canAdd, setCanAdd] = useState(false);
  const [platformOk, setPlatformOk] = useState(false);
  const [mfa, setMfa] = useState<boolean | null>(null);
  const [step, setStep] = useState<'closed' | 'details' | 'continue'>('closed');
  const [pending, setPending] = useState<{ options: RegOptions; label: string; at: number } | null>(null);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [soft, setSoft] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<Device | null>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const keepBtn = useRef<HTMLButtonElement>(null);
  const continueBtn = useRef<HTMLButtonElement>(null);
  const removeBtns = useRef<Record<string, HTMLButtonElement | null>>({});
  const toTrigger = (id?: string) => window.setTimeout(() => (id ? removeBtns.current[id] : addBtn.current)?.focus(), 0);

  const load = useCallback(async () => {
    try {
      const res = await adminFetch('/api/admin/passkey/list');
      if (!res.ok) { setDevices(null); return; }
      const j = await res.json() as { devices: Device[]; available: boolean };
      setDevices(j.devices); setCanAdd(j.available);
    } catch { setDevices(null); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    void platformAuthenticatorAvailable().then(setPlatformOk);
    adminFetch('/api/admin/mfa').then(r => r.json()).then(j => setMfa(Boolean(j?.enabled))).catch(() => setMfa(true));
  }, []);
  useEffect(() => { if (confirming) keepBtn.current?.focus(); }, [confirming]);

  // Not set up (or unreachable): show nothing rather than a broken section.
  if (devices === null) return null;

  const words = PLATFORM_WORDS[typeof navigator === 'undefined' ? 'device' : kindNow()];
  const method = words === 'this device' ? 'Face ID or Touch ID' : words;

  async function details(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setNote(''); setSoft(false);
    const res = await startAddPasskey({ password, code, label: name });
    setBusy(false);
    if (res.ok) { setPending({ options: res.options, label: res.label, at: Date.now() }); setPassword(''); setCode(''); setStep('continue'); }
    else { if (res.mfaRequired) setMfa(true); setError(res.error); }
  }

  async function proceed() {
    if (busy || !pending) return;
    // Options older than ~4 minutes are about to expire on the server: start over, no prompt.
    if (Date.now() - pending.at > 4 * 60 * 1000) {
      setPending(null); setStep('details'); setSoft(true); setError('That took a while, please enter your password again.');
      return;
    }
    // The prompt starts here, straight from the tap.
    const attempt = finishAddPasskey(pending.options, pending.label, words === 'this device' ? 'sign-in' : words);
    setBusy(true); setError(''); setSoft(false);
    const res = await attempt;
    setBusy(false);
    if (res.ok) {
      setStep('closed'); setPending(null); setName('');
      setNote(`Device added. It can now sign in with ${method}.`);
      void load(); toTrigger();
    } else { setError(res.error); setSoft(Boolean(res.cancelled)); window.setTimeout(() => continueBtn.current?.focus(), 0); }
  }

  function cancelAdd() { setStep('closed'); setPending(null); setError(''); setPassword(''); setCode(''); toTrigger(); }

  async function remove(d: Device) {
    setBusy(true); setError(''); setNote('');
    try {
      const res = await adminFetch('/api/admin/passkey/remove', { method: 'POST', body: JSON.stringify({ id: d.id }) });
      const j = await res.json().catch(() => ({})) as { error?: string };
      if (res.ok) setNote(`${d.label} removed. If it was lost or stolen, also use Sign out everywhere below.`); else setError(j.error ?? 'Could not remove it. Nothing was changed.');
    } catch { setError('No connection. Nothing was changed.'); }
    setConfirming(null); setBusy(false);
    void load(); toTrigger();
  }

  const label = (id: string, text: string) => <label htmlFor={id} style={{ display: 'block', fontSize: 13, margin: '12px 0 6px' }}>{text}</label>;
  const both = mfa === false ? 'password' : 'password and code';
  return (
    <div className="sd-account-row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }} role="group" aria-label="Sign-in devices">
      <div>
        <b>Sign-in devices</b>
        <span>Sign in with Face ID or Touch ID instead of your {both}. Add it once on your iPhone or Mac; your other Apple devices on the same Apple Account usually get it too. Any other device asks for your {both}.</span>
      </div>
      {step === 'closed' && canAdd && platformOk && (
        <button type="button" ref={addBtn} className="admin-btn-secondary" onClick={() => { setStep('details'); setName(guess()); setNote(''); setError(''); }}>Add this device</button>
      )}

      <ul style={{ flexBasis: '100%', listStyle: 'none', margin: 0, padding: 0 }}>
        {devices.length === 0 && <li style={{ fontSize: 14, color: 'var(--sd-ink-soft)', padding: '6px 0' }}>No devices added yet.</li>}
        {devices.map(d => (
          <li key={d.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', padding: '8px 0', minHeight: 44 }}>
            <span style={{ display: 'block', minWidth: 0 }}>
              <b style={{ display: 'block', fontSize: 16 }}>{shown(d)}</b>
              <span style={{ display: 'block', fontSize: 14 }}>Added {short(d.created_at)} · {d.last_used_at ? `last used ${short(d.last_used_at)}` : 'not used yet'}</span>
            </span>
            {confirming?.id === d.id ? (
              <span role="group" aria-label={`Confirm removing ${d.label}`} style={{ flexBasis: '100%' }}>
                <span style={{ display: 'block', fontSize: 14, marginBottom: 8 }}>
                  Remove {d.label}? Face ID or Touch ID will stop working on it{d.synced ? ' (and may stop on your other Apple devices that share it)' : ''}. You can still sign in with your {both}.
                </span>
                <span style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="admin-btn-primary" disabled={busy} onClick={() => void remove(d)}>Yes, remove</button>
                  <button type="button" ref={keepBtn} className="admin-btn-secondary" onClick={() => { setConfirming(null); toTrigger(d.id); }}>Keep it</button>
                </span>
              </span>
            ) : (
              <button type="button" ref={el => { removeBtns.current[d.id] = el; }} className="admin-btn-secondary" onClick={() => { setConfirming(d); setNote(''); setError(''); }} aria-label={`Remove ${d.label}`}>Remove</button>
            )}
          </li>
        ))}
      </ul>

      {step === 'details' && (
        <form onSubmit={details} style={{ flexBasis: '100%', maxWidth: 360 }}>
          {label('sd-name', 'Name for this device')}
          <input id="sd-name" className="admin-input" value={name} maxLength={40} onChange={e => setName(e.target.value)} placeholder="iPhone" autoFocus />
          {label('sd-pw', 'Your password')}
          <input id="sd-pw" type="password" autoComplete="current-password" className="admin-input" value={password} onChange={e => setPassword(e.target.value)} />
          {mfa && <>
            {label('sd-code', '6-digit code from your authenticator app')}
            <input id="sd-code" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="admin-input" value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          </>}
          <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
            <button type="submit" className="admin-btn-primary" disabled={busy || !password}>{busy ? 'Checking…' : 'Next'}</button>
            <button type="button" className="admin-btn-secondary" onClick={cancelAdd}>Cancel</button>
          </div>
        </form>
      )}
      {step === 'continue' && pending && (
        <div style={{ flexBasis: '100%', maxWidth: 360 }}>
          <p style={{ margin: '4px 0 0', fontSize: 14 }}>Password checked. Now confirm with {method} to add {pending.label}.</p>
          <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
            <button type="button" ref={continueBtn} className="admin-btn-primary" disabled={busy} autoFocus onClick={() => void proceed()}>{busy ? `Waiting for ${method}…` : `Continue with ${method}`}</button>
            <button type="button" className="admin-btn-secondary" onClick={cancelAdd}>Cancel</button>
          </div>
        </div>
      )}
      <p role={error && !soft ? 'alert' : 'status'} style={{ flexBasis: '100%', margin: 0, fontSize: 13, color: error && !soft ? 'var(--sd-danger)' : 'var(--sd-ink-soft)' }}>{error || note}</p>
    </div>
  );
}
