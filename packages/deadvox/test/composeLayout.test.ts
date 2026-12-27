import { buildRegistry, type ContentSource } from '@skelly/engine/content';
import { authoredLayoutIssues, FOUNDATION_TOLERANCE } from '@skelly/engine/internal/core/authoredLayout.ts';
import { buildingFootprint, layoutBuildingSite, placementOf } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { lotOf, profileHeight } from '@skelly/engine/internal/core/authoredTerrain.mjs';
import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import {
  anchorCleared,
  ComposedSiteRefusal,
  composedSiteIssues,
  composeLayout,
} from '@skelly/engine/internal/core/composeLayout.ts';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import {
  onPlacementGrid,
  PLACEMENT_GRID_METRES,
  snapToPlacementGrid,
} from '@skelly/engine/internal/core/placementGrid.ts';
import { SiteLayoutSchema } from '@skelly/engine/internal/core/schema/layouts.ts';
import {
  type ComposedSiteDef,
  ComposedSiteSchema,
  type PlaceAskDef,
} from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { ContentFile, SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { type Rect, rectsOverlap } from '@skelly/engine/internal/core/site.ts';
import { footprintsTouch, rectFootprint, spawnFootprint } from '@skelly/engine/internal/core/spawnClearance.ts';
import { STAIR_BODY_HALF_WIDTH, STAIR_BODY_HEIGHT } from '@skelly/engine/internal/core/stairFlight.ts';
import { templateBodySpace } from '@skelly/engine/internal/core/templateSpatial.ts';
import type { Placement, Turn } from '@skelly/engine/internal/core/templates.ts';
import { placedPort, portsMate, unturned } from '@skelly/engine/internal/core/templates.ts';
import { gameHours } from '@skelly/engine/internal/core/time.ts';
import { parkedOutline, yawForFacing } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { createTerrainEvaluator, createWorldSetup, makeScale, toChunk, toLocal } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { parse, safeParse } from 'valibot';
import { expect, it } from 'vitest';
import { compileJsonnetFile } from '../../../tools/jsonnet/index.mjs';
import { drawnSite } from '../src/siteMapModel.ts';
import { buildFixtureRegistry, fixtureLootContext } from './economyFixtures.ts';
import { fixtureLiquid } from './fixtures/liquidBlock.ts';
import { parkedVehicleSources } from './fixtures/parkedVehicles.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';
import { fixtureScenario, fixtureScenarioSources, fixtureStartRow } from './fixtures/scenario.ts';
import { configFromUrl } from './fixtures/startupContent.ts';
import { terrainFor } from './fixtures/terrain.ts';

// The fixture kit's route assembly, which an ask names by id as a layout building does.
const { damageKinds: _, ...KITS } = JSON.parse(
  compileJsonnetFile('packages/deadvox/test/fixtures/jsonnet/map-kits.jsonnet'),
) as ContentFile;
const ROUTE = 'fixture_route';
const kitsAdmitting = (kinds: string[]): ContentFile => ({
  ...KITS,
  mapAssemblies: KITS.mapAssemblies!.map((assembly) =>
    assembly.id === ROUTE ? { ...assembly, eligibility: { settlementKinds: kinds } } : assembly,
  ),
});

/** One of the fixture's asks, each of which places a single building. */
const placeAt = (scenario: ComposedSiteDef, index: number): PlaceAskDef => {
  const ask = scenario.asks[index]!;
  if (ask.kind !== 'place') {
    throw new Error(`ask "${ask.id}" is no place ask`);
  }
  return ask;
};

const scenarioFixture = (): ComposedSiteDef => {
  const city = fixtureScenario();
  return parse(ComposedSiteSchema, {
    id: 'fixture_composed',
    kind: 'composedSite',
    outbreakAgeGameHours: city.outbreakAgeGameHours,
    decalLimit: city.decalLimit,
    body: city.body,
    compression: city.compression,
    lootContext: fixtureLootContext(),
    bounds: { x0: -80, z0: -80, x1: 80, z1: 80 },
    ground: 0,
    settlementKind: 'fixture_city',
    start: { ask: 'home' },
    placement: { apronMetres: 2, attempts: 100 },
    asks: [
      { kind: 'place', id: 'home', template: 'fixture_cabin', supplies: ['timber'] },
      {
        kind: 'place',
        id: 'stock',
        template: 'fixture_cabin',
        supplies: ['timber'],
        distance: {
          from: 'home',
          curve: [
            [10, 2],
            [40, 1],
            [60, 0],
          ],
        },
      },
    ],
    guarantee: { timber: 2 },
    hordeCountBudget: 1,
    population: { authoredMarkers: false },
  });
};

const scenarioSources = (
  scenario = scenarioFixture(),
  kinds?: string[],
  markers = false,
  kits: ContentFile = kitsAdmitting([scenario.settlementKind]),
): ContentSource[] => {
  const sources = [...fixtureScenarioSources(), { source: 'fixture-kits.json', data: kits }];
  const data = sources[0]!.data as ContentFile;
  data.scenarios = [scenario];
  data.starts = [fixtureStartRow(null, { site: scenario.id })];
  data.templates!.push({
    id: 'fixture_cabin',
    lootContext: fixtureLootContext(),
    size: [3, 5, 4],
    palette: { '=': 'fixture_solid', '.': 'air', ...(markers ? { '@': { spawn: 'fixture_settlement_actor' } } : {}) },
    layers: [
      ['===', '===', '===', '==='],
      ['...', markers ? '.@.' : '...', '...', '...'],
      ['...', '...', '...', '...'],
      ['...', '...', '...', '...'],
      ['...', '...', '...', '...'],
    ],
    access: { ground: 'ground', entrance: [1, 1, 1], storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
    ...(kinds ? { eligibility: { settlementKinds: kinds } } : {}),
  });
  return sources;
};

const load = (...args: Parameters<typeof scenarioSources>) => buildRegistry(scenarioSources(...args));

it.each([11, 73])(
  'compiles flat asks to a loadable layout with disjoint reservations inside bounds (seed %s)',
  (seed) => {
    const scenario = scenarioFixture();
    const { registry, issues } = load(scenario);
    expect(issues).toEqual([]);
    const { layout, reservations } = composeLayout(seed, registry, scenario);
    expect(parse(SiteLayoutSchema, layout)).toEqual(layout);
    expect(layout.buildings).toHaveLength(scenario.asks.length);
    expect(reservations).toHaveLength(scenario.asks.length);
    expect(reservations.some((r) => r.kind === 'start')).toBe(true);
    for (const [i, rect] of reservations.entries()) {
      expect(rect.x0).toBeGreaterThanOrEqual(scenario.bounds.x0);
      expect(rect.z0).toBeGreaterThanOrEqual(scenario.bounds.z0);
      expect(rect.x1).toBeLessThanOrEqual(scenario.bounds.x1);
      expect(rect.z1).toBeLessThanOrEqual(scenario.bounds.z1);
      for (const other of reservations.slice(i + 1)) {
        expect(rect.x1 <= other.x0 || other.x1 <= rect.x0 || rect.z1 <= other.z0 || other.z1 <= rect.z0).toBe(true);
      }
    }
    const site = new AuthoredSite(seed, registry, makeScale(0.5), layout);
    expect(site.spawn.pos).toEqual(layout.player.position);
    expect(site.authoredPlacements).toHaveLength(layout.buildings.length);
  },
);

/** The player's start as the scenario puts it, and as standing inside does. */
const playerBothWays = (
  scenario: ComposedSiteDef,
  registryOf: (site: ComposedSiteDef) => ReturnType<typeof buildRegistry>['registry'],
) =>
  [scenario, { ...scenario, start: { ...scenario.start, stand: 'inside' as const } }].map(
    (site) => composeLayout(11, registryOf(site), site).layout.player,
  );

it('a start that stands inside opens at the same door turned to face into the building', () => {
  const [facingOut, facingIn] = playerBothWays(scenarioFixture(), (site) => load(site).registry);
  expect(facingIn!.position).toEqual(facingOut!.position);
  expect(facingIn!.bearing).toBe((facingOut!.bearing + 180) % 360);
});

it('a start faces by the nearest edge to its door point, which lies between cell centres', () => {
  // On the 3 by 4 footprint this point is 1 block from the west edge and no nearer than 1.5 to any other.
  const facings = (['door', 'inside'] as const).map((stand) => {
    const site: ComposedSiteDef = { ...scenarioFixture(), start: { ask: 'home', stand } };
    const sources = scenarioSources(site);
    const cabin = (sources[0]!.data as ContentFile).templates!.find(({ id }) => id === 'fixture_cabin')!;
    cabin.access!.entrance = [1, 1, 1.5];
    const { layout } = composeLayout(11, buildRegistry(sources).registry, site);
    return (layout.player.bearing - layout.buildings[0]!.rotation + 360) % 360;
  });
  expect(facings).toEqual([270, 90]);
});

it.each([11, 73])('a fixed ask stands at its own position whatever the seed (seed %s)', (seed) => {
  const scenario = scenarioFixture();
  scenario.asks[0] = { ...placeAt(scenario, 0), at: [10, -20] };
  const { registry } = load(scenario);
  const { layout } = composeLayout(seed, registry, scenario);
  expect(layout.buildings[0]?.position[0]).toBe(10);
  expect(layout.buildings[0]?.position[2]).toBe(-20);
});

it('a position the placement snaps to is one the schema accepts as on the grid', () => {
  for (const metres of [-20.2, 10.2, 10.25, 10.75, 0]) {
    expect(onPlacementGrid(snapToPlacementGrid(metres))).toBe(true);
  }
  expect(onPlacementGrid(10.2)).toBe(false);
});

it('rejects a fixed spot off the placement grid rather than moving it', () => {
  const scenario = scenarioFixture();
  const asks = [{ ...placeAt(scenario, 0), at: [10.2, -20.2] }, ...scenario.asks.slice(1)];
  expect(() => parse(ComposedSiteSchema, { ...scenario, asks })).toThrow('the placement grid');
});

it.each(['x0', 'z0'] as const)(
  "rejects a site whose bounds' %s, a compound's origin, is off the placement grid",
  (edge) => {
    const scenario = scenarioFixture();
    const bounds = { ...scenario.bounds, [edge]: scenario.bounds[edge] + PLACEMENT_GRID_METRES / 2 };
    expect(() => parse(ComposedSiteSchema, { ...scenario, bounds })).toThrow('the placement grid');
  },
);

it('appending an ask preserves every earlier placement and reservation', () => {
  const scenario = scenarioFixture();
  const { registry } = load(scenario);
  const earlier = composeLayout(11, registry, scenario);
  scenario.asks.push({ kind: 'place', id: 'extra', template: 'fixture_cabin', supplies: [] });
  const appended = composeLayout(11, registry, scenario);
  expect(appended.layout.buildings.slice(0, -1)).toEqual(earlier.layout.buildings);
  expect(appended.reservations.slice(0, -1)).toEqual(earlier.reservations);
  expect(appended.layout.player).toEqual(earlier.layout.player);
});

it('reports insufficient supply counts at content load, counting each ask once', () => {
  const scenario = scenarioFixture();
  placeAt(scenario, 0).supplies.push('timber');
  scenario.guarantee.timber = scenario.asks.length + 1;
  expect(load(scenario).issues).toContainEqual(
    expect.objectContaining({
      path: expect.stringContaining('.guarantee.timber'),
      message: expect.stringContaining('sources'),
    }),
  );
});

it('passes settlement eligibility down and permits direct templates without eligibility', () => {
  const scenario = scenarioFixture();
  expect(load(scenario).issues).toEqual([]);
  expect(load(scenario, ['fixture_city']).issues).toEqual([]);
  expect(load(scenario, ['other_kind']).issues).toContainEqual(
    expect.objectContaining({
      path: expect.stringContaining('.asks[0].template'),
      message: expect.stringContaining('fixture_city'),
    }),
  );
  for (const index of scenario.asks.keys()) {
    placeAt(scenario, index).settlementKind = 'other_kind';
  }
  expect(load(scenario, ['other_kind']).issues).toEqual([]);
});

const routeAsk = (): PlaceAskDef => ({
  kind: 'place',
  id: 'route',
  template: ROUTE,
  supplies: [],
  distance: {
    from: 'home',
    curve: [
      [10, 1],
      [60, 0],
    ],
  },
});

it('places an ask naming an assembly as a layout building compiled from that assembly', () => {
  const scenario = scenarioFixture();
  scenario.asks.push(routeAsk());
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  expect(composedSiteIssues(registry, scenario)).toEqual([]);
  const { layout } = composeLayout(11, registry, scenario);
  const index = layout.buildings.findIndex(({ template }) => template === ROUTE);
  expect(index).toBeGreaterThanOrEqual(0);
  const placement = new AuthoredSite(11, registry, makeScale(0.5), layout).placements[index]!;
  expect(placement.template.provenance?.some((owner) => owner?.slotPath.startsWith(`${ROUTE}/`))).toBe(true);
});

it('reports an ask naming an assembly its eligibility excludes from the settlement kind', () => {
  const scenario = scenarioFixture();
  scenario.asks.push(routeAsk());
  expect(load(scenario, undefined, false, kitsAdmitting(['other_kind'])).issues).toContainEqual(
    expect.objectContaining({
      path: expect.stringContaining(`.asks[${scenario.asks.length - 1}].template`),
      message: expect.stringContaining(scenario.settlementKind),
    }),
  );
});

// A pool whose only drawable row is the route assembly; the cabin row stays listed at zero weight.
const ROUTE_POOL = 'fixture_ask_pool';
const kitsWithRoutePool = (scenario: ComposedSiteDef): ContentFile => ({
  ...kitsAdmitting([scenario.settlementKind]),
  mapPools: [
    {
      id: ROUTE_POOL,
      choices: [
        { ref: { kind: 'template', id: 'fixture_cabin' }, weight: 0 },
        { ref: { kind: 'assembly', id: ROUTE }, weight: 1 },
      ],
    },
  ],
});

it('places an ask naming a pool as a building drawn from its positive-weight rows', () => {
  const scenario = scenarioFixture();
  const { template: _template, ...route } = routeAsk();
  scenario.asks.push({ ...route, pool: ROUTE_POOL });
  const { registry, issues } = load(scenario, undefined, false, kitsWithRoutePool(scenario));
  expect(issues).toEqual([]);
  expect(composeLayout(11, registry, scenario).layout.buildings.at(-1)?.template).toBe(ROUTE);
});

it('reports a start ask whose pool can draw a building without an entrance', () => {
  const scenario = scenarioFixture();
  const { template: _template, ...home } = placeAt(scenario, 0);
  scenario.asks[0] = { ...home, pool: ROUTE_POOL };
  expect(load(scenario, undefined, false, kitsWithRoutePool(scenario)).issues).toContainEqual(
    expect.objectContaining({
      path: expect.stringContaining('.asks[0].pool'),
      message: expect.stringMatching(new RegExp(`"${ROUTE}".*entrance`)),
    }),
  );
});

it('names the ask when its footprint cannot fit within the content retry budget', () => {
  const scenario = scenarioFixture();
  scenario.bounds = { x0: 0, z0: 0, x1: 1, z1: 1 };
  scenario.placement.attempts = 1;
  const { registry } = load(scenario);
  expect(() => composeLayout(11, registry, scenario)).toThrow('ask "home" did not fit after 1 attempts');
});

const CELL = { x0: 20, z0: 20, x1: 30, z1: 30 };
const cellScenario = (within: typeof CELL): ComposedSiteDef => {
  const scenario = scenarioFixture();
  const { distance: _distance, ...stock } = placeAt(scenario, 1);
  scenario.asks[1] = { ...stock, within };
  return scenario;
};

it('keeps an owned ask and its apron inside its rectangle in every quarter turn', () => {
  const scenario = cellScenario(CELL);
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const turns = new Set<number>();
  // Seeds until every turn has stood, so the property is not met by one lucky rotation.
  for (let seed = 1; turns.size < 4 && seed <= 64; seed++) {
    const { layout, reservations } = composeLayout(seed, registry, scenario);
    const own = reservations.find((reservation) => reservation.ask === 'stock')!;
    expect(own.x0).toBeGreaterThanOrEqual(CELL.x0);
    expect(own.z0).toBeGreaterThanOrEqual(CELL.z0);
    expect(own.x1).toBeLessThanOrEqual(CELL.x1);
    expect(own.z1).toBeLessThanOrEqual(CELL.z1);
    turns.add(layout.buildings[1]!.rotation);
  }
  expect(turns.size).toBe(4);
});

it('refuses an ask too large for its rectangle, naming the ask, rectangle, overhang and what stood before it', () => {
  const within = { x0: 20, z0: 20, x1: 24, z1: 24 };
  const scenario = cellScenario(within);
  const { registry } = load(scenario);
  let refusal: unknown;
  try {
    composeLayout(11, registry, scenario);
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toBeInstanceOf(ComposedSiteRefusal);
  const { message, refused, partial } = refusal as ComposedSiteRefusal;
  expect(message).toMatch(
    // biome-ignore lint/performance/useTopLevelRegex: one throw-message shape, safe to construct per call
    /ask "stock" did not fit after \d+ attempts: ask "stock" footprint with its apron overhangs its rectangle x 20\.\.24, z 20\.\.24 by (west|north|east|south) \d/,
  );
  expect(refused).toMatchObject({ ask: 'stock', within });
  // The last candidate is the footprint whose apron overhung, so grown by the apron it leaves the rectangle.
  const { rect } = refused;
  if (!rect) {
    throw new Error('a refused place ask names its last candidate');
  }
  const apron = scenario.placement.apronMetres;
  expect(
    rect.x0 - apron < within.x0 ||
      rect.z0 - apron < within.z0 ||
      rect.x1 + apron > within.x1 ||
      rect.z1 + apron > within.z1,
  ).toBe(true);
  // The ask placed before the refused one stands in the partial layout and its record, in step.
  expect(partial.composition.buildings).toEqual([expect.objectContaining({ role: 'ask', ask: 'home' })]);
  expect(partial.buildings).toHaveLength(partial.composition.buildings.length);
});

it("spawns the buildings' own markers unless the layout switches them off", () => {
  const scenario = scenarioFixture();
  const { registry, issues } = load(scenario, undefined, true);
  expect(issues).toEqual([]);
  const { layout } = composeLayout(11, registry, scenario);
  const enabled = new AuthoredSite(11, registry, makeScale(0.5), layout);
  const disabled = new AuthoredSite(11, registry, makeScale(0.5), { ...layout, authoredMarkers: false });
  const [x, , z] = layout.player.position;
  const column = [Math.floor(x / 16), Math.floor(z / 16)] as const;
  expect(enabled.actorsIn(...column).length).toBeGreaterThan(0);
  expect(disabled.actorsIn(...column)).toEqual([]);
});

const edgeAnchor = (id: string): ComposedSiteDef['anchors'][number] => ({
  kind: 'edge',
  id,
  minDistance: 40,
  clearOf: ['woodland', 'building'],
  spawnMarginMetres: 2,
  woodlandDensityFloor: 0.1,
});

it('resolves anchors once and gives each wave a named anchor cell without append coupling', () => {
  const scenario = scenarioFixture();
  scenario.anchors = [edgeAnchor('approach_a'), edgeAnchor('approach_b')];
  scenario.eventRules = [
    {
      id: 'first',
      trigger: { kind: 'elapsed', afterGameHours: gameHours(1) },
      conditions: [],
      effects: [
        {
          kind: 'releaseHorde',
          members: [{ actor: 'fixture_settlement_actor', count: 1 }],
          at: ['approach_a', 'approach_b'],
        },
      ],
    },
    {
      id: 'second',
      trigger: { kind: 'elapsed', afterGameHours: gameHours(2) },
      conditions: [],
      effects: [{ kind: 'releaseHorde', members: [{ actor: 'fixture_settlement_actor', count: 1 }], at: 'approach_b' }],
    },
  ];
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const resolved = composeLayout(11, registry, scenario);
  expect(Object.keys(resolved.anchors).length).toBe(scenario.anchors.length);
  expect(resolved.eventRules.length).toBe(scenario.eventRules.length);
  for (const anchor of scenario.anchors) {
    const cell = resolved.anchors[anchor.id]!;
    expect(
      Math.hypot(
        cell[0] * 0.5 - resolved.layout.player.position[0],
        cell[2] * 0.5 - resolved.layout.player.position[2],
      ),
    ).toBeGreaterThanOrEqual(anchor.minDistance);
    expect(
      anchorCleared(anchor, [cell[0], cell[2]], resolved.layout, {
        reservations: resolved.reservations.filter((r) => r.ask !== anchor.id),
        densityAt: () => 0,
      }),
    ).toBe(true);
    expect(resolved.reservations.some((r) => r.ask === anchor.id && r.kind === 'anchor')).toBe(true);
  }
  for (const rule of resolved.eventRules) {
    for (const effect of rule.effects) {
      expect(Object.values(resolved.anchors)).toContainEqual(effect.at);
    }
  }
  expect(resolved.eventRules[1]!.effects[0]!.at).toEqual(resolved.anchors.approach_b);
  scenario.anchors.push(edgeAnchor('extra'));
  scenario.eventRules.push({ ...scenario.eventRules[0]!, id: 'later' });
  const appended = composeLayout(11, registry, scenario);
  for (const [id, cell] of Object.entries(resolved.anchors)) {
    expect(appended.anchors[id]).toEqual(cell);
  }
  expect(appended.eventRules.slice(0, resolved.eventRules.length)).toEqual(resolved.eventRules);
});

it('keeps each side-constrained arrival anchor on its authored edge', () => {
  const scenario = scenarioFixture();
  scenario.anchors = (['n', 'e', 's', 'w'] as const).map((side) => ({
    ...edgeAnchor(side),
    kind: 'edge',
    side,
  }));
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const { anchors } = composeLayout(11, registry, scenario);
  expect(anchors.n![2] * 0.5).toBe(scenario.bounds.z0);
  expect(anchors.e![0] * 0.5).toBe(scenario.bounds.x1 - 0.5);
  expect(anchors.s![2] * 0.5).toBe(scenario.bounds.z1 - 0.5);
  expect(anchors.w![0] * 0.5).toBe(scenario.bounds.x0);
});

it('enforces cell-anchor clearance classes and distance rather than silently relocating it', () => {
  const scenario = scenarioFixture();
  const { registry } = load(scenario);
  const composed = composeLayout(11, registry, scenario);
  const home = composed.layout.player.position;
  const at: [number, number, number] = home.map((v) => v * 2) as [number, number, number];
  const anchor = { ...edgeAnchor('blocked'), kind: 'cell' as const, at, minDistance: 0 };
  const column: [number, number] = [at[0], at[2]];
  expect(
    anchorCleared(anchor, column, composed.layout, { reservations: composed.reservations, densityAt: () => 0 }),
  ).toBe(false);
  expect(
    anchorCleared({ ...anchor, clearOf: [] }, column, composed.layout, {
      reservations: composed.reservations,
      densityAt: () => 0,
    }),
  ).toBe(true);
  expect(
    anchorCleared({ ...anchor, minDistance: 1, clearOf: [] }, column, composed.layout, {
      reservations: [],
      densityAt: () => 0,
    }),
  ).toBe(false);
  const layout = {
    ...composed.layout,
    woodlands: [
      {
        polygon: [
          [-80, -80],
          [80, -80],
          [80, 80],
          [-80, 80],
        ] as [number, number][],
        profile: 'woodland',
      },
    ],
  };
  expect(anchorCleared(anchor, column, layout, { reservations: [], densityAt: () => 0.8 })).toBe(false);
  expect(
    anchorCleared({ ...anchor, woodlandDensityFloor: 0.9 }, column, layout, { reservations: [], densityAt: () => 0.8 }),
  ).toBe(true);
  scenario.anchors = [anchor];
  expect(() => composeLayout(11, registry, scenario)).toThrow('anchor "blocked" could not resolve');
  anchor.clearOf = [];
  expect(composeLayout(11, registry, scenario).anchors.blocked).toEqual(at);
});

it('admits composed anchors against resolved low-density cover before applying their own exclusion', () => {
  const scenario = scenarioFixture();
  const { registry } = load(scenario);
  const tuning = [...registry.siteGeneration.values()][0]!;
  tuning.vegetation.openDensity = 0.3;
  tuning.vegetation.forestDensityField = { wavelengthMetres: 8, seedSalt: 0, floor: 1, gain: 0, ceiling: 1 };
  tuning.vegetation.regionProfiles = {
    forest: { density: 1, treeMix: ['broadleaf'] },
    field: { density: 0, treeMix: ['young'] },
  };
  const polygon: [number, number][] = [
    [-80, -80],
    [80, -80],
    [80, 80],
    [-80, 80],
  ];
  scenario.woodlands = [
    { polygon, profile: 'forest' },
    { polygon, profile: 'field' },
  ];
  scenario.anchors = [
    { ...edgeAnchor('field-arrival'), kind: 'cell', at: [-158, 1, -158], minDistance: 0, clearOf: ['woodland'] },
  ];
  const result = composeLayout(11, registry, scenario);
  expect(result.layout.woodlands).toEqual(scenario.woodlands);
  expect(result.anchors['field-arrival']).toEqual(
    scenario.anchors[0]!.kind === 'cell' ? scenario.anchors[0]!.at : undefined,
  );
  scenario.woodlands = scenario.woodlands.slice(0, 1);
  expect(() => composeLayout(11, registry, scenario)).toThrow('anchor "field-arrival" could not resolve');
});

it('admits composed anchors against the cover its relief rules give, and keeps the rules in the composed layout', () => {
  const scenario = scenarioFixture();
  const { registry } = load(scenario);
  const tuning = [...registry.siteGeneration.values()][0]!;
  tuning.vegetation.forestDensityField = { wavelengthMetres: 8, seedSalt: 0, floor: 1, gain: 0, ceiling: 1 };
  tuning.vegetation.regionProfiles = {
    forest: { density: 1, treeMix: ['broadleaf'] },
    field: { density: 0, treeMix: ['young'] },
  };
  const coverOf = (profile: string): NonNullable<ComposedSiteDef['cover']> => ({
    slopeStepMetres: 2,
    breakup: { wavelengthMetres: 40, heightMetres: 0, slope: 0, waterMetres: 0 },
    rules: [{ id: 'all', classes: [profile] }],
  });
  scenario.cover = coverOf('field');
  scenario.anchors = [
    { ...edgeAnchor('field-arrival'), kind: 'cell', at: [-158, 1, -158], minDistance: 0, clearOf: ['woodland'] },
  ];
  const result = composeLayout(11, registry, scenario);
  expect(result.layout.cover).toEqual(scenario.cover);
  expect(result.anchors['field-arrival']).toBeDefined();
  scenario.cover = coverOf('forest');
  expect(() => composeLayout(11, registry, scenario)).toThrow('anchor "field-arrival" could not resolve');
});

it('rejects missing and duplicate anchor references at load and never accepts wave cells', () => {
  const scenario = scenarioFixture();
  scenario.anchors = [edgeAnchor('same'), edgeAnchor('same')];
  scenario.eventRules = [
    {
      id: 'wave',
      trigger: { kind: 'elapsed', afterGameHours: gameHours(1) },
      conditions: [],
      effects: [{ kind: 'releaseHorde', members: [{ actor: 'fixture_settlement_actor', count: 1 }], at: 'missing' }],
    },
  ];
  const { issues } = load(scenario);
  expect(issues).toContainEqual(expect.objectContaining({ path: expect.stringContaining('.anchors[1].id') }));
  expect(issues).toContainEqual(
    expect.objectContaining({ path: expect.stringContaining('.eventRules[0].effects[0].at') }),
  );
  expect(() =>
    parse(ComposedSiteSchema, {
      ...scenario,
      eventRules: [
        {
          ...scenario.eventRules[0],
          effects: [
            { kind: 'releaseHorde', members: [{ actor: 'fixture_settlement_actor', count: 1 }], at: [0, 1, 0] },
          ],
        },
      ],
    }),
  ).toThrow();
});

/** A director as content authors it, in hours; fixture tuning only. */
const wavesFixture = (change: Record<string, unknown> = {}) => ({
  edges: ['approach_a'],
  horizonGameHours: 72,
  slotGameHours: 24,
  threat: [{ atGameHours: 0, threat: 4 }],
  beats: [
    {
      id: 'probe',
      firstSlot: 0,
      gaps: [{ slots: 1, weight: 1 }],
      share: [0.5, 1],
      within: { fromGameHours: 12, toGameHours: 20 },
    },
  ],
  roster: [{ actor: 'fixture_settlement_actor', cost: 1, unlockGameHours: 0 }],
  ...change,
});

const withWaves = (waves: ReturnType<typeof wavesFixture>, change: Partial<ComposedSiteDef> = {}): ComposedSiteDef =>
  ({ ...scenarioFixture(), anchors: [edgeAnchor('approach_a')], waves, ...change }) as ComposedSiteDef;

it('appends the director’s waves to the compiled rules, each released at an edge anchor', () => {
  const scenario = withWaves(wavesFixture());
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const admitted = registry.scenarios.get(scenario.id) as ComposedSiteDef;
  const { eventRules, anchors } = composeLayout(11, registry, admitted);
  const waves = eventRules.filter(({ id }) => id.startsWith('wave:'));
  expect(waves.length).toBeGreaterThan(0);
  for (const rule of waves) {
    for (const effect of rule.effects) {
      expect(effect.at).toEqual(anchors.approach_a);
    }
  }
});

// The scenario row holds only the authored rules; the director's waves exist only in the composition, so the factory
// must run on the rules the site composed.
it('starts a composed site through the world factory on the spawn and event rules the composer lays out', () => {
  const scenario = withWaves(wavesFixture());
  const loaded = load(scenario);
  expect(loaded.issues).toEqual([]);
  const admitted = loaded.registry.scenarios.get(scenario.id) as ComposedSiteDef;
  const original = configFromUrl();
  // The fixture content claims no graphics tuning, which the factory's streamer reads.
  const registry = { ...loaded.registry, graphics: original.content.registry.graphics };
  const config = {
    ...original,
    seed: 11,
    site: admitted.id,
    startId: fixtureStartRow().id,
    content: { ...original.content, registry, issues: [] },
  };
  const setup = createWorldSetup(config, new ChunkMeshes(config.scale.blockSize, registry), quietMesherSource());
  const { layout, eventRules } = composeLayout(config.seed, registry, admitted);
  expect(eventRules.length).toBeGreaterThan(admitted.eventRules.length);
  expect(setup.spawn.pos).toEqual(layout.player.position);
  expect(setup.site?.eventRules).toEqual(eventRules);
  expect(setup.scenario?.eventRules).toEqual(eventRules);
});

it.each([
  ['no horde count budget', {}, { hordeCountBudget: undefined }, ['.waves', 'needs an authored horde count budget']],
  ['an unknown edge anchor', { edges: ['missing'] }, {}, ['.waves.edges[0]', 'no anchor "missing"']],
  [
    'an unknown roster actor',
    { roster: [{ actor: 'missing_actor', cost: 1, unlockGameHours: 0 }] },
    {},
    ['.waves.roster[0].actor', 'no actor type'],
  ],
  [
    'a roster row that unlocks after the last wave can arrive',
    { roster: [{ actor: 'fixture_settlement_actor', cost: 1, unlockGameHours: 120 }] },
    {},
    ['.waves.roster[0].unlockGameHours', 'unlocks after the last wave'],
  ],
  [
    'a roster row no wave can afford',
    { roster: [{ actor: 'fixture_settlement_actor', cost: 5, unlockGameHours: 0 }] },
    {},
    ['.waves.roster[0].cost', 'no wave can afford it'],
  ],
  [
    'a roster row allowed more than the horde count budget',
    { roster: [{ actor: 'fixture_settlement_actor', cost: 1, unlockGameHours: 0, most: 2 }] },
    {},
    ['.waves.roster[0].most', 'exceeds horde count budget'],
  ],
  [
    'an arrival past its slot',
    {
      beats: [
        {
          id: 'probe',
          firstSlot: 0,
          gaps: [{ slots: 1, weight: 1 }],
          share: [0.5, 1],
          within: { fromGameHours: 12, toGameHours: 30 },
        },
      ],
    },
    {},
    ['.waves.beats[0].within.toGameHours', 'inside the slot'],
  ],
  [
    'a phase deadline on a beat with no phases',
    { beats: [{ ...wavesFixture().beats[0]!, phasesUntilGameHours: 24 }] },
    {},
    ['.waves.beats[0].phasesUntilGameHours', 'needs phases'],
  ],
  [
    'a held window on a beat with no phases',
    { beats: [{ ...wavesFixture().beats[0]!, heldWithin: { fromGameHours: 1, toGameHours: 2 } }] },
    {},
    ['.waves.beats[0].heldWithin', 'needs phases'],
  ],
  [
    'a held arrival past its slot',
    {
      beats: [{ ...wavesFixture().beats[0]!, phases: ['night'], heldWithin: { fromGameHours: 12, toGameHours: 30 } }],
    },
    {},
    ['.waves.beats[0].heldWithin.toGameHours', 'inside the slot'],
  ],
] as const)('rejects a wave director with %s', (_label, change, scenarioChange, [pathEnd, message]) => {
  const scenario = withWaves(wavesFixture(change), scenarioChange);
  const { registry, issues } = load(scenario);
  expect(issues.some(({ path, message: text }) => path.endsWith(pathEnd) && text.includes(message))).toBe(true);
  expect(registry.scenarios.has(scenario.id)).toBe(false);
});

it('rejects distance references that are missing or not earlier in authored order', () => {
  const scenario = scenarioFixture();
  placeAt(scenario, 0).distance = {
    from: 'stock',
    curve: [
      [0, 1],
      [40, 1],
    ],
  };
  expect(load(scenario).issues).toContainEqual(
    expect.objectContaining({ path: expect.stringContaining('.asks[0].distance.from') }),
  );
});

// A two-compound site joined by one dirt road: the fixture kit's road assemblies and profile (see
// `packages/deadvox/test/fixtures/jsonnet/map-kits.jsonnet`, `roadProfiles`).
const roadScenario = (links: ComposedSiteDef['links']): ComposedSiteDef => {
  const base = scenarioFixture();
  return {
    ...base,
    id: 'fixture_roads',
    start: { ask: 'homestead', stand: 'door' },
    asks: [
      { kind: 'place', id: 'homestead', template: 'fixture_homestead', supplies: [] },
      {
        kind: 'place',
        id: 'barn',
        template: 'fixture_barn',
        supplies: [],
        distance: {
          from: 'homestead',
          curve: [
            [6, 3],
            [16, 3],
            [30, 0],
          ],
        },
      },
    ],
    guarantee: {},
    links,
  };
};
const LANE: ComposedSiteDef['links'] = [
  {
    id: 'lane',
    from: { ask: 'homestead', port: 'gate' },
    to: { ask: 'barn', port: 'gate' },
    transition: { assembly: 'fixture_corner', gate: 'gate', outward: 'outward' },
  },
];
const roadFixture = () => {
  const scenario = roadScenario(LANE);
  return { scenario, ...composeRoads(scenario, true) };
};
const composeRoads = (
  scenario: ComposedSiteDef,
  clean = false,
  kits: ContentFile = kitsAdmitting([scenario.settlementKind]),
) => {
  const sources = [
    ...fixtureScenarioSources(),
    { source: 'fixture-kits.json', data: kits },
    {
      source: 'fixture-roads.json',
      data: { scenarios: [scenario], starts: [fixtureStartRow(null, { site: scenario.id })] },
    },
  ];
  const { registry, issues } = buildRegistry(sources);
  if (clean && issues.length > 0) {
    throw new Error(`fixture scenario did not load cleanly: ${JSON.stringify(issues)}`);
  }
  return { registry };
};
const gatePort = (
  context: { registry: ReturnType<typeof buildRegistry>['registry']; seed: number; layout: SiteLayoutDef },
  index: number,
  id: string,
) => {
  const building = context.layout.buildings[index]!;
  const placement = placementOf(
    context.registry,
    building,
    context.layout.lootContext,
    layoutBuildingSite(context.seed, context.layout, index),
  );
  const port = placement.template.ports!.find((candidate) => candidate.id === id)!;
  return placedPort(placement, port);
};

/** A world point in metres turned back into a placement's own template coordinates. */
const localOf = (placement: Placement, [wx, wy, wz]: readonly [number, number, number]): Vec3 => {
  const u = wx / 0.5 - placement.origin[0] - 0.5;
  const v = wz / 0.5 - placement.origin[2] - 0.5;
  const [sx, , sz] = placement.template.size;
  switch (placement.turn) {
    case 1:
      return [v + 0.5, wy / 0.5 - placement.origin[1], sz - 0.5 - u];
    case 2:
      return [sx - 0.5 - u, wy / 0.5 - placement.origin[1], sz - 0.5 - v];
    case 3:
      return [sx - 0.5 - v, wy / 0.5 - placement.origin[1], u + 0.5];
    default:
      return [u + 0.5, wy / 0.5 - placement.origin[1], v + 0.5];
  }
};

/** The template cell a world cell's centre lands in, or undefined when it leaves the template. */
const localCellOf = (placement: Placement, cell: readonly [number, number, number]): Vec3 | undefined => {
  const local = localOf(placement, [(cell[0] + 0.5) * 0.5, (cell[1] + 0.5) * 0.5, (cell[2] + 0.5) * 0.5]);
  const point: Vec3 = [Math.floor(local[0]), Math.floor(local[1]), Math.floor(local[2])];
  const [sx, sy, sz] = placement.template.size;
  const extents = [sx, sy, sz];
  return point.every((value, axis) => value >= 0 && value < extents[axis]!) ? point : undefined;
};

interface PassageOwner {
  rect: ReturnType<typeof buildingFootprint>;
  placement: Placement;
}

/** The placement whose footprint holds a world cell's centre, or undefined for open ground. */
const ownerOfCell = (owners: readonly PassageOwner[], bx: number, bz: number): PassageOwner | undefined => {
  const [mx, mz] = [(bx + 0.5) * 0.5, (bz + 0.5) * 0.5];
  return owners.find(({ rect }) => mx >= rect.x0 && mx < rect.x1 && mz >= rect.z0 && mz < rect.z1);
};

/** The world cells a standing body occupies at a feet position in metres, as (air columns, support columns). */
const bodyColumns = (
  x: number,
  z: number,
): { air: readonly (readonly [number, number])[]; support: readonly (readonly [number, number])[] } => {
  const columns: [number, number][] = [];
  for (let bz = Math.floor(z / 0.5 - STAIR_BODY_HALF_WIDTH); bz < Math.ceil(z / 0.5 + STAIR_BODY_HALF_WIDTH); bz++) {
    for (let bx = Math.floor(x / 0.5 - STAIR_BODY_HALF_WIDTH); bx < Math.ceil(x / 0.5 + STAIR_BODY_HALF_WIDTH); bx++) {
      columns.push([bx, bz]);
    }
  }
  return { air: columns, support: columns };
};

/** Whether a template cell is owned air: marked as the piece's own and not a solid block. */
const ownedAir = (
  registry: ReturnType<typeof buildRegistry>['registry'],
  template: Placement['template'],
  cell: Vec3,
): boolean => {
  const [sx, , sz] = template.size;
  const index = cell[0] + sx * (cell[2] + sz * cell[1]);
  return template.ownership?.[index] !== 0 && registry.blocks[template.blocks[index] ?? 0]?.solid !== true;
};

/** Findings for the body cells a sample needs at a seam: each overlapped placement must hold owned air there. */
const composedAirFindings = ({
  owners,
  registry,
  x,
  feet,
  z,
}: {
  owners: readonly PassageOwner[];
  registry: ReturnType<typeof buildRegistry>['registry'];
  x: number;
  feet: number;
  z: number;
}): string[] => {
  const findings: string[] = [];
  for (const [bx, bz] of bodyColumns(x, z).air) {
    const owner = ownerOfCell(owners, bx, bz);
    if (!owner) {
      continue;
    }
    for (let y = Math.floor(feet / 0.5); y < Math.ceil(feet / 0.5 + STAIR_BODY_HEIGHT); y++) {
      const local = localCellOf(owner.placement, [bx, y, bz]);
      if (!(local && ownedAir(registry, owner.placement.template, local))) {
        findings.push(
          `cell ${bx},${y},${bz} blocked in ${owner.placement.template.id} at ${local?.join(',') ?? 'edge'}`,
        );
      }
    }
  }
  return findings;
};

/** Whether anything under the body holds it up: a solid template cell, or flat open ground on the road's level. */
const composedSupported = ({
  owners,
  registry,
  x,
  feet,
  z,
  flatGround,
}: {
  owners: readonly PassageOwner[];
  registry: ReturnType<typeof buildRegistry>['registry'];
  x: number;
  feet: number;
  z: number;
  flatGround: (bx: number, bz: number) => boolean;
}): boolean => {
  const y = Math.floor(feet / 0.5) - 1;
  for (const [bx, bz] of bodyColumns(x, z).support) {
    const owner = ownerOfCell(owners, bx, bz);
    if (owner) {
      const local = localCellOf(owner.placement, [bx, y, bz]);
      const [sx, , sz] = owner.placement.template.size;
      if (
        local &&
        registry.blocks[owner.placement.template.blocks[local[0] + sx * (local[2] + sz * local[1])] ?? 0]?.solid ===
          true
      ) {
        return true;
      }
    } else if (flatGround(bx, bz)) {
      return true;
    }
  }
  return false;
};

// Seed 11 places the homestead at rotation 180 (gate opening west) and seed 73 at rotation 0 (gate opening
// east), so the pair covers the gate mate from opposite facings.
it.each([11, 73])('fulfils a link with mated gates, docked transitions and a drawn track (seed %s)', (seed) => {
  const { scenario, registry } = roadFixture();
  const { layout, reservations } = composeLayout(seed, registry, scenario);
  const placed = { registry, seed, layout };
  expect(parse(SiteLayoutSchema, layout)).toEqual(layout);
  expect(layout.buildings.map((building) => building.template)).toEqual([
    'fixture_homestead',
    'fixture_barn',
    'fixture_corner',
    'fixture_corner',
  ]);
  // The docked transitions mate their compound gates point for point, which only a real rotation achieves.
  const homesteadGate = gatePort(placed, 0, 'gate');
  const barnGate = gatePort(placed, 1, 'gate');
  const cornerA = gatePort(placed, 2, 'gate');
  const cornerB = gatePort(placed, 3, 'gate');
  expect(portsMate(homesteadGate, cornerA)).toBe(true);
  expect(portsMate(barnGate, cornerB)).toBe(true);
  // The track draws from the homestead's gate mouth to the barn's, at the profile's width.
  const track = layout.tracks[0]!;
  expect(track).toBeDefined();
  expect(track.width).toBe(1);
  expect(track.surface).toBe('fixture_floor');
  expect(track.points[0]).toEqual([homesteadGate.at[0] * 0.5, homesteadGate.at[2] * 0.5]);
  expect(track.points.at(-1)).toEqual([barnGate.at[0] * 0.5, barnGate.at[2] * 0.5]);
  // The road's own ground is reserved for it, named for the link.
  expect(reservations.filter((rect) => rect.kind === 'track' && rect.ask === 'lane').length).toBeGreaterThanOrEqual(3);
  // The start stands just outside its compound's road gate, facing along the road.
  const facing = homesteadGate.facing as 'n' | 'e' | 's' | 'w';
  const normal = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] }[facing]!;
  expect(layout.player.position).toEqual([
    (homesteadGate.at[0] + normal[0]!) * 0.5,
    homesteadGate.at[1] * 0.5,
    (homesteadGate.at[2] + normal[1]!) * 0.5,
  ]);
  expect(layout.player.bearing).toBe({ n: 0, e: 90, s: 180, w: 270 }[facing]);
  const site = new AuthoredSite(seed, registry, makeScale(0.5), layout);
  expect(site.authoredPlacements).toHaveLength(layout.buildings.length);
});

it("orients a transition's route from the gate mouth to the outward mouth however it was authored", () => {
  const scenario = roadScenario(LANE);
  const kits = structuredClone(kitsAdmitting([scenario.settlementKind]));
  // The corner's route authored mouth-to-mouth the other way round must still draw the track gate to gate.
  const bend = kits.mapPieces!.find((piece) => piece.id === 'road_bend')!;
  bend.route = [...bend.route!].reverse();
  const { registry } = composeRoads(scenario, true, kits);
  const { layout } = composeLayout(11, registry, scenario);
  const placed = { registry, seed: 11, layout };
  const homesteadGate = gatePort(placed, 0, 'gate');
  const barnGate = gatePort(placed, 1, 'gate');
  const [track] = layout.tracks;
  expect(track?.points[0]).toEqual([homesteadGate.at[0] * 0.5, homesteadGate.at[2] * 0.5]);
  expect(track?.points.at(-1)).toEqual([barnGate.at[0] * 0.5, barnGate.at[2] * 0.5]);
});

/** Findings for one sample of the drawn road: whole-body standing where one placement holds the body,
 * composed cell-by-cell air and support wherever it straddles boundaries, and flat open ground beyond them. */
const passageSampleFindings = ({
  owners,
  registry,
  ground,
  level,
  x,
  feet,
  z,
}: {
  owners: readonly PassageOwner[];
  registry: ReturnType<typeof buildRegistry>['registry'];
  ground: ReturnType<typeof createAuthoredGround>;
  level: number;
  x: number;
  feet: number;
  z: number;
}): { findings: string[]; kind: 'inside' | 'seam' | 'open' } => {
  const findings: string[] = [];
  const bodyHalf = 0.3;
  const flatGround = (bx: number, bz: number): boolean => ground.height(bx, bz, 999_999) === level;
  const wholeOwners = owners.filter(
    ({ rect }) => x > rect.x0 + bodyHalf && x < rect.x1 - bodyHalf && z > rect.z0 + bodyHalf && z < rect.z1 - bodyHalf,
  );
  const overlapping = owners.filter(
    ({ rect }) => x + bodyHalf > rect.x0 && x - bodyHalf < rect.x1 && z + bodyHalf > rect.z0 && z - bodyHalf < rect.z1,
  );
  for (const { placement } of wholeOwners) {
    const local = localOf(placement, [x, feet, z]);
    if (!templateBodySpace(registry, placement.template).standing(local)) {
      findings.push(`no standing at ${JSON.stringify(local)} of ${placement.template.id}`);
    }
  }
  findings.push(...composedAirFindings({ owners, registry, x, feet, z }));
  if (!composedSupported({ owners, registry, x, feet, z, flatGround })) {
    findings.push('nothing solid or flat holds the body up');
  }
  if (overlapping.length === 0 && !flatGround(Math.floor(x * 2), Math.floor(z * 2))) {
    // Between the compounds the road crosses open ground, which the authored surface holds level with the
    // gates whatever the natural terrain would say.
    findings.push(`open ground not flat under ${x},${z}`);
  }
  let kind: 'inside' | 'seam' | 'open' = 'open';
  if (wholeOwners.length > 0) {
    kind = 'inside';
  } else if (overlapping.length > 0) {
    // A body straddling a placement boundary is held by both owners' composed geometry, which no single
    // template's own body space can see.
    kind = 'seam';
  }
  return { findings, kind };
};

it('a start that stands inside faces into its building even when a road leaves its gate', () => {
  const [facingOut, facingIn] = playerBothWays(roadScenario(LANE), (site) => composeRoads(site, true).registry);
  expect(facingIn!.position).toEqual(facingOut!.position);
  expect(facingIn!.bearing).toBe((facingOut!.bearing + 180) % 360);
});

it('proves a continuous standing passage along the joined road across gates, transitions and terrain', () => {
  const { scenario, registry } = roadFixture();
  const seed = 11;
  const { layout } = composeLayout(seed, registry, scenario);
  const [track] = layout.tracks;
  expect(track).toBeDefined();
  const placements = layout.buildings.map((building, index) =>
    placementOf(registry, building, layout.lootContext, layoutBuildingSite(seed, layout, index)),
  );
  const rects = layout.buildings.map((building, index) => ({
    rect: buildingFootprint(registry, building),
    placement: placements[index]!,
  }));
  const tuning = claimed(registry.siteGeneration, 'authoredSite');
  const ground = createAuthoredGround({
    blockSize: 0.5,
    seed,
    topography: tuning!.topography,
    layout,
    protectedOutlines: rects.map(({ rect }) => rect),
    spawnPoints: [],
    lots: layout.buildings.map((building, index) => lotOf(building, rects[index]!.rect)),
    tracks: layout.tracks.map(({ points, width, surface }) => ({
      points,
      width,
      surface: registry.blockIds.get(surface),
    })),
    paving: [],
    approaches: [],
    catalogue: undefined,
  });
  // The route fixtures walk at template height 1, half a metre above the ground storey.
  const feet = 0.5;
  const findings: string[] = [];
  const kinds = { inside: 0, seam: 0, open: 0 };
  for (let index = 1; index < track!.points.length; index++) {
    const from = track!.points[index - 1]!;
    const to = track!.points[index]!;
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const steps = Math.max(1, Math.ceil(length / 0.25));
    for (let step = 0; step <= steps; step++) {
      const [x, z] = [from[0] + ((to[0] - from[0]) * step) / steps, from[1] + ((to[1] - from[1]) * step) / steps];
      const sample = passageSampleFindings({
        owners: rects,
        registry,
        ground,
        level: layout.ground / 0.5,
        x,
        feet,
        z,
      });
      kinds[sample.kind] += 1;
      findings.push(...sample.findings.map((finding) => `${finding} (at ${x},${z})`));
    }
  }
  expect(findings.join('; ')).toBe('');
  // The passage must cross through placements, across their boundary seams and over open ground, or the
  // sample loop proved nothing.
  expect(kinds.inside).toBeGreaterThan(0);
  expect(kinds.seam).toBeGreaterThan(0);
  expect(kinds.open).toBeGreaterThan(0);
});

it('refuses a destination the road cannot join, naming the link, profile and transition', () => {
  const scenario = roadScenario([LANE[0]!, { ...LANE[0]!, id: 'lane_too' }]);
  const { registry } = composeRoads(scenario);
  expect(() => composeLayout(11, registry, scenario)).toThrow(
    // biome-ignore lint/performance/useTopLevelRegex: one throw-message shape, safe to construct per call
    /ask "barn" did not fit after \d+ attempts: link "lane_too" cannot join ask "homestead" port "gate" to ask "barn" port "gate" through road profile "fixture_road" with transition "fixture_corner" \(fixture-kits\.json:mapAssemblies\[/,
  );
});

it('refuses a source ask whose road cannot leave, naming the same whole link contract', () => {
  // Bounds with room for the compound alone in every rotation leave no room for the docked transition and its
  // lead beside any gate, so the source ask exhausts its attempts for the link's own reason.
  const scenario = {
    ...roadScenario(LANE),
    bounds: { x0: 0, z0: 0, x1: 4, z1: 4 },
    placement: { apronMetres: 0, attempts: 20 },
  };
  const { registry } = composeRoads(scenario);
  expect(() => composeLayout(11, registry, scenario)).toThrow(
    // biome-ignore lint/performance/useTopLevelRegex: one throw-message shape, safe to construct per call
    /ask "homestead" did not fit after 20 attempts: link "lane" cannot join ask "homestead" port "gate" to ask "barn" port "gate" through road profile "fixture_road" with transition "fixture_corner" \(fixture-kits\.json:mapAssemblies\[\d+\]\): no room beside ask "homestead" for the road to leave/,
  );
});

it('refuses an ask whose rectangle holds its apron but not the transition docked at its gate', () => {
  // The barn is 2 m square from a fixed corner, so it covers the same square in every turn; a 1 m apron fits the 5 m
  // rectangle centred on it, but the 2 m transition docked at its gate reaches 3 m from that centre.
  const base = roadScenario(LANE);
  const { distance: _distance, ...barn } = placeAt(base, 1);
  const scenario: ComposedSiteDef = {
    ...base,
    placement: { ...base.placement, apronMetres: 1 },
    asks: [
      { ...placeAt(base, 0), at: [-20, 0] },
      { ...barn, at: [20, 0], within: { x0: 18.5, z0: -1.5, x1: 23.5, z1: 3.5 } },
    ],
  };
  const { registry } = composeRoads(scenario, true);
  expect(() => composeLayout(11, registry, scenario)).toThrow(
    // biome-ignore lint/performance/useTopLevelRegex: one throw-message shape, safe to construct per call
    /ask "barn" did not fit after \d+ attempts: ask "barn" transition "fixture_corner" of link "lane" overhangs its rectangle x 18\.5\.\.23\.5, z -1\.5\.\.3\.5 by (west|north|east|south) 0\.5 m$/,
  );
  // The same site without the rectangle joins, so the transition alone is what refuses.
  const unowned: ComposedSiteDef = { ...scenario, asks: [placeAt(scenario, 0), { ...barn, at: [20, 0] }] };
  expect(() => composeLayout(11, composeRoads(unowned, true).registry, unowned)).not.toThrow();
});

it('rejects a transition whose route joins ports other than the named gate and outward', () => {
  const kits = structuredClone(kitsAdmitting(['fixture_city']));
  const bend = kits.mapPieces!.find((piece) => piece.id === 'road_bend')!;
  bend.ports.push({
    id: 'side',
    type: 'fixture_road',
    facing: 'e',
    at: [4, 1, 2],
    traversal: 'walk',
    aperture: [2, 4],
    clearance: { min: [2, 1, 1], size: [2, 4, 2] },
    standing: [3, 1, 2],
  });
  const corner = kits.mapAssemblies!.find((assembly) => assembly.id === 'fixture_corner')!;
  corner.ports.push({ id: 'side', slot: 'body', port: 'side' });
  const scenario = roadScenario([{ ...LANE[0]!, transition: { ...LANE[0]!.transition, gate: 'side' } }]);
  const { registry } = composeRoads(scenario, false, kits);
  expect(composedSiteIssues(registry, scenario)).toContainEqual([
    '.links[0].transition',
    'transition "fixture_corner" needs a route between ports "side" and "outward"',
  ]);
});

it('refuses at load a link whose ask can draw a building without its gate', () => {
  const kits = structuredClone(kitsAdmitting(['fixture_city']));
  kits.mapPools = [
    ...(kits.mapPools ?? []),
    {
      id: 'fixture_mixed',
      choices: [
        { ref: { kind: 'assembly', id: 'fixture_homestead' }, weight: 1 },
        { ref: { kind: 'piece', id: 'room_a' }, weight: 1 },
      ],
    },
  ];
  const scenario = roadScenario(LANE);
  scenario.asks[0] = { kind: 'place', id: 'homestead', pool: 'fixture_mixed', supplies: [] };
  const { registry } = composeRoads(scenario, false, kits);
  expect(composedSiteIssues(registry, scenario)).toContainEqual([
    '.links[0].from.ask',
    'link "lane" endpoint "homestead" must place an assembly carrying gate "gate", not "room_a"',
  ]);
});

it('rejects link endpoints that name no placed road gate', () => {
  const scenario = roadScenario([{ ...LANE[0]!, from: { ...LANE[0]!.from, port: 'nope' } }]);
  const { registry } = composeRoads(scenario);
  const issues = composedSiteIssues(registry, scenario);
  expect(issues).toContainEqual(['.links[0].from.port', expect.any(String)]);
  expect(issues.some(([path]) => path === '.links[0].from.port' || path.startsWith('.links'))).toBe(true);
});

it('rejects a link whose asks are not in placement order', () => {
  const scenario = roadScenario([
    { ...LANE[0]!, from: { ask: 'barn', port: 'gate' }, to: { ask: 'homestead', port: 'gate' } },
  ]);
  const { registry } = composeRoads(scenario);
  expect(composedSiteIssues(registry, scenario)).toContainEqual([
    '.links[0].from.ask',
    'link "lane" must leave an ask placed before "homestead"',
  ]);
});

it('rejects a transition that shares no road profile with the gates', () => {
  const scenario = roadScenario(LANE);
  const kits = structuredClone(kitsAdmitting([scenario.settlementKind]));
  const bend = kits.mapPieces!.find((piece) => piece.id === 'road_bend')!;
  for (const port of bend.ports) {
    port.type = 'corridor';
  }
  const { registry } = composeRoads(scenario, false, kits);
  expect(composedSiteIssues(registry, scenario)).toContainEqual([
    '.links[0].transition',
    'link "lane" gates and transition "fixture_corner" must share one walk road profile and aperture',
  ]);
});

it('rejects a transition with no route through it', () => {
  const scenario = roadScenario([
    {
      ...LANE[0]!,
      transition: { ...LANE[0]!.transition, assembly: 'fixture_homestead', gate: 'gate', outward: 'gate' },
    },
  ]);
  const { registry } = composeRoads(scenario);
  expect(composedSiteIssues(registry, scenario)).toContainEqual([
    '.links[0].transition',
    'transition "fixture_homestead" needs a route between ports "gate" and "gate"',
  ]);
});

/** The fixture kit with every road port of the named pieces moved to another road profile. */
const kitsOnProfile = (pieceIds: string[], profile: string): ContentFile => {
  const kits = structuredClone(kitsAdmitting(['fixture_city']));
  for (const piece of kits.mapPieces!.filter(({ id }) => pieceIds.includes(id))) {
    for (const port of piece.ports) {
      port.type = profile;
    }
  }
  return kits;
};

it("lays the track in the road profile's surface, not one the link names", () => {
  const scenario = roadScenario(LANE);
  const kits = kitsOnProfile(['road_yard_e', 'road_yard_w', 'road_bend'], 'fixture_other_road');
  const { registry } = composeRoads(scenario, true, kits);
  const { layout } = composeLayout(11, registry, scenario);
  expect(layout.tracks[0]!.surface).toBe(registry.roadProfiles.get('fixture_other_road')!.surface);
  expect(layout.tracks[0]!.surface).not.toBe(registry.roadProfiles.get('fixture_road')!.surface);
});

it('refuses a link whose gates sit on road profiles of different surfaces', () => {
  const scenario = roadScenario(LANE);
  const kits = kitsOnProfile(['road_yard_w'], 'fixture_other_road');
  const { registry } = composeRoads(scenario, false, kits);
  expect(composedSiteIssues(registry, scenario)).toContainEqual([
    '.links[0].transition',
    'link "lane" joins road profiles of different surfaces through transition "fixture_corner", which does not change surface',
  ]);
});

it('refuses a road profile whose surface names no block', () => {
  const scenario = roadScenario(LANE);
  const kits = structuredClone(kitsAdmitting(['fixture_city']));
  kits.roadProfiles![0]!.surface = 'no_such_block';
  const { issues } = load(scenario, undefined, false, kits);
  expect(issues).toContainEqual(expect.objectContaining({ path: expect.stringContaining('.surface') }));
});

// The home ask parks the first blueprint the vehicle subset holds, its spot clear of the cabin by its own length.
const parkingScenario = (vehicle: Partial<NonNullable<PlaceAskDef['vehicles']>[number]> = {}) => {
  const scenario = scenarioFixture();
  const vehicles = parkedVehicleSources();
  const { registry: subset } = buildFixtureRegistry(vehicles);
  const blueprint = subset.vehicleBlueprints.keys().next().value!;
  const outline = parkedOutline(subset, { blueprint, position: [0, 0, 0], facing: 'e' });
  const reach = Math.ceil(Math.max(outline.x1 - outline.x0, outline.z1 - outline.z0) / 0.5);
  scenario.asks[0] = {
    ...placeAt(scenario, 0),
    vehicles: [{ blueprint, placementKey: 'fixture.parked', at: [-reach, 2], facing: 'e', ...vehicle }],
  };
  return { scenario, load: () => buildFixtureRegistry([...scenarioSources(scenario), ...vehicles]) };
};

it("turns an ask's parked vehicle with its building, spot and nose alike, beside it and inside its reservation", () => {
  const { scenario, load: loadParking } = parkingScenario();
  const { registry, issues } = loadParking();
  expect(issues).toEqual([]);
  // The vehicle's offset from the building's centre, in the vehicle's own frame: the same however the building turns.
  const frames = new Map<number, [number, number]>();
  // Seeds in turn until the building has stood in each of its four turns, so no seed's draw is pinned.
  for (let seed = 1; seed <= 64 && frames.size < 4; seed++) {
    const { layout, reservations } = composeLayout(seed, registry, scenario);
    const building = layout.buildings[0]!;
    const vehicle = layout.vehicles![0]!;
    const footprint = buildingFootprint(registry, building);
    const outline = parkedOutline(registry, vehicle);
    const start = reservations.find(({ ask }) => ask === 'home')!;
    expect(rectsOverlap(outline, footprint)).toBe(false);
    expect(outline.x0 >= start.x0 && outline.z0 >= start.z0 && outline.x1 <= start.x1 && outline.z1 <= start.z1).toBe(
      true,
    );
    expect(vehicle.position[1]).toBe(building.position[1] + 0.5);
    const yaw = yawForFacing(vehicle.facing);
    const [dx, dz] = [
      vehicle.position[0] - (footprint.x0 + footprint.x1) / 2,
      vehicle.position[2] - (footprint.z0 + footprint.z1) / 2,
    ];
    const frame: [number, number] = [
      dx * Math.sin(yaw) + dz * Math.cos(yaw),
      dx * Math.cos(yaw) - dz * Math.sin(yaw),
    ].map((value) => Math.round(value * 1000) / 1000) as [number, number];
    frames.set(building.rotation, frame);
  }
  expect(frames.size).toBe(4);
  expect(new Set([...frames.values()].map((frame) => frame.join()))).toHaveLength(1);
});

it("refuses an ask's vehicle standing on its building, a fill its blueprint lacks, or one on a pool ask", () => {
  // A registry with issues holds no content, so the refusals are read from the load's issues.
  const refusals = (scenario: ReturnType<typeof parkingScenario>) =>
    scenario.load().issues.map(({ path, message }) => [path, message]);
  const onBuilding = parkingScenario({ at: [1, 1] });
  expect(refusals(onBuilding)).toContainEqual(['scenarios[0].asks[0].vehicles[0].at', 'stands on its building']);
  // biome-ignore lint/style/useNamingConvention: a fitting id, which content spells in snake case
  const dry = parkingScenario({ liquids: { fixture_missing_fitting: { liquid: 'water', volumeMicrolitres: 1 } } });
  expect(refusals(dry)).toContainEqual([
    'scenarios[0].asks[0].vehicles[0].liquids.fixture_missing_fitting',
    'no fitting "fixture_missing_fitting" on the blueprint',
  ]);
  // A share below empty or past full on a battery, and one in range on a part that holds no charge.
  const { registry: subset } = buildFixtureRegistry(parkedVehicleSources());
  const { fittings } = subset.vehicleBlueprints.values().next().value!;
  const holdsCharge = (part: string) => subset.items.get(part)!.consumable?.rechargeable !== undefined;
  const battery = fittings.find(({ part }) => holdsCharge(part))!.id;
  const uncharged = fittings.find(({ part }) => !holdsCharge(part))!.id;
  for (const [fittingId, share] of [
    [battery, -0.1],
    [battery, 1.5],
    [uncharged, 0.5],
  ] as const) {
    const refused = refusals(parkingScenario({ charge: { [fittingId]: share } })).map(([path]) => path);
    expect(refused).toContain(`scenarios[0].asks[0].vehicles[0].charge.${fittingId}`);
  }
  const { template: _template, ...pooled } = placeAt(onBuilding.scenario, 0);
  const result = safeParse(ComposedSiteSchema, {
    ...onBuilding.scenario,
    asks: [{ ...pooled, pool: 'fixture_pool' }, ...onBuilding.scenario.asks.slice(1)],
  });
  expect(result.issues?.map(({ message }) => message)).toContain('vehicles need a template');
});

it("carries an ask's parked vehicle wear and fills into the layout as authored", () => {
  const { registry: subset } = buildFixtureRegistry(parkedVehicleSources());
  const blueprint = subset.vehicleBlueprints.values().next().value!;
  const [tank, vessel, liquid] = blueprint.fittings.flatMap(({ id, part }) => {
    const found = subset.items.get(part)?.vessel;
    return found && found.accepts !== 'any' ? [[id, found, found.accepts[0]!] as const] : [];
  })[0]!;
  const authored = {
    wear: { [blueprint.fittings[0]!.id]: 0.5 },
    liquids: { [tank]: { liquid, volumeMicrolitres: vessel.capacityMicrolitres - 1 } },
  };
  const { scenario, load: loadParking } = parkingScenario(authored);
  const { registry, issues } = loadParking();
  expect(issues).toEqual([]);
  expect(composeLayout(11, registry, scenario).layout.vehicles).toEqual([expect.objectContaining(authored)]);
});

/** The lane scenario's registry with the fixture vehicles loaded, and the first blueprint's unturned outline. */
const vehicleRoads = (scenario: ComposedSiteDef) => {
  const vehicles = parkedVehicleSources();
  const { registry, issues } = buildFixtureRegistry([
    ...fixtureScenarioSources(),
    { source: 'fixture-kits.json', data: kitsAdmitting([scenario.settlementKind]) },
    {
      source: 'fixture-roads.json',
      data: { scenarios: [scenario], starts: [fixtureStartRow(null, { site: scenario.id })] },
    },
    ...vehicles,
  ]);
  if (issues.length > 0) {
    throw new Error(`fixture scenario did not load cleanly: ${JSON.stringify(issues)}`);
  }
  const blueprint = registry.vehicleBlueprints.keys().next().value!;
  return { registry, blueprint, outline: parkedOutline(registry, { blueprint, position: [0, 0, 0], facing: 'e' }) };
};

/** Whether a drawn track, at its width, enters a rectangle; sampled finely enough for a vehicle-sized one. */
const trackEnters = ({ points, width }: SiteLayoutDef['tracks'][number], rect: Rect): boolean =>
  points.slice(1).some((to, i) => {
    const from = points[i]!;
    const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.05);
    return Array.from({ length: steps + 1 }, (_unused, step) => step / steps).some((t) => {
      const [x, z] = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
      return x > rect.x0 - width / 2 && x < rect.x1 + width / 2 && z > rect.z0 - width / 2 && z < rect.z1 + width / 2;
    });
  });

it('keeps a road off the vehicle its own ask parks before the gate, refusing the ask rather than driving through it', () => {
  const scenario = { ...roadScenario(LANE), placement: { ...roadScenario(LANE).placement, attempts: 20 } };
  const { blueprint, outline } = vehicleRoads(scenario);
  // Nose along the homestead's east wall, its flank just clear of the gate the transition docks at.
  scenario.asks[0] = {
    ...placeAt(scenario, 0),
    vehicles: [{ blueprint, placementKey: 'fixture.at-gate', at: [4 + Math.ceil(-outline.x0 / 0.5), 2], facing: 'e' }],
  };
  expect(() => composeLayout(11, vehicleRoads(scenario).registry, scenario)).toThrow(
    // biome-ignore lint/performance/useTopLevelRegex: one throw-message shape, safe to construct per call
    /ask "homestead" did not fit after 20 attempts: .*no room beside ask "homestead" for the road to leave/,
  );
});

it('keeps the road arriving at an ask off the vehicle that ask parks before its gate', () => {
  const scenario = { ...roadScenario(LANE), placement: { ...roadScenario(LANE).placement, attempts: 20 } };
  const { blueprint, outline } = vehicleRoads(scenario);
  // Along the barn's west wall, across the gate the arriving road's transition docks at.
  scenario.asks[1] = {
    ...placeAt(scenario, 1),
    vehicles: [{ blueprint, placementKey: 'fixture.barn-gate', at: [-Math.ceil(outline.x1 / 0.5), 2], facing: 'e' }],
  };
  expect(() => composeLayout(11, vehicleRoads(scenario).registry, scenario)).toThrow(
    // biome-ignore lint/performance/useTopLevelRegex: one throw-message shape, safe to construct per call
    /ask "barn" did not fit after 20 attempts: .*crosses the footprint of parked vehicle "fixture\.barn-gate"/,
  );
});

it('keeps a road off a vehicle an earlier ask parked where the road would otherwise run', () => {
  const seed = 11;
  const base = { ...roadScenario(LANE), placement: { apronMetres: 0, attempts: 20 } };
  const { registry, blueprint } = vehicleRoads(base);
  const plain = composeLayout(seed, registry, base).layout;
  // The open stretch between the transitions is the track's longest leg; the homestead parks across its middle.
  const legs = plain.tracks[0]!.points.slice(1).map((next, i) => [plain.tracks[0]!.points[i]!, next] as const);
  const [start, end] = legs.reduce((long, leg) =>
    Math.hypot(leg[1][0] - leg[0][0], leg[1][1] - leg[0][1]) >
    Math.hypot(long[1][0] - long[0][0], long[1][1] - long[0][1])
      ? leg
      : long,
  );
  const homestead = plain.buildings[0]!;
  const { size } = registry.mapAssemblies.get(homestead.template)!;
  const [u, v] = unturned(
    size,
    (homestead.rotation / 90) as Turn,
    ((start[0] + end[0]) / 2 - homestead.position[0]) / 0.5 - 0.5,
    ((start[1] + end[1]) / 2 - homestead.position[2]) / 0.5 - 0.5,
  );
  const scenario = structuredClone(base);
  scenario.asks[0] = {
    ...placeAt(scenario, 0),
    vehicles: [{ blueprint, placementKey: 'fixture.on-the-way', at: [u + 0.5, v + 0.5], facing: 'n' }],
  };
  const { layout } = composeLayout(seed, vehicleRoads(scenario).registry, scenario);
  const parked = parkedOutline(registry, layout.vehicles![0]!);
  // Without the vehicle the road ran across its spot, so only the vehicle turned it.
  expect(trackEnters(plain.tracks[0]!, parked)).toBe(true);
  expect(trackEnters(layout.tracks[0]!, parked)).toBe(false);
});

// A compound's plan, small and longer than deep so a quarter turn shows: a gate in its west edge and a hut inside.
const YARD_CELL = 20;
interface CompoundChild {
  id: string;
  template: string;
  at: [number, number];
  rotation: 0 | 90 | 180 | 270;
  part?: string;
}
const yardGate: CompoundChild = { id: 'gate', template: 'fixture_barn', at: [0, 3], rotation: 0, part: 'gate' };
const yardHut: CompoundChild = { id: 'hut', template: 'fixture_cabin', at: [6, 2], rotation: 0 };
const yardAsk = (patch: Record<string, unknown> = {}) => ({
  kind: 'compound' as const,
  id: 'yard',
  cellMetres: YARD_CELL,
  size: [12, 8] as [number, number],
  children: [yardGate, yardHut],
  ...patch,
});
const withAsks = (asks: unknown[], start = 'home'): ComposedSiteDef =>
  parse(ComposedSiteSchema, {
    ...scenarioFixture(),
    start: { ask: start },
    asks: [...scenarioFixture().asks, ...asks],
  });

it('refuses to stand inside at a gated compound', () => {
  const atGate = withAsks([yardAsk()], 'yard');
  const { registry, issues } = load(atGate);
  expect(issues).toEqual([]);
  const inside: ComposedSiteDef = { ...atGate, start: { ask: 'yard', stand: 'inside' } };
  expect(composedSiteIssues(registry, inside)).toEqual([['.start.stand', expect.any(String)]]);
});

it('starts at the turned entrance of the named compound child, not its twin or the gate', () => {
  const scenario = withAsks(
    [yardAsk({ children: [yardGate, { ...yardHut, id: 'twin', at: [3, 2] }, { ...yardHut, rotation: 90 }] })],
    'yard',
  );
  scenario.start.child = 'hut';
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const { layout, composition } = composeLayout(11, registry, scenario);
  const index = composition.buildings.findIndex((origin) => origin.role === 'compound' && origin.child === 'hut');
  const building = layout.buildings[index]!;
  const placement = placementOf(registry, building, layout.lootContext, layoutBuildingSite(11, layout, index));
  const local = localOf(placement, layout.player.position);
  expect(local).toEqual(placement.template.access!.entrance);
  expect(templateBodySpace(registry, placement.template).standing(local)).toBe(true);
  expect(layout.player.bearing).toBe(building.rotation);
});

it.each([
  ['missing', 'hut', 'door', '.start.ask'],
  ['home', 'hut', 'door', '.start.ask'],
  ['yard', 'missing', 'door', '.start.child'],
  ['yard', 'gate', 'door', '.start.child'],
] as const)('refuses a child start at %s/%s (%s)', (ask, child, stand, path) => {
  const scenario = withAsks([yardAsk()], 'yard');
  scenario.start = { ask, child, stand };
  expect(load(scenario).issues).toContainEqual(expect.objectContaining({ path: expect.stringContaining(path) }));
});

it('refuses a child entrance together with an otherwise valid overlook', () => {
  const scenario = hillYard(scenarioFixture().bounds, STEEP_HILL);
  scenario.relief!.water.push({
    id: 'lake',
    count: [1, 1],
    radiusMetres: [10, 10],
    aspect: [1, 1],
    depthMetres: [2, 2],
    leastDepthMetres: 1,
    freeboardMetres: 1,
    shoreMetres: 1,
  });
  scenario.start.stand = 'overlook';
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  scenario.start.child = 'hut';
  expect(composedSiteIssues(registry, scenario)).toContainEqual(['.start.stand', expect.any(String)]);
});

it('refuses a compound child entrance occupied by a closed hatch even though it opens', () => {
  const scenario = withAsks([yardAsk()], 'yard');
  scenario.start.child = 'hut';
  const sources = scenarioSources(scenario);
  const cabin = (sources[0]!.data as ContentFile).templates!.at(-1)!;
  cabin.palette.H = { furniture: 'fixture_hatch' };
  cabin.layers[2] = ['HH.', 'HH.', 'HH.', '...'];
  expect(buildRegistry(sources).issues).toContainEqual(
    expect.objectContaining({ path: expect.stringContaining('.start.child') }),
  );
});

it('attributes a missing switch child to its start row', () => {
  const sources = scenarioSources(withAsks([yardAsk()], 'yard'));
  const start = (sources[0]!.data as ContentFile).starts![0]!;
  start.switches = [{ ask: 'yard', child: 'missing', furniture: 'fixture_crate', enabled: true }];
  expect(buildRegistry(sources).issues).toContainEqual(
    expect.objectContaining({ path: expect.stringContaining('.switches[0].child') }),
  );
});

it('refuses a start switch naming a compound with a chance, since a run may lack it', () => {
  const sources = scenarioSources(withAsks([yardAsk({ chance: 0.5 })]));
  const start = (sources[0]!.data as ContentFile).starts![0]!;
  start.switches = [{ ask: 'yard', child: 'hut', furniture: 'fixture_crate', enabled: true }];
  expect(buildRegistry(sources).issues).toContainEqual(
    expect.objectContaining({
      path: expect.stringContaining('.switches[0].ask'),
      message: expect.stringContaining('has a chance'),
    }),
  );
});

it("stands a compound's plan whole in one cell in every quarter turn, a gate on the edge it opens out of", () => {
  const scenario = withAsks([yardAsk()], 'yard');
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const turns = new Set<number>();
  // Seeds until every turn has stood, so the property is not met by one lucky turn.
  for (let seed = 1; turns.size < 4 && seed <= 64; seed++) {
    const { layout, composition } = composeLayout(seed, registry, scenario);
    const record = composition.compounds.find(({ ask }) => ask === 'yard')!;
    const { rect } = record;
    const cellX0 = scenario.bounds.x0 + Math.floor((rect.x0 - scenario.bounds.x0) / YARD_CELL) * YARD_CELL;
    const cellZ0 = scenario.bounds.z0 + Math.floor((rect.z0 - scenario.bounds.z0) / YARD_CELL) * YARD_CELL;
    expect(rect.x1 <= cellX0 + YARD_CELL && rect.z1 <= cellZ0 + YARD_CELL, 'the plan stays in its cell').toBe(true);
    expect(rect.x1 - rect.x0, 'a quarter turn swaps the plan').toBe(record.turn % 2 === 0 ? 12 : 8);
    layout.buildings.forEach((building, index) => {
      if (composition.buildings[index]?.role === 'compound') {
        const own = buildingFootprint(registry, building);
        const inside = own.x0 >= rect.x0 && own.z0 >= rect.z0 && own.x1 <= rect.x1 && own.z1 <= rect.z1;
        expect(inside, `building ${index} stands on the plan`).toBe(true);
      }
    });
    expect(layout.yards, 'the plan is owned ground, kept clear of trees').toEqual([rect]);
    const [gate] = record.gates;
    expect(record.gates).toHaveLength(1);
    const { at, side } = gate!;
    const edge = { n: at[1] === rect.z0, s: at[1] === rect.z1, w: at[0] === rect.x0, e: at[0] === rect.x1 }[side];
    const across = side === 'n' || side === 's' ? [at[0], rect.x0, rect.x1] : [at[1], rect.z0, rect.z1];
    expect(edge && across[0]! > across[1]! && across[0]! < across[2]!, 'the gate lies on the edge it faces').toBe(true);
    // The start stands outside the gate, facing in through it.
    const [px, , pz] = layout.player.position;
    const outside = { n: pz < rect.z0, s: pz > rect.z1, w: px < rect.x0, e: px > rect.x1 }[side];
    expect(outside, 'the start stands outside the gate').toBe(true);
    expect(layout.player.bearing).toBe({ n: 180, e: 270, s: 0, w: 90 }[side]);
    turns.add(record.turn);
  }
  expect(turns.size).toBe(4);
});

it.each([
  [
    'a child overhanging the plan',
    [yardAsk({ children: [yardGate, { ...yardHut, at: [11, 2] }] })],
    'overhangs the plan',
  ],
  [
    'two children crossing',
    [yardAsk({ children: [yardGate, yardHut, { ...yardHut, id: 'shed' }] })],
    'child "shed" "fixture_cabin" crosses child "hut"',
  ],
  [
    'a gate whose port opens inside the plan',
    [yardAsk({ children: [{ ...yardGate, at: [2, 3] }, yardHut] })],
    `gate "gate" port "gate" does not open out through the plan's edge`,
  ],
  [
    'a gate naming no assembly',
    [yardAsk({ children: [{ ...yardGate, template: 'fixture_cabin' }, yardHut] })],
    'gate "gate" must name a map assembly',
  ],
  ['a plan too big for its cell', [yardAsk({ size: [18, 8] })], '22 m with its apron does not fit a 20 m cell'],
  [
    'a fill before the compound',
    [{ kind: 'fill', id: 'land', cellMetres: YARD_CELL, rest: { pool: 'none' } }, yardAsk()],
    'fill ask "land" must follow every place and compound ask',
  ],
  [
    'a fill on another grid',
    [yardAsk(), { kind: 'fill', id: 'land', cellMetres: 40, rest: { pool: 'none' } }],
    'compound "yard" takes a 20 m cell, but fill "land" lays 40 m cells',
  ],
])("refuses at load a compound's plan with %s", (_label, asks, message) => {
  expect(load(withAsks(asks)).issues).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining(message) }),
  );
});

const yardPaving = (surface: string, ...rects: Rect[]) => ({ paving: { surface, rects } });

it.each([
  ['a rectangle outside the plan', yardPaving('asphalt', { x0: 2, z0: 2, x1: 13, z1: 4 }), '.paving.rects[0]'],
  ['an unknown surface', yardPaving('no_such_block', { x0: 2, z0: 2, x1: 4, z1: 4 }), '.paving.surface'],
])('refuses at load paving with %s, naming its path', (_label, patch, path) => {
  expect(load(withAsks([yardAsk(patch)])).issues).toContainEqual(
    expect.objectContaining({ path: expect.stringContaining(path) }),
  );
});

/** The fixture's content with two blocks that are no ground: a liquid, and posts with open air between them. */
const loadWithOpenBlocks = (scenario: ComposedSiteDef) => {
  const sources = scenarioSources(scenario);
  const blocks = sources
    .map((source) => (source.data as ContentFile).blocks)
    .find((rows) => rows?.some(({ id }) => id === 'asphalt'))!;
  const asphalt = blocks.find(({ id }) => id === 'asphalt')!;
  blocks.push(
    { ...asphalt, id: 'fixture_pond', solid: false, opaque: false, liquid: fixtureLiquid },
    { ...asphalt, id: 'fixture_posts', opaque: false, fencePosts: { widthBlocks: 0.2, spacingBlocks: 1 } },
  );
  return buildRegistry(sources);
};

it.each(['air', 'fixture_pond', 'fixture_posts'])('refuses at load paving surfaced in %s, as no ground', (surface) => {
  const patch = yardPaving(surface, { x0: 2, z0: 2, x1: 4, z1: 4 });
  // The refused site takes its start with it, so this is one issue among the ones that follow from it.
  expect(loadWithOpenBlocks(withAsks([yardAsk(patch)])).issues).toContainEqual(
    expect.objectContaining({
      path: expect.stringContaining('.paving.surface'),
      message: expect.stringContaining('not ground'),
    }),
  );
});

it("keeps a refused site's paving on the map drawn of it", () => {
  const scenario = withAsks([
    yardAsk(yardPaving('asphalt', { x0: 2, z0: 2, x1: 4, z1: 4 })),
    // One cell spans the whole land, and the home stands in it, so this compound finds none.
    yardAsk({ id: 'crowded', cellMetres: 160 }),
  ]);
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  let refusal: unknown;
  try {
    composeLayout(11, registry, scenario);
  } catch (error) {
    refusal = error;
  }
  expect((refusal as ComposedSiteRefusal).refused.ask).toBe('crowded');
  const { layout } = drawnSite(refusal as ComposedSiteRefusal, registry);
  expect(layout!.cartography).toContainEqual(expect.objectContaining({ kind: 'road', surface: 'asphalt' }));
});

it.each([
  ['an edge off the placement grid', yardPaving('asphalt', { x0: 2, z0: 2, x1: 4.25, z1: 4 }), 'paving.rects.0.x1'],
  ['an empty rectangle', yardPaving('asphalt', { x0: 2, z0: 2, x1: 2, z1: 4 }), 'paving.rects.0'],
  ['no rectangle', yardPaving('asphalt'), 'paving.rects'],
])('refuses paving with %s, naming its path', (_label, patch, path) => {
  const scenario = { ...scenarioFixture(), asks: [...scenarioFixture().asks, yardAsk(patch)] };
  const paths = safeParse(ComposedSiteSchema, scenario).issues?.map((issue) =>
    issue.path?.map((step) => step.key).join('.'),
  );
  expect(paths).toContainEqual(expect.stringContaining(path));
});

/** Each column of a compound's plan where it stands on the land: the plan turns as a template's cells do, a quarter
 * clockwise each step, about its minimum corner. */
const planColumns = ([w, d]: [number, number], turn: number, origin: Rect) =>
  Array.from({ length: w * d * 4 }, (_column, i) => {
    const [px, pz] = [(i % (w * 2)) / 2 + 0.25, Math.floor(i / (w * 2)) / 2 + 0.25];
    const [dx, dz] = [
      [px, pz],
      [d - pz, px],
      [w - px, d - pz],
      [pz, w - px],
    ][turn]!;
    const [xm, zm] = [origin.x0 + dx!, origin.z0 + dz!];
    return { px, pz, xm, zm, x: Math.floor(xm / 0.5), z: Math.floor(zm / 0.5) };
  });

/** The block the built world holds at a column's ground height, under whatever stands on the column. */
const groundBlock = (terrain: ReturnType<typeof createTerrainEvaluator>, x: number, z: number) => {
  const height = terrain.height(x, z);
  return terrain
    .generateColumn(toChunk(x), toChunk(z))
    .find((chunk) => chunk.cy === toChunk(height))!
    .get(toLocal(x), toLocal(height), toLocal(z));
};

it("paves a compound's plan in every quarter turn, on the land's own height and under its buildings' floors", () => {
  // On a hill, so paving that flattened or lifted its ground would show. The middle rectangle runs under the hut.
  const cell = 60;
  const size: [number, number] = [32, 8];
  const rects = [
    { x0: 1, z0: 3, x1: 14, z1: 5 },
    { x0: 14, z0: 1, x1: 16, z1: 7 },
    { x0: 24, z0: 0, x1: 32, z1: 2.5 },
  ];
  const yard = { cellMetres: cell, size, children: [yardGate, { ...yardHut, at: [15, 2] }] };
  const scenario = hillYard({ x0: 0, z0: 0, x1: cell, z1: cell }, hillRow(cell / 2 - 0.5, 6), {
    ...yard,
    ...yardPaving('asphalt', ...rects),
  });
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const asphalt = registry.blockIds.get('asphalt')!;
  const scale = makeScale(0.5);
  const turns = new Set<number>();
  const heights = new Set<number>();
  for (let seed = 1; turns.size < 4 && seed <= 64; seed++) {
    const { layout, composition } = composeLayout(seed, registry, scenario);
    const { rect, turn } = composition.compounds[0]!;
    turns.add(turn);
    const { paving: _paving, ...unpaved } = layout;
    const evaluate = (data: SiteLayoutDef) =>
      // Through a clone, as the plan reaches the terrain worker.
      createTerrainEvaluator(
        structuredClone(terrainFor(new AuthoredSite(seed, registry, scale, data), registry, scale, seed).plan),
      );
    const [paved, bare] = [evaluate(layout), evaluate(unpaved)];
    const footprints = layout.buildings.map((building) => buildingFootprint(registry, building));
    const columns = planColumns(size, turn, rect).map((column) => ({
      ...column,
      at: `seed ${seed} turn ${turn} plan ${column.px},${column.pz}`,
      paved: rects.some((r) => column.px >= r.x0 && column.px < r.x1 && column.pz >= r.z0 && column.pz < r.z1),
      built: footprints.some((f) => column.xm >= f.x0 && column.xm < f.x1 && column.zm >= f.z0 && column.zm < f.z1),
    }));
    for (const { x, z, at } of columns) {
      expect(paved.height(x, z), at).toBe(bare.height(x, z));
    }
    const floors = columns.filter((column) => column.built && column.paved);
    expect(floors.length, 'the hut stands on some paving').toBeGreaterThan(0);
    for (const { x, z, at } of floors) {
      expect(groundBlock(paved, x, z), at).toBe(groundBlock(bare, x, z));
    }
    const open = columns.filter((column) => column.paved && !column.built);
    expect(open.length).toBeGreaterThan(0);
    for (const { x, z, at } of open) {
      expect(paved.top(x, z), at).toBe(asphalt);
      heights.add(paved.height(x, z));
    }
    for (const { x, z, at } of columns.filter((column) => !(column.paved || column.built))) {
      expect(paved.top(x, z), at).toBe(bare.top(x, z));
    }
  }
  expect(turns.size).toBe(4);
  expect(heights.size, 'the paved ground is not flat').toBeGreaterThan(1);
});

it('refuses at load a start on a compound with no gate', () => {
  expect(load(withAsks([yardAsk({ children: [yardHut] })], 'yard')).issues).toContainEqual(
    expect.objectContaining({
      path: expect.stringContaining('.start.ask'),
      message: expect.stringContaining('no start ask "yard": a place ask, or a compound ask with a gate'),
    }),
  );
});

it("stands a compound's occupants a placement apron off each of its children, so no body grazes a wall", () => {
  // A yard crowded with occupants, so a spot right beside a child is drawn whenever the apron is not kept.
  const scenario = withAsks(
    [
      yardAsk({
        size: [16, 12],
        occupants: { actors: [{ actor: 'fixture_settlement_actor', weight: 1 }], count: [24, 24] },
      }),
    ],
    'yard',
  );
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const apron = scenario.placement.apronMetres;
  let stood = 0;
  for (const seed of [1, 2, 3, 4]) {
    const { layout, composition } = composeLayout(seed, registry, scenario);
    const kept = layout.buildings
      .filter((_building, index) => composition.buildings[index]?.role === 'compound')
      .map((building) => buildingFootprint(registry, building))
      .map(({ x0, z0, x1, z1 }) => ({ x0: x0 - apron, z0: z0 - apron, x1: x1 + apron, z1: z1 + apron }));
    for (const { type, position } of layout.actors) {
      const body = spawnFootprint(registry.actors.get(type)!, 1, position[0], position[2]);
      expect(
        kept.some((rect) => footprintsTouch(body, rectFootprint(rect))),
        `seed ${seed} occupant at ${position}`,
      ).toBe(false);
      stood += 1;
    }
  }
  expect(stood, 'some occupant stands in the yard').toBeGreaterThan(0);
});

/** A hill on one form row: a single round form of fixed size, so a test can pin where its reach lets it stand. */
const hillRow = (radius: number, rise: number) => ({
  kind: 'hill' as const,
  id: 'hill',
  count: [1, 1] as [number, number],
  radiusMetres: [radius, radius] as [number, number],
  aspect: [1, 1] as [number, number],
  riseMetres: [rise, rise] as [number, number],
});

/** A hill steep enough that no child levels on its flanks. */
const STEEP_HILL = hillRow(19, 8);

/** A yard, patched as given, alone on a small site, under the given hill when there is one. */
const hillYard = (
  bounds: Rect,
  hill?: ReturnType<typeof hillRow>,
  yard: Record<string, unknown> = {},
): ComposedSiteDef =>
  parse(ComposedSiteSchema, {
    ...scenarioFixture(),
    bounds,
    start: { ask: 'yard' },
    asks: [yardAsk(yard)],
    guarantee: {},
    ...(hill && {
      relief: { maxGrade: 0.9, edgeMetres: 0, aroundFixedMetres: 0, attempts: 64, forms: [hill], water: [] },
    }),
  });

it("levels each of a compound's children on its own lot on a relief, as validation of its layout requires", () => {
  // The site is one cell and the hill's reach fills it but for a metre, so the hill's top stands within half a metre of
  // the centre of the cell the plan is centred in. The hut stands by the plan's centre, on the top, and the gate at the
  // plan's end, down the flank: every child stands past the foundation tolerance off the site's ground, and the two
  // stand further apart than one floor can level, so only a floor of each child's own validates.
  const cell = 60;
  const yard = { cellMetres: cell, size: [32, 8], children: [yardGate, { ...yardHut, at: [15, 2] }] };
  const scenario = hillYard({ x0: 0, z0: 0, x1: cell, z1: cell }, hillRow(cell / 2 - 0.5, 6), yard);
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  // Each seed draws its own turn of the plan and its own offset of the hill's top, so the property holds across them.
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const { layout, composition } = composeLayout(seed, registry, scenario);
    expect(authoredLayoutIssues(layout, registry), `seed ${seed}`).toEqual([]);
    const lands = layout.buildings
      .filter((_building, index) => composition.buildings[index]?.role === 'compound')
      .map((child) => {
        const { x0, z0, x1, z1 } = buildingFootprint(registry, child);
        return profileHeight(layout, (x0 + x1) / 2, (z0 + z1) / 2);
      });
    expect(lands, `seed ${seed}`).toHaveLength(yard.children.length);
    for (const land of lands) {
      expect(land - scenario.ground, `seed ${seed}: the hill lifts every child`).toBeGreaterThan(FOUNDATION_TOLERANCE);
    }
    expect(Math.max(...lands) - Math.min(...lands), `seed ${seed}: no one floor levels both`).toBeGreaterThan(
      2 * FOUNDATION_TOLERANCE,
    );
  }
});

it("tries a compound's other turns and then its other cells until the land takes every child", () => {
  // The hill's own stream leaves the placement draw alone, so the flat site shows the cell and turn drawn first.
  const bounds = { x0: -20, z0: -20, x1: 20, z1: 60 };
  const flat = hillYard(bounds);
  const hill = hillYard(bounds, STEEP_HILL);
  const flatLoad = load(flat);
  const hillLoad = load(hill);
  expect([...flatLoad.issues, ...hillLoad.issues]).toEqual([]);
  const cellOf = ({ x0, z0 }: Rect) =>
    [Math.floor((x0 - bounds.x0) / YARD_CELL), Math.floor((z0 - bounds.z0) / YARD_CELL)].join();
  let otherTurn = false;
  let otherCell = false;
  // Seeds until both fallthroughs have stood, so neither is met by a lucky first draw.
  for (let seed = 1; !(otherTurn && otherCell) && seed <= 64; seed++) {
    const drawn = composeLayout(seed, flatLoad.registry, flat).composition.compounds[0]!;
    const { layout, composition } = composeLayout(seed, hillLoad.registry, hill);
    expect(authoredLayoutIssues(layout, hillLoad.registry), `seed ${seed}`).toEqual([]);
    const stood = composition.compounds[0]!;
    const sameCell = cellOf(stood.rect) === cellOf(drawn.rect);
    otherTurn ||= sameCell && stood.turn !== drawn.turn;
    otherCell ||= !sameCell;
  }
  expect(otherTurn, 'some seed stands its drawn cell in another turn').toBe(true);
  expect(otherCell, 'some seed stands another cell').toBe(true);
});

it('refuses the site over a compound whose land takes its children in no cell and no turn, with the last cell tried', () => {
  // Every one of the four cells lies on the hill's flanks.
  const scenario = hillYard({ x0: -20, z0: -20, x1: 20, z1: 20 }, STEEP_HILL);
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const cells = [-20, 0].flatMap((x0) => [-20, 0].map((z0) => ({ x0, z0, x1: x0 + YARD_CELL, z1: z0 + YARD_CELL })));
  for (const seed of [1, 2, 3, 4]) {
    let refusal: unknown;
    try {
      composeLayout(seed, registry, scenario);
    } catch (error) {
      refusal = error;
    }
    expect(refusal, `seed ${seed}`).toBeInstanceOf(ComposedSiteRefusal);
    const { refused } = refusal as ComposedSiteRefusal;
    expect(refused.ask).toBe('yard');
    expect(refused.reason).toContain('no free 20 m cell, in any turn, levels its children: ');
    expect(cells, `seed ${seed} refuses with a whole cell`).toContainEqual(refused.rect);
  }
});

it("keeps a place ask after a compound out of the compound's whole cell, not only off its plan", () => {
  // One cell spans the whole land and the plan is small, so only the cell, not the plan, leaves no room after it.
  const base = scenarioFixture();
  const scenario = parse(ComposedSiteSchema, {
    ...base,
    start: { ask: 'yard' },
    asks: [yardAsk({ cellMetres: 160 }), ...base.asks],
  });
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  let refusal: unknown;
  try {
    composeLayout(11, registry, scenario);
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toBeInstanceOf(ComposedSiteRefusal);
  expect((refusal as ComposedSiteRefusal).refused.ask).toBe('home');
});

it("holds a compound's whole cell against a fill after it, so the fill builds nothing there", () => {
  const scenario = withAsks([
    yardAsk(),
    { kind: 'fill', id: 'land', cellMetres: YARD_CELL, rest: { pool: 'fixture_pool' } },
  ]);
  const { registry, issues } = load(scenario);
  expect(issues).toEqual([]);
  const { layout, composition } = composeLayout(11, registry, scenario);
  const { rect } = composition.compounds.find(({ ask }) => ask === 'yard')!;
  const { x0, z0 } = scenario.bounds;
  const column = Math.floor((rect.x0 - x0) / YARD_CELL);
  const row = Math.floor((rect.z0 - z0) / YARD_CELL);
  const { cells } = composition.fills[0]!;
  expect(cells.find((cell) => cell.column === column && cell.row === row)?.outcome).toBe('held');
  const cellRect = {
    x0: x0 + column * YARD_CELL,
    z0: z0 + row * YARD_CELL,
    x1: x0 + (column + 1) * YARD_CELL,
    z1: z0 + (row + 1) * YARD_CELL,
  };
  const filled = layout.buildings.filter((_building, index) => composition.buildings[index]?.role === 'cell');
  expect(filled.length, 'the fill builds in other cells').toBeGreaterThan(0);
  const inCell = filled.filter((building) => rectsOverlap(buildingFootprint(registry, building), cellRect));
  expect(inCell, "fill buildings in the compound's cell").toEqual([]);
});

it.each([
  ['without a distance curve', {}, 'no 160 m cell is free of the asks placed before it'],
  [
    'by its distance curve',
    {
      distance: {
        from: 'home',
        curve: [
          [0, 1],
          [400, 1],
        ],
      },
    },
    'no 160 m cell its distance curve from "home" weights is free of the asks placed before it',
  ],
])(
  'refuses the site over a compound that finds no free cell, %s, with no candidate to draw',
  (_label, patch, reason) => {
    // One cell spans the whole land, and the home stands in it.
    const scenario = withAsks([yardAsk({ cellMetres: 160, ...patch })]);
    const { registry, issues } = load(scenario);
    expect(issues).toEqual([]);
    let refusal: unknown;
    try {
      composeLayout(11, registry, scenario);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ComposedSiteRefusal);
    const { refused, partial } = refusal as ComposedSiteRefusal;
    expect(refused).toEqual({ ask: 'yard', reason });
    expect(partial.composition.buildings.map((origin) => origin.role === 'ask' && origin.ask)).toEqual([
      'home',
      'stock',
    ]);
  },
);
