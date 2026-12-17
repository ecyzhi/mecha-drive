import * as THREE from 'three';
import { atmosphereUniforms, FOG_GLSL } from './atmosphere';
import { fbm2, mulberry32, noise2, smoothstep } from '../core/noise';

/* ------------------------------------------------------------------ */
/* Distant ranges: rings of jagged peaks that fade into the haze.      */
/* ------------------------------------------------------------------ */

const rangeVert = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vH;
attribute float aH;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vH = aH;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const rangeFrag = /* glsl */ `
uniform vec3 uRock;
uniform vec3 uRockLit;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform float uHaze;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vH;
${FOG_GLSL}
void main() {
  vec3 n = normalize(vNormalW);
  float diff = max(dot(n, uSunDir), 0.0);
  float sky = 0.5 + 0.5 * n.y;
  vec3 col = uRock * (0.42 + 0.4 * sky) + uRockLit * uSunColor * diff * 0.9;
  // Sunlit green slopes, then snow on the very highest ridges.
  col = mix(col, uRock * vec3(1.15, 1.45, 0.85), smoothstep(0.55, 0.2, vH) * 0.35);
  col = mix(col, vec3(0.95, 0.93, 0.9) * (0.55 + diff), smoothstep(0.86, 0.98, vH) * smoothstep(0.5, 0.85, n.y) * 0.6);
  // Mist pooling at the foot of the mountains
  float mist = smoothstep(0.32, 0.0, vH);
  col = mix(col, mix(uCloudShade, uCloudLit, 0.6), mist * 0.85);
  col = applyAtmosphere(col, vWorldPos, cameraPosition);
  // Extra aerial perspective for the far layers
  col = mix(col, uFogColor, uHaze);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function ridged(x: number, seed: number) {
  let s = 0;
  let a = 0.55;
  let f = 1;
  for (let i = 0; i < 5; i++) {
    const n = 1 - Math.abs(noise2(x * f, seed * 7.1 + i * 3.3, seed + i) * 2 - 1);
    s += n * n * a;
    a *= 0.5;
    f *= 2.1;
  }
  return s;
}

function buildRange(radius: number, height: number, seed: number, haze: number, rock: string, arc = Math.PI * 2) {
  const segs = 720;
  const rows = 18;
  const positions: number[] = [];
  const hs: number[] = [];
  const idx: number[] = [];
  const base = -260;
  for (let j = 0; j <= segs; j++) {
    const a = (j / segs) * arc;
    const p = ridged(a * 7, seed);
    const peak = Math.pow(p, 1.7) * height + height * 0.12;
    for (let i = 0; i <= rows; i++) {
      const t = i / rows;
      // Steep, slightly concave profile; the wall leans back as it rises.
      const y = base + (peak - base) * Math.pow(t, 0.85);
      const back = (1 - t) * height * 0.5 + noise2(a * 40, t * 6, seed) * height * 0.08;
      const r = radius + back * -1 + height * 0.4;
      positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
      hs.push(Math.max(0, y) / (height * 1.1));
    }
  }
  for (let j = 0; j < segs; j++) {
    for (let i = 0; i < rows; i++) {
      const a = j * (rows + 1) + i;
      const b = (j + 1) * (rows + 1) + i;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aH', new THREE.Float32BufferAttribute(hs, 1));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.ShaderMaterial({
    vertexShader: rangeVert,
    fragmentShader: rangeFrag,
    uniforms: {
      ...atmosphereUniforms,
      uRock: { value: new THREE.Color(rock) },
      uRockLit: { value: new THREE.Color('#c9a886') },
      uHaze: { value: haze },
    },
    side: THREE.DoubleSide,
  });
  const m = new THREE.Mesh(geo, mat);
  m.frustumCulled = false;
  m.rotation.y = seed;
  return m;
}

export function createDistantRanges(): THREE.Group {
  const g = new THREE.Group();
  g.add(buildRange(26000, 4400, 3, 0.46, '#5f7f8a'));
  g.add(buildRange(19000, 3200, 7, 0.26, '#4f7566'));
  g.add(buildRange(13500, 2000, 11, 0.06, '#45705a'));
  return g;
}

/* ------------------------------------------------------------------ */
/* Near peaks: granite pinnacles that rise out of the cloud sea.       */
/* ------------------------------------------------------------------ */

export interface Peak {
  x: number;
  z: number;
  top: number; // world height of the summit
  radius: number; // base radius at cloud level
  /** Radius of the rock at height y (0 above the summit). */
  radiusAt(y: number): number;
  /** Flat summit height if (x,z) is on the summit, else -Infinity. */
  summitAt(x: number, z: number): number;
}

const GRANITE_LIT = new THREE.Color('#b3ada1');
const GRANITE_DARK = new THREE.Color('#4b4b4f');
const MOSS = new THREE.Color('#3f6e39');

let peakMat: THREE.MeshStandardMaterial | null = null;

/**
 * Granite shaded per pixel: vertical weathering streaks, fine grain, moss that only
 * settles on ledges facing up, and darker rock low down where the cloud sea shades it.
 */
function createGraniteMaterial() {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uDark = { value: GRANITE_DARK.clone() };
    sh.uniforms.uLit = { value: GRANITE_LIT.clone() };
    sh.uniforms.uMoss = { value: MOSS.clone() };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNorm;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWNorm = normalize(mat3(modelMatrix) * objectNormal);',
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWPos;
varying vec3 vWNorm;
uniform vec3 uDark;
uniform vec3 uLit;
uniform vec3 uMoss;
float gHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float gNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(gHash(i), gHash(i + vec2(1, 0)), u.x), mix(gHash(i + vec2(0, 1)), gHash(i + vec2(1, 1)), u.x), u.y);
}
float gFbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * gNoise(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  vec3 gn = normalize(vWNorm);
  float gu = abs(gn.x) > abs(gn.z) ? vWPos.z : vWPos.x;
  float streak = gFbm(vec2(gu * 0.05, vWPos.y * 0.0032));
  float grain = gNoise(vec2(gu * 0.8, vWPos.y * 0.8)) * 0.6 + gNoise(vec2(gu * 3.1, vWPos.y * 3.1)) * 0.4;
  vec3 rock = mix(uDark, uLit, clamp(0.15 + streak * 0.85, 0.0, 1.0));
  rock *= 0.86 + 0.26 * grain;
  float ledge = smoothstep(0.22, 0.7, gn.y);
  float mossMask = smoothstep(0.36, 0.58, gFbm(vec2(gu * 0.02 + 5.0, vWPos.y * 0.025)));
  // Vertical green streaks running down cracks in the cliff face.
  float vine = smoothstep(0.55, 0.8, gFbm(vec2(gu * 0.09 + 2.0, vWPos.y * 0.004))) * 0.65;
  rock = mix(rock, uMoss * (0.75 + 0.5 * grain), clamp(ledge * mossMask + vine, 0.0, 1.0));
  rock *= mix(0.5, 1.0, smoothstep(-150.0, 300.0, vWPos.y));
  diffuseColor.rgb = rock;`,
      );
  };
  return mat;
}

/** One craggy pillar; returns geometry in local space with its base at y = base. */
function pillarGeometry(radius: number, height: number, base: number, seed: number, flatTop: number) {
  const radial = 44;
  const rows = 60;
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const c = new THREE.Color();
  const profile = (t: number) => {
    // Wide at the base, steep sides, rounded shoulder near the top.
    const shoulder = flatTop > 0 ? 1 - smoothstep(0.9, 1.0, t) * 0.18 : 1 - Math.pow(t, 3.5) * 0.75;
    return (1 - t * 0.3) * shoulder;
  };
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const y = base + t * height;
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      // Vertical fissures: high frequency around, low frequency up the face.
      const crack = 0.68 + 0.3 * fbm2(a * 2.2 + seed, y * 0.003, 3, seed) + 0.3 * (noise2(a * 11 + seed, y * 0.002, seed + 4) - 0.5) + 0.08 * (noise2(a * 30, y * 0.02, seed + 6) - 0.5);
      const ledge = 1 + 0.08 * Math.sin(y * 0.05 + seed) * noise2(a * 3, y * 0.01, seed + 3);
      const r = radius * profile(t) * crack * ledge;
      pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      // Vertical streaks like weathered granite, lighter toward the top.
      const streak = noise2(a * 14 + seed, y * 0.004, seed + 2);
      c.copy(GRANITE_DARK).lerp(GRANITE_LIT, 0.25 + streak * 0.55 + t * 0.2);
      if (noise2(a * 6 + 1, y * 0.03, seed + 8) > 0.62) c.lerp(MOSS, 0.75);
      col.push(c.r, c.g, c.b);
    }
  }
  // cap
  const capIndex = pos.length / 3;
  pos.push(0, base + height + (flatTop > 0 ? 0 : radius * 0.06), 0);
  c.copy(flatTop > 0 ? GRANITE_LIT : MOSS);
  col.push(c.r, c.g, c.b);
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j;
      const b = i * radial + ((j + 1) % radial);
      const cc = (i + 1) * radial + j;
      const d = (i + 1) * radial + ((j + 1) % radial);
      idx.push(a, cc, b, b, cc, d);
    }
  }
  for (let j = 0; j < radial; j++) idx.push(rows * radial + j, capIndex, rows * radial + ((j + 1) % radial));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return { geo, topRadius: radius * profile(1) * 0.78 };
}

export interface PeakSpec {
  x: number;
  z: number;
  height: number;
  radius: number;
  seed: number;
  flatTop?: boolean;
  satellites?: number;
}

export function createPeak(spec: PeakSpec): { group: THREE.Group; peaks: Peak[]; pinePoints: THREE.Vector3[] } {
  if (!peakMat) peakMat = createGraniteMaterial();
  const rand = mulberry32(spec.seed);
  const group = new THREE.Group();
  const peaks: Peak[] = [];
  const pinePoints: THREE.Vector3[] = [];
  const base = -200;
  const make = (x: number, z: number, h: number, r: number, seed: number, flat: boolean) => {
    const { geo, topRadius } = pillarGeometry(r, h - base, base, seed, flat ? 1 : 0);
    const m = new THREE.Mesh(geo, peakMat!);
    m.position.set(x, 0, z);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    const profileR = (y: number) => {
      const t = (y - base) / (h - base);
      if (t > 1) return 0;
      return r * (1 - Math.max(0, t) * 0.3) * (flat ? 1 : 1 - Math.pow(Math.max(0, t), 3.5) * 0.75) * 0.75;
    };
    peaks.push({
      x,
      z,
      top: h,
      radius: r,
      radiusAt: profileR,
      summitAt(px, pz) {
        return Math.hypot(px - x, pz - z) < topRadius * 0.95 ? h : -Infinity;
      },
    });
    // Pines clinging to ledges near the top
    const n = Math.round(r / 4.5);
    for (let i = 0; i < n; i++) {
      const t = 0.52 + rand() * 0.45;
      const y = base + t * (h - base);
      const a = rand() * Math.PI * 2;
      const rr = profileR(y) * 1.12;
      pinePoints.push(new THREE.Vector3(x + Math.cos(a) * rr, y, z + Math.sin(a) * rr));
    }
  };
  make(spec.x, spec.z, spec.height, spec.radius, spec.seed, !!spec.flatTop);
  const sats = spec.satellites ?? 3;
  for (let i = 0; i < sats; i++) {
    const a = rand() * Math.PI * 2;
    const d = spec.radius * (1.1 + rand() * 0.8);
    make(
      spec.x + Math.cos(a) * d,
      spec.z + Math.sin(a) * d,
      spec.height * (0.5 + rand() * 0.45),
      spec.radius * (0.3 + rand() * 0.25),
      spec.seed + 10 + i,
      false,
    );
  }
  return { group, peaks, pinePoints };
}
