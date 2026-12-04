// biome-ignore-all lint/style/noExcessiveClassesPerFile: file and directory are private parts of one physical-store fixture.
import { inspectSaveSlots, openSaveSlot, sealSaveSlot } from '@skelly/engine/save';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const encode = (s: string) => new TextEncoder().encode(s);
interface Pair {
  a: ArrayBuffer | null;
  b: ArrayBuffer | null;
}
interface Reply {
  id: number;
  result?: unknown;
  error?: string;
  errorKind?: string;
}
interface Scope {
  onmessage: (event: { data: Record<string, unknown> }) => Promise<void>;
}
let sequence = 0;
const replies = new Map<number, Reply>();
let failWrite = false;

class Directory {
  readonly name: string;
  readonly kind = 'directory';
  readonly children = new Map<string, Directory | File>();
  constructor(name: string) {
    this.name = name;
  }
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<Directory> {
    if (!this.children.has(name) && options?.create) {
      this.children.set(name, new Directory(name));
    }
    const child = this.children.get(name);
    return child instanceof Directory
      ? Promise.resolve(child)
      : Promise.reject(new DOMException('missing', 'NotFoundError'));
  }
  getFileHandle(name: string, options?: { create?: boolean }): Promise<File> {
    if (!this.children.has(name) && options?.create) {
      this.children.set(name, new File(name));
    }
    const child = this.children.get(name);
    return child instanceof File
      ? Promise.resolve(child)
      : Promise.reject(new DOMException('missing', 'NotFoundError'));
  }
  async *values() {
    yield* this.children.values();
  }
  removeEntry(name: string): Promise<void> {
    this.children.delete(name);
    return Promise.resolve();
  }
}
class File {
  readonly name: string;
  readonly kind = 'file';
  bytes = new Uint8Array();
  constructor(name: string) {
    this.name = name;
  }
  createSyncAccessHandle() {
    return Promise.resolve({
      getSize: () => this.bytes.length,
      read: (buffer: Uint8Array, { at }: { at: number }) => {
        const part = this.bytes.subarray(at, at + buffer.length);
        buffer.set(part);
        return part.length;
      },
      write: (buffer: Uint8Array, { at }: { at: number }) => {
        if (failWrite) {
          throw new Error('fixture physical write failed');
        }
        const next = new Uint8Array(Math.max(this.bytes.length, at + buffer.length));
        next.set(this.bytes);
        next.set(buffer, at);
        this.bytes = next;
        return buffer.length;
      },
      truncate: (size: number) => {
        this.bytes = this.bytes.slice(0, size);
      },
      flush: () => undefined,
      close: () => undefined,
    });
  }
}
let root: Directory;
beforeEach(async () => {
  vi.resetModules();
  root = new Directory('root');
  failWrite = false;
  replies.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('navigator', { storage: { getDirectory: () => Promise.resolve(root) } });
  vi.stubGlobal('postMessage', (reply: Reply) => replies.set(reply.id, reply));
  vi.stubGlobal('close', () => undefined);
  await import('@skelly/presentation/internal/worker/save.worker.ts');
});
afterEach(() => vi.unstubAllGlobals());
const request = async <T>(operation: string, data: Record<string, unknown> = {}): Promise<T> => {
  sequence += 1;
  const id = sequence;
  await (globalThis as unknown as Scope).onmessage({ data: { id, operation, ...data } });
  const reply = replies.get(id);
  if (!reply) {
    throw new Error('Worker did not reply');
  }
  if (reply.error) {
    throw Object.assign(new Error(reply.error), { kind: reply.errorKind });
  }
  return reply.result as T;
};
const read = (namespace: string) => request<Pair>('read', { namespace });
const commit = async (
  namespace: string,
  generation: number,
  retirement?: { worldId: string; generation: number },
  crashAt?: string,
) =>
  request('commit', {
    namespace,
    generation,
    slot: generation % 2 ? 'a' : 'b',
    expected: await read(namespace),
    payload: encode(`fixture:${namespace}:${generation}`).buffer,
    ...(retirement ? { retirement } : {}),
    ...(crashAt ? { crashAt } : {}),
  });
const latest = async (namespace: string) => (await inspectSaveSlots(namespace, await read(namespace))).valid[0]?.record;

it.each(['opfs', 'indexeddb'])('%s keeps recency independent of generation and failed commits', async (backend) => {
  await request('probe', { preferredBackend: backend });
  await commit(first, 1);
  await commit(first, 2);
  await commit(second, 1);
  const older = (await latest(first))!;
  const newer = (await latest(second))!;
  expect(older.generation).toBeGreaterThan(newer.generation);
  expect(newer.ordinal).toBeGreaterThan(older.ordinal);
  if (backend === 'opfs') {
    failWrite = true;
  }
  await expect(commit(second, 2, undefined, backend === 'indexeddb' ? 'after-put' : undefined)).rejects.toThrow();
  failWrite = false;
  expect((await latest(second))?.ordinal).toBe(newer.ordinal);
  await commit(first, 3);
  expect((await latest(first))?.ordinal).toBe(newer.ordinal + 1);
});

it.each(['opfs', 'indexeddb'])(
  '%s retains a replacement victim through a failed first write and retries durable cleanup idempotently',
  async (backend) => {
    await request('probe', { preferredBackend: backend });
    await commit(first, 1);
    const before = await read(first);
    const intent = { worldId: first, generation: 1 };
    if (backend === 'opfs') {
      failWrite = true;
    }
    await expect(commit(second, 1, intent, backend === 'indexeddb' ? 'after-put' : undefined)).rejects.toThrow();
    failWrite = false;
    expect(await read(first)).toEqual(before);
    expect(await request('retire', { namespace: second })).toBe('none');
    await commit(second, 1, intent);
    expect((await latest(second))?.retirement).toEqual(intent);
    expect(await read(first)).toEqual(before);
    expect(await request('retire', { namespace: second })).toBe('deleted');
    expect(await request('retire', { namespace: second })).toBe('deleted');
    expect(await read(first)).toEqual({ a: null, b: null });
    expect(await latest(second)).toBeDefined();
  },
);

it.each(['opfs', 'indexeddb'])('%s preserves a victim that advanced after replacement selection', async (backend) => {
  await request('probe', { preferredBackend: backend });
  await commit(first, 1);
  await commit(second, 1, { worldId: first, generation: 1 });
  await commit(first, 2);
  const advanced = await read(first);
  expect(await request('retire', { namespace: second })).toBe('conflict');
  expect(await read(first)).toEqual(advanced);
});

it('IndexedDB serializes the global ordinal even when different worlds race without Web Locks', async () => {
  await request('probe', { preferredBackend: 'indexeddb' });
  await Promise.all([commit(first, 1), commit(second, 1)]);
  const ordinals = [(await latest(first))!.ordinal, (await latest(second))!.ordinal];
  expect(new Set(ordinals).size).toBe(ordinals.length);
});

it('IndexedDB compares the actual slot pair inside its write transaction', async () => {
  await request('probe', { preferredBackend: 'indexeddb' });
  const expected = await read(first);
  await commit(first, 1);
  const before = await read(first);
  await expect(
    request('commit', { namespace: first, generation: 1, slot: 'a', expected, payload: encode('stale').buffer }),
  ).rejects.toMatchObject({ kind: 'conflict' });
  expect(await read(first)).toEqual(before);
});

it.each(['opfs', 'indexeddb'])(
  '%s inventories old physical bytes for export without admitting or changing them',
  async (backend) => {
    const address = 'a'.repeat(64);
    const original = encode('not even an old header; physical evidence only');
    if (backend === 'opfs') {
      const directory = await (await root.getDirectoryHandle('skelly-saves', { create: true })).getDirectoryHandle(
        address,
        { create: true },
      );
      (await directory.getFileHandle('a.sav', { create: true })).bytes = original;
    } else {
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('skelly-save-slots', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('slots', { keyPath: ['namespace', 'slot'] });
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('slots', 'readwrite');
          tx.objectStore('slots').put({ namespace: address, slot: 'a', bytes: original.buffer });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    }
    await request('probe', { preferredBackend: backend });
    expect(await request('old-list')).toEqual([address]);
    expect(await request('list')).toEqual([]);
    const exported = await request<Pair>('old-read', { namespace: address });
    expect(new Uint8Array(exported.a!)).toEqual(original);
    await commit(first, 1);
    expect(await request('old-read', { namespace: address })).toEqual(exported);
    await expect(openSaveSlot(original, first)).rejects.toThrow();
    await expect(sealSaveSlot(address, 1, original)).rejects.toThrow();
  },
);
