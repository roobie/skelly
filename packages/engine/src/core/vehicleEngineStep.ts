/**
 * What one step of a running engine takes and gives, and why it stops, if it does
 * (`packages/deadvox/docs/vehicles.md`, "A car starts on its battery").
 */
import type { Registry } from './content.ts';
import { coreMessage } from './coreText.ts';
import type { VehicleEngine } from './schema.ts';
import { chargeBatteries } from './vehicleBattery.ts';
import type { EngineWork } from './vehicleDriveline.ts';
import { burnFuel, fuelOwed, idleWork } from './vehicleFuel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { missingForEngine, placeList } from './vehicleNeeds.ts';

export interface EngineStep {
  /** What the tanks and the batteries are still owed below a whole unit. */
  readonly fuelRemainder: number;
  readonly chargeRemainder: number;
  /** Why the engine stops on this step, as its driver reads it. */
  readonly why: string | undefined;
}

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
  // One short of a part it runs on burns nothing and gives nothing back.
  const stalled = missingForEngine(registry, vehicle, 'run');
  if (stalled.length > 0) {
    const why = coreMessage(registry, 'missingRunParts', { parts: placeList(registry, vehicle, stalled) });
    return { fuelRemainder, chargeRemainder, why };
  }
  // The step that caught paid for the start, and gives nothing back.
  let owedCharge = chargeRemainder;
  if (!caught) {
    // With no charging nothing is left owed, so a part fitted again gives no lump.
    owedCharge =
      missingForEngine(registry, vehicle, 'charge').length > 0
        ? 0
        : chargeBatteries(registry, vehicle, { engine, stepSimSeconds, remainder: chargeRemainder });
  }
  const { remainder, dry } = burnFuel(registry, vehicle, {
    fuel: engine.fuel,
    owed: fuelOwed(engine, work ?? idleWork(engine), stepSimSeconds),
    remainder: fuelRemainder,
  });
  return {
    fuelRemainder: remainder,
    chargeRemainder: owedCharge,
    why: dry ? coreMessage(registry, 'outOfFuel') : undefined,
  };
};
