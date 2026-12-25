/**
 * Where a build stands when its wheels go: on its belly along the ground, and back up on them.
 *
 * Computed, never left to the physics: see `packages/deadvox/docs/vehicles.md`, "A car without wheels".
 */
import { type ConvexPiece, type ConvexSource, carriedPiece, convexPiece, rayConvex } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import type { SlopeAt } from './rampGround.ts';
import { slopeRiseAt } from './rampSurface.ts';
import { cross, lengthOf } from './spatial.ts';
import { applyPose, type RigidPose } from './vehiclePose.ts';

/** The height in metres of the ground under (`x`, `z`) between `low` and `high`, or none. */
export type GroundAt = (x: number, z: number, high: number, low: number) => number | undefined;

const within = (height: number, low: number, high: number): number | undefined =>
  height <= high && height >= low ? height : undefined;

export const groundOf =
  (solid: (x: number, y: number, z: number) => boolean, slopes: SlopeAt, blockSize: number): GroundAt =>
  (x, z, high, low) => {
    const [bx, bz] = [x / blockSize, z / blockSize];
    const [cx, cz] = [Math.floor(bx), Math.floor(bz)];
    let found: number | undefined;
    // A ground block's top, not a wall that rises past `high`.
    const bottom = Math.floor(low / blockSize) - 1;
    for (let y = Math.floor(high / blockSize); found === undefined && y >= bottom; y--) {
      if (solid(cx, y, cz) && !solid(cx, y + 1, cz)) {
        const slope = slopes(cx, y + 1, cz);
        const surface = (y + 1 + (slope ? slopeRiseAt(slope, bx, bz) : 0)) * blockSize;
        found = within(surface, low, high);
      }
    }
    return found;
  };

export interface LieBuild {
  /** What must not be in the ground, in the vehicle frame: every solid part to lie, the tyres to stand. */
  readonly solid: readonly ConvexSource[];
  /** Where the wheels sit or sat, in the vehicle frame. The plane is that of the ground under them. */
  readonly hubs: readonly Readonly<Vec3>[];
}

/** How far below a hub its ground may be: a car on two wheels holds a bare corner well up. */
const HUB_REACH_DOWN = 2.5;
const HUB_REACH_UP = 0.5;
/** How far off the plane a surface is still the car's ground; higher, it is an obstacle, which the job refuses. */
const GROUND_ABOVE_PLANE = 0.3;
const GROUND_BELOW_PLANE = 2;
/** The steepest ground that holds a car with no brake on the ground: rise over run. */
const STEEPEST = 0.7;
/** A move smaller than this leaves the car where it is. */
const STILL = 0.005;
/** Ground samples stand this far inside their cell, so each reads that cell's surface. */
const INSET = 1e-4;

interface Plane {
  readonly height: (x: number, z: number) => number;
  readonly gradient: readonly [number, number];
}

/** The least-squares plane through `points`; a ridge keeps hubs in one line, as a two-wheeler's, solvable. */
const planeThrough = (points: readonly Readonly<Vec3>[]): Plane => {
  const mean = [0, 1, 2].map((axis) => points.reduce((sum, p) => sum + p[axis]!, 0) / points.length) as Vec3;
  let [xx, xz, zz, xy, zy] = [0, 0, 0, 0, 0];
  for (const [x, y, z] of points) {
    const [dx, dy, dz] = [x - mean[0], y - mean[1], z - mean[2]];
    xx += dx * dx;
    xz += dx * dz;
    zz += dz * dz;
    xy += dx * dy;
    zy += dz * dy;
  }
  const ridge = (xx + zz) * 1e-9 + 1e-12;
  const [a, b] = [xx + ridge, zz + ridge];
  const determinant = a * b - xz * xz;
  const gradient = [(xy * b - zy * xz) / determinant, (zy * a - xy * xz) / determinant] as const;
  return {
    gradient,
    height: (x, z) => mean[1] + gradient[0] * (x - mean[0]) + gradient[1] * (z - mean[2]),
  };
};

const unit = ([x, y, z]: Readonly<Vec3>): Vec3 => {
  const length = lengthOf(x, lengthOf(y, z));
  return [x / length, y / length, z / length];
};

/** Where the ground is read under a cell, as shares of it. */
const SAMPLES = [
  [INSET, INSET],
  [INSET, 1 - INSET],
  [1 - INSET, INSET],
  [1 - INSET, 1 - INSET],
  [0.5, 0.5],
] as const;

type Point = readonly [number, number];

/** The points the ground is read at in every cell the pieces stand over. */
const samplesUnder = (pieces: readonly ConvexPiece[], blockSize: number): Iterable<Point> => {
  const samples = new Map<string, Point>();
  const cells = ([low, high]: Point): number[] =>
    Array.from(
      { length: Math.ceil(high / blockSize) - Math.floor(low / blockSize) },
      (_, at) => Math.floor(low / blockSize) + at,
    );
  for (const { bounds } of pieces) {
    for (const cx of cells([bounds.min[0], bounds.max[0]])) {
      for (const cz of cells([bounds.min[2], bounds.max[2]])) {
        for (const [u, v] of SAMPLES) {
          const [x, z] = [(cx + u) * blockSize, (cz + v) * blockSize];
          samples.set(`${x},${z}`, [x, z]);
        }
      }
    }
  }
  return samples.values();
};

/** Whether the ramp over the floor of cell `at` stands more than `deeper` metres into `piece`. */
export const rampStandsIn = (
  piece: ConvexPiece,
  [cx, cy, cz]: Readonly<Vec3>,
  slope: NonNullable<ReturnType<SlopeAt>>,
  { blockSize, deeper }: { blockSize: number; deeper: number },
): boolean => {
  const floor = cy * blockSize;
  const from = piece.bounds.min[1] - blockSize;
  const corners = piece.vertices
    .filter(([x, , z]) => Math.floor(x / blockSize) === cx && Math.floor(z / blockSize) === cz)
    .map(([x, , z]): Point => [x, z]);
  const samples = SAMPLES.map(([u, v]): Point => [(cx + u) * blockSize, (cz + v) * blockSize]);
  return [...samples, ...corners].some(([x, z]) => {
    const hit = rayConvex([x, from, z], [0, 1, 0], piece);
    if (!hit) {
      return false;
    }
    const surface = floor + slopeRiseAt(slope, x / blockSize, z / blockSize) * blockSize;
    return Math.min(from + hit.exit, surface) - Math.max(from + hit.distance, floor) > deeper;
  });
};

/** A part's source never changes, so it is proven a piece once and only carried from then on. */
const prepared = new WeakMap<ConvexSource, ConvexPiece>();

/** The pieces of `sources`, where `frame` puts them. */
export const posedPieces = (sources: readonly ConvexSource[], frame: RigidPose): ConvexPiece[] =>
  sources.map((source) => {
    let piece = prepared.get(source);
    if (!piece) {
      piece = convexPiece(source);
      prepared.set(source, piece);
    }
    return carriedPiece(piece, (vertex) => applyPose(frame, vertex));
  });

/** How far the lowest of `solid`, moved by `frame`, stands above its ground; negative when it is in it. */
const lowestGap = (
  solid: readonly ConvexSource[],
  frame: RigidPose,
  { plane, ground, blockSize }: { plane: Plane; ground: GroundAt; blockSize: number },
): number => {
  let gap = Number.POSITIVE_INFINITY;
  const groundUnder = (x: number, z: number) => {
    const height = plane.height(x, z);
    return ground(x, z, height + GROUND_ABOVE_PLANE, height - GROUND_BELOW_PLANE);
  };
  const pieces = posedPieces(solid, frame);
  for (const [x, y, z] of pieces.flatMap(({ vertices }) => vertices)) {
    gap = Math.min(gap, y - (groundUnder(x, z) ?? Number.NEGATIVE_INFINITY));
  }
  // Ground that stands between a piece's corners, as a crest or a step does under a flat belly.
  for (const [x, z] of samplesUnder(pieces, blockSize)) {
    const under = groundUnder(x, z);
    if (under === undefined) {
      continue;
    }
    const from = under - GROUND_BELOW_PLANE;
    for (const piece of pieces) {
      const hit = rayConvex([x, from, z], [0, 1, 0], piece);
      gap = Math.min(gap, hit ? from + hit.distance - under : gap);
    }
  }
  return gap;
};

/** Why no ground holds the car: a hub hangs over none, or what is there is too steep or too uneven. */
export type Unheld = 'noGround' | 'noHold';

interface Grounds {
  readonly ground: GroundAt;
  readonly blockSize: number;
  readonly onlyRaise: boolean;
}

/** One pose of `build` on the ground under its hubs as they stand at `frame`; `frame` itself when that is no move. */
const settledOn = (
  { solid, hubs }: LieBuild,
  frame: RigidPose,
  { ground, blockSize, onlyRaise }: Grounds,
): RigidPose | Unheld => {
  const under: Vec3[] = [];
  for (const hub of hubs) {
    const [x, y, z] = applyPose(frame, hub);
    const height = ground(x, z, y + HUB_REACH_UP, y - HUB_REACH_DOWN);
    if (height === undefined) {
      return 'noGround';
    }
    under.push([x, height, z]);
  }
  const plane = planeThrough(under);
  const [gx, gz] = plane.gradient;
  const [hx, hz] = [frame.rotation[2], frame.rotation[8]];
  if (lengthOf(gx, gz) > STEEPEST || lengthOf(hx, hz) < 0.5) {
    return 'noHold';
  }
  const up = unit([-gx, 1, -gz]);
  const ahead = unit([hx, gx * hx + gz * hz, hz]);
  const left = cross(up, ahead);
  const rotation: RigidPose['rotation'] = [
    left[0],
    up[0],
    ahead[0],
    left[1],
    up[1],
    ahead[1],
    left[2],
    up[2],
    ahead[2],
  ];
  const middle = [0, 1, 2].map((axis) => hubs.reduce((sum, hub) => sum + hub[axis]!, 0) / hubs.length) as Vec3;
  const stood = applyPose(frame, middle);
  const turned = applyPose({ rotation, translation: [0, 0, 0] }, middle);
  const at = (height: number): RigidPose => ({
    rotation,
    translation: [stood[0] - turned[0], height - turned[1], stood[2] - turned[2]],
  });
  const gap = lowestGap(solid, at(stood[1]), { plane, ground, blockSize });
  if (!Number.isFinite(gap)) {
    return 'noGround';
  }
  const next = at(onlyRaise ? stood[1] - Math.min(gap, 0) : stood[1] - gap);
  const moved = hubs.some((hub) => {
    const [a, b] = [applyPose(frame, hub), applyPose(next, hub)];
    return lengthOf(a[0] - b[0], lengthOf(a[1] - b[1], a[2] - b[2])) > STILL;
  });
  return moved ? next : frame;
};

/** How many times a pose is settled again on the ground under its own hubs before the ground is given up on. */
const SETTLES = 2;

/**
 * The vehicle frame, in the world, that `build` takes on the ground under its hubs: turned to their plane with its
 * heading kept, then moved straight up or down until the lowest of `solid` meets the ground. With `onlyRaise` it never
 * goes down, as a car taking a wheel does. `frame` itself when that is no move.
 *
 * Turning carries the hubs a little, so the pose is settled again where they end up: a car is never left where the next
 * job would find a hub over nothing.
 */
export const restingFrame = (
  build: LieBuild,
  frame: RigidPose,
  { ground, blockSize, onlyRaise = false }: { ground: GroundAt; blockSize: number; onlyRaise?: boolean },
): RigidPose | Unheld => {
  if (build.hubs.length === 0 || build.solid.length === 0) {
    return 'noGround';
  }
  const grounds: Grounds = { ground, blockSize, onlyRaise };
  let pose = settledOn(build, frame, grounds);
  for (let again = 0; again < SETTLES && typeof pose !== 'string' && pose !== frame; again++) {
    const next = settledOn(build, pose, grounds);
    if (next === pose || typeof next === 'string') {
      return next;
    }
    pose = next;
  }
  return typeof pose === 'string' || pose === frame ? pose : 'noHold';
};
