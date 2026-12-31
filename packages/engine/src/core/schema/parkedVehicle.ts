import {
  array,
  check,
  integer,
  maxValue,
  minValue,
  nonEmpty,
  number,
  optional,
  picklist,
  pipe,
  record,
  strictObject,
  string,
} from 'valibot';
import { LiquidAmountSchema } from './items.ts';
import { Fraction, Id } from './primitives.ts';

/**
 * A fixture's worn share of a piece's durability, so a look that checks condition starts from a known band. Below 1,
 * so the piece is never ruined.
 */
const FixtureWear = pipe(number(), minValue(0, 'must be 0 or more'), maxValue(1 - Number.EPSILON, 'must be below 1'));

/**
 * How the key of a vehicle a building plan parks begins. A vehicle is known by its key, so a key written by hand may
 * not begin this way, or it would name a second vehicle as the first.
 */
export const PLAN_KEY_PREFIX = 'plan:';

/** A parked vehicle but for where it stands, and how it stands apart from the factory, each by fitting id. */
export const ParkedVehicleFields = {
  blueprint: Id,
  placementKey: pipe(
    string(),
    nonEmpty(),
    check(
      (key) => !key.startsWith(PLAN_KEY_PREFIX),
      `must not begin "${PLAN_KEY_PREFIX}", which keys the vehicles building plans park`,
    ),
  ),
  facing: picklist(['n', 'e', 's', 'w']),
  /** Fitted parts that stand worn, in place of their factory condition. */
  wear: optional(record(Id, FixtureWear)),
  /** Fitted vessels that stand filled, such as a fuel tank, in place of their factory contents. */
  liquids: optional(record(Id, LiquidAmountSchema)),
  /** Fitted batteries that stand part charged, as a share of capacity, in place of full. */
  charge: optional(record(Id, Fraction)),
  /** Fitted parts that open, such as a locker's shutter, that stand open in place of shut. */
  open: optional(array(Id)),
  /**
   * Items that stand packed in a fitted part that holds them, such as a cargo space, in place of an empty one. A part
   * that cannot take them all refuses the start.
   */
  stock: optional(
    record(Id, array(strictObject({ item: Id, count: optional(pipe(number(), integer(), minValue(1))) }))),
  ),
  /** Parts that are gone: their sites stand empty, and the room kept for the vehicle stays that of the whole one. */
  removed: optional(array(Id)),
  /** The `vehicleStates` row that says what else is gone and how the rest has fared; what is named above stands. */
  state: optional(Id),
};
