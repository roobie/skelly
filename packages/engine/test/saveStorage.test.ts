import { describe, expect, it } from 'vitest';
import type { SaveCommitDriver } from '../src/game/saveStorageProtocol.ts';
import { openSaveSlot } from '../src/game/saveStorageRecord.ts';
import {
  commitSavePayload,
  inspectSaveSlots,
  SAVE_RECORD_HEADER_BYTES,
  SAVE_RECORD_MAX_BYTES,
  type SaveCommitRequest,
  SaveCorruptionError,
  type SaveSlotPair,
  SaveStorageError,
  type SaveWriteOptions,
  sealSaveSlot,
} from '../src/save.ts';

const NAMESPACE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CHECKSUM_PATTERN = /^[0-9a-f]{64}$/;
const text = (value: string) => new TextEncoder().encode(value);
const textOf = (value: Uint8Array) => new TextDecoder().decode(value);
const clonePair = (pair: SaveSlotPair): SaveSlotPair => ({
  a: pair.a?.slice(0) ?? null,
  b: pair.b?.slice(0) ?? null,
});
const samePair = (left: SaveSlotPair, right: SaveSlotPair): boolean =>
  ['a', 'b'].every((slot) => {
    const a = left[slot as 'a' | 'b'];
    const b = right[slot as 'a' | 'b'];
    if (a === null || b === null) {
      return a === b;
    }
    const leftBytes = new Uint8Array(a);
    const rightBytes = new Uint8Array(b);
    return (
      leftBytes.byteLength === rightBytes.byteLength && leftBytes.every((byte, index) => byte === rightBytes[index])
    );
  });

type FakeBackend = 'opfs' | 'indexeddb';
type FakeCrashStage =
  | 'before-truncate'
  | 'after-truncate'
  | 'after-partial-write'
  | 'after-write'
  | 'before-transaction'
  | 'after-commit';

class MemorySaveDriver implements SaveCommitDriver {
  slots: SaveSlotPair = { a: null, b: null };
  readonly backend: FakeBackend;
  readonly crashAt: FakeCrashStage | undefined;
  private readonly firstReaders: (() => void)[] = [];
  private readCount = 0;
  private readonly batchReads: boolean;

  constructor(
    backend: FakeBackend,
    options: { readonly crashAt?: FakeCrashStage; readonly batchReads?: boolean } = {},
  ) {
    this.backend = backend;
    this.crashAt = options.crashAt;
    this.batchReads = options.batchReads ?? false;
  }

  async readSlots(): Promise<SaveSlotPair> {
    const snapshot = clonePair(this.slots);
    this.readCount += 1;
    if (this.batchReads && this.readCount <= 2) {
      await new Promise<void>((resolve) => {
        this.firstReaders.push(resolve);
        if (this.firstReaders.length === 2) {
          for (const release of this.firstReaders) {
            release();
          }
        }
      });
    }
    return snapshot;
  }

  async commit(request: SaveCommitRequest): Promise<void> {
    const record = await sealSaveSlot(request.namespace, request.generation, request.payload);
    if (!samePair(this.slots, request.expected)) {
      throw new SaveStorageError('conflict', 'fake slots changed');
    }
    if (this.backend === 'opfs') {
      if (this.crashAt === 'before-truncate') {
        throw new Error('simulated worker termination before truncate');
      }
      this.slots = { ...this.slots, [request.slot]: new ArrayBuffer(0) };
      if (this.crashAt === 'after-truncate') {
        throw new Error('simulated worker termination after truncate');
      }
      const partial = record.slice(0, Math.max(1, Math.floor(record.length / 2))).buffer;
      this.slots = { ...this.slots, [request.slot]: partial };
      if (this.crashAt === 'after-partial-write') {
        throw new Error('simulated worker termination after partial write');
      }
      this.slots = { ...this.slots, [request.slot]: record.slice().buffer };
      if (this.crashAt === 'after-write') {
        throw new Error(`simulated worker termination ${this.crashAt}`);
      }
      return;
    }
    if (this.crashAt === 'before-transaction') {
      throw new Error(`simulated IndexedDB transaction abort at ${this.crashAt}`);
    }
    this.slots = { ...this.slots, [request.slot]: record.slice().buffer };
    if (this.crashAt === 'after-commit') {
      throw new Error('simulated worker termination after transaction commit');
    }
  }
}

const save = async (driver: SaveCommitDriver, value: string, options?: SaveWriteOptions) => {
  const expectedGeneration = options
    ? options.expectedGeneration
    : ((await inspectSaveSlots(NAMESPACE, await driver.readSlots(NAMESPACE))).valid[0]?.record.generation ?? null);
  return commitSavePayload(
    driver,
    NAMESPACE,
    async (generation) => text(`${generation}:${value}`),
    options ?? { expectedGeneration },
  );
};

const checkCrashRecovery = async (backend: FakeBackend, stage: FakeCrashStage) => {
  const driver = new MemorySaveDriver(backend);
  await save(driver, 'old');
  const crashed = new MemorySaveDriver(backend, { crashAt: stage });
  crashed.slots = clonePair(driver.slots);
  let writeError = '';
  try {
    await save(crashed, 'new');
  } catch (error) {
    writeError = error instanceof Error ? error.message : String(error);
  }
  const inspected = await inspectSaveSlots(NAMESPACE, crashed.slots);
  const [newest] = inspected.valid;
  return { writeError, newestPayload: newest ? textOf(newest.record.payload) : undefined };
};

describe('save storage record framing', () => {
  it('round-trips exact generation, namespace, payload and per-record SHA-256', async () => {
    const payload = text('canonical save bytes\u0000\u00ff');
    const bytes = await sealSaveSlot(NAMESPACE, 7, payload);
    const opened = await openSaveSlot(bytes, NAMESPACE);
    expect(opened).toEqual({
      namespace: NAMESPACE,
      generation: 7,
      ordinal: 7,
      payload,
      checksum: expect.stringMatching(CHECKSUM_PATTERN),
    });
  });

  it('rejects a fixed corruption/truncation corpus and wrong version namespaces', async () => {
    const valid = await sealSaveSlot(NAMESPACE, 1, text('fixture-payload'));
    const wrongMagic = valid.slice();
    wrongMagic[0] = (wrongMagic[0] ?? 0) ^ 0xff;
    const wrongGeneration = valid.slice();
    new DataView(wrongGeneration.buffer).setBigUint64(72, 0n, false);
    const wrongLength = valid.slice();
    new DataView(wrongLength.buffer).setUint32(80, 999, false);
    const wrongChecksum = valid.slice();
    wrongChecksum[SAVE_RECORD_HEADER_BYTES] = (wrongChecksum[SAVE_RECORD_HEADER_BYTES] ?? 0) ^ 0x01;
    const corruptions: { readonly name: string; readonly record: Uint8Array }[] = [
      { name: 'empty truncation', record: valid.slice(0, 0) },
      { name: 'truncated header', record: valid.slice(0, SAVE_RECORD_HEADER_BYTES - 1) },
      { name: 'truncated payload', record: valid.slice(0, valid.length - 1) },
      { name: 'magic corruption', record: wrongMagic },
      { name: 'generation corruption', record: wrongGeneration },
      { name: 'length corruption', record: wrongLength },
      { name: 'payload checksum corruption', record: wrongChecksum },
    ];
    const errors = await Promise.all(
      corruptions.map(async ({ record }) => {
        try {
          await openSaveSlot(record, NAMESPACE);
          return null;
        } catch (error) {
          return error;
        }
      }),
    );
    expect(errors.every((error) => error instanceof Error)).toBe(true);
    await expect(openSaveSlot(valid, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')).rejects.toThrow('namespace mismatch');
    await expect(sealSaveSlot(NAMESPACE, 1, new Uint8Array(SAVE_RECORD_MAX_BYTES + 1))).rejects.toThrow('exceeds');
  });
});

describe('A/B save protocol', () => {
  it('writes alternating generations and loads the newest complete record', async () => {
    const driver = new MemorySaveDriver('indexeddb');
    expect(await save(driver, 'one')).toEqual({ generation: 1, slot: 'a' });
    expect(await save(driver, 'two')).toEqual({ generation: 2, slot: 'b' });
    expect(await save(driver, 'three')).toEqual({ generation: 3, slot: 'a' });
    const inspected = await inspectSaveSlots(NAMESPACE, driver.slots);
    expect(inspected.valid.map(({ record }) => record.generation)).toEqual([3, 2]);
    expect(textOf(inspected.valid[0]!.record.payload)).toBe('3:three');
  });

  it.each(['opfs', 'indexeddb'] as const)(
    '%s refuses a second live session at the same loaded base before encoding',
    async (backend) => {
      const driver = new MemorySaveDriver(backend);
      await save(driver, 'seed');
      await save(driver, 'first-session', { expectedGeneration: 1 });
      let encoded = false;
      await expect(
        commitSavePayload(
          driver,
          NAMESPACE,
          () => {
            encoded = true;
            return Promise.resolve(text('stale-session'));
          },
          { expectedGeneration: 1 },
        ),
      ).rejects.toMatchObject({ kind: 'stale' });
      expect(encoded).toBe(false);
      const inspected = await inspectSaveSlots(NAMESPACE, driver.slots);
      expect(textOf(inspected.valid[0]!.record.payload)).toBe('2:first-session');
    },
  );

  it('refuses a concurrent IndexedDB transaction loser rather than re-encoding it', async () => {
    const driver = new MemorySaveDriver('indexeddb', { batchReads: true });
    const results = await Promise.allSettled([
      save(driver, 'left', { expectedGeneration: null }),
      save(driver, 'right', { expectedGeneration: null }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { kind: 'stale' } });
  });

  it.each([
    ['opfs', new SaveStorageError('unacknowledged', 'lost acknowledgement')],
    ['indexeddb', new SaveStorageError('unacknowledged', 'lost acknowledgement')],
    ['indexeddb', new Error('worker failed after durable commit')],
  ] as const)('%s rescans a landed commit after %s and advances the next base', async (backend, lostReply) => {
    const driver = new MemorySaveDriver(backend);
    const originalCommit = driver.commit.bind(driver);
    driver.commit = async (request) => {
      await originalCommit(request);
      throw lostReply;
    };
    const first = await save(driver, 'one', { expectedGeneration: null });
    expect(first.generation).toBe(1);
    const second = await save(driver, 'two', { expectedGeneration: first.generation });
    expect(second.generation).toBe(2);
    expect(textOf((await inspectSaveSlots(NAMESPACE, driver.slots)).valid[0]!.record.payload)).toBe('2:two');
  });

  it('does not acknowledge a different payload at the timed-out generation', async () => {
    const driver = new MemorySaveDriver('indexeddb');
    const originalCommit = driver.commit.bind(driver);
    driver.commit = async (request) => {
      await originalCommit({ ...request, payload: text('another-session') });
      throw new SaveStorageError('unacknowledged', 'lost acknowledgement');
    };
    await expect(save(driver, 'ours', { expectedGeneration: null })).rejects.toMatchObject({ kind: 'stale' });
  });

  it('keeps an unacknowledged write fenced when its rescan fails', async () => {
    const driver = new MemorySaveDriver('indexeddb');
    driver.commit = () => {
      driver.readSlots = () => Promise.reject(new Error('rescan unavailable'));
      return Promise.reject(new SaveStorageError('unacknowledged', 'lost acknowledgement'));
    };
    await expect(save(driver, 'ours', { expectedGeneration: null })).rejects.toMatchObject({ kind: 'unacknowledged' });
  });

  it.each([
    ['opfs', 'before-truncate'],
    ['opfs', 'after-truncate'],
    ['opfs', 'after-partial-write'],
    ['opfs', 'after-write'],
    ['indexeddb', 'before-transaction'],
    ['indexeddb', 'after-commit'],
  ] as const)('%s kill at %s loads only the old or new whole generation', async (backend, stage) => {
    const result = await checkCrashRecovery(backend, stage);
    if (!result.writeError) {
      expect(result.newestPayload).toBe('2:new');
    }
    expect(['1:old', '2:new']).toContain(result.newestPayload);
  });

  it('refuses to overwrite two corrupt generations unless replacement is explicit', async () => {
    const driver = new MemorySaveDriver('opfs');
    driver.slots = { a: text('truncated-a').buffer, b: text('truncated-b').buffer };
    const original = clonePair(driver.slots);
    await expect(save(driver, 'replacement')).rejects.toBeInstanceOf(SaveCorruptionError);
    await expect(
      save(driver, 'replacement', { expectedGeneration: null, replaceCorrupt: true }),
    ).rejects.toBeInstanceOf(SaveCorruptionError);
    expect(samePair(driver.slots, original)).toBe(true);
    await expect(
      save(driver, 'replacement', {
        expectedGeneration: null,
        replaceCorrupt: true,
        expectedCorrupt: { a: new Uint8Array(original.a!), b: new Uint8Array(original.b!) },
      }),
    ).resolves.toEqual({ generation: 1, slot: 'a' });
    const loaded = await inspectSaveSlots(NAMESPACE, driver.slots);
    expect(loaded.valid).toHaveLength(1);
    expect(loaded.corrupt).toEqual(['b']);
  });

  it('refuses explicit corrupt replacement when the discovered raw base changed', async () => {
    const driver = new MemorySaveDriver('indexeddb');
    const observed = { a: text('old-corrupt'), b: null };
    driver.slots = { a: text('different-corrupt').buffer, b: null };
    const before = clonePair(driver.slots);
    await expect(
      save(driver, 'replacement', {
        expectedGeneration: null,
        replaceCorrupt: true,
        expectedCorrupt: observed,
      }),
    ).rejects.toMatchObject({ kind: 'stale' });
    expect(samePair(driver.slots, before)).toBe(true);
  });

  it('retains the older valid generation when the newest record is corrupt', async () => {
    const driver = new MemorySaveDriver('indexeddb');
    await save(driver, 'old');
    await save(driver, 'new');
    const corrupted = driver.slots.b!.slice(0);
    const corruptedBytes = new Uint8Array(corrupted);
    corruptedBytes[SAVE_RECORD_HEADER_BYTES] = (corruptedBytes[SAVE_RECORD_HEADER_BYTES] ?? 0) ^ 1;
    driver.slots = { ...driver.slots, b: corrupted };
    const inspected = await inspectSaveSlots(NAMESPACE, driver.slots);
    expect(inspected.valid[0]?.record.generation).toBe(1);
    expect(inspected.corrupt).toEqual(['b']);
    expect(textOf(inspected.valid[0]!.record.payload)).toBe('1:old');
  });
});
