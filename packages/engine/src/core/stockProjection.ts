import { BlockEntities } from './blockEntities.ts';
import { type Column, createColumnSupply, type FurnishObserver, ordered } from './columnSupply.ts';
import type { Registry } from './content.ts';
import { toChunk } from './coords.ts';
import { type FurnishOutcome, Inventory } from './inventory.ts';
import { type LootPointSource, lootSpawnPoint, type Rolled } from './loot.ts';
import { type ColumnSource, type FurnitureSpawn, placementLootContext } from './site.ts';
import { type Placement, placedPieces } from './templates.ts';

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
  /** False when the point's column fails validation and so publishes nothing: its lines are diagnostics, not stock. */
  readonly published: boolean;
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
const NOTHING_FURNISHES = 'nothing furnishes this point';

/** One hand-over's items as lines: how each fared, from the outcomes furnishing reported while it ran. */
const settled = (
  rolls: readonly Rolled[],
  fixedCount: number,
  store: FurnishOutcome['store'],
  outcomes: readonly FurnishOutcome[],
) => {
  const placedAt = new Map(
    outcomes.filter((entry) => entry.store === store).map(({ index, placed }) => [index, placed] as const),
  );
  const stocked: StockLine[] = [];
  const rejected: StockLine[] = [];
  const failed: StockLine[] = [];
  for (const [index, rolled] of rolls.entries()) {
    const placed = placedAt.get(index);
    const line: StockLine = { rolled, provenance: index < fixedCount ? 'fixed' : 'rolled' };
    if (placed) {
      stocked.push(line);
    } else if (placed === false && store === 'loot' && line.provenance === 'rolled') {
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
  /** False once the column's validation threw: nothing of the column is published, so these lines are diagnostics. */
  published: boolean;
}

/** What an authored corpse wears: items furnishing creates itself, so they are fixed stock apart from its rolls. */
const corpseWear = (registry: Registry, type: string): StockLine[] =>
  (registry.furniture.get(type)?.corpse?.worn ?? []).map((worn) => ({
    rolled: { type: worn, count: 1, condition: 1 },
    provenance: 'fixed',
  }));

const pieceOf = (registry: Registry, spawn: FurnitureSpawn, outcomes: readonly FurnishOutcome[], standing: boolean) => {
  const corpse = registry.furniture.get(spawn.spec.type)?.corpse !== undefined;
  const piece = spawn.spec.type;
  const error = standing || corpse ? undefined : MISSING_PIECE;
  const loot = settled(spawn.loot, spawn.fixedCount ?? 0, 'loot', outcomes);
  const surface = settled(spawn.surfaceLoot ?? [], spawn.surfaceFixedCount ?? 0, 'surface', outcomes);
  return {
    loot: {
      piece,
      ...loot,
      stocked: [...(corpse ? corpseWear(registry, piece) : []), ...loot.stocked],
      error,
      published: true,
    },
    surface: { piece, ...surface, error, published: true },
  };
};

const pointStock = (source: LootPointSource, furnished: Furnished | undefined): PointStock => {
  const { piece, stocked = [], rejected = [], failed = [], published = true } = furnished ?? {};
  return {
    source,
    piece,
    published,
    stocked,
    rejected,
    failed,
    error:
      furnished === undefined
        ? NOTHING_FURNISHES
        : (furnished.error ?? (failed.length > 0 ? 'required stock was not placed' : undefined)),
  };
};

/**
 * A building's loot points with a point for each authored corpse that has none. The game's loot points follow
 * containers, and a corpse need not have one, yet furnishing dresses it all the same, so the map names the piece by a
 * point that rolls nothing. Only the map reads it: the game's own points are untouched.
 */
export const withCorpseStock = (
  registry: Registry,
  site: string,
  placement: Placement,
  points: readonly LootPointSource[],
): LootPointSource[] => [
  ...points,
  ...placedPieces(placement).flatMap((piece, index): LootPointSource[] => {
    const def = registry.furniture.get(piece.furniture);
    const standsAlready = points.some(
      ({ channel, destination }) => channel === 'container' && posKey(destination) === posKey(piece.pos),
    );
    if (def?.corpse === undefined || def.container !== undefined || standsAlready) {
      return [];
    }
    return [
      {
        site,
        building: JSON.stringify([placement.origin, placement.turn]),
        anchor: placement.template.pieces[index]!.pos,
        channel: 'container',
        position: piece.pos,
        destination: piece.pos,
        context: placementLootContext(placement),
        supply: { kind: 'empty' },
        required: false,
      },
    ];
  }),
];

const columnOf = ([x, , z]: readonly number[]): Column => [toChunk(x!), toChunk(z!)];
const keyOf = (column: Column) => column.join(',');
const posKey = (pos: readonly number[]) => pos.join(',');

interface Furnishing {
  pieces: Map<string, Record<'loot' | 'surface', Furnished>>;
  piles: Map<string, Furnished>;
  /** Why a column did not publish, by column. */
  failures: Map<string, string>;
}

/** Arrives one column in the game's own program and records what each of its pieces and piles came to. */
const arriveColumn = (
  {
    registry,
    supply,
    source,
    into,
  }: { registry: Registry; supply: ReturnType<typeof createColumnSupply>; source: ColumnSource; into: Furnishing },
  column: Column,
): void => {
  const arrived: Furnished[] = [];
  const observer: FurnishObserver = {
    piece: (spawn, outcomes, entity) => {
      const furnished = pieceOf(registry, spawn, outcomes, entity !== undefined);
      into.pieces.set(posKey(spawn.spec.pos), furnished);
      arrived.push(furnished.loot, furnished.surface);
    },
    pile: (pile, outcomes) => {
      const furnished = {
        piece: undefined,
        ...settled(pile.loot, pile.fixedCount, 'ground', outcomes),
        error: undefined,
        published: true,
      };
      into.piles.set(pile.id, furnished);
      arrived.push(furnished);
    },
  };
  try {
    supply.arrive(column[0], column[1], source, observer);
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    into.failures.set(keyOf(column), message);
    for (const furnished of arrived) {
      furnished.published = false;
      furnished.error = message;
    }
  }
};

/**
 * What the game stocks at each of these points on this seed. Each column is furnished by the program the game's
 * arrival runs, `createColumnSupply`'s `arrive`, into a scratch inventory, so a column publishes whole or not at all:
 * when its validation throws, every point of the column is `published: false`, its lines are how far furnishing got
 * and are no stock, and `error` is the column's failure, whichever building caused it. Pieces and piles of a column
 * share space, so each point is read from its column's one furnishing.
 */
export const projectStock = (
  { registry, seed, blockSize }: { registry: Registry; seed: number; blockSize: number },
  source: ColumnSource,
  points: readonly LootPointSource[],
): PointStock[] => {
  const supply = createColumnSupply({
    inventory: new Inventory(registry, undefined, new BlockEntities(registry, seed)),
    consumed: new Set(),
    seed,
    blockSize,
    kind: 'inventory',
  });
  const columns = new Map(points.map((point) => [keyOf(columnOf(point.destination)), columnOf(point.destination)]));
  const into: Furnishing = { pieces: new Map(), piles: new Map(), failures: new Map() };
  for (const column of ordered(columns.values())) {
    arriveColumn({ registry, supply, source, into }, column);
  }
  return points.map((point) => {
    const furnished =
      point.channel === 'ground'
        ? into.piles.get(lootSpawnPoint(point).id)
        : into.pieces.get(posKey(point.destination))?.[point.channel === 'surface' ? 'surface' : 'loot'];
    const failure = into.failures.get(keyOf(columnOf(point.destination)));
    return furnished === undefined && failure !== undefined
      ? { ...pointStock(point, undefined), published: false, error: failure }
      : pointStock(point, furnished);
  });
};
