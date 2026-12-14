import type { EntitySpec } from '@skelly/engine/internal/core/blockEntities.ts';
import { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import { createColumnSupply } from '@skelly/engine/internal/core/columnSupply.ts';
import { furnitureSurfacePosition } from '@skelly/engine/internal/core/furnitureSurface.ts';
import {
  type LootPointSource,
  lootPointStream,
  lootPointsByColumn,
  lootSpawnPoint,
  rollLoot,
} from '@skelly/engine/internal/core/loot.ts';
import { type ColumnSource, fillFurnitureLoot } from '@skelly/engine/internal/core/site.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { Inventory } from '@skelly/engine/inventory';
import { type PointStock, projectStock, toChunk, unitsByType, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { FIXTURE_MATERIAL, fixtureLootContext } from './economyFixtures.ts';

const SEED = 41;
const BLOCK_SIZE = 0.5;
const DOES_NOT_FIT = /does not fit/;
const SHELF = 'stock_fixture_shelf';
const TABLE = 'stock_fixture_table';
const FIXED = 'stock_fixture_fixed';
const ROLLED = 'stock_fixture_rolled';
const BIG = 'stock_fixture_big';
const CORPSE = 'stock_fixture_corpse';
const GARMENT = 'stock_fixture_garment';

const registryFixture = () => {
  const registry = baseRegistry();
  const item = (id: string, size: [number, number]) => {
    registry.items.set(id, { id, name: id, category: 'material', size, weight: 1, workInProgress: false });
    registry.itemEconomy.set(id, { id, usage: ['Residential'], tiers: ['Tier1'], notLoot: false });
  };
  item(FIXED, [1, 1]);
  item(ROLLED, [1, 1]);
  item(BIG, [3, 3]);
  registry.items.set(GARMENT, { ...registry.items.get('jacket')!, id: GARMENT });
  registry.loot.set(TABLE, {
    id: TABLE,
    rolls: [6, 6],
    entries: [{ id: 'row', weight: 1, item: ROLLED }],
  });
  registry.furniture.set(SHELF, {
    id: SHELF,
    name: 'Shelf',
    size: [1, 1, 1],
    color: '#888888',
    massKg: 1,
    breach: { minimumStrength: 1, durability: 8 },
    material: FIXTURE_MATERIAL,
    container: { pockets: [{ grid: [2, 2], handlingSimSeconds: simSeconds(0.1) }] },
  });
  const body = [...registry.furniture.values()].find((def) => def.corpse)!;
  registry.furniture.set(CORPSE, { ...body, id: CORPSE, corpse: { figure: body.corpse!.figure, worn: [GARMENT] } });
  return registry;
};

type Registry = ReturnType<typeof registryFixture>;

const shelfAt = (x: number, type = SHELF): EntitySpec => ({ type, pos: [x, 2, 3], size: [1, 1, 1], facing: 'n' });

const point = (
  channel: LootPointSource['channel'],
  at: Vec3,
  supply: LootPointSource['supply'],
  position: Vec3 = at,
): LootPointSource => ({
  site: 'stock_fixture',
  building: 'b',
  anchor: at,
  channel,
  position,
  destination: at,
  context: fixtureLootContext(),
  supply,
  required: supply.kind === 'fixed',
});

/** A source of the given pieces and points, rolled by the game's own `fillFurnitureLoot`. */
const sourceOf = (
  registry: Registry,
  specs: readonly EntitySpec[],
  sources: readonly LootPointSource[],
): ColumnSource => {
  const columns = lootPointsByColumn(sources);
  return {
    furnitureIn: (cx, cz) =>
      fillFurnitureLoot(
        registry,
        SEED,
        specs.filter(({ pos }) => toChunk(pos[0]) === cx && toChunk(pos[2]) === cz).map((spec) => ({ spec, loot: [] })),
        columns.get(`${cx},${cz}`) ?? [],
      ),
    lootPointsIn: (cx, cz) => columns.get(`${cx},${cz}`) ?? [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  };
};

const columnsOf = (sources: readonly LootPointSource[]) => [
  ...new Set(sources.map(({ destination }) => `${toChunk(destination[0])},${toChunk(destination[2])}`)),
];

const project = (registry: Registry, source: ColumnSource, sources: readonly LootPointSource[]) =>
  projectStock({ registry, seed: SEED, blockSize: BLOCK_SIZE }, source, sources);

const unitsOf = (lines: PointStock['stocked']) =>
  new Map(unitsByType(lines).map(({ type, fixed, rolled }) => [type, fixed + rolled]));

const keyOf = (channel: string, pos: readonly number[]) => `${channel}:${pos.join(',')}`;

/** What the game's arrival left, by place: pocket contents by piece, pile contents by pile position, bodies by origin. */
const arrivedUnits = (registry: Registry, source: ColumnSource, sources: readonly LootPointSource[]) => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, SEED));
  const supply = createColumnSupply(inventory, new Set(), SEED, BLOCK_SIZE);
  for (const column of columnsOf(sources)) {
    const [cx, cz] = column.split(',').map(Number) as [number, number];
    supply.arrive(cx, cz, source);
  }
  const units = new Map<string, Map<string, number>>();
  const add = (key: string, type: string, count: number) => {
    const at = units.get(key) ?? new Map<string, number>();
    at.set(type, (at.get(type) ?? 0) + count);
    units.set(key, at);
  };
  for (const entity of inventory.entities.all) {
    for (const placed of entity.pockets?.flat() ?? []) {
      add(keyOf('container', entity.pos), placed.item.type, placed.item.count);
    }
  }
  for (const pile of inventory.piles.values()) {
    for (const placed of pile.items) {
      add(keyOf('pile', pile.pos), placed.item.type, placed.item.count);
    }
  }
  return { units, inventory };
};

const SHELF_STOCKED = shelfAt(2);
const SHELF_EMPTY = shelfAt(5);
const SHELF_SURFACE = shelfAt(8);
const CORPSE_SPEC = shelfAt(11, CORPSE);
const GROUND: Vec3 = [20, 2, 4];
const SURFACE_AT = furnitureSurfacePosition(SHELF_SURFACE);

/** A shelf of one 2x2 pocket holds four one-cell items, so the table's six rolls cannot all fit beside the fixed one. */
const valid: LootPointSource[] = [
  point('container', SHELF_STOCKED.pos, { kind: 'fixed', items: [{ item: FIXED, count: 1 }], table: TABLE }),
  point('container', SHELF_EMPTY.pos, { kind: 'empty' }),
  point('container', SHELF_SURFACE.pos, { kind: 'empty' }),
  point('surface', SHELF_SURFACE.pos, { kind: 'fixed', items: [{ item: FIXED, count: 2 }] }, SURFACE_AT),
  point('container', CORPSE_SPEC.pos, { kind: 'fixed', items: [{ item: FIXED, count: 1 }] }),
  point('ground', GROUND, { kind: 'fixed', items: [{ item: FIXED, count: 1 }], table: TABLE }),
];
const validSpecs = [SHELF_STOCKED, SHELF_EMPTY, SHELF_SURFACE, CORPSE_SPEC];

describe('stock projection', () => {
  const registry = registryFixture();
  const source = sourceOf(registry, validSpecs, valid);
  const manifest = project(registry, source, valid);
  const at = (channel: string, pos: Vec3, entries: readonly PointStock[] = manifest) =>
    entries.find(({ source: s }) => s.channel === channel && s.destination.join(',') === pos.join(','))!;

  it('agrees with the inventory the arrival leaves, at every point and the real position of its stock', () => {
    const { units } = arrivedUnits(registry, source, valid);
    expect(manifest.map(({ source: s }) => s)).toEqual(valid);
    expect(manifest.every(({ published }) => published)).toBe(true);
    const expected = new Map<PointStock, Map<string, number> | undefined>([
      [at('container', SHELF_STOCKED.pos), units.get(keyOf('container', SHELF_STOCKED.pos))],
      [at('container', SHELF_EMPTY.pos), units.get(keyOf('container', SHELF_EMPTY.pos))],
      [at('surface', SHELF_SURFACE.pos), units.get(keyOf('pile', SURFACE_AT))],
      [at('ground', GROUND), units.get(keyOf('pile', GROUND))],
    ]);
    expect(expected.size).toBeGreaterThanOrEqual(4);
    for (const [entry, actual] of expected) {
      expect(unitsOf(entry.stocked), keyOf(entry.source.channel, entry.source.destination)).toEqual(
        actual ?? new Map(),
      );
    }
    expect(manifest.some(({ stocked }) => stocked.length > 0)).toBe(true);
  });

  it('keeps fixed and rolled provenance from the roll when the pocket cannot hold every roll', () => {
    const { stocked } = at('container', SHELF_STOCKED.pos);
    const provenance = (kind: string) =>
      stocked.filter((line) => line.provenance === kind).map(({ rolled }) => rolled.type);
    expect(provenance('fixed')).toEqual([FIXED]);
    expect(provenance('rolled').length).toBeGreaterThan(0);
    expect(new Set(provenance('rolled'))).toEqual(new Set([ROLLED]));
    expect(at('surface', SHELF_SURFACE.pos).stocked.map((line) => line.provenance)).toEqual(['fixed', 'fixed']);
  });

  it('shows optional rolls furnishing dropped as rejected, not stock, and nothing as lost or doubled', () => {
    const entry = at('container', SHELF_STOCKED.pos);
    const rolls = rollLoot(registry, lootSpawnPoint(valid[0]!), lootPointStream(SEED, lootSpawnPoint(valid[0]!)));
    expect(entry.rejected.length).toBeGreaterThan(0);
    expect(entry.rejected.every(({ provenance }) => provenance === 'rolled')).toBe(true);
    expect(entry.failed).toEqual([]);
    expect(entry.stocked.length + entry.rejected.length).toBe(rolls.length);
  });

  it('lists an empty point with no stock and no error', () => {
    const entry = at('container', SHELF_EMPTY.pos);
    expect([entry.stocked, entry.rejected, entry.failed]).toEqual([[], [], []]);
    expect(entry.error).toBeUndefined();
  });

  it('counts what an authored corpse wears as fixed stock beside what it was handed', () => {
    const { stocked } = at('container', CORPSE_SPEC.pos);
    expect(stocked.map(({ rolled, provenance }) => [rolled.type, provenance])).toEqual([
      [GARMENT, 'fixed'],
      [FIXED, 'fixed'],
    ]);
    const { inventory } = arrivedUnits(registry, source, valid);
    const [body] = [...inventory.deadBodies.values()];
    expect(Object.values(body!.worn).map((item) => item?.type)).toEqual([GARMENT]);
  });

  describe('a column that does not publish', () => {
    const tooSmall = shelfAt(5);
    const sources = [
      point('container', SHELF_STOCKED.pos, { kind: 'fixed', items: [{ item: FIXED, count: 1 }] }),
      point('container', tooSmall.pos, { kind: 'fixed', items: [{ item: BIG, count: 1 }] }),
    ];
    const failing = project(registry, sourceOf(registry, [SHELF_STOCKED, tooSmall], sources), sources);

    it('marks every point of the column as diagnostic, whichever building failed', () => {
      expect(failing.map(({ published }) => published)).toEqual([false, false]);
      expect(at('container', tooSmall.pos, failing).failed.map(({ rolled }) => rolled.type)).toEqual([BIG]);
      expect(at('container', SHELF_STOCKED.pos, failing).error).toMatch(DOES_NOT_FIT);
    });

    it('reports a ground pile that cannot hold its items the same way', () => {
      const piles = [
        point('ground', GROUND, { kind: 'fixed', items: Array.from({ length: 9 }, () => ({ item: BIG, count: 1 })) }),
      ];
      const [pile] = project(registry, sourceOf(registry, [], piles), piles);
      expect(pile!.published).toBe(false);
      expect(pile!.error).toMatch(DOES_NOT_FIT);
      expect(pile!.failed.length).toBeGreaterThan(0);
    });
  });
});
