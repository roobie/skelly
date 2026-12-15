export { canonicalJson, canonicalJsonBytes, isPlainRecord, SHA256_HEX } from './core/canonicalJson.ts';
export { Compression, SKIP_COMPRESSION } from './core/compression.ts';
export {
  type ActiveBrowserMod,
  type ActiveBundledMod,
  type AdmittedBundledMod,
  contentPackDifferences,
  currentSaveVersionIdentity,
  decodeSave,
  encodeSave,
  readSaveVersionMetadata,
  SaveCompatibilityError,
  type SaveContentKind,
  type SaveContentLookup,
  type SaveContentQuery,
  type SaveVersionComponents,
  type SaveVersionDifference,
  type SaveVersionIdentity,
  type SaveWorldIdentity,
  type SaveWorldOptions,
  saveVersionDifferenceText,
  versionDifferences,
} from './core/saveFormat.ts';
export type { SaveSnapshot } from './core/saveState.ts';
export { restorePlayerAudioState, snapshotSession } from './core/saveState.ts';
export { KNOWN_SCHEDULER_IDS } from './core/schedulerIds.ts';
export { freezeSnapshot } from './core/snapshotData.ts';
export { SaveStorageError, type SaveStorageErrorKind } from './game/saveStorageErrors.ts';
export {
  commitSavePayload,
  inspectSaveSlots,
  type RawSaveSlots,
  type SaveCommitRequest,
  SaveCorruptionError,
  type SaveSlotPair,
  type SaveWriteOptions,
} from './game/saveStorageProtocol.ts';
export {
  openSaveSlot,
  SAVE_RECORD_HEADER_BYTES,
  SAVE_RECORD_MAX_BYTES,
  SAVE_WORLD_ID,
  sealSaveSlot,
} from './game/saveStorageRecord.ts';
export type {
  ModStore,
  SaveBackend,
  SaveBackendPreference,
  SaveCommitResult,
  SaveEncodingOptions,
  SaveLoadResult,
  SaveQuota,
  SaveStorageStatus,
  SaveStore,
} from './game/storageContract.ts';
