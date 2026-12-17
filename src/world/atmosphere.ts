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
    zenith: '#2b63b0',
    horizon: '#d9e6ef',
    sunColor: '#fff0d6',
    sunIntensity: 4.6,
    sunElevation: 24,
    sunAzimuth: -28,
    fog: '#b8cadb',
    fogDensity: 0.000085,
    hemiSky: '#a9c4e4',
    hemiGround: '#4f5a50',
    cloudLit: '#fffaf0',
    cloudShade: '#7f92b2',
    exposure: 0.82,
  },
  dusk: {
    id: 'dusk',
    label: 'Golden hour',
    zenith: '#35558f',
    horizon: '#ffbf86',
    sunColor: '#ffc283',
    sunIntensity: 3.4,
    sunElevation: 8,
    sunAzimuth: 20,
    fog: '#dcb592',
    fogDensity: 0.000085,
    hemiSky: '#9aa6d0',
    hemiGround: '#6b5550',
    cloudLit: '#ffe6c8',
    cloudShade: '#8b84ab',
    exposure: 0.9,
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
