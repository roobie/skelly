/** A hatchback on its last wheel in the headless game, one job from lying on its belly. */

import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { refusalText } from '@skelly/engine/internal/core/coreText.ts';
import type { Item } from '@skelly/engine/inventory';
import { CHUNK, type Vec3 } from '@skelly/engine/world';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { blockId, createRuntime, fixtureActorColumn, type Runtime, scale } from './snapshotTestSupport.ts';
import { type CarGame, corners, planFor } from './vehicleOffWheelsSupport.ts';

const spawn: Vec3 = [
  fixtureActorColumn[0] * CHUNK + 8.5,
  (scale.maxCy - 1) * CHUNK + 1.0001,
  fixtureActorColumn[1] * CHUNK + 8.5,
];

/** The row of cells the floor fills, and the height of its surface in metres. */
export const FLOOR_ROW = Math.floor(spawn[1]) - 1;

export const floorTop = (FLOOR_ROW + 1) * scale.blockSize;

export const LAST = 'rear_wheel_near';

export const placeFloor = (runtime: Runtime) => {
  for (let dx = -8; dx <= 14; dx++) {
    for (let dz = -8; dz <= 12; dz++) {
      runtime.world.setBlock(Math.floor(spawn[0]) + dx, FLOOR_ROW, Math.floor(spawn[2]) + dz, blockId('planks'));
    }
  }
};

/** As in play: what rested on the cells a car leaves is judged. */
export const terrainDestruction = (world: Runtime['world']) => ({
  terrain: new CanonicalTerrain(world, fixtureTerrain({ scale })),
  source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
});

/**
 * A hatchback without the `absent` parts beside the player, with the tools at the feet and empty hands. `charge` is the
 * share of charge in each named battery.
 */
export const parkedHatchback = (absent: readonly string[] = [], charge: Readonly<Record<string, number>> = {}) => {
  const runtime = createRuntime(undefined, false, undefined, { spawn, terrainDestruction });
  placeFloor(runtime);
  const { inventory } = runtime;
  const feet = () => ({ kind: 'pile' as const, pos: inventory.dropFeet()! });
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, feet()).ok) {
      throw new Error('Fixture hand did not empty');
    }
  }
  // Beside the feet, which stay free for the wheel.
  const [x, y, z] = inventory.dropFeet()!;
  for (const tool of ['scissor_jack', 'wrench']) {
    if (!inventory.add(inventory.create(tool), { kind: 'pile', pos: [x - 1, y, z] })) {
      throw new Error(`Fixture ${tool} did not fit`);
    }
  }
  const id = inventory.registerVehicle(
    { blueprint: 'hatchback', placementKey: 'off.wheels', origin: [spawn[0] + 1, spawn[1], spawn[2] + 3], facing: 'n' },
    absent,
    { charge },
  );
  return { runtime, inventory, id };
};

export type Stage = ReturnType<typeof parkedHatchback>;

export const oneWheelLeft = () => parkedHatchback(['front_wheel_near', 'front_wheel_far', 'rear_wheel_far']);

export const boundsOf = ({ inventory, id }: Stage) => {
  const points = corners({ inventory, id } as CarGame);
  return [0, 1, 2].map((axis) => {
    const along = points.map((point) => point[axis]!);
    return { min: Math.min(...along), max: Math.max(...along) };
  }) as [{ min: number; max: number }, { min: number; max: number }, { min: number; max: number }];
};

/** Where somebody stands on the middle of the roof. */
export const onRoof = (stage: Stage): Vec3 => {
  const [x, , z] = boundsOf(stage);
  const [middleX, middleZ] = [(x.min + x.max) / 2, (z.min + z.max) / 2];
  const reach = stage.runtime.session.body.halfWidth * scale.blockSize;
  const roof = corners({ inventory: stage.inventory, id: stage.id } as CarGame)
    .filter(([across, , along]) => Math.abs(across - middleX) < reach && Math.abs(along - middleZ) < reach)
    .reduce((top, [, up]) => Math.max(top, up), 0);
  return [middleX / scale.blockSize, roof / scale.blockSize + 0.001, middleZ / scale.blockSize];
};

export const jobOf = ({ inventory, id }: Stage) => inventory.vehicles.get(id)!.work!;

/** The cell under the middle of the car. */
export const under = (stage: Stage): Vec3 => {
  const [x, , z] = boundsOf(stage);
  return [
    Math.floor((x.min + x.max) / 2 / scale.blockSize),
    FLOOR_ROW + 1,
    Math.floor((z.min + z.max) / 2 / scale.blockSize),
  ];
};

/** Stands the player on the middle of the roof. */
export const climb = (stage: Stage) => {
  stage.runtime.session.body.pos = onRoof(stage);
};

/** The tools go on the player's back, where they are in reach wherever the player is. */
export const shoulderTools = ({ inventory }: Stage) => {
  const pack = inventory.create('school_backpack');
  if (!inventory.add(pack, { kind: 'worn' })) {
    throw new Error('Fixture pack was not worn');
  }
  for (const type of ['scissor_jack', 'wrench']) {
    const tool = [...inventory.piles.values()].flatMap(({ items }) => items).find(({ item }) => item.type === type)!;
    if (!inventory.move(tool.item, { kind: 'pocket', owner: pack, pocket: 0 }).ok) {
      throw new Error(`Fixture ${type} did not fit the pack`);
    }
  }
};

export const put = ({ inventory }: Stage, pos: Vec3) => {
  const thing = inventory.create('wrench');
  if (!inventory.add(thing, { kind: 'pile', pos })) {
    throw new Error('Fixture thing did not fit');
  }
  return thing;
};

export const begin = (stage: Stage, fittingId = LAST, spare?: Item) =>
  stage.runtime.sim.actions.beginCraft(planFor(stage, fittingId, spare));

/** Runs a share of the job's remaining time; the whole of it ends the job. */
export const work = (stage: Stage, share: number) => {
  const { duration, elapsed } = jobOf(stage).work!;
  stage.runtime.sim.scheduler.advance(
    ((duration - elapsed) * share) / stage.runtime.sim.clock.ratio + (share === 1 ? 1 : 0),
  );
};

/** A hatchback lying on its belly, with the wheel that came off it. */
export const lyingStage = () => {
  const stage = oneWheelLeft();
  const wheel = stage.inventory.vehicles.get(stage.id)!.fittings.find((fitting) => fitting.id === LAST)!.item;
  const refusal = begin(stage);
  if (refusal !== undefined) {
    throw new Error(`Fixture wheel stayed on: ${refusalText(refusal)}`);
  }
  work(stage, 1);
  return { stage, wheel };
};

export const fitted = ({ inventory, id }: Stage, fittingId: string) =>
  inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === fittingId)?.item;

export const belly = ({ inventory, id }: Stage) =>
  Math.min(...corners({ inventory, id } as CarGame).map(([, y]) => y)) - floorTop;
