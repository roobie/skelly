// The geometry of a chunk's slopes, for the mesher: what replaces each ramp cell's flat top, the walls that close a
// slope where nothing meets it, and what stays of the faces a slope lies against. The mesher gives it colour and light.

import { CHUNK, type Vec3 } from './coords.ts';
import type { RampCell, RampField } from './rampSurface.ts';

/** What the slopes of one chunk read of it, in chunk-local coordinates. */
export interface RampMeshInput {
  /** The chunk's ramp field, covering at least the ground one cell past its sides and below it. */
  readonly field: RampField;
  readonly blockAt: (x: number, y: number, z: number) => number;
  /** Whether the block at a cell draws its face toward open air as a full square, which a slope then covers. */
  readonly closes: (x: number, y: number, z: number) => boolean;
  /** The shade at a corner (`x`, `z`) of the top of the ground block in row `y`; a merge keeps it unchanged. */
  readonly shade: (x: number, y: number, z: number) => number;
}

/** A flat, convex piece of slope, drawn in the look of the ground block it lies on. */
export interface SlopePolygon {
  /** Chunk-local, in order around the polygon. */
  readonly points: readonly Vec3[];
  /** A direction the polygon faces out toward, which its winding follows. */
  readonly facing: Vec3;
  /** The ground block, and the raised block its colour blends toward. */
  readonly ground: number;
  readonly raised: number;
  /** The ground block's top: a point's height above it is how far its colour has blended. */
  readonly base: number;
}

/** The part of a solid block's side face that stays above a slope lying against it. */
export interface TrimmedFace {
  /** The block, chunk-local. */
  readonly cell: Vec3;
  /** The face's outward normal, toward the slope. */
  readonly facing: Vec3;
  /** Chunk-local, in order around the remaining part. */
  readonly points: readonly Vec3[];
}

export interface RampMesh {
  readonly slopes: SlopePolygon[];
  readonly trims: TrimmedFace[];
}

/** The (x, z) offset within a cell of each corner of `RampCell.rises`. */
const CORNERS = [
  [0, 0],
  [0, 1],
  [1, 0],
  [1, 1],
] as const;

/** A cell's four sides: the step to the neighbour across it, and that edge's two corners as indices into `rises`. */
const SIDES = [
  { dx: -1, dz: 0, corners: [0, 1] },
  { dx: 1, dz: 0, corners: [2, 3] },
  { dx: 0, dz: -1, corners: [0, 2] },
  { dx: 0, dz: 1, corners: [1, 3] },
] as const;

type Side = (typeof SIDES)[number];

/** Whether `cell`'s slope stands above its ground anywhere along `side`, so a block face there is partly covered. */
const risesAlong = (cell: RampCell, { corners }: Side): boolean =>
  cell.rises[corners[0]]! > 0 || cell.rises[corners[1]]! > 0;

/** The bit for the side of a cell that steps by (`dx`, `dz`) to its neighbour, in `risingSides`. */
export const sideBit = (dx: number, dz: number): number =>
  1 << SIDES.findIndex((side) => side.dx === dx && side.dz === dz);

/**
 * A bit per side where `cell`'s slope rises: a solid block across such a side shows only the part of its face above
 * the slope, while across any other side the slope leaves its face whole.
 */
export const risingSides = (cell: RampCell): number =>
  SIDES.reduce((bits, side, at) => (risesAlong(cell, side) ? bits | (1 << at) : bits), 0);

const UP: Vec3 = [0, 1, 0];

const inChunk = (x: number, y: number, z: number): boolean =>
  x >= 0 && x < CHUNK && y >= 0 && y < CHUNK && z >= 0 && z < CHUNK;

/** `points` without any point equal to the one before it, around the loop. */
const distinct = (points: readonly Vec3[]): Vec3[] =>
  points.filter((point, at) => {
    const before = points[(at + points.length - 1) % points.length]!;
    return point.some((value, axis) => value !== before[axis]);
  });

/** One pass over a chunk's ramp cells: what it reads, the cells already drawn into a merged quad, and what it emits. */
interface Walk {
  readonly input: RampMeshInput;
  readonly at: (x: number, y: number, z: number) => RampCell | undefined;
  readonly drawn: Set<RampCell>;
  readonly mesh: RampMesh;
}

/**
 * A chunk's slopes. Each ramp cell's top is two triangles split on its field's diagonal, at its corner heights. A cell
 * level along one axis is one plane, so a run of such cells along it with the same heights, blocks and shade is drawn
 * as one quad: a straight bank stays cheap, while a cone's cells are level along neither axis and stay per cell. A
 * slope beside open ground gets a wall down to its own ground, which closes the step left where three levels meet; a
 * slope against a solid block leaves only the part of that block's face above it.
 */
export const rampMesh = (input: RampMeshInput): RampMesh => {
  const byCell = new Map<string, RampCell>();
  for (const cell of input.field.cells.values()) {
    byCell.set(`${cell.x},${cell.y},${cell.z}`, cell);
  }
  const walk: Walk = {
    input,
    at: (x, y, z) => byCell.get(`${x},${y},${z}`),
    drawn: new Set(),
    mesh: { slopes: [], trims: [] },
  };
  for (const cell of byCell.values()) {
    if (inChunk(cell.x, cell.y, cell.z) && !walk.drawn.has(cell)) {
      walk.mesh.slopes.push(...slopeTop(walk, cell));
    }
    for (const side of SIDES) {
      closeSide(walk, cell, side);
    }
  }
  return walk.mesh;
};

/** The top of `cell`, merged with the cells after it along an axis it is level on; marks every cell it covers. */
const slopeTop = (walk: Walk, cell: RampCell): SlopePolygon[] => {
  const { x, y, z, rises } = cell;
  const top = y + 1;
  const look = { facing: UP, ground: walk.input.blockAt(x, y, z), raised: cell.raised, base: top };
  walk.drawn.add(cell);
  const [h00, h01, h10, h11] = rises;
  const axis = levelAxis(cell);
  if (axis === undefined) {
    const [p00, p01, p10, p11] = CORNERS.map(([cx, cz], corner): Vec3 => [x + cx, top + rises[corner]!, z + cz]) as [
      Vec3,
      Vec3,
      Vec3,
      Vec3,
    ];
    const triangles =
      cell.diagonal === 0
        ? [
            [p00, p01, p11],
            [p00, p11, p10],
          ]
        : [
            [p00, p01, p10],
            [p01, p11, p10],
          ];
    return triangles.map((triangle) => ({ ...look, points: triangle }));
  }
  const length = mergedRun(walk, cell, axis);
  const [ex, ez] = axis === 'z' ? [1, length] : [length, 1];
  const points: Vec3[] = [
    [x, top + h00, z],
    [x, top + h01, z + ez],
    [x + ex, top + h11, z + ez],
    [x + ex, top + h10, z],
  ];
  return [{ ...look, points }];
};

/** The axis along which a cell's top keeps one height at each end, so it is one plane; z first where both hold. */
const levelAxis = ({ rises: [h00, h01, h10, h11] }: RampCell): 'x' | 'z' | undefined => {
  if (h00 === h01 && h10 === h11) {
    return 'z';
  }
  return h00 === h10 && h01 === h11 ? 'x' : undefined;
};

/** How many cells from `cell` along `axis` draw as one quad, marking those after it as drawn. */
const mergedRun = ({ input, at, drawn }: Walk, cell: RampCell, axis: 'x' | 'z') => {
  const { x, y, z } = cell;
  const [sx, sz] = axis === 'z' ? [0, 1] : [1, 0];
  /** The shade at both corners of the run's cross-section `step` cells along it. */
  const shades = (step: number) => [
    input.shade(x + sx * step, y, z + sz * step),
    input.shade(x + sx * step + sz, y, z + sz * step + sx),
  ];
  const [first, second] = shades(0);
  const unshaded = (step: number) => {
    const [a, b] = shades(step);
    return a === first && b === second;
  };
  const ground = input.blockAt(x, y, z);
  let length = 1;
  while (unshaded(length)) {
    const next = at(x + sx * length, y, z + sz * length);
    const fits =
      next !== undefined &&
      !drawn.has(next) &&
      inChunk(next.x, next.y, next.z) &&
      next.raised === cell.raised &&
      next.rises.every((rise, corner) => rise === cell.rises[corner]) &&
      input.blockAt(next.x, next.y, next.z) === ground &&
      unshaded(length + 1);
    if (!fits) {
      break;
    }
    drawn.add(next);
    length += 1;
  }
  return length;
};

const floor = (point: Vec3, height: number): Vec3 => [point[0], height, point[2]];

/**
 * Closes one side of `cell`. A neighbouring slope shares the edge's heights and needs nothing. A solid block keeps the
 * part of its face above the slope, drawn by the chunk that holds the block, or its whole face where the slope does not
 * rise along that side. Anything else gets a wall from the ground's top up to the slope, drawn by the chunk that holds
 * the slope.
 */
const closeSide = ({ input, at, mesh }: Walk, cell: RampCell, side: Side): void => {
  const { dx, dz, corners } = side;
  const { x, y, z, rises } = cell;
  const top = y + 1;
  const [nx, nz] = [x + dx, z + dz];
  if (at(nx, y, nz)) {
    return;
  }
  const [a, b] = corners.map((corner): Vec3 => {
    const [cx, cz] = CORNERS[corner];
    return [x + cx, top + rises[corner]!, z + cz];
  }) as [Vec3, Vec3];
  if (input.closes(nx, top, nz)) {
    const points = distinct([a, b, floor(b, top + 1), floor(a, top + 1)]);
    if (risesAlong(cell, side) && inChunk(nx, top, nz) && points.length >= 3) {
      mesh.trims.push({ cell: [nx, top, nz], facing: [-dx, 0, -dz], points });
    }
    return;
  }
  const points = distinct([floor(a, top), floor(b, top), b, a]);
  if (inChunk(x, y, z) && points.length >= 3) {
    mesh.slopes.push({ points, facing: [dx, 0, dz], ground: input.blockAt(x, y, z), raised: cell.raised, base: top });
  }
};
