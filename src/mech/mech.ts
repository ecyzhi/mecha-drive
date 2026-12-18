import * as THREE from 'three';
import { TessellateModifier } from 'three/examples/jsm/modifiers/TessellateModifier.js';
import { mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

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
  { id: 'seraph', name: 'Seraph', primary: '#ebe4d6', secondary: '#1a2350', trim: '#cfa14e', glow: '#5fe8ff', trail: '#7fd6ff' },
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

type MatKey = 'primary' | 'matte' | 'wingNavy' | 'trimSoft' | 'secondary' | 'trim' | 'frame' | 'glow' | 'flame' | 'field';
type P2 = [number, number];
type V3 = [number, number, number];

interface ShellOpts {
  /** Superellipse exponent around the sides: 1 is round, lower is boxier. */
  n?: number;
  /** Exponent from top to bottom (defaults to n). */
  ny?: number;
  /** Width scale at the top and bottom (x), and depth scale (z) if different. */
  top?: number;
  bottom?: number;
  topD?: number;
  bottomD?: number;
  /** Push the ends back along +z by bend * y^2. */
  bend?: number;
  /** Slide the top sideways by shear * y. */
  shear?: number;
  /** Squash the back half (z > 0) by this factor. */
  flatBack?: number;
  seg?: number;
}

interface PlateShape {
  /** Bend the plate so its edges sweep back along +z: curve * (offset from centre)^2. */
  curve?: number;
  /** Bend across the outline's y axis instead of x. */
  curveAxis?: 'x' | 'y';
  /** Shrink both faces toward the centre so the edges slope like sculpted armour. */
  pillow?: number;
  /** Tessellate more coarsely (for hidden backing plates). */
  coarse?: boolean;
}

/**
 * Adds armour detail to a lit material in its own shader: staggered panel seams
 * projected on each part's dominant axis, slight per-panel tint, and rougher seams.
 */
function addPanelDetail(mat: THREE.MeshStandardMaterial, size: number, seam = 0.6, aspect = 0.62) {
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
  vec2 g = pc / vec2(uPanel, uPanel * uAspect);
  g.x += panelHash(vec2(floor(g.y), 3.0)) * 0.9; // stagger rows like plating
  vec2 cell = floor(g);
  vec2 f = abs(fract(g) - 0.5);
  vec2 fw = fwidth(g);
  float edge = 0.5 - max(f.x, f.y);
  float aa = max(fw.x, fw.y);
  float panelLine = (1.0 - smoothstep(0.008, 0.008 + aa * 1.2, edge)) * (1.0 - smoothstep(0.08, 0.25, aa));
  diffuseColor.rgb *= (0.985 + 0.03 * panelHash(cell)) * (1.0 - panelLine * uSeam);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.85, panelLine);`,
      );
  };
}

const lerp = THREE.MathUtils.lerp;

interface Flame {
  mesh: THREE.Mesh;
  exit: THREE.Vector3;
  size: number;
}

interface Feather {
  pivot: THREE.Group;
  folded: number;
  open: number;
}

/**
 * A slim winged mech modelled in code. Faces -Z with +Y up when standing; in flight
 * the body leans forward so its back (+Z) faces the sky and the wings spread flat.
 */
export class Mech {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  readonly trailAnchors: THREE.Object3D[] = [];
  private readonly m: Record<MatKey, THREE.Material>;
  private readonly nozzleMat = new THREE.MeshStandardMaterial({ color: '#2a2e38', metalness: 0.9, roughness: 0.3, side: THREE.DoubleSide });
  private readonly flames: Flame[] = [];
  private readonly wings: { pivot: THREE.Group; side: number; feathers: Feather[] }[] = [];
  private readonly legs: { hip: THREE.Group; knee: THREE.Group; foot: THREE.Group; side: number }[] = [];
  private head = new THREE.Group();
  /** Shoulder shields: raised proud in flight, settled flush on the dome when standing. */
  private shields: THREE.Group[] = [];
  private readonly arms: { shoulder: THREE.Group; elbow: THREE.Group; side: number }[] = [];
  private readonly light: THREE.PointLight;
  private spread = 1;
  private t = 0;

  constructor() {
    const primary = new THREE.MeshPhysicalMaterial({
      color: '#ebe4d6',
      roughness: 0.55,
      metalness: 0.1,
      clearcoat: 0.12,
      clearcoatRoughness: 0.5,
      iridescence: 0.2,
      iridescenceIOR: 1.3,
    });
    const secondary = new THREE.MeshPhysicalMaterial({ color: '#1a2350', roughness: 0.45, metalness: 0.3, clearcoat: 0.12, clearcoatRoughness: 0.5 });
    addPanelDetail(primary, 1.6, 0.4);
    addPanelDetail(secondary, 0.65, 0.45);
    // Matte pearl for the long wing arms, which otherwise catch the sun and bloom.
    const matte = new THREE.MeshStandardMaterial({ color: '#ebe4d6', roughness: 0.78, metalness: 0.05 });
    // Wing parts: long seams running along each feather instead of a tile grid.
    addPanelDetail(matte, 3, 0.35, 0.1);
    const wingNavy = new THREE.MeshPhysicalMaterial({ color: '#1a2350', roughness: 0.6, metalness: 0.3, clearcoat: 0.12, clearcoatRoughness: 0.5 });
    addPanelDetail(wingNavy, 3, 0.4, 0.1);
    this.m = {
      primary,
      matte,
      wingNavy,
      secondary,
      trim: new THREE.MeshStandardMaterial({ color: '#cfa14e', metalness: 1, roughness: 0.5 }),
      // Satin gold for the wing edges: the stacked rims caught the sun together and bloomed.
      trimSoft: new THREE.MeshStandardMaterial({ color: '#c49a52', metalness: 0.6, roughness: 0.7 }),
      frame: new THREE.MeshStandardMaterial({ color: '#262a33', metalness: 0.8, roughness: 0.4 }),
      glow: new THREE.MeshStandardMaterial({ color: '#5fe8ff', emissive: '#5fe8ff', emissiveIntensity: 2.2 }),
      flame: new THREE.MeshBasicMaterial({ color: '#9fe8ff', transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }),
      field: new THREE.MeshBasicMaterial({
        color: '#5fe8ff',
        vertexColors: true,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    };
    this.build();
    this.light = new THREE.PointLight('#7fd8ff', 30, 40, 2);
    this.light.position.set(0, 1.5, 3);
    this.root.add(this.light);
  }

  /* ----------------------------- helpers ----------------------------- */

  /** An armour plate from a 2D outline (x right, y up), extruded along z and centred, optionally sculpted. */
  private plate(pts: P2[], depth: number, mat: MatKey, bevel = 0.05, shape: PlateShape = {}) {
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
    // Subdivide so the faces can bend, then sculpt.
    const span = Math.max(maxX - minX, maxY - minY);
    const minor = Math.min(maxX - minX, maxY - minY);
    const edge = Math.max(0.28, Math.min(span / 5, minor / 1.6)) * (shape.coarse ? 2.2 : 1);
    geo = new TessellateModifier(edge, 6).modify(geo);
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
      const off = shape.curveAxis === 'y' ? y - cy : x - cx;
      z += curve * off * off;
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

  /**
   * A plate with a thinner, slightly larger plate through its middle in another material,
   * so a narrow border (gold by default) shows around the edge from either side.
   */
  private rimmed(pts: P2[], depth: number, mat: MatKey, shape: PlateShape = {}, rim = 0.05, rimMat: MatKey = 'trim') {
    const g = new THREE.Group();
    g.add(this.plate(pts, depth, mat, 0.04, shape));
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const grown = pts.map(([x, y]): P2 => {
      const dx = x - cx;
      const dy = y - cy;
      const l = Math.hypot(dx, dy) || 1;
      return [x + (dx / l) * rim, y + (dy / l) * rim];
    });
    g.add(this.plate(grown, depth * 0.35, rimMat, 0.015, { ...shape, pillow: 0, coarse: true }));
    return g;
  }

  private at<T extends THREE.Object3D>(o: T, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): T {
    o.position.set(x, y, z);
    o.rotation.set(rx, ry, rz);
    return o;
  }

  /** A thin glowing strip from a to b (parent-local coordinates). */
  private strip(parent: THREE.Object3D, a: V3, b: V3, w = 0.06) {
    const va = new THREE.Vector3(...a);
    const vb = new THREE.Vector3(...b);
    const s = new THREE.Mesh(new THREE.BoxGeometry(w, w, va.distanceTo(vb)), this.m.glow);
    s.position.copy(va).lerp(vb, 0.5);
    s.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), vb.clone().sub(va).normalize());
    parent.add(s);
    return s;
  }

  /** A turned part from a (radius, height) profile, e.g. nozzles. */
  private lathe(profile: P2[], mat: MatKey | THREE.Material, segments = 20) {
    const geo = new THREE.LatheGeometry(
      profile.map(([r, y]) => new THREE.Vector2(r, y)),
      segments,
    );
    return new THREE.Mesh(geo, typeof mat === 'string' ? this.m[mat] : mat);
  }

  /** A thruster bell opening toward -y with a glowing throat and a flame. */
  private thruster(parent: THREE.Object3D, x: number, y: number, z: number, size: number, flameSize: number) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.scale.setScalar(size);
    parent.add(g);
    g.add(this.lathe([[0.26, 0.32], [0.3, 0.12], [0.4, -0.12], [0.5, -0.32]], this.nozzleMat));
    g.add(this.lathe([[0.31, 0.42], [0.34, 0.32], [0.34, 0.22], [0.31, 0.16]], 'trim'));
    g.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.26, 18), this.m.glow), 0, 0.2, 0, Math.PI / 2));
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.4, 4, 16, 1, true), this.m.flame);
    flame.rotation.x = Math.PI;
    g.add(flame);
    this.flames.push({ mesh: flame, exit: new THREE.Vector3(0, -0.3, 0), size: flameSize });
  }

  /**
   * A sculpted armour shell: a superellipsoid (n < 1 is boxier, 1 is round) that can taper
   * toward its top or bottom and bend its ends back along +z. Gives curved, layered armour
   * that flat extrusions can't.
   */
  private shell(w: number, h: number, d: number, mat: MatKey, o: ShellOpts = {}) {
    const n = Math.min(0.9, (o.n ?? 0.55) * 0.7);
    const ny = o.ny ?? n;
    const seg = o.seg ?? 28;
    let geo: THREE.BufferGeometry = new THREE.SphereGeometry(1, seg, Math.max(10, Math.round(seg * 0.65)));
    geo.deleteAttribute('uv');
    geo.deleteAttribute('normal');
    geo = mergeVertices(geo);
    const pos = geo.getAttribute('position');
    const pw = (v: number, e: number) => Math.sign(v) * Math.pow(Math.abs(v), e);
    for (let i = 0; i < pos.count; i++) {
      let x = pw(pos.getX(i), n);
      let y = pw(pos.getY(i), ny);
      let z = pw(pos.getZ(i), n);
      const t = (y + 1) / 2;
      const sx = lerp(o.bottom ?? 1, o.top ?? 1, t);
      const sz = lerp(o.bottomD ?? o.bottom ?? 1, o.topD ?? o.top ?? 1, t);
      x *= (w / 2) * sx;
      z *= (d / 2) * sz;
      // A flatter back face (for plates that sit on the frame).
      if (o.flatBack && z > 0) z *= o.flatBack;
      y *= h / 2;
      z += (o.bend ?? 0) * y * y;
      x += (o.shear ?? 0) * y;
      pos.setXYZ(i, x, y, z);
    }
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, this.m[mat]);
  }

  /** A shell with a slightly larger gold copy behind it, so a thin trim line rings its edge. */
  private trimmed(w: number, h: number, d: number, mat: MatKey, o: ShellOpts = {}, rim = 0.05) {
    const g = new THREE.Group();
    g.add(this.shell(w, h, d, mat, o));
    const r = rim * 0.5;
    const t = this.shell(w + r * 2, h + r * 2, d * 0.15, 'trim', { ...o, seg: Math.min(o.seg ?? 28, 20) });
    t.position.z = d * 0.12;
    g.add(t);
    return g;
  }

  /** A tapered sheet of light along +x, hanging below the spine (−y), brightest at its edge. */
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
      // The edge curves back slightly toward the tip.
      rows.forEach((v, j) => {
        pos.push(u * L * (1 - v * 0.06), -0.12 - v * w, 0);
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
    this.buildTorso(B);
    this.buildHead(B);
    this.buildBackpack(B);
    for (const s of [-1, 1]) {
      this.buildShoulder(B, s);
      this.buildArm(B, s);
      this.buildLeg(B, s);
      this.buildWing(B, s);
    }
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = mesh.material !== this.m.flame && mesh.material !== this.m.field;
    });
  }

  private buildTorso(B: THREE.Group) {
    // Inner frame: a broad chest block, a narrow waist and the pelvis.
    B.add(this.at(this.shell(1.55, 1.5, 1.15, 'frame', { n: 0.45, bottom: 0.7 }), 0, 1.5, 0.08));
    B.add(this.at(this.shell(0.98, 0.9, 0.78, 'frame', { n: 0.6 }), 0, 0.3, 0.06));
    B.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.14, 24), this.m.frame), 0, -0.05, 0.06));
    // Navy side plates give the torso mass in profile.
    for (const s of [-1, 1]) B.add(this.at(this.shell(0.2, 0.9, 0.7, 'secondary', { n: 0.55, bottom: 0.7 }), s * 0.78, 1.4, 0.05));
    B.add(this.at(this.shell(1.25, 0.62, 0.95, 'frame', { n: 0.5, bottom: 0.75 }), 0, -0.62, 0.06));

    // Navy chest core with a gold collar edge and a cyan vent line.
    B.add(this.at(this.trimmed(1.2, 1.15, 0.5, 'secondary', { n: 0.5, bottom: 0.45, bend: 0.12 }, 0.06), 0, 1.5, -0.42));
    B.add(this.at(this.shell(0.5, 0.07, 0.08, 'glow', { n: 0.4, seg: 12 }), 0, 1.72, -0.69));
    B.add(this.at(this.shell(0.36, 0.07, 0.08, 'glow', { n: 0.4, seg: 12 }), 0, 1.52, -0.68));
    for (const s of [-1, 1]) {
      // White pectoral shells sweeping round to the sides, edged in gold.
      const pec = this.trimmed(0.78, 0.95, 0.36, 'primary', { n: 0.5, top: 1.08, bottom: 0.62, bend: 0.1, shear: s * 0.12 }, 0.045);
      B.add(this.at(pec, s * 0.6, 1.62, -0.36, 0.05, -s * 0.48, 0));
      // Ribbed abdomen sides.
      for (let i = 0; i < 3; i++) B.add(this.at(this.shell(0.34, 0.16, 0.66, 'secondary', { n: 0.5, seg: 16 }), s * 0.42, 0.62 - i * 0.22, -0.05));
    }
    // Gorget: two white plates rising from the collar, gold along the top, hiding the neck.
    for (const s of [-1, 1]) {
      const gHolder = new THREE.Group();
      gHolder.scale.x = s;
      gHolder.add(this.at(this.rimmed([[0, 0], [0.32, 0], [0.26, 0.4], [0.02, 0.42]], 0.12, 'primary', {}, 0.03), 0, 0, 0, -0.2, 0.15, 0));
      B.add(this.at(gHolder, 0, 2.3, -0.34));
    }
    // Collar ring.
    B.add(this.at(this.shell(1.2, 0.28, 0.95, 'primary', { n: 0.6, top: 0.85 }), 0, 2.3, 0.02));
    B.add(this.at(this.shell(1.24, 0.06, 0.99, 'trim', { n: 0.6, seg: 20 }), 0, 2.16, 0.02));
    // Abdomen plates.
    for (let i = 0; i < 2; i++) B.add(this.at(this.shell(0.78 - i * 0.08, 0.34, 0.3, 'primary', { n: 0.55, bottom: 0.85, seg: 20 }), 0, 0.55 - i * 0.38, -0.36));
    this.strip(B, [0, 0.7, -0.5], [0, -0.1, -0.5], 0.04);
    // Angled white pec plates edged in gold over the chest, and a gold V from the collar to the core.
    for (const s of [-1, 1]) {
      const pecHolder = new THREE.Group();
      pecHolder.scale.x = s;
      const pecPlate = this.rimmed(
        [
          [0, 0.42],
          [0.66, 0.36],
          [0.8, -0.04],
          [0.5, -0.4],
          [0.06, -0.28],
        ],
        0.12,
        'primary',
        { curve: 0.15 },
        0.04,
      );
      pecHolder.add(this.at(pecPlate, 0, 0, 0, 0.12, -0.35, 0));
      B.add(this.at(pecHolder, s * 0.22, 1.66, -0.66));
    }
    const vTrim = this.plate(
      [
        [-0.5, 0.36],
        [-0.38, 0.36],
        [0, -0.2],
        [0.38, 0.36],
        [0.5, 0.36],
        [0, -0.36],
      ],
      0.05,
      'trim',
      0.015,
    );
    B.add(this.at(vTrim, 0, 1.78, -0.72, 0.1, 0, 0));
    // Navy prow under the chest, edged in gold below, so the profile has depth.
    B.add(this.at(this.shell(0.5, 0.6, 0.32, 'secondary', { n: 0.5, bottom: 0.5, bend: 0.1 }), 0, 0.95, -0.6));
    B.add(this.at(this.shell(0.4, 0.04, 0.2, 'trim', { n: 0.5, seg: 12 }), 0, 0.68, -0.66));
    // Chest gem: a gold-ringed cyan core under the vents, the focal point from the front.
    B.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.045, 10, 28), this.m.trim), 0, 1.3, -0.7));
    B.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.14, 20), this.m.glow), 0, 1.3, -0.705, 0, Math.PI, 0));

    // Hip armour: white front skirts edged in gold, swept side skirts, navy codpiece.
    for (const s of [-1, 1]) {
      const skirtHolder = new THREE.Group();
      skirtHolder.scale.x = s;
      const skirt = this.rimmed(
        [
          [-0.25, 0.3],
          [0.25, 0.3],
          [0.2, -0.3],
          [0, -0.55],
          [-0.2, -0.3],
        ],
        0.1,
        'primary',
        { curve: 0.1 },
        0.035,
      );
      skirtHolder.add(this.at(skirt, 0, 0, 0, 0.2, -0.25, 0.06));
      B.add(this.at(skirtHolder, s * 0.36, -0.78, -0.52));
      const side = this.trimmed(0.95, 1.1, 0.2, 'primary', { n: 0.5, bottom: 0.55, shear: 0.18 }, 0.04);
      this.strip(B, [s * 0.93, -0.55, -0.2], [s * 0.93, -0.6, 0.3], 0.04);
      B.add(this.at(side, s * 0.78, -0.72, 0.08, 0, (s * Math.PI) / 2, -s * 0.1));
    }
    B.add(this.at(this.shell(0.36, 0.5, 0.3, 'frame', { n: 0.55, bottom: 0.35 }), 0, -0.8, -0.38));
    const cod = this.rimmed(
      [
        [-0.22, 0.25],
        [0.22, 0.25],
        [0, -0.38],
      ],
      0.14,
      'secondary',
      {},
      0.03,
    );
    B.add(this.at(cod, 0, -0.78, -0.55, 0.12, 0, 0));

    // Back plate the thruster pack sits on.
    B.add(this.at(this.trimmed(1.6, 1.55, 0.36, 'primary', { n: 0.5, bottom: 0.62, bend: -0.12, flatBack: 0.4 }, 0.05), 0, 1.55, 0.66));
  }

  /** A streamlined falcon helmet with a cyan visor slit and long fins sweeping back. */
  private buildHead(B: THREE.Group) {
    const head = this.head;
    head.position.set(0, 2.36, -0.22);
    head.scale.setScalar(1.7);
    B.add(head);
    head.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.24, 0.2, 14), this.m.secondary), 0, 0.05, 0));
    // Helmet shell, long front to back, narrowing to a beak over the visor.
    head.add(this.at(this.shell(0.6, 0.58, 0.86, 'primary', { n: 0.72, top: 0.82, topD: 1.0, bend: 0.25 }), 0, 0.58, 0.02));
    // White face plate set back under the brow, with a navy chin.
    head.add(this.at(this.shell(0.46, 0.32, 0.36, 'primary', { n: 0.6, bottom: 0.55 }), 0, 0.4, -0.3));
    const beak = this.rimmed(
      [
        [-0.17, 0.1],
        [0.17, 0.1],
        [0.12, -0.12],
        [0, -0.26],
        [-0.12, -0.12],
      ],
      0.08,
      'secondary',
      { pillow: 0.3 },
      0.025,
    );
    head.add(this.at(beak, 0, 0.4, -0.45, 0.1, 0, 0));
    head.add(this.at(this.shell(0.05, 0.3, 0.06, 'primary', { n: 0.6, seg: 10 }), 0, 0.36, -0.5, 0.1, 0, 0));
    head.add(this.at(this.plate([[-0.05, 0], [0.05, 0], [0, -0.09]], 0.04, 'trim', 0.01), 0, 0.14, -0.47, 0.1, 0, 0));
    // A dark band behind the visor so the slit reads from a distance.
    head.add(this.at(this.shell(0.58, 0.15, 0.12, 'frame', { n: 0.5, seg: 16 }), 0, 0.53, -0.44));
    // The visor: one bright horizontal slit, slightly wrapped.
    head.add(this.at(this.shell(0.56, 0.09, 0.14, 'glow', { n: 0.5, seg: 16, bend: 0 }), 0, 0.53, -0.5));
    // Beaked brow plate in gold over the visor.
    const brow = this.plate(
      [
        [-0.3, 0.05],
        [0.3, 0.05],
        [0.16, -0.06],
        [0, -0.16],
        [-0.16, -0.06],
      ],
      0.05,
      'trim',
      0.02,
    );
    head.add(this.at(brow, 0, 0.67, -0.47, -0.25, 0, 0));
    // Gold V-crest rising from the brow.
    for (const s of [-1, 1]) {
      const blade = this.plate(
        [
          [-0.04, 0],
          [0.04, 0],
          [0.02, 0.45],
          [-0.015, 0.42],
        ],
        0.03,
        'trim',
        0.012,
      );
      head.add(this.at(blade, s * 0.06, 0.7, -0.44, 0.5, 0, -s * 0.3));
    }
    head.add(this.at(this.shell(0.05, 0.07, 0.22, 'trim', { n: 0.6, seg: 10 }), 0, 0.72, -0.44));
    // A low central crest running back over the helmet.
    head.add(this.at(this.shell(0.07, 0.16, 0.8, 'trim', { n: 0.6, seg: 14, topD: 0.6 }), 0, 0.86, 0.06));
    for (const s of [-1, 1]) {
      // Ear sensor discs.
      head.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.08, 18), this.m.trim), s * 0.31, 0.5, 0.05, 0, 0, Math.PI / 2));
      head.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.07, 14), this.m.glow), s * 0.356, 0.5, 0.05, 0, (s * Math.PI) / 2, 0));
      // Navy cheek guards.
      head.add(this.at(this.shell(0.1, 0.32, 0.4, 'secondary', { n: 0.55, bottom: 0.5, seg: 16 }), s * 0.27, 0.36, -0.14, 0, -s * 0.3, 0));
      // Long blade fins sweeping straight back from the temples, white edged in gold.
      const fin = this.rimmed(
        [
          [0, -0.05],
          [0.2, 0.06],
          [1.15, 0.16],
          [1.35, 0.1],
          [0.25, -0.1],
        ],
        0.05,
        'primary',
        {},
        0.035,
      );
      // Outline x runs back along +z and splays outward; a holder keeps the mirror out of the rotation.
      const finHolder = new THREE.Group();
      finHolder.add(this.at(fin, 0, 0, 0, 0, 0, 0.3));
      head.add(this.at(finHolder, s * 0.26, 0.66, -0.12, 0, -Math.PI / 2 + s * 0.22, 0));
    }
  }

  /** Layered, swept-back pauldrons like folded wings, with a gold-ringed joint disc. */
  private buildShoulder(B: THREE.Group, s: number) {
    const sh = new THREE.Group();
    sh.position.set(s * 1.22, 2.02, 0.02);
    B.add(sh);
    sh.add(new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 12), this.m.frame));
    const side = new THREE.Group();
    side.scale.x = s;
    sh.add(side);
    // Domed pauldron over three thin curved plates stepping down and out: white, navy, white.
    side.add(this.at(this.shell(1.1, 0.75, 0.95, 'primary', { n: 0.85, top: 0.7, bottom: 0.6, bend: 0.2, shear: 0.25, topD: 1.25 }), 0.45, 0.15, 0));
    side.add(this.at(this.trimmed(0.5, 0.06, 0.5, 'secondary', { n: 0.5, seg: 14 }, 0.03), 0.45, 0.48, 0.26, 0, 0, -0.2));
    // Swept fin rising back off the dome, and a small sensor disc on its front slope.
    const domeFin = this.rimmed(
      [
        [0, 0],
        [0.5, 0.1],
        [0.75, 0.35],
        [0.3, 0.12],
      ],
      0.08,
      'primary',
      {},
      0.03,
    );
    const finTilt = new THREE.Group();
    finTilt.add(this.at(domeFin, 0, 0, 0, 0, -Math.PI / 2, 0));
    side.add(this.at(finTilt, 0.6, 0.42, 0.2, 0, 0, -0.6));
    const sensor = new THREE.Group();
    sensor.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.025, 8, 24), this.m.trim), 0, 0, 0));
    sensor.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.08, 16), this.m.glow), 0, 0, 0.005));
    side.add(this.at(sensor, 0.5, 0.42, -0.32, -2.14, 0, 0));
    side.add(this.at(this.shell(0.08, 0.35, 0.9, 'secondary', { n: 0.6, seg: 14 }), 0.5, 0.62, 0, 0, 0, -0.25));
    // Two stepped plates on top of the dome, each with a satin-gold front edge.
    [
      [0.6, 0.7, 0.55, 0.06],
      [0.45, 0.55, 0.61, 0.18],
    ].forEach(([w, d, y, z], i) => {
      side.add(this.at(this.shell(w, 0.05, d, 'primary', { n: 0.5, seg: 14 }), 0.42, y, z, 0, 0, -0.2));
      // One gold line per shoulder: only the upper plate's edge is gold.
      side.add(this.at(this.shell(w, 0.035, 0.05, i === 1 ? 'trimSoft' : 'secondary', { n: 0.5, seg: 10 }), 0.42, y, z - d / 2, 0, 0, -0.2));
    });
    // Arrow-shaped shield over the dome top: in flight this face looks forward.
    const shieldTilt = new THREE.Group();
    this.shields.push(shieldTilt);
    // White arrow outlined in navy, so it reads against the white dome.
    const shieldPlate = this.rimmed(
      [
        [-0.32, -0.35],
        [0.32, -0.35],
        [0.36, 0.15],
        [0, 0.45],
        [-0.36, 0.15],
      ],
      0.1,
      'primary',
      // Edges droop to hug the dome, so no rim stands proud of it when standing.
      { pillow: 0.2, curve: -0.7 },
      0.07,
      'secondary',
    );
    shieldTilt.add(this.at(shieldPlate, 0, 0, 0, -Math.PI / 2, 0, 0));
    side.add(this.at(shieldTilt, 0.44, 0.75, 0.04, 0, 0, -0.2));
    (['primary', 'secondary', 'primary'] as MatKey[]).forEach((mat, i) => {
      const outline: P2[] = [
        [-0.1, 0.2],
        [0.55, 0.22],
        [1.1, 0.02],
        [0.75, -0.2],
        [-0.05, -0.16],
      ];
      // Only the top plate is rimmed: three gold rims stacked read as stripes from the side.
      const plate = i === 0 ? this.rimmed(outline, 0.8, mat, { pillow: 0.12 }, 0.035) : this.plate(outline, 0.8 - i * 0.06, mat, 0.03, { pillow: 0.12 });
      side.add(this.at(plate, 0.3 + i * 0.06, -0.12 - i * 0.18, 0.02, 0, 0, -0.48 - i * 0.06));
    });
    // Three swept layers rising up and back, alternating white and navy.
    for (let i = 0; i < 3; i++) {
      const layer = this.rimmed(
        [
          [0, 0],
          [0.9 - i * 0.12, 0.18],
          [1.45 - i * 0.2, 0.62 - i * 0.06],
          [1.2 - i * 0.18, 0.66 - i * 0.06],
          [0.1, 0.3],
        ],
        0.16,
        i === 1 ? 'secondary' : 'primary',
        { pillow: 0.25, curve: 0.08 },
        0.04,
      );
      layer.scale.setScalar(0.55);
      // Laid back toward the wings, so they don't stand up beside the head from the front.
      side.add(this.at(layer, 0.3 + i * 0.05, -0.05 + i * 0.06, 0.2 + i * 0.16, 1.0 + i * 0.12, -0.18, 0.12));
    }
    this.strip(side, [0.45, -0.3, -0.47], [0.95, -0.42, -0.47], 0.04);
    // Joint disc ringed in gold on the back face, where the chase camera sees it.
    side.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.1, 28), this.m.secondary), 0.75, 0.05, 0.55, Math.PI / 2, 0, 0));
    side.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.04, 10, 32), this.m.trim), 0.75, 0.05, 0.6));
    side.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.09, 16), this.m.glow), 0.75, 0.05, 0.61));
    // The same disc on the front face, turned out so it shows from the front three-quarter.
    const disc = new THREE.Group();
    disc.add(new THREE.Mesh(new THREE.CircleGeometry(0.27, 28), this.m.secondary));
    disc.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.045, 10, 32), this.m.trim), 0, 0, 0.01));
    disc.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.1, 16), this.m.glow), 0, 0, 0.02));
    side.add(this.at(disc, 0.82, -0.1, -0.46, 0, Math.PI - 0.6, 0));
  }

  private buildArm(B: THREE.Group, s: number) {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 1.32, 1.82, 0.05);
    B.add(shoulder);
    shoulder.add(this.at(this.shell(0.36, 1.1, 0.38, 'frame', { n: 0.6 }), 0, -0.6, 0));
    shoulder.add(this.at(this.shell(0.5, 0.78, 0.52, 'primary', { n: 0.55, bottom: 0.82 }), s * 0.02, -0.66, 0));
    shoulder.add(this.at(this.shell(0.54, 0.06, 0.56, 'trim', { n: 0.55, seg: 18 }), s * 0.02, -0.26, 0));
    shoulder.add(this.at(this.shell(0.18, 0.7, 0.45, 'secondary', { n: 0.55, bottom: 0.7 }), s * 0.27, -0.66, 0));
    // Pointed white guard on the outside of the elbow.
    const guard = this.rimmed(
      [
        [0, 0.2],
        [0.18, 0],
        [0, -0.35],
        [-0.18, 0],
      ],
      0.08,
      'primary',
      {},
      0.03,
    );
    shoulder.add(this.at(guard, s * 0.3, -1.25, 0.05, 0, Math.PI / 2, 0));
    const elbow = new THREE.Group();
    elbow.position.set(0, -1.25, 0);
    shoulder.add(elbow);
    elbow.add(new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 10), this.m.frame));
    elbow.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.5, 16), this.m.secondary), 0, 0, 0, 0, 0, Math.PI / 2));
    // Forearm: a tapered white gauntlet with a navy outer plate and a gold cuff.
    elbow.add(this.at(this.shell(0.6, 1.35, 0.62, 'primary', { n: 0.55, top: 0.85, bottom: 1.1, bend: 0.06 }), 0, -0.78, -0.02));
    // Navy inner panel with two cyan inserts.
    elbow.add(this.at(this.shell(0.08, 0.9, 0.42, 'secondary', { n: 0.55, bottom: 0.8 }), -s * 0.31, -0.82, -0.02));
    for (const y of [-0.6, -0.95]) elbow.add(this.at(this.shell(0.03, 0.1, 0.04, 'glow', { n: 0.5, seg: 8 }), -s * 0.355, y, -0.12));
    elbow.add(this.at(this.shell(0.2, 1.05, 0.5, 'secondary', { n: 0.55, bottom: 0.7 }), s * 0.26, -0.75, 0.02));
    // Double gold cuff at the wrist.
    for (const y of [-1.36, -1.46]) elbow.add(this.at(this.shell(0.66, 0.045, 0.68, 'trim', { n: 0.55, seg: 18 }), 0, y, -0.02));
    this.strip(elbow, [s * 0.36, -0.4, -0.1], [s * 0.33, -1.2, -0.1], 0.035);
    // Angled navy blade plate on the outside of the forearm, with a point past the elbow.
    const blade = this.rimmed(
      [
        [-0.45, 0.35],
        [0.25, 0.1],
        [0.34, -0.95],
        [0.08, -1.42],
        [-0.3, -1.15],
        [-0.42, -0.1],
      ],
      0.08,
      'secondary',
      {},
      0.035,
    );
    elbow.add(this.at(blade, s * 0.36, -0.12, 0.02, 0, Math.PI / 2, 0));
    this.strip(elbow, [s * 0.43, -0.3, -0.22], [s * 0.43, -0.75, -0.26], 0.04);
    // Hand.
    const hand = new THREE.Group();
    hand.position.set(0, -1.62, -0.02);
    hand.scale.setScalar(1.25);
    elbow.add(hand);
    hand.add(this.shell(0.3, 0.34, 0.3, 'secondary', { n: 0.5, seg: 14 }));
    hand.add(this.at(this.shell(0.32, 0.07, 0.1, 'trim', { n: 0.5, seg: 12 }), 0, -0.14, -0.12));
    for (let f = 0; f < 4; f++) hand.add(this.at(this.shell(0.07, 0.3, 0.08, 'secondary', { n: 0.6, seg: 10 }), -0.11 + f * 0.075, -0.3, -0.06, 0.35));
    hand.add(this.at(this.shell(0.08, 0.24, 0.09, 'secondary', { n: 0.6, seg: 10 }), s * 0.18, -0.12, -0.12, 0.3, 0, -s * 0.5));
    this.arms.push({ shoulder, elbow, side: s });
  }

  private buildLeg(B: THREE.Group, s: number) {
    const hip = new THREE.Group();
    hip.position.set(s * 0.5, -0.95, 0.05);
    B.add(hip);
    hip.add(new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 10), this.m.frame));
    hip.add(this.at(this.shell(0.5, 2.0, 0.56, 'frame', { n: 0.6 }), 0, -1.05, 0));
    // Thigh: a long white shell, broad at the hip, with a navy inner panel.
    hip.add(this.at(this.trimmed(0.78, 1.95, 0.8, 'primary', { n: 0.55, top: 1.0, bottom: 0.78, bend: 0.03 }, 0.04), 0, -1.0, -0.06));
    hip.add(this.at(this.shell(0.16, 1.4, 0.6, 'secondary', { n: 0.55, bottom: 0.7 }), -s * 0.36, -1.05, 0.02));
    // Navy front plate down the thigh, pointed at the knee.
    const thighPlate = this.rimmed(
      [
        [-0.28, 0.65],
        [0.28, 0.65],
        [0.25, -0.4],
        [0, -0.78],
        [-0.25, -0.4],
      ],
      0.08,
      'secondary',
      { curve: 0.1 },
      0.03,
    );
    hip.add(this.at(thighPlate, 0, -0.95, -0.47, 0.04, 0, 0));
    this.strip(hip, [s * 0.44, -0.5, -0.12], [s * 0.44, -1.15, -0.12], 0.04);

    const knee = new THREE.Group();
    knee.position.set(0, -2.25, 0);
    hip.add(knee);
    knee.add(new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 10), this.m.frame));
    knee.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.6, 16), this.m.secondary), 0, 0, 0.02, 0, 0, Math.PI / 2));
    // Pointed knee guard.
    knee.add(this.at(this.trimmed(0.62, 0.8, 0.32, 'primary', { n: 0.5, top: 1.0, bottom: 0.4, bend: 0.2 }, 0.04), 0, -0.02, -0.36));
    knee.add(this.at(this.shell(0.18, 0.07, 0.06, 'glow', { n: 0.5, seg: 10 }), 0, -0.12, -0.55));
    knee.add(this.at(this.shell(0.48, 2.0, 0.48, 'frame', { n: 0.6 }), 0, -1.15, 0.02));
    // Shin: long and flared toward the ankle like a greave.
    knee.add(this.at(this.trimmed(0.68, 2.05, 0.56, 'primary', { n: 0.45, top: 1.0, bottom: 0.55, bend: -0.04 }, 0.04), 0, -1.2, -0.14));
    // Navy shin plate with a cyan slit, pointed at the bottom.
    const shinPlate = this.rimmed(
      [
        [-0.24, 0.45],
        [0.24, 0.45],
        [0.2, -0.55],
        [0, -0.8],
        [-0.2, -0.55],
      ],
      0.08,
      'secondary',
      { curve: 0.1 },
      0.03,
    );
    knee.add(this.at(shinPlate, 0, -0.85, -0.44, -0.02, 0, 0));
    for (const x of [-0.13, 0.13]) this.strip(knee, [x, -0.45, -0.53], [x, -0.62, -0.53], 0.035);
    knee.add(this.at(this.shell(0.05, 0.4, 0.05, 'glow', { n: 0.5, seg: 10 }), 0, -0.8, -0.5));
    // Navy calf with the thruster.
    knee.add(this.at(this.shell(0.56, 1.6, 0.46, 'secondary', { n: 0.5, top: 1.0, bottom: 0.6, bend: -0.08 }), 0, -1.0, 0.26));
    knee.add(this.at(this.shell(0.2, 0.06, 0.05, 'glow', { n: 0.5, seg: 10 }), 0, -0.9, 0.5));
    this.thruster(knee, 0, -1.9, 0.34, 0.45, 0.45);

    // Ankle and a pointed foot with a heel spur.
    knee.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.05, 8, 20), this.m.trim), 0, -2.3, 0, Math.PI / 2, 0, 0));
    const foot = new THREE.Group();
    foot.position.set(0, -2.42, 0);
    foot.scale.setScalar(1.2);
    knee.add(foot);
    foot.add(new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.m.frame));
    // Outlines below are side profiles: x is forward, y is up; turned so +x points to -z.
    foot.add(this.at(this.shell(0.25, 0.06, 0.14, 'trimSoft', { n: 0.5, seg: 10 }), 0, -0.36, -0.86, 0.5, 0, 0));
    const toe = this.rimmed(
      [
        [-0.3, 0.1],
        [0.15, 0.14],
        [0.95, -0.3],
        [0.8, -0.44],
        [-0.2, -0.4],
        [-0.32, -0.2],
      ],
      0.38,
      'primary',
      { pillow: 0.3 },
      0.035,
    );
    foot.add(this.at(toe, 0, -0.1, 0, 0, Math.PI / 2, 0));
    const tip = this.plate(
      [
        [0.55, -0.16],
        [1.0, -0.32],
        [0.82, -0.47],
        [0.5, -0.44],
      ],
      0.3,
      'secondary',
      0.03,
      { pillow: 0.25 },
    );
    foot.add(this.at(tip, 0, -0.1, 0, 0, Math.PI / 2, 0));
    const spur = this.rimmed(
      [
        [-0.2, 0.05],
        [-0.62, -0.12],
        [-0.78, -0.62],
        [-0.42, -0.42],
      ],
      0.12,
      'secondary',
      {},
      0.04,
    );
    foot.add(this.at(spur, 0, 0, 0, 0, Math.PI / 2, 0));
    this.legs.push({ hip, knee, foot, side: s });
  }

  /** Rounded thruster pack: a gold-ringed cyan core and three nozzles. */
  private buildBackpack(B: THREE.Group) {
    B.add(this.at(this.shell(1.25, 1.55, 0.7, 'secondary', { n: 0.5, bottom: 0.8 }), 0, 1.4, 1.05));
    for (const s of [-1, 1]) {
      // White side pods with gold intake slits.
      B.add(this.at(this.trimmed(0.42, 1.35, 0.78, 'primary', { n: 0.55, top: 0.85, bottom: 1.0, bend: 0.06 }, 0.035), s * 0.78, 1.32, 1.1));
      for (let i = 0; i < 3; i++) B.add(this.at(this.shell(0.04, 0.06, 0.4, 'trim', { n: 0.5, seg: 8 }), s * 1.0, 1.0 + i * 0.2, 1.1));
      this.thruster(B, s * 0.52, 0.55, 1.4, 0.62, 0.55);
    }
    this.thruster(B, 0, 0.45, 1.4, 0.82, 0.7);
    // The core: a navy dome, a gold ring and a bright cyan ring and centre.
    B.add(this.at(this.shell(0.78, 0.78, 0.3, 'secondary', { n: 0.7 }), 0, 1.6, 1.42));
    B.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.06, 12, 40), this.m.trim), 0, 1.6, 1.56));
    B.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.035, 10, 36), this.m.glow), 0, 1.6, 1.58));
    B.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.12, 24), this.m.glow), 0, 1.6, 1.585));
  }

  /** A wing: a white arm on a gold hub and three broad navy blades, gold-edged, that fan open. */
  private buildWing(B: THREE.Group, s: number) {
    const mount = new THREE.Group();
    mount.position.set(s * 0.6, 2.0, 1.32);
    mount.scale.x = s;
    B.add(mount);
    const pivot = new THREE.Group();
    mount.add(pivot);
    pivot.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.3, 22), this.m.trim), 0, 0, 0, Math.PI / 2, 0, 0));
    pivot.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.34, 16), this.m.secondary), 0, 0, 0, Math.PI / 2, 0, 0));
    // Wing arm: a long tapered white shell with a gold edge and a cyan line.
    // No gold copy behind the arm: in the sun it flared into a blob at the tip.
    const arm = this.shell(2.9, 0.42, 0.3, 'matte', { n: 0.5, top: 1, bottom: 1 });
    // The shell's 2.9 m width already runs along +x (the old quarter turn stood it upright as a post).
    const armHolder = new THREE.Group();
    armHolder.add(arm);
    // Flattened into an airfoil so it reads as a wing bone, not a tube.
    armHolder.scale.z = 0.55;
    pivot.add(this.at(armHolder, 1.5, 0.08, 0.04));
    const tipBlade = this.rimmed(
      [
        [0, 0.12],
        [0.7, 0.1],
        [1.1, 0],
        [0.7, -0.08],
        [0, -0.1],
      ],
      0.1,
      'matte',
      { pillow: 0.15 },
      0.035,
      'trimSoft',
    );
    pivot.add(this.at(tipBlade, 2.75, 0.16, 0.04, 0, 0, 0.2));
    this.strip(pivot, [0.35, 0.3, -0.2], [1.0, 0.33, -0.2], 0.04);
    this.strip(pivot, [0.4, 0.24, 0.2], [3.2, 0.34, 0.2], 0.04);

    const feathers: Feather[] = [];
    const count = 6;
    for (let i = 0; i < count; i++) {
      const fp = new THREE.Group();
      fp.position.set(0.45 + i * 0.5, -0.05, -0.05 - i * 0.03);
      pivot.add(fp);
      const L = 5.0 + i * 0.55;
      // Navy spine with a gold leading edge.
      const spine = this.rimmed(
        [
          [0, -0.5],
          [L * 0.45, -0.3],
          [L * 0.88, -0.08],
          [L, 0.02],
          [L * 0.85, 0.12],
          [L * 0.4, 0.3],
          [0, 0.45],
        ],
        0.12,
        'wingNavy',
        { pillow: 0.25 },
        0.05,
        'trimSoft',
      );
      fp.add(spine);
      // White covert plate over the root, so the wing reads in layers.
      // Thin sharp covert feather over the root, shingled over its neighbour.
      const covert = this.plate(
        [
          [0, 0.1],
          [0.8, 0.08],
          [1.05, 0],
          [0.75, -0.06],
          [0, -0.08],
        ].map(([x, y]): P2 => [x * 1.4, y * 2.6]),
        0.05,
        'matte',
        0.01,
      );
      fp.add(this.at(covert, -0.1, 0.05, 0.09));
      // Translucent energy blade trailing below the spine: dim at the spine, bright along its edge.
      fp.add(this.energyBlade(L, 1.5, 0.3));
      if (i === count - 1) {
        const tip = new THREE.Object3D();
        tip.position.set(L, 0, 0);
        fp.add(tip);
        this.trailAnchors.push(tip);
      }
      const t = i / (count - 1);
      // Angle below the arm: folded blades hang down the back, open ones fan out.
      feathers.push({ pivot: fp, folded: 1.85 + t * 0.6, open: 2.0 - t * 1.15 });
    }
    this.wings.push({ pivot, side: s, feathers });
  }

  /* --------------------------- paint & anim -------------------------- */

  setPaint(p: Paint) {
    (this.m.primary as THREE.MeshPhysicalMaterial).color.set(p.primary);
    (this.m.matte as THREE.MeshStandardMaterial).color.set(p.primary);
    (this.m.wingNavy as THREE.MeshPhysicalMaterial).color.set(p.secondary);
    (this.m.secondary as THREE.MeshPhysicalMaterial).color.set(p.secondary);
    (this.m.trim as THREE.MeshStandardMaterial).color.set(p.trim);
    (this.m.trimSoft as THREE.MeshStandardMaterial).color.set(p.trim).multiplyScalar(0.92);
    const g = this.m.glow as THREE.MeshStandardMaterial;
    g.color.set(p.glow);
    g.emissive.set(p.glow);
    (this.m.flame as THREE.MeshBasicMaterial).color.set(p.glow).lerp(new THREE.Color('#ffffff'), 0.3);
    (this.m.field as THREE.MeshBasicMaterial).color.set(p.glow);
    this.light.color.set(p.glow);
  }

  update(dt: number, s: MechState) {
    this.t += dt;
    const k = (r: number) => Math.min(1, dt * r);
    const thrust = s.landed ? 0.05 : 0.25 + s.throttle * 0.75 + (s.boost ? 0.9 : 0);
    (this.m.flame as THREE.MeshBasicMaterial).opacity = 0.2 + thrust * 0.3;
    (this.m.field as THREE.MeshBasicMaterial).opacity = s.landed ? 0.14 : 0.6 + thrust * 0.25;
    for (const f of this.flames) {
      const flicker = 0.85 + Math.sin(this.t * 60 + f.mesh.id) * 0.08 + Math.random() * 0.1;
      const len = Math.max(0.02, thrust * flicker);
      f.mesh.scale.set(f.size, f.size * len, f.size);
      f.mesh.position.set(f.exit.x, f.exit.y - 2 * f.size * len, f.exit.z);
    }
    this.light.intensity = 12 + thrust * 40;

    const sweep = THREE.MathUtils.clamp((s.speed - 60) / 160, 0, 1);
    const targetSpread = s.landed ? 0 : s.boost ? 1.12 : 1 - sweep * 0.18;
    this.spread += (targetSpread - this.spread) * k(3);
    const sp = this.spread;
    const open = Math.min(1, sp);
    for (const w of this.wings) {
      // Raise the arm when folded; flex with pitch and roll in flight.
      w.pivot.rotation.z = lerp(0.3, 0.5, open);
      const flex = -0.16 * open + s.pitchRate * 0.03 + w.side * s.rollRate * 0.05;
      w.pivot.rotation.y += (flex - w.pivot.rotation.y) * k(5);
      w.feathers.forEach((f, i) => {
        f.pivot.rotation.z = -(lerp(f.folded, f.open, sp) + Math.sin(this.t * 1.6 + i * 0.5) * 0.012 * open);
      });
    }

    const lean = s.landed ? 0 : -1.35 - sweep * 0.12 + s.pitchRate * 0.06;
    this.body.rotation.x += (lean - this.body.rotation.x) * k(3);
    // Counter-pitch the head in flight so the visor looks ahead instead of at the ground.
    this.head.rotation.x = THREE.MathUtils.clamp(-this.body.rotation.x / 1.35, 0, 1.2) * 1.1 - (s.landed ? 0.1 : 0);
    this.head.rotation.y += ((s.landed ? 0.15 : 0) - this.head.rotation.y) * k(3);
    for (const sh of this.shields) {
      sh.position.y += ((s.landed ? 0.64 : 0.75) - sh.position.y) * k(3);
      sh.rotation.x += ((s.landed ? -0.35 : 0) - sh.rotation.x) * k(3);
    }
    const bob = s.landed ? 0 : Math.sin(this.t * 1.7) * 0.08;
    this.body.position.y += ((s.landed ? 6.35 : 0) + bob - this.body.position.y) * k(3);
    for (const leg of this.legs) {
      // Standing: feet apart, knees a little bent, weight on the left leg.
      const stand = leg.side < 0 ? 0.08 : 0.16;
      leg.hip.rotation.x += ((s.landed ? stand : -0.3 - sweep * 0.08) - leg.hip.rotation.x) * k(3);
      leg.hip.rotation.z += ((s.landed ? leg.side * (leg.side < 0 ? 0.12 : 0.16) : leg.side * 0.07) - leg.hip.rotation.z) * k(3);
      leg.knee.rotation.x += ((s.landed ? -stand * 1.6 : -0.45 - sweep * 0.1) - leg.knee.rotation.x) * k(3);
      leg.foot.rotation.y += ((s.landed ? -leg.side * 0.15 : 0) - leg.foot.rotation.y) * k(3);
    }
    for (const arm of this.arms) {
      // In flight the arms lie back along the body; standing they hang with soft elbows.
      arm.shoulder.rotation.x += ((s.landed ? 0.05 : -0.2 - sweep * 0.06) - arm.shoulder.rotation.x) * k(3);
      arm.shoulder.rotation.z += ((s.landed ? arm.side * 0.24 : arm.side * 0.14) - arm.shoulder.rotation.z) * k(3);
      arm.elbow.rotation.x += ((s.landed ? (arm.side < 0 ? 0.62 : 0.32) : 0.12) - arm.elbow.rotation.x) * k(3);
    }
  }
}
