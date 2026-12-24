import { type CityPlan, scenarioPlanIssues } from '@skelly/engine/internal/core/cityPlan.ts';
import { ownerColumn } from '@skelly/engine/internal/core/columnIndex.ts';
import { ScenarioCitySite } from '@skelly/engine/internal/core/scenarioCity.ts';
import { TEMPLATE_BLOCK_SIZE } from '@skelly/engine/internal/core/settlementSpawns.ts';
import { placedSpawns } from '@skelly/engine/internal/core/templates.ts';
import { type CityOrigin, CitySite, makeScale, placementLootContext, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { destinationAt, destinations, listedDestinations, mapBuildings } from '../src/siteMapInspect.ts';
import { drawnSite } from '../src/siteMapModel.ts';
import { checkNeed, type Need, parseNeed } from '../src/siteMapSearch.ts';
import { composedFixture, fixtureStart } from './fixtures/scenario.ts';
import { content } from './fixtures/startupContent.ts';

const STYLED = 'fixture_styled';
const STYLE = 'fixture_paint';

/** A city with one of everything the planner places: a lot with an event, ring, wall dressings and street props. */
const fullCity = () => {
  const { profile, registry: base } = composedFixture();
  const { lootContext } = base.templates.get('fixture_house')!;
  const dressing = (id: string) => ({
    id,
    lootContext,
    size: [4, 2, 2] as Vec3,
    palette: { '.': 'air', '=': 'fixture_solid' },
    layers: [
      ['....', '===='],
      ['....', '===='],
    ],
  });
  const host = {
    id: 'fixture_host',
    eligibility: { settlementKinds: ['fixture_city'] },
    lootContext,
    size: [5, 3, 5] as Vec3,
    palette: { '.': 'air', '=': 'fixture_solid' },
    layers: [
      ['=====', '=====', '=====', '=====', '====='],
      ['.....', '.....', '.....', '.....', '.....'],
      ['.....', '.....', '.....', '.....', '.....'],
    ],
  };
  const event = {
    id: 'fixture_event',
    lootContext: { usage: ['Military'] as 'Military'[], tier: 'Tier2' as const },
    size: [1, 3, 1] as Vec3,
    palette: {
      '.': 'air',
      '=': { ground: true as const },
      E: { furniture: 'fixture_crate' },
      Z: { spawn: 'fixture_settlement_actor', chance: 1 },
    },
    layers: [['='], ['E'], ['Z']],
  };
  // A crate with loot in it, so there is something on a street prop to search for.
  const prop = {
    id: 'fixture_stocked_prop',
    lootContext,
    size: [3, 3, 4] as Vec3,
    palette: { '=': 'fixture_solid', C: { furniture: 'fixture_crate', loot: 'fixture_loot' } },
    layers: [
      ['===', '===', '===', '==='],
      ['===', '=C=', '===', '==='],
      ['===', '===', '===', '==='],
    ],
  };
  const templates = new Map(base.templates);
  for (const template of [host, event, prop, dressing('fixture_lining'), dressing('fixture_gate')]) {
    templates.set(template.id, template);
  }
  // One styled assembly as the whole city pool, so the planner itself draws a style in a lot, a row and the ring.
  const solid = ['====', '====', '====', '===='];
  const open = ['....', '....', '....', '....'];
  const owned = (row: string) => [row, row, row, row];
  const piece = {
    id: 'fixture_styled_piece',
    style: STYLE,
    size: [4, 5, 4] as Vec3,
    lootContext,
    palette: {
      '=': { role: 'support' as const, material: 'floor' },
      '.': { role: 'opening' as const, material: 'air' },
    },
    layers: [solid, open, open, open, open],
    ownership: { layers: [owned('SSSS'), owned('RRRR'), owned('RRRR'), owned('RRRR'), owned('RRRR')] },
    anchors: {},
    ports: [],
  };
  const assembly = {
    id: STYLED,
    eligibility: { settlementKinds: ['fixture_city'] },
    lootContext,
    size: [4, 5, 4] as Vec3,
    slots: [
      {
        id: 'body',
        at: [0, 0, 0] as Vec3,
        size: [4, 5, 4] as Vec3,
        turn: 0 as const,
        choices: [{ ref: { kind: 'piece' as const, id: piece.id }, weight: 1 }],
      },
    ],
    joins: [],
    anchors: {},
    ports: [],
  };
  const bindings = {
    floor: { role: 'support' as const, block: 'fixture_solid' },
    air: { role: 'opening' as const, block: 'air' },
  };
  const registry = {
    ...base,
    templates,
    mapPieces: new Map([...base.mapPieces, [piece.id, piece]]),
    mapStyles: new Map([...base.mapStyles, [STYLE, { id: STYLE, bindings }]]),
    mapAssemblies: new Map([...base.mapAssemblies, [STYLED, assembly]]),
    mapPools: new Map([
      ...base.mapPools,
      [
        'fixture_pool',
        { id: 'fixture_pool', choices: [{ ref: { kind: 'assembly' as const, id: STYLED, style: STYLE }, weight: 1 }] },
      ],
    ]),
  };
  profile.composition!.events = [
    {
      template: event.id,
      lot: 'fixture_lot',
      at: [0, 0, 0],
      fixedLoot: [{ at: [0, 1, 0], items: [{ item: 'fixture_event_token' }] }],
    },
  ];
  profile.city = {
    ...profile.city,
    service: { cell: [0, -1], turn: 0 },
    lots: [
      {
        id: 'fixture_lot',
        position: [-18, -18],
        size: [5, 5],
        turn: 0,
        source: { kind: 'template', id: host.id },
      },
      {
        id: 'fixture_styled_lot',
        position: [-10, -18],
        size: [4, 4],
        turn: 0,
        source: { kind: 'pool', id: 'fixture_pool' },
      },
    ],
    perimeter: {
      block: 'fixture_solid',
      height: 6,
      thickness: 2,
      lining: { assembly: 'fixture_lining', pitch: 6 },
      gate: { assembly: 'fixture_gate' },
    },
    ring: { pool: 'fixture_pool', setback: 6 },
    streetProps: [prop.id],
  };
  const site = new ScenarioCitySite({
    seed: 73,
    registry,
    scale: makeScale(TEMPLATE_BLOCK_SIZE),
    scenario: profile,
    start: fixtureStart(),
  });
  return { site, registry, profile };
};

const insideCore = ({ plan }: { plan: CityPlan }, index: number): boolean => {
  const [x, , z] = plan.placements[index]!.origin;
  return x >= plan.core.x0 && x < plan.core.x1 && z >= plan.core.z0 && z < plan.core.z1;
};

/** Whether the plan's own references agree with what the record says placed the building at `index`. */
const agrees = (site: ScenarioCitySite, origin: CityOrigin, index: number): boolean => {
  const { plan } = site;
  const placement = plan.placements[index]!;
  const composition = plan.composition!;
  switch (origin.role) {
    case 'lot':
      return plan.lots!.find(({ definition }) => definition.id === origin.lot)?.placement === placement;
    case 'service':
      return placement === plan.service;
    case 'start':
      return placement === composition.start!.placement;
    case 'lead':
      return composition.leads[origin.index] === placement;
    case 'landmark':
      return composition.landmarks[origin.index] === placement;
    case 'event':
      return composition.events[origin.index] === placement;
    case 'fill':
      return insideCore(site, index);
    case 'ring':
      return !insideCore(site, index);
    case 'streetProp':
      return placement.template.id === origin.prop;
    case 'perimeter':
      return placement.template.id === (origin.part === 'gate' ? 'fixture_gate' : 'fixture_lining');
    case 'underground':
      return plan.underground.some((element) => element.placement === placement);
    default:
      return origin satisfies never;
  }
};

const drawn = () => {
  const city = fullCity();
  const map = drawnSite(city.site, city.registry);
  return { ...city, map, model: { content, ...map } };
};

/** Every column of a square far wider than the fixture city. */
const columns: [number, number][] = Array.from({ length: 24 }, (_, x) =>
  Array.from({ length: 24 }, (_value, z): [number, number] => [x - 12, z - 12]),
).flat();

const sorted = (values: readonly unknown[]): string[] => values.map((value) => JSON.stringify(value)).sort();

const middle = ({ x0, z0, x1, z1 }: { x0: number; z0: number; x1: number; z1: number }): [number, number] => [
  (x0 + x1) / 2,
  (z0 + z1) / 2,
];

describe('what placed a city building', () => {
  it('is read from a city the game accepts', () => {
    const { registry, profile } = fullCity();

    expect(scenarioPlanIssues(registry, profile)).toEqual([]);
  });

  it('records, for every placement, the step of the planner that placed it', () => {
    const { site } = fullCity();
    const { origins, placements } = site.plan;

    expect(origins).toHaveLength(placements.length);
    expect(origins.flatMap((origin, index) => (agrees(site, origin, index) ? [] : [{ origin, index }]))).toEqual([]);
    expect([...new Set(origins.map(({ role }) => role))].sort()).toEqual(
      ['event', 'fill', 'landmark', 'lead', 'lot', 'perimeter', 'ring', 'service', 'start', 'streetProp'].sort(),
    );
  });

  it('names the style the planner drew for each lot, row and ring building', () => {
    const { model } = drawn();
    const styled = mapBuildings(model).filter(({ template }) => template === STYLED);

    expect([...new Set(styled.map(({ origin }) => origin?.role))].sort()).toEqual(['fill', 'lot', 'ring']);
    expect(styled.filter(({ kind }) => !kind.split(' · ').includes(STYLE))).toEqual([]);
  });

  it('labels each footprint and names its style from the record, not from the building', () => {
    const { site, registry } = fullCity();
    const relabelled = new CitySite(73, registry, makeScale(TEMPLATE_BLOCK_SIZE), {
      ...site.plan,
      origins: site.plan.origins.map((origin) =>
        origin.role === 'lot' ? { ...origin, lot: 'renamed_lot', style: 'renamed_style' } : origin,
      ),
    });
    const labelOfLot = (city: CitySite) =>
      mapBuildings({ content, ...drawnSite(city, registry) }).find(({ origin }) => origin?.role === 'lot')!;

    expect(labelOfLot(site).ask).toBe('fixture_lot');
    expect(labelOfLot(relabelled)).toMatchObject({ ask: 'renamed_lot', template: 'fixture_host' });
    expect(labelOfLot(relabelled).kind).toContain('renamed_style');
  });

  it('leaves the street props and wall dressings, and only them, out of the sidebar list', () => {
    const { model } = drawn();
    const buildings = mapBuildings(model);
    const passedBy = buildings.filter(({ origin }) => origin?.role === 'streetProp' || origin?.role === 'perimeter');
    expect(passedBy.length).toBeGreaterThan(0);

    const listed = listedDestinations(destinations(model)).map(({ index }) => index);

    expect(listed.toSorted((a, b) => a - b)).toEqual(
      buildings.filter((building) => !passedBy.includes(building)).map(({ index }) => index),
    );
  });

  it("shows each footprint its own placement's loot, as the run is stocked with it", () => {
    const { site, map } = drawn();
    const shown = map.layout!.buildings.map((_, index) => map.inspection!.loot(index));
    const own = map.layout!.buildings.map(({ origin }) => {
      const at = site.plan.origins.indexOf(origin as CityOrigin);
      return { context: placementLootContext(site.plan.placements[at]!), points: site.buildingLoot(at) };
    });
    const stocked = columns.flatMap(([cx, cz]) => site.lootPointsIn(cx, cz));
    const cells = (list: readonly { position: Vec3 }[]) => [...new Set(sorted(list.map(({ position }) => position)))];

    expect(shown).toEqual(own);
    expect(stocked.length).toBeGreaterThan(0);
    expect(cells(shown.flatMap(({ points }) => points))).toEqual(cells(stocked));
  });

  it('opens the card of an event inside its host, not the host it stands in', () => {
    const { model } = drawn();
    const event = mapBuildings(model).find(({ origin }) => origin?.role === 'event')!;

    const hit = destinationAt(destinations(model), ...middle(event.rect));

    expect(hit?.index).toBe(event.index);
  });

  it('finds a stocked street prop by item search and opens its card', () => {
    const { model, registry } = drawn();
    const prop = mapBuildings(model).find(({ origin }) => origin?.role === 'streetProp')!;
    const stock = model.stock.kind === 'available' ? model.stock.of(prop.index) : undefined;
    const held = stock!.totals.stocked[0]!.type;
    const need = parseNeed(`prop;any;${held}`) as Need;

    const searched = { ...model, content: { ...content, registry }, start: undefined };
    const found = checkNeed(searched, destinations(model), need);

    expect(found.kind === 'checked' && found.hits.map(({ destination }) => destination.index)).toContain(prop.index);
    expect(destinationAt(destinations(model), ...middle(prop.rect))?.index).toBe(prop.index);
  });

  it('draws the actors and hordes the run is stocked with', () => {
    const { site, map } = drawn();
    const actors = columns.flatMap(([cx, cz]) => site.actorsIn(cx, cz));
    const hordes = columns.flatMap(([cx, cz]) => site.hordesIn(cx, cz));
    expect(actors.length).toBeGreaterThan(0);
    expect(hordes.length).toBeGreaterThan(0);

    expect(sorted(map.inspection!.actorSpawns.map(({ spawn }) => spawn))).toEqual(sorted(actors));
    expect(map.layout!.hordes!.map(({ id, members }) => [id, members])).toEqual(
      hordes.map(({ id, members }) => [id, members]),
    );
    expect(
      map.layout!.hordes!.map(({ position }) =>
        ownerColumn([position[0] / TEMPLATE_BLOCK_SIZE, 0, position[2] / TEMPLATE_BLOCK_SIZE]),
      ),
    ).toEqual(hordes.map(({ pos }) => ownerColumn(pos)));
  });

  it('counts a marker spawn on the footprint whose marker stood it', () => {
    const { site, map } = drawn();
    const attributed = map.inspection!.actorSpawns.filter(({ building }) => building !== undefined);
    expect(attributed.length).toBeGreaterThan(0);
    expect(attributed.length).toBeLessThan(map.inspection!.actorSpawns.length);
    const planned = map.layout!.buildings.map(
      ({ origin }) => site.plan.placements[site.plan.origins.indexOf(origin as CityOrigin)]!,
    );

    for (const { spawn, building } of attributed) {
      expect(sorted(placedSpawns(planned[building!]!).map(({ pos }) => pos))).toContain(JSON.stringify(spawn.pos));
    }
  });
});
