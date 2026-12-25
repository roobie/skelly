import {
  boolean,
  check,
  finite,
  type InferOutput,
  literal,
  maxValue,
  nonEmpty,
  nullable,
  number,
  optional,
  pipe,
  strictObject,
  string,
  variant,
} from 'valibot';

/**
 * Integer units per authored unit (`packages/deadvox/docs/electricity.md`, "Integer units"). Rates count units per game
 * millisecond, so a watt and a litre per game hour scale alike.
 */
export const POWER_UNITS = {
  /** Watts to microjoules per game millisecond; litres per game hour to fuel units per game millisecond. */
  rate: 1000,
  /** Watt-hours to microjoules; litres to fuel units. */
  amount: 3_600_000_000,
  /** Fuel units in a microlitre, the unit a vessel holds liquid in. */
  fuelUnitsPerMicrolitre: 3600,
  /** Efficiency to parts per million. */
  efficiency: 1_000_000,
  gameMillisecondsPerGameSecond: 1000,
} as const;

/** The whole number of units an authored value makes, or undefined when it is not exact. */
export const unitCount = (value: number, scale: number): number | undefined => {
  const count = Math.round(value * scale);
  return Number.isSafeInteger(count) && count / scale === value ? count : undefined;
};

export const exactUnits = (value: number, scale: number): number => {
  const count = unitCount(value, scale);
  if (count === undefined) {
    throw new Error('Power value has no exact integer units');
  }
  return count;
};

const exact = (scale: number) =>
  check((value: number) => unitCount(value, scale) !== undefined, 'must be exact in power units');
const Watts = pipe(NonNegative, exact(POWER_UNITS.rate));
const Efficiency = pipe(Positive, maxValue(1), exact(POWER_UNITS.efficiency));
const Identity = pipe(string(), nonEmpty());
const common = { id: Identity, priority: pipe(number(), finite()) };
/**
 * What a running device sounds like and how far an actor of hearing 1 hears it; without one it is silent, and with a
 * `null` radius only the player hears it. Its output never scales it (`packages/deadvox/docs/holdout.md`, "Waves and
 * attention"). A group that reaches a hum with `provokesAttack` strikes the piece making it (same doc and section).
 */
const hum = optional(
  strictObject({ sound: Id, radiusMetres: nullable(Positive), provokesAttack: optional(boolean()) }),
);

export const PowerDeviceSchema = variant('kind', [
  strictObject({
    ...common,
    kind: literal('generator'),
    outputWatts: Watts,
    burnLitresPerGameHour: pipe(Positive, exact(POWER_UNITS.rate)),
    /** What it can be refilled with and how much it holds; without one it only ever has its starting fill. */
    tank: optional(strictObject({ liquid: Id, capacityLitres: pipe(Positive, exact(POWER_UNITS.amount)) })),
    hum,
  }),
  strictObject({
    ...common,
    kind: literal('solar'),
    outputWatts: strictObject({ night: Watts, dawn: Watts, day: Watts, dusk: Watts }),
  }),
  strictObject({
    ...common,
    kind: literal('battery'),
    capacityWh: pipe(Positive, exact(POWER_UNITS.amount)),
    chargeEfficiency: Efficiency,
    dischargeEfficiency: Efficiency,
  }),
  /**
   * A source with nothing to burn, such as a module of a fixed heat-driven plant (`packages/deadvox/docs/holdout.md`,
   * "Supplies and progression"): its output is a capacity, not a fuel rate.
   */
  strictObject({
    ...common,
    kind: literal('inexhaustible'),
    outputWatts: Watts,
    hum,
  }),
  strictObject({
    ...common,
    kind: literal('consumer'),
    demandWatts: Watts,
    hum,
    /**
     * While it runs, whoever strikes a piece of the fence run it is in takes this, and so does the player on starting
     * to repair, move or take one apart (`src/core/fenceRun.ts`).
     */
    shock: optional(strictObject({ damage: Positive, kind: Id, sound: Id })),
  }),
  strictObject({
    ...common,
    kind: literal('switch'),
    /**
     * A switch that joins only the cable line it is plugged into, never a building's wiring, so it cuts nothing but what
     * lies beyond it on that line (`src/core/sitePower.ts`, `SitePower.wiredPieces`).
     */
    cableOnly: optional(literal(true)),
  }),
]);

import { capabilityField } from './schema/capability.ts';
import { Id, NonNegative, Positive } from './schema/primitives.ts';

export const PowerTuningSchema = strictObject({
  id: Identity,
  capability: capabilityField('powerTuning'),
  tickSimSeconds: Positive,
});
export type PowerDeviceDef = InferOutput<typeof PowerDeviceSchema>;
export type PowerTuningDef = InferOutput<typeof PowerTuningSchema>;
