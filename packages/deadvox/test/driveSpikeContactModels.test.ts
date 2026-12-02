import { readFileSync } from 'node:fs';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { ARCADE_TUNING } from '../src/debug/driveSpike/arcadeModel.ts';
import { CONTACT_MODELS, type ContactModelName } from '../src/debug/driveSpike/contactModels.ts';
import { type DriveInput, IDLE_INPUT, PARKED_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { drivelineOf } from '../src/debug/driveSpike/driveline.ts';
import { RAYCAST_TUNING } from '../src/debug/driveSpike/raycastModel.ts';
import { type CarPose, SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import type { SurfaceKind } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { FORWARD, staticLoadShares } from '../src/debug/driveSpike/vehicleFrame.ts';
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

interface Trial {
  readonly car: ParkedCar;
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
  model.wheels.length >= 4 && model.wheels.some(({ driven }) => driven) && model.wheels.some(({ steered }) => steered);

/** The lightest and the heaviest car that has a driven and a steered wheel, so one model is tried at both extremes. */
const extremes = (): ParkedCar[] => {
  const byMass = parkedCars()
    .filter(steerable)
    .sort((a, b) => a.model.massKg - b.model.massKg);
  return [byMass[0]!, byMass.at(-1)!];
};

/** Rises along the car's nose. */
const terraces: Ground = (_x, z) => GROUND_BLOCK + Math.floor(z / 6);
/** Rises across the car's nose, so a parked car has the slope at its side. */
const crossTerraces: Ground = (x) => GROUND_BLOCK + Math.floor(x / 6);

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
          expect(run({ car, contact, surface, input: { throttle: 1, reverse: true }, seconds: 2 }).along).toBeLessThan(
            -0.5,
          );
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
  const approachMetres = 5;
  const climbSeconds = 8;

  /** Whether everything of the hull ahead of the front wheels sits above the step, so only a wheel can meet it first. */
  const hullClearsStep = ({ model }: ParkedCar) => {
    const frontEdge = Math.max(...model.wheels.map(({ axle, rollingRadiusMetres }) => axle[2] + rollingRadiusMetres));
    return model.hullBoxes.filter((box) => box.max[2] > frontEdge).every((box) => box.min[1] > block * 1.1);
  };

  it('drives a car whose hull clears a one-block step up onto it, on voxels', () => {
    const [car] = parkedCars()
      .filter((candidate) => candidate.model.wheels.length >= 4 && hullClearsStep(candidate))
      .sort((a, b) => a.model.massKg - b.model.massKg);
    expect(car, 'a car whose hull clears the step').toBeDefined();
    const stepBlock = Math.ceil((car!.placement.position[2] + approachMetres) / block);
    const ground: Ground = (_x, z) => GROUND_BLOCK + (z >= stepBlock ? 1 : 0);
    const spike = park({ car: car!, contact: 'raycast', ground });
    const start = spike.carPose()!.position;
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    for (let tick = 0; tick < climbSeconds / STEP_SECONDS; tick++) {
      spike.step();
    }
    const end = spike.carPose()!.position;
    spike.dispose();
    expect(end.z).toBeGreaterThan(stepBlock * block);
    expect(end.y - start.y).toBeGreaterThan(block * 0.8);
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

  it('keeps a wall beside a wheel, with the wheels turned into it, from lifting the car more than flat ground does', () => {
    const block = scale.blockSize;
    for (const car of parkedCars().filter(({ model }) => model.wheels.length >= 4)) {
      const halfSpan = Math.max(
        ...car.model.wheels.map(({ axle, widthMetres }) => Math.abs(axle[0]) + widthMetres / 2),
        ...car.model.hullBoxes.flatMap(({ min, max }) => [Math.abs(min[0]), Math.abs(max[0])]),
      );
      const wallBlock = Math.ceil((car.placement.position[0] + halfSpan + gapMetres) / block);
      const lift = liftWith(car, wallBlock) - liftWith(car, Number.POSITIVE_INFINITY);
      expect(lift, car.blueprint).toBeLessThan(liftBound);
    }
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
  // The jointed model has no parking brake, so it is not held to a bound: a heavy car rolls down.
  const held: readonly ContactModelName[] = ['arcade', 'raycast'];
  const slopes = [
    ['along', terraces],
    ['across', crossTerraces],
  ] as const;

  // Heightfield only: the same terraces on voxels are walls shorter than a long car, not a slope to rest on.
  for (const contact of held) {
    for (const [direction, ground] of slopes) {
      for (const [how, input] of [
        ['let go', {}],
        ['on the handbrake alone', PARKED_INPUT],
      ] as const) {
        it(`${contact}: stays within a creep bound with the slope ${direction} it, ${how}`, () => {
          for (const car of extremes()) {
            const outcome = run({ car, contact, ground, surface: 'heightfield', input, seconds: 6 });
            expect(outcome.drift).toBeLessThan(creepMetres);
          }
        });
      }
    }
  }
});

describe('braking', () => {
  const braking = { arcade: ARCADE_TUNING.brakeDecel, raycast: RAYCAST_TUNING.brakeDecel } as const;
  const accelerateSeconds = 3;
  const [car] = extremes();

  for (const [contact, decel] of Object.entries(braking) as [keyof typeof braking, number][]) {
    it(`${contact}: stops within a factor of two of the distance its own deceleration implies`, () => {
      const { speed, metres } = stoppingFrom(car!, contact, accelerateSeconds);
      const implied = speed ** 2 / (2 * decel);
      expect(speed).toBeGreaterThan(3);
      expect(metres).toBeGreaterThan(implied / 2);
      expect(metres).toBeLessThan(implied * 2);
    });
  }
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
  const tolerance = 0.05;
  const fourByFour = parkedCars(driveSpikeRegistry()).find(({ blueprint }) => blueprint === 'classic_4x4')!;

  /** The speed the driveline alone gives after `seconds` at full throttle from rest. */
  const curveSpeed = ({ model }: ParkedCar): number => {
    const { driveAccel, dragDecel, rollingDecel } = drivelineOf(model);
    let reached = 0;
    for (let tick = 0; tick < seconds / STEP_SECONDS; tick++) {
      reached += (driveAccel(reached, false) - dragDecel(reached) - rollingDecel) * STEP_SECONDS;
    }
    return reached;
  };

  for (const contact of ['arcade', 'raycast'] as const) {
    it(`${contact}: takes the 4x4 past 100 km/h, at the speed its driveline's power, drag and rolling resistance give`, () => {
      const { fastest } = run({ car: fourByFour, contact, surface: 'ramps', input: { throttle: 1 }, seconds });
      expect(fastest).toBeGreaterThan(motorwaySpeed);
      expect(Math.abs(fastest / curveSpeed(fourByFour) - 1)).toBeLessThan(tolerance);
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
