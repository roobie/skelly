import { coverOf, type Point2, reachesInto } from '@skelly/engine/internal/core/passageClearance.ts';
import { boxCorners } from '@skelly/engine/internal/core/vehiclePose.ts';
import { describe, expect, it } from 'vitest';

type Corner = readonly [number, number, number];
/** An opening's cross-section 2 m long and 1.2 m tall, in the plane of its length and height. */
const SECTION = { min: [0, 0] as Point2, max: [2, 1.2] as Point2 };
const across = [0, 1] as const;
const slab = [0, 1] as const;

const panel = (from: number, to: number, depth: [number, number] = [0, 1]): Corner[] =>
  boxCorners({ min: [from, 0, depth[0]], max: [to, 1.2, depth[1]] }).slice();
const reaches = (corners: Corner[], section = SECTION): boolean =>
  reachesInto(coverOf(corners, { depth: 2, slab, across }), section);

describe('whether a box reaches into an opening', () => {
  it('counts a box that stands in only part of the depth and only a corner of the cross-section', () => {
    expect(reaches(panel(1.9, 3, [0.1, 0.4]))).toBe(true);
  });

  it('does not count a box beside the cross-section, touching it, or wholly outside the depth', () => {
    expect(reaches(panel(2, 3)), 'touching').toBe(false);
    expect(reaches(panel(2.5, 3)), 'apart').toBe(false);
    expect(reaches(panel(0, 2, [2, 3])), 'behind').toBe(false);
  });

  // A thin panel hinged at one end and swung half way round: its bounds reach far across while it covers a thin strip.
  it('judges a turned box by what it fills, not by the bounds that hold it', () => {
    const turned = boxCorners({ min: [0, 0, -0.025], max: [1, 1.2, 0.025] }).map(([x, y, z]): Corner => {
      const [c, s] = [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4)];
      return [x * c - z * s, y, x * s + z * c];
    });
    const flat = (section: { min: Point2; max: Point2 }): boolean =>
      reachesInto(coverOf(turned, { depth: 1, slab: [0, 1.2], across: [0, 2] }), section);

    expect(flat({ min: [0.5, 0], max: [0.7, 0.2] }), 'inside its bounds but beside the panel').toBe(false);
    expect(flat({ min: [0.3, 0.3], max: [0.4, 0.4] }), 'on the panel').toBe(true);
  });
});
