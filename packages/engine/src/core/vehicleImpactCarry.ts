import type { Vec3 } from './coords.ts';

/** Standard gravity, in metres a second squared, the unit of the ground deceleration's floor. */
const GRAVITY_METRES = 9.81;

/**
 * The least ground deceleration of a shoved body, in metres a second squared. A weaker drag means slides long enough to
 * cross a block, which the no-crossing envelope has not measured; content validation refuses less.
 */
export const MIN_GROUND_DECELERATION = 0.3 * GRAVITY_METRES;

/**
 * A participant's contact velocity after a solve: the horizontal part of its proxy's solved velocity, less the
 * horizontal velocity of its own locomotion for the step. Vertical motion stays the engine's.
 */
export const contactVelocity = (solved: Readonly<Vec3>, locomotion: Readonly<Vec3>): Vec3 => [
  solved[0] - locomotion[0],
  0,
  solved[2] - locomotion[2],
];

/**
 * The contact velocity one grounded step later: it loses `deceleration` along its direction and is gone, at rest, once
 * it would reverse. A body in the air keeps it. The length is a square root of a sum of squares in a fixed order, so the
 * result is the same on every engine.
 */
export const decayedContact = (
  velocity: Readonly<Vec3>,
  deceleration: number,
  stepSimSeconds: number,
  grounded: boolean,
): Vec3 | undefined => {
  const speed = Math.sqrt(velocity[0] * velocity[0] + velocity[2] * velocity[2]);
  if (!grounded) {
    return speed > 0 ? [velocity[0], 0, velocity[2]] : undefined;
  }
  const keep = speed > 0 ? Math.max(0, 1 - (deceleration * stepSimSeconds) / speed) : 0;
  return keep > 0 ? [velocity[0] * keep, 0, velocity[2] * keep] : undefined;
};
