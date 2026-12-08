// A compound's plan as it stands on the land: the plan turned about its own minimum corner, as `templates.ts`,
// `turned`, turns a template's cells, so a child keeps its place on the plan whatever turn the seed draws. Why a
// compound is one plan of separate buildings: `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Compound asks".
import type { CompoundAskDef } from './schema/scenarios.ts';
import type { Rect } from './site.ts';

export type CompoundTurn = 0 | 1 | 2 | 3;
export type CompoundSide = CompoundAskDef['gates'][number]['side'];
type Span = readonly [x: number, z: number];

/** The sides clockwise from north, so a quarter turn moves a side one step along. */
const SIDES: readonly CompoundSide[] = ['n', 'e', 's', 'w'];

/** The ground the plan spans in a turn. */
export const compoundSpan = ([x, z]: Span, turn: CompoundTurn): Span => (turn % 2 === 0 ? [x, z] : [z, x]);

/** A point of the unturned plan, where it lands once the plan turns. */
export const turnedPlanPoint = ([w, d]: Span, turn: CompoundTurn, [x, z]: Span): Span => {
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

/** The side a side of the unturned plan becomes once the plan turns. */
export const turnedSide = (side: CompoundSide, turn: CompoundTurn): CompoundSide =>
  SIDES[(SIDES.indexOf(side) + turn) % SIDES.length]!;

/** Whether a gate's whole opening lies on the edge of the unturned plan it names. */
export const gateOnEdge = (
  [w, d]: Span,
  { side, at: [x, z], widthMetres }: CompoundAskDef['gates'][number],
): boolean => {
  const half = widthMetres / 2;
  const along = (value: number, length: number): boolean => value - half >= 0 && value + half <= length;
  switch (side) {
    case 'n':
      return z === 0 && along(x, w);
    case 's':
      return z === d && along(x, w);
    case 'w':
      return x === 0 && along(z, d);
    default:
      return x === w && along(z, d);
  }
};
