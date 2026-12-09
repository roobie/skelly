/**
 * What the driver asks of the car on one physics step. The driver's controls produce it and the contact model reads
 * it; neither knows the other, so either can be swapped. Ranges are normalised so a recorded lap replays on any model.
 */
import type { WheelHeading } from '@skelly/engine/vehicles';

export interface DriveInput {
  /** 0 to 1. */
  readonly throttle: number;
  /** 0 to 1. */
  readonly brake: number;
  /** -1 (full left) to 1 (full right). */
  readonly steer: number;
  readonly handbrake: boolean;
  /**
   * The gear the driver asks the box for on this step alone: reverse, neutral or a forward gear from one, as
   * `packages/engine/src/core/vehicleDriveline.ts`, `Powertrain`, numbers them. A shift is asked once, on the step its
   * key goes down, so one the box refuses is gone.
   */
  readonly shift?: number;
  /**
   * Set on the step the driver asks for the other range, high or low, and on that step alone, so a change the drive
   * refuses at speed is gone like a refused shift.
   */
  readonly changeRange?: true;
  /** Whether the starter is held, which starts a stalled engine. */
  readonly starter: boolean;
}

export const IDLE_INPUT: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, starter: false };

/** A car nobody drives holds itself with the handbrake, so one left on a slope stays where it was left. */
export const PARKED_INPUT: DriveInput = { ...IDLE_INPUT, handbrake: true };

/** A wheel turned neither way. */
export const STRAIGHT_AHEAD: WheelHeading = { sin: 0, cos: 1 };

/** Whether the driver asks nothing of the car, so a car at rest may sleep and a model may hold it. */
export const isIdle = (input: DriveInput): boolean =>
  input.throttle === 0 && input.brake === 0 && !input.handbrake && !input.starter;

/** Where a contact model put one wheel this step and how it met the ground, for drawing and sounding it; indexed like `CarModel.wheels`. */
export interface WheelPose {
  /**
   * The wheel's turn about up, positive to the left, as its sine and cosine: a contact model steers by them and the
   * drawing turns the wheel by them, so no angle is worked out between, which engines round differently.
   */
  readonly steer: WheelHeading;
  readonly spinRadians: number;
  /** How far the wheel's centre sits above its axle point, negative when it hangs below. */
  readonly suspensionMetres: number;
  /** Whether the wheel met the ground on the last step. */
  readonly inContact: boolean;
  /** The force its spring pressed the wheel onto the ground with on the last step, for a model that springs each wheel. */
  readonly loadNewtons?: number;
  /**
   * How far the tyre slipped on the ground on the last step, 0 rolling freely to 1 sliding, for a model that works out
   * its tyres' slip (`packages/engine/src/core/vehicleTyres.ts`, `tyreSlip`). A model whose wheels cannot slip, or that
   * leaves their grip to the solver, has no slip to state and leaves this out; a guess in its place would be heard as
   * a tyre the model does not have.
   */
  readonly slip?: number;
}
