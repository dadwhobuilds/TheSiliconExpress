import * as THREE from 'three';
import gsap from 'gsap';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  CameraPresetId,
  ICameraSystem,
  SimulationSnapshot,
  Vec3Tuple,
} from '@/types/contracts';
import { CAMERA_PRESETS, CROSSINGS, SWITCHES } from '@/core/WorldLayout';
import {
  CAMERA_LIMITS,
  clampCameraPosition,
  clampOrbitTarget,
  DIRECTOR_VANTAGES,
  getCameraPreset,
} from '@/camera/CameraPresets';
import { TrainFollowCamera, type TrainCameraMode } from '@/camera/TrainFollowCamera';
import { IntroSequence, type IntroEventType } from '@/camera/IntroSequence';
import { SignatureMacroSequence } from '@/camera/SignatureMacroSequence';

interface CameraTweenProxy {
  posX: number;
  posY: number;
  posZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  fov: number;
  focusDistance: number;
  aperture: number;
}

interface ActiveDirectorShot {
  kind: 'static_drift' | 'follow_train';
  id: string;
  startTime: number;
  duration: number;
  trainId: string | null;
  driftBasePos: THREE.Vector3;
  driftOffset: THREE.Vector3;
  driftBaseTarget: THREE.Vector3;
  targetFov: number;
  targetFocus: number;
  targetAperture: number;
}

const signaturePreset = CAMERA_PRESETS.signature_macro;
const signatureFocusOffset = signaturePreset.dofFocusDistance -
  new THREE.Vector3(...signaturePreset.position).distanceTo(new THREE.Vector3(...signaturePreset.target));

/**
 * Full camera orchestration system implementing `ICameraSystem`.
 * Combines:
 * - Damped OrbitControls with interior/exterior floor clamping & user-interrupt priority
 * - Smooth GSAP transitions across all 9 canonical presets
 * - Live `follow_train` 3/4 chase and `driver` locomotive windshield views
 * - 23-second choreographed `IntroSequence` with glass pass-through & crossing cue
 * - Autonomous `director` mode reacting every ~8s to crossings, docking trains, switches & vistas
 */
export class CameraDirector implements ICameraSystem {
  camera!: THREE.PerspectiveCamera;

  private domElement: HTMLElement | null = null;
  private controls: OrbitControls | null = null;

  private readonly trainFollow = new TrainFollowCamera();
  private readonly introSequence = new IntroSequence();
  private readonly signatureSequence = new SignatureMacroSequence();
  private signatureFixedFocus = true;

  private currentPreset: CameraPresetId = 'overview';
  private followedTrainId: string | null = null;
  private directorMode = false;

  private activeTween: gsap.core.Tween | null = null;
  private focusDistance = CAMERA_PRESETS.overview.dofFocusDistance;
  private aperture = CAMERA_PRESETS.overview.dofAperture;

  private directorShot: ActiveDirectorShot | null = null;
  private directorVantageCursor = 0;
  private lastDirectorShotId = '';
  private lastElapsedTime = 0;

  private isPointerInteracting = false;
  private boundOnUserInteract: () => void;
  private boundOnPointerUp: () => void;
  private boundOnWheel: () => void;

  private initialized = false;
  private disposed = false;

  constructor() {
    this.boundOnUserInteract = () => this.handleUserInteraction(true);
    this.boundOnPointerUp = () => {
      this.isPointerInteracting = false;
    };
    this.boundOnWheel = () => this.handleUserInteraction(false);
  }

  init(camera: THREE.PerspectiveCamera, domElement: HTMLElement): void {
    this.camera = camera;
    this.domElement = domElement;

    this.controls?.dispose();
    const controls = new OrbitControls(camera, domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.rotateSpeed = 0.68;
    controls.zoomSpeed = 0.88;
    controls.panSpeed = 0.65;
    controls.minDistance = CAMERA_LIMITS.minDistance;
    controls.maxDistance = CAMERA_LIMITS.maxDistance;
    controls.maxPolarAngle = Math.PI * 0.498;
    controls.minPolarAngle = 0.08;
    controls.screenSpacePanning = true;

    const overview = CAMERA_PRESETS.overview;
    controls.target.set(...overview.target);
    controls.update();

    this.controls = controls;

    domElement.addEventListener('pointerdown', this.boundOnUserInteract, { passive: true });
    window.addEventListener('pointerup', this.boundOnPointerUp, { passive: true });
    domElement.addEventListener('wheel', this.boundOnWheel, { passive: true });

    this.initialized = true;
  }

  // -------------------------------------------------------------------------
  // Intro Sequence API
  // -------------------------------------------------------------------------

  playIntro(options: { force?: boolean; onComplete?: () => void } = {}): void {
    if (!this.initialized) return;
    this.stopSignatureSequence();
    this.killActiveTween();
    this.directorMode = false;
    this.directorShot = null;
    this.trainFollow.reset();

    if (this.controls) {
      this.controls.enabled = false;
    }

    this.introSequence.play({
      force: options.force,
      onComplete: () => {
        if (this.controls) {
          this.controls.enabled = true;
          this.controls.update();
        }
        this.currentPreset = 'overview';
        options.onComplete?.();
      },
    });
  }

  skipIntro(): void {
    this.introSequence.skip();
    if (this.controls) {
      this.controls.enabled = true;
      const overview = CAMERA_PRESETS.overview;
      this.camera.position.set(...overview.position);
      this.camera.fov = overview.fov;
      this.camera.updateProjectionMatrix();
      this.controls.target.set(...overview.target);
      this.controls.update();
    }
    this.currentPreset = 'overview';
    this.focusDistance = CAMERA_PRESETS.overview.dofFocusDistance;
    this.aperture = CAMERA_PRESETS.overview.dofAperture;
  }

  replayIntro(onComplete?: () => void): void {
    this.playIntro({ force: true, onComplete });
  }

  isIntroPlaying(): boolean {
    return this.introSequence.isPlaying();
  }

  getIntroProgress(): number {
    return this.introSequence.getProgress();
  }

  getIntroShotLabel(): string {
    return this.introSequence.getCurrentShotLabel();
  }

  setOnGlassOpacityChange(cb: ((alpha: number) => void) | null): void {
    this.introSequence.setOnGlassOpacityChange(cb);
  }

  setOnIntroEvent(cb: ((event: IntroEventType) => void) | null): void {
    this.introSequence.setOnIntroEvent(cb);
  }

  playSignatureSequence(options: { fixedFocus?: boolean } = {}): void {
    if (!this.controls) return;
    this.setPreset('signature_macro', true);
    this.controls.enabled = false;
    this.signatureSequence.start(options.fixedFocus ?? false);
  }

  stopSignatureSequence(): void {
    if (!this.signatureSequence.isPlaying()) return;
    this.signatureSequence.stop();
    if (this.controls) this.controls.enabled = true;
  }

  isSignatureSequencePlaying(): boolean {
    return this.signatureSequence.isPlaying();
  }

  setSignatureFixedFocus(fixed: boolean): void {
    this.signatureFixedFocus = fixed;
    if (fixed && this.currentPreset === 'signature_macro') {
      this.focusDistance = CAMERA_PRESETS.signature_macro.dofFocusDistance;
    }
  }

  // -------------------------------------------------------------------------
  // DoF Accessors (fed to PostProcessingPipeline.setDofFocus)
  // -------------------------------------------------------------------------

  getFocusDistance(): number {
    if (this.introSequence.isPlaying()) {
      return this.introSequence.getFocusDistance();
    }
    return this.focusDistance;
  }

  getAperture(): number {
    if (this.introSequence.isPlaying()) {
      return this.introSequence.getAperture();
    }
    return this.aperture;
  }

  // -------------------------------------------------------------------------
  // ICameraSystem Implementation
  // -------------------------------------------------------------------------

  setPreset(preset: CameraPresetId, instant = false): void {
    if (!this.initialized || !this.controls) {
      this.currentPreset = preset;
      return;
    }

    this.stopSignatureSequence();
    if (this.introSequence.isPlaying()) {
      this.introSequence.cancelByUserInteraction();
      this.controls.enabled = true;
    }

    this.killActiveTween();
    this.currentPreset = preset;

    if (preset === 'director') {
      this.directorMode = true;
      this.directorShot = null;
      this.controls.enabled = true;
      return;
    }

    this.directorMode = false;
    this.directorShot = null;

    if (preset === 'follow_train' || preset === 'driver') {
      this.controls.enabled = false;
      this.trainFollow.reset();
      return;
    }

    this.controls.enabled = true;

    const cfg = getCameraPreset(preset);
    if (instant) {
      this.camera.position.set(...cfg.position);
      this.controls.target.set(...cfg.target);
      this.camera.fov = cfg.fov;
      this.camera.updateProjectionMatrix();
      this.focusDistance = cfg.dofFocusDistance;
      this.aperture = cfg.dofAperture;
      this.controls.update();
      return;
    }

    this.animateToPose(
      cfg.position,
      cfg.target,
      cfg.fov,
      cfg.dofFocusDistance,
      cfg.dofAperture,
      1.35
    );
  }

  getPreset(): CameraPresetId {
    return this.currentPreset;
  }

  followTrain(trainId: string, mode: TrainCameraMode = 'follow_train'): void {
    this.stopSignatureSequence();
    this.followedTrainId = trainId;
    this.directorMode = false;
    this.directorShot = null;

    if (this.introSequence.isPlaying()) {
      this.introSequence.cancelByUserInteraction();
    }
    this.killActiveTween();

    this.currentPreset = mode;
    if (this.controls) {
      this.controls.enabled = false;
    }
    this.trainFollow.reset();
  }

  getFollowedTrainId(): string | null {
    return this.followedTrainId;
  }

  focusPoint(target: Vec3Tuple, distance = 5.4): void {
    if (!this.initialized || !this.controls) return;
    this.stopSignatureSequence();

    if (this.introSequence.isPlaying()) {
      this.introSequence.cancelByUserInteraction();
    }
    this.killActiveTween();
    this.directorMode = false;
    this.directorShot = null;
    this.currentPreset = 'free';
    this.controls.enabled = true;

    const targetVec = new THREE.Vector3(target[0], target[1], target[2]);
    const dir = new THREE.Vector3().subVectors(this.camera.position, targetVec);
    if (dir.lengthSq() < 0.05) {
      dir.set(0.3, 0.45, 0.85);
    }
    dir.normalize();
    // Ensure a pleasing elevated front-facing framing angle
    dir.y = THREE.MathUtils.clamp(dir.y, 0.28, 0.65);
    if (dir.z < 0.15) dir.z = 0.45;
    dir.normalize();

    const dest = targetVec.clone().addScaledVector(dir, THREE.MathUtils.clamp(distance, 2.2, 24.0));
    clampCameraPosition(dest);

    const macroAperture = distance < 6.5 ? 0.00058 : 0.00026;
    this.animateToPose(
      [dest.x, dest.y, dest.z],
      target,
      distance < 6.5 ? 36 : 41,
      distance,
      macroAperture,
      1.15
    );
  }

  setDirectorMode(enabled: boolean): void {
    if (enabled === this.directorMode) return;
    if (enabled) {
      this.setPreset('director', false);
    } else {
      this.directorMode = false;
      this.directorShot = null;
      if (this.currentPreset === 'director') {
        this.currentPreset = 'free';
      }
      if (this.controls) {
        this.controls.enabled = true;
      }
    }
  }

  isDirectorMode(): boolean {
    return this.directorMode;
  }

  update(dt: number, elapsedTime: number, snapshot: SimulationSnapshot | null): void {
    if (!this.initialized || !this.controls || this.disposed) return;

    this.lastElapsedTime = elapsedTime;

    // 1. Cinematic Intro Sequence takes priority while playing
    if (this.introSequence.isPlaying()) {
      this.introSequence.applyToCamera(
        this.camera,
        this.controls.target,
        dt,
        snapshot
      );
      this.focusDistance = this.introSequence.getFocusDistance();
      this.aperture = this.introSequence.getAperture();
      return;
    }

    if (this.signatureSequence.isPlaying() && snapshot) {
      this.focusDistance = this.signatureSequence.update(
        this.camera,
        this.controls.target,
        snapshot,
        this.focusDistance
      );
      if (!this.signatureSequence.isPlaying()) {
        this.controls.enabled = true;
        this.controls.update();
      }
      return;
    }

    // 2. Autonomous Cinematic Director Mode
    if (this.directorMode) {
      this.updateDirectorMode(dt, elapsedTime, snapshot);
      return;
    }

    // 3. Train Follow / Driver Cab Live Tracking
    if (this.currentPreset === 'follow_train' || this.currentPreset === 'driver') {
      const frame = this.trainFollow.update(
        dt,
        snapshot,
        this.followedTrainId,
        this.currentPreset,
        this.camera.position,
        this.controls.target
      );
      if (frame) {
        this.followedTrainId = frame.activeTrainId;
        this.camera.position.copy(frame.position);
        this.controls.target.copy(frame.target);
        if (Math.abs(this.camera.fov - frame.fov) > 0.01) {
          this.camera.fov = frame.fov;
          this.camera.updateProjectionMatrix();
        }
        this.camera.lookAt(this.controls.target);
        this.focusDistance = frame.focusDistance;
        this.aperture = frame.aperture;
      }
      return;
    }

    // 4. Standard Interactive OrbitControls (when not being driven by a GSAP preset transition)
    if (!this.activeTween) {
      this.controls.update();
      clampOrbitTarget(this.controls.target);
      clampCameraPosition(this.camera.position);
      this.camera.lookAt(this.controls.target);

      const signature = this.currentPreset === 'signature_macro';
      if (signature && this.signatureFixedFocus) return;

      // Preserve the macro preset's focal plane while adapting it to orbit and zoom.
      const orbitDist = this.camera.position.distanceTo(this.controls.target);
      const focalDepth = orbitDist + (signature ? signatureFocusOffset : 0);
      const damp = 1 - Math.exp(-Math.max(0.001, dt) * 6.0);
      this.focusDistance = THREE.MathUtils.lerp(
        this.focusDistance,
        THREE.MathUtils.clamp(focalDepth, 1.2, 40.0),
        damp
      );
    }
  }

  resize(width: number, height: number): void {
    if (!this.camera) return;
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    this.camera.aspect = safeWidth / safeHeight;
    this.camera.updateProjectionMatrix();
  }

  // -------------------------------------------------------------------------
  // Autonomous Cinematic Director Mode (~8s shots reacting to live events)
  // -------------------------------------------------------------------------

  private updateDirectorMode(
    dt: number,
    elapsedTime: number,
    snapshot: SimulationSnapshot | null
  ): void {
    const shotExpired =
      !this.directorShot ||
      elapsedTime - this.directorShot.startTime >= this.directorShot.duration;

    if (shotExpired) {
      this.selectNextDirectorShot(elapsedTime, snapshot);
    }

    const shot = this.directorShot;
    if (!shot || !this.controls) return;

    if (shot.kind === 'follow_train') {
      const frame = this.trainFollow.update(
        dt,
        snapshot,
        shot.trainId,
        'follow_train',
        this.camera.position,
        this.controls.target
      );
      if (frame) {
        this.camera.position.copy(frame.position);
        this.controls.target.copy(frame.target);
        if (Math.abs(this.camera.fov - frame.fov) > 0.01) {
          this.camera.fov = frame.fov;
          this.camera.updateProjectionMatrix();
        }
        this.camera.lookAt(this.controls.target);
        this.focusDistance = frame.focusDistance;
        this.aperture = frame.aperture;
      }
      return;
    }

    // Static scenic/event vantage with slow smooth dolly drift once transition completes
    if (!this.activeTween) {
      const elapsedInShot = Math.max(0, elapsedTime - shot.startTime);
      const t = THREE.MathUtils.clamp(elapsedInShot / shot.duration, 0, 1);
      const smoothT = THREE.MathUtils.smoothstep(t, 0, 1);

      this.camera.position
        .copy(shot.driftBasePos)
        .addScaledVector(shot.driftOffset, smoothT);
      clampCameraPosition(this.camera.position);

      this.controls.target.copy(shot.driftBaseTarget);
      this.camera.lookAt(this.controls.target);

      this.focusDistance = THREE.MathUtils.clamp(
        this.camera.position.distanceTo(this.controls.target),
        2.0,
        32.0
      );
      this.aperture = shot.targetAperture;
    }
  }

  private selectNextDirectorShot(
    elapsedTime: number,
    snapshot: SimulationSnapshot | null
  ): void {
    const shotDuration = 8.0;

    // Priority 1: Active pedestrian crossing event (especially Hero Crossing CR-1)
    if (snapshot) {
      const activeCrossing = CROSSINGS.find((def) => {
        const st = snapshot.crossings[def.id];
        if (!st) return false;
        return (
          st.state === 'gates_opening' ||
          st.state === 'pedestrians_crossing' ||
          st.state === 'pedestrians_clearing' ||
          st.state === 'train_clearing'
        );
      });

      if (activeCrossing && this.lastDirectorShotId !== `crossing:${activeCrossing.id}`) {
        const p = activeCrossing.position;
        const basePos = new THREE.Vector3(p[0] + 1.85, 2.0, p[2] + 3.05);
        const baseTarget = new THREE.Vector3(p[0] - 0.15, 0.25, p[2]);
        clampCameraPosition(basePos);

        this.startDirectorStaticShot(
          `crossing:${activeCrossing.id}`,
          elapsedTime,
          shotDuration,
          basePos,
          new THREE.Vector3(-0.75, -0.12, -0.25),
          baseTarget,
          35,
          3.9,
          0.0007
        );
        return;
      }

      // Priority 2: Train actively docking or boarding at a station
      const dockingTrain = snapshot.trains.find(
        (t) =>
          t.cars.length > 0 &&
          (t.state === 'docking' || t.state === 'boarding') &&
          this.lastDirectorShotId !== `dock:${t.id}`
      );
      if (dockingTrain) {
        const lead = dockingTrain.cars.find((c) => c.isLead) ?? dockingTrain.cars[0];
        const basePos = new THREE.Vector3(
          lead.position[0] + 2.2,
          lead.position[1] + 2.1,
          Math.max(lead.position[2] + 3.4, -0.5)
        );
        const baseTarget = new THREE.Vector3(
          lead.position[0],
          lead.position[1] + 0.45,
          lead.position[2]
        );
        clampCameraPosition(basePos);

        this.startDirectorStaticShot(
          `dock:${dockingTrain.id}`,
          elapsedTime,
          shotDuration,
          basePos,
          new THREE.Vector3(-0.9, 0.18, -0.3),
          baseTarget,
          37,
          basePos.distanceTo(baseTarget),
          0.00055
        );
        return;
      }

      // Priority 3: Throwing or diverging switch (Copper Junction SW-1)
      const activeSwitch = SWITCHES.find((def) => {
        const sw = snapshot.switches[def.id];
        return (
          sw &&
          (sw.branch === 'diverge' || (sw.bladePosition > 0.05 && sw.bladePosition < 0.95))
        );
      });
      if (activeSwitch && this.lastDirectorShotId !== `switch:${activeSwitch.id}`) {
        const p = activeSwitch.position;
        const basePos = new THREE.Vector3(p[0] + 0.35, 2.25, p[2] + 3.85);
        const baseTarget = new THREE.Vector3(p[0] + 0.6, 0.25, p[2] - 0.3);
        clampCameraPosition(basePos);

        this.startDirectorStaticShot(
          `switch:${activeSwitch.id}`,
          elapsedTime,
          shotDuration,
          basePos,
          new THREE.Vector3(0.8, -0.15, -0.25),
          baseTarget,
          36,
          basePos.distanceTo(baseTarget),
          0.00064
        );
        return;
      }

      // Priority 4: Every other cycle, glide into live chase of a moving express/local train
      const movingTrain = snapshot.trains.find(
        (t) =>
          t.cars.length > 0 &&
          t.speed > 0.5 &&
          this.lastDirectorShotId !== `chase:${t.id}`
      );
      if (movingTrain && this.directorVantageCursor % 2 === 1) {
        this.directorVantageCursor++;
        this.killActiveTween();
        this.trainFollow.reset();
        this.lastDirectorShotId = `chase:${movingTrain.id}`;
        this.directorShot = {
          kind: 'follow_train',
          id: this.lastDirectorShotId,
          startTime: elapsedTime,
          duration: shotDuration,
          trainId: movingTrain.id,
          driftBasePos: new THREE.Vector3(),
          driftOffset: new THREE.Vector3(),
          driftBaseTarget: new THREE.Vector3(),
          targetFov: CAMERA_PRESETS.follow_train.fov,
          targetFocus: CAMERA_PRESETS.follow_train.dofFocusDistance,
          targetAperture: CAMERA_PRESETS.follow_train.dofAperture,
        };
        return;
      }
    }

    // Fallback: Cycle through curated scenic hardware & railway vantages
    const vantage =
      DIRECTOR_VANTAGES[this.directorVantageCursor % DIRECTOR_VANTAGES.length];
    this.directorVantageCursor++;

    this.startDirectorStaticShot(
      `vantage:${vantage.id}`,
      elapsedTime,
      shotDuration,
      new THREE.Vector3(...vantage.position),
      new THREE.Vector3(...vantage.driftOffset),
      new THREE.Vector3(...vantage.target),
      vantage.fov,
      vantage.dofFocusDistance,
      vantage.dofAperture
    );
  }

  private startDirectorStaticShot(
    id: string,
    elapsedTime: number,
    duration: number,
    basePos: THREE.Vector3,
    driftOffset: THREE.Vector3,
    baseTarget: THREE.Vector3,
    fov: number,
    focusDistance: number,
    aperture: number
  ): void {
    this.lastDirectorShotId = id;
    this.directorShot = {
      kind: 'static_drift',
      id,
      startTime: elapsedTime,
      duration,
      trainId: null,
      driftBasePos: basePos.clone(),
      driftOffset: driftOffset.clone(),
      driftBaseTarget: baseTarget.clone(),
      targetFov: fov,
      targetFocus: focusDistance,
      targetAperture: aperture,
    };

    this.animateToPose(
      [basePos.x, basePos.y, basePos.z],
      [baseTarget.x, baseTarget.y, baseTarget.z],
      fov,
      focusDistance,
      aperture,
      1.65
    );
  }

  // -------------------------------------------------------------------------
  // GSAP Camera Transitions & User Input Interruption
  // -------------------------------------------------------------------------

  private animateToPose(
    destPosition: Vec3Tuple,
    destTarget: Vec3Tuple,
    destFov: number,
    destFocus: number,
    destAperture: number,
    duration: number
  ): void {
    if (!this.controls) return;
    this.killActiveTween();

    const proxy: CameraTweenProxy = {
      posX: this.camera.position.x,
      posY: this.camera.position.y,
      posZ: this.camera.position.z,
      targetX: this.controls.target.x,
      targetY: this.controls.target.y,
      targetZ: this.controls.target.z,
      fov: this.camera.fov,
      focusDistance: this.focusDistance,
      aperture: this.aperture,
    };

    this.activeTween = gsap.to(proxy, {
      posX: destPosition[0],
      posY: destPosition[1],
      posZ: destPosition[2],
      targetX: destTarget[0],
      targetY: destTarget[1],
      targetZ: destTarget[2],
      fov: destFov,
      focusDistance: destFocus,
      aperture: destAperture,
      duration,
      ease: 'power2.inOut',
      onUpdate: () => {
        if (!this.controls || this.disposed) return;
        this.camera.position.set(proxy.posX, proxy.posY, proxy.posZ);
        clampCameraPosition(this.camera.position);
        this.controls.target.set(proxy.targetX, proxy.targetY, proxy.targetZ);
        if (Math.abs(this.camera.fov - proxy.fov) > 0.01) {
          this.camera.fov = proxy.fov;
          this.camera.updateProjectionMatrix();
        }
        this.focusDistance = proxy.focusDistance;
        this.aperture = proxy.aperture;
        this.camera.lookAt(this.controls.target);
      },
      onComplete: () => {
        this.activeTween = null;
        if (this.controls && !this.disposed) {
          this.controls.update();
        }
      },
    });
  }

  private handleUserInteraction(isPointerDown: boolean): void {
    if (isPointerDown) {
      this.isPointerInteracting = true;
    }

    this.stopSignatureSequence();

    // Immediate interruption of intro sequence on user pointer/wheel interaction
    if (this.introSequence.isPlaying()) {
      this.introSequence.cancelByUserInteraction();
      if (this.controls) {
        this.controls.enabled = true;
        this.controls.update();
      }
      this.currentPreset = 'free';
      return;
    }

    // Cancel any running GSAP transition immediately so user never fights the camera
    if (this.activeTween) {
      this.killActiveTween();
      if (this.controls) {
        this.controls.enabled = true;
        this.controls.update();
      }
    }

    // Exit autonomous director mode or locked train-tracking modes on manual drag/wheel
    if (
      this.directorMode ||
      this.currentPreset === 'follow_train' ||
      this.currentPreset === 'driver'
    ) {
      this.directorMode = false;
      this.directorShot = null;
      this.currentPreset = 'free';
      if (this.controls) {
        this.controls.enabled = true;
        this.controls.update();
      }
    }
  }

  isUserInteracting(): boolean {
    return this.isPointerInteracting;
  }

  getLastElapsedTime(): number {
    return this.lastElapsedTime;
  }

  private killActiveTween(): void {
    if (this.activeTween) {
      this.activeTween.kill();
      this.activeTween = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.killActiveTween();
    this.stopSignatureSequence();
    this.introSequence.dispose();
    this.trainFollow.reset();

    if (this.domElement) {
      this.domElement.removeEventListener('pointerdown', this.boundOnUserInteract);
      this.domElement.removeEventListener('wheel', this.boundOnWheel);
      this.domElement = null;
    }
    window.removeEventListener('pointerup', this.boundOnPointerUp);

    this.controls?.dispose();
    this.controls = null;
    this.initialized = false;
  }
}
