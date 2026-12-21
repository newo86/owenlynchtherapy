// The helix the thread follows, and how the view glides along it.
import { TURNS } from './scale.js';

export const FOV = 40;
export const RADIUS = 1.7; // thread radius around the planet
export const H = TURNS * 1.0; // total height of the coil (one unit per turn)
export const Y_OFF = -1.25; // where the focused bead sits below the planet centre

export const lerp = (a, b, k) => a + (b - a) * k;
export const clamp01 = (x) => Math.min(1, Math.max(0, x));
export const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

export function helixAngle(t) { return t * TURNS * Math.PI * 2; }

// Local position of a point on the thread. The scene rotates and lifts the
// whole thread so the focused point always lands in front of the camera.
export function helixPoint(t, r = RADIUS) {
  const a = helixAngle(t);
  return [r * Math.sin(a), t * H, r * Math.cos(a)];
}

// Gliding takes about 1.2 s, up to 2 s for long gaps (never proportional).
export function glideSeconds(from, to, reduced) {
  if (reduced) return 0.25;
  return 1.2 + 0.8 * clamp01(Math.abs(to - from) * 3);
}

export class Glider {
  constructor(t = 0) { this.t = t; this.from = t; this.to = t; this.start = 0; this.dur = 0; this.moving = false; }
  go(to, now, seconds) {
    this.from = this.t; this.to = to; this.start = now; this.dur = seconds * 1000;
    this.moving = seconds > 0;
    if (!this.moving) this.t = to;
  }
  update(now) {
    if (!this.moving) return this.t;
    const k = clamp01((now - this.start) / this.dur);
    this.t = this.from + (this.to - this.from) * ease(k);
    if (k >= 1) { this.moving = false; this.t = this.to; }
    return this.t;
  }
}

// Where the planet sits on screen and how far back the camera is.
// open: 0..1 card open, overview: 0..1 end-of-journey pull back, intro: 0..1 arrival.
export function framing(w, h, open, overview, intro) {
  const aspect = w / h;
  const wide = w >= 700 && aspect >= 1;
  const tanH = Math.tan((FOV / 2) * Math.PI / 180);
  let dist = Math.max(wide ? 5.4 : 5.8, 1.5 / (aspect * tanH));
  let fx = wide ? 0.3 : 0.5;
  let fy = wide ? 0.5 : 0.34;
  if (!wide) { fy = lerp(fy, 0.29, open); dist *= 1 + 0.12 * open; }
  fx = lerp(fx, wide ? 0.32 : 0.5, overview);
  fy = lerp(fy, wide ? 0.5 : 0.38, overview);
  dist *= lerp(1, wide ? 1.35 : 1.55, overview);
  dist *= lerp(0.62, 1, ease(intro));
  return { dist, fx, fy, wide };
}
