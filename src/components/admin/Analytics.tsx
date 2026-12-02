'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Mail, Link2, Check, Users } from 'lucide-react';
import { adminFetch, formatDate } from './api';
import type { ClientRow } from './types';
import { DtDisclosure } from './DtDisclosure';
import { useQuestionnaireResponses, type ResponseRow, type PendingRow } from './useQuestionnaireResponses';
import { cnipChange } from '@/lib/questionnaires/beforeSession';
import {
  OCIR_ITEMS, OCIR_RESPONSES, OCIR_SUBSCALES, OCIR_COPYRIGHT, ocirScoresOf, ocirChange, type OcirAnswers,
} from '@/lib/questionnaires/ocir';
import { PRACTICE } from '@/practice.config';
import {
  CNIP_SCALES, CNIP_ADDITIONAL, CNIP_ADDITIONAL_SHORT, scoreCnip, summariseCnip,
  type CnipAnswers, type CnipScaleScore,
} from '@/lib/questionnaires/cnip';
import {
  VALUES, LIFE_AREAS, valueName, valueDesc, areaGaps, type ValuesAnswers,
} from '@/lib/questionnaires/values';

type Kind = 'values' | 'cnip' | 'ocir';
/** The practitioner's own test links: no client record behind them. */
const TEST_ID = 'test';
const KIND_LABEL: Record<Kind, string> = { values: 'Finding your values', cnip: 'Therapy preferences (C–NIP–2)', ocir: 'Everyday experiences (OCI-R)' };

/** `embedded`: inside the Forms page, where the sending tools come first and the
 *  results follow under a "Questionnaire results" heading. */
/** One client's questionnaire results, for the desktop Clients page: the
 *  C–NIP–2 summary and how it changed over time, and their values worksheet.
 *  Read-only; it uses the same results pieces as the Forms page. */
export function ClientQuestionnaireResults({ client }: { client: ClientRow }) {
  const { responses: all, status } = useQuestionnaireResponses();
  const nameOf = useCallback(() => client.full_name, [client.full_name]);

  if (status === 'error') return <p className="dt-hint">Couldn&apos;t load questionnaire results.</p>;
  if (status === 'idle' || status === 'loading') return <p className="dt-hint">Loading questionnaire results…</p>;
  const responses = all.filter(r => r.client_id === client.id);
  const cnip = responses.filter(r => r.kind === 'cnip');
  const values = responses.filter(r => r.kind === 'values');
  const ocir = responses.filter(r => r.kind === 'ocir');
  if (cnip.length === 0 && values.length === 0 && ocir.length === 0) {
    return <p className="dt-hint">No questionnaires completed yet. Send one from Forms; the results appear here.</p>;
  }
  return (
    <div className="admin-qa dt-qa">
      {cnip.length > 0 && <CnipSection responses={cnip} nameOf={nameOf} compact />}
      {ocir.length > 0 && <OcirSection responses={ocir} nameOf={nameOf} compact />}
      {values.length > 0 && <ValuesSection responses={values} nameOf={nameOf} compact />}
    </div>
  );
}

export function Analytics({ clients, embedded = false, sendPreset }: { clients: ClientRow[]; embedded?: boolean; sendPreset?: { kind: SendChoice; n: number } }) {
  const { responses, pending, status, refresh } = useQuestionnaireResponses();
  const loadState = status === 'idle' ? 'loading' : status;
  const [tab, setTab] = useState<Kind>('cnip');
  const load = refresh;
  // Forms is opened on purpose: pick up anything submitted since the dashboard loaded.
  useEffect(() => { void refresh(); }, [refresh]);

  const nameOf = useCallback(
    (id: string) => id === TEST_ID ? 'Test (you)' : clients.find(c => c.id === id)?.full_name ?? 'Former client',
    [clients],
  );
  const hasTests = responses.some(r => r.client_id === TEST_ID) || pending.some(p => p.client_id === TEST_ID);
  const [clearing, setClearing] = useState(false);
  async function clearTests() {
    if (!confirm('Delete all your test links and test results? Client results are not touched.')) return;
    setClearing(true);
    try {
      const res = await adminFetch('/api/admin/questionnaires', { method: 'DELETE' });
      if (!res.ok) alert('Could not clear the test results. Please try again.');
      await load();
    } finally { setClearing(false); }
  }

  return (
    <div className="admin-qa">
      <SendPanel key={sendPreset?.n ?? 0} clients={clients} onSent={load} initialKind={sendPreset?.kind} />

      {hasTests && (
        <p className="admin-qa-testbar">
          You have test results from trying the forms yourself. They’re marked “Test (you)” and left out of the caseload figures.
          <button type="button" className="admin-link" disabled={clearing} onClick={() => void clearTests()}>
            {clearing ? 'Clearing…' : 'Clear test results'}
          </button>
        </p>
      )}

      {loadState === 'missing' && (
        <p className="admin-qa-note" role="alert">The questionnaires table isn’t in the database yet. Run supabase/migrations/questionnaires.sql (via /db-migrate) and reload.</p>
      )}
      {loadState === 'error' && (
        <p className="admin-qa-note" role="alert">Couldn’t load questionnaire results. <button className="admin-link" onClick={() => void load()}>Retry</button></p>
      )}

      {pending.length > 0 && (
        <section className="admin-card" aria-labelledby="qa-pending-h">
          <h2 id="qa-pending-h" className="admin-h2">Waiting to be completed</h2>
          <ul className="admin-qa-pending">
            {pending.map(p => (
              <li key={p.id}>
                <b className="pii">{nameOf(p.client_id)}</b>
                <span>{KIND_LABEL[p.kind]}</span>
                <span className="admin-qa-muted">
                  {p.emailed_at ? 'Emailed' : 'Link made'} {formatDate(p.created_at)} · open until {formatDate(p.expires_at)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {embedded && <h2 className="admin-h2 admin-qa-resultshead">Questionnaire results</h2>}

      <div className="admin-qa-tabs" role="tablist" aria-label="Questionnaire">
        {(['cnip', 'values', 'ocir'] as Kind[]).map(k => (
          <button key={k} role="tab" aria-selected={tab === k} className={`admin-qa-tab${tab === k ? ' is-active' : ''}`} onClick={() => setTab(k)}>
            {k === 'cnip' ? 'Preferences' : k === 'values' ? 'Values' : 'OCI-R'}
            <span className="admin-qa-count">{responses.filter(r => r.kind === k).length}</span>
          </button>
        ))}
      </div>

      {loadState === 'ok' && (
        tab === 'cnip'
          ? <CnipSection responses={responses.filter(r => r.kind === 'cnip')} nameOf={nameOf} />
          : tab === 'ocir'
            ? <OcirSection responses={responses.filter(r => r.kind === 'ocir')} nameOf={nameOf} />
            : <ValuesSection responses={responses.filter(r => r.kind === 'values')} nameOf={nameOf} />
      )}
    </div>
  );
}

// ── Sending ────────────────────────────────────────────────────────────────

type SendChoice = Kind | 'both';
const CHOICE_LABEL: Record<SendChoice, string> = { both: 'Values + C\u2060–\u2060NIP\u2060–\u20602', cnip: 'C\u2060–\u2060NIP\u2060–\u20602', values: 'Values', ocir: 'OCI-R' };
const CHOICE_TEXT: Record<SendChoice, string> = {
  both: 'the values and preferences questionnaires',
  cnip: KIND_LABEL.cnip,
  values: KIND_LABEL.values,
  ocir: KIND_LABEL.ocir,
};

function ChoiceSeg({ value, onChange, labelId, bulk = false }: { value: SendChoice; onChange: (c: SendChoice) => void; labelId: string; /** The OCI-R is only ever sent one client at a time. */ bulk?: boolean }) {
  return (
    <div className="admin-qa-seg" role="radiogroup" aria-labelledby={labelId}>
      {((bulk ? ['both', 'values', 'cnip'] : ['both', 'values', 'cnip', 'ocir']) as SendChoice[]).map(k => (
        <button key={k} type="button" role="radio" aria-checked={value === k} className={value === k ? 'is-on' : ''} onClick={() => onChange(k)}>
          {CHOICE_LABEL[k]}
        </button>
      ))}
    </div>
  );
}

function SendPanel({ clients, onSent, initialKind }: { clients: ClientRow[]; onSent: () => void; initialKind?: SendChoice }) {
  const sorted = useMemo(
    () => clients.slice().sort((a, b) => Number(a.status === 'completed') - Number(b.status === 'completed') || a.full_name.localeCompare(b.full_name)),
    [clients],
  );
  const [clientId, setClientId] = useState('');
  const [kind, setKind] = useState<SendChoice>(initialKind ?? 'both');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ urls: Partial<Record<Kind, string>>; emailed: boolean; emailError: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<Kind | null>(null);
  const isTest = clientId === TEST_ID;
  const client = clients.find(c => c.id === clientId);
  const recipient = isTest ? PRACTICE.email : client?.email ?? '';

  async function send(email: boolean) {
    if (!clientId) return;
    if (email && !confirm(isTest
      ? `Email ${CHOICE_TEXT[kind]} to you as a test (${recipient})?`
      : `Email ${CHOICE_TEXT[kind]} to ${client?.full_name} (${recipient})?`)) return;
    setBusy(true); setError(null); setResult(null); setCopied(null);
    try {
      const res = await adminFetch('/api/admin/questionnaires/send', { method: 'POST', body: JSON.stringify({ client_id: clientId, kind, email }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setError(json.error ?? 'Could not create the link.'); return; }
      setResult({ urls: json.urls ?? {}, emailed: json.emailed, emailError: json.email_error });
      onSent();
    } catch { setError('Could not reach the server.'); }
    finally { setBusy(false); }
  }

  async function copy(k: Kind) {
    const url = result?.urls[k];
    if (!url) return;
    try { await navigator.clipboard.writeText(url); setCopied(k); setTimeout(() => setCopied(null), 2000); }
    catch { window.prompt('Copy this link', url); }
  }

  return (
    <section className="admin-card" aria-labelledby="qa-send-h">
      <h2 id="qa-send-h" className="admin-h2">Send a questionnaire</h2>
      <p className="admin-qa-sub">Each link is private to one client, works once and stays open for 14 days. Nothing is emailed unless you press Email.</p>
      <div className="admin-qa-send">
        <label className="admin-qa-field">
          <span>Client</span>
          <select className="admin-qa-select pii" value={clientId} onChange={e => { setClientId(e.target.value); setResult(null); }}>
            <option value="">Choose a client</option>
            <option value={TEST_ID}>Test (sends to you)</option>
            {sorted.map(c => <option key={c.id} value={c.id}>{c.full_name}{c.status === 'completed' ? ' (ended)' : ''}</option>)}
          </select>
        </label>
        <div className="admin-qa-field">
          <span id="qa-kind-l">Questionnaire</span>
          <ChoiceSeg value={kind} onChange={k => { setKind(k); setResult(null); }} labelId="qa-kind-l" />
        </div>
        <div className="admin-qa-actions">
          <button type="button" className="admin-btn-secondary" disabled={!clientId || busy} onClick={() => send(false)}>
            <Link2 size={14} aria-hidden /> Make link
          </button>
          <button type="button" className="admin-btn-primary" disabled={!clientId || busy || !recipient} onClick={() => send(true)} title={clientId && !recipient ? 'No email on record' : undefined}>
            <Mail size={14} aria-hidden /> Email it
          </button>
        </div>
      </div>
      {error && <p className="admin-qa-note" role="alert">{error}</p>}
      {result && (
        <div className="admin-qa-result" role="status">
          <p>
            {result.emailed ? <>Emailed to <span className="pii">{recipient}</span>. </> : null}
            {result.emailError ? <span className="admin-qa-warn">{result.emailError} </span> : null}
            {!result.emailed && 'Copy the link and send it however suits.'}
          </p>
          {(['values', 'cnip', 'ocir'] as Kind[]).filter(k => result.urls[k]).map(k => (
            <div key={k} className="admin-qa-linkrow">
              <span className="admin-qa-linklabel">{k === 'values' ? 'Values' : k === 'cnip' ? 'C–NIP–2' : 'OCI-R'}</span>
              <code className="pii">{result.urls[k]}</code>
              <button type="button" className="admin-btn-secondary" onClick={() => copy(k)}>
                {copied === k ? <><Check size={14} aria-hidden /> Copied</> : <><Copy size={14} aria-hidden /> Copy</>}
              </button>
            </div>
          ))}
        </div>
      )}

      <BulkSend clients={clients} onSent={onSent} />
    </section>
  );
}

type BulkOutcome = 'sent' | 'already_sent' | 'skipped_recent' | 'skipped_no_email' | 'skipped_inactive' | 'emails_off' | 'failed' | 'not_attempted';
const OUTCOME_TEXT: Record<BulkOutcome, string> = {
  sent: 'Sent',
  already_sent: 'Skipped: already emailed today',
  skipped_recent: 'Skipped: already sent in the last 12 hours',
  skipped_no_email: 'Skipped: no email on record',
  skipped_inactive: 'Skipped: not an active client',
  emails_off: 'Not sent: emails are switched off on the site',
  failed: 'Not sent: the email failed (links were made; try them one by one)',
  not_attempted: 'Not sent yet: press “Continue sending” below',
};

/** Email the questionnaires to every active client with an email address, after
 *  showing exactly who will get one. One email per client; the server skips
 *  anyone already sent the same questionnaire in the last 12 hours. */
function BulkSend({ clients, onSent }: { clients: ClientRow[]; onSent: () => void }) {
  const eligible = useMemo(
    () => clients.filter(c => c.status === 'active' && c.email?.trim()).sort((a, b) => a.full_name.localeCompare(b.full_name)),
    [clients],
  );
  const noEmail = clients.filter(c => c.status === 'active' && !c.email?.trim());
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<SendChoice>('both');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Array<{ client_id: string; outcome: BulkOutcome }> | null>(null);

  function start() {
    setPicked(new Set(eligible.map(c => c.id)));
    setResults(null); setError(null); setOpen(true);
  }
  function toggle(id: string) {
    setPicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }

  async function sendAll() {
    const ids = eligible.filter(c => picked.has(c.id)).map(c => c.id);
    if (ids.length === 0) return;
    if (!confirm(`Email ${CHOICE_TEXT[kind]} to ${ids.length} client${ids.length === 1 ? '' : 's'}? Each gets their own private links.`)) return;
    setBusy(true); setError(null);
    try {
      const res = await adminFetch('/api/admin/questionnaires/send-bulk', { method: 'POST', body: JSON.stringify({ client_ids: ids, kind }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setError(json.error ?? 'The send did not go through.'); return; }
      setResults(json.results ?? []);
      onSent();
    } catch { setError('Could not reach the server. Some emails may have gone; pressing again is safe, as nobody will be emailed twice today.'); }
    finally { setBusy(false); }
  }

  const nameOf = (id: string) => clients.find(c => c.id === id)?.full_name ?? 'Client';
  const sentCount = results?.filter(r => r.outcome === 'sent').length ?? 0;
  const remaining = results?.filter(r => r.outcome === 'not_attempted').map(r => r.client_id) ?? [];

  /** A long list stops part-way by design; send the rest. Safe to repeat:
   *  anyone already emailed is skipped by the server. */
  async function continueSending() {
    if (remaining.length === 0) return;
    setBusy(true); setError(null);
    try {
      const res = await adminFetch('/api/admin/questionnaires/send-bulk', { method: 'POST', body: JSON.stringify({ client_ids: remaining, kind }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setError(json.error ?? 'The send did not go through.'); return; }
      const next = new Map<string, BulkOutcome>((json.results ?? []).map((r: { client_id: string; outcome: BulkOutcome }) => [r.client_id, r.outcome]));
      setResults(prev => (prev ?? []).map(r => next.has(r.client_id) ? { client_id: r.client_id, outcome: next.get(r.client_id)! } : r));
      onSent();
    } catch { setError('Could not reach the server. Pressing again is safe: nobody will be emailed twice.'); }
    finally { setBusy(false); }
  }

  if (!open) {
    return (
      <div className="admin-qa-bulkcta">
        <button type="button" className="admin-btn-secondary" onClick={start} disabled={eligible.length === 0}>
          <Users size={14} aria-hidden /> Send to all active clients…
        </button>
        <span className="admin-qa-muted">{eligible.length} active client{eligible.length === 1 ? '' : 's'} with an email address</span>
      </div>
    );
  }

  return (
    <div className="admin-qa-bulk" aria-labelledby="qa-bulk-h">
      <div className="admin-qa-bulkhead">
        <h3 id="qa-bulk-h" className="admin-h3">Send to active clients</h3>
        <button type="button" className="admin-link" onClick={() => setOpen(false)}>Close</button>
      </div>

      {results ? (
        <>
          <p className="admin-qa-bulksummary" role="status">
            {sentCount} email{sentCount === 1 ? '' : 's'} sent{results.length > sentCount ? `, ${results.length - sentCount} not sent` : ''}.
          </p>
          {remaining.length > 0 && (
            <div className="admin-qa-actions">
              <button type="button" className="admin-btn-primary" disabled={busy} onClick={() => void continueSending()}>
                <Mail size={14} aria-hidden /> {busy ? 'Sending…' : `Continue sending (${remaining.length} left)`}
              </button>
            </div>
          )}
          {error && <p className="admin-qa-note" role="alert">{error}</p>}
          <ul className="admin-qa-bulklist">
            {results.map(r => (
              <li key={r.client_id} className={`is-${r.outcome}`}>
                <span className="pii">{nameOf(r.client_id)}</span>
                <span>{OUTCOME_TEXT[r.outcome]}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <div className="admin-qa-field">
            <span id="qa-bulk-kind-l">Questionnaire</span>
            <ChoiceSeg value={kind} onChange={setKind} labelId="qa-bulk-kind-l" bulk />
          </div>
          <div className="admin-qa-bulkpick">
            <span>{picked.size} of {eligible.length} selected</span>
            <button type="button" className="admin-link" onClick={() => setPicked(picked.size === eligible.length ? new Set() : new Set(eligible.map(c => c.id)))}>
              {picked.size === eligible.length ? 'Select none' : 'Select all'}
            </button>
          </div>
          <ul className="admin-qa-bulklist">
            {eligible.map(c => (
              <li key={c.id}>
                <label>
                  <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} />
                  <span className="pii">{c.full_name}</span>
                  <span className="admin-qa-muted pii">{c.email}</span>
                </label>
              </li>
            ))}
          </ul>
          {noEmail.length > 0 && (
            <p className="admin-qa-muted">Not included (no email on record): <span className="pii">{noEmail.map(c => c.full_name).join(', ')}</span></p>
          )}
          {error && <p className="admin-qa-note" role="alert">{error}</p>}
          <div className="admin-qa-actions">
            <button type="button" className="admin-btn-primary" disabled={busy || picked.size === 0} onClick={() => void sendAll()}>
              <Mail size={14} aria-hidden /> {busy ? 'Sending… (this can take a minute)' : `Email ${picked.size} client${picked.size === 1 ? '' : 's'}`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Shared: pick a client, then one of their completions ───────────────────

function useClientPicker(responses: ResponseRow[]) {
  const clientIds = useMemo(() => {
    const seen: string[] = [];
    for (const r of responses) if (!seen.includes(r.client_id)) seen.push(r.client_id); // newest first
    return seen;
  }, [responses]);
  const [clientId, setClientId] = useState<string>('');
  const active = clientIds.includes(clientId) ? clientId : clientIds[0] ?? '';
  const history = responses.filter(r => r.client_id === active)
    .sort((a, b) => new Date(a.submitted_at).getTime() - new Date(b.submitted_at).getTime()); // oldest first
  return { clientIds, active, setClientId, history };
}

function ClientSelect({ ids, value, onChange, nameOf }: { ids: string[]; value: string; onChange: (v: string) => void; nameOf: (id: string) => string }) {
  return (
    <label className="admin-qa-field admin-qa-clientpick">
      <span>Client</span>
      <select className="admin-qa-select pii" value={value} onChange={e => onChange(e.target.value)}>
        {ids.map(id => <option key={id} value={id}>{nameOf(id)}</option>)}
      </select>
    </label>
  );
}

function Completions({ history, selected, onSelect }: { history: ResponseRow[]; selected: string; onSelect: (id: string) => void }) {
  if (history.length < 2) return <p className="admin-qa-muted">Completed {formatDate(history[0].submitted_at)}</p>;
  return (
    <div className="admin-qa-field">
      <span>Completed</span>
      <div className="admin-qa-chips" role="radiogroup" aria-label="Completion">
        {history.map((r, i) => (
          <button key={r.id} type="button" role="radio" aria-checked={selected === r.id} className={selected === r.id ? 'is-on' : ''} onClick={() => onSelect(r.id)}>
            {i + 1}. {formatDate(r.submitted_at)}
          </button>
        ))}
      </div>
    </div>
  );
}

// ── C–NIP–2 ────────────────────────────────────────────────────────────────

function scoresOf(r: ResponseRow): CnipScaleScore[] {
  const s = r.scores as { scales?: CnipScaleScore[] } | null;
  return s?.scales ?? scoreCnip(r.answers as CnipAnswers).scales;
}

/** On a client's page (`compact`) the long parts sit under "Full results". */
function FullResults({ compact, sub = 'The sliders, every item answered and the rest', children }: { compact?: boolean; sub?: string; children: React.ReactNode }) {
  return compact
    ? <DtDisclosure title="Full results" sub={sub}>{children}</DtDisclosure>
    : <>{children}</>;
}

function CnipSection({ responses, nameOf, compact }: { responses: ResponseRow[]; nameOf: (id: string) => string; compact?: boolean }) {
  const { clientIds, active, setClientId, history } = useClientPicker(responses);
  const [sel, setSel] = useState('');
  if (clientIds.length === 0) {
    return <section className="admin-card"><p className="admin-empty">No C–NIP–2 completions yet. Send one above; results appear here once the client finishes. Clients never see their scores.</p></section>;
  }
  const current = history.find(r => r.id === sel) ?? history[history.length - 1];
  const idx = history.indexOf(current);
  const prev = idx > 0 ? history[idx - 1] : null;
  const scores = scoresOf(current);
  const prevScores = prev ? scoresOf(prev) : null;
  const answers = current.answers as CnipAnswers;
  const firstName = active === TEST_ID ? 'You' : (nameOf(active).trim().split(/\s+/)[0] || 'This client');
  const summary = summariseCnip(firstName, scores, answers.additional);
  const change = prev && prevScores ? cnipChange(scores, prevScores) : null;

  return (
    <section className="admin-card admin-qa-detail" aria-labelledby="qa-cnip-h">
      <div className="admin-qa-detailhead">
        <h2 id="qa-cnip-h" className="admin-h2">Therapy preferences</h2>
        <ClientSelect ids={clientIds} value={active} onChange={v => { setClientId(v); setSel(''); }} nameOf={nameOf} />
      </div>
      <Completions history={history} selected={current.id} onSelect={setSel} />

      <div className="admin-qa-summary">
        <h3 className="admin-h3">Summary</h3>
        {summary.map((t, k) => <p key={k}>{blurName(t, firstName)}</p>)}
        {change && (
          change.strong.length === 0 && change.noLongerStrong.length === 0
            ? <p className="admin-qa-quiet">No change in strong preferences since {formatDate(prev!.submitted_at)}.</p>
            : <>
                {change.strong.length > 0 && (
                  <ul className="admin-qa-chips" aria-label="Strong preferences">
                    {change.strong.map(c => (
                      <li key={c.key} className="admin-qa-chip">{c.text}{c.isNew && <span className="admin-qa-new">new</span>}</li>
                    ))}
                  </ul>
                )}
                {change.noLongerStrong.length > 0 && (
                  <p className="admin-qa-quiet">Since {formatDate(prev!.submitted_at)}, no longer strong: {change.noLongerStrong.map(t => t.toLowerCase()).join(', ')}.</p>
                )}
              </>
        )}
      </div>

      <FullResults compact={compact}>
      <h3 className="admin-h3 admin-qa-resultshead">Results</h3>
      <div className="admin-qa-legend" aria-hidden>
        <span><i className="admin-qa-zone-swatch" />No strong preference (UK norms)</span>
        <span><i className="admin-qa-dot-swatch is-strong" />Strong preference</span>
        <span><i className="admin-qa-dot-swatch" />This completion</span>
        {history.length > 1 && <span><i className="admin-qa-dot-swatch is-ghost" />Other completions</span>}
      </div>

      <ul className="admin-qa-spectrum">
        {CNIP_SCALES.map((s, i) => {
          const sc = scores[i];
          const pos = (v: number) => ((v - sc.min) / (sc.max - sc.min)) * 100;
          // Zone = scores strictly between the two cut-offs.
          const zoneL = pos(s.strongRightMax + 0.5);
          const zoneR = pos(s.strongLeftMin - 0.5);
          const delta = prevScores ? sc.score - prevScores[i].score : null;
          const label = sc.band === 'strong_left' ? `Strong: ${s.leftPole.toLowerCase()}`
            : sc.band === 'strong_right' ? `Strong: ${s.rightPole.toLowerCase()}` : 'No strong preference';
          return (
            <li key={s.id} className={`admin-qa-scale is-${sc.band}`}>
              <div className="admin-qa-poles">
                <span className={sc.band === 'strong_left' ? 'is-strong' : ''}>{s.leftPole}</span>
                <span className={sc.band === 'strong_right' ? 'is-strong' : ''}>{s.rightPole}</span>
              </div>
              {/* Positive scores (left pole) sit on the LEFT, as on the paper form. */}
              <div className="admin-qa-track" role="img" aria-label={`${s.leftPole} to ${s.rightPole}: score ${sc.score}, ${label}`}>
                <div className="admin-qa-zone" style={{ left: `${100 - zoneR}%`, width: `${zoneR - zoneL}%` }} />
                <div className="admin-qa-zero" style={{ left: `${100 - pos(0)}%` }} />
                {history.filter(h => h.id !== current.id).map(h => {
                  const v = scoresOf(h)[i].score;
                  return <div key={h.id} className="admin-qa-dot is-ghost" style={{ left: `${100 - pos(v)}%` }} />;
                })}
                <div className="admin-qa-dot" style={{ left: `${100 - pos(sc.score)}%` }}><span>{fmtScore(sc.score)}</span></div>
              </div>
              <div className="admin-qa-scalefoot">
                <span>{label}</span>
                {delta !== null && delta !== 0 && (
                  <span className="admin-qa-muted">Moved {Math.abs(delta)} towards {(delta > 0 ? s.leftPole : s.rightPole).toLowerCase().replace(/^focusing on /, '')} since {formatDate(prev!.submitted_at)}</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="admin-qa-block">
        <h3 className="admin-h3">Would like to discuss</h3>
        {answers.additional.length === 0 ? <p className="admin-qa-muted">No additional preferences ticked.</p> : (
          <ul className="admin-qa-additional">
            {CNIP_ADDITIONAL.filter(a => answers.additional.includes(a.id)).map(a => (
              <li key={a.id} className={a.id === 'dislike' ? 'is-flag' : ''}><b>{CNIP_ADDITIONAL_SHORT[a.id]}</b><span>{a.label}</span></li>
            ))}
          </ul>
        )}
      </div>

      <details className="admin-qa-block">
        <summary>Every answer and the sliders<Chevron /></summary>
        <table className="admin-qa-items">
          <tbody>
            {CNIP_SCALES.flatMap(s => s.items.map((it, j) => {
              const v = answers.items[it.id];
              return (
                <tr key={it.id} className={j === 0 ? 'is-first' : ''}>
                  <td className={v > 0 ? 'is-pick' : ''}>{it.left}</td>
                  <td className="admin-qa-num">{fmtScore(v)}</td>
                  <td className={v < 0 ? 'is-pick' : ''}>{it.right}</td>
                </tr>
              );
            }))}
          </tbody>
        </table>
      </details>

      <p className="admin-qa-foot">Scored with the UK cut-offs on the C–NIP–2 form (about 20% of people fall in each strong band). The scores start a conversation rather than set a plan: adopt, adapt, offer an alternative, or refer on. C–NIP–2 © Cooper &amp; Norcross, CC BY-NC-ND 4.0.</p>
      </FullResults>
    </section>
  );
}

// ── OCI-R ──────────────────────────────────────────────────────────────────

const fmtChange = (n: number, digits: number) => n === 0 ? 'no change' : `${n > 0 ? '+' : '−'}${Math.abs(n).toFixed(digits)}`;

function OcirSection({ responses, nameOf, compact }: { responses: ResponseRow[]; nameOf: (id: string) => string; compact?: boolean }) {
  const { clientIds, active, setClientId, history } = useClientPicker(responses);
  const [sel, setSel] = useState('');
  if (clientIds.length === 0) {
    return <section className="admin-card"><p className="admin-empty">No OCI-R completions yet. Send one above; results appear here once the client finishes. Clients never see their scores.</p></section>;
  }
  const current = history.find(r => r.id === sel) ?? history[history.length - 1];
  const idx = history.indexOf(current);
  const prev = idx > 0 ? history[idx - 1] : null;
  const scores = ocirScoresOf(current);
  const prevScores = prev ? ocirScoresOf(prev) : null;
  if (!scores) return <section className="admin-card"><p className="admin-empty">These answers could not be read.</p></section>;
  const change = prevScores ? ocirChange(scores, prevScores) : null;
  const answers = current.answers as OcirAnswers;

  return (
    <section className="admin-card admin-qa-detail" aria-labelledby="qa-ocir-h">
      <div className="admin-qa-detailhead">
        <h2 id="qa-ocir-h" className="admin-h2">OCI-R</h2>
        <ClientSelect ids={clientIds} value={active} onChange={v => { setClientId(v); setSel(''); }} nameOf={nameOf} />
      </div>
      <Completions history={history} selected={current.id} onSelect={setSel} />

      <div className="admin-qa-summary">
        <h3 className="admin-h3">Summary</h3>
        <p>
          Total <b>{scores.total}</b> out of 72 · overall mean <b>{scores.overallMean.toFixed(2)}</b> out of 4.
          {change && <> Since {formatDate(prev!.submitted_at)}: {fmtChange(change.total, 0)}.</>}
        </p>
        {scores.flagged
          ? <p><span className="admin-qa-new">Flagged</span> Suggests OCD (total of 18 or more, or a subscale mean of 2.5 or more). This is not a diagnosis: it is a prompt for a conversation.</p>
          : <p className="admin-qa-quiet">Below the cut-offs (total under 18 and every subscale mean under 2.5).</p>}
      </div>

      <FullResults compact={compact} sub="Subscales, every answer and how it’s scored">
        <h3 className="admin-h3 admin-qa-resultshead">Subscales</h3>
        <ul className="admin-qa-areas">
          {OCIR_SUBSCALES.map((sc, i) => {
            const s = scores.subscales[i];
            const d = change ? change.subscales[i].mean : null;
            return (
              <li key={sc.id}>
                <div className="admin-qa-areahead">
                  <b>{sc.name}</b>
                  {s.mean >= 2.5 && <span className="admin-qa-gap">At or above 2.5</span>}
                </div>
                <div className="admin-qa-bars" role="img" aria-label={`${sc.name}: mean ${s.mean.toFixed(2)} out of 4`}>
                  <div className="admin-qa-bar is-mean"><div className="admin-qa-bartrack"><i style={{ width: `${(s.mean / 4) * 100}%` }} /></div><span>{s.mean.toFixed(2)}</span></div>
                </div>
                {d !== null && <p className="admin-qa-muted">Since {formatDate(prev!.submitted_at)}: {fmtChange(d, 2)}</p>}
              </li>
            );
          })}
        </ul>

        <details className="admin-qa-block">
          <summary>Every answer<Chevron /></summary>
          <table className="admin-qa-items">
            <tbody>
              {OCIR_ITEMS.map((text, i) => (
                <tr key={i}>
                  <td>{i + 1}. {text}</td>
                  <td className="admin-qa-num">{answers.items[i]} · {OCIR_RESPONSES[answers.items[i]]?.label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>

        <p className="admin-qa-foot">Subscales are means out of 4 (three items each); the overall mean is the total divided by 18. Suggests OCD at a total of 18 or more, or any subscale mean of 2.5 or more: a screen, never a diagnosis. {OCIR_COPYRIGHT}.</p>
      </FullResults>
    </section>
  );
}

function Chevron() {
  return (
    <svg className="admin-qa-chev" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path d="M5 8l5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Blur only the client's name in a sentence, not the whole sentence. */
function blurName(text: string, name: string) {
  if (name === 'You' || !name || !text.includes(name)) return text;
  return text.split(name).map((part, i, arr) => (
    <Fragment key={i}>{part}{i < arr.length - 1 && <span className="pii">{name}</span>}</Fragment>
  ));
}

function fmtScore(n: number) { return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0'; }

// ── Values ─────────────────────────────────────────────────────────────────

function ValuesSection({ responses, nameOf, compact }: { responses: ResponseRow[]; nameOf: (id: string) => string; compact?: boolean }) {
  const { clientIds, active, setClientId, history } = useClientPicker(responses);
  const [sel, setSel] = useState('');
  if (clientIds.length === 0) {
    return <section className="admin-card"><p className="admin-empty">No values worksheets completed yet. Send one above; the client sees their top six at the end, and you see everything here.</p></section>;
  }
  const current = history.find(r => r.id === sel) ?? history[history.length - 1];
  const a = current.answers as ValuesAnswers;
  const gaps = areaGaps(a.areas);
  const veryCount = Object.values(a.ratings).filter(r => r === 'very').length;
  const hasStep = Object.values(a.step ?? {}).some(Boolean);

  return (
    <>
      <section className="admin-card admin-qa-detail" aria-labelledby="qa-values-h">
        <div className="admin-qa-detailhead">
          <h2 id="qa-values-h" className="admin-h2">Values</h2>
          <ClientSelect ids={clientIds} value={active} onChange={v => { setClientId(v); setSel(''); }} nameOf={nameOf} />
        </div>
        <Completions history={history} selected={current.id} onSelect={setSel} />

        <div className="admin-qa-block">
          <h3 className="admin-h3">Top six</h3>
          <ol className="admin-qa-top">
            {a.top.map((id, i) => {
              const neg = a.neglected.includes(id);
              return (
                <li key={id} className={neg ? 'is-neglected' : ''}>
                  <span className="admin-qa-rank">{i + 1}</span>
                  <div>
                    <b className="pii">{valueName(id, a.ownValues)}</b>
                    {valueDesc(id) && <span>{valueDesc(id)}</span>}
                    {neg && <em>Feels neglected right now</em>}
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="admin-qa-muted">{veryCount} values marked very important{a.neglected.length === 0 ? ' · none marked as neglected' : ''}.</p>
        </div>

        <FullResults compact={compact}>
        {gaps.length > 0 && (
          <div className="admin-qa-block">
            <h3 className="admin-h3">Values in my life</h3>
            <div className="admin-qa-legend" aria-hidden>
              <span><i className="admin-qa-bar-swatch" />How important</span>
              <span><i className="admin-qa-bar-swatch is-gold" />Living by it now</span>
            </div>
            <ul className="admin-qa-areas">
              {LIFE_AREAS.map(area => {
                const x = a.areas[area.id];
                if (!x || (x.importance === null && x.living === null)) return null;
                const gap = x.importance !== null && x.living !== null ? x.importance - x.living : null;
                return (
                  <li key={area.id}>
                    <div className="admin-qa-areahead">
                      <b>{area.name}</b>
                      {gap !== null && gap >= 3 && <span className="admin-qa-gap">Gap of {gap}</span>}
                    </div>
                    <div className="admin-qa-bars" role="img" aria-label={`${area.name}: importance ${x.importance ?? 'not answered'}, living by it ${x.living ?? 'not answered'}`}>
                      <div className="admin-qa-bar"><div className="admin-qa-bartrack"><i style={{ width: `${(x.importance ?? 0) * 10}%` }} /></div><span>{x.importance ?? '–'}</span></div>
                      <div className="admin-qa-bar is-gold"><div className="admin-qa-bartrack"><i style={{ width: `${(x.living ?? 0) * 10}%` }} /></div><span>{x.living ?? '–'}</span></div>
                    </div>
                    {x.note && <p className="admin-qa-quote pii">“{x.note}”</p>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {hasStep && (
          <div className="admin-qa-block admin-qa-step">
            <h3 className="admin-h3">One small step this week</h3>
            <dl>
              {([['Will do', a.step.action], ['Towards', a.step.value], ['Might show up', a.step.obstacles], ['Worth it because', a.step.worth]] as const)
                .filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="pii">{v}</dd></div>)}
            </dl>
          </div>
        )}

        <details className="admin-qa-block">
          <summary>All ratings<Chevron /></summary>
          <div className="admin-qa-ratings">
            {(['very', 'quite', 'not'] as const).map(r => (
              <div key={r}>
                <b>{r === 'very' ? 'Very important' : r === 'quite' ? 'Quite important' : 'Not so important'}</b>
                <p className="pii">{Object.entries(a.ratings).filter(([, v]) => v === r).map(([id]) => valueName(id, a.ownValues)).join(', ') || '–'}</p>
              </div>
            ))}
          </div>
        </details>
        </FullResults>
      </section>

      <Caseload responses={responses} />
    </>
  );
}

/** Across clients (latest worksheet each): which values come up most. */
function Caseload({ responses }: { responses: ResponseRow[] }) {
  const latest = new Map<string, ValuesAnswers>();
  for (const r of responses) {
    if (r.client_id === TEST_ID) continue; // the practitioner's own tries
    if (!latest.has(r.client_id)) latest.set(r.client_id, r.answers as ValuesAnswers); // newest first
  }
  if (latest.size < 2) return null;
  const tally = (pick: (a: ValuesAnswers) => string[]) => {
    const m = new Map<string, number>();
    for (const a of latest.values()) for (const id of pick(a)) if (VALUES.some(v => v.id === id)) m.set(id, (m.get(id) ?? 0) + 1);
    return [...m.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8);
  };
  const top = tally(a => a.top);
  const neg = tally(a => a.neglected);
  const max = Math.max(1, ...top.map(t => t[1]));
  const name = (id: string) => VALUES.find(v => v.id === id)?.name ?? id;
  return (
    <section className="admin-card" aria-labelledby="qa-caseload-h">
      <h2 id="qa-caseload-h" className="admin-h2">Across your clients</h2>
      <p className="admin-qa-sub">From the latest worksheet of {latest.size} clients. Own values aren’t counted.</p>
      <div className="admin-qa-caseload">
        <div>
          <h3 className="admin-h3">Most often in a top six</h3>
          <ul className="admin-qa-tally">
            {top.map(([id, n]) => <li key={id}><span>{name(id)}</span><i style={{ width: `${(n / max) * 100}%` }} /><b>{n}</b></li>)}
          </ul>
        </div>
        {neg.length > 0 && (
          <div>
            <h3 className="admin-h3">Most often feeling neglected</h3>
            <ul className="admin-qa-tally is-attention">
              {neg.map(([id, n]) => <li key={id}><span>{name(id)}</span><i style={{ width: `${(n / max) * 100}%` }} /><b>{n}</b></li>)}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
