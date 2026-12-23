import { sinCosOf } from '@skelly/engine/math';
import type { CarModel } from '@skelly/engine/vehicles';
import {
  asksToStart,
  atRest,
  type BodyPose,
  type CarriedVehicle,
  carriedPose,
  type DriveInput,
  type ParkedPlacement,
  type RestState,
  type RigidPose,
  restStep,
  steersByTracks,
} from '@skelly/engine/vehicles';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { STEP_SECONDS } from '../../vehicleMotion/contactModel.ts';
import { PARKED_INPUT } from './driveInput.ts';
import type { CarPose } from './spikeWorld.ts';

/** Where the car of the build parked at `parked` has its body when the build is carried by `carry`. */
export const bodyCarriedBy = (
  { position, yaw }: ParkedPlacement,
  { rotation: r, translation: t }: RigidPose,
): BodyPose => {
  const move = new Matrix4().set(r[0], r[1], r[2], t[0], r[3], r[4], r[5], t[1], r[6], r[7], r[8], t[2], 0, 0, 0, 1);
  const { x, y, z } = new Vector3(...position).applyMatrix4(move);
  const { sin, cos } = sinCosOf(yaw / 2);
  const turn = new Quaternion().setFromRotationMatrix(move).multiply(new Quaternion(0, sin, 0, cos));
  return { position: { x, y, z }, rotation: { x: turn.x, y: turn.y, z: turn.z, w: turn.w } };
};

/**
 * Reads the spike's car as the simulation is to carry its build. The car's body is the one owner of where the build
 * is, so the build's cells and pick boxes come from the body and never from the placement it left. A car at rest is
 * handed over at the one pose it came to rest at, so its trembling changes nothing the simulation reads; the engine's
 * rule says when that is, since the solver's sleep cannot: the handbrake that holds a car nobody drives keeps its body
 * awake.
 */
export class CarRest {
  private state: RestState | undefined;
  /** The car's pose on the step it came to rest, while it stays at rest. */
  private parkedAt: CarPose | undefined;
  private handbrakeOn = false;
  /** The build's pose the car was put down at, handed over as it is until the car is asked to start or strays. */
  private kept: RigidPose | undefined;

  /** Forgets where the car rested; call when the car is put down afresh. */
  clear(): void {
    this.state = undefined;
    this.parkedAt = undefined;
    this.handbrakeOn = false;
    this.kept = undefined;
  }

  /**
   * Keeps the build at `pose`, which the car was just put down at: reading it back off the body would round it, and
   * would call the car moving until it had rested again.
   */
  keep(pose: RigidPose): void {
    this.kept = pose;
  }

  /**
   * Takes one physics step: what the driver asked on it, and the pose it left `car` at. Returns whether the driver
   * asked the car to start. The hold on a car nobody drives is not the driver's, so neither it nor its release is.
   */
  step(input: DriveInput, car: Pick<CarModel, 'wheels'>, pose: CarPose): boolean {
    const driven = input !== PARKED_INPUT;
    const asked = driven && asksToStart(input, { handbrakeOn: this.handbrakeOn, steersByTracks: steersByTracks(car) });
    if (driven) {
      this.handbrakeOn = input.handbrake;
    }
    const next = restStep(this.state, pose, asked);
    if (asked || (this.state && next.steps === 0)) {
      this.kept = undefined;
    }
    this.state = next;
    this.parkedAt = atRest(this.state, STEP_SECONDS) ? (this.parkedAt ?? pose) : undefined;
    return asked;
  }

  /** How the build parked at `parked` is carried with its car at `pose`. */
  carried(parked: ParkedPlacement, pose: CarPose): CarriedVehicle {
    if (this.kept) {
      return { pose: this.kept, moving: false };
    }
    return this.parkedAt
      ? { pose: carriedPose(parked, this.parkedAt), moving: false }
      : { pose: carriedPose(parked, pose), moving: true };
  }
}
