import * as THREE from 'three';
import { fbm2, mulberry32, noise2 } from '../core/noise';
import { atmosphereUniforms } from './atmosphere';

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
const ROCK_LIT = new THREE.Color('#8e8a80');
const ROCK_DARK = new THREE.Color('#44433f');
const FOREST = new THREE.Color('#1f3a22');
const FOREST_LIT = new THREE.Color('#3f5f2e');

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
    // Domain warp so ridges wander instead of radiating evenly.
    const wx = (fbm2(lx / 2200, lz / 2200, 3, seed + 21) - 0.5) * 1800;
    const wz = (fbm2(lx / 2200 + 9, lz / 2200, 3, seed + 22) - 0.5) * 1800;
    const ridge = ridged((lx + wx) / 1400 + seed, (lz + wz) / 1400, seed);
    // Steep granite crags: the ridges sharpen into spires near the summits.
    // Gullies: deep clefts carved down the slopes between the ridges.
    const gully = Math.pow(1 - ridged((lx + wx) / 900 + 7, (lz + wz) / 900, seed + 60, 3), 3);
    const crag = Math.pow(ridged((lx + wx) / 520 + seed * 2, (lz + wz) / 520, seed + 40, 4), 4.0);
    const h = height * (0.72 * body + 0.12 * skirt) * (0.42 + 0.85 * ridge) * (1 - 0.18 * gully) + height * 0.5 * crag * body;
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
    if (y <= BASE_Y) continue; // outside the footprint: never drawn
    const ny = nrm.getY(v);
    const streak = fbm2(x * 0.004, y * 0.0009 + z * 0.004, 3, seed + 5);
    rock.copy(ROCK_DARK).lerp(ROCK_LIT, THREE.MathUtils.clamp(0.25 + streak * 0.9, 0, 1));
    forest.copy(FOREST).lerp(FOREST_LIT, fbm2(x * 0.006, z * 0.006, 3, seed + 9));
    const patch = fbm2(x * 0.0025, z * 0.0025, 3, seed + 3);
    const h01 = (y - BASE_Y) / (spec.height - BASE_Y);
    const steep = THREE.MathUtils.smoothstep(ny + (patch - 0.5) * 0.4, 0.25, 0.5);
    const trees = steep * (1 - THREE.MathUtils.smoothstep(h01, 0.62, 0.9));
    c.copy(rock).lerp(forest, trees);
    col[v * 3] = c.r;
    col[v * 3 + 1] = c.g;
    col[v * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/** Massifs placed in a broken ring beyond the flight boundary. */
/**
 * The mesh starts as one empty triangle, so its shader compiles with the rest at load; `build()`
 * fills in the mountains (about 0.1 s, 0.4 s on a slow phone), called once the game is showing.
 */
export function createMassifs(seed: number, detail = 1): { mesh: THREE.Mesh; specs: MassifSpec[]; build: () => void } {
  const rand = mulberry32(seed);
  const specs: MassifSpec[] = [];
  const count = 7;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    const d = 12000 + rand() * 2500;
    specs.push({ x: Math.cos(a) * d, z: Math.sin(a) * d, radius: 2400 + rand() * 1400, height: 3000 + rand() * 2200, seed: Math.floor(rand() * 1e6) });
  }
  // A second, larger range further out, between the near massifs: the blue layers behind.
  const back: MassifSpec[] = [];
  const farRand = mulberry32(seed + 1);
  for (let i = 0; i < 9; i++) {
    const a = ((i + 0.5) / 9) * Math.PI * 2 + (farRand() - 0.5) * 0.4;
    const d = 17500 + farRand() * 3500;
    back.push({ x: Math.cos(a) * d, z: Math.sin(a) * d, radius: 3600 + farRand() * 1600, height: 4200 + farRand() * 2600, seed: Math.floor(farRand() * 1e6) });
  }
  const res = Math.round(108 * detail);
  const buildGeometry = () => {
  const geos = [...specs.map((s) => buildMassif(s, res)), ...back.map((s) => buildMassif(s, Math.round(56 * detail)))];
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
  return merged;
  };
  const stub = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color']) stub.setAttribute(name, new THREE.Float32BufferAttribute(new Float32Array(9), 3));
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  // The cloud sea swallows each mountain's foot instead of cutting it off on a line.
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uCloudLit = atmosphereUniforms.uCloudLit;
    sh.uniforms.uCloudShade = atmosphereUniforms.uCloudShade;
    sh.uniforms.uHorizon = atmosphereUniforms.uHorizon;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMPos = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      // Thinner haze than distance alone gives, so their forest and crags still read at 12 km.
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvFogDepth *= 0.45;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMPos;\nuniform vec3 uCloudLit;\nuniform vec3 uCloudShade;\nuniform vec3 uHorizon;')
      .replace(
        '#include <fog_fragment>',
        `{
  float w = sin(vMPos.x * 0.0011 + vMPos.z * 0.0007) * 0.5 + sin(vMPos.z * 0.0013 - vMPos.x * 0.0004) * 0.5;
  float mist = smoothstep(650.0 + 220.0 * w, 40.0, vMPos.y);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(uCloudShade, uCloudLit, 0.6), mist);
  // Aerial depth: a cool blue veil, stronger on the far side, as distant ranges fade blue.
  float far = smoothstep(9000.0, 18000.0, length(vMPos - cameraPosition));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, uHorizon * vec3(0.78, 0.88, 1.08), 0.14 + 0.26 * far);
}
#include <fog_fragment>`,
      );
  };
  const mesh = new THREE.Mesh(stub, mat);
  mesh.name = 'massifs';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  let built = false;
  const build = () => {
    if (built) return;
    built = true;
    mesh.geometry = buildGeometry();
    stub.dispose();
  };
  return { mesh, specs, build };
}
