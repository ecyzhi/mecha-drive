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
  { id: 'ivory', name: 'Ivory Lancer', primary: '#ece6da', secondary: '#b3262e', trim: '#d6a54e', glow: '#4fd8ff', trail: '#ff4a3d' },
  { id: 'midnight', name: 'Midnight Gold', primary: '#2b3346', secondary: '#d6a54e', trim: '#ece6da', glow: '#ff9a3d', trail: '#ffb347' },
  { id: 'jade', name: 'Jade Wind', primary: '#dbe8e2', secondary: '#2f8f7a', trim: '#c4cbd2', glow: '#8cffd8', trail: '#4fffc0' },
  { id: 'ember', name: 'Ember Hawk', primary: '#3b2b2b', secondary: '#ff5a36', trim: '#ffd27a', glow: '#ffb347', trail: '#ff7a2f' },
  { id: 'azure', name: 'Azure Saint', primary: '#f2f4f8', secondary: '#2f6fd6', trim: '#d6a54e', glow: '#7ab8ff', trail: '#5aa0ff' },
];

export interface MechState {
  throttle: number; // 0..1
  boost: boolean;
  speed: number;
  rollRate: number;
  pitchRate: number;
  landed: boolean;
}

/** A procedurally modelled flying mech. Faces -Z, +Y up. */
export class Mech {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  readonly trailAnchors: THREE.Object3D[] = [];
  private readonly mats: Record<'primary' | 'secondary' | 'trim' | 'dark' | 'glow' | 'flame', THREE.Material>;
  private readonly flames: THREE.Mesh[] = [];
  private readonly wings: { group: THREE.Group; side: number; baseZ: number; baseY: number }[] = [];
  private readonly legs: THREE.Group[] = [];
  private readonly arms: THREE.Group[] = [];
  private readonly light: THREE.PointLight;
  private t = 0;

  constructor() {
    const std = (color: string, metal: number, rough: number) =>
      new THREE.MeshStandardMaterial({ color, metalness: metal, roughness: rough });
    this.mats = {
      primary: std('#ece6da', 0.45, 0.32),
      secondary: std('#b3262e', 0.35, 0.38),
      trim: std('#d6a54e', 0.95, 0.25),
      dark: std('#262a33', 0.6, 0.5),
      glow: new THREE.MeshStandardMaterial({ color: '#4fd8ff', emissive: '#4fd8ff', emissiveIntensity: 1.8 }),
      flame: new THREE.MeshBasicMaterial({
        color: '#9fe8ff',
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    };
    this.build();
    this.light = new THREE.PointLight('#7fd8ff', 30, 30, 2);
    this.light.position.set(0, 1.5, 2.5);
    this.root.add(this.light);
  }

  private box(w: number, h: number, d: number, mat: THREE.Material, r = 0.14) {
    const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2)), mat);
    m.castShadow = true;
    return m;
  }

  private build() {
    const { primary, secondary, trim, dark, glow } = this.mats;
    const B = this.body;
    // Lean forward into the flight direction.
    B.rotation.x = -1.3;
    this.root.add(B);

    const pelvis = this.box(2.2, 1.1, 1.4, dark);
    B.add(pelvis);
    const abdomen = this.box(1.5, 1.0, 1.2, dark);
    abdomen.position.y = 0.95;
    B.add(abdomen);
    const chest = this.box(3.0, 2.1, 1.9, primary, 0.3);
    chest.position.y = 2.25;
    B.add(chest);
    const chestPlate = this.box(2.2, 1.1, 0.4, secondary, 0.12);
    chestPlate.position.set(0, 2.45, -0.98);
    B.add(chestPlate);
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), glow);
    core.position.set(0, 2.35, -1.22);
    core.scale.set(1, 1.3, 0.6);
    B.add(core);
    const collar = this.box(1.6, 0.35, 1.3, trim, 0.1);
    collar.position.y = 3.35;
    B.add(collar);

    // Head
    const head = new THREE.Group();
    head.position.y = 3.95;
    B.add(head);
    head.add(this.box(0.95, 0.85, 1.05, primary, 0.2));
    const visor = this.box(0.8, 0.18, 0.1, glow, 0.04);
    visor.position.set(0, 0.05, -0.54);
    head.add(visor);
    const crest = this.box(0.12, 0.5, 0.9, secondary, 0.04);
    crest.position.set(0, 0.6, 0.05);
    head.add(crest);
    for (const s of [-1, 1]) {
      const horn = this.box(0.1, 0.9, 0.14, trim, 0.03);
      horn.position.set(s * 0.32, 0.72, -0.45);
      horn.rotation.z = -s * 0.55;
      horn.rotation.x = -0.25;
      head.add(horn);
    }

    for (const s of [-1, 1]) {
      // Shoulder armour
      const shoulder = this.box(1.5, 1.2, 1.7, secondary, 0.25);
      shoulder.position.set(s * 2.15, 2.85, 0);
      shoulder.rotation.z = s * -0.25;
      B.add(shoulder);
      const shoulderTrim = this.box(1.55, 0.18, 1.75, trim, 0.06);
      shoulderTrim.position.set(s * 2.2, 2.25, 0);
      shoulderTrim.rotation.z = s * -0.25;
      B.add(shoulderTrim);
      // Arm
      const arm = new THREE.Group();
      arm.position.set(s * 2.2, 2.3, 0);
      arm.rotation.set(0.35, 0, s * 0.18);
      B.add(arm);
      const upper = this.box(0.7, 1.7, 0.75, dark);
      upper.position.y = -0.9;
      arm.add(upper);
      const fore = this.box(0.95, 1.9, 1.0, primary, 0.2);
      fore.position.set(0, -2.6, -0.05);
      arm.add(fore);
      const guard = this.box(0.2, 1.5, 0.8, secondary, 0.06);
      guard.position.set(s * 0.55, -2.6, 0);
      arm.add(guard);
      const hand = this.box(0.55, 0.6, 0.6, dark, 0.1);
      hand.position.set(0, -3.8, -0.1);
      arm.add(hand);
      this.arms.push(arm);
      // Leg
      const leg = new THREE.Group();
      leg.position.set(s * 0.75, -0.4, 0);
      leg.rotation.set(0.28, 0, s * 0.06);
      B.add(leg);
      const thigh = this.box(0.95, 2.1, 1.05, dark);
      thigh.position.y = -1.05;
      leg.add(thigh);
      const knee = this.box(0.9, 0.8, 0.5, secondary, 0.1);
      knee.position.set(0, -2.25, -0.55);
      leg.add(knee);
      const shin = this.box(1.1, 2.6, 1.25, primary, 0.25);
      shin.position.set(0, -3.4, 0.05);
      leg.add(shin);
      const calfJet = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.5, 10), dark);
      calfJet.position.set(0, -4.2, 0.6);
      calfJet.rotation.x = 0.5;
      leg.add(calfJet);
      const foot = this.box(0.95, 0.5, 1.7, trim, 0.1);
      foot.position.set(0, -4.85, -0.2);
      leg.add(foot);
      this.legs.push(leg);
    }

    // Backpack with twin thrusters
    const pack = this.box(2.3, 2.5, 1.2, dark, 0.2);
    pack.position.set(0, 2.2, 1.35);
    B.add(pack);
    const packCover = this.box(1.6, 1.8, 0.3, primary, 0.1);
    packCover.position.set(0, 2.4, 2.0);
    B.add(packCover);
    for (const s of [-1, 1]) {
      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.55, 1.4, 14, 1, true), trim);
      nozzle.position.set(s * 0.72, 0.65, 1.55);
      B.add(nozzle);
      const inner = new THREE.Mesh(new THREE.CircleGeometry(0.4, 14), glow);
      inner.rotation.x = Math.PI / 2;
      inner.position.set(s * 0.72, -0.04, 1.55);
      B.add(inner);
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.45, 4, 14, 1, true), this.mats.flame);
      flame.rotation.x = Math.PI; // point down the back
      flame.position.set(s * 0.72, -2.05, 1.55);
      B.add(flame);
      this.flames.push(flame);
    }

    // Wings live in the flight frame (not the leaning body): swept, layered blades.
    const bladeShape = (len: number, chord: number, sweep: number) => {
      const s = new THREE.Shape();
      s.moveTo(0, 0);
      s.lineTo(len * 0.7, sweep * 0.55);
      s.lineTo(len, sweep);
      s.lineTo(len * 0.72, sweep + chord * 0.55);
      s.lineTo(len * 0.1, chord);
      s.lineTo(0, chord * 0.85);
      return s;
    };
    const makeBlade = (len: number, chord: number, sweep: number, mat: THREE.Material) => {
      const geo = new THREE.ExtrudeGeometry(bladeShape(len, chord, sweep), {
        depth: 0.14,
        bevelEnabled: true,
        bevelThickness: 0.05,
        bevelSize: 0.05,
        bevelSegments: 1,
      });
      // Shape is drawn in XY; lay it flat in XZ (X outward, Z backward).
      geo.rotateX(Math.PI / 2);
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      // Glowing leading edge
      const edgeLen = Math.hypot(len, sweep);
      const edge = new THREE.Mesh(new THREE.BoxGeometry(edgeLen, 0.07, 0.09), glow);
      edge.position.set(len / 2, 0.08, sweep / 2 - 0.05);
      edge.rotation.y = -Math.atan2(sweep, len);
      m.add(edge);
      return m;
    };
    for (const s of [-1, 1]) {
      const wing = new THREE.Group();
      wing.position.set(s * 0.95, 2.0, -0.9);
      wing.scale.x = s;
      this.root.add(wing);
      const main = makeBlade(9.5, 1.5, 4.2, primary);
      main.rotation.z = 0.2; // dihedral
      wing.add(main);
      const mid = makeBlade(7.5, 1.1, 5.2, secondary);
      mid.position.set(0.2, -0.35, 0.6);
      mid.rotation.z = 0.02;
      wing.add(mid);
      const low = makeBlade(5.5, 0.9, 5.8, primary);
      low.position.set(0.2, -0.7, 1.2);
      low.rotation.z = -0.16;
      wing.add(low);
      const tip = new THREE.Object3D();
      tip.position.set(9.3, Math.sin(0.2) * 9.3, 4.1);
      wing.add(tip);
      this.trailAnchors.push(tip);
      // Wing root joint
      const joint = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 1.6, 12), trim);
      joint.rotation.z = Math.PI / 2;
      joint.position.set(0.1, -0.3, 0.5);
      wing.add(joint);
      this.wings.push({ group: wing, side: s, baseZ: 0, baseY: 0 });
    }

    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).material !== this.mats.flame) o.castShadow = true;
    });
  }

  setPaint(p: Paint) {
    (this.mats.primary as THREE.MeshStandardMaterial).color.set(p.primary);
    (this.mats.secondary as THREE.MeshStandardMaterial).color.set(p.secondary);
    (this.mats.trim as THREE.MeshStandardMaterial).color.set(p.trim);
    const g = this.mats.glow as THREE.MeshStandardMaterial;
    g.color.set(p.glow);
    g.emissive.set(p.glow);
    (this.mats.flame as THREE.MeshBasicMaterial).color.set(p.glow).lerp(new THREE.Color('#ffffff'), 0.45);
    this.light.color.set(p.glow);
  }

  update(dt: number, s: MechState) {
    this.t += dt;
    const thrust = s.landed ? 0.05 : 0.25 + s.throttle * 0.75 + (s.boost ? 0.9 : 0);
    for (const f of this.flames) {
      const flicker = 0.85 + Math.sin(this.t * 60 + f.id) * 0.08 + Math.random() * 0.1;
      f.scale.set(1, thrust * flicker, 1);
      f.position.y = -0.05 - 2 * thrust * flicker;
      (f.material as THREE.MeshBasicMaterial).opacity = 0.35 + thrust * 0.4;
    }
    this.light.intensity = 10 + thrust * 40;

    // Wings sweep back at speed and flex with roll/pitch.
    const sweep = THREE.MathUtils.clamp((s.speed - 60) / 160, 0, 1);
    for (const w of this.wings) {
      const targetY = -w.side * (0.15 + sweep * 0.35 + (s.boost ? 0.15 : 0));
      const flex = w.side * s.rollRate * 0.08 + s.pitchRate * 0.05;
      w.group.rotation.y += (targetY - w.group.rotation.y) * Math.min(1, dt * 4);
      w.group.rotation.z += (flex - w.group.rotation.z) * Math.min(1, dt * 5);
    }
    // Body pose: upright when landed, leaning into flight otherwise.
    const lean = s.landed ? 0 : -1.3 - sweep * 0.15 + s.pitchRate * 0.06;
    this.body.rotation.x += (lean - this.body.rotation.x) * Math.min(1, dt * 3);
    const bob = s.landed ? 0 : Math.sin(this.t * 1.7) * 0.08;
    this.body.position.y += ((s.landed ? 5.1 : 0) + bob - this.body.position.y) * Math.min(1, dt * 3);
    for (const leg of this.legs) leg.rotation.x += ((s.landed ? 0 : 0.28 + sweep * 0.2) - leg.rotation.x) * Math.min(1, dt * 3);
    for (const arm of this.arms) arm.rotation.x += ((s.landed ? 0.05 : 0.35 + sweep * 0.25) - arm.rotation.x) * Math.min(1, dt * 3);
  }
}
