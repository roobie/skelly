// Holdout's roads as a seed lays them: the paved road leaves by two sides, every road meets the network laid before
// it, the dirt roads reach the home and each large site, and no road enters water, a building or a large site's plan
// past its own door or gate. Why a road network: `docs/holdout.md`, "Roads".
import { buildingFootprint } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import type { Rect } from '@skelly/engine/internal/core/site.ts';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { sweepGroup } from './sweeps.ts';

type Point = readonly [number, number];

const { registry } = startupContent();
const scenario = (() => {
  const found = registry.scenarios.get('holdout');
  if (found?.kind !== 'composedSite') {
    throw new Error('Holdout is a composed site');
  }
  return found;
})();

/** Every half metre along a polyline, its corners included. */
const samples = (points: readonly Point[]): Point[] =>
  points.slice(1).flatMap((to, i) => {
    const from = points[i]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.5));
    return Array.from(
      { length: steps + 1 },
      (_, s): Point => [from[0] + ((to[0] - from[0]) * s) / steps, from[1] + ((to[1] - from[1]) * s) / steps],
    );
  });

const strictlyIn = (rect: Rect, [x, z]: Point): boolean => x > rect.x0 && x < rect.x1 && z > rect.z0 && z < rect.z1;

const distanceToLine = (points: readonly Point[], point: Point): number =>
  Math.min(...samples(points).map(([x, z]) => Math.hypot(x - point[0], z - point[1])));

type Composed = ReturnType<typeof composeLayout>;

/** The grid the roads route on, within which a road's end lies of the road it meets. */
const gridMetres = scenario.asks.flatMap((ask) => (ask.kind === 'roads' ? [ask.gridMetres] : []))[0]!;

/** The paved road leaves by two exits on the bounds, and every dirt road joins. */
const classBreaks = ({ layout, composition }: Composed): string[] => {
  const paved = composition.roads.find(({ road }) => road === 'paved');
  const { bounds } = layout;
  const offBounds = (paved?.exits ?? []).filter(
    ([x, z]) => !([bounds.x0, bounds.x1].includes(x) || [bounds.z0, bounds.z1].includes(z)),
  );
  const dirt = composition.roads.find(({ road }) => road === 'dirt');
  return [
    ...(paved?.exits.length === 2 ? [] : ['the paved road does not leave by two exits']),
    ...offBounds.map(([x, z]) => `exit ${x},${z} is not on the bounds`),
    ...(dirt ? [] : ['no dirt roads']),
    ...(dirt?.joins ?? []).flatMap(({ target, outcome, reason }) =>
      outcome === 'joined' ? [] : [`dirt road to ${target} unjoined: ${reason}`],
    ),
  ];
};

/** Each laid road keeps off water, buildings and large sites' plans past its stub, and meets a road laid before it. */
const trackBreaks = ({ layout, composition, reservations }: Composed, laid: readonly number[]): string[] => {
  const water = reservations.filter(({ kind }) => kind === 'water');
  const solid = [
    ...layout.buildings.map((building) => buildingFootprint(registry, building)),
    ...composition.compounds.map(({ rect }) => rect),
  ];
  return laid.flatMap((index) => {
    const { points, width } = layout.tracks[index]!;
    // The stub from a door or a gate is the road's own way in, so only what follows it must keep off the ground.
    const beyond = samples(points.slice(1));
    const breaks: string[] = [];
    if (beyond.some((point) => water.some((rect) => strictlyIn(rect, point)))) {
      breaks.push(`track ${index} enters water`);
    }
    if (beyond.some((point) => solid.some((rect) => strictlyIn(rect, point)))) {
      breaks.push(`track ${index} enters a building or a large site's plan`);
    }
    // Every road but the first through road ends on one laid before it.
    const earlier = laid.filter((other) => other < index);
    const reach = Math.min(...earlier.map((other) => distanceToLine(layout.tracks[other]!.points, points.at(-1)!)));
    if (earlier.length > 0 && reach > width / 2 + gridMetres) {
      breaks.push(`track ${index} ends ${reach.toFixed(1)} m from the network`);
    }
    return breaks;
  });
};

/** What a seed's roads break of the network's properties, as readable lines; none when it keeps them all. */
const roadBreaks = (seed: number): string[] => {
  const composed = composeLayout(seed, registry, scenario);
  const laid = composed.composition.roads.flatMap(({ joins }) =>
    joins.flatMap(({ track }) => (track === undefined ? [] : [track])),
  );
  return [...classBreaks(composed), ...(laid.length === 0 ? ['no road laid'] : trackBreaks(composed, laid))];
};

describe('Holdout roads', () => {
  it('joins the home and each large site to a paved road that leaves the land, clear of water and buildings', () => {
    expect(roadBreaks(1)).toEqual([]);
  });
});

sweepGroup('Holdout roads across seeds', () => {
  it('keeps every seed’s network joined and clear', () => {
    const broken = Array.from({ length: 16 }, (_, i) => i + 2).flatMap((seed) =>
      roadBreaks(seed).map((line) => `seed ${seed}: ${line}`),
    );
    expect(broken).toEqual([]);
  });
});
