// The 3D scene: planet, atmosphere, the thread with its beads, and stars.
// Draw calls: stars, planet, atmosphere, thread and beads (four).
import {
  WebGLRenderer, Scene, PerspectiveCamera, Mesh, SphereGeometry, ShaderMaterial,
  BufferGeometry, Float32BufferAttribute, Points, Color, Vector3,
} from '../vendor/three.custom.min.js';
import { TURNS } from './scale.js';
import { FOV, RADIUS, H, Y_OFF, helixPoint, helixAngle, glideSeconds, Glider, framing, lerp } from './camera.js';
import { createPlanet } from './earth-shader.js';

const hex = (s) => {
  const v = s.trim().replace('#', '');
  return [parseInt(v.slice(0, 2), 16) / 255, parseInt(v.slice(2, 4), 16) / 255, parseInt(v.slice(4, 6), 16) / 255];
};
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name);

const POINT_VERT = /* glsl */ `
attribute float aT;
attribute float aSize;
attribute float aKind; // 0 thread, 1 bead, 2 stem or span
attribute float aId;
uniform float uNow, uScale, uFocus, uDist;
uniform vec3 uAccent, uAction;
varying float vA;
varying vec3 vCol;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float isBead = step(0.5, aKind) * (1.0 - step(1.5, aKind));
  float foc = isBead * clamp(1.0 - abs(uFocus - aId), 0.0, 1.0);
  gl_PointSize = max(aSize * (1.0 + foc * 0.9) * uScale / -mv.z, 1.5);
  float seen = 1.0 - smoothstep(uNow - 0.002, uNow + 0.002, aT);
  float base = mix(0.28, 0.85, seen);
  base = mix(base, mix(0.5, 1.0, seen), isBead);
  float far = smoothstep(-(uDist + 2.0), -(uDist - 2.0), mv.z);
  vA = clamp(base * (0.4 + 0.6 * far) + foc, 0.0, 1.0);
  vCol = mix(uAccent, uAction, foc);
}`;
const POINT_FRAG = /* glsl */ `
varying float vA;
varying vec3 vCol;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  gl_FragColor = vec4(vCol, vA * smoothstep(0.5, 0.36, d));
}`;

const STAR_VERT = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
uniform float uPR;
varying float vA;
void main() {
  vA = aAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPR;
}`;
const STAR_FRAG = /* glsl */ `
uniform vec3 uInk;
varying float vA;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  gl_FragColor = vec4(uInk, vA * smoothstep(0.5, 0.2, d));
}`;

function buildThread(events) {
  const pos = [], aT = [], aSize = [], aKind = [], aId = [];
  const push = (p, t, size, kind, id) => { pos.push(p[0], p[1], p[2]); aT.push(t); aSize.push(size); aKind.push(kind); aId.push(id); };

  const N = 3600;
  for (let i = 0; i <= N; i++) { const t = i / N; push(helixPoint(t), t, 0.017, 0, -1); }

  // Spans (dinosaurs) are a thicker stretch of thread.
  for (const ev of events) {
    if (ev.endT == null) continue;
    const n = Math.max(20, Math.round((ev.endT - ev.t) * 2200));
    for (let i = 0; i <= n; i++) { const t = ev.t + (ev.endT - ev.t) * (i / n); push(helixPoint(t), t, 0.034, 2, -1); }
  }

  // Beads. Crowded ones are lifted on short stems of different heights.
  const beads = events.map((ev, i) => {
    const lift = (i % 3) * 0.2;
    const p = helixPoint(ev.t);
    if (lift > 0) {
      for (let s = 1; s <= 6; s++) { const q = [p[0], p[1] + lift * (s / 7), p[2]]; push(q, ev.t, 0.011, 2, -1); }
    }
    const top = [p[0], p[1] + lift, p[2]];
    push(top, ev.t, 0.07, 1, i);
    return top;
  });

  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('aT', new Float32BufferAttribute(aT, 1));
  g.setAttribute('aSize', new Float32BufferAttribute(aSize, 1));
  g.setAttribute('aKind', new Float32BufferAttribute(aKind, 1));
  g.setAttribute('aId', new Float32BufferAttribute(aId, 1));
  return { geometry: g, beads };
}

function buildStars() {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const pos = [], size = [], alpha = [];
  for (let i = 0; i < 650; i++) {
    const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = 45 + rnd() * 30, s = Math.sqrt(1 - u * u);
    pos.push(r * s * Math.cos(a), r * u, r * s * Math.sin(a));
    size.push(1 + rnd() * 1.6);
    alpha.push(0.3 + rnd() * rnd() * 0.7);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('aSize', new Float32BufferAttribute(size, 1));
  g.setAttribute('aAlpha', new Float32BufferAttribute(alpha, 1));
  return g;
}

export function createScene({ canvas, events, reduced, onLost }) {
  const stage = canvas.parentElement;
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
  // Phones and other coarse-pointer screens draw at most 1.5x; desktops keep 2x.
  const smallScreen = window.matchMedia('(pointer: coarse)').matches || Math.min(window.innerWidth, window.innerHeight) < 700;
  const pr = Math.min(window.devicePixelRatio || 1, smallScreen ? 1.5 : 2);
  renderer.setPixelRatio(pr);
  const deep = hex(css('--surface-deep'));
  renderer.setClearColor(new Color().setRGB(deep[0], deep[1], deep[2], 'srgb'));

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 200);
  const last = events.length - 1;

  // Stars
  const starMat = new ShaderMaterial({
    uniforms: { uPR: { value: pr }, uInk: { value: new Vector3(...hex(css('--ink'))) } },
    vertexShader: STAR_VERT, fragmentShader: STAR_FRAG, transparent: true, depthWrite: false,
  });
  const stars = new Points(buildStars(), starMat);
  stars.renderOrder = -1;
  stars.frustumCulled = false;
  scene.add(stars);

  // Planet and atmosphere
  const planetState = createPlanet();
  const planet = new Mesh(new SphereGeometry(1, 96, 64), planetState.planetMat);
  const atmo = new Mesh(new SphereGeometry(1.13, 64, 48), planetState.atmoMat);
  atmo.renderOrder = 1;
  scene.add(planet, atmo);

  // Thread and beads
  const { geometry, beads } = buildThread(events);
  const pointUniforms = {
    uNow: { value: 0 }, uScale: { value: 800 }, uFocus: { value: 0 }, uDist: { value: 6 },
    uAccent: { value: new Vector3(...hex(css('--accent'))) },
    uAction: { value: new Vector3(...hex(css('--action'))) },
  };
  const threadMat = new ShaderMaterial({ uniforms: pointUniforms, vertexShader: POINT_VERT, fragmentShader: POINT_FRAG, transparent: true, depthWrite: false });
  const thread = new Points(geometry, threadMat);
  thread.renderOrder = 2;
  thread.frustumCulled = false;
  scene.add(thread);

  // Journey state
  const glider = new Glider(events[0].t);
  let idx = 0, focusF = 0, drag = 0, openT = 0, openGoal = 0, ov = 0, intro = reduced ? 1 : 0;
  let prefersReduced = !!reduced;
  let W = 1, Hh = 1, time = 0, spin = 0, lastActive = 0, raf = 0, running = false, lastFrame = 0, lastDraw = 0, lost = false;

  function resize() {
    const w = Math.max(1, stage.clientWidth), h = Math.max(1, stage.clientHeight);
    W = w; Hh = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    pointUniforms.uScale.value = renderer.domElement.height / (2 * Math.tan((FOV / 2) * Math.PI / 180));
    draw(performance.now(), true);
  }

  function pose(now, dt) {
    const tG = glider.update(now);
    let tDisp = tG;
    if (drag !== 0) {
      const j = idx + (drag > 0 ? 1 : -1);
      if (j >= 0 && j <= last) tDisp = tG + (events[j].t - tG) * Math.min(1, Math.abs(drag));
    }
    focusF += (idx - focusF) * (1 - Math.exp(-dt * (prefersReduced ? 30 : 7)));
    const kOv = 1 - Math.exp(-dt * (prefersReduced ? 30 : 2.2));
    ov += ((idx === last ? 1 : 0) - ov) * kOv;
    openT += (openGoal - openT) * (1 - Math.exp(-dt * (prefersReduced ? 30 : 6)));
    if (intro < 1) intro = Math.min(1, intro + dt / 2.8);

    const sway = prefersReduced ? 0 : Math.sin(time * 0.25) * 0.5 * ov;
    thread.rotation.y = -helixAngle(tDisp) + sway;
    thread.position.y = lerp(Y_OFF - tDisp * H, -H / 2, ov);
    stars.rotation.y = -tDisp * 0.9;
    stars.rotation.x = 0.2;
    if (!prefersReduced) planet.rotation.y = spin * 0.05;
    pointUniforms.uNow.value = lerp(tDisp, 1, ov);
    pointUniforms.uFocus.value = focusF;
    return tG;
  }

  function draw(now, force) {
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    const lastFrame0 = lastFrame;
    lastFrame = now;
    // Slow clocks use real elapsed time, so a slow idle tick keeps the same speed.
    const real = Math.min(1, Math.max(0, (now - lastFrame0) / 1000));
    if (!prefersReduced) { time += real; spin += real; }
    planetState.uniforms.uTime.value = time;
    const wasMoving = glider.moving;
    pose(now, dt);
    planetState.update(prefersReduced ? dt * 6 : dt, false);

    const f = framing(W, Hh, openT, ov, intro);
    camera.position.set(0, f.dist * 0.09, f.dist);
    camera.lookAt(0, 0, 0);
    camera.setViewOffset(W, Hh, W * 0.5 - f.fx * W, Hh * 0.5 - f.fy * Hh, W, Hh);
    pointUniforms.uDist.value = f.dist;
    renderer.render(scene, camera);
    return wasMoving || glider.moving;
  }

  function frame(now) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    // Reduced motion: only draw while something is changing, plus a slow tick.
    const busy = glider.moving || drag !== 0 || intro < 1 || Math.abs(openT - openGoal) > 0.002
      || Math.abs(focusF - idx) > 0.002 || Math.abs((idx === last ? 1 : 0) - ov) > 0.002 || stateBusy;
    if (prefersReduced && !busy && now - lastDraw < 1000) return;
    // Full rate while something is moving or has just moved; after about 3 s
    // of stillness, a slow tick (about 10 a second) for the idle planet turn.
    if (busy) lastActive = now;
    if (!prefersReduced && !busy && now - lastActive > 3000 && now - lastDraw < 100) return;
    lastDraw = now;
    draw(now);
  }
  let stateBusy = true;
  let busyTimer = 0;
  const markStateBusy = () => { stateBusy = true; clearTimeout(busyTimer); busyTimer = setTimeout(() => { stateBusy = false; }, 2200); };

  function start() {
    if (running || lost) return;
    running = true;
    lastFrame = performance.now();
    raf = requestAnimationFrame(frame);
  }
  function stop() { running = false; cancelAnimationFrame(raf); }

  function onVisibility() { if (document.hidden) stop(); else if (stageVisible) start(); }
  let stageVisible = true;
  document.addEventListener('visibilitychange', onVisibility);

  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; stop(); onLost && onLost(); });

  const ro = new ResizeObserver(() => resize());
  ro.observe(stage);
  window.addEventListener('orientationchange', () => setTimeout(resize, 120));

  planetState.set(events[0].earthState, true);
  markStateBusy();
  resize();
  start();

  const api = {
    goTo(i, opts = {}) {
      i = Math.max(0, Math.min(last, i));
      const from = glider.t;
      const to = events[i].t;
      idx = i;
      drag = 0;
      const secs = opts.instant ? 0 : glideSeconds(from, to, prefersReduced);
      glider.go(to, performance.now(), secs);
      planetState.set(events[i].earthState, !!opts.instant);
      if (opts.instant) { focusF = i; }
      markStateBusy();
    },
    setDrag(frac) { drag = Math.max(-1, Math.min(1, frac)); },
    setOpen(o) { openGoal = o ? 1 : 0; markStateBusy(); },
    setReduced(r) { prefersReduced = !!r; if (r) { intro = 1; } markStateBusy(); },
    // Which bead is nearest this screen point (client coordinates), or -1.
    pick(x, y) {
      const rect = canvas.getBoundingClientRect();
      thread.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      let best = -1, bestD = 30 * 30;
      const v = new Vector3();
      for (let i = 0; i <= last; i++) {
        v.set(beads[i][0], beads[i][1], beads[i][2]).applyMatrix4(thread.matrixWorld);
        if (v.z < 0) continue; // behind the planet
        v.project(camera);
        const px = rect.left + (v.x * 0.5 + 0.5) * rect.width;
        const py = rect.top + (-v.y * 0.5 + 0.5) * rect.height;
        const d = (px - x) * (px - x) + (py - y) * (py - y);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    },
    pause() { stageVisible = false; stop(); },
    resume() { stageVisible = true; resize(); if (!document.hidden) start(); },
    resize,
  };
  return api;
}
