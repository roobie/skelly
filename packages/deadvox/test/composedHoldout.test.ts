import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import { parkedOutline } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { makeConfig } from '@skelly/engine/internal/game/config.ts';
import { createWorldSetup } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';

it.each([11, 73])('starts Holdout through the composed-site factory with every wave resolved (seed %s)', (seed) => {
  const content = startupContent();
  const scenario = content.registry.scenarios.get('holdout');
  expect(scenario?.kind).toBe('composedSite');
  if (scenario?.kind !== 'composedSite') {
    throw new Error('Holdout needs a composed scenario');
  }
  const config = { ...makeConfig(seed, 32, content), startId: 'holdout', site: scenario.id };
  const setup = createWorldSetup(
    config,
    new ChunkMeshes(config.scale.blockSize, content.registry),
    quietMesherSource(),
  );
  const site = setup.site!;
  expect(site).toBeDefined();
  const composed = composeLayout(seed, content.registry, scenario);
  expect(site.spawn.pos).toEqual(composed.layout.player.position);
  expect(site.authoredPlacements?.length).toBe(scenario.asks.length);
  expect(scenario.eventRules.length).toBeGreaterThan(1);
  expect(site.eventRules?.length).toBe(scenario.eventRules.length);
  expect(site.eventRules).toEqual(composed.eventRules);
  expect(setup.scenario?.eventRules).toEqual(composed.eventRules);
  if (site.terrain?.kind !== 'authored') {
    throw new Error('Composed sites consume authored terrain');
  }
  const ground = createAuthoredGround(site.terrain.ground);
  for (const rule of site.eventRules!) {
    expect(rule.effects.length).toBeGreaterThan(0);
    for (const effect of rule.effects) {
      expect(Object.values(composed.anchors)).toContainEqual(effect.at);
      const [x, y, z] = effect.at;
      expect(y).toBe(ground.height(x, z, scenario.ground * 2) + 1);
    }
  }
});

// Holdout's start vehicles are made to fail: each holds some fuel short of a full tank and has worn parts, and none
// stands on the player's spawn.
it("parks Holdout's start vehicles short of fuel, worn and clear of the spawn", () => {
  const { registry } = startupContent();
  const scenario = registry.scenarios.get('holdout');
  if (scenario?.kind !== 'composedSite') {
    throw new Error('Holdout needs a composed scenario');
  }
  const { layout } = composeLayout(11, registry, scenario);
  const vehicles = layout.vehicles ?? [];
  expect(vehicles.length).toBeGreaterThan(0);
  const [px, , pz] = layout.player.position;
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
    const outline = parkedOutline(registry, vehicle);
    expect(px >= outline.x0 && px <= outline.x1 && pz >= outline.z0 && pz <= outline.z1).toBe(false);
  }
});
