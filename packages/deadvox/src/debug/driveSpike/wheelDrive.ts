import { MathUtils } from 'three';
import type { CarModel, WheelFitting } from './carModel.ts';
import { type DriveInput, isIdle } from './driveInput.ts';

const { clamp } = MathUtils;

type Wheels = Pick<CarModel, 'wheels'>;

/** What the driver asks of the drive along the nose: 1 is full ahead, -1 full astern. */
export const driveAhead = ({ throttle, reverse }: DriveInput): number => (reverse ? -throttle : throttle);

/** What the driver asks of the track on `side` (1 left, -1 right, 0 a lone middle track): the steer drives the sides apart. */
const sideEffort = (input: DriveInput, side: number): number => clamp(driveAhead(input) + side * input.steer, -1, 1);

/**
 * How hard and which way one wheel is driven, from -1 to 1, and 0 for a wheel nothing drives. A wheel in a track is
 * driven with its side. That is all of a tracked build's steering, so the driver needs no other control for it: with
 * no throttle the steer runs the tracks against each other and the build turns where it stands.
 */
export const driveEffort = (wheel: WheelFitting, input: DriveInput): number => {
  if (!wheel.driven) {
    return 0;
  }
  return wheel.trackSide === undefined ? driveAhead(input) : sideEffort(input, wheel.trackSide);
};

/** Whether the build steers by driving a track on each side at its own speed. */
export const steersByTracks = ({ wheels }: Wheels): boolean =>
  [1, -1].every((side) => wheels.some(({ driven, trackSide }) => driven && trackSide === side));

/**
 * A tracked build's two sides taken as one body, for a model that moves the body rather than its wheels: how hard it is
 * driven along its nose, and how hard it is turned to its right, each from -1 to 1.
 */
export const tracksAsBody = (input: DriveInput): { readonly ahead: number; readonly turn: number } => {
  const left = sideEffort(input, 1);
  const right = sideEffort(input, -1);
  return { ahead: (left + right) / 2, turn: (left - right) / 2 };
};

/**
 * Whether the driver asks nothing of this build, so one at rest may sleep and a model may hold it. Steering a road
 * car that stands still only turns its wheels; on a build that steers by its tracks the steer alone drives them.
 */
export const idleFor = (car: Wheels): ((input: DriveInput) => boolean) => {
  const byTracks = steersByTracks(car);
  return (input) => isIdle(input) && !(byTracks && input.steer !== 0);
};
