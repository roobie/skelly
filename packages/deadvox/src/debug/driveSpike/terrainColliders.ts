import { compareCodeUnits } from '@skelly/engine/packs';
import { MESH_REACH } from '@skelly/engine/world';
import type { RapierApi } from '../../core/rapier.ts';
import type { SpikeWorldHandle } from './contactModel.ts';
import {
  type BlockWindow,
  type PatchReach,
  patchOf,
  patchReads,
  pieceColliders,
  RAMP_CELL_FLOATS,
  type SurfaceKind,
  type TerrainPatch,
  type TerrainSource,
  voxelColliderDesc,
  type WindowCentre,
} from './terrainSurfaces.ts';

type Collider = ReturnType<SpikeWorldHandle['createCollider']>;

/**
 * The side of a terrain piece in blocks. A piece is the unit an update gathers, so a smaller one spreads a crossing
 * into new ground more finely; but every ramp piece reads the columns the ramp surface reaches around it, so a smaller
 * one also reads more of its neighbours' ground over again. As wide as that reach, an edit dirties a piece and at most
 * its neighbours.
 *
 * @internal Exported for tests, which edit on tile lines.
 */
export const TILE_BLOCKS = MESH_REACH;

/**
 * How many tiles from the one holding the car's centre a piece is built in the step it is needed, its budget or not,
 * along x, y and z: no part of a car may meet ground that has no collider. The longest build reaches past the next
 * tile along the ground, and none reaches past it up or down; a row that enters the window above or below the car is
 * left to the budget.
 */
const NEAR_TILES = [2, 1, 2] as const;

/**
 * How much building one step may do, in pieces' worth of block reads (see `workOf`), nearest the car first; the rest
 * wait for later steps. A step that overspends, on one dear piece or on pieces the car needed at once, leaves the next
 * steps that much less, so the steps one slow frame carries together spend about this much each. It is a measure of
 * work rather than of pieces because a piece with ramps costs several of open air, so a count of pieces let a step
 * that met the ground cost several times one that did not. It keeps up with what a car faster than any the spike
 * drives brings into the window over ground stepped at nearly every column, so pieces near the car are not left to be
 * built at once. A count rather than a time keeps the colliders a function of the steps alone, so a replay builds
 * them alike.
 *
 * @internal Exported for tests, which hold a run of steps to it.
 */
export const WORK_PER_STEP = 35;

/**
 * How many exposed cells, and how many ramp cells, cost as much as reading a piece's blocks. A ramp cell costs its
 * share of the ramp field and two convex hulls.
 */
const CELLS_PER_WORK = 32;
const RAMPS_PER_WORK = 8;

/**
 * What a ramp piece's field costs beyond its voxels, per level: checking a level for ground that bears a slope reads
 * one or two blocks a column, about one level's share of a piece's reads, and a level with such ground reads every
 * column within its reach.
 */
const WORK_PER_CHECKED_LEVEL = 1 / TILE_BLOCKS;
const WORK_PER_RAMP_LEVEL = 1.5;

/** What gathering `patch` and making its colliders cost, in pieces' worth of block reads. @internal Exported for tests. */
export const workOf = (patch: TerrainPatch): number => {
  if (patch.kind === 'heightfield') {
    return 1 + patch.heights.length / CELLS_PER_WORK;
  }
  const voxels = 1 + patch.cells.length / 3 / CELLS_PER_WORK;
  if (patch.kind === 'voxels') {
    return voxels;
  }
  const field = patch.checkedLevels * WORK_PER_CHECKED_LEVEL + patch.levels * WORK_PER_RAMP_LEVEL;
  return voxels + field + patch.ramps.length / RAMP_CELL_FLOATS / RAMPS_PER_WORK;
};

/**
 * Why the terrain colliders changed: the car crossed into new pieces (travel), an edit landed in what a piece was
 * built from (edit), or the world was set up or changed under the car (other).
 */
export type RebuildCause = 'travel' | 'edit' | 'other';

/** What the colliders are built for: the surface and the window around the car. */
export interface TerrainSpec {
  readonly kind: SurfaceKind;
  readonly centre: WindowCentre;
  readonly reach: PatchReach;
}

/** One change to the terrain colliders and its real time, split between gathering the pieces and the colliders. */
export interface TerrainUpdate {
  readonly cause: RebuildCause;
  readonly collectRealMs: number;
  readonly collidersRealMs: number;
  /** How many pieces were gathered, and how many dropped: one rebuilt for an edit counts in both. */
  readonly built: number;
  readonly dropped: number;
  /** How many of the gathered pieces lie near the car, where a ray cast before the next step would miss them. */
  readonly near: number;
  /** How many pieces of the window still wait for a later step. */
  readonly waiting: number;
  /** The blocks the window covers once every piece is built. */
  readonly window: BlockWindow;
}

const tileOf = (block: number) => Math.floor(block / TILE_BLOCKS);

/** The tile holding a point, in tile coordinates. */
const tileAt = (source: TerrainSource, { x, y, z }: WindowCentre): [number, number, number] => [
  tileOf(Math.floor(x / source.blockSize)),
  tileOf(Math.floor(y / source.blockSize)),
  tileOf(Math.floor(z / source.blockSize)),
];

/** The pieces a window around `centre` needs, as a box of tile coordinates. @internal Exported for tests. */
export const windowRange = (source: TerrainSource, centre: WindowCentre, reach: PatchReach): BlockWindow => {
  const s = source.blockSize;
  const half = Math.ceil(reach.halfMetres / s);
  const [bx, bz] = [Math.floor(centre.x / s), Math.floor(centre.z / s)];
  const bottom = Math.max(source.minBlockY, Math.floor((centre.y - reach.belowMetres) / s));
  const top = Math.max(bottom, Math.floor((centre.y + reach.aboveMetres) / s) - 1);
  return {
    min: [tileOf(bx - half), tileOf(bottom), tileOf(bz - half)],
    max: [tileOf(bx + half) + 1, tileOf(top) + 1, tileOf(bz + half) + 1],
  };
};

/**
 * The block boxes of the pieces in `range`, in a fixed order. A heightfield holds one height per column, so its
 * pieces are columns spanning the range's rows; the other surfaces' pieces are cubes. No piece reaches below the
 * world's floor.
 *
 * @internal Exported for tests.
 */
export const windowTiles = (kind: SurfaceKind, source: TerrainSource, range: BlockWindow): BlockWindow[] => {
  const [tx0, ty0, tz0] = range.min;
  const [tx1, ty1, tz1] = range.max;
  const layers: [number, number][] =
    kind === 'heightfield' ? [[ty0, ty1]] : Array.from({ length: ty1 - ty0 }, (_, i) => [ty0 + i, ty0 + i + 1]);
  const boxes: BlockWindow[] = [];
  for (const [low, high] of layers) {
    for (let tz = tz0; tz < tz1; tz++) {
      for (let tx = tx0; tx < tx1; tx++) {
        boxes.push({
          min: [tx * TILE_BLOCKS, Math.max(source.minBlockY, low * TILE_BLOCKS), tz * TILE_BLOCKS],
          max: [(tx + 1) * TILE_BLOCKS, high * TILE_BLOCKS, (tz + 1) * TILE_BLOCKS],
        });
      }
    }
  }
  return boxes;
};

/**
 * A piece's identity: its box and what it was built as, so a change of surface replaces every piece.
 *
 * @internal Exported for tests.
 */
export const pieceKey = (kind: SurfaceKind, { min, max }: BlockWindow): string => `${kind}:${min.join()}:${max.join()}`;

interface Piece {
  readonly box: BlockWindow;
  readonly patch: TerrainPatch;
  readonly colliders: readonly Collider[];
  /** The tiles the piece fills, as `tileKey` names them. */
  readonly tiles: readonly string[];
}

/**
 * The colliders between two whole steps, as plain data beside the solver's snapshot, which holds the colliders
 * themselves. What a piece was built from is read back from the world, or from the voxel collider where an edit has
 * since changed it.
 */
export interface TerrainState {
  /** The handle of the voxel collider every piece's cells share. */
  readonly voxels: number;
  readonly pieces: readonly {
    readonly kind: SurfaceKind;
    readonly box: BlockWindow;
    readonly colliders: readonly number[];
  }[];
  /** The keys of the pieces an edit has made stale, whose replacements are not yet built. */
  readonly stale: readonly string[];
  /** The work the next step may do; see `WORK_PER_STEP`. */
  readonly credit: number;
}

/**
 * The cells `voxels` holds within `box`, in the order a patch lists them, so that a piece read back is cleared cell for
 * cell as the piece it was built from would be.
 */
const cellsIn = (voxels: Collider, { min, max }: BlockWindow): Int32Array => {
  const { data } = voxels.shape as InstanceType<RapierApi['Voxels']>;
  const found: [number, number, number][] = [];
  for (let i = 0; i < data.length; i += 3) {
    const cell = [data[i]!, data[i + 1]!, data[i + 2]!] as const;
    if (cell.every((at, axis) => at >= min[axis]! && at < max[axis]!)) {
      found.push([...cell]);
    }
  }
  found.sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0]);
  return Int32Array.from(found.flat());
};

const tileKey = (tx: number, ty: number, tz: number) => `${tx},${ty},${tz}`;

/** The tiles a piece's box fills: one for a cube, a column of them for a heightfield. */
const tilesOf = ({ min, max }: BlockWindow): string[] =>
  Array.from({ length: tileOf(max[1] - 1) - tileOf(min[1]) + 1 }, (_, i) =>
    tileKey(tileOf(min[0]), tileOf(min[1]) + i, tileOf(min[2])),
  );

/** How many tiles a piece's box lies from the tile at `car`, along each axis. */
const tilesAway = ({ min, max }: BlockWindow, car: readonly [number, number, number]): number[] =>
  [0, 1, 2].map((axis) => Math.max(tileOf(min[axis]!) - car[axis]!, car[axis]! - tileOf(max[axis]! - 1), 0));

/**
 * The terrain colliders around a car, kept as pieces of a fixed grid of tiles so a move or an edit replaces only the
 * pieces it touches. Every piece's voxel cells live in one voxel collider, which Rapier updates cell by cell, so no
 * face between two pieces counts as open ground; a piece's heightfield or ramp prisms are colliders of its own. A
 * piece is a function of the world alone, so once every piece is built the colliders equal a fresh build of the same
 * window whatever order the changes came in. A piece an edit made stale stands until its replacement is built.
 */
export class TerrainColliders {
  private readonly api: Pick<RapierApi, 'ColliderDesc'>;
  private readonly world: SpikeWorldHandle;
  private readonly source: TerrainSource;
  private readonly voxels: Collider;
  private readonly pieces = new Map<string, Piece>();
  private readonly dirty = new Set<string>();
  /** The tiles whose pieces were built before the world last stepped, which rays can therefore see, and those since. */
  private readonly ready = new Set<string>();
  private readonly fresh = new Set<string>();
  private freshNear = false;
  /** The work this step may still do; below zero when earlier steps overspent. */
  private credit = WORK_PER_STEP;
  private readonly unwatch: () => void;
  private built: { readonly signature: string; readonly waiting: number } | undefined;
  private changes = 0;

  /** Starts empty, or takes back `saved` from a `world` restored from the snapshot taken with it. */
  constructor(
    api: Pick<RapierApi, 'ColliderDesc'>,
    world: SpikeWorldHandle,
    source: TerrainSource,
    saved?: TerrainState,
  ) {
    this.api = api;
    this.world = world;
    this.source = source;
    if (saved) {
      this.voxels = world.getCollider(saved.voxels);
      this.restore(saved);
    } else {
      this.voxels = world.createCollider(voxelColliderDesc(api, new Int32Array(0), source.blockSize));
    }
    this.unwatch = source.watch((changed) => {
      for (const [key, { patch }] of this.pieces) {
        if (patchReads(patch, changed)) {
          this.dirty.add(key);
        }
      }
    });
  }

  /** Call only between whole steps: a piece built since the world last stepped has no saved form. */
  state(): TerrainState {
    if (this.fresh.size > 0) {
      throw new Error('Terrain colliders built since the world last stepped cannot be saved');
    }
    return {
      voxels: this.voxels.handle,
      pieces: [...this.pieces.values()].map(({ box, patch, colliders }) => ({
        kind: patch.kind,
        box,
        colliders: colliders.map(({ handle }) => handle),
      })),
      stale: [...this.dirty],
      credit: this.credit,
    };
  }

  private restore({ pieces, stale, credit }: TerrainState): void {
    for (const key of stale) {
      this.dirty.add(key);
    }
    this.credit = credit;
    for (const { kind, box, colliders } of pieces) {
      const key = pieceKey(kind, box);
      const built = patchOf(kind, this.source, box);
      const patch =
        this.dirty.has(key) && built.kind !== 'heightfield' ? { ...built, cells: cellsIn(this.voxels, box) } : built;
      const tiles = tilesOf(box);
      for (const tile of tiles) {
        this.ready.add(tile);
      }
      this.pieces.set(key, { box, patch, colliders: colliders.map((handle) => this.world.getCollider(handle)), tiles });
    }
  }

  /** Counts the changes, so a reader of `patches` knows when to read them again. */
  get revision(): number {
    return this.changes;
  }

  /**
   * The patches the colliders were built from, one per piece. After a restore a stale piece's ramps or heights are the
   * new ground's until it is rebuilt, since a save keeps no drawing of the old ones.
   */
  patches(): TerrainPatch[] {
    return [...this.pieces.values()].map(({ patch }) => patch);
  }

  /** How many pieces of the window wait for a later step. */
  get waiting(): number {
    return this.built?.waiting ?? 0;
  }

  /** Whether every piece near the car was built before the world last stepped, so a ray cast near it sees them all. */
  get settledNearCar(): boolean {
    return !this.freshNear;
  }

  /**
   * Whether a ray that finds no ground at `point` proves there is none: the point lies in the window, and its piece
   * was built before the world last stepped.
   */
  covers(point: WindowCentre): boolean {
    return this.ready.has(tileKey(...tileAt(this.source, point)));
  }

  /**
   * Tells the colliders the world has stepped, which puts the pieces built before it where rays can see them and
   * grants the next step its work. A step that did less banks nothing, so a burst after a quiet spell costs no more.
   */
  stepped(): void {
    for (const tile of this.fresh) {
      this.ready.add(tile);
    }
    this.fresh.clear();
    this.freshNear = false;
    this.credit = Math.min(this.credit + WORK_PER_STEP, WORK_PER_STEP);
  }

  /**
   * Brings the colliders towards the window `spec` asks for: drops the pieces that left it, and gathers those that
   * entered it or that an edit made stale, the ones near the car at once and the rest nearest first within the step's
   * budget. Returns undefined when nothing changed. `cause` names a change made under the car rather than by its
   * travel.
   */
  update(spec: TerrainSpec, cause?: RebuildCause): TerrainUpdate | undefined {
    const range = windowRange(this.source, spec.centre, spec.reach);
    const signature = pieceKey(spec.kind, range);
    if (signature === this.built?.signature && this.dirty.size === 0 && this.built.waiting === 0) {
      return undefined;
    }
    const started = performance.now();
    const car = tileAt(this.source, spec.centre);
    const wanted = new Map(windowTiles(spec.kind, this.source, range).map((box) => [pieceKey(spec.kind, box), box]));
    const missing = [...wanted]
      .filter(([key]) => !this.pieces.has(key) || this.dirty.has(key))
      .map(([key, box]) => {
        const away = tilesAway(box, car);
        return { key, box, near: away.every((tiles, axis) => tiles <= NEAR_TILES[axis]!), away: Math.max(...away) };
      })
      .sort((a, b) => Number(b.near) - Number(a.near) || a.away - b.away || compareCodeUnits(a.key, b.key));
    const near = missing.filter((piece) => piece.near);
    const gathered: { key: string; box: BlockWindow; patch: TerrainPatch }[] = [];
    for (const { key, box, near: needed } of missing) {
      if (!needed && this.credit <= 0) {
        break;
      }
      const patch = patchOf(spec.kind, this.source, box);
      this.credit -= workOf(patch);
      gathered.push({ key, box, patch });
    }
    const collected = performance.now();
    const edited = gathered.some(({ key }) => this.dirty.has(key));
    const replaced = new Set(gathered.map(({ key }) => key));
    const dropped = [...this.pieces.keys()]
      .filter((key) => !wanted.has(key) || replaced.has(key))
      .sort(compareCodeUnits);
    const waiting = missing.length - gathered.length;
    if (gathered.length === 0 && dropped.length === 0) {
      this.built = { signature, waiting };
      return undefined;
    }
    for (const key of dropped) {
      this.drop(key);
    }
    for (const { key, patch, box } of gathered) {
      this.add(key, patch, box);
    }
    const finished = performance.now();
    this.freshNear ||= near.length > 0;
    const window = {
      min: [range.min[0] * TILE_BLOCKS, range.min[1] * TILE_BLOCKS, range.min[2] * TILE_BLOCKS],
      max: [range.max[0] * TILE_BLOCKS, range.max[1] * TILE_BLOCKS, range.max[2] * TILE_BLOCKS],
    } as const;
    this.built = { signature, waiting };
    this.changes += 1;
    return {
      cause: cause ?? (edited ? 'edit' : 'travel'),
      collectRealMs: collected - started,
      collidersRealMs: finished - collected,
      built: gathered.length,
      dropped: dropped.length,
      near: near.length,
      waiting,
      window,
    };
  }

  dispose(): void {
    this.unwatch();
  }

  private add(key: string, patch: TerrainPatch, box: BlockWindow): void {
    if (patch.kind !== 'heightfield') {
      this.setCells(patch.cells, true);
    }
    const colliders = pieceColliders(this.api, patch).map((desc) => this.world.createCollider(desc));
    const tiles = tilesOf(box);
    for (const tile of tiles) {
      this.fresh.add(tile);
    }
    this.pieces.set(key, { box, patch, colliders, tiles });
  }

  private drop(key: string): void {
    const { patch, colliders, tiles } = this.pieces.get(key)!;
    for (const collider of colliders) {
      this.world.removeCollider(collider, false);
    }
    if (patch.kind !== 'heightfield') {
      this.setCells(patch.cells, false);
    }
    for (const tile of tiles) {
      this.ready.delete(tile);
      this.fresh.delete(tile);
    }
    this.dirty.delete(key);
    this.pieces.delete(key);
  }

  private setCells(cells: Int32Array, filled: boolean): void {
    for (let i = 0; i < cells.length; i += 3) {
      this.voxels.setVoxel(cells[i]!, cells[i + 1]!, cells[i + 2]!, filled);
    }
  }
}
