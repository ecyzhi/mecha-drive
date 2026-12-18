import * as THREE from 'three';
import type { FlightInput } from '../core/input';
import { clamp, damp } from '../core/noise';
import type { World } from '../world/world';

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

export type FlightEvent = 'bump' | 'land' | 'landing' | 'landabort' | 'takeoff' | 'cloudfloor' | 'boundary' | 'boost';

/** How high above a summit or island the landing approach can start, in metres. */
export const LANDING_RANGE = 900;

/** Arcade flight model: bank-to-turn, throttle, boost and landing. */
export class FlightModel {
  readonly position = new THREE.Vector3();
  readonly quaternion = new THREE.Quaternion();
  speed = 90;
  throttle = 0.55;
  boostEnergy = 1;
  boosting = false;
  landed = false;
  /** Gliding down to land after L was pressed. */
  approaching = false;
  /** Heading (radians) to turn to while standing, e.g. to face the light; null when idle. */
  faceHeading: number | null = null;
  pitchRate = 0;
  rollRate = 0;
  yawRate = 0;
  assist = true;
  onEvent: (e: FlightEvent) => void = () => {};

  private readonly fwd = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpV = new THREE.Vector3();
  private bumpCooldown = 0;
  private warnCooldown = 0;

  reset(pos: THREE.Vector3, heading: number) {
    this.position.copy(pos);
    this.quaternion.setFromAxisAngle(Y, -heading);
    this.speed = 90;
    this.throttle = 0.55;
    this.landed = false;
    this.approaching = false;
    this.pitchRate = this.rollRate = this.yawRate = 0;
    this.boostEnergy = 1;
  }

  get forward() {
    return this.fwd.set(0, 0, -1).applyQuaternion(this.quaternion);
  }

  /** Heading in radians, 0 = north (-Z), clockwise positive. */
  get heading() {
    const f = this.forward;
    return Math.atan2(f.x, -f.z);
  }

  update(dt: number, input: FlightInput, world: World) {
    this.bumpCooldown -= dt;
    this.warnCooldown -= dt;
    this.throttle = clamp(this.throttle + input.throttle * dt * 0.6, 0, 1);

    if (this.landed) {
      this.speed = 0;
      // Turn on the spot while standing.
      const turn = input.roll + input.yaw;
      if (Math.abs(turn) > 0.05) this.faceHeading = null;
      this.quaternion.premultiply(this.tmpQ.setFromAxisAngle(Y, -turn * dt * 1.2));
      if (this.faceHeading !== null) this.quaternion.slerp(this.tmpQ.setFromAxisAngle(Y, -this.faceHeading), damp(2, dt));
      this.boostEnergy = Math.min(1, this.boostEnergy + dt * 0.3);
      // Take off on a deliberate input, not on a throttle that was already high when landing.
      if (input.pitch > 0.3 || input.boost || input.throttle > 0.5) this.takeOff();
      return;
    }

    if (this.approaching) {
      this.approach(dt, input, world);
      return;
    }

    const k = damp(6, dt);
    this.pitchRate += (input.pitch * 1.35 - this.pitchRate) * k;
    this.rollRate += (input.roll * 2.6 - this.rollRate) * k;
    this.yawRate += (input.yaw * 0.55 - this.yawRate) * k;

    const f = this.forward;
    this.right.set(1, 0, 0).applyQuaternion(this.quaternion);
    this.up.set(0, 1, 0).applyQuaternion(this.quaternion);

    let pitch = this.pitchRate;
    let roll = this.rollRate;
    // Flight assist: level the wings and ease the nose toward the horizon.
    if (this.assist) {
      const bank = Math.atan2(-this.right.y, this.up.y);
      if (Math.abs(input.roll) < 0.1) roll -= bank * 1.6;
      if (Math.abs(input.pitch) < 0.1) pitch += -Math.asin(clamp(f.y, -1, 1)) * 0.35;
    }
    // Banked flight turns the mech and lifts the nose a little.
    const bankAmount = -this.right.y; // + when banked right
    pitch += Math.abs(bankAmount) * 0.25;

    this.quaternion
      .multiply(this.tmpQ.setFromAxisAngle(X, pitch * dt))
      .multiply(this.tmpQ.setFromAxisAngle(Z, -roll * dt))
      .multiply(this.tmpQ.setFromAxisAngle(Y, -this.yawRate * dt));
    this.quaternion.premultiply(this.tmpQ.setFromAxisAngle(Y, -bankAmount * 0.85 * dt));
    this.quaternion.normalize();

    // Speed
    this.boosting = input.boost && this.boostEnergy > 0.02;
    if (this.boosting) this.boostEnergy = Math.max(0, this.boostEnergy - dt * 0.22);
    else this.boostEnergy = Math.min(1, this.boostEnergy + dt * 0.1);
    let target = 45 + this.throttle * 115;
    if (this.boosting) target *= 1.8;
    if (input.brake) target *= 0.45;
    target -= f.y * 70; // diving speeds up, climbing slows down
    this.speed += (target - this.speed) * damp(this.boosting ? 1.4 : 0.7, dt);
    this.speed = clamp(this.speed, 28, 340);

    this.position.addScaledVector(this.forward, this.speed * dt);

    this.collide(world, dt, input);
  }

  takeOff() {
    if (!this.landed) return;
    this.faceHeading = null;
    this.landed = false;
    this.speed = 55;
    this.throttle = Math.max(this.throttle, 0.6);
    this.position.y += 8;
    this.quaternion.multiply(this.tmpQ.setFromAxisAngle(X, 0.35));
    this.onEvent('takeoff');
  }

  /** Height above the ground below, or Infinity when there is only cloud. */
  altitude(world: World): number {
    const g = world.groundAt(this.position.x, this.position.z);
    return g === -Infinity ? Infinity : this.position.y - g;
  }

  /** Start a landing approach if there is ground below within reach. */
  startLanding(world: World): boolean {
    if (this.altitude(world) > LANDING_RANGE) return false;
    this.approaching = true;
    this.onEvent('landing');
    return true;
  }

  cancelLanding() {
    if (!this.approaching) return;
    this.approaching = false;
    this.onEvent('landabort');
  }

  /** Glide down: level out, slow to a hover and settle onto the ground below. */
  private approach(dt: number, input: FlightInput, world: World) {
    if (input.boost || input.pitch > 0.5) {
      this.cancelLanding();
      return;
    }
    const g = world.groundAt(this.position.x, this.position.z);
    if (g === -Infinity) {
      this.cancelLanding();
      return;
    }
    // Keep the heading and let the player turn; drop pitch and bank.
    const h = this.heading - (input.roll + input.yaw) * dt * 0.8;
    this.quaternion.slerp(this.tmpQ.setFromAxisAngle(Y, -h), damp(2.5, dt));
    this.pitchRate = this.rollRate = this.yawRate = 0;
    const alt = this.position.y - g;
    // Bleed off speed quickly so the mech settles almost straight down onto the spot below.
    this.speed += (Math.min(35, 3 + alt * 0.1) - this.speed) * damp(2.5, dt);
    const flat = this.tmpV.set(this.forward.x, 0, this.forward.z).normalize();
    this.position.addScaledVector(flat, this.speed * dt);
    this.position.y -= Math.min(Math.max(alt * 1.3, 6), 140) * dt;
    const g2 = world.groundAt(this.position.x, this.position.z);
    if (g2 > -Infinity && this.position.y - g2 < 0.6) this.touchDown(g2);
  }

  /** Try to land on the ground below, if any is close enough. */
  tryLand(world: World): boolean {
    const g = world.groundAt(this.position.x, this.position.z);
    if (g === -Infinity || this.position.y - g > 140) return false;
    this.touchDown(g);
    return true;
  }

  private touchDown(g: number) {
    this.approaching = false;
    this.landed = true;
    this.throttle = Math.min(this.throttle, 0.3);
    this.position.y = g;
    // Keep only heading.
    const h = this.heading;
    this.quaternion.setFromAxisAngle(Y, -h);
    this.speed = 0;
    this.pitchRate = this.rollRate = 0;
    this.onEvent('land');
  }

  private collide(world: World, dt: number, input: FlightInput) {
    const p = this.position;
    const ground = world.groundAt(p.x, p.z);
    if (ground > -Infinity && p.y < ground + 5) {
      const f = this.forward;
      if (this.speed < 75 && f.y > -0.35 && input.pitch <= 0.1) {
        this.tryLand(world);
        return;
      }
      p.y = ground + 5;
      // Bounce the nose up.
      this.quaternion.multiply(this.tmpQ.setFromAxisAngle(X, 0.5));
      this.speed *= 0.75;
      if (this.bumpCooldown <= 0) {
        this.onEvent('bump');
        this.bumpCooldown = 0.8;
      }
    }
    // Rocky undersides: approximate each island root as a cone and push out sideways.
    for (const isl of world.islands) {
      const dx = p.x - isl.x;
      const dz = p.z - isl.z;
      if (Math.abs(dx) > isl.radius * 1.4 || Math.abs(dz) > isl.radius * 1.4) continue;
      if (p.y > isl.y || p.y < isl.y - isl.depth) continue;
      const s = (isl.y - p.y) / isl.depth;
      const a = Math.atan2(dz, dx);
      const r = isl.rimRadius(a < 0 ? a + Math.PI * 2 : a) * Math.pow(1 - s, 0.85) * 0.9;
      const d = Math.hypot(dx, dz);
      if (d < r) {
        const push = (r - d) / Math.max(d, 0.001);
        p.x += dx * push;
        p.z += dz * push;
        this.speed *= 0.97;
        if (this.bumpCooldown <= 0) {
          this.onEvent('bump');
          this.bumpCooldown = 0.8;
        }
      }
    }
    // Granite peaks: push out of the rock sideways.
    for (const pk of world.peaks) {
      const dx = p.x - pk.x;
      const dz = p.z - pk.z;
      if (Math.abs(dx) > pk.radius * 1.6 || Math.abs(dz) > pk.radius * 1.6 || p.y > pk.top) continue;
      const r = pk.radiusAt(p.y) + 4;
      const d = Math.hypot(dx, dz);
      if (r > 0 && d < r && pk.summitAt(p.x, p.z) === -Infinity) {
        const push = (r - d) / Math.max(d, 0.001);
        p.x += dx * push;
        p.z += dz * push;
        this.speed *= 0.95;
        if (this.bumpCooldown <= 0) {
          this.onEvent('bump');
          this.bumpCooldown = 0.8;
        }
      }
    }
    // The sea of clouds is a soft floor.
    if (p.y < 20) {
      const depth = 20 - p.y;
      this.quaternion.multiply(this.tmpQ.setFromAxisAngle(X, Math.min(depth * 0.004, 0.8) * dt * 4));
      if (p.y < -30) p.y = -30;
      if (this.warnCooldown <= 0) {
        this.onEvent('cloudfloor');
        this.warnCooldown = 4;
      }
    }
    // Ceiling and boundary
    if (p.y > 2600) p.y += (2600 - p.y) * damp(2, dt);
    const dist = Math.hypot(p.x, p.z);
    if (dist > 9000) {
      const toCenter = this.tmpV.set(-p.x, 0, -p.z).normalize();
      const turn = Math.sign(this.forward.x * toCenter.z - this.forward.z * toCenter.x);
      this.quaternion.premultiply(this.tmpQ.setFromAxisAngle(Y, -turn * dt * 0.9));
      if (this.warnCooldown <= 0) {
        this.onEvent('boundary');
        this.warnCooldown = 4;
      }
    }
  }

  /** Smoothly steer along a curve (autopilot). */
  steerTowards(target: THREE.Vector3, dt: number) {
    if (this.landed) this.takeOff();
    this.boosting = false;
    const desired = this.tmpV.subVectors(target, this.position).normalize();
    const f = this.forward.clone();
    // Bank into the turn: sign of the horizontal turn direction.
    const turn = clamp((f.x * desired.z - f.z * desired.x) * -4, -1, 1);
    const m = new THREE.Matrix4().lookAt(new THREE.Vector3(), desired, Y);
    const goal = new THREE.Quaternion().setFromRotationMatrix(m);
    goal.multiply(this.tmpQ.setFromAxisAngle(Z, turn * 0.7));
    this.quaternion.slerp(goal, damp(1.4, dt));
    this.rollRate = turn * 1.5;
    this.pitchRate = 0;
    this.throttle += (0.7 - this.throttle) * damp(1, dt);
    this.speed += (130 - this.speed) * damp(0.8, dt);
    this.position.addScaledVector(this.forward, this.speed * dt);
  }
}
