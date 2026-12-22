export { getBuildRevision } from './core/buildInfo.ts';
export { buildRevisionFromGit } from './core/buildRevision.ts';
export { BundleAdmission, type BundleStamp, bundleSourceHash } from './core/bundleAdmission.ts';
export { compareCodeUnits } from './core/codeUnitOrder.ts';
export {
  admitPacks,
  admitWithFolderPacks,
  createPackAdmission,
  type PackInput,
  type PackManifest,
  PackManifestSchema,
  packContentHash,
  packStartIssues,
  selectFolderClosure,
} from './core/packAdmission.ts';
export {
  declaredAsset,
  logicalKey,
  type PackFileEntry,
  type PackLocation,
  resolvePhysical,
} from './core/packFiles.ts';
export { TEMPORAL_FIELDS } from './core/temporalFields.ts';
export { type BrowserMod, evaluateMods, type ModEvaluation, type ModIntake } from './game/browserMods.ts';
export {
  type BundledContent,
  type BundledPack,
  bundledPacksFrom,
  createBundledContent,
  type StartupContent,
} from './game/bundledContent.ts';
export {
  bundledModIdsFromUrl,
  bundledModsFrom,
  practiceModId,
  type StartModRequest,
  selectBundledMods,
  startModFromUrl,
} from './game/bundledMods.ts';
