import type { Registry } from './content.ts';
import type { EngineVoiceDef, TyreVoiceDef } from './schema/vehicleVoices.ts';
import { type SimRate, simPerMinute } from './time.ts';

/** How hard and how fast the engine runs, as the sound reads it. */
export interface EngineSoundState {
  /** Crankshaft revolutions per sim second. */
  readonly revolutionRate: SimRate;
  /** 0 closed throttle to 1 full load. */
  readonly load: number;
}

/** What one wheel does to the ground, as the sound reads it. */
export interface WheelSoundState {
  readonly contact: boolean;
  /** How fast the tyre rolls over the ground, in metres per sim second. */
  readonly rollSpeed: number;
  /** 0 gripping to 1 sliding. */
  readonly slip: number;
  /** The footstep event of the block under the wheel, when it is known; see `TyreVoiceDef`, `grounds`. */
  readonly ground: string | undefined;
}

/**
 * What a vehicle sounds from, in plain numbers. Whatever drives the vehicle fills it, and the voices read nothing
 * else, so a stand-in and the real driveline and tyre models feed one voice alike.
 */
export interface VehicleSoundState {
  /** Undefined while the engine does not run, which is silence: only a running engine has a speed and a load to sound. */
  readonly engine: EngineSoundState | undefined;
  readonly wheels: readonly WheelSoundState[];
}

/** An engine part's voice with the range of engine speeds the part itself runs in, which the voice's shares are read against. */
interface EngineSource {
  readonly voice: EngineVoiceDef;
  /** Crankshaft revolutions per sim second at idle and at the redline. */
  readonly idle: SimRate;
  readonly redline: SimRate;
  /** Whether the build is short of its silencer. */
  readonly open?: boolean;
}

/** The voices of the parts a vehicle is built from; a part without voice data adds none, so a build without any is silent. */
export interface VehicleVoices {
  readonly engine?: EngineSource;
  /** Indexed like `VehicleSoundState.wheels`; a wheel whose part has no voice is undefined. */
  readonly wheels: readonly (TyreVoiceDef | undefined)[];
}

/**
 * What an engine synth is set to: the voice, which stays the same while the engine sounds, and the targets its sources
 * move towards. Gains are linear; the pulse's angles are in crank degrees.
 */
export interface EngineParams {
  readonly voice: EngineVoiceDef;
  /** Crankshaft revolutions per sim second; every source of the engine locks to its phase. */
  readonly revolutionRate: SimRate;
  /** The part's own idle and redline, which the engine's surge is measured against. */
  readonly idleRate: SimRate;
  readonly redlineRate: SimRate;
  readonly attackDegrees: number;
  readonly decayDegrees: number;
  readonly pulseGain: number;
  /** What the exhaust is raised by against the rest of the engine, and how much of its pipe's ring it keeps. */
  readonly exhaustGain: number;
  readonly pipeMix: number;
  readonly turbulence: number;
  readonly intakeGain: number;
  readonly mechanicalGain: number;
  readonly knockGain: number;
  /** The fuel-cut airflow and the tone at an order of the crank, which replace the firing off the throttle at speed. */
  readonly airflowGain: number;
  readonly overrunToneGain: number;
  /** The chance of a backfire each cycle. */
  readonly popChance: number;
  /** Where the turbo's spool is heading, 0 to 1. */
  readonly spoolTarget: number;
  /** Each whine's gain, in the voice's order. */
  readonly whineGains: readonly number[];
  readonly level: number;
}

/** What a tyre synth sets: a band of roll noise and a band of squeal. */
export interface TyreParams {
  readonly rollGain: number;
  readonly rollHz: number;
  readonly rollQ: number;
  readonly squealGain: number;
  readonly squealHz: number;
  readonly squealQ: number;
}

export interface VehicleVoiceParams {
  readonly engine?: EngineParams;
  readonly tyres?: TyreParams;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

const lerp = (from: number, to: number, share: number): number => from + (to - from) * share;

/** The voices of the parts fitted to a vehicle; `wheelParts` names each wheel's part in the order its sound state has them. */
export const voicesOfParts = (
  { items }: Pick<Registry, 'items'>,
  fittedParts: readonly string[],
  wheelParts: readonly (string | undefined)[],
): VehicleVoices => {
  const engine = fittedParts
    .map((part) => items.get(part)?.vehicle)
    .find((vehicle) => vehicle?.engineVoice && vehicle.engine);
  return {
    ...(engine?.engineVoice && engine.engine
      ? {
          engine: {
            voice: engine.engineVoice,
            idle: simPerMinute(engine.engine.idleRevs),
            redline: simPerMinute(engine.engine.redlineRevs),
          },
        }
      : {}),
    wheels: wheelParts.map((part) => (part === undefined ? undefined : items.get(part)?.vehicle?.tyreVoice)),
  };
};

/**
 * The engine at `state`: the load and the speed set each source's level and the pulse's sharpness, while the
 * resonances are the voice's own and never follow the revs. Off the throttle at speed the fuel is cut, and the firing
 * gives way to airflow and the overrun tone.
 */
export const engineParams = (
  { voice, idle, redline, open = false }: EngineSource,
  { revolutionRate, load }: EngineSoundState,
): EngineParams => {
  const speedShare = clamp01((revolutionRate - idle) / (redline - idle));
  const loaded = clamp01(load);
  const opened = loaded ** voice.loadExponent;
  const { pulse, intake, mechanical, knock, overrun } = voice;
  const cut = (1 - clamp01(loaded / overrun.closedThrottle)) * speedShare;
  return {
    voice,
    revolutionRate,
    idleRate: idle,
    redlineRate: redline,
    attackDegrees: lerp(pulse.attackDegrees.idle, pulse.attackDegrees.redline, speedShare),
    decayDegrees: lerp(pulse.decayDegrees.idle, pulse.decayDegrees.redline, speedShare),
    pulseGain: lerp(pulse.gain.off, pulse.gain.full, loaded) * (1 - cut),
    exhaustGain: open ? 10 ** (voice.openExhaust.gainDb / 20) : 1,
    pipeMix: voice.pipe.mix * (open ? voice.openExhaust.mixScale : 1),
    turbulence: voice.turbulence.depth * opened,
    intakeGain: lerp(intake.gain.off, intake.gain.full, loaded) * (1 - cut),
    mechanicalGain: lerp(mechanical.gain.off, mechanical.gain.full, loaded),
    knockGain: (knock ? lerp(knock.gain.off, knock.gain.full, opened) : 0) * (1 - cut),
    airflowGain: overrun.airflow * cut,
    overrunToneGain: overrun.tone * cut,
    popChance: (overrun.pops?.chance ?? 0) * cut,
    spoolTarget: loaded,
    whineGains: voice.whines.map(({ gain }) => lerp(gain.off, gain.full, loaded)),
    level: voice.level,
  };
};

/**
 * One tyre's sound: louder with speed, on the ground its block names, and squealing with slip. A wheel in the air makes
 * none, and keeps the band it will sound in when it lands.
 */
const wheelSound = (voice: TyreVoiceDef, { contact, rollSpeed, slip, ground }: WheelSoundState): TyreParams => {
  const on = (ground === undefined ? undefined : voice.grounds?.[ground]) ?? voice.ground;
  const speedShare = contact ? clamp01(Math.abs(rollSpeed) / voice.fullSpeedMetresPerSimSecond) : 0;
  const { onsetSlip, fullSlip } = voice.squeal;
  const slipShare = clamp01((slip - onsetSlip) / (fullSlip - onsetSlip));
  return {
    rollGain: on.gain * speedShare,
    rollHz: on.bandHz + on.riseHz * speedShare,
    rollQ: on.q,
    squealGain: voice.squeal.gain * on.squeal * slipShare * Math.sqrt(speedShare),
    squealHz: voice.squeal.hz,
    squealQ: voice.squeal.q,
  };
};

/**
 * All the wheels' tyre noise as one voice, since a car's tyres are heard as one: the loudness is the mean over the
 * wheels that have a voice, so airborne wheels take their share away, the roll band is the mean of the wheels weighted
 * by their loudness, and the squeal is the loudest wheel's.
 */
export const tyreParams = (
  voices: VehicleVoices['wheels'],
  wheels: VehicleSoundState['wheels'],
): TyreParams | undefined => {
  const sounds = voices.flatMap((voice, index) => {
    const state = wheels[index];
    return voice && state ? [wheelSound(voice, state)] : [];
  });
  const [first, ...rest] = sounds;
  if (!first) {
    return undefined;
  }
  const rolling = sounds.reduce((sum, { rollGain }) => sum + rollGain, 0);
  const weightOf = ({ rollGain }: TyreParams): number => (rolling > 0 ? rollGain : 1);
  const totalWeight = sounds.reduce((sum, sound) => sum + weightOf(sound), 0);
  const weighted = (pick: (sound: TyreParams) => number): number =>
    sounds.reduce((sum, sound) => sum + pick(sound) * weightOf(sound), 0) / totalWeight;
  const loudest = rest.reduce((best, sound) => (sound.squealGain > best.squealGain ? sound : best), first);
  return {
    rollGain: rolling / sounds.length,
    rollHz: weighted(({ rollHz }) => rollHz),
    rollQ: weighted(({ rollQ }) => rollQ),
    squealGain: loudest.squealGain,
    squealHz: loudest.squealHz,
    squealQ: loudest.squealQ,
  };
};

/**
 * What the vehicle's voices set at `state`; a voice its parts do not carry is absent, which is silence, and so is the
 * engine's while it does not run.
 */
export const vehicleVoiceParams = (voices: VehicleVoices, state: VehicleSoundState): VehicleVoiceParams => {
  const tyres = tyreParams(voices.wheels, state.wheels);
  return {
    ...(voices.engine && state.engine ? { engine: engineParams(voices.engine, state.engine) } : {}),
    ...(tyres ? { tyres } : {}),
  };
};
