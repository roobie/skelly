import { expect, it } from 'vitest';
import { withWindowBoxes } from '../src/core/collision.ts';
import { type RampGround, slopeRays } from '../src/core/rampGround.ts';
import { type RayShape, rayBox, raycast } from '../src/core/raycast.ts';
import type { Vec3 } from '../src/world.ts';

const ALONG_X: Vec3 = [1, 0, 0];
const START: Vec3 = [-1, 0.5, 0.5];
const OWNER: Vec3 = [0, -1, 0];

/** A shape filling the slab of a cell between two x, standing for a strut or a slope, owned by the block below. */
const slab = (from: number, to: number): RayShape => {
  const box = { min: [from, 0, 0] as Vec3, max: [to, 1, 1] as Vec3 };
  return (origin, direction, maximum) => {
    const hit = rayBox(box, origin, direction, maximum);
    return hit && { ...hit, owner: OWNER };
  };
};
const isOrigin = (x: number, y: number, z: number) => x === 0 && y === 0 && z === 0;
const rail = (from: number, to: number) => (low: Readonly<Vec3>) =>
  isOrigin(...low) ? [{ min: [from, 0, 0] as Vec3, max: [to, 1, 1] as Vec3 }] : [];
const slopeAt = (from: number, to: number) =>
  ({
    rayShapeAt: (x: number, y: number, z: number) => (isOrigin(x, y, z) ? slab(from, to) : undefined),
  }) as unknown as RampGround;

it('stops a ray at whichever of a strut and a window rail sharing a cell it meets first', () => {
  const nearRail = withWindowBoxes((x, y, z) => (isOrigin(x, y, z) ? slab(0.7, 0.9) : false), rail(0.2, 0.3));
  expect(raycast(START, ALONG_X, 4, nearRail)?.distance).toBeCloseTo(1.2);
  const nearStrut = withWindowBoxes((x, y, z) => (isOrigin(x, y, z) ? slab(0.1, 0.2) : false), rail(0.5, 0.6));
  expect(raycast(START, ALONG_X, 4, nearStrut)).toMatchObject({ distance: expect.closeTo(1.1), block: [0, -1, 0] });
});

it('stops a ray at whichever of a slope and a window rail sharing a cell it meets first', () => {
  const cells = withWindowBoxes(
    slopeRays(() => false, slopeAt(0.1, 0.2)),
    rail(0.5, 0.6),
  );
  expect(raycast(START, ALONG_X, 4, cells)?.distance).toBeCloseTo(1.1);
  const farSlope = withWindowBoxes(
    slopeRays(() => false, slopeAt(0.8, 0.9)),
    rail(0.5, 0.6),
  );
  expect(raycast(START, ALONG_X, 4, farSlope)?.distance).toBeCloseTo(1.5);
});
