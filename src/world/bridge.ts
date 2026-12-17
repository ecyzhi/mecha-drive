import * as THREE from 'three';

let stoneMat: THREE.MeshStandardMaterial | null = null;
let trimMat: THREE.MeshStandardMaterial | null = null;
let woodMat: THREE.MeshStandardMaterial | null = null;
let lampMat: THREE.MeshStandardMaterial | null = null;
let goldMat: THREE.MeshStandardMaterial | null = null;

/**
 * An arched Chinese stone footbridge from a to b (deck surface points), with curved
 * soffit ribs, carved marble posts with lotus caps, lacquered rails, and warm lanterns.
 */
export function createBridge(a: THREE.Vector3, b: THREE.Vector3, width = 13): THREE.Group {
  stoneMat ??= new THREE.MeshStandardMaterial({ color: '#cfc4b0', roughness: 0.86 });
  trimMat ??= new THREE.MeshStandardMaterial({ color: '#8c8374', roughness: 0.9 });
  woodMat ??= new THREE.MeshStandardMaterial({ color: '#8a2f24', roughness: 0.65 });
  lampMat ??= new THREE.MeshStandardMaterial({ color: '#ffd38a', emissive: '#ffaa44', emissiveIntensity: 2.6 });
  goldMat ??= new THREE.MeshStandardMaterial({ color: '#d8a648', roughness: 0.3, metalness: 0.9 });

  const g = new THREE.Group();
  const k = width / 9;
  const flat = new THREE.Vector3(b.x - a.x, 0, b.z - a.z);
  const span = flat.length();
  const n = Math.max(10, Math.round(span / 5.5));
  const arch = Math.min(20, span * 0.065);
  const at = (t: number) =>
    new THREE.Vector3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + arch * Math.sin(Math.PI * t), a.z + (b.z - a.z) * t);
  const side = new THREE.Vector3(-flat.z, 0, flat.x).normalize();
  const up = new THREE.Vector3(0, 1, 0);

  const deck = new THREE.InstancedMesh(new THREE.BoxGeometry(width, 1.3 * k, 1), stoneMat, n);
  const edgeCurb = new THREE.InstancedMesh(new THREE.BoxGeometry(width + 0.9 * k, 0.55 * k, 1), trimMat, n);
  const under = new THREE.InstancedMesh(new THREE.BoxGeometry(width * 0.74, 1, 1), trimMat, n);
  const rails = new THREE.InstancedMesh(new THREE.BoxGeometry(0.46 * k, 0.46 * k, 1), woodMat, n * 4);
  const postCount = Math.floor(n / 2) + 1;
  const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.82 * k, 3.3 * k, 0.82 * k), stoneMat, postCount * 2);
  const postCaps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.52 * k, 8, 6), stoneMat, postCount * 2);
  const lamps = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.55 * k, 0.42 * k, 1.15 * k, 8), lampMat, postCount * 2);
  const lampCaps = new THREE.InstancedMesh(new THREE.ConeGeometry(0.75 * k, 0.55 * k, 8), goldMat, postCount * 2);

  const m = new THREE.Matrix4();
  const rot = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  let lampN = 0;
  for (let i = 0; i < n; i++) {
    const t0 = i / n;
    const t1 = (i + 1) / n;
    const p0 = at(t0);
    const p1 = at(t1);
    const mid = p0.clone().lerp(p1, 0.5);
    rot.lookAt(p1, p0, up);
    q.setFromRotationMatrix(rot);
    const segLen = p0.distanceTo(p1) * 1.04;
    deck.setMatrixAt(i, m.compose(p.copy(mid).addScaledVector(up, -0.65 * k), q, s.set(1, 1, segLen)));
    edgeCurb.setMatrixAt(i, m.compose(p.copy(mid).addScaledVector(up, -0.25 * k), q, s.set(1, 1, segLen)));
    const tm = (t0 + t1) / 2;
    const depth = (1.1 + 12.5 * Math.pow(1 - Math.sin(Math.PI * tm), 2.1)) * k;
    under.setMatrixAt(i, m.compose(p.copy(mid).addScaledVector(up, -1.3 * k - depth / 2), q, s.set(1, depth, segLen)));
    for (const sd of [-1, 1]) {
      const idx = i * 4 + (sd > 0 ? 2 : 0);
      const rpTop = p.copy(mid).addScaledVector(side, sd * (width / 2 - 0.42 * k)).addScaledVector(up, 2.65 * k);
      rails.setMatrixAt(idx, m.compose(rpTop, q, s.set(1, 1, segLen)));
      const rpMid = p.copy(mid).addScaledVector(side, sd * (width / 2 - 0.42 * k)).addScaledVector(up, 1.35 * k);
      rails.setMatrixAt(idx + 1, m.compose(rpMid, q, s.set(1, 0.7, segLen)));
    }
  }
  for (let j = 0; j < postCount; j++) {
    const t = Math.min(1, (j * 2) / n);
    const base = at(t);
    for (const sd of [-1, 1]) {
      const idx = j * 2 + (sd > 0 ? 1 : 0);
      const pp = base.clone().addScaledVector(side, sd * (width / 2 - 0.42 * k)).addScaledVector(up, 1.65 * k);
      posts.setMatrixAt(idx, m.compose(pp, q.identity(), s.set(1, 1, 1)));
      postCaps.setMatrixAt(idx, m.compose(pp.clone().addScaledVector(up, 1.85 * k), q.identity(), s.set(1, 1, 1)));
      if (j % 3 === 0) {
        lamps.setMatrixAt(lampN, m.compose(pp.clone().addScaledVector(up, 2.55 * k), q.identity(), s.set(1, 1, 1)));
        lampCaps.setMatrixAt(lampN, m.compose(pp.clone().addScaledVector(up, 3.3 * k), q.identity(), s.set(1, 1, 1)));
        lampN++;
      }
    }
  }
  lamps.count = lampCaps.count = lampN;
  for (const mesh of [deck, edgeCurb, under, rails, posts, postCaps, lamps, lampCaps]) {
    mesh.castShadow = mesh !== lamps;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    g.add(mesh);
  }
  return g;
}
