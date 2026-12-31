import {
  array,
  check,
  gtValue,
  type InferOutput,
  integer,
  maxLength,
  maxValue,
  minLength,
  minValue,
  number,
  optional,
  picklist,
  pipe,
  record,
  strictObject,
} from 'valibot';
import { Fraction, Id, NonNegative, Positive } from './primitives.ts';

/** How many fixed resonances of the body an engine voice may carry; the synth has this many filters. */
export const MAX_ENGINE_BODY_RESONANCES = 2;

/** How many cylinders an engine fires, how many pipe lengths it rings, and how many whines it carries. */
const MAX_ENGINE_CYLINDERS = 16;
const MAX_PIPE_LENGTHS = 3;
const MAX_ENGINE_WHINES = 4;

/** A pipe that gave all of a pulse back would ring for ever. */
const MAX_PIPE_FEEDBACK = 0.95;

/** A value at idle and at redline, and a value off the throttle and at full load; each is read between its two ends. */
const PerRevs = strictObject({ idle: Positive, redline: Positive });
const PerLoad = strictObject({ off: NonNegative, full: NonNegative });

/** A gear's whine follows its shaft speed, so it has an order of the crankshaft's; a turbo's has a pitch and a lag. */
const WhineSchema = pipe(
  strictObject({
    kind: picklist(['gear', 'turbo']),
    gain: PerLoad,
    /** Gear: how many times the crankshaft's rate the whine runs at, the gear teeth times the shaft's ratio. */
    order: optional(Positive),
    /** Turbo: the pitch at full spool. */
    hz: optional(Positive),
    /** Turbo: how slowly the spool follows the throttle, since it follows its own speed and not the crank's. */
    lagRealSeconds: optional(Positive),
    /** Turbo: the share of its full pitch the whistle starts from at rest. */
    spoolFloor: optional(Fraction),
  }),
  check(({ kind, order }) => kind !== 'gear' || order !== undefined, 'a gear whine needs an order'),
  check(
    ({ kind, hz, lagRealSeconds, spoolFloor }) =>
      kind !== 'turbo' || (hz !== undefined && lagRealSeconds !== undefined && spoolFloor !== undefined),
    'a turbo whine needs a pitch, a lag and a floor',
  ),
);

/**
 * How an engine part sounds, synthesized live from its speed and load. Every part of the sound locks to one crank
 * phase: a pressure pulse per cylinder, shaped in crank angle, summed per bank into a fixed pipe, with intake,
 * mechanical, knock, overrun and whine voices beside it. Nothing that resonates follows the revs, which is what makes
 * an engine read big rather than toy-like.
 */
export const EngineVoiceSchema = pipe(
  strictObject({
    cylinders: pipe(number(), integer(), minValue(1), maxValue(MAX_ENGINE_CYLINDERS)),
    /** The bank each cylinder sits on, in firing order; a V engine fires its banks in the order that gives its burble. */
    firingBanks: optional(array(pipe(number(), integer(), minValue(0), maxValue(1)))),
    /** The loudness of the whole engine, so a big one is louder than a small one. */
    level: Fraction,
    /** How far each cylinder's firing time and force stay off an even spread, as a share of the firing interval and of the force. */
    unevenness: strictObject({ timing: Fraction, gain: Fraction }),
    /** How far each cylinder's time and force wander cycle to cycle, slowly: the noise they follow is lowpassed at `hz`. */
    wobble: strictObject({ timing: Fraction, gain: Fraction, hz: Positive }),
    /** One cylinder's pressure pulse: how fast it rises and how fast it dies, in crank degrees, narrow at idle. */
    pulse: strictObject({
      attackDegrees: PerRevs,
      decayDegrees: PerRevs,
      gain: PerLoad,
      /** The pulses are all of one sign, and below this nothing of them is heard; their steady part and lowest tones go. */
      lowCutHz: Positive,
    }),
    /**
     * Noise on the pulses that load opens up, lowpassed at `hz`, and how much a surge in the revs adds to it, up to `max`
     * times the pulses.
     */
    turbulence: strictObject({
      depth: Fraction,
      surge: NonNegative,
      /** How long a surge in the revs lingers in the turbulence. */
      surgeRealSeconds: Positive,
      hz: Positive,
      max: Positive,
    }),
    /** Air drawn in on each firing: loud on the throttle, quiet off it, and `valveDepth` of it follows the valves' opening. */
    intake: strictObject({ gain: PerLoad, hz: Positive, valveDepth: Fraction }),
    /** The valvetrain and the combustion's rattle, a band of noise that changes little with the revs. */
    mechanical: strictObject({ gain: PerLoad, hz: Positive, q: Positive }),
    /** A diesel's knock: a burst of noise on each firing, sharp in crank degrees. */
    knock: optional(strictObject({ gain: PerLoad, hz: Positive, q: Positive, decayDegrees: Positive })),
    /** With the throttle closed at speed the fuel is cut: airflow noise and a tone at an order of the crank replace the firing. */
    overrun: strictObject({
      /** The throttle share under which the engine counts as off the throttle, and so cuts its fuel at speed. */
      closedThrottle: pipe(number(), gtValue(0), maxValue(1)),
      airflow: NonNegative,
      airflowHz: Positive,
      tone: NonNegative,
      /** The tone's pitch as a multiple of the crankshaft's rate. */
      toneOrder: Positive,
      /** Backfires that thin out as the revs fall: the chance of a pop each cycle, how much of it each pop leaves, its force. */
      pops: optional(
        strictObject({ chance: Fraction, thinning: Fraction, gain: NonNegative, decayRealSeconds: Positive }),
      ),
    }),
    /** The exhaust as pipes that ring: each length is a resonance that stays where it is as the revs change. */
    pipe: strictObject({
      lengthsMetres: pipe(array(Positive), minLength(1), maxLength(MAX_PIPE_LENGTHS)),
      /** How much of a pulse comes round again, and how fast the pipe's walls and muffler take its highs away. */
      feedback: pipe(number(), minValue(0), maxValue(MAX_PIPE_FEEDBACK)),
      dampingHz: Positive,
      /** The short pipe each bank gives its pulses to before they meet in the shared one. */
      bankLengthMetres: Positive,
      /** How much of the pipe's ring is heard against the pulses themselves. */
      mix: Fraction,
    }),
    /** With no silencer the exhaust is this much louder, and keeps this share of the pipe's ring against its pulses. */
    openExhaust: strictObject({ gainDb: number(), mixScale: Fraction }),
    /** The resonances of the body and cab, which stay where they are; a bigger body sits lower and wider. */
    body: pipe(
      array(strictObject({ hz: Positive, q: Positive, gainDb: number() })),
      maxLength(MAX_ENGINE_BODY_RESONANCES),
    ),
    /** The low band below `hz` made audible on a small speaker by the harmonics a clipped copy of it adds. */
    virtualBass: strictObject({
      hz: Positive,
      gain: NonNegative,
      /** How hard the band is clipped, and how many times its corner the clipped band's harmonics reach. */
      drive: Positive,
      reach: pipe(number(), gtValue(1)),
    }),
    /** Below this nothing of an engine is heard, but its energy would eat the headroom of the mix. */
    subCutHz: Positive,
    /** Noise through a narrow band is quiet, so each noise source is made up by this much against the pulses. */
    noiseMakeup: Positive,
    /** How fast combustion and knock noise open up with load: slowly at first, as a throttle's airflow does. */
    loadExponent: Positive,
    /** What reaches a driver sitting in the car: the firewall and bonnet take the highs away and some of the level. */
    cabin: strictObject({ lowpassHz: Positive, gain: Fraction }),
    whines: pipe(array(WhineSchema), maxLength(MAX_ENGINE_WHINES)),
    /** How slowly the revs follow the throttle, the flywheel's mass. */
    inertiaRealSeconds: Positive,
  }),
  check(
    ({ cylinders, firingBanks }) => firingBanks === undefined || firingBanks.length === cylinders,
    'a bank is named for every cylinder',
  ),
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
