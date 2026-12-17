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

const GRASS_A = new THREE.Color('#4c8a34');
const GRASS_B = new THREE.Color('#9dc455');
const MOSS = new THREE.Color('#5f8240');
const ROCK_TOP = new THREE.Color('#a98e6c');
const ROCK_MID = new THREE.Color('#7c6859');
const ROCK_LOW = new THREE.Color('#484354');

let rockMaterial: THREE.MeshStandardMaterial | null = null;
export function getRockMaterial(): THREE.MeshStandardMaterial {
  if (!rockMaterial) {
    rockMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0.0,
      flatShading: true,
    });
    // Per-pixel grass/rock mottling and strata so the flat-shaded islands don't look like plain facets.
    rockMaterial.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSurfPos;\nvarying vec3 vSurfN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurfPos = position;\nvSurfN = normal;');
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vSurfPos;
varying vec3 vSurfN;
float surfHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float surfNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(surfHash(i), surfHash(i + vec2(1.0, 0.0)), f.x), mix(surfHash(i + vec2(0.0, 1.0)), surfHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{
  vec2 sp = abs(vSurfN.y) > 0.55 ? vSurfPos.xz : vec2(atan(vSurfPos.z, vSurfPos.x) * 30.0, vSurfPos.y);
  float sn1 = surfNoise(sp * 0.35);
  float sn2 = surfNoise(sp * 1.6 + 7.3);
  float strata = 0.5 + 0.5 * sin(vSurfPos.y * 0.14 + sn1 * 3.0);
  float rock = 1.0 - smoothstep(0.45, 0.75, vSurfN.y);
  diffuseColor.rgb *= mix(0.9, 1.1, sn1) * mix(1.0, 0.88 + 0.2 * strata, rock * 0.7) * (1.0 + (sn2 - 0.5) * 0.12);
}`,
        );
    };
  }
  return rockMaterial;
}

export function buildIsland(spec: IslandSpec): Island {
  const { radius, depth, seed } = spec;
  const hills = spec.hills ?? 1;
  const segs = Math.max(28, Math.round(radius / 9));
  const rings = Math.max(8, Math.round(radius / 30));
  const bottomRings = 12;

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

  // --- Rocky underside: from the rim down to a craggy tip ---
  const bottomStart = positions.length / 3;
  for (let k = 0; k <= bottomRings; k++) {
    const s = k / bottomRings;
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      const jag = 0.75 + 0.5 * noise2(a * 3 + seed, s * 5, seed + 9);
      const shrink = Math.pow(1 - s, 0.85) * (k === 0 ? 1 : 0.97 * jag + 0.03);
      const R = rimRadius(a) * Math.max(shrink, 0.02);
      const lx = Math.cos(a) * R + Math.sin(s * 3 + seed) * radius * 0.06 * s;
      const lz = Math.sin(a) * R;
      const rimY = localHeight(Math.cos(a) * rimRadius(a), Math.sin(a) * rimRadius(a), 1);
      const ly = rimY - radius * 0.06 * Math.min(1, k) - depth * Math.pow(s, 1.25) * (0.75 + 0.5 * jag);
      positions.push(lx, ly, lz);
      const strata = 0.5 + 0.5 * Math.sin(ly * 0.09 + noise2(a * 4, ly * 0.01, seed) * 3);
      col.copy(ROCK_TOP).lerp(ROCK_MID, smoothstep(0, 0.45, s)).lerp(ROCK_LOW, smoothstep(0.35, 1, s));
      col.multiplyScalar(0.85 + strata * 0.2);
      if (k === 0) col.lerp(MOSS, 0.6);
      // Lush green vegetation clinging to the upper cliff faces.
      const green = smoothstep(0.42, 0.72, noise2(a * 5 + seed, s * 8, seed + 13));
      if (s < 0.4) col.lerp(GRASS_A, green * (1 - s / 0.4) * 0.85);
      colors.push(col.r, col.g, col.b);
    }
  }
  // stitch the top rim to the first underside ring, then the underside rings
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
