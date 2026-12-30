/**
 * Why a vehicle can't be started. The press, and the prompt at the wheel, both show this answer, so neither offers what
 * the other refuses (`packages/deadvox/INTERFACE.md`, "Action admission").
 */
import type { Registry } from './content.ts';
import { coreMessage } from './coreText.ts';
import { batteriesOf, batteryFailed, energyHeld, startMicrojoules } from './vehicleBattery.ts';
import { partFailed } from './vehicleCondition.ts';
import { engineFitting, failedTanksFor, fuelHeld, tanksFor } from './vehicleFuel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { failedForEngine, missingForEngine, placeList } from './vehicleNeeds.ts';

/** A core message key (`packages/engine/src/core/coreText.ts`, `CORE_MESSAGE_SLOTS`). */
export type StarterRefusal =
  | 'noEngine'
  | 'failedEngine'
  | 'missingStartParts'
  | 'failedStartParts'
  | 'noBattery'
  | 'failedBattery'
  | 'flatBattery'
  | 'noFuelTank'
  | 'failedFuelTank'
  | 'outOfFuel';

/**
 * The first thing the engine lacks, or nothing: whether the car can then be driven is not the starter's to say. Its own
 * missing and failed parts come before the battery and the fuel, as neither would help without them. Charge and fuel
 * are asked only of a build with an engine, which says what a start takes and what it burns.
 */
export const starterRefusal = (registry: Registry, vehicle: VehicleInstance): StarterRefusal | undefined => {
  const fitted = engineFitting(registry, vehicle);
  if (!fitted) {
    return 'noEngine';
  }
  const { engine, item } = fitted;
  if (partFailed(item)) {
    return 'failedEngine';
  }
  if (missingForEngine(registry, vehicle, 'start').length > 0) {
    return 'missingStartParts';
  }
  if (failedForEngine(registry, vehicle, 'start').length > 0) {
    return 'failedStartParts';
  }
  const batteries = batteriesOf(registry, vehicle);
  if (batteries.length === 0) {
    return batteryFailed(registry, vehicle) ? 'failedBattery' : 'noBattery';
  }
  if (energyHeld(registry, batteries) < startMicrojoules(engine)) {
    return 'flatBattery';
  }
  const tanks = tanksFor(registry, vehicle, engine.fuel);
  if (tanks.length > 0 && fuelHeld(tanks, engine.fuel) > 0) {
    return;
  }
  const failed = failedTanksFor(registry, vehicle, engine.fuel);
  if (failed.length > 0 && (tanks.length === 0 || fuelHeld(failed, engine.fuel) > 0)) {
    return 'failedFuelTank';
  }
  return tanks.length === 0 ? 'noFuelTank' : 'outOfFuel';
};

/** `refusal` as the player reads it, naming the parts where it is for want of them or for their failure. */
export const starterRefusalMessage = (
  registry: Registry,
  vehicle: VehicleInstance,
  refusal: StarterRefusal,
): string => {
  if (refusal !== 'missingStartParts' && refusal !== 'failedStartParts') {
    return coreMessage(registry, refusal);
  }
  const places = refusal === 'missingStartParts' ? missingForEngine : failedForEngine;
  return coreMessage(registry, refusal, {
    parts: placeList(registry, vehicle, places(registry, vehicle, 'start')),
  });
};
