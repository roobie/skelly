import { readFileSync } from 'node:fs';
import type { CarModel } from '@skelly/engine/vehicles';
import { type DriveInput, type DriveRange, IDLE_INPUT } from '@skelly/engine/vehicles';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { HAND_SHIFTED_CAR } from './fixtures/vehicleContactReplay.ts';
import { scale } from './snapshotTestSupport.ts';
import { VehicleBench } from './vehicleBench.ts';
import { FLAT, GROUND_BLOCK, type Ground, sourceOf } from './vehicleTestSupport.ts';
import { LIFT_METRES } from './vehicleTrials.ts';

/** On the brake while the car comes down: wheels in the air would spin up freely and read as a car at speed. */
const SETTLE_SECONDS = 1;
const DRIVE_SECONDS = 4;

/** The test's own build, shifted by hand, whose drive has a low range. */
const TWO_RANGE_CAR: CarModel = { ...HAND_SHIFTED_CAR, drive: { ...HAND_SHIFTED_CAR.drive!, lowRange: 2.5 } };

const MODELS = ['raycast', 'arcade'] as const;

/** Level where the car stands, then rising a block every few blocks along its nose. */
const HILL: Ground = (_x, z) => GROUND_BLOCK + Math.max(0, Math.floor((z - 4) / 6));
const CLIMB_SECONDS = 10;

/** The benches a case stood up, whose solver worlds are freed after it. */
const benches: VehicleBench[] = [];

afterEach(() => {
  for (const bench of benches.splice(0)) {
    bench.dispose();
  }
});

/** Stands the car on level ground on the brake, in first gear with its driver shifting. */
const stand = (contact: (typeof MODELS)[number], ground: Ground = FLAT) => {
  const bench = new VehicleBench({ source: sourceOf(ground), handShifted: true });
  benches.push(bench);
  const onTheGround = { position: [0, (GROUND_BLOCK + 1) * scale.blockSize, 0], yaw: 0 } as const;
  bench.addCar(
    { blueprint: 'fixture', model: TWO_RANGE_CAR, placement: onTheGround },
    { lift: LIFT_METRES, contactModel: contact },
  );
  const start = bench.carPose()!.position;
  /** Holds `held` for a while, asking for what `once` holds on the first step alone. */
  const run = (held: Partial<DriveInput>, forSeconds: number, once: Partial<DriveInput> = {}) => {
    bench.driveInput = { ...IDLE_INPUT, ...held, ...once };
    for (let tick = 0; tick < forSeconds / STEP_SECONDS; tick++) {
      bench.step();
    }
    const { position } = bench.carPose()!;
    return {
      range: bench.driveReading()?.range,
      moved: Math.hypot(position.x - start.x, position.z - start.z),
      rose: position.y - start.y,
    };
  };
  run({ brake: 1 }, SETTLE_SECONDS, { shift: 1 });
  return run;
};

const ASK = { changeRange: true } as const;

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('a build with a low range', () => {
  it('keeps the range its driver chose while a hill loads its drive', () => {
    const run = stand('raycast', HILL);
    run({ brake: 1 }, SETTLE_SECONDS, ASK);
    const climb = run({ throttle: 1 }, CLIMB_SECONDS);
    expect(climb.rose, 'it climbs the hill').toBeGreaterThan(2 * scale.blockSize);
    expect(climb.range).toBe('low');
  });

  it.each(MODELS)('changes range at rest and not at speed, %s', (contact) => {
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

  it.each(MODELS)('goes less far in first gear in low than in high, %s', (contact) => {
    const high = stand(contact)({ throttle: 1 }, DRIVE_SECONDS);
    const inLow = stand(contact);
    inLow({ brake: 1 }, SETTLE_SECONDS, ASK);
    const low = inLow({ throttle: 1 }, DRIVE_SECONDS);
    expect(low.range).toBe('low');
    expect(low.moved).toBeGreaterThan(0);
    expect(low.moved).toBeLessThan(high.moved);
  });
});
