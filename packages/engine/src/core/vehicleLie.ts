/**
 * Where a build stands when its wheels go: on its belly along the ground, and back up on them.
 *
 * Computed, never left to the physics: see `packages/deadvox/docs/vehicles.md`, "A car without wheels".
 */
import type { ModelBox } from '@skelly/thing-core/schema';
import {
  type ConvexPiece,
  type ConvexSource,
  carriedPiece,
  convexPiece,
  piecesOverlap,
  rayConvex,
  transformSource,
} from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import type { SlopeAt } from './rampGround.ts';
import { rampWedges, slopeRiseAt } from './rampSurface.ts';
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
/** How far off a hub its ground is read on each side, in metres. */
const BESIDE_HUB = 1e-6;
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

/** The solids of the ramp over the floor of cell `at`, in world metres. */
export const rampPieces = (
  [cx, cy, cz]: Readonly<Vec3>,
  slope: NonNullable<ReturnType<SlopeAt>>,
  blockSize: number,
): ConvexPiece[] => {
  const [x, floor, z] = [cx * blockSize, cy * blockSize, cz * blockSize];
  return rampWedges(slope, blockSize).map((wedge) =>
    convexPiece(transformSource(wedge, ([a, up, b]) => [x + a, floor + up, z + b])),
  );
};

/** Whether the ramp over the floor of cell `at` stands more than `deeper` metres into `piece`. */
export const rampStandsIn = (
  piece: ConvexPiece,
  at: Readonly<Vec3>,
  slope: NonNullable<ReturnType<SlopeAt>>,
  { blockSize, deeper }: { blockSize: number; deeper: number },
): boolean => rampPieces(at, slope, blockSize).some((ramp) => piecesOverlap(piece, ramp, -deeper));

/** A part's source never changes, so it is proven a piece once and only carried from then on. */
const prepared = new WeakMap<ConvexSource, ConvexPiece>();

/**
 * A part's source where a frame puts it. Its bounds come cheaply and the piece only on asking: of the hundreds of parts
 * of a car, few are ever near anything.
 */
export interface PosedPart {
  readonly bounds: ModelBox;
  readonly piece: () => ConvexPiece;
}

const boundsAt = ({ vertices }: ConvexSource, { rotation: r, translation: t }: RigidPose): ModelBox => {
  let [x0, y0, z0] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  let [x1, y1, z1] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  // Number by number, as `applyPose` rounds them, with no array made for each vertex.
  for (const vertex of vertices) {
    const [vx, vy, vz] = vertex;
    const x = r[0] * vx + r[1] * vy + r[2] * vz + t[0];
    const y = r[3] * vx + r[4] * vy + r[5] * vz + t[1];
    const z = r[6] * vx + r[7] * vy + r[8] * vz + t[2];
    x0 = x < x0 ? x : x0;
    y0 = y < y0 ? y : y0;
    z0 = z < z0 ? z : z0;
    x1 = x > x1 ? x : x1;
    y1 = y > y1 ? y : y1;
    z1 = z > z1 ? z : z1;
  }
  return { min: [x0, y0, z0], max: [x1, y1, z1] };
};

const pieceAt = (source: ConvexSource, frame: RigidPose): ConvexPiece => {
  let piece = prepared.get(source);
  if (!piece) {
    piece = convexPiece(source);
    prepared.set(source, piece);
  }
  return carriedPiece(piece, (vertex) => applyPose(frame, vertex));
};

/** The parts of `sources`, where `frame` puts them. */
export const posedParts = (sources: readonly ConvexSource[], frame: RigidPose): PosedPart[] =>
  sources.map((source) => {
    let piece: ConvexPiece | undefined;
    return {
      bounds: boundsAt(source, frame),
      piece: () => {
        piece ??= pieceAt(source, frame);
        return piece;
      },
    };
  });

/** The points the ground is read at in the cells a part stands over. */
function* samplesUnder({ min, max }: ModelBox, blockSize: number): Generator<Point> {
  for (let cx = Math.floor(min[0] / blockSize); cx < Math.ceil(max[0] / blockSize); cx++) {
    for (let cz = Math.floor(min[2] / blockSize); cz < Math.ceil(max[2] / blockSize); cz++) {
      for (const [u, v] of SAMPLES) {
        yield [(cx + u) * blockSize, (cz + v) * blockSize];
      }
    }
  }
}

/**
 * How far the lowest of `solid`, moved by `frame`, stands above its ground; negative when it is in it. The ground is
 * read at `hubs` too, so a wheel over a hub whose ground is the car's always meets ground.
 */
const lowestGap = (
  solid: readonly ConvexSource[],
  frame: RigidPose,
  {
    plane,
    ground,
    blockSize,
    hubs,
  }: { plane: Plane; ground: GroundAt; blockSize: number; hubs: readonly Readonly<Vec3>[] },
): number => {
  // A wheel's pieces can meet exactly over its hub, and a ray along a face meets neither, so it is read beside the hub.
  const atHubs = hubs.flatMap((hub): Point[] => {
    const [x, , z] = applyPose(frame, hub);
    return [-BESIDE_HUB, BESIDE_HUB].flatMap((dx) => [-BESIDE_HUB, BESIDE_HUB].map((dz): Point => [x + dx, z + dz]));
  });
  const groundUnder = (x: number, z: number) => {
    const height = plane.height(x, z);
    return ground(x, z, height + GROUND_ABOVE_PLANE, height - GROUND_BELOW_PLANE);
  };
  // No ground under a part stands higher than the plane's highest corner over it, so the lowest parts are asked first
  // and the rest only while one of them could still come nearer.
  const nearest = posedParts(solid, frame)
    .map((part) => {
      const { min, max } = part.bounds;
      const highest = Math.max(
        plane.height(min[0], min[2]),
        plane.height(min[0], max[2]),
        plane.height(max[0], min[2]),
        plane.height(max[0], max[2]),
      );
      return { part, least: min[1] - highest - GROUND_ABOVE_PLANE };
    })
    .sort((a, b) => a.least - b.least);
  const read = new Map<string, number | undefined>();
  const sampledUnder = (x: number, z: number) => {
    const key = `${x},${z}`;
    if (!read.has(key)) {
      read.set(key, groundUnder(x, z));
    }
    return read.get(key);
  };
  let gap = Number.POSITIVE_INFINITY;
  for (const { part, least } of nearest) {
    if (least >= gap) {
      break;
    }
    const piece = part.piece();
    for (const [x, y, z] of piece.vertices) {
      gap = Math.min(gap, y - (groundUnder(x, z) ?? Number.NEGATIVE_INFINITY));
    }
    // Ground that stands between a piece's corners, as a crest or a step does under a flat belly.
    for (const [x, z] of samplesUnder(part.bounds, blockSize)) {
      gap = Math.min(gap, gapAt(piece, x, z, sampledUnder(x, z)));
    }
    const { min, max } = part.bounds;
    for (const [x, z] of atHubs) {
      if (x > min[0] && x < max[0] && z > min[2] && z < max[2]) {
        gap = Math.min(gap, gapAt(piece, x, z, sampledUnder(x, z)));
      }
    }
  }
  return gap;
};

/** How far `piece` stands above the ground `under` (`x`, `z`), where that is below it. */
const gapAt = (piece: ConvexPiece, x: number, z: number, under: number | undefined): number => {
  if (under === undefined) {
    return Number.POSITIVE_INFINITY;
  }
  const from = under - GROUND_BELOW_PLANE;
  const hit = rayConvex([x, from, z], [0, 1, 0], piece);
  return hit ? from + hit.distance - under : Number.POSITIVE_INFINITY;
};

/**
 * Why no ground holds the car: `noGround` is a hub over ground that is there to read and has none in its reach, a hole
 * a car on a wheel is held over. Anything else is `noHold`.
 */
export type Unheld = 'noGround' | 'noHold';

interface Grounds {
  readonly ground: GroundAt;
  readonly blockSize: number;
  readonly onlyRaise: boolean;
  /** Whether the ground at (`x`, `z`), in metres, is there to read. */
  readonly loaded: (x: number, z: number) => boolean;
}

/** The ground under each of `points`, or why it can't be said. */
const groundsUnder = (points: readonly Readonly<Vec3>[], { ground, loaded }: Grounds): Vec3[] | Unheld => {
  if (!points.every(([x, , z]) => loaded(x, z))) {
    return 'noHold';
  }
  const under: Vec3[] = [];
  for (const [x, y, z] of points) {
    const height = ground(x, z, y + HUB_REACH_UP, y - HUB_REACH_DOWN);
    if (height === undefined) {
      return 'noGround';
    }
    under.push([x, height, z]);
  }
  return under;
};

/** One pose of `build` on the ground under its hubs as they stand at `frame`; `frame` itself when that is no move. */
const settledOn = ({ solid, hubs }: LieBuild, frame: RigidPose, grounds: Grounds): RigidPose | Unheld => {
  const { ground, blockSize, onlyRaise } = grounds;
  const under = groundsUnder(
    hubs.map((hub) => applyPose(frame, hub)),
    grounds,
  );
  if (typeof under === 'string') {
    return under;
  }
  const plane = planeThrough(under);
  const uneven = under.some(([x, height, z]) => {
    const over = height - plane.height(x, z);
    return over > GROUND_ABOVE_PLANE || over < -GROUND_BELOW_PLANE;
  });
  if (uneven) {
    return 'noHold';
  }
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
  const gap = lowestGap(solid, at(stood[1]), { plane, ground, blockSize, hubs });
  if (!Number.isFinite(gap)) {
    return 'noHold';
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
  {
    ground,
    blockSize,
    onlyRaise = false,
    loaded = () => true,
  }: { ground: GroundAt; blockSize: number; onlyRaise?: boolean; loaded?: Grounds['loaded'] },
): RigidPose | Unheld => {
  if (build.hubs.length === 0 || build.solid.length === 0) {
    return 'noHold';
  }
  const grounds: Grounds = { ground, blockSize, onlyRaise, loaded };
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
