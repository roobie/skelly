/**
 * The view out through an observation instrument: where the camera stands and turns on the car as drawn, and how the
 * instrument's field is framed on the screen.
 */

import type { Instrument } from '@skelly/engine/session';
import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { type CameraPose, lookOf } from './firstPersonView.ts';
import type { Placement } from './poseTrail.ts';

/** The camera at an instrument's outside aperture on a car drawn at `car`, so it pitches and rolls with the car. */
export const instrumentPose = (
  car: Placement,
  { centre, direction, up }: Pick<Instrument, 'centre' | 'direction' | 'up'>,
): CameraPose => {
  const ahead = new Vector3(...direction);
  const top = new Vector3(...up);
  // A camera looks along its own -z with +y up.
  const mounted = new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(new Vector3().crossVectors(ahead, top), top, ahead.clone().negate()),
  );
  return {
    position: new Vector3(...centre).applyQuaternion(car.rotation).add(car.position),
    ...lookOf(car.rotation.clone().multiply(mounted)),
  };
};

/** The most of the screen's width or height the picture takes; the rest is the instrument's dark surround. */
const PICTURE_SHARE = 0.9;

export interface InstrumentFrame {
  /** The picture's width and height as shares of the screen's. */
  readonly width: number;
  readonly height: number;
  /** The camera's vertical field over the whole screen, which puts the instrument's own field on the picture. */
  readonly cameraFovDegrees: number;
}

/**
 * The largest picture of the field's own proportions that a screen of `aspect` (width over height) holds, and the camera
 * that draws it undistorted: what falls outside the picture is drawn too, and covered.
 */
export const instrumentFrame = (field: Instrument['field'], aspect: number): InstrumentFrame => {
  const halfTan = (degrees: number): number => Math.tan(MathUtils.degToRad(degrees) / 2);
  const tall = halfTan(field.verticalDegrees);
  // The picture's height over its width, in the screen's own shares.
  const proportion = (tall / halfTan(field.horizontalDegrees)) * aspect;
  const width = Math.min(PICTURE_SHARE, PICTURE_SHARE / proportion);
  const height = width * proportion;
  return { width, height, cameraFovDegrees: 2 * MathUtils.radToDeg(Math.atan(tall / height)) };
};
