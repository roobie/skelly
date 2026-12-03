import { type CellWatcher, ChunkCells } from './chunkCells.ts';
import { toChunk, type Vec3 } from './coords.ts';
import { freezeSnapshot, warnRestoreIssue } from './snapshotData.ts';
import type { World } from './world.ts';

/** Cells the player dug out that are still open, sorted by y, x, z. */
export type SavedDug = Vec3[];

const validCell = (cell: Readonly<Vec3>): boolean => cell.length === 3 && cell.every(Number.isSafeInteger);
const byRow = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[1] - b[1] || a[0] - b[0] || a[2] - b[2];

/**
 * World-owned marks on the open cells the player emptied by their own work, so the ground they dug down to keeps hard
 * edges; see `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`. A mark lasts as long as the cell stays
 * as dug, so any block change at the cell ends it. Marks are kept per chunk, so the marks a chunk's mesh reads can
 * travel with its blocks.
 */
export class DugCells {
  private readonly cells = new ChunkCells();

  private readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  /** Calls `changed` with each cell whose mark is added or ended, for caches of what the marks shape. */
  watchMarks(changed: CellWatcher): () => void {
    return this.cells.watch(changed);
  }

  has(x: number, y: number, z: number): boolean {
    return this.cells.has(x, y, z);
  }

  /** The dug cells within the chunk at (`cx`, `cy`, `cz`), by `localIndex`. */
  inChunk(cx: number, cy: number, cz: number): ReadonlySet<number> {
    return this.cells.inChunk(cx, cy, cz);
  }

  /** Marks a cell the player just emptied; `World.dig` calls it within the change, which touches the column. */
  mark(x: number, y: number, z: number): void {
    this.cells.add(x, y, z);
  }

  clear(x: number, y: number, z: number): void {
    this.cells.delete(x, y, z);
  }

  snapshotState(): Readonly<SavedDug> {
    return freezeSnapshot(this.cells.cells().sort(byRow));
  }

  /** Columns are restored first. A mark on a cell that is not open air is reported and dropped. */
  restoreState(state: Readonly<SavedDug>, report: (issue: string) => void = warnRestoreIssue): string[] {
    if (!this.cells.isEmpty()) {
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
