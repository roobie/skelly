/**
 * Why a vehicle can't be started. The press, and the prompt at the wheel, both show this answer, so neither offers what
 * the other refuses (`packages/deadvox/INTERFACE.md`, "Action admission").
 */
import type { Registry } from './content.ts';
import { batteriesOf, energyHeld, startMicrojoules } from './vehicleBattery.ts';
import { engineOf, fuelHeld, tanksFor } from './vehicleFuel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';

/** A core message key (`packages/engine/src/core/coreText.ts`, `CORE_MESSAGE_SLOTS`). */
export type StarterRefusal = 'noEngine' | 'noBattery' | 'flatBattery' | 'noFuelTank' | 'outOfFuel';

/** Whether anything fitted rolls, a wheel or a track. A build with nothing that does would drop on its belly. */
export const hasWheels = (registry: Registry, vehicle: VehicleInstance): boolean =>
  vehicle.fittings.some(({ item }) => {
    const capabilities = registry.items.get(item.type)?.vehicle?.capabilities;
    return capabilities?.includes('wheel') || capabilities?.includes('track');
  });

/**
 * The first thing the engine lacks, or nothing: whether the car can then be driven is not the starter's to say. Charge
 * and fuel are asked only of a build with an engine, which says what a start takes and what it burns.
 */
export const starterRefusal = (registry: Registry, vehicle: VehicleInstance): StarterRefusal | undefined => {
  const engine = engineOf(registry, vehicle);
  if (!engine) {
    return 'noEngine';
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
