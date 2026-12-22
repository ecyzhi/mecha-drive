import * as THREE from 'three';
import { TessellateModifier } from 'three/examples/jsm/modifiers/TessellateModifier.js';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { loadMechModel, type MechModel } from './mechModel';
import { mergeStatic } from '../world/merge';
import { arc, bandGeometry, loftGeometry, plateGeometry, scaled, sectionAtY, surfaceZ, type LoftOpts, type Section } from './loft';

export interface Paint {
  id: string;
  name: string;
  primary: string;
  secondary: string;
  trim: string;
  glow: string;
  trail: string;
}

export const PAINTS: Paint[] = [
  { id: 'seraph', name: 'Seraph', primary: '#c8ccd1', secondary: '#1e2a58', trim: '#c9a052', glow: '#22d8f0', trail: '#7fd6ff' },
  { id: 'ronin', name: 'Verdant Ronin', primary: '#e8ebe7', secondary: '#3f6b84', trim: '#e2782c', glow: '#62ff8f', trail: '#7dffa8' },
  { id: 'ivory', name: 'Ivory Lancer', primary: '#efe9dd', secondary: '#9e2229', trim: '#d6a54e', glow: '#4fd8ff', trail: '#ff5a48' },
  { id: 'midnight', name: 'Midnight Gold', primary: '#2a3144', secondary: '#151a26', trim: '#e2b45a', glow: '#ffae4a', trail: '#ffc46a' },
  { id: 'ember', name: 'Ember Hawk', primary: '#3a2b2b', secondary: '#e2512f', trim: '#ffd27a', glow: '#ff9a3a', trail: '#ff7a2f' },
];

export interface MechState {
  throttle: number; // 0..1
  boost: boolean;
  speed: number;
  rollRate: number;
  pitchRate: number;
  landed: boolean;
}

type MatKey = 'primary' | 'pearl' | 'secondary' | 'wing' | 'trim' | 'frame' | 'metal' | 'glow' | 'flame' | 'field';
type P2 = [number, number];

interface PlateShape {
  /** Bend the plate so its edges sweep back along +z: curve * (offset from centre)^2. */
  curve?: number;
  /** Shrink both faces toward the centre so the edges slope like sculpted armour. */
  pillow?: number;
}

interface Flame {
  mesh: THREE.Mesh;
  exit: THREE.Vector3;
  size: number;
}

interface Blade {
  pivot: THREE.Group;
  /** Turns the blade about its length: angled to show its face when folded, flat in flight. */
  twist: THREE.Group;
  folded: number;
  open: number;
  /** The coded blade, hidden once the sculpted one loads. */
  coded: THREE.Group;
  length: number;
}

const lerp = THREE.MathUtils.lerp;

/**
 * Patch a material with thin, staggered panel seams in object space, so broad armour reads
 * as plating instead of smooth plastic. size is the panel width in metres.
 */
function addPanelSeams(mat: THREE.MeshStandardMaterial, size: number, seam: number, aspect = 0.7) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uPanel = { value: size };
    sh.uniforms.uSeam = { value: seam };
    sh.uniforms.uAspect = { value: aspect };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;\nvarying vec3 vObjN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;\nvObjN = normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vObjPos;
varying vec3 vObjN;
uniform float uPanel;
uniform float uSeam;
uniform float uAspect;
float panelHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  vec3 an = abs(normalize(vObjN));
  vec2 pc = an.x > an.y && an.x > an.z ? vObjPos.zy : (an.y > an.z ? vObjPos.xz : vObjPos.xy);
  vec2 g = pc / vec2(uPanel * uAspect, uPanel);
  g.x += panelHash(vec2(floor(g.y), 3.0)) * 0.9;
  vec2 f = abs(fract(g) - 0.5);
  vec2 fw = fwidth(g);
  float edge = 0.5 - max(f.x, f.y);
  float aa = max(fw.x, fw.y);
  float panelLine = (1.0 - smoothstep(0.006, 0.006 + aa * 1.2, edge)) * (1.0 - smoothstep(0.08, 0.25, aa));
  diffuseColor.rgb *= 1.0 - panelLine * uSeam;`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, 0.85, panelLine);');
  };
}

/**
 * Standing height from the soles to the top of the helmet is 10 m. Parts are laid out in
 * "ground" heights (0 at the soles) and placed in the body frame with Y(): when landed the
 * body rises by LIFT so the soles touch the ground.
 */
const LIFT = 6.35;
/** The helmet shell over the sculpt's head (see addHelmetShell), in metres from the neck. */
const HELMET = { sx: 0.6, top: 0.5, low: 0.4, back: 1.1, front: 0.48, y0: 0.42, z0: 0.05, taper: 0.75, squash: 0.65, rise: 0.12, ear: [0.6, 0.4, -0.1] };
const Y = (g: number) => g - LIFT;

/**
 * A tall, slim winged mech modelled in code from smooth lofted armour. Faces −Z with +Y up
 * when standing; in flight the body leans forward so its back (+Z) faces the sky and the
 * two blade wings on each side spread flat.
 */
export class Mech {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  readonly trailAnchors: THREE.Object3D[] = [];
  private readonly m: Record<MatKey, THREE.Material>;
  private readonly nozzleMat = new THREE.MeshStandardMaterial({ color: '#2a2e38', metalness: 0.9, roughness: 0.3, side: THREE.DoubleSide });
  private readonly flames: Flame[] = [];
  /** Materials of the skinned wings, each beside the shared material it copies. */
  private readonly skinMats: [THREE.Material, THREE.Material][] = [];
  private readonly wings: { sweep: THREE.Group; pivot: THREE.Group; side: number; blades: Blade[] }[] = [];
  private readonly legs: { hip: THREE.Group; knee: THREE.Group; foot: THREE.Group; side: number }[] = [];
  private readonly arms: { shoulder: THREE.Group; elbow: THREE.Group; side: number }[] = [];
  private readonly head = new THREE.Group();
  /** The ringed back core, kept over the sculpt's backpack once it loads. */
  private core?: THREE.Group;
  /** The coded body, shown until the sculpted model has loaded (and if it fails to). */
  private readonly shell = new THREE.Group();
  /** Thrusters sit on the back; moved out onto the sculpted backpack once it loads. */
  private readonly thrusters = new THREE.Group();
  /** Navy housings the wings hinge from; kept with the sculpted body, moved onto its backpack. */
  private readonly wingRoots = new THREE.Group();
  private readonly light: THREE.PointLight;
  private model?: MechModel;
  private paint?: Paint;
  /** Resolves once the sculpted body is in place (or has failed and the coded one stays). */
  readonly ready: Promise<void>;
  private spread = 1;
  private t = 0;

  /** `prepare` gets each sculpted part ready for the GPU before it is swapped in, so the swap doesn't stutter. */
  constructor(prepare: (part: THREE.Mesh) => Promise<void> = () => Promise.resolve()) {
    this.m = {
      // Glossy pearl white with a soft clearcoat; kept low so backlit sun glints don't bloom.
      primary: new THREE.MeshPhysicalMaterial({ color: '#c8ccd1', roughness: 0.3, metalness: 0.05, clearcoat: 0.1, clearcoatRoughness: 0.4 }),
      // Coded parts laid over the sculpt: brighter than the coded body's white, to match its texture.
      pearl: new THREE.MeshPhysicalMaterial({ color: '#e6eaf0', roughness: 0.3, metalness: 0.05, clearcoat: 0.1, clearcoatRoughness: 0.4 }),
      secondary: new THREE.MeshPhysicalMaterial({ color: '#1e2a58', roughness: 0.38, metalness: 0.25, clearcoat: 0.15, clearcoatRoughness: 0.35 }),
      // The wing blades share the navy but stay clean, without panel seams.
      wing: new THREE.MeshPhysicalMaterial({ color: '#1e2a58', roughness: 0.38, metalness: 0.25, clearcoat: 0.15, clearcoatRoughness: 0.35 }),
      trim: new THREE.MeshStandardMaterial({ color: '#d4a94e', metalness: 0.85, roughness: 0.3 }),
      frame: new THREE.MeshStandardMaterial({ color: '#2b2e35', metalness: 0.55, roughness: 0.45 }),
      metal: new THREE.MeshStandardMaterial({ color: '#8d939c', metalness: 0.85, roughness: 0.35 }),
      glow: new THREE.MeshStandardMaterial({ color: '#04556a', emissive: '#00c4ec', emissiveIntensity: 0.55, roughness: 0.6 }),
      flame: new THREE.MeshBasicMaterial({ color: '#9fe8ff', transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }),
      field: new THREE.MeshBasicMaterial({
        color: '#4fe6ff',
        vertexColors: true,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    };
    addPanelSeams(this.m.primary as THREE.MeshStandardMaterial, 1.1, 0.18);
    addPanelSeams(this.m.secondary as THREE.MeshStandardMaterial, 1.0, 0.15);
    this.build();
    this.light = new THREE.PointLight('#7fd8ff', 30, 40, 2);
    this.light.position.set(0, 1.5, 3);
    this.root.add(this.light);
    const base = import.meta.env.BASE_URL;
    this.ready = Promise.all([
      loadMechModel(`${base}mech/mech.glb`, 10, LIFT)
        .then((m) => prepare(m.mesh).then(() => this.useModel(m)))
        .catch((e) => console.warn('Sculpted mech failed to load; keeping the coded body.', e)),
    ]).then(() => undefined);
  }

  /** Swap the coded body for the sculpted one; wings and thrusters stay coded. */
  private useModel(m: MechModel) {
    this.model = m;
    this.body.add(m.mesh);
    // The coded body is hundreds of meshes; take it out so nothing walks through it each frame.
    this.shell.removeFromParent();
    // Out onto the backpack, which stands further back than the coded one.
    this.thrusters.position.set(0, -0.2, 0.32);
    for (const w of this.wings) {
      // Hinge lower and further back, behind the sculpted backpack, so the blades clear it.
      const mount = w.sweep.parent!;
      // Low enough that the roots tuck behind the pauldrons.
      mount.position.y = Y(8.45);
      mount.position.z = 1.35;
      // Just outside the backpack, so the blade tops rise behind the pauldrons.
      mount.position.x = w.side * 1.32;
    }
    // The sculpted backpack carries the wing roots, so the coded housings go.
    this.wingRoots.removeFromParent();
    // The sculpt's core bakes as a soft cyan blob; set the crisp coded ring on its face.
    if (this.core) {
      this.body.add(this.core);
      // Smaller than the coded body's, as on the concept, on the flattened backpack's face.
      this.core.scale.set(0.68, 0.68, 0.9);
      this.core.position.set(0, Y(7.8), 1.0);
      // The gold chevron under the ring: a navy plate with a broad gold rim.
      const chev = this.rimmed([[-0.3, 0.16], [0.3, 0.16], [0.13, -0.3], [-0.13, -0.3]], 0.08, 'secondary', { pillow: 0.15 }, 0.07);
      this.body.add(this.at(chev, 0, Y(7.05), 1.02, 0.12));
      // The ring, chevron and thruster bells never move against the body: bake them into one
      // mesh per material. The flames scale each frame, so they stay apart.
      const still = new THREE.Group();
      this.body.add(still);
      this.body.updateMatrixWorld(true);
      const flames = new Set<THREE.Object3D>(this.flames.map((f) => f.mesh));
      const nozzles: THREE.Object3D[] = [];
      this.thrusters.traverse((o) => { if ((o as THREE.Mesh).isMesh && !flames.has(o)) nozzles.push(o); });
      // A dark arm from each side of the backpack out to the wing mount, with a pin at the mount,
      // so the wings don't float off the back in flight. The mounts never move, so these bake in.
      const arms: THREE.Mesh[] = [];
      for (const s of [-1, 1]) {
        const a = new THREE.Vector3(s * 0.62, 1.95, 0.8), b = new THREE.Vector3(s * 1.36, 2.1, 1.35);
        const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, a.distanceTo(b), 10), this.m.frame);
        arm.position.copy(a).add(b).multiplyScalar(0.5);
        arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.sub(a).normalize());
        const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.36, 12), this.m.frame);
        pin.position.set(s * 1.32, Y(8.45), 1.35);
        for (const o of [arm, pin]) {
          // Cast only, like the core they bake in with, so they share its draw calls.
          o.castShadow = true;
          this.body.add(o);
          arms.push(o);
        }
      }
      for (const o of [this.core, chev, ...nozzles, ...arms]) still.attach(o);
      mergeStatic(still);
    }
    this.addConceptDetails(m);
    if (this.paint) this.setPaint(this.paint);
  }

  /**
   * Parts the sculpt lacks: two thin gold horns on the brow, and a white spike carrying on
   * outward from each pauldron, as on the concept. They ride the head and torso bones, so they
   * move with the body.
   */
  private addConceptDetails(m: MechModel) {
    const at = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number) =>
      g.clone().applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
    // Parts are given in body coordinates and moved into their bone's frame (the sculpt sits at −abs).
    const addMat = (bone: THREE.Bone, mat: THREE.Material, parts: THREE.BufferGeometry[]) => {
      const a = bone.userData.abs as THREE.Vector3;
      for (const g of parts) this.detail(bone, mat, g.translate(-a.x, -a.y, -a.z));
    };
    const add = (bone: THREE.Bone, parts: THREE.BufferGeometry[]) => addMat(bone, this.m.pearl, parts);
    // Two thin gold horns rise from the brow between the sculpt's white ones, as on the concept.
    // From the front of the helmet they clear the backpack when the head tilts back in flight.
    const horn = new THREE.ConeGeometry(0.045, 0.9, 6).translate(0, 0.45, 0);
    addMat(m.bones.head, this.m.trim, [-1, 1].map((s) => at(horn, s * 0.07, 3.15, -0.9, 0.35, 0, -s * 0.2)));
    this.addHelmetShell(m.bones.head);
    // The concept's head stands clear of the pauldrons on a visible neck: raise the sculpt's a little
    // (the neck below the rigid head stretches to meet it).
    m.bones.head.position.y += 0.25;
    // Each spike carries on outward from the pauldron, about 25 degrees above level and a little back, its base
    // buried in the armour: a round horn that clears the wing blades, as on the concept.
    // The buried end is rounded, so no flat base shows above the armour from any side.
    const spike = new THREE.LatheGeometry([[0, -0.34], [0.13, -0.29], [0.24, -0.17], [0.3, 0], [0, 1.5]].map(([x, y]) => new THREE.Vector2(x, y)), 12);
    add(m.bones.torso, [-1, 1].map((s) => at(spike, s * 1.68, 2.08, 0.25, 0.2, 0, -s * 1.12)));
    // A wide white band closes the end of each forearm, gold on its inner side facing the leg.
    const W = { y: -0.86, z: -0.42, r: 0.3, h: 0.26 };
    const ring = (r0: number, r1: number, h: number) => [[r0, -h / 2], [r1, -h / 2], [r1 + 0.01, h / 2], [r0, h / 2], [r0, -h / 2]].map(([x, y]) => new THREE.Vector2(x, y));
    // The forearm is roughly square there, so the round band is pushed out at its corners to cover them.
    const square = (g: THREE.BufferGeometry) => {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), z = p.getZ(i);
        const k = Math.hypot(x, z) / Math.pow(Math.abs(x) ** 5 + Math.abs(z) ** 5, 0.2);
        p.setXYZ(i, x * k, p.getY(i), z * k);
      }
      g.computeVertexNormals();
      return g;
    };
    const band = square(new THREE.LatheGeometry(ring(W.r - 0.05, W.r, W.h), 32));
    // Lathe angle 0 is +z (the back) and π/2 is +x: the inner side of side s is at −s·π/2;
    // the gold turns a little toward the back, as on the concept, and doesn't show in profile.
    const inner = (s: number) => square(new THREE.LatheGeometry(ring(W.r - 0.03, W.r + 0.015, W.h * 0.55), 12, -s * (Math.PI / 2 - 0.5) - 1.1, 2.2));
    [-1, 1].forEach((s, i) => {
      addMat(m.bones.elbow[i], this.m.pearl, [at(band, s * 1.865, W.y, W.z, 0, 0, 0)]);
      addMat(m.bones.elbow[i], this.m.trim, [at(inner(s), s * 1.865, W.y, W.z, 0, 0, 0)]);
    });
    this.skinDetails();
  }

  private details: { bone: THREE.Bone; mat: THREE.Material; geo: THREE.BufferGeometry }[] = [];

  /** Queue a coded part riding one of the sculpt's bones, in that bone's own frame. */
  private detail(bone: THREE.Bone, mat: THREE.Material, geo: THREE.BufferGeometry) {
    this.details.push({ bone, mat, geo });
  }

  /**
   * Draws the coded parts on the sculpt (helmet shell, horns, ear discs, wrist bands) as one
   * skinned mesh per material on the sculpt's own bones, rigidly bound, instead of one mesh per
   * bone and material: four draw calls (and their shadow draws) instead of ten.
   */
  private skinDetails() {
    const bones = [...new Set(this.details.map((d) => d.bone))];
    const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
    for (const d of this.details) {
      const g = d.geo.index ? d.geo.toNonIndexed() : d.geo;
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      const n = g.attributes.position.count;
      const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
      const b = bones.indexOf(d.bone);
      for (let i = 0; i < n; i++) { si[i * 4] = b; sw[i * 4] = 1; }
      g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
      g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
      byMat.set(d.mat, [...(byMat.get(d.mat) ?? []), g]);
    }
    // Identity inverses: each part is already in its bone's frame (see skinWings).
    const skeleton = new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4()));
    for (const [orig, geos] of byMat) {
      const mat = orig.clone();
      this.skinMats.push([orig, mat]);
      const mesh = new THREE.SkinnedMesh(mergeGeometries(geos), mat);
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.root.add(mesh);
      mesh.bind(skeleton, new THREE.Matrix4());
    }
    this.details = [];
  }


  /**
   * The sculpt's helmet is blocky behind the face. A smooth pearl shell laid over its back sweeps
   * to a point behind the head, over a navy under-shell, with a gold ear disc each side, as on
   * the concept. Built in the head bone's own frame (origin at the neck, +z toward the back).
   */
  private addHelmetShell(bone: THREE.Bone) {
    const H = HELMET;
    // A sphere pulled back into a point: the back half (+z) stretches, narrows and rises.
    const shell = (sx: number, top: number, low: number, back: number, front: number, y0: number, z0: number) => {
      const g = new THREE.SphereGeometry(1, 40, 24);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const b = Math.max(0, z);
        const X = sx * x * (1 - H.taper * b * b);
        const Y = y0 + (y > 0 ? top * y : low * y) * (1 - H.squash * b * b) + H.rise * b * b;
        const Z = z0 + (z > 0 ? back : front) * z;
        p.setXYZ(i, X, Y, Z);
      }
      g.computeVertexNormals();
      return g;
    };
    const mesh = (g: THREE.BufferGeometry, mat: THREE.Material) => this.detail(bone, mat, g);
    mesh(shell(H.sx, H.top, H.low, H.back, H.front, H.y0, H.z0), this.m.pearl);
    mesh(shell(H.sx * 0.78, H.top * 0.5, H.low * 1.12, H.back * 0.78, H.front * 0.3, H.y0 - 0.1, H.z0 + 0.22), this.m.secondary);
    const disc = new THREE.CylinderGeometry(0.11, 0.12, 0.08, 24).rotateZ(Math.PI / 2);
    const cap = new THREE.SphereGeometry(0.065, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    const discs = [-1, 1].map((s) => disc.clone().translate(s * H.ear[0], H.ear[1], H.ear[2]));
    const caps = [-1, 1].map((s) => cap.clone().rotateZ(-s * Math.PI / 2).translate(s * (H.ear[0] + 0.04), H.ear[1], H.ear[2]));
    mesh(mergeGeometries(discs), this.m.trim);
    mesh(mergeGeometries(caps), this.m.metal);
  }

  /* ----------------------------- helpers ----------------------------- */

  /** A smooth part lofted through sections (running up +y), in the given material. */
  private loft(sections: Section[], mat: MatKey, o: LoftOpts = {}) {
    return new THREE.Mesh(loftGeometry(sections, o), this.m[mat]);
  }

  /** A curved armour plate (sections with a0/a1 arcs, see plateGeometry). */
  private armour(sections: Section[], mat: MatKey = 'primary', thick = 0.07, radial = 20) {
    return new THREE.Mesh(plateGeometry(sections, { thick, radial }), this.m[mat]);
  }

  /** Hard-edged shading: creases the normals wherever faces meet at more than `angle` radians. */
  private facet<T extends THREE.Mesh>(m: T, angle = 0.4): T {
    m.geometry = toCreasedNormals(m.geometry, angle);
    return m;
  }

  /** An armour plate split into separate panels at the given heights, with small gaps between. */
  private armourCut(sections: Section[], cuts: number[], mat: MatKey = 'primary', thick = 0.07, gap = 0.06) {
    const g = new THREE.Group();
    const ys = [sections[0].y, ...cuts, sections[sections.length - 1].y];
    for (let i = 0; i < ys.length - 1; i++) {
      const y0 = ys[i] + (i > 0 ? gap / 2 : 0);
      const y1 = ys[i + 1] - (i < ys.length - 2 ? gap / 2 : 0);
      const mid = sections.filter((p) => p.y > y0 + 0.03 && p.y < y1 - 0.03);
      const sub = [sectionAtY(sections, y0), ...mid, sectionAtY(sections, y1)];
      g.add(new THREE.Mesh(plateGeometry(sub, { thick }), this.m[mat]));
    }
    return g;
  }

  /** A thin band hugging a lofted part between section parameters u0 and u1. */
  private band(sections: Section[], u0: number, u1: number, grow = 0.02, mat: MatKey = 'trim') {
    return new THREE.Mesh(bandGeometry(sections, u0, u1, grow), this.m[mat]);
  }

  /**
   * A trim line laid on a lofted part's front (side −1) or back (+1) surface through
   * (y, x) points, as thin boxes standing just proud of the surface.
   */
  private surfaceLine(parent: THREE.Object3D, sections: Section[], pts: P2[], side: 1 | -1, w = 0.035, mat: MatKey = 'trim') {
    // Densify so the line follows the surface instead of cutting chords through bulges.
    const dense: P2[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [y0, x0] = pts[i];
      const [y1, x1] = pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(y1 - y0, x1 - x0) / 0.15));
      for (let j = 0; j < n; j++) dense.push([lerp(y0, y1, j / n), lerp(x0, x1, j / n)]);
    }
    dense.push(pts[pts.length - 1]);
    const p = dense.map(([y, x]) => new THREE.Vector3(x, y, surfaceZ(sections, y, x, side) + side * 0.012));
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i];
      const b = p[i + 1];
      const box = new THREE.Mesh(new THREE.BoxGeometry(w, w * 0.6, a.distanceTo(b) + w * 0.5), this.m[mat]);
      box.position.copy(a).lerp(b, 0.5);
      box.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), b.clone().sub(a).normalize());
      parent.add(box);
    }
  }

  /** An armour plate from a 2D outline (x right, y up), extruded along z and centred, optionally sculpted. */
  private plate(pts: P2[], depth: number, mat: MatKey, bevel = 0.03, shape: PlateShape = {}) {
    const s = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
    let geo: THREE.BufferGeometry = new THREE.ExtrudeGeometry(s, {
      depth,
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 2,
    });
    geo.translate(0, 0, -depth / 2);
    const curve = shape.curve ?? 0;
    const pillow = shape.pillow ?? 0;
    if (curve === 0 && pillow === 0) {
      geo.computeVertexNormals();
      return new THREE.Mesh(geo, this.m[mat]);
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, y] of pts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const span = Math.max(maxX - minX, maxY - minY);
    const minor = Math.min(maxX - minX, maxY - minY);
    geo = new TessellateModifier(Math.max(0.2, Math.min(span / 5, minor / 1.6)), 6).modify(geo);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const half = depth / 2 + bevel;
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const k = 1 - pillow * Math.min(1, (z / half) ** 2);
      x = cx + (x - cx) * k;
      y = cy + (y - cy) * k;
      z += curve * (x - cx) * (x - cx);
      pos.setXYZ(i, x, y, z);
    }
    geo.deleteAttribute('normal');
    geo.deleteAttribute('uv');
    geo = toCreasedNormals(mergeVertices(geo), 0.62);
    // Sliver triangles from tessellation can leave zero normals, which turn into NaN on the GPU.
    const nrm = geo.getAttribute('normal');
    for (let i = 0; i < nrm.count; i++) {
      if (nrm.getX(i) ** 2 + nrm.getY(i) ** 2 + nrm.getZ(i) ** 2 < 1e-8) nrm.setXYZ(i, 0, 0, -1);
    }
    return new THREE.Mesh(geo, this.m[mat]);
  }

  /** A plate with a thinner, slightly larger plate through its middle, so a border shows around it. */
  private rimmed(pts: P2[], depth: number, mat: MatKey, shape: PlateShape = {}, rim = 0.04, rimMat: MatKey = 'trim') {
    const g = new THREE.Group();
    g.add(this.plate(pts, depth, mat, 0.03, shape));
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const grown = pts.map(([x, y]): P2 => {
      const dx = x - cx;
      const dy = y - cy;
      const l = Math.hypot(dx, dy) || 1;
      return [x + (dx / l) * rim, y + (dy / l) * rim];
    });
    g.add(this.plate(grown, depth * 0.35, rimMat, 0.012, { ...shape, pillow: 0 }));
    return g;
  }

  private at<T extends THREE.Object3D>(o: T, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): T {
    o.position.set(x, y, z);
    o.rotation.set(rx, ry, rz);
    return o;
  }

  /** A group mirrored to side s; build inside it as if for the right (+x) side. */
  private mirror(parent: THREE.Object3D, s: number) {
    const g = new THREE.Group();
    g.scale.x = s;
    parent.add(g);
    return g;
  }

  /** A turned part from a (radius, height) profile, e.g. nozzles and rings. */
  private lathe(profile: P2[], mat: MatKey | THREE.Material, segments = 28) {
    const geo = new THREE.LatheGeometry(
      profile.map(([r, y]) => new THREE.Vector2(r, y)),
      segments,
    );
    return new THREE.Mesh(geo, typeof mat === 'string' ? this.m[mat] : mat);
  }

  /** A joint: a dark cylinder along x with metal rims, as seen at the knees and elbows. */
  private joint(r: number, len: number) {
    const g = new THREE.Group();
    g.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 28), this.m.frame), 0, 0, 0, 0, 0, Math.PI / 2));
    for (const s of [-1, 1]) {
      g.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(r * 0.62, r * 0.12, 10, 28), this.m.metal), (s * len) / 2, 0, 0, 0, Math.PI / 2, 0));
    }
    return g;
  }

  /** A thruster bell opening toward −y with a glowing throat and a flame. */
  private thruster(parent: THREE.Object3D, x: number, y: number, z: number, size: number, flameSize: number) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.scale.setScalar(size);
    parent.add(g);
    g.add(this.lathe([[0.26, 0.32], [0.3, 0.12], [0.4, -0.12], [0.5, -0.32]], this.nozzleMat));
    g.add(this.lathe([[0.31, 0.42], [0.34, 0.32], [0.34, 0.22], [0.31, 0.16]], 'metal'));
    g.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.26, 18), this.m.glow), 0, 0.2, 0, Math.PI / 2));
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.4, 4, 16, 1, true), this.m.flame);
    flame.rotation.x = Math.PI;
    g.add(flame);
    this.flames.push({ mesh: flame, exit: new THREE.Vector3(0, -0.3, 0), size: flameSize });
  }

  /** A tapered sheet of light along +x, hanging below the blade (−y), brightest at its edge. */
  private energyBlade(L: number, root: number, tip: number) {
    const N = 14;
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const rows = [0, 0.55, 1];
    const glowAt = [0.22, 0.5, 1.5];
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const w = lerp(root, tip, Math.pow(u, 0.8));
      const fade = (1 - Math.pow(u, 6) * 0.6) * (1 + 0.3 * u);
      rows.forEach((v, j) => {
        pos.push(u * L * (1 - v * 0.06), -0.3 - v * w, 0);
        const c = glowAt[j] * fade;
        col.push(c, c, c);
      });
      if (i < N) {
        for (let j = 0; j < rows.length - 1; j++) {
          const a = i * rows.length + j;
          const b = a + rows.length;
          idx.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    return new THREE.Mesh(geo, this.m.field);
  }

  /* ------------------------------ model ------------------------------ */

  private build() {
    const B = this.body;
    B.rotation.x = -1.35;
    this.root.add(B);
    const S = this.shell;
    B.add(S, this.thrusters, this.wingRoots);
    this.buildTorso(S);
    this.buildHead(S);
    this.buildBack(S);
    for (const s of [-1, 1]) {
      this.buildShoulder(S, s);
      this.buildArm(S, s);
      this.buildLeg(S, s);
      this.buildWing(B, s);
    }
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = mesh.material !== this.m.flame && mesh.material !== this.m.field && !mesh.userData.noShadow;
    });
    this.skinWings();
  }

  /**
   * Draws every blade of both wings as one skinned mesh per material. Each part's
   * mesh is swapped for a bone holding its transform, so the wing animation moves the bones
   * as it moved the meshes, and the wings cost a handful of draw calls instead of a dozen and more.
   */
  private skinWings() {
    const parts: THREE.Mesh[] = [];
    for (const w of this.wings) w.pivot.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !(m.material as THREE.Material).transparent) parts.push(m); });
    this.root.updateMatrixWorld(true);
    const bones: THREE.Bone[] = [];
    const byMat = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; shadow: boolean }>();
    for (const m of parts) {
      const b = bones.length;
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      const n = g.attributes.position.count;
      // The left wing is a mirror (negative scale); flip its winding so it faces out once merged.
      if (m.matrixWorld.determinant() < 0) {
        for (const a of [g.attributes.position, g.attributes.normal] as THREE.BufferAttribute[]) {
          for (let i = 0; i < n; i += 3) for (let c = 0; c < 3; c++) {
            const t = a.array[i * 3 + c];
            a.array[i * 3 + c] = a.array[(i + 1) * 3 + c];
            a.array[(i + 1) * 3 + c] = t;
          }
        }
      }
      const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) { si[i * 4] = b; sw[i * 4] = 1; }
      g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
      g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
      const mat = m.material as THREE.Material;
      const e = byMat.get(mat) ?? { geos: [], shadow: false };
      e.geos.push(g);
      e.shadow ||= m.castShadow;
      byMat.set(mat, e);
      const bone = new THREE.Bone();
      bone.position.copy(m.position);
      bone.quaternion.copy(m.quaternion);
      bone.scale.copy(m.scale);
      m.parent!.add(bone);
      m.removeFromParent();
      bones.push(bone);
    }
    const skeleton = new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4()));
    for (const [orig, e] of byMat) {
      // Its own copy of the material: one material drawn both skinned and unskinned makes
      // three.js look its program up again on every draw. setPaint keeps the copies in step.
      const mat = orig.clone();
      this.skinMats.push([orig, mat]);
      const mesh = new THREE.SkinnedMesh(mergeGeometries(e.geos), mat);
      // Bones carry the whole world transform; in the default (attached) bind mode the mesh
      // undoes its own each frame, so it can sit anywhere under the root.
      mesh.frustumCulled = false;
      mesh.castShadow = e.shadow;
      mesh.receiveShadow = true;
      this.root.add(mesh);
      mesh.bind(skeleton, new THREE.Matrix4());
    }
  }

  private buildTorso(B: THREE.Group) {
    const T = new THREE.Group();
    T.position.y = -LIFT; // children use ground heights
    B.add(T);
    // Dark waist frame between the chest and the hips.
    const waist: Section[] = [
      { y: 6.3, w: 1.2, d: 0.9, n: 2.45 },
      { y: 6.72, w: 1.05, d: 0.82, n: 2.45 },
      { y: 7.05, w: 1.2, d: 0.92, n: 2.45 },
    ];
    T.add(this.loft(waist, 'frame'));
    // White ab plate between the chest and the hips.
    T.add(this.facet(this.armour(arc(waist, [6.5, 6.7, 6.95], [228, 230, 228], [312, 310, 312], 0.04), 'primary', 0.07, 8)));
    // Navy chest: broad and deep at the pecs with a keel down the middle, narrowing to the waist.
    const chest: Section[] = [
      { y: 6.75, w: 0.72, d: 0.58, n: 3, z: 0.0 },
      { y: 7.05, w: 1.28, d: 0.94, n: 4, ridge: 0.6, z: -0.16 },
      { y: 7.65, w: 1.62, d: 1.08, n: 5, ridge: 0.5, z: -0.2 },
      { y: 8.15, w: 1.95, d: 1.1, n: 6, ridge: 0.4, z: -0.18 },
      { y: 8.5, w: 1.75, d: 0.9, n: 5, z: -0.07 },
      { y: 8.62, w: 1.0, d: 0.7, n: 3, z: -0.04 },
    ];
    T.add(this.facet(this.loft(chest, 'secondary', { radial: 8 })));
    // Gunmetal abdominal plates under the chest.
    for (const [y, w] of [[6.62, 0.78], [6.42, 0.68]]) {
      T.add(this.at(this.plate([[-w / 2, 0.09], [w / 2, 0.09], [w / 2 - 0.06, -0.09], [-w / 2 + 0.06, -0.09]], 0.12, 'metal', 0.02, { pillow: 0.3 }), 0, y, -0.5, 0.1));
    }
    // The chest's lower edge runs down to a point over the waist: a navy keel with a gold rim.
    T.add(this.at(this.rimmed([[-0.62, 0.22], [0.62, 0.22], [0.3, -0.12], [0, -0.48], [-0.3, -0.12]], 0.18, 'secondary', { pillow: 0.3 }, 0.03), 0, 6.92, -0.52, 0.18));
    // Gold collar ring and a gold V running from the collar down the keel.
    const collar: Section[] = [
      { y: 8.42, w: 1.24, d: 0.92, n: 2.63 },
      { y: 8.66, w: 1.0, d: 0.84, n: 2.63, z: -0.04 },
      { y: 8.9, w: 0.8, d: 0.72, n: 2.45, z: -0.08 },
    ];
    T.add(this.loft(collar, 'primary', { capTop: false }));
    T.add(this.band(collar, 1.7, 1.95, 0.02));
    this.surfaceLine(T, chest, [[8.52, -0.78], [7.7, 0], [8.52, 0.78]], -1, 0.085);
    // Angled pec plates standing proud of the chest, each with three gold vents.
    const pecs = arc(chest, [7.3, 7.7, 8.1, 8.42], [276, 274, 274, 278], [332, 340, 345, 340], 0.05);
    T.add(this.facet(this.armour(pecs, 'secondary', 0.1, 8)));
    const pecsL = arc(chest, [7.3, 7.7, 8.1, 8.42], [208, 200, 195, 200], [264, 266, 266, 262], 0.05);
    T.add(this.facet(this.armour(pecsL, 'secondary', 0.1, 8)));
    for (const s of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const y = 7.72 + i * 0.16;
        this.surfaceLine(T, s > 0 ? pecs : pecsL, [[y, s * 0.42], [y, s * 0.78]], -1, 0.055);
      }
    }
    // White hip armour: a short pelvis with a long pointed front plate and side skirts.
    const pelvis: Section[] = [
      { y: 5.45, w: 1.3, d: 0.95, n: 2.63 },
      { y: 5.9, w: 1.7, d: 1.15, n: 2.81 },
      { y: 6.5, w: 1.45, d: 1.0, n: 2.72 },
    ];
    T.add(this.loft(scaled(pelvis, 0.9), 'frame'));
    // White hip plates over the sides and back, with a gold belt line.
    T.add(this.armour(arc(pelvis, [5.5, 5.9, 6.4], [-38, -40, -42], [38, 40, 42])));
    T.add(this.armour(arc(pelvis, [5.5, 5.9, 6.4], [142, 140, 138], [218, 220, 222])));
    T.add(this.armour(arc(pelvis, [5.5, 5.9, 6.4], [58, 56, 54], [122, 124, 126])));
    const front = this.rimmed(
      [
        [-0.4, 0.4],
        [0.4, 0.4],
        [0.36, -0.22],
        [0, -0.72],
        [-0.36, -0.22],
      ],
      0.14,
      'primary',
      { pillow: 0.25, curve: 0.25 },
      0.035,
    );
    T.add(this.at(front, 0, 5.95, -0.68, 0.3));
    // Crotch block.
    T.add(this.loft([{ y: 5.15, w: 0.45, d: 0.6, n: 2.45 }, { y: 5.42, w: 0.62, d: 0.75, n: 2.45 }], 'frame'));
    for (const s of [-1, 1]) {
      const M = this.mirror(T, s);
      const skirt = this.rimmed(
        [
          [-0.5, 0.45],
          [0.5, 0.45],
          [0.46, -0.9],
          [0.1, -1.25],
          [-0.42, -1.05],
        ],
        0.12,
        'primary',
        { pillow: 0.2, curve: 0.2 },
        0.03,
      );
      const hold = new THREE.Group();
      hold.add(this.at(skirt, 0, 0, 0, 0, Math.PI / 2, 0));
      M.add(this.at(hold, 1.04, 5.78, 0.0, 0, 0, 0.34));
    }
    // Rear skirt.
    for (const s of [-1, 1]) {
      T.add(this.at(this.rimmed([[-0.26, 0.3], [0.26, 0.3], [0.22, -0.55], [-0.2, -0.6]], 0.1, 'frame', { pillow: 0.2 }, 0.03), s * 0.3, 5.72, 0.58, -0.2, 0, s * 0.12));
    }
  }

  private buildHead(B: THREE.Group) {
    const H = this.head;
    H.position.set(0, Y(8.8), -0.22);
    H.scale.set(1, 1, 1);
    B.add(H);
    H.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.26, 0.36, 16), this.m.frame), 0, 0.08, 0.04));
    // Helmet: narrow, low and long front to back, with a keel over the crown and the back
    // drawn out to a point.
    const helmet: Section[] = [
      { y: 0.2, w: 0.48, d: 0.6, n: 2.3, z: 0.02, front: 0.8 },
      { y: 0.45, w: 0.7, d: 0.88, n: 2.4, z: 0.06, front: 0.85 },
      { y: 0.74, w: 0.84, d: 1.04, n: 2.5, z: 0.1, back: 1.2 },
      { y: 0.96, w: 0.76, d: 0.96, n: 2.4, z: 0.14, ridge: 0.3, ridgeBack: 0.2 },
      { y: 1.1, w: 0.44, d: 0.66, n: 2.2, z: 0.18, ridge: 0.4 },
      { y: 1.16, w: 0.06, d: 0.12, n: 2, z: 0.2 },
    ];
    H.add(this.loft(helmet, 'primary', { capTop: false, radial: 40 }));
    // Rear point of the helmet.
    H.add(this.at(this.plate([[0, 0.22], [0.75, 0.16], [0, -0.2]], 0.26, 'primary', 0.04, { pillow: 0.35 }), 0, 0.78, 0.58, 0, -Math.PI / 2, 0));
    // Dark face set into the helmet front.
    H.add(
      this.loft(
        [
          { y: 0.2, w: 0.26, d: 0.3, n: 2.27, z: -0.3 },
          { y: 0.44, w: 0.34, d: 0.34, n: 2.45, z: -0.37 },
          { y: 0.62, w: 0.38, d: 0.3, n: 2.45, z: -0.39 },
        ],
        'frame',
      ),
    );
    for (const s of [-1, 1]) {
      const M = this.mirror(H, s);
      // Cyan eye, slanted up and out.
      M.add(this.at(this.plate([[0, -0.02], [0.32, 0.08], [0.34, 0.24], [0.02, 0.15]], 0.05, 'glow', 0), 0.03, 0.52, -0.5, 0, -0.35, 0));
      // Brow plate over the eye.
      M.add(this.at(this.plate([[0, 0.02], [0.34, 0.12], [0.36, 0.2], [0, 0.12]], 0.08, 'primary', 0.02), 0.0, 0.7, -0.45, 0.25, -0.35, 0));
      // Cheek guard sweeping down to a pointed chin.
      M.add(this.at(this.plate([[0, 0], [0.3, 0.3], [0.3, 0.52], [0.18, 0.5], [0, 0.18]], 0.12, 'primary', 0.02), 0.0, 0.08, -0.42, 0.1, -0.45, 0));
      // Round ear disc on the side of the helmet: a dark ring with a gold centre.
      M.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.16, 0.08, 24), this.m.frame), 0.38, 0.5, 0.02, 0, 0, Math.PI / 2));
      M.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.06, 20), this.m.metal), 0.42, 0.5, 0.02, 0, 0, Math.PI / 2));
      // Long gold antenna in a V from the forehead.
      const ant = this.plate([[-0.05, 0], [0.05, 0], [0.02, 0.98], [0.0, 1.02]], 0.045, 'trim', 0.01);
      const ah = new THREE.Group();
      ah.add(this.at(ant, 0, 0, 0, 0.5, 0, -0.72));
      M.add(this.at(ah, 0.03, 0.78, -0.56));
      // Long white blade from the crown, swept back and out.
      M.add(this.at(this.plate([[-0.055, 0], [0.055, 0], [0.015, 1.45], [0, 1.5]], 0.04, 'primary', 0.01), 0.14, 0.98, 0.1, 1.2, 0, -0.42));
    }
    // White mouth plate under the eyes, with a dark slit.
    H.add(this.at(this.plate([[-0.2, 0.3], [0.2, 0.3], [0.14, 0.02], [0, -0.06], [-0.14, 0.02]], 0.1, 'primary', 0.02, { pillow: 0.4 }), 0, 0.14, -0.5, -0.12));
    H.add(this.at(new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.16, 0.03), this.m.frame), 0, 0.3, -0.59, -0.12));
    // Gold forehead crest.
    H.add(this.at(this.plate([[-0.14, 0], [0.14, 0], [0, 0.32]], 0.08, 'trim', 0.015), 0, 0.72, -0.58, -0.3));
    // Visor: the helmet's brow drawn forward over the face.
    H.add(this.at(this.plate([[-0.36, 0], [0.36, 0], [0.2, 0.22], [-0.2, 0.22]], 0.34, 'primary', 0.03, { pillow: 0.3 }), 0, 0.72, -0.4, -0.25));
  }

  /** The back: a ringed cyan core on the navy back, a gold chevron below, and two thrusters. */
  private buildBack(B: THREE.Group) {
    const core = new THREE.Group();
    this.core = core;
    core.position.set(0, Y(7.75), 1.0);
    core.scale.set(0.9, 0.9, 1.6);
    B.add(core);
    core.add(this.at(this.lathe([[0.05, 0.5], [0.56, 0.5], [0.66, 0.42], [0.66, -0.05], [0.05, -0.05]], 'metal', 40), 0, 0, 0, Math.PI / 2, 0, 0));
    core.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.04, 10, 48), this.m.metal), 0, 0, 0.44));
    core.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.04, 12, 48), this.m.glow), 0, 0, 0.51));
    core.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.4, 40), this.m.frame), 0, 0, 0.505));
    core.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.035, 12, 40), this.m.glow), 0, 0, 0.52));
    core.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.1, 24), this.m.frame), 0, 0, 0.522));
    // Gold chevron under the core.
    B.add(this.at(this.rimmed([[-0.32, 0.2], [0.32, 0.2], [0.14, -0.32], [-0.14, -0.32]], 0.1, 'trim', { pillow: 0.15 }, 0.03, 'secondary'), 0, Y(6.95), 0.42, 0.2));
    for (const s of [-1, 1]) this.thruster(this.thrusters, s * 0.42, Y(6.8), 0.4, 0.42, 0.55);
    // Navy wing-root housings with gold edges on the shoulder blades, either side of the core.
    for (const s of [-1, 1]) {
      const hs = this.rimmed([[-0.18, -0.4], [0.16, -0.28], [0.2, 0.36], [-0.12, 0.44]], 0.3, 'secondary', { pillow: 0.3 }, 0.035);
      this.wingRoots.add(this.at(hs, s * 0.92, Y(8.3), 0.62, -0.1, 0, s * -0.18));
      if (s < 0) hs.scale.x = -1;
    }
    // A white tail plate between the hips, below the chevron.
    B.add(this.at(this.rimmed([[-0.22, 0.3], [0.22, 0.3], [0.1, -0.6], [0, -0.75], [-0.1, -0.6]], 0.12, 'primary', { pillow: 0.25 }, 0.03), 0, Y(6.0), 0.62, -0.25));
  }

  /** A broad pauldron over the shoulder joint, pointed up and out, with a gold edge. */
  private buildShoulder(B: THREE.Group, s: number) {
    const M = this.mirror(B, s);
    const S = new THREE.Group();
    S.position.set(1.22, Y(7.88), 0.02);
    S.scale.setScalar(1.18);
    M.add(S);
    S.add(new THREE.Mesh(new THREE.SphereGeometry(0.36, 24, 16), this.m.frame));
    // A rounded deltoid shell over the joint with a gold rim along its lower edge...
    const shell: Section[] = [
      { y: -0.66, w: 0.8, d: 0.74, n: 2.5, x: 0.14 },
      { y: -0.25, w: 0.92, d: 0.82, n: 2.6, x: 0.12 },
      { y: 0.12, w: 0.86, d: 0.78, n: 2.5, x: 0.08 },
      { y: 0.3, w: 0.5, d: 0.5, n: 2.3, x: 0.04 },
    ];
    S.add(this.facet(this.loft(shell, 'primary', { radial: 10 }), 0.3));
    S.add(this.band(shell, 0.1, 0.3, 0.025));
    // ...under a rounded roof lofted outward from the collar, thinning and rising to a point.
    // The loft runs along its own +y; turning it -90 degrees about z points that outward, so
    // a section's w is its thickness, d its depth front to back and a negative x lifts it.
    const roof = this.loft(
      [
        { y: -0.3, w: 0.66, d: 0.8, n: 1.8, x: 0.06 },
        { y: 0.1, w: 0.8, d: 0.88, n: 1.9, x: 0.0 },
        { y: 0.5, w: 0.58, d: 0.74, n: 1.9, x: -0.12 },
        { y: 0.82, w: 0.26, d: 0.42, n: 1.8, x: -0.26 },
        { y: 1.0, w: 0.05, d: 0.08, n: 1.8, x: -0.36 },
      ],
      'primary',
      { radial: 12 },
    );
    S.add(this.at(this.facet(roof, 0.35), 0.08, 0.26, 0.02, 0, -0.12, -Math.PI / 2 + 0.55));
    // Fin from the rear top edge, rising to ear height and sweeping back, with a gold edge.
    S.add(this.at(this.rimmed([[-0.25, 0], [0.3, 0], [0.6, 1.0], [0.0, 0.42]], 0.14, 'primary', { pillow: 0.4 }, 0.03), 0.3, 0.32, 0.3, 0, -0.6, -0.15));
  }

  private buildArm(B: THREE.Group, s: number) {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 1.34, Y(7.98), 0.04);
    B.add(shoulder);
    const M = this.mirror(shoulder, s);
    const upper: Section[] = [
      { y: -1.25, w: 0.42, d: 0.46, n: 2.45, x: 0.02 },
      { y: -0.75, w: 0.48, d: 0.52, n: 2.54, x: 0.03 },
      { y: -0.15, w: 0.5, d: 0.54, n: 2.45, x: 0.02 },
    ];
    M.add(this.loft(upper, 'primary'));
    const elbow = new THREE.Group();
    elbow.position.set(0.02, -1.32, 0);
    M.add(elbow);
    elbow.add(this.joint(0.24, 0.5));
    const fore: Section[] = [
      { y: -1.45, w: 0.66, d: 0.66, n: 2.36, x: 0.05, outer: 1.2 },
      { y: -1.2, w: 0.64, d: 0.62, n: 2.45, x: 0.05, outer: 1.15 },
      { y: -0.62, w: 0.56, d: 0.56, n: 2.54, x: 0.04 },
      { y: -0.08, w: 0.5, d: 0.52, n: 2.36, x: 0.03 },
    ];
    elbow.add(this.loft(scaled(fore, 0.84), 'frame'));
    elbow.add(this.armour(arc(fore, [-1.4, -1.2, -0.62, -0.12], [-84, -86, -86, -84], [100, 104, 106, 100])));
    elbow.add(this.armour(arc(fore, [-1.3, -1.2, -0.62, -0.18], [96, 96, 96, 98], [282, 282, 282, 280])));
    // Gold band round the wrist end of the guard.
    elbow.add(this.band(fore, 0.12, 0.32, 0.05));
    // Small dark-grey hand: a palm, four curled fingers and a thumb.
    const hand = new THREE.Group();
    hand.position.set(0.02, -1.5, 0);
    elbow.add(hand);
    hand.add(
      this.loft(
        [
          { y: -0.4, w: 0.36, d: 0.44, n: 2.6 },
          { y: -0.2, w: 0.4, d: 0.48, n: 2.7 },
          { y: 0.02, w: 0.32, d: 0.4, n: 2.5 },
        ],
        'frame',
      ),
    );
    for (let f = 0; f < 4; f++) {
      const finger = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.2, 0.09), this.m.frame);
      hand.add(this.at(finger, -0.1, -0.44, -0.15 + f * 0.1, 0, 0, 0.5));
    }
    hand.add(this.at(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.2, 0.1), this.m.frame), -0.04, -0.12, -0.22, 0.5, 0, 0));
    this.arms.push({ shoulder, elbow, side: s });
  }

  private buildLeg(B: THREE.Group, s: number) {
    const hip = new THREE.Group();
    hip.position.set(s * 0.6, Y(5.78), 0.02);
    B.add(hip);
    const M = this.mirror(hip, s);
    M.add(new THREE.Mesh(new THREE.SphereGeometry(0.4, 24, 16), this.m.frame));
    // Thigh: full at the top and front, narrowing to the knee.
    // Widths and depths measured off the concept sheet's back and side views.
    const thigh: Section[] = [
      { y: -2.1, w: 0.48, d: 0.64, n: 2.45, x: 0.02, z: -0.04 },
      { y: -1.78, w: 0.6, d: 0.78, n: 2.54, z: -0.06 },
      { y: -1.28, w: 0.86, d: 1.12, n: 2.63, x: 0.03, ridge: 0.15, z: -0.08 },
      { y: -0.78, w: 0.96, d: 1.18, n: 2.72, x: 0.05, ridge: 0.18, outer: 1.1, z: -0.08 },
      { y: -0.1, w: 0.9, d: 1.0, n: 2.63, x: 0.05, z: -0.04 },
    ];
    // Dark frame inside, with front, outer and back plates over it and gaps between.
    M.add(this.loft(scaled(thigh, 0.84), 'frame', { radial: 32 }));
    M.add(this.armour(arc(thigh, [-2.05, -1.78, -1.28, -0.78, -0.4, -0.12], [196, 190, 186, 184, 184, 184], [350, 352, 354, 354, 354, 354])));
    M.add(this.armour(arc(thigh, [-1.95, -1.28, -0.78, -0.15], [-10, -8, -8, -8], [86, 88, 88, 88])));
    M.add(this.armour(arc(thigh, [-2.0, -1.28, -0.78, -0.3, -0.12], [82, 84, 84, 84, 84], [192, 192, 192, 192, 192])));
    const knee = new THREE.Group();
    knee.position.set(0.02, -2.18, 0);
    M.add(knee);
    knee.add(this.joint(0.28, 0.8));
    knee.add(this.at(this.plate([[-0.26, 0.22], [0.26, 0.22], [0.2, -0.18], [0, -0.32], [-0.2, -0.18]], 0.16, 'primary', 0.03, { pillow: 0.3, curve: 0.5 }), 0, 0.02, -0.48, -0.15));
    // Shin, measured off the sheet: widest just under the knee, tapering to a pinch above the
    // ankle, then flaring into an ankle guard over the foot.
    const shin: Section[] = [
      { y: -2.98, w: 0.82, d: 0.98, n: 2.63, z: -0.08, front: 1.1 },
      { y: -2.72, w: 0.6, d: 0.74, n: 2.63, z: -0.04 },
      { y: -2.5, w: 0.52, d: 0.66, n: 2.54, ridge: 0.2, z: 0.02 },
      { y: -1.95, w: 0.64, d: 0.8, n: 2.54, ridge: 0.2, z: 0.02 },
      { y: -1.4, w: 0.88, d: 1.04, n: 2.63, ridge: 0.3, z: 0.04 },
      { y: -0.9, w: 1.08, d: 1.2, n: 2.72, ridge: 0.35, z: 0.06, front: 0.9, back: 1.1 },
      { y: -0.45, w: 1.08, d: 1.22, n: 2.72, ridge: 0.35, z: 0.06, front: 0.88, back: 1.08 },
      { y: -0.12, w: 0.94, d: 1.08, n: 2.54, z: 0.03 },
    ];
    knee.add(this.loft(scaled(shin, 0.84), 'frame', { radial: 32 }));
    // Front guard narrowing to a point under the knee, and a calf shell around the outside and back.
    knee.add(this.armourCut(arc(shin, [-2.95, -2.72, -2.5, -1.95, -1.4, -0.9, -0.45, -0.17], [196, 196, 198, 200, 198, 196, 196, 200], [344, 344, 342, 340, 342, 344, 344, 340]), [-2.58]));
    knee.add(this.armourCut(arc(shin, [-2.95, -2.72, -2.5, -1.95, -1.4, -0.9, -0.45, -0.17], [-18, -18, -16, -16, -18, -20, -20, -14], [200, 200, 198, 198, 198, 200, 200, 194]), [-2.58]));
    // Dark mechanism behind the knee, and three vent slits across the back of the calf.
    knee.add(this.at(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.5, 0.26), this.m.frame), 0, 0.02, 0.3));
    knee.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.7, 10), this.m.metal), 0.16, -0.35, 0.4, 0.2));
    for (let i = 0; i < 3; i++) this.surfaceLine(knee, shin, [[-0.8 - i * 0.14, -0.18], [-0.8 - i * 0.14, 0.18]], 1, 0.05, 'frame');
    this.surfaceLine(knee, shin, [[-0.3, 0.2], [-1.1, 0.22], [-1.8, 0.12]], -1, 0.035);
    const foot = new THREE.Group();
    foot.position.set(0.02, -2.82, 0);
    knee.add(foot);
    foot.add(this.at(new THREE.Mesh(new THREE.SphereGeometry(0.3, 20, 14), this.m.frame), 0, 0.05, 0));
    // The foot runs forward from the ankle: the holder turns local +y to −z, and local z up.
    const fh = new THREE.Group();
    fh.rotation.x = -Math.PI / 2;
    foot.add(fh);
    const upper: Section[] = [
      { y: -0.4, w: 0.6, d: 0.6, n: 2.45, z: -0.08 },
      { y: 0.0, w: 0.7, d: 0.62, n: 2.63, z: -0.24 },
      { y: 0.5, w: 0.62, d: 0.42, n: 2.63, z: -0.48 },
      { y: 0.95, w: 0.42, d: 0.22, n: 2.45, z: -0.68 },
      { y: 1.42, w: 0.06, d: 0.06, n: 2, z: -0.78 },
    ];
    fh.add(this.loft(upper, 'primary', { capTop: false }));
    // Dark sole wedge, a navy stripe over the toe, and a dark heel.
    fh.add(
      this.loft(
        [
          { y: 0.25, w: 0.64, d: 0.14, n: 2.9, z: -0.54 },
          { y: 0.6, w: 0.66, d: 0.14, n: 2.9, z: -0.7 },
          { y: 1.0, w: 0.44, d: 0.12, n: 2.45, z: -0.78 },
          { y: 1.48, w: 0.05, d: 0.05, n: 2, z: -0.8 },
        ],
        'frame',
        { capTop: false },
      ),
    );
    this.surfaceLine(fh, upper, [[-0.3, 0], [0.48, 0]], 1, 0.16, 'secondary');
    this.surfaceLine(fh, upper, [[-0.15, -0.18], [-0.15, 0.18]], 1, 0.035);
    // Gunmetal toe cap over the front of the foot.
    fh.add(this.loft(upper.filter((u) => u.y >= 0.5).map((u) => ({ ...u, w: u.w + 0.05, d: u.d + 0.05 })), 'metal', { capTop: false }));
    // Raised heel: a dark block under the back of the foot, so the foot stands on its toe and heel.
    foot.add(this.at(this.plate([[-0.05, -0.05], [0.58, -0.05], [0.46, -0.84], [0.3, -0.84]], 0.36, 'frame', 0.02), 0, 0, 0, 0, -Math.PI / 2, 0));
    this.legs.push({ hip, knee, foot, side: s });
  }

  /** Two navy blades a side, stacked so they read as one tapering wedge, mounted high on the back. */
  private buildWing(B: THREE.Group, s: number) {
    const mount = new THREE.Group();
    mount.position.set(s * 1.28, Y(8.75), 0.8);
    mount.scale.x = s;
    B.add(mount);
    // Swept back behind the body when folded (so the blades show broad from the side), flat in flight.
    const sweep = new THREE.Group();
    mount.add(sweep);
    const pivot = new THREE.Group();
    sweep.add(pivot);
    const blades: Blade[] = [];
    const defs = [
      // length, root width, z offset, folded and open angles below the arm
      { L: 6.1, w: 1.3, z: 0.04, folded: 1.37, open: 0.5 },
      { L: 5.35, w: 0.9, z: -0.04, folded: 1.37, open: 1.05 },
    ];
    defs.forEach((d, i) => {
      const bp = new THREE.Group();
      bp.position.set(0.25, 0, d.z);
      pivot.add(bp);
      const fp = new THREE.Group();
      bp.add(fp);
      const L = d.L;
      const tip = L * 0.94;
      const coded = new THREE.Group();
      fp.add(coded);
      // Navy blade: a straight wedge, widest at the root and tapering evenly into a short gold cap.
      // Its top rises past the root into a point.
      const lead: P2[] = [[-0.45, d.w * 0.42], [0.15, d.w * 0.5], [tip, d.w * 0.05]];
      coded.add(
        this.plate(
          [
            [0, -d.w * 0.5],
            [tip, -d.w * 0.03],
            ...lead.slice().reverse(),
          ],
          0.1,
          'wing',
          0.03,
        ),
      );
      coded.add(
        this.plate(
          [
            [tip - 0.02, -d.w * 0.03],
            [L, d.w * 0.01],
            [tip - 0.02, d.w * 0.05],
          ],
          0.09,
          'trim',
          0.025,
        ),
      );
      // Gold on the pointed top and down the leading edge for the upper 45% of the blade, as on the concept.
      // Only on the outer blade: the inner one is the darker layer behind it, and its gold showed
      // between the two in flight.
      for (let k = 0; k < (i === 0 ? lead.length - 1 : 0); k++) {
        const [ax, ay] = lead[k];
        const f = k === 0 ? 1 : 0.45;
        const bx = ax + (lead[k + 1][0] - ax) * f, by = ay + (lead[k + 1][1] - ay) * f;
        const edge = new THREE.Mesh(new THREE.BoxGeometry(Math.hypot(bx - ax, by - ay) + 0.06, 0.08, 0.1), this.m.trim);
        edge.position.set((ax + bx) / 2, (ay + by) / 2 + 0.04, 0);
        edge.rotation.z = Math.atan2(by - ay, bx - ax);
        coded.add(edge);
      }
      // A small dark clamp over the root.
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.2), this.m.frame);
      cap.position.set(0.3, -d.w * 0.38, 0);
      coded.add(cap);
      // A short gold slash inset from the leading edge, a third of the way down, as on the concept.
      if (i === 0) {
        const [ax, ay] = lead[1], [bx, by] = lead[2];
        const inset = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.05, 0.18), this.m.trim);
        inset.position.set(ax + (bx - ax) * 0.33, ay + (by - ay) * 0.33 - 0.28, 0);
        inset.rotation.z = Math.atan2(by - ay, bx - ax);
        coded.add(inset);
      }
      // One mesh per material.
      mergeStatic(coded);
      // The thin trim and panel lines add nothing to the shadow but a draw call each.
      for (const c of coded.children) if ((c as THREE.Mesh).material !== this.m.wing) c.userData.noShadow = true;
      // Energy sheet trailing below the blade in flight.
      fp.add(this.energyBlade(L * 0.95, 1.8, 0.35));
      if (i === 0) {
        const a = new THREE.Object3D();
        a.position.set(L, 0, 0);
        fp.add(a);
        this.trailAnchors.push(a);
      }
      blades.push({ pivot: bp, twist: fp, folded: d.folded, open: d.open, coded, length: L });
    });
    this.wings.push({ sweep, pivot, side: s, blades });
  }

  /* --------------------------- paint & anim -------------------------- */

  setPaint(p: Paint) {
    this.paint = p;
    this.model?.setPaint(new THREE.Color(p.primary), new THREE.Color(p.secondary), new THREE.Color(p.trim), new THREE.Color(p.glow));
    (this.m.primary as THREE.MeshPhysicalMaterial).color.set(p.primary);
    (this.m.pearl as THREE.MeshPhysicalMaterial).color.set(p.primary).multiplyScalar(1.15);
    (this.m.secondary as THREE.MeshPhysicalMaterial).color.set(p.secondary);
    // Navy and near-black wings read a little softer and greyer than the chest, as on the concept.
    // Warm paints keep their colour: the grey turned red and orange wings pink.
    const wing = (this.m.wing as THREE.MeshPhysicalMaterial).color.set(p.secondary);
    const hsl = wing.getHSL({ h: 0, s: 0, l: 0 });
    if ((hsl.h > 0.5 && hsl.h < 0.75) || hsl.l < 0.15) wing.lerp(new THREE.Color('#6a7494'), 0.22);
    (this.m.trim as THREE.MeshStandardMaterial).color.set(p.trim);
    const g = this.m.glow as THREE.MeshStandardMaterial;
    // A dark base under a moderate glow keeps the hue saturated instead of washing to white.
    g.color.set(p.glow).multiplyScalar(0.3);
    g.emissive.set(p.glow);
    (this.m.flame as THREE.MeshBasicMaterial).color.set(p.glow).lerp(new THREE.Color('#ffffff'), 0.3);
    (this.m.field as THREE.MeshBasicMaterial).color.set(p.glow);
    this.light.color.set(p.glow);
    for (const [a, b] of this.skinMats) (b as THREE.MeshStandardMaterial).color.copy((a as THREE.MeshStandardMaterial).color);
  }

  update(dt: number, s: MechState) {
    this.t += dt;
    const k = (r: number) => Math.min(1, dt * r);
    const thrust = s.landed ? 0.05 : 0.25 + s.throttle * 0.75 + (s.boost ? 0.9 : 0);
    (this.m.flame as THREE.MeshBasicMaterial).opacity = 0.2 + thrust * 0.3;
    // The energy sheets only light up in flight.
    const field = this.m.field as THREE.MeshBasicMaterial;
    field.opacity += ((s.landed ? 0 : 0.55 + thrust * 0.25) - field.opacity) * k(3);
    for (const f of this.flames) {
      const flicker = 0.85 + Math.sin(this.t * 60 + f.mesh.id) * 0.08 + Math.random() * 0.1;
      const len = Math.max(0.02, thrust * flicker);
      f.mesh.scale.set(f.size, f.size * len, f.size);
      f.mesh.position.set(f.exit.x, f.exit.y - 2 * f.size * len, f.exit.z);
    }
    // The sculpted body is pale all over, so the underglow is kept faint or it turns it cyan.
    const glowScale = this.model ? 0.2 : 1;
    this.light.intensity += ((s.landed ? 0 : (12 + thrust * 40) * glowScale) - this.light.intensity) * k(3);

    const sweep = THREE.MathUtils.clamp((s.speed - 60) / 160, 0, 1);
    const targetSpread = s.landed ? 0 : s.boost ? 1.12 : 1 - sweep * 0.18;
    this.spread += (targetSpread - this.spread) * k(3);
    const sp = this.spread;
    const open = Math.min(1, sp);
    for (const w of this.wings) {
      w.pivot.rotation.z = lerp(0.3, 0.5, open);
      // Folded, the blades hang flat behind the back with their tips leaning back, so they show
      // broad from behind and as a thin diagonal from the side.
      w.sweep.rotation.y = lerp(0, -0.16, open);
      w.sweep.rotation.x = lerp(-0.33, 0, open);
      const flex = -0.16 * open + s.pitchRate * 0.03 + w.side * s.rollRate * 0.05;
      w.pivot.rotation.y += (flex - w.pivot.rotation.y) * k(5);
      w.blades.forEach((b, i) => {
        b.pivot.rotation.z = -(lerp(b.folded, b.open, sp) + Math.sin(this.t * 1.6 + i * 0.7) * 0.012 * open);
        b.twist.rotation.x = lerp(0.75, 0, open);
      });
    }

    const lean = s.landed ? 0 : -1.35 - sweep * 0.12 + s.pitchRate * 0.06;
    this.body.rotation.x += (lean - this.body.rotation.x) * k(3);
    // Counter-pitch the head in flight so the eyes look ahead instead of at the ground.
    this.head.rotation.x = THREE.MathUtils.clamp(-this.body.rotation.x / 1.35, 0, 1.2) * 1.1 + 0.05;
    this.head.rotation.y += ((s.landed ? 0.12 : 0) - this.head.rotation.y) * k(3);
    const bob = s.landed ? 0 : Math.sin(this.t * 1.7) * 0.08;
    this.body.position.y += ((s.landed ? LIFT : 0) + bob - this.body.position.y) * k(3);
    for (const leg of this.legs) {
      // Standing: feet planted wide, thighs a little forward and shins back, so the knee leads,
      // toes turned out (the mirror flips the turn).
      const stand = leg.side < 0 ? 0.1 : 0.06;
      leg.hip.rotation.x += ((s.landed ? stand : 0.05 - sweep * 0.05) - leg.hip.rotation.x) * k(3);
      leg.hip.rotation.z += ((s.landed ? leg.side * 0.15 : leg.side * 0.06) - leg.hip.rotation.z) * k(3);
      leg.knee.rotation.x += ((s.landed ? -0.27 : -0.15 - sweep * 0.05) - leg.knee.rotation.x) * k(3);
      leg.foot.rotation.y += ((s.landed ? -0.4 : 0) - leg.foot.rotation.y) * k(3);
      leg.foot.rotation.z += ((s.landed ? -0.2 : 0) - leg.foot.rotation.z) * k(3);
      // In flight the toes point back along the leg.
      leg.foot.rotation.x += ((s.landed ? 0.17 : -1.15) - leg.foot.rotation.x) * k(3);
    }
    for (const arm of this.arms) {
      // In flight the arms lie back along the body; standing they hang a little out with soft elbows.
      arm.shoulder.rotation.x += ((s.landed ? 0.04 : -0.2 - sweep * 0.06) - arm.shoulder.rotation.x) * k(3);
      arm.shoulder.rotation.z += (arm.side * (s.landed ? 0.21 : 0.12) - arm.shoulder.rotation.z) * k(3);
      arm.elbow.rotation.x += ((s.landed ? (arm.side < 0 ? 0.3 : 0.22) : 0.12) - arm.elbow.rotation.x) * k(3);
    }
    if (this.model) this.poseModel(this.model);
  }

  /**
   * Drive the sculpted body's bones from the coded joints. The sculpt is already in a standing
   * pose, so each bone takes the joint's offset from the coded standing pose.
   */
  private poseModel(m: MechModel) {
    const b = m.bones;
    // The sculpt's head tips back a little less than the coded one in flight, so its helmet and
    // horns stay clear of the backpack.
    b.head.rotation.set((this.head.rotation.x - 0.05) * 0.8, this.head.rotation.y * 0.5, 0);
    // The sculpt's head (with its helmet and horns) is a little large for the concept's proportions.
    b.head.scale.set(0.84, 0.9, 0.9);
    for (const leg of this.legs) {
      const i = leg.side < 0 ? 0 : 1;
      const s = leg.side;
      b.hip[i].rotation.set(leg.hip.rotation.x - (s < 0 ? 0.1 : 0.06), 0, leg.hip.rotation.z - s * 0.11);
      b.knee[i].rotation.set(leg.knee.rotation.x + 0.27, 0, 0);
      b.foot[i].rotation.set(leg.foot.rotation.x - 0.17, s * (leg.foot.rotation.y + 0.4), s * (leg.foot.rotation.z + 0.2));
    }
    for (const arm of this.arms) {
      const i = arm.side < 0 ? 0 : 1;
      const s = arm.side;
      b.shoulder[i].rotation.set(arm.shoulder.rotation.x - 0.04, 0, arm.shoulder.rotation.z - s * 0.21);
      b.elbow[i].rotation.set(arm.elbow.rotation.x - (s < 0 ? 0.3 : 0.22), 0, 0);
    }
  }
}
