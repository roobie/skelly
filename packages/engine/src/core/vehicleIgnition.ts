/**
 * Why a vehicle can't be started. The press, and the prompt at the wheel, both show this answer, so neither offers what
 * the other refuses (`packages/deadvox/INTERFACE.md`, "Action admission").
 */
import type { Registry } from './content.ts';
import { coreMessage } from './coreText.ts';
import { batteriesOf, energyHeld, startMicrojoules } from './vehicleBattery.ts';
import { engineOf, fuelHeld, tanksFor } from './vehicleFuel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { missingForEngine, placeList } from './vehicleNeeds.ts';

/** A core message key (`packages/engine/src/core/coreText.ts`, `CORE_MESSAGE_SLOTS`). */
export type StarterRefusal =
  | 'noEngine'
  | 'missingStartParts'
  | 'noBattery'
  | 'flatBattery'
  | 'noFuelTank'
  | 'outOfFuel';

/**
 * The first thing the engine lacks, or nothing: whether the car can then be driven is not the starter's to say. Its own
 * missing parts come before the battery and the fuel, as neither would help without them. Charge and fuel are asked only
 * of a build with an engine, which says what a start takes and what it burns.
 */
export const starterRefusal = (registry: Registry, vehicle: VehicleInstance): StarterRefusal | undefined => {
  const engine = engineOf(registry, vehicle);
  if (!engine) {
    return 'noEngine';
  }
  if (missingForEngine(registry, vehicle, 'start').length > 0) {
    return 'missingStartParts';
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

/** `refusal` as the player reads it, naming the missing parts where it is for want of them. */
export const starterRefusalMessage = (registry: Registry, vehicle: VehicleInstance, refusal: StarterRefusal): string =>
  refusal === 'missingStartParts'
    ? coreMessage(registry, refusal, {
        parts: placeList(registry, vehicle, missingForEngine(registry, vehicle, 'start')),
      })
    : coreMessage(registry, refusal);
