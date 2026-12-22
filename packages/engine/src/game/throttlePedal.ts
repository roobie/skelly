import { approach } from '../core/actorMotion.ts';
import { PHYSICS_RATE } from './session.ts';

/** One physics step, which the pedal's and the wheel's ramps are counted in so they do not depend on frame rate. */
export const STEP_SECONDS = 1 / PHYSICS_RATE;

/**
 * The throttle setting is whole percent, so its steps land on round numbers the readout shows exactly.
 * @internal Exported for tests.
 */
export const SETTING_MIN_PERCENT = 20;
/** @internal Exported for tests. */
export const SETTING_MAX_PERCENT = 100;
/** @internal Exported for tests. */
export const SETTING_STEP_PERCENT = 10;
/** The pedal opens over a fraction of a second, so pressing the throttle key does not jolt the driveline. */
const OPEN_PER_SECOND = 2;
/** A released pedal springs shut faster than a foot opens it. */
const CLOSE_PER_SECOND = 4;
/**
 * The most steps from one throttle press to the next that still make a double press. It counts steps of the fixed
 * physics clock, so the window does not stretch or shrink with the frame rate.
 * @internal Exported for tests.
 */
export const DOUBLE_PRESS_STEPS = Math.round(0.3 / STEP_SECONDS);

/** The whole of a `ThrottlePedal`'s state between two steps, as plain data. */
export interface ThrottlePedalState {
  readonly percent: number;
  readonly applied: number;
  readonly full: boolean;
  /** Presses no step has counted yet. */
  readonly presses: number;
  /** Steps since the last throttle press; absent before the first. */
  readonly sinceLastPress?: number;
}

/**
 * The throttle key as a pedal: holding the key eases the pedal open to the setting, and a second press soon after the
 * last opens it fully until the key is let go. The setting is a hand throttle, so it outlives a release and a reset.
 */
export class ThrottlePedal {
  private percent = SETTING_MAX_PERCENT;
  private applied = 0;
  private full = false;
  private presses = 0;
  /** Steps since the last throttle press; undefined before the first. */
  private sinceLastPress: number | undefined;

  constructor(saved?: ThrottlePedalState) {
    if (saved) {
      this.percent = saved.percent;
      this.applied = saved.applied;
      this.full = saved.full;
      this.presses = saved.presses;
      this.sinceLastPress = saved.sinceLastPress;
    }
  }

  state(): ThrottlePedalState {
    const { percent, applied, full, presses, sinceLastPress } = this;
    return { percent, applied, full, presses, ...(sinceLastPress === undefined ? {} : { sinceLastPress }) };
  }

  get settingPercent(): number {
    return this.percent;
  }

  raise(): void {
    this.percent = Math.min(SETTING_MAX_PERCENT, this.percent + SETTING_STEP_PERCENT);
  }

  lower(): void {
    this.percent = Math.max(SETTING_MIN_PERCENT, this.percent - SETTING_STEP_PERCENT);
  }

  /** Counts a throttle key press; the next step tells it from a double press by the steps since the last one. */
  press(): void {
    this.presses += 1;
  }

  /** The pedal's opening on this step, with the throttle key `held` or not. */
  step(held: boolean): number {
    for (; this.presses > 0; this.presses -= 1) {
      if (this.sinceLastPress !== undefined && this.sinceLastPress <= DOUBLE_PRESS_STEPS) {
        this.full = true;
      }
      this.sinceLastPress = 0;
    }
    this.full &&= held;
    const target = held ? this.heldOpening() : 0;
    const rate = target > this.applied ? OPEN_PER_SECOND : CLOSE_PER_SECOND;
    this.applied = approach(this.applied, target, rate * STEP_SECONDS);
    if (this.sinceLastPress !== undefined) {
      this.sinceLastPress += 1;
    }
    return this.applied;
  }

  private heldOpening(): number {
    return this.full ? 1 : this.percent / 100;
  }

  /** Closes the pedal and forgets its presses, keeping the setting. */
  reset(): void {
    this.applied = 0;
    this.full = false;
    this.presses = 0;
    this.sinceLastPress = undefined;
  }
}
