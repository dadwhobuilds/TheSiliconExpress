import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { QUALITY_PRESETS, SCENARIO_CONFIGS } from '@/core/Config';
import { SeededRandom } from '@/core/SeededRandom';
import { CENTRAL_FORECOURT, CROSSINGS, PASSENGER_DOOR_BAYS, PASSENGER_DOOR_SILL_Y, WORLD_SCALE } from '@/core/WorldLayout';
import { TrainSimulation } from '@/railway/TrainSimulation';
import type {
  CrossingSnapshot,
  CrossingState,
  ISimulationEngine,
  QualitySettings,
  SimulationSnapshot,
  TrainSnapshot,
} from '@/types/contracts';
import {
  applyHeroAnimation,
  computeWalkPhaseDelta,
} from '../CharacterAnimation';
import {
  CharacterFactory,
  generateCharacterAppearance,
} from '../CharacterFactory';
import {
  ALL_CHARACTER_ARCHETYPES,
  ALL_PROP_TYPES,
  ANATOMY_CANON,
} from '../CharacterTypes';
import {
  BARRIER_LINE_OFFSET,
  CrossingController,
  DANGER_ZONE_HALF_WIDTH,
} from '../CrossingController';
import { BoardingSystem } from '../BoardingSystem';
import {
  CrowdSystem,
  HERO_LOD0_ENTER_DIST,
  HERO_LOD1_ENTER_DIST,
} from '../CrowdSystem';
import { PedestrianGraph } from '../PedestrianGraph';
import { sampleStairTravel, stairSurfaceY, STAIR_BOTTOM_LANDING_Z, STAIR_TOP_LANDING_Z, type StairPose } from '../StairMotion';

function makeCrossingSnapshot(
  id: string,
  state: CrossingState,
  gateOpenRatio: number,
  approachingTrainId: string | null = null
): CrossingSnapshot {
  return {
    id,
    state,
    gateOpenRatio,
    bellActive: state !== 'rail_permitted',
    warningFlashOn: state !== 'rail_permitted',
    waitingPedestrians: 0,
    crossingPedestrians: 0,
    approachingTrainId,
    timeInState: 1.0,
  };
}

function makeSnapshot(
  crossingState: CrossingState = 'rail_permitted',
  gateOpenRatio = 0,
  trains: readonly TrainSnapshot[] = [],
  switchBranch: 'main' | 'diverge' = 'main'
): SimulationSnapshot {
  const crossings: Record<string, CrossingSnapshot> = {};
  for (const c of CROSSINGS) {
    crossings[c.id] = makeCrossingSnapshot(c.id, crossingState, gateOpenRatio);
  }

  return {
    simTime: 10,
    timeScale: 1,
    paused: false,
    scenario: 'normal',
    trains,
    signals: {},
    switches: {
      'SW-1': {
        id: 'SW-1',
        branch: switchBranch,
        targetBranch: switchBranch,
        bladePosition: switchBranch === 'main' ? 0 : 1,
        locked: false,
        lockedByTrainId: null,
        manualOverride: false,
      },
    },
    crossings,
    blocks: {},
    activeAlerts: [],
  };
}

function makeMockSimulation() {
  const reportCrossingPedestrianCounts = vi.fn<
    (crossingId: string, waitingCount: number, crossingCount: number) => void
  >();
  const requestPedestrianCrossing = vi.fn<
    (crossingId: string, pedestrianCount?: number) => boolean
  >(() => true);

  const sim: ISimulationEngine = {
    init: vi.fn(),
    update: vi.fn(),
    getSnapshot: () => makeSnapshot(),
    setScenario: vi.fn(),
    setTimeScale: vi.fn(),
    setPaused: vi.fn(),
    toggleSignalOverride: vi.fn(() => null),
    setSignalMode: vi.fn(() => null),
    toggleSwitch: vi.fn(() => null),
    setSwitchBranch: vi.fn(() => null),
    requestPedestrianCrossing,
    reportCrossingPedestrianCounts,
    toggleTrainHold: vi.fn(() => false),
    reset: vi.fn(),
    dispose: vi.fn(),
  };

  return { sim, reportCrossingPedestrianCounts, requestPedestrianCrossing };
}

function assertNoNaNTransforms(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    expect(Number.isFinite(obj.position.x)).toBe(true);
    expect(Number.isFinite(obj.position.y)).toBe(true);
    expect(Number.isFinite(obj.position.z)).toBe(true);
    expect(Number.isFinite(obj.rotation.x)).toBe(true);
    expect(Number.isFinite(obj.rotation.y)).toBe(true);
    expect(Number.isFinite(obj.rotation.z)).toBe(true);
    expect(Number.isFinite(obj.scale.x)).toBe(true);
    expect(Number.isFinite(obj.scale.y)).toBe(true);
    expect(Number.isFinite(obj.scale.z)).toBe(true);
    for (const m of obj.matrixWorld.elements) {
      expect(Number.isFinite(m)).toBe(true);
    }
  });
}

describe('PedestrianGraph spatial safety', () => {
  it('never cuts across any ground rail track outside designated crossings CR-1, CR-2, CR-3', () => {
    const graph = new PedestrianGraph();
    const violations = graph.findUnauthorizedTrackIntersections();
    expect(violations).toEqual([]);
  });

  it('keeps walking lanes clear of stairs, viaduct footings, station towers and foreground obstacles', () => {
    const graph = new PedestrianGraph();
    const obstacleViolations = graph.findObstacleViolations();
    expect(obstacleViolations).toEqual([]);
  });

  it('connects Copper Junction, Silicon Central, Processor Square, and Foreground via designated crossings', () => {
    const graph = new PedestrianGraph();
    const pathToCentral = graph.findPath('FG_S_MID', 'CENTRAL_S_C');
    expect(pathToCentral.length).toBeGreaterThan(2);
    expect(pathToCentral).toContain('CR1_SOUTH');
    expect(pathToCentral).toContain('CR1_NORTH');

    const pathToProcessor = graph.findPath('PLAZA_CENTER', 'PROC_PLAT_C');
    expect(pathToProcessor.length).toBeGreaterThan(3);
    expect(pathToProcessor).toContain('CR2_EAST');
    expect(pathToProcessor).toContain('CR2_WEST');
    expect(pathToProcessor).toContain('CR3_EAST');
    expect(pathToProcessor).toContain('PROC_RAMP_TOP');
    const pathToLookout = graph.findPath('PROC_PLAT_C', 'PROC_SW_OUTLOOK');
    expect(pathToLookout).toContain('CR3_WEST');
  });

  it('uses the two stair flights between the forecourt and the terrace', () => {
    const graph = new PedestrianGraph();
    const routes = [['CENTRAL_STAIRS_W', 'CENTRAL_STAIRS_TOP_W'], ['CENTRAL_STAIRS_E', 'CENTRAL_STAIRS_TOP_E']] as const;
    for (const [foot, top] of routes) {
      expect(graph.getEdge(foot, top)?.stairDirection).toBe(1);
      expect(graph.getEdge(top, foot)?.stairDirection).toBe(-1);
      expect(graph.getNode(foot)?.position.x).toBe(graph.getNode(top)?.position.x);
    }
    const path = graph.findPath('PLAZA_CENTER', 'CENTRAL_S_C');
    expect(path.some((from, i) => graph.getEdge(from, path[i + 1])?.stairDirection === 1)).toBe(true);
  });
});

describe('Stair motion', () => {
  it('holds a foot on each rendered tread in both directions while the other foot clears the nosing', () => {
    const position = new THREE.Vector3();
    for (const direction of [1, -1] as const) {
      const pose: StairPose = { direction, phase: 0, leftForward: 0, leftLift: 0, rightForward: 0, rightLift: 0 };
      const surfaces = new Set<number>();
      for (let step = 0; step <= 240; step++) {
        sampleStairTravel(step / 240, direction, position, pose);
        const leftZ = position.z - direction * pose.leftForward;
        const rightZ = position.z - direction * pose.rightForward;
        const leftY = position.y + pose.leftLift;
        const rightY = position.y + pose.rightLift;
        expect(leftY + 0.00001).toBeGreaterThanOrEqual(stairSurfaceY(leftZ));
        expect(rightY + 0.00001).toBeGreaterThanOrEqual(stairSurfaceY(rightZ));
        const leftStance = Math.floor(Math.min(CENTRAL_FORECOURT.steps, step / 240 * (CENTRAL_FORECOURT.steps + 1))) % 2 === 0;
        const stanceY = leftStance ? leftY : rightY;
        const stanceZ = leftStance ? leftZ : rightZ;
        expect(stanceY).toBeCloseTo(stairSurfaceY(stanceZ), 6);
        surfaces.add(Math.round(stanceY * 1000));
      }
      expect(surfaces.size).toBeGreaterThanOrEqual(CENTRAL_FORECOURT.steps + 1);
      expect(position.z).toBeCloseTo(direction === 1 ? STAIR_TOP_LANDING_Z : STAIR_BOTTOM_LANDING_Z);
      expect(position.y).toBeCloseTo(direction === 1 ? CENTRAL_FORECOURT.terraceHeight : CENTRAL_FORECOURT.plazaHeight);
    }
  });

  it('positions articulated shoes on their targets for figures with different body scales', () => {
    const factory = new CharacterFactory();
    try {
      const rig = factory.createArchetypeCharacter('shoulder_bag_commuter', new SeededRandom(41));
      const scale = 0.94;
      rig.lod0Group.scale.set(1.02, scale, scale);
      for (const direction of [1, -1] as const) {
        const pose: StairPose = { direction, phase: 0, leftForward: 0, leftLift: 0, rightForward: 0, rightLift: 0 };
        rig.root.rotation.y = direction === 1 ? Math.PI : 0;
        for (const progress of [0.12, 0.24, 0.49, 0.71]) {
          sampleStairTravel(progress, direction, rig.root.position, pose);
          applyHeroAnimation(rig, {
            elapsedTime: 0, activity: 'stairs', walkPhase: 0, speedRatio: 1, phaseOffset: 0,
            switchReaction: 0, lookTargetYaw: 0, stairs: pose,
          });
          const ankleHeight = (rig.hipHeight - rig.upperLegLen - rig.lowerLegLen) * scale;
          for (const [ankle, forward, lift] of [
            [rig.leftAnkle, pose.leftForward, pose.leftLift], [rig.rightAnkle, pose.rightForward, pose.rightLift],
          ] as const) {
            const sole = ankle.getWorldPosition(new THREE.Vector3());
            expect(sole.y - ankleHeight).toBeCloseTo(rig.root.position.y + lift, 4);
            expect(sole.z).toBeCloseTo(rig.root.position.z - direction * forward, 4);
          }
        }
      }
    } finally {
      factory.dispose();
    }
  });
});

describe('CrowdSystem crossing safety and barrier queuing', () => {
  it('keeps a pedestrian request ready until the approaching train clears', () => {
    const controller = new CrossingController();
    const { sim, requestPedestrianCrossing } = makeMockSimulation();
    for (let index = 0; index < 4; index++) controller.acquireQueueSlot('CR-1', -1, `waiting-${index}`);
    const clear = makeSnapshot();
    const occupied = { ...clear, crossings: { ...clear.crossings,
      'CR-1': makeCrossingSnapshot('CR-1', 'rail_permitted', 0, 'TRN-02'),
    } };
    for (let step = 0; step < 100; step++) controller.update(0.05, occupied, sim);
    expect(requestPedestrianCrossing).not.toHaveBeenCalled();
    controller.update(0.05, clear, sim);
    expect(requestPedestrianCrossing).toHaveBeenCalledWith('CR-1', 4);
  });

  it('stops and queues citizens behind closed barriers and never enters danger zone during rail_permitted or gates_closing', () => {
    const scene = new THREE.Scene();
    const { sim } = makeMockSimulation();
    const crowd = new CrowdSystem(42);
    crowd.init(scene, sim);
    crowd.setQuality(QUALITY_PRESETS.high);

    const scenario = SCENARIO_CONFIGS.rush_hour;

    // Run for 6 seconds with rail_permitted (barriers closed, gateOpenRatio = 0)
    const closedSnap = makeSnapshot('rail_permitted', 0);
    let t = 0;
    for (let step = 0; step < 120; step++) {
      t += 0.05;
      crowd.update(0.05, t, closedSnap, scenario);

      const cc = crowd.getCrossingController();
      for (const citizen of crowd.getCitizens()) {
        if (!citizen.active || citizen.mode === 'onboard') continue;
        for (const crossing of CROSSINGS) {
          expect(
            cc.isInsideDangerZone(crossing.id, citizen.position.x, citizen.position.z),
            `Citizen ${citizen.id} entered danger zone of ${crossing.id} while rail_permitted`
          ).toBe(false);
        }
      }
    }

    // Verify commuters formed a queue behind CR-1 barrier line (>= BARRIER_LINE_OFFSET)
    const cc = crowd.getCrossingController();
    const cr1Counts = cc.getCounts('CR-1');
    expect(cr1Counts.waiting).toBeGreaterThanOrEqual(4);
    expect(cr1Counts.crossing).toBe(0);

    for (const citizen of crowd.getCitizens()) {
      if (citizen.active && citizen.mode === 'waiting_crossing' && citizen.crossingId) {
        const signed = Math.abs(
          cc.getSignedNormalDistance(citizen.crossingId, citizen.position.x, citizen.position.z)
        );
        expect(signed).toBeGreaterThanOrEqual(BARRIER_LINE_OFFSET - 0.01);
        expect(signed).toBeGreaterThan(DANGER_ZONE_HALF_WIDTH);
      }
    }

    // Also verify gates_closing (gateOpenRatio = 0.5) never lets queued citizens enter danger zone
    const closingSnap = makeSnapshot('gates_closing', 0.5);
    for (let step = 0; step < 60; step++) {
      t += 0.05;
      crowd.update(0.05, t, closingSnap, scenario);
      for (const citizen of crowd.getCitizens()) {
        if (!citizen.active || citizen.mode === 'onboard') continue;
        for (const crossing of CROSSINGS) {
          expect(
            cc.isInsideDangerZone(crossing.id, citizen.position.x, citizen.position.z)
          ).toBe(false);
        }
      }
    }

    crowd.dispose();
  });

  it('allows queued citizens to cross smoothly when pedestrians_crossing and gateOpenRatio >= 0.8', () => {
    const scene = new THREE.Scene();
    const { sim } = makeMockSimulation();
    const crowd = new CrowdSystem(101);
    crowd.init(scene, sim);
    crowd.setQuality(QUALITY_PRESETS.high);

    const scenario = SCENARIO_CONFIGS.rush_hour;
    const closedSnap = makeSnapshot('rail_permitted', 0);

    // Build queue behind CR-1 while closed
    let t = 0;
    for (let i = 0; i < 80; i++) {
      t += 0.05;
      crowd.update(0.05, t, closedSnap, scenario);
    }

    const cc = crowd.getCrossingController();
    const waitingBefore = cc.getCounts('CR-1').waiting;
    expect(waitingBefore).toBeGreaterThan(0);

    // Track one waiting citizen at CR-1 and verify they physically traverse to the opposite side
    const queuedCitizen = crowd
      .getCitizens()
      .find((c) => c.active && c.mode === 'waiting_crossing' && c.crossingId === 'CR-1');
    expect(queuedCitizen).toBeDefined();
    const initialSide = queuedCitizen!.crossingSide;

    // Open crossing (pedestrians_crossing, gateOpenRatio = 0.92)
    const openSnap = makeSnapshot('pedestrians_crossing', 0.92);
    let sawActiveCrossers = false;
    let sawReachedOppositeSide = false;

    for (let i = 0; i < 120; i++) {
      t += 0.05;
      crowd.update(0.05, t, openSnap, scenario);
      if (cc.getCounts('CR-1').crossing > 0) {
        sawActiveCrossers = true;
      }
      const signed = cc.getSignedNormalDistance(
        'CR-1',
        queuedCitizen!.position.x,
        queuedCitizen!.position.z
      );
      if (initialSide === 1 && signed < -BARRIER_LINE_OFFSET * 0.8) {
        sawReachedOppositeSide = true;
      } else if (initialSide === -1 && signed > BARRIER_LINE_OFFSET * 0.8) {
        sawReachedOppositeSide = true;
      }
    }

    expect(sawActiveCrossers).toBe(true);
    expect(sawReachedOppositeSide).toBe(true);

    crowd.dispose();
  });

  it('reports accurate waiting and crossing counts to simulation via reportCrossingPedestrianCounts', () => {
    const scene = new THREE.Scene();
    const { sim, reportCrossingPedestrianCounts, requestPedestrianCrossing } =
      makeMockSimulation();
    const crowd = new CrowdSystem(777);
    crowd.init(scene, sim);
    crowd.setQuality(QUALITY_PRESETS.high);

    const scenario = SCENARIO_CONFIGS.rush_hour;
    const closedSnap = makeSnapshot('rail_permitted', 0);

    // Step 10 seconds while closed -> queue builds up, counts reported every frame, organic request triggers
    let t = 0;
    for (let i = 0; i < 200; i++) {
      t += 0.05;
      crowd.update(0.05, t, closedSnap, scenario);
    }

    expect(reportCrossingPedestrianCounts).toHaveBeenCalled();

    // Check latest reported counts for CR-1 match CrossingController's live queue
    const cr1Calls = reportCrossingPedestrianCounts.mock.calls.filter(
      ([id]) => id === 'CR-1'
    );
    expect(cr1Calls.length).toBeGreaterThan(0);
    const [, lastWaiting, lastCrossing] = cr1Calls[cr1Calls.length - 1];
    const live = crowd.getCrossingController().getCounts('CR-1');
    expect(lastWaiting).toBe(live.waiting);
    expect(lastCrossing).toBe(0);
    expect(lastWaiting).toBeGreaterThanOrEqual(3);

    // Organic crossing request should have triggered after queue accumulated
    expect(requestPedestrianCrossing).toHaveBeenCalled();

    // Now open crossing and confirm crossingCount > 0 is reported to simulation
    reportCrossingPedestrianCounts.mockClear();
    const openSnap = makeSnapshot('pedestrians_crossing', 0.95);
    let reportedNonZeroCrossing = false;
    for (let i = 0; i < 60; i++) {
      t += 0.05;
      crowd.update(0.05, t, openSnap, scenario);
    }
    for (const [id, , crossingCount] of reportCrossingPedestrianCounts.mock.calls) {
      if (id === 'CR-1' && crossingCount > 0) {
        reportedNonZeroCrossing = true;
        break;
      }
    }
    expect(reportedNonZeroCrossing).toBe(true);

    crowd.dispose();
  });
});

describe('CrowdSystem dynamic density scaling & station boarding', () => {
  it('scales active pedestrian count cleanly with QualitySettings.maxPedestrians and ScenarioConfig.crowdDensity', () => {
    const scene = new THREE.Scene();
    const crowd = new CrowdSystem(2026);
    crowd.init(scene);

    const snap = makeSnapshot('rail_permitted', 0);

    // Low quality + quiet scenario
    crowd.setQuality(QUALITY_PRESETS.low); // maxPedestrians = 48
    crowd.update(0.016, 0.016, snap, SCENARIO_CONFIGS.quiet); // density = 0.25 -> 12
    const lowQuiet = crowd.getActiveCount();
    expect(lowQuiet).toBe(Math.round(48 * 0.25));

    // Low quality + rush hour
    crowd.update(0.016, 0.032, snap, SCENARIO_CONFIGS.rush_hour); // density = 1.0 -> 48
    const lowRush = crowd.getActiveCount();
    expect(lowRush).toBe(48);
    expect(lowRush).toBeGreaterThan(lowQuiet);

    // High quality + normal scenario
    crowd.setQuality(QUALITY_PRESETS.high); // maxPedestrians = 150
    crowd.update(0.016, 0.048, snap, SCENARIO_CONFIGS.normal); // density = 0.75 -> 113
    const highNormal = crowd.getActiveCount();
    expect(highNormal).toBe(Math.round(150 * 0.75));
    expect(highNormal).toBeGreaterThan(lowRush);

    // Cinematic quality + rush hour -> 180
    crowd.setQuality(QUALITY_PRESETS.cinematic); // maxPedestrians = 180
    crowd.update(0.016, 0.064, snap, SCENARIO_CONFIGS.rush_hour); // density = 1.0 -> 180
    const cinematicRush = crowd.getActiveCount();
    expect(cinematicRush).toBe(180);

    // High-density stress preset up to 260 citizens (tri-LOD hero + instanced pool)
    const ultraQuality: QualitySettings = {
      ...QUALITY_PRESETS.cinematic,
      maxPedestrians: 260,
    };
    crowd.setQuality(ultraQuality);
    crowd.update(0.016, 0.08, snap, SCENARIO_CONFIGS.rush_hour);
    expect(crowd.getActiveCount()).toBe(260);

    crowd.dispose();
  });

  it('walks full-size through real door bays and alights from the same train after departure', () => {
    const simulation = new TrainSimulation();
    simulation.init();
    const scene = new THREE.Scene();
    const crowd = new CrowdSystem();
    crowd.init(scene);
    crowd.setQuality(QUALITY_PRESETS.medium);

    const riders = new Set<string>();
    let sawInsideAtFullSize = false;
    let sawAlighting = false;

    for (let frame = 1; frame <= 16 * 60; frame++) {
      simulation.update(1 / 60);
      const snapshot = simulation.getSnapshot();
      crowd.update(1 / 60, frame / 60, snapshot, SCENARIO_CONFIGS.normal);
      const train = snapshot.trains.find(t => t.id === 'TRN-03')!;
      const occupiedDoors = new Set<string>();
      for (const c of crowd.getCitizens()) {
        if (!c.active) continue;
        if (c.mode === 'boarding_door' || c.mode === 'alighting_door') {
          expect(c.visualScale).toBe(1);
          expect(occupiedDoors.has(c.doorId!)).toBe(false);
          occupiedDoors.add(c.doorId!);
        }
        if (c.mode === 'boarding_door' && c.stationId === 'STN_SILICON_CENTRAL' &&
            c.doorProgress > 0.85 && !sawInsideAtFullSize) {
          const door = crowd.getBoardingSystem().getDoorById(c.doorId!)!;
          const car = train.cars.find(pose => pose.carIndex === door.carIndex)!;
          const inverseRotation = new THREE.Quaternion(...car.quaternion).invert();
          const carPosition = new THREE.Vector3(...car.position);
          const threshold = door.doorwayPos.clone().sub(carPosition).applyQuaternion(inverseRotation);
          const person = c.position.clone().sub(carPosition).applyQuaternion(inverseRotation);
          expect(Math.abs(threshold.x)).toBeCloseTo(WORLD_SCALE.TRAIN_CAR_WIDTH / 2);
          expect(threshold.y).toBeCloseTo(PASSENGER_DOOR_SILL_Y);
          expect(Math.abs(threshold.z)).toBeCloseTo(PASSENGER_DOOR_BAYS[1]);
          expect(person.z).toBeCloseTo(threshold.z);
          expect(Math.abs(person.x)).toBeLessThan(WORLD_SCALE.TRAIN_CAR_WIDTH / 2 - 0.1);
          sawInsideAtFullSize = true;
        }
        if (c.mode === 'onboard' && c.stationId === 'STN_SILICON_CENTRAL') {
          expect(c.ride?.trainId).toBe('TRN-03');
          riders.add(c.id);
        }
        if (c.mode === 'alighting_door' && riders.has(c.id)) {
          expect(c.stationId).toBe('STN_MEMORY_GARDENS');
          expect(crowd.getBoardingSystem().getDoorById(c.doorId!)?.trainId).toBe('TRN-03');
          sawAlighting = true;
        }
      }
    }

    expect(sawInsideAtFullSize).toBe(true);
    expect(riders.size).toBeGreaterThanOrEqual(2);
    expect(sawAlighting).toBe(true);
    crowd.dispose();
  });

  it('requires an open car door, a stopped train, and time to cross the sill', () => {
    const simulation = new TrainSimulation();
    simulation.init();
    const train = simulation.getSnapshot().trains.find(t => t.id === 'TRN-03')!;
    const boarding = new BoardingSystem();
    const stationId = train.currentStationId!;
    const update = (speed: number, dwellRemaining: number, carOpening: number) => {
      const cars = train.cars.map(car => ({ ...car, doorOpenAmount: carOpening }));
      boarding.update(0.05, makeSnapshot('rail_permitted', 0, [
        { ...train, cars, speed, dwellRemaining, doorOpenAmount: 1 },
      ]));
      return boarding.getActiveDoorsForStation(stationId);
    };
    expect(update(0, 3, 0.4).every(door => !door.canStart)).toBe(true);
    expect(update(0.2, 3, 1).every(door => !door.canStart)).toBe(true);
    expect(update(0, 1, 1).every(door => !door.canStart)).toBe(true);
    expect(update(0, 3, 1).some(door => door.canStart)).toBe(true);
  });

  it('includes environmental storytelling vignettes (maintenance crew, impatient CR-1 commuter, overlook cast, cafe patrons)', () => {
    const scene = new THREE.Scene();
    const crowd = new CrowdSystem(1234);
    crowd.init(scene);
    crowd.setQuality(QUALITY_PRESETS.high);

    const ids = new Set(crowd.getCitizens().map((c) => c.id));
    expect(ids.has('hero_maint_operator')).toBe(true);
    expect(ids.has('hero_maint_supervisor')).toBe(true);
    expect(ids.has('hero_impatient_cr1')).toBe(true);
    expect(ids.has('hero_overlook_briefcase')).toBe(true);
    expect(ids.has('hero_overlook_coat')).toBe(true);
    expect(ids.has('hero_overlook_phone')).toBe(true);
    expect(ids.has('hero_overlook_supervisor')).toBe(true);
    expect(ids.has('hero_overlook_passerby')).toBe(true);
    expect(ids.has('hero_cafe_patron_0')).toBe(true);
    expect(ids.has('hero_cafe_patron_3')).toBe(true);

    // Trigger a switch throw and verify update executes cleanly with switch reaction
    crowd.update(0.05, 0.05, makeSnapshot('rail_permitted', 0, [], 'main'), SCENARIO_CONFIGS.normal);
    crowd.update(
      0.05,
      0.1,
      makeSnapshot('rail_permitted', 0, [], 'diverge'),
      SCENARIO_CONFIGS.normal
    );

    const maintOp = crowd.getCitizens().find((c) => c.id === 'hero_maint_operator');
    expect(maintOp?.rig).not.toBeNull();
    expect(['console_technician', 'maintenance_engineer']).toContain(
      maintOp?.rig?.appearance.archetype
    );
    expect(maintOp?.rig?.appearance.hairStyle).toBe('helmet_hair');

    // Verify draw-call discipline via LOD telemetry & zero shadow-casting character meshes
    const stats = crowd.getCharacterStats();
    expect(stats.activeTotal).toBe(crowd.getActiveCount());
    expect(stats.characterMeshes).toBeGreaterThan(0);
    expect(stats.characterMeshes).toBeLessThanOrEqual(620);

    let shadowCastingMeshes = 0;
    crowd.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.castShadow) {
        shadowCastingMeshes++;
      }
    });
    expect(shadowCastingMeshes).toBe(0);

    // Verify all 12 character archetypes are represented across the living crowd
    const spawnedArchetypes = new Set(
      crowd
        .getCitizens()
        .filter((c) => c.isHero && c.rig)
        .map((c) => c.rig!.appearance.archetype)
    );
    for (const arch of ALL_CHARACTER_ARCHETYPES) {
      expect(spawnedArchetypes.has(arch), `Missing archetype ${arch} in CrowdSystem`).toBe(true);
    }

    // Verify standing overlook figures have clean non-overlapping spacing (>= 0.25u apart)
    const overlookStandingIds = [
      'hero_overlook_supervisor',
      'hero_overlook_briefcase',
      'hero_overlook_coat',
      'hero_overlook_phone',
    ];
    const overlookStanding = overlookStandingIds.map(
      (id) => crowd.getCitizens().find((c) => c.id === id)!
    );
    for (let i = 0; i < overlookStanding.length; i++) {
      for (let j = i + 1; j < overlookStanding.length; j++) {
        const d = overlookStanding[i].position.distanceTo(overlookStanding[j].position);
        expect(d, `Overlook figures ${overlookStanding[i].id} & ${overlookStanding[j].id} too close`).toBeGreaterThanOrEqual(0.25);
      }
    }

    // Verify zero floating seated citizens on the east plaza (all cafe patrons seated on West Plaza Cafe patio!)
    for (const c of crowd.getCitizens()) {
      if (c.activity === 'seated_cafe') {
        expect(c.position.x).toBeLessThan(-2.8);
        expect(c.position.z).toBeCloseTo(-0.87, 1);
      }
    }

    crowd.dispose();
  });
});

describe('Phase 1B Procedural Human Figures — Geometry, Props, Animation & LOD', () => {
  it('generates valid sculpted geometry for all 12 archetypes within height bounds and grounded at y = 0', () => {
    const factory = new CharacterFactory();
    const rng = new SeededRandom(1204);

    for (const archetype of ALL_CHARACTER_ARCHETYPES) {
      const rig = factory.createArchetypeCharacter(archetype, rng);
      const { height } = rig.appearance;
      expect(height).toBeGreaterThanOrEqual(ANATOMY_CANON.heightMin);
      expect(height).toBeLessThanOrEqual(ANATOMY_CANON.heightMax);

      rig.root.updateMatrixWorld(true);
      assertNoNaNTransforms(rig.root);

      const box = new THREE.Box3().setFromObject(rig.lod0Group);
      expect(box.isEmpty()).toBe(false);
      // Flat shoe soles grounded cleanly at y = 0
      expect(box.min.y).toBeGreaterThanOrEqual(-0.015);
      expect(box.min.y).toBeLessThanOrEqual(0.015);
      // Total figure height matches appearance height (allowing slight headwear height for helmet/cap)
      expect(box.max.y).toBeGreaterThanOrEqual(height * 0.94);
      expect(box.max.y).toBeLessThanOrEqual(height * 1.14);
    }

    factory.dispose();
  });

  it('builds non-spherical anatomical sculpted heads with distinct proportions and > 200 vertices', () => {
    const factory = new CharacterFactory();
    const rng = new SeededRandom(8080);

    for (const archetype of ['business_commuter', 'woman_long_coat', 'elderly_commuter'] as const) {
      const rig = factory.createArchetypeCharacter(archetype, rng);
      rig.root.updateMatrixWorld(true);

      let headVertices = 0;
      const headBox = new THREE.Box3();
      rig.head.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const pos = obj.geometry.getAttribute('position');
          if (pos) headVertices += pos.count;
          headBox.expandByObject(obj);
        }
      });

      expect(headVertices).toBeGreaterThan(200);
      const size = new THREE.Vector3();
      headBox.getSize(size);
      // Head is non-zero and vertically taller than wide (anatomical cranium/jaw proportions)
      expect(size.x).toBeGreaterThan(0.02);
      expect(size.y).toBeGreaterThan(0.03);
      expect(size.z).toBeGreaterThan(0.02);
      expect(size.y).toBeGreaterThan(size.x * 1.05);
    }

    factory.dispose();
  });

  it('attaches all 12 accessories cleanly to valid rig anchor bones without NaN transforms', () => {
    const factory = new CharacterFactory();
    const rng = new SeededRandom(5511);

    for (const prop of ALL_PROP_TYPES) {
      const appearance = generateCharacterAppearance(rng, 'business_commuter', prop);
      const rig = factory.createHeroCharacter(appearance);
      assertNoNaNTransforms(rig.root);

      const box = new THREE.Box3().setFromObject(rig.lod0Group);
      expect(box.isEmpty()).toBe(false);

      if (prop === 'rolling_suitcase') {
        expect(rig.suitcaseGroup).not.toBeNull();
        expect(rig.suitcaseWheelL).not.toBeNull();
        expect(rig.suitcaseWheelR).not.toBeNull();
      }
    }

    factory.dispose();
  });

  it('articulates elbows, knees, neck, and rolling suitcase wheels cleanly across animation states', () => {
    const factory = new CharacterFactory();
    const rng = new SeededRandom(3141);

    const travelerApp = generateCharacterAppearance(
      rng,
      'rolling_luggage_traveler',
      'rolling_suitcase'
    );
    const rig = factory.createHeroCharacter(travelerApp);

    // 1. Walk gait: synchronized walkPhase + knee flexion + elbow flexion + wheel rotation
    const dPhase = computeWalkPhaseDelta(0.25, travelerApp.height, false);
    expect(dPhase).toBeCloseTo((0.25 / (0.88 * travelerApp.height)) * Math.PI * 2, 5);

    applyHeroAnimation(rig, {
      elapsedTime: 1.0,
      activity: 'walk',
      walkPhase: 0.75,
      speedRatio: 1.0,
      phaseOffset: 0,
      lookTargetYaw: 0.2,
      switchReaction: 0,
      distanceTraveled: 0.5,
    });
    assertNoNaNTransforms(rig.root);
    // Knees must flex positively (backward bend) and elbows negatively (forward flexion)
    expect(Math.max(rig.leftKnee.rotation.x, rig.rightKnee.rotation.x)).toBeGreaterThan(0.15);
    expect(rig.leftElbow.rotation.x).toBeLessThan(-0.1);
    if (rig.suitcaseWheelL && rig.suitcaseWheelR) {
      expect(rig.suitcaseWheelL.rotation.x).toBeGreaterThan(10);
      expect(rig.suitcaseWheelR.rotation.x).toBeGreaterThan(10);
    }

    // 2. Check watch: left elbow strongly flexed & left shoulder adducted INWARD (-Y) across chest
    applyHeroAnimation(rig, {
      elapsedTime: 2.0,
      activity: 'check_watch',
      walkPhase: 0,
      speedRatio: 0,
      phaseOffset: 0,
      lookTargetYaw: 0,
      switchReaction: 0,
    });
    expect(rig.leftElbow.rotation.x).toBeLessThan(-0.8);
    expect(rig.leftShoulder.rotation.y).toBeLessThan(-0.2);
    assertNoNaNTransforms(rig.root);

    // 3. Check phone: right elbow strongly flexed & right shoulder adducted INWARD (+Y) in front of chest
    applyHeroAnimation(rig, {
      elapsedTime: 2.5,
      activity: 'check_phone',
      walkPhase: 0,
      speedRatio: 0,
      phaseOffset: 0,
      lookTargetYaw: 0,
      switchReaction: 0,
    });
    expect(rig.rightElbow.rotation.x).toBeLessThan(-0.8);
    expect(rig.rightShoulder.rotation.y).toBeGreaterThan(0.2);
    assertNoNaNTransforms(rig.root);

    // 4. Seated bench: hips flexed forward (~-85 deg) & knees bent (~+85 deg) with grounded shoes
    applyHeroAnimation(rig, {
      elapsedTime: 3.0,
      activity: 'seated_bench',
      walkPhase: 0,
      speedRatio: 0,
      phaseOffset: 0,
      lookTargetYaw: 0.1,
      switchReaction: 0,
    });
    expect(rig.leftHip.rotation.x).toBeLessThan(-1.0);
    expect(rig.leftKnee.rotation.x).toBeGreaterThan(1.0);
    assertNoNaNTransforms(rig.root);
    const seatedBox = new THREE.Box3().setFromObject(rig.pelvis);
    expect(seatedBox.min.y).toBeGreaterThanOrEqual(-0.015);
    expect(seatedBox.min.y).toBeLessThanOrEqual(0.015);

    // 5. Work console: leaning forward with articulated elbows & switch reaction
    applyHeroAnimation(rig, {
      elapsedTime: 3.5,
      activity: 'work_console',
      walkPhase: 0,
      speedRatio: 0,
      phaseOffset: 0,
      lookTargetYaw: 0.2,
      switchReaction: 0.9,
    });
    expect(rig.torso.rotation.x).toBeGreaterThan(0.15);
    expect(rig.rightElbow.rotation.x).toBeLessThan(-0.6);
    assertNoNaNTransforms(rig.root);

    // 6. Idle contrapposto & LOD 1 fallback animation
    applyHeroAnimation(rig, {
      elapsedTime: 4.0,
      activity: 'idle',
      walkPhase: 0,
      speedRatio: 0,
      phaseOffset: 0,
      lookTargetYaw: 0,
      switchReaction: 0,
      standingPoseOverride: 'contrapposto_left',
    });
    expect(Math.abs(rig.pelvis.position.x)).toBeGreaterThan(0.001);
    expect(rig.rightKnee.rotation.x).toBeGreaterThan(rig.leftKnee.rotation.x);

    factory.setHeroLod(rig, 1);
    expect(rig.currentLod).toBe(1);
    expect(rig.lod0Group.visible).toBe(false);
    expect(rig.lod1Group.visible).toBe(true);

    applyHeroAnimation(rig, {
      elapsedTime: 4.5,
      activity: 'walk',
      walkPhase: 1.1,
      speedRatio: 1.0,
      phaseOffset: 0,
      lookTargetYaw: 0.2,
      switchReaction: 0,
    });
    expect(Math.abs(rig.lod1LeftHip.rotation.x)).toBeGreaterThan(0.15);
    assertNoNaNTransforms(rig.root);

    factory.dispose();
  });

  it('switches Hero LOD 0 <-> LOD 1 cleanly with distance hysteresis without breaking animation', () => {
    const scene = new THREE.Scene();
    const crowd = new CrowdSystem(909);
    crowd.init(scene);
    crowd.setQuality(QUALITY_PRESETS.high);

    const snap = makeSnapshot('rail_permitted', 0);
    const hero = crowd.getCitizens().find((c) => c.id === 'hero_overlook_briefcase')!;
    expect(hero?.rig).not.toBeNull();

    // Close camera (<= 7.2u): hero must be LOD 0
    const closeCam = hero.position.clone().add(new THREE.Vector3(0, 1.5, 3.0));
    crowd.updateLodForCamera(closeCam);
    expect(hero.rig!.currentLod).toBe(0);
    expect(hero.rig!.lod0Group.visible).toBe(true);
    expect(hero.rig!.lod1Group.visible).toBe(false);

    // Mid hysteresis band (7.9u, between 7.2u and 8.6u): must stay LOD 0!
    const midDist = (HERO_LOD0_ENTER_DIST + HERO_LOD1_ENTER_DIST) * 0.5;
    const midCam = hero.position.clone().add(new THREE.Vector3(0, 0, midDist));
    crowd.updateLodForCamera(midCam);
    expect(hero.rig!.currentLod).toBe(0);

    // Far camera (>= 8.6u): must drop to LOD 1
    const farCam = hero.position.clone().add(new THREE.Vector3(0, 2.0, 12.0));
    crowd.updateLodForCamera(farCam);
    expect(hero.rig!.currentLod).toBe(1);
    expect(hero.rig!.lod0Group.visible).toBe(false);
    expect(hero.rig!.lod1Group.visible).toBe(true);

    // Returning into mid hysteresis band (7.9u): must stay LOD 1 (no flickering!)
    crowd.updateLodForCamera(midCam);
    expect(hero.rig!.currentLod).toBe(1);

    // Step simulation while at far distance and verify LOD 1 updates cleanly & telemetry drops mesh count
    crowd.update(0.05, 0.05, snap, SCENARIO_CONFIGS.normal, farCam);
    const farStats = crowd.getCharacterStats();
    expect(farStats.lod1Count).toBeGreaterThan(0);

    // Bring camera back close (<= 7.2u): must restore LOD 0
    crowd.update(0.05, 0.1, snap, SCENARIO_CONFIGS.normal, closeCam);
    expect(hero.rig!.currentLod).toBe(0);
    expect(hero.rig!.lod0Group.visible).toBe(true);
    expect(hero.rig!.lod1Group.visible).toBe(false);

    const closeStats = crowd.getCharacterStats();
    expect(closeStats.lod0Count).toBeGreaterThan(0);

    crowd.dispose();
  });
});
