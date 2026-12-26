import type { Vec3 } from './coords.ts';
import type { WorldBox } from './powerInstruments.ts';

export interface RayHit {
  block: Vec3;
  /** Face that was hit, pointing out of the block. Zero if the ray starts inside it. */
  normal: Vec3;
  distance: number;
  /** The cell the hit shape fills, where that is not `block`: the open cell a slope fills above its ground block. */
  shapeCell?: Vec3;
}

/** The axis whose next grid boundary is closest along the ray. */
const nearestAxis = (tMax: Vec3): 0 | 1 | 2 => {
  if (tMax[0] < tMax[1]) {
    return tMax[0] < tMax[2] ? 0 : 2;
  }
  return tMax[1] < tMax[2] ? 1 : 2;
};

export type SolidAt = (x: number, y: number, z: number) => boolean;

/** Convex solids as an axis-aligned box meets them, the box between two corners in blocks. */
export interface BoxSolids {
  /** The earliest contact of the box moving by `displacement`, as a share of it; none for a box that starts inside. */
  readonly sweep: (
    min: Readonly<Vec3>,
    max: Readonly<Vec3>,
    displacement: Readonly<Vec3>,
  ) => { readonly fraction: number } | undefined;
  /** Whether the box strictly overlaps one, but for the build `except` names. */
  readonly overlaps: (min: Readonly<Vec3>, max: Readonly<Vec3>, except?: number) => boolean;
}

/** What stops a cube: solid whole cells, the boxes that fill only part of a cell, and convex solids. */
export interface Obstacles {
  readonly isSolid: SolidAt;
  readonly partial?: BoxesIn | undefined;
  readonly vehicles?: BoxSolids | undefined;
}

/** The boxes, in blocks, that fill only part of a cell and touch the box between two corners. */
export type BoxesIn = (low: Readonly<Vec3>, high: Readonly<Vec3>) => readonly WorldBox[];

/**
 * Intersects a bounded cell-local shape; distances remain parameters of the original ray. A hit names its `owner`, the
 * offset from the shape's cell to the block it belongs to, when that is another block: a slope fills the open cell
 * above its ground.
 */
export type RayShape = (
  origin: Vec3,
  direction: Vec3,
  maximum: number,
) => (Pick<RayHit, 'distance' | 'normal'> & { readonly owner?: Readonly<Vec3> }) | undefined;
export type RayAt = (x: number, y: number, z: number) => boolean | RayShape;

/**
 * What a cell holds when two things fill it: a whole cell stops a ray on entry, and two shapes stop it where the
 * nearer one does, with that hit's own owner, so neither hides the other.
 */
export const nearerOf = (first: boolean | RayShape, second: boolean | RayShape): boolean | RayShape => {
  if (first === true || second === true) {
    return true;
  }
  if (!(first && second)) {
    return first || second;
  }
  return (origin, direction, maximum) => {
    const a = first(origin, direction, maximum);
    const b = second(origin, direction, maximum);
    return a && b && b.distance < a.distance ? b : (a ?? b);
  };
};

/** Two ways a cell stops a ray, as `nearerOf` reads them cell by cell. */
export const nearerRays =
  (first: RayAt, second: RayAt): RayAt =>
  (x, y, z) =>
    nearerOf(first(x, y, z), second(x, y, z));

const hitCell = (
  query: boolean | RayShape,
  cell: Vec3,
  ray: { origin: Vec3; dir: Vec3; enter: number; exit: number; normal: Vec3 },
): RayHit | undefined => {
  const candidate = query;
  if (!candidate) {
    return undefined;
  }
  if (candidate === true) {
    return { block: [...cell], normal: ray.normal, distance: ray.enter };
  }
  const local = ray.origin.map((v, axis) => v - cell[axis]!) as Vec3;
  const hit = candidate(local, ray.dir, ray.exit);
  if (!(hit && hit.distance <= ray.exit)) {
    return undefined;
  }
  const { owner, normal, distance } = hit;
  // A shape bounded by its cell cannot be entered before the cell.
  const reached = { normal, distance: Math.max(distance, ray.enter) };
  return owner
    ? { ...reached, block: cell.map((value, axis) => value + owner[axis]!) as Vec3, shapeCell: [...cell] }
    : { ...reached, block: [...cell] };
};

/**
 * The open cell across the face a hit met, where a block placed against it goes: one step along each axis the face
 * points along, so a slanted strut face places as an axis face does. A shape filling a cell other than its block's, a
 * slope, counts as the face its normal leans toward most: its top places in the cell the slope fills, and its side
 * beside that cell rather than beside the ground block under it.
 */
export const faceCell = ({ block, normal, shapeCell }: RayHit): Vec3 => {
  if (!shapeCell) {
    return block.map((value, axis) => value + Math.sign(normal[axis]!)) as Vec3;
  }
  const leaning = [1, 0, 2].reduce((best, axis) => (Math.abs(normal[axis]!) > Math.abs(normal[best]!) ? axis : best));
  const from = leaning === 1 ? block : shapeCell;
  return from.map((value, axis) => value + (axis === leaning ? Math.sign(normal[axis]!) : 0)) as Vec3;
};

/** Walks the voxel grid along a ray (Amanatides & Woo) and returns the first solid block. */
export const raycast = (origin: Vec3, dir: Vec3, maxDistance: number, isSolid: RayAt): RayHit | undefined => {
  const pos: Vec3 = [Math.floor(origin[0]), Math.floor(origin[1]), Math.floor(origin[2])];
  const step: Vec3 = [0, 0, 0];
  const tMax: Vec3 = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const tDelta: Vec3 = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  for (let a = 0; a < 3; a++) {
    const d = dir[a]!;
    if (d > 0) {
      step[a] = 1;
      tDelta[a] = 1 / d;
      tMax[a] = (pos[a]! + 1 - origin[a]!) / d;
    } else if (d < 0) {
      step[a] = -1;
      tDelta[a] = -1 / d;
      tMax[a] = (origin[a]! - pos[a]!) / -d;
    }
  }

  const initial = hitCell(isSolid(...pos), pos, {
    origin,
    dir,
    enter: 0,
    exit: Math.min(maxDistance, ...tMax),
    normal: [0, 0, 0],
  });
  if (initial) {
    return initial;
  }

  for (;;) {
    const a = nearestAxis(tMax);
    const t = tMax[a];
    if (t > maxDistance) {
      return undefined;
    }
    pos[a] += step[a];
    tMax[a] += tDelta[a];
    const candidate = isSolid(...pos);
    if (!candidate) {
      continue;
    }
    const normal: Vec3 = [0, 0, 0];
    normal[a] = -step[a];
    const hit = hitCell(candidate, pos, { origin, dir, enter: t, exit: Math.min(maxDistance, ...tMax), normal });
    if (hit) {
      return hit;
    }
  }
};

/** Every cell whose open interior the box between two corners reaches. */
function* cellsReached(low: Readonly<Vec3>, high: Readonly<Vec3>): Generator<Vec3> {
  const [x0, y0, z0] = low.map(Math.floor);
  const [x1, y1, z1] = high.map((value) => Math.ceil(value) - 1);
  for (let x = x0!; x <= x1!; x++) {
    for (let y = y0!; y <= y1!; y++) {
      for (let z = z0!; z <= z1!; z++) {
        yield [x, y, z];
      }
    }
  }
}

/** The fractions of a move along one axis during which a cube's open span overlaps a cell's. */
const axisOverlap = (
  start: number,
  delta: number,
  [near, far]: readonly [number, number],
  halfExtent: number,
): readonly [number, number] | undefined => {
  const low = near - halfExtent - start;
  const high = far + halfExtent - start;
  if (delta === 0) {
    return low < 0 && high > 0 ? [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY] : undefined;
  }
  const a = low / delta;
  const b = high / delta;
  return a < b ? [a, b] : [b, a];
};

/** Where a ray first enters a box, with the face's outward normal; undefined when it misses within `maximum`. */
export const rayBox = (
  { min, max }: WorldBox,
  origin: Readonly<Vec3>,
  direction: Readonly<Vec3>,
  maximum: number,
): Pick<RayHit, 'distance' | 'normal'> | undefined => {
  let enter = 0;
  let exit = maximum;
  let normal: Vec3 = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    const overlap = axisOverlap(origin[axis]!, direction[axis]!, [min[axis]!, max[axis]!], 0);
    if (!overlap) {
      return undefined;
    }
    const [entry, leave] = overlap;
    if (entry > enter) {
      enter = entry;
      normal = [0, 0, 0];
      normal[axis] = direction[axis]! > 0 ? -1 : 1;
    }
    exit = Math.min(exit, leave);
  }
  return enter <= exit ? { distance: enter, normal } : undefined;
};

/**
 * The fraction of a move at which a cube first touches a box: negative when it overlaps the box from the start,
 * undefined when it does not reach the box within the move.
 */
const boxContact = (
  from: Readonly<Vec3>,
  delta: Readonly<Vec3>,
  { min, max }: WorldBox,
  halfExtent: number,
): number | undefined => {
  let enter = Number.NEGATIVE_INFINITY;
  let exit = Number.POSITIVE_INFINITY;
  for (let axis = 0; axis < 3; axis++) {
    const overlap = axisOverlap(from[axis]!, delta[axis]!, [min[axis]!, max[axis]!], halfExtent);
    if (!overlap) {
      return undefined;
    }
    enter = Math.max(enter, overlap[0]);
    exit = Math.min(exit, overlap[1]);
  }
  return enter < exit && exit > 0 && enter < 1 ? enter : undefined;
};

/** How far inside a cell a line must pass for that cell alone to answer for it. */
const CELL_INSIDE = 1e-6;

/** Whether a ray runs through the inside of a cell within `length`. It makes no garbage: every look asks it. */
const crossesInside = (cell: Readonly<Vec3>, from: Vec3, direction: Vec3, length: number): boolean => {
  let enter = 0;
  let exit = length;
  for (let axis = 0; axis < 3; axis++) {
    const low = cell[axis]! + CELL_INSIDE - from[axis]!;
    const high = cell[axis]! + 1 - CELL_INSIDE - from[axis]!;
    const step = direction[axis]!;
    if (step !== 0) {
      enter = Math.max(enter, Math.min(low / step, high / step));
      exit = Math.min(exit, Math.max(low / step, high / step));
    } else if (!(low < 0 && high > 0)) {
      return false;
    }
  }
  return enter <= exit;
};

/** A whole cell near the depth of `last` that the line runs through, so that walking the line must meet it. */
const stopNear = (
  last: Vec3,
  { from, direction, length }: { from: Vec3; direction: Vec3; length: number },
  blocks: RayAt,
): Vec3 | undefined => {
  if (crossesInside(last, from, direction, length) && blocks(...last) === true) {
    return last;
  }
  // A line that has swung past the cell most often meets the same wall beside it: ask where it crosses the planes
  // through that cell and its neighbours along the line's main axis.
  let main = 0;
  for (let axis = 1; axis < 3; axis++) {
    if (Math.abs(direction[axis]!) > Math.abs(direction[main]!)) {
      main = axis;
    }
  }
  for (const offset of [0, -1, 1]) {
    const reach = (last[main]! + offset + 0.5 - from[main]!) / direction[main]!;
    const cell: Vec3 = [
      Math.floor(from[0] + direction[0] * reach),
      Math.floor(from[1] + direction[1] * reach),
      Math.floor(from[2] + direction[2] * reach),
    ];
    // `last` has had its answer above.
    const asked = cell[0] === last[0] && cell[1] === last[1] && cell[2] === last[2];
    if (!asked && crossesInside(cell, from, direction, length) && blocks(...cell) === true) {
      return cell;
    }
  }
  return undefined;
};

/**
 * A cell that stops the straight line between two points, or none while the line is clear. `last` is a cell that
 * stopped an earlier, similar line: it, or another whole cell beside it, answers alone where this line passes through
 * its inside. Every other line is walked from its start, so the memory never changes whether a line is clear.
 */
export const lineStop = (from: Vec3, to: Vec3, blocks: RayAt, last?: Vec3): Vec3 | undefined => {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const length = Math.hypot(dx, dy, dz);
  const scale = length || 1;
  const direction: Vec3 = [dx / scale, dy / scale, dz / scale];
  const near = last && stopNear(last, { from, direction, length }, blocks);
  if (near) {
    return near;
  }
  const hit = raycast(from, direction, length, blocks);
  return hit && (hit.shapeCell ?? hit.block);
};

/**
 * How far, as a fraction of the way from `from` to `to`, an axis-aligned cube travels before it first touches a solid
 * cell; undefined when it already overlaps one at `from`. A cube meets axis-aligned cells exactly, so the clearance
 * it keeps does not shrink with the angle of approach the way a margin taken back along a ray does.
 */
export const sweepCube = (
  from: Readonly<Vec3>,
  to: Readonly<Vec3>,
  halfExtent: number,
  { isSolid, partial, vehicles }: Obstacles,
): number | undefined => {
  const delta: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const low = from.map((value, axis) => Math.min(value, to[axis]!) - halfExtent) as Vec3;
  const high = from.map((value, axis) => Math.max(value, to[axis]!) + halfExtent) as Vec3;
  const cube = [from.map((value) => value - halfExtent), from.map((value) => value + halfExtent)] as [Vec3, Vec3];
  if (vehicles?.overlaps(...cube)) {
    return undefined;
  }
  let travelled = Math.min(1, vehicles?.sweep(...cube, delta)?.fraction ?? 1);
  const touch = (box: WorldBox): boolean => {
    const contact = boxContact(from, delta, box, halfExtent);
    travelled = Math.min(travelled, contact ?? 1);
    return contact !== undefined && contact < 0;
  };
  for (const cell of cellsReached(low, high)) {
    if (isSolid(...cell) && touch({ min: cell, max: [cell[0] + 1, cell[1] + 1, cell[2] + 1] })) {
      return undefined;
    }
  }
  for (const box of partial?.(low, high) ?? []) {
    if (touch(box)) {
      return undefined;
    }
  }
  return travelled;
};
