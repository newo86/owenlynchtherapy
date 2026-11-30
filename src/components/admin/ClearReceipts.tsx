'use client';

// "Clear all older than 30 days" for paid sessions that never got a receipt:
// a quiet button, then an inline confirm that states the exact number
// ("Clear 12 receipts from before 31 Oct? They stay paid; nothing is
// emailed."). Nothing is emailed; the sessions stay paid. Used by the Needs
// receipt list and the Needs a decision notice. `ReceiptNote` is the line that
// follows, with Undo.

import { useState } from 'react';
import { clearOlderConfirm } from '@/lib/receiptNotNeeded';
import { clearReceiptsInChunks } from './receiptActions';

export interface ReceiptNoteState { text: string; ok: boolean; undoIds?: string[] }

export function ClearOlderReceipts({ ids, label, onDone }: {
  ids: string[];
  label: string;
  onDone: (note: ReceiptNoteState) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (ids.length === 0) return null;

  async function run() {
    setBusy(true);
    const r = await clearReceiptsInChunks(ids);
    setBusy(false); setConfirming(false);
    if (!r.ok) {
      onDone({ ok: false, text: r.error ?? 'That did not work. Nothing was changed.' });
      return;
    }
    onDone({
      ok: true, undoIds: ids,
      text: `Cleared ${r.changed} ${r.changed === 1 ? 'receipt' : 'receipts'}. They stay paid; nothing was emailed.`,
    });
  }

  if (!confirming) {
    return <button type="button" className="dt-btn rcpt-quiet" onClick={() => setConfirming(true)}>{label}</button>;
  }
  return (
    <div className="rcpt-confirm" role="group" aria-label="Confirm clearing receipts">
      <p>{clearOlderConfirm(ids.length, new Date())}</p>
      <div className="rcpt-confirm-btns">
        <button type="button" className="dt-btn" disabled={busy} onClick={() => void run()}>
          {busy ? 'Clearing…' : `Clear ${ids.length}`}
        </button>
        <button type="button" className="dt-btn" disabled={busy} onClick={() => setConfirming(false)}>Keep them</button>
      </div>
    </div>
  );
}

export function ReceiptNote({ note, onUndo, onDismiss }: {
  note: ReceiptNoteState;
  onUndo: (ids: string[]) => void;
  onDismiss: () => void;
}) {
  return (
    <div className={`dt-msg rcpt-note${note.ok ? '' : ' is-error'}`} role={note.ok ? 'status' : 'alert'}>
      <span className="pii">{note.text}</span>
      {note.undoIds && <button type="button" className="dt-link" onClick={() => onUndo(note.undoIds!)}>Undo</button>}
      <button type="button" className="dt-link" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
