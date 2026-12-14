import { inPolygon } from './authoredLayout.ts';
import { polylineDistance, polylineDistanceAt, rectDistance } from './authoredTerrain.mjs';
import type { createAuthoredGround } from './authoredTerrainEvaluator.ts';
import { Rng, simplexNoise2 } from './random.ts';
import type { SiteLayoutDef } from './schema.ts';
import type { siteGenerationOf } from './sitePalette.ts';
import { densityFieldAt } from './vegetation.ts';

type Vegetation = ReturnType<typeof siteGenerationOf>['vegetation'];
type CoverProfile = Vegetation['regionProfiles'][string];
type CoverRules = NonNullable<SiteLayoutDef['cover']>;
type Bound = NonNullable<NonNullable<CoverRules['rules'][number]['when']>['heightMetres']>;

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
    let [, previous] = polygon.at(-1)!;
    for (const [x, z] of polygon) {
      // A tiny divisor can magnify underflow in the polygon crossing test. Fall back to the exact walk.
      if (z !== previous && Math.abs(z - previous) < Number.EPSILON) {
        extent = Number.POSITIVE_INFINITY;
      }
      previous = z;
      box.x0 = Math.min(box.x0, x);
      box.x1 = Math.max(box.x1, x);
      box.z0 = Math.min(box.z0, z);
      box.z1 = Math.max(box.z1, z);
    }
    extent = Math.max(extent, -box.x0, box.x1, -box.z0, box.z1);
    return box;
  });
  const bodies = (layout.water ?? []).map(({ polygon }) => ({ polygon, ring: [...polygon, polygon[0]!] }));
  const rules = cover.rules.map((rule) => ({
    ...rule,
    split: rule.splitWavelengthMetres === undefined ? undefined : salt(`split:${rule.id}`),
  }));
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
  return (x: number, z: number): string => {
    const offset = (key: number, amount: number): number =>
      amount === 0 ? 0 : amount * simplexNoise2(key, x / breakup.wavelengthMetres, z / breakup.wavelengthMetres);
    const height = profile(x, z) - layout.ground + offset(heightSalt, breakup.heightMetres);
    const slope =
      Math.hypot(profile(x + step, z) - profile(x - step, z), profile(x, z + step) - profile(x, z - step)) /
        (2 * step) +
      offset(slopeSalt, breakup.slope);
    const water = waterDistance(x, z) + offset(waterSalt, breakup.waterMetres);
    for (const { when, classes, split, splitWavelengthMetres } of rules) {
      if (
        when === undefined ||
        (within(when.heightMetres, height) && within(when.slope, slope) && within(when.waterMetres, water))
      ) {
        return split === undefined || simplexNoise2(split, x / splitWavelengthMetres!, z / splitWavelengthMetres!) < 0
          ? classes[0]!
          : classes[1]!;
      }
    }
    // Validation keeps a last rule without bands, which always holds.
    throw new Error('Cover rules left a point without a class');
  };
};

export function createBaselineCover(data: BaselineCoverData) {
  const { ground, regions, rules, vegetation } = data;
  const inputs = ground.data;
  const profiles = regions.map((region) => profileOf(vegetation, region.profile));
  for (const id of rules?.rules.flatMap(({ classes }) => classes) ?? []) {
    profileOf(vegetation, id);
  }
  const boundaries = regions.map((region) => [...region.polygon, region.polygon[0]!]);
  const regionAt = (x: number, z: number): string | undefined => {
    let winner: string | undefined;
    for (const [index, region] of regions.entries()) {
      const { edge } = profiles[index]!;
      const distance = polylineDistance([x, z], boundaries[index]!);
      const noise = edge
        ? simplexNoise2(inputs.seed + 0x71_3b, x / edge.wavelengthMetres, z / edge.wavelengthMetres) *
          edge.variationMetres
        : 0;
      if ((inPolygon([x, z], region.polygon) ? distance : -distance) + noise >= 0) {
        winner = region.profile;
      }
    }
    return winner;
  };
  const reliefAt = rules && reliefClasses(rules, ground);
  /** The profile that governs a point: a region that holds, else the relief's class, else none, for open ground. */
  const classAt = (x: number, z: number): string | undefined => regionAt(x, z) ?? reliefAt?.(x, z);
  const profileAt = (x: number, z: number): CoverProfile | undefined => {
    const id = classAt(x, z);
    return id === undefined ? undefined : vegetation.regionProfiles[id];
  };
  /** Whether a point is free of what trees keep clear of: the bounds' edge, sand, outlines, tracks, spawns, the catalogue. */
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
      ground.nearTrack(x, z, margin) ||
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
  };
}
