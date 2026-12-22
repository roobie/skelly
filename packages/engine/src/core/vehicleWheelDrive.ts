import { clamp } from './boneMath.ts';
import type { DriveInput } from './vehicleDriveInput.ts';
import type { DriveDemand, DriveReading, Powertrain } from './vehicleDriveline.ts';

/** What the drive needs to know of one wheel to say how hard it is driven. */
interface DemandWheel {
  /** The leg of the build's drive plan that drives it, or none when nothing does. */
  readonly leg: number | undefined;
  /** For a wheel in a track, the side of the build its track runs on: 1 left, -1 right, 0 in the middle. */
  readonly trackSide?: -1 | 0 | 1;
}

interface Wheels {
  readonly wheels: readonly DemandWheel[];
}

/** What the driver asks of the drive along the nose: 1 is full ahead, -1 full astern, as the box is `astern` or not. */
const driveAhead = ({ throttle }: DriveInput, astern: boolean): number => (astern ? -throttle : throttle);

/** What the driver asks of the track on `side` (1 left, -1 right, 0 a lone middle track): the steer drives the sides apart. */
const sideEffort = (input: DriveInput, astern: boolean, side: number): number =>
  clamp(driveAhead(input, astern) + side * input.steer, -1, 1);

/**
 * How hard and which way one wheel is driven, from -1 to 1, and 0 for a wheel nothing drives. A wheel in a track is
 * driven with its side. That is all of a tracked build's steering, so the driver needs no other control for it: with
 * no throttle the steer runs the tracks against each other and the build turns where it stands.
 */
export const driveEffort = (wheel: DemandWheel, input: DriveInput, astern: boolean): number => {
  if (wheel.leg === undefined) {
    return 0;
  }
  return wheel.trackSide === undefined ? driveAhead(input, astern) : sideEffort(input, astern, wheel.trackSide);
};

/**
 * What the driver asks of the build's powertrain: the pedal, as far down as the hardest-driven wheel asks, and each
 * wheel's share of it. A share is signed along the gear's own direction, since the powertrain drives astern in reverse
 * and the share only says which way a wheel runs against it, as the sides of a track do to turn the build. `astern` is
 * whether the box is in reverse (`packages/engine/src/core/vehicleDriveline.ts`, `Powertrain`).
 */
export const driveRequest = (
  { wheels }: Wheels,
  input: DriveInput,
  astern: boolean,
): { readonly demand: DriveDemand; readonly weights: readonly number[] } => {
  const efforts = wheels.map((wheel) => driveEffort(wheel, input, astern));
  const pedal = Math.max(...efforts.map(Math.abs));
  const direction = astern ? -1 : 1;
  return {
    demand: { throttle: pedal, starter: input.starter },
    weights: efforts.map((effort) => (pedal > 0 ? (effort / pedal) * direction : 0)),
  };
};

/**
 * Gives the powertrain what a held or sleeping body must not lose: a gear and the other range, which are asked for on
 * one step alone, and a starter let go. A model calls it on every step, before anything such a body skips. `speeds`
 * gives each wheel's speed as the powertrain's step takes it, and is asked only when there is something to pass on.
 */
export const passCommands = (
  powertrain: Powertrain | undefined,
  { shift, changeRange, starter }: DriveInput,
  speeds: () => readonly number[],
): void => {
  if (!starter) {
    powertrain?.releaseStarter();
  }
  if (shift !== undefined) {
    powertrain?.shift(shift, speeds());
  }
  if (changeRange) {
    powertrain?.changeRange(speeds());
  }
};

/**
 * A model's last reading with the gear and the range the drive is in now: a model does not step the powertrain of a
 * build it holds still or lets sleep, which is when a driver changes range. A stopped engine reads as stopped even
 * before the first step, so it is not taken for one running.
 */
export const readingNow = (
  powertrain: Powertrain | undefined,
  last: DriveReading | undefined,
): DriveReading | undefined => {
  if (!powertrain) {
    return last;
  }
  if (last) {
    return { ...last, ...powertrain.selected };
  }
  return powertrain.stopped ? { ...powertrain.selected, revs: 0, stopped: true, torques: [] } : undefined;
};

/** Whether the build steers by driving a track on each side at its own speed. */
export const steersByTracks = ({ wheels }: Wheels): boolean =>
  [1, -1].every((side) => wheels.some(({ leg, trackSide }) => leg !== undefined && trackSide === side));

/**
 * A tracked build's two sides taken as one body, for a model that moves the body rather than its wheels: how hard it is
 * driven along its nose, and how hard it is turned to its right, each from -1 to 1.
 */
export const tracksAsBody = (input: DriveInput, astern: boolean): { readonly ahead: number; readonly turn: number } => {
  const left = sideEffort(input, astern, 1);
  const right = sideEffort(input, astern, -1);
  return { ahead: (left + right) / 2, turn: (left - right) / 2 };
};

/**
 * When a contact model may hold a standing build or let its body sleep: with no pedal, handbrake or starter at work.
 * A shift or a change of range does not count, as `passCommands` takes those on a held or sleeping body too. Steering
 * a road car that stands still only turns its wheels; on a build that steers by its tracks the steer alone drives them.
 */
export const idleFor = (car: Wheels): ((input: DriveInput) => boolean) => {
  const byTracks = steersByTracks(car);
  return ({ throttle, brake, steer, handbrake, starter }) =>
    throttle === 0 && brake === 0 && !handbrake && !starter && !(byTracks && steer !== 0);
};
