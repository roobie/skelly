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
