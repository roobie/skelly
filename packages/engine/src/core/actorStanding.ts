import type { Vec3 } from './coords.ts';
import { CONTACT_SKIN } from './physics.ts';

/** What one actor's body meets, asked about any place it might stand. All lengths are in blocks. */
export interface Footing {
  readonly halfWidth: number;
  readonly halfDepth: number;
  /** The highest ledge the body walks up or down. */
  readonly step: number;
  /** The lowest and highest the world's feet can be. */
  readonly heights: readonly [number, number];
  /** Whether the body's collision shape, with its base centre at `pos`, meets nothing solid. */
  readonly clear: (pos: Vec3) => boolean;
  readonly ready: (x: number, z: number) => boolean;
  readonly drowned: (pos: Vec3) => boolean;
  /** Whether another body is in the way. */
  readonly occupied: (pos: Vec3) => boolean;
}

/** How far a moved body goes at most across, and up or down, in blocks: it belongs where it was put. */
export const STANDING_REACH = 12;
const RISE = 4;
/** The most places one search tries, so ground that holds nobody costs a bounded time. */
const SPOTS = 4000;

const supported = ({ clear }: Footing, [x, y, z]: Readonly<Vec3>, within: number): boolean => {
  for (let drop = 2 * CONTACT_SKIN; drop < within; drop = Math.floor(drop) + 1) {
    if (!clear([x, y - drop, z])) {
      return true;
    }
  }
  return !clear([x, y - within, z]);
};

/**
 * Whether the body can stay where it is: inside nothing, and with ground within a step under it. A falling body
 * needs no ground.
 */
export const standsClear = (footing: Footing, pos: Vec3, grounded: boolean): boolean =>
  footing.clear(pos) && (!grounded || supported(footing, pos, footing.step));

// Places are tried at whole heights, but a fused mass on uneven ground meets it with flesh above its foot and so rests
// between them. Just short of a block down, each surface still answers for one height only.
const SEATED = 1 - 2 * CONTACT_SKIN;

const holds = (footing: Footing, pos: Vec3): boolean =>
  footing.ready(pos[0], pos[2]) && footing.clear(pos) && supported(footing, pos, SEATED) && !footing.drowned(pos);

/** Whether the body, standing at `pos`, could walk on to a place beside it: a gap it fills is a trap. */
const hasExit = (footing: Footing, [x, y, z]: Vec3): boolean => {
  const { halfWidth, halfDepth, step } = footing;
  const levels = step >= 1 ? [0, 1, -1] : [0];
  const beside = [
    [2 * halfWidth, 0],
    [-2 * halfWidth, 0],
    [0, 2 * halfDepth],
    [0, -2 * halfDepth],
  ] as const;
  return beside.some(([dx, dz]) => levels.some((dy) => holds(footing, [x + dx, y + dy, z + dz])));
};

const searches = new Map<number, readonly Vec3[]>();

/** Offsets from a body's place, nearest first, a block of height counting as two across so the level is kept. */
const searchOffsets = (stride: number): readonly Vec3[] => {
  let offsets = searches.get(stride);
  if (!offsets) {
    const span = Math.floor(STANDING_REACH / stride) * stride;
    const all: { offset: Vec3; cost: number }[] = [];
    for (let dx = -span; dx <= span; dx += stride) {
      for (let dz = -span; dz <= span; dz += stride) {
        for (let dy = -RISE; dy <= RISE; dy += 1) {
          all.push({ offset: [dx, dy, dz], cost: dx * dx + dz * dz + 4 * dy * dy });
        }
      }
    }
    offsets = all
      .sort((left, right) => left.cost - right.cost)
      .slice(0, SPOTS)
      .map(({ offset }) => offset);
    searches.set(stride, offsets);
  }
  return offsets;
};

/** The highest surface in the body's own column, however crowded or closed in. */
const onTop = (footing: Footing, [x, , z]: Readonly<Vec3>): Vec3 | undefined => {
  const [lowest, highest] = footing.heights;
  for (let y = highest; y >= lowest; y -= 1) {
    const pos: Vec3 = [x, y, z];
    if (footing.clear(pos) && supported(footing, pos, SEATED)) {
      return pos;
    }
  }
  return undefined;
};

/**
 * Where a body that can't stay at `from` goes: the nearest place that holds it and lets it walk away, else on top of
 * what is in its own column. Undefined only where that column has no surface at all.
 */
export const standingSpot = (footing: Footing, from: Readonly<Vec3>): Vec3 | undefined => {
  // A wide body's places are tried that much further apart, so its search reaches further and no more often.
  const stride = Math.max(1, Math.floor(Math.min(footing.halfWidth, footing.halfDepth)));
  const level = Math.round(from[1]);
  for (const [dx, dy, dz] of searchOffsets(stride)) {
    const pos: Vec3 = [from[0] + dx, level + dy, from[2] + dz];
    if (holds(footing, pos) && !footing.occupied(pos) && hasExit(footing, pos)) {
      return pos;
    }
  }
  return onTop(footing, from);
};
