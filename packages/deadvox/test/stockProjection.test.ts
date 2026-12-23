import { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import { createColumnSupply } from '@skelly/engine/internal/core/columnSupply.ts';
import { furnitureSurfacePosition } from '@skelly/engine/internal/core/furnitureSurface.ts';
import { type LootPointSource, lootPointStream, lootSpawnPoint, rollLoot } from '@skelly/engine/internal/core/loot.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import type { Placement } from '@skelly/engine/internal/core/templates.ts';
import { chargerCells, Inventory } from '@skelly/engine/inventory';
import { type PointStock, projectStock, toChunk, unitsByType, type Vec3, withCorpseStock } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { fixtureLootContext } from './economyFixtures.ts';
import {
  BIG,
  BLOCK_SIZE,
  CORPSE,
  CORPSE_BARE,
  FIXED,
  GARMENT,
  point,
  type Registry,
  ROLLED,
  registryFixture,
  SEED,
  shelfAt,
  sourceOf,
  TABLE,
} from './stockFixtures.ts';

const DOES_NOT_FIT = /does not fit/;

const columnsOf = (sources: readonly LootPointSource[]) => [
  ...new Set(sources.map(({ destination }) => `${toChunk(destination[0])},${toChunk(destination[2])}`)),
];

const project = (registry: Registry, source: ColumnSource, sources: readonly LootPointSource[]) =>
  projectStock({ registry, seed: SEED, blockSize: BLOCK_SIZE }, source, sources);

const unitsOf = (lines: PointStock['stocked']) =>
  new Map(unitsByType(lines).map(({ type, fixed, rolled }) => [type, fixed + rolled]));

/** The game's arrival of every column the points touch, into a fresh inventory. */
const arrived = (registry: Registry, source: ColumnSource, sources: readonly LootPointSource[]) => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, SEED));
  const supply = createColumnSupply({
    inventory,
    consumed: new Set(),
    seed: SEED,
    blockSize: BLOCK_SIZE,
    kind: 'inventory',
  });
  for (const column of columnsOf(sources)) {
    const [cx, cz] = column.split(',').map(Number) as [number, number];
    supply.arrive(cx, cz, source);
  }
  return inventory;
};

interface Placed {
  item: { type: string; count: number };
}
const tally = (placed: readonly Placed[]) => {
  const units = new Map<string, number>();
  for (const { item } of placed) {
    units.set(item.type, (units.get(item.type) ?? 0) + item.count);
  }
  return units;
};

/**
 * What the inventory holds at a point's place, read from the inventory alone: a container's pockets, or a dead body's
 * worn clothing, what its clothing holds and what it carries; a pile's items for a surface or ground point.
 */
const actualAt = (inventory: Inventory, { source }: PointStock): Map<string, number> | undefined => {
  if (source.channel !== 'container') {
    const pile = [...inventory.piles.values()].find(({ pos }) => pos.join(',') === source.position.join(','));
    return pile && tally(pile.items);
  }
  const entity = [...inventory.entities.all].find(({ pos }) => pos.join(',') === source.destination.join(','));
  if (entity) {
    return tally(entity.pockets?.flat() ?? []);
  }
  const body = [...inventory.deadBodies.values()].find(({ body: { pos } }) => {
    const at = source.destination;
    return pos[0] >= at[0] && pos[0] <= at[0] + 1 && pos[2] >= at[2] && pos[2] <= at[2] + 1;
  });
  if (!body) {
    return undefined;
  }
  const worn = Object.values(body.worn).filter((item) => item !== undefined);
  return tally([
    ...worn.map((item) => ({ item: { type: item.type, count: 1 } })),
    ...worn.flatMap((item) => item.pockets?.flat() ?? []),
    ...body.carry.map((item) => ({ item })),
  ]);
};

const SHELF_STOCKED = shelfAt(2);
const SHELF_EMPTY = shelfAt(5);
const SHELF_SURFACE = shelfAt(8);
const CORPSE_SPEC = shelfAt(11, CORPSE);
const CORPSE_BARE_SPEC = shelfAt(14, CORPSE_BARE);
const GROUND: Vec3 = [20, 2, 4];
const SURFACE_AT = furnitureSurfacePosition(SHELF_SURFACE);

/** A building of the bare corpse alone, placed where the fixture stands it, as the map names its pieces. */
const bareCorpsePlacement = {
  template: {
    size: [1, 1, 1],
    lootContext: fixtureLootContext(),
    pieces: [{ furniture: CORPSE_BARE, pos: [0, 0, 0], size: [1, 1, 1], facing: 'n' }],
  },
  origin: CORPSE_BARE_SPEC.pos,
  turn: 0,
} as unknown as Placement;

/** A shelf of one 2x2 pocket holds four one-cell items, so the table's six rolls cannot all fit beside the fixed one. */
const gameSources: LootPointSource[] = [
  point('container', SHELF_STOCKED.pos, { kind: 'fixed', items: [{ item: FIXED, count: 1 }], table: TABLE }),
  point('container', SHELF_EMPTY.pos, { kind: 'empty' }),
  point('container', SHELF_SURFACE.pos, { kind: 'empty' }),
  point('surface', SHELF_SURFACE.pos, { kind: 'fixed', items: [{ item: FIXED, count: 2 }] }, SURFACE_AT),
  point('container', CORPSE_SPEC.pos, {
    kind: 'fixed',
    items: [
      { item: FIXED, count: 1 },
      { item: BIG, count: 1 },
    ],
  }),
  point('ground', GROUND, { kind: 'fixed', items: [{ item: FIXED, count: 1 }], table: TABLE }),
];
const validSpecs = [SHELF_STOCKED, SHELF_EMPTY, SHELF_SURFACE, CORPSE_SPEC, CORPSE_BARE_SPEC];

describe('stock projection', () => {
  const registry = registryFixture();
  const valid = withCorpseStock(registry, 'stock_fixture', bareCorpsePlacement, gameSources);
  const source = sourceOf(registry, validSpecs, gameSources);
  const manifest = project(registry, source, valid);
  const at = (channel: string, pos: Vec3, entries: readonly PointStock[] = manifest) =>
    entries.find(({ source: s }) => s.channel === channel && s.destination.join(',') === pos.join(','))!;

  it('names an authored corpse that has no container, so its clothing is not omitted', () => {
    expect(valid).toHaveLength(gameSources.length + 1);
    expect(at('container', CORPSE_BARE_SPEC.pos).stocked.map(({ rolled }) => rolled.type)).toEqual([GARMENT]);
  });

  it('still names a container-less corpse that already has a surface point', () => {
    const surfaceOnly = [point('surface', CORPSE_BARE_SPEC.pos, { kind: 'fixed', items: [{ item: FIXED, count: 1 }] })];
    const named = withCorpseStock(registry, 'stock_fixture', bareCorpsePlacement, surfaceOnly);
    const shown = project(registry, sourceOf(registry, [CORPSE_BARE_SPEC], surfaceOnly), named);
    expect(at('container', CORPSE_BARE_SPEC.pos, shown).stocked.map(({ rolled }) => rolled.type)).toContain(GARMENT);
  });

  it('agrees with the inventory the arrival leaves at every point the projection lists', () => {
    const inventory = arrived(registry, source, valid);
    expect(manifest.map(({ source: s }) => s)).toEqual(valid);
    expect(manifest.every(({ published }) => published)).toBe(true);
    for (const entry of manifest) {
      const actual = actualAt(inventory, entry);
      expect(actual, `the inventory has a place for ${entry.source.channel} at ${entry.source.position}`).toBeDefined();
      expect(unitsOf(entry.stocked), `${entry.source.channel} at ${entry.source.position}`).toEqual(actual);
    }
    expect(manifest.some(({ stocked }) => stocked.length > 0)).toBe(true);
    expect(manifest.some(({ stocked }) => stocked.length === 0)).toBe(true);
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
    expect(stocked.map(({ rolled }) => rolled.type)).toEqual([GARMENT, FIXED, BIG]);
    expect(stocked.every(({ provenance }) => provenance === 'fixed')).toBe(true);
  });

  describe('a charger holding a cell authored charging', () => {
    const charger = [...registry.furniture.values()].find((def) => def.charger)!;
    const cell = chargerCells(charger)[0]!;
    registry.itemEconomy.set(cell, { ...registry.itemEconomy.get(cell)!, usage: ['Residential'], tiers: ['Tier1'] });
    const spec = shelfAt(17, charger.id);
    const sources = [
      point('container', spec.pos, { kind: 'fixed', items: [{ item: cell, charge: 0.5, charging: true }] }),
    ];
    const [entry] = project(registry, sourceOf(registry, [spec], sources), sources);

    it('projects the cell as stock and publishes its column, without starting a job it has no owner for', () => {
      expect(entry!.published).toBe(true);
      expect(entry!.error).toBeUndefined();
      expect(entry!.stocked.map(({ rolled }) => rolled.type)).toEqual([cell]);
    });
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
