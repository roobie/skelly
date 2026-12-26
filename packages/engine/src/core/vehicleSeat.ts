import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { PlacedFitting } from './vehicleBlueprint.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { applyPose, fittingPoses } from './vehiclePose.ts';
import { placedFittings, savedClock } from './vehicleProjection.ts';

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
 * The seat each fitting of a build stands for when aimed at: a seat for itself, and a backrest, which is a fitting that
 * rests only on one seat, for that seat. Other fittings have no entry.
 */
export const seatsByFitting = (registry: Registry, vehicle: VehicleInstance): ReadonlyMap<string, string> => {
  const placed = placedFittings(registry, vehicle);
  const seats = new Set(seatsIn(placed).map(({ id }) => id));
  return new Map(
    placed.flatMap(({ id, supportedBy }): [string, string][] => {
      if (seats.has(id)) {
        return [[id, id]];
      }
      const [under, ...others] = supportedBy;
      return under !== undefined && others.length === 0 && seats.has(under) ? [[id, under]] : [];
    }),
  );
};

/**
 * The driver's seat: the seat nearest a steering control, as the steering wheel makes a seat the driver's. A build with
 * none seats its driver in the frontmost seat; one with no seat has no driver's seat.
 */
export const driverSeatAmong = (placed: readonly PlacedFitting[]): PlacedFitting | undefined => {
  const controls = placed.filter(({ capabilities }) => capabilities.includes('steering_control'));
  const reach = (candidate: PlacedFitting): number =>
    controls.length > 0
      ? Math.min(...controls.map(({ centreOfMass }) => distance(candidate.centreOfMass, centreOfMass)))
      : -candidate.centreOfMass[2];
  return seatsIn(placed).reduce<PlacedFitting | undefined>(
    (best, next) => (best && reach(best) <= reach(next) ? best : next),
    undefined,
  );
};

export const driverSeatOf = (registry: Registry, vehicle: VehicleInstance): SeatPlace | undefined => {
  const { placed, placeOf } = seatingOf(registry, vehicle);
  const seat = driverSeatAmong(placed);
  return seat && placeOf(seat);
};

/** The seat fitted as `fittingId`, or undefined when the build has no seat there. */
export const seatPlaceOf = (registry: Registry, vehicle: VehicleInstance, fittingId: string): SeatPlace | undefined => {
  const { placed, placeOf } = seatingOf(registry, vehicle);
  const seat = seatsIn(placed).find(({ id }) => id === fittingId);
  return seat && placeOf(seat);
};
