import { array, maxValue, minValue, nonEmpty, number, optional, picklist, pipe, record, string } from 'valibot';
import { LiquidAmountSchema } from './items.ts';
import { Id } from './primitives.ts';

/**
 * A fixture's worn share of a piece's durability, so a look that checks condition starts from a known band. Below 1,
 * so the piece is never ruined.
 */
const FixtureWear = pipe(number(), minValue(0, 'must be 0 or more'), maxValue(1 - Number.EPSILON, 'must be below 1'));

/** A parked vehicle but for where it stands, and how it stands apart from the factory, each by fitting id. */
export const ParkedVehicleFields = {
  blueprint: Id,
  placementKey: pipe(string(), nonEmpty()),
  facing: picklist(['n', 'e', 's', 'w']),
  /** Fitted parts that stand worn, in place of their factory condition. */
  wear: optional(record(Id, FixtureWear)),
  /** Fitted vessels that stand filled, such as a fuel tank, in place of their factory contents. */
  liquids: optional(record(Id, LiquidAmountSchema)),
  /** Fitted parts that open, such as a locker's shutter, that stand open in place of shut. */
  open: optional(array(Id)),
  /** Parts that are gone: their sites stand empty, and the room kept for the vehicle stays that of the whole one. */
  removed: optional(array(Id)),
  /** The `vehicleStates` row that says what else is gone and how the rest has fared; what is named above stands. */
  state: optional(Id),
};
