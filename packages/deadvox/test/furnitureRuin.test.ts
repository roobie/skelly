import type { BashOutcome } from '@skelly/engine/internal/core/blockEntities.ts';
import {
  commitFurnitureSlide,
  commitRuin,
  type FurnitureMover,
  planFurnitureSlide,
  planRuin,
  ruinFurniture,
} from '@skelly/engine/internal/core/furnitureMove.ts';
import { ContentFileSchema } from '@skelly/engine/internal/core/schema.ts';
import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { Inventory, PILE_GRID } from '@skelly/engine/inventory';
import { decodeSave, type SaveContentQuery } from '@skelly/engine/save';
import type { BlockEntity, Body, Vec3 } from '@skelly/engine/world';
import { contentLookup as lookupSaveContent } from '@skelly/presentation/ui';
import { safeParse } from 'valibot';
import { expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry, FIXTURE_MATERIAL } from './economyFixtures.ts';
import { advance, capture, createRuntime, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const base = baseContentSources();
const BREACH = { minimumStrength: 1, durability: 3 };
const DEBRIS = { item: 'ruin_fixture_debris', count: 5 };
const HOUSING = 'ruin_fixture_housing';
const PART = 'ruin_fixture_part';
const SOURCE = 'ruin_fixture_source';
const LOAD = 'ruin_fixture_load';
const LAMP = 'ruin_fixture_lamp';
const STOCK = 'ruin_fixture_stock';
const INSTANT = { timeGameMinutes: 0 };
const box = (id: string, size: Vec3) => ({
  id,
  name: 'Fixture box',
  size,
  color: '#888888',
  breach: BREACH,
  container: { pockets: [{ grid: [4, 4], handlingSimSeconds: 0.5 }] },
  ruin: { debris: [DEBRIS] },
});
const DOOR_LEAF = {
  name: 'Fixture door',
  size: [2, 4, 1],
  color: '#777777',
  material: FIXTURE_MATERIAL,
  breach: BREACH,
  door: { handlingSimSeconds: 0.5, methods: {} },
};
const { registry, issues } = buildFixtureRegistry([
  ...base,
  {
    source: 'ruin-fixture',
    data: {
      furniture: [
        box('ruin_fixture_box', [1, 1, 1]),
        box('ruin_fixture_plank', [2, 1, 1]),
        { id: 'ruin_fixture_door', ...DOOR_LEAF },
        {
          ...box('ruin_fixture_stockpile', [1, 1, 1]),
          container: { stockpile: true, maxCount: 20, pockets: [{ layout: 'pile', handlingSimSeconds: 0.5 }] },
          ruin: { debris: [] },
        },
        {
          ...box('ruin_fixture_crate', [4, 4, 4]),
          container: {
            wideReason: 'Fixture holds a complete pile',
            pockets: [{ grid: [PILE_GRID.w, PILE_GRID.h], handlingSimSeconds: 0.5 }],
          },
          ruin: { debris: [] },
        },
        {
          id: HOUSING,
          name: 'Fixture housing',
          size: [1, 1, 1],
          color: '#888888',
          breach: BREACH,
          takeApart: { parts: HOUSING },
          power: {
            device: SOURCE,
            fuelLitres: 0,
            enabled: true,
            requires: [{ slot: 'core', parts: [PART], minimum: 0.5 }],
          },
        },
        {
          id: LAMP,
          name: 'Fixture lamp',
          size: [1, 1, 1],
          color: '#888888',
          breach: BREACH,
          mount: 'ceiling',
          solid: false,
          shape: [{ position: [0.4, 0.5, 0.4], size: [0.2, 0.5, 0.2] }],
        },
        {
          id: LOAD,
          name: 'Fixture load',
          size: [1, 1, 1],
          color: '#888888',
          power: { device: LOAD, fuelLitres: 0, enabled: true },
        },
      ],
      partBlueprints: [
        {
          id: HOUSING,
          slots: [
            {
              id: 'core',
              name: 'Core socket',
              accepts: [PART],
              initial: { item: PART, condition: [0.6, 0.9] },
              service: INSTANT,
            },
            { id: 'spare', name: 'Spare socket', accepts: [PART], service: INSTANT },
          ],
        },
      ],
      powerDevices: [
        { id: SOURCE, kind: 'inexhaustible', priority: 0, outputWatts: 10 },
        { id: LOAD, kind: 'consumer', priority: 0, demandWatts: 5 },
      ],
      items: [
        { id: PART, name: 'Fixture part', category: 'material', size: [1, 1], weight: 1 },
        { id: 'ruin_fixture_item', name: 'Fixture item', category: 'material', size: [1, 1], weight: 1 },
        { id: DEBRIS.item, name: 'Fixture debris', category: 'material', size: [1, 1], weight: 1, stack: 2 },
        {
          id: STOCK,
          name: 'Fixture stock',
          category: 'material',
          size: [1, 1],
          weight: 1,
          stack: 2,
          stockpileStack: 7,
        },
        { id: 'ruin_fixture_bulk', name: 'Bulk', category: 'material', size: [PILE_GRID.w, PILE_GRID.h], weight: 1 },
      ],
    },
  },
]);
if (issues.length > 0) {
  throw new Error(JSON.stringify(issues));
}

const FLOOR = 1;
const terrainSolid = (_x: number, y: number) => y < FLOOR;
const mover = (inventory: Inventory, others: Body[] = []): FurnitureMover => ({
  inventory,
  terrainSolid,
  blockSize: 0.5,
  player: { pos: [30, FLOOR, 30], vel: [0, 0, 0], halfWidth: 0.4, height: 3.6, onGround: true },
  others,
  stamina: 100,
});
const piece = (inventory: Inventory, type: string, pos: Vec3, stock = 0) => {
  const size = [...registry.furniture.get(type)!.size] as Vec3;
  const loot = Array.from({ length: stock }, () => ({ type: 'ruin_fixture_item', count: 1, condition: 1 }));
  return inventory.furnish({ type, pos, size, facing: 'n' }, loot)!;
};
const piled = (inventory: Inventory) => [...inventory.piles.values()].flatMap((pile) => pile.items);
/** Brings a piece to its durability in whole blows of its minimum strength, as the last of them ruins it. */
const ruinBlows = (inventory: Inventory, entity: BlockEntity) => {
  const outcomes: (BashOutcome | undefined)[] = [];
  for (let dealt = 0; dealt < BREACH.durability; dealt += BREACH.minimumStrength) {
    outcomes.push(inventory.entities.bash(entity, { strength: BREACH.minimumStrength, kind: 'blunt' }));
  }
  return outcomes;
};
/** A standing piece rests when anything fills a cell under its bottom layer. */
const floating = (inventory: Inventory) =>
  [...inventory.entities.all].filter((entity) => {
    const [x0, y0, z0] = entity.pos;
    const under: Vec3[] = [];
    for (let x = x0; x < x0 + entity.size[0]; x++) {
      for (let z = z0; z < z0 + entity.size[2]; z++) {
        under.push([x, y0 - 1, z]);
      }
    }
    return !under.some(([x, y, z]) => terrainSolid(x, y) || inventory.entities.filling(x, y, z) !== undefined);
  });
/** Piles lying in a cell a standing piece fills, which the game never allows. */
const buried = (inventory: Inventory) =>
  [...inventory.piles.values()].filter(({ pos: [x, y, z] }) => inventory.entities.filling(x, y, z) !== undefined);

it('spatial slide admits the entire edge landing before relocation or crush and conserves loaded contents', () => {
  const inventory = new Inventory(registry);
  const root = piece(inventory, 'ruin_fixture_box', [0, 3, 0], 1);
  const top = piece(inventory, 'ruin_fixture_box', [0, 4, 0], 1);
  const looseItem = inventory.create('ruin_fixture_item');
  expect(inventory.add(looseItem, { kind: 'pile', pos: [0, 5, 0] })).toBe(true);
  const held = root.pockets!.flat().map(({ item }) => item);
  const topHeld = top.pockets!.flat().map(({ item }) => item);
  expect(held.length).toBeGreaterThan(0);
  expect(topHeld.length).toBeGreaterThan(0);
  const edgeTerrain = (x: number, y: number) => (x === 0 && y === 2) || (x === 1 && y === 0);
  const body: Body = { pos: [1.5, 1, 0.5], vel: [0, 0, 0], halfWidth: 0.4, height: 1, onGround: true };
  const relocations: number[] = [];
  const context = {
    inventory,
    terrainSolid: edgeTerrain,
    blockSize: 0.5,
    bodies: [body],
    beforeRelocate: (entity: BlockEntity) => relocations.push(entity.uid),
  };
  const mark = inventory.entities.standing;
  expect(planFurnitureSlide(context, root, [1, 0])).toBeTypeOf('string');
  expect(root.pos).toEqual([0, 3, 0]);
  expect(top.pos).toEqual([0, 4, 0]);
  expect(inventory.entities.standingChangesSince(mark)).toEqual([]);
  expect(inventory.pileAt([0, 5, 0])?.items.map(({ item }) => item)).toEqual([looseItem]);
  expect(relocations).toEqual([]);

  const crushes: Vec3[] = [];
  const falling = { ...context, crush: (path: Vec3) => crushes.push(path) };
  const plan = planFurnitureSlide(falling, root, [1, 0]);
  expect(plan).not.toBeTypeOf('string');
  expect(root.pos).toEqual([0, 3, 0]);
  expect(crushes).toEqual([]);
  expect(relocations).toEqual([]);
  if (typeof plan === 'string') {
    throw new Error(plan);
  }
  commitFurnitureSlide(falling, plan);
  expect(root.pos).toEqual([1, 1, 0]);
  expect(top.pos).toEqual([0, 3, 0]);
  expect(root.pockets!.flat().map(({ item }) => item)).toEqual(held);
  expect(top.pockets!.flat().map(({ item }) => item)).toEqual(topHeld);
  expect(inventory.pileAt([0, 4, 0])?.items.map(({ item }) => item)).toEqual([looseItem]);
  expect(crushes.length).toBeGreaterThan(0);
  expect(relocations).toContain(root.uid);
});

it('ruin piles fall past non-solid furniture rather than floating above it', () => {
  const type = 'ruin_fixture_obstacle';
  const localRegistry = {
    ...registry,
    furniture: new Map(registry.furniture).set(type, {
      ...registry.furniture.get('ruin_fixture_plank')!,
      id: type,
      solid: false,
      ruin: { debris: [] },
    }),
  };
  const inventory = new Inventory(localRegistry);
  const root = piece(inventory, 'ruin_fixture_plank', [0, 3, 0]);
  expect(inventory.furnish({ type, pos: [1, 1, 0], size: [2, 1, 1], facing: 'n' })).toBeDefined();
  const item = inventory.create('ruin_fixture_item');
  expect(inventory.add(item, { kind: 'pile', pos: [1, 4, 0] })).toBe(true);
  const solid = (x: number, y: number, z: number) => terrainSolid(x, y) || (x === 0 && y === 2 && z === 0);
  expect(ruinFurniture({ ...mover(inventory), terrainSolid: solid }, root)).toBeDefined();
  const location = inventory.locate(item);
  expect(location?.kind).toBe('pile');
  if (location?.kind !== 'pile') {
    throw new Error('Fixture load was lost');
  }
  const [landX, landY, landZ] = location.pile.pos;
  expect(solid(landX, landY - 1, landZ) || inventory.entities.isSolid(landX, landY - 1, landZ)).toBe(true);
});

it("drops every item a ruined container held, and its content's debris, as piles, none lost or doubled", () => {
  const inventory = new Inventory(registry);
  const target = piece(inventory, 'ruin_fixture_box', [0, FLOOR, 0], 12);
  const held = target.pockets!.flat().map(({ item }) => item.uid);
  expect(held.length, 'the fixture container must be stocked').toBeGreaterThan(0);
  expect(ruinBlows(inventory, target).at(-1)).toBe('ruined');

  expect(ruinFurniture(mover(inventory), target)).toEqual([target]);

  expect(inventory.entities.byUid(target.uid)).toBeUndefined();
  expect(inventory.entities.at(0, FLOOR, 0)).toBeUndefined();
  const items = piled(inventory);
  const uids = items.map(({ item }) => item.uid);
  expect(new Set(uids).size).toBe(uids.length);
  expect(uids).toEqual(expect.arrayContaining(held));
  const debris = items.filter(({ item }) => item.type === DEBRIS.item);
  expect(debris.reduce((sum, { item }) => sum + item.count, 0)).toBe(DEBRIS.count);
  expect(uids.length).toBe(held.length + debris.length);
  expect([...inventory.piles.values()].every((pile) => terrainSolid(pile.pos[0], pile.pos[1] - 1))).toBe(true);
  expect(buried(inventory)).toEqual([]);
});

it("lays a ruined stockpile's stacks at their carried size, conserving the count and keeping the source's identity", () => {
  const inventory = new Inventory(registry);
  const target = piece(inventory, 'ruin_fixture_stockpile', [0, FLOOR, 0]);
  const stock = inventory.factory.create(registry, STOCK, 7, { stockpile: true });
  expect(inventory.add(stock, { kind: 'furniture', entity: target, pocket: 0 })).toBe(true);
  expect(ruinBlows(inventory, target).at(-1)).toBe('ruined');

  expect(ruinFurniture(mover(inventory), target)).toEqual([target]);

  const stacks = piled(inventory).filter(({ item }) => item.type === STOCK);
  expect(stacks.reduce((sum, { item }) => sum + item.count, 0)).toBe(7);
  expect(stacks.every(({ item }) => item.count <= 2)).toBe(true);
  expect(stacks.map(({ item }) => item.uid)).toContain(stock.uid);
  expect(() => Inventory.restoreState(registry, structuredClone(inventory.snapshotState()))).not.toThrow();
});

it('lets what rested on a ruined piece fall, destroys what cannot come down clear, and leaves nothing floating', () => {
  const inventory = new Inventory(registry);
  const struck = piece(inventory, 'ruin_fixture_box', [0, FLOOR, 0], 1);
  // The plank overhangs the struck box onto air where someone stands, so it can't come down clear.
  const plank = piece(inventory, 'ruin_fixture_plank', [0, FLOOR + 1, 0], 1);
  const top = piece(inventory, 'ruin_fixture_box', [0, FLOOR + 2, 0], 1);
  const bystander: Body = { pos: [1.5, FLOOR, 0.5], vel: [0, 0, 0], halfWidth: 0.4, height: 0.9, onGround: true };
  const held = [struck, plank].flatMap((entity) => entity.pockets!.flat().map(({ item }) => item.uid));
  expect(held.length, 'both destroyed pieces must be stocked').toBe(2);
  expect(floating(inventory)).toEqual([]);
  expect(ruinBlows(inventory, struck).at(-1)).toBe('ruined');

  expect(ruinFurniture(mover(inventory, [bystander]), struck)).toEqual([struck, plank]);

  expect(inventory.entities.byUid(plank.uid)).toBeUndefined();
  expect(inventory.entities.byUid(top.uid)).toBe(top);
  expect(top.pos[1]).toBe(FLOOR);
  expect(floating(inventory)).toEqual([]);
  expect(buried(inventory)).toEqual([]);
  expect(piled(inventory).map(({ item }) => item.uid)).toEqual(expect.arrayContaining(held));
});

it('keeps a ceiling mount hanging from its ceiling over a ruined piece, and ruins one with no ceiling', () => {
  const ceilingY = FLOOR + 2;
  const ruinUnderLamp = (ceiling: boolean) => {
    const inventory = new Inventory(registry);
    const struck = piece(inventory, 'ruin_fixture_box', [0, FLOOR, 0]);
    const lamp = piece(inventory, LAMP, [0, FLOOR + 1, 0]);
    const solid = (x: number, y: number) => terrainSolid(x, y) || (ceiling && y === ceilingY);
    expect(ruinBlows(inventory, struck).at(-1)).toBe('ruined');
    return { destroyed: ruinFurniture({ ...mover(inventory), terrainSolid: solid }, struck), inventory, lamp };
  };
  const hung = ruinUnderLamp(true);
  expect(hung.destroyed).toEqual([expect.objectContaining({ type: 'ruin_fixture_box' })]);
  expect(hung.inventory.entities.byUid(hung.lamp.uid)).toBe(hung.lamp);
  expect(hung.lamp.pos[1]).toBe(FLOOR + 1);
  const unhung = ruinUnderLamp(false);
  expect(unhung.destroyed).toContain(unhung.lamp);
  expect(unhung.inventory.entities.byUid(unhung.lamp.uid)).toBeUndefined();
});

it('cancels the work that names a ruined piece', () => {
  const runtime = createRuntime(undefined, false, undefined, { registry, spawn: [0, FLOOR, 0] });
  const floor = registry.blockIds.get(registry.blocks.find((block) => block.solid)!.id)!;
  for (let x = -4; x <= 4; x++) {
    for (let z = -4; z <= 4; z++) {
      runtime.world.setBlock(x, 0, z, floor);
    }
  }
  const { session, inventory } = runtime;
  const target = piece(inventory, 'ruin_fixture_box', [-2, FLOOR, -2], 1);
  expect(session.search(target)).toBeUndefined();
  expect(session.queue.jobs.length).toBeGreaterThan(0);

  expect(session.bashFurniture(target, { strength: BREACH.durability, kind: 'blunt' })).toBe('ruined');

  expect(runtime.entities.byUid(target.uid)).toBeUndefined();
  expect(session.queue.jobs).toEqual([]);
});

it('keeps a full piece standing at full damage when its drops have no room, losing nothing, and ruins it once there is', () => {
  const runtime = createRuntime(undefined, false, undefined, { registry, spawn: [0, FLOOR, 0] });
  const floor = registry.blockIds.get(registry.blocks.find((block) => block.solid)!.id)!;
  runtime.world.setBlock(0, 0, 0, floor);
  runtime.world.setBlock(-2, 0, -2, floor);
  const { session, inventory } = runtime;
  const target = piece(inventory, 'ruin_fixture_box', [-2, FLOOR, -2], 16);
  const held = target.pockets!.flat().map(({ item }) => item.uid);
  expect(held.length, 'the box must be full').toBe(16);
  // A pile on the box falls into the only floor cell, and leaves too little of it for what the box held.
  const resting: Vec3 = [-2, FLOOR + 1, -2];
  for (let at = 0; at < 60; at++) {
    expect(inventory.add(inventory.create('ruin_fixture_item'), { kind: 'pile', pos: resting })).toBe(true);
  }
  const lying = piled(inventory).map(({ item }) => item.uid);

  expect(() => session.bashFurniture(target, { strength: BREACH.durability, kind: 'blunt' })).not.toThrow();

  expect(runtime.entities.byUid(target.uid)).toBe(target);
  expect(target.damage).toBe(BREACH.durability);
  expect(target.pockets!.flat().map(({ item }) => item.uid)).toEqual(held);
  expect(piled(inventory).map(({ item }) => item.uid)).toEqual(lying);

  for (const [x, z] of [
    [-1, -2],
    [-3, -2],
    [-2, -1],
    [-2, -3],
  ]) {
    runtime.world.setBlock(x!, 0, z!, floor);
  }
  expect(session.bashFurniture(target, { strength: BREACH.minimumStrength, kind: 'blunt' })).toBe('ruined');

  expect(runtime.entities.byUid(target.uid)).toBeUndefined();
  expect(piled(inventory).map(({ item }) => item.uid)).toEqual(expect.arrayContaining([...held, ...lying]));
});

it("lays a ruined housing's fitted and baseline parts on piles, keeping identity and condition across a reload", async () => {
  const runtime = createRuntime(undefined, false, undefined, { registry, spawn: [0, FLOOR, 0] });
  const floor = registry.blockIds.get(registry.blocks.find((block) => block.solid)!.id)!;
  for (let x = -4; x <= 4; x++) {
    for (let z = -4; z <= 4; z++) {
      runtime.world.setBlock(x, 0, z, floor);
    }
  }
  const { session, inventory } = runtime;
  inventory.canReach = () => true;
  const housing = inventory.entities.add({ type: HOUSING, pos: [-2, FLOOR, -2], size: [1, 1, 1], facing: 'n' })!;
  const baseline = inventory.entities.housingView(housing).find(({ slot }) => slot === 'core')!.part!;
  const spare = inventory.create(PART, 1, 0.25);
  expect(inventory.add(spare, { kind: 'pile', pos: [-2, FLOOR, -1] })).toBe(true);
  expect(
    inventory.housingTransfer({ kind: 'fit', entityUid: housing.uid, slot: 'spare', itemUid: spare.uid }),
  ).toBeUndefined();

  expect(session.bashFurniture(housing, { strength: BREACH.durability, kind: 'blunt' })).toBe('ruined');

  expect(inventory.entities.byUid(housing.uid)).toBeUndefined();
  const parts = (owner: Inventory) =>
    piled(owner)
      .filter(({ item }) => item.type === PART)
      .map(({ item }) => ({ uid: item.uid, condition: item.condition }))
      .sort((a, b) => a.uid - b.uid);
  const dropped = parts(inventory);
  expect(dropped).toEqual([
    { uid: spare.uid, condition: 0.25 },
    { uid: expect.any(Number), condition: baseline.condition },
  ]);
  expect(inventory.itemByUid(spare.uid)).toBe(spare);
  const contentLookup = (...query: SaveContentQuery): boolean => lookupSaveContent(registry, ...query);
  const decoded = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
  const restored = createRuntime(decoded.snapshot, false, undefined, { registry, spawn: [0, FLOOR, 0] });
  expect(parts(restored.inventory)).toEqual(dropped);
});

it('keeps a ruined housing whose drops have no room standing and failed, its slots untouched and no part made', () => {
  const pos: Vec3 = [-2, FLOOR, -2];
  const housing: PlacedPowerDevice = {
    type: HOUSING,
    pos,
    grid: 'fixture',
    entitySpec: { type: HOUSING, pos, size: [1, 1, 1], facing: 'n' },
  };
  const load: PlacedPowerDevice = { type: LOAD, pos: [2, FLOOR, 2], grid: 'fixture' };
  const runtime = createRuntime(undefined, false, undefined, {
    registry,
    spawn: [0, FLOOR, 0],
    powerDevices: [housing, load],
  });
  const floor = registry.blockIds.get(registry.blocks.find((block) => block.solid)!.id)!;
  runtime.world.setBlock(0, 0, 0, floor);
  runtime.world.setBlock(-2, 0, -2, floor);
  const { session, inventory } = runtime;
  const power = session.power!;
  const target = inventory.furnishSpawn({ spec: housing.entitySpec!, loot: [] })!;
  // A full pile on the housing falls into the only floor cell, leaving no room for the part it holds.
  for (let at = 0; at < PILE_GRID.w * PILE_GRID.h; at++) {
    expect(inventory.add(inventory.create('ruin_fixture_item'), { kind: 'pile', pos: [-2, FLOOR + 1, -2] })).toBe(true);
  }
  advance(runtime, 1);
  expect(power.isPowered(load), 'the baseline core must power the load').toBe(true);
  const slots = inventory.entities.housingView(target);
  const { nextItemUid } = inventory.snapshotState();

  expect(() => session.bashFurniture(target, { strength: BREACH.durability, kind: 'blunt' })).not.toThrow();

  expect(inventory.entities.byUid(target.uid)).toBe(target);
  expect(target.damage).toBe(BREACH.durability);
  expect(target.housing).toBeUndefined();
  expect(inventory.entities.housingView(target)).toEqual(slots);
  expect(inventory.snapshotState().nextItemUid).toBe(nextItemUid);
  expect(power.isPowered(load)).toBe(false);
  advance(runtime, 30);
  expect(power.isPowered(load)).toBe(false);
  expect(power.control(target)?.enabled).toBe(true);
});

it('plans without owner writes and commits scratch references through the real owners, preserving item aliases', () => {
  const inventory = new Inventory(registry);
  const target = piece(inventory, 'ruin_fixture_box', [0, FLOOR, 0], 1);
  const stock = target.pockets![0]![0]!.item;
  const surface = inventory.create('ruin_fixture_item');
  expect(inventory.add(surface, { kind: 'pile', pos: [0, FLOOR + 1, 0] })).toBe(true);
  const before = inventory.snapshotState();
  const scratch = inventory.project();
  const projectedTarget = scratch.entities.byUid(target.uid)!;
  const planned = planRuin(mover(scratch), [projectedTarget]);
  expect(planned).toBeDefined();
  expect(scratch.snapshotState()).toEqual(before);
  expect(inventory.snapshotState()).toEqual(before);
  expect(inventory.entities.byUid(target.uid)).toBe(target);

  expect(commitRuin(mover(inventory), planned!)).toEqual([target]);

  expect(inventory.itemByUid(stock.uid)).toBe(stock);
  expect(inventory.itemByUid(surface.uid)).toBe(surface);
  const drops = piled(inventory);
  expect(drops.filter(({ item }) => item === stock)).toHaveLength(1);
  expect(drops.filter(({ item }) => item === surface)).toHaveLength(1);
  expect(drops.filter(({ item }) => item.type === DEBRIS.item).reduce((n, { item }) => n + item.count, 0)).toBe(
    DEBRIS.count,
  );
  expect([...planned!.standIns].every(({ item }) => item.uid === 0)).toBe(true);
  expect(buried(inventory)).toEqual([]);
});

it('shares drop capacity between roots instead of admitting two independent reservations', () => {
  const inventory = new Inventory(registry);
  const roots = [0, 4].map(
    (x) =>
      inventory.furnish({ type: 'ruin_fixture_crate', pos: [x, 2, 0], size: [4, 4, 4], facing: 'n' }, [
        { type: 'ruin_fixture_bulk', count: 1, condition: 1 },
      ])!,
  );
  expect(roots.every((root) => root.pockets?.[0]?.length === 1)).toBe(true);
  // Connected floor, one free pile cell: either crate fits alone, never both together.
  const cells = Array.from({ length: 8 }, (_, x): Vec3 => [x, 1, 0]);
  for (const pos of cells.slice(1)) {
    expect(inventory.add(inventory.create('ruin_fixture_bulk'), { kind: 'pile', pos })).toBe(true);
  }
  const context = {
    ...mover(inventory),
    terrainSolid: (x: number, y: number, z: number) => y === 0 && z === 0 && x >= 0 && x < 8,
  };
  const before = inventory.snapshotState();
  const { version } = inventory;
  const entityVersion = inventory.entities.version;
  expect(planRuin(context, [roots[0]!])).toBeDefined();
  expect(planRuin(context, [roots[1]!])).toBeDefined();
  expect(planRuin(context, roots)).toBeUndefined();
  expect(inventory.snapshotState()).toEqual(before);
  expect(inventory.version).toBe(version);
  expect(inventory.entities.version).toBe(entityVersion);
});

it('orders ruin dependants by position rather than allocation', () => {
  const inventory = new Inventory(registry);
  const root = piece(inventory, 'ruin_fixture_plank', [0, FLOOR, 0]);
  const right = piece(inventory, 'ruin_fixture_box', [1, FLOOR + 1, 0], 1);
  const left = piece(inventory, 'ruin_fixture_box', [0, FLOOR + 1, 0], 1);
  const bystander: Body = { pos: [1, FLOOR, 0.5], vel: [0, 0, 0], halfWidth: 1, height: 0.9, onGround: true };
  const context = mover(inventory, [bystander]);
  const plan = planRuin(context, [root])!;
  expect(plan.destroyed).toEqual([root.uid, left.uid, right.uid]);
  expect(plan.falls).toEqual([]);
  expect(commitRuin(context, plan)).toEqual([root, left, right]);
  expect([...inventory.entities.all]).toEqual([]);
  expect(piled(inventory).filter(({ item }) => item.type === 'ruin_fixture_item')).toHaveLength(2);
});

it('ruins a fixed door leaf when destruction takes away its last support instead of leaving it floating', () => {
  const inventory = new Inventory(registry);
  const root = piece(inventory, 'ruin_fixture_plank', [0, FLOOR, 0]);
  const door = inventory.entities.add({
    type: 'ruin_fixture_door',
    pos: [0, FLOOR + 1, 0],
    size: [2, 4, 1],
    facing: 'n',
    fixed: true,
  })!;
  expect(ruinFurniture(mover(inventory), root)).toEqual([root, door]);
  expect(inventory.entities.byUid(door.uid)).toBeUndefined();
});

it('refuses debris naming no item', () => {
  const { issues: refused } = buildFixtureRegistry([
    {
      source: 'ruin-fixture',
      data: {
        furniture: [
          { ...box('ruin_fixture_unknown_debris', [1, 1, 1]), ruin: { debris: [{ item: 'no_such', count: 1 }] } },
        ],
      },
    },
  ]);
  // Only the fixture's own content is loaded, so the registry builds quickly and reports nothing else.
  expect(refused.map(({ path }) => path)).toEqual(['furniture[0].ruin.debris[0].item']);
});

it('refuses debris on a door leaf, which breaks rather than being ruined', () => {
  // The schema alone decides this, so no registry is built; the bare leaf parsing shows nothing else fails.
  const leaf = { id: 'ruin_fixture_leaf', ...DOOR_LEAF };
  expect(safeParse(ContentFileSchema, { furniture: [leaf] }).success).toBe(true);
  expect(safeParse(ContentFileSchema, { furniture: [{ ...leaf, ruin: { debris: [DEBRIS] } }] }).success).toBe(false);
});
