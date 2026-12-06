import * as THREE from 'three';
import { QUALITY_PRESETS, SCENARIO_CONFIGS } from '@/core/Config';
import { SeededRandom } from '@/core/SeededRandom';
import { LANDMARKS, SIGNATURE_OVERLOOK, WORLD_SCALE } from '@/core/WorldLayout';
import { buildOverlookCurve, sampleOverlookPoint } from '@/railway/TrackGeometry';
import type {
  ICrowdSystem,
  ISimulationEngine,
  QualitySettings,
  ScenarioConfig,
  SimulationSnapshot,
  SwitchBranch,
} from '@/types/contracts';
import {
  applyHeroAnimation,
  buildInstancedPose,
  computeWalkPhaseDelta,
  type CharacterActivity,
} from './CharacterAnimation';
import {
  CharacterFactory,
  ContactShadowRenderer,
  InstancedCrowdRenderer,
  generateCharacterAppearance,
  generateCommuterVariety,
} from './CharacterFactory';
import type {
  CharacterAppearance,
  CharacterArchetype,
  CharacterLodStats,
  HeroCharacterRig,
  PropType,
} from './CharacterTypes';
import { BoardingSystem, type DoorAnchor } from './BoardingSystem';
import { CrossingController, type QueueSlotAssignment } from './CrossingController';
import { hasWalkwayLaneOffset, PedestrianGraph, type PedestrianZone } from './PedestrianGraph';
import { sampleStairTravel, stairSurfaceY, STAIR_BOTTOM_LANDING_Z, STAIR_TOP_LANDING_Z, type StairPose } from './StairMotion';

export type CitizenMode =
  | 'vignette'
  | 'walking'
  | 'idle_at_node'
  | 'waiting_crossing'
  | 'crossing_track'
  | 'gathering_door'
  | 'boarding_door'
  | 'onboard'
  | 'alighting_door';

export interface CitizenAgent {
  readonly id: string;
  readonly isHero: boolean;
  readonly instancedIndex: number; // -1 for hero rigs
  readonly rig: HeroCharacterRig | null;
  readonly isStoryVignette: boolean;
  readonly isImpatientHero: boolean;
  readonly hasLuggage: boolean;
  readonly homeZones: readonly PedestrianZone[];
  readonly preferCrossingId: string | null;
  readonly phaseOffset: number;
  readonly walkSpeed: number;
  readonly laneOffset: number;
  readonly seedHash: number;

  active: boolean;
  mode: CitizenMode;
  activity: CharacterActivity;
  position: THREE.Vector3;
  yaw: number;
  walkPhase: number;
  distanceTraveled: number;
  actualSpeedRatio: number;
  lookTargetYaw: number;
  visualScale: number;
  hasAnimatedOnce: boolean;
  stairs?: StairPose;

  // Graph path state
  currentNodeId: string;
  path: string[];
  pathIndex: number;
  edgeProgress: number;
  idleTimer: number;

  // Crossing queue state
  crossingId: string | null;
  crossingSide: 1 | -1;
  queueSlot: QueueSlotAssignment | null;
  crossingStartPos: THREE.Vector3;
  releaseDelayTimer: number;
  waitingActivityTimer: number;

  // Station boarding / alighting state
  stationId: string | null;
  doorId: string | null;
  doorTargetPos: THREE.Vector3;
  doorStartPos: THREE.Vector3;
  doorCrossingPos: THREE.Vector3;
  doorProgress: number;
  ride: { trainId: string; startDistance: number } | null;
}

const HERO_POOL_CAPACITY = 33;
const INSTANCED_POOL_CAPACITY = 230;
const TOTAL_POOL_CAPACITY = HERO_POOL_CAPACITY + INSTANCED_POOL_CAPACITY;
const STORYTELLING_HERO_COUNT = 13;
const MAX_RIDERS_PER_TRAIN = 6;
const BOARDING_THRESHOLD_PROGRESS = 0.56;
const ALIGHTING_THRESHOLD_PROGRESS = 0.38;
const STAIR_FOLLOW_GAP = 0.21 / (STAIR_BOTTOM_LANDING_Z - STAIR_TOP_LANDING_Z);

/** Camera-distance hysteresis thresholds for Hero LOD 0 (10-bone) <-> LOD 1 (6-bone) */
export const HERO_LOD0_ENTER_DIST = 7.2;
export const HERO_LOD1_ENTER_DIST = 8.6;

function wrapAngle(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  const diff = wrapAngle(target - current);
  return current + diff * (1 - Math.exp(-lambda * dt));
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Transforms a local offset in a Y-rotated landmark group (e.g. CityBuilder's controlDesk)
 * into canonical world coordinates.
 */
function localToWorldXZ(
  origin: readonly [number, number, number],
  rotY: number,
  lx: number,
  ly: number,
  lz: number
): THREE.Vector3 {
  const cos = Math.cos(rotY);
  const sin = Math.sin(rotY);
  return new THREE.Vector3(
    origin[0] + lx * cos + lz * sin,
    origin[1] + ly,
    origin[2] - lx * sin + lz * cos
  );
}

function countGeometryTriangles(geom: THREE.BufferGeometry): number {
  if (geom.index) {
    return Math.floor(geom.index.count / 3);
  }
  const pos = geom.getAttribute('position');
  return pos ? Math.floor(pos.count / 3) : 0;
}

/**
 * Tri-LOD living miniature civilization system for PROJECT: SILICON EXPRESS.
 * Combines 33 articulated hero figurines (camera-distance switched with hysteresis between
 * 10-bone Preiser-grade LOD 0 and 6-bone lightweight LOD 1) across all 12 character archetypes
 * with up to 230 GPU-instanced sculpted LOD 2 background citizens + a single-draw contact-shadow renderer.
 */
export class CrowdSystem implements ICrowdSystem {
  readonly group: THREE.Group;

  private readonly rng: SeededRandom;
  private readonly factory: CharacterFactory;
  private readonly instancedRenderer: InstancedCrowdRenderer;
  private readonly contactShadows: ContactShadowRenderer;
  private readonly graph: PedestrianGraph;
  private readonly crossingController: CrossingController;
  private readonly boardingSystem: BoardingSystem;

  private readonly citizens: CitizenAgent[] = [];

  private simulation: ISimulationEngine | undefined;
  private initialized = false;
  private disposed = false;

  private currentQuality: QualitySettings = QUALITY_PRESETS.high;
  private currentDensity: number = SCENARIO_CONFIGS.normal.crowdDensity;
  private activeHeroCount = 0;
  private activeInstancedCount = 0;

  private readonly lastSwitchBranches = new Map<string, SwitchBranch>();
  private switchReactionTimer = 0;
  private alightDoorCursor = 0;
  private lastSimTime = 0;

  // Live camera tracking for seamless LOD 0 <-> LOD 1 hysteresis
  private readonly lastCameraPos = new THREE.Vector3();
  private hasCameraPos = false;
  private readonly cameraFrustum = new THREE.Frustum();
  private readonly viewProjection = new THREE.Matrix4();
  private readonly heroBounds = new THREE.Sphere(new THREE.Vector3(), 0.45);

  // Scratch vectors to avoid per-frame allocations
  private readonly tmpDir = new THREE.Vector3();

  constructor(private readonly seed = 20261129) {
    this.group = new THREE.Group();
    this.group.name = 'SiliconExpressCrowdSystem';

    this.rng = new SeededRandom(seed);
    this.factory = new CharacterFactory();
    this.instancedRenderer = new InstancedCrowdRenderer(
      INSTANCED_POOL_CAPACITY,
      this.rng.fork('instanced'),
      this.factory.getMaterialSet(),
      seed
    );
    this.contactShadows = new ContactShadowRenderer(TOTAL_POOL_CAPACITY);
    this.graph = new PedestrianGraph();
    this.crossingController = new CrossingController();
    this.boardingSystem = new BoardingSystem();

    // Auto-capture active camera world position on every rendered frame without coupling to Experience.ts
    this.contactShadows.mesh.onBeforeRender = (_renderer, _scene, camera) => {
      camera.getWorldPosition(this.lastCameraPos);
      this.hasCameraPos = true;
    };

    this.group.add(this.instancedRenderer.group);
    this.group.add(this.contactShadows.mesh);
  }

  init(scene: THREE.Scene, simulation?: ISimulationEngine): void {
    if (this.initialized) return;
    this.initialized = true;
    this.simulation = simulation;

    this.spawnAllCitizens();
    this.recomputeActiveBudget();

    scene.add(this.group);
  }

  private spawnAllCitizens(): void {
    const heroRng = this.rng.fork('heroes');
    const bgRng = this.rng.fork('background');

    // -----------------------------------------------------------------------
    // 1. Landmark Storytelling Heroes (13 prioritized vignettes & hero figures)
    // -----------------------------------------------------------------------

    // 0: Maintenance Console Operator seated on CityBuilder's engineer stool at LANDMARKS.controlDesk
    const deskPos = LANDMARKS.controlDesk.position;
    const deskRotY = 0.18;
    const operatorPos = localToWorldXZ(deskPos, deskRotY, -0.02, 0.04, 0.26);
    this.spawnVignetteHero(
      'hero_maint_operator',
      heroRng,
      'console_technician',
      'wrench',
      operatorPos,
      Math.PI + deskRotY,
      'work_console'
    );

    // 1: Maintenance Supervisor / Engineer with Clipboard standing cleanly beside the console & toolboxes
    const supervisorPos = localToWorldXZ(deskPos, deskRotY, -0.34, 0.04, 0.34);
    this.spawnVignetteHero(
      'hero_maint_supervisor',
      heroRng,
      'maintenance_engineer',
      'clipboard',
      supervisorPos,
      Math.PI + deskRotY - 0.52,
      'work_clipboard'
    );

    // 2: Impatient Commuter at Hero Crossing CR-1 South Side with rolling wheeled suitcase!
    this.spawnRoamingCitizen({
      id: 'hero_impatient_cr1',
      isHero: true,
      instancedIndex: -1,
      rng: heroRng,
      forcedArchetype: 'rolling_luggage_traveler',
      forcedProp: 'rolling_suitcase',
      startNodeId: 'CR1_SOUTH',
      initialTargetNodeId: 'CR1_NORTH',
      homeZones: ['foreground_south', 'crossing_hero', 'copper_junction', 'central_plaza'],
      preferCrossingId: 'CR-1',
      isImpatientHero: true,
    });

    // 3..7: Signature Macro Shot Overlook (5 richly distinct, naturally spaced miniature figures!)
    const overlookRng = this.rng.fork('capacitor_overlook');
    const overlook = SIGNATURE_OVERLOOK;
    const curve = buildOverlookCurve();
    const overlookPoint = (progress: number, radialOffset: number): THREE.Vector3 => {
      const fraction = THREE.MathUtils.lerp(overlook.startFraction, overlook.endFraction, progress);
      return sampleOverlookPoint(curve, fraction, radialOffset, overlook.height);
    };
    const overlookTrackYaw = (progress: number, yawBias = 0): number => {
      const fraction = THREE.MathUtils.lerp(overlook.startFraction, overlook.endFraction, progress);
      const tangent = curve.getTangentAt(fraction);
      // sampleOverlookPoint uses outward = tangent x WORLD_UP = (-tangent.z, 0, tangent.x)
      // so facing toward the curved rail track is -outward = (tangent.z, 0, -tangent.x)
      return Math.atan2(tangent.z, -tangent.x) + yawBias;
    };

    // 3: Station Supervisor in formal uniform & peaked cap with clipboard at west approach
    this.spawnVignetteHero(
      'hero_overlook_supervisor',
      overlookRng,
      'station_supervisor',
      'clipboard',
      overlookPoint(0.08, overlook.innerOffset + 0.155),
      overlookTrackYaw(0.08, -0.22),
      'observe_platform',
      { standingPose: 'observational' }
    );

    // 4: Business Commuter with leather briefcase in dark navy/slate suit watching approaching train
    this.spawnVignetteHero(
      'hero_overlook_briefcase',
      overlookRng,
      'business_commuter',
      'briefcase',
      overlookPoint(0.34, overlook.innerOffset + 0.142),
      overlookTrackYaw(0.34, 0.10),
      'look_at_train',
      { coatColor: '#243547', hairColor: '#352b27', standingPose: 'watching_train' }
    );

    // 5: Woman in camel/taupe belted long overcoat with handbag in relaxed contrapposto waiting pose
    this.spawnVignetteHero(
      'hero_overlook_coat',
      overlookRng,
      'woman_long_coat',
      'handbag',
      overlookPoint(0.61, overlook.innerOffset + 0.145),
      overlookTrackYaw(0.61, -0.14),
      'look_at_train',
      { coatColor: '#b59164', hairColor: '#4e3828', standingPose: 'contrapposto_left' }
    );

    // 6: Phone Commuter checking smartphone near east end of overlook with clean natural spacing
    this.spawnVignetteHero(
      'hero_overlook_phone',
      overlookRng,
      'phone_commuter',
      'phone',
      overlookPoint(0.87, overlook.innerOffset + 0.158),
      overlookTrackYaw(0.87, 0.24),
      'check_phone',
      { standingPose: 'checking_phone' }
    );

    // 7: Casual Commuter walking cleanly along the outer overlook lane (~0.22u behind standing viewers)
    this.spawnRoamingCitizen({
      id: 'hero_overlook_passerby',
      isHero: true,
      instancedIndex: -1,
      rng: overlookRng,
      forcedArchetype: 'casual_commuter',
      forcedProp: 'backpack',
      startNodeId: 'OVERLOOK_EAST',
      initialTargetNodeId: 'OVERLOOK_WEST',
      homeZones: ['capacitor_overlook'],
      preferCrossingId: null,
      isImpatientHero: false,
      forcedLaneOffset: 0,
    });

    // 8..11: Four seated café patrons on the outdoor bistro chairs (West Plaza Café patio)
    const cafeSeats: readonly { pos: [number, number, number]; yaw: number }[] = [
      { pos: [-4.13, 0.05, -0.87], yaw: Math.PI * 0.5 },
      { pos: [-3.81, 0.05, -0.87], yaw: -Math.PI * 0.5 },
      { pos: [-3.29, 0.05, -0.87], yaw: Math.PI * 0.5 },
      { pos: [-2.97, 0.05, -0.87], yaw: -Math.PI * 0.5 },
    ];
    for (let i = 0; i < cafeSeats.length; i++) {
      const seat = cafeSeats[i];
      this.spawnVignetteHero(
        `hero_cafe_patron_${i}`,
        heroRng,
        'seated_passenger',
        i % 2 === 0 ? 'coffee_cup' : 'none',
        new THREE.Vector3(...seat.pos),
        seat.yaw,
        'seated_cafe'
      );
    }

    // 12: Seated commuter on the south bench at Hero Crossing CR-1
    this.spawnVignetteHero(
      'hero_bench_cr1_south',
      heroRng,
      'seated_passenger',
      'handbag',
      new THREE.Vector3(1.62, 0.06, 3.9),
      Math.PI, // facing -Z toward Hero Crossing CR-1
      'seated_bench'
    );

    // -----------------------------------------------------------------------
    // 2. Diverse Roaming Hero Commuters (20 figures covering all archetypes)
    // -----------------------------------------------------------------------

    // 12 dedicated CR-1 crossing commuters spanning all active commuter archetypes
    const cr1SouthStarts = ['CR1_SOUTH', 'FG_S_SW', 'FG_S_MID', 'FG_S_EAST'];
    const cr1NorthStarts = ['CR1_NORTH', 'PLAZA_SE', 'COPPER_PLAT_E', 'CAFE_WEST'];
    const cr1Archetypes: readonly { arch: CharacterArchetype; prop?: PropType }[] = [
      { arch: 'business_commuter', prop: 'briefcase' },
      { arch: 'woman_long_coat', prop: 'handbag' },
      { arch: 'casual_commuter', prop: 'backpack' },
      { arch: 'phone_commuter', prop: 'phone' },
      { arch: 'rolling_luggage_traveler', prop: 'rolling_suitcase' },
      { arch: 'shoulder_bag_commuter', prop: 'shoulder_bag' },
      { arch: 'elderly_commuter', prop: 'umbrella' },
      { arch: 'maintenance_engineer', prop: 'toolbox' },
      { arch: 'business_commuter', prop: 'briefcase' },
      { arch: 'woman_long_coat', prop: 'umbrella' },
      { arch: 'casual_commuter', prop: 'coffee_cup' },
      { arch: 'train_watcher', prop: 'none' },
    ];

    for (let i = 0; i < cr1Archetypes.length; i++) {
      const fromSouth = i % 2 === 0;
      const startNodeId = fromSouth
        ? cr1SouthStarts[i % cr1SouthStarts.length]
        : cr1NorthStarts[i % cr1NorthStarts.length];
      const initialTargetNodeId = fromSouth ? 'CR1_NORTH' : 'CR1_SOUTH';
      const spec = cr1Archetypes[i];
      this.spawnRoamingCitizen({
        id: `hero_cr1_commuter_${i}`,
        isHero: true,
        instancedIndex: -1,
        rng: heroRng,
        forcedArchetype: spec.arch,
        forcedProp: spec.prop,
        startNodeId,
        initialTargetNodeId,
        homeZones: [
          'foreground_south',
          'crossing_hero',
          'copper_junction',
          'central_plaza',
          'cafe_plaza',
        ],
        preferCrossingId: 'CR-1',
        isImpatientHero: false,
      });
    }

    // 5 Copper Junction canopy & Silicon Central front stairs heroes
    const centralHeroSpecs: readonly {
      node: string;
      arch: CharacterArchetype;
      prop?: PropType;
      target?: string;
    }[] = [
      { node: 'COPPER_PLAT_C', arch: 'station_supervisor', prop: 'clipboard' },
      { node: 'COPPER_PLAT_W', arch: 'train_watcher', prop: 'none' },
      { node: 'PLAZA_CENTER', arch: 'woman_long_coat', prop: 'handbag' },
      { node: 'CENTRAL_STAIRS_W', target: 'CENTRAL_S_W', arch: 'shoulder_bag_commuter', prop: 'shoulder_bag' },
      { node: 'CENTRAL_STAIRS_TOP_E', target: 'PLAZA_SE', arch: 'elderly_commuter', prop: 'umbrella' },
    ];
    for (let i = 0; i < centralHeroSpecs.length; i++) {
      const spec = centralHeroSpecs[i];
      this.spawnRoamingCitizen({
        id: `hero_central_${i}`,
        isHero: true,
        instancedIndex: -1,
        rng: heroRng,
        forcedArchetype: spec.arch,
        forcedProp: spec.prop,
        startNodeId: spec.node,
        initialTargetNodeId: spec.target,
        homeZones: ['copper_junction', 'central_plaza', 'central_south_platform'],
        preferCrossingId: null,
        isImpatientHero: false,
      });
    }

    // 3 CR-2 Plaza Crossing heroes (fills up to HERO_POOL_CAPACITY = 33)
    const cr2Starts = ['CR2_EAST', 'CR2_WEST', 'PLAZA_SW'];
    const cr2Archetypes: readonly { arch: CharacterArchetype; prop?: PropType }[] = [
      { arch: 'business_commuter', prop: 'briefcase' },
      { arch: 'casual_commuter', prop: 'backpack' },
      { arch: 'phone_commuter', prop: 'phone' },
    ];
    for (let i = 0; this.citizens.length < HERO_POOL_CAPACITY; i++) {
      const fromEast = i % 2 === 0;
      const spec = cr2Archetypes[i % cr2Archetypes.length];
      this.spawnRoamingCitizen({
        id: `hero_cr2_${i}`,
        isHero: true,
        instancedIndex: -1,
        rng: heroRng,
        forcedArchetype: spec.arch,
        forcedProp: spec.prop,
        startNodeId: cr2Starts[i % cr2Starts.length],
        initialTargetNodeId: fromEast ? 'CR2_WEST' : 'CR2_EAST',
        homeZones: ['central_plaza', 'crossing_plaza', 'west_promenade'],
        preferCrossingId: 'CR-2',
        isImpatientHero: false,
      });
    }

    // -----------------------------------------------------------------------
    // 3. Instanced Background Citizens (230 sculpted LOD 2 figures across decks)
    // -----------------------------------------------------------------------
    const bgBands: readonly {
      count: number;
      zones: readonly PedestrianZone[];
      preferCrossing: string | null;
    }[] = [
      {
        count: 50,
        zones: ['central_south_platform', 'central_plaza', 'cafe_plaza'],
        preferCrossing: null,
      },
      {
        count: 42,
        zones: ['central_north_platform', 'west_promenade'],
        preferCrossing: null,
      },
      {
        count: 40,
        zones: ['memory_gardens'],
        preferCrossing: null,
      },
      {
        count: 26,
        zones: ['memory_gardens_upper'],
        preferCrossing: null,
      },
      {
        count: 20,
        zones: ['upper_gallery'],
        preferCrossing: null,
      },
      {
        count: 26,
        zones: ['processor_square', 'crossing_west', 'west_promenade'],
        preferCrossing: 'CR-3',
      },
      {
        count: 26,
        zones: ['foreground_south', 'crossing_hero', 'copper_junction', 'central_plaza'],
        preferCrossing: 'CR-1',
      },
    ];

    let instIdx = 0;
    for (const band of bgBands) {
      const bandNodes = band.zones.flatMap((z) => this.graph.getNodesByZone(z));
      for (let i = 0; i < band.count && instIdx < INSTANCED_POOL_CAPACITY; i++) {
        const startNode = bandNodes[i % bandNodes.length];
        this.spawnRoamingCitizen({
          id: `bg_citizen_${instIdx}`,
          isHero: false,
          instancedIndex: instIdx,
          rng: bgRng,
          startNodeId: startNode.id,
          homeZones: band.zones,
          preferCrossingId: band.preferCrossing,
          isImpatientHero: false,
        });
        instIdx++;
      }
    }
  }

  private spawnVignetteHero(
    id: string,
    rng: SeededRandom,
    archetype: CharacterArchetype,
    prop: PropType,
    pos: THREE.Vector3,
    yaw: number,
    activity: CharacterActivity,
    overrides?: Partial<CharacterAppearance>
  ): void {
    const appearance = generateCharacterAppearance(rng, archetype, prop, overrides);
    const rig = this.factory.createHeroCharacter(appearance, generateCommuterVariety(this.seed, id));
    rig.root.position.copy(pos);
    rig.root.rotation.y = yaw;
    this.group.add(rig.root);

    this.citizens.push({
      id,
      isHero: true,
      instancedIndex: -1,
      rig,
      isStoryVignette: true,
      isImpatientHero: false,
      hasLuggage:
        prop === 'rolling_suitcase' ||
        prop === 'briefcase' ||
        prop === 'handbag' ||
        prop === 'toolbox' ||
        prop === 'shoulder_bag',
      homeZones: [],
      preferCrossingId: null,
      phaseOffset: rng.range(0, Math.PI * 2),
      walkSpeed: 0,
      laneOffset: 0,
      seedHash: SeededRandom.hashString(id),
      active: true,
      mode: 'vignette',
      activity,
      position: pos.clone(),
      yaw,
      walkPhase: 0,
      distanceTraveled: 0,
      actualSpeedRatio: 0,
      lookTargetYaw: 0,
      visualScale: 1,
      hasAnimatedOnce: false,
      currentNodeId: '',
      path: [],
      pathIndex: 0,
      edgeProgress: 0,
      idleTimer: 0,
      crossingId: null,
      crossingSide: 1,
      queueSlot: null,
      crossingStartPos: new THREE.Vector3(),
      releaseDelayTimer: 0,
      waitingActivityTimer: 0,
      stationId: null,
      doorId: null,
      doorTargetPos: new THREE.Vector3(),
      doorStartPos: new THREE.Vector3(),
      doorProgress: 0,
      doorCrossingPos: new THREE.Vector3(),
      ride: null,
    });
  }

  private spawnRoamingCitizen(opts: {
    id: string;
    isHero: boolean;
    instancedIndex: number;
    rng: SeededRandom;
    forcedArchetype?: CharacterArchetype;
    forcedProp?: PropType;
    startNodeId: string;
    initialTargetNodeId?: string;
    homeZones: readonly PedestrianZone[];
    preferCrossingId: string | null;
    isImpatientHero: boolean;
    forcedLaneOffset?: number;
  }): void {
    const startNode = this.graph.getNode(opts.startNodeId);
    if (!startNode) return;

    let rig: HeroCharacterRig | null = null;
    let hasLuggage = false;
    let walkSpeedScale = 1.0;

    if (opts.isHero) {
      const appearance = generateCharacterAppearance(
        opts.rng,
        opts.forcedArchetype,
        opts.forcedProp
      );
      rig = this.factory.createHeroCharacter(appearance, generateCommuterVariety(this.seed, opts.id));
      hasLuggage =
        appearance.prop === 'rolling_suitcase' ||
        appearance.prop === 'briefcase' ||
        appearance.prop === 'handbag' ||
        appearance.prop === 'toolbox' ||
        appearance.prop === 'shoulder_bag';
      walkSpeedScale = appearance.walkSpeedScale;
      this.group.add(rig.root);
    }

    const pos = startNode.position.clone();
    if (
      !startNode.crossingId &&
      !startNode.isPlatform &&
      !startNode.narrow &&
      startNode.zone !== 'foreground_south' &&
      startNode.zone !== 'capacitor_overlook'
    ) {
      pos.x += opts.rng.range(-0.1, 0.1);
      pos.z += opts.rng.range(-0.1, 0.1);
    }

    const initialPath = opts.initialTargetNodeId
      ? this.graph.findPath(startNode.id, opts.initialTargetNodeId)
      : this.pickDestinationPath(startNode.id, opts.homeZones, opts.preferCrossingId, opts.rng);

    const baseWalkSpeed = opts.rng.range(0.42, 0.60) * clamp(walkSpeedScale, 0.72, 1.2);
    const laneOffset =
      opts.forcedLaneOffset !== undefined
        ? opts.forcedLaneOffset
        : startNode.zone === 'capacitor_overlook'
          ? 0
          : opts.rng.range(-0.09, 0.09);

    const citizen: CitizenAgent = {
      id: opts.id,
      isHero: opts.isHero,
      instancedIndex: opts.instancedIndex,
      rig,
      isStoryVignette: false,
      isImpatientHero: opts.isImpatientHero,
      hasLuggage,
      homeZones: opts.homeZones,
      preferCrossingId: opts.preferCrossingId,
      phaseOffset: opts.rng.range(0, Math.PI * 2),
      walkSpeed: baseWalkSpeed,
      laneOffset,
      seedHash: SeededRandom.hashString(opts.id),
      active: true,
      mode: initialPath.length > 1 ? 'walking' : 'idle_at_node',
      activity: 'walk',
      position: pos,
      yaw: opts.rng.range(-Math.PI, Math.PI),
      walkPhase: opts.rng.range(0, Math.PI * 2),
      distanceTraveled: 0,
      actualSpeedRatio: baseWalkSpeed / 0.52,
      lookTargetYaw: 0,
      visualScale: 1,
      hasAnimatedOnce: false,
      currentNodeId: startNode.id,
      path: initialPath,
      pathIndex: 0,
      edgeProgress: opts.initialTargetNodeId || startNode.narrow ? 0 : opts.rng.range(0, 0.65),
      idleTimer: opts.rng.range(0.8, 3.0),
      crossingId: null,
      crossingSide: 1,
      queueSlot: null,
      crossingStartPos: new THREE.Vector3(),
      releaseDelayTimer: 0,
      waitingActivityTimer: opts.rng.range(2.0, 5.0),
      stationId: startNode.stationId ?? null,
      doorId: null,
      doorTargetPos: new THREE.Vector3(),
      doorStartPos: new THREE.Vector3(),
      doorProgress: 0,
      doorCrossingPos: new THREE.Vector3(),
      ride: null,
    };

    if (rig) {
      rig.root.position.copy(citizen.position);
      rig.root.rotation.y = citizen.yaw;
    }

    this.citizens.push(citizen);
  }

  private pickDestinationPath(
    fromNodeId: string,
    homeZones: readonly PedestrianZone[],
    preferCrossingId: string | null,
    rng: SeededRandom
  ): string[] {
    if (preferCrossingId && rng.chance(0.55)) {
      const pair = this.graph.getCrossingApproachNodeIds(preferCrossingId);
      if (pair) {
        const fromNode = this.graph.getNode(fromNodeId);
        if (fromNode) {
          const targetId =
            fromNode.id === pair.plus
              ? pair.minus
              : fromNode.id === pair.minus
                ? pair.plus
                : rng.chance(0.5)
                  ? pair.plus
                  : pair.minus;
          const p = this.graph.findPath(fromNodeId, targetId);
          if (p.length > 1) return p;
        }
      }
    }

    const candidates = homeZones.flatMap((z) => this.graph.getNodesByZone(z));
    if (candidates.length === 0) return [fromNodeId];

    for (let attempt = 0; attempt < 6; attempt++) {
      const target = rng.pick(candidates);
      if (target.id === fromNodeId) continue;
      const p = this.graph.findPath(fromNodeId, target.id);
      if (p.length > 1) return p;
    }
    return [fromNodeId];
  }

  setQuality(quality: QualitySettings): void {
    const enteringCinema = quality.preset === 'cinematic' && this.currentQuality.preset !== 'cinematic';
    this.currentQuality = quality;
    this.recomputeActiveBudget();
    if (enteringCinema && this.hasCameraPos) {
      const detailedRangeSq = HERO_LOD1_ENTER_DIST * HERO_LOD1_ENTER_DIST;
      for (const c of this.citizens) {
        if (!c.active || !c.rig) continue;
        this.factory.setHeroLod(c.rig, c.position.distanceToSquared(this.lastCameraPos) < detailedRangeSq ? 0 : 1);
      }
    }
  }

  private recomputeActiveBudget(): void {
    if (this.citizens.length === 0) {
      this.activeHeroCount = 0;
      this.activeInstancedCount = 0;
      return;
    }

    const targetTotal = clamp(
      Math.round(this.currentQuality.maxPedestrians * Math.max(0, this.currentDensity)),
      0,
      Math.min(TOTAL_POOL_CAPACITY, this.citizens.length)
    );

    const desiredHeroes = Math.min(
      HERO_POOL_CAPACITY,
      targetTotal <= STORYTELLING_HERO_COUNT
        ? targetTotal
        : Math.max(Math.min(targetTotal, STORYTELLING_HERO_COUNT), Math.round(targetTotal * 0.24))
    );
    const desiredInstanced = Math.min(
      INSTANCED_POOL_CAPACITY,
      Math.max(0, targetTotal - desiredHeroes)
    );

    this.activeHeroCount = desiredHeroes;
    this.activeInstancedCount = desiredInstanced;

    let heroIdx = 0;
    for (const c of this.citizens) {
      let shouldBeActive: boolean;
      if (c.isHero) {
        shouldBeActive = heroIdx < desiredHeroes;
        heroIdx++;
      } else {
        shouldBeActive = c.instancedIndex < desiredInstanced;
      }

      if (c.active && !shouldBeActive) {
        this.deactivateCitizen(c);
      } else if (!c.active && shouldBeActive) {
        c.active = true;
        if (c.rig) c.rig.root.visible = c.mode !== 'onboard';
      }
    }

    this.instancedRenderer.setActiveCount(this.activeInstancedCount);
    this.contactShadows.setCount(this.activeHeroCount + this.activeInstancedCount);
  }

  private deactivateCitizen(c: CitizenAgent): void {
    c.active = false;
    this.crossingController.releaseCitizenFromAll(c.id);
    this.boardingSystem.releaseReservation(c.id);
    if (c.mode === 'gathering_door' || c.mode === 'boarding_door') {
      this.returnToPlatform(c);
    } else if (c.mode === 'alighting_door') {
      this.finishBoarding(c);
    }
    if (c.mode === 'waiting_crossing' || c.mode === 'crossing_track') {
      const safeNode = this.graph.getNode(c.currentNodeId);
      if (safeNode) {
        c.position.copy(safeNode.position);
      }
      c.mode = 'idle_at_node';
      c.crossingId = null;
      c.queueSlot = null;
    }
    if (c.rig) {
      c.rig.root.visible = false;
    }
  }

  getActiveCount(): number {
    return this.activeHeroCount + this.activeInstancedCount;
  }

  /**
   * Switches active Hero rigs between detailed 10-bone LOD 0 (<= 7.2u) and
   * lightweight 6-bone LOD 1 (>= 8.6u) with clean distance hysteresis to prevent popping.
   */
  updateLodForCamera(cameraPos: THREE.Vector3, camera?: THREE.PerspectiveCamera): void {
    this.lastCameraPos.copy(cameraPos);
    this.hasCameraPos = true;

    const lod0Sq = HERO_LOD0_ENTER_DIST * HERO_LOD0_ENTER_DIST;
    const lod1Sq = HERO_LOD1_ENTER_DIST * HERO_LOD1_ENTER_DIST;
    if (camera && this.currentQuality.preset !== 'cinematic') {
      camera.updateMatrixWorld();
      this.cameraFrustum.setFromProjectionMatrix(
        this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      );

      const ranked: Array<{ rig: HeroCharacterRig; score: number }> = [];
      for (const c of this.citizens) {
        if (!c.active || !c.rig || c.mode === 'onboard' || c.visualScale <= 0.01) continue;
        const distSq = c.position.distanceToSquared(cameraPos);
        const detailed = c.rig.currentLod === 0;
        this.heroBounds.center.copy(c.position);
        this.heroBounds.center.y += 0.18;
        if (distSq <= (detailed ? lod1Sq : lod0Sq) && this.cameraFrustum.intersectsSphere(this.heroBounds)) {
          // Keep existing LOD 0 rigs through small camera or crowd movements.
          ranked.push({ rig: c.rig, score: distSq * (detailed ? 0.86 : 1) });
        } else if (detailed) {
          this.factory.setHeroLod(c.rig, 1);
        }
      }
      ranked.sort((a, b) => a.score - b.score);
      const budget = this.currentQuality.preset === 'high' ? 10 : this.currentQuality.preset === 'medium' ? 7 : 5;
      ranked.forEach(({ rig }, index) => {
        const lod = index < budget ? 0 : 1;
        if (rig.currentLod !== lod) this.factory.setHeroLod(rig, lod);
      });
      return;
    }

    for (const c of this.citizens) {
      if (!c.active || !c.isHero || !c.rig) continue;
      const distSq = c.position.distanceToSquared(cameraPos);
      if (c.rig.currentLod === 1 && distSq <= lod0Sq) {
        this.factory.setHeroLod(c.rig, 0);
      } else if (c.rig.currentLod === 0 && distSq >= lod1Sq) {
        this.factory.setHeroLod(c.rig, 1);
      }
    }
  }

  /**
   * Returns live LOD & geometry telemetry for active pedestrians (used by benchmarks & tests).
   */
  getCharacterStats(): CharacterLodStats {
    let lod0Count = 0;
    let lod1Count = 0;
    let characterMeshes = 0;
    let characterTriangles = 0;

    for (const c of this.citizens) {
      if (!c.active || !c.isHero || !c.rig) continue;
      if (c.rig.currentLod === 0) {
        lod0Count++;
      } else {
        lod1Count++;
      }

      if (!c.rig.root.visible) continue;
      const activeGroup = c.rig.currentLod === 0 ? c.rig.lod0Group : c.rig.lod1Group;
      activeGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.visible) {
          characterMeshes++;
          characterTriangles += countGeometryTriangles(obj.geometry);
        }
      });
    }

    if (this.activeInstancedCount > 0) {
      this.instancedRenderer.group.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh && obj.visible && obj.count > 0) {
          characterMeshes++;
          characterTriangles += countGeometryTriangles(obj.geometry) * obj.count;
        }
      });
    }

    return {
      activeTotal: this.activeHeroCount + this.activeInstancedCount,
      lod0Count,
      lod1Count,
      lod2InstancedCount: this.activeInstancedCount,
      characterMeshes,
      characterTriangles,
    };
  }

  update(
    dt: number,
    elapsedTime: number,
    snapshot: SimulationSnapshot,
    scenario: ScenarioConfig,
    camera?: THREE.Vector3 | THREE.PerspectiveCamera
  ): void {
    if (this.disposed || !this.initialized) return;

    if (Math.abs(scenario.crowdDensity - this.currentDensity) > 1e-4) {
      this.currentDensity = scenario.crowdDensity;
      this.recomputeActiveBudget();
    }

    const stepDt = clamp(dt, 0, 0.1);

    if (snapshot.simTime < this.lastSimTime) {
      this.boardingSystem.reset();
      for (const c of this.citizens) {
        if (c.ride || c.mode === 'gathering_door') this.returnToPlatform(c);
      }
    }
    this.lastSimTime = snapshot.simTime;
    this.updateSwitchReaction(stepDt, snapshot);
    this.boardingSystem.update(stepDt, snapshot);
    if (stepDt > 0) this.processAlightingSpawns(snapshot);

    if (camera instanceof THREE.PerspectiveCamera) {
      if (this.currentQuality.preset !== 'cinematic') this.updateLodForCamera(camera.position, camera);
      else if (this.hasCameraPos) this.updateLodForCamera(this.lastCameraPos);
    } else if (camera) {
      this.updateLodForCamera(camera);
    } else if (this.hasCameraPos) {
      this.updateLodForCamera(this.lastCameraPos);
    }

    const smoothBlend = stepDt > 0 ? clamp(1 - Math.exp(-11 * stepDt), 0.08, 1.0) : 1.0;
    let shadowIdx = 0;

    for (const c of this.citizens) {
      if (!c.active) continue;

      if (stepDt > 0) {
        this.updateCitizen(c, stepDt, elapsedTime, snapshot);
      }

      const isVisible = c.mode !== 'onboard' && c.visualScale > 0.01;
      const stairs = c.activity === 'stairs' ? c.stairs : undefined;

      if (c.isHero && c.rig) {
        if (!isVisible) {
          c.rig.root.visible = false;
        } else {
          c.rig.root.visible = true;
          c.rig.root.position.copy(c.position);
          c.rig.root.rotation.y = c.yaw;
          c.rig.root.scale.setScalar(c.visualScale);
          applyHeroAnimation(c.rig, {
            elapsedTime,
            activity: c.activity,
            walkPhase: c.walkPhase,
            speedRatio: c.actualSpeedRatio > 0.01 ? c.actualSpeedRatio : c.walkSpeed / 0.52,
            phaseOffset: c.phaseOffset,
            lookTargetYaw: c.lookTargetYaw,
            switchReaction:
              c.id === 'hero_maint_operator' ? clamp(this.switchReactionTimer, 0, 1) : 0,
            blendAlpha: c.hasAnimatedOnce ? smoothBlend : 1.0,
            distanceTraveled: c.distanceTraveled,
            stairs,
          });
          c.hasAnimatedOnce = true;
        }
      } else if (
        !c.isHero &&
        c.instancedIndex >= 0 &&
        c.instancedIndex < this.activeInstancedCount
      ) {
        const pose = buildInstancedPose(
          c.position.x,
          c.position.y,
          c.position.z,
          c.yaw,
          c.activity,
          stairs?.phase ?? c.walkPhase,
          c.actualSpeedRatio > 0.01 ? c.actualSpeedRatio : c.walkSpeed / 0.52,
          c.lookTargetYaw,
          elapsedTime,
          c.phaseOffset,
          isVisible ? c.visualScale : 0,
          stairs,
        );
        this.instancedRenderer.updateInstance(c.instancedIndex, pose);
      }

      // Single-draw contact shadow disc right beneath every active citizen's shoes
      this.contactShadows.updateDisc(
        shadowIdx++,
        c.position.x,
        stairs ? stairSurfaceY(c.position.z) : c.position.y,
        c.position.z,
        isVisible ? c.visualScale : 0
      );
    }

    this.instancedRenderer.commitMatrices();
    this.contactShadows.commit();

    this.crossingController.update(stepDt, snapshot, this.simulation);
  }

  /**
   * Advances walkPhase & distanceTraveled strictly from true ground displacement to
   * guarantee zero foot sliding and physically accurate suitcase wheel rotation.
   */
  private advanceGroundStep(c: CitizenAgent, prevX: number, prevZ: number, dt: number): void {
    const stepDist = Math.hypot(c.position.x - prevX, c.position.z - prevZ);
    if (stepDist <= 1e-6) return;

    const charHeight = c.rig?.appearance.height ?? WORLD_SCALE.HUMAN_HEIGHT_AVG;
    const isElderly = c.rig?.appearance.archetype === 'elderly_commuter';
    c.walkPhase += computeWalkPhaseDelta(stepDist, charHeight, isElderly);
    c.distanceTraveled += stepDist;

    if (dt > 1e-4) {
      const instRatio = clamp(stepDist / dt / 0.52, 0.25, 1.35);
      c.actualSpeedRatio += (instRatio - c.actualSpeedRatio) * (1 - Math.exp(-10 * dt));
    }
  }

  private updateSwitchReaction(dt: number, snapshot: SimulationSnapshot): void {
    let anyChanged = false;
    for (const sw of Object.values(snapshot.switches)) {
      const prev = this.lastSwitchBranches.get(sw.id);
      if (prev !== undefined && prev !== sw.targetBranch) {
        anyChanged = true;
      }
      this.lastSwitchBranches.set(sw.id, sw.targetBranch);
    }
    if (anyChanged) {
      this.switchReactionTimer = 1.65;
    } else if (this.switchReactionTimer > 0) {
      this.switchReactionTimer = Math.max(0, this.switchReactionTimer - dt);
    }
  }

  private processAlightingSpawns(snapshot: SimulationSnapshot): void {
    const activeStations = this.boardingSystem.getActiveStationIds();
    if (activeStations.length === 0) return;

    for (const stationId of activeStations) {
      const door = this.boardingSystem.peekAlightingDoor(stationId, this.alightDoorCursor);
      if (!door) continue;

      const train = snapshot.trains.find(t => t.id === door.trainId);
      if (!train) continue;
      const candidate = this.citizens.find(c =>
        c.active && c.mode === 'onboard' && c.ride?.trainId === door.trainId &&
        train.totalDistanceTraveled - c.ride.startDistance >= WORLD_SCALE.TRAIN_CAR_LENGTH
      );
      if (!candidate) continue;

      this.alightDoorCursor++;
      this.boardingSystem.confirmAlighting(door, candidate.id);
      this.beginAlighting(candidate, door);
    }
  }

  private beginAlighting(c: CitizenAgent, door: DoorAnchor): void {
    c.mode = 'alighting_door';
    c.activity = 'board_step';
    c.stationId = door.stationId;
    c.doorId = door.id;
    c.doorStartPos.copy(door.insidePos);
    c.doorCrossingPos.copy(door.doorwayPos);
    c.doorTargetPos.copy(door.exitPos);
    c.position.copy(door.insidePos);
    c.yaw = door.facingPlatformYaw;
    c.doorProgress = 0;
    c.visualScale = 1;
  }

  private updateCitizen(
    c: CitizenAgent,
    dt: number,
    elapsedTime: number,
    snapshot: SimulationSnapshot
  ): void {
    switch (c.mode) {
      case 'vignette':
        this.updateVignetteCitizen(c, dt, snapshot);
        break;
      case 'walking':
        this.updateWalkingCitizen(c, dt, snapshot);
        break;
      case 'idle_at_node':
        this.updateIdleCitizen(c, dt, snapshot);
        break;
      case 'waiting_crossing':
        this.updateWaitingCrossingCitizen(c, dt, elapsedTime, snapshot);
        break;
      case 'crossing_track':
        this.updateCrossingTrackCitizen(c, dt);
        break;
      case 'gathering_door':
        this.updateGatheringDoorCitizen(c, dt, snapshot);
        break;
      case 'boarding_door':
        this.updateBoardingDoorCitizen(c, dt);
        break;
      case 'onboard':
        break;
      case 'alighting_door':
        this.updateAlightingDoorCitizen(c, dt);
        break;
    }
  }

  private updateVignetteCitizen(
    c: CitizenAgent,
    dt: number,
    snapshot: SimulationSnapshot
  ): void {
    const targetYaw = this.computeNearestTrainRelativeYaw(c, snapshot, 4.8);
    c.lookTargetYaw += (targetYaw - c.lookTargetYaw) * (1 - Math.exp(-5 * dt));
  }

  private updateWalkingCitizen(
    c: CitizenAgent,
    dt: number,
    snapshot: SimulationSnapshot
  ): void {
    if (c.path.length <= 1 || c.pathIndex >= c.path.length - 1) {
      c.mode = 'idle_at_node';
      c.idleTimer = this.rng.range(1.2, 4.2);
      c.activity = this.pickIdleActivityForCitizen(c);
      return;
    }

    const fromId = c.path[c.pathIndex];
    const toId = c.path[c.pathIndex + 1];
    const fromNode = this.graph.getNode(fromId);
    const toNode = this.graph.getNode(toId);
    const edge = this.graph.getEdge(fromId, toId);

    if (!fromNode || !toNode || !edge) {
      c.mode = 'idle_at_node';
      c.idleTimer = 1.0;
      return;
    }

    if (edge.crossingId) {
      const crossingId = edge.crossingId;
      const side: 1 | -1 = fromNode.crossingSide ?? 1;

      if (this.crossingController.canEnterCrossing(crossingId, snapshot)) {
        this.crossingController.setCitizenCrossing(crossingId, c.id, true);
        c.mode = 'crossing_track';
        c.crossingId = crossingId;
        c.crossingSide = side;
        c.crossingStartPos.copy(c.position);
        c.edgeProgress = 0;
        c.activity = 'walk';
        return;
      }

      const preferredSlot = c.isImpatientHero ? 1 : undefined;
      const slot = this.crossingController.acquireQueueSlot(
        crossingId,
        side,
        c.id,
        preferredSlot
      );
      c.mode = 'waiting_crossing';
      c.crossingId = crossingId;
      c.crossingSide = side;
      c.queueSlot = slot;
      c.releaseDelayTimer = (slot?.releaseDelay ?? 0) + (c.seedHash % 3) * 0.09;
      c.waitingActivityTimer = 0.2;
      c.activity = c.isImpatientHero ? 'check_watch' : 'wait_queue';
      return;
    }

    if (fromNode.isPlatform && fromNode.stationId && this.tryStartBoarding(c, fromNode.stationId)) {
      return;
    }

    const prevX = c.position.x;
    const prevZ = c.position.z;

    const segLen = Math.max(0.05, edge.length);
    let progress = c.edgeProgress + (c.walkSpeed * dt * (edge.stairDirection ? 0.68 : 1)) / segLen;
    if (edge.stairDirection) {
      for (const other of this.citizens) {
        if (!other.active || other.mode !== 'walking' || other.edgeProgress <= c.edgeProgress) continue;
        if (other.path[other.pathIndex] === fromId && other.path[other.pathIndex + 1] === toId) {
          progress = Math.min(progress, other.edgeProgress - STAIR_FOLLOW_GAP);
        }
      }
      if (progress <= c.edgeProgress && c.edgeProgress === 0) {
        c.activity = 'idle';
        return;
      }
    }
    c.edgeProgress = Math.max(c.edgeProgress, progress);

    this.tmpDir.subVectors(toNode.position, fromNode.position);
    const dirLen = Math.hypot(this.tmpDir.x, this.tmpDir.z) || 1;
    const rightX = -this.tmpDir.z / dirLen;
    const rightZ = this.tmpDir.x / dirLen;

    const t = clamp(c.edgeProgress, 0, 1);
    const taper = edge.stairDirection ? THREE.MathUtils.smoothstep(Math.min(t, 1 - t), 0, 0.16) : Math.sin(t * Math.PI);
    const laneOffset = edge.stairDirection ? 0.111 + c.laneOffset * 0.18 :
      hasWalkwayLaneOffset(fromNode, toNode) ? c.laneOffset : 0;
    const lane = laneOffset * taper;
    c.position.lerpVectors(fromNode.position, toNode.position, t);
    c.position.x += rightX * lane;
    c.position.z += rightZ * lane;
    if (edge.stairDirection) {
      c.stairs ??= { direction: edge.stairDirection, phase: 0, leftForward: 0, leftLift: 0, rightForward: 0, rightLift: 0 };
      sampleStairTravel(t, edge.stairDirection, c.position, c.stairs);
    }

    const adjacentCrossing = fromNode.crossingId ?? toNode.crossingId;
    const adjacentSide = fromNode.crossingSide ?? toNode.crossingSide;
    if (adjacentCrossing && adjacentSide) {
      this.crossingController.clampBehindBarrier(adjacentCrossing, adjacentSide, c.position);
    }

    this.advanceGroundStep(c, prevX, prevZ, dt);

    const targetYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);
    c.yaw = dampAngle(c.yaw, targetYaw, edge.stairDirection ? 20 : 10, dt);
    c.activity = edge.stairDirection ? 'stairs' : 'walk';
    c.lookTargetYaw = dampAngle(
      c.lookTargetYaw,
      edge.stairDirection ? 0 : this.computeNearestTrainRelativeYaw(c, snapshot, 3.2) * 0.45,
      4,
      dt
    );

    if (c.edgeProgress >= 1.0) {
      c.currentNodeId = toId;
      c.stationId = toNode.stationId ?? null;
      c.pathIndex++;
      c.edgeProgress = 0;

      if (c.pathIndex >= c.path.length - 1) {
        c.mode = 'idle_at_node';
        c.idleTimer = this.rng.range(1.4, 4.4);
        c.activity = this.pickIdleActivityForCitizen(c);
      }
    }
  }

  private pickIdleActivityForCitizen(c: CitizenAgent): CharacterActivity {
    const arch = c.rig?.appearance.archetype;
    if (arch === 'station_supervisor') return 'observe_platform';
    if (arch === 'phone_commuter') return 'check_phone';
    if (arch === 'train_watcher') return 'look_at_train';
    if (arch === 'maintenance_engineer' && c.rig?.appearance.prop === 'clipboard') {
      return 'work_clipboard';
    }
    return this.rng.chance(0.32) ? 'check_phone' : 'idle';
  }

  private updateIdleCitizen(
    c: CitizenAgent,
    dt: number,
    snapshot: SimulationSnapshot
  ): void {
    const node = this.graph.getNode(c.currentNodeId);
    if (node?.isPlatform && node.stationId && this.tryStartBoarding(c, node.stationId)) {
      return;
    }

    c.idleTimer -= dt;
    const trainLook = this.computeNearestTrainRelativeYaw(c, snapshot, 3.8);
    c.lookTargetYaw += (trainLook - c.lookTargetYaw) * (1 - Math.exp(-5 * dt));

    if (Math.abs(trainLook) > 0.15 && c.activity !== 'observe_platform') {
      c.activity = 'look_at_train';
    }

    if (c.idleTimer <= 0) {
      const nextPath = this.pickDestinationPath(
        c.currentNodeId,
        c.homeZones,
        c.preferCrossingId,
        this.rng
      );
      if (nextPath.length > 1) {
        c.path = nextPath;
        c.pathIndex = 0;
        c.edgeProgress = 0;
        c.mode = 'walking';
        c.activity = 'walk';
      } else {
        c.idleTimer = 2.0;
      }
    }
  }

  private updateWaitingCrossingCitizen(
    c: CitizenAgent,
    dt: number,
    elapsedTime: number,
    snapshot: SimulationSnapshot
  ): void {
    if (!c.crossingId) {
      c.mode = 'walking';
      return;
    }

    const crossingId = c.crossingId;
    const canCross = this.crossingController.canEnterCrossing(crossingId, snapshot);

    if (canCross) {
      c.releaseDelayTimer -= dt;
      if (c.releaseDelayTimer <= 0) {
        this.crossingController.releaseQueueSlot(crossingId, c.id);
        this.crossingController.setCitizenCrossing(crossingId, c.id, true);
        c.queueSlot = null;
        c.crossingStartPos.copy(c.position);
        c.mode = 'crossing_track';
        c.edgeProgress = 0;
        c.activity = 'walk';
        return;
      }
    } else {
      c.queueSlot ??= this.crossingController.acquireQueueSlot(crossingId, c.crossingSide, c.id);
      c.releaseDelayTimer = (c.queueSlot?.releaseDelay ?? 0.6) + (c.seedHash % 3) * 0.09;
    }

    if (c.queueSlot) {
      const slotPos = c.queueSlot.position;
      const dist = c.position.distanceTo(slotPos);
      if (dist > 0.025) {
        const prevX = c.position.x;
        const prevZ = c.position.z;
        const step = Math.min(dist, c.walkSpeed * 0.9 * dt);
        this.tmpDir.subVectors(slotPos, c.position).normalize();
        c.position.addScaledVector(this.tmpDir, step);
        this.crossingController.clampBehindBarrier(crossingId, c.crossingSide, c.position);

        this.advanceGroundStep(c, prevX, prevZ, dt);

        const moveYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);
        c.yaw = dampAngle(c.yaw, moveYaw, 10, dt);
        c.activity = 'walk';
      } else {
        c.position.copy(slotPos);
        c.yaw = dampAngle(c.yaw, c.queueSlot.facingYaw, 8, dt);

        c.waitingActivityTimer -= dt;
        const trainLook = this.computeNearestTrainRelativeYaw(c, snapshot, 4.5);
        c.lookTargetYaw += (trainLook - c.lookTargetYaw) * (1 - Math.exp(-6 * dt));

        if (c.waitingActivityTimer <= 0) {
          c.waitingActivityTimer = 2.6 + ((c.seedHash + Math.floor(elapsedTime)) % 4);
          const snap = snapshot.crossings[crossingId];
          const hasApproachingTrain =
            Boolean(snap?.approachingTrainId) || Math.abs(trainLook) > 0.08;
          const hasNeighbor = this.crossingController.hasNeighborInQueue(
            crossingId,
            c.crossingSide
          );
          c.activity = this.crossingController.pickWaitingActivity(
            c.seedHash + Math.floor(elapsedTime * 0.5),
            c.hasLuggage,
            hasNeighbor,
            hasApproachingTrain,
            c.isImpatientHero
          );
        }
      }
    }
  }

  private updateCrossingTrackCitizen(c: CitizenAgent, dt: number): void {
    const crossingId = c.crossingId;
    if (!crossingId || c.pathIndex >= c.path.length - 1) {
      if (crossingId) this.crossingController.setCitizenCrossing(crossingId, c.id, false);
      c.crossingId = null;
      c.mode = 'walking';
      return;
    }

    const fromId = c.path[c.pathIndex];
    const toId = c.path[c.pathIndex + 1];
    const fromNode = this.graph.getNode(fromId);
    const toNode = this.graph.getNode(toId);
    const edge = this.graph.getEdge(fromId, toId);

    if (!fromNode || !toNode || !edge) {
      this.crossingController.setCitizenCrossing(crossingId, c.id, false);
      c.crossingId = null;
      c.mode = 'idle_at_node';
      return;
    }

    const prevX = c.position.x;
    const prevZ = c.position.z;

    const crossSpeed = c.walkSpeed * 1.22;
    const segLen = Math.max(0.1, edge.length);
    c.edgeProgress += (crossSpeed * dt) / segLen;

    this.tmpDir.subVectors(toNode.position, fromNode.position);
    const dirLen = Math.hypot(this.tmpDir.x, this.tmpDir.z) || 1;
    const rightX = -this.tmpDir.z / dirLen;
    const rightZ = this.tmpDir.x / dirLen;

    const t = clamp(c.edgeProgress, 0, 1);

    // Separate opposite-direction crossing traffic cleanly onto right-hand lanes
    // (+0.17u along each pedestrian's own right perpendicular -> ~0.34u corridor separation!)
    const directionalLane = 0.17 + clamp(c.laneOffset * 0.6, -0.05, 0.05);
    const laneWeight = Math.pow(Math.sin(t * Math.PI), 0.55);

    const baseX = THREE.MathUtils.lerp(c.crossingStartPos.x, toNode.position.x, t);
    const baseZ = THREE.MathUtils.lerp(c.crossingStartPos.z, toNode.position.z, t);
    const laneX =
      THREE.MathUtils.lerp(fromNode.position.x, toNode.position.x, t) + rightX * directionalLane;
    const laneZ =
      THREE.MathUtils.lerp(fromNode.position.z, toNode.position.z, t) + rightZ * directionalLane;

    c.position.x = THREE.MathUtils.lerp(baseX, laneX, laneWeight);
    c.position.z = THREE.MathUtils.lerp(baseZ, laneZ, laneWeight);
    c.position.y = 0.05 - Math.sin(t * Math.PI) * 0.025;

    this.advanceGroundStep(c, prevX, prevZ, dt);

    const stepDx = c.position.x - prevX;
    const stepDz = c.position.z - prevZ;
    const targetYaw =
      Math.hypot(stepDx, stepDz) > 1e-4
        ? Math.atan2(stepDx, stepDz)
        : Math.atan2(this.tmpDir.x, this.tmpDir.z);
    c.yaw = dampAngle(c.yaw, targetYaw, 12, dt);
    c.activity = 'walk';

    if (c.edgeProgress >= 1.0) {
      this.crossingController.setCitizenCrossing(crossingId, c.id, false);
      c.crossingId = null;
      c.currentNodeId = toId;
      c.pathIndex++;
      c.edgeProgress = 0;
      c.mode = c.pathIndex >= c.path.length - 1 ? 'idle_at_node' : 'walking';
      c.idleTimer = this.rng.range(0.8, 2.5);
    }
  }

  private tryStartBoarding(c: CitizenAgent, stationId: string): boolean {
    if (c.isImpatientHero) return false;
    const [firstDoor] = this.boardingSystem.getActiveDoorsForStation(stationId);
    if (!firstDoor || this.isRideFull(firstDoor.trainId)) return false;
    const door = this.boardingSystem.reserveNearestDoor(
      stationId,
      c.id,
      c.position.x,
      c.position.z
    );
    if (!door) return false;

    c.mode = 'gathering_door';
    c.stationId = stationId;
    c.doorId = door.id;
    c.doorTargetPos.copy(door.stagingPos);
    c.activity = 'walk';
    return true;
  }

  private isRideFull(trainId: string): boolean {
    let riders = 0;
    for (const c of this.citizens) {
      if (c.active && c.ride?.trainId === trainId && ++riders >= MAX_RIDERS_PER_TRAIN) return true;
    }
    return false;
  }

  private updateGatheringDoorCitizen(c: CitizenAgent, dt: number, snapshot: SimulationSnapshot): void {
    const door = c.doorId ? this.boardingSystem.getDoorById(c.doorId) : undefined;
    if (!door) {
      this.returnToPlatform(c);
      return;
    }

    c.doorTargetPos.copy(door.stagingPos);
    const dist = c.position.distanceTo(c.doorTargetPos);

    if (dist > 0.04) {
      const prevX = c.position.x;
      const prevZ = c.position.z;
      const step = Math.min(dist, c.walkSpeed * 1.05 * dt);
      this.tmpDir.subVectors(c.doorTargetPos, c.position).normalize();
      c.position.addScaledVector(this.tmpDir, step);
      this.advanceGroundStep(c, prevX, prevZ, dt);
      c.yaw = dampAngle(c.yaw, Math.atan2(this.tmpDir.x, this.tmpDir.z), 10, dt);
      c.activity = 'walk';
    } else {
      c.position.copy(c.doorTargetPos);
      c.yaw = dampAngle(c.yaw, door.facingTrainYaw, 9, dt);
      c.activity = 'wait_queue';

      if (door.canStart && !this.isRideFull(door.trainId)) {
        const train = snapshot.trains.find(t => t.id === door.trainId);
        if (!train) return;
        c.ride = { trainId: train.id, startDistance: train.totalDistanceTraveled };
        c.mode = 'boarding_door';
        c.activity = 'board_step';
        c.doorStartPos.copy(c.position);
        c.doorCrossingPos.copy(door.doorwayPos);
        c.doorTargetPos.copy(door.insidePos);
        c.doorProgress = 0;
      }
    }
  }

  private updateBoardingDoorCitizen(c: CitizenAgent, dt: number): void {
    const door = c.doorId ? this.boardingSystem.getDoorById(c.doorId) : undefined;
    if (!door?.isBoardingOpen && c.doorProgress < BOARDING_THRESHOLD_PROGRESS) {
      this.returnToPlatform(c);
      return;
    }

    const prevX = c.position.x;
    const prevZ = c.position.z;

    c.doorProgress += dt * 1.45;
    this.moveThroughDoor(c, BOARDING_THRESHOLD_PROGRESS);
    this.advanceGroundStep(c, prevX, prevZ, dt);
    if (door) {
      c.yaw = dampAngle(c.yaw, door.facingTrainYaw, 12, dt);
    }
    c.activity = 'board_step';

    if (c.doorProgress >= 1.0) {
      this.finishBoarding(c);
    }
  }

  private finishBoarding(c: CitizenAgent): void {
    this.boardingSystem.releaseReservation(c.id);
    c.doorId = null;
    c.mode = 'onboard';
    c.visualScale = 0;
  }

  private returnToPlatform(c: CitizenAgent): void {
    this.boardingSystem.releaseReservation(c.id);
    const node = this.graph.getNode(c.currentNodeId);
    if (node) c.position.copy(node.position);
    c.ride = null;
    c.doorId = null;
    c.stationId = null;
    c.visualScale = 1;
    c.mode = 'idle_at_node';
    c.activity = 'idle';
    c.idleTimer = 1;
  }

  private moveThroughDoor(c: CitizenAgent, threshold: number): void {
    const t = Math.min(1, c.doorProgress);
    if (t < threshold) {
      c.position.lerpVectors(c.doorStartPos, c.doorCrossingPos, t / threshold);
    } else {
      c.position.lerpVectors(c.doorCrossingPos, c.doorTargetPos, (t - threshold) / (1 - threshold));
    }
  }

  private updateAlightingDoorCitizen(c: CitizenAgent, dt: number): void {
    const door = c.doorId ? this.boardingSystem.getDoorById(c.doorId) : undefined;
    if (!door?.isBoardingOpen && c.doorProgress < ALIGHTING_THRESHOLD_PROGRESS) {
      this.finishBoarding(c);
      return;
    }
    const prevX = c.position.x;
    const prevZ = c.position.z;

    c.doorProgress += dt * 1.35;
    this.moveThroughDoor(c, ALIGHTING_THRESHOLD_PROGRESS);
    this.advanceGroundStep(c, prevX, prevZ, dt);
    c.activity = 'board_step';
    if (c.doorProgress >= 1.0) {
      this.boardingSystem.releaseReservation(c.id);
      c.doorId = null;
      c.ride = null;

      const platformNodes = c.stationId
        ? this.graph.getStationPlatformNodes(c.stationId)
        : [];
      if (platformNodes.length > 0) {
        let nearest = platformNodes[0];
        let bestD = Infinity;
        for (const pn of platformNodes) {
          const d = pn.position.distanceTo(c.position);
          if (d < bestD) {
            bestD = d;
            nearest = pn;
          }
        }
        c.currentNodeId = nearest.id;
      }

      const nextPath = this.pickDestinationPath(
        c.currentNodeId,
        c.homeZones,
        c.preferCrossingId,
        this.rng
      );
      c.path = nextPath;
      c.pathIndex = 0;
      c.edgeProgress = 0;
      c.mode = nextPath.length > 1 ? 'walking' : 'idle_at_node';
      c.activity = 'walk';
      c.idleTimer = 0.8;
    }
  }

  private computeNearestTrainRelativeYaw(
    c: CitizenAgent,
    snapshot: SimulationSnapshot,
    maxDistance: number
  ): number {
    let bestDist = maxDistance;
    let bestWorldYaw = 0;
    let found = false;

    for (const train of snapshot.trains) {
      const leadCar = train.cars[0];
      if (!leadCar) continue;
      const [tx, ty, tz] = leadCar.position;
      if (Math.abs(ty - c.position.y) > 0.9) continue;

      const dx = tx - c.position.x;
      const dz = tz - c.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < bestDist && dist > 0.15) {
        bestDist = dist;
        bestWorldYaw = Math.atan2(dx, dz);
        found = true;
      }
    }

    if (!found) return 0;
    return clamp(wrapAngle(bestWorldYaw - c.yaw), -1.05, 1.05);
  }

  // -------------------------------------------------------------------------
  // Introspection helpers for tests and telemetry
  // -------------------------------------------------------------------------

  getCitizens(): readonly CitizenAgent[] {
    return this.citizens;
  }

  getCrossingController(): CrossingController {
    return this.crossingController;
  }

  getGraph(): PedestrianGraph {
    return this.graph;
  }

  getBoardingSystem(): BoardingSystem {
    return this.boardingSystem;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.contactShadows.mesh.onBeforeRender = () => {};
    this.crossingController.reset();
    this.boardingSystem.reset();
    this.instancedRenderer.dispose();
    this.contactShadows.dispose();
    this.factory.dispose();

    this.group.clear();
    this.group.removeFromParent();
    this.citizens.length = 0;
  }
}
