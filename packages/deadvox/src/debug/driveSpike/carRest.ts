import {
  asksToStart,
  atRest,
  type CarriedVehicle,
  carriedPose,
  type DriveInput,
  type ParkedPlacement,
  type RestState,
  restStep,
  steersByTracks,
} from '@skelly/engine/vehicles';
import type { CarModel } from './carModel.ts';
import { type CarPose, STEP_SECONDS } from './spikeWorld.ts';

/**
 * Reads the spike's car as the simulation is to carry its build. The car's body is the one owner of where the build
 * is, so the build's cells and pick boxes come from the body and never from the placement it left. A car at rest is
 * handed over at the one pose it came to rest at, so its trembling changes nothing the simulation reads; the engine's
 * rule says when that is, since the solver's sleep cannot: the handbrake that holds a car nobody drives keeps its body
 * awake.
 */
export class CarRest {
  private state: RestState | undefined;
  private asked = false;
  private handbrakeOn = false;

  /** Forgets where the car rested; call when the car is put down afresh. */
  clear(): void {
    this.state = undefined;
    this.asked = false;
    this.handbrakeOn = false;
  }

  /** Hears one step's input, since a press asked on one step would be gone by the time the frame's steps are read. */
  hear(input: DriveInput, car: Pick<CarModel, 'wheels'>): void {
    this.asked ||= asksToStart(input, { handbrakeOn: this.handbrakeOn, steersByTracks: steersByTracks(car) });
    this.handbrakeOn = input.handbrake;
  }

  /** How the build parked at `parked` is carried once `steps` more steps have left its car at `pose`. */
  carried(parked: ParkedPlacement, pose: CarPose, steps: number): CarriedVehicle {
    this.state = restStep(this.state, pose, this.asked, steps);
    this.asked = false;
    return atRest(this.state, STEP_SECONDS)
      ? { pose: carriedPose(parked, this.state.at), moving: false }
      : { pose: carriedPose(parked, pose), moving: true };
  }
}
