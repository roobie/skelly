import { BlockEntities, type EntitySpec } from '@skelly/engine/internal/core/blockEntities.ts';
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

/** A shelf of one 2x2 pocket: room for four one-cell items, so the table's six rolls cannot all fit beside the fixed one. */
const shelfAt = (x: number): EntitySpec => ({ type: SHELF, pos: [x, 2, 3], size: [1, 1, 1], facing: 'n' });
const stocked: EntitySpec = shelfAt(2);
const tooSmall: EntitySpec = shelfAt(5);
const surfaced: EntitySpec = shelfAt(8);
const GROUND: Vec3 = [20, 2, 4];

const registryFixture = () => {
  const registry = baseRegistry();
  const item = (id: string, size: [number, number]) => {
    registry.items.set(id, { id, name: id, category: 'material', size, weight: 1, workInProgress: false });
    registry.itemEconomy.set(id, { id, usage: ['Residential'], tiers: ['Tier1'], notLoot: false });
  };
  item(FIXED, [1, 1]);
  item(ROLLED, [1, 1]);
  item(BIG, [3, 3]);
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
  return registry;
};

const point = (channel: LootPointSource['channel'], at: Vec3, supply: LootPointSource['supply']): LootPointSource => ({
  site: 'stock_fixture',
  building: 'b',
  anchor: at,
  channel,
  position: at,
  destination: at,
  context: fixtureLootContext(),
  supply,
  required: supply.kind === 'fixed',
});

const sources: LootPointSource[] = [
  // Fixed stock and a table together, on a shelf too small for the whole table.
  point('container', stocked.pos, { kind: 'fixed', items: [{ item: FIXED, count: 1 }], table: TABLE }),
  // A required item that fits in no pocket.
  point('container', tooSmall.pos, { kind: 'fixed', items: [{ item: BIG, count: 1 }] }),
  point('container', surfaced.pos, { kind: 'empty' }),
  point('surface', surfaced.pos, { kind: 'fixed', items: [{ item: FIXED, count: 2 }] }),
  point('ground', GROUND, { kind: 'fixed', items: [{ item: FIXED, count: 1 }], table: TABLE }),
];

const sourceOf = (registry: ReturnType<typeof registryFixture>): ColumnSource => {
  const columns = lootPointsByColumn(sources);
  const specs = [stocked, tooSmall, surfaced];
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

/** Furnishes a column as the game's arrival does, by the plain Inventory calls the projection must agree with. */
const furnishColumn = (inventory: Inventory, source: ColumnSource, cx: number, cz: number): void => {
  for (const spawn of source.furnitureIn(cx, cz)) {
    try {
      inventory.furnishSpawn(spawn);
    } catch {
      // A required item that fits nowhere throws; the items before it stay placed.
    }
  }
  for (const ground of source.lootPointsIn(cx, cz).filter(({ channel }) => channel === 'ground')) {
    for (const rolled of rollLoot(inventory.registry, ground, lootPointStream(SEED, ground), BLOCK_SIZE)) {
      inventory.add(inventory.createRolled(rolled), { kind: 'pile', pos: ground.destination });
    }
  }
};

/** What furnishing actually left at each point, read back from the inventory by walking its pockets and piles. */
const furnishedUnits = (registry: ReturnType<typeof registryFixture>, source: ColumnSource) => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, SEED));
  const units = new Map<string, Map<string, number>>();
  const add = (key: string, type: string, count: number) => {
    const at = units.get(key) ?? new Map<string, number>();
    at.set(type, (at.get(type) ?? 0) + count);
    units.set(key, at);
  };
  for (const column of [
    ...new Set(sources.map(({ destination }) => `${toChunk(destination[0])},${toChunk(destination[2])}`)),
  ]) {
    const [cx, cz] = column.split(',').map(Number) as [number, number];
    furnishColumn(inventory, source, cx, cz);
  }
  for (const entity of inventory.entities.all) {
    for (const placed of entity.pockets?.flat() ?? []) {
      add(`container:${entity.pos.join(',')}`, placed.item.type, placed.item.count);
    }
  }
  for (const pile of inventory.piles.values()) {
    const key = pile.pos.join(',') === GROUND.join(',') ? `ground:${GROUND}` : `surface:${surfaced.pos}`;
    for (const placed of pile.items) {
      add(key, placed.item.type, placed.item.count);
    }
  }
  return units;
};

const unitsOf = (lines: PointStock['stocked']) =>
  new Map(unitsByType(lines).map(({ type, fixed, rolled }) => [type, fixed + rolled]));

describe('stock projection', () => {
  const registry = registryFixture();
  const source = sourceOf(registry);
  const manifest = projectStock({ registry, seed: SEED, blockSize: BLOCK_SIZE }, source, sources);
  const at = (channel: string, pos: Vec3) =>
    manifest.find(
      ({ source: { channel: c, destination } }) => c === channel && destination.join(',') === pos.join(','),
    )!;

  it('agrees with independently furnished inventory on every point it stocks', () => {
    const furnished = furnishedUnits(registry, source);
    for (const entry of manifest) {
      const { channel, destination } = entry.source;
      const key = `${channel}:${destination.join(',')}`;
      expect(unitsOf(entry.stocked), key).toEqual(furnished.get(key) ?? new Map());
    }
  });

  it('keeps fixed and rolled provenance from the roll, not from the supply kind', () => {
    const { stocked: lines } = at('container', stocked.pos);
    const provenance = (kind: string) =>
      lines.filter((line) => line.provenance === kind).map(({ rolled }) => rolled.type);
    expect(provenance('fixed')).toEqual([FIXED]);
    expect(provenance('rolled').length).toBeGreaterThan(0);
    expect(new Set(provenance('rolled'))).toEqual(new Set([ROLLED]));
    expect(at('surface', surfaced.pos).stocked.map((line) => line.provenance)).toEqual(['fixed', 'fixed']);
  });

  it('shows optional rolls furnishing dropped as rejected, not stock, and nothing as lost or doubled', () => {
    const entry = at('container', stocked.pos);
    const rolls = rollLoot(registry, lootSpawnPoint(sources[0]!), lootPointStream(SEED, lootSpawnPoint(sources[0]!)));
    expect(entry.rejected.length).toBeGreaterThan(0);
    expect(entry.rejected.every(({ provenance }) => provenance === 'rolled')).toBe(true);
    expect(entry.failed).toEqual([]);
    expect(entry.stocked.length + entry.rejected.length).toBe(rolls.length);
  });

  it('reports a required item that fits nowhere as an error, apart from rejections, and keeps the other points', () => {
    const entry = at('container', tooSmall.pos);
    expect(entry.failed.map(({ rolled }) => rolled.type)).toEqual([BIG]);
    expect(entry.rejected).toEqual([]);
    expect(entry.error).toMatch(DOES_NOT_FIT);
    expect(at('container', stocked.pos).stocked.length).toBeGreaterThan(0);
  });

  it('lists an empty point with no stock and no error', () => {
    const entry = at('container', surfaced.pos);
    expect([entry.stocked, entry.rejected, entry.failed]).toEqual([[], [], []]);
    expect(entry.error).toBeUndefined();
  });

  it('stocks ground piles with their provenance through the pile furnishing', () => {
    const entry = at('ground', GROUND);
    expect(entry.stocked.some(({ provenance }) => provenance === 'fixed')).toBe(true);
    expect(entry.stocked.some(({ provenance }) => provenance === 'rolled')).toBe(true);
  });
});
