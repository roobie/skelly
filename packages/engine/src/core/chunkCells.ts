import { CHUNK, chunkKey, localIndex, toChunk, toLocal, type Vec3 } from './coords.ts';

/** A set of cells kept per chunk, so the cells within one chunk read without a scan of the rest. */
export class ChunkCells {
  private readonly chunks = new Map<string, Set<number>>();

  has(x: number, y: number, z: number): boolean {
    const cells = this.chunks.get(chunkKey(toChunk(x), toChunk(y), toChunk(z)));
    return cells?.has(localIndex(toLocal(x), toLocal(y), toLocal(z))) === true;
  }

  add(x: number, y: number, z: number): void {
    const key = chunkKey(toChunk(x), toChunk(y), toChunk(z));
    let cells = this.chunks.get(key);
    if (!cells) {
      cells = new Set();
      this.chunks.set(key, cells);
    }
    cells.add(localIndex(toLocal(x), toLocal(y), toLocal(z)));
  }

  delete(x: number, y: number, z: number): void {
    const key = chunkKey(toChunk(x), toChunk(y), toChunk(z));
    const cells = this.chunks.get(key);
    if (cells?.delete(localIndex(toLocal(x), toLocal(y), toLocal(z))) && cells.size === 0) {
      this.chunks.delete(key);
    }
  }

  isEmpty(): boolean {
    return this.chunks.size === 0;
  }

  /** The cells within the chunk at (`cx`, `cy`, `cz`), by `localIndex`. */
  inChunk(cx: number, cy: number, cz: number): ReadonlySet<number> {
    return this.chunks.get(chunkKey(cx, cy, cz)) ?? EMPTY;
  }

  /** Every cell, in no set order. */
  cells(): Vec3[] {
    const out: Vec3[] = [];
    for (const [key, cells] of this.chunks) {
      const [cx, cy, cz] = key.split(',').map(Number) as Vec3;
      for (const index of cells) {
        out.push([
          cx * CHUNK + (index % CHUNK),
          cy * CHUNK + Math.floor(index / (CHUNK * CHUNK)),
          cz * CHUNK + (Math.floor(index / CHUNK) % CHUNK),
        ]);
      }
    }
    return out;
  }
}

const EMPTY: ReadonlySet<number> = new Set();
