/**
 * When a vehicle at rest starts, and when a moving one has come to rest. The limits are code, as the other limits the
 * simulation judges a vehicle by are: no part or mod has a reason to differ in them.
 */
import { type SimSeconds, simSeconds } from './time.ts';
import type { DriveInput } from './vehicleDriveInput.ts';
import type { BodyPose } from './vehiclePose.ts';

/** What `asksToStart` reads of the car besides the step's input. */
export interface StandingControls {
  /** Whether the handbrake was on before this step. */
  readonly handbrakeOn: boolean;
  readonly steersByTracks: boolean;
  /** Whether anything fitted rolls, a wheel or a track. */
  readonly hasWheels: boolean;
  /** Whether the engine turns any of them (`packages/engine/src/core/vehicleDriveline.ts`, `drivesAWheel`). */
  readonly drivesWheel: boolean;
}

/**
 * Whether the driver asks the car to start. A handbrake left on is no ask, and neither is steering on wheels, which only
 * turns them where the car stands. A car whose engine turns no wheel is moved by nothing but its brakes letting it
 * roll, so only they ask; one with no wheels would drop on its belly, so nothing does.
 */
export const asksToStart = (
  { throttle, brake, steer, handbrake, starter, shift, changeRange, changeLocks, releaseLocks }: DriveInput,
  { handbrakeOn, steersByTracks, hasWheels, drivesWheel }: StandingControls,
): boolean => {
  if (!hasWheels) {
    return false;
  }
  const brakes = brake > 0 || (handbrakeOn && !handbrake);
  if (!drivesWheel) {
    return brakes;
  }
  const commanded = shift !== undefined || changeRange === true || changeLocks === true || releaseLocks === true;
  return brakes || throttle > 0 || starter || (steersByTracks && steer !== 0) || commanded;
};

/**
 * The slack is well under a block, the grain a standing build blocks at, and wider than the trembling of a car held on
 * its springs. A roll slower than the slack over the rest time stops.
 */
const REST_SLACK_METRES = 0.02;
const REST_SLACK_RADIANS = 0.01;
const REST_SIM_SECONDS: SimSeconds = simSeconds(1);

/** Plain data, so a save can hold it. */
export interface RestState {
  /** Where the car last strayed to or was asked to start, which the slack is measured from. */
  readonly at: BodyPose;
  /** How many steps it has since kept within the slack around there, unasked. */
  readonly steps: number;
}

/** Whether `now` is outside the slack around `rest`. For a small turn θ between two rotations, 8(1 − |a·b|) is θ². */
const strayed = ({ position: p, rotation: r }: BodyPose, { position: q, rotation: s }: BodyPose): boolean => {
  const [x, y, z] = [p.x - q.x, p.y - q.y, p.z - q.z];
  const dot = r.x * s.x + r.y * s.y + r.z * s.z + r.w * s.w;
  return (
    Math.sqrt(x * x + y * y + z * z) > REST_SLACK_METRES ||
    8 * (1 - Math.abs(dot)) > REST_SLACK_RADIANS * REST_SLACK_RADIANS
  );
};

/** A copy of the pose's numbers alone, since a body's own objects are neither plain nor still. */
const held = ({ position, rotation }: BodyPose): BodyPose => ({
  position: { x: position.x, y: position.y, z: position.z },
  rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
});

/**
 * The rest state after one physics step has left the car at `pose`. `asked` is whether the driver asked anything of it
 * on that step (`asksToStart`). No state means the car has only just been put there.
 */
export const restStep = (state: RestState | undefined, pose: BodyPose, asked: boolean): RestState =>
  !state || asked || strayed(state.at, pose) ? { at: held(pose), steps: 0 } : { at: state.at, steps: state.steps + 1 };

/** Whether the car has come to rest. It parks at its pose of the step on which this first holds. */
export const atRest = ({ steps }: RestState, stepSimSeconds: number): boolean =>
  steps >= Math.round(REST_SIM_SECONDS / stepSimSeconds);
