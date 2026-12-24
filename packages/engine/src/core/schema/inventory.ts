import {
  array,
  boolean,
  check,
  integer,
  minValue,
  nonEmpty,
  number,
  pipe,
  rawCheck,
  strictObject,
  tuple,
} from 'valibot';
import { attributeFeeds } from './attributes.ts';
import { Cells } from './items.ts';
import {
  Color,
  Count,
  Fraction,
  Id,
  Name,
  NonNegative,
  Positive,
  PositiveSimSeconds,
  SimRate,
  SimSeconds,
} from './primitives.ts';
import { skillFeeds } from './skillFeeds.ts';

/** Ordered lower bounds with a word each; the first starts at 0 and each rises, so every value in [0, 1] reads as one band. */
const ConditionBandsSchema = pipe(
  /** `color` is the blip drawn beside the band's word wherever it shows (`packages/deadvox/INTERFACE.md`, "Condition"). */
  array(strictObject({ from: Fraction, word: Name, color: Color })),
  nonEmpty('needs at least one band'),
  rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) {
      return;
    }
    dataset.value.forEach(({ from }, index) => {
      if (index === 0 && from !== 0) {
        addIssue({ message: `bands[${index}].from must be 0 so no value is left without a word` });
      } else if (index > 0 && !(from > dataset.value[index - 1]!.from)) {
        addIssue({ message: `bands[${index}].from must be above the band before it, or bands overlap` });
      }
    });
  }),
);

import { capabilityField } from './capability.ts';

export const InventoryTuningSchema = pipe(
  strictObject({
    id: Id,
    capability: capabilityField('inventory'),
    /** What a condition reads as (`packages/deadvox/DESIGN.md`, "The item model"); furniture reads the same table. */
    conditionBands: ConditionBandsSchema,
    /** The condition band word every repair restores to at most unless its recipe names another (`packages/deadvox/DESIGN.md`, "Repair ceiling"). */
    repairCeiling: Name,
    /** The real side of one inventory cell; footprints and pockets are real sizes rounded up to it (`packages/deadvox/DESIGN.md`, "The item model"). */
    cellMetres: Positive,
    /** Maximum width, in cells, for a container pocket without a content-owned exception. */
    containerMaxWidthCells: Cells,
    keyHoldRealSeconds: Positive,
    handling: strictObject({
      perCellSimSeconds: SimSeconds,
      groundSimSeconds: SimSeconds,
      wearSimSeconds: SimSeconds,
      /** Attributes and skills that shorten every inventory move. */
      attributes: attributeFeeds('inventory.handlingSimSeconds'),
      skills: skillFeeds('inventory.handlingSimSeconds'),
    }),
    /** Most pile states validation explores for one ground supply before calling it unproven (`packages/deadvox/DESIGN.md`, "Loot"). */
    groundPileStateCap: Cells,
    deadBodies: strictObject({
      capacity: pipe(number(), integer(), minValue(0)),
      removeWhenEmpty: boolean(),
      driftMetres: NonNegative,
      rotSimSeconds: PositiveSimSeconds,
    }),
    /** Tall placement's free-rectangle gain over its empty-grid baseline must exceed this many cells. */
    autoPlacementTallMinFreeAreaGainCells: pipe(number(), integer(), minValue(0)),
    /** Metres from the chest to the nearest point of a pile, furniture box or body for inventory actions. */
    reachMetres: Positive,
    /** Metres within which a looked-at furniture piece can be used. */
    useReachMetres: Positive,
    /**
     * Metres above the sim body's position where a cable's lead anchors, fixed so replay and the cross-engine check see
     * the same distance; never the drawn hand.
     */
    leadAnchorHeightMetres: Positive,
    /** Searching a container takes `minSimSeconds` for an empty one, rising linearly to `maxSimSeconds` at `cellsForMax` pocket cells. */
    search: strictObject({ minSimSeconds: SimSeconds, maxSimSeconds: SimSeconds, cellsForMax: Cells }),
    /** Sim seconds a thrown item takes from the hand to where it lands. */
    throwFlightSimSeconds: Positive,
    /** Air resistance on a thrown item (`packages/deadvox/DESIGN.md`, "Held-item throws"). */
    throwDrag: strictObject({
      airDensityKgPerCubicMetre: NonNegative,
      /** Drag coefficient against the item's footprint area; it folds in the shape and how much of the footprint faces the air. */
      footprintDragCoefficient: NonNegative,
    }),
    /** Carrying furniture in both hands (`packages/deadvox/DESIGN.md`, "Moving furniture"). */
    furnitureMove: strictObject({
      /**
       * Lifting is a contest of the mover's attributes against the piece's weight, read on the attribute scale as
       * its share of `averageKg`, the most an average mover lifts whole; a piece they cannot bear whole only drags.
       */
      lift: strictObject({ averageKg: Positive, attributes: attributeFeeds('furniture.liftShare') }),
      /** Stamina curves for moving furniture: each drains `base + perKg * massKg`. */
      fatigue: strictObject({
        lift: strictObject({ base: NonNegative, perKg: NonNegative }),
        drag: strictObject({ base: NonNegative, perKg: NonNegative }),
        carry: strictObject({ basePerSimSecond: SimRate, perKgPerSimSecond: SimRate }),
      }),
      slide: strictObject({
        stepSimSeconds: PositiveSimSeconds,
      }),
      /** A direct blow shoves a free piece when its impulse over the piece's mass reaches this speed. */
      shove: strictObject({ minimumSpeedMetresPerSimSecond: Positive }),
      /**
       * Where a dead character's piece goes when it fits neither beside the body nor back where it came from: up to
       * `attempts` spots, each within `radiusMetres` of the last blocked one.
       */
      deathRelease: strictObject({ radiusMetres: Positive, attempts: pipe(Count, minValue(1)) }),
      /** How the carried piece shows in first person, in view metres (x right, y up, z back from the eye). */
      carriedView: strictObject({
        offsetMetres: tuple([number(), number(), number()]),
        /** The piece's longest side is drawn this long, so a big piece doesn't fill the view. */
        sizeMetres: Positive,
        /** How far it rises and sinks while held, and how many times a real second. */
        bobMetres: NonNegative,
        bobPerRealSecond: NonNegative,
      }),
    }),
  }),
  check(
    ({ conditionBands, repairCeiling }) => conditionBands.some(({ word }) => word === repairCeiling),
    'repairCeiling must name a condition band',
  ),
);
