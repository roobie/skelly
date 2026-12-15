import { coverOf, hasRoomFor, type Point2 } from '@skelly/engine/internal/core/passageClearance.ts';
import { boxCorners } from '@skelly/engine/internal/core/vehiclePose.ts';
import { describe, expect, it } from 'vitest';

type Corner = readonly [number, number, number];
const BODY: Point2 = [0.6, 0.9];
/** An aperture 2 m long and 1.2 m tall, in the plane of its length and height. */
const APERTURE = { min: [0, 0] as Point2, max: [2, 1.2] as Point2 };
const across = [0, 1] as const;
const slab = [0, 1] as const;

/** A panel across the aperture's whole height, from `from` to `to` along its length, and through `depth` of the slab. */
const panel = (from: number, to: number, depth: [number, number] = [0, 1]): Corner[] =>
  boxCorners({ min: [from, 0, depth[0]], max: [to, 1.2, depth[1]] }).slice();

describe('the room a body has to pass an aperture', () => {
  it('has room when nothing stands in it, and none where a wall fills it from end to end', () => {
    expect(hasRoomFor(APERTURE, BODY, [])).toBe(true);
    expect(hasRoomFor(APERTURE, BODY, [coverOf(panel(0, 2), { depth: 2, slab, across })])).toBe(false);
  });

  it('counts a panel that stands in only part of the depth as in the way', () => {
    const shallow = coverOf(panel(0, 2, [0.1, 0.4]), { depth: 2, slab, across });

    expect(hasRoomFor(APERTURE, BODY, [shallow])).toBe(false);
  });

  it('has room only where the gap beside a panel is as wide as the body', () => {
    const wall = (gap: number) => [coverOf(panel(0, 2 - gap), { depth: 2, slab, across })];

    expect(hasRoomFor(APERTURE, BODY, wall(0.5)), 'narrower than the body').toBe(false);
    expect(hasRoomFor(APERTURE, BODY, wall(0.7)), 'wider than the body').toBe(true);
  });

  it('has room only where a gap between two panels is as wide as the body', () => {
    const between = (gap: number) => [
      coverOf(panel(0, 0.8), { depth: 2, slab, across }),
      coverOf(panel(0.8 + gap, 2), { depth: 2, slab, across }),
    ];

    expect(hasRoomFor(APERTURE, BODY, between(0.5)), 'a slit').toBe(false);
    expect(hasRoomFor(APERTURE, BODY, between(0.7)), 'a doorway').toBe(true);
  });

  it('finds a gap whose only fitting place lies between slanted edges, where no vertex or fixed step would look', () => {
    const diamond = (centre: number): Point2[] => [
      [centre - 1, 1],
      [centre, 0],
      [centre + 1, 1],
      [centre, 2],
    ];
    const unit = { min: [0, 0] as Point2, max: [1, 1] as Point2 };

    expect(hasRoomFor(unit, BODY, [diamond(-0.895), diamond(1.505)])).toBe(true);
    expect(hasRoomFor(unit, BODY, [diamond(-0.885), diamond(1.505)]), 'a hair narrower').toBe(false);
  });

  it('is stopped by a panel that spans the body height at the aperture, however low it hangs', () => {
    const lintel = coverOf([...boxCorners({ min: [0, 0.5, 0], max: [2, 1.2, 1] })], { depth: 2, slab, across });

    expect(hasRoomFor(APERTURE, BODY, [lintel]), 'under a lintel the body is too tall').toBe(false);
    expect(hasRoomFor(APERTURE, [0.6, 0.4], [lintel]), 'a shorter body fits under it').toBe(true);
  });
});

describe('what a turned box covers of an aperture', () => {
  // A thin panel hinged at one end of the aperture and swung half way round, so its bounds reach far across the
  // aperture while the panel itself covers a thin diagonal strip.
  const turned = (radians: number): Corner[] =>
    boxCorners({ min: [0, 0, -0.025], max: [1, 1.2, 0.025] }).map(
      ([x, y, z]): Corner => [
        x * Math.cos(radians) - z * Math.sin(radians),
        y,
        x * Math.sin(radians) + z * Math.cos(radians),
      ],
    );

  const lengthOf = (polygon: readonly Point2[]): number => {
    const along = polygon.map(([u]) => u);
    return Math.max(...along) - Math.min(...along);
  };

  it('is the strip of the panel within the slab, not the bounds that hold the whole panel', () => {
    const wholly = coverOf(turned(Math.PI / 4), { depth: 2, slab: [-1, 1], across });
    const nearHinge = coverOf(turned(Math.PI / 4), { depth: 2, slab: [0, 0.1], across });

    expect(lengthOf(nearHinge), 'a thin slab sees a short stretch of the diagonal').toBeLessThan(0.2);
    expect(lengthOf(wholly), 'the whole depth sees all of it').toBeGreaterThan(0.6);
  });

  it('leaves a body room beside a panel swung across only a short stretch of the aperture', () => {
    const nearHinge = coverOf(turned(Math.PI / 4), { depth: 2, slab: [0, 0.1], across });

    expect(hasRoomFor(APERTURE, BODY, [nearHinge])).toBe(true);
  });

  it('is nothing where the box lies wholly outside the slab', () => {
    expect(coverOf(panel(0, 2, [2, 3]), { depth: 2, slab, across })).toEqual([]);
  });
});
