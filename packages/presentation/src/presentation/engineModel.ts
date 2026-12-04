import type { EngineParams } from '@skelly/engine/sound';
import {
  approachShare,
  bandpass,
  blockSteady,
  cycleShare,
  lowpass,
  type Pipe,
  pipeOf,
  type Step,
  wander,
  whiteNoise,
} from './engineDsp.ts';

/** What an engine moves towards: the engine's params without the voice, which is set once. */
export type EngineTargets = Omit<EngineParams, 'voice' | 'revolutionRate'> & { readonly revolutionRate: number };
type EngineVoice = EngineParams['voice'];

/** An engine cycle is two turns of the crankshaft. */
const DEGREES_PER_CYCLE = 720;
const SPEED_OF_SOUND_METRES_PER_SECOND = 343;
/** The wander of a cylinder's time and force is noise lowpassed here, so it drifts over cycles and not samples. */
const WANDER_HZ = 20;
/** The turbulence on the pulses is noise lowpassed here. */
const TURBULENCE_HZ = 2000;
/** Noise through a narrow band is quiet, so each noise source is made up by this much against the pulses. */
const NOISE_MAKEUP = 3;
/** How long a backfire's pulse lasts before the pipe takes it over. */
const POP_SECONDS = 0.004;
/** How fast a source follows its target, apart from the revs and the turbo, which have their own. */
const FOLLOW_SECONDS = 0.05;
/** How long a surge in the revs is remembered, and the pulse envelope's tail that is still worth computing, in decays. */
const SURGE_SECONDS = 0.3;
const TAIL_DECAYS = 8;
/** Golden-ratio steps give each cylinder its own fixed deviation without repeating one. */
const TIMING_STEP = 0.754_877_666_2;
const FORCE_STEP = 0.618_033_988_7;
/** The spool lifts the turbo's pitch from a share of its full pitch at rest. */
const SPOOL_FLOOR = 0.15;

const deviationOf = (index: number, step: number): number => cycleShare(index * step + 0.5) * 2 - 1;

interface Cylinder {
  readonly bank: number;
  /** Where in the cycle the cylinder fires, as a share, before its wander. */
  readonly fires: number;
  readonly force: number;
  readonly drift: () => number;
  readonly sway: () => number;
}

const cylindersOf = (voice: EngineVoice, rate: number): Cylinder[] =>
  Array.from({ length: voice.cylinders }, (_, index) => ({
    bank: voice.firingBanks?.[index] ?? 0,
    fires: (index + voice.unevenness.timing * deviationOf(index, TIMING_STEP)) / voice.cylinders,
    force: 1 + voice.unevenness.gain * deviationOf(index, FORCE_STEP),
    drift: wander(WANDER_HZ, rate),
    sway: wander(WANDER_HZ, rate),
  }));

/** The pulse's envelope in crank degrees: a rise and a fall, scaled to peak at 1. */
const pulseEnvelope = (attackDegrees: number, decayDegrees: number): ((degrees: number) => number) => {
  const peakAt = attackDegrees * Math.log((attackDegrees + decayDegrees) / attackDegrees);
  const peak = (1 - Math.exp(-peakAt / attackDegrees)) * Math.exp(-peakAt / decayDegrees);
  return (degrees) => ((1 - Math.exp(-degrees / attackDegrees)) * Math.exp(-degrees / decayDegrees)) / peak;
};

interface Whine {
  readonly kind: 'gear' | 'turbo';
  readonly order: number;
  readonly hz: number;
  readonly lagRealSeconds: number;
  turned: number;
}

const whinesOf = (voice: EngineVoice): Whine[] =>
  voice.whines.map((whine) => ({
    kind: whine.kind,
    order: whine.order ?? 0,
    hz: whine.hz ?? 0,
    lagRealSeconds: whine.lagRealSeconds ?? 1,
    turned: 0,
  }));

/** An engine's sound as a function of its targets, one block at a time, with no audio API in it. */
export interface EngineModel {
  /** Sets where the engine heads; `first` sets it there at once, since there is no earlier sound to glide from. */
  readonly aim: (targets: EngineTargets, first: boolean) => void;
  readonly render: (out: Float32Array) => void;
}

export const createEngineModel = (voice: EngineVoice, rate: number): EngineModel => {
  const cylinders = cylindersOf(voice, rate);
  const banks = Math.max(1, ...cylinders.map(({ bank }) => bank + 1));
  const bankSums = new Float64Array(banks);
  const pipeLength = (metres: number): number => (2 * metres * rate) / SPEED_OF_SOUND_METRES_PER_SECOND;
  const { feedback, dampingHz, mix } = voice.pipe;
  const bankPipes: Pipe[] = Array.from({ length: banks }, () =>
    pipeOf(pipeLength(voice.pipe.bankLengthMetres), feedback, dampingHz, rate),
  );
  const mainPipes = voice.pipe.lengthsMetres.map((metres) => pipeOf(pipeLength(metres), feedback, dampingHz, rate));
  const steady = blockSteady(voice.pulse.lowCutHz, rate);
  const turbulenceNoise = lowpass(TURBULENCE_HZ, rate);
  const intakeNoise = lowpass(voice.intake.hz, rate);
  const rattle = bandpass(voice.mechanical.hz, voice.mechanical.q, rate);
  const knockBand: Step | undefined = voice.knock && bandpass(voice.knock.hz, voice.knock.q, rate);
  const airflowNoise = lowpass(voice.overrun.airflowHz, rate);
  const whines = whinesOf(voice);
  const popFall = Math.exp(-1 / (POP_SECONDS * rate));
  const blockSeconds = (n: number): number => n / rate;

  let aimed: EngineTargets | undefined;
  let current: EngineTargets | undefined;
  let revs = 0;
  let phase = 0;
  let surge = 0;
  let popping = 1;
  let pop = 0;
  let spool = 0;
  let envelope = pulseEnvelope(1, 1);
  let tone = 0;

  const follow = (from: number, to: number, share: number): number => from + (to - from) * share;

  const smooth = (seconds: number, inertia: number): void => {
    if (!(aimed && current)) {
      return;
    }
    const share = approachShare(seconds, FOLLOW_SECONDS);
    const next = (name: keyof EngineTargets): number => follow(current![name] as number, aimed![name] as number, share);
    const lastRevs = revs;
    revs = follow(revs, aimed.revolutionRate, approachShare(seconds, inertia));
    const rise = Math.max(0, revs - lastRevs) / seconds / (voice.redlineSimRpm - voice.idleSimRpm);
    surge = follow(surge, rise, approachShare(seconds, SURGE_SECONDS));
    current = {
      ...aimed,
      revolutionRate: revs,
      attackDegrees: next('attackDegrees'),
      decayDegrees: next('decayDegrees'),
      pulseGain: next('pulseGain'),
      turbulence: next('turbulence'),
      intakeGain: next('intakeGain'),
      mechanicalGain: next('mechanicalGain'),
      knockGain: next('knockGain'),
      airflowGain: next('airflowGain'),
      overrunToneGain: next('overrunToneGain'),
      popChance: aimed.popChance,
      spoolTarget: aimed.spoolTarget,
      whineGains: aimed.whineGains.map((gain, index) => follow(current?.whineGains[index] ?? gain, gain, share)),
      level: next('level'),
    };
  };

  /** One sample of every cylinder's pulse into the bank sums, and the knock's envelope. */
  const fire = (state: EngineTargets): number => {
    bankSums.fill(0);
    let knockEnvelope = 0;
    const { knock } = voice;
    for (const cylinder of cylinders) {
      const at = cycleShare(phase - cylinder.fires - (voice.wobble.timing * cylinder.drift()) / voice.cylinders);
      const degrees = at * DEGREES_PER_CYCLE;
      if (degrees < TAIL_DECAYS * state.decayDegrees) {
        const force = Math.max(0, cylinder.force + voice.wobble.gain * cylinder.sway());
        bankSums[cylinder.bank] = (bankSums[cylinder.bank] ?? 0) + envelope(degrees) * force;
      }
      if (knock && degrees < TAIL_DECAYS * knock.decayDegrees) {
        knockEnvelope += Math.exp(-degrees / knock.decayDegrees);
      }
    }
    return knockEnvelope;
  };

  /** The exhaust: the banks' pulses, which a gust of turbulence and a backfire add to, ringing in the pipes. */
  const exhaust = (state: EngineTargets, gust: number): number => {
    let pulses = 0;
    for (const [bank, pipe] of bankPipes.entries()) {
      pulses += pipe.step(bankSums[bank] ?? 0) / banks;
    }
    const turbulence = Math.min(1.5, state.turbulence * (1 + surge * voice.turbulence.surge));
    const struck = pulses * state.pulseGain * Math.max(0, 1 + turbulence * gust) + pop;
    let rung = 0;
    for (const pipe of mainPipes) {
      rung += pipe.step(struck) / mainPipes.length;
    }
    return steady((1 - mix) * struck + mix * (1 - feedback) * rung);
  };

  /** A backfire at a cycle's start with the chance the engine has, thinning with each one while the fuel stays cut. */
  const backfire = (state: EngineTargets): void => {
    const { pops } = voice.overrun;
    if (!pops || state.popChance === 0) {
      popping = 1;
      return;
    }
    if (Math.random() < state.popChance * popping) {
      pop = pops.gain;
      popping *= pops.thinning;
    }
  };

  const whinesAt = (state: EngineTargets, seconds: number): number => {
    let heard = 0;
    whines.forEach((whine, index) => {
      const gain = state.whineGains[index] ?? 0;
      const gear = whine.kind === 'gear';
      const hz = gear ? whine.order * revs : whine.hz * (SPOOL_FLOOR + (1 - SPOOL_FLOOR) * spool);
      whine.turned = cycleShare(whine.turned + hz * seconds);
      heard += Math.sin(2 * Math.PI * whine.turned) * gain * (gear ? 1 : spool * spool);
    });
    return heard;
  };

  return {
    aim(targets, first) {
      aimed = targets;
      if (first || !current) {
        current = targets;
        revs = targets.revolutionRate;
      }
    },
    render(out) {
      if (!(aimed && current)) {
        out.fill(0);
        return;
      }
      smooth(blockSeconds(out.length), voice.inertiaRealSeconds);
      const state = current;
      spool = follow(spool, state.spoolTarget, approachShare(blockSeconds(out.length), spoolLag(voice)));
      envelope = pulseEnvelope(state.attackDegrees, state.decayDegrees);
      const step = 1 / rate;
      for (let n = 0; n < out.length; n++) {
        const last = phase;
        phase = cycleShare(phase + (revs * step) / 2);
        if (phase < last) {
          backfire(state);
        }
        pop *= popFall;
        const knockEnvelope = fire(state);
        const gust = turbulenceNoise(whiteNoise()) * NOISE_MAKEUP;
        const valves = 0.5 - 0.5 * Math.cos(2 * Math.PI * cycleShare(phase * voice.cylinders));
        const burst = Math.abs(Math.sin(Math.PI * voice.cylinders * phase)) ** 2;
        tone = cycleShare(tone + revs * voice.overrun.toneOrder * step);
        out[n] =
          state.level *
          (exhaust(state, gust) +
            NOISE_MAKEUP * state.intakeGain * (0.4 + 0.6 * valves) * intakeNoise(whiteNoise()) +
            NOISE_MAKEUP * state.mechanicalGain * burst * rattle(whiteNoise()) +
            NOISE_MAKEUP * state.knockGain * knockEnvelope * (knockBand?.(whiteNoise()) ?? 0) +
            NOISE_MAKEUP * state.airflowGain * airflowNoise(whiteNoise()) +
            state.overrunToneGain * Math.sin(2 * Math.PI * tone) +
            whinesAt(state, step));
      }
    },
  };
};

/** The turbo's lag, or the throttle's follow time when the voice has no turbo. */
const spoolLag = (voice: EngineVoice): number =>
  voice.whines.find(({ kind }) => kind === 'turbo')?.lagRealSeconds ?? FOLLOW_SECONDS;
