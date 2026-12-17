// Seeded randomness: stateless noise for worldgen, and random streams for systems.

/** Hash of integer coordinates to [0, 1). */
export const hash3 = (seed: number, x: number, y: number, z: number): number => {
  let h = seed ^ Math.imul(x, 0x27_d4_eb_2d) ^ Math.imul(y, 0x16_56_67_b1) ^ Math.imul(z, 0x9e_37_79_b1);
  h = Math.imul(h ^ (h >>> 15), 0x85_eb_ca_6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2_b2_ae_35);
  h ^= h >>> 16;
  return (h >>> 0) / 4_294_967_296;
};

const smooth = (t: number): number => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const SIMPLEX_GRADIENTS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
];

/** Smooth 2D value noise in [0, 1). */
export const valueNoise2 = (seed: number, x: number, z: number): number => {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = smooth(x - x0);
  const tz = smooth(z - z0);
  const a = lerp(hash3(seed, x0, 0, z0), hash3(seed, x0 + 1, 0, z0), tx);
  const b = lerp(hash3(seed, x0, 0, z0 + 1), hash3(seed, x0 + 1, 0, z0 + 1), tx);
  return lerp(a, b, tz);
};

/**
 * A bound on the magnitude of `simplexNoise2` for any seed. A corner at distance r adds at most f(r) = 70 (0.5 - r^2)^4 r,
 * since gradients have unit length and the dot product is at most r. The point lies in an equilateral triangle of side
 * sqrt(2/3) whose corners are the three it sums, so the noise is at most the greatest sum of f over the three corner
 * distances anywhere in that triangle. Scanning the triangle on a 2000-step barycentric grid puts that sum at 0.7056,
 * where it is flat, so the margin to 0.71 covers the scan: a corner's envelope has a slope of at most 4.375, so the sum
 * is 13.125-Lipschitz, and the grid vertex nearest any point is within sqrt(2/3) / (2000 sqrt(3)) of it, so the sum
 * climbs by under 0.0031 between vertices.
 */
export const SIMPLEX_NOISE2_BOUND = 0.71;

/** Seeded 2D simplex noise, within `SIMPLEX_NOISE2_BOUND` of zero. */
export const simplexNoise2 = (seed: number, x: number, z: number): number => {
  const skew = (Math.sqrt(3) - 1) / 2;
  const unskew = (3 - Math.sqrt(3)) / 6;
  const cell = Math.floor(x + (x + z) * skew);
  const row = Math.floor(z + (x + z) * skew);
  const origin = (cell + row) * unskew;
  const x0 = x - (cell - origin);
  const z0 = z - (row - origin);
  const [i1, j1] = x0 > z0 ? [1, 0] : [0, 1];
  const corners: readonly [number, number, number, number][] = [
    [cell, row, x0, z0],
    [cell + i1, row + j1, x0 - i1 + unskew, z0 - j1 + unskew],
    [cell + 1, row + 1, x0 - 1 + 2 * unskew, z0 - 1 + 2 * unskew],
  ];
  let sum = 0;
  for (const [cx, cz, dx, dz] of corners) {
    const attenuation = 0.5 - dx * dx - dz * dz;
    if (attenuation > 0) {
      const gradient = SIMPLEX_GRADIENTS[Math.floor(hash3(seed, cx, 0, cz) * SIMPLEX_GRADIENTS.length)]!;
      sum += attenuation ** 4 * (gradient[0] * dx + gradient[1] * dz);
    }
  }
  return 70 * sum;
};

/** Fractal (octave-summed) value noise in [0, 1). */
export const fbm2 = (seed: number, x: number, z: number, octaves: number): number => {
  let sum = 0;
  let norm = 0;
  let amp = 1;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2(seed + i * 1013, x * freq, z * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
};

export const pickWeighted = <T extends { readonly weight: number }>(choices: readonly T[], rng: Rng): T | undefined => {
  if (choices.some(({ weight }) => !Number.isFinite(weight) || weight < 0)) {
    throw new Error('Weights must be finite and nonnegative');
  }
  const candidates = choices.filter(({ weight }) => weight > 0);
  if (candidates.length === 0) {
    return undefined;
  }
  const largest = Math.max(...candidates.map(({ weight }) => weight));
  const total = candidates.reduce((sum, { weight }) => sum + weight / largest, 0);
  let remaining = rng.range(0, total);
  for (const candidate of candidates) {
    remaining -= candidate.weight / largest;
    if (remaining < 0) {
      return candidate;
    }
  }
  return candidates.at(-1);
};

// ---- random streams ----

/** The four words of an sfc32 generator's state; saves store it as is. */
export type RngState = readonly [number, number, number, number];

/** FNV-1a hash of a string. */
const hashString = (text: string): number => {
  let h = 0x81_1c_9d_c5;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01_00_01_93);
  }
  return h >>> 0;
};

/**
 * A seeded random stream (sfc32). Every system draws from its own stream, derived
 * from the world seed and the system's id, never from `Math.random` (`packages/deadvox/DESIGN.md`, "Determinism").
 */
export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(state: RngState) {
    [this.a, this.b, this.c, this.d] = state;
  }

  /** The stream for a system: the same seed and id always give the same numbers. */
  static stream(seed: number, id: string): Rng {
    const h = hashString(id);
    const rng = new Rng([seed | 0, h | 0, Math.imul(seed ^ h, 0x9e_37_79_b1), 1]);
    for (let i = 0; i < 12; i++) {
      rng.next();
    }
    return rng;
  }

  /** A number in [0, 1). */
  next(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4_294_967_296;
  }

  /** An integer in [min, max], both inclusive. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** A number in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** True with probability p. */
  chance(p: number): boolean {
    return this.next() < p;
  }

  state(): RngState {
    return [this.a, this.b, this.c, this.d];
  }
}
