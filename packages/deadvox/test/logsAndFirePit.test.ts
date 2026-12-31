import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { checkSourceSinkLints } from '@skelly/engine/internal/core/reachability/sourceSinks.ts';
import { typeWeightGrams } from '@skelly/engine/internal/core/items.ts';
import { dropSpots, type Item } from '@skelly/engine/inventory';
import { createCommandRouter } from '@skelly/engine/session';
import type { BlockEntity, Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { routerPorts } from './commandRouterPorts.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { createRuntime, type Runtime } from './snapshotTestSupport.ts';

const registry = baseRegistry();
const PILE = 'log_pile';
const LOG = 'log';
const PIT = 'fire_pit';
const BUILD_PIT = 'build_fire_pit';
const MATCHES = 'matches';
const FILLER = 'rubble_stone';
const SPAWN: Vec3 = [0, 1, 0];
/** Placing a building asks the ground under it what it rests on. */
const ground = fixtureTerrain({ scale: { blockSize: 0.5, minCy: 0, maxCy: 0 }, floor: 0 });

/** The player at the origin with empty hands, on a floor, beside a log pile. */
const site = () => {
  const runtime = createRuntime(undefined, false, undefined, {
    registry,
    spawn: [...SPAWN],
    terrainDestruction: (world) => ({
      terrain: new CanonicalTerrain(world, ground),
      source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
    }),
  });
  const floor = registry.blockIds.get('planks')!;
  for (let x = -16; x <= 16; x++) {
    for (let z = -8; z <= 8; z++) {
      runtime.world.setBlock(x, 0, z, floor);
    }
  }
  const { inventory, session } = runtime;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.consume(held)) {
      throw new Error('Fixture hands did not empty');
    }
  }
  session.sim.paused = false;
  const pile = inventory.furnish({
    type: PILE,
    pos: [2, 1, 0],
    size: [...registry.furniture.get(PILE)!.size],
    facing: 'n',
  })!;
  return { runtime, pile };
};

const itemsOf = (runtime: Runtime, type: string): Item[] =>
  [...runtime.inventory.items()].map(({ item }) => item).filter((item) => item.type === type);

const countOf = (runtime: Runtime, type: string) => itemsOf(runtime, type).reduce((sum, item) => sum + item.count, 0);

/** The logs a started job says it will leave. */
const plannedLogs = (pile: BlockEntity) => {
  const job = pile.work!.work!;
  if (job.kind !== 'pieceDisassembly') {
    throw new Error('Not a take-apart job');
  }
  return job.outputs.reduce((sum, output) => sum + ('item' in output && output.item === LOG ? output.count : 0), 0);
};

/** Game time, as long-action work and fires both see it. */
const pass = (runtime: Runtime, gameSeconds: number) =>
  runtime.sim.scheduler.advance(gameSeconds / runtime.sim.clock.ratio);

const finish = (runtime: Runtime, pile: BlockEntity) => {
  const work = pile.work!.work!;
  runtime.sim.scheduler.advance((work.duration - work.elapsed) / runtime.sim.clock.ratio + 1);
};

it('gives a pile its logs only when the job completes with room to put them down, and only once', () => {
  const { runtime, pile } = site();
  const { inventory, session } = runtime;
  expect(session.crafting.takeApartEntity(pile.uid)).toBeUndefined();
  expect(session.crafting.act(pile.work!.uid, 'apart')).toBeUndefined();
  expect(runtime.entities.byUid(pile.uid)).toBeDefined();
  expect(itemsOf(runtime, LOG)).toEqual([]);

  expect(session.crafting.takeApartEntity(pile.uid)).toBeUndefined();
  const planned = plannedLogs(pile);
  expect(planned).toBeGreaterThan(0);
  for (const pos of dropSpots(inventory.dropFeet()!)) {
    while (inventory.add(inventory.create(FILLER), { kind: 'pile', pos })) {
      // Until the spot takes no more.
    }
  }
  finish(runtime, pile);
  expect(runtime.entities.byUid(pile.uid)).toBeDefined();
  expect(itemsOf(runtime, LOG)).toEqual([]);

  for (const filler of itemsOf(runtime, FILLER)) {
    inventory.consume(filler, filler.count);
  }
  session.sim.actions.stop();
  expect(session.crafting.act(pile.work!.uid, 'continue')).toBeUndefined();
  finish(runtime, pile);
  expect(runtime.entities.byUid(pile.uid)).toBeUndefined();
  expect(countOf(runtime, LOG)).toBe(planned);
  expect(session.crafting.takeApartEntity(pile.uid)).toBeTruthy();
  expect(countOf(runtime, LOG)).toBe(planned);
});

it('burns a log from the pile in a fire pit built of stones and sticks, past where a stick would have gone out', () => {
  const { runtime, pile } = site();
  const { inventory, session } = runtime;
  const recipe = registry.recipes.get(BUILD_PIT)!;
  session.character.initializeProgression({}, [BUILD_PIT]);
  for (const [option] of recipe.components) {
    if (!(option && 'item' in option)) {
      throw new Error('The fire pit is built from items');
    }
    const stack = registry.items.get(option.item)!.stack ?? 1;
    for (let left = option.count; left > 0; left -= stack) {
      const material = inventory.create(option.item, Math.min(left, stack));
      expect(inventory.add(material, { kind: 'pile', pos: [...SPAWN] })).toBe(true);
    }
  }
  expect(session.crafting.takeApartEntity(pile.uid)).toBeUndefined();
  finish(runtime, pile);
  expect(session.crafting.place(BUILD_PIT, { kind: 'entity', pos: [-3, 1, 0], facing: 'n' })).toBeUndefined();
  const work = inventory.hands.right!.work!;
  runtime.sim.scheduler.advance(work.duration / runtime.sim.clock.ratio + 1);
  const pit = [...runtime.entities.all].find((entity) => entity.type === PIT)!;
  expect(pit).toBeDefined();

  runtime.entities.markSearched(pit);
  const log = itemsOf(runtime, LOG)[0]!;
  expect(inventory.move(log, { kind: 'furniture', entity: pit, pocket: 0 }).ok).toBe(true);
  expect(inventory.add(inventory.create(MATCHES), { kind: 'hand', side: 'right' })).toBe(true);
  const router = createCommandRouter(
    routerPorts({ registry, session: () => session, inventory: () => inventory, sim: () => session.sim }),
  );
  const setFire = (lit: boolean) => router.applyScreenCommand({ kind: 'furniture.fire', entityUid: pit.uid, lit });
  expect(setFire(true)).toBeUndefined();

  // Content holds burn times as game seconds, whatever the field is called.
  pass(runtime, registry.items.get('stick')!.fuel!.burnTimeGameMinutes + 60);
  inventory.settleStanding();
  expect(pit.fire?.lit).toBe(true);
  expect(setFire(false)).toBeUndefined();
  expect(pit.fire?.lit).toBe(false);
});

it('weighs a pile no less than the most logs it gives, and a fire pit what goes into it', () => {
  const kg = (item: string, count: number) => (typeWeightGrams(registry, item) * count) / 1000;
  const logs = registry.furniture.get(PILE)!.takeApart!.yield!.yields.reduce(
    (sum, { item, count }) => sum + kg(item, count),
    0,
  );
  expect(registry.furniture.get(PILE)!.massKg).toBeGreaterThanOrEqual(logs);
  const materials = registry.recipes
    .get(BUILD_PIT)!
    .components.reduce((sum, [option]) => sum + ('item' in option! ? kg(option.item, option.count) : 0), 0);
  expect(registry.furniture.get(PIT)!.massKg).toBeCloseTo(materials);
});

describe('the logs in a pile', () => {
  /** Whether the validator finds a use for logs in a world holding one pile, matches and maybe a fire pit. */
  const logsUsed = (pit: boolean) => {
    const reg = { ...registry, recipes: new Map() };
    const bounds = createWorldBounds();
    for (const furniture of pit ? [PILE, PIT] : [PILE]) {
      addPlacedToBounds(bounds, { furniture, count: 1, removable: true, nonEssential: true, origin: 't' });
    }
    addItemToBounds(bounds, { type: MATCHES, count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
    const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds, startingKnownRecipes: new Set() }));
    return !checkSourceSinkLints(reg, { bounds, closure }).some(
      ({ code, path }) => code === 'orphan-source' && path === `items:${LOG}`,
    );
  };

  it('are a source with a use beside a fire pit, and an orphan with no fire to burn them', () => {
    expect(logsUsed(true)).toBe(true);
    expect(logsUsed(false)).toBe(false);
  });
});
