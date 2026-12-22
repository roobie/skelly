import { readFileSync } from 'node:fs';
import { Inventory } from '@skelly/engine/inventory';
import { pickInteractionTarget, vehicleStanding } from '@skelly/engine/sim';
import {
  carriedPose,
  IDLE_INPUT,
  type ParkedPlacement,
  VehicleOccupancy,
  type VehiclePartProjection,
  VehicleParts,
} from '@skelly/engine/vehicles';
import { type Body, raycast, type Vec3, World, worldSolid } from '@skelly/engine/world';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { parkedPlacementOf } from '../src/debug/driveSpike/carModel.ts';
import { CarRest } from '../src/debug/driveSpike/carRest.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { PARKED_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { type CarPose, SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { api, FLAT, GRAVITY, GROUND_BLOCK, sourceOf, wheeledCars } from './driveSpikeSupport.ts';
import { registry, scale } from './snapshotTestSupport.ts';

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

/** A build parked in a simulation of its own, with the spike car that is its body once taken, and one body about. */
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
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), gravity: GRAVITY });
  spike.addCar(car.model, parked, LIFT_METRES, CONTACT_MODELS.raycast);

  const rest = new CarRest();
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

  /** Steps the car as the spike does, handing the simulation its pose after each step; the body rides if asked. */
  const step = (riding = false): void => {
    spike.step();
    const pose = spike.carPose()!;
    rest.step(spike.driveInput, car.model, pose);
    vehicles.carry(id, rest.carried(parked, pose));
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

  /** Drives off under full throttle, then holds the car as the spike holds one its driver left, until it stops. */
  const driveAway = (riding = false): void => {
    const start = spike.carPose()!.position;
    const travelled = (): number => {
      const { x, z } = spike.carPose()!.position;
      return Math.hypot(x - start.x, z - start.z);
    };
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    stepUntil(() => travelled() >= DRIVEN_METRES, DRIVE_SECONDS, riding);
    spike.driveInput = PARKED_INPUT;
    stepUntil(stopped, REST_SECONDS, riding);
  };

  return { id, vehicles, register, parts, spike, step, settle, handBack, standBody, boxes, probe, driveAway };
};

describe('the carry of a car coming to rest', () => {
  const parked: ParkedPlacement = { position: [0, 0, 0], yaw: 0 };
  const poseAt = (x: number): CarPose => ({
    position: { x, y: 1, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    heading: 0,
    velocity: { x: 0, y: 0, z: 0 },
    speed: 0,
    angularSpeed: 0,
    angularVelocity: { x: 0, y: 0, z: 0 },
  });
  const CreepMetres = 0.015;
  const TrembleMetres = 0.002;

  it('parks a car that crept within the slack at its pose of the step rest first held, and keeps it there', () => {
    const rest = new CarRest();
    /** Creeps over a second and a half, then trembles about where it got to; never out of the slack. */
    const creeping = (at: number): CarPose =>
      poseAt(Math.min(at * STEP_SECONDS, 1.5) * (CreepMetres / 1.5) + (at % 2) * TrembleMetres);
    let step = 0;
    const next = () => {
      const pose = creeping(step);
      step += 1;
      rest.step(PARKED_INPUT, { wheels: [] }, pose);
      return { pose, carry: rest.carried(parked, pose) };
    };

    let first = next();
    expect(first.carry.moving, 'the car creeps before it rests').toBe(true);
    while (first.carry.moving && step * STEP_SECONDS < REST_SECONDS) {
      first = next();
    }

    expect(first.carry).toEqual({ pose: carriedPose(parked, first.pose), moving: false });
    for (let after = 0; after < 1 / STEP_SECONDS; after++) {
      expect(next().carry).toEqual(first.carry);
    }
  });
});

const BLOCKS = { cell: true, pick: 'vehicle' };
const PASSABLE = { cell: false, pick: 'vehicle' };
const GONE = { cell: false, pick: undefined };

describe('a build the drive spike took', () => {
  it('blocks and is picked where its car came to rest, and no longer where it was parked', () => {
    const { boxes, probe, driveAway, spike } = takenBuild();
    const placed = boxes();
    expect(probe(placed), 'parked').toEqual(BLOCKS);

    driveAway();

    expect(probe(placed), 'where it was parked').toEqual(GONE);
    expect(probe(boxes()), 'where it came to rest').toEqual(BLOCKS);
    const { x, z } = spike.carPose()!.position;
    const around = (axis: 0 | 2, value: number): boolean =>
      Math.min(...boxes().map(({ min }) => min[axis])) < value &&
      value < Math.max(...boxes().map(({ max }) => max[axis]));
    expect(around(0, x) && around(2, z), 'its boxes are around its car').toBe(true);
    spike.dispose();
  });

  it('blocks no cell while its car moves, and is picked where the car is', () => {
    const { vehicles, id, boxes, probe, step, spike } = takenBuild();
    const placed = boxes();
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
      step();
    }

    expect(vehicles.carried(id)?.moving, 'the car is under way').toBe(true);
    expect(probe(placed).cell, 'where it was parked').toBe(false);
    expect(probe(boxes()), 'where it is').toEqual(PASSABLE);
    spike.dispose();
  });

  it('leaves the cell projections standing through a step of its moving car', () => {
    const { vehicles, step, spike } = takenBuild();
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    step();
    const body = VehicleOccupancy.of(registry, vehicles, blockSize);
    const { version } = body;

    step();

    expect(body.version).toBe(version);
    spike.dispose();
  });

  it('leaves a build parked beside it where that build is placed', () => {
    const { vehicles, register, parts, probe, driveAway, spike } = takenBuild();
    const neighbour = register('carried.neighbour', [0, GROUND_BLOCK + 1, 40]);
    const before = parts.boxesOf(neighbour);

    driveAway();

    expect(vehicles.carried(neighbour)).toBeUndefined();
    expect(parts.boxesOf(neighbour)).toEqual(before);
    expect(probe(before), 'the neighbour').toEqual(BLOCKS);
    spike.dispose();
  });

  it('stands where it is placed again once nothing carries it', () => {
    const { boxes, probe, driveAway, handBack, spike } = takenBuild();
    const placed = boxes();
    driveAway();
    const rested = boxes();

    handBack();

    expect(boxes()).toEqual(placed);
    expect(probe(placed), 'where it is placed').toEqual(BLOCKS);
    expect(probe(rested), 'where it had come to rest').toEqual(GONE);
    spike.dispose();
  });

  it('does not stand around a body where its car stopped, and stands once the body has left', () => {
    const { boxes, probe, driveAway, standBody, settle, spike } = takenBuild();

    driveAway(true);

    expect(probe(boxes()), 'around the body').toEqual(PASSABLE);
    standBody();
    settle();
    expect(probe(boxes()), 'once the body has left').toEqual(BLOCKS);
    spike.dispose();
  });

  it('does not stand back where it is placed over a body there, and stands once the body has left', () => {
    const { boxes, probe, driveAway, handBack, standBody, settle, spike } = takenBuild();
    const placed = boxes();
    driveAway();
    standBody(placed);

    handBack();

    expect(probe(placed), 'over the body').toEqual(PASSABLE);
    standBody();
    settle();
    expect(probe(placed), 'once the body has left').toEqual(BLOCKS);
    spike.dispose();
  });
});
