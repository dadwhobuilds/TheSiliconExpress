import * as THREE from 'three';
import type { SimulationSnapshot, TrainSnapshot } from '@/types/contracts';
import { CAMERA_PRESETS, CASE_BOUNDS, WORLD_SCALE } from '@/core/WorldLayout';

export type TrainCameraMode = 'follow_train' | 'driver';

export interface TrainCameraFrame {
  readonly position: THREE.Vector3;
  readonly target: THREE.Vector3;
  readonly fov: number;
  readonly focusDistance: number;
  readonly aperture: number;
  readonly activeTrainId: string | null;
}

/**
 * Smooth cinematic train tracking controller providing two live modes:
 * - `follow_train`: 3/4 rear-side damped chase camera with case-wall avoidance
 * - `driver`: First-person locomotive windshield perspective gliding down the rails
 */
export class TrainFollowCamera {
  private readonly currentPos = new THREE.Vector3();
  private readonly currentTarget = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredTarget = new THREE.Vector3();

  private readonly leadPos = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly smoothedTangent = new THREE.Vector3(1, 0, 0);

  private currentFov = CAMERA_PRESETS.follow_train.fov;
  private focusDistance = CAMERA_PRESETS.follow_train.dofFocusDistance;
  private aperture = CAMERA_PRESETS.follow_train.dofAperture;
  private initialized = false;
  private lastTrainId: string | null = null;
  private lastMode: TrainCameraMode | null = null;

  reset(): void {
    this.initialized = false;
    this.lastTrainId = null;
    this.lastMode = null;
  }

  /**
   * Computes smoothly damped position, target, FOV, and DoF parameters for the
   * tracked train. Returns null if no trains exist in the snapshot yet.
   */
  update(
    dt: number,
    snapshot: SimulationSnapshot | null,
    requestedTrainId: string | null,
    mode: TrainCameraMode,
    seedPosition?: THREE.Vector3,
    seedTarget?: THREE.Vector3
  ): TrainCameraFrame | null {
    const train = this.resolveTrain(snapshot, requestedTrainId);
    if (!train || train.cars.length === 0) {
      return null;
    }

    const leadCar = train.cars.find((c) => c.isLead) ?? train.cars[0];
    this.leadPos.set(leadCar.position[0], leadCar.position[1], leadCar.position[2]);
    this.tangent.set(leadCar.tangent[0], leadCar.tangent[1], leadCar.tangent[2]);
    if (this.tangent.lengthSq() < 1e-6) {
      this.tangent.set(1, 0, 0);
    } else {
      this.tangent.normalize();
    }

    this.up.set(leadCar.up[0], leadCar.up[1], leadCar.up[2]);
    if (this.up.lengthSq() < 1e-6) {
      this.up.set(0, 1, 0);
    } else {
      this.up.normalize();
    }

    const switchingTarget =
      !this.initialized ||
      this.lastTrainId !== train.id ||
      this.lastMode !== mode;

    if (switchingTarget) {
      this.smoothedTangent.copy(this.tangent);
      if (seedPosition && seedTarget) {
        this.currentPos.copy(seedPosition);
        this.currentTarget.copy(seedTarget);
      }
    } else {
      const tangentAlpha = 1 - Math.exp(-Math.max(0.001, dt) * (mode === 'driver' ? 9.5 : 5.0));
      this.smoothedTangent.lerp(this.tangent, tangentAlpha).normalize();
    }

    // Horizontal right vector perpendicular to travel direction
    this.side.crossVectors(this.smoothedTangent, this.up);
    if (this.side.lengthSq() < 1e-6) {
      this.side.set(0, 0, 1);
    } else {
      this.side.normalize();
    }

    let targetFov: number;
    let targetAperture: number;

    if (mode === 'driver') {
      // Positioned right behind the lead locomotive front windshield looking down the brass rails
      const noseOffset = WORLD_SCALE.TRAIN_CAR_LENGTH * 0.45;
      const cabEyeHeight = WORLD_SCALE.TRAIN_CAR_HEIGHT * 0.66;

      this.desiredPos
        .copy(this.leadPos)
        .addScaledVector(this.smoothedTangent, noseOffset)
        .addScaledVector(this.up, cabEyeHeight);

      this.desiredTarget
        .copy(this.leadPos)
        .addScaledVector(this.smoothedTangent, 4.6)
        .addScaledVector(this.up, cabEyeHeight * 0.72);

      targetFov = CAMERA_PRESETS.driver.fov;
      targetAperture = CAMERA_PRESETS.driver.dofAperture;
    } else {
      // 3/4 rear-side cinematic chase view: choose side pointing toward front/open interior
      // so the camera avoids clipping behind the rear backplane or chassis walls.
      const candidateA = new THREE.Vector3()
        .copy(this.leadPos)
        .addScaledVector(this.smoothedTangent, -3.55)
        .addScaledVector(this.side, 2.05)
        .addScaledVector(this.up, 1.85);

      const candidateB = new THREE.Vector3()
        .copy(this.leadPos)
        .addScaledVector(this.smoothedTangent, -3.55)
        .addScaledVector(this.side, -2.05)
        .addScaledVector(this.up, 1.85);

      // Prefer the candidate with higher Z (closer to viewer / further from rear backplane)
      // and better margin from X walls.
      const score = (p: THREE.Vector3): number => {
        const wallMarginX =
          Math.min(CASE_BOUNDS.interiorMaxX - p.x, p.x - CASE_BOUNDS.interiorMinX);
        const rearMarginZ = p.z - (CASE_BOUNDS.rearBackplaneZ + 0.8);
        return Math.min(wallMarginX, 3.0) * 1.4 + Math.min(rearMarginZ, 6.0) + p.z * 0.25;
      };

      this.desiredPos.copy(score(candidateA) >= score(candidateB) ? candidateA : candidateB);

      // Keep chase camera cleanly clear of backplane and deck
      this.desiredPos.x = THREE.MathUtils.clamp(
        this.desiredPos.x,
        CASE_BOUNDS.interiorMinX + 0.9,
        CASE_BOUNDS.interiorMaxX - 0.9
      );
      this.desiredPos.y = THREE.MathUtils.clamp(
        this.desiredPos.y,
        Math.max(0.75, this.leadPos.y + 0.75),
        CASE_BOUNDS.interiorMaxY - 1.2
      );
      this.desiredPos.z = Math.max(
        this.desiredPos.z,
        CASE_BOUNDS.rearBackplaneZ + 1.15
      );

      // Aim slightly ahead of the lead nose so the train glides cleanly through frame
      this.desiredTarget
        .copy(this.leadPos)
        .addScaledVector(this.smoothedTangent, 0.95)
        .addScaledVector(this.up, 0.36);

      targetFov = CAMERA_PRESETS.follow_train.fov;
      targetAperture = CAMERA_PRESETS.follow_train.dofAperture;
    }

    if (!this.initialized || (switchingTarget && !seedPosition)) {
      this.currentPos.copy(this.desiredPos);
      this.currentTarget.copy(this.desiredTarget);
      this.currentFov = targetFov;
      this.initialized = true;
    } else {
      const posRate = mode === 'driver' ? 14.0 : 4.2;
      const targetRate = mode === 'driver' ? 16.0 : 6.2;
      const posAlpha = 1 - Math.exp(-Math.max(0.001, dt) * posRate);
      const targetAlpha = 1 - Math.exp(-Math.max(0.001, dt) * targetRate);
      const fovAlpha = 1 - Math.exp(-Math.max(0.001, dt) * 4.5);

      this.currentPos.lerp(this.desiredPos, posAlpha);
      this.currentTarget.lerp(this.desiredTarget, targetAlpha);
      this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, fovAlpha);
    }

    this.lastTrainId = train.id;
    this.lastMode = mode;

    this.focusDistance =
      mode === 'driver'
        ? 4.4
        : THREE.MathUtils.clamp(this.currentPos.distanceTo(this.leadPos), 2.0, 18.0);
    this.aperture = targetAperture;

    return {
      position: this.currentPos,
      target: this.currentTarget,
      fov: this.currentFov,
      focusDistance: this.focusDistance,
      aperture: this.aperture,
      activeTrainId: train.id,
    };
  }

  private resolveTrain(
    snapshot: SimulationSnapshot | null,
    requestedTrainId: string | null
  ): TrainSnapshot | null {
    if (!snapshot || snapshot.trains.length === 0) return null;

    if (requestedTrainId) {
      const exact = snapshot.trains.find((t) => t.id === requestedTrainId);
      if (exact && exact.cars.length > 0) return exact;
    }

    // Prefer a moving train with cars
    const moving = snapshot.trains.find((t) => t.cars.length > 0 && t.speed > 0.2);
    if (moving) return moving;

    return snapshot.trains.find((t) => t.cars.length > 0) ?? null;
  }
}
