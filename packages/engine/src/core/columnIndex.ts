// A site answers each column arrival from a lookup built once, so the cost of an arrival
// follows what the column holds rather than the size of the site.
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
 * Every column a rectangle in metres touches, edges included, as a `Rect` whose units are columns; `span` is a
 * column's width in metres.
 */
export const metreColumns = (area: Rect, span: number): Rect => ({
  x0: Math.floor(area.x0 / span),
  z0: Math.floor(area.z0 / span),
  x1: Math.floor(area.x1 / span) + 1,
  z1: Math.floor(area.z1 / span) + 1,
});

const keyOf = (cx: number, cz: number) => `${cx},${cz}`;

/** Items filed under every column they occupy, each column keeping the order the items were given in. */
export class ColumnIndex<T> {
  private readonly buckets = new Map<string, { readonly cx: number; readonly cz: number; readonly items: T[] }>();

  constructor(entries: Iterable<T>, columnsOf: (item: T) => Rect) {
    for (const item of entries) {
      const { x0, z0, x1, z1 } = columnsOf(item);
      for (let cx = x0; cx < x1; cx++) {
        for (let cz = z0; cz < z1; cz++) {
          const key = keyOf(cx, cz);
          const bucket = this.buckets.get(key) ?? { cx, cz, items: [] };
          bucket.items.push(item);
          this.buckets.set(key, bucket);
        }
      }
    }
    for (const { items } of this.buckets.values()) {
      Object.freeze(items);
    }
  }

  /** The items filed under one column, in the order they were given. */
  in(cx: number, cz: number): readonly T[] {
    return this.buckets.get(keyOf(cx, cz))?.items ?? [];
  }

  /**
   * The items filed under any column of a rectangle of columns, in no promised order; an item filed under several of
   * those columns comes once per column, so a caller dedupes and orders what it keeps.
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
