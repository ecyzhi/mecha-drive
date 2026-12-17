import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/* ------------------------------------------------------------------ */
/* The Cloud Temple: two marble-railed terraces on the summit's south */
/* rim, a two-storey main hall with red tiled roofs, and side halls.  */
/* Local frame: the front faces -z; the group is turned to face south.*/
/* ------------------------------------------------------------------ */

/** Adds per-pixel block coursing to a stone material (retaining walls, podiums). */
function blockStone(color: string, block: [number, number]) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.9 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBPos;\nvarying vec3 vBN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvBN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vBPos;
varying vec3 vBN;
float bHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  {
    vec3 an = abs(vBN);
    vec2 uv = an.x > an.z ? vBPos.zy : vBPos.xy;
    if (an.y > 0.7) uv = vBPos.xz;
    vec2 g = uv / vec2(${block[0].toFixed(2)}, ${block[1].toFixed(2)});
    g.x += floor(g.y) * 0.5;
    vec2 c = floor(g);
    vec2 f = abs(fract(g) - 0.5);
    vec2 fw = fwidth(g);
    float mortar = 1.0 - smoothstep(0.44 - fw.x, 0.47, max(f.x * 1.0, 0.0)) * (1.0 - smoothstep(0.44 - fw.y, 0.47, f.y));
    mortar = max(smoothstep(0.45, 0.49, f.x), smoothstep(0.42, 0.48, f.y));
    mortar *= 1.0 - smoothstep(0.15, 0.4, max(fw.x, fw.y));
    float tint = 0.86 + 0.22 * bHash(c);
    float grime = smoothstep(-30.0, 10.0, vBPos.y - 600.0);
    diffuseColor.rgb *= tint * (1.0 - mortar * 0.45) * mix(0.75, 1.0, grime);
  }`,
      );
  };
  return m;
}

/** Glowing lattice screens for the hall walls. */
function latticeTexture() {
  const n = 64;
  const d = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const bar = x % 8 < 2 || y % 8 < 2 || x < 4 || x > n - 5 || y < 4 || y > n - 5;
      const i = (y * n + x) * 4;
      if (bar) {
        d[i] = 118;
        d[i + 1] = 34;
        d[i + 2] = 26;
      } else {
        d[i] = 246;
        d[i + 1] = 214;
        d[i + 2] = 160;
      }
      d[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(d, n, n);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

const lattice = latticeTexture();
const M = {
  marble: new THREE.MeshStandardMaterial({ color: '#ece7dc', roughness: 0.55 }),
  wall: blockStone('#b8ab95', [2.6, 1.15]),
  paving: blockStone('#c8b89a', [3.2, 3.2]),
  red: new THREE.MeshStandardMaterial({ color: '#a02c20', roughness: 0.55 }),
  redDark: new THREE.MeshStandardMaterial({ color: '#5e1f18', roughness: 0.7 }),
  glaze: new THREE.MeshStandardMaterial({ color: '#3e7a5a', roughness: 0.4 }),
  teal: new THREE.MeshStandardMaterial({ color: '#2f7468', roughness: 0.6 }),
  tile: new THREE.MeshStandardMaterial({ color: '#9c4630', roughness: 0.5, metalness: 0.05 }),
  roofUnder: new THREE.MeshStandardMaterial({ color: '#3b2a24', roughness: 0.85, side: THREE.BackSide }),
  gold: new THREE.MeshStandardMaterial({ color: '#d4a24a', roughness: 0.3, metalness: 0.9 }),
  bronze: new THREE.MeshStandardMaterial({ color: '#6a5030', roughness: 0.45, metalness: 0.8 }),
  lantern: new THREE.MeshStandardMaterial({ color: '#ff4a2a', emissive: '#ff3a1a', emissiveIntensity: 1.6 }),
};

// Rounded tile ribs running down the slope, and darker courses across it.
M.tile.onBeforeCompile = (sh) => {
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec2 aRib;\nvarying vec2 vRib;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRib = aRib;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vRib;').replace(
    '#include <color_fragment>',
    `#include <color_fragment>
  {
    float r = fract(vRib.x / 0.95);
    float fw = fwidth(vRib.x / 0.95);
    float rib = smoothstep(0.0, 0.25 + fw, r) * smoothstep(0.62 + fw, 0.38, r);
    float course = smoothstep(0.86, 0.98, fract(vRib.y / 0.7));
    float fade = 1.0 - smoothstep(0.12, 0.45, fw);
    diffuseColor.rgb *= mix(1.0, (0.7 + 0.42 * rib) * (1.0 - course * 0.25), fade);
  }`,
  );
};

/** A hipped roof with a concave sweep and upturned corners, a teal fascia and a ridge. */
function roof(w: number, d: number, h: number, overhang: number): THREE.Group {
  const g = new THREE.Group();
  const W = w + overhang * 2;
  const D = d + overhang * 2;
  const ridgeHalf = Math.max(0, (W - D) / 2) * 0.85;
  const heightAt = (x: number, z: number) => {
    const dx = Math.max(0, Math.abs(x) - ridgeHalf) / (W / 2 - ridgeHalf);
    const dz = Math.abs(z) / (D / 2);
    const t = Math.min(1, Math.max(dx, dz));
    const corner = Math.pow(Math.min(dx, dz), 2.6) * h * 0.42;
    return { y: h * Math.pow(1 - t, 1.75) + corner, dx, dz, t };
  };
  const seg = 28;
  const geo = new THREE.PlaneGeometry(W, D, seg, seg).rotateX(-Math.PI / 2);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const rib = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    const r = heightAt(x, z);
    p.setY(i, r.y);
    // Ribs run down the slope: across x on the long faces, across z on the hip ends.
    rib[i * 2] = r.dx > r.dz ? z : x;
    rib[i * 2 + 1] = r.t * Math.max(W, D) * 0.5;
  }
  geo.setAttribute('aRib', new THREE.BufferAttribute(rib, 2));
  geo.computeVertexNormals();
  g.add(new THREE.Mesh(geo, M.tile));
  const under = new THREE.Mesh(geo, M.roofUnder);
  under.position.y = -0.5;
  g.add(under);

  // Teal fascia board following the eave line.
  const loop: THREE.Vector3[] = [];
  const n = 40;
  const edge = (x: number, z: number) => loop.push(new THREE.Vector3(x, heightAt(x, z).y, z));
  for (let i = 0; i < n; i++) edge(-W / 2 + (W * i) / n, -D / 2);
  for (let i = 0; i < n; i++) edge(W / 2, -D / 2 + (D * i) / n);
  for (let i = 0; i < n; i++) edge(W / 2 - (W * i) / n, D / 2);
  for (let i = 0; i < n; i++) edge(-W / 2, D / 2 - (D * i) / n);
  const fp: number[] = [];
  const idx: number[] = [];
  loop.forEach((v, i) => {
    fp.push(v.x * 1.003, v.y + 0.15, v.z * 1.003, v.x * 1.003, v.y - 0.9, v.z * 1.003);
    const j = (i + 1) % loop.length;
    idx.push(i * 2, i * 2 + 1, j * 2, j * 2, i * 2 + 1, j * 2 + 1);
  });
  const fgeo = new THREE.BufferGeometry();
  fgeo.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3));
  fgeo.setIndex(idx);
  fgeo.computeVertexNormals();
  g.add(new THREE.Mesh(fgeo, new THREE.MeshStandardMaterial({ color: '#2f7468', roughness: 0.6, side: THREE.DoubleSide })));

  // Ridge with end ornaments, and ridges down each hip.
  const ridge = new THREE.Mesh(new THREE.BoxGeometry(ridgeHalf * 2 + 1.6, 1.3, 1.1), M.glaze);
  ridge.position.y = h + 0.5;
  g.add(ridge);
  for (const s of [-1, 1]) {
    const orn = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1.8, 6), M.gold);
    orn.position.set(s * (ridgeHalf + 0.8), h + 2.2, 0);
    orn.rotation.z = -s * 0.25;
    g.add(orn);
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const a = new THREE.Vector3(sx * ridgeHalf, h + 0.3, 0);
      const b = new THREE.Vector3(sx * W * 0.5, heightAt(W * 0.5, D * 0.5).y + 0.4, sz * D * 0.5);
      // Bow the hip ridge to follow the concave sweep.
      const mid = a.clone().lerp(b, 0.5);
      mid.y = heightAt(mid.x, mid.z).y + 0.4;
      const curve = new THREE.QuadraticBezierCurve3(a, mid.clone().multiplyScalar(2).sub(a.clone().lerp(b, 0.5)), b);
      g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.45, 6), M.glaze));
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.25, 1.0, 6), M.gold);
      tip.position.copy(b).add(new THREE.Vector3(sx * 0.4, 0.8, sz * 0.4));
      tip.rotation.set(sz * 0.6, 0, -sx * 0.6);
      g.add(tip);
    }
  }
  return g;
}

/** Collects marble balustrade pieces; build() turns them into a few instanced meshes. */
class Balustrade {
  private readonly posts: THREE.Matrix4[] = [];
  private readonly spans: THREE.Matrix4[] = [];
  private readonly rails: THREE.Matrix4[] = [];

  /** A straight run from a to b (local coordinates on the floor). */
  run(a: THREE.Vector3, b: THREE.Vector3, step = 2.2) {
    const len = a.distanceTo(b);
    const n = Math.max(1, Math.round(len / step));
    const yaw = Math.atan2(b.x - a.x, b.z - a.z) + Math.PI / 2;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    for (let i = 0; i <= n; i++) {
      const p = a.clone().lerp(b, i / n);
      this.posts.push(new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1)));
      if (i < n) {
        const m = a.clone().lerp(b, (i + 0.5) / n);
        this.spans.push(new THREE.Matrix4().compose(m, q, new THREE.Vector3(len / n, 1, 1)));
      }
    }
    const mid = a.clone().lerp(b, 0.5);
    this.rails.push(new THREE.Matrix4().compose(mid, q, new THREE.Vector3(len, 1, 1)));
  }

  /** A closed rectangle, with optional gaps (as [side, centre offset, width]). */
  rect(cx: number, cz: number, w: number, d: number, y: number, gaps: [number, number, number][] = []) {
    const c = [
      [-w / 2, -d / 2],
      [w / 2, -d / 2],
      [w / 2, d / 2],
      [-w / 2, d / 2],
    ];
    for (let s = 0; s < 4; s++) {
      const a = new THREE.Vector3(cx + c[s][0], y, cz + c[s][1]);
      const b = new THREE.Vector3(cx + c[(s + 1) % 4][0], y, cz + c[(s + 1) % 4][1]);
      const gap = gaps.find((g) => g[0] === s);
      if (!gap) {
        this.run(a, b);
        continue;
      }
      const len = a.distanceTo(b);
      const t0 = 0.5 + (gap[1] - gap[2] / 2) / len;
      const t1 = 0.5 + (gap[1] + gap[2] / 2) / len;
      this.run(a, a.clone().lerp(b, t0));
      this.run(a.clone().lerp(b, t1), b);
    }
  }

  build(): THREE.Group {
    const g = new THREE.Group();
    const post = mergeGeometries([new THREE.BoxGeometry(0.42, 1.5, 0.42).translate(0, 0.75, 0), new THREE.SphereGeometry(0.3, 8, 6).translate(0, 1.72, 0)]);
    const span = new THREE.BoxGeometry(1, 0.7, 0.16).translate(0, 0.55, 0);
    const rail = new THREE.BoxGeometry(1, 0.2, 0.3).translate(0, 1.18, 0);
    for (const [geo, list] of [
      [post, this.posts],
      [span, this.spans],
      [rail, this.rails],
    ] as const) {
      const im = new THREE.InstancedMesh(geo, M.marble, list.length);
      list.forEach((m, i) => im.setMatrixAt(i, m));
      im.castShadow = true;
      im.receiveShadow = true;
      g.add(im);
    }
    return g;
  }
}

/** Red columns round a rectangle. */
function columns(g: THREE.Group, w: number, d: number, y: number, h: number, r: number, step = 4.6) {
  const pts: THREE.Vector3[] = [];
  const nx = Math.max(2, Math.round(w / step));
  const nz = Math.max(1, Math.round(d / step));
  for (let i = 0; i <= nx; i++) for (const s of [-1, 1]) pts.push(new THREE.Vector3(-w / 2 + (w * i) / nx, 0, (s * d) / 2));
  for (let j = 1; j < nz; j++) for (const s of [-1, 1]) pts.push(new THREE.Vector3((s * w) / 2, 0, -d / 2 + (d * j) / nz));
  const im = new THREE.InstancedMesh(new THREE.CylinderGeometry(r, r * 1.1, h, 10).translate(0, h / 2, 0), M.red, pts.length);
  const m = new THREE.Matrix4();
  pts.forEach((p, i) => im.setMatrixAt(i, m.makeTranslation(p.x, y, p.z)));
  g.add(im);
}

/** Lattice-screened walls on a rectangle. */
function screens(g: THREE.Group, w: number, d: number, y: number, h: number) {
  const mat = (len: number) => {
    const t = lattice.clone();
    t.repeat.set(Math.round(len / 2.2), Math.round(h / 2.2));
    t.needsUpdate = true;
    return new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: '#ffa860', emissiveIntensity: 0.28, roughness: 0.8 });
  };
  const mw = mat(w);
  const md = mat(d);
  const core = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [md, md, M.redDark, M.redDark, mw, mw]);
  core.position.y = y + h / 2;
  g.add(core);
}

/** A hall: marble podium, red columns, lattice walls, teal brackets and a tiled roof; optionally a second storey. */
function hall(w: number, d: number, colH: number, storeys: 1 | 2): THREE.Group {
  const g = new THREE.Group();
  const pod = new THREE.Mesh(new THREE.BoxGeometry(w + 7, 1.6, d + 7), M.wall);
  pod.position.y = 0.8;
  g.add(pod);
  const podTop = new THREE.Mesh(new THREE.BoxGeometry(w + 7.4, 0.3, d + 7.4), M.marble);
  podTop.position.y = 1.65;
  g.add(podTop);
  // Front steps.
  for (let i = 0; i < 3; i++) {
    const st = new THREE.Mesh(new THREE.BoxGeometry(w * 0.4, 0.55, 1.1), M.marble);
    st.position.set(0, 0.28 + i * 0.55 - 0.1, -(d + 7) / 2 - 3.1 + i * 1.1);
    g.add(st);
  }
  const base = 1.8;
  columns(g, w, d, base, colH, 0.6);
  screens(g, w - 3.2, d - 3.2, base, colH);
  const beam = new THREE.Mesh(new THREE.BoxGeometry(w + 1.2, 1.1, d + 1.2), M.red);
  beam.position.y = base + colH + 0.55;
  g.add(beam);
  const brackets = new THREE.Mesh(new THREE.BoxGeometry(w + 3, 1.5, d + 3), M.teal);
  brackets.position.y = base + colH + 1.8;
  g.add(brackets);
  const r1 = roof(w + 2, d + 2, Math.min(w, d) * 0.3, 4.5);
  r1.position.y = base + colH + 2.5;
  g.add(r1);
  let top = r1.position.y + Math.min(w, d) * 0.3;

  if (storeys === 2) {
    const uw = w * 0.68;
    const ud = d * 0.66;
    const uh = colH * 0.72;
    const floorY = r1.position.y + Math.min(w, d) * 0.3 * 0.42;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(uw + 4, 0.8, ud + 4), M.redDark);
    deck.position.y = floorY;
    g.add(deck);
    // Red balcony railing.
    for (const [lw, ld, rot] of [
      [uw + 4, (ud + 4) / 2, 0],
      [ud + 4, (uw + 4) / 2, Math.PI / 2],
    ] as const) {
      for (const s of [-1, 1]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(lw, 0.25, 0.25), M.red);
        rail.position.set(rot ? s * ld : 0, floorY + 1.4, rot ? 0 : s * ld);
        rail.rotation.y = rot;
        g.add(rail);
        const lowRail = rail.clone();
        lowRail.position.y = floorY + 0.7;
        g.add(lowRail);
      }
    }
    columns(g, uw, ud, floorY + 0.4, uh, 0.45, 4.2);
    screens(g, uw - 2.4, ud - 2.4, floorY + 0.4, uh);
    const ub = new THREE.Mesh(new THREE.BoxGeometry(uw + 2.4, 1.3, ud + 2.4), M.teal);
    ub.position.y = floorY + 0.4 + uh + 0.8;
    g.add(ub);
    const rh = Math.min(uw, ud) * 0.42;
    const r2 = roof(uw + 1.5, ud + 1.5, rh, 4.2);
    r2.position.y = floorY + 0.4 + uh + 1.4;
    g.add(r2);
    top = r2.position.y + rh;
  }
  // Gold finial.
  const fin = new THREE.Mesh(
    new THREE.LatheGeometry(
      [
        [0, 0],
        [1.0, 0.2],
        [0.5, 1.2],
        [0.9, 1.8],
        [0.25, 3.0],
        [0.45, 3.6],
        [0, 5.5],
      ].map(([x, y]) => new THREE.Vector2(x, y)),
      10,
    ),
    M.gold,
  );
  fin.position.y = top + 0.6;
  g.add(fin);
  // Red lanterns under the front eave.
  for (let i = 0; i < 4; i++) {
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.75, 12, 8), M.lantern);
    l.scale.y = 1.25;
    l.position.set(-w * 0.38 + (i / 3) * w * 0.76, base + colH - 0.6, -d / 2 - 2.2);
    g.add(l);
  }
  return g;
}

export interface Temple {
  group: THREE.Group;
  /** Courtyard tree spots in temple-local coordinates. */
  trees: THREE.Vector3[];
  /** Local z of the back of the complex (the front edge is at -front). */
  depth: number;
}

/**
 * The temple complex. Origin at the summit centre; `front` is how far the front terrace edge
 * sits from it (just past the rim, so the retaining wall shows on the cliff).
 */
export function createTemple(front: number): Temple {
  const g = new THREE.Group();
  const rails = new Balustrade();
  const F = front;

  // Lower terrace: a block-stone retaining wall dropping down the cliff face.
  const lw = 124;
  const ld = 58;
  const lz = -F + ld / 2;
  // Battered: wider at the foot, which sinks into the cliff.
  const lower = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.12, 32, 4, 1).rotateY(Math.PI / 4).scale(lw / Math.SQRT2, 1, ld / Math.SQRT2), M.wall);
  lower.position.set(0, -16, lz);
  g.add(lower);
  const pave1 = new THREE.Mesh(new THREE.BoxGeometry(lw, 0.4, ld), M.paving);
  pave1.position.set(0, 0.2, lz);
  g.add(pave1);
  const coping1 = new THREE.Mesh(new THREE.BoxGeometry(lw + 1, 0.7, ld + 1), M.marble);
  coping1.position.set(0, -0.2, lz);
  g.add(coping1);
  rails.rect(0, lz, lw - 1, ld - 1, 0.4, [[2, 0, 18]]);

  // Upper terrace, 7 m higher, with a central stair.
  const uw = 104;
  const ud = 58;
  const uz = -F + ld + ud / 2;
  const upper = new THREE.Mesh(new THREE.BoxGeometry(uw, 30, ud), M.wall);
  upper.position.set(0, 7 - 15, uz);
  g.add(upper);
  const pave2 = new THREE.Mesh(new THREE.BoxGeometry(uw, 0.4, ud), M.paving);
  pave2.position.set(0, 7.2, uz);
  g.add(pave2);
  const coping2 = new THREE.Mesh(new THREE.BoxGeometry(uw + 1, 0.7, ud + 1), M.marble);
  coping2.position.set(0, 6.8, uz);
  g.add(coping2);
  rails.rect(0, uz, uw - 1, ud - 1, 7.4, [[0, 0, 18]]);
  const steps = 14;
  for (let i = 0; i < steps; i++) {
    const st = new THREE.Mesh(new THREE.BoxGeometry(16, 0.5, 1.2), M.marble);
    st.position.set(0, 0.45 + i * 0.5, -F + ld - steps * 1.2 + i * 1.2 + 0.6);
    g.add(st);
  }
  for (const s of [-1, 1]) {
    rails.run(new THREE.Vector3(s * 8.5, 0.4, -F + ld - steps * 1.2), new THREE.Vector3(s * 8.5, 7.4, -F + ld));
    const cheek = new THREE.Mesh(new THREE.BoxGeometry(1.2, 7.4, steps * 1.2), M.marble);
    cheek.position.set(s * 8.6, 3.7, -F + ld - (steps * 1.2) / 2);
    g.add(cheek);
  }

  // Main two-storey hall on the upper terrace, side halls facing the lower courtyard.
  const main = hall(56, 34, 10, 2);
  main.position.set(0, 7.4, uz + 4);
  g.add(main);
  for (const s of [-1, 1]) {
    const side = hall(28, 16, 7, 1);
    side.position.set(s * 46, 0.4, lz + 10);
    side.rotation.y = (s * Math.PI) / 2;
    g.add(side);
    // Corner pavilions on the front of the lower terrace.
    const pav = hall(10, 10, 5, 1);
    pav.position.set(s * 50, 0.4, -F + 9);
    g.add(pav);
  }

  // Bronze incense burner in the courtyard.
  const burner = new THREE.Mesh(
    new THREE.LatheGeometry(
      [
        [0, 0],
        [2.2, 0],
        [2.4, 0.6],
        [1.6, 1.2],
        [2.2, 2.6],
        [2.0, 3.4],
        [1.0, 3.6],
        [1.6, 4.6],
        [0.4, 5.6],
        [0, 6.4],
      ].map(([x, y]) => new THREE.Vector2(x, y)),
      12,
    ),
    M.bronze,
  );
  burner.position.set(0, 0.4, lz - 6);
  g.add(burner);

  g.add(rails.build());
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = m.material !== M.lantern;
      m.receiveShadow = true;
    }
  });

  const trees = [
    new THREE.Vector3(-20, 0.4, lz - 14),
    new THREE.Vector3(19, 0.4, lz - 17),
    new THREE.Vector3(-22, 0.4, lz + 12),
    new THREE.Vector3(23, 0.4, lz + 14),
    new THREE.Vector3(-43, 7.4, uz + 12),
    new THREE.Vector3(44, 7.4, uz + 6),
  ];
  return { group: g, trees, depth: -F + ld + ud };
}
