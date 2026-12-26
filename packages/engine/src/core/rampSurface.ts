import { convexShape } from './blockRay.ts';
import type { ConvexSource } from './convexQuery.ts';
import { CHUNK, localIndex, toChunk, type Vec3 } from './coords.ts';
import type { RayShape } from './raycast.ts';
import type { BlockDef } from './schema.ts';
import type { ChunkBlocks } from './shell.ts';
import type { StrutFace } from './strutShape.ts';
import { MESH_REACH, type World } from './world.ts';

/** What a ramp field reads of the world's terrain. */
export interface RampRead {
  /** Block definitions by runtime id. */
  readonly blocks: readonly Pick<BlockDef, 'solid' | 'rampLength' | 'slopesFrom'>[];
  /** The block's runtime id, 0 for open air. */
  readonly blockAt: (x: number, y: number, z: number) => number;
  /**
   * Whether the player placed or dug a cell. Player work keeps hard edges: a placed block raises no ramp, and no ramp
   * lies on ground the player dug down to, so a pit is not drawn as filled.
   */
  readonly hard: (x: number, y: number, z: number) => boolean;
  /**
   * Whether any cell of `box` holds a block whose runtime id `sought` flags with 1; see `chunksHold`. A read that keeps
   * its terrain in chunks answers from each chunk's own store, so a field skips a box with no ground that could bear a
   * slope without reading it cell by cell. It may answer true where `blockAt` shows no such block, never false where
   * it shows one, since a false answer drops every slope in the box.
   */
  readonly holds?: (box: RampBox, sought: Uint8Array) => boolean;
}

/**
 * `RampRead['holds']` for terrain kept in chunks, which `chunkAt` gives by chunk coordinates in the read's own frame. A
 * uniform chunk answers in one look and an array only over the cells the box covers, so most chunks, all one block,
 * cost next to nothing.
 */
export const chunksHold =
  (chunkAt: (cx: number, cy: number, cz: number) => ChunkBlocks): NonNullable<RampRead['holds']> =>
  ({ min, max }, sought) => {
    for (let cy = toChunk(min[1]); cy <= toChunk(max[1] - 1); cy++) {
      for (let cz = toChunk(min[2]); cz <= toChunk(max[2] - 1); cz++) {
        for (let cx = toChunk(min[0]); cx <= toChunk(max[0] - 1); cx++) {
          if (storeHolds(chunkAt(cx, cy, cz), [cx, cy, cz], { min, max }, sought)) {
            return true;
          }
        }
      }
    }
    return false;
  };

/** Whether the cells of `box` within the chunk `at`, which stores `blocks`, hold a block whose id `sought` flags. */
const storeHolds = (blocks: ChunkBlocks, at: Readonly<Vec3>, { min, max }: RampBox, sought: Uint8Array): boolean => {
  if (typeof blocks === 'number') {
    return sought[blocks] === 1;
  }
  const local = (axis: 0 | 1 | 2) =>
    [Math.max(min[axis] - CHUNK * at[axis], 0), Math.min(max[axis] - CHUNK * at[axis], CHUNK)] as const;
  const [[x0, x1], [y0, y1], [z0, z1]] = [local(0), local(1), local(2)];
  for (let y = y0; y < y1; y++) {
    for (let z = z0; z < z1; z++) {
      const row = localIndex(0, y, z);
      for (let x = row + x0; x < row + x1; x++) {
        if (sought[blocks[x]!] === 1) {
          return true;
        }
      }
    }
  }
  return false;
};

/** A world's player work as a field reads it: a cell the player placed a block in or dug out. */
export const playerWork =
  (world: Pick<World, 'support' | 'dug'>): RampRead['hard'] =>
  (x, y, z) =>
    world.dug.has(x, y, z) || world.support.isPlaced([x, y, z]);

/** The cells of one chunk that `playerWork` reads as the player's, by `localIndex`, so a mesher can read them. */
export const playerWorkIn = (world: Pick<World, 'support' | 'dug'>, [cx, cy, cz]: Vec3): number[] => [
  ...world.dug.inChunk(cx, cy, cz),
  ...world.support.placedIn(cx, cy, cz),
];

/** The cells a field covers: `min` inclusive, `max` exclusive. */
export interface RampBox {
  readonly min: Readonly<Vec3>;
  readonly max: Readonly<Vec3>;
}

/** Fractions of a block above a cell's top at its corners (0, 0), (0, 1), (1, 0), (1, 1), as (x, z) offsets. */
export type CornerRises = readonly [number, number, number, number];

/** The slope over one cell of flat ground, filling the open cell above it. */
export interface RampCell {
  /** The ground block the slope lies on. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rises: CornerRises;
  /** Which diagonal splits the cell: 0 joins corners (0, 0) and (1, 1), 1 joins (0, 1) and (1, 0). */
  readonly diagonal: 0 | 1;
  /** The raised block whose slope lifts the cell's middle highest, by runtime id, which the slope blends toward. */
  readonly raised: number;
}

export interface RampField {
  readonly box: RampBox;
  readonly cells: readonly RampCell[];
  /**
   * For each ground block of the rows that hold a cell, one more than its cell's place in `cells`, or 0 where it has
   * none; see `rampCellAt`. A body or ray asks at every step, and one read of this answers where a map would hash.
   */
  readonly slots: Int32Array;
  /**
   * How many of the box's levels had ground that bears a slope. Each read the columns in reach of that ground, so the
   * work of building the field grows with these rather than with the box.
   */
  readonly levels: number;
  /**
   * The lowest and highest ground rows holding a cell, empty (low above high) when none does, so a query in any other
   * row, such as most steps of a ray through the air, skips the lookup.
   */
  readonly rows: Readonly<{ low: number; high: number }>;
}

/** A rectangle of columns around a box, `margin` columns wider on each side. */
interface Columns {
  readonly xStart: number;
  readonly zStart: number;
  readonly spanX: number;
  readonly spanZ: number;
  readonly margin: number;
}

/** Points per cell edge in a distance field: the cell's corners and its middle. */
const FIELD_STEPS = 2;

/** A column that is no flat ground at the level. */
const NOT_FLAT = -1;

/** The gap in half cells along an axis from a point `at` half cells along it to the column `column`, 0 where they touch. */
const gapTo = (at: number, column: number): number =>
  Math.max(FIELD_STEPS * column - at, 0, at - FIELD_STEPS * column - FIELD_STEPS);

/**
 * For each row, the squared half-cell distance along x from each point to the nearest column of `mask` in that row,
 * `Infinity` past the margin, and whether the row holds any column at all. The nearest column along a row is the last
 * one at or before the point's own column or the first at or after it, so two sweeps find it for the whole row without
 * looking at every column in reach of every point.
 */
const squaredAlongRows = (mask: Uint8Array, { spanX, spanZ, margin }: Columns, pointsX: number) => {
  const reach = FIELD_STEPS * margin;
  const alongRow = new Float64Array(spanZ * pointsX).fill(Number.POSITIVE_INFINITY);
  const held = new Uint8Array(spanZ);
  const [before, after] = [new Int32Array(spanX), new Int32Array(spanX)];
  for (let row = 0; row < spanZ; row++) {
    const columns = mask.subarray(spanX * row, spanX * (row + 1));
    if (!sweepRow(columns, before, after)) {
      continue;
    }
    held[row] = 1;
    for (let k = 0; k < pointsX; k++) {
      const at = k + reach;
      const own = Math.min(spanX - 1, Math.floor(at / FIELD_STEPS));
      const gap = Math.min(gapToFound(at, before[own]!), gapToFound(at, after[own]!));
      if (gap <= reach) {
        alongRow[k + pointsX * row] = gap * gap;
      }
    }
  }
  return { alongRow, held };
};

/**
 * Fills `before` and `after` with, for each column of a row, the last masked column at or before it and the first at or
 * after it, -1 where there is none. False for a row with no masked column, whose `after` is then left as it was.
 */
const sweepRow = (row: Uint8Array, before: Int32Array, after: Int32Array): boolean => {
  let nearest = -1;
  for (let column = 0; column < row.length; column++) {
    nearest = row[column] ? column : nearest;
    before[column] = nearest;
  }
  if (nearest < 0) {
    return false;
  }
  nearest = -1;
  for (let column = row.length - 1; column >= 0; column--) {
    nearest = row[column] ? column : nearest;
    after[column] = nearest;
  }
  return true;
};

/** `gapTo` a column a sweep found, `Infinity` where it found none. */
const gapToFound = (at: number, column: number): number => (column < 0 ? Number.POSITIVE_INFINITY : gapTo(at, column));

/** The distance in cells from the point (`kx`, `kz`) of a box's corner-and-middle grid to a mask's nearest column. */
type DistanceAt = (kx: number, kz: number) => number;

/**
 * The distance in cells from a point of a box's corner-and-middle grid, `pointsX` wide, to the nearest point of the
 * nearest column in `mask`, `Infinity` past the columns' margin along either axis. It runs along rows once, and then
 * down the columns in reach of each point asked of, since a level's slopes ask of only the points on its own ground.
 */
const distanceField = (mask: Uint8Array, columns: Columns, pointsX: number): DistanceAt => {
  const reach = FIELD_STEPS * columns.margin;
  const { alongRow, held } = squaredAlongRows(mask, columns, pointsX);
  return (kx, kz) => {
    const at = kz + reach;
    const last = Math.min(columns.spanZ - 1, Math.ceil((at + reach) / FIELD_STEPS));
    let nearest = Number.POSITIVE_INFINITY;
    for (let row = Math.max(0, Math.floor((at - reach) / FIELD_STEPS) - 1); row <= last; row++) {
      const gap = gapTo(at, row);
      if (held[row] && gap <= reach) {
        nearest = Math.min(nearest, alongRow[kx + pointsX * row]! + gap * gap);
      }
    }
    return Math.sqrt(nearest) / FIELD_STEPS;
  };
};

/** Whether the block at (`x`, `y`, `z`) is solid. */
export const solidAt = (read: Pick<RampRead, 'blocks' | 'blockAt'>, x: number, y: number, z: number): boolean =>
  read.blocks[read.blockAt(x, y, z)]?.solid === true;

/** A cell's ramp length: its block's, or 0 where the block sets none or the player placed it. */
const lengthAt = (read: RampRead, x: number, y: number, z: number): number =>
  read.hard(x, y, z) ? 0 : (read.blocks[read.blockAt(x, y, z)]?.rampLength ?? 0);

/** The flat ground's slopes may come from any raised block. */
const FROM_ANY = -1;

/** No raised block's slopes may lift a point. */
const NO_SOURCE = -2;

/**
 * What each column is to the ground at level `y`: flat ground with its ramp length (0 where it keeps a hard edge) and
 * the one raised block whose slopes it takes, `FROM_ANY` where it takes any; or a column exactly one block higher with
 * its raised block's ramp length and id. Read from the column's own blocks, so a roof or canopy far above it changes
 * nothing. Ground is flat only under open air: a slope fills the cell above its ground, and a liquid or any other block
 * there keeps that cell to itself.
 */
const levelColumns = (read: RampRead, y: number, { xStart, zStart, spanX, spanZ }: Columns) => {
  const level = {
    ground: new Int8Array(spanX * spanZ).fill(NOT_FLAT),
    takesFrom: new Int32Array(spanX * spanZ).fill(FROM_ANY),
    raised: new Uint8Array(spanX * spanZ),
    raisedIds: new Int32Array(spanX * spanZ),
  };
  for (let iz = 0; iz < spanZ; iz++) {
    for (let ix = 0; ix < spanX; ix++) {
      classifyColumn(read, [xStart + ix, y, zStart + iz], level, ix + spanX * iz);
    }
  }
  return level;
};

/**
 * For each level of the box, from its lowest, the least box around its ground that can bear a slope: solid with a ramp
 * length under open air, as `classifyColumn` reads it; undefined for a level with none. Only such ground takes a ramp
 * cell, and a cell reads only the columns in its reach, so a level is worked out over this box alone and equals its
 * part of the whole. Most levels of a box are buried or open air, and a hillside's level is a band across it, so one
 * read of each cell here saves reading the whole reach at every level.
 */
const bearingGround = (read: RampRead, { min, max }: RampBox): (RampBox | undefined)[] => {
  const [[x0, y0, z0], [x1, y1, z1]] = [min, max];
  const found: (RampBox | undefined)[] = new Array(y1 - y0).fill(undefined);
  for (let z = z0; z < z1; z++) {
    for (let x = x0; x < x1; x++) {
      let above = read.blockAt(x, y1, z);
      for (let y = y1 - 1; y >= y0; y--) {
        const id = read.blockAt(x, y, z);
        if (above === 0 && bearsSlope(read, id, [x, y, z])) {
          found[y - y0] = boxWith(found[y - y0], [x, y, z]);
        }
        above = id;
      }
    }
  }
  return found;
};

/** Open air, flagged for `RampRead['holds']`: block id 0 is air in every registry. */
const AIR_FLAG = Uint8Array.of(1);

const bearingIds = new WeakMap<RampRead['blocks'], Uint8Array>();

/** The blocks a slope can form on, flagged by runtime id for `RampRead['holds']`; see `bearsSlope`. */
const slopeBearing = (blocks: RampRead['blocks']): Uint8Array => {
  let flags = bearingIds.get(blocks);
  if (!flags) {
    flags = Uint8Array.from(blocks, (block) => Number(block.solid === true && (block.rampLength ?? 0) > 0));
    bearingIds.set(blocks, flags);
  }
  return flags;
};

/**
 * Whether `box` may hold ground that bears a slope, as far as its read's `holds` tells without reading each cell: a
 * block a slope can form on, and open air somewhere in the cells one above the box's. False only where
 * `bearingGround` finds none, so a field that skips such a box equals one built over it.
 */
const mayBear = (read: RampRead, { min, max }: RampBox): boolean =>
  !read.holds ||
  (read.holds({ min, max }, slopeBearing(read.blocks)) &&
    read.holds({ min: [min[0], min[1] + 1, min[2]], max: [max[0], max[1] + 1, max[2]] }, AIR_FLAG));

/** Whether the block `id` in a cell under open air is ground a slope can form on. */
const bearsSlope = (read: RampRead, id: number, [x, y, z]: Readonly<Vec3>): boolean => {
  const ground = read.blocks[id];
  return ground?.solid === true && (ground.rampLength ?? 0) > 0 && !read.hard(x, y, z) && !read.hard(x, y + 1, z);
};

/** The least box of one level holding `box`, if any, and the cell. */
const boxWith = (box: RampBox | undefined, [x, y, z]: Readonly<Vec3>): RampBox =>
  box
    ? {
        min: [Math.min(box.min[0], x), y, Math.min(box.min[2], z)],
        max: [Math.max(box.max[0], x + 1), y + 1, Math.max(box.max[2], z + 1)],
      }
    : { min: [x, y, z], max: [x + 1, y + 1, z + 1] };

const classifyColumn = (
  read: RampRead,
  [x, y, z]: Vec3,
  level: { ground: Int8Array; takesFrom: Int32Array; raised: Uint8Array; raisedIds: Int32Array },
  at: number,
): void => {
  if (!solidAt(read, x, y, z)) {
    return;
  }
  const above = read.blockAt(x, y + 1, z);
  if (above === 0) {
    level.ground[at] = read.hard(x, y + 1, z) ? 0 : lengthAt(read, x, y, z);
    const id = read.blockAt(x, y, z);
    level.takesFrom[at] = read.blocks[id]?.slopesFrom === 'own' ? id : FROM_ANY;
  } else if (read.blocks[above]?.solid === true && !solidAt(read, x, y + 2, z)) {
    level.raised[at] = read.hard(x, y + 1, z) ? 0 : (read.blocks[above]?.rampLength ?? 0);
    level.raisedIds[at] = above;
  }
};

/**
 * How far up a block each point of the box's corner-and-middle grid stands on flat ground at level `y`, as a fraction,
 * or undefined where nothing at the level raises a ramp. A raised column `c` lifts a point by 1 − d / L at Euclidean
 * distance d in cells, where L is the smallest of the column's ramp length, the ramp length of the ground at the point
 * and the stretch of flat ground from the nearest raised column to the nearest column that bears no ramp (a drop, a
 * wall or hard ground). The point takes the highest lift. The stretch makes a narrow terrace rise steeper over what
 * there is, so it meets the ramp below it flush. The ground at a point is every flat column that touches it, so cells
 * of differing length share one height at a shared corner, and a corner that touches hard flat ground stays on it.
 * Only raised columns whose slopes all that ground takes lift a point; see `sourceAt`.
 */
const levelRise = (read: RampRead, y: number, box: RampBox, columns: Columns) => {
  const { ground, takesFrom, raised, raisedIds } = levelColumns(read, y, columns);
  const points = [FIELD_STEPS * (box.max[0] - box.min[0]) + 1, FIELD_STEPS * (box.max[2] - box.min[2]) + 1] as const;
  const fieldOf = (wanted: (own: number, at: number) => boolean) =>
    distanceField(
      raised.map((own, at) => (wanted(own, at) ? 1 : 0)),
      columns,
      points[0],
    );
  // The nearest column N or more long stands d_N away, so the highest lift is the highest 1 − d_N / min(N, …) over N.
  // Every raised column is as long as the shortest, so the first of these is also the distance to the nearest of all.
  // Counted over the raised columns of `from` alone, or of every block for `FROM_ANY`.
  const reachesOf = (from: number) => {
    const counts = (at: number) => from === FROM_ANY || raisedIds[at] === from;
    const lengths = [...new Set(raised.filter((own, at) => own > 0 && counts(at)))].sort((a, b) => a - b);
    return lengths.map((length) => [length, fieldOf((own, at) => own >= length && counts(at))] as const);
  };
  const anyReaches = reachesOf(FROM_ANY);
  if (anyReaches.length === 0) {
    return;
  }
  const ownReaches = new Map<number, typeof anyReaches>([[FROM_ANY, anyReaches]]);
  const reachesFrom = (from: number) => {
    let reaches = ownReaches.get(from);
    if (!reaches) {
      reaches = reachesOf(from);
      ownReaches.set(from, reaches);
    }
    return reaches;
  };
  const tidy = takesFrom.some((from) => from !== FROM_ANY);
  const sourceAt = (kx: number, kz: number): number => (tidy ? sourceOf(takesFrom, columns, kx, kz) : FROM_ANY);
  const bare = fieldOf((own, at) => own === 0 && ground[at]! <= 0);
  const groundAt = (kx: number, kz: number): number => {
    const [lowX, highX] = touching(kx + FIELD_STEPS * columns.margin);
    const [lowZ, highZ] = touching(kz + FIELD_STEPS * columns.margin);
    let length = Number.POSITIVE_INFINITY;
    for (let cz = lowZ; cz <= highZ; cz++) {
      for (let cx = lowX; cx <= highX; cx++) {
        const own = ground[cx + columns.spanX * cz]!;
        length = own === NOT_FLAT ? length : Math.min(length, own);
      }
    }
    return Number.isFinite(length) ? length : 0;
  };
  /** The longest run a slope may take at a point `nearest` from a raised column: the ground's ramp length, or the stretch of flat ground if shorter. */
  const limitFrom = (kx: number, kz: number, nearest: number): number =>
    Math.min(groundAt(kx, kz), nearest + bare(kx, kz));
  const rise = (kx: number, kz: number): number => {
    if (groundAt(kx, kz) === 0) {
      return 0;
    }
    const reaches = reachesFrom(sourceAt(kx, kz));
    if (reaches.length === 0) {
      return 0;
    }
    const [[, near]] = reaches as [(typeof reaches)[number]];
    const nearest = near(kx, kz);
    if (nearest === 0) {
      return 1;
    }
    const limit = limitFrom(kx, kz, nearest);
    let highest = 0;
    for (const [own, distance] of reaches) {
      highest = Math.max(highest, lift(distance === near ? nearest : distance(kx, kz), own, limit));
    }
    return highest;
  };
  // A corner node is shared by up to four cells, so each is worked out once.
  const memo = new Float64Array(points[0] * points[1]).fill(Number.NaN);
  const riseAt = (kx: number, kz: number): number => {
    const at = kx + points[0] * kz;
    if (Number.isNaN(memo[at]!)) {
      memo[at] = rise(kx, kz);
    }
    return memo[at]!;
  };
  /** The longest run a slope may take at a point, from the nearest raised column whose slopes may lift it. */
  const limitAt = (kx: number, kz: number): number => {
    const [nearest] = reachesFrom(sourceAt(kx, kz));
    return nearest ? limitFrom(kx, kz, nearest[1](kx, kz)) : 0;
  };
  return { ground, raised, raisedIds, riseAt, limitAt, sourceAt };
};

/**
 * The one raised block whose slopes may lift the point (`kx`, `kz`): `FROM_ANY` unless flat ground touching it takes
 * only its own block's, and `NO_SOURCE` where two such grounds of different blocks touch it. So a corner a verge shares
 * with tidy paving stays on the paving, as one shared with hard ground does.
 */
const sourceOf = (takesFrom: Int32Array, columns: Columns, kx: number, kz: number): number => {
  const [lowX, highX] = touching(kx + FIELD_STEPS * columns.margin);
  const [lowZ, highZ] = touching(kz + FIELD_STEPS * columns.margin);
  let source = FROM_ANY;
  for (let cz = lowZ; cz <= highZ; cz++) {
    for (let cx = lowX; cx <= highX; cx++) {
      const from = takesFrom[cx + columns.spanX * cz]!;
      if (from !== FROM_ANY && from !== source) {
        source = source === FROM_ANY ? from : NO_SOURCE;
      }
    }
  }
  return source;
};

/** How far a raised column of ramp length `own` lifts a point `distance` cells from it, where runs are capped at `limit`. */
const lift = (distance: number, own: number, limit: number): number => 1 - distance / Math.min(own, limit);

/** The first and last column whose cells touch a point `at` half cells along a row: two on a cell edge, one inside a cell. */
const touching = (at: number): readonly [number, number] => {
  const column = Math.floor(at / FIELD_STEPS);
  return [at % FIELD_STEPS === 0 ? column - 1 : column, column];
};

/**
 * The raised block whose slope lifts the middle of the cell `ix`, `iz` in the box highest, as `levelRise` takes a
 * point's rise; ties go to the lowest z and then x, so the choice is the same in any box. The columns are searched in
 * rings outward, and the search ends at the first ring too far out to lift the cell as high as one already found, so
 * most cells read only the columns next to them.
 */
const formingRaised = (level: NonNullable<ReturnType<typeof levelRise>>, columns: Columns, ix: number, iz: number) => {
  const [kx, kz] = [FIELD_STEPS * ix + 1, FIELD_STEPS * iz + 1];
  const limit = level.limitAt(kx, kz);
  const source = level.sourceAt(kx, kz);
  const best = { raise: Number.NEGATIVE_INFINITY, id: 0, ox: 0, oz: 0 };
  const consider = (ox: number, oz: number) => {
    const at = ix + columns.margin + ox + columns.spanX * (iz + columns.margin + oz);
    const own = level.raised[at]!;
    if (own === 0 || (source !== FROM_ANY && level.raisedIds[at] !== source)) {
      return;
    }
    const raise = lift(Math.hypot(Math.max(0, Math.abs(ox) - 0.5), Math.max(0, Math.abs(oz) - 0.5)), own, limit);
    if (raise > best.raise || (raise === best.raise && (oz < best.oz || (oz === best.oz && ox < best.ox)))) {
      [best.raise, best.id, best.ox, best.oz] = [raise, level.raisedIds[at]!, ox, oz];
    }
  };
  for (let ring = 0; ring <= columns.margin; ring++) {
    // A column in this ring stands at least `ring - 0.5` away, and no column lifts by more than the limit allows.
    if (limit > 0 && 1 - Math.max(0, ring - 0.5) / limit < best.raise) {
      break;
    }
    for (let oz = -ring; oz <= ring; oz++) {
      const edge = Math.abs(oz) === ring;
      for (let ox = -ring; ox <= ring; ox += edge || ring === 0 ? 1 : 2 * ring) {
        consider(ox, oz);
      }
    }
  }
  return best.id;
};

/** Where the ground block (`x`, `y`, `z`) falls in a field's `slots`, which start at the lowest row holding a cell. */
const slotOf = (
  { box: { min, max }, rows }: Pick<RampField, 'box' | 'rows'>,
  x: number,
  y: number,
  z: number,
): number => x - min[0] + (max[0] - min[0]) * (z - min[2] + (max[2] - min[2]) * (y - rows.low));

const slotsOf = (field: Pick<RampField, 'box' | 'rows' | 'cells'>): Int32Array => {
  const { box, rows, cells } = field;
  const perRow = (box.max[0] - box.min[0]) * (box.max[2] - box.min[2]);
  const slots = new Int32Array(cells.length > 0 ? perRow * (rows.high - rows.low + 1) : 0);
  cells.forEach(({ x, y, z }, at) => {
    slots[slotOf(field, x, y, z)] = at + 1;
  });
  return slots;
};

/**
 * The slopes that ease each one-block rise over the flat ground before it, for the cells of `box`. A slope forms only
 * where the raised block and the ground it covers both have a ramp length and the ground takes that block's slopes, and
 * it runs over the smaller; see `levelRise`. One height per corner node, shared by the cells around it, lets a slope be met from any angle: an outer
 * corner of a raised area rounds into a cone and an inner corner fills in. A rise of two blocks or more stays a wall.
 * Where a rise and a drop meet at a corner no one height fits the three levels, so a step of up to a block remains.
 * A cell reads only the columns within `MESH_REACH` of it, so a field built per chunk equals one built over the whole
 * window.
 */
export const rampField = (read: RampRead, box: RampBox): RampField => {
  const margin = MESH_REACH;
  const cells: RampCell[] = [];
  let levels = 0;
  const rows = { low: Number.POSITIVE_INFINITY, high: Number.NEGATIVE_INFINITY };
  for (const bearing of mayBear(read, box) ? bearingGround(read, box) : []) {
    if (!bearing) {
      continue;
    }
    levels += 1;
    const [[x0, y, z0], [x1, , z1]] = [bearing.min, bearing.max];
    const columns = {
      xStart: x0 - margin,
      zStart: z0 - margin,
      spanX: x1 - x0 + 2 * margin,
      spanZ: z1 - z0 + 2 * margin,
      margin,
    };
    const level = levelRise(read, y, bearing, columns);
    for (let z = z0; level && z < z1; z++) {
      for (let x = x0; x < x1; x++) {
        const cell = rampCell(level, columns, [x - x0, z - z0]);
        if (cell) {
          cells.push({ x, y, z, ...cell });
          [rows.low, rows.high] = [Math.min(rows.low, y), Math.max(rows.high, y)];
        }
      }
    }
  }
  return { box, cells, slots: slotsOf({ box, rows, cells }), levels, rows };
};

/** The slope over the cell `ix`, `iz` in the box, or none where it is no ramp-bearing ground or no corner stands above its top. */
const rampCell = (
  level: NonNullable<ReturnType<typeof levelRise>>,
  columns: Columns,
  [ix, iz]: readonly [number, number],
): Omit<RampCell, 'x' | 'y' | 'z'> | undefined => {
  if (level.ground[ix + columns.margin + columns.spanX * (iz + columns.margin)]! <= 0) {
    return;
  }
  const [kx, kz] = [FIELD_STEPS * ix, FIELD_STEPS * iz];
  const rises = [
    level.riseAt(kx, kz),
    level.riseAt(kx, kz + FIELD_STEPS),
    level.riseAt(kx + FIELD_STEPS, kz),
    level.riseAt(kx + FIELD_STEPS, kz + FIELD_STEPS),
  ] as const;
  if (Math.max(...rises) === 0) {
    return;
  }
  // The diagonal whose chord ends nearest the surface's own height at the cell's middle keeps a ridge's crest and a valley's floor.
  const middle = level.riseAt(kx + 1, kz + 1);
  const diagonal = Math.abs((rises[0] + rises[3]) / 2 - middle) <= Math.abs((rises[1] + rises[2]) / 2 - middle) ? 0 : 1;
  return { rises, diagonal, raised: formingRaised(level, columns, ix, iz) };
};

/** The ramp cell on the ground block at (`x`, `y`, `z`), if the field covers it and a slope lies there. */
export const rampCellAt = (field: RampField, x: number, y: number, z: number): RampCell | undefined => {
  // Ground queries call this per body and ray step, so it compares in place rather than over an array.
  const { box, rows } = field;
  const { min, max } = box;
  const inside = x >= min[0] && x < max[0] && y >= rows.low && y <= rows.high && z >= min[2] && z < max[2];
  const slot = inside ? field.slots[slotOf(field, x, y, z)]! : 0;
  return slot === 0 ? undefined : field.cells[slot - 1];
};

/** A cell's rise at (`u`, `v`) across it along x and z, on the triangle of its split that holds the point. */
const riseWithin = ({ rises, diagonal }: RampCell, u: number, v: number): number => {
  // Bodies and rays ask this many times a step, so it takes the corners by index, without an iterator.
  const { 0: h00, 1: h01, 2: h10, 3: h11 } = rises;
  if (diagonal === 0) {
    return v >= u ? h00 + (h11 - h01) * u + (h01 - h00) * v : h00 + (h10 - h00) * u + (h11 - h10) * v;
  }
  return u + v <= 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
};

/** How far a slope rises above its ground block's top at (`x`, `z`) within its cell. */
export const slopeRiseAt = (cell: RampCell, x: number, z: number): number => riseWithin(cell, x - cell.x, z - cell.z);

/**
 * A cell's highest rise over the rectangle `u0`, `v0`, `u1`, `v1` across it, from its low to its high corner. Each triangle of the split is
 * flat, so the highest point is a corner of the rectangle or where the split's diagonal crosses its edges.
 */
// biome-ignore lint/complexity/useMaxParams: bodies ask this per footprint cell on every move, so the rectangle comes as numbers, with no array made per call.
export const highestRiseOver = (cell: RampCell, u0: number, v0: number, u1: number, v1: number): number => {
  // For the same reason it builds no list of points.
  const flip = cell.diagonal !== 0;
  const riseIn = (u: number, v: number) =>
    u >= u0 && u <= u1 && v >= v0 && v <= v1 ? riseWithin(cell, u, v) : Number.NEGATIVE_INFINITY;
  return Math.max(
    riseWithin(cell, u0, v0),
    riseWithin(cell, u0, v1),
    riseWithin(cell, u1, v0),
    riseWithin(cell, u1, v1),
    riseIn(u0, flip ? 1 - u0 : u0),
    riseIn(u1, flip ? 1 - u1 : u1),
    riseIn(flip ? 1 - v0 : v0, v0),
    riseIn(flip ? 1 - v1 : v1, v1),
  );
};

/** The height, in blocks, of the ground whose top block is in row `y` at (`x`, `z`): the block's top, raised by any slope on it. */
export const surfaceHeightAt = (field: RampField, x: number, y: number, z: number): number => {
  const [cellX, cellZ] = [Math.floor(x), Math.floor(z)];
  const cell = rampCellAt(field, cellX, y, cellZ);
  return y + 1 + (cell ? riseWithin(cell, x - cellX, z - cellZ) : 0);
};

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const outward = (normal: Vec3, inside: Vec3): Vec3 =>
  dot(normal, inside) > 0 ? [-normal[0], -normal[1], -normal[2]] : normal;

/** The faces of the prism between a surface triangle and the bottom of its cell, each normal pointing out. */
const prismFaces = (triangle: readonly [Vec3, Vec3, Vec3]): StrutFace[] => {
  const [a, b, c] = triangle;
  const [ab, ac] = [sub(b, a), sub(c, a)];
  const top: Vec3 = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
  const sides = ([0, 1, 2] as const).map((corner) => {
    const [from, to, other] = [triangle[corner], triangle[(corner + 1) % 3]!, triangle[(corner + 2) % 3]!];
    const edge = sub(to, from);
    return { vertices: [from], normal: outward([edge[2], 0, -edge[0]], sub(other, from)) };
  });
  return [
    { vertices: [[0, 0, 0]], normal: [0, -1, 0] },
    { vertices: [a], normal: top[1] < 0 ? [-top[0], -top[1], -top[2]] : top },
    ...sides,
  ];
};

/** A flat piece of a slope's surface, by its corners as (x, height, z). */
export type RampTriangle = readonly [Vec3, Vec3, Vec3];

/**
 * The two triangles a slope's surface splits into along its diagonal, measured from the low corner of its ground
 * block's top in a world of `size` to a block. Each is flat where the cell's four corners are not.
 */
export const rampTriangles = (
  { rises, diagonal }: Pick<RampCell, 'rises' | 'diagonal'>,
  size: number,
): [RampTriangle, RampTriangle] => {
  const corner = (u: number, v: number): Vec3 => [u * size, rises[2 * u + v]! * size, v * size];
  const [a, b, c, d] = [corner(0, 0), corner(0, 1), corner(1, 0), corner(1, 1)];
  return diagonal === 0
    ? [
        [a, b, d],
        [a, d, c],
      ]
    : [
        [a, b, c],
        [b, d, c],
      ];
};

/** The triangles of a slope that stand above its ground block's top, which alone add to the solid the block is. */
const risingTriangles = (cell: Pick<RampCell, 'rises' | 'diagonal'>, size: number): RampTriangle[] =>
  rampTriangles(cell, size).filter((triangle) => triangle.some(([, height]) => height > 0));

/**
 * A slope's solid for a physics world, as the corner points of one convex hull per rising triangle, measured as
 * `rampTriangles` measures: the triangle's corners and a point under each on the bottom of the ground block. The block
 * fills that depth already, so reaching into it only keeps a hull's low edge from being a knife blade. A rigid body on them
 * rests on the surface the field's heights describe.
 */
export const rampPrisms = (cell: Pick<RampCell, 'rises' | 'diagonal'>, size: number): Float64Array[] =>
  risingTriangles(cell, size).map((triangle) =>
    Float64Array.from(triangle.flatMap(([x, height, z]) => [x, height, z, x, -size, z])),
  );

/**
 * A slope's solid in the open cell above its ground block, as convex pieces, one under each rising triangle down to the
 * floor of the cell, measured as `rampTriangles` measures. Unlike `rampPrisms` they stop at the floor, for a query
 * that asks of the block beneath apart.
 */
export const rampWedges = (cell: Pick<RampCell, 'rises' | 'diagonal'>, size: number): ConvexSource[] =>
  risingTriangles(cell, size).map((triangle) => {
    const vertices: Vec3[] = triangle.map(([x, height, z]) => [x, height, z]);
    // Where the surface meets the floor, the corner above and the corner below are one.
    const below = triangle.map(([x, height, z], corner) => (height > 0 ? vertices.push([x, 0, z]) - 1 : corner));
    const inside = vertices.reduce(
      (sum, vertex): Vec3 => [sum[0] + vertex[0], sum[1] + vertex[1], sum[2] + vertex[2]],
      [0, 0, 0] as Vec3,
    );
    const outwards = (face: number[]): number[] => {
      const [a, b, c] = face.map((index) => vertices[index]!);
      const [ab, ac] = [sub(b!, a!), sub(c!, a!)];
      const normal: Vec3 = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
      ];
      const away = sub(a!, [inside[0] / vertices.length, inside[1] / vertices.length, inside[2] / vertices.length]);
      return dot(normal, away) > 0 ? face : [...face].reverse();
    };
    const sides = [0, 1, 2].map((from) => {
      const to = (from + 1) % 3;
      return [...new Set([from, to, below[to]!, below[from]!])];
    });
    const faces = [[0, 1, 2], below, ...sides].filter((face) => face.length > 2);
    return { vertices, faces: faces.map(outwards) };
  });

/** A slope's hit belongs to its ground block, the block beneath the cell it fills. */
const GROUND: Vec3 = [0, -1, 0];

/**
 * The slope's solid in the open cell above its ground block, for `raycast` in that cell's own coordinates: the two
 * prisms under the cell's surface triangles, so a ray meets the same surface the field's heights describe. A hit
 * belongs to the ground block, so damage and digging on a slope go to it. A ray that starts under the surface passes
 * through the slope it starts in, so whatever rests or is held there is not stopped where it stands.
 */
export const rampRayShape = (cell: RampCell): RayShape => {
  const shapes = risingTriangles(cell, 1).map((triangle) => convexShape(prismFaces(triangle)));
  return (origin, direction, maximum) => {
    const [u, y, v] = origin;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1 && y >= 0 && y < riseWithin(cell, u, v)) {
      return;
    }
    let nearest: ReturnType<RayShape>;
    for (const shape of shapes) {
      const hit = shape(origin, direction, maximum);
      if (hit && (!nearest || hit.distance < nearest.distance)) {
        nearest = hit;
      }
    }
    return nearest && { ...nearest, owner: GROUND };
  };
};
