// Holdout's roads as a seed lays them: a class's through road leaves by two sides of the bounds, every promised join is
// laid and ends on the network laid before it, each road keeps its class's grade and the bounds, and none enters water,
// a building or a large site's plan past its own door or gate. Why a road network: `docs/holdout.md`, "Roads".

import { buildingFootprint } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { groundIndex } from '@skelly/engine/internal/core/authoredTerrain.mjs';
import { composeLayout, promisedJoin } from '@skelly/engine/internal/core/composeLayout.ts';
import { CHUNK } from '@skelly/engine/internal/core/coords.ts';
import { TEMPLATE_BLOCK_SIZE } from '@skelly/engine/internal/core/settlementSpawns.ts';
import type { Rect } from '@skelly/engine/internal/core/site.ts';
import { layoutGround, layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';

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

/** A class with a through road leaves by two exits on the bounds, and every join the network promises is laid. */
const classBreaks = ({ layout, composition }: Composed): string[] => {
  const { bounds } = layout;
  return composition.roads.flatMap(({ road, exits, joins }) => {
    const through = joins.some(({ kind }) => kind === 'through');
    const offBounds = exits.filter(
      ([x, z]) => !([bounds.x0, bounds.x1].includes(x) || [bounds.z0, bounds.z1].includes(z)),
    );
    return [
      ...(through && exits.length !== 2 ? [`class ${road} does not leave by two exits`] : []),
      ...offBounds.map(([x, z]) => `class ${road} exit ${x},${z} is not on the bounds`),
      ...joins.flatMap(({ kind, target, outcome, reason }) =>
        promisedJoin(kind) && outcome !== 'joined' ? [`class ${road} road to ${target} unjoined: ${reason}`] : [],
      ),
    ];
  });
};

/** Each laid road keeps off water, buildings and large sites' plans past its stub, and meets a road laid before it. */
const trackBreaks = ({ layout, composition, reservations }: Composed, laid: readonly number[]): string[] => {
  const water = reservations.filter(({ kind }) => kind === 'water');
  const solid = [
    ...layout.buildings.map((building) => buildingFootprint(registry, building)),
    ...composition.compounds.map(({ rect }) => rect),
  ];
  return laid.flatMap((index) => {
    const { points } = layout.tracks[index]!;
    // The stub from a door or a gate is the road's own way in, so only what follows it must keep off the ground.
    const beyond = samples(points.slice(1));
    const breaks: string[] = [];
    if (beyond.some((point) => water.some((rect) => strictlyIn(rect, point)))) {
      breaks.push(`track ${index} enters water`);
    }
    if (beyond.some((point) => solid.some((rect) => strictlyIn(rect, point)))) {
      breaks.push(`track ${index} enters a building or a large site's plan`);
    }
    // Every road but the first through road ends on the surface of one laid before it.
    const earlier = laid.filter((other) => other < index);
    const past = Math.min(
      ...earlier.map((other) => {
        const track = layout.tracks[other]!;
        return distanceToLine(track.points, points.at(-1)!) - track.width / 2;
      }),
    );
    if (earlier.length > 0 && past > 0) {
      breaks.push(`track ${index} ends ${past.toFixed(1)} m past the network's edge`);
    }
    return breaks;
  });
};

/** Each roads ask's routing grid step, by ask id: a road's grade is read over pieces no longer than its own ask's. */
const gridOf = new Map(
  scenario.asks.flatMap((ask) => (ask.kind === 'roads' ? [[ask.id, ask.gridMetres] as const] : [])),
);

/**
 * The part of a road the router grades: past the stub from its door, gate or exit, and, on a through road alone, short
 * of the stub to its far exit, since any other road ends on the network rather than on a stub.
 */
const gradedRoute = (points: readonly Point[], kind: string): Point[] =>
  points.slice(1, kind === 'through' ? -1 : undefined);

/**
 * Each routed road rises no steeper than its class's grade over the built land, read over pieces no longer than a grid
 * step, and keeps inside the bounds, its exits on them. The stubs from a door, a gate or an exit are the road's own way
 * in, so only the route between them is graded.
 */
const gradeBreaks = (seed: number, { layout, composition }: Composed): string[] => {
  const data = layoutGround(registry, seed, layout, layoutPieces(registry, seed, layout));
  const shaped = groundIndex(data.layout, data.lots, CHUNK * TEMPLATE_BLOCK_SIZE);
  const height = (point: Point) => shaped.height(point, data.layout.ground);
  const { bounds } = layout;
  return composition.roads.flatMap(({ ask, road, maxGrade, joins }) =>
    joins.flatMap(({ kind, track: index }) => {
      if (index === undefined) {
        return [];
      }
      const { points } = layout.tracks[index]!;
      const outside = points.filter(([x, z]) => x < bounds.x0 || x > bounds.x1 || z < bounds.z0 || z > bounds.z1);
      const route = gradedRoute(points, kind);
      const gridMetres = gridOf.get(ask)!;
      const steepest = Math.max(
        0,
        ...route.slice(1).flatMap((to, i) => {
          const from = route[i]!;
          const pieces = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / gridMetres - 1e-9));
          const at = (k: number): Point => [
            from[0] + ((to[0] - from[0]) * k) / pieces,
            from[1] + ((to[1] - from[1]) * k) / pieces,
          ];
          const piece = Math.hypot(to[0] - from[0], to[1] - from[1]) / pieces;
          return Array.from({ length: pieces }, (_, k) => Math.abs(height(at(k + 1)) - height(at(k))) / piece);
        }),
      );
      return [
        ...(outside.length > 0 ? [`track ${index} leaves the bounds`] : []),
        ...(steepest > maxGrade + 1e-6
          ? [`track ${index} of class ${road} rises ${steepest.toFixed(3)} over ${maxGrade}`]
          : []),
      ];
    }),
  );
};

/** What a seed's roads break of the network's properties, as readable lines; none when it keeps them all. */
const roadBreaks = (seed: number): string[] => {
  const composed = composeLayout(seed, registry, scenario);
  const laid = composed.composition.roads.flatMap(({ joins }) =>
    joins.flatMap(({ track }) => (track === undefined ? [] : [track])),
  );
  return [
    ...classBreaks(composed),
    ...(laid.length === 0 ? ['no road laid'] : [...trackBreaks(composed, laid), ...gradeBreaks(seed, composed)]),
  ];
};

describe('Holdout roads across seeds', () => {
  it('keeps every seed’s network joined and clear', () => {
    const broken = Array.from({ length: 17 }, (_, i) => i + 1).flatMap((seed) =>
      roadBreaks(seed).map((line) => `seed ${seed}: ${line}`),
    );
    expect(broken).toEqual([]);
  });
});
