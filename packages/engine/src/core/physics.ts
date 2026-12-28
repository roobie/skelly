// Axis-aligned box movement against the voxel grid and other moving bodies. A body may carry an exact
// shape (`BodyShape`), which terrain and other bodies meet instead of its box. Slopes over the ground meet a
// body's box, shaped or not.

import type { ModelBox } from '@skelly/thing-core/schema';
import { boxWithin, type ConvexPiece, type TurnedBox } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import type { SlopeAt } from './rampGround.ts';
import { highestRiseOver } from './rampSurface.ts';
import type { BoxSolids, SolidAt } from './raycast.ts';
import { dot, lengthOf } from './spatial.ts';
import { supports, type VehicleContact, type VehicleSolids } from './vehicleSolids.ts';

export interface Body {
  /** Centre of the box's bottom face. */
  pos: Vec3;
  vel: Vec3;
  halfWidth: number;
  /** Half extent along Z; omitted for square bodies. */
  halfDepth?: number;
  height: number;
  onGround: boolean;
  buried?: Vec3[] | undefined;
}

/** Physical constants in block units (convert from metres with the block size). */
export interface PhysicsParams {
  onGroundEntry?: ((cell: Vec3) => void) | undefined;
  /** Blocks per second squared. */
  gravity: number;
  /** Tallest ledge a grounded body walks up or down without jumping or falling, in blocks. 0 disables. */
  stepHeight: number;
  /** The body stands on a hold that isn't ground, such as a ladder's rungs, so it steps up a ledge as if grounded. */
  braced?: boolean;
  /** Other bodies block horizontal motion only; vertical motion always resolves against terrain. */
  obstacles?: readonly Body[];
  /** The exact shape of a body that has one, for the moving body and its obstacles alike. */
  shapeOf?: ShapeOf | undefined;
  /** Terrain clearance for a box, independent of actor shapes and obstacle tests. */
  terrainShapeOf?: ShapeOf | undefined;
  /**
   * Where a step records the cells it finds clear, for the caller's own box tests until solidity can next
   * change; a fresh one per step, never kept in shared params. Omitted, the step keeps its own.
   */
  clear?: ClearCells | undefined;
  /** The slopes over the ground; omitted, the ground is its blocks alone. */
  slopes?: SlopeAt | undefined;
  /**
   * The parked vehicles' convex pieces, which a body without an exact shape of its own meets by its box. The
   * `isSolid` a step is given is then the terrain alone: vehicles are met here, never as the cells they fill.
   */
  vehicles?: VehicleSolids | undefined;
}

/**
 * A body's exact shape. Terrain and other bodies meet it instead of the body's box; the box still answers
 * whatever only needs the body's size.
 */
export interface BodyShape {
  /** Whether the shape, with its base centre at `pos`, overlaps a solid block. */
  overlapsTerrain: (pos: Vec3) => boolean;
  /** Whether its part lower than `height` above its base, with its base centre at `pos`, overlaps a solid block. */
  overlapsTerrainBelow: (pos: Vec3, height: number) => boolean;
  /** Whether it overlaps the box from `min` to `max`. */
  overlapsBox: (pos: Vec3, min: Vec3, max: Vec3) => boolean;
}

export type ShapeOf = (body: Body) => BodyShape | undefined;

/** Separation from a contacted voxel face, in blocks; not physical travel. */
export const CONTACT_SKIN = 1e-4;
/**
 * How close a shaped body's sideways contact is found, in blocks (1 cm at 0.5 m blocks). A shape has no flat
 * face to snap to, so contact is a search; a shaped body lands to within CONTACT_SKIN, so its ground probe
 * still finds the floor.
 */
const SHAPE_CONTACT_STEP = 0.02;
const MAX_STEP = 0.45; // per-axis move per substep; below 1 so only one new block layer is touched

type Axis = 0 | 1 | 2;

const halfExtent = (body: Body, axis: Axis): number =>
  axis === 2 ? (body.halfDepth ?? body.halfWidth) : body.halfWidth;
const offsets = (body: Body, axis: Axis): [number, number] =>
  axis === 1 ? [0, body.height] : [-halfExtent(body, axis), halfExtent(body, axis)];

const overlapsBlock = (body: Body, block: Vec3): boolean => {
  const [x, y, z] = body.pos;
  const halfX = body.halfWidth;
  const halfZ = body.halfDepth ?? halfX;
  return (
    block[0] + 1 > x - halfX &&
    block[0] < x + halfX &&
    block[1] + 1 > y &&
    block[1] < y + body.height &&
    block[2] + 1 > z - halfZ &&
    block[2] < z + halfZ
  );
};

/** The block cells a box covers: minimum corner inclusive, maximum exclusive, as x, y, z, x, y, z. */
type CellRange = readonly [number, number, number, number, number, number];

/**
 * Cell ranges each body's box was last found clear of solid blocks in, so a box test skips cells already known
 * free. Solidity must not change while one is in use, so each lives only while bodies move and probe: one crowd
 * separation pass, or one actor's step and its probes right after. A crowd's pushes otherwise rescan the same
 * cells for every pair a body is in, and an actor its own box for every move and probe.
 */
export type ClearCells = Map<Body, CellRange>;

const cellRange = (body: Body): CellRange => {
  const [x, y, z] = body.pos;
  const halfX = body.halfWidth;
  const halfZ = body.halfDepth ?? halfX;
  return [
    Math.floor(x - halfX),
    Math.floor(y),
    Math.floor(z - halfZ),
    Math.ceil(x + halfX),
    Math.ceil(y + body.height),
    Math.ceil(z + halfZ),
  ];
};

const overlapsTerrain = (body: Body, isSolid: SolidAt, clear?: ClearCells, known = clear?.get(body)): boolean => {
  const range = cellRange(body);
  const [minX, minY, minZ, maxX, maxY, maxZ] = range;
  for (let by = minY; by < maxY; by++) {
    for (let bz = minZ; bz < maxZ; bz++) {
      for (let bx = minX; bx < maxX; bx++) {
        if (
          known &&
          bx >= known[0] &&
          bx < known[3] &&
          by >= known[1] &&
          by < known[4] &&
          bz >= known[2] &&
          bz < known[5]
        ) {
          continue;
        }
        if (isSolid(bx, by, bz)) {
          return true;
        }
      }
    }
  }
  clear?.set(body, range);
  return false;
};

/**
 * The highest slope surface over a box's footprint in the row its base is in, or -Infinity where none lies there. A
 * slope fills an open cell over solid ground, so in any higher row the box meets that ground block first.
 */
const slopeTop = (body: Body, slopes: SlopeAt, enough = Number.POSITIVE_INFINITY): number => {
  const [x, y, z] = body.pos;
  const halfX = body.halfWidth;
  const halfZ = body.halfDepth ?? halfX;
  const row = Math.floor(y);
  let top = Number.NEGATIVE_INFINITY;
  for (let cz = Math.floor(z - halfZ); cz < Math.ceil(z + halfZ) && top <= enough; cz++) {
    for (let cx = Math.floor(x - halfX); cx < Math.ceil(x + halfX) && top <= enough; cx++) {
      const cell = slopes(cx, row, cz);
      if (cell) {
        const rise = highestRiseOver(
          cell,
          Math.max(0, x - halfX - cx),
          Math.max(0, z - halfZ - cz),
          Math.min(1, x + halfX - cx),
          Math.min(1, z + halfZ - cz),
        );
        top = Math.max(top, row + rise);
      }
    }
  }
  return top;
};

/** Whether a body's base lies under a slope; it stops at the first cell that shows it. */
const meetsSlope = (body: Body, slopes: SlopeAt | undefined): boolean =>
  slopes !== undefined && body.pos[1] < slopeTop(body, slopes, body.pos[1]);

/** Learns whether a body's box is clear where it stands before a move, so the move tests only what it enters. */
const primeClearCells = (body: Body, isSolid: SolidAt, clear: ClearCells | undefined): void => {
  if (clear && !clear.has(body)) {
    overlapsTerrain(body, isSolid, clear);
  }
};

const overlapsBody = (body: Body, other: Body): boolean =>
  body.pos[0] - body.halfWidth < other.pos[0] + other.halfWidth &&
  body.pos[0] + body.halfWidth > other.pos[0] - other.halfWidth &&
  body.pos[1] < other.pos[1] + other.height &&
  body.pos[1] + body.height > other.pos[1] &&
  body.pos[2] - (body.halfDepth ?? body.halfWidth) < other.pos[2] + (other.halfDepth ?? other.halfWidth) &&
  body.pos[2] + (body.halfDepth ?? body.halfWidth) > other.pos[2] - (other.halfDepth ?? other.halfWidth);

const boxMin = (body: Body): Vec3 => [
  body.pos[0] - body.halfWidth,
  body.pos[1],
  body.pos[2] - (body.halfDepth ?? body.halfWidth),
];
const boxMax = (body: Body): Vec3 => [
  body.pos[0] + body.halfWidth,
  body.pos[1] + body.height,
  body.pos[2] + (body.halfDepth ?? body.halfWidth),
];

/** Two bodies overlap where a shape meets the other's box; two shaped bodies meet as shape and box. */
const bodiesOverlap = (body: Body, other: Body, shapeOf: ShapeOf | undefined): boolean => {
  // A turned shape can leave its body's box; the shape owns its conservative rejection bounds.
  const own = shapeOf?.(body);
  if (own) {
    return own.overlapsBox(body.pos, boxMin(other), boxMax(other));
  }
  const theirs = shapeOf?.(other);
  return theirs ? theirs.overlapsBox(other.pos, boxMin(body), boxMax(body)) : overlapsBody(body, other);
};

/**
 * Whether a body's box strictly overlaps any of some convex pieces, or comes within `margin` metres of one; the pieces
 * stand in metres where blocks are `blockSize`.
 */
export const bodyOverlapsPieces = (
  body: Body,
  pieces: readonly ConvexPiece[],
  blockSize: number,
  margin = 0,
): boolean => {
  const [min, max] = [boxMin(body), boxMax(body)];
  const box: TurnedBox = {
    centre: min.map((low, axis) => ((low + max[axis]!) / 2) * blockSize) as Vec3,
    half: min.map((low, axis) => ((max[axis]! - low) / 2) * blockSize) as Vec3,
    yaw: 0,
  };
  return pieces.some((piece) => boxWithin(box, piece, margin));
};

/** The body's box in metres where blocks are `blockSize`. */
export const bodyBounds = (body: Body, blockSize: number): ModelBox => ({
  min: boxMin(body).map((at) => at * blockSize) as Vec3,
  max: boxMax(body).map((at) => at * blockSize) as Vec3,
});

/** Whether a body's box strictly overlaps a vehicle's piece, but of the build `except` names; touching is not overlap. */
export const bodyOverlapsVehicles = (body: Body, vehicles: BoxSolids | undefined, except?: number): boolean =>
  vehicles?.overlaps(boxMin(body), boxMax(body), except) === true;

/**
 * Whether a body within `drop` blocks above a vehicle's piece would come to stand on it, by the rule its steps stand by;
 * the build `except` names is not asked.
 */
export const vehicleBears = (
  body: Body,
  vehicles: VehicleSolids,
  { drop, except }: { readonly drop: number; readonly except?: number },
): boolean => {
  const contact = vehicles.sweep(boxMin(body), boxMax(body), [0, -drop, 0], except);
  return contact !== undefined && supports(vehicles, contact);
};

/**
 * Whether a vehicle's piece lies on the way from `body` to `ahead`, or where it would stand there. A piece is thinner
 * than a cell, so the end alone would look past one the body's front has reached.
 */
export const vehiclesBetween = (body: Body, ahead: Body, vehicles: VehicleSolids | undefined): boolean =>
  vehicles !== undefined &&
  (vehicles.sweep(boxMin(body), boxMax(body), [
    ahead.pos[0] - body.pos[0],
    ahead.pos[1] - body.pos[1],
    ahead.pos[2] - body.pos[2],
  ]) !== undefined ||
    bodyOverlapsVehicles(ahead, vehicles));

/** Whether a body where it stands is inside the world: blocks or its shape's flesh, a slope, or a vehicle. */
export const terrainHits = (
  body: Body,
  { isSolid, shapeOf, terrainShapeOf, clear, slopes, vehicles }: CollisionContext,
): boolean => {
  const shape = shapeOf?.(body) ?? terrainShapeOf?.(body);
  return (
    (shape ? shape.overlapsTerrain(body.pos) : overlapsTerrain(body, isSolid, clear)) ||
    meetsSlope(body, slopes) ||
    bodyOverlapsVehicles(body, vehicles)
  );
};

const overlapsSolid = (body: Body, collision: CollisionContext): boolean => {
  const { bodies = [], shapeOf } = collision;
  return terrainHits(body, collision) || bodies.some((other) => bodiesOverlap(body, other, shapeOf));
};

/** Whether a shaped body rests on terrain: its shape, or a slope under its box, a skin's depth lower would meet it. */
const shapeSupported = (body: Body, shape: BodyShape, slopes: SlopeAt | undefined): boolean => {
  const [, y] = body.pos;
  body.pos[1] = y - 2 * CONTACT_SKIN;
  const supported = shape.overlapsTerrain(body.pos) || meetsSlope(body, slopes);
  body.pos[1] = y;
  return supported;
};

interface CollisionContext {
  isSolid: SolidAt;
  bodies?: readonly Body[];
  shapeOf?: ShapeOf | undefined;
  terrainShapeOf?: ShapeOf | undefined;
  clear?: ClearCells | undefined;
  slopes?: SlopeAt | undefined;
  vehicles?: VehicleSolids | undefined;
}

const bodyContact = (body: Body, other: Body, axis: Axis, delta: number): number => {
  const bodyCenter = body.pos[axis]! - delta + (axis === 1 ? body.height / 2 : 0);
  const otherCenter = other.pos[axis]! + (axis === 1 ? other.height / 2 : 0);
  const onNegativeSide = bodyCenter < otherCenter || (bodyCenter === otherCenter && delta < 0);
  if (axis === 1) {
    return onNegativeSide ? other.pos[1] - body.height : other.pos[1] + other.height;
  }
  const halfWidths = halfExtent(body, axis) + halfExtent(other, axis);
  return onNegativeSide ? other.pos[axis] - halfWidths : other.pos[axis] + halfWidths;
};

/** Where a box that moved `delta` into a block layer stops: against that layer's face. */
const boxTerrainContact = (body: Body, axis: Axis, delta: number): number => {
  const [lo, hi] = offsets(body, axis);
  return delta > 0
    ? Math.ceil(body.pos[axis]! + hi) - 1 - hi - CONTACT_SKIN
    : Math.floor(body.pos[axis]! + lo) + 1 - lo + CONTACT_SKIN;
};

/** A move along one axis from `start` by `delta`. */
interface AxisMove {
  readonly axis: Axis;
  readonly start: number;
  readonly delta: number;
}

/**
 * The furthest a move from the free `start` gets before `blocked`, found by halving: to within
 * SHAPE_CONTACT_STEP sideways and CONTACT_SKIN vertically. Leaves the body at `start + delta`.
 */
const searchContact = (body: Body, { axis, start, delta }: AxisMove, blocked: () => boolean): number => {
  const tolerance = (axis === 1 ? CONTACT_SKIN : SHAPE_CONTACT_STEP) / Math.abs(delta);
  let free = 0;
  let hit = 1;
  while (hit - free > tolerance) {
    const middle = (free + hit) / 2;
    body.pos[axis] = start + middle * delta;
    if (blocked()) {
      hit = middle;
    } else {
      free = middle;
    }
  }
  body.pos[axis] = start + delta;
  return start + free * delta;
};

/**
 * Where a shaped body that moved into terrain stops. One already in terrain where it started (spawned or
 * restored there) moves as its box would, so it is neither held in place nor let sink.
 */
const shapeTerrainContact = (body: Body, shape: BodyShape, move: AxisMove, isSolid: SolidAt): number => {
  const { axis, start, delta } = move;
  body.pos[axis] = start;
  const stuck = shape.overlapsTerrain(body.pos);
  body.pos[axis] = start + delta;
  if (stuck) {
    return overlapsTerrain(body, isSolid) ? boxTerrainContact(body, axis, delta) : start + delta;
  }
  return searchContact(body, move, () => shape.overlapsTerrain(body.pos));
};

/** Makes a move and reports whether the body then meets terrain: by its shape if it has one, else by its box. */
const terrainAfterMove = (
  body: Body,
  shape: BodyShape | undefined,
  { axis, start, delta }: AxisMove,
  { isSolid, clear }: CollisionContext,
): boolean => {
  if (shape) {
    body.pos[axis] = start + delta;
    return shape.overlapsTerrain(body.pos);
  }
  primeClearCells(body, isSolid, clear);
  body.pos[axis] = start + delta;
  return overlapsTerrain(body, isSolid, clear);
};

const moveTerrainAxis = (body: Body, move: AxisMove, collision: CollisionContext): boolean => {
  const { axis, delta } = move;
  if (!terrainAfterMove(body, undefined, move, collision)) {
    return false;
  }
  body.pos[axis] = boxTerrainContact(body, axis, delta);
  body.vel[axis] = 0;
  return true;
};

/**
 * Where a box that moved from `start`, and stopped where it is against blocks and bodies, stops against slopes, or
 * undefined where no slope stops it. A falling box rests on the highest slope under it, which may lie a row up from
 * the blocks it fell to; a slope fills only below its surface, so it never stops a rise. One already in a slope where
 * it started moves sideways as the blocks let it, so a vertical move lifts it out rather than holding it in place.
 */
const slopeStop = (body: Body, { axis, start, delta }: AxisMove, slopes: SlopeAt | undefined): number | undefined => {
  if (!slopes || (axis === 1 && delta > 0) || !meetsSlope(body, slopes)) {
    return undefined;
  }
  if (axis === 1) {
    for (let top = slopeTop(body, slopes); body.pos[1] < top; top = slopeTop(body, slopes)) {
      body.pos[1] = top + CONTACT_SKIN;
    }
    return body.pos[1];
  }
  const reached = body.pos[axis]!;
  body.pos[axis] = start;
  const within = meetsSlope(body, slopes);
  body.pos[axis] = reached;
  return within
    ? undefined
    : searchContact(body, { axis, start, delta: reached - start }, () => meetsSlope(body, slopes));
};

/** What a move along one axis met: whether it stopped, and the vehicle piece that stopped it, if one did. */
interface AxisOutcome {
  readonly met: boolean;
  readonly vehicle?: VehicleContact | undefined;
}

/**
 * How far along its move, as a share, a box goes before a contact: it stops a skin's separation off the piece measured
 * square to its face, however the move meets it, and never backs off past where it started. Backing off a skin along
 * the move instead would leave a grazing box touching the face.
 */
const stopShare = ({ fraction, normal }: VehicleContact, displacement: Readonly<Vec3>): number => {
  const length = lengthOf(...displacement);
  const closing = -dot(displacement, normal) / length;
  return Math.max(0, closing > 0 ? fraction - CONTACT_SKIN / closing / length : fraction);
};

/** Moves along one axis; on contact, stops at the nearest obstacle. Returns true on contact. */
const moveAxis = (body: Body, axis: Axis, delta: number, collision: CollisionContext): boolean =>
  moveAxisOutcome(body, axis, delta, collision).met;

/** `moveAxis`, which also stops short of a vehicle's piece and says when one stopped it. */
const moveAxisOutcome = (body: Body, axis: Axis, delta: number, collision: CollisionContext): AxisOutcome => {
  const { vehicles } = collision;
  const start = body.pos[axis]!;
  const met = moveAxisAmongBlocks(body, axis, delta, collision);
  const reached = body.pos[axis]!;
  if (!vehicles || reached === start) {
    return { met };
  }
  const displacement: Vec3 = [0, 0, 0];
  displacement[axis] = reached - start;
  body.pos[axis] = start;
  const contact = vehicles.sweep(boxMin(body), boxMax(body), displacement);
  if (!contact) {
    body.pos[axis] = reached;
    return { met };
  }
  body.pos[axis] = start + displacement[axis]! * stopShare(contact, displacement);
  body.vel[axis] = 0;
  return { met: true, vehicle: contact };
};

/** `moveAxis` against blocks, slopes and bodies alone. */
const moveAxisAmongBlocks = (body: Body, axis: Axis, delta: number, collision: CollisionContext): boolean => {
  if (delta === 0) {
    return false;
  }
  const start = body.pos[axis]!;
  const met = moveAgainstSolids(body, axis, delta, collision);
  const stop = slopeStop(body, { axis, start, delta }, collision.slopes);
  if (stop === undefined) {
    return met;
  }
  body.pos[axis] = stop;
  body.vel[axis] = 0;
  return true;
};

/** `moveAxis` against blocks, shapes and bodies. */
const moveAgainstSolids = (body: Body, axis: Axis, delta: number, collision: CollisionContext): boolean => {
  const { isSolid, bodies = [], shapeOf, terrainShapeOf } = collision;
  const actorShape = shapeOf?.(body);
  const shape = actorShape ?? terrainShapeOf?.(body);
  const move: AxisMove = { axis, start: body.pos[axis]!, delta };
  if (bodies.length === 0 && !shape) {
    return moveTerrainAxis(body, move, collision);
  }
  const alreadyOverlapping = new Set(bodies.filter((other) => bodiesOverlap(body, other, shapeOf)));
  const terrainHit = terrainAfterMove(body, shape, move, collision);
  const bodyHits = bodies.filter((other) => !alreadyOverlapping.has(other) && bodiesOverlap(body, other, shapeOf));
  if (!terrainHit && bodyHits.length === 0) {
    return false;
  }
  const contacts: number[] = [];
  if (terrainHit) {
    contacts.push(shape ? shapeTerrainContact(body, shape, move, isSolid) : boxTerrainContact(body, axis, delta));
  }
  for (const other of bodyHits) {
    contacts.push(
      actorShape || shapeOf?.(other)
        ? searchContact(body, move, () => bodiesOverlap(body, other, shapeOf))
        : bodyContact(body, other, axis, delta),
    );
  }
  body.pos[axis] = delta > 0 ? Math.min(...contacts) : Math.max(...contacts);
  body.vel[axis] = 0;
  return true;
};

/** What a horizontal move needs besides the axis and distance. */
interface MoveContext extends CollisionContext {
  observe?: (() => void) | undefined;
  body: Body;
  stepHeight: number;
  grounded: boolean;
  bodies: readonly Body[];
  /** No gravity acts on the body, as in deep water or climbing down, so nothing takes it down a ledge it leaves. */
  weightless?: boolean;
  /** Pieces a step up may not pass through where the move's own axes are not stopped by them, as `walkOverBlocks` moves. */
  stepVehicles?: VehicleSolids | undefined;
}

/**
 * Whether a shape rests on terrain only by its part higher than `height` above its base: hung, not standing. A slope
 * under its box holds its base.
 */
const hangs = (body: Body, shape: BodyShape, height: number, slopes: SlopeAt | undefined): boolean => {
  const [, y] = body.pos;
  body.pos[1] = y - 2 * CONTACT_SKIN;
  const hung =
    shape.overlapsTerrain(body.pos) && !shape.overlapsTerrainBelow(body.pos, height) && !meetsSlope(body, slopes);
  body.pos[1] = y;
  return hung;
};

/**
 * A raised body's stride. Water leaves a full riser below the foot of a dry ramp, so the stride can already be partway
 * up that ramp, and climbs onto it, but no more than its steepest gradient; false where it can't.
 */
const strideRaised = (body: Body, terrain: CollisionContext, [dx, dz]: readonly [number, number]): boolean => {
  const [startX, , startZ] = body.pos;
  body.pos[0] += dx;
  body.pos[2] += dz;
  const top = terrain.slopes && slopeTop(body, terrain.slopes);
  if (top === undefined || top <= body.pos[1]) {
    return true;
  }
  if (top - body.pos[1] > lengthOf(dx, dz)) {
    return false;
  }
  [body.pos[0], body.pos[1], body.pos[2]] = [startX, top, startZ];
  if (terrainHits(body, terrain)) {
    return false;
  }
  body.pos[0] += dx;
  body.pos[2] += dz;
  return true;
};

/**
 * Tries to move along a horizontal axis from a raised position, then settles back down. A shape that would
 * settle hung by higher parts, such as flesh overhanging a fence rail, stays down: a step is a ledge under its
 * base, and higher parts taking it would let it climb what it can't step onto, step by step. A failed try puts
 * the body back exactly where it was: undoing the moves by subtraction would leave it a rounding error away.
 */
const tryStepUp = (ctx: MoveContext, [dx, dz]: readonly [number, number]): boolean => {
  const { body, stepHeight, bodies, stepVehicles, ...own } = ctx;
  const terrain: CollisionContext = { ...own, vehicles: own.vehicles ?? stepVehicles };
  const [startX, startY, startZ] = body.pos;
  const [startVx, startVy, startVz] = body.vel;
  const fail = (): false => {
    [body.pos[0], body.pos[1], body.pos[2]] = [startX, startY, startZ];
    [body.vel[0], body.vel[1], body.vel[2]] = [startVx, startVy, startVz];
    return false;
  };
  // The raised pose is tested where the body stands, so a piece between the two heights is met on the way up.
  if (terrain.vehicles?.sweep(boxMin(body), boxMax(body), [0, stepHeight, 0]) !== undefined) {
    return fail();
  }
  body.pos[1] += stepHeight;
  if (terrainHits(body, terrain) || terrain.vehicles?.sweep(boxMin(body), boxMax(body), [dx, 0, dz]) !== undefined) {
    return fail();
  }
  if (!strideRaised(body, terrain, [dx, dz]) || overlapsSolid(body, { ...terrain, bodies })) {
    return fail();
  }
  const { vehicle } = moveAxisOutcome(body, 1, startY - body.pos[1], terrain); // lands on terrain, never a body
  if (vehicle && !supports(terrain.vehicles!, vehicle)) {
    return fail(); // a face too steep to stand on is no ledge, or a body would climb it a step at a time
  }
  const shape = terrain.shapeOf?.(body) ?? terrain.terrainShapeOf?.(body);
  return shape && hangs(body, shape, stepHeight, terrain.slopes) ? fail() : true;
};

/** Horizontal move that climbs terrain ledges up to stepHeight when grounded, never bodies. */
const moveHorizontal = (ctx: MoveContext, axis: Axis, delta: number): void => {
  const { body, stepHeight, grounded } = ctx;
  const start = body.pos[axis]!;
  const speed = body.vel[axis]!;
  if (!(moveAxis(body, axis, delta, ctx) && grounded) || stepHeight <= 0) {
    return;
  }
  // Blocked: retry the whole move from a raised position. A failed try leaves the body as it was before the
  // blocked move, so that move's outcome stands.
  const blocked = body.pos[axis]!;
  const stopped = body.vel[axis]!;
  body.pos[axis] = start;
  body.vel[axis] = speed;
  if (!tryStepUp(ctx, axis === 0 ? [delta, 0] : [0, delta])) {
    body.pos[axis] = blocked;
    body.vel[axis] = stopped;
  }
};

/** A horizontal move along x and then z, observing the ground between the two when both move. */
const moveBothAxes = (ctx: MoveContext, dx: number, dz: number): void => {
  moveHorizontal(ctx, 0, dx);
  if (dx !== 0 && dz !== 0) {
    ctx.observe?.();
  }
  moveHorizontal(ctx, 2, dz);
};

/** A horizontal move too small to matter, in blocks. */
const NO_MOVE = 1e-9;
/** Passes a sliding move takes along the faces it meets before it gives up what is left. */
const MAX_SLIDES = 4;

/**
 * What is left of a horizontal move once it no longer runs into any of the walls, each a unit horizontal normal
 * pointing out of a face the body is against. Several walls leave only the way along all of them, which at a corner
 * is none.
 */
const slideAlong = ([x, z]: readonly [number, number], walls: readonly Readonly<Vec3>[]): [number, number] => {
  let rest: [number, number] = [x, z];
  for (let pass = 0; pass < 2; pass++) {
    for (const wall of walls) {
      const into = rest[0] * wall[0] + rest[1] * wall[2];
      if (into < 0) {
        rest = [rest[0] - into * wall[0], rest[1] - into * wall[2]];
      }
    }
  }
  return walls.every((wall) => rest[0] * wall[0] + rest[1] * wall[2] >= -NO_MOVE) ? rest : [0, 0];
};

/**
 * Moves a body horizontally over blocks, whose ledges it may step up, where a sweep has found the way clear of vehicle
 * pieces. Terrain may stop one axis of the move, and what is left of it can run into a piece the whole move passed, and
 * a step up lifts the body where the sweep did not look: so the way actually taken is swept again, and a body that
 * would end in a piece goes as far as the piece lets it. The answer is the piece the way actually taken met, with what
 * is left of the move; none when it met none or a piece held it back.
 */
interface Stopped {
  readonly contact: VehicleContact;
  readonly rest: [number, number];
}

const walkOverBlocks = (
  ctx: MoveContext,
  vehicles: VehicleSolids,
  rest: readonly [number, number],
  first: VehicleContact | undefined,
): Stopped | undefined => {
  const { body } = ctx;
  const share = first ? stopShare(first, [rest[0], 0, rest[1]]) : 1;
  const [dx, dz] = [rest[0] * share, rest[1] * share];
  const from: Vec3 = [...body.pos];
  const velocity: Vec3 = [...body.vel];
  const restore = (): undefined => {
    [body.pos[0], body.pos[1], body.pos[2]] = from;
    [body.vel[0], body.vel[1], body.vel[2]] = velocity;
  };
  // Escaping a piece the body starts in is never held by it; every other piece still is.
  const startedIn = new Set(vehicles.overlapping(boxMin(body), boxMax(body)));
  const inAnother = () => vehicles.overlapping(boxMin(body), boxMax(body)).some((piece) => !startedIn.has(piece));
  // The way between the two axes is reported only for a move that stands, not for one rolled back below.
  let between: Vec3 | undefined;
  const attempt: MoveContext = {
    ...ctx,
    observe: () => {
      between = [...body.pos];
    },
  };
  const move = (x: number, z: number): void => {
    between = undefined;
    moveBothAxes(attempt, x, z);
  };
  const accept = (): void => {
    if (!between) {
      return;
    }
    const end: Vec3 = [...body.pos];
    [body.pos[0], body.pos[1], body.pos[2]] = between;
    ctx.observe?.();
    [body.pos[0], body.pos[1], body.pos[2]] = end;
  };
  move(dx, dz);
  const lifted = body.pos[1] !== from[1];
  const taken: Vec3 = [body.pos[0] - from[0], 0, body.pos[2] - from[2]];
  const contact = lifted ? undefined : sweepFrom(body, from, vehicles, taken);
  // Terrain held an axis short of the first sweep's piece, so that piece may lie off the way terrain leaves.
  if (first && (Math.abs(taken[0] - dx) > NO_MOVE || Math.abs(taken[2] - dz) > NO_MOVE)) {
    restore();
    return walkOverBlocks(ctx, vehicles, rest, undefined);
  }
  if (!(contact || inAnother())) {
    accept();
    return first && { contact: first, rest: [rest[0] * (1 - share), rest[1] * (1 - share)] };
  }
  restore();
  if (!contact) {
    return undefined;
  }
  const toContact = stopShare(contact, taken);
  move(taken[0] * toContact, taken[2] * toContact);
  if (inAnother()) {
    return restore();
  }
  accept();
  return { contact, rest: [rest[0] - (body.pos[0] - from[0]), rest[1] - (body.pos[2] - from[2])] };
};

/** The first piece the body meets moving by `displacement` from `at`, where the body is left standing. */
const sweepFrom = (body: Body, at: Readonly<Vec3>, vehicles: VehicleSolids, displacement: Readonly<Vec3>) => {
  const where: Vec3 = [...body.pos];
  [body.pos[0], body.pos[1], body.pos[2]] = at;
  const contact = vehicles.sweep(boxMin(body), boxMax(body), displacement);
  [body.pos[0], body.pos[1], body.pos[2]] = where;
  return contact;
};

/**
 * Moves horizontally where vehicle pieces stand. A move that meets none keeps the axis order of blocks alone. A move
 * that meets a piece goes as far as the piece lets it, then climbs the ledge the piece presents if the body is grounded
 * and can, and otherwise carries on along the face: the move's unconsumed share, both axes, loses only its way into
 * the face and is swept again against everything, up to a few faces. The axis a piece's face leaves untouched is never
 * played twice.
 */
const walkAmongVehicles = (ctx: MoveContext, vehicles: VehicleSolids, dx: number, dz: number): void => {
  const { body } = ctx;
  // The sweep below is what the pieces stop; sweeping each axis alone as well would stop a slide along a slanted face.
  const blocks: MoveContext = { ...ctx, vehicles: undefined, stepVehicles: vehicles };
  let rest: [number, number] = [dx, dz];
  const walls: Vec3[] = [];
  for (let pass = 0; pass < MAX_SLIDES && lengthOf(...rest) > NO_MOVE; pass++) {
    const move: Vec3 = [rest[0], 0, rest[1]];
    const stopped = walkOverBlocks(blocks, vehicles, rest, vehicles.sweep(boxMin(body), boxMax(body), move));
    if (!stopped) {
      return;
    }
    const { contact } = stopped;
    ({ rest } = stopped);
    // What the body now stands on is entered whether or not it goes on from here.
    ctx.observe?.();
    if (ctx.grounded && ctx.stepHeight > 0 && tryStepUp(ctx, rest)) {
      return;
    }
    const length = lengthOf(contact.normal[0], contact.normal[2]);
    if (length <= NO_MOVE) {
      return;
    }
    walls.push([contact.normal[0] / length, 0, contact.normal[2] / length]);
    rest = slideAlong(rest, walls);
    removeInwardVelocity(body, walls);
  }
};

const removeInwardVelocity = (body: Body, walls: readonly Vec3[]): void => {
  for (const wall of walls) {
    const into = body.vel[0] * wall[0] + body.vel[2] * wall[2];
    if (into < 0) {
      body.vel[0] -= into * wall[0];
      body.vel[2] -= into * wall[2];
    }
  }
};

/**
 * Whether a body stays on the ground at the end of a step. A box drops by two skins to find out; a shape
 * that rests on terrain is only tested there, since a contact search to within a skin costs several tests.
 */
const groundProbe = (
  body: Body,
  shape: BodyShape | undefined,
  { isSolid, clear, slopes, vehicles }: CollisionContext,
): boolean => {
  if (shape) {
    return shapeSupported(body, shape, slopes) || restsOnVehicle(body, vehicles);
  }
  const { met, vehicle } = moveAxisOutcome(body, 1, -2 * CONTACT_SKIN, { isSolid, clear, slopes, vehicles });
  return met && (vehicle === undefined || supports(vehicles!, vehicle));
};

/**
 * A face this close to level is no incline: following one down would pull a body off its edge as far as a slope falls,
 * step height or none, where only `stepsDown` may take it off a level face.
 */
const LEVEL_NORMAL_Y = 1 - 1e-6;

/**
 * Whether a face a body can stand on lies within two skins below it; with `inclined`, only a face that is not level, which
 * is what a body walking down a slope follows.
 */
const restsOnVehicle = (body: Body, vehicles: VehicleSolids | undefined, inclined = false): boolean => {
  const contact = vehicles?.sweep(boxMin(body), boxMax(body), [0, -2 * CONTACT_SKIN, 0]);
  return contact !== undefined && supports(vehicles!, contact) && (!inclined || contact.normal[1] < LEVEL_NORMAL_Y);
};

/** Whether a slope or an inclined vehicle face holds the body up where it stands, within the skins a contact leaves. */
const restsOnIncline = (body: Body, { slopes, vehicles }: CollisionContext): boolean => {
  if (restsOnVehicle(body, vehicles, true)) {
    return true;
  }
  if (!slopes) {
    return false;
  }
  const [, y] = body.pos;
  body.pos[1] = y - 2 * CONTACT_SKIN;
  const held = meetsSlope(body, slopes);
  body.pos[1] = y;
  return held;
};

/**
 * Whether a grounded body that walked from `x`, `z`, and so left the ground, follows a slope down to it: it drops as far
 * as the steepest slope falls over that walk, so it stays on a slope it walks down and steps off its foot. Only a slope
 * under it before or after the walk carries it down: what else is below is for `stepsDown`, within a step height.
 */
const followsSlopeDown = (
  body: Body,
  [x, z]: readonly [number, number],
  { isSolid, shapeOf, terrainShapeOf, clear, slopes, vehicles }: CollisionContext,
): boolean => {
  const collision: CollisionContext = { isSolid, shapeOf, terrainShapeOf, clear, slopes, vehicles };
  const walked = Math.abs(body.pos[0] - x) + Math.abs(body.pos[2] - z);
  if (!(slopes || vehicles) || walked <= 0) {
    return false;
  }
  const [, y] = body.pos;
  const [, fall] = body.vel;
  // The fall over the walk is bounded by the steepest face a body can stand on, so a ledge is never followed down.
  const drop = walked * Math.max(1, vehicles?.maxGrade ?? 1);
  const { met, vehicle } = moveAxisOutcome(body, 1, -drop, collision);
  if (
    met &&
    (vehicle === undefined || supports(vehicles!, vehicle)) &&
    (restsOnIncline(body, collision) || restsOnIncline({ ...body, pos: [x, y, z] }, collision))
  ) {
    return true;
  }
  body.pos[1] = y;
  body.vel[1] = fall;
  return false;
};

/**
 * The counterpart of `tryStepUp`: a grounded body that walked from `x`, `z`, and so left the ground, goes down to
 * ground it can stand on within its step height, so a flight is walked down rather than fallen down.
 */
const stepsDown = (
  body: Body,
  [x, z]: readonly [number, number],
  { stepHeight, weightless, isSolid, shapeOf, terrainShapeOf, clear, slopes, vehicles }: MoveContext,
): boolean => {
  if (weightless || stepHeight <= 0 || (body.pos[0] === x && body.pos[2] === z)) {
    return false;
  }
  const collision: CollisionContext = { isSolid, shapeOf, terrainShapeOf, clear, slopes, vehicles };
  const [, y] = body.pos;
  const [, fall] = body.vel;
  // The skins reach into ground exactly a step down, from a body resting a skin above the ledge it left.
  let rest = stepHeight + 2 * CONTACT_SKIN;
  let outcome: AxisOutcome = { met: false };
  // In bounded moves, as a step can span two block layers and a contact is found for one.
  while (!outcome.met && rest > 0) {
    const drop = Math.min(rest, MAX_STEP);
    outcome = moveAxisOutcome(body, 1, -drop, collision);
    rest -= drop;
  }
  if (outcome.met && (outcome.vehicle === undefined || supports(vehicles!, outcome.vehicle))) {
    return true;
  }
  body.pos[1] = y;
  body.vel[1] = fall;
  return false;
};

/** What stands around a body: everything a placed or swept body is tested against. */
export type Surroundings = CollisionContext;

/** Sampling distance of a swept body through blocks, in blocks: far under a block and under the body's width. */
const SWEEP_SAMPLE = 0.1;

/** Whether a body where it stands overlaps the world or another body. */
export const bodyBlocked = (body: Body, around: Surroundings): boolean => overlapsSolid(body, around);

/**
 * Whether a body can move in a straight line to `to` without meeting anything; a body that already overlaps something
 * is not clear. Vehicle pieces are thinner than a sample step, so they are swept exactly; blocks and bodies are sampled,
 * so a corner clipped by less than a step can be passed.
 */
export const sweptClear = (body: Body, to: Readonly<Vec3>, around: Surroundings): boolean => {
  const delta: Vec3 = [to[0] - body.pos[0], to[1] - body.pos[1], to[2] - body.pos[2]];
  if (overlapsSolid(body, around) || around.vehicles?.sweep(boxMin(body), boxMax(body), delta) !== undefined) {
    return false;
  }
  const steps = Math.ceil(Math.max(...delta.map(Math.abs)) / SWEEP_SAMPLE);
  const probe: Body = { ...body, pos: [...body.pos] };
  for (let step = 1; step <= steps; step += 1) {
    probe.pos = body.pos.map((from, axis) => from + (delta[axis]! * step) / steps) as Vec3;
    if (overlapsSolid(probe, around)) {
      return false;
    }
  }
  return true;
};

/**
 * The height a body that starts clear comes to stand at within `depth` blocks below, by the rule walking stands by:
 * undefined where nothing is met or what is met is too steep to stand on.
 */
export const restingHeight = (body: Body, depth: number, around: Surroundings): number | undefined => {
  const contact = contactBelow(body, depth, around);
  return contact && (contact.vehicle === undefined || supports(around.vehicles!, contact.vehicle))
    ? contact.height
    : undefined;
};

/** What a body that starts clear first meets within `depth` blocks below, standable or not. */
export const contactBelow = (
  body: Body,
  depth: number,
  around: Surroundings,
): { height: number; vehicle?: VehicleContact | undefined } | undefined => {
  const probe: Body = { ...body, pos: [...body.pos], vel: [0, 0, 0] };
  let rest = depth;
  let outcome: AxisOutcome = { met: false };
  // In bounded moves, as a drop can span block layers and a contact is found for one.
  while (!outcome.met && rest > 0) {
    const drop = Math.min(rest, MAX_STEP);
    outcome = moveAxisOutcome(probe, 1, -drop, around);
    rest -= drop;
  }
  return outcome.met ? { height: probe.pos[1], vehicle: outcome.vehicle } : undefined;
};

/** Moves a substep along both horizontal axes; a grounded body stays grounded only where ground still holds it. */
const walkSubstep = (ctx: MoveContext, shape: BodyShape | undefined, dx: number, dz: number): void => {
  const { body, vehicles } = ctx;
  const from = [body.pos[0], body.pos[2]] as const;
  if (vehicles) {
    walkAmongVehicles(ctx, vehicles, dx, dz);
  } else {
    moveBothAxes(ctx, dx, dz);
  }
  if (body.onGround) {
    body.onGround = groundProbe(body, shape, ctx) || followsSlopeDown(body, from, ctx) || stepsDown(body, from, ctx);
  }
};

/**
 * The vehicles a body meets: none for a body with an exact shape of its own, whose shape meets the cells vehicles
 * fill until it meets their pieces too.
 */
const vehiclesFor = (
  body: Body,
  { shapeOf, vehicles }: { shapeOf?: ShapeOf | undefined; vehicles?: VehicleSolids | undefined },
) => (shapeOf?.(body) ? undefined : vehicles);

/**
 * Lets a body that came down on a face too steep to stand on carry on along it: what is left of the fall, bent to run
 * down the face, so gravity slides it downhill rather than holding it there.
 */
const slideDown = (ctx: MoveContext, { normal, away }: VehicleContact, fall: number): void => {
  const { body, vehicles, bodies, stepHeight, grounded, ...terrain } = ctx;
  // A terrace of a steep surface has a level top, which has no way down of its own: off its middle is downhill.
  const level = normal[1] >= vehicles!.walkableNormalY;
  const into = fall * normal[1];
  const along: Vec3 = level
    ? [away[0] * -fall, 0, away[2] * -fall]
    : [-into * normal[0], fall - into * normal[1], -into * normal[2]];
  walkAmongVehicles({ ...ctx, stepHeight: 0, grounded: false }, vehicles!, along[0], along[2]);
  moveAxis(body, 1, along[1], { ...terrain, vehicles });
};

/**
 * Moves a body vertically for one substep. A body that lands on terrain or a face it can stand on is grounded; one that
 * lands on a face too steep for that slides on down it. True when it landed.
 */
const fallSubstep = (ctx: MoveContext, h: number): boolean => {
  const { body, isSolid, shapeOf, terrainShapeOf, clear, slopes, vehicles } = ctx;
  const fall = body.vel[1] * h;
  const [, startY] = body.pos;
  const landed = moveAxisOutcome(body, 1, fall, { isSolid, shapeOf, terrainShapeOf, clear, slopes, vehicles });
  if (!landed.met || fall >= 0) {
    return false;
  }
  if (landed.vehicle === undefined || supports(vehicles!, landed.vehicle)) {
    body.onGround = true;
  } else {
    slideDown(ctx, landed.vehicle, fall - (body.pos[1] - startY));
  }
  return true;
};

export const observeGroundEntries = (body: Body, isSolid: SolidAt, { slopes, onGroundEntry }: PhysicsParams) => {
  if (!onGroundEntry) {
    return;
  }
  const supportedCell = (): Vec3 | undefined => {
    if (!body.onGround || body.buried) {
      return undefined;
    }
    const [x, y, z] = body.pos.map(Math.floor) as Vec3;
    if (isSolid(x, y - 1, z) && (body.pos[1] - y <= 2 * CONTACT_SKIN || slopes?.(x, y, z))) {
      return [x, y, z];
    }
    // The leading edge can already rest on the upper block while the centre is still over the ramp.
    if (slopes?.(x, y - 1, z) && body.pos[1] - y <= 2 * CONTACT_SKIN) {
      return [x, y - 1, z];
    }
    return undefined;
  };
  let previous = supportedCell();
  return () => {
    const next = supportedCell();
    if (next?.some((value, axis) => previous?.[axis] !== value)) {
      onGroundEntry(next);
    }
    previous = next;
  };
};

/** Applies gravity and velocity, returning downward terrain impact speed in blocks per second (zero without impact). */
export const stepBody = (body: Body, dt: number, isSolid: SolidAt, params: PhysicsParams): number => {
  if (body.buried) {
    body.vel = [0, 0, 0];
    return 0;
  }
  const obstacles = params.obstacles ?? [];
  const { shapeOf, terrainShapeOf, slopes } = params;
  const vehicles = vehiclesFor(body, params);
  const shape = shapeOf?.(body) ?? terrainShapeOf?.(body);
  const observe = observeGroundEntries(body, isSolid, params);
  const wasGrounded = body.onGround;
  body.vel[1] -= params.gravity * dt;
  const largest = Math.max(...body.vel.map((v) => Math.abs(v * dt)));
  const substeps = Math.max(1, Math.ceil(largest / MAX_STEP));
  const h = dt / substeps;
  body.onGround = false;
  let landingSpeed = 0;
  // A body's moves, step-ups and ground probe within one step test mostly the same cells.
  const clear: ClearCells = params.clear ?? new Map();
  const ctx: MoveContext = {
    body,
    isSolid,
    stepHeight: params.stepHeight,
    grounded: false,
    weightless: params.gravity === 0,
    bodies: obstacles,
    shapeOf,
    terrainShapeOf,
    clear,
    slopes,
    vehicles,
    observe,
  };
  for (let i = 0; i < substeps; i++) {
    const downwardSpeed = -body.vel[1];
    const falling = downwardSpeed > 0;
    if (shape && falling && (wasGrounded || body.onGround) && shapeSupported(body, shape, slopes)) {
      // Resting on terrain: gravity's pull would only start a contact search back to here.
      body.vel[1] = 0;
      body.onGround = true;
    } else if (fallSubstep(ctx, h)) {
      landingSpeed = Math.max(landingSpeed, downwardSpeed);
    }
    // A landing can leave its cell in the horizontal part of this same substep.
    observe?.();
    ctx.grounded = params.braced === true || wasGrounded || body.onGround;
    walkSubstep(ctx, shape, body.vel[0] * h, body.vel[2] * h);
    observe?.();
  }
  return landingSpeed;
};

/** Moves a grounded actor horizontally in collision-bounded substeps without running gravity. */
export const stepBodyHorizontal = (
  body: Body,
  movement: { dx: number; dz: number; isSolid: SolidAt; params: PhysicsParams },
): void => {
  if (body.buried) {
    body.vel = [0, 0, 0];
    return;
  }
  const { dx, dz, isSolid, params } = movement;
  const observe = observeGroundEntries(body, isSolid, params);
  const { shapeOf, terrainShapeOf, slopes } = params;
  const vehicles = vehiclesFor(body, params);
  const shape = shapeOf?.(body) ?? terrainShapeOf?.(body);
  const largest = Math.max(Math.abs(dx), Math.abs(dz));
  const substeps = Math.max(1, Math.ceil(largest / MAX_STEP));
  for (let i = 0; i < substeps; i++) {
    const ctx: MoveContext = {
      body,
      isSolid,
      stepHeight: params.stepHeight,
      grounded: body.onGround,
      observe,
      bodies: params.obstacles ?? [],
      shapeOf,
      terrainShapeOf,
      slopes,
      vehicles,
    };
    walkSubstep(ctx, shape, dx / substeps, dz / substeps);
    observe?.();
  }
};

/** The collision one body of a pair meets: the vehicles it meets by its box, none for one whose shape meets cells. */
const ofBody = (body: Body, collision: CollisionContext): CollisionContext => ({
  ...collision,
  vehicles: vehiclesFor(body, collision),
});

const pushPairAlongAxis = ({
  first,
  second,
  axis,
  direction,
  push,
  collision,
}: {
  first: Body;
  second: Body;
  axis: Axis;
  direction: number;
  push: number;
  collision: CollisionContext;
}): readonly [number, number] => {
  const firstStart = first.pos[axis]!;
  const secondStart = second.pos[axis]!;
  moveAxis(first, axis, -direction * push, ofBody(first, collision));
  moveAxis(second, axis, direction * push, ofBody(second, collision));
  return [Math.abs(first.pos[axis]! - firstStart), Math.abs(second.pos[axis]! - secondStart)];
};

const separateOnOtherAxis = ({
  first,
  second,
  axis,
  overlapX,
  overlapZ,
  firstMoved,
  secondMoved,
  maxPushBlocks,
  collision,
}: {
  first: Body;
  second: Body;
  axis: Axis;
  overlapX: number;
  overlapZ: number;
  firstMoved: number;
  secondMoved: number;
  maxPushBlocks: number;
  collision: CollisionContext;
}): void => {
  const otherAxis: Axis = axis === 0 ? 2 : 0;
  const otherOverlap = otherAxis === 0 ? overlapX : overlapZ;
  if (otherOverlap <= 0) {
    return;
  }
  const otherComponent = second.pos[otherAxis]! - first.pos[otherAxis]!;
  const otherDirection = otherComponent === 0 ? 1 : Math.sign(otherComponent);
  const otherPush = Math.min(otherOverlap / 2, maxPushBlocks);
  const firstBudget = Math.max(0, maxPushBlocks - firstMoved);
  const secondBudget = Math.max(0, maxPushBlocks - secondMoved);
  if (firstBudget > 0) {
    moveAxis(first, otherAxis, -otherDirection * Math.min(otherPush, firstBudget), ofBody(first, collision));
  }
  if (secondBudget > 0) {
    moveAxis(second, otherAxis, otherDirection * Math.min(otherPush, secondBudget), ofBody(second, collision));
  }
};

interface PairContext extends CollisionContext {
  afterPush?: ((body: Body) => void) | undefined;
  /** Whether the pair overlaps by its shapes or only by its boxes; pushes always clip by shape. */
  meetShapes: boolean;
}

const separatePair = (first: Body, second: Body, maxPushBlocks: number, collision: PairContext): void => {
  if (first.buried || second.buried) {
    return;
  }
  if (!(collision.meetShapes ? bodiesOverlap(first, second, collision.shapeOf) : overlapsBody(first, second))) {
    return;
  }
  const deltaX = second.pos[0] - first.pos[0];
  const deltaZ = second.pos[2] - first.pos[2];
  const overlapX = first.halfWidth + second.halfWidth - Math.abs(deltaX);
  const overlapZ = (first.halfDepth ?? first.halfWidth) + (second.halfDepth ?? second.halfWidth) - Math.abs(deltaZ);
  if (overlapX <= 0 || overlapZ <= 0) {
    return;
  }
  const axis: Axis = overlapX <= overlapZ ? 0 : 2;
  const overlap = axis === 0 ? overlapX : overlapZ;
  const component = axis === 0 ? deltaX : deltaZ;
  const direction = component === 0 ? 1 : Math.sign(component);
  const push = Math.min(overlap / 2, maxPushBlocks);
  const [firstMoved, secondMoved] = pushPairAlongAxis({ first, second, axis, direction, push, collision });
  collision.afterPush?.(first);
  collision.afterPush?.(second);
  if (firstMoved < push - CONTACT_SKIN || secondMoved < push - CONTACT_SKIN) {
    separateOnOtherAxis({
      first,
      second,
      axis,
      overlapX,
      overlapZ,
      firstMoved,
      secondMoved,
      maxPushBlocks,
      collision,
    });
    collision.afterPush?.(first);
    collision.afterPush?.(second);
  }
};

interface Separation {
  afterPush?: ((body: Body) => void) | undefined;
  dt: number;
  isSolid: SolidAt;
  blockSize: number;
  obstacles?: readonly Body[];
  shapeOf?: ShapeOf | undefined;
  terrainShapeOf?: ShapeOf | undefined;
  /** The parked vehicles a push stops against, by box, for a body without an exact shape. */
  vehicles?: VehicleSolids | undefined;
}

/**
 * Pairwise horizontal separation, capped per push and clipped against terrain and supplied blockers. A pair
 * with a shaped body overlaps only where the shape meets the other's box, so the player can stand against a
 * fused-mass body's flesh. Slopes clip no push, since a push cannot step up one: a body pushed into a slope rises
 * onto it at its next step instead.
 */
export const separateBodyPair = ({
  first,
  second,
  dt,
  isSolid,
  blockSize,
  obstacles = [],
  shapeOf,
  terrainShapeOf,
  vehicles,
  afterPush,
}: Separation & { first: Body; second: Body }): void => {
  separatePair(first, second, dt / blockSize, {
    isSolid,
    bodies: obstacles,
    shapeOf,
    terrainShapeOf,
    vehicles,
    meetShapes: true,
    afterPush,
  });
};

/** Separates actors from each other by their boxes, the cheap test a crowd needs; pushes clip by shape. */
export const separateBodies = ({
  bodies,
  dt,
  isSolid,
  blockSize,
  obstacles = [],
  shapeOf,
  terrainShapeOf,
  vehicles,
  afterPush,
}: Separation & { bodies: readonly Body[] }): void => {
  const clear: ClearCells = new Map();
  const collision: PairContext = {
    isSolid,
    bodies: obstacles,
    shapeOf,
    terrainShapeOf,
    vehicles,
    meetShapes: false,
    afterPush,
    clear,
  };
  for (let i = 0; i < bodies.length; i++) {
    const first = bodies[i]!;
    for (let j = i + 1; j < bodies.length; j++) {
      const second = bodies[j]!;
      separatePair(first, second, dt / blockSize, collision);
    }
  }
};

/** True if the box at pos would overlap the given block (used to stop placing blocks inside the player). */
export const bodyOverlapsBlock = (body: Body, block: Vec3): boolean => overlapsBlock(body, block);

/** True if the box at pos would overlap any solid block (used to check room before the player stands up). */
export const bodyOverlapsTerrain = (body: Body, isSolid: SolidAt): boolean => overlapsTerrain(body, isSolid);

/** `bodyOverlapsTerrain` for a moved copy of `source`, skipping cells `clear` already found clear around `source`. */
export const copyOverlapsTerrain = (body: Body, isSolid: SolidAt, clear: ClearCells, source: Body): boolean =>
  overlapsTerrain(body, isSolid, clear, clear.get(source));
