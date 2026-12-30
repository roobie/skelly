/**
 * What a start takes from a vehicle's batteries and what its running engine gives back. They are one pool, read from
 * the fitted batteries themselves each time, so no vehicle-wide figure can disagree with them
 * (`packages/deadvox/docs/vehicles.md`, "A car starts on its battery"). A battery holds whole microjoules, and what a
 * step gives beyond them is carried in a remainder, as a tank's burn is (`vehicleFuel.ts`, `burnFuel`).
 */
import { batteryCapacityMicrojoules, batteryEnergy } from './consumable.ts';
import type { Registry } from './content.ts';
import type { VehicleEngine } from './schema.ts';
import { partFailed } from './vehicleCondition.ts';
import type { VehicleInstance } from './vehicleInstances.ts';

const MICROJOULES_PER_JOULE = 1_000_000;
const MICROJOULES_PER_WATT_HOUR = 3600 * MICROJOULES_PER_JOULE;

type Fitting = VehicleInstance['fittings'][number];

const fittedBatteries = (registry: Registry, vehicle: VehicleInstance): readonly Fitting[] =>
  vehicle.fittings.filter(
    ({ item }) => registry.items.get(item.type)?.vehicle?.capabilities.includes('battery') === true,
  );

/** The fitted batteries that still give and take charge, in build order: a failed one keeps what it holds. */
export const batteriesOf = (registry: Registry, vehicle: VehicleInstance): readonly Fitting[] =>
  fittedBatteries(registry, vehicle).filter(({ item }) => !partFailed(item));

/** Whether a fitted battery has failed. */
export const batteryFailed = (registry: Registry, vehicle: VehicleInstance): boolean =>
  fittedBatteries(registry, vehicle).some(({ item }) => partFailed(item));

export const startMicrojoules = ({ startWattHours }: VehicleEngine): number =>
  Math.round(startWattHours * MICROJOULES_PER_WATT_HOUR);

/** The charge the batteries hold between them, in microjoules. */
export const energyHeld = (registry: Registry, batteries: readonly Fitting[]): number =>
  batteries.reduce((sum, { item }) => sum + batteryEnergy(registry, item), 0);

const setEnergy = ({ item }: Fitting, microjoules: number): void => {
  item.batteryMicrojoules = microjoules;
  if (item.charges !== undefined) {
    item.charges = undefined;
  }
};

/** Takes one start of `engine` from the vehicle's batteries, the first first. They hold at least that. */
export const payStart = (registry: Registry, vehicle: VehicleInstance, engine: VehicleEngine): void => {
  let due = startMicrojoules(engine);
  for (const battery of batteriesOf(registry, vehicle)) {
    const held = batteryEnergy(registry, battery.item);
    const taken = Math.min(held, due);
    if (taken > 0) {
      setEnergy(battery, held - taken);
      due -= taken;
    }
  }
};

/**
 * Gives the batteries one step of a running `engine`, the first first, none past full, and returns what is owed to them
 * below one microjoule. Nothing is owed once no fitted battery has room.
 */
export const chargeBatteries = (
  registry: Registry,
  vehicle: VehicleInstance,
  { engine, stepSimSeconds, remainder }: { engine: VehicleEngine; stepSimSeconds: number; remainder: number },
): number => {
  const due = remainder + engine.chargingWatts * stepSimSeconds * MICROJOULES_PER_JOULE;
  let whole = Math.floor(due);
  let room = false;
  for (const battery of batteriesOf(registry, vehicle)) {
    const held = batteryEnergy(registry, battery.item);
    const space = batteryCapacityMicrojoules(registry, battery.item.type)! - held;
    const given = Math.min(space, whole);
    if (given > 0) {
      setEnergy(battery, held + given);
      whole -= given;
    }
    room ||= space > given;
  }
  return room ? due - Math.floor(due) : 0;
};
