import type { Vec3 } from './coords.ts';

/** A point in the plane a body crosses an aperture in. */
export type Point2 = readonly [number, number];

/** Slack that keeps shapes touching along an edge from counting as overlapping. */
const TOUCH_METRES = 1e-3;

/** How finely a free rectangle is looked for along the aperture, beyond the places its edges can rest against. */
const SEARCH_STEP_METRES = 0.01;

/** The 12 edges of a box, as pairs of indices into `boxCorners`' corner order. */
const BOX_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

const cross = (o: Point2, a: Point2, b: Point2): number =>
  (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** The convex hull of `points`, counter-clockwise. */
const hullOf = (points: readonly Point2[]): Point2[] => {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (ordered: readonly Point2[]): Point2[] => {
    const chain: Point2[] = [];
    for (const point of ordered) {
      while (chain.length >= 2 && cross(chain.at(-2)!, chain.at(-1)!, point) <= 0) {
        chain.pop();
      }
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return sorted.length < 3 ? sorted : [...half(sorted), ...half([...sorted].reverse())];
};

/**
 * What a box, given by its eight corners as posed, covers of the cross-section of a passage: the part of it lying
 * between `slab[0]` and `slab[1]` along the `depth` axis, seen along that axis, as a convex polygon in the plane of the
 * other two axes (`across`). A box turned off the axes covers only what it really fills, not the bounds that hold it.
 */
export const coverOf = (
  corners: readonly Readonly<Vec3>[],
  { depth, slab, across }: { depth: number; slab: readonly [number, number]; across: readonly [number, number] },
): Point2[] => {
  const points: Readonly<Vec3>[] = corners.filter((corner) => slab[0] <= corner[depth]! && corner[depth]! <= slab[1]);
  for (const [i, j] of BOX_EDGES) {
    const [a, b] = [corners[i]!, corners[j]!];
    for (const plane of slab) {
      if ((a[depth]! - plane) * (b[depth]! - plane) < 0) {
        const at = (plane - a[depth]!) / (b[depth]! - a[depth]!);
        points.push(a.map((value, axis) => value + at * (b[axis]! - value)) as unknown as Vec3);
      }
    }
  }
  const hull = hullOf(points.map((point): Point2 => [point[across[0]]!, point[across[1]]!]));
  return hull.length < 3 ? [] : hull;
};

/** The range of `polygon`'s second coordinate where its first lies in `[from, to]`, or undefined where it does not. */
const rangeWithin = (polygon: readonly Point2[], from: number, to: number): readonly [number, number] | undefined => {
  const inside: number[] = [];
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    for (const edge of [from, to]) {
      if ((a[0] - edge) * (b[0] - edge) < 0) {
        inside.push(a[1] + ((edge - a[0]) / (b[0] - a[0])) * (b[1] - a[1]));
      }
    }
    if (from <= a[0] && a[0] <= to) {
      inside.push(a[1]);
    }
  });
  return inside.length === 0 ? undefined : [Math.min(...inside), Math.max(...inside)];
};

/** Whether `[low, high]` holds a stretch `length` long that none of `spans` covers. */
const hasFreeStretch = (
  [low, high]: readonly [number, number],
  length: number,
  spans: readonly (readonly [number, number])[],
): boolean => {
  let free = low;
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (start - free >= length - TOUCH_METRES) {
      return true;
    }
    free = Math.max(free, end);
  }
  return high - free >= length - TOUCH_METRES;
};

/**
 * Whether a rectangle `size` wide and tall fits in `aperture` clear of every polygon of `covers`: the room a body has
 * to pass. It is looked for where a polygon's far edges, or the aperture's, would rest it, and in small steps between,
 * so a slanted edge is not mistaken for a wall.
 */
export const hasRoomFor = (
  aperture: { readonly min: Point2; readonly max: Point2 },
  size: Point2,
  covers: readonly (readonly Point2[])[],
): boolean => {
  const last = aperture.max[0] - size[0];
  const rests = covers.flatMap((polygon) => polygon.flatMap(([u]) => [u, u - size[0]]));
  const steps = Array.from(
    { length: Math.floor((last - aperture.min[0]) / SEARCH_STEP_METRES) + 1 },
    (_, i) => aperture.min[0] + i * SEARCH_STEP_METRES,
  );
  return [aperture.min[0], last, ...rests, ...steps]
    .filter((from) => aperture.min[0] - TOUCH_METRES <= from && from <= last + TOUCH_METRES)
    .some((from) => {
      const spans = covers.flatMap((polygon) => {
        const range = rangeWithin(polygon, from + TOUCH_METRES, from + size[0] - TOUCH_METRES);
        return range ? [range] : [];
      });
      return hasFreeStretch([aperture.min[1], aperture.max[1]], size[1], spans);
    });
};
