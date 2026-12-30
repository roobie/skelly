import { readFileSync } from 'node:fs';
import { type DriveInput, IDLE_INPUT, NEUTRAL_GEAR } from '@skelly/engine/vehicles';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { LOCKING_CAR } from './fixtures/vehicleContactReplay.ts';
import { scale } from './snapshotTestSupport.ts';
import { VehicleBench } from './vehicleBench.ts';
import { FLAT, GROUND_BLOCK, type Ground, HARD, sourceOf } from './vehicleTestSupport.ts';
import { LIFT_METRES } from './vehicleTrials.ts';

const SETTLE_SECONDS = 1.5;

/** A hollow too deep to reach under the front wheel at +x, and one under the rear wheel diagonally across from it. */
const CROSSED: Ground = (x, z) => {
  const hollow = (x >= 1 && x <= 2 && z >= 2 && z <= 4) || (x >= -3 && x <= -2 && z >= -4 && z <= -2);
  return GROUND_BLOCK - (hollow ? 2 : 0);
};

const benches: VehicleBench[] = [];

afterEach(() => {
  for (const bench of benches.splice(0)) {
    bench.dispose();
  }
});

/** Stands the car on `ground` on the brake with `presses` of the locks key taken. */
const stand = (ground: Ground, block?: number) => {
  const bench = new VehicleBench({ source: sourceOf(ground, block) });
  benches.push(bench);
  const onTheGround = { position: [0, (GROUND_BLOCK + 1) * scale.blockSize, 0], yaw: 0 } as const;
  bench.addCar(
    { blueprint: 'fixture', model: LOCKING_CAR, placement: onTheGround },
    { lift: LIFT_METRES, contactModel: 'raycast' },
  );
  /** Holds `held` for a while, asking for what `once` holds on the first step alone, and calls `each` after a step. */
  const run = (held: Partial<DriveInput>, forSeconds: number, once: Partial<DriveInput> = {}, each?: () => void) => {
    bench.driveInput = { ...IDLE_INPUT, ...held, ...once };
    for (let tick = 0; tick < forSeconds / STEP_SECONDS; tick++) {
      bench.step();
      each?.();
    }
  };
  /** Presses the locks key on the brake that many times. */
  const lock = (presses: number) => {
    for (let press = 0; press < presses; press++) {
      run({ brake: 1 }, STEP_SECONDS, { changeLocks: true });
    }
  };
  run({ brake: 1 }, SETTLE_SECONDS);
  return { bench, run, lock };
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('a locked differential on the raycast model', () => {
  it('drives a car off crossed ground that open differentials leave it stalled on', () => {
    const { bench, run, lock } = stand(CROSSED);
    const start = bench.carPose().position;
    const moved = () => Math.hypot(bench.carPose().position.x - start.x, bench.carPose().position.z - start.z);
    const spins = () => bench.port.wheelSpeeds().map((speed) => Math.abs(speed) > 1);

    run({ throttle: 1 }, 4);
    expect(moved()).toBeLessThan(scale.blockSize);
    // The wheels over the hollows spin, one on each axle and side, and the two on the ground stand.
    expect(spins()).toEqual([true, false, false, true]);

    run({ brake: 1 }, 2);
    lock(2);
    expect(bench.driveReading()?.locks).toBe('rear');
    run({ throttle: 1 }, 4);
    expect(moved()).toBeGreaterThan(10 * scale.blockSize);
  });

  /** Stands a car on level hard ground with `presses` of the locks key taken. */
  const standLocked = (presses: number) => {
    const car = stand(FLAT, HARD);
    car.lock(presses);
    return car;
  };

  /** How a coast in neutral round a full turn goes: the car's speeds as a share of the speed into it. */
  const coastRound = ({ bench, run }: ReturnType<typeof stand>) => {
    run({ throttle: 1 }, 2);
    const entry = bench.carPose().speed;
    let fastest = 0;
    run({ steer: 1 }, 4, { shift: NEUTRAL_GEAR }, () => {
      fastest = Math.max(fastest, bench.carPose().speed);
    });
    return { fastest: fastest / entry, left: bench.carPose().speed / entry };
  };

  it('scrubs a tight turn harder with the centre or every differential locked, adding no energy', () => {
    const cars = [0, 1, 3].map(standLocked);
    expect(cars.map(({ bench }) => bench.driveReading()?.locks)).toEqual(['open', 'centre', 'front']);

    const [open, ...locked] = cars.map(coastRound);
    for (const round of locked) {
      expect(round.fastest).toBeLessThanOrEqual(1);
      expect(round.left).toBeLessThan(open!.left);
    }
  });
});
