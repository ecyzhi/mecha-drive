import './style.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Input } from './core/input';
import { CameraRig } from './core/cameraRig';
import { loadSettings, saveSettings, type Quality } from './core/settings';
import { SKY_PRESETS, applyPresetToUniforms, atmosphereUniforms, sunDirection, type SkyPresetId } from './world/atmosphere';
import { createSky } from './world/sky';
import { createWorld, type Landmark } from './world/world';
import { foliageClear, rockTextureReady } from './world/karst';
import { CloudPass, LightShaftPass, createCloudNoise } from './world/volumetric';
import { Mech, PAINTS, type Paint } from './mech/mech';
import { FlightModel, LANDING_RANGE } from './mech/flight';
import { Trail } from './mech/trail';
import { AudioEngine } from './audio/audio';
import { Hud } from './ui/hud';
import { RingRun, formatTime } from './modes/ringRun';
import { createGradePass } from './core/grade';

// Make the built-in fog match the custom shaders' softer curve.
THREE.ShaderChunk.fog_fragment = THREE.ShaderChunk.fog_fragment.replace(
  'float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );',
  'float fogFactor = 1.0 - exp( - pow( vFogDepth * fogDensity, 1.35 ) );',
);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const settings = loadSettings();

// ---------- Renderer ----------
const canvas = $<HTMLCanvasElement>('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 1, 40000);
camera.position.set(0, 500, 1600);

// HDR target with a float depth texture, so the cloud pass knows where the scene geometry is.
const sceneRT = new THREE.WebGLRenderTarget(innerWidth, innerHeight, {
  type: THREE.HalfFloatType,
  depthTexture: new THREE.DepthTexture(innerWidth, innerHeight, THREE.FloatType),
});
const composer = new EffectComposer(renderer, sceneRT);
composer.addPass(new RenderPass(scene, camera));
const cloudPass = new CloudPass(camera, () => createCloudNoise(64));
composer.addPass(cloudPass);
const shaftPass = new LightShaftPass(camera);
shaftPass.strength = 1.05;
composer.addPass(shaftPass);
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.4, 0.5, 0.95);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const grade = createGradePass();
composer.addPass(grade);
// Step budget, step growth with distance, and cloud buffer resolution per graphics level.
const CLOUD_QUALITY: Record<Quality, [number, number, number]> = {
  low: [0, 0, 0.5],
  medium: [56, 0.024, 0.5],
  high: [96, 0.016, 0.5],
  ultra: [128, 0.011, 0.75],
};

// Share of trees drawn and how far their and the rocks' fine detail reaches, per graphics level.
const SCENERY_DETAIL: Record<Quality, [number, number]> = {
  low: [0.7, 0.4],
  medium: [0.85, 0.7],
  high: [1, 1],
  ultra: [1, 1.6],
};

let resolutionScale = 1;
function basePixelRatio(q: Quality) {
  const dpr = window.devicePixelRatio || 1;
  return q === 'low' ? 0.7 : q === 'medium' ? 1 : q === 'high' ? Math.min(dpr, 1.5) : Math.min(dpr, 2);
}
/**
 * Dynamic resolution. Each change reallocates every buffer, which is itself a hitch, so it
 * settles instead of hunting: a level that was too slow is not tried again, and when fewer
 * pixels don't help (a display or battery saver capping the frame rate), it gives up.
 */
const resolution = {
  slow: 0,
  fast: 0,
  ceiling: 1,
  /** Frame rate before the last cut, and the time and frames since, to see if it helped. */
  before: 0,
  since: 0,
  frames: 0,
  stuck: false,
  reset() {
    this.slow = this.fast = this.before = 0;
    this.ceiling = 1;
    this.stuck = false;
  },
  /** Called about twice a second with the frame rate over that time. */
  sample(fps: number, seconds: number) {
    if (this.stuck) return;
    if (this.before) {
      this.since += seconds;
      this.frames += fps * seconds;
      if (this.since < 4) return;
      const helped = this.frames / this.since > this.before * 1.04;
      this.before = 0;
      if (helped) return;
      this.stuck = true;
      resolutionScale = Math.min(1, resolutionScale + 0.15);
      resize();
      return;
    }
    this.slow = fps < 50 ? this.slow + seconds : 0;
    this.fast = fps > 58 ? this.fast + seconds : 0;
    if (this.slow > 2 && resolutionScale > 0.55) {
      this.before = fps;
      this.since = this.frames = 0;
      resolutionScale = Math.max(0.55, resolutionScale - 0.15);
      this.ceiling = resolutionScale + 0.1;
    } else if (this.fast > 5 && resolutionScale < this.ceiling - 0.01) {
      resolutionScale = Math.min(this.ceiling, resolutionScale + 0.1);
    } else return;
    this.slow = this.fast = 0;
    resize();
  },
};

function resize() {
  const base = basePixelRatio(settings.quality);
  const pr = base * resolutionScale;
  // With post-processing, dynamic resolution only shrinks the internal buffers, so the
  // canvas itself is never reallocated mid-flight (which would flash a blank frame).
  renderer.setPixelRatio(settings.quality === 'low' ? pr : base);
  renderer.setSize(innerWidth, innerHeight, false);
  composer.setPixelRatio(pr);
  composer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

// ---------- Lights and sky ----------
const sun = new THREE.DirectionalLight('#ffffff', 3);
sun.castShadow = true;
sun.shadow.camera.left = sun.shadow.camera.bottom = -140;
sun.shadow.camera.right = sun.shadow.camera.top = 140;
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 1600;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.6;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight('#bcd6f0', '#5d6a62', 0.75);
scene.add(hemi);
const sky = createSky();
scene.add(sky);
scene.fog = new THREE.FogExp2('#c9dceb', 0.0001);

const pmrem = new THREE.PMREMGenerator(renderer);
let envRT: THREE.WebGLRenderTarget | null = null;
function applySky(id: SkyPresetId) {
  const p = SKY_PRESETS[id];
  applyPresetToUniforms(p);
  sun.color.set(p.sunColor);
  sun.intensity = p.sunIntensity;
  hemi.color.set(p.hemiSky);
  hemi.groundColor.set(p.hemiGround);
  (scene.fog as THREE.FogExp2).color.set(p.fog);
  (scene.fog as THREE.FogExp2).density = p.fogDensity;
  renderer.toneMappingExposure = p.exposure;
  // Reflections for the mech's metal come from the sky itself.
  const envScene = new THREE.Scene();
  const envSky = createSky();
  envScene.add(envSky);
  envRT?.dispose();
  envRT = pmrem.fromScene(envScene, 0.02);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.8;
}

function applyQuality(q: Quality) {
  settings.quality = q;
  resolutionScale = 1;
  resolution.reset();
  renderer.shadowMap.enabled = q !== 'low';
  const size = q === 'ultra' ? 4096 : q === 'high' ? 2048 : 1024;
  if (sun.shadow.mapSize.x !== size) {
    sun.shadow.mapSize.set(size, size);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  }
  const fancy = q !== 'low';
  bloom.enabled = fancy;
  bloom.strength = q === 'ultra' ? 0.55 : 0.4;
  bloom.threshold = 1.8; // bright cloud tops should not haze the whole frame
  cloudPass.enabled = fancy;
  shaftPass.enabled = fancy;
  cloudPass.setQuality(...CLOUD_QUALITY[q]);
  world?.setDetail(...SCENERY_DETAIL[q]);
  world?.clouds.setVolumetric(fancy);
  world?.clouds.setPuffCount(q === 'low' ? 300 : q === 'medium' ? 600 : 100000);
  resize();
}

// ---------- Game objects ----------
const input = new Input(canvas);
const rig = new CameraRig(camera);
const audio = new AudioEngine();
const flight = new FlightModel();
/** Uploads a loaded part's textures one frame at a time and compiles its shader in the background. */
async function prepareMesh(mesh: THREE.Mesh) {
  const m = mesh.material as THREE.MeshStandardMaterial;
  for (const t of new Set([m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap, m.aoMap])) {
    if (!t) continue;
    await new Promise(requestAnimationFrame);
    renderer.initTexture(t);
  }
  await compileShaders(mesh);
}
/** Compiles an object's shaders in the background, side by side, instead of one by one when first drawn. */
function compileShaders(o: THREE.Object3D) {
  // Shaders differ between drawing to the screen (Low) and to the post-processing buffer.
  const target = renderer.getRenderTarget();
  renderer.setRenderTarget(settings.quality === 'low' ? null : sceneRT);
  const compiled = renderer.compileAsync(o, camera, scene);
  renderer.setRenderTarget(target);
  return compiled;
}
const mech = new Mech(prepareMesh);
const trails = [new Trail(34, 0.32), new Trail(34, 0.32)];
let world: ReturnType<typeof createWorld>;
let hud: Hud;
let rings: RingRun;
let routePts: THREE.Vector3[] = [];

type State = 'title' | 'flight' | 'photo';
let state: State = 'title';
let mode: 'free' | 'rings' = 'free';
let paused = false;
let sessionActive = false;
let autopilot: { kind: 'route' } | { kind: 'landmark'; landmark: Landmark } | null = null;
let apT = 0;
const discovered = new Set<string>();

function currentPaint(): Paint {
  const base = PAINTS.find((p) => p.id === settings.paint) ?? PAINTS[0];
  return settings.customColor ? { ...base, primary: settings.customColor } : base;
}
function applyPaint() {
  const p = currentPaint();
  mech.setPaint(p);
  trails.forEach((t) => t.setColor(new THREE.Color(p.trail)));
}

// ---------- UI wiring ----------
const titleEl = $('title');
const hudEl = $('hud');
const touchEl = $('touch');
const photoBar = $('photoBar');
const chartEl = $('chart');
const isTouch = matchMedia('(pointer: coarse)').matches;

function openDialog(id: string) {
  const d = $<HTMLDialogElement>(id);
  if (!d.open) d.showModal();
}
document.querySelectorAll<HTMLElement>('[data-open]').forEach((b) => (b.onclick = () => openDialog(b.dataset.open!)));
document.querySelectorAll<HTMLElement>('[data-close]').forEach(
  (b) =>
    (b.onclick = () => {
      const id = b.dataset.close!;
      const el = $(id);
      if (el instanceof HTMLDialogElement) el.close();
      else el.hidden = true;
    }),
);
document.querySelectorAll<HTMLElement>('[data-go]').forEach(
  (b) =>
    (b.onclick = () => {
      audio.start();
      const go = b.dataset.go;
      if (go === 'resume') resume();
      else startFlight(go === 'rings' ? 'rings' : 'free');
    }),
);
document.querySelectorAll<HTMLElement>('[data-act]').forEach((b) => (b.onclick = () => input.emit(b.dataset.act as never)));

function updateBest() {
  $('bestTime').textContent = settings.bestRingTime ? `Best ring run · ${formatTime(settings.bestRingTime)}` : '';
}

// Hangar
const paintsEl = $('paints');
function renderPaints() {
  paintsEl.innerHTML = '';
  for (const p of PAINTS) {
    const b = document.createElement('button');
    b.className = 'paint' + (p.id === settings.paint ? ' on' : '');
    b.innerHTML = `<span class="swatch"><i style="background:${p.primary}"></i><i style="background:${p.secondary}"></i><i style="background:${p.glow}"></i></span>${p.name}`;
    b.onclick = () => {
      settings.paint = p.id;
      settings.customColor = '';
      ($('customColor') as HTMLInputElement).value = p.primary;
      saveSettings(settings);
      applyPaint();
      renderPaints();
    };
    paintsEl.appendChild(b);
  }
}
const customColor = $<HTMLInputElement>('customColor');
customColor.oninput = () => {
  settings.customColor = customColor.value;
  saveSettings(settings);
  applyPaint();
};

// Settings
const qualitySel = $<HTMLSelectElement>('quality');
const skySel = $<HTMLSelectElement>('skySel');
const invertEl = $<HTMLInputElement>('invert');
const assistEl = $<HTMLInputElement>('assist');
const musicEl = $<HTMLInputElement>('music');
const fpsEl = $<HTMLInputElement>('fps');
qualitySel.value = settings.quality;
skySel.value = settings.sky;
invertEl.checked = settings.invertPitch;
assistEl.checked = settings.assist;
musicEl.checked = settings.music;
fpsEl.checked = settings.showFps;
qualitySel.onchange = () => {
  applyQuality(qualitySel.value as Quality);
  saveSettings(settings);
};
skySel.onchange = () => {
  settings.sky = skySel.value as SkyPresetId;
  applySky(settings.sky);
  saveSettings(settings);
};
invertEl.onchange = () => {
  settings.invertPitch = input.invertPitch = invertEl.checked;
  saveSettings(settings);
};
assistEl.onchange = () => {
  settings.assist = flight.assist = assistEl.checked;
  hud?.setStatus(flight.assist ? 'Flight assist on' : 'Flight assist off');
  saveSettings(settings);
};
musicEl.onchange = () => {
  settings.music = musicEl.checked;
  audio.setMusic(settings.music);
  saveSettings(settings);
};
fpsEl.onchange = () => {
  settings.showFps = fpsEl.checked;
  $('fpsMeter').hidden = !settings.showFps;
  saveSettings(settings);
};

// Dialogs pause the simulation.
const anyOverlayOpen = () =>
  [...document.querySelectorAll('dialog')].some((d) => (d as HTMLDialogElement).open) || !chartEl.hidden;

// Chart
function openChart() {
  if (state !== 'flight') return;
  chartEl.hidden = false;
  const list = $('chartList');
  list.innerHTML = '';
  const tour = document.createElement('button');
  tour.textContent = 'Autopilot tour';
  tour.onclick = () => {
    chartEl.hidden = true;
    engageAutopilot({ kind: 'route' });
  };
  list.appendChild(tour);
  for (const l of world.landmarks) {
    const b = document.createElement('button');
    b.textContent = l.name;
    b.onclick = () => {
      chartEl.hidden = true;
      engageAutopilot({ kind: 'landmark', landmark: l });
    };
    list.appendChild(b);
  }
  hud.drawMap($('chartMap') as HTMLCanvasElement, new THREE.Vector3(0, 0, -300), 4600, 0, flight.position, flight.heading, null, routePts, true);
}

function engageAutopilot(a: NonNullable<typeof autopilot>) {
  if (state !== 'flight') return;
  autopilot = a;
  if (a.kind === 'route') {
    // Start from the nearest point of the route.
    let best = Infinity;
    routePts.forEach((p, i) => {
      const d = p.distanceToSquared(flight.position);
      if (d < best) {
        best = d;
        apT = i / routePts.length;
      }
    });
    hud.toast('Autopilot', 'Touring the islands · steer to take over');
  } else hud.toast('Autopilot', `Flying to ${a.landmark.name}`);
  document.querySelector('[data-act="autopilot"]')?.classList.add('on');
}
function disengageAutopilot(msg = true) {
  if (!autopilot) return;
  autopilot = null;
  document.querySelector('[data-act="autopilot"]')?.classList.remove('on');
  if (msg) hud.toast('Manual control');
}

// ---------- Flow ----------
function resetMech(pos: THREE.Vector3, look?: THREE.Vector3) {
  flight.reset(pos, 0);
  if (look) {
    const d = look.clone().sub(pos);
    flight.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-d.x, -d.z));
  }
  trails.forEach((t) => t.reset(pos));
  rig.snap();
}

function startFlight(m: 'free' | 'rings') {
  mode = m;
  state = 'flight';
  paused = false;
  sessionActive = true;
  disengageAutopilot(false);
  titleEl.hidden = true;
  hudEl.hidden = false;
  touchEl.hidden = !isTouch;
  input.enabled = true;
  rig.mode = 'chase';
  if (m === 'rings') {
    const sp = rings.startPose();
    resetMech(sp.position, sp.look);
    rings.start();
    $('trial').hidden = false;
    hud.toast('Ring run', `Fly through ${rings.count} rings as fast as you can`, 3.5);
  } else {
    rings.stop();
    $('trial').hidden = true;
    resetMech(world.start.position);
    hud.toast('Free flight', 'Explore the sea of clouds', 3);
  }
  flashFade();
  document.querySelector<HTMLElement>('[data-go="resume"]')?.remove();
}

function resume() {
  state = 'flight';
  rig.mode = 'chase';
  paused = false;
  titleEl.hidden = true;
  hudEl.hidden = false;
  touchEl.hidden = !isTouch;
}

function showTitle() {
  if (state === 'photo') exitPhoto();
  state = 'title';
  titleEl.hidden = false;
  hudEl.hidden = true;
  touchEl.hidden = true;
  chartEl.hidden = true;
  updateBest();
  const menu = titleEl.querySelector('.menu')!;
  if (sessionActive && !menu.querySelector('[data-go="resume"]')) {
    const b = document.createElement('button');
    b.className = 'primary';
    b.dataset.go = 'resume';
    b.textContent = 'Resume';
    b.onclick = () => resume();
    menu.prepend(b);
    menu.querySelector('[data-go="free"]')?.classList.remove('primary');
  }
}

function flashFade() {
  const f = $('fade');
  f.classList.add('on');
  setTimeout(() => f.classList.remove('on'), 120);
}

function enterPhoto() {
  if (state !== 'flight') return;
  state = 'photo';
  rig.photo = true;
  hudEl.hidden = true;
  touchEl.hidden = true;
  photoBar.hidden = false;
}
function exitPhoto() {
  rig.photo = false;
  photoBar.hidden = true;
  state = 'flight';
  hudEl.hidden = false;
  touchEl.hidden = !isTouch;
}
$('exitPhoto').onclick = exitPhoto;
$('savePhoto').onclick = () => {
  photoBar.hidden = true;
  renderFrame();
  canvas.toBlob((blob) => {
    photoBar.hidden = false;
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `mecha-drive-${Date.now()}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, 'image/png');
};

// Keyboard actions
input.on('pause', () => {
  if (state === 'photo') return exitPhoto();
  if (!chartEl.hidden) {
    chartEl.hidden = true;
    return;
  }
  if (state === 'flight') showTitle();
  else if (sessionActive) resume();
});
input.on('chart', () => {
  if (!chartEl.hidden) chartEl.hidden = true;
  else openChart();
});
input.on('autopilot', () => (autopilot ? disengageAutopilot() : engageAutopilot({ kind: 'route' })));
input.on('camera', () => state !== 'title' && hud.toast(rig.cycle(), '', 1.4));
input.on('photo', () => (state === 'photo' ? exitPhoto() : enterPhoto()));
input.on('hud', () => document.body.classList.toggle('hud-hidden'));
input.on('help', () => openDialog('help'));
input.on('audio', () => {
  audio.start();
  audio.setMuted(!audio.muted);
  $('audioBtn').classList.toggle('on', !audio.muted);
  hud?.toast(audio.muted ? 'Sound off' : 'Sound on', '', 1.2);
});
input.on('fullscreen', () => {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen?.();
});
input.on('reset', () => state === 'flight' && startFlight(mode));
input.on('mode', () => state === 'flight' && startFlight(mode === 'free' ? 'rings' : 'free'));
input.on('land', () => {
  if (state !== 'flight') return;
  if (autopilot) disengageAutopilot(false);
  if (flight.landed) flight.takeOff();
  else if (flight.approaching) flight.cancelLanding();
  else if (!flight.startLanding(world)) hud.toast('Nothing to land on', `Fly over a summit or island, within ${LANDING_RANGE} m`);
});
canvas.addEventListener('pointerdown', () => audio.start());

flight.onEvent = (e) => {
  if (state !== 'flight') return;
  if (e === 'bump') {
    audio.thud();
    hud.toast('Impact', '', 0.9);
  } else if (e === 'landing') {
    hud.toast('Landing', 'Press L again to abort', 1.6);
  } else if (e === 'landabort') {
    hud.toast('Landing aborted', '', 1.2);
  } else if (e === 'land') {
    // Turn to face the sun so the landed camera, in front of the mech, sees it lit.
    sunDirection(SKY_PRESETS[settings.sky], tmp);
    flight.faceHeading = Math.atan2(tmp.x, -tmp.z);
    hud.toast('Landed', 'Drag to look around · L, Space or Shift to take off');
    audio.thud();
  } else if (e === 'takeoff') {
    audio.whoosh();
    hud.toast('Take off', '', 1.2);
  } else if (e === 'cloudfloor') hud.toast('Cloud sea below', 'Pull up', 1.6);
  else if (e === 'boundary') hud.toast('Edge of the chart', 'Turning back', 1.6);
};

// ---------- Main loop ----------
const timer = new THREE.Timer();
timer.connect(document);
let elapsed = 0;
let fpsFrames = 0;
let fpsTime = 0;
let wasBoosting = false;
let landCheck = 0;
const landBtn = document.querySelector<HTMLElement>('[data-act="land"]');
const sunDir = new THREE.Vector3();
const tmp = new THREE.Vector3();

function renderFrame() {
  if (settings.quality !== 'low') composer.render();
  else renderer.render(scene, camera);
}

function tick() {
  timer.update();
  const dt = Math.min(timer.getDelta(), 1 / 20);
  elapsed += dt;
  atmosphereUniforms.uTime.value = elapsed;
  paused = anyOverlayOpen() || (state === 'title' && sessionActive);

  const simulate = state !== 'photo' && !paused;
  if (simulate) {
    if (state === 'title') {
      // Attract mode: the mech tours the islands on its own.
      apT = (apT + dt * 0.0045) % 1;
      flight.steerTowards(world.route.getPointAt((apT + 0.02) % 1), dt);
    } else if (autopilot) {
      const raw = input.read();
      if (Math.abs(raw.pitch) + Math.abs(raw.roll) > 0.35) disengageAutopilot();
      else if (autopilot.kind === 'route') {
        // Advance along the route at roughly the mech's speed.
        apT = (apT + (flight.speed * dt) / world.route.getLength()) % 1;
        flight.steerTowards(world.route.getPointAt((apT + 0.025) % 1), dt);
      } else {
        const target = autopilot.landmark.position.clone().add(new THREE.Vector3(0, 160, 0));
        flight.steerTowards(target, dt);
        if (flight.position.distanceTo(target) < 450) {
          hud.toast('Arrived', autopilot.landmark.name);
          disengageAutopilot(false);
        }
      }
    } else {
      flight.update(dt, input.read(), world);
    }
  }

  // Mech transform
  mech.root.position.copy(flight.position);
  mech.root.quaternion.copy(flight.quaternion);
  const boosting = flight.boosting && state === 'flight' && !autopilot;
  if (boosting && !wasBoosting) audio.whoosh();
  wasBoosting = boosting;
  if (simulate) {
    mech.update(dt, {
      throttle: flight.throttle,
      boost: boosting,
      speed: flight.speed,
      rollRate: flight.rollRate,
      pitchRate: flight.pitchRate,
      landed: flight.landed || (flight.approaching && flight.altitude(world) < 45),
    });
  }

  // Light up the Land button while there is ground within reach below.
  if (state === 'flight' && (landCheck = (landCheck + 1) % 8) === 0) {
    const canLand = flight.landed || flight.approaching || flight.altitude(world) <= LANDING_RANGE;
    landBtn?.classList.toggle('on', canLand);
    if (landBtn) landBtn.textContent = flight.landed ? 'Take off' : 'Land';
    // No aiming while standing: the reticle would sit on the mech.
    document.body.classList.toggle('landed', flight.landed);
  }

  // Camera
  if (state === 'title') rig.mode = 'cinematic';
  rig.title = state === 'title';
  rig.landed = flight.landed && state !== 'title';
  rig.update(dt, flight.position, flight.quaternion, flight.speed, boosting, input, (x, z) => world.groundAt(x, z));
  // Keep leaves out of the way between the camera and the mech (its collar when standing, so the
  // 4 m round it takes in the head and shoulders).
  foliageClear.uClearTo.value.copy(flight.position).y += flight.landed ? 7.5 : 0;

  // Trails
  mech.root.updateMatrixWorld(true);
  trails.forEach((t, i) => {
    if (simulate) t.update(mech.trailAnchors[i].getWorldPosition(tmp), camera.position);
    t.setStrength(flight.landed ? 0 : Math.min(1, flight.speed / 120));
  });

  // Sun shadow follows the mech
  sunDirection(SKY_PRESETS[settings.sky], sunDir);
  sun.position.copy(flight.position).addScaledVector(sunDir, 700);
  sun.target.position.copy(flight.position);

  world.update(elapsed, camera);

  // Ring run
  if (state === 'flight' && mode === 'rings' && simulate) {
    const r = rings.update(dt, flight.position, elapsed);
    if (r === 'pass') {
      audio.chime(rings.index);
      hud.toast(`${rings.index} / ${rings.count}`, '', 0.8);
    } else if (r === 'finish') {
      audio.chime(5);
      const t = rings.time;
      const best = settings.bestRingTime;
      if (!best || t < best) {
        settings.bestRingTime = t;
        saveSettings(settings);
        hud.toast('New best', formatTime(t), 5);
      } else hud.toast('Finished', `${formatTime(t)} · best ${formatTime(best)}`, 5);
    }
    $('trialRings').textContent = `${Math.min(rings.index, rings.count)} / ${rings.count}`;
    $('trialTime').textContent = formatTime(rings.time);
  } else rings.update(0, flight.position, elapsed);

  // Landmark discovery
  if (state === 'flight') {
    for (const l of world.landmarks) {
      if (!discovered.has(l.id) && l.position.distanceTo(flight.position) < 700) {
        discovered.add(l.id);
        hud.toast(l.name, 'Discovered', 2.6);
      }
    }
  }

  // HUD
  if (state === 'flight') {
    let target: { position: THREE.Vector3; label: string } | null = null;
    if (mode === 'rings' && rings.next) target = { position: rings.next, label: 'Next ring' };
    else if (autopilot?.kind === 'landmark') target = { position: autopilot.landmark.position, label: autopilot.landmark.name };
    hud.update(dt, {
      position: flight.position,
      heading: flight.heading,
      speed: flight.speed,
      throttle: flight.throttle,
      boost: flight.boostEnergy,
      stick: input.stick,
      target,
      camera,
    });
  }

  audio.update(dt, state === 'title' ? 100 : flight.speed, flight.throttle, boosting, flight.landed);

  renderFrame();

  // Frame-rate monitor and dynamic resolution
  const real = timer.getDelta();
  if (real > 0.5) fpsFrames = fpsTime = 0; // the tab was hidden; not a slow frame
  else {
    fpsFrames++;
    fpsTime += real;
  }
  if (fpsTime >= 0.5) {
    const fps = fpsFrames / fpsTime;
    if (settings.showFps) $('fpsMeter').textContent = `${Math.round(fps)} fps · ${Math.round(resolutionScale * 100)}% res`;
    resolution.sample(fps, fpsTime);
    fpsFrames = 0;
    fpsTime = 0;
  }
}

// ---------- Boot ----------
/**
 * Draws every object once, on screen or not, behind the loading screen. Otherwise shaders
 * compile and meshes upload the first time you turn toward them, which shows as a stutter.
 */
function warmUp() {
  const culled: THREE.Object3D[] = [];
  scene.traverse((o) => {
    if (!o.frustumCulled) return;
    o.frustumCulled = false;
    culled.push(o);
  });
  renderFrame();
  for (const o of culled) o.frustumCulled = true;
}

async function boot() {
  world = createWorld();
  scene.add(world.group);
  hud = new Hud(world);
  rings = new RingRun(world.route);
  scene.add(rings.group);
  routePts = world.route.getSpacedPoints(200);
  scene.add(mech.root);
  trails.forEach((t) => scene.add(t.mesh));
  applySky(settings.sky);
  applyQuality(settings.quality);
  applyPaint();
  renderPaints();
  customColor.value = settings.customColor || currentPaint().primary;
  input.invertPitch = settings.invertPitch;
  flight.assist = settings.assist;
  audio.setMusic(settings.music);
  $('fpsMeter').hidden = !settings.showFps;
  input.bindTouch($('tstick'), $('tknob'), $('tboost'), $('tup'), $('tdown'));
  hud.setStatus(flight.assist ? 'Flight assist on' : 'Flight assist off');

  // Attract mode starts on the tour route.
  apT = 0.95;
  resetMech(world.route.getPointAt(apT), world.route.getPointAt((apT + 0.02) % 1));
  showTitle();
  const passes = new THREE.Group();
  if (settings.quality !== 'low') for (const m of [...cloudPass.materials, ...shaftPass.materials]) passes.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m));
  // The rock texture is small, but give it a few seconds so the cliffs don't pop in once flying.
  await Promise.all([compileShaders(scene), compileShaders(passes), Promise.race([rockTextureReady, new Promise((r) => setTimeout(r, 4000))])]);
  warmUp();
  renderer.setAnimationLoop(tick);
  // Hide the loader once the first frames have been drawn (shaders compiled).
  requestAnimationFrame(() => requestAnimationFrame(() => $('loading').classList.add('done')));
  // The far mountains are built once the title is up, off the loading screen's clock.
  setTimeout(() => world.buildDeferred(), 300);
  (window as unknown as { __mecha: unknown }).__mecha = { flight, world, rig, startFlight, state: () => state, passes: { cloudPass, shaftPass, bloom, grade }, camera, mech, renderer, scene };
}

requestAnimationFrame(() => setTimeout(() => void boot(), 30));
