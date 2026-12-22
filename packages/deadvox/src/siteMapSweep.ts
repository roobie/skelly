// What a seed sweep reads of each seed's site, and how it sums the seeds into one summary. The record is read from
// the functions the map itself draws with, so a sweep never counts a seed differently from the map; why the sectors,
// the outlier rules and the worker: `docs/review-map.md`, "Summary across seeds".

import { promisedJoin } from '@skelly/engine/world';
import { sampleCover } from './siteMapCoverShare.ts';
import {
  COMPASS_POINTS,
  type CompassPoint,
  compassPoint,
  destinations,
  type RowShortfall,
  rowShortfall,
} from './siteMapInspect.ts';
import type { SiteMapSite } from './siteMapModel.ts';

type CoverSample = ReturnType<typeof sampleCover>;

/** One seed's outcome as plain data, so it crosses from a worker to the page. */
export interface SweepRecord {
  seed: number;
  cover?: CoverSample;
  /** Set when the game refuses the site: the place ask that did not fit. */
  refused?: { ask: string };
  /** The compound asks the seed did not draw, which were never asked for on it. */
  absent: string[];
  /** Set when building the site failed for any reason but a refusal: the message the map would show. */
  error?: string;
  destinations: {
    group: string;
    child?: { id: string; label: string };
    pool: string | undefined;
    distance: number;
    bearing: number;
  }[];
  /** Each fill row's counts, with where its missing buildings went. */
  rows: ({ ask: string; pool: string; asked: number; placed: number } & RowShortfall)[];
  /** Each relief row's forms or bodies asked for and drawn. */
  relief: { row: string; asked: number; drawn: number }[];
  /**
   * Each road a roads ask could not join to the network, by its class, the kind of join it came from, and target, with
   * why.
   */
  unjoined: { road: string; kind: 'through' | 'ask' | 'fill'; target: string; reason: string }[];
  /** Milliseconds the seed's site took to build or fail, composition included; absent when it was not timed. */
  buildRealMs?: number;
}

/** One seed's record from building its site; a refusal is a record, and so is any other failure. */
export const sweepSeed = (seed: number, build: () => SiteMapSite): SweepRecord => {
  let site: SiteMapSite;
  const started = performance.now();
  try {
    site = build();
  } catch (error) {
    return {
      seed,
      error: error instanceof Error ? error.message : String(error),
      destinations: [],
      absent: [],
      rows: [],
      relief: [],
      unjoined: [],
      buildRealMs: performance.now() - started,
    };
  }
  return siteRecord(seed, site, performance.now() - started);
};

/** One seed's record from a site already built, as the map shows the seed it opened on; `buildRealMs` stays absent when the build was not timed. */
export const siteRecord = (seed: number, site: SiteMapSite, buildRealMs?: number): SweepRecord => {
  const rows = (site.composition?.fills ?? []).flatMap(({ ask, rows: fillRows }) =>
    fillRows.map((row) => ({ ask, pool: row.pool, asked: row.asked, placed: row.placed, ...rowShortfall(row) })),
  );
  return {
    seed,
    ...(site.refusal ? { refused: { ask: site.refusal.ask } } : {}),
    absent: [...(site.composition?.absent ?? [])],
    ...(site.inspection?.cover && { cover: sampleCover(site.inspection.cover) }),
    destinations: destinations(site).flatMap(({ group, pool, origin, ask, fromStart }) => {
      if (!fromStart) {
        return [];
      }
      const child = origin?.role === 'compound' ? { child: { id: origin.child, label: ask } } : {};
      return [{ group, pool, ...child, distance: fromStart.distance, bearing: fromStart.bearing }];
    }),
    rows,
    relief: (site.composition?.relief ?? []).map(({ row, asked, drawn }) => ({ row, asked, drawn })),
    unjoined: (site.composition?.roads ?? []).flatMap(({ road, joins }) =>
      joins.flatMap(({ kind, target, outcome, reason }) =>
        outcome === 'unjoined' ? [{ road, kind, target, reason: reason ?? '' }] : [],
      ),
    ),
    ...(buildRealMs === undefined ? {} : { buildRealMs }),
  };
};

type KeyKind = 'every' | 'place' | 'class';

type SweepOutlierReason =
  | 'refused'
  | 'crowded'
  | 'short'
  | 'near'
  | 'far'
  | 'gap'
  | 'error'
  | 'disconnected'
  | 'relief'
  | 'road';

export interface SweepOutlier {
  seed: number;
  reason: SweepOutlierReason;
  /** What made it one: the empty sectors of a gap, the distance of a near or far seed, an error's message. */
  detail?: string;
}

/** Nearest-rank quantiles, exact on the small sweeps a review runs. */
interface SweepDistances {
  count: number;
  min: number;
  p10: number;
  median: number;
  p90: number;
  max: number;
}

interface SweepSector {
  point: CompassPoint;
  /** The share of built seeds with at least one destination in the sector. */
  coverage: number;
  meanPerSeed: number;
  medianDistance: number | undefined;
}

/** One summary row: a place or compound, a compound building, a fill class or every destination. */
export interface SweepKey {
  kind: KeyKind;
  label: string;
  /** A fill class's pool, which its legend swatch is keyed by. */
  pool: string | undefined;
  asked: number;
  placed: number;
  distances: SweepDistances | undefined;
  sectors: SweepSector[];
  crowdedCells: number;
  crowdedSeeds: number;
  shortSeeds: number;
  refusedSeeds: number;
  /** Built seeds that did not draw the key's compound; its counts, sectors and outliers leave them out. */
  absentSeeds: number;
  /** In seed order. */
  outliers: SweepOutlier[];
}

export interface SweepSummary {
  cover: ({ seed: number } & CoverSample)[];
  /** Seeds summed, built or not. */
  seeds: number;
  /** Seeds whose site was built; only these enter the rates, distances and sectors. */
  built: number;
  refused: number[];
  errored: number[];
  /** Built seeds whose network left a named ask, or the through road, unjoined: a failure of the site's design. */
  disconnected: number[];
  /** The median and slowest build of the timed seeds, whatever their outcome; absent when none was timed. */
  buildRealMs: { median: number; max: number } | undefined;
  /** First seen order, with every destination first and each compound's buildings under it. */
  keys: SweepKey[];
}

type Destination = SweepRecord['destinations'][number];
type Row = SweepRecord['rows'][number];

/** How one key reads a seed's record. */
interface KeyReader {
  kind: KeyKind;
  label: string;
  pool: string | undefined;
  /** Which destinations contribute distances and directions to this row. */
  matches: (destination: Destination) => boolean;
  rows: (record: SweepRecord) => Row[];
  /** What the key asked for and placed on one built seed. */
  counts: (record: SweepRecord) => { asked: number; placed: number };
  refusedBy: (record: SweepRecord) => boolean;
  /** The seed did not draw the key's compound, so nothing of it was asked for or is missing. */
  absentFrom: (record: SweepRecord) => boolean;
}

/** The value at rank ⌈p·n⌉ of the sorted values. */
const nearestRank = (sorted: readonly number[], p: number): number =>
  sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;

const distancesOf = (values: readonly number[]): SweepDistances | undefined => {
  if (values.length === 0) {
    return undefined;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: sorted[0]!,
    p10: nearestRank(sorted, 0.1),
    median: nearestRank(sorted, 0.5),
    p90: nearestRank(sorted, 0.9),
    max: sorted.at(-1)!,
  };
};

/**
 * Quartiles mean nothing on fewer seeds than this, so no fence is drawn below it; nor does a share of so few seeds say
 * what most seeds have, so no gap is flagged either.
 */
const LEAST_SEEDS = 4;

/** Tukey's fences over the values: an outlier cannot widen its own fence as it widens a standard deviation. */
const fences = (values: readonly number[]): { low: number; high: number } | undefined => {
  if (values.length < LEAST_SEEDS) {
    return undefined;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const q1 = nearestRank(sorted, 0.25);
  const q3 = nearestRank(sorted, 0.75);
  return { low: q1 - 1.5 * (q3 - q1), high: q3 + 1.5 * (q3 - q1) };
};

/** A sector most seeds fill: a seed without it there lacks a direction the others have. */
const GAP_COVERAGE = 0.5;

const metres = (value: number) => `${Math.round(value)} m`;

const sectorsOf = (built: readonly SweepRecord[], reader: KeyReader): SweepSector[] =>
  COMPASS_POINTS.map((point) => {
    const perSeed = built.map((record) =>
      record.destinations.filter(
        (destination) => reader.matches(destination) && compassPoint(destination.bearing) === point,
      ),
    );
    const all = perSeed.flat();
    return {
      point,
      coverage: built.length === 0 ? 0 : perSeed.filter((list) => list.length > 0).length / built.length,
      meanPerSeed: built.length === 0 ? 0 : all.length / built.length,
      medianDistance: distancesOf(all.map(({ distance }) => distance))?.median,
    };
  });

/** Near and far seeds by the nearest destination of the key, the trip a player takes, against the sweep's fences. */
const distanceOutliers = (built: readonly SweepRecord[], reader: KeyReader): SweepOutlier[] => {
  const nearest = built.flatMap((record) => {
    const own = record.destinations.filter(reader.matches).map(({ distance }) => distance);
    return own.length > 0 ? [{ seed: record.seed, distance: Math.min(...own) }] : [];
  });
  const fence = fences(nearest.map(({ distance }) => distance));
  if (!fence) {
    return [];
  }
  return nearest.flatMap(({ seed, distance }): SweepOutlier[] => {
    if (distance < fence.low) {
      return [{ seed, reason: 'near', detail: metres(distance) }];
    }
    return distance > fence.high ? [{ seed, reason: 'far', detail: metres(distance) }] : [];
  });
};

const gapOutliers = (built: readonly SweepRecord[], reader: KeyReader, sectors: readonly SweepSector[]) => {
  if (built.length < LEAST_SEEDS) {
    return [];
  }
  const usual = sectors.filter(({ coverage }) => coverage >= GAP_COVERAGE).map(({ point }) => point);
  return built.flatMap((record): SweepOutlier[] => {
    const held = new Set(record.destinations.filter(reader.matches).map(({ bearing }) => compassPoint(bearing)));
    const empty = usual.filter((point) => !held.has(point));
    return empty.length > 0 ? [{ seed: record.seed, reason: 'gap', detail: empty.join(', ') }] : [];
  });
};

/**
 * A row is short where it missed buildings for want of a cell or a draw; a crowded building is counted apart, since it
 * had both and found no room.
 */
const shortOf = ({ unclaimed, undrawn }: Row) => unclaimed + undrawn;

const failureOutliers = (records: readonly SweepRecord[], reader: KeyReader): SweepOutlier[] =>
  records.flatMap((record): SweepOutlier[] => {
    if (reader.refusedBy(record)) {
      return [{ seed: record.seed, reason: 'refused' }];
    }
    const rows = reader.rows(record);
    const total = (read: (row: Row) => number) => rows.reduce((sum, row) => sum + read(row), 0);
    const crowded = total(({ crowded: cells }) => cells);
    const causes = [
      ['unclaimed', total(({ unclaimed }) => unclaimed)],
      ['undrawn', total(({ undrawn }) => undrawn)],
    ] as const;
    const detail = causes.flatMap(([cause, cells]) => (cells > 0 ? [`${cells} ${cause}`] : [])).join(', ');
    return [
      ...(crowded > 0 ? [{ seed: record.seed, reason: 'crowded' as const, detail: `${crowded} cells` }] : []),
      ...(total(shortOf) > 0 ? [{ seed: record.seed, reason: 'short' as const, detail }] : []),
    ];
  });

const summed = (records: readonly SweepRecord[], read: (record: SweepRecord) => number) =>
  records.reduce((sum, record) => sum + read(record), 0);

const keySummary = (
  records: readonly SweepRecord[],
  everyBuilt: readonly SweepRecord[],
  reader: KeyReader,
  extra: readonly SweepOutlier[],
): SweepKey => {
  const built = everyBuilt.filter((record) => !reader.absentFrom(record));
  const sectors = sectorsOf(built, reader);
  const rowsOf = (record: SweepRecord) => reader.rows(record);
  return {
    kind: reader.kind,
    label: reader.label,
    pool: reader.pool,
    asked: summed(built, (record) => reader.counts(record).asked),
    placed: summed(built, (record) => reader.counts(record).placed),
    distances: distancesOf(
      built.flatMap((record) => record.destinations.filter(reader.matches).map(({ distance }) => distance)),
    ),
    sectors,
    crowdedCells: summed(built, (record) => rowsOf(record).reduce((sum, row) => sum + row.crowded, 0)),
    crowdedSeeds: built.filter((record) => rowsOf(record).some(({ crowded }) => crowded > 0)).length,
    shortSeeds: built.filter((record) => rowsOf(record).some((row) => shortOf(row) > 0)).length,
    refusedSeeds: records.filter(reader.refusedBy).length,
    absentSeeds: everyBuilt.length - built.length,
    outliers: [
      ...failureOutliers(records, reader),
      ...distanceOutliers(built, reader),
      ...gapOutliers(built, reader, sectors),
      ...extra,
    ].sort((a, b) => a.seed - b.seed),
  };
};

const placeReader = (ask: string, child?: Destination['child']): KeyReader => {
  const matches = (destination: Destination) =>
    destination.group === ask && destination.pool === undefined && (!child || destination.child?.id === child.id);
  return {
    kind: 'place',
    label: child?.label ?? ask,
    pool: undefined,
    matches,
    rows: () => [],
    counts: (record) => ({
      asked: record.absent.includes(ask) ? 0 : 1,
      placed: record.destinations.some(matches) ? 1 : 0,
    }),
    refusedBy: (record) => !child && record.refused?.ask === ask,
    absentFrom: (record) => record.absent.includes(ask),
  };
};

/** A fill class's reader: its rows' counts, summed, over the cells they claimed; held and open cells are no asks. */
const classReader = (ask: string, pool: string): KeyReader => {
  const rows = (record: SweepRecord) => record.rows.filter((row) => row.ask === ask && row.pool === pool);
  return {
    kind: 'class',
    label: `${ask} · ${pool}`,
    pool,
    matches: (destination) => destination.group === ask && destination.pool === pool,
    rows,
    counts: (record) => ({
      asked: rows(record).reduce((sum, row) => sum + row.asked, 0),
      placed: rows(record).reduce((sum, row) => sum + row.placed, 0),
    }),
    refusedBy: () => false,
    absentFrom: () => false,
  };
};

/** Keep children with their ask even when a refusal shows the parent before its first built seed. */
const readersOf = (records: readonly SweepRecord[]) => {
  const readers = new Map<string, { reader: KeyReader; children: Map<string, KeyReader> }>();
  const add = (id: string, reader: () => KeyReader) => {
    if (!readers.has(id)) {
      readers.set(id, { reader: reader(), children: new Map() });
    }
    return readers.get(id)!.children;
  };
  for (const record of records) {
    for (const { group, pool, child } of record.destinations) {
      if (pool === undefined) {
        const children = add(`place:${group}`, () => placeReader(group));
        if (child && !children.has(child.id)) {
          children.set(child.id, placeReader(group, child));
        }
      } else {
        add(`class:${group}:${pool}`, () => classReader(group, pool));
      }
    }
    for (const { ask, pool } of record.rows) {
      add(`class:${ask}:${pool}`, () => classReader(ask, pool));
    }
    for (const ask of record.absent) {
      add(`place:${ask}`, () => placeReader(ask));
    }
    if (record.refused) {
      const { ask } = record.refused;
      add(`place:${ask}`, () => placeReader(ask));
    }
  }
  return [...readers.values()];
};

/**
 * A built seed's roads left unjoined: a promised join off the network is a failure of the site's design, any other an
 * outlier; see `packages/engine/src/core/composeLayout.ts`, `promisedJoin`.
 */
const roadOutliers = ({ seed, unjoined }: SweepRecord): SweepOutlier[] => {
  const named = (promised: boolean) => unjoined.filter(({ kind }) => promisedJoin(kind) === promised);
  const outlier = (reason: 'disconnected' | 'road', roads: SweepRecord['unjoined']): SweepOutlier[] =>
    roads.length > 0
      ? [
          {
            seed,
            reason,
            detail: roads.map(({ road, target, reason: why }) => `${road} to ${target} (${why})`).join(', '),
          },
        ]
      : [];
  return [...outlier('disconnected', named(true)), ...outlier('road', named(false))];
};

/**
 * Sums the records into one summary. Records are taken in seed order whatever order they arrive in, since a worker
 * pool returns seeds as they finish.
 */
export const sweepSummary = (unordered: readonly SweepRecord[]): SweepSummary => {
  const records = [...unordered].sort((a, b) => a.seed - b.seed);
  const built = records.filter(({ refused, error }) => !(refused || error !== undefined));
  const readers = readersOf(records);
  const keys = readers.flatMap(({ reader, children }) =>
    [reader, ...children.values()].map((key) => keySummary(records, built, key, [])),
  );
  const every: KeyReader = {
    kind: 'every',
    label: 'All destinations',
    pool: undefined,
    matches: () => true,
    rows: () => [],
    counts: (record) =>
      readers.reduce(
        (sum, { reader }) => {
          const { asked, placed } = reader.counts(record);
          return { asked: sum.asked + asked, placed: sum.placed + placed };
        },
        { asked: 0, placed: 0 },
      ),
    refusedBy: () => false,
    absentFrom: () => false,
  };
  const errors = records.flatMap(({ seed, error }): SweepOutlier[] =>
    error === undefined ? [] : [{ seed, reason: 'error', detail: error }],
  );
  // Relief shapes the land and no destination depends on it, so a row left short flags the seed on the every-row.
  const relief = built.flatMap(({ seed, relief: rows }): SweepOutlier[] => {
    const short = rows.filter(({ asked, drawn }) => drawn < asked);
    return short.length > 0
      ? [
          {
            seed,
            reason: 'relief',
            detail: short.map(({ row, asked, drawn }) => `${row} ${drawn} of ${asked}`).join(', '),
          },
        ]
      : [];
  });
  const roads = built.flatMap(roadOutliers);
  const timed = records
    .flatMap(({ buildRealMs }) => (buildRealMs === undefined ? [] : [buildRealMs]))
    .sort((a, b) => a - b);
  return {
    seeds: records.length,
    built: built.length,
    cover: built.flatMap(({ seed, cover }) => (cover ? [{ seed, ...cover }] : [])),
    refused: records.filter(({ refused }) => refused).map(({ seed }) => seed),
    errored: records.filter(({ error }) => error !== undefined).map(({ seed }) => seed),
    disconnected: [...new Set(roads.flatMap(({ seed, reason }) => (reason === 'disconnected' ? [seed] : [])))],
    buildRealMs: timed.length > 0 ? { median: nearestRank(timed, 0.5), max: timed.at(-1)! } : undefined,
    keys: [keySummary(records, built, every, [...errors, ...relief, ...roads]), ...keys],
  };
};
