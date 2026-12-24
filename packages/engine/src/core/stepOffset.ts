import type { Vec3 } from './coords.ts';

interface StepOffsetSample {
  readonly position: Vec3;
  readonly grounded: boolean;
}

export interface StepOffsetState {
  readonly previous?: StepOffsetSample;
  readonly offset: number;
}

interface StepOffsetUpdate {
  readonly position: Vec3;
  readonly grounded: boolean;
  readonly dt: number;
  readonly stepHeightMetres: number;
  readonly reset?: boolean;
}

const TELEPORT_METRES = 1;
const STEP_SNAP_FRACTION = 0.8;
const STEP_EASE_SECONDS = 0.25;
const EPSILON = 1e-4;

const offsetAfterSnap = (
  offset: number,
  [horizontal, vertical]: readonly [number, number],
  stepHeightMetres: number,
): number =>
  Math.abs(vertical) < stepHeightMetres * STEP_SNAP_FRACTION
    ? offset
    : // Going down, a tread reached a frame early may lag past a step by what this frame's easing takes off.
      Math.max(-stepHeightMetres, Math.min(stepHeightMetres + horizontal, offset - vertical));

/** Fixed-step pure transition shared by the actor simulation and render-only player/box helpers. */
export const updateStepOffset = (state: StepOffsetState, update: StepOffsetUpdate): StepOffsetState => {
  const { position, grounded, dt, stepHeightMetres, reset = false } = update;
  const { offset: initialOffset, previous } = state;
  let offset = initialOffset;
  let walked = 0;
  if (reset) {
    return { offset: 0, previous: { position: [...position], grounded } };
  }

  if (previous) {
    const horizontal = Math.hypot(position[0] - previous.position[0], position[2] - previous.position[2]);
    const vertical = position[1] - previous.position[1];
    if (horizontal > TELEPORT_METRES || Math.abs(vertical) > stepHeightMetres + EPSILON) {
      offset = 0;
    } else if (grounded && previous.grounded) {
      // In the air the body's rise or fall is its own, and what is left of a step eases out at the standing rate.
      offset = offsetAfterSnap(offset, [horizontal, vertical], stepHeightMetres);
      walked = horizontal;
    }
  }

  if (dt > 0 && offset !== 0) {
    // Going down, at least the height a flight of one-block treads loses over the ground walked: eased any slower,
    // the lag outgrows the step height on a flight taken fast, and the clamp throws the rest away in one jolt.
    const change = Math.max((stepHeightMetres / STEP_EASE_SECONDS) * dt, offset > 0 ? walked : 0);
    offset = Math.abs(offset) <= change + EPSILON ? 0 : offset - Math.sign(offset) * change;
  }
  return { offset, previous: { position: [...position], grounded } };
};
