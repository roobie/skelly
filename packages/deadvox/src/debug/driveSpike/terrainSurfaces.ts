import { MESH_REACH, type RampRead, rampField, solidAt } from '@skelly/engine/world';

import type { RapierApi } from '../../core/rapier.ts';

/** A box of blocks: `min` inclusive, `max` exclusive. */
export interface BlockWindow {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/**
 * What the spike reads of the world: the terrain's blocks, without parked vehicles or other furniture, whatever holds
 * them. Block types rather than solidity alone, because a block's type sets the ramp it raises.
 */
export interface TerrainSource extends Omit<RampRead, 'hard'> {
  readonly blockSize: number;
  /** The lowest block row the world has; a query below it is outside the world. */
  readonly minBlockY: number;
  /** Calls `changed` with the blocks that may have changed, when an edit or a column arrival lands. */
  readonly watch: (changed: (blocks: BlockWindow) => void) => () => void;
}

/**
 * How many blocks each side of a heightfield node its height averages over: the node is the mean of the column tops
 * within this many blocks, so 1 is the four columns that meet at the corner. A wider kernel rounds off block-sized
 * steps and ridges, at the price of cutting corners and lifting pits. At least 1: a kernel of 0 averages no columns.
 * @internal Exported for tests.
 */
export const HEIGHTFIELD_KERNEL_BLOCKS = 1;

/** The terrain colliders the spike compares, in the order the debug action cycles them. */
export const SURFACE_KINDS = ['voxels', 'heightfield', 'ramps'] as const;

export type SurfaceKind = (typeof SURFACE_KINDS)[number];

/** Where a window of terrain is centred, in metres. */
export interface WindowCentre {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface PatchBase {
  /** Every block the patch was built from, so an edit inside it means the patch is stale. */
  readonly reads: BlockWindow;
}

export interface VoxelPatch extends PatchBase {
  readonly kind: 'voxels';
  /** Block coordinates, three per cell: the solid cells with a face open to air. */
  readonly cells: Int32Array;
  readonly cellMetres: number;
}

export interface HeightfieldPatch extends PatchBase {
  readonly kind: 'heightfield';
  /** Ground heights in metres at the grid's nodes, `heights[column * (rows + 1) + row]`. */
  readonly heights: Float64Array;
  /** Cells along z. */
  readonly rows: number;
  /** Cells along x. */
  readonly columns: number;
  readonly spacingMetres: number;
  /** The grid's lower corner in metres. */
  readonly originX: number;
  readonly originZ: number;
}

/** The voxel patch plus the slopes that ease each one-block rise over the ground before it. */
export interface RampPatch extends PatchBase {
  readonly kind: 'ramps';
  readonly cells: Int32Array;
  readonly cellMetres: number;
  /**
   * `RAMP_CELL_FLOATS` numbers per ramp cell: the block coordinates of the cell it sits on, which diagonal splits it
   * (0 joins the corners (0, 0) and (1, 1), 1 joins (0, 1) and (1, 0)), and how far each corner node stands above the
   * cell's top in metres, for the corners (0, 0), (0, 1), (1, 0), (1, 1) as (x, z) offsets.
   */
  readonly ramps: Float64Array;
  /** The box's levels the field checked for ground that bears a slope, a read or two per column each. */
  readonly checkedLevels: number;
  /** The checked levels whose ground bears a slope, which the field read its reach for; see `rampField`. */
  readonly levels: number;
}

export type TerrainPatch = VoxelPatch | HeightfieldPatch | RampPatch;

/** Numbers per cell in `RampPatch.ramps`. */
export const RAMP_CELL_FLOATS = 8;

/** How far above its box a ramp patch reads: a cell on the box's top row checks the two blocks over a raised neighbour's ground. */
const RAMP_READ_ABOVE_BLOCKS = 2;

/** How far the terrain colliders reach from the car. */
export interface PatchReach {
  readonly halfMetres: number;
  readonly belowMetres: number;
  readonly aboveMetres: number;
}

/** A box's extent along each axis, in blocks. */
const extentOf = ({ min, max }: BlockWindow): [number, number, number] => [
  max[0] - min[0],
  max[1] - min[1],
  max[2] - min[2],
];

/**
 * The box's cells plus one all round, as 1 for solid. Below the world's floor counts as solid without asking the
 * source, so the floor's own cells are not open underneath.
 */
const solidGrid = (source: TerrainSource, box: BlockWindow) => {
  const [width, height, depth] = extentOf(box);
  const [x0, y0, z0] = box.min;
  const stride = width + 2;
  const layer = stride * (depth + 2);
  const solid = new Uint8Array(layer * (height + 2));
  for (let iy = 0; iy < height + 2; iy++) {
    const y = y0 + iy - 1;
    for (let iz = 0; iz < depth + 2; iz++) {
      for (let ix = 0; ix < stride; ix++) {
        const filled = y < source.minBlockY || solidAt(source, x0 + ix - 1, y, z0 + iz - 1);
        solid[ix + stride * iz + layer * iy] = filled ? 1 : 0;
      }
    }
  }
  return { solid, stride, layer };
};

/**
 * The solid cells of a box that a body can touch. Cells wholly inside the ground are left out: they cannot touch
 * anything and would only widen the collider. Whether a cell is buried is read across the box's faces, so a cell's
 * presence depends on the world alone and not on which box it was built in.
 */
const voxelPatch = (source: TerrainSource, box: BlockWindow): VoxelPatch => exposedCells(source, box).patch;

/**
 * The voxel patch of a box, and the box's rows that hold a solid cell under a cell that is not solid, which are the
 * only rows where ground can bear a slope; undefined where no row does.
 */
const exposedCells = (source: TerrainSource, box: BlockWindow) => {
  const [width, height, depth] = extentOf(box);
  const [x0, y0, z0] = box.min;
  // The grid carries one extra cell all round, so every face test reads it instead of querying the world again.
  const grid = solidGrid(source, box);
  const { solid, stride, layer } = grid;
  const cells: number[] = [];
  for (let iy = 1; iy <= height; iy++) {
    for (let iz = 1; iz <= depth; iz++) {
      for (let ix = 1; ix <= width; ix++) {
        const at = ix + stride * iz + layer * iy;
        const buried =
          solid[at - 1] &&
          solid[at + 1] &&
          solid[at - stride] &&
          solid[at + stride] &&
          solid[at - layer] &&
          solid[at + layer];
        if (solid[at] && !buried) {
          cells.push(x0 + ix - 1, y0 + iy - 1, z0 + iz - 1);
        }
      }
    }
  }
  const patch: VoxelPatch = {
    kind: 'voxels',
    cells: Int32Array.from(cells),
    cellMetres: source.blockSize,
    reads: {
      min: [x0 - 1, y0 - 1, z0 - 1],
      max: [box.max[0] + 1, box.max[1] + 1, box.max[2] + 1],
    },
  };
  return { patch, topped: toppedRows(grid, box) };
};

/** The first and past-the-last rows of `box` holding a solid cell of `grid` under one that is not solid. */
const toppedRows = (
  { solid, stride, layer }: ReturnType<typeof solidGrid>,
  box: BlockWindow,
): [number, number] | undefined => {
  const [width, height, depth] = extentOf(box);
  let rows: [number, number] | undefined;
  for (let iy = 1; iy <= height; iy++) {
    for (let iz = 1; iz <= depth; iz++) {
      for (let ix = 1; ix <= width; ix++) {
        const at = ix + stride * iz + layer * iy;
        if (solid[at] && !solid[at + layer]) {
          const y = box.min[1] + iy - 1;
          rows = [rows?.[0] ?? y, y + 1];
        }
      }
    }
  }
  return rows;
};

/** A rectangle of columns from (`xStart`, `zStart`), `spanX` along x and `spanZ` along z. */
interface Columns {
  readonly xStart: number;
  readonly zStart: number;
  readonly spanX: number;
  readonly spanZ: number;
}

/** The highest solid block of each column within the box's rows, and one below them when a column has none there. */
const topBlocks = (source: TerrainSource, { min, max }: BlockWindow, { xStart, zStart, spanX, spanZ }: Columns) => {
  const tops = new Int32Array(spanX * spanZ);
  for (let iz = 0; iz < spanZ; iz++) {
    for (let ix = 0; ix < spanX; ix++) {
      let top = min[1] - 1;
      for (let y = max[1] - 1; y >= min[1]; y--) {
        if (solidAt(source, xStart + ix, y, zStart + iz)) {
          top = y;
          break;
        }
      }
      tops[ix + spanX * iz] = top;
    }
  }
  return tops;
};

/**
 * The spike marks no player work, so every cell eases as natural ground does; player marks join the source with the
 * rest of the ground's wiring in #2147.
 */
const NO_HARD_CELLS = (): boolean => false;

/**
 * The voxel patch plus the slopes of the game's own ramp surface over its cells, so the car drives the surface the
 * game draws and walks; see `packages/engine/src/core/rampSurface.ts`, `rampField`. Each slope reads the columns
 * within `MESH_REACH` of its cell, which therefore count as inside what the patch was built from. The field covers
 * only the rows the voxels show a solid cell under an open one, since no other row holds ground a slope lies on, so a
 * buried or open-air piece costs no more than its voxels.
 */
const rampPatch = (source: TerrainSource, box: BlockWindow): RampPatch => {
  const {
    patch: { cells, cellMetres, reads },
    topped,
  } = exposedCells(source, box);
  const read = { blocks: source.blocks, blockAt: source.blockAt, hard: NO_HARD_CELLS };
  const field =
    topped && rampField(read, { min: [box.min[0], topped[0], box.min[2]], max: [box.max[0], topped[1], box.max[2]] });
  const ramps: number[] = [];
  for (const { x, y, z, diagonal, rises } of field?.cells.values() ?? []) {
    ramps.push(x, y, z, diagonal, ...rises.map((rise) => rise * cellMetres));
  }
  return {
    kind: 'ramps',
    cells,
    cellMetres,
    ramps: Float64Array.from(ramps),
    checkedLevels: topped ? topped[1] - topped[0] : 0,
    levels: field?.levels ?? 0,
    reads: {
      min: [box.min[0] - MESH_REACH, reads.min[1], box.min[2] - MESH_REACH],
      max: [box.max[0] + MESH_REACH, box.max[1] + RAMP_READ_ABOVE_BLOCKS, box.max[2] + MESH_REACH],
    },
  };
};

/**
 * The ground as one height per node of a block-corner grid over the box's columns. A column's top is its highest
 * solid block within the box's rows; a node averages the tops of the columns within `HEIGHTFIELD_KERNEL_BLOCKS` of its
 * corner. It reads the same live cells as the voxels, so stamped features and edits show in it, but one height per
 * column cannot show an overhang or a tunnel.
 */
const heightfieldPatch = (source: TerrainSource, box: BlockWindow): HeightfieldPatch => {
  const [width, , depth] = extentOf(box);
  const [x0, , z0] = box.min;
  const s = source.blockSize;
  const kernel = HEIGHTFIELD_KERNEL_BLOCKS;
  const spanX = width + 2 * kernel;
  const tops = topBlocks(source, box, { xStart: x0 - kernel, zStart: z0 - kernel, spanX, spanZ: depth + 2 * kernel });
  const heights = new Float64Array((width + 1) * (depth + 1));
  for (let column = 0; column <= width; column++) {
    for (let row = 0; row <= depth; row++) {
      let sum = 0;
      for (let dz = 0; dz < 2 * kernel; dz++) {
        for (let dx = 0; dx < 2 * kernel; dx++) {
          sum += (tops[column + dx + spanX * (row + dz)]! + 1) * s;
        }
      }
      heights[column * (depth + 1) + row] = sum / (4 * kernel * kernel);
    }
  }
  return {
    kind: 'heightfield',
    heights,
    rows: depth,
    columns: width,
    spacingMetres: s,
    originX: x0 * s,
    originZ: z0 * s,
    reads: {
      min: [x0 - kernel, box.min[1], z0 - kernel],
      max: [box.max[0] + kernel, box.max[1], box.max[2] + kernel],
    },
  };
};

const PATCH_BUILDERS: Record<SurfaceKind, (source: TerrainSource, box: BlockWindow) => TerrainPatch> = {
  voxels: voxelPatch,
  heightfield: heightfieldPatch,
  ramps: rampPatch,
};

/** The surface `kind` over the blocks of `box`. */
export const patchOf = (kind: SurfaceKind, source: TerrainSource, box: BlockWindow): TerrainPatch =>
  PATCH_BUILDERS[kind](source, box);

/**
 * The corners of a ramp cell's two triangles, `at` its first index in `patch.ramps`, each as three (x, y, z) points on
 * the cell's surface. The triangles split the cell along its stored diagonal, so each is planar where the four corners
 * are not.
 */
export const rampTriangles = (patch: RampPatch, at: number): [Float64Array, Float64Array] => {
  const size = patch.cellMetres;
  const [x, y, z, diagonal, h00, h01, h10, h11] = Array.from(
    { length: RAMP_CELL_FLOATS },
    (_, k) => patch.ramps[at + k]!,
  ) as [number, number, number, number, number, number, number, number];
  const top = (y + 1) * size;
  const corner = (cx: number, cz: number, rise: number) => [(x + cx) * size, top + rise, (z + cz) * size];
  const [a, b, c, d] = [corner(0, 0, h00), corner(0, 1, h01), corner(1, 0, h10), corner(1, 1, h11)] as [
    number[],
    number[],
    number[],
    number[],
  ];
  return (
    diagonal === 0
      ? [
          [a, b, d],
          [a, d, c],
        ]
      : [
          [a, b, c],
          [b, d, c],
        ]
  ).map((triangle) => Float64Array.from(triangle.flat())) as [Float64Array, Float64Array];
};

/** The points of a triangular prism under a ramp triangle: its three surface points and a point under each at `bottom`, the bottom face of the ramp cell's own block, which the voxels already fill, so the far edge is not a knife blade. */
const prismPoints = (triangle: Float64Array, bottom: number): Float64Array => {
  const points: number[] = [];
  for (let corner = 0; corner < 3; corner++) {
    const [px, py, pz] = [triangle[corner * 3]!, triangle[corner * 3 + 1]!, triangle[corner * 3 + 2]!];
    points.push(px, py, pz, px, bottom, pz);
  }
  return Float64Array.from(points);
};

/**
 * A voxel collider over `cells`, block coordinates three per cell. Rapier's voxel grid puts cell `i` at
 * `[i * size, (i + 1) * size]`, as blocks are.
 */
export const voxelColliderDesc = (api: Pick<RapierApi, 'ColliderDesc'>, cells: Int32Array, cellMetres: number) =>
  api.ColliderDesc.voxels(cells, { x: cellMetres, y: cellMetres, z: cellMetres });

/**
 * The static colliders a patch adds besides its voxel cells, which all patches share in one voxel collider: a
 * heightfield, or a ramp's prisms.
 */
export const pieceColliders = (
  api: Pick<RapierApi, 'ColliderDesc'>,
  patch: TerrainPatch,
): InstanceType<RapierApi['ColliderDesc']>[] => {
  if (patch.kind === 'heightfield') {
    const width = patch.columns * patch.spacingMetres;
    const depth = patch.rows * patch.spacingMetres;
    // Rapier lays the heights out as `rows` along z and `columns` along x, centred on the collider's origin.
    return [
      api.ColliderDesc.heightfield(patch.rows, patch.columns, patch.heights, {
        x: width,
        y: 1,
        z: depth,
      }).setTranslation(patch.originX + width / 2, 0, patch.originZ + depth / 2),
    ];
  }
  if (patch.kind === 'voxels') {
    return [];
  }
  const prisms: InstanceType<RapierApi['ColliderDesc']>[] = [];
  for (let at = 0; at < patch.ramps.length; at += RAMP_CELL_FLOATS) {
    for (const triangle of rampTriangles(patch, at)) {
      prisms.push(api.ColliderDesc.convexHull(prismPoints(triangle, patch.ramps[at + 1]! * patch.cellMetres))!);
    }
  }
  return prisms;
};

/** Whether an edit to `changed` could alter what `patch` was built from. */
export const patchReads = (patch: TerrainPatch, changed: BlockWindow): boolean =>
  [0, 1, 2].every((axis) => changed.min[axis]! < patch.reads.max[axis]! && patch.reads.min[axis]! < changed.max[axis]!);
