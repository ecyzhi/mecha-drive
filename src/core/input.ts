// Unified input: keyboard, mouse (hold-to-steer), gamepad and touch.

export interface FlightInput {
  pitch: number; // -1..1, + = nose up
  roll: number; // -1..1, + = roll right
  yaw: number; // -1..1, + = yaw right
  throttle: number; // -1..1 change request
  boost: boolean;
  brake: boolean;
}

type Action =
  | 'autopilot'
  | 'chart'
  | 'camera'
  | 'audio'
  | 'help'
  | 'photo'
  | 'hud'
  | 'reset'
  | 'land'
  | 'pause'
  | 'fullscreen'
  | 'mode';

const ACTION_KEYS: Record<string, Action> = {
  KeyG: 'autopilot',
  Tab: 'chart',
  KeyC: 'camera',
  KeyM: 'audio',
  KeyH: 'help',
  KeyP: 'photo',
  KeyV: 'hud',
  KeyR: 'reset',
  KeyL: 'land',
  Escape: 'pause',
  KeyF: 'fullscreen',
  KeyT: 'mode',
};

export class Input {
  readonly keys = new Set<string>();
  private listeners = new Map<Action, (() => void)[]>();
  /** Virtual stick from mouse or touch, -1..1 on each axis. */
  stick = { x: 0, y: 0, active: false };
  /** Camera orbit from right-drag, gamepad right stick or touch. */
  orbit = { dx: 0, dy: 0, active: false };
  zoom = 0;
  invertPitch = false;
  lookBack = false;
  private stickOrigin = { x: 0, y: 0 };
  private touchBoost = false;
  private touchThrottle = 0;
  enabled = true;

  constructor(target: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.closest?.('input,select,textarea')) return;
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!e.repeat) {
        const action = ACTION_KEYS[e.code];
        if (action) this.emit(action);
      }
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    target.addEventListener('contextmenu', (e) => e.preventDefault());
    target.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return;
      target.setPointerCapture(e.pointerId);
      if (e.button === 0) {
        this.stick.active = true;
        this.stickOrigin = { x: e.clientX, y: e.clientY };
      } else if (e.button === 2) {
        this.orbit.active = true;
      }
    });
    target.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      if (this.stick.active) {
        const s = Math.min(window.innerWidth, window.innerHeight) * 0.22;
        this.stick.x = clamp((e.clientX - this.stickOrigin.x) / s);
        this.stick.y = clamp((e.clientY - this.stickOrigin.y) / s);
      }
      if (this.orbit.active) {
        this.orbit.dx += e.movementX * 0.005;
        this.orbit.dy += e.movementY * 0.004;
      }
    });
    const up = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (e.button === 0) {
        this.stick.active = false;
        this.stick.x = 0;
        this.stick.y = 0;
      }
      if (e.button === 2) this.orbit.active = false;
    };
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
    target.addEventListener(
      'wheel',
      (e) => {
        this.zoom += Math.sign(e.deltaY);
        e.preventDefault();
      },
      { passive: false },
    );
  }

  /** Wire the on-screen touch controls. */
  bindTouch(stickEl: HTMLElement, knobEl: HTMLElement, boostEl: HTMLElement, upEl: HTMLElement, downEl: HTMLElement) {
    let id: number | null = null;
    let cx = 0;
    let cy = 0;
    stickEl.addEventListener('pointerdown', (e) => {
      id = e.pointerId;
      stickEl.setPointerCapture(e.pointerId);
      const r = stickEl.getBoundingClientRect();
      cx = r.left + r.width / 2;
      cy = r.top + r.height / 2;
      this.stick.active = true;
    });
    stickEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      const R = stickEl.clientWidth / 2;
      const x = clamp((e.clientX - cx) / R);
      const y = clamp((e.clientY - cy) / R);
      this.stick.x = x;
      this.stick.y = y;
      knobEl.style.transform = `translate(${x * R * 0.6}px, ${y * R * 0.6}px)`;
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = null;
      this.stick.active = false;
      this.stick.x = this.stick.y = 0;
      knobEl.style.transform = '';
    };
    stickEl.addEventListener('pointerup', end);
    stickEl.addEventListener('pointercancel', end);
    const hold = (el: HTMLElement, on: () => void, off: () => void) => {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        on();
      });
      el.addEventListener('pointerup', off);
      el.addEventListener('pointercancel', off);
      el.addEventListener('pointerleave', off);
    };
    hold(boostEl, () => (this.touchBoost = true), () => (this.touchBoost = false));
    hold(upEl, () => (this.touchThrottle = 1), () => (this.touchThrottle = 0));
    hold(downEl, () => (this.touchThrottle = -1), () => (this.touchThrottle = 0));
  }

  on(action: Action, fn: () => void) {
    const list = this.listeners.get(action) ?? [];
    list.push(fn);
    this.listeners.set(action, list);
  }

  emit(action: Action) {
    this.listeners.get(action)?.forEach((fn) => fn());
  }

  read(): FlightInput {
    const k = this.keys;
    const key = (...codes: string[]) => (codes.some((c) => k.has(c)) ? 1 : 0);
    let pitch = key('KeyW', 'ArrowUp') - key('KeyS', 'ArrowDown');
    let roll = key('KeyD', 'ArrowRight') - key('KeyA', 'ArrowLeft');
    let yaw = key('KeyE') - key('KeyQ');
    let throttle = key('ShiftLeft', 'ShiftRight', 'Equal', 'NumpadAdd') - key('KeyZ', 'Minus', 'NumpadSubtract');
    let boost = k.has('Space');
    let brake = k.has('KeyX');
    this.lookBack = k.has('KeyB');

    // Mouse / touch virtual stick: pull back (drag down) = nose up.
    if (this.stick.active) {
      pitch += this.stick.y;
      roll += this.stick.x;
    }

    // Gamepad
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p) continue;
      const dz = (v: number) => (Math.abs(v) < 0.12 ? 0 : v);
      roll += dz(p.axes[0] ?? 0);
      pitch += dz(p.axes[1] ?? 0);
      const rx = dz(p.axes[2] ?? 0);
      const ry = dz(p.axes[3] ?? 0);
      if (rx || ry) {
        this.orbit.dx += rx * 0.04;
        this.orbit.dy += ry * 0.03;
      }
      throttle += (p.buttons[7]?.value ?? 0) - (p.buttons[6]?.value ?? 0);
      if (p.buttons[0]?.pressed) boost = true;
      if (p.buttons[1]?.pressed) brake = true;
      if (p.buttons[4]?.pressed) yaw -= 1;
      if (p.buttons[5]?.pressed) yaw += 1;
    }

    if (this.touchBoost) boost = true;
    throttle += this.touchThrottle;

    if (this.invertPitch) pitch = -pitch;
    if (!this.enabled) return { pitch: 0, roll: 0, yaw: 0, throttle: 0, boost: false, brake: false };
    return {
      pitch: clamp(pitch),
      roll: clamp(roll),
      yaw: clamp(yaw),
      throttle: clamp(throttle),
      boost,
      brake,
    };
  }
}

function clamp(v: number) {
  return Math.max(-1, Math.min(1, v));
}
