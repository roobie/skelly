import { readFileSync } from 'node:fs';
import { atRest, type CarModel, IDLE_INPUT, NEUTRAL_GEAR, type RestState, restStep } from '@skelly/engine/vehicles';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { fixtureHatch, RADIUS_METRES } from './fixtureCar.ts';
import { scale } from './snapshotTestSupport.ts';
import { PARKED_INPUT, VehicleBench } from './vehicleBench.ts';
import type { DrivableCar } from './vehicleRapierSupport.ts';
import {
  FLAT,
  GRAVITY,
  GROUND_BLOCK,
  type Ground,
  type ParkedCar,
  parkedCars,
  SOIL,
  sourceOf,
} from './vehicleTestSupport.ts';
import { extremes, LIFT_METRES, multiAxle, park, positionOf, quaternionOf, run } from './vehicleTrials.ts';

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** How many blocks a terrace runs before the next one rises a block. */
const TERRACE_RUN = 6;
/** Rises along the car's nose. */
const terraces: Ground = (_x, z) => GROUND_BLOCK + Math.floor(z / TERRACE_RUN);
/** Rises across the car's nose, so a parked car has the slope at its side. */
const crossTerraces: Ground = (x) => GROUND_BLOCK + Math.floor(x / TERRACE_RUN);

describe('the raycast model rides a wheel up the lip of a step', () => {
  const block = scale.blockSize;
  const approachMetres = 25;
  const climbSeconds = 14;

  /**
   * The build without the parts of its hull that reach ahead of its front axle lower than the step, so only a wheel can
   * meet the step first. A part under the front axle, such as its housing, meets the face before a tyre at speed has
   * lifted the body over the lip, whatever the tyre does.
   */
  const clearOfStep = ({ blueprint, model, placement }: ParkedCar): DrivableCar => {
    const frontAxle = Math.max(...model.wheels.map(({ axle }) => axle[2]));
    const hullBoxes = model.hullBoxes.filter((box) => box.max[2] <= frontAxle || box.min[1] > block * 1.1);
    // With no build, so the port takes its shape from these boxes.
    return { blueprint, placement, model: { ...model, hullBoxes } };
  };

  it('rides the front wheels of a car whose hull clears a one-block step up the lip', () => {
    const [lightest] = parkedCars()
      .filter((candidate) => candidate.model.wheels.length >= 4)
      .sort((a, b) => a.model.massKg - b.model.massKg);
    const car = clearOfStep(lightest!);
    const stepBlock = Math.ceil((car.placement.position[2] + approachMetres) / block);
    const ground: Ground = (_x, z) => GROUND_BLOCK + (z >= stepBlock ? 1 : 0);
    const bench = park({ car, contact: 'raycast', ground });
    const front = car.model.wheels.reduce((far, wheel) => (wheel.axle[2] > far.axle[2] ? wheel : far));
    const frontAxle = () => {
      const pose = bench.carPose()!;
      return new Vector3(...front.axle).applyQuaternion(quaternionOf(pose)).add(positionOf(pose));
    };
    const start = frontAxle().y;
    bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
    // How high the front axle rose while it was at the lip or past it: a bounce on the way there counts for nothing.
    let rose: number | undefined;
    for (let tick = 0; tick < climbSeconds / STEP_SECONDS; tick++) {
      bench.step();
      const { y, z } = frontAxle();
      if (z >= stepBlock * block) {
        rose = Math.max(rose ?? 0, y - start);
      }
    }
    bench.dispose();
    // Only that the front wheels ride up the lip, not the hull striking the face and stopping the car: a tyre pushes
    // along the ground, so a lip about as high as a wheel's radius is no climb for a car, whatever its run-up.
    expect(rose, 'the front axle reached the lip').toBeDefined();
    expect(rose, 'the front wheels rode up the lip').toBeGreaterThan(block / 2);
  });
});

describe('the raycast model climbs a bare one-block step', () => {
  const block = scale.blockSize;
  const approachMetres = 5;
  const climbSeconds = 8;

  /** Builds whose front and rear axles turn together and whose wheels stand as tall as the step, by those properties. */
  /** The couplings a build stands in as it comes: those of the stage it is built locked in, or its permanent ones. */
  const coupledAsBuilt = ({ drive }: CarModel) =>
    drive?.locks?.steps.find(({ role }) => role === drive.locks?.factory)?.couplings ?? drive?.couplings ?? [];
  const climbers = parkedCars().filter(
    ({ model }) =>
      coupledAsBuilt(model).length > 0 && model.wheels.every(({ rollingRadiusMetres }) => rollingRadiusMetres >= block),
  );

  it('has such builds to drive', () => {
    expect(climbers.length).toBeGreaterThan(0);
  });

  // At the lip a wheel lifts or loses its load and races. With every divider open that ran the engine past its redline
  // and took the drive from the wheels that gripped; a coupled case passes it to them instead.
  it.each(climbers.map((car) => [car.blueprint, car] as const))('%s gets its whole length up the step', (_, car) => {
    const nose = Math.max(...car.model.wheels.map(({ axle }) => axle[2]));
    const tail = Math.min(...car.model.wheels.map(({ axle }) => axle[2]));
    const stepBlock = Math.ceil((car.placement.position[2] + nose + approachMetres) / block);
    const ground: Ground = (_x, z) => GROUND_BLOCK + (z >= stepBlock ? 1 : 0);
    const bench = park({ car, contact: 'raycast', ground });
    const start = bench.carPose()!.position;
    bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
    const up = () => bench.carPose()!.position.z + tail > stepBlock * block + block;
    for (let tick = 0; tick < climbSeconds / STEP_SECONDS && !up(); tick++) {
      bench.step();
    }
    const end = bench.carPose()!.position;
    bench.dispose();
    expect(end.z + tail, 'the rearmost axle is past the step').toBeGreaterThan(stepBlock * block + block);
    expect(end.y - start.y, 'the build stands on the step').toBeGreaterThan(block * 0.8);
  });
});

describe('the raycast model pushes every wheel against the same motion', () => {
  /** The same build with its wheels listed the other way round, its beams and bars naming them by their new places. */
  const reversed = (model: CarModel): CarModel => {
    const moved = (index: number) => model.wheels.length - 1 - index;
    const ends = ([first, second]: readonly [number, number]) => [moved(first), moved(second)] as const;
    return {
      ...model,
      wheels: [...model.wheels].reverse(),
      beams: model.beams.map((beam) => ({ ...beam, ends: ends(beam.ends) })),
      bars: model.bars.map((bar) => ({ ...bar, ends: ends(bar.ends) })),
    };
  };

  // Only the solver's rounding differs with the order; a push that changed what the next wheel read moved the car by
  // millimetres within two seconds.
  const agreement = 1e-5;

  it('drives a build the same whichever way round its wheels are listed', () => {
    const [car] = parkedCars()
      .filter(({ model }) => model.wheels.length >= 4)
      .sort((a, b) => a.model.massKg - b.model.massKg);
    const benches = [car!.model, reversed(car!.model)].map((model) => {
      const bench = new VehicleBench({ source: sourceOf(FLAT) });
      bench.addCar({ ...car!, model }, { placement: { ...car!.placement, yaw: 0 }, lift: LIFT_METRES });
      bench.driveInput = { ...IDLE_INPUT, throttle: 1, steer: 0.5 };
      return bench;
    });
    for (let tick = 0; tick < 2 / STEP_SECONDS; tick++) {
      for (const bench of benches) {
        bench.step();
      }
    }
    const [listed, turned] = benches.map((bench) => {
      const { position, velocity } = bench.carPose()!;
      bench.dispose();
      return { position: new Vector3().copy(position), velocity: new Vector3().copy(velocity) };
    });
    expect(listed!.position.distanceTo(turned!.position), 'where it ends').toBeLessThan(agreement);
    expect(listed!.velocity.distanceTo(turned!.velocity), 'how it moves').toBeLessThan(agreement);
  });
});

describe('a parked car stands on all of its wheels', () => {
  const settleSeconds = 2;
  const stillMetres = 0.05;
  const levelMargin = 0.03;
  const weightMargin = 0.02;
  const balanceMetres = 0.05;

  for (const contact of ['arcade', 'raycast'] as const) {
    it(`${contact}: settles level and still, its wheels carrying its weight under its centre of mass`, () => {
      const cars = [...extremes(), ...multiAxle()];
      expect(multiAxle().length, 'a build on more than two axles').toBeGreaterThan(0);
      for (const car of cars) {
        const bench = park({ car, contact });
        const settled = bench.carPose()!;
        for (let tick = 0; tick < settleSeconds / STEP_SECONDS; tick++) {
          bench.step();
        }
        const pose = bench.carPose()!;
        const loads = bench.wheelPoses().map(({ loadNewtons }) => loadNewtons ?? 0);
        bench.dispose();
        const { massKg, centreOfMass, wheels } = car.model;
        const carried = loads.reduce((sum, load) => sum + load, 0);
        const loadedZ = loads.reduce((sum, load, index) => sum + load * wheels[index]!.axle[2], 0) / carried;
        expect(positionOf(pose).distanceTo(positionOf(settled)), car.blueprint).toBeLessThan(stillMetres);
        expect(new Vector3(0, 1, 0).applyQuaternion(quaternionOf(pose)).y, car.blueprint).toBeGreaterThan(
          1 - levelMargin,
        );
        expect(Math.min(...loads), car.blueprint).toBeGreaterThan(0);
        expect(Math.abs(carried / (massKg * GRAVITY) - 1), car.blueprint).toBeLessThan(weightMargin);
        expect(Math.abs(loadedZ - centreOfMass[2]), car.blueprint).toBeLessThan(balanceMetres);
      }
    });
  }
});

describe('a car standing still', () => {
  const restSeconds = 10;
  const pullingSteps = 10;
  const jumpSpeed = 0.05;
  const pullSeconds = 2;
  /** Far past what a car at rest moves by, well short of what any build covers in that time. */
  const movedMetres = 0.5;

  /** Steps the car just set down, and says whether it then stands still by the rule a car is parked by. */
  const comesToStand = (bench: VehicleBench): boolean => {
    let rest: RestState | undefined;
    for (let tick = 0; tick < restSeconds / STEP_SECONDS; tick++) {
      bench.step();
      rest = restStep(rest, bench.carPose()!, false);
    }
    return atRest(rest!, STEP_SECONDS);
  };

  for (const contact of ['arcade', 'raycast'] as const) {
    it(`${contact}: shows a shift of its hand-shifted box on its clutch`, () => {
      const car = extremes().find(({ model }) => model.drive?.gearbox?.shift === 'manual')!;
      const bench = new VehicleBench({ source: sourceOf(FLAT), handShifted: true });
      bench.addCar(car, { placement: { ...car.placement, yaw: 0 }, lift: LIFT_METRES, contactModel: contact });
      expect(comesToStand(bench), `${car.blueprint} still`).toBe(true);
      const shifted = (shift: number) => {
        bench.driveInput = { ...IDLE_INPUT, shift };
        bench.step();
        bench.driveInput = IDLE_INPUT;
        return bench.clutchEngagement();
      };
      const standing = bench.clutchEngagement();
      const [neutral, inGear] = [shifted(NEUTRAL_GEAR), shifted(1)];
      bench.dispose();
      expect(standing, `${car.blueprint} standing in gear`).toBe(0);
      expect(neutral, `${car.blueprint} in neutral`).toBe(1);
      expect(inGear, `${car.blueprint} back in gear`).toBe(0);
    });

    it(`${contact}: turns its steered wheels, and pulls away without a jump`, () => {
      for (const car of extremes()) {
        const bench = new VehicleBench({ source: sourceOf(FLAT) });
        bench.addCar(car, { placement: { ...car.placement, yaw: 0 }, lift: LIFT_METRES, contactModel: contact });
        expect(comesToStand(bench), `${car.blueprint} still`).toBe(true);
        const stood = positionOf(bench.carPose()!);
        bench.driveInput = { ...IDLE_INPUT, steer: 1 };
        bench.step();
        const steered = bench.wheelPoses().filter((_, index) => car.model.wheels[index]!.steered);
        expect(steered.length, car.blueprint).toBeGreaterThan(0);
        expect(
          steered.every(({ steer }) => steer.sin !== 0),
          `${car.blueprint} wheels turned`,
        ).toBe(true);
        bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
        let rising = 0;
        for (let tick = 0; tick < pullingSteps; tick++) {
          bench.step();
          rising = Math.max(rising, bench.carPose().velocity.y);
        }
        for (let tick = pullingSteps; tick < pullSeconds / STEP_SECONDS; tick++) {
          bench.step();
        }
        // The car was set down with its nose along z.
        const along = positionOf(bench.carPose()!).z - stood.z;
        bench.dispose();
        expect(rising, car.blueprint).toBeLessThan(jumpSpeed);
        expect(along, `${car.blueprint} pulled away`).toBeGreaterThan(movedMetres);
      }
    });
  }
});

describe('the arcade model keeps to its ground', () => {
  const plateauMetres = 8;
  const dropBlocks = 8;
  const blocksPerMetre = 2;
  const plateau: Ground = (x, z) =>
    Math.max(Math.abs(x), Math.abs(z)) <= plateauMetres * blocksPerMetre ? GROUND_BLOCK : GROUND_BLOCK - dropBlocks;
  const [car] = extremes();

  it('stops short of a drop that a model without that refusal drives off', () => {
    const input = { throttle: 1 };
    const refused = run({ car: car!, contact: 'arcade', ground: plateau, input, seconds: 8 });
    const unrefused = run({ car: car!, contact: 'raycast', ground: plateau, input, seconds: 8 });
    expect(unrefused.lowest).toBeLessThan(-dropBlocks / blocksPerMetre / 2);
    expect(refused.lowest).toBeGreaterThan(-0.3);
  });

  it('climbs a slope of terraces as far as it drives along it', () => {
    const climbing = { car: car!, contact: 'arcade', ground: terraces, block: SOIL, seconds: 4 } as const;
    const { along, climbed } = run({ ...climbing, input: { throttle: 1 } });
    expect(along, 'it drives over several terraces').toBeGreaterThan(3 * TERRACE_RUN * scale.blockSize);
    // Under the slope it would have sunk in, over it have left the ground; a block either way is the terraces' own step.
    expect(Math.abs(climbed - along / TERRACE_RUN)).toBeLessThan(scale.blockSize);
  });
});

describe('a parked car on a slope', () => {
  const creepMetres = 0.5;
  const slopes = [
    ['along', terraces],
    ['across', crossTerraces],
  ] as const;

  // The arcade model holds a car nobody drives by itself. The soil's ramps ease the terraces into one unbroken slope:
  // square steps shorter than a long car are walls, not a slope to rest on.
  for (const [direction, ground] of slopes) {
    for (const [how, input] of [
      ['let go', {}],
      ['on the handbrake alone', PARKED_INPUT],
    ] as const) {
      it(`arcade: stays within a creep bound with the slope ${direction} it, ${how}`, () => {
        // The heaviest build, let go with the slope along it, rolls away under the arcade model on ramps.
        const held = direction === 'along' && how === 'let go' ? extremes().slice(0, 1) : extremes();
        for (const car of held) {
          const outcome = run({ car, contact: 'arcade', ground, block: SOIL, input, seconds: 6 });
          expect(outcome.drift).toBeLessThan(creepMetres);
        }
      });
    }
  }

  const settleSeconds = 4;
  const standSeconds = 20;
  const stillMetres = 0.01;

  // Only an unbroken slope shows a creep that never ends: a car comes to rest across steps.
  const car = fixtureHatch(1200);
  for (const [direction, ground] of slopes) {
    it(`raycast: stays where its handbrake holds it with the slope ${direction} it, however long it stands`, () => {
      const handbrakeNewtons = car.model.brakes.reduce((sum, { handbrake }) => sum + handbrake, 0) / RADIUS_METRES;
      const slopePullNewtons = car.model.massKg * GRAVITY * Math.sin(Math.atan(1 / TERRACE_RUN));
      // A handbrake that cannot hold the grade lets the car roll, which is no creep to bound. Across the slope the
      // tyres' side grip holds the car, not the handbrake.
      if (direction === 'along') {
        expect(handbrakeNewtons, 'the handbrake outholds the slope').toBeGreaterThan(slopePullNewtons);
      }
      const bench = park({ car, contact: 'raycast', ground, block: SOIL });
      bench.driveInput = PARKED_INPUT;
      for (let tick = 0; tick < settleSeconds / STEP_SECONDS; tick++) {
        bench.step();
      }
      const held = positionOf(bench.carPose()!);
      for (let tick = 0; tick < standSeconds / STEP_SECONDS; tick++) {
        bench.step();
      }
      const moved = positionOf(bench.carPose()!).distanceTo(held);
      bench.dispose();
      expect(moved).toBeLessThan(stillMetres);
    });
  }
});

describe('the arcade model draws its wheels on the ground', () => {
  const touchingMetres = 0.02;

  it('rests every wheel on level ground', () => {
    const ground = (GROUND_BLOCK + 1) * scale.blockSize;
    for (const car of extremes()) {
      const bench = park({ car, contact: 'arcade' });
      const pose = bench.carPose()!;
      const up = new Vector3(0, 1, 0).applyQuaternion(quaternionOf(pose));
      const wheels = bench.wheelPoses();
      expect(wheels).toHaveLength(car.model.wheels.length);
      wheels.forEach(({ suspensionMetres }, index) => {
        const { axle, rollingRadiusMetres } = car.model.wheels[index]!;
        const centre = new Vector3(...axle).applyQuaternion(quaternionOf(pose)).add(positionOf(pose));
        const bottom = centre.addScaledVector(up, suspensionMetres).y - rollingRadiusMetres;
        expect(Math.abs(bottom - ground)).toBeLessThan(touchingMetres);
      });
      bench.dispose();
    }
  });
});
