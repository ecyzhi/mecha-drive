import * as THREE from 'three';

const stone = new THREE.MeshStandardMaterial({ color: '#d9d2c4', roughness: 0.85 });
const stoneDark = new THREE.MeshStandardMaterial({ color: '#9c9487', roughness: 0.9 });
const wood = new THREE.MeshStandardMaterial({ color: '#8e2f24', roughness: 0.6 });
const woodDark = new THREE.MeshStandardMaterial({ color: '#4a2620', roughness: 0.7 });
const tile = new THREE.MeshStandardMaterial({ color: '#7a3a2c', roughness: 0.55, metalness: 0.1, flatShading: true });
const tileEdge = new THREE.MeshStandardMaterial({ color: '#2f6b5e', roughness: 0.5, flatShading: true });
const roofUnder = new THREE.MeshStandardMaterial({ color: '#3a2320', roughness: 0.8, side: THREE.BackSide });
const gold = new THREE.MeshStandardMaterial({ color: '#d9a74a', roughness: 0.3, metalness: 0.9 });
const lanternMat = new THREE.MeshStandardMaterial({ color: '#ff5a3a', emissive: '#ff3a1a', emissiveIntensity: 2.4 });

function shadow<T extends THREE.Object3D>(o: T): T {
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  return o;
}

/** A hipped roof with flared, upturned eaves. */
function roof(w: number, d: number, h: number, overhang: number): THREE.Group {
  const g = new THREE.Group();
  const W = w + overhang * 2;
  const D = d + overhang * 2;
  // Curved roof surface: a grid lifted toward the ridge with a concave profile.
  const seg = 14;
  const geo = new THREE.PlaneGeometry(W, D, seg, seg).rotateX(-Math.PI / 2);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const ridgeHalf = Math.max(0, (W - D) / 2) * 0.9;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    const dx = Math.max(0, Math.abs(x) - ridgeHalf) / (W / 2 - ridgeHalf);
    const dz = Math.abs(z) / (D / 2);
    const t = Math.min(1, Math.max(dx, dz)); // 0 at ridge, 1 at eave
    const corner = Math.pow(Math.min(dx, dz), 3) * h * 0.35; // corners turn up
    p.setY(i, h * Math.pow(1 - t, 1.6) + corner);
  }
  geo.computeVertexNormals();
  const surf = new THREE.Mesh(geo, tile);
  g.add(surf);
  const under = new THREE.Mesh(geo, roofUnder);
  under.position.y = -0.6;
  g.add(under);
  const trimInner = new THREE.Mesh(new THREE.BoxGeometry(W * 0.9, 1.2, D * 0.9), woodDark);
  trimInner.position.y = -0.2;
  g.add(trimInner);
  // Ridge and finials
  const ridge = new THREE.Mesh(new THREE.BoxGeometry(ridgeHalf * 2 + 2, 1.6, 1.4), tileEdge);
  ridge.position.y = h + 0.6;
  g.add(ridge);
  for (const s of [-1, 1]) {
    const fin = new THREE.Mesh(new THREE.ConeGeometry(0.9, 3.2, 6), gold);
    fin.position.set(s * (ridgeHalf + 1), h + 2.4, 0);
    g.add(fin);
  }
  return g;
}

function hall(w: number, d: number, colH: number, tiers: 1 | 2): THREE.Group {
  const g = new THREE.Group();
  const podium = new THREE.Mesh(new THREE.BoxGeometry(w + 6, 2.4, d + 6), stone);
  podium.position.y = 1.2;
  g.add(podium);
  const cols = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.7, 0.8, colH, 10), wood, 64);
  const m = new THREE.Matrix4();
  let n = 0;
  const nx = Math.max(3, Math.round(w / 6));
  const nz = Math.max(2, Math.round(d / 6));
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= nz; j++) {
      if (i !== 0 && i !== nx && j !== 0 && j !== nz) continue;
      cols.setMatrixAt(n++, m.makeTranslation(-w / 2 + (i / nx) * w, 2.4 + colH / 2, -d / 2 + (j / nz) * d));
    }
  }
  cols.count = n;
  g.add(cols);
  const walls = new THREE.Mesh(new THREE.BoxGeometry(w - 2.5, colH * 0.92, d - 2.5), woodDark);
  walls.position.y = 2.4 + colH * 0.46;
  g.add(walls);
  // Lattice windows glow faintly warm
  const win = new THREE.Mesh(
    new THREE.PlaneGeometry(w * 0.6, colH * 0.45),
    new THREE.MeshStandardMaterial({ color: '#f4c27a', emissive: '#ff9c40', emissiveIntensity: 0.6 }),
  );
  win.position.set(0, 2.4 + colH * 0.5, -(d - 2.5) / 2 - 0.05);
  win.rotation.y = Math.PI;
  g.add(win);
  const beam = new THREE.Mesh(new THREE.BoxGeometry(w + 1.6, 1.6, d + 1.6), wood);
  beam.position.y = 2.4 + colH + 0.8;
  g.add(beam);
  const r1 = roof(w, d, Math.min(w, d) * 0.32, 5);
  r1.position.y = 2.4 + colH + 1.6;
  g.add(r1);
  if (tiers === 2) {
    const up = new THREE.Mesh(new THREE.BoxGeometry(w * 0.62, colH * 0.7, d * 0.62), wood);
    up.position.y = r1.position.y + colH * 0.35 + 1;
    g.add(up);
    const balcony = new THREE.Mesh(new THREE.BoxGeometry(w * 0.7, 0.8, d * 0.7), woodDark);
    balcony.position.y = r1.position.y + 1.2;
    g.add(balcony);
    const r2 = roof(w * 0.62, d * 0.62, Math.min(w, d) * 0.26, 4);
    r2.position.y = up.position.y + colH * 0.35;
    g.add(r2);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(0.9, 7, 8), gold);
    spire.position.y = r2.position.y + Math.min(w, d) * 0.26 + 4;
    g.add(spire);
  }
  // Hanging red lanterns along the front eave
  for (let i = 0; i < 4; i++) {
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.9, 12, 8), lanternMat);
    l.scale.y = 1.25;
    l.position.set(-w * 0.36 + (i / 3) * w * 0.72, 2.4 + colH - 1.2, -d / 2 - 2);
    g.add(l);
  }
  return g;
}

/** Balustrade around a rectangle. */
function balustrade(w: number, d: number): THREE.Group {
  const g = new THREE.Group();
  const posts: THREE.Vector3[] = [];
  const step = 3.2;
  for (let x = -w / 2; x <= w / 2 + 0.01; x += step) posts.push(new THREE.Vector3(x, 0, -d / 2), new THREE.Vector3(x, 0, d / 2));
  for (let z = -d / 2 + step; z < d / 2 - 0.01; z += step) posts.push(new THREE.Vector3(-w / 2, 0, z), new THREE.Vector3(w / 2, 0, z));
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.7, 2.6, 0.7), stone, posts.length);
  const m = new THREE.Matrix4();
  posts.forEach((p, i) => inst.setMatrixAt(i, m.makeTranslation(p.x, 1.3, p.z)));
  g.add(inst);
  for (const [len, x, z, rot] of [
    [w, 0, -d / 2, 0],
    [w, 0, d / 2, 0],
    [d, -w / 2, 0, Math.PI / 2],
    [d, w / 2, 0, Math.PI / 2],
  ]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.5, 0.9), stone);
    rail.position.set(x, 2.3, z);
    rail.rotation.y = rot;
    g.add(rail);
  }
  return g;
}

/** A mountaintop temple complex. Origin at the summit plateau's centre. */
export function createTemple(): THREE.Group {
  const g = new THREE.Group();
  const terrace = new THREE.Mesh(new THREE.BoxGeometry(120, 14, 96), stoneDark);
  terrace.position.y = -7;
  g.add(terrace);
  const paving = new THREE.Mesh(new THREE.BoxGeometry(118, 0.6, 94), stone);
  paving.position.y = 0.3;
  g.add(paving);
  const rail = balustrade(118, 94);
  rail.position.y = 0.6;
  g.add(rail);

  const main = hall(44, 26, 11, 2);
  main.position.set(0, 0.6, 18);
  g.add(main);
  for (const s of [-1, 1]) {
    const side = hall(22, 16, 8, 1);
    side.position.set(s * 42, 0.6, 14);
    side.rotation.y = s * 0.12;
    g.add(side);
  }
  // Stone incense burner and twisted pines in the courtyard
  const burner = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.2, 4, 8), gold);
  burner.position.set(0, 2.6, -14);
  g.add(burner);
  const burnerRoof = new THREE.Mesh(new THREE.ConeGeometry(2.6, 2, 8), tileEdge);
  burnerRoof.position.set(0, 5.6, -14);
  g.add(burnerRoof);
  // Grand stair down the front cliff
  for (let i = 0; i < 16; i++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(18, 2, 4), stone);
    step.position.set(0, -1 - i * 2, -48 - i * 4);
    g.add(step);
  }
  return shadow(g);
}

/** Twisted cliff pines (instanced). */
export function createPines(points: THREE.Vector3[], seed = 1): THREE.Group {
  const g = new THREE.Group();
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const trunkGeo = new THREE.CylinderGeometry(0.5, 1.1, 10, 5).translate(0, 5, 0);
  const canopyGeo = new THREE.SphereGeometry(1, 7, 5).scale(5, 1.4, 5);
  const trunks = new THREE.InstancedMesh(trunkGeo, woodDark, points.length);
  const canopies = new THREE.InstancedMesh(canopyGeo, new THREE.MeshStandardMaterial({ color: '#3f5a36', roughness: 0.9, flatShading: true }), points.length * 2);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const sc = new THREE.Vector3();
  const c = new THREE.Color();
  points.forEach((p, i) => {
    const size = 0.8 + rand() * 1.2;
    e.set((rand() - 0.5) * 0.9, rand() * 6, (rand() - 0.5) * 0.9);
    q.setFromEuler(e);
    m.compose(p, q, sc.set(size, size, size));
    trunks.setMatrixAt(i, m);
    for (let k = 0; k < 2; k++) {
      const off = new THREE.Vector3((rand() - 0.5) * 6, 8 + k * 3, (rand() - 0.5) * 6).multiplyScalar(size).applyQuaternion(q);
      m.compose(p.clone().add(off), new THREE.Quaternion(), sc.set(size * (1 - k * 0.3), size, size * (1 - k * 0.3)));
      canopies.setMatrixAt(i * 2 + k, m);
      canopies.setColorAt(i * 2 + k, c.set('#36522f').lerp(new THREE.Color('#5d7a3e'), rand()));
    }
  });
  trunks.castShadow = canopies.castShadow = true;
  g.add(trunks, canopies);
  return g;
}
