import type { Vec3 } from './coords.ts';

/** A point in the plane a body crosses an opening in. */
export type Point2 = readonly [number, number];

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
export const hullOf = (points: readonly Point2[]): Point2[] => {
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

/** A convex shape's edges from its faces, as pairs of vertex indices; an edge shared by two faces appears twice. */
export const edgesOfFaces = (faces: readonly (readonly number[])[]): (readonly [number, number])[] =>
  faces.flatMap((face) => face.map((from, at) => [from, face[(at + 1) % face.length]!] as const));

/**
 * What a convex shape covers of the cross-section of a passage: the part of it lying between `slab[0]` and `slab[1]`
 * along the `depth` axis, seen along that axis, as a convex polygon in the plane of the other two axes (`across`). A
 * shape turned off the axes covers only what it really fills, not the bounds that hold it. The shape is its vertices as
 * posed and its `edges`; without them it is a box given by its eight corners.
 */
export const coverOf = (
  corners: readonly Readonly<Vec3>[],
  {
    depth,
    slab,
    across,
    edges = BOX_EDGES,
  }: {
    depth: number;
    slab: readonly [number, number];
    across: readonly [number, number];
    edges?: readonly (readonly [number, number])[];
  },
): Point2[] => {
  const points: Readonly<Vec3>[] = corners.filter((corner) => slab[0] <= corner[depth]! && corner[depth]! <= slab[1]);
  for (const [i, j] of edges) {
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

/**
 * Whether the convex counter-clockwise `polygon` overlaps the rectangle: two convex shapes are apart exactly where one
 * of their edges' directions separates them.
 */
export const reachesInto = (
  polygon: readonly Point2[],
  { min, max }: { readonly min: Point2; readonly max: Point2 },
): boolean => {
  const corners: Point2[] = [min, [max[0], min[1]], max, [min[0], max[1]]];
  const separates = (from: Point2, to: Point2, others: readonly Point2[]): boolean =>
    others.every((point) => cross(from, to, point) <= 0);
  const edgeSeparates = (shape: readonly Point2[], others: readonly Point2[]): boolean =>
    shape.some((from, i) => separates(from, shape[(i + 1) % shape.length]!, others));
  return polygon.length >= 3 && !edgeSeparates(polygon, corners) && !edgeSeparates(corners, polygon);
};
