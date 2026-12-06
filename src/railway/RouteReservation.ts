import type { SwitchBranch } from '@/types/contracts';
import type { BlockManager } from '@/railway/BlockManager';
import type { SwitchController } from '@/railway/SwitchController';
import type { TrackGraph } from '@/railway/TrackGraph';

export interface TrainWaitRecord {
  readonly trainId: string;
  readonly blockedDuration: number;
  readonly blockingReason: string | null;
  readonly waitingOnTrainId: string | null;
  readonly waitingAtLocation: string | null;
}

export interface RouteGrantResult {
  readonly granted: boolean;
  readonly targetEdgeId: string | null;
  readonly targetBlockId: string | null;
  readonly reason: string;
  readonly blockingTrainId: string | null;
}

const DEADLOCK_PROLONGED_HOLD_SEC = 12.0;
const DEADLOCK_CYCLE_THRESHOLD_SEC = 3.0;

/**
 * Coordinates multi-resource route reservations across signal blocks and
 * turnout switches, enforcing strict mutual exclusion at diverging (`SW-1`,
 * `SW-3`) and converging (`SW-2`) junctions, plus circular-wait and
 * prolonged-hold deadlock detection.
 */
export class RouteReservation {
  private readonly graph: TrackGraph;
  private readonly blocks: BlockManager;
  private readonly switches: SwitchController;

  constructor(
    graph: TrackGraph,
    blocks: BlockManager,
    switches: SwitchController
  ) {
    this.graph = graph;
    this.blocks = blocks;
    this.switches = switches;
  }

  /**
   * Attempts to reserve the forward route from `currentEdgeId` into the next
   * edge/block for `trainId`, aligning and locking any intermediate switch.
   */
  requestNextSegmentRoute(
    trainId: string,
    currentEdgeId: string,
    desiredBranchBySwitch: ReadonlyMap<string, SwitchBranch>,
    simTime: number
  ): RouteGrantResult {
    const currentEdge = this.graph.getEdge(currentEdgeId);
    if (!currentEdge) {
      return {
        granted: false,
        targetEdgeId: null,
        targetBlockId: null,
        reason: `Unknown edge ${currentEdgeId}`,
        blockingTrainId: null,
      };
    }

    const toNodeId = currentEdge.def.toNodeId;
    const sw = this.graph.getSwitchAtNode(toNodeId);

    // Case 1: Diverging switch ahead (SW-1 or SW-3)
    if (sw && !sw.isConverging && sw.entryEdgeId === currentEdgeId) {
      const swState = this.switches.getState(sw.id);
      const swOwner = this.switches.getLockOwnerTrain(sw.id);
      const routeLockSig = this.switches.getRouteLockSignal(sw.id);

      // Determine chosen branch:
      // - If this train ALREADY owns/occupies the switch, stay on its locked branch
      //   (approach locking: queued manual throws wait until this train clears!)
      // - Else if route-locked by a signal, follow that locked branch
      // - Else if manual override is active on switch (e.g. user clicked SW-1), respect it
      // - Else use train scheduler's desired branch
      let chosenBranch: SwitchBranch =
        desiredBranchBySwitch.get(sw.id) ?? sw.defaultBranch;
      if (swOwner === trainId && swState) {
        chosenBranch = swState.branch;
      } else if (routeLockSig && swState) {
        chosenBranch = swState.branch;
      } else if (swState?.manualOverride) {
        chosenBranch = swState.targetBranch;
      }

      let targetEdgeId =
        chosenBranch === 'diverge' ? sw.divergeEdgeId : sw.mainEdgeId;
      let targetEdge = this.graph.getEdge(targetEdgeId);
      let targetBlockId = targetEdge?.def.blockId ?? null;

      // In maintenance mode, if chosen branch leads directly to a closed block
      // (or Loop B whose central hall is closed) and user hasn't route-locked it,
      // safely fall back to main Loop A.
      if (
        sw.id === 'SW-1' &&
        chosenBranch === 'diverge' &&
        !routeLockSig &&
        !swState?.manualOverride &&
        (this.blocks.isMaintenanceClosed('BLK_CENTRAL_HALL') ||
          (targetBlockId !== null && this.blocks.isMaintenanceClosed(targetBlockId)))
      ) {
        chosenBranch = 'main';
        targetEdgeId = sw.mainEdgeId;
        targetEdge = this.graph.getEdge(targetEdgeId);
        targetBlockId = targetEdge?.def.blockId ?? null;
      }

      if (!targetBlockId) {
        return {
          granted: false,
          targetEdgeId: null,
          targetBlockId: null,
          reason: `No target block for ${targetEdgeId}`,
          blockingTrainId: null,
        };
      }

      // Check block safety first
      const blockCheck = this.blocks.canEnterOrReserve(
        targetBlockId,
        trainId,
        currentEdgeId
      );
      if (!blockCheck.allowed) {
        return {
          granted: false,
          targetEdgeId,
          targetBlockId,
          reason: blockCheck.reason,
          blockingTrainId: blockCheck.blockingTrainId,
        };
      }

      // Also avoid entering Loop B approach if Silicon Central Hall is closed for maintenance
      if (
        sw.id === 'SW-1' &&
        chosenBranch === 'diverge' &&
        this.blocks.isMaintenanceClosed('BLK_CENTRAL_HALL')
      ) {
        return {
          granted: false,
          targetEdgeId,
          targetBlockId,
          reason: 'BLK_CENTRAL_HALL closed for maintenance',
          blockingTrainId: null,
        };
      }

      // Lock switch safely
      const locked = this.switches.lockForTrain(sw.id, trainId, chosenBranch);
      if (!locked) {
        const owner = this.switches.getLockOwnerTrain(sw.id);
        return {
          granted: false,
          targetEdgeId,
          targetBlockId,
          reason: `Switch ${sw.id} locked${owner ? ` by ${owner}` : ''}`,
          blockingTrainId: owner === trainId ? null : owner,
        };
      }

      // Reserve target block
      const reserved = this.blocks.reserveBlock(targetBlockId, trainId, currentEdgeId);
      if (!reserved) {
        this.switches.releaseTrainLock(sw.id, trainId);
        return {
          granted: false,
          targetEdgeId,
          targetBlockId,
          reason: `Could not reserve ${targetBlockId}`,
          blockingTrainId: this.blocks.getOccupant(targetBlockId) ?? this.blocks.getReserver(targetBlockId),
        };
      }

      return {
        granted: true,
        targetEdgeId,
        targetBlockId,
        reason: `Route reserved via ${sw.id} (${chosenBranch})`,
        blockingTrainId: null,
      };
    }

    // Case 2: Converging switch ahead (SW-2)
    if (
      sw &&
      sw.isConverging &&
      (currentEdgeId === sw.mainEdgeId || currentEdgeId === sw.divergeEdgeId)
    ) {
      const approachBranch: SwitchBranch =
        currentEdgeId === sw.mainEdgeId ? 'main' : 'diverge';
      const targetEdgeId = sw.entryEdgeId;
      const targetBlockId = this.graph.getEdge(targetEdgeId)?.def.blockId ?? null;

      if (!targetBlockId) {
        return {
          granted: false,
          targetEdgeId: null,
          targetBlockId: null,
          reason: `No target block for ${targetEdgeId}`,
          blockingTrainId: null,
        };
      }

      // If already holding lock + reservation, keep it!
      const swOwner = this.switches.getLockOwnerTrain(sw.id);
      const swState = this.switches.getState(sw.id);
      if (
        swOwner === trainId &&
        swState?.branch === approachBranch &&
        (this.blocks.getReserver(targetBlockId) === trainId ||
          this.blocks.getOccupant(targetBlockId) === trainId)
      ) {
        return {
          granted: true,
          targetEdgeId,
          targetBlockId,
          reason: `Converging route held via ${sw.id}`,
          blockingTrainId: null,
        };
      }

      // Register in fairness queue
      this.switches.registerConvergingApproach(sw.id, trainId, approachBranch, simTime);

      // Check block availability
      const blockCheck = this.blocks.canEnterOrReserve(
        targetBlockId,
        trainId,
        currentEdgeId
      );
      if (!blockCheck.allowed) {
        return {
          granted: false,
          targetEdgeId,
          targetBlockId,
          reason: blockCheck.reason,
          blockingTrainId: blockCheck.blockingTrainId,
        };
      }

      // Check if another train has higher fairness priority at SW-2
      const winner = this.switches.pickNextConvergingWinner(sw.id);
      if (winner && winner.trainId !== trainId) {
        return {
          granted: false,
          targetEdgeId,
          targetBlockId,
          reason: `Yielding at ${sw.id} to ${winner.trainId}`,
          blockingTrainId: winner.trainId,
        };
      }

      // Try locking SW-2 to our incoming branch
      const locked = this.switches.lockForTrain(sw.id, trainId, approachBranch);
      if (!locked) {
        const owner = this.switches.getLockOwnerTrain(sw.id);
        return {
          granted: false,
          targetEdgeId,
          targetBlockId,
          reason: `Switch ${sw.id} locked${owner ? ` by ${owner}` : ''}`,
          blockingTrainId: owner === trainId ? null : owner,
        };
      }

      const reserved = this.blocks.reserveBlock(targetBlockId, trainId, currentEdgeId);
      if (!reserved) {
        this.switches.releaseTrainLock(sw.id, trainId);
        return {
          granted: false,
          targetEdgeId,
          targetBlockId,
          reason: `Block ${targetBlockId} unavailable`,
          blockingTrainId: this.blocks.getOccupant(targetBlockId) ?? this.blocks.getReserver(targetBlockId),
        };
      }

      this.switches.recordConvergingGrant(sw.id, approachBranch, trainId);
      return {
        granted: true,
        targetEdgeId,
        targetBlockId,
        reason: `Converging route granted via ${sw.id} (${approachBranch})`,
        blockingTrainId: null,
      };
    }

    // Case 3: Standard single-successor edge transition
    const switchSnapshot = this.switches.getSnapshot();
    const nextEdgeId = this.graph.getNextEdge(currentEdgeId, switchSnapshot);
    if (!nextEdgeId) {
      return {
        granted: false,
        targetEdgeId: null,
        targetBlockId: null,
        reason: 'End of track (buffer stop)',
        blockingTrainId: null,
      };
    }

    const nextBlockId = this.graph.getEdge(nextEdgeId)?.def.blockId ?? null;
    if (!nextBlockId) {
      return {
        granted: true,
        targetEdgeId: nextEdgeId,
        targetBlockId: null,
        reason: 'Clear',
        blockingTrainId: null,
      };
    }

    const access = this.blocks.canEnterOrReserve(nextBlockId, trainId, currentEdgeId);
    if (!access.allowed) {
      return {
        granted: false,
        targetEdgeId: nextEdgeId,
        targetBlockId: nextBlockId,
        reason: access.reason,
        blockingTrainId: access.blockingTrainId,
      };
    }

    this.blocks.reserveBlock(nextBlockId, trainId, currentEdgeId);
    return {
      granted: true,
      targetEdgeId: nextEdgeId,
      targetBlockId: nextBlockId,
      reason: `Block ${nextBlockId} reserved`,
      blockingTrainId: null,
    };
  }

  /**
   * Reserves the reverse shunt route for `TRN-05` backing out of `E_SIDING_MAIN`
   * onto `E_A_WEST_SOUTH` through `SW-3`.
   */
  requestSidingExitRoute(trainId: string): RouteGrantResult {
    const targetEdgeId = 'E_A_WEST_SOUTH';
    const targetBlockId = 'BLK_WEST_CROSSING';

    const access = this.blocks.canEnterOrReserve(targetBlockId, trainId);
    if (!access.allowed) {
      return {
        granted: false,
        targetEdgeId,
        targetBlockId,
        reason: access.reason,
        blockingTrainId: access.blockingTrainId,
      };
    }

    const locked = this.switches.lockForTrain('SW-3', trainId, 'diverge');
    if (!locked) {
      const owner = this.switches.getLockOwnerTrain('SW-3');
      return {
        granted: false,
        targetEdgeId,
        targetBlockId,
        reason: `SW-3 locked${owner ? ` by ${owner}` : ''}`,
        blockingTrainId: owner === trainId ? null : owner,
      };
    }

    const reserved = this.blocks.reserveBlock(targetBlockId, trainId);
    if (!reserved) {
      this.switches.releaseTrainLock('SW-3', trainId);
      return {
        granted: false,
        targetEdgeId,
        targetBlockId,
        reason: `Block ${targetBlockId} busy`,
        blockingTrainId: this.blocks.getOccupant(targetBlockId) ?? this.blocks.getReserver(targetBlockId),
      };
    }

    return {
      granted: true,
      targetEdgeId,
      targetBlockId,
      reason: 'Siding exit route reserved via SW-3 (diverge)',
      blockingTrainId: null,
    };
  }

  /**
   * Analyzes the current wait-for graph and hold durations to detect both
   * circular-wait deadlocks and prolonged manual/signal holds (> 12s).
   */
  detectDeadlocksAndAlerts(
    waitRecords: readonly TrainWaitRecord[],
    operationalNotice: string | null
  ): string[] {
    const alerts: string[] = [];

    if (operationalNotice) {
      alerts.push(operationalNotice);
    }

    // Build wait-for map: trainId -> waitingOnTrainId
    const waitMap = new Map<string, TrainWaitRecord>();
    for (const rec of waitRecords) {
      waitMap.set(rec.trainId, rec);
    }

    // 1. Detect circular wait cycles
    const reportedCycleMembers = new Set<string>();
    for (const rec of waitRecords) {
      if (
        !rec.waitingOnTrainId ||
        rec.blockedDuration < DEADLOCK_CYCLE_THRESHOLD_SEC ||
        reportedCycleMembers.has(rec.trainId)
      ) {
        continue;
      }

      const path: string[] = [rec.trainId];
      const visited = new Set<string>([rec.trainId]);
      let cur = rec.waitingOnTrainId;

      while (cur && !visited.has(cur)) {
        visited.add(cur);
        path.push(cur);
        const nextRec = waitMap.get(cur);
        if (!nextRec || nextRec.blockedDuration < DEADLOCK_CYCLE_THRESHOLD_SEC) {
          cur = '';
          break;
        }
        cur = nextRec.waitingOnTrainId ?? '';
      }

      if (cur && visited.has(cur)) {
        const cycleStart = path.indexOf(cur);
        const cycle = path.slice(cycleStart);
        // A train waiting on itself is an interlocking fault, not a
        // multi-train circular wait. Prolonged-hold still reports at 12s.
        if (new Set(cycle).size < 2) {
          continue;
        }
        for (const id of cycle) reportedCycleMembers.add(id);
        alerts.push(
          `Deadlock detected: circular wait between ${cycle.join(' -> ')} -> ${cycle[0]} — release manual override or throw switch to clear`
        );
      }
    }

    // 2. Detect prolonged waits (> 12s) such as manual red holds or blocked junctions
    for (const rec of waitRecords) {
      if (rec.blockedDuration >= DEADLOCK_PROLONGED_HOLD_SEC && rec.blockingReason) {
        const secs = Math.floor(rec.blockedDuration);
        const loc = rec.waitingAtLocation ? ` at ${rec.waitingAtLocation}` : '';
        alerts.push(
          `Prolonged hold (${secs}s): ${rec.trainId} waiting${loc} (${rec.blockingReason})`
        );
      }
    }

    return alerts;
  }
}
