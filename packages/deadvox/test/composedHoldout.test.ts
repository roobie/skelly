import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import { parkedOutline } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { makeConfig } from '@skelly/engine/internal/game/config.ts';
import { createWorldSetup, makeScale } from '@skelly/engine/world';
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

// Holdout's start vehicles are made to fail: each holds some fuel short of a full tank, has worn parts, and stands on
// level ground at its wheels' floor, clear of the player's spawn.
it.each([11, 73])("parks Holdout's start vehicles short of fuel, worn and level on the ground (seed %s)", (seed) => {
  const { registry } = startupContent();
  const scenario = registry.scenarios.get('holdout');
  if (scenario?.kind !== 'composedSite') {
    throw new Error('Holdout needs a composed scenario');
  }
  const { layout } = composeLayout(seed, registry, scenario);
  const vehicles = layout.vehicles ?? [];
  expect(vehicles.length).toBeGreaterThan(0);
  const site = new AuthoredSite(seed, registry, makeScale(0.5), layout);
  if (site.terrain.kind !== 'authored') {
    throw new Error('Composed sites consume authored terrain');
  }
  const ground = createAuthoredGround(site.terrain.ground);
  const [px, , pz] = layout.player.position;
  for (const vehicle of vehicles) {
    const fittings = registry.vehicleBlueprints.get(vehicle.blueprint)!.fittings;
    const fills = Object.entries(vehicle.liquids ?? {});
    expect(fills.length).toBeGreaterThan(0);
    for (const [fittingId, { volumeMicrolitres }] of fills) {
      const part = fittings.find(({ id }) => id === fittingId)!.part;
      expect(volumeMicrolitres).toBeGreaterThan(0);
      expect(volumeMicrolitres).toBeLessThan(registry.items.get(part)!.vessel!.capacityMicrolitres);
    }
    expect(Object.values(vehicle.wear ?? {}).some((wear) => wear > 0)).toBe(true);
    const outline = parkedOutline(registry, vehicle);
    expect(px >= outline.x0 && px <= outline.x1 && pz >= outline.z0 && pz <= outline.z1).toBe(false);
    // Every half-metre column under the outline stands at the vehicle's floor.
    for (let x = Math.ceil(outline.x0 * 2); x < Math.floor(outline.x1 * 2); x++) {
      for (let z = Math.ceil(outline.z0 * 2); z < Math.floor(outline.z1 * 2); z++) {
        expect((ground.height(x, z, scenario.ground * 2) + 1) / 2).toBe(vehicle.position[1]);
      }
    }
  }
});
