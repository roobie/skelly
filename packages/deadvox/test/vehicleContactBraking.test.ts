import { readFileSync } from 'node:fs';
import { type DriveInput, IDLE_INPUT, resistanceOf } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { ARCADE_TUNING } from '../src/vehicleMotion/arcadeModel.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import type { ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { brakeDecel, fixtureHatch, fixtureTracked, RADIUS_METRES } from './fixtureCar.ts';
import { scale } from './snapshotTestSupport.ts';
import { type CarPose, VehicleBench } from './vehicleBench.ts';
import type { DrivableCar } from './vehicleRapierSupport.ts';
import {
  cruise,
  FLAT,
  GRAVITY,
  GROUND_BLOCK,
  type Ground,
  type ParkedCar,
  parkedCars,
  sharedRegistry,
  sourceOf,
} from './vehicleTestSupport.ts';
import { extremes, LIFT_METRES, park, positionOf, run } from './vehicleTrials.ts';

const BRAKE_LIMIT_SECONDS = 10;
const STOPPED_SPEED = 0.05;

/** From a standing start at full throttle for `accelerateSeconds`, then on the brake: its speed and its stopping distance. */
const stoppingFrom = (car: ParkedCar, contact: ContactModelName, accelerateSeconds: number) => {
  const bench = park({ car, contact });
  bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
  for (let tick = 0; tick < accelerateSeconds / STEP_SECONDS; tick++) {
    bench.step();
  }
  const start = bench.carPose()!;
  bench.driveInput = { ...IDLE_INPUT, brake: 1 };
  for (let tick = 0; tick < BRAKE_LIMIT_SECONDS / STEP_SECONDS && bench.carPose()!.speed > STOPPED_SPEED; tick++) {
    bench.step();
  }
  const metres = positionOf(bench.carPose()!).distanceTo(positionOf(start));
  bench.dispose();
  return { speed: start.speed, metres };
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** The car's speed over the ground; a raycast car at rest ends each step with gravity's fall in its velocity. */
const groundSpeed = ({ velocity }: CarPose): number => Math.hypot(velocity.x, velocity.z);

/** The car under the raycast model on flat ground, driven up to `speed`. */
const rollingAt = (car: DrivableCar, speed: number): VehicleBench => {
  const runUpSeconds = 30;
  const bench = park({ car, contact: 'raycast' });
  bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
  for (let tick = 0; tick < runUpSeconds / STEP_SECONDS && groundSpeed(bench.carPose()!) < speed; tick++) {
    bench.step();
  }
  if (groundSpeed(bench.carPose()!) < speed) {
    throw new Error(`${car.blueprint} never reached ${speed} m/s`);
  }
  return bench;
};

/**
 * A build on two tracks whose brakes and drive come near what its bands grip with, and whose weight sits high, so both
 * move much of it along the bands. Its bands rise clear of the ground to the sprocket and the idler.
 */
const TRACKED = fixtureTracked(6000, { torqueNewtonMetres: 6900, handbrakeNewtonMetres: 6900 });
/** A speed the tracked build brakes from for a whole second at the most its brakes hold. */
const TRACKED_BRAKING_SPEED = 10;

/**
 * The share of a force on a tracked build's bands that moves the build: the rest turns its wheels, each a solid disc
 * whose spin weighs half its mass at its rim.
 */
const movingShare = ({ model }: DrivableCar): number =>
  model.massKg / (model.massKg + model.wheels.reduce((sum, { massKg }) => sum + massKg / 2, 0));

/** How many wheels the car stands with off the ground once it has settled. */
const liftedAtRest = (car: DrivableCar): number => {
  const bench = park({ car, contact: 'raycast' });
  const lifted = bench.wheelPoses().filter(({ inContact }) => !inContact).length;
  bench.dispose();
  return lifted;
};

/** How many times the load on the wheels behind its middle the wheels ahead of it carry, as the car stands now. */
const loadAhead = ({ model }: DrivableCar, bench: VehicleBench): number => {
  const [ahead, behind] = [1, -1].map((sign) =>
    bench
      .wheelPoses()
      .reduce(
        (sum, { loadNewtons }, index) => (sign * model.wheels[index]!.axle[2] > 0 ? sum + (loadNewtons ?? 0) : sum),
        0,
      ),
  );
  return ahead! / behind!;
};

describe('braking', () => {
  const speed = 15;
  const empty = fixtureHatch(1200);

  it('arcade: stops within a factor of two of the distance its own deceleration implies', () => {
    const [car] = extremes();
    const { speed: reached, metres } = stoppingFrom(car!, 'arcade', 3);
    const implied = reached ** 2 / (2 * ARCADE_TUNING.brakeDecel);
    expect(reached).toBeGreaterThan(3);
    expect(metres).toBeGreaterThan(implied / 2);
    expect(metres).toBeLessThan(implied * 2);
  });

  /** How far the car goes from `speed` to rest with the brake pedal down. */
  const stoppingMetres = (car: DrivableCar): number => {
    const bench = rollingAt(car, speed);
    const start = positionOf(bench.carPose()!);
    bench.driveInput = { ...IDLE_INPUT, brake: 1 };
    for (
      let tick = 0;
      tick < BRAKE_LIMIT_SECONDS / STEP_SECONDS && groundSpeed(bench.carPose()!) > STOPPED_SPEED;
      tick++
    ) {
      bench.step();
    }
    const pose = bench.carPose()!;
    bench.dispose();
    if (groundSpeed(pose) > STOPPED_SPEED) {
      throw new Error(`${car.blueprint} never stopped`);
    }
    return positionOf(pose).distanceTo(start);
  };

  it('raycast: takes a build further to stop from the same speed with a load aboard, on the same brakes', () => {
    const loadedShare = 1.5;
    const loaded = fixtureHatch(empty.model.massKg * loadedShare);
    expect(brakeDecel(empty, 'pedal'), 'stops within grip').toBeLessThan(GRAVITY / 2);
    // Brakes that hold the wheels by torque stop a load further in proportion to its mass, and ones that slid the tyres
    // would stop it no further at all, so a load must take it well past half that way.
    expect(stoppingMetres(loaded)).toBeGreaterThan((stoppingMetres(empty) * (1 + loadedShare)) / 2);
  });

  /** The speed the car loses over a second from `speed` under `input`. */
  const slowedBy = (car: DrivableCar, input: Partial<DriveInput>): number => {
    const bench = rollingAt(car, speed);
    const start = groundSpeed(bench.carPose()!);
    bench.driveInput = { ...IDLE_INPUT, ...input };
    for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
      bench.step();
    }
    const lost = start - groundSpeed(bench.carPose()!);
    bench.dispose();
    return lost;
  };

  it('raycast: lets a car coast with every pedal released, losing far less speed than on its brake', () => {
    const coasting = slowedBy(empty, {});
    expect(coasting).toBeGreaterThan(0);
    // The pedal adds its own deceleration to what the car loses coasting; a brake that came on by itself would leave
    // less than half of it between the two.
    expect(slowedBy(empty, { brake: 1 }) - coasting).toBeGreaterThan(brakeDecel(empty, 'pedal') / 2);
  });

  it('raycast: brakes a tracked build as hard as its sprockets hold its bands, however far braking moves its weight', () => {
    expect(liftedAtRest(TRACKED), 'wheels of the bands off the ground at rest').toBeGreaterThan(0);
    /** The speed the build loses over a second from its braking speed under `input`, and how its weight then lies. */
    const slowing = (input: Partial<DriveInput>) => {
      const bench = rollingAt(TRACKED, TRACKED_BRAKING_SPEED);
      const start = groundSpeed(bench.carPose()!);
      bench.driveInput = { ...IDLE_INPUT, ...input };
      for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
        bench.step();
      }
      const lost = start - groundSpeed(bench.carPose()!);
      const ahead = loadAhead(TRACKED, bench);
      bench.dispose();
      return { lost, ahead };
    };
    const coasting = slowing({}).lost;
    // The brakes act on the band, which turns as one and carries their whole force to the ground through the wheels it
    // rests on, each as much as its load lets it; a brake shared out to the wheels would lose the part of those in the
    // air and of those braking lifts.
    for (const [applied, input] of [
      ['pedal', { brake: 1 }],
      ['handbrake', { handbrake: true }],
    ] as const) {
      const figure = brakeDecel(TRACKED, applied);
      expect(figure, `the ${applied} stops it near its grip`).toBeGreaterThan(GRAVITY * 0.6);
      expect(figure, `the ${applied} stops it within its grip`).toBeLessThan(GRAVITY * 0.8);
      const { lost, ahead } = slowing(input);
      expect(ahead, `the ${applied} moves the weight forward`).toBeGreaterThan(2);
      const braked = (lost - coasting) / movingShare(TRACKED);
      expect(braked, applied).toBeGreaterThan(figure * 0.95);
      expect(braked, applied).toBeLessThan(figure * 1.05);
    }
  });

  it('raycast: stops the wheels of the axle whose part has the handbrake, and leaves the driven wheels it does not reach rolling', () => {
    const watchedSeconds = 0.25;
    const bench = rollingAt(empty, speed);
    bench.driveInput = { ...IDLE_INPUT, handbrake: true };
    for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
      bench.step();
    }
    const before = bench.wheelPoses().map(({ spinRadians }) => spinRadians);
    for (let tick = 0; tick < watchedSeconds / STEP_SECONDS; tick++) {
      bench.step();
    }
    const turned = bench.wheelPoses().map(({ spinRadians }, index) => Math.abs(spinRadians - before[index]!));
    const moving = groundSpeed(bench.carPose()!);
    bench.dispose();
    expect(moving, 'still under way').toBeGreaterThan(speed / 2);
    const rolled = (moving * watchedSeconds) / RADIUS_METRES;
    empty.model.wheels.forEach(({ leg }, index) => {
      if (empty.model.brakes[index]!.handbrake > 0) {
        expect(turned[index], `wheel ${index} is held`).toBeLessThan(rolled / 10);
      } else {
        expect(leg, `wheel ${index} is driven`).toBeDefined();
        expect(turned[index], `wheel ${index} rolls`).toBeGreaterThan(rolled / 2);
      }
    });
  });
});

describe('a raycast tracked build under full throttle', () => {
  it('pulls as hard as its sprockets drive its bands, however far pulling moves its weight', () => {
    expect(liftedAtRest(TRACKED), 'wheels of the bands off the ground at rest').toBeGreaterThan(0);
    const pullSeconds = 1;
    const bench = park({ car: TRACKED, contact: 'raycast' });
    const start = groundSpeed(bench.carPose()!);
    bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
    // The speed the drive's torques at the wheels' rims would give the build, step by step, were nothing lost.
    const pulls: number[] = [];
    for (let tick = 0; tick < pullSeconds / STEP_SECONDS; tick++) {
      bench.step();
      const { torques } = bench.driveReading()!;
      const force = torques.reduce(
        (sum, torque, index) => sum + torque / TRACKED.model.wheels[index]!.rollingRadiusMetres,
        0,
      );
      pulls.push(force / TRACKED.model.massKg);
    }
    const driven = pulls.reduce((sum, pull) => sum + pull * STEP_SECONDS, 0);
    const gained = groundSpeed(bench.carPose()!) - start;
    const shifted = 1 / loadAhead(TRACKED, bench);
    const spinning = Math.max(
      ...bench
        .wheelPoses()
        .filter(({ inContact }) => inContact)
        .map(({ slip }) => Math.abs(slip ?? 0)),
    );
    bench.dispose();
    expect(pulls[0], 'the drive pulls near its grip').toBeGreaterThan(GRAVITY * 0.6);
    expect(shifted, 'pulling moves the weight back').toBeGreaterThan(1.3);
    // The band turns as one and carries the drive to the ground as it does the brakes, less what the tyres roll against;
    // wheels that each spun on their own would spin away where pulling unloads them, and the build would gain less than
    // the drive its spin then leaves.
    expect(spinning, 'every wheel on the ground rolls with the build').toBeLessThan(0.2);
    const pulled = gained / movingShare(TRACKED) + resistanceOf(TRACKED.model, GRAVITY).rollingDecel * pullSeconds;
    expect(pulled).toBeGreaterThan(driven * 0.95);
    expect(pulled).toBeLessThan(driven * 1.05);
  });
});

describe('the arcade model over rolling ground', () => {
  const speed = 10;
  const runUpBlocks = 80;
  const rollingBlocks = 80;
  /** Far longer than either stretch takes, so a car that stops getting on fails rather than hangs. */
  const limitSeconds = 30;
  /** What the springs may hand back of what they stored on the way in, as a share of the energy the car came with. */
  const allowance = 0.1;
  /** One-block rises and dips a few blocks apart, past a flat run-up. */
  const rolling: Ground = (_x, z) =>
    GROUND_BLOCK + (z >= 0 && z < rollingBlocks ? Math.round(Math.sin(z * 0.7) + Math.sin(z * 0.23)) : 0);
  const car = parkedCars(sharedRegistry()).find(({ blueprint }) => blueprint === 'classic_4x4')!;

  it('comes out of it with no more energy than it went in with, coasting over it', () => {
    const bench = new VehicleBench({ source: sourceOf(rolling) });
    const start = -runUpBlocks * scale.blockSize;
    const placement = { position: [0, car.placement.position[1], start], yaw: 0 } as const;
    bench.addCar(car, { placement, lift: LIFT_METRES, contactModel: 'arcade' });
    for (let tick = 0; tick < limitSeconds / STEP_SECONDS && bench.carPose()!.position.z < 0; tick++) {
      bench.driveInput = { ...IDLE_INPUT, ...cruise(bench.carPose()!.speed, speed) };
      bench.step();
    }
    const energyOf = ({ speed: moving, position }: CarPose) => moving ** 2 / 2 + GRAVITY * position.y;
    const entry = bench.carPose()!;
    let most = energyOf(entry);
    let along = entry.position.z;
    const length = rollingBlocks * scale.blockSize;
    bench.driveInput = IDLE_INPUT;
    for (let tick = 0; tick < limitSeconds / STEP_SECONDS && along < length && bench.carPose()!.speed > 1; tick++) {
      bench.step();
      along = bench.carPose()!.position.z;
      most = Math.max(most, energyOf(bench.carPose()!));
    }
    bench.dispose();
    expect(entry.position.z, 'it reached the rolling ground').toBeGreaterThanOrEqual(0);
    // A quarter of it holds two of its short rises and dips; how much further the car coasts is the tuning's.
    expect(along, 'it coasted over the rolling ground').toBeGreaterThan(length / 4);
    expect(most - energyOf(entry)).toBeLessThan((allowance * entry.speed ** 2) / 2);
  });
});

describe('full throttle on the flat', () => {
  const motorwaySpeed = 100 / 3.6;
  /** Long enough to pass 100 km/h, short of the slow approach to the top speed, which would cost the default run. */
  const seconds = 20;
  const fourByFour = parkedCars(sharedRegistry()).find(({ blueprint }) => blueprint === 'classic_4x4')!;

  for (const contact of ['arcade', 'raycast'] as const) {
    it(`${contact}: takes the 4x4 past 100 km/h through its gears`, () => {
      const { fastest } = run({ car: fourByFour, contact, input: { throttle: 1 }, seconds });
      expect(fastest).toBeGreaterThan(motorwaySpeed);
    });
  }
});

describe('a raycast car that has left the ground', () => {
  const dropMetres = 3;
  const airborneSeconds = 0.4;

  /** A car dropped from on high with the throttle held until it has fallen for `airborneSeconds`. */
  const fallingUnderThrottle = () => {
    const [car] = extremes();
    const bench = new VehicleBench({ source: sourceOf(FLAT) });
    bench.addCar(car!, { placement: { ...car!.placement, yaw: 0 }, lift: dropMetres, contactModel: 'raycast' });
    bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
    for (let tick = 0; tick < airborneSeconds / STEP_SECONDS; tick++) {
      bench.step();
    }
    return { car, bench };
  };

  it('shows its spinning wheels on the speedometer, though it does not move along its nose', () => {
    const { bench } = fallingUnderThrottle();
    const { x, z } = bench.carPose()!.velocity;
    const shown = bench.speedometerSpeed();
    bench.dispose();
    expect(Math.hypot(x, z), 'falling straight down').toBeLessThan(0.1);
    expect(shown).toBeGreaterThan(1);
  });

  it('spins its driven wheels up under the throttle while its undriven wheels do not', () => {
    const { car, bench } = fallingUnderThrottle();
    const poses = bench.wheelPoses();
    bench.dispose();
    expect(
      poses.some(({ inContact }) => inContact),
      'still falling',
    ).toBe(false);
    const turned = (driven: boolean) =>
      car!.model.wheels.flatMap(({ leg }, index) =>
        (leg !== undefined) === driven ? [poses[index]!.spinRadians] : [],
      );
    expect(Math.min(...turned(true))).toBeGreaterThan(Math.max(...turned(false), 0));
  });
});
