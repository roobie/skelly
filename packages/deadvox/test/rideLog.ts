import type { WheelPose } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import type { CarPose } from './vehicleBench.ts';

const DEGREES = 180 / Math.PI;

const axisOf = ({ rotation: { x, y, z, w } }: CarPose, axis: Vector3): Vector3 =>
  axis.applyQuaternion(new Quaternion(x, y, z, w));

export const forwardOf = (pose: CarPose): Vector3 => axisOf(pose, new Vector3(0, 0, 1));
export const upOf = (pose: CarPose): Vector3 => axisOf(pose, new Vector3(0, 1, 0));
export const rightOf = (pose: CarPose): Vector3 => axisOf(pose, new Vector3(-1, 0, 0));

/** What a car's body and wheels did over the steps it was shown. */
export class RideLog {
  steepestRollDegrees = 0;
  private wheelSteps = 0;
  private wheelStepsOff = 0;

  /** The share of wheel-steps in which a wheel touched nothing. */
  get wheelsOffShare(): number {
    return this.wheelSteps === 0 ? 0 : this.wheelStepsOff / this.wheelSteps;
  }

  step(pose: CarPose, wheels: readonly WheelPose[]): void {
    this.wheelSteps += wheels.length;
    this.wheelStepsOff += wheels.filter(({ inContact }) => !inContact).length;
    this.steepestRollDegrees = Math.max(this.steepestRollDegrees, slopeDegrees(rightOf(pose)));
  }
}

const slopeDegrees = (axis: Vector3): number => Math.abs(Math.asin(Math.min(1, Math.max(-1, axis.y)))) * DEGREES;
