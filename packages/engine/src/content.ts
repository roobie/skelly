export type { ActionMenuTuning, Emote, EmoteMode } from './core/actionMenuContent.ts';
export {
  type ActorFigureFile,
  type ActorFigureFiles,
  actorFigure,
  loadActorFigureFiles,
  readActorFigureFiles,
} from './core/actorFigureFiles.ts';
export {
  type AssetSource,
  assetFileIssues,
  contentFilePack,
  cursorFileIssues,
  fontFileIssues,
  LICENCES,
  MANIFEST_PATH,
  type Manifest,
  mergeManifests,
  modelFileIssues,
  type PackedManifest,
  soundFileIssues,
  validateManifest,
} from './core/assets.ts';
export { CastRuleError, type CastRuleEvent, type ProjectileVolleyRequest, resolveCastRule } from './core/castRules.ts';
export {
  type ActorDef,
  type AuthoringReuse,
  actorFigureFileIssues,
  authoringIssues,
  authoringReuse,
  blockColors,
  blockId,
  buildRegistry,
  type ContentIssue,
  type ContentSource,
  type FigureDef,
  type FigurePartNames,
  type FurnitureDef,
  figurePartNames,
  type ItemDef,
  type MeleeClassDef,
  type ModelDef,
  type ParsedFiles,
  parsedFiles,
  type RecipeDef,
  type Registry,
  repairTargetName,
  requireDayCycle,
  requiredContentIssues,
  type SoundDef,
  validateContent,
} from './core/content.ts';
export type { HandlingFact } from './core/guidanceFacts.ts';
export { modelPresentationAssetIssues } from './core/itemPresentation.ts';
export type {
  CapabilityDiagnostic,
  FloorRequirement,
  GuaranteePolicy,
  Milestone,
  ReachabilityScope,
} from './core/reachability/contract.ts';
export type { RecipeDiagnostic } from './core/reachability/diagnostics.ts';
export {
  checkHoldoutStructuralFloor,
  checkHoldoutZeroBook,
  type PolicyCheckOptions,
  type PolicyCheckResult,
} from './core/reachability/holdout.ts';
export {
  checkCatalogueReachability,
  checkReachability,
  checkStartReachability,
  type ReachabilityResult,
} from './core/reachability/index.ts';
export { checkSourceSinkLints, type SourceSinkLintOptions } from './core/reachability/sourceSinks.ts';
export type { AbilityDef } from './core/schema/abilities.ts';
export {
  type ActorBody,
  ActorBodySchema,
  type ActorClips,
  ActorClipsSchema,
  actorClipIssues,
  actorFigureKey,
  clipBoneIssues,
  type DeathClip,
  JointDeltaClipSchema,
  type LookAtProfile,
  PoseClipSchema,
} from './core/schema/actors.ts';
export type { AttemptPolicyDef, MetricsLimits } from './core/schema/attemptPolicy.ts';
export type { ContentFile } from './core/schema/files.ts';
export type { GuidanceDef, GuidanceGate } from './core/schema/guidance.ts';
export type { RuleDef } from './core/schema/rules.ts';
export type { ReentryDef, StartDef } from './core/schema/starts.ts';
export {
  ARM_SEGMENTS,
  type ArmRigDef,
  type ArmSegment,
  type BeamSpill,
  BLOCK_PATTERNS,
  type BlockMaterialDef,
  type BodyTuningDef,
  type CityScenarioDef,
  CONTENT_SECTION_KEYS,
  CONTENT_SECTIONS,
  type CompassDial,
  type DecalDef,
  type EventRuleDef,
  FIGURE_LIMB_JOINTS,
  FIGURE_LIMBS,
  type FigureJoint,
  type FigureLimb,
  figurePartModels,
  type GraphicsTuningDef,
  type GunModelDef,
  type HandPoseDef,
  HELD_DISPLAY_KIND,
  type HeldPosesDef,
  type InventoryTuningDef,
  LEG_SEGMENTS,
  type LegSegment,
  type LookDefaultsDef,
  ModelSchema,
  mountedArmSegments,
  type NightVision,
  PATTERN_SETTINGS,
  PILE_DISPLAY_KIND,
  type PlayerDef,
  type RecipeCategoryDef,
  type RoundFeedPoseTuning,
  type ScenarioDef,
  type ScreenText,
  type SenseDef,
  type SoundRecipe,
  type TreatmentDef,
  type VehicleFittingDef,
  type WearSlot,
  type WeatheringDef,
} from './core/schema.ts';
export { type SignFace, signFace } from './core/signFace.ts';
export {
  loadVehicleBlueprint,
  type PlacedFitting,
  rollingRadius,
  vehicleContentIssues,
} from './core/vehicleBlueprint.ts';
export { contentVehicleFrame } from './core/vehicleShapeSolid.ts';
export { wieldMotionFileIssues } from './core/wieldMotionFiles.ts';
