import { authoredLayoutIssues, inPolygon } from '@skelly/engine/internal/core/authoredLayout.ts';
import { buildingFootprint } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { LOT_APRON_M, LOT_REACH_M, profileHeight } from '@skelly/engine/internal/core/authoredTerrain.mjs';
import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import type { ComposedSiteDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import type { Rect } from '@skelly/engine/internal/core/site.ts';
import { layoutGround, layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { parkedOutline } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { sweepGroup } from './sweeps.ts';

// Holdout's relief, drawn per seed: these hold for every seed, so they sweep a few. See
// `packages/deadvox/docs/holdout.md`, "Relief".
const SEEDS = [3, 11, 29, 73, 101, 257];

const holdout = () => {
  const { registry } = startupContent();
  const scenario = registry.scenarios.get('holdout');
  if (scenario?.kind !== 'composedSite' || !scenario.relief) {
    throw new Error('Holdout needs a composed scenario with a relief');
  }
  return { registry, scenario: scenario as ComposedSiteDef & { relief: NonNullable<ComposedSiteDef['relief']> } };
};

const grow = (rect: Rect, by: number): Rect => ({
  x0: rect.x0 - by,
  z0: rect.z0 - by,
  x1: rect.x1 + by,
  z1: rect.z1 + by,
});
const inside = (rect: Rect, x: number, z: number): boolean =>
  x >= rect.x0 && x < rect.x1 && z >= rect.z0 && z < rect.z1;

const builtGround = (registry: ReturnType<typeof startupContent>['registry'], seed: number, layout: SiteLayoutDef) =>
  createAuthoredGround(layoutGround(registry, seed, layout, layoutPieces(registry, seed, layout)));

/**
 * Whether a point is open land: a building or parked vehicle stands on its footprint and its apron holds that floor,
 * and shores turn the ground to sand. A lot's blend past its apron is open land, which a walker must be able to climb.
 */
const openLand = (registry: ReturnType<typeof startupContent>['registry'], layout: SiteLayoutDef) => {
  const held = [
    ...layout.buildings.map((building) => grow(buildingFootprint(registry, building), LOT_APRON_M)),
    ...(layout.vehicles ?? []).map((vehicle) => grow(parkedOutline(registry, vehicle), LOT_APRON_M)),
  ];
  const wet = (layout.water ?? []).flatMap(({ polygon, shore }) =>
    [-shore - 1, 0, shore + 1].flatMap((dx) => [-shore - 1, 0, shore + 1].map((dz) => ({ polygon, dx, dz }))),
  );
  return (x: number, z: number): boolean =>
    !(
      held.some((rect) => inside(rect, x, z)) || wet.some(({ polygon, dx, dz }) => inPolygon([x + dx, z + dz], polygon))
    );
};

const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** The columns a walk is read at: the land on a coarse grid, and every column of each lot's blend, where a lot's floor
 * meets the slope. */
const walkColumns = (registry: ReturnType<typeof startupContent>['registry'], layout: SiteLayoutDef): Set<string> => {
  const columns = new Set<string>();
  const { bounds } = layout;
  for (let cx = Math.floor(bounds.x0 * 2); cx < bounds.x1 * 2 - 2; cx += 6) {
    for (let cz = Math.floor(bounds.z0 * 2); cz < bounds.z1 * 2 - 2; cz += 6) {
      columns.add(`${cx},${cz}`);
    }
  }
  const lots = [
    ...layout.buildings.map((building) => buildingFootprint(registry, building)),
    ...(layout.vehicles ?? []).map((vehicle) => parkedOutline(registry, vehicle)),
  ];
  for (const rect of lots.map((lot) => grow(lot, LOT_REACH_M + 1))) {
    for (let cx = Math.floor(rect.x0 * 2); cx < rect.x1 * 2; cx++) {
      for (let cz = Math.floor(rect.z0 * 2); cz < rect.z1 * 2; cz++) {
        columns.add(`${cx},${cz}`);
      }
    }
  }
  return columns;
};

sweepGroup('Holdout relief', () => {
  it.each(SEEDS)('places every required ask once and reports no layout issue (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout, composition } = composeLayout(seed, registry, scenario);
    const places = scenario.asks.filter((ask) => ask.kind === 'place');
    const plans = scenario.asks.filter((ask) => ask.kind === 'compound');
    expect(places.length).toBeGreaterThan(0);
    expect(plans.length).toBeGreaterThan(0);

    const { buildings: origins, compounds } = composition;
    expect(origins).toHaveLength(layout.buildings.length);
    const placed = origins.flatMap((origin) => (origin.role === 'ask' ? [origin.ask] : []));
    expect(placed.sort()).toEqual(places.map(({ id }) => id).sort());
    expect(compounds.map(({ ask }) => ask).sort()).toEqual(plans.map(({ id }) => id).sort());

    const children = origins.flatMap((origin, index) =>
      origin.role === 'compound' ? [{ ...origin, building: layout.buildings[index]! }] : [],
    );
    expect(children).toHaveLength(plans.reduce((total, plan) => total + plan.children.length, 0));
    for (const plan of plans) {
      const { rect, turn } = compounds.find(({ ask }) => ask === plan.id)!;
      const [width, depth] = plan.size;
      expect([rect.x1 - rect.x0, rect.z1 - rect.z0], plan.id).toEqual(turn % 2 ? [depth, width] : plan.size);
      const members = children.filter(({ ask }) => ask === plan.id);
      expect(members.map(({ child }) => child).sort(), plan.id).toEqual(plan.children.map(({ id }) => id).sort());
      for (const { child, building } of members) {
        const { x0, z0, x1, z1 } = buildingFootprint(registry, building);
        const contained = x0 >= rect.x0 && z0 >= rect.z0 && x1 <= rect.x1 && z1 <= rect.z1;
        expect(contained, `${plan.id}/${child} stands inside the compound`).toBe(true);
      }
    }
    expect(authoredLayoutIssues(layout, registry)).toEqual([]);
  });

  it.each(SEEDS)('keeps the edge band and the ground around the home calm (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout } = composeLayout(seed, registry, scenario);
    const { bounds, ground } = layout;
    const band = scenario.relief.edgeMetres;
    const calm: [number, number][] = [];
    for (let along = 0; along <= 1; along += 1 / 128) {
      for (const depth of [0, band / 2, band - 0.5]) {
        const x = bounds.x0 + (bounds.x1 - bounds.x0) * along;
        const z = bounds.z0 + (bounds.z1 - bounds.z0) * along;
        calm.push([x, bounds.z0 + depth], [x, bounds.z1 - depth], [bounds.x0 + depth, z], [bounds.x1 - depth, z]);
      }
    }
    const home = buildingFootprint(registry, layout.buildings[0]!);
    const around = grow(home, scenario.relief.aroundFixedMetres);
    for (let x = around.x0; x < around.x1; x += 2) {
      for (let z = around.z0; z < around.z1; z += 2) {
        calm.push([x, z]);
      }
    }
    expect(calm.filter(([x, z]) => profileHeight(layout, x, z) !== ground)).toEqual([]);
  });

  it.each(SEEDS)('keeps every open slope a walk, a block at most between neighbouring columns (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout } = composeLayout(seed, registry, scenario);
    const ground = builtGround(registry, seed, layout);
    const natural = scenario.ground * 2;
    const open = openLand(registry, layout);
    const columns = walkColumns(registry, layout);
    const steep: string[] = [];
    for (const column of columns) {
      const [cx, cz] = column.split(',').map(Number) as [number, number];
      if (!open((cx + 0.5) / 2, (cz + 0.5) / 2)) {
        continue;
      }
      const here = ground.height(cx, cz, natural);
      const step = Math.max(...NEIGHBOURS.map(([dx, dz]) => Math.abs(ground.height(cx + dx, cz + dz, natural) - here)));
      if (step > 1) {
        steep.push(`column ${column} steps ${step} blocks`);
      }
    }
    expect(steep).toEqual([]);
  });

  it.each(SEEDS)('holds each body of water in a hollow, its rim at or above its level (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout } = composeLayout(seed, registry, scenario);
    const ground = builtGround(registry, seed, layout);
    const water = layout.water ?? [];
    expect(water.length).toBeGreaterThan(0);
    const walls: string[] = [];
    for (const [index, { polygon, level }] of water.entries()) {
      polygon.forEach((a, i) => {
        const b = polygon[(i + 1) % polygon.length]!;
        const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5);
        for (let step = 0; step < steps; step++) {
          const x = a[0] + ((b[0] - a[0]) * step) / steps;
          const z = a[1] + ((b[1] - a[1]) * step) / steps;
          const top = (ground.height(Math.floor(x * 2), Math.floor(z * 2), scenario.ground * 2) + 1) * 0.5;
          if (top < level) {
            walls.push(`water[${index}] at ${x},${z}: bank ${top} below level ${level}`);
          }
        }
      });
    }
    expect(walls).toEqual([]);
  });

  it('stands an overlook start on the built ground, clear of every reservation (seed 11)', () => {
    const { registry, scenario } = holdout();
    const seed = 11;
    const overlook = { ...scenario, start: { ...scenario.start, stand: 'overlook' as const } };
    const { layout, reservations } = composeLayout(seed, registry, overlook);
    const [x, y, z] = layout.player.position;
    expect(reservations.filter((rect) => inside(rect, x, z))).toEqual([]);
    const ground = builtGround(registry, seed, layout);
    expect(y).toBe((ground.height(Math.floor(x * 2), Math.floor(z * 2), scenario.ground * 2) + 1) * 0.5);
  });
});
