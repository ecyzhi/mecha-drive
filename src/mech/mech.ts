import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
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
  { id: 'seraph', name: 'Seraph', primary: '#d6dbe5', secondary: '#3a3fb0', trim: '#e6ac5a', glow: '#5fe8ff', trail: '#8fe4ff' },
  { id: 'ronin', name: 'Verdant Ronin', primary: '#d5d8d4', secondary: '#3f6b84', trim: '#e2782c', glow: '#62ff8f', trail: '#7dffa8' },
  { id: 'ivory', name: 'Ivory Lancer', primary: '#ded8cd', secondary: '#9e2229', trim: '#d6a54e', glow: '#4fd8ff', trail: '#ff5a48' },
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

type MatKey = 'primary' | 'secondary' | 'trim' | 'frame' | 'glow' | 'flame' | 'energy' | 'tail';
type P2 = [number, number];
type V3 = [number, number, number];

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
function addPanelDetail(mat: THREE.MeshStandardMaterial, size: number, seam = 0.6) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uPanel = { value: size };
    sh.uniforms.uSeam = { value: seam };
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
float panelHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  vec3 an = abs(normalize(vObjN));
  vec2 pc = an.x > an.y && an.x > an.z ? vObjPos.zy : (an.y > an.z ? vObjPos.xz : vObjPos.xy);
  vec2 g = pc / vec2(uPanel, uPanel * 0.62);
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
  private readonly nozzleMat = new THREE.MeshStandardMaterial({ color: '#3a3026', metalness: 0.9, roughness: 0.3, side: THREE.DoubleSide });
  private readonly flames: Flame[] = [];
  private readonly wings: { pivot: THREE.Group; side: number; feathers: Feather[] }[] = [];
  private readonly legs: { hip: THREE.Group; knee: THREE.Group; side: number }[] = [];
  private readonly arms: { shoulder: THREE.Group; elbow: THREE.Group; side: number }[] = [];
  private readonly light: THREE.PointLight;
  private spread = 1;
  private t = 0;

  constructor() {
    const primary = new THREE.MeshPhysicalMaterial({
      color: '#d6dbe5',
      roughness: 0.42,
      metalness: 0.15,
      clearcoat: 0.55,
      clearcoatRoughness: 0.22,
      iridescence: 0.25,
      iridescenceIOR: 1.3,
      envMapIntensity: 0.75,
    });
    const secondary = new THREE.MeshPhysicalMaterial({
      color: '#22315c',
      roughness: 0.42,
      metalness: 0.35,
      clearcoat: 0.5,
      clearcoatRoughness: 0.24,
      envMapIntensity: 0.75,
    });
    addPanelDetail(primary, 1.6, 0.4);
    addPanelDetail(secondary, 1.3, 0.35);
    this.m = {
      primary,
      secondary,
      trim: new THREE.MeshStandardMaterial({ color: '#cfa14e', metalness: 1, roughness: 0.24 }),
      frame: new THREE.MeshStandardMaterial({ color: '#262a33', metalness: 0.8, roughness: 0.4 }),
      glow: new THREE.MeshStandardMaterial({ color: '#5fe8ff', emissive: '#5fe8ff', emissiveIntensity: 1.8 }),
      flame: new THREE.MeshBasicMaterial({ color: '#9fe8ff', transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }),
      energy: new THREE.MeshBasicMaterial({
        color: '#8fe9ff',
        transparent: true,
        opacity: 0.36,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      tail: new THREE.MeshStandardMaterial({ color: '#c23a1b', roughness: 0.35, metalness: 0.3, emissive: '#5c1404', emissiveIntensity: 0.5 }),
    };
    this.build();
    this.light = new THREE.PointLight('#7fd8ff', 30, 40, 2);
    this.light.position.set(0, 1.5, 3);
    this.root.add(this.light);
  }

  /* ----------------------------- helpers ----------------------------- */

  private box(w: number, h: number, d: number, mat: MatKey, r = 0.12) {
    const geo = new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2));
    return new THREE.Mesh(geo, this.m[mat]);
  }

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

  /** Mirror a part for the left side (s = -1). */
  private mirror<T extends THREE.Object3D>(o: T, s: number): T {
    o.scale.x *= s;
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

  /* ------------------------------ model ------------------------------ */

  private build() {
    const B = this.body;
    B.rotation.x = -1.35;
    this.root.add(B);
    this.buildTorso(B);
    this.buildHead(B);
    this.buildBackpack(B);
    this.buildLance(B);
    this.buildTailBlades(B);
    for (const s of [-1, 1]) {
      this.buildShoulder(B, s);
      this.buildArm(B, s);
      this.buildLeg(B, s);
      this.buildWing(B, s);
    }
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = mesh.material !== this.m.flame && mesh.material !== this.m.energy;
    });
  }

  private buildTorso(B: THREE.Group) {
    // Inner frame: chest, a narrow waist and the pelvis.
    B.add(this.at(this.box(1.5, 1.6, 1.15, 'frame', 0.22), 0, 1.45, 0.05));
    B.add(this.at(this.box(0.9, 0.95, 0.78, 'frame', 0.16), 0, 0.15, 0.05));
    B.add(this.at(this.box(1.3, 0.7, 0.95, 'frame', 0.16), 0, -0.7, 0.05));

    // Chest: navy centre edged in gold, white pectoral plates either side.
    const chest = this.rimmed(
      [
        [-0.72, 0.85],
        [0.72, 0.85],
        [0.55, -0.25],
        [0, -0.82],
        [-0.55, -0.25],
      ],
      0.3,
      'secondary',
      { curve: 0.35, pillow: 0.12 },
      0.08,
    );
    B.add(this.at(chest, 0, 1.42, -0.62));
    for (const s of [-1, 1]) {
      const pec = this.rimmed(
        [
          [0, 0.75],
          [0.92, 0.95],
          [1.02, 0.15],
          [0.68, -0.35],
          [0.05, -0.15],
        ],
        0.32,
        'primary',
        { curve: 0.25, pillow: 0.14 },
        0.05,
      );
      B.add(this.at(this.mirror(pec, s), s * 0.3, 1.45, -0.52, 0, -s * 0.38, 0));
      this.strip(B, [s * 0.18, 1.98, -0.84], [s * 0.42, 1.25, -0.8], 0.05);
    }
    // Collar and the gold band under it.
    B.add(this.at(this.box(1.15, 0.3, 0.95, 'primary', 0.12), 0, 2.32, 0.0));
    B.add(this.at(this.box(1.2, 0.08, 1.0, 'trim', 0.03), 0, 2.16, 0.0));

    // Abdomen: two navy bands with a glowing centre line.
    for (let i = 0; i < 2; i++) {
      const band = this.plate(
        [
          [-0.42 + i * 0.04, 0.22],
          [0.42 - i * 0.04, 0.22],
          [0.36 - i * 0.04, -0.2],
          [-0.36 + i * 0.04, -0.2],
        ],
        0.2,
        'secondary',
        0.04,
        { pillow: 0.18, curve: 0.3 },
      );
      B.add(this.at(band, 0, 0.42 - i * 0.48, -0.46));
    }
    this.strip(B, [0, 0.62, -0.6], [0, -0.22, -0.6], 0.045);

    // Hip armour: white front skirts with gold edges, side skirts, navy crotch plate.
    for (const s of [-1, 1]) {
      const skirt = this.rimmed(
        [
          [0, 0.05],
          [0.55, 0.08],
          [0.5, -0.72],
          [0.12, -0.85],
        ],
        0.18,
        'primary',
        { pillow: 0.18 },
        0.05,
      );
      B.add(this.at(this.mirror(skirt, s), s * 0.1, -0.5, -0.58, 0.18, -s * 0.28, 0));
      const side = this.rimmed(
        [
          [-0.4, 0.1],
          [0.4, 0.1],
          [0.32, -0.8],
          [-0.3, -0.7],
        ],
        0.16,
        'primary',
        { pillow: 0.15 },
        0.05,
      );
      B.add(this.at(side, s * 0.78, -0.62, 0.05, 0, (s * Math.PI) / 2, -s * 0.12));
    }
    const crotch = this.plate(
      [
        [-0.28, 0],
        [0.28, 0],
        [0.2, -0.55],
        [0, -0.72],
        [-0.2, -0.55],
      ],
      0.22,
      'secondary',
      0.04,
      { pillow: 0.15 },
    );
    B.add(this.at(crotch, 0, -0.78, -0.5));

    // Back armour that the thruster pack sits on.
    const back = this.rimmed(
      [
        [-0.85, 0.8],
        [0.85, 0.8],
        [0.9, -0.2],
        [0.45, -0.95],
        [-0.45, -0.95],
        [-0.9, -0.2],
      ],
      0.25,
      'primary',
      { curve: -0.25, pillow: 0.14 },
      0.05,
    );
    B.add(this.at(back, 0, 1.5, 0.72));
  }

  private buildHead(B: THREE.Group) {
    const head = new THREE.Group();
    head.position.set(0, 2.45, -0.05);
    B.add(head);
    head.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.4, 12), this.m.frame), 0, 0.12, 0));
    head.add(this.at(this.box(0.62, 0.62, 0.72, 'primary', 0.24), 0, 0.55, 0));
    // Navy face with a V visor, gold brow and a small chin.
    head.add(this.at(this.box(0.46, 0.34, 0.12, 'secondary', 0.04), 0, 0.46, -0.33));
    for (const s of [-1, 1]) head.add(this.at(this.box(0.22, 0.06, 0.05, 'glow', 0.02), s * 0.1, 0.5, -0.4, 0, 0, s * 0.32));
    const brow = this.plate(
      [
        [-0.34, 0.07],
        [0.34, 0.07],
        [0.26, -0.05],
        [0, -0.15],
        [-0.26, -0.05],
      ],
      0.06,
      'trim',
      0.02,
    );
    head.add(this.at(brow, 0, 0.68, -0.38));
    head.add(this.at(this.box(0.22, 0.14, 0.14, 'secondary', 0.04), 0, 0.26, -0.32));
    head.add(this.at(new THREE.Mesh(new THREE.OctahedronGeometry(0.06, 0), this.m.glow), 0, 0.72, -0.42));
    for (const s of [-1, 1]) {
      // Ear discs.
      head.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.1, 16), this.m.trim), s * 0.33, 0.5, 0, 0, 0, Math.PI / 2));
      head.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.08, 12), this.m.glow), s * 0.385, 0.5, 0, 0, (s * Math.PI) / 2, 0));
      // Navy cheek guards.
      const cheek = this.plate(
        [
          [0, 0.1],
          [0.16, 0.12],
          [0.14, -0.28],
          [0, -0.2],
        ],
        0.36,
        'secondary',
        0.03,
      );
      head.add(this.at(this.mirror(cheek, s), s * 0.27, 0.38, -0.12));
      // Tall swept antenna fins, white with gold edges.
      const fin = this.rimmed(
        [
          [0, 0],
          [0.17, 0],
          [0.4, 1.05],
          [0.3, 1.1],
        ],
        0.06,
        'primary',
        {},
        0.04,
      );
      head.add(this.at(this.mirror(fin, s), s * 0.14, 0.78, -0.12, 0.3, 0, -s * 0.06));
    }
  }

  private buildShoulder(B: THREE.Group, s: number) {
    const sh = new THREE.Group();
    sh.position.set(s * 1.22, 2.02, 0.02);
    B.add(sh);
    sh.add(new THREE.Mesh(new THREE.SphereGeometry(0.42, 16, 12), this.m.frame));
    const side = new THREE.Group();
    side.scale.x = s;
    sh.add(side);
    // The big swept pauldron: white, edged in gold, pointing up and out.
    const main = this.rimmed(
      [
        [-0.3, 0.42],
        [0.45, 0.72],
        [1.45, 1.05],
        [1.2, 0.35],
        [1.05, -0.45],
        [0.4, -0.7],
        [-0.28, -0.45],
      ],
      1.0,
      'primary',
      { pillow: 0.22, curve: 0.1 },
      0.07,
    );
    side.add(this.at(main, 0.05, 0.05, 0));
    // Layered blades above and below, like folded feathers.
    const upper = this.rimmed(
      [
        [0, 0],
        [1.25, 0.42],
        [1.6, 0.78],
        [0.2, 0.32],
      ],
      0.45,
      'primary',
      { pillow: 0.2 },
      0.05,
    );
    side.add(this.at(upper, 0.25, 0.62, 0.05));
    for (let i = 0; i < 2; i++) {
      const lower = this.rimmed(
        [
          [0, 0.1],
          [1.05, -0.12],
          [1.35 - i * 0.2, 0.02],
          [0.1, 0.28],
        ],
        0.26,
        i === 0 ? 'primary' : 'secondary',
        { pillow: 0.2 },
        0.04,
      );
      side.add(this.at(lower, 0.55, -0.45 - i * 0.28, 0.1 + i * 0.08, 0, 0, -0.18 - i * 0.12));
    }
    // Round navy joint disc ringed in gold on the outside.
    side.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.16, 24), this.m.secondary), 0.6, -0.05, 0, 0, 0, Math.PI / 2));
    side.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.05, 8, 28), this.m.trim), 0.69, -0.05, 0, 0, Math.PI / 2, 0));
    side.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.09, 12), this.m.glow), 0.7, -0.05, 0, 0, Math.PI / 2, 0));
  }

  private buildArm(B: THREE.Group, s: number) {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 1.32, 1.82, 0.05);
    B.add(shoulder);
    shoulder.add(this.at(this.box(0.4, 1.1, 0.42, 'frame', 0.1), 0, -0.6, 0));
    shoulder.add(this.at(this.box(0.46, 0.75, 0.48, 'primary', 0.12), s * 0.03, -0.62, 0));
    shoulder.add(this.at(this.box(0.5, 0.07, 0.52, 'trim', 0.02), s * 0.03, -0.24, 0));
    const elbow = new THREE.Group();
    elbow.position.set(0, -1.25, 0);
    shoulder.add(elbow);
    elbow.add(new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), this.m.frame));
    const fore = this.rimmed(
      [
        [-0.3, 0],
        [0.3, 0],
        [0.33, -0.9],
        [0.22, -1.35],
        [-0.24, -1.35],
        [-0.3, -0.9],
      ],
      0.55,
      'primary',
      { pillow: 0.2, curve: 0.15 },
      0.05,
    );
    elbow.add(this.at(fore, 0, -0.12, -0.02));
    elbow.add(this.at(this.box(0.3, 1.0, 0.5, 'secondary', 0.08), s * 0.16, -0.7, 0.05));
    this.strip(elbow, [s * 0.33, -0.35, -0.12], [s * 0.3, -1.2, -0.12], 0.045);
    // Hand.
    const hand = new THREE.Group();
    hand.position.set(0, -1.62, -0.02);
    elbow.add(hand);
    hand.add(this.box(0.3, 0.34, 0.3, 'frame', 0.08));
    for (let f = 0; f < 4; f++) hand.add(this.at(this.box(0.07, 0.3, 0.08, 'frame', 0.03), -0.11 + f * 0.075, -0.3, -0.06, 0.35));
    hand.add(this.at(this.box(0.08, 0.24, 0.09, 'frame', 0.03), s * 0.18, -0.12, -0.12, 0.3, 0, -s * 0.5));
    this.arms.push({ shoulder, elbow, side: s });
  }

  private buildLeg(B: THREE.Group, s: number) {
    const hip = new THREE.Group();
    hip.position.set(s * 0.5, -0.95, 0.05);
    B.add(hip);
    hip.add(new THREE.Mesh(new THREE.SphereGeometry(0.36, 14, 10), this.m.frame));
    hip.add(this.at(this.box(0.55, 2.0, 0.6, 'frame', 0.12), 0, -1.05, 0));
    const thigh = this.rimmed(
      [
        [-0.42, 0.1],
        [0.42, 0.15],
        [0.36, -1.75],
        [-0.3, -1.9],
      ],
      0.5,
      'primary',
      { pillow: 0.2, curve: 0.25 },
      0.05,
    );
    hip.add(this.at(this.mirror(thigh, s), 0, -0.3, -0.18));
    hip.add(this.at(this.box(0.16, 1.45, 0.55, 'secondary', 0.06), -s * 0.32, -1.05, 0.02));

    const knee = new THREE.Group();
    knee.position.set(0, -2.25, 0);
    hip.add(knee);
    knee.add(new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 10), this.m.frame));
    const cap = this.rimmed(
      [
        [-0.32, 0.35],
        [0.32, 0.35],
        [0.28, -0.3],
        [0, -0.5],
        [-0.28, -0.3],
      ],
      0.3,
      'primary',
      { pillow: 0.2, curve: 0.35 },
      0.05,
    );
    knee.add(this.at(cap, 0, -0.08, -0.36));
    knee.add(this.at(this.box(0.18, 0.08, 0.05, 'glow', 0.02), 0, -0.12, -0.55));
    knee.add(this.at(this.box(0.5, 2.0, 0.5, 'frame', 0.12), 0, -1.15, 0.02));
    const shin = this.rimmed(
      [
        [-0.42, 0],
        [0.42, 0],
        [0.38, -1.0],
        [0.26, -1.95],
        [-0.26, -1.95],
        [-0.38, -1.0],
      ],
      0.5,
      'primary',
      { pillow: 0.18, curve: 0.25 },
      0.05,
    );
    knee.add(this.at(shin, 0, -0.32, -0.15));
    const calf = this.plate(
      [
        [-0.38, 0],
        [0.38, 0],
        [0.32, -1.2],
        [0.2, -1.7],
        [-0.2, -1.7],
        [-0.32, -1.2],
      ],
      0.45,
      'secondary',
      0.05,
      { curve: -0.3, pillow: 0.18 },
    );
    knee.add(this.at(calf, 0, -0.4, 0.33));
    knee.add(this.at(this.box(0.22, 0.06, 0.05, 'glow', 0.02), 0, -1.05, 0.6));
    knee.add(this.at(this.box(0.08, 0.36, 0.05, 'glow', 0.02), 0, -1.7, -0.45));
    // Calf thruster, firing back along the leg.
    this.thruster(knee, 0, -2.0, 0.42, 0.55, 0.55);

    // Ankle and a pointed foot with a heel spur.
    knee.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.05, 8, 20), this.m.trim), 0, -2.3, 0, Math.PI / 2, 0, 0));
    const foot = new THREE.Group();
    foot.position.set(0, -2.42, 0);
    knee.add(foot);
    foot.add(new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), this.m.frame));
    // Outlines below are side profiles: x is forward, y is up; rotated so +x points to -z.
    const toe = this.rimmed(
      [
        [-0.32, 0.12],
        [0.2, 0.18],
        [0.78, -0.28],
        [0.62, -0.45],
        [-0.2, -0.42],
        [-0.34, -0.2],
      ],
      0.48,
      'primary',
      { pillow: 0.2 },
      0.04,
    );
    foot.add(this.at(toe, 0, 0, 0, 0, Math.PI / 2, 0));
    const tip = this.plate(
      [
        [0.45, -0.12],
        [0.82, -0.3],
        [0.66, -0.48],
        [0.4, -0.44],
      ],
      0.4,
      'secondary',
      0.03,
      { pillow: 0.15 },
    );
    foot.add(this.at(tip, 0, 0, 0, 0, Math.PI / 2, 0));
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
    this.legs.push({ hip, knee, side: s });
  }

  private buildBackpack(B: THREE.Group) {
    B.add(this.at(this.box(1.3, 1.5, 0.6, 'frame', 0.14), 0, 1.45, 1.05));
    for (const s of [-1, 1]) {
      // White side covers with gold intake grilles.
      B.add(this.at(this.box(0.32, 1.25, 0.62, 'primary', 0.1), s * 0.78, 1.4, 1.08));
      for (let i = 0; i < 4; i++) B.add(this.at(this.box(0.04, 0.07, 0.42, 'trim', 0.015), s * 0.95, 1.05 + i * 0.2, 1.08));
      this.thruster(B, s * 0.5, 0.58, 1.18, 0.7, 0.75);
    }
    // Engine core: a navy drum with a glowing ring, and the round cyan core above it.
    B.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.6, 20), this.m.secondary), 0, 1.0, 1.2));
    B.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.33, 0.04, 8, 24), this.m.glow), 0, 0.82, 1.2, Math.PI / 2, 0, 0));
    this.thruster(B, 0, 0.5, 1.2, 1.0, 1.0);
    B.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.05, 10, 28), this.m.trim), 0, 1.85, 1.36));
    B.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.24, 24), this.m.glow), 0, 1.85, 1.365));
  }

  /** A long energy lance carried at the right shoulder; it points forward in flight. */
  private buildLance(B: THREE.Group) {
    const g = new THREE.Group();
    g.position.set(1.55, 1.75, 0.3);
    g.rotation.set(-0.46, 0, -0.16);
    B.add(g);
    g.add(this.at(this.box(0.26, 2.4, 0.26, 'frame', 0.08), 0, 0.7, 0));
    g.add(this.at(this.box(0.52, 0.28, 0.44, 'trim', 0.06), 0, 1.05, 0));
    const guard = this.rimmed(
      [
        [-0.62, 0],
        [0.62, 0],
        [0.46, 0.24],
        [-0.46, 0.24],
      ],
      0.16,
      'secondary',
      {},
      0.04,
    );
    g.add(this.at(guard, 0, 1.32, 0));
    // Navy blade with a gold edge, wrapped in a slightly larger cyan energy field.
    const blade = this.rimmed(
      [
        [-0.34, 1.4],
        [0.34, 1.4],
        [0.44, 3.0],
        [0.3, 5.0],
        [0, 7.0],
        [-0.3, 5.0],
        [-0.44, 3.0],
      ],
      0.16,
      'secondary',
      { pillow: 0.15 },
      0.06,
    );
    g.add(blade);
    const glowBlade = this.plate(
      [
        [-0.46, 1.65],
        [0.46, 1.65],
        [0.56, 3.1],
        [0.38, 5.2],
        [0, 7.7],
        [-0.38, 5.2],
        [-0.56, 3.1],
      ],
      0.04,
      'energy',
      0,
    );
    glowBlade.position.z = 0.16;
    g.add(glowBlade);
    const glowBlade2 = glowBlade.clone();
    glowBlade2.position.z = -0.16;
    g.add(glowBlade2);
    this.strip(g, [0, 1.7, 0.19], [0, 6.4, 0.19], 0.07);
    // Two gold vanes flaring out behind the guard.
    for (const t of [-1, 1]) {
      const vane = this.rimmed(
        [
          [0, 0],
          [0.5, 0.2],
          [0.62, -0.45],
          [0.2, -0.2],
        ],
        0.08,
        'trim',
        {},
        0.03,
        'secondary',
      );
      g.add(this.at(this.mirror(vane, t), 0.1 * t, 1.36, 0.02));
    }
  }

  /** Two long red-orange tail blades trailing behind the backpack like ribbons. */
  private buildTailBlades(B: THREE.Group) {
    for (const s of [-1, 1]) {
      const g = new THREE.Group();
      g.position.set(s * 0.58, 1.1, 1.3);
      g.rotation.set(0.2, 0, s * 0.2);
      B.add(g);
      const blade = this.rimmed(
        [
          [0, 0.12],
          [0.18, 0],
          [0.22, -1.3],
          [0.14, -3.5],
          [0.02, -5.8],
          [-0.1, -3.5],
          [-0.2, -1.3],
          [-0.16, 0],
        ],
        0.1,
        'tail',
        { curve: 0.04 },
        0.045,
        'trim',
      );
      g.add(blade);
      g.add(this.at(new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), this.m.glow), 0, -0.25, 0.08));
      this.strip(g, [0, -0.4, 0.13], [0.02, -4.6, 0.13], 0.035);
    }
  }

  /** A wing: a white arm on a gold hub and six long blade feathers with glowing edges. */
  private buildWing(B: THREE.Group, s: number) {
    const mount = new THREE.Group();
    mount.position.set(s * 0.55, 2.05, 1.3);
    mount.scale.x = s;
    B.add(mount);
    const pivot = new THREE.Group();
    mount.add(pivot);
    pivot.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.32, 18), this.m.trim), 0, 0, 0, Math.PI / 2, 0, 0));
    pivot.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.36, 14), this.m.secondary), 0, 0, 0, Math.PI / 2, 0, 0));
    const arm = this.rimmed(
      [
        [0, -0.28],
        [2.4, -0.06],
        [3.5, 0.22],
        [3.75, 0.45],
        [2.2, 0.4],
        [0, 0.3],
      ],
      0.34,
      'primary',
      { pillow: 0.22 },
      0.06,
    );
    pivot.add(this.at(arm, 0.1, 0, 0.06));
    pivot.add(this.at(this.box(3.0, 0.16, 0.22, 'frame', 0.06), 1.7, -0.22, 0.0));
    this.strip(pivot, [0.5, 0.2, 0.26], [3.3, 0.33, 0.26], 0.045);

    const feathers: Feather[] = [];
    const count = 6;
    for (let i = 0; i < count; i++) {
      const fp = new THREE.Group();
      fp.position.set(0.35 + i * 0.62, -0.05, -0.04 - i * 0.03);
      pivot.add(fp);
      const L = 3.0 + i * 0.75;
      // Navy blade with a gold edge, and a white cover over its root.
      const blade = this.rimmed(
        [
          [0, -0.27],
          [L * 0.8, -0.36],
          [L, 0],
          [L * 0.82, 0.3],
          [0, 0.24],
        ],
        0.11,
        'secondary',
        { curve: 0.12, curveAxis: 'y' },
        0.07,
      );
      fp.add(blade);
      // Cyan energy field hugging the blade and trailing slightly past its tip.
      const energy = this.plate(
        [
          [-0.06, -0.14],
          [L * 0.84, -0.2],
          [L * 1.07, 0],
          [L * 0.86, 0.18],
          [-0.06, 0.13],
        ],
        0.04,
        'energy',
        0,
      );
      energy.position.z = 0.14;
      fp.add(energy);
      const energy2 = energy.clone();
      energy2.position.z = -0.14;
      fp.add(energy2);
      this.strip(fp, [L * 0.12, 0.14, 0.16], [L * 0.86, 0.1, 0.16], 0.05);
      const cover = this.plate(
        [
          [-0.1, -0.3],
          [L * 0.28, -0.34],
          [L * 0.33, 0],
          [L * 0.26, 0.29],
          [-0.1, 0.27],
        ],
        0.18,
        'primary',
        0.03,
        { pillow: 0.2 },
      );
      fp.add(this.at(cover, 0, 0, 0.04));
      if (i === count - 1) {
        const tip = new THREE.Object3D();
        tip.position.set(L, 0, 0);
        fp.add(tip);
        this.trailAnchors.push(tip);
      }
      const t = i / (count - 1);
      // Angle below the arm: folded blades hang straight down the back, open ones fan out.
      feathers.push({ pivot: fp, folded: 2.62 + t * 0.12, open: 1.8 - t * 1.12 });
    }
    this.wings.push({ pivot, side: s, feathers });
  }

  /* --------------------------- paint & anim -------------------------- */

  setPaint(p: Paint) {
    (this.m.primary as THREE.MeshPhysicalMaterial).color.set(p.primary);
    (this.m.secondary as THREE.MeshPhysicalMaterial).color.set(p.secondary);
    (this.m.trim as THREE.MeshStandardMaterial).color.set(p.trim);
    const g = this.m.glow as THREE.MeshStandardMaterial;
    g.color.set(p.glow);
    g.emissive.set(p.glow);
    (this.m.flame as THREE.MeshBasicMaterial).color.set(p.glow).lerp(new THREE.Color('#ffffff'), 0.45);
    (this.m.energy as THREE.MeshBasicMaterial).color.set(p.glow);
    this.light.color.set(p.glow);
  }

  update(dt: number, s: MechState) {
    this.t += dt;
    const k = (r: number) => Math.min(1, dt * r);
    const thrust = s.landed ? 0.05 : 0.25 + s.throttle * 0.75 + (s.boost ? 0.9 : 0);
    (this.m.flame as THREE.MeshBasicMaterial).opacity = 0.35 + thrust * 0.4;
    (this.m.energy as THREE.MeshBasicMaterial).opacity = 0.15 + thrust * 0.13 + Math.sin(this.t * 3.1) * 0.025;
    for (const f of this.flames) {
      const flicker = 0.85 + Math.sin(this.t * 60 + f.mesh.id) * 0.08 + Math.random() * 0.1;
      const len = Math.max(0.02, thrust * flicker);
      f.mesh.scale.set(f.size, f.size * len, f.size);
      f.mesh.position.set(f.exit.x, f.exit.y - 2 * f.size * len, f.exit.z);
    }
    this.light.intensity = 8 + thrust * 26;

    const sweep = THREE.MathUtils.clamp((s.speed - 60) / 160, 0, 1);
    const targetSpread = s.landed ? 0 : s.boost ? 1.12 : 1 - sweep * 0.18;
    this.spread += (targetSpread - this.spread) * k(3);
    const sp = this.spread;
    const open = Math.min(1, sp);
    for (const w of this.wings) {
      // Raise the arm when folded; flex with pitch and roll in flight.
      w.pivot.rotation.z = lerp(1.15, 0.5, open);
      const flex = -0.16 * open + s.pitchRate * 0.03 + w.side * s.rollRate * 0.05;
      w.pivot.rotation.y += (flex - w.pivot.rotation.y) * k(5);
      w.feathers.forEach((f, i) => {
        f.pivot.rotation.z = -(lerp(f.folded, f.open, sp) + Math.sin(this.t * 1.6 + i * 0.5) * 0.012 * open);
      });
    }

    const lean = s.landed ? 0 : -1.35 - sweep * 0.12 + s.pitchRate * 0.06;
    this.body.rotation.x += (lean - this.body.rotation.x) * k(3);
    const bob = s.landed ? 0 : Math.sin(this.t * 1.7) * 0.08;
    this.body.position.y += ((s.landed ? 6.25 : 0) + bob - this.body.position.y) * k(3);
    for (const leg of this.legs) {
      leg.hip.rotation.x += ((s.landed ? 0 : 0.22 + sweep * 0.12) - leg.hip.rotation.x) * k(3);
      leg.hip.rotation.z += ((s.landed ? leg.side * 0.03 : leg.side * 0.07) - leg.hip.rotation.z) * k(3);
      leg.knee.rotation.x += ((s.landed ? -0.04 : -0.5 - sweep * 0.15) - leg.knee.rotation.x) * k(3);
    }
    for (const arm of this.arms) {
      arm.shoulder.rotation.x += ((s.landed ? 0.05 : 0.1 + sweep * 0.08) - arm.shoulder.rotation.x) * k(3);
      arm.shoulder.rotation.z += ((s.landed ? arm.side * 0.12 : arm.side * 0.26) - arm.shoulder.rotation.z) * k(3);
      arm.elbow.rotation.x += ((s.landed ? 0.15 : 0.22) - arm.elbow.rotation.x) * k(3);
    }
  }
}
