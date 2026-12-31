// biome-ignore-all lint/performance/noBarrelFile: The content boundary exposes one schema contract while section modules share native validators.
export type { ActorHitRegion, ActorRegions, HumanoidHitRegion } from './schema/actors.ts';
export { BLOCK_PATTERNS, PATTERN_SETTINGS } from './schema/blocks.ts';
export type { BuildingBriefDef, PlotFit } from './schema/buildingBriefs.ts';
export { DayCycleSchema } from './schema/dayCycle.ts';
export type {
  ArmRigDef,
  ArmSegment,
  FigureJoint,
  FigureLimb,
  HandPoseDef,
  HeldPosesDef,
  LegSegment,
} from './schema/figures.ts';
export {
  ARM_SEGMENTS,
  FIGURE_LIMB_JOINTS,
  FIGURE_LIMBS,
  figurePartModels,
  LEG_SEGMENTS,
  mountedArmSegments,
} from './schema/figures.ts';
export type {
  ActorDef,
  ActorFigureDef,
  Approach,
  BlockDef,
  BlockMaterialDef,
  BoardingDef,
  BodyTuningDef,
  CityBenchmarkDef,
  CityScenarioDef,
  CompressionCaps,
  ContentFile,
  ContentPatch,
  ContentSection,
  DamageKindDef,
  DayCycleDef,
  DoorLockDef,
  FigureDef,
  FixedLootItemDef,
  FixedLootOverrideDef,
  FurnitureDef,
  GraphicsTuningDef,
  GunModelDef,
  InventoryTuningDef,
  ItemDef,
  KitAnchor,
  KitPort,
  KitRef,
  LayoutVehicle,
  LookDefaultsDef,
  LootEntry,
  MapAssemblyDef,
  MapPieceDef,
  MapPoolDef,
  MapSiteDef,
  MeleeClassDef,
  ModelDef,
  PartBlueprintDef,
  PlayerDef,
  RecipeCategoryDef,
  RecipeDef,
  RecoveryWork,
  ScenarioDef,
  SenseDef,
  SiteLayoutDef,
  SkillDef,
  SoundDef,
  SoundRecipe,
  StairDef,
  TemplateAccess,
  TemplateDef,
  TreatmentDef,
  TreeConeCrown,
  VehicleBlueprintDef,
  VehicleFittingDef,
  WeatheringDef,
} from './schema/files.ts';
export { CONTENT_SECTION_KEYS, CONTENT_SECTIONS, ContentFileSchema } from './schema/files.ts';
export type {
  BeamSpill,
  LiquidContents,
  MeleeCharge,
  NightVision,
  RoundFeedPoseTuning,
  VehicleAntiRoll,
  VehicleBrake,
  VehicleCapability,
  VehicleDriveLink,
  VehicleEngine,
  VehicleGearbox,
  VehicleLockable,
  VehiclePlaceNeeds,
  VehicleSplit,
  VehicleSuspension,
  VehicleTyre,
  WearSlot,
} from './schema/items.ts';
export { BeamSpillSchema, HELD_DISPLAY_KIND, PILE_DISPLAY_KIND, VEHICLE_ADDON_FACES } from './schema/items.ts';
export type { PerimeterCrossingDef } from './schema/layouts.ts';
export type { CompassDial, HandsModelDef } from './schema/models.ts';
export { ModelSchema } from './schema/models.ts';
export type { EventRuleDef } from './schema/scenarios.ts';
export type { DecalDef, GroundLootSupply, RoadProfileDef } from './schema/templates.ts';
export { DecalSchema } from './schema/templates.ts';
export type { ScreenText } from './schema/ui.ts';
