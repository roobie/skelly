import { finite, type InferOutput, number, optional, pipe, strictObject, tuple } from 'valibot';
import type { Vec3 } from '../coords.ts';
import { Positive } from './primitives.ts';
import { ShapeBoxes } from './shapeBoxes.ts';

const FiniteBlocks = pipe(number(), finite());
const FiniteDegrees = pipe(number(), finite());

/**
 * Where a piece takes a power cable plug, so the player can aim at the socket on the piece's model. As a housing slot
 * anchor does (`packages/engine/src/core/schema/furniture.ts`, `FurnitureSchema`, `slotAnchors`), the position is in
 * blocks from the origin cell's centre in the piece's own axes, and the pick box is centred on it. The pick box stays
 * axis-aligned in the piece's axes; the orientation, in degrees about the piece's X, then Y, then Z axis, turns the
 * socket's outward direction, which is the piece's +Z axis turned by it. The socket shape is more of the piece's own
 * drawn boxes, in its cell coordinates like `shape`.
 */
export const PowerSocketSchema = strictObject({
  position: tuple([FiniteBlocks, FiniteBlocks, FiniteBlocks]),
  orientationDegrees: optional(tuple([FiniteDegrees, FiniteDegrees, FiniteDegrees])),
  pickSize: tuple([Positive, Positive, Positive]),
  shape: optional(ShapeBoxes),
});

export type PowerSocketDef = InferOutput<typeof PowerSocketSchema>;

/** A socket's pick box corners, lower then upper, in the piece's cell coordinates. */
export const socketCorners = ({ position, pickSize }: PowerSocketDef): [Vec3, Vec3] => [
  position.map((value, axis) => value + 0.5 - pickSize[axis]! / 2) as Vec3,
  position.map((value, axis) => value + 0.5 + pickSize[axis]! / 2) as Vec3,
];

/**
 * The piece's axis a socket's plug leaves along: the dominant axis of the piece's +Z turned by the socket's
 * orientation, as an axis index and a sign. An equal pair takes the lower axis.
 */
export const socketOutward = ({
  orientationDegrees = [0, 0, 0],
}: PowerSocketDef): { axis: 0 | 1 | 2; sign: 1 | -1 } => {
  const [x, y, z] = orientationDegrees.map((degrees) => (degrees * Math.PI) / 180) as [number, number, number];
  // Fixed-axis turns about X, then Y, then Z, applied to +Z.
  const afterX: Vec3 = [0, -Math.sin(x), Math.cos(x)];
  const afterY: Vec3 = [
    Math.cos(y) * afterX[0] + Math.sin(y) * afterX[2],
    afterX[1],
    -Math.sin(y) * afterX[0] + Math.cos(y) * afterX[2],
  ];
  const turned: Vec3 = [
    Math.cos(z) * afterY[0] - Math.sin(z) * afterY[1],
    Math.sin(z) * afterY[0] + Math.cos(z) * afterY[1],
    afterY[2],
  ];
  const magnitudes = turned.map((value) => Math.round(Math.abs(value) * 1e9));
  const axis = magnitudes.indexOf(Math.max(...magnitudes)) as 0 | 1 | 2;
  return { axis, sign: turned[axis]! < 0 ? -1 : 1 };
};
