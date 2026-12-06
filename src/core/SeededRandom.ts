/**
 * Deterministic Mulberry32 PRNG for reproducible procedural textures,
 * hardware placement, pedestrian spawning, and lighting jitter.
 */
export class SeededRandom {
  private state: number;

  constructor(seed: number | string = 1337) {
    this.state = typeof seed === 'string' ? SeededRandom.hashString(seed) : seed >>> 0;
    if (this.state === 0) {
      this.state = 0x6d2b79f5;
    }
  }

  static hashString(input: string): number {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** Returns a float in [0, 1). */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns a float in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Returns an integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  /** Returns true with probability p in [0, 1]. */
  chance(probability: number): boolean {
    return this.next() < probability;
  }

  /** Picks a uniformly random item from a non-empty readonly array. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('SeededRandom.pick called with empty array');
    }
    return items[Math.floor(this.next() * items.length)];
  }

  /** Returns a shuffled copy of the input array. */
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  /** Approximate standard normal distribution (Box-Muller). */
  gaussian(mean = 0, stdDev = 1): number {
    const u1 = Math.max(1e-7, this.next());
    const u2 = this.next();
    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return mean + z0 * stdDev;
  }

  /** Creates an independent child PRNG derived from a sub-key. */
  fork(label: string): SeededRandom {
    const mixed = (this.state ^ SeededRandom.hashString(label)) >>> 0;
    return new SeededRandom(mixed);
  }
}
