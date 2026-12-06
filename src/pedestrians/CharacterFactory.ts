import * as THREE from 'three';
import { SeededRandom } from '@/core/SeededRandom';
import { STAIR_CROUCH } from './StairMotion';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  ALL_CHARACTER_ARCHETYPES,
  ANATOMY_CANON,
  normalizeCharacterArchetype,
  normalizeHairStyle,
  type AnyCharacterArchetype,
  type AnyHairStyle,
  type BodyBuild,
  type CharacterAppearance,
  type CharacterArchetype,
  type FaceMorphParams,
  type GenderPresentation,
  type HairStyle,
  type HeroCharacterRig,
  type InstancedCitizenVisual,
  type InstancedPoseInput,
  type OutfitColors,
  type PropType,
  type SculptedLod2Templates,
  type ShoeStyle,
  type StandingPoseStyle,
} from './CharacterTypes';
import {
  createCharacterMaterialSet,
  mergePaintedGeometries,
  paintGeometryVertexColors,
  type CharacterMaterialSet,
} from './CharacterMaterials';
import {
  TORSO_LOCAL_ANCHORS,
  buildSculptedForearm,
  buildSculptedHand,
  buildSculptedHead,
  buildSculptedLod2Templates,
  buildSculptedNeck,
  buildSculptedShin,
  buildSculptedShoe,
  buildSculptedThigh,
  buildSculptedUpperArm,
  getCombinedBodyProfile,
} from './AnatomySculptor';
import {
  buildLod1WardrobeTorso,
  buildWardrobeForearm,
  buildWardrobeShin,
  buildWardrobeThigh,
  buildWardrobeTorso,
  buildWardrobeUpperArm,
  usesBareCalves,
  type WardrobeParts,
} from './WardrobeBuilder';
import {
  buildAccessoryGeometry,
  buildHairGeometry,
  buildRollingSuitcaseRig,
  buildWristwatchGeometry,
} from './HairAndAccessories';

// Re-export all character types & constants for clean backwards-compatible imports
export * from './CharacterTypes';
export type { CharacterMaterialSet } from './CharacterMaterials';

// ============================================================================
// Hand-Painted Miniature Railway Figurine Color Palettes (Preiser / Wunderland)
// ============================================================================

const SUIT_COAT_PALETTE = [
  '#232d3b', // deep railway navy
  '#2d3138', // charcoal wool
  '#384252', // slate pinstripe blue
  '#3b3530', // dark espresso tweed
  '#474c54', // graphite grey
  '#2a3642', // midnight steel
] as const;

const LONG_COAT_PALETTE = [
  '#b5956c', // camel wool trench
  '#9c8873', // warm taupe overcoat
  '#71323f', // muted burgundy wool
  '#2c4237', // heritage forest green
  '#293546', // deep navy wool
  '#5e5952', // heather tweed
  '#a68f78', // oatmeal wool
  '#4a3a30', // chestnut brown
] as const;

const CASUAL_JACKET_PALETTE = [
  '#3c4e61', // steel slate jacket
  '#4f5a46', // muted olive field jacket
  '#5d473a', // walnut suede
  '#383d46', // charcoal bomber
  '#6c3d3b', // muted rust brick
  '#515866', // heather slate
  '#7c6c58', // sand canvas
] as const;

const DRESS_PALETTE = [
  '#6f2e3d', // muted claret wool
  '#2d463c', // deep pine
  '#324359', // slate indigo
  '#8c6449', // terracotta camel
  '#57455c', // plum slate
  '#8f7f6d', // warm stone
] as const;

const TROUSER_PALETTE = [
  '#20242c', // charcoal
  '#272f3d', // dark navy
  '#39312a', // dark walnut
  '#424750', // flannel slate
  '#63584b', // muted khaki
  '#2f3640', // dark denim/chino
] as const;

const SHIRT_PALETTE = [
  '#e2ded6', // crisp ivory
  '#cfd8e2', // pale sky oxford
  '#dbd4c8', // warm cream
  '#c5ccd4', // light heather
  '#d2c5b4', // soft biscuit
] as const;

const TIE_PALETTE = [
  '#782730', // burgundy silk
  '#263952', // deep navy
  '#2c4a3e', // racing green
  '#694b2d', // muted bronze
  '#4a3444', // plum
  '#384454', // steel slate
] as const;

const SKIN_PALETTE = [
  '#edcab2',
  '#e1b596',
  '#cfa07e',
  '#b68461',
  '#906144',
  '#6c442e',
] as const;

const HAIR_PALETTE = [
  '#1d1815', // natural black
  '#38281d', // dark espresso
  '#593e2a', // warm chestnut
  '#856444', // light brown / dark blonde
  '#542d22', // muted auburn
  '#6d6861', // salt-and-pepper
] as const;

const ELDERLY_HAIR_PALETTE = [
  '#b5afa6', // silver grey
  '#9e988f', // warm pewter
  '#c9c4bc', // soft white-silver
  '#857e75', // steel grey
] as const;

const SHOE_PALETTE = ['#1b1715', '#342019', '#4c3221', '#24262b'] as const;

const COMMUTER_SKIN_PALETTE = [
  '#f0d5c1', ...SKIN_PALETTE, '#80503b', '#513223',
] as const;
const COMMUTER_TOPS = ['#25354b', '#37393e', '#aa9171', '#58634d', '#643640', '#405a74', '#7b7771'] as const;
const COMMUTER_BRIGHT_TOPS = ['#b76147', '#b78738'] as const;
const COMMUTER_BOTTOMS = ['#2c3139', '#263748', '#80735e', '#535a46', '#493239', '#4b5b72'] as const;
const COMMUTER_HAIR_SHAPES = ['short_parted', 'textured_short', 'bob', 'tied_back'] as const;
const COMMUTER_ACCESSORIES = ['none', 'backpack', 'shoulder_bag', 'coat', 'hat'] as const;

export interface CommuterVariety {
  readonly heightScale: number;
  readonly buildScale: number;
  readonly skinColor: string;
  readonly topColor: string;
  readonly bottomColor: string;
  readonly shoeColor: string;
  readonly hairColor: string;
  readonly hairShape: typeof COMMUTER_HAIR_SHAPES[number];
  readonly accessory: typeof COMMUTER_ACCESSORIES[number];
  readonly accessoryColor: string;
}

/** Its own RNG stream keeps cosmetic draws independent of route and animation seeds. */
export function generateCommuterVariety(seed: number, citizenId: string): CommuterVariety {
  const rng = new SeededRandom(`${seed}:commuter:${citizenId}`);
  return {
    heightScale: rng.range(0.92, 1.08),
    buildScale: rng.range(0.9, 1.1),
    skinColor: rng.pick(COMMUTER_SKIN_PALETTE),
    topColor: rng.pick(rng.chance(0.045) ? COMMUTER_BRIGHT_TOPS : COMMUTER_TOPS),
    bottomColor: rng.pick(COMMUTER_BOTTOMS),
    shoeColor: rng.pick(SHOE_PALETTE),
    hairColor: rng.pick(HAIR_PALETTE),
    hairShape: rng.pick(COMMUTER_HAIR_SHAPES),
    accessory: rng.chance(0.4) ? rng.pick(COMMUTER_ACCESSORIES.slice(1)) : 'none',
    accessoryColor: rng.pick(COMMUTER_BOTTOMS),
  };
}

function paintCommuterAccessory(
  variety: CommuterVariety,
  appearance: CharacterAppearance,
  anchor: 'torso' | 'head'
): THREE.BufferGeometry[] {
  const h = appearance.height;
  const kind = variety.accessory;
  const parts: THREE.BufferGeometry[] = [];
  if (anchor === 'head' && kind === 'hat') {
    parts.push(
      new THREE.CylinderGeometry(0.039 * h, 0.046 * h, 0.032 * h, 8).scale(1, 1, 1.18)
        .translate(0, 0.126 * h, 0),
      new THREE.CylinderGeometry(0.057 * h, 0.057 * h, 0.006 * h, 8).scale(1, 1, 1.2)
        .translate(0, 0.109 * h, 0.008 * h)
    );
  } else if (anchor === 'torso' && kind === 'coat' && appearance.archetype !== 'woman_long_coat') {
    parts.push(new THREE.CylinderGeometry(0.083 * h, 0.104 * h, 0.162 * h, 8).scale(1, 1, 0.72)
      .translate(0, -0.033 * h, 0));
  } else if (anchor === 'torso' && appearance.prop !== 'backpack' && appearance.prop !== 'shoulder_bag') {
    if (kind === 'backpack') parts.push(new THREE.BoxGeometry(0.126 * h, 0.174 * h, 0.071 * h)
      .translate(0, 0.175 * h, -0.079 * h));
    if (kind === 'shoulder_bag') parts.push(new THREE.BoxGeometry(0.082 * h, 0.10 * h, 0.062 * h)
      .translate(-0.101 * h, 0.028 * h, 0.014 * h));
  }
  const color = kind === 'coat' ? appearance.coatColor : variety.accessoryColor;
  return parts.map(part => {
    const painted = paintGeometryVertexColors(part, color);
    part.dispose();
    return painted;
  });
}

// Cached linear palette entries feed vertex/instance colors on the shared character materials.
const commuterColors = new Map<string, THREE.Color>();
function commuterColor(hex: string): THREE.Color {
  let color = commuterColors.get(hex);
  if (!color) {
    color = new THREE.Color(hex);
    commuterColors.set(hex, color);
  }
  return color;
}

function configureInstancedVariety(
  material: THREE.MeshStandardMaterial,
  templates: SculptedLod2Templates,
  variants: readonly CommuterVariety[]
): { torso: THREE.BufferGeometry; materials: { hair: THREE.MeshStandardMaterial; torso: THREE.MeshStandardMaterial; leg: THREE.MeshStandardMaterial } } {
  // Keep shoes, hair and carried items in their original seven batches.
  const leg = templates.leg;
  const bag = new THREE.BoxGeometry(1, 1, 1);
  for (const [geometry, part] of [[templates.torso, 0], [bag, 1]] as const) {
    const values = new Uint8Array(geometry.getAttribute('position').count).fill(part);
    geometry.setAttribute('commuterBag', new THREE.Uint8BufferAttribute(values, 1));
  }
  const torso = mergeGeometries([templates.torso, bag]);
  templates.torso.dispose();
  bag.dispose();
  if (!torso) throw new Error('Commuter torso and bag have mismatched geometry attributes');

  const styles = new THREE.InstancedBufferAttribute(new Float32Array(2 * variants.length), 2);
  const shoes = new THREE.InstancedBufferAttribute(new Float32Array(3 * variants.length), 3);
  const bags = new THREE.InstancedBufferAttribute(new Float32Array(3 * variants.length), 3);
  variants.forEach((variant, index) => {
    styles.setXY(index, COMMUTER_HAIR_SHAPES.indexOf(variant.hairShape), COMMUTER_ACCESSORIES.indexOf(variant.accessory));
    const shoe = commuterColor(variant.shoeColor);
    const accessory = commuterColor(variant.accessoryColor);
    shoes.setXYZ(index, shoe.r, shoe.g, shoe.b);
    bags.setXYZ(index, accessory.r, accessory.g, accessory.b);
  });
  templates.hair.setAttribute('commuterStyle', styles);
  torso.setAttribute('commuterStyle', styles);
  torso.setAttribute('commuterTrim', bags);
  leg.setAttribute('commuterTrim', shoes);

  // Compile detail code only for the mesh that uses it. Head and arms retain
  // the original shader, and both legs share the same shoe material.
  const variantMaterial = (name: string, attributes: string, position: string, color = '') => {
    const variant = material.clone();
    variant.name = 'CharacterInstanced' + name;
    variant.customProgramCacheKey = () => 'commuter-' + name;
    variant.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + attributes)
        .replace('#include <color_vertex>', '#include <color_vertex>\n' + color)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + position);
    };
    return variant;
  };
  const hair = variantMaterial('Hair', 'attribute vec2 commuterStyle;', `
    if (commuterStyle.y == 4.0) {
      transformed.y = 0.035 + max(position.y, 0.012) * 0.58;
      transformed.xz *= mix(1.27, 1.04, step(0.035, position.y));
    } else if (commuterStyle.x == 0.0) {
      transformed.y *= 0.89;
    } else if (commuterStyle.x == 1.0) {
      transformed.y += 0.009 * smoothstep(0.01, 0.07, position.y);
    } else if (commuterStyle.x == 2.0) {
      transformed.y -= 0.048 * (1.0 - smoothstep(-0.02, 0.028, position.y));
      transformed.x *= 1.10;
    } else {
      transformed.z -= 0.025 * (1.0 - smoothstep(-0.043, 0.0, position.z));
    }
  `);
  const clothing = variantMaterial('Torso',
    'attribute float commuterBag; attribute vec2 commuterStyle; attribute vec3 commuterTrim;',
    `
      float accessory = commuterStyle.y;
      if (commuterBag == 1.0) {
        if (accessory == 1.0) {
          transformed = position * vec3(0.126, 0.174, 0.071) + vec3(0.0, 0.049, -0.083);
        } else if (accessory == 2.0) {
          transformed = position * vec3(0.082, 0.10, 0.062) + vec3(-0.101, -0.096, 0.014);
        } else {
          transformed = vec3(0.0);
        }
      } else if (accessory == 3.0) {
        transformed.y -= 0.10 * (1.0 - smoothstep(-0.175, -0.046, position.y));
      }
    `,
    'if (commuterBag == 1.0) vColor.xyz = commuterTrim;'
  );
  const footwear = variantMaterial('Shoes', 'attribute vec3 commuterTrim;', '',
    'if (position.y < -0.429) vColor.xyz = commuterTrim;');
  return { torso, materials: { hair, torso: clothing, leg: footwear } };
}

const LUGGAGE_PALETTE = [
  '#9da5b0', // brushed aluminum carry-on
  '#3c424b', // graphite hardshell
  '#6d3f26', // cognac leather
  '#2d2724', // espresso leather
  '#722f37', // oxblood leather
  '#33453d', // heritage green canvas
] as const;

const WORKER_OVERALLS_PALETTE = ['#2b4d78', '#2f5682', '#26456b'] as const;
const WORKER_HIVIS_MATTE = '#c8a33a'; // strictly matte painted railway ochre-amber (no neon!)
const SUPERVISOR_NAVY = '#1d283b';
const SCARF_PALETTE = ['#7a343b', '#384c5e', '#7d684a', '#3d5245'] as const;

const STANDING_POSES_GENERAL: readonly StandingPoseStyle[] = [
  'relaxed',
  'contrapposto_left',
  'contrapposto_right',
  'hand_in_pocket',
  'looking_over_shoulder',
  'observational',
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function generateFaceMorph(
  rng: SeededRandom,
  gender: GenderPresentation,
  build: BodyBuild
): FaceMorphParams {
  const jawBase = gender === 'masculine' ? 1.04 : gender === 'feminine' ? 0.92 : 0.98;
  const cheekBase = build === 'broad' ? 1.07 : build === 'slender' ? 0.93 : 1.0;
  const browBase = gender === 'masculine' ? 1.06 : gender === 'feminine' ? 0.90 : 0.98;

  return {
    jawWidth: clamp(jawBase + rng.range(-0.08, 0.08), 0.85, 1.14),
    cheekFullness: clamp(cheekBase + rng.range(-0.07, 0.07), 0.88, 1.15),
    chinLength: clamp(1.0 + rng.range(-0.08, 0.08), 0.90, 1.11),
    noseProjection: clamp(1.0 + rng.range(-0.12, 0.14), 0.85, 1.18),
    browDepth: clamp(browBase + rng.range(-0.08, 0.09), 0.82, 1.18),
    headAspect: clamp(1.0 + rng.range(-0.05, 0.05), 0.93, 1.07),
  };
}

/**
 * Generates a rich, individualized procedural `CharacterAppearance` across ALL 12 archetypes
 * (never producing identical clones: varies height, build, gender, faceMorph, skin/hair tones,
 * muted tailored palettes, footwear, accessories, standing posture, and natural walk cadence).
 *
 * Accepts legacy Phase 1A archetype names seamlessly via `normalizeCharacterArchetype`.
 */
export function generateCharacterAppearance(
  rng: SeededRandom,
  forcedArchetype?: AnyCharacterArchetype,
  forcedProp?: PropType,
  overrides?: Partial<CharacterAppearance>
): CharacterAppearance {
  // 1. Resolve canonical archetype
  let archetype: CharacterArchetype;
  if (forcedArchetype !== undefined) {
    archetype = normalizeCharacterArchetype(forcedArchetype);
  } else {
    const roll = rng.next();
    if (roll < 0.18) archetype = 'business_commuter';
    else if (roll < 0.34) archetype = 'woman_long_coat';
    else if (roll < 0.48) archetype = 'casual_commuter';
    else if (roll < 0.58) archetype = 'phone_commuter';
    else if (roll < 0.68) archetype = 'rolling_luggage_traveler';
    else if (roll < 0.76) archetype = 'shoulder_bag_commuter';
    else if (roll < 0.84) archetype = 'elderly_commuter';
    else if (roll < 0.91) archetype = 'train_watcher';
    else if (roll < 0.95) archetype = 'station_supervisor';
    else if (roll < 0.98) archetype = 'maintenance_engineer';
    else archetype = 'seated_passenger';
  }

  // 2. Gender & build conditioned naturally per archetype
  let gender: GenderPresentation;
  let build: BodyBuild;

  switch (archetype) {
    case 'woman_long_coat':
      gender = 'feminine';
      build = rng.pick(['slender', 'average', 'average']);
      break;
    case 'elderly_commuter':
      gender = rng.chance(0.5) ? 'masculine' : 'feminine';
      build = 'elderly';
      break;
    case 'maintenance_engineer':
    case 'console_technician':
      gender = rng.chance(0.82) ? 'masculine' : 'neutral';
      build = rng.pick(['average', 'broad', 'average']);
      break;
    case 'station_supervisor':
      gender = rng.chance(0.75) ? 'masculine' : 'feminine';
      build = rng.pick(['average', 'broad']);
      break;
    case 'business_commuter':
    case 'train_watcher':
      gender = rng.chance(0.72) ? 'masculine' : 'feminine';
      build = rng.pick(['slender', 'average', 'broad']);
      break;
    case 'seated_passenger':
      gender = rng.chance(0.55) ? 'feminine' : 'masculine';
      build = rng.pick(['slender', 'average', 'broad']);
      break;
    default:
      gender = rng.pick(['masculine', 'feminine', 'neutral']);
      build = rng.pick(['slender', 'average', 'average', 'broad']);
      break;
  }

  // 3. Individualized height strictly within [0.345..0.415]
  const hMin =
    build === 'elderly'
      ? 0.346
      : gender === 'feminine'
        ? 0.348
        : gender === 'masculine'
          ? 0.372
          : 0.358;
  const hMax =
    build === 'elderly'
      ? 0.382
      : gender === 'feminine'
        ? 0.388
        : gender === 'masculine'
          ? 0.414
          : 0.402;
  const height = clamp(rng.range(hMin, hMax), ANATOMY_CANON.heightMin, ANATOMY_CANON.heightMax);

  const skinColor = rng.pick(SKIN_PALETTE);
  const hairColor =
    archetype === 'elderly_commuter' ? rng.pick(ELDERLY_HAIR_PALETTE) : rng.pick(HAIR_PALETTE);
  const faceMorph = generateFaceMorph(rng, gender, build);

  // 4. Hairstyle, wardrobe colors, footwear, props, posture
  let hairStyle: HairStyle;
  let outfitColors: OutfitColors;
  let shoeColor: string = rng.pick(SHOE_PALETTE);
  let shoeStyle: ShoeStyle = 'oxford';
  let prop: PropType = 'none';
  let propColor: string = rng.pick(LUGGAGE_PALETTE);
  let hasWatch = rng.chance(0.42);
  let hasTie = false;
  let tieColor: string = rng.pick(TIE_PALETTE);
  let standingPose: StandingPoseStyle = rng.pick(STANDING_POSES_GENERAL);
  let walkSpeedScale = clamp(rng.range(0.88, 1.14), 0.82, 1.16);

  switch (archetype) {
    case 'business_commuter': {
      hairStyle =
        gender === 'feminine'
          ? rng.pick(['bob', 'tied_back', 'shoulder_length'])
          : rng.pick(['side_part', 'short_parted', 'receding']);
      const suitHex = rng.pick(SUIT_COAT_PALETTE);
      outfitColors = {
        coat: suitHex,
        trouser: suitHex,
        shirt: rng.pick(SHIRT_PALETTE),
        accent: '#30241c',
        sock: '#22262e',
      };
      shoeStyle = gender === 'feminine' ? 'loafer' : 'oxford';
      hasTie = gender !== 'feminine' || rng.chance(0.35);
      hasWatch = rng.chance(0.75);
      prop = rng.chance(0.72) ? 'briefcase' : rng.pick(['umbrella', 'coffee_cup']);
      standingPose = rng.pick(['contrapposto_left', 'checking_watch', 'relaxed', 'hand_in_pocket']);
      break;
    }

    case 'woman_long_coat': {
      hairStyle = rng.pick(['shoulder_length', 'bob', 'tied_back']);
      outfitColors = {
        coat: rng.pick(LONG_COAT_PALETTE),
        trouser: rng.pick(['#232730', '#352a25', '#28313d']),
        shirt: rng.pick(SHIRT_PALETTE),
        accent: '#4a3526',
        sock: '#2a2624',
      };
      shoeStyle = rng.pick(['heel', 'loafer', 'boot']);
      prop = rng.chance(0.78) ? 'handbag' : rng.pick(['umbrella', 'coffee_cup']);
      standingPose = rng.pick(['contrapposto_right', 'contrapposto_left', 'watching_train', 'relaxed']);
      break;
    }

    case 'casual_commuter': {
      hairStyle =
        gender === 'feminine'
          ? rng.pick(['shoulder_length', 'bob', 'tied_back'])
          : rng.pick(['textured_short', 'short_parted', 'shaved']);
      outfitColors = {
        coat: rng.pick(CASUAL_JACKET_PALETTE),
        trouser: rng.pick(TROUSER_PALETTE),
        shirt: rng.pick(SHIRT_PALETTE),
        accent: '#4d463e',
        sock: '#2b2e35',
      };
      shoeStyle = rng.pick(['loafer', 'boot', 'oxford']);
      prop = rng.pick(['backpack', 'coffee_cup', 'umbrella', 'none']);
      standingPose = rng.pick(['hand_in_pocket', 'relaxed', 'contrapposto_left', 'looking_over_shoulder']);
      break;
    }

    case 'phone_commuter': {
      hairStyle =
        gender === 'feminine'
          ? rng.pick(['shoulder_length', 'tied_back', 'bob'])
          : rng.pick(['textured_short', 'short_parted', 'side_part']);
      outfitColors = {
        coat: rng.pick(CASUAL_JACKET_PALETTE),
        trouser: rng.pick(TROUSER_PALETTE),
        shirt: rng.pick(SHIRT_PALETTE),
        accent: '#3e444e',
        sock: '#272a30',
      };
      shoeStyle = rng.pick(['loafer', 'oxford']);
      prop = 'phone';
      standingPose = 'checking_phone';
      break;
    }

    case 'rolling_luggage_traveler': {
      hairStyle =
        gender === 'feminine'
          ? rng.pick(['tied_back', 'bob', 'shoulder_length'])
          : rng.pick(['short_parted', 'side_part', 'textured_short']);
      outfitColors = {
        coat: rng.pick(LONG_COAT_PALETTE),
        trouser: rng.pick(TROUSER_PALETTE),
        shirt: rng.pick(SHIRT_PALETTE),
        accent: '#3d2c21',
        sock: '#25282f',
      };
      shoeStyle = rng.pick(['oxford', 'loafer', 'boot']);
      hasWatch = true;
      prop = 'rolling_suitcase';
      standingPose = rng.pick(['checking_watch', 'watching_train', 'contrapposto_left']);
      break;
    }

    case 'maintenance_engineer': {
      hairStyle = 'helmet_hair';
      const overallHex = rng.pick(WORKER_OVERALLS_PALETTE);
      outfitColors = {
        coat: overallHex,
        trouser: overallHex,
        shirt: '#c7c2b8',
        accent: WORKER_HIVIS_MATTE,
        sock: '#26292e',
      };
      shoeColor = '#281d16';
      shoeStyle = 'boot';
      hasWatch = true;
      prop = rng.chance(0.55) ? 'toolbox' : 'clipboard';
      propColor = '#992d26';
      standingPose = rng.pick(['observational', 'contrapposto_left', 'relaxed']);
      break;
    }

    case 'station_supervisor': {
      hairStyle = 'supervisor_cap';
      outfitColors = {
        coat: SUPERVISOR_NAVY,
        trouser: '#192130',
        shirt: '#e5e2da',
        accent: '#8d242c',
        sock: '#181c24',
      };
      shoeColor = '#181615';
      shoeStyle = 'oxford';
      hasTie = true;
      tieColor = '#6e232a';
      hasWatch = true;
      prop = rng.chance(0.75) ? 'clipboard' : 'none';
      standingPose = rng.pick(['observational', 'watching_train', 'checking_watch']);
      break;
    }

    case 'elderly_commuter': {
      hairStyle =
        gender === 'feminine'
          ? rng.pick(['tied_back', 'bob'])
          : rng.pick(['receding', 'short_parted']);
      outfitColors = {
        coat: rng.pick(['#5e5952', '#736556', '#3d454e', '#4c3e35']),
        trouser: rng.pick(['#34363c', '#453c34', '#2c3138']),
        shirt: '#ddd7cb',
        accent: rng.pick(SCARF_PALETTE),
        sock: '#2b2b2e',
      };
      shoeStyle = 'loafer';
      prop = rng.chance(0.72) ? 'umbrella' : rng.pick(['handbag', 'none']);
      propColor = '#28303b';
      standingPose = rng.pick(['relaxed', 'observational', 'watching_train']);
      walkSpeedScale = clamp(rng.range(0.82, 0.92), 0.82, 1.16);
      break;
    }

    case 'seated_passenger': {
      hairStyle =
        gender === 'feminine'
          ? rng.pick(['bob', 'shoulder_length', 'tied_back'])
          : rng.pick(['short_parted', 'textured_short', 'receding']);
      const dressTone = rng.pick(DRESS_PALETTE);
      outfitColors =
        gender === 'feminine'
          ? {
              coat: dressTone,
              trouser: dressTone,
              shirt: '#e0d9ce',
              accent: '#4a3525',
              sock: '#2c2826',
            }
          : {
              coat: rng.pick(CASUAL_JACKET_PALETTE),
              trouser: rng.pick(TROUSER_PALETTE),
              shirt: rng.pick(SHIRT_PALETTE),
              accent: '#3e352e',
              sock: '#26292e',
            };
      shoeStyle = gender === 'feminine' ? rng.pick(['heel', 'loafer']) : 'loafer';
      prop = rng.pick(['coffee_cup', 'handbag', 'none']);
      standingPose = 'relaxed';
      break;
    }

    case 'shoulder_bag_commuter': {
      hairStyle =
        gender === 'feminine'
          ? rng.pick(['shoulder_length', 'bob', 'tied_back'])
          : rng.pick(['textured_short', 'short_parted', 'side_part']);
      outfitColors = {
        coat: rng.pick(CASUAL_JACKET_PALETTE),
        trouser: rng.pick(TROUSER_PALETTE),
        shirt: rng.pick(SHIRT_PALETTE),
        accent: '#593d28',
        sock: '#282c32',
      };
      shoeStyle = rng.pick(['loafer', 'boot']);
      prop = 'shoulder_bag';
      propColor = rng.pick(['#6b4027', '#4a3525', '#344038', '#3c3b40']);
      standingPose = rng.pick(['contrapposto_right', 'looking_over_shoulder', 'relaxed']);
      break;
    }

    case 'train_watcher': {
      hairStyle =
        gender === 'feminine'
          ? rng.pick(['bob', 'tied_back'])
          : rng.pick(['side_part', 'short_parted', 'receding']);
      const coatHex = rng.pick(SUIT_COAT_PALETTE);
      outfitColors = {
        coat: coatHex,
        trouser: rng.pick(TROUSER_PALETTE),
        shirt: rng.pick(SHIRT_PALETTE),
        accent: '#3c2f26',
        sock: '#23272e',
      };
      shoeStyle = 'oxford';
      hasTie = gender !== 'feminine';
      hasWatch = true;
      prop = rng.pick(['briefcase', 'umbrella', 'coffee_cup', 'none']);
      standingPose = 'watching_train';
      break;
    }

    case 'console_technician': {
      hairStyle = 'helmet_hair';
      const techBlue = rng.pick(WORKER_OVERALLS_PALETTE);
      outfitColors = {
        coat: techBlue,
        trouser: techBlue,
        shirt: '#c7c2b8',
        accent: WORKER_HIVIS_MATTE,
        sock: '#24272c',
      };
      shoeColor = '#251c16';
      shoeStyle = 'boot';
      hasWatch = true;
      prop = rng.chance(0.7) ? 'wrench' : 'clipboard';
      propColor = '#9aa3ad';
      standingPose = 'observational';
      break;
    }
  }

  if (forcedProp !== undefined) {
    prop = forcedProp;
  }

  const base: CharacterAppearance = {
    archetype,
    height,
    build,
    gender,
    faceMorph,
    skinColor,
    hairColor,
    hairStyle,
    outfitColors,
    coatColor: outfitColors.coat,
    trouserColor: outfitColors.trouser,
    shirtColor: outfitColors.shirt,
    shoeColor,
    shoeStyle,
    prop,
    propColor,
    hasWatch,
    hasTie,
    tieColor,
    standingPose,
    walkSpeedScale,
  };

  if (!overrides) {
    return base;
  }

  const mergedOutfit: OutfitColors = {
    coat: overrides.outfitColors?.coat ?? overrides.coatColor ?? base.outfitColors.coat,
    trouser: overrides.outfitColors?.trouser ?? overrides.trouserColor ?? base.outfitColors.trouser,
    shirt: overrides.outfitColors?.shirt ?? overrides.shirtColor ?? base.outfitColors.shirt,
    accent: overrides.outfitColors?.accent ?? base.outfitColors.accent,
    sock: overrides.outfitColors?.sock ?? base.outfitColors.sock,
  };

  const resolvedHair = overrides.hairStyle
    ? normalizeHairStyle(overrides.hairStyle as AnyHairStyle)
    : base.hairStyle;

  const resolvedArchetype = overrides.archetype
    ? normalizeCharacterArchetype(overrides.archetype as AnyCharacterArchetype)
    : base.archetype;

  return {
    ...base,
    ...overrides,
    archetype: resolvedArchetype,
    hairStyle: resolvedHair,
    height: clamp(overrides.height ?? base.height, ANATOMY_CANON.heightMin, ANATOMY_CANON.heightMax),
    faceMorph: overrides.faceMorph ? { ...base.faceMorph, ...overrides.faceMorph } : base.faceMorph,
    outfitColors: mergedOutfit,
    coatColor: mergedOutfit.coat,
    trouserColor: mergedOutfit.trouser,
    shirtColor: mergedOutfit.shirt,
  };
}

/**
 * Generates a soft dark radial-gradient CanvasTexture for grounded miniature contact shadows.
 * Works cleanly in headless Vitest environments where `document` / 2D canvas may be absent.
 */
function createContactShadowTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0.0, 'rgba(6, 5, 4, 0.58)');
  grad.addColorStop(0.55, 'rgba(6, 5, 4, 0.28)');
  grad.addColorStop(1.0, 'rgba(6, 5, 4, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Dual-LOD sculpted miniature railway figurine factory (Phase 1B).
 * - LOD 0: Full 10-bone articulated Preiser-grade figurine (`pelvis -> torso -> neck -> head`,
 *   shoulders/elbows, hips/knees, rotating suitcase wheels) merged cleanly by material (1–2 meshes per bone).
 * - LOD 1: Compact 6-bone articulated sculpted figurine matching the exact same silhouette & colors.
 * - Grounding invariant: Shoe soles sit strictly at local `y = 0.000` in neutral stance!
 */
export class CharacterFactory {
  private readonly materials: CharacterMaterialSet;
  private readonly ownsMaterials: boolean;
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];

  constructor(materials?: CharacterMaterialSet) {
    if (materials) {
      this.materials = materials;
      this.ownsMaterials = false;
    } else {
      this.materials = createCharacterMaterialSet();
      this.ownsMaterials = true;
    }
  }

  getMaterialSet(): CharacterMaterialSet {
    return this.materials;
  }

  /**
   * Switches a HeroCharacterRig cleanly between LOD 0 (10-bone close-up) and LOD 1 (6-bone mid-range).
   */
  setHeroLod(rig: HeroCharacterRig, lod: 0 | 1): void {
    rig.lod0Group.visible = lod === 0;
    rig.lod1Group.visible = lod === 1;
    rig.currentLod = lod;
  }

  /**
   * Convenience helper to generate and construct a specific archetype hero character.
   */
  createArchetypeCharacter(
    archetype: AnyCharacterArchetype,
    rng: SeededRandom,
    overrides?: Partial<CharacterAppearance>
  ): HeroCharacterRig {
    const appearance = generateCharacterAppearance(rng, archetype, overrides?.prop, overrides);
    return this.createHeroCharacter(appearance);
  }

  /**
   * Backwards-compatible alias for `createHeroCharacter`.
   */
  createHeroRig(appearance: CharacterAppearance): HeroCharacterRig {
    return this.createHeroCharacter(appearance);
  }

  /**
   * Constructs a complete dual-LOD articulated miniature human figurine (`lod0Group` + `lod1Group`).
   * All sub-geometries inside each bone are merged cleanly by material (`fabricMatte` + optional `satinDetail`)
   * with `castShadow = false` and `receiveShadow = true`.
   */
  createHeroCharacter(appearance: CharacterAppearance, variety?: CommuterVariety): HeroCharacterRig {
    if (appearance.archetype === 'maintenance_engineer' || appearance.archetype === 'console_technician' ||
        appearance.archetype === 'station_supervisor') variety = undefined;
    if (variety) {
      appearance = {
        ...appearance,
        skinColor: variety.skinColor,
        hairColor: variety.hairColor,
        hairStyle: variety.hairShape,
        coatColor: variety.topColor,
        trouserColor: variety.bottomColor,
        shoeColor: variety.shoeColor,
        outfitColors: { ...appearance.outfitColors, coat: variety.topColor, trouser: variety.bottomColor },
      };
    }
    const h = appearance.height;
    const prof = getCombinedBodyProfile(appearance.build, appearance.gender);

    const hipHeight = ANATOMY_CANON.hipY * h; // 0.478 * h
    const kneeHeight = ANATOMY_CANON.kneeY * h; // 0.268 * h
    const upperLegLen = ANATOMY_CANON.upperLegLen * h; // 0.210 * h
    const lowerLegLen = ANATOMY_CANON.lowerLegLen * h; // 0.222 * h
    const upperArmLen = ANATOMY_CANON.upperArmLen * h; // 0.187 * h
    const lowerArmLen = ANATOMY_CANON.lowerArmLen * h; // 0.143 * h
    const pelvisToHip = ANATOMY_CANON.pelvisToHip * h; // 0.047 * h

    const shoulderX = ANATOMY_CANON.shoulderHalfWidth * h * prof.shoulderWidthScale * 0.97;
    const shoulderY = TORSO_LOCAL_ANCHORS.shoulderY * h; // 0.287 * h in torso space
    const hipX = ANATOMY_CANON.hipHalfWidth * h * prof.pelvisWidthScale;

    const root = new THREE.Group();
    root.name = `HeroCitizen_${appearance.archetype}`;

    const lod0Group = new THREE.Group();
    lod0Group.name = 'HeroLOD0';
    root.add(lod0Group);

    const lod1Group = new THREE.Group();
    lod1Group.name = 'HeroLOD1';
    lod1Group.visible = false;
    root.add(lod1Group);
    if (variety) {
      const height = ANATOMY_CANON.heightAvg * variety.heightScale / h;
      lod0Group.scale.set(height * variety.buildScale, height, height);
      lod1Group.scale.copy(lod0Group.scale);
    }

    const attachMergedParts = (
      parent: THREE.Object3D,
      parts: WardrobeParts,
      baseName: string
    ): void => {
      // Commuter trim and props use a painted matte finish, so they can share
      // the same draw as the fabric on each articulated bone.
      if (variety && parts.fabric.length > 0) parts.fabric.push(...parts.satin.splice(0));
      if (parts.fabric.length > 0) {
        const geom = mergePaintedGeometries(parts.fabric, true);
        this.ownedGeometries.push(geom);
        const mesh = new THREE.Mesh(geom, this.materials.fabricMatte);
        mesh.name = `${baseName}_Matte`;
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        parent.add(mesh);
      }
      if (parts.satin.length > 0) {
        const geom = mergePaintedGeometries(parts.satin, true);
        this.ownedGeometries.push(geom);
        const mesh = new THREE.Mesh(geom, this.materials.satinDetail);
        mesh.name = `${baseName}_Satin`;
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        parent.add(mesh);
      }
    };

    // Build prop/accessory geometry & determine hand grip poses
    const accessory = buildAccessoryGeometry(appearance);

    // =========================================================================
    // LOD 0: FULL 10-BONE ARTICULATED PREISER-GRADE FIGURINE
    // =========================================================================
    const pelvis = new THREE.Group();
    pelvis.name = 'Bone_Pelvis';
    pelvis.position.set(0, hipHeight, 0);
    lod0Group.add(pelvis);

    const torso = new THREE.Group();
    torso.name = 'Bone_Torso';
    // Torso local y = 0 sits at ANATOMY_CANON.pelvisY (0.525 * h)
    torso.position.set(0, pelvisToHip, 0);
    pelvis.add(torso);

    const torsoParts = buildWardrobeTorso(appearance, 20);
    if (variety) torsoParts.fabric.push(...paintCommuterAccessory(variety, appearance, 'torso'));
    if (accessory.target === 'torso') {
      torsoParts.fabric.push(...accessory.parts.fabric);
      torsoParts.satin.push(...accessory.parts.satin);
    }
    attachMergedParts(torso, torsoParts, 'HeroTorso');

    // Neck bone at neckBaseY (0.836 * h)
    const neck = new THREE.Group();
    neck.name = 'Bone_Neck';
    neck.position.set(0, TORSO_LOCAL_ANCHORS.neckBaseY * h, 0);
    torso.add(neck);
    attachMergedParts(
      neck,
      { fabric: [buildSculptedNeck(h, appearance.skinColor, 12)], satin: [] },
      'HeroNeck'
    );

    // Head bone at chinY (0.870 * h); crown apex sits at 1.000 * h
    const head = new THREE.Group();
    head.name = 'Bone_Head';
    head.position.set(0, ANATOMY_CANON.neckLength * h, 0);
    neck.add(head);

    const headSculpt = buildSculptedHead(h, appearance.faceMorph, appearance.skinColor, {
      includeNeck: false,
      radialSegments: 18,
      hairColor: appearance.hairColor,
    });
    const hairParts = buildHairGeometry(
      h,
      appearance.hairStyle,
      appearance.hairColor,
      appearance.faceMorph,
      false
    );
    attachMergedParts(
      head,
      {
        fabric: [headSculpt, ...hairParts.fabric, ...(variety ? paintCommuterAccessory(variety, appearance, 'head') : [])],
        satin: [...hairParts.satin],
      },
      'HeroHead'
    );

    // Articulated Arms (Shoulder -> Elbow + Hand + Watch + Handheld Prop)
    const buildLod0Arm = (side: 1 | -1): { shoulder: THREE.Group; elbow: THREE.Group } => {
      const label = side === 1 ? 'Left' : 'Right';
      const shoulder = new THREE.Group();
      shoulder.name = `Bone_${label}Shoulder`;
      shoulder.position.set(side * shoulderX, shoulderY, 0);
      torso.add(shoulder);

      attachMergedParts(
        shoulder,
        buildWardrobeUpperArm(appearance, side, 12),
        `Hero${label}UpperArm`
      );

      const elbow = new THREE.Group();
      elbow.name = `Bone_${label}Elbow`;
      elbow.position.set(0, -upperArmLen, 0);
      shoulder.add(elbow);

      const forearmParts = buildWardrobeForearm(appearance, side, 12);
      const handPose = side === 1 ? accessory.handPoseLeft : accessory.handPoseRight;
      const handGeom = buildSculptedHand(h, appearance.skinColor, handPose, side);
      handGeom.translate(0, -lowerArmLen, 0);
      forearmParts.fabric.push(handGeom);

      // Add sculpted wristwatch on left forearm when enabled
      if (side === 1 && appearance.hasWatch) {
        const watch = buildWristwatchGeometry(h, 1);
        forearmParts.fabric.push(...watch.fabric);
        forearmParts.satin.push(...watch.satin);
      }

      // Attach handheld prop to the target elbow bone
      if ((side === 1 && accessory.target === 'leftElbow') || (side === -1 && accessory.target === 'rightElbow')) {
        forearmParts.fabric.push(...accessory.parts.fabric);
        forearmParts.satin.push(...accessory.parts.satin);
      }

      attachMergedParts(elbow, forearmParts, `Hero${label}Forearm`);
      return { shoulder, elbow };
    };

    const leftArm = buildLod0Arm(1);
    const rightArm = buildLod0Arm(-1);

    // Articulated Legs (Hip -> Knee + Shin + Grounded Sculpted Shoe at strictly y = 0.000)
    const buildLod0Leg = (side: 1 | -1): { hip: THREE.Group; knee: THREE.Group; ankle: THREE.Group } => {
      const label = side === 1 ? 'Left' : 'Right';
      const hip = new THREE.Group();
      hip.name = `Bone_${label}Hip`;
      hip.position.set(side * hipX, 0, 0);
      pelvis.add(hip);

      attachMergedParts(hip, buildWardrobeThigh(appearance, side, 14), `Hero${label}Thigh`);

      const knee = new THREE.Group();
      knee.name = `Bone_${label}Knee`;
      knee.position.set(0, -upperLegLen, 0);
      hip.add(knee);

      attachMergedParts(knee, buildWardrobeShin(appearance, side, 14), `Hero${label}Shin`);
      const ankle = new THREE.Group();
      ankle.position.y = -lowerLegLen;
      knee.add(ankle);
      const shoeGeom = buildSculptedShoe(h, appearance.shoeColor, appearance.shoeStyle);
      shoeGeom.translate(0, -ANATOMY_CANON.ankleY * h, 0);
      attachMergedParts(ankle, { fabric: [], satin: [shoeGeom] }, `Hero${label}Shoe`);
      return { hip, knee, ankle };
    };

    const leftLeg = buildLod0Leg(1);
    const rightLeg = buildLod0Leg(-1);

    // Optional Trailing Rolling Suitcase (with independently rotating ground wheels at y = 0.000)
    let suitcaseGroup: THREE.Group | null = null;
    let suitcaseWheelL: THREE.Object3D | null = null;
    let suitcaseWheelR: THREE.Object3D | null = null;
    if (accessory.target === 'rollingSuitcase') {
      const scRig = buildRollingSuitcaseRig(
        h,
        appearance.propColor,
        this.materials,
        this.ownedGeometries
      );
      suitcaseGroup = scRig.group;
      suitcaseWheelL = scRig.wheelL;
      suitcaseWheelR = scRig.wheelR;
      // Coordinated with CharacterAnimation right palm grip (-0.150*H, 0.436*H, -0.044*H)
      suitcaseGroup.position.set(-0.150 * h, 0, -0.034 * h);
      lod0Group.add(suitcaseGroup);
    }

    // =========================================================================
    // LOD 1: COMPACT 6-BONE ARTICULATED SCULPTED RIG (SEAMLESS SILHOUETTE MATCH)
    // =========================================================================
    const lod1Pelvis = new THREE.Group();
    lod1Pelvis.name = 'LOD1_Pelvis';
    lod1Pelvis.position.set(0, hipHeight, 0);
    lod1Group.add(lod1Pelvis);

    const lod1Torso = new THREE.Group();
    lod1Torso.name = 'LOD1_Torso';
    lod1Torso.position.set(0, pelvisToHip, 0);
    lod1Pelvis.add(lod1Torso);
    const lod1TorsoParts = buildLod1WardrobeTorso(appearance);
    if (variety) lod1TorsoParts.fabric.push(...paintCommuterAccessory(variety, appearance, 'torso'));
    attachMergedParts(lod1Torso, lod1TorsoParts, 'LOD1Torso');

    const lod1Head = new THREE.Group();
    lod1Head.name = 'LOD1_Head';
    lod1Head.position.set(0, (ANATOMY_CANON.chinY - ANATOMY_CANON.pelvisY) * h, 0);
    lod1Torso.add(lod1Head);

    const lod1HeadGeom = buildSculptedHead(h, appearance.faceMorph, appearance.skinColor, {
      includeNeck: false,
      radialSegments: 10,
      hairColor: appearance.hairColor,
    });
    const lod1Hair = buildHairGeometry(
      h,
      appearance.hairStyle,
      appearance.hairColor,
      appearance.faceMorph,
      true
    );
    attachMergedParts(
      lod1Head,
      {
        fabric: [lod1HeadGeom, ...lod1Hair.fabric, ...(variety ? paintCommuterAccessory(variety, appearance, 'head') : [])],
        satin: [...lod1Hair.satin],
      },
      'LOD1Head'
    );

    // Compact merged single-piece arms (shoulder pivot -> upper arm + forearm + hand)
    const armR = ANATOMY_CANON.upperArmRadius * h * prof.limbRadiusScale * 1.05;
    const foreR = ANATOMY_CANON.forearmRadius * h * prof.limbRadiusScale * 1.05;
    const buildLod1Arm = (side: 1 | -1): THREE.Group => {
      const label = side === 1 ? 'Left' : 'Right';
      const sh = new THREE.Group();
      sh.name = `LOD1_${label}Shoulder`;
      sh.position.set(side * shoulderX, shoulderY, 0);
      lod1Torso.add(sh);

      const upper = buildSculptedUpperArm(upperArmLen, armR, appearance.outfitColors.coat, 8);
      const lower = buildSculptedForearm(
        lowerArmLen,
        foreR,
        appearance.skinColor,
        appearance.outfitColors.coat,
        0.88,
        8
      );
      lower.translate(0, -upperArmLen, 0);
      const hand = buildSculptedHand(h, appearance.skinColor, 'relaxed', side);
      hand.translate(0, -(upperArmLen + lowerArmLen), 0);

      attachMergedParts(sh, { fabric: [upper, lower, hand], satin: [] }, `LOD1${label}Arm`);
      return sh;
    };

    const lod1LeftShoulder = buildLod1Arm(1);
    const lod1RightShoulder = buildLod1Arm(-1);

    // Compact merged single-piece legs (hip pivot -> thigh + shin + shoe flat at -hipHeight -> y = 0.000!)
    const thighR = ANATOMY_CANON.thighRadius * h * prof.limbRadiusScale * 1.04;
    const shinR = ANATOMY_CANON.shinRadius * h * prof.limbRadiusScale * 1.04;
    const bareCalves = usesBareCalves(appearance);

    const buildLod1Leg = (side: 1 | -1): THREE.Group => {
      const label = side === 1 ? 'Left' : 'Right';
      const hip = new THREE.Group();
      hip.name = `LOD1_${label}Hip`;
      hip.position.set(side * hipX, 0, 0);
      lod1Pelvis.add(hip);

      const thigh = buildSculptedThigh(upperLegLen, thighR, appearance.outfitColors.trouser, 8);
      const shin = buildSculptedShin(
        lowerLegLen,
        shinR,
        appearance.outfitColors.trouser,
        appearance.outfitColors.sock,
        appearance.skinColor,
        bareCalves,
        8
      );
      shin.translate(0, -upperLegLen, 0);

      const shoe = buildSculptedShoe(h, appearance.shoeColor, appearance.shoeStyle);
      shoe.translate(0, -hipHeight, 0);

      attachMergedParts(hip, { fabric: [thigh, shin, shoe], satin: [] }, `LOD1${label}Leg`);
      return hip;
    };

    const lod1LeftHip = buildLod1Leg(1);
    const lod1RightHip = buildLod1Leg(-1);

    return {
      root,
      lod0Group,
      lod1Group,
      currentLod: 0,
      pelvis,
      torso,
      neck,
      head,
      leftShoulder: leftArm.shoulder,
      leftElbow: leftArm.elbow,
      rightShoulder: rightArm.shoulder,
      rightElbow: rightArm.elbow,
      leftHip: leftLeg.hip,
      leftKnee: leftLeg.knee,
      leftAnkle: leftLeg.ankle,
      rightHip: rightLeg.hip,
      rightKnee: rightLeg.knee,
      rightAnkle: rightLeg.ankle,
      suitcaseGroup,
      suitcaseWheelL,
      suitcaseWheelR,
      lod1Pelvis,
      lod1Torso,
      lod1Head,
      lod1LeftShoulder,
      lod1RightShoulder,
      lod1LeftHip,
      lod1RightHip,
      propHand: accessory.propHand,
      appearance,
      hipHeight,
      kneeHeight,
      upperLegLen,
      lowerLegLen,
      upperArmLen,
      lowerArmLen,
      archetype: appearance.archetype,
    };
  }

  dispose(): void {
    for (const g of this.ownedGeometries) {
      g.dispose();
    }
    this.ownedGeometries.length = 0;
    if (this.ownsMaterials) {
      this.materials.dispose();
    }
  }
}

/**
 * Single-draw-call batched contact shadow disc renderer for ALL citizens (hero + instanced).
 * Replaces expensive per-limb shadow-map rendering with crisp macro ground shadows at 0 shadow-pass cost.
 */
export class ContactShadowRenderer {
  readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly texture: THREE.Texture | null;
  private readonly capacity: number;

  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(-Math.PI / 2, 0, 0)
  );
  private readonly tmpScale = new THREE.Vector3();

  constructor(capacity: number) {
    this.capacity = capacity;
    this.geometry = new THREE.PlaneGeometry(0.24, 0.24);
    this.texture = createContactShadowTexture();
    const matParams: THREE.MeshBasicMaterialParameters = {
      color: 0x050404,
      transparent: true,
      opacity: this.texture ? 0.85 : 0.28,
      depthWrite: false,
    };
    if (this.texture) {
      matParams.map = this.texture;
    }
    this.material = new THREE.MeshBasicMaterial(matParams);

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.name = 'CitizenContactShadows';
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
  }

  setCount(count: number): void {
    this.mesh.count = Math.max(0, Math.min(this.capacity, count));
  }

  updateDisc(index: number, x: number, y: number, z: number, scale: number): void {
    if (index < 0 || index >= this.capacity) return;
    if (scale <= 0.01) {
      this.tmpMat.makeScale(0, 0, 0);
      this.mesh.setMatrixAt(index, this.tmpMat);
      return;
    }
    this.tmpPos.set(x, y + 0.004, z);
    this.tmpScale.set(scale, scale, 1);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.mesh.setMatrixAt(index, this.tmpMat);
  }

  commit(): void {
    if (this.mesh.count > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.texture?.dispose();
  }
}

/**
 * High-performance LOD 2 GPU-instanced background crowd renderer (up to 232 citizens).
 * Uses sculpted anatomical templates from `buildSculptedLod2Templates()` and `instancedMatte`
 * from `CharacterMaterials.ts` in only 7 draw calls total (0 shadow-map draws).
 */
export class InstancedCrowdRenderer {
  readonly group: THREE.Group;
  readonly capacity: number;

  private readonly headMesh: THREE.InstancedMesh;
  private readonly hairMesh: THREE.InstancedMesh;
  private readonly torsoMesh: THREE.InstancedMesh;
  private readonly leftLegMesh: THREE.InstancedMesh;
  private readonly rightLegMesh: THREE.InstancedMesh;
  private readonly leftArmMesh: THREE.InstancedMesh;
  private readonly rightArmMesh: THREE.InstancedMesh;
  private readonly allMeshes: readonly THREE.InstancedMesh[];

  private readonly ownedMaterialSet: CharacterMaterialSet | null;
  private readonly detailMaterials: readonly THREE.MeshStandardMaterial[];
  private readonly material: THREE.MeshStandardMaterial;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly visuals: InstancedCitizenVisual[] = [];

  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  private activeCount = 0;

  constructor(capacity: number, rng: SeededRandom, sharedMaterials?: CharacterMaterialSet, varietySeed?: number) {
    this.capacity = capacity;
    this.group = new THREE.Group();
    this.group.name = 'InstancedBackgroundCrowd';

    if (sharedMaterials) {
      this.ownedMaterialSet = null;
      this.material = sharedMaterials.instancedMatte;
    } else {
      this.ownedMaterialSet = createCharacterMaterialSet();
      this.material = this.ownedMaterialSet.instancedMatte;
    }

    const templates = buildSculptedLod2Templates();
    const varieties = varietySeed === undefined ? null : Array.from({ length: capacity }, (_, index) =>
      generateCommuterVariety(varietySeed, `bg_citizen_${index}`));
    const detail = varieties ? configureInstancedVariety(this.material, templates, varieties) : null;
    const torso = detail?.torso ?? templates.torso;
    this.detailMaterials = detail ? Object.values(detail.materials) : [];
    this.geometries.push(
      templates.head,
      templates.hair,
      torso,
      templates.arm,
      templates.leg
    );

    const makeInst = (geom: THREE.BufferGeometry, name: string, material = this.material): THREE.InstancedMesh => {
      const m = new THREE.InstancedMesh(geom, material, capacity);
      m.name = name;
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = true;
      this.group.add(m);
      return m;
    };

    this.headMesh = makeInst(templates.head, 'CrowdInst_Head');
    this.hairMesh = makeInst(templates.hair, 'CrowdInst_Hair', detail?.materials.hair);
    this.torsoMesh = makeInst(torso, 'CrowdInst_Torso', detail?.materials.torso);
    this.leftLegMesh = makeInst(templates.leg, 'CrowdInst_LeftLeg', detail?.materials.leg);
    this.rightLegMesh = makeInst(templates.leg, 'CrowdInst_RightLeg', detail?.materials.leg);
    this.leftArmMesh = makeInst(templates.arm, 'CrowdInst_LeftArm');
    this.rightArmMesh = makeInst(templates.arm, 'CrowdInst_RightArm');

    this.allMeshes = [
      this.headMesh,
      this.hairMesh,
      this.torsoMesh,
      this.leftLegMesh,
      this.rightLegMesh,
      this.leftArmMesh,
      this.rightArmMesh,
    ];

    for (let i = 0; i < capacity; i++) {
      const arch = ALL_CHARACTER_ARCHETYPES[i % ALL_CHARACTER_ARCHETYPES.length];
      const app = generateCharacterAppearance(rng, i < 12 ? arch : undefined);
      const variety = varieties?.[i];
      const hasHeadgear =
        app.hairStyle === 'helmet_hair' || app.hairStyle === 'supervisor_cap';
      const vis: InstancedCitizenVisual = {
        height: variety ? ANATOMY_CANON.heightAvg * variety.heightScale : app.height,
        buildScale: variety?.buildScale ?? 1,
        skinColor: commuterColor(variety?.skinColor ?? app.skinColor),
        hairColor: commuterColor(variety ? (variety.accessory === 'hat' ? variety.accessoryColor : variety.hairColor) :
          app.hairStyle === 'helmet_hair' ? '#deb327' : hasHeadgear ? SUPERVISOR_NAVY : app.hairColor),
        coatColor: commuterColor(variety?.topColor ?? app.coatColor),
        trouserColor: commuterColor(variety?.bottomColor ?? app.trouserColor),
        hasHat: variety ? variety.accessory === 'hat' : hasHeadgear,
      };
      this.visuals.push(vis);

      this.headMesh.setColorAt(i, vis.skinColor);
      this.hairMesh.setColorAt(i, vis.hairColor);
      this.torsoMesh.setColorAt(i, vis.coatColor);
      this.leftArmMesh.setColorAt(i, vis.coatColor);
      this.rightArmMesh.setColorAt(i, vis.coatColor);
      this.leftLegMesh.setColorAt(i, vis.trouserColor);
      this.rightLegMesh.setColorAt(i, vis.trouserColor);
    }

    for (const mesh of this.allMeshes) {
      if (mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  getCitizenHeight(index: number): number {
    return this.visuals[index]?.height ?? ANATOMY_CANON.heightAvg;
  }

  setActiveCount(count: number): void {
    const clamped = Math.max(0, Math.min(this.capacity, count));
    this.activeCount = clamped;
    for (const mesh of this.allMeshes) {
      mesh.count = clamped;
    }
  }

  /**
   * Alias for `updateInstance` for callers using `setPose`.
   */
  setPose(index: number, pose: InstancedPoseInput): void {
    this.updateInstance(index, pose);
  }

  updateInstance(index: number, pose: InstancedPoseInput): void {
    if (index < 0 || index >= this.capacity) return;
    const vis = this.visuals[index];
    const h = vis.height * pose.scale;

    if (pose.scale <= 0.01) {
      this.tmpMat.makeScale(0, 0, 0);
      for (const mesh of this.allMeshes) {
        mesh.setMatrixAt(index, this.tmpMat);
      }
      return;
    }

    const sinY = Math.sin(pose.yaw);
    const cosY = Math.cos(pose.yaw);
    const rightX = cosY;
    const rightZ = -sinY;

    // Grounded strictly at pose.y: sculpted leg sole sits at -ANATOMY_CANON.hipY (-0.478)
    const bob = pose.seated ? -0.18 * h : Math.abs(Math.sin(pose.walkPhase)) * 0.011 * h;
    const legLength = ANATOMY_CANON.hipY * h;
    const hipY = pose.y + legLength + (pose.stairs ? -STAIR_CROUCH : bob);

    const legSwing = pose.seated ? -1.18 : Math.sin(pose.walkPhase) * 0.44 * pose.strideAmp;
    const armSwing = pose.seated ? -0.35 : -Math.sin(pose.walkPhase) * 0.34 * pose.strideAmp;

    this.tmpScale.set(h * vis.buildScale, h, h);

    // Sculpted Torso (template centered at 0.650 * H -> offset +0.172 * H above hipY)
    this.tmpPos.set(pose.x, hipY + 0.172 * h, pose.z);
    const lean = pose.stairs ? (pose.stairs.direction === 1 ? 0.18 : 0.055) : 0.02 * pose.strideAmp;
    this.tmpEuler.set(pose.seated ? 0.06 : lean, pose.yaw, 0);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.torsoMesh.setMatrixAt(index, this.tmpMat);

    // Sculpted Head & Hair (templates centered at headCenterY = 0.935 * H -> +0.457 * H above hipY)
    this.tmpPos.set(pose.x, hipY + (ANATOMY_CANON.headCenterY - ANATOMY_CANON.hipY) * h, pose.z);
    this.tmpEuler.set(0, pose.yaw + pose.headYaw, 0);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpScale.setScalar(h);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.headMesh.setMatrixAt(index, this.tmpMat);
    this.hairMesh.setMatrixAt(index, this.tmpMat);

    // Left Leg (+X local)
    const hipOffset = ANATOMY_CANON.hipHalfWidth * h * vis.buildScale;
    this.tmpPos.set(pose.x + rightX * hipOffset, hipY, pose.z + rightZ * hipOffset);
    const leftDown = hipY - pose.y - (pose.stairs?.leftLift ?? 0);
    const rightDown = hipY - pose.y - (pose.stairs?.rightLift ?? 0);
    this.tmpEuler.set(pose.stairs ? -Math.atan2(pose.stairs.leftForward, leftDown) : legSwing, pose.yaw, 0);
    if (pose.stairs) this.tmpScale.y = h * Math.hypot(pose.stairs.leftForward, leftDown) / legLength;
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.leftLegMesh.setMatrixAt(index, this.tmpMat);

    // Right Leg (-X local)
    this.tmpPos.set(pose.x - rightX * hipOffset, hipY, pose.z - rightZ * hipOffset);
    this.tmpEuler.set(pose.stairs ? -Math.atan2(pose.stairs.rightForward, rightDown) : pose.seated ? -1.18 : -legSwing, pose.yaw, 0);
    if (pose.stairs) this.tmpScale.y = h * Math.hypot(pose.stairs.rightForward, rightDown) / legLength;
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.rightLegMesh.setMatrixAt(index, this.tmpMat);
    this.tmpScale.y = h;

    // Left Arm (+X local, shoulderY = 0.812 * H -> +0.334 * H above hipY)
    const shOffset = ANATOMY_CANON.shoulderHalfWidth * h * 1.08 * vis.buildScale;
    const shY = hipY + (ANATOMY_CANON.shoulderY - ANATOMY_CANON.hipY) * h;
    this.tmpPos.set(pose.x + rightX * shOffset, shY, pose.z + rightZ * shOffset);
    this.tmpEuler.set(armSwing, pose.yaw, 0.05);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.leftArmMesh.setMatrixAt(index, this.tmpMat);

    // Right Arm (-X local)
    this.tmpPos.set(pose.x - rightX * shOffset, shY, pose.z - rightZ * shOffset);
    this.tmpEuler.set(pose.seated ? -0.35 : -armSwing, pose.yaw, -0.05);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.rightArmMesh.setMatrixAt(index, this.tmpMat);
  }

  commitMatrices(): void {
    if (this.activeCount <= 0) return;
    for (const mesh of this.allMeshes) {
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const mesh of this.allMeshes) {
      mesh.dispose();
    }
    for (const g of this.geometries) {
      g.dispose();
    }
    this.geometries.length = 0;
    for (const material of this.detailMaterials) material.dispose();
    this.ownedMaterialSet?.dispose();
  }
}
