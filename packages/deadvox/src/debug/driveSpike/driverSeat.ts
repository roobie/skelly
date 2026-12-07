import type { Registry } from '@skelly/engine/content';
import { type PlacedFitting, placedFittings, type VehicleInstance } from '@skelly/engine/vehicles';
import type { FigureSeat } from '@skelly/presentation/debug';
import { Quaternion, Vector3 } from 'three';
import type { Placement } from './poseTrail.ts';

type Vec3 = readonly [number, number, number];

/** The vehicle frame faces +z while a figure and a camera face −z, so what sits in a seat turns half a turn about up. */
export const FACING_FORWARD = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Where the driver's hips rest, in the vehicle frame: on the seat nearest a steering control, as the steering wheel
 * makes a seat the driver's. A build with none seats its driver in the frontmost seat. The seat part's own model says
 * where hips rest on it, so a build places its driver by fitting a seat and never by an offset of its own.
 */
export const driverHipsOf = (registry: Registry, vehicle: VehicleInstance): Vec3 | undefined => {
  const placed = placedFittings(registry, vehicle);
  const controls = placed.filter(({ capabilities }) => capabilities.includes('steering_control'));
  const reach = (candidate: PlacedFitting): number =>
    controls.length > 0
      ? Math.min(...controls.map(({ centreOfMass }) => distance(candidate.centreOfMass, centreOfMass)))
      : -candidate.centreOfMass[2];
  const seat = placed
    .filter(({ capabilities }) => capabilities.includes('seat'))
    .reduce<PlacedFitting | undefined>((best, next) => (best && reach(best) <= reach(next) ? best : next), undefined);
  return seat && (seat.datums.hips ?? seat.centreOfMass);
};

/** The seat that holds hips resting at `hips` in the vehicle frame, for a car drawn at `car`: it faces where the car does. */
export const driverSeatAt = (hips: Vec3, car: Placement): FigureSeat => ({
  hipsMetres: new Vector3(...hips).applyQuaternion(car.rotation).add(car.position).toArray(),
  rotation: car.rotation.clone().multiply(FACING_FORWARD).toArray() as [number, number, number, number],
});
