import type { Registry } from './content.ts';
import type { EngineVoiceDef, TyreVoiceDef } from './schema/vehicleVoices.ts';
import type { SimRate } from './time.ts';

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
  readonly engine: EngineSoundState;
  readonly wheels: readonly WheelSoundState[];
}

/** The voices of the parts a vehicle is built from; a part without voice data adds none, so a build without any is silent. */
export interface VehicleVoices {
  readonly engine?: EngineVoiceDef;
  /** Indexed like `VehicleSoundState.wheels`; a wheel whose part has no voice is undefined. */
  readonly wheels: readonly (TyreVoiceDef | undefined)[];
}

/** What an engine synth sets, all in hertz or as gains. */
export interface EngineParams {
  readonly harmonics: readonly number[];
  readonly firingHz: number;
  /** The loudness of the tone and of the breath. */
  readonly toneGain: number;
  readonly breathGain: number;
  readonly cutoffHz: number;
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
  const engine = fittedParts.map((part) => items.get(part)?.vehicle?.engineVoice).find((voice) => voice !== undefined);
  return {
    ...(engine ? { engine } : {}),
    wheels: wheelParts.map((part) => (part === undefined ? undefined : items.get(part)?.vehicle?.tyreVoice)),
  };
};

/** How often a four-stroke engine fires: each cylinder once in two revolutions. */
export const firingHz = (revolutionRate: SimRate, cylinders: number): number => (revolutionRate * cylinders) / 2;

/**
 * The engine's tone and breath at `state`: the firing frequency follows the engine speed, and the loudness and the
 * brightness follow the load and the speed together, so an engine coasting at high speed is still raised and an idling
 * one stays audible.
 */
export const engineParams = (voice: EngineVoiceDef, { revolutionRate, load }: EngineSoundState): EngineParams => {
  const speedShare = clamp01((revolutionRate - voice.idleSimRpm) / (voice.redlineSimRpm - voice.idleSimRpm));
  const effort = (clamp01(load) + speedShare) / 2;
  const loudness = lerp(voice.gain.idle, voice.gain.full, effort);
  return {
    harmonics: voice.harmonics,
    firingHz: firingHz(revolutionRate, voice.cylinders),
    toneGain: loudness * (1 - voice.breath),
    breathGain: loudness * voice.breath,
    cutoffHz: lerp(voice.cutoffHz.idle, voice.cutoffHz.full, effort),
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

/** What the vehicle's voices set at `state`; a voice its parts do not carry is absent, which is silence. */
export const vehicleVoiceParams = (voices: VehicleVoices, state: VehicleSoundState): VehicleVoiceParams => {
  const tyres = tyreParams(voices.wheels, state.wheels);
  return {
    ...(voices.engine ? { engine: engineParams(voices.engine, state.engine) } : {}),
    ...(tyres ? { tyres } : {}),
  };
};
