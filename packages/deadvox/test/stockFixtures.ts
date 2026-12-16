import type { EntitySpec } from '@skelly/engine/internal/core/blockEntities.ts';
import { type LootPointSource, lootPointsByColumn } from '@skelly/engine/internal/core/loot.ts';
import { type ColumnSource, fillFurnitureLoot } from '@skelly/engine/internal/core/site.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { toChunk, type Vec3 } from '@skelly/engine/world';
import { baseRegistry } from './baseRegistry.ts';
import { FIXTURE_MATERIAL, fixtureLootContext } from './economyFixtures.ts';

// Fixtures of the stock projection's tests: a registry of small shelves and corpses, and the column source that
// furnishes pieces and points through the game's own `fillFurnitureLoot`.
export const SEED = 41;
export const BLOCK_SIZE = 0.5;
export const SHELF = 'stock_fixture_shelf';
export const TABLE = 'stock_fixture_table';
export const FIXED = 'stock_fixture_fixed';
export const ROLLED = 'stock_fixture_rolled';
export const BIG = 'stock_fixture_big';
export const CORPSE = 'stock_fixture_corpse';
export const CORPSE_BARE = 'stock_fixture_corpse_bare';
export const GARMENT = 'stock_fixture_garment';

export const registryFixture = () => {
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
  const { container: _container, ...bare } = registry.furniture.get(CORPSE)!;
  registry.furniture.set(CORPSE_BARE, { ...bare, id: CORPSE_BARE });
  return registry;
};

export type Registry = ReturnType<typeof registryFixture>;

export const shelfAt = (x: number, type = SHELF): EntitySpec => ({
  type,
  pos: [x, 2, 3],
  size: [1, 1, 1],
  facing: 'n',
});

export const point = (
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
export const sourceOf = (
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
