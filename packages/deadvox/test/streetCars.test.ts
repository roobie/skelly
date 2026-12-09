import { buildRegistry, type Registry } from '@skelly/engine/content';
import { buildCityPlan, type CityPlan, cityGridOf } from '@skelly/engine/internal/core/cityPlan.ts';
import type { CityScenarioDef, ContentFile, TemplateDef } from '@skelly/engine/internal/core/schema.ts';
import { BLOCK_SIZE, CHUNK, type Chunk, CitySite, footprint, makeScale, toChunk } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import { startupContent } from './baseRegistry.ts';
import { FIXTURE_MATERIAL, fixtureBreach, fixtureLootContext, fixtureMaterialContent } from './economyFixtures.ts';
import { defaultStartOf, fixtureScenario, fixtureScenarioSources } from './fixtures/scenario.ts';
import { terrainFor } from './fixtures/terrain.ts';
import { vehicleContent } from './fixtures/vehicleContent.ts';
import { sweepGroup } from './sweeps.ts';

const { registry, issues } = startupContent();

/** The template ids of the street prop pools a city names. */
const streetPropIds = (content: Registry, streetProps: readonly string[]) =>
  streetProps.flatMap((id) => content.mapPools.get(id)!.choices.map(({ ref }) => ref.id));

/** The production city that parks cars in its streets. */
const streetCarCity = (): CityScenarioDef => {
  const scenario = [...registry.scenarios.values()].find(
    (candidate) => candidate.kind === 'assembledCity' && candidate.city.streetProps?.length,
  );
  if (scenario?.kind !== 'assembledCity') {
    throw new Error('some assembled city places street props');
  }
  return scenario;
};

const mod = (value: number, period: number) => ((value % period) + period) % period;

/**
 * Each placed item template whose cells all stand on the surface, checked cell by cell: the generated chunk must keep
 * the surface block there. An item template is a floor pad plus furniture; a pad that stamps its own block shows as a
 * patch on the street.
 */
const padSurfaceMismatches = (content: Registry, plan: CityPlan, seed: number) => {
  const scale = makeScale(0.5);
  const terrain = terrainFor(new CitySite(seed, content, scale, plan), content, scale, seed);
  const mismatches = new Set<string>();
  let checked = 0;
  for (const placement of plan.placements) {
    const { template, origin } = placement;
    const [w, d] = footprint(placement);
    const cells = Array.from(
      { length: w * d },
      (_, i) => [origin[0] + (i % w), origin[2] + Math.floor(i / w)] as const,
    );
    const padOnly = !template.blocks.slice(template.size[0] * template.size[2]).some((block) => block !== 0);
    if (!padOnly || template.pieces.length === 0 || !cells.every(([x, z]) => terrain.top(x, z) !== undefined)) {
      continue;
    }
    const chunks = new Map<string, Chunk>();
    for (const [x, z] of cells) {
      const [cx, cy, cz] = [toChunk(x), toChunk(origin[1]), toChunk(z)];
      const key = `${cx},${cy},${cz}`;
      if (!chunks.has(key)) {
        chunks.set(key, terrain.generateChunk([cx, cy, cz]));
      }
      checked += 1;
      if (chunks.get(key)!.get(mod(x, CHUNK), mod(origin[1], CHUNK), mod(z, CHUNK)) !== terrain.top(x, z)) {
        mismatches.add(template.id);
      }
    }
  }
  return { checked, mismatches: [...mismatches] };
};

/** A street pad standing in for a parked car: a ground pad under one crate. */
const fixturePad = (id: string): TemplateDef => ({
  id,
  lootContext: fixtureLootContext(),
  size: [2, 2, 3],
  palette: { '.': 'air', g: { ground: true }, C: { furniture: 'fixture_crate' } },
  layers: [
    ['gg', 'gg', 'gg'],
    ['C.', '..', '..'],
  ],
});

/** The fixture city with one street prop pool of two pads, drawn once per cell. */
const fixtureStreet = () => {
  const scenario = fixtureScenario();
  scenario.city = { ...scenario.city, street: 8, blocksX: 2, blocksZ: 2, streetProps: ['fixture_street_pads'] };
  const pads = [fixturePad('fixture_pad_a'), fixturePad('fixture_pad_b')];
  const built = buildRegistry([
    ...fixtureScenarioSources(scenario),
    {
      source: 'street-pads-fixture.json',
      data: {
        templates: pads,
        mapPools: [
          { id: 'fixture_street_pads', choices: pads.map(({ id }) => ({ ref: { kind: 'template', id }, weight: 1 })) },
        ],
      },
    },
  ]);
  if (built.issues.length > 0) {
    throw new Error(JSON.stringify(built.issues));
  }
  const plan = (seed: number) =>
    buildCityPlan({ seed, registry: built.registry, floor: 0, grid: cityGridOf(built.registry, scenario.city) });
  return { registry: built.registry, pads: pads.map(({ id }) => id), plan };
};

it("parks street cars of several blueprints, each stripped of a different part set, in the city's street props", () => {
  expect(issues).toEqual([]);
  const looks = streetPropIds(registry, streetCarCity().city.streetProps!).map(
    (id) => registry.furniture.get(id)!.vehicle!,
  );
  const field = (pick: (vehicle: (typeof looks)[number]) => unknown) =>
    new Set(looks.map((vehicle) => JSON.stringify(pick(vehicle))));
  expect(field((vehicle) => vehicle).size).toBeGreaterThan(1);
  expect(field((vehicle) => vehicle.blueprint).size).toBeGreaterThan(1);
  expect(field((vehicle) => vehicle.removed).size).toBeGreaterThan(1);
});

it('draws each street prop from its pool per cell, varying across cells and repeating for a seed', () => {
  const { pads, plan } = fixtureStreet();
  const drawn = (seed: number) =>
    plan(seed)
      .placements.filter(({ template }) => pads.includes(template.id))
      .map(({ template }) => template.id);
  const draws = drawn(1);
  expect(new Set(draws)).toEqual(new Set(pads));
  expect(drawn(1)).toEqual(draws);
});

it('keeps the street surface under every placed street pad standing on a street cell', () => {
  const { registry: fixture, pads, plan } = fixtureStreet();
  const city = plan(1);
  expect(city.placements.filter(({ template }) => pads.includes(template.id)).length).toBeGreaterThan(0);
  const { checked, mismatches } = padSurfaceMismatches(fixture, city, 1);
  expect(checked).toBeGreaterThan(0);
  expect(mismatches).toEqual([]);
});

// Each case plans a production city; the fixture street above keeps the surface rule in the default run.
sweepGroup('street surface in a production city plan', () => {
  it('keeps the street surface under every placed item standing on a street cell', () => {
    const scenario = streetCarCity();
    const plan = buildCityPlan({
      seed: 1,
      registry,
      grid: cityGridOf(registry, scenario.city),
      floor: 0,
      scenario,
      start: defaultStartOf(registry, scenario),
    });
    const { checked, mismatches } = padSurfaceMismatches(registry, plan, 1);
    expect(checked).toBeGreaterThan(0);
    expect(mismatches).toEqual([]);
  });
});

// A wreck look over a content vehicle blueprint takes its finishes from the blueprint's fittings, and its blocks
// from the same fitted collision the renderer draws, so it is refused when that collision blocks nowhere or
// spills outside the piece.
const vehicleFixtureSources = vehicleContent(baseSources);
const wreckVehicle = { blueprint: 'police_car', removed: [] as string[], solidFill: 0.4 };
const checkWreck = (
  override: Partial<typeof wreckVehicle>,
  size: [number, number, number] = [4, 4, 10],
  sources = vehicleFixtureSources,
) => {
  const data: ContentFile = {
    ...fixtureMaterialContent(),
    furniture: [
      {
        id: 'fixture_wreck',
        name: 'Wreck',
        size,
        color: '#5b605c',
        vehicle: { ...wreckVehicle, ...override },
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
      },
    ],
  };
  return buildRegistry([...sources, { source: 'fixture-wreck.json', data }]).issues.filter(
    ({ source }) => source === 'fixture-wreck.json',
  );
};

it('accepts a content blueprint wreck look, and refuses one whose parts block nowhere or outside its size', () => {
  const everyFitting = buildRegistry(vehicleFixtureSources)
    .registry.vehicleBlueprints.get('police_car')!
    .fittings.map(({ id }) => id);
  expect(checkWreck({})).toEqual([]);
  expect(checkWreck({ removed: ['no-such-fitting'] }).length).toBeGreaterThan(0);
  expect(checkWreck({ blueprint: 'no_such_blueprint' }).length).toBeGreaterThan(0);
  for (const refused of [checkWreck({ removed: everyFitting }), checkWreck({}, [1, 1, 1])]) {
    expect(refused.some(({ message }) => message.includes('must block somewhere'))).toBe(true);
  }
});

it('reports rather than throws when a furniture blueprint has an unsound part', () => {
  const sources = vehicleFixtureSources.map(({ source, data }) => ({
    source,
    data: {
      ...(data as ContentFile),
      models: (data as ContentFile).models?.map((model) => ({ ...model, parts: undefined })),
    },
  }));
  expect(checkWreck({}, [4, 4, 10], sources).some(({ message }) => message.includes('unsound part'))).toBe(true);
});

it('reflects paired vehicle parts across the centre plane rather than pointing both outboard', async () => {
  const { placeFitting } = await import('@skelly/engine/internal/core/vehicleBlueprint.ts');
  let checked = 0;
  for (const blueprint of registry.vehicleBlueprints.values()) {
    for (const near of blueprint.fittings.filter(({ id }) => id.endsWith('_near'))) {
      const far = blueprint.fittings.find(({ id }) => id === `${near.id.slice(0, -5)}_far`);
      if (!far || far.part !== near.part) {
        continue;
      }
      const bounds = (fitting: typeof near) => {
        const boxes = placeFitting(registry, fitting).collision;
        return [Math.min(...boxes.map(({ min }) => min[0])), Math.max(...boxes.map(({ max }) => max[0]))];
      };
      const [low, high] = bounds(near);
      const [farLow, farHigh] = bounds(far);
      expect(farLow, `${blueprint.id}/${far.id}`).toBeCloseTo(-high!);
      expect(farHigh, `${blueprint.id}/${far.id}`).toBeCloseTo(-low!);
      checked += 1;
    }
  }
  expect(checked).toBeGreaterThan(0);
});

/** The `x,y,z` cells each column's span fills to at least `solidFill`, height included. */
const solidCells = (spans: ReadonlyMap<string, readonly [number, number]>, solidFill: number): Set<string> => {
  const solid = new Set<string>();
  for (const [column, [low, high]] of spans) {
    const [x, z] = column.split(',');
    for (let y = Math.floor(low); y < Math.ceil(high); y += 1) {
      if (Math.min(y + 1, high) - Math.max(y, low) >= solidFill) {
        solid.add(`${x},${y},${z}`);
      }
    }
  }
  return solid;
};

it('blocks exactly the cells kept collision fills in every vehicle look', async () => {
  const { contentVehicleBlocks, contentVehicleFrame } = await import(
    '@skelly/engine/internal/core/vehicleShapeSolid.ts'
  );
  const { placeFitting } = await import('@skelly/engine/internal/core/vehicleBlueprint.ts');
  const wrecks = [...registry.furniture.values()].filter(({ vehicle }) => vehicle);
  expect(wrecks.length).toBeGreaterThan(0);
  for (const def of wrecks) {
    const vehicleLook = def.vehicle!;
    const { cx, cy, cz } = contentVehicleFrame(registry, vehicleLook);
    const blocked = new Set(contentVehicleBlocks(registry, vehicleLook, def.size, BLOCK_SIZE).map(String));
    const spans = new Map<string, [number, number]>();
    const boxes = registry.vehicleBlueprints
      .get(vehicleLook.blueprint)!
      .fittings.filter(({ id }) => !vehicleLook.removed.includes(id))
      .flatMap((fitting) => placeFitting(registry, fitting).collision);
    for (const { min, max } of boxes) {
      for (
        let x = Math.floor(def.size[0] / 2 - (max[0] - cx) / BLOCK_SIZE);
        x < Math.ceil(def.size[0] / 2 - (min[0] - cx) / BLOCK_SIZE);
        x += 1
      ) {
        for (
          let z = Math.floor(def.size[2] / 2 - (max[2] - cz) / BLOCK_SIZE);
          z < Math.ceil(def.size[2] / 2 - (min[2] - cz) / BLOCK_SIZE);
          z += 1
        ) {
          const key = `${x},${z}`;
          const previous = spans.get(key);
          spans.set(key, [
            Math.min(previous?.[0] ?? Number.POSITIVE_INFINITY, (min[1] - cy) / BLOCK_SIZE),
            Math.max(previous?.[1] ?? Number.NEGATIVE_INFINITY, (max[1] - cy) / BLOCK_SIZE),
          ]);
        }
      }
    }
    expect(spans.size, def.id).toBeGreaterThan(0);
    const solid = solidCells(spans, vehicleLook.solidFill);
    expect(solid.size, def.id).toBeGreaterThan(0);
    // Exactly those cells, height included: a removed fitting's cells clear, and a kept one's stay.
    expect(blocked, def.id).toEqual(solid);
  }
});

const checkShaped = (solidFill: number, height = 0.5) => {
  const shape = [{ position: [0, 0, 0] as [number, number, number], size: [1, height, 1] as [number, number, number] }];
  const data: ContentFile = {
    ...fixtureMaterialContent(),
    furniture: [
      {
        id: 'fixture_bench',
        name: 'Bench',
        size: [1, 1, 1],
        color: '#5b605c',
        massKg: 1,
        shape,
        solidFill,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
      },
    ],
  };
  return buildRegistry([{ source: 'fixture-bench.json', data }]).issues;
};

it('refuses a shaped piece whose solid cells are empty or spill out of its size, naming the piece', () => {
  expect(checkShaped(0.01)).toEqual([]);
  for (const refused of [checkShaped(1), checkShaped(0.01, 2)]) {
    expect(refused.some(({ message }) => message.includes('"fixture_bench"'))).toBe(true);
  }
});
