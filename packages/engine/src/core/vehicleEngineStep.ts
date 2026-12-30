/**
 * What one step of a running engine takes and gives, and why it stops, if it does
 * (`packages/deadvox/docs/vehicles.md`, "A car starts on its battery").
 */
import type { Registry } from './content.ts';
import { coreMessage } from './coreText.ts';
import type { VehicleEngine } from './schema.ts';
import { chargeBatteries } from './vehicleBattery.ts';
import { partFailed } from './vehicleCondition.ts';
import type { EngineWork } from './vehicleDriveline.ts';
import { burnFuel, engineFitting, failedTanksFor, fuelHeld, fuelOwed, idleWork } from './vehicleFuel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { failedForEngine, missingForEngine, placeList } from './vehicleNeeds.ts';

export interface EngineStep {
  /** What the tanks and the batteries are still owed below a whole unit. */
  readonly fuelRemainder: number;
  readonly chargeRemainder: number;
  /** Why the engine stops on this step, as its driver reads it. */
  readonly why: string | undefined;
}

/** Why an engine that has failed, or is short of a part it runs on, stops at once. */
const stall = (registry: Registry, vehicle: VehicleInstance): string | undefined => {
  const fitted = engineFitting(registry, vehicle);
  if (fitted && partFailed(fitted.item)) {
    return coreMessage(registry, 'failedEngine');
  }
  const short = (
    [
      ['missingRunParts', missingForEngine(registry, vehicle, 'run')],
      ['failedRunParts', failedForEngine(registry, vehicle, 'run')],
    ] as const
  ).find(([, parts]) => parts.length > 0);
  return short && coreMessage(registry, short[0], { parts: placeList(registry, vehicle, short[1]) });
};

export const engineStep = (
  registry: Registry,
  vehicle: VehicleInstance,
  {
    engine,
    stepSimSeconds,
    fuelRemainder,
    chargeRemainder,
    work,
    caught,
  }: {
    engine: VehicleEngine;
    stepSimSeconds: number;
    fuelRemainder: number;
    chargeRemainder: number;
    /** What the drive asked of the engine; absent for one that only idles. */
    work: EngineWork | undefined;
    /** Whether the engine caught on this step. */
    caught: boolean;
  },
): EngineStep => {
  // An engine that stalls burns nothing and gives nothing back.
  const stalled = stall(registry, vehicle);
  if (stalled !== undefined) {
    return { fuelRemainder, chargeRemainder, why: stalled };
  }
  // The step that caught paid for the start, and gives nothing back.
  let owedCharge = chargeRemainder;
  if (!caught) {
    // With no charging nothing is left owed, so a part fitted again gives no lump.
    const uncharged =
      missingForEngine(registry, vehicle, 'charge').length > 0 ||
      failedForEngine(registry, vehicle, 'charge').length > 0;
    owedCharge = uncharged
      ? 0
      : chargeBatteries(registry, vehicle, { engine, stepSimSeconds, remainder: chargeRemainder });
  }
  const { remainder, dry } = burnFuel(registry, vehicle, {
    fuel: engine.fuel,
    owed: fuelOwed(engine, work ?? idleWork(engine), stepSimSeconds),
    remainder: fuelRemainder,
  });
  const cutOff = dry && fuelHeld(failedTanksFor(registry, vehicle, engine.fuel), engine.fuel) > 0;
  return {
    fuelRemainder: remainder,
    chargeRemainder: owedCharge,
    why: dry ? coreMessage(registry, cutOff ? 'failedFuelTank' : 'outOfFuel') : undefined,
  };
};
