import { type CarriedVehicle, composePoses, invertPose, type RigidPose } from '@skelly/engine/vehicles';
import type { ParkedPlacement } from './carModel.ts';
import { sinCosOf } from './exactTrig.ts';
import { type Placement, placementOf } from './poseTrail.ts';
import { type CarPose, STEP_SECONDS } from './spikeWorld.ts';

/**
 * A car stands still once it has kept within this slack of one place and turn for `REST_STEPS`. The solver's sleep
 * cannot say so, because the handbrake that holds a car nobody drives keeps its body awake; nor can an unchanged
 * pose, because a held car trembles on its springs for good. The slack is well under a block, the grain a standing
 * build blocks at, and wider than that trembling.
 */
const REST_SLACK_METRES = 0.02;
const REST_SLACK_RADIANS = 0.01;
const REST_STEPS = Math.round(0.5 / STEP_SECONDS);

/** Whether `now` is outside the slack around `rest`. For a small turn θ between two rotations, 8(1 − |a·b|) is θ². */
const strayed = (rest: Placement, now: Placement): boolean =>
  rest.position.distanceTo(now.position) > REST_SLACK_METRES ||
  8 * (1 - Math.abs(rest.rotation.dot(now.rotation))) > REST_SLACK_RADIANS ** 2;

/**
 * The simulation claims cells and picks by these poses, so they are built from arithmetic every engine rounds alike
 * and never from the drawing's trigonometry; see `docs/decisions/0008-deterministic-world.md`, "Decision".
 */
const parkedPose = ({ position, yaw }: ParkedPlacement): RigidPose => {
  const { sin, cos } = sinCosOf(yaw);
  return { rotation: [cos, 0, sin, 0, 1, 0, -sin, 0, cos], translation: position };
};

const bodyPose = ({ position, rotation: { x, y, z, w } }: Placement): RigidPose => ({
  rotation: [
    1 - 2 * (y * y + z * z),
    2 * (x * y - z * w),
    2 * (x * z + y * w),
    2 * (x * y + z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z - x * w),
    2 * (x * z - y * w),
    2 * (y * z + x * w),
    1 - 2 * (x * x + y * y),
  ],
  translation: [position.x, position.y, position.z],
});

/** The move from where a build is parked to `placement`, as the simulation carries the build. */
const poseOf = (parked: ParkedPlacement, placement: Placement): RigidPose =>
  composePoses(bodyPose(placement), invertPose(parkedPose(parked)));

/**
 * Reads the spike's car as the simulation is to carry its build. The car's body is the one owner of where the build
 * is, so the build's cells and pick boxes come from the body and never from the placement it left. A car that stands
 * still is handed over at the one pose it came to rest at, so its trembling changes nothing the simulation reads.
 */
export class CarRest {
  /** Where the car last strayed to, and how many steps it has kept within the slack around it since. */
  private rest: { readonly at: Placement; steps: number } | undefined;

  /** Forgets where the car rested; call when the car is put down afresh. */
  clear(): void {
    this.rest = undefined;
  }

  /** How the build parked at `parked` is carried once `steps` more steps have left its car at `pose`. */
  carried(parked: ParkedPlacement, pose: CarPose, steps: number): CarriedVehicle {
    const now = placementOf(pose);
    if (!this.rest || strayed(this.rest.at, now)) {
      this.rest = { at: now, steps: 0 };
    } else {
      this.rest.steps += steps;
    }
    return this.rest.steps >= REST_STEPS
      ? { pose: poseOf(parked, this.rest.at), moving: false }
      : { pose: poseOf(parked, now), moving: true };
  }
}
