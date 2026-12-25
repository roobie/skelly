import { readFileSync } from 'node:fs';
import { DriveControls } from '@skelly/engine/input';
import { sinCosOf } from '@skelly/engine/math';
import { simSeconds } from '@skelly/engine/sim';
import type { CarModel } from '@skelly/engine/vehicles';
import {
  axlesOf,
  IDLE_INPUT,
  REVERSE_GEAR,
  steeringOf,
  type WheelBrake,
  type WheelPose,
  wheelbaseOf,
} from '@skelly/engine/vehicles';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { type CarPose, SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { type ContactContext, MAX_STEER_RADIANS, STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { CONTACT_MODELS, type ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { LEFT } from '../src/vehicleMotion/frameAxes.ts';
import { fixtureCar, fixtureHatch } from './driveSpikeFixtureCar.ts';
import { STEERING } from './driveSpikeKeys.ts';
import { api, cruise, FLAT, GRAVITY, GROUND_BLOCK, type ParkedCar, parkedCars, sourceOf } from './driveSpikeSupport.ts';
import {
  extremes,
  LIFT_METRES,
  multiAxle,
  noseOf,
  park,
  positionOf,
  quaternionOf,
  run,
  SETTLE_SECONDS,
  steerable,
} from './driveSpikeTrials.ts';
import { scale } from './snapshotTestSupport.ts';

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('contact models drive a steerable car', () => {
  const cars = extremes();
  const wheelDriven: readonly ContactModelName[] = ['arcade', 'raycast'];

  it('finds two different cars to try', () => {
    expect(cars[0]!.blueprint).not.toBe(cars[1]!.blueprint);
  });

  for (const contact of wheelDriven) {
    it(`${contact}: throttle moves the car along its nose, forwards and in reverse`, () => {
      for (const car of cars) {
        expect(run({ car, contact, input: { throttle: 1 }, seconds: 2 }).along).toBeGreaterThan(1);
        expect(run({ car, contact, input: { throttle: 1, shift: REVERSE_GEAR }, seconds: 2 }).along).toBeLessThan(-0.5);
      }
    });

    it(`${contact}: a car driven forwards turns its wheels the way the drawing rolls them`, () => {
      for (const car of cars) {
        expect(run({ car, contact, input: { throttle: 1 }, seconds: 1 }).spin).toBeGreaterThan(0);
      }
    });

    it(`${contact}: steering right turns the nose right and steering left turns it left`, () => {
      for (const car of cars) {
        const right = run({ car, contact, input: { throttle: 0.5, steer: 0.3 }, seconds: 1.5 });
        const left = run({ car, contact, input: { throttle: 0.5, steer: -0.3 }, seconds: 1.5 });
        expect(right.turn).toBeLessThan(-0.05);
        expect(left.turn).toBeGreaterThan(0.05);
      }
    });
  }
});

describe('the raycast model on more than four wheels', () => {
  const sideSpeed = 1;
  const watchedSteps = 6;

  /** The car's sideways speed over the steps after it is set sliding sideways, settled on flat ground. */
  const slideOf = (car: ParkedCar): number[] => {
    let body: ContactContext['body'] | undefined;
    const spike = new SpikeWorld({ api, source: sourceOf(FLAT), gravity: GRAVITY });
    spike.addCar(car.model, { ...car.placement, yaw: 0 }, LIFT_METRES, (context) => {
      ({ body } = context);
      return CONTACT_MODELS.raycast(context);
    });
    for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
      spike.step();
    }
    const left = new Vector3(...LEFT).applyQuaternion(quaternionOf(spike.carPose()!));
    body!.setLinvel(left.clone().multiplyScalar(sideSpeed), true);
    const across: number[] = [];
    for (let tick = 0; tick < watchedSteps; tick++) {
      spike.step();
      across.push(new Vector3().copy(body!.linvel()).dot(left));
    }
    spike.dispose();
    return across;
  };

  it('lets a sideways slide die away without reversing it, however many wheels share the grip', () => {
    const wheeled = parkedCars().filter(({ model }) => model.wheels.length > 4);
    expect(wheeled.length, 'builds on more than four wheels').toBeGreaterThan(0);
    for (const car of wheeled) {
      const across = slideOf(car);
      across.forEach((speed, step) => {
        expect(speed, `${car.blueprint} step ${step}`).toBeGreaterThanOrEqual(0);
        expect(speed, `${car.blueprint} step ${step}`).toBeLessThanOrEqual(step === 0 ? sideSpeed : across[step - 1]!);
      });
    }
  });
});

describe('the arcade model weighs a car against its axles, not its tyres', () => {
  const sameTurn = 0.01;
  const input = { throttle: 0.5, steer: 0.3 };
  const turnOf = (car: ParkedCar): number => run({ car, contact: 'arcade', input, seconds: 1.5 }).turn;

  /** The car standing on `wheels` alone, with its centre of mass moved over the middle of their axles. */
  const balancedOn = (car: ParkedCar, wheels: CarModel['wheels']): ParkedCar => {
    const [x, y] = car.model.centreOfMass;
    const stations = axlesOf({ wheels }).map((axle) => wheels[axle[0]!]!.axle[2]);
    const z = stations.reduce((sum, station) => sum + station, 0) / stations.length;
    return { ...car, model: { ...car.model, wheels, centreOfMass: [x, y, z] } };
  };

  it('turns a car balanced over its middle axles as the same car balanced over its end axles', () => {
    const cars = multiAxle();
    expect(cars.length, 'a build on more than two axles').toBeGreaterThan(0);
    for (const car of cars) {
      const axles = axlesOf(car.model);
      const front = axles[0]!.map((index) => car.model.wheels[index]!);
      const behind = car.model.wheels.filter((wheel) => !front.includes(wheel));
      // Every wheel behind the front axle gathers on one rear end axle where the whole rear group's middle was, so both
      // cars keep one wheelbase and the same wheels, and so the same drive.
      const rearZ = front[0]!.axle[2] - wheelbaseOf(car.model);
      const ends = [
        ...front,
        ...behind.map((wheel) => ({ ...wheel, axle: [wheel.axle[0]!, wheel.axle[1]!, rearZ] as const })),
      ];
      expect(wheelbaseOf({ wheels: ends }), car.blueprint).toBeCloseTo(wheelbaseOf(car.model), 6);
      const [all, endsOnly] = [balancedOn(car, car.model.wheels), balancedOn(car, ends)].map(turnOf);
      expect(Math.abs(all! / endsOnly! - 1), car.blueprint).toBeLessThan(sameTurn);
    }
  });

  it('turns a car on twin tyres as the same car on one tyre at each end of each axle', () => {
    const twinned = parkedCars().filter((car) => steerable(car) && axlesOf(car.model).some((axle) => axle.length > 2));
    expect(twinned.length, 'a build with twin tyres').toBeGreaterThan(0);
    for (const car of twinned) {
      const { wheels } = car.model;
      const outermost = axlesOf(car.model).flatMap((axle) => {
        const across = axle.map((index) => wheels[index]!.axle[0]);
        return [axle[across.indexOf(Math.max(...across))]!, axle[across.indexOf(Math.min(...across))]!];
      });
      const single = { ...car, model: { ...car.model, wheels: outermost.map((index) => wheels[index]!) } };
      expect(Math.abs(turnOf(car) / turnOf(single) - 1), car.blueprint).toBeLessThan(sameTurn);
    }
  });
});

describe('the arcade model turns a car by its wheelbase', () => {
  it('turns a car with a longer wheelbase less at the same steer and speed', () => {
    const car = extremes()[0]!;
    const stretched = (factor: number): ParkedCar => {
      const [x, y, z] = car.model.centreOfMass;
      const wheels = car.model.wheels.map(({ axle: [wx, wy, wz], ...wheel }) => ({
        ...wheel,
        axle: [wx, wy, wz * factor] as const,
      }));
      return { ...car, model: { ...car.model, wheels, centreOfMass: [x, y, z * factor] } };
    };
    const turnOf = (factor: number): number =>
      Math.abs(
        run({ car: stretched(factor), contact: 'arcade', input: { throttle: 0.5, steer: 0.3 }, seconds: 1.5 }).turn,
      );
    // The bicycle form halves the turn; the margin keeps simulation noise from passing a model that ignores the wheelbase.
    expect(turnOf(2)).toBeLessThan(0.75 * turnOf(1));
  });
});

describe('the raycast model steers about one turn centre', () => {
  it('holds the applied steering with the tyres through a skipped contact step and centres it on reset', () => {
    const car = fixtureHatch(1200);
    const source = sourceOf(FLAT);
    const spike = park({ car, contact: 'raycast', source });
    const front = car.model.wheels.findIndex(({ steered }) => steered);
    const heading = () => spike.wheelPoses()[front]!.steer.sin;
    spike.driveInput = { ...IDLE_INPUT, steer: 0.5 };
    spike.step();
    const turned = heading();
    expect(turned).not.toBe(0);
    // An edit under the car rebuilds its ground, which the contact model waits one step for.
    const { x, z } = spike.carPose()!.position;
    const [bx, bz] = [Math.floor(x / scale.blockSize), Math.floor(z / scale.blockSize)];
    source.fire({ min: [bx, GROUND_BLOCK, bz], max: [bx + 1, GROUND_BLOCK + 1, bz + 1] });
    spike.beforeStep = () => {
      spike.driveInput = { ...IDLE_INPUT, steer: -1 };
    };
    spike.step();
    expect(heading()).toBe(turned);
    expect(spike.appliedSteer).toBe(0.5);
    spike.step();
    expect(heading() * turned).toBeLessThan(0);
    expect(spike.appliedSteer).toBe(-1);
    spike.moveCar(car.placement, LIFT_METRES, CONTACT_MODELS.raycast);
    expect(spike.appliedSteer).toBe(0);
    spike.dispose();
  });

  it("turns each steered wheel to the heading the build's steering gives it, to the right for a right steer", () => {
    const unbraked: WheelBrake = { pedal: 0, handbrake: 0 };
    const car = fixtureCar({
      name: 'fixture with two steered axles and a tandem',
      massKg: 4000,
      axles: [
        { z: 2.4, steered: true, brake: unbraked },
        { z: 1.2, steered: true, brake: unbraked },
        { z: -1.2, driven: true, brake: unbraked },
        { z: -2.4, driven: true, brake: unbraked },
      ],
    });
    const spike = park({ car, contact: 'raycast' });
    spike.driveInput = { ...IDLE_INPUT, steer: 1 };
    spike.step();
    const poses = spike.wheelPoses();
    spike.dispose();
    const asked = sinCosOf(-MAX_STEER_RADIANS);
    const expected = steeringOf(car.model.wheels)(asked.sin / asked.cos);
    car.model.wheels.forEach(({ steered }, index) => {
      expect(poses[index]!.steer, `wheel ${index}`).toEqual(expected[index]);
      if (steered) {
        // Right is negative about up.
        expect(poses[index]!.steer.sin, `wheel ${index} turns right`).toBeLessThan(0);
      }
    });
  });

  it('slides the first and the last unsteered axle of a tandem opposite ways through a slow turn', () => {
    const turnSpeed = 3;
    const turnSeconds = 8;
    const cars = multiAxle();
    expect(cars.length, 'a build on more than two axles').toBeGreaterThan(0);
    for (const car of cars) {
      const unsteered = axlesOf(car.model).filter((axle) => !car.model.wheels[axle[0]!]!.steered);
      expect(unsteered.length, car.blueprint).toBeGreaterThan(1);
      const spike = park({ car, contact: 'raycast' });
      /** Where the middles of the first and the last unsteered axle are, and the car's left. */
      const stations = () => {
        const pose = spike.carPose()!;
        const at = (axle: number[]) =>
          new Vector3(0, 0, car.model.wheels[axle[0]!]!.axle[2])
            .applyQuaternion(quaternionOf(pose))
            .add(positionOf(pose));
        return {
          ends: [at(unsteered[0]!), at(unsteered.at(-1)!)],
          left: new Vector3(...LEFT).applyQuaternion(quaternionOf(pose)),
        };
      };
      let before = stations();
      for (let tick = 0; tick < turnSeconds / STEP_SECONDS; tick++) {
        before = stations();
        spike.driveInput = { ...IDLE_INPUT, ...cruise(spike.carPose()!.speed, turnSpeed), steer: 1 };
        spike.step();
      }
      const { ends, left } = stations();
      spike.dispose();
      const [first, last] = ends.map((end, index) => end.sub(before.ends[index]!).dot(left));
      expect(first! * last!, `${car.blueprint} axles slide ${first} and ${last}`).toBeLessThan(0);
    }
  });
});

describe('a raycast car tapped off its line at speed on level block ground', () => {
  const speed = 25;
  const runUpMetres = 900;
  const holdSeconds = 1;
  const tapSeconds = 0.1;
  const afterSeconds = 6;
  /** The cylinder sweep's own error on level ground is millimetres; a seam it slips into puts a wheel centimetres under. */
  const sinkMetres = 0.01;
  const straightYawRate = 0.01;
  const ground = (GROUND_BLOCK + 1) * scale.blockSize;
  const wheelAt = (z: number, left: number, front: boolean) => ({
    axle: [0.755 * left, 0.402, z] as const,
    rollingRadiusMetres: 0.406_25,
    widthMetres: 0.25,
    massKg: 32,
    tyre: {
      longitudinal: { friction: 0.8, peakSlip: 0.14, relaxationMetres: 0.4 },
      lateral: { friction: 0.75, peakSlip: 0.18, relaxationMetres: 0.4 },
    },
    spins: true,
    steered: front,
    leg: front ? 1 : 0,
    sprung: true,
  });
  const hull = [{ min: [-0.9, 0.45, -2.2], max: [0.9, 1.8, 2.2] }] as const;
  /**
   * An off-roader on solid axles driven at both ends: on such a build a small tap at speed rolled a wheel's sweep into a
   * seam between level blocks, where it met a buried side face and threw the car off its line.
   */
  const car: CarModel = {
    massKg: 1800,
    centreOfMass: [0, 0.75, -0.15],
    inertiaDiagonal: [3000, 3300, 900],
    hullBoxes: hull,
    boxes: hull,
    wheels: [wheelAt(1.34, -1, true), wheelAt(1.34, 1, true), wheelAt(-1.2, -1, false), wheelAt(-1.2, 1, false)],
    drive: {
      engine: {
        idleRevs: 800,
        redlineRevs: 5000,
        torqueCurve: [
          [800, 200],
          [2500, 300],
          [5000, 240],
        ],
        brakingNm: 40,
        startSimSeconds: simSeconds(0.5),
        fuel: 'gasoline',
        idleLitresPerSimHour: 1,
        litresPerKilowattHour: 0.3,
      },
      gearbox: { shift: 'automatic', ratios: [3.6, 2.1, 1.4, 1.0, 0.8], reverseRatio: 3.6, shiftMargin: 0.05 },
      legs: [
        { fittingId: 'rear-axle', share: 0.5, finalDrive: 4.1, carries: new Set() },
        { fittingId: 'front-axle', share: 0.5, finalDrive: 4.1, carries: new Set() },
      ],
      couplings: [{ outputs: [[0], [1]] }],
    },
    beams: [
      {
        kind: 'solid',
        fittingId: 'front-axle',
        ends: [1, 0],
        along: 0,
        pivot: [0, 0.402, 1.34],
        offsets: [0.755, -0.755],
        articulationMetres: 0.4,
        twistShare: 0.44,
        riders: [],
      },
      {
        kind: 'solid',
        fittingId: 'rear-axle',
        ends: [3, 2],
        along: 0,
        pivot: [0, 0.402, -1.2],
        offsets: [0.755, -0.755],
        articulationMetres: 0.4,
        twistShare: 0.44,
        riders: [],
      },
    ],
    bars: [
      { fittingId: 'front-axle', ends: [1, 0], stiffness: 20_000, damping: 1000 },
      { fittingId: 'rear-axle', ends: [3, 2], stiffness: 20_000, damping: 1000 },
    ],
    brakes: [0, 1, 2, 3].map(() => ({ pedal: 1500, handbrake: 0 })),
  };

  /** How far the car's nose turns about up, positive left. */
  const headingOf = (pose: CarPose) => {
    const nose = noseOf(pose);
    return Math.atan2(nose.x, nose.z);
  };
  /** How deep the lowest point of a touching wheel's tread mid-plane sits under the ground's top, on the pose it stepped from. */
  const deepestSink = (pose: CarPose, wheels: readonly WheelPose[]): number => {
    const turn = quaternionOf(pose);
    const up = new Vector3(0, 1, 0).applyQuaternion(turn);
    return Math.max(
      ...wheels.flatMap(({ inContact, suspensionMetres }, index) => {
        const { axle, rollingRadiusMetres } = car.wheels[index]!;
        const hub = new Vector3(...axle)
          .applyQuaternion(turn)
          .add(positionOf(pose))
          .addScaledVector(up, suspensionMetres);
        return inContact ? [ground - hub.addScaledVector(up, -rollingRadiusMetres).y] : [];
      }),
    );
  };

  const outcome = { reached: 0, heldYawRate: 0, touched: 0, sink: 0, railsTurn: 0, turn: 0, endYawRate: 0 };

  // Cruises the car up to speed straight along the block grid, holds it hands off, taps the right key, and lets go.
  beforeAll(() => {
    let body: ContactContext['body'] | undefined;
    const spike = new SpikeWorld({ api, source: sourceOf(FLAT), gravity: GRAVITY });
    spike.addCar(car, { position: [0, ground, -runUpMetres], yaw: 0 }, LIFT_METRES, (context) => {
      ({ body } = context);
      return CONTACT_MODELS.raycast(context);
    });
    const controls = new DriveControls(STEERING);
    const keys = { throttle: false, brake: false, left: false, right: false, starter: false };
    const drive = (right: boolean) => {
      const pose = spike.carPose()!;
      const { steer } = controls.step({ ...keys, right });
      spike.driveInput = { ...IDLE_INPUT, ...cruise(pose.speed, speed), steer };
      spike.step();
      return { pose, steer };
    };
    for (let tick = 0; tick < (2 * runUpMetres) / speed / STEP_SECONDS && spike.carPose()!.speed < speed; tick++) {
      drive(false);
    }
    outcome.reached = spike.carPose()!.speed;
    for (let tick = 0; tick < holdSeconds / STEP_SECONDS; tick++) {
      drive(false);
      outcome.heldYawRate = Math.max(outcome.heldYawRate, Math.abs(body!.angvel().y));
    }
    const before = headingOf(spike.carPose()!);
    const wheelbase = wheelbaseOf(car);
    for (let tick = 0; tick < (tapSeconds + afterSeconds) / STEP_SECONDS; tick++) {
      const { pose, steer } = drive(tick < tapSeconds / STEP_SECONDS);
      const wheels = spike.wheelPoses();
      outcome.touched += wheels.filter(({ inContact }) => inContact).length;
      outcome.sink = Math.max(outcome.sink, deepestSink(pose, wheels));
      // A car on rails turns its nose by the steered wheels' angle over the wheelbase for each metre it travels.
      outcome.railsTurn += (pose.speed * Math.tan(steer * MAX_STEER_RADIANS) * STEP_SECONDS) / wheelbase;
    }
    outcome.turn = before - headingOf(spike.carPose()!);
    outcome.endYawRate = Math.abs(body!.angvel().y);
    spike.dispose();
  });

  it('holds a straight line at speed with no input', () => {
    expect(outcome.reached).toBeGreaterThanOrEqual(speed);
    expect(outcome.heldYawRate).toBeLessThan(straightYawRate);
  });

  it('keeps every wheel on top of the ground while the tap rolls and yaws it across the block grid', () => {
    expect(outcome.touched, 'wheels stayed on the ground').toBeGreaterThan(0);
    expect(outcome.sink).toBeLessThan(sinkMetres);
  });

  it('turns no further than a car on rails would from the same tap, and drives straight again', () => {
    const { turn, railsTurn, endYawRate } = outcome;
    expect(railsTurn, 'the tap turned the wheels').toBeGreaterThan(0);
    expect(turn).toBeGreaterThan(0);
    expect(turn).toBeLessThan(railsTurn);
    expect(endYawRate).toBeLessThan(straightYawRate);
  });
});
