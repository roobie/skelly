/** A sample-by-sample filter or source: each call is one sample. */
export type Step = (input: number) => number;

const TWO_PI = 2 * Math.PI;

export const whiteNoise = (): number => Math.random() * 2 - 1;

/** The pole of a one-pole filter with its corner at `hz`. */
const poleOf = (hz: number, rate: number): number => Math.exp((-TWO_PI * hz) / rate);

/** A one-pole lowpass. */
export const lowpass = (hz: number, rate: number): Step => {
  const pole = poleOf(hz, rate);
  let held = 0;
  return (input) => {
    held = input * (1 - pole) + pole * held;
    return held;
  };
};

/** Removes the steady part of a signal: pulses that are all one sign carry one, and it would eat the headroom. */
export const blockSteady = (hz: number, rate: number): Step => {
  const pole = poleOf(hz, rate);
  let before = 0;
  let held = 0;
  return (input) => {
    held = input - before + pole * held;
    before = input;
    return held;
  };
};

/**
 * The highest corner and the most damping a state-variable filter keeps stable at; modded data may ask for more, and
 * the filter then runs at these instead of blowing up.
 */
const BANDPASS_RATE_SHARE = 1 / 8;
const BANDPASS_MAX_DAMPING = 1.5;

/** A band of noise or signal around `hz`, peak gain 1 at its centre: a state-variable filter. */
export const bandpass = (hz: number, q: number, rate: number): Step => {
  const coefficient = 2 * Math.sin(Math.PI * Math.min(hz / rate, BANDPASS_RATE_SHARE));
  const damping = Math.min(1 / q, BANDPASS_MAX_DAMPING);
  let low = 0;
  let band = 0;
  return (input) => {
    low += coefficient * band;
    const high = input - low - damping * band;
    band += coefficient * high;
    return band * damping;
  };
};

/** A pipe that rings: a delay of `lengthSamples` whose echo loses its highs above `dampingHz` each trip round. */
export interface Pipe {
  /** Takes in a sample and gives the pipe's sound at that moment, which includes the sample itself. */
  readonly step: Step;
}

export const pipeOf = (lengthSamples: number, feedback: number, dampingHz: number, rate: number): Pipe => {
  const echoes = new Float32Array(Math.max(1, Math.round(lengthSamples)));
  const pole = poleOf(dampingHz, rate);
  let at = 0;
  let damped = 0;
  return {
    step: (input) => {
      const back = echoes[at] ?? 0;
      damped = back * (1 - pole) + pole * damped;
      const out = input + feedback * damped;
      echoes[at] = out;
      at = (at + 1) % echoes.length;
      return out;
    },
  };
};

/**
 * A slow, random wander of mean 0 and a spread near 1, from noise lowpassed at `hz`, so a cylinder drifts cycle to
 * cycle and not sample to sample.
 */
export const wander = (hz: number, rate: number): (() => number) => {
  const pole = poleOf(hz, rate);
  const spread = Math.sqrt((1 - pole) / (1 + pole) / 3);
  let held = 0;
  return () => {
    held = whiteNoise() * (1 - pole) + pole * held;
    return held / (SPREAD_SIGMAS * spread);
  };
};

/** How many standard deviations of the wander fill its range of 1. */
const SPREAD_SIGMAS = 3;

/** The share of the way round a cycle a phase is at, from 0 up to but not including 1. */
export const cycleShare = (phase: number): number => phase - Math.floor(phase);

/** The share of the way to its target a value goes in `stepSeconds` when it takes `timeConstant` seconds to cover most of it. */
export const approachShare = (stepSeconds: number, timeConstant: number): number =>
  1 - Math.exp(-stepSeconds / timeConstant);
