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

/** The voxel patch plus the ramp cells that spread each one-block rise over the ground before it. */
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
}

export type TerrainPatch = VoxelPatch | HeightfieldPatch | RampPatch;

/**
 * How many cells of flat run-up one block of rise is spread over, where the ground allows; the length that drove best. A low
 * car's bumper overhang is longer than a one-cell ramp, so the approach angle must be gentler than 45 degrees for the
 * bumper to clear it.
 */
export const DEFAULT_RAMP_RUN_CELLS = 8;

/** The run lengths worth trying: 1 is the one-cell ramp, and a run past the top is longer than any run-up worth building. */
export const RAMP_RUN_CELLS_RANGE = { min: 1, max: 8 } as const;

/** Numbers per cell in `RampPatch.ramps`. */
export const RAMP_CELL_FLOATS = 8;

/** How far past the voxel patch's reads a ramp cell looks: a cell on the window's top row checks the block over a raised neighbour's top. */
const RAMP_READ_ABOVE_BLOCKS = 1;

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

/** A square of columns from (`xStart`, `zStart`), `span` along each side. */
interface Square {
  readonly xStart: number;
  readonly zStart: number;
  readonly span: number;
}

/** The highest solid block of each column of a square, and one below the window when a column has no solid block in it. */
const topBlocks = (source: TerrainSource, { y0, height }: Window, { xStart, zStart, span }: Square) => {
  const tops = new Int32Array(span * span);
  for (let iz = 0; iz < span; iz++) {
    for (let ix = 0; ix < span; ix++) {
      let top = y0 - 1;
      for (let y = y0 + height - 1; y >= y0; y--) {
        if (source.solid(xStart + ix, y, zStart + iz)) {
          top = y;
          break;
        }
      }
      tops[ix + span * iz] = top;
    }
  }
  return tops;
};

/** What a column is to the ground at one level: a flat exposed top there, one block higher, or neither (a drop, a wall or an overhang). */
const COLUMN_OTHER = 0;
const COLUMN_FLAT = 1;
const COLUMN_RAISED = 2;

/** Read from the column's own blocks, so a roof or canopy far above it changes nothing. */
const columnClasses = (source: TerrainSource, y: number, { xStart, zStart, span }: Square) => {
  const classes = new Uint8Array(span * span);
  for (let iz = 0; iz < span; iz++) {
    for (let ix = 0; ix < span; ix++) {
      const [x, z] = [xStart + ix, zStart + iz];
      if (!source.solid(x, y, z)) {
        continue;
      }
      if (!source.solid(x, y + 1, z)) {
        classes[ix + span * iz] = COLUMN_FLAT;
      } else if (!source.solid(x, y + 2, z)) {
        classes[ix + span * iz] = COLUMN_RAISED;
      }
    }
  }
  return classes;
};

/** Points per cell edge in a distance field: the cell's corners and its middle. */
const FIELD_STEPS = 2;

/** The columns within `reach` half cells of a point `at` half cells along the square, each with its squared gap in half cells. */
const nearbyColumns = (at: number, span: number, reach: number): [number, number][] => {
  const out: [number, number][] = [];
  const first = Math.max(0, Math.floor((at - reach) / FIELD_STEPS) - 1);
  const last = Math.min(span - 1, Math.ceil((at + reach) / FIELD_STEPS));
  for (let column = first; column <= last; column++) {
    const gap = Math.max(FIELD_STEPS * column - at, 0, at - FIELD_STEPS * column - FIELD_STEPS);
    if (gap <= reach) {
      out.push([column, gap * gap]);
    }
  }
  return out;
};

/** For each row, the squared half-cell distance along x from each point to the nearest column of `mask` in that row. */
const squaredAlongRows = (mask: Uint8Array, span: number, points: number, reach: number) => {
  const alongRow = new Float64Array(span * points).fill(Number.POSITIVE_INFINITY);
  for (let k = 0; k < points; k++) {
    for (const [column, squared] of nearbyColumns(k + reach, span, reach)) {
      for (let row = 0; row < span; row++) {
        if (mask[column + span * row]) {
          alongRow[k + points * row] = Math.min(alongRow[k + points * row]!, squared);
        }
      }
    }
  }
  return alongRow;
};

/**
 * The distance in cells from each point of the window's corner-and-middle grid to the nearest point of the nearest
 * column in `mask`, `Infinity` past `runCells` along either axis. It runs along rows and then down columns, so each point looks at
 * 2 * `runCells` columns twice, not at every column in reach.
 */
const distanceField = (mask: Uint8Array, span: number, points: number, runCells: number) => {
  const reach = FIELD_STEPS * runCells;
  const alongRow = squaredAlongRows(mask, span, points, reach);
  const field = new Float64Array(points * points).fill(Number.POSITIVE_INFINITY);
  for (let kz = 0; kz < points; kz++) {
    for (const [row, squared] of nearbyColumns(kz + reach, span, reach)) {
      for (let kx = 0; kx < points; kx++) {
        field[kx + points * kz] = Math.min(field[kx + points * kz]!, alongRow[kx + points * row]! + squared);
      }
    }
  }
  return field.map((squared) => Math.sqrt(squared) / FIELD_STEPS);
};

/**
 * How far up a block a point of the window stands on flat ground at level `y`, as a fraction, or undefined where
 * nothing is raised within reach. It is 1 on a raised column's edge and 0 on the edge of the flat ground, a drop or a
 * wall, and between them linear over the shorter of that stretch and `runCells`. Where the flat ground is wide it is
 * the plain slope of `runCells`; where it is narrow the rise is steeper over what there is, so a terrace of a stair
 * meets the ramp below it flush.
 */
const levelRise = (
  source: TerrainSource,
  y: number,
  window: Window,
  runCells: number,
): ((px: number, pz: number) => number) | undefined => {
  const square = { xStart: window.x0 - runCells, zStart: window.z0 - runCells, span: window.width + 2 * runCells };
  const classes = columnClasses(source, y, square);
  if (!classes.includes(COLUMN_RAISED)) {
    return undefined;
  }
  const points = FIELD_STEPS * window.width + 1;
  const fieldOf = (wanted: number) =>
    distanceField(
      classes.map((column) => (column === wanted ? 1 : 0)),
      square.span,
      points,
      runCells,
    );
  const [high, low] = [fieldOf(COLUMN_RAISED), fieldOf(COLUMN_OTHER)];
  return (px, pz) => {
    const at = Math.round(FIELD_STEPS * (px - window.x0)) + points * Math.round(FIELD_STEPS * (pz - window.z0));
    const [near, stretch] = [high[at]!, high[at]! + low[at]!];
    return near === 0 ? 1 : Math.max(0, 1 - near / Math.min(runCells, stretch));
  };
};

/** A ramp cell's `RAMP_CELL_FLOATS` numbers, or none where no corner of the cell at (`x`, `y`, `z`) stands above its top. */
const rampCell = (
  [x, y, z]: readonly [number, number, number],
  rise: (px: number, pz: number) => number,
  cellMetres: number,
): number[] => {
  const [h00, h01, h10, h11] = [rise(x, z), rise(x, z + 1), rise(x + 1, z), rise(x + 1, z + 1)].map(
    (fraction) => fraction * cellMetres,
  ) as [number, number, number, number];
  if (Math.max(h00, h01, h10, h11) === 0) {
    return [];
  }
  // The diagonal whose chord ends nearest the surface's own height at the cell's middle keeps a ridge's crest and a valley's floor.
  const middle = rise(x + 0.5, z + 0.5) * cellMetres;
  const diagonal = Math.abs((h00 + h11) / 2 - middle) <= Math.abs((h01 + h10) / 2 - middle) ? 0 : 1;
  return [x, y, z, diagonal, h00, h01, h10, h11];
};

/**
 * The voxel patch plus ramps that spread each one-block rise over the flat ground before it. Every node of a cell's
 * corner grid stands above the cell's top by a share of one block set by its Euclidean distance in cells to the
 * nearest column exactly one block higher and to the nearest column that is no flat ground at the cell's level (see
 * `levelRise`). One height per node, shared by the cells around it, lets a ramp be approached from any angle: a corner
 * of a raised area rounds into a cone and an inner corner fills in, where one wedge per direction leaves side faces and
 * gaps. A node on the raised column's edge stands at its top and a node on a drop's edge at the cell's own top, so
 * the ramp meets the raised block, and the ramp of the lower ground below a drop, flush: a stair's terrace of any width
 * has no lip. Two raised sides give the valley the ground has, since each node follows its nearest column. A rise of
 * two blocks or more gets no ramp and stays a wall. A column counts as flat or raised from its own blocks, so
 * a canopy overhead does not remove a ramp. It reads the live cells only, so a dug hole or a placed block grows or
 * loses its ramps like any other terrain.
 */
const rampPatch = (source: TerrainSource, centre: WindowCentre, reach: PatchReach): RampPatch => {
  const runCells = reach.rampRunCells ?? DEFAULT_RAMP_RUN_CELLS;
  const window = windowOf(source, centre, reach);
  const { cells, cellMetres, reads } = voxelPatch(source, centre, reach);
  const levels = new Map<number, ReturnType<typeof levelRise>>();
  const ramps: number[] = [];
  for (let i = 0; i < cells.length; i += 3) {
    const cell = [cells[i]!, cells[i + 1]!, cells[i + 2]!] as const;
    if (source.solid(cell[0], cell[1] + 1, cell[2])) {
      continue;
    }
    if (!levels.has(cell[1])) {
      levels.set(cell[1], levelRise(source, cell[1], window, runCells));
    }
    const rise = levels.get(cell[1]);
    if (rise) {
      ramps.push(...rampCell(cell, rise, cellMetres));
    }
  }
  const aside = runCells - 1;
  return {
    kind: 'ramps',
    cells,
    cellMetres,
    ramps: Float64Array.from(ramps),
    reads: {
      min: [reads.min[0] - aside, reads.min[1], reads.min[2] - aside],
      max: [reads.max[0] + aside, reads.max[1] + RAMP_READ_ABOVE_BLOCKS, reads.max[2] + aside],
    },
  };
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
  const tops = topBlocks(source, window, { xStart: x0 - kernel, zStart: z0 - kernel, span });
  const nodes = width + 1;
  const heights = new Float64Array(nodes * nodes);
  for (let column = 0; column < nodes; column++) {
    for (let row = 0; row < nodes; row++) {
      let sum = 0;
      for (let dz = 0; dz < 2 * kernel; dz++) {
        for (let dx = 0; dx < 2 * kernel; dx++) {
          sum += (tops[column + dx + span * (row + dz)]! + 1) * s;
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
    for (let at = 0; at < patch.ramps.length; at += RAMP_CELL_FLOATS) {
      for (const triangle of rampTriangles(patch, at)) {
        colliders.push(api.ColliderDesc.convexHull(prismPoints(triangle, patch.ramps[at + 1]! * size))!);
      }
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
