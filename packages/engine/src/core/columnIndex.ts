import { toChunk, type Vec3 } from './coords.ts';

/** The chunk columns a box of points spans, both ends included. */
interface ColumnSpan {
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
}

const spanOf = (low: Readonly<Vec3>, high: Readonly<Vec3>): ColumnSpan => ({
  x0: toChunk(Math.floor(low[0])),
  x1: toChunk(Math.floor(high[0])),
  z0: toChunk(Math.floor(low[2])),
  z1: toChunk(Math.floor(high[2])),
});

function* columnsOf({ x0, x1, z0, z1 }: ColumnSpan): IterableIterator<string> {
  for (let cx = x0; cx <= x1; cx++) {
    for (let cz = z0; cz <= z1; cz++) {
      yield `${cx},${cz}`;
    }
  }
}

/**
 * Derived, never saved: each member under every world column its box reaches into, so a bounded query looks at the
 * members near it rather than at every member. Columns are coarse, so callers still test each member's own bounds.
 * Boxes are points in blocks.
 */
export class ColumnIndex<T> {
  private readonly columns = new Map<string, Set<T>>();
  private readonly spans = new Map<T, ColumnSpan>();

  /** Files `member` under the columns its box spans, in place of wherever it was filed. */
  put(member: T, low: Readonly<Vec3>, high: Readonly<Vec3>): void {
    this.remove(member);
    const span = spanOf(low, high);
    this.spans.set(member, span);
    for (const column of columnsOf(span)) {
      const members = this.columns.get(column);
      if (members) {
        members.add(member);
      } else {
        this.columns.set(column, new Set([member]));
      }
    }
  }

  remove(member: T): void {
    const span = this.spans.get(member);
    if (!span) {
      return;
    }
    this.spans.delete(member);
    for (const column of columnsOf(span)) {
      const members = this.columns.get(column);
      if (members?.delete(member) && members.size === 0) {
        this.columns.delete(column);
      }
    }
  }

  clear(): void {
    this.columns.clear();
    this.spans.clear();
  }

  /** The members filed under any column a box of points spans. */
  near(low: Readonly<Vec3>, high: Readonly<Vec3>): Set<T> {
    const found = new Set<T>();
    for (const column of columnsOf(spanOf(low, high))) {
      for (const member of this.columns.get(column) ?? []) {
        found.add(member);
      }
    }
    return found;
  }
}
