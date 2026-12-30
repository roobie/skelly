import { Inventory } from '@skelly/engine/inventory';
import { selectBundledMods } from '@skelly/engine/packs';
import { starterRefusal } from '@skelly/engine/vehicles';
import { BlockEntities } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { parkVehicles } from './parkVehicles.ts';

/** The starts whose look is driving what it parks, or sitting at its wheel. */
const DRIVING_STARTS = [
  'vehicle-track',
  'handbrake-hill-look',
  'vehicle-yard-look',
  'truck-controls-look',
  'steering-wheel-look',
  'vehicle-drive-look',
  'engine-starts-look',
  'doors-moving-look',
  'vehicle-locks-look',
  'vehicle-condition-look',
];

it.each(DRIVING_STARTS)('%s parks every vehicle ready to start', (name) => {
  const id = `skelly.deadvox.scenario.${name}`;
  const { content, issues } = selectBundledMods(productModIntake, [], [], {
    startMod: { form: 'id', id },
    debug: true,
  });
  expect(issues).toEqual([]);
  const { registry } = content;
  const layout = registry.layouts.get(registry.starts.get(content.startModStart!)!.site)!;
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  parkVehicles(inventory, layout.vehicles!, 0.5);
  expect(layout.vehicles!.length).toBeGreaterThan(0);
  for (const { placementKey } of layout.vehicles!) {
    const build = inventory.vehicles.get(inventory.vehicles.idForPlacementKey(placementKey)!)!;
    expect.soft(starterRefusal(registry, build), placementKey).toBeUndefined();
  }
});
