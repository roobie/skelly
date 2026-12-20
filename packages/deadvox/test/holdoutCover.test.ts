import process from 'node:process';
import { inPolygon } from '@skelly/engine/internal/core/authoredLayout.ts';
import { buildingFootprint } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { polylineDistance, profileHeight } from '@skelly/engine/internal/core/authoredTerrain.mjs';
import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { createBaselineCover } from '@skelly/engine/internal/core/baselineCover.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import type { ComposedSiteDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { layoutGround, layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { siteGenerationOf } from '@skelly/engine/internal/core/sitePalette.ts';
import { CHUNK, makeScale, toChunk } from '@skelly/engine/world';
import { samplePaperMapTerrain } from '@skelly/presentation/internal/render/paperMapRender.ts';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { terrainFor } from './fixtures/terrain.ts';
import { sweepGroup } from './sweeps.ts';

// Holdout's land cover, read from each seed's relief: these hold for every seed, so they sweep a few. See
// `packages/deadvox/docs/holdout.md`, "Land cover".
const SEEDS = [3, 11, 29, 73, 101, 257];
const STEP_METRES = 8;

type Cover = NonNullable<SiteLayoutDef['cover']>;
type Rule = Cover['rules'][number];

const holdout = () => {
  const { registry } = startupContent();
  const scenario = registry.scenarios.get('holdout');
  if (scenario?.kind !== 'composedSite' || !scenario.cover || !scenario.relief) {
    throw new Error('Holdout needs a composed scenario with cover rules and a relief');
  }
  return {
    registry,
    scenario: scenario as ComposedSiteDef & { cover: Cover; relief: NonNullable<ComposedSiteDef['relief']> },
  };
};

const composed = (seed: number) => {
  const { registry, scenario } = holdout();
  const { layout, composition } = composeLayout(seed, registry, scenario);
  const ground = createAuthoredGround(layoutGround(registry, seed, layout, layoutPieces(registry, seed, layout)));
  const { vegetation } = siteGenerationOf(registry);
  const cover = createBaselineCover({ ground, regions: layout.woodlands, rules: layout.cover, vegetation });
  return { registry, scenario, layout, composition, cover, vegetation };
};

const grid = ({ bounds }: SiteLayoutDef): [number, number][] => {
  const points: [number, number][] = [];
  for (let x = bounds.x0 + STEP_METRES / 2; x < bounds.x1; x += STEP_METRES) {
    for (let z = bounds.z0 + STEP_METRES / 2; z < bounds.z1; z += STEP_METRES) {
      points.push([x, z]);
    }
  }
  return points;
};

/** The relief inputs at a point, read from the layout itself rather than through the cover. */
const reliefAt = (layout: SiteLayoutDef, { slopeStepMetres: step }: Cover, x: number, z: number) => {
  const at = (px: number, pz: number) => profileHeight(layout, px, pz);
  const water = (layout.water ?? []).map(({ polygon }) =>
    inPolygon([x, z], polygon) ? 0 : polylineDistance([x, z], [...polygon, polygon[0]!]),
  );
  return {
    heightMetres: at(x, z) - layout.ground,
    slope: Math.hypot(at(x + step, z) - at(x - step, z), at(x, z + step) - at(x, z - step)) / (2 * step),
    waterMetres: Math.min(Number.POSITIVE_INFINITY, ...water),
  };
};

/** Whether every band of a rule holds with each input moved by up to `slack` times the breakup's amount for it. */
const holds = (rule: Rule, inputs: ReturnType<typeof reliefAt>, { breakup }: Cover, slack: number): boolean =>
  (['heightMetres', 'slope', 'waterMetres'] as const).every((key) => {
    const band = rule.when?.[key];
    const give = slack * breakup[key];
    return (
      band === undefined ||
      ((band.atLeast === undefined || inputs[key] >= band.atLeast - give) &&
        (band.below === undefined || inputs[key] < band.below + give))
    );
  });

// biome-ignore lint/style/noProcessEnv: generation timings are opt-in only.
describe.runIf(process.env.SKELLY_BENCH === '1')('Holdout terrain benchmark', () => {
  it('times surface chunks, whole columns and paper sampling on the same land', () => {
    const seed = SEEDS[0]!;
    const { registry, layout } = composed(seed);
    const scale = makeScale(0.5);
    const terrain = terrainFor(new AuthoredSite(seed, registry, scale, layout), registry, scale, seed);
    const axis = (lo: number, hi: number) =>
      Array.from({ length: 6 }, (_, index) => toChunk((lo + ((index + 0.5) * (hi - lo)) / 6) / scale.blockSize));
    const { x0, x1, z0, z1 } = layout.bounds;
    const samples = axis(x0, x1).flatMap((cx) =>
      axis(z0, z1).map((cz) => {
        const cy = toChunk(terrain.height(cx * CHUNK + CHUNK / 2, cz * CHUNK + CHUNK / 2));
        return { cx, cy, cz };
      }),
    );
    const time = (work: () => void) => {
      const start = performance.now();
      work();
      return performance.now() - start;
    };
    const run = () => ({
      chunksMs: time(() => {
        for (const { cx, cy, cz } of samples) {
          terrain.generateChunk([cx, cy, cz]);
        }
      }),
      columnsMs: time(() => {
        for (const { cx, cz } of samples) {
          terrain.generateColumn(cx, cz);
        }
      }),
      paperMs: time(() =>
        samplePaperMapTerrain(
          terrain,
          { x: 0, z: 0 },
          {
            cellMetres: 8,
            contourSpacingMetres: 4,
            revision: 'bench',
            groundCover: { footprintMetres: 24, samplesPerAxis: 5 },
          },
        ),
      ),
    });
    run();
    const timings = Array.from({ length: 5 }, run);
    process.stdout.write(`HOLDOUT_TERRAIN ${JSON.stringify({ seed, samples: samples.length, timings })}\n`);
    expect(timings.every(({ chunksMs, columnsMs, paperMs }) => chunksMs > 0 && columnsMs > 0 && paperMs > 0)).toBe(
      true,
    );
  });
});

it('keeps Holdout land inside the numeric domain, so a surface sampler can rule ground out in tiles', () => {
  expect(composed(SEEDS[0]!).cover.plansTiles).toBe(true);
});

sweepGroup('Holdout land cover', () => {
  it.each(SEEDS)(
    'gives each point a class of the first rule that holds there, within the breakup (seed %s)',
    (seed) => {
      const { layout, cover } = composed(seed);
      const rules = layout.cover!;
      const astray: string[] = [];
      for (const [x, z] of grid(layout)) {
        const inputs = reliefAt(layout, rules, x, z);
        const id = cover.classAt(x, z)!;
        // Some rule naming the class holds at the most generous reading, and no rule before it holds at the strictest.
        const fits = rules.rules.some(
          (rule, index) =>
            rule.classes.includes(id) &&
            holds(rule, inputs, rules, 1) &&
            rules.rules.slice(0, index).every((earlier) => !holds(earlier, inputs, rules, -1)),
        );
        if (!fits) {
          astray.push(`${x},${z}: ${id} at ${JSON.stringify(inputs)}`);
        }
      }
      expect(astray.slice(0, 20)).toEqual([]);
    },
  );

  it.each(SEEDS)(
    'lets a surface sampler skip ground without changing the surface classes it finds (seed %s)',
    (seed) => {
      const { layout, cover, vegetation } = composed(seed);
      const wanted = new Set(
        Object.entries(vegetation.regionProfiles).flatMap(([id, { surface }]) => (surface === undefined ? [] : [id])),
      );
      const sampler = cover.classAmong(wanted);
      const astray: string[] = [];
      let found = 0;
      let skipped = 0;
      // Offset from the grid the other cases walk, so the points fall in other tiles of ground.
      for (const [x, z] of grid(layout)) {
        const [px, pz] = [x + 1.3, z - 2.1];
        const id = cover.classAt(px, pz);
        const expected = id !== undefined && wanted.has(id) ? id : undefined;
        found += expected === undefined ? 0 : 1;
        skipped += expected === undefined ? 1 : 0;
        if (sampler(px, pz) !== expected) {
          astray.push(`${px},${pz}: ${sampler(px, pz)} not ${expected}`);
        }
      }
      expect(astray.slice(0, 20)).toEqual([]);
      // Both kinds of point occur, so a sampler that answers one way throughout cannot pass.
      expect(cover.plansTiles).toBe(true);
      expect(wanted.size).toBeGreaterThan(0);
      expect(found).toBeGreaterThan(0);
      expect(skipped).toBeGreaterThan(0);
    },
  );

  it('composes a different land on each seed', () => {
    const maps = SEEDS.map((seed) => {
      const { layout, cover } = composed(seed);
      return grid(layout)
        .map(([x, z]) => cover.classAt(x, z))
        .join();
    });
    expect(new Set(maps).size).toBe(SEEDS.length);
  });

  it.each(SEEDS)('keeps the calm ground round the home and along the edge open land (seed %s)', (seed) => {
    const { registry, scenario, layout, cover, composition } = composed(seed);
    // Open land is what an arrival that keeps clear of woodland accepts.
    const floor = Math.min(
      ...scenario.anchors.filter(({ clearOf }) => clearOf.includes('woodland')).map((a) => a.woodlandDensityFloor),
    );
    expect(Number.isFinite(floor)).toBe(true);
    const { bounds } = layout;
    const band = scenario.relief.edgeMetres;
    // The home is the start ask's building, by the composition's record of what placed each building.
    const homeIndex = composition.buildings.findIndex(
      (origin) => origin.role === 'ask' && origin.ask === scenario.start.ask,
    );
    expect(homeIndex).toBeGreaterThanOrEqual(0);
    const home = buildingFootprint(registry, layout.buildings[homeIndex]!);
    const around = scenario.relief.aroundFixedMetres;
    const points = grid(layout);
    const edge = points.filter(([x, z]) => Math.min(x - bounds.x0, bounds.x1 - x, z - bounds.z0, bounds.z1 - z) < band);
    const nearHome = points.filter(
      ([x, z]) => x >= home.x0 - around && x < home.x1 + around && z >= home.z0 - around && z < home.z1 + around,
    );
    const wooded = (calm: [number, number][]) =>
      calm.filter(([x, z]) => cover.densityAt(x, z) >= floor).map(([x, z]) => `${x},${z}`);
    expect([edge.length > 0, nearHome.length > 0]).toEqual([true, true]);
    expect({ edge: wooded(edge), home: wooded(nearHome) }).toEqual({ edge: [], home: [] });
  });

  it.each(SEEDS)('stands every tree in a cell whose class grows trees (seed %s)', (seed) => {
    const { registry, layout, cover, vegetation } = composed(seed);
    const scale = makeScale(0.5);
    const { trees } = new AuthoredSite(seed, registry, scale, layout);
    const cell = vegetation.treeCellMetres;
    const centre = (blocks: number) => (Math.floor((blocks * scale.blockSize) / cell) + 0.5) * cell;
    const bare = trees
      .map(({ origin: [x, , z] }) => [centre(x), centre(z)] as const)
      .filter(([x, z]) => vegetation.regionProfiles[cover.classAt(x, z)!]!.density === 0);
    expect(trees.length).toBeGreaterThan(0);
    expect(bare).toEqual([]);
  });
});
