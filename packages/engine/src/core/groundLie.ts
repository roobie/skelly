import type { Vec3 } from './coords.ts';
import type { SlopeAt } from './rampGround.ts';
import { slopeRiseAt } from './rampSurface.ts';
import type { SolidAt } from './raycast.ts';
import { type Quaternion, rotateVector, rotationBetween } from './spatial.ts';

/**
 * How a lying body rests on the ground under its length: the plane it lies along. It is read from where the body is and
 * nothing else, so the drawn body and its eye agree at every tick and after a load with no state to keep. The box the
 * body collides and is hit by does not turn with it; see `packages/deadvox/DESIGN.md`, "Crouching and lying prone".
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
 * not lie over it. The steepest slope rises one block per block, so this is twice any slope.
 */
const STEP_GRADE = 2;
/**
 * How far, in blocks, a resting body's base may stand over its plane beyond what the plane's own rise explains: the
 * ground between samples and the gap physics keeps over a surface. Farther, the body is not resting on that ground.
 */
const REST_SLACK = 0.1;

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
 * A body lies only on ground it rests on. Its upright box rests on the highest ground under its footprint, so its base
 * stands over the plane by what the plane rises across that box and no more. A base farther up is in the air or held
 * up by something the plane does not follow, such as the rim of a hole, and that body is level.
 */
export const groundLie = (ground: LieGround, base: Readonly<Vec3>, heading: Heading, span: LieSpan): GroundLie => {
  const samples = samplesUnder(ground, base, heading, span);
  if (samples.length === 0) {
    return LEVEL_LIE;
  }
  const [along, across] = fittedRise(samples);
  if (along === 0 && across === 0) {
    return LEVEL_LIE;
  }
  const lift = Math.max(...samples.map(([u, v, height]) => height - along * u - across * v)) - base[1];
  const [forwardX, forwardZ] = heading;
  const gradient: GroundLie['gradient'] = [along * forwardX - across * forwardZ, along * forwardZ + across * forwardX];
  const riseAcrossBox = (Math.abs(gradient[0]) + Math.abs(gradient[1])) * span.halfWidth;
  return -lift > riseAcrossBox + REST_SLACK ? LEVEL_LIE : { gradient, lift };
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
