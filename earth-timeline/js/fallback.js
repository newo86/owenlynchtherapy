// The 2D timeline: a real ordered list, built from the JSON. In 3D mode it is
// hidden visually but stays in the page for screen readers.
import { TICKS, tOf } from './scale.js';

const GAP_PER_T = 1500; // px of extra space per unit of log position

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

export function buildList(ol, events) {
  const seq = events.map((ev) => ({ kind: 'event', t: ev.t, ev }));
  for (const [years, label] of TICKS) seq.push({ kind: 'tick', t: tOf(years), label });
  seq.sort((a, b) => a.t - b.t || (a.kind === 'event' ? -1 : 1));

  ol.textContent = '';
  let prev = 0;
  let first = true;
  for (const item of seq) {
    const gap = Math.max(item.kind === 'event' ? 24 : 6, (item.t - prev) * GAP_PER_T);
    prev = item.t;
    if (item.kind === 'tick') {
      const li = el('li', 'tl-tick', item.label);
      li.setAttribute('aria-hidden', 'true');
      li.style.setProperty('--gap', gap + 'px');
      ol.appendChild(li);
      continue;
    }
    const ev = item.ev;
    const li = el('li', 'tl-item');
    li.id = 'ev-' + ev.id;
    li.style.setProperty('--gap', (first ? 0 : gap) + 'px');
    first = false;
    const art = el('article', 'ev');
    const head = el('div', 'ev-head');
    const globe = el('span', 'globe');
    globe.dataset.state = ev.earthState;
    globe.setAttribute('aria-hidden', 'true');
    const txt = el('div');
    txt.append(el('p', 'ev-date', ev.dateLabel), el('h2', 'ev-title', ev.title));
    head.append(globe, txt);
    const scale = el('div', 'ev-scale');
    scale.setAttribute('aria-hidden', 'true');
    const dot = el('span');
    dot.style.left = (ev.t * 100).toFixed(2) + '%';
    scale.appendChild(dot);
    art.append(head, el('p', 'ev-cap', ev.caption), scale);
    li.appendChild(art);
    ol.appendChild(li);
  }
}
