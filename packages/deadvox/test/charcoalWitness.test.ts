// A novice reaches charcoal from what stands and lies in the world: nothing from loot, a kit or a saw.

import { CanonicalTerrain, installColumn } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import type { Item } from '@skelly/engine/inventory';
import { createCommandRouter, createSession, IDLE } from '@skelly/engine/session';
import { type BlockEntity, CHUNK, sitePalette, type Vec3, World } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { routerPorts } from './commandRouterPorts.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';

const registry = baseRegistry();
const FLOOR = 3;
const FEET: Vec3 = [8, FLOOR + 1, 6];
const scale = { blockSize: 0.5, minCy: 0, maxCy: 0 };
const blockIndex = (id: string) => registry.blockIds.get(id)!;
/** Cells of bank in the ground ahead, and of rubble lying on it. */
const BANKS: Vec3[] = [
  [8, FLOOR, 8],
  [8, FLOOR, 7],
  [9, FLOOR, 7],
];
const RUBBLE: Vec3[] = [
  [7, FLOOR + 1, 8],
  [7, FLOOR + 1, 7],
  [7, FLOOR + 1, 6],
  [9, FLOOR + 1, 8],
];

const arrange = (done: boolean, what: string) => {
  if (!done) {
    throw new Error(`Arrange failed: ${what}`);
  }
};

/** Flat clay ground with the standing things a farm has: its log pile, its stove and some rubble. Empty hands. */
const site = () => {
  const ground = { ...sitePalette(registry).terrain, sand: blockIndex('clay_bank') };
  const world = new World();
  const evaluator = fixtureTerrain({
    scale,
    blocks: ground,
    structures: [],
    site: {
      kind: 'forest-flat',
      data: { floor: FLOOR, bounds: { x0: 0, x1: CHUNK, z0: 0, z1: CHUNK }, trees: [], litter: ground.grass },
    },
  });
  const source: ColumnSource = {
    furnitureIn: () => [],
    lootPointsIn: () => [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  };
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 17,
    start: 43_200,
    spawn: FEET,
    terrainDestruction: { terrain: new CanonicalTerrain(world, evaluator), source },
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    ready: () => false,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  installColumn(world, evaluator.generateColumn(0, 0));
  for (const cell of RUBBLE) {
    world.setBlock(...cell, blockIndex('masonry_rubble'));
  }
  const { inventory, crafting, sim, entities } = session;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    arrange(!held || inventory.consume(held), 'empty hands');
  }
  sim.paused = false;
  const stand = (type: string, pos: Vec3) =>
    inventory.furnish({ type, pos, size: [...registry.furniture.get(type)!.size], facing: 'n' })!;

  const wait = (gameSeconds: number) => sim.scheduler.advance(Math.ceil(gameSeconds / sim.clock.ratio) + 1);
  /** A firing is judged by the calendar alone, so its hours are skipped rather than simulated tick by tick. */
  const leaveFiring = () => {
    const firing = registry.recipes.get('kiln_charcoal_logs')!.timeGameMinutes;
    sim.setDebugCalendarTime(sim.calendar + firing);
    wait(60);
  };
  /** Carries the job just begun to its end. */
  const finish = (refusal: unknown) => {
    arrange(refusal === undefined, `the job starts (${JSON.stringify(refusal)})`);
    const job = [...inventory.items()].map(({ item }) => item).find((item) => item.work);
    const piece = [...entities.all].find((entity) => entity.work);
    const work = (job?.work ?? piece?.work?.work)!;
    wait(work.duration - work.elapsed);
  };
  const all = (type: string): Item[] =>
    [...inventory.items()].map(({ item }) => item).filter((item) => item.type === type);
  const count = (type: string) => all(type).reduce((sum, item) => sum + item.count, 0);
  const router = createCommandRouter(
    routerPorts({ registry, session: () => session, inventory: () => inventory, sim: () => sim }),
  );
  const load = (piece: BlockEntity, type: string, amount: number) => {
    entities.markSearched(piece);
    for (let left = amount; left > 0; ) {
      const item = all(type).find((found) => !piece.pockets![0]!.some((held) => held.item === found))!;
      const moved = Math.min(left, item.count);
      arrange(inventory.move(item, { kind: 'furniture', entity: piece, pocket: 0 }, moved).ok, `load ${type}`);
      left -= moved;
    }
  };
  const take = (item: Item) => arrange(inventory.move(item, { kind: 'hand', side: 'right' }).ok, `take ${item.type}`);
  const putDown = (item: Item) =>
    arrange(inventory.move(item, { kind: 'pile', pos: FEET }).ok, `put down ${item.type}`);
  return { inventory, crafting, entities, router, stand, leaveFiring, finish, all, count, load, take, putDown };
};

it('takes a novice from sticks and logs through clay and a kiln to burning charcoal', () => {
  const made = site();
  const { crafting, entities, all, count } = made;
  const logs = made.stand('log_pile', [2, FLOOR + 1, 4]);
  const stove = made.stand('wood_stove', [12, FLOOR + 1, 4]);

  made.finish(crafting.takeApartEntity(logs.uid));
  made.finish(crafting.start('make_fire_drill'));
  const drill = all('fire_drill')[0]!;
  made.putDown(drill);
  for (const cell of BANKS) {
    made.finish(crafting.takeApartCell(cell, crafting.previewDigCell(cell).identity!));
  }
  for (const cell of RUBBLE) {
    made.finish(crafting.takeApartCell(cell, crafting.previewTakeApartCell(cell).identity!));
  }
  made.finish(crafting.place('build_charcoal_kiln', { kind: 'entity', pos: [3, FLOOR + 1, 7], facing: 'n' }));
  const kiln = [...entities.all].find((entity) => entity.type === 'charcoal_kiln')!;

  made.load(kiln, 'log', 2);
  made.take(drill);
  expect(
    made.router.applyScreenCommand({ kind: 'furniture.process', entityUid: kiln.uid, fire: true }),
  ).toBeUndefined();
  made.leaveFiring();
  expect(count('charcoal')).toBeGreaterThan(0);

  made.load(stove, 'charcoal', 1);
  expect(made.router.applyScreenCommand({ kind: 'furniture.fire', entityUid: stove.uid, lit: true })).toBeUndefined();
  expect(stove.fire?.lit).toBe(true);
});

it('gives back no clay when a used kiln is taken apart', () => {
  const made = site();
  const { crafting, count } = made;
  const kiln = made.stand('charcoal_kiln', [3, FLOOR + 1, 7]);
  made.stand('log_pile', [2, FLOOR + 1, 4]);
  made.finish(crafting.takeApartEntity([...made.entities.all].find((entity) => entity.type === 'log_pile')!.uid));
  made.load(kiln, 'log', 2);
  const lighter = made.inventory.create('lighter');
  expect(made.inventory.add(lighter, { kind: 'hand', side: 'right' })).toBe(true);
  expect(
    made.router.applyScreenCommand({ kind: 'furniture.process', entityUid: kiln.uid, fire: true }),
  ).toBeUndefined();
  made.leaveFiring();
  for (const item of made.all('charcoal')) {
    made.putDown(item);
  }
  made.putDown(lighter);

  made.finish(crafting.takeApartEntity(kiln.uid));

  expect(made.entities.byUid(kiln.uid)).toBeUndefined();
  expect(count('clay')).toBe(0);
});
