import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { cross, dot, FORWARD, rotate } from '../src/debug/driveSpike/bodyFrame.ts';
import { CONTACT_MODELS, type ContactModelName } from '../src/debug/driveSpike/contactModels.ts';
import { type DriveInput, IDLE_INPUT, PARKED_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { type CarPose, SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import type { SurfaceKind } from '../src/debug/driveSpike/terrainSurfaces.ts';
import {
  api,
  driveSpikeRegistry,
  FLAT,
  GROUND_BLOCK,
  type Ground,
  type ParkedCar,
  parkedCars,
  sourceOf,
} from './driveSpikeSupport.ts';

const LIFT_METRES = 0.2;
const SETTLE_SECONDS = 2;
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
}

const noseOf = (pose: CarPose) => rotate(pose.rotation, FORWARD);

/** Parks the car, lets it settle, then applies `input` for `seconds`. */
const run = ({ car, contact, ground = FLAT, surface = 'voxels', input = {}, seconds }: Trial): Outcome => {
  const spike = new SpikeWorld({ api, source: sourceOf(ground), surface });
  spike.addCar(car.model, { ...car.placement, yaw: 0 }, LIFT_METRES, CONTACT_MODELS[contact]);
  for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
    spike.step();
  }
  const start = spike.carPose()!;
  spike.driveInput = { ...IDLE_INPUT, ...input };
  let lowest = 0;
  const spun = spike.wheelPoses()[0]?.spinRadians ?? 0;
  for (let tick = 0; tick < seconds / STEP_SECONDS; tick++) {
    spike.step();
    lowest = Math.min(lowest, spike.carPose()!.position.y - start.position.y);
  }
  const end = spike.carPose()!;
  const spin = (spike.wheelPoses()[0]?.spinRadians ?? 0) - spun;
  spike.dispose();
  const [startNose, endNose] = [noseOf(start), noseOf(end)];
  const moved: [number, number, number] = [
    end.position.x - start.position.x,
    end.position.y - start.position.y,
    end.position.z - start.position.z,
  ];
  return {
    along: dot(moved, startNose),
    turn: Math.atan2(cross(startNose, endNose)[1], dot(startNose, endNose)),
    drift: Math.hypot(moved[0], moved[2]),
    lowest,
    spin,
  };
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

const terraces: Ground = (_x, z) => GROUND_BLOCK + Math.floor(z / 6);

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

describe('the raycast model feels the weight placement of the build', () => {
  const pair = parkedCars(driveSpikeRegistry()).filter(({ blueprint }) => blueprint.startsWith('hatchback'));
  const [centred, aft] = ['hatchback', 'hatchback_engine_aft'].map(
    (blueprint) => pair.find((car) => car.blueprint === blueprint)!,
  );

  it('has a pair of equal mass whose centres of mass sit at different lengths', () => {
    expect(aft!.model.massKg).toBeCloseTo(centred!.model.massKg, 6);
    expect(aft!.model.centreOfMass[2]).toBeLessThan(centred!.model.centreOfMass[2] - 0.1);
  });

  it('turns in more with the weight aft than with it centred, under the same input', () => {
    const input = { throttle: 0.5, steer: 0.2 };
    const turned = (car: ParkedCar) => Math.abs(run({ car, contact: 'raycast', input, seconds: 2 }).turn);
    expect(turned(aft!)).toBeGreaterThan(turned(centred!) * 1.03);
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

  it('follows a slope of terraces without leaving it', () => {
    const climbing = { car: car!, contact: 'arcade', ground: terraces, surface: 'heightfield', seconds: 4 } as const;
    expect(run({ ...climbing, input: { throttle: 1 } }).lowest).toBeGreaterThan(-1);
  });
});

describe('an idle car on a slope', () => {
  const creepMetres = 0.5;
  // The jointed model has no parking brake, so it is not held to a bound: a heavy car rolls down.
  const held: readonly ContactModelName[] = ['arcade', 'raycast'];

  // Heightfield only: the same terraces on voxels are walls shorter than a long car, not a slope to rest on.
  for (const contact of held) {
    for (const [how, input] of [
      ['let go', {}],
      ['on the handbrake alone', PARKED_INPUT],
    ] as const) {
      it(`${contact}: stays within a creep bound ${how}`, () => {
        for (const car of extremes()) {
          const outcome = run({ car, contact, ground: terraces, surface: 'heightfield', input, seconds: 6 });
          expect(outcome.drift).toBeLessThan(creepMetres);
        }
      });
    }
  }
});
