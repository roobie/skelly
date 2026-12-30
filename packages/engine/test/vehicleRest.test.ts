import { describe, expect, it } from 'vitest';
import { type DriveInput, IDLE_INPUT } from '../src/core/vehicleDriveInput.ts';
import type { BodyPose } from '../src/core/vehiclePose.ts';
import { asksToStart, atRest, type RestState, restStep, type StandingControls } from '../src/core/vehicleRest.ts';

const STEP_SIM_SECONDS = 1 / 60;
const STEPS_PER_SECOND = 60;

const HELD: DriveInput = { ...IDLE_INPUT, handbrake: true };
const ON_WHEELS: StandingControls = { handbrakeOn: true, steersByTracks: false, hasWheels: true, drivesWheel: true };
const ON_TRACKS: StandingControls = { ...ON_WHEELS, steersByTracks: true };

const poseAt = (x: number, turnedY = 0): BodyPose => ({
  position: { x, y: 1, z: 0 },
  rotation: { x: 0, y: turnedY, z: 0, w: Math.sqrt(1 - turnedY * turnedY) },
});

/** Sways a few millimetres and thousandths of a radian about one place, as a car held on its springs does. */
const trembling = (step: number): BodyPose => poseAt(step % 2 === 0 ? 0.004 : -0.004, step % 3 === 0 ? 0.001 : -0.001);

/** Steps `state` through `count` unasked steps of `pose`, reporting after which of them the car was at rest. */
const run = (state: RestState | undefined, pose: (step: number) => BodyPose, from: number, count: number) => {
  let next = state;
  const rested: boolean[] = [];
  for (let step = from; step < from + count; step++) {
    next = restStep(next, pose(step), false);
    rested.push(atRest(next, STEP_SIM_SECONDS));
  }
  return { state: next!, rested };
};

describe('when a vehicle has come to rest', () => {
  it('rests a car trembling on its handbrake, and keeps it so', () => {
    expect(asksToStart(HELD, ON_WHEELS)).toBe(false);
    const { rested } = run(undefined, trembling, 0, 3 * STEPS_PER_SECOND);

    const first = rested.indexOf(true);
    expect(first).toBeGreaterThan(0);
    expect(rested.slice(first)).not.toContain(false);
  });

  it('never rests a car rolling at 5 cm a second', () => {
    const rolling = (step: number): BodyPose => poseAt((0.05 * step) / STEPS_PER_SECOND);

    expect(run(undefined, rolling, 0, 5 * STEPS_PER_SECOND).rested).not.toContain(true);
  });

  it('goes on from a state saved part way to the same step as one never saved', () => {
    const whole = run(undefined, trembling, 0, 2 * STEPS_PER_SECOND);
    const half = STEPS_PER_SECOND / 2;
    const saved = run(undefined, trembling, 0, half).state;
    const loaded = JSON.parse(JSON.stringify(saved)) as RestState;

    const rest = run(loaded, trembling, half, 2 * STEPS_PER_SECOND - half).rested;

    expect(rest).toEqual(whole.rested.slice(half));
    expect(rest).toContain(true);
    expect(rest).toContain(false);
  });
});

describe('what asks a vehicle to start', () => {
  const asks: readonly (readonly [string, DriveInput, StandingControls])[] = [
    ['the throttle', { ...HELD, throttle: 0.1 }, ON_WHEELS],
    ['the foot brake', { ...HELD, brake: 1 }, ON_WHEELS],
    ['the starter', { ...HELD, starter: true }, ON_WHEELS],
    ['steering on tracks', { ...HELD, steer: -0.1 }, ON_TRACKS],
    ['letting the handbrake off', IDLE_INPUT, ON_WHEELS],
    ['a gear change', { ...HELD, shift: 0 }, ON_WHEELS],
    ['a range change', { ...HELD, changeRange: true }, ON_WHEELS],
    ['a change of locks', { ...HELD, changeLocks: true }, ON_WHEELS],
    ['a release of locks', { ...HELD, releaseLocks: true }, ON_WHEELS],
  ];

  it.each(asks)('%s starts a car at rest', (_name, input, controls) => {
    const rested = run(undefined, () => poseAt(0), 0, 2 * STEPS_PER_SECOND).state;

    const started = restStep(rested, poseAt(0), asksToStart(input, controls));

    expect(atRest(rested, STEP_SIM_SECONDS)).toBe(true);
    expect(atRest(started, STEP_SIM_SECONDS)).toBe(false);
  });

  it('a handbrake left on is no ask', () => {
    expect(asksToStart(HELD, ON_WHEELS)).toBe(false);
    expect(asksToStart(HELD, ON_TRACKS)).toBe(false);
  });

  it('steering on wheels is no ask', () => {
    expect(asksToStart({ ...HELD, steer: 1 }, ON_WHEELS)).toBe(false);
  });
});
