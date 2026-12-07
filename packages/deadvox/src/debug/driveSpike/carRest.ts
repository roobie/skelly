import type { CarriedVehicle } from '@skelly/engine/vehicles';
import { bodyCarry } from './carDrawing.ts';
import type { ParkedPlacement } from './carModel.ts';
import { type Placement, placementOf } from './poseTrail.ts';
import { type CarPose, STEP_SECONDS } from './spikeWorld.ts';

/**
 * A car stands still once it has kept within this slack of one place and turn for `REST_SECONDS`. The solver's sleep
 * cannot say so, because the handbrake that holds a car nobody drives keeps its body awake; nor can an unchanged
 * pose, because a held car trembles on its springs for good. The slack is well under a block, the grain a standing
 * build blocks at, and wider than that trembling.
 */
const REST_SLACK_METRES = 0.02;
const REST_SLACK_RADIANS = 0.01;
const REST_SECONDS = 0.5;

/** Whether `now` is outside the slack around `rest`. For a small turn θ between two rotations, 8(1 − |a·b|) is θ². */
const strayed = (rest: Placement, now: Placement): boolean =>
  rest.position.distanceTo(now.position) > REST_SLACK_METRES ||
  8 * (1 - Math.abs(rest.rotation.dot(now.rotation))) > REST_SLACK_RADIANS ** 2;

/** The move from where a build is parked to `placement`, as the simulation carries the build. */
const poseOf = (parked: ParkedPlacement, placement: Placement): CarriedVehicle['pose'] => {
  const { elements: e } = bodyCarry(parked, placement);
  return {
    rotation: [e[0]!, e[4]!, e[8]!, e[1]!, e[5]!, e[9]!, e[2]!, e[6]!, e[10]!],
    translation: [e[12]!, e[13]!, e[14]!],
  };
};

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
    return this.rest.steps * STEP_SECONDS >= REST_SECONDS
      ? { pose: poseOf(parked, this.rest.at), moving: false }
      : { pose: poseOf(parked, now), moving: true };
  }
}
