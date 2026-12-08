// A fill ask's contract: `docs/decisions/0010-composed-sites.md`, "Fill asks".
import { buildRegistry } from '@skelly/engine/content';
import { fillCells } from '@skelly/engine/internal/core/composeFill.ts';
import { composeLayout, type SiteReservation } from '@skelly/engine/internal/core/composeLayout.ts';
import {
  type ComposedSiteDef,
  ComposedSiteSchema,
  type FillAskDef,
} from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { ContentFile } from '@skelly/engine/internal/core/schema.ts';
import { parse } from 'valibot';
import { expect, it } from 'vitest';
import { fixtureLootContext } from './economyFixtures.ts';
import { fixtureScenario, fixtureScenarioSources, fixtureStartRow } from './fixtures/scenario.ts';

const CELL = 40;
const BOUNDS = { x0: -80, z0: -80, x1: 80, z1: 80 };
const HUT = 'fixture_hut';
const BARN = 'fixture_barn';
const OCCUPANT = 'fixture_settlement_actor';

type PoolRows = { id: string; weight: number; atLeast?: number; atMost?: number }[];
const pool = (id: string, rows: PoolRows) => ({
  id,
  choices: rows.map(({ id: template, ...row }) => ({ ref: { kind: 'template' as const, id: template }, ...row })),
});

const fill = (ask: Partial<FillAskDef> = {}) => ({
  kind: 'fill' as const,
  id: 'land',
  cellMetres: CELL,
  rest: { pool: 'huts' },
  ...ask,
});

const scenarioWith = (asks: unknown[], patch: Record<string, unknown> = {}): ComposedSiteDef => {
  const city = fixtureScenario();
  return parse(ComposedSiteSchema, {
    id: 'fixture_filled',
    kind: 'composedSite',
    outbreakAgeGameHours: city.outbreakAgeGameHours,
    decalLimit: city.decalLimit,
    body: city.body,
    compression: city.compression,
    lootContext: fixtureLootContext(),
    bounds: BOUNDS,
    ground: 0,
    settlementKind: 'fixture_city',
    start: { ask: 'home' },
    placement: { apronMetres: 2, attempts: 100 },
    // The home's apron reaches past its cell's east edge, so that neighbour must still take a building beside it.
    asks: [{ kind: 'place', id: 'home', template: HUT, at: [-42, -60] }, ...asks],
    guarantee: {},
    population: { authoredMarkers: false },
    ...patch,
  });
};

const hall = (id: string, [along, depth]: [number, number]) => ({
  id,
  lootContext: fixtureLootContext(),
  size: [along, 2, depth] as [number, number, number],
  palette: { '=': 'fixture_solid', '.': 'air' },
  layers: ['=', '.'].map((block) => Array.from({ length: depth }, () => block.repeat(along))),
  access: {
    ground: 'ground',
    entrance: [1, 1, 1] as [number, number, number],
    storeys: [{ id: 'ground', floor: 1 }],
    stairs: [],
  },
});

const load = (
  scenario: ComposedSiteDef,
  pools: ReturnType<typeof pool>[] = [pool('huts', [{ id: HUT, weight: 1 }])],
  templates: ReturnType<typeof hall>[] = [],
) => {
  const sources = fixtureScenarioSources();
  const data = sources[0]!.data as ContentFile;
  data.scenarios = [scenario];
  data.starts = [fixtureStartRow(null, { site: scenario.id })];
  data.templates!.push(hall(HUT, [3, 4]), hall(BARN, [6, 8]), ...templates);
  data.mapPools = [...(data.mapPools ?? []), ...pools];
  return buildRegistry(sources);
};

const cellOf = ({ ask }: SiteReservation) => {
  const [column, row] = ask.split(':')[1]!.split(',').map(Number) as [number, number];
  const x0 = BOUNDS.x0 + column * CELL;
  const z0 = BOUNDS.z0 + row * CELL;
  return { x0, z0, x1: x0 + CELL, z1: z0 + CELL };
};
const filled = (reservations: readonly SiteReservation[]) => reservations.filter(({ ask }) => ask.startsWith('land:'));
const inside = (inner: { x0: number; z0: number; x1: number; z1: number }, outer: typeof inner) =>
  inner.x0 >= outer.x0 && inner.z0 >= outer.z0 && inner.x1 <= outer.x1 && inner.z1 <= outer.z1;
const overlap = (a: SiteReservation, b: SiteReservation) => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;

it.each([11, 73])(
  'gives every free cell one building inside it, the cell a placed ask holds excepted (seed %s)',
  (seed) => {
    const scenario = scenarioWith([fill()]);
    const { registry, issues } = load(scenario);
    expect(issues).toEqual([]);
    const { reservations } = composeLayout(seed, registry, scenario);
    const cells = filled(reservations);
    const apron = scenario.placement.apronMetres;
    const [{ x0, z0, x1, z1 }] = reservations as [SiteReservation];
    const home = { ...reservations[0]!, x0: x0 + apron, z0: z0 + apron, x1: x1 - apron, z1: z1 - apron };
    expect(cells.length).toBeGreaterThan(1);
    expect(new Set(cells.map(({ ask }) => ask)).size).toBe(cells.length);
    for (const reserved of cells) {
      expect(inside(reserved, cellOf(reserved)), `${reserved.ask} inside its cell`).toBe(true);
      expect(overlap(cellOf(reserved) as SiteReservation, home), `${reserved.ask} shares the home's cell`).toBe(false);
    }
    // Every cell but the home's is filled, so the count ties the grid to the bounds without naming a number of cells.
    const grid = ((BOUNDS.x1 - BOUNDS.x0) / CELL) * ((BOUNDS.z1 - BOUNDS.z0) / CELL);
    expect(cells.length).toBe(grid - 1);
  },
);

it('places the mix rows before the rest, forcing their pool rows atLeast', () => {
  // The barn is forced once and weighs nothing, so a row of two cells gets it beside a hut.
  const scenario = scenarioWith([fill({ mix: [{ pool: 'quota', count: 2 }], rest: { pool: 'huts', emptyShare: 1 } })]);
  const { registry, issues } = load(scenario, [
    pool('huts', [{ id: HUT, weight: 1 }]),
    pool('quota', [
      { id: BARN, weight: 0, atLeast: 1 },
      { id: HUT, weight: 1, atMost: 1 },
    ]),
  ]);
  expect(issues).toEqual([]);
  const { layout } = composeLayout(11, registry, scenario);
  expect(
    layout.buildings
      .slice(1)
      .map(({ template }) => template)
      .sort(),
  ).toEqual([BARN, HUT]);
});

it("claims a mix row's cells only where its distance curve has weight", () => {
  const reach = 60;
  const scenario = scenarioWith([
    fill({
      mix: [
        {
          pool: 'huts',
          count: 16,
          distance: {
            from: 'home',
            curve: [
              [0, 1],
              [reach, 1],
            ],
          },
        },
      ],
      rest: { pool: 'huts', emptyShare: 1 },
    }),
  ]);
  const { registry } = load(scenario);
  const { layout, reservations } = composeLayout(11, registry, scenario);
  const [home] = layout.buildings;
  const cells = filled(reservations);
  expect(cells.length).toBeGreaterThan(0);
  expect(cells.length).toBeLessThan(16);
  for (const reserved of cells) {
    const { x0, z0, x1, z1 } = cellOf(reserved);
    const distance = Math.hypot((x0 + x1) / 2 - home!.position[0], (z0 + z1) / 2 - home!.position[2]);
    expect(distance, `${reserved.ask} centre from home`).toBeLessThanOrEqual(reach);
  }
});

it('stands occupants near their building, inside its cell and off every reservation', () => {
  const occupants = { actors: [{ actor: OCCUPANT, weight: 1 }], count: [2, 4], withinMetres: 6 };
  const scenario = scenarioWith([fill({ rest: { pool: 'huts', occupants } } as Partial<FillAskDef>)]);
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const { layout, reservations } = composeLayout(11, registry, scenario);
  const cells = filled(reservations);
  expect(layout.actors.length).toBeGreaterThanOrEqual(2 * cells.length);
  expect(layout.actors.length).toBeLessThanOrEqual(4 * cells.length);
  for (const { type, position } of layout.actors) {
    expect(type).toBe(OCCUPANT);
    const spot = { x0: position[0], z0: position[2], x1: position[0] + 0.5, z1: position[2] + 0.5 };
    const owner = cells.find((reserved) => inside(spot, cellOf(reserved)))!;
    expect(owner, `occupant at ${position} stands in a filled cell`).toBeDefined();
    const reach = { x0: owner.x0 - 6, z0: owner.z0 - 6, x1: owner.x1 + 6, z1: owner.z1 + 6 };
    expect(inside(spot, reach), `occupant at ${position} within reach of ${owner.ask}`).toBe(true);
    expect(reservations.some((reserved) => overlap(spot as SiteReservation, reserved))).toBe(false);
  }
});

// A building that fills its cell with its apron, with no room to spare along its longest side: one grid spot fits.
const TIGHT = 'fixture_tight';
const APRON = 2;
const tightLand = ([along, depth]: [number, number]) => {
  const cellMetres = Math.max(along, depth) * 0.5 + 2 * APRON;
  // Whole cells over the bounds, wide enough to hold the home with its apron.
  const half = Math.ceil(66 / cellMetres) * cellMetres;
  const scenario = scenarioWith([fill({ cellMetres, rest: { pool: 'tight', emptyShare: 0 } })], {
    bounds: { x0: -half, z0: -half, x1: half, z1: half },
    placement: { apronMetres: APRON, attempts: 1 },
  });
  const { registry, issues } = load(
    scenario,
    [pool('tight', [{ id: TIGHT, weight: 1 }])],
    [hall(TIGHT, [along, depth])],
  );
  const { reservations, composition } = composeLayout(11, registry, scenario);
  const [home] = reservations;
  const cells = fillCells(scenario.bounds, cellMetres).map(({ rect }) => rect);
  const holds = (cell: (typeof cells)[number]) => filled(reservations).some((reserved) => inside(reserved, cell));
  const touched = (cell: (typeof cells)[number]) => overlap(cell as SiteReservation, home!);
  // The record lists the grid's cells in the order `fillCells` gives them.
  const recordOf = (cell: (typeof cells)[number]) => composition.fills[0]!.cells[cells.indexOf(cell)]!;
  return { issues, cells, holds, touched, recordOf };
};

// A square fits its cell at one spot in every turn; an oblong is tight along its long side and has room across it.
it.each([
  ['a square', [4, 4]],
  ['an oblong', [4, 8]],
] as [string, [number, number]][])(
  'places a %s building that fits its cell with no room to spare on its one try',
  (_, size) => {
    const { issues, cells, holds, touched } = tightLand(size);
    expect(issues).toEqual([]);
    const open = cells.filter((cell) => !touched(cell));
    expect(open.length).toBeGreaterThan(0);
    expect(open.filter((cell) => !holds(cell))).toEqual([]);
  },
);

it('leaves a crowded cell empty instead of refusing the site, recording its row and refused footprint', () => {
  // The home's apron reaches into its neighbours, and a building that fills a cell with its apron cannot stand there.
  const { cells, holds, touched, recordOf } = tightLand([4, 4]);
  const crowded = cells.filter(touched);
  expect(crowded.length).toBeGreaterThan(1);
  expect(crowded.filter(holds)).toEqual([]);
  // The home's own cell is held by it; each neighbour its apron reaches into is crowded.
  const records = crowded.map(recordOf).filter(({ outcome }) => outcome !== 'held');
  expect(records.length).toBeGreaterThan(0);
  for (const record of records) {
    expect(record).toMatchObject({ outcome: 'crowded', fillRow: 'rest', template: TIGHT });
    expect(inside(record.refusal!.rect, record.rect), `cell ${record.column},${record.row} refused inside it`).toBe(
      true,
    );
  }
});

it('accounts for every cell of a fill once, and each row by what became of its cells', () => {
  // A mix row of tight buildings claims the home's neighbours, where they crowd; the rest leaves half its cells open
  // and draws from a capped pool that runs out first, so one seed shows every outcome.
  const cellMetres = 4 * 0.5 + 2 * APRON;
  const half = Math.ceil(66 / cellMetres) * cellMetres;
  const near = {
    from: 'home',
    curve: [
      [0, 1],
      [2 * cellMetres, 1],
    ],
  };
  const scenario = scenarioWith(
    [
      fill({
        cellMetres,
        mix: [{ pool: 'tight', count: 8, distance: near }],
        rest: { pool: 'capped', emptyShare: 0.5 },
      } as Partial<FillAskDef>),
    ],
    { bounds: { x0: -half, z0: -half, x1: half, z1: half }, placement: { apronMetres: APRON, attempts: 1 } },
  );
  const { registry, issues } = load(
    scenario,
    [pool('tight', [{ id: TIGHT, weight: 1 }]), pool('capped', [{ id: TIGHT, weight: 1, atMost: 2 }])],
    [hall(TIGHT, [4, 4])],
  );
  expect(issues).toEqual([]);
  const { layout, reservations, composition } = composeLayout(11, registry, scenario);
  const [record] = composition.fills;
  const { cells, rows } = record!;
  expect(new Set(cells.map(({ outcome }) => outcome))).toEqual(new Set(['held', 'placed', 'crowded', 'short', 'open']));

  const grid = fillCells(scenario.bounds, cellMetres);
  expect(cells.map(({ column, row }) => [column, row])).toEqual(grid.map(({ column, row }) => [column, row]));
  const [home] = reservations;
  const homeFootprint = {
    ...home!,
    x0: home!.x0 + APRON,
    z0: home!.z0 + APRON,
    x1: home!.x1 - APRON,
    z1: home!.z1 - APRON,
  };
  for (const cell of cells) {
    expect(cell.outcome === 'held', `cell ${cell.column},${cell.row} held`).toBe(
      overlap(cell.rect as SiteReservation, homeFootprint),
    );
  }
  // Placed cells are exactly the cells the buildings with a cell origin stand for, each with its own template.
  const placedBy = composition.buildings.flatMap((origin, index) =>
    origin.role === 'cell' ? [`${origin.cell.join(',')} ${layout.buildings[index]!.template}`] : [],
  );
  expect(
    cells
      .filter(({ outcome }) => outcome === 'placed')
      .map(({ column, row, template }) => `${column},${row} ${template}`)
      .sort(),
  ).toEqual(placedBy.sort());
  for (const row of rows) {
    const own = cells.filter(({ fillRow }) => fillRow === row.fillRow);
    const count = (outcome: string) => own.filter((cell) => cell.outcome === outcome).length;
    expect(own.length, `row ${row.fillRow} claimed`).toBe(row.claimed);
    expect(count('placed'), `row ${row.fillRow} placed`).toBe(row.placed);
    expect(count('crowded'), `row ${row.fillRow} crowded`).toBe(row.drawn - row.placed);
    expect(count('short'), `row ${row.fillRow} short`).toBe(row.claimed - row.drawn);
  }
});

it('adds its buildings after the placed asks without moving them, the same on every run', () => {
  const stock = {
    kind: 'place',
    id: 'stock',
    template: HUT,
    distance: {
      from: 'home',
      curve: [
        [10, 1],
        [60, 0],
      ],
    },
  };
  const bare = scenarioWith([stock]);
  const full = scenarioWith([stock, fill()]);
  const placed = composeLayout(11, load(bare).registry, bare).layout.buildings;
  const first = composeLayout(11, load(full).registry, full);
  expect(first.layout.buildings.slice(0, placed.length)).toEqual(placed);
  expect(composeLayout(11, load(full).registry, full).layout).toEqual(first.layout);
});

it('refuses a fill ask that a place ask follows', () => {
  const scenario = scenarioWith([fill(), { kind: 'place', id: 'late', template: HUT }]);
  expect(load(scenario).issues).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining('must follow every place and compound ask') }),
  );
});

it('refuses a mix row that asks more cells than its pool can give under its atMost caps', () => {
  // The barn stands only when forced and the hut at most once, so the pool gives two buildings to a row asking three.
  const scenario = scenarioWith([fill({ mix: [{ pool: 'quota', count: 3 }] })]);
  const quota = pool('quota', [
    { id: BARN, weight: 0, atLeast: 1 },
    { id: HUT, weight: 1, atMost: 1 },
  ]);
  expect(load(scenario, [pool('huts', [{ id: HUT, weight: 1 }]), quota]).issues).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining('can give at most 2 buildings') }),
  );
});

it('refuses a pool row whose building cannot stand inside a cell with its apron', () => {
  // The barn is 4 m long, so with a 2 m apron either side it needs 8 m.
  const scenario = scenarioWith([fill({ cellMetres: 7.5, rest: { pool: 'barns', emptyShare: 0 } })], {
    bounds: { x0: -75, z0: -75, x1: 75, z1: 75 },
  });
  expect(load(scenario, [pool('barns', [{ id: BARN, weight: 1 }])]).issues).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining('does not fit a 7.5 m cell') }),
  );
});

const openAnchor = (id: string) => ({
  id,
  kind: 'open' as const,
  minDistance: 60,
  clearOf: ['building' as const],
  spawnMarginMetres: 2,
  woodlandDensityFloor: 1,
});

it('starts each roaming group at its own open anchor, off every building and away from the start', () => {
  const groups = ['north', 'south'];
  const scenario = scenarioWith([fill()], {
    anchors: groups.map(openAnchor),
    population: {
      authoredMarkers: false,
      roaming: groups.map((id) => ({ id, at: id, members: [2, 4] })),
    },
  });
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const { layout, reservations } = composeLayout(11, registry, scenario);
  const hordes = layout.hordes!;
  expect(hordes.map(({ id }) => id)).toEqual(groups);
  const [startX, , startZ] = layout.player.position;
  for (const { id, position, members } of hordes) {
    const [x, , z] = position;
    expect(members).toEqual([2, 4]);
    expect(Math.hypot(x - startX, z - startZ), `${id} away from the start`).toBeGreaterThanOrEqual(60);
    expect(
      reservations.filter(
        (other) => other.kind !== 'anchor' && x >= other.x0 && x < other.x1 && z >= other.z0 && z < other.z1,
      ),
      `${id} on open ground`,
    ).toEqual([]);
  }
  expect(hordes[0]!.position).not.toEqual(hordes[1]!.position);
});

it('refuses a roaming group that names no anchor', () => {
  const scenario = scenarioWith([fill()], {
    population: { authoredMarkers: false, roaming: [{ id: 'lost', at: 'nowhere', members: [1, 2] }] },
  });
  expect(load(scenario).issues).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining('no anchor "nowhere"') }),
  );
});
