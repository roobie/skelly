import { readFileSync } from 'node:fs';
import { type DriveInput, IDLE_INPUT, resistanceOf } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { type CarPose, SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { ARCADE_TUNING } from '../src/vehicleMotion/arcadeModel.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { CONTACT_MODELS, type ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { brakeDecel, fixtureHatch, fixtureTracked, RADIUS_METRES } from './driveSpikeFixtureCar.ts';
import {
  api,
  cruise,
  driveSpikeRegistry,
  FLAT,
  GRAVITY,
  GROUND_BLOCK,
  type Ground,
  type ParkedCar,
  parkedCars,
  sourceOf,
} from './driveSpikeSupport.ts';
import { extremes, LIFT_METRES, park, positionOf, run, type SpikeCar } from './driveSpikeTrials.ts';
import { scale } from './snapshotTestSupport.ts';

const BRAKE_LIMIT_SECONDS = 10;
const STOPPED_SPEED = 0.05;

/** From a standing start at full throttle for `accelerateSeconds`, then on the brake: its speed and its stopping distance. */
const stoppingFrom = (car: ParkedCar, contact: ContactModelName, accelerateSeconds: number) => {
  const spike = park({ car, contact });
  spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
  for (let tick = 0; tick < accelerateSeconds / STEP_SECONDS; tick++) {
    spike.step();
  }
  const start = spike.carPose()!;
  spike.driveInput = { ...IDLE_INPUT, brake: 1 };
  for (let tick = 0; tick < BRAKE_LIMIT_SECONDS / STEP_SECONDS && spike.carPose()!.speed > STOPPED_SPEED; tick++) {
    spike.step();
  }
  const metres = positionOf(spike.carPose()!).distanceTo(positionOf(start));
  spike.dispose();
  return { speed: start.speed, metres };
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** The car's speed over the ground; a raycast car at rest ends each step with gravity's fall in its velocity. */
const groundSpeed = ({ velocity }: CarPose): number => Math.hypot(velocity.x, velocity.z);

/** The car under the raycast model on flat ground, driven up to `speed`. */
const rollingAt = (car: SpikeCar, speed: number): SpikeWorld => {
  const runUpSeconds = 30;
  const spike = park({ car, contact: 'raycast' });
  spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
  for (let tick = 0; tick < runUpSeconds / STEP_SECONDS && groundSpeed(spike.carPose()!) < speed; tick++) {
    spike.step();
  }
  if (groundSpeed(spike.carPose()!) < speed) {
    throw new Error(`${car.blueprint} never reached ${speed} m/s`);
  }
  return spike;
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
const movingShare = ({ model }: SpikeCar): number =>
  model.massKg / (model.massKg + model.wheels.reduce((sum, { massKg }) => sum + massKg / 2, 0));

/** How many wheels the car stands with off the ground once it has settled. */
const liftedAtRest = (car: SpikeCar): number => {
  const spike = park({ car, contact: 'raycast' });
  const lifted = spike.wheelPoses().filter(({ inContact }) => !inContact).length;
  spike.dispose();
  return lifted;
};

/** How many times the load on the wheels behind its middle the wheels ahead of it carry, as the car stands now. */
const loadAhead = ({ model }: SpikeCar, spike: SpikeWorld): number => {
  const [ahead, behind] = [1, -1].map((sign) =>
    spike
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
  const stoppingMetres = (car: SpikeCar): number => {
    const spike = rollingAt(car, speed);
    const start = positionOf(spike.carPose()!);
    spike.driveInput = { ...IDLE_INPUT, brake: 1 };
    for (
      let tick = 0;
      tick < BRAKE_LIMIT_SECONDS / STEP_SECONDS && groundSpeed(spike.carPose()!) > STOPPED_SPEED;
      tick++
    ) {
      spike.step();
    }
    const pose = spike.carPose()!;
    spike.dispose();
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
  const slowedBy = (car: SpikeCar, input: Partial<DriveInput>): number => {
    const spike = rollingAt(car, speed);
    const start = groundSpeed(spike.carPose()!);
    spike.driveInput = { ...IDLE_INPUT, ...input };
    for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
      spike.step();
    }
    const lost = start - groundSpeed(spike.carPose()!);
    spike.dispose();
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
      const spike = rollingAt(TRACKED, TRACKED_BRAKING_SPEED);
      const start = groundSpeed(spike.carPose()!);
      spike.driveInput = { ...IDLE_INPUT, ...input };
      for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
        spike.step();
      }
      const lost = start - groundSpeed(spike.carPose()!);
      const ahead = loadAhead(TRACKED, spike);
      spike.dispose();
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
    const spike = rollingAt(empty, speed);
    spike.driveInput = { ...IDLE_INPUT, handbrake: true };
    for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
      spike.step();
    }
    const before = spike.wheelPoses().map(({ spinRadians }) => spinRadians);
    for (let tick = 0; tick < watchedSeconds / STEP_SECONDS; tick++) {
      spike.step();
    }
    const turned = spike.wheelPoses().map(({ spinRadians }, index) => Math.abs(spinRadians - before[index]!));
    const moving = groundSpeed(spike.carPose()!);
    spike.dispose();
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
    const spike = park({ car: TRACKED, contact: 'raycast' });
    const start = groundSpeed(spike.carPose()!);
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    // The speed the drive's torques at the wheels' rims would give the build, step by step, were nothing lost.
    const pulls: number[] = [];
    for (let tick = 0; tick < pullSeconds / STEP_SECONDS; tick++) {
      spike.step();
      const { torques } = spike.driveReading()!;
      const force = torques.reduce(
        (sum, torque, index) => sum + torque / TRACKED.model.wheels[index]!.rollingRadiusMetres,
        0,
      );
      pulls.push(force / TRACKED.model.massKg);
    }
    const driven = pulls.reduce((sum, pull) => sum + pull * STEP_SECONDS, 0);
    const gained = groundSpeed(spike.carPose()!) - start;
    const shifted = 1 / loadAhead(TRACKED, spike);
    const spinning = Math.max(
      ...spike
        .wheelPoses()
        .filter(({ inContact }) => inContact)
        .map(({ slip }) => Math.abs(slip ?? 0)),
    );
    spike.dispose();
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
  /** What the springs may hand back of what they stored on the way in, as a share of the energy the car came with. */
  const allowance = 0.1;
  /** One-block rises and dips a few blocks apart, past a flat run-up. */
  const rolling: Ground = (_x, z) =>
    GROUND_BLOCK + (z >= 0 && z < rollingBlocks ? Math.round(Math.sin(z * 0.7) + Math.sin(z * 0.23)) : 0);
  const car = parkedCars(driveSpikeRegistry()).find(({ blueprint }) => blueprint === 'classic_4x4')!;

  it('comes out of it with no more energy than it went in with, coasting over it', () => {
    const spike = new SpikeWorld({ api, source: sourceOf(rolling), gravity: GRAVITY });
    const start = -runUpBlocks * scale.blockSize;
    const placement = { position: [0, car.placement.position[1], start], yaw: 0 } as const;
    spike.addCar(car.model, placement, LIFT_METRES, CONTACT_MODELS.arcade);
    while (spike.carPose()!.position.z < 0) {
      spike.driveInput = { ...IDLE_INPUT, ...cruise(spike.carPose()!.speed, speed) };
      spike.step();
    }
    const energyOf = ({ speed: moving, position }: CarPose) => moving ** 2 / 2 + GRAVITY * position.y;
    const entry = spike.carPose()!;
    let most = energyOf(entry);
    spike.driveInput = IDLE_INPUT;
    while (spike.carPose()!.position.z < rollingBlocks * scale.blockSize && spike.carPose()!.speed > 1) {
      spike.step();
      most = Math.max(most, energyOf(spike.carPose()!));
    }
    spike.dispose();
    expect(most - energyOf(entry)).toBeLessThan((allowance * entry.speed ** 2) / 2);
  });
});

describe('full throttle on the flat', () => {
  const motorwaySpeed = 100 / 3.6;
  /** Long enough to pass 100 km/h, short of the slow approach to the top speed, which would cost the default run. */
  const seconds = 20;
  const fourByFour = parkedCars(driveSpikeRegistry()).find(({ blueprint }) => blueprint === 'classic_4x4')!;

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
    const spike = new SpikeWorld({ api, source: sourceOf(FLAT), gravity: GRAVITY });
    spike.addCar(car!.model, { ...car!.placement, yaw: 0 }, dropMetres, CONTACT_MODELS.raycast);
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    for (let tick = 0; tick < airborneSeconds / STEP_SECONDS; tick++) {
      spike.step();
    }
    return { car, spike };
  };

  it('shows its spinning wheels on the speedometer, though it does not move along its nose', () => {
    const { spike } = fallingUnderThrottle();
    const { x, z } = spike.carPose()!.velocity;
    const shown = spike.speedometerSpeed();
    spike.dispose();
    expect(Math.hypot(x, z), 'falling straight down').toBeLessThan(0.1);
    expect(shown).toBeGreaterThan(1);
  });

  it('spins its driven wheels up under the throttle while its undriven wheels do not', () => {
    const { car, spike } = fallingUnderThrottle();
    const poses = spike.wheelPoses();
    spike.dispose();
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
