import {
  array,
  check,
  type InferOutput,
  integer,
  maxLength,
  maxValue,
  minLength,
  minValue,
  number,
  optional,
  pipe,
  record,
  strictObject,
} from 'valibot';
import { Fraction, Id, NonNegative, Positive, SimPerMinute } from './primitives.ts';

/** How many harmonics of the firing frequency an engine voice may stack; more than this is not an engine's tone. */
export const MAX_ENGINE_HARMONICS = 8;

/**
 * How an engine part sounds, synthesized live from its speed and load. The tone is the firing frequency
 * (`packages/engine/src/core/vehicleSound.ts`, `firingHz`) and its harmonics; the rest is breath and the filter that dulls it.
 */
export const EngineVoiceSchema = pipe(
  strictObject({
    cylinders: pipe(number(), integer(), minValue(1), maxValue(16)),
    /** Authored in revolutions per sim minute; read as a rate per sim second, like a gun's `roundsPerSimMinute`. */
    idleSimRpm: SimPerMinute,
    redlineSimRpm: SimPerMinute,
    /** The gain of each harmonic of the firing frequency, the fundamental first; a hollow voice has few, a rasping one many. */
    harmonics: pipe(array(Fraction), minLength(1), maxLength(MAX_ENGINE_HARMONICS)),
    /** The share of the voice that is intake and exhaust noise rather than tone. */
    breath: Fraction,
    /** The lowpass cutoff over the tone, from an engine idling unloaded to one at redline under full load. */
    cutoffHz: strictObject({ idle: Positive, full: Positive }),
    /** The loudness, over the same span. */
    gain: strictObject({ idle: Fraction, full: Fraction }),
  }),
  check(({ idleSimRpm, redlineSimRpm }) => redlineSimRpm > idleSimRpm, 'the redline must lie above the idle'),
);

export type EngineVoiceDef = InferOutput<typeof EngineVoiceSchema>;

/** How a tyre sounds rolling over one kind of ground. */
const GroundVoiceSchema = strictObject({
  /** The loudness of the roll noise at full rolling speed. */
  gain: Fraction,
  /** The centre of the noise band at rest: a high hiss on a hard road, a low rumble on loose ground. */
  bandHz: Positive,
  /** The band's width as a quality factor; low is broad. */
  q: Positive,
  /** How far the band's centre climbs at full rolling speed. */
  riseHz: NonNegative,
  /** How much of the squeal a tyre can raise on this ground: loose ground slides without squealing. */
  squeal: Fraction,
});

export type GroundVoiceDef = InferOutput<typeof GroundVoiceSchema>;

/** How a wheel's tyre sounds on the ground and when it loses grip; every wheel of a car sounds alike under one voice. */
export const TyreVoiceSchema = pipe(
  strictObject({
    /** The rolling speed at which the roll noise is at its full level. */
    fullSpeedMetresPerSimSecond: Positive,
    /** The ground that no row of `grounds` names. */
    ground: GroundVoiceSchema,
    /** The ground by the footstep event of the block under the wheel, so each ground sounds as it steps. */
    grounds: optional(record(Id, GroundVoiceSchema)),
    squeal: strictObject({
      hz: Positive,
      /** The squeal's band width as a quality factor; a high one is a thin, whistling note. */
      q: Positive,
      gain: Fraction,
      /** The slip at which squealing starts, and the slip at which it is at full level. */
      onsetSlip: Fraction,
      fullSlip: Fraction,
    }),
  }),
  check(({ squeal }) => squeal.fullSlip > squeal.onsetSlip, 'squealing must reach full level above its onset'),
);

export type TyreVoiceDef = InferOutput<typeof TyreVoiceSchema>;
