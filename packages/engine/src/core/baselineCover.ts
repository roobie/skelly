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
  return (x: number, z: number, explain?: Explain): string => {
    const offset = (key: number, amount: number): number =>
      amount === 0 ? 0 : amount * simplexNoise2(key, x / breakup.wavelengthMetres, z / breakup.wavelengthMetres);
    const rise = profile(x, z) - layout.ground;
    const gradient =
      Math.hypot(profile(x + step, z) - profile(x - step, z), profile(x, z + step) - profile(x, z - step)) / (2 * step);
    const distance = waterDistance(x, z);
    const height = rise + offset(heightSalt, breakup.heightMetres);
    const slope = gradient + offset(slopeSalt, breakup.slope);
    const water = distance + offset(waterSalt, breakup.waterMetres);
    for (const { id, when, classes, split } of rules) {
      if (
        when === undefined ||
        (within(when.heightMetres, height) && within(when.slope, slope) && within(when.waterMetres, water))
      ) {
        const field = split?.(x, z);
        const winner = field === undefined || field < 0 ? classes[0]! : classes[1]!;
        explain?.({
          source: 'relief',
          rule: id,
          profile: winner,
          split: field,
          raw: { height: rise, slope: gradient, water: distance },
          adjusted: { height, slope, water },
        });
        return winner;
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
  const classify = (x: number, z: number, explain?: Explain) => regionAt(x, z, explain) ?? reliefAt?.(x, z, explain);
  const classAt = (x: number, z: number): string | undefined => classify(x, z);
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
  const densityAt = (x: number, z: number): number => {
    const margin = vegetation.obstacleMarginMetres + vegetation.crownMarginMetres;
    const s = inputs.blockSize;
    if (
      x < inputs.layout.bounds.x0 ||
      x >= inputs.layout.bounds.x1 ||
      z < inputs.layout.bounds.z0 ||
      z >= inputs.layout.bounds.z1 ||
      ground.sandy(Math.floor(x / s), Math.floor(z / s)) ||
      inputs.protectedOutlines.some((rect) => rectDistance(rect, x, z, s) <= margin) ||
      ground.nearTrack(x, z, margin) ||
      inputs.spawnPoints.some(([sx, sz]) => Math.hypot(x - sx, z - sz) <= margin) ||
      (inputs.catalogue && rectDistance(inputs.catalogue.rect, x, z, s) <= margin)
    ) {
      return 0;
    }
    return (
      (profileAt(x, z)?.density ?? vegetation.openDensity) *
      densityFieldAt(vegetation.forestDensityField, inputs.seed, x, z)
    );
  };
  return {
    densityAt,
    treeMixAt: (x: number, z: number) => profileAt(x, z)?.treeMix ?? vegetation.openTreeMix,
    classAt,
    inspectAt,
  };
}
