import { authoredLayoutIssues, inPolygon } from '@skelly/engine/internal/core/authoredLayout.ts';
import { buildingFootprint } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { LOT_APRON_M, LOT_BLEND_M, profileHeight } from '@skelly/engine/internal/core/authoredTerrain.mjs';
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
  createAuthoredGround(layoutGround(registry, seed, layout, layoutPieces(registry, seed, layout)).data);

/** Whether a point is open land: lots level their ground and blend it into the land, and shores turn it to sand. */
const openLand = (registry: ReturnType<typeof startupContent>['registry'], layout: SiteLayoutDef) => {
  const reach = LOT_APRON_M + LOT_BLEND_M + 1;
  const shaped = [
    ...layout.buildings.map((building) => grow(buildingFootprint(registry, building), reach)),
    ...(layout.vehicles ?? []).map((vehicle) => grow(parkedOutline(registry, vehicle), reach)),
  ];
  const wet = (layout.water ?? []).flatMap(({ polygon, shore }) =>
    [-shore - 1, 0, shore + 1].flatMap((dx) => [-shore - 1, 0, shore + 1].map((dz) => ({ polygon, dx, dz }))),
  );
  return (x: number, z: number): boolean =>
    !(
      shaped.some((rect) => inside(rect, x, z)) ||
      wet.some(({ polygon, dx, dz }) => inPolygon([x + dx, z + dz], polygon))
    );
};

sweepGroup('Holdout relief', () => {
  it.each(SEEDS)('places every ask on a level, dry lot and reports no layout issue (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout } = composeLayout(seed, registry, scenario);
    // Holdout's woodlands reach past its bounds on purpose, into the world around it.
    expect(authoredLayoutIssues(layout, registry).filter(([path]) => !path.startsWith('.woodlands'))).toEqual([]);
  });

  it.each(SEEDS)('draws a crest, a valley and water into the land (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout } = composeLayout(seed, registry, scenario);
    const kinds = new Set(layout.terrain.map(({ kind }) => kind));
    expect(kinds.has('ridge') || kinds.has('hill')).toBe(true);
    expect(kinds.has('valley')).toBe(true);
    expect(layout.water?.length ?? 0).toBeGreaterThan(0);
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
    const steep: string[] = [];
    const { bounds } = layout;
    for (let x = bounds.x0; x < bounds.x1 - 1; x += 3) {
      for (let z = bounds.z0; z < bounds.z1 - 1; z += 3) {
        const [cx, cz] = [Math.floor(x * 2), Math.floor(z * 2)];
        const here = ground.height(cx, cz, natural);
        const step = Math.max(
          Math.abs(ground.height(cx + 1, cz, natural) - here),
          Math.abs(ground.height(cx, cz + 1, natural) - here),
        );
        if (open(x, z) && step > 1) {
          steep.push(`${x},${z} steps ${step} blocks`);
        }
      }
    }
    expect(steep).toEqual([]);
  });

  it.each(SEEDS)('holds each body of water in a hollow, its rim at or above its level (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout } = composeLayout(seed, registry, scenario);
    const ground = builtGround(registry, seed, layout);
    const walls: string[] = [];
    for (const [index, { polygon, level }] of (layout.water ?? []).entries()) {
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
