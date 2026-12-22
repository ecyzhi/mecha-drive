import * as THREE from 'three';
import { fbm2, mulberry32 } from '../core/noise';
import { buildIsland, scatterOnIsland, type Island, type IslandSpec } from './island';
import { createWaterfall } from './waterfall';
import { createCrystals, createHaloArch, createRuins } from './landmarks';
import { createClouds, type CloudSystem } from './clouds';
import { createBridge } from './bridge';
import { createDistantRanges, type Peak } from './mountains';
import { createTemple } from './temple';
import { createMassifs } from './massif';
import { mergeStatic } from './merge';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { cliffSpots, createForest, createPillar, getPillarMaterial, pillarRockBlend, scatterOnPillar, type Forest, type Pillar, type PillarSpec, type TreeSpot } from './karst';

export interface Landmark {
  id: string;
  name: string;
  position: THREE.Vector3;
}

export interface World {
  group: THREE.Group;
  /** Builds the far mountains; call once the game is on screen, to keep loading short. */
  buildDeferred(): void;
  islands: Island[];
  peaks: Peak[];
  landmarks: Landmark[];
  route: THREE.CatmullRomCurve3;
  clouds: CloudSystem;
  forest: Forest;
  start: { position: THREE.Vector3; heading: number };
  /** Scenery detail: share of trees drawn, and how far fine detail reaches (1 = High). */
  setDetail(density: number, lod: number): void;
  update(t: number, camera: THREE.Camera): void;
  /** Ground height below (x, z), or -Infinity over open sky. */
  groundAt(x: number, z: number): number;
}

const ROUTE_POINTS: [number, number, number][] = [
  [0, 430, 1500],
  [380, 560, 250],
  [-520, 700, -1100],
  [-1600, 620, -2150],
  [-2400, 560, -2600], // through the Halo Arch
  [-3150, 470, -1500],
  [-3050, 640, 250],
  [-1500, 420, 1500],
  [700, 560, 2500],
  [2350, 720, 1650],
  [3100, 560, -350],
  [2600, 580, -2200],
  [1150, 760, -1900],
  [650, 520, 350],
];

export function createWorld(seed = 1337): World {
  const rand = mulberry32(seed);
  const group = new THREE.Group();
  const islands: Island[] = [];
  const route = new THREE.CatmullRomCurve3(
    ROUTE_POINTS.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    true,
    'centripetal',
  );
  const routeSamples = route.getSpacedPoints(400);

  const addIsland = (spec: IslandSpec) => {
    const isl = buildIsland(spec);
    islands.push(isl);
    group.add(isl.mesh);
    return isl;
  };

  // --- Landmark islands ---
  const archWest = addIsland({ x: -2980, y: 240, z: -2780, radius: 250, depth: 420, seed: 21 });
  addIsland({ x: -1830, y: 230, z: -2400, radius: 230, depth: 380, seed: 22 });
  const crystal = addIsland({ x: 2600, y: 380, z: -2200, radius: 320, depth: 480, seed: 31, hills: 1.3 });
  const cascadeA = addIsland({ x: -2850, y: 130, z: 950, radius: 340, depth: 420, seed: 41 });
  const cascadeB = addIsland({ x: -2500, y: 300, z: 680, radius: 200, depth: 300, seed: 42 });
  const cascadeC = addIsland({ x: -2950, y: 450, z: 560, radius: 140, depth: 230, seed: 43 });
  const shrine = addIsland({ x: 2400, y: 520, z: 1650, radius: 230, depth: 380, seed: 51, hills: 0.3 });

  // --- A stone forest: sheer sandstone pillars with forested summits ---
  const peaks: Peak[] = [];
  const pillars: Pillar[] = [];
  const addPillar = (spec: PillarSpec) => {
    const p = createPillar(spec);
    pillars.push(p);
    peaks.push(p.peak);
    group.add(p.mesh);
    return p;
  };
  const TEMPLE = { x: 0, z: -600, h: 620 };
  const templePillar = addPillar({ x: TEMPLE.x, z: TEMPLE.z, top: TEMPLE.h, radius: 235, seed: 11, flat: true });
  // Bridged summits east of the temple, stepping down toward the start.
  const bridgePillars = (
    [
      [440, 560, -560, 95, 61],
      [610, 500, -250, 85, 62],
      [450, 430, 60, 80, 63],
    ] as const
  ).map(([x, top, z, radius, s]) => addPillar({ x, z, top, radius, seed: s, lean: 0.08 }));
  // The temple's massif: tall neighbours to the west and north, low ones in front.
  const massif: [number, number, number, number][] = [
    [-430, -720, 820, 150],
    [-300, -1080, 980, 120],
    [-700, -420, 560, 110],
    [180, -1050, 760, 130],
    [560, -980, 900, 110],
    [-520, -60, 420, 90],
    [880, -620, 680, 120],
  ];
  massif.forEach(([x, z, top, radius], i) => addPillar({ x, z, top, radius, seed: 70 + i, lean: (rand() - 0.5) * 0.3 }));

  const reservedPeaks: { x: number; z: number; r: number }[] = pillars.map((p) => ({ x: p.spec.x, z: p.spec.z, r: p.spec.radius * 1.2 }));
  const fits = (x: number, z: number, r: number, top: number) => {
    if (reservedPeaks.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r + 25)) return null;
    if (islands.some((o) => Math.hypot(o.x - x, o.z - z) < o.radius + r + 140)) return null;
    // Under the tour route a pillar must stay low enough to fly over.
    let cap = top;
    for (const p of routeSamples) {
      if (Math.hypot(p.x - x, p.z - z) < r * 1.25 + 170) cap = Math.min(cap, p.y - 150);
    }
    return cap > 330 ? cap : null;
  };
  let clusters = 0;
  let tries = 0;
  while (clusters < 30 && tries < 3000) {
    tries++;
    const a = rand() * Math.PI * 2;
    const d = 900 + Math.sqrt(rand()) * 7600;
    const cx = Math.cos(a) * d;
    const cz = Math.sin(a) * d;
    const n = 3 + Math.floor(rand() * 7);
    const base = 420 + rand() * 600;
    let made = 0;
    for (let k = 0; k < n * 3 && made < n; k++) {
      const r = 45 + Math.pow(rand(), 1.5) * 170;
      const ang = rand() * Math.PI * 2;
      const dist = made === 0 ? 0 : 120 + rand() * 380;
      const x = cx + Math.cos(ang) * dist;
      const z = cz + Math.sin(ang) * dist;
      const want = base + (rand() - 0.4) * 420;
      const top = fits(x, z, r, want);
      if (top === null) continue;
      reservedPeaks.push({ x, z, r });
      addPillar({ x, z, top, radius: r, seed: 300 + pillars.length * 7, lean: (rand() - 0.5) * 0.35 });
      made++;
    }
    if (made) clusters++;
  }
  group.add(createDistantRanges());
  // Mountain massifs rising from the clouds beyond the boundary, behind the far stone forests.
  const massifs = createMassifs(777);
  group.add(massifs.mesh);
  // Far stone forests beyond the flight boundary, fading into the haze.
  {
    const far = mulberry32(4242);
    // Merged by direction: a dozen draw calls instead of one per pillar.
    const sectors: THREE.BufferGeometry[][] = Array.from({ length: 12 }, () => []);
    for (let i = 0; i < 110; i++) {
      const a = far() * Math.PI * 2;
      const d = 9800 + far() * 6500;
      const r = 140 + far() * 360;
      const top = 500 + far() * 1300;
      const lean = (far() - 0.5) * 0.4;
      const px = Math.cos(a) * d;
      const pz = Math.sin(a) * d;
      // None inside a mountain: they would poke out of its slopes.
      if (massifs.specs.some((m) => Math.hypot(px - m.x, pz - m.z) < m.radius * 0.8)) continue;
      const p = createPillar({ x: px, z: pz, top, radius: r, seed: 900 + i, lean, detail: 0.5 });
      sectors[Math.floor((a / (Math.PI * 2)) * sectors.length)].push(p.mesh.geometry.translate(p.spec.x, 0, p.spec.z));
    }
    for (const s of sectors) if (s.length) group.add(new THREE.Mesh(mergeGeometries(s), getPillarMaterial()));
  }

  // The temple sits on the summit's south rim, its front wall dropping down the cliff.
  // The narrowest rim across the terrace's width, so no corner of the wall stands past the cliff.
  const templeFront = Math.min(...[-0.48, -0.36, -0.24, -0.12, 0, 0.12, 0.24, 0.36, 0.48].map((d) => templePillar.rimRadius(Math.PI / 2 + d) * Math.cos(d)));
  const templeScale = 1.6;
  const temple = createTemple(templeFront / templeScale);
  temple.group.scale.setScalar(templeScale);
  temple.group.position.set(TEMPLE.x, TEMPLE.h, TEMPLE.z);
  temple.group.rotation.y = Math.PI; // faces the start (south)
  group.add(mergeStatic(temple.group));
  // The terraces' paving is ground too (temple.ts: lower 124 x 58 at 0.4, upper 104 x 58 at 7.4,
  // in temple units), or a mech landing on them stands inside the stone. Local z maps to -z.
  const tF = templeFront / templeScale;
  const terraces = [
    { hx: 62, z0: -tF, z1: -tF + 58, top: 0.4 },
    { hx: 52, z0: -tF + 58, z1: -tF + 116, top: 7.4 },
  ].map((t) => ({ x0: TEMPLE.x - t.hx * templeScale, x1: TEMPLE.x + t.hx * templeScale, z0: TEMPLE.z - t.z1 * templeScale, z1: TEMPLE.z - t.z0 * templeScale, top: TEMPLE.h + t.top * templeScale }));
  // Temple-local (x, z) maps to world (-x, -z) around the summit centre.
  const templeTrees = temple.trees.map((t) => new THREE.Vector3(TEMPLE.x - t.x * templeScale, TEMPLE.h + t.y * templeScale, TEMPLE.z - t.z * templeScale));

  // --- Stone footbridges from the temple across the bridged summits ---
  const asIsland = (p: Pillar): Island => ({
    x: p.spec.x,
    y: p.spec.top,
    z: p.spec.z,
    radius: p.spec.radius,
    depth: p.spec.top,
    seed: p.spec.seed,
    mesh: p.mesh,
    heightAt: p.topAt,
    rimRadius: p.rimRadius,
  });
  const bridgeIslands = bridgePillars.map(asIsland);
  const bridges = new THREE.Group();
  const rimPoint = (isl: Island, toward: THREE.Vector3) => {
    const a = Math.atan2(toward.z - isl.z, toward.x - isl.x);
    const rr = isl.rimRadius((a + Math.PI * 2) % (Math.PI * 2)) * 0.82;
    const x = isl.x + Math.cos(a) * rr;
    const z = isl.z + Math.sin(a) * rr;
    const h = isl.heightAt(x, z);
    return new THREE.Vector3(x, (h > -Infinity ? h : isl.y) + 0.3, z);
  };
  {
    const first = bridgeIslands[0];
    bridges.add(createBridge(rimPoint(asIsland(templePillar), new THREE.Vector3(first.x, 0, first.z)), rimPoint(first, new THREE.Vector3(TEMPLE.x, 0, TEMPLE.z))));
  }
  for (let i = 0; i + 1 < bridgeIslands.length; i++) {
    const a = bridgeIslands[i];
    const b = bridgeIslands[i + 1];
    const pa = rimPoint(a, new THREE.Vector3(b.x, b.y, b.z));
    bridges.add(createBridge(pa, rimPoint(b, pa), 14));
  }
  group.add(mergeStatic(bridges));

  // --- Scattered islands, kept clear of the tour route ---
  const reserved = [...islands.map((i) => ({ x: i.x, z: i.z, r: i.radius })), ...reservedPeaks];
  let placed = 0;
  let attempts = 0;
  while (placed < 12 && attempts < 2000) {
    attempts++;
    const a = rand() * Math.PI * 2;
    const d = 900 + Math.sqrt(rand()) * 6500;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const r = 60 + Math.pow(rand(), 1.6) * 220;
    const y = 80 + rand() * 820;
    if (reserved.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r + 260)) continue;
    const blocksRoute = routeSamples.some(
      (p) => Math.hypot(p.x - x, p.z - z) < r * 1.3 + 160 && p.y > y - r * 1.4 - 120 && p.y < y + 160,
    );
    if (blocksRoute) continue;
    reserved.push({ x, z, r });
    addIsland({ x, y, z, radius: r, depth: r * (1 + rand() * 0.9), seed: 100 + placed, hills: 0.6 + rand() });
    placed++;
  }

  // --- Landmarks ---
  const arch = createHaloArch(260);
  const archPos = new THREE.Vector3(-2400, 560, -2600);
  arch.position.copy(archPos);
  const tAtArch = 4 / ROUTE_POINTS.length;
  const tangent = route.getTangentAt(tAtArch);
  tangent.y = 0;
  arch.lookAt(archPos.clone().add(tangent));
  group.add(mergeStatic(arch));

  const ruins = createRuins(5);
  ruins.position.set(shrine.x, shrine.heightAt(shrine.x, shrine.z) - 2, shrine.z);
  // The shrine's stone floor (a 6 m slab centred 1 m up, 126 m across at the top) is ground too.
  const shrineFloor = { x: shrine.x, z: shrine.z, top: ruins.position.y + 4, r: 110 * 1.15 };
  const altar = ruins.getObjectByName('altar')!;
  group.add(mergeStatic(ruins, (o) => o === altar));

  const crystalPts = scatterOnIsland(crystal, 70, 0.85, 77);
  group.add(createCrystals(crystalPts, 78));
  const floatingCrystalPts: THREE.Vector3[] = [];
  for (let i = 0; i < 40; i++) {
    const a = rand() * Math.PI * 2;
    const d = 380 + rand() * 300;
    floatingCrystalPts.push(new THREE.Vector3(crystal.x + Math.cos(a) * d, crystal.y + 40 + rand() * 300, crystal.z + Math.sin(a) * d));
  }
  const floating = createCrystals(floatingCrystalPts, 79, 0.6);
  group.add(floating);

  // --- Forests on every summit and island top ---
  const spots: TreeSpot[] = [];
  const addSpots = (pts: THREE.Vector3[], big = 1) => {
    for (const p of pts) spots.push({ p, s: (0.7 + Math.pow(rand(), 1.4) * 1.3) * big, conifer: rand() < 0.55 });
  };
  const templeClear = (x: number, z: number) => {
    const dx = x - TEMPLE.x;
    const dz = z - TEMPLE.z;
    return Math.abs(dx) < 88 * templeScale && dz > (-temple.depth - 8) * templeScale;
  };
  // Summits: woods in clumps with sunny meadow clearings between them, not an even carpet.
  const woods = (pt: THREE.Vector3) => fbm2(pt.x * 0.011, pt.z * 0.011, 3, 4242) > 0.45;
  for (const p of pillars) {
    addSpots(scatterOnPillar(p, 6.5, p.spec.seed * 31 + 5, p === templePillar ? templeClear : undefined).filter(woods));
    // Shrubs only just under the rim: lone ones lower down read as green dots stuck on the rock.
    for (const pt of cliffSpots(p, p.spec.seed * 17 + 3).filter((_, i) => i % 3 === 0)) {
      const s = (0.6 + Math.pow(rand(), 1.4) * 1.0) * 0.75;
      if (pt.y > p.spec.top - 45) spots.push({ p: pt, s, conifer: false });
      rand(); // keep the seeded sequence, so later random placement is unchanged
    }
  }
  for (const isl of islands) {
    if (isl === crystal) continue;
    const pts = scatterOnIsland(isl, Math.round((isl.radius * isl.radius) / 140), 0.92, isl.seed * 13);
    addSpots(isl === shrine ? pts.filter((pt) => Math.hypot(pt.x - isl.x, pt.z - isl.z) > 150) : pts);
  }
  // Courtyard trees: small ornamental pines and blossom, scaled to the halls rather than the forest.
  const blossom = new THREE.Color('#ffbfae');
  templeTrees.forEach((p, i) =>
    spots.push(i % 2 ? { p, s: 0.42 + rand() * 0.08, conifer: true } : { p, s: 0.38 + rand() * 0.08, conifer: false, color: blossom }),
  );
  const forest = createForest(spots, 909);
  group.add(forest.group);

  // --- Waterfalls pouring into the cloud sea ---
  const addFalls = (isl: Island, angles: number[], width: number) => {
    for (const a of angles) {
      const rr = isl.rimRadius((a + Math.PI * 2) % (Math.PI * 2)) * 0.97;
      const x = isl.x + Math.cos(a) * rr;
      const z = isl.z + Math.sin(a) * rr;
      const y = isl.heightAt(x, z);
      const top = new THREE.Vector3(x, (y > -Infinity ? y : isl.y) - 2, z);
      const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      group.add(createWaterfall(top, out, width, -40));
    }
  };
  group.add(createWaterfall(new THREE.Vector3(TEMPLE.x - 70, TEMPLE.h - 14, TEMPLE.z + 10), new THREE.Vector3(-1, 0, 0.2).normalize(), 34, -60));
  addFalls(cascadeA, [0.2, 1.3], 60);
  addFalls(cascadeB, [2.0], 34);
  addFalls(cascadeC, [0.9], 24);
  addFalls(archWest, [5.5], 30);
  addFalls(bridgeIslands[1], [0.2], 20);
  islands
    .filter((i) => i.radius > 150 && i.seed >= 100)
    .slice(0, 6)
    .forEach((i) => addFalls(i, [rand() * Math.PI * 2], i.radius * 0.18));

  // --- Cloud puffs ---
  const puffs: THREE.Vector4[] = [];
  for (const isl of islands) {
    const n = Math.round(3 + isl.radius / 50);
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2;
      const d = isl.radius * (0.7 + rand() * 0.9);
      puffs.push(
        new THREE.Vector4(
          isl.x + Math.cos(a) * d,
          isl.y - isl.depth * (0.25 + rand() * 0.7),
          isl.z + Math.sin(a) * d,
          isl.radius * (0.9 + rand() * 1.3),
        ),
      );
    }
  }
  for (let i = 0; i < 260; i++) {
    const a = rand() * Math.PI * 2;
    const d = Math.sqrt(rand()) * 9000;
    const low = rand() < 0.6;
    puffs.push(
      new THREE.Vector4(Math.cos(a) * d, low ? 20 + rand() * 120 : 250 + rand() * 900, Math.sin(a) * d, 250 + rand() * 700),
    );
  }
  // Remove puffs that would sit right on the tour route (they block the view).
  const clearPuffs = puffs.filter((p) => !routeSamples.some((s) => s.distanceTo(new THREE.Vector3(p.x, p.y, p.z)) < p.w * 0.6));
  const clouds = createClouds(clearPuffs);
  group.add(clouds.group);

  const landmarks: Landmark[] = [
    { id: 'spire', name: 'Cloud Temple', position: new THREE.Vector3(TEMPLE.x, TEMPLE.h + 60, TEMPLE.z + templeFront - 90) },
    { id: 'arch', name: 'Halo Arch', position: archPos.clone() },
    { id: 'crystal', name: 'Crystal Shelf', position: new THREE.Vector3(crystal.x, crystal.y + 80, crystal.z) },
    { id: 'cascade', name: 'Cascade Steps', position: new THREE.Vector3(cascadeB.x, cascadeB.y + 60, cascadeB.z) },
    { id: 'shrine', name: 'Sun Shrine', position: new THREE.Vector3(shrine.x, shrine.y + 60, shrine.z) },
  ];

  const start = { position: new THREE.Vector3(0, 430, 1500), heading: 0 };

  // Nothing below moves except the cloud planes, the altar and the floating crystals, so skip
  // rebuilding every matrix each frame.
  for (const child of group.children)
    if (child !== clouds.group)
      child.traverse((o) => {
        o.updateMatrix();
        o.matrixAutoUpdate = o === altar || o === floating;
      });

  let lodScale = 1;
  const pillarGeos = pillars.map((p) => [p.mesh.geometry, ...p.lods]);

  return {
    group,
    islands,
    peaks,
    landmarks,
    route,
    clouds,
    forest,
    start,
    update(t, camera) {
      altar.rotation.y = t * 0.6;
      altar.position.y = 40 + Math.sin(t * 1.3) * 4;
      floating.position.y = Math.sin(t * 0.4) * 6;
      clouds.update(camera);
      forest.update(camera);
      const c = camera.position;
      pillars.forEach((p, i) => {
        const d = Math.hypot(p.spec.x - c.x, p.spec.z - c.z) - p.spec.radius;
        p.mesh.geometry = pillarGeos[i][d < 1500 * lodScale ? 0 : d < 3500 * lodScale ? 1 : 2];
      });
    },
    setDetail(density, lod) {
      // The rocks' outlines give coarse meshes away sooner than trees do.
      lodScale = Math.max(0.8, lod);
      pillarRockBlend.value = lod < 0.5 ? 0 : 1;
      forest.setDetail(density, lod);
    },
    buildDeferred() {
      massifs.build();
    },
    groundAt(x, z) {
      let best = -Infinity;
      for (const pk of peaks) {
        const h = pk.summitAt(x, z);
        if (h > best) best = h;
      }
      for (const isl of islands) {
        if (Math.abs(isl.x - x) > isl.radius * 1.4 || Math.abs(isl.z - z) > isl.radius * 1.4) continue;
        const h = isl.heightAt(x, z);
        if (h > best) best = h;
      }
      if (Math.hypot(x - shrineFloor.x, z - shrineFloor.z) < shrineFloor.r) best = Math.max(best, shrineFloor.top);
      for (const t of terraces) if (x > t.x0 && x < t.x1 && z > t.z0 && z < t.z1) best = Math.max(best, t.top);
      return best;
    },
  };
}
