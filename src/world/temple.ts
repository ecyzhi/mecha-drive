import * as THREE from 'three';

const marble = new THREE.MeshStandardMaterial({ color: '#f0e9da', roughness: 0.58, metalness: 0.04 });
const marbleEdge = new THREE.MeshStandardMaterial({ color: '#cfc3ac', roughness: 0.7 });
const graniteBase = new THREE.MeshStandardMaterial({ color: '#8e8577', roughness: 0.92 });
const lacquer = new THREE.MeshStandardMaterial({ color: '#b3261e', roughness: 0.4, metalness: 0.05 });
const wallMat = new THREE.MeshStandardMaterial({ color: '#7d241c', roughness: 0.62 });
const woodDark = new THREE.MeshStandardMaterial({ color: '#3c1e18', roughness: 0.75 });
const beamGreen = new THREE.MeshStandardMaterial({ color: '#1f7461', roughness: 0.45, metalness: 0.25 });
const beamBlue = new THREE.MeshStandardMaterial({ color: '#264b82', roughness: 0.45, metalness: 0.25 });
const gold = new THREE.MeshStandardMaterial({ color: '#e7b34d', roughness: 0.24, metalness: 0.95 });
const lanternMat = new THREE.MeshStandardMaterial({ color: '#ff5a3a', emissive: '#ff3a12', emissiveIntensity: 2.6 });
const windowMat = new THREE.MeshStandardMaterial({ color: '#ffd28a', emissive: '#ff9a3c', emissiveIntensity: 1.0 });
const bannerMat = new THREE.MeshStandardMaterial({ color: '#b3261e', roughness: 0.7, side: THREE.DoubleSide });
const roofUnder = new THREE.MeshStandardMaterial({ color: '#2f1a16', roughness: 0.8, side: THREE.BackSide });

/** Glazed imperial roof tiles: golden-orange with raised vertical ribs and tile rows. */
function makeTileMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: '#d6802b', roughness: 0.3, metalness: 0.45, flatShading: true });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vRoofUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoofUv = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vRoofUv;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  float rib = smoothstep(0.34, 0.5, abs(fract(vRoofUv.x * 64.0) - 0.5));
  float row = smoothstep(0.4, 0.5, abs(fract(vRoofUv.y * 15.0) - 0.5));
  diffuseColor.rgb *= 1.0 - 0.34 * (1.0 - rib) - 0.12 * (1.0 - row);`,
      );
  };
  return mat;
}
const tile = makeTileMaterial();
const tileEdge = new THREE.MeshStandardMaterial({ color: '#2c8a63', roughness: 0.4, metalness: 0.35, flatShading: true });

function shadow<T extends THREE.Object3D>(o: T): T {
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  return o;
}

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh {
  return new THREE.Mesh(geo, mat);
}

/** A hanging red lantern with gold caps. */
function lantern(x: number, y: number, z: number, s = 1): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.scale.setScalar(s);
  const body = mesh(new THREE.SphereGeometry(0.72, 10, 8), lanternMat);
  body.scale.y = 1.22;
  g.add(body);
  const capT = mesh(new THREE.CylinderGeometry(0.34, 0.42, 0.22, 8), gold);
  capT.position.y = 0.92;
  const capB = mesh(new THREE.CylinderGeometry(0.42, 0.3, 0.22, 8), gold);
  capB.position.y = -0.92;
  const cord = mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.4, 4), woodDark);
  cord.position.y = 1.7;
  const tassel = mesh(new THREE.ConeGeometry(0.14, 0.9, 5), gold);
  tassel.position.y = -1.5;
  g.add(capT, capB, cord, tassel);
  return g;
}

interface RoofInfo {
  group: THREE.Group;
  /** Height of the ridge top above the roof group origin. */
  ridgeY: number;
}

/** A glazed hipped roof with upturned eaves, green tile trim, hip ridges and gold finials. */
function roof(w: number, d: number, h: number, overhang: number): RoofInfo {
  const g = new THREE.Group();
  const W = w + overhang * 2;
  const D = d + overhang * 2;
  const segX = Math.max(12, Math.round(W / 2.2));
  const segZ = Math.max(10, Math.round(D / 2.2));
  const geo = new THREE.PlaneGeometry(W, D, segX, segZ).rotateX(-Math.PI / 2);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const ridgeHalf = Math.max(0, (W - D) / 2) * 0.86;
  const spanX = Math.max(0.001, W / 2 - ridgeHalf);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    const dx = Math.max(0, Math.abs(x) - ridgeHalf) / spanX;
    const dz = Math.abs(z) / (D / 2);
    const t = Math.min(1, Math.max(dx, dz)); // 0 at ridge, 1 at eave
    const corner = Math.pow(Math.min(dx, dz), 2.6) * h * 0.55; // corners sweep up
    p.setY(i, h * Math.pow(1 - t, 1.55) + corner + Math.pow(t, 6) * h * 0.05);
  }
  geo.computeVertexNormals();
  g.add(mesh(geo, tile));
  const under = mesh(geo, roofUnder);
  under.position.y = -0.35;
  g.add(under);
  // Dark soffit and green eave band around the perimeter.
  const soffit = mesh(new THREE.BoxGeometry(W * 0.86, 0.9, D * 0.86), woodDark);
  soffit.position.y = -0.4;
  g.add(soffit);
  for (const sz of [-1, 1]) {
    const eave = mesh(new THREE.BoxGeometry(W - 1.0, 0.75, 1.1), tileEdge);
    eave.position.set(0, 0.32, sz * (D / 2 - 0.6));
    g.add(eave);
  }
  for (const sx of [-1, 1]) {
    const eave = mesh(new THREE.BoxGeometry(1.1, 0.75, D - 1.2), tileEdge);
    eave.position.set(sx * (W / 2 - 0.6), 0.32, 0);
    g.add(eave);
  }
  // Upturned eave horns at the four corners.
  const cornerY = h * 0.55 + 0.6;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const horn = mesh(new THREE.ConeGeometry(0.42, 2.6, 5), gold);
      horn.position.set(sx * (W / 2 - 0.3), cornerY + 0.9, sz * (D / 2 - 0.3));
      horn.rotation.z = -sx * 0.6;
      horn.rotation.x = sz * 0.6;
      g.add(horn);
    }
  }
  // Hip ridges running from the ends of the main ridge to the four corners.
  const ridgeY = h + 0.55;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k <= 6; k++) {
        const u = k / 6;
        const x = sx * (ridgeHalf + (W / 2 - ridgeHalf) * u);
        const z = sz * (D / 2) * u;
        const dx = Math.max(0, Math.abs(x) - ridgeHalf) / spanX;
        const t = Math.min(1, Math.max(dx, u));
        const y = h * Math.pow(1 - t, 1.55) + Math.pow(Math.min(dx, u), 2.6) * h * 0.55 + 0.5;
        pts.push(new THREE.Vector3(x, y, z));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      g.add(mesh(new THREE.TubeGeometry(curve, 8, 0.42, 5, false), tileEdge));
    }
  }
  // Main ridge with gold end ornaments and a central finial.
  if (ridgeHalf > 0.4) {
    const ridge = mesh(new THREE.BoxGeometry(ridgeHalf * 2 + 1.6, 1.3, 1.1), tileEdge);
    ridge.position.y = ridgeY;
    g.add(ridge);
    for (const s of [-1, 1]) {
      const fin = mesh(new THREE.ConeGeometry(0.72, 2.8, 6), gold);
      fin.position.set(s * (ridgeHalf + 0.7), ridgeY + 1.7, 0);
      g.add(fin);
    }
    const crest = mesh(new THREE.SphereGeometry(0.85, 10, 8), gold);
    crest.position.set(0, ridgeY + 1.5, 0);
    crest.scale.y = 1.3;
    g.add(crest);
    const spike = mesh(new THREE.ConeGeometry(0.34, 2.4, 6), gold);
    spike.position.set(0, ridgeY + 3.2, 0);
    g.add(spike);
  } else {
    // Square (pyramid) roof: a single gold finial.
    const base = mesh(new THREE.CylinderGeometry(0.9, 1.15, 1.1, 8), gold);
    base.position.y = ridgeY + 0.2;
    g.add(base);
    const orb = mesh(new THREE.SphereGeometry(0.85, 10, 8), gold);
    orb.position.y = ridgeY + 1.7;
    g.add(orb);
    const spike = mesh(new THREE.ConeGeometry(0.34, 2.6, 6), gold);
    spike.position.y = ridgeY + 3.4;
    g.add(spike);
  }
  return { group: g, ridgeY };
}

/** A square or rectangular multi-tier pagoda with glazed roofs, red columns and lanterns. */
export function createPagoda(tiers = 8, baseW = 10): THREE.Group {
  const g = new THREE.Group();
  const stone = mesh(new THREE.CylinderGeometry(baseW * 0.86, baseW * 1.0, 2.2, 8), graniteBase);
  stone.position.y = 1.1;
  g.add(stone);
  const slab = mesh(new THREE.CylinderGeometry(baseW * 0.8, baseW * 0.84, 0.7, 8), marble);
  slab.position.y = 2.55;
  g.add(slab);
  let y = 2.9;
  let w = baseW * 1.25;
  const colGeo = new THREE.CylinderGeometry(0.34, 0.4, 1, 6);
  for (let i = 0; i < tiers; i++) {
    const colH = 4.4 * (1 - i * 0.035);
    const story = new THREE.Group();
    story.position.y = y;
    g.add(story);
    // Balcony deck around each storey.
    const deck = mesh(new THREE.BoxGeometry(w + 3.2, 0.55, w + 3.2), marble);
    deck.position.y = 0.25;
    story.add(deck);
    // Red body with warm windows.
    const body = mesh(new THREE.BoxGeometry(w, colH, w), wallMat);
    body.position.y = colH / 2;
    story.add(body);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const c = mesh(colGeo, lacquer);
        c.scale.y = colH;
        c.position.set(sx * (w / 2 + 0.25), colH / 2, sz * (w / 2 + 0.25));
        story.add(c);
      }
    }
    // Glowing window panels on all four sides.
    for (let k = 0; k < 4; k++) {
      const win = mesh(new THREE.PlaneGeometry(w * 0.56, colH * 0.46), windowMat);
      const a = (k * Math.PI) / 2;
      win.position.set(Math.sin(a) * (w / 2 + 0.04), colH * 0.52, Math.cos(a) * (w / 2 + 0.04));
      win.rotation.y = a;
      story.add(win);
    }
    // Green eaves beam with a gold band.
    const beam = mesh(new THREE.BoxGeometry(w + 1.8, 0.9, w + 1.8), beamGreen);
    beam.position.y = colH + 0.45;
    story.add(beam);
    const band = mesh(new THREE.BoxGeometry(w + 2.1, 0.28, w + 2.1), gold);
    band.position.y = colH + 0.02;
    story.add(band);
    const r = roof(w, w, w * 0.36, 2.4);
    r.group.position.y = colH + 0.9;
    story.add(r.group);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        story.add(lantern(sx * (w / 2 + 1.1), colH - 0.9, sz * (w / 2 + 1.1), 0.5));
      }
    }
    y += colH + 0.9 + w * 0.36 * 0.42;
    w *= 0.84;
  }
  // Gold spire on top.
  const spire = mesh(new THREE.ConeGeometry(0.9, 7, 8), gold);
  spire.position.y = y + 2.8;
  g.add(spire);
  const orb = mesh(new THREE.SphereGeometry(1.05, 10, 8), gold);
  orb.position.y = y + 1.2;
  g.add(orb);
  return shadow(g);
}

/** A hall with a marble podium, red columns, warm lattice windows and one to three roofs. */
function hall(w: number, d: number, colH: number, tiers: 1 | 2 | 3): THREE.Group {
  const g = new THREE.Group();
  const baseH = 2.6;
  const podium = mesh(new THREE.BoxGeometry(w + 6, baseH, d + 6), marble);
  podium.position.y = baseH / 2;
  g.add(podium);
  const plinth = mesh(new THREE.BoxGeometry(w + 7.4, 0.5, d + 7.4), marbleEdge);
  plinth.position.y = 0.25;
  g.add(plinth);
  // Front steps.
  const steps = 3;
  for (let i = 0; i < steps; i++) {
    const st = mesh(new THREE.BoxGeometry(w * 0.36, 0.6, 2.0), marble);
    st.position.set(0, baseH - 0.3 - i * 0.6, -(d + 6) / 2 - 1.0 - i * 1.3);
    g.add(st);
  }
  // Red columns around the veranda.
  const nx = Math.max(3, Math.round(w / 5));
  const nz = Math.max(2, Math.round(d / 5));
  const posList: [number, number][] = [];
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= nz; j++) {
      if (i !== 0 && i !== nx && j !== 0 && j !== nz) continue;
      posList.push([-w / 2 + (i / nx) * w, -d / 2 + (j / nz) * d]);
    }
  }
  const cols = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.52, 0.62, colH, 8), lacquer, posList.length);
  const m = new THREE.Matrix4();
  posList.forEach(([x, z], i) => cols.setMatrixAt(i, m.makeTranslation(x, baseH + colH / 2, z)));
  g.add(cols);
  // Gold column bases.
  const bases = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.72, 0.82, 0.5, 8), gold, posList.length);
  posList.forEach(([x, z], i) => bases.setMatrixAt(i, m.makeTranslation(x, baseH + 0.25, z)));
  g.add(bases);
  // Inner walls and warm windows.
  const walls = mesh(new THREE.BoxGeometry(w - 2.2, colH * 0.94, d - 2.2), woodDark);
  walls.position.y = baseH + colH * 0.47;
  g.add(walls);
  const win = mesh(new THREE.PlaneGeometry(w * 0.52, colH * 0.42), windowMat);
  win.position.set(0, baseH + colH * 0.5, -(d - 2.2) / 2 - 0.06);
  win.rotation.y = Math.PI;
  g.add(win);
  const winSide = mesh(new THREE.PlaneGeometry(d * 0.42, colH * 0.42), windowMat);
  winSide.position.set((w - 2.2) / 2 + 0.06, baseH + colH * 0.5, 0);
  winSide.rotation.y = Math.PI / 2;
  g.add(winSide);
  // Lattice bars over the front windows.
  const bars: number[] = [];
  for (let i = -3; i <= 3; i++) bars.push((i / 7) * w * 0.52);
  const lat = new THREE.InstancedMesh(new THREE.BoxGeometry(0.16, colH * 0.42, 0.12), woodDark, bars.length * 2);
  bars.forEach((x, i) => {
    lat.setMatrixAt(i * 2, m.makeTranslation(x, baseH + colH * 0.5, -(d - 2.2) / 2 - 0.1));
    lat.setMatrixAt(i * 2 + 1, m.compose(
      new THREE.Vector3(x, baseH + colH * 0.62, -(d - 2.2) / 2 - 0.1),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2),
      new THREE.Vector3(1, 0.55, 1),
    ));
  });
  g.add(lat);
  // Door plaque with gold frame.
  const plaque = mesh(new THREE.BoxGeometry(w * 0.2, colH * 0.2, 0.22), gold);
  plaque.position.set(0, baseH + colH * 0.86, -(d + 6.5) / 2 - 0.1);
  g.add(plaque);
  const plaqueIn = mesh(new THREE.BoxGeometry(w * 0.17, colH * 0.15, 0.28), beamBlue);
  plaqueIn.position.set(0, baseH + colH * 0.86, -(d + 6.5) / 2 - 0.2);
  g.add(plaqueIn);
  // Decorative bracket band under the eave: green and blue blocks.
  const beam = mesh(new THREE.BoxGeometry(w + 2.2, 1.3, d + 2.2), beamGreen);
  beam.position.y = baseH + colH + 0.65;
  g.add(beam);
  const blueBand = mesh(new THREE.BoxGeometry(w + 2.5, 0.4, d + 2.5), beamBlue);
  blueBand.position.y = baseH + colH + 1.3;
  g.add(blueBand);
  const goldBand = mesh(new THREE.BoxGeometry(w + 2.7, 0.22, d + 2.7), gold);
  goldBand.position.y = baseH + colH + 1.62;
  g.add(goldBand);
  // Brackets (dougong) - a row of small alternating blocks.
  const bracketCount = Math.max(6, Math.round(w / 2.4));
  const brackets = new THREE.InstancedMesh(new THREE.BoxGeometry(0.7, 0.8, 1.1), beamBlue, bracketCount * 2);
  for (let i = 0; i < bracketCount; i++) {
    const x = -w / 2 - 1 + ((i + 0.5) / bracketCount) * (w + 2);
    brackets.setMatrixAt(i * 2, m.makeTranslation(x, baseH + colH + 1.85, -(d + 2.4) / 2));
    brackets.setMatrixAt(i * 2 + 1, m.makeTranslation(x, baseH + colH + 1.85, (d + 2.4) / 2));
  }
  g.add(brackets);
  // Roofs: the lower roof plus upper storeys for multi-tier halls.
  let roofY = baseH + colH + 2.0;
  let rw = w;
  let rd = d;
  let roofH = Math.max(3.8, Math.min(w, d) * 0.31);
  const r1 = roof(rw, rd, roofH, 4.2);
  r1.group.position.y = roofY;
  g.add(r1.group);
  for (let i = 0; i < 4; i++) g.add(lantern(-rw * 0.38 + (i / 3) * rw * 0.76, roofY - 1.3, -(rd / 2 + 3.4), 0.78));
  for (const sx of [-1, 1]) g.add(lantern(sx * (w / 2 + 2.6), roofY - 0.6, d / 2 + 1.6, 0.66));
  for (let t = 0; t < tiers - 1; t++) {
    const scale = t === 0 ? 0.66 : 0.46;
    rw = w * scale;
    rd = d * scale;
    const upH = colH * (0.58 - t * 0.1);
    const upBase = roofY + roofH * 0.38;
    const up = mesh(new THREE.BoxGeometry(rw, upH, rd), wallMat);
    up.position.y = upBase + upH / 2;
    g.add(up);
    const upWin = mesh(new THREE.PlaneGeometry(rw * 0.56, upH * 0.42), windowMat);
    upWin.position.set(0, upBase + upH * 0.52, -rd / 2 - 0.05);
    upWin.rotation.y = Math.PI;
    g.add(upWin);
    const balcony = mesh(new THREE.BoxGeometry(rw + 3.0, 0.5, rd + 3.0), marble);
    balcony.position.y = upBase + 0.25;
    g.add(balcony);
    const upBeam = mesh(new THREE.BoxGeometry(rw + 1.6, 1.0, rd + 1.6), beamGreen);
    upBeam.position.y = upBase + upH + 0.5;
    g.add(upBeam);
    roofH = Math.max(2.6, Math.min(rw, rd) * 0.31);
    const rn = roof(rw, rd, roofH, 3.2);
    roofY = upBase + upH + 1.0;
    rn.group.position.y = roofY;
    g.add(rn.group);
    for (const sx of [-1, 1]) g.add(lantern(sx * (rw / 2 + 2.4), roofY - 0.5, rd / 2 + 1.4, 0.55));
  }
  const topSpire = mesh(new THREE.ConeGeometry(0.85, 5.2, 8), gold);
  topSpire.position.y = roofY + roofH + 3.9;
  g.add(topSpire);
  return g;
}

/** Balustrade around a rectangle, with rail posts and top rails. */
function balustrade(w: number, d: number): THREE.Group {
  const g = new THREE.Group();
  const posts: THREE.Vector3[] = [];
  const step = 3.4;
  for (let x = -w / 2; x <= w / 2 + 0.01; x += step) {
    posts.push(new THREE.Vector3(x, 0, -d / 2), new THREE.Vector3(x, 0, d / 2));
  }
  for (let z = -d / 2 + step; z < d / 2 - 0.01; z += step) {
    posts.push(new THREE.Vector3(-w / 2, 0, z), new THREE.Vector3(w / 2, 0, z));
  }
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.72, 2.8, 0.72), marble, posts.length);
  const m = new THREE.Matrix4();
  posts.forEach((p, i) => inst.setMatrixAt(i, m.makeTranslation(p.x, 1.4, p.z)));
  g.add(inst);
  for (const [len, x, z, rot] of [
    [w, 0, -d / 2, 0],
    [w, 0, d / 2, 0],
    [d, -w / 2, 0, Math.PI / 2],
    [d, w / 2, 0, Math.PI / 2],
  ] as const) {
    const railTop = mesh(new THREE.BoxGeometry(len, 0.42, 0.82), marble);
    railTop.position.set(x, 2.45, z);
    railTop.rotation.y = rot;
    g.add(railTop);
    const railMid = mesh(new THREE.BoxGeometry(len, 0.2, 0.42), marbleEdge);
    railMid.position.set(x, 1.35, z);
    railMid.rotation.y = rot;
    g.add(railMid);
  }
  return g;
}

/** Stairs descending from a platform edge toward -z. */
function stairs(width: number, count: number, rise: number, run: number): THREE.Group {
  const g = new THREE.Group();
  for (let i = 0; i < count; i++) {
    const st = mesh(new THREE.BoxGeometry(width, rise, run + 0.3), marble);
    st.position.set(0, -rise * (i + 0.5), -run * (i + 0.5));
    g.add(st);
    const edge = mesh(new THREE.BoxGeometry(width + 0.2, 0.18, 0.34), marbleEdge);
    edge.position.set(0, -rise * i - 0.05, -run * i - 0.1);
    g.add(edge);
  }
  // Cheek walls either side.
  for (const sx of [-1, 1]) {
    const wall = mesh(new THREE.BoxGeometry(2.0, rise * count * 0.55, run * count + 1), marbleEdge);
    wall.position.set(sx * (width / 2 + 1.0), -rise * count * 0.32, -run * count * 0.5);
    wall.rotation.x = -Math.atan2(rise, run) * 0.8;
    g.add(wall);
  }
  return g;
}

/** A covered gallery linking two halls. */
function corridor(length: number, width: number, colH: number): THREE.Group {
  const g = new THREE.Group();
  const floor = mesh(new THREE.BoxGeometry(length, 1.2, width), marble);
  floor.position.y = 0.6;
  g.add(floor);
  const n = Math.max(2, Math.round(length / 6));
  const cols = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.32, 0.38, colH, 7), lacquer, (n + 1) * 2);
  const m = new THREE.Matrix4();
  for (let i = 0; i <= n; i++) {
    const x = -length / 2 + (i / n) * length;
    cols.setMatrixAt(i * 2, m.makeTranslation(x, 1.2 + colH / 2, -width / 2 + 0.8));
    cols.setMatrixAt(i * 2 + 1, m.makeTranslation(x, 1.2 + colH / 2, width / 2 - 0.8));
  }
  g.add(cols);
  const beam = mesh(new THREE.BoxGeometry(length + 0.8, 0.8, width + 0.8), beamGreen);
  beam.position.y = 1.2 + colH + 0.4;
  g.add(beam);
  const r = roof(length, width, 2.6, 1.8);
  r.group.position.y = 1.2 + colH + 0.8;
  g.add(r.group);
  for (let i = 1; i < n; i += 2) {
    g.add(lantern(-length / 2 + (i / n) * length, 1.2 + colH - 0.6, -width / 2 + 0.2, 0.5));
  }
  return g;
}

/** A plum blossom tree with a dark trunk and pink canopy. */
function plumTree(x: number, y: number, z: number, s: number, seed: number): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.scale.setScalar(s);
  let st = seed;
  const rnd = () => ((st = (st * 16807) % 2147483647) / 2147483647);
  const trunk = mesh(new THREE.CylinderGeometry(0.34, 0.6, 4.2, 5).translate(0, 2.1, 0), woodDark);
  trunk.rotation.z = (rnd() - 0.5) * 0.3;
  g.add(trunk);
  const blossomA = new THREE.MeshStandardMaterial({ color: '#f29ab6', roughness: 0.85, flatShading: true });
  const blossomB = new THREE.MeshStandardMaterial({ color: '#f7c2d2', roughness: 0.85, flatShading: true });
  for (let i = 0; i < 5; i++) {
    const blob = mesh(new THREE.IcosahedronGeometry(1.5 + rnd() * 0.9, 0), rnd() < 0.5 ? blossomA : blossomB);
    blob.position.set((rnd() - 0.5) * 3.2, 4.5 + rnd() * 2.2, (rnd() - 0.5) * 3.2);
    blob.scale.y = 0.65;
    g.add(blob);
  }
  return g;
}

/** A mountaintop temple complex. Origin at the summit plateau's centre; front faces -z. */
export function createTemple(): THREE.Group {
  const g = new THREE.Group();
  // Massive stepped marble terrace with a granite foundation.
  const foundation = mesh(new THREE.BoxGeometry(156, 16, 112), graniteBase);
  foundation.position.y = -8;
  g.add(foundation);
  const terrace = mesh(new THREE.BoxGeometry(152, 3.2, 108), marble);
  terrace.position.y = -0.2;
  g.add(terrace);
  const paving = mesh(new THREE.BoxGeometry(150, 0.5, 106), marbleEdge);
  paving.position.y = 1.5;
  g.add(paving);
  const railMain = balustrade(150, 106);
  railMain.position.y = 1.75;
  g.add(railMain);

  // Lower front terrace and grand stairs.
  const lower = mesh(new THREE.BoxGeometry(96, 2.4, 34), marble);
  lower.position.set(0, -4.4, -66);
  g.add(lower);
  const lowerRailBack = balustrade(96, 34);
  lowerRailBack.position.set(0, -3.2, -66);
  g.add(lowerRailBack);
  const grand = stairs(30, 12, 0.8, 1.6);
  grand.position.set(0, 1.7, -53);
  g.add(grand);
  // Long stairs from the lower terrace down toward the cloud sea.
  const deep = stairs(26, 26, 1.1, 2.0);
  deep.position.set(0, -3.4, -82);
  g.add(deep);
  // Stone guardian pillars flanking the stairs.
  for (const sx of [-1, 1]) {
    const pillar = mesh(new THREE.BoxGeometry(3.2, 9, 3.2), marble);
    pillar.position.set(sx * 17, 6.2, -51.5);
    g.add(pillar);
    const cap = mesh(new THREE.SphereGeometry(1.8, 10, 8), gold);
    cap.position.set(sx * 17, 11.8, -51.5);
    g.add(cap);
  }

  // Main hall at the back, three roofs high.
  const mainHall = hall(50, 28, 13, 3);
  mainHall.position.set(0, 1.75, 20);
  g.add(mainHall);

  // Side halls.
  for (const s of [-1, 1]) {
    const side = hall(24, 17, 9, 2);
    side.position.set(s * 51, 1.75, 12);
    side.rotation.y = s * 0.1;
    g.add(side);
  }

  // Front corner pavilions.
  for (const s of [-1, 1]) {
    const pav = createPagoda(2, 8);
    pav.scale.setScalar(0.9);
    pav.position.set(s * 59, 1.75, -37);
    g.add(pav);
  }

  // Covered galleries between the main hall and the side halls.
  for (const s of [-1, 1]) {
    const cor = corridor(26, 6.5, 5.2);
    cor.position.set(s * 36, 1.75, 28);
    g.add(cor);
  }

  // Bronze incense burners in the courtyard.
  for (const x of [-9, 9]) {
    const burner = mesh(new THREE.CylinderGeometry(1.3, 2.0, 3.6, 8), gold);
    burner.position.set(x, 3.8, -15);
    g.add(burner);
    const burnerRoof = roof(4.4, 4.4, 2.2, 1.2).group;
    burnerRoof.position.set(x, 6.0, -15);
    g.add(burnerRoof);
    const pedestal = mesh(new THREE.CylinderGeometry(2.6, 3.0, 1.2, 8), marbleEdge);
    pedestal.position.set(x, 2.3, -15);
    g.add(pedestal);
  }
  // Central ceremonial walkway with stone lanterns.
  const path = mesh(new THREE.BoxGeometry(10, 0.2, 40), marbleEdge);
  path.position.set(0, 1.85, -32);
  g.add(path);
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const z = -20 - i * 10;
      const post = mesh(new THREE.BoxGeometry(0.9, 2.6, 0.9), marble);
      post.position.set(sx * 7.5, 3.2, z);
      g.add(post);
      const lamp = mesh(new THREE.BoxGeometry(1.5, 1.2, 1.5), lanternMat);
      lamp.position.set(sx * 7.5, 4.9, z);
      g.add(lamp);
      const cap = mesh(new THREE.ConeGeometry(1.4, 1.0, 4), marbleEdge);
      cap.position.set(sx * 7.5, 5.9, z);
      cap.rotation.y = Math.PI / 4;
      g.add(cap);
    }
  }
  // Plum trees and pines in marble planters around the courtyard.
  const planters: [number, number][] = [[-33, -32], [33, -32], [-30, -8], [30, -8]];
  for (const [x, z] of planters) {
    const planter = mesh(new THREE.CylinderGeometry(4.2, 4.8, 1.6, 8), marble);
    planter.position.set(x, 2.4, z);
    g.add(planter);
    g.add(plumTree(x, 3.2, z, 1.0, 31 + Math.round(x)));
  }
  // Red banners on tall poles flanking the courtyard.
  for (const sx of [-1, 1]) {
    for (const z of [-24, -6]) {
      const pole = mesh(new THREE.CylinderGeometry(0.16, 0.22, 13, 6), woodDark);
      pole.position.set(sx * 27, 8.2, z);
      g.add(pole);
      const flag = mesh(new THREE.PlaneGeometry(3.4, 6.4), bannerMat);
      flag.position.set(sx * 27 + 1.8, 10.2, z);
      g.add(flag);
      const ball = mesh(new THREE.SphereGeometry(0.4, 8, 6), gold);
      ball.position.set(sx * 27, 15, z);
      g.add(ball);
    }
  }
  // Hanging lanterns along the terrace edge.
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      g.add(lantern(sx * (30 + i * 14), 9.4, -52.5, 0.9));
    }
  }
  return shadow(g);
}

/** Twisted cliff pines (instanced). */
export function createPines(points: THREE.Vector3[], seed = 1): THREE.Group {
  const g = new THREE.Group();
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const trunkGeo = new THREE.CylinderGeometry(0.5, 1.1, 10, 5).translate(0, 5, 0);
  const canopyGeo = new THREE.SphereGeometry(1, 7, 5).scale(6, 1.8, 6);
  const trunks = new THREE.InstancedMesh(
    trunkGeo,
    new THREE.MeshStandardMaterial({ color: '#5a4636', roughness: 0.9, flatShading: true }),
    points.length,
  );
  const canopies = new THREE.InstancedMesh(
    canopyGeo,
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, flatShading: true, emissive: '#16290f', emissiveIntensity: 0.3 }),
    points.length * 2,
  );
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const sc = new THREE.Vector3();
  const c = new THREE.Color();
  points.forEach((p, i) => {
    const size = 0.85 + rand() * 1.05;
    e.set((rand() - 0.5) * 0.35, rand() * 6, (rand() - 0.5) * 0.35);
    q.setFromEuler(e);
    m.compose(p, q, sc.set(size, size, size));
    trunks.setMatrixAt(i, m);
    for (let k = 0; k < 2; k++) {
      const off = new THREE.Vector3((rand() - 0.5) * 5, 8 + k * 2.6, (rand() - 0.5) * 5).multiplyScalar(size);
      m.compose(p.clone().add(off), new THREE.Quaternion(), sc.set(size * (1 - k * 0.3), size, size * (1 - k * 0.3)));
      canopies.setMatrixAt(i * 2 + k, m);
      canopies.setColorAt(i * 2 + k, c.set('#3a7a45').lerp(new THREE.Color('#7fa955'), rand()));
    }
  });
  trunks.castShadow = canopies.castShadow = true;
  g.add(trunks, canopies);
  return g;
}
