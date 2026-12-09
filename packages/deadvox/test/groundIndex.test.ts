import {
  FOUNDATION_TOLERANCE,
  foundationFits,
  levelledFloor,
  walkableAround,
} from '@skelly/engine/internal/core/authoredLayout.ts';
import { groundIndex, layoutHeight, profileHeight } from '@skelly/engine/internal/core/authoredTerrain.mjs';
import { compareCodeUnits } from '@skelly/engine/internal/core/codeUnitOrder.ts';
import { describe, expect, it } from 'vitest';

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

it('joins two lots on different floors with a slope a walker climbs rather than a seam', () => {
  const flat = { bounds, ground: 11, terrain: [] };
  const pair = [
    { rect: { x0: 4, z0: 4, x1: 12, z1: 10 }, floor: 11, key: 'b' },
    { rect: { x0: 20, z0: 4, x1: 26, z1: 10 }, floor: 12, key: 'a' },
  ];
  const index = groundIndex(flat, pair, 16);
  const step = 0.05;
  const heights: number[] = [];
  // Across the gap, from one apron's edge to the other's, within both blends.
  for (let x = 14; x <= 18; x += step) {
    heights.push(index.height([x, 7], 0));
  }
  const grades = heights.slice(1).map((height, i) => Math.abs(height - heights[i]!) / step);
  expect(Math.max(...grades)).toBeLessThanOrEqual(1);
});

describe('the walk around a lot', () => {
  const slope = (grade: number) => (x: number) => 10 + grade * x;
  const lot = (x0: number, width: number, floor: number, key: string) => ({
    rect: { x0, z0: 0, x1: x0 + width, z1: 6 },
    floor,
    key,
  });

  it('accepts lots on flat ground whose blends meet on floors a block apart per column', () => {
    const apart = [lot(0, 8, 10, 'a'), lot(16, 8, 11, 'b')];
    expect(apart.every(({ rect }) => walkableAround(slope(0), apart, rect))).toBe(true);
  });

  it('refuses lots whose aprons meet on different floors', () => {
    const meeting = [lot(0, 8, 10, 'a'), lot(12, 8, 11, 'b')];
    expect(walkableAround(slope(0), meeting, meeting[1]!.rect)).toBe(false);
  });

  it('refuses a lot its foundation levels but whose blend into the slope is steeper than a walk', () => {
    const ground = slope(0.45);
    const narrow = { x0: 0, z0: 0, x1: 4, z1: 4 };
    const floor = levelledFloor(ground, [narrow]);
    expect(floor).toBeDefined();
    expect(walkableAround(ground, [{ rect: narrow, floor: floor!, key: 'a' }], narrow)).toBe(false);
  });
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
