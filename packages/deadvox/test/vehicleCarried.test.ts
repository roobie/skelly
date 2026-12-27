import { readFileSync } from 'node:fs';
import { Inventory } from '@skelly/engine/inventory';
import { pickInteractionTarget, vehicleStanding } from '@skelly/engine/sim';
import {
  asksToStart,
  atRest,
  carriedPose,
  IDLE_INPUT,
  type ParkedPlacement,
  parkedPlacementOf,
  type RestState,
  restStep,
  steersByTracks,
  VehicleOccupancy,
  type VehiclePartProjection,
  VehicleParts,
} from '@skelly/engine/vehicles';
import { type Body, raycast, type Vec3, World, worldSolid } from '@skelly/engine/world';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { registry, scale } from './snapshotTestSupport.ts';
import { VehicleBench } from './vehicleBench.ts';
import { FLAT, GROUND_BLOCK, sourceOf, wheeledCars } from './vehicleTestSupport.ts';

type Boxes = VehiclePartProjection['boxes'];

const { blockSize } = scale;
const LIFT_METRES = 0.2;
/** Far enough that no cell of the build where it stops is one it stood in parked. */
const DRIVEN_METRES = 30;
/** A car that has not covered the distance by then never will, and a held one that does not stop never will. */
const DRIVE_SECONDS = 60;
const REST_SECONDS = 30;
/** How far a probe looks for the build, from above its highest box, in blocks. */
const PROBE_BLOCKS = 4;
/** Blocks from every build of the fixture, so a body there is in nobody's way. */
const AWAY: Vec3 = [400, GROUND_BLOCK + 1, 400];

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** A build parked in a simulation of its own, with the moving car that is its body once taken, and one body about. */
const takenBuild = () => {
  const [car] = wheeledCars(1);
  if (!car) {
    throw new Error('The fixture content has no wheeled build');
  }
  const inventory = new Inventory(registry);
  const { vehicles } = inventory;
  const register = (placementKey: string, origin: Vec3): number =>
    inventory.registerVehicle({ placementKey, blueprint: car.blueprint, origin, facing: 'n' });
  const id = register('carried.driven', [0, GROUND_BLOCK + 1, 0]);
  const parked: ParkedPlacement = parkedPlacementOf(vehicles.get(id)!, blockSize);
  const parts = VehicleParts.of(registry, vehicles, blockSize);
  const solid = worldSolid(new World(), registry, inventory.entities, { vehicles, blockSize });
  const bench = new VehicleBench({ source: sourceOf(FLAT) });
  bench.addCar(car, { placement: parked, lift: LIFT_METRES });

  const body: Body = { pos: [...AWAY], vel: [0, 0, 0], halfWidth: 0.6, height: 3.6, onGround: true };

  /** Where the build's boxes are, as the pick and the reach read them. */
  const boxes = () => parts.boxesOf(id);

  /** Stands the body in the first of `standing`, or out of every build's way. */
  const standBody = (standing?: Boxes): void => {
    const box = standing?.[0];
    body.pos = box
      ? [(box.min[0] + box.max[0]) / 2 / blockSize, box.min[1] / blockSize, (box.min[2] + box.max[2]) / 2 / blockSize]
      : [...AWAY];
  };

  /** What the session does each step for builds that stopped. */
  const settle = vehicleStanding({ inventory, blockSize, player: () => body, others: () => [] });

  let rest: RestState | undefined;
  let handbrakeOn = false;

  /**
   * Steps the car, handing the simulation its pose after each step, moving until it has come to rest by the motion
   * owner's rule; the body rides if asked.
   */
  const step = (riding = false): void => {
    const asked = asksToStart(bench.driveInput, {
      handbrakeOn,
      steersByTracks: steersByTracks(car.model),
      hasWheels: true,
      drivesWheel: true,
    });
    handbrakeOn = bench.driveInput.handbrake;
    bench.step();
    const pose = bench.carPose();
    rest = restStep(rest, pose, asked);
    vehicles.carry(id, { pose: carriedPose(parked, pose), moving: !atRest(rest, STEP_SECONDS) });
    if (riding) {
      standBody(boxes());
    }
    settle();
  };

  const handBack = (): void => {
    vehicles.carry(id, undefined);
    settle();
  };

  /** A point above the middle of one of `standing`, and whether a ray down from it meets a cell or a part of the build. */
  const probe = (standing: Boxes) => {
    const top = Math.max(...standing.map((box) => box.max[1]));
    const { min, max } = standing[0]!;
    const origin: Vec3 = [(min[0] + max[0]) / 2 / blockSize, top / blockSize + 1, (min[2] + max[2]) / 2 / blockSize];
    const reach = (top - min[1]) / blockSize + PROBE_BLOCKS;
    return {
      cell: raycast(origin, [0, -1, 0], reach, solid) !== undefined,
      pick: pickInteractionTarget({
        inventory,
        entities: inventory.entities,
        origin,
        direction: [0, -1, 0],
        maxDistance: reach,
        blockSize,
        worldSeed: 1,
        isSolid: () => false,
        isOpaque: () => false,
        hasModel: () => false,
        vehicleParts: [...vehicles.records].flatMap(([vehicleId]) => parts.partsOf(vehicleId)),
      })?.kind,
    };
  };

  const stopped = (): boolean => vehicles.carried(id)?.moving === false;

  /** Steps until `done`, or throws once `seconds` of steps have not got there. */
  const stepUntil = (done: () => boolean, seconds: number, riding: boolean): void => {
    for (let tick = 0; !done(); tick++) {
      if (tick >= seconds / STEP_SECONDS) {
        throw new Error(`The car did not get there in ${seconds} simulated seconds`);
      }
      step(riding);
    }
  };

  /** Drives off under full throttle, then holds the car on its handbrake, asking nothing of it, until it parks. */
  const driveAway = (riding = false): void => {
    const start = bench.carPose()!.position;
    const travelled = (): number => {
      const { x, z } = bench.carPose()!.position;
      return Math.hypot(x - start.x, z - start.z);
    };
    bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
    stepUntil(() => travelled() >= DRIVEN_METRES, DRIVE_SECONDS, riding);
    bench.driveInput = { ...IDLE_INPUT, handbrake: true };
    stepUntil(stopped, REST_SECONDS, riding);
  };

  return { id, vehicles, register, parts, bench, step, settle, handBack, standBody, boxes, probe, driveAway };
};

const BLOCKS = { cell: true, pick: 'vehicle' };
const PASSABLE = { cell: false, pick: 'vehicle' };
const GONE = { cell: false, pick: undefined };

describe('a build whose car is driven', () => {
  it('blocks and is picked where its car came to rest, and no longer where it was parked', () => {
    const { boxes, probe, driveAway, bench } = takenBuild();
    const placed = boxes();
    expect(probe(placed), 'parked').toEqual(BLOCKS);

    driveAway();

    expect(probe(placed), 'where it was parked').toEqual(GONE);
    expect(probe(boxes()), 'where it came to rest').toEqual(BLOCKS);
    const { x, z } = bench.carPose()!.position;
    const around = (axis: 0 | 2, value: number): boolean =>
      Math.min(...boxes().map(({ min }) => min[axis])) < value &&
      value < Math.max(...boxes().map(({ max }) => max[axis]));
    expect(around(0, x) && around(2, z), 'its boxes are around its car').toBe(true);
    bench.dispose();
  });

  it('blocks no cell while its car moves, and is picked where the car is', () => {
    const { vehicles, id, boxes, probe, step, bench } = takenBuild();
    const placed = boxes();
    bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
    for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
      step();
    }

    expect(vehicles.carried(id)?.moving, 'the car is under way').toBe(true);
    expect(probe(placed).cell, 'where it was parked').toBe(false);
    expect(probe(boxes()), 'where it is').toEqual(PASSABLE);
    bench.dispose();
  });

  it('leaves the cell projections standing through a step of its moving car', () => {
    const { vehicles, step, bench } = takenBuild();
    bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
    step();
    const body = VehicleOccupancy.of(registry, vehicles, blockSize);
    const { version } = body;

    step();

    expect(body.version).toBe(version);
    bench.dispose();
  });

  it('leaves a build parked beside it where that build is placed', () => {
    const { vehicles, register, parts, probe, driveAway, bench } = takenBuild();
    const neighbour = register('carried.neighbour', [0, GROUND_BLOCK + 1, 40]);
    const before = parts.boxesOf(neighbour);

    driveAway();

    expect(vehicles.carried(neighbour)).toBeUndefined();
    expect(parts.boxesOf(neighbour)).toEqual(before);
    expect(probe(before), 'the neighbour').toEqual(BLOCKS);
    bench.dispose();
  });

  it('stands where it is placed again once nothing carries it', () => {
    const { boxes, probe, driveAway, handBack, bench } = takenBuild();
    const placed = boxes();
    driveAway();
    const rested = boxes();

    handBack();

    expect(boxes()).toEqual(placed);
    expect(probe(placed), 'where it is placed').toEqual(BLOCKS);
    expect(probe(rested), 'where it had come to rest').toEqual(GONE);
    bench.dispose();
  });

  it('does not stand around a body where its car stopped, and stands once the body has left', () => {
    const { boxes, probe, driveAway, standBody, settle, bench } = takenBuild();

    driveAway(true);

    expect(probe(boxes()), 'around the body').toEqual(PASSABLE);
    standBody();
    settle();
    expect(probe(boxes()), 'once the body has left').toEqual(BLOCKS);
    bench.dispose();
  });

  it('does not stand back where it is placed over a body there, and stands once the body has left', () => {
    const { boxes, probe, driveAway, handBack, standBody, settle, bench } = takenBuild();
    const placed = boxes();
    driveAway();
    standBody(placed);

    handBack();

    expect(probe(placed), 'over the body').toEqual(PASSABLE);
    standBody();
    settle();
    expect(probe(placed), 'once the body has left').toEqual(BLOCKS);
    bench.dispose();
  });
});
