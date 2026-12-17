import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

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
  { id: 'seraph', name: 'Seraph', primary: '#d9dee7', secondary: '#3a3fae', trim: '#d9a84e', glow: '#5fe3ff', trail: '#6fc8ff' },
  { id: 'ronin', name: 'Verdant Ronin', primary: '#e8ebe7', secondary: '#4c7d98', trim: '#e2782c', glow: '#62ff8f', trail: '#7dffa8' },
  { id: 'ivory', name: 'Ivory Lancer', primary: '#efe9dd', secondary: '#b3262e', trim: '#d6a54e', glow: '#4fd8ff', trail: '#ff5a48' },
  { id: 'midnight', name: 'Midnight Gold', primary: '#2a3144', secondary: '#151a26', trim: '#e2b45a', glow: '#ffae4a', trail: '#ffc46a' },
  { id: 'ember', name: 'Ember Hawk', primary: '#3a2b2b', secondary: '#ff5a36', trim: '#ffd27a', glow: '#ff9a3a', trail: '#ff7a2f' },
];

export interface MechState {
  throttle: number; // 0..1
  boost: boolean;
  speed: number;
  rollRate: number;
  pitchRate: number;
  landed: boolean;
}

type MatKey = 'primary' | 'secondary' | 'trim' | 'frame' | 'glow' | 'blade' | 'flame' | 'membrane';
type P2 = [number, number];

/** A procedurally modelled winged mech. Faces -Z, +Y up. */
export class Mech {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  readonly trailAnchors: THREE.Object3D[] = [];
  private readonly m: Record<MatKey, THREE.Material>;
  private readonly flames: THREE.Mesh[] = [];
  private readonly wings: { group: THREE.Group; side: number; feathers: THREE.Object3D[] }[] = [];
  private readonly legs: THREE.Group[] = [];
  private readonly arms: THREE.Group[] = [];
  private bladeGlow: THREE.Mesh | null = null;
  private readonly light: THREE.PointLight;
  private t = 0;

  constructor() {
    const paint = (color: string) =>
      new THREE.MeshPhysicalMaterial({ color, roughness: 0.32, metalness: 0.15, clearcoat: 0.8, clearcoatRoughness: 0.18 });
    this.m = {
      primary: paint('#eef1f6'),
      secondary: paint('#3a3fae'),
      trim: new THREE.MeshStandardMaterial({ color: '#d9a84e', metalness: 1, roughness: 0.22 }),
      frame: new THREE.MeshStandardMaterial({ color: '#23262e', metalness: 0.75, roughness: 0.42 }),
      glow: new THREE.MeshStandardMaterial({ color: '#5fe3ff', emissive: '#5fe3ff', emissiveIntensity: 1.5 }),
      blade: new THREE.MeshBasicMaterial({ color: '#bff6ff' }),
      flame: new THREE.MeshBasicMaterial({ color: '#9fe8ff', transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }),
      membrane: new THREE.MeshBasicMaterial({
        color: '#5fe3ff',
        transparent: true,
        opacity: 0.1,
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

  private box(w: number, h: number, d: number, mat: MatKey, r = 0.12) {
    const geo = new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2));
    return new THREE.Mesh(geo, this.m[mat]);
  }

  /** An angular armour plate from a 2D outline (x right, y up), extruded along z and centred. */
  private plate(pts: P2[], depth: number, mat: MatKey, bevel = 0.06) {
    const s = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
    const geo = new THREE.ExtrudeGeometry(s, {
      depth,
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 2,
    });
    geo.translate(0, 0, -depth / 2);
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, this.m[mat]);
  }

  private at<T extends THREE.Object3D>(o: T, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): T {
    o.position.set(x, y, z);
    o.rotation.set(rx, ry, rz);
    return o;
  }

  /** A thin glowing strip from a to b (parent-local coordinates). */
  private strip(parent: THREE.Object3D, a: [number, number, number], b: [number, number, number], w = 0.07) {
    const va = new THREE.Vector3(...a);
    const vb = new THREE.Vector3(...b);
    const s = new THREE.Mesh(new THREE.BoxGeometry(w, w, va.distanceTo(vb)), this.m.glow);
    s.position.copy(va).lerp(vb, 0.5);
    s.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), vb.clone().sub(va).normalize());
    parent.add(s);
    return s;
  }

  /* ------------------------------ model ------------------------------ */

  private build() {
    const B = this.body;
    B.rotation.x = -1.35;
    this.root.add(B);
    this.buildTorso(B);
    this.buildHead(B);
    for (const s of [-1, 1]) {
      this.buildArm(B, s);
      this.buildLeg(B, s);
    }
    this.buildBackpack(B);
    for (const s of [-1, 1]) this.buildWing(s);
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.Material;
      mesh.castShadow = mat !== this.m.flame && mat !== this.m.membrane && mat !== this.m.blade;
    });
  }

  private buildTorso(B: THREE.Group) {
    B.add(this.at(this.box(2.0, 1.1, 1.3, 'frame'), 0, 0, 0));
    for (let i = 0; i < 3; i++) B.add(this.at(this.box(1.5 - i * 0.1, 0.32, 1.1, 'frame', 0.08), 0, 0.75 + i * 0.36, 0.05));
    B.add(this.at(this.box(2.6, 1.9, 1.7, 'frame', 0.2), 0, 2.4, 0.1));

    for (const s of [-1, 1]) {
      const pec = this.plate(
        [
          [0, 0],
          [1.35, 0.25],
          [1.45, 1.25],
          [0.55, 1.6],
          [0, 1.4],
        ],
        0.45,
        'primary',
      );
      pec.scale.x = s;
      B.add(this.at(pec, s * 0.08, 1.65, -0.95, 0, -s * 0.28, 0));
      B.add(this.at(this.box(0.7, 0.16, 0.1, 'glow', 0.03), s * 0.75, 2.2, -1.25, 0, -s * 0.28, 0));
      B.add(this.at(this.box(0.55, 0.1, 0.1, 'glow', 0.03), s * 0.7, 2.45, -1.22, 0, -s * 0.28, 0));
    }
    const keel = this.plate(
      [
        [-0.32, 0],
        [0.32, 0],
        [0.42, 1.1],
        [0, 1.5],
        [-0.42, 1.1],
      ],
      0.5,
      'secondary',
    );
    B.add(this.at(keel, 0, 1.45, -1.05));
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.3, 0), this.m.glow);
    core.scale.set(1, 1.4, 0.5);
    B.add(this.at(core, 0, 2.15, -1.36));
    for (const s of [-1, 1]) {
      B.add(this.at(this.box(0.55, 0.5, 0.25, 'primary', 0.06), s * 0.34, 1.0, -0.62, 0.1));
      B.add(this.at(this.box(0.5, 0.4, 0.22, 'primary', 0.06), s * 0.3, 0.55, -0.62, 0.05));
    }
    const front = this.plate(
      [
        [-0.55, 0],
        [0.55, 0],
        [0.4, -1.1],
        [0, -1.35],
        [-0.4, -1.1],
      ],
      0.18,
      'secondary',
    );
    B.add(this.at(front, 0, 0.1, -0.78, -0.15));
    for (const s of [-1, 1]) {
      const side = this.plate(
        [
          [0, 0.2],
          [0.9, 0.1],
          [1.0, -1.2],
          [0.2, -1.4],
        ],
        0.16,
        'primary',
      );
      side.scale.x = s;
      B.add(this.at(side, s * 1.0, 0.25, 0.5, 0, (s * Math.PI) / 2, s * 0.22));
      this.strip(B, [s * 1.3, -0.2, -0.3], [s * 1.45, -0.9, -0.3], 0.06);
    }
    B.add(this.at(this.box(1.6, 1.0, 0.2, 'primary', 0.06), 0, -0.35, 0.78, 0.2));
    B.add(this.at(this.box(1.5, 0.35, 1.2, 'trim', 0.08), 0, 3.42, 0.05));
  }

  private buildHead(B: THREE.Group) {
    const head = new THREE.Group();
    head.position.set(0, 4.0, -0.05);
    B.add(head);
    head.add(this.box(0.9, 0.85, 1.05, 'primary', 0.22));
    head.add(this.at(this.box(0.62, 0.42, 0.2, 'frame', 0.06), 0, -0.12, -0.5));
    for (const s of [-1, 1]) {
      head.add(this.at(this.box(0.26, 0.07, 0.06, 'glow', 0.02), s * 0.16, 0.04, -0.61, 0, 0, s * 0.22));
      const cheek = this.plate(
        [
          [0, 0],
          [0.3, 0.1],
          [0.22, -0.55],
          [0, -0.45],
        ],
        0.12,
        'secondary',
        0.03,
      );
      cheek.scale.x = s;
      head.add(this.at(cheek, s * 0.38, 0.1, -0.3, 0, s * 0.3, 0));
      head.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.16, 14), this.m.trim), s * 0.5, 0.05, 0, 0, 0, Math.PI / 2));
      head.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.1, 12), this.m.glow), s * 0.59, 0.05, 0, 0, (s * Math.PI) / 2, 0));
      const fin = this.plate(
        [
          [0, 0],
          [0.12, 0],
          [1.15, 0.65],
          [1.05, 0.72],
        ],
        0.05,
        'trim',
        0.02,
      );
      fin.scale.x = s;
      head.add(this.at(fin, s * 0.04, 0.28, -0.52, -0.1, 0, 0));
    }
    const crest = this.plate(
      [
        [0, 0],
        [0.9, 0.2],
        [1.3, 0.55],
        [0.2, 0.35],
      ],
      0.07,
      'secondary',
      0.02,
    );
    head.add(this.at(crest, 0, 0.42, 0.4, 0, Math.PI / 2, 0));
    head.add(this.at(new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), this.m.glow), 0, 0.36, -0.55));
  }

  private buildArm(B: THREE.Group, s: number) {
    const sh = new THREE.Group();
    sh.position.set(s * 1.85, 2.85, 0.05);
    B.add(sh);
    sh.add(new THREE.Mesh(new THREE.SphereGeometry(0.55, 14, 10), this.m.frame));
    const pauldron = this.plate(
      [
        [-0.2, 0.7],
        [1.05, 0.85],
        [1.35, 0.1],
        [1.1, -0.85],
        [-0.1, -0.6],
      ],
      1.6,
      'secondary',
      0.1,
    );
    pauldron.scale.x = s;
    sh.add(this.at(pauldron, s * 0.2, 0.1, 0));
    const top = this.plate(
      [
        [-0.1, 0],
        [1.2, 0.15],
        [1.0, 0.55],
        [0.0, 0.45],
      ],
      1.75,
      'primary',
      0.06,
    );
    top.scale.x = s;
    sh.add(this.at(top, s * 0.25, 0.75, 0));
    const spike = this.plate(
      [
        [0, 0],
        [0.25, 0],
        [0.6, 1.1],
        [0.5, 1.15],
      ],
      0.1,
      'trim',
      0.03,
    );
    spike.scale.x = s;
    sh.add(this.at(spike, s * 1.0, 1.05, 0.2, 0, 0, -s * 0.3));
    this.strip(sh, [s * 1.47, -0.4, -0.7], [s * 1.47, 0.2, -0.7]);
    this.strip(sh, [s * 1.47, -0.4, 0.7], [s * 1.47, 0.2, 0.7]);

    const arm = new THREE.Group();
    arm.position.set(s * 2.15, 2.4, 0.05);
    arm.rotation.set(0.35, 0, s * 0.18);
    B.add(arm);
    arm.add(this.at(this.box(0.62, 1.6, 0.66, 'frame', 0.1), 0, -0.85, 0));
    arm.add(this.at(this.box(0.7, 0.7, 0.4, 'primary', 0.08), 0, -0.85, -0.3));
    arm.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.8, 14), this.m.frame), 0, -1.75, 0, 0, 0, Math.PI / 2));
    const fore = this.plate(
      [
        [-0.5, 0],
        [0.5, 0],
        [0.6, -1.7],
        [0.35, -2.1],
        [-0.45, -2.0],
      ],
      0.95,
      'primary',
      0.08,
    );
    arm.add(this.at(fore, 0, -1.9, 0));
    const guard = this.plate(
      [
        [0, 0.1],
        [0.35, 0],
        [0.4, -1.9],
        [0, -1.6],
      ],
      0.9,
      'secondary',
      0.05,
    );
    guard.scale.x = s;
    arm.add(this.at(guard, s * 0.5, -1.95, 0));
    this.strip(arm, [s * 0.68, -2.2, -0.35], [s * 0.68, -3.4, -0.35]);
    const hand = new THREE.Group();
    hand.position.set(0, -4.25, -0.05);
    arm.add(hand);
    hand.add(this.box(0.6, 0.55, 0.55, 'frame', 0.1));
    for (let f = 0; f < 3; f++) hand.add(this.at(this.box(0.14, 0.38, 0.14, 'frame', 0.04), -0.18 + f * 0.18, -0.4, -0.15, 0.4));
    hand.add(this.at(this.box(0.16, 0.32, 0.16, 'frame', 0.04), s * 0.32, -0.2, -0.2, 0.3, 0, -s * 0.4));

    if (s > 0) {
      // Energy blade held in the right hand, trailing behind in flight.
      const sword = new THREE.Group();
      sword.position.set(0, -0.35, -0.2);
      sword.rotation.set(-1.2, 0, 0);
      hand.add(sword);
      sword.add(new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 1.3, 10), this.m.frame));
      sword.add(this.at(this.box(0.9, 0.2, 0.32, 'trim', 0.05), 0, 0.72, 0));
      sword.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.26, 0.4, 10), this.m.secondary), 0, 0.98, 0));
      const blade = this.plate(
        [
          [-0.16, 0],
          [0.16, 0],
          [0.2, 6.5],
          [0, 8.4],
          [-0.2, 6.5],
        ],
        0.06,
        'blade',
        0.03,
      );
      sword.add(this.at(blade, 0, 1.15, 0));
      const halo = this.plate(
        [
          [-0.42, 0],
          [0.42, 0],
          [0.5, 6.4],
          [0, 8.9],
          [-0.5, 6.4],
        ],
        0.3,
        'membrane',
        0,
      );
      sword.add(this.at(halo, 0, 1.0, 0));
      this.bladeGlow = halo;
    }
    this.arms.push(arm);
  }

  private buildLeg(B: THREE.Group, s: number) {
    const leg = new THREE.Group();
    leg.position.set(s * 0.75, -0.45, 0);
    leg.rotation.set(0.3, 0, s * 0.06);
    B.add(leg);
    leg.add(new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 10), this.m.frame));
    leg.add(this.at(this.box(0.85, 2.1, 0.95, 'frame', 0.14), 0, -1.15, 0));
    const thigh = this.plate(
      [
        [-0.55, 0],
        [0.5, 0.1],
        [0.48, -1.8],
        [-0.45, -1.9],
      ],
      0.35,
      'primary',
      0.06,
    );
    leg.add(this.at(thigh, 0, -0.35, -0.5));
    leg.add(this.at(this.box(0.25, 1.6, 0.9, 'secondary', 0.06), s * 0.52, -1.2, 0));
    const knee = this.plate(
      [
        [-0.5, 0.3],
        [0.5, 0.3],
        [0.4, -0.5],
        [0, -0.85],
        [-0.4, -0.5],
      ],
      0.4,
      'secondary',
      0.06,
    );
    leg.add(this.at(knee, 0, -2.25, -0.6));
    leg.add(this.at(new THREE.Mesh(new THREE.OctahedronGeometry(0.12, 0), this.m.glow), 0, -2.3, -0.85));
    const shin = this.plate(
      [
        [-0.6, 0],
        [0.6, 0],
        [0.75, -1.6],
        [0.55, -2.9],
        [-0.55, -2.9],
        [-0.75, -1.6],
      ],
      1.35,
      'primary',
      0.1,
    );
    leg.add(this.at(shin, 0, -2.6, 0.05));
    for (let i = 0; i < 3; i++) leg.add(this.at(this.box(0.5, 0.08, 0.08, 'glow', 0.02), 0, -3.4 - i * 0.28, -0.8));
    const calf = this.plate(
      [
        [-0.5, 0],
        [0.5, 0],
        [0.4, -2.0],
        [-0.4, -2.0],
      ],
      0.6,
      'secondary',
      0.06,
    );
    leg.add(this.at(calf, 0, -2.9, 0.8, 0.12));
    for (const k of [-1, 1]) {
      const jet = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.28, 0.5, 12, 1, true), this.m.trim);
      leg.add(this.at(jet, k * 0.22, -4.95, 1.05, 0.25));
    }
    const foot = this.plate(
      [
        [-0.5, 0],
        [0.5, 0],
        [0.45, -1.7],
        [0, -2.1],
        [-0.45, -1.7],
      ],
      0.5,
      'primary',
      0.06,
    );
    leg.add(this.at(foot, 0, -5.4, 0.55, Math.PI / 2));
    leg.add(this.at(this.box(0.9, 0.3, 0.6, 'trim', 0.06), 0, -5.45, 0.55));
    this.legs.push(leg);
  }

  private buildBackpack(B: THREE.Group) {
    B.add(this.at(this.box(2.2, 2.3, 1.1, 'frame', 0.2), 0, 2.3, 1.25));
    B.add(this.at(this.box(1.5, 1.6, 0.3, 'primary', 0.08), 0, 2.45, 1.85));
    this.strip(B, [-0.5, 1.8, 2.02], [-0.5, 3.1, 2.02]);
    this.strip(B, [0.5, 1.8, 2.02], [0.5, 3.1, 2.02]);
    for (const s of [-1, 1]) {
      const pod = this.plate(
        [
          [-0.45, 0],
          [0.45, 0],
          [0.55, -2.4],
          [-0.55, -2.4],
        ],
        0.9,
        'secondary',
        0.08,
      );
      B.add(this.at(pod, s * 0.85, 3.2, 1.75, 0.1));
      B.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.55, 0.9, 16, 1, true), this.m.trim), s * 0.85, 0.5, 1.95, 0.1));
      B.add(this.at(new THREE.Mesh(new THREE.CircleGeometry(0.4, 16), this.m.glow), s * 0.85, 0.12, 1.92, Math.PI / 2 + 0.1));
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.42, 4, 16, 1, true), this.m.flame);
      flame.rotation.x = Math.PI + 0.1;
      flame.position.set(s * 0.85, -1.9, 1.75);
      B.add(flame);
      this.flames.push(flame);
    }
  }

  /** Wing binder with a fan of angular feather blades. Lives in the flight frame. */
  private buildWing(s: number) {
    const wing = new THREE.Group();
    wing.position.set(s * 0.95, 2.1, -0.6);
    wing.scale.x = s;
    this.root.add(wing);
    const arm = this.plate(
      [
        [0, -0.3],
        [2.6, -0.1],
        [3.0, 0.35],
        [0, 0.3],
      ],
      0.7,
      'secondary',
      0.08,
    );
    wing.add(this.at(arm, 0, 0, 0.6, Math.PI / 2, 0, 0));
    wing.add(this.at(new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.9, 14), this.m.trim), 0.1, 0, 0.6));
    const feathers: THREE.Object3D[] = [];
    const specs = [
      { len: 10.5, chord: 1.15, angle: 0.18 },
      { len: 9.6, chord: 1.0, angle: 0.42 },
      { len: 8.4, chord: 0.95, angle: 0.68 },
      { len: 7.0, chord: 0.85, angle: 0.94 },
      { len: 5.6, chord: 0.75, angle: 1.18 },
    ];
    specs.forEach((f, i) => {
      const pivot = new THREE.Group();
      pivot.position.set(2.6, 0.05 * i, 0.6);
      pivot.rotation.y = -f.angle;
      pivot.rotation.z = 0.5 - i * 0.11; // upper feathers rise in a V, lower ones spread flat
      wing.add(pivot);
      const outline: P2[] = [
        [0, -f.chord * 0.4],
        [f.len * 0.82, -f.chord * 0.45],
        [f.len, 0],
        [f.len * 0.78, f.chord * 0.55],
        [0, f.chord * 0.45],
      ];
      pivot.add(this.at(this.plate(outline, 0.12, i % 2 ? 'secondary' : 'primary', 0.04), 0, 0, 0, Math.PI / 2, 0, 0));
      const inner = this.plate(
        [
          [0.4, -f.chord * 0.15],
          [f.len * 0.75, -f.chord * 0.2],
          [f.len * 0.9, 0],
          [f.len * 0.7, f.chord * 0.25],
          [0.4, f.chord * 0.2],
        ],
        0.16,
        'frame',
        0.02,
      );
      pivot.add(this.at(inner, 0, 0.03, 0, Math.PI / 2, 0, 0));
      // Outline is drawn in XY and laid flat by rotating +90° about X, so its +Y becomes +Z.
      this.strip(pivot, [0.2, 0.1, -f.chord * 0.45], [f.len * 0.82, 0.1, -f.chord * 0.5], 0.05);
      this.strip(pivot, [f.len * 0.82, 0.1, -f.chord * 0.5], [f.len, 0.1, 0], 0.05);
      if (i < specs.length - 1) {
        const mem = new THREE.Mesh(new THREE.PlaneGeometry(f.len * 0.7, f.chord * 2.2), this.m.membrane);
        pivot.add(this.at(mem, f.len * 0.45, 0, f.chord * 1.1, Math.PI / 2, 0, 0));
      }
      if (i === 0) {
        const tip = new THREE.Object3D();
        tip.position.set(f.len, 0, 0);
        pivot.add(tip);
        this.trailAnchors.push(tip);
      }
      feathers.push(pivot);
    });
    this.wings.push({ group: wing, side: s, feathers });
  }

  /* --------------------------- paint & anim -------------------------- */

  setPaint(p: Paint) {
    (this.m.primary as THREE.MeshPhysicalMaterial).color.set(p.primary);
    (this.m.secondary as THREE.MeshPhysicalMaterial).color.set(p.secondary);
    (this.m.trim as THREE.MeshStandardMaterial).color.set(p.trim);
    const g = this.m.glow as THREE.MeshStandardMaterial;
    g.color.set(p.glow);
    g.emissive.set(p.glow);
    (this.m.blade as THREE.MeshBasicMaterial).color.set(p.glow).lerp(new THREE.Color('#ffffff'), 0.65);
    (this.m.membrane as THREE.MeshBasicMaterial).color.set(p.glow);
    (this.m.flame as THREE.MeshBasicMaterial).color.set(p.glow).lerp(new THREE.Color('#ffffff'), 0.45);
    this.light.color.set(p.glow);
  }

  update(dt: number, s: MechState) {
    this.t += dt;
    const k = (r: number) => Math.min(1, dt * r);
    const thrust = s.landed ? 0.05 : 0.25 + s.throttle * 0.75 + (s.boost ? 0.9 : 0);
    for (const f of this.flames) {
      const flicker = 0.85 + Math.sin(this.t * 60 + f.id) * 0.08 + Math.random() * 0.1;
      f.scale.set(1, thrust * flicker, 1);
      f.position.y = 0.1 - 2 * thrust * flicker;
      (f.material as THREE.MeshBasicMaterial).opacity = 0.35 + thrust * 0.4;
    }
    this.light.intensity = 12 + thrust * 40;
    if (this.bladeGlow) this.bladeGlow.scale.set(1 + Math.sin(this.t * 9) * 0.06, 1, 1);

    const sweep = THREE.MathUtils.clamp((s.speed - 60) / 160, 0, 1);
    const spread = s.landed ? 0.55 : s.boost ? 1.15 : 1 - sweep * 0.25;
    for (const w of this.wings) {
      // The wing group is mirrored by scale, but its own rotation is not, so mirror it here.
      const targetY = -w.side * (0.12 + sweep * 0.3);
      const flex = w.side * (s.pitchRate * 0.05 + (s.landed ? 0.5 : 0)) + s.rollRate * 0.06;
      w.group.rotation.y += (targetY - w.group.rotation.y) * k(4);
      w.group.rotation.z += (flex - w.group.rotation.z) * k(5);
      w.feathers.forEach((f, i) => {
        const base = [0.18, 0.42, 0.68, 0.94, 1.18][i];
        const target = -base * spread - Math.sin(this.t * 1.6 + i * 0.5) * 0.015;
        f.rotation.y += (target - f.rotation.y) * k(4);
      });
    }
    const lean = s.landed ? 0 : -1.35 - sweep * 0.12 + s.pitchRate * 0.06;
    this.body.rotation.x += (lean - this.body.rotation.x) * k(3);
    const bob = s.landed ? 0 : Math.sin(this.t * 1.7) * 0.08;
    this.body.position.y += ((s.landed ? 5.8 : 0) + bob - this.body.position.y) * k(3);
    for (const leg of this.legs) leg.rotation.x += ((s.landed ? 0 : 0.3 + sweep * 0.2) - leg.rotation.x) * k(3);
    this.arms.forEach((arm, i) => {
      const target = s.landed ? 0.05 : i === 1 ? 0.55 + sweep * 0.3 : 0.35 + sweep * 0.25;
      arm.rotation.x += (target - arm.rotation.x) * k(3);
    });
  }
}
