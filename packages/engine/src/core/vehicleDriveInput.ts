/**
 * What the driver asks of the car on one physics step. The driver's controls produce it and a contact model reads it;
 * neither knows the other, so either can be swapped. Ranges are normalised so a recorded drive replays on any model.
 */
import type { WheelHeading } from './vehicleSteering.ts';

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
  /** Set on the step the driver asks for the next stage of the locks, and on that step alone, like `changeRange`. */
  readonly changeLocks?: true;
  /** Set on the step the driver asks for every lock to be released, and on that step alone. */
  readonly releaseLocks?: true;
  /** Whether the starter is held, which starts a stopped engine or stops a running one. */
  readonly starter: boolean;
}

export const IDLE_INPUT: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, starter: false };

/** The whole state of `packages/engine/src/game/throttlePedal.ts`, `ThrottlePedal`, between two steps, as plain data. */
export interface ThrottlePedalState {
  readonly percent: number;
  readonly applied: number;
  readonly full: boolean;
  /** Presses no step has counted yet. */
  readonly presses: number;
  /** Steps since the last throttle press; absent before the first. */
  readonly sinceLastPress?: number;
}

/** The whole state of `packages/engine/src/game/driverControls.ts`, `DriveControls`, between two steps, as plain data: what a save holds of them. */
export interface DriveControlsState {
  readonly steer: number;
  /** A gear asked for and not yet passed to a step. */
  readonly asked?: number;
  readonly rangeAsked: boolean;
  /** The next stage of the locks asked for and not yet passed to a step. */
  readonly locksAsked?: true;
  /** Steps the locks key has been down, while it is neither a tap nor a hold yet. */
  readonly locksHeld?: number;
  readonly handbrake: boolean;
  readonly raiseArmed: boolean;
  readonly pedal: ThrottlePedalState;
}

/** A wheel turned neither way. */
export const STRAIGHT_AHEAD: WheelHeading = { sin: 0, cos: 1 };

/** Where a contact model put one wheel this step and how it met the ground, for drawing and sounding it; indexed like the wheels it was given. */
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
