import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { atmosphereUniforms } from './atmosphere';

/* ------------------------------------------------------------------ */
/* Tiling 3D noise: R = Perlin-Worley (cloud shapes), G = Worley fbm   */
/* (detail erosion). Generated once on the CPU.                        */
/* ------------------------------------------------------------------ */

function hash3(x: number, y: number, z: number, seed: number) {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + seed * 974634223) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** Tiling Worley noise (1 - distance to nearest feature point) with `cells` cells per side. */
function worley(x: number, y: number, z: number, cells: number, seed: number) {
  const px = x * cells;
  const py = y * cells;
  const pz = z * cells;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const iz = Math.floor(pz);
  let best = 9;
  for (let dz = -1; dz <= 1; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx;
        const cy = iy + dy;
        const cz = iz + dz;
        const wx = mod(cx, cells);
        const wy = mod(cy, cells);
        const wz = mod(cz, cells);
        const fx = cx + hash3(wx, wy, wz, seed) - px;
        const fy = cy + hash3(wx, wy, wz, seed + 1) - py;
        const fz = cz + hash3(wx, wy, wz, seed + 2) - pz;
        const d = fx * fx + fy * fy + fz * fz;
        if (d < best) best = d;
      }
  return 1 - Math.min(1, Math.sqrt(best));
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** Tiling value noise with `period` lattice cells per side. */
function vnoise(x: number, y: number, z: number, period: number, seed: number) {
  const px = x * period;
  const py = y * period;
  const pz = z * period;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const iz = Math.floor(pz);
  const fx = fade(px - ix);
  const fy = fade(py - iy);
  const fz = fade(pz - iz);
  const h = (a: number, b: number, c: number) => hash3(mod(a, period), mod(b, period), mod(c, period), seed);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(h(ix, iy, iz), h(ix + 1, iy, iz), fx), l(h(ix, iy + 1, iz), h(ix + 1, iy + 1, iz), fx), fy),
    l(l(h(ix, iy, iz + 1), h(ix + 1, iy, iz + 1), fx), l(h(ix, iy + 1, iz + 1), h(ix + 1, iy + 1, iz + 1), fx), fy),
    fz,
  );
}

export function createCloudNoise(size = 64): THREE.Data3DTexture {
  const data = new Uint8Array(size * size * size * 2);
  let i = 0;
  for (let z = 0; z < size; z++)
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const v = y / size;
        const w = z / size;
        const perlin =
          vnoise(u, v, w, 4, 1) * 0.5 + vnoise(u, v, w, 8, 2) * 0.25 + vnoise(u, v, w, 16, 3) * 0.125 + vnoise(u, v, w, 32, 4) * 0.0625;
        const wl = worley(u, v, w, 4, 10) * 0.625 + worley(u, v, w, 8, 20) * 0.25 + worley(u, v, w, 16, 30) * 0.125;
        // Perlin-Worley: billowy Perlin carved by Worley cells.
        const p = perlin / 0.9375;
        const pw = Math.min(1, Math.max(0, (p - (1 - wl) * 0.55) / (1 - (1 - wl) * 0.55 + 1e-4)));
        const detail = worley(u, v, w, 8, 40) * 0.625 + worley(u, v, w, 16, 50) * 0.25 + worley(u, v, w, 32, 60) * 0.125;
        data[i++] = Math.round(Math.min(1, Math.max(0, pw * 0.75 + wl * 0.25)) * 255);
        data[i++] = Math.round(detail * 255);
      }
  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RGFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

/* ------------------------------------------------------------------ */
/* Raymarched cloud pass                                                */
/* ------------------------------------------------------------------ */

/** Side of the square of world the weather map covers: the flight area plus the march distance. */
const WEATHER_SIZE = 49000;

/**
 * Where clouds form never changes, so it is drawn once into a texture instead of being worked
 * out from noise at every step of every ray (and every step toward the sun).
 * R = height of the cloud sea's top / 760 m, G = its coverage, B = coverage of the cumulus.
 */
const weatherFrag = /* glsl */ `
precision highp float;
varying vec2 vUv;
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float weather(vec2 p) {
  return vnoise(p) * 0.6 + vnoise(p * 2.3 + 7.0) * 0.3 + vnoise(p * 5.1 + 3.0) * 0.1;
}
void main() {
  vec2 p = (vUv - 0.5) * ${WEATHER_SIZE.toFixed(1)};
  float w = weather(p / 4200.0);
  // The sea's top rolls between ~90 m and ~770 m: low valleys, heaped billows and towers.
  float w2 = vnoise(p / 1300.0 + 17.0);
  float top = 90.0 + 300.0 * smoothstep(0.4, 0.95, w) + 170.0 * smoothstep(0.55, 0.9, w2) * smoothstep(0.3, 0.6, w);
  // Billowing towers a few hundred metres across, heaped up between the pillars.
  top += 210.0 * smoothstep(0.68, 0.95, vnoise(p / 420.0 + 5.0)) * smoothstep(0.25, 0.55, w);
  float cumulus = smoothstep(0.64, 0.92, weather(p / 3000.0 + 31.0)) * 0.85;
  gl_FragColor = vec4(top / 760.0, 0.6 + 0.3 * w, cumulus, 1.0);
}`;

const cloudFrag = /* glsl */ `
precision highp float;
precision highp sampler3D;
uniform sampler2D tDepth;
uniform sampler3D uNoise;
uniform sampler2D uWeather;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform vec3 uFogColor;
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform float uFogDensity;
uniform float uSteps;
uniform float uMinStep;
uniform float uStepK;
varying vec2 vUv;

// Two layers: a cloud sea whose rolling top rises into mounds, and sparse towering
// cumulus high above the islands.
const float SEA_BOT = -140.0;
const float SEA_TOP = 760.0;
const float CU_BOT = 950.0;
const float CU_TOP = 2200.0;
const float MAX_DIST = 15000.0;

float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float remap(float v, float a, float b, float c, float d) { return c + (v - a) * (d - c) / (b - a); }

// above returns how far p is over the cloud sea's top, so rays can stride across clear air.
float density(vec3 p, bool cheap, out float above) {
  vec3 wind = vec3(uTime * 6.0, 0.0, uTime * 2.5);
  float h, layer, coverage, scale, dens;
  above = 0.0;
  vec4 weather = texture(uWeather, p.xz / ${WEATHER_SIZE.toFixed(1)} + 0.5);
  if (p.y < (SEA_TOP + CU_BOT) * 0.5) {
    float top = weather.r * 760.0;
    h = (p.y - SEA_BOT) / (top - SEA_BOT);
    if (h >= 1.0) { above = p.y - top; return 0.0; }
    h = max(h, 0.0);
    layer = smoothstep(1.0, 0.35, h);
    coverage = weather.g;
    scale = 1500.0;
    dens = 0.045;
  } else {
    h = (p.y - CU_BOT) / (CU_TOP - CU_BOT);
    if (h <= 0.0 || h >= 1.0) return 0.0;
    coverage = weather.b;
    if (coverage < 0.01) return 0.0;
    // Flat bases, rounded tops that shrink with height.
    layer = smoothstep(0.0, 0.07, h) * smoothstep(1.0, 0.35, h);
    scale = 1700.0;
    dens = 0.014;
  }
  vec3 q = (p + wind) / scale;
  float n = texture(uNoise, q).r;
  float base = remap(n * layer, 1.0 - coverage, 1.0, 0.0, 1.0);
  if (base <= 0.0) return 0.0;
  if (!cheap) {
    float detail = texture(uNoise, (p + wind * 1.6) / 300.0).g;
    base = remap(base, detail * 0.5 * (1.0 - h * 0.3), 1.0, 0.0, 1.0);
    // Keep a clear bubble around the camera so the mech never vanishes in a white-out.
    base *= smoothstep(18.0, 150.0, length(p - uCamPos));
  }
  return clamp(base, 0.0, 1.0) * dens;
}

float hg(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159 * pow(1.0 + g2 - 2.0 * g * c, 1.5));
}

vec2 slab(vec3 ro, vec3 rd, float bot, float top) {
  if (abs(rd.y) < 1e-4) {
    return (ro.y > bot && ro.y < top) ? vec2(0.0, MAX_DIST) : vec2(1.0, 0.0);
  }
  float t0 = (bot - ro.y) / rd.y;
  float t1 = (top - ro.y) / rd.y;
  float tn = max(min(t0, t1), 0.0);
  float tf = min(max(t0, t1), MAX_DIST);
  return vec2(tn, tf);
}

void march(vec3 ro, vec3 rd, vec2 span, float sceneDist, float jitter, inout vec3 light, inout float trans, inout float firstHit, inout int budget) {
  float tn = span.x;
  float tf = min(span.y, sceneDist);
  if (tf <= tn) return;
  float mu = dot(rd, uSunDir);
  float phase = mix(hg(mu, 0.6), hg(mu, -0.2), 0.35) * 4.0 + 0.3;
  // Steps grow with distance: fine near the camera, coarse where fog hides detail.
  float stepLen = max(uMinStep, tn * uStepK);
  float t = tn + stepLen * jitter;
  for (int i = 0; i < 160; i++) {
    if (budget <= 0 || t > tf || trans < 0.01) break;
    budget--;
    stepLen = max(uMinStep, t * uStepK);
    vec3 p = ro + rd * t;
    float above;
    float d = density(p, false, above);
    if (d > 0.0) {
      if (firstHit < 0.0) firstHit = t;
      // Light march toward the sun.
      float od = 0.0;
      vec3 lp = p;
      float ls = 40.0;
      for (int j = 0; j < 5; j++) {
        lp += uSunDir * ls;
        od += density(lp, true, above) * ls;
        if (od > 14.0) break; // no light left to lose
        ls *= 1.8;
      }
      // Beer with a cheap multiple-scattering term, plus the powder darkening on edges.
      // The scattered part picks up a cool sky tint, so shaded billows read blue-grey, not khaki.
      float direct = exp(-od);
      float ms = exp(-od * 0.3) * 0.17;
      float powder = 1.0 - exp(-d * 60.0);
      // Sky light reaches the tops of each layer far more than the valleys between them.
      float hl = p.y < CU_BOT ? clamp((p.y + 40.0) / 680.0, 0.0, 1.0) : clamp((p.y - CU_BOT) / (CU_TOP - CU_BOT), 0.0, 1.0);
      vec3 ambient = mix(uCloudShade, mix(uHorizon, uZenith, 0.4), 0.45) * (0.17 + 0.85 * hl * hl);
      vec3 sun = uCloudLit * 4.6 * phase * mix(0.55, 1.0, powder) * (uSunColor * direct + mix(uSunColor, vec3(0.78, 0.86, 1.0), 0.6) * ms);
      vec3 col = ambient + sun;
      float st = exp(-d * stepLen);
      // Energy-conserving integration (Hillaire).
      light += trans * col * (1.0 - st);
      trans *= st;
    }
    t += d > 0.0 ? stepLen : max(stepLen * 1.8, above * 0.6);
  }
}

void main() {
  float depth = texture2D(tDepth, vUv).x;
  vec4 v = uInvProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize((uCamWorld * vec4(v.xyz / v.w, 0.0)).xyz);
  float sceneDist = 1e9;
  if (depth < 1.0) {
    vec4 vp = uInvProj * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    sceneDist = length(vp.xyz / vp.w);
  }
  vec3 ro = uCamPos;
  float jitter = ign(gl_FragCoord.xy);
  vec3 light = vec3(0.0);
  float trans = 1.0;
  float firstHit = -1.0;
  int budget = int(uSteps);
  vec2 cu = slab(ro, rd, CU_BOT, CU_TOP);
  vec2 sea = slab(ro, rd, SEA_BOT, SEA_TOP);
  // March the nearer layer first.
  if (ro.y > (SEA_TOP + CU_BOT) * 0.5) {
    march(ro, rd, cu, sceneDist, jitter, light, trans, firstHit, budget);
    march(ro, rd, sea, sceneDist, jitter, light, trans, firstHit, budget);
  } else {
    march(ro, rd, sea, sceneDist, jitter, light, trans, firstHit, budget);
    march(ro, rd, cu, sceneDist, jitter, light, trans, firstHit, budget);
  }
  // Aerial perspective on the clouds themselves
  if (firstHit > 0.0) {
    float f = 1.0 - exp(-pow(firstHit * uFogDensity, 1.35));
    float sunAmt = pow(max(dot(rd, uSunDir), 0.0), 8.0);
    vec3 fogCol = mix(uFogColor, uSunColor, sunAmt * 0.55);
    light = mix(light, fogCol * (1.0 - trans), f);
    // Fade the far edge of the marched region so it blends into the scene behind.
    float edge = smoothstep(MAX_DIST * 0.75, MAX_DIST, firstHit);
    light *= 1.0 - edge;
    trans = mix(trans, 1.0, edge);
  }
  gl_FragColor = vec4(light, trans);
}`;

const quadVert = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/**
 * Puts the low-resolution clouds over the full-resolution scene. Each pixel takes the
 * four nearest cloud texels, weighted by how close their scene depth is to its own,
 * so silhouettes of the mech and the peaks stay sharp.
 */
const compositeFrag = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform sampler2D tCloud;
uniform vec2 uLowSize;
uniform float uNear;
uniform float uFar;
varying vec2 vUv;
float linearDepth(float d) {
  float z = d * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}
void main() {
  vec4 scene = texture2D(tDiffuse, vUv);
  // One bad pixel would otherwise smear across the whole frame through bloom.
  if (any(isnan(scene.rgb)) || any(isinf(scene.rgb))) scene.rgb = vec3(0.0);
  // Clamp specular hot spots (clearcoat glints of the sun) so bloom can't turn them into a glare.
  scene.rgb = min(scene.rgb, vec3(4.0));
  float d0raw = texture2D(tDepth, vUv).x;
  float d0 = linearDepth(d0raw);
  vec2 p = vUv * uLowSize - 0.5;
  vec2 base = floor(p);
  vec2 f = p - base;
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int j = 0; j < 2; j++) {
    for (int i = 0; i < 2; i++) {
      vec2 cell = clamp(base + vec2(i, j), vec2(0.0), uLowSize - 1.0);
      vec2 cuv = (cell + 0.5) / uLowSize;
      float dk = linearDepth(texture2D(tDepth, cuv).x);
      float bw = (i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y);
      float w = bw / (1e-3 + abs(dk - d0) / max(d0, 1.0) * 40.0) + 1e-5;
      acc += texture2D(tCloud, cuv) * w;
      wsum += w;
    }
  }
  vec4 c = acc / wsum;
  // Alpha carries how much open sky shows through, for the light shaft pass.
  float skyMask = d0raw >= 0.99999 ? c.a : 0.0;
  gl_FragColor = vec4(scene.rgb * c.a + c.rgb, skyMask);
}`;

export class CloudPass extends Pass {
  private readonly quad: FullScreenQuad;
  readonly material: THREE.ShaderMaterial;
  private readonly composite: THREE.ShaderMaterial;
  private readonly lowRT: THREE.WebGLRenderTarget;
  private readonly weatherRT: THREE.WebGLRenderTarget;
  private weatherReady = false;
  private scale = 0.5;
  private width = 1;
  private height = 1;

  /** `noise` is only called when clouds are first drawn: it takes a while, and Low never needs it. */
  constructor(private readonly camera: THREE.PerspectiveCamera, private readonly noise: () => THREE.Data3DTexture) {
    super();
    this.weatherRT = new THREE.WebGLRenderTarget(1024, 1024, { type: THREE.HalfFloatType, depthBuffer: false });
    this.material = new THREE.ShaderMaterial({
      vertexShader: quadVert,
      fragmentShader: cloudFrag,
      uniforms: {
        ...atmosphereUniforms,
        tDepth: { value: null },
        uNoise: { value: null },
        uWeather: { value: this.weatherRT.texture },
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() },
        uSteps: { value: 96 },
        uMinStep: { value: 14 },
        uStepK: { value: 0.015 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.composite = new THREE.ShaderMaterial({
      vertexShader: quadVert,
      fragmentShader: compositeFrag,
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        tCloud: { value: null },
        uLowSize: { value: new THREE.Vector2(1, 1) },
        uNear: { value: camera.near },
        uFar: { value: camera.far },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.lowRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.quad = new FullScreenQuad(this.material);
  }

  get materials(): THREE.Material[] {
    return [this.material, this.composite];
  }

  /** Step budget per pixel, how fast steps grow with distance, and the cloud buffer's resolution scale. */
  setQuality(steps: number, stepK: number, scale: number) {
    this.material.uniforms.uSteps.value = steps;
    this.material.uniforms.uStepK.value = stepK;
    this.scale = scale;
    this.setSize(this.width, this.height);
  }

  setSize(width: number, height: number) {
    this.width = width;
    this.height = height;
    const w = Math.max(1, Math.ceil(width * this.scale));
    const h = Math.max(1, Math.ceil(height * this.scale));
    this.lowRT.setSize(w, h);
    this.composite.uniforms.uLowSize.value.set(w, h);
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    if (!this.weatherReady) this.bakeWeather(renderer);
    const u = this.material.uniforms;
    u.uNoise.value ??= this.noise();
    u.tDepth.value = readBuffer.depthTexture;
    u.uInvProj.value.copy(this.camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(this.camera.matrixWorld);
    u.uCamPos.value.copy(this.camera.position);
    this.quad.material = this.material;
    renderer.setRenderTarget(this.lowRT);
    this.quad.render(renderer);

    const c = this.composite.uniforms;
    c.tDiffuse.value = readBuffer.texture;
    c.tDepth.value = readBuffer.depthTexture;
    c.tCloud.value = this.lowRT.texture;
    c.uNear.value = this.camera.near;
    c.uFar.value = this.camera.far;
    this.quad.material = this.composite;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  private bakeWeather(renderer: THREE.WebGLRenderer) {
    const mat = new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: weatherFrag, depthTest: false, depthWrite: false });
    this.quad.material = mat;
    renderer.setRenderTarget(this.weatherRT);
    this.quad.render(renderer);
    mat.dispose();
    this.weatherReady = true;
  }

  dispose() {
    this.material.dispose();
    this.composite.dispose();
    this.lowRT.dispose();
    this.weatherRT.dispose();
    this.quad.dispose();
  }
}

/* ------------------------------------------------------------------ */
/* Light shafts: radial blur of bright open sky toward the sun. The   */
/* cloud pass leaves the visible-sky mask in alpha.                    */
/* ------------------------------------------------------------------ */

const raysFrag = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uSunUv;
uniform float uAspect;
varying vec2 vUv;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  // Walk toward the sun, collecting open sky (alpha) close to the sun disc.
  vec2 delta = (uSunUv - vUv) / 40.0;
  vec2 uv = vUv + delta * ign(gl_FragCoord.xy);
  float illum = 0.0;
  float decay = 1.0;
  for (int i = 0; i < 40; i++) {
    uv += delta;
    vec2 o = (uv - uSunUv) * vec2(uAspect, 1.0);
    float near = smoothstep(0.3, 0.0, length(o));
    illum += texture2D(tDiffuse, clamp(uv, 0.0, 1.0)).a * near * decay;
    decay *= 0.988;
  }
  illum /= 40.0;
  // Square it so rays through gaps stand out from rays blocked by pillars, instead of a flat wash.
  illum = illum * illum * illum * 9.0;
  vec2 o = (vUv - uSunUv) * vec2(uAspect, 1.0);
  float fall = 1.0 - smoothstep(0.0, 1.3, length(o));
  gl_FragColor = vec4(illum * fall);
}`;

const raysAddFrag = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tRays;
uniform float uStrength;
uniform vec3 uSunColor;
varying vec2 vUv;
void main() {
  vec4 src = texture2D(tDiffuse, vUv);
  // Open sky already has the sun's glow; adding rays there only washes it out. Keep the
  // shafts mostly where they cross pillars, clouds and haze in front of the sky.
  float onSky = src.a;
  gl_FragColor = vec4(src.rgb + uSunColor * vec3(1.0, 0.95, 0.84) * texture2D(tRays, vUv).r * uStrength * mix(1.0, 0.3, onSky), 1.0);
}`;

export class LightShaftPass extends Pass {
  private readonly quad: FullScreenQuad;
  private readonly material: THREE.ShaderMaterial;
  private readonly add: THREE.ShaderMaterial;
  /** The rays are soft, so they are gathered at half resolution. */
  private readonly raysRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, format: THREE.RedFormat, depthBuffer: false });
  private readonly v = new THREE.Vector3();
  strength = 0.6;

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    super();
    this.material = new THREE.ShaderMaterial({
      vertexShader: quadVert,
      fragmentShader: raysFrag,
      uniforms: {
        tDiffuse: { value: null },
        uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
        uAspect: { value: 1 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.add = new THREE.ShaderMaterial({
      vertexShader: quadVert,
      fragmentShader: raysAddFrag,
      uniforms: {
        tDiffuse: { value: null },
        tRays: { value: this.raysRT.texture },
        uStrength: { value: 1 },
        uSunColor: atmosphereUniforms.uSunColor,
      },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  get materials(): THREE.Material[] {
    return [this.material, this.add];
  }

  setSize(width: number, height: number) {
    this.raysRT.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const u = this.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    // Project the sun to the screen; fade the effect when it is behind or off screen.
    const sunWorld = this.v.copy(atmosphereUniforms.uSunDir.value).multiplyScalar(10000).add(this.camera.position);
    const p = sunWorld.project(this.camera);
    u.uSunUv.value.set((p.x + 1) / 2, (p.y + 1) / 2);
    const facing = p.z < 1 ? 1 : 0;
    const off = Math.max(Math.abs(p.x), Math.abs(p.y));
    u.uAspect.value = this.camera.aspect;
    const strength = this.strength * facing * (1 - THREE.MathUtils.smoothstep(off, 1.0, 1.8));
    // With the sun out of view there is nothing to add: leave the frame where it is.
    this.needsSwap = strength > 0;
    if (!this.needsSwap) return;
    this.quad.material = this.material;
    renderer.setRenderTarget(this.raysRT);
    this.quad.render(renderer);
    this.add.uniforms.tDiffuse.value = readBuffer.texture;
    this.add.uniforms.uStrength.value = strength;
    this.quad.material = this.add;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.add.dispose();
    this.raysRT.dispose();
    this.quad.dispose();
  }
}
