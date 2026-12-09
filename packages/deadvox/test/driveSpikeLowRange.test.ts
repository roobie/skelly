import { readFileSync } from 'node:fs';
import type { DriveRange } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { HAND_SHIFTED_CAR } from '../src/debug/driveSpike/contactReplay.ts';
import { type DriveInput, IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { LAP_LIFT_METRES } from '../src/debug/driveSpike/lap.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { api, FLAT, GROUND_BLOCK, sourceOf } from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';

/** On the brake while the car comes down: wheels in the air would spin up freely and read as a car at speed. */
const SETTLE_SECONDS = 1;
const DRIVE_SECONDS = 4;

/** The test's own build, shifted by hand, whose drive has a low range. */
const TWO_RANGE_CAR: CarModel = { ...HAND_SHIFTED_CAR, drive: { ...HAND_SHIFTED_CAR.drive!, lowRange: 2.5 } };

/** The models that drive the car through its powertrain; the jointed one has none. */
const POWERTRAIN_MODELS = ['raycast', 'arcade'] as const;

/** Stands the car on flat ground on the brake, in first gear with its driver shifting. */
const stand = (contact: (typeof POWERTRAIN_MODELS)[number]) => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'ramps', handShifted: true });
  const onTheGround = { position: [0, (GROUND_BLOCK + 1) * scale.blockSize, 0], yaw: 0 } as const;
  spike.addCar(TWO_RANGE_CAR, onTheGround, LAP_LIFT_METRES, CONTACT_MODELS[contact]);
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

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('a build with a low range in the drive spike', () => {
  it.each(POWERTRAIN_MODELS)('changes range at rest and not at speed, %s', (contact) => {
    const run = stand(contact);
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
    expect(ranges).toEqual(['high', 'low', 'low', 'high']);
  });

  it.each(POWERTRAIN_MODELS)('goes less far in first gear in low than in high, %s', (contact) => {
    const high = stand(contact)({ throttle: 1 }, DRIVE_SECONDS);
    const inLow = stand(contact);
    inLow({ brake: 1 }, SETTLE_SECONDS, ASK);
    const low = inLow({ throttle: 1 }, DRIVE_SECONDS);
    expect(low.range).toBe('low');
    expect(low.moved).toBeGreaterThan(0);
    expect(low.moved).toBeLessThan(high.moved);
  });
});
