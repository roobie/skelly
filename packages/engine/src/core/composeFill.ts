// The parts of a fill ask that need no placement state: its grid, which cells its rows claim, what each cell draws and
// where its occupants stand. Why a fill ask exists: `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Fill asks".
import type { Registry } from './content.ts';
import { drawOnPlacementGrid, PLACEMENT_GRID_METRES } from './placementGrid.ts';
import { pickWeighted, type Rng } from './random.ts';
import type { ComposedSiteDef, FillAskDef } from './schema/scenarios.ts';
import type { MapPoolDef } from './schema.ts';
import type { Rect } from './site.ts';
import { footprintsTouch, rectFootprint, type SpawnBody, spawnFootprint } from './spawnClearance.ts';

type PoolRef = MapPoolDef['choices'][number]['ref'];
type Issue = [path: string, message: string];

/**
 * A distance curve that measures from no place ask before its ask: a place, compound or fill row's curve is weighed
 * from where that place ask stood, so it must stand first.
 */
export const distanceOrderIssue = (path: string, from: string, ask: string): Issue => [
  `${path}.distance.from`,
  `place ask "${from}" must precede "${ask}"`,
];
/** What a mix row and the rest row share: the pool a cell draws from and who stands around its building. */
export type FillRow = Pick<FillAskDef['rest'], 'pool' | 'occupants'>;
type Curve = NonNullable<FillAskDef['mix'][number]['distance']>['curve'];

/** A fill ask with the scenario it fills and the path its issues are reported at. */
export interface FillSite {
  readonly scenario: ComposedSiteDef;
  readonly ask: FillAskDef;
  readonly path: string;
}

export interface FillCell {
  /** The cell's column and row in the grid, which name its placement. */
  readonly column: number;
  readonly row: number;
  readonly rect: Rect;
}

/** The whole cells of the grid over the bounds, row by row from the minimum corner. */
export const fillCells = (bounds: Rect, cellMetres: number): FillCell[] => {
  const columns = Math.floor((bounds.x1 - bounds.x0) / cellMetres);
  const rows = Math.floor((bounds.z1 - bounds.z0) / cellMetres);
  const cells: FillCell[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x0 = bounds.x0 + column * cellMetres;
      const z0 = bounds.z0 + row * cellMetres;
      cells.push({ column, row, rect: { x0, z0, x1: x0 + cellMetres, z1: z0 + cellMetres } });
    }
  }
  return cells;
};

/** A curve's weight at a distance: linear between its points, nothing outside them, as a place ask samples it. */
export const curveWeight = (curve: Curve, distance: number): number => {
  for (let i = 1; i < curve.length; i++) {
    const [a, wa] = curve[i - 1]!;
    const [b, wb] = curve[i]!;
    if (distance >= a && distance <= b) {
      return wa + ((wb - wa) * (distance - a)) / (b - a);
    }
  }
  return 0;
};

/** Up to `count` of the cells, drawn without replacement by weight; fewer when too few carry any weight. */
export const claimCells = <T>(rng: Rng, cells: readonly T[], count: number, weightOf: (cell: T) => number): T[] => {
  const open = cells.map((cell) => ({ cell, weight: weightOf(cell) }));
  const claimed: T[] = [];
  while (claimed.length < count) {
    const pick = pickWeighted(open, rng);
    if (!pick) {
      break;
    }
    open.splice(open.indexOf(pick), 1);
    claimed.push(pick.cell);
  }
  return claimed;
};

const rowKey = ({ id, style }: PoolRef): string => `${id}@${style ?? ''}`;

/**
 * The buildings one row's cells get, in the order its cells were claimed: each pool row's `atLeast` first, then
 * weighted draws over the rows still under their `atMost`. Fewer than `count` when every row reaches its `atMost`.
 */
export const drawBuildings = (rng: Rng, pool: MapPoolDef, count: number): PoolRef[] => {
  const drawn = new Map<string, number>();
  const refs: PoolRef[] = [];
  const take = (ref: PoolRef): void => {
    drawn.set(rowKey(ref), (drawn.get(rowKey(ref)) ?? 0) + 1);
    refs.push(ref);
  };
  for (const { ref, atLeast = 0 } of pool.choices) {
    for (let n = 0; n < atLeast && refs.length < count; n++) {
      take(ref);
    }
  }
  while (refs.length < count) {
    const open = pool.choices.filter(
      ({ ref, atMost }) => atMost === undefined || (drawn.get(rowKey(ref)) ?? 0) < atMost,
    );
    const pick = pickWeighted(open, rng);
    if (!pick) {
      break;
    }
    take(pick.ref);
  }
  // The forced rows would otherwise always take the first cells claimed, the likeliest by the row's distance curve.
  for (let i = refs.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [refs[i], refs[j]] = [refs[j]!, refs[i]!];
  }
  return refs;
};

/**
 * The most buildings one row can draw from a pool, as `drawBuildings` draws them: each pool row's `atLeast`, and by
 * weight up to its `atMost`; unbounded once a weighted pool row has no `atMost`. Caps count within one row's draw.
 */
const poolCapacity = (pool: MapPoolDef): number =>
  pool.choices.reduce(
    (sum, { weight, atLeast = 0, atMost }) =>
      sum + (weight > 0 ? Math.max(atLeast, atMost ?? Number.POSITIVE_INFINITY) : atLeast),
    0,
  );

/** An occupant's actor and the column it stands on, in metres; its height waits for the shaped ground. */
export interface OccupantSpot {
  readonly type: string;
  readonly at: readonly [x: number, z: number];
}

/** Where a fill row's occupants may stand: within the row's reach of the building's reserved rectangle, in its cell. */
export const occupantArea = (
  { withinMetres: reach }: Pick<NonNullable<FillRow['occupants']>, 'withinMetres'>,
  reserved: Rect,
  cell: Rect,
): Rect => ({
  x0: Math.max(cell.x0, reserved.x0 - reach),
  z0: Math.max(cell.z0, reserved.z0 - reach),
  x1: Math.min(cell.x1, reserved.x1 + reach),
  z1: Math.min(cell.z1, reserved.z1 + reach),
});

/**
 * Where occupants stand: each body centred on the placement grid inside `area`, its footprint off every rectangle
 * `taken` and off every body already `standing`, whichever cell or ask stood it, by the check a release's
 * spread shares (`src/core/spawnClearance.ts`, `footprintsTouch`). One that finds no such spot is left out, and `wanted` keeps how many were
 * drawn, so the shortfall can be reported.
 */
export const occupantSpawns = (
  rng: Rng,
  occupants: Pick<NonNullable<FillRow['occupants']>, 'actors' | 'count'>,
  {
    area,
    taken,
    standing,
    actors,
  }: {
    area: Rect;
    taken: readonly Rect[];
    standing: readonly OccupantSpot[];
    actors: ReadonlyMap<string, SpawnBody>;
  },
): { spawns: OccupantSpot[]; wanted: number } => {
  const footprintOf = (actor: string, [x, z]: readonly [number, number]) =>
    spawnFootprint(actors.get(actor)!, METRES, x, z);
  const bodies = standing.map(({ type, at }) => footprintOf(type, at));
  const walls = taken.map(rectFootprint);
  const spawns: OccupantSpot[] = [];
  const wanted = rng.int(occupants.count[0], occupants.count[1]);
  for (let n = 0; n < wanted; n++) {
    const { actor } = pickWeighted(occupants.actors, rng)!;
    for (let attempt = 0; attempt < OCCUPANT_ATTEMPTS; attempt++) {
      // The area is half-open, as cells tile, so its far edge is the next cell's.
      const x = drawOnPlacementGrid(rng, area.x0, area.x1 - PLACEMENT_GRID_METRES);
      const z = drawOnPlacementGrid(rng, area.z0, area.z1 - PLACEMENT_GRID_METRES);
      if (x === undefined || z === undefined) {
        break;
      }
      const body = footprintOf(actor, [x, z]);
      if (bodies.some((other) => footprintsTouch(body, other)) || walls.some((wall) => footprintsTouch(body, wall))) {
        continue;
      }
      bodies.push(body);
      spawns.push({ type: actor, at: [x, z] });
      break;
    }
  }
  return { spawns, wanted };
};

/** Tries one occupant gets at a free spot. A building's surroundings are mostly open, so a miss is a crowded corner. */
const OCCUPANT_ATTEMPTS = 16;
/** Occupant spots are in metres, so bodies are measured with a one-metre block. */
const METRES = 1;

export const occupantIssues = (
  registry: Registry,
  row: { occupants?: Pick<NonNullable<FillRow['occupants']>, 'actors'> | undefined },
  path: string,
): Issue[] =>
  (row.occupants?.actors ?? []).flatMap(({ actor }, index): Issue[] =>
    registry.actors.has(actor) ? [] : [[`${path}.occupants.actors[${index}].actor`, `no actor "${actor}"`]],
  );

/**
 * What is wrong with a fill ask's own shape. Each pool row's building is checked by the caller, which knows how a
 * building is admitted at a site.
 */
export const fillShapeIssues = (
  registry: Registry,
  { scenario, ask, path }: FillSite,
  earlier: ReadonlySet<string>,
): Issue[] => {
  const issues: Issue[] = [];
  const { bounds } = scenario;
  for (const [axis, span] of [
    ['x', bounds.x1 - bounds.x0],
    ['z', bounds.z1 - bounds.z0],
  ] as const) {
    if (span % ask.cellMetres !== 0) {
      issues.push([
        `${path}.cellMetres`,
        `the bounds' ${span} m along ${axis} are not whole cells of ${ask.cellMetres} m`,
      ]);
    }
  }
  const rows: [FillRow & { count?: number; distance?: { from: string } | undefined }, string][] = [
    ...ask.mix.map((row, index): [(typeof ask.mix)[number], string] => [row, `${path}.mix[${index}]`]),
    [ask.rest, `${path}.rest`],
  ];
  for (const [row, rowPath] of rows) {
    issues.push(...occupantIssues(registry, row, rowPath));
    if (row.distance && !earlier.has(row.distance.from)) {
      issues.push(distanceOrderIssue(rowPath, row.distance.from, ask.id));
    }
    const pool = registry.mapPools.get(row.pool);
    if (!pool) {
      issues.push([`${rowPath}.pool`, `no map pool "${row.pool}"`]);
      continue;
    }
    const required = pool.choices.reduce((sum, { atLeast }) => sum + (atLeast ?? 0), 0);
    if (row.count !== undefined && required > row.count) {
      issues.push([
        `${rowPath}.pool`,
        `pool "${pool.id}" needs ${required} quota buildings but the row asks ${row.count}`,
      ]);
    }
    const most = poolCapacity(pool);
    if (row.count !== undefined && most < row.count) {
      issues.push([
        `${rowPath}.pool`,
        `pool "${pool.id}" can give at most ${most} buildings under its atMost caps but the row asks ${row.count}`,
      ]);
    }
  }
  return issues;
};
