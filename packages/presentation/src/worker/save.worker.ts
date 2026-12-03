// biome-ignore-all lint/performance/noAwaitInLoops: ordinal allocation and recovery serialize physical records, not independent work.
import { compareCodeUnits } from '@skelly/engine/packs';
import {
  encodeSave,
  inspectSaveSlots,
  SAVE_RECORD_HEADER_BYTES,
  SAVE_RECORD_MAX_BYTES,
  SAVE_WORLD_ID,
  type SaveSnapshot,
  SaveStorageError,
  type SaveStorageErrorKind,
  type SaveVersionComponents,
  type SaveWorldOptions,
  SHA256_HEX,
  sealSaveSlot,
} from '@skelly/engine/save';
import { createDurableWriteTransaction } from '../presentation/indexedDbCommit.ts';

const DATABASE = 'skelly-save-slots';
const DATABASE_VERSION = 2;
const STORE = 'world-slots';
const ROOT_DIRECTORY = 'skelly-saves';
const SLOT_NAMES = ['a', 'b'] as const;
type SlotName = (typeof SLOT_NAMES)[number];
type Backend = 'opfs' | 'indexeddb';
interface SlotPair {
  readonly a: ArrayBuffer | null;
  readonly b: ArrayBuffer | null;
}
interface RequestMessage {
  readonly id: number;
  readonly operation: 'probe' | 'list' | 'encode' | 'read' | 'commit' | 'retire' | 'old-list' | 'old-read';
  readonly preferredBackend?: 'auto' | Backend;
  readonly webLocks?: boolean;
  readonly namespace?: string;
  readonly slot?: SlotName;
  readonly generation?: number;
  readonly payload?: ArrayBuffer;
  readonly snapshot?: SaveSnapshot;
  readonly worldOptions?: SaveWorldOptions;
  readonly version?: SaveVersionComponents;
  readonly buildRevision?: string;
  readonly expected?: SlotPair;
  readonly crashAt?: string;
  readonly retirement?: { readonly worldId: string; readonly generation: number };
}
interface ResponseMessage {
  readonly id: number;
  readonly result?: unknown;
  readonly error?: string;
  readonly errorKind?: SaveStorageErrorKind | undefined;
}

interface SaveStorageManager extends StorageManager {
  getDirectory: () => Promise<FileSystemDirectoryHandle>;
}
interface SyncAccessHandle {
  getSize: () => number;
  read: (buffer: Uint8Array, options: { at: number }) => number;
  write: (buffer: Uint8Array, options: { at: number }) => number;
  truncate: (size: number) => void;
  flush: () => void;
  close: () => void;
}
interface SyncFileHandle extends FileSystemFileHandle {
  createSyncAccessHandle: () => Promise<SyncAccessHandle>;
}
interface WorkerScope {
  readonly navigator: Navigator & { readonly storage: SaveStorageManager };
  onmessage: ((event: MessageEvent<RequestMessage>) => void | Promise<void>) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  close: () => void;
}
const scope = globalThis as unknown as WorkerScope;
let backend: Backend | undefined;
let databasePromise: Promise<IDBDatabase> | undefined;

const reply = (message: ResponseMessage, transfers: Transferable[] = []): void => {
  scope.postMessage(message, transfers);
};

const openDatabase = (): Promise<IDBDatabase> => {
  databasePromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: ['namespace', 'slot'] });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open save IndexedDB'));
    request.onblocked = () => reject(new Error('Opening save IndexedDB is blocked by another tab'));
  });
  return databasePromise;
};

const namespaceDirectory = async (namespace: string, create: boolean): Promise<FileSystemDirectoryHandle> => {
  if (!(SAVE_WORLD_ID.test(namespace) || (!create && SHA256_HEX.test(namespace)))) {
    throw new Error('Invalid save address');
  }
  const root = await scope.navigator.storage.getDirectory();
  const saves = await root.getDirectoryHandle(ROOT_DIRECTORY, { create });
  return saves.getDirectoryHandle(namespace, { create });
};

const readOpfsSlot = async (namespace: string, slot: SlotName): Promise<ArrayBuffer | null> => {
  let directory: FileSystemDirectoryHandle;
  try {
    directory = await namespaceDirectory(namespace, false);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') {
      return null;
    }
    throw error;
  }
  let file: FileSystemFileHandle;
  try {
    file = await directory.getFileHandle(`${slot}.sav`);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') {
      return null;
    }
    throw error;
  }
  const access = await (file as SyncFileHandle).createSyncAccessHandle();
  try {
    const size = access.getSize();
    if (size > SAVE_RECORD_MAX_BYTES + SAVE_RECORD_HEADER_BYTES + 1024) {
      throw new Error('Save slot exceeds storage limit; raw export would be incomplete');
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const count = access.read(bytes.subarray(offset), { at: offset });
      if (count === 0) {
        break;
      }
      offset += count;
    }
    return bytes.subarray(0, offset).slice().buffer;
  } finally {
    access.close();
  }
};

const readIdbSlots = async (namespace: string, storeName = STORE): Promise<SlotPair> => {
  const db = await openDatabase();
  if (!db.objectStoreNames.contains(storeName)) {
    return { a: null, b: null };
  }
  const tx = db.transaction(storeName, 'readonly');
  const store = tx.objectStore(storeName);
  const values = await Promise.all(
    SLOT_NAMES.map(
      (slot) =>
        new Promise<ArrayBuffer | null>((resolve, reject) => {
          const request = store.get([namespace, slot]);
          request.onsuccess = () => {
            const bytes = (request.result?.bytes as ArrayBuffer | undefined) ?? null;
            if (bytes && bytes.byteLength > SAVE_RECORD_MAX_BYTES + SAVE_RECORD_HEADER_BYTES + 1024) {
              reject(new Error('Save record exceeds storage limit; export would be incomplete'));
              return;
            }
            resolve(bytes);
          };
          request.onerror = () => reject(request.error ?? new Error('Could not read a save slot'));
        }),
    ),
  );
  await transactionDone(tx);
  return { a: values[0]!, b: values[1]! };
};

const transactionDone = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Save IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('Save IndexedDB transaction failed'));
  });

const listOpfsNamespaces = async (preserved = false): Promise<string[]> => {
  let saves: FileSystemDirectoryHandle;
  try {
    const root = await scope.navigator.storage.getDirectory();
    saves = await root.getDirectoryHandle(ROOT_DIRECTORY);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') {
      return [];
    }
    throw error;
  }
  const namespaces: string[] = [];
  for await (const handle of saves.values()) {
    if (handle.kind === 'directory' && (preserved ? SHA256_HEX : SAVE_WORLD_ID).test(handle.name)) {
      namespaces.push(handle.name);
    }
  }
  return namespaces.sort(compareCodeUnits);
};

const listIdbNamespaces = async (preserved = false): Promise<string[]> => {
  const db = await openDatabase();
  const storeName = preserved ? 'slots' : STORE;
  if (!db.objectStoreNames.contains(storeName)) {
    return [];
  }
  const tx = db.transaction(storeName, 'readonly');
  const request = tx.objectStore(storeName).getAllKeys();
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not list save namespaces'));
  });
  await transactionDone(tx);
  return [
    ...new Set(
      keys.flatMap((key) =>
        Array.isArray(key) && typeof key[0] === 'string' && (preserved ? SHA256_HEX : SAVE_WORLD_ID).test(key[0])
          ? [key[0]]
          : [],
      ),
    ),
  ].sort();
};

const listNamespaces = (): Promise<string[]> => {
  if (backend === 'opfs') {
    return listOpfsNamespaces();
  }
  return listIdbNamespaces();
};

const readSlots = async (namespace: string): Promise<SlotPair> => {
  if (backend === 'opfs') {
    const results = await Promise.allSettled([readOpfsSlot(namespace, 'a'), readOpfsSlot(namespace, 'b')]);
    const lockFailure = results.find(
      (result): result is PromiseRejectedResult =>
        result.status === 'rejected' &&
        result.reason instanceof DOMException &&
        result.reason.name === 'NoModificationAllowedError',
    );
    if (lockFailure) {
      throw new SaveStorageError('lock', 'OPFS save slot is open in another context; retry the read');
    }
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) {
      throw failure.reason;
    }
    return {
      a: (results[0] as PromiseFulfilledResult<ArrayBuffer | null>).value,
      b: (results[1] as PromiseFulfilledResult<ArrayBuffer | null>).value,
    };
  }
  return readIdbSlots(namespace);
};

const sameBytes = (left: ArrayBuffer | null, right: ArrayBuffer | null): boolean => {
  if (left === null || right === null) {
    return left === right;
  }
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  return a.every((byte, index) => byte === b[index]);
};

const samePair = (left: SlotPair, right: SlotPair): boolean => sameBytes(left.a, right.a) && sameBytes(left.b, right.b);

const injectCrash = (request: RequestMessage, stage: string): boolean => {
  if (request.crashAt !== stage) {
    return false;
  }
  scope.close();
  return true;
};

const hangAfterInjectedCrash = (): Promise<never> =>
  new Promise((_resolve) => {
    // The closed worker must not report success after a simulated termination point.
  });

const probeOpfs = async (): Promise<void> => {
  const root = await scope.navigator.storage.getDirectory();
  const probeDirectory = await root.getDirectoryHandle(ROOT_DIRECTORY, { create: true });
  const name = `probe-${crypto.randomUUID()}.tmp`;
  const file = await probeDirectory.getFileHandle(name, { create: true });
  const access = await (file as SyncFileHandle).createSyncAccessHandle();
  try {
    access.write(new Uint8Array([0x5a]), { at: 0 });
    access.flush();
  } finally {
    access.close();
  }
  await probeDirectory.removeEntry(name);
};

const probeOpfsWithDeadline = async (): Promise<void> => {
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = globalThis.setTimeout(() => reject(new Error('OPFS capability probe timed out')), 3000);
  });
  try {
    await Promise.race([probeOpfs(), deadline]);
  } finally {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer);
    }
  }
};

const selectBackend = async (request: RequestMessage): Promise<Backend> => {
  if (request.preferredBackend === 'indexeddb') {
    await openDatabase();
    return 'indexeddb';
  }
  if (request.preferredBackend === 'opfs') {
    await probeOpfsWithDeadline();
    return 'opfs';
  }
  if (request.webLocks) {
    try {
      await probeOpfsWithDeadline();
      return 'opfs';
    } catch {
      // A partial OPFS implementation is not enough; the complete sync-worker path must work.
    }
  }
  await openDatabase();
  return 'indexeddb';
};

const readRequest = async (request: RequestMessage): Promise<SlotPair> => {
  if (!request.namespace) {
    throw new Error('Save namespace is required');
  }
  const slots = await readSlots(request.namespace);
  return slots;
};

const writeOpfs = async (request: RequestMessage, packed: Uint8Array): Promise<void> => {
  const namespace = request.namespace!;
  const slot = request.slot!;
  const directory = await namespaceDirectory(namespace, true);
  const file = await directory.getFileHandle(`${slot}.sav`, { create: true });
  const access = await (file as SyncFileHandle).createSyncAccessHandle();
  try {
    if (injectCrash(request, 'before-truncate')) {
      return hangAfterInjectedCrash();
    }
    access.truncate(0);
    if (injectCrash(request, 'after-truncate')) {
      return hangAfterInjectedCrash();
    }
    const partialLength = Math.max(1, Math.floor(packed.byteLength / 2));
    access.write(packed.subarray(0, partialLength), { at: 0 });
    if (injectCrash(request, 'after-partial-write')) {
      return hangAfterInjectedCrash();
    }
    access.write(packed.subarray(partialLength), { at: partialLength });
    if (injectCrash(request, 'after-write')) {
      return hangAfterInjectedCrash();
    }
    access.flush();
    if (injectCrash(request, 'after-flush')) {
      return hangAfterInjectedCrash();
    }
  } finally {
    access.close();
  }
};

const writeIdb = async (
  request: RequestMessage,
  packed: Uint8Array,
  sequence: number,
  ordinal: number,
): Promise<'committed' | 'conflict' | 'sequence'> => {
  const db = await openDatabase();
  const namespace = request.namespace!;
  const targetSlot = request.slot!;
  if (injectCrash(request, 'before-transaction')) {
    return hangAfterInjectedCrash();
  }
  const tx = createDurableWriteTransaction(db, STORE);
  const store = tx.objectStore(STORE);
  const current: Partial<Record<SlotName, ArrayBuffer | null>> = {};
  let compared = 0;
  let conflict = false;
  let sequenceConflict = false;
  const sequenceGet = store.get(['@sequence', 'a']);
  sequenceGet.onsuccess = () => {
    sequenceConflict = (sequenceGet.result?.ordinal ?? 0) !== sequence;
  };
  for (const slot of SLOT_NAMES) {
    const get = store.get([namespace, slot]);
    get.onsuccess = () => {
      current[slot] = (get.result?.bytes as ArrayBuffer | undefined) ?? null;
      compared += 1;
      if (compared !== SLOT_NAMES.length) {
        return;
      }
      const expected = request.expected!;
      conflict = !samePair({ a: current.a!, b: current.b! }, expected);
      if (conflict || sequenceConflict || request.crashAt === 'after-read') {
        tx.abort();
        return;
      }
      store.put({ namespace: '@sequence', slot: 'a', ordinal });
      store.put({ namespace, slot: targetSlot, bytes: packed.slice().buffer });
      if (request.crashAt === 'after-put') {
        tx.abort();
      }
    };
  }
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => {
      if (request.crashAt === 'after-commit') {
        scope.close();
        return;
      }
      resolve('committed');
    };
    tx.onabort = () => {
      if (sequenceConflict) {
        resolve('sequence');
      } else if (conflict) {
        resolve('conflict');
      } else {
        reject(new Error(`Save IndexedDB transaction aborted${request.crashAt ? ` at ${request.crashAt}` : ''}`));
      }
    };
    tx.onerror = () => reject(tx.error ?? new Error('Save IndexedDB transaction failed'));
  });
};

const encodeRequest = (request: RequestMessage): Promise<Uint8Array> => {
  if (
    !(request.snapshot && request.worldOptions && request.version && request.buildRevision) ||
    request.generation === undefined
  ) {
    throw new Error('Save snapshot, identity, world options and generation are required');
  }
  return encodeSave(request.snapshot, {
    generation: request.generation,
    savedAtRealMs: Date.now(),
    worldOptions: request.worldOptions,
    version: request.version,
    buildRevision: request.buildRevision,
  });
};

const commitRequest = async (request: RequestMessage): Promise<void> => {
  const { namespace, slot, generation, payload } = request;
  if (namespace === undefined || slot === undefined || generation === undefined || payload === undefined) {
    throw new Error('Save namespace, slot, generation and payload are required');
  }
  if (!SAVE_WORLD_ID.test(namespace)) {
    throw new Error('Invalid world save address');
  }
  if (backend === 'opfs') {
    const ordinal = await nextOrdinal();
    const packed = await sealSaveSlot(namespace, generation, new Uint8Array(payload), {
      ordinal,
      ...(request.retirement ? { retirement: request.retirement } : {}),
    });
    const current = await readSlots(namespace);
    if (!samePair(current, request.expected!)) {
      throw new SaveStorageError('conflict', 'Save slots changed during OPFS commit');
    }
    await writeOpfs(request, packed);
    return;
  }
  for (;;) {
    const sequence = await readSequence();
    const ordinal = Math.max(sequence + 1, await nextOrdinal());
    const packed = await sealSaveSlot(namespace, generation, new Uint8Array(payload), {
      ordinal,
      ...(request.retirement ? { retirement: request.retirement } : {}),
    });
    const result = await writeIdb(request, packed, sequence, ordinal);
    if (result === 'sequence') {
      continue;
    }
    if (result === 'conflict') {
      throw new SaveStorageError('conflict', 'Save slots changed during IndexedDB commit');
    }
    return;
  }
};

const nextOrdinal = async (): Promise<number> => {
  const worlds = await listNamespaces();
  let maximum = 0;
  for (const world of worlds) {
    const slots = await readSlots(world);
    const inspected = await inspectSaveSlots(world, slots);
    for (const { record } of inspected.valid) {
      maximum = Math.max(maximum, record.ordinal);
    }
  }
  if (!Number.isSafeInteger(maximum + 1)) {
    throw new Error('Save commit ordinal exhausted');
  }
  return maximum + 1;
};

const readSequence = async (): Promise<number> => {
  const db = await openDatabase();
  const tx = db.transaction(STORE, 'readonly');
  const get = tx.objectStore(STORE).get(['@sequence', 'a']);
  const value = await new Promise<number>((resolve, reject) => {
    get.onsuccess = () => resolve(get.result?.ordinal ?? 0);
    get.onerror = () => reject(get.error);
  });
  await transactionDone(tx);
  return value;
};

const retireRequest = async (owner: string): Promise<'none' | 'deleted' | 'conflict'> => {
  const ownerSlots = await readSlots(owner);
  const record = (await inspectSaveSlots(owner, ownerSlots)).valid[0]?.record;
  const intent = record?.retirement;
  if (!intent) {
    return 'none';
  }
  const victim = intent.worldId;
  const slots = await readSlots(victim);
  const inspected = await inspectSaveSlots(victim, slots);
  const newest = inspected.valid[0]?.record;
  if (!newest && inspected.corrupt.length === 0) {
    return 'deleted';
  }
  if (newest?.generation !== intent.generation) {
    return 'conflict';
  }
  if (backend === 'opfs') {
    const root = await scope.navigator.storage.getDirectory();
    const saves = await root.getDirectoryHandle(ROOT_DIRECTORY);
    await saves.removeEntry(victim, { recursive: true });
    return 'deleted';
  }
  const db = await openDatabase();
  const tx = createDurableWriteTransaction(db, STORE);
  const store = tx.objectStore(STORE);
  let matches = true;
  let pending = 4;
  for (const [world, expected] of [
    [owner, ownerSlots],
    [victim, slots],
  ] as const) {
    for (const slot of SLOT_NAMES) {
      const get = store.get([world, slot]);
      get.onsuccess = () => {
        matches &&= sameBytes((get.result?.bytes as ArrayBuffer | undefined) ?? null, expected[slot]);
        pending -= 1;
        if (pending !== 0) {
          return;
        }
        if (!matches) {
          tx.abort();
          return;
        }
        store.delete([victim, 'a']);
        store.delete([victim, 'b']);
      };
    }
  }
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve('deleted');
    tx.onabort = () => (matches ? reject(tx.error ?? new Error('World retirement aborted')) : resolve('conflict'));
    tx.onerror = () => reject(tx.error);
  });
};

const errorReply = (id: number, error: unknown): ResponseMessage => ({
  id,
  error: error instanceof Error ? error.message : String(error),
  errorKind: error instanceof SaveStorageError ? error.kind : undefined,
});

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: every operation shares one typed error/response boundary.
scope.onmessage = async ({ data }: MessageEvent<RequestMessage>) => {
  const request = data;
  try {
    if (request.operation === 'probe') {
      backend = await selectBackend(request);
      reply({ id: request.id, result: { backend } });
    } else if (request.operation === 'list') {
      if (!backend) {
        throw new Error('Save storage backend has not been initialized');
      }
      reply({ id: request.id, result: await listNamespaces() });
    } else if (request.operation === 'old-list') {
      reply({
        id: request.id,
        result: backend === 'opfs' ? await listOpfsNamespaces(true) : await listIdbNamespaces(true),
      });
    } else if (request.operation === 'old-read') {
      const address = request.namespace!;
      if (!SHA256_HEX.test(address)) {
        throw new Error('Invalid preserved record address');
      }
      const slots =
        backend === 'opfs'
          ? {
              a: await readOpfsSlot(address, 'a'),
              b: await readOpfsSlot(address, 'b'),
            }
          : await readIdbSlots(address, 'slots');
      if (
        [slots.a, slots.b].some(
          (bytes) => bytes && bytes.byteLength > SAVE_RECORD_MAX_BYTES + SAVE_RECORD_HEADER_BYTES + 1024,
        )
      ) {
        throw new Error('Preserved record exceeds storage limit; export would be incomplete');
      }
      reply({ id: request.id, result: slots });
    } else if (request.operation === 'retire') {
      reply({ id: request.id, result: await retireRequest(request.namespace!) });
    } else if (request.operation === 'encode') {
      const encoded = await encodeRequest(request);
      reply({ id: request.id, result: encoded }, [encoded.buffer]);
    } else if (request.operation === 'read') {
      if (!backend) {
        throw new Error('Save storage backend has not been initialized');
      }
      const slots = await readRequest(request);
      const transfers = [slots.a, slots.b].filter((value): value is ArrayBuffer => value !== null);
      reply({ id: request.id, result: slots }, transfers);
    } else {
      if (!backend) {
        throw new Error('Save storage backend has not been initialized');
      }
      await commitRequest(request);
      reply({ id: request.id, result: { slot: request.slot, generation: request.generation } });
    }
  } catch (error) {
    reply(errorReply(request.id, error));
  }
};
