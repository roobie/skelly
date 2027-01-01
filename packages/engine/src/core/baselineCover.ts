import { inPolygon } from './authoredLayout.ts';
import { polylineDistance, polylineDistanceAt, profileSlopeBound, rectDistance } from './authoredTerrain.mjs';
import type { createAuthoredGround } from './authoredTerrainEvaluator.ts';
import { Rng, SIMPLEX_NOISE2_BOUND, simplexNoise2 } from './random.ts';
import type { SiteLayoutDef } from './schema.ts';
import type { siteGenerationOf } from './sitePalette.ts';
import { densityFieldAt } from './vegetation.ts';

type Vegetation = ReturnType<typeof siteGenerationOf>['vegetation'];
type CoverProfile = Vegetation['regionProfiles'][string];
type CoverRules = NonNullable<SiteLayoutDef['cover']>;
type Bound = NonNullable<NonNullable<CoverRules['rules'][number]['when']>['heightMetres']>;

interface Inputs {
  height: number;
  slope: number;
  water: number;
}
type Decision =
  | { source: 'region'; index: number; distance: number; noise: number; profile: string }
  | { source: 'relief'; rule: string; raw: Inputs; adjusted: Inputs; split: number | undefined; profile: string }
  | { source: 'open'; profile: undefined };
type Explain = (decision: Decision) => void;

export interface BaselineCoverData {
  /** The site's evaluated ground, whose inputs, relief and track index the cover reads. */
  readonly ground: ReturnType<typeof createAuthoredGround>;
  readonly regions: SiteLayoutDef['woodlands'];
  /** The layout's cover read from the relief, where no region holds. */
  readonly rules: SiteLayoutDef['cover'];
  readonly vegetation: Vegetation;
}

const profileOf = (vegetation: Vegetation, id: string): CoverProfile => {
  const definition = vegetation.regionProfiles[id];
  if (!(Object.hasOwn(vegetation.regionProfiles, id) && definition)) {
    throw new Error(`Unknown cover profile "${id}"`);
  }
  return definition;
};

const within = (bound: Bound | undefined, value: number): boolean =>
  bound === undefined ||
  ((bound.atLeast === undefined || value >= bound.atLeast) && (bound.below === undefined || value < bound.below));

type Rule = CoverRules['rules'][number];
type Input = 'heightMetres' | 'slope' | 'waterMetres';
const INPUTS: readonly Input[] = ['heightMetres', 'slope', 'waterMetres'];
interface Range {
  low: number;
  high: number;
}
/** Whether a rule's band holds for every value of an input's range, for none of it, or only some. */
type Verdict = 'holds' | 'fails' | 'maybe';
interface ReliefRule {
  readonly id: string;
  readonly classes: Rule['classes'];
  readonly when: Rule['when'];
  /** A field whose sign picks between the pair of classes. */
  readonly split: ((x: number, z: number) => number) | undefined;
}
/** The rules, in order, that can decide the points near a centre, and how far each input can stray from its value there. */
interface RulePlan {
  readonly rules: readonly ReliefRule[];
  readonly centre: readonly [number, number];
  /** An input's range over the points within `distance` metres of the centre, up to the plan's radius, if bounded. */
  readonly rangeWithin: ((input: Input, distance: number) => Range) | undefined;
}
/** The side of the ground tiles `classAmong` checks at once: wide enough to share a check, narrow enough to be decisive. */
const TILE_METRES = 4;
const TILE_RADIUS_METRES = (TILE_METRES * Math.SQRT2) / 2;
/** Float noise in a bound must never rule a class out, so every range is wider than its bound by this many units. */
const BOUND_SLACK = 1e-6;
/**
 * The tile plan's bounds are exact arithmetic, and float rounding breaks them only where a coordinate's ulp nears the
 * slope step or a height's ulp nears the bands. Inside these limits the worst rounding in any bound, a feature
 * steepest at the largest height over the smallest feature, moved by half an ulp of the largest coordinate and
 * divided by the smallest step, stays a tenth of `BOUND_SLACK`. Beyond them the cover classes each point whole: the same
 * answer, only slower. Real worlds sit far inside.
 */
const NUMERIC_DOMAIN = {
  coordinateMetres: 2 ** 15,
  heightMetres: 2 ** 9,
  smallestStepMetres: 2 ** -2,
  smallestFeatureMetres: 1,
  smallestWavelengthMetres: 1,
};
const withinDomain = (value: number, limit: number): boolean => Math.abs(value) <= limit;
const atLeast = (value: number, limit: number): boolean => value >= limit;

const bandVerdict = (bound: Bound, { low, high }: Range): Verdict => {
  if ((bound.atLeast !== undefined && high < bound.atLeast) || (bound.below !== undefined && low >= bound.below)) {
    return 'fails';
  }
  return (bound.atLeast === undefined || low >= bound.atLeast) && (bound.below === undefined || high < bound.below)
    ? 'holds'
    : 'maybe';
};

/** The bands of a rule that hold for only some of their inputs' ranges, none when all hold, or 'fails' when one cannot. */
const openBands = (when: Rule['when'], rangeOf: (input: Input) => Range): Rule['when'] | 'fails' => {
  const open: NonNullable<Rule['when']> = {};
  for (const input of INPUTS) {
    const band = when?.[input];
    if (band === undefined) {
      continue;
    }
    const verdict = bandVerdict(band, rangeOf(input));
    if (verdict === 'fails') {
      return verdict;
    }
    if (verdict === 'maybe') {
      open[input] = band;
    }
  }
  return Object.keys(open).length > 0 ? open : undefined;
};

/**
 * The rules, in order, that can give a class where each input stays in `rangeOf`'s range, each keeping only its bands
 * the range leaves open: a rule with a band that misses the range cannot win, and none follows one whose bands all hold.
 */
const possibleRules = <R extends { readonly when?: Rule['when'] }>(
  rules: readonly R[],
  rangeOf: (input: Input) => Range,
) => {
  const possible: (R & { when: Rule['when'] })[] = [];
  for (const rule of rules) {
    const when = openBands(rule.when, rangeOf);
    if (when === 'fails') {
      continue;
    }
    possible.push({ ...rule, when });
    if (when === undefined) {
      break;
    }
  }
  return possible;
};

/**
 * The rules that can give a class somewhere on a site, judged by what holds there whatever the seed and the ground: a
 * site without standing water is nowhere near any.
 */
export const rulesThatCanWin = (rules: CoverRules['rules'], hasWater: boolean) => {
  const unknown: Range = { low: Number.NEGATIVE_INFINITY, high: Number.POSITIVE_INFINITY };
  const noWater: Range = { low: Number.POSITIVE_INFINITY, high: Number.POSITIVE_INFINITY };
  return possibleRules(rules, (input) => (input === 'waterMetres' && !hasWater ? noWater : unknown));
};

const once = <T>(make: () => T): (() => T) => {
  let made: T | undefined;
  return () => {
    made ??= make();
    return made;
  };
};

/**
 * Whether an outline has an edge nearly level with the crossing test's divisor axis: a tiny divisor can magnify
 * underflow in `inPolygon`, which then moves the crossing, so the distance to the water stops being trustworthy. Such
 * water is walked exactly and never bounded.
 */
const hasTinyDivisor = (polygon: readonly (readonly [number, number])[]): boolean => {
  let [, previous] = polygon.at(-1)!;
  return polygon.some(([, z]) => {
    const tiny = z !== previous && Math.abs(z - previous) < Number.EPSILON;
    previous = z;
    return tiny;
  });
};

/** Whether the relief, its water and its breakup lie inside `NUMERIC_DOMAIN`, so the tile plan's bounds hold. */
const reliefInDomain = (layout: Pick<SiteLayoutDef, 'ground' | 'terrain' | 'water'>, cover: CoverRules): boolean => {
  const { coordinateMetres, heightMetres } = NUMERIC_DOMAIN;
  const inside = ([x, z]: readonly [number, number]) =>
    withinDomain(x, coordinateMetres) && withinDomain(z, coordinateMetres);
  const featureInside = (feature: NonNullable<SiteLayoutDef['terrain']>[number]): boolean => {
    const linear = feature.kind === 'ridge' || feature.kind === 'valley';
    const sizes = linear ? [feature.width] : feature.radii;
    const size = feature.kind === 'ridge' || feature.kind === 'hill' ? feature.rise : feature.depth;
    return (
      (linear ? feature.points : [feature.centre]).every(inside) &&
      sizes.every((metres) => atLeast(metres, NUMERIC_DOMAIN.smallestFeatureMetres) && metres <= coordinateMetres) &&
      withinDomain(size, heightMetres)
    );
  };
  return (
    withinDomain(layout.ground, heightMetres) &&
    (layout.terrain ?? []).every(featureInside) &&
    (layout.water ?? []).every(({ polygon }) => polygon.every(inside) && !hasTinyDivisor(polygon)) &&
    atLeast(cover.slopeStepMetres, NUMERIC_DOMAIN.smallestStepMetres) &&
    cover.slopeStepMetres <= coordinateMetres &&
    atLeast(cover.breakup.wavelengthMetres, NUMERIC_DOMAIN.smallestWavelengthMetres)
  );
};

/**
 * The class the relief gives a point: the first rule whose every band holds, read from the profile's height above the
 * site's ground, its slope and the distance to standing water. A seeded field offsets each input so class edges
 * wander off the contours, and a rule's pair splits by a field of its own, so neither moves another rule.
 */
const reliefClasses = (cover: CoverRules, ground: BaselineCoverData['ground']) => {
  const { layout, seed } = ground.data;
  const { slopeStepMetres: step, breakup } = cover;
  const salt = (key: string): number => Rng.stream(seed, `cover:${key}`).int(0, 0x7f_ff_ff_ff);
  const heightSalt = salt('height');
  const slopeSalt = salt('slope');
  const waterSalt = salt('water');
  let extent = 1;
  const bounds = (layout.water ?? []).map(({ polygon }) => {
    const [x0, z0] = polygon[0]!;
    const box = { x0, z0, x1: x0, z1: z0 };
    if (hasTinyDivisor(polygon)) {
      extent = Number.POSITIVE_INFINITY;
    }
    for (const [x, z] of polygon) {
      box.x0 = Math.min(box.x0, x);
      box.x1 = Math.max(box.x1, x);
      box.z0 = Math.min(box.z0, z);
      box.z1 = Math.max(box.z1, z);
    }
    extent = Math.max(extent, -box.x0, box.x1, -box.z0, box.z1);
    return box;
  });
  const bodies = (layout.water ?? []).map(({ polygon }) => ({ polygon, ring: [...polygon, polygon[0]!] }));
  const rules = cover.rules.map(({ id, classes, when, splitWavelengthMetres: wavelength }) => {
    const key = wavelength === undefined ? undefined : salt(`split:${id}`);
    const split =
      key === undefined ? undefined : (x: number, z: number) => simplexNoise2(key, x / wavelength!, z / wavelength!);
    return { id, classes, when, split };
  });
  const waterDistance = (x: number, z: number): number => {
    let nearest = Number.POSITIVE_INFINITY;
    // Segment projection can cancel large coordinates. Admit close calls at the operand scale, not the gap's.
    const scale = Math.max(extent, Math.abs(x), Math.abs(z));
    const canPrune = scale <= Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < bodies.length; i++) {
      if (canPrune && i > 0 && rectDistance(bounds[i]!, x, z, 0) > nearest + 32 * Number.EPSILON * scale) {
        continue;
      }
      const { polygon, ring } = bodies[i]!;
      nearest = Math.min(nearest, inPolygon([x, z], polygon) ? 0 : polylineDistanceAt(x, z, ring));
      if (canPrune && nearest === 0) {
        break;
      }
    }
    return nearest;
  };
  const { profile } = ground;
  const gradientAt = (x: number, z: number): number =>
    Math.hypot(profile(x + step, z) - profile(x - step, z), profile(x, z + step) - profile(x, z - step)) / (2 * step);
  const inDomain = reliefInDomain(layout, cover);
  const offset = (key: number, amount: number, x: number, z: number): number =>
    amount === 0 ? 0 : amount * simplexNoise2(key, x / breakup.wavelengthMetres, z / breakup.wavelengthMetres);
  const heightAt = (x: number, z: number): number => profile(x, z) - layout.ground;
  const rawAt: Readonly<Record<Input, (x: number, z: number) => number>> = {
    heightMetres: heightAt,
    slope: gradientAt,
    waterMetres: waterDistance,
  };
  const salts: Readonly<Record<Input, number>> = { heightMetres: heightSalt, slope: slopeSalt, waterMetres: waterSalt };
  /** An input as the seeded field offsets its raw value. */
  const adjust = (input: Input, x: number, z: number, raw: number): number =>
    raw + offset(salts[input], breakup[input], x, z);
  const winnerOf = ({ classes, split }: ReliefRule, x: number, z: number) => {
    const field = split?.(x, z);
    return { field, winner: field === undefined || field < 0 ? classes[0]! : classes[1]! };
  };
  /**
   * The first of `plan`'s rules whose every band holds at a point within the plan's radius, or undefined for none. A
   * point nearer the centre than the radius has narrower ranges, which settle more bands, and each input still open is
   * read on its first use, since a point most rules pass over never needs the costlier ones.
   */
  const decide = (x: number, z: number, { rules: ordered, centre, rangeWithin }: RulePlan): ReliefRule | undefined => {
    const values: Partial<Record<Input, number>> = {};
    const distance = rangeWithin && Math.hypot(x - centre[0], z - centre[1]);
    const bandHolds = (input: Input, band: Bound): boolean => {
      const verdict = distance === undefined ? 'maybe' : bandVerdict(band, rangeWithin!(input, distance));
      if (verdict !== 'maybe') {
        return verdict === 'holds';
      }
      let value = values[input];
      if (value === undefined) {
        value = adjust(input, x, z, rawAt[input](x, z));
        values[input] = value;
      }
      return within(band, value);
    };
    const holds = ({ when }: ReliefRule): boolean =>
      INPUTS.every((input) => {
        const band = when?.[input];
        return band === undefined || bandHolds(input, band);
      });
    return ordered.find(holds);
  };
  const everything: RulePlan = { rules, centre: [0, 0], rangeWithin: undefined };
  /** The class at a point, from every rule; an explanation reports every input. */
  const at = (x: number, z: number, explain?: Explain): string => {
    // Validation keeps a last rule without bands, which always holds.
    const rule = decide(x, z, everything)!;
    const { field, winner } = winnerOf(rule, x, z);
    if (explain) {
      const raw: Inputs = { height: heightAt(x, z), slope: gradientAt(x, z), water: waterDistance(x, z) };
      const adjusted: Inputs = {
        height: adjust('heightMetres', x, z, raw.height),
        slope: adjust('slope', x, z, raw.slope),
        water: adjust('waterMetres', x, z, raw.water),
      };
      explain({ source: 'relief', rule: rule.id, profile: winner, split: field, raw, adjusted });
    }
    return winner;
  };
  /**
   * The rules that can decide a point within `radius` metres of (x, z), in order: each input moves by at most its own
   * bound per metre, and by at most its breakup's amount of noise, so a rule whose bands miss the whole range of an
   * input cannot win and one whose bands hold over it wins unless an earlier rule does. Deciding by the plan gives
   * every such point the class `at` gives with every rule.
   */
  const planNear = (x: number, z: number, radius: number): RulePlan => {
    // Outside the domain a tile keeps every rule, which is `classAt`'s own answer.
    const reach = radius + step;
    const reachable = [x, z].every((metres) => withinDomain(metres, NUMERIC_DOMAIN.coordinateMetres - reach));
    if (!(inDomain && reachable)) {
      return everything;
    }
    const noise = (amount: number) => amount * SIMPLEX_NOISE2_BOUND + BOUND_SLACK;
    // The slope inputs read the profile a step past the point, so its features count from there.
    const profileSlope = profileSlopeBound(layout.terrain, x, z, radius + step);
    const perMetre: Readonly<Record<Input, number>> = {
      heightMetres: profileSlope,
      slope: (Math.SQRT2 * profileSlope) / step,
      waterMetres: 1,
    };
    const centred: Readonly<Record<Input, () => number>> = {
      heightMetres: once(() => heightAt(x, z)),
      slope: once(() => gradientAt(x, z)),
      waterMetres: once(() => waterDistance(x, z)),
    };
    const rangeWithin = (input: Input, distance: number): Range => {
      const value = centred[input]();
      const spread = perMetre[input] * distance + noise(breakup[input]);
      // Each gradient component is bounded by the profile's steepness, so their magnitude never exceeds √2 times it,
      // which caps how far the slope can climb from its value here.
      const cap = input === 'slope' ? Math.SQRT2 * profileSlope + noise(breakup.slope) : Number.POSITIVE_INFINITY;
      return { low: value - spread, high: Math.min(value + spread, cap) };
    };
    // A plan's rules keep only their open bands, so a point never reads an input the range settles.
    return { rules: possibleRules(rules, (input) => rangeWithin(input, radius)), centre: [x, z], rangeWithin };
  };
  /** The class `plan`'s first rule to hold gives a point, or undefined where none of them holds. */
  const classIn = (x: number, z: number, plan: RulePlan): string | undefined => {
    const rule = decide(x, z, plan);
    return rule && winnerOf(rule, x, z).winner;
  };
  return { at, classIn, planNear, inDomain };
};

/**
 * The classes explicit regions can give one point under some seed, ordered as `createBaselineCover` tries them. Where
 * a region holds under every seed, `certain` is set: nothing it outranks, relief included, can reach the point.
 */
export const regionsThatMayHold = (
  regions: SiteLayoutDef['woodlands'],
  profiles: Vegetation['regionProfiles'],
  x: number,
  z: number,
): { readonly classes: readonly string[]; readonly certain: boolean } => {
  const classes: string[] = [];
  for (let index = regions.length - 1; index >= 0; index--) {
    const { polygon, profile } = regions[index]!;
    const distance = polylineDistance([x, z], [...polygon, polygon[0]!]);
    const signed = inPolygon([x, z], polygon) ? distance : -distance;
    const stray = (profiles[profile]?.edge?.variationMetres ?? 0) * SIMPLEX_NOISE2_BOUND;
    if (signed + stray >= 0) {
      classes.push(profile);
      if (signed - stray >= 0) {
        return { classes, certain: true };
      }
    }
  }
  return { classes, certain: false };
};

export function createBaselineCover(data: BaselineCoverData) {
  const { ground, regions, rules, vegetation } = data;
  const inputs = ground.data;
  const profiles = regions.map((region) => profileOf(vegetation, region.profile));
  for (const id of rules?.rules.flatMap(({ classes }) => classes) ?? []) {
    profileOf(vegetation, id);
  }
  const boundaries = regions.map((region) => [...region.polygon, region.polygon[0]!]);
  const regionAt = (x: number, z: number, explain?: Explain): string | undefined => {
    for (let index = regions.length - 1; index >= 0; index--) {
      const region = regions[index]!;
      const { edge } = profiles[index]!;
      const distance = polylineDistance([x, z], boundaries[index]!);
      const noise = edge
        ? simplexNoise2(inputs.seed + 0x71_3b, x / edge.wavelengthMetres, z / edge.wavelengthMetres) *
          edge.variationMetres
        : 0;
      const signed = inPolygon([x, z], region.polygon) ? distance : -distance;
      if (signed + noise >= 0) {
        explain?.({ source: 'region', profile: region.profile, index, distance: signed, noise });
        return region.profile;
      }
    }
    return undefined;
  };
  const reliefAt = rules && reliefClasses(rules, ground);
  /** The profile that governs a point: a region that holds, else the relief's class, else none, for open ground. */
  const classify = (x: number, z: number, explain?: Explain) => regionAt(x, z, explain) ?? reliefAt?.at(x, z, explain);
  const classAt = (x: number, z: number): string | undefined => classify(x, z);
  /**
   * `classAt` for a sampler that cares about the classes in `wanted` alone, answering undefined for the rest. Most land
   * holds none of them, so each tile of ground is first planned once: which rules could decide it, and so whether any
   * wanted class could occur in it. A point in a tile that cannot hold one costs nothing, and elsewhere only the
   * rules that could decide the tile are read, up to the last that gives a wanted class: should none of those hold,
   * a later rule decides the point, and its class is unwanted. The sampler owns those plans, so one sampler serves one
   * site's whole run of queries.
   */
  const classAmong = (wanted: ReadonlySet<string>) => {
    const only = (id: string | undefined) => (id !== undefined && wanted.has(id) ? id : undefined);
    if (!reliefAt) {
      return (x: number, z: number) => only(regionAt(x, z));
    }
    const relief = reliefAt;
    // A tile no wanted class can occur in has no plan.
    const planned = new Map<number, Map<number, RulePlan | undefined>>();
    const regional = regions.some(({ profile }) => wanted.has(profile));
    const givesWanted = ({ classes, split }: ReliefRule): boolean =>
      wanted.has(classes[0]!) || (split !== undefined && wanted.has(classes[1]!));
    const planTile = (tx: number, tz: number): RulePlan | undefined => {
      const plan = relief.planNear((tx + 0.5) * TILE_METRES, (tz + 0.5) * TILE_METRES, TILE_RADIUS_METRES);
      const decisive = plan.rules.slice(0, plan.rules.findLastIndex(givesWanted) + 1);
      return regional || decisive.length > 0 ? { ...plan, rules: decisive } : undefined;
    };
    const lookUp = (tx: number, tz: number): RulePlan | undefined => {
      let column = planned.get(tx);
      if (!column) {
        column = new Map();
        planned.set(tx, column);
      }
      if (!column.has(tz)) {
        column.set(tz, planTile(tx, tz));
      }
      return column.get(tz);
    };
    // A run of neighbouring points mostly shares a tile, so the last tile's plan stays at hand.
    let lastTx = Number.NaN;
    let lastTz = Number.NaN;
    let lastPlan: RulePlan | undefined;
    return (x: number, z: number): string | undefined => {
      const tx = Math.floor(x / TILE_METRES);
      const tz = Math.floor(z / TILE_METRES);
      if (tx !== lastTx || tz !== lastTz) {
        lastPlan = lookUp(tx, tz);
        lastTx = tx;
        lastTz = tz;
      }
      return lastPlan && only(regionAt(x, z) ?? relief.classIn(x, z, lastPlan));
    };
  };
  const inspectAt = (x: number, z: number): Decision => {
    let result: Decision = { source: 'open', profile: undefined };
    classify(x, z, (decision) => {
      result = decision;
    });
    return result;
  };
  const profileAt = (x: number, z: number): CoverProfile | undefined => {
    const id = classAt(x, z);
    return id === undefined ? undefined : vegetation.regionProfiles[id];
  };
  /** Whether a point is free of what trees keep clear of: the bounds' edge, sand, outlines, tracks, paving, spawns, the catalogue. */
  const clearAt = (x: number, z: number): boolean => {
    const margin = vegetation.obstacleMarginMetres + vegetation.crownMarginMetres;
    const s = inputs.blockSize;
    return !(
      x < inputs.layout.bounds.x0 ||
      x >= inputs.layout.bounds.x1 ||
      z < inputs.layout.bounds.z0 ||
      z >= inputs.layout.bounds.z1 ||
      ground.sandy(Math.floor(x / s), Math.floor(z / s)) ||
      inputs.protectedOutlines.some((rect) => rectDistance(rect, x, z, s) <= margin) ||
      ground.nearSurfaced(x, z, margin) ||
      inputs.spawnPoints.some(([sx, sz]) => Math.hypot(x - sx, z - sz) <= margin) ||
      (inputs.catalogue && rectDistance(inputs.catalogue.rect, x, z, s) <= margin)
    );
  };
  const densityAt = (x: number, z: number): number =>
    clearAt(x, z)
      ? (profileAt(x, z)?.density ?? vegetation.openDensity) *
        densityFieldAt(vegetation.forestDensityField, inputs.seed, x, z)
      : 0;
  return {
    densityAt,
    clearAt,
    profileAt,
    treeMixAt: (x: number, z: number) => profileAt(x, z)?.treeMix ?? vegetation.openTreeMix,
    classAt,
    classAmong,
    /** Whether `classAmong` can rule out whole tiles; where the relief leaves the numeric domain it classes each point. */
    plansTiles: reliefAt?.inDomain ?? false,
    inspectAt,
  };
}
