import * as THREE from 'three';
import { mulberry32 } from '../core/noise';

const stone = new THREE.MeshStandardMaterial({ color: '#ddd3c2', roughness: 0.84 });
const darkStone = new THREE.MeshStandardMaterial({ color: '#8a8174', roughness: 0.9 });
const lacquer = new THREE.MeshStandardMaterial({ color: '#992c26', roughness: 0.56, metalness: 0.1 });
const jade = new THREE.MeshStandardMaterial({ color: '#276b5d', roughness: 0.48, metalness: 0.12 });
const roofTile = new THREE.MeshStandardMaterial({ color: '#7a3529', roughness: 0.54, metalness: 0.1 });
const gold = new THREE.MeshStandardMaterial({ color: '#dca948', roughness: 0.28, metalness: 0.92 });
const glowGold = new THREE.MeshStandardMaterial({ color: '#ffd680', emissive: '#ffae42', emissiveIntensity: 3.1 });
const glowCyan = new THREE.MeshStandardMaterial({
  color: '#7fe9ff',
  emissive: '#38cfff',
  emissiveIntensity: 2.3,
  roughness: 0.15,
  metalness: 0.2,
  transparent: true,
  opacity: 0.86,
  flatShading: true,
});

function shadowed<T extends THREE.Object3D>(o: T): T {
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  return o;
}

/** An octagonal upturned Chinese pagoda roof tier. */
function pagodaRoofGeo(innerR: number, outerR: number, h: number): THREE.BufferGeometry {
  const geo = new THREE.ConeGeometry(outerR, h, 8, 5, true);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const t = Math.min(1, Math.max(0, 0.5 - y / h)); // 0 at apex, 1 at eave
    const a = Math.atan2(z, x);
    // Concave sweep + upturned corner tips at octagon vertices.
    const oct = Math.abs(Math.cos(a * 4));
    const lift = Math.pow(t, 2.2) * h * (0.28 + 0.18 * oct);
    const rScale = t < 0.01 ? innerR / Math.max(1, outerR) : Math.pow(t, 0.82);
    const curR = Math.hypot(x, z);
    const targetR = curR > 1e-4 ? outerR * rScale : 0;
    const f = curR > 1e-4 ? targetR / curR : 0;
    p.setXYZ(i, x * f, h * (1 - t) - h * 0.5 + lift, z * f);
  }
  geo.computeVertexNormals();
  return geo;
}

/** A tiered octagonal pagoda tower with flared upturned eaves and hanging lanterns. */
export function createLanternSpire(): THREE.Group {
  const g = new THREE.Group();
  const tiers = 7;
  let y = 0;
  const lanternPositions: THREE.Vector3[] = [];

  // Two-tier octagonal carved stone plinth.
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(124, 144, 24, 8), darkStone));
  const plinth2 = new THREE.Mesh(new THREE.CylinderGeometry(96, 112, 16, 8), stone);
  plinth2.position.y = 20;
  g.add(plinth2);
  y = 28;

  for (let i = 0; i < tiers; i++) {
    const r = 68 - i * 6.5;
    const h = 44 - i * 2.2;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.8, r * 0.86, h, 8), i % 2 ? stone : lacquer);
    body.position.y = y + h / 2;
    g.add(body);

    // Jade-teal bracket cornice below the eave.
    const cornice = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.94, r * 0.84, 7, 8), jade);
    cornice.position.y = y + h + 2;
    g.add(cornice);

    y += h;
    const roof = new THREE.Mesh(pagodaRoofGeo(r * 0.55, r * 1.48, 22), roofTile);
    roof.position.y = y + 11;
    g.add(roof);

    const trim = new THREE.Mesh(new THREE.TorusGeometry(r * 1.44, 1.5, 6, 8), gold);
    trim.rotation.x = Math.PI / 2;
    trim.rotation.z = Math.PI / 8;
    trim.position.y = y + 5.5;
    g.add(trim);

    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
      lanternPositions.push(new THREE.Vector3(Math.cos(a) * r * 1.42, y - 4, Math.sin(a) * r * 1.42));
    }
    y += 18;
  }

  // Golden lotus pedestal & spire finial.
  const spire = new THREE.Mesh(new THREE.ConeGeometry(13, 128, 8), gold);
  spire.position.y = y + 64;
  g.add(spire);
  for (let k = 0; k < 3; k++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(14 - k * 3.5, 1.8, 8, 16), gold);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y + 16 + k * 24;
    g.add(ring);
  }
  const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(9.5, 2), glowGold);
  orb.position.y = y + 136;
  g.add(orb);

  const lanterns = new THREE.InstancedMesh(new THREE.SphereGeometry(3.2, 8, 6).scale(1, 1.3, 1), glowGold, lanternPositions.length);
  const m = new THREE.Matrix4();
  lanternPositions.forEach((p, i) => lanterns.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
  g.add(lanterns);
  return shadowed(g);
}

/** A colossal standing stone Halo Arch with concentric gold-and-cyan rings and floating rune blocks. */
export function createHaloArch(radius = 260): THREE.Group {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, radius * 0.085, 12, 72), stone);
  g.add(ring);
  const outerRim = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.07, radius * 0.02, 8, 96), darkStone);
  g.add(outerRim);
  const inner = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.92, radius * 0.022, 8, 96), gold);
  g.add(inner);
  const energyRing = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.88, radius * 0.008, 6, 96), glowCyan);
  g.add(energyRing);

  const runeCount = 36;
  const runes = new THREE.InstancedMesh(new THREE.BoxGeometry(8, 24, 7), glowGold, runeCount);
  const stones = new THREE.InstancedMesh(new THREE.BoxGeometry(18, 34, 42), darkStone, 12);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (let i = 0; i < runeCount; i++) {
    const a = (i / runeCount) * Math.PI * 2;
    q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), a);
    m.compose(
      new THREE.Vector3(Math.cos(a) * radius * 1.06, Math.sin(a) * radius * 1.06, radius * 0.06),
      q,
      new THREE.Vector3(1, 1, 1),
    );
    runes.setMatrixAt(i, m);
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), a);
    m.compose(new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0), q, new THREE.Vector3(1, 1, 1));
    stones.setMatrixAt(i, m);
  }
  g.add(runes, stones);

  const membrane = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 0.88, 64),
    new THREE.MeshBasicMaterial({
      color: '#bfefff',
      transparent: true,
      opacity: 0.09,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  g.add(membrane);

  const ped = new THREE.Mesh(new THREE.BoxGeometry(radius * 0.56, radius * 0.28, radius * 0.34), darkStone);
  ped.position.y = -radius - radius * 0.04;
  g.add(ped);
  shadowed(g);
  membrane.castShadow = false;
  return g;
}

/** Clusters of glowing crystals. */
export function createCrystals(points: THREE.Vector3[], seed: number, scale = 1): THREE.InstancedMesh {
  const rand = mulberry32(seed);
  const geo = new THREE.OctahedronGeometry(1, 0);
  geo.scale(0.45, 1.65, 0.45);
  const inst = new THREE.InstancedMesh(geo, glowCyan, points.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  points.forEach((p, i) => {
    const s = (8 + rand() * 26) * scale;
    e.set((rand() - 0.5) * 0.6, rand() * Math.PI, (rand() - 0.5) * 0.6);
    q.setFromEuler(e);
    m.compose(new THREE.Vector3(p.x, p.y + s * 0.9, p.z), q, new THREE.Vector3(s, s, s));
    inst.setMatrixAt(i, m);
  });
  inst.castShadow = true;
  return inst;
}

/** Sun Shrine: a circular tiered celestial rotunda with crimson columns, octagonal roof crown, and floating altar. */
export function createRuins(seed: number, radius = 112): THREE.Group {
  const rand = mulberry32(seed);
  const g = new THREE.Group();

  // Two-tier circular stone dais.
  const baseFloor = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.22, radius * 1.28, 7, 24), darkStone);
  baseFloor.position.y = 0;
  g.add(baseFloor);
  const floor = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.05, radius * 1.08, 5, 24), stone);
  floor.position.y = 5.5;
  g.add(floor);

  const count = 8;
  const colH = 68;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const x = Math.cos(a) * radius * 0.85;
    const z = Math.sin(a) * radius * 0.85;
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(8.5, 10, 5, 8), stone);
    plinth.position.set(x, 10, z);
    g.add(plinth);
    const col = new THREE.Mesh(new THREE.CylinderGeometry(5.5, 6.2, colH, 10), lacquer);
    col.position.set(x, 12 + colH / 2, z);
    g.add(col);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(8, 6.2, 4, 8), gold);
    cap.position.set(x, 12 + colH, z);
    g.add(cap);
  }

  // Open-center octagonal ring beam & upturned crown eaves framing the floating crystal.
  const ringBeam = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.85, 6.5, 8, 8), jade);
  ringBeam.rotation.x = Math.PI / 2;
  ringBeam.rotation.z = Math.PI / 8;
  ringBeam.position.y = 12 + colH + 4;
  g.add(ringBeam);
  const crown = new THREE.Mesh(pagodaRoofGeo(radius * 0.58, radius * 1.15, 26), roofTile);
  crown.position.y = 12 + colH + 17;
  g.add(crown);

  // Decorative outer broken monoliths.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    const h = 22 + rand() * 34;
    const st = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 5.5, h, 7), darkStone);
    st.position.set(Math.cos(a) * radius * 1.14, h / 2 + 2, Math.sin(a) * radius * 1.14);
    st.rotation.z = (rand() - 0.5) * 0.14;
    g.add(st);
  }

  const altar = new THREE.Mesh(new THREE.OctahedronGeometry(18, 0), glowGold);
  altar.position.y = 48;
  altar.name = 'altar';
  g.add(altar);
  return shadowed(g);
}

/** Shared materials so other modules can reuse the look. */
export const landmarkMaterials = { stone, darkStone, lacquer, gold, glowGold, glowCyan };
