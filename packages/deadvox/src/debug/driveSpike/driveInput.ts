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
