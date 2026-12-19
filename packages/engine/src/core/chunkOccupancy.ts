import { chunkKey, toChunk } from './coords.ts';

/**
 * How many cells of a sparse cell store lie in each chunk, so a lookup in a chunk holding none can answer "nothing
 * here" without building the cell's key. Derived from the store and never saved. The owner calls `add` for each key
 * it inserts that was not there and `remove` for each key it deletes; a missed `add` would make the answer wrong, a
 * missed `remove` only sends a lookup on to the full store.
 */
export class ChunkOccupancy {
  private readonly counts = new Map<string, number>();
  /** The chunk asked about last: rays walk neighbouring cells, so most asks repeat it. */
  private last: { cx: number; cy: number; cz: number; held: boolean } | undefined;

  add(x: number, y: number, z: number): void {
    const chunk = chunkKey(toChunk(x), toChunk(y), toChunk(z));
    this.counts.set(chunk, (this.counts.get(chunk) ?? 0) + 1);
    this.last = undefined;
  }

  remove(x: number, y: number, z: number): void {
    const chunk = chunkKey(toChunk(x), toChunk(y), toChunk(z));
    const remaining = (this.counts.get(chunk) ?? 0) - 1;
    if (remaining > 0) {
      this.counts.set(chunk, remaining);
    } else {
      this.counts.delete(chunk);
    }
    this.last = undefined;
  }

  clear(): void {
    this.counts.clear();
    this.last = undefined;
  }

  /** Whether the chunk holding an integer cell may hold any cell; false means the store has none there. */
  mayHold(x: number, y: number, z: number): boolean {
    const cx = toChunk(x);
    const cy = toChunk(y);
    const cz = toChunk(z);
    const { last } = this;
    if (last && last.cx === cx && last.cy === cy && last.cz === cz) {
      return last.held;
    }
    const held = this.counts.has(chunkKey(cx, cy, cz));
    this.last = { cx, cy, cz, held };
    return held;
  }
}
