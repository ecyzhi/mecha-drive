import * as THREE from 'three';
import { fbm2, noise2, smoothstep, mulberry32 } from '../core/noise';

export interface IslandSpec {
  x: number;
  y: number; // height of the grassy top's rim
  z: number;
  radius: number;
  depth: number; // how far the rocky root hangs below the rim
  seed: number;
  hills?: number; // multiplier for terrain relief on top
}

export interface Island extends IslandSpec {
  mesh: THREE.Mesh;
  /** World-space height of the top surface at (x, z), or -Infinity if outside. */
  heightAt(x: number, z: number): number;
  /** Radius of the rim at a given angle (world units). */
  rimRadius(angle: number): number;
}

const GRASS_A = new THREE.Color('#4b7c3c');
const GRASS_B = new THREE.Color('#8bb050');
const MOSS = new THREE.Color('#6a7b46');
const ROCK_TOP = new THREE.Color('#b69b7b');
const ROCK_MID = new THREE.Color('#867162');
const ROCK_LOW = new THREE.Color('#464152');

let rockMaterial: THREE.MeshStandardMaterial | null = null;
export function getRockMaterial(): THREE.MeshStandardMaterial {
  if (!rockMaterial) {
    rockMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
    });
    rockMaterial.onBeforeCompile = (sh) => {
      sh.uniforms.uGrassA = { value: GRASS_A.clone() };
      sh.uniforms.uGrassB = { value: GRASS_B.clone() };
      sh.uniforms.uRockTop = { value: ROCK_TOP.clone() };
      sh.uniforms.uRockLow = { value: ROCK_LOW.clone() };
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
uniform vec3 uGrassA;
uniform vec3 uGrassB;
uniform vec3 uRockTop;
uniform vec3 uRockLow;
float iHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float iNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(iHash(i), iHash(i + vec2(1, 0)), u.x), mix(iHash(i + vec2(0, 1)), iHash(i + vec2(1, 1)), u.x), u.y);
}
float iFbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * iNoise(p); p = p * 2.05 + 9.2; a *= 0.5; } return s; }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
  vec3 wn = normalize(vWNorm);
  float topMask = smoothstep(0.32, 0.7, wn.y);
  // Grassy top: rich multi-scale meadow noise & subtle cliff-edge moss.
  float grassVar = iFbm(vWPos.xz * 0.025);
  float grassDetail = iNoise(vWPos.xz * 0.35);
  vec3 grassCol = mix(uGrassA, uGrassB, clamp(grassVar * 1.15, 0.0, 1.0)) * (0.88 + 0.24 * grassDetail);
  grassCol = mix(grassCol, diffuseColor.rgb, 0.25);

  // Rocky underside: horizontal geological strata + vertical weathering fissures.
  float gu = abs(wn.x) > abs(wn.z) ? vWPos.z : vWPos.x;
  float strata = sin(vWPos.y * 0.16 + iFbm(vec2(gu * 0.02, vWPos.y * 0.015)) * 5.0) * 0.5 + 0.5;
  float fissure = iFbm(vec2(gu * 0.055, vWPos.y * 0.008));
  float grain = iNoise(vec2(gu * 0.75, vWPos.y * 0.75)) * 0.6 + iNoise(vec2(gu * 2.6, vWPos.y * 2.6)) * 0.4;
  vec3 rockCol = diffuseColor.rgb;
  rockCol = mix(rockCol * 0.78, rockCol * 1.14, strata * 0.65 + fissure * 0.35);
  rockCol *= 0.85 + 0.26 * grain;
  // Moss clinging to upper rocky ledges.
  float ledgeMoss = smoothstep(0.05, 0.42, wn.y) * smoothstep(0.45, 0.65, grassVar);
  rockCol = mix(rockCol, uGrassA * 0.85, ledgeMoss * 0.65);

  diffuseColor.rgb = mix(rockCol, grassCol, topMask);`,
        );
    };
  }
  return rockMaterial;
}

export function buildIsland(spec: IslandSpec): Island {
  const { radius, depth, seed } = spec;
  const hills = spec.hills ?? 1;
  const segs = Math.max(40, Math.round(radius / 5.5));
  const rings = Math.max(10, Math.round(radius / 22));
  const bottomRings = 16;

  const edgeNoise = (a: number) =>
    1 + 0.28 * (fbm2(Math.cos(a) * 1.6 + seed * 3.1, Math.sin(a) * 1.6 + seed, 3, seed) - 0.5) * 2;
  const rimRadius = (a: number) => radius * edgeNoise(a);

  const localHeight = (lx: number, lz: number, r01: number) => {
    const n = fbm2(lx * 0.006 + seed, lz * 0.006 - seed, 4, seed + 5);
    const relief = (n - 0.42) * radius * 0.22 * hills;
    const dome = (1 - r01 * r01) * radius * 0.05;
    const lip = -smoothstep(0.82, 1.0, r01) * radius * 0.05;
    return Math.max(relief, -radius * 0.03) * (1 - Math.pow(r01, 4)) + dome + lip;
  };

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const col = new THREE.Color();

  // --- Top surface (polar grid) ---
  for (let i = 0; i <= rings; i++) {
    const r01 = i / rings;
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      const R = rimRadius(a) * r01;
      const lx = Math.cos(a) * R;
      const lz = Math.sin(a) * R;
      const ly = localHeight(lx, lz, r01);
      positions.push(lx, ly, lz);
      const g = noise2(lx * 0.02 + seed, lz * 0.02, seed);
      col.copy(GRASS_A).lerp(GRASS_B, g * 0.8 + (ly / (radius * 0.2)) * 0.3);
      col.lerp(MOSS, smoothstep(0.75, 1.0, r01) * 0.8);
      colors.push(col.r, col.g, col.b);
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j;
      const b = i * segs + ((j + 1) % segs);
      const c = (i + 1) * segs + j;
      const d = (i + 1) * segs + ((j + 1) % segs);
      indices.push(a, b, c, b, d, c);
    }
  }

  // --- Rocky underside: tiered stratified cliff crags tapering to a spire tip ---
  const bottomStart = positions.length / 3;
  for (let k = 0; k <= bottomRings; k++) {
    const s = k / bottomRings;
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      const jag = 0.72 + 0.54 * noise2(a * 3.4 + seed, s * 5.2, seed + 9);
      const shelf = 1 + 0.09 * Math.sin(s * Math.PI * 7 + seed);
      const shrink = Math.pow(1 - s, 0.82) * (k === 0 ? 1 : (0.96 * jag + 0.04) * shelf);
      const R = rimRadius(a) * Math.max(shrink, 0.02);
      const lx = Math.cos(a) * R + Math.sin(s * 3 + seed) * radius * 0.06 * s;
      const lz = Math.sin(a) * R;
      const rimY = localHeight(Math.cos(a) * rimRadius(a), Math.sin(a) * rimRadius(a), 1);
      const ly = rimY - radius * 0.05 * Math.min(1, k) - depth * Math.pow(s, 1.2) * (0.74 + 0.48 * jag);
      positions.push(lx, ly, lz);
      const strata = 0.5 + 0.5 * Math.sin(ly * 0.09 + noise2(a * 4, ly * 0.01, seed) * 3);
      col.copy(ROCK_TOP).lerp(ROCK_MID, smoothstep(0, 0.45, s)).lerp(ROCK_LOW, smoothstep(0.35, 1, s));
      col.multiplyScalar(0.84 + strata * 0.22);
      if (k === 0) col.lerp(MOSS, 0.6);
      colors.push(col.r, col.g, col.b);
    }
  }
  const topRim = rings * segs;
  for (let j = 0; j < segs; j++) {
    const a = topRim + j;
    const b = topRim + ((j + 1) % segs);
    const c = bottomStart + j;
    const d = bottomStart + ((j + 1) % segs);
    indices.push(a, b, c, b, d, c);
  }
  for (let k = 0; k < bottomRings; k++) {
    for (let j = 0; j < segs; j++) {
      const a = bottomStart + k * segs + j;
      const b = bottomStart + k * segs + ((j + 1) % segs);
      const c = bottomStart + (k + 1) * segs + j;
      const d = bottomStart + (k + 1) * segs + ((j + 1) % segs);
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, getRockMaterial());
  mesh.position.set(spec.x, spec.y, spec.z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  return {
    ...spec,
    mesh,
    rimRadius,
    heightAt(x: number, z: number) {
      const lx = x - spec.x;
      const lz = z - spec.z;
      const a = Math.atan2(lz, lx);
      const rr = rimRadius(a < 0 ? a + Math.PI * 2 : a);
      const r01 = Math.hypot(lx, lz) / rr;
      if (r01 > 1) return -Infinity;
      return spec.y + localHeight(lx, lz, r01);
    },
  };
}

/** Random points on an island's top, inside a fraction of its radius. */
export function scatterOnIsland(island: Island, count: number, maxR: number, seed: number): THREE.Vector3[] {
  const rand = mulberry32(seed);
  const out: THREE.Vector3[] = [];
  let tries = 0;
  while (out.length < count && tries < count * 6) {
    tries++;
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * maxR;
    const x = island.x + Math.cos(a) * island.rimRadius(a) * r;
    const z = island.z + Math.sin(a) * island.rimRadius(a) * r;
    const y = island.heightAt(x, z);
    if (y > -Infinity) out.push(new THREE.Vector3(x, y, z));
  }
  return out;
}
