import type { Registry } from '../core/content.ts';
import type { Vec3 } from '../core/coords.ts';
import { type Body, bodyOverlapsTerrain } from '../core/physics.ts';
import { raycast, type SolidAt } from '../core/raycast.ts';
import type { VehicleInstances } from '../core/vehicleInstances.ts';
import { applyPose, boxCorners } from '../core/vehiclePose.ts';
import { blockingBoxes, buildFramePose, projectBuild } from '../core/vehicleProjection.ts';
import { openingBlocked, type SeatRoute, seatRoute } from '../core/vehicleRoute.ts';
import { driverSeatOf, type SeatPlace, seatPlaceOf, type VehicleSeat } from '../core/vehicleSeat.ts';
import type { EntryRefusal, RouteRefusal } from './seatAdmission.ts';

/** Why a body did or did not take a build's seat; one already seated takes no other seat without getting out. */
export type SitOutcome = 'seated' | 'noSeat' | 'alreadySeated' | EntryRefusal;
/** Why a seated body did or did not get out. */
export type LeaveOutcome = 'left' | 'noRoom' | RouteRefusal;
/** Whether the door by a seat began to open or shut, the seat has none, or why it was refused. */
export type DoorOutcome = 'operating' | 'noDoor' | { readonly refusal: string };

export interface PlayerSeatOptions {
  readonly registry: Registry;
  readonly vehicles: VehicleInstances;
  readonly blockSize: number;
  /** How high a standing body's hips are above its feet, in metres. */
  readonly hipHeightMetres: number;
  /** What a standing body may not overlap, in blocks: the rule the player's own steps move by. */
  readonly solid: SolidAt;
  /** What stands between a seat and a spot beside its build, in blocks: anything solid but the build itself. */
  readonly solidExceptVehicle: (vehicleId: number, x: number, y: number, z: number) => boolean;
  /** Whether the part is being opened or shut, which the part's own operation owner knows. */
  readonly operating: (vehicleId: number, fittingId: string) => boolean;
  /** Where each part of the build that is still swinging has reached. */
  readonly swingClocks: (vehicleId: number) => ReadonlyMap<string, number>;
  /** How far out from an opening a body may step to stand, in metres: the reach of an arm. */
  readonly stepMetres: number;
}

/** How far a step out of a build moves before looking again, in blocks: fine beside a body half a block wide. */
const STEP_OUT_BLOCKS = 0.25;

interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** A body box's horizontal footprint at `x`, `z` clears `box`, in blocks. */
const besideBox = (body: Body, x: number, z: number, box: Box): boolean => {
  const halfDepth = body.halfDepth ?? body.halfWidth;
  return (
    x + body.halfWidth <= box.min[0] ||
    x - body.halfWidth >= box.max[0] ||
    z + halfDepth <= box.min[2] ||
    z - halfDepth >= box.max[2]
  );
};

/**
 * Each point, stepping out from `from` along the unit `direction` up to `limit` blocks, where a body's footprint clears
 * every box, in blocks. The walk is one run: once a point is clear, the first point that is not ends it, so a body never
 * steps over a box to the ground behind it. The cells a standing build blocks round its boxes out to whole blocks, so
 * the first clear point can still be inside them and later ones are tried too.
 */
export function* clearOf(
  body: Body,
  { from, direction: [dx, , dz] }: { readonly from: Readonly<Vec3>; readonly direction: Readonly<Vec3> },
  boxes: readonly Box[],
  limit: number,
): Generator<readonly [number, number]> {
  let clear = false;
  for (let out = STEP_OUT_BLOCKS; out <= limit; out += STEP_OUT_BLOCKS) {
    const x = from[0] + dx * out;
    const z = from[2] + dz * out;
    if (boxes.every((box) => besideBox(body, x, z, box))) {
      clear = true;
      yield [x, z];
    } else if (clear) {
      return;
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

  constructor(options: PlayerSeatOptions, restored: VehicleSeat | null = null) {
    this.options = options;
    this.seat = restored ?? undefined;
  }

  /** The seat the player occupies; undefined on foot. */
  get occupied(): VehicleSeat | undefined {
    return this.seat;
  }

  /** Seats the player in build `vehicleId`'s driver's seat and places `body` there, as the debug take does: no door. */
  sit(vehicleId: number, body: Body): SitOutcome {
    const { registry, vehicles } = this.options;
    const vehicle = vehicles.get(vehicleId);
    const seat = vehicle && driverSeatOf(registry, vehicle);
    if (!seat) {
      return 'noSeat';
    }
    return this.seatAt({ vehicleId, fittingId: seat.fittingId }, seat, body);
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
   * The parts a seated body's door gesture acts on together: the shut closures of the opening nearest the seat that is
   * not open, or with all open those of the outermost. None where the way in has no door or is not whole.
   */
  doorParts(): readonly string[] {
    const { seat } = this;
    if (!seat) {
      return [];
    }
    const { registry, vehicles, blockSize } = this.options;
    const route = seatRoute(registry, vehicles, blockSize, seat);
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
   * Stands `body` in free ground beside the seat's build, through the openings of the route from the seat, and ends the
   * seat. A body gets out where it got in, so it is refused while that way is not open and clear, and while no such
   * ground can be reached through it, so a body never gets out into a wall or by another side of the build.
   */
  leave(body: Body): LeaveOutcome {
    const { seat } = this;
    const at = seat && this.placeOf(seat);
    if (!(seat && at)) {
      this.end();
      return 'left';
    }
    const route = this.routeTo(seat);
    if (typeof route === 'string') {
      return route === 'noSeat' ? 'noDoor' : route;
    }
    const spot = this.exitSpot(body, seat, at, route);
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
    const { registry, vehicles, blockSize, solidExceptVehicle, operating, swingClocks } = this.options;
    const clocks = swingClocks(vehicleId);
    const route = seatRoute(registry, vehicles, blockSize, { vehicleId, fittingId, clocks });
    if (typeof route === 'string') {
      return route;
    }
    for (const { volume, closures } of route.openings) {
      if (closures.some((closure) => operating(vehicleId, closure))) {
        return 'doorMoving';
      }
      const { fittings } = vehicles.get(vehicleId)!;
      if (closures.some((closure) => fittings.find(({ id }) => id === closure)?.open !== true)) {
        return 'doorShut';
      }
      if (openingBlocked(registry, vehicles, blockSize, { vehicleId, volume, clocks, solidExceptVehicle })) {
        return 'blocked';
      }
    }
    return route;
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
   * standing body clears the build, overlaps nothing solid, has ground other than the build within a block under its
   * feet, and is seen from the seat's hips past nothing but the build. It goes no farther out than a step can reach,
   * and never out by another side of the build. Feet in blocks.
   */
  private exitSpot(body: Body, seat: VehicleSeat, at: SeatPlace, route: SeatRoute): Vec3 | undefined {
    const { registry, vehicles, blockSize: s, hipHeightMetres, solid, solidExceptVehicle, stepMetres } = this.options;
    const hips = this.hipsInWorld(seat, at).map((value) => value / s) as Vec3;
    const boxes = projectBuild(registry, vehicles, s, seat.vehicleId)
      .flatMap(blockingBoxes)
      .map(({ min, max }): Box => ({ min: min.map((v) => v / s) as Vec3, max: max.map((v) => v / s) as Vec3 }));
    const lowest = Math.min(hips[1], ...boxes.map(({ min }) => min[1]));
    const hipHeight = hipHeightMetres / s;
    const notThisBuild = (x: number, y: number, z: number): boolean => solidExceptVehicle(seat.vehicleId, x, y, z);
    const seen = (to: Vec3): boolean => {
      const ray: Vec3 = [to[0] - hips[0], to[1] - hips[1], to[2] - hips[2]];
      const length = Math.hypot(...ray);
      return raycast(hips, ray.map((value) => value / length) as Vec3, length, notThisBuild) === undefined;
    };
    // A body clear of the build may still be over the whole blocks its cells round out to; it gets out onto the ground,
    // never onto the build.
    const standing = (x: number, y: number, z: number): boolean =>
      !bodyOverlapsTerrain({ ...body, pos: [x, y, z] }, solid) &&
      bodyOverlapsTerrain({ ...body, pos: [x, y - 1, z] }, notThisBuild);
    /** The highest footing at `x`, `z` from the seat's height down to a block under the build. */
    const footing = ([x, z]: readonly [number, number]): Vec3 | undefined => {
      for (let y = Math.ceil(hips[1]); y >= Math.floor(lowest) - 1; y--) {
        if (standing(x, y, z) && seen([x, y + hipHeight, z])) {
          return [x, y, z];
        }
      }
      return undefined;
    };
    const centre = route.centre.map((value) => value / s) as Vec3;
    // A body emerges within a step of the opening's outer face, counted from the opening itself and not from where the
    // build ends, so a fitting that projects far past the opening is not stepped around. A hatch is in the roof, so
    // the body crosses the roof to the build's edge before that step.
    const outwardOf = ([x, , z]: Readonly<Vec3>): number =>
      (x - centre[0]) * route.outward[0] + (z - centre[2]) * route.outward[2];
    const faces = route.openings[0]?.hatch
      ? boxes.flatMap(boxCorners)
      : boxCorners(route.passage).map((corner) => corner.map((v) => v / s) as Vec3);
    const depth = Math.max(0, ...faces.map(outwardOf));
    const limit = depth + 2 * Math.max(body.halfWidth, body.halfDepth ?? body.halfWidth) + stepMetres / s;
    const halfSpan = route.halfSpan / s;
    // The middle of the opening first, then each way along it a step at a time, as far as the opening goes.
    for (let along = 0; along <= halfSpan; along += STEP_OUT_BLOCKS) {
      for (const offset of along === 0 ? [0] : [along, -along]) {
        const from: Vec3 = [centre[0] + route.span[0] * offset, 0, centre[2] + route.span[2] * offset];
        for (const step of clearOf(body, { from, direction: route.outward }, boxes, limit)) {
          const spot = footing(step);
          if (spot) {
            return spot;
          }
        }
      }
    }
    return undefined;
  }
}
