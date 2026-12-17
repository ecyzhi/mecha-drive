import * as THREE from 'three';
import { mulberry32 } from '../core/noise';

const stone = new THREE.MeshStandardMaterial({ color: '#d8cdbb', roughness: 0.85, flatShading: true });
const darkStone = new THREE.MeshStandardMaterial({ color: '#8f8577', roughness: 0.9, flatShading: true });
const lacquer = new THREE.MeshStandardMaterial({ color: '#9b2d2a', roughness: 0.55, metalness: 0.1, flatShading: true });
const gold = new THREE.MeshStandardMaterial({ color: '#d9a74a', roughness: 0.3, metalness: 0.9 });
const glowGold = new THREE.MeshStandardMaterial({ color: '#ffd37a', emissive: '#ffb347', emissiveIntensity: 3 });
const glowCyan = new THREE.MeshStandardMaterial({
  color: '#7fe9ff',
  emissive: '#38cfff',
  emissiveIntensity: 2.2,
  roughness: 0.15,
  metalness: 0.2,
  transparent: true,
  opacity: 0.85,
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

/** A tiered tower with lantern-lit eaves. Returns the group (origin at its base). */
export function createLanternSpire(): THREE.Group {
  const g = new THREE.Group();
  const tiers = 8;
  let y = 0;
  const lanternPositions: THREE.Vector3[] = [];
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(120, 140, 30, 8), darkStone));
  y = 15;
  for (let i = 0; i < tiers; i++) {
    const r = 70 - i * 6.5;
    const h = 46 - i * 2;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.82, r * 0.9, h, 8), i % 2 ? stone : lacquer);
    body.position.y = y + h / 2;
    g.add(body);
    y += h;
    const roof = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.75, r * 1.45, 14, 8, 1), darkStone);
    roof.position.y = y + 7;
    g.add(roof);
    const trim = new THREE.Mesh(new THREE.TorusGeometry(r * 1.42, 1.6, 6, 8), gold);
    trim.rotation.x = Math.PI / 2;
    trim.rotation.z = Math.PI / 8;
    trim.position.y = y + 1;
    g.add(trim);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
      lanternPositions.push(new THREE.Vector3(Math.cos(a) * r * 1.42, y - 6, Math.sin(a) * r * 1.42));
    }
    y += 14;
  }
  const spire = new THREE.Mesh(new THREE.ConeGeometry(12, 140, 8), gold);
  spire.position.y = y + 70;
  g.add(spire);
  const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(9, 2), glowGold);
  orb.position.y = y + 150;
  g.add(orb);

  const lanterns = new THREE.InstancedMesh(new THREE.OctahedronGeometry(3.2, 0), glowGold, lanternPositions.length);
  const m = new THREE.Matrix4();
  lanternPositions.forEach((p, i) => lanterns.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
  g.add(lanterns);
  return shadowed(g);
}

/** A colossal standing stone ring with a faint energy membrane. */
export function createHaloArch(radius = 260): THREE.Group {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, radius * 0.085, 10, 64), stone);
  g.add(ring);
  const inner = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.93, radius * 0.018, 6, 96), gold);
  g.add(inner);
  const runeCount = 36;
  const runes = new THREE.InstancedMesh(new THREE.BoxGeometry(8, 22, 6), glowGold, runeCount);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (let i = 0; i < runeCount; i++) {
    const a = (i / runeCount) * Math.PI * 2;
    q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), a);
    m.compose(
      new THREE.Vector3(Math.cos(a) * radius * 1.07, Math.sin(a) * radius * 1.07, radius * 0.06),
      q,
      new THREE.Vector3(1, 1, 1),
    );
    runes.setMatrixAt(i, m);
  }
  g.add(runes);
  const membrane = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 0.92, 64),
    new THREE.MeshBasicMaterial({
      color: '#ffe2a8',
      transparent: true,
      opacity: 0.07,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  g.add(membrane);
  // Broken pedestal blocks below the ring
  const ped = new THREE.Mesh(new THREE.BoxGeometry(radius * 0.5, radius * 0.25, radius * 0.3), darkStone);
  ped.position.y = -radius - radius * 0.05;
  g.add(ped);
  shadowed(g);
  membrane.castShadow = false;
  return g;
}

/** Clusters of glowing crystals. */
export function createCrystals(points: THREE.Vector3[], seed: number, scale = 1): THREE.InstancedMesh {
  const rand = mulberry32(seed);
  const geo = new THREE.OctahedronGeometry(1, 0);
  geo.scale(0.45, 1.6, 0.45);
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

/** A ring of broken columns, like an open-air shrine. */
export function createRuins(seed: number, radius = 110): THREE.Group {
  const rand = mulberry32(seed);
  const g = new THREE.Group();
  const count = 12;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const h = 40 + rand() * 90;
    const col = new THREE.Mesh(new THREE.CylinderGeometry(8, 9, h, 7), i % 3 === 0 ? darkStone : stone);
    col.position.set(Math.cos(a) * radius, h / 2, Math.sin(a) * radius);
    col.rotation.z = (rand() - 0.5) * 0.12;
    g.add(col);
    if (rand() > 0.5) {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(24, 8, 24), stone);
      cap.position.set(col.position.x, h + 4, col.position.z);
      g.add(cap);
    }
  }
  const floor = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.15, radius * 1.2, 6, 24), stone);
  floor.position.y = 1;
  g.add(floor);
  const altar = new THREE.Mesh(new THREE.OctahedronGeometry(16, 0), glowGold);
  altar.position.y = 40;
  altar.name = 'altar';
  g.add(altar);
  return shadowed(g);
}

/** Shared materials so other modules can reuse the look. */
export const landmarkMaterials = { stone, darkStone, lacquer, gold, glowGold, glowCyan };
