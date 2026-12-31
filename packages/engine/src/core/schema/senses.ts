import { check, minValue, number, pipe, strictObject } from 'valibot';
import { capabilityField } from './capability.ts';
import { LoweredStanceSchema } from './player.ts';
import { Color, Count, Fraction, Id, NonNegative, Positive, PositiveSimSeconds } from './primitives.ts';

export const SenseSchema = strictObject({
  id: Id,
  capability: capabilityField('senses'),
  /** Real seconds the crouch key is held before it lies down instead of toggling crouch. */
  crouchProneHoldRealSeconds: Positive,
  standing: LoweredStanceSchema,
  crouch: LoweredStanceSchema,
  /** Below crouch: the player lies down and crawls. */
  prone: LoweredStanceSchema,
  wall: strictObject({
    hearingRangeScale: Fraction,
    gain: Fraction,
    cutoffHz: Positive,
    clearGain: Fraction,
    clearCutoffHz: Positive,
  }),
  /** Footfall spacing per moving gait and the fall that lands hard; cadence and landing noise follow from these. */
  footsteps: strictObject({
    family: Id,
    walkingStepMetres: Positive,
    joggingStepMetres: Positive,
    sprintingStepMetres: Positive,
    hardLandingMetres: Positive,
  }),
  /** How actors listen for running engines, and when one they got used to draws them again. */
  engine: strictObject({
    listenSimSeconds: PositiveSimSeconds,
    /** How far from where it was last heard. */
    renewMetres: Positive,
    /** Or how many times as far as it carried then. */
    renewRadiusFactor: pipe(number(), minValue(1)),
  }),
  /** How long a noise stays audible to actors after it is emitted. */
  noiseLifetimeSimSeconds: PositiveSimSeconds,
  /**
   * The actor voice-pitch law (`packages/deadvox/DESIGN.md`, "Audio"), as multiples of the old law's pitch √(reference height ÷ body
   * height) at the smallest pooled body. One law covers the whole figure pool, so it lives here, not on an actor type.
   */
  actorVoice: strictObject({
    oldLawReferenceHeightMetres: Positive,
    smallestAnchorMultiplier: Positive,
    clampMultiplier: pipe(
      strictObject({ min: Positive, max: Positive }),
      check(({ min, max }) => min <= max, 'min must not exceed max'),
    ),
  }),
  light: strictObject({
    playerDaySightScale: Fraction,
    /** Reduce how far actors investigate non-player light sources. */
    lureRangeScale: Fraction,
    throwMaxDistanceMetres: Positive,
    throwChargeSimSeconds: PositiveSimSeconds,
    throwMinimumHoldSimSeconds: PositiveSimSeconds,
    throwStanceDropHoldRealSeconds: Positive,
    wornLightToggleHoldRealSeconds: Positive,
    renderedBeamLimit: pipe(Count, minValue(2)),
    /** Powered fixtures drawn as lights at once, nearest the camera first; the rest stay dark. */
    renderedFixtureLimit: pipe(Count, minValue(1)),
    /** Burning terrain uses fixture slots, so its nearest cells never expand the point-light budget. */
    terrainFire: strictObject({
      color: Color,
      intensity: Positive,
      radiusMetres: Positive,
      flame: strictObject({
        coreColor: Color,
        heightMetres: Positive,
        opacity: Fraction,
        radiusMetres: Positive,
        tipColor: Color,
      }),
    }),
    /**
     * Item-lamp pool budgets: even inactive shadow slots cost shader samplers and varyings.
     */
    heldLamps: pipe(Count, minValue(1)),
    droppedLamps: pipe(Count, minValue(1)),
    capsuleShadow: strictObject({
      mobsPerLight: pipe(Count, minValue(1)),
      capsulesPerMob: pipe(Count, minValue(1)),
      emitterRadiusMetres: Positive,
    }),
    itemShadow: strictObject({
      faceSize: pipe(Count, minValue(1)),
      bias: number(),
      normalBiasMetres: NonNegative,
      radius: Positive,
      nearMetres: Positive,
    }),
    throwArmSpeedMetresPerRealSecond: Positive,
    throwArmEnergyJoules: Positive,
    /**
     * A light set down: the height an actor's sight line aims at, and the drawn point light's lift when its model
     * has no flame to shine from, high enough that the near-field falloff reaches nearby surfaces.
     */
    groundLight: strictObject({ senseHeightMetres: Positive, renderLiftMetres: Positive }),
    /**
     * Light at a point, in the renderer's light units (`packages/deadvox/DESIGN.md`, "Light"): the distance decay and near-field
     * offset every punctual light is drawn and measured with, and the least light a page or sign needs to be read.
     * `reach` sizes the per-lamp wall-reach grid the picture drops light by: blocks per cell and the farthest it
     * extends from a lamp (`packages/engine/src/core/lampReach.ts`, `LampReachCache`).
     */
    illumination: strictObject({
      pointDecay: NonNegative,
      nearFieldMetres: NonNegative,
      readingThreshold: Positive,
      reach: strictObject({
        cellBlocks: pipe(Count, minValue(1)),
        rangeMetres: Positive,
        /** Shared sight-ray budget for discovering item-light receivers over successive frames. */
        viewRaysPerFrame: pipe(Count, minValue(1)),
        /** Receiver scans and ray walks share a budget so surface-heavy slices cannot monopolize a frame. */
        viewBuildWorkPerFrame: pipe(Count, minValue(1)),
      }),
    }),
  }),
});
