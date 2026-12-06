import type {
  AudioSettings,
  IAudioEngine,
  ScenarioConfig,
  SimulationSnapshot,
  TrainBehavioralState,
  Vec3Tuple,
} from '@/types/contracts';
import { DEFAULT_AUDIO_SETTINGS } from '@/core/Config';
import { CROSSINGS } from '@/core/WorldLayout';
import {
  CoolingFanLayer,
  ElectricalHumLayer,
  TrainMotionLayer,
  createNoiseBuffer,
  playBrakeAndDoorChimeSfx,
  playCrossingBellStrike,
  playSwitchThrowSfx,
  playTrainHornSfx,
  playUiClickSfx,
} from '@/audio/ProceduralSounds';

const CROSSING_BELL_INTERVAL_SEC = 0.62;

function distance3(a: Vec3Tuple, b: Vec3Tuple): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Smooth cinema distance attenuation in miniature diorama coordinates.
 * Full strength within ~3.5 units, gentle inverse rolloff out to ~26 units.
 */
function computeDistanceAttenuation(dist: number, refDist = 4.0, maxDist = 26.0): number {
  if (dist <= refDist) return 1.0;
  if (dist >= maxDist) return 0.0;
  const t = (dist - refDist) / (maxDist - refDist);
  return Math.max(0, (1 - t) * (1 - t));
}

/**
 * Pure Web Audio procedural soundscape engine for PROJECT: SILICON EXPRESS.
 * Unlocks cleanly on first user gesture and synthesizes electrical hum, cooling fan airflow,
 * distance-attenuated train rumble/motor/clacks, crossing bells, switch clunks, and UI ticks.
 */
export class AudioManager implements IAudioEngine {
  private settings: AudioSettings = { ...DEFAULT_AUDIO_SETTINGS };
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private trainGain: GainNode | null = null;
  private uiGain: GainNode | null = null;

  private pinkNoise: AudioBuffer | null = null;
  private brownNoise: AudioBuffer | null = null;
  private whiteNoise: AudioBuffer | null = null;

  private humLayer: ElectricalHumLayer | null = null;
  private fanLayer: CoolingFanLayer | null = null;
  private trainLayer: TrainMotionLayer | null = null;

  private crossingBellTimers = new Map<string, number>();
  private lastTrainStates = new Map<string, TrainBehavioralState>();
  private lastCameraPos: Vec3Tuple = [0, 6, 14];
  private lastDoorChimeTime = 0;

  private unlockListenerAttached = false;
  private disposed = false;

  init(): void {
    if (this.disposed || this.unlockListenerAttached) return;
    this.unlockListenerAttached = true;
    window.addEventListener('pointerdown', this.handleUserGesture, { passive: true });
    window.addEventListener('keydown', this.handleUserGesture, { passive: true });
  }

  async unlock(): Promise<void> {
    if (this.disposed) return;
    if (!this.ctx) {
      this.createAudioGraph();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // Ignore browser autoplay rejection until a real gesture arrives
      }
    }
    this.applyGainSettings();
  }

  update(
    dt: number,
    snapshot: SimulationSnapshot | null,
    cameraPosition: Vec3Tuple,
    scenario: ScenarioConfig
  ): void {
    this.lastCameraPos = cameraPosition;
    if (this.disposed || !this.ctx || this.ctx.state !== 'running') return;
    if (this.settings.muted) {
      this.trainLayer?.update(dt, 0, 0, 0);
      return;
    }

    const now = this.ctx.currentTime;

    // 1. Update continuous chassis hum & cooling fan layers from scenario
    this.humLayer?.setIntensity(0.7 + scenario.cpuHeatIntensity * 0.7, now);
    this.fanLayer?.setFanRpmMultiplier(scenario.fanRpmMultiplier, now);

    // 2. Update continuous train rumble, traction motor, and rail clacks
    if (!snapshot || snapshot.paused) {
      this.trainLayer?.update(dt, 0, 0, 0);
      return;
    }

    let strongestScore = 0;
    let leadSpeed = 0;
    let leadProximity = 0;
    let aggregateEnergy = 0;

    for (const train of snapshot.trains) {
      const leadCar = train.cars[0];
      if (!leadCar) continue;

      const dist = distance3(cameraPosition, leadCar.position);
      const prox = computeDistanceAttenuation(dist, 3.2, 24.0);
      const speedNorm = Math.min(1.2, Math.abs(train.speed) / 3.2);
      const score = prox * speedNorm;
      aggregateEnergy += score;

      if (score > strongestScore) {
        strongestScore = score;
        leadSpeed = Math.abs(train.speed);
        leadProximity = prox;
      }

      // Detect arrival -> boarding transition for soft brake hiss + door chime
      const prevState = this.lastTrainStates.get(train.id);
      if (
        prevState &&
        prevState !== 'boarding' &&
        train.state === 'boarding' &&
        prox > 0.14 &&
        now - this.lastDoorChimeTime > 1.8 &&
        this.trainGain &&
        this.whiteNoise
      ) {
        this.lastDoorChimeTime = now;
        playBrakeAndDoorChimeSfx(this.ctx, this.trainGain, this.whiteNoise, prox * 0.85);
      }
      this.lastTrainStates.set(train.id, train.state);
    }

    const weightedIntensity = Math.min(1, aggregateEnergy * 0.85);
    this.trainLayer?.update(dt, weightedIntensity, leadSpeed, leadProximity);

    // 3. Rhythmic crossing warning bells for any active crossing
    for (const crossingDef of CROSSINGS) {
      const state = snapshot.crossings[crossingDef.id];
      if (!state || !state.bellActive) {
        this.crossingBellTimers.delete(crossingDef.id);
        continue;
      }

      const prevTimer = this.crossingBellTimers.get(crossingDef.id);
      const nextTimer = (prevTimer ?? CROSSING_BELL_INTERVAL_SEC) + dt;
      if (nextTimer >= CROSSING_BELL_INTERVAL_SEC) {
        this.crossingBellTimers.set(crossingDef.id, 0);
        const dist = distance3(cameraPosition, crossingDef.position);
        const atten = computeDistanceAttenuation(dist, 3.5, 22.0);
        if (this.trainGain && atten > 0.04) {
          playCrossingBellStrike(this.ctx, this.trainGain, atten);
        }
      } else {
        this.crossingBellTimers.set(crossingDef.id, nextTimer);
      }
    }
  }

  setSettings(partial: Partial<AudioSettings>): void {
    this.settings = {
      ...this.settings,
      ...partial,
      masterVolume: clamp01(partial.masterVolume ?? this.settings.masterVolume),
      ambientVolume: clamp01(partial.ambientVolume ?? this.settings.ambientVolume),
      trainVolume: clamp01(partial.trainVolume ?? this.settings.trainVolume),
      uiVolume: clamp01(partial.uiVolume ?? this.settings.uiVolume),
    };

    if (!this.settings.muted && !this.ctx) {
      void this.unlock();
    } else if (!this.settings.muted && this.ctx?.state === 'suspended') {
      void this.unlock();
    }

    this.applyGainSettings();
  }

  getSettings(): AudioSettings {
    return { ...this.settings };
  }

  playUiClick(): void {
    if (this.disposed || this.settings.muted) return;
    if (!this.ctx || !this.uiGain || this.ctx.state !== 'running') return;
    playUiClickSfx(this.ctx, this.uiGain);
  }

  playSwitchThrow(): void {
    if (this.disposed || this.settings.muted) return;
    if (!this.ctx || !this.uiGain || this.ctx.state !== 'running') return;
    playSwitchThrowSfx(this.ctx, this.uiGain);
  }

  playCrossingBell(crossingId: string): void {
    if (this.disposed || this.settings.muted) return;
    if (!this.ctx || !this.trainGain || this.ctx.state !== 'running') return;
    const def = CROSSINGS.find((c) => c.id === crossingId);
    const atten = def
      ? computeDistanceAttenuation(distance3(this.lastCameraPos, def.position), 3.5, 24.0)
      : 0.75;
    playCrossingBellStrike(this.ctx, this.trainGain, Math.max(0.25, atten));
  }

  playTrainHorn(_trainId: string): void {
    if (this.disposed || this.settings.muted) return;
    if (!this.ctx || !this.trainGain || this.ctx.state !== 'running') return;
    playTrainHornSfx(this.ctx, this.trainGain, 0.85);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.unlockListenerAttached) {
      window.removeEventListener('pointerdown', this.handleUserGesture);
      window.removeEventListener('keydown', this.handleUserGesture);
      this.unlockListenerAttached = false;
    }

    this.humLayer?.dispose();
    this.fanLayer?.dispose();
    this.trainLayer?.dispose();
    this.humLayer = null;
    this.fanLayer = null;
    this.trainLayer = null;

    this.ambientGain?.disconnect();
    this.trainGain?.disconnect();
    this.uiGain?.disconnect();
    this.masterGain?.disconnect();
    this.compressor?.disconnect();

    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.crossingBellTimers.clear();
    this.lastTrainStates.clear();
  }

  // -------------------------------------------------------------------------
  // Internal Graph Construction
  // -------------------------------------------------------------------------

  private readonly handleUserGesture = (): void => {
    void this.unlock();
  };

  private createAudioGraph(): void {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.18;

      const masterGain = ctx.createGain();
      const ambientGain = ctx.createGain();
      const trainGain = ctx.createGain();
      const uiGain = ctx.createGain();

      ambientGain.connect(masterGain);
      trainGain.connect(masterGain);
      uiGain.connect(masterGain);
      masterGain.connect(compressor);
      compressor.connect(ctx.destination);

      this.compressor = compressor;
      this.masterGain = masterGain;
      this.ambientGain = ambientGain;
      this.trainGain = trainGain;
      this.uiGain = uiGain;

      this.pinkNoise = createNoiseBuffer(ctx, 'pink', 3.0);
      this.brownNoise = createNoiseBuffer(ctx, 'brown', 3.0);
      this.whiteNoise = createNoiseBuffer(ctx, 'white', 1.5);

      this.humLayer = new ElectricalHumLayer(ctx, ambientGain);
      this.fanLayer = new CoolingFanLayer(ctx, ambientGain, this.pinkNoise);
      this.trainLayer = new TrainMotionLayer(ctx, trainGain, this.brownNoise);

      this.applyGainSettings();
    } catch {
      // Gracefully no-op in environments where AudioContext cannot initialize
      this.ctx = null;
    }
  }

  private applyGainSettings(): void {
    if (!this.ctx || !this.masterGain || !this.ambientGain || !this.trainGain || !this.uiGain) {
      return;
    }
    const now = this.ctx.currentTime;
    const masterTarget = this.settings.muted ? 0.0 : this.settings.masterVolume;

    this.masterGain.gain.setTargetAtTime(masterTarget, now, 0.06);
    this.ambientGain.gain.setTargetAtTime(this.settings.ambientVolume, now, 0.08);
    this.trainGain.gain.setTargetAtTime(this.settings.trainVolume, now, 0.08);
    this.uiGain.gain.setTargetAtTime(this.settings.uiVolume, now, 0.05);
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}
