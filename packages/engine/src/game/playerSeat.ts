import type { Registry } from '../core/content.ts';
import type { ConvexPiece } from '../core/convexQuery.ts';
import type { Vec3 } from '../core/coords.ts';
import { hullOf, type Point2, reachesInto } from '../core/passageClearance.ts';
import { type Body, bodyOverlapsTerrain, bodyOverlapsVehicles, vehicleBears } from '../core/physics.ts';
import { type RayAt, raycast, type SolidAt } from '../core/raycast.ts';
import { underRemoval, type VehicleInstances } from '../core/vehicleInstances.ts';
import { applyPose, type RigidPose } from '../core/vehiclePose.ts';
import { buildFramePose, livePartBoxes } from '../core/vehicleProjection.ts';
import { openingBlocked, openingStanding, type SeatRoute, seatRoute } from '../core/vehicleRoute.ts';
import { driverSeatOf, type SeatPlace, seatPlaceOf, type VehicleSeat } from '../core/vehicleSeat.ts';
import type { VehicleSolids } from '../core/vehicleSolids.ts';
import type { EntryRefusal, RouteRefusal } from './seatAdmission.ts';

/** Why a body did or did not take a build's seat; one already seated takes no other seat without getting out. */
export type SitOutcome = 'seated' | 'noSeat' | 'alreadySeated' | EntryRefusal;
/** Why a seated body did or did not get out. */
export type LeaveOutcome = 'left' | 'noRoom' | 'stillMoving' | RouteRefusal;
/** Why a seated body cannot move to another seat, reach aside. */
export type MoveRefusal = 'noSeat' | 'alreadySeated' | 'stillMoving' | 'inWork';
/** Why a seated body did or did not move to another seat. */
export type MoveOutcome = 'moved' | MoveRefusal;
/** Whether the door by a seat began to open or shut, the seat has none, or why it was refused. */
export type DoorOutcome = 'operating' | 'noDoor' | { readonly refusal: string };

export interface PlayerSeatOptions {
  readonly registry: Registry;
  readonly vehicles: VehicleInstances;
  readonly blockSize: number;
  /** How high a standing body's hips are above its feet, in metres. */
  readonly hipHeightMetres: number;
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
  /** Whether the shut part would swing open now, which the same owner judges. */
  readonly opens: (vehicleId: number, fittingId: string) => boolean;
  /** Where each part of the build that is still swinging has reached. */
  readonly swingClocks: (vehicleId: number) => ReadonlyMap<string, number>;
  /** How far out from an opening a body may step to stand, in metres: the reach of an arm. */
  readonly stepMetres: number;
}

/**
 * A build is really moving when the occupied seat has travelled more than this far, start to end, in the last
 * `TRAVEL_SIM_SECONDS`. Neither its pose's own `moving` mark nor its speed would do: the mark stays while a driver holds
 * a brake at a standstill, and a car trembling on its side or roof has speed and goes nowhere.
 */
const TRAVEL_METRES = 0.5;
const TRAVEL_SIM_SECONDS = 0.5;
/** Absorbs the rounding of step times, so the oldest step of the span stays in it. */
const TIME_SLACK_SIM_SECONDS = 1e-6;

/** How far a step out of a build moves before looking again, in blocks: fine beside a body half a block wide. */
const STEP_OUT_BLOCKS = 0.25;

/**
 * What getting out by the way to seat `fittingId` comes to: the spot to stand on, in blocks, or why not. It is `usable`
 * when it is the way to use: it can be passed now, or will once its doors have swung.
 */
interface WayOut {
  readonly fittingId: string;
  readonly usable: boolean;
  readonly outcome: Vec3 | Exclude<LeaveOutcome, 'left'>;
}

/** A body box's horizontal footprint at `x`, `z` clears the plan outline, in blocks; touching it is clear. */
const besidePlan = (body: Body, x: number, z: number, plan: readonly Point2[]): boolean => {
  const halfDepth = body.halfDepth ?? body.halfWidth;
  return !reachesInto(plan, { min: [x - body.halfWidth, z - halfDepth], max: [x + body.halfWidth, z + halfDepth] });
};

/**
 * Each point, stepping out from `from` along the unit `direction` up to `limit` blocks, where a body's footprint clears
 * every plan outline, in blocks. The walk is one run: once a point is clear, the first point that is not ends it, so a
 * body never steps over a part to the ground behind it. Later clear points are tried too, since the ground under the
 * first may not do.
 */
export function* clearOf(
  body: Body,
  { from, direction: [dx, , dz] }: { readonly from: Readonly<Vec3>; readonly direction: Readonly<Vec3> },
  plans: readonly (readonly Point2[])[],
  limit: number,
): Generator<readonly [number, number]> {
  let clear = false;
  for (let out = STEP_OUT_BLOCKS; out <= limit; out += STEP_OUT_BLOCKS) {
    const x = from[0] + dx * out;
    const z = from[2] + dz * out;
    if (plans.every((plan) => besidePlan(body, x, z, plan))) {
      clear = true;
      yield [x, z];
    } else if (clear) {
      return;
    }
  }
}

/** A build as a way out meets it, in blocks: each convex piece's plan outline, and every vertex of them. */
interface Outline {
  readonly plans: readonly (readonly Point2[])[];
  readonly vertices: readonly Readonly<Vec3>[];
}

/** Each spot stepping out from the route's opening by its sides, in blocks, as `build` leaves room. */
function* stepsOut(
  body: Body,
  route: SeatRoute,
  { plans, vertices }: Outline,
  { blockSize: s, stepMetres }: { readonly blockSize: number; readonly stepMetres: number },
): Generator<readonly [number, number]> {
  const centre = route.centre.map((value) => value / s) as Vec3;
  // A body emerges within a step of the opening's outer face, counted from the opening itself and not from where the
  // build ends, so a fitting that projects far past the opening is not stepped around. From an opening facing up or down
  // the body crosses the build to its edge before that step.
  const faces = route.overOrUnder ? vertices : route.passage.map((corner) => corner.map((v) => v / s) as Vec3);
  const sides = route.sides
    .map((side) => {
      const outwardOf = ([x, , z]: Readonly<Vec3>): number =>
        (x - centre[0]) * side.outward[0] + (z - centre[2]) * side.outward[2];
      return { ...side, depth: Math.max(0, ...faces.map(outwardOf)) };
    })
    // The nearest edge first, where there is a choice.
    .sort((a, b) => a.depth - b.depth);
  for (const { outward, span, halfSpan, depth } of sides) {
    const limit = depth + 2 * Math.max(body.halfWidth, body.halfDepth ?? body.halfWidth) + stepMetres / s;
    // The middle of the opening first, then each way along it a step at a time, as far as the opening goes.
    for (let along = 0; along <= halfSpan / s; along += STEP_OUT_BLOCKS) {
      for (const offset of along === 0 ? [0] : [along, -along]) {
        const from: Vec3 = [centre[0] + span[0] * offset, 0, centre[2] + span[2] * offset];
        yield* clearOf(body, { from, direction: outward }, plans, limit);
      }
    }
  }
}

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
   * What has been worked out of the builds as they stand at `revision`. The hint and the offer of a seat ask every
   * frame, and each answer costs a projection of a whole build.
   */
  private readonly kept = new Map<string, unknown>();
  private keptRevision = -1;
  /**
   * Where the occupied build was at each physics step of the travel span, oldest first. It is the build's own poses, so
   * changing seats neither reads as travel nor forgets it. A save is refused while a build moves, so none is saved.
   */
  private travel:
    | { readonly vehicleId: number; readonly poses: { atSimSeconds: number; pose: RigidPose }[] }
    | undefined;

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
    return this.keep(`driver:${vehicleId}`, () => {
      const vehicle = vehicles.get(vehicleId);
      return vehicle && driverSeatOf(registry, vehicle);
    });
  }

  /** `work`'s answer, worked out again only once a build has changed. */
  private keep<T>(key: string, work: () => T): T {
    const { revision } = this.options.vehicles;
    if (this.keptRevision !== revision) {
      this.kept.clear();
      this.keptRevision = revision;
    }
    if (!this.kept.has(key)) {
      this.kept.set(key, work());
    }
    return this.kept.get(key) as T;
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
   * Why `body`, outside, cannot get into seat `fittingId` of build `vehicleId` through the route to it, or undefined
   * when it can: the route is open and clear, and the body stands on the side the route leaves by. The answer `enter`
   * acts on.
   */
  entryRefusal(vehicleId: number, fittingId: string, body: Body): EntryRefusal | 'noSeat' | undefined {
    if (underRemoval(this.options.vehicles.get(vehicleId), fittingId)) {
      return 'inWork';
    }
    const route = this.routeTo({ vehicleId, fittingId });
    if (typeof route === 'string') {
      return route;
    }
    const s = this.options.blockSize;
    const outside =
      (body.pos[0] * s - route.centre[0]) * route.outward[0] + (body.pos[2] * s - route.centre[2]) * route.outward[2];
    return outside > 0 ? undefined : 'wrongSide';
  }

  /**
   * The parts a seated body's door gesture acts on together, on the way `leave` would take: the shut closures of the
   * opening nearest the seat that is not open, or with all open those of the outermost. None where that way has no door
   * or is not whole.
   */
  doorParts(body: Body): readonly string[] {
    const { seat } = this;
    const at = seat && this.placeOf(seat);
    if (!(seat && at)) {
      return [];
    }
    const { registry, vehicles, blockSize } = this.options;
    const { fittingId } = this.wayOut(body, seat, at);
    const route = seatRoute(registry, vehicles, blockSize, { vehicleId: seat.vehicleId, fittingId });
    if (typeof route === 'string') {
      return [];
    }
    const { fittings } = vehicles.get(seat.vehicleId)!;
    const open = (closure: string): boolean => fittings.find(({ id }) => id === closure)?.open === true;
    const doored = route.openings.filter(({ closures }) => closures.length > 0);
    const shut = doored.findLast(({ closures }) => !closures.every(open));
    return shut ? shut.closures.filter((closure) => !open(closure)) : (doored[0]?.closures ?? []);
  }

  /**
   * Stands `body` in free ground beside the seat's build, through the openings of the way out, and ends the seat. It is
   * refused while that way is not open and clear, and while no such ground can be reached through it, so a body never
   * gets out into a wall or by a side of the build no opening faces.
   */
  leave(body: Body): LeaveOutcome {
    const { seat } = this;
    const at = seat && this.placeOf(seat);
    if (!(seat && at)) {
      this.end();
      return 'left';
    }
    if (this.travelling(seat, at)) {
      return 'stillMoving';
    }
    const { outcome } = this.wayOut(body, seat, at);
    if (typeof outcome === 'string') {
      return outcome;
    }
    body.pos[0] = outcome[0];
    body.pos[1] = outcome[1];
    body.pos[2] = outcome[2];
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
    return this.driverSeat(vehicleId)?.fittingId === from && this.travelling(seat, at) ? 'stillMoving' : undefined;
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

  /** Records where the occupied build is at this physics step, at sim second `time`. */
  trackTravel(time: number): void {
    const { seat } = this;
    const { vehicles, blockSize } = this.options;
    if (!(seat && vehicles.get(seat.vehicleId))) {
      this.forgetTravel();
      return;
    }
    if (this.travel?.vehicleId !== seat.vehicleId) {
      this.travel = { vehicleId: seat.vehicleId, poses: [] };
    }
    const { poses } = this.travel;
    poses.push({ atSimSeconds: time, pose: buildFramePose(vehicles, blockSize, seat.vehicleId) });
    while (poses[0]!.atSimSeconds < time - TRAVEL_SIM_SECONDS - TIME_SLACK_SIM_SECONDS) {
      poses.shift();
    }
  }

  /** Forgets where the build has been, as when something other than driving puts it down somewhere else. */
  forgetTravel(): void {
    this.travel = undefined;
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
    this.forgetTravel();
  }

  private seatAt(seat: VehicleSeat, at: SeatPlace, body: Body): SitOutcome {
    this.seat = seat;
    this.place = { at, revision: this.options.vehicles.revision };
    this.follow(body);
    return 'seated';
  }

  /**
   * The route between the seat and the outside when it can be passed now, or why not: the seat is gone, the build has
   * no whole way in to it, or one of its openings, taken from the outside in, is being opened or shut, is shut or is
   * blocked. One answer serves the way in and the way out, so they cannot disagree.
   */
  private routeTo({ vehicleId, fittingId }: VehicleSeat): SeatRoute | RouteRefusal | 'noSeat' {
    const { registry, vehicles, blockSize, solid, otherBuildOverlaps, operating, swingClocks } = this.options;
    const clocks = swingClocks(vehicleId);
    // A swinging part moves without the build changing, so only a build at rest keeps its answers.
    const atRest = <T>(key: string, work: () => T): T => (clocks.size === 0 ? this.keep(key, work) : work());
    const moving = (closures: readonly string[]): boolean => closures.some((closure) => operating(vehicleId, closure));
    const resting = this.keep(`route:${vehicleId}:${fittingId}`, () =>
      seatRoute(registry, vehicles, blockSize, { vehicleId, fittingId }),
    );
    if (typeof resting === 'string') {
      return resting;
    }
    // Which parts close the way in does not turn on where they are, so a swinging door is answered for without
    // projecting the build again on every frame of its swing.
    if (moving(resting.openings[0]!.closures)) {
      return 'doorMoving';
    }
    const route =
      clocks.size === 0 ? resting : seatRoute(registry, vehicles, blockSize, { vehicleId, fittingId, clocks });
    if (typeof route === 'string') {
      return route;
    }
    for (const [at, { volume, closures }] of route.openings.entries()) {
      if (moving(closures)) {
        return 'doorMoving';
      }
      const { fittings } = vehicles.get(vehicleId)!;
      if (closures.some((closure) => fittings.find(({ id }) => id === closure)?.open !== true)) {
        return 'doorShut';
      }
      const standing = atRest(`opening:${vehicleId}:${fittingId}:${at}`, () =>
        openingStanding(registry, vehicles, blockSize, { vehicleId, volume, clocks }),
      );
      if (openingBlocked(standing, { vehicleId, solid, otherBuildOverlaps })) {
        return 'blocked';
      }
    }
    return route;
  }

  /**
   * The way a seated body gets out by: the seat's own while it can be used, otherwise the nearest other door of the
   * cab that can. With none, the seat's own, whose reason the body is told.
   */
  private wayOut(body: Body, seat: VehicleSeat, at: SeatPlace): WayOut {
    const own = this.tryWay(body, seat, at, seat.fittingId);
    if (own.usable) {
      return own;
    }
    for (const fittingId of this.otherCabWays(seat, at)) {
      const way = this.tryWay(body, seat, at, fittingId);
      if (way.usable) {
        return way;
      }
    }
    return own;
  }

  /**
   * The other seats of the cab whose ways in are whole, nearest the occupied seat first: a way belongs to the cab when
   * the part that holds its outermost opening holds the driver's too, which a roof hatch and a rear ramp do not share.
   */
  private otherCabWays(seat: VehicleSeat, at: SeatPlace): readonly string[] {
    const { registry, vehicles, blockSize } = this.options;
    const { vehicleId } = seat;
    const { fittings } = vehicles.get(vehicleId)!;
    const cab = fittings.find(({ id }) => id === seat.fittingId)!.wayIn?.[0]?.owner;
    const hips = this.hipsInWorld(seat, at);
    return fittings
      .filter(({ id, wayIn }) => cab !== undefined && id !== seat.fittingId && wayIn?.[0]?.owner === cab)
      .flatMap(({ id }) => {
        const route = seatRoute(registry, vehicles, blockSize, { vehicleId, fittingId: id });
        return typeof route === 'string'
          ? []
          : [{ id, away: Math.hypot(...hips.map((value, axis) => route.centre[axis]! - value)) }];
      })
      .sort((a, b) => a.away - b.away)
      .map(({ id }) => id);
  }

  /** What getting out by the way to seat `fittingId` of the occupied build comes to. */
  private tryWay(body: Body, seat: VehicleSeat, at: SeatPlace, fittingId: string): WayOut {
    const way = { vehicleId: seat.vehicleId, fittingId };
    const route = this.routeTo(way);
    if (typeof route === 'string') {
      // A door that is only shut, or still swinging, is waited for and never a reason to go elsewhere.
      const usable = route === 'doorMoving' || (route === 'doorShut' && this.wouldOpen(way));
      return { fittingId, usable, outcome: route === 'noSeat' ? 'noDoor' : route };
    }
    const spot = this.exitSpot(body, seat, at, route);
    return { fittingId, usable: spot !== undefined, outcome: spot ?? 'noRoom' };
  }

  /** Whether every part still shutting the way to a seat would swing open now. */
  private wouldOpen({ vehicleId, fittingId }: VehicleSeat): boolean {
    const { registry, vehicles, blockSize, operating, opens } = this.options;
    const route = seatRoute(registry, vehicles, blockSize, { vehicleId, fittingId });
    const { fittings } = vehicles.get(vehicleId)!;
    return (
      typeof route !== 'string' &&
      route.openings
        .flatMap(({ closures }) => closures)
        .every(
          (closure) =>
            fittings.find(({ id }) => id === closure)?.open === true ||
            operating(vehicleId, closure) ||
            opens(vehicleId, closure),
        )
    );
  }

  /** Whether the build has really moved `seat`, by the travel rule. */
  private travelling(seat: VehicleSeat, at: SeatPlace): boolean {
    const travel = this.travel?.vehicleId === seat.vehicleId ? this.travel.poses : [];
    const [from, to] = [travel[0], travel.at(-1)];
    if (!(from && to)) {
      return false;
    }
    const start = applyPose(from.pose, at.hips);
    return Math.hypot(...applyPose(to.pose, at.hips).map((value, axis) => value - start[axis]!)) > TRAVEL_METRES;
  }

  private placeOf(seat: VehicleSeat): SeatPlace | undefined {
    const { registry, vehicles } = this.options;
    if (this.place?.revision !== vehicles.revision) {
      const vehicle = vehicles.get(seat.vehicleId);
      const at = vehicle && seatPlaceOf(registry, vehicle, seat.fittingId);
      this.place = at && { at, revision: vehicles.revision };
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
   * than a step can reach, and never out by another side of the build. Feet in blocks.
   */
  private exitSpot(body: Body, seat: VehicleSeat, at: SeatPlace, route: SeatRoute): Vec3 | undefined {
    const { blockSize: s, hipHeightMetres, solid, vehicleBodies, vehicleRays, stepMetres } = this.options;
    const hips = this.hipsInWorld(seat, at).map((value) => value / s) as Vec3;
    const build = this.outlineOf(seat.vehicleId);
    const lowest = build.vertices.reduce((low, vertex) => Math.min(low, vertex[1]), hips[1]);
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
    for (const step of stepsOut(body, route, build, { blockSize: s, stepMetres })) {
      const spot = footing(step);
      if (spot) {
        return spot;
      }
    }
    return undefined;
  }

  private outlineOf(vehicleId: number): Outline {
    const { registry, vehicles, blockSize: s } = this.options;
    const frame = buildFramePose(vehicles, s, vehicleId);
    const pieces = [...livePartBoxes(registry, vehicles.get(vehicleId)!, new Map()).values()]
      .flatMap((part) => part.pieces)
      .map(({ vertices }) => vertices.map((vertex) => applyPose(frame, vertex).map((v) => v / s) as Vec3));
    return {
      plans: pieces.map((vertices) => hullOf(vertices.map(([x, , z]): Point2 => [x, z]))),
      vertices: pieces.flat(),
    };
  }
}
