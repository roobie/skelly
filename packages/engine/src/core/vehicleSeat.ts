import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { PlacedFitting } from './vehicleBlueprint.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { placedFittings } from './vehicleProjection.ts';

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

/** The seat part's own model says where hips rest on it, so a build places its occupant by fitting a seat. */
const placeOf = (seat: PlacedFitting): SeatPlace => ({
  fittingId: seat.id,
  hips: seat.datums.hips ?? seat.centreOfMass,
});

const seatsIn = (placed: readonly PlacedFitting[]): readonly PlacedFitting[] =>
  placed.filter(({ capabilities }) => capabilities.includes('seat'));

/**
 * The driver's seat: the seat nearest a steering control, as the steering wheel makes a seat the driver's. A build with
 * none seats its driver in the frontmost seat; one with no seat has no driver's seat.
 */
export const driverSeatOf = (registry: Registry, vehicle: VehicleInstance): SeatPlace | undefined => {
  const placed = placedFittings(registry, vehicle);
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

/** The seat fitted as `fittingId`, or undefined when the build has no seat there. */
export const seatPlaceOf = (registry: Registry, vehicle: VehicleInstance, fittingId: string): SeatPlace | undefined => {
  const seat = seatsIn(placedFittings(registry, vehicle)).find(({ id }) => id === fittingId);
  return seat && placeOf(seat);
};
