import * as THREE from 'three';
import { fbm2, mulberry32, noise2, smoothstep } from '../core/noise';
import type { Peak } from './mountains';
import { atmosphereUniforms } from './atmosphere';

/* ------------------------------------------------------------------ */
/* Sandstone pillars: tall, sheer columns with layered ledges, vertical */
/* fissures and forested tops, rising out of the cloud sea.            */
/* ------------------------------------------------------------------ */

export interface PillarSpec {
  x: number;
  z: number;
  /** World height of the summit plateau. */
  top: number;
  /** Radius at the summit (the base is a little wider). */
  radius: number;
  seed: number;
  /** Keep the summit level (for buildings). */
  flat?: boolean;
  /** How far the column bends as it rises, as a fraction of its radius. */
  lean?: number;
  /** Mesh resolution multiplier (lower for distant scenery). */
  detail?: number;
}

export interface Pillar {
  spec: PillarSpec;
  mesh: THREE.Mesh;
  peak: Peak;
  /** Summit surface height at (x, z), or -Infinity off the plateau. */
  topAt(x: number, z: number): number;
  /** Radius of the summit rim at an angle. */
  rimRadius(a: number): number;
  /** Coarser versions of the mesh for the distance: same vertices, fewer triangles. */
  lods: THREE.BufferGeometry[];
  /** A point on the cliff face at an angle and height (world space). */
  wallPoint(a: number, y: number): THREE.Vector3;
}

const BASE_Y = -420;

let pillarMat: THREE.MeshStandardMaterial | null = null;

/** Shared GLSL noise for the rock and foliage shaders. */
export const KARST_NOISE_GLSL = /* glsl */ `
float kHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float kNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(kHash(i), kHash(i + vec2(1, 0)), u.x), mix(kHash(i + vec2(0, 1)), kHash(i + vec2(1, 1)), u.x), u.y);
}
float kFbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * kNoise(p); p = p * 2.03 + 11.7; a *= 0.5; } return s / 0.9375; }
// Perturb a view-space normal by the screen-space slope of a height value (like three's bump map).
vec3 kBump(vec3 surfPos, vec3 surfNorm, float h, float scale) {
  vec3 sx = dFdx(surfPos);
  vec3 sy = dFdy(surfPos);
  vec3 r1 = cross(sy, surfNorm);
  vec3 r2 = cross(surfNorm, sx);
  float det = dot(sx, r1);
  vec2 dh = vec2(dFdx(h), dFdy(h)) * scale;
  vec3 grad = sign(det) * (dh.x * r1 + dh.y * r2);
  return normalize(abs(det) * surfNorm - grad);
}
`;

/**
 * Rock shaded per pixel: pale sandstone with darker water stains and horizontal strata,
 * vegetation on every upward ledge and hanging below the summit rim, deeper shade in
 * fissures and low down where the cloud sea swallows the light.
 */
/** 1 blends two rock projections on the walls (smoother on diagonal faces); 0 uses one, for Low. */
export const pillarRockBlend = { value: 1 };

// Sandstone detail (public/textures/rock.jpg): generated in ComfyUI from the cliff references
// (tools/comfy/rock_texture.json) and made tileable with tools/tile-texture.cjs. Until it
// arrives, or if it never does, a 1x1 texture in its average colour stands in, which the shader
// divides out to plain stone instead of black.
const ROCK_TEX_MEAN = new THREE.Color().setRGB(0.78, 0.68, 0.5);
const rockTexUniform = { value: rockPlaceholder() as THREE.Texture };
function rockPlaceholder() {
  const c = ROCK_TEX_MEAN.clone().convertLinearToSRGB();
  const t = new THREE.DataTexture(new Uint8Array([c.r * 255, c.g * 255, c.b * 255, 255]), 1, 1);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
/** Resolves once the rock texture has loaded, or failed (the placeholder then stays). */
export const rockTextureReady: Promise<void> = new Promise((resolve) => {
  new THREE.TextureLoader().load(
    './textures/rock.jpg',
    (tex) => {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      rockTexUniform.value = tex;
      resolve();
    },
    undefined,
    () => resolve(),
  );
});

export function getPillarMaterial(): THREE.MeshStandardMaterial {
  if (pillarMat) return pillarMat;
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uRockBlend = pillarRockBlend;
    sh.uniforms.uRockTex = rockTexUniform;
    sh.uniforms.uRockLit = { value: new THREE.Color('#e2d3b8') };
    sh.uniforms.uRockDark = { value: new THREE.Color('#7f776a') };
    sh.uniforms.uCloudLit = atmosphereUniforms.uCloudLit;
    sh.uniforms.uCloudShade = atmosphereUniforms.uCloudShade;
    sh.uniforms.uGreenLit = { value: new THREE.Color('#a2bd48') };
    sh.uniforms.uGreenDark = { value: new THREE.Color('#25451f') };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aInfo;\nvarying vec2 vInfo;\nvarying vec3 vKPos;\nvarying vec3 vKNorm;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvInfo = aInfo;\nvKPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvKNorm = normalize(mat3(modelMatrix) * objectNormal);',
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vInfo;
varying vec3 vKPos;
varying vec3 vKNorm;
uniform vec3 uRockLit;
uniform vec3 uRockDark;
uniform vec3 uGreenLit;
uniform vec3 uGreenDark;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform float uRockBlend;
uniform sampler2D uRockTex;
float kHeight;
${KARST_NOISE_GLSL}
// Rock pattern for one projection: streaks, strata, grain and water stains.
vec4 kRock(vec2 sp) {
  return vec4(
    kFbm(vec2(sp.x * 0.035, sp.y * 0.0035)),
    kNoise(vec2(sp.x * 0.012, sp.y * 0.11)),
    kNoise(sp * 0.55) * 0.55 + kNoise(sp * 2.2) * 0.45,
    kFbm(vec2(sp.x * 0.07 + 3.1, sp.y * 0.0016)));
}
// Blocky jointing: upright blocks 9 to 15 m wide, broken across every 10 to 30 m at
// heights of their own. Returns (crack 0..1, block shade -0.5..0.5).
vec2 kBlocks(vec2 sp) {
  float x = sp.x / 12.0 + (kNoise(vec2(sp.y * 0.012, 3.0)) - 0.5) * 0.9;
  float cx = floor(x);
  float fx = fract(x);
  float h = 18.0 + 32.0 * kHash(vec2(cx, 7.0));
  float y = sp.y / h + kHash(vec2(cx, 13.0)) + (kNoise(vec2(sp.x * 0.15, 5.0)) - 0.5) * 0.35;
  float cy = floor(y);
  float fy = fract(y);
  // Crack widths in block units: about 0.5 m across, 0.4 m along the bedding.
  float wx = 0.07;
  float wy = 0.7 / h;
  float ex = min(fx, 1.0 - fx) / wx;
  float ey = min(fy, 1.0 - fy) / wy;
  // Not every joint is open: some upright joints and most bedding breaks stay closed.
  float openX = step(0.3, kHash(vec2(floor(x + 0.5), floor(sp.y / 40.0))));
  float openY = step(0.45, kHash(vec2(cx, floor(y + 0.5) + 31.0)));
  float crack = max((1.0 - smoothstep(0.4, 1.2, ex)) * openX, (1.0 - smoothstep(0.4, 1.2, ey * 1.3)) * openY);
  return vec2(crack, kHash(vec2(cx, cy)) - 0.5);
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec3 n = normalize(vKNorm);
  float u = abs(n.x) > abs(n.z) ? vKPos.z : vKPos.x;
  // Walls use (horizontal, height); flat tops use the ground plane so the grass isn't striped.
  vec2 sp = n.y > 0.6 ? vKPos.xz : vec2(u, vKPos.y);
  // Walls blend the two side projections, so diagonal faces don't smear into vertical streaks.
  float bwR = smoothstep(0.3, 0.7, abs(n.x) / (abs(n.x) + abs(n.z) + 1e-4));
  // Low quality keeps one projection: half the pattern work on phones.
  vec4 rk = (n.y > 0.6 || uRockBlend < 0.5) ? kRock(sp) : mix(kRock(vec2(vKPos.x, vKPos.y)), kRock(vec2(vKPos.z, vKPos.y)), bwR);
  float streak = rk.x;
  float strata = rk.y;
  // Fine grain fades before it reaches pixel size, or it sparkles on grazing walls.
  float grain = mix(rk.z, 0.5, smoothstep(0.25, 0.9, length(fwidth(sp * 2.2))));
  vec3 rock = mix(uRockDark, uRockLit, clamp(0.2 + 0.75 * streak, 0.0, 1.0));
  // Strata only faintly: the references read as vertical columns, not a layer cake.
  rock *= 0.95 + 0.07 * strata;
  rock *= 0.88 + 0.22 * grain;
  // The texture carries the real stone detail: joints, chips, streaks. 48 m a tile.
  vec3 tx = (n.y > 0.6 || uRockBlend < 0.5) ? texture2D(uRockTex, sp / 48.0).rgb : mix(texture2D(uRockTex, vec2(vKPos.x, vKPos.y) / 48.0).rgb, texture2D(uRockTex, vec2(vKPos.z, vKPos.y) / 48.0).rgb, bwR);
  float txL = dot(tx, vec3(0.3, 0.55, 0.15));
  rock *= mix(vec3(1.0), tx / vec3(0.78, 0.68, 0.5), 0.85);
  // Dark water stains running down from the rim.
  float stain = smoothstep(0.5, 0.78, rk.w);
  rock = mix(rock, rock * vec3(0.48, 0.5, 0.5), stain * 0.7);
  // Vegetation: summit, upward ledges, shrubs hanging below the rim, clumps on the faces.
  float topDist = vInfo.x;
  float up = smoothstep(0.55, 0.85, n.y);
  // Blend the two wall projections so patches stay soft where the dominant axis flips.
  vec2 spX = vec2(vKPos.z, vKPos.y);
  vec2 spZ = vec2(vKPos.x, vKPos.y);
  float bw = smoothstep(0.25, 0.75, abs(n.x) / (abs(n.x) + abs(n.z) + 1e-4));
  up = smoothstep(0.5, 0.9, n.y + (kNoise(sp * 0.06) - 0.5) * 0.3);
  float hangN = mix(kFbm(spZ * vec2(0.03, 0.018) + 3.0), kFbm(spX * vec2(0.03, 0.018) + 3.0), bw);
  float hang = smoothstep(130.0, 0.0, topDist) * smoothstep(0.36, 0.62, hangN);
  float clumpN = mix(kFbm(spZ * vec2(0.028, 0.02) + 9.0), kFbm(spX * vec2(0.028, 0.02) + 9.0), bw);
  float clumps = smoothstep(0.62, 0.84, clumpN) * smoothstep(-60.0, 260.0, vKPos.y);
  float cover = clamp(max(up, max(hang, clumps * 0.45)), 0.0, 1.0);
  // The fine octave fades as it nears pixel size, so grass doesn't dither.
  float fwL = length(fwidth(sp * 3.7));
  float leaf = kNoise(sp * 0.9 + 5.0) * 0.5 + mix(kNoise(sp * 3.7), 0.5, smoothstep(0.25, 0.8, fwL)) * 0.5;
  // Leaf speckle only up close: further out it is smaller than a pixel and shimmers.
  leaf = mix(0.5, leaf, 1.0 - smoothstep(200.0, 1400.0, length(vViewPosition)));
  vec3 green = mix(uGreenDark, uGreenLit, clamp(kFbm(sp * 0.02 + 1.3) * 1.2 - 0.1 + leaf * 0.25, 0.0, 1.0));
  green *= 0.7 + 0.5 * leaf;
  vec3 col = mix(rock, green, cover);
  // Fissures (baked) and the cloud sea's shade low down.
  col *= mix(0.34, 1.0, vInfo.y);
  col *= mix(0.42, 1.0, smoothstep(-120.0, 420.0, vKPos.y));
  diffuseColor.rgb = col;
  // Bedding joints every few metres and blocky vertical cracks between them.
  float near = 1.0 - smoothstep(80.0, 520.0, length(vViewPosition));
  float cy = sp.y / 6.5 + kNoise(vec2(sp.x * 0.02, sp.y * 0.01)) * 1.5;
  float course = floor(cy);
  float joint = smoothstep(0.9, 1.0, fract(cy)) * kNoise(vec2(sp.x * 0.05, course)) * near;
  float block = kNoise(vec2(sp.x * 0.12 + course * 7.3, course * 1.7));
  float vcrack = smoothstep(0.9, 0.98, kNoise(vec2(sp.x * 0.35, course * 3.1))) * near;
  // Large blocks, both wall projections blended like the colour; fade once a crack is under a pixel.
  vec2 bk = (n.y > 0.6) ? vec2(0.0) : (uRockBlend < 0.5 ? kBlocks(sp) : mix(kBlocks(spZ), kBlocks(spX), bwR));
  float bfade = 1.0 - smoothstep(0.04, 0.11, length(fwidth(sp / 12.0)));
  float bcrack = bk.x * bfade * (1.0 - cover);
  rock *= 1.0 + bk.y * 0.26 * (1.0 - cover);
  rock *= 1.0 - 0.5 * bcrack;
  float rockH = (txL - 0.65) * 1.0 + strata * 0.2 + grain * 0.15 + block * 0.5 - joint * 0.3 - vcrack * 0.25 - stain * 0.2;
  col = mix(rock, green, cover) * mix(0.34, 1.0, vInfo.y) * mix(0.42, 1.0, smoothstep(-120.0, 420.0, vKPos.y));
  diffuseColor.rgb = col;
  // Grass bumps gently: its fine speckle aliased into blocky pixel noise in the lighting.
  kHeight = mix(rockH, leaf * 0.35, cover);
}`,
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
{
  // Shade sides: cool sky light from above, warm bounce from below, and dark crevices,
  // so walls turned from the sun read as shadow instead of a flat wash.
  float skyFace = 0.5 + 0.5 * normalize(vKNorm).y;
  vec3 amb = mix(vec3(0.95, 0.78, 0.62), vec3(0.6, 0.72, 1.0), skyFace);
  // Cooler, deeper shade, so sunlit faces glow warm against it as in the references.
  reflectedLight.indirectDiffuse *= amb * mix(0.34, 0.95, vInfo.y);
}`,
      )
      .replace(
        '#include <fog_fragment>',
        `{
  // The cloud sea swallows the foot of every pillar.
  // A tall, ragged blend so the foot fades into the sea without a hard line.
  float mist = smoothstep(330.0 + 160.0 * kFbm(vKPos.xz * 0.006 + vKPos.y * 0.004), -140.0, vKPos.y);
  vec3 mc = mix(uCloudShade, uCloudLit, 0.35 + 0.4 * smoothstep(-40.0, 360.0, vKPos.y));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, mc, mist * mist * 0.95);
}
#include <fog_fragment>`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  // Walls shade by their flat faces, not smoothed normals, so the blocks read as cut planes
  // with hard edges instead of melted, rounded flutes.
  vec3 faceN = normalize(cross(dFdx(-vViewPosition), dFdy(-vViewPosition)));
  if (dot(faceN, normal) < 0.0) faceN = -faceN;
  float wall = 1.0 - smoothstep(0.55, 0.8, normalize(vKNorm).y);
  // Not on the small up-facing steps between courses: lit by the sky they striped the walls blue.
  float faceUp = abs(dot(faceN, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)));
  normal = normalize(mix(normal, faceN, 0.75 * wall * (1.0 - smoothstep(0.25, 0.5, faceUp))));
  float fade = 1.0 - smoothstep(300.0, 2500.0, length(vViewPosition));
  if (fade > 0.0) normal = kBump(-vViewPosition, normal, kHeight, 1.6 * fade);
}`,
      );
  };
  pillarMat = mat;
  return mat;
}

/** Hash of an integer band index into [0, 1). */
function bandHash(k: number, seed: number) {
  let h = (k * 374761393 + seed * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function createPillar(spec: PillarSpec): Pillar {
  const { x, z, top, radius, seed } = spec;
  const lean = spec.lean ?? 0;
  const height = top - BASE_Y;
  const detail = spec.detail ?? 1;
  const rows = Math.round(Math.max(40, Math.min(150, Math.round(height / 7))) * detail);
  // Columns of whole segments, so every joint lands on a vertex and stays a sharp slot.
  const cols = 7 + (seed % 6);
  const radial = cols * Math.max(4, Math.round(8 * detail));
  const leanDir = seed * 2.399;
  const leanX = Math.cos(leanDir) * lean * radius;
  const leanZ = Math.sin(leanDir) * lean * radius;

  // Big lumps of the outline that drift as the column rises: blocky, not round.
  const outline = (a: number, y = top) => {
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const big = fbm2(ca * 1.3 + seed * 3.7 + y * 0.0011, sa * 1.3 - seed + y * 0.0007, 3, seed) - 0.5;
    const mid = noise2(ca * 3.2 + seed + y * 0.002, sa * 3.2 + y * 0.0013, seed + 11) - 0.5;
    return Math.max(0.5, 1 + 0.5 * big + 0.12 * mid);
  };
  // Columnar jointing: the wall is a ring of upright slabs, each standing proud or set back,
  // with flat faces and sharp, cracked joints between them. Slabs shift every few courses,
  // so the face reads as stacked blocks rather than one smooth drum.
  const colPhase = Math.round(bandHash(seed, 91) * radial) / radial;
  const courseH = 22 + (seed % 7) * 5;
  const column = (a: number, y: number) => {
    const u = (a / (Math.PI * 2)) * cols + colPhase * cols;
    const ci = Math.floor(u);
    const f = u - ci;
    const slab = (c: number) => {
      const cc = ((c % cols) + cols) % cols;
      // Each column is a stack of blocks with bedding breaks at heights of its own, each block
      // standing a little proud of or set back from the one below.
      const ch = courseH * (0.7 + 0.9 * bandHash(cc, seed + 17));
      const course = Math.floor((y + bandHash(cc, seed + 19) * ch) / ch);
      return (bandHash(cc, seed + 7) - 0.5) * 0.26 + (bandHash(cc * 31 + course, seed + 13) - 0.5) * 0.07;
    };
    const here = slab(ci);
    const next = slab(ci + 1);
    // Flat face, then a quick step into the neighbour at the joint.
    // The temple's flat summit keeps a calmer rim, so its terraces sit on rock.
    const amp = spec.flat ? 0.3 : 1;
    const off = (here + (next - here) * smoothstep(0.86, 1.0, f)) * amp;
    const joint = 1 - smoothstep(0.0, 0.07, Math.min(f, 1 - f));
    // Flat faces: each column is a plane, not an arc, so the pillar is a jointed prism.
    const facet = 1 - (1 - Math.cos(Math.PI / cols) / Math.cos((f - 0.5) * (Math.PI * 2) / cols)) * amp;
    return { off, joint: joint * amp, facet };
  };
  // Each pillar has its own build: some taper to needles, some stay broad blocks, and the
  // cross-section is stretched so they are not all round.
  const taper = 0.1 + 0.5 * bandHash(seed, 57) * (spec.flat ? 0 : 1);
  const stretch = 1 + 0.35 * bandHash(seed, 63) * (spec.flat ? 0.3 : 1);
  const stretchDir = bandHash(seed, 71) * Math.PI;
  // Vertical fissures between columnar blocks.
  const fissure = (a: number, y: number) => {
    const g = noise2(a * radial * 0.16 + seed, y * 0.0028, seed + 3);
    const g2 = noise2(a * radial * 0.43 + seed * 2, y * 0.006, seed + 5);
    return Math.max(smoothstep(0.55, 0.85, g), smoothstep(0.7, 0.92, g2) * 0.6);
  };
  // Layered ledges: each stratum is a little wider or narrower than the one above.
  const band = (y: number) => {
    const bh = 34 + (seed % 5) * 6;
    // Each pillar has its own phase, so ledges on neighbours do not line up at the same heights.
    const f = (y + (seed % 97) * 7.3) / bh;
    const k = Math.floor(f);
    const a = (bandHash(k, seed) - 0.5) * 0.06;
    const b = (bandHash(k - 1, seed) - 0.5) * 0.06;
    return 1 + b + (a - b) * smoothstep(0, 0.1, f - k);
  };
  // Necks and bulges along the height, and a wide, buttressed foot in the clouds.
  const girth = (y: number) => {
    const t = (y - BASE_Y) / height;
    const neck = 1 + 0.16 * (noise2(y * 0.0035 + seed * 1.7, seed, seed + 21) - 0.5) * 2;
    return neck * (1 + 0.2 * Math.pow(1 - t, 3)) * (1.08 - 0.08 * t) * (1 + taper * 0.5 - taper * t);
  };
  const round = Math.min(16, radius * 0.12);
  // Per-row values are cached (one row of vertices shares y), and the last fissure and joint
  // are kept for the vertex's shade: building pillars is most of the loading time on phones.
  let rowY = NaN;
  let rowGirth = 1;
  let rowBand = 1;
  let lastFissure = 0;
  let lastJoint = 0;
  const radiusAtY = (a: number, y: number) => {
    if (y !== rowY) {
      rowY = y;
      rowGirth = girth(y);
      rowBand = band(y);
    }
    const col = column(a, y);
    const fis = fissure(a, y);
    lastFissure = fis;
    lastJoint = col.joint;
    const ell = 1 + (stretch - 1) * Math.cos(2 * (a - stretchDir));
    // Ledges break off column by column instead of ringing the whole pillar like a layer cake.
    const ci = Math.floor((a / (Math.PI * 2)) * cols + colPhase * cols);
    const ledge = 1 + (rowBand - 1) * (bandHash(((ci % cols) + cols) % cols, seed + 29) > 0.45 ? 1 : 0.15);
    let r = radius * outline(a, y) * ell * rowGirth * ledge * (1 + col.off) * (1 - 0.08 * fis) * (1 - 0.14 * col.joint) * col.facet;
    // Rounded shoulder into the summit.
    const d = (y - (top - round)) / round;
    if (d > 0) r -= round * (1 - Math.sqrt(Math.max(0, 1 - d * d)));
    return r;
  };
  const leanAt = (y: number) => {
    const t = (y - BASE_Y) / height;
    return t * t;
  };
  const mound = (r01: number, lx: number, lz: number) => {
    if (spec.flat) return 0;
    return radius * 0.09 * (1 - r01 * r01) + (fbm2(lx * 0.012 + seed, lz * 0.012, 3, seed + 7) - 0.5) * radius * 0.08 * (1 - Math.pow(r01, 3));
  };

  const pos: number[] = [];
  const info: number[] = [];
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    // Rows bunch up near the top so the shoulder is smooth.
    const tt = 1 - Math.pow(1 - t, 1.25);
    const y = BASE_Y + tt * height;
    const lt = leanAt(y);
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const r = radiusAtY(a, y);
      pos.push(Math.cos(a) * r + leanX * lt, y, Math.sin(a) * r + leanZ * lt);
      info.push(top - y, 1 - Math.max(lastFissure * 0.75, lastJoint * 0.8));
    }
  }
  // Summit plateau: rings from the rim inward.
  const capRings = Math.max(5, Math.round(radius / 22));
  const rimStart = rows * radial;
  const topRow = pos.slice(rimStart * 3);
  for (let k = 1; k <= capRings; k++) {
    const r01 = 1 - k / capRings;
    for (let j = 0; j < radial; j++) {
      const lx = (topRow[j * 3] - leanX) * r01 + leanX;
      const lz = (topRow[j * 3 + 2] - leanZ) * r01 + leanZ;
      const h = mound(r01, lx, lz);
      pos.push(lx, top + h, lz);
      info.push(-h, 1);
    }
  }
  // Wall rows and summit rings are one grid of vertices, so a coarser mesh is the same grid
  // with rows and columns skipped (always keeping the rim and the centre).
  const grid = (step: number) => {
    const rs: number[] = [];
    for (let i = 0; i < rows; i += step) rs.push(i);
    for (let k = 0; k < capRings; k += step) rs.push(rows + k);
    rs.push(rows + capRings);
    const idx: number[] = [];
    for (let i = 0; i + 1 < rs.length; i++) {
      const lo = rs[i] * radial;
      const hi = rs[i + 1] * radial;
      for (let j = 0; j < radial; j += step) {
        const n = j + step >= radial ? 0 : j + step;
        idx.push(lo + j, hi + j, lo + n, lo + n, hi + j, hi + n);
      }
    }
    return idx;
  };
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 2));
  geo.setIndex(grid(1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const lods = [2, 4].map((step) => {
    const g = new THREE.BufferGeometry();
    g.attributes = geo.attributes;
    g.boundingSphere = geo.boundingSphere;
    g.setIndex(grid(step));
    return g;
  });
  const mesh = new THREE.Mesh(geo, getPillarMaterial());
  mesh.position.set(x, 0, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const topAt = (px: number, pz: number) => {
    const lx = px - x - leanX;
    const lz = pz - z - leanZ;
    let a = Math.atan2(lz, lx);
    if (a < 0) a += Math.PI * 2;
    const rr = radiusAtY(a, top - 0.01) * 0.97;
    const r01 = Math.hypot(lx, lz) / rr;
    if (r01 > 1) return -Infinity;
    return top + mound(r01, lx + leanX, lz + leanZ);
  };
  // Collision: a slightly conservative radius around the leaning axis.
  const minOutline = 0.6;
  const peak: Peak = {
    x: x + leanX * 0.5,
    z: z + leanZ * 0.5,
    top,
    radius,
    radiusAt(y: number) {
      if (y > top) return 0;
      const t = Math.max(0, (y - BASE_Y) / height);
      return radius * minOutline * (1 + 0.45 * Math.pow(1 - t, 3)) + radius * Math.abs(lean) * 0.5;
    },
    summitAt(px: number, pz: number) {
      // Asked for every pillar several times a frame, so rule out the far ones cheaply.
      const reach = radius * (2.2 + Math.abs(lean));
      if (Math.abs(px - x) > reach || Math.abs(pz - z) > reach) return -Infinity;
      return topAt(px, pz);
    },
  };
  const wallPoint = (a: number, y: number) => {
    const lt = leanAt(y);
    const r = radiusAtY(a, y);
    return new THREE.Vector3(x + Math.cos(a) * r + leanX * lt, y, z + Math.sin(a) * r + leanZ * lt);
  };
  return { spec, mesh, lods, peak, topAt, rimRadius: (a: number) => radiusAtY(a, top - 0.01), wallPoint };
}

/** Random points on a pillar's summit, away from the rim. */
export function scatterOnPillar(p: Pillar, spacing: number, seed: number, keepOut?: (x: number, z: number) => boolean): THREE.Vector3[] {
  const rand = mulberry32(seed);
  const r = p.spec.radius;
  const count = Math.round((Math.PI * r * r) / (spacing * spacing));
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2;
    const d = Math.sqrt(rand()) * 1.05;
    const lean = p.spec.lean ?? 0;
    const lx = Math.cos(p.spec.seed * 2.399) * lean * r;
    const lz = Math.sin(p.spec.seed * 2.399) * lean * r;
    const px = p.spec.x + lx + Math.cos(a) * p.rimRadius(a) * d;
    const pz = p.spec.z + lz + Math.sin(a) * p.rimRadius(a) * d;
    if (keepOut && keepOut(px, pz)) continue;
    const y = p.topAt(px, pz);
    if (y > -Infinity) out.push(new THREE.Vector3(px, y - 0.5, pz));
  }
  return out;
}

/** Shrubs and small trees clinging to the upper cliff faces and ledges. */
export function cliffSpots(p: Pillar, seed: number): THREE.Vector3[] {
  const rand = mulberry32(seed);
  const r = p.spec.radius;
  const n = Math.round(r * 0.9);
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2;
    // Mostly just under the rim, thinning out further down.
    const drop = 6 + Math.pow(rand(), 2.2) * Math.min(260, p.spec.top - 250);
    const y = p.spec.top - drop;
    const w = p.wallPoint(a, y);
    // Tuck the trunk into the rock so the crown leans out from the face.
    w.x -= Math.cos(a) * 2.5;
    w.z -= Math.sin(a) * 2.5;
    out.push(w);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Forest: instanced broadleaf clumps and conifers, chunked so whole   */
/* chunks are culled (and skipped in the shadow pass) when off-screen. */
/* ------------------------------------------------------------------ */

export interface TreeSpot {
  p: THREE.Vector3;
  s: number;
  conifer: boolean;
  /** Fixed foliage colour (courtyard blossom), instead of a random green. */
  color?: THREE.Color;
}

/** Level of detail 0 is for trees close by, 1 for a few hundred metres off, 2 for specks. */
function canopyGeometry(lod: number): THREE.BufferGeometry {
  // A clump of rounded blobs, with normals bent outward from the tree centre so it shades
  // like one soft crown; vertex colour darkens the underside (ambient occlusion).
  const parts: THREE.BufferGeometry[] = [];
  const blobs: [number, number, number, number][] = [
    [0, 9.5, 0, 5.2],
    [3.2, 7.6, 1.2, 3.8],
    [-2.8, 8.0, -1.6, 3.9],
    [0.6, 12.4, -0.8, 3.6],
    [-1.0, 7.2, 3.0, 3.4],
  ];
  if (lod === 2) {
    parts.push(new THREE.OctahedronGeometry(6.6, 0).scale(1, 0.95, 1).translate(0, 9, 0));
    parts.push(new THREE.OctahedronGeometry(5.2, 0).rotateY(0.8).translate(0, 10.6, 0));
  } else {
    for (const [bx, by, bz, br] of blobs) {
      // The coarse blobs are a touch bigger, so a tree keeps its size when it switches.
      const g = lod ? new THREE.IcosahedronGeometry(br * 1.12, 0) : new THREE.IcosahedronGeometry(br, 1);
      g.translate(bx, by, bz);
      parts.push(g);
    }
  }
  if (lod === 0) parts.push(new THREE.CylinderGeometry(0.45, 0.8, 7, 5, 1, true).translate(0, 3.5, 0));
  const merged = mergeGeos(parts);
  bendNormals(merged, new THREE.Vector3(0, 9, 0), 0.65, 4, 15);
  return merged;
}

function coniferGeometry(lod: number): THREE.BufferGeometry {
  const parts = lod === 2 ? [new THREE.ConeGeometry(4.2, 15.5, 5, 1, true).translate(0, 10.8, 0)] : lod === 1 ? [
    new THREE.ConeGeometry(4.6, 9, 6, 1, true).translate(0, 7.5, 0),
    new THREE.ConeGeometry(3.6, 8, 6, 1, true).translate(0, 11.5, 0),
    new THREE.ConeGeometry(2.4, 6, 5, 1, true).translate(0, 15.5, 0),
  ] : [
    new THREE.ConeGeometry(4.6, 9, 8, 1, true).translate(0, 7.5, 0),
    new THREE.ConeGeometry(3.6, 8, 8, 1, true).translate(0, 11.5, 0),
    new THREE.ConeGeometry(2.4, 6, 7, 1, true).translate(0, 15.5, 0),
    new THREE.CylinderGeometry(0.35, 0.6, 5, 5, 1, true).translate(0, 2.5, 0),
  ];
  const merged = mergeGeos(parts);
  bendNormals(merged, new THREE.Vector3(0, 9, 0), 0.4, 3, 18);
  return merged;
}

function mergeGeos(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  let off = 0;
  for (const g of parts) {
    const gi = g.index ? g : g;
    const p = gi.getAttribute('position');
    const n = gi.getAttribute('normal');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
    }
    if (gi.index) for (let i = 0; i < gi.index.count; i++) idx.push(gi.index.getX(i) + off);
    else for (let i = 0; i < p.count; i++) idx.push(i + off);
    off += p.count;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

/** Blend normals toward the direction from a centre point, and bake an AO ramp in colour. */
function bendNormals(g: THREE.BufferGeometry, c: THREE.Vector3, amount: number, aoLow: number, aoHigh: number) {
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  const col: number[] = [];
  const v = new THREE.Vector3();
  const nn = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.set(p.getX(i), p.getY(i), p.getZ(i)).sub(c).normalize();
    nn.set(n.getX(i), n.getY(i), n.getZ(i)).lerp(v, amount).normalize();
    n.setXYZ(i, nn.x, nn.y, nn.z);
    const ao = 0.35 + 0.65 * smoothstep(aoLow, aoHigh, p.getY(i));
    col.push(ao, ao, ao);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
}

let foliageMat: THREE.MeshStandardMaterial | null = null;
/**
 * Where the camera looks: foliage near the camera, and on the line from it to this point, dissolves
 * (dithered), so a landing beside a tree, or a low pass over a forest, never fills the view with leaves.
 * main.ts sets it to the mech each frame.
 */
export const foliageClear = { uClearTo: { value: new THREE.Vector3(0, -1e5, 0) } };

function getFoliageMaterial() {
  if (foliageMat) return foliageMat;
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uClearTo = foliageClear.uClearTo;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vFPos;\nuniform vec3 uClearTo;\nfloat fLeaf;\n${KARST_NOISE_GLSL}`)
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
  {
    // Gone within 9 m of the camera and within 4 m (narrowing to 2 at the mech) of the line to the
    // mech, fully back 1.5 m further out; a screen-space dither fades between.
    vec3 ab = uClearTo - cameraPosition;
    float t = clamp(dot(vFPos - cameraPosition, ab) / max(dot(ab, ab), 1e-3), 0.0, 1.0);
    float r = mix(4.0, 2.0, t);
    float keep = min(smoothstep(r, r + 1.5, length(cameraPosition + ab * t - vFPos)), smoothstep(9.0, 10.5, distance(vFPos, cameraPosition)));
    float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (dither >= keep) discard;
  }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  fLeaf = kNoise(vFPos.xz * 0.9 + vFPos.y * 0.7) * 0.6 + kNoise(vFPos.xy * 2.1 + vFPos.z) * 0.4;
  diffuseColor.rgb *= 0.72 + 0.5 * fLeaf;`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
  {
    float fade = 1.0 - smoothstep(150.0, 900.0, length(vViewPosition));
    if (fade > 0.0) normal = kBump(-vViewPosition, normal, fLeaf, 2.5 * fade);
  }`,
      );
  };
  foliageMat = mat;
  return mat;
}

export interface Forest {
  group: THREE.Group;
  /** Hide chunks far from the camera. */
  update(camera: THREE.Camera): void;
  /** How many trees to draw (0 to 1), and how far the detailed ones reach (1 = High). */
  setDetail(density: number, lod: number): void;
}

export function createForest(spots: TreeSpot[], seed: number, chunk = 500, viewDist = 6500): Forest {
  const rand = mulberry32(seed);
  const group = new THREE.Group();
  const broad = [0, 1, 2].map(canopyGeometry);
  const conifer = [0, 1, 2].map(coniferGeometry);
  let lodScale = 1;
  const mat = getFoliageMaterial();
  const buckets = new Map<string, TreeSpot[]>();
  for (const s of spots) {
    const key = `${Math.floor(s.p.x / chunk)},${Math.floor(s.p.z / chunk)}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = []));
    b.push(s);
  }
  const chunks: { mesh: THREE.InstancedMesh; geos: THREE.BufferGeometry[]; center: THREE.Vector3; total: number }[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const sc = new THREE.Vector3();
  const c = new THREE.Color();
  const broadLit = new THREE.Color('#93b83a');
  const broadDark = new THREE.Color('#2f5a1f');
  const broadMid = new THREE.Color('#5f9433');
  const pineLit = new THREE.Color('#3f7c3c');
  const pineDark = new THREE.Color('#183b22');
  const autumn = new THREE.Color('#c4a24a');
  for (const list of buckets.values()) {
    for (const kind of [false, true]) {
      const items = list.filter((s) => s.conifer === kind);
      if (!items.length) continue;
      // Shuffle so that lowering density drops trees evenly.
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
      }
      const mesh = new THREE.InstancedMesh((kind ? conifer : broad)[0], mat, items.length);
      const center = new THREE.Vector3();
      items.forEach((t, i) => {
        e.set((rand() - 0.5) * 0.18, rand() * Math.PI * 2, (rand() - 0.5) * 0.18);
        q.setFromEuler(e);
        sc.set(t.s * (0.85 + rand() * 0.3), t.s * (0.8 + rand() * 0.45), t.s * (0.85 + rand() * 0.3));
        m.compose(t.p, q, sc);
        mesh.setMatrixAt(i, m);
        if (kind) c.copy(pineDark).lerp(pineLit, rand());
        else {
          const k = rand();
          c.copy(k < 0.5 ? broadDark : broadMid).lerp(k < 0.5 ? broadMid : broadLit, rand());
          if (rand() < 0.06) c.lerp(autumn, 0.6);
        }
        if (t.color) c.copy(t.color);
        mesh.setColorAt(i, c);
        center.add(t.p);
      });
      center.multiplyScalar(1 / items.length);
      mesh.computeBoundingSphere();
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      chunks.push({ mesh, geos: kind ? conifer : broad, center, total: items.length });
    }
  }
  return {
    group,
    update(camera) {
      for (const ch of chunks) {
        const d = ch.center.distanceTo(camera.position);
        ch.mesh.visible = d < viewDist;
        ch.mesh.geometry = ch.geos[d < 900 * lodScale ? 0 : d < 2200 * lodScale ? 1 : 2];
      }
    },
    setDetail(density, lod) {
      lodScale = lod;
      for (const ch of chunks) ch.mesh.count = Math.max(1, Math.round(ch.total * density));
    },
  };
}
