import * as THREE from 'three';
import type { World } from '../world/world';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class Hud {
  private compass = $<HTMLCanvasElement>('compass');
  private minimap = $<HTMLCanvasElement>('minimap');
  private speedEl = $('speed');
  private altEl = $('altitude');
  private throttleEl = $('throttleBar');
  private boostEl = $('boostBar');
  private statusEl = $('status');
  private regionEl = $('region');
  private toastEl = $('toast');
  private markerEl = $('marker');
  private stickDot = $('stickDot');
  private hint = $('hint');
  private toastTimer = 0;
  private hintTimer = 14;
  private redraw = 0;
  private readonly v = new THREE.Vector3();

  constructor(private readonly world: World) {}

  toast(text: string, sub = '', seconds = 2.4) {
    this.toastEl.innerHTML = sub ? `${text}<small>${sub}</small>` : text;
    this.toastEl.classList.add('show');
    this.toastTimer = seconds;
  }

  setStatus(text: string) {
    this.statusEl.textContent = text;
  }

  update(
    dt: number,
    data: {
      position: THREE.Vector3;
      heading: number;
      speed: number;
      throttle: number;
      boost: number;
      stick: { x: number; y: number; active: boolean };
      target: { position: THREE.Vector3; label: string } | null;
      camera: THREE.PerspectiveCamera;
      route?: THREE.Vector3[];
    },
  ) {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastEl.classList.remove('show');
    }
    if (this.hintTimer > 0) {
      this.hintTimer -= dt;
      if (this.hintTimer <= 0) this.hint.style.opacity = '0';
    }

    // Mouse stick indicator
    if (data.stick.active) {
      this.stickDot.style.opacity = '1';
      const s = Math.min(innerWidth, innerHeight) * 0.22;
      this.stickDot.style.transform = `translate(${data.stick.x * s}px, ${data.stick.y * s}px)`;
    } else this.stickDot.style.opacity = '0';

    this.placeMarker(data.target, data.camera);

    // The dials and maps are redrawn 30 times a second; more can't be seen and costs phones dearly.
    this.redraw += dt;
    if (this.redraw < 1 / 31) return;
    this.redraw = 0;
    this.speedEl.textContent = String(Math.round(data.speed * 3.6));
    this.altEl.textContent = String(Math.max(0, Math.round(data.position.y + 60)));
    this.throttleEl.style.width = `${Math.round(data.throttle * 100)}%`;
    this.boostEl.style.width = `${Math.round(data.boost * 100)}%`;

    // Nearest landmark as the region name
    let near = 'Open sky';
    let best = 1100;
    for (const l of this.world.landmarks) {
      const d = Math.hypot(l.position.x - data.position.x, l.position.z - data.position.z);
      if (d < best) {
        best = d;
        near = l.name;
      }
    }
    if (data.position.y < 30) near = 'Cloud sea';
    this.regionEl.textContent = near;

    this.drawCompass(data.heading, data.position);
    this.drawMinimap(data.position, data.heading, data.target?.position ?? null);
  }

  private drawCompass(heading: number, pos: THREE.Vector3) {
    const c = this.compass;
    const g = c.getContext('2d')!;
    const w = c.width;
    const h = c.height;
    g.clearRect(0, 0, w, h);
    const pxPerRad = w / (Math.PI * 0.9);
    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.save();
    g.font = '600 22px "Avenir Next", "Segoe UI", sans-serif';
    g.textAlign = 'center';
    const labels: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (let deg = 0; deg < 360; deg += 15) {
      let d = THREE.MathUtils.degToRad(deg) - heading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      const x = w / 2 + d * pxPerRad;
      if (x < 0 || x > w) continue;
      const alpha = 1 - Math.abs(d) / (Math.PI * 0.45);
      g.globalAlpha = Math.max(0, alpha);
      g.fillStyle = '#fbf6ec';
      if (labels[deg]) {
        g.fillStyle = deg === 0 ? '#e8c27a' : '#fbf6ec';
        g.fillText(labels[deg], x, 30);
      } else {
        g.fillRect(x - 1, 14, 2, 10);
      }
    }
    // Landmarks as gold diamonds
    for (const l of this.world.landmarks) {
      const bearing = Math.atan2(l.position.x - pos.x, -(l.position.z - pos.z));
      let d = bearing - heading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      const x = w / 2 + d * pxPerRad;
      if (x < 0 || x > w) continue;
      g.globalAlpha = Math.max(0, 1 - Math.abs(d) / (Math.PI * 0.45));
      g.fillStyle = '#e8c27a';
      g.beginPath();
      g.moveTo(x, 40);
      g.lineTo(x + 6, 48);
      g.lineTo(x, 56);
      g.lineTo(x - 6, 48);
      g.fill();
    }
    g.globalAlpha = 1;
    g.fillStyle = '#e8c27a';
    g.beginPath();
    g.moveTo(w / 2 - 7, 0);
    g.lineTo(w / 2 + 7, 0);
    g.lineTo(w / 2, 9);
    g.fill();
    g.restore();
  }

  /** Draws the islands around a point. Shared by the minimap and the flight chart. */
  drawMap(
    c: HTMLCanvasElement,
    center: THREE.Vector3,
    range: number,
    rotate: number,
    mech: THREE.Vector3,
    heading: number,
    target: THREE.Vector3 | null,
    route?: THREE.Vector3[],
    labels = false,
  ) {
    const g = c.getContext('2d')!;
    const w = c.width;
    const s = w / 2 / range;
    g.clearRect(0, 0, w, w);
    g.save();
    g.translate(w / 2, w / 2);
    g.rotate(-rotate);
    const tx = (x: number) => (x - center.x) * s;
    const tz = (z: number) => (z - center.z) * s;
    if (route) {
      g.strokeStyle = 'rgba(232,194,122,0.35)';
      g.lineWidth = Math.max(1, w / 300);
      g.setLineDash([6, 6]);
      g.beginPath();
      route.forEach((p, i) => (i ? g.lineTo(tx(p.x), tz(p.z)) : g.moveTo(tx(p.x), tz(p.z))));
      g.closePath();
      g.stroke();
      g.setLineDash([]);
    }
    for (const isl of this.world.islands) {
      const x = tx(isl.x);
      const z = tz(isl.z);
      const r = isl.radius * s;
      if (Math.abs(x) > w || Math.abs(z) > w) continue;
      const alt = Math.min(1, Math.max(0, isl.y / 900));
      g.fillStyle = `rgba(${Math.round(120 + alt * 80)},${Math.round(160 + alt * 50)},${Math.round(110 + alt * 40)},0.85)`;
      g.beginPath();
      g.arc(x, z, Math.max(1.5, r), 0, Math.PI * 2);
      g.fill();
    }
    for (const pk of this.world.peaks) {
      const x = tx(pk.x);
      const z = tz(pk.z);
      if (Math.abs(x) > w || Math.abs(z) > w) continue;
      g.fillStyle = 'rgba(150,140,128,0.85)';
      g.beginPath();
      g.moveTo(x, z - Math.max(3, pk.radius * s * 0.9));
      g.lineTo(x + Math.max(2.5, pk.radius * s * 0.8), z + Math.max(2, pk.radius * s * 0.5));
      g.lineTo(x - Math.max(2.5, pk.radius * s * 0.8), z + Math.max(2, pk.radius * s * 0.5));
      g.fill();
    }
    for (const l of this.world.landmarks) {
      g.fillStyle = '#e8c27a';
      const x = tx(l.position.x);
      const z = tz(l.position.z);
      g.beginPath();
      g.arc(x, z, Math.max(3, w / 90), 0, Math.PI * 2);
      g.fill();
      if (labels) {
        g.save();
        g.translate(x, z);
        g.rotate(rotate);
        g.font = `600 ${Math.round(w / 40)}px "Avenir Next", "Segoe UI", sans-serif`;
        g.fillStyle = '#fbf6ec';
        g.textAlign = 'center';
        g.fillText(l.name, 0, -w / 60 - 4);
        g.restore();
      }
    }
    if (target) {
      g.strokeStyle = '#e8c27a';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(tx(target.x), tz(target.z), Math.max(5, w / 50), 0, Math.PI * 2);
      g.stroke();
    }
    // Mech arrow
    g.save();
    g.translate(tx(mech.x), tz(mech.z));
    g.rotate(heading);
    const a = Math.max(7, w / 36);
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.moveTo(0, -a);
    g.lineTo(a * 0.7, a * 0.8);
    g.lineTo(0, a * 0.4);
    g.lineTo(-a * 0.7, a * 0.8);
    g.closePath();
    g.fill();
    g.restore();
    g.restore();
  }

  private drawMinimap(pos: THREE.Vector3, heading: number, target: THREE.Vector3 | null) {
    this.drawMap(this.minimap, pos, 2600, heading, pos, heading, target);
  }

  private placeMarker(target: { position: THREE.Vector3; label: string } | null, camera: THREE.PerspectiveCamera) {
    const el = this.markerEl;
    if (!target) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    (el.firstElementChild as HTMLElement).textContent = target.label;
    const p = this.v.copy(target.position).project(camera);
    const behind = p.z > 1;
    let x = p.x;
    let y = p.y;
    if (behind) {
      x = -x;
      y = -y;
    }
    const onScreen = !behind && Math.abs(x) < 0.92 && Math.abs(y) < 0.88;
    if (!onScreen) {
      const m = Math.max(Math.abs(x) / 0.92, Math.abs(y) / 0.85, 1e-3);
      x /= m;
      y /= m;
      if (behind && Math.abs(y) < 0.85 && Math.abs(x) < 0.92) y = -0.85;
    }
    el.classList.toggle('edge', !onScreen);
    el.style.transform = `translate(${((x + 1) / 2) * innerWidth}px, ${((1 - y) / 2) * innerHeight}px)`;
  }
}
