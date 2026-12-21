import { readFileSync } from 'node:fs';
import { DriveControls } from '@skelly/engine/input';
import { simSeconds } from '@skelly/engine/sim';
import {
  type DriveInput,
  NEUTRAL_GEAR,
  REVERSE_GEAR,
  staticLoadShares,
  steeringOf,
  type WheelBrake,
} from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { ARCADE_TUNING } from '../src/debug/driveSpike/arcadeModel.ts';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { type ContactContext, MAX_STEER_RADIANS } from '../src/debug/driveSpike/contactModel.ts';
import { CONTACT_MODELS, type ContactModelName } from '../src/debug/driveSpike/contactModels.ts';
import { IDLE_INPUT, PARKED_INPUT, type WheelPose } from '../src/debug/driveSpike/driveInput.ts';
import { drivelineOf } from '../src/debug/driveSpike/driveline.ts';
import { sinCosOf } from '../src/debug/driveSpike/exactTrig.ts';
import { type CarPose, SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import type { SurfaceKind } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { axlesOf, FORWARD, GRAVITY, LEFT, wheelbaseOf } from '../src/debug/driveSpike/vehicleFrame.ts';
import { brakeDecel, fixtureCar, fixtureHatch, fixtureTracked, RADIUS_METRES } from './driveSpikeFixtureCar.ts';
import {
  api,
  cruise,
  driveSpikeRegistry,
  FLAT,
  GROUND_BLOCK,
  type Ground,
  type ParkedCar,
  parkedCars,
  sourceOf,
} from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';

const LIFT_METRES = 0.2;
const SETTLE_SECONDS = 2;
const BRAKE_LIMIT_SECONDS = 10;
const STOPPED_SPEED = 0.05;
const SURFACES: readonly SurfaceKind[] = ['voxels', 'heightfield'];

/** A car to put down in the spike: a shipped build parked, or a test's own. */
type SpikeCar = Pick<ParkedCar, 'blueprint' | 'model' | 'placement'>;

interface Trial {
  readonly car: SpikeCar;
  readonly contact: ContactModelName;
  readonly ground?: Ground;
  readonly surface?: SurfaceKind;
  readonly input?: Partial<DriveInput>;
  readonly seconds: number;
}

/** What a car did over a trial, measured against the nose it had when the input began. */
interface Outcome {
  /** Metres moved along the starting nose. */
  readonly along: number;
  /** Radians the nose turned about up since the input began: positive is left, negative is right. */
  readonly turn: number;
  /** Metres moved over the ground plane. */
  readonly drift: number;
  /** The lowest height the car reached from the input's start, relative to where it began. */
  readonly lowest: number;
  /** Radians the first wheel turned about its axle, as the drawing turns it: positive rolls the car forwards. */
  readonly spin: number;
  /** The highest speed the car reached during the input. */
  readonly fastest: number;
}

const quaternionOf = ({ rotation: q }: CarPose) => new Quaternion(q.x, q.y, q.z, q.w);
const positionOf = ({ position: p }: CarPose) => new Vector3(p.x, p.y, p.z);
const noseOf = (pose: CarPose) => FORWARD.clone().applyQuaternion(quaternionOf(pose));

/** Parks the car on `ground`, level with its start and settled, in the spike world. */
const park = ({ car, contact, ground = FLAT, surface = 'voxels' }: Omit<Trial, 'input' | 'seconds'>): SpikeWorld => {
  const spike = new SpikeWorld({ api, source: sourceOf(ground), surface });
  spike.addCar(car.model, { ...car.placement, yaw: 0 }, LIFT_METRES, CONTACT_MODELS[contact]);
  for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
    spike.step();
  }
  return spike;
};

/** Parks the car, lets it settle, then applies `input` for `seconds`. */
const run = ({ input = {}, seconds, ...parking }: Trial): Outcome => {
  const spike = park(parking);
  const start = spike.carPose()!;
  spike.driveInput = { ...IDLE_INPUT, ...input };
  let lowest = 0;
  let fastest = 0;
  const spun = spike.wheelPoses()[0]?.spinRadians ?? 0;
  for (let tick = 0; tick < seconds / STEP_SECONDS; tick++) {
    spike.step();
    lowest = Math.min(lowest, spike.carPose()!.position.y - start.position.y);
    fastest = Math.max(fastest, spike.carPose()!.speed);
  }
  const end = spike.carPose()!;
  const spin = (spike.wheelPoses()[0]?.spinRadians ?? 0) - spun;
  spike.dispose();
  const [startNose, endNose] = [noseOf(start), noseOf(end)];
  const moved = positionOf(end).sub(positionOf(start));
  return {
    along: moved.dot(startNose),
    turn: Math.atan2(startNose.clone().cross(endNose).y, startNose.dot(endNose)),
    drift: Math.hypot(moved.x, moved.z),
    lowest,
    spin,
    fastest,
  };
};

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

const steerable = ({ model }: ParkedCar) =>
  model.wheels.length >= 4 &&
  model.wheels.some(({ leg }) => leg !== undefined) &&
  model.wheels.some(({ steered }) => steered);

/** The lightest and the heaviest car that has a driven and a steered wheel, so one model is tried at both extremes. */
const extremes = (): ParkedCar[] => {
  const byMass = parkedCars()
    .filter(steerable)
    .sort((a, b) => a.model.massKg - b.model.massKg);
  return [byMass[0]!, byMass.at(-1)!];
};

/** How many blocks a terrace runs before the next one rises a block. */
const TERRACE_RUN = 6;
/** Rises along the car's nose. */
const terraces: Ground = (_x, z) => GROUND_BLOCK + Math.floor(z / TERRACE_RUN);
/** Rises across the car's nose, so a parked car has the slope at its side. */
const crossTerraces: Ground = (x) => GROUND_BLOCK + Math.floor(x / TERRACE_RUN);

describe('contact models drive a steerable car', () => {
  const cars = extremes();
  const wheelDriven: readonly ContactModelName[] = ['arcade', 'raycast'];

  it('finds two different cars to try', () => {
    expect(cars[0]!.blueprint).not.toBe(cars[1]!.blueprint);
  });

  for (const contact of wheelDriven) {
    for (const surface of SURFACES) {
      it(`${contact} on ${surface}: throttle moves the car along its nose, forwards and in reverse`, () => {
        for (const car of cars) {
          expect(run({ car, contact, surface, input: { throttle: 1 }, seconds: 2 }).along).toBeGreaterThan(1);
          expect(
            run({ car, contact, surface, input: { throttle: 1, shift: REVERSE_GEAR }, seconds: 2 }).along,
          ).toBeLessThan(-0.5);
        }
      });

      it(`${contact} on ${surface}: a car driven forwards turns its wheels the way the drawing rolls them`, () => {
        for (const car of cars) {
          expect(run({ car, contact, surface, input: { throttle: 1 }, seconds: 1 }).spin).toBeGreaterThan(0);
        }
      });

      it(`${contact} on ${surface}: steering right turns the nose right and steering left turns it left`, () => {
        for (const car of cars) {
          const right = run({ car, contact, surface, input: { throttle: 0.5, steer: 0.3 }, seconds: 1.5 });
          const left = run({ car, contact, surface, input: { throttle: 0.5, steer: -0.3 }, seconds: 1.5 });
          expect(right.turn).toBeLessThan(-0.05);
          expect(left.turn).toBeGreaterThan(0.05);
        }
      });
    }
  }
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

describe('the raycast model rides a wheel up the lip of a step', () => {
  const block = scale.blockSize;
  const approachMetres = 25;
  const climbSeconds = 14;

  /**
   * The build without the parts of its hull that reach ahead of its front axle lower than the step, so only a wheel can
   * meet the step first. A part under the front axle, such as its housing, meets the face before a tyre at speed has
   * lifted the body over the lip, whatever the tyre does.
   */
  const clearOfStep = (car: ParkedCar): ParkedCar => {
    const frontAxle = Math.max(...car.model.wheels.map(({ axle }) => axle[2]));
    const hullBoxes = car.model.hullBoxes.filter((box) => box.max[2] <= frontAxle || box.min[1] > block * 1.1);
    return { ...car, model: { ...car.model, hullBoxes } };
  };

  it('rides the front wheels of a car whose hull clears a one-block step up the lip, on voxels', () => {
    const [lightest] = parkedCars()
      .filter((candidate) => candidate.model.wheels.length >= 4)
      .sort((a, b) => a.model.massKg - b.model.massKg);
    const car = clearOfStep(lightest!);
    const stepBlock = Math.ceil((car.placement.position[2] + approachMetres) / block);
    const ground: Ground = (_x, z) => GROUND_BLOCK + (z >= stepBlock ? 1 : 0);
    const spike = park({ car, contact: 'raycast', ground });
    const start = spike.carPose()!.position;
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    let highest = start.y;
    for (let tick = 0; tick < climbSeconds / STEP_SECONDS; tick++) {
      spike.step();
      highest = Math.max(highest, spike.carPose()!.position.y);
    }
    const end = spike.carPose()!.position;
    spike.dispose();
    // Only that the front wheels ride up the lip, not the hull striking the face and stopping the car: a tyre pushes
    // along the ground, so a lip about as high as a wheel's radius is no climb for a car, whatever its run-up.
    expect(end.z).toBeGreaterThan(
      stepBlock * block - car.model.wheels.reduce((far, { axle }) => Math.max(far, axle[2]), 0) - block,
    );
    expect(highest - start.y, 'the front wheels rode up the lip').toBeGreaterThan(block / 2);
  });
});

describe('the raycast model climbs a bare one-block step', () => {
  const block = scale.blockSize;
  const approachMetres = 5;
  const climbSeconds = 8;

  /** Builds whose front and rear axles turn together and whose wheels stand as tall as the step, by those properties. */
  const climbers = parkedCars().filter(
    ({ model }) =>
      (model.drive?.couplings.length ?? 0) > 0 &&
      model.wheels.every(({ rollingRadiusMetres }) => rollingRadiusMetres >= block),
  );

  it('has such builds to drive', () => {
    expect(climbers.length).toBeGreaterThan(0);
  });

  // At the lip a wheel lifts or loses its load and races. With every divider open that ran the engine past its redline
  // and took the drive from the wheels that gripped; a coupled case passes it to them instead.
  it.each(climbers.map((car) => [car.blueprint, car] as const))(
    '%s gets its whole length up the step, on voxels',
    (_, car) => {
      const nose = Math.max(...car.model.wheels.map(({ axle }) => axle[2]));
      const tail = Math.min(...car.model.wheels.map(({ axle }) => axle[2]));
      const stepBlock = Math.ceil((car.placement.position[2] + nose + approachMetres) / block);
      const ground: Ground = (_x, z) => GROUND_BLOCK + (z >= stepBlock ? 1 : 0);
      const spike = park({ car, contact: 'raycast', ground });
      const start = spike.carPose()!.position;
      spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
      const up = () => spike.carPose()!.position.z + tail > stepBlock * block + block;
      for (let tick = 0; tick < climbSeconds / STEP_SECONDS && !up(); tick++) {
        spike.step();
      }
      const end = spike.carPose()!.position;
      spike.dispose();
      expect(end.z + tail, 'the rearmost axle is past the step').toBeGreaterThan(stepBlock * block + block);
      expect(end.y - start.y, 'the build stands on the step').toBeGreaterThan(block * 0.8);
    },
  );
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

  // Driven from the drop, so neither car sleeps: when a parked car falls asleep turns on rounding, and a sleeping car
  // wakes to a different step than a waking one.
  it('drives a build the same whichever way round its wheels are listed', () => {
    const [car] = parkedCars()
      .filter(({ model }) => model.wheels.length >= 4)
      .sort((a, b) => a.model.massKg - b.model.massKg);
    const spikes = [car!.model, reversed(car!.model)].map((model) => {
      const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels' });
      spike.addCar(model, { ...car!.placement, yaw: 0 }, LIFT_METRES, CONTACT_MODELS.raycast);
      spike.driveInput = { ...IDLE_INPUT, throttle: 1, steer: 0.5 };
      return spike;
    });
    for (let tick = 0; tick < 2 / STEP_SECONDS; tick++) {
      for (const spike of spikes) {
        spike.step();
      }
    }
    const [listed, turned] = spikes.map((spike) => {
      const { position, velocity } = spike.carPose()!;
      spike.dispose();
      return { position: new Vector3().copy(position), velocity: new Vector3().copy(velocity) };
    });
    expect(listed!.position.distanceTo(turned!.position), 'where it ends').toBeLessThan(agreement);
    expect(listed!.velocity.distanceTo(turned!.velocity), 'how it moves').toBeLessThan(agreement);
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

/** Steerable builds on more than two axles, where a model that assumes a front and a rear pair goes wrong. */
const multiAxle = (): ParkedCar[] => parkedCars().filter((car) => steerable(car) && axlesOf(car.model).length > 2);

describe('a parked car stands on all of its wheels', () => {
  const settleSeconds = 2;
  const stillMetres = 0.05;
  const levelMargin = 0.03;
  const weightMargin = 0.02;
  const balanceMetres = 0.05;

  for (const contact of ['arcade', 'raycast'] as const) {
    for (const surface of ['voxels', 'ramps'] as const) {
      it(`${contact} on ${surface}: settles level and still, its wheels carrying its weight under its centre of mass`, () => {
        const cars = [...extremes(), ...multiAxle()];
        expect(multiAxle().length, 'a build on more than two axles').toBeGreaterThan(0);
        for (const car of cars) {
          const spike = park({ car, contact, surface });
          const settled = spike.carPose()!;
          for (let tick = 0; tick < settleSeconds / STEP_SECONDS; tick++) {
            spike.step();
          }
          const pose = spike.carPose()!;
          const loads = spike.wheelPoses().map(({ loadNewtons }) => loadNewtons ?? 0);
          spike.dispose();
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
  }
});

describe('a parked car asleep', () => {
  const sleepSeconds = 10;
  const wakeSteps = 10;
  const jumpSpeed = 0.05;

  for (const contact of ['arcade', 'raycast'] as const) {
    it(`${contact}: shows a shift of a sleeping car's hand-shifted box on its clutch without waking`, () => {
      const car = extremes().find(({ model }) => model.drive?.gearbox.shift === 'manual')!;
      let body: ContactContext['body'] | undefined;
      const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels', handShifted: true });
      spike.addCar(car.model, { ...car.placement, yaw: 0 }, LIFT_METRES, (context) => {
        ({ body } = context);
        return CONTACT_MODELS[contact](context);
      });
      for (let tick = 0; tick < sleepSeconds / STEP_SECONDS && !body!.isSleeping(); tick++) {
        spike.step();
      }
      const shifted = (shift: number) => {
        spike.driveInput = { ...IDLE_INPUT, shift };
        spike.step();
        spike.driveInput = IDLE_INPUT;
        return { asleep: body!.isSleeping(), clutch: spike.clutchEngagement() };
      };
      const standing = { asleep: body!.isSleeping(), clutch: spike.clutchEngagement() };
      const [neutral, inGear] = [shifted(NEUTRAL_GEAR), shifted(1)];
      spike.dispose();
      expect(standing, `${car.blueprint} standing in gear`).toEqual({ asleep: true, clutch: 0 });
      expect(neutral, `${car.blueprint} in neutral`).toEqual({ asleep: true, clutch: 1 });
      expect(inGear, `${car.blueprint} back in gear`).toEqual({ asleep: true, clutch: 0 });
    });

    it(`${contact}: turns its steered wheels without waking, and wakes to the throttle without a jump`, () => {
      for (const car of extremes()) {
        let body: ContactContext['body'] | undefined;
        const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels' });
        spike.addCar(car.model, { ...car.placement, yaw: 0 }, LIFT_METRES, (context) => {
          ({ body } = context);
          return CONTACT_MODELS[contact](context);
        });
        for (let tick = 0; tick < sleepSeconds / STEP_SECONDS && !body!.isSleeping(); tick++) {
          spike.step();
        }
        expect(body!.isSleeping(), `${car.blueprint} fell asleep`).toBe(true);
        spike.driveInput = { ...IDLE_INPUT, steer: 1 };
        spike.step();
        const steered = spike.wheelPoses().filter((_, index) => car.model.wheels[index]!.steered);
        expect(body!.isSleeping(), `${car.blueprint} still asleep`).toBe(true);
        expect(steered.length, car.blueprint).toBeGreaterThan(0);
        expect(
          steered.every(({ steer }) => steer.sin !== 0),
          `${car.blueprint} wheels turned`,
        ).toBe(true);
        spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
        let rising = 0;
        for (let tick = 0; tick < wakeSteps; tick++) {
          spike.step();
          rising = Math.max(rising, body!.linvel().y);
        }
        spike.dispose();
        expect(rising, car.blueprint).toBeLessThan(jumpSpeed);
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
    const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels' });
    spike.addCar(car.model, { ...car.placement, yaw: 0 }, LIFT_METRES, (context) => {
      ({ body } = context);
      return CONTACT_MODELS.raycast(context);
    });
    for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
      spike.step();
    }
    const left = LEFT.clone().applyQuaternion(quaternionOf(spike.carPose()!));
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

describe('the jointed model settles', () => {
  const settleSeconds = 4;
  const quietSeconds = 1;
  const quietBound = 0.05;
  const uprightMargin = 0.9;

  it('lets a car parked on flat ground come to rest upright, whatever its wheels weigh against its hull', () => {
    const wheeled = parkedCars().filter(({ model }) => model.wheels.length >= 4);
    expect(wheeled.length, 'wheeled cars to park').toBeGreaterThan(0);
    for (const car of wheeled) {
      const spike = park({ car, contact: 'jointed' });
      let fastest = 0;
      let spinning = 0;
      for (let tick = 0; tick < settleSeconds / STEP_SECONDS; tick++) {
        spike.step();
        if (tick >= (settleSeconds - quietSeconds) / STEP_SECONDS) {
          const { speed, angularSpeed } = spike.carPose()!;
          fastest = Math.max(fastest, speed);
          spinning = Math.max(spinning, angularSpeed);
        }
      }
      const up = new Vector3(0, 1, 0).applyQuaternion(quaternionOf(spike.carPose()!)).y;
      spike.dispose();
      expect(fastest, car.blueprint).toBeLessThan(quietBound);
      expect(spinning, car.blueprint).toBeLessThan(quietBound);
      expect(up, car.blueprint).toBeGreaterThan(uprightMargin);
    }
  });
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

  it('drives on along a heightfield grid line, where a ray straight down can slip through', () => {
    const low = parkedCars(driveSpikeRegistry()).find(({ blueprint }) => blueprint === 'hatchback_ballast_front')!;
    const along = run({ car: low, contact: 'arcade', surface: 'heightfield', input: { throttle: 1 }, seconds: 4 });
    // Four seconds at full throttle carry it well past where the first terrain rebuild left a slipping ray to stop it.
    expect(along.along).toBeGreaterThan(20);
  });

  it('follows a slope of terraces without leaving it', () => {
    const climbing = { car: car!, contact: 'arcade', ground: terraces, surface: 'heightfield', seconds: 4 } as const;
    expect(run({ ...climbing, input: { throttle: 1 } }).lowest).toBeGreaterThan(-1);
  });
});

describe('a parked car on a slope', () => {
  const creepMetres = 0.5;
  const slopes = [
    ['along', terraces],
    ['across', crossTerraces],
  ] as const;

  // The arcade model holds a car nobody drives by itself. Heightfield only: the same terraces on voxels are walls
  // shorter than a long car, not a slope to rest on.
  for (const [direction, ground] of slopes) {
    for (const [how, input] of [
      ['let go', {}],
      ['on the handbrake alone', PARKED_INPUT],
    ] as const) {
      it(`arcade: stays within a creep bound with the slope ${direction} it, ${how}`, () => {
        for (const car of extremes()) {
          const outcome = run({ car, contact: 'arcade', ground, surface: 'heightfield', input, seconds: 6 });
          expect(outcome.drift).toBeLessThan(creepMetres);
        }
      });
    }
  }

  const settleSeconds = 4;
  const standSeconds = 20;
  const stillMetres = 0.01;

  // On ramp cells the terraces are one unbroken slope. A heightfield lays them as steps a car comes to rest across,
  // which hides a creep that never ends.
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
      const spike = park({ car, contact: 'raycast', ground, surface: 'ramps' });
      spike.driveInput = PARKED_INPUT;
      for (let tick = 0; tick < settleSeconds / STEP_SECONDS; tick++) {
        spike.step();
      }
      const held = positionOf(spike.carPose()!);
      for (let tick = 0; tick < standSeconds / STEP_SECONDS; tick++) {
        spike.step();
      }
      const moved = positionOf(spike.carPose()!).distanceTo(held);
      spike.dispose();
      expect(moved).toBeLessThan(stillMetres);
    });
  }
});

/** The car's speed over the ground; a raycast car at rest ends each step with gravity's fall in its velocity. */
const groundSpeed = ({ velocity }: CarPose): number => Math.hypot(velocity.x, velocity.z);

/** The car under the raycast model on flat ground, driven up to `speed`. */
const rollingAt = (car: SpikeCar, speed: number): SpikeWorld => {
  const runUpSeconds = 30;
  const spike = park({ car, contact: 'raycast', surface: 'ramps' });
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
  const spike = park({ car, contact: 'raycast', surface: 'ramps' });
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
    const spike = park({ car: TRACKED, contact: 'raycast', surface: 'ramps' });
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
    const pulled = gained / movingShare(TRACKED) + drivelineOf(TRACKED.model).rollingDecel * pullSeconds;
    expect(pulled).toBeGreaterThan(driven * 0.95);
    expect(pulled).toBeLessThan(driven * 1.05);
  });
});

describe('the raycast model steers about one turn centre', () => {
  it('holds the applied steering with the tyres through a skipped contact step and centres it on reset', () => {
    const car = fixtureHatch(1200);
    const spike = park({ car, contact: 'raycast' });
    const front = car.model.wheels.findIndex(({ steered }) => steered);
    const heading = () => spike.wheelPoses()[front]!.steer.sin;
    spike.driveInput = { ...IDLE_INPUT, steer: 0.5 };
    spike.step();
    const turned = heading();
    expect(turned).not.toBe(0);
    spike.setSurface('heightfield');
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
      const spike = park({ car, contact: 'raycast', surface: 'ramps' });
      /** Where the middles of the first and the last unsteered axle are, and the car's left. */
      const stations = () => {
        const pose = spike.carPose()!;
        const at = (axle: number[]) =>
          new Vector3(0, 0, car.model.wheels[axle[0]!]!.axle[2])
            .applyQuaternion(quaternionOf(pose))
            .add(positionOf(pose));
        return {
          ends: [at(unsteered[0]!), at(unsteered.at(-1)!)],
          left: LEFT.clone().applyQuaternion(quaternionOf(pose)),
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

describe('the arcade model over rolling ground', () => {
  const speed = 10;
  const runUpBlocks = 80;
  const rollingBlocks = 80;
  const gravity = 9.81;
  /** What the springs may hand back of what they stored on the way in, as a share of the energy the car came with. */
  const allowance = 0.1;
  /** One-block rises and dips a few blocks apart, past a flat run-up. */
  const rolling: Ground = (_x, z) =>
    GROUND_BLOCK + (z >= 0 && z < rollingBlocks ? Math.round(Math.sin(z * 0.7) + Math.sin(z * 0.23)) : 0);
  const car = parkedCars(driveSpikeRegistry()).find(({ blueprint }) => blueprint === 'classic_4x4')!;

  it('comes out of it with no more energy than it went in with, coasting over it', () => {
    const spike = new SpikeWorld({ api, source: sourceOf(rolling), surface: 'heightfield' });
    const start = -runUpBlocks * scale.blockSize;
    const placement = { position: [0, car.placement.position[1], start], yaw: 0 } as const;
    spike.addCar(car.model, placement, LIFT_METRES, CONTACT_MODELS.arcade);
    while (spike.carPose()!.position.z < 0) {
      spike.driveInput = { ...IDLE_INPUT, ...cruise(spike.carPose()!.speed, speed) };
      spike.step();
    }
    const energyOf = ({ speed: moving, position }: CarPose) => moving ** 2 / 2 + gravity * position.y;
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
      const { fastest } = run({ car: fourByFour, contact, surface: 'ramps', input: { throttle: 1 }, seconds });
      expect(fastest).toBeGreaterThan(motorwaySpeed);
    });
  }
});

describe('the arcade model draws its wheels on the ground', () => {
  const touchingMetres = 0.02;

  for (const surface of SURFACES) {
    it(`rests every wheel on ${surface} ground`, () => {
      const ground = (GROUND_BLOCK + 1) * scale.blockSize;
      for (const car of extremes()) {
        const spike = park({ car, contact: 'arcade', surface });
        const pose = spike.carPose()!;
        const up = new Vector3(0, 1, 0).applyQuaternion(quaternionOf(pose));
        spike.wheelPoses().forEach(({ suspensionMetres }, index) => {
          const { axle, rollingRadiusMetres } = car.model.wheels[index]!;
          const centre = new Vector3(...axle).applyQuaternion(quaternionOf(pose)).add(positionOf(pose));
          const bottom = centre.addScaledVector(up, suspensionMetres).y - rollingRadiusMetres;
          expect(Math.abs(bottom - ground)).toBeLessThan(touchingMetres);
        });
        spike.dispose();
      }
    });
  }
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
      },
      gearbox: { shift: 'automatic', ratios: [3.6, 2.1, 1.4, 1.0, 0.8], reverseRatio: 3.6, shiftMargin: 0.05 },
      legs: [
        { fittingId: 'rear-axle', share: 0.5, finalDrive: 4.1, carries: new Set() },
        { fittingId: 'front-axle', share: 0.5, finalDrive: 4.1, carries: new Set() },
      ],
      couplings: [{ outputs: [[0], [1]] }],
    },
    steeringWheels: [],
    pedals: [],
    gauges: [],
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
    const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels' });
    spike.addCar(car, { position: [0, ground, -runUpMetres], yaw: 0 }, LIFT_METRES, (context) => {
      ({ body } = context);
      return CONTACT_MODELS.raycast(context);
    });
    const controls = new DriveControls();
    const keys = { throttle: false, brake: false, left: false, right: false, handbrake: false, starter: false };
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

describe('a raycast car that has left the ground', () => {
  const dropMetres = 3;
  const airborneSeconds = 0.4;

  /** A car dropped from on high with the throttle held until it has fallen for `airborneSeconds`. */
  const fallingUnderThrottle = () => {
    const [car] = extremes();
    const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels' });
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
