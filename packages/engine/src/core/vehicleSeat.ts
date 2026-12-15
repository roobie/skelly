import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { PlacedFitting } from './vehicleBlueprint.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { applyPose, boundsOf, boxCorners, fittingPoses } from './vehiclePose.ts';
import { placedFittings, savedClock, shutPartBoxes } from './vehicleProjection.ts';

/** A seat a body occupies: a stored build and the fitting it sits on. */
export interface VehicleSeat {
  readonly vehicleId: number;
  readonly fittingId: string;
}

/** A build's seat fitting and where hips rest on it, in the vehicle frame. */
export interface SeatPlace {
  readonly fittingId: string;
  readonly hips: Readonly<Vec3>;
}

const distance = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * A build's fittings, and where hips rest on a seat of it. The seat part's own model says where, so a build places its
 * occupant by fitting a seat; the seat stands as it is saved, so a seat slid forward carries its occupant with it.
 */
const seatingOf = (
  registry: Registry,
  vehicle: VehicleInstance,
): { readonly placed: readonly PlacedFitting[]; readonly placeOf: (seat: PlacedFitting) => SeatPlace } => {
  const placed = placedFittings(registry, vehicle);
  const poses = fittingPoses(
    placed.map(({ id, supportedBy, motion }, index) => ({
      id,
      supportedBy,
      motion,
      clock: savedClock(vehicle.fittings[index]!),
    })),
  );
  return {
    placed,
    placeOf: (seat) => ({
      fittingId: seat.id,
      hips: applyPose(poses.get(seat.id)!, seat.datums.hips ?? seat.centreOfMass),
    }),
  };
};

const seatsIn = (placed: readonly PlacedFitting[]): readonly PlacedFitting[] =>
  placed.filter(({ capabilities }) => capabilities.includes('seat'));

/**
 * The driver's seat: the seat nearest a steering control, as the steering wheel makes a seat the driver's. A build with
 * none seats its driver in the frontmost seat; one with no seat has no driver's seat.
 */
export const driverSeatOf = (registry: Registry, vehicle: VehicleInstance): SeatPlace | undefined => {
  const { placed, placeOf } = seatingOf(registry, vehicle);
  const controls = placed.filter(({ capabilities }) => capabilities.includes('steering_control'));
  const reach = (candidate: PlacedFitting): number =>
    controls.length > 0
      ? Math.min(...controls.map(({ centreOfMass }) => distance(candidate.centreOfMass, centreOfMass)))
      : -candidate.centreOfMass[2];
  const seat = seatsIn(placed).reduce<PlacedFitting | undefined>(
    (best, next) => (best && reach(best) <= reach(next) ? best : next),
    undefined,
  );
  return seat && placeOf(seat);
};

/** The footprint of an opening shut, in the vehicle frame, and the way a body passes through it. */
export interface OpeningShape {
  readonly bounds: ModelBox;
  readonly middle: Readonly<Vec3>;
  /** The axis the footprint is thinnest along. */
  readonly thin: 0 | 1 | 2;
  /** The horizontal axis a body crosses it by: its thin axis for a panel, the build's width for a hatch in the roof. */
  readonly through: 0 | 2;
}

/** The shape of an opening's shut boxes, or undefined when it has none. */
export const openingShapeOf = (boxes: readonly ModelBox[]): OpeningShape | undefined => {
  if (boxes.length === 0) {
    return undefined;
  }
  const bounds = boundsOf(boxes.flatMap(boxCorners));
  const length = (axis: number): number => bounds.max[axis]! - bounds.min[axis]!;
  const thin = ([1, 2] as const).reduce<0 | 1 | 2>((best, axis) => (length(axis) < length(best) ? axis : best), 0);
  return {
    bounds,
    middle: [0, 1, 2].map((axis) => (bounds.min[axis]! + bounds.max[axis]!) / 2) as unknown as Vec3,
    thin,
    through: thin === 2 ? 2 : 0,
  };
};

/** The share of a seat's length a panel must stand along for the seat to be its own: a door beside another seat is not. */
const SEAT_SHARE = 1 / 4;

/**
 * Whether an opening serves a seat: a hatch stands within a seat's length of the seat's own footprint, and a panel
 * stands on the side of the build the seat does not lie across from, along a real share of the seat's length. Another
 * door of the build, on the far side or beside another seat, is not this seat's.
 */
const servesSeat = (
  { bounds, middle, thin, through }: OpeningShape,
  { hips, footprint }: { readonly hips: Readonly<Vec3>; readonly footprint: ModelBox },
): boolean => {
  if (thin === 1) {
    const gap = Math.hypot(
      ...[0, 2].map((axis) =>
        Math.max(0, bounds.min[axis]! - footprint.max[axis]!, footprint.min[axis]! - bounds.max[axis]!),
      ),
    );
    return gap <= Math.max(footprint.max[0] - footprint.min[0], footprint.max[2] - footprint.min[2]);
  }
  const along = through === 0 ? 2 : 0;
  const shared =
    Math.min(bounds.max[along]!, footprint.max[along]!) - Math.max(bounds.min[along]!, footprint.min[along]!);
  return hips[through] * middle[through] >= 0 && shared >= SEAT_SHARE * (footprint.max[along]! - footprint.min[along]!);
};

const entryOpeners = (registry: Registry, placed: readonly PlacedFitting[]): readonly PlacedFitting[] =>
  placed.filter(({ part }) => {
    const role = registry.items.get(part)?.vehicle;
    return role?.opening !== undefined && role.capabilities.includes('entry');
  });

/** Whether any way in of the build opens: a build with none is open to its seats, and every other seat needs its own. */
export const hasOpeningWayIn = (registry: Registry, vehicle: VehicleInstance): boolean =>
  entryOpeners(registry, placedFittings(registry, vehicle)).length > 0;

/**
 * The door a seat's occupant gets in and out by: the `entry` part that opens, has a footprint and serves the seat,
 * nearest where its hips rest as built. That is the driver's door for the driver's seat and a hatch over a seat with
 * none, and never a seat that tips, a bonnet or a door of the far side, and the same door however the seat is slid.
 * Undefined when the seat has no such opening, however many other ways in the build has.
 */
export const seatDoorOf = (registry: Registry, vehicle: VehicleInstance, seatFittingId: string): string | undefined => {
  const placed = placedFittings(registry, vehicle);
  const seat = seatsIn(placed).find(({ id }) => id === seatFittingId);
  if (!seat) {
    return undefined;
  }
  const hips = seat.datums.hips ?? seat.centreOfMass;
  const shut = shutPartBoxes(registry, vehicle);
  const footprint = boundsOf(seat.collision.flatMap(boxCorners));
  const serving = entryOpeners(registry, placed).filter(({ id }) => {
    const shape = openingShapeOf(shut.get(id) ?? []);
    return shape !== undefined && servesSeat(shape, { hips, footprint });
  });
  return serving.reduce<PlacedFitting | undefined>(
    (best, next) => (best && distance(best.centreOfMass, hips) <= distance(next.centreOfMass, hips) ? best : next),
    undefined,
  )?.id;
};

/**
 * The column beside a seat that a body leaves a build with no opening by, in the vehicle frame: from the seat's outer
 * face to the build's outer limit on the side the seat lies on, over the seat's own length and from its hips up to the
 * build's top. What stands there decides whether the side is open at all. Undefined for a seat the build lacks.
 */
export const openSideOf = (
  registry: Registry,
  vehicle: VehicleInstance,
  seatFittingId: string,
): { readonly column: ModelBox; readonly side: 1 | -1 } | undefined => {
  const placed = placedFittings(registry, vehicle);
  const seat = seatsIn(placed).find(({ id }) => id === seatFittingId);
  if (!seat) {
    return undefined;
  }
  const hips = seat.datums.hips ?? seat.centreOfMass;
  const footprint = boundsOf(seat.collision.flatMap(boxCorners));
  const hull = boundsOf([...shutPartBoxes(registry, vehicle).values()].flat().flatMap(boxCorners));
  const side = hips[0] < 0 ? -1 : 1;
  const [from, to] = side > 0 ? [footprint.max[0]!, hull.max[0]!] : [hull.min[0]!, footprint.min[0]!];
  return {
    side,
    column: { min: [from, hips[1], footprint.min[2]!], max: [to, hull.max[1]!, footprint.max[2]!] },
  };
};

/** The seat fitted as `fittingId`, or undefined when the build has no seat there. */
export const seatPlaceOf = (registry: Registry, vehicle: VehicleInstance, fittingId: string): SeatPlace | undefined => {
  const { placed, placeOf } = seatingOf(registry, vehicle);
  const seat = seatsIn(placed).find(({ id }) => id === fittingId);
  return seat && placeOf(seat);
};
