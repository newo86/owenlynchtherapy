'use client';

// "Needs a decision": what Owen has to settle, in one card shared by the desktop
// Today (right column) and the phone "Review" page. Short groups, each a heading
// with a count ("Not paid yet · 3") over one-line rows ("Aoife E. · Tue 24 Nov ·
// €50 ›"). A row is one big button: for a payment it opens that session (panel on
// desktop, session page on phone, where Mark as paid and "Ask me tomorrow" live);
// for a Google difference it opens the explanation and its two choices. Desktop
// shows three rows per group until "Show all". Nothing here emails anyone.

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { CalendarDriftCard } from './CalendarDriftCard';
import { PaymentPromptsPanel } from './PaymentPromptsPanel';
import type { PaymentPromptItem } from './PaymentPromptsCard';
import { displayFee } from './api';
import { formatShortDay } from '@/lib/dateUtils';
import { ClearOlderReceipts, ReceiptNote, type ReceiptNoteState } from './ClearReceipts';
import { setReceiptNotNeeded } from './receiptActions';
import { attentionNotices, type AttentionKey } from './needsAttention';
import type { DriftItem } from '@/lib/calendarDrift';
import type { AdminSection, CalendarEvent, ClientRow, FormsTab, SessionFilter, TokenRow } from './types';

export type Navigate = (section: AdminSection, opts?: { sessionsFilter?: SessionFilter; formsTab?: FormsTab }) => void;

const GO: Record<AttentionKey, { section: AdminSection; sessionsFilter?: SessionFilter; formsTab?: FormsTab }> = {
  unpaid: { section: 'revenue' },
  receipts: { section: 'sessions', sessionsFilter: 'needs_receipt' },
  forms: { section: 'forms', formsTab: 'pending' },
  unlinked: { section: 'sessions', sessionsFilter: 'all' },
};

const ROWS = 3;

function Row({ onClick, label, children, after }: { onClick: () => void; label: string; children: ReactNode; after?: ReactNode }) {
  return (
    <li className="nd-li">
      <button type="button" className="nd-row" aria-label={label} onClick={onClick}>
        <span className="nd-main">{children}</span>
        <span className="nd-chev" aria-hidden>›</span>
      </button>
      {after}
    </li>
  );
}

/** A short heading with a count, and its rows (three, then "Show all" on desktop). */
function Group({ title, count, phone, children }: { title: string; count: number; phone: boolean; children: ReactNode[] }) {
  const [all, setAll] = useState(false);
  if (count === 0) return null;
  const shown = phone || all ? children : children.slice(0, ROWS);
  return (
    <section className="nd-group" aria-label={title}>
      <h3 className="nd-sub">{title} · {count}</h3>
      <ul className="nd-list">{shown}</ul>
      {!phone && count > ROWS && (
        <button type="button" className="dt-link" aria-expanded={all} onClick={() => setAll(a => !a)}>
          {all ? 'Show fewer' : `Show all (${count})`}
        </button>
      )}
    </section>
  );
}

interface Props {
  clients: ClientRow[];
  tokens: TokenRow[];
  events: CalendarEvent[];
  drift: DriftItem[];
  /** Reload the dashboard (and the free times) after a change. */
  onChanged: () => void;
  /** Open that session on its payment (panel on desktop, session page on phone). */
  onOpenSession: (sessionId: string) => void;
  onNavigate: Navigate;
  /** Phone: shown on its own page, so no heading of its own and every row shows. */
  phone?: boolean;
}

export function NeedsDecision({ clients, tokens, events, drift, onChanged, onOpenSession, onNavigate, phone = false }: Props) {
  const [payCount, setPayCount] = useState(0);
  const [driftAll, setDriftAll] = useState(false);
  const [note, setNote] = useState<ReceiptNoteState | null>(null);
  const onCount = useCallback((n: number) => setPayCount(n), []);

  const notices = useMemo(() => attentionNotices(clients, tokens, events, new Date()), [clients, tokens, events]);
  const decisions = payCount + drift.length + notices.length;

  async function undoClear(ids: string[]) {
    const r = await setReceiptNotNeeded(ids, true);
    setNote(r.ok ? { ok: true, text: 'Put back. They need a receipt again.' } : { ok: false, text: r.error ?? 'That did not work.' });
    onChanged();
  }

  const payRows = (prompts: PaymentPromptItem[]) => {
    const unpaid = prompts.filter(p => !p.receipt_failed);
    const failed = prompts.filter(p => p.receipt_failed);
    const row = (p: PaymentPromptItem, extra?: string) => (
      <Row key={p.session_id} label={`Open session: ${p.label}, ${formatShortDay(p.session_date)}, ${displayFee(p.fee)}`}
        onClick={() => onOpenSession(p.session_id)}>
        <b className="pii">{p.label}</b><span aria-hidden> · </span>{formatShortDay(p.session_date)}
        <span aria-hidden> · </span>{displayFee(p.fee)}{extra ? <><span aria-hidden> · </span>{extra}</> : null}
      </Row>
    );
    return (
      <>
        <Group title="Not paid yet" count={unpaid.length} phone={phone}>{unpaid.map(p => row(p, p.snoozed ? 'asking tomorrow' : undefined))}</Group>
        <Group title="Receipt not sent" count={failed.length} phone={phone}>{failed.map(p => row(p))}</Group>
      </>
    );
  };

  return (
    <div className="dt-group" data-needs-decision>
      {!phone && <h2 className="dt-h">Needs a decision <small>{decisions}</small></h2>}
      <div className="dt-card dt-pad dt-nd">
        <PaymentPromptsPanel bare onChanged={onChanged} onCount={onCount} refreshOn={clients} render={payRows} />
        {drift.length > 0 && (
          <section className="nd-group" aria-label="Calendar differences">
            <h3 className="nd-sub">Calendar differences · {drift.length}</h3>
            <CalendarDriftCard bare oneLine items={drift} onResolved={onChanged} limit={phone || driftAll ? drift.length : ROWS} />
            {!phone && drift.length > ROWS && (
              <button type="button" className="dt-link" aria-expanded={driftAll} onClick={() => setDriftAll(a => !a)}>
                {driftAll ? 'Show fewer' : `Show all (${drift.length})`}
              </button>
            )}
          </section>
        )}
        <Group title="To check" count={notices.length} phone={phone}>
          {notices.map(n => (
            <Row key={n.key} label={`${n.short}. ${n.action}`} onClick={() => onNavigate(GO[n.key].section, GO[n.key])}
              after={n.key === 'receipts' && n.olderIds && n.olderIds.length > 0 ? (
                <ClearOlderReceipts ids={n.olderIds} label="No receipt needed for the older ones"
                  onDone={r => { setNote(r); onChanged(); }} />
              ) : undefined}>{n.short}</Row>
          ))}
        </Group>
        {note && <ReceiptNote note={note} onUndo={ids => void undoClear(ids)} onDismiss={() => setNote(null)} />}
        {decisions === 0 && !note && <p className="dt-hint">Nothing needs a decision right now.</p>}
      </div>
    </div>
  );
}
