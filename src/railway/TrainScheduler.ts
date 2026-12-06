import type {
  StationDefinition,
  SwitchBranch,
  TrainConfig,
} from '@/types/contracts';
import type { ScenarioOperationalDirectives } from '@/scenarios/ScenarioManager';
import type { BlockManager } from '@/railway/BlockManager';
import type { TrackGraph } from '@/railway/TrackGraph';

export type FreightDutyPhase =
  | 'siding_idle'
  | 'siding_reversing_out'
  | 'siding_ready_forward'
  | 'mainline_hauling'
  | 'returning_to_siding';

export interface FreightScheduleState {
  phase: FreightDutyPhase;
  idleTimer: number;
  loopsCompleted: number;
  targetLoops: number;
  reversePauseTimer: number;
}

/**
 * Deterministic train route scheduler, station stop selector, dwell calculator,
 * and freight/maintenance duty coordinator for TRN-01..TRN-05.
 */
export class TrainScheduler {
  private readonly graph: TrackGraph;
  private readonly blocks: BlockManager;
  private freightState: FreightScheduleState = {
    phase: 'siding_idle',
    idleTimer: 0,
    loopsCompleted: 0,
    targetLoops: 1,
    reversePauseTimer: 0,
  };

  constructor(graph: TrackGraph, blocks: BlockManager) {
    this.graph = graph;
    this.blocks = blocks;
  }

  reset(): void {
    this.freightState = {
      phase: 'siding_idle',
      idleTimer: 0,
      loopsCompleted: 0,
      targetLoops: 1,
      reversePauseTimer: 0,
    };
  }

  getFreightState(): FreightScheduleState {
    return this.freightState;
  }

  /**
   * Computes desired switch branches for a train approaching diverging
   * turnouts (`SW-1`, `SW-3`) given the active scenario and maintenance state.
   */
  getDesiredSwitchBranches(
    config: TrainConfig,
    directives: ScenarioOperationalDirectives
  ): Map<string, SwitchBranch> {
    const desired = new Map<string, SwitchBranch>();

    // SW-3: Maintenance Siding Turnout
    if (config.serviceType === 'freight_maintenance') {
      if (this.freightState.phase === 'returning_to_siding') {
        desired.set('SW-3', 'diverge');
      } else {
        desired.set('SW-3', 'main');
      }
    } else {
      desired.set('SW-3', 'main');
    }

    // SW-1: Copper Junction Turnout (main = Loop A South Hero, diverge = Loop B Silicon Central)
    if (config.routeLoop === 'loop_b') {
      const centralClosed =
        this.blocks.isMaintenanceClosed('BLK_CENTRAL_HALL') ||
        directives.maintenanceClosedBlocks.includes('BLK_CENTRAL_HALL');
      desired.set('SW-1', centralClosed ? 'main' : 'diverge');
    } else {
      desired.set('SW-1', 'main');
    }

    return desired;
  }

  /**
   * Returns true if `train` is scheduled to stop at `station`.
   */
  shouldStopAtStation(
    config: TrainConfig,
    station: StationDefinition,
    lastDepartedStationId: string | null
  ): boolean {
    if (lastDepartedStationId === station.id) {
      return false;
    }
    return config.destinationStations.includes(station.id);
  }

  /**
   * Computes station dwell time scaled by active scenario multiplier.
   */
  computeDwellDuration(
    config: TrainConfig,
    station: StationDefinition,
    directives: ScenarioOperationalDirectives
  ): number {
    const base =
      config.serviceType === 'freight_maintenance'
        ? Math.min(station.defaultDwellSeconds, 3.2)
        : station.defaultDwellSeconds;
    return Math.max(1.8, base * directives.config.dwellMultiplier);
  }

  /**
   * Finds the next scheduled station ahead for HUD/telemetry display.
   */
  findNextStationId(
    config: TrainConfig,
    currentEdgeId: string,
    distanceOnEdge: number,
    lastDepartedStationId: string | null,
    directives: ScenarioOperationalDirectives
  ): string | null {
    if (config.serviceType === 'freight_maintenance' && this.freightState.phase === 'siding_idle') {
      return null;
    }

    const desired = this.getDesiredSwitchBranches(config, directives);
    let edgeId: string | null = currentEdgeId;

    for (let step = 0; step < 10 && edgeId; step++) {
      const stn = this.graph.getStationOnEdge(edgeId);
      if (stn && config.destinationStations.includes(stn.id)) {
        const edgeLen = this.graph.getEdgeLength(edgeId);
        const stopDist = stn.stopFraction * edgeLen;
        if (step > 0 || (stopDist >= distanceOnEdge - 0.1 && lastDepartedStationId !== stn.id)) {
          return stn.id;
        }
      }

      // Advance along scheduled route
      const edge = this.graph.getEdge(edgeId);
      if (!edge) break;
      const sw = this.graph.getSwitchAtNode(edge.def.toNodeId);
      if (sw && !sw.isConverging && sw.entryEdgeId === edgeId) {
        const branch = desired.get(sw.id) ?? sw.defaultBranch;
        edgeId = branch === 'diverge' ? sw.divergeEdgeId : sw.mainEdgeId;
      } else if (sw && sw.isConverging) {
        edgeId = sw.entryEdgeId;
      } else {
        const out = this.graph.getOutgoingEdges(edge.def.toNodeId);
        edgeId = out[0] ?? null;
      }
    }

    return config.destinationStations[0] ?? null;
  }

  /**
   * Updates Copper Freight 05 (`TRN-05`) dispatch phase based on active scenario.
   */
  updateFreightSchedule(
    dt: number,
    directives: ScenarioOperationalDirectives,
    currentEdgeId: string
  ): void {
    const fs = this.freightState;

    if (fs.phase === 'siding_idle') {
      fs.idleTimer += dt;
      if (directives.freightActive) {
        // Workload scenario: dispatch onto main loop promptly
        if (fs.idleTimer >= 1.5) {
          fs.phase = 'siding_reversing_out';
          fs.idleTimer = 0;
          fs.loopsCompleted = 0;
          fs.targetLoops = 999; // continuous hauling during workload
        }
      } else if (
        directives.freightDispatchIntervalSec !== null &&
        fs.idleTimer >= directives.freightDispatchIntervalSec
      ) {
        // Normal scenario: periodic 1-loop copper delivery run
        fs.phase = 'siding_reversing_out';
        fs.idleTimer = 0;
        fs.loopsCompleted = 0;
        fs.targetLoops = 1;
      }
      return;
    }

    if (fs.phase === 'mainline_hauling') {
      // If scenario switched to maintenance/night/quiet, return cleanly to siding
      if (
        directives.scenario === 'maintenance' ||
        directives.scenario === 'night' ||
        directives.scenario === 'quiet'
      ) {
        fs.phase = 'returning_to_siding';
      } else if (!directives.freightActive && fs.loopsCompleted >= fs.targetLoops) {
        fs.phase = 'returning_to_siding';
      }
    }

    // If returning to siding and we're already back on E_SIDING_MAIN, handled by simulation stop
    if (fs.phase === 'returning_to_siding' && currentEdgeId === 'E_SIDING_MAIN') {
      // Simulation will complete stop and call notifyFreightStabled()
    }
  }

  notifyFreightClearedSidingToMainline(): void {
    if (this.freightState.phase === 'siding_reversing_out') {
      this.freightState.phase = 'siding_ready_forward';
      this.freightState.reversePauseTimer = 0.65;
    }
  }

  notifyFreightStartedMainline(): void {
    this.freightState.phase = 'mainline_hauling';
    this.freightState.reversePauseTimer = 0;
  }

  notifyFreightCompletedLoop(): void {
    if (this.freightState.phase === 'mainline_hauling') {
      this.freightState.loopsCompleted++;
    }
  }

  notifyFreightStabled(): void {
    this.freightState.phase = 'siding_idle';
    this.freightState.idleTimer = 0;
    this.freightState.loopsCompleted = 0;
    this.freightState.reversePauseTimer = 0;
  }

  /**
   * Computes deterministic passenger load adjustment at a station.
   */
  computePassengerExchange(
    currentLoad: number,
    capacity: number,
    crowdDensity: number,
    seedStep: number
  ): number {
    if (capacity <= 0) return 0;
    const wave = 0.5 + 0.5 * Math.sin(seedStep * 1.6180339);
    const targetRatio = Math.min(0.96, Math.max(0.15, crowdDensity * (0.55 + 0.4 * wave)));
    const targetLoad = Math.round(capacity * targetRatio);
    return Math.round(currentLoad * 0.35 + targetLoad * 0.65);
  }
}
