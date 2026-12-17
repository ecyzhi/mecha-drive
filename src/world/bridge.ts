import * as THREE from 'three';

let stoneMat: THREE.MeshStandardMaterial | null = null;
let woodMat: THREE.MeshStandardMaterial | null = null;
let lampMat: THREE.MeshStandardMaterial | null = null;

/**
 * A gently arched stone footbridge from a to b (deck surface points), with a thick
 * arch under each end, posts, timber rails and a few warm lanterns.
 */
export function createBridge(a: THREE.Vector3, b: THREE.Vector3, width = 13): THREE.Group {
  stoneMat ??= new THREE.MeshStandardMaterial({ color: '#c0ae94', roughness: 0.92, flatShading: true });
  woodMat ??= new THREE.MeshStandardMaterial({ color: '#8a322a', roughness: 0.6, metalness: 0.1 });
  lampMat ??= new THREE.MeshStandardMaterial({ color: '#ffd38a', emissive: '#ffb45a', emissiveIntensity: 1.8 });

  const g = new THREE.Group();
  const k = width / 9; // heights scale with the width
  const flat = new THREE.Vector3(b.x - a.x, 0, b.z - a.z);
  const span = flat.length();
  const n = Math.max(8, Math.round(span / 6));
  const arch = Math.min(16, span * 0.05);
  const at = (t: number) =>
    new THREE.Vector3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + arch * Math.sin(Math.PI * t), a.z + (b.z - a.z) * t);
  const side = new THREE.Vector3(-flat.z, 0, flat.x).normalize();
  const up = new THREE.Vector3(0, 1, 0);

  const deck = new THREE.InstancedMesh(new THREE.BoxGeometry(width, 1.4 * k, 1), stoneMat, n);
  const under = new THREE.InstancedMesh(new THREE.BoxGeometry(width * 0.72, 1, 1), stoneMat, n);
  const rails = new THREE.InstancedMesh(new THREE.BoxGeometry(0.45 * k, 0.45 * k, 1), woodMat, n * 2);
  const postCount = Math.floor(n / 2) + 1;
  const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.9 * k, 3.4 * k, 0.9 * k), stoneMat, postCount * 2);
  const lamps = new THREE.InstancedMesh(new THREE.BoxGeometry(0.8 * k, 1.0 * k, 0.8 * k), lampMat, postCount * 2);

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
    const segLen = p0.distanceTo(p1) * 1.03;
    deck.setMatrixAt(i, m.compose(p.copy(mid).addScaledVector(up, -0.7 * k), q, s.set(1, 1, segLen)));
    // The arch under the deck is deep at the ends and thin in the middle.
    const tm = (t0 + t1) / 2;
    const depth = (1.2 + 11 * Math.pow(1 - Math.sin(Math.PI * tm), 2)) * k;
    under.setMatrixAt(i, m.compose(p.copy(mid).addScaledVector(up, -1.4 * k - depth / 2), q, s.set(1, depth, segLen)));
    for (const sd of [-1, 1]) {
      const rp = p.copy(mid).addScaledVector(side, sd * (width / 2 - 0.45 * k)).addScaledVector(up, 2.6 * k);
      rails.setMatrixAt(i * 2 + (sd > 0 ? 1 : 0), m.compose(rp, q, s.set(1, 1, segLen)));
    }
  }
  for (let j = 0; j < postCount; j++) {
    const t = Math.min(1, (j * 2) / n);
    const base = at(t);
    for (const sd of [-1, 1]) {
      const pp = base.clone().addScaledVector(side, sd * (width / 2 - 0.45 * k)).addScaledVector(up, 1.7 * k);
      posts.setMatrixAt(j * 2 + (sd > 0 ? 1 : 0), m.compose(pp, q.identity(), s.set(1, 1, 1)));
      if (j % 3 === 0) {
        lamps.setMatrixAt(lampN++, m.compose(pp.addScaledVector(up, 2.2 * k), q.identity(), s.set(1, 1, 1)));
      }
    }
  }
  lamps.count = lampN;
  for (const mesh of [deck, under, rails, posts, lamps]) {
    mesh.castShadow = mesh !== lamps;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    g.add(mesh);
  }
  return g;
}
