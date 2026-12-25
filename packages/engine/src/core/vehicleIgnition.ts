/**
 * Why a vehicle can't be started. The press, and the prompt at the wheel, both show this answer, so neither offers what
 * the other refuses (`packages/deadvox/INTERFACE.md`, "Action admission").
 */
import type { Registry } from './content.ts';
import { engineOf, fuelHeld, tanksFor } from './vehicleFuel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';

/** A core message key (`packages/engine/src/core/coreText.ts`, `CORE_MESSAGE_SLOTS`). */
export type StarterRefusal = 'noWheels' | 'noFuelTank' | 'outOfFuel';

/** Whether anything fitted rolls, a wheel or a track. A build with nothing that does would drop on its belly. */
export const hasWheels = (registry: Registry, vehicle: VehicleInstance): boolean =>
  vehicle.fittings.some(({ item }) => {
    const capabilities = registry.items.get(item.type)?.vehicle?.capabilities;
    return capabilities?.includes('wheel') || capabilities?.includes('track');
  });

/** The first thing missing, or nothing. Fuel is asked only of a build with an engine, which says what it burns. */
export const starterRefusal = (registry: Registry, vehicle: VehicleInstance): StarterRefusal | undefined => {
  if (!hasWheels(registry, vehicle)) {
    return 'noWheels';
  }
  const engine = engineOf(registry, vehicle);
  if (!engine) {
    return undefined;
  }
  const tanks = tanksFor(registry, vehicle, engine.fuel);
  if (tanks.length === 0) {
    return 'noFuelTank';
  }
  return fuelHeld(tanks, engine.fuel) > 0 ? undefined : 'outOfFuel';
};
