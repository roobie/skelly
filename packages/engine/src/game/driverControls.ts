import { approach } from '../core/actorMotion.ts';
import type { PlayerDef } from '../core/schema.ts';
import type { DriveControlsState, DriveInput } from '../core/vehicleDriveInput.ts';
import { NEUTRAL_GEAR, REVERSE_GEAR } from '../core/vehicleDriveline.ts';
import { STEP_SECONDS, ThrottlePedal } from './throttlePedal.ts';

/** The drive keys held on one physics step. */
export interface DriveKeys {
  readonly throttle: boolean;
  readonly brake: boolean;
  readonly left: boolean;
  readonly right: boolean;
  readonly starter: boolean;
  /** The locks key, which is a tap or a hold by how many steps it is down. */
  readonly locks?: boolean;
}

export const DRIVE_KEYS = {
  throttle: 'drive.throttle',
  brake: 'drive.brake',
  left: 'drive.steer-left',
  right: 'drive.steer-right',
  starter: 'drive.starter',
  locks: 'drive.locks',
} as const satisfies Record<keyof DriveKeys, string>;

/**
 * The steps the locks key is down before it releases every lock rather than asking for the next stage.
 * @internal Exported for tests.
 */
export const LOCKS_HOLD_STEPS = Math.round(0.5 / STEP_SECONDS);

const HANDBRAKE_ACTION = 'drive.handbrake';
const THROTTLE_UP_ACTION = 'drive.throttle-up';
const THROTTLE_DOWN_ACTION = 'drive.throttle-down';
const RANGE_ACTION = 'drive.range';
const GEAR_ACTION_PREFIX = 'drive.gear.';

/** The gear a driving key asks the box for, or undefined for any other action. */
const shiftOf = (action: string): number | undefined => {
  if (action === 'drive.gear-reverse') {
    return REVERSE_GEAR;
  }
  if (action === 'drive.gear-neutral') {
    return NEUTRAL_GEAR;
  }
  return action.startsWith(GEAR_ACTION_PREFIX) ? Number(action.slice(GEAR_ACTION_PREFIX.length)) : undefined;
};

/**
 * Turns held keys into a `DriveInput` once per physics step, so the steering and pedal ramps' rates do not depend on
 * frame rate. A shift or a change of range is a key press, not a held key, so it waits here for the next step and goes
 * out with that step alone. The handbrake is a lever: each press of its key moves it, and nothing else does.
 */
export class DriveControls {
  private steer = 0;
  private asked: number | undefined;
  private rangeAsked = false;
  private locksAsked = false;
  /** Set while the locks key is down and has been neither a tap nor a hold: see `DriveControlsState.locksHeld`. */
  private locksHeld: number | undefined;
  private handbrake = false;
  private readonly pedal: ThrottlePedal;
  /** The raise key was pressed since the last reset, so its release may step the setting. */
  private raiseArmed = false;

  private readonly steering: PlayerDef['driveSteering'];

  constructor(steering: PlayerDef['driveSteering'], saved?: DriveControlsState) {
    this.steering = steering;
    this.pedal = new ThrottlePedal(saved?.pedal);
    if (saved) {
      this.steer = saved.steer;
      this.asked = saved.asked;
      this.rangeAsked = saved.rangeAsked;
      this.locksAsked = saved.locksAsked === true;
      this.locksHeld = saved.locksHeld;
      this.handbrake = saved.handbrake;
      this.raiseArmed = saved.raiseArmed;
    }
  }

  state(): DriveControlsState {
    const { steer, asked, rangeAsked, locksAsked, locksHeld, handbrake, raiseArmed } = this;
    return {
      steer,
      ...(asked === undefined ? {} : { asked }),
      rangeAsked,
      ...(locksAsked ? { locksAsked: true } : {}),
      ...(locksHeld === undefined ? {} : { locksHeld }),
      handbrake,
      raiseArmed,
      pedal: this.pedal.state(),
    };
  }

  /** Puts the lever where a build's was left, as a driver taking its wheel finds it. */
  setHandbrake(on: boolean): void {
    this.handbrake = on;
  }

  get throttleSettingPercent(): number {
    return this.pedal.settingPercent;
  }

  /** Asks the box for a gear on the next step; a later ask before that step replaces it. */
  shift(to: number): void {
    this.asked = to;
  }

  /** Asks for the other range on the next step. */
  changeRange(): void {
    this.rangeAsked = true;
  }

  /** Asks for the next stage of the locks on the next step. */
  changeLocks(): void {
    this.locksAsked = true;
  }

  /** Whether `action` is a driving key these controls take. */
  owns(action: string): boolean {
    return (
      shiftOf(action) !== undefined ||
      action === RANGE_ACTION ||
      action === HANDBRAKE_ACTION ||
      action === THROTTLE_UP_ACTION ||
      action === THROTTLE_DOWN_ACTION ||
      Object.values(DRIVE_KEYS).includes(action as (typeof DRIVE_KEYS)[keyof DriveKeys])
    );
  }

  /** Takes a driving key's press; false for any other action. */
  press(action: string): boolean {
    this.act(action);
    // The raise key acts on its release, and the other held keys are read on each step.
    return this.owns(action);
  }

  private act(action: string): void {
    const gear = shiftOf(action);
    if (gear !== undefined) {
      this.shift(gear);
    } else if (action === RANGE_ACTION) {
      this.changeRange();
    } else if (action === HANDBRAKE_ACTION) {
      this.handbrake = !this.handbrake;
    } else if (action === DRIVE_KEYS.throttle) {
      this.pedal.press();
    } else if (action === THROTTLE_DOWN_ACTION) {
      this.pedal.lower();
    } else if (action === THROTTLE_UP_ACTION) {
      this.raiseArmed = true;
    } else if (action === DRIVE_KEYS.locks) {
      this.locksHeld = 0;
    }
  }

  /**
   * Takes a driving key's release; false for any other action. The raise key steps on its release because its default
   * key, Shift, also starts debug chords: the gate cancels a Shift held into a chord, and a cancelled key sends no
   * release. It steps only after its own press, so a press the controls never took steps nothing.
   */
  release(action: string): boolean {
    if (action === THROTTLE_UP_ACTION) {
      if (this.raiseArmed) {
        this.pedal.raise();
      }
      this.raiseArmed = false;
    } else if (action === DRIVE_KEYS.locks) {
      // A release after the hold has fired asks nothing.
      if (this.locksHeld !== undefined) {
        this.changeLocks();
      }
      this.locksHeld = undefined;
    }
    return this.owns(action);
  }

  /** Counts a step of the locks key, and says whether this one makes it a hold. */
  private holdsLocks(down: boolean): boolean {
    if (this.locksHeld === undefined) {
      return false;
    }
    // A key let go with no release, as on losing focus, is neither a tap nor a hold.
    this.locksHeld = down ? this.locksHeld + 1 : undefined;
    if (this.locksHeld !== LOCKS_HOLD_STEPS) {
      return false;
    }
    this.locksHeld = undefined;
    return true;
  }

  step(keys: DriveKeys): DriveInput {
    const target = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    const outward = target !== 0 && Math.sign(target) !== -Math.sign(this.steer);
    const rate = outward ? this.steering.turnPerSimSecond : this.steering.centrePerSimSecond;
    this.steer = approach(this.steer, target, rate * STEP_SECONDS);
    const [shift, changeRange, changeLocks] = [this.asked, this.rangeAsked, this.locksAsked];
    this.asked = undefined;
    this.rangeAsked = false;
    this.locksAsked = false;
    const releaseLocks = this.holdsLocks(keys.locks === true);
    return {
      throttle: this.pedal.step(keys.throttle),
      brake: keys.brake ? 1 : 0,
      steer: this.steer,
      handbrake: this.handbrake,
      ...(shift === undefined ? {} : { shift }),
      ...(changeRange ? { changeRange: true } : {}),
      ...(changeLocks ? { changeLocks: true } : {}),
      ...(releaseLocks ? { releaseLocks: true } : {}),
      starter: keys.starter,
    };
  }

  /**
   * Centres the wheel, closes the pedal and forgets a shift, a change of range or of locks, or a raise key not yet acted
   * on, as for a car just put down or a driver who has let go. The throttle setting and the handbrake stay.
   */
  reset(): void {
    this.steer = 0;
    this.asked = undefined;
    this.rangeAsked = false;
    this.locksAsked = false;
    this.locksHeld = undefined;
    this.raiseArmed = false;
    this.pedal.reset();
  }
}
