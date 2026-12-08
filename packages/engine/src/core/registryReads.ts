import type { Registry } from './content.ts';

/** The registry field a read came from, and the entry key, or `WHOLE` for a read of the whole field. */
const WHOLE = Symbol('whole field');
type ReadKey = unknown;

/** Each read entry's print, by field and key: what a reuse must find again. */
type Reads = Map<string, Map<ReadKey, string>>;

interface Entry<T> {
  readonly reads: Reads;
  readonly value: T;
}

/**
 * Reuses a computation over a registry when every registry entry it read prints the same in the registry it is asked
 * of. The reads are recorded as the computation makes them, through a view of the registry, so its inputs are never
 * listed by hand. Two registries built from the same content print alike, so a selection that loads a pack on top of
 * another reuses what the other computed wherever the pack changed nothing it read. A reuse needs the computation to
 * depend on its registry only through what it reads, and on nothing else that can differ between calls.
 *
 * A value prints by its data. A function or an instance of a class prints as itself alone, so a computation that read
 * one is reused only with that same registry. Whether a value is reused never depends on which registry first filled
 * the memo, so results do not depend on the order registries are asked of. Prints are kept by value object, so no
 * registry may change while the memo holds it.
 */
export class RegistryReadMemo<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly prints = new WeakMap<object, string>();
  private opaque = 0;

  run(registry: Registry, id: string, compute: (registry: Registry) => T): T {
    const entry = this.entries.get(id);
    if (entry && this.unchanged(registry, entry.reads)) {
      return entry.value;
    }
    const reads: Reads = new Map();
    const value = compute(this.recording(registry, reads));
    this.entries.set(id, { reads, value });
    return value;
  }

  private unchanged(registry: Registry, reads: Reads): boolean {
    for (const [field, keys] of reads) {
      const value: unknown = registry[field as keyof Registry];
      for (const [key, print] of keys) {
        if (this.printOf(key === WHOLE ? value : (value as Map<unknown, unknown>).get(key)) !== print) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * A view of `registry` that notes each read: an entry looked up in a map field by its key, anything else as the whole
   * field. A view is made per computation, so a cache another computation keyed by the registry never hides a read.
   */
  private recording(registry: Registry, reads: Reads): Registry {
    const note = (field: string, key: ReadKey, value: unknown) => {
      let keys = reads.get(field);
      if (!keys) {
        keys = new Map();
        reads.set(field, keys);
      }
      if (!keys.has(key)) {
        keys.set(key, this.printOf(value));
      }
    };
    const fields = new Map<string, unknown>();
    return new Proxy(registry, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof property !== 'string') {
          return value;
        }
        if (!(value instanceof Map)) {
          note(property, WHOLE, value);
          return value;
        }
        let view = fields.get(property);
        if (!view) {
          view = mapView(
            value,
            (key) => note(property, key, value.get(key)),
            () => note(property, WHOLE, value),
          );
          fields.set(property, view);
        }
        return view;
      },
    });
  }

  /** The print of a value: its data in order, or a token of its own when it is not plain data. */
  private printOf(value: unknown): string {
    if (value === undefined) {
      return 'u';
    }
    if (value === null || typeof value === 'boolean' || typeof value === 'string') {
      return JSON.stringify(value);
    }
    if (typeof value === 'number') {
      return Object.is(value, -0) ? '-0' : String(value);
    }
    if (typeof value !== 'object') {
      return this.token();
    }
    const known = this.prints.get(value);
    if (known !== undefined) {
      return known;
    }
    // A value under print is marked first, so a cycle prints as a token instead of recursing.
    this.prints.set(value, this.token());
    const print = this.printData(value);
    this.prints.set(value, print);
    return print;
  }

  private printData(value: object): string {
    if (Array.isArray(value)) {
      return `[${value.map((item) => this.printOf(item)).join(',')}]`;
    }
    if (value instanceof Map) {
      return `M{${[...value].map(([key, item]) => `${this.printOf(key)}:${this.printOf(item)}`).join(',')}}`;
    }
    if (value instanceof Set) {
      return `S{${[...value].map((item) => this.printOf(item)).join(',')}}`;
    }
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
      return `${value.constructor.name}[${Array.from(value as unknown as ArrayLike<number>).join(',')}]`;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return this.token();
    }
    return `{${Object.entries(value)
      .map(([key, item]) => `${JSON.stringify(key)}:${this.printOf(item)}`)
      .join(',')}}`;
  }

  private token(): string {
    this.opaque += 1;
    return `#${this.opaque}`;
  }
}

/** A map whose `get` and `has` note the key they look up, and whose every other use notes the whole map. */
const mapView = <K, V>(map: Map<K, V>, noteKey: (key: K) => void, noteWhole: () => void): Map<K, V> =>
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
          noteKey(key);
          return target.has(key);
        };
      }
      noteWhole();
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
