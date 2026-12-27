import { readFileSync } from 'node:fs';
import { type DriveInput, IDLE_INPUT } from '@skelly/engine/vehicles';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { runSweeps } from './sweeps.ts';
import { VehicleBench } from './vehicleBench.ts';
import {
  FLAT,
  GROUND_BLOCK,
  type Ground,
  handShiftedCars,
  type ParkedCar,
  parkedCars,
  sourceOf,
} from './vehicleTestSupport.ts';
import { LIFT_METRES } from './vehicleTrials.ts';

const SETTLE_SECONDS = 1;
const DRIVE_SECONDS = 4;
/** Blocks along the car's nose per block of rise: a hill steeper than most roads. */
const HILL_RUN = 6;
const HILL: Ground = (_x, z) => GROUND_BLOCK + Math.floor(z / HILL_RUN);
const MOVED_METRES = 1;

interface Outcome {
  readonly stalled: boolean;
  /** How far along the ground the car ended from where it stood. */
  readonly moved: number;
  /** The gear the box was in at the end. */
  readonly gear: number;
}

/** The benches a case drove, whose solver worlds are freed after it. */
const benches: VehicleBench[] = [];

afterEach(() => {
  for (const bench of benches.splice(0)) {
    bench.dispose();
  }
});

/** Stands `car` on `ground` with its driver shifting, selects `gear` and holds `held` for a while. */
const drive = (car: ParkedCar, ground: Ground, gear: number, held: Partial<DriveInput>) => {
  // Ramps, so the hill is a slope to pull up and not a flight of lips to climb.
  const bench = new VehicleBench({ source: sourceOf(ground), handShifted: true });
  benches.push(bench);
  const placement = { ...car.placement, yaw: 0 };
  bench.addCar(car, { placement, lift: LIFT_METRES });
  bench.driveInput = { ...IDLE_INPUT, brake: 1 };
  for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
    bench.step();
  }
  const start = bench.carPose()!.position;
  let stalled = false;
  const outcome = (): Outcome => {
    const { position } = bench.carPose()!;
    return { stalled, moved: Math.hypot(position.x - start.x, position.z - start.z), gear: bench.driveReading()!.gear };
  };
  const run = (keys: Partial<DriveInput>, forSeconds: number): Outcome => {
    bench.driveInput = { ...IDLE_INPUT, ...keys };
    for (let tick = 0; tick < forSeconds / STEP_SECONDS; tick++) {
      bench.step();
      // Nothing here holds the starter on a running engine, so a stopped one has stalled.
      stalled ||= bench.driveReading()!.stopped;
    }
    return outcome();
  };
  /** Parks the car and takes it up again where it stood at first. */
  const setDownAgain = (): void => bench.moveCar({ placement, lift: LIFT_METRES });
  return { first: run({ ...held, shift: gear }, DRIVE_SECONDS), run, setDownAgain };
};

let handShifted: ParkedCar[] = [];

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
  handShifted = handShiftedCars();
});

/** One build shows a rule of the box in the default run; whether every build's own numbers keep it is the sweep's. */
const driven = (): ParkedCar[] => (runSweeps ? handShifted : handShifted.slice(0, 1));

const topGearOf = (car: ParkedCar): number => car.model.drive!.gearbox!.ratios.length;
const startSecondsOf = (car: ParkedCar): number => car.model.drive!.engine.startSimSeconds;

describe('the starter on a standing car', () => {
  // A contact model need not drive the powertrain of a car it holds still, and the key has to turn on one all the same.
  it.each(['raycast', 'arcade'] as const)('starts its engine and then stops it under %s', (model) => {
    const [car] = parkedCars();
    const bench = new VehicleBench({ source: sourceOf(FLAT) });
    bench.addCar(car!, { lift: LIFT_METRES, contactModel: model, stopped: true });
    const run = (keys: Partial<DriveInput>, forSeconds: number): boolean | undefined => {
      for (let tick = 0; tick < forSeconds / STEP_SECONDS; tick++) {
        bench.driveInput = { ...IDLE_INPUT, ...keys };
        bench.step();
      }
      return bench.driveReading()?.stopped;
    };
    expect(run({}, SETTLE_SECONDS), 'as taken').toBe(true);
    expect(run({ starter: true }, 2 * startSecondsOf(car!)), 'held').toBe(false);
    expect(run({}, SETTLE_SECONDS), 'let go').toBe(false);
    expect(run({ starter: true }, 2 * startSecondsOf(car!)), 'held afresh').toBe(true);
    bench.dispose();
  });

  it('reads idle revs under arcade when the key is let go on the step that starts the engine', () => {
    const [car] = parkedCars();
    const bench = new VehicleBench({ source: sourceOf(FLAT) });
    bench.addCar(car!, { lift: LIFT_METRES, contactModel: 'arcade', stopped: true });
    const step = (keys: Partial<DriveInput>): void => {
      bench.driveInput = { ...IDLE_INPUT, ...keys };
      bench.step();
    };
    for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
      step({});
    }
    for (let tick = 0; tick < (2 * startSecondsOf(car!)) / STEP_SECONDS && bench.driveReading()!.stopped; tick++) {
      step({ starter: true });
    }
    step({});
    expect(bench.driveReading()).toMatchObject({ stopped: false, revs: car!.model.drive!.engine.idleRevs });
    bench.dispose();
  });

  it('starts an arcade car with no wheel on the ground', () => {
    const [car] = parkedCars();
    const bench = new VehicleBench({ source: sourceOf(FLAT) });
    // High enough that it is still falling when the start is over.
    bench.addCar(car!, { lift: 100, contactModel: 'arcade', stopped: true });
    bench.driveInput = { ...IDLE_INPUT, starter: true };
    for (let tick = 0; tick < (2 * startSecondsOf(car!)) / STEP_SECONDS; tick++) {
      bench.step();
    }
    expect(bench.wheelPoses().some(({ inContact }) => inContact)).toBe(false);
    expect(bench.driveReading()?.stopped).toBe(false);
    bench.dispose();
  });
});

describe('the hand-shifted builds', () => {
  it('are some of the shipped builds, beside ones that shift themselves', () => {
    expect(handShifted.length).toBeGreaterThan(0);
    expect(parkedCars().some(({ model }) => model.drive?.gearbox?.shift === 'automatic')).toBe(true);
  });

  it('pull away up a hill in first gear without stalling', () => {
    for (const car of driven()) {
      const { first } = drive(car, HILL, 1, { throttle: 1 });
      expect(first, car.blueprint).toMatchObject({ stalled: false, gear: 1 });
      expect(first.moved, car.blueprint).toBeGreaterThan(MOVED_METRES);
    }
  });

  it('stall in top gear from a standstill, and pull away in first once the starter has turned the engine', () => {
    for (const car of driven()) {
      const { first, run } = drive(car, FLAT, topGearOf(car), { throttle: 1 });
      expect(first.stalled, car.blueprint).toBe(true);
      const stopped = run({ brake: 1 }, DRIVE_SECONDS);
      const dead = run({ throttle: 1, shift: 1 }, 1);
      expect(dead.moved - stopped.moved, car.blueprint).toBeLessThan(MOVED_METRES / 10);
      run({ starter: true }, startSecondsOf(car) + 1);
      const away = run({ throttle: 1 }, DRIVE_SECONDS);
      expect(away.moved - dead.moved, car.blueprint).toBeGreaterThan(MOVED_METRES);
    }
  });

  it('stand in gear with the throttle closed without stalling', () => {
    for (const car of driven()) {
      expect(drive(car, FLAT, 1, { brake: 1 }).first.stalled, car.blueprint).toBe(false);
    }
  });

  // Setting a car down again is the world's doing, the same for every build, so one build shows it.
  it('stay stalled and in gear when the car is set down again, until the starter has turned the engine', () => {
    const [car] = handShifted;
    const top = topGearOf(car!);
    const { first, run, setDownAgain } = drive(car!, FLAT, top, { throttle: 1 });
    expect(first.stalled).toBe(true);
    setDownAgain();
    const settled = run({ brake: 1 }, SETTLE_SECONDS);
    const dead = run({ throttle: 1 }, 1);
    expect(dead.gear).toBe(top);
    expect(dead.moved - settled.moved).toBeLessThan(MOVED_METRES / 10);
    run({ starter: true }, startSecondsOf(car!) + 1);
    const away = run({ throttle: 1, shift: 1 }, DRIVE_SECONDS);
    expect(away.moved - dead.moved).toBeGreaterThan(MOVED_METRES);
  });
});
