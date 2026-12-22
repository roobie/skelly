// A seated driver a load restored takes the drive up again on the car where the save left it.
import { readFileSync } from 'node:fs';
import { DRIVE_KEYS } from '@skelly/engine/input';
import { carriedPose, composePoses, type RigidPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { CHUNK } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
import type { VehicleCarry } from '@skelly/presentation/internal/render/vehicles.ts';
import { Scene } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { bodyCarriedBy } from '../src/debug/driveSpike/carRest.ts';
import { createDriveSpike } from '../src/debug/driveSpike/index.ts';
import { carriedAbout } from './parkedPoseSupport.ts';
import { advance, blockId, createRuntime, fixtureActorColumn, registry, scale } from './snapshotTestSupport.ts';

/** Simulated frames enough for a car put down a metre up to come to rest. */
const REST_FRAMES = 240;
const FLOOR_BLOCKS = 12;

const spawn: [number, number, number] = [
  fixtureActorColumn[0] * CHUNK + 8.5,
  (scale.maxCy - 1) * CHUNK + 1.0001,
  fixtureActorColumn[1] * CHUNK + 8.5,
];
const ORIGIN: [number, number, number] = [spawn[0], Math.floor(spawn[1]), spawn[2] + 2];

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** A session on a floor with one car, and a drive spike on it as a page makes one. */
const driven = () => {
  const runtime = createRuntime(undefined, false, undefined, { spawn });
  for (let dx = -FLOOR_BLOCKS; dx <= FLOOR_BLOCKS; dx++) {
    for (let dz = -FLOOR_BLOCKS; dz <= FLOOR_BLOCKS; dz++) {
      const [x, y, z] = ORIGIN.map(Math.floor) as [number, number, number];
      runtime.world.setBlock(x + dx, y - 1, z + dz, blockId('planks'));
    }
  }
  const id = runtime.inventory.registerVehicle({
    placementKey: 'resume.car',
    blueprint: 'hatchback',
    origin: ORIGIN,
    facing: 'e',
  });
  const held = new Set<string>();
  let drawn: VehicleCarry | undefined;
  const hooks = {
    engine: { scene: new Scene(), config: { scale, radiusChunks: 2 }, registry, world: runtime.world },
    keyboard: { held: (code: string) => held.has(code), registry: { label: (action: string) => action } },
    sim: runtime.sim,
    seat: runtime.session.seat,
    inventory: runtime.inventory,
    body: runtime.session.body,
    vehicleMeshes: {
      carry: (_id: number, carry: VehicleCarry | undefined) => {
        drawn = carry;
      },
    },
    vehicleAudio: { feed: () => undefined },
    showNotice: () => undefined,
  } as unknown as DebugHooks;
  const spike = createDriveSpike(hooks, { offer: () => undefined, choose: async () => undefined });
  /** Frames as the page runs them: the simulation steps, then the spike follows its clock. */
  const frame = (): void => {
    advance(runtime, 1);
    spike.advance();
  };
  const run = async (frames: number): Promise<void> => {
    frame();
    // A seat is taken up again only once Rapier's promise has resolved, which is before the next task.
    await new Promise((resolve) => setImmediate(resolve));
    for (let after = 1; after < frames; after++) {
      frame();
    }
  };
  return { runtime, id, spike, run, held, drawn: () => drawn };
};

/** The pose a car of the fixture rests at once set down where it is placed, then moved and turned. */
const leftPose = async (): Promise<RigidPose> => {
  const { runtime, id, spike, run } = driven();
  await spike.takeNearestCar();
  await run(REST_FRAMES);
  const settled = runtime.inventory.vehicles.carried(id);
  if (settled?.moving !== false) {
    throw new Error('The fixture car did not come to rest');
  }
  const placed = ORIGIN.map((value) => value * scale.blockSize) as [number, number, number];
  return composePoses(carriedAbout(placed, { yaw: 0.7, by: [1, 0, 1] }), settled.pose);
};

it('puts the body of a tipped car where the build it carries is left', () => {
  const parked = { position: [3, 1, -2], yaw: 0.9 } as const;
  const left = carriedAbout(parked.position, { yaw: 0.7, tilt: 1.2, by: [1, 0.5, -4] });
  const read = carriedPose(parked, bodyCarriedBy(parked, left));
  for (const part of ['rotation', 'translation'] as const) {
    for (const [at, value] of left[part].entries()) {
      expect(read[part][at], `${part} ${at}`).toBeCloseTo(value, 9);
    }
  }
});

describe('a drive taken up again in a car the save left away from its placement', () => {
  const resumed = async () => {
    const left = await leftPose();
    const fixture = driven();
    const { runtime, id, run } = fixture;
    runtime.inventory.vehicles.carry(id, { pose: left, moving: false });
    runtime.session.seat.sit(id);
    await run(REST_FRAMES);
    return { ...fixture, left };
  };

  it('puts its car down there and keeps the build at that very pose while nothing is asked of it', async () => {
    const { runtime, id, spike, left, drawn } = await resumed();

    expect(spike.driving).toBe(true);
    expect(runtime.inventory.vehicles.carried(id)).toEqual({ pose: left, moving: false });
    // The drawn matrix is column-major, and the car's body trembles on its springs.
    const { elements } = drawn()!.body;
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        expect(elements[column * 4 + row]).toBeCloseTo(left.rotation[row * 3 + column]!, 1);
      }
      expect(elements[12 + row]).toBeCloseTo(left.translation[row]!, 0);
    }
  });

  it('lets the car take the build along once the driver asks it to start', async () => {
    const { runtime, id, run, held } = await resumed();

    expect(runtime.inventory.vehicles.carried(id)?.moving, 'held until asked').toBe(false);
    held.add(DRIVE_KEYS.starter);
    await run(2);

    expect(runtime.inventory.vehicles.carried(id)?.moving).toBe(true);
  });
});
