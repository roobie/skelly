import type { Registry } from '../core/content.ts';
import type { ConvexPiece, ConvexSource } from '../core/convexQuery.ts';
import type { Vec3 } from '../core/coords.ts';
import { hullOf, type Point2, reachesInto } from '../core/passageClearance.ts';
import { type Body, bodyOverlapsTerrain, bodyOverlapsVehicles, vehicleBears } from '../core/physics.ts';
import { type RayAt, raycast, type SolidAt } from '../core/raycast.ts';
import { pickFromSeat, type SeatAim, type SeatedPick } from '../core/seatAim.ts';
import { underRemoval, type VehicleInstance, type VehicleInstances } from '../core/vehicleInstances.ts';
import { applyPose, boxCorners, type RigidPose } from '../core/vehiclePose.ts';
import { buildFramePose, livePartBoxes } from '../core/vehicleProjection.ts';
import {
  openingBlocked,
  openingStanding,
  type SeatOpening,
  type SeatRoute,
  seatOpenings,
  seatRoute,
  volumeCorners,
} from '../core/vehicleRoute.ts';
import { driverSeatOf, type SeatPlace, seatPlaceOf, seatsByFitting, type VehicleSeat } from '../core/vehicleSeat.ts';
import type { VehicleSolids } from '../core/vehicleSolids.ts';
import type { EntryRefusal, RouteRefusal } from './seatAdmission.ts';
import { shutPlaceHolds } from './vehiclePartAction.ts';

/** Why a body did or did not take a build's seat; one already seated takes no other seat without getting out. */
export type SitOutcome = 'seated' | 'noSeat' | 'alreadySeated' | EntryRefusal;
/**
 * An opening of the ways in of the seat the player occupies, as a press on it names it: the seat too, so that a press
 * aimed from one seat does nothing to another.
 */
export interface SeatDoorway {
  readonly vehicleId: number;
  readonly seat: string;
  readonly owner: string;
  readonly opening: string;
}
/** How a seat was left, or why not: the last is the session's own refusal of a player who cannot act. */
export type LeaveOutcome = 'left' | 'noSeat' | 'noRoom' | 'stillMoving' | RouteRefusal | { readonly refusal: string };
/** Why a seated body cannot move to another seat, reach aside. */
export type MoveRefusal = 'noSeat' | 'alreadySeated' | 'stillMoving' | 'inWork';
/** Why a seated body did or did not move to another seat. */
export type MoveOutcome = 'moved' | MoveRefusal;
/** Whether the door of a doorway began to open or shut, it has none, or why it was refused. */
export type DoorOutcome = 'operating' | 'noSeat' | 'noDoor' | 'doorMoving' | { readonly refusal: string };

export interface PlayerSeatOptions {
  readonly registry: Registry;
  readonly vehicles: VehicleInstances;
  readonly blockSize: number;
  /** How high a standing body's hips are above its feet, in metres. */
  readonly hipHeightMetres: number;
  /** How high a standing body's eyes are above its feet, in metres. */
  readonly standingEyeMetres: number;
  /** The terrain a standing body may not overlap, in blocks: with `vehicleBodies`, the rule the player's own steps move by. */
  readonly solid: SolidAt;
  /** The vehicle pieces a standing body may not overlap, as the player's own steps meet them. */
  readonly vehicleBodies: VehicleSolids;
  /** How a ray meets the pieces of every build but one, which a seat's own build is. */
  readonly vehicleRays: (exceptVehicleId: number) => RayAt;
  /** Whether a piece in metres overlaps a piece of any vehicle but the one named. */
  readonly otherBuildOverlaps: (piece: ConvexPiece, exceptVehicleId: number) => boolean;
  /** Whether the part is being opened or shut, which the part's own operation owner knows. */
  readonly operating: (vehicleId: number, fittingId: string) => boolean;
  /** Where each part of the build that is still swinging has reached. */
  readonly swingClocks: (vehicleId: number) => ReadonlyMap<string, number>;
  /** How far out from an opening a body may step to stand, in metres: the reach of an arm. */
  readonly stepMetres: number;
}

/** How far a step out of a build moves before looking again, in blocks: fine beside a body half a block wide. */
const STEP_OUT_BLOCKS = 0.25;

/** A rectangle on the ground, in blocks. */
interface Footprint {
  readonly min: Point2;
  readonly max: Point2;
}

/**
 * Each point, stepping out from `from` along the unit `direction` up to `limit` blocks, where a body's footprint is not
 * `covered`, in blocks. The walk is one run: once a point is clear, the first point that is not ends it, so a body never
 * steps over a part to the ground behind it. Later clear points are tried too, since the ground under the first may not
 * do.
 */
export function* clearOf(
  body: Body,
  { from, direction: [dx, , dz] }: { readonly from: Readonly<Vec3>; readonly direction: Readonly<Vec3> },
  covered: (footprint: Footprint) => boolean,
  limit: number,
): Generator<readonly [number, number]> {
  const halfDepth = body.halfDepth ?? body.halfWidth;
  let clear = false;
  for (let out = STEP_OUT_BLOCKS; out <= limit; out += STEP_OUT_BLOCKS) {
    const x = from[0] + dx * out;
    const z = from[2] + dz * out;
    if (!covered({ min: [x - body.halfWidth, z - halfDepth], max: [x + body.halfWidth, z + halfDepth] })) {
      clear = true;
      yield [x, z];
    } else if (clear) {
      return;
    }
  }
}

/** A build as a way out meets it, in blocks: what its convex pieces cover in plan, and how far they reach. */
interface Outline {
  /** Whether a footprint overlaps the plan outline of any piece; touching one does not. */
  readonly covered: (footprint: Footprint) => boolean;
  /** The height of the lowest vertex of any piece. */
  readonly lowest: number;
  /** How far along the level direction `outward` from `from` the farthest vertex is, and no less than zero. */
  readonly depthFrom: (from: Readonly<Vec3>, outward: Readonly<Vec3>) => number;
}

/** One piece's vertices in the world, three numbers each, with its plan hull once a footprint has come near it. */
interface PlanPiece {
  readonly points: Float64Array;
  readonly min: [number, number, number];
  readonly max: [number, number, number];
  hull?: readonly Point2[];
}

const planPiece = ({ vertices }: ConvexSource, frame: RigidPose, blockSize: number): PlanPiece => {
  const piece: PlanPiece = {
    points: new Float64Array(vertices.length * 3),
    min: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    max: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
  };
  let at = 0;
  for (const vertex of vertices) {
    const placed = applyPose(frame, vertex);
    for (let axis = 0; axis < 3; axis += 1) {
      const value = placed[axis]! / blockSize;
      piece.points[at] = value;
      at += 1;
      piece.min[axis] = Math.min(piece.min[axis]!, value);
      piece.max[axis] = Math.max(piece.max[axis]!, value);
    }
  }
  return piece;
};

const planHull = ({ points }: PlanPiece): Point2[] =>
  hullOf(Array.from({ length: points.length / 3 }, (_, at): Point2 => [points[at * 3]!, points[at * 3 + 2]!]));

/**
 * A hull is made only for a piece whose bounds a footprint reaches into: a build has thousands of pieces, and a way out
 * comes near few of them.
 */
const outlineOfPieces = (pieces: readonly PlanPiece[]): Outline => ({
  covered: (footprint) =>
    pieces.some((piece) => {
      const { min, max } = footprint;
      if (piece.max[0] <= min[0] || piece.min[0] >= max[0] || piece.max[2] <= min[1] || piece.min[2] >= max[1]) {
        return false;
      }
      piece.hull ??= planHull(piece);
      return reachesInto(piece.hull, footprint);
    }),
  lowest: pieces.reduce((low, { min }) => Math.min(low, min[1]), Number.POSITIVE_INFINITY),
  depthFrom: ([cx, , cz], [ox, , oz]) => {
    let depth = 0;
    for (const { points } of pieces) {
      for (let at = 0; at < points.length; at += 3) {
        depth = Math.max(depth, (points[at]! - cx) * ox + (points[at + 2]! - cz) * oz);
      }
    }
    return depth;
  },
});

/** Each spot stepping out from the route's opening by its sides, in blocks, as `build` leaves room. */
function* stepsOut(
  body: Body,
  route: SeatRoute,
  { covered, depthFrom }: Outline,
  { blockSize: s, stepMetres }: { readonly blockSize: number; readonly stepMetres: number },
): Generator<readonly [number, number]> {
  const centre = route.centre.map((value) => value / s) as Vec3;
  // A body emerges within a step of the opening's outer face, counted from the opening itself and not from where the
  // build ends, so a fitting that projects far past the opening is not stepped around. From an opening facing up or down
  // the body crosses the build to its edge before that step.
  const passage = route.passage.map((corner) => corner.map((v) => v / s) as Vec3);
  const sides = route.sides
    .map((side) => {
      const outwardOf = ([x, , z]: Readonly<Vec3>): number =>
        (x - centre[0]) * side.outward[0] + (z - centre[2]) * side.outward[2];
      const depth = route.overOrUnder ? depthFrom(centre, side.outward) : Math.max(0, ...passage.map(outwardOf));
      return { ...side, depth };
    })
    // The nearest edge first, where there is a choice.
    .sort((a, b) => a.depth - b.depth);
  for (const { outward, span, halfSpan, depth } of sides) {
    const limit = depth + 2 * Math.max(body.halfWidth, body.halfDepth ?? body.halfWidth) + stepMetres / s;
    // The middle of the opening first, then each way along it a step at a time, as far as the opening goes.
    for (let along = 0; along <= halfSpan / s; along += STEP_OUT_BLOCKS) {
      for (const offset of along === 0 ? [0] : [along, -along]) {
        const from: Vec3 = [centre[0] + span[0] * offset, 0, centre[2] + span[2] * offset];
        yield* clearOf(body, { from, direction: outward }, covered, limit);
      }
    }
  }
}

/** Answers to `work` by key, each worked out again only once `revision` has moved. */
const keptUntil = (revision: () => number) => {
  const answers = new Map<string, unknown>();
  let at = -1;
  return <T>(key: string, work: () => T): T => {
    if (revision() !== at) {
      answers.clear();
      at = revision();
    }
    if (!answers.has(key)) {
      answers.set(key, work());
    }
    return answers.get(key) as T;
  };
};

/**
 * Which seat the player occupies, and the body's place while it sits there. The seat holds the body inside its build,
 * so the body follows the build wherever it is carried and stands among no other bodies; its feet hang as far below the
 * seat's hips as a standing body's hips are above its feet, which puts its eye, its reach and what can hit it about
 * where a sitting body's are. The seat is the session's to save, so a load seats the player again.
 */
export class PlayerSeat {
  private readonly options: PlayerSeatOptions;
  private seat: VehicleSeat | undefined;
  /** The seat's place in the vehicle frame, read again whenever the build may have changed. */
  private place: { readonly at: SeatPlace; readonly revision: number } | undefined;
  /**
   * What has been worked out of the builds: `keep` where they stand, `keepBuilt` in a build's own frame, which a car
   * under way, carried at every step, does not change. The hint and the offer of a seat ask every frame, and each
   * answer costs a projection of a whole build.
   */
  private readonly keep = keptUntil(() => this.options.vehicles.revision);
  private readonly keepBuilt = keptUntil(() => this.options.vehicles.builtRevision);

  constructor(options: PlayerSeatOptions, restored: VehicleSeat | null = null) {
    this.options = options;
    this.seat = restored ?? undefined;
  }

  /** The seat the player occupies; undefined on foot. */
  get occupied(): VehicleSeat | undefined {
    return this.seat;
  }

  /** Where the occupied seat is in its build's frame, as the build stands; undefined on foot. */
  get occupiedPlace(): SeatPlace | undefined {
    return this.seat && this.placeOf(this.seat);
  }

  /** Build `vehicleId`'s driver's seat as it stands; undefined for a build with none, and for an unknown one. */
  driverSeat(vehicleId: number): SeatPlace | undefined {
    const { registry, vehicles } = this.options;
    return this.keepBuilt(`driver:${vehicleId}`, () => {
      const vehicle = vehicles.get(vehicleId);
      return vehicle && driverSeatOf(registry, vehicle);
    });
  }

  /** The seat each seat fitting and backrest of build `vehicleId` stands for; empty for an unknown build. */
  seatsByFitting(vehicleId: number): ReadonlyMap<string, string> {
    const { registry, vehicles } = this.options;
    return this.keepBuilt(`seats:${vehicleId}`, () => {
      const vehicle = vehicles.get(vehicleId);
      return vehicle ? seatsByFitting(registry, vehicle) : new Map<string, string>();
    });
  }

  /**
   * What a look from the occupied seat is on within `reachMetres`: another seat of the build, or an opening of the
   * occupied seat's ways in.
   */
  aimed(aim: SeatAim, reachMetres: number): (SeatedPick & { readonly vehicleId: number }) | undefined {
    const { seat } = this;
    const { vehicles, swingClocks } = this.options;
    const vehicle = seat && vehicles.get(seat.vehicleId);
    if (!(seat && vehicle)) {
      return undefined;
    }
    const { vehicleId } = seat;
    const picked = pickFromSeat({
      ...aim,
      parts: this.partsNow(vehicle, vehicleId, swingClocks(vehicleId)),
      seats: this.seatsByFitting(vehicleId),
      occupied: seat.fittingId,
      doorways: this.openingsOf(seat),
      reachMetres,
    });
    return picked && { vehicleId, ...picked };
  }

  /**
   * The parts that shut the doorway, none for a side open by design; whether any of them is still being worked, when a
   * press on it is refused; and whether its car is under way, when nobody gets out. Undefined for one the occupied seat
   * lacks.
   */
  doorway(
    at: SeatDoorway,
  ): { readonly closures: readonly string[]; readonly leafBusy: boolean; readonly vehicleMoving: boolean } | undefined {
    const found = this.openingAt(at);
    return typeof found === 'string'
      ? undefined
      : {
          closures: found.closures,
          leafBusy: this.leafMoving(at.vehicleId, found.closures),
          vehicleMoving: this.moving(at.vehicleId),
        };
  }

  /**
   * The points of the build's own frame that outline what a seated look is on, from the geometry the pick judges it by:
   * the corners of a doorway's clear volume and of the parts that shut it, or of the parts a seat is picked by. None for
   * what the occupied seat cannot be aimed at. The frame leaves where the build is drawn to whoever draws it.
   */
  outline(on: SeatDoorway | { readonly vehicleId: number; readonly fittingId: string }): readonly Readonly<Vec3>[] {
    const { seat } = this;
    const { vehicles, swingClocks } = this.options;
    const vehicle = seat && vehicles.get(seat.vehicleId);
    if (!(seat && vehicle && on.vehicleId === seat.vehicleId)) {
      return [];
    }
    const doorway = 'opening' in on ? this.openingAt(on) : undefined;
    if (typeof doorway === 'string') {
      return [];
    }
    const { vehicleId } = seat;
    const clocks = swingClocks(vehicleId);
    const key = 'opening' in on ? `${on.owner}:${on.opening}` : on.fittingId;
    return this.keptAtRest(clocks, `outline:${vehicleId}:${seat.fittingId}:${key}`, () => {
      const seats = this.seatsByFitting(vehicleId);
      const picked = new Set(
        doorway ? doorway.closures : [...seats].flatMap(([part, of]) => (of === key ? [part] : [])),
      );
      const parts = this.partsNow(vehicle, vehicleId, clocks);
      const boxes = [...picked].flatMap((id) => [...(parts.get(id)?.boxes ?? []), ...(parts.get(id)?.kit ?? [])]);
      return [...(doorway ? volumeCorners(doorway.volume) : []), ...boxes.flatMap(boxCorners)];
    });
  }

  /** Each part of the occupied build in its own frame, as it stands or swings by `clocks`. */
  private partsNow(vehicle: VehicleInstance, vehicleId: number, clocks: ReadonlyMap<string, number>) {
    const { registry } = this.options;
    return this.keptAtRest(clocks, `boxes:${vehicleId}`, () => livePartBoxes(registry, vehicle, clocks));
  }

  /**
   * `work`, kept until the build changes while nothing of it swings: a swinging part moves without the build changing,
   * so only a build at rest keeps its answers.
   */
  private keptAtRest<T>(clocks: ReadonlyMap<string, number>, key: string, work: () => T): T {
    return clocks.size === 0 ? this.keepBuilt(key, work) : work();
  }

  /** Seats the player in build `vehicleId`'s driver's seat and places `body` there, as the debug take does: no door. */
  sit(vehicleId: number, body: Body): SitOutcome {
    const seat = this.driverSeat(vehicleId);
    if (!seat) {
      return 'noSeat';
    }
    return underRemoval(this.options.vehicles.get(vehicleId), seat.fittingId)
      ? 'inWork'
      : this.seatAt({ vehicleId, fittingId: seat.fittingId }, seat, body);
  }

  /**
   * Seats the player from outside in seat `fittingId` of build `vehicleId` and places `body` there. A body gets in
   * through the route to the seat, so it is refused unless `entryRefusal` finds none.
   */
  enter(vehicleId: number, fittingId: string, body: Body): SitOutcome {
    if (this.seat) {
      return 'alreadySeated';
    }
    const { registry, vehicles } = this.options;
    const refusal = this.entryRefusal(vehicleId, fittingId, body);
    const vehicle = vehicles.get(vehicleId);
    const at = vehicle && seatPlaceOf(registry, vehicle, fittingId);
    return refusal ?? (at ? this.seatAt({ vehicleId, fittingId }, at, body) : 'noSeat');
  }

  /**
   * Why `body`, outside, cannot get into seat `fittingId` of build `vehicleId`, or undefined when it can: a way in is
   * open and clear, and the body stands on the side its outermost opening faces. That is judged from where a standing
   * body's eyes are, so that a hatch faces up to whoever stands beside or on it, whatever their stance. The answer
   * `enter` acts on.
   */
  entryRefusal(vehicleId: number, fittingId: string, body: Body): EntryRefusal | 'noSeat' | undefined {
    const vehicle = this.options.vehicles.get(vehicleId);
    if (underRemoval(vehicle, fittingId)) {
      return 'inWork';
    }
    // Nobody climbs into a car that is under way.
    if (this.moving(vehicleId)) {
      return 'stillMoving';
    }
    const ways = vehicle?.fittings.find(({ id }) => id === fittingId)?.wayIn ?? [];
    const { blockSize: s, standingEyeMetres } = this.options;
    const eye: Vec3 = [body.pos[0] * s, body.pos[1] * s + standingEyeMetres, body.pos[2] * s];
    const resting = ways.map((_, way) => this.restingRoute({ vehicleId, fittingId }, way));
    const facedAt = resting.findIndex(
      (each) =>
        typeof each !== 'string' &&
        eye.reduce((sum, value, axis) => sum + (value - each.centre[axis]!) * each.facing[axis]!, 0) > 0,
    );
    // With a choice of ways and the body outside none, no one door's state says anything about why.
    if (facedAt < 0 && ways.length > 1 && resting.some((each) => typeof each !== 'string')) {
      return 'wrongSide';
    }
    const route = this.routeTo({ vehicleId, fittingId }, Math.max(0, facedAt));
    if (typeof route === 'string') {
      return route;
    }
    return facedAt < 0 ? 'wrongSide' : undefined;
  }

  /**
   * The parts that working the doorway acts on together: its shut closures, or with all open every one, so that a
   * half-open pair never swaps. None while any leaf is still being worked or swinging, since a press between two leaves
   * coming to rest would turn one of them back.
   */
  doorParts(at: SeatDoorway): readonly string[] | 'noSeat' | 'noDoor' | 'doorMoving' {
    const found = this.openingAt(at);
    if (typeof found === 'string') {
      return found;
    }
    if (this.leafMoving(at.vehicleId, found.closures)) {
      return 'doorMoving';
    }
    const { fittings } = this.options.vehicles.get(at.vehicleId)!;
    const shut = found.closures.filter((closure) => fittings.find(({ id }) => id === closure)?.open !== true);
    const parts = shut.length > 0 ? shut : found.closures;
    return parts.length > 0 ? parts : 'noDoor';
  }

  /**
   * Stands `body` in free ground beside the seat's build, through the way the doorway belongs to, and ends the seat. It
   * is refused while that way is not open and clear, and while no such ground can be reached through it, so a body never
   * gets out into a wall or by a side of the build no opening faces.
   */
  leave(body: Body, doorway: SeatDoorway): Extract<LeaveOutcome, string> {
    const found = this.openingAt(doorway);
    if (found === 'noSeat') {
      return found;
    }
    const seat = this.seat!;
    if (this.moving(seat.vehicleId)) {
      return 'stillMoving';
    }
    if (found === 'noDoor') {
      return found;
    }
    const route = this.routeTo(seat, found.way);
    if (typeof route === 'string') {
      return route === 'noSeat' ? 'noDoor' : route;
    }
    const spot = this.exitSpot(body, seat, this.placeOf(seat)!, route);
    if (!spot) {
      return 'noRoom';
    }
    body.pos[0] = spot[0];
    body.pos[1] = spot[1];
    body.pos[2] = spot[2];
    body.vel[0] = 0;
    body.vel[1] = 0;
    body.vel[2] = 0;
    body.onGround = false;
    this.end();
    return 'left';
  }

  /**
   * Why the seated body cannot move from seat `from` of build `vehicleId`, which it must still occupy, to seat `to` of
   * the same build, or undefined when it can. Reach is its caller's to judge. Only the driver's seat is held while the
   * build moves, so a passenger in reach of it can get back to the brake.
   */
  moveRefusal(vehicleId: number, from: string, to: string): MoveRefusal | undefined {
    const { seat } = this;
    const at = seat && this.placeOf(seat);
    const { registry, vehicles } = this.options;
    const vehicle = vehicles.get(vehicleId);
    if (!(at && vehicle && seat?.vehicleId === vehicleId && seat.fittingId === from)) {
      return 'noSeat';
    }
    if (to === from) {
      return 'alreadySeated';
    }
    if (!seatPlaceOf(registry, vehicle, to)) {
      return 'noSeat';
    }
    if (underRemoval(vehicle, to)) {
      return 'inWork';
    }
    return this.driverSeat(vehicleId)?.fittingId === from && this.moving(vehicleId) ? 'stillMoving' : undefined;
  }

  /** Moves the seated body from seat `from` to seat `to` of its build and places `body` there, if not refused. */
  move(vehicleId: number, from: string, to: string, body: Body): MoveOutcome {
    const refusal = this.moveRefusal(vehicleId, from, to);
    if (refusal !== undefined) {
      return refusal;
    }
    const at = seatPlaceOf(this.options.registry, this.options.vehicles.get(vehicleId)!, to)!;
    this.seatAt({ vehicleId, fittingId: to }, at, body);
    return 'moved';
  }

  /**
   * Places `body` on its seat where the build now is; true while seated. A seat whose build ended or lost the seat
   * lets the body go where it is.
   */
  follow(body: Body): boolean {
    const { seat } = this;
    const at = seat && this.placeOf(seat);
    if (!(seat && at)) {
      this.end();
      return false;
    }
    const [x, y, z] = this.hipsInWorld(seat, at);
    const { blockSize, hipHeightMetres } = this.options;
    body.pos[0] = x / blockSize;
    body.pos[1] = (y - hipHeightMetres) / blockSize;
    body.pos[2] = z / blockSize;
    body.vel[0] = 0;
    body.vel[1] = 0;
    body.vel[2] = 0;
    body.onGround = true;
    return true;
  }

  /** The seat as a save keeps it. */
  snapshotState(): VehicleSeat | null {
    return this.seat ? { ...this.seat } : null;
  }

  /** Ends the seat without moving the body: a new character starts on foot. */
  end(): void {
    this.seat = undefined;
    this.place = undefined;
  }

  private seatAt(seat: VehicleSeat, at: SeatPlace, body: Body): SitOutcome {
    this.seat = seat;
    this.place = { at, revision: this.options.vehicles.builtRevision };
    this.follow(body);
    return 'seated';
  }

  /**
   * The route between the seat and the outside when it can be passed now, or why not: the seat is gone, the build has
   * no whole way in to it, or one of its openings, taken from the outside in, is being opened or shut, is shut or is
   * blocked. One answer serves the way in and the way out, so they cannot disagree.
   */
  private routeTo(seat: VehicleSeat, way: number): SeatRoute | RouteRefusal | 'noSeat' {
    const { vehicleId, fittingId } = seat;
    const { registry, vehicles, blockSize, solid, otherBuildOverlaps, swingClocks } = this.options;
    const clocks = swingClocks(vehicleId);
    // A swinging part moves without the build changing, so only a build at rest keeps its answers. Where the build
    // stands counts in them, so `keptAtRest`, which holds through a move, would not do.
    const atRest = <T>(key: string, work: () => T): T => (clocks.size === 0 ? this.keep(key, work) : work());
    const resting = this.restingRoute(seat, way);
    if (typeof resting === 'string') {
      return resting;
    }
    // Which parts close the way in does not turn on where they are, so a swinging door is answered for without
    // projecting the build again on every frame of its swing.
    if (this.leafMoving(vehicleId, resting.openings[0]!.closures)) {
      return 'doorMoving';
    }
    const route =
      clocks.size === 0 ? resting : seatRoute(registry, vehicles, blockSize, { vehicleId, fittingId, way, clocks });
    if (typeof route === 'string') {
      return route;
    }
    for (const [at, { volume, closures }] of route.openings.entries()) {
      if (this.leafMoving(vehicleId, closures)) {
        return 'doorMoving';
      }
      const { fittings } = vehicles.get(vehicleId)!;
      if (closures.some((closure) => fittings.find(({ id }) => id === closure)?.open !== true)) {
        return 'doorShut';
      }
      const standing = atRest(`opening:${vehicleId}:${fittingId}:${way}:${at}`, () =>
        openingStanding(registry, vehicles, blockSize, { vehicleId, volume, clocks }),
      );
      if (openingBlocked(standing, { vehicleId, solid, otherBuildOverlaps })) {
        return 'blocked';
      }
    }
    return route;
  }

  private restingRoute({ vehicleId, fittingId }: VehicleSeat, way: number) {
    const { registry, vehicles, blockSize } = this.options;
    return this.keep(`route:${vehicleId}:${fittingId}:${way}`, () =>
      seatRoute(registry, vehicles, blockSize, { vehicleId, fittingId, way }),
    );
  }

  /** The openings of the seat's ways in that its build has, in the vehicle frame. */
  private openingsOf({ vehicleId, fittingId }: VehicleSeat): readonly SeatOpening[] {
    const { registry, vehicles } = this.options;
    return this.keepBuilt(`doorways:${vehicleId}:${fittingId}`, () =>
      seatOpenings(registry, vehicles.get(vehicleId)!, fittingId),
    );
  }

  /** The opening a press named, if the player still sits where it was named from and that seat still has it. */
  private openingAt({ vehicleId, seat, owner, opening }: SeatDoorway): SeatOpening | 'noSeat' | 'noDoor' {
    const occupied = this.seat;
    if (!(occupied && occupied.vehicleId === vehicleId && occupied.fittingId === seat && this.placeOf(occupied))) {
      return 'noSeat';
    }
    return this.openingsOf(occupied).find((each) => each.owner === owner && each.opening === opening) ?? 'noDoor';
  }

  /** Whether any of the parts is still being opened or shut. */
  private leafMoving(vehicleId: number, closures: readonly string[]): boolean {
    return closures.some((closure) => this.options.operating(vehicleId, closure));
  }

  /**
   * The mark stays until the build rests, however slowly it rolls or while its driver holds the brake, so nobody
   * leaves a car that can still roll away from them.
   */
  private moving(vehicleId: number): boolean {
    return this.options.vehicles.carried(vehicleId)?.moving === true;
  }

  private placeOf(seat: VehicleSeat): SeatPlace | undefined {
    const { registry, vehicles } = this.options;
    if (this.place?.revision !== vehicles.builtRevision) {
      const vehicle = vehicles.get(seat.vehicleId);
      const at = vehicle && seatPlaceOf(registry, vehicle, seat.fittingId);
      this.place = at && { at, revision: vehicles.builtRevision };
    }
    return this.place?.at;
  }

  /** The seat's hips in world metres, where its build is. */
  private hipsInWorld(seat: VehicleSeat, at: SeatPlace): Readonly<Vec3> {
    const { vehicles, blockSize } = this.options;
    return applyPose(buildFramePose(vehicles, blockSize, seat.vehicleId), at.hips);
  }

  /**
   * The first spot, stepping out through `route`'s opening from its middle and then from points along it, where a
   * standing body clears the build's plan, overlaps no terrain and no convex piece, has ground other than the build
   * within a block under its feet, and is seen from the seat's hips past nothing but the build. It goes no farther out
   * than a step can reach, and never out by another side of the build. Of such spots, the first clear of where the
   * route's parts shut wins; with none, the first of all, since a way out never closes over a door. Feet in blocks.
   */
  private exitSpot(body: Body, seat: VehicleSeat, at: SeatPlace, route: SeatRoute): Vec3 | undefined {
    const { blockSize: s, hipHeightMetres, solid, vehicleBodies, vehicleRays, stepMetres } = this.options;
    const hips = this.hipsInWorld(seat, at).map((value) => value / s) as Vec3;
    const build = this.outlineOf(seat.vehicleId);
    const lowest = Math.min(hips[1], build.lowest);
    const hipHeight = hipHeightMetres / s;
    const butThisBuild = vehicleRays(seat.vehicleId);
    const notThisBuild: RayAt = (x, y, z) => solid(x, y, z) || butThisBuild(x, y, z);
    const seen = (to: Vec3): boolean => {
      const ray: Vec3 = [to[0] - hips[0], to[1] - hips[1], to[2] - hips[2]];
      const length = Math.hypot(...ray);
      return raycast(hips, ray.map((value) => value / length) as Vec3, length, notThisBuild) === undefined;
    };
    // A body gets out onto the ground, never onto the build; where it may stand is where its own steps would take it.
    const standing = (x: number, y: number, z: number): boolean => {
      const feet = { ...body, pos: [x, y, z] as Vec3 };
      const below = { ...body, pos: [x, y - 1, z] as Vec3 };
      return (
        !(bodyOverlapsTerrain(feet, solid) || bodyOverlapsVehicles(feet, vehicleBodies)) &&
        (bodyOverlapsTerrain(below, solid) || vehicleBears(feet, vehicleBodies, { drop: 1, except: seat.vehicleId }))
      );
    };
    /** The highest footing at `x`, `z` from the seat's height down to a block under the build. */
    const footing = ([x, z]: readonly [number, number]): Vec3 | undefined => {
      for (let y = Math.ceil(hips[1]); y >= Math.floor(lowest) - 1; y--) {
        if (standing(x, y, z) && seen([x, y + hipHeight, z])) {
          return [x, y, z];
        }
      }
      return undefined;
    };
    const { registry, vehicles } = this.options;
    const shutting = route.openings
      .flatMap(({ closures }) => closures)
      .map((fittingId) => shutPlaceHolds(registry, vehicles, s, { vehicleId: seat.vehicleId, fittingId }));
    let inTheWay: Vec3 | undefined;
    for (const step of stepsOut(body, route, build, { blockSize: s, stepMetres })) {
      const spot = footing(step);
      if (spot) {
        if (!shutting.some((holds) => holds({ ...body, pos: spot }))) {
          return spot;
        }
        inTheWay ??= spot;
      }
    }
    return inTheWay;
  }

  private outlineOf(vehicleId: number): Outline {
    const { registry, vehicles, blockSize: s } = this.options;
    const frame = buildFramePose(vehicles, s, vehicleId);
    return outlineOfPieces(
      [...livePartBoxes(registry, vehicles.get(vehicleId)!, new Map()).values()]
        .flatMap((part) => part.pieces)
        .map((piece) => planPiece(piece, frame, s)),
    );
  }
}
