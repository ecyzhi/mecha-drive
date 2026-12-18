import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * One cross-section of a lofted part, at height y. The outline is a superellipse:
 * `n` = 2 is an ellipse, 3 to 5 a rounded box with crisp but smooth edges.
 */
export interface Section {
  y: number;
  /** Full width (x) and full depth (z). */
  w: number;
  d: number;
  n?: number;
  /** Centre offset. */
  x?: number;
  z?: number;
  /** Scale of the front (−z) and back (+z) halves of the depth. */
  front?: number;
  back?: number;
  /** Pull the middle of the front (or back) forward into a keel: 0 is flat, 0.5 a strong ridge. */
  ridge?: number;
  ridgeBack?: number;
  /** Scale of the outer (+x) half of the width, for parts wider on one side. */
  outer?: number;
  /**
   * For armour plates (plateGeometry): the arc the plate covers, in degrees around the
   * section. 0 is +x (outer), 90 is +z (back), 180 is −x (inner), 270 is −z (front).
   * Varying them between sections shapes the plate's edges.
   */
  a0?: number;
  a1?: number;
}

export interface LoftOpts {
  /** Points around each ring. */
  radial?: number;
  /** Rings per span between sections. */
  steps?: number;
  /** Close the ends with flat caps (crisp edge). Off for ends that already taper to a point. */
  capTop?: boolean;
  capBottom?: boolean;
}

const KEYS = ['y', 'w', 'd', 'n', 'x', 'z', 'front', 'back', 'ridge', 'ridgeBack', 'outer', 'a0', 'a1'] as const;
type Full = Required<Section>;

function full(s: Section): Full {
  return { n: 2.6, x: 0, z: 0, front: 1, back: 1, ridge: 0, ridgeBack: 0, outer: 1, a0: 0, a1: 360, ...s };
}

/** Catmull-Rom through the sections, at parameter u in [0, sections - 1]. */
export function sampleSection(sections: Section[], u: number): Full {
  const S = sections.map(full);
  const last = S.length - 1;
  const i = Math.min(last - 1, Math.max(0, Math.floor(u)));
  const t = Math.min(1, Math.max(0, u - i));
  const p0 = S[Math.max(0, i - 1)];
  const p1 = S[i];
  const p2 = S[Math.min(last, i + 1)];
  const p3 = S[Math.min(last, i + 2)];
  const out = {} as Full;
  const t2 = t * t;
  const t3 = t2 * t;
  for (const k of KEYS) {
    const a = p0[k];
    const b = p1[k];
    const c = p2[k];
    const d = p3[k];
    out[k] = 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
  }
  out.w = Math.max(0.002, out.w);
  out.d = Math.max(0.002, out.d);
  out.n = Math.max(1.2, out.n);
  return out;
}

/** The outline point of a section at angle th (0 is +x, π/2 is +z / back). */
function ring(s: Full, th: number, grow = 0): [number, number] {
  const c = Math.cos(th);
  const sn = Math.sin(th);
  const e = 2 / s.n;
  const ax = Math.sign(c) * Math.pow(Math.abs(c), e);
  const az = Math.sign(sn) * Math.pow(Math.abs(sn), e);
  const hw = (s.w / 2) * (c > 0 ? s.outer : 1) + grow;
  let hd = (s.d / 2) * (sn < 0 ? s.front : s.back) + grow;
  // Keel: deepen the middle of the front or back, falling off toward the sides.
  const k = sn < 0 ? s.ridge : s.ridgeBack;
  if (k) hd *= 1 + k * Math.pow(1 - Math.abs(c), 2);
  return [s.x + ax * hw, s.z + az * hd];
}

/**
 * A smooth part lofted through superellipse sections along +y: limbs, torso, helmet.
 * Normals are smooth all round; caps meet the sides at a crisp edge.
 */
export function loftGeometry(sections: Section[], o: LoftOpts = {}) {
  const M = o.radial ?? 36;
  const steps = o.steps ?? 6;
  const spans = sections.length - 1;
  const R = spans * steps + 1;
  const pos: number[] = [];
  const idx: number[] = [];
  const rings: Full[] = [];
  for (let r = 0; r < R; r++) {
    const s = sampleSection(sections, r / steps);
    rings.push(s);
    for (let j = 0; j < M; j++) {
      const [x, z] = ring(s, (j / M) * Math.PI * 2);
      pos.push(x, s.y, z);
    }
  }
  for (let r = 0; r < R - 1; r++) {
    for (let j = 0; j < M; j++) {
      const a = r * M + j;
      const b = r * M + ((j + 1) % M);
      const c = a + M;
      const d = b + M;
      // Winding so faces point outward for sections running up +y.
      idx.push(a, c, b, b, c, d);
    }
  }
  const cap = (s: Full, up: boolean) => {
    const base = pos.length / 3;
    for (let j = 0; j < M; j++) {
      const [x, z] = ring(s, (j / M) * Math.PI * 2);
      pos.push(x, s.y, z);
    }
    pos.push(s.x, s.y, s.z);
    const c = base + M;
    for (let j = 0; j < M; j++) {
      const a = base + j;
      const b = base + ((j + 1) % M);
      if (up) idx.push(a, c, b);
      else idx.push(a, b, c);
    }
  };
  if (o.capBottom ?? true) cap(rings[0], false);
  if (o.capTop ?? true) cap(rings[R - 1], true);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** The section of a loft (sections running up +y) at height y. */
export function sectionAtY(sections: Section[], y: number): Section {
  let lo = 0;
  let hi = sections.length - 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (sampleSection(sections, mid).y < y) lo = mid;
    else hi = mid;
  }
  return { ...sampleSection(sections, (lo + hi) / 2), y };
}

/**
 * Sections for an armour plate over a loft: the loft's outline at each height in ys, grown by
 * `grow`, covering the arc a0[i]..a1[i] (degrees, see Section.a0).
 */
export function arc(sections: Section[], ys: number[], a0: number[], a1: number[], grow = 0): Section[] {
  return ys.map((y, i) => {
    const s = sectionAtY(sections, y);
    return { ...s, w: s.w + grow * 2, d: s.d + grow * 2, a0: a0[i], a1: a1[i] };
  });
}

/** A loft's sections scaled about their centres (e.g. a dark frame inside the armour). */
export function scaled(sections: Section[], k: number): Section[] {
  return sections.map((s) => ({ ...s, w: s.w * k, d: s.d * k }));
}

/**
 * The z of a lofted part's front (side −1) or back (side +1) surface at height y and offset x.
 * Sections must run up +y. Used to lay trim lines and details onto curved parts.
 */
export function surfaceZ(sections: Section[], y: number, x: number, side: 1 | -1) {
  let lo = 0;
  let hi = sections.length - 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (sampleSection(sections, mid).y < y) lo = mid;
    else hi = mid;
  }
  const s = sampleSection(sections, (lo + hi) / 2);
  const dx = x - s.x;
  const hw = (s.w / 2) * (dx > 0 ? s.outer : 1);
  const ax = Math.min(1, Math.abs(dx) / hw);
  const c = Math.pow(ax, s.n / 2);
  const az = Math.pow(Math.sqrt(Math.max(0, 1 - c * c)), 2 / s.n);
  const k = side < 0 ? s.ridge : s.ridgeBack;
  const hd = (s.d / 2) * (side < 0 ? s.front : s.back) * (1 + k * Math.pow(1 - c, 2));
  return s.z + side * az * hd;
}

/**
 * A band hugging a lofted part between heights: the same outline grown outward by `grow`.
 * Used for gold cuffs and trim lines that follow the surface.
 */
export function bandGeometry(sections: Section[], u0: number, u1: number, grow: number, radial = 36) {
  const pts: Section[] = [];
  const n = 4;
  for (let i = 0; i <= n; i++) {
    const s = sampleSection(sections, u0 + ((u1 - u0) * i) / n);
    pts.push({ ...s, w: s.w + grow * 2, d: s.d + grow * 2 });
  }
  return loftGeometry(pts, { radial, steps: 2 });
}

/**
 * A curved armour plate: the part of a loft between angles a0 and a1 (per section), given a
 * thickness. Outer and inner faces are smooth; the edges are crisp walls, so plates laid over
 * a dark frame read as separate pieces with sharp highlights along their borders.
 */
export function plateGeometry(
  sections: Section[],
  o: { radial?: number; steps?: number; thick?: number; bevel?: number } = {},
) {
  const K0 = o.radial ?? 20;
  const steps = o.steps ?? 6;
  const t = o.thick ?? 0.06;
  // Chamfer width along the surface: the border drops by most of the thickness over this
  // distance, so every plate edge catches a thin highlight like machined armour.
  const bev = o.bevel ?? Math.min(0.05, t * 0.8);
  const spans = sections.length - 1;
  const len = Math.abs(full(sections[spans]).y - full(sections[0]).y) || 1;
  const eu = Math.min(0.2, (bev / len) * spans);
  const us: number[] = [];
  for (let r = 0; r <= spans * steps; r++) us.push(r / steps);
  if (bev > 0) {
    us.splice(1, 0, eu);
    us.splice(us.length - 1, 0, spans - eu);
  }
  const R = us.length;
  const P: THREE.Vector3[][] = [];
  const Q: THREE.Vector3[][] = [];
  for (let r = 0; r < R; r++) {
    const s = sampleSection(sections, us[r]);
    const inner = { ...s, w: Math.max(0.01, s.w - 2 * t), d: Math.max(0.01, s.d - 2 * t) };
    const span = Math.abs(THREE.MathUtils.degToRad(s.a1 - s.a0)) * ((s.w + s.d) / 4) || 1;
    const ek = Math.min(0.2, bev / span);
    const fk: number[] = [];
    for (let k = 0; k <= K0; k++) fk.push(k / K0);
    if (bev > 0) {
      fk.splice(1, 0, ek);
      fk.splice(fk.length - 1, 0, 1 - ek);
    }
    const pr: THREE.Vector3[] = [];
    const qr: THREE.Vector3[] = [];
    for (let k = 0; k < fk.length; k++) {
      const th = THREE.MathUtils.degToRad(s.a0 + (s.a1 - s.a0) * fk[k]);
      const [x, z] = ring(s, th);
      const [xi, zi] = ring(inner, th);
      const edge = bev > 0 && (r === 0 || r === R - 1 || k === 0 || k === fk.length - 1);
      const outer = new THREE.Vector3(x, s.y, z);
      const inn = new THREE.Vector3(xi, s.y, zi);
      pr.push(edge ? outer.lerp(inn, 0.6) : outer);
      qr.push(inn);
    }
    P.push(pr);
    Q.push(qr);
  }
  const K = P[0].length - 1;
  const pos: number[] = [];
  const idx: number[] = [];
  // A grid surface from a 2D array of points; flip reverses the winding.
  const grid = (G: THREE.Vector3[][], flip: boolean) => {
    const base = pos.length / 3;
    const cols = G[0].length;
    for (const row of G) for (const v of row) pos.push(v.x, v.y, v.z);
    for (let r = 0; r < G.length - 1; r++) {
      for (let k = 0; k < cols - 1; k++) {
        const a = base + r * cols + k;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        if (flip) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    }
  };
  grid(P, false);
  grid(Q, true);
  // Walls along an edge: outer points A, inner points B, facing away from the plate along ref.
  const wall = (A: THREE.Vector3[], Bv: THREE.Vector3[], ref: THREE.Vector3) => {
    const base = pos.length / 3;
    for (let i = 0; i < A.length; i++) pos.push(A[i].x, A[i].y, A[i].z, Bv[i].x, Bv[i].y, Bv[i].z);
    const n = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    for (let i = 0; i < A.length - 1; i++) {
      const a = base + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      e1.subVectors(Bv[i], A[i]);
      e2.subVectors(A[i + 1], A[i]);
      n.crossVectors(e1, e2);
      if (n.dot(ref) >= 0) idx.push(a, b, c, b, d, c);
      else idx.push(a, c, b, b, c, d);
    }
  };
  const dir = (a: THREE.Vector3, b: THREE.Vector3) => a.clone().sub(b);
  wall(P[0], Q[0], dir(P[0][K >> 1], P[1][K >> 1]));
  wall(P[R - 1], Q[R - 1], dir(P[R - 1][K >> 1], P[R - 2][K >> 1]));
  const m = R >> 1;
  wall(
    P.map((row) => row[0]),
    Q.map((row) => row[0]),
    dir(P[m][0], P[m][1]),
  );
  wall(
    P.map((row) => row[K]),
    Q.map((row) => row[K]),
    dir(P[m][K], P[m][K - 1]),
  );
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return bev > 0 ? toCreasedNormals(geo, 0.5) : geo;
}
