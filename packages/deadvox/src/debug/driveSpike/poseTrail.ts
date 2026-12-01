import { Quaternion, Vector3 } from 'three';
import { type CarPose, STEP_SECONDS } from './spikeWorld.ts';

/** A body's place and turn, in metres in the world. */
export interface Placement {
  readonly position: Vector3;
  readonly rotation: Quaternion;
}

export const placementOf = ({ position, rotation }: CarPose): Placement => ({
  position: new Vector3(position.x, position.y, position.z),
  rotation: new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
});

/** The vehicle frame's forward axis, +z, turned by `rotation` into the world. */
export const forwardOf = (rotation: Quaternion): Vector3 => new Vector3(0, 0, 1).applyQuaternion(rotation);

/**
 * The car's pose at the start of the last two physics steps, so a frame drawn between steps shows it part way
 * through the last one instead of jumping a whole step at a time, and the driver knows which way it rolls.
 */
export class PoseTrail {
  private before: Placement | undefined;
  private after: Placement | undefined;

  /** Records the pose a step starts from; call before each step, and `clear` when the car is put down afresh. */
  record(pose: CarPose): void {
    this.before = this.after;
    this.after = placementOf(pose);
  }

  clear(): void {
    this.before = undefined;
    this.after = undefined;
  }

  /** The pose `share` of the way, 0 to 1, from the start of the last step to `now`, where that step left the car. */
  drawn(now: CarPose, share: number): Placement {
    const end = placementOf(now);
    const { after: start } = this;
    if (!start) {
      return end;
    }
    return {
      position: start.position.clone().lerp(end.position, share),
      rotation: start.rotation.clone().slerp(end.rotation, share),
    };
  }

  /** How fast the step that ended at the last recorded pose moved the car along its own forward axis, in m/s; negative backwards. */
  forwardSpeed(): number {
    const { before, after } = this;
    if (!(before && after)) {
      return 0;
    }
    return after.position.clone().sub(before.position).dot(forwardOf(after.rotation)) / STEP_SECONDS;
  }
}
