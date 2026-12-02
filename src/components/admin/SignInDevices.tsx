'use client';

import { useCallback, useEffect, useState } from 'react';
import { adminFetch } from './api';
import { addPasskey, platformKind, PLATFORM_WORDS } from './passkeyClient';

// Settings > Account > Sign-in devices. Devices added here sign in with Face ID
// or Touch ID alone; any other device needs the password and Authenticator code.
interface Device { id: string; label: string; created_at: string; last_used_at: string | null }

const short = (iso: string) => new Date(iso).toLocaleDateString('en-IE', { timeZone: 'Europe/Dublin', day: 'numeric', month: 'short' });
const guess = () => {
  const k = platformKind(navigator.userAgent, navigator.maxTouchPoints ?? 0);
  return k === 'face' ? (/iPad/i.test(navigator.userAgent) ? 'iPad' : 'iPhone') : k === 'touch' ? 'MacBook' : '';
};

export function SignInDevices() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [canAdd, setCanAdd] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mfa, setMfa] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<Device | null>(null);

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
    if (!adding) return;
    adminFetch('/api/admin/mfa').then(r => r.json()).then(j => setMfa(Boolean(j?.enabled))).catch(() => setMfa(true));
  }, [adding]);

  // Not set up (or unreachable): show nothing rather than a broken section.
  if (devices === null) return null;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setNote('');
    const res = await addPasskey({ password, code, label: name });
    setBusy(false);
    if (res.ok) {
      setAdding(false); setPassword(''); setCode(''); setName('');
      setNote('Device added. It can now sign in with Face ID or Touch ID.');
      void load();
    } else {
      if (res.mfaRequired) setMfa(true);
      setError(res.error);
    }
  }

  async function remove(d: Device) {
    setBusy(true); setError(''); setNote('');
    try {
      const res = await adminFetch('/api/admin/passkey/remove', { method: 'POST', body: JSON.stringify({ id: d.id }) });
      const j = await res.json().catch(() => ({})) as { error?: string };
      if (res.ok) setNote(`${d.label} removed. If it was lost, also use Sign out on all devices.`); else setError(j.error ?? 'Could not remove it. Nothing was changed.');
    } catch { setError('No connection. Nothing was changed.'); }
    setConfirming(null); setBusy(false);
    void load();
  }

  const label = (id: string, text: string) => <label htmlFor={id} style={{ display: 'block', fontSize: 13, margin: '12px 0 6px' }}>{text}</label>;
  return (
    <div className="sd-account-row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }} role="group" aria-label="Sign-in devices">
      <div>
        <b>Sign-in devices</b>
        <span>Devices added here sign in with Face ID or Touch ID. Any other device needs your password and Authenticator code.</span>
      </div>
      {!adding && canAdd && (
        <button type="button" className="admin-btn-secondary" onClick={() => { setAdding(true); setName(guess()); setNote(''); setError(''); }}>Add this device</button>
      )}
      {!canAdd && <span>Not available on this version of the site.</span>}

      <ul style={{ flexBasis: '100%', listStyle: 'none', margin: 0, padding: 0 }}>
        {devices.length === 0 && <li style={{ fontSize: 14, color: 'var(--sd-ink-soft)', padding: '6px 0' }}>No devices added yet.</li>}
        {devices.map(d => (
          <li key={d.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 0', minHeight: 44 }}>
            <span style={{ fontSize: 14 }}>
              <b style={{ display: 'inline' }}>{d.label}</b>{' '}
              <span>Added {short(d.created_at)} · {d.last_used_at ? `last used ${short(d.last_used_at)}` : 'not used yet'}</span>
            </span>
            {confirming?.id === d.id ? (
              <span role="group" aria-label={`Confirm removing ${d.label}`} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13 }}>Remove {d.label}? It will need the password and code again.</span>
                <button type="button" className="admin-btn-primary" disabled={busy} onClick={() => void remove(d)}>Yes, remove</button>
                <button type="button" className="admin-btn-secondary" onClick={() => setConfirming(null)}>Keep it</button>
              </span>
            ) : (
              <button type="button" className="admin-btn-secondary" onClick={() => { setConfirming(d); setNote(''); setError(''); }} aria-label={`Remove ${d.label}`}>Remove</button>
            )}
          </li>
        ))}
      </ul>

      {adding && (
        <form onSubmit={add} style={{ flexBasis: '100%', maxWidth: 360 }}>
          <p style={{ margin: '4px 0 0', fontSize: 13 }}>
            {PLATFORM_WORDS[platformKind(navigator.userAgent, navigator.maxTouchPoints ?? 0)] === 'this device' ? 'Your device will ask you to confirm.' : `${PLATFORM_WORDS[platformKind(navigator.userAgent, navigator.maxTouchPoints ?? 0)]} will ask you to confirm.`}
          </p>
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
            <button type="submit" className="admin-btn-primary" disabled={busy || !password}>{busy ? 'Adding…' : 'Add device'}</button>
            <button type="button" className="admin-btn-secondary" onClick={() => { setAdding(false); setError(''); setPassword(''); setCode(''); }}>Cancel</button>
          </div>
        </form>
      )}
      <p role={error ? 'alert' : 'status'} style={{ flexBasis: '100%', margin: 0, fontSize: 13, color: error ? 'var(--sd-danger)' : 'var(--sd-ink-soft)' }}>{error || note}</p>
    </div>
  );
}
