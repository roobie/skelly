import { BlockEntities } from './blockEntities.ts';
import { authoredSupply, type Column, furnishPile, ordered, type SupplyOwner } from './columnSupply.ts';
import type { Registry } from './content.ts';
import { toChunk } from './coords.ts';
import { type FurnishOutcome, Inventory } from './inventory.ts';
import { type LootPointSource, lootSpawnPoint, type Rolled } from './loot.ts';
import type { ColumnSource, FurnitureSpawn } from './site.ts';

/** Whether an item is stock the point must deliver or one its table rolled. */
export type StockProvenance = 'fixed' | 'rolled';

export interface StockLine {
  readonly rolled: Rolled;
  readonly provenance: StockProvenance;
}

/**
 * What the game's furnishing makes of one loot point on one seed. A rolled item that fits nowhere is silently dropped,
 * so it is `rejected`, not stock; an item furnishing cannot place and throws on, or never reaches after a throw, is
 * `failed`, a defect of the content, not a roll that missed.
 */
export interface PointStock {
  readonly source: LootPointSource;
  /** The furniture standing at the point; none for a ground pile. */
  readonly piece: string | undefined;
  readonly stocked: readonly StockLine[];
  readonly rejected: readonly StockLine[];
  readonly failed: readonly StockLine[];
  /** Why furnishing failed, when it did. */
  readonly error: string | undefined;
}

/** One item type's units over some lines, split by provenance; a packaged item's units count under its contents. */
export interface StockTotal {
  readonly type: string;
  readonly fixed: number;
  readonly rolled: number;
}

export const unitsByType = (lines: readonly StockLine[]): StockTotal[] => {
  const totals = new Map<string, { fixed: number; rolled: number }>();
  for (const { rolled, provenance } of lines) {
    const total = totals.get(rolled.type) ?? { fixed: 0, rolled: 0 };
    total[provenance] += rolled.count;
    totals.set(rolled.type, total);
  }
  return [...totals]
    .map(([type, units]) => ({ type, ...units }))
    .sort((a, b) => Number(a.type > b.type) - Number(a.type < b.type));
};

const MISSING_PIECE = 'the piece does not stand: its space is taken';

/** One hand-over's items as lines: how each fared, from the outcomes furnishing reported while it ran. */
const settled = (
  rolls: readonly Rolled[],
  fixedCount: number,
  store: FurnishOutcome['store'],
  outcomes: readonly FurnishOutcome[],
) => {
  const stocked: StockLine[] = [];
  const rejected: StockLine[] = [];
  const failed: StockLine[] = [];
  for (const [index, rolled] of rolls.entries()) {
    const outcome = outcomes.find((entry) => entry.store === store && entry.index === index);
    const line: StockLine = { rolled, provenance: index < fixedCount ? 'fixed' : 'rolled' };
    if (outcome?.placed) {
      stocked.push(line);
    } else if (outcome && store === 'loot' && line.provenance === 'rolled') {
      rejected.push(line);
    } else {
      failed.push(line);
    }
  }
  return { stocked, rejected, failed };
};

interface Furnished extends ReturnType<typeof settled> {
  piece: string | undefined;
  error: string | undefined;
}

const attempt = (furnish: () => unknown): string | undefined => {
  try {
    furnish();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

const furnishedPiece = (inventory: Inventory, spawn: FurnitureSpawn): Record<'loot' | 'surface', Furnished> => {
  const outcomes: FurnishOutcome[] = [];
  let entity: ReturnType<Inventory['furnishSpawn']>;
  const thrown = attempt(() => {
    entity = inventory.furnishSpawn(spawn, outcomes);
  });
  const corpse = inventory.registry.furniture.get(spawn.spec.type)?.corpse !== undefined;
  const error = thrown ?? (entity === undefined && !corpse ? MISSING_PIECE : undefined);
  const piece = spawn.spec.type;
  return {
    loot: { piece, ...settled(spawn.loot, spawn.fixedCount ?? 0, 'loot', outcomes), error },
    surface: { piece, ...settled(spawn.surfaceLoot ?? [], spawn.surfaceFixedCount ?? 0, 'surface', outcomes), error },
  };
};

const pointStock = (source: LootPointSource, furnished: Furnished | undefined): PointStock => {
  const { piece, stocked = [], rejected = [], failed = [] } = furnished ?? {};
  const error = furnished?.error ?? 'nothing furnishes this point';
  return {
    source,
    piece,
    stocked,
    rejected,
    failed,
    error: furnished === undefined || failed.length > 0 ? error : undefined,
  };
};

/**
 * What the game stocks at each of these points on this seed, through its own furnishing: the supply of every column the
 * points lie in is rolled as `authoredSupply` rolls it and furnished into a scratch inventory, as a column's arrival
 * furnishes the world's. A failure stops only the item's own piece or pile, so the other points still report.
 * Each point of a column is read from that one furnishing, since pieces and piles compete for the same space.
 */
export const projectStock = (
  { registry, seed, blockSize }: { registry: Registry; seed: number; blockSize: number },
  source: ColumnSource,
  points: readonly LootPointSource[],
): PointStock[] => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, seed));
  const owner: SupplyOwner = { inventory, consumed: new Set(), seed, blockSize };
  const columns = new Map<string, Column>(
    points.map(({ destination: [x, , z] }) => {
      const column: Column = [toChunk(x), toChunk(z)];
      return [column.join(','), column];
    }),
  );
  const byDestination = (pos: readonly number[]) => pos.join(',');
  const pieces = new Map<string, Record<'loot' | 'surface', Furnished>>();
  const piles = new Map<string, Furnished>();
  for (const column of ordered(columns.values())) {
    const supply = authoredSupply(owner, source, column);
    for (const spawn of supply.furniture) {
      pieces.set(byDestination(spawn.spec.pos), furnishedPiece(inventory, spawn));
    }
    for (const pile of supply.ground) {
      const outcomes: FurnishOutcome[] = [];
      const error = attempt(() => furnishPile(inventory, pile, outcomes));
      piles.set(pile.id, { piece: undefined, ...settled(pile.loot, pile.fixedCount, 'ground', outcomes), error });
    }
  }
  return points.map((point) => {
    if (point.channel === 'ground') {
      return pointStock(point, piles.get(lootSpawnPoint(point).id));
    }
    const piece = pieces.get(byDestination(point.destination));
    return pointStock(point, point.channel === 'surface' ? piece?.surface : piece?.loot);
  });
};
