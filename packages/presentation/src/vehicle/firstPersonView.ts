import type { SeatAim } from '@skelly/engine/session';
import { Euler, Quaternion, Vector3 } from 'three';
import type { DriveLook } from './driveLook.ts';
import { FACING_FORWARD } from './driverSeat.ts';
import type { Placement } from './poseTrail.ts';

type Vec3 = readonly [number, number, number];

/** A camera pose in metres and the game's look angles; the caller converts it to the frame the view takes. */
export interface CameraPose {
  readonly position: Vector3;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
  /** The camera stands at the seated player's own eyes, so the view must not show their head around it. */
  readonly ownEyes?: true;
}

/** A seated adult's eyes stand this far above the hips. */
const SEATED_EYE_METRES = 0.75;

/** A seated player's eye in the vehicle frame, above where their hips rest. */
export const seatedEyeOf = ([x, y, z]: Vec3): Vec3 => [x, y + SEATED_EYE_METRES, z];

/** The look that turns a camera by `rotation`, in the order the game's camera applies it. */
export const lookOf = (rotation: Quaternion): Pick<CameraPose, 'yaw' | 'pitch' | 'roll'> => {
  const { x, y, z } = new Euler().setFromQuaternion(rotation, 'YXZ');
  return { yaw: y, pitch: x, roll: z };
};

/** How a seated player's head, turned by the look, turns a camera in the vehicle frame. */
const headTurn = (look: Pick<DriveLook, 'yaw' | 'pitch'>): Quaternion =>
  FACING_FORWARD.clone().multiply(new Quaternion().setFromEuler(new Euler(look.pitch, look.yaw, 0, 'YXZ')));

/** What a player seated with their hips at `hips` aims along, in the vehicle frame: the middle of their drawn view. */
export const seatedAim = (hips: Vec3, look: Pick<DriveLook, 'yaw' | 'pitch'>): SeatAim => ({
  eye: seatedEyeOf(hips),
  direction: new Vector3(0, 0, -1).applyQuaternion(headTurn(look)).toArray(),
});

/**
 * A seated player's eye at `eye` in the vehicle frame of a car drawn at `car`, turned by the look about the car's own axes,
 * so it rolls and pitches with the car.
 */
export const firstPersonPose = (car: Placement, eye: Vec3, look: Pick<DriveLook, 'yaw' | 'pitch'>): CameraPose => {
  const rotation = car.rotation.clone().multiply(headTurn(look));
  return {
    position: new Vector3(...eye).applyQuaternion(car.rotation).add(car.position),
    ...lookOf(rotation),
    ownEyes: true,
  };
};
