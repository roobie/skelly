import type { BodyPose } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';

/** A body's place and turn, in metres in the world. */
export interface Placement {
  readonly position: Vector3;
  readonly rotation: Quaternion;
}

export const placementOf = ({ position, rotation }: BodyPose): Placement => ({
  position: new Vector3(position.x, position.y, position.z),
  rotation: new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
});

/** The vehicle frame's forward axis, +z, turned by `rotation` into the world. */
export const forwardOf = (rotation: Quaternion): Vector3 => new Vector3(0, 0, 1).applyQuaternion(rotation);

/**
 * The pose `share` of the way, 0 to 1, through the physics step that took a car from `from` to `pose`, so a frame drawn
 * between steps shows it part way through the step instead of jumping a whole one at a time.
 */
export const drawnAt = ({
  from,
  pose,
  share,
}: {
  readonly from: BodyPose;
  readonly pose: BodyPose;
  readonly share: number;
}): Placement => {
  const start = placementOf(from);
  const end = placementOf(pose);
  return { position: start.position.lerp(end.position, share), rotation: start.rotation.slerp(end.rotation, share) };
};
