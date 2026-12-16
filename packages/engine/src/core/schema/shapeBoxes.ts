import { array, nonEmpty, optional, pipe, strictObject, tuple } from 'valibot';
import { Color, NonNegative, Positive } from './primitives.ts';

export const FurnitureShapeBoxSchema = strictObject({
  /** Lower corner in the furniture's cell coordinates. */
  position: tuple([NonNegative, NonNegative, NonNegative]),
  /** Extent in cell coordinates. */
  size: tuple([Positive, Positive, Positive]),
  /** Paints this box instead of the furniture's colour, so a heap can mix materials. */
  color: optional(Color),
});

export const ShapeBoxes = pipe(array(FurnitureShapeBoxSchema), nonEmpty('needs at least one box'));

/** Whether every box's far corner stays within `size`; the schema already keeps their near corners non-negative. */
export const boxesWithin = (
  boxes: readonly { position: readonly number[]; size: readonly number[] }[],
  size: readonly number[],
) => boxes.every(({ position, size: extent }) => position.every((at, axis) => at + extent[axis]! <= size[axis]!));
