import * as THREE from 'three';
import { CENTRAL_FORECOURT, CROSSINGS } from '@/core/WorldLayout';
import type {
  CrossingDefinition,
  CrossingSnapshot,
  ISimulationEngine,
  SimulationSnapshot,
} from '@/types/contracts';
import type { CharacterActivity } from './CharacterAnimation';

export const BARRIER_LINE_OFFSET = 0.74;
export const DANGER_ZONE_HALF_WIDTH = 0.56;
export const GATE_OPEN_THRESHOLD = 0.75;

export interface QueueSlotAssignment {
  readonly crossingId: string;
  readonly side: 1 | -1;
  readonly slotIndex: number;
  readonly row: number;
  readonly position: THREE.Vector3;
  readonly facingYaw: number;
  readonly releaseDelay: number;
}

export interface CrossingCountSummary {
  readonly waiting: number;
  readonly crossing: number;
}

interface CrossingRuntime {
  readonly def: CrossingDefinition;
  readonly center: THREE.Vector3;
  readonly normal: THREE.Vector3;
  readonly tangent: THREE.Vector3;
  readonly plusQueue: Map<string, number>; // citizenId -> slotIndex
  readonly minusQueue: Map<string, number>; // citizenId -> slotIndex
  readonly activeCrossers: Set<string>;
  queueBuildTimer: number;
  autoRequestCooldown: number;
  lastReportedWaiting: number;
  lastReportedCrossing: number;
}

/**
 * Manages pedestrian queuing behind brass crossing barriers, safety enforcement,
 * organic crossing request pacing, and per-tick reporting to ISimulationEngine.
 */
export class CrossingController {
  private readonly runtimes = new Map<string, CrossingRuntime>();

  constructor(crossings: readonly CrossingDefinition[] = CROSSINGS) {
    for (const def of crossings) {
      const center = new THREE.Vector3(...def.position);
      const normal = new THREE.Vector3(...def.walkwayNormal).normalize();
      const tangent = new THREE.Vector3(...def.trackTangent).normalize();

      this.runtimes.set(def.id, {
        def,
        center,
        normal,
        tangent,
        plusQueue: new Map(),
        minusQueue: new Map(),
        activeCrossers: new Set(),
        queueBuildTimer: 0,
        autoRequestCooldown: def.isHero ? 3.5 : 6.0,
        lastReportedWaiting: 0,
        lastReportedCrossing: 0,
      });
    }
  }

  getCrossingDefinition(crossingId: string): CrossingDefinition | undefined {
    return this.runtimes.get(crossingId)?.def;
  }

  /**
   * Returns true ONLY when the simulation explicitly permits pedestrians to cross
   * AND the physical barrier gate has opened past the safety threshold (>= 0.75).
   */
  canEnterCrossing(crossingId: string, snapshot: SimulationSnapshot): boolean {
    const cs: CrossingSnapshot | undefined = snapshot.crossings[crossingId];
    if (!cs) return false;
    return cs.state === 'pedestrians_crossing' && cs.gateOpenRatio >= GATE_OPEN_THRESHOLD;
  }

  /**
   * Signed distance along the crossing's walkwayNormal from track centerline.
   */
  getSignedNormalDistance(crossingId: string, x: number, z: number): number {
    const rt = this.runtimes.get(crossingId);
    if (!rt) return Infinity;
    const dx = x - rt.center.x;
    const dz = z - rt.center.z;
    return dx * rt.normal.x + dz * rt.normal.z;
  }

  /**
   * Signed distance along the crossing's trackTangent from crossing center.
   */
  getSignedTangentDistance(crossingId: string, x: number, z: number): number {
    const rt = this.runtimes.get(crossingId);
    if (!rt) return Infinity;
    const dx = x - rt.center.x;
    const dz = z - rt.center.z;
    return dx * rt.tangent.x + dz * rt.tangent.z;
  }

  /**
   * Returns true if world coordinate (x, z) lies inside the track danger zone of crossingId.
   */
  isInsideDangerZone(crossingId: string, x: number, z: number): boolean {
    const rt = this.runtimes.get(crossingId);
    if (!rt) return false;
    const nDist = Math.abs(this.getSignedNormalDistance(crossingId, x, z));
    const tDist = Math.abs(this.getSignedTangentDistance(crossingId, x, z));
    return nDist < DANGER_ZONE_HALF_WIDTH && tDist < rt.def.width * 0.85;
  }

  /**
   * Computes a clamped safe world position behind the barrier line if a closed crossing
   * would otherwise be penetrated.
   */
  clampBehindBarrier(
    crossingId: string,
    side: 1 | -1,
    pos: THREE.Vector3
  ): THREE.Vector3 {
    const rt = this.runtimes.get(crossingId);
    if (!rt) return pos;
    const signed = this.getSignedNormalDistance(crossingId, pos.x, pos.z);
    const minSafe = BARRIER_LINE_OFFSET + 0.02;
    if (side === 1 && signed < minSafe) {
      const push = minSafe - signed;
      pos.x += rt.normal.x * push;
      pos.z += rt.normal.z * push;
    } else if (side === -1 && signed > -minSafe) {
      const push = -minSafe - signed;
      pos.x += rt.normal.x * push;
      pos.z += rt.normal.z * push;
    }
    return pos;
  }

  /**
   * Reserves (or retrieves) a neat staggered queue slot strictly behind the brass barrier line
   * (normal distance >= BARRIER_LINE_OFFSET + 0.04).
   */
  acquireQueueSlot(
    crossingId: string,
    side: 1 | -1,
    citizenId: string,
    preferredSlot?: number
  ): QueueSlotAssignment | null {
    const rt = this.runtimes.get(crossingId);
    if (!rt) return null;

    const queue = side === 1 ? rt.plusQueue : rt.minusQueue;
    // Ensure citizen is not also listed on opposite side
    const otherQueue = side === 1 ? rt.minusQueue : rt.plusQueue;
    otherQueue.delete(citizenId);

    let slotIndex = queue.get(citizenId);
    if (slotIndex === undefined) {
      if (crossingId === 'CR-2' && queue.size >= (side === 1 ? 8 : 12)) return null;
      const used = new Set(queue.values());
      if (preferredSlot !== undefined && !used.has(preferredSlot)) {
        slotIndex = preferredSlot;
      } else {
        slotIndex = 0;
        while (used.has(slotIndex)) {
          slotIndex++;
        }
      }
      queue.set(citizenId, slotIndex);
    }

    return this.computeSlotTransform(rt, side, slotIndex);
  }

  private computeSlotTransform(
    rt: CrossingRuntime,
    side: 1 | -1,
    slotIndex: number
  ): QueueSlotAssignment {
    const plazaEast = rt.def.id === 'CR-2' && side === 1;
    const colsPerRow = rt.def.isHero ? 4 : plazaEast ? 2 : 3;
    const row = Math.floor(slotIndex / colsPerRow);
    const col = slotIndex % colsPerRow;

    // Strictly behind BARRIER_LINE_OFFSET (0.74): row 0 sits at 0.78, row 1 at 1.00, etc.
    const normalOffset = BARRIER_LINE_OFFSET + 0.04 + row * 0.22;

    // Spread laterally across walkway width with subtle natural row stagger & right-hand lane bias
    const usableWidth = rt.def.width * 0.64;
    const normalizedCol = colsPerRow > 1 ? col / (colsPerRow - 1) - 0.5 : 0;
    const stagger = (row % 2 === 1 ? 0.05 : -0.02) * side;
    const rightHandBias = (rt.def.isHero ? 0.10 : 0.07) * side;
    const lateralOffset = normalizedCol * usableWidth + stagger + rightHandBias;

    const pos = new THREE.Vector3(
      rt.center.x + rt.normal.x * side * normalOffset + rt.tangent.x * lateralOffset,
      0.04,
      rt.center.z + rt.normal.z * side * normalOffset + rt.tangent.z * lateralOffset
    );
    if (rt.def.id === 'CR-2') {
      if (side === -1) {
        // The passage between the west façade and the viaduct pier is narrow.
        pos.z = THREE.MathUtils.clamp(pos.z, 0.71, 0.80);
      } else {
        const west = CENTRAL_FORECOURT.flights[0];
        pos.x = west.x - west.width / 2 - 0.20 - (1 - col) * 0.16;
        pos.z = 1.48 + row * 0.145;
      }
      this.clampBehindBarrier(rt.def.id, side, pos);
    }

    // Face across the crossing toward the opposite side (-side * normal)
    const faceX = -rt.normal.x * side;
    const faceZ = -rt.normal.z * side;
    const facingYaw = Math.atan2(faceX, faceZ);

    return {
      crossingId: rt.def.id,
      side,
      slotIndex,
      row,
      position: pos,
      facingYaw,
      releaseDelay: row * 0.34 + col * 0.11,
    };
  }

  releaseQueueSlot(crossingId: string, citizenId: string): void {
    const rt = this.runtimes.get(crossingId);
    if (!rt) return;
    rt.plusQueue.delete(citizenId);
    rt.minusQueue.delete(citizenId);
  }

  releaseCitizenFromAll(citizenId: string): void {
    for (const rt of this.runtimes.values()) {
      rt.plusQueue.delete(citizenId);
      rt.minusQueue.delete(citizenId);
      rt.activeCrossers.delete(citizenId);
    }
  }

  setCitizenCrossing(crossingId: string, citizenId: string, isCrossing: boolean): void {
    const rt = this.runtimes.get(crossingId);
    if (!rt) return;
    if (isCrossing) {
      rt.plusQueue.delete(citizenId);
      rt.minusQueue.delete(citizenId);
      rt.activeCrossers.add(citizenId);
    } else {
      rt.activeCrossers.delete(citizenId);
    }
  }

  hasNeighborInQueue(crossingId: string, side: 1 | -1): boolean {
    const rt = this.runtimes.get(crossingId);
    if (!rt) return false;
    const q = side === 1 ? rt.plusQueue : rt.minusQueue;
    return q.size >= 2;
  }

  /**
   * Selects varied, lifelike waiting behaviors for queued commuters.
   */
  pickWaitingActivity(
    seedHash: number,
    hasLuggage: boolean,
    hasNeighbor: boolean,
    hasApproachingTrain: boolean,
    isImpatientHero: boolean
  ): CharacterActivity {
    if (isImpatientHero) {
      return hasApproachingTrain && seedHash % 3 === 0 ? 'look_at_train' : 'check_watch';
    }
    if (hasApproachingTrain && seedHash % 3 === 0) {
      return 'look_at_train';
    }
    const bucket = seedHash % 10;
    if (bucket < 2) return 'check_watch';
    if (bucket < 4) return 'check_phone';
    if (bucket === 4 && hasLuggage) return 'adjust_luggage';
    if (bucket < 7 && hasNeighbor) return 'chat';
    if (bucket === 7) return 'look_at_train';
    return 'wait_queue';
  }

  /**
   * Computes crossing-to-crossing telemetry, reports accurate waiting & crossing counts
   * to ISimulationEngine every step, and triggers organic pedestrian requests when queues grow.
   */
  update(
    dt: number,
    snapshot: SimulationSnapshot,
    simulation?: ISimulationEngine
  ): void {
    for (const rt of this.runtimes.values()) {
      const waitingCount = rt.plusQueue.size + rt.minusQueue.size;
      const crossingCount = rt.activeCrossers.size;
      rt.lastReportedWaiting = waitingCount;
      rt.lastReportedCrossing = crossingCount;

      simulation?.reportCrossingPedestrianCounts?.(rt.def.id, waitingCount, crossingCount);

      if (rt.autoRequestCooldown > 0) {
        rt.autoRequestCooldown = Math.max(0, rt.autoRequestCooldown - dt);
      }

      const snap = snapshot.crossings[rt.def.id];
      if (!snap) continue;

      const triggerThreshold = rt.def.isHero ? 3 : 4;
      if (snap.state === 'rail_permitted' && waitingCount >= triggerThreshold) {
        rt.queueBuildTimer += dt;
        // Keep the request ready until the approach clears; otherwise the red can
        // hold the same train that the crossing is waiting to clear.
        if (rt.queueBuildTimer >= 4.0 && rt.autoRequestCooldown <= 0 && snap.approachingTrainId === null) {
          const accepted = simulation?.requestPedestrianCrossing(rt.def.id, waitingCount) ?? false;
          if (accepted) {
            rt.queueBuildTimer = 0;
            rt.autoRequestCooldown = rt.def.isHero ? 12.0 : 16.0;
          }
        }
      } else {
        rt.queueBuildTimer = Math.max(0, rt.queueBuildTimer - dt * 0.5);
      }
    }
  }

  getCounts(crossingId: string): CrossingCountSummary {
    const rt = this.runtimes.get(crossingId);
    if (!rt) return { waiting: 0, crossing: 0 };
    return {
      waiting: rt.plusQueue.size + rt.minusQueue.size,
      crossing: rt.activeCrossers.size,
    };
  }

  getAllCounts(): Record<string, CrossingCountSummary> {
    const out: Record<string, CrossingCountSummary> = {};
    for (const [id, rt] of this.runtimes.entries()) {
      out[id] = {
        waiting: rt.plusQueue.size + rt.minusQueue.size,
        crossing: rt.activeCrossers.size,
      };
    }
    return out;
  }

  reset(): void {
    for (const rt of this.runtimes.values()) {
      rt.plusQueue.clear();
      rt.minusQueue.clear();
      rt.activeCrossers.clear();
      rt.queueBuildTimer = 0;
      rt.autoRequestCooldown = rt.def.isHero ? 3.5 : 6.0;
    }
  }
}
