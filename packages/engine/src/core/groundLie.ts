import type { Vec3 } from './coords.ts';
import type { SlopeAt } from './rampGround.ts';
import { slopeRiseAt } from './rampSurface.ts';
import type { SolidAt } from './raycast.ts';
import { type Quaternion, rotateVector, rotationBetween } from './spatial.ts';

/**
 * How a lying body rests on the ground under its length: the plane it lies along. It is read from where the body is and
 * nothing else, so the drawn body, its eye and its hit volume agree at every tick and after a load with no state to
 * keep; see `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`, "Reasons and limits".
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
  readonly halfWidth: number;
}

/** A unit heading over the ground, along world x and z. */
export type Heading = readonly [number, number];

/**
 * The farthest apart two ground samples next to each other lie, in blocks. It is under a block's quarter so that the
 * rise between two neighbours on the steepest slope, one block over a one-block run, stays well under `STEP`.
 */
const SAMPLE_SPACING = 0.25;
/** A rise between neighbouring samples past this, in blocks, is a step and not a slope: the body does not lie over it. */
const STEP = 0.5;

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
  /** Takes the station at `along` if its ground continues from height `from`, and returns the height it found. */
  const station = (along: number, from: number): number | undefined => {
    const centre = heightAt(along, 0, from);
    if (centre === undefined || Math.abs(centre - from) > STEP) {
      return undefined;
    }
    samples.push([along, 0, centre]);
    for (const across of [-span.halfWidth, span.halfWidth]) {
      const edge = heightAt(along, across, centre);
      if (edge !== undefined && Math.abs(edge - centre) <= STEP) {
        samples.push([along, across, edge]);
      }
    }
    return centre;
  };
  const origin = station(0, base[1]);
  if (origin === undefined) {
    return [];
  }
  for (const reach of [span.ahead, -span.behind]) {
    const stations = Math.ceil(Math.abs(reach) / SAMPLE_SPACING);
    let from: number | undefined = origin;
    for (let index = 1; index <= stations && from !== undefined; index++) {
      from = station((reach * index) / stations, from);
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
