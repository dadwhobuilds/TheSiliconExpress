import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '@/core/EventBus';
import { SeededRandom } from '@/core/SeededRandom';
import { Time } from '@/core/Time';
import { QUALITY_PRESETS, SCENARIO_CONFIGS } from '@/core/Config';

describe('SeededRandom', () => {
  it('produces identical deterministic sequences for the same seed', () => {
    const a = new SeededRandom(42);
    const b = new SeededRandom(42);
    const seqA = Array.from({ length: 12 }, () => a.next());
    const seqB = Array.from({ length: 12 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('supports string seeds, ranges, integers, pick, and forks', () => {
    const rng = new SeededRandom('silicon-express');
    for (let i = 0; i < 50; i++) {
      const r = rng.range(-5, 5);
      expect(r).toBeGreaterThanOrEqual(-5);
      expect(r).toBeLessThan(5);
      const n = rng.int(1, 6);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(6);
    }
    const childA = rng.fork('crowd');
    const childB = rng.fork('crowd');
    expect(childA.next()).toBe(childB.next());
  });
});

describe('EventBus', () => {
  it('delivers typed events and supports unsubscribe and once', () => {
    const bus = new EventBus();
    const onScenario = vi.fn();
    const onceToast = vi.fn();

    const off = bus.on('sim:scenarioChanged', onScenario);
    bus.once('ui:toast', onceToast);

    bus.emit('sim:scenarioChanged', { scenario: 'rush_hour' });
    bus.emit('ui:toast', { message: 'Hello', tone: 'info' });
    bus.emit('ui:toast', { message: 'Ignored', tone: 'info' });
    off();
    bus.emit('sim:scenarioChanged', { scenario: 'night' });

    expect(onScenario).toHaveBeenCalledTimes(1);
    expect(onScenario).toHaveBeenCalledWith({ scenario: 'rush_hour' });
    expect(onceToast).toHaveBeenCalledTimes(1);
  });
});

describe('Time', () => {
  it('clamps delta, applies timeScale, and halts simDt when paused', () => {
    const time = new Time(0.05);
    const step1 = time.stepFixed(0.2);
    expect(step1.rawDt).toBeCloseTo(0.05, 5);
    expect(step1.simDt).toBeCloseTo(0.05, 5);

    time.setTimeScale(2.0);
    const step2 = time.stepFixed(0.02);
    expect(step2.simDt).toBeCloseTo(0.04, 5);

    time.setPaused(true);
    const step3 = time.stepFixed(0.02);
    expect(step3.rawDt).toBeCloseTo(0.02, 5);
    expect(step3.simDt).toBe(0);
  });
});

describe('Config presets', () => {
  it('exposes all quality presets and scenario configs', () => {
    expect(Object.keys(QUALITY_PRESETS)).toEqual(['low', 'medium', 'high', 'cinematic']);
    expect(Object.keys(SCENARIO_CONFIGS)).toEqual([
      'normal',
      'rush_hour',
      'night',
      'maintenance',
      'workload',
      'quiet',
    ]);
  });
});
