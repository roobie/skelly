// A compound's plan as it stands on the land: the plan turned about its own minimum corner, as `templates.ts`,
// `turned`, turns a template's cells, so a child keeps its place on the plan whatever turn the seed draws; and which
// road ports open out of the plan, its ways in. Why a compound is one plan of separate buildings:
// `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Compound asks".
import type { KitPort } from './schema.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import type { Rect } from './site.ts';

export type CompoundTurn = 0 | 1 | 2 | 3;
type Span = readonly [x: number, z: number];

/** The ground the plan spans in a turn. */
export const compoundSpan = ([x, z]: Span, turn: CompoundTurn): Span => (turn % 2 === 0 ? [x, z] : [z, x]);

/** A point of the unturned plan, where it lands once the plan turns. */
const turnedPlanPoint = ([w, d]: Span, turn: CompoundTurn, [x, z]: Span): Span => {
  switch (turn) {
    case 1:
      return [d - z, x];
    case 2:
      return [w - x, d - z];
    case 3:
      return [z, w - x];
    default:
      return [x, z];
  }
};

/** A rectangle of the unturned plan, where it lands once the plan turns. */
export const turnedPlanRect = (size: Span, turn: CompoundTurn, rect: Rect): Rect => {
  const [ax, az] = turnedPlanPoint(size, turn, [rect.x0, rect.z0]);
  const [bx, bz] = turnedPlanPoint(size, turn, [rect.x1, rect.z1]);
  return { x0: Math.min(ax, bx), z0: Math.min(az, bz), x1: Math.max(ax, bx), z1: Math.max(az, bz) };
};

/**
 * Whether a road port, placed on the unturned plan in blocks, opens out of the plan through the edge it faces, so it
 * is one of the compound's ways in.
 */
export const opensOutOfPlan = ([w, d]: Span, { at: [x, , z], facing }: Pick<KitPort, 'at' | 'facing'>): boolean => {
  const [sx, sz] = [w / TEMPLATE_BLOCK_SIZE, d / TEMPLATE_BLOCK_SIZE];
  switch (facing) {
    case 'n':
      return z === 0 && x > 0 && x < sx;
    case 's':
      return z === sz && x > 0 && x < sx;
    case 'w':
      return x === 0 && z > 0 && z < sz;
    case 'e':
      return x === sx && z > 0 && z < sz;
    default:
      return false;
  }
};
