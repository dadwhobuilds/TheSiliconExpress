import * as THREE from 'three';
import type {
  CarPose,
  ISimulationEngine,
  QuatTuple,
  ScenarioId,
  SignalControlMode,
  SignalState,
  SimulationSnapshot,
  SwitchBranch,
  SwitchState,
  TrackSample,
  TrainBehavioralState,
  TrainConfig,
  TrainSnapshot,
  Vec3Tuple,
} from '@/types/contracts';
import {
  CROSSINGS,
  INITIAL_TRAINS,
  SWITCHES,
} from '@/core/WorldLayout';
import { BlockManager } from '@/railway/BlockManager';
import {
  RouteReservation,
  type TrainWaitRecord,
} from '@/railway/RouteReservation';
import {
  SignalController,
  type CrossingTrainProximity,
} from '@/railway/SignalController';
import { SwitchController } from '@/railway/SwitchController';
import { TrackGraph } from '@/railway/TrackGraph';
import { TrainScheduler } from '@/railway/TrainScheduler';
import {
  ScenarioManager,
  type ScenarioOperationalDirectives,
} from '@/scenarios/ScenarioManager';

interface MutableTrain {
  readonly config: TrainConfig;
  readonly totalLength: number;
  readonly passengerCapacity: number;
  state: TrainBehavioralState;
  edgeId: string;
  distanceOnEdge: number;
  totalDistanceTraveled: number;
  speed: number;
  targetSpeed: number;
  direction: 1 | -1;
  doorOpenAmount: number;
  passengerLoad: number;
  nextStationId: string | null;
  currentStationId: string | null;
  lastDepartedStationId: string | null;
  dwellRemaining: number;
  dwellTotal: number;
  blockingReason: string | null;
  waitingOnTrainId: string | null;
  waitingAtLocation: string | null;
  blockedDuration: number;
  manualHold: boolean;
  /** Traversed edges oldest -> newest, always ending with current `edgeId`. */
  edgeHistory: string[];
  occupiedBlockIds: Set<string>;
  cars: CarPose[];
  stationStopCounter: number;
}

interface StopConstraint {
  readonly distance: number;
  readonly reason: string;
  readonly kind: 'signal' | 'crossing' | 'block' | 'station' | 'hold';
  readonly blockingTrainId: string | null;
  readonly location: string | null;
}

const FIXED_STEP = 1 / 60;
const MAX_ACCUM_DT = 0.1;
const LOOKAHEAD_DISTANCE = 9.0;
const SWITCH_CONFLICT_RADIUS = 1.35;
const CROSSING_APPROACH_RADIUS = 5.8;
const CROSSING_CLEARANCE_HALF_EXTRA = 0.45;
const DOOR_OPEN_SPEED = 1.35;

/**
 * Deterministic fixed-step railway simulation engine for PROJECT: SILICON EXPRESS.
 *
 * Manages all 5 trains (TRN-01..TRN-04 passenger + TRN-05 Copper Freight),
 * exact CatmullRomCurve3 arc-length multi-car bogie articulation, mutually
 * exclusive signal blocks, switch conflict locking, interactive safety-gated
 * signals, 8-state pedestrian level crossings, scenario modes, and deadlock detection.
 */
export class TrainSimulation implements ISimulationEngine {
  private readonly graph = new TrackGraph();
  private readonly blocks = new BlockManager();
  private readonly switches = new SwitchController();
  private readonly routes = new RouteReservation(this.graph, this.blocks, this.switches);
  private readonly signals = new SignalController(this.graph, this.blocks, this.switches);
  private readonly scenarios = new ScenarioManager('normal');
  private readonly scheduler = new TrainScheduler(this.graph, this.blocks);

  private readonly trains = new Map<string, MutableTrain>();
  private readonly trainOrder: string[] = [];

  private simTime = 0;
  private accumulator = 0;
  private timeScale = 1.0;
  private paused = false;
  private initialized = false;
  private activeAlerts: string[] = [];
  private cachedSnapshot: SimulationSnapshot | null = null;

  // Reusable math temporaries for zero-GC pose computation
  private readonly tmpFront = new THREE.Vector3();
  private readonly tmpRear = new THREE.Vector3();
  private readonly tmpCenter = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRawUp = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();

  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.buildInitialState();
  }

  reset(): void {
    this.initialized = true;
    this.buildInitialState();
  }

  dispose(): void {
    this.trains.clear();
    this.trainOrder.length = 0;
    this.activeAlerts = [];
    this.cachedSnapshot = null;
    this.initialized = false;
  }

  private buildInitialState(): void {
    this.simTime = 0;
    this.accumulator = 0;
    this.activeAlerts = [];

    this.blocks.reset();
    this.switches.reset();
    this.signals.reset();
    this.scheduler.reset();
    this.trains.clear();
    this.trainOrder.length = 0;

    const directives = this.scenarios.getDirectives();
    this.applyScenarioMaintenanceLocks(directives);

    for (const cfg of INITIAL_TRAINS) {
      const totalLength =
        cfg.carCount * cfg.carLength +
        Math.max(0, cfg.carCount - 1) * cfg.couplingGap;
      const edgeHistory = this.buildInitialEdgeHistory(cfg.initialEdgeId);
      const isFreight = cfg.serviceType === 'freight_maintenance';
      const passengerCapacity = isFreight ? 0 : cfg.carCount * 36;
      const initialLoad = isFreight
        ? 0
        : Math.round(passengerCapacity * directives.config.crowdDensity * 0.72);

      // Check if train spawns right at a station (e.g., TRN-03 at Silicon Central)
      const stnOnEdge = this.graph.getStationOnEdge(cfg.initialEdgeId);
      const edgeLen = this.graph.getEdgeLength(cfg.initialEdgeId);
      const atStationAtSpawn =
        !isFreight &&
        stnOnEdge !== undefined &&
        cfg.destinationStations.includes(stnOnEdge.id) &&
        Math.abs(cfg.initialDistance - stnOnEdge.stopFraction * edgeLen) < 0.2;

      const train: MutableTrain = {
        config: cfg,
        totalLength,
        passengerCapacity,
        state: isFreight
          ? 'maintenance_idle'
          : atStationAtSpawn
            ? 'boarding'
            : 'accelerating',
        edgeId: cfg.initialEdgeId,
        distanceOnEdge: cfg.initialDistance,
        totalDistanceTraveled: 0,
        speed: isFreight || atStationAtSpawn ? 0 : cfg.maxSpeed * 0.45,
        targetSpeed: isFreight || atStationAtSpawn ? 0 : cfg.maxSpeed,
        direction: 1,
        doorOpenAmount: atStationAtSpawn ? 1.0 : 0.0,
        passengerLoad: initialLoad,
        nextStationId: null,
        currentStationId: atStationAtSpawn && stnOnEdge ? stnOnEdge.id : null,
        lastDepartedStationId: null,
        dwellRemaining: atStationAtSpawn ? 2.4 : 0,
        dwellTotal: atStationAtSpawn ? 2.4 : 0,
        blockingReason: null,
        waitingOnTrainId: null,
        waitingAtLocation: null,
        blockedDuration: 0,
        manualHold: false,
        edgeHistory,
        occupiedBlockIds: new Set<string>(),
        cars: [],
        stationStopCounter: 0,
      };

      train.nextStationId = this.scheduler.findNextStationId(
        cfg,
        train.edgeId,
        train.distanceOnEdge,
        train.lastDepartedStationId,
        directives
      );

      this.trains.set(cfg.id, train);
      this.trainOrder.push(cfg.id);
    }

    this.recomputeOccupancyAndSwitches();
    this.signals.evaluateAllSignals();
    this.recomputeAllCarPoses(directives);
    this.cachedSnapshot = this.buildSnapshot();
  }

  private buildInitialEdgeHistory(startEdgeId: string): string[] {
    const chain: string[] = [startEdgeId];
    let cur = startEdgeId;
    for (let i = 0; i < 4; i++) {
      const prev = this.graph.getPreviousEdge(cur);
      if (!prev || chain.includes(prev)) break;
      chain.unshift(prev);
      cur = prev;
    }
    return chain;
  }

  // -------------------------------------------------------------------------
  // Public Control API (ISimulationEngine)
  // -------------------------------------------------------------------------

  update(dt: number): void {
    if (!this.initialized) {
      this.init();
    }
    if (this.paused || dt <= 0) {
      return;
    }

    const clampedDt = Math.min(dt, MAX_ACCUM_DT);
    this.accumulator += clampedDt;

    let steps = 0;
    while (this.accumulator >= FIXED_STEP - 1e-9 && steps < 12) {
      this.stepFixed(FIXED_STEP);
      this.accumulator = Math.max(0, this.accumulator - FIXED_STEP);
      steps++;
    }

    // If a tiny dt < FIXED_STEP was passed in a test, still keep snapshot fresh
    if (steps === 0 && !this.cachedSnapshot) {
      this.cachedSnapshot = this.buildSnapshot();
    }
  }

  getSnapshot(): SimulationSnapshot {
    if (!this.initialized) {
      this.init();
    }
    if (!this.cachedSnapshot) {
      this.cachedSnapshot = this.buildSnapshot();
    }
    return this.cachedSnapshot;
  }

  setScenario(scenario: ScenarioId): void {
    if (!this.initialized) {
      this.init();
    }
    const directives = this.scenarios.setScenario(scenario);
    this.applyScenarioMaintenanceLocks(directives);
    this.signals.evaluateAllSignals();
    this.recomputeAllCarPoses(directives);
    this.cachedSnapshot = this.buildSnapshot();
  }

  setTimeScale(scale: number): void {
    this.timeScale = Math.max(0.1, Math.min(4.0, scale));
    this.cachedSnapshot = this.buildSnapshot();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.cachedSnapshot = this.buildSnapshot();
  }

  toggleSignalOverride(signalId: string): SignalState | null {
    if (!this.initialized) this.init();
    const res = this.signals.toggleSignalOverride(signalId);
    this.cachedSnapshot = this.buildSnapshot();
    return res;
  }

  setSignalMode(signalId: string, mode: SignalControlMode): SignalState | null {
    if (!this.initialized) this.init();
    const res = this.signals.setSignalMode(signalId, mode);
    this.cachedSnapshot = this.buildSnapshot();
    return res;
  }

  toggleSwitch(switchId: string): SwitchState | null {
    if (!this.initialized) this.init();
    const res = this.switches.toggleManual(switchId);
    this.signals.evaluateAllSignals();
    this.cachedSnapshot = this.buildSnapshot();
    return res;
  }

  setSwitchBranch(switchId: string, branch: SwitchBranch): SwitchState | null {
    if (!this.initialized) this.init();
    const res = this.switches.requestBranch(switchId, branch, true);
    this.signals.evaluateAllSignals();
    this.cachedSnapshot = this.buildSnapshot();
    return res;
  }

  requestPedestrianCrossing(crossingId: string, pedestrianCount = 4): boolean {
    if (!this.initialized) this.init();
    const accepted = this.signals.requestPedestrianCrossing(crossingId, pedestrianCount);
    this.cachedSnapshot = this.buildSnapshot();
    return accepted;
  }

  reportCrossingPedestrianCounts(
    crossingId: string,
    waitingCount: number,
    crossingCount: number
  ): void {
    if (!this.initialized) this.init();
    this.signals.reportCrossingPedestrianCounts(crossingId, waitingCount, crossingCount);
    this.signals.evaluateAllSignals();
    this.cachedSnapshot = this.buildSnapshot();
  }

  toggleTrainHold(trainId: string): boolean {
    if (!this.initialized) this.init();
    const train = this.trains.get(trainId);
    if (!train) return false;
    train.manualHold = !train.manualHold;
    if (!train.manualHold && train.blockingReason === 'Manual train hold') {
      train.blockingReason = null;
      train.blockedDuration = 0;
    }
    this.cachedSnapshot = this.buildSnapshot();
    return train.manualHold;
  }

  getTrackEdgeLength(edgeId: string): number {
    return this.graph.getEdgeLength(edgeId);
  }

  sampleTrackEdge(edgeId: string, distance: number): TrackSample | null {
    return this.graph.sampleEdge(edgeId, distance);
  }

  // -------------------------------------------------------------------------
  // Fixed-Step Simulation Tick
  // -------------------------------------------------------------------------

  private stepFixed(dt: number): void {
    this.simTime += dt;
    const directives = this.scenarios.getDirectives();

    // 1. Apply scenario maintenance closures safely (only lock once unoccupied)
    this.applyScenarioMaintenanceLocks(directives);

    // 2. Update occupancy & switch conflict zones from current train positions
    this.recomputeOccupancyAndSwitches();

    // 3. Update switch blade animations & execute queued throws once free
    this.switches.update(dt);

    // 4. Compute train proximity to every pedestrian crossing & advance 8-state machines
    const proximity = this.computeCrossingProximity();
    this.signals.updateCrossings(
      dt,
      this.simTime,
      proximity,
      directives.crossingMinWalkSec
    );

    // 5. Evaluate all 10 signal aspects with safety gating
    this.signals.evaluateAllSignals();

    // 6. Update TRN-05 freight dispatch schedule
    const freight = this.trains.get('TRN-05');
    if (freight) {
      this.scheduler.updateFreightSchedule(dt, directives, freight.edgeId);
    }

    // 7. Advance every train deterministically (kinematics, braking, boarding, routing)
    const waitRecords: TrainWaitRecord[] = [];
    for (const trainId of this.trainOrder) {
      const train = this.trains.get(trainId);
      if (!train) continue;

      if (train.config.serviceType === 'freight_maintenance') {
        this.stepFreightTrain(train, dt, directives);
      } else {
        this.stepPassengerTrain(train, dt, directives);
      }

      waitRecords.push({
        trainId: train.config.id,
        blockedDuration: train.blockedDuration,
        blockingReason: train.blockingReason,
        waitingOnTrainId: train.waitingOnTrainId,
        waitingAtLocation: train.waitingAtLocation,
      });
    }

    // 8. Recompute occupancy, signals, alerts, and articulated car poses post-move
    this.recomputeOccupancyAndSwitches();
    this.signals.evaluateAllSignals();
    this.activeAlerts = this.routes.detectDeadlocksAndAlerts(
      waitRecords,
      directives.operationalNotice
    );
    this.recomputeAllCarPoses(directives);
    this.cachedSnapshot = this.buildSnapshot();
  }

  private applyScenarioMaintenanceLocks(
    directives: ScenarioOperationalDirectives
  ): void {
    const desiredClosed = new Set(directives.maintenanceClosedBlocks);
    for (const edge of this.graph.getAllEdges()) {
      const blockId = edge.def.blockId;
      if (desiredClosed.has(blockId)) {
        // Only engage maintenance closure once block is clear (or keep closed)
        if (!this.blocks.isOccupied(blockId)) {
          this.blocks.setMaintenanceClosed(blockId, true);
        }
      } else {
        this.blocks.setMaintenanceClosed(blockId, false);
      }
    }
  }

  private recomputeOccupancyAndSwitches(): void {
    const trainToBlocks = new Map<string, Set<string>>();
    const switchToTrain = new Map<string, string>();

    for (const trainId of this.trainOrder) {
      const train = this.trains.get(trainId);
      if (!train) continue;

      const blockSet = new Set<string>();
      const freightPhase = this.scheduler.getFreightState().phase;
      const isStabledInSiding =
        train.config.serviceType === 'freight_maintenance' &&
        train.edgeId === 'E_SIDING_MAIN' &&
        (train.state === 'maintenance_idle' ||
          (freightPhase === 'siding_reversing_out' &&
            train.distanceOnEdge >= 2.75 &&
            train.speed < 0.01));

      if (isStabledInSiding) {
        blockSet.add('BLK_MAINT_SIDING');
      } else {
        const spannedEdges = this.graph.getEdgesSpannedByTrain(
          train.edgeId,
          train.distanceOnEdge,
          train.totalLength,
          train.edgeHistory
        );

        for (const eId of spannedEdges) {
          const blk = this.blocks.getBlockIdForEdge(eId);
          if (blk) blockSet.add(blk);
        }

        // Check physical occupancy of every switch conflict zone
        for (const sw of SWITCHES) {
          if (this.isTrainInSwitchConflictZone(train, sw.id, spannedEdges)) {
            if (!switchToTrain.has(sw.id)) {
              switchToTrain.set(sw.id, train.config.id);
            }
          }
        }
      }

      train.occupiedBlockIds = blockSet;
      trainToBlocks.set(train.config.id, blockSet);
    }

    this.blocks.updateOccupancy(trainToBlocks);
    this.switches.updatePhysicalOccupancy(switchToTrain);
  }

  private isTrainInSwitchConflictZone(
    train: MutableTrain,
    switchId: string,
    spannedEdges: readonly string[]
  ): boolean {
    const sw = this.graph.getSwitchById(switchId);
    if (!sw) return false;

    const relevant = [sw.entryEdgeId, sw.mainEdgeId, sw.divergeEdgeId];
    let touchesCount = 0;
    for (const eId of relevant) {
      if (spannedEdges.includes(eId)) touchesCount++;
    }

    // Train physically spans across the switch node (e.g. front on outgoing, tail on entry)
    if (touchesCount >= 2) return true;
    if (touchesCount === 0) return false;

    // Check head proximity to switch node along the single touched edge
    const edge = this.graph.getEdge(train.edgeId);
    if (!edge) return false;
    const headDist = train.distanceOnEdge;
    const tailDist = headDist - train.totalLength;

    if (edge.def.toNodeId === sw.nodeId) {
      // Switch is at the end (length) of head's edge
      const distToNode = edge.length - headDist;
      if (distToNode <= SWITCH_CONFLICT_RADIUS) return true;
    }

    if (edge.def.fromNodeId === sw.nodeId) {
      // Switch is at the start (0) of head's edge — check if tail hasn't cleared node + radius
      if (tailDist <= SWITCH_CONFLICT_RADIUS) return true;
    }

    return false;
  }

  private computeCrossingProximity(): Map<string, CrossingTrainProximity> {
    const result = new Map<string, CrossingTrainProximity>();
    const switchSnapshot = this.switches.getSnapshot();

    for (const cr of CROSSINGS) {
      const crEdgeLen = this.graph.getEdgeLength(cr.edgeId);
      const crCenter = cr.distanceFraction * crEdgeLen;
      const zoneStart = crCenter - cr.width * 0.5 - CROSSING_CLEARANCE_HALF_EXTRA;
      const zoneEnd = crCenter + cr.width * 0.5 + CROSSING_CLEARANCE_HALF_EXTRA;

      let closestTrainId: string | null = null;
      let closestDist = Infinity;
      let occupyingOrCommitted = false;

      for (const trainId of this.trainOrder) {
        const train = this.trains.get(trainId);
        if (!train || train.state === 'maintenance_idle') continue;

        // 1. Check if train's body physically overlaps the crossing zone
        const spanned = this.graph.getEdgesSpannedByTrain(
          train.edgeId,
          train.distanceOnEdge,
          train.totalLength,
          train.edgeHistory
        );

        if (spanned.includes(cr.edgeId)) {
          // Compute head/tail interval projected onto cr.edgeId
          const interval = this.getTrainIntervalOnEdge(train, cr.edgeId);
          if (interval && interval.end >= zoneStart && interval.start <= zoneEnd) {
            occupyingOrCommitted = true;
            closestTrainId = train.config.id;
            closestDist = 0;
            continue;
          }
        }

        // 2. Check forward approach distance to crossing stop line
        if (train.direction === 1) {
          const distToCenter = this.graph.distanceAheadTo(
            train.edgeId,
            train.distanceOnEdge,
            cr.edgeId,
            crCenter,
            CROSSING_APPROACH_RADIUS,
            switchSnapshot
          );
          if (distToCenter !== null && distToCenter < closestDist) {
            closestDist = distToCenter;
            closestTrainId = train.config.id;

            // If moving train is already past its emergency braking point before zoneStart,
            // treat it as committed so gates never open in front of it!
            const stopDist = Math.max(0, distToCenter - (crCenter - zoneStart));
            const minBrake =
              (train.speed * train.speed) / (2 * train.config.emergencyDeceleration);
            if (train.speed > 0.15 && stopDist < minBrake + 0.1) {
              occupyingOrCommitted = true;
            }
          }
        }
      }

      result.set(cr.id, {
        approachingTrainId: closestTrainId,
        trainOccupyingOrCommitted: occupyingOrCommitted,
      });
    }

    return result;
  }

  /**
   * Computes `[start, end]` distance interval occupied by `train` on `targetEdgeId`,
   * or `null` if the train does not touch `targetEdgeId`.
   */
  private getTrainIntervalOnEdge(
    train: MutableTrain,
    targetEdgeId: string
  ): { start: number; end: number } | null {
    if (train.edgeId === targetEdgeId) {
      return {
        start: Math.max(0, train.distanceOnEdge - train.totalLength),
        end: train.distanceOnEdge,
      };
    }

    let remaining = train.totalLength - train.distanceOnEdge;
    let curEdgeId = train.edgeId;
    let histIdx = train.edgeHistory.lastIndexOf(train.edgeId);

    for (let i = 0; i < 8 && remaining > 1e-4; i++) {
      let preferredPrev: string | undefined;
      if (histIdx > 0) {
        histIdx--;
        preferredPrev = train.edgeHistory[histIdx];
      }
      const prevId = this.graph.getPreviousEdge(curEdgeId, preferredPrev);
      if (!prevId) break;
      const prevLen = this.graph.getEdgeLength(prevId);
      if (prevId === targetEdgeId) {
        return {
          start: Math.max(0, prevLen - remaining),
          end: prevLen,
        };
      }
      remaining -= prevLen;
      curEdgeId = prevId;
    }

    return null;
  }

  // -------------------------------------------------------------------------
  // Passenger & Freight Kinematics
  // -------------------------------------------------------------------------

  private stepFreightTrain(
    train: MutableTrain,
    dt: number,
    directives: ScenarioOperationalDirectives
  ): void {
    const fs = this.scheduler.getFreightState();

    // Idle cleanly on maintenance siding
    if (fs.phase === 'siding_idle') {
      train.speed = 0;
      train.targetSpeed = 0;
      train.direction = 1;
      train.state = 'maintenance_idle';
      train.doorOpenAmount = 0;
      train.blockingReason = null;
      train.waitingOnTrainId = null;
      train.waitingAtLocation = null;
      train.blockedDuration = 0;
      return;
    }

    // Phase 1: Reversing out of E_SIDING_MAIN onto E_A_WEST_SOUTH via SW-3
    if (fs.phase === 'siding_reversing_out') {
      train.direction = -1;
      train.doorOpenAmount = 0;

      if (train.manualHold) {
        train.speed = Math.max(0, train.speed - train.config.deceleration * dt);
        train.state = 'waiting_signal';
        train.blockingReason = 'Manual train hold';
        train.blockedDuration += dt;
        return;
      }

      if (train.edgeId === 'E_SIDING_MAIN') {
        const grant = this.routes.requestSidingExitRoute(train.config.id);
        if (!grant.granted) {
          train.speed = Math.max(0, train.speed - train.config.deceleration * dt);
          train.targetSpeed = 0;
          train.state = 'waiting_signal';
          train.blockingReason = grant.reason;
          train.waitingOnTrainId = grant.blockingTrainId;
          train.waitingAtLocation = 'SW-3';
          train.blockedDuration += dt;
          return;
        }
      }

      train.blockingReason = null;
      train.waitingOnTrainId = null;
      train.waitingAtLocation = null;
      train.blockedDuration = 0;

      const shuntSpeed = 1.15 * directives.config.trainSpeedMultiplier;
      const westSouthLen = this.graph.getEdgeLength('E_A_WEST_SOUTH');
      // Reverse far enough behind N_SW3 to completely clear SW-3's physical conflict zone
      const targetStopOnWestSouth = Math.max(
        2.0,
        westSouthLen - (SWITCH_CONFLICT_RADIUS + 0.25)
      );

      const distRemaining =
        train.edgeId === 'E_SIDING_MAIN'
          ? train.distanceOnEdge + (westSouthLen - targetStopOnWestSouth)
          : Math.max(0, train.distanceOnEdge - targetStopOnWestSouth);

      const brakeSpeed = Math.sqrt(
        Math.max(0, 2 * train.config.deceleration * distRemaining)
      );
      train.targetSpeed = Math.min(shuntSpeed, brakeSpeed);

      if (train.speed < train.targetSpeed) {
        train.speed = Math.min(
          train.targetSpeed,
          train.speed + train.config.acceleration * dt
        );
      } else {
        train.speed = Math.max(
          train.targetSpeed,
          train.speed - train.config.deceleration * dt
        );
      }

      train.state = train.speed > 0.05 ? 'cruising' : 'waiting_signal';

      const stepDist = train.speed * dt;
      train.distanceOnEdge -= stepDist;
      train.totalDistanceTraveled += stepDist;

      if (train.edgeId === 'E_SIDING_MAIN' && train.distanceOnEdge <= 0) {
        const overflow = -train.distanceOnEdge;
        train.edgeId = 'E_A_WEST_SOUTH';
        train.distanceOnEdge = Math.max(0, westSouthLen - overflow);
        train.edgeHistory = this.buildInitialEdgeHistory('E_A_WEST_SOUTH');
      }

      if (
        train.edgeId === 'E_A_WEST_SOUTH' &&
        train.distanceOnEdge <= targetStopOnWestSouth + 0.04
      ) {
        train.distanceOnEdge = targetStopOnWestSouth;
        train.speed = 0;
        train.targetSpeed = 0;
        this.switches.releaseTrainLock('SW-3', train.config.id);
        this.scheduler.notifyFreightClearedSidingToMainline();
      }
      return;
    }

    // Phase 2: Brief cab-reversal pause on E_A_WEST_SOUTH before heading forward
    if (fs.phase === 'siding_ready_forward') {
      train.speed = 0;
      train.targetSpeed = 0;
      train.direction = 1;
      train.state = 'departing';
      fs.reversePauseTimer -= dt;
      if (fs.reversePauseTimer <= 0) {
        this.scheduler.notifyFreightStartedMainline();
      }
      return;
    }

    // Phase 3 & 4: Hauling on Loop A or returning into E_SIDING_MAIN
    if (train.edgeId === 'E_SIDING_MAIN' && fs.phase === 'returning_to_siding') {
      const sidingLen = this.graph.getEdgeLength('E_SIDING_MAIN');
      const parkDist = Math.max(2.6, sidingLen - 0.15);
      const distToPark = Math.max(0, parkDist - train.distanceOnEdge);
      const brakeSpeed = Math.sqrt(
        Math.max(0, 2 * train.config.deceleration * distToPark)
      );
      train.targetSpeed = Math.min(1.0, brakeSpeed);

      if (train.speed < train.targetSpeed) {
        train.speed = Math.min(
          train.targetSpeed,
          train.speed + train.config.acceleration * dt
        );
      } else {
        train.speed = Math.max(
          train.targetSpeed,
          train.speed - train.config.deceleration * dt
        );
      }

      const stepDist = train.speed * dt;
      train.distanceOnEdge = Math.min(parkDist, train.distanceOnEdge + stepDist);
      train.totalDistanceTraveled += stepDist;
      train.state = 'docking';

      if (distToPark <= 0.05 && train.speed <= 0.1) {
        train.distanceOnEdge = parkDist;
        train.speed = 0;
        train.targetSpeed = 0;
        train.state = 'maintenance_idle';
        this.switches.releaseAllLocksForTrain(train.config.id);
        this.blocks.releaseReservationsForTrain(train.config.id);
        this.scheduler.notifyFreightStabled();
      }
      return;
    }

    // Standard forward mainline movement (shares exact safety + braking pipeline!)
    this.stepPassengerTrain(train, dt, directives);
  }

  private stepPassengerTrain(
    train: MutableTrain,
    dt: number,
    directives: ScenarioOperationalDirectives
  ): void {
    train.direction = 1;

    // 1. Handle active station boarding dwell
    if (train.state === 'boarding') {
      train.speed = 0;
      train.targetSpeed = 0;
      train.blockingReason = null;
      train.waitingOnTrainId = null;
      train.waitingAtLocation = null;
      train.blockedDuration = 0;

      if (train.manualHold) {
        train.doorOpenAmount = Math.min(1, train.doorOpenAmount + DOOR_OPEN_SPEED * dt);
        train.blockingReason = 'Manual train hold';
        return;
      }

      train.dwellRemaining = Math.max(0, train.dwellRemaining - dt);

      // Smoothly slide doors open during early dwell, close cleanly in final 0.9s
      if (train.dwellRemaining > 0.9) {
        train.doorOpenAmount = Math.min(1, train.doorOpenAmount + DOOR_OPEN_SPEED * dt);
      } else {
        train.doorOpenAmount = Math.max(0, train.doorOpenAmount - DOOR_OPEN_SPEED * dt);
      }

      if (train.dwellRemaining <= 0 && train.doorOpenAmount <= 0.01) {
        train.doorOpenAmount = 0;
        train.lastDepartedStationId = train.currentStationId;
        train.currentStationId = null;
        train.stationStopCounter++;
        train.passengerLoad = this.scheduler.computePassengerExchange(
          train.passengerLoad,
          train.passengerCapacity,
          directives.config.crowdDensity,
          train.stationStopCounter + train.config.id.charCodeAt(train.config.id.length - 1)
        );
        train.state = 'departing';
        train.nextStationId = this.scheduler.findNextStationId(
          train.config,
          train.edgeId,
          train.distanceOnEdge,
          train.lastDepartedStationId,
          directives
        );
      }
      return;
    }

    // Ensure doors are smoothly closed when moving
    if (train.doorOpenAmount > 0) {
      train.doorOpenAmount = Math.max(0, train.doorOpenAmount - DOOR_OPEN_SPEED * dt);
    }

    const curEdge = this.graph.getEdge(train.edgeId);
    if (!curEdge) return;

    const desiredBranches = this.scheduler.getDesiredSwitchBranches(
      train.config,
      directives
    );
    const switchSnapshot = this.switches.getSnapshot();

    // Base cruise speed limited by train capability, track edge limit, and scenario
    let cruiseLimit =
      Math.min(train.config.maxSpeed, curEdge.def.speedLimit) *
      directives.config.trainSpeedMultiplier;

    const constraints: StopConstraint[] = [];

    // Constraint A: Manual train hold
    if (train.manualHold) {
      constraints.push({
        distance: 0,
        reason: 'Manual train hold',
        kind: 'hold',
        blockingTrainId: null,
        location: train.edgeId,
      });
    }

    // Gather edges ahead within lookahead window
    const edgesAhead = this.graph.getEdgesAhead(
      train.edgeId,
      train.distanceOnEdge,
      LOOKAHEAD_DISTANCE,
      switchSnapshot
    );

    // Look ahead for upcoming edge speed limits
    if (edgesAhead.length >= 2) {
      const nextCompiled = this.graph.getEdge(edgesAhead[1].edgeId);
      if (nextCompiled) {
        const nextLimit =
          Math.min(train.config.maxSpeed, nextCompiled.def.speedLimit) *
          directives.config.trainSpeedMultiplier;
        if (nextLimit < cruiseLimit && edgesAhead[1].startDist <= 3.0) {
          const safeApproach = Math.sqrt(
            Math.max(
              nextLimit * nextLimit,
              nextLimit * nextLimit +
                2 * train.config.deceleration * Math.max(0, edgesAhead[1].startDist)
            )
          );
          cruiseLimit = Math.min(cruiseLimit, safeApproach);
        }
      }
    }

    // Constraint B: Scheduled station stops along lookahead
    let approachingStationDist: number | null = null;
    let approachingStationId: string | null = null;
    for (const seg of edgesAhead) {
      const stn = this.graph.getStationOnEdge(seg.edgeId);
      if (
        stn &&
        this.scheduler.shouldStopAtStation(
          train.config,
          stn,
          train.lastDepartedStationId
        )
      ) {
        const stopDistOnSeg = stn.stopFraction * seg.length;
        const distAhead = seg.startDist + stopDistOnSeg;
        if (distAhead >= -0.05 && distAhead <= LOOKAHEAD_DISTANCE) {
          approachingStationDist = Math.max(0, distAhead);
          approachingStationId = stn.id;
          constraints.push({
            distance: approachingStationDist,
            reason: `Approaching ${stn.name}`,
            kind: 'station',
            blockingTrainId: null,
            location: stn.id,
          });
          break;
        }
      }
    }

    // Constraint C: Forward signals along lookahead
    for (const seg of edgesAhead) {
      const sigs = this.signals.getSignalsOnEdge(seg.edgeId);
      for (const sigDef of sigs) {
        if (sigDef.isDwarf) continue;
        const sigDistOnSeg = sigDef.distanceFraction * seg.length;
        const stopPoint = Math.max(0.05, sigDistOnSeg - 0.18);
        const distAhead = seg.startDist + stopPoint;

        // Ignore signals already behind train's nose
        if (distAhead < -0.04) continue;
        if (distAhead > LOOKAHEAD_DISTANCE) continue;

        const passCheck = this.signals.canTrainPassSignal(sigDef.id, train.config.id);
        if (!passCheck.allowed) {
          constraints.push({
            distance: Math.max(0, distAhead),
            reason: passCheck.reason,
            kind: 'signal',
            blockingTrainId: passCheck.blockingTrainId,
            location: sigDef.id,
          });
        } else {
          const sigState = this.signals.getSignalState(sigDef.id);
          if (sigState?.aspect === 'amber' && distAhead <= 5.5) {
            cruiseLimit = Math.min(cruiseLimit, cruiseLimit * 0.68);
          }
        }
      }
    }

    // Constraint D: Pedestrian crossings along lookahead
    for (const seg of edgesAhead) {
      const crs = this.graph.getCrossingsOnEdge(seg.edgeId);
      for (const crDef of crs) {
        const crCenter = crDef.distanceFraction * seg.length;
        const stopLine = Math.max(0.05, crCenter - crDef.width * 0.5 - 0.34);
        const distAhead = seg.startDist + stopLine;

        if (distAhead < -0.04 || distAhead > LOOKAHEAD_DISTANCE) continue;

        if (!this.signals.isCrossingSafeForRail(crDef.id)) {
          const crState = this.signals.getCrossingState(crDef.id);
          constraints.push({
            distance: Math.max(0, distAhead),
            reason: `Crossing ${crDef.id} active (${crState?.state ?? 'active'})`,
            kind: 'crossing',
            blockingTrainId: null,
            location: crDef.id,
          });
        }
      }
    }

    // Constraint E: Next edge / block / junction reservation ahead
    const distToEdgeEnd = Math.max(0, curEdge.length - train.distanceOnEdge);
    const brakingDistNow =
      (train.speed * train.speed) / (2 * train.config.deceleration);
    const reserveLookahead = Math.max(brakingDistNow + 2.0, 3.5);

    if (distToEdgeEnd <= reserveLookahead) {
      const grant = this.routes.requestNextSegmentRoute(
        train.config.id,
        train.edgeId,
        desiredBranches,
        this.simTime
      );
      if (!grant.granted) {
        // Stop short of a switch node so this train cannot enter the conflict
        // zone before the route is granted. The previous 0.2 hold let trains
        // occupy SW-2 (radius 1.35) and then fail to throw it under themselves.
        const switchAhead = this.graph.getSwitchAtNode(curEdge.def.toNodeId);
        const holdShort = switchAhead
          ? SWITCH_CONFLICT_RADIUS + 0.15
          : 0.2;
        constraints.push({
          distance: Math.max(0, distToEdgeEnd - holdShort),
          reason: grant.reason,
          kind: 'block',
          blockingTrainId: grant.blockingTrainId,
          location: grant.targetBlockId ?? train.edgeId,
        });
      }
    }

    // Pick the tightest (lowest safe speed) constraint
    let effectiveTargetSpeed = cruiseLimit;
    let activeConstraint: StopConstraint | null = null;
    const comfortDecel = train.config.deceleration * 0.92;

    for (const c of constraints) {
      const safeV =
        c.distance <= 0.03
          ? 0
          : Math.sqrt(Math.max(0, 2 * comfortDecel * Math.max(0, c.distance - 0.02)));
      if (safeV < effectiveTargetSpeed) {
        effectiveTargetSpeed = safeV;
        activeConstraint = c;
      }
    }

    // Determine acceleration or braking rate
    train.targetSpeed = effectiveTargetSpeed;
    if (train.speed < effectiveTargetSpeed) {
      train.speed = Math.min(
        effectiveTargetSpeed,
        train.speed + train.config.acceleration * dt
      );
    } else if (train.speed > effectiveTargetSpeed) {
      // Escalate smoothly toward emergency deceleration ONLY if a sudden hazard
      // requires stronger braking than standard service deceleration
      let decelRate = train.config.deceleration;
      if (activeConstraint && activeConstraint.kind !== 'station') {
        const neededDecel =
          activeConstraint.distance > 0.05
            ? (train.speed * train.speed) / (2 * activeConstraint.distance)
            : train.config.emergencyDeceleration;
        if (neededDecel > decelRate) {
          decelRate = Math.min(train.config.emergencyDeceleration, neededDecel * 1.15);
        }
      }
      train.speed = Math.max(effectiveTargetSpeed, train.speed - decelRate * dt);
    }

    // Prevent overshooting a hard non-station stop point (signal/crossing/block)
    let stepDist = train.speed * dt;
    if (
      activeConstraint &&
      activeConstraint.kind !== 'station' &&
      activeConstraint.distance <= stepDist + 0.02 &&
      activeConstraint.distance >= 0
    ) {
      stepDist = Math.min(stepDist, Math.max(0, activeConstraint.distance));
      if (activeConstraint.distance <= 0.04) {
        train.speed = 0;
        stepDist = 0;
      }
    }

    // Check station arrival & transition into boarding
    if (
      approachingStationId !== null &&
      approachingStationDist !== null &&
      (approachingStationDist <= 0.06 || stepDist >= approachingStationDist) &&
      train.speed <= 0.45 &&
      (!activeConstraint || activeConstraint.kind === 'station')
    ) {
      const stn = this.graph.getStationById(approachingStationId);
      if (stn) {
        // Only dock once on the station's edge
        if (train.edgeId === stn.edgeId) {
          const stopDist = stn.stopFraction * curEdge.length;
          const delta = Math.max(0, stopDist - train.distanceOnEdge);
          train.distanceOnEdge = stopDist;
          train.totalDistanceTraveled += delta;
          train.speed = 0;
          train.targetSpeed = 0;
          train.state = 'boarding';
          train.currentStationId = stn.id;
          const dwell = this.scheduler.computeDwellDuration(
            train.config,
            stn,
            directives
          );
          train.dwellRemaining = dwell;
          train.dwellTotal = dwell;
          train.blockingReason = null;
          train.waitingOnTrainId = null;
          train.waitingAtLocation = null;
          train.blockedDuration = 0;
          return;
        }
      }
    }

    // Advance position along edge & handle edge transitions safely
    train.distanceOnEdge += stepDist;
    train.totalDistanceTraveled += stepDist;

    while (train.distanceOnEdge > this.graph.getEdgeLength(train.edgeId)) {
      const oldEdgeId = train.edgeId;
      const oldLen = this.graph.getEdgeLength(oldEdgeId);
      const overflow = train.distanceOnEdge - oldLen;

      // Double-check route reservation before crossing edge boundary!
      const grant = this.routes.requestNextSegmentRoute(
        train.config.id,
        oldEdgeId,
        desiredBranches,
        this.simTime
      );
      if (!grant.granted || !grant.targetEdgeId) {
        // Hard safety fence: NEVER enter an unreserved or occupied block!
        train.distanceOnEdge = Math.max(0, oldLen - 0.02);
        train.speed = 0;
        train.targetSpeed = 0;
        activeConstraint = {
          distance: 0,
          reason: grant.reason,
          kind: 'block',
          blockingTrainId: grant.blockingTrainId,
          location: grant.targetBlockId ?? oldEdgeId,
        };
        break;
      }

      // Transition cleanly onto granted next edge
      train.edgeId = grant.targetEdgeId;
      train.distanceOnEdge = overflow;
      train.edgeHistory.push(train.edgeId);
      if (train.edgeHistory.length > 10) {
        train.edgeHistory.shift();
      }

      // Clear departed station memory after leaving the station's edge
      const oldStn = this.graph.getStationOnEdge(oldEdgeId);
      if (oldStn && train.lastDepartedStationId === oldStn.id) {
        train.lastDepartedStationId = null;
      }

      // Track copper freight completed main loops
      if (
        train.config.serviceType === 'freight_maintenance' &&
        oldEdgeId === 'E_A_NORTH_MAIN'
      ) {
        this.scheduler.notifyFreightCompletedLoop();
      }

      // Release reservations/locks for switches we've moved past
      const keepBlocks = new Set<string>(train.occupiedBlockIds);
      const newBlk = this.blocks.getBlockIdForEdge(train.edgeId);
      if (newBlk) keepBlocks.add(newBlk);
      this.blocks.releaseReservationsForTrain(train.config.id, keepBlocks);

      // Unregister converging queue if we just cleared SW-2
      if (oldEdgeId === 'E_A_SE_CURVE' || oldEdgeId === 'E_B_EAST_MERGE') {
        this.switches.unregisterConvergingApproach('SW-2', train.config.id);
      }
      this.switches.releaseAllLocksForTrain(train.config.id);

      train.nextStationId = this.scheduler.findNextStationId(
        train.config,
        train.edgeId,
        train.distanceOnEdge,
        train.lastDepartedStationId,
        directives
      );
    }

    // Update behavioral state & blocked wait telemetry
    this.updateTrainBehavioralState(train, activeConstraint, cruiseLimit, dt);
  }

  private updateTrainBehavioralState(
    train: MutableTrain,
    activeConstraint: StopConstraint | null,
    cruiseLimit: number,
    dt: number
  ): void {
    const isStopped = train.speed < 0.04;

    if (activeConstraint && activeConstraint.kind !== 'station') {
      train.blockingReason = activeConstraint.reason;
      train.waitingOnTrainId = activeConstraint.blockingTrainId;
      train.waitingAtLocation = activeConstraint.location;

      if (isStopped) {
        train.blockedDuration += dt;
        if (activeConstraint.kind === 'crossing') {
          train.state = 'waiting_crossing';
        } else {
          train.state = 'waiting_signal';
        }
      } else {
        train.blockedDuration = Math.max(0, train.blockedDuration - dt * 0.5);
        if (activeConstraint.kind === 'crossing') {
          train.state = 'approaching_crossing';
        } else {
          train.state = 'approaching_signal';
        }
      }
      return;
    }

    // Not blocked by any external safety hazard
    train.blockingReason = null;
    train.waitingOnTrainId = null;
    train.waitingAtLocation = null;
    train.blockedDuration = 0;

    if (activeConstraint && activeConstraint.kind === 'station') {
      train.state = activeConstraint.distance < 1.0 ? 'docking' : 'approaching_station';
      return;
    }

    if (train.speed < cruiseLimit * 0.85) {
      train.state = train.state === 'departing' && train.speed < 0.6 ? 'departing' : 'accelerating';
    } else {
      train.state = 'cruising';
    }
  }

  // -------------------------------------------------------------------------
  // Multi-Car Articulated Pose Calculation
  // -------------------------------------------------------------------------

  private recomputeAllCarPoses(directives: ScenarioOperationalDirectives): void {
    const switchSnapshot = this.switches.getSnapshot();
    const interiorMult = directives.config.interiorLightMultiplier;
    const headlightBase = directives.headlightBase;

    for (const trainId of this.trainOrder) {
      const train = this.trains.get(trainId);
      if (!train) continue;

      const cfg = train.config;
      const isFreight = cfg.serviceType === 'freight_maintenance';
      const isIdle = train.state === 'maintenance_idle';
      const isReversing = train.direction === -1;
      const halfBogie = cfg.bogieSpacing * 0.5;
      const pitch = cfg.carLength + cfg.couplingGap;

      const cars: CarPose[] = [];

      for (let i = 0; i < cfg.carCount; i++) {
        const isLead = i === 0;
        const isTail = i === cfg.carCount - 1;
        const centerOffset = cfg.carLength * 0.5 + i * pitch;

        const frontSample = this.graph.sampleAlongChain(
          train.edgeId,
          train.distanceOnEdge,
          -(centerOffset - halfBogie),
          train.edgeHistory,
          switchSnapshot
        );
        const rearSample = this.graph.sampleAlongChain(
          train.edgeId,
          train.distanceOnEdge,
          -(centerOffset + halfBogie),
          train.edgeHistory,
          switchSnapshot
        );

        if (!frontSample || !rearSample) continue;

        this.tmpFront.copy(frontSample.position);
        this.tmpRear.copy(rearSample.position);
        this.tmpCenter.addVectors(this.tmpFront, this.tmpRear).multiplyScalar(0.5);

        this.tmpForward.subVectors(this.tmpFront, this.tmpRear);
        if (this.tmpForward.lengthSq() > 1e-8) {
          this.tmpForward.normalize();
        } else {
          this.tmpForward.copy(frontSample.tangent).normalize();
        }

        this.tmpRawUp.addVectors(frontSample.up, rearSample.up);
        if (this.tmpRawUp.lengthSq() > 1e-8) {
          this.tmpRawUp.normalize();
        } else {
          this.tmpRawUp.set(0, 1, 0);
        }

        // Right-handed orthonormal basis: +Z = forward, +Y = up, +X = up × forward
        this.tmpRight.crossVectors(this.tmpRawUp, this.tmpForward);
        if (this.tmpRight.lengthSq() < 1e-8) {
          this.tmpRight.set(1, 0, 0);
        } else {
          this.tmpRight.normalize();
        }
        this.tmpUp.crossVectors(this.tmpForward, this.tmpRight).normalize();

        this.tmpMat.makeBasis(this.tmpRight, this.tmpUp, this.tmpForward);
        this.tmpQuat.setFromRotationMatrix(this.tmpMat);

        const interiorLightIntensity = isFreight
          ? isLead
            ? Number((0.45 * interiorMult).toFixed(3))
            : 0
          : Number(
              ((0.78 + train.doorOpenAmount * 0.14) * interiorMult).toFixed(3)
            );

        const headlightIntensity = isLead
          ? isIdle
            ? 0.25
            : isReversing
              ? 0.35
              : headlightBase
          : isTail && isReversing
            ? headlightBase * 0.85
            : 0;

        const taillightIntensity = isTail
          ? isIdle
            ? 0.35
            : isReversing
              ? 0.2
              : 0.9
          : isLead && isReversing
            ? 0.85
            : 0;

        cars.push({
          carIndex: i,
          isLead,
          isTail,
          position: this.toVec3Tuple(this.tmpCenter),
          tangent: this.toVec3Tuple(this.tmpForward),
          up: this.toVec3Tuple(this.tmpUp),
          quaternion: this.toQuatTuple(this.tmpQuat),
          bogieFrontPos: this.toVec3Tuple(this.tmpFront),
          bogieRearPos: this.toVec3Tuple(this.tmpRear),
          bogieFrontTangent: this.toVec3Tuple(frontSample.tangent),
          bogieRearTangent: this.toVec3Tuple(rearSample.tangent),
          doorOpenAmount: isFreight ? 0 : Number(train.doorOpenAmount.toFixed(4)),
          interiorLightIntensity,
          headlightIntensity: Number(headlightIntensity.toFixed(3)),
          taillightIntensity: Number(taillightIntensity.toFixed(3)),
        });
      }

      train.cars = cars;
    }
  }

  private toVec3Tuple(v: THREE.Vector3): Vec3Tuple {
    return [v.x, v.y, v.z];
  }

  private toQuatTuple(q: THREE.Quaternion): QuatTuple {
    return [q.x, q.y, q.z, q.w];
  }

  // -------------------------------------------------------------------------
  // Snapshot Builder
  // -------------------------------------------------------------------------

  private buildSnapshot(): SimulationSnapshot {
    const trainSnapshots: TrainSnapshot[] = [];
    for (const trainId of this.trainOrder) {
      const t = this.trains.get(trainId);
      if (!t) continue;
      const currentBlockId =
        this.blocks.getBlockIdForEdge(t.edgeId) ?? 'BLK_UNKNOWN';
      trainSnapshots.push({
        id: t.config.id,
        name: t.config.name,
        serviceType: t.config.serviceType,
        state: t.state,
        edgeId: t.edgeId,
        distanceOnEdge: Number(t.distanceOnEdge.toFixed(4)),
        totalDistanceTraveled: Number(t.totalDistanceTraveled.toFixed(4)),
        speed: Number(t.speed.toFixed(4)),
        targetSpeed: Number(t.targetSpeed.toFixed(4)),
        maxSpeed: t.config.maxSpeed,
        direction: t.direction,
        doorOpenAmount: Number(t.doorOpenAmount.toFixed(4)),
        passengerLoad: t.passengerLoad,
        passengerCapacity: t.passengerCapacity,
        nextStationId: t.nextStationId,
        currentStationId: t.currentStationId,
        dwellRemaining: Number(t.dwellRemaining.toFixed(3)),
        blockingReason: t.blockingReason,
        currentBlockId,
        cars: t.cars,
      });
    }

    return {
      simTime: Number(this.simTime.toFixed(4)),
      timeScale: this.timeScale,
      paused: this.paused,
      scenario: this.scenarios.getScenario(),
      trains: trainSnapshots,
      signals: this.signals.getSignalsSnapshot(),
      switches: this.switches.getSnapshot(),
      crossings: this.signals.getCrossingsSnapshot(),
      blocks: this.blocks.getSnapshot(),
      activeAlerts: [...this.activeAlerts],
    };
  }
}
