import { describe, expect, it, vi } from 'vitest';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { RenderPassProfiler } from '../RenderPassProfiler';

describe('RenderPassProfiler', () => {
  it('records CPU submission when timer queries are unavailable and restores the pass', () => {
    const gl = { getExtension: () => null } as unknown as WebGL2RenderingContext;
    const profiler = new RenderPassProfiler(gl);
    const pass = new Pass();
    const original = vi.fn();
    pass.render = original;
    const renderArgs = [] as unknown as Parameters<Pass['render']>;
    profiler.wrap(pass, 'beauty');
    pass.render(...renderArgs);

    expect(original).toHaveBeenCalledOnce();
    expect(profiler.snapshot()).toMatchObject({
      gpuTiming: 'unavailable',
      stages: { beauty: { cpuSubmission: { samples: 1 }, gpuElapsed: null } },
    });
    profiler.dispose();
    expect(pass.render).toBe(original);
  });

  it('publishes only available, non-disjoint GPU results and releases every query', () => {
    const TIME_ELAPSED_EXT = 0x88BF;
    const GPU_DISJOINT_EXT = 0x8FBB;
    const QUERY_RESULT_AVAILABLE = 0x8867;
    let ready = false;
    let disjoint = false;
    const context = {
      getExtension: () => ({ TIME_ELAPSED_EXT, GPU_DISJOINT_EXT }),
      CURRENT_QUERY: 0x8865,
      QUERY_RESULT: 0x8866,
      QUERY_RESULT_AVAILABLE,
      isContextLost: () => false,
      getQuery: () => null,
      getParameter: () => disjoint,
      createQuery: () => ({}),
      beginQuery: vi.fn(),
      endQuery: vi.fn(),
      deleteQuery: vi.fn(),
      getQueryParameter: (_query: unknown, pname: number) => pname === QUERY_RESULT_AVAILABLE ? ready : 2_500_000,
    };
    const profiler = new RenderPassProfiler(context as unknown as WebGL2RenderingContext);
    profiler.measure('bloom', () => {});
    expect(profiler.snapshot()).toMatchObject({
      pendingGpuQueries: 1,
      stages: { bloom: { gpuElapsed: null } },
    });
    ready = true;
    expect(profiler.snapshot()).toMatchObject({
      pendingGpuQueries: 0,
      stages: { bloom: { gpuElapsed: { samples: 1, meanMs: 2.5 } } },
    });

    profiler.measure('bloom', () => {});
    disjoint = true;
    expect(profiler.snapshot()).toMatchObject({
      pendingGpuQueries: 0,
      gpuDisjointEvents: 1,
      stages: { bloom: { cpuSubmission: { samples: 2 }, gpuElapsed: { samples: 1 } } },
    });
    profiler.dispose();
    expect(context.beginQuery).toHaveBeenCalledTimes(2);
    expect(context.endQuery).toHaveBeenCalledTimes(2);
    expect(context.deleteQuery).toHaveBeenCalledTimes(2);
  });
});
