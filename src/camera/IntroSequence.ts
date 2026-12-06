import * as THREE from 'three';
import gsap from 'gsap';
import type { SimulationSnapshot } from '@/types/contracts';
import { CAMERA_PRESETS, CROSSINGS } from '@/core/WorldLayout';

export type IntroEventType =
  | 'intro_started'
  | 'glass_pass_through'
  | 'crossing_showcase'
  | 'intro_completed'
  | 'intro_skipped';

export interface IntroSequenceCallbacks {
  onGlassOpacityChange?: (alpha: number) => void;
  onIntroEvent?: (event: IntroEventType) => void;
  onComplete?: () => void;
}

export interface IntroCameraRigState {
  posX: number;
  posY: number;
  posZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  fov: number;
  focusDistance: number;
  aperture: number;
  glassOpacity: number;
  trainTrackWeight: number;
}

const SHOT_LABELS: readonly { start: number; label: string }[] = [
  { start: 0, label: 'The Desk & Chassis' },
  { start: 3, label: 'Behind the Tempered Glass' },
  { start: 6, label: 'Entering Silicon Central' },
  { start: 10, label: 'Tracking the Express' },
  { start: 15, label: 'Copper Junction Crossing' },
  { start: 19, label: 'The Hidden Civilization' },
  { start: 22, label: 'Ready for Command' },
];

/**
 * Real-time 23-second 7-shot GSAP cinematic opening sequence:
 *  Shot 1 (0–3s):  Walnut desk exterior push-in with warm golden interior glow
 *  Shot 2 (3–6s):  Approach tempered glass; DoF rack-focuses from glass to moving train
 *  Shot 3 (6–10s): Smooth glide THROUGH glass plane (z = +6.0) fading glass opacity 1 -> 0
 *  Shot 4 (10–15s): Dynamic tracking sweep alongside a live moving silver train
 *  Shot 5 (15–19s): Macro close-up of Hero Crossing CR-1 + triggers 'crossing_showcase'
 *  Shot 6 (19–22s): Majestic pull-back rising over multi-level viaducts & monuments
 *  Shot 7 (22–23s): Settles smoothly into hero `overview` camera and fires onComplete
 */
export class IntroSequence {
  private readonly rigState: IntroCameraRigState;
  private timeline: gsap.core.Timeline | null = null;
  private playing = false;
  private lastGlassOpacity = 1.0;

  private onGlassOpacityChange: ((alpha: number) => void) | null = null;
  private onIntroEvent: ((event: IntroEventType) => void) | null = null;
  private onComplete: (() => void) | null = null;

  private readonly liveTrainTarget = new THREE.Vector3(0.4, 0.5, 1.4);
  private hasLiveTrainTarget = false;

  constructor() {
    const ext = CAMERA_PRESETS.exterior;
    this.rigState = {
      posX: ext.position[0],
      posY: ext.position[1],
      posZ: ext.position[2],
      targetX: ext.target[0],
      targetY: ext.target[1],
      targetZ: ext.target[2],
      fov: ext.fov,
      focusDistance: ext.dofFocusDistance,
      aperture: ext.dofAperture,
      glassOpacity: 1.0,
      trainTrackWeight: 0.0,
    };
  }

  setCallbacks(callbacks: IntroSequenceCallbacks): void {
    if (callbacks.onGlassOpacityChange !== undefined) {
      this.onGlassOpacityChange = callbacks.onGlassOpacityChange ?? null;
    }
    if (callbacks.onIntroEvent !== undefined) {
      this.onIntroEvent = callbacks.onIntroEvent ?? null;
    }
    if (callbacks.onComplete !== undefined) {
      this.onComplete = callbacks.onComplete ?? null;
    }
  }

  setOnGlassOpacityChange(cb: ((alpha: number) => void) | null): void {
    this.onGlassOpacityChange = cb;
  }

  setOnIntroEvent(cb: ((event: IntroEventType) => void) | null): void {
    this.onIntroEvent = cb;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getProgress(): number {
    return this.timeline ? this.timeline.progress() : 0;
  }

  getCurrentShotLabel(): string {
    const elapsed = this.timeline ? this.timeline.time() : 0;
    let label = SHOT_LABELS[0].label;
    for (const shot of SHOT_LABELS) {
      if (elapsed >= shot.start) {
        label = shot.label;
      }
    }
    return label;
  }

  getFocusDistance(): number {
    return this.rigState.focusDistance;
  }

  getAperture(): number {
    return this.rigState.aperture;
  }

  /**
   * Starts the 23-second intro sequence. Respects `prefers-reduced-motion: reduce`
   * unless `options.force` is explicitly set (e.g. user clicked Replay Intro).
   */
  play(options: { force?: boolean; onComplete?: () => void } = {}): void {
    if (options.onComplete) {
      this.onComplete = options.onComplete;
    }

    const reducedMotion =
      !options.force &&
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion) {
      this.skip();
      return;
    }

    this.killTimeline();
    this.hasLiveTrainTarget = false;

    const ext = CAMERA_PRESETS.exterior;
    const overview = CAMERA_PRESETS.overview;
    const heroCrossing = CROSSINGS.find((c) => c.isHero) ?? CROSSINGS[0];
    const crPos = heroCrossing.position;

    // Seed Shot 1 start pose (Exterior walnut desk view)
    this.rigState.posX = ext.position[0];
    this.rigState.posY = ext.position[1];
    this.rigState.posZ = ext.position[2];
    this.rigState.targetX = ext.target[0];
    this.rigState.targetY = ext.target[1];
    this.rigState.targetZ = ext.target[2];
    this.rigState.fov = ext.fov;
    this.rigState.focusDistance = ext.dofFocusDistance;
    this.rigState.aperture = ext.dofAperture;
    this.rigState.glassOpacity = 1.0;
    this.rigState.trainTrackWeight = 0.0;

    this.emitGlassOpacity(1.0);
    this.playing = true;
    this.onIntroEvent?.('intro_started');

    const tl = gsap.timeline({
      defaults: { overwrite: false },
      onUpdate: () => {
        this.emitGlassOpacity(this.rigState.glassOpacity);
      },
      onComplete: () => {
        this.playing = false;
        this.emitGlassOpacity(1.0);
        this.onIntroEvent?.('intro_completed');
        this.onComplete?.();
      },
    });

    // Shot 1 (0–3s): Ordinary PC on dark walnut desk, slow deliberate push-in from wider exterior framing
    tl.to(
      this.rigState,
      {
        posX: THREE.MathUtils.lerp(ext.position[0], -4.2, 0.42),
        posY: THREE.MathUtils.lerp(ext.position[1], 4.8, 0.42),
        posZ: THREE.MathUtils.lerp(ext.position[2], 14.5, 0.52),
        targetX: THREE.MathUtils.lerp(ext.target[0], 0.2, 0.5),
        targetY: THREE.MathUtils.lerp(ext.target[1], 4.2, 0.5),
        targetZ: ext.target[2],
        fov: ext.fov,
        focusDistance: THREE.MathUtils.lerp(ext.dofFocusDistance, 16.5, 0.52),
        aperture: ext.dofAperture,
        duration: 3.0,
        ease: 'power1.inOut',
      },
      0.0
    );

    // Shot 2 (3–6s): Glide closer to tempered glass; rack focus from glass surface to interior trains
    tl.to(
      this.rigState,
      {
        posX: -3.1,
        posY: 3.9,
        posZ: 10.4,
        targetX: 0.35,
        targetY: 1.95,
        targetZ: 1.4,
        fov: 39,
        duration: 3.0,
        ease: 'sine.inOut',
      },
      3.0
    );
    // Rack focus: briefly kiss the glass plane (z=+6, dist ~4.4), then pull into interior trains (~9.2)
    tl.to(
      this.rigState,
      {
        focusDistance: 4.6,
        aperture: 0.00046,
        duration: 1.1,
        ease: 'power1.out',
      },
      3.0
    );
    tl.to(
      this.rigState,
      {
        focusDistance: 9.2,
        aperture: 0.00038,
        duration: 1.9,
        ease: 'power2.inOut',
      },
      4.1
    );

    // Shot 3 (6–10s): Smooth glide THROUGH the glass plane (z = +6.0), fading glass 1 -> 0
    tl.call(() => this.onIntroEvent?.('glass_pass_through'), undefined, 6.2);
    tl.to(
      this.rigState,
      {
        posX: -0.9,
        posY: 3.25,
        posZ: 4.5,
        targetX: 0.0,
        targetY: 2.05,
        targetZ: -1.3,
        fov: 42,
        focusDistance: 6.4,
        aperture: 0.00032,
        duration: 4.0,
        ease: 'power2.inOut',
      },
      6.0
    );
    tl.to(
      this.rigState,
      {
        glassOpacity: 0.0,
        duration: 1.8,
        ease: 'power2.inOut',
      },
      6.3
    );

    // Shot 4 (10–15s): Dynamic low tracking sweep alongside a moving silver train across the motherboard
    tl.to(
      this.rigState,
      {
        posX: -3.2,
        posY: 2.35,
        posZ: 4.85,
        targetX: -0.6,
        targetY: 0.85,
        targetZ: 1.5,
        fov: 38,
        focusDistance: 5.1,
        aperture: 0.00048,
        trainTrackWeight: 0.55,
        duration: 2.2,
        ease: 'sine.inOut',
      },
      10.0
    );
    tl.to(
      this.rigState,
      {
        posX: 3.6,
        posY: 2.25,
        posZ: 4.9,
        targetX: 1.6,
        targetY: 0.72,
        targetZ: 1.8,
        fov: 37,
        focusDistance: 4.6,
        aperture: 0.00052,
        trainTrackWeight: 0.4,
        duration: 2.8,
        ease: 'sine.inOut',
      },
      12.2
    );

    // Shot 5 (15–19s): Macro close-up of Hero Crossing CR-1 & trigger live crossing sequence
    tl.call(() => this.onIntroEvent?.('crossing_showcase'), undefined, 15.0);
    tl.to(
      this.rigState,
      {
        posX: crPos[0] + 1.85,
        posY: 1.98,
        posZ: crPos[2] + 2.95,
        targetX: crPos[0] - 0.15,
        targetY: 0.26,
        targetZ: crPos[2] - 0.05,
        fov: 35,
        focusDistance: 3.9,
        aperture: 0.00072,
        trainTrackWeight: 0.0,
        duration: 1.5,
        ease: 'power2.inOut',
      },
      15.0
    );
    // Gentle macro parallax drift while gates operate and commuters wait/cross
    tl.to(
      this.rigState,
      {
        posX: crPos[0] + 1.15,
        posY: 1.82,
        posZ: crPos[2] + 2.7,
        targetX: crPos[0] - 0.25,
        targetY: 0.24,
        targetZ: crPos[2] - 0.05,
        focusDistance: 3.55,
        aperture: 0.00074,
        duration: 2.5,
        ease: 'sine.inOut',
      },
      16.5
    );

    // Shot 6 (19–22s): Majestic pull-back rising to reveal the full multi-level network & hardware monuments
    tl.to(
      this.rigState,
      {
        posX: THREE.MathUtils.lerp(-0.4, overview.position[0], 0.72),
        posY: THREE.MathUtils.lerp(5.8, overview.position[1], 0.72),
        posZ: THREE.MathUtils.lerp(12.2, overview.position[2], 0.8),
        targetX: overview.target[0],
        targetY: THREE.MathUtils.lerp(3.6, overview.target[1], 0.8),
        targetZ: overview.target[2],
        fov: overview.fov,
        focusDistance: THREE.MathUtils.lerp(13.0, overview.dofFocusDistance, 0.8),
        aperture: overview.dofAperture,
        duration: 3.0,
        ease: 'power2.inOut',
      },
      19.0
    );
    // Restore tempered glass once cleanly outside front plane (z > 6.5)
    tl.to(
      this.rigState,
      {
        glassOpacity: 1.0,
        duration: 1.4,
        ease: 'power2.out',
      },
      20.6
    );

    // Shot 7 (22–23s): Smooth settle into hero `overview` interactive camera
    tl.to(
      this.rigState,
      {
        posX: overview.position[0],
        posY: overview.position[1],
        posZ: overview.position[2],
        targetX: overview.target[0],
        targetY: overview.target[1],
        targetZ: overview.target[2],
        fov: overview.fov,
        focusDistance: overview.dofFocusDistance,
        aperture: overview.dofAperture,
        glassOpacity: 1.0,
        duration: 1.0,
        ease: 'power2.out',
      },
      22.0
    );

    this.timeline = tl;
  }

  replay(onComplete?: () => void): void {
    this.play({ force: true, onComplete });
  }

  /**
   * Immediately skips to the hero `overview` pose, restores full glass opacity,
   * and invokes completion callbacks.
   */
  skip(): void {
    const wasPlaying = this.playing;
    this.killTimeline();
    this.playing = false;

    const overview = CAMERA_PRESETS.overview;
    this.rigState.posX = overview.position[0];
    this.rigState.posY = overview.position[1];
    this.rigState.posZ = overview.position[2];
    this.rigState.targetX = overview.target[0];
    this.rigState.targetY = overview.target[1];
    this.rigState.targetZ = overview.target[2];
    this.rigState.fov = overview.fov;
    this.rigState.focusDistance = overview.dofFocusDistance;
    this.rigState.aperture = overview.dofAperture;
    this.rigState.glassOpacity = 1.0;
    this.rigState.trainTrackWeight = 0.0;

    this.emitGlassOpacity(1.0);
    if (wasPlaying) {
      this.onIntroEvent?.('intro_skipped');
    }
    this.onComplete?.();
  }

  /**
   * Cancels the intro cleanly when the user grabs the camera mid-sequence,
   * leaving the camera where it currently is and ensuring glass opacity is sane.
   */
  cancelByUserInteraction(): void {
    if (!this.playing) return;
    this.killTimeline();
    this.playing = false;
    this.emitGlassOpacity(1.0);
    this.onIntroEvent?.('intro_skipped');
    this.onComplete?.();
  }

  /**
   * Applies the active intro rig pose onto the live Three.js camera and orbit target.
   * During Shot 4, gently blends target tracking toward an active foreground train.
   */
  applyToCamera(
    camera: THREE.PerspectiveCamera,
    orbitTarget: THREE.Vector3,
    dt: number,
    snapshot: SimulationSnapshot | null
  ): boolean {
    if (!this.playing) return false;

    let tx = this.rigState.targetX;
    let ty = this.rigState.targetY;
    let tz = this.rigState.targetZ;

    if (this.rigState.trainTrackWeight > 0.01 && snapshot && snapshot.trains.length > 0) {
      // Pick the most visible moving train in the foreground/viaduct corridor
      const preferred =
        snapshot.trains.find(
          (t) =>
            t.cars.length > 0 &&
            t.speed > 0.25 &&
            (t.id === 'TRN-01' || t.id === 'TRN-02')
        ) ?? snapshot.trains.find((t) => t.cars.length > 0 && t.speed > 0.1);

      if (preferred && preferred.cars.length > 0) {
        const lead = preferred.cars.find((c) => c.isLead) ?? preferred.cars[0];
        const lerpAlpha = this.hasLiveTrainTarget
          ? 1 - Math.exp(-Math.max(0.001, dt) * 4.5)
          : 1.0;
        this.liveTrainTarget.lerp(
          new THREE.Vector3(lead.position[0], lead.position[1] + 0.35, lead.position[2]),
          lerpAlpha
        );
        this.hasLiveTrainTarget = true;

        const w = this.rigState.trainTrackWeight;
        tx = THREE.MathUtils.lerp(tx, this.liveTrainTarget.x, w);
        ty = THREE.MathUtils.lerp(ty, this.liveTrainTarget.y, w);
        tz = THREE.MathUtils.lerp(tz, this.liveTrainTarget.z, w);
      }
    }

    camera.position.set(this.rigState.posX, this.rigState.posY, this.rigState.posZ);
    orbitTarget.set(tx, ty, tz);

    if (Math.abs(camera.fov - this.rigState.fov) > 0.01) {
      camera.fov = this.rigState.fov;
      camera.updateProjectionMatrix();
    }

    camera.lookAt(orbitTarget);
    return true;
  }

  private emitGlassOpacity(alpha: number): void {
    const clamped = THREE.MathUtils.clamp(alpha, 0, 1);
    if (Math.abs(clamped - this.lastGlassOpacity) > 0.002 || clamped === 0 || clamped === 1) {
      this.lastGlassOpacity = clamped;
      this.onGlassOpacityChange?.(clamped);
    }
  }

  private killTimeline(): void {
    if (this.timeline) {
      this.timeline.kill();
      this.timeline = null;
    }
  }

  dispose(): void {
    this.killTimeline();
    this.playing = false;
    this.onGlassOpacityChange = null;
    this.onIntroEvent = null;
    this.onComplete = null;
  }
}
