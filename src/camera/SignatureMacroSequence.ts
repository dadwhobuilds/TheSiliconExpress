import * as THREE from 'three';
import { CAMERA_PRESETS, SIGNALS, SIGNATURE_OVERLOOK, WORLD_SCALE } from '@/core/WorldLayout';
import { buildOverlookCurve, sampleOverlookPoint } from '@/railway/TrackGeometry';
import type { SimulationSnapshot } from '@/types/contracts';

export const SIGNATURE_FILM_DURATION = 10;
export const SIGNATURE_FILM_PREROLL = 14.25;

/** A restrained camera move and rack focus over one live pass of the Copper Line Local. */
export class SignatureMacroSequence {
  private readonly commuter = sampleOverlookPoint(
    buildOverlookCurve(),
    THREE.MathUtils.lerp(SIGNATURE_OVERLOOK.startFraction, SIGNATURE_OVERLOOK.endFraction, 0.34),
    SIGNATURE_OVERLOOK.innerOffset + 0.142,
    SIGNATURE_OVERLOOK.height + WORLD_SCALE.HUMAN_HEIGHT_AVG * 0.72
  );
  private readonly signal = new THREE.Vector3(
    ...SIGNALS.find(({ id }) => id === SIGNATURE_OVERLOOK.signalId)!.position
  ).add(new THREE.Vector3(0, 0.77, 0));
  private readonly trainNose = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly scratch = new THREE.Vector3();
  private startTime: number | null = null;
  private lastTime: number | null = null;
  private sawTrain = false;
  private fixedFocus = false;
  private active = false;

  start(fixedFocus: boolean): void {
    this.startTime = null;
    this.lastTime = null;
    this.sawTrain = false;
    this.fixedFocus = fixedFocus;
    this.active = true;
  }

  stop(): void {
    this.active = false;
  }

  isPlaying(): boolean {
    return this.active;
  }

  update(
    camera: THREE.PerspectiveCamera,
    target: THREE.Vector3,
    snapshot: SimulationSnapshot,
    currentFocus: number
  ): number {
    const firstFrame = this.startTime === null;
    this.startTime ??= snapshot.simTime;
    const dt = Math.max(0, snapshot.simTime - (this.lastTime ?? snapshot.simTime));
    this.lastTime = snapshot.simTime;
    const elapsed = snapshot.simTime - this.startTime;
    const dolly = 1 - THREE.MathUtils.smoothstep(elapsed, 0, SIGNATURE_FILM_DURATION);
    const preset = CAMERA_PRESETS.signature_macro;
    camera.position.set(
      preset.position[0] + 0.12 * dolly,
      preset.position[1] + 0.11 * dolly,
      preset.position[2] + 0.22 * dolly
    );
    target.set(preset.target[0] - 0.10 * dolly, preset.target[1], preset.target[2]);
    camera.lookAt(target);
    camera.updateMatrixWorld();

    if (elapsed >= SIGNATURE_FILM_DURATION) this.stop();
    if (this.fixedFocus) return preset.dofFocusDistance;

    let weight = 0;
    const train = snapshot.trains.find(({ id }) => id === 'TRN-02');
    const lead = train?.cars.find(({ isLead }) => isLead);
    if (lead && (train?.edgeId === 'E_A_SOUTH_HERO' || train?.edgeId === SIGNATURE_OVERLOOK.edgeId)) {
      this.trainNose.set(...lead.position)
        .addScaledVector(this.tangent.set(...lead.tangent), WORLD_SCALE.TRAIN_CAR_LENGTH * 0.44)
        .addScaledVector(this.up.set(...lead.up), WORLD_SCALE.TRAIN_CAR_HEIGHT * 0.69);
      if (this.viewDepth(camera, this.trainNose) > camera.near) {
        const screen = this.scratch.copy(this.trainNose).project(camera);
        const margin = 1 - Math.max(Math.abs(screen.x), Math.abs(screen.y));
        weight = THREE.MathUtils.smoothstep(margin, 0.04, 0.42);
        if (weight >= 0.8) this.sawTrain = true;
      }
    }

    const subjectDepth = this.viewDepth(camera, this.sawTrain ? this.signal : this.commuter);
    const trainDepth = weight > 0 ? this.viewDepth(camera, this.trainNose) : subjectDepth;
    const requestedDepth = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(subjectDepth, trainDepth, weight), 1.2, 40
    );
    return firstFrame ? requestedDepth : THREE.MathUtils.lerp(currentFocus, requestedDepth, 1 - Math.exp(-4.4 * dt));
  }

  private viewDepth(camera: THREE.PerspectiveCamera, point: THREE.Vector3): number {
    return -this.scratch.copy(point).applyMatrix4(camera.matrixWorldInverse).z;
  }
}
