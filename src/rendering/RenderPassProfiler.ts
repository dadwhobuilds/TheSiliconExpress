import type { Pass } from 'three/examples/jsm/postprocessing/Pass.js';

interface TimerQueryExtension {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

interface TimingSummary {
  readonly samples: number;
  readonly meanMs: number;
  readonly medianMs: number;
  readonly p95Ms: number;
}

export interface RenderPassProfile {
  readonly gpuTiming: 'EXT_disjoint_timer_query_webgl2' | 'unavailable';
  readonly gpuDisjointEvents: number;
  readonly pendingGpuQueries: number;
  readonly stages: Readonly<Record<string, {
    readonly cpuSubmission: TimingSummary | null;
    readonly gpuElapsed: TimingSummary | null;
  }>>;
}

const SAMPLE_LIMIT = 90;
const QUERY_LIMIT = 36;

function summarize(samples: readonly number[]): TimingSummary | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const round = (value: number) => Number(value.toFixed(3));
  return {
    samples: samples.length,
    meanMs: round(samples.reduce((sum, value) => sum + value, 0) / samples.length),
    medianMs: round(sorted[Math.ceil(samples.length / 2) - 1]),
    p95Ms: round(sorted[Math.ceil(samples.length * 0.95) - 1]),
  };
}

/**
 * Instruments active Pass.render calls only while explicitly enabled. GPU
 * queries resolve asynchronously. CPU durations measure command submission,
 * including any driver backpressure, and are kept separate from GPU results.
 */
export class RenderPassProfiler {
  private readonly timer: TimerQueryExtension | null;
  private readonly timings = new Map<string, { cpu: number[]; gpu: number[] }>();
  private readonly pending: { query: WebGLQuery; stage: string }[] = [];
  private readonly restorePasses: (() => void)[] = [];
  private disjointEvents = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExtension | null;
  }

  wrap(pass: Pass, stage: string): void {
    const original = pass.render;
    const instrumented: Pass['render'] = (...args) =>
      this.measure(stage, () => original.apply(pass, args));
    pass.render = instrumented;
    this.restorePasses.push(() => {
      if (pass.render === instrumented) pass.render = original;
    });
  }

  measure(stage: string, render: () => void): void {
    const timer = this.timer;
    const gl = this.gl;
    let query: WebGLQuery | null = null;
    if (timer && this.pending.length < QUERY_LIMIT && !gl.isContextLost() &&
        gl.getQuery(timer.TIME_ELAPSED_EXT, gl.CURRENT_QUERY) === null) {
      query = gl.createQuery();
      if (query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    }

    const start = performance.now();
    try {
      render();
    } finally {
      this.record(stage, 'cpu', performance.now() - start);
      if (timer && query) {
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        this.pending.push({ query, stage });
      }
    }
  }

  poll(): void {
    const gl = this.gl;
    if (!this.timer || this.pending.length === 0) return;
    if (gl.isContextLost()) {
      this.discardPending();
      return;
    }
    if (gl.getParameter(this.timer.GPU_DISJOINT_EXT)) {
      this.disjointEvents++;
      this.discardPending();
      return;
    }

    while (this.pending.length > 0) {
      const { query, stage } = this.pending[0];
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      const nanoseconds: number = gl.getQueryParameter(query, gl.QUERY_RESULT);
      gl.deleteQuery(query);
      this.pending.shift();
      if (Number.isFinite(nanoseconds) && nanoseconds >= 0) {
        this.record(stage, 'gpu', nanoseconds / 1_000_000);
      }
    }
  }

  snapshot(): RenderPassProfile {
    this.poll();
    return {
      gpuTiming: this.timer ? 'EXT_disjoint_timer_query_webgl2' : 'unavailable',
      gpuDisjointEvents: this.disjointEvents,
      pendingGpuQueries: this.pending.length,
      stages: Object.fromEntries([...this.timings].map(([stage, times]) => [stage, {
        cpuSubmission: summarize(times.cpu),
        gpuElapsed: summarize(times.gpu),
      }])),
    };
  }

  dispose(): void {
    for (const restore of this.restorePasses) restore();
    this.restorePasses.length = 0;
    this.discardPending();
  }

  private record(stage: string, clock: 'cpu' | 'gpu', value: number): void {
    let timings = this.timings.get(stage);
    if (!timings) {
      timings = { cpu: [], gpu: [] };
      this.timings.set(stage, timings);
    }
    timings[clock].push(value);
    if (timings[clock].length > SAMPLE_LIMIT) timings[clock].shift();
  }

  private discardPending(): void {
    for (const { query } of this.pending) this.gl.deleteQuery(query);
    this.pending.length = 0;
  }
}
