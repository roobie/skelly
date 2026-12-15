import type { Vec3 } from './coords.ts';

/** A point in the plane a body crosses an aperture in. */
export type Point2 = readonly [number, number];

/** Slack that keeps shapes touching along an edge from counting as overlapping. */
const TOUCH_METRES = 1e-3;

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

type Segment = readonly [Point2, Point2];

const edgesOf = (polygon: readonly Point2[]): Segment[] =>
  polygon.map((from, i): Segment => [from, polygon[(i + 1) % polygon.length]!]);

/** Where two segments cross, if they do. */
const crossing = ([a, b]: Segment, [c, d]: Segment): Point2 | undefined => {
  const [r, s] = [
    [b[0] - a[0], b[1] - a[1]],
    [d[0] - c[0], d[1] - c[1]],
  ] as const;
  const denominator = r[0] * s[1] - r[1] * s[0];
  if (denominator === 0) {
    return undefined;
  }
  const [dx, dy] = [c[0] - a[0], c[1] - a[1]];
  const along = (dx * s[1] - dy * s[0]) / denominator;
  const other = (dx * r[1] - dy * r[0]) / denominator;
  return along >= 0 && along <= 1 && other >= 0 && other <= 1 ? [a[0] + along * r[0], a[1] + along * r[1]] : undefined;
};

/** Whether `point` lies deeper than `slack` inside the counter-clockwise convex `polygon`. */
const isDeepIn = (point: Point2, polygon: readonly Point2[], slack: number): boolean =>
  polygon.length >= 3 &&
  edgesOf(polygon).every(([from, to]) => cross(from, to, point) / Math.hypot(to[0] - from[0], to[1] - from[1]) > slack);

/**
 * Whether a rectangle `size` wide and tall fits in `aperture` clear of every polygon of `covers`: the room a body has
 * to pass. A rectangle placed by its lower corner meets a polygon exactly where that corner lies in the polygon grown
 * by the rectangle, so the places that are free are what the grown polygons and the aperture's own limits leave. If any
 * place is free, the free region has a corner where two of those boundaries meet, so only those meetings are tried.
 */
export const hasRoomFor = (
  aperture: { readonly min: Point2; readonly max: Point2 },
  [width, height]: Point2,
  covers: readonly (readonly Point2[])[],
): boolean => {
  const [low, high] = [aperture.min, [aperture.max[0] - width, aperture.max[1] - height] as const];
  const grown = covers.map((polygon) =>
    hullOf(
      polygon.flatMap(([u, v]): Point2[] => [
        [u, v],
        [u - width, v],
        [u, v - height],
        [u - width, v - height],
      ]),
    ),
  );
  const limits: Point2[] = [low, [high[0], low[1]], high, [low[0], high[1]]];
  const edges = [...grown.flatMap(edgesOf), ...edgesOf(limits)];
  const candidates = [
    ...limits,
    ...grown.flat(),
    ...edges
      .flatMap((edge, i) => edges.slice(i + 1).map((other) => crossing(edge, other)))
      .filter((point): point is Point2 => point !== undefined),
  ];
  return candidates.some(
    ([x, y]) =>
      low[0] - TOUCH_METRES <= x &&
      x <= high[0] + TOUCH_METRES &&
      low[1] - TOUCH_METRES <= y &&
      y <= high[1] + TOUCH_METRES &&
      !grown.some((polygon) => isDeepIn([x, y], polygon, TOUCH_METRES)),
  );
};
