export { claimed, claimedId } from './core/capabilities.ts';
export {
  batteryCapacityMicrojoules,
  batteryCharge,
  batteryEnergy,
  CONSUMABLE_SLOT,
  chargerCells,
} from './core/consumable.ts';
export {
  canUnloadConsumable,
  deviceInHands,
  spendConsumable,
  swapConsumable,
  unloadConsumable,
  wantedConsumable,
} from './core/consumableSlot.ts';
export {
  CraftCommands,
  hasRepairTarget,
  jobName,
  type PartServiceOption,
  type PieceWorkProjection,
  type RecoveryChoices,
  type RecoveryProjection,
  type WorkOperation,
  type WorkOption,
} from './core/craftCommands.ts';
export {
  type AlternativeRef,
  type CraftPreference,
  type CraftSources,
  craftWorkDuration,
  indexCraftReach,
  planCraft,
  requirementStatus,
  stationPiece,
  usableStations,
} from './core/crafting.ts';
export { craftActionHooks } from './core/craftWork.ts';
export type { DeadBody, DeadBodyState } from './core/deadBody.ts';
export { pieceRecoveryWork } from './core/disassembly.ts';
export { mountedAxes } from './core/faceAnchor.ts';
export {
  actionClock,
  actionCycleSeconds,
  actionOpenSeconds,
  actionPhaseSeconds,
  actionStrokeTimes,
  ejectSeconds,
  type FirearmAction,
  type FirearmMode,
  hasHinge,
  isBoltAction,
  openClock,
} from './core/firearmAction.ts';
export { firearmAttachmentResponse, muzzleLoad, wearFirearmAttachments } from './core/firearmAttachments.ts';
export { attachmentIdFor, firearmSlotIds, isLongGun, LIGHT_MOUNT_SLOT, SLING_SLOT } from './core/firearmFitting.ts';
export type { CylinderState, FirearmCycleState, FirearmState, PendingCase } from './core/firearmState.ts';
export {
  type CompletedMove,
  HandlingQueue,
  type Job,
  type JobParams,
  type JobValue,
  type MoveJob,
  type MoveStart,
  type TickResult,
} from './core/handling.ts';
export { fuelLeftGameMilliseconds } from './core/heat.ts';
export { contentsLine, heldKind, instanceName } from './core/holders.ts';
export { housingBlueprint } from './core/housing.ts';
export {
  dropSpots,
  type HandSide,
  handlingWeights,
  Inventory,
  type Location,
  type Pile,
  SIDES,
  sameGrid,
  spotOf,
  type Target,
  type TargetState,
} from './core/inventory.ts';
export { GRID_CELL_REM } from './core/inventoryGridName.ts';
export { PILE_GRID } from './core/inventoryScale.ts';
export {
  assertSavedLiquidContents,
  type ConditionBand,
  cellCount,
  conditionBand,
  conditionWord,
  defOf,
  footprint,
  type GridSize,
  type Item,
  ItemFactory,
  type ItemState,
  itemSize,
  type Placed,
  repairCeiling,
  takesBothHands,
  typeWeightGrams,
  weightOf,
} from './core/items.ts';
export {
  flightForItem,
  hasMetThrowMinimumHold,
  type ItemFlight,
  itemFlightPoint,
  putDownRefusal,
  settleCell,
  settleOnWorld,
  throwDistanceForItem,
} from './core/itemThrow.ts';
export { isInHeldItemSlotTree, type WornItems } from './core/itemTree.ts';
export {
  chargeOf,
  chargeShare,
  drainBurnLight,
  drainLight,
  inventoryLightEntries,
  inventoryLightSources,
  lightExposureFor,
  offHandUse,
  placedLightEntries,
  SunExposureCache,
  supplyShare,
  toggleLight,
  wornNightVision,
} from './core/lights.ts';
export {
  corpseLootPoint,
  LOOT_TIERS,
  type LootSpawnPoint,
  lootPointStream,
  lootSpawnPoint,
  type Rolled,
  rollLoot,
} from './core/loot.ts';
export { magazineFits, magazineSpec, magazineWellCalibre, slotsReason } from './core/magazine.ts';
export {
  bestPocket,
  consumableHandRefusal,
  consumableSlotOption,
  consumableSlotRefusal,
  consumableSlotUnloadRefusal,
  consumption,
  doorOptions,
  doorPlan,
  dropTarget,
  freshDropTarget,
  heldDoorBar,
  heldKeyLocks,
  inventoryPocket,
  isReadableItem,
  type Option,
  options,
  otherHandPour,
  playerPockets,
  pocketGroundItem,
  pourRefusal,
  quickbarPutAway,
  quickbarTake,
  quickestPockets,
  stowTarget,
  toHands,
  useOption,
  wieldOrPocket,
} from './core/options.ts';
export type { PartServiceRequest, SpareWhere } from './core/partService.ts';
export {
  type EffectivePileDisplay,
  effectivePileDisplay,
  effectivePileDisplays,
  effectivePileItemPosition,
} from './core/pileDisplay.ts';
export { FLAT_FLOOR, PILE_BUNDLE_WIDTH, type PileFloor, pileBundleBase } from './core/pileLayout.ts';
export { processLeftGameMilliseconds } from './core/processors.ts';
export { chargedRecipe, chargeOfRecipe, processDurationMs } from './core/processRules.ts';
export type { Readable, ReadRequest } from './core/readable.ts';
export { recipeSkillLevel, recipeSkillRequirements } from './core/recipeSkills.ts';
export { type PileScatterPlacement, pileScatterPlacements, SPENT_CASE_SCATTER_CAP } from './core/scatterPile.ts';
export { sharpGroundAt } from './core/sharpGround.ts';
export { playerWearHooks, wearMeleeWeaponOnHit } from './core/wear.ts';
export { wornOccupancyIssue, wornSlotOf } from './core/wornState.ts';
export {
  ammoMatchesCalibre,
  type FirearmCycleFrame,
  type FirearmOutcome,
  type FirearmShotEffect,
  firearmHandlingFor,
  isPressCheck,
  spentCaseItemId,
} from './game/firearmHandling.ts';
export type { ItemAction } from './game/itemActions.ts';
export { MAGAZINE_LOAD_ACTION, MAGAZINE_STRIP_ACTION } from './game/magazineHandling.ts';
export { Quickbar } from './game/quickbar.ts';
export type { RevolverFrame } from './game/revolverHandling.ts';
