import { describe, expect, it } from 'vitest';
import { RoadGrid, type RoadLand, type RoadPoint, roadNetwork, roadRouter, startAt } from '../src/core/composeRoads.ts';
import { type Rect, segmentEntersRect } from '../src/core/site.ts';

const bounds: Rect = { x0: 0, z0: 0, x1: 200, z1: 200 };
const width = 4;
const maxGrade = 0.12;
const grownBy = (rect: Rect, by: number): Rect => ({
  x0: rect.x0 - by,
  z0: rect.z0 - by,
  x1: rect.x1 + by,
  z1: rect.z1 + by,
});
const eastNetwork: RoadPoint[][] = [
  [
    [180, 0],
    [180, 200],
  ],
];

/** The steepest rise per metre along each straight run of a route, read every metre on the ground. */
const steepest = (land: RoadLand, points: readonly RoadPoint[]): number =>
  Math.max(
    ...points.slice(1).flatMap((to, i) => {
      const from = points[i]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1])));
      const at = (s: number): RoadPoint => [
        from[0] + ((to[0] - from[0]) * s) / steps,
        from[1] + ((to[1] - from[1]) * s) / steps,
      ];
      return Array.from({ length: steps }, (_, s) => {
        const [a, b] = [at(s), at(s + 1)];
        return Math.abs(land.height(...b) - land.height(...a)) / Math.hypot(b[0] - a[0], b[1] - a[1]);
      });
    }),
  );

const route = (land: RoadLand, closed: readonly Rect[], from: { at: RoadPoint; normal: RoadPoint }) => {
  const grid = new RoadGrid(land);
  return roadRouter(grid, { width, maxGrade, closed }).route({
    start: startAt(land, width, from),
    network: roadNetwork(grid, eastNetwork),
  });
};

// A slope too steep to climb straight at the road's grade, with a wall across the direct line: the road must wind
// round the wall and across the contours to reach the network.
describe('a road across a slope and round a wall', () => {
  const land: RoadLand = { bounds, gridMetres: 4, height: (x) => 0.25 * x };
  const wall = grownBy({ x0: 60, z0: 40, x1: 140, z1: 160 }, width / 2);
  const routed = route(land, [wall], { at: [20, 100], normal: [1, 0] });

  it('reaches the network from its start', () => {
    expect(Array.isArray(routed)).toBe(true);
    const points = routed as RoadPoint[];
    expect(points[0]).toEqual([20, 100]);
    expect(Math.abs(points.at(-1)![0] - 180)).toBeLessThanOrEqual(1e-9);
  });

  it('keeps every run clear of closed ground and every metre within its grade past the stub', () => {
    const points = (routed as RoadPoint[]).slice(1);
    for (let i = 1; i < points.length; i++) {
      expect(segmentEntersRect(points[i - 1]!, points[i]!, wall)).toBe(false);
    }
    expect(steepest(land, points)).toBeLessThanOrEqual(maxGrade + 1e-9);
  });

  it('refuses when the network lies beyond any route', () => {
    expect(route(land, [wall, { x0: 150, z0: -10, x1: 170, z1: 210 }], { at: [20, 100], normal: [1, 0] })).toBe(
      'no route',
    );
  });
});

// A ridge across the whole land, narrower than a long step: a step from one flank to the other has level ends, so only
// its pieces between them meet the ridge's climb.
describe('a ridge narrower than a step', () => {
  const ridge: RoadLand = {
    bounds,
    gridMetres: 4,
    height: (x) => Math.max(0, 2 - Math.abs(x - 102) / 2),
  };

  it('stops a road that would cross it steeper than its grade', () => {
    expect(route(ridge, [], { at: [20, 100], normal: [1, 0] })).toBe('no route');
  });
});

// A laid road off the grid's lines, at x = 178, whose grid points beside it stand at x = 180; a thin wall between the
// two along most of its length shuts the run from those points onto the road. A road from the east must end on the
// laid road's line, not at a grid point beside it.
describe('a road joining a laid road off the grid', () => {
  const land: RoadLand = { bounds, gridMetres: 4, height: () => 0 };
  const grid = new RoadGrid(land);
  const between: Rect = { x0: 178.5, z0: 0, x1: 179.5, z1: 150 };
  const routed = roadRouter(grid, { width, maxGrade, closed: [between] }).route({
    start: startAt(land, width, { at: [195, 100], normal: [-1, 0] }),
    network: roadNetwork(grid, [
      [
        [178, 0],
        [178, 200],
      ],
    ]),
  });

  it('ends on the laid road where its run there is open', () => {
    expect(Array.isArray(routed)).toBe(true);
    expect(Math.abs((routed as RoadPoint[]).at(-1)![0] - 178)).toBeLessThanOrEqual(1e-9);
  });
});
