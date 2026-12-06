import * as THREE from 'three';
import {
  ANATOMY_CANON,
  type HeroCharacterRig,
  type InstancedPoseInput,
  type StandingPoseStyle,
} from './CharacterTypes';
import { STAIR_CROUCH, type StairPose } from './StairMotion';

export type CharacterActivity =
  | 'walk'
  | 'stairs'
  | 'idle'
  | 'wait_queue'
  | 'check_watch'
  | 'check_phone'
  | 'look_at_train'
  | 'adjust_luggage'
  | 'chat'
  | 'board_step'
  | 'seated_cafe'
  | 'seated_bench'
  | 'work_console'
  | 'work_clipboard'
  | 'observe_platform';

export interface HeroAnimationParams {
  readonly elapsedTime: number;
  readonly activity: CharacterActivity;
  readonly walkPhase: number;
  readonly speedRatio: number; // 0..1.5
  readonly phaseOffset: number;
  readonly lookTargetYaw: number; // relative yaw in radians [-1.1, +1.1]
  readonly switchReaction: number; // 0..1 pulse when a switch throws
  /** Smooth cross-fade factor in (0..1]; defaults to 1 (immediate pose) for deterministic snapshots. */
  readonly blendAlpha?: number;
  /** Cumulative ground distance traveled in world units (drives rolling suitcase wheel rotation). */
  readonly distanceTraveled?: number;
  /** Optional override for standing contrapposto style (defaults to rig.appearance.standingPose). */
  readonly standingPoseOverride?: StandingPoseStyle;
  readonly stairs?: StairPose;
}

interface Vec3Target {
  x: number;
  y: number;
  z: number;
}

interface TargetRigPose {
  pelvisPos: Vec3Target;
  pelvisRot: Vec3Target;
  torsoRot: Vec3Target;
  neckRot: Vec3Target;
  headRot: Vec3Target;
  leftShoulderRot: Vec3Target;
  leftElbowRot: Vec3Target;
  rightShoulderRot: Vec3Target;
  rightElbowRot: Vec3Target;
  leftHipRot: Vec3Target;
  leftKneeRot: Vec3Target;
  rightHipRot: Vec3Target;
  rightKneeRot: Vec3Target;
  suitcasePos: Vec3Target;
  suitcaseRot: Vec3Target;
  suitcaseWheelAngle: number;
}

interface RigAnimCache {
  readonly lod0PelvisRestY: number;
  readonly lod1PelvisRestY: number;
  readonly suitcaseRestPos: THREE.Vector3;
  lastLod: 0 | 1;
}

const RIG_ANIM_CACHE = new WeakMap<HeroCharacterRig, RigAnimCache>();

// Reusable scratch target pose (zero per-frame heap allocations)
const TARGET_POSE: TargetRigPose = {
  pelvisPos: { x: 0, y: 0, z: 0 },
  pelvisRot: { x: 0, y: 0, z: 0 },
  torsoRot: { x: 0, y: 0, z: 0 },
  neckRot: { x: 0, y: 0, z: 0 },
  headRot: { x: 0, y: 0, z: 0 },
  leftShoulderRot: { x: 0, y: 0, z: 0 },
  leftElbowRot: { x: 0, y: 0, z: 0 },
  rightShoulderRot: { x: 0, y: 0, z: 0 },
  rightElbowRot: { x: 0, y: 0, z: 0 },
  leftHipRot: { x: 0, y: 0, z: 0 },
  leftKneeRot: { x: 0, y: 0, z: 0 },
  rightHipRot: { x: 0, y: 0, z: 0 },
  rightKneeRot: { x: 0, y: 0, z: 0 },
  suitcasePos: { x: 0, y: 0, z: 0 },
  suitcaseRot: { x: 0, y: 0, z: 0 },
  suitcaseWheelAngle: 0,
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function setV3(out: Vec3Target, x: number, y: number, z: number): void {
  out.x = x;
  out.y = y;
  out.z = z;
}

function lerpScalar(curr: number, target: number, alpha: number): number {
  return curr + (target - curr) * alpha;
}

function applyVec3(targetObj: THREE.Vector3 | THREE.Euler, goal: Vec3Target, alpha: number): void {
  if (alpha >= 0.999) {
    targetObj.set(goal.x, goal.y, goal.z);
  } else {
    targetObj.set(
      lerpScalar(targetObj.x, goal.x, alpha),
      lerpScalar(targetObj.y, goal.y, alpha),
      lerpScalar(targetObj.z, goal.z, alpha)
    );
  }
}

/**
 * Full 2-step anatomical stride length in world units for a miniature figure.
 * Synchronizing walkPhase to `distanceMoved / strideLength * 2π` eliminates foot sliding.
 */
export function computeStrideLength(height: number, isElderly = false): number {
  const safeH = Math.max(0.32, height);
  return (isElderly ? 0.74 : 0.88) * safeH;
}

/**
 * Computes exact gait phase increment (radians) matching true ground travel distance.
 */
export function computeWalkPhaseDelta(
  distanceMoved: number,
  height: number,
  isElderly = false
): number {
  if (distanceMoved <= 0) return 0;
  return (distanceMoved / computeStrideLength(height, isElderly)) * Math.PI * 2;
}

function getRigAnimCache(rig: HeroCharacterRig): RigAnimCache {
  let cached = RIG_ANIM_CACHE.get(rig);
  if (!cached) {
    const h = rig.appearance.height;
    const lod0RestY = rig.pelvis.position.y > 0.01 ? rig.pelvis.position.y : rig.hipHeight;
    const lod1RestY = rig.lod1Pelvis.position.y > 0.01 ? rig.lod1Pelvis.position.y : rig.hipHeight;
    const suitcaseRestPos = rig.suitcaseGroup
      ? rig.suitcaseGroup.position.clone()
      : new THREE.Vector3(-0.145 * h, 0, -0.04 * h);
    cached = {
      lod0PelvisRestY: lod0RestY,
      lod1PelvisRestY: lod1RestY,
      suitcaseRestPos,
      lastLod: rig.currentLod,
    };
    RIG_ANIM_CACHE.set(rig, cached);
  }
  return cached;
}

/**
 * Anatomical knee flexion curve (positive X bends shin backward).
 * Peaks during swing phase to clear the ground, adds subtle heel-strike absorption,
 * and extends nearly straight through mid-stance.
 */
function computeWalkKneeFlex(legPhase: number, amp: number, isBoarding: boolean, isElderly: boolean): number {
  const swingBell = Math.pow(Math.max(0, Math.cos(legPhase + 0.35)), 1.65);
  const strikeCushion = Math.pow(Math.max(0, Math.sin(legPhase - 0.15)), 2.2) * 0.2;
  const baseBend = isElderly ? 0.08 : 0.045;
  const maxSwing = (isBoarding ? 0.84 : 0.62) * (isElderly ? 0.75 : 1.0);
  return clamp(baseBend + (swingBell * maxSwing + strikeCushion) * amp, 0.03, 1.15);
}

function aimStairLeg(hip: Vec3Target, knee: Vec3Target, upper: number, lower: number, forward: number, down: number): void {
  const length = clamp(Math.hypot(down, forward), Math.abs(upper - lower) + 0.001, upper + lower - 0.001);
  const bend = Math.acos(clamp((length * length - upper * upper - lower * lower) / (2 * upper * lower), -1, 1));
  hip.x = -Math.atan2(forward, down) - Math.atan2(lower * Math.sin(bend), upper + lower * Math.cos(bend));
  knee.x = bend;
}

/**
 * Computes seated hip & knee angles analytically from rig limb lengths so buttocks rest
 * solidly on the physical seat surface and BOTH shoe soles plant cleanly at y = 0.000.
 */
function solveSeatedLegs(
  rig: HeroCharacterRig,
  seatSurfaceY: number,
  shinTuckAngle: number
): { hipWorldY: number; hipRotX: number; kneeRotX: number } {
  const h = rig.appearance.height;
  const upperLen = Math.max(0.04, rig.upperLegLen || ANATOMY_CANON.upperLegLen * h);
  const lowerLen = Math.max(0.04, rig.lowerLegLen || ANATOMY_CANON.lowerLegLen * h);
  const ankleHeight = Math.max(0.01, rig.hipHeight - upperLen - lowerLen);

  // Hip joint center sits slightly above the physical seat surface (~0.028 * H soft-tissue offset)
  const hipWorldY = seatSurfaceY + 0.028 * h;
  const shinCos = Math.cos(shinTuckAngle);
  const cosHip = clamp((hipWorldY - ankleHeight - lowerLen * shinCos) / upperLen, -0.22, 0.72);
  // Negative rotation.x raises thigh forward (+Z)
  const hipRotX = -Math.acos(cosHip);
  // Positive rotation.x bends shin backward (-Z) so shin sits at +shinTuckAngle from vertical
  const kneeRotX = clamp(-hipRotX + shinTuckAngle, 0.35, 1.85);

  return { hipWorldY, hipRotX, kneeRotX };
}

/**
 * Applies natural contrapposto / asymmetric standing stance to TARGET_POSE before
 * adding activity-specific upper-body gestures. Eliminates rigid "soldier" symmetry.
 */
function applyContrappostoBase(
  pose: TargetRigPose,
  style: StandingPoseStyle,
  rig: HeroCharacterRig,
  t: number,
  phaseOffset: number,
  restPelvisY: number,
  clampedLook: number
): void {
  const h = rig.appearance.height;
  const isElderly =
    rig.appearance.archetype === 'elderly_commuter' || rig.appearance.build === 'elderly';
  const elderlyLean = isElderly ? 0.08 : 0.0;
  const breathe = Math.sin(t * 1.35 + phaseOffset);
  const weightShift = Math.sin(t * 0.42 + phaseOffset * 1.3);

  // Default gentle contrapposto direction based on style
  const shiftSign =
    style === 'contrapposto_left'
      ? 1
      : style === 'contrapposto_right'
        ? -1
        : style === 'hand_in_pocket'
          ? rig.propHand === 'left'
            ? -1
            : 1
          : style === 'looking_over_shoulder'
            ? 1
            : weightShift >= 0
              ? 1
              : -1;

  const shiftMag =
    style === 'observational'
      ? 0.35
      : style === 'relaxed'
        ? 0.55 + Math.abs(weightShift) * 0.35
        : 0.85;

  // Pelvis lateral weight shift + gentle vertical drop when hip tilts
  const latShift = shiftSign * 0.017 * h * shiftMag;
  pose.pelvisPos.x = latShift + weightShift * 0.003 * h;
  pose.pelvisPos.y = restPelvisY - 0.006 * h * shiftMag + breathe * 0.0012 * h;
  pose.pelvisPos.z = 0;

  pose.pelvisRot.x = 0;
  pose.pelvisRot.y = shiftSign * 0.055 * shiftMag;
  pose.pelvisRot.z = -shiftSign * 0.046 * shiftMag;

  // Counter-tilt spine so shoulders stay balanced over support foot
  pose.torsoRot.x = elderlyLean + 0.015 + breathe * 0.012;
  pose.torsoRot.y = -shiftSign * 0.05 * shiftMag + clampedLook * 0.14;
  pose.torsoRot.z = shiftSign * 0.044 * shiftMag;

  // Stance leg straight & planted; relaxed leg subtly advanced with clear unlocked knee bend
  if (shiftSign > 0) {
    // Weight on left leg; right leg relaxed
    setV3(pose.leftHipRot, 0.02, 0.03, -0.03 * shiftMag);
    setV3(pose.leftKneeRot, 0.03, 0, 0);
    setV3(pose.rightHipRot, -0.11 * shiftMag, -0.11 * shiftMag, 0.035 * shiftMag);
    setV3(pose.rightKneeRot, 0.23 * shiftMag, 0, 0);
  } else {
    // Weight on right leg; left leg relaxed
    setV3(pose.rightHipRot, 0.02, -0.03, 0.03 * shiftMag);
    setV3(pose.rightKneeRot, 0.03, 0, 0);
    setV3(pose.leftHipRot, -0.11 * shiftMag, 0.11 * shiftMag, -0.035 * shiftMag);
    setV3(pose.leftKneeRot, 0.23 * shiftMag, 0, 0);
  }

  // Relaxed natural arms with soft anatomical elbow curl (never rigid vertical sticks)
  const leftCarrying = rig.propHand === 'left' || rig.propHand === 'both';
  const rightCarrying = rig.propHand === 'right' || rig.propHand === 'both';
  const armBreathe = breathe * 0.015;

  setV3(
    pose.leftShoulderRot,
    leftCarrying ? -0.05 : 0.02 + armBreathe,
    0,
    leftCarrying ? 0.11 : 0.08 + armBreathe * 0.5
  );
  setV3(pose.leftElbowRot, leftCarrying ? -0.16 : -0.14 - armBreathe, 0, 0);

  if (rig.suitcaseGroup) {
    // Right hand rests naturally down & slightly back directly on the rolling suitcase's top grip bar
    setV3(pose.rightShoulderRot, 0.14, 0, -0.12);
    setV3(pose.rightElbowRot, -0.06, 0, 0);
    setV3(pose.suitcasePos, pose.suitcasePos.x, pose.suitcasePos.y, -0.034 * h);
  } else {
    setV3(
      pose.rightShoulderRot,
      rightCarrying ? -0.05 : -0.02 - armBreathe,
      0,
      rightCarrying ? -0.11 : -0.08 - armBreathe * 0.5
    );
    setV3(pose.rightElbowRot, rightCarrying ? -0.16 : -0.15 - armBreathe, 0, 0);
  }

  // Specialize standing pose accents
  if (style === 'hand_in_pocket') {
    if (!leftCarrying) {
      setV3(pose.leftShoulderRot, 0.13, 0, 0.11);
      setV3(pose.leftElbowRot, -0.42, 0, -0.24);
    } else if (!rightCarrying && !rig.suitcaseGroup) {
      setV3(pose.rightShoulderRot, 0.13, 0, -0.11);
      setV3(pose.rightElbowRot, -0.42, 0, 0.24);
    }
  } else if (style === 'looking_over_shoulder') {
    const turnDir = clampedLook >= 0 ? 1 : -1;
    pose.torsoRot.y += turnDir * 0.20;
    setV3(pose.neckRot, 0.02, turnDir * 0.20 + clampedLook * 0.2, 0);
    setV3(pose.headRot, -0.02 + breathe * 0.015, turnDir * 0.30 + clampedLook * 0.35, -turnDir * 0.04);
  } else if (style === 'observational') {
    // Authoritative railway supervisor / engineer stance
    setV3(pose.leftHipRot, -0.02, 0.05, 0.04);
    setV3(pose.rightHipRot, -0.02, -0.05, -0.04);
    setV3(pose.leftKneeRot, 0.04, 0, 0);
    setV3(pose.rightKneeRot, 0.04, 0, 0);
    pose.torsoRot.x = elderlyLean - 0.015 + breathe * 0.01;
    if (!rightCarrying && !rig.suitcaseGroup) {
      // Relaxed right hand resting comfortably near waist/hip
      setV3(pose.rightShoulderRot, 0.12, 0, -0.11);
      setV3(pose.rightElbowRot, -0.38, 0, 0.18);
    }
  } else if (style === 'watching_train') {
    pose.torsoRot.x = elderlyLean + 0.035 + breathe * 0.01;
    pose.torsoRot.y = clampedLook * 0.22;
  }

  // Handbag forearm crook adjustment for feminine coat / handbag holders
  if (rig.appearance.prop === 'handbag') {
    if (rig.propHand === 'left') {
      setV3(pose.leftShoulderRot, -0.14, -0.08, 0.10);
      setV3(pose.leftElbowRot, -0.38, 0, 0);
    } else if (rig.propHand === 'right') {
      setV3(pose.rightShoulderRot, -0.14, 0.08, -0.10);
      setV3(pose.rightElbowRot, -0.38, 0, 0);
    }
  }
}

/**
 * Applies expressive procedural skeletal animation to a dual-LOD Hero Articulated Figurine.
 * - LOD 0 (`rig.currentLod === 0`): Full 10-bone anatomical rig (pelvis, torso, neck, head,
 *   left/right shoulders + elbows, left/right hips + knees, trailing suitcase & spinning wheels).
 * - LOD 1 (`rig.currentLod === 1`): Lightweight 6-bone sculpted rig matching the same gait & posture.
 * Supports smooth cross-fading via `blendAlpha` so transitions never snap robotically.
 */
export function applyHeroAnimation(rig: HeroCharacterRig, params: HeroAnimationParams): void {
  const {
    elapsedTime: t,
    activity,
    walkPhase,
    speedRatio,
    phaseOffset,
    lookTargetYaw,
    switchReaction,
    blendAlpha,
    distanceTraveled,
    standingPoseOverride,
    stairs,
  } = params;

  const cache = getRigAnimCache(rig);
  const h = rig.appearance.height;
  const restPelvisY = cache.lod0PelvisRestY;
  const pelvisAboveHip = restPelvisY - rig.hipHeight;
  const clampedLook = clamp(lookTargetYaw, -1.05, 1.05);
  const isElderly =
    rig.appearance.archetype === 'elderly_commuter' || rig.appearance.build === 'elderly';
  const elderlyLean = isElderly ? 0.085 : 0.0;
  const standingStyle = standingPoseOverride ?? rig.appearance.standingPose;

  // Reset scratch pose cleanly
  setV3(TARGET_POSE.pelvisPos, 0, restPelvisY, 0);
  setV3(TARGET_POSE.pelvisRot, 0, 0, 0);
  setV3(TARGET_POSE.torsoRot, elderlyLean, 0, 0);
  setV3(TARGET_POSE.neckRot, 0, 0, 0);
  setV3(TARGET_POSE.headRot, 0, 0, 0);
  setV3(TARGET_POSE.leftShoulderRot, 0, 0, 0.08);
  setV3(TARGET_POSE.leftElbowRot, -0.14, 0, 0);
  setV3(TARGET_POSE.rightShoulderRot, 0, 0, -0.08);
  setV3(TARGET_POSE.rightElbowRot, -0.14, 0, 0);
  setV3(TARGET_POSE.leftHipRot, 0, 0, 0);
  setV3(TARGET_POSE.leftKneeRot, 0.03, 0, 0);
  setV3(TARGET_POSE.rightHipRot, 0, 0, 0);
  setV3(TARGET_POSE.rightKneeRot, 0.03, 0, 0);
  setV3(
    TARGET_POSE.suitcasePos,
    cache.suitcaseRestPos.x,
    cache.suitcaseRestPos.y,
    cache.suitcaseRestPos.z
  );
  setV3(TARGET_POSE.suitcaseRot, 0, 0, 0);

  const wheelRadius = Math.max(0.004, 0.017 * h);
  const strideLen = computeStrideLength(h, isElderly);
  const effectiveDist =
    distanceTraveled !== undefined ? distanceTraveled : (walkPhase / (Math.PI * 2)) * strideLen;
  TARGET_POSE.suitcaseWheelAngle = effectiveDist / wheelRadius;

  switch (activity) {
    case 'stairs': {
      if (!stairs) break;
      const localScale = rig.lod0Group.scale.y * rig.root.scale.y;
      const leftForward = stairs.leftForward / localScale;
      const rightForward = stairs.rightForward / localScale;
      const leftLift = stairs.leftLift / localScale;
      const rightLift = stairs.rightLift / localScale;
      const leg = rig.upperLegLen + rig.lowerLegLen;
      const reach = leg - 0.001;
      const leftReach = leftLift + Math.sqrt(Math.max(0, reach * reach - leftForward ** 2));
      const rightReach = rightLift + Math.sqrt(Math.max(0, reach * reach - rightForward ** 2));
      const ankleToHip = Math.min(leg - STAIR_CROUCH / localScale, leftReach, rightReach);
      TARGET_POSE.pelvisPos.y = restPelvisY - leg + ankleToHip;
      TARGET_POSE.torsoRot.x = stairs.direction === 1 ? 0.18 + elderlyLean : 0.055 + elderlyLean;
      TARGET_POSE.headRot.x = stairs.direction === 1 ? -0.10 : 0.10;
      const swing = Math.sin(stairs.phase) * 0.21;
      TARGET_POSE.leftShoulderRot.x = rig.propHand === 'left' ? -0.27 : swing;
      TARGET_POSE.rightShoulderRot.x = rig.propHand === 'right' ? -0.27 : -swing;
      TARGET_POSE.leftElbowRot.x = -0.38;
      TARGET_POSE.rightElbowRot.x = -0.38;
      aimStairLeg(TARGET_POSE.leftHipRot, TARGET_POSE.leftKneeRot,
        rig.upperLegLen, rig.lowerLegLen, leftForward, ankleToHip - leftLift);
      aimStairLeg(TARGET_POSE.rightHipRot, TARGET_POSE.rightKneeRot,
        rig.upperLegLen, rig.lowerLegLen, rightForward, ankleToHip - rightLift);
      if (rig.suitcaseGroup) {
        // Carry the case over the treads instead of trailing its wheels through the risers.
        setV3(TARGET_POSE.suitcasePos, cache.suitcaseRestPos.x, cache.suitcaseRestPos.y + 0.073, 0);
      }
      break;
    }
    case 'walk':
    case 'board_step': {
      const isBoarding = activity === 'board_step';
      const amp = clamp(speedRatio, 0.25, 1.35);
      const elderlyAmp = isElderly ? 0.74 : 1.0;
      const stepScale = isBoarding ? 1.12 : 1.0;

      const phaseL = walkPhase;
      const phaseR = walkPhase + Math.PI;
      const sinL = Math.sin(phaseL);
      const cosL = Math.cos(phaseL);
      const sinR = -sinL;

      // Grounded vertical pelvis bounce (dips subtly on double-support so planted feet stay on ground)
      const strideDrop = (isBoarding ? 0.012 : 0.016) * h * amp * elderlyAmp;
      const bounce = Math.cos(walkPhase * 2) * (isBoarding ? 0.014 : 0.010) * h * amp * elderlyAmp;
      TARGET_POSE.pelvisPos.x = -cosL * 0.009 * h * amp * elderlyAmp;
      TARGET_POSE.pelvisPos.y = restPelvisY - strideDrop + bounce;
      TARGET_POSE.pelvisPos.z = 0;

      // Pelvic yaw (advancing hip leads) + gentle coronal tilt
      TARGET_POSE.pelvisRot.y = -sinL * 0.065 * amp * elderlyAmp;
      TARGET_POSE.pelvisRot.z = cosL * 0.024 * amp * elderlyAmp;

      // Natural forward momentum lean + spinal counter-rotation against pelvis
      TARGET_POSE.torsoRot.x = (isBoarding ? 0.095 : 0.045) * amp + elderlyLean;
      TARGET_POSE.torsoRot.y = sinL * 0.085 * amp * elderlyAmp;
      TARGET_POSE.torsoRot.z = -cosL * 0.018 * amp * elderlyAmp;

      // Full upper + lower leg gait (negative hip.x swings thigh forward; positive knee.x bends shin back)
      const hipAmp = 0.46 * amp * stepScale * elderlyAmp;
      setV3(TARGET_POSE.leftHipRot, -sinL * hipAmp, 0, 0);
      setV3(TARGET_POSE.rightHipRot, -sinR * hipAmp, 0, 0);

      setV3(
        TARGET_POSE.leftKneeRot,
        computeWalkKneeFlex(phaseL, amp, isBoarding, isElderly),
        0,
        0
      );
      setV3(
        TARGET_POSE.rightKneeRot,
        computeWalkKneeFlex(phaseR, amp, isBoarding, isElderly),
        0,
        0
      );

      // Opposite arm swing with anatomical elbow flexion (bends more on forward swing, relaxes on back swing)
      const prop = rig.appearance.prop;
      const leftCarrying = rig.propHand === 'left' || rig.propHand === 'both';
      const rightCarrying = rig.propHand === 'right' || rig.propHand === 'both';

      // Left arm opposes left leg (swings forward when sinL < 0 -> positive sinL swings back)
      if (prop === 'phone' && leftCarrying) {
        setV3(TARGET_POSE.leftShoulderRot, -0.48 + sinL * 0.04, -0.34, 0.05);
        setV3(TARGET_POSE.leftElbowRot, -1.04, 0, -0.08);
      } else if (prop === 'handbag' && leftCarrying) {
        setV3(TARGET_POSE.leftShoulderRot, -0.14 + sinL * 0.08, -0.06, 0.11);
        setV3(TARGET_POSE.leftElbowRot, -0.40 - Math.max(0, -sinL) * 0.1, 0, 0);
      } else {
        const leftArmAmp = (leftCarrying ? 0.11 : 0.36 * amp) * elderlyAmp;
        const leftSwing = sinL * leftArmAmp; // negative = forward
        const leftForwardAmt = Math.max(0, -sinL) * amp;
        setV3(
          TARGET_POSE.leftShoulderRot,
          leftSwing,
          0,
          leftCarrying ? 0.12 : 0.08
        );
        setV3(
          TARGET_POSE.leftElbowRot,
          leftCarrying ? -0.16 : -0.14 - leftForwardAmt * 0.34,
          0,
          0
        );
      }

      // Right arm (with special rolling suitcase trailing alignment)
      if (rig.suitcaseGroup) {
        // Right arm reaches cleanly back to hold telescoping suitcase handle
        setV3(TARGET_POSE.rightShoulderRot, 0.26 - sinL * 0.05, 0, -0.11);
        setV3(TARGET_POSE.rightElbowRot, -0.14 + Math.max(0, sinL) * 0.05, 0, 0);
        // Trailing suitcase rolls behind hand with rear wheels grounded and handle angled forward into palm
        setV3(
          TARGET_POSE.suitcasePos,
          cache.suitcaseRestPos.x,
          cache.suitcaseRestPos.y,
          -0.145 * h
        );
        setV3(TARGET_POSE.suitcaseRot, 0.24, 0, -cosL * 0.015);
      } else if (prop === 'phone' && rightCarrying) {
        setV3(TARGET_POSE.rightShoulderRot, -0.52 - sinL * 0.04, 0.36, -0.05);
        setV3(TARGET_POSE.rightElbowRot, -1.06, 0, 0.08);
      } else if (prop === 'handbag' && rightCarrying) {
        setV3(TARGET_POSE.rightShoulderRot, -0.14 - sinL * 0.08, 0.06, -0.11);
        setV3(TARGET_POSE.rightElbowRot, -0.40 - Math.max(0, sinL) * 0.1, 0, 0);
      } else {
        const rightArmAmp = (rightCarrying ? 0.10 : 0.36 * amp) * elderlyAmp;
        const rightSwing = -sinL * rightArmAmp; // negative = forward when sinL > 0
        const rightForwardAmt = Math.max(0, sinL) * amp;
        setV3(
          TARGET_POSE.rightShoulderRot,
          rightSwing,
          0,
          rightCarrying ? -0.12 : -0.08
        );
        setV3(
          TARGET_POSE.rightElbowRot,
          rightCarrying ? -0.16 : -0.14 - rightForwardAmt * 0.34,
          0,
          0
        );
      }

      // Head & neck stabilization with organic glance toward nearby trains
      const headLookYaw = clampedLook * 0.55 + Math.sin(t * 0.65 + phaseOffset) * 0.075;
      const headPitch =
        prop === 'phone'
          ? 0.28 + Math.sin(walkPhase * 2) * 0.02
          : isBoarding
            ? 0.09
            : Math.sin(walkPhase * 2) * 0.022 - elderlyLean * 0.35;
      setV3(TARGET_POSE.neckRot, headPitch * 0.35, headLookYaw * 0.35, 0);
      setV3(TARGET_POSE.headRot, headPitch * 0.65, headLookYaw * 0.65, 0);
      break;
    }

    case 'check_watch': {
      applyContrappostoBase(TARGET_POSE, 'contrapposto_left', rig, t, phaseOffset, restPelvisY, clampedLook);
      const tap = Math.max(0, Math.sin(t * 3.6 + phaseOffset));
      const glanceUp = Math.sin(t * 0.72 + phaseOffset) > 0.62 ? 1 : 0;

      TARGET_POSE.torsoRot.y += 0.06;
      TARGET_POSE.torsoRot.x += 0.03;

      // Left arm raised cleanly INWARD across chest (negative shoulder.y adducts forward forearm toward midline!)
      setV3(TARGET_POSE.leftShoulderRot, -0.54, -0.46, 0.05);
      setV3(TARGET_POSE.leftElbowRot, -1.26, 0, -0.14);

      // Head tilts down directly toward left wrist, periodically glancing up at crossing/train
      const pitch = glanceUp ? -0.04 : 0.35;
      const yaw = glanceUp ? clampedLook * 0.72 : 0.10;
      setV3(TARGET_POSE.neckRot, pitch * 0.35, yaw * 0.35, 0);
      setV3(TARGET_POSE.headRot, pitch * 0.65, yaw * 0.65, 0);

      // Right hand rests directly on rolling suitcase grip handle or naturally relaxed at side
      if (rig.suitcaseGroup) {
        setV3(TARGET_POSE.rightShoulderRot, 0.14, 0, -0.12);
        setV3(TARGET_POSE.rightElbowRot, -0.06, 0, 0);
        setV3(TARGET_POSE.suitcasePos, cache.suitcaseRestPos.x, cache.suitcaseRestPos.y, -0.034 * h);
      } else {
        setV3(TARGET_POSE.rightShoulderRot, 0.02, 0, -0.09);
        setV3(TARGET_POSE.rightElbowRot, -0.16, 0, 0);
      }

      // Subtle impatient foot/knee tap on relaxed right leg
      TARGET_POSE.rightHipRot.x -= tap * 0.04;
      TARGET_POSE.rightKneeRot.x += tap * 0.06;
      break;
    }

    case 'check_phone': {
      applyContrappostoBase(TARGET_POSE, 'contrapposto_right', rig, t, phaseOffset, restPelvisY, clampedLook);
      const breathe = Math.sin(t * 1.4 + phaseOffset);
      const glanceUp = Math.sin(t * 0.55 + phaseOffset * 1.9) > 0.78 ? 1 : 0;

      TARGET_POSE.torsoRot.x += 0.04;

      // Right shoulder + bent elbow brought cleanly INWARD in front of chest (positive shoulder.y adducts toward midline!)
      setV3(TARGET_POSE.rightShoulderRot, -0.54, 0.44, -0.04);
      setV3(TARGET_POSE.rightElbowRot, -1.16 + breathe * 0.025, 0, 0.10);

      // Left arm hangs relaxed or supports lightly near waist (negative shoulder.y adducts inward)
      if (rig.propHand !== 'left') {
        setV3(TARGET_POSE.leftShoulderRot, -0.14, -0.20, 0.07);
        setV3(TARGET_POSE.leftElbowRot, -0.38, 0, -0.06);
      }

      const pitch = glanceUp ? -0.02 : 0.36 + breathe * 0.022;
      const yaw = glanceUp ? clampedLook * 0.65 : -0.04 + Math.sin(t * 0.5 + phaseOffset) * 0.04;
      setV3(TARGET_POSE.neckRot, pitch * 0.35, yaw * 0.35, 0);
      setV3(TARGET_POSE.headRot, pitch * 0.65, yaw * 0.65, 0);
      break;
    }

    case 'look_at_train': {
      applyContrappostoBase(TARGET_POSE, standingStyle, rig, t, phaseOffset, restPelvisY, clampedLook);
      const breathe = Math.sin(t * 1.2 + phaseOffset);

      TARGET_POSE.torsoRot.y = clampedLook * 0.28 + Math.sin(t * 0.45 + phaseOffset) * 0.03;
      const headYaw = clampedLook * 0.72;
      const headPitch = -0.035 + breathe * 0.018;
      setV3(TARGET_POSE.neckRot, headPitch * 0.35, headYaw * 0.35, 0);
      setV3(TARGET_POSE.headRot, headPitch * 0.65, headYaw * 0.65, 0);
      break;
    }

    case 'observe_platform': {
      applyContrappostoBase(TARGET_POSE, 'observational', rig, t, phaseOffset, restPelvisY, clampedLook);
      const scan = Math.sin(t * 0.52 + phaseOffset) * 0.34;
      const headYaw = clamp(clampedLook * 0.58 + scan * 0.45, -0.95, 0.95);
      const breathe = Math.sin(t * 1.15 + phaseOffset);

      if (rig.appearance.prop === 'clipboard') {
        // Clipboard elbow relaxed and tucked naturally close to torso (negative shoulder.y adducts inward)
        setV3(TARGET_POSE.leftShoulderRot, -0.26, -0.26, 0.06);
        setV3(TARGET_POSE.leftElbowRot, -1.16, 0, -0.10);
      }

      setV3(TARGET_POSE.neckRot, (-0.02 + breathe * 0.015) * 0.35, headYaw * 0.35, 0);
      setV3(TARGET_POSE.headRot, (-0.02 + breathe * 0.015) * 0.65, headYaw * 0.65, 0);
      break;
    }

    case 'adjust_luggage': {
      applyContrappostoBase(TARGET_POSE, 'contrapposto_left', rig, t, phaseOffset, restPelvisY, clampedLook);
      const pulse = Math.sin(t * 2.1 + phaseOffset);
      TARGET_POSE.torsoRot.z = -0.075 - pulse * 0.028;
      TARGET_POSE.torsoRot.x += 0.085;
      setV3(TARGET_POSE.rightShoulderRot, 0.10 + pulse * 0.06, 0.04, -0.14);
      setV3(TARGET_POSE.rightElbowRot, -0.16 + pulse * 0.06, 0, 0);
      setV3(TARGET_POSE.neckRot, 0.09, -0.1, 0);
      setV3(TARGET_POSE.headRot, 0.15, -0.18, 0);
      if (rig.suitcaseGroup) {
        TARGET_POSE.suitcaseRot.z = pulse * 0.04;
      }
      break;
    }

    case 'chat': {
      applyContrappostoBase(TARGET_POSE, standingStyle, rig, t, phaseOffset, restPelvisY, clampedLook);
      const gesture = Math.sin(t * 2.8 + phaseOffset);
      const nod = Math.sin(t * 2.1 + phaseOffset * 1.7);

      TARGET_POSE.torsoRot.y = clampedLook * 0.32;
      setV3(TARGET_POSE.neckRot, nod * 0.035, clampedLook * 0.18, 0);
      setV3(TARGET_POSE.headRot, nod * 0.065, clampedLook * 0.30, gesture * 0.03);

      if (rig.propHand !== 'left') {
        setV3(TARGET_POSE.leftShoulderRot, -0.34 + gesture * 0.12, -0.22, 0.06);
        setV3(TARGET_POSE.leftElbowRot, -0.88 - gesture * 0.20, 0, -0.08);
      }
      if (rig.propHand !== 'right' && !rig.suitcaseGroup) {
        setV3(TARGET_POSE.rightShoulderRot, -0.22 - gesture * 0.08, 0.18, -0.07);
        setV3(TARGET_POSE.rightElbowRot, -0.62 + gesture * 0.14, 0, 0.08);
      }
      break;
    }

    case 'seated_cafe':
    case 'seated_bench': {
      const isCafe = activity === 'seated_cafe';
      const sway = Math.sin(t * 0.85 + phaseOffset);
      const breathe = Math.sin(t * 1.3 + phaseOffset);
      const sip = isCafe ? Math.max(0, Math.sin(t * 0.55 + phaseOffset) - 0.65) * 2.5 : 0;

      // Exact analytic hip + knee solve from rig limb dimensions -> buttocks on seat, BOTH shoes on y = 0!
      const seatY = isCafe ? 0.102 : 0.098;
      const solved = solveSeatedLegs(rig, seatY, isCafe ? 0.05 : 0.04);
      setV3(TARGET_POSE.pelvisPos, 0, solved.hipWorldY + pelvisAboveHip, 0);
      setV3(TARGET_POSE.pelvisRot, 0, 0, 0);

      // Slight organic asymmetry in knees so seated people look relaxed, not rigid mannequins
      setV3(TARGET_POSE.leftHipRot, solved.hipRotX, 0.06, 0.04);
      setV3(TARGET_POSE.leftKneeRot, solved.kneeRotX, 0, 0);
      setV3(TARGET_POSE.rightHipRot, solved.hipRotX + 0.03, -0.05, -0.04);
      setV3(TARGET_POSE.rightKneeRot, Math.max(0.35, solved.kneeRotX - 0.04), 0, 0);

      TARGET_POSE.torsoRot.x = (isCafe ? 0.07 : -0.04) + elderlyLean * 0.5 + breathe * 0.012;
      TARGET_POSE.torsoRot.y = sway * 0.055;

      if (isCafe) {
        // Forearms resting cleanly inward toward bistro table; right hand periodically raises coffee cup
        setV3(TARGET_POSE.leftShoulderRot, -0.44, -0.18, 0.07);
        setV3(TARGET_POSE.leftElbowRot, -0.96, 0, -0.08);
        setV3(TARGET_POSE.rightShoulderRot, -0.46 - sip * 0.24, 0.20, -0.07);
        setV3(TARGET_POSE.rightElbowRot, -1.04 - sip * 0.34, 0, 0.08);
      } else {
        // Relaxed bench posture with hands resting inward on lap / handbag
        setV3(TARGET_POSE.leftShoulderRot, -0.18, -0.16, 0.10);
        setV3(TARGET_POSE.leftElbowRot, -0.78, 0, -0.08);
        setV3(TARGET_POSE.rightShoulderRot, -0.22, 0.16, -0.10);
        setV3(TARGET_POSE.rightElbowRot, -0.82, 0, 0.08);
      }

      const headYaw = clampedLook * 0.52 + Math.sin(t * 0.52 + phaseOffset) * 0.18;
      const headPitch = 0.04 - sip * 0.12 + breathe * 0.015;
      setV3(TARGET_POSE.neckRot, headPitch * 0.35, headYaw * 0.35, 0);
      setV3(TARGET_POSE.headRot, headPitch * 0.65, headYaw * 0.65, 0);
      break;
    }

    case 'work_console': {
      // Technician seated on engineer stool (~0.14 above apron), leaning toward brass gauges & levers
      const workCycle = Math.sin(t * 2.4 + phaseOffset);
      const dialCycle = Math.cos(t * 3.6 + phaseOffset * 1.3);
      const react = clamp(switchReaction, 0, 1);

      const solved = solveSeatedLegs(rig, 0.14, 0.14);
      setV3(TARGET_POSE.pelvisPos, 0, solved.hipWorldY + pelvisAboveHip, 0);
      setV3(TARGET_POSE.pelvisRot, 0, 0, 0);

      setV3(TARGET_POSE.leftHipRot, solved.hipRotX, 0.09, 0.05);
      setV3(TARGET_POSE.leftKneeRot, solved.kneeRotX, 0, 0);
      setV3(TARGET_POSE.rightHipRot, solved.hipRotX, -0.09, -0.05);
      setV3(TARGET_POSE.rightKneeRot, solved.kneeRotX, 0, 0);

      // Leaning slightly forward toward illuminated panel, reacting sharply on switch throw
      TARGET_POSE.torsoRot.x = 0.16 + react * 0.08;
      TARGET_POSE.torsoRot.y = workCycle * 0.055;

      // Articulated elbows reaching cleanly inward onto console gauges & brass levers
      setV3(TARGET_POSE.leftShoulderRot, -0.66 + workCycle * 0.08, -0.14, 0.07);
      setV3(TARGET_POSE.leftElbowRot, -0.82 - workCycle * 0.10, 0, -0.06);

      setV3(TARGET_POSE.rightShoulderRot, -0.72 - react * 0.28 + dialCycle * 0.09, 0.14, -0.07);
      setV3(TARGET_POSE.rightElbowRot, -0.78 - react * 0.22 + dialCycle * 0.08, 0, 0.06);

      const headPitch = 0.16 - react * 0.22;
      const headYaw = react * clampedLook * 0.58 + Math.sin(t * 0.9 + phaseOffset) * 0.14;
      setV3(TARGET_POSE.neckRot, headPitch * 0.35, headYaw * 0.35, 0);
      setV3(TARGET_POSE.headRot, headPitch * 0.65, headYaw * 0.65, 0);
      break;
    }

    case 'work_clipboard': {
      // Standing maintenance engineer / supervisor cradling clipboard close to torso & taking notes
      applyContrappostoBase(TARGET_POSE, 'observational', rig, t, phaseOffset, restPelvisY, clampedLook);
      const writeOsc = Math.sin(t * 4.2 + phaseOffset);
      const glance = Math.sin(t * 0.72 + phaseOffset);

      TARGET_POSE.torsoRot.y = glance > 0.3 ? 0.12 : -0.06;
      TARGET_POSE.torsoRot.x += 0.035;

      // Left arm cradles clipboard close to torso (negative shoulder.y adducts inward); right arm writes
      setV3(TARGET_POSE.leftShoulderRot, -0.28, -0.26, 0.06);
      setV3(TARGET_POSE.leftElbowRot, -1.16, 0, -0.10);

      setV3(TARGET_POSE.rightShoulderRot, -0.34 + writeOsc * 0.05, 0.34, -0.05);
      setV3(TARGET_POSE.rightElbowRot, -1.12 + writeOsc * 0.08, 0, 0.12);

      const headPitch = glance > 0.3 ? -0.02 : 0.26;
      const headYaw = glance > 0.3 ? clampedLook * 0.48 : 0.12;
      setV3(TARGET_POSE.neckRot, headPitch * 0.35, headYaw * 0.35, 0);
      setV3(TARGET_POSE.headRot, headPitch * 0.65, headYaw * 0.65, 0);
      break;
    }

    case 'idle':
    case 'wait_queue':
    default: {
      // Check if standingPose itself encodes phone/watch check during idle standing
      if (standingStyle === 'checking_phone') {
        applyHeroAnimation(rig, { ...params, activity: 'check_phone' });
        return;
      }
      if (standingStyle === 'checking_watch') {
        applyHeroAnimation(rig, { ...params, activity: 'check_watch' });
        return;
      }

      applyContrappostoBase(TARGET_POSE, standingStyle, rig, t, phaseOffset, restPelvisY, clampedLook);

      if (standingStyle !== 'looking_over_shoulder') {
        const glance = Math.sin(t * 0.55 + phaseOffset * 2.1);
        const headYaw = clampedLook * 0.48 + glance * 0.22;
        const headPitch = Math.sin(t * 0.4 + phaseOffset) * 0.045;
        setV3(TARGET_POSE.neckRot, headPitch * 0.35, headYaw * 0.35, 0);
        setV3(TARGET_POSE.headRot, headPitch * 0.65, headYaw * 0.65, 0);
      }
      break;
    }
  }

  // If LOD switched since last frame, snap cleanly so the newly visible rig matches immediately
  const lodChanged = cache.lastLod !== rig.currentLod;
  cache.lastLod = rig.currentLod;
  const alpha = lodChanged || stairs ? 1.0 : clamp(blendAlpha ?? 1.0, 0.05, 1.0);

  if (rig.currentLod === 0) {
    applyVec3(rig.pelvis.position, TARGET_POSE.pelvisPos, alpha);
    applyVec3(rig.pelvis.rotation, TARGET_POSE.pelvisRot, alpha);
    applyVec3(rig.torso.rotation, TARGET_POSE.torsoRot, alpha);
    applyVec3(rig.neck.rotation, TARGET_POSE.neckRot, alpha);
    applyVec3(rig.head.rotation, TARGET_POSE.headRot, alpha);

    applyVec3(rig.leftShoulder.rotation, TARGET_POSE.leftShoulderRot, alpha);
    applyVec3(rig.leftElbow.rotation, TARGET_POSE.leftElbowRot, alpha);
    applyVec3(rig.rightShoulder.rotation, TARGET_POSE.rightShoulderRot, alpha);
    applyVec3(rig.rightElbow.rotation, TARGET_POSE.rightElbowRot, alpha);

    applyVec3(rig.leftHip.rotation, TARGET_POSE.leftHipRot, alpha);
    applyVec3(rig.leftKnee.rotation, TARGET_POSE.leftKneeRot, alpha);
    applyVec3(rig.rightHip.rotation, TARGET_POSE.rightHipRot, alpha);
    applyVec3(rig.rightKnee.rotation, TARGET_POSE.rightKneeRot, alpha);
    rig.leftAnkle.rotation.x = stairs ? -rig.leftHip.rotation.x - rig.leftKnee.rotation.x : 0;
    rig.rightAnkle.rotation.x = stairs ? -rig.rightHip.rotation.x - rig.rightKnee.rotation.x : 0;

    if (rig.suitcaseGroup) {
      applyVec3(rig.suitcaseGroup.position, TARGET_POSE.suitcasePos, alpha);
      applyVec3(rig.suitcaseGroup.rotation, TARGET_POSE.suitcaseRot, alpha);
    }
    if (rig.suitcaseWheelL) {
      rig.suitcaseWheelL.rotation.x = TARGET_POSE.suitcaseWheelAngle;
    }
    if (rig.suitcaseWheelR) {
      rig.suitcaseWheelR.rotation.x = TARGET_POSE.suitcaseWheelAngle;
    }
  } else {
    // LOD 1 fallback: compact 6-bone rig matching exact gait, posture, and seated pelvis offset
    const lod1PelvisDeltaY = TARGET_POSE.pelvisPos.y - cache.lod0PelvisRestY;
    const lod1PelvisPos: Vec3Target = {
      x: TARGET_POSE.pelvisPos.x,
      y: cache.lod1PelvisRestY + lod1PelvisDeltaY,
      z: TARGET_POSE.pelvisPos.z,
    };
    applyVec3(rig.lod1Pelvis.position, lod1PelvisPos, alpha);
    applyVec3(rig.lod1Pelvis.rotation, TARGET_POSE.pelvisRot, alpha);
    applyVec3(rig.lod1Torso.rotation, TARGET_POSE.torsoRot, alpha);

    // Combine neck + head rotation onto single LOD 1 head bone
    const combinedHead: Vec3Target = {
      x: TARGET_POSE.neckRot.x + TARGET_POSE.headRot.x,
      y: TARGET_POSE.neckRot.y + TARGET_POSE.headRot.y,
      z: TARGET_POSE.neckRot.z + TARGET_POSE.headRot.z,
    };
    applyVec3(rig.lod1Head.rotation, combinedHead, alpha);

    // Approximate upper+lower arm pose cleanly on single-joint LOD 1 shoulders
    const lod1LeftArm: Vec3Target = {
      x: TARGET_POSE.leftShoulderRot.x + TARGET_POSE.leftElbowRot.x * 0.42,
      y: TARGET_POSE.leftShoulderRot.y,
      z: TARGET_POSE.leftShoulderRot.z,
    };
    const lod1RightArm: Vec3Target = {
      x: TARGET_POSE.rightShoulderRot.x + TARGET_POSE.rightElbowRot.x * 0.42,
      y: TARGET_POSE.rightShoulderRot.y,
      z: TARGET_POSE.rightShoulderRot.z,
    };
    applyVec3(rig.lod1LeftShoulder.rotation, lod1LeftArm, alpha);
    applyVec3(rig.lod1RightShoulder.rotation, lod1RightArm, alpha);

    // Approximate hip + knee pose cleanly on single-joint LOD 1 hips
    const lod1LeftLeg: Vec3Target = {
      x: TARGET_POSE.leftHipRot.x + TARGET_POSE.leftKneeRot.x * 0.22,
      y: TARGET_POSE.leftHipRot.y,
      z: TARGET_POSE.leftHipRot.z,
    };
    const lod1RightLeg: Vec3Target = {
      x: TARGET_POSE.rightHipRot.x + TARGET_POSE.rightKneeRot.x * 0.22,
      y: TARGET_POSE.rightHipRot.y,
      z: TARGET_POSE.rightHipRot.z,
    };
    applyVec3(rig.lod1LeftHip.rotation, lod1LeftLeg, alpha);
    applyVec3(rig.lod1RightHip.rotation, lod1RightLeg, alpha);
    rig.lod1LeftHip.scale.y = 1;
    rig.lod1RightHip.scale.y = 1;
    if (stairs) {
      const localScale = rig.lod1Group.scale.y * rig.root.scale.y;
      const leftForward = stairs.leftForward / localScale;
      const rightForward = stairs.rightForward / localScale;
      const leftDown = lod1PelvisPos.y - stairs.leftLift / localScale;
      const rightDown = lod1PelvisPos.y - stairs.rightLift / localScale;
      rig.lod1LeftHip.rotation.x = -Math.atan2(leftForward, leftDown);
      rig.lod1RightHip.rotation.x = -Math.atan2(rightForward, rightDown);
      rig.lod1LeftHip.scale.y = Math.hypot(leftForward, leftDown) / rig.hipHeight;
      rig.lod1RightHip.scale.y = Math.hypot(rightForward, rightDown) / rig.hipHeight;
    }
  }
}

/**
 * Populates a lightweight InstancedPoseInput for background LOD 2 instanced citizens.
 */
export function buildInstancedPose(
  x: number,
  y: number,
  z: number,
  yaw: number,
  activity: CharacterActivity,
  walkPhase: number,
  speedRatio: number,
  lookTargetYaw: number,
  elapsedTime: number,
  phaseOffset: number,
  scale = 1.0,
  stairs?: StairPose,
): InstancedPoseInput {
  const isWalking = activity === 'walk' || activity === 'board_step' || activity === 'stairs';
  const seated =
    activity === 'seated_cafe' ||
    activity === 'seated_bench' ||
    activity === 'work_console';

  const headYaw = isWalking
    ? Math.sin(elapsedTime * 0.6 + phaseOffset) * 0.1
    : clamp(lookTargetYaw * 0.5 + Math.sin(elapsedTime * 0.5 + phaseOffset) * 0.22, -0.85, 0.85);

  return {
    x,
    y,
    z,
    yaw,
    walkPhase: isWalking ? walkPhase : 0,
    strideAmp: isWalking ? clamp(speedRatio, 0.2, 1.3) : 0,
    seated,
    headYaw,
    scale,
    stairs,
  };
}
