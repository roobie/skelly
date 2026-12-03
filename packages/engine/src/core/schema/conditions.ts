import { array, check, minLength, optional, picklist, pipe, strictObject } from 'valibot';
import { NonNegative } from './primitives.ts';

export const ConditionFeedsSchema = optional(
  array(
    strictObject({
      input: picklist(['calories', 'hydration', 'fatigue', 'anyCriticalNeed']),
      interpolation: optional(picklist(['linear', 'step']), 'linear'),
      curve: pipe(
        array(strictObject({ at: NonNegative, factor: NonNegative })),
        minLength(1),
        check(
          (points) => points.every((point, index) => index === 0 || point.at > points[index - 1]!.at),
          'condition knots must rise',
        ),
      ),
    }),
  ),
);
