// A bounded query looks at the members filed near it rather than at every member, so a site's column arrival costs
// what the column holds, not what the site holds, and a reach check costs the builds and pieces near the player.
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import type { Rect } from './site.ts';

/** The one column a block position belongs to, as a `Rect` whose units are columns. */
export const ownerColumn = (pos: Readonly<Vec3>): Rect => {
  const cx = toChunk(pos[0]);
  const cz = toChunk(pos[2]);
  return { x0: cx, z0: cz, x1: cx + 1, z1: cz + 1 };
};

/** Every column a block rectangle reaches, as a `Rect` whose units are columns. */
export const envelopeColumns = (area: Rect): Rect => ({
  x0: Math.floor(area.x0 / CHUNK),
  z0: Math.floor(area.z0 / CHUNK),
  x1: Math.ceil(area.x1 / CHUNK),
  z1: Math.ceil(area.z1 / CHUNK),
});

/**
 * Every column a rectangle touches, edges included, as a `Rect` whose units are columns; `span` is a column's width
 * in the rectangle's units, so one rule serves rectangles in metres and in blocks.
 */
export const touchedColumns = (area: Rect, span: number): Rect => ({
  x0: Math.floor(area.x0 / span),
  z0: Math.floor(area.z0 / span),
  x1: Math.floor(area.x1 / span) + 1,
  z1: Math.floor(area.z1 / span) + 1,
});

/** Every column the plan of a box of points touches, edges included; `span` is a column's width in the box's units. */
export const boxColumns = (low: Readonly<Vec3>, high: Readonly<Vec3>, span: number): Rect =>
  touchedColumns({ x0: low[0], z0: low[2], x1: high[0], z1: high[2] }, span);

const keyOf = (cx: number, cz: number) => `${cx},${cz}`;

interface Bucket<T> {
  readonly cx: number;
  readonly cz: number;
  items: readonly T[];
}

/**
 * Derived, never saved: each member filed under every column `columnsOf` gives for it. Columns are coarse, so a
 * caller still tests each member's own bounds. Each column keeps its members in the order they were filed, because a
 * site's placement order fixes the identities its supply takes in saves and replays. Members are filed by identity,
 * and one stays under the columns it was filed under until it is `put` again, whatever `columnsOf` answers meanwhile.
 * A column's list is replaced, never changed in place, so `in` hands a list out without copying and a list a caller
 * holds stays as it was; reads are the hot path, so a move pays the copy.
 */
export class ColumnIndex<T> {
  private readonly buckets = new Map<string, Bucket<T>>();
  /** Where each member is filed, so filing it again or removing it leaves exactly those columns. */
  private readonly filed = new Map<T, Rect>();
  private readonly columnsOf: (member: T) => Rect;

  /** Files each of `members` once, in the order given; a member given twice is an error. */
  constructor(members: Iterable<T>, columnsOf: (member: T) => Rect) {
    this.columnsOf = columnsOf;
    const lists = new Map<string, { readonly cx: number; readonly cz: number; readonly items: T[] }>();
    for (const member of members) {
      if (this.filed.has(member)) {
        throw new Error('A column index files each member once');
      }
      const columns = columnsOf(member);
      this.filed.set(member, columns);
      for (const [cx, cz] of cellsOf(columns)) {
        const key = keyOf(cx, cz);
        const list = lists.get(key) ?? { cx, cz, items: [] };
        list.items.push(member);
        lists.set(key, list);
      }
    }
    for (const [key, { cx, cz, items }] of lists) {
      this.buckets.set(key, { cx, cz, items: Object.freeze(items) });
    }
  }

  /** Files `member` last under the columns `columnsOf` gives for it now, in place of wherever it was filed. */
  put(member: T): void {
    this.remove(member);
    const columns = this.columnsOf(member);
    this.filed.set(member, columns);
    for (const [cx, cz] of cellsOf(columns)) {
      const key = keyOf(cx, cz);
      const bucket = this.buckets.get(key);
      if (bucket) {
        bucket.items = Object.freeze([...bucket.items, member]);
      } else {
        this.buckets.set(key, { cx, cz, items: Object.freeze([member]) });
      }
    }
  }

  remove(member: T): void {
    const columns = this.filed.get(member);
    if (!columns) {
      return;
    }
    this.filed.delete(member);
    for (const [cx, cz] of cellsOf(columns)) {
      const key = keyOf(cx, cz);
      const bucket = this.buckets.get(key);
      if (!bucket) {
        continue;
      }
      const items = bucket.items.filter((item) => item !== member);
      if (items.length === 0) {
        this.buckets.delete(key);
      } else {
        bucket.items = Object.freeze(items);
      }
    }
  }

  clear(): void {
    this.buckets.clear();
    this.filed.clear();
  }

  /** The members filed under one column, in the order they were filed. */
  in(cx: number, cz: number): readonly T[] {
    return this.buckets.get(keyOf(cx, cz))?.items ?? [];
  }

  /**
   * The members filed under any column of a rectangle of columns, in no promised order; a member filed under several
   * of those columns comes once per column, so a caller dedupes and orders what it keeps.
   */
  *across(columns: Rect): Generator<T> {
    const { x0, z0, x1, z1 } = columns;
    if (x1 <= x0 || z1 <= z0) {
      return;
    }
    // A wide query walks the filed columns rather than every column it spans.
    if ((x1 - x0) * (z1 - z0) > this.buckets.size) {
      for (const { cx, cz, items } of this.buckets.values()) {
        if (cx >= x0 && cx < x1 && cz >= z0 && cz < z1) {
          yield* items;
        }
      }
      return;
    }
    for (let cx = x0; cx < x1; cx++) {
      for (let cz = z0; cz < z1; cz++) {
        yield* this.in(cx, cz);
      }
    }
  }
}

function* cellsOf({ x0, z0, x1, z1 }: Rect): Generator<readonly [number, number]> {
  for (let cx = x0; cx < x1; cx++) {
    for (let cz = z0; cz < z1; cz++) {
      yield [cx, cz];
    }
  }
}
