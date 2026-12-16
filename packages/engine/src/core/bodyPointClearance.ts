import type { FigureDef } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { Body } from './physics.ts';
import { boxUnderSlope, type SlopeAt } from './rampGround.ts';
import { type BoxesIn, type BoxSolids, type SolidAt, sweepCube } from './raycast.ts';

/** A kind of point that rides the body, each keeping its own margin from walls. */
export type BodyPointRole = keyof FigureDef['clearanceMetres'];

/** The part of a body its points are anchored in: the box collision keeps out of solid cells. */
export type ClearanceBody = Pick<Body, 'pos' | 'height'>;

/** On the box's centre line at the point's height, held low and high enough that a cube of the margin stays inside. */
export const clearanceAnchor = (body: ClearanceBody, point: Readonly<Vec3>, marginBlocks: number): Vec3 => [
  body.pos[0],
  Math.min(Math.max(point[1], body.pos[1] + marginBlocks), body.pos[1] + body.height - marginBlocks),
  body.pos[2],
];

/** Halvings of the sweep that find where its cube meets a slope, to a few thousandths of the way. */
const SLOPE_SEARCH_STEPS = 12;

/**
 * How far along the sweep from `anchor` to `point`, up to `reach`, a cube of half extent `margin` stays above every
 * slope, or undefined when it meets one at the anchor. A slope is no cell a sweep can meet exactly, so it is a search:
 * the cube steps along the way no farther than its margin at a time, so a crest between two clear ends still stops it,
 * and the first step that meets a slope is then halved down to the contact.
 */
const slopeReach = (
  slopes: SlopeAt,
  { anchor, point, margin, reach }: { anchor: Vec3; point: Readonly<Vec3>; margin: number; reach: number },
): number | undefined => {
  const meets = (t: number) => {
    const at = [0, 1, 2].map((axis) => anchor[axis]! + (point[axis]! - anchor[axis]!) * t);
    return boxUnderSlope(slopes, at.map((value) => value - margin) as Vec3, at.map((value) => value + margin) as Vec3);
  };
  if (meets(0)) {
    return undefined;
  }
  const length = Math.hypot(...[0, 1, 2].map((axis) => (point[axis]! - anchor[axis]!) * reach));
  const steps = Math.max(1, Math.ceil(length / margin));
  let step = 1;
  while (step <= steps && !meets((reach * step) / steps)) {
    step += 1;
  }
  if (step > steps) {
    return reach;
  }
  let [clear, blocked] = [(reach * (step - 1)) / steps, (reach * step) / steps];
  for (let halving = 0; halving < SLOPE_SEARCH_STEPS; halving++) {
    const middle = (clear + blocked) / 2;
    if (meets(middle)) {
      blocked = middle;
    } else {
      clear = middle;
    }
  }
  return clear;
};

/**
 * Where a point that rides the body may sit: its posed position, or where a cube of its margin swept there from the
 * body's anchor first touches a solid cell or dips under a slope. See `packages/deadvox/docs/body-point-clearance.md`,
 * "The mechanism". `partial` is what fills only part of a cell, such as a window's frame.
 */
export const clearBodyPoint = ({
  body,
  point,
  marginBlocks,
  isSolid,
  partial,
  vehicles,
  slopes,
}: {
  body: ClearanceBody;
  point: Readonly<Vec3>;
  marginBlocks: number;
  isSolid: SolidAt;
  partial?: BoxesIn | undefined;
  vehicles?: BoxSolids | undefined;
  slopes?: SlopeAt | undefined;
}): Vec3 => {
  const anchor = clearanceAnchor(body, point, marginBlocks);
  const swept = sweepCube(anchor, point, marginBlocks, { isSolid, partial, vehicles });
  const travelled =
    slopes && swept !== undefined ? slopeReach(slopes, { anchor, point, margin: marginBlocks, reach: swept }) : swept;
  // A blocked anchor means the ground disagrees with what the box was stepped against; the centre line fails closed.
  if (travelled === undefined) {
    return anchor;
  }
  if (travelled === 1) {
    return [point[0], point[1], point[2]];
  }
  return [0, 1, 2].map((axis) => anchor[axis]! + (point[axis]! - anchor[axis]!) * travelled) as Vec3;
};
