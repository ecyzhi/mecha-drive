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
    zenith: '#3a76c4',
    horizon: '#f2d3a8',
    sunColor: '#ffe2b8',
    sunIntensity: 3.4,
    sunElevation: 20,
    sunAzimuth: 55,
    fog: '#c9cdd2',
    fogDensity: 0.0001,
    hemiSky: '#a9c6ea',
    hemiGround: '#6b6a5a',
    cloudLit: '#fbf3e6',
    cloudShade: '#7b8cae',
    exposure: 0.85,
  },
  day: {
    id: 'day',
    label: 'High sun',
    zenith: '#2f6fb7',
    horizon: '#cfe3f2',
    sunColor: '#fff4e2',
    sunIntensity: 3.6,
    sunElevation: 38,
    sunAzimuth: 40,
    fog: '#c9dceb',
    fogDensity: 0.0001,
    hemiSky: '#bcd6f0',
    hemiGround: '#5d6a62',
    cloudLit: '#ffffff',
    cloudShade: '#9fb2c8',
    exposure: 0.8,
  },
  dusk: {
    id: 'dusk',
    label: 'Golden hour',
    zenith: '#2c3e6e',
    horizon: '#ff9d6a',
    sunColor: '#ffb070',
    sunIntensity: 3.0,
    sunElevation: 6,
    sunAzimuth: 235,
    fog: '#d99a86',
    fogDensity: 0.00012,
    hemiSky: '#8a8fc0',
    hemiGround: '#5a4652',
    cloudLit: '#ffd9b8',
    cloudShade: '#7a6f99',
    exposure: 0.85,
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
