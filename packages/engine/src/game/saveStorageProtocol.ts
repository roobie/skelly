import { SaveStorageError } from './saveStorageErrors.ts';
import { openSaveSlot, SAVE_RECORD_MAX_BYTES, type SaveSlotRecord } from './saveStorageRecord.ts';

type SlotName = 'a' | 'b';
export interface SaveSlotPair {
  readonly a: ArrayBuffer | null;
  readonly b: ArrayBuffer | null;
}
export interface SaveCommitRequest {
  readonly namespace: string;
  readonly slot: SlotName;
  readonly generation: number;
  readonly payload: Uint8Array;
  readonly expected: SaveSlotPair;
  readonly retirement?: { readonly worldId: string; readonly generation: number };
}
export interface SaveCommitDriver {
  readonly readSlots: (namespace: string) => Promise<SaveSlotPair>;
  readonly commit: (request: SaveCommitRequest) => Promise<void>;
}
export interface SaveWriteOptions {
  readonly expectedGeneration: number | null;
  readonly retirement?: { readonly worldId: string; readonly generation: number };
  readonly replaceCorrupt?: boolean;
  readonly expectedCorrupt?: RawSaveSlots;
}
export interface RawSaveSlots {
  readonly a: Uint8Array | null;
  readonly b: Uint8Array | null;
}
export interface InspectedSaveSlots {
  readonly valid: readonly { readonly slot: SlotName; readonly record: SaveSlotRecord }[];
  readonly corrupt: readonly SlotName[];
}

type InspectedSlot =
  | { readonly slot: SlotName; readonly record: SaveSlotRecord; readonly corrupt: false }
  | { readonly slot: SlotName; readonly corrupt: true };

export class SaveCorruptionError extends Error {
  readonly slots: RawSaveSlots;
  constructor(message: string, slots: RawSaveSlots) {
    super(message);
    this.name = 'SaveCorruptionError';
    this.slots = slots;
  }
}

const rawSlots = (slots: SaveSlotPair): RawSaveSlots => ({
  a: slots.a === null ? null : new Uint8Array(slots.a),
  b: slots.b === null ? null : new Uint8Array(slots.b),
});

export async function inspectSaveSlots(namespace: string, slots: SaveSlotPair): Promise<InspectedSaveSlots> {
  const results = await Promise.all(
    (['a', 'b'] as const).map(async (slot): Promise<InspectedSlot | undefined> => {
      const raw = slots[slot];
      if (!raw) {
        return undefined;
      }
      try {
        return { slot, record: await openSaveSlot(new Uint8Array(raw), namespace), corrupt: false };
      } catch {
        // Any unreadable record is corrupt; callers report the slot and keep the raw bytes.
        return { slot, corrupt: true };
      }
    }),
  );
  const inspected = results.filter((result): result is InspectedSlot => result !== undefined);
  const valid = inspected.filter((result): result is Extract<InspectedSlot, { corrupt: false }> => !result.corrupt);
  valid.sort((left, right) => right.record.generation - left.record.generation);
  return {
    valid,
    corrupt: inspected.filter((result) => result.corrupt).map(({ slot }) => slot),
  };
}

const nextCommit = async (
  driver: SaveCommitDriver,
  namespace: string,
  encodePayload: (generation: number) => Promise<Uint8Array>,
  options: SaveWriteOptions,
): Promise<{ readonly request: SaveCommitRequest }> => {
  const slots = await driver.readSlots(namespace);
  const inspected = await inspectSaveSlots(namespace, slots);
  const [newest] = inspected.valid;
  if ((newest?.record.generation ?? null) !== options.expectedGeneration) {
    throw new SaveStorageError('stale', 'Save generation changed since this session loaded or saved');
  }
  if (options.expectedCorrupt && !sameRawSlots(rawSlots(slots), options.expectedCorrupt)) {
    throw new SaveStorageError('stale', 'Corrupt save records changed since discovery');
  }
  if (!newest && inspected.corrupt.length > 0 && !(options.replaceCorrupt && options.expectedCorrupt)) {
    throw new SaveCorruptionError(
      'Refusing to overwrite corrupt save records without an explicitly observed replacement base',
      rawSlots(slots),
    );
  }
  const generation = (newest?.record.generation ?? 0) + 1;
  if (!Number.isSafeInteger(generation)) {
    throw new Error('Save generation exceeds the safe-integer limit');
  }
  const slot: SlotName = newest?.slot === 'a' ? 'b' : 'a';
  const payload = await encodePayload(generation);
  // The compressed record; its decompressed payload was capped when it was encoded.
  if (payload.byteLength > SAVE_RECORD_MAX_BYTES) {
    throw new Error(`Save payload exceeds ${SAVE_RECORD_MAX_BYTES} bytes`);
  }
  return {
    request: {
      namespace,
      slot,
      generation,
      payload,
      expected: slots,
      ...(options.retirement ? { retirement: options.retirement } : {}),
    },
  };
};

const samePayload = (left: Uint8Array | null, right: Uint8Array | null): boolean =>
  left === null || right === null
    ? left === right
    : left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

const sameRawSlots = (left: RawSaveSlots, right: RawSaveSlots): boolean =>
  samePayload(left.a, right.a) && samePayload(left.b, right.b);

export async function commitSavePayload(
  driver: SaveCommitDriver,
  namespace: string,
  encodePayload: (generation: number) => Promise<Uint8Array>,
  options: SaveWriteOptions = { expectedGeneration: null },
): Promise<{ readonly generation: number; readonly slot: SlotName }> {
  const { request } = await nextCommit(driver, namespace, encodePayload, options);
  try {
    await driver.commit(request);
  } catch (error) {
    if (error instanceof SaveStorageError && error.kind === 'request-failed') {
      throw error;
    }
    if (error instanceof SaveStorageError && error.kind === 'conflict') {
      // biome-ignore lint/style/useErrorCause: SaveStorageError takes cause after its kind and message.
      throw new SaveStorageError('stale', 'Save slots changed during commit', { cause: error });
    }
    // A lost acknowledgement is not proof of failure; identify our exact record before advancing the base.
    const recovered = await driver.readSlots(namespace).catch((rescanError: unknown) => {
      if (rescanError instanceof SaveStorageError && rescanError.kind === 'backend-changed') {
        throw rescanError;
      }
      throw new SaveStorageError('unacknowledged', 'Save completion could not be verified', { cause: error });
    });
    const inspected = await inspectSaveSlots(namespace, recovered);
    const [newest] = inspected.valid;
    if (!(newest?.record.generation === request.generation && samePayload(newest.record.payload, request.payload))) {
      if ((newest?.record.generation ?? null) !== options.expectedGeneration) {
        // biome-ignore lint/style/useErrorCause: SaveStorageError takes cause after its kind and message.
        throw new SaveStorageError('stale', 'Save changed while recovering an unacknowledged write', { cause: error });
      }
      throw error;
    }
  }
  return { generation: request.generation, slot: request.slot };
}
