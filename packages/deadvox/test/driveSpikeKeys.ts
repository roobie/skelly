import type { DriveKeys } from '../src/debug/driveSpike/driveControls.ts';
import { STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';

/** The drive keys with none held. */
export const NO_KEYS: DriveKeys = {
  throttle: false,
  brake: false,
  left: false,
  right: false,
  handbrake: false,
  starter: false,
};
/** Enough steps to settle any ramp the controls make. */
export const LONG_HOLD_STEPS = Math.ceil(10 / STEP_SECONDS);
