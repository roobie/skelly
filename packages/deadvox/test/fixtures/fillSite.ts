// A small composed site of one place ask, the home, followed by whatever asks a case names, with its pools and
// templates; see `docs/decisions/0010-composed-sites.md`, "Fill asks".
import { buildRegistry } from '@skelly/engine/content';
import {
  type ComposedSiteDef,
  ComposedSiteSchema,
  type FillAskDef,
} from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { ContentFile } from '@skelly/engine/internal/core/schema.ts';
import { parse } from 'valibot';
import { fixtureLootContext } from '../economyFixtures.ts';
import { fixtureScenario, fixtureScenarioSources, fixtureStartRow } from './scenario.ts';

export const CELL = 40;
export const BOUNDS = { x0: -80, z0: -80, x1: 80, z1: 80 };
export const HUT = 'fixture_hut';
/** A paving block that eases its rises, for a road profile's surface. */
export const PAVING = 'fixture_paving';
export const BARN = 'fixture_barn';

type PoolRows = { id: string; weight: number; atLeast?: number; atMost?: number }[];
export const pool = (id: string, rows: PoolRows) => ({
  id,
  choices: rows.map(({ id: template, ...row }) => ({ ref: { kind: 'template' as const, id: template }, ...row })),
});

export const fill = (ask: Partial<FillAskDef> = {}) => ({
  kind: 'fill' as const,
  id: 'land',
  cellMetres: CELL,
  rest: { pool: 'huts' },
  ...ask,
});

export const scenarioWith = (asks: unknown[], patch: Record<string, unknown> = {}): ComposedSiteDef => {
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

export const hall = (id: string, [along, depth]: [number, number]) => ({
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

export const load = (
  scenario: ComposedSiteDef,
  pools: ReturnType<typeof pool>[] = [pool('huts', [{ id: HUT, weight: 1 }])],
  templates: ReturnType<typeof hall>[] = [],
  roadProfiles: NonNullable<ContentFile['roadProfiles']> = [],
) => {
  const sources = fixtureScenarioSources();
  const data = sources[0]!.data as ContentFile;
  data.roadProfiles = [...(data.roadProfiles ?? []), ...roadProfiles];
  // A road's paving eases its rises along its length, as a routed road's surface must.
  const solid = data.blocks!.find(({ id }) => id === 'fixture_solid')!;
  data.blocks!.push({ ...solid, id: PAVING, name: 'Fixture paving', rampLength: 8, slopesFrom: 'any' });
  data.scenarios = [scenario];
  data.starts = [fixtureStartRow(null, { site: scenario.id })];
  data.templates!.push(hall(HUT, [3, 4]), hall(BARN, [6, 8]), ...templates);
  data.mapPools = [...(data.mapPools ?? []), ...pools];
  return buildRegistry(sources);
};

/** How far from the home `nearHuts` claims cells. */
export const NEAR_METRES = 60;

/** A mix row of huts asking more cells than its distance curve weights: it has weight only near the home. */
export const nearHuts = {
  pool: 'huts',
  count: 16,
  distance: {
    from: 'home',
    curve: [
      [0, 1],
      [NEAR_METRES, 1],
    ] as [number, number][],
  },
};
