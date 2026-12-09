import { check, ltValue, maxValue, optional, pipe, strictObject } from 'valibot';
import { effectFeeds } from './effectFeeds.ts';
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
  /** How far this stance holds the eyes below the standing `eye`; it places the stance's chest, not the posed eye. */
  eyeDropMetres: Positive,
  bodyHeightMetres: Positive,
});

import { capabilityField } from './capability.ts';

export const PlayerSchema = pipe(
  strictObject({
    id: Id,
    capability: capabilityField('player'),
    halfWidth: Positive,
    height: Positive,
    /** What the player weighs before anything carried; a piece that bears a limited load bears this and the carried weight. */
    bodyMassKg: Positive,
    eye: Positive,
    /**
     * The chest as a fraction of the stance's eye height (`eye`, less a lowered stance's `eyeDropMetres`): every reach,
     * the player's vocal noise and an acid spit's aim start there, and look, lean and sights never move it.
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
    movement: strictObject({
      sidewaysSpeedScale: Fraction,
      backwardSpeedScale: Fraction,
      ...effectFeeds('movement.speed'),
    }),
    jumpEffects: optional(
      strictObject({ ...effectFeeds('movement.jumpSpeed'), maximumMetresPerSimSecond: optional(NonNegativeSimRate) }),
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
      strictObject({ light: NonNegative, heavy: Positive, slowest: Fraction, handlingScale: Fraction }),
      check(({ light, heavy }) => heavy > light, 'heavy load must exceed light load'),
    ),
    aim: strictObject({
      lookSensitivityRadiansPerPixel: Positive,
      freeLook: strictObject({
        yawLimitRadians: pipe(Positive, maxValue(Math.PI)),
        pitchLimitRadians: pipe(Positive, maxValue(Math.PI / 2)),
        returnRadiansPerRealSecond: Positive,
      }),
    }),
  }),
  check(
    ({ eye, crouch, prone }) => crouch.eyeDropMetres < eye && prone.eyeDropMetres < eye,
    'a lowered stance must keep its eyes above the feet',
  ),
);
