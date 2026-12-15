// The loot report a review opens in its own tab: one plain object over the stock the pinned panel reads, so the tables
// and the JSON dump cannot disagree. See `docs/review-map.md`, "Stock".

import type { StockLine, StockTotal } from '@skelly/engine/world';
import type { Destination } from './siteMapInspect.ts';
import type { SiteMapModel } from './siteMapModel.ts';
import { type ActorPossibility, actorPossibilities } from './siteMapStock.ts';

/** Absent values are `null` so a report survives JSON with nothing dropped. */
export interface ReportLine {
  item: string;
  count: number;
  provenance: 'fixed' | 'rolled';
  holder: string | null;
}

export interface ReportPoint {
  channel: string;
  piece: string | null;
  /** Block coordinates of what the point stocks. */
  position: number[];
  /** False when the game would not publish the point's column: its lines are diagnostics, not stock. */
  published: boolean;
  stocked: ReportLine[];
  rejected: ReportLine[];
  failed: ReportLine[];
  error: string | null;
}

export interface ReportStock {
  /** Over the published points' stock and rejects and every point's errors. */
  totals: { stocked: StockTotal[]; rejected: StockTotal[]; failed: StockTotal[] };
  points: ReportPoint[];
  /** Set when the building's loot cannot be rolled at all. */
  error: string | null;
}

export interface ReportBuilding {
  index: number;
  template: string;
  ask: string;
  valueClass: string | null;
  /** Null where the site has no stock to read; the report's `unavailable` says why. */
  stock: ReportStock | null;
  actors: ActorPossibility[];
}

export interface StockReport {
  seed: number;
  site: string;
  unavailable: string | null;
  buildings: ReportBuilding[];
}

/** One row of the loot points table; an absent value is the empty string. */
export interface PointRow {
  outcome: string;
  channel: string;
  piece: string;
  position: string;
  item: string;
  count: number | '';
  provenance: string;
  holder: string;
}

/**
 * The rows a point shows, every line, error and an empty point alike. An unpublished column's rows show how far
 * furnishing got and are never stock, so each is named a diagnostic.
 */
export const pointRows = (point: ReportPoint): PointRow[] => {
  const outcomeOf = (kind: string) => (point.published ? kind : `diagnostic ${kind}`);
  const place = { channel: point.channel, piece: point.piece ?? 'pile', position: point.position.join(', ') };
  const lines = (kind: 'stocked' | 'rejected' | 'failed'): PointRow[] =>
    point[kind].map((line) => ({
      outcome: outcomeOf(kind),
      ...place,
      item: line.item,
      count: line.count,
      provenance: line.provenance,
      holder: line.holder ?? '',
    }));
  const rows = [
    ...lines('stocked'),
    ...lines('rejected'),
    ...lines('failed'),
    ...(point.error === null
      ? []
      : [{ outcome: outcomeOf('error'), ...place, item: point.error, count: '' as const, provenance: '', holder: '' }]),
  ];
  return rows.length === 0
    ? [{ outcome: outcomeOf('empty'), ...place, item: '', count: '', provenance: '', holder: '' }]
    : rows;
};

const reportLine = ({ rolled, provenance }: StockLine): ReportLine => ({
  item: rolled.type,
  count: rolled.count,
  provenance,
  holder: rolled.holder ?? null,
});

/** The report of the given destinations, each read through the model's cached stock. */
export const buildReport = (
  model: Pick<SiteMapModel, 'content' | 'stock' | 'inspection'>,
  destinations: readonly Destination[],
  world: { seed: number; site: string },
): StockReport => {
  const { stock, inspection } = model;
  return {
    ...world,
    unavailable: stock.kind === 'unavailable' ? stock.reason : null,
    buildings: destinations.map((destination) => {
      const building = stock.kind === 'available' ? stock.of(destination.index) : undefined;
      return {
        index: destination.index,
        template: destination.template,
        ask: destination.ask,
        valueClass: destination.valueClass ?? null,
        stock:
          building === undefined
            ? null
            : {
                totals: building.totals,
                points: building.points.map((point) => ({
                  channel: point.source.channel,
                  piece: point.piece ?? null,
                  position: [...point.source.position],
                  published: point.published,
                  stocked: point.stocked.map(reportLine),
                  rejected: point.rejected.map(reportLine),
                  failed: point.failed.map(reportLine),
                  error: point.error ?? null,
                })),
                error: building.error ?? null,
              },
        actors: inspection ? actorPossibilities(model.content.registry, inspection.actorSpawns, destination) : [],
      };
    }),
  };
};
