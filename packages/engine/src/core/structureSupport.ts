// Authored support stays derived so exploration does not grow saves. Placed blocks need provenance because even a
// block matching natural ground is structure; see `packages/deadvox/SLICE-5.md`, "Support".

import type { CanonicalTerrain } from './canonicalTerrain.ts';
import { type CellWatcher, ChunkCells } from './chunkCells.ts';
import type { Registry } from './content.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import { freezeSnapshot, warnRestoreIssue } from './snapshotData.ts';
import type { World } from './world.ts';

/** Sideways run directions, in the fixed order every peer searches them. */
const BEARING_OFFSETS = { '-x': [-1, 0], '+x': [1, 0], '-z': [0, -1], '+z': [0, 1] } as const;

const BEAM_AXES = { x: [1, 0], z: [0, 1] } as const;

const SIDEWAYS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** The cells a support judgement reads. */
export interface SupportView {
  readonly blockSize: number;
  /** The block id standing at a cell inside the world's height. */
  readonly block: (x: number, y: number, z: number) => number;
  /** Whether the solid block at a cell is untouched natural ground. */
  readonly natural: (x: number, y: number, z: number) => boolean;
  /** Vehicle occupancy must stop a drop without turning fittings into terrain blocks. */
  readonly externalSupport?: ((x: number, y: number, z: number) => boolean) | undefined;
  /** The lowest cell row; a cell on it stands on the world's floor. */
  readonly minY: number;
  /** One past the highest cell row. */
  readonly maxY: number;
}

export interface Support {
  /** Whether the cell can hold what rests on it, rather than only being supported itself. */
  readonly holds: (cell: Readonly<Vec3>) => boolean;
  /** Whether the cell itself is supported, even if its material cannot bear another cell. */
  readonly supported: (cell: Readonly<Vec3>) => boolean;
}

/**
 * One judgement over an unchanging view. Answers are memoised, and each depends only on rows below the cell and its
 * own row, so the search always ends and any order of questions gives the same answers.
 */
export const createSupport = (registry: Registry, view: SupportView): Support => {
  const solid = registry.blocks.map((block) => block.solid);
  const bearing = registry.blocks.map(
    (block) => block.solid && !registry.blockMaterials.get(block.material)?.crumblesUnderLoad,
  );
  const span = registry.blocks.map((block) =>
    Math.floor(
      ((block.loadPath?.kind === 'beam' ? block.loadPath.span : undefined) ??
        registry.blockMaterials.get(block.material)?.span ??
        0) / view.blockSize,
    ),
  );
  const bearings = registry.blocks.map((block) =>
    block.loadPath?.kind === 'strut' ? BEARING_OFFSETS[block.loadPath.bearing] : [0, 0],
  );
  const standing = new Map<string, boolean>();
  const held = new Map<string, boolean>();
  const solidAt = (x: number, y: number, z: number): boolean =>
    y >= view.minY && y < view.maxY && solid[view.block(x, y, z)] === true;
  const bearsAt = (x: number, y: number, z: number): boolean =>
    y >= view.minY && y < view.maxY && bearing[view.block(x, y, z)] === true;
  const holdsAt = (x: number, y: number, z: number): boolean =>
    view.externalSupport?.(x, y, z) === true || (bearsAt(x, y, z) && (view.natural(x, y, z) || heldAt(x, y, z)));
  /** Whether what is under a solid cell holds it. */
  const standsAt = (x: number, y: number, z: number): boolean => {
    const key = `${x},${y},${z}`;
    let answer = standing.get(key);
    if (answer === undefined) {
      const [dx, dz] = bearings[view.block(x, y, z)] ?? [0, 0];
      answer = y - 1 < view.minY || holdsAt(x + dx!, y - 1, z + dz!);
      standing.set(key, answer);
    }
    return answer;
  };
  const beamEnd = ([x, y, z]: Readonly<Vec3>, axis: 'x' | 'z', reach: number, side: number): number | undefined => {
    const [dx, dz] = BEAM_AXES[axis];
    for (let distance = 1; distance <= reach; distance++) {
      const nx = x + dx * distance * side;
      const nz = z + dz * distance * side;
      if (!bearsAt(nx, y, nz)) {
        return undefined;
      }
      if (view.natural(nx, y, nz) || standsAt(nx, y, nz)) {
        return distance;
      }
      const path = registry.blocks[view.block(nx, y, nz)]?.loadPath;
      if (path?.kind !== 'beam' || path.axis !== axis) {
        return undefined;
      }
    }
    return undefined;
  };
  const beamAt = (cell: Readonly<Vec3>, axis: 'x' | 'z', reach: number): boolean => {
    const before = beamEnd(cell, axis, reach, -1);
    const after = before === undefined ? undefined : beamEnd(cell, axis, reach, 1);
    return before !== undefined && after !== undefined && before + after - 1 <= reach;
  };
  const sidewaysAt = (x: number, y: number, z: number): boolean => {
    const reach = span[view.block(x, y, z)] ?? 0;
    const path = registry.blocks[view.block(x, y, z)]?.loadPath;
    if (path?.kind === 'beam') {
      return beamAt([x, y, z], path.axis, reach);
    }
    const seen = new Set<string>([`${x},${z}`]);
    const open: [number, number, number][] = [[x, z, 0]];
    for (const [cx, cz, distance] of open) {
      if (distance >= reach) {
        continue;
      }
      const anchored = SIDEWAYS.some(([dx, dz]) => {
        const [nx, nz] = [cx + dx, cz + dz];
        const key = `${nx},${nz}`;
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        if (!bearsAt(nx, y, nz)) {
          return false;
        }
        if (view.natural(nx, y, nz) || standsAt(nx, y, nz)) {
          return true;
        }
        open.push([nx, nz, distance + 1]);
        return false;
      });
      if (anchored) {
        return true;
      }
    }
    return false;
  };
  /** A solid structure cell's own support. */
  const heldAt = (x: number, y: number, z: number): boolean => {
    const key = `${x},${y},${z}`;
    let answer = held.get(key);
    if (answer === undefined) {
      answer = standsAt(x, y, z) || sidewaysAt(x, y, z);
      held.set(key, answer);
    }
    return answer;
  };
  return {
    holds: ([x, y, z]) => holdsAt(x, y, z),
    supported: ([x, y, z]) =>
      view.externalSupport?.(x, y, z) === true || (solidAt(x, y, z) && (view.natural(x, y, z) || heldAt(x, y, z))),
  };
};

/** A cell a cascade still has to judge, because a cell it may depend on stopped holding. */
export interface CascadeEntry {
  cell: Vec3;
  /** The cell under it stopped holding, so even if it stays held it may no longer anchor a run beside it. */
  lostFloor: boolean;
}

export interface SavedSupport {
  /** Cells whose standing block a player placed, sorted by y, x, z. */
  placed: Vec3[];
  /** Cells the running cascade still has to judge, in the order it judges them. */
  frontier: CascadeEntry[];
  /** Cells the running cascade has already seen stop holding, so none is followed twice; sorted by y, x, z. */
  lost: Vec3[];
}

const keyOf = (cell: Readonly<Vec3>): string => cell.join(',');
const validCell = (cell: Readonly<Vec3>): boolean => cell.length === 3 && cell.every(Number.isSafeInteger);
const byRow = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[1] - b[1] || a[0] - b[0] || a[2] - b[2];

/** Bounds sideways dependants, including block-authored member overrides. */
const widestSpan = (registry: Registry, beam: boolean): number =>
  registry.blocks.reduce((widest, block) => {
    if ((block.loadPath?.kind === 'beam') !== beam) {
      return widest;
    }
    const span =
      (block.loadPath?.kind === 'beam' ? block.loadPath.span : undefined) ??
      registry.blockMaterials.get(block.material)?.span ??
      0;
    return Math.max(widest, span);
  }, 0);

const registryBearings = new WeakMap<Registry, Set<keyof typeof BEARING_OFFSETS | undefined>>();

type QueueDependant = (at: Vec3, lostFloor: boolean) => void;

/**
 * Numbers for cells near `origin`, for a walk over overlapping neighbourhoods, where a string per offer costs more
 * than the walk. A build and its support reach keep well inside the span.
 */
export const cellKeys = (origin: Readonly<Vec3>): ((cell: Readonly<Vec3>) => number) => {
  const half = 1024;
  return ([x, y, z]) =>
    ((x - origin[0] + half) * 2 * half + (y - origin[1] + half)) * 2 * half + (z - origin[2] + half);
};

/** Offers the cells whose sideways run may pass through or end at `cell`. */
export const sidewaysDependants = (
  registry: Registry,
  cell: Readonly<Vec3>,
  blockSize: number,
  queue: QueueDependant,
): void => {
  const reach = Math.floor(widestSpan(registry, false) / blockSize);
  for (let dx = -reach; dx <= reach; dx++) {
    const depth = reach - Math.abs(dx);
    for (let dz = -depth; dz <= depth; dz++) {
      if (dx !== 0 || dz !== 0) {
        queue([cell[0] + dx, cell[1], cell[2] + dz], false);
      }
    }
  }
  const beamReach = Math.floor(widestSpan(registry, true) / blockSize);
  for (let distance = 1; distance <= beamReach; distance++) {
    for (const [dx, dz] of SIDEWAYS) {
      queue([cell[0] + dx * distance, cell[1], cell[2] + dz * distance], false);
    }
  }
};

/** Offers what may depend on `cell`: its receivers in the row above, then its bounded same-row dependants. */
export const supportDependants = (
  registry: Registry,
  cell: Readonly<Vec3>,
  blockSize: number,
  queue: QueueDependant,
): void => {
  let bearings = registryBearings.get(registry);
  if (!bearings) {
    bearings = new Set(
      registry.blocks.map((block) => (block.loadPath?.kind === 'strut' ? block.loadPath.bearing : undefined)),
    );
    registryBearings.set(registry, bearings);
  }
  for (const bearing of bearings) {
    const [dx, dz] = bearing ? BEARING_OFFSETS[bearing] : [0, 0];
    queue([cell[0] - dx!, cell[1] + 1, cell[2] - dz!], true);
  }
  sidewaysDependants(registry, cell, blockSize, queue);
};

/**
 * World-owned support state that play produces. A placed mark lasts as long as the block placed with it, so any block
 * change at the cell ends it, as it ends the cell's damage. A cascade is a first-in, first-out frontier of cells to
 * judge; it is saved, so a cascade cut short by its per-tick cap continues on the next tick and after a reload.
 */
export class SupportState {
  private readonly placedCells = new ChunkCells();
  private readonly frontier: CascadeEntry[] = [];
  private readonly queued = new Map<string, CascadeEntry>();
  private readonly lostCells = new Map<string, Vec3>();

  private readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  /** Whether a cascade still has cells to judge. */
  get cascading(): boolean {
    return this.frontier.length > 0;
  }

  /** The next cell the cascade judges, left queued until `judged`. */
  next(): Readonly<CascadeEntry> | undefined {
    return this.frontier[0];
  }

  judged(): void {
    const entry = this.frontier.shift();
    if (entry) {
      this.queued.delete(keyOf(entry.cell));
    }
    if (this.frontier.length === 0) {
      this.lostCells.clear();
    }
  }

  /** A cell stopped holding: queue what may depend on it. A cell is followed once per cascade. */
  lost(registry: Registry, cell: Readonly<Vec3>, blockSize: number): void {
    this.lostWith(registry, cell, blockSize, (at, lostFloor) => this.enqueue(at, lostFloor));
  }

  /**
   * `lost` for each of `cells` in turn, asking for each neighbour they share only once: a whole build leaves at once,
   * and its cells' neighbourhoods overlap a hundredfold, which held up the step it started on.
   */
  lostTogether(registry: Registry, cells: readonly Readonly<Vec3>[], blockSize: number): void {
    const [first] = cells;
    if (!first) {
      return;
    }
    const packed = cellKeys(first);
    const asked = [new Set<number>(), new Set<number>()] as const;
    const once = (at: Vec3, lostFloor: boolean): void => {
      const seen = asked[lostFloor ? 1 : 0];
      const key = packed(at);
      if (!seen.has(key)) {
        seen.add(key);
        this.enqueue(at, lostFloor);
      }
    };
    for (const cell of cells) {
      this.lostWith(registry, cell, blockSize, once);
    }
  }

  private lostWith(
    registry: Registry,
    cell: Readonly<Vec3>,
    blockSize: number,
    queue: (at: Vec3, lostFloor: boolean) => void,
  ): void {
    const key = keyOf(cell);
    if (this.lostCells.has(key)) {
      return;
    }
    this.lostCells.set(key, [...cell] as Vec3);
    supportDependants(registry, cell, blockSize, queue);
  }

  /** A material replacement may lose span without losing solidity, so judge it as well as its dependants. */
  replaced(registry: Registry, cell: Readonly<Vec3>, blockSize: number): void {
    this.markPlaced(cell);
    this.enqueue([...cell] as Vec3, false);
    this.lost(registry, cell, blockSize);
  }

  /** Queues the cells whose sideways run may pass through or end at `cell`. */
  enqueueSideways(registry: Registry, cell: Readonly<Vec3>, blockSize: number): void {
    sidewaysDependants(registry, cell, blockSize, (at, lostFloor) => this.enqueue(at, lostFloor));
  }

  private enqueue(cell: Vec3, lostFloor: boolean): void {
    const queued = this.queued.get(keyOf(cell));
    if (queued) {
      queued.lostFloor ||= lostFloor;
      return;
    }
    const entry = { cell, lostFloor };
    this.frontier.push(entry);
    this.queued.set(keyOf(cell), entry);
  }

  /** Calls `changed` with each cell whose placed mark is added or ended, for caches of what the marks shape. */
  watchPlaced(changed: CellWatcher): () => void {
    return this.placedCells.watch(changed);
  }

  isPlaced([x, y, z]: Readonly<Vec3>): boolean {
    return this.placedCells.has(x, y, z);
  }

  /** The placed cells within the chunk at (`cx`, `cy`, `cz`), by `localIndex`. */
  placedIn(cx: number, cy: number, cz: number): ReadonlySet<number> {
    return this.placedCells.inChunk(cx, cy, cz);
  }

  /** Marks the block just placed at a cell, whose column is already installed. */
  markPlaced(cell: Readonly<Vec3>): void {
    if (!validCell(cell)) {
      throw new Error('Invalid placed cell');
    }
    this.placedCells.add(...cell);
    this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
  }

  clear([x, y, z]: Readonly<Vec3>): void {
    this.placedCells.delete(x, y, z);
  }

  snapshotState(): Readonly<SavedSupport> {
    const cells = (from: Iterable<Vec3>) => [...from].map((cell) => [...cell] as Vec3).sort(byRow);
    return freezeSnapshot({
      placed: this.placedCells.cells().sort(byRow),
      frontier: this.frontier.map(({ cell, lostFloor }) => ({ cell: [...cell] as Vec3, lostFloor })),
      lost: cells(this.lostCells.values()),
    });
  }

  /**
   * Columns are restored first. A mark on a cell with no solid block is reported and dropped; a frontier cell needs no
   * block, since judging an empty cell ends there.
   */
  restoreState(
    state: Readonly<SavedSupport>,
    registry: Registry,
    report: (issue: string) => void = warnRestoreIssue,
  ): string[] {
    if (!this.placedCells.isEmpty() || this.frontier.length > 0 || this.lostCells.size > 0) {
      throw new Error('Cannot restore over support state');
    }
    const issues = [...this.restoreCascade(state), ...this.restorePlaced(state, registry)];
    for (const issue of issues) {
      report(issue);
    }
    return issues;
  }

  private restoreCascade(state: Readonly<SavedSupport>): string[] {
    const issues: string[] = [];
    for (const { cell, lostFloor } of state.frontier) {
      if (!validCell(cell) || this.queued.has(keyOf(cell))) {
        issues.push(`Dropped invalid cascade cell at ${keyOf(cell)}`);
        continue;
      }
      this.enqueue([...cell] as Vec3, lostFloor);
    }
    if (this.frontier.length > 0) {
      for (const cell of state.lost.filter(validCell)) {
        this.lostCells.set(keyOf(cell), [...cell] as Vec3);
      }
    }
    return issues;
  }

  private restorePlaced(state: Readonly<SavedSupport>, registry: Registry): string[] {
    const issues: string[] = [];
    for (const cell of state.placed) {
      const [x, y, z] = cell;
      const loaded = validCell(cell) && this.world.getChunk(toChunk(x), toChunk(y), toChunk(z)) !== undefined;
      if (!(loaded && registry.blocks[this.world.getBlock(x, y, z)]?.solid) || this.isPlaced(cell)) {
        issues.push(`Dropped invalid placed cell at ${keyOf(cell)}`);
        continue;
      }
      this.placedCells.add(x, y, z);
    }
    return issues;
  }
}

/**
 * The live view of canonical terrain, with `placing` standing in for blocks not yet published. It reads only inside
 * the world's height, which `minY` and `maxY` bound.
 */
export const terrainSupportView = (
  terrain: CanonicalTerrain,
  placing?: { readonly cells: readonly Readonly<Vec3>[]; readonly block: number },
): SupportView => {
  const { scale } = terrain.terrain;
  const minY = scale.minCy * CHUNK;
  const maxY = (scale.maxCy + 1) * CHUNK;
  const cells = new Set(placing?.cells.map((cell) => cell.join(',')));
  const at = (x: number, y: number, z: number): boolean => cells.has(`${x},${y},${z}`);
  const block = (x: number, y: number, z: number): number => (at(x, y, z) ? placing!.block : terrain.getBlock(x, y, z));
  return {
    blockSize: scale.blockSize,
    minY,
    maxY,
    block,
    natural: (x, y, z) =>
      !(at(x, y, z) || terrain.world.support.isPlaced([x, y, z])) && block(x, y, z) === terrain.naturalBlock(x, y, z),
  };
};
