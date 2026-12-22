import type { WheelPose } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import type { CarPose } from '../src/debug/driveSpike/spikeWorld.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';

/**
 * A car counts as inverted once its up axis points this far down, and upright again once it points this far up, so a
 * car rocking on its side is not counted as flipping on every step.
 */
const FLIP_ENTER_UP = -0.5;
const FLIP_EXIT_UP = 0.5;
/** No wheel touching for this long counts as a launch; a single step's bounce does not. */
const LAUNCH_STEPS = Math.ceil(0.2 / STEP_SECONDS);
const DEGREES = 180 / Math.PI;

const axisOf = ({ rotation: { x, y, z, w } }: CarPose, axis: Vector3): Vector3 =>
  axis.applyQuaternion(new Quaternion(x, y, z, w));

export const forwardOf = (pose: CarPose): Vector3 => axisOf(pose, new Vector3(0, 0, 1));
export const upOf = (pose: CarPose): Vector3 => axisOf(pose, new Vector3(0, 1, 0));
export const rightOf = (pose: CarPose): Vector3 => axisOf(pose, new Vector3(-1, 0, 0));

/** The steer that turns the car's nose towards the ground point `[x, z]`, the way a player holds a line by eye. */
export const steerTowards = (pose: CarPose, [x, z]: readonly [number, number], gain: number): number => {
  const forward = forwardOf(pose);
  const toward = new Vector3(x - pose.position.x, 0, z - pose.position.z).normalize();
  // Positive steer turns towards the car's right, which is forward × up.
  const right = forward
    .clone()
    .cross(new Vector3(0, 1, 0))
    .setY(0)
    .normalize();
  const angle = Math.atan2(toward.dot(right), toward.dot(forward.setY(0).normalize()));
  return Math.min(1, Math.max(-1, gain * angle));
};

/** What a car's body and wheels did over the steps it was shown. */
export class RideLog {
  flips = 0;
  invertedSteps = 0;
  launches = 0;
  longestAirSteps = 0;
  steepestPitchDegrees = 0;
  steepestRollDegrees = 0;
  private inverted = false;
  private airborne = 0;
  private wheelSteps = 0;
  private wheelStepsOff = 0;

  /** The share of wheel-steps in which a wheel touched nothing. */
  get wheelsOffShare(): number {
    return this.wheelSteps === 0 ? 0 : this.wheelStepsOff / this.wheelSteps;
  }

  step(pose: CarPose, wheels: readonly WheelPose[]): void {
    const up = upOf(pose).y;
    if (this.inverted ? up > FLIP_EXIT_UP : up < FLIP_ENTER_UP) {
      this.inverted = !this.inverted;
      this.flips += this.inverted ? 1 : 0;
    }
    this.invertedSteps += this.inverted ? 1 : 0;
    const touching = wheels.filter(({ inContact }) => inContact).length;
    this.wheelSteps += wheels.length;
    this.wheelStepsOff += wheels.length - touching;
    this.airborne = touching > 0 ? 0 : this.airborne + 1;
    this.longestAirSteps = Math.max(this.longestAirSteps, this.airborne);
    this.launches += this.airborne === LAUNCH_STEPS ? 1 : 0;
    this.steepestPitchDegrees = Math.max(this.steepestPitchDegrees, slopeDegrees(forwardOf(pose)));
    this.steepestRollDegrees = Math.max(this.steepestRollDegrees, slopeDegrees(rightOf(pose)));
  }
}

const slopeDegrees = (axis: Vector3): number => Math.abs(Math.asin(Math.min(1, Math.max(-1, axis.y)))) * DEGREES;
