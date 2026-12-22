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
  // Each foot's own centre line: the heel's mean x, and the x of the toe tip.
  const heel = [0, 0], hn = [0, 0], tz = [-1, -1];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (y > -0.43 || Math.abs(x) < 0.07) continue;
    const k = x > 0 ? 1 : 0;
    if (z < 0.02 && y < -0.46) { heel[k] += x; hn[k]++; }
    if (z > tz[k]) tz[k] = z;
  }
  // The toe tip is blunt: take the middle of its front face, not its foremost corner.
  const tip = [0, 0], tn = [0, 0];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (y > -0.43 || Math.abs(x) < 0.07) continue;
    const k = x > 0 ? 1 : 0;
    if (z > tz[k] - 0.012) { tip[k] += x; tn[k]++; }
  }
  for (const k of [0, 1]) tip[k] = tn[k] ? tip[k] / tn[k] : heel[k];
  for (const k of [0, 1]) heel[k] = hn[k] ? heel[k] / hn[k] : (k ? 0.12 : -0.12);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (y > -0.43 || Math.abs(x) < 0.07) continue;
    const k = x > 0 ? 1 : 0;
    if (z < 0.02) {
      // Heel: a chunky wedge, a little narrower toward the ground, and raked back.
      const t = THREE.MathUtils.clamp((-0.435 - y) / 0.06, 0, 1);
      const f = 1 - 0.3 * t;
      pos.setX(i, heel[k] + (x - heel[k]) * f);
      // Deeper front to back than the sculpt's, so it reads as a block in profile too.
      pos.setZ(i, -0.008 + (z + 0.008) * (1 + 0.5 * t) - 0.006 * t);
    } else if (z > 0.06) {
      // Toe: drawn to a point, toward the tip's own line.
      const t = THREE.MathUtils.clamp((z - 0.06) / 0.09, 0, 1);
      const c = heel[k] + (tip[k] - heel[k]) * t;
      pos.setX(i, c + (x - c) * (1 - 0.6 * t));
      // ...and a quarter longer, as the concept's feet are.
      pos.setZ(i, 0.06 + (z - 0.06) * 1.25);
    }
  }
  // Ankle guards: the sculpt's are tight round the ankle; the concept's flare out into a spat that
  // overhangs the heel. Widen each from its own centre, most at the bottom rim.
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (y > -0.34 || y < -0.437 || Math.abs(x) < 0.07) continue;
    const k = x > 0 ? 1 : -1;
    const t = THREE.MathUtils.smoothstep(-0.34 - y, 0, 0.08) * (y < -0.43 ? (y + 0.437) / 0.007 : 1);
    const f = 1 + 0.28 * t;
    pos.setX(i, k * (0.133 + (Math.abs(x) - 0.133) * f));
    pos.setZ(i, 0.02 + (z - 0.02) * f);
  }
  pos.needsUpdate = true;
}

/** The sculpt's backpack stands a metre proud of the back; the concept's is shallower. */
function shapeBack(pos: THREE.BufferAttribute) {
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (z > -0.06 || Math.abs(x) > 0.11 || y < 0.13 || y > 0.37) continue;
    pos.setZ(i, -0.06 + (z + 0.06) * 0.6);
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
  shapeBack(geo.attributes.position as THREE.BufferAttribute);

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
    // The heel, sole and toe are one rigid piece too: only the ankle inside the guard bends.
    // Bent half with the shin, the block heel folds flat in flight.
    const sole = Math.abs(p.x) > 0.07 ? THREE.MathUtils.smoothstep(-p.y, 0.42, 0.437) : 0;
    if (sole > 0) {
      const s = p.x > 0 ? -1 : 1;
      const foot = bi(`foot${s}`);
      const was = b1 === foot ? 1 - w2 : b2 === foot ? w2 : 0;
      const w = was + (1 - was) * sole;
      skinIndex[i * 4] = foot;
      skinIndex[i * 4 + 1] = bi(`knee${s}`);
      skinWeight[i * 4] = w;
      skinWeight[i * 4 + 1] = 1 - w;
    }
    // The helmet and its horns are one rigid piece: only the neck below them bends.
    const h = Math.abs(p.x) < 0.1 ? THREE.MathUtils.smoothstep(p.y, 0.372, 0.395) : 0;
    if (h > 0) {
      const was = b1 === 1 ? 1 - w2 : b2 === 1 ? w2 : 0;
      const head = was + (1 - was) * h;
      skinIndex[i * 4] = 1;
      skinIndex[i * 4 + 1] = 0;
      skinWeight[i * 4] = head;
      skinWeight[i * 4 + 1] = 1 - head;
    }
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
    // The navy is dark; a bright, slightly cool or warm texel is pearl armour in shade or
    // catching the bake's tint, so it counts as white too (else dark paints leave white patches).
    float bright = smoothstep(0.45, 0.65, mx);
    float blue = smoothstep(0.02, 0.08, c.b - max(c.r, c.g)) * smoothstep(0.2, 0.4, sat) * (1.0 - bright * (1.0 - smoothstep(0.35, 0.5, sat)));
    float gold = smoothstep(0.02, 0.08, c.r - c.b) * smoothstep(0.3, 0.45, sat) * step(c.g, c.r + 0.02);
    float white = (1.0 - smoothstep(mix(0.1, 0.3, bright), mix(0.22, 0.42, bright), sat)) * smoothstep(0.3, 0.55, mx) * (1.0 - blue) * (1.0 - gold);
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

