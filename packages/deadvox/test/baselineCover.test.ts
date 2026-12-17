import { profileHeight, profileSlopeBound } from '@skelly/engine/internal/core/authoredTerrain.mjs';
import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { createBaselineCover } from '@skelly/engine/internal/core/baselineCover.ts';
import { SIMPLEX_NOISE2_BOUND, simplexNoise2 } from '@skelly/engine/internal/core/random.ts';
import { SiteLayoutSchema } from '@skelly/engine/internal/core/schema/layouts.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { layoutGround, layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { siteGenerationOf } from '@skelly/engine/internal/core/sitePalette.ts';
import { safeParse } from 'valibot';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

// Cover classes read from the relief; see `packages/deadvox/DESIGN.md`, "A world that feels real". The fixture land is
// flat at its ground but for one round hill, whose top is flat, whose flank is steep and whose foot is low and steep,
// and one pond on the flat.
type Cover = NonNullable<SiteLayoutDef['cover']>;
type Rule = Cover['rules'][number];

const registry = baseRegistry();
const tuning = structuredClone(siteGenerationOf(registry));
tuning.topography.amplitudeMetres = 0;
// A flat density field, so a point's density is its class's own.
tuning.vegetation.forestDensityField = { wavelengthMetres: 8, seedSalt: 0, floor: 1, gain: 0, ceiling: 1 };
tuning.vegetation.regionProfiles = {
  forest: { density: 1, treeMix: ['conifer'] },
  rock: { density: 0.05, treeMix: ['young'] },
  wetland: { density: 0.1, treeMix: ['broadleaf'] },
  pasture: { density: 0, treeMix: ['young'] },
  fallow: { density: 0.2, treeMix: ['broadleaf', 'young'] },
};
const local = { ...registry, siteGeneration: new Map([[tuning.id, tuning]]) };

const HILL = { centre: [100, 100] as [number, number], radius: 60, rise: 10 };
const land = (cover: Cover, woodlands: SiteLayoutDef['woodlands'] = []): SiteLayoutDef => ({
  id: 'cover_fixture',
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
  bounds: { x0: 0, z0: 0, x1: 200, z1: 200 },
  ground: 20,
  terrain: [{ kind: 'hill', centre: HILL.centre, radii: [HILL.radius, HILL.radius], rise: HILL.rise }],
  water: [
    {
      level: 19.5,
      polygon: [
        [150, 150],
        [190, 150],
        [190, 190],
        [150, 190],
      ],
      shore: 0,
    },
  ],
  buildings: [],
  player: { position: [5, 20.5, 5], bearing: 0 },
  actors: [],
  woodlands,
  cover,
  tracks: [],
});
const coverOf = (layout: SiteLayoutDef, seed = 7) =>
  createBaselineCover({
    ground: createAuthoredGround(layoutGround(local, seed, layout, layoutPieces(local, seed, layout))),
    regions: layout.woodlands,
    rules: layout.cover,
    vegetation: tuning.vegetation,
  });
const still = { wavelengthMetres: 40, heightMetres: 0, slope: 0, waterMetres: 0 };
const rules = (...rows: Rule[]): Cover => ({ slopeStepMetres: 2, breakup: still, rules: rows });
const rest = (...classes: string[]): Rule => ({
  id: 'rest',
  classes,
  ...(classes.length === 2 ? { splitWavelengthMetres: 30 } : {}),
});

/** Points on the hill's east radius, by the fraction of its radius out from the top. */
const out = (t: number): [number, number] => [HILL.centre[0] + t * HILL.radius, HILL.centre[1]];
const TOP = out(0); // high and flat
const FLANK = out(0.5); // half the rise, at the steepest
const FOOT = out(0.67); // low, still steep
const FLAT: [number, number] = [20, 180];
const POND = {
  centre: [170, 170] as [number, number],
  near: [170, 145] as [number, number],
  far: [170, 125] as [number, number],
};

it('takes the first rule whose bands hold, and the last rule takes the rest', () => {
  const cover = coverOf(
    land(
      rules(
        { id: 'high', when: { heightMetres: { atLeast: 4 } }, classes: ['forest'] },
        { id: 'higher', when: { heightMetres: { atLeast: 8 } }, classes: ['rock'] },
        rest('pasture'),
      ),
    ),
  );
  expect([cover.classAt(...TOP), cover.classAt(...FLANK), cover.classAt(...FLAT)]).toEqual([
    'forest',
    'forest',
    'pasture',
  ]);
});

it('holds a rule only where every band holds, from its least value up to below its bound', () => {
  const cover = coverOf(
    land(
      rules(
        { id: 'upland', when: { heightMetres: { atLeast: 4 }, slope: { atLeast: 0.1 } }, classes: ['forest'] },
        { id: 'low', when: { heightMetres: { below: 4 } }, classes: ['pasture'] },
        rest('rock'),
      ),
    ),
  );
  expect({
    top: cover.classAt(...TOP),
    flank: cover.classAt(...FLANK),
    foot: cover.classAt(...FOOT),
    flat: cover.classAt(...FLAT),
  }).toEqual({ top: 'rock', flank: 'forest', foot: 'pasture', flat: 'pasture' });
});

it('measures water from the outline, and as none inside it', () => {
  const cover = coverOf(
    land(rules({ id: 'shore', when: { waterMetres: { below: 8 } }, classes: ['wetland'] }, rest('pasture'))),
  );
  expect([cover.classAt(...POND.centre), cover.classAt(...POND.near), cover.classAt(...POND.far)]).toEqual([
    'wetland',
    'wetland',
    'pasture',
  ]);
});

it('agrees with testing each shore separately even when projecting along a long edge near the band limit', () => {
  const first = 0.1 - Number.EPSILON;
  const layout = land(
    rules({ id: 'shore', when: { waterMetres: { below: first } }, classes: ['wetland'] }, rest('pasture')),
  );
  const pond = layout.water![0]!;
  const water: SiteLayoutDef['water'] = [
    {
      ...pond,
      polygon: [
        [first, 40],
        [first, 50],
        [1, 40],
      ],
    },
    {
      ...pond,
      polygon: [
        [150, 50],
        [0.1, 50],
        [150, 60],
      ],
    },
  ];
  const classify = (bodies: typeof water) => coverOf({ ...layout, water: bodies }).classAt(0, 50);
  const exhaustive = water.map((body) => classify([body]));
  expect(classify(water)).toBe(exhaustive.includes('wetland') ? 'wetland' : 'pasture');
});

it("splits a pair by a field of its own that differs per seed, within the footprint its rule's bands give", () => {
  const layout = land(
    rules({ id: 'high', when: { heightMetres: { atLeast: 4 } }, classes: ['forest'] }, rest('pasture', 'fallow')),
  );
  const grid: [number, number][] = [];
  for (let x = 2; x < 200; x += 6) {
    for (let z = 2; z < 200; z += 6) {
      grid.push([x, z]);
    }
  }
  const classes = (seed: number) => {
    const cover = coverOf(layout, seed);
    return grid.map(([x, z]) => cover.classAt(x, z));
  };
  const [one, two] = [classes(1), classes(2)];
  expect(new Set(one)).toEqual(new Set(['forest', 'pasture', 'fallow']));
  expect(one).not.toEqual(two);
  expect(one.map((id) => id === 'forest')).toEqual(two.map((id) => id === 'forest'));
});

it('reaches every class an ordered rule list names, each band kind and a pair among them', () => {
  const cover = coverOf(
    land(
      rules(
        { id: 'shore', when: { waterMetres: { below: 8 } }, classes: ['wetland'] },
        { id: 'crest', when: { heightMetres: { atLeast: 8 } }, classes: ['rock'] },
        { id: 'steep', when: { slope: { atLeast: 0.1 } }, classes: ['forest'] },
        rest('pasture', 'fallow'),
      ),
    ),
  );
  const seen = new Set<string | undefined>();
  for (let x = 2; x < 200; x += 4) {
    for (let z = 2; z < 200; z += 4) {
      seen.add(cover.classAt(x, z));
    }
  }
  expect(seen).toEqual(new Set(['wetland', 'rock', 'forest', 'pasture', 'fallow']));
});

it('wanders class edges off the contours by no more than the breakup', () => {
  const [bound, amount] = [5, 2];
  const layout = land({
    ...rules({ id: 'high', when: { heightMetres: { atLeast: bound } }, classes: ['forest'] }, rest('pasture')),
    breakup: { ...still, wavelengthMetres: 15, heightMetres: amount },
  });
  const cover = coverOf(layout);
  const samples: { at: string; height: number; forest: boolean }[] = [];
  for (let x = 30; x < 170; x += 2) {
    for (let z = 30; z < 170; z += 2) {
      const height = profileHeight(layout, x, z) - layout.ground;
      samples.push({ at: `${x},${z}`, height, forest: cover.classAt(x, z) === 'forest' });
    }
  }
  const off = samples.filter(({ height, forest }) => (forest ? height < bound - amount : height >= bound + amount));
  expect(off).toEqual([]);
  expect(samples.some(({ height, forest }) => forest !== height >= bound)).toBe(true);
});

it("lets a woodland region win over the relief's class", () => {
  const west: SiteLayoutDef['woodlands'] = [
    {
      polygon: [
        [0, 0],
        [100, 0],
        [100, 200],
        [0, 200],
      ],
      profile: 'rock',
    },
  ];
  const cover = coverOf(land(rules(rest('pasture')), west));
  expect([cover.classAt(50, 50), cover.classAt(150, 50)]).toEqual(['rock', 'pasture']);
});

it('explains the same class after breakup, pair selection and overlapping region overrides', () => {
  const { polygon } = land(rules(rest('rock'))).water![0]!;
  const layout = land(
    {
      ...rules(rest('pasture', 'fallow')),
      breakup: { ...still, heightMetres: 2, slope: 0.1, waterMetres: 1 },
    },
    [
      { polygon, profile: 'rock' },
      { polygon, profile: 'forest' },
    ],
  );
  const cover = coverOf(layout);
  expect(cover.inspectAt(...POND.centre)).toMatchObject({
    source: 'region',
    index: 1,
    profile: 'forest',
    distance: 20,
    noise: 0,
  });
  const point = cover.inspectAt(...POND.near);
  if (point.source !== 'relief') {
    throw new Error('Expected relief');
  }
  expect(point.rule).toBe('rest');
  expect(point.raw.water).toBe(5);
  expect(point.adjusted).not.toEqual(point.raw);
  expect(point.split).toBeTypeOf('number');
  expect(point.profile).toBe(point.split! < 0 ? 'pasture' : 'fallow');
  expect(point.profile).toBe(cover.classAt(...POND.near));
  expect(coverOf({ ...layout, water: [] }).inspectAt(...TOP)).toMatchObject({
    raw: { height: HILL.rise, slope: 0, water: Number.POSITIVE_INFINITY },
    adjusted: { water: Number.POSITIVE_INFINITY },
  });
});

it("grows trees by its class's density and mix", () => {
  const cover = coverOf(
    land(rules({ id: 'high', when: { heightMetres: { atLeast: 4 } }, classes: ['forest'] }, rest('fallow'))),
  );
  const { forest, fallow } = tuning.vegetation.regionProfiles;
  expect([cover.densityAt(...TOP), cover.treeMixAt(...TOP)]).toEqual([forest!.density, forest!.treeMix]);
  expect([cover.densityAt(...FLAT), cover.treeMixAt(...FLAT)]).toEqual([fallow!.density, fallow!.treeMix]);
});

it('admits cover only with one last rule for the rest, ordered bands and a split for each pair', () => {
  const admits = (cover: unknown) => safeParse(SiteLayoutSchema, { ...land(rules(rest('pasture'))), cover }).success;
  const band = { id: 'high', when: { heightMetres: { atLeast: 4 } }, classes: ['forest'] };
  expect(admits(rules(band, rest('pasture', 'fallow')))).toBe(true);
  expect(admits(rules(band))).toBe(false);
  expect(admits(rules(rest('pasture'), band))).toBe(false);
  expect(admits(rules({ ...band, when: { heightMetres: { atLeast: 4, below: 2 } } }, rest('pasture')))).toBe(false);
  expect(admits(rules({ ...band, when: {} }, rest('pasture')))).toBe(false);
  expect(admits(rules(band, { id: 'rest', classes: ['pasture', 'fallow'] }))).toBe(false);
  expect(admits(rules(band, { ...rest('pasture'), id: 'high' }))).toBe(false);
});

it('answers a class sampler as classAt does for the classes it wants, and for no other', () => {
  const cover = {
    slopeStepMetres: 2,
    breakup: { wavelengthMetres: 40, heightMetres: 1.5, slope: 0.02, waterMetres: 4 },
  };
  const relief = rules(
    { id: 'shore', when: { waterMetres: { below: 8 } }, classes: ['wetland'] },
    { id: 'crest', when: { heightMetres: { atLeast: 8 } }, classes: ['rock'] },
    { id: 'steep', when: { slope: { atLeast: 0.1 } }, classes: ['forest'] },
    rest('pasture', 'fallow'),
  );
  const west: SiteLayoutDef['woodlands'] = [
    {
      polygon: [
        [0, 0],
        [100, 0],
        [100, 200],
        [0, 200],
      ],
      profile: 'forest',
    },
  ];
  const cases = [
    { wanted: ['wetland', 'rock'], woodlands: [] },
    { wanted: ['fallow'], woodlands: [] },
    { wanted: ['wetland'], woodlands: west },
    { wanted: ['forest'], woodlands: west },
  ];
  const axis = Array.from({ length: 118 }, (_, i) => 0.3 + i * 1.7);
  const points = axis.flatMap((x) => axis.map((z) => [x, z] as const));
  for (const { wanted, woodlands } of cases) {
    const layout = land({ ...relief, ...cover }, woodlands);
    const reference = coverOf(layout);
    const sampler = coverOf(layout).classAmong(new Set(wanted));
    const expected = points.map(([x, z]) => {
      const id = reference.classAt(x, z);
      return id !== undefined && wanted.includes(id) ? id : undefined;
    });
    expect(points.map(([x, z]) => sampler(x, z))).toEqual(expected);
    // Neither none nor all of the land holds a wanted class, so the check had something to tell apart.
    expect(expected.filter((id) => id !== undefined).length).toBeGreaterThan(0);
    expect(expected).toContain(undefined);
  }
});

// Each case is a land where float rounding makes a rule win that exact arithmetic would rule out, so a tile plan
// that trusted its bounds there would discard the rule. The cover must leave such land to unpruned `classAt`.
interface RoundingCase {
  name: string;
  cover: Rule['when'];
  step: number;
  ground?: number;
  hill: { centre: [number, number]; radii: [number, number]; rise: number };
  point: [number, number];
}
const roundingCases: RoundingCase[] = [
  {
    name: 'a slope step finer than the profile height can show',
    cover: { slope: { atLeast: 0.8 } },
    step: 2 ** -49,
    hill: { centre: [6.25, 6.25], radii: [4, 4], rise: 1 + 2 ** -48 },
    point: [8.25, 6.25],
  },
  {
    name: 'coordinates whose ulp nears the slope step',
    cover: { slope: { atLeast: 0.6 } },
    step: 9 * 2 ** -36,
    hill: { centre: [2 ** 20 + 6.25, 6.25], radii: [4, 4], rise: 1 },
    point: [2 ** 20 + 8.25, 6.25],
  },
  {
    name: 'coordinates past the exact range of a tile centre',
    cover: { heightMetres: { atLeast: 4 } },
    step: 0.125,
    hill: { centre: [2 ** 54 + 4, 2], radii: [1, 1], rise: 10 },
    point: [2 ** 54 + 4, 2],
  },
  {
    name: 'a ground so high a small rise rounds away',
    cover: { heightMetres: { atLeast: 2 ** -13 } },
    ground: 2 ** 40,
    step: 2,
    hill: { centre: [48.5, 82.25], radii: [64, 64], rise: 2 ** -12 },
    point: [80.25, 82.25],
  },
];

it.each(roundingCases)('classes ground as classAt does despite $name', ({ cover, step, hill, point, ground }) => {
  const layout = land({
    ...rules({ id: 'wanted', when: cover, classes: ['rock'] }, rest('pasture')),
    slopeStepMetres: step,
  });
  layout.terrain = [{ kind: 'hill', ...hill }];
  layout.ground = ground ?? layout.ground;
  const reference = coverOf(layout);
  const sampler = coverOf(layout);
  expect(reference.classAt(...point)).toBe('rock');
  expect(sampler.plansTiles).toBe(false);
  expect(sampler.classAmong(new Set(['rock']))(...point)).toBe('rock');
});

it('leaves water whose edge underflows the crossing test to unpruned classing', () => {
  const layout = land(
    rules({ id: 'shore', when: { waterMetres: { below: 0.05 } }, classes: ['wetland'] }, rest('pasture')),
  );
  layout.water = [
    {
      ...layout.water![0]!,
      polygon: [
        [7.875, 0],
        [7.25, Number.MIN_VALUE],
        [4, 2],
        [4, 0],
      ],
    },
  ];
  const cover = coverOf(layout);
  expect(cover.classAt(8, 0)).toBe('wetland');
  expect(cover.plansTiles).toBe(false);
  expect(cover.classAmong(new Set(['wetland']))(8, 0)).toBe('wetland');
});

it('plans each tile of ground apart', () => {
  const layout = land(
    rules({ id: 'high', when: { heightMetres: { atLeast: 4 } }, classes: ['rock'] }, rest('pasture')),
  );
  layout.terrain = [{ kind: 'hill', centre: [6, 2], radii: [40, 40], rise: 100 }];
  const sampler = coverOf(layout).classAmong(new Set(['rock']));
  // The hill's tile, whose plan holds one rule, then the tile that shares its key if keys are a stride apart.
  expect([sampler(6, 2), sampler(2, 4 * 2 ** 21 + 2)]).toEqual(['rock', undefined]);
});

it('bounds how fast the relief climbs, so ground can be ruled out in tiles', () => {
  const terrain: SiteLayoutDef['terrain'] = [
    {
      kind: 'ridge',
      points: [
        [10, 20],
        [60, 40],
        [90, 90],
      ],
      rise: 12,
      width: 25,
    },
    {
      kind: 'valley',
      points: [
        [0, 80],
        [100, 70],
      ],
      depth: 6,
      width: 18,
    },
    { kind: 'hill', centre: [70, 30], radii: [30, 20], rise: 4 },
    { kind: 'basin', centre: [30, 60], radii: [15, 25], depth: 9 },
  ];
  const reach = 6;
  const centres = Array.from({ length: 18 }, (_, i) => -10 + i * 7.3).flatMap((x) =>
    Array.from({ length: 18 }, (_, j) => [x, -10 + j * 7.3] as const),
  );
  // Each feature alone as well as all together, so a bound broken for one kind cannot hide behind another's slope.
  for (const features of [terrain, ...terrain.map((feature) => [feature])]) {
    const height = (x: number, z: number) => profileHeight({ ground: 20, terrain: features }, x, z);
    const pairs = centres.flatMap(([x, z]) =>
      Array.from({ length: 9 }, (_, k) => {
        const angle = k * 0.7;
        return {
          bound: profileSlopeBound(features, x, z, reach),
          from: [x + reach * Math.cos(angle), z + reach * Math.sin(angle)] as const,
          to: [x + 0.5 * reach * Math.cos(angle + 2), z + 0.5 * reach * Math.sin(angle + 2)] as const,
        };
      }),
    );
    const slopes = pairs.map(
      ({ from, to }) => Math.abs(height(...from) - height(...to)) / Math.hypot(from[0] - to[0], from[1] - to[1]),
    );
    expect(Math.max(...slopes)).toBeGreaterThan(0);
    expect(pairs.filter(({ bound }, i) => slopes[i]! > bound)).toEqual([]);
  }
});

it('bounds simplex noise, so the cover can tell how far a seeded field strays', () => {
  const strongest = Array.from({ length: 400_000 }, (_, i) =>
    Math.abs(simplexNoise2(Math.floor(i / 50_000) * 977, (i * 0.618) % 211.3, (i * 0.414) % 187.9)),
  ).reduce((most, value) => Math.max(most, value), 0);
  expect(strongest).toBeGreaterThan(0);
  expect(strongest).toBeLessThanOrEqual(SIMPLEX_NOISE2_BOUND);
});
