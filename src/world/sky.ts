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
varying vec3 vWorldPos;

void main() {
  vec3 dir = normalize(vWorldPos - cameraPosition);
  float h = dir.y;
  float up = pow(clamp(h, 0.0, 1.0), 0.26);
  vec3 col = mix(uHorizon, uZenith, up);

  // A warm band hugging the horizon, brightest toward the sun.
  float mu = dot(dir, uSunDir);
  float band = exp(-abs(h) * 14.0);
  col = mix(col, mix(uFogColor, uSunColor, 0.5 + 0.5 * max(mu, 0.0)), band * 0.35);

  // Below the horizon the sea of clouds takes over; fade to its shadow tone.
  if (h < 0.0) col = mix(col, mix(uFogColor, uCloudShade, 0.35), smoothstep(0.0, -0.25, h));

  // Sun glow and disc.
  float m = max(mu, 0.0);
  col += uSunColor * (pow(m, 6.0) * 0.12 + pow(m, 60.0) * 0.45 + pow(m, 600.0) * 2.0);
  col += uSunColor * smoothstep(0.99955, 0.9998, mu) * 30.0;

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
