import { type InferOutput, literal, optional, pipe, strictObject, transform, union } from 'valibot';
import { attributeFeeds } from './attributes.ts';
import { ConditionFeedsSchema } from './conditions.ts';
import { Id, Name, NonNegativeGamePerHour, NonNegativeSimRate, Positive, SimSeconds } from './primitives.ts';
import { skillFeeds } from './skillFeeds.ts';

export const PoolSchema = strictObject({
  id: Id,
  name: Name,
  maximum: Positive,
  recovery: union([
    pipe(
      strictObject({ clock: literal('game'), perGameHour: NonNegativeGamePerHour }),
      transform(({ clock, perGameHour }) => ({ clock, perGameSecond: perGameHour })),
    ),
    strictObject({ clock: literal('sim'), perSimSecond: NonNegativeSimRate }),
  ]),
  depletionDelaySimSeconds: optional(SimSeconds, 0),
  attributes: optional(
    strictObject({ maximum: attributeFeeds('pool.maximum'), recovery: attributeFeeds('pool.recoveryRate') }),
  ),
  skills: optional(strictObject({ maximum: skillFeeds('pool.maximum'), recovery: skillFeeds('pool.recoveryRate') })),
  conditions: optional(strictObject({ recovery: ConditionFeedsSchema })),
});

export type PoolDef = InferOutput<typeof PoolSchema>;
