import { composeLayout, type SiteComposition } from '@skelly/engine/internal/core/composeLayout.ts';
import { housingBlueprint } from '@skelly/engine/internal/core/housing.ts';
import { paperMapAt, paperMapBounds } from '@skelly/engine/internal/core/paperMap.ts';
import { layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';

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
  return { registry: content.registry, scenario, start };
};

/** The start ask's building, by the composition's record, which lists each building's origin in layout order. */
const startIndex = (composition: SiteComposition, ask: string): number => {
  const index = composition.buildings.findIndex((origin) => origin.role === 'ask' && origin.ask === ask);
  if (index < 0) {
    throw new Error(`no building of ask "${ask}"`);
  }
  return index;
};

it.each([11, 73])('the Holdout shelter stands at the centre of the site bounds (seed %s)', (seed) => {
  const { registry, scenario } = holdout();
  const { layout, composition } = composeLayout(seed, registry, scenario);
  const shelter = layout.buildings[startIndex(composition, scenario.start.ask)];
  const { x0, z0, x1, z1 } = scenario.bounds;
  expect(shelter?.position[0]).toBe((x0 + x1) / 2);
  expect(shelter?.position[2]).toBe((z0 + z1) / 2);
});

it.each([11, 73])('the Holdout start lies on the sheet its kit map covers, away from the edges (seed %s)', (seed) => {
  const { registry, scenario, start } = holdout();
  const mapRow = start.kit.find((row) => row.paperMap !== undefined);
  expect(mapRow?.paperMap).toBeDefined();
  const { layout } = composeLayout(seed, registry, scenario);
  const [x, , z] = layout.player.position;
  expect(paperMapAt(x, z)).toEqual(mapRow!.paperMap);
  const sheet = paperMapBounds(mapRow!.paperMap!);
  expect(Math.min(x - sheet.x0, sheet.x1 - x, z - sheet.z0, sheet.z1 - z)).toBeGreaterThanOrEqual(EDGE_MARGIN_METRES);
});

// The plant is the home (`packages/deadvox/docs/holdout.md`, "Home compound"), so the start's one placement holds a
// plant module, and its grid reaches every powered piece of that placement and nothing beyond it.
it('wires the start placement to its plant module, and no powered piece outside it', () => {
  const { registry, scenario } = holdout();
  let outside = 0;
  for (const seed of [11, 73]) {
    const { layout, composition } = composeLayout(seed, registry, scenario);
    const placements = layoutPieces(registry, seed, layout).buildings;
    const start = placements[startIndex(composition, scenario.start.ask)]!;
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
