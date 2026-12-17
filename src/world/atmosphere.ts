import * as THREE from 'three';

export type SkyPresetId = 'dawn' | 'day' | 'dusk';

export interface SkyPreset {
  id: SkyPresetId;
  label: string;
  zenith: string;
  horizon: string;
  sunColor: string;
  sunIntensity: number;
  sunElevation: number; // degrees
  sunAzimuth: number; // degrees, 0 = -Z (north)
  fog: string;
  fogDensity: number;
  hemiSky: string;
  hemiGround: string;
  cloudLit: string;
  cloudShade: string;
  exposure: number;
}

export const SKY_PRESETS: Record<SkyPresetId, SkyPreset> = {
  dawn: {
    id: 'dawn',
    label: 'Morning',
    zenith: '#2a66c8',
    horizon: '#ffd7a6',
    sunColor: '#ffe0b0',
    sunIntensity: 3.8,
    sunElevation: 22,
    sunAzimuth: 55,
    fog: '#b9d0ea',
    fogDensity: 0.000055,
    hemiSky: '#9cc0f0',
    hemiGround: '#6b6650',
    cloudLit: '#fff3df',
    cloudShade: '#627cb4',
    exposure: 0.95,
  },
  day: {
    id: 'day',
    label: 'Clear day',
    zenith: '#1f5fbd',
    horizon: '#d4e9ff',
    sunColor: '#fff3dc',
    sunIntensity: 4.4,
    sunElevation: 38,
    sunAzimuth: 35,
    fog: '#b9d6ef',
    fogDensity: 0.000046,
    hemiSky: '#a8ccf2',
    hemiGround: '#5a7054',
    cloudLit: '#fffaf2',
    cloudShade: '#7394c4',
    exposure: 0.92,
  },
  dusk: {
    id: 'dusk',
    label: 'Golden hour',
    zenith: '#27488f',
    horizon: '#ffb877',
    sunColor: '#ffb76a',
    sunIntensity: 3.8,
    sunElevation: 11,
    sunAzimuth: 20,
    fog: '#e2b085',
    fogDensity: 0.000052,
    hemiSky: '#8fa0d8',
    hemiGround: '#6b4f48',
    cloudLit: '#ffd6a2',
    cloudShade: '#5a5f9c',
    exposure: 1.0,
  },
};

export function sunDirection(p: SkyPreset, target = new THREE.Vector3()): THREE.Vector3 {
  const el = THREE.MathUtils.degToRad(p.sunElevation);
  const az = THREE.MathUtils.degToRad(p.sunAzimuth);
  return target.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
}

/** Uniforms shared by every custom shader that needs the sky state. */
export const atmosphereUniforms = {
  uSunDir: { value: new THREE.Vector3(0, 0.2, -1).normalize() },
  uSunColor: { value: new THREE.Color() },
  uZenith: { value: new THREE.Color() },
  uHorizon: { value: new THREE.Color() },
  uFogColor: { value: new THREE.Color() },
  uFogDensity: { value: 0.0001 },
  uCloudLit: { value: new THREE.Color() },
  uCloudShade: { value: new THREE.Color() },
  uTime: { value: 0 },
};

export function applyPresetToUniforms(p: SkyPreset) {
  const u = atmosphereUniforms;
  sunDirection(p, u.uSunDir.value);
  u.uSunColor.value.set(p.sunColor);
  u.uZenith.value.set(p.zenith);
  u.uHorizon.value.set(p.horizon);
  u.uFogColor.value.set(p.fog);
  u.uFogDensity.value = p.fogDensity;
  u.uCloudLit.value.set(p.cloudLit);
  u.uCloudShade.value.set(p.cloudShade);
}

/** GLSL helper shared by custom shaders: exponential fog that warms toward the sun. */
export const FOG_GLSL = /* glsl */ `
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
vec3 applyAtmosphere(vec3 col, vec3 worldPos, vec3 camPos) {
  vec3 d = worldPos - camPos;
  float dist = length(d);
  float f = 1.0 - exp(-pow(dist * uFogDensity, 1.35));
  float sunAmt = pow(max(dot(normalize(d), uSunDir), 0.0), 8.0);
  vec3 fogCol = mix(uFogColor, uSunColor, sunAmt * 0.55);
  return mix(col, fogCol, clamp(f, 0.0, 1.0));
}
`;
