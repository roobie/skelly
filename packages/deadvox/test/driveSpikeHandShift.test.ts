import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { type DriveInput, IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { LAP_LIFT_METRES } from '../src/debug/driveSpike/lap.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { api, FLAT, GROUND_BLOCK, type Ground, type ParkedCar, parkedCars, sourceOf } from './driveSpikeSupport.ts';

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

/** Stands `car` on `ground` with its driver shifting, selects `gear` and holds `held` for a while. */
const drive = (car: ParkedCar, ground: Ground, gear: number, held: Partial<DriveInput>) => {
  // Ramps, so the hill is a slope to pull up and not a flight of lips to climb.
  const spike = new SpikeWorld({ api, source: sourceOf(ground), surface: 'ramps', handShifted: true });
  spike.addCar(car.model, { ...car.placement, yaw: 0 }, LAP_LIFT_METRES, CONTACT_MODELS.raycast);
  spike.driveInput = { ...IDLE_INPUT, brake: 1 };
  for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
    spike.step();
  }
  const start = spike.carPose()!.position;
  let stalled = false;
  const outcome = (): Outcome => {
    const { position } = spike.carPose()!;
    return { stalled, moved: Math.hypot(position.x - start.x, position.z - start.z), gear: spike.driveReading()!.gear };
  };
  const run = ({ shift, ...keys }: Partial<DriveInput>, forSeconds: number): Outcome => {
    for (let tick = 0; tick < forSeconds / STEP_SECONDS; tick++) {
      spike.driveInput = { ...IDLE_INPUT, ...keys, ...(tick === 0 && shift !== undefined ? { shift } : {}) };
      spike.step();
      stalled ||= spike.driveReading()!.stalled;
    }
    return outcome();
  };
  return { first: run({ ...held, shift: gear }, DRIVE_SECONDS), run };
};

let handShifted: ParkedCar[] = [];

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
  handShifted = parkedCars().filter(({ model }) => model.drive?.gearbox.shift === 'manual' && model.wheels.length >= 3);
});

describe('the hand-shifted builds', () => {
  it('are some of the shipped builds, beside ones that shift themselves', () => {
    expect(handShifted.length).toBeGreaterThan(0);
    expect(parkedCars().some(({ model }) => model.drive?.gearbox.shift === 'automatic')).toBe(true);
  });

  it('pull away up a hill in first gear without stalling', () => {
    for (const car of handShifted) {
      const { first } = drive(car, HILL, 1, { throttle: 1 });
      expect(first, car.blueprint).toMatchObject({ stalled: false, gear: 1 });
      expect(first.moved, car.blueprint).toBeGreaterThan(MOVED_METRES);
    }
  });

  it('stall in top gear from a standstill, and pull away in first once the starter has turned the engine', () => {
    for (const car of handShifted) {
      const top = car.model.drive!.gearbox.ratios.length;
      const { first, run } = drive(car, FLAT, top, { throttle: 1 });
      expect(first.stalled, car.blueprint).toBe(true);
      const stopped = run({ brake: 1 }, DRIVE_SECONDS);
      const dead = run({ throttle: 1, shift: 1 }, 1);
      expect(dead.moved - stopped.moved, car.blueprint).toBeLessThan(MOVED_METRES / 10);
      run({ starter: true }, car.model.drive!.engine.startSimSeconds + 1);
      const away = run({ throttle: 1 }, DRIVE_SECONDS);
      expect(away.moved - dead.moved, car.blueprint).toBeGreaterThan(MOVED_METRES);
    }
  });

  it('stand in gear with the throttle closed without stalling', () => {
    for (const car of handShifted) {
      expect(drive(car, FLAT, 1, { brake: 1 }).first.stalled, car.blueprint).toBe(false);
    }
  });
});
