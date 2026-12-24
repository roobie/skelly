import { readFileSync } from 'node:fs';
import { IDLE_INPUT, staticLoadShares } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { driveSpikeRegistry, GROUND_BLOCK, type Ground, type ParkedCar, parkedCars } from './driveSpikeSupport.ts';
import { noseOf, park } from './driveSpikeTrials.ts';
import { scale } from './snapshotTestSupport.ts';

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('the raycast model sizes its springs to the weight placement of the build', () => {
  const pair = parkedCars(driveSpikeRegistry()).filter(({ blueprint }) => blueprint.startsWith('hatchback'));
  const [centred, aft] = ['hatchback_ballast_front', 'hatchback_ballast_aft'].map(
    (blueprint) => pair.find((car) => car.blueprint === blueprint)!,
  );

  it('has a pair of equal mass whose centres of mass sit at different lengths', () => {
    expect(aft!.model.massKg).toBeCloseTo(centred!.model.massKg, 6);
    expect(aft!.model.centreOfMass[2]).toBeLessThan(centred!.model.centreOfMass[2] - 0.2);
  });

  it('loads the rear wheels more with the weight aft than with it forward, so their springs differ', () => {
    const rearShare = ({ model }: ParkedCar) => {
      const shares = staticLoadShares(
        model.wheels.map(({ axle }) => axle),
        model.centreOfMass,
      );
      return shares
        .filter((_, index) => model.wheels[index]!.axle[2] < model.centreOfMass[2])
        .reduce((a, b) => a + b, 0);
    };
    expect(rearShare(aft!)).toBeGreaterThan(rearShare(centred!) + 0.05);
  });

  it('sits level at rest whichever end carries the weight, as each spring is sized to its load', () => {
    const levelMargin = 0.03;
    for (const car of [centred!, aft!]) {
      const spike = park({ car, contact: 'raycast' });
      const pitch = noseOf(spike.carPose()!).y;
      spike.dispose();
      expect(Math.abs(pitch), car.blueprint).toBeLessThan(levelMargin);
    }
  });
});

describe('the raycast model beside a wall', () => {
  const wallBlocks = 6;
  const gapMetres = 0.1;
  const driveSeconds = 5;
  const liftBound = 0.05;

  /** How high the car rises over five seconds at full throttle and full lock into the wall, or with no wall at all. */
  const liftWith = (car: ParkedCar, wallBlock: number): number => {
    const ground: Ground = (x) => GROUND_BLOCK + (x >= wallBlock ? wallBlocks : 0);
    const spike = park({ car, contact: 'raycast', ground });
    const startHeight = spike.carPose()!.position.y;
    spike.driveInput = { ...IDLE_INPUT, throttle: 1, steer: -1 };
    let highest = 0;
    for (let tick = 0; tick < driveSeconds / STEP_SECONDS; tick++) {
      spike.step();
      highest = Math.max(highest, spike.carPose()!.position.y - startHeight);
    }
    spike.dispose();
    return highest;
  };

  const cars = parkedCars().filter(({ model }) => model.wheels.length >= 4);
  it('has wheeled builds to compare', () => {
    expect(cars.length).toBeGreaterThan(0);
  });

  it.each(cars.map((car) => [car.blueprint, car] as const))(
    '%s steered into a wall beside a wheel rises no more than on flat ground',
    (_, car) => {
      const block = scale.blockSize;
      const halfSpan = Math.max(
        ...car.model.wheels.map(({ axle, widthMetres }) => Math.abs(axle[0]) + widthMetres / 2),
        ...car.model.hullBoxes.flatMap(({ min, max }) => [Math.abs(min[0]), Math.abs(max[0])]),
      );
      const wallBlock = Math.ceil((car.placement.position[0] + halfSpan + gapMetres) / block);
      const lift = liftWith(car, wallBlock) - liftWith(car, Number.POSITIVE_INFINITY);
      expect(lift).toBeLessThan(liftBound);
    },
  );
});
