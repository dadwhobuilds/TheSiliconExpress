import * as THREE from 'three';
import type { CameraPresetConfig, CameraPresetId, Vec3Tuple } from '@/types/contracts';
import { CAMERA_PRESETS, CASE_BOUNDS } from '@/core/WorldLayout';

export const CAMERA_PRESET_LIST: readonly CameraPresetConfig[] = [
  CAMERA_PRESETS.exterior,
  CAMERA_PRESETS.overview,
  CAMERA_PRESETS.macro_junction,
  CAMERA_PRESETS.signature_macro,
  CAMERA_PRESETS.crossing,
  CAMERA_PRESETS.central_station,
  CAMERA_PRESETS.follow_train,
  CAMERA_PRESETS.driver,
  CAMERA_PRESETS.free,
  CAMERA_PRESETS.director,
];

export const CAMERA_LIMITS = {
  insideMinY: 0.35,
  outsideMinY: -0.8,
  maxY: 22.0,
  minDistance: 1.4,
  maxDistance: 48.0,
  maxRadiusFromOrigin: 52.0,
} as const;

export function getCameraPreset(id: CameraPresetId): CameraPresetConfig {
  return CAMERA_PRESETS[id];
}

export function getPresetByShortcut(key: string): CameraPresetConfig | null {
  for (const preset of CAMERA_PRESET_LIST) {
    if (preset.shortcutKey === key) {
      return preset;
    }
  }
  return null;
}

/**
 * Returns true if the given world position lies horizontally inside
 * the PC chassis footprint (including rear backplane and front glass plane).
 */
export function isPositionInsideCase(pos: THREE.Vector3 | Vec3Tuple): boolean {
  const x = Array.isArray(pos) ? pos[0] : (pos as THREE.Vector3).x;
  const z = Array.isArray(pos) ? pos[2] : (pos as THREE.Vector3).z;
  return (
    x >= CASE_BOUNDS.exteriorMinX &&
    x <= CASE_BOUNDS.exteriorMaxX &&
    z >= CASE_BOUNDS.exteriorMinZ &&
    z <= CASE_BOUNDS.exteriorMaxZ
  );
}

/**
 * Clamps camera height safely above the motherboard deck (y >= 0.35 inside case)
 * or walnut desk surface (y >= -0.8 outside case), and prevents drifting beyond
 * the studio perimeter.
 */
export function clampCameraPosition(position: THREE.Vector3): THREE.Vector3 {
  const inside = isPositionInsideCase(position);
  const minY = inside ? CAMERA_LIMITS.insideMinY : CAMERA_LIMITS.outsideMinY;

  if (position.y < minY) {
    position.y = minY;
  } else if (position.y > CAMERA_LIMITS.maxY) {
    position.y = CAMERA_LIMITS.maxY;
  }

  // Keep inside-case camera clear of the vertical rear motherboard wall
  if (inside && position.z < CASE_BOUNDS.rearBackplaneZ + 0.65) {
    position.z = CASE_BOUNDS.rearBackplaneZ + 0.65;
  }

  const horizLenSq = position.x * position.x + position.z * position.z;
  const maxR = CAMERA_LIMITS.maxRadiusFromOrigin;
  if (horizLenSq > maxR * maxR) {
    const scale = maxR / Math.sqrt(horizLenSq);
    position.x *= scale;
    position.z *= scale;
  }

  return position;
}

/**
 * Clamps OrbitControls target so users cannot pan far into empty void below the desk.
 */
export function clampOrbitTarget(target: THREE.Vector3): THREE.Vector3 {
  target.x = THREE.MathUtils.clamp(target.x, -12.0, 12.0);
  target.y = THREE.MathUtils.clamp(target.y, -0.4, 12.5);
  target.z = THREE.MathUtils.clamp(target.z, -6.5, 9.0);
  return target;
}

export interface DirectorVantage {
  readonly id: string;
  readonly label: string;
  readonly position: Vec3Tuple;
  readonly target: Vec3Tuple;
  readonly fov: number;
  readonly dofFocusDistance: number;
  readonly dofAperture: number;
  readonly driftOffset: Vec3Tuple;
}

/**
 * Curated architectural and scenic vantage points used by autonomous Director Mode
 * alongside live event-driven shots (crossings, docking trains, thrown switches).
 */
export const DIRECTOR_VANTAGES: readonly DirectorVantage[] = [
  {
    id: 'grand_overview',
    label: 'Silicon Central Vista',
    position: [-1.8, 6.5, 17.6],
    target: [0.0, 4.9, -1.2],
    fov: 42,
    dofFocusDistance: 18.2,
    dofAperture: 0.00022,
    driftOffset: [1.3, -0.3, -0.7],
  },
  {
    id: 'viaduct_low',
    label: 'Grand Viaduct Arch',
    position: [-4.2, 2.5, 5.2],
    target: [0.8, 1.55, 0.8],
    fov: 38,
    dofFocusDistance: 6.4,
    dofAperture: 0.00046,
    driftOffset: [1.6, 0.25, 0.4],
  },
  {
    id: 'copper_junction_macro',
    label: 'Copper Junction Turnout',
    position: [-2.8, 2.25, 6.65],
    target: [-1.45, 0.32, 2.45],
    fov: 36,
    dofFocusDistance: 4.8,
    dofAperture: 0.00066,
    driftOffset: [0.85, -0.15, -0.25],
  },
  {
    id: 'memory_gardens_rams',
    label: 'Memory Gardens & RAM Towers',
    position: [1.4, 3.8, 4.2],
    target: [4.4, 2.8, -3.4],
    fov: 40,
    dofFocusDistance: 8.2,
    dofAperture: 0.00038,
    driftOffset: [0.9, 0.55, -0.4],
  },
  {
    id: 'east_tunnel_sweep',
    label: 'East Microchip Tunnel',
    position: [3.2, 2.8, 4.9],
    target: [7.4, 0.9, -1.4],
    fov: 37,
    dofFocusDistance: 7.6,
    dofAperture: 0.00048,
    driftOffset: [0.7, 0.35, -0.5],
  },
  {
    id: 'desk_hero_angle',
    label: 'Walnut Desk Exterior',
    position: [-9.2, 6.8, 31.8],
    target: [0.4, 5.1, -0.5],
    fov: 38,
    dofFocusDistance: 32.0,
    dofAperture: 0.00018,
    driftOffset: [1.6, 0.2, -1.1],
  },
];
