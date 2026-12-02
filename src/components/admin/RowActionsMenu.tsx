'use client';

// "Actions": one button per row that opens everything that row can do. On a
// desktop it is a small menu next to the button (it flips up near the bottom of
// the window and never leaves the screen); on a phone (768px and narrower) it
// is a half-height bottom sheet with large rows. An item either runs straight
// away (`onSelect`) or opens a step inside the menu (`view`), which is where
// anything that needs a choice or a confirmation lives, such as "Email receipt"
// naming the address before it sends. Nothing here sends anything by itself.
//
// Keyboard: Enter, Space or Down opens; arrows, Home and End move; Escape closes;
// Tab closes (in a step it stays inside). Focus goes in on open and back to the
// Actions button on close. Clicking outside closes.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useIsPhone } from './useIsPhone';

export interface RowActionApi {
  /** Close the menu and give focus back to the Actions button. */
  close: () => void;
  /** Back to the list of actions. */
  back: () => void;
}

export interface RowAction {
  id: string;
  label: string;
  /** Draw a divider above this item (outcomes and edits sit below one). */
  separated?: boolean;
  disabled?: boolean;
  /** Runs when chosen, and the menu closes. */
  onSelect?: () => void;
  /** Or: a step inside the menu (a choice, a confirm). */
  view?: (api: RowActionApi) => ReactNode;
}

interface Props {
  actions: RowAction[];
  /** Spoken name of the button. Keep client names out of it, so privacy mode holds: "Actions for this session". */
  ariaLabel?: string;
  /** Sheet heading on a phone. */
  sheetTitle?: string;
  /** The button's visible words (default "Actions"); name the actions when there are only a couple. */
  triggerLabel?: string;
  /** Under the sheet heading on a phone (the client and day; wrap names in .pii). */
  sheetSub?: ReactNode;
  /** Lets the row find its button again: data-row-actions. */
  rowId?: string;
  disabled?: boolean;
}

function StepBody({ view, api }: { view: (api: RowActionApi) => ReactNode; api: RowActionApi }) {
  return <>{view(api)}</>;
}

const ITEM = '[data-ra-item]:not(:disabled)';

export function RowActionsMenu({ actions, ariaLabel = 'Actions for this row', sheetTitle = 'Actions', triggerLabel = 'Actions', sheetSub, rowId, disabled }: Props) {
  const phone = useIsPhone();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const backBtn = useRef<HTMLButtonElement>(null);
  const lastItem = useRef<string | null>(null);

  const close = useCallback((returnFocus = true) => {
    setOpen(false); setViewId(null); setPos(null);
    if (returnFocus) trigger.current?.focus();
  }, []);
  const back = useCallback(() => {
    setViewId(null);
    window.setTimeout(() => {
      const id = lastItem.current;
      const el = (id ? pop.current?.querySelector<HTMLElement>(`[data-ra-item="${id}"]`) : null) ?? pop.current?.querySelector<HTMLElement>(ITEM);
      el?.focus();
    }, 0);
  }, []);

  // Place the desktop menu: under the button, right edges together; above it if
  // there is more room there; always inside the window.
  const place = useCallback(() => {
    const t = trigger.current, p = pop.current;
    if (!t || !p) return;
    const r = t.getBoundingClientRect();
    const m = 8, gap = 4;
    const w = p.offsetWidth, h = p.offsetHeight;
    const left = Math.max(m, Math.min(r.right - w, window.innerWidth - w - m));
    const room = { below: window.innerHeight - r.bottom - m - gap, above: r.top - m - gap };
    let top = h <= room.below || room.below >= room.above ? r.bottom + gap : r.top - gap - h;
    top = Math.max(m, Math.min(top, window.innerHeight - h - m));
    setPos(cur => (cur && cur.top === top && cur.left === left ? cur : { top, left }));
  }, []);

  useLayoutEffect(() => {
    if (open && !phone) place();
  }, [open, phone, viewId, place, actions.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    const onDown = (e: PointerEvent) => {
      if (phone) return;
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !trigger.current?.contains(t)) close(false);
    };
    const onMove = () => { if (!phone) place(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, phone, close, place]);

  // Focus: the first item on open; "Back" when a step opens.
  useEffect(() => {
    if (!open) return;
    if (viewId) backBtn.current?.focus();
    else if (!lastItem.current) pop.current?.querySelector<HTMLElement>(ITEM)?.focus();
  }, [open, viewId]);

  function openMenu() { lastItem.current = null; setViewId(null); setOpen(true); }

  function choose(a: RowAction) {
    lastItem.current = a.id;
    if (a.view) { setViewId(a.id); return; }
    close();
    a.onSelect?.();
  }

  function onListKey(e: ReactKeyboardEvent<HTMLElement>) {
    if (e.key === 'Tab') {
      if (!viewId) {
        // Leave the menu, as a menu should: focus goes to the control after (or before) Actions.
        e.preventDefault();
        const all = Array.from(document.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'))
          .filter(el => !pop.current?.contains(el) && el.offsetParent !== null);
        const t = trigger.current;
        close(false);
        const after = t ? all.filter(el => t.compareDocumentPosition(el) & (e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING)) : [];
        const next = e.shiftKey ? after[after.length - 1] : after[0];
        (next ?? t)?.focus();
        return;
      }
      const els = Array.from(pop.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href]') ?? []);
      if (els.length === 0) return;
      const first = els[0], last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      return;
    }
    if (viewId) return;
    const items = Array.from(pop.current?.querySelectorAll<HTMLElement>(ITEM) ?? []);
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = (at + 1) % items.length;
    else if (e.key === 'ArrowUp') next = (at <= 0 ? items.length : at) - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next >= 0) { e.preventDefault(); items[next].focus(); }
  }

  const current = viewId ? actions.find(a => a.id === viewId) : undefined;
  const api: RowActionApi = { close: () => close(), back };
  const titleId = `${uid}-title`;

  const items = actions.map(a => (
    <div key={a.id} role="none">
      {a.separated && <div className="ra-sep" role="separator" />}
      <button type="button" role="menuitem" tabIndex={-1} className="ra-item" data-ra-item={a.id}
        disabled={a.disabled} onClick={() => choose(a)}>
        <span>{a.label}</span>
        {a.view && <ChevronRight size={16} aria-hidden />}
      </button>
    </div>
  ));

  const step = current?.view && (
    <>
      <div className="ra-stephead">
        <button type="button" className="ra-back" ref={backBtn} onClick={back}><ChevronLeft size={16} aria-hidden /> Back</button>
        <b id={titleId}>{current.label}</b>
      </div>
      {sheetSub && <p className="ra-sheet-sub ra-step-sub">{sheetSub}</p>}
      <div className="ra-step"><StepBody view={current.view} api={api} /></div>
    </>
  );

  return (
    <>
      <button ref={trigger} type="button" className="admin-btn-secondary ra-trigger" aria-haspopup={phone ? 'dialog' : 'menu'}
        aria-expanded={open} aria-label={ariaLabel} disabled={disabled} data-row-actions={rowId}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={e => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); openMenu(); } }}>
        {triggerLabel} <ChevronDown size={14} aria-hidden />
      </button>

      {open && !phone && (
        <div ref={pop} className="ra-pop" style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, opacity: 0 }}
          role={current ? 'dialog' : 'menu'} aria-labelledby={current ? titleId : undefined} aria-label={current ? undefined : ariaLabel}
          onKeyDown={onListKey}>
          {current ? step : items}
        </div>
      )}

      {open && phone && (
        <>
          <button type="button" className="ph-scrim" aria-label="Close the actions" tabIndex={-1} onClick={() => close()} />
          <div ref={pop} className="ph-sheet ra-sheet" role="dialog" aria-modal="true" aria-labelledby={`${uid}-sheet`} onKeyDown={onListKey}>
            <div className="ph-grab" aria-hidden />
            <div className="ph-sheet-head">
              <div>
                <h2 id={`${uid}-sheet`}>{sheetTitle}</h2>
                {sheetSub && <p className="ra-sheet-sub">{sheetSub}</p>}
              </div>
              <button type="button" className="ph-quiet" onClick={() => close()}>Close</button>
            </div>
            {current ? step : <div role="menu" aria-label={ariaLabel}>{items}</div>}
          </div>
        </>
      )}
    </>
  );
}
