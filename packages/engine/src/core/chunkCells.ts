import { CHUNK, chunkNumber, localIndex, toChunk, toLocal, type Vec3 } from './coords.ts';

/** Told of a cell added to or deleted from a set of cells. */
export type CellWatcher = (cell: Readonly<Vec3>) => void;

interface ChunkSet {
  readonly origin: Readonly<Vec3>;
  readonly cells: Set<number>;
}

/**
 * A set of cells kept per chunk under a numeric key, so the cells within one chunk read without a scan of the rest and
 * a lookup per block builds no string.
 */
export class ChunkCells {
  private readonly chunks = new Map<number, ChunkSet>();
  private readonly watchers = new Set<CellWatcher>();

  /** Calls `changed` with each cell added or deleted, for caches of what the cells shape. */
  watch(changed: CellWatcher): () => void {
    this.watchers.add(changed);
    return () => this.watchers.delete(changed);
  }

  has(x: number, y: number, z: number): boolean {
    const chunk = this.chunks.get(chunkNumber(toChunk(x), toChunk(y), toChunk(z)));
    return chunk?.cells.has(localIndex(toLocal(x), toLocal(y), toLocal(z))) === true;
  }

  add(x: number, y: number, z: number): void {
    const [cx, cy, cz] = [toChunk(x), toChunk(y), toChunk(z)];
    const key = chunkNumber(cx, cy, cz);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = { origin: [cx * CHUNK, cy * CHUNK, cz * CHUNK], cells: new Set() };
      this.chunks.set(key, chunk);
    }
    const index = localIndex(toLocal(x), toLocal(y), toLocal(z));
    if (!chunk.cells.has(index)) {
      chunk.cells.add(index);
      this.changed(x, y, z);
    }
  }

  delete(x: number, y: number, z: number): void {
    const key = chunkNumber(toChunk(x), toChunk(y), toChunk(z));
    const chunk = this.chunks.get(key);
    if (!chunk?.cells.delete(localIndex(toLocal(x), toLocal(y), toLocal(z)))) {
      return;
    }
    if (chunk.cells.size === 0) {
      this.chunks.delete(key);
    }
    this.changed(x, y, z);
  }

  isEmpty(): boolean {
    return this.chunks.size === 0;
  }

  /** The cells within the chunk at (`cx`, `cy`, `cz`), by `localIndex`. */
  inChunk(cx: number, cy: number, cz: number): ReadonlySet<number> {
    return this.chunks.get(chunkNumber(cx, cy, cz))?.cells ?? EMPTY;
  }

  /** Every cell, in no set order. */
  cells(): Vec3[] {
    const out: Vec3[] = [];
    for (const { origin, cells } of this.chunks.values()) {
      for (const index of cells) {
        out.push([
          origin[0] + (index % CHUNK),
          origin[1] + Math.floor(index / (CHUNK * CHUNK)),
          origin[2] + (Math.floor(index / CHUNK) % CHUNK),
        ]);
      }
    }
    return out;
  }

  private changed(x: number, y: number, z: number): void {
    for (const watcher of this.watchers) {
      watcher([x, y, z]);
    }
  }
}

const EMPTY: ReadonlySet<number> = new Set();
