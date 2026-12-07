import type { DriveInput } from './driveInput.ts';
import { STEP_SECONDS } from './spikeWorld.ts';

/** The drive keys held on one physics step. */
export interface DriveKeys {
  readonly throttle: boolean;
  readonly brake: boolean;
  readonly left: boolean;
  readonly right: boolean;
  readonly handbrake: boolean;
  readonly starter: boolean;
}

/** A key steers to full lock over a fraction of a second, so a tap makes a small correction instead of a full turn. */
const STEER_PER_SECOND = 2.5;
/** Letting go centres the wheel faster than turning it, as a self-centring wheel does. */
const CENTRE_PER_SECOND = 4;

const toward = (from: number, to: number, by: number): number =>
  from < to ? Math.min(to, from + by) : Math.max(to, from - by);

/**
 * Turns held keys into a `DriveInput` once per physics step, so the steering ramp's rate does not depend on frame rate.
 * A shift or a change of range is a key press, not a held key, so it waits here for the next step and goes out with
 * that step alone.
 */
export class DriveControls {
  private steer = 0;
  private asked: number | undefined;
  private rangeAsked = false;

  /** Asks the box for a gear on the next step; a later ask before that step replaces it. */
  shift(to: number): void {
    this.asked = to;
  }

  /** Asks for the other range on the next step. */
  changeRange(): void {
    this.rangeAsked = true;
  }

  step(keys: DriveKeys): DriveInput {
    const target = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    const outward = target !== 0 && Math.sign(target) !== -Math.sign(this.steer);
    const rate = outward ? STEER_PER_SECOND : CENTRE_PER_SECOND;
    this.steer = toward(this.steer, target, rate * STEP_SECONDS);
    const [shift, changeRange] = [this.asked, this.rangeAsked];
    this.asked = undefined;
    this.rangeAsked = false;
    return {
      throttle: keys.throttle ? 1 : 0,
      brake: keys.brake ? 1 : 0,
      steer: this.steer,
      handbrake: keys.handbrake,
      ...(shift === undefined ? {} : { shift }),
      ...(changeRange ? { changeRange: true } : {}),
      starter: keys.starter,
    };
  }

  /** Centres the wheel and forgets a shift or a change of range not yet sent, as for a car just put down. */
  reset(): void {
    this.steer = 0;
    this.asked = undefined;
    this.rangeAsked = false;
  }
}
