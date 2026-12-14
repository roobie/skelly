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

const totalsOf = (points: readonly PointStock[]): BuildingStock['totals'] => ({
  stocked: unitsByType(points.flatMap(({ stocked }) => stocked)),
  rejected: unitsByType(points.flatMap(({ rejected }) => rejected)),
  failed: unitsByType(points.flatMap(({ failed }) => failed)),
});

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

/** A titled group of lines the pinned panel shows. */
export interface ManifestSection {
  heading: string;
  lines: string[];
}

const here = (pos: readonly number[]) => pos.join(', ');

const lineText = ({ rolled, provenance }: StockLine): string =>
  `${rolled.type} ×${rolled.count} · ${provenance}${rolled.holder === undefined ? '' : ` · in ${rolled.holder}`}`;

const totalText = ({ type, fixed, rolled }: StockTotal): string =>
  `${type} ${fixed + rolled} · fixed ${fixed} · rolled ${rolled}`;

const pointHeading = ({ source, piece }: PointStock): string =>
  `${source.channel} · ${piece ?? 'pile'} at ${here(source.destination)}`;

const pointLines = (point: PointStock): string[] => {
  const lines = [
    ...point.stocked.map(lineText),
    ...point.rejected.map((line) => `rejected: ${lineText(line)}`),
    ...point.failed.map((line) => `error: ${lineText(line)}`),
  ];
  if (point.error !== undefined) {
    lines.push(`furnishing error: ${point.error}`);
  }
  return lines.length === 0 ? ['empty'] : lines;
};

const TOTALS_NOTE =
  'Generation stock, not what a run has disturbed. Packaged stock counts its units under its contents; its holder is not counted apart.';

/** The pinned panel's stock sections: totals first, then every loot point, empty ones included, by channel and place. */
const stockSections = (stock: SiteMapStock, destination: Pick<Destination, 'index'>): ManifestSection[] => {
  if (stock.kind === 'unavailable') {
    return [{ heading: 'Stock unavailable', lines: [stock.reason] }];
  }
  const building = stock.of(destination.index);
  if (building.error !== undefined) {
    return [{ heading: 'Stock error', lines: [`Rolling this building's loot failed: ${building.error}`] }];
  }
  const { stocked, rejected, failed } = building.totals;
  return [
    {
      heading: 'Stock on this seed',
      lines: [TOTALS_NOTE, ...(stocked.length === 0 ? ['No stock'] : stocked.map(totalText))],
    },
    ...(rejected.length === 0
      ? []
      : [
          {
            heading: 'Rejected rolls, not stock',
            lines: ['Optional rolls furnishing found no room for.', ...rejected.map(totalText)],
          },
        ]),
    ...(failed.length === 0
      ? []
      : [
          {
            heading: 'Furnishing errors',
            lines: ['Required stock that fits nowhere, or never reached after an error.', ...failed.map(totalText)],
          },
        ]),
    ...(building.points.length === 0
      ? [{ heading: 'Loot points', lines: ['No loot points'] }]
      : building.points.map((point) => ({ heading: pointHeading(point), lines: pointLines(point) }))),
  ];
};

/** What an outfit puts on an actor and what it may carry in its hands and pockets. */
const outfitLine = (registry: Registry, outfit: string): string => {
  const { worn = {}, carried } = registry.actorOutfits.get(outfit) ?? {};
  const wears = Object.values(worn).map(({ item }) => item);
  const carries =
    carried === undefined || carried.kind === 'empty'
      ? []
      : [
          ...(carried.kind === 'fixed' ? carried.items.map(({ item }) => item) : []),
          ...(carried.table === undefined ? [] : [`table ${carried.table}`]),
        ];
  return `  ${outfit} wears ${wears.join(', ') || 'nothing'}; carries ${carries.join(', ') || 'nothing'}`;
};

/** What one kind of actor standing at a building could carry or drop; none of it is promised stock. */
const actorLines = (registry: Registry, type: string, mix: string | undefined, count: number): string[] => {
  const lines = [`${type} ×${count}`];
  if (mix !== undefined) {
    const entries = registry.outfitMixes.get(mix)?.entries ?? [];
    const total = entries.reduce((sum, { weight }) => sum + weight, 0);
    lines.push(
      `outfit mix ${mix}: ${entries.map(({ outfit, weight }) => `${outfit} ${Math.round((100 * weight) / total)}%`).join(', ')}`,
    );
    lines.push(...entries.map(({ outfit }) => outfitLine(registry, outfit)));
  }
  const death = registry.actors.get(type)?.loot;
  lines.push(death === undefined ? 'death drop: none' : `death drop: table ${death}`);
  return lines;
};

/**
 * What the actors a building's markers stand up could carry and drop. Their gear is drawn at spawn from the run's seed
 * and the actor's runtime id, and a death drop from the simulation's own stream, so a site cannot say which items they
 * will hold: these are possibilities, apart from the stock.
 */
const actorSection = (
  registry: Registry,
  spawns: readonly PlacedActorSpawn[],
  destination: Pick<Destination, 'index'>,
): ManifestSection | undefined => {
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
  if (groups.size === 0) {
    return undefined;
  }
  return {
    heading: 'Actor loot, possible only',
    lines: [...groups.values()].flatMap(({ type, mix, count }) => actorLines(registry, type, mix, count)),
  };
};

/** Every section the pinned panel shows for a destination. */
export const manifestSections = (
  model: Pick<SiteMapModel, 'content' | 'stock' | 'inspection'>,
  destination: Pick<Destination, 'index'>,
): ManifestSection[] => {
  const actors = model.inspection && actorSection(model.content.registry, model.inspection.actorSpawns, destination);
  return [...stockSections(model.stock, destination), ...(actors ? [actors] : [])];
};
