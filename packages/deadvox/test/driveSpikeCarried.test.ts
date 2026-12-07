import { readFileSync } from 'node:fs';
import { Inventory } from '@skelly/engine/inventory';
import { pickInteractionTarget } from '@skelly/engine/sim';
import { type VehiclePartProjection, VehicleParts } from '@skelly/engine/vehicles';
import { raycast, type Vec3, World, worldSolid } from '@skelly/engine/world';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { type ParkedPlacement, parkedPlacementOf } from '../src/debug/driveSpike/carModel.ts';
import { CarRest } from '../src/debug/driveSpike/carRest.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { IDLE_INPUT, PARKED_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { api, FLAT, GROUND_BLOCK, sourceOf, wheeledCars } from './driveSpikeSupport.ts';
import { registry, scale } from './snapshotTestSupport.ts';

const { blockSize } = scale;
const LIFT_METRES = 0.2;
/** Far enough that no cell of the build where it stops is one it stood in parked. */
const DRIVEN_METRES = 30;
/** A held car that does not stand by then never will. */
const REST_SECONDS = 30;
/** How far a probe looks for the build, from above its highest box, in blocks. */
const PROBE_BLOCKS = 4;

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** A build parked in a simulation of its own, with the spike car that is its body once taken. */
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
  const parts = new VehicleParts(registry, vehicles, blockSize);
  const solid = worldSolid(new World(), registry, inventory.entities, { vehicles, blockSize });
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels' });
  spike.addCar(car.model, parked, LIFT_METRES, CONTACT_MODELS.raycast);

  const rest = new CarRest();

  /** Steps the car as the spike does, handing the simulation its pose after each step. */
  const step = (): void => {
    spike.step();
    vehicles.carry(id, rest.carried(parked, spike.carPose()!, 1));
  };

  /** Where the build's boxes stand, as the pick and the reach read them. */
  const boxes = () => parts.boxesOf(id);

  /** A point above the middle of one of `standing`, and whether a ray down from it meets a cell or a part of the build. */
  const probe = (standing: VehiclePartProjection['boxes']) => {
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
        vehicleParts: parts.all(),
      })?.kind,
    };
  };

  const moving = (): boolean => vehicles.carried(id)?.moving ?? false;

  /** Drives off under full throttle, then holds the car as the spike holds one its driver left, until it stands. */
  const driveAway = (): void => {
    const start = spike.carPose()!.position;
    const travelled = (): number => {
      const { x, z } = spike.carPose()!.position;
      return Math.hypot(x - start.x, z - start.z);
    };
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    while (travelled() < DRIVEN_METRES) {
      step();
    }
    spike.driveInput = PARKED_INPUT;
    for (let tick = 0; tick < REST_SECONDS / STEP_SECONDS && moving(); tick++) {
      step();
    }
    if (moving()) {
      throw new Error('The held car never came to stand');
    }
  };

  return { id, vehicles, register, parts, spike, step, moving, boxes, probe, driveAway };
};

describe('a build the drive spike took', () => {
  it('blocks and is picked where its car came to rest, and no longer where it was parked', () => {
    const { boxes, probe, driveAway, spike } = takenBuild();
    const placed = boxes();
    expect(probe(placed), 'parked').toEqual({ cell: true, pick: 'vehicle' });

    driveAway();

    expect(probe(placed), 'where it was parked').toEqual({ cell: false, pick: undefined });
    expect(probe(boxes()), 'where it came to rest').toEqual({ cell: true, pick: 'vehicle' });
    spike.dispose();
  });

  it('blocks no cell while its car moves, is picked where the car is, and rebuilds no cell projection for a step', () => {
    const { vehicles, boxes, probe, step, moving, spike } = takenBuild();
    const placed = boxes();
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    step();
    const { version } = vehicles;
    for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
      step();
    }

    expect(moving(), 'the car is under way').toBe(true);
    expect(probe(placed).cell, 'where it was parked').toBe(false);
    expect(probe(boxes()), 'where it is').toEqual({ cell: false, pick: 'vehicle' });
    expect(vehicles.version, 'the cell projections stand').toBe(version);
    spike.dispose();
  });

  it('leaves a build parked beside it where that build is placed', () => {
    const { vehicles, register, parts, probe, driveAway, spike } = takenBuild();
    const neighbour = register('carried.neighbour', [0, GROUND_BLOCK + 1, 40]);
    const before = parts.boxesOf(neighbour);

    driveAway();

    expect(vehicles.carried(neighbour)).toBeUndefined();
    expect(parts.boxesOf(neighbour)).toEqual(before);
    expect(probe(before), 'the neighbour').toEqual({ cell: true, pick: 'vehicle' });
    spike.dispose();
  });

  it('stands where it is placed again once nothing carries it', () => {
    const { id, vehicles, boxes, probe, driveAway, spike } = takenBuild();
    const placed = boxes();
    driveAway();
    const rested = boxes();

    vehicles.carry(id, undefined);

    expect(boxes()).toEqual(placed);
    expect(probe(placed), 'where it is placed').toEqual({ cell: true, pick: 'vehicle' });
    expect(probe(rested), 'where it had come to rest').toEqual({ cell: false, pick: undefined });
    spike.dispose();
  });
});
