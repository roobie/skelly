import { type ConvexPiece, convexPiece, sweepBox } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import { type Body, type PhysicsParams, stepBody } from './physics.ts';
import type { SolidAt } from './raycast.ts';

/** A box of a moving build in the world, in metres, turned by a unit quaternion. */
export interface OrientedBox {
  readonly centre: Readonly<Vec3>;
  readonly half: Readonly<Vec3>;
  /** The turn as x, y, z, w. */
  readonly rotation: readonly [number, number, number, number];
}

/** Each face's corners, counter-clockwise from outside; a corner's index is its sign bits on x, y and z. */
const CUBE_FACES: readonly (readonly number[])[] = [
  [1, 3, 7, 5],
  [0, 4, 6, 2],
  [2, 6, 7, 3],
  [0, 1, 5, 4],
  [4, 5, 7, 6],
  [0, 2, 3, 1],
];

/** `vector` turned by the unit quaternion, in exactly rounded arithmetic only. */
const turn = ([qx, qy, qz, qw]: OrientedBox['rotation'], [x, y, z]: Readonly<Vec3>): Vec3 => {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
};

/** A build's box as a convex piece in the world, which the engine's exact queries take. */
export const orientedPiece = ({ centre, half, rotation }: OrientedBox): ConvexPiece =>
  convexPiece({
    vertices: Array.from({ length: 8 }, (_, corner): Vec3 => {
      const local: Vec3 = [
        corner & 1 ? half[0] : -half[0],
        corner & 2 ? half[1] : -half[1],
        corner & 4 ? half[2] : -half[2],
      ];
      const [x, y, z] = turn(rotation, local);
      return [centre[0] + x, centre[1] + y, centre[2] + z];
    }),
    faces: CUBE_FACES,
  });

/** What an advance of a participant's body is held to: the terrain and bodies the engine knows, and frozen builds. */
export interface LegalityContext {
  readonly isSolid: SolidAt;
  readonly params: PhysicsParams;
  readonly blockSize: number;
  /** The exact geometry of a build the fallback froze this step, which blocks engine motion like any standing build. */
  readonly frozen: readonly ConvexPiece[];
}

/** Where an advance ended up, and how far short of where it was asked to. */
export interface Advance {
  /** The body's base centre in blocks. */
  readonly place: Vec3;
  /** The largest distance on any axis, in blocks, between the place and the asked-for one. */
  readonly miss: number;
}

const boxOf = (body: Body, blockSize: number) => ({
  centre: [body.pos[0] * blockSize, (body.pos[1] + body.height / 2) * blockSize, body.pos[2] * blockSize] as Vec3,
  half: [
    body.halfWidth * blockSize,
    (body.height / 2) * blockSize,
    (body.halfDepth ?? body.halfWidth) * blockSize,
  ] as Vec3,
  yaw: 0,
});

/** Where a build's body stands, in metres and as a unit quaternion, with a box's centre in the build's frame. */
export interface Placement {
  readonly translation: Readonly<Vec3>;
  readonly rotation: OrientedBox['rotation'];
  readonly centre: Readonly<Vec3>;
}

/** A box of a build over one step: its size, and where it stood, in body pose and place on the body, at each end. */
export interface BoxTravel {
  readonly half: Readonly<Vec3>;
  readonly start: Placement;
  readonly end: Placement;
}

/** The spacing of the samples along a path, as a share of the allowance, for the build's fastest point. */
const SAMPLE_SHARE = 0.1;
/** The most samples a path is given; a path that needs more is not sampled but counted as a sink. */
const MOST_SAMPLES = 1024;

const lerp = (a: Readonly<Vec3>, b: Readonly<Vec3>, share: number): Vec3 => [
  a[0] + (b[0] - a[0]) * share,
  a[1] + (b[1] - a[1]) * share,
  a[2] + (b[2] - a[2]) * share,
];

const distance = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);

const ORIGIN: Readonly<Vec3> = [0, 0, 0];

const quaternionDot = (a: OrientedBox['rotation'], b: OrientedBox['rotation']): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];

/** Below this angle between two turns, in radians, they are taken as one and the blend is linear. */
const NEARLY_ONE_TURN = 1e-6;

/**
 * The turn `share` of the way between two unit quaternions on the shorter arc, at a constant angular rate: the angle
 * from the first is `share` of the whole, so a bound on the whole angle bounds the rate at every instant.
 */
export const slerp = (
  a: OrientedBox['rotation'],
  b: OrientedBox['rotation'],
  share: number,
): OrientedBox['rotation'] => {
  const sign = quaternionDot(a, b) < 0 ? -1 : 1;
  const angle = Math.acos(Math.min(1, Math.abs(quaternionDot(a, b))));
  const [from, to] =
    angle < NEARLY_ONE_TURN ? [1 - share, share] : [Math.sin((1 - share) * angle), Math.sin(share * angle)];
  const scale = angle < NEARLY_ONE_TURN ? 1 : Math.sin(angle);
  return a.map((value, axis) => (from * value + to * sign * b[axis]!) / scale) as unknown as OrientedBox['rotation'];
};

const cross = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const UNITS: readonly Readonly<Vec3>[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/**
 * How deep two boxes overlap, in metres: the least distance either could be moved to part them, which for boxes is the
 * smallest overlap over the face axes of both and the cross products of their edges. Zero when they are apart.
 */
export const overlapDepth = (a: OrientedBox, b: OrientedBox): number => {
  const axesA = UNITS.map((unit) => turn(a.rotation, unit));
  const axesB = UNITS.map((unit) => turn(b.rotation, unit));
  const between: Vec3 = [b.centre[0] - a.centre[0], b.centre[1] - a.centre[1], b.centre[2] - a.centre[2]];
  const reach = (box: OrientedBox, own: readonly Vec3[], axis: Vec3, size: number): number =>
    own.reduce((sum, edge, index) => sum + box.half[index]! * Math.abs(dot(edge, axis)), 0) / size;
  let least = Number.POSITIVE_INFINITY;
  for (const axis of [...axesA, ...axesB, ...axesA.flatMap((one) => axesB.map((other) => cross(one, other)))]) {
    const size = distance(axis, ORIGIN);
    if (size < 1e-9) {
      continue;
    }
    const overlap = reach(a, axesA, axis, size) + reach(b, axesB, axis, size) - Math.abs(dot(between, axis)) / size;
    if (overlap <= 0) {
      return 0;
    }
    least = Math.min(least, overlap);
  }
  return least;
};

const boxAt = ({ half, start, end }: BoxTravel, share: number): OrientedBox => {
  const rotation = slerp(start.rotation, end.rotation, share);
  const translation = lerp(start.translation, end.translation, share);
  const [x, y, z] = turn(rotation, lerp(start.centre, end.centre, share));
  return { centre: [translation[0] + x, translation[1] + y, translation[2] + z], half, rotation };
};

/**
 * Whether a build's box sank into a body by more than `allowanceMetres` at any instant of the step, depth being the
 * least distance that parts them. The box's pose is followed from start to end, turning as well as moving, sampled at
 * spacings of a tenth of the allowance along its fastest point, which the constant rates of the interpolation bound, so a
 * thin or turning box that passes through a body and ends clear of it is caught. A path that would need more samples
 * than the budget is counted as a sink rather than sampled coarsely: it is a build far past what the layer lets a step
 * carry, and a fallback is the safe answer to it.
 */
export const sinksInto = (body: Body, blockSize: number, travel: BoxTravel, allowanceMetres: number): boolean => {
  const whole = boxOf(body, blockSize);
  const subject: OrientedBox = { centre: whole.centre, half: whole.half, rotation: [0, 0, 0, 1] };
  const { start, end, half } = travel;
  const fastest =
    distance(start.translation, end.translation) +
    distance(start.centre, end.centre) +
    2 *
      Math.acos(Math.min(1, Math.abs(quaternionDot(start.rotation, end.rotation)))) *
      (Math.max(distance(start.centre, ORIGIN), distance(end.centre, ORIGIN)) + distance(half, ORIGIN));
  const reach = fastest + distance(half, ORIGIN) + distance(whole.half, ORIGIN) + allowanceMetres;
  if (distance(boxAt(travel, 0).centre, whole.centre) > reach) {
    return false;
  }
  const samples = Math.max(1, Math.ceil(fastest / (allowanceMetres * SAMPLE_SHARE)));
  if (samples > MOST_SAMPLES) {
    return true;
  }
  for (let index = 0; index <= samples; index += 1) {
    if (overlapDepth(boxAt(travel, index / samples), subject) > allowanceMetres) {
      return true;
    }
  }
  return false;
};

/**
 * Walks a copy of `body` through `displacement`, in blocks, under the engine's own sweep: step-ups, slopes and standing
 * builds, and the exact geometry of frozen builds. The body itself is not moved. `miss` is how far the engine held it
 * short of the whole displacement, which is how a solved path is checked: the solver may push a body where the engine
 * will not let it stand.
 */
export const legalAdvance = (
  body: Body,
  displacement: Readonly<Vec3>,
  { isSolid, params, blockSize, frozen }: LegalityContext,
): Advance => {
  let share = 1;
  const box = boxOf(body, blockSize);
  const metres: Vec3 = [displacement[0] * blockSize, displacement[1] * blockSize, displacement[2] * blockSize];
  for (const piece of frozen) {
    const outcome = sweepBox(box, metres, piece);
    if (outcome.kind === 'hit') {
      share = Math.min(share, outcome.fraction);
    } else if (outcome.kind === 'penetrating') {
      share = 0;
    }
  }
  const walker: Body = {
    ...body,
    pos: [...body.pos],
    vel: [displacement[0] * share, displacement[1] * share, displacement[2] * share],
  };
  stepBody(walker, 1, isSolid, { ...params, gravity: 0 });
  const place: Vec3 = [...walker.pos];
  const asked = [body.pos[0] + displacement[0], body.pos[1] + displacement[1], body.pos[2] + displacement[2]];
  const miss = Math.max(...place.map((value, axis) => Math.abs(value - asked[axis]!)));
  return { place, miss };
};
