export { wearableRecipes } from './core/actorOutfits.ts';
export { placementSolidAt } from './core/authoredLayout.ts';
export { buildingFootprint, buildingSource, placementOf } from './core/authoredPlacement.ts';
export { AuthoredSite, type PlacedActorSpawn } from './core/authoredSite.ts';
export { cellCondition } from './core/blockDamage.ts';
export {
  type BashOutcome,
  BlockEntities,
  type BlockEntity,
  boardableDoor,
  boardingFits,
  type CableEvent,
  type DoorOperation,
  type DoorPanelBox,
  doorBarBox,
  doorBoardingBoxes,
  isBodyDoor,
  panelFor,
  poseKey,
  searchTime,
} from './core/blockEntities.ts';
export { clearBodyPoint } from './core/bodyPointClearance.ts';
export { cablePartsOf } from './core/cableState.ts';
export { CanonicalTerrain, installColumn } from './core/canonicalTerrain.ts';
export { Chunk } from './core/chunk.ts';
export { StressCity } from './core/city.ts';
export type { CityOrigin } from './core/cityPlan.ts';
export { CitySite } from './core/citySite.ts';
export { terrainSolid, worldMeleeBlocker, worldOpaque, worldSolid, worldSoundBlocking } from './core/collision.ts';
export { createColumnSupply } from './core/columnSupply.ts';
export {
  type BuildingOrigin,
  ComposedSiteRefusal,
  type FillRowId,
  promisedJoin,
  type SiteComposition,
} from './core/composeLayout.ts';
export { CHUNK, chunkKey, compassBearing, toChunk, toLocal, type Vec3, yawFromBearing } from './core/coords.ts';
export { DECAL_KINDS } from './core/decalKinds.ts';
export { pickFace } from './core/facePicking.ts';
export type { FallRecord } from './core/fall.ts';
export { fenceRun } from './core/fenceRun.ts';
export { Forest } from './core/forest.ts';
export {
  advanceFloorLockedPlacement,
  type FurnitureMover,
  type FurnitureSlideWay,
  floorLockedPlacement,
  furnitureMoveStamina,
  liftFurniture,
  movableRefusal,
  placeFurniture,
  placement,
  removalRefusal,
  removeFurniture,
  ruinFurniture,
  slidableFurniture,
  slideDestination,
  slideFurniture,
  spreadActorDrop,
  tipCarried,
  turnCarried,
} from './core/furnitureMove.ts';
export { type CableParts, socketOf } from './core/furniturePick.ts';
export { GENERATED_SITES } from './core/generatedSites.ts';
export { climb, LadderHold } from './core/ladders.ts';
export { type LampReach, LampReachCache, type LampReachTuning } from './core/lampReach.ts';
export type { LootContext, LootPointSource } from './core/loot.ts';
export { rotatedSize, rotationOf } from './core/orientation.ts';
export { type PaperMapCoverage, paperMapBounds } from './core/paperMap.ts';
export {
  type Body,
  bodyOverlapsBlock,
  bodyOverlapsTerrain,
  CONTACT_SKIN,
  type PhysicsParams,
  stepBody,
} from './core/physics.ts';
export {
  CHARGER_START_PART,
  chargerStartBoxes,
  FILLER_PART,
  faceAxes,
  fillerBoxes,
  POWER_SWITCH_PART,
  powerSwitchBoxes,
  socketBoxes,
  socketDirections,
  socketPoints,
  type WorldBox,
} from './core/powerInstruments.ts';
export { layoutCartography, type PublicCartographicFeature } from './core/publicCartography.ts';
export { RampGround, type SlopeAt, slopeRays } from './core/rampGround.ts';
export {
  type RampCell,
  type RampRead,
  rampField,
  rampPrisms,
  rampTriangles,
  solidAt,
} from './core/rampSurface.ts';
export {
  type BoxesIn,
  type BoxSolids,
  faceCell,
  type Obstacles,
  type RayAt,
  raycast,
  type SolidAt,
  sweepCube,
} from './core/raycast.ts';
export { BLOCK_SIZE, chunksFor, makeScale, type Scale, standingPosition, WORLD_BOTTOM_M } from './core/scale.ts';
export { HORDE_MEMBERS, TEMPLATE_BLOCK_SIZE } from './core/settlementSpawns.ts';
export type { SimulationTerrain } from './core/simulationTerrain.ts';
export { placementLootContext } from './core/site.ts';
export { siteGenerationOf, sitePalette, terrainShapeOf } from './core/sitePalette.ts';
export {
  type CableOperation,
  type ChargerReading,
  type ConsumerSupply,
  type PlacedPowerDevice,
  type PlantReading,
  type PowerControl,
  type PoweredLight,
  type PoweredSound,
  type PowerReading,
  placedPowerDevices,
  SitePower,
  type TurretReading,
} from './core/sitePower.ts';
export { type SolidBricks, worldBricks } from './core/solidBricks.ts';
export {
  type PointStock,
  projectStock,
  type StockLine,
  type StockProvenance,
  type StockTotal,
  unitsByType,
  withCorpseStock,
} from './core/stockProjection.ts';
export { type ShapeBox, shapeAtStep, stockShapeStep } from './core/stockShape.ts';
export { type BlockBox, type MetreBox, rasterize, stampChunk } from './core/structure.ts';
export { ownershipCell } from './core/templateOwnership.ts';
export {
  type Facing,
  footprint,
  type Placement,
  placedDecals,
  placedPoint,
  turnFacing,
  type VoxelProvenance,
} from './core/templates.ts';
export { createTerrainEvaluator, type TerrainEvaluator } from './core/terrainEvaluator.ts';
export type { SiteTerrainPlan, TerrainPlan } from './core/terrainPlan.ts';
export { NOT_LOADED, type TerrainRead } from './core/terrainRead.ts';
export { type WindowPart, windowParts } from './core/windowParts.ts';
export { isEnclosed, MESH_REACH, World } from './core/world.ts';
export { type DoorSide, placementCells, recipeForDestination, type WorldDestination } from './core/worldDestination.ts';
export {
  generateColumn,
  type Surface,
  type Terrain,
  type TerrainBlocks,
  type TerrainShape,
  terrainHeightMetres,
  worldGroundAt,
} from './core/worldgen.ts';
export { columnArrival } from './game/columnArrival.ts';
export {
  layoutVehicleQueries,
  type ResolvedVehicle,
  registerLayoutVehicles,
  resolveLayoutVehicles,
} from './game/layoutVehicles.ts';
export type { MeshSource, TerrainEditSource } from './game/meshSources.ts';
export { type OutwardProbe, OutwardSearch } from './game/outwardSearch.ts';
export type { StreamerStats } from './game/streamer.ts';
export { TerrainJobs, type TerrainWorkerOptions } from './game/terrainJobs.ts';
export {
  createTerrainService,
  type FromTerrain,
  type TerrainPort,
  type TerrainWorkerSource,
  type ToTerrain,
} from './game/terrainProtocol.ts';
export type { ViewShape } from './game/viewShape.ts';
export { buildRunSite, createWorldSetup, playerStartFromWorld, type WorldSetup } from './game/worldSetup.ts';
