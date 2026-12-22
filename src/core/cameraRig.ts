import * as THREE from 'three';
import { clamp, damp } from './noise';
import type { Input } from './input';

export type CameraMode = 'chase' | 'far' | 'close' | 'cinematic';
export const CAMERA_MODES: CameraMode[] = ['chase', 'far', 'close', 'cinematic'];
const MODE_LABEL: Record<CameraMode, string> = {
  chase: 'Chase camera',
  far: 'Wide camera',
  close: 'Close camera',
  cinematic: 'Cinematic camera',
};

export class CameraRig {
  mode: CameraMode = 'chase';
  photo = false;
  /** Title screen: frame the mech large, to the right of the logo. */
  title = false;
  /** Standing on the ground: show the mech from the front, at a three-quarter angle. */
  landed = false;
  private orbitYaw = 0;
  private orbitPitch = 0;
  private zoom = 1;
  private readonly pos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  // Camera and aim point relative to the mech, smoothed in the mech's frame of motion so the
  // camera doesn't fall further behind the faster it flies.
  private readonly rel = new THREE.Vector3();
  private readonly lookRel = new THREE.Vector3();
  private readonly upV = new THREE.Vector3(0, 1, 0);
  private initialized = false;
  private t = 0;

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  cycle(): string {
    const i = CAMERA_MODES.indexOf(this.mode);
    this.mode = CAMERA_MODES[(i + 1) % CAMERA_MODES.length];
    return MODE_LABEL[this.mode];
  }

  snap() {
    this.initialized = false;
  }

  update(
    dt: number,
    target: THREE.Vector3,
    q: THREE.Quaternion,
    speed: number,
    boosting: boolean,
    input: Input,
    groundAt: (x: number, z: number) => number,
  ) {
    this.t += dt;
    // Orbit from right-drag / gamepad; eases back to centre when released (not in photo mode).
    this.orbitYaw += input.orbit.dx;
    this.orbitPitch = clamp(this.orbitPitch + input.orbit.dy, -1.2, 1.2);
    input.orbit.dx = input.orbit.dy = 0;
    if (!input.orbit.active && !this.photo) {
      this.orbitYaw *= 1 - damp(1.5, dt);
      this.orbitPitch *= 1 - damp(1.5, dt);
    }
    if (input.zoom) {
      this.zoom = clamp(this.zoom * Math.pow(1.12, input.zoom), 0.4, 3);
      input.zoom = 0;
    }

    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const mechUp = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    // Use a yaw-only frame so the horizon stays steady; mix in some of the mech's bank.
    const flatFwd = new THREE.Vector3(fwd.x, 0, fwd.z);
    if (flatFwd.lengthSq() < 1e-4) flatFwd.set(0, 0, -1);
    flatFwd.normalize();

    // A little further back at speed, for a sense of pace.
    let dist = 16 + clamp((speed - 80) / 220, 0, 1) * 3;
    let height = 3;
    let lag = 6;
    if (this.mode === 'far') {
      dist = 55;
      height = 16;
      lag = 4;
    } else if (this.mode === 'close') {
      dist = 10;
      height = 2.4;
      lag = 9;
    }
    if (this.landed && this.mode !== 'far') {
      dist = 13;
      height = 2;
      lag = 2.5;
    }
    dist *= this.zoom;
    // Standing: keep the eye near chest height at any zoom, rather than looking up from the knees.
    height = this.landed && this.mode !== 'far' ? 6 - 4 * Math.min(1, this.zoom - 0.4) : height * Math.sqrt(this.zoom);

    // A slight three-quarter angle shows off the mech's silhouette.
    let yaw = this.orbitYaw + (input.lookBack ? Math.PI : 0) + (this.mode === 'chase' || this.mode === 'close' ? 0.2 : 0);
    if (this.landed && this.mode !== 'far') yaw += Math.PI - 0.55;
    let pitch = this.orbitPitch;
    if (this.mode === 'cinematic' && !this.photo) {
      yaw += 0.9 + Math.sin(this.t * 0.12) * 1.4;
      pitch += 0.15 + Math.sin(this.t * 0.07) * 0.2;
      dist *= this.title ? 1.5 : 1.6;
      lag = this.title ? 14 : 2;
    }

    // Behind the mech, partly following its pitch.
    const back = fwd.clone().lerp(flatFwd, 0.65).normalize().negate();
    const offset = back.multiplyScalar(dist);
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const side = new THREE.Vector3().crossVectors(offset, new THREE.Vector3(0, 1, 0)).normalize();
    offset.applyAxisAngle(side, pitch);
    offset.y += height;

    const desired = target.clone().add(offset);
    const g = groundAt(desired.x, desired.z);
    if (g > -Infinity) desired.y = Math.max(desired.y, g + 3);
    desired.y = Math.max(desired.y, -20);

    const lookAt = this.landed
      ? target.clone().add(new THREE.Vector3(0, 5.8, 0))
      : target.clone().addScaledVector(fwd, this.photo ? 0 : 12).add(new THREE.Vector3(0, 2, 0));
    if (this.title) {
      // Aim left of the mech so it sits in the right half of the frame, clear of the menu.
      const right = target.clone().sub(desired).cross(new THREE.Vector3(0, 1, 0)).normalize();
      lookAt.addScaledVector(right, -dist * 0.5).y += dist * 0.1;
    }
    if (!this.initialized) {
      this.rel.subVectors(desired, target);
      this.lookRel.subVectors(lookAt, target);
      this.initialized = true;
    }
    // Swing round at a steady radius instead of cutting through the mech (e.g. when it lands
    // and the camera moves from behind to in front).
    const want = desired.clone().sub(target);
    const kk = damp(lag, dt);
    const radius = THREE.MathUtils.lerp(this.rel.length(), want.length(), kk);
    this.rel.lerp(want, kk).setLength(radius);
    this.lookRel.lerp(lookAt.clone().sub(target), damp(12, dt));
    this.pos.copy(target).add(this.rel);
    if (g > -Infinity) this.pos.y = Math.max(this.pos.y, groundAt(this.pos.x, this.pos.z) + 3);
    this.look.copy(target).add(this.lookRel);
    // Keep a minimum distance so the camera never sits inside the mech when lagging.
    const toCam = this.pos.clone().sub(target);
    if (toCam.length() < dist * 0.55) this.pos.copy(target).add(toCam.setLength(dist * 0.55));

    const upTarget = new THREE.Vector3(0, 1, 0).lerp(mechUp, this.mode === 'close' ? 0.35 : 0.2).normalize();
    this.upV.lerp(upTarget, damp(4, dt));
    this.camera.position.copy(this.pos);
    this.camera.up.copy(this.upV);
    this.camera.lookAt(this.look);

    const fovTarget = 58 + clamp((speed - 80) / 220, 0, 1) * 14 + (boosting ? 6 : 0);
    this.camera.fov += (fovTarget - this.camera.fov) * damp(3, dt);
    this.camera.updateProjectionMatrix();
  }
}
