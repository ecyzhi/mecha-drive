import * as THREE from 'three';
import { mulberry32 } from '../core/noise';
import { buildIsland, scatterOnIsland, type Island, type IslandSpec } from './island';
import { createWaterfall } from './waterfall';
import { createCrystals, createHaloArch, createLanternSpire, createRuins } from './landmarks';
import { createClouds, type CloudSystem } from './clouds';
import { createBridge } from './bridge';
import { createDistantRanges, createPeak, type Peak } from './mountains';
import { createPines, createTemple } from './temple';

export interface Landmark {
  id: string;
  name: string;
  position: THREE.Vector3;
}

export interface World {
  group: THREE.Group;
  islands: Island[];
  peaks: Peak[];
  landmarks: Landmark[];
  route: THREE.CatmullRomCurve3;
  clouds: CloudSystem;
  start: { position: THREE.Vector3; heading: number };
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

  // --- Mountains: a temple summit and granite peaks rising from the clouds ---
  const peaks: Peak[] = [];
  const pinePts: THREE.Vector3[] = [];
  const TEMPLE = { x: 0, z: -600, h: 620 };
  const templePeak = createPeak({ x: TEMPLE.x, z: TEMPLE.z, height: TEMPLE.h, radius: 250, seed: 11, flatTop: true, satellites: 4 });
  group.add(templePeak.group);
  peaks.push(...templePeak.peaks);
  pinePts.push(...templePeak.pinePoints);
  const reservedPeaks: { x: number; z: number; r: number }[] = [{ x: TEMPLE.x, z: TEMPLE.z, r: 700 }];
  let peakTries = 0;
  while (reservedPeaks.length < 15 && peakTries < 1500) {
    peakTries++;
    const a = rand() * Math.PI * 2;
    const d = 1400 + Math.sqrt(rand()) * 7000;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const r = 110 + rand() * 170;
    if (reservedPeaks.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r * 2.4 + 200)) continue;
    if (islands.some((o) => Math.hypot(o.x - x, o.z - z) < o.radius + r * 2.2 + 150)) continue;
    if (routeSamples.some((p) => Math.hypot(p.x - x, p.z - z) < r * 2.3 + 220)) continue;
    reservedPeaks.push({ x, z, r: r * 2 });
    const pk = createPeak({ x, z, height: 450 + rand() * 1000, radius: r, seed: 200 + reservedPeaks.length * 7, satellites: 2 + Math.floor(rand() * 3) });
    group.add(pk.group);
    peaks.push(...pk.peaks);
    pinePts.push(...pk.pinePoints);
  }
  group.add(createPines(pinePts, 17));
  group.add(createDistantRanges());

  const temple = createTemple();
  temple.position.set(TEMPLE.x, TEMPLE.h, TEMPLE.z);
  temple.rotation.y = Math.PI; // faces the start (south)
  group.add(temple);

  // --- A chain of small islands east of the temple, linked to it by stone bridges ---
  const satellitesClear = (x: number, z: number, r: number) =>
    peaks.every((pk) => Math.hypot(pk.x - x, pk.z - z) > pk.radius * 0.85 + r + 30);
  const placeNear = (x: number, z: number, r: number) => {
    // Swing the spot around the temple until it clears the temple's satellite pillars.
    let a = Math.atan2(z - TEMPLE.z, x - TEMPLE.x);
    const d = Math.hypot(x - TEMPLE.x, z - TEMPLE.z);
    for (let i = 0; i < 24 && !satellitesClear(TEMPLE.x + Math.cos(a) * d, TEMPLE.z + Math.sin(a) * d, r); i++) a += 0.12;
    return { x: TEMPLE.x + Math.cos(a) * d, z: TEMPLE.z + Math.sin(a) * d };
  };
  const bridgeIslands: Island[] = [];
  for (const [bx, by, bz, br, seed] of [
    [430, 525, -520, 110, 61],
    [560, 445, -210, 95, 62],
    [390, 385, 70, 85, 63],
  ] as const) {
    const pos = placeNear(bx, bz, br);
    bridgeIslands.push(addIsland({ x: pos.x, y: by, z: pos.z, radius: br, depth: br * 1.8, seed, hills: 0.4 }));
  }
  const rimPoint = (isl: Island, toward: THREE.Vector3) => {
    const a = Math.atan2(toward.z - isl.z, toward.x - isl.x);
    const rr = isl.rimRadius((a + Math.PI * 2) % (Math.PI * 2)) * 0.82;
    const x = isl.x + Math.cos(a) * rr;
    const z = isl.z + Math.sin(a) * rr;
    const h = isl.heightAt(x, z);
    return new THREE.Vector3(x, (h > -Infinity ? h : isl.y) + 0.3, z);
  };
  const templeTop = new THREE.Vector3(TEMPLE.x, TEMPLE.h, TEMPLE.z);
  {
    const first = bridgeIslands[0];
    const dir = new THREE.Vector3(first.x - TEMPLE.x, 0, first.z - TEMPLE.z).normalize();
    const edge = templePeak.peaks[0].radiusAt(TEMPLE.h - 2) * 0.95;
    const templeEnd = templeTop.clone().addScaledVector(dir, edge);
    group.add(createBridge(templeEnd, rimPoint(first, templeEnd)));
  }
  for (let i = 0; i + 1 < bridgeIslands.length; i++) {
    const a = bridgeIslands[i];
    const b = bridgeIslands[i + 1];
    const pa = rimPoint(a, new THREE.Vector3(b.x, b.y, b.z));
    group.add(createBridge(pa, rimPoint(b, pa), 11));
  }

  // --- Scattered islands, kept clear of the tour route ---
  const reserved = [...islands.map((i) => ({ x: i.x, z: i.z, r: i.radius })), ...reservedPeaks];
  let placed = 0;
  let attempts = 0;
  while (placed < 24 && attempts < 2000) {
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
  const spire = createLanternSpire();
  spire.scale.setScalar(0.21);
  spire.position.set(TEMPLE.x + 54, TEMPLE.h + 0.5, TEMPLE.z + 42);
  group.add(spire);

  const arch = createHaloArch(260);
  const archPos = new THREE.Vector3(-2400, 560, -2600);
  arch.position.copy(archPos);
  const tAtArch = 4 / ROUTE_POINTS.length;
  const tangent = route.getTangentAt(tAtArch);
  tangent.y = 0;
  arch.lookAt(archPos.clone().add(tangent));
  group.add(arch);

  const ruins = createRuins(5);
  ruins.position.set(shrine.x, shrine.heightAt(shrine.x, shrine.z) - 2, shrine.z);
  group.add(ruins);
  const altar = ruins.getObjectByName('altar')!;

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

  // --- Trees (multi-tiered conifers & xianxia pines) ---
  const treePts: { p: THREE.Vector3; kind: number; s: number }[] = [];
  for (const isl of islands) {
    if (isl === crystal) continue;
    const count = Math.round((isl.radius * isl.radius) / 1500);
    const pts = scatterOnIsland(isl, count, 0.88, isl.seed * 13);
    for (const p of pts) {
      const dc = Math.hypot(p.x - isl.x, p.z - isl.z);
      if (isl === shrine && dc < 150) continue;
      treePts.push({ p, kind: rand() < 0.55 ? 0 : 1, s: 0.7 + rand() * 0.9 });
    }
  }
  const conifer = new THREE.ConeGeometry(6.5, 22, 7).translate(0, 15, 0);
  const pinePad = new THREE.CylinderGeometry(7.2, 9.2, 3.2, 7).scale(1.15, 1, 0.92).translate(0, 14, 0);
  const trunk = new THREE.CylinderGeometry(1.4, 2.2, 11, 6).translate(0, 5.5, 0);
  const leafMat = new THREE.MeshStandardMaterial({ roughness: 0.88, flatShading: true });
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#584132', roughness: 1, flatShading: true });
  const cones = treePts.filter((t) => t.kind === 0);
  const rounds = treePts.filter((t) => t.kind === 1);
  const coneMesh = new THREE.InstancedMesh(conifer, leafMat, cones.length * 2);
  const roundMesh = new THREE.InstancedMesh(pinePad, leafMat, rounds.length * 3);
  const trunkMesh = new THREE.InstancedMesh(trunk, trunkMat, treePts.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const c = new THREE.Color();
  const sc = new THREE.Vector3();
  cones.forEach((t, i) => {
    const yaw = rand() * Math.PI * 2;
    const hScale = t.s * (0.85 + rand() * 0.45);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    m.compose(t.p, q, sc.set(t.s, hScale, t.s));
    coneMesh.setMatrixAt(i * 2, m);
    m.compose(t.p.clone().add(new THREE.Vector3(0, 8 * hScale, 0)), q, sc.set(t.s * 0.72, hScale * 0.85, t.s * 0.72));
    coneMesh.setMatrixAt(i * 2 + 1, m);
    c.set('#2c5536').lerp(new THREE.Color('#4c783c'), rand());
    coneMesh.setColorAt(i * 2, c);
    coneMesh.setColorAt(i * 2 + 1, c);
  });
  rounds.forEach((t, i) => {
    const baseHue = rand();
    for (let k = 0; k < 3; k++) {
      const a = rand() * Math.PI * 2;
      const off = k === 2 ? 0 : 2.8 * t.s;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * Math.PI * 2);
      const ps = t.s * (1.08 - k * 0.22);
      m.compose(t.p.clone().add(new THREE.Vector3(Math.cos(a) * off, k * 3.4 * t.s, Math.sin(a) * off)), q, sc.set(ps, t.s, ps));
      roundMesh.setMatrixAt(i * 3 + k, m);
      c.set('#4c7b3b').lerp(new THREE.Color('#979b42'), baseHue * 0.7 + rand() * 0.3);
      roundMesh.setColorAt(i * 3 + k, c);
    }
  });
  for (const mesh of [coneMesh, roundMesh]) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  treePts.forEach((t, i) => {
    m.compose(t.p, q.identity(), sc.set(t.s, t.s, t.s));
    trunkMesh.setMatrixAt(i, m);
  });
  trunkMesh.castShadow = true;
  group.add(trunkMesh);

  // --- West temple lookout island & bridge (added after random placement so seed layout stays identical) ---
  const westPos = placeNear(-360, -510, 92);
  const westSanctuary = addIsland({ x: westPos.x, y: 535, z: westPos.z, radius: 92, depth: 170, seed: 64, hills: 0.45 });
  {
    const dir = new THREE.Vector3(westSanctuary.x - TEMPLE.x, 0, westSanctuary.z - TEMPLE.z).normalize();
    const edge = templePeak.peaks[0].radiusAt(TEMPLE.h - 2) * 0.95;
    const templeWestEnd = templeTop.clone().addScaledVector(dir, edge);
    group.add(createBridge(templeWestEnd, rimPoint(westSanctuary, templeWestEnd), 11));
  }
  group.add(createPines(scatterOnIsland(westSanctuary, 7, 0.72, 640), 641));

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
  group.add(createWaterfall(new THREE.Vector3(TEMPLE.x - 70, TEMPLE.h - 14, TEMPLE.z + 10), new THREE.Vector3(-1, 0, 0.2).normalize(), 22, -60));
  group.add(createWaterfall(new THREE.Vector3(TEMPLE.x + 56, TEMPLE.h - 16, TEMPLE.z + 44), new THREE.Vector3(0.65, 0, 0.75).normalize(), 26, -60));
  addFalls(westSanctuary, [2.5], 18);
  addFalls(cascadeA, [0.2, 1.3], 60);
  addFalls(cascadeB, [2.0], 34);
  addFalls(cascadeC, [0.9], 24);
  addFalls(archWest, [5.5], 30);
  addFalls(bridgeIslands[0], [0.6], 22);
  addFalls(bridgeIslands[1], [0.2], 20);
  addFalls(bridgeIslands[2], [1.2], 18);
  islands
    .filter((i) => i.radius > 150 && i.seed >= 100)
    .slice(0, 6)
    .forEach((i) => addFalls(i, [rand() * Math.PI * 2], i.radius * 0.18));

  // --- Floating rocks for parallax ---
  const rockGeo = new THREE.IcosahedronGeometry(1, 0);
  const rockMat = new THREE.MeshStandardMaterial({ color: '#8b7b6c', roughness: 1, flatShading: true });
  const rockCount = 260;
  const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
  const e = new THREE.Euler();
  for (let i = 0; i < rockCount; i++) {
    const host = islands[Math.floor(rand() * islands.length)];
    const a = rand() * Math.PI * 2;
    const d = host.radius * (1.15 + rand() * 1.2);
    const s = 4 + Math.pow(rand(), 2) * 30;
    e.set(rand() * 3, rand() * 3, rand() * 3);
    m.compose(
      new THREE.Vector3(host.x + Math.cos(a) * d, host.y - host.depth * rand() * 0.6 + 40, host.z + Math.sin(a) * d),
      q.setFromEuler(e),
      sc.set(s, s * (0.6 + rand() * 0.6), s),
    );
    rocks.setMatrixAt(i, m);
  }
  rocks.castShadow = true;
  group.add(rocks);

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
    { id: 'spire', name: 'Cloud Temple', position: new THREE.Vector3(TEMPLE.x, TEMPLE.h + 60, TEMPLE.z) },
    { id: 'arch', name: 'Halo Arch', position: archPos.clone() },
    { id: 'crystal', name: 'Crystal Shelf', position: new THREE.Vector3(crystal.x, crystal.y + 80, crystal.z) },
    { id: 'cascade', name: 'Cascade Steps', position: new THREE.Vector3(cascadeB.x, cascadeB.y + 60, cascadeB.z) },
    { id: 'shrine', name: 'Sun Shrine', position: new THREE.Vector3(shrine.x, shrine.y + 60, shrine.z) },
  ];

  const start = { position: new THREE.Vector3(0, 430, 1500), heading: 0 };

  return {
    group,
    islands,
    peaks,
    landmarks,
    route,
    clouds,
    start,
    update(t, camera) {
      altar.rotation.y = t * 0.6;
      altar.position.y = 40 + Math.sin(t * 1.3) * 4;
      floating.position.y = Math.sin(t * 0.4) * 6;
      clouds.update(camera);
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
      return best;
    },
  };
}
