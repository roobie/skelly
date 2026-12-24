import type { CityPlan } from '@skelly/engine/internal/core/cityPlan.ts';
import { ownerColumn } from '@skelly/engine/internal/core/columnIndex.ts';
import { ScenarioCitySite } from '@skelly/engine/internal/core/scenarioCity.ts';
import { TEMPLATE_BLOCK_SIZE } from '@skelly/engine/internal/core/settlementSpawns.ts';
import { placedSpawns } from '@skelly/engine/internal/core/templates.ts';
import { type CityOrigin, CitySite, makeScale, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { destinations, mapBuildings } from '../src/siteMapInspect.ts';
import { drawnSite } from '../src/siteMapModel.ts';
import { composedFixture, fixtureStart } from './fixtures/scenario.ts';
import { content } from './fixtures/startupContent.ts';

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
  const templates = new Map(base.templates);
  for (const template of [host, event, dressing('fixture_lining'), dressing('fixture_gate')]) {
    templates.set(template.id, template);
  }
  const registry = { ...base, templates };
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
    ],
    perimeter: {
      block: 'fixture_solid',
      height: 6,
      thickness: 2,
      lining: { assembly: 'fixture_lining', pitch: 6 },
      gate: { assembly: 'fixture_gate' },
    },
    ring: { pool: 'fixture_pool', setback: 6 },
    streetProps: ['fixture_small_house'],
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

describe('what placed a city building', () => {
  it('records, for every placement, the step of the planner that placed it', () => {
    const { site } = fullCity();
    const { origins, placements } = site.plan;

    expect(origins).toHaveLength(placements.length);
    expect(origins.flatMap((origin, index) => (agrees(site, origin, index) ? [] : [{ origin, index }]))).toEqual([]);
    expect([...new Set(origins.map(({ role }) => role))].sort()).toEqual(
      ['event', 'fill', 'landmark', 'lead', 'lot', 'perimeter', 'ring', 'service', 'start', 'streetProp'].sort(),
    );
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

  it('lists every footprint but the street props and wall dressings as a destination', () => {
    const { model } = drawn();
    const buildings = mapBuildings(model);
    const passedBy = buildings.filter(({ origin }) => origin?.role === 'streetProp' || origin?.role === 'perimeter');
    expect(passedBy.length).toBeGreaterThan(0);

    const listed = destinations(model).map(({ index }) => index);

    expect(listed.toSorted((a, b) => a - b)).toEqual(
      buildings.filter((building) => !passedBy.includes(building)).map(({ index }) => index),
    );
  });

  it("shows each footprint's loot as the run is stocked with it", () => {
    const { site, map } = drawn();
    const points = map.layout!.buildings.flatMap((_, index) => map.inspection!.loot(index).points);
    const stocked = columns.flatMap(([cx, cz]) => site.lootPointsIn(cx, cz));
    const cells = (list: readonly { position: Vec3 }[]) => [...new Set(sorted(list.map(({ position }) => position)))];

    expect(stocked.length).toBeGreaterThan(0);
    expect(cells(points)).toEqual(cells(stocked));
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
