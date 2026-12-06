import type * as THREE from 'three';
import type { StairPose } from './StairMotion';

/**
 * Canonical 12 miniature figurine archetypes for SILICON EXPRESS (Phase 1B).
 * Styled after hand-painted HO-scale Preiser / Miniatur Wunderland railway figures.
 */
export type CharacterArchetype =
  | 'business_commuter'
  | 'woman_long_coat'
  | 'casual_commuter'
  | 'phone_commuter'
  | 'rolling_luggage_traveler'
  | 'maintenance_engineer'
  | 'station_supervisor'
  | 'elderly_commuter'
  | 'seated_passenger'
  | 'shoulder_bag_commuter'
  | 'train_watcher'
  | 'console_technician';

/**
 * Legacy archetype identifiers preserved for backwards compatibility with earlier Phase 1A callers.
 */
export type LegacyCharacterArchetype =
  | 'commuter_coat'
  | 'commuter_suit'
  | 'commuter_dress'
  | 'casual_jacket'
  | 'maintenance_worker'
  | 'cafe_patron';

export type AnyCharacterArchetype = CharacterArchetype | LegacyCharacterArchetype;

export const ALL_CHARACTER_ARCHETYPES: readonly CharacterArchetype[] = [
  'business_commuter',
  'woman_long_coat',
  'casual_commuter',
  'phone_commuter',
  'rolling_luggage_traveler',
  'maintenance_engineer',
  'station_supervisor',
  'elderly_commuter',
  'seated_passenger',
  'shoulder_bag_commuter',
  'train_watcher',
  'console_technician',
] as const;

export const LEGACY_ARCHETYPE_MAP: Readonly<Record<LegacyCharacterArchetype, CharacterArchetype>> = {
  commuter_coat: 'business_commuter',
  commuter_suit: 'business_commuter',
  commuter_dress: 'woman_long_coat',
  casual_jacket: 'casual_commuter',
  maintenance_worker: 'maintenance_engineer',
  cafe_patron: 'seated_passenger',
};

export function normalizeCharacterArchetype(input: AnyCharacterArchetype): CharacterArchetype {
  if (input in LEGACY_ARCHETYPE_MAP) {
    return LEGACY_ARCHETYPE_MAP[input as LegacyCharacterArchetype];
  }
  return input as CharacterArchetype;
}

/**
 * Sculpted hairstyle & headgear catalog (10 distinct silhouettes).
 */
export type HairStyle =
  | 'short_parted'
  | 'side_part'
  | 'textured_short'
  | 'receding'
  | 'shaved'
  | 'shoulder_length'
  | 'tied_back'
  | 'bob'
  | 'helmet_hair'
  | 'supervisor_cap';

export type LegacyHairStyle = 'bun' | 'fedora' | 'hardhat';
export type AnyHairStyle = HairStyle | LegacyHairStyle;

export const ALL_HAIR_STYLES: readonly HairStyle[] = [
  'short_parted',
  'side_part',
  'textured_short',
  'receding',
  'shaved',
  'shoulder_length',
  'tied_back',
  'bob',
  'helmet_hair',
  'supervisor_cap',
] as const;

export const LEGACY_HAIR_STYLE_MAP: Readonly<Record<LegacyHairStyle, HairStyle>> = {
  bun: 'tied_back',
  fedora: 'short_parted',
  hardhat: 'helmet_hair',
};

export function normalizeHairStyle(input: AnyHairStyle): HairStyle {
  if (input in LEGACY_HAIR_STYLE_MAP) {
    return LEGACY_HAIR_STYLE_MAP[input as LegacyHairStyle];
  }
  return input as HairStyle;
}

/**
 * Handheld, worn, and trailing miniature commuter / railway props.
 */
export type PropType =
  | 'none'
  | 'briefcase'
  | 'handbag'
  | 'backpack'
  | 'rolling_suitcase'
  | 'phone'
  | 'toolbox'
  | 'clipboard'
  | 'coffee_cup'
  | 'umbrella'
  | 'shoulder_bag'
  | 'wrench';

export const ALL_PROP_TYPES: readonly PropType[] = [
  'none',
  'briefcase',
  'handbag',
  'backpack',
  'rolling_suitcase',
  'phone',
  'toolbox',
  'clipboard',
  'coffee_cup',
  'umbrella',
  'shoulder_bag',
  'wrench',
] as const;

export type BodyBuild = 'slender' | 'average' | 'broad' | 'elderly';

export type GenderPresentation = 'masculine' | 'feminine' | 'neutral';

export type StandingPoseStyle =
  | 'relaxed'
  | 'contrapposto_left'
  | 'contrapposto_right'
  | 'hand_in_pocket'
  | 'looking_over_shoulder'
  | 'watching_train'
  | 'checking_phone'
  | 'checking_watch'
  | 'observational';

export type ShoeStyle = 'oxford' | 'boot' | 'loafer' | 'heel';

export type HandPose = 'relaxed' | 'grip' | 'phone' | 'clipboard';

export type PropHand = 'left' | 'right' | 'back' | 'both' | 'none';

/**
 * Subtle parametric facial morphology coefficients so close-up faces have
 * individual human structure while staying natural and non-caricatured.
 */
export interface FaceMorphParams {
  /** Lower jaw width multiplier (typical 0.86..1.14) */
  readonly jawWidth: number;
  /** Zygomatic & cheek fullness multiplier (typical 0.88..1.16) */
  readonly cheekFullness: number;
  /** Chin vertical length / taper multiplier (typical 0.90..1.12) */
  readonly chinLength: number;
  /** Nasal bridge & tip forward projection multiplier (typical 0.85..1.20) */
  readonly noseProjection: number;
  /** Supraorbital brow ridge depth multiplier (typical 0.82..1.20) */
  readonly browDepth: number;
  /** Cranial width-to-height aspect ratio tweak (typical 0.93..1.07) */
  readonly headAspect: number;
}

export const DEFAULT_FACE_MORPH: FaceMorphParams = {
  jawWidth: 1.0,
  cheekFullness: 1.0,
  chinLength: 1.0,
  noseProjection: 1.0,
  browDepth: 1.0,
  headAspect: 1.0,
} as const;

export interface OutfitColors {
  /** Primary outerwear / coat / jacket / overalls hex */
  readonly coat: string;
  /** Trousers / skirt / lower garment hex */
  readonly trouser: string;
  /** Inner shirt / blouse / knitwear hex */
  readonly shirt: string;
  /** Secondary trim, belt, scarf, collar, or high-vis accent hex */
  readonly accent: string;
  /** Sock / stocking tone hex */
  readonly sock: string;
}

/**
 * Complete procedural appearance specification for a single miniature railway figurine.
 */
export interface CharacterAppearance {
  readonly archetype: CharacterArchetype;
  /** Total standing height from shoe sole to crown in world units (0.345..0.415) */
  readonly height: number;
  readonly build: BodyBuild;
  readonly gender: GenderPresentation;
  readonly faceMorph: FaceMorphParams;
  readonly skinColor: string;
  readonly hairColor: string;
  readonly hairStyle: HairStyle;
  readonly outfitColors: OutfitColors;
  /** Convenience mirror of outfitColors.coat */
  readonly coatColor: string;
  /** Convenience mirror of outfitColors.trouser */
  readonly trouserColor: string;
  /** Convenience mirror of outfitColors.shirt */
  readonly shirtColor: string;
  readonly shoeColor: string;
  readonly shoeStyle: ShoeStyle;
  readonly prop: PropType;
  readonly propColor: string;
  readonly hasWatch: boolean;
  readonly hasTie: boolean;
  readonly tieColor: string;
  readonly standingPose: StandingPoseStyle;
  /** Natural individual walking cadence multiplier (typical 0.82..1.16) */
  readonly walkSpeedScale: number;
}

/**
 * True 7.5-head realistic adult human anatomical proportions normalized to H = 1.0.
 * Ground contact (flat shoe sole) sits strictly at y = 0.000; crown apex at y = 1.000.
 */
export const ANATOMY_CANON = {
  // Vertical landmarks (normalized to total height H = 1.0)
  footSoleY: 0.0,
  ankleY: 0.046,
  calfY: 0.142,
  kneeY: 0.268,
  thighMidY: 0.378,
  hipY: 0.478,
  pelvisY: 0.525,
  waistY: 0.605,
  chestY: 0.728,
  shoulderY: 0.812,
  neckBaseY: 0.836,
  chinY: 0.870,
  headCenterY: 0.935,
  crownY: 1.000,

  // Arm vertical landmarks (hanging naturally at sides)
  elbowY: 0.625,
  wristY: 0.482,
  fingertipY: 0.405,

  // Derived segment lengths (normalized to H = 1.0)
  headHeight: 0.130, // crownY - chinY (~1 / 7.69 of H)
  headWidth: 0.086,
  headDepth: 0.104,
  neckLength: 0.034, // chinY - neckBaseY
  neckRadius: 0.025,
  torsoHeight: 0.311, // neckBaseY - pelvisY
  pelvisToHip: 0.047, // pelvisY - hipY
  upperLegLen: 0.210, // hipY - kneeY
  lowerLegLen: 0.222, // kneeY - ankleY
  upperArmLen: 0.187, // shoulderY - elbowY
  lowerArmLen: 0.143, // elbowY - wristY
  handLen: 0.077, // wristY - fingertipY

  // Transverse landmark half-widths & radii (normalized to H = 1.0)
  shoulderHalfWidth: 0.102,
  chestHalfWidth: 0.094,
  chestHalfDepth: 0.062,
  waistHalfWidth: 0.076,
  waistHalfDepth: 0.052,
  hipHalfWidth: 0.048, // hip joint pivot X offset
  pelvisHalfWidth: 0.088,
  pelvisHalfDepth: 0.058,
  upperArmRadius: 0.025,
  forearmRadius: 0.020,
  thighRadius: 0.041,
  shinRadius: 0.030,
  footLength: 0.136,
  footWidth: 0.046,

  // World-space human standing height bounds (1 unit ≈ 2.5 cm -> 0.38u ≈ 1.72m at HO scale)
  heightMin: 0.345,
  heightMax: 0.415,
  heightAvg: 0.380,
} as const;

export interface BodyProportionsProfile {
  readonly shoulderWidthScale: number;
  readonly chestWidthScale: number;
  readonly chestDepthScale: number;
  readonly waistWidthScale: number;
  readonly waistDepthScale: number;
  readonly pelvisWidthScale: number;
  readonly limbRadiusScale: number;
  readonly bustContour: number;
  readonly posturePitch: number;
}

export const BUILD_PROPORTION_SCALES: Readonly<Record<BodyBuild, BodyProportionsProfile>> = {
  slender: {
    shoulderWidthScale: 0.93,
    chestWidthScale: 0.91,
    chestDepthScale: 0.90,
    waistWidthScale: 0.88,
    waistDepthScale: 0.88,
    pelvisWidthScale: 0.93,
    limbRadiusScale: 0.90,
    bustContour: 0.0,
    posturePitch: 0.0,
  },
  average: {
    shoulderWidthScale: 1.0,
    chestWidthScale: 1.0,
    chestDepthScale: 1.0,
    waistWidthScale: 1.0,
    waistDepthScale: 1.0,
    pelvisWidthScale: 1.0,
    limbRadiusScale: 1.0,
    bustContour: 0.0,
    posturePitch: 0.0,
  },
  broad: {
    shoulderWidthScale: 1.12,
    chestWidthScale: 1.14,
    chestDepthScale: 1.15,
    waistWidthScale: 1.13,
    waistDepthScale: 1.16,
    pelvisWidthScale: 1.08,
    limbRadiusScale: 1.10,
    bustContour: 0.0,
    posturePitch: 0.0,
  },
  elderly: {
    shoulderWidthScale: 0.96,
    chestWidthScale: 0.98,
    chestDepthScale: 1.04,
    waistWidthScale: 1.06,
    waistDepthScale: 1.10,
    pelvisWidthScale: 1.01,
    limbRadiusScale: 0.94,
    bustContour: 0.0,
    posturePitch: 0.045,
  },
};

export const GENDER_PROPORTION_SCALES: Readonly<Record<GenderPresentation, BodyProportionsProfile>> = {
  masculine: {
    shoulderWidthScale: 1.06,
    chestWidthScale: 1.04,
    chestDepthScale: 1.03,
    waistWidthScale: 1.03,
    waistDepthScale: 1.02,
    pelvisWidthScale: 0.96,
    limbRadiusScale: 1.03,
    bustContour: 0.002,
    posturePitch: 0.0,
  },
  feminine: {
    shoulderWidthScale: 0.90,
    chestWidthScale: 0.92,
    chestDepthScale: 0.96,
    waistWidthScale: 0.84,
    waistDepthScale: 0.88,
    pelvisWidthScale: 1.06,
    limbRadiusScale: 0.91,
    bustContour: 0.011,
    posturePitch: 0.0,
  },
  neutral: {
    shoulderWidthScale: 0.98,
    chestWidthScale: 0.98,
    chestDepthScale: 0.99,
    waistWidthScale: 0.95,
    waistDepthScale: 0.96,
    pelvisWidthScale: 1.0,
    limbRadiusScale: 0.97,
    bustContour: 0.004,
    posturePitch: 0.0,
  },
};

/**
 * Dual-LOD articulated miniature figurine rig.
 * - LOD 0 (`lod0Group`): Full 10-bone anatomical rig with neck, elbows, knees, and rolling suitcase wheels.
 * - LOD 1 (`lod1Group`): Compact 6-bone sculpted silhouette rig for mid-distance crowds.
 * Root sits strictly at ground contact (y = 0); local +Z is forward, +X is character-left.
 */
export interface HeroCharacterRig {
  readonly root: THREE.Group;
  readonly lod0Group: THREE.Group;
  readonly lod1Group: THREE.Group;
  currentLod: 0 | 1;

  // LOD 0 articulated bones (10-bone hierarchy + trailing suitcase)
  readonly pelvis: THREE.Group;
  readonly torso: THREE.Group;
  readonly neck: THREE.Group;
  readonly head: THREE.Group;
  readonly leftShoulder: THREE.Group;
  readonly leftElbow: THREE.Group;
  readonly rightShoulder: THREE.Group;
  readonly rightElbow: THREE.Group;
  readonly leftHip: THREE.Group;
  readonly leftKnee: THREE.Group;
  readonly leftAnkle: THREE.Group;
  readonly rightHip: THREE.Group;
  readonly rightKnee: THREE.Group;
  readonly rightAnkle: THREE.Group;
  readonly suitcaseGroup: THREE.Group | null;
  readonly suitcaseWheelL: THREE.Object3D | null;
  readonly suitcaseWheelR: THREE.Object3D | null;

  // LOD 1 compact articulated bones (6-bone lightweight hierarchy)
  readonly lod1Pelvis: THREE.Group;
  readonly lod1Torso: THREE.Group;
  readonly lod1Head: THREE.Group;
  readonly lod1LeftShoulder: THREE.Group;
  readonly lod1RightShoulder: THREE.Group;
  readonly lod1LeftHip: THREE.Group;
  readonly lod1RightHip: THREE.Group;

  // Anatomical & identity metadata
  readonly propHand: PropHand;
  readonly appearance: CharacterAppearance;
  readonly hipHeight: number;
  readonly kneeHeight: number;
  readonly upperLegLen: number;
  readonly lowerLegLen: number;
  readonly upperArmLen: number;
  readonly lowerArmLen: number;
  readonly archetype: CharacterArchetype;
}

/**
 * Runtime performance & LOD breakdown telemetry for active pedestrians.
 */
export interface CharacterLodStats {
  readonly activeTotal: number;
  readonly lod0Count: number;
  readonly lod1Count: number;
  readonly lod2InstancedCount: number;
  readonly characterMeshes: number;
  readonly characterTriangles: number;
}

/**
 * Per-instance visual attributes for LOD 2 background instanced citizens.
 */
export interface InstancedCitizenVisual {
  readonly height: number;
  readonly buildScale: number;
  readonly skinColor: THREE.Color;
  readonly hairColor: THREE.Color;
  readonly coatColor: THREE.Color;
  readonly trouserColor: THREE.Color;
  readonly hasHat: boolean;
}

/**
 * Per-frame pose input for LOD 2 background instanced citizens.
 */
export interface InstancedPoseInput {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly walkPhase: number;
  readonly strideAmp: number;
  readonly seated: boolean;
  readonly headYaw: number;
  readonly scale: number;
  readonly stairs?: StairPose;
}

/**
 * Sculpted anatomical BufferGeometry templates (normalized to H = 1.0)
 * consumed by LOD 2 InstancedCrowdRenderer.
 */
export interface SculptedLod2Templates {
  readonly head: THREE.BufferGeometry;
  readonly hair: THREE.BufferGeometry;
  readonly torso: THREE.BufferGeometry;
  readonly arm: THREE.BufferGeometry;
  readonly leg: THREE.BufferGeometry;
}
