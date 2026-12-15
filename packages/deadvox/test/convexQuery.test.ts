import {
  boxRelation,
  type ConvexSource,
  convexPiece,
  rayConvex,
  type SweepOutcome,
  sweepBox,
  type TurnedBox,
  turnedBoxBounds,
} from '@skelly/engine/internal/core/convexQuery.ts';
import type { Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';

// Every expectation below is worked out by hand from the shapes' coordinates, never read back from the code.

/** An axis-aligned cube source, its faces in the order -z, +z, -x, +x, -y, +y, each wound counter-clockwise from outside. */
const cubeSource = (min: Vec3, max: Vec3): ConvexSource => ({
  vertices: [
    [min[0], min[1], min[2]],
    [max[0], min[1], min[2]],
    [max[0], max[1], min[2]],
    [min[0], max[1], min[2]],
    [min[0], min[1], max[2]],
    [max[0], min[1], max[2]],
    [max[0], max[1], max[2]],
    [min[0], max[1], max[2]],
  ],
  faces: [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 4, 7, 3],
    [1, 2, 6, 5],
    [0, 1, 5, 4],
    [3, 7, 6, 2],
  ],
});

/** The tetrahedron on the origin and the unit points of the three axes. */
const CORNER: ConvexSource = {
  vertices: [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  faces: [
    [0, 2, 1],
    [0, 1, 3],
    [0, 3, 2],
    [1, 2, 3],
  ],
};

const UNIT = convexPiece(cubeSource([0, 0, 0], [1, 1, 1]));
const box = (centre: Vec3, half: Vec3 = [0.5, 0.5, 0.5], yaw = 0): TurnedBox => ({ centre, half, yaw });
const nearly = (expected: readonly number[]) => expected.map((value) => expect.closeTo(value, 9));
const normalOf = (outcome: SweepOutcome) => (outcome as { normal: Vec3 }).normal;
const fractionOf = (outcome: SweepOutcome) => (outcome as { fraction: number }).fraction;
const OPEN_EDGE = /open edge/;
const INWARD = /winds inward/;
const CONCAVE = /not convex/;
const FLAT = /no volume/;
const NOT_FINITE = /three finite coordinates/;
const BAD_FACE = /face without three distinct vertices/;

describe('preparing a convex piece', () => {
  it('derives outward planes, unique edge directions and bounds', () => {
    expect(UNIT.planes.map(({ normal }) => normal)).toEqual([
      [0, 0, -1],
      [0, 0, 1],
      [-1, 0, 0],
      [1, 0, 0],
      [0, -1, 0],
      [0, 1, 0],
    ]);
    expect(UNIT.planes.map(({ offset }) => offset)).toEqual([0, 1, 0, 1, 0, 1]);
    expect(UNIT.edges).toHaveLength(3);
    expect(UNIT.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 1] });
    const slope = convexPiece(CORNER);
    expect(slope.edges).toHaveLength(6);
    expect(slope.planes[3]!.normal).toEqual(nearly([1, 1, 1].map((value) => value / Math.sqrt(3))));
    expect(slope.planes[3]!.offset).toBeCloseTo(1 / Math.sqrt(3), 12);
  });

  it.each<{ flaw: string; source: ConvexSource; message: RegExp }>([
    {
      flaw: 'a missing face leaves an open edge',
      source: { ...cubeSource([0, 0, 0], [1, 1, 1]), faces: cubeSource([0, 0, 0], [1, 1, 1]).faces.slice(0, 5) },
      message: OPEN_EDGE,
    },
    {
      flaw: 'faces wound inward',
      source: { ...CORNER, faces: CORNER.faces.map((face) => [...face].reverse()) },
      message: INWARD,
    },
    {
      flaw: 'a dent makes it concave',
      source: {
        vertices: [...cubeSource([0, 0, 0], [1, 1, 1]).vertices, [0.5, 0.5, 0.5]],
        faces: [...cubeSource([0, 0, 0], [1, 1, 1]).faces.slice(0, 5), [3, 7, 8], [7, 6, 8], [6, 2, 8], [2, 3, 8]],
      },
      message: CONCAVE,
    },
    {
      flaw: 'a flat pillow has no volume',
      source: {
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [0, 1, 0],
        ],
        faces: [
          [0, 1, 2],
          [0, 2, 3],
          [1, 0, 3],
          [1, 3, 2],
        ],
      },
      message: FLAT,
    },
    {
      flaw: 'a coordinate is not a number',
      source: {
        ...CORNER,
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, Number.NaN, 0],
          [0, 0, 1],
        ],
      },
      message: NOT_FINITE,
    },
    {
      flaw: 'a coordinate is infinite',
      source: {
        ...CORNER,
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, Number.POSITIVE_INFINITY],
        ],
      },
      message: NOT_FINITE,
    },
    {
      flaw: 'a vertex has two components',
      source: {
        ...CORNER,
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [0, 0],
        ] as unknown as Vec3[],
      },
      message: NOT_FINITE,
    },
    {
      flaw: 'a face names a vertex that does not exist',
      source: {
        ...CORNER,
        faces: [
          [0, 2, 1],
          [0, 1, 3],
          [0, 3, 2],
          [1, 2, 4],
        ],
      },
      message: BAD_FACE,
    },
    {
      flaw: 'a face names a fractional vertex',
      source: {
        ...CORNER,
        faces: [
          [0, 2, 1],
          [0, 1, 3],
          [0, 3, 2],
          [1, 2, 2.5],
        ],
      },
      message: BAD_FACE,
    },
    {
      flaw: 'a face names a negative vertex',
      source: {
        ...CORNER,
        faces: [
          [0, 2, 1],
          [0, 1, 3],
          [0, 3, 2],
          [1, 2, -1],
        ],
      },
      message: BAD_FACE,
    },
  ])('refuses a piece where $flaw', ({ source, message }) => {
    expect(() => convexPiece(source)).toThrow(message);
  });
});

describe('sweeping a box against a convex piece', () => {
  it.each<{ from: string; centre: Vec3; move: Vec3; fraction: number; normal: Vec3; plane: number }>([
    { from: 'the -x side', centre: [-1.5, 0.5, 0.5], move: [2, 0, 0], fraction: 0.5, normal: [-1, 0, 0], plane: 2 },
    { from: 'the +x side', centre: [2.5, 0.5, 0.5], move: [-2, 0, 0], fraction: 0.5, normal: [1, 0, 0], plane: 3 },
    { from: 'above', centre: [0.5, 2.5, 0.5], move: [0, -3, 0], fraction: 1 / 3, normal: [0, 1, 0], plane: 5 },
    { from: 'below', centre: [0.5, -1.5, 0.5], move: [0, 4, 0], fraction: 0.25, normal: [0, -1, 0], plane: 4 },
  ])(
    'first touches a face from $from at the gap divided by the travel',
    ({ centre, move, fraction, normal, plane }) => {
      const outcome = sweepBox(box(centre), move, UNIT);
      expect(outcome).toMatchObject({ kind: 'hit', feature: { kind: 'face', plane } });
      expect(normalOf(outcome)).toEqual(nearly(normal));
      expect(fractionOf(outcome)).toBeCloseTo(fraction, 12);
    },
  );

  it('meets a box turned half a right angle with its leading corner, not its bounds', () => {
    // The diamond's tip reaches sqrt(1/2) from its centre, so a gap of 1.5 - sqrt(1/2) closes at half of 2.
    const outcome = sweepBox(box([-1.5, 0.5, 0.5], [0.5, 0.5, 0.5], Math.PI / 4), [2, 0, 0], UNIT);
    expect(outcome).toMatchObject({ kind: 'hit', feature: { kind: 'face', plane: 2 } });
    expect(fractionOf(outcome)).toBeCloseTo((1.5 - Math.SQRT1_2) / 2, 9);
  });

  it('names the box face and the outward normal when the piece has no face pointing at the box', () => {
    // The tetrahedron's +x end is a vertex; only its -x face, behind the contact, gives an axis along x.
    const outcome = sweepBox(box([2, 0, 0]), [-2, 0, 0], convexPiece(CORNER));
    expect(outcome).toMatchObject({ kind: 'hit', feature: { kind: 'box', axis: 0 } });
    expect(normalOf(outcome)).toEqual(nearly([1, 0, 0]));
    expect(fractionOf(outcome)).toBeCloseTo(0.25, 12);
  });

  it('decides an edge against an edge by the axis of their cross product', () => {
    // The box's z-directed edge closes on the tetrahedron's hypotenuse at its middle, (0.5, 0.5, 0), after half the move.
    const outcome = sweepBox(box([2, 2, 0]), [-2, -2, 0], convexPiece(CORNER));
    expect(outcome).toMatchObject({ kind: 'hit', feature: { kind: 'edge' } });
    expect(normalOf(outcome)).toEqual(nearly([Math.SQRT1_2, Math.SQRT1_2, 0]));
    expect(fractionOf(outcome)).toBeCloseTo(0.5, 12);
  });

  it('stops a box that touches and moves inward at fraction 0, and only grazes when it slides or leaves', () => {
    const resting = box([0.5, 1.5, 0.5]);
    const inward = sweepBox(resting, [0, -1, 0], UNIT);
    expect(inward).toMatchObject({ kind: 'hit', fraction: 0 });
    expect(normalOf(inward)).toEqual(nearly([0, 1, 0]));
    expect(sweepBox(resting, [3, 0, 0], UNIT)).toEqual({ kind: 'tangent' });
    expect(sweepBox(resting, [0, 1, 0], UNIT)).toEqual({ kind: 'tangent' });
    expect(sweepBox(resting, [0, 0, 0], UNIT)).toEqual({ kind: 'tangent' });
  });

  it('separates a box that passes wide, only grazes one that passes along a face, and never starts a hit inside', () => {
    expect(sweepBox(box([-1.5, 0.5, 1.6]), [3, 0, 0], UNIT)).toEqual({ kind: 'clear' });
    expect(sweepBox(box([-1.5, 0.5, 1.5]), [3, 0, 0], UNIT)).toEqual({ kind: 'tangent' });
    expect(sweepBox(box([0.9, 0.5, 0.5]), [1, 0, 0], UNIT)).toEqual({ kind: 'penetrating' });
    expect(sweepBox(box([-1.5, 0.5, 0.5]), [0.9, 0, 0], UNIT)).toEqual({ kind: 'clear' });
  });

  it('meets a piece thinner than the step in the middle of it, as an endpoint test would miss', () => {
    const sheet = convexPiece(cubeSource([0, 0, 0], [0.01, 1, 1]));
    const outcome = sweepBox(box([-1.5, 0.5, 0.5]), [4, 0, 0], sheet);
    expect(outcome).toMatchObject({ kind: 'hit', feature: { kind: 'face', plane: 2 } });
    expect(fractionOf(outcome)).toBeCloseTo(0.25, 12);
  });

  it('reports a corner met by two faces at once as the lowest face', () => {
    const outcome = sweepBox(box([-1.5, -1.5, 0.5]), [2, 2, 0], UNIT);
    expect(outcome).toMatchObject({ kind: 'hit', fraction: 0.5, feature: { kind: 'face', plane: 2 } });
    expect(normalOf(outcome)).toEqual(nearly([-1, 0, 0]));
  });

  it('slides along a sloped face that no axis of the move separates, and catches on it when the move turns inward', () => {
    // The box's lowest corner, (0.3, 0.3, 0.4), lies on the face x + y + z = 1, whose normal the first move is square to.
    const slope = convexPiece(CORNER);
    const resting = box([0.4, 0.4, 0.5], [0.1, 0.1, 0.1]);
    expect(sweepBox(resting, [0.1, -0.1, 0], slope)).toEqual({ kind: 'tangent' });
    const inward = sweepBox(resting, [0.1, -0.1, -0.05], slope);
    expect(inward).toMatchObject({ kind: 'hit', fraction: 0, feature: { kind: 'face', plane: 3 } });
    expect(normalOf(inward)).toEqual(nearly([1, 1, 1].map((value) => value / Math.sqrt(3))));
  });
});

describe('overlap of a turned box', () => {
  it.each<{ case: string; centre: Vec3; yaw: number; relation: string }>([
    {
      case: 'a diamond whose tip is inside the cube',
      centre: [-0.6, 0.5, 0.5],
      yaw: Math.PI / 4,
      relation: 'penetrating',
    },
    { case: 'a diamond clear of the cube', centre: [-0.9, 0.5, 0.5], yaw: Math.PI / 4, relation: 'separate' },
    {
      case: 'a diamond whose tip just touches the cube',
      centre: [-Math.SQRT1_2, 0.5, 0.5],
      yaw: Math.PI / 4,
      relation: 'tangent',
    },
    {
      case: 'a diamond in the corner its bounds overlap but it does not',
      centre: [-0.55, 0.5, 1.55],
      yaw: Math.PI / 4,
      relation: 'separate',
    },
    {
      case: 'a diamond whose edge reaches into that corner',
      centre: [-0.3, 0.5, 1.3],
      yaw: Math.PI / 4,
      relation: 'penetrating',
    },
    { case: 'the same box with its sides on the axes', centre: [-0.55, 0.5, 1.55], yaw: 0, relation: 'separate' },
  ])('rules $case $relation', ({ centre, yaw, relation }) => {
    expect(boxRelation(box(centre, [0.5, 0.5, 0.5], yaw), UNIT)).toBe(relation);
  });

  it('bounds a turned box by the reach of its corners', () => {
    const bounds = turnedBoxBounds(box([1, 2, 3], [0.5, 0.25, 1], Math.PI / 2));
    expect(bounds.min).toEqual(nearly([0, 1.75, 2.5]));
    expect(bounds.max).toEqual(nearly([2, 2.25, 3.5]));
  });
});

describe('clipping a ray against a convex piece', () => {
  const ray = (origin: Vec3, direction: Vec3, reach?: number) => rayConvex(origin, direction, UNIT, reach);

  it('enters through the near face and leaves through the far one', () => {
    expect(ray([-1, 0.5, 0.5], [1, 0, 0])).toEqual({ distance: 1, exit: 2, normal: [-1, 0, 0], plane: 2 });
    expect(ray([2, 0.5, 0.5], [-2, 0, 0])).toEqual({ distance: 0.5, exit: 1, normal: [1, 0, 0], plane: 3 });
  });

  it('starts inside with no entry face, and on the boundary moving in or out', () => {
    expect(ray([0.5, 0.5, 0.5], [1, 0, 0])).toEqual({ distance: 0, exit: 0.5, normal: undefined, plane: undefined });
    expect(ray([0, 0.5, 0.5], [1, 0, 0])).toMatchObject({ distance: 0, exit: 1, normal: [-1, 0, 0] });
    expect(ray([0, 0.5, 0.5], [-1, 0, 0])).toBeUndefined();
  });

  it('crosses no interior when it runs along a face, through an edge, or stops short', () => {
    expect(ray([-1, 0, 0.5], [1, 0, 0])).toBeUndefined();
    expect(ray([-1, 0, 0.5], [1, 1, 0])).toBeUndefined();
    expect(ray([-3, 0.5, 0.5], [1, 0, 0], 2)).toBeUndefined();
    expect(ray([-3, 0.5, 0.5], [1, 0, 0], 4)).toMatchObject({ distance: 3 });
  });

  it('enters an edge head on through the lowest of the faces that meet there', () => {
    expect(ray([-1, -1, 0.5], [1, 1, 0])).toMatchObject({ distance: 1, exit: 2, normal: [-1, 0, 0], plane: 2 });
  });
});
