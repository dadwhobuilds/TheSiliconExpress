import * as THREE from 'three';
import {
  LANDMARKS, MEMORY_LOWER_PLATFORM, MEMORY_UPPER_PLATFORM, PASSENGER_DOOR_BAYS, PASSENGER_DOOR_SILL_Y,
  PROCESSOR_PLATFORM, STATIONS, WORLD_SCALE,
} from '@/core/WorldLayout';
import type {
  SimulationSnapshot,
  StationDefinition,
  TrainSnapshot,
} from '@/types/contracts';

const BOARDING_DOOR_THRESHOLD = 0.75;
const MINIMUM_DWELL_TO_ENTER = 1.75;

export interface DoorAnchor {
  readonly id: string;
  readonly trainId: string;
  readonly stationId: string;
  readonly carIndex: number;
  readonly doorwayPos: THREE.Vector3;
  readonly insidePos: THREE.Vector3;
  readonly stagingPos: THREE.Vector3;
  readonly exitPos: THREE.Vector3;
  readonly facingTrainYaw: number;
  readonly facingPlatformYaw: number;
  readonly isBoardingOpen: boolean;
  readonly canStart: boolean;
}

interface ActiveTrainBoardingState {
  readonly trainId: string;
  readonly stationId: string;
  readonly doors: DoorAnchor[];
  alightSpawnTimer: number;
  alightedCount: number;
  maxAlighters: number;
}

/**
 * Coordinates station platform gathering, smooth doorway boarding, and alighting
 * whenever passenger trains dock and open their doors at any canonical station.
 */
export class BoardingSystem {
  private readonly stationsById = new Map<string, StationDefinition>();
  private readonly activeByStation = new Map<string, ActiveTrainBoardingState>();
  private readonly doorReservations = new Map<string, string>(); // doorId -> citizenId
  private readonly citizenToDoor = new Map<string, string>(); // citizenId -> doorId
  private readonly doorsById = new Map<string, DoorAnchor>();
  private readonly carRotation = new THREE.Quaternion();
  private readonly carPosition = new THREE.Vector3();
  private readonly carForward = new THREE.Vector3();
  private readonly platformDirection = new THREE.Vector3();

  constructor(stations: readonly StationDefinition[] = STATIONS) {
    for (const st of stations) {
      this.stationsById.set(st.id, st);
    }
  }

  /**
   * Recomputes real-world door anchor positions from live TrainSnapshot CarPoses.
   */
  update(dt: number, snapshot: SimulationSnapshot): void {
    const seenStations = new Set<string>();
    this.doorsById.clear();

    for (const train of snapshot.trains) {
      if (train.serviceType === 'freight_maintenance') continue;
      const stationId = train.currentStationId;
      if (!stationId) continue;

      const isActive =
        train.state === 'docking' ||
        train.state === 'boarding' ||
        train.state === 'approaching_station';
      if (!isActive) continue;

      const station = this.stationsById.get(stationId);
      if (!station) continue;

      seenStations.add(stationId);
      const doors = this.computeTrainDoors(train, station);
      for (const door of doors) {
        this.doorsById.set(door.id, door);
      }

      const prev = this.activeByStation.get(stationId);
      if (prev && prev.trainId === train.id) {
        prev.doors.length = 0;
        prev.doors.push(...doors);
        if (train.state === 'boarding' && train.doorOpenAmount > BOARDING_DOOR_THRESHOLD) {
          prev.alightSpawnTimer += dt;
        }
      } else {
        this.activeByStation.set(stationId, {
          trainId: train.id,
          stationId,
          doors,
          alightSpawnTimer: 0.35,
          alightedCount: 0,
          maxAlighters: Math.min(6, Math.max(2, train.cars.length + 1)),
        });
      }
    }

    // Remove stations where trains have departed
    for (const stationId of Array.from(this.activeByStation.keys())) {
      if (!seenStations.has(stationId)) {
        this.activeByStation.delete(stationId);
      }
    }

    // Prune reservations for vanished doors
    for (const [doorId, citizenId] of this.doorReservations) {
      if (!this.doorsById.has(doorId)) {
        this.citizenToDoor.delete(citizenId);
        this.doorReservations.delete(doorId);
      }
    }
  }

  private resolvePlatformY(station: StationDefinition, side: 'left' | 'right'): number {
    if (station.level === 'elevated' || station.id === 'STN_MEMORY_GARDENS_UPPER') {
      return MEMORY_UPPER_PLATFORM.baseY + MEMORY_UPPER_PLATFORM.deckHeight;
    }
    if (station.id === 'STN_SILICON_CENTRAL') {
      return side === 'left' ? 0.22 : 0.44;
    }
    if (station.id === 'STN_COPPER_JUNCTION') {
      return LANDMARKS.copperJunctionPlatform.height;
    }
    if (station.id === 'STN_PROCESSOR_SQUARE') return PROCESSOR_PLATFORM.height;
    if (station.id === 'STN_MEMORY_GARDENS') return MEMORY_LOWER_PLATFORM.height;
    return 0.08;
  }

  private computeTrainDoors(
    train: TrainSnapshot,
    station: StationDefinition
  ): DoorAnchor[] {
    const anchors: DoorAnchor[] = [];
    const sides: ('left' | 'right')[] =
      station.platformSide === 'both' ? ['left', 'right'] : [station.platformSide];

    const hasTimeToEnter = train.dwellRemaining >= MINIMUM_DWELL_TO_ENTER ||
      train.blockingReason === 'Manual train hold';
    for (const car of train.cars) {
      this.carRotation.set(...car.quaternion);
      this.carPosition.set(...car.position);
      const forward = this.carForward.set(car.tangent[0], 0, car.tangent[2]).normalize();
      const isBoardingOpen = train.state === 'boarding' && Math.abs(train.speed) < 0.05 &&
        car.doorOpenAmount >= BOARDING_DOOR_THRESHOLD;

      for (const side of sides) {
        // Station side labels follow the track convention (left is car-local +X).
        const sign = side === 'left' ? 1 : -1;
        const platformY = this.resolvePlatformY(station, side);
        const outward = this.platformDirection.set(sign, 0, 0).applyQuaternion(this.carRotation);
        const facingTrainYaw = Math.atan2(-outward.x, -outward.z);
        const facingPlatformYaw = Math.atan2(outward.x, outward.z);

        for (const [bay, along] of PASSENGER_DOOR_BAYS.entries()) {
          const doorwayPos = this.carPoint(sign * WORLD_SCALE.TRAIN_CAR_WIDTH / 2, PASSENGER_DOOR_SILL_Y, along);
          const dx = doorwayPos.x - station.position[0];
          const dz = doorwayPos.z - station.position[2];
          if (Math.abs(dx * forward.x + dz * forward.z) > station.platformLength / 2 + 0.12 ||
              Math.hypot(dx, dz) > station.platformLength / 2 + 0.8) continue;

          const stagingPos = this.carPoint(sign * 0.56, 0, along).setY(platformY);
          const exitPos = this.carPoint(sign * 0.72, 0, along).setY(platformY);
          if (station.id === 'STN_MEMORY_GARDENS_UPPER' || station.id === 'STN_MEMORY_GARDENS') {
            const platform = station.id === 'STN_MEMORY_GARDENS_UPPER' ? MEMORY_UPPER_PLATFORM : MEMORY_LOWER_PLATFORM;
            if (stagingPos.x < platform.aisleMinX || stagingPos.x > platform.aisleMaxX ||
                exitPos.x < platform.aisleMinX || exitPos.x > platform.aisleMaxX) continue;
            stagingPos.z = platform.aisleZ;
            exitPos.z = platform.aisleZ;
          } else if (station.id === 'STN_PROCESSOR_SQUARE') {
            if (Math.abs(stagingPos.z - PROCESSOR_PLATFORM.z) > PROCESSOR_PLATFORM.length / 2 - 0.14) continue;
            stagingPos.x = PROCESSOR_PLATFORM.x;
            exitPos.x = PROCESSOR_PLATFORM.x;
          } else if (station.id === 'STN_COPPER_JUNCTION') {
            const platform = LANDMARKS.copperJunctionPlatform;
            if (Math.abs(stagingPos.x - platform.center[0]) > platform.length / 2 - 0.10) continue;
            stagingPos.z = platform.aisleZ;
            exitPos.z = platform.aisleZ;
          }
          anchors.push({
            id: `${train.id}_${station.id}_c${car.carIndex}_b${bay}_${side}`,
            trainId: train.id,
            stationId: station.id,
            carIndex: car.carIndex,
            doorwayPos,
            insidePos: this.carPoint(sign * 0.065, PASSENGER_DOOR_SILL_Y + 0.02, along),
            stagingPos,
            exitPos,
            facingTrainYaw,
            facingPlatformYaw,
            isBoardingOpen,
            canStart: isBoardingOpen && hasTimeToEnter,
          });
        }
      }
    }

    return anchors;
  }

  private carPoint(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z).applyQuaternion(this.carRotation).add(this.carPosition);
  }

  getActiveDoorsForStation(stationId: string): readonly DoorAnchor[] {
    return this.activeByStation.get(stationId)?.doors ?? [];
  }

  getDoorById(doorId: string): DoorAnchor | undefined {
    return this.doorsById.get(doorId);
  }

  /**
   * Finds and reserves the closest open/staging door on the citizen's side of the platform.
   */
  reserveNearestDoor(
    stationId: string,
    citizenId: string,
    x: number,
    z: number
  ): DoorAnchor | null {
    const existingId = this.citizenToDoor.get(citizenId);
    if (existingId) {
      const existing = this.doorsById.get(existingId);
      if (existing && existing.stationId === stationId) {
        return existing;
      }
      this.releaseReservation(citizenId);
    }

    const doors = this.getActiveDoorsForStation(stationId);
    if (doors.length === 0) return null;

    let best: DoorAnchor | null = null;
    let bestDist = Infinity;

    for (const door of doors) {
      if (this.doorReservations.has(door.id)) continue;

      // Ensure citizen never picks a door across the tracks (e.g. Silicon Central North vs South)
      const dxToStaging = door.stagingPos.x - x;
      const dzToStaging = door.stagingPos.z - z;
      const distToStaging = Math.hypot(dxToStaging, dzToStaging);

      const dxToDoor = door.doorwayPos.x - x;
      const dzToDoor = door.doorwayPos.z - z;
      const distToDoor = Math.hypot(dxToDoor, dzToDoor);

      // Citizen must be closer to the platform staging point than to the track interior
      if (distToStaging > distToDoor + 0.18) continue;
      if (distToStaging > 2.6) continue;

      if (distToStaging < bestDist) {
        bestDist = distToStaging;
        best = door;
      }
    }

    if (best) this.reserveDoor(best.id, citizenId);

    return best;
  }

  releaseReservation(citizenId: string): void {
    const doorId = this.citizenToDoor.get(citizenId);
    if (!doorId) return;
    this.doorReservations.delete(doorId);
    this.citizenToDoor.delete(citizenId);
  }

  /**
   * Peeks a free doorway with enough time for an alighting passenger to cross.
   */
  peekAlightingDoor(stationId: string, doorIndexSeed: number): DoorAnchor | null {
    const state = this.activeByStation.get(stationId);
    if (!state || state.doors.length === 0) return null;
    if (state.alightedCount >= state.maxAlighters) return null;

    const openDoors = state.doors.filter(d => d.canStart && !this.doorReservations.has(d.id));
    if (openDoors.length === 0) return null;

    if (state.alightSpawnTimer >= 0.65) {
      return openDoors[doorIndexSeed % openDoors.length];
    }
    return null;
  }

  confirmAlighting(door: DoorAnchor, citizenId: string): void {
    const state = this.activeByStation.get(door.stationId);
    if (!state) return;
    state.alightSpawnTimer = 0;
    state.alightedCount += 1;
    this.reserveDoor(door.id, citizenId);
  }

  private reserveDoor(doorId: string, citizenId: string): void {
    this.doorReservations.set(doorId, citizenId);
    this.citizenToDoor.set(citizenId, doorId);
  }

  getActiveStationIds(): string[] {
    return Array.from(this.activeByStation.keys());
  }

  reset(): void {
    this.activeByStation.clear();
    this.doorReservations.clear();
    this.citizenToDoor.clear();
    this.doorsById.clear();
  }
}
