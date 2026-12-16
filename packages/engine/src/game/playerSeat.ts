import type { Registry } from '../core/content.ts';
import type { Vec3 } from '../core/coords.ts';
import { type Body, bodyOverlapsTerrain, bodyOverlapsVehicles } from '../core/physics.ts';
import { type BoxSolids, type RayAt, raycast, type SolidAt } from '../core/raycast.ts';
import type { VehicleInstances } from '../core/vehicleInstances.ts';
import { applyPose } from '../core/vehiclePose.ts';
import { buildFramePose, projectBuild } from '../core/vehicleProjection.ts';
import { driverSeatOf, type SeatPlace, seatDoorOf, seatPlaceOf, type VehicleSeat } from '../core/vehicleSeat.ts';

/** Why a body did or did not take a build's seat; one already seated takes no other seat without getting out. */
export type SitOutcome = 'seated' | 'noSeat' | 'doorShut' | 'alreadySeated';
/** Why a seated body did or did not get out. */
export type LeaveOutcome = 'left' | 'noRoom' | 'doorShut';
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
  readonly vehicleBodies: BoxSolids;
  /** How a ray meets the pieces of every build but one, which a seat's own build is. */
  readonly vehicleRays: (exceptVehicleId: number) => RayAt;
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
 * Each point, stepping out from `from` along `direction`, where a body's footprint clears every box, in blocks, until a
 * step has passed every box's far corner by the body's width. The cells a standing build blocks round its boxes out to
 * whole blocks, so the first clear point can still be inside them and later ones are tried too.
 */
function* clearOf(
  body: Body,
  from: Readonly<Vec3>,
  [dx, , dz]: Readonly<Vec3>,
  boxes: readonly Box[],
): Generator<readonly [number, number]> {
  const length = Math.hypot(dx, dz);
  const farthest =
    Math.max(
      ...boxes.flatMap(({ min, max }) =>
        [min[0], max[0]].flatMap((x) => [min[2], max[2]].map((z) => Math.hypot(x - from[0], z - from[2]))),
      ),
    ) +
    2 * Math.max(body.halfWidth, body.halfDepth ?? body.halfWidth);
  for (let out = STEP_OUT_BLOCKS; out <= farthest; out += STEP_OUT_BLOCKS) {
    const x = from[0] + (dx / length) * out;
    const z = from[2] + (dz / length) * out;
    if (boxes.every((box) => besideBox(body, x, z, box))) {
      yield [x, z];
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
   * Seats the player from outside in seat `fittingId` of build `vehicleId` and places `body` there. A body gets in by
   * the door by the seat, so it is refused while that door is shut.
   */
  enter(vehicleId: number, fittingId: string, body: Body): SitOutcome {
    if (this.seat) {
      return 'alreadySeated';
    }
    const { registry, vehicles } = this.options;
    const vehicle = vehicles.get(vehicleId);
    const at = vehicle && seatPlaceOf(registry, vehicle, fittingId);
    if (!at) {
      return 'noSeat';
    }
    const seat = { vehicleId, fittingId };
    return this.doorShut(seat) ? 'doorShut' : this.seatAt(seat, at, body);
  }

  /**
   * Stands `body` in free ground beside the seat's build, on the seat's side first, and ends the seat. A body gets out
   * by the door by the seat, so it is refused while that door is shut, and while no such ground can be reached from the
   * seat, so a body never gets out into a wall.
   */
  leave(body: Body): LeaveOutcome {
    const { seat } = this;
    const at = seat && this.placeOf(seat);
    if (!(seat && at)) {
      this.end();
      return 'left';
    }
    if (this.doorShut(seat)) {
      return 'doorShut';
    }
    const spot = this.exitSpot(body, seat, at);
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

  /** The seat has a door and it is not open; a seat with none is reached without one. */
  private doorShut({ vehicleId, fittingId }: VehicleSeat): boolean {
    const vehicle = this.options.vehicles.get(vehicleId);
    const door = vehicle && seatDoorOf(this.options.registry, vehicle, fittingId);
    return door !== undefined && vehicle?.fittings.find(({ id }) => id === door)?.open !== true;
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
   * The first spot, stepping out from the seat to the seat's side, then the far side, then ahead and behind, where a
   * standing body clears the build, overlaps nothing solid, has ground other than the build within a block under its
   * feet, and is seen from the seat's hips past nothing but the build. Feet in blocks.
   */
  private exitSpot(body: Body, seat: VehicleSeat, at: SeatPlace): Vec3 | undefined {
    const { registry, vehicles, blockSize: s, hipHeightMetres, solid, vehicleBodies, vehicleRays } = this.options;
    const frame = buildFramePose(vehicles, s, seat.vehicleId);
    const hips = this.hipsInWorld(seat, at).map((value) => value / s) as Vec3;
    const boxes = projectBuild(registry, vehicles, s, seat.vehicleId).flatMap(({ boxes: parts }) =>
      parts.map(({ min, max }): Box => ({ min: min.map((v) => v / s) as Vec3, max: max.map((v) => v / s) as Vec3 })),
    );
    const r = frame.rotation;
    const side = at.hips[0] >= 0 ? 1 : -1;
    const across: Vec3 = [r[0] * side, 0, r[6] * side];
    const ahead: Vec3 = [r[2], 0, r[8]];
    const directions = [across, [-across[0], 0, -across[2]], ahead, [-ahead[0], 0, -ahead[2]]] as Vec3[];
    const lowest = Math.min(hips[1], ...boxes.map(({ min }) => min[1]));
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
        (bodyOverlapsTerrain(below, solid) || bodyOverlapsVehicles(below, vehicleBodies, seat.vehicleId))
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
    for (const direction of directions) {
      for (const step of clearOf(body, hips, direction, boxes)) {
        const spot = footing(step);
        if (spot) {
          return spot;
        }
      }
    }
    return undefined;
  }
}
