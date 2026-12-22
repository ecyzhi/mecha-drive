import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Instanced parts with at most this many triangles in all are baked in with the rest. */
const BAKE_LIMIT = 30000;

/**
 * Bakes the still parts of a set piece into one mesh per material. Buildings are made of
 * hundreds of small boxes, and each one costs the CPU a draw call every frame, which is what
 * slows phones down. The result looks the same. `keep` marks meshes that move on their own.
 */
export function mergeStatic(root: THREE.Object3D, keep: (o: THREE.Object3D) => boolean = () => false): THREE.Object3D {
  root.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert();
  const buckets = new Map<string, { sample: THREE.Mesh; mat: THREE.Material; geos: THREE.BufferGeometry[] }>();
  const done: THREE.Mesh[] = [];
  const rel = new THREE.Matrix4();
  const inst = new THREE.Matrix4();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible || keep(mesh)) return;
    const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[];
    if (mats.some((m) => m.transparent)) return; // drawn back to front, so these stay separate
    const im = mesh as THREE.InstancedMesh;
    const tris = (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
    if (im.isInstancedMesh && (im.instanceColor || im.count * tris > BAKE_LIMIT)) return;

    rel.multiplyMatrices(toRoot, mesh.matrixWorld);
    const all = mesh.geometry.index ? Array.from(mesh.geometry.index.array) : Array.from({ length: mesh.geometry.attributes.position.count }, (_, k) => k);
    const parts = Array.isArray(mesh.material)
      ? mesh.geometry.groups.map((g) => ({ mat: mats[g.materialIndex ?? 0], idx: all.slice(g.start, g.start + g.count) }))
      : [{ mat: mats[0], idx: all }];
    for (const { mat, idx } of parts) {
      // Only the attributes this material reads, so geometries from different builders match.
      const names = ['position', 'normal'];
      if (mat.map || mat.emissiveMap || mat.normalMap || mat.roughnessMap) names.push('uv');
      if (mat.vertexColors) names.push('color');
      const key = [mat.uuid, mesh.castShadow, mesh.receiveShadow, mesh.renderOrder].join();
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = { sample: mesh, mat, geos: [] }));
      const copies = im.isInstancedMesh ? im.count : 1;
      for (let i = 0; i < copies; i++) {
        const g = new THREE.BufferGeometry();
        for (const n of names) g.setAttribute(n, mesh.geometry.attributes[n].clone());
        const m = im.isInstancedMesh ? (im.getMatrixAt(i, inst), inst.premultiply(rel)) : rel;
        const tri = idx.slice();
        // A mirrored part turns its triangles inside out; swap two corners to turn them back.
        if (m.determinant() < 0) for (let k = 0; k < tri.length; k += 3) [tri[k], tri[k + 1]] = [tri[k + 1], tri[k]];
        g.setIndex(tri);
        g.applyMatrix4(m);
        b.geos.push(g);
      }
    }
    done.push(mesh);
  });
  for (const m of done) m.removeFromParent();
  for (const { sample, mat, geos } of buckets.values()) {
    const mesh = new THREE.Mesh(mergeGeometries(geos), mat);
    mesh.castShadow = sample.castShadow;
    mesh.receiveShadow = sample.receiveShadow;
    mesh.renderOrder = sample.renderOrder;
    root.add(mesh);
  }
  return root;
}
