import { MESH_REACH, type RampRead, rampField, solidAt, rampTriangles as surfaceTriangles } from '@skelly/engine/world';

import type { RapierApi } from '../core/rapier.ts';
import { TERRAIN_GROUPS } from './collisionGroups.ts';

/** A box of blocks: `min` inclusive, `max` exclusive. */
export interface BlockWindow {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/**
 * What the colliders read of the world: the terrain's blocks, without parked vehicles or other furniture, whatever holds
 * them. Block types rather than solidity alone, because a block's type sets the ramp it raises.
 */
export interface TerrainSource extends Omit<RampRead, 'hard'> {
  readonly blockSize: number;
  /** The lowest block row the world has; a query below it is outside the world. */
  readonly minBlockY: number;
  /** Calls `changed` with the blocks that may have changed, when an edit or a column arrival lands. */
  readonly watch: (changed: (blocks: BlockWindow) => void) => () => void;
}

/** Where a window of terrain is centred, in metres. */
export interface WindowCentre {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** The ground of one box: its voxel cells, and the slopes that ease each one-block rise over the ground before it. */
export interface TerrainPatch {
  /** Every block the patch was built from, so an edit inside it means the patch is stale. */
  readonly reads: BlockWindow;
  /** Block coordinates, three per cell: the solid cells with a face open to air. */
  readonly cells: Int32Array;
  readonly cellMetres: number;
  /**
   * `RAMP_CELL_FLOATS` numbers per ramp cell: the block coordinates of the cell it sits on, which diagonal splits it
   * (0 joins the corners (0, 0) and (1, 1), 1 joins (0, 1) and (1, 0)), and how far each corner node stands above the
   * cell's top in blocks, for the corners (0, 0), (0, 1), (1, 0), (1, 1) as (x, z) offsets: a field's cell as it is.
   */
  readonly ramps: Float64Array;
  /** The box's levels the field checked for ground that bears a slope, a read or two per column each. */
  readonly checkedLevels: number;
  /** The checked levels whose ground bears a slope, which the field read its reach for; see `rampField`. */
  readonly levels: number;
}

/** Numbers per cell in `TerrainPatch.ramps`. */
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
 * The solid cells of a box that a body can touch, the box they were read from, and the box's rows that hold a solid
 * cell under a cell that is not solid, which are the only rows where ground can bear a slope; undefined where no row
 * does. Cells wholly inside the ground are left out: they cannot touch anything and would only widen the collider.
 * Whether a cell is buried is read across the box's faces, so a cell's presence depends on the world alone and not on
 * which box it was built in.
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
  return { cells: Int32Array.from(cells), topped: toppedRows(grid, box) };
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

/**
 * The colliders read no player work, so every cell eases as natural ground does; see
 * `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`, "Decision".
 */
const NO_HARD_CELLS = (): boolean => false;

/**
 * Every block the patch of `box` is built from: its own cells and their neighbours, and the columns within reach of a
 * slope on them.
 */
export const readsOf = ({ min, max }: BlockWindow): BlockWindow => ({
  min: [min[0] - MESH_REACH, min[1] - 1, min[2] - MESH_REACH],
  max: [max[0] + MESH_REACH, max[1] + RAMP_READ_ABOVE_BLOCKS, max[2] + MESH_REACH],
});

/**
 * The ground of `box`: its voxel cells plus the slopes of the game's own ramp surface over them, so the car drives the
 * surface the game draws and walks; see `packages/engine/src/core/rampSurface.ts`, `rampField`. Each slope reads the
 * columns within `MESH_REACH` of its cell, which therefore count as inside what the patch was built from. The field
 * covers only the rows the voxels show a solid cell under an open one, since no other row holds ground a slope lies
 * on, so a buried or open-air piece costs no more than its voxels.
 */
export const patchOf = (source: TerrainSource, box: BlockWindow): TerrainPatch => {
  const { cells, topped } = exposedCells(source, box);
  const read = { blocks: source.blocks, blockAt: source.blockAt, hard: NO_HARD_CELLS };
  const field =
    topped && rampField(read, { min: [box.min[0], topped[0], box.min[2]], max: [box.max[0], topped[1], box.max[2]] });
  const ramps: number[] = [];
  for (const { x, y, z, diagonal, rises } of field?.cells ?? []) {
    ramps.push(x, y, z, diagonal, ...rises);
  }
  return {
    cells,
    cellMetres: source.blockSize,
    ramps: Float64Array.from(ramps),
    checkedLevels: topped ? topped[1] - topped[0] : 0,
    levels: field?.levels ?? 0,
    reads: readsOf(box),
  };
};

/**
 * The ramp cell whose first index in `patch.ramps` is `at`: the slope's shape as the game's surface gives it, and the
 * low corner of its ground block's top in metres, which that shape is measured from.
 */
const rampCellOf = (patch: TerrainPatch, at: number) => {
  const [x, y, z, diagonal, ...rises] = Array.from({ length: RAMP_CELL_FLOATS }, (_, k) => patch.ramps[at + k]!) as [
    number,
    number,
    number,
    0 | 1,
    number,
    number,
    number,
    number,
  ];
  const size = patch.cellMetres;
  return { rises, diagonal, origin: [x * size, (y + 1) * size, z * size] as const };
};

/** The corners of a ramp cell's two surface triangles, `at` its first index in `patch.ramps`, each as three (x, y, z) points in metres. */
export const rampTriangles = (patch: TerrainPatch, at: number): [Float64Array, Float64Array] => {
  const cell = rampCellOf(patch, at);
  return surfaceTriangles(cell, patch.cellMetres).map((triangle) =>
    Float64Array.from(triangle.flatMap((corner) => corner.map((value, axis) => value + cell.origin[axis]!))),
  ) as [Float64Array, Float64Array];
};

/**
 * A voxel collider over `cells`, block coordinates three per cell. Rapier's voxel grid puts cell `i` at
 * `[i * size, (i + 1) * size]`, as blocks are.
 */
export const voxelColliderDesc = (api: Pick<RapierApi, 'ColliderDesc'>, cells: Int32Array, cellMetres: number) =>
  api.ColliderDesc.voxels(cells, { x: cellMetres, y: cellMetres, z: cellMetres }).setCollisionGroups(TERRAIN_GROUPS);

/**
 * The static colliders a patch adds besides its voxel cells, which all patches share in one voxel collider: the surface
 * of its slopes as one triangle mesh, or none where it has no slope. One mesh, because the solver's saved state holds
 * every collider whole, and a solid hull per slope triangle made a moving car's save too large; see
 * `packages/deadvox/docs/vehicles.md`, "The game's vehicle physics".
 */
export const pieceColliders = (
  api: Pick<RapierApi, 'ColliderDesc' | 'TriMeshFlags'>,
  patch: TerrainPatch,
): InstanceType<RapierApi['ColliderDesc']>[] => {
  const corners: number[] = [];
  for (let at = 0; at < patch.ramps.length; at += RAMP_CELL_FLOATS) {
    const [, top] = rampCellOf(patch, at).origin;
    for (const triangle of rampTriangles(patch, at)) {
      // A flat one lies on its ground block's top, which the voxels already are.
      if (Math.max(triangle[1]!, triangle[4]!, triangle[7]!) > top) {
        corners.push(...triangle);
      }
    }
  }
  if (corners.length === 0) {
    return [];
  }
  const indices = Uint32Array.from({ length: corners.length / 3 }, (_, corner) => corner);
  return [
    api.ColliderDesc.trimesh(
      Float64Array.from(corners),
      indices,
      // Without it a body catches on the edges between the triangles; it also joins their shared corners.
      api.TriMeshFlags.FIX_INTERNAL_EDGES,
    ).setCollisionGroups(TERRAIN_GROUPS),
  ];
};

/** Whether an edit to `changed` could alter what `patch` was built from. */
export const patchReads = (patch: TerrainPatch, changed: BlockWindow): boolean =>
  [0, 1, 2].every((axis) => changed.min[axis]! < patch.reads.max[axis]! && patch.reads.min[axis]! < changed.max[axis]!);
