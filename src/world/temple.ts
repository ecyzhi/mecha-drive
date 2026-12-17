import * as THREE from 'three';

const stone = new THREE.MeshStandardMaterial({ color: '#dfd7c8', roughness: 0.82 });
const stoneDark = new THREE.MeshStandardMaterial({ color: '#8f8679', roughness: 0.9 });
const wood = new THREE.MeshStandardMaterial({ color: '#922c22', roughness: 0.58 });
const woodDark = new THREE.MeshStandardMaterial({ color: '#46211c', roughness: 0.72 });
const tile = new THREE.MeshStandardMaterial({ color: '#8a3929', roughness: 0.52, metalness: 0.08 });
const tileEdge = new THREE.MeshStandardMaterial({ color: '#276a5c', roughness: 0.48, metalness: 0.1 });
const roofUnder = new THREE.MeshStandardMaterial({ color: '#38201d', roughness: 0.8, side: THREE.BackSide });
const gold = new THREE.MeshStandardMaterial({ color: '#dca948', roughness: 0.28, metalness: 0.92 });
const bronze = new THREE.MeshStandardMaterial({ color: '#6b5c42', roughness: 0.45, metalness: 0.78 });
const lanternMat = new THREE.MeshStandardMaterial({ color: '#ff5232', emissive: '#ff3314', emissiveIntensity: 2.8 });
const windowMat = new THREE.MeshStandardMaterial({ color: '#ffd592', emissive: '#ff9d3b', emissiveIntensity: 0.85 });

function shadow<T extends THREE.Object3D>(o: T): T {
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  return o;
}

/** A curved Chinese hip-and-gable roof with ribbed tile ridges, jade fascia, and upturned corner finials. */
function roof(w: number, d: number, h: number, overhang: number): THREE.Group {
  const g = new THREE.Group();
  const W = w + overhang * 2;
  const D = d + overhang * 2;
  const seg = 18;
  const geo = new THREE.PlaneGeometry(W, D, seg, seg).rotateX(-Math.PI / 2);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const ridgeHalf = Math.max(0, (W - D) / 2) * 0.88;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    const dx = Math.max(0, Math.abs(x) - ridgeHalf) / Math.max(1, W / 2 - ridgeHalf);
    const dz = Math.abs(z) / (D / 2);
    const t = Math.min(1, Math.max(dx, dz));
    // Concave sweep + upturned corner eaves + subtle ceramic tile corrugation.
    const corner = Math.pow(Math.min(dx, dz), 2.6) * h * 0.46;
    const rib = Math.cos((x / W) * Math.PI * 22) * 0.14 * (1 - Math.pow(1 - t, 3));
    p.setY(i, h * Math.pow(1 - t, 1.7) + corner + rib);
  }
  geo.computeVertexNormals();
  const surf = new THREE.Mesh(geo, tile);
  g.add(surf);
  const under = new THREE.Mesh(geo, roofUnder);
  under.position.y = -0.55;
  g.add(under);

  // Jade-teal bracket fascia & dark timber cornice under the eaves.
  const fascia = new THREE.Mesh(new THREE.BoxGeometry(W * 0.86, 1.1, D * 0.86), tileEdge);
  fascia.position.y = -0.55;
  g.add(fascia);
  const trimInner = new THREE.Mesh(new THREE.BoxGeometry(W * 0.82, 0.9, D * 0.82), woodDark);
  trimInner.position.y = -1.2;
  g.add(trimInner);

  // Main roof ridge with upturned chiwen finials and corner hip ornaments.
  const ridge = new THREE.Mesh(new THREE.BoxGeometry(ridgeHalf * 2 + 2.4, 1.4, 1.3), tileEdge);
  ridge.position.y = h + 0.55;
  g.add(ridge);
  for (const s of [-1, 1]) {
    const fin = new THREE.Mesh(new THREE.ConeGeometry(0.85, 3.0, 6), gold);
    fin.position.set(s * (ridgeHalf + 1.1), h + 2.2, 0);
    fin.rotation.z = -s * 0.18;
    g.add(fin);
    for (const sz of [-1, 1]) {
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.55, 2.2, 6), gold);
      tip.position.set(s * (W / 2 - 0.5), h * 0.46 + 0.9, sz * (D / 2 - 0.5));
      tip.rotation.set(sz * 0.35, 0, -s * 0.35);
      g.add(tip);
    }
  }
  return g;
}

/** Hanging red palace lantern with gold cap and tassel. */
function addLanterns(g: THREE.Group, positions: THREE.Vector3[]) {
  if (!positions.length) return;
  const bodies = new THREE.InstancedMesh(new THREE.SphereGeometry(0.85, 12, 8).scale(1, 1.25, 1), lanternMat, positions.length);
  const caps = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.52, 0.52, 0.32, 8), gold, positions.length * 2);
  const m = new THREE.Matrix4();
  positions.forEach((p, i) => {
    bodies.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z));
    caps.setMatrixAt(i * 2, m.makeTranslation(p.x, p.y + 1.0, p.z));
    caps.setMatrixAt(i * 2 + 1, m.makeTranslation(p.x, p.y - 1.05, p.z));
  });
  g.add(bodies, caps);
}

function hall(w: number, d: number, colH: number, tiers: 1 | 2): THREE.Group {
  const g = new THREE.Group();
  const podium = new THREE.Mesh(new THREE.BoxGeometry(w + 7, 2.6, d + 7), stone);
  podium.position.y = 1.3;
  g.add(podium);
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(w + 9, 1.0, d + 9), stoneDark);
  plinth.position.y = 0.5;
  g.add(plinth);

  const cols = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.68, 0.78, colH, 10), wood, 64);
  const colBases = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.95, 1.05, 0.9, 10), stone, 64);
  const m = new THREE.Matrix4();
  let n = 0;
  const nx = Math.max(3, Math.round(w / 6));
  const nz = Math.max(2, Math.round(d / 6));
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= nz; j++) {
      if (i !== 0 && i !== nx && j !== 0 && j !== nz) continue;
      const cx = -w / 2 + (i / nx) * w;
      const cz = -d / 2 + (j / nz) * d;
      cols.setMatrixAt(n, m.makeTranslation(cx, 2.6 + colH / 2, cz));
      colBases.setMatrixAt(n, m.makeTranslation(cx, 2.6 + 0.45, cz));
      n++;
    }
  }
  cols.count = colBases.count = n;
  g.add(cols, colBases);

  const walls = new THREE.Mesh(new THREE.BoxGeometry(w - 2.6, colH * 0.92, d - 2.6), woodDark);
  walls.position.y = 2.6 + colH * 0.46;
  g.add(walls);

  // Warm glowing lattice windows on front & back.
  for (const side of [-1, 1]) {
    const win = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.62, colH * 0.46), windowMat);
    win.position.set(0, 2.6 + colH * 0.5, side * ((d - 2.6) / 2 + 0.06));
    if (side < 0) win.rotation.y = Math.PI;
    g.add(win);
  }

  const beam = new THREE.Mesh(new THREE.BoxGeometry(w + 2.2, 1.5, d + 2.2), wood);
  beam.position.y = 2.6 + colH + 0.75;
  g.add(beam);

  const r1 = roof(w, d, Math.min(w, d) * 0.34, 5.5);
  r1.position.y = 2.6 + colH + 1.5;
  g.add(r1);

  const lanterns: THREE.Vector3[] = [];
  for (let i = 0; i < 4; i++) {
    lanterns.push(new THREE.Vector3(-w * 0.38 + (i / 3) * w * 0.76, 2.6 + colH - 1.1, -d / 2 - 2.6));
  }

  if (tiers === 2) {
    const uw = w * 0.64;
    const ud = d * 0.64;
    const upY = r1.position.y + colH * 0.38 + 1.2;
    const up = new THREE.Mesh(new THREE.BoxGeometry(uw, colH * 0.72, ud), woodDark);
    up.position.y = upY;
    g.add(up);
    const upWin = new THREE.Mesh(new THREE.PlaneGeometry(uw * 0.68, colH * 0.44), windowMat);
    upWin.position.set(0, upY, -ud / 2 - 0.06);
    upWin.rotation.y = Math.PI;
    g.add(upWin);
    const balcony = new THREE.Mesh(new THREE.BoxGeometry(w * 0.74, 1.0, d * 0.74), wood);
    balcony.position.y = r1.position.y + 1.8;
    g.add(balcony);
    const bRail = balustrade(w * 0.74, d * 0.74, 1.6);
    bRail.position.y = r1.position.y + 2.3;
    g.add(bRail);
    const r2 = roof(uw, ud, Math.min(w, d) * 0.28, 4.5);
    r2.position.y = upY + colH * 0.36;
    g.add(r2);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(1.0, 7.5, 8), gold);
    spire.position.y = r2.position.y + Math.min(w, d) * 0.28 + 4.2;
    g.add(spire);
    for (let i = 0; i < 2; i++) {
      lanterns.push(new THREE.Vector3(-uw * 0.36 + i * uw * 0.72, upY + colH * 0.12, -ud / 2 - 2.2));
    }
  }
  addLanterns(g, lanterns);
  return g;
}

/** Carved white stone balustrade around a rectangle, with lotus post caps. */
function balustrade(w: number, d: number, h = 2.6, openFrontGap = 0): THREE.Group {
  const g = new THREE.Group();
  const posts: THREE.Vector3[] = [];
  const step = 3.4;
  for (let x = -w / 2; x <= w / 2 + 0.01; x += step) {
    if (openFrontGap <= 0 || Math.abs(x) >= openFrontGap / 2) posts.push(new THREE.Vector3(x, 0, -d / 2));
    posts.push(new THREE.Vector3(x, 0, d / 2));
  }
  for (let z = -d / 2 + step; z < d / 2 - 0.01; z += step) {
    posts.push(new THREE.Vector3(-w / 2, 0, z), new THREE.Vector3(w / 2, 0, z));
  }
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.65, h, 0.65), stone, posts.length);
  const caps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.42, 8, 6), stone, posts.length);
  const m = new THREE.Matrix4();
  posts.forEach((p, i) => {
    inst.setMatrixAt(i, m.makeTranslation(p.x, h / 2, p.z));
    caps.setMatrixAt(i, m.makeTranslation(p.x, h + 0.2, p.z));
  });
  g.add(inst, caps);
  const addRail = (len: number, x: number, z: number, rot: number) => {
    if (len <= 0.5) return;
    const top = new THREE.Mesh(new THREE.BoxGeometry(len, 0.45, 0.8), stone);
    top.position.set(x, h * 0.86, z);
    top.rotation.y = rot;
    const mid = new THREE.Mesh(new THREE.BoxGeometry(len, 0.3, 0.45), stoneDark);
    mid.position.set(x, h * 0.42, z);
    mid.rotation.y = rot;
    g.add(top, mid);
  };
  if (openFrontGap > 0) {
    const wing = (w - openFrontGap) / 2;
    addRail(wing, -w / 2 + wing / 2, -d / 2, 0);
    addRail(wing, w / 2 - wing / 2, -d / 2, 0);
  } else {
    addRail(w, 0, -d / 2, 0);
  }
  addRail(w, 0, d / 2, 0);
  addRail(d, -w / 2, 0, Math.PI / 2);
  addRail(d, w / 2, 0, Math.PI / 2);
  return g;
}

/** A mountaintop palace complex with courtyard, flanking corridors, front gate, and grand stairway. */
export function createTemple(): THREE.Group {
  const g = new THREE.Group();

  // Main upper stone terrace & retaining walls.
  const terrace = new THREE.Mesh(new THREE.BoxGeometry(132, 18, 106), stoneDark);
  terrace.position.y = -9;
  g.add(terrace);
  const paving = new THREE.Mesh(new THREE.BoxGeometry(130, 0.8, 104), stone);
  paving.position.y = 0.4;
  g.add(paving);
  const rail = balustrade(128, 102, 2.7, 22);
  rail.position.y = 0.8;
  g.add(rail);

  // Main two-tier central hall + flanking side halls + covered colonnade galleries.
  const main = hall(48, 28, 12, 2);
  main.position.set(0, 0.8, 20);
  g.add(main);
  for (const s of [-1, 1]) {
    const side = hall(24, 17, 8.5, 1);
    side.position.set(s * 44, 0.8, 6);
    side.rotation.y = s * Math.PI * 0.5;
    g.add(side);

    // Covered gallery linking main hall to side pavilion.
    const gal = new THREE.Mesh(new THREE.BoxGeometry(16, 6.5, 8), woodDark);
    gal.position.set(s * 32, 4.0, 18);
    g.add(gal);
    const galRoof = roof(17, 8, 3.2, 2.2);
    galRoof.position.set(s * 32, 7.2, 18);
    g.add(galRoof);
  }

  // Ornate bronze three-legged incense censer (Ding) + warm brazier glow in the courtyard.
  const burner = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 2.3, 3.6, 10), bronze);
  burner.position.set(0, 2.8, -14);
  g.add(burner);
  const burnerRim = new THREE.Mesh(new THREE.TorusGeometry(2.0, 0.28, 8, 16), gold);
  burnerRim.rotation.x = Math.PI / 2;
  burnerRim.position.set(0, 4.5, -14);
  g.add(burnerRim);
  const burnerRoof = new THREE.Mesh(new THREE.ConeGeometry(2.8, 2.4, 8), gold);
  burnerRoof.position.set(0, 6.2, -14);
  g.add(burnerRoof);
  const ember = new THREE.Mesh(new THREE.SphereGeometry(1.1, 10, 8), lanternMat);
  ember.position.set(0, 4.6, -14);
  g.add(ember);

  // Courtyard planter boxes & bonsai pines.
  const courtyardPines: THREE.Vector3[] = [];
  for (const [px, pz] of [[-18, -22], [18, -22], [-22, -4], [22, -4]]) {
    const planter = new THREE.Mesh(new THREE.BoxGeometry(8, 1.4, 8), stoneDark);
    planter.position.set(px, 1.5, pz);
    g.add(planter);
    courtyardPines.push(new THREE.Vector3(px, 2.1, pz));
  }
  g.add(createPines(courtyardPines, 42));

  // Grand front stairway descending to a lower Shanmen mountain-gate terrace.
  const stairGroup = new THREE.Group();
  for (let i = 0; i < 14; i++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(20, 2.0, 4.2), stone);
    step.position.set(0, -0.5 - i * 1.8, -53 - i * 3.8);
    stairGroup.add(step);
    for (const s of [-1, 1]) {
      const cheek = new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.8, 4.2), stoneDark);
      cheek.position.set(s * 10.6, 0.2 - i * 1.8, -53 - i * 3.8);
      stairGroup.add(cheek);
    }
  }
  g.add(stairGroup);

  // Lower mountain-gate terrace & Shanmen gatehouse framing the arrival path.
  const gateTerrace = new THREE.Mesh(new THREE.BoxGeometry(58, 14, 34), stoneDark);
  gateTerrace.position.set(0, -32, -120);
  g.add(gateTerrace);
  const gatePave = new THREE.Mesh(new THREE.BoxGeometry(56, 0.8, 32), stone);
  gatePave.position.set(0, -24.6, -120);
  g.add(gatePave);
  const gateRail = balustrade(54, 30, 2.2, 18);
  gateRail.position.set(0, -24.2, -120);
  g.add(gateRail);
  const gateHall = hall(26, 12, 8.5, 1);
  gateHall.position.set(0, -24.2, -120);
  g.add(gateHall);

  return shadow(g);
}

/** Twisted xianxia cliff pines with multi-tiered needle pads (instanced). */
export function createPines(points: THREE.Vector3[], seed = 1): THREE.Group {
  const g = new THREE.Group();
  if (!points.length) return g;
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const trunkGeo = new THREE.CylinderGeometry(0.42, 1.05, 10.5, 6).translate(0, 5.25, 0);
  // Layered flat cloud-like needle pad instead of a plain sphere.
  const padGeo = new THREE.CylinderGeometry(3.8, 4.8, 1.5, 8).scale(1.15, 1.0, 0.95);
  const trunks = new THREE.InstancedMesh(trunkGeo, woodDark, points.length);
  const padCount = 3;
  const canopies = new THREE.InstancedMesh(padGeo, new THREE.MeshStandardMaterial({ color: '#3b5a34', roughness: 0.86, flatShading: true }), points.length * padCount);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const sc = new THREE.Vector3();
  const c = new THREE.Color();
  const colA = new THREE.Color('#2d4d2e');
  const colB = new THREE.Color('#5a7c3d');
  points.forEach((p, i) => {
    const size = 0.75 + rand() * 1.15;
    e.set((rand() - 0.5) * 0.75, rand() * 6.28, (rand() - 0.5) * 0.75);
    q.setFromEuler(e);
    m.compose(p, q, sc.set(size, size, size));
    trunks.setMatrixAt(i, m);
    for (let k = 0; k < padCount; k++) {
      const a = rand() * Math.PI * 2;
      const spread = (k === 2 ? 0.5 : 2.6 + rand() * 2.2) * size;
      const off = new THREE.Vector3(Math.cos(a) * spread, (7.6 + k * 2.3) * size, Math.sin(a) * spread).applyQuaternion(q);
      const padScale = size * (1.15 - k * 0.22);
      m.compose(p.clone().add(off), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * 6.28), sc.set(padScale, size, padScale * (0.85 + rand() * 0.3)));
      canopies.setMatrixAt(i * padCount + k, m);
      canopies.setColorAt(i * padCount + k, c.copy(colA).lerp(colB, rand()));
    }
  });
  trunks.castShadow = canopies.castShadow = true;
  canopies.receiveShadow = true;
  g.add(trunks, canopies);
  return g;
}
