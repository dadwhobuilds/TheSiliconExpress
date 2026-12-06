import type {
  AudioSettings,
  CameraPresetId,
  QualityPreset,
  QualitySettings,
  ScenarioConfig,
  ScenarioId,
} from '@/types/contracts';

export const QUALITY_PRESETS: Readonly<Record<QualityPreset, QualitySettings>> = {
  low: {
    preset: 'low',
    maxPixelRatio: 1.0,
    shadowMapSize: 512,
    shadowsEnabled: false,
    bloomEnabled: false,
    bloomStrength: 0.0,
    bloomRadius: 0.2,
    bloomThreshold: 0.9,
    dofEnabled: false,
    smaaEnabled: false,
    maxPedestrians: 48,
    particleDensity: 0.25,
    glassTransmission: false,
  },
  medium: {
    preset: 'medium',
    maxPixelRatio: 1.5,
    shadowMapSize: 1024,
    shadowsEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.38,
    bloomRadius: 0.4,
    bloomThreshold: 0.78,
    dofEnabled: false,
    smaaEnabled: false,
    maxPedestrians: 96,
    particleDensity: 0.6,
    glassTransmission: false,
  },
  high: {
    preset: 'high',
    maxPixelRatio: 2.0,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.52,
    bloomRadius: 0.5,
    bloomThreshold: 0.72,
    dofEnabled: false,
    smaaEnabled: true,
    maxPedestrians: 150,
    particleDensity: 1.0,
    glassTransmission: false,
  },
  cinematic: {
    preset: 'cinematic',
    maxPixelRatio: 2.0,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.62,
    bloomRadius: 0.58,
    bloomThreshold: 0.68,
    dofEnabled: true,
    smaaEnabled: true,
    maxPedestrians: 180,
    particleDensity: 1.2,
    glassTransmission: true,
  },
};

export const SCENARIO_CONFIGS: Readonly<Record<ScenarioId, ScenarioConfig>> = {
  normal: {
    id: 'normal',
    label: 'Normal Service',
    description: 'Balanced warm-lit commuter operations across all lines.',
    trainSpeedMultiplier: 1.0,
    dwellMultiplier: 1.0,
    crowdDensity: 0.75,
    fanRpmMultiplier: 1.0,
    deskLampIntensity: 1.0,
    interiorLightMultiplier: 1.0,
    ramPulseSpeed: 1.0,
    cpuHeatIntensity: 0.45,
    ambientTint: '#1c1814',
  },
  rush_hour: {
    id: 'rush_hour',
    label: 'Rush Hour',
    description: 'Dense platform crowds, brisk dispatch cadence, and lively crossings.',
    trainSpeedMultiplier: 1.22,
    dwellMultiplier: 0.75,
    crowdDensity: 1.0,
    fanRpmMultiplier: 1.35,
    deskLampIntensity: 1.05,
    interiorLightMultiplier: 1.12,
    ramPulseSpeed: 1.75,
    cpuHeatIntensity: 0.7,
    ambientTint: '#201912',
  },
  night: {
    id: 'night',
    label: 'Late Night',
    description: 'Deep moody desk shadows with glowing warm station lanterns and golden RAM towers.',
    trainSpeedMultiplier: 0.85,
    dwellMultiplier: 1.25,
    crowdDensity: 0.35,
    fanRpmMultiplier: 0.65,
    deskLampIntensity: 0.72,
    interiorLightMultiplier: 1.28,
    ramPulseSpeed: 0.55,
    cpuHeatIntensity: 0.3,
    ambientTint: '#0d1018',
  },
  maintenance: {
    id: 'maintenance',
    label: 'Maintenance Window',
    description: 'Reduced corridor speeds with active turnout inspections around Copper Junction.',
    trainSpeedMultiplier: 0.65,
    dwellMultiplier: 1.5,
    crowdDensity: 0.3,
    fanRpmMultiplier: 0.75,
    deskLampIntensity: 0.9,
    interiorLightMultiplier: 0.92,
    ramPulseSpeed: 0.8,
    cpuHeatIntensity: 0.35,
    ambientTint: '#181512',
  },
  workload: {
    id: 'workload',
    label: 'Heavy Compute Load',
    description: 'High-RPM cooling fans, rapid RAM telemetry pulses, and warm CPU socket glow.',
    trainSpeedMultiplier: 1.32,
    dwellMultiplier: 0.65,
    crowdDensity: 0.88,
    fanRpmMultiplier: 2.3,
    deskLampIntensity: 1.1,
    interiorLightMultiplier: 1.2,
    ramPulseSpeed: 2.8,
    cpuHeatIntensity: 1.0,
    ambientTint: '#251710',
  },
  quiet: {
    id: 'quiet',
    label: 'Quiet Hours',
    description: 'Serene low-tempo miniature railway with sparse passengers and gentle hum.',
    trainSpeedMultiplier: 0.72,
    dwellMultiplier: 1.4,
    crowdDensity: 0.25,
    fanRpmMultiplier: 0.5,
    deskLampIntensity: 0.82,
    interiorLightMultiplier: 0.95,
    ramPulseSpeed: 0.45,
    cpuHeatIntensity: 0.2,
    ambientTint: '#121318',
  },
};

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  muted: true,
  masterVolume: 0.65,
  ambientVolume: 0.55,
  trainVolume: 0.75,
  uiVolume: 0.5,
};

export interface AppConfig {
  readonly initialScenario: ScenarioId;
  readonly initialQuality: QualityPreset;
  readonly initialCameraPreset: CameraPresetId;
  readonly initialGlassVisible: boolean;
  readonly initialAudio: AudioSettings;
  readonly seed: number;
}

export const DEFAULT_APP_CONFIG: AppConfig = {
  initialScenario: 'normal',
  initialQuality: 'medium',
  initialCameraPreset: 'overview',
  initialGlassVisible: true,
  initialAudio: DEFAULT_AUDIO_SETTINGS,
  seed: 20261129,
};


export function recommendQualityFromGpu(info: {
  readonly renderer: string;
  readonly vendor: string;
  readonly maxTextureSize: number;
  readonly hasWebgl2: boolean;
}): QualityPreset {
  const text = `${info.vendor} ${info.renderer}`.toLowerCase();
  const software = /swiftshader|llvmpipe|softpipe|microsoft basic render|virtualbox/.test(
    text
  );
  const intelIntegrated = /intel/.test(text) && !/\barc\b/.test(text);
  const amdIntegrated =
    /radeon/.test(text) && !/rx\s*\d|pro\s*w|instinct/.test(text);
  const mobileIntegrated = /mali-|adreno|powervr/.test(text);
  const weak =
    software ||
    intelIntegrated ||
    amdIntegrated ||
    mobileIntegrated ||
    !info.hasWebgl2 ||
    info.maxTextureSize < 4096;
  return weak ? 'low' : 'medium';
}

export function detectInitialQuality(): QualityPreset {
  if (typeof document === 'undefined') return 'medium';
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) return 'low';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
      : '';
    const vendor = ext
      ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL))
      : '';
    const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
    const hasWebgl2 =
      typeof WebGL2RenderingContext !== 'undefined' &&
      gl instanceof WebGL2RenderingContext;
    return recommendQualityFromGpu({
      renderer,
      vendor,
      maxTextureSize,
      hasWebgl2,
    });
  } catch {
    return 'low';
  }
}

export function getQualitySettings(preset: QualityPreset): QualitySettings {
  return QUALITY_PRESETS[preset];
}

export function getScenarioConfig(scenario: ScenarioId): ScenarioConfig {
  return SCENARIO_CONFIGS[scenario];
}
