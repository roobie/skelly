import type { DriveKeys } from '@skelly/engine/input';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';

/** The drive keys with none held. */
export const NO_KEYS: DriveKeys = {
  throttle: false,
  brake: false,
  left: false,
  right: false,
  starter: false,
};
/** Enough steps to settle any ramp the controls make. */
export const LONG_HOLD_STEPS = Math.ceil(10 / STEP_SECONDS);

/** How fast the fixture's keys turn and centre a wheel. */
export const STEERING = { turnPerSimSecond: 2.5, centrePerSimSecond: 4 };
