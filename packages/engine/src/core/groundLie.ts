import type { Vec3 } from './coords.ts';
import type { SlopeAt } from './rampGround.ts';
import { slopeRiseAt } from './rampSurface.ts';
import type { SolidAt } from './raycast.ts';
import { type Quaternion, rotateVector, rotationBetween } from './spatial.ts';

/**
 * How a lying body rests on the ground under its length: the plane it lies along. It is read from where the body is and
 * nothing else, so the drawn body and its eye agree at every tick and after a load with no state to keep. A box a body
 * moves by does not turn with it; why a crawler's hit regions do is in
 * `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`, "Reasons and limits".
 */
export interface GroundLie {
  /** The plane's rise per block along world x and along world z. */
  readonly gradient: readonly [number, number];
  /** How far above the body's base the plane passes at the body's origin, in blocks. */
  readonly lift: number;
}

/** A body on level ground, and every body that stands. */
export const LEVEL_LIE: GroundLie = { gradient: [0, 0], lift: 0 };

/** The ground a lie is read from: its blocks and the slopes over them. */
export interface LieGround {
  readonly isSolid: SolidAt;
  readonly slopes: SlopeAt;
}

/** How far a lying body reaches from its origin along and across its heading, in blocks. */
export interface LieSpan {
  readonly ahead: number;
  readonly behind: number;
  /** Half the body's width, which is also half the width of the upright box it rests on the ground with. */
  readonly halfWidth: number;
}

/** A unit heading over the ground, along world x and z. */
export type Heading = readonly [number, number];

/**
 * The farthest apart two ground samples next to each other lie, in blocks: close enough that a whole block's step
 * between them is far steeper than `STEP_GRADE`.
 */
const SAMPLE_SPACING = 0.25;
/**
 * A rise between neighbouring samples past this many times their distance is a step and not a slope, and the body does
 * not lie over it. It is above the steepest a slope gets, which is where two rises meet in a corner, and under a
 * block's step between samples; see `packages/engine/src/core/rampSurface.ts`, `slopeRiseAt`.
 */
const STEP_GRADE = 2;

/** Whether ground at height `to` continues the ground at `from`, `distance` blocks away, as a slope does. */
const continues = (from: number, to: number, distance: number): boolean => Math.abs(to - from) <= STEP_GRADE * distance;

/** The ground's height in the column at (`x`, `z`) nearest to `y`, within a row of it, or undefined where none is. */
const groundNear = ({ isSolid, slopes }: LieGround, x: number, y: number, z: number): number | undefined => {
  const [cellX, cellZ] = [Math.floor(x), Math.floor(z)];
  let nearest: number | undefined;
  for (let row = Math.floor(y) + 1; row >= Math.floor(y) - 1; row--) {
    if (isSolid(cellX, row, cellZ) || !isSolid(cellX, row - 1, cellZ)) {
      continue;
    }
    const slope = slopes(cellX, row, cellZ);
    const height = row + (slope ? slopeRiseAt(slope, x, z) : 0);
    if (nearest === undefined || Math.abs(height - y) < Math.abs(nearest - y)) {
      nearest = height;
    }
  }
  return nearest;
};

/** A ground sample: how far along and across the heading it lies from the body's origin, and its height. */
type Sample = readonly [along: number, across: number, height: number];

/**
 * The ground under the body, sampled along its length and at both edges. The samples run outward from the origin and
 * stop at the first step, so the body lies on the ground it rests on and overhangs a ledge as it does on blocks.
 */
const samplesUnder = (ground: LieGround, base: Readonly<Vec3>, heading: Heading, span: LieSpan): Sample[] => {
  const [forwardX, forwardZ] = heading;
  const [rightX, rightZ] = [-forwardZ, forwardX];
  const heightAt = (along: number, across: number, near: number): number | undefined =>
    groundNear(
      ground,
      base[0] + along * forwardX + across * rightX,
      near,
      base[2] + along * forwardZ + across * rightZ,
    );
  const samples: Sample[] = [];
  const edgeSteps = Math.ceil(span.halfWidth / SAMPLE_SPACING);
  /** Takes the body's edge at a station if the ground runs out to it from the centre without a step. */
  const edge = (along: number, across: number, centre: number): void => {
    let from: number | undefined = centre;
    for (let index = 1; index <= edgeSteps && from !== undefined; index++) {
      const next = heightAt(along, (across * index) / edgeSteps, from);
      from = next !== undefined && continues(from, next, span.halfWidth / edgeSteps) ? next : undefined;
    }
    if (from !== undefined) {
      samples.push([along, across, from]);
    }
  };
  /** Takes the station at `along` with the ground found at its centre, and both its edges. */
  const station = (along: number, centre: number): void => {
    samples.push([along, 0, centre]);
    edge(along, -span.halfWidth, centre);
    edge(along, span.halfWidth, centre);
  };
  // The base is where the body's box rests, which on a slope is above the ground at its centre, so the origin takes the
  // ground nearest under it as it is and the caller's lie is judged against the base afterwards.
  const origin = heightAt(0, 0, base[1]);
  if (origin === undefined) {
    return [];
  }
  station(0, origin);
  for (const reach of [span.ahead, -span.behind]) {
    const stations = Math.ceil(Math.abs(reach) / SAMPLE_SPACING);
    let from: number | undefined = origin;
    for (let index = 1; index <= stations && from !== undefined; index++) {
      const along = (reach * index) / stations;
      const next = heightAt(along, 0, from);
      from = next !== undefined && continues(from, next, Math.abs(reach) / stations) ? next : undefined;
      if (from !== undefined) {
        station(along, from);
      }
    }
  }
  return samples;
};

/**
 * Where the upright box's footprint is probed, in half widths from its middle: its edges and corners. A lying body's
 * box is narrower than two cells, so every cell under it holds one of these or the middle.
 */
const FOOTPRINT_REACHES = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((z) => [x, z] as const)).filter(([x, z]) => x || z);

/**
 * Whether something the body does not lie on holds its upright box up: ground under the box's footprint that a step
 * parts from the ground under its middle and that stands higher than all of it, such as the rim of a hole. The box
 * rests on the highest ground under it, so that ground and not the slope carries the body.
 */
const heldOverGround = (ground: LieGround, [x, y, z]: Readonly<Vec3>, halfWidth: number): boolean => {
  const middle = groundNear(ground, x, y, z);
  if (middle === undefined) {
    return false;
  }
  const steps = Math.ceil((halfWidth * Math.SQRT2) / SAMPLE_SPACING);
  let followed = middle;
  const parted: number[] = [];
  for (const [reachX, reachZ] of FOOTPRINT_REACHES) {
    const [endX, endZ] = [x + reachX * halfWidth, z + reachZ * halfWidth];
    const stride = (Math.hypot(reachX, reachZ) * halfWidth) / steps;
    let from: number | undefined = middle;
    for (let index = 1; index <= steps && from !== undefined; index++) {
      const next = groundNear(
        ground,
        x + (reachX * halfWidth * index) / steps,
        from,
        z + (reachZ * halfWidth * index) / steps,
      );
      from = next !== undefined && continues(from, next, stride) ? next : undefined;
      followed = Math.max(followed, from ?? followed);
    }
    if (from === undefined) {
      parted.push(groundNear(ground, endX, y, endZ) ?? Number.NEGATIVE_INFINITY);
    }
  }
  return parted.some((height) => height > followed);
};

/** The least-squares rise of `samples` along and across the heading; a direction the samples do not span stays level. */
const fittedRise = (samples: readonly Sample[]): readonly [along: number, across: number] => {
  const mean = [0, 1, 2].map((axis) => samples.reduce((sum, sample) => sum + sample[axis]!, 0) / samples.length);
  const spread = (a: number, b: number): number =>
    samples.reduce((sum, sample) => sum + (sample[a]! - mean[a]!) * (sample[b]! - mean[b]!), 0);
  const [alongAlong, alongAcross, acrossAcross] = [spread(0, 0), spread(0, 1), spread(1, 1)];
  const [alongHeight, acrossHeight] = [spread(0, 2), spread(1, 2)];
  const determinant = alongAlong * acrossAcross - alongAcross * alongAcross;
  if (determinant > Number.EPSILON) {
    return [
      (alongHeight * acrossAcross - acrossHeight * alongAcross) / determinant,
      (acrossHeight * alongAlong - alongHeight * alongAcross) / determinant,
    ];
  }
  return [
    alongAlong > Number.EPSILON ? alongHeight / alongAlong : 0,
    acrossAcross > Number.EPSILON ? acrossHeight / acrossAcross : 0,
  ];
};

/**
 * How a body at `base`, lying along `heading`, rests on the slopes under it. The plane is fitted to the ground under the
 * whole body, not read at one point, so a body across a crest or the foot of a bank lies between the two grades, and
 * turns from one to the other as it crawls over because its samples cross one at a time. The plane then rests on the
 * highest ground under it, as a stiff body would, so no part of the body sinks in.
 *
 * A body lies only on ground it rests on: one that something else holds up over the slope is level; see
 * `heldOverGround`. Whether the body rests at all is the caller's to know, since a body in the air is over ground too.
 */
export const groundLie = (ground: LieGround, base: Readonly<Vec3>, heading: Heading, span: LieSpan): GroundLie => {
  const samples = samplesUnder(ground, base, heading, span);
  if (samples.length === 0) {
    return LEVEL_LIE;
  }
  const [along, across] = fittedRise(samples);
  if ((along === 0 && across === 0) || heldOverGround(ground, base, span.halfWidth)) {
    return LEVEL_LIE;
  }
  const lift = Math.max(...samples.map(([u, v, height]) => height - along * u - across * v)) - base[1];
  const [forwardX, forwardZ] = heading;
  return {
    gradient: [along * forwardX - across * forwardZ, along * forwardZ + across * forwardX],
    lift,
  };
};

/** The turn that lays an upright body on the lie's plane: the shortest one, so it does not turn the body's heading. */
export const lieRotation = ({ gradient: [riseX, riseZ] }: GroundLie): Quaternion =>
  rotationBetween([0, 1, 0], [-riseX, 1, -riseZ]);

/** Where an offset within the upright body points once the body rests on the plane. */
export const laidAlongGround = (lie: GroundLie, offset: Vec3): Vec3 => rotateVector(lieRotation(lie), offset);

/** Where a point of the upright body, given from its base, lies once the body rests on the plane; in blocks. */
export const laidOnGround = (lie: GroundLie, fromBase: Vec3): Vec3 => {
  const [x, y, z] = laidAlongGround(lie, fromBase);
  return [x, y + lie.lift, z];
};

/** The angle the laid body's `heading` points above level, in radians. */
export const liePitch = (lie: GroundLie, [forwardX, forwardZ]: Heading): number =>
  Math.asin(laidAlongGround(lie, [forwardX, 0, forwardZ])[1]);
