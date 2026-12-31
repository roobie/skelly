// A truck whose factory cargo space is off, and a player at its tail with a set of tie-downs in hand.

import { blockId, createRuntime, scale } from './snapshotTestSupport.ts';

export type Runtime = ReturnType<typeof createRuntime>;

export const layGround = (runtime: Runtime) => {
  const [x, y, z] = runtime.player.body.pos.map(Math.floor) as [number, number, number];
  for (let dx = -16; dx <= 16; dx++) {
    for (let dz = -16; dz <= 16; dz++) {
      runtime.world.setBlock(x + dx, y - 1, z + dz, blockId('planks'));
    }
  }
};

export const markingStage = (omitted: readonly string[] = ['bed_cargo']) => {
  const runtime = createRuntime();
  const { inventory, player } = runtime;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, { kind: 'pile', pos: inventory.dropFeet()! }).ok) {
      throw new Error('The hands would not empty');
    }
  }
  const id = inventory.registerVehicle(
    { blueprint: 'military_cargo_truck', placementKey: 'marked', origin: [...player.body.pos], facing: 'n' },
    omitted,
  );
  inventory.vehicles.setOpen(inventory.registry, id, 'tailgate', true);
  layGround(runtime);
  const parts = runtime.session.vehicleParts.partsOf(id);
  const rear = Math.min(...parts.flatMap(({ boxes }) => boxes.map(({ min }) => min[0])));
  player.body.pos[0] = (rear - 0.3) / scale.blockSize;
  const item = inventory.create('cargo_space');
  if (!inventory.add(item, { kind: 'hand', side: 'right' })) {
    throw new Error('The tie-downs did not go in hand');
  }
  const [floor] = inventory.vehicles.get(id)!.fittings.flatMap((fitting) => {
    const map = inventory.cargoFloorOf(id, fitting.id, item.type);
    return map ? [map] : [];
  });
  return { runtime, id, item, floor: floor! };
};
