// Start-up: load the data, build the HTML list first, then decide 3D or 2D.
import { tOf, evenPos } from './scale.js';
import { buildList } from './fallback.js';
import { createCard } from './card.js';
import { attachSwipe, attachKeys } from './input.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const reduceMq = window.matchMedia('(prefers-reduced-motion: reduce)');
const wideMq = window.matchMedia('(min-width: 700px) and (min-aspect-ratio: 1/1)');
const coarseMq = window.matchMedia('(pointer: coarse)');

let events = [];
let idx = 0;
let scene = null;
let card = null;
let moved = false;
let canDo3d = false;

function store(key, value) { try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch (_) { /* private mode */ } }
function recall(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }

function webglWorks() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch (_) { return false; }
}

function setMode(mode) {
  root.dataset.mode = mode;
  const btn = $('viewBtn');
  btn.hidden = !canDo3d;
  btn.textContent = mode === '3d' ? 'Simple view' : '3D view';
  if (mode === 'simple') { if (scene) scene.pause(); window.scrollTo(0, 0); }
  if (mode === '3d' && scene) { scene.resume(); scene.setOpen(card.isOpen()); }
}

function buildRail() {
  const rail = $('rail');
  rail.textContent = '';
  events.forEach((ev, i) => {
    const b = document.createElement('button');
    b.className = 'dot';
    b.type = 'button';
    b.tabIndex = -1;
    b.style.left = (ev.t * 100).toFixed(2) + '%';
    b.addEventListener('click', () => go(i));
    rail.appendChild(b);
  });
}
function updateRail() {
  [...$('rail').children].forEach((d, i) => { if (i === idx) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current'); });
}

function buildStrip() {
  const strip = $('strip');
  for (const ev of events) {
    const s = document.createElement('span');
    s.style.left = (evenPos(ev.yearsAgo) * 100).toFixed(2) + '%';
    strip.appendChild(s);
  }
}

function go(i, opts = {}) {
  i = Math.max(0, Math.min(events.length - 1, i));
  const changed = i !== idx;
  idx = i;
  card.show(events[i], i, events.length, changed || opts.announce);
  updateRail();
  if (scene) scene.goTo(i, { instant: !!opts.instant });
  if (changed && !moved) { moved = true; card.hideHint(); }
}
const next = () => go(idx >= events.length - 1 ? 0 : idx + 1);
const prev = () => { if (idx > 0) go(idx - 1); };

function applyOpenDefault() { if (card) card.setOpen(wideMq.matches); }

async function start3d() {
  const mod = await import('./scene.js');
  scene = mod.createScene({
    canvas: $('gl'),
    events,
    reduced: reduceMq.matches,
    onLost: () => { canDo3d = false; setMode('simple'); },
  });
  attachSwipe($('stage'), {
    onDrag: (f) => scene.setDrag(f),
    onEnd: (dir) => {
      scene.setDrag(0);
      if (dir > 0) next(); else if (dir < 0) prev();
    },
    onTap: (x, y) => {
      if (card.isOpen()) { card.setOpen(false); return; }
      const hit = scene.pick(x, y);
      if (hit >= 0 && hit !== idx) go(hit);
    },
  });
  card.setHint(coarseMq.matches ? 'Swipe to travel through time' : 'Drag or use the arrow keys to travel through time');
  setMode('3d');
  card.reveal();
  go(0, { instant: true });
  applyOpenDefault();
}

async function init() {
  let data;
  try {
    const res = await fetch('data/timeline.json');
    if (!res.ok) throw new Error(res.status);
    data = await res.json();
  } catch (_) {
    root.dataset.mode = 'simple';
    $('main').innerHTML = '';
    const p = document.createElement('p');
    p.className = 'load-error';
    p.textContent = 'The timeline could not be loaded. Please reload the page and try again.';
    $('main').appendChild(p);
    return;
  }
  events = data.events.map((e) => ({ ...e, endT: e.endYearsAgo ? tOf(e.endYearsAgo) : null, t: tOf(e.yearsAgo) }));
  buildList($('timeline'), events);
  buildRail();
  buildStrip();

  card = createCard({
    onPrev: prev,
    onNext: next,
    onToggle: (o) => { if (scene) scene.setOpen(o); },
  });

  // About sheet
  const about = $('about');
  $('aboutBtn').addEventListener('click', () => about.showModal());
  $('aboutClose').addEventListener('click', () => about.close());
  about.addEventListener('click', (e) => { if (e.target === about) about.close(); });

  attachKeys({
    next: () => { if (root.dataset.mode === '3d' && !about.open) next(); },
    prev: () => { if (root.dataset.mode === '3d' && !about.open) prev(); },
    first: () => { if (root.dataset.mode === '3d' && !about.open) go(0); },
    last: () => { if (root.dataset.mode === '3d' && !about.open) go(events.length - 1); },
    toggle: () => { if (root.dataset.mode === '3d' && !about.open) card.setOpen(!card.isOpen()); },
    escape: () => { if (!about.open && root.dataset.mode === '3d' && card.isOpen()) card.setOpen(false); },
  });

  reduceMq.addEventListener('change', () => { if (scene) scene.setReduced(reduceMq.matches); });
  wideMq.addEventListener('change', applyOpenDefault);

  canDo3d = webglWorks();
  $('viewBtn').addEventListener('click', async () => {
    if (root.dataset.mode === '3d') { store('et-view', 'simple'); setMode('simple'); return; }
    store('et-view', '3d');
    try {
      if (!scene) await start3d(); else setMode('3d');
    } catch (_) { canDo3d = false; setMode('simple'); }
  });

  if (!canDo3d || recall('et-view') === 'simple') { setMode('simple'); return; }
  try { await start3d(); } catch (_) { canDo3d = false; scene = null; setMode('simple'); }
}

init();
