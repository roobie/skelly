import { readFileSync } from 'node:fs';
import type { DriveRange } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { type DriveInput, IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { LAP_LIFT_METRES } from '../src/debug/driveSpike/lap.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { api, FLAT, type ParkedCar, parkedCars, sourceOf } from './driveSpikeSupport.ts';
import { runSweeps } from './sweeps.ts';

/** On the brake while the car comes down: wheels in the air would spin up freely and read as a car at speed. */
const SETTLE_SECONDS = 1;
const DRIVE_SECONDS = 4;

/** The models that drive the car through its powertrain; the jointed one has none. */
const POWERTRAIN_MODELS = ['raycast', 'arcade'] as const;

/** Stands `car` on flat ground on the brake, in first gear with its driver shifting. */
const stand = (car: ParkedCar, contact: (typeof POWERTRAIN_MODELS)[number]) => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'ramps', handShifted: true });
  spike.addCar(car.model, { ...car.placement, yaw: 0 }, LAP_LIFT_METRES, CONTACT_MODELS[contact]);
  const start = spike.carPose()!.position;
  /** Holds `held` for a while, asking for what `once` holds on the first step alone. */
  const run = (held: Partial<DriveInput>, forSeconds: number, once: Partial<DriveInput> = {}) => {
    for (let tick = 0; tick < forSeconds / STEP_SECONDS; tick++) {
      spike.driveInput = { ...IDLE_INPUT, ...held, ...(tick === 0 ? once : {}) };
      spike.step();
    }
    const { position } = spike.carPose()!;
    return {
      range: spike.driveReading()?.range,
      moved: Math.hypot(position.x - start.x, position.z - start.z),
    };
  };
  run({ brake: 1 }, SETTLE_SECONDS, { shift: 1 });
  return run;
};

const ASK = { changeRange: true } as const;

let twoRange: ParkedCar[] = [];
let oneRange: ParkedCar[] = [];

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
  const handShifted = parkedCars().filter(({ model }) => model.drive?.gearbox.shift === 'manual');
  twoRange = handShifted.filter(({ model }) => model.drive!.lowRange !== undefined);
  oneRange = handShifted.filter(({ model }) => model.drive!.lowRange === undefined);
});

/** One build shows the rule in the default run; whether every build's own numbers keep it is the sweep's. */
const driven = (): ParkedCar[] => (runSweeps ? twoRange : twoRange.slice(0, 1));

describe('the shipped builds with a low range', () => {
  it('are some of the hand-shifted builds, beside ones with the one range', () => {
    expect(twoRange.length).toBeGreaterThan(0);
    expect(oneRange.length).toBeGreaterThan(0);
  });

  it.each(POWERTRAIN_MODELS)('change range at rest and not at speed, %s', (contact) => {
    for (const car of driven()) {
      const run = stand(car, contact);
      const toRest = (): unknown => run({ brake: 1 }, DRIVE_SECONDS);
      run({ throttle: 1 }, DRIVE_SECONDS);
      const askedAtSpeed = run({ throttle: 1 }, SETTLE_SECONDS, ASK).range;
      toRest();
      const askedAtRest = run({ brake: 1 }, SETTLE_SECONDS, ASK).range;
      run({ throttle: 1 }, DRIVE_SECONDS);
      const askedAtSpeedInLow = run({ throttle: 1 }, SETTLE_SECONDS, ASK).range;
      toRest();
      const askedAtRestInLow = run({ brake: 1 }, SETTLE_SECONDS, ASK).range;
      const ranges: (DriveRange | undefined)[] = [askedAtSpeed, askedAtRest, askedAtSpeedInLow, askedAtRestInLow];
      expect(ranges, car.blueprint).toEqual(['high', 'low', 'low', 'high']);
    }
  });

  it.each(POWERTRAIN_MODELS)('go less far in first gear in low than in high, %s', (contact) => {
    for (const car of driven()) {
      const high = stand(car, contact)({ throttle: 1 }, DRIVE_SECONDS);
      const inLow = stand(car, contact);
      inLow({ brake: 1 }, SETTLE_SECONDS, ASK);
      const low = inLow({ throttle: 1 }, DRIVE_SECONDS);
      expect(low.range, car.blueprint).toBe('low');
      expect(low.moved, car.blueprint).toBeGreaterThan(0);
      expect(low.moved, car.blueprint).toBeLessThan(high.moved);
    }
  });
});
