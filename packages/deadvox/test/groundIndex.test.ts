import { FOUNDATION_TOLERANCE, foundationFits, levelledFloor } from '@skelly/engine/internal/core/authoredLayout.ts';
import { groundIndex, layoutHeight, profileHeight } from '@skelly/engine/internal/core/authoredTerrain.mjs';
import { compareCodeUnits } from '@skelly/engine/internal/core/codeUnitOrder.ts';
import { expect, it } from 'vitest';

const bounds = { x0: -60, z0: -60, x1: 60, z1: 60 };
const layout = {
  bounds,
  ground: 10,
  terrain: [
    {
      kind: 'ridge' as const,
      points: [
        [-50, -40],
        [0, -10],
        [50, -30],
      ] as [number, number][],
      rise: 6,
      width: 25,
    },
    {
      kind: 'valley' as const,
      points: [
        [-50, 30],
        [50, 20],
      ] as [number, number][],
      depth: 4,
      width: 20,
    },
    { kind: 'hill' as const, centre: [30, 30] as [number, number], radii: [15, 10] as [number, number], rise: 3 },
    { kind: 'basin' as const, centre: [-20, 25] as [number, number], radii: [8, 8] as [number, number], depth: 2 },
  ],
};
const lots = [
  { rect: { x0: 4, z0: 4, x1: 12, z1: 10 }, floor: 11, key: 'b' },
  { rect: { x0: 20, z0: 4, x1: 26, z1: 10 }, floor: 13, key: 'a' },
  { rect: { x0: -40, z0: -45, x1: -30, z1: -38 }, floor: 15.5, key: 'c' },
];

it('reads the same ground through its column index as across every landform and lot', () => {
  const index = groundIndex(layout, lots, 16);
  const ordered = [...lots].sort((a, b) => compareCodeUnits(a.key, b.key));
  const differing: string[] = [];
  for (let x = bounds.x0 - 20; x < bounds.x1 + 20; x += 1.7) {
    for (let z = bounds.z0 - 20; z < bounds.z1 + 20; z += 1.3) {
      if (
        index.profile(x, z) !== profileHeight(layout, x, z) ||
        index.height([x, z], 4) !== layoutHeight(layout, ordered, [x, z], 4)
      ) {
        differing.push(`${x},${z}`);
      }
    }
  }
  expect(differing).toEqual([]);
});

it('deepens a valley floor with a basin but digs crossing valleys only to the deeper', () => {
  const valley = (depth: number, points: [number, number][]) => ({ kind: 'valley' as const, points, depth, width: 10 });
  const basin = {
    kind: 'basin' as const,
    centre: [0, 0] as [number, number],
    radii: [5, 5] as [number, number],
    depth: 2,
  };
  const along = valley(3, [
    [-20, 0],
    [20, 0],
  ]);
  const across = valley(4, [
    [0, -20],
    [0, 20],
  ]);
  expect(profileHeight({ ground: 0, terrain: [along, across] }, 0, 0)).toBe(-4);
  expect(profileHeight({ ground: 0, terrain: [along, basin] }, 0, 0)).toBe(-5);
});

it('joins two lots on different floors with a slope rather than a seam where the nearer lot changes', () => {
  const index = groundIndex(layout, lots, 16);
  const heights: number[] = [];
  // Across the gap between the lots on 11 m and 13 m, from one apron's edge to the other's, within both blends.
  for (let x = 14; x <= 18; x += 0.05) {
    heights.push(index.height([x, 7], 0));
  }
  const jumps = heights.slice(1).map((height, i) => Math.abs(height - heights[i]!));
  expect(Math.max(...jumps)).toBeLessThan(0.2);
});

it('levels a foundation only when one half-metre floor is within the tolerance of every cell', () => {
  const slope = (grade: number) => (x: number) => 10 + grade * x;
  const rect = { x0: 0, z0: 0, x1: 8, z1: 4 };
  const gentle = slope((2 * FOUNDATION_TOLERANCE - 0.5) / 8);
  const floor = levelledFloor(gentle, [rect]);
  expect(floor).toBeDefined();
  expect(foundationFits(gentle, floor!, rect)).toBe(true);
  expect(levelledFloor(slope((2 * FOUNDATION_TOLERANCE + 0.5) / 8), [rect])).toBeUndefined();
});
