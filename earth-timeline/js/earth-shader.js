// The planet: one sphere, one procedural shader, no textures.
// A handful of uniforms describe a "state"; the planet eases between states.
import { ShaderMaterial, Vector3, AdditiveBlending, BackSide } from '../vendor/three.custom.min.js';

const SUN = [-0.75, 0.28, 0.6];

// Colours are sRGB triples (0..1). Numbers are blend amounts.
export const STATES = {
  molten: {
    uOceanDeep: [0.05, 0.04, 0.035], uOceanShallow: [0.08, 0.06, 0.05], uLandLow: [0.07, 0.055, 0.045], uLandHigh: [0.12, 0.09, 0.07],
    uVegA: [0.2, 0.3, 0.12], uVegB: [0.3, 0.4, 0.16], uAtmo: [0.62, 0.2, 0.07],
    uSea: 0.5, uVeg: 0, uIce: 0, uLava: 1, uCloud: 0, uCity: 0, uAtmoStr: 0.35,
  },
  ocean: {
    uOceanDeep: [0.025, 0.08, 0.15], uOceanShallow: [0.07, 0.2, 0.28], uLandLow: [0.25, 0.22, 0.18], uLandHigh: [0.4, 0.36, 0.3],
    uVegA: [0.2, 0.3, 0.12], uVegB: [0.3, 0.4, 0.16], uAtmo: [0.35, 0.5, 0.72],
    uSea: 0.52, uVeg: 0, uIce: 0.02, uLava: 0, uCloud: 0.3, uCity: 0, uAtmoStr: 0.5,
  },
  rust: {
    uOceanDeep: [0.05, 0.11, 0.19], uOceanShallow: [0.12, 0.26, 0.33], uLandLow: [0.46, 0.22, 0.13], uLandHigh: [0.64, 0.34, 0.2],
    uVegA: [0.2, 0.3, 0.12], uVegB: [0.3, 0.4, 0.16], uAtmo: [0.62, 0.62, 0.72],
    uSea: 0.52, uVeg: 0, uIce: 0.03, uLava: 0, uCloud: 0.4, uCity: 0, uAtmoStr: 0.7,
  },
  ice: {
    uOceanDeep: [0.1, 0.18, 0.26], uOceanShallow: [0.2, 0.32, 0.4], uLandLow: [0.52, 0.5, 0.48], uLandHigh: [0.66, 0.64, 0.62],
    uVegA: [0.2, 0.3, 0.12], uVegB: [0.3, 0.4, 0.16], uAtmo: [0.6, 0.75, 0.92],
    uSea: 0.52, uVeg: 0, uIce: 0.95, uLava: 0, uCloud: 0.2, uCity: 0, uAtmoStr: 0.55,
  },
  'shallow-seas': {
    uOceanDeep: [0.04, 0.2, 0.32], uOceanShallow: [0.14, 0.56, 0.58], uLandLow: [0.5, 0.44, 0.34], uLandHigh: [0.64, 0.56, 0.44],
    uVegA: [0.2, 0.3, 0.12], uVegB: [0.3, 0.4, 0.16], uAtmo: [0.4, 0.66, 0.92],
    uSea: 0.58, uVeg: 0, uIce: 0.06, uLava: 0, uCloud: 0.4, uCity: 0, uAtmoStr: 0.72,
  },
  green: {
    uOceanDeep: [0.035, 0.17, 0.32], uOceanShallow: [0.1, 0.4, 0.5], uLandLow: [0.34, 0.4, 0.2], uLandHigh: [0.45, 0.42, 0.28],
    uVegA: [0.14, 0.36, 0.13], uVegB: [0.3, 0.5, 0.2], uAtmo: [0.42, 0.68, 0.96],
    uSea: 0.52, uVeg: 0.95, uIce: 0, uLava: 0, uCloud: 0.45, uCity: 0, uAtmoStr: 0.8,
  },
  modern: {
    uOceanDeep: [0.03, 0.15, 0.32], uOceanShallow: [0.09, 0.36, 0.5], uLandLow: [0.36, 0.38, 0.22], uLandHigh: [0.5, 0.44, 0.32],
    uVegA: [0.14, 0.34, 0.13], uVegB: [0.28, 0.46, 0.2], uAtmo: [0.42, 0.68, 0.98],
    uSea: 0.52, uVeg: 0.7, uIce: 0.1, uLava: 0, uCloud: 0.5, uCity: 0, uAtmoStr: 0.85,
  },
  lit: {
    uOceanDeep: [0.03, 0.15, 0.32], uOceanShallow: [0.09, 0.36, 0.5], uLandLow: [0.36, 0.38, 0.22], uLandHigh: [0.5, 0.44, 0.32],
    uVegA: [0.14, 0.34, 0.13], uVegB: [0.28, 0.46, 0.2], uAtmo: [0.42, 0.68, 0.98],
    uSea: 0.52, uVeg: 0.7, uIce: 0.1, uLava: 0, uCloud: 0.5, uCity: 1, uAtmoStr: 0.85,
  },
};

const VEC_KEYS = ['uOceanDeep', 'uOceanShallow', 'uLandLow', 'uLandHigh', 'uVegA', 'uVegB', 'uAtmo'];
const NUM_KEYS = ['uSea', 'uVeg', 'uIce', 'uLava', 'uCloud', 'uCity', 'uAtmoStr'];

const NOISE = /* glsl */ `
float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float vnoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}
float fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s;
}
float fbm4(vec3 p) { // clouds: four octaves, rescaled to match the five-octave range
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s * 1.0333333;
}
float fbm3(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.07 + vec3(4.1, 2.3, 7.9); a *= 0.5; }
  return s / 0.875;
}
`;

const PLANET_VERT = /* glsl */ `
varying vec3 vObj;
varying vec3 vNrmW;
varying vec3 vPosW;
void main() {
  vObj = position;
  vNrmW = normalize(mat3(modelMatrix) * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPosW = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const PLANET_FRAG = /* glsl */ `
uniform vec3 uSun;
uniform float uTime;
uniform vec3 uOceanDeep, uOceanShallow, uLandLow, uLandHigh, uVegA, uVegB, uAtmo;
uniform float uSea, uVeg, uIce, uLava, uCloud, uCity, uAtmoStr;
varying vec3 vObj;
varying vec3 vNrmW;
varying vec3 vPosW;
${NOISE}
void main() {
  vec3 p = normalize(vObj);
  vec3 N = normalize(vNrmW);
  vec3 V = normalize(cameraPosition - vPosW);
  vec3 L = normalize(uSun);
  float ndl = dot(N, L);

  // Continents: warped noise, thresholded at sea level.
  vec3 w = vec3(vnoise(p * 2.1 + 1.3), vnoise(p * 2.1 + 5.7), vnoise(p * 2.1 + 9.1)) - 0.5;
  float n = fbm(p * 1.55 + w * 0.85);
  float land = smoothstep(uSea - 0.012, uSea + 0.012, n);
  float elev = clamp((n - uSea) * 3.2, 0.0, 1.0);
  float lat = abs(p.y);

  // Land colour: bare rock, desert and vegetation. Each optional layer is
  // skipped while its state amount is 0 (uniform branches, so no divergence).
  vec3 landCol = mix(uLandLow, uLandHigh, elev);
  landCol *= 0.86 + 0.28 * vnoise(p * 22.0);
  float n9 = 0.0;
  if (uVeg > 0.002 || uLava > 0.002) n9 = vnoise(p * 9.0);
  if (uVeg > 0.002) {
    float moist = fbm3(p * 2.5 + vec3(7.7));
    float veg = uVeg * smoothstep(0.36, 0.56, moist + 0.08 - lat * 0.22) * (1.0 - 0.6 * smoothstep(0.55, 0.95, elev));
    vec3 vegCol = mix(uVegA, uVegB, clamp(elev * 1.4 + n9 * 0.3, 0.0, 1.0));
    vec3 desert = vec3(0.62, 0.5, 0.33) * (0.9 + 0.2 * vnoise(p * 14.0));
    landCol = mix(landCol, desert, uVeg * (1.0 - smoothstep(0.3, 0.46, moist)) * 0.75);
    landCol = mix(landCol, vegCol, veg);
  }

  // Sea: deep to shallow near coasts.
  float depth = smoothstep(uSea - 0.11, uSea, n);
  vec3 oceanCol = mix(uOceanDeep, uOceanShallow, depth * depth);
  vec3 surf = mix(oceanCol, landCol, land);

  // Ice from the poles down (uIce 1 is a snowball).
  float ice = 0.0;
  if (uIce > 0.001) {
    float jit = (vnoise(p * 6.0) - 0.5) * 0.26 + (n - 0.5) * 0.18;
    float capStart = 1.0 - uIce * 1.25;
    ice = smoothstep(capStart - 0.05, capStart + 0.03, lat + jit) * smoothstep(0.0, 0.05, uIce);
    vec3 iceCol = mix(vec3(0.8, 0.86, 0.9), vec3(0.9, 0.92, 0.91), vnoise(p * 10.0));
    surf = mix(surf, iceCol, ice);
  }

  // Molten: dark crust, glowing cracks.
  vec3 emis = vec3(0.0);
  if (uLava > 0.002) {
    float ridge = abs(fbm3(p * 2.6 + w * 1.4) - 0.5);
    float ridge2 = abs(fbm3(p * 7.0 + w * 0.8 + 3.3) - 0.5);
    float crack = max(smoothstep(0.035, 0.0, ridge), smoothstep(0.02, 0.0, ridge2) * 0.45);
    float halo = smoothstep(0.14, 0.0, ridge) * 0.4 + smoothstep(0.05, 0.0, ridge2) * 0.15;
    vec3 crust = mix(vec3(0.05, 0.038, 0.032), vec3(0.14, 0.09, 0.07), n9);
    surf = mix(surf, crust, uLava);
    float pulse = 0.85 + 0.15 * sin(uTime * 0.8 + n * 12.0);
    emis = uLava * pulse * (crack * mix(vec3(1.0, 0.38, 0.07), vec3(1.0, 0.82, 0.35), crack * crack) + halo * vec3(0.55, 0.13, 0.03));
  }

  // Light: a soft terminator and a thin warm band along it.
  float shade = 0.03 + 0.97 * smoothstep(-0.08, 0.6, ndl);
  float band = smoothstep(-0.05, 0.05, ndl) * (1.0 - smoothstep(0.05, 0.3, ndl));
  vec3 col = surf * shade;
  col += vec3(0.95, 0.42, 0.18) * 0.1 * band * (1.0 - uLava);

  // Sun glint on open water.
  vec3 Hh = normalize(L + V);
  float spec = pow(max(dot(N, Hh), 0.0), 80.0) * (1.0 - land) * (1.0 - ice) * (1.0 - uLava);
  col += vec3(1.0, 0.9, 0.72) * spec * 0.55 * shade;

  // Clouds drift slowly.
  float cloud = 0.0;
  if (uCloud > 0.002) {
    float cl = fbm4(p * 3.4 + vec3(uTime * 0.012, 0.0, uTime * 0.007) + w * 0.7);
    float thr = 0.74 - uCloud * 0.26;
    cloud = smoothstep(thr, thr + 0.12, cl) * smoothstep(0.0, 0.08, uCloud) * (1.0 - uLava);
    col = mix(col, vec3(0.93, 0.91, 0.86) * (0.05 + 0.95 * smoothstep(-0.08, 0.6, ndl)), cloud * 0.88);
  }

  // Lights on the night side.
  if (uCity > 0.002) {
    float pop = smoothstep(0.5, 0.66, fbm3(p * 2.9 + 3.7));
    float spark = smoothstep(0.56, 0.8, 0.55 * fbm3(p * 19.0 + 1.3) + 0.45 * vnoise(p * 70.0));
    float lights = (pop * spark * 0.9 + pop * 0.08) * land * (1.0 - ice) * smoothstep(0.9, 0.6, lat) * uCity
      * (1.0 - smoothstep(-0.1, 0.12, ndl)) * (1.0 - cloud * 0.85);
    col += vec3(1.0, 0.72, 0.36) * lights * 1.7;
  }

  // Atmosphere rim.
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  col += uAtmo * fres * uAtmoStr * (0.18 + 0.82 * smoothstep(-0.35, 0.45, ndl));

  col += emis;
  gl_FragColor = vec4(col, 1.0);
}`;

const ATMO_VERT = /* glsl */ `
varying vec3 vNW;
varying vec3 vV;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vNW = normalize(mat3(modelMatrix) * normal);
  vV = normalize(cameraPosition - wp.xyz);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const ATMO_FRAG = /* glsl */ `
uniform vec3 uSun;
uniform vec3 uAtmo;
uniform float uAtmoStr;
varying vec3 vNW;
varying vec3 vV;
void main() {
  float d = dot(vNW, vV); // negative on the far faces we see
  float k = clamp(-d / 0.5, 0.0, 1.0);
  float day = 0.2 + 0.8 * smoothstep(-0.4, 0.5, dot(vNW, normalize(uSun)));
  float a = pow(k, 2.2) * uAtmoStr * day;
  gl_FragColor = vec4(uAtmo * a * 1.3, 1.0);
}`;

export function createPlanet() {
  const uniforms = {
    uSun: { value: new Vector3(...SUN) },
    uTime: { value: 0 },
  };
  for (const k of VEC_KEYS) uniforms[k] = { value: new Vector3() };
  for (const k of NUM_KEYS) uniforms[k] = { value: 0 };

  const planetMat = new ShaderMaterial({ uniforms, vertexShader: PLANET_VERT, fragmentShader: PLANET_FRAG });
  const atmoMat = new ShaderMaterial({
    uniforms: { uSun: uniforms.uSun, uAtmo: uniforms.uAtmo, uAtmoStr: uniforms.uAtmoStr },
    vertexShader: ATMO_VERT,
    fragmentShader: ATMO_FRAG,
    side: BackSide,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });

  // Current values blend toward the target state.
  const cur = {};
  for (const k of VEC_KEYS) cur[k] = [0, 0, 0];
  for (const k of NUM_KEYS) cur[k] = 0;
  let target = STATES.molten;

  function apply() {
    for (const k of VEC_KEYS) uniforms[k].value.set(cur[k][0], cur[k][1], cur[k][2]);
    for (const k of NUM_KEYS) uniforms[k].value = cur[k];
  }

  return {
    planetMat,
    atmoMat,
    uniforms,
    set(name, instant) {
      target = STATES[name] || STATES.modern;
      if (instant) this.update(0, true);
    },
    // rate: higher is quicker. About 1.2 s to settle at 2.6.
    update(dt, instant) {
      const a = instant ? 1 : 1 - Math.exp(-dt * 2.6);
      for (const k of VEC_KEYS) for (let i = 0; i < 3; i++) cur[k][i] += (target[k][i] - cur[k][i]) * a;
      for (const k of NUM_KEYS) cur[k] += (target[k] - cur[k]) * a;
      apply();
    },
  };
}
