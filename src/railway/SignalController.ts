import type {
  CrossingDefinition,
  CrossingSnapshot,
  CrossingState,
  SignalAspect,
  SignalControlMode,
  SignalDefinition,
  SignalState,
  SwitchBranch,
} from '@/types/contracts';
import { CROSSINGS, SIGNALS } from '@/core/WorldLayout';
import type { BlockManager } from '@/railway/BlockManager';
import type { SwitchController } from '@/railway/SwitchController';
import type { TrackGraph } from '@/railway/TrackGraph';

interface MutableSignal {
  readonly def: SignalDefinition;
  aspect: SignalAspect;
  controlMode: SignalControlMode;
  reason: string;
  lockedBranch: SwitchBranch | null;
  lockedBlockId: string | null;
}

interface MutableCrossing {
  readonly def: CrossingDefinition;
  state: CrossingState;
  gateOpenRatio: number;
  bellActive: boolean;
  warningFlashOn: boolean;
  waitingPedestrians: number;
  crossingPedestrians: number;
  approachingTrainId: string | null;
  timeInState: number;
  hasExternalReporter: boolean;
  externalWaiting: number;
  externalCrossing: number;
  syntheticWaiting: number;
  syntheticCrossing: number;
  queuedReRequest: boolean;
}

export interface CrossingTrainProximity {
  readonly approachingTrainId: string | null;
  readonly trainOccupyingOrCommitted: boolean;
}

const GATE_SPEED = 0.95; // ~1.05s full swing
const PED_REQUEST_ACK_SEC = 0.12;
const TRAIN_CLEARING_MIN_SEC = 0.25;
const PED_MAX_WALK_SEC = 6.5;
const PED_CLEARING_BUFFER_SEC = 0.35;
const PED_CLEARING_FAILSAFE_SEC = 6.5;
const RAIL_RESTORING_SEC = 0.45;

/**
 * Controls all 10 railway signals (with `auto`, `manual_red`, safety-gated
 * `manual_green`, and `route_locked` modes) and all 3 pedestrian level
 * crossings (`CR-1`, `CR-2`, `CR-3`) with their explicit 8-state safety machine.
 *
 * Safety invariant: Manual overrides can NEVER force green into an occupied
 * block, conflicting switch, or unsafe pedestrian crossing.
 */
export class SignalController {
  private readonly graph: TrackGraph;
  private readonly blocks: BlockManager;
  private readonly switches: SwitchController;

  private readonly signals = new Map<string, MutableSignal>();
  private readonly signalsByEdge = new Map<string, SignalDefinition[]>();
  private readonly crossings = new Map<string, MutableCrossing>();

  constructor(
    graph: TrackGraph,
    blocks: BlockManager,
    switches: SwitchController
  ) {
    this.graph = graph;
    this.blocks = blocks;
    this.switches = switches;
    this.reset();
  }

  reset(): void {
    this.signals.clear();
    this.signalsByEdge.clear();
    this.crossings.clear();

    for (const def of SIGNALS) {
      this.signals.set(def.id, {
        def,
        aspect: 'green',
        controlMode: 'auto',
        reason: 'Clear',
        lockedBranch: null,
        lockedBlockId: null,
      });

      const list = this.signalsByEdge.get(def.edgeId) ?? [];
      list.push(def);
      list.sort((a, b) => a.distanceFraction - b.distanceFraction);
      this.signalsByEdge.set(def.edgeId, list);
    }

    for (const def of CROSSINGS) {
      this.crossings.set(def.id, {
        def,
        state: 'rail_permitted',
        gateOpenRatio: 0,
        bellActive: false,
        warningFlashOn: false,
        waitingPedestrians: 0,
        crossingPedestrians: 0,
        approachingTrainId: null,
        timeInState: 0,
        hasExternalReporter: false,
        externalWaiting: 0,
        externalCrossing: 0,
        syntheticWaiting: 0,
        syntheticCrossing: 0,
        queuedReRequest: false,
      });
    }
  }

  getSignalDefinition(signalId: string): SignalDefinition | undefined {
    return this.signals.get(signalId)?.def;
  }

  getSignalsOnEdge(edgeId: string): readonly SignalDefinition[] {
    return this.signalsByEdge.get(edgeId) ?? [];
  }

  getSignalState(signalId: string): SignalState | null {
    const sig = this.signals.get(signalId);
    if (!sig) return null;
    return this.toSignalSnapshot(sig);
  }

  getCrossingState(crossingId: string): CrossingSnapshot | null {
    const cr = this.crossings.get(crossingId);
    if (!cr) return null;
    return this.toCrossingSnapshot(cr);
  }

  /**
   * Returns true ONLY when a crossing is completely safe for rail traffic:
   * `rail_permitted`, gates fully lowered, and zero pedestrians on track.
   */
  isCrossingSafeForRail(crossingId: string): boolean {
    const cr = this.crossings.get(crossingId);
    if (!cr) return true;
    return (
      cr.state === 'rail_permitted' &&
      cr.gateOpenRatio <= 0.02 &&
      cr.crossingPedestrians === 0
    );
  }

  // -------------------------------------------------------------------------
  // Interactive Signal Controls
  // -------------------------------------------------------------------------

  toggleSignalOverride(signalId: string): SignalState | null {
    const sig = this.signals.get(signalId);
    if (!sig) return null;

    let nextMode: SignalControlMode;
    switch (sig.controlMode) {
      case 'auto':
        nextMode = 'manual_red';
        break;
      case 'manual_red':
        nextMode = 'manual_green';
        break;
      case 'manual_green':
      case 'route_locked':
      default:
        nextMode = 'auto';
        break;
    }

    return this.setSignalMode(signalId, nextMode);
  }

  setSignalMode(signalId: string, mode: SignalControlMode): SignalState | null {
    const sig = this.signals.get(signalId);
    if (!sig) return null;

    // Release any previous route lock owned by this signal
    if (sig.controlMode === 'route_locked' && mode !== 'route_locked') {
      this.releaseRouteLock(sig);
    }

    sig.controlMode = mode;

    if (mode === 'route_locked') {
      this.engageRouteLock(sig);
    }

    this.evaluateAllSignals();
    return this.toSignalSnapshot(sig);
  }

  private engageRouteLock(sig: MutableSignal): void {
    const swId = sig.def.switchId;
    let lockedBranch: SwitchBranch | null = null;
    let targetBlockId = sig.def.protectedBlockId;

    if (swId) {
      const swDef = this.switches.getDefinition(swId);
      const swState = this.switches.getState(swId);
      if (swDef && swState) {
        if (swDef.isConverging) {
          lockedBranch = sig.def.edgeId === swDef.mainEdgeId ? 'main' : 'diverge';
        } else {
          lockedBranch = swState.branch;
          const outEdgeId =
            lockedBranch === 'diverge' ? swDef.divergeEdgeId : swDef.mainEdgeId;
          targetBlockId =
            this.graph.getEdge(outEdgeId)?.def.blockId ?? sig.def.protectedBlockId;
        }
        this.switches.setSignalRouteLock(swId, sig.def.id, lockedBranch);
      }
    }

    sig.lockedBranch = lockedBranch;
    sig.lockedBlockId = targetBlockId;
    this.blocks.setRouteLock(targetBlockId, sig.def.id, sig.def.edgeId);
  }

  private releaseRouteLock(sig: MutableSignal): void {
    this.switches.clearSignalRouteLock(sig.def.id);
    this.blocks.clearRouteLockBySignal(sig.def.id);
    sig.lockedBranch = null;
    sig.lockedBlockId = null;
  }

  // -------------------------------------------------------------------------
  // Pedestrian Crossing Requests & External Crowd Sync
  // -------------------------------------------------------------------------

  requestPedestrianCrossing(crossingId: string, pedestrianCount = 4): boolean {
    const cr = this.crossings.get(crossingId);
    if (!cr) return false;

    const count = Math.max(1, Math.round(pedestrianCount));

    if (cr.state === 'rail_permitted') {
      cr.state = 'pedestrian_requested';
      cr.timeInState = 0;
      if (!cr.hasExternalReporter) {
        cr.syntheticWaiting = Math.max(cr.syntheticWaiting, count);
        cr.waitingPedestrians = cr.syntheticWaiting;
      }
      cr.queuedReRequest = false;
      this.evaluateAllSignals();
      return true;
    }

    if (
      cr.state === 'pedestrian_requested' ||
      cr.state === 'train_clearing' ||
      cr.state === 'gates_opening'
    ) {
      if (!cr.hasExternalReporter) {
        cr.syntheticWaiting = Math.max(cr.syntheticWaiting, count);
        cr.waitingPedestrians = cr.syntheticWaiting;
      }
      return true;
    }

    if (cr.state === 'pedestrians_crossing') {
      if (!cr.hasExternalReporter) {
        cr.syntheticCrossing = Math.max(cr.syntheticCrossing, count);
        cr.crossingPedestrians = cr.syntheticCrossing;
      }
      return true;
    }

    // If closing or restoring, queue a fresh crossing cycle once rail restores
    cr.queuedReRequest = true;
    if (!cr.hasExternalReporter) {
      cr.syntheticWaiting = Math.max(cr.syntheticWaiting, count);
    }
    return true;
  }

  reportCrossingPedestrianCounts(
    crossingId: string,
    waitingCount: number,
    crossingCount: number
  ): void {
    const cr = this.crossings.get(crossingId);
    if (!cr) return;

    cr.hasExternalReporter = true;
    cr.externalWaiting = Math.max(0, Math.round(waitingCount));
    cr.externalCrossing = Math.max(0, Math.round(crossingCount));
    cr.waitingPedestrians = cr.externalWaiting;
    cr.crossingPedestrians = cr.externalCrossing;
  }

  // -------------------------------------------------------------------------
  // Per-Step Crossing & Signal Evaluation
  // -------------------------------------------------------------------------

  updateCrossings(
    dt: number,
    simTime: number,
    proximityByCrossing: ReadonlyMap<string, CrossingTrainProximity>,
    minWalkSec: number
  ): void {
    for (const cr of this.crossings.values()) {
      const prox = proximityByCrossing.get(cr.def.id) ?? {
        approachingTrainId: null,
        trainOccupyingOrCommitted: false,
      };

      cr.approachingTrainId = prox.approachingTrainId;
      cr.timeInState += dt;

      if (cr.hasExternalReporter) {
        cr.waitingPedestrians = cr.externalWaiting;
        cr.crossingPedestrians = cr.externalCrossing;
      }

      switch (cr.state) {
        case 'rail_permitted': {
          cr.gateOpenRatio = Math.max(0, cr.gateOpenRatio - GATE_SPEED * dt);
          cr.bellActive =
            prox.approachingTrainId !== null || prox.trainOccupyingOrCommitted;
          cr.warningFlashOn =
            cr.bellActive && Math.floor(simTime * 3.0) % 2 === 0;

          if (cr.queuedReRequest && cr.timeInState >= 0.4) {
            cr.queuedReRequest = false;
            cr.state = 'pedestrian_requested';
            cr.timeInState = 0;
            if (!cr.hasExternalReporter && cr.syntheticWaiting <= 0) {
              cr.syntheticWaiting = 3;
              cr.waitingPedestrians = 3;
            }
          }
          break;
        }

        case 'pedestrian_requested': {
          cr.gateOpenRatio = Math.max(0, cr.gateOpenRatio - GATE_SPEED * dt);
          cr.bellActive =
            prox.approachingTrainId !== null || prox.trainOccupyingOrCommitted;
          cr.warningFlashOn = Math.floor(simTime * 3.0) % 2 === 0;

          if (cr.timeInState >= PED_REQUEST_ACK_SEC) {
            cr.state = 'train_clearing';
            cr.timeInState = 0;
          }
          break;
        }

        case 'train_clearing': {
          cr.gateOpenRatio = 0;
          cr.bellActive = prox.trainOccupyingOrCommitted;
          cr.warningFlashOn =
            prox.trainOccupyingOrCommitted && Math.floor(simTime * 3.5) % 2 === 0;

          if (!prox.trainOccupyingOrCommitted && cr.timeInState >= TRAIN_CLEARING_MIN_SEC) {
            cr.state = 'gates_opening';
            cr.timeInState = 0;
          }
          break;
        }

        case 'gates_opening': {
          cr.bellActive = false;
          cr.warningFlashOn = false;
          cr.gateOpenRatio = Math.min(1, cr.gateOpenRatio + GATE_SPEED * dt);

          if (cr.gateOpenRatio >= 0.995) {
            cr.gateOpenRatio = 1;
            cr.state = 'pedestrians_crossing';
            cr.timeInState = 0;

            if (!cr.hasExternalReporter) {
              cr.syntheticCrossing = Math.max(1, cr.syntheticWaiting);
              cr.syntheticWaiting = 0;
              cr.waitingPedestrians = 0;
              cr.crossingPedestrians = cr.syntheticCrossing;
            }
          }
          break;
        }

        case 'pedestrians_crossing': {
          cr.gateOpenRatio = 1;
          cr.bellActive = false;
          cr.warningFlashOn = false;

          if (!cr.hasExternalReporter) {
            // Simulate waiting citizens stepping across cleanly
            if (cr.timeInState >= minWalkSec * 0.75) {
              cr.syntheticCrossing = Math.max(
                1,
                Math.ceil(
                  cr.syntheticCrossing *
                    Math.max(0, 1 - dt * 0.6)
                )
              );
              cr.crossingPedestrians = cr.syntheticCrossing;
            }
            if (cr.timeInState >= minWalkSec) {
              cr.state = 'pedestrians_clearing';
              cr.timeInState = 0;
            }
          } else {
            const enoughWalkTime = cr.timeInState >= minWalkSec;
            const everyoneEntered = cr.waitingPedestrians === 0;
            if ((enoughWalkTime && everyoneEntered) || cr.timeInState >= PED_MAX_WALK_SEC) {
              cr.state = 'pedestrians_clearing';
              cr.timeInState = 0;
            }
          }
          break;
        }

        case 'pedestrians_clearing': {
          cr.gateOpenRatio = 1;
          cr.bellActive = false;
          cr.warningFlashOn = Math.floor(simTime * 2.5) % 2 === 0;

          if (!cr.hasExternalReporter) {
            if (cr.timeInState >= 0.65) {
              cr.syntheticCrossing = 0;
              cr.crossingPedestrians = 0;
            }
          }

          const clearAndSettled =
            cr.crossingPedestrians === 0 && cr.timeInState >= PED_CLEARING_BUFFER_SEC;
          const failsafeExpired =
            cr.timeInState >= PED_CLEARING_FAILSAFE_SEC && cr.crossingPedestrians === 0;

          if (clearAndSettled || failsafeExpired) {
            cr.state = 'gates_closing';
            cr.timeInState = 0;
          }
          break;
        }

        case 'gates_closing': {
          // Safety guard: if a pedestrian steps back onto crossing before gate lowers
          if (cr.crossingPedestrians > 0 && cr.gateOpenRatio > 0.35) {
            cr.state = 'pedestrians_clearing';
            cr.timeInState = 0;
            break;
          }

          cr.bellActive = true;
          cr.warningFlashOn = Math.floor(simTime * 3.5) % 2 === 0;
          cr.gateOpenRatio = Math.max(0, cr.gateOpenRatio - GATE_SPEED * dt);

          if (cr.gateOpenRatio <= 0.005) {
            cr.gateOpenRatio = 0;
            cr.state = 'rail_restoring';
            cr.timeInState = 0;
          }
          break;
        }

        case 'rail_restoring': {
          cr.gateOpenRatio = 0;
          cr.bellActive = false;
          cr.warningFlashOn = false;

          if (cr.crossingPedestrians === 0 && cr.timeInState >= RAIL_RESTORING_SEC) {
            cr.state = 'rail_permitted';
            cr.timeInState = 0;
          }
          break;
        }
      }
    }
  }

  /**
   * Re-evaluates all 10 signals using current block occupancy, reservations,
   * switch alignment, crossing states, and manual/route-lock overrides.
   */
  evaluateAllSignals(): void {
    // First pass: evaluate raw safety (red vs green) without next-signal amber cascade
    for (const sig of this.signals.values()) {
      this.evaluateSingleSignalBase(sig);
    }

    // Second pass: apply amber caution aspect in auto mode when next signal is red
    for (const sig of this.signals.values()) {
      if (sig.controlMode === 'auto' && sig.aspect === 'green' && sig.def.nextSignalId) {
        const nextSig = this.signals.get(sig.def.nextSignalId);
        if (nextSig && nextSig.aspect === 'red') {
          sig.aspect = 'amber';
          sig.reason = `Caution: next signal ${nextSig.def.id} at red`;
        }
      }
    }
  }

  /**
   * Determines the effective block protected by `sig` (accounting for diverging
   * switch `SW-1` routing to either `BLK_SOUTH_HERO` or `BLK_CENTRAL_APPROACH`).
   */
  getEffectiveProtectedBlockId(signalId: string): string {
    const sig = this.signals.get(signalId);
    if (!sig) return '';
    if (sig.def.id === 'SIG_SW1_ENTRY') {
      const sw = this.switches.getState('SW-1');
      if (sw?.branch === 'diverge') {
        return 'BLK_CENTRAL_APPROACH';
      }
    }
    return sig.def.protectedBlockId;
  }

  private evaluateSingleSignalBase(sig: MutableSignal): void {
    // Mode 1: Manual Red always holds red
    if (sig.controlMode === 'manual_red') {
      sig.aspect = 'red';
      sig.reason = 'Manual red hold';
      return;
    }

    // Re-attempt route lock if pending while switch was busy
    if (sig.controlMode === 'route_locked' && sig.def.switchId && sig.lockedBranch) {
      if (this.switches.getRouteLockSignal(sig.def.switchId) !== sig.def.id) {
        this.switches.setSignalRouteLock(sig.def.switchId, sig.def.id, sig.lockedBranch);
      }
    }

    const safety = this.checkSignalSafety(sig, null);

    if (sig.controlMode === 'manual_green') {
      if (!safety.safe) {
        // CRITICAL: Manual green NEVER bypasses safety!
        sig.aspect = 'red';
        sig.reason = `Green request pending: ${safety.reason}`;
      } else {
        sig.aspect = 'green';
        sig.reason = 'Manual green (verified safe)';
      }
      return;
    }

    if (sig.controlMode === 'route_locked') {
      const swLockedToUs =
        !sig.def.switchId ||
        this.switches.getRouteLockSignal(sig.def.switchId) === sig.def.id;
      if (!swLockedToUs) {
        sig.aspect = 'red';
        sig.reason = `Route lock pending: switch ${sig.def.switchId} busy`;
        return;
      }
      if (!safety.safe) {
        sig.aspect = 'red';
        sig.reason = `Route locked (waiting clear): ${safety.reason}`;
        return;
      }
      sig.aspect = 'green';
      sig.reason = `Route locked via ${sig.def.switchId ?? sig.lockedBlockId ?? sig.def.protectedBlockId}`;
      return;
    }

    // Auto mode
    if (!safety.safe) {
      sig.aspect = 'red';
      sig.reason = safety.reason;
    } else {
      sig.aspect = 'green';
      sig.reason = 'Clear';
    }
  }

  /**
   * Checks whether `trainId` (or general traffic when `trainId === null`) is
   * safely permitted to pass `signalId`.
   */
  canTrainPassSignal(
    signalId: string,
    trainId: string
  ): { allowed: boolean; reason: string; blockingTrainId: string | null } {
    const sig = this.signals.get(signalId);
    if (!sig) {
      return { allowed: true, reason: 'No signal', blockingTrainId: null };
    }

    if (sig.def.isDwarf) {
      // Dwarf reverse/crossing indicator does not hold forward main-line traffic
      return { allowed: true, reason: 'Dwarf indicator', blockingTrainId: null };
    }

    if (sig.controlMode === 'manual_red') {
      return {
        allowed: false,
        reason: `${sig.def.id}: Manual red hold`,
        blockingTrainId: null,
      };
    }

    const safety = this.checkSignalSafety(sig, trainId);
    if (!safety.safe) {
      return {
        allowed: false,
        reason: `${sig.def.id}: ${safety.reason}`,
        blockingTrainId: safety.blockingTrainId,
      };
    }

    return { allowed: true, reason: 'Signal clear', blockingTrainId: null };
  }

  private checkSignalSafety(
    sig: MutableSignal,
    forTrainId: string | null
  ): { safe: boolean; reason: string; blockingTrainId: string | null } {
    // 1. Check associated pedestrian crossing safety FIRST
    if (sig.def.crossingId) {
      const cr = this.crossings.get(sig.def.crossingId);
      if (cr && !this.isCrossingSafeForRail(cr.def.id)) {
        return {
          safe: false,
          reason: `Crossing ${cr.def.id} active (${cr.state})`,
          blockingTrainId: null,
        };
      }
    }

    // 2. Check switch alignment / conflict for switch-associated signals
    if (sig.def.switchId) {
      const swDef = this.switches.getDefinition(sig.def.switchId);
      const swState = this.switches.getState(sig.def.switchId);
      if (swDef && swState && swDef.isConverging) {
        const requiredBranch: SwitchBranch =
          sig.def.edgeId === swDef.mainEdgeId ? 'main' : 'diverge';
        const routeLockOwner = this.switches.getRouteLockSignal(swDef.id);
        if (routeLockOwner && routeLockOwner !== sig.def.id && swState.branch !== requiredBranch) {
          return {
            safe: false,
            reason: `Switch ${swDef.id} route-locked by ${routeLockOwner}`,
            blockingTrainId: null,
          };
        }
        if (
          swState.branch !== requiredBranch &&
          swState.locked &&
          swState.lockedByTrainId !== forTrainId
        ) {
          return {
            safe: false,
            reason: `Switch ${swDef.id} set for ${swState.branch} (locked by ${swState.lockedByTrainId ?? 'route'})`,
            blockingTrainId: swState.lockedByTrainId,
          };
        }
      }
    }

    // 3. Check effective protected block occupancy, maintenance closure, and reservation
    const blockId = this.getEffectiveProtectedBlockId(sig.def.id);
    const occupant = this.blocks.getOccupant(blockId);
    if (occupant !== null && occupant !== forTrainId) {
      return {
        safe: false,
        reason: `Block ${blockId} occupied by ${occupant}`,
        blockingTrainId: occupant,
      };
    }

    if (this.blocks.isMaintenanceClosed(blockId) && occupant !== forTrainId) {
      return {
        safe: false,
        reason: `Block ${blockId} closed for maintenance`,
        blockingTrainId: null,
      };
    }

    // For SIG_SW1_ENTRY when aligned to Loop B (diverge), also verify Silicon Central Hall isn't closed
    if (
      sig.def.id === 'SIG_SW1_ENTRY' &&
      blockId === 'BLK_CENTRAL_APPROACH' &&
      this.blocks.isMaintenanceClosed('BLK_CENTRAL_HALL')
    ) {
      return {
        safe: false,
        reason: 'BLK_CENTRAL_HALL closed for maintenance',
        blockingTrainId: null,
      };
    }

    const reserver = this.blocks.getReserver(blockId);
    if (reserver !== null && reserver !== forTrainId) {
      return {
        safe: false,
        reason: `Block ${blockId} reserved by ${reserver}`,
        blockingTrainId: reserver,
      };
    }

    const routeLockSig = this.blocks.getRouteLockSignal(blockId);
    if (
      routeLockSig !== null &&
      routeLockSig !== sig.def.id &&
      sig.def.switchId !== undefined
    ) {
      // Another signal on a converging branch holds route lock on this block
      return {
        safe: false,
        reason: `Block ${blockId} route-locked by ${routeLockSig}`,
        blockingTrainId: null,
      };
    }

    return { safe: true, reason: 'Clear', blockingTrainId: null };
  }

  getSignalsSnapshot(): Readonly<Record<string, SignalState>> {
    const out: Record<string, SignalState> = {};
    for (const sig of this.signals.values()) {
      out[sig.def.id] = this.toSignalSnapshot(sig);
    }
    return out;
  }

  getCrossingsSnapshot(): Readonly<Record<string, CrossingSnapshot>> {
    const out: Record<string, CrossingSnapshot> = {};
    for (const cr of this.crossings.values()) {
      out[cr.def.id] = this.toCrossingSnapshot(cr);
    }
    return out;
  }

  private toSignalSnapshot(sig: MutableSignal): SignalState {
    return {
      id: sig.def.id,
      aspect: sig.aspect,
      controlMode: sig.controlMode,
      protectedBlockId: this.getEffectiveProtectedBlockId(sig.def.id),
      reason: sig.reason,
    };
  }

  private toCrossingSnapshot(cr: MutableCrossing): CrossingSnapshot {
    return {
      id: cr.def.id,
      state: cr.state,
      gateOpenRatio: Number(cr.gateOpenRatio.toFixed(4)),
      bellActive: cr.bellActive,
      warningFlashOn: cr.warningFlashOn,
      waitingPedestrians: cr.waitingPedestrians,
      crossingPedestrians: cr.crossingPedestrians,
      approachingTrainId: cr.approachingTrainId,
      timeInState: Number(cr.timeInState.toFixed(3)),
    };
  }
}
