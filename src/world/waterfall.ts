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
  float y = vUv.y * uLength * 0.024;
  float streak = n1(vec2(vUv.x * 20.0, y * 0.65 + uTime * 2.4));
  streak = 0.52 * streak + 0.48 * n1(vec2(vUv.x * 46.0, y * 1.45 + uTime * 3.8));
  float mist = n1(vec2(vUv.x * 6.0 + uTime * 0.2, vUv.y * 5.0 + uTime * 1.1));
  float edge = smoothstep(0.0, 0.24, vUv.x) * smoothstep(1.0, 0.76, vUv.x);
  float lipFoam = smoothstep(0.86, 0.99, vUv.y) * 0.45;
  float fadeBottom = smoothstep(0.0, 0.32, vUv.y);
  float spray = (1.0 - smoothstep(0.0, 0.4, vUv.y)) * mist * 0.38;
  float a = edge * fadeBottom * (0.42 + 0.58 * streak) + edge * (lipFoam + spray);
  vec3 water = mix(vec3(0.68, 0.84, 0.92), vec3(1.0), clamp(streak + lipFoam, 0.0, 1.0));
  vec3 col = mix(water, uSunColor * 0.4 + vec3(0.75), 0.25);
  col *= 0.82 + 0.32 * max(uSunDir.y, 0.22);
  col = applyAtmosphere(col, vWorldPos, cameraPosition);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0) * 0.88);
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
  const segs = 26;
  const geo = new THREE.PlaneGeometry(width, 1, 2, segs);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const t = 0.5 - pos.getY(i); // 0 at top, 1 at bottom
    const out = Math.sqrt(t) * Math.min(64, length * 0.09);
    pos.setXYZ(i, pos.getX(i) * (1 + t * 0.72), -t * length, out);
  }
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(top);
  mesh.lookAt(top.clone().add(outward));
  mesh.renderOrder = 6;
  return mesh;
}
