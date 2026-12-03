import { CHUNK, chunkKey, localIndex, toChunk, toLocal, type Vec3 } from './coords.ts';
import { freezeSnapshot, warnRestoreIssue } from './snapshotData.ts';
import type { World } from './world.ts';

/** Cells the player dug out that are still open, sorted by y, x, z. */
export type SavedDug = Vec3[];

/** Told of a cell whose player-work mark was added or ended. */
export type MarkWatcher = (cell: Readonly<Vec3>) => void;

interface ChunkMarks {
  readonly origin: Readonly<Vec3>;
  readonly cells: Set<number>;
}

const validCell = (cell: Readonly<Vec3>): boolean => cell.length === 3 && cell.every(Number.isSafeInteger);
const byRow = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[1] - b[1] || a[0] - b[0] || a[2] - b[2];

/**
 * World-owned marks on the open cells the player emptied by their own work, so the ground they dug down to keeps hard
 * edges; see `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`. A mark lasts as long as the cell stays
 * as dug, so any block change at the cell ends it. Marks are kept per chunk, so the marks a chunk's mesh reads can
 * travel with its blocks.
 */
export class DugCells {
  private readonly chunks = new Map<string, ChunkMarks>();
  private readonly watchers = new Set<MarkWatcher>();

  private readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  /** Calls `changed` with each cell whose mark is added or ended, for caches of what the marks shape. */
  watchMarks(changed: MarkWatcher): () => void {
    this.watchers.add(changed);
    return () => this.watchers.delete(changed);
  }

  has(x: number, y: number, z: number): boolean {
    const marks = this.chunks.get(chunkKey(toChunk(x), toChunk(y), toChunk(z)));
    return marks?.cells.has(localIndex(toLocal(x), toLocal(y), toLocal(z))) === true;
  }

  /** Marks a cell the player just emptied; `World.dig` calls it within the change, which touches the column. */
  mark(x: number, y: number, z: number): void {
    const key = chunkKey(toChunk(x), toChunk(y), toChunk(z));
    let marks = this.chunks.get(key);
    if (!marks) {
      marks = { origin: [toChunk(x) * CHUNK, toChunk(y) * CHUNK, toChunk(z) * CHUNK], cells: new Set() };
      this.chunks.set(key, marks);
    }
    marks.cells.add(localIndex(toLocal(x), toLocal(y), toLocal(z)));
    for (const watcher of this.watchers) {
      watcher([x, y, z]);
    }
  }

  clear(x: number, y: number, z: number): void {
    const key = chunkKey(toChunk(x), toChunk(y), toChunk(z));
    const marks = this.chunks.get(key);
    if (marks?.cells.delete(localIndex(toLocal(x), toLocal(y), toLocal(z)))) {
      if (marks.cells.size === 0) {
        this.chunks.delete(key);
      }
      for (const watcher of this.watchers) {
        watcher([x, y, z]);
      }
    }
  }

  snapshotState(): Readonly<SavedDug> {
    const cells: Vec3[] = [];
    for (const { origin, cells: indices } of this.chunks.values()) {
      for (const index of indices) {
        const x = index % CHUNK;
        const z = Math.floor(index / CHUNK) % CHUNK;
        const y = Math.floor(index / (CHUNK * CHUNK));
        cells.push([origin[0] + x, origin[1] + y, origin[2] + z]);
      }
    }
    return freezeSnapshot(cells.sort(byRow));
  }

  /** Columns are restored first. A mark on a cell that is not open air is reported and dropped. */
  restoreState(state: Readonly<SavedDug>, report: (issue: string) => void = warnRestoreIssue): string[] {
    if (this.chunks.size > 0) {
      throw new Error('Cannot restore over dug cells');
    }
    const issues: string[] = [];
    for (const cell of state) {
      const [x, y, z] = cell;
      const loaded = validCell(cell) && this.world.getChunk(toChunk(x), toChunk(y), toChunk(z)) !== undefined;
      if (!loaded || this.world.getBlock(x, y, z) !== 0 || this.has(x, y, z)) {
        issues.push(`Dropped invalid dug cell at ${cell.join(',')}`);
        continue;
      }
      this.mark(x, y, z);
    }
    for (const issue of issues) {
      report(issue);
    }
    return issues;
  }
}
