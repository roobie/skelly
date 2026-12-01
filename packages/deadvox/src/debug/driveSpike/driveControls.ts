import type { DriveInput } from './driveInput.ts';
import { STEP_SECONDS } from './spikeWorld.ts';

/** The drive keys held on one physics step. */
export interface DriveKeys {
  readonly throttle: boolean;
  readonly brake: boolean;
  readonly left: boolean;
  readonly right: boolean;
  readonly handbrake: boolean;
}

/** A key steers to full lock over a fraction of a second, so a tap makes a small correction instead of a full turn. */
const STEER_PER_SECOND = 2.5;
/** Letting go centres the wheel faster than turning it, as a self-centring wheel does. */
const CENTRE_PER_SECOND = 4;
/** Below this forward speed the brake key selects reverse and the throttle key forward again, in m/s. */
const SELECT_SPEED = 0.5;

const toward = (from: number, to: number, by: number): number =>
  from < to ? Math.min(to, from + by) : Math.max(to, from - by);

/**
 * Turns held keys into a `DriveInput` once per physics step. Its state moves only on `step`, so the same keys on the
 * same steps give the same input whatever the frame rate, and a recorded lap replays the same.
 */
export class DriveControls {
  private steer = 0;
  private reverse = false;

  /** `forwardSpeed` is the car's speed along its own forward axis, negative while it rolls backwards. */
  step(keys: DriveKeys, forwardSpeed: number): DriveInput {
    const target = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    const outward = target !== 0 && Math.sign(target) !== -Math.sign(this.steer);
    const rate = outward ? STEER_PER_SECOND : CENTRE_PER_SECOND;
    this.steer = toward(this.steer, target, rate * STEP_SECONDS);
    if (keys.brake && !keys.throttle && forwardSpeed < SELECT_SPEED) {
      this.reverse = true;
    } else if (keys.throttle && !keys.brake && forwardSpeed > -SELECT_SPEED) {
      this.reverse = false;
    }
    const go = this.reverse ? keys.brake : keys.throttle;
    const stop = this.reverse ? keys.throttle : keys.brake;
    return {
      throttle: go ? 1 : 0,
      brake: stop ? 1 : 0,
      steer: this.steer,
      handbrake: keys.handbrake,
      reverse: this.reverse,
    };
  }

  /** Centres the wheel and selects forward, as for a car just put down. */
  reset(): void {
    this.steer = 0;
    this.reverse = false;
  }
}
