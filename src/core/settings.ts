import type { GameplaySettings } from './types';

export type GraphicsPreset = 'very_low' | 'low' | 'medium' | 'high' | 'ultra' | 'custom';
export type FullscreenMode = 'windowed' | 'borderless' | 'fullscreen';
export type AntiAliasingMode = 'off' | 'fxaa' | 'msaa2x' | 'msaa4x';

export interface GraphicsSettings {
  preset: GraphicsPreset;
  fullscreenMode: FullscreenMode;
  resolutionWidth: number;
  resolutionHeight: number;
  /** Internal render resolution multiplier, 0.5..1.0 (dynamic resolution may lower it further). */
  resolutionScale: number;
  /** 0 = unlimited, otherwise 20/30/40/45/60/75/90/120. */
  fpsLimit: number;
  vsync: boolean;
  dynamicResolution: boolean;
  textureQuality: number; // 0..3
  shadowQuality: number; // 0..3 (0 off, 1 low 1024, 2 medium 2048, 3 high 4096)
  lightingQuality: number; // 0..2
  reflectionQuality: number; // 0..2
  antiAliasing: AntiAliasingMode;
  ambientOcclusion: boolean;
  postProcessing: boolean;
  waterQuality: number; // 0..2
  vegetationQuality: number; // 0..2
  grassDensity: number; // 0..1
  treeDensity: number; // 0..1
  buildingDetail: number; // 0..2
  vehicleDetail: number; // 0..2
  pedestrianDetail: number; // 0..2
  trafficVisualDensity: number; // 0..1
  viewDistance: number; // metres (fog / far plane), 800..6000
  lodDistance: number; // multiplier 0.5..1.5
  drawDistance: number; // metres for props/vehicles, 200..2000
  volumetricEffects: boolean;
  motionBlur: boolean;
  depthOfField: boolean;
  renderQuality: number; // 0..2 overall shader tier
  fieldOfView: number; // vertical FOV degrees for aerial camera, 35..75
  masterVolume: number; // 0..1
  musicVolume: number; // 0..1
  sfxVolume: number; // 0..1
}

export const DEFAULT_GRAPHICS_SETTINGS: GraphicsSettings = {
  preset: 'high',
  fullscreenMode: 'windowed',
  // Internal-resolution cap. Default is high so the image is rendered at native display resolution (crisp).
  resolutionWidth: 3840,
  resolutionHeight: 2160,
  resolutionScale: 1,
  fpsLimit: 60,
  vsync: true,
  dynamicResolution: true,
  textureQuality: 2,
  shadowQuality: 2,
  lightingQuality: 2,
  reflectionQuality: 1,
  antiAliasing: 'fxaa',
  ambientOcclusion: true,
  postProcessing: true,
  waterQuality: 2,
  vegetationQuality: 2,
  grassDensity: 0.65,
  treeDensity: 0.8,
  buildingDetail: 2,
  vehicleDetail: 2,
  pedestrianDetail: 1,
  trafficVisualDensity: 0.8,
  viewDistance: 3200,
  lodDistance: 1,
  drawDistance: 1400,
  volumetricEffects: true,
  motionBlur: false,
  depthOfField: false,
  renderQuality: 2,
  fieldOfView: 48,
  masterVolume: 0.7,
  musicVolume: 0.45,
  sfxVolume: 0.7,
};

const VERY_LOW: Partial<GraphicsSettings> = {
  resolutionScale: 0.55, fpsLimit: 30, vsync: true, dynamicResolution: true, textureQuality: 0, shadowQuality: 0,
  lightingQuality: 0, reflectionQuality: 0, antiAliasing: 'off', ambientOcclusion: false, postProcessing: false,
  waterQuality: 0, vegetationQuality: 0, grassDensity: 0, treeDensity: 0.25, buildingDetail: 0, vehicleDetail: 0,
  pedestrianDetail: 0, trafficVisualDensity: 0.25, viewDistance: 1100, lodDistance: 0.5, drawDistance: 320,
  volumetricEffects: false, motionBlur: false, depthOfField: false, renderQuality: 0,
};
const LOW: Partial<GraphicsSettings> = {
  resolutionScale: 0.7, fpsLimit: 30, vsync: true, dynamicResolution: true, textureQuality: 0, shadowQuality: 1,
  lightingQuality: 0, reflectionQuality: 0, antiAliasing: 'fxaa', ambientOcclusion: false, postProcessing: false,
  waterQuality: 0, vegetationQuality: 1, grassDensity: 0.15, treeDensity: 0.45, buildingDetail: 1, vehicleDetail: 0,
  pedestrianDetail: 0, trafficVisualDensity: 0.4, viewDistance: 1500, lodDistance: 0.65, drawDistance: 520,
  volumetricEffects: false, motionBlur: false, depthOfField: false, renderQuality: 0,
};
const MEDIUM: Partial<GraphicsSettings> = {
  resolutionScale: 0.85, fpsLimit: 60, vsync: true, dynamicResolution: true, textureQuality: 1, shadowQuality: 1,
  lightingQuality: 1, reflectionQuality: 1, antiAliasing: 'fxaa', ambientOcclusion: true, postProcessing: true,
  waterQuality: 1, vegetationQuality: 1, grassDensity: 0.35, treeDensity: 0.65, buildingDetail: 1, vehicleDetail: 1,
  pedestrianDetail: 1, trafficVisualDensity: 0.65, viewDistance: 2200, lodDistance: 0.85, drawDistance: 900,
  volumetricEffects: false, motionBlur: false, depthOfField: false, renderQuality: 1,
};
const HIGH: Partial<GraphicsSettings> = {
  resolutionScale: 1, fpsLimit: 60, vsync: true, dynamicResolution: true, textureQuality: 2, shadowQuality: 2,
  lightingQuality: 2, reflectionQuality: 1, antiAliasing: 'fxaa', ambientOcclusion: true, postProcessing: true,
  waterQuality: 2, vegetationQuality: 2, grassDensity: 0.65, treeDensity: 0.8, buildingDetail: 2, vehicleDetail: 2,
  pedestrianDetail: 1, trafficVisualDensity: 0.8, viewDistance: 3200, lodDistance: 1, drawDistance: 1400,
  volumetricEffects: true, motionBlur: false, depthOfField: false, renderQuality: 2,
};
const ULTRA: Partial<GraphicsSettings> = {
  resolutionScale: 1, fpsLimit: 120, vsync: true, dynamicResolution: false, textureQuality: 3, shadowQuality: 3,
  lightingQuality: 2, reflectionQuality: 2, antiAliasing: 'msaa4x', ambientOcclusion: true, postProcessing: true,
  waterQuality: 2, vegetationQuality: 2, grassDensity: 1, treeDensity: 1, buildingDetail: 2, vehicleDetail: 2,
  pedestrianDetail: 2, trafficVisualDensity: 1, viewDistance: 5000, lodDistance: 1.4, drawDistance: 2000,
  volumetricEffects: true, motionBlur: true, depthOfField: true, renderQuality: 2,
};

export const GRAPHICS_PRESETS: Exclude<GraphicsPreset, 'custom'>[] = [
  'very_low', 'low', 'medium', 'high', 'ultra',
];

export const GRAPHICS_PRESET_LABELS: Record<GraphicsPreset, string> = {
  very_low: 'Very Low',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  ultra: 'Ultra',
  custom: 'Custom',
};

export function applyGraphicsPreset(preset: Exclude<GraphicsPreset, 'custom'>): GraphicsSettings {
  const patch = { very_low: VERY_LOW, low: LOW, medium: MEDIUM, high: HIGH, ultra: ULTRA }[preset];
  const keep = { ...DEFAULT_GRAPHICS_SETTINGS, preset };
  return { ...keep, ...patch, preset };
}

export const FPS_LIMITS: { value: number; label: string }[] = [
  { value: 20, label: '20 FPS' },
  { value: 30, label: '30 FPS' },
  { value: 40, label: '40 FPS' },
  { value: 45, label: '45 FPS' },
  { value: 60, label: '60 FPS' },
  { value: 75, label: '75 FPS' },
  { value: 90, label: '90 FPS' },
  { value: 120, label: '120 FPS' },
  { value: 0, label: 'Unlimited' },
];

export const RESOLUTION_OPTIONS: { width: number; height: number; label: string }[] = [
  { width: 1280, height: 720, label: '1280 × 720 (HD)' },
  { width: 1366, height: 768, label: '1366 × 768 (Laptop)' },
  { width: 1600, height: 900, label: '1600 × 900 (HD+)' },
  { width: 1920, height: 1080, label: '1920 × 1080 (Full HD)' },
  { width: 2560, height: 1440, label: '2560 × 1440 (QHD)' },
  { width: 3840, height: 2160, label: '3840 × 2160 (4K)' },
];

// v2: older saved settings capped the internal resolution at 1600x900, which looked blurry on high-DPI screens.
const GRAPHICS_KEY = 'metropolis.graphics.v2';

export function loadGraphicsSettings(): GraphicsSettings {
  try {
    const raw = localStorage.getItem(GRAPHICS_KEY);
    if (!raw) return { ...DEFAULT_GRAPHICS_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<GraphicsSettings>;
    return { ...DEFAULT_GRAPHICS_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_GRAPHICS_SETTINGS };
  }
}

export function saveGraphicsSettings(settings: GraphicsSettings): void {
  try {
    localStorage.setItem(GRAPHICS_KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable — ignore */
  }
}

export function defaultGameplaySettings(): GameplaySettings {
  return {
    constructionSimulation: true,
    sandboxInstantBuild: false,
    disastersEnabled: true,
    dayNightCycle: true,
    weatherEnabled: true,
    autoSave: true,
    simulationDensity: 0.75,
    detailedAgentsCap: 700,
    autoGrowZones: true,
  };
}

/** Convert a numeric elevation to a color for the terrain elevation overlay. */
export function elevationColor(h: number): [number, number, number] {
  const stops: [number, [number, number, number]][] = [
    [-20, [16, 60, 130]],
    [0, [40, 120, 180]],
    [4, [90, 180, 130]],
    [20, [150, 200, 100]],
    [60, [224, 194, 100]],
    [120, [186, 120, 70]],
    [220, [230, 230, 235]],
  ];
  if (h <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [h1, c1] = stops[i];
    const [h0, c0] = stops[i - 1];
    if (h <= h1) {
      const t = (h - h0) / (h1 - h0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * t),
        Math.round(c0[1] + (c1[1] - c0[1]) * t),
        Math.round(c0[2] + (c1[2] - c0[2]) * t),
      ];
    }
  }
  return stops[stops.length - 1][1];
}
