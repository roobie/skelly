import { FAR_GROUND_ELEVATION, halfDiagonalFovOf } from '../src/debug/driveSpike/viewArc.ts';

/*
 * What the drive spike's free look can see, for the tests of the shapes that must mesh it. Positions are in chunk
 * columns, with the view's column spanning [0, 1) on both axes, so the column holding a point is its floor. A bearing
 * is `Math.atan2(x, z)`.
 */

const VERTICAL_FOV_DEGREES = 75;
const ASPECT = 16 / 9;
export const FIELD = halfDiagonalFovOf(VERTICAL_FOV_DEGREES, ASPECT);
/** The eye anywhere in the view's column: its corners and middle. */
export const EYES: readonly (readonly [number, number])[] = [
  [0.01, 0.01],
  [0.99, 0.01],
  [0.01, 0.99],
  [0.99, 0.99],
  [0.5, 0.5],
];

export const samples = (from: number, to: number, count: number): number[] =>
  Array.from({ length: count }, (_, index) => from + ((to - from) * index) / (count - 1));

const TAN_HALF_VERTICAL = Math.tan((VERTICAL_FOV_DEGREES * Math.PI) / 360);
const TAN_HALF_HORIZONTAL = TAN_HALF_VERTICAL * ASPECT;

/**
 * Bearings, from the look's own, of rays across the screen of a camera at `pitch` and `roll` that may meet ground past
 * the near circle: only rays near level do.
 */
const farGroundBearings = (pitch: number, roll: number): number[] =>
  samples(-TAN_HALF_HORIZONTAL, TAN_HALF_HORIZONTAL, 7).flatMap((u) =>
    samples(-TAN_HALF_VERTICAL, TAN_HALF_VERTICAL, 7).flatMap((v) => {
      // The ray in the camera's frame (right, up, forward), rolled, then pitched.
      const right = u * Math.cos(roll) - v * Math.sin(roll);
      const lifted = u * Math.sin(roll) + v * Math.cos(roll);
      const up = lifted * Math.cos(pitch) + Math.sin(pitch);
      const forward = Math.cos(pitch) - lifted * Math.sin(pitch);
      const level = Math.abs(Math.atan2(up, Math.hypot(right, forward))) <= FAR_GROUND_ELEVATION;
      return level ? [Math.atan2(right, forward)] : [];
    }),
  );

/** Bearings, from the look's own, of the rays that may meet ground past the near circle at any pitch and roll. */
export const SIGHT_RAYS = samples(-1.4, 1.4, 9).flatMap((pitch) =>
  [-0.4, 0, 0.4].flatMap((roll) => farGroundBearings(pitch, roll)),
);
