import { countText } from '@skelly/engine/text';

import type { RapierApi } from '../../core/rapier.ts';

/** A box of blocks: `min` inclusive, `max` exclusive. */
export interface BlockWindow {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** What the spike reads of the world: the simulation's own terrain, never what chunk meshing has made resident. */
export interface TerrainSource {
  readonly blockSize: number;
  /** The lowest block row the world has; a query below it is outside the world. */
  readonly minBlockY: number;
  /** Raw terrain solidity at a block, without parked vehicles or other furniture. */
  readonly solid: (x: number, y: number, z: number) => boolean;
  /** Calls `changed` with the blocks whose solidity may have changed, when an edit or a column arrival lands. */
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

/** A surface as a drive is labelled: the ramps surface names its run length, since that shapes what the car met. */
export const surfaceName = (kind: SurfaceKind, rampRunCells: number): string =>
  kind === 'ramps' ? `ramps, ${countText(rampRunCells)} ${rampRunCells === 1 ? 'cell' : 'cells'}` : kind;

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

/** The voxel patch plus the wedges that spread each one-block rise over its flat run-up. */
export interface RampPatch extends PatchBase {
  readonly kind: 'ramps';
  readonly cells: Int32Array;
  readonly cellMetres: number;
  /**
   * `RAMP_WEDGE_INTS` per wedge: the block coordinates of the cell it sits on, an index into `RAMP_DIRECTIONS` for the
   * way it rises, how many cells the rise still is from this one's near edge (0 beside the rise), and how many cells
   * the whole ramp spans.
   */
  readonly wedges: Int32Array;
}

export type TerrainPatch = VoxelPatch | HeightfieldPatch | RampPatch;

/**
 * The four ways a wedge can rise, as block offsets. Diagonal neighbours do not count: a rise there is not across a face.
 * @internal Exported for tests.
 */
export const RAMP_DIRECTIONS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * How many cells of flat run-up one block of rise is spread over, where the ground allows, until it is tuned. A low
 * car's bumper overhang is longer than a one-cell wedge, so the approach angle must be gentler than 45 degrees for the
 * bumper to clear it.
 */
export const DEFAULT_RAMP_RUN_CELLS = 4;

/** The run lengths worth trying: 1 is the one-cell wedge, and a run past the top is longer than any run-up worth building. */
export const RAMP_RUN_CELLS_RANGE = { min: 1, max: 8 } as const;

/** Ints per wedge in `RampPatch.wedges`. */
export const RAMP_WEDGE_INTS = 6;

/** How far past the voxel patch's reads a wedge looks: the voxel reads end one block above the window, and a wedge on its top row checks the block over its neighbour's top. */
const RAMP_READ_ABOVE_BLOCKS = 1;

/**
 * How far past the window a wedge reads sideways. A window cell's wedge belongs to a rise up to `runCells - 1`
 * cells away, and an edit anywhere along that way changes it, so the reads reach that far. The run behind the
 * rise, which `runBehind` reads backwards, stays inside the window's own reads and the voxel reads' extra cell.
 */
const rampReadAsideCells = (runCells: number): number => runCells - 1;

/** How far a patch reaches from its centre, and how far its centre may lag the car before it is rebuilt. */
export interface PatchReach {
  readonly halfMetres: number;
  readonly belowMetres: number;
  readonly aboveMetres: number;
  /** The cells the ramps surface spreads a one-block rise over; `DEFAULT_RAMP_RUN_CELLS` when absent. */
  readonly rampRunCells?: number;
}

/** The blocks both surfaces cover around `centre`, in whole blocks and never below the world's floor. */
const windowOf = (source: TerrainSource, centre: WindowCentre, reach: PatchReach) => {
  const s = source.blockSize;
  const half = Math.ceil(reach.halfMetres / s);
  const y0 = Math.max(source.minBlockY, Math.floor((centre.y - reach.belowMetres) / s));
  const top = Math.floor((centre.y + reach.aboveMetres) / s);
  return {
    x0: Math.floor(centre.x / s) - half,
    z0: Math.floor(centre.z / s) - half,
    y0,
    width: 2 * half + 1,
    height: Math.max(1, top - y0),
  };
};

type Window = ReturnType<typeof windowOf>;

/** The window's cells plus one all round, as 1 for solid. Below the window counts as solid and above it as air. */
const solidGrid = (source: TerrainSource, { x0, y0, z0, width, height }: Window) => {
  const stride = width + 2;
  const layer = stride * stride;
  const solid = new Uint8Array(layer * (height + 2));
  for (let iy = 0; iy < height + 2; iy++) {
    for (let iz = 0; iz < stride; iz++) {
      for (let ix = 0; ix < stride; ix++) {
        const filled = iy === 0 || source.solid(x0 + ix - 1, y0 + iy - 1, z0 + iz - 1);
        solid[ix + stride * iz + layer * iy] = filled ? 1 : 0;
      }
    }
  }
  return { solid, stride, layer };
};

/**
 * The solid cells around `centre` that a body can touch. Cells wholly inside the ground are left out: they cannot
 * touch anything and would only widen the collider.
 */
const voxelPatch = (source: TerrainSource, centre: WindowCentre, reach: PatchReach): VoxelPatch => {
  const window = windowOf(source, centre, reach);
  const { x0, z0, y0, width, height } = window;
  // The grid carries one extra cell all round, so every face test reads it instead of querying the world again.
  const { solid, stride, layer } = solidGrid(source, window);
  const at = (ix: number, iy: number, iz: number): number => ix + stride * iz + layer * iy;
  const cells: number[] = [];
  for (let iy = 1; iy <= height; iy++) {
    for (let iz = 1; iz <= width; iz++) {
      for (let ix = 1; ix <= width; ix++) {
        const buried = [
          at(ix - 1, iy, iz),
          at(ix + 1, iy, iz),
          at(ix, iy - 1, iz),
          at(ix, iy + 1, iz),
          at(ix, iy, iz - 1),
          at(ix, iy, iz + 1),
        ].every((neighbour) => solid[neighbour]);
        if (solid[at(ix, iy, iz)] && !buried) {
          cells.push(x0 + ix - 1, y0 + iy - 1, z0 + iz - 1);
        }
      }
    }
  }
  return {
    kind: 'voxels',
    cells: Int32Array.from(cells),
    cellMetres: source.blockSize,
    reads: { min: [x0 - 1, y0, z0 - 1], max: [x0 + width + 1, y0 + height + 1, z0 + width + 1] },
  };
};

interface Cell {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const exposedTop = (source: TerrainSource, { x, y, z }: Cell): boolean =>
  source.solid(x, y, z) && !source.solid(x, y + 1, z);

/** Whether the column across the face of the exposed top at (`x`, `y`, `z`) is exactly one block higher. */
const risesAcross = (source: TerrainSource, { x, y, z }: Cell, [dx, dz]: readonly [number, number]) =>
  source.solid(x + dx, y, z + dz) && source.solid(x + dx, y + 1, z + dz) && !source.solid(x + dx, y + 2, z + dz);

/** The cells of flat, exposed top that run away from the rise starting at the cell beside it, up to `runCells`. */
const runBehind = (source: TerrainSource, runCells: number, beside: Cell, [dx, dz]: readonly [number, number]) => {
  let cells = 1;
  while (cells < runCells && exposedTop(source, { ...beside, x: beside.x - cells * dx, z: beside.z - cells * dz })) {
    cells += 1;
  }
  return cells;
};

/**
 * The voxel patch with the climb up each one-block rise spread over the flat cells before it: a run of up to
 * `runCells` cells, each a wedge whose top rises linearly to the rise's top edge. A short run-up gives a steeper
 * ramp over the cells that exist. One run per higher neighbour, not one hull over all the raised edges: two raised sides
 * then give the valley the ground has, where a joint hull would fill it to a box. A rise of two or more blocks gets no
 * wedge and stays a wall. It reads the live cells only, so a dug hole or a placed block grows or loses its wedges like
 * any other terrain.
 */
const rampPatch = (source: TerrainSource, centre: WindowCentre, reach: PatchReach): RampPatch => {
  const rampRunCells = reach.rampRunCells ?? DEFAULT_RAMP_RUN_CELLS;
  const { cells, cellMetres, reads } = voxelPatch(source, centre, reach);
  const wedges: number[] = [];
  for (let i = 0; i < cells.length; i += 3) {
    const [x, y, z] = [cells[i]!, cells[i + 1]!, cells[i + 2]!];
    if (source.solid(x, y + 1, z)) {
      continue;
    }
    RAMP_DIRECTIONS.forEach((way, direction) => {
      for (let index = 0; index < rampRunCells; index++) {
        const beside = { x: x + index * way[0], y, z: z + index * way[1] };
        if (!exposedTop(source, beside)) {
          return;
        }
        if (risesAcross(source, beside, way)) {
          wedges.push(x, y, z, direction, index, runBehind(source, rampRunCells, beside, way));
          return;
        }
      }
    });
  }
  const aside = rampReadAsideCells(rampRunCells);
  return {
    kind: 'ramps',
    cells,
    cellMetres,
    wedges: Int32Array.from(wedges),
    reads: {
      min: [reads.min[0] - aside, reads.min[1], reads.min[2] - aside],
      max: [reads.max[0] + aside, reads.max[1] + RAMP_READ_ABOVE_BLOCKS, reads.max[2] + aside],
    },
  };
};

/** The top of each column of a `span` square from (`xStart`, `zStart`), in metres; the window's floor when a column has no solid block. */
const columnTops = (
  source: TerrainSource,
  { y0, height }: Window,
  [xStart, zStart]: readonly [number, number],
  span: number,
) => {
  const tops = new Float64Array(span * span);
  for (let iz = 0; iz < span; iz++) {
    for (let ix = 0; ix < span; ix++) {
      let top = y0;
      for (let y = y0 + height - 1; y >= y0; y--) {
        if (source.solid(xStart + ix, y, zStart + iz)) {
          top = y + 1;
          break;
        }
      }
      tops[ix + span * iz] = top * source.blockSize;
    }
  }
  return tops;
};

/**
 * The ground as one height per node of a block-corner grid over the same footprint the voxels cover. A column's top
 * is its highest solid block in the window; a node averages the tops of the columns within `HEIGHTFIELD_KERNEL_BLOCKS`
 * of its corner. It reads the same live cells as the voxels, so stamped features and edits show in it, but one height
 * per column cannot show an overhang or a tunnel.
 */
const heightfieldPatch = (source: TerrainSource, centre: WindowCentre, reach: PatchReach): HeightfieldPatch => {
  const window = windowOf(source, centre, reach);
  const { x0, z0, y0, width, height } = window;
  const s = source.blockSize;
  const kernel = HEIGHTFIELD_KERNEL_BLOCKS;
  const span = width + 2 * kernel;
  const tops = columnTops(source, window, [x0 - kernel, z0 - kernel], span);
  const nodes = width + 1;
  const heights = new Float64Array(nodes * nodes);
  for (let column = 0; column < nodes; column++) {
    for (let row = 0; row < nodes; row++) {
      let sum = 0;
      for (let dz = 0; dz < 2 * kernel; dz++) {
        for (let dx = 0; dx < 2 * kernel; dx++) {
          sum += tops[column + dx + span * (row + dz)]!;
        }
      }
      heights[column * nodes + row] = sum / (4 * kernel * kernel);
    }
  }
  return {
    kind: 'heightfield',
    heights,
    rows: width,
    columns: width,
    spacingMetres: s,
    originX: x0 * s,
    originZ: z0 * s,
    reads: {
      min: [x0 - kernel, y0, z0 - kernel],
      max: [x0 + width + kernel, y0 + height, z0 + width + kernel],
    },
  };
};

const PATCH_BUILDERS: Record<
  SurfaceKind,
  (source: TerrainSource, centre: WindowCentre, reach: PatchReach) => TerrainPatch
> = {
  voxels: voxelPatch,
  heightfield: heightfieldPatch,
  ramps: rampPatch,
};

export const terrainPatch = (
  kind: SurfaceKind,
  source: TerrainSource,
  centre: WindowCentre,
  reach: PatchReach,
): TerrainPatch => PATCH_BUILDERS[kind](source, centre, reach);

/**
 * The points of one wedge, `at` its first index in `patch.wedges`, as xyz pairs of a bottom and a top point per corner:
 * the cell's top face, tilted so it climbs its share of one block along the edge it rises toward, and a block of depth
 * under it so the far edge is not a knife blade. The depth lies inside the cell below, which the voxels already fill.
 */
export const wedgePoints = (patch: RampPatch, at: number): Float64Array => {
  const size = patch.cellMetres;
  const [x, y, z, direction, index, run] = Array.from({ length: RAMP_WEDGE_INTS }, (_, k) => patch.wedges[at + k]!) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const [dx, dz] = RAMP_DIRECTIONS[direction]!;
  const top = (y + 1) * size;
  const heightAt = (cellsFromRise: number) => top + size * (1 - cellsFromRise / run);
  const points: number[] = [];
  for (const cx of [0, 1]) {
    for (const cz of [0, 1]) {
      const nearRise = (dx === 0 || cx === (dx > 0 ? 1 : 0)) && (dz === 0 || cz === (dz > 0 ? 1 : 0));
      points.push(
        (x + cx) * size,
        top - size,
        (z + cz) * size,
        (x + cx) * size,
        heightAt(nearRise ? index : index + 1),
        (z + cz) * size,
      );
    }
  }
  return Float64Array.from(points);
};

/** The static colliders for a patch. Rapier's voxel grid puts cell `i` at `[i * size, (i + 1) * size]`, as blocks are. */
export const patchColliders = (api: Pick<RapierApi, 'ColliderDesc'>, patch: TerrainPatch) => {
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
  const size = patch.cellMetres;
  const colliders = [api.ColliderDesc.voxels(patch.cells, { x: size, y: size, z: size })];
  if (patch.kind === 'ramps') {
    for (let at = 0; at < patch.wedges.length; at += RAMP_WEDGE_INTS) {
      colliders.push(api.ColliderDesc.convexHull(wedgePoints(patch, at))!);
    }
  }
  return colliders;
};

/** Whether an edit to `changed` could alter what `patch` was built from. */
export const patchReads = (patch: TerrainPatch, changed: BlockWindow): boolean =>
  [0, 1, 2].every((axis) => changed.min[axis]! < patch.reads.max[axis]! && patch.reads.min[axis]! < changed.max[axis]!);

/** Whether a point stays well inside the patch built around `centre`, so the car has not outrun its terrain. */
export const patchCovers = (built: WindowCentre, at: WindowCentre, reach: PatchReach, marginMetres: number): boolean =>
  Math.abs(at.x - built.x) <= reach.halfMetres - marginMetres &&
  Math.abs(at.z - built.z) <= reach.halfMetres - marginMetres &&
  at.y - built.y >= marginMetres - reach.belowMetres &&
  at.y - built.y <= reach.aboveMetres - marginMetres;
