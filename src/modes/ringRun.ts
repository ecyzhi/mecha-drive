import * as THREE from 'three';

const RING_RADIUS = 42;

/** A timed course of rings that follows the tour route. */
export class RingRun {
  readonly group = new THREE.Group();
  private rings: { mesh: THREE.Mesh; pos: THREE.Vector3; normal: THREE.Vector3 }[] = [];
  private readonly matNext: THREE.MeshStandardMaterial;
  private readonly matLater: THREE.MeshStandardMaterial;
  private readonly matDone: THREE.MeshStandardMaterial;
  index = 0;
  time = 0;
  running = false;
  finished = false;
  private prevSide = 0;

  constructor(route: THREE.CatmullRomCurve3, count = 18) {
    this.matNext = new THREE.MeshStandardMaterial({ color: '#ffe2a0', emissive: '#ffb340', emissiveIntensity: 3.5 });
    this.matLater = new THREE.MeshStandardMaterial({ color: '#f3e6cc', emissive: '#c99a50', emissiveIntensity: 0.9, transparent: true, opacity: 0.75 });
    this.matDone = new THREE.MeshStandardMaterial({ color: '#7fd8ff', emissive: '#3aa8ff', emissiveIntensity: 0.6, transparent: true, opacity: 0.25 });
    const geo = new THREE.TorusGeometry(RING_RADIUS, 2.6, 10, 48);
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const pos = route.getPointAt(t);
      const normal = route.getTangentAt(t).normalize();
      const mesh = new THREE.Mesh(geo, this.matLater);
      mesh.position.copy(pos);
      mesh.lookAt(pos.clone().add(normal));
      this.group.add(mesh);
      this.rings.push({ mesh, pos, normal });
    }
    this.group.visible = false;
  }

  get count() {
    return this.rings.length;
  }

  get next(): THREE.Vector3 | null {
    return this.running && this.index < this.rings.length ? this.rings[this.index].pos : null;
  }

  /** Where to place the mech to start the run: a bit before the first ring, facing it. */
  startPose(): { position: THREE.Vector3; look: THREE.Vector3 } {
    const r = this.rings[0];
    return { position: r.pos.clone().addScaledVector(r.normal, -420), look: r.pos.clone() };
  }

  start() {
    this.index = 0;
    this.time = 0;
    this.running = true;
    this.finished = false;
    this.prevSide = -1;
    this.group.visible = true;
    this.refresh();
  }

  stop() {
    this.running = false;
    this.group.visible = false;
  }

  /** Returns 'pass' when a ring is cleared, 'finish' on the last one. */
  update(dt: number, mechPos: THREE.Vector3, t: number): 'pass' | 'finish' | null {
    for (const r of this.rings) r.mesh.rotation.z = t * 0.4;
    if (!this.running) return null;
    this.time += dt;
    const ring = this.rings[this.index];
    const rel = mechPos.clone().sub(ring.pos);
    const side = Math.sign(rel.dot(ring.normal));
    const lateral = rel.clone().addScaledVector(ring.normal, -rel.dot(ring.normal)).length();
    let result: 'pass' | 'finish' | null = null;
    if (this.prevSide < 0 && side >= 0 && lateral < RING_RADIUS + 6) {
      this.index++;
      result = this.index >= this.rings.length ? 'finish' : 'pass';
      if (result === 'finish') {
        this.running = false;
        this.finished = true;
      }
      this.refresh();
      this.prevSide = -1;
      return result;
    }
    this.prevSide = side;
    return result;
  }

  private refresh() {
    this.rings.forEach((r, i) => {
      r.mesh.material = i < this.index ? this.matDone : i === this.index ? this.matNext : this.matLater;
      r.mesh.scale.setScalar(i === this.index ? 1.12 : 1);
    });
  }
}

export function formatTime(s: number) {
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
}
