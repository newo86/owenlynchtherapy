// The event card: a bottom sheet on phones, a side card on wide screens.
import { spoken } from './scale.js';

export function createCard({ onPrev, onNext, onToggle }) {
  const $ = (id) => document.getElementById(id);
  const root = $('card'), handle = $('cardHandle'), body = $('cardBody');
  const date = $('cDate'), title = $('cTitle'), caption = $('cCaption'), count = $('cCount');
  const prev = $('prevBtn'), next = $('nextBtn'), hint = $('hint'), live = $('live');
  let open = false;
  let swiped = false;

  // A long caption on a short screen scrolls inside the card, so keyboard users
  // need to be able to focus it. Only focusable while it actually overflows.
  function checkScroll() {
    const scrolls = !body.hidden && body.scrollHeight > body.clientHeight + 1;
    if (scrolls) {
      body.tabIndex = 0;
      body.setAttribute('role', 'region');
      body.setAttribute('aria-label', 'Event details, scrollable');
    } else {
      body.removeAttribute('tabindex');
      body.removeAttribute('role');
      body.removeAttribute('aria-label');
    }
  }
  if (window.ResizeObserver) new ResizeObserver(checkScroll).observe(body);

  function setOpen(o) {
    open = !!o;
    handle.setAttribute('aria-expanded', String(open));
    body.hidden = !open;
    checkScroll();
    if (onToggle) onToggle(open);
  }

  handle.addEventListener('click', () => { if (swiped) { swiped = false; return; } setOpen(!open); });
  prev.addEventListener('click', () => onPrev());
  next.addEventListener('click', () => onNext());

  // Swipe down on the card to close it, up to open it.
  let y0 = null, x0 = 0;
  root.addEventListener('pointerdown', (e) => { if (e.target.closest('.btn')) return; y0 = e.clientY; x0 = e.clientX; });
  root.addEventListener('pointerup', (e) => {
    if (y0 == null) return;
    const dy = e.clientY - y0, dx = e.clientX - x0;
    y0 = null;
    if (Math.abs(dy) > 40 && Math.abs(dy) > Math.abs(dx) * 1.5) {
      swiped = true;
      setTimeout(() => { swiped = false; }, 350);
      setOpen(dy < 0);
    }
  });
  root.addEventListener('pointercancel', () => { y0 = null; });

  return {
    show(ev, i, n, announce) {
      date.textContent = ev.dateLabel;
      title.textContent = ev.title;
      caption.textContent = ev.caption;
      count.textContent = (i + 1) + ' of ' + n;
      prev.setAttribute('aria-disabled', String(i === 0));
      next.textContent = i === n - 1 ? 'Back to the start' : 'Next';
      next.setAttribute('aria-label', i === n - 1 ? 'Back to the start' : 'Next event');
      prev.setAttribute('aria-label', 'Previous event');
      body.scrollTop = 0;
      checkScroll();
      if (announce) live.textContent = spoken(ev);
    },
    setOpen,
    isOpen: () => open,
    hide() { root.hidden = true; },
    reveal() { root.hidden = false; requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('is-arriving'))); },
    hideHint() { hint.classList.add('is-gone'); },
    setHint(text) { hint.textContent = text; },
  };
}
