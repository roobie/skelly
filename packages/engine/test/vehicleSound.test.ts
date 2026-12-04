import { describe, expect, it } from 'vitest';
import type { EngineVoiceDef, TyreVoiceDef } from '../src/core/schema/vehicleVoices.ts';
import { simPerMinute } from '../src/core/time.ts';
import {
  engineParams,
  firingHz,
  type VehicleSoundState,
  type VehicleVoices,
  vehicleVoiceParams,
  voicesOfParts,
  type WheelSoundState,
} from '../src/core/vehicleSound.ts';

const engine: EngineVoiceDef = {
  cylinders: 4,
  idleSimRpm: simPerMinute(800),
  redlineSimRpm: simPerMinute(6000),
  harmonics: [0.5, 1, 0.5],
  breath: 0.25,
  cutoffHz: { idle: 600, full: 3000 },
  gain: { idle: 0.2, full: 0.8 },
};

/** The test's own ground row, named as a block's footstep event is. */
const LOOSE = 'footstep_loose';

const tyre: TyreVoiceDef = {
  fullSpeedMetresPerSimSecond: 20,
  ground: { gain: 0.4, bandHz: 1500, q: 1, riseHz: 500, squeal: 1 },
  grounds: { [LOOSE]: { gain: 0.5, bandHz: 250, q: 1, riseHz: 100, squeal: 0 } },
  squeal: { hz: 1000, q: 10, gain: 0.5, onsetSlip: 0.2, fullSlip: 0.8 },
};

const rolling: WheelSoundState = { contact: true, rollSpeed: 15, slip: 0, ground: undefined };
const airborne: WheelSoundState = { ...rolling, contact: false };

const stateOf = (wheels: readonly WheelSoundState[], perMinute = 3000, load = 0.5): VehicleSoundState => ({
  engine: { revolutionRate: simPerMinute(perMinute), load },
  wheels,
});

describe('engine voice', () => {
  it('rises in pitch with engine speed', () => {
    const slow = engineParams(engine, { revolutionRate: simPerMinute(1000), load: 0.5 });
    const fast = engineParams(engine, { revolutionRate: simPerMinute(5000), load: 0.5 });
    expect(fast.firingHz).toBeGreaterThan(slow.firingHz);
  });

  it('brightens and loudens with load', () => {
    const coasting = engineParams(engine, { revolutionRate: simPerMinute(3000), load: 0 });
    const pulling = engineParams(engine, { revolutionRate: simPerMinute(3000), load: 1 });
    expect(pulling.cutoffHz).toBeGreaterThan(coasting.cutoffHz);
    expect(pulling.toneGain).toBeGreaterThan(coasting.toneGain);
  });

  it('fires twice as often with twice the cylinders at the same speed', () => {
    const speed = simPerMinute(3000);
    expect(firingHz(speed, 8)).toBeCloseTo(2 * firingHz(speed, 4));
  });

  it('stays audible at idle', () => {
    const idling = engineParams(engine, { revolutionRate: engine.idleSimRpm, load: 0 });
    expect(idling.toneGain + idling.breathGain).toBeGreaterThan(0);
  });
});

describe('tyre voice', () => {
  const tyresOf = (wheels: readonly WheelSoundState[]) =>
    vehicleVoiceParams({ wheels: wheels.map(() => tyre) }, stateOf(wheels)).tyres!;

  it('is silent with every wheel in the air', () => {
    const { rollGain, squealGain } = tyresOf([airborne, airborne]);
    expect([rollGain, squealGain]).toEqual([0, 0]);
  });

  it('loses the airborne wheels share of the noise', () => {
    expect(tyresOf([rolling, airborne]).rollGain).toBeLessThan(tyresOf([rolling, rolling]).rollGain);
  });

  it('is louder the faster it rolls', () => {
    expect(tyresOf([{ ...rolling, rollSpeed: 18 }]).rollGain).toBeGreaterThan(
      tyresOf([{ ...rolling, rollSpeed: 3 }]).rollGain,
    );
  });

  it('squeals with slip and not without it', () => {
    expect(tyresOf([{ ...rolling, slip: 0.9 }]).squealGain).toBeGreaterThan(tyresOf([rolling]).squealGain);
    expect(tyresOf([rolling]).squealGain).toBe(0);
  });

  it('sounds the ground under the wheel, and a loose ground does not squeal', () => {
    const road = tyresOf([{ ...rolling, slip: 0.9 }]);
    const mud = tyresOf([{ ...rolling, slip: 0.9, ground: LOOSE }]);
    expect(mud.rollHz).toBeLessThan(road.rollHz);
    expect(mud.squealGain).toBe(0);
  });

  it('falls back to the plain ground when its block is not named', () => {
    expect(tyresOf([{ ...rolling, ground: 'footstep_unheard_of' }])).toEqual(tyresOf([rolling]));
  });
});

describe('a build without voice data', () => {
  it('is silent: no engine and no tyres are sounded', () => {
    const silent: VehicleVoices = { wheels: [undefined, undefined] };
    expect(vehicleVoiceParams(silent, stateOf([rolling, rolling]))).toEqual({});
  });

  it('sounds only the parts that carry a voice', () => {
    const params = vehicleVoiceParams({ engine, wheels: [undefined] }, stateOf([rolling]));
    expect(params.engine).toBeDefined();
    expect(params.tyres).toBeUndefined();
  });
});

describe('voices of fitted parts', () => {
  const items = new Map([
    ['motor', { vehicle: { engineVoice: engine } }],
    ['rim', { vehicle: { tyreVoice: tyre } }],
    ['bare_rim', { vehicle: {} }],
  ]);
  const registry = { items } as unknown as Parameters<typeof voicesOfParts>[0];

  it('reads the engine from the fitted parts and each wheel from its own part', () => {
    const voices = voicesOfParts(registry, ['motor', 'rim', 'bare_rim'], ['rim', 'bare_rim', undefined]);
    expect(voices.engine).toBe(engine);
    expect(voices.wheels).toEqual([tyre, undefined, undefined]);
  });

  it('has no engine when no fitted part has a voice', () => {
    expect(voicesOfParts(registry, ['rim'], []).engine).toBeUndefined();
  });
});
