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
  ribbon: string;
}

export const PAINTS: Paint[] = [
  { id: 'seraph', name: 'Seraph', primary: '#eef1f6', secondary: '#26326b', trim: '#d6a44b', glow: '#5fe8ff', trail: '#7fd6ff', ribbon: '#b3242b' },
  { id: 'ronin', name: 'Verdant Ronin', primary: '#eaede9', secondary: '#3c6e87', trim: '#e57b2e', glow: '#5dff8e', trail: '#7dffa8', ribbon: '#1c7856' },
  { id: 'ivory', name: 'Ivory Lancer', primary: '#f0eadf', secondary: '#962229', trim: '#dbb058', glow: '#4fd8ff', trail: '#ff5a48', ribbon: '#22315c' },
  { id: 'midnight', name: 'Midnight Gold', primary: '#2a3146', secondary: '#141926', trim: '#e8b95c', glow: '#ffae4a', trail: '#ffc46a', ribbon: '#9c202a' },
  { id: 'ember', name: 'Ember Hawk', primary: '#382a2c', secondary: '#df4e2c', trim: '#ffd27a', glow: '#ff9a3a', trail: '#ff7a2f', ribbon: '#2c1e2e' },
];

export interface MechState {
  throttle: number; // 0..1
  boost: boolean;
  speed: number;
  rollRate: number;
  pitchRate: number;
  landed: boolean;
}

type MatKey = 'primary' | 'secondary' | 'trim' | 'frame' | 'glow' | 'flame' | 'flameCore' | 'blade' | 'ribbon';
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
function addPanelDetail(mat: THREE.MeshStandardMaterial, size: number, seam = 0.5) {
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
  outer: THREE.Mesh;
  core: THREE.Mesh;
  exit: THREE.Vector3;
  size: number;
}

interface Feather {
  pivot: THREE.Group;
  folded: number;
  open: number;
}

interface Ribbon {
  geo: THREE.BufferGeometry;
  side: number;
  segs: number;
  len: number;
}

/**
 * A sculpted winged mech modelled in code. Faces -Z with +Y up when standing; in flight
 * the body leans forward so its back (+Z) faces the sky and the wings spread flat.
 */
export class Mech {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  readonly trailAnchors: THREE.Object3D[] = [];
  private readonly m: Record<MatKey, THREE.Material>;
  private readonly nozzleMat = new THREE.MeshStandardMaterial({ color: '#383028', metalness: 0.92, roughness: 0.26, side: THREE.DoubleSide });
  private readonly flames: Flame[] = [];
  private readonly wings: { pivot: THREE.Group; upperPivot: THREE.Group; side: number; feathers: Feather[] }[] = [];
  private readonly legs: { hip: THREE.Group; knee: THREE.Group; foot: THREE.Group; side: number }[] = [];
  private readonly arms: { shoulder: THREE.Group; elbow: THREE.Group; side: number }[] = [];
  private readonly ribbons: Ribbon[] = [];
  private readonly light: THREE.PointLight;
  private spread = 1;
  private t = 0;

  constructor() {
    const primary = new THREE.MeshPhysicalMaterial({
      color: '#eef1f6',
      roughness: 0.28,
      metalness: 0.12,
      clearcoat: 1,
      clearcoatRoughness: 0.09,
      iridescence: 0.22,
      iridescenceIOR: 1.32,
    });
    const secondary = new THREE.MeshPhysicalMaterial({
      color: '#26326b',
      roughness: 0.32,
      metalness: 0.42,
      clearcoat: 1,
      clearcoatRoughness: 0.12,
    });
    addPanelDetail(primary, 1.45, 0.42);
    addPanelDetail(secondary, 1.2, 0.36);

    const ribbonMat = new THREE.MeshStandardMaterial({
      color: '#b3242b',
      vertexColors: true,
      roughness: 0.55,
      metalness: 0.25,
      side: THREE.DoubleSide,
    });

    this.m = {
      primary,
      secondary,
      trim: new THREE.MeshStandardMaterial({ color: '#d6a44b', metalness: 0.95, roughness: 0.22 }),
      frame: new THREE.MeshStandardMaterial({ color: '#222630', metalness: 0.84, roughness: 0.38 }),
      glow: new THREE.MeshStandardMaterial({ color: '#5fe8ff', emissive: '#5fe8ff', emissiveIntensity: 2.0 }),
      blade: new THREE.MeshPhysicalMaterial({
        color: '#88f0ff',
        emissive: '#38cfff',
        emissiveIntensity: 1.2,
        roughness: 0.14,
        metalness: 0.1,
        transparent: true,
        opacity: 0.84,
      }),
      flame: new THREE.MeshBasicMaterial({
        color: '#5fd8ff',
        transparent: true,
        opacity: 0.56,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      flameCore: new THREE.MeshBasicMaterial({
        color: '#e8fbff',
        transparent: true,
        opacity: 0.68,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      ribbon: ribbonMat,
    };
    this.build();
    this.light = new THREE.PointLight('#7fd8ff', 32, 44, 2);
    this.light.position.set(0, 1.6, 3.2);
    this.root.add(this.light);
  }

  /* ----------------------------- helpers ----------------------------- */

  private box(w: number, h: number, d: number, mat: MatKey, r = 0.1) {
    const geo = new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2));
    return new THREE.Mesh(geo, this.m[mat]);
  }

  /** An armour plate from a 2D outline (x right, y up), extruded along z and centred, optionally sculpted. */
  private plate(pts: P2[], depth: number, mat: MatKey, bevel = 0.045, shape: PlateShape = {}) {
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
  private rimmed(pts: P2[], depth: number, mat: MatKey, shape: PlateShape = {}, rim = 0.048, rimMat: MatKey = 'trim') {
    const g = new THREE.Group();
    g.add(this.plate(pts, depth, mat, 0.036, shape));
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const grown = pts.map(([x, y]): P2 => {
      const dx = x - cx;
      const dy = y - cy;
      const l = Math.hypot(dx, dy) || 1;
      return [x + (dx / l) * rim, y + (dy / l) * rim];
    });
    g.add(this.plate(grown, depth * 0.34, rimMat, 0.014, { ...shape, pillow: 0, coarse: true }));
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
  private strip(parent: THREE.Object3D, a: V3, b: V3, w = 0.055) {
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

  /** A thruster bell opening toward -y with a glowing throat and dual-layer plasma flame. */
  private thruster(parent: THREE.Object3D, x: number, y: number, z: number, size: number, flameSize: number) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.scale.setScalar(size);
    parent.add(g);
    g.add(this.lathe([[0.24, 0.36], [0.3, 0.14], [0.42, -0.1], [0.54, -0.34]], this.nozzleMat));
    g.add(this.lathe([[0.32, 0.44], [0.36, 0.32], [0.36, 0.2], [0.31, 0.14]], 'trim'));
    g.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.04, 8, 20), this.m.glow), 0, -0.22, 0, Math.PI / 2, 0, 0));
    g.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.28, 18), this.m.glow), 0, 0.18, 0, Math.PI / 2));
    const outer = new THREE.Mesh(new THREE.ConeGeometry(0.36, 3.6, 16, 1, true), this.m.flame);
    outer.rotation.x = Math.PI;
    const core = new THREE.Mesh(new THREE.ConeGeometry(0.18, 2.5, 12, 1, true), this.m.flameCore);
    core.rotation.x = Math.PI;
    g.add(outer, core);
    this.flames.push({ outer, core, exit: new THREE.Vector3(0, -0.32, 0), size: flameSize });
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
      this.buildRibbon(B, s);
    }
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = mesh.material !== this.m.flame && mesh.material !== this.m.flameCore;
    });
  }

  private buildTorso(B: THREE.Group) {
    // Inner structural frame: chest, narrow waist, pelvis.
    B.add(this.at(this.box(1.42, 1.55, 1.1, 'frame', 0.2), 0, 1.45, 0.05));
    B.add(this.at(this.box(0.84, 0.96, 0.76, 'frame', 0.16), 0, 0.15, 0.05));
    B.add(this.at(this.box(1.26, 0.7, 0.92, 'frame', 0.16), 0, -0.7, 0.05));

    // Sculpted prow chest core with recessed circular reactor aperture.
    const chest = this.rimmed(
      [
        [-0.64, 0.88],
        [0.64, 0.88],
        [0.52, -0.2],
        [0, -0.84],
        [-0.52, -0.2],
      ],
      0.34,
      'secondary',
      { curve: 0.42, pillow: 0.15 },
      0.07,
    );
    B.add(this.at(chest, 0, 1.42, -0.62));
    // Glowing chest reactor core.
    B.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.055, 10, 24), this.m.trim), 0, 1.55, -0.86));
    B.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.1, 18), this.m.frame), 0, 1.55, -0.84, Math.PI / 2, 0, 0));
    B.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.16, 18), this.m.glow), 0, 1.55, -0.895, 0, Math.PI, 0));

    for (const s of [-1, 1]) {
      // Faceted pectoral armour plates wrapping around the ribs.
      const pec = this.rimmed(
        [
          [0.05, 0.78],
          [0.95, 0.96],
          [1.06, 0.14],
          [0.68, -0.4],
          [0.05, -0.14],
        ],
        0.3,
        'primary',
        { curve: 0.3, pillow: 0.18 },
        0.045,
      );
      B.add(this.at(this.mirror(pec, s), s * 0.26, 1.44, -0.52, 0, -s * 0.42, 0));
      // Chest intake vents.
      const vent = this.plate(
        [
          [0, 0.14],
          [0.34, 0.2],
          [0.3, -0.12],
          [0, -0.16],
        ],
        0.14,
        'frame',
        0.02,
      );
      B.add(this.at(this.mirror(vent, s), s * 0.56, 1.32, -0.68, 0.15, -s * 0.35, 0));
      this.strip(B, [s * 0.22, 1.98, -0.82], [s * 0.46, 1.24, -0.78], 0.045);

      // High swept collar guards framing the helmet.
      const collar = this.rimmed(
        [
          [0, 0],
          [0.24, 0.02],
          [0.38, 0.52],
          [0.14, 0.56],
        ],
        0.14,
        'primary',
        { pillow: 0.15 },
        0.035,
      );
      B.add(this.at(this.mirror(collar, s), s * 0.42, 2.25, -0.12, -0.2, -s * 0.45, -s * 0.22));
    }

    // Gorget & gold collar ring.
    B.add(this.at(this.box(1.1, 0.26, 0.92, 'primary', 0.1), 0, 2.28, 0.0));
    B.add(this.at(this.box(1.18, 0.08, 0.98, 'trim', 0.03), 0, 2.15, 0.0));

    // Articulated abdomen: three segmented waist plates with gold accent belt.
    for (let i = 0; i < 3; i++) {
      const band = this.plate(
        [
          [-0.44 + i * 0.04, 0.18],
          [0.44 - i * 0.04, 0.18],
          [0.38 - i * 0.04, -0.16],
          [-0.38 + i * 0.04, -0.16],
        ],
        0.22,
        i === 1 ? 'trim' : 'secondary',
        0.035,
        { pillow: 0.18, curve: 0.34 },
      );
      B.add(this.at(band, 0, 0.55 - i * 0.36, -0.45));
    }
    this.strip(B, [0, 0.72, -0.6], [0, -0.2, -0.58], 0.04);

    // Sculpted hip skirts & side tassets with wing-like sweep.
    for (const s of [-1, 1]) {
      const skirt = this.rimmed(
        [
          [0, 0.06],
          [0.58, 0.12],
          [0.64, -0.78],
          [0.14, -0.92],
        ],
        0.18,
        'primary',
        { pillow: 0.2, curve: 0.15 },
        0.045,
      );
      B.add(this.at(this.mirror(skirt, s), s * 0.12, -0.52, -0.58, 0.22, -s * 0.3, 0));

      // Sleek layered side hip binders (where the silk ribbons also anchor).
      const side = this.rimmed(
        [
          [-0.38, 0.16],
          [0.46, 0.22],
          [0.52, -0.96],
          [-0.18, -0.82],
        ],
        0.18,
        'secondary',
        { pillow: 0.18, curve: 0.14 },
        0.05,
      );
      B.add(this.at(this.mirror(side, s), s * 0.84, -0.64, 0.06, 0.12, (s * Math.PI) / 2, -s * 0.18));
      this.strip(B, [s * 0.92, -0.62, -0.1], [s * 0.98, -1.25, 0.22], 0.04);
    }

    const crotch = this.rimmed(
      [
        [-0.28, 0.05],
        [0.28, 0.05],
        [0.22, -0.6],
        [0, -0.82],
        [-0.22, -0.6],
      ],
      0.24,
      'secondary',
      { pillow: 0.18 },
      0.04,
    );
    B.add(this.at(crotch, 0, -0.78, -0.52));

    // Sculpted back carapace.
    const back = this.rimmed(
      [
        [-0.86, 0.84],
        [0.86, 0.84],
        [0.94, -0.2],
        [0.46, -0.96],
        [-0.46, -0.96],
        [-0.94, -0.2],
      ],
      0.24,
      'primary',
      { curve: -0.26, pillow: 0.16 },
      0.05,
    );
    B.add(this.at(back, 0, 1.5, 0.68));
  }

  private buildHead(B: THREE.Group) {
    const head = new THREE.Group();
    head.position.set(0, 2.46, -0.05);
    B.add(head);
    head.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.24, 0.42, 14), this.m.frame), 0, 0.12, 0));
    // Faceted helmet dome + swept dorsal crest.
    head.add(this.at(this.box(0.58, 0.56, 0.72, 'primary', 0.22), 0, 0.55, 0.02));
    const crest = this.rimmed(
      [
        [-0.1, 0],
        [0.1, 0],
        [0.06, 0.32],
        [-0.06, 0.32],
      ],
      0.66,
      'primary',
      {},
      0.03,
    );
    head.add(this.at(crest, 0, 0.84, 0.1, -0.18, 0, 0));
    // Navy face plate with sharp twin glowing eyes & chin guard.
    head.add(this.at(this.box(0.42, 0.32, 0.14, 'secondary', 0.04), 0, 0.46, -0.33));
    for (const s of [-1, 1]) head.add(this.at(this.box(0.2, 0.055, 0.05, 'glow', 0.015), s * 0.1, 0.5, -0.4, 0, -s * 0.2, s * 0.28));
    const brow = this.plate(
      [
        [-0.34, 0.08],
        [0.34, 0.08],
        [0.24, -0.06],
        [0, -0.16],
        [-0.24, -0.06],
      ],
      0.07,
      'trim',
      0.02,
      { curve: 0.25 },
    );
    head.add(this.at(brow, 0, 0.67, -0.38));
    head.add(this.at(this.box(0.2, 0.14, 0.16, 'secondary', 0.04), 0, 0.26, -0.33));
    head.add(this.at(new THREE.Mesh(new THREE.OctahedronGeometry(0.065, 0), this.m.glow), 0, 0.72, -0.42));

    for (const s of [-1, 1]) {
      // Ear pods with glowing sensor centers.
      head.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.1, 16), this.m.trim), s * 0.32, 0.5, 0, 0, 0, Math.PI / 2));
      head.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.08, 12), this.m.glow), s * 0.375, 0.5, 0, 0, (s * Math.PI) / 2, 0));
      // Angled cheek guards.
      const cheek = this.plate(
        [
          [0, 0.12],
          [0.18, 0.14],
          [0.14, -0.3],
          [0, -0.22],
        ],
        0.38,
        'secondary',
        0.03,
      );
      head.add(this.at(this.mirror(cheek, s), s * 0.26, 0.38, -0.1, 0, -s * 0.18, 0));
      // Twin tall swept V-fin horns.
      const fin = this.rimmed(
        [
          [0, 0],
          [0.14, 0],
          [0.52, 1.18],
          [0.36, 1.24],
        ],
        0.06,
        'primary',
        { curve: 0.12 },
        0.04,
      );
      head.add(this.at(this.mirror(fin, s), s * 0.12, 0.76, -0.16, 0.34, -s * 0.14, -s * 0.16));
      // Rear head stabilizer horns.
      const backFin = this.plate(
        [
          [0, 0],
          [0.12, 0],
          [0.24, 0.62],
          [0.1, 0.68],
        ],
        0.06,
        'secondary',
        0.02,
      );
      head.add(this.at(this.mirror(backFin, s), s * 0.2, 0.68, 0.22, -0.36, 0, -s * 0.22));
    }
  }

  private buildShoulder(B: THREE.Group, s: number) {
    const sh = new THREE.Group();
    sh.position.set(s * 1.24, 2.04, 0.02);
    B.add(sh);
    sh.add(new THREE.Mesh(new THREE.SphereGeometry(0.42, 16, 12), this.m.frame));
    const side = new THREE.Group();
    side.scale.x = s;
    sh.add(side);

    // Sculpted layered main pauldron housing.
    const main = this.rimmed(
      [
        [-0.28, 0.44],
        [0.42, 0.74],
        [1.48, 1.12],
        [1.26, 0.32],
        [1.08, -0.42],
        [0.38, -0.68],
        [-0.26, -0.44],
      ],
      0.92,
      'primary',
      { pillow: 0.24, curve: 0.14 },
      0.065,
    );
    side.add(this.at(main, 0.04, 0.05, 0));

    // Inner secondary armor cowl + glowing vent slits on front & outer face.
    const cowl = this.rimmed(
      [
        [0.1, 0.25],
        [0.95, 0.56],
        [1.1, 0.0],
        [0.72, -0.36],
        [0.1, -0.24],
      ],
      0.56,
      'secondary',
      { pillow: 0.2 },
      0.04,
    );
    side.add(this.at(cowl, 0.25, 0.1, -0.28, 0.1, -0.24, 0));
    side.add(this.at(this.box(0.32, 0.16, 0.08, 'glow', 0.02), 0.72, 0.22, -0.56, 0, -0.24, 0.2));

    // Swept upper blade fin above the shoulder.
    const upper = this.rimmed(
      [
        [0, 0],
        [1.35, 0.48],
        [1.75, 0.92],
        [0.24, 0.34],
      ],
      0.34,
      'primary',
      { pillow: 0.22 },
      0.045,
    );
    side.add(this.at(upper, 0.2, 0.64, 0.05));

    // Layered feather-like under-flaps.
    for (let i = 0; i < 2; i++) {
      const lower = this.rimmed(
        [
          [0, 0.1],
          [1.08, -0.14],
          [1.4 - i * 0.22, 0.04],
          [0.1, 0.28],
        ],
        0.24,
        i === 0 ? 'primary' : 'secondary',
        { pillow: 0.2 },
        0.04,
      );
      side.add(this.at(lower, 0.52, -0.44 - i * 0.28, 0.1 + i * 0.08, 0, 0, -0.2 - i * 0.12));
    }

    // Gold-ringed shoulder vernier disc with glowing core.
    side.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.18, 24), this.m.secondary), 0.62, -0.04, 0, 0, 0, Math.PI / 2));
    side.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.05, 8, 28), this.m.trim), 0.72, -0.04, 0, 0, Math.PI / 2, 0));
    side.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.11, 14), this.m.glow), 0.73, -0.04, 0, 0, Math.PI / 2, 0));
  }

  private buildArm(B: THREE.Group, s: number) {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 1.32, 1.82, 0.05);
    B.add(shoulder);
    shoulder.add(this.at(this.box(0.38, 1.1, 0.4, 'frame', 0.1), 0, -0.6, 0));
    shoulder.add(this.at(this.box(0.46, 0.74, 0.48, 'primary', 0.14), s * 0.03, -0.62, 0));
    shoulder.add(this.at(this.box(0.5, 0.07, 0.52, 'trim', 0.02), s * 0.03, -0.24, 0));

    const elbow = new THREE.Group();
    elbow.position.set(0, -1.25, 0);
    shoulder.add(elbow);
    elbow.add(new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), this.m.frame));
    elbow.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.52, 14), this.m.trim), 0, 0, 0, 0, 0, Math.PI / 2));

    const fore = this.rimmed(
      [
        [-0.28, 0.06],
        [0.28, 0.06],
        [0.34, -0.88],
        [0.22, -1.36],
        [-0.22, -1.36],
        [-0.32, -0.88],
      ],
      0.52,
      'primary',
      { pillow: 0.22, curve: 0.16 },
      0.045,
    );
    elbow.add(this.at(fore, 0, -0.14, -0.02));
    elbow.add(this.at(this.box(0.28, 1.05, 0.48, 'secondary', 0.08), s * 0.18, -0.7, 0.05));
    this.strip(elbow, [s * 0.34, -0.35, -0.12], [s * 0.3, -1.2, -0.12], 0.045);

    // Forearm gauntlet blade / energy wing-emitter sweeping aft along the right forearm.
    if (s === 1) {
      const mount = new THREE.Group();
      mount.position.set(0.36, -0.78, 0.04);
      mount.rotation.set(-0.12, 0, -0.08);
      elbow.add(mount);
      mount.add(this.box(0.22, 1.25, 0.42, 'secondary', 0.06));
      mount.add(this.at(this.box(0.26, 0.14, 0.46, 'trim', 0.02), 0, 0.35, 0));
      const blade = this.plate(
        [
          [-0.04, 0],
          [0.04, 0],
          [0.2, 2.2],
          [0, 2.8],
          [-0.14, 1.9],
        ],
        0.065,
        'blade',
        0.015,
      );
      mount.add(this.at(blade, 0.04, 0.35, 0.04, 0, Math.PI / 2, 0));
    }

    // Articulated hand.
    const hand = new THREE.Group();
    hand.position.set(0, -1.62, -0.02);
    elbow.add(hand);
    hand.add(this.box(0.28, 0.32, 0.28, 'frame', 0.08));
    for (let f = 0; f < 4; f++) hand.add(this.at(this.box(0.065, 0.28, 0.075, 'frame', 0.025), -0.105 + f * 0.07, -0.28, -0.05, 0.35));
    hand.add(this.at(this.box(0.075, 0.22, 0.085, 'frame', 0.025), s * 0.17, -0.12, -0.11, 0.3, 0, -s * 0.5));
    this.arms.push({ shoulder, elbow, side: s });
  }

  private buildLeg(B: THREE.Group, s: number) {
    const hip = new THREE.Group();
    hip.position.set(s * 0.52, -0.95, 0.05);
    B.add(hip);
    hip.add(new THREE.Mesh(new THREE.SphereGeometry(0.36, 14, 10), this.m.frame));
    hip.add(this.at(this.box(0.52, 2.0, 0.56, 'frame', 0.12), 0, -1.05, 0));

    // Layered curved thigh armour.
    const thigh = this.rimmed(
      [
        [-0.4, 0.14],
        [0.44, 0.18],
        [0.36, -1.75],
        [-0.28, -1.9],
      ],
      0.52,
      'primary',
      { pillow: 0.22, curve: 0.26 },
      0.045,
    );
    hip.add(this.at(this.mirror(thigh, s), 0, -0.32, -0.16));
    hip.add(this.at(this.box(0.18, 1.48, 0.56, 'secondary', 0.06), s * 0.3, -1.02, 0.02));
    this.strip(hip, [s * 0.4, -0.55, -0.05], [s * 0.38, -1.45, -0.05], 0.04);

    const knee = new THREE.Group();
    knee.position.set(0, -2.25, 0);
    hip.add(knee);
    knee.add(new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 10), this.m.frame));

    // Angular spiked knee cap.
    const cap = this.rimmed(
      [
        [-0.3, 0.44],
        [0.3, 0.44],
        [0.26, -0.32],
        [0, -0.56],
        [-0.26, -0.32],
      ],
      0.28,
      'primary',
      { pillow: 0.22, curve: 0.38 },
      0.045,
    );
    knee.add(this.at(cap, 0, -0.04, -0.38));
    knee.add(this.at(this.box(0.18, 0.08, 0.05, 'glow', 0.02), 0, -0.1, -0.56));
    knee.add(this.at(this.box(0.48, 2.0, 0.48, 'frame', 0.12), 0, -1.15, 0.02));

    // Shin armour.
    const shin = this.rimmed(
      [
        [-0.4, 0],
        [0.4, 0],
        [0.36, -1.0],
        [0.24, -1.96],
        [-0.24, -1.96],
        [-0.36, -1.0],
      ],
      0.5,
      'primary',
      { pillow: 0.2, curve: 0.26 },
      0.045,
    );
    knee.add(this.at(shin, 0, -0.32, -0.15));

    // Sculpted calf vernier pod.
    const calf = this.rimmed(
      [
        [-0.36, 0.05],
        [0.36, 0.05],
        [0.34, -1.2],
        [0.2, -1.72],
        [-0.2, -1.72],
        [-0.34, -1.2],
      ],
      0.46,
      'secondary',
      { curve: -0.32, pillow: 0.2 },
      0.04,
    );
    knee.add(this.at(calf, 0, -0.38, 0.34));
    knee.add(this.at(this.box(0.24, 0.07, 0.05, 'glow', 0.02), 0, -1.05, 0.62));
    knee.add(this.at(this.box(0.08, 0.36, 0.05, 'glow', 0.02), 0, -1.7, -0.45));
    this.thruster(knee, 0, -2.02, 0.44, 0.62, 0.68);

    // Ankle ring and sharp clawed foot with gold toe-guard & heel spur.
    knee.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.05, 8, 20), this.m.trim), 0, -2.3, 0, Math.PI / 2, 0, 0));
    const foot = new THREE.Group();
    foot.position.set(0, -2.42, 0);
    knee.add(foot);
    foot.add(new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), this.m.frame));

    const toe = this.rimmed(
      [
        [-0.3, 0.12],
        [0.22, 0.18],
        [0.82, -0.26],
        [0.64, -0.46],
        [-0.2, -0.42],
        [-0.34, -0.2],
      ],
      0.44,
      'primary',
      { pillow: 0.2 },
      0.04,
    );
    foot.add(this.at(toe, 0, 0, 0, 0, Math.PI / 2, 0));
    const claw = this.plate(
      [
        [0.44, -0.14],
        [0.92, -0.34],
        [0.72, -0.5],
        [0.4, -0.45],
      ],
      0.32,
      'trim',
      0.025,
      { pillow: 0.18 },
    );
    foot.add(this.at(claw, 0, 0, 0, 0, Math.PI / 2, 0));
    const spur = this.rimmed(
      [
        [-0.2, 0.06],
        [-0.66, -0.12],
        [-0.84, -0.66],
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

  private buildBackpack(B: THREE.Group) {
    B.add(this.at(this.box(1.36, 1.48, 0.62, 'frame', 0.14), 0, 1.46, 1.02));
    for (const s of [-1, 1]) {
      // Angled twin dorsal booster nacelles.
      const pod = new THREE.Group();
      pod.position.set(s * 0.62, 1.24, 1.18);
      pod.rotation.set(0.08, s * 0.12, -s * 0.08);
      B.add(pod);
      pod.add(this.box(0.54, 1.36, 0.68, 'primary', 0.16));
      pod.add(this.at(this.box(0.42, 0.95, 0.44, 'secondary', 0.1), 0, -0.1, 0.16));
      pod.add(this.at(this.box(0.46, 0.08, 0.62, 'trim', 0.02), 0, 0.36, 0.04));
      for (let i = 0; i < 4; i++) {
        pod.add(this.at(this.box(0.05, 0.07, 0.4, 'trim', 0.015), s * 0.28, -0.3 + i * 0.2, 0.02));
      }
      this.strip(pod, [0, 0.55, 0.35], [0, -0.4, 0.39], 0.05);
      this.thruster(pod, 0, -0.82, 0.02, 0.85, 0.95);
    }
    // Central engine reactor ring + core thruster.
    B.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.64, 20), this.m.secondary), 0, 1.05, 1.24));
    B.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.045, 8, 24), this.m.glow), 0, 0.84, 1.24, Math.PI / 2, 0, 0));
    this.thruster(B, 0, 0.46, 1.24, 1.05, 1.12);
    B.add(this.at(new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.055, 10, 28), this.m.trim), 0, 1.88, 1.38));
    B.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.25, 24), this.m.glow), 0, 1.88, 1.385));
  }

  /** Sculpted wing binder, dorsal winglet, and 6 stepped energy-edged razor blades. */
  private buildWing(B: THREE.Group, s: number) {
    const mount = new THREE.Group();
    mount.position.set(s * 0.58, 2.06, 1.32);
    mount.scale.x = s;
    B.add(mount);

    const pivot = new THREE.Group();
    mount.add(pivot);
    pivot.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.34, 20), this.m.trim), 0, 0, 0, Math.PI / 2, 0, 0));
    pivot.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.38, 16), this.m.secondary), 0, 0, 0, Math.PI / 2, 0, 0));
    pivot.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.11, 14), this.m.glow), 0, 0, 0.2));

    // Main swept wing binder arm.
    const arm = this.rimmed(
      [
        [0, -0.26],
        [2.3, -0.06],
        [3.6, 0.28],
        [3.95, 0.52],
        [2.2, 0.44],
        [0, 0.32],
      ],
      0.34,
      'primary',
      { pillow: 0.22 },
      0.055,
    );
    pivot.add(this.at(arm, 0.1, 0, 0.06));
    pivot.add(this.at(this.box(3.1, 0.15, 0.22, 'frame', 0.06), 1.75, -0.22, 0.0));
    this.strip(pivot, [0.45, 0.2, 0.26], [3.55, 0.38, 0.26], 0.05);

    // High dorsal stabilizer winglet (gives the sharp silhouette of Ref 1 & Changfeng).
    const upperPivot = new THREE.Group();
    upperPivot.position.set(0.55, 0.25, 0.1);
    pivot.add(upperPivot);
    const upperFin = this.rimmed(
      [
        [0, 0],
        [1.4, 0.45],
        [2.65, 1.55],
        [1.75, 1.38],
        [0.45, 0.58],
      ],
      0.1,
      'secondary',
      { curve: 0.1 },
      0.05,
    );
    upperPivot.add(upperFin);
    const upperGlow = this.plate(
      [
        [1.25, 0.55],
        [2.75, 1.62],
        [2.35, 1.55],
        [0.95, 0.65],
      ],
      0.04,
      'blade',
      0.01,
    );
    upperPivot.add(this.at(upperGlow, 0, 0, -0.05));

    // Six stepped razor-blade feathers with cyan/emerald glowing trailing edges.
    const feathers: Feather[] = [];
    const count = 6;
    for (let i = 0; i < count; i++) {
      const fp = new THREE.Group();
      fp.position.set(0.38 + i * 0.62, -0.05, -0.04 - i * 0.03);
      pivot.add(fp);
      const L = 3.25 + i * 0.8;
      // Stepped blade profile: sharper, sleeker, with a notched aerodynamic step.
      const blade = this.rimmed(
        [
          [0, -0.18],
          [L * 0.48, -0.26],
          [L * 0.56, -0.19],
          [L * 0.86, -0.25],
          [L * 1.04, 0.02],
          [L * 0.78, 0.21],
          [0, 0.16],
        ],
        0.085,
        'secondary',
        { curve: 0.12, curveAxis: 'y' },
        0.06,
      );
      fp.add(blade);
      // Glowing energy edge blade peeking along the trailing sweep.
      const energyEdge = this.plate(
        [
          [L * 0.35, -0.22],
          [L * 0.88, -0.32],
          [L * 1.12, -0.02],
          [L * 0.85, 0.08],
        ],
        0.035,
        'blade',
        0.008,
      );
      fp.add(this.at(energyEdge, 0, 0, -0.02));
      // White & gold root fairing.
      const cover = this.plate(
        [
          [-0.1, -0.22],
          [L * 0.29, -0.25],
          [L * 0.35, 0],
          [L * 0.27, 0.22],
          [-0.1, 0.2],
        ],
        0.15,
        'primary',
        0.028,
        { pillow: 0.2 },
      );
      fp.add(this.at(cover, 0, 0, 0.04));
      if (i === count - 1) {
        const tip = new THREE.Object3D();
        tip.position.set(L * 1.06, 0, 0);
        fp.add(tip);
        this.trailAnchors.push(tip);
      }
      const t = i / (count - 1);
      feathers.push({ pivot: fp, folded: 2.66 + t * 0.1, open: 2.02 - t * 1.16 });
    }
    this.wings.push({ pivot, upperPivot, side: s, feathers });
  }

  /** Flowing xianxia brocade ribbons attached to the hip skirts. */
  private buildRibbon(B: THREE.Group, s: number) {
    const segs = 20;
    const len = 7.8;
    const pos = new Float32Array((segs + 1) * 2 * 3);
    const col = new Float32Array((segs + 1) * 2 * 3);
    const idx: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const w = lerp(0.32, 0.15, u);
      const y = -u * len;
      pos.set([-w, y, 0, w, y, 0], i * 6);
      // Brocade gold pattern bands & golden tips via vertex colors.
      const band = Math.pow(Math.abs(Math.sin(u * Math.PI * 6)), 8);
      const tip = THREE.MathUtils.smoothstep(u, 0.84, 1.0);
      const gld = Math.max(tip, band * 0.55);
      const r = lerp(1.0, 1.55, gld);
      const g = lerp(1.0, 1.25, gld);
      const b = lerp(1.0, 0.42, gld);
      col.set([r, g, b, r, g, b], i * 6);
      if (i < segs) {
        const a = i * 2;
        const c = (i + 1) * 2;
        idx.push(a, a + 1, c, a + 1, c + 1, c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.m.ribbon);
    mesh.position.set(s * 0.68, -1.16, 0.28);
    B.add(mesh);
    this.ribbons.push({ geo, side: s, segs, len });
  }

  /* --------------------------- paint & anim -------------------------- */

  setPaint(p: Paint) {
    (this.m.primary as THREE.MeshPhysicalMaterial).color.set(p.primary);
    (this.m.secondary as THREE.MeshPhysicalMaterial).color.set(p.secondary);
    (this.m.trim as THREE.MeshStandardMaterial).color.set(p.trim);
    const g = this.m.glow as THREE.MeshStandardMaterial;
    g.color.set(p.glow);
    g.emissive.set(p.glow);
    const bl = this.m.blade as THREE.MeshPhysicalMaterial;
    bl.color.set(p.glow).lerp(new THREE.Color('#ffffff'), 0.25);
    bl.emissive.set(p.glow);
    (this.m.flame as THREE.MeshBasicMaterial).color.set(p.glow).lerp(new THREE.Color('#ffffff'), 0.25);
    (this.m.ribbon as THREE.MeshStandardMaterial).color.set(p.ribbon);
    this.light.color.set(p.glow);
  }

  update(dt: number, s: MechState) {
    this.t += dt;
    const k = (r: number) => Math.min(1, dt * r);
    const thrust = s.landed ? 0.05 : 0.28 + s.throttle * 0.78 + (s.boost ? 0.95 : 0);
    (this.m.flame as THREE.MeshBasicMaterial).opacity = 0.24 + thrust * 0.28;
    (this.m.flameCore as THREE.MeshBasicMaterial).opacity = 0.32 + thrust * 0.34;
    for (const f of this.flames) {
      const flicker = 0.86 + Math.sin(this.t * 62 + f.outer.id) * 0.08 + Math.random() * 0.1;
      const len = Math.max(0.02, thrust * flicker);
      f.outer.scale.set(f.size, f.size * len, f.size);
      f.outer.position.set(f.exit.x, f.exit.y - 1.8 * f.size * len, f.exit.z);
      f.core.scale.set(f.size * 0.95, f.size * len * 0.78, f.size * 0.95);
      f.core.position.set(f.exit.x, f.exit.y - 1.0 * f.size * len, f.exit.z);
    }
    this.light.intensity = 10 + thrust * 24;

    const sweep = THREE.MathUtils.clamp((s.speed - 60) / 160, 0, 1);
    const targetSpread = s.landed ? 0 : s.boost ? 1.12 : 1 - sweep * 0.18;
    this.spread += (targetSpread - this.spread) * k(3);
    const sp = this.spread;
    const open = Math.min(1, sp);
    for (const w of this.wings) {
      w.pivot.rotation.z = lerp(1.18, 0.46, open);
      const flex = -0.16 * open + s.pitchRate * 0.03 + w.side * s.rollRate * 0.05;
      w.pivot.rotation.y += (flex - w.pivot.rotation.y) * k(5);
      w.upperPivot.rotation.z = lerp(0.45, 0.05, open);
      w.feathers.forEach((f, i) => {
        f.pivot.rotation.z = -(lerp(f.folded, f.open, sp) + Math.sin(this.t * 1.6 + i * 0.5) * 0.012 * open);
      });
    }

    const lean = s.landed ? 0 : -1.35 - sweep * 0.12 + s.pitchRate * 0.06;
    this.body.rotation.x += (lean - this.body.rotation.x) * k(3);
    const bob = s.landed ? 0 : Math.sin(this.t * 1.7) * 0.08;
    this.body.position.y += ((s.landed ? 6.25 : 0) + bob - this.body.position.y) * k(3);
    for (const leg of this.legs) {
      leg.hip.rotation.x += ((s.landed ? 0 : 0.2 + sweep * 0.12) - leg.hip.rotation.x) * k(3);
      leg.hip.rotation.z += ((s.landed ? leg.side * 0.03 : leg.side * 0.08) - leg.hip.rotation.z) * k(3);
      leg.knee.rotation.x += ((s.landed ? -0.04 : -0.46 - sweep * 0.16) - leg.knee.rotation.x) * k(3);
      leg.foot.rotation.x += ((s.landed ? 0 : -0.55) - leg.foot.rotation.x) * k(4);
    }
    for (const arm of this.arms) {
      arm.shoulder.rotation.x += ((s.landed ? 0.05 : 0.12 + sweep * 0.08) - arm.shoulder.rotation.x) * k(3);
      arm.shoulder.rotation.z += ((s.landed ? arm.side * 0.14 : arm.side * 0.28) - arm.shoulder.rotation.z) * k(3);
      arm.elbow.rotation.x += ((s.landed ? 0.15 : 0.25) - arm.elbow.rotation.x) * k(3);
    }

    // Animate the flowing hip ribbons with smooth S-waves.
    const speedFactor = s.landed ? 0.18 : 0.6 + sweep * 0.75 + (s.boost ? 0.45 : 0);
    const waveFreq = s.landed ? 2.2 : 5.5 + sweep * 4.5;
    for (const r of this.ribbons) {
      const pos = r.geo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i <= r.segs; i++) {
        const u = i / r.segs;
        const w = lerp(0.32, 0.15, u);
        const sCurve = Math.sin(u * 6.5 - this.t * waveFreq + r.side * 0.8) * 0.58 * Math.pow(u, 1.1) * speedFactor;
        const out = r.side * (u * (s.landed ? 0.4 : 1.05 + sweep * 0.45)) + sCurve;
        const drop = -u * r.len;
        const flutter =
          Math.cos(u * 7.2 - this.t * waveFreq * 1.1 + r.side * 1.4) * 0.42 * u * speedFactor +
          (s.landed ? 0.25 * u : 0.35 * Math.sin(u * Math.PI) * speedFactor) -
          s.pitchRate * 0.32 * u * u;
        const twist = Math.sin(u * 4.2 - this.t * waveFreq * 0.85 + r.side) * 0.52 * u;
        const wx = Math.cos(twist) * w;
        const wz = Math.sin(twist) * w;
        pos.setXYZ(i * 2, out - wx, drop, flutter - wz);
        pos.setXYZ(i * 2 + 1, out + wx, drop, flutter + wz);
      }
      pos.needsUpdate = true;
      r.geo.computeVertexNormals();
      const nrm = r.geo.getAttribute('normal') as THREE.BufferAttribute;
      for (let i = 0; i < nrm.count; i++) {
        if (nrm.getX(i) ** 2 + nrm.getY(i) ** 2 + nrm.getZ(i) ** 2 < 1e-8) nrm.setXYZ(i, 0, 0, 1);
      }
    }
  }
}
