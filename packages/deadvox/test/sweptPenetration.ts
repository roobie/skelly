/**
 * The swept check of the no-crossing envelope: whether two bodies, each moving over a step, ever penetrate beyond the
 * solver's allowance at any instant of it, not only at the end poses. It is a test probe independent of the solver's CCD,
 * so it costs nothing in play. It follows each body's motion over the step, the build by its linear and angular motion
 * and the participant along its accepted path, and works by conservative interval subdivision on the pair's signed
 * separation: over an interval the separation changes no faster than the pair's relative speed bound, and an interval is
 * cleared when that bound certifies it at or above minus the allowance throughout.
 */

type Vec3 = readonly [number, number, number];
type Quat = readonly [number, number, number, number];

/** A box in a body's frame. */
export interface LocalBox {
  readonly centre: Vec3;
  readonly half: Vec3;
}

export interface Pose {
  readonly position: Vec3;
  readonly rotation: Quat;
}

/** A body over one step: its boxes in its own frame, and where it was and where it ended. */
export interface Mover {
  readonly boxes: readonly LocalBox[];
  readonly from: Pose;
  readonly to: Pose;
}

/** What the check found: whether the pair stayed within the allowance, and the instant and depth it first did not. */
export interface SweptResult {
  readonly ok: boolean;
  /** The step fraction of the first sample below the allowance, or of the interval left unresolved. */
  readonly at?: number;
  readonly depth?: number;
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lengthOf = (a: Vec3): number => Math.sqrt(dot(a, a));
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const turn = ([qx, qy, qz, qw]: Quat, [x, y, z]: Vec3): Vec3 => {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
};

/** The angle between two rotations, in radians. */
const angleBetween = (a: Quat, b: Quat): number =>
  2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));

const slerp = (a: Quat, b: Quat, t: number): Quat => {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const sign = d < 0 ? -1 : 1;
  d *= sign;
  const angle = Math.acos(Math.min(1, d));
  const s = Math.sin(angle);
  const [wa, wb] = s < 1e-9 ? [1 - t, t] : [Math.sin((1 - t) * angle) / s, Math.sin(t * angle) / s];
  return [0, 1, 2, 3].map((index) => wa * a[index]! + sign * wb * b[index]!) as unknown as Quat;
};

/** A box of a body in the world at step fraction `t`. */
interface WorldBox {
  readonly centre: Vec3;
  readonly half: Vec3;
  readonly axes: readonly [Vec3, Vec3, Vec3];
}

const poseAt = ({ from, to }: Mover, t: number): Pose => ({
  position: [0, 1, 2].map(
    (axis) => from.position[axis]! + (to.position[axis]! - from.position[axis]!) * t,
  ) as unknown as Vec3,
  rotation: slerp(from.rotation, to.rotation, t),
});

const worldBox = ({ position, rotation }: Pose, { centre, half }: LocalBox): WorldBox => {
  const [cx, cy, cz] = turn(rotation, centre);
  return {
    centre: [position[0] + cx, position[1] + cy, position[2] + cz],
    half,
    axes: [turn(rotation, [1, 0, 0]), turn(rotation, [0, 1, 0]), turn(rotation, [0, 0, 1])],
  };
};

const radiusAlong = (box: WorldBox, axis: Vec3): number =>
  Math.abs(dot(axis, box.axes[0])) * box.half[0] +
  Math.abs(dot(axis, box.axes[1])) * box.half[1] +
  Math.abs(dot(axis, box.axes[2])) * box.half[2];

/**
 * The signed separation of two boxes by the separating-axis test over all fifteen axes: the largest gap along any, which
 * is a lower bound on the distance when they are apart and minus the penetration depth when they overlap.
 */
export const separation = (a: WorldBox, b: WorldBox): number => {
  const between = sub(b.centre, a.centre);
  const axes: Vec3[] = [...a.axes, ...b.axes];
  for (const first of a.axes) {
    for (const second of b.axes) {
      const normal = cross(first, second);
      const size = lengthOf(normal);
      if (size > 1e-9) {
        axes.push([normal[0] / size, normal[1] / size, normal[2] / size]);
      }
    }
  }
  return Math.max(...axes.map((axis) => Math.abs(dot(between, axis)) - radiusAlong(a, axis) - radiusAlong(b, axis)));
};

/** The farthest a point of the mover's boxes is from its origin, which turns rotation into speed. */
const reachOf = ({ boxes }: Mover): number =>
  Math.max(0, ...boxes.map(({ centre, half }) => lengthOf(centre) + lengthOf(half)));

/** The smallest an interval of the step is split to, as a fraction of it. */
const SMALLEST_SPLIT = 2 ** -12;

/** The most any pair's separation changes over the whole step: how far they move relative to each other. */
const speedBound = (a: Mover, b: Mover): number =>
  lengthOf(sub(sub(a.to.position, a.from.position), sub(b.to.position, b.from.position))) +
  angleBetween(a.from.rotation, a.to.rotation) * reachOf(a) +
  angleBetween(b.from.rotation, b.to.rotation) * reachOf(b);

const separationAt = (a: Mover, b: Mover, t: number): number => {
  const [pa, pb] = [poseAt(a, t), poseAt(b, t)];
  return Math.max(
    ...a.boxes.flatMap((boxA) => b.boxes.map((boxB) => separation(worldBox(pa, boxA), worldBox(pb, boxB)))),
  );
};

/**
 * Whether two movers stay within `allowance` of penetration at every instant of the step. The separation of two bodies is
 * the largest over their boxes' pairs only when the bodies have one box each; a body of several boxes is checked pair by
 * pair so the bound is each pair's own.
 */
export const sweptPenetration = (a: Mover, b: Mover, allowance: number): SweptResult => {
  for (const boxA of a.boxes) {
    for (const boxB of b.boxes) {
      const result = sweptBoxes({ ...a, boxes: [boxA] }, { ...b, boxes: [boxB] }, allowance);
      if (!result.ok) {
        return result;
      }
    }
  }
  return { ok: true };
};

/** Rounding of the separation's arithmetic, so a contact resting exactly at the allowance is not judged by its last bit. */
const ROUNDING = 1e-9;

const sweptBoxes = (a: Mover, b: Mover, allowance: number): SweptResult => {
  const bound = speedBound(a, b);
  const limit = allowance + ROUNDING;
  const pending: [number, number][] = [[0, 1]];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [from, to] = next;
    const middle = (from + to) / 2;
    const value = separationAt(a, b, middle);
    if (value < -limit) {
      return { ok: false, at: middle, depth: -value };
    }
    if (value - (bound * (to - from)) / 2 >= -limit) {
      continue;
    }
    if (to - from <= SMALLEST_SPLIT) {
      return { ok: false, at: middle, depth: -value };
    }
    pending.push([middle, to], [from, middle]);
  }
  return { ok: true };
};

/** The end-pose probe: how deep the pair overlaps where the step leaves it, which a body carried wholly through passes. */
export const endPoseDepth = (a: Mover, b: Mover): number => Math.max(0, -separationAt(a, b, 1));
