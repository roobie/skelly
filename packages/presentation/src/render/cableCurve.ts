import type { Vec3 } from '@skelly/engine/world';

/** How many straight pieces a cable is drawn in, whatever its length. */
export const CABLE_SEGMENTS = 96;
export const CABLE_POINTS = CABLE_SEGMENTS + 1;

/** Closer than this, in metres, two ends count as one point, and a span this far across counts as vertical. */
const COINCIDENT = 1e-3;
/** The bisection halves its bracket this often, which takes any slack a cable can have below what is seen. */
const BISECTIONS = 48;
/** How far up, in metres, a cable climbs onto what stands in its way; it runs through anything taller, as a wall. */
const CLIMB_METRES = 2;

/**
 * The height in metres of the ground a cable rests on at (`x`, `z`), looked for from `from` down to `until`; undefined
 * when there is none between them, and `blocked` where something too tall to climb stands at `from`.
 */
export type CableGround = (x: number, z: number, from: number, until: number) => number | 'blocked' | undefined;

interface GroundCells {
  readonly blockSize: number;
  readonly isSolid: (x: number, y: number, z: number) => boolean;
  /** How high, in blocks, whatever fills the cell above a floor raises it at the point (`u`, `v`) across the cell. */
  readonly floor: (cell: Readonly<Vec3>, low: readonly [number, number], high: readonly [number, number]) => number;
}

/** Reads the ground under a cable from the world's cells. */
export const cableGround =
  ({ blockSize, isSolid, floor }: GroundCells): CableGround =>
  (x, z, from, until) => {
    const [bx, bz] = [Math.floor(x / blockSize), Math.floor(z / blockSize)];
    const at: readonly [number, number] = [x / blockSize - bx, z / blockSize - bz];
    let y = Math.floor(from / blockSize);
    if (isSolid(bx, y, bz)) {
      const highest = y + Math.ceil(CLIMB_METRES / blockSize);
      do {
        y += 1;
      } while (y <= highest && isSolid(bx, y, bz));
      return y > highest ? 'blocked' : floor([bx, y, bz], at, at) * blockSize;
    }
    const lowest = Math.floor(until / blockSize) - 1;
    while (y > lowest && !isSolid(bx, y - 1, bz)) {
      y -= 1;
    }
    return y > lowest ? floor([bx, y, bz], at, at) * blockSize : undefined;
  };

/** The height at each share of the way across, of a cable `length` long hanging between ends `across` and `rise` apart. */
const hangingHeight = (across: number, rise: number, length: number): ((at: number) => number) => {
  const slack = Math.sqrt(Math.max(0, length * length - rise * rise));
  if (across < COINCIDENT || slack <= across) {
    return (at) => rise * at;
  }
  // The catenary through both ends: sinh(u) / u = slack / across, with the parameter a = across / 2u.
  const ratio = slack / across;
  let [low, high] = [0, 1];
  while (Math.sinh(high) / high < ratio) {
    high *= 2;
  }
  for (let step = 0; step < BISECTIONS; step += 1) {
    const middle = (low + high) / 2;
    if (Math.sinh(middle) / middle < ratio) {
      low = middle;
    } else {
      high = middle;
    }
  }
  const a = across / (low + high);
  const lowest = across / 2 - a * Math.asinh(rise / slack);
  // cosh p - cosh q as a product, which keeps its precision for a nearly taut cable, where both are close to 1.
  return (at) => 2 * a * Math.sinh((at * across - 2 * lowest) / (2 * a)) * Math.sinh((at * across) / (2 * a));
};

/** Shares of the way across that crowd towards the ends, where a slack cable drops steeply. */
const shareAt = (index: number): number => {
  const uniform = index / CABLE_SEGMENTS;
  return (uniform + (1 - Math.cos(Math.PI * uniform)) / 2) / 2;
};

export interface CableSpan {
  readonly from: Readonly<Vec3>;
  readonly to: Readonly<Vec3>;
  readonly length: number;
  readonly thickness: number;
  readonly ground: CableGround;
}

/**
 * Writes the points, in metres, of a cable between two ends: a catenary for its length, lying on the ground where it
 * would sag below it. A vertical span, and one as long as the cable, is straight. False, with nothing written, when
 * the ends coincide.
 */
export const cableCurve = ({ from, to, length, thickness, ground }: CableSpan, points: Float32Array): boolean => {
  const [dx, rise, dz] = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const across = Math.hypot(dx, dz);
  if (Math.hypot(across, rise) < COINCIDENT) {
    return false;
  }
  const hanging = hangingHeight(across, rise, length);
  const floors = new Float64Array(CABLE_POINTS).fill(Number.NEGATIVE_INFINITY);
  let resting = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < CABLE_POINTS; index += 1) {
    const at = shareAt(index);
    const [x, z] = [from[0] + dx * at, from[2] + dz * at];
    const height = from[1] + hanging(at);
    points[index * 3] = x;
    points[index * 3 + 1] = height;
    points[index * 3 + 2] = z;
    if (across >= COINCIDENT) {
      // From the straight line between the ends, or from where the cable already lies, whichever is higher.
      const top = Math.max(from[1] + rise * at, resting);
      const floor = ground(x, z, top, Math.min(height, top));
      // A wall leaves the cable at the height it met it.
      if (floor !== 'blocked') {
        resting = floor === undefined ? Number.NEGATIVE_INFINITY : floor + thickness / 2;
      }
      floors[index] = resting;
    }
  }
  // Between two points the higher ground counts at both, so the cable does not cut a step's corner.
  for (let index = 1; index < CABLE_SEGMENTS; index += 1) {
    const floor = Math.max(floors[index - 1]!, floors[index]!, floors[index + 1]!);
    points[index * 3 + 1] = Math.max(points[index * 3 + 1]!, floor);
  }
  return true;
};
