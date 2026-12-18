// Renders three standing mechs (front three-quarter, left profile, back) on a grey studio
// backdrop at 1536x768, matching the layout of the concept turnaround sheet.
// Query: ?pose=flight shows the flight pose instead; ?paint=<id> picks a paint; ?mask=1 draws
// a flat white silhouette on black, for tools/silhouette.cjs.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Mech, PAINTS } from '../src/mech/mech';

const W = 1536;
const H = 768;
const params = new URLSearchParams(location.search);
const flying = params.get('pose') === 'flight';
const mask = params.get('mask') === '1';

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H);
renderer.setPixelRatio(1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#c9c9c9');
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.35;

scene.add(new THREE.HemisphereLight('#ffffff', '#7a7a7a', 0.6));
const key = new THREE.DirectionalLight('#ffffff', 2.8);
key.position.set(-8, 14, 12);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -16, right: 16, top: 12, bottom: -2, near: 1, far: 60 });
scene.add(key);
const rim = new THREE.DirectionalLight('#ffffff', 1.0);
rim.position.set(10, 6, -10);
scene.add(rim);

const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 40), new THREE.ShadowMaterial({ opacity: 0.18 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

// Mech front faces -Z. Turn each copy toward the camera (+Z): a front three-quarter,
// a profile facing left, and the back.
const views = [
  { x: -7, ry: Math.PI + 0.7 },
  { x: 0, ry: Math.PI / 2 },
  { x: 7.5, ry: 0 },
];
const paint = PAINTS.find((p) => p.id === params.get('paint')) ?? PAINTS[0];
const mechs = views.map((v) => {
  const m = new Mech();
  m.setPaint(paint);
  m.root.position.set(v.x, 0, 0);
  m.root.rotation.y = v.ry;
  m.root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).receiveShadow = true;
  });
  scene.add(m.root);
  return m;
});
if (flying) mechs.forEach((m) => (m.root.position.y = 5));
await Promise.all(mechs.map((m) => m.ready));

if (mask) {
  renderer.toneMapping = THREE.NoToneMapping;
  scene.background = new THREE.Color('#000000');
  scene.overrideMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  floor.visible = false;
  // Flames and energy sheets are additive light, not part of the outline.
  scene.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if ((o as THREE.Mesh).isMesh && m && m.blending === THREE.AdditiveBlending) o.visible = false;
  });
}

// Long lens from far away, like the sheet's near-orthographic views.
const camera = new THREE.PerspectiveCamera(16, W / H, 1, 400);
camera.position.set(0, 5.4, 43.7);
camera.lookAt(0, 5.4, 0);

const state = { throttle: 0.5, boost: false, speed: 120, rollRate: 0, pitchRate: 0, landed: !flying };
for (let i = 0; i < 400; i++) mechs.forEach((m) => m.update(1 / 30, state));
if (mask) {
  renderer.render(scene, camera);
} else {
  // Soft contact shadows (ambient occlusion) in the creases, like the sheet's studio render.
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const ao = new GTAOPass(scene, camera, W, H);
  ao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1.5, scale: 1.2 });
  ao.blendIntensity = 0.85;
  composer.addPass(ao);
  composer.addPass(new OutputPass());
  composer.render();
}
(window as unknown as { __ready: boolean }).__ready = true;
