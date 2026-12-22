import * as THREE from 'three';
import { fbm2, mulberry32, noise2 } from '../core/noise';

/**
 * Mountain massifs: broad granite mountains rising out of the cloud sea beyond the flight
 * boundary, between the stone forest and the far ridge rings. Each is a heightfield of
 * ridged noise shaped into a cluster of peaks: pale, fractured granite on the steep faces,
 * dark pine forest on the shoulders and gentler slopes. All of them are one mesh and one
 * draw call, and they cast no shadows: they only ever stand far off in the haze.
 */

export interface MassifSpec {
  x: number;
  z: number;
  /** Footprint radius, metres. */
  radius: number;
  /** Height of the main summit above y = 0. */
  height: number;
  seed: number;
}

const BASE_Y = -260;
const ROCK_LIT = new THREE.Color('#cbbfa6');
const ROCK_DARK = new THREE.Color('#6d675d');
const FOREST = new THREE.Color('#34502c');
const FOREST_LIT = new THREE.Color('#58763a');

/** Ridged noise in [0, 1]: sharp crests, broad valleys. */
function ridged(x: number, z: number, seed: number, octaves = 5) {
  let sum = 0;
  let amp = 0.5;
  let f = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise2(x * f, z * f, seed + i * 17) * 2 - 1);
    sum += n * n * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}

function buildMassif(spec: MassifSpec, res: number): THREE.BufferGeometry {
  const { radius, height, seed } = spec;
  const rand = mulberry32(seed);
  // A few sub-peaks around the main summit, so each massif has its own skyline.
  const subs: { x: number; z: number; r: number; h: number }[] = [{ x: 0, z: 0, r: radius * 0.55, h: 1 }];
  const n = 3 + Math.floor(rand() * 3);
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2;
    const d = radius * (0.25 + rand() * 0.45);
    subs.push({ x: Math.cos(a) * d, z: Math.sin(a) * d, r: radius * (0.18 + rand() * 0.22), h: 0.45 + rand() * 0.45 });
  }
  const heightAt = (lx: number, lz: number) => {
    const r01 = Math.hypot(lx, lz) / radius;
    if (r01 >= 1) return BASE_Y;
    // Broad body of the mountain, falling to the cloud sea at the rim.
    let body = 0;
    for (const s of subs) {
      const d = Math.hypot(lx - s.x, lz - s.z) / s.r;
      body = Math.max(body, s.h * Math.exp(-d * 1.9));
    }
    const skirt = Math.pow(1 - r01, 1.4);
    const ridge = ridged(lx / 1400 + seed, lz / 1400, seed);
    // Steep granite crags: the ridges sharpen into spires near the summits.
    const crag = Math.pow(ridged(lx / 520 + seed * 2, lz / 520, seed + 40, 4), 2.5);
    const h = height * (0.72 * body + 0.12 * skirt) * (0.6 + 0.5 * ridge) + height * 0.3 * crag * body;
    return BASE_Y + (h - BASE_Y) * Math.min(1, (1 - r01) * 6);
  };
  const pos: number[] = [];
  const idx: number[] = [];
  const size = radius * 2;
  for (let j = 0; j <= res; j++) {
    for (let i = 0; i <= res; i++) {
      const lx = (i / res - 0.5) * size;
      const lz = (j / res - 0.5) * size;
      pos.push(lx + spec.x, heightAt(lx, lz), lz + spec.z);
    }
  }
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const a = j * (res + 1) + i;
      const b = a + 1;
      const c = a + res + 1;
      const d = c + 1;
      // Skip cells wholly outside the footprint: they would only be flat sheets in the clouds.
      if (pos[a * 3 + 1] <= BASE_Y && pos[b * 3 + 1] <= BASE_Y && pos[c * 3 + 1] <= BASE_Y && pos[d * 3 + 1] <= BASE_Y) continue;
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // Colour by slope and height: bare rock on steep faces and high crests, forest elsewhere.
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const col = new Float32Array(pos.length);
  const c = new THREE.Color();
  const rock = new THREE.Color();
  const forest = new THREE.Color();
  for (let v = 0; v < nrm.count; v++) {
    const x = pos[v * 3];
    const y = pos[v * 3 + 1];
    const z = pos[v * 3 + 2];
    const ny = nrm.getY(v);
    const streak = fbm2(x * 0.004, y * 0.0009 + z * 0.004, 3, seed + 5);
    rock.copy(ROCK_DARK).lerp(ROCK_LIT, THREE.MathUtils.clamp(0.25 + streak * 0.9, 0, 1));
    forest.copy(FOREST).lerp(FOREST_LIT, fbm2(x * 0.006, z * 0.006, 3, seed + 9));
    const patch = fbm2(x * 0.0025, z * 0.0025, 3, seed + 3);
    const h01 = (y - BASE_Y) / (spec.height - BASE_Y);
    const steep = THREE.MathUtils.smoothstep(ny + (patch - 0.5) * 0.35, 0.62, 0.86);
    const trees = steep * (1 - THREE.MathUtils.smoothstep(h01, 0.7, 0.95));
    c.copy(rock).lerp(forest, trees);
    col[v * 3] = c.r;
    col[v * 3 + 1] = c.g;
    col[v * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/** Massifs placed in a broken ring beyond the flight boundary. */
export function createMassifs(seed: number, detail = 1): { mesh: THREE.Mesh; specs: MassifSpec[] } {
  const rand = mulberry32(seed);
  const specs: MassifSpec[] = [];
  const count = 7;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    const d = 12000 + rand() * 2500;
    specs.push({ x: Math.cos(a) * d, z: Math.sin(a) * d, radius: 2400 + rand() * 1400, height: 3000 + rand() * 2200, seed: Math.floor(rand() * 1e6) });
  }
  const res = Math.round(150 * detail);
  const geos = specs.map((s) => buildMassif(s, res));
  // One geometry: index offsets shift per massif.
  const merged = new THREE.BufferGeometry();
  const P: number[] = [];
  const C: number[] = [];
  const N: number[] = [];
  const I: number[] = [];
  let off = 0;
  for (const g of geos) {
    const p = g.getAttribute('position').array;
    const cc = g.getAttribute('color').array;
    const nn = g.getAttribute('normal').array;
    for (let k = 0; k < p.length; k++) {
      P.push(p[k]);
      C.push(cc[k]);
      N.push(nn[k]);
    }
    const ia = g.getIndex()!.array;
    for (let k = 0; k < ia.length; k++) I.push(ia[k] + off);
    off += p.length / 3;
    g.dispose();
  }
  merged.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  merged.setIndex(I);
  merged.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const mesh = new THREE.Mesh(merged, mat);
  mesh.name = 'massifs';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return { mesh, specs };
}
