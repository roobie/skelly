/**
 * Why a vehicle can't be started. The press, and the prompt at the wheel, both show this answer, so neither offers what
 * the other refuses (`packages/deadvox/INTERFACE.md`, "Action admission").
 */
import type { Registry } from './content.ts';
import { batteriesOf, energyHeld, startMicrojoules } from './vehicleBattery.ts';
import { carModelOf } from './vehicleCarModel.ts';
import { drivesAWheel } from './vehicleDriveline.ts';
import { engineOf, fuelHeld, tanksFor } from './vehicleFuel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';

/** A core message key (`packages/engine/src/core/coreText.ts`, `CORE_MESSAGE_SLOTS`). */
export type StarterRefusal =
  | 'noWheels'
  | 'noEngine'
  | 'noDrive'
  | 'noBattery'
  | 'flatBattery'
  | 'noFuelTank'
  | 'outOfFuel';

/** Each build's answer, read once as the wheel asks every frame; a changed build is another instance. */
const completeDrives = new WeakMap<VehicleInstance, boolean>();

const drives = (registry: Registry, vehicle: VehicleInstance): boolean => {
  let complete = completeDrives.get(vehicle);
  if (complete === undefined) {
    complete = drivesAWheel(carModelOf(registry, vehicle).wheels.map(({ leg }) => leg));
    completeDrives.set(vehicle, complete);
  }
  return complete;
};

/** Whether anything fitted rolls, a wheel or a track. A build with nothing that does would drop on its belly. */
export const hasWheels = (registry: Registry, vehicle: VehicleInstance): boolean =>
  vehicle.fittings.some(({ item }) => {
    const capabilities = registry.items.get(item.type)?.vehicle?.capabilities;
    return capabilities?.includes('wheel') || capabilities?.includes('track');
  });

/**
 * The first thing missing, or nothing. Charge and fuel are asked only of a build with an engine, which says what a
 * start takes and what it burns.
 */
export const starterRefusal = (registry: Registry, vehicle: VehicleInstance): StarterRefusal | undefined => {
  if (!hasWheels(registry, vehicle)) {
    return 'noWheels';
  }
  const engine = engineOf(registry, vehicle);
  if (!engine) {
    return 'noEngine';
  }
  if (!drives(registry, vehicle)) {
    return 'noDrive';
  }
  const batteries = batteriesOf(registry, vehicle);
  if (batteries.length === 0) {
    return 'noBattery';
  }
  if (energyHeld(registry, batteries) < startMicrojoules(engine)) {
    return 'flatBattery';
  }
  const tanks = tanksFor(registry, vehicle, engine.fuel);
  if (tanks.length === 0) {
    return 'noFuelTank';
  }
  return fuelHeld(tanks, engine.fuel) > 0 ? undefined : 'outOfFuel';
};
