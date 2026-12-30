/**
 * What a running engine burns and where the fuel comes from. A vehicle's tanks are one pool, read from the fitted tanks
 * themselves each time, so no vehicle-wide figure can disagree with them (`packages/deadvox/docs/vehicles.md`, "An
 * engine burns its car's fuel"). A tank holds whole microlitres, and what a step owes beyond them is carried in a
 * remainder, as rounding each step would let the error grow with every one.
 */
import type { Registry } from './content.ts';
import { vesselAccepts } from './liquids.ts';
import type { VehicleEngine } from './schema.ts';
import { partFailed } from './vehicleCondition.ts';
import type { EngineWork } from './vehicleDriveline.ts';
import type { VehicleInstance } from './vehicleInstances.ts';

const SIM_SECONDS_PER_HOUR = 3600;
const MICROLITRES_PER_LITRE = 1_000_000;
const WATTS_PER_KILOWATT = 1000;

type Fitting = VehicleInstance['fittings'][number];

/** The first engine in the build, which is the one that drives it, and the item that is it. */
export const engineFitting = <T extends { readonly type: string }>(
  registry: Registry,
  vehicle: { readonly fittings: readonly { readonly item: T }[] },
): { readonly engine: VehicleEngine; readonly item: T } | undefined => {
  for (const { item } of vehicle.fittings) {
    const engine = registry.items.get(item.type)?.vehicle?.engine;
    if (engine) {
      return { engine, item };
    }
  }
  return undefined;
};

export const engineOf = (
  registry: Registry,
  vehicle: { readonly fittings: readonly { readonly item: { readonly type: string } }[] },
): VehicleEngine | undefined => engineFitting(registry, vehicle)?.engine;

/** The fitted tanks, whatever they take, in build order. */
export const fuelTanksOf = (registry: Registry, vehicle: VehicleInstance): readonly Fitting[] =>
  vehicle.fittings.filter(({ item }) => {
    const def = registry.items.get(item.type);
    return Boolean(def?.vessel && def.vehicle?.capabilities.includes('fuel'));
  });

const taking = (registry: Registry, vehicle: VehicleInstance, fuel: string): readonly Fitting[] =>
  fuelTanksOf(registry, vehicle).filter(({ item }) => vesselAccepts(registry.items.get(item.type)!.vessel!, fuel));

/** The fitted tanks that take `fuel` and still supply it, in build order: a failed one keeps what it holds. */
export const tanksFor = (registry: Registry, vehicle: VehicleInstance, fuel: string): readonly Fitting[] =>
  taking(registry, vehicle, fuel).filter(({ item }) => !partFailed(item));

/** The failed tanks that take `fuel`. */
export const failedTanksFor = (registry: Registry, vehicle: VehicleInstance, fuel: string): readonly Fitting[] =>
  taking(registry, vehicle, fuel).filter(({ item }) => partFailed(item));

/**
 * The share of full that `tanks` hold between them, from 0 to 1, as a float reads whatever liquid is in them; 0 with no
 * tank to read.
 */
export const fuelLevel = (registry: Registry, tanks: readonly Fitting[]): number => {
  let held = 0;
  let capacity = 0;
  for (const { item } of tanks) {
    capacity += registry.items.get(item.type)!.vessel!.capacityMicrolitres;
    held += item.liquidContents?.kind === 'filled' ? item.liquidContents.volumeMicrolitres : 0;
  }
  return capacity > 0 ? held / capacity : 0;
};

const heldIn = ({ item }: Fitting, fuel: string): number => {
  const contents = item.liquidContents;
  return contents?.kind === 'filled' && contents.liquid === fuel ? contents.volumeMicrolitres : 0;
};

/** The fuel the tanks hold between them, in microlitres. */
export const fuelHeld = (tanks: readonly Fitting[], fuel: string): number =>
  tanks.reduce((sum, tank) => sum + heldIn(tank, fuel), 0);

/** Takes `volume` microlitres from the tanks, which hold at least that, the first to hold any first. */
const draw = (tanks: readonly Fitting[], fuel: string, volume: number): void => {
  let due = volume;
  for (const tank of tanks) {
    const held = heldIn(tank, fuel);
    const taken = Math.min(held, due);
    if (taken > 0) {
      tank.item.liquidContents =
        taken === held ? { kind: 'empty' } : { kind: 'filled', liquid: fuel, volumeMicrolitres: held - taken };
      due -= taken;
    }
  }
};

/** A step the engine took no drive step on, at rest or in a body asleep: it turns over at idle. */
export const idleWork = ({ idleRevs }: VehicleEngine): EngineWork => ({
  revs: idleRevs,
  firing: 1,
  crankNewtonMetres: 0,
});

/** What a step of `work` burns, in microlitres: the engine's own turning over, and the work it gives at the crank. */
export const fuelOwed = (
  { idleRevs, idleLitresPerSimHour, litresPerKilowattHour }: VehicleEngine,
  { revs, firing, crankNewtonMetres }: EngineWork,
  stepSimSeconds: number,
): number => {
  const kilowatts = (crankNewtonMetres * revs * Math.PI) / 30 / WATTS_PER_KILOWATT;
  const litresPerHour = idleLitresPerSimHour * (revs / idleRevs) * firing + litresPerKilowattHour * kilowatts;
  return (stepSimSeconds / SIM_SECONDS_PER_HOUR) * litresPerHour * MICROLITRES_PER_LITRE;
};

export interface Burnt {
  /** What is owed and not yet taken from a tank, below one microlitre. */
  readonly remainder: number;
  /** Whether the step left the pool empty, which stops the engine. */
  readonly dry: boolean;
}

/** Pays `owed` microlitres and the `remainder` before them out of the vehicle's tanks of `fuel`. */
export const burnFuel = (
  registry: Registry,
  vehicle: VehicleInstance,
  { fuel, owed, remainder }: { readonly fuel: string; readonly owed: number; readonly remainder: number },
): Burnt => {
  const tanks = tanksFor(registry, vehicle, fuel);
  const pool = fuelHeld(tanks, fuel);
  const due = remainder + owed;
  const whole = Math.floor(due);
  if (whole >= pool) {
    draw(tanks, fuel, pool);
    return { remainder: 0, dry: true };
  }
  draw(tanks, fuel, whole);
  return { remainder: due - whole, dry: false };
};
