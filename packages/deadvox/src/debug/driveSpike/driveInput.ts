/**
 * What the driver asks of the car on one physics step. The driver's controls produce it and the contact model reads
 * it; neither knows the other, so either can be swapped. Ranges are normalised so a recorded lap replays on any model.
 */
export interface DriveInput {
  /** 0 to 1. */
  readonly throttle: number;
  /** 0 to 1. */
  readonly brake: number;
  /** -1 (full left) to 1 (full right). */
  readonly steer: number;
  readonly handbrake: boolean;
  /** Drives backwards while held; throttle then sets reverse effort. */
  readonly reverse: boolean;
}

export const IDLE_INPUT: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, reverse: false };

/** A car nobody drives holds itself with the handbrake, so one left on a slope stays where it was left. */
export const PARKED_INPUT: DriveInput = { ...IDLE_INPUT, handbrake: true };

/** Whether the driver asks nothing of the car, so a car at rest may sleep and a model may hold it. */
export const isIdle = (input: DriveInput): boolean => input.throttle === 0 && input.brake === 0 && !input.handbrake;

/** Where a contact model put one wheel this step, for drawing it; indexed like `CarModel.wheels`. */
export interface WheelPose {
  readonly steerRadians: number;
  readonly spinRadians: number;
  /** How far the wheel's centre sits above its axle point, negative when it hangs below. */
  readonly suspensionMetres: number;
  /** Whether the wheel met the ground on the last step. */
  readonly inContact: boolean;
  /** The force its spring pressed the wheel onto the ground with on the last step, for a model that springs each wheel. */
  readonly loadNewtons?: number;
}
