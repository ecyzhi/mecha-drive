import * as THREE from 'three';
import { atmosphereUniforms, FOG_GLSL } from './atmosphere';
import { mulberry32 } from '../core/noise';

const NOISE_GLSL = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 6; i++) {
    s += a * vnoise(p);
    p = r * p * 2.03 + 11.7;
    a *= 0.5;
  }
  return s;
}
`;

const seaVert = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const seaFrag = /* glsl */ `
uniform float uTime;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform float uThreshold;
uniform float uOpacity;
uniform float uScale;
uniform vec2 uWind;
uniform float uOpaque;
varying vec3 vWorldPos;
${NOISE_GLSL}
${FOG_GLSL}

float field(vec2 p) {
  vec2 q = p + vec2(fbm(p * 0.5 + uTime * 0.01), fbm(p * 0.5 - 3.1)) * 1.4;
  return fbm(q);
}

void main() {
  vec2 p = vWorldPos.xz * uScale + uWind * uTime;
  float n = field(p);
  float e = 0.05;
  float nx = field(p + vec2(e, 0.0));
  float nz = field(p + vec2(0.0, e));
  vec3 nrm = normalize(vec3((n - nx) * 22.0, 1.0, (n - nz) * 22.0));

  float dens = smoothstep(uThreshold, uThreshold + 0.28, n);
  float diff = clamp(dot(nrm, uSunDir) * 0.9 + 0.25, 0.0, 1.0);
  float puff = smoothstep(0.25, 0.85, n);
  vec3 col = mix(uCloudShade, uCloudLit, clamp(diff * 0.75 + puff * 0.35, 0.0, 1.0));
  // Silver lining when looking toward the sun.
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  float rim = pow(max(dot(viewDir, uSunDir), 0.0), 6.0) * (1.0 - dens * 0.6);
  col += uSunColor * rim * 0.35;

  col *= 0.86;
  col = applyAtmosphere(col, vWorldPos, cameraPosition);
  float alpha = mix(dens * uOpacity, 1.0, uOpaque);
  if (uOpaque > 0.5) col = mix(col, applyAtmosphere(uCloudShade * 0.9, vWorldPos, cameraPosition), 1.0 - dens) ;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const puffVert = /* glsl */ `
attribute vec3 aOffset;
attribute vec2 aSize;
attribute float aSeed;
varying vec2 vUv;
varying vec3 vWorldPos;
varying float vSeed;
varying float vFade;
void main() {
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = aOffset + right * position.x * aSize.x + up * position.y * aSize.y;
  vWorldPos = wp;
  vUv = uv;
  vSeed = aSeed;
  float d = distance(aOffset, cameraPosition);
  vFade = smoothstep(aSize.x * 0.35, aSize.x * 1.1, d);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

const puffFrag = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
varying vec2 vUv;
varying vec3 vWorldPos;
varying float vSeed;
varying float vFade;
${FOG_GLSL}
void main() {
  vec2 uv = vUv;
  float flip = step(0.5, fract(vSeed * 7.13));
  uv.x = mix(uv.x, 1.0 - uv.x, flip);
  vec4 t = texture2D(uMap, uv);
  float a = t.a * vFade * smoothstep(0.5, 0.38, distance(vUv, vec2(0.5)));
  if (a < 0.01) discard;
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  float toSun = dot(viewDir, uSunDir);
  float light = clamp(vUv.y * 0.75 + 0.3 + uSunDir.y * 0.2, 0.0, 1.0) * t.r;
  vec3 col = mix(uCloudShade, uCloudLit, light);
  col += uSunColor * pow(max(toSun, 0.0), 5.0) * (1.0 - t.a) * 0.9;
  col = applyAtmosphere(col, vWorldPos, cameraPosition);
  gl_FragColor = vec4(col, a * 0.92);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function makePuffTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const rand = mulberry32(7);
  // Alpha: overlapping soft blobs. Red channel: self-shadowing (darker lower blobs).
  g.clearRect(0, 0, size, size);
  for (let i = 0; i < 26; i++) {
    const x = size * (0.3 + rand() * 0.4);
    const y = size * (0.42 + rand() * 0.22);
    const r = size * (0.1 + rand() * 0.1);
    const shade = Math.round(255 * (0.55 + 0.45 * (1 - y / size)));
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${shade},${shade},${shade},0.55)`);
    grad.addColorStop(1, `rgba(${shade},${shade},${shade},0)`);
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = true;
  return tex;
}

export interface CloudSystem {
  group: THREE.Group;
  update(camera: THREE.Camera): void;
  setPuffCount(n: number): void;
}

export function createClouds(puffPositions: THREE.Vector4[]): CloudSystem {
  const group = new THREE.Group();

  const layers: THREE.Mesh[] = [];
  const layerDefs = [
    { y: -60, threshold: 0.0, opacity: 1, scale: 0.0011, opaque: 1, wind: [0.02, 0.01] },
    { y: -15, threshold: 0.42, opacity: 0.85, scale: 0.0009, opaque: 0, wind: [0.03, 0.012] },
    { y: 25, threshold: 0.52, opacity: 0.7, scale: 0.0007, opaque: 0, wind: [0.04, 0.016] },
  ];
  const plane = new THREE.PlaneGeometry(60000, 60000, 1, 1).rotateX(-Math.PI / 2);
  for (const d of layerDefs) {
    const mat = new THREE.ShaderMaterial({
      vertexShader: seaVert,
      fragmentShader: seaFrag,
      uniforms: {
        ...atmosphereUniforms,
        uThreshold: { value: d.threshold },
        uOpacity: { value: d.opacity },
        uScale: { value: d.scale },
        uWind: { value: new THREE.Vector2(d.wind[0], d.wind[1]) },
        uOpaque: { value: d.opaque },
      },
      transparent: d.opaque === 0,
      depthWrite: d.opaque === 1,
      side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(plane, mat);
    m.position.y = d.y;
    m.frustumCulled = false;
    m.renderOrder = d.opaque ? -5 : 5;
    layers.push(m);
    group.add(m);
  }

  // Billboard cloud puffs drifting between the islands.
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  const n = puffPositions.length;
  const offsets = new Float32Array(n * 3);
  const sizes = new Float32Array(n * 2);
  const seeds = new Float32Array(n);
  puffPositions.forEach((p, i) => {
    offsets.set([p.x, p.y, p.z], i * 3);
    sizes.set([p.w, p.w * 0.55], i * 2);
    seeds[i] = (i * 0.618) % 1;
  });
  geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets, 3));
  geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 2));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
  geo.instanceCount = n;
  const puffMat = new THREE.ShaderMaterial({
    vertexShader: puffVert,
    fragmentShader: puffFrag,
    uniforms: { ...atmosphereUniforms, uMap: { value: makePuffTexture() } },
    transparent: true,
    depthWrite: false,
  });
  const puffs = new THREE.Mesh(geo, puffMat);
  puffs.frustumCulled = false;
  puffs.renderOrder = 10;
  group.add(puffs);

  return {
    group,
    update(camera) {
      // Keep the cloud planes centred on the camera so they never end.
      for (const l of layers) {
        l.position.x = Math.round(camera.position.x / 500) * 500;
        l.position.z = Math.round(camera.position.z / 500) * 500;
      }
    },
    setPuffCount(count) {
      geo.instanceCount = Math.min(n, count);
    },
  };
}
