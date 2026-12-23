import { readFileSync } from 'node:fs';
import { IDLE_INPUT } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { CONTACT_MODELS } from '../src/vehicleMotion/contactModels.ts';
import {
  DRIVES,
  type Drive,
  type DriveName,
  driveFrom,
  driveOn,
  firstDifference,
} from './driveSpikeContinuationSupport.ts';
import { fixtureHatch } from './driveSpikeFixtureCar.ts';
import { api, FLAT, GRAVITY, sourceOf } from './driveSpikeSupport.ts';

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

const MODELS = ['raycast', 'arcade'] as const;

describe('a drive saved part way and restored into a fresh world', () => {
  for (const model of MODELS) {
    for (const name of Object.keys(DRIVES) as DriveName[]) {
      it(`goes on bit for bit under the ${model} model, saved during ${name}`, () => {
        const drive: Drive = DRIVES[name];
        const { saved, trace } = driveOn(drive, model);
        const { solver: _solver, ...state } = saved.snapshot;
        const resumed = driveFrom(drive, model, saved);

        // Before the first step, which would write over a field the restore had left out.
        expect(firstDifference(state, resumed.restored, 'restored')).toBeUndefined();
        expect(firstDifference(trace, resumed.trace)).toBeUndefined();
      });
    }
  }
});

describe('a save of the drive', () => {
  const car = fixtureHatch(1200);
  const world = () => new SpikeWorld({ api, source: sourceOf(FLAT), gravity: GRAVITY });
  /** A car that has stood long enough for its terrain to have a saved form. */
  const driven = () => {
    const spike = world();
    spike.addCar(car.model, car.placement, 0, CONTACT_MODELS.raycast);
    spike.step();
    return spike;
  };

  it('is refused by a world with parked cars, and taken back only by one with no car at all', () => {
    const from = driven();
    const saved = from.snapshot()!;
    from.addParked(car.model, car.placement, 0);
    expect(() => from.snapshot()).toThrow('parked cars');

    const withCar = driven();
    const withParked = world();
    withParked.addParked(car.model, car.placement, 0);
    for (const into of [withCar, withParked]) {
      expect(() => into.restoreCar(car.model, saved, CONTACT_MODELS.raycast)).toThrow('parked cars');
      // Refused before anything was freed, so the world still steps.
      into.step();
      into.dispose();
    }
    from.dispose();
  });

  it('brings a held car back held, so that it can still be let go', () => {
    const from = world();
    const [x, y, z] = car.placement.position;
    // In the air, where only the hold keeps it.
    from.addHeldCar(
      car.model,
      { position: { x, y: y + 2, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      CONTACT_MODELS.raycast,
    );
    from.step();
    const into = world();
    into.restoreCar(car.model, from.snapshot()!, CONTACT_MODELS.raycast);
    from.dispose();

    into.release();
    for (let step = 0; step < 30; step++) {
      into.step();
    }

    expect(into.carPose()!.position.y).toBeLessThan(y + 1.5);
    into.dispose();
  });

  it('holds a steer of -0 as the 0 it comes back from JSON as', () => {
    const spike = driven();
    spike.driveInput = { ...IDLE_INPUT, steer: -0 };
    spike.step();

    expect(spike.appliedSteer).toBe(0);
    expect(spike.state()!.contact.steer).toBe(0);
    spike.dispose();
  });
});
