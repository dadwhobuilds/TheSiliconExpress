/**
 * Frame timing and simulation clock manager with delta clamping,
 * time-scale control, pause support, and smoothed FPS telemetry.
 */
export class Time {
  private lastTimestampMs: number | null = null;
  private rawDeltaSeconds = 0;
  private simDeltaSeconds = 0;
  private elapsedWallSeconds = 0;
  private elapsedSimSeconds = 0;
  private paused = false;
  private timeScale = 1.0;
  private maxDeltaSeconds = 0.05;
  private smoothedFrameMs = 16.67;

  constructor(maxDeltaSeconds = 0.05) {
    this.maxDeltaSeconds = maxDeltaSeconds;
  }

  /** Advance clock from a DOMHighResTimeStamp (ms). */
  tick(timestampMs: number, maxDeltaSeconds = this.maxDeltaSeconds): { rawDt: number; simDt: number } {
    if (this.lastTimestampMs === null) {
      this.lastTimestampMs = timestampMs;
      this.rawDeltaSeconds = 1 / 60;
    } else {
      const deltaMs = Math.max(0, timestampMs - this.lastTimestampMs);
      this.lastTimestampMs = timestampMs;
      if (deltaMs > 0 && deltaMs < 1000) {
        this.smoothedFrameMs = this.smoothedFrameMs * 0.9 + deltaMs * 0.1;
      }
      this.rawDeltaSeconds = Math.min(deltaMs / 1000, maxDeltaSeconds);
    }

    this.elapsedWallSeconds += this.rawDeltaSeconds;
    this.simDeltaSeconds = this.paused ? 0 : this.rawDeltaSeconds * this.timeScale;
    this.elapsedSimSeconds += this.simDeltaSeconds;

    return { rawDt: this.rawDeltaSeconds, simDt: this.simDeltaSeconds };
  }

  /** Advance clock deterministically by a fixed step in seconds (useful for tests). */
  stepFixed(dtSeconds: number): { rawDt: number; simDt: number } {
    const clamped = Math.max(0, Math.min(dtSeconds, this.maxDeltaSeconds));
    this.rawDeltaSeconds = clamped;
    this.elapsedWallSeconds += clamped;
    this.simDeltaSeconds = this.paused ? 0 : clamped * this.timeScale;
    this.elapsedSimSeconds += this.simDeltaSeconds;
    if (clamped > 0) {
      this.smoothedFrameMs = clamped * 1000;
    }
    return { rawDt: this.rawDeltaSeconds, simDt: this.simDeltaSeconds };
  }

  get rawDt(): number {
    return this.rawDeltaSeconds;
  }

  get simDt(): number {
    return this.simDeltaSeconds;
  }

  get elapsedWall(): number {
    return this.elapsedWallSeconds;
  }

  get elapsedSim(): number {
    return this.elapsedSimSeconds;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get scale(): number {
    return this.timeScale;
  }

  get frameTimeMs(): number {
    return this.smoothedFrameMs;
  }

  get fps(): number {
    return this.smoothedFrameMs > 0.001 ? 1000 / this.smoothedFrameMs : 60;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  setTimeScale(scale: number): void {
    this.timeScale = Math.max(0.1, Math.min(4.0, scale));
  }

  reset(): void {
    this.lastTimestampMs = null;
    this.rawDeltaSeconds = 0;
    this.simDeltaSeconds = 0;
    this.elapsedWallSeconds = 0;
    this.elapsedSimSeconds = 0;
  }
}
