import { approach } from '@skelly/engine/sim';
import { NEUTRAL_GEAR, REVERSE_GEAR } from '@skelly/engine/vehicles';
import type { DriveInput } from './driveInput.ts';
import { STEP_SECONDS } from './spikeWorld.ts';
import { ThrottlePedal } from './throttlePedal.ts';

/** The drive keys held on one physics step. */
export interface DriveKeys {
  readonly throttle: boolean;
  readonly brake: boolean;
  readonly left: boolean;
  readonly right: boolean;
  readonly handbrake: boolean;
  readonly starter: boolean;
}

export const DRIVE_KEYS = {
  throttle: 'debug.drive-throttle',
  brake: 'debug.drive-brake',
  left: 'debug.drive-steer-left',
  right: 'debug.drive-steer-right',
  handbrake: 'debug.drive-handbrake',
  starter: 'debug.drive-starter',
} as const satisfies Record<keyof DriveKeys, string>;

const THROTTLE_UP_ACTION = 'debug.drive-throttle-up';
const THROTTLE_DOWN_ACTION = 'debug.drive-throttle-down';
const RANGE_ACTION = 'debug.drive-range';
const GEAR_ACTION_PREFIX = 'debug.drive-gear.';

/** The gear a driving key asks the box for, or undefined for any other action. */
const shiftOf = (action: string): number | undefined => {
  if (action === 'debug.drive-gear-reverse') {
    return REVERSE_GEAR;
  }
  if (action === 'debug.drive-gear-neutral') {
    return NEUTRAL_GEAR;
  }
  return action.startsWith(GEAR_ACTION_PREFIX) ? Number(action.slice(GEAR_ACTION_PREFIX.length)) : undefined;
};

/** A key steers to full lock over a fraction of a second, so a tap makes a small correction instead of a full turn. */
const STEER_PER_SECOND = 2.5;
/** Letting go centres the wheel faster than turning it, as a self-centring wheel does. */
const CENTRE_PER_SECOND = 4;

/**
 * Turns held keys into a `DriveInput` once per physics step, so the steering and pedal ramps' rates do not depend on
 * frame rate. A shift or a change of range is a key press, not a held key, so it waits here for the next step and goes
 * out with that step alone.
 */
export class DriveControls {
  private steer = 0;
  private asked: number | undefined;
  private rangeAsked = false;
  private readonly pedal = new ThrottlePedal();
  /** A replayed lap drives the car, so the driving keys are taken and change nothing until a reset ends it. */
  private replaying = false;
  /** The raise key was pressed since the last reset, so its release may step the setting. */
  private raiseArmed = false;

  get throttleSettingPercent(): number {
    return this.pedal.settingPercent;
  }

  /** Hands the car to a replayed lap until the next reset. */
  replay(): void {
    this.replaying = true;
    this.raiseArmed = false;
  }

  /** Asks the box for a gear on the next step; a later ask before that step replaces it. */
  shift(to: number): void {
    this.asked = to;
  }

  /** Asks for the other range on the next step. */
  changeRange(): void {
    this.rangeAsked = true;
  }

  /** Whether `action` is a driving key these controls take. */
  owns(action: string): boolean {
    return (
      shiftOf(action) !== undefined ||
      action === RANGE_ACTION ||
      action === THROTTLE_UP_ACTION ||
      action === THROTTLE_DOWN_ACTION ||
      Object.values(DRIVE_KEYS).includes(action as (typeof DRIVE_KEYS)[keyof DriveKeys])
    );
  }

  /** Takes a driving key's press; false for any other action. */
  press(action: string): boolean {
    if (!this.replaying) {
      this.act(action);
    }
    // The raise key acts on its release, and the other held keys are read on each step.
    return this.owns(action);
  }

  private act(action: string): void {
    const gear = shiftOf(action);
    if (gear !== undefined) {
      this.shift(gear);
    } else if (action === RANGE_ACTION) {
      this.changeRange();
    } else if (action === DRIVE_KEYS.throttle) {
      this.pedal.press();
    } else if (action === THROTTLE_DOWN_ACTION) {
      this.pedal.lower();
    } else if (action === THROTTLE_UP_ACTION) {
      this.raiseArmed = true;
    }
  }

  /**
   * Takes a driving key's release; false for any other action. The raise key steps on its release because its default
   * key, Shift, also starts debug chords: the gate cancels a Shift held into a chord, and a cancelled key sends no
   * release. It steps only after its own press, so a press the controls ignored, as during a replay, steps nothing.
   */
  release(action: string): boolean {
    if (action === THROTTLE_UP_ACTION) {
      if (this.raiseArmed) {
        this.pedal.raise();
      }
      this.raiseArmed = false;
    }
    return this.owns(action);
  }

  step(keys: DriveKeys): DriveInput {
    const target = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    const outward = target !== 0 && Math.sign(target) !== -Math.sign(this.steer);
    const rate = outward ? STEER_PER_SECOND : CENTRE_PER_SECOND;
    this.steer = approach(this.steer, target, rate * STEP_SECONDS);
    const [shift, changeRange] = [this.asked, this.rangeAsked];
    this.asked = undefined;
    this.rangeAsked = false;
    return {
      throttle: this.pedal.step(keys.throttle),
      brake: keys.brake ? 1 : 0,
      steer: this.steer,
      handbrake: keys.handbrake,
      ...(shift === undefined ? {} : { shift }),
      ...(changeRange ? { changeRange: true } : {}),
      starter: keys.starter,
    };
  }

  /**
   * Centres the wheel, closes the pedal, forgets a shift or a change of range not yet sent and a raise key pressed, and
   * takes the driving keys back from a replay, as for a car just put down.
   */
  reset(): void {
    this.steer = 0;
    this.asked = undefined;
    this.rangeAsked = false;
    this.replaying = false;
    this.raiseArmed = false;
    this.pedal.reset();
  }
}
