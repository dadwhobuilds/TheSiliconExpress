import type { SwitchBranch, SwitchDefinition, SwitchState } from '@/types/contracts';
import { SWITCHES } from '@/core/WorldLayout';

interface MutableSwitchState {
  readonly def: SwitchDefinition;
  branch: SwitchBranch;
  targetBranch: SwitchBranch;
  bladePosition: number;
  lockedByTrainId: string | null;
  physicallyOccupiedByTrainId: string | null;
  routeLockedBySignalId: string | null;
  routeLockedBranch: SwitchBranch | null;
  manualOverride: boolean;
  pendingBranch: SwitchBranch | null;
  pendingManual: boolean;
}

interface ConvergingWaiter {
  trainId: string;
  branch: SwitchBranch;
  queuedAtSimTime: number;
}

const BLADE_ANIMATION_SPEED = 2.6; // full throw in ~0.38s

/**
 * Controls all track switches (`SW-1`, `SW-2`, `SW-3`), enforcing conflict-zone
 * locking, pending switch queuing while occupied, blade visual animation, signal
 * route locking, and deterministic fair arbitration at converging junctions.
 */
export class SwitchController {
  private readonly switches = new Map<string, MutableSwitchState>();
  private readonly convergingQueues = new Map<string, Map<string, ConvergingWaiter>>();
  private readonly lastGrantedBranch = new Map<string, SwitchBranch>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.switches.clear();
    this.convergingQueues.clear();
    this.lastGrantedBranch.clear();

    for (const def of SWITCHES) {
      const initialBlade = def.defaultBranch === 'diverge' ? 1 : 0;
      this.switches.set(def.id, {
        def,
        branch: def.defaultBranch,
        targetBranch: def.defaultBranch,
        bladePosition: initialBlade,
        lockedByTrainId: null,
        physicallyOccupiedByTrainId: null,
        routeLockedBySignalId: null,
        routeLockedBranch: null,
        manualOverride: false,
        pendingBranch: null,
        pendingManual: false,
      });

      if (def.isConverging) {
        this.convergingQueues.set(def.id, new Map());
        this.lastGrantedBranch.set(def.id, 'diverge'); // first tie goes to main
      }
    }
  }

  getDefinition(switchId: string): SwitchDefinition | undefined {
    return this.switches.get(switchId)?.def;
  }

  getState(switchId: string): SwitchState | null {
    const sw = this.switches.get(switchId);
    if (!sw) return null;
    return this.toSnapshot(sw);
  }

  isLocked(switchId: string): boolean {
    const sw = this.switches.get(switchId);
    if (!sw) return false;
    return (
      sw.physicallyOccupiedByTrainId !== null ||
      sw.lockedByTrainId !== null ||
      sw.routeLockedBySignalId !== null
    );
  }

  getLockOwnerTrain(switchId: string): string | null {
    const sw = this.switches.get(switchId);
    if (!sw) return null;
    return sw.physicallyOccupiedByTrainId ?? sw.lockedByTrainId;
  }

  getRouteLockSignal(switchId: string): string | null {
    return this.switches.get(switchId)?.routeLockedBySignalId ?? null;
  }

  hasPendingChange(switchId: string): boolean {
    return (this.switches.get(switchId)?.pendingBranch ?? null) !== null;
  }

  isManualOverride(switchId: string): boolean {
    return this.switches.get(switchId)?.manualOverride ?? false;
  }

  /**
   * Updates which trains currently physically occupy each switch conflict zone.
   */
  updatePhysicalOccupancy(switchToTrain: ReadonlyMap<string, string>): void {
    for (const sw of this.switches.values()) {
      sw.physicallyOccupiedByTrainId = switchToTrain.get(sw.def.id) ?? null;
    }
  }

  /**
   * Reserves/locks a switch for an approaching train. Fails if another train
   * physically occupies or locks the switch, or if a signal route-lock forces
   * a conflicting branch.
   */
  lockForTrain(switchId: string, trainId: string, desiredBranch: SwitchBranch): boolean {
    const sw = this.switches.get(switchId);
    if (!sw) return false;

    if (sw.physicallyOccupiedByTrainId !== null && sw.physicallyOccupiedByTrainId !== trainId) {
      return false;
    }

    if (sw.lockedByTrainId !== null && sw.lockedByTrainId !== trainId) {
      return false;
    }

    if (sw.routeLockedBySignalId !== null && sw.routeLockedBranch !== null) {
      if (sw.routeLockedBranch !== desiredBranch) {
        return false;
      }
    }

    if (sw.branch !== desiredBranch) {
      // Never throw under a *different* train in the conflict zone.
      // If this train is the only occupant, the 1.35 radius is conservative
      // (approach, not the frog). Allow alignment so a slightly overshot
      // approach cannot self-deadlock (waiting on itself).
      if (
        sw.physicallyOccupiedByTrainId !== null &&
        sw.physicallyOccupiedByTrainId !== trainId
      ) {
        return false;
      }
      sw.branch = desiredBranch;
      sw.targetBranch = desiredBranch;
    }

    sw.lockedByTrainId = trainId;
    return true;
  }

  /**
   * Releases a train's reservation lock on a switch (physical occupancy is
   * tracked separately so the switch remains protected until tail clears).
   */
  releaseTrainLock(switchId: string, trainId: string): void {
    const sw = this.switches.get(switchId);
    if (sw && sw.lockedByTrainId === trainId) {
      sw.lockedByTrainId = null;
    }
  }

  releaseAllLocksForTrain(trainId: string, keepSwitchIds?: ReadonlySet<string>): void {
    for (const sw of this.switches.values()) {
      if (sw.lockedByTrainId === trainId && !keepSwitchIds?.has(sw.def.id)) {
        sw.lockedByTrainId = null;
      }
    }
  }

  /**
   * Locks a switch to a specific branch on behalf of a `route_locked` signal.
   * If currently occupied by a train on a different branch, queues safely.
   */
  setSignalRouteLock(switchId: string, signalId: string, branch: SwitchBranch): boolean {
    const sw = this.switches.get(switchId);
    if (!sw) return false;

    if (sw.routeLockedBySignalId !== null && sw.routeLockedBySignalId !== signalId) {
      return false;
    }

    const busyByTrain =
      sw.physicallyOccupiedByTrainId !== null || sw.lockedByTrainId !== null;
    if (busyByTrain && sw.branch !== branch) {
      // Queue safe switch throw once train clears
      sw.pendingBranch = branch;
      sw.pendingManual = true;
      sw.targetBranch = branch;
      return false;
    }

    sw.branch = branch;
    sw.targetBranch = branch;
    sw.routeLockedBySignalId = signalId;
    sw.routeLockedBranch = branch;
    sw.pendingBranch = null;
    return true;
  }

  clearSignalRouteLock(signalId: string): void {
    for (const sw of this.switches.values()) {
      if (sw.routeLockedBySignalId === signalId) {
        sw.routeLockedBySignalId = null;
        sw.routeLockedBranch = null;
      }
    }
  }

  /**
   * User or system request to switch branch.
   * NEVER throws while the switch is physically occupied, locked by a train,
   * or route-locked by a signal — instead queues `pendingBranch` until safe!
   */
  requestBranch(
    switchId: string,
    branch: SwitchBranch,
    isManual: boolean
  ): SwitchState | null {
    const sw = this.switches.get(switchId);
    if (!sw) return null;

    if (sw.routeLockedBySignalId !== null && sw.routeLockedBranch !== branch) {
      // Respect signal route lock; queue pending manual request
      sw.targetBranch = branch;
      sw.pendingBranch = branch;
      sw.pendingManual = isManual;
      return this.toSnapshot(sw);
    }

    const occupiedOrLocked =
      sw.physicallyOccupiedByTrainId !== null || sw.lockedByTrainId !== null;

    if (occupiedOrLocked) {
      if (sw.branch !== branch) {
        sw.targetBranch = branch;
        sw.pendingBranch = branch;
        sw.pendingManual = isManual;
      }
      if (isManual) {
        sw.manualOverride = true;
      }
      return this.toSnapshot(sw);
    }

    sw.branch = branch;
    sw.targetBranch = branch;
    sw.pendingBranch = null;
    sw.pendingManual = false;
    if (isManual) {
      sw.manualOverride = true;
    }
    return this.toSnapshot(sw);
  }

  toggleManual(switchId: string): SwitchState | null {
    const sw = this.switches.get(switchId);
    if (!sw) return null;
    const referenceBranch = sw.pendingBranch ?? sw.branch;
    const nextBranch: SwitchBranch = referenceBranch === 'main' ? 'diverge' : 'main';
    return this.requestBranch(switchId, nextBranch, true);
  }

  clearManualOverride(switchId: string): void {
    const sw = this.switches.get(switchId);
    if (sw) {
      sw.manualOverride = false;
    }
  }

  // -------------------------------------------------------------------------
  // Converging Junction Fairness Arbiter (SW-2)
  // -------------------------------------------------------------------------

  registerConvergingApproach(
    switchId: string,
    trainId: string,
    branch: SwitchBranch,
    simTime: number
  ): void {
    const queue = this.convergingQueues.get(switchId);
    if (!queue) return;
    if (!queue.has(trainId)) {
      queue.set(trainId, { trainId, branch, queuedAtSimTime: simTime });
    }
  }

  unregisterConvergingApproach(switchId: string, trainId: string): void {
    this.convergingQueues.get(switchId)?.delete(trainId);
  }

  /**
   * Deterministically picks the highest-priority train waiting at a converging
   * junction (`SW-2`), balancing arrival order with alternating branch fairness
   * so neither Loop A nor Loop B starves.
   */
  pickNextConvergingWinner(switchId: string): ConvergingWaiter | null {
    const queue = this.convergingQueues.get(switchId);
    if (!queue || queue.size === 0) return null;

    const waiters = Array.from(queue.values());
    if (waiters.length === 1) return waiters[0];

    const lastBranch = this.lastGrantedBranch.get(switchId) ?? 'diverge';
    const preferredBranch: SwitchBranch = lastBranch === 'main' ? 'diverge' : 'main';

    waiters.sort((a, b) => {
      const waitDiff = a.queuedAtSimTime - b.queuedAtSimTime;
      // If both arrived within 1.5s of each other, alternate branch fairly
      if (Math.abs(waitDiff) <= 1.5 && a.branch !== b.branch) {
        if (a.branch === preferredBranch) return -1;
        if (b.branch === preferredBranch) return 1;
      }
      if (Math.abs(waitDiff) > 1e-6) {
        return waitDiff;
      }
      return a.trainId.localeCompare(b.trainId);
    });

    return waiters[0];
  }

  recordConvergingGrant(switchId: string, branch: SwitchBranch, trainId: string): void {
    this.lastGrantedBranch.set(switchId, branch);
    this.convergingQueues.get(switchId)?.delete(trainId);
  }

  /**
   * Executes queued pending switch throws once conflict zones clear and
   * smoothly interpolates physical blade positions (`0..1`).
   */
  update(dt: number): void {
    for (const sw of this.switches.values()) {
      const isFree =
        sw.physicallyOccupiedByTrainId === null &&
        sw.lockedByTrainId === null &&
        sw.routeLockedBySignalId === null;

      if (isFree && sw.pendingBranch !== null) {
        sw.branch = sw.pendingBranch;
        sw.targetBranch = sw.pendingBranch;
        if (sw.pendingManual) {
          sw.manualOverride = true;
        }
        sw.pendingBranch = null;
        sw.pendingManual = false;
      }

      const bladeTarget = sw.branch === 'diverge' ? 1 : 0;
      const diff = bladeTarget - sw.bladePosition;
      const maxStep = BLADE_ANIMATION_SPEED * dt;
      if (Math.abs(diff) <= maxStep) {
        sw.bladePosition = bladeTarget;
      } else {
        sw.bladePosition += Math.sign(diff) * maxStep;
      }
    }
  }

  getSnapshot(): Readonly<Record<string, SwitchState>> {
    const out: Record<string, SwitchState> = {};
    for (const sw of this.switches.values()) {
      out[sw.def.id] = this.toSnapshot(sw);
    }
    return out;
  }

  private toSnapshot(sw: MutableSwitchState): SwitchState {
    const lockOwner = sw.physicallyOccupiedByTrainId ?? sw.lockedByTrainId;
    const locked =
      lockOwner !== null || sw.routeLockedBySignalId !== null;
    return {
      id: sw.def.id,
      branch: sw.branch,
      targetBranch: sw.targetBranch,
      bladePosition: Number(sw.bladePosition.toFixed(4)),
      locked,
      lockedByTrainId: lockOwner,
      manualOverride: sw.manualOverride,
    };
  }
}
