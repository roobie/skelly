import { describe, expect, it } from 'vitest';
import { RoadGrid, type RoadLand, type RoadPoint, routeRoad, startAt } from '../src/core/composeRoads.ts';
import { type Rect, segmentEntersRect } from '../src/core/site.ts';

// A slope too steep to climb straight at the road's grade, with a wall across the direct line: the road must wind
// round the wall and across the contours to reach the network.
const land: RoadLand = { bounds: { x0: 0, z0: 0, x1: 200, z1: 200 }, gridMetres: 4, height: (x) => 0.25 * x };
const network: RoadPoint[][] = [
  [
    [180, 0],
    [180, 200],
  ],
];
const wall: Rect = { x0: 60, z0: 40, x1: 140, z1: 160 };
const width = 4;
const maxGrade = 0.12;
const closed = [{ x0: wall.x0 - width / 2, z0: wall.z0 - width / 2, x1: wall.x1 + width / 2, z1: wall.z1 + width / 2 }];

const grade = ([ax, az]: RoadPoint, [bx, bz]: RoadPoint) =>
  Math.abs(land.height(bx, bz) - land.height(ax, az)) / Math.hypot(bx - ax, bz - az);

describe('routeRoad', () => {
  const routed = routeRoad(
    new RoadGrid(land),
    { width, maxGrade, closed },
    { start: startAt(land, width, { at: [20, 100], normal: [1, 0] }), network },
  );

  it('reaches the network from its start', () => {
    expect(Array.isArray(routed)).toBe(true);
    const points = routed as RoadPoint[];
    expect(points[0]).toEqual([20, 100]);
    const [x] = points.at(-1)!;
    expect(Math.abs(x - 180)).toBeLessThanOrEqual(land.gridMetres);
  });

  it('keeps every piece clear of closed ground and within its grade past the stub', () => {
    const points = (routed as RoadPoint[]).slice(1);
    for (let i = 1; i < points.length; i++) {
      expect(closed.some((rect) => segmentEntersRect(points[i - 1]!, points[i]!, rect))).toBe(false);
      expect(grade(points[i - 1]!, points[i]!)).toBeLessThanOrEqual(maxGrade + 1e-9);
    }
  });

  it('refuses when the network lies beyond any route', () => {
    const walled = [...closed, { x0: 150, z0: -10, x1: 170, z1: 210 }];
    expect(
      routeRoad(
        new RoadGrid(land),
        { width, maxGrade, closed: walled },
        { start: startAt(land, width, { at: [20, 100], normal: [1, 0] }), network },
      ),
    ).toBe('no route');
  });
});
