// Swipe (touch or mouse drag) on the stage, plus keyboard.

export function attachSwipe(el, { onDrag, onEnd, onTap }) {
  let id = null, x0 = 0, y0 = 0, t0 = 0, dragging = false, moved = 0;
  const span = () => Math.max(200, el.clientWidth * 0.55);

  el.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    id = e.pointerId; x0 = e.clientX; y0 = e.clientY; t0 = performance.now(); dragging = false; moved = 0;
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - x0, dy = e.clientY - y0;
    moved = Math.max(moved, Math.abs(dx), Math.abs(dy));
    if (!dragging && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      dragging = true;
      try { el.setPointerCapture(id); } catch (_) { /* ignore */ }
    }
    if (dragging) onDrag(-dx / span());
  });
  const finish = (e, cancelled) => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - x0;
    const dt = Math.max(1, performance.now() - t0);
    const wasDrag = dragging;
    id = null; dragging = false;
    if (wasDrag) {
      const fast = Math.abs(dx) / dt > 0.45 && Math.abs(dx) > 24;
      const dir = cancelled ? 0 : (Math.abs(dx) > 48 || fast) ? (dx < 0 ? 1 : -1) : 0;
      onEnd(dir);
    } else if (!cancelled && moved < 10 && dt < 600) {
      onTap(e.clientX, e.clientY);
    }
  };
  el.addEventListener('pointerup', (e) => finish(e, false));
  el.addEventListener('pointercancel', (e) => finish(e, true));
}

export function attachKeys(handlers) {
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = e.target && e.target.tagName;
    switch (e.key) {
      case 'ArrowRight': handlers.next(); break;
      case 'ArrowLeft': handlers.prev(); break;
      // Up and Down are never captured, so they scroll a long caption normally.
      // Home and End keep their scrolling job while the caption itself has focus.
      case 'Home': if (e.target && e.target.id === 'cardBody') return; handlers.first(); break;
      case 'End': if (e.target && e.target.id === 'cardBody') return; handlers.last(); break;
      case 'Enter':
        if (tag === 'BODY' || tag === 'CANVAS') handlers.toggle(); else return;
        break;
      case 'Escape': handlers.escape(); return;
      default: return;
    }
    e.preventDefault();
  });
}
