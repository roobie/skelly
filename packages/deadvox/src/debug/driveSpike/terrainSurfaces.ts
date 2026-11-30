import type { RapierApi } from '../../core/rapier.ts';

/** What the spike reads of the world: the simulation's own terrain, never what chunk meshing has made resident. */
export interface TerrainSource {
  readonly blockSize: number;
  /** Raw terrain solidity at a block, without parked vehicles or other furniture. */
  readonly solid: (x: number, y: number, z: number) => boolean;
  /** The ground's continuous height in metres, before the block rounding the voxels carry. */
  readonly smoothGroundAt: (xm: number, zm: number) => number;
}

export type SurfaceKind = 'voxels' | 'heightfield';

/** Where a window of terrain is centred, in metres. */
export interface WindowCentre {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface VoxelPatch {
  readonly kind: 'voxels';
  /** Block coordinates, three per cell: the solid cells with a face open to air. */
  readonly cells: Int32Array;
  readonly cellMetres: number;
}

export interface HeightfieldPatch {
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

export type TerrainPatch = VoxelPatch | HeightfieldPatch;

/** How far a patch reaches from its centre, and how far its centre may lag the car before it is rebuilt. */
export interface PatchReach {
  readonly halfMetres: number;
  readonly belowMetres: number;
  readonly aboveMetres: number;
}

/**
 * The solid cells around `centre` that a body can touch. Cells wholly inside the ground are left out: they cannot
 * touch anything and would only widen the collider. Below the window counts as solid and above it as air.
 */
export const voxelPatch = (source: TerrainSource, centre: WindowCentre, reach: PatchReach): VoxelPatch => {
  const s = source.blockSize;
  const half = Math.ceil(reach.halfMetres / s);
  const x0 = Math.floor(centre.x / s) - half;
  const z0 = Math.floor(centre.z / s) - half;
  const y0 = Math.floor((centre.y - reach.belowMetres) / s);
  const width = 2 * half + 1;
  const height = Math.ceil((reach.belowMetres + reach.aboveMetres) / s);
  // The grid carries one extra cell all round, so every face test reads it instead of querying the world again.
  const stride = width + 2;
  const layer = stride * stride;
  const solid = new Uint8Array(layer * (height + 2));
  const at = (ix: number, iy: number, iz: number): number => ix + stride * iz + layer * iy;
  for (let iy = 0; iy < height + 2; iy++) {
    for (let iz = 0; iz < stride; iz++) {
      for (let ix = 0; ix < stride; ix++) {
        const belowWindow = iy === 0;
        const filled = belowWindow || source.solid(x0 + ix - 1, y0 + iy - 1, z0 + iz - 1);
        solid[at(ix, iy, iz)] = filled ? 1 : 0;
      }
    }
  }
  const cells: number[] = [];
  for (let iy = 1; iy <= height; iy++) {
    for (let iz = 1; iz <= width; iz++) {
      for (let ix = 1; ix <= width; ix++) {
        if (!solid[at(ix, iy, iz)]) {
          continue;
        }
        const buried =
          solid[at(ix - 1, iy, iz)] &&
          solid[at(ix + 1, iy, iz)] &&
          solid[at(ix, iy - 1, iz)] &&
          solid[at(ix, iy + 1, iz)] &&
          solid[at(ix, iy, iz - 1)] &&
          solid[at(ix, iy, iz + 1)];
        if (!buried) {
          cells.push(x0 + ix - 1, y0 + iy - 1, z0 + iz - 1);
        }
      }
    }
  }
  return { kind: 'voxels', cells: Int32Array.from(cells), cellMetres: s };
};

/** The smooth ground sampled on a grid one block apart, snapped to whole blocks so a rebuild lands on the same nodes. */
export const heightfieldPatch = (source: TerrainSource, centre: WindowCentre, reach: PatchReach): HeightfieldPatch => {
  const spacing = source.blockSize;
  const cells = 2 * Math.ceil(reach.halfMetres / spacing);
  const originX = (Math.round(centre.x / spacing) - cells / 2) * spacing;
  const originZ = (Math.round(centre.z / spacing) - cells / 2) * spacing;
  const heights = new Float64Array((cells + 1) * (cells + 1));
  for (let column = 0; column <= cells; column++) {
    for (let row = 0; row <= cells; row++) {
      heights[column * (cells + 1) + row] = source.smoothGroundAt(
        originX + column * spacing,
        originZ + row * spacing,
      );
    }
  }
  return { kind: 'heightfield', heights, rows: cells, columns: cells, spacingMetres: spacing, originX, originZ };
};

export const terrainPatch = (
  kind: SurfaceKind,
  source: TerrainSource,
  centre: WindowCentre,
  reach: PatchReach,
): TerrainPatch => (kind === 'voxels' ? voxelPatch(source, centre, reach) : heightfieldPatch(source, centre, reach));

/** The static collider for a patch. Rapier's voxel grid puts cell `i` at `[i * size, (i + 1) * size]`, as blocks are. */
export const patchCollider = (api: Pick<RapierApi, 'ColliderDesc'>, patch: TerrainPatch) => {
  if (patch.kind === 'voxels') {
    const size = patch.cellMetres;
    return api.ColliderDesc.voxels(patch.cells, { x: size, y: size, z: size });
  }
  const width = patch.columns * patch.spacingMetres;
  const depth = patch.rows * patch.spacingMetres;
  // Rapier lays the heights out as `rows` along z and `columns` along x, centred on the collider's origin.
  return api.ColliderDesc.heightfield(patch.rows, patch.columns, patch.heights, { x: width, y: 1, z: depth })
    .setTranslation(patch.originX + width / 2, 0, patch.originZ + depth / 2);
};

/** Whether a point stays well inside the patch built around `centre`, so the car has not outrun its terrain. */
export const patchCovers = (
  built: WindowCentre,
  at: WindowCentre,
  reach: PatchReach,
  marginMetres: number,
): boolean =>
  Math.abs(at.x - built.x) <= reach.halfMetres - marginMetres &&
  Math.abs(at.z - built.z) <= reach.halfMetres - marginMetres &&
  at.y - built.y >= marginMetres - reach.belowMetres &&
  at.y - built.y <= reach.aboveMetres - marginMetres;
