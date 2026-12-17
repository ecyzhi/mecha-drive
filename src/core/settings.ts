import type { SkyPresetId } from '../world/atmosphere';

export type Quality = 'low' | 'medium' | 'high' | 'ultra';

export interface Settings {
  quality: Quality;
  sky: SkyPresetId;
  invertPitch: boolean;
  assist: boolean;
  music: boolean;
  showFps: boolean;
  paint: string;
  customColor: string;
  bestRingTime: number;
}

const KEY = 'mecha-drive.settings.v2';

function defaultQuality(): Quality {
  const coarse = matchMedia('(pointer: coarse)').matches;
  if (coarse) return 'low';
  return (navigator.hardwareConcurrency ?? 4) >= 8 ? 'high' : 'medium';
}

export function loadSettings(): Settings {
  const defaults: Settings = {
    quality: defaultQuality(),
    sky: 'dusk',
    invertPitch: false,
    assist: true,
    music: true,
    showFps: false,
    paint: 'seraph',
    customColor: '',
    bestRingTime: 0,
  };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaults, ...JSON.parse(raw) };
  } catch {
    /* storage unavailable */
  }
  return defaults;
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable */
  }
}
