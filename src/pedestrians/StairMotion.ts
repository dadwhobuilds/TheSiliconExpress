import { CENTRAL_FORECOURT } from '@/core/WorldLayout';
import { MathUtils, type Vector3 } from 'three';

const { topZ, run, steps, terraceHeight, plazaHeight, treadNosing } = CENTRAL_FORECOURT;
const treadDepth = run / steps;
const nosingOverhang = treadNosing.forward + treadNosing.depth / 2;
const nosingTop = treadNosing.height / 2 - treadNosing.inset;

export const STAIR_BOTTOM_LANDING_Z = topZ + run + treadDepth / 2;
export const STAIR_TOP_LANDING_Z = topZ - treadDepth / 2;
export const STAIR_CROUCH = 0.019;

export interface StairPose {
  direction: 1 | -1;
  phase: number;
  leftForward: number;
  leftLift: number;
  rightForward: number;
  rightLift: number;
}

export function stairSurfaceY(z: number): number {
  if (z < topZ - 0.005) return terraceHeight;
  const tread = Math.floor((z - topZ - nosingOverhang) / treadDepth);
  return tread >= steps ? plazaHeight : terraceHeight * (1 - Math.max(tread, 0) / steps) + nosingTop;
}

/** Each half-cycle holds one foot on a tread while the other clears the next nosing. */
export function sampleStairTravel(progress: number, direction: 1 | -1, position: Vector3, pose: StairPose): void {
  const strides = steps + 1;
  const travel = MathUtils.clamp(progress, 0, 1) * strides;
  const step = Math.min(strides - 1, Math.floor(travel));
  const phase = travel - step;
  const startZ = direction === 1 ? STAIR_BOTTOM_LANDING_Z : STAIR_TOP_LANDING_Z;
  const stanceZ = startZ - direction * step * treadDepth;
  const swingStartZ = startZ - direction * Math.max(step - 1, 0) * treadDepth;
  const swingEndZ = stanceZ - direction * treadDepth;
  const swingZ = MathUtils.lerp(swingStartZ, swingEndZ, phase);
  const stanceY = stairSurfaceY(stanceZ);
  const swingBaseY = MathUtils.lerp(stairSurfaceY(swingStartZ), stairSurfaceY(swingEndZ), phase);
  const clearance = Math.sin(phase * Math.PI) * 0.043;
  const swingY = Math.max(swingBaseY + clearance, stairSurfaceY(swingZ) + clearance * 0.4);
  const weight = step === strides - 1 ? MathUtils.lerp(0.5, 1, MathUtils.smoothstep(phase, 0.5, 1)) : 0.5;
  position.z = MathUtils.lerp(stanceZ, swingZ, weight);
  position.y = MathUtils.lerp(stanceY, swingBaseY, weight);
  const stanceForward = (position.z - stanceZ) * direction;
  const swingForward = (position.z - swingZ) * direction;
  const leftStance = step % 2 === 0;
  pose.direction = direction;
  pose.phase = travel * Math.PI;
  pose.leftForward = leftStance ? stanceForward : swingForward;
  pose.leftLift = (leftStance ? stanceY : swingY) - position.y;
  pose.rightForward = leftStance ? swingForward : stanceForward;
  pose.rightLift = (leftStance ? swingY : stanceY) - position.y;
}
