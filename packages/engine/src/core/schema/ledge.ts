import { check, type InferOutput, integer, ltValue, optional, pipe, strictObject } from 'valibot';
import { effectFeeds } from './effectFeeds.ts';
import { Fraction, Id, NonNegative, Positive, PositiveSimSeconds, SimSeconds } from './primitives.ts';

/** Climbing onto and down from ledges (`packages/deadvox/DESIGN.md`, "Climbing"). Lengths are metres. */
export const LedgeSchema = pipe(
  strictObject({
    maxRiseStanding: Positive,
    maxRiseCrouching: Positive,
    maxDescent: Positive,
    /** From the front of the body to the edge. */
    gap: Positive,
    lookDownDegrees: pipe(Positive, ltValue(90)),
    holdSimSeconds: PositiveSimSeconds,
    pushOff: strictObject({
      windowSimSeconds: PositiveSimSeconds,
      outwardMetresPerSimSecond: Positive,
      jumpSpeedShare: Fraction,
      stamina: NonNegative,
    }),
    movement: strictObject({
      baseSimSeconds: SimSeconds,
      perMetreSimSeconds: PositiveSimSeconds,
      descentFactor: Positive,
      /** Shares of the whole movement; a descent crosses before it lowers. */
      shares: strictObject({ brace: Fraction, rise: Fraction, cross: Fraction, settle: Fraction }),
    }),
    effort: strictObject({
      /** A rise up to this costs no stamina. */
      freeRise: NonNegative,
      staminaPerMetre: NonNegative,
      /** The carried mass that doubles the effort; effort grows with its square. */
      loadKg: Positive,
      /** The body mass this movement was tuned with; a heavier body pays in proportion. */
      bodyMassKg: Positive,
    }),
    /** What quickens a climb and eases it, besides what the figures above already weigh. */
    speedEffects: optional(strictObject(effectFeeds('movement.climbSpeedFactor'))),
    effortEffects: optional(strictObject(effectFeeds('movement.climbEffortFactor'))),
    practice: strictObject({
      /** A rise above this practises the higher activity. */
      highRiseMetres: Positive,
      /** How far apart two places must be to teach separately. */
      spacingMetres: Positive,
      /** How many places are remembered until sleep. */
      places: pipe(Positive, integer('must be a whole number')),
      /** The fatigue a sleep must clear before those places teach again. */
      sleepFatigue: Positive,
    }),
    footprint: strictObject({
      /** How far out from the centre the corner supports are sampled, as a share of the half width. */
      inset: Fraction,
      seam: Positive,
      corners: pipe(NonNegative, ltValue(5)),
    }),
    noise: strictObject({
      grip: strictObject({ sound: Id, radiusMetres: Positive }),
      settle: strictObject({ sound: Id, radiusMetres: Positive }),
    }),
  }),
  check(({ maxRiseCrouching, maxRiseStanding }) => maxRiseCrouching <= maxRiseStanding, 'crouched reach is longer'),
  check(({ movement: { shares } }) => {
    const sum = shares.brace + shares.rise + shares.cross + shares.settle;
    return Math.abs(sum - 1) < 1e-9;
  }, 'climb time shares must add up to 1'),
);

export type LedgeDef = InferOutput<typeof LedgeSchema>;
