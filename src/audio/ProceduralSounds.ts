/**
 * Pure Web Audio API procedural sound synthesis for PROJECT: SILICON EXPRESS.
 * Zero external audio files — every ambient texture, rail clack, metallic crossing bell,
 * mechanical turnout clunk, pneumatic brake hiss, and brass UI tick is synthesized live.
 */

export type NoiseColor = 'white' | 'pink' | 'brown';

/**
 * Generates a loopable mono noise AudioBuffer of the requested spectral color.
 */
export function createNoiseBuffer(
  ctx: AudioContext,
  color: NoiseColor,
  durationSeconds = 3.0
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1024, Math.floor(sampleRate * durationSeconds));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);

  if (color === 'white') {
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  if (color === 'pink') {
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const sample = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      data[i] = Math.max(-1, Math.min(1, sample));
    }
    return buffer;
  }

  // Brown noise (integrated white noise with gentle leak to prevent DC drift)
  let lastOut = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    lastOut = (lastOut + 0.02 * white) / 1.02;
    data[i] = Math.max(-1, Math.min(1, lastOut * 3.2));
  }

  // Crossfade loop seam (last 256 samples) so looping is seamless
  const fade = Math.min(256, Math.floor(length / 8));
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    const endIdx = length - fade + i;
    data[endIdx] = data[endIdx] * (1 - t) + data[i] * t;
  }
  return buffer;
}

/**
 * Continuous warm low electrical chassis hum (filtered 60Hz sine + 120Hz triangle).
 */
export class ElectricalHumLayer {
  private readonly osc60: OscillatorNode;
  private readonly osc120: OscillatorNode;
  private readonly osc120Gain: GainNode;
  private readonly filter: BiquadFilterNode;
  private readonly output: GainNode;
  private disposed = false;

  constructor(ctx: AudioContext, destination: AudioNode) {
    this.output = ctx.createGain();
    this.output.gain.value = 0.055;

    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 210;
    this.filter.Q.value = 0.8;

    this.osc60 = ctx.createOscillator();
    this.osc60.type = 'sine';
    this.osc60.frequency.value = 60;

    this.osc120 = ctx.createOscillator();
    this.osc120.type = 'triangle';
    this.osc120.frequency.value = 120;

    this.osc120Gain = ctx.createGain();
    this.osc120Gain.gain.value = 0.28;

    this.osc60.connect(this.filter);
    this.osc120.connect(this.osc120Gain);
    this.osc120Gain.connect(this.filter);
    this.filter.connect(this.output);
    this.output.connect(destination);

    this.osc60.start();
    this.osc120.start();
  }

  setIntensity(intensity: number, now: number): void {
    if (this.disposed) return;
    const clamped = Math.max(0.2, Math.min(2.0, intensity));
    this.output.gain.setTargetAtTime(0.045 * clamped, now, 0.35);
    this.filter.frequency.setTargetAtTime(175 + clamped * 45, now, 0.35);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.osc60.stop();
      this.osc120.stop();
    } catch {
      // Already stopped
    }
    this.osc60.disconnect();
    this.osc120.disconnect();
    this.osc120Gain.disconnect();
    this.filter.disconnect();
    this.output.disconnect();
  }
}

/**
 * Continuous cooling fan airflow ambience driven by scenario.fanRpmMultiplier.
 */
export class CoolingFanLayer {
  private readonly noiseSource: AudioBufferSourceNode;
  private readonly bandpass: BiquadFilterNode;
  private readonly lowShelf: BiquadFilterNode;
  private readonly output: GainNode;
  private disposed = false;

  constructor(ctx: AudioContext, destination: AudioNode, pinkNoise: AudioBuffer) {
    this.output = ctx.createGain();
    this.output.gain.value = 0.08;

    this.bandpass = ctx.createBiquadFilter();
    this.bandpass.type = 'bandpass';
    this.bandpass.frequency.value = 280;
    this.bandpass.Q.value = 0.9;

    this.lowShelf = ctx.createBiquadFilter();
    this.lowShelf.type = 'lowpass';
    this.lowShelf.frequency.value = 950;

    this.noiseSource = ctx.createBufferSource();
    this.noiseSource.buffer = pinkNoise;
    this.noiseSource.loop = true;

    this.noiseSource.connect(this.bandpass);
    this.bandpass.connect(this.lowShelf);
    this.lowShelf.connect(this.output);
    this.output.connect(destination);

    this.noiseSource.start();
  }

  setFanRpmMultiplier(rpmMultiplier: number, now: number): void {
    if (this.disposed) return;
    const rpm = Math.max(0.3, Math.min(3.0, rpmMultiplier));
    const cutoff = 175 + rpm * 165;
    const gain = 0.038 + rpm * 0.045;
    this.bandpass.frequency.setTargetAtTime(cutoff, now, 0.45);
    this.lowShelf.frequency.setTargetAtTime(600 + rpm * 380, now, 0.45);
    this.output.gain.setTargetAtTime(gain, now, 0.45);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.noiseSource.stop();
    } catch {
      // Already stopped
    }
    this.noiseSource.disconnect();
    this.bandpass.disconnect();
    this.lowShelf.disconnect();
    this.output.disconnect();
  }
}

/**
 * Continuous dynamic train wheel rumble + soft electric traction motor hum
 * + rhythmic procedural rail-joint clacks proportional to nearest moving train speed.
 */
export class TrainMotionLayer {
  private readonly ctx: AudioContext;
  private readonly destination: AudioNode;

  private readonly rumbleSource: AudioBufferSourceNode;
  private readonly rumbleFilter: BiquadFilterNode;
  private readonly rumbleGain: GainNode;

  private readonly motorOscA: OscillatorNode;
  private readonly motorOscB: OscillatorNode;
  private readonly motorFilter: BiquadFilterNode;
  private readonly motorGain: GainNode;

  private clackAccumulator = 0;
  private disposed = false;

  constructor(ctx: AudioContext, destination: AudioNode, brownNoise: AudioBuffer) {
    this.ctx = ctx;
    this.destination = destination;

    // Wheel-on-rail rumble
    this.rumbleSource = ctx.createBufferSource();
    this.rumbleSource.buffer = brownNoise;
    this.rumbleSource.loop = true;

    this.rumbleFilter = ctx.createBiquadFilter();
    this.rumbleFilter.type = 'bandpass';
    this.rumbleFilter.frequency.value = 140;
    this.rumbleFilter.Q.value = 0.7;

    this.rumbleGain = ctx.createGain();
    this.rumbleGain.gain.value = 0.0001;

    this.rumbleSource.connect(this.rumbleFilter);
    this.rumbleFilter.connect(this.rumbleGain);
    this.rumbleGain.connect(destination);
    this.rumbleSource.start();

    // Subtle electric miniature traction motor pitch
    this.motorOscA = ctx.createOscillator();
    this.motorOscA.type = 'sine';
    this.motorOscA.frequency.value = 190;

    this.motorOscB = ctx.createOscillator();
    this.motorOscB.type = 'triangle';
    this.motorOscB.frequency.value = 382;

    this.motorFilter = ctx.createBiquadFilter();
    this.motorFilter.type = 'bandpass';
    this.motorFilter.frequency.value = 320;
    this.motorFilter.Q.value = 1.6;

    this.motorGain = ctx.createGain();
    this.motorGain.gain.value = 0.0001;

    this.motorOscA.connect(this.motorFilter);
    this.motorOscB.connect(this.motorFilter);
    this.motorFilter.connect(this.motorGain);
    this.motorGain.connect(destination);
    this.motorOscA.start();
    this.motorOscB.start();
  }

  /**
   * @param dt Frame delta in seconds
   * @param weightedIntensity Combined proximity * speed intensity [0..1]
   * @param leadSpeed Speed (world units/sec) of the loudest/closest moving train
   * @param proximity Attenuation [0..1] for the loudest/closest train
   */
  update(dt: number, weightedIntensity: number, leadSpeed: number, proximity: number): void {
    if (this.disposed) return;
    const now = this.ctx.currentTime;
    const clampedIntensity = Math.max(0, Math.min(1, weightedIntensity));
    const speedNorm = Math.max(0, Math.min(1.4, leadSpeed / 3.5));

    // Wheel rumble
    const targetRumbleGain = clampedIntensity > 0.01 ? clampedIntensity * 0.22 : 0.0001;
    const targetRumbleFreq = 95 + speedNorm * 140;
    this.rumbleGain.gain.setTargetAtTime(targetRumbleGain, now, 0.14);
    this.rumbleFilter.frequency.setTargetAtTime(targetRumbleFreq, now, 0.14);

    // Electric traction motor
    const targetMotorGain = clampedIntensity > 0.02 ? clampedIntensity * 0.024 : 0.0001;
    const baseMotorFreq = 165 + speedNorm * 240;
    this.motorGain.gain.setTargetAtTime(targetMotorGain, now, 0.14);
    this.motorOscA.frequency.setTargetAtTime(baseMotorFreq, now, 0.12);
    this.motorOscB.frequency.setTargetAtTime(baseMotorFreq * 2.01, now, 0.12);
    this.motorFilter.frequency.setTargetAtTime(baseMotorFreq * 1.45, now, 0.12);

    // Rhythmic rail-joint clacks ("ta-dum ... ta-dum")
    if (leadSpeed > 0.25 && proximity > 0.08) {
      // Rail joint spacing in world units (~2.2 units per rail segment)
      const cadenceHz = Math.min(4.8, Math.max(0.35, leadSpeed / 2.2));
      this.clackAccumulator += dt * cadenceHz;
      if (this.clackAccumulator >= 1.0) {
        this.clackAccumulator -= Math.floor(this.clackAccumulator);
        const clackGain = Math.min(0.14, proximity * (0.04 + speedNorm * 0.08));
        this.triggerRailClack(now, clackGain, speedNorm);
      }
    } else {
      this.clackAccumulator = 0;
    }
  }

  private triggerRailClack(startTime: number, gain: number, speedNorm: number): void {
    // Double-bogie tap separated by ~65-110ms depending on train speed
    const bogieGapSec = Math.max(0.055, 0.12 - speedNorm * 0.045);
    this.scheduleSingleTap(startTime, gain, 680 + speedNorm * 180);
    this.scheduleSingleTap(startTime + bogieGapSec, gain * 0.78, 590 + speedNorm * 160);
  }

  private scheduleSingleTap(time: number, gain: number, freq: number): void {
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, time);
    osc.frequency.exponentialRampToValueAtTime(140, time + 0.032);

    filter.type = 'bandpass';
    filter.frequency.value = freq * 1.15;
    filter.Q.value = 2.2;

    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(gain, time + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.038);

    osc.connect(filter);
    filter.connect(env);
    env.connect(this.destination);

    osc.start(time);
    osc.stop(time + 0.045);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.rumbleSource.stop();
      this.motorOscA.stop();
      this.motorOscB.stop();
    } catch {
      // Already stopped
    }
    this.rumbleSource.disconnect();
    this.rumbleFilter.disconnect();
    this.rumbleGain.disconnect();
    this.motorOscA.disconnect();
    this.motorOscB.disconnect();
    this.motorFilter.disconnect();
    this.motorGain.disconnect();
  }
}

// ---------------------------------------------------------------------------
// One-Shot Procedural Sound Effects
// ---------------------------------------------------------------------------

/**
 * Crisp miniature metallic railroad crossing warning bell strike.
 */
export function playCrossingBellStrike(
  ctx: AudioContext,
  destination: AudioNode,
  attenuation = 1.0
): void {
  const level = Math.max(0, Math.min(1, attenuation));
  if (level < 0.02) return;

  const now = ctx.currentTime;
  const partials: readonly { freq: number; gain: number; decay: number }[] = [
    { freq: 1188, gain: 0.13, decay: 0.36 },
    { freq: 2435, gain: 0.075, decay: 0.24 },
    { freq: 3710, gain: 0.038, decay: 0.14 },
  ];

  const master = ctx.createGain();
  master.gain.value = level * 0.85;
  master.connect(destination);

  for (const p of partials) {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(p.freq, now);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(p.gain, now + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, now + p.decay);

    osc.connect(env);
    env.connect(master);

    osc.start(now);
    osc.stop(now + p.decay + 0.02);
  }
}

/**
 * Mechanical railway switch throw: solid low blade thud + crisp brass latch click.
 */
export function playSwitchThrowSfx(ctx: AudioContext, destination: AudioNode): void {
  const now = ctx.currentTime;

  // Low mechanical thud
  const thudOsc = ctx.createOscillator();
  const thudEnv = ctx.createGain();
  thudOsc.type = 'sine';
  thudOsc.frequency.setValueAtTime(135, now);
  thudOsc.frequency.exponentialRampToValueAtTime(48, now + 0.085);

  thudEnv.gain.setValueAtTime(0.0001, now);
  thudEnv.gain.linearRampToValueAtTime(0.24, now + 0.006);
  thudEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.1);

  thudOsc.connect(thudEnv);
  thudEnv.connect(destination);
  thudOsc.start(now);
  thudOsc.stop(now + 0.11);

  // Brass latch snap (delayed 26ms)
  const snapTime = now + 0.026;
  const snapOsc = ctx.createOscillator();
  const snapFilter = ctx.createBiquadFilter();
  const snapEnv = ctx.createGain();

  snapOsc.type = 'triangle';
  snapOsc.frequency.setValueAtTime(1480, snapTime);
  snapOsc.frequency.exponentialRampToValueAtTime(620, snapTime + 0.04);

  snapFilter.type = 'bandpass';
  snapFilter.frequency.value = 1650;
  snapFilter.Q.value = 3.2;

  snapEnv.gain.setValueAtTime(0.0001, snapTime);
  snapEnv.gain.linearRampToValueAtTime(0.16, snapTime + 0.003);
  snapEnv.gain.exponentialRampToValueAtTime(0.0001, snapTime + 0.05);

  snapOsc.connect(snapFilter);
  snapFilter.connect(snapEnv);
  snapEnv.connect(destination);
  snapOsc.start(snapTime);
  snapOsc.stop(snapTime + 0.06);
}

/**
 * Soft pneumatic air-brake release hiss + warm two-note miniature door chime.
 */
export function playBrakeAndDoorChimeSfx(
  ctx: AudioContext,
  destination: AudioNode,
  whiteNoise: AudioBuffer,
  attenuation = 1.0
): void {
  const level = Math.max(0, Math.min(1, attenuation));
  if (level < 0.03) return;
  const now = ctx.currentTime;

  // Pneumatic brake hiss
  const src = ctx.createBufferSource();
  src.buffer = whiteNoise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(2800, now);
  filter.frequency.exponentialRampToValueAtTime(1500, now + 0.35);
  filter.Q.value = 1.4;

  const hissEnv = ctx.createGain();
  hissEnv.gain.setValueAtTime(0.0001, now);
  hissEnv.gain.linearRampToValueAtTime(0.045 * level, now + 0.04);
  hissEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);

  src.connect(filter);
  filter.connect(hissEnv);
  hissEnv.connect(destination);
  src.start(now);
  src.stop(now + 0.42);

  // Subtle two-tone station door chime (warm fifth: E6 -> B5)
  const chimeNotes = [
    { freq: 1318.5, offset: 0.14 },
    { freq: 987.77, offset: 0.3 },
  ];
  for (const n of chimeNotes) {
    const t = now + n.offset;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(n.freq, t);

    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(0.04 * level, t + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);

    osc.connect(env);
    env.connect(destination);
    osc.start(t);
    osc.stop(t + 0.31);
  }
}

/**
 * Restrained brass-detent UI confirmation tick.
 */
export function playUiClickSfx(ctx: AudioContext, destination: AudioNode): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(1520, now);
  osc.frequency.exponentialRampToValueAtTime(840, now + 0.022);

  env.gain.setValueAtTime(0.0001, now);
  env.gain.linearRampToValueAtTime(0.09, now + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0001, now + 0.026);

  osc.connect(env);
  env.connect(destination);
  osc.start(now);
  osc.stop(now + 0.032);
}

/**
 * Warm miniature commuter train dual-tone horn.
 */
export function playTrainHornSfx(
  ctx: AudioContext,
  destination: AudioNode,
  attenuation = 1.0
): void {
  const level = Math.max(0, Math.min(1, attenuation));
  if (level < 0.03) return;
  const now = ctx.currentTime;

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 1150;
  filter.Q.value = 1.2;

  const masterEnv = ctx.createGain();
  masterEnv.gain.setValueAtTime(0.0001, now);
  masterEnv.gain.linearRampToValueAtTime(0.085 * level, now + 0.055);
  masterEnv.gain.setValueAtTime(0.078 * level, now + 0.32);
  masterEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.58);

  filter.connect(masterEnv);
  masterEnv.connect(destination);

  const freqs = [392.0, 493.88]; // G4 + B4 warm miniature chime horn
  for (const freq of freqs) {
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, now);
    osc.connect(filter);
    osc.start(now);
    osc.stop(now + 0.62);
  }
}
