import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

/**
 * Final colour grade, applied after tone mapping (display space): a gentle S-curve for
 * contrast, a little extra saturation, warm highlights and cool shadows, and a vignette.
 */
export function createGradePass(): ShaderPass {
  const pass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uContrast: { value: 1.12 },
      uSaturation: { value: 1.1 },
      uWarm: { value: new THREE.Color('#fffaf2') },
      uCool: { value: new THREE.Color('#eef2ff') },
      uVignette: { value: 0.28 },
    },
    vertexShader: /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uContrast;
uniform float uSaturation;
uniform vec3 uWarm;
uniform vec3 uCool;
uniform float uVignette;
varying vec2 vUv;
void main() {
  vec4 src = texture2D(tDiffuse, vUv);
  vec3 c = src.rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // Split toning: cool shadows, warm highlights.
  c *= mix(uCool, uWarm, smoothstep(0.15, 0.85, l));
  // Saturation around luminance.
  l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSaturation);
  // S-curve contrast pivoting on mid grey.
  c = clamp((c - 0.025) / 0.975, 0.0, 1.0);
  c = mix(c, c * c * (3.0 - 2.0 * c), uContrast - 1.0);
  c = (c - 0.5) * (1.0 + (uContrast - 1.0) * 0.5) + 0.5;
  // Vignette.
  vec2 d = vUv - 0.5;
  c *= 1.0 - uVignette * smoothstep(0.25, 0.85, dot(d, d) * 2.2);
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), src.a);
}`,
  });
  return pass;
}
