import { nearestFirst, orderedOffsets } from '@skelly/engine/internal/game/viewOrder.ts';
import { expect, it } from 'vitest';
import { HEADING_STEPS, HeadingOrders, NEAR_CHUNKS } from '../src/debug/driveSpike/headingOrder.ts';

/*
 * Offsets are in chunk columns from the view's column; a heading is a bearing, `Math.atan2(dx, dz)`. The headings are
 * whole heading steps, so each order turns exactly to the heading the checks read.
 */
const RADIUS_CHUNKS = 8;
const HEADINGS = [0, 5, -13, HEADING_STEPS / 2].map((step) => (2 * Math.PI * step) / HEADING_STEPS);
const SPEEDS = [3, 10, 28, 40];

/** The disc's columns in grid scan order, before any order sorts them. */
const disc: [number, number][] = [];
for (let dz = -RADIUS_CHUNKS; dz <= RADIUS_CHUNKS; dz++) {
  for (let dx = -RADIUS_CHUNKS; dx <= RADIUS_CHUNKS; dx++) {
    if (dx * dx + dz * dz <= RADIUS_CHUNKS * RADIUS_CHUNKS) {
      disc.push([dx, dz]);
    }
  }
}

const along = ([dx, dz]: readonly [number, number], heading: number): number =>
  dx * Math.sin(heading) + dz * Math.cos(heading);
const squared = ([dx, dz]: readonly [number, number]): number => dx * dx + dz * dz;

/** Every pair of disc columns at each heading and speed, with the order's rank of each. */
const rankedPairs = function* () {
  const orders = new HeadingOrders();
  for (const heading of HEADINGS) {
    for (const speed of SPEEDS) {
      const { rank } = orders.at(heading, speed);
      for (const a of disc) {
        for (const b of disc) {
          yield { heading, a, b, rankA: rank(...a), rankB: rank(...b) };
        }
      }
    }
  }
};

interface Pair {
  readonly heading: number;
  readonly a: [number, number];
  readonly b: [number, number];
}

/** The pairs `applies` picks whose first column does not rank first, and whether it picked any. */
const misordered = (applies: (pair: Pair) => boolean) => {
  const wrong: Pair[] = [];
  let checked = false;
  for (const pair of rankedPairs()) {
    if (applies(pair)) {
      checked = true;
      if (pair.rankA >= pair.rankB) {
        wrong.push({ heading: pair.heading, a: pair.a, b: pair.b });
      }
    }
  }
  return { checked, wrong };
};

it('ranks a column nearer and not behind before one farther and not ahead', () => {
  expect(
    misordered(({ heading, a, b }) => squared(a) < squared(b) && along(a, heading) >= 0 && along(b, heading) <= 0),
  ).toEqual({ checked: true, wrong: [] });
});

it('ranks a column past the near circle before one as far but less far ahead once the car moves', () => {
  expect(
    misordered(
      ({ heading, a, b }) =>
        squared(a) === squared(b) && squared(a) > NEAR_CHUNKS ** 2 && along(a, heading) > along(b, heading) + 1e-9,
    ),
  ).toEqual({ checked: true, wrong: [] });
});

it('orders the disc as nearest first when the car stands still, at any heading', () => {
  const orders = new HeadingOrders();
  const nearest = orderedOffsets(disc, nearestFirst);
  for (const heading of [...HEADINGS, 0.3]) {
    expect(orderedOffsets(disc, orders.at(heading, 0))).toEqual(nearest);
  }
});
