import * as THREE from 'three';
import { atmosphereUniforms } from './atmosphere';

const vert = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  gl_Position.z = gl_Position.w; // keep the dome at the far plane
}`;

const frag = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uCloudShade;
uniform vec3 uFogColor;
uniform vec3 uCloudLit;
uniform float uTime;
varying vec3 vWorldPos;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0; float a = 0.5; mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 6; i++) { s += a * vnoise(p); p = r * p * 2.02 + 7.3; a *= 0.5; }
  return s;
}

void main() {
  vec3 dir = normalize(vWorldPos - cameraPosition);
  float h = dir.y;
  // Deep blue overhead grading through a clear mid sky into a warm horizon.
  float up = clamp(h, 0.0, 1.0);
  vec3 mid = mix(mix(uHorizon, uZenith, 0.45), uZenith, 0.25);
  vec3 col = mix(mix(uHorizon, mid, smoothstep(0.0, 0.16, up)), uZenith, smoothstep(0.08, 0.72, up));

  // A warm band hugging the horizon, brightest toward the sun.
  float mu = dot(dir, uSunDir);
  float band = exp(-abs(h) * 18.0);
  col = mix(col, mix(uFogColor, uSunColor, 0.55 + 0.45 * max(mu, 0.0)), band * 0.4);

  // Below the horizon the sea of clouds takes over; fade to its shadow tone.
  if (h < 0.0) col = mix(col, mix(uFogColor, uCloudShade, 0.45), smoothstep(0.0, -0.25, h));

  // Sun glow and disc.
  float m = max(mu, 0.0);
  col += uSunColor * (pow(m, 6.0) * 0.1 + pow(m, 48.0) * 0.32 + pow(m, 500.0) * 1.5);
  col += uSunColor * smoothstep(0.99955, 0.9998, mu) * 14.0;

  // A layer of sunlit clouds in the sky: project the view ray onto a high plane.
  if (h > 0.0) {
    vec2 uv = dir.xz / (h + 0.08) * 0.9 + vec2(uTime * 0.004, uTime * 0.0015);
    float c = fbm(uv * 1.4);
    float c2 = fbm(uv * 3.1 + 4.0);
    float cover = smoothstep(0.52, 0.82, c * 0.75 + c2 * 0.35);
    float thick = smoothstep(0.52, 0.95, c);
    vec3 lit = mix(mix(uCloudShade, uHorizon, 0.3), uCloudLit, 0.42 + 0.58 * (1.0 - thick));
    lit += uSunColor * pow(m, 4.0) * 0.55 * (1.0 - thick * 0.6);
    // Darker cloud bases away from the sun give the layer volume.
    lit = mix(lit, mix(uCloudShade, uZenith, 0.3), smoothstep(0.7, 1.0, c2) * 0.35);
    float fadeH = smoothstep(0.0, 0.1, h) * (1.0 - smoothstep(0.6, 0.98, h) * 0.55);
    col = mix(col, lit, cover * fadeH * 0.9);
  }

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function createSky(): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: atmosphereUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 48, 24), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  mesh.onBeforeRender = (_r, _s, cam) => mesh.position.copy(cam.position);
  return mesh;
}
