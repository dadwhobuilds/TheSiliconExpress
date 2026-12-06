import type { SignalBlock } from '@/types/contracts';
import { INITIAL_SIGNAL_BLOCKS } from '@/core/WorldLayout';

interface MutableSignalBlock {
  readonly id: string;
  readonly edgeIds: readonly string[];
  readonly signalId: string;
  occupiedByTrainId: string | null;
  reservedByTrainId: string | null;
  maintenanceClosed: boolean;
  routeLockedBySignalId: string | null;
  routeAllowedFromEdgeId: string | null;
}

export interface BlockAccessResult {
  readonly allowed: boolean;
  readonly reason: string;
  readonly blockingTrainId: string | null;
}

/**
 * Manages mutually exclusive signal block occupancy, next-block reservations,
 * maintenance closures, and signal route-lock ownership.
 *
 * Guarantees that a block remains occupied until ALL carriages (front nose to
 * rear tail) of the occupying train have completely cleared every edge in the block.
 */
export class BlockManager {
  private readonly blocks = new Map<string, MutableSignalBlock>();
  private readonly edgeToBlockId = new Map<string, string>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.blocks.clear();
    this.edgeToBlockId.clear();

    for (const def of INITIAL_SIGNAL_BLOCKS) {
      this.blocks.set(def.id, {
        id: def.id,
        edgeIds: [...def.edgeIds],
        signalId: def.signalId,
        occupiedByTrainId: null,
        reservedByTrainId: null,
        maintenanceClosed: false,
        routeLockedBySignalId: null,
        routeAllowedFromEdgeId: null,
      });

      for (const edgeId of def.edgeIds) {
        this.edgeToBlockId.set(edgeId, def.id);
      }
    }
  }

  getBlockIdForEdge(edgeId: string): string | null {
    return this.edgeToBlockId.get(edgeId) ?? null;
  }

  getBlock(blockId: string): SignalBlock | null {
    const b = this.blocks.get(blockId);
    if (!b) return null;
    return {
      id: b.id,
      edgeIds: b.edgeIds,
      occupiedByTrainId: b.occupiedByTrainId,
      reservedByTrainId: b.reservedByTrainId,
      signalId: b.signalId,
    };
  }

  isOccupied(blockId: string): boolean {
    return (this.blocks.get(blockId)?.occupiedByTrainId ?? null) !== null;
  }

  getOccupant(blockId: string): string | null {
    return this.blocks.get(blockId)?.occupiedByTrainId ?? null;
  }

  getReserver(blockId: string): string | null {
    return this.blocks.get(blockId)?.reservedByTrainId ?? null;
  }

  isMaintenanceClosed(blockId: string): boolean {
    return this.blocks.get(blockId)?.maintenanceClosed ?? false;
  }

  setMaintenanceClosed(blockId: string, closed: boolean): void {
    const b = this.blocks.get(blockId);
    if (!b) return;
    b.maintenanceClosed = closed;
  }

  /**
   * Recomputes exact block occupancy from every train's full nose-to-tail
   * occupied block set. Also clears reservations once a train has entered or
   * vacated blocks cleanly.
   */
  updateOccupancy(trainToBlocks: ReadonlyMap<string, ReadonlySet<string>>): void {
    const nextOccupants = new Map<string, string>();

    // Preserve existing occupant priority if somehow multiple trains overlap
    for (const block of this.blocks.values()) {
      if (block.occupiedByTrainId) {
        const set = trainToBlocks.get(block.occupiedByTrainId);
        if (set?.has(block.id)) {
          nextOccupants.set(block.id, block.occupiedByTrainId);
        }
      }
    }

    for (const [trainId, blockSet] of trainToBlocks.entries()) {
      for (const blockId of blockSet) {
        if (!nextOccupants.has(blockId)) {
          nextOccupants.set(blockId, trainId);
        }
      }
    }

    for (const block of this.blocks.values()) {
      const newOccupant = nextOccupants.get(block.id) ?? null;
      block.occupiedByTrainId = newOccupant;
      // Once the reserving train physically enters the block, occupancy supersedes reservation
      if (newOccupant !== null && block.reservedByTrainId === newOccupant) {
        block.reservedByTrainId = null;
      }
    }
  }

  /**
   * Checks whether `trainId` (optionally approaching from `fromEdgeId`) is safely
   * allowed to reserve or enter `blockId`.
   */
  canEnterOrReserve(
    blockId: string,
    trainId: string,
    fromEdgeId?: string
  ): BlockAccessResult {
    const block = this.blocks.get(blockId);
    if (!block) {
      return { allowed: false, reason: `Unknown block ${blockId}`, blockingTrainId: null };
    }

    if (block.occupiedByTrainId !== null && block.occupiedByTrainId !== trainId) {
      return {
        allowed: false,
        reason: `Block ${blockId} occupied by ${block.occupiedByTrainId}`,
        blockingTrainId: block.occupiedByTrainId,
      };
    }

    if (block.maintenanceClosed && block.occupiedByTrainId !== trainId) {
      return {
        allowed: false,
        reason: `Block ${blockId} closed for maintenance`,
        blockingTrainId: null,
      };
    }

    if (block.reservedByTrainId !== null && block.reservedByTrainId !== trainId) {
      return {
        allowed: false,
        reason: `Block ${blockId} reserved by ${block.reservedByTrainId}`,
        blockingTrainId: block.reservedByTrainId,
      };
    }

    if (
      block.routeLockedBySignalId !== null &&
      block.routeAllowedFromEdgeId !== null &&
      fromEdgeId !== undefined &&
      fromEdgeId !== block.routeAllowedFromEdgeId &&
      block.occupiedByTrainId !== trainId
    ) {
      return {
        allowed: false,
        reason: `Block ${blockId} route-locked by ${block.routeLockedBySignalId}`,
        blockingTrainId: null,
      };
    }

    return { allowed: true, reason: 'Block clear', blockingTrainId: null };
  }

  /**
   * Reserves `blockId` exclusively for `trainId` if safe.
   */
  reserveBlock(blockId: string, trainId: string, fromEdgeId?: string): boolean {
    const block = this.blocks.get(blockId);
    if (!block) return false;
    if (block.occupiedByTrainId === trainId || block.reservedByTrainId === trainId) {
      return true;
    }
    const access = this.canEnterOrReserve(blockId, trainId, fromEdgeId);
    if (!access.allowed) return false;
    block.reservedByTrainId = trainId;
    return true;
  }

  releaseBlockReservation(blockId: string, trainId: string): void {
    const block = this.blocks.get(blockId);
    if (block && block.reservedByTrainId === trainId) {
      block.reservedByTrainId = null;
    }
  }

  /**
   * Releases all block reservations held by `trainId` except those in `keepBlocks`.
   */
  releaseReservationsForTrain(trainId: string, keepBlocks?: ReadonlySet<string>): void {
    for (const block of this.blocks.values()) {
      if (block.reservedByTrainId === trainId && !keepBlocks?.has(block.id)) {
        block.reservedByTrainId = null;
      }
    }
  }

  /**
   * Locks a block to a specific signal's route when the signal is in `route_locked` mode.
   */
  setRouteLock(
    blockId: string,
    signalId: string | null,
    allowedFromEdgeId: string | null
  ): boolean {
    const block = this.blocks.get(blockId);
    if (!block) return false;

    if (signalId === null) {
      block.routeLockedBySignalId = null;
      block.routeAllowedFromEdgeId = null;
      return true;
    }

    // Cannot steal a block route-lock already held by another signal
    if (block.routeLockedBySignalId !== null && block.routeLockedBySignalId !== signalId) {
      return false;
    }

    block.routeLockedBySignalId = signalId;
    block.routeAllowedFromEdgeId = allowedFromEdgeId;
    return true;
  }

  clearRouteLockBySignal(signalId: string): void {
    for (const block of this.blocks.values()) {
      if (block.routeLockedBySignalId === signalId) {
        block.routeLockedBySignalId = null;
        block.routeAllowedFromEdgeId = null;
      }
    }
  }

  getRouteLockSignal(blockId: string): string | null {
    return this.blocks.get(blockId)?.routeLockedBySignalId ?? null;
  }

  getSnapshot(): Readonly<Record<string, SignalBlock>> {
    const snapshot: Record<string, SignalBlock> = {};
    for (const b of this.blocks.values()) {
      snapshot[b.id] = {
        id: b.id,
        edgeIds: b.edgeIds,
        occupiedByTrainId: b.occupiedByTrainId,
        reservedByTrainId: b.reservedByTrainId,
        signalId: b.signalId,
      };
    }
    return snapshot;
  }
}
