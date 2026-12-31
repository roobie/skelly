import { describe, expect, it } from 'vitest';
import type { EngineVoiceDef, TyreVoiceDef } from '../src/core/schema/vehicleVoices.ts';
import { simPerMinute } from '../src/core/time.ts';
import {
  engineParams,
  type VehicleSoundState,
  type VehicleVoices,
  vehicleVoiceParams,
  voicesOfParts,
  type WheelSoundState,
} from '../src/core/vehicleSound.ts';

const IDLE_RPM = 800;
const REDLINE_RPM = 6000;

const engine: EngineVoiceDef = {
  cylinders: 4,
  level: 0.5,
  unevenness: { timing: 0.05, gain: 0.05 },
  wobble: { timing: 0.03, gain: 0.05, hz: 20 },
  pulse: {
    attackDegrees: { idle: 5, redline: 15 },
    decayDegrees: { idle: 30, redline: 70 },
    gain: { off: 0.3, full: 1 },
    lowCutHz: 40,
  },
  turbulence: { depth: 0.4, surge: 2, surgeRealSeconds: 0.3, hz: 2000, max: 1.5 },
  intake: { gain: { off: 0.05, full: 0.2 }, hz: 900, valveDepth: 0.6 },
  mechanical: { gain: { off: 0.1, full: 0.03 }, hz: 2500, q: 1 },
  overrun: { closedThrottle: 0.1, airflow: 0.1, airflowHz: 700, tone: 0.05, toneOrder: 1.5 },
  pipe: { lengthsMetres: [2], feedback: 0.5, dampingHz: 600, bankLengthMetres: 0.4, mix: 0.7 },
  openExhaust: { gainDb: 6, mixScale: 0.5 },
  body: [{ hz: 150, q: 2, gainDb: 6 }],
  virtualBass: { hz: 120, gain: 0.5, drive: 4, reach: 4 },
  subCutHz: 28,
  noiseMakeup: 3,
  loadExponent: 0.7,
  cabin: { lowpassHz: 1500, gain: 0.5 },
  whines: [],
  inertiaRealSeconds: 0.1,
};

const turboed: EngineVoiceDef = {
  ...engine,
  whines: [{ kind: 'turbo', gain: { off: 0, full: 0.1 }, hz: 2000, lagRealSeconds: 1, spoolFloor: 0.15 }],
  knock: { gain: { off: 0.1, full: 0.4 }, hz: 1500, q: 1, decayDegrees: 10 },
  overrun: { ...engine.overrun, pops: { chance: 0.2, thinning: 0.5, gain: 0.5, decayRealSeconds: 0.004 } },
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
  const at = (rpm: number, load: number) => ({ revolutionRate: simPerMinute(rpm), load });
  const sourceOf = (voice: EngineVoiceDef, idleRpm = IDLE_RPM, redlineRpm = REDLINE_RPM) => ({
    voice,
    idle: simPerMinute(idleRpm),
    redline: simPerMinute(redlineRpm),
  });
  const read = (voice: EngineVoiceDef, rpm = 3000, load = 0.5) => engineParams(sourceOf(voice), at(rpm, load));

  it('sharpens the pulse at idle against redline', () => {
    expect(read(engine, 800).attackDegrees).toBeLessThan(read(engine, 6000).attackDegrees);
    expect(read(engine, 800).decayDegrees).toBeLessThan(read(engine, 6000).decayDegrees);
  });

  it('opens the pulses, the turbulence and the intake with load', () => {
    const [closed, open] = [read(engine, 3000, 0.2), read(engine, 3000, 1)];
    expect(open.pulseGain).toBeGreaterThan(closed.pulseGain);
    expect(open.turbulence).toBeGreaterThan(closed.turbulence);
    expect(open.intakeGain).toBeGreaterThan(closed.intakeGain);
  });

  it('lets the mechanical rattle show most off the throttle', () => {
    expect(read(engine, 3000, 0.2).mechanicalGain).toBeGreaterThan(read(engine, 3000, 1).mechanicalGain);
  });

  it("reads the speed against the part's own idle and redline, whatever range another part runs in", () => {
    const wide = engineParams(sourceOf(engine, 800, 6000), at(3000, 0.5));
    const narrow = engineParams(sourceOf(engine, 800, 3200), at(3000, 0.5));
    expect(narrow.decayDegrees).toBeGreaterThan(wide.decayDegrees);
    const atItsIdle = (idleRpm: number) => engineParams(sourceOf(engine, idleRpm, 6000), at(1000, 0));
    expect(atItsIdle(1000).airflowGain).toBe(0);
    expect(atItsIdle(600).airflowGain).toBeGreaterThan(0);
  });

  it('cuts the fuel off the throttle at speed, and not at idle', () => {
    const lifted = read(engine, 5000, 0);
    expect(lifted.airflowGain).toBeGreaterThan(0);
    expect(lifted.pulseGain).toBeLessThan(read(engine, 5000, 1).pulseGain);
    expect(read(engine, 800, 0).airflowGain).toBe(0);
  });

  it('raises the exhaust and lets its pulses through without the silencer, firing at the same rate', () => {
    const silenced = read(engine);
    const open = engineParams({ ...sourceOf(engine), open: true }, at(3000, 0.5));
    expect(open.exhaustGain).toBeGreaterThan(silenced.exhaustGain);
    expect(open.pipeMix).toBeLessThan(silenced.pipeMix);
    expect([open.revolutionRate, open.intakeGain, open.mechanicalGain]).toEqual([
      silenced.revolutionRate,
      silenced.intakeGain,
      silenced.mechanicalGain,
    ]);
  });

  it('knocks, spools and backfires only when its voice has them', () => {
    const [plain, boosted] = [sourceOf(engine), sourceOf(turboed)];
    const lifted = at(5000, 0);
    const full = at(3000, 1);
    expect(engineParams(plain, full).knockGain).toBe(0);
    expect(engineParams(boosted, full).knockGain).toBeGreaterThan(0);
    expect(engineParams(plain, lifted).popChance).toBe(0);
    expect(engineParams(boosted, lifted).popChance).toBeGreaterThan(0);
    expect(engineParams(plain, full).whineGains).toEqual([]);
    expect(engineParams(boosted, full).whineGains[0]).toBeGreaterThan(
      engineParams(boosted, at(3000, 0)).whineGains[0]!,
    );
    expect(engineParams(boosted, full).spoolTarget).toBeGreaterThan(engineParams(boosted, at(3000, 0)).spoolTarget);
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

const sourceOfEngine = { voice: engine, idle: simPerMinute(IDLE_RPM), redline: simPerMinute(REDLINE_RPM) };

describe('a build without voice data', () => {
  it('is silent: no engine and no tyres are sounded', () => {
    const silent: VehicleVoices = { wheels: [undefined, undefined] };
    expect(vehicleVoiceParams(silent, stateOf([rolling, rolling]))).toEqual({});
  });

  it('sounds only the parts that carry a voice', () => {
    const params = vehicleVoiceParams({ engine: sourceOfEngine, wheels: [undefined] }, stateOf([rolling]));
    expect(params.engine).toBeDefined();
    expect(params.tyres).toBeUndefined();
  });
});

describe('an engine that is not running', () => {
  it('is silent while the tyres still sound', () => {
    const voices: VehicleVoices = { engine: sourceOfEngine, wheels: [tyre] };
    const params = vehicleVoiceParams(voices, { engine: undefined, wheels: [rolling] });
    expect(params.engine).toBeUndefined();
    expect(params.tyres).toBeDefined();
  });
});

/** A range of its own, which no default of the other tests shares. */
const MOTOR_IDLE_RPM = 650;
const MOTOR_REDLINE_RPM = 2800;

describe('voices of fitted parts', () => {
  const items = new Map([
    [
      'motor',
      { vehicle: { engineVoice: engine, engine: { idleRevs: MOTOR_IDLE_RPM, redlineRevs: MOTOR_REDLINE_RPM } } },
    ],
    ['rim', { vehicle: { tyreVoice: tyre } }],
    ['bare_rim', { vehicle: {} }],
  ]);
  const registry = { items } as unknown as Parameters<typeof voicesOfParts>[0];

  it('reads the engine from the fitted parts and each wheel from its own part', () => {
    const voices = voicesOfParts(registry, ['motor', 'rim', 'bare_rim'], ['rim', 'bare_rim', undefined]);
    expect(voices.engine).toEqual({
      voice: engine,
      idle: simPerMinute(MOTOR_IDLE_RPM),
      redline: simPerMinute(MOTOR_REDLINE_RPM),
    });
    expect(voices.wheels).toEqual([tyre, undefined, undefined]);
  });

  it('has no engine when no fitted part has a voice', () => {
    expect(voicesOfParts(registry, ['rim'], []).engine).toBeUndefined();
  });
});
