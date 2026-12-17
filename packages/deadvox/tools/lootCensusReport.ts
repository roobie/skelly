// The loot census's tallies and Markdown, kept apart from site generation so they can be tested on plain rows.
// What the census answers and how to run it: `docs/loot-census.md`.
import { compareCodeUnits } from '@skelly/engine/packs';

/** One rolled stack: its item, how many units, and the item's first economy tier and category. */
export interface CensusRoll {
  readonly item: string;
  readonly count: number;
  /** The lowest tier the item's economy lists, the first a point can roll it at; `unranked` when it lists none. */
  readonly tier: string;
  readonly category: string;
}

/** One loot point as the game stocks it for one seed, with the tiers that fed it. */
export interface CensusPoint {
  readonly seed: number;
  readonly placement: number;
  /** Horizontal metres from spawn to the placed footprint's centre. */
  readonly distance: number;
  /** The placed building's template or assembly id. */
  readonly building: string;
  /** What placed the building: a fill's pool, an ask, a compound; on a site with no composition, its kind. */
  readonly destinationClass: string;
  readonly channel: string;
  /** The point's anchor in the world, in blocks, so a point can be found again. */
  readonly at: readonly [number, number, number];
  readonly usage: readonly string[];
  /** The tier the point rolls at. */
  readonly placedTier: string;
  /** Whether the point also rolls the tiers below its own. */
  readonly lowerTiers: boolean;
  /** The tier the point would roll at had its placement kept its template's own context. */
  readonly declaredTier: string;
  /** The tier the site handed the placement, over its template's. */
  readonly handedTier: string;
  readonly supply: string;
  readonly rolls: readonly CensusRoll[];
}

export interface CensusRun {
  readonly start: string;
  readonly site: string;
  readonly seeds: readonly number[];
  readonly points: readonly CensusPoint[];
}

type Counts = Map<string, Map<string, number>>;

const add = (counts: Counts, row: string, column: string, by = 1): void => {
  const cells = counts.get(row) ?? new Map<string, number>();
  cells.set(column, (cells.get(column) ?? 0) + by);
  counts.set(row, cells);
};

const byText = compareCodeUnits;

/** Rows and columns sorted as text, so runs on the same seeds print the same report. */
const table = (title: string, counts: Counts, columns?: readonly string[]): string[] => {
  const heads = columns ?? [...new Set([...counts.values()].flatMap((cells) => [...cells.keys()]))].sort(byText);
  if (counts.size === 0) {
    return [`| ${title} |`, '| --- |', '| none |'];
  }
  const rows = [...counts.keys()].sort(byText).map((row) => {
    const cells = counts.get(row)!;
    const values = heads.map((head) => cells.get(head) ?? 0);
    return `| ${row} | ${values.join(' | ')} | ${values.reduce((sum, value) => sum + value, 0)} |`;
  });
  return [`| ${title} | ${heads.join(' | ')} | total |`, `|${' --- |'.repeat(heads.length + 2)}`, ...rows];
};

const tally = (
  points: readonly CensusPoint[],
  key: (point: CensusPoint) => string,
  column: (point: CensusPoint) => string = (point) => point.placedTier,
): Counts => {
  const counts: Counts = new Map();
  for (const point of points) {
    add(counts, key(point), column(point));
  }
  return counts;
};

const usageOf = (point: CensusPoint): string => point.usage.join('+');

/** Rolled units by a row of the point or the roll, across the rolled item's first tier. */
const rollTally = (points: readonly CensusPoint[], key: (point: CensusPoint, roll: CensusRoll) => string): Counts => {
  const counts: Counts = new Map();
  for (const point of points) {
    for (const roll of point.rolls) {
      add(counts, key(point, roll), roll.tier, roll.count);
    }
  }
  return counts;
};

/** A point whose placed tier is not the one its template, or the depth its piece declares, gives it. */
export const tierDifferences = (points: readonly CensusPoint[]): CensusPoint[] =>
  points.filter((point) => point.placedTier !== point.declaredTier);

/** Each building's points by placed tier, labelled with the tiers its points declare and the usages they roll for. */
const buildingTally = (points: readonly CensusPoint[]): Counts => {
  const labels = new Map<string, { tiers: Set<string>; usages: Set<string> }>();
  for (const point of points) {
    const label = labels.get(point.building) ?? { tiers: new Set(), usages: new Set() };
    label.tiers.add(point.declaredTier);
    label.usages.add(usageOf(point));
    labels.set(point.building, label);
  }
  const counts: Counts = new Map();
  for (const point of points) {
    const { tiers, usages } = labels.get(point.building)!;
    const list = (values: Set<string>) => [...values].sort(byText).join(', ');
    add(counts, `${point.building} (declares ${list(tiers)}; ${list(usages)})`, point.placedTier);
  }
  return counts;
};

const itemTotals = (points: readonly CensusPoint[]): string[] => {
  const totals = new Map<string, { roll: CensusRoll; count: number }>();
  for (const roll of points.flatMap((point) => point.rolls)) {
    const entry = totals.get(roll.item) ?? { roll, count: 0 };
    entry.count += roll.count;
    totals.set(roll.item, entry);
  }
  const rows = [...totals.values()]
    .sort((a, b) => b.count - a.count || byText(a.roll.item, b.roll.item))
    .map(({ roll, count }) => `| ${roll.item} | ${roll.tier} | ${roll.category} | ${count} |`);
  return ['| item | first tier | category | units |', '| --- | --- | --- | --- |', ...rows];
};

const differenceRows = (points: readonly CensusPoint[]): string[] => {
  const groups = new Map<string, number>();
  for (const point of points) {
    const key = `| ${point.building} | ${point.destinationClass} | ${point.declaredTier} | ${point.handedTier} | ${point.placedTier} |`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return [
    '| building | class | declared | handed | placed | points |',
    '| --- | --- | --- | --- | --- | --- |',
    ...[...groups.keys()].sort(byText).map((key) => `${key} ${groups.get(key)} |`),
  ];
};

const differenceList = (points: readonly CensusPoint[]): string[] => [
  '| seed | building | channel | at | declared | placed |',
  '| --- | --- | --- | --- | --- | --- |',
  ...points
    .map(
      (point) =>
        `| ${point.seed} | ${point.building} | ${point.channel} | ${point.at.join(',')} | ${point.declaredTier} | ${point.placedTier} |`,
    )
    .sort(byText),
];

const section = (title: string, points: readonly CensusPoint[]): string[] => {
  const differing = tierDifferences(points);
  return [
    `## ${title}`,
    '',
    `${points.length} loot points; ${points.filter((point) => point.placedTier !== 'Tier1').length} placed above Tier1; ${differing.length} placed at a tier other than the one declared.`,
    '',
    '### Points by channel and placed tier',
    '',
    ...table(
      'channel',
      tally(points, (point) => point.channel),
    ),
    '',
    '### Points by usage and placed tier',
    '',
    ...table('usage', tally(points, usageOf)),
    '',
    '### Points by destination class and placed tier',
    '',
    ...table(
      'class',
      tally(points, (point) => point.destinationClass),
    ),
    '',
    '### Points by destination class and usage',
    '',
    ...table(
      'class',
      tally(points, (point) => point.destinationClass, usageOf),
    ),
    '',
    '### Points by building and placed tier',
    '',
    ...table('building', buildingTally(points)),
    '',
    '### Rolled units by point tier and item first tier',
    '',
    ...table(
      'point tier',
      rollTally(points, (point) => point.placedTier),
    ),
    '',
    '### Rolled units by category and item first tier',
    '',
    ...table(
      'category',
      rollTally(points, (_, roll) => roll.category),
    ),
    '',
    '### Placed tier differs from the declared one',
    '',
    ...(differing.length === 0 ? ['None.'] : differenceRows(differing)),
    '',
  ];
};

const BAND_METRES = 100;

interface FocusGroup {
  readonly point: CensusPoint;
  readonly band: number;
  readonly seeds: Set<number>;
  readonly hits: Set<number>;
  points: number;
  hitPoints: number;
  units: number;
}

const focusItem = (points: readonly CensusPoint[], item: string) => {
  const groups = new Map<string, FocusGroup>();
  const nearest = new Map<number, CensusPoint>();
  let firstTier = '—';
  for (const point of points) {
    const { destinationClass, building, placedTier, distance, seed } = point;
    const band = Math.floor(distance / BAND_METRES) * BAND_METRES;
    const key = JSON.stringify([destinationClass, building, placedTier, band]);
    let group = groups.get(key);
    if (!group) {
      group = { point, band, seeds: new Set(), hits: new Set(), points: 0, hitPoints: 0, units: 0 };
      groups.set(key, group);
    }
    group.points += 1;
    group.seeds.add(seed);
    const rolls = point.rolls.filter((roll) => roll.item === item);
    if (rolls.length === 0) {
      continue;
    }
    firstTier = rolls[0]!.tier;
    group.units += rolls.reduce((sum, roll) => sum + roll.count, 0);
    group.hitPoints += 1;
    group.hits.add(seed);
    const best = nearest.get(seed);
    if (!best || distance < best.distance || (distance === best.distance && point.placement < best.placement)) {
      nearest.set(seed, point);
    }
  }
  const sources = [...groups.values()]
    .filter((group) => group.hitPoints)
    .sort(
      (a, b) =>
        a.band - b.band ||
        byText(a.point.destinationClass, b.point.destinationClass) ||
        byText(a.point.building, b.point.building) ||
        byText(a.point.placedTier, b.point.placedTier),
    );
  return { item, firstTier, nearest, sources };
};

export const renderFocusedCensus = ({ start, site, seeds, points }: CensusRun, items: readonly string[]): string => {
  const results = items.map((item) => focusItem(points, item));
  const lines = [
    `# Loot sources: start ${start}, site ${site}, seeds ${seeds.join(', ')}`,
    '',
    'Rolls before furnishing, including authored stock. Hits count points once; all points include empty rolls.',
    'Seed fractions use all requested seeds. Distances are horizontal from spawn to building centre, not routes.',
    '',
    '| item | first tier | units | hit/all points | hit seeds |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const { item, firstTier, nearest, sources } of results) {
    const units = sources.reduce((sum, row) => sum + row.units, 0);
    const hits = sources.reduce((sum, row) => sum + row.hitPoints, 0);
    lines.push(`| ${item} | ${firstTier} | ${units} | ${hits}/${points.length} | ${nearest.size}/${seeds.length} |`);
  }
  lines.push(
    '',
    '## Nearest hit by seed',
    '',
    '| item | seed | class | building | placement | metres |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  for (const { item, nearest } of results) {
    for (const seed of seeds) {
      const p = nearest.get(seed);
      lines.push(
        p
          ? `| ${item} | ${seed} | ${p.destinationClass} | ${p.building} | ${p.placement} | ${p.distance.toFixed(1)} |`
          : `| ${item} | ${seed} | miss | — | — | — |`,
      );
    }
  }
  lines.push(
    '',
    '## Groups with hits',
    '',
    'Bands include the lower bound only. Seeds with points count this group, not building placements.',
    '',
    '| item | class | building | placed tier | metres | units | hit/all points | hit seeds | seeds with points |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const { item, sources } of results) {
    for (const group of sources) {
      const { point, band, units, hitPoints, hits } = group;
      lines.push(
        `| ${item} | ${point.destinationClass} | ${point.building} | ${point.placedTier} | ${band}–${band + BAND_METRES} | ${units} | ${hitPoints}/${group.points} | ${hits.size}/${seeds.length} | ${group.seeds.size}/${seeds.length} |`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
};

/** The census as Markdown: one section per seed, then the seeds summed, then every differing point. */
export const renderCensus = ({ start, site, seeds, points }: CensusRun): string => {
  const lines = [
    `# Loot census: start ${start}, site ${site}, seeds ${seeds.join(', ')}`,
    '',
    'A point’s tier is the loot tier it rolls at; a point that also rolls the tiers below its own counts under its own.',
    'An item’s first tier is the lowest tier its economy lists, the first a point can roll it at.',
    'Declared is the tier a point would roll at had its building kept its template’s own context; handed is the tier the',
    'site gave the building in its place.',
    '',
  ];
  for (const seed of seeds) {
    lines.push(
      ...section(
        `Seed ${seed}`,
        points.filter((point) => point.seed === seed),
      ),
    );
  }
  if (seeds.length > 1) {
    lines.push(...section('All seeds', points));
  }
  lines.push('## Rolled items, all seeds', '', ...itemTotals(points), '');
  const differing = tierDifferences(points);
  if (differing.length > 0) {
    lines.push('## Every differing point', '', ...differenceList(differing), '');
  }
  return `${lines.join('\n')}`;
};
