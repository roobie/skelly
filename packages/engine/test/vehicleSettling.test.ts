import { describe, expect, it } from 'vitest';
import { boxSource, type ConvexSource, convexPiece, piecesOverlap, transformSource } from '../src/core/convexQuery.ts';
import type { Vec3 } from '../src/core/coords.ts';
import { posedParts } from '../src/core/vehicleLie.ts';
import { otherBuildIn } from '../src/core/vehicleSettling.ts';

/** A cube two metres across, turned so that none of its axes lies near a world axis. */
const [a, b, c] = [
  [1 / Math.sqrt(3), Math.sqrt(2 / 3), 0],
  [1 / Math.sqrt(3), -1 / Math.sqrt(6), 1 / Math.sqrt(2)],
  [1 / Math.sqrt(3), -1 / Math.sqrt(6), -1 / Math.sqrt(2)],
] as const;
const cube = convexPiece(
  transformSource(
    boxSource({ min: [-1, -1, -1], max: [1, 1, 1] }),
    ([u, v, w]) => [0, 1, 2].map((axis) => u * a[axis]! + v * b[axis]! + w * c[axis]!) as Vec3,
  ),
);

/** Thinner along x than a build may be in another, and thicker than that along every face and edge of its own. */
const tetrahedron: ConvexSource = {
  vertices: [
    [-0.012, 0.1, 0],
    [-0.012, -0.1, 0],
    [0.012, 0, 0.1],
    [0.012, 0, -0.1],
  ],
  faces: [
    [0, 1, 2],
    [0, 3, 1],
    [0, 2, 3],
    [1, 3, 2],
  ],
};

describe('another build in a part', () => {
  it('is found although the box around the part is too thin to be in it', () => {
    const parts = posedParts([tetrahedron], { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] });
    const around = {
      otherBuildOverlaps: (piece: typeof cube, _except: number, margin: number) => piecesOverlap(piece, cube, margin),
    };
    expect(otherBuildIn(parts, around, 1)).toBe(true);
  });
});
