import { authoredLayoutIssues } from '@skelly/engine/internal/core/authoredLayout.ts';
import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import { housingBlueprint } from '@skelly/engine/internal/core/housing.ts';
import { paperMapAt, paperMapBounds } from '@skelly/engine/internal/core/paperMap.ts';
import { layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { placedVehicles } from '@skelly/engine/internal/core/templates.ts';
import { makeConfig } from '@skelly/engine/internal/game/config.ts';
import { createWorldSetup } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';
import { sweepGroup } from './sweeps.ts';

const SEEDS = [11, 73];
// Metres a start keeps from every edge of its sheet; a property of the placement, not a pinned coordinate.
const EDGE_MARGIN_METRES = 64;

const holdout = () => {
  const content = startupContent();
  const scenario = content.registry.scenarios.get('holdout');
  if (scenario?.kind !== 'composedSite') {
    throw new Error('Holdout needs a composed scenario');
  }
  const start = content.registry.starts.get('holdout');
  if (!start) {
    throw new Error('Holdout needs its start row');
  }
  const shelter = scenario.asks.find(({ id }) => id === scenario.start.ask);
  if (shelter?.kind !== 'place') {
    throw new Error('Holdout starts at a place ask');
  }
  return { content, registry: content.registry, scenario, start, shelter };
};

// One composition per seed serves every witness that reads the layout; only the factory witness composes again,
// because it checks that the factory reconstructs the same site on its own.
const composedBySeed = new Map<number, ReturnType<typeof composeLayout>>();
const composed = (seed: number) => {
  let result = composedBySeed.get(seed);
  if (!result) {
    const { registry, scenario } = holdout();
    result = composeLayout(seed, registry, scenario);
    composedBySeed.set(seed, result);
  }
  return result;
};

// The plant's stores and destinations are placed by distance from the home, and the kit map covers the land around
// the start, so the home takes a fixed spot at the centre (`packages/deadvox/docs/holdout.md`, "Site placement and the
// start"). That composition honours a fixed spot is `test/composeLayout.test.ts`'s to prove.
it('fixes the Holdout shelter at the centre of the site bounds', () => {
  const { scenario, shelter } = holdout();
  const { x0, z0, x1, z1 } = scenario.bounds;
  expect(shelter.at).toEqual([(x0 + x1) / 2, (z0 + z1) / 2]);
});

/** The sheet the start kit's map covers, and how far `[x, z]` stands inside it. */
const onKitSheet = (start: ReturnType<typeof holdout>['start'], x: number, z: number) => {
  const sheet = start.kit.find((row) => row.paperMap !== undefined)?.paperMap;
  if (sheet === undefined) {
    throw new Error('Holdout kit needs a paper map');
  }
  const bounds = paperMapBounds(sheet);
  return { sheet, at: paperMapAt(x, z), inset: Math.min(x - bounds.x0, bounds.x1 - x, z - bounds.z0, bounds.z1 - z) };
};

// The content side of the composed kit-sheet witness below: the start's building stands on the sheet its map covers.
it("fixes the Holdout shelter's spot on the sheet its kit map covers, away from the edges", () => {
  const { start, shelter } = holdout();
  const [x, z] = shelter.at!;
  const { sheet, at, inset } = onKitSheet(start, x, z);
  expect(at).toEqual(sheet);
  expect(inset).toBeGreaterThanOrEqual(EDGE_MARGIN_METRES);
});

// Holdout's start vehicles are made to fail: each holds some fuel short of a full tank and has worn parts.
it("parks Holdout's start vehicles short of fuel and worn", () => {
  const { registry, scenario } = holdout();
  const vehicles = scenario.asks.flatMap((ask) => (ask.kind === 'place' ? (ask.vehicles ?? []) : []));
  expect(vehicles.length).toBeGreaterThan(0);
  for (const vehicle of vehicles) {
    const { fittings } = registry.vehicleBlueprints.get(vehicle.blueprint)!;
    const fills = Object.entries(vehicle.liquids ?? {});
    expect(fills.length).toBeGreaterThan(0);
    for (const [fittingId, { volumeMicrolitres }] of fills) {
      const { part } = fittings.find(({ id }) => id === fittingId)!;
      expect(volumeMicrolitres).toBeGreaterThan(0);
      expect(volumeMicrolitres).toBeLessThan(registry.items.get(part)!.vessel!.capacityMicrolitres);
    }
    expect(Object.values(vehicle.wear ?? {}).some((wear) => wear > 0)).toBe(true);
  }
});

sweepGroup('the composed Holdout site', () => {
  it.each(SEEDS)(
    'starts Holdout through the composed-site factory with every wave, occupant and roaming group on the ground (seed %s)',
    (seed) => {
      const { content, scenario } = holdout();
      const config = { ...makeConfig(seed, 32, content), startId: 'holdout', site: scenario.id };
      const setup = createWorldSetup(
        config,
        new ChunkMeshes(config.scale.blockSize, content.registry),
        quietMesherSource(),
      );
      const site = setup.site!;
      expect(site).toBeDefined();
      const { layout, eventRules, anchors } = composed(seed);
      expect(site.spawn.pos).toEqual(layout.player.position);
      expect(site.authoredPlacements?.length).toBe(layout.buildings.length);
      expect(layout.buildings.length).toBeGreaterThan(scenario.asks.length);
      expect(eventRules.length).toBeGreaterThan(1);
      expect(site.eventRules).toEqual(eventRules);
      expect(setup.scenario?.eventRules).toEqual(eventRules);
      if (site.terrain?.kind !== 'authored') {
        throw new Error('Composed sites consume authored terrain');
      }
      const ground = createAuthoredGround(site.terrain.ground);
      for (const rule of site.eventRules!) {
        expect(rule.effects.length).toBeGreaterThan(0);
        for (const effect of rule.effects) {
          expect(Object.values(anchors)).toContainEqual(effect.at);
          const [x, y, z] = effect.at;
          expect(y).toBe(ground.height(x, z, scenario.ground * 2) + 1);
        }
      }
      const { actors, hordes = [] } = layout;
      expect(actors.length).toBeGreaterThan(0);
      expect(hordes.length).toBeGreaterThan(0);
      for (const { position } of [...actors, ...hordes]) {
        const [x, y, z] = position.map((metres) => metres * 2) as [number, number, number];
        const floor = ground.height(Math.floor(x), Math.floor(z), scenario.ground * 2);
        expect(y, `spawn at ${position} stands on the ground`).toBe(floor + 1);
      }
    },
  );

  it.each(SEEDS)('the Holdout start lies on the sheet its kit map covers, away from the edges (seed %s)', (seed) => {
    const [x, , z] = composed(seed).layout.player.position;
    const { sheet, at, inset } = onKitSheet(holdout().start, x, z);
    expect(at).toEqual(sheet);
    expect(inset).toBeGreaterThanOrEqual(EDGE_MARGIN_METRES);
  });

  // The plant is the home (`packages/deadvox/docs/holdout.md`, "Home compound"), so the start's one placement holds a
  // plant module, and its grid reaches every powered piece of that placement and nothing beyond it.
  it('wires the start placement to its plant module, and no powered piece outside it', () => {
    const { registry, shelter } = holdout();
    let outside = 0;
    for (const seed of SEEDS) {
      const { layout } = composed(seed);
      const placements = layoutPieces(registry, seed, layout).buildings;
      // The shelter is the one building standing on its fixed spot: buildings never overlap, so none shares its corner.
      const index = layout.buildings.findIndex(
        ({ position: [x, , z] }) => x === shelter.at?.[0] && z === shelter.at?.[1],
      );
      expect(index, `seed ${seed}: the shelter stands on its fixed spot`).toBeGreaterThanOrEqual(0);
      const start = placements[index]!;
      const key = ({ type, pos }: { type: string; pos: readonly number[] }) => `${type}@${pos.join(',')}`;
      const home = new Set(placedPowerDevices(registry, [start]).map(key));
      const devices = placedPowerDevices(registry, placements);
      const module = devices.find((device) => home.has(key(device)) && housingBlueprint(registry, device.type));
      expect(module, `seed ${seed}: the start placement holds a plant module`).toBeDefined();
      for (const device of devices) {
        expect(device.grid === module!.grid, `seed ${seed}: ${key(device)} on the plant's grid`).toBe(
          home.has(key(device)),
        );
      }
      outside += devices.filter((device) => !home.has(key(device))).length;
    }
    expect(outside, 'some powered piece stands outside the home on a checked seed').toBeGreaterThan(0);
  });

  // Each start vehicle, and each one a building parks, stands clear by the check an authored layout's vehicles pass.
  it.each(SEEDS)("parks Holdout's vehicles clear of its buildings and spawns (seed %s)", (seed) => {
    const { registry } = holdout();
    const { layout } = composed(seed);
    expect(layout.vehicles?.length).toBeGreaterThan(0);
    const placements = layoutPieces(registry, seed, layout).buildings;
    expect(placements.flatMap(placedVehicles).length).toBeGreaterThan(0);
    expect(authoredLayoutIssues(layout, registry, placements).filter(([path]) => path.includes('vehicle'))).toEqual([]);
  });
});
