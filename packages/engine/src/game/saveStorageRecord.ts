const MAGIC = new TextEncoder().encode('DVXWORLD2');
const PREFIX_BYTES = MAGIC.length + 4;
const CHECKSUM_BYTES = 32;
export const SAVE_RECORD_HEADER_BYTES = PREFIX_BYTES + CHECKSUM_BYTES;
export const SAVE_RECORD_MAX_BYTES = 50 * 1024 * 1024;
export const SAVE_WORLD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface SaveRetirement {
  readonly worldId: string;
  readonly generation: number;
}
export interface SaveRecordMetadata {
  readonly ordinal: number;
  readonly retirement?: SaveRetirement;
}
export interface SaveSlotRecord extends SaveRecordMetadata {
  readonly namespace: string;
  readonly generation: number;
  readonly payload: Uint8Array;
  readonly checksum: string;
}
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const sha256 = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice().buffer));
const toHex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');

export async function sealSaveSlot(
  namespace: string,
  generation: number,
  payload: Uint8Array,
  metadata: SaveRecordMetadata = { ordinal: generation },
): Promise<Uint8Array> {
  if (!SAVE_WORLD_ID.test(namespace)) {
    throw new Error('Save address must be a lowercase world UUID');
  }
  if (!(positive(generation) && positive(metadata.ordinal))) {
    throw new Error('Save generation and commit ordinal must be positive safe integers');
  }
  if (
    metadata.retirement &&
    (!SAVE_WORLD_ID.test(metadata.retirement.worldId) ||
      metadata.retirement.worldId === namespace ||
      !positive(metadata.retirement.generation))
  ) {
    throw new Error('Invalid save retirement intent');
  }
  if (payload.byteLength > SAVE_RECORD_MAX_BYTES) {
    throw new Error(`Save payload exceeds ${SAVE_RECORD_MAX_BYTES} bytes`);
  }
  const header = new TextEncoder().encode(JSON.stringify({ namespace, generation, ...metadata }));
  const body = new Uint8Array(header.length + payload.length);
  body.set(header);
  body.set(payload, header.length);
  const record = new Uint8Array(SAVE_RECORD_HEADER_BYTES + body.length);
  record.set(MAGIC);
  new DataView(record.buffer).setUint32(MAGIC.length, header.length, false);
  record.set(await sha256(body), PREFIX_BYTES);
  record.set(body, SAVE_RECORD_HEADER_BYTES);
  return record;
}

export async function openSaveSlot(record: Uint8Array, expectedNamespace: string): Promise<SaveSlotRecord> {
  if (!SAVE_WORLD_ID.test(expectedNamespace)) {
    throw new Error('Save address must be a lowercase world UUID');
  }
  if (record.byteLength < SAVE_RECORD_HEADER_BYTES || !MAGIC.every((byte, i) => record[i] === byte)) {
    throw new Error('Invalid or truncated world save header');
  }
  const headerLength = new DataView(record.buffer, record.byteOffset, record.byteLength).getUint32(MAGIC.length, false);
  if (headerLength > 1024 || headerLength === 0 || SAVE_RECORD_HEADER_BYTES + headerLength > record.length) {
    throw new Error('Invalid world save metadata length');
  }
  const body = record.subarray(SAVE_RECORD_HEADER_BYTES);
  const digest = await sha256(body);
  if (!digest.every((byte, i) => byte === record[PREFIX_BYTES + i])) {
    throw new Error('Save record SHA-256 checksum mismatch');
  }
  const metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, headerLength))) as {
    namespace: string;
    generation: number;
  } & SaveRecordMetadata;
  if (metadata.namespace !== expectedNamespace) {
    throw new Error('Save record namespace mismatch');
  }
  const payload = body.slice(headerLength);
  // Re-sealing validates metadata and rejects unsupported or noncanonical header fields.
  const canonical = await sealSaveSlot(metadata.namespace, metadata.generation, payload, {
    ordinal: metadata.ordinal,
    ...(metadata.retirement ? { retirement: metadata.retirement } : {}),
  });
  if (canonical.length !== record.length || !canonical.every((byte, i) => byte === record[i])) {
    throw new Error('Invalid world save metadata');
  }
  return { ...metadata, payload, checksum: toHex(digest) };
}
