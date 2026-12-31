import type { Registry } from './content.ts';

/** The registry field a read came from, and the entry key, or `WHOLE` for a read of the whole field. */
const WHOLE = Symbol('whole field');
type ReadKey = unknown;

/** What a read found: the value itself, or only whether the entry exists. */
type Read = { readonly value: unknown } | { readonly present: boolean };

/** Each read, by field and key: what a reuse must find again. */
type Reads = Map<string, Map<ReadKey, Read>>;

interface Entry {
  readonly reads: Reads;
  readonly value: unknown;
}

/**
 * Reuses a computation over a registry when every registry entry it read holds the same data in the registry it is
 * asked of. The reads are recorded as the computation makes them, through a view of the registry, so its inputs are
 * never listed by hand. Two registries built from the same content hold the same data, so a selection that loads a
 * pack on top of another reuses what the other computed wherever the pack changed nothing it read. A reuse needs the
 * computation to depend on its registry only through what it reads, and on nothing else that can differ between calls.
 *
 * Values are compared by their data, order included, and never written out: registries that share their parsed rows
 * are then compared by identity. A value holding a function or an instance of a class is never the same as any other,
 * so a computation that read one is never reused. A `has` notes only whether the entry exists, so a change to an entry
 * the computation only looked for does not stop a reuse. Whether a value is reused never depends on which registry
 * first filled the memo, so results do not depend on the order registries are asked of. The memo keeps the values it
 * was shown, so no registry may change while it holds them.
 */
/** Bounded per-id LRU size so a single differing selection does not evict a shared baseline entry. */
const MAX_MEMO_ENTRIES = 8;

export class RegistryReadMemo {
  private readonly entries = new Map<string, Entry[]>();
  private readonly plain = new WeakMap<object, boolean>();
  private readonly bases = new WeakMap<Registry, Registry>();

  /** `id` names one computation, whose result type the caller keeps the same on every call. */
  run<T>(registry: Registry, id: string, compute: (registry: Registry) => T): T {
    const base = this.bases.get(registry) ?? registry;
    const nested = this.bases.has(registry);
    const bucket = this.entries.get(id);
    const hit = bucket ? this.findHit(bucket, base) : undefined;
    if (hit) {
      if (nested) {
        this.replay(registry, base, hit.reads);
      }
      return hit.value as T;
    }
    const reads: Reads = new Map();
    const view = this.recording(registry, base, reads);
    this.bases.set(view, base);
    const value = compute(view);
    this.remember(id, bucket, { reads, value });
    return value;
  }

  private findHit(bucket: Entry[], base: Registry): Entry | undefined {
    for (let index = 0; index < bucket.length; index += 1) {
      const entry = bucket[index]!;
      if (this.unchanged(base, entry.reads)) {
        if (index > 0) {
          bucket.splice(index, 1);
          bucket.unshift(entry);
        }
        return entry;
      }
    }
    return undefined;
  }

  private remember(id: string, bucket: Entry[] | undefined, entry: Entry): void {
    if (bucket) {
      bucket.unshift(entry);
      if (bucket.length > MAX_MEMO_ENTRIES) {
        bucket.length = MAX_MEMO_ENTRIES;
      }
    } else {
      this.entries.set(id, [entry]);
    }
  }

  private replay(parent: Registry, base: Registry, reads: Reads): void {
    for (const [field, keys] of reads) {
      const baseValue: unknown = base[field as keyof Registry];
      if (!(baseValue instanceof Map)) {
        void parent[field as keyof Registry];
        continue;
      }
      const parentMap = parent[field as keyof Registry] as Map<unknown, unknown>;
      for (const [key, read] of keys) {
        if (key === WHOLE) {
          void parentMap.size;
        } else if ('value' in read) {
          parentMap.get(key);
        } else {
          parentMap.has(key);
        }
      }
    }
  }

  private unchanged(registry: Registry, reads: Reads): boolean {
    for (const [field, keys] of reads) {
      const value: unknown = registry[field as keyof Registry];
      for (const [key, read] of keys) {
        if (!this.found(key === WHOLE ? { value } : { map: value as Map<unknown, unknown>, key }, read)) {
          return false;
        }
      }
    }
    return true;
  }

  private found(at: { value: unknown } | { map: Map<unknown, unknown>; key: unknown }, read: Read): boolean {
    if ('present' in read) {
      return 'map' in at && at.map.has(at.key) === read.present;
    }
    const now = 'map' in at ? at.map.get(at.key) : at.value;
    // Only the value read is tested for being data: what matches it holds data too, so the new one is never walked twice.
    return this.isData(read.value) && sameData(read.value, now);
  }

  /**
   * A view of `registry` that notes each read: an entry looked up in a map field by its key, anything else as the whole
   * field. A view is made per computation, so a cache another computation keyed by the registry never hides a read.
   * Layered over a parent view when nested, propagating reads outward while recording raw `base` values.
   */
  private recording(registry: Registry, base: Registry, reads: Reads): Registry {
    const keysOf = (field: string) => {
      let keys = reads.get(field);
      if (!keys) {
        keys = new Map();
        reads.set(field, keys);
      }
      return keys;
    };
    // A value says whether the entry exists too, so it replaces an existence read and is never replaced by one.
    const note = (field: string, key: ReadKey, value: unknown) => {
      const keys = keysOf(field);
      const known = keys.get(key);
      if (!(known && 'value' in known)) {
        keys.set(key, { value });
      }
    };
    const notePresence = (field: string, key: ReadKey, present: boolean) => {
      const keys = keysOf(field);
      if (!keys.has(key)) {
        keys.set(key, { present });
      }
    };
    const fields = new Map<string, unknown>();
    return new Proxy(registry, {
      get: (target, property, receiver) => {
        if (typeof property !== 'string') {
          return Reflect.get(target, property, receiver);
        }
        const baseValue: unknown = base[property as keyof Registry];
        if (!(baseValue instanceof Map)) {
          const value: unknown = Reflect.get(target, property, receiver);
          note(property, WHOLE, baseValue);
          return value;
        }
        let view = fields.get(property);
        if (!view) {
          const parentMap = Reflect.get(target, property, receiver) as Map<unknown, unknown>;
          view = mapView(
            parentMap,
            (key) => note(property, key, baseValue.get(key)),
            (key) => notePresence(property, key, baseValue.has(key)),
            () => note(property, WHOLE, baseValue),
          );
          fields.set(property, view);
        }
        return view;
      },
    });
  }

  /** Whether a value is plain data all the way down, kept by object so shared rows are walked once. */
  private isData(value: unknown): boolean {
    if (typeof value !== 'object' || value === null) {
      return value === null || ['undefined', 'boolean', 'number', 'string'].includes(typeof value);
    }
    let known = this.plain.get(value);
    if (known === undefined) {
      // A value under test is marked first, so a cycle counts as not data instead of recursing.
      this.plain.set(value, false);
      known = this.holdsData(value);
      this.plain.set(value, known);
    }
    return known;
  }

  private holdsData(value: object): boolean {
    if (value instanceof Map) {
      return [...value].every(([key, item]) => this.isData(key) && this.isData(item));
    }
    if (Array.isArray(value) || value instanceof Set) {
      return [...value].every((item) => this.isData(item));
    }
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
      return true;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    return (
      (prototype === Object.prototype || prototype === null) && Object.values(value).every((item) => this.isData(item))
    );
  }
}

/** Whether two plain data values hold the same data in the same order. */
const sameData = (was: unknown, now: unknown): boolean => {
  if (Object.is(was, now)) {
    return true;
  }
  if (typeof was !== 'object' || typeof now !== 'object' || was === null || now === null) {
    return false;
  }
  if (Array.isArray(was)) {
    return Array.isArray(now) && sameItems(was, now);
  }
  if (was instanceof Map) {
    return now instanceof Map && sameEntries(was, now);
  }
  if (was instanceof Set) {
    return now instanceof Set && sameItems([...was], [...now]);
  }
  if (ArrayBuffer.isView(was)) {
    return (
      ArrayBuffer.isView(now) &&
      was.constructor === now.constructor &&
      sameItems(was as unknown as ArrayLike<unknown>, now as unknown as ArrayLike<unknown>)
    );
  }
  const prototype: unknown = Object.getPrototypeOf(now);
  if (prototype !== Object.prototype && prototype !== null) {
    return false;
  }
  const keys = Object.keys(was);
  return (
    sameItems(keys, Object.keys(now)) &&
    keys.every((key) => sameData((was as Record<string, unknown>)[key], (now as Record<string, unknown>)[key]))
  );
};

const sameEntries = (was: ReadonlyMap<unknown, unknown>, now: ReadonlyMap<unknown, unknown>): boolean => {
  if (was.size !== now.size) {
    return false;
  }
  const others = now.entries();
  for (const [key, value] of was) {
    const [otherKey, otherValue] = others.next().value!;
    if (!(sameData(key, otherKey) && sameData(value, otherValue))) {
      return false;
    }
  }
  return true;
};

const sameItems = (was: ArrayLike<unknown>, now: ArrayLike<unknown>): boolean => {
  if (was.length !== now.length) {
    return false;
  }
  for (let index = 0; index < was.length; index += 1) {
    if (!sameData(was[index], now[index])) {
      return false;
    }
  }
  return true;
};

/** A map whose `get` notes the entry it looks up, whose `has` notes whether it exists, and whose every other use notes the whole map. */
const mapView = <K, V>(
  map: Map<K, V>,
  noteKey: (key: K) => void,
  notePresence: (key: K) => void,
  noteWhole: () => void,
): Map<K, V> =>
  new Proxy(map, {
    get: (target, property) => {
      if (property === 'get') {
        return (key: K) => {
          noteKey(key);
          return target.get(key);
        };
      }
      if (property === 'has') {
        return (key: K) => {
          notePresence(key);
          return target.has(key);
        };
      }
      noteWhole();
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
