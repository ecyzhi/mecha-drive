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
uniform float uTime;
uniform float uScale;
uniform float uAmp;
uniform vec2 uWind;
varying vec3 vWorldPos;
varying float vFade;
${NOISE_GLSL}
float fbm3(vec2 p) {
  float s = 0.0; float a = 0.5;
  mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = r * p * 2.03 + 11.7; a *= 0.5; }
  return s / 0.875;
}
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  float r = length(position.xz);
  vFade = 1.0 - smoothstep(4000.0, 15000.0, r);
  vec2 p = wp.xz * uScale + uWind * uTime;
  float n = fbm3(p);
  wp.y += pow(n, 1.5) * uAmp * vFade;
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const seaFrag = /* glsl */ `
uniform float uTime;
uniform float uScale;
uniform vec2 uWind;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
varying vec3 vWorldPos;
varying float vFade;
${NOISE_GLSL}
${FOG_GLSL}
float height(vec2 p) {
  return pow(fbm(p), 1.5);
}
void main() {
  vec2 p = vWorldPos.xz * uScale + uWind * uTime;
  float n = height(p);
  float e = 0.012;
  float nx = height(p + vec2(e, 0.0));
  float nz = height(p + vec2(0.0, e));
  float k = mix(4.0, 16.0, vFade);
  vec3 N = normalize(vec3((n - nx) * k / e * 0.02, 1.0, (n - nz) * k / e * 0.02));
  float h01 = smoothstep(0.12, 0.6, n);
  float wrap = clamp(dot(N, uSunDir) * 0.65 + 0.35, 0.0, 1.0);
  vec3 col = mix(uCloudShade, uCloudLit, clamp(h01 * 0.45 + wrap * 0.7, 0.0, 1.0));
  col *= 0.72 + 0.28 * h01; // valleys sit in shadow
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  float toSun = pow(max(dot(viewDir, uSunDir), 0.0), 5.0);
  col += uSunColor * toSun * (0.2 + 0.5 * (1.0 - h01)) * 0.6; // light glowing through thin edges
  col = applyAtmosphere(col, vWorldPos, cameraPosition);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const wispVert = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const wispFrag = /* glsl */ `
uniform float uTime;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform float uThreshold;
uniform float uOpacity;
uniform float uScale;
uniform vec2 uWind;
varying vec3 vWorldPos;
${NOISE_GLSL}
${FOG_GLSL}
void main() {
  vec2 p = vWorldPos.xz * uScale + uWind * uTime;
  float n = fbm(p + vec2(fbm(p * 0.5 + uTime * 0.01), 0.0));
  float dens = smoothstep(uThreshold, uThreshold + 0.3, n);
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  vec3 col = mix(uCloudShade, uCloudLit, 0.55 + 0.45 * n);
  col += uSunColor * pow(max(dot(viewDir, uSunDir), 0.0), 6.0) * 0.4;
  col = applyAtmosphere(col, vWorldPos, cameraPosition);
  float d = length(vWorldPos.xz - cameraPosition.xz);
  float a = dens * uOpacity * (1.0 - smoothstep(9000.0, 20000.0, d));
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function polarGrid(): THREE.BufferGeometry {
  const radii: number[] = [0];
  let r = 0;
  for (let i = 0; i < 80; i++) radii.push((r += 30));
  while (r < 34000) radii.push((r *= 1.055));
  const segs = 256;
  const pos: number[] = [0, 0, 0];
  const idx: number[] = [];
  for (let i = 1; i < radii.length; i++) {
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      pos.push(Math.cos(a) * radii[i], 0, Math.sin(a) * radii[i]);
    }
  }
  for (let j = 0; j < segs; j++) idx.push(0, 1 + ((j + 1) % segs), 1 + j);
  for (let i = 1; i < radii.length - 1; i++) {
    const a0 = 1 + (i - 1) * segs;
    const b0 = 1 + i * segs;
    for (let j = 0; j < segs; j++) {
      const a = a0 + j;
      const b = a0 + ((j + 1) % segs);
      const c = b0 + j;
      const d = b0 + ((j + 1) % segs);
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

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
  /** Volumetric clouds replace the wisps and puffs, and the mesh sea sinks below them. */
  setVolumetric(on: boolean): void;
}

export function createClouds(puffPositions: THREE.Vector4[]): CloudSystem {
  const group = new THREE.Group();

  const layers: THREE.Mesh[] = [];
  const seaMat = new THREE.ShaderMaterial({
    vertexShader: seaVert,
    fragmentShader: seaFrag,
    uniforms: {
      ...atmosphereUniforms,
      uScale: { value: 0.0012 },
      uAmp: { value: 240 },
      uWind: { value: new THREE.Vector2(0.02, 0.008) },
    },
  });
  const sea = new THREE.Mesh(polarGrid(), seaMat);
  sea.position.y = -150;
  sea.frustumCulled = false;
  sea.renderOrder = -5;
  layers.push(sea);
  group.add(sea);

  const wispMat = new THREE.ShaderMaterial({
    vertexShader: wispVert,
    fragmentShader: wispFrag,
    uniforms: {
      ...atmosphereUniforms,
      uThreshold: { value: 0.5 },
      uOpacity: { value: 0.55 },
      uScale: { value: 0.0006 },
      uWind: { value: new THREE.Vector2(0.04, 0.016) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const wisps = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2), wispMat);
  wisps.position.y = 70;
  wisps.frustumCulled = false;
  wisps.renderOrder = 5;
  layers.push(wisps);
  group.add(wisps);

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
        l.position.x = Math.round(camera.position.x / 30) * 30;
        l.position.z = Math.round(camera.position.z / 30) * 30;
      }
    },
    setPuffCount(count) {
      geo.instanceCount = Math.min(n, count);
    },
    setVolumetric(on) {
      wisps.visible = !on;
      puffs.visible = !on;
      sea.position.y = on ? -280 : -150;
    },
  };
}
