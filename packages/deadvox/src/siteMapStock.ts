// What the map says a destination holds: the stock the game's furnishing places at each loot point on this seed, in
// total, and the actor loot a building only makes possible. See `docs/review-map.md`, "Stock".

import type { Registry } from '@skelly/engine/content';
import {
  type LootPointSource,
  type PlacedActorSpawn,
  type PointStock,
  projectStock,
  type StockLine,
  type StockTotal,
  TEMPLATE_BLOCK_SIZE,
  unitsByType,
  wearableRecipes,
} from '@skelly/engine/world';
import type { Destination } from './siteMapInspect.ts';
import type { SiteMapModel } from './siteMapModel.ts';

/** One building's points as the game furnishes them, with item totals over each kind of outcome. */
interface BuildingStock {
  points: readonly PointStock[];
  totals: { stocked: StockTotal[]; rejected: StockTotal[]; failed: StockTotal[] };
  /** Set when the building's loot cannot be rolled at all, so no point has a projection. */
  error: string | undefined;
}

/** Whether the map can say what a site's destinations hold, and if so how to read one building's stock. */
export type SiteMapStock =
  | { kind: 'available'; of: (index: number) => BuildingStock }
  | { kind: 'unavailable'; reason: string };

export const unavailableStock = (reason: string): SiteMapStock => ({ kind: 'unavailable', reason });

/** The built site's side of the projection: what it rolls and furnishes from, and the points of one building. */
type StockedSite = Parameters<typeof projectStock>[1] & { seed: number; registry: Registry };

/** Totals over the points whose column the game publishes; an unpublished column's lines are no stock. */
const totalsOf = (points: readonly PointStock[]): BuildingStock['totals'] => {
  const published = points.filter((point) => point.published);
  return {
    stocked: unitsByType(published.flatMap(({ stocked }) => stocked)),
    rejected: unitsByType(published.flatMap(({ rejected }) => rejected)),
    failed: unitsByType(points.flatMap(({ failed }) => failed)),
  };
};

/**
 * Stock read lazily through the engine's projection, one building at a time and kept for the model's life, so a pin
 * pays for furnishing once and a seed, configuration or content change, which builds a new model, drops it.
 */
export const projectedStock = (
  site: StockedSite,
  pointsOf: (index: number) => readonly LootPointSource[],
): SiteMapStock => {
  const cache = new Map<number, BuildingStock>();
  const project = (index: number): BuildingStock => {
    try {
      const points = projectStock(
        { registry: site.registry, seed: site.seed, blockSize: TEMPLATE_BLOCK_SIZE },
        site,
        pointsOf(index),
      );
      return { points, totals: totalsOf(points), error: undefined };
    } catch (error) {
      return {
        points: [],
        totals: { stocked: [], rejected: [], failed: [] },
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };
  return {
    kind: 'available',
    of: (index) => {
      const known = cache.get(index) ?? project(index);
      cache.set(index, known);
      return known;
    },
  };
};

/** What a section says, so a reader and a test tell its kind without its wording. */
type ManifestKind = 'unavailable' | 'error' | 'stock' | 'rejected' | 'failed' | 'diagnostic' | 'point' | 'actors';

/** A titled group of lines the pinned panel shows. */
export interface ManifestSection {
  kind: ManifestKind;
  heading: string;
  lines: string[];
}

const here = (pos: readonly number[]) => pos.join(', ');

const lineText = ({ rolled, provenance }: StockLine): string =>
  `${rolled.type} ×${rolled.count} · ${provenance}${rolled.holder === undefined ? '' : ` · in ${rolled.holder}`}`;

const totalText = ({ type, fixed, rolled }: StockTotal): string =>
  `${type} ${fixed + rolled} · fixed ${fixed} · rolled ${rolled}`;

/** A point by its channel and the block coordinates of what it stocks: a surface's is the surface, not the piece's origin. */
const pointHeading = ({ source, piece }: PointStock): string =>
  `${source.channel} · ${piece ?? 'pile'} at block ${here(source.position)}`;

/** Rows as they read, an identical row once with how many stacks it stands for. */
const grouped = (rows: readonly string[]): string[] => {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row, (counts.get(row) ?? 0) + 1);
  }
  return [...counts].map(([row, count]) => (count === 1 ? row : `${row} · ${count} stacks`));
};

const pointLines = (point: PointStock): string[] => {
  const lines = grouped([
    ...point.stocked.map(lineText),
    ...point.rejected.map((line) => `rejected: ${lineText(line)}`),
    ...point.failed.map((line) => `error: ${lineText(line)}`),
  ]);
  if (point.error !== undefined) {
    lines.push(`furnishing error: ${point.error}`);
  }
  return lines.length === 0 ? ['empty'] : lines;
};

const TOTALS_NOTE =
  'Generation stock, not what a run has disturbed. Packaged stock counts its units under its contents; its holder is not counted apart.';
const DIAGNOSTIC_NOTE =
  'The game would not publish this column, so nothing in it is stock: these lines show how far furnishing got.';

const totalsSection = (kind: ManifestKind, heading: string, note: string, totals: readonly StockTotal[]) => ({
  kind,
  heading,
  lines: [note, ...(totals.length === 0 ? ['none'] : totals.map(totalText))],
});

/** The pinned panel's stock sections: totals first, then every loot point, empty ones included, by channel and place. */
const stockSections = (stock: SiteMapStock, destination: Pick<Destination, 'index'>): ManifestSection[] => {
  if (stock.kind === 'unavailable') {
    return [unavailableSection(stock)!];
  }
  const building = stock.of(destination.index);
  if (building.error !== undefined) {
    return [
      { kind: 'error', heading: 'Stock error', lines: [`Rolling this building's loot failed: ${building.error}`] },
    ];
  }
  const { stocked, rejected, failed } = building.totals;
  const unpublished = building.points.filter(({ published }) => !published);
  return [
    totalsSection('stock', 'Stock on this seed', TOTALS_NOTE, stocked),
    ...(rejected.length === 0
      ? []
      : [
          totalsSection(
            'rejected',
            'Rejected rolls, not stock',
            'Optional rolls furnishing found no room for.',
            rejected,
          ),
        ]),
    ...(failed.length === 0
      ? []
      : [
          totalsSection(
            'failed',
            'Furnishing errors',
            'Required stock that fits nowhere, or never reached after an error.',
            failed,
          ),
        ]),
    ...(unpublished.length === 0
      ? []
      : [{ kind: 'diagnostic' as const, heading: 'Column not published', lines: [DIAGNOSTIC_NOTE] }]),
    ...building.points.map((point) => ({
      kind: 'point' as const,
      heading: pointHeading(point),
      lines: point.published ? pointLines(point) : ['diagnostic, not stock', ...pointLines(point)],
    })),
  ];
};

/** Why a site's destinations show no stock, apart from a destination that holds nothing. */
const unavailableSection = (stock: SiteMapStock): ManifestSection | undefined =>
  stock.kind === 'unavailable'
    ? { kind: 'unavailable', heading: 'Stock unavailable', lines: [stock.reason] }
    : undefined;

/** The sections of a site that stocks nothing, shown with no destination pinned, since a refused site has none to pin. */
export const unavailableSections = (stock: SiteMapStock): ManifestSection[] => {
  const section = unavailableSection(stock);
  return section === undefined ? [] : [section];
};

/** What one outfit puts on an actor and what it may carry in its hands and pockets. */
interface OutfitPossibility {
  outfit: string;
  percent: number;
  wears: string[];
  carries: string[];
}

/** What one kind of actor standing at a building could carry and drop; none of it is promised stock. */
export interface ActorPossibility {
  type: string;
  count: number;
  mix: { name: string; outfits: OutfitPossibility[] } | null;
  deathDrop: string | null;
}

const outfitPossibility = (
  registry: Registry,
  { outfit, weight }: { outfit: string; weight: number },
  total: number,
  wearSlots: readonly string[],
): OutfitPossibility => {
  const { worn, carried } = registry.actorOutfits.get(outfit) ?? {};
  const carries =
    carried === undefined || carried.kind === 'empty'
      ? []
      : [
          ...(carried.kind === 'fixed' ? carried.items.map(({ item }) => item) : []),
          ...(carried.table === undefined ? [] : [`table ${carried.table}`]),
        ];
  return {
    outfit,
    percent: Math.round((100 * weight) / total),
    wears: wearableRecipes({ worn }, wearSlots).map(([, { item }]) => item),
    carries,
  };
};

/**
 * What the actors a building's markers stand up could carry and drop, identical spawns grouped. Their gear is drawn at
 * spawn from the run's seed and the actor's runtime id, and a death drop from the simulation's own stream, so a site
 * cannot say which items they will hold: these are possibilities, apart from the stock.
 */
export const actorPossibilities = (
  registry: Registry,
  spawns: readonly PlacedActorSpawn[],
  destination: Pick<Destination, 'index'>,
): ActorPossibility[] => {
  const groups = new Map<string, { type: string; mix: string | undefined; count: number }>();
  for (const { spawn, building } of spawns) {
    if (building !== destination.index) {
      continue;
    }
    const key = JSON.stringify([spawn.type, spawn.outfitMix]);
    const group = groups.get(key) ?? { type: spawn.type, mix: spawn.outfitMix, count: 0 };
    group.count += 1;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ type, mix, count }) => {
    const entries = mix === undefined ? [] : (registry.outfitMixes.get(mix)?.entries ?? []);
    const total = entries.reduce((sum, { weight }) => sum + weight, 0);
    const wearSlots = registry.actors.get(type)?.wearSlots ?? [];
    return {
      type,
      count,
      mix:
        mix === undefined
          ? null
          : { name: mix, outfits: entries.map((entry) => outfitPossibility(registry, entry, total, wearSlots)) },
      deathDrop: registry.actors.get(type)?.loot ?? null,
    };
  });
};

const listOrNothing = (items: readonly string[]) => items.join(', ') || 'nothing';

const actorLines = ({ type, count, mix, deathDrop }: ActorPossibility): string[] => [
  `${type} ×${count}`,
  ...(mix === null
    ? []
    : [
        `outfit mix ${mix.name}: ${mix.outfits.map(({ outfit, percent }) => `${outfit} ${percent}%`).join(', ')}`,
        ...mix.outfits.map(
          ({ outfit, wears, carries }) =>
            `  ${outfit} wears ${listOrNothing(wears)}; carries ${listOrNothing(carries)}`,
        ),
      ]),
  deathDrop === null ? 'death drop: none' : `death drop: table ${deathDrop}`,
];

const actorSection = (
  registry: Registry,
  spawns: readonly PlacedActorSpawn[],
  destination: Pick<Destination, 'index'>,
): ManifestSection | undefined => {
  const possibilities = actorPossibilities(registry, spawns, destination);
  return possibilities.length === 0
    ? undefined
    : { kind: 'actors', heading: 'Actor loot, possible only', lines: possibilities.flatMap(actorLines) };
};

/** Every section the pinned panel shows for a destination. */
export const manifestSections = (
  model: Pick<SiteMapModel, 'content' | 'stock' | 'inspection'>,
  destination: Pick<Destination, 'index'>,
): ManifestSection[] => {
  const actors = model.inspection && actorSection(model.content.registry, model.inspection.actorSpawns, destination);
  return [...stockSections(model.stock, destination), ...(actors ? [actors] : [])];
};
