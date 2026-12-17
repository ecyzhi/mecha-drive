import * as THREE from 'three';
import { atmosphereUniforms, FOG_GLSL } from './atmosphere';

const vert = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorldPos;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const frag = /* glsl */ `
uniform float uTime;
uniform float uLength;
varying vec2 vUv;
varying vec3 vWorldPos;
${FOG_GLSL}
float h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float n1(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  float y = vUv.y * uLength * 0.02;
  float streak = n1(vec2(vUv.x * 18.0, y * 0.6 + uTime * 2.2));
  streak = 0.55 * streak + 0.45 * n1(vec2(vUv.x * 40.0, y * 1.3 + uTime * 3.4));
  float edge = smoothstep(0.0, 0.25, vUv.x) * smoothstep(1.0, 0.75, vUv.x);
  float fadeBottom = smoothstep(0.0, 0.35, vUv.y);
  float a = edge * fadeBottom * (0.45 + 0.55 * streak);
  vec3 col = mix(vec3(0.62, 0.78, 0.86), vec3(1.0), streak);
  col *= 0.8 + 0.3 * max(uSunDir.y, 0.2);
  col = applyAtmosphere(col, vWorldPos, cameraPosition);
  gl_FragColor = vec4(col, a * 0.85);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

let material: THREE.ShaderMaterial | null = null;

export function createWaterfall(top: THREE.Vector3, outward: THREE.Vector3, width: number, bottomY: number): THREE.Mesh {
  const length = top.y - bottomY;
  if (!material) {
    material = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: { ...atmosphereUniforms, uLength: { value: 600 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }
  const mat = material.clone();
  mat.uniforms = { ...atmosphereUniforms, uLength: { value: length } };
  // A gently curving ribbon: leaves the lip outward, then falls straight down.
  const segs = 24;
  const geo = new THREE.PlaneGeometry(width, 1, 1, segs);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const t = 0.5 - pos.getY(i); // 0 at top, 1 at bottom
    const out = Math.sqrt(t) * Math.min(60, length * 0.08);
    pos.setXYZ(i, pos.getX(i) * (1 + t * 0.6), -t * length, out);
  }
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(top);
  mesh.lookAt(top.clone().add(outward));
  mesh.renderOrder = 6;
  return mesh;
}
