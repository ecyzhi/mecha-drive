import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * The sculpted mech body: a textured mesh reconstructed from a generated turnaround sheet
 * (ComfyUI Pixal3D; see tools/comfy and tools/mech-asset.cjs), skinned at load time onto a
 * small skeleton so the arms, legs and head can move. The wings, thrusters and energy sheets
 * stay procedural in mech.ts.
 *
 * The source mesh is about 1 unit tall, faces +Z and stands on y ≈ −0.495. It is turned to
 * face −Z, scaled to the mech's height and dropped so its soles sit at body y = −lift.
 */

type V3 = [number, number, number];

/** Joints in source-mesh units, for the +x side (the other side is mirrored). */
const J = {
  hip: [0.076, 0.0, 0.045] as V3,
  knee: [0.093, -0.14, 0.04] as V3,
  ankle: [0.12, -0.39, 0.0] as V3,
  toe: [0.13, -0.475, 0.13] as V3,
  shoulder: [0.152, 0.262, 0.02] as V3,
  elbow: [0.163, 0.15, 0.02] as V3,
  hand: [0.18, -0.06, 0.03] as V3,
  neck: [0, 0.37, 0.04] as V3,
};

export type BoneName = 'torso' | 'head' | 'shoulder' | 'elbow' | 'hip' | 'knee' | 'foot';

interface Seg {
  bone: number;
  a: V3;
  b: V3;
  r: number;
}

export interface MechModel {
  mesh: THREE.SkinnedMesh;
  material: THREE.MeshStandardMaterial;
  /** Bones by name; limbs are indexed by side (−1 → 0, +1 → 1). */
  bones: { torso: THREE.Bone; head: THREE.Bone; shoulder: THREE.Bone[]; elbow: THREE.Bone[]; hip: THREE.Bone[]; knee: THREE.Bone[]; foot: THREE.Bone[] };
  /** Recolour the sculpted paint toward a livery (identity for the default Seraph colours). */
  setPaint(primary: THREE.Color, secondary: THREE.Color, trim: THREE.Color, glow: THREE.Color): void;
}

const segDist = (p: THREE.Vector3, s: Seg, A: THREE.Vector3, B: THREE.Vector3) => {
  A.set(...s.a);
  B.set(...s.b);
  const ab = B.sub(A);
  const t = THREE.MathUtils.clamp(p.clone().sub(A).dot(ab) / ab.lengthSq(), 0, 1);
  return p.distanceTo(A.addScaledVector(ab, t)) / s.r;
};

/**
 * The sculpt's feet stand on square block heels, like shoes. The concept has a heel spike that
 * narrows to the ground and a pointed toe, so taper both (source units, both feet).
 */
function shapeFeet(pos: THREE.BufferAttribute) {
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (y > -0.43 || Math.abs(x) < 0.07) continue;
    const sx = Math.sign(x);
    const cx = 0.112 * sx;
    if (z < 0.02) {
      // Heel: narrower toward the ground, and raked back.
      const t = THREE.MathUtils.clamp((-0.435 - y) / 0.06, 0, 1);
      const f = 1 - 0.55 * t;
      pos.setX(i, cx + (x - cx) * f);
      pos.setZ(i, -0.014 + (z + 0.014) * f - 0.01 * t);
    } else if (z > 0.06) {
      // Toe: drawn to a point.
      const t = THREE.MathUtils.clamp((z - 0.06) / 0.09, 0, 1);
      pos.setX(i, cx + (x - cx) * (1 - 0.6 * t));
    }
  }
  pos.needsUpdate = true;
}

export async function loadMechModel(url: string, height: number, lift: number): Promise<MechModel> {
  const gltf = await new GLTFLoader().loadAsync(url);
  let src: THREE.Mesh | undefined;
  gltf.scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !src) src = o as THREE.Mesh;
  });
  if (!src) throw new Error('mech model has no mesh');
  const geo = src.geometry as THREE.BufferGeometry;
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const S = height / (bb.max.y - bb.min.y);
  // Source-mesh point -> body frame (turned half a turn about y so it faces −Z).
  const toBody = (v: V3, side = 1) => new THREE.Vector3(-v[0] * side * S, (v[1] - bb.min.y) * S - lift, -v[2] * S);

  // Bones: 0 torso, 1 head, then per side (−1, +1): shoulder, elbow, hip, knee, foot.
  const names: string[] = ['torso', 'head'];
  const sides = [-1, 1];
  for (const s of sides) names.push(`shoulder${s}`, `elbow${s}`, `hip${s}`, `knee${s}`, `foot${s}`);
  const bi = (n: string) => names.indexOf(n);
  // Segments the vertices are weighted to, in source-mesh units (x mirrored for side −1).
  // The mesh's +x is body −x, so side s in body space is source x sign −s.
  const segs: Seg[] = [
    { bone: 0, a: [0, -0.03, 0.05], b: [0, 0.34, 0.0], r: 0.11 },
    // The backpack.
    { bone: 0, a: [0, 0.3, -0.1], b: [0, 0.12, -0.06], r: 0.07 },
    { bone: 1, a: [0, 0.4, 0.04], b: [0, 0.48, 0.03], r: 0.06 },
  ];
  for (const s of sides) {
    const m = -s;
    const x = (v: V3): V3 => [v[0] * m, v[1], v[2]];
    segs.push(
      // Pauldrons ride with the torso.
      { bone: 0, a: x([0.06, 0.31, 0.0]), b: x([0.225, 0.34, 0.0]), r: 0.07 },
      // Hip armour (tassets) stays with the pelvis.
      { bone: 0, a: x([0.08, 0.04, 0.05]), b: x([0.11, -0.02, 0.05]), r: 0.03 },
      { bone: bi(`shoulder${s}`), a: x([J.shoulder[0], 0.24, J.shoulder[2]]), b: x(J.elbow), r: 0.04 },
      { bone: bi(`elbow${s}`), a: x(J.elbow), b: x(J.hand), r: 0.04 },
      { bone: bi(`hip${s}`), a: x(J.hip), b: x(J.knee), r: 0.045 },
      { bone: bi(`knee${s}`), a: x(J.knee), b: x(J.ankle), r: 0.042 },
      { bone: bi(`foot${s}`), a: x(J.ankle), b: x(J.toe), r: 0.04 },
    );
  }

  shapeFeet(geo.attributes.position as THREE.BufferAttribute);

  // Skin weights: the nearest segment (distance over its radius), blended with the runner-up
  // where they are close so joints bend smoothly.
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const n = pos.count;
  const skinIndex = new Uint16Array(n * 4);
  const skinWeight = new Float32Array(n * 4);
  const p = new THREE.Vector3(), A = new THREE.Vector3(), B = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    p.fromBufferAttribute(pos, i);
    let b1 = 0, d1 = Infinity, b2 = 0, d2 = Infinity;
    const best = new Map<number, number>();
    for (const s of segs) {
      const d = segDist(p, s, A, B);
      if (d < (best.get(s.bone) ?? Infinity)) best.set(s.bone, d);
    }
    for (const [b, d] of best) {
      if (d < d1) { b2 = b1; d2 = d1; b1 = b; d1 = d; } else if (d < d2) { b2 = b; d2 = d; }
    }
    const w2 = 0.5 * THREE.MathUtils.clamp(1 - (d2 - d1) / 0.35, 0, 1);
    skinIndex[i * 4] = b1;
    skinIndex[i * 4 + 1] = b2;
    skinWeight[i * 4] = 1 - w2;
    skinWeight[i * 4 + 1] = w2;
  }

  // Bake the placement into the vertices so the bones live in the body frame.
  const g = geo.clone();
  g.applyMatrix4(new THREE.Matrix4().makeTranslation(0, -bb.min.y, 0));
  g.applyMatrix4(new THREE.Matrix4().makeScale(S, S, S));
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI));
  g.applyMatrix4(new THREE.Matrix4().makeTranslation(0, -lift, 0));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  g.computeBoundingSphere();

  const mk = (name: string, at: THREE.Vector3, parent?: THREE.Bone) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.copy(at);
    if (parent) {
      b.position.sub(parent.userData.abs as THREE.Vector3);
      parent.add(b);
    }
    b.userData.abs = at.clone();
    return b;
  };
  const torso = mk('torso', new THREE.Vector3(0, 0, 0));
  const head = mk('head', toBody(J.neck), torso);
  const bones: THREE.Bone[] = [torso, head];
  const out = { torso, head, shoulder: [] as THREE.Bone[], elbow: [] as THREE.Bone[], hip: [] as THREE.Bone[], knee: [] as THREE.Bone[], foot: [] as THREE.Bone[] };
  for (const s of sides) {
    const sh = mk(`shoulder${s}`, toBody(J.shoulder, -s), torso);
    const el = mk(`elbow${s}`, toBody(J.elbow, -s), sh);
    const hp = mk(`hip${s}`, toBody(J.hip, -s), torso);
    const kn = mk(`knee${s}`, toBody(J.knee, -s), hp);
    const ft = mk(`foot${s}`, toBody(J.ankle, -s), kn);
    bones.push(sh, el, hp, kn, ft);
    out.shoulder.push(sh);
    out.elbow.push(el);
    out.hip.push(hp);
    out.knee.push(kn);
    out.foot.push(ft);
  }

  const srcMat = src.material as THREE.MeshStandardMaterial;
  const material = srcMat.clone();
  material.side = THREE.FrontSide;
  material.emissive.set('#22d8f0');
  material.emissiveIntensity = 0.45;
  material.envMapIntensity = 0.95;
  const paint = livery(material, 'mech-livery');

  const mesh = new THREE.SkinnedMesh(g, material);
  mesh.name = 'mech-body';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.add(torso);
  mesh.bind(new THREE.Skeleton(bones));

  return {
    mesh,
    material,
    bones: out,
    setPaint(primary, secondary, trim, glow) {
      paint(primary, secondary, trim);
      material.emissive.copy(glow);
    },
  };
}

/**
 * Livery: recolour a sculpted texture's white, navy and gold by how far each texel is from the
 * default Seraph colours, so the paint menu still works on textured parts. Returns the setter.
 */
export function livery(material: THREE.MeshStandardMaterial, key: string) {
  const uniforms = {
    uPrimary: { value: new THREE.Color(1, 1, 1) },
    uSecondary: { value: new THREE.Color(1, 1, 1) },
    uTrim: { value: new THREE.Color(1, 1, 1) },
  };
  material.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uPrimary;\nuniform vec3 uSecondary;\nuniform vec3 uTrim;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
  {
    vec3 c = diffuseColor.rgb;
    float mx = max(c.r, max(c.g, c.b));
    float mn = min(c.r, min(c.g, c.b));
    float sat = mx > 0.0 ? (mx - mn) / mx : 0.0;
    float blue = smoothstep(0.02, 0.08, c.b - max(c.r, c.g)) * smoothstep(0.2, 0.4, sat);
    float gold = smoothstep(0.02, 0.08, c.r - c.b) * smoothstep(0.3, 0.45, sat) * step(c.g, c.r + 0.02);
    float white = (1.0 - smoothstep(0.1, 0.22, sat)) * smoothstep(0.3, 0.55, mx);
    vec3 tint = mix(vec3(1.0), uSecondary, blue);
    tint = mix(tint, uTrim, gold);
    tint = mix(tint, uPrimary, white);
    diffuseColor.rgb = c * tint;
  }`,
      );
  };
  material.customProgramCacheKey = () => key;
  // Default Seraph colours (linear), the reference the livery tints are taken against.
  const ref = {
    primary: new THREE.Color('#c8ccd1'),
    secondary: new THREE.Color('#1e2a58'),
    trim: new THREE.Color('#c9a052'),
  };
  const ratio = (c: THREE.Color, r: THREE.Color, o: THREE.Color) =>
    o.setRGB(c.r / Math.max(r.r, 0.02), c.g / Math.max(r.g, 0.02), c.b / Math.max(r.b, 0.02));
  return (primary: THREE.Color, secondary: THREE.Color, trim: THREE.Color) => {
    ratio(primary, ref.primary, uniforms.uPrimary.value);
    ratio(secondary, ref.secondary, uniforms.uSecondary.value);
    ratio(trim, ref.trim, uniforms.uTrim.value);
  };
}

/**
 * The sculpted wing blade: one blade cut from a Pixal3D wing pair (the half with source x above
 * a small gap, so the central hinge bar is dropped), laid out in a blade's own frame: root at the
 * origin, tip on +x at 1, outer (gold) edge toward +y, thin along z.
 */
export interface WingModel {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  setPaint(primary: THREE.Color, secondary: THREE.Color, trim: THREE.Color): void;
}

export async function loadWingModel(url: string): Promise<WingModel> {
  const gltf = await new GLTFLoader().loadAsync(url);
  let src: THREE.Mesh | undefined;
  gltf.scene.traverse((o) => {
    if (!src && (o as THREE.Mesh).isMesh) src = o as THREE.Mesh;
  });
  if (!src) throw new Error('wing model has no mesh');
  src.updateWorldMatrix(true, false);
  const full = (src.geometry as THREE.BufferGeometry).clone().applyMatrix4(src.matrixWorld);
  const geo = full.index ? full.toNonIndexed() : full;
  const pos = geo.attributes.position as THREE.BufferAttribute;
  // Keep the triangles of the +x blade.
  const keep: number[] = [];
  for (let t = 0; t < pos.count; t += 3) {
    const cx = (pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2)) / 3;
    if (cx > 0.09) keep.push(t);
  }
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv'] as const) {
    const a = geo.attributes[name] as THREE.BufferAttribute | undefined;
    if (!a) continue;
    const arr = new Float32Array(keep.length * 3 * a.itemSize);
    let o = 0;
    for (const t of keep) for (let v = 0; v < 3; v++) for (let c = 0; c < a.itemSize; c++) arr[o++] = a.getComponent(t + v, c);
    out.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
  }
  // Root: the top of the blade; tip: its lowest point.
  const p = out.attributes.position as THREE.BufferAttribute;
  let maxY = -Infinity;
  const tip = new THREE.Vector3(0, Infinity, 0);
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y > maxY) maxY = y;
    if (y < tip.y) tip.set(p.getX(i), y, p.getZ(i));
  }
  const root = new THREE.Vector3();
  let n = 0;
  for (let i = 0; i < p.count; i++) if (p.getY(i) > maxY - 0.12) { root.x += p.getX(i); root.y += p.getY(i); root.z += p.getZ(i); n++; }
  root.divideScalar(n);
  const ex = tip.clone().sub(root);
  const len = ex.length();
  ex.normalize();
  const ey = new THREE.Vector3(1, 0, 0).addScaledVector(ex, -ex.x).normalize();
  const ez = new THREE.Vector3().crossVectors(ex, ey);
  const basis = new THREE.Matrix4().makeBasis(ex, ey, ez).transpose();
  out.applyMatrix4(new THREE.Matrix4().makeTranslation(-root.x, -root.y, -root.z));
  out.applyMatrix4(basis);
  out.applyMatrix4(new THREE.Matrix4().makeScale(1 / len, 1 / len, 1 / len));
  out.computeBoundingSphere();

  const material = (src.material as THREE.MeshStandardMaterial).clone();
  material.side = THREE.DoubleSide;
  material.envMapIntensity = 1.25;
  const setPaint = livery(material, 'wing-livery');
  return { geometry: out, material, setPaint };
}
