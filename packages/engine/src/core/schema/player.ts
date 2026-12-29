import { check, ltValue, maxValue, optional, pipe, strictObject } from 'valibot';
import { effectFeeds } from './effectFeeds.ts';
import { LedgeSchema } from './ledge.ts';
import {
  Fraction,
  Id,
  NonNegative,
  NonNegativeSimRate,
  Positive,
  PositiveSimSeconds,
  SimRate,
  SimSeconds,
} from './primitives.ts';

export const LoweredStanceSchema = strictObject({
  hearingRangeScale: Fraction,
  sightRangeScale: Fraction,
});

const PlayerStanceTuningSchema = strictObject({
  speedMetresPerSimSecond: SimRate,
  bodyHeightMetres: Positive,
});

import { capabilityField } from './capability.ts';

export const PlayerSchema = strictObject({
  id: Id,
  capability: capabilityField('player'),
  halfWidth: Positive,
  height: Positive,
  /** What the player weighs before anything carried; a piece that bears a limited load bears this and the carried weight. */
  bodyMassKg: Positive,
  eye: Positive,
  /**
   * The chest as a fraction of the eye the figure holds settled in a stance: a fraction keeps the chest under the eye
   * whatever the pose, and taking it from the settled pose keeps look, lean and sights from moving it.
   */
  chestEyeFraction: Fraction,
  walk: SimRate,
  jog: SimRate,
  sprint: SimRate,
  jump: SimRate,
  /** Downward acceleration shared by every falling body and effect. */
  gravityMetresPerSimSecondSquared: Positive,
  reach: Positive,
  debugBlockTool: strictObject({
    damageKind: Id,
    ignitionStrength: NonNegative,
    reachMetres: Positive,
    stepDurabilityFraction: pipe(Positive, ltValue(1)),
  }),
  stepHeight: Positive,
  /** The steepest vehicle face, in degrees from level, a body can stand on; a face at exactly the limit still holds. */
  walkableSlopeDegrees: pipe(Positive, ltValue(90)),
  movement: strictObject({
    sidewaysSpeedScale: Fraction,
    backwardSpeedScale: Fraction,
    ...effectFeeds('movement.speed'),
  }),
  jumpEffects: optional(
    strictObject({
      ...effectFeeds('movement.jumpSpeed'),
      maximumMetresPerSimSecond: optional(NonNegativeSimRate),
    }),
  ),
  lean: strictObject({
    offsetMetres: NonNegative,
    rollDegrees: pipe(NonNegative, maxValue(45)),
    enterSimSeconds: PositiveSimSeconds,
    returnSimSeconds: PositiveSimSeconds,
    movementSpeedScale: Fraction,
    wallMarginMetres: Positive,
  }),
  stanceChange: strictObject({
    standing: strictObject({ crouching: SimSeconds, prone: SimSeconds }),
    crouching: strictObject({ standing: SimSeconds, prone: SimSeconds }),
    prone: strictObject({ crouching: SimSeconds }),
    ...effectFeeds('movement.stanceChangeSimSeconds'),
  }),
  crouch: PlayerStanceTuningSchema,
  prone: PlayerStanceTuningSchema,
  load: pipe(
    strictObject({
      light: NonNegative,
      heavy: Positive,
      slowest: Fraction,
      handlingScale: Fraction,
    }),
    check(({ light, heavy }) => heavy > light, 'heavy load must exceed light load'),
  ),
  ledge: LedgeSchema,
  /** The most net pull down, in grams, of carried gear a swimmer can still keep their head up against. */
  swim: strictObject({ pullLimitGrams: Positive }),
  /**
   * How fast held keys turn a car's wheel towards full lock, and centre it once let go, in locks a sim second: a tap
   * then makes a small correction, and letting go centres faster than turning, as a self-centring wheel does.
   */
  driveSteering: strictObject({ turnPerSimSecond: Positive, centrePerSimSecond: Positive }),
  aim: strictObject({
    lookSensitivityRadiansPerPixel: Positive,
    freeLook: strictObject({
      yawLimitRadians: pipe(Positive, maxValue(Math.PI)),
      pitchLimitRadians: pipe(Positive, maxValue(Math.PI / 2)),
      returnRadiansPerRealSecond: Positive,
    }),
  }),
});
