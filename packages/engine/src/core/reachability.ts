// Static runtime-faithful indexed incremental reachability solver, Holdout structural floor check,
// zero-book core progression check, and source/sink compatibility lints.

import { bashBlock } from './blockDamage.ts';
import type { DamageKind } from './body.ts';
import { claimed } from './capabilities.ts';
import { type CargoCells, cargoSpaceItem } from './cargoSpace.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { quantizeBatteryFillShare } from './consumable.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import { disassemblyLiquidOutputs, disassemblyOutputs, pieceDisassemblyOutputs } from './disassembly.ts';
import { damageAtCondition, type Item, ItemFactory } from './items.ts';
import { isMachine } from './machineWork.ts';
import { magazineSpec } from './magazine.ts';
import {
  type ConstructiveBundleResult,
  type ConstructiveClosureView,
  type ConstructiveRecipeWitnessResult,
  createConstructiveBundleSession,
  getConstructiveServiceSpendClones,
  type RequiredCutToolTarget,
  solveConstructiveBundle,
  solveConstructiveMaxTarget,
  solveConstructiveRecipeWitness,
} from './reachabilityConstructive.ts';
import {
  addonHostObstructorIds,
  buildStaticIndex,
  cachedVehicleFittingPlan,
  type ExclusiveTag,
  igniterCyclesPerCopy,
  isShutNonOpeningCover,
  partNeedsLiftingGear,
  readActorSummary,
  type StaticReachabilityIndex,
  spentCaseId,
  tankHasAnyMountedFiller,
  tankHasImmediateMountedFiller,
  type VehicleFittingPlan,
  vehicleCoverGatedUnlocks,
} from './reachabilityIndex.ts';
import {
  buildPowerPhaseSegments,
  type ConditionUpperBound,
  type ConstructedBundleRequest,
  type ConstructedBundleResolution,
  chargerAddedChargeUnits,
  craftFuelIssues,
  type ExclusiveEmbeddedLiquidSource,
  evaluatePowerState,
  heatAvailable,
  type PowerEvaluation,
  type PowerPhaseSegment,
  recipeWorkDurationSeconds,
  resolveGeneratorHousingBurnSpec,
  type ServicePartRequirement,
  serializePartRequirements,
} from './reachabilityPower.ts';
import {
  bestValidBlowDamage,
  conditionStepWearValid,
  cutToolStrikeFuel,
  getSkillServiceSpendClones,
  isRepairRecipe,
  type ResidualWorldPoolSnapshot,
  recipeOperatingResourcesUnconditionallyReplenish,
  repairExecutabilityIssue,
  type SkillClosureView,
  SkillProgressionEngine,
  type SkillServiceTarget,
  safeRepairCeiling,
  wearableConditionAfterActor,
} from './reachabilitySkills.ts';
import {
  type BrokenFilledVesselEntry,
  cellBinCoversDrain,
  directUsableToolCount,
  type EmbeddedCraftedDonor,
  extractGuaranteedComposedSite,
  extractWorldSources,
  hasUnoccupiedPourableVesselForLiquid,
  isTankOwnerPhysicallyCompatible,
  itemCanBeBrokenInWorld,
  replenishingCellCoversDrain,
  unconsumedVesselCapacityCoversLiquids,
  usableToolCopiesAfterParts,
  type WorldSources,
} from './reachabilityWorld.ts';
import type { RegistryReadMemo } from './registryReads.ts';
import type { ComposedSiteDef } from './schema/scenarios.ts';
import type { StartDef } from './schema/starts.ts';
import type { RecoveryWork } from './schema.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';
import { startSkills } from './startState.ts';
import type { CompiledTemplate } from './templates.ts';
import { legalAddonPlacements, vehicleSitesIssues } from './vehicleBlueprint.ts';
import { buildProblem, copyVehiclePlacement } from './vehicleInstances.ts';

const MAX_TOOL_QUALITY_LEVEL = 5;
const MAX_LIQUID_MICROLITRES = 1_000_000_000_000;
const MAX_FINITE_COPIES = 1_000_000;
const EPSILON = 1e-9;

export interface RecipeDiagnostic {
  readonly recipe: string;
  /** Suffix of the winning recipe's origin path. */
  readonly path: string;
  readonly message: string;
  readonly code?: 'repair-target-missing' | 'repair-no-damage-path' | undefined;
}

export interface CapabilityDiagnostic {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export interface ClosureStats {
  readonly recipeEvaluations: number;
  readonly itemPropagations: number;
  readonly constructiveServiceSpendClones: number;
  readonly skillServiceSpendClones: number;
  readonly wreckDrawVisits: number;
}

export interface ReachabilityScope {
  /** Site ids whose authored sources are included; absent means every playable site. */
  readonly sites?: ReadonlySet<string> | undefined;
  /** Start rows whose placements add their building and promised stock; absent means every start. */
  readonly starts?: readonly StartDef[] | undefined;
  /** Recipes diagnosed and craftable in this scope; absent means every authored recipe. */
  readonly recipes?: ReadonlySet<string> | undefined;
  readonly items?: ReadonlySet<string> | undefined;
  readonly skills?: ReadonlyMap<string, number> | undefined;
  /** When false, books never teach recipes (used by the zero-book core progression check). */
  readonly allowBooks?: boolean | undefined;
  /** Precomputed per-registry static index supplied by callers validating an immutable registry. */
  readonly index?: StaticReachabilityIndex | undefined;
  /**
   * World sources compiled by earlier checks over the same unchanged registry, filled as this check compiles more.
   * Checking each start compiles the same sources again, which dominates a validate run without it.
   */
  readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
  /** Optional `RegistryReadMemo` for reusing compiled leaf template summaries across selections. */
  readonly reuse?: RegistryReadMemo | undefined;
  /** Skip scanning `registry.itemEconomy` when the caller computes or omits the economy count summary externally. */
  readonly skipEconomySummary?: boolean | undefined;
}

/** Walk only positive-probability, positive-count loot, once per table. */
export const addLoot = (registry: Registry, roots: ReadonlySet<string>): Set<string> => {
  const items = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id)) {
      return;
    }
    visited.add(id);
    const table = registry.loot.get(id);
    if (!table || table.rolls[1] === 0) {
      return;
    }
    for (const entry of table.entries) {
      if (entry.table !== undefined) {
        visit(entry.table);
      } else if (entry.item !== undefined && (entry.count?.[1] ?? 1) > 0) {
        items.add(entry.item);
      }
    }
  };
  for (const root of roots) {
    visit(root);
  }
  return items;
};

interface BoundServiceWitnessQuery {
  readonly requiredSkills: Readonly<Record<string, number>>;
  readonly requiredFurniture?: readonly string[] | undefined;
  readonly requiredRemovableFurniture?: readonly string[] | undefined;
  readonly requiredParts?: readonly string[] | undefined;
  readonly requiredPartRequirements?: readonly ServicePartRequirement[] | undefined;
  readonly requiredQualities?: Readonly<Record<string, number>> | undefined;
  readonly requiredToolItem?: string | undefined;
  readonly excludeFurnitureFromServiceQualities?: string | undefined;
  readonly requiredToolFuel?: number | undefined;
  readonly allowBrokenRequiredTool?: boolean | undefined;
  readonly preliminaryServiceStages?: readonly PreliminaryMountStage[] | undefined;
  readonly requiredVehicleOutcomes?: readonly number[] | undefined;
  readonly requiredVehiclePeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly requiredTargetVehiclePeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly requiredSurvivingVehicleOutcomes?: readonly number[] | undefined;
  readonly requiredSurvivingVehicleFittings?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly neededLiquids?: ReadonlySet<string> | undefined;
  readonly neededTransferableLiquids?: ReadonlySet<string> | undefined;
  readonly requiredRepairedBrokenVessel?: { readonly itemId: string; readonly liquid: string } | undefined;
  readonly requiredEmbeddedLiquidRecovery?: { readonly itemId: string; readonly liquid: string } | undefined;
  readonly requiredActorTypes?: readonly string[] | undefined;
  readonly requiredBoardings?: readonly string[] | undefined;
  readonly requiredDoorLocks?: readonly string[] | undefined;
  readonly requiredLockedDoorFurniture?: readonly string[] | undefined;
  readonly requiredUnlockedKeyedDoors?: readonly string[] | undefined;
  readonly requiredEmptyVessels?: readonly string[] | undefined;
  readonly requiredReceivableVehicleTank?:
    | { readonly vIdx: number; readonly fitId: string; readonly liquid: string }
    | undefined;
  readonly requiredCutTool?: RequiredCutToolTarget | undefined;
  readonly requiredIgniterCycles?:
    | { readonly cycles: number; readonly excludeOneOfItem?: string | undefined; readonly itemId?: string | undefined }
    | undefined;
}

interface BoundRecipeWitnessOptions {
  readonly requiredWorkstationFurnitureId?: string | undefined;
  readonly requiredToolItem?: string | undefined;
  readonly allowSelfHelper?: boolean | undefined;
  readonly requiredCoexistingItem?: string | undefined;
  readonly requiredTransferableLiquid?: string | undefined;
}

type BoundRecipeWitnessFn = (recipe: RecipeDef, options?: BoundRecipeWitnessOptions) => ConstructiveRecipeWitnessResult;

type BoundServiceWitnessFn = (query: BoundServiceWitnessQuery) => {
  readonly feasible: boolean;
  readonly unproven: boolean;
};

/**
 * Plain deterministic witness evidence retained on `checkReachability` results so downstream lints
 * (even on shallow-copied or serialized results) reconstruct the exact same skill, book, and residual-pool
 * witness verification without depending on JavaScript object identity.
 */
export interface ReachabilityWitnessContext {
  readonly known: ReadonlySet<string>;
  readonly startingSkills: ReadonlyMap<string, number>;
  readonly allowBooks: boolean;
  readonly repeatableFloor: ReadonlyMap<string, number>;
  readonly nonSkillKnowledge: ReadonlySet<string>;
  readonly unconditionalNonSkillKnowledge: ReadonlySet<string>;
  readonly witnessedItems: ReadonlySet<string>;
  readonly freshlyProducedItems: ReadonlySet<string>;
  readonly repairedFilledVesselLiquids: ReadonlyMap<string, ReadonlySet<string>>;
  readonly pristineItems: ReadonlySet<string>;
  readonly maxHousingItemCondition: ReadonlyMap<string, ConditionUpperBound>;
  readonly cartridges: ReadonlySet<string>;
  readonly housingDamagedItems: ReadonlyMap<string, number>;
  readonly unpoweredWorkstations: ReadonlySet<string>;
  readonly workstationBonuses: ReadonlyMap<string, number>;
  readonly replenishingItems: ReadonlySet<string>;
  readonly replenishingPristineItems: ReadonlySet<string>;
  readonly replenishingEmptyVessels?: ReadonlySet<string> | undefined;
  readonly replenishingServiceableEmptyVessels?: ReadonlySet<string> | undefined;
  readonly replenishingCraftedSealedFilledVessels?: ReadonlySet<string> | undefined;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly replenishingLiquids: ReadonlySet<string>;
  readonly replenishingPourableLiquids?: ReadonlySet<string> | undefined;
  readonly handheldTopTwo: ReadonlyMap<string, TopTwoTracker>;
  readonly workstationTopTwo: ReadonlyMap<string, TopTwoTracker>;
}

interface JointWitnessState {
  readonly items: ReadonlySet<string>;
  readonly witnessedItems: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly pristineItems: ReadonlySet<string>;
  readonly maxHousingItemCondition: ReadonlyMap<string, ConditionUpperBound>;
  readonly executableRecipes: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly repeatableFloor: ReadonlyMap<string, number>;
  readonly nonSkillKnowledge: ReadonlySet<string>;
  readonly unconditionalNonSkillKnowledge: ReadonlySet<string>;
  readonly allowBooks: boolean;
  readonly replenishing: {
    readonly items: ReadonlySet<string>;
    readonly pristineItems: ReadonlySet<string>;
    readonly emptyVessels: ReadonlySet<string>;
    readonly serviceableEmptyVessels: ReadonlySet<string>;
    readonly craftedSealedFilledVessels: ReadonlySet<string>;
    readonly factoryFullCells: ReadonlySet<string>;
    readonly liquids: ReadonlySet<string>;
    readonly pourableLiquids: ReadonlySet<string>;
  };
  readonly power: PowerEvaluation;
}

interface JointWitnessRefs {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly powerSegments?: readonly PowerPhaseSegment[] | undefined;
  readonly getExecutableRecipes: () => readonly RecipeDef[];
}

interface TopTwoTracker {
  bestOwner: string | undefined;
  bestLevel: number;
  secondLevel: number;
}

const recordTopTwo = (
  map: Map<string, TopTwoTracker>,
  quality: string,
  entry: { readonly owner: string; readonly level: number; readonly multipleCopies?: boolean },
): boolean => {
  const { owner, level, multipleCopies = false } = entry;
  if (level <= 0) {
    return false;
  }
  let tracker = map.get(quality);
  if (!tracker) {
    tracker = { bestOwner: owner, bestLevel: level, secondLevel: multipleCopies ? level : 0 };
    map.set(quality, tracker);
    return true;
  }
  const prevBest = tracker.bestLevel;
  const prevSecond = tracker.secondLevel;
  if (tracker.bestOwner === owner) {
    tracker.bestLevel = Math.max(tracker.bestLevel, level);
    if (multipleCopies) {
      tracker.secondLevel = Math.max(tracker.secondLevel, level);
    }
    return tracker.bestLevel > prevBest || tracker.secondLevel > prevSecond;
  }
  if (level > tracker.bestLevel) {
    tracker.secondLevel = multipleCopies ? level : tracker.bestLevel;
    tracker.bestLevel = level;
    tracker.bestOwner = owner;
  } else if (level > tracker.secondLevel) {
    tracker.secondLevel = level;
  }
  return tracker.bestLevel > prevBest || tracker.secondLevel > prevSecond;
};

const topTwoExcluding = (map: ReadonlyMap<string, TopTwoTracker>, quality: string, excludeOwner?: string): number => {
  const tracker = map.get(quality);
  if (!tracker) {
    return 0;
  }
  return excludeOwner !== undefined && tracker.bestOwner === excludeOwner ? tracker.secondLevel : tracker.bestLevel;
};

const isNonBodyDoor = (def: FurnitureDef): boolean => Boolean(def.door && !(def.shape && def.container));

interface BoundWitnessHooks {
  readonly verifyBoundRecipeWitness?: BoundRecipeWitnessFn | undefined;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
}

const boundWitnessHooks = new WeakMap<object, BoundWitnessHooks>();

interface DeferredRecoveryModifierRequest {
  readonly ownerKind: 'item' | 'furn' | 'boarding';
  readonly ownerId: string;
  readonly quality: string | undefined;
  readonly skillRole: string;
  readonly reqSkill: number;
  readonly minLevel: number;
  readonly baseQualities: Readonly<Record<string, number>> | undefined;
  readonly requiredParts: readonly string[] | undefined;
}

interface ClosureState {
  readonly items: Set<string>;
  readonly witnessedItems: Set<string>;
  readonly verifiedSalvageItems: Set<string>;
  readonly verifiedDisassemblyItems: Set<string>;
  readonly verifiedUnpackItems: Set<string>;
  readonly verifiedFurnTakeApart: Set<string>;
  readonly verifiedFurnYieldItems: Map<string, Set<string>>;
  readonly verifiedBoardings: Set<string>;
  readonly verifiedRecoveryModifierLevel: Map<string, number>;
  readonly freshlyProducedItems: Set<string>;
  readonly repairedFilledVesselLiquids: Map<string, Set<string>>;
  readonly verifiedEmbeddedLiquidRecoveries: Set<string>;
  readonly uncoveredVehicleLiquids: Set<string>;
  readonly uncoveredVehicleCovers: Set<string>;
  readonly pristineItems: Set<string>;
  readonly maxHousingItemCondition: Map<string, ConditionUpperBound>;
  readonly housingDamagedItems: Map<string, number>;
  readonly soleHousingSource: Map<string, string>;
  readonly filledLiquids: Set<string>;
  readonly liquidContributions: Map<string, Map<string, number>>;
  readonly liquidVolumeMicrolitres: Map<string, number>;
  readonly directLiquidContributions: Map<string, Map<string, number>>;
  readonly directLiquidVolumeMicrolitres: Map<string, number>;
  readonly exclusiveEmbeddedLiquids: Map<string, ExclusiveEmbeddedLiquidSource>;
  readonly baseMaxConsumableFill: Map<string, number>;
  readonly maxConsumableFill: Map<string, number>;
  readonly cartridges: Set<string>;
  readonly craftableEntities: Set<string>;
  readonly craftableBlocks: Set<string>;
  readonly craftableBoardings: Set<string>;
  readonly craftableItems: Set<string>;
  readonly capSensitiveItems: Set<string>;
  readonly multiCopyItems: Set<string>;
  readonly multiCopyEntities: Set<string>;
  readonly unlockedConditionalFurniture: Set<string>;
  readonly knowledge: Set<string>;
  readonly nonSkillKnowledge: Set<string>;
  readonly startingKnown: ReadonlySet<string>;
  readonly unconditionalBookKnown: Set<string>;
  readonly unconditionalNonSkillKnowledge: Set<string>;
  readonly allowBooks: boolean;
  readonly repeatableFloor: Map<string, number>;
  readonly skills: Map<string, number>;
  readonly workstations: Set<string>;
  readonly unpoweredWorkstations: Set<string>;
  readonly workstationQualities: Map<string, number>;
  readonly workstationBonuses: Map<string, number>;
  readonly handheldTopTwo: Map<string, TopTwoTracker>;
  readonly workstationTopTwo: Map<string, TopTwoTracker>;
  readonly executableRecipes: Set<string>;
  readonly verifiedItemRecipeWitnessSigs: Set<string>;
  replenishing: {
    readonly items: Set<string>;
    readonly pristineItems: Set<string>;
    readonly emptyVessels: Set<string>;
    readonly serviceableEmptyVessels: Set<string>;
    readonly craftedSealedFilledVessels: Set<string>;
    readonly factoryFullCells: Set<string>;
    readonly liquids: Set<string>;
    readonly pourableLiquids: Set<string>;
  };
  power: PowerEvaluation;
  lastDirectCableCount: number;
  lastMarginalCableCount: number;
  hasIgniter: boolean;
  readonly stats: {
    recipeEvaluations: number;
    itemPropagations: number;
    constructiveServiceSpendClones: number;
    skillServiceSpendClones: number;
  };
  readonly constructiveUnproven: Set<string>;
  readonly unproven: CapabilityDiagnostic[];
  verifyBoundRecipeWitness?: BoundRecipeWitnessFn;
  verifyBoundServiceWitness?: BoundServiceWitnessFn;
}

interface ClosureWorklist {
  readonly scopeRecipeMap: ReadonlyMap<string, RecipeDef>;
  readonly scopedRepairRecipes: readonly string[];
  readonly powerBundleRelevantItems: ReadonlySet<string>;
  readonly powerBundleRelevantFurniture: ReadonlySet<string>;
  readonly pendingItems: Set<string>;
  readonly pendingRecipes: Set<string>;
  readonly deferredWitnessRecipes: Set<string>;
  readonly deferredWitnessRecoveries: Set<string>;
  readonly deferredWitnessFurnTakeApart: Set<string>;
  readonly deferredWitnessBoardings: Set<string>;
  readonly deferredWitnessRecoveryModifiers: Map<string, DeferredRecoveryModifierRequest>;
  readonly deferredWitnessBrokenVesselRepairs: Set<string>;
  readonly deferredWitnessEmbeddedLiquids: Set<string>;
  readonly pendingFurniture: Set<string>;
  readonly pendingBoardings: Set<string>;
  readonly pendingBlocks: Set<string>;
  readonly pendingEmbeddedLiquidItems: Set<string>;
  readonly executedCraftRecipes: Set<string>;
  readonly unlockedConditionalIndices: Set<number>;
  readonly skillUnlockCursor: Map<string, number>;
  pendingVehicles: boolean;
  powerDirty: boolean;
  workstationsDirty: boolean;
  skillsDirty: boolean;
  craftedCapsDirty: boolean;
  deferredWitnessDirty: boolean;
}

const inputsReady = (recipe: RecipeDef, items: ReadonlySet<string>, filledLiquids: ReadonlySet<string>): boolean =>
  recipe.components.every((group) =>
    group.some((component) => ('item' in component ? items.has(component.item) : filledLiquids.has(component.liquid))),
  );

const skillsReady = (
  registry: Registry,
  required: Readonly<Record<string, number>>,
  skills: ReadonlyMap<string, number>,
): boolean => {
  for (const [role, level] of Object.entries(required)) {
    if (claimed(registry.skills, role) && (skills.get(role) ?? 0) < level) {
      return false;
    }
  }
  return true;
};

const hasFillableVesselForLiquid = (
  index: StaticReachabilityIndex,
  items: ReadonlySet<string>,
  liquid: string,
): boolean =>
  (index.fillableVesselsByLiquid.get(liquid) ?? []).some((vessel) => items.has(vessel)) ||
  index.anyFillableVessels.some((vessel) => items.has(vessel));

const recoveryQualitiesMet = (
  state: ClosureState,
  qualities: Readonly<Record<string, number>> | undefined,
  exclude?: { readonly item?: string; readonly furniture?: string },
): boolean => {
  if (!qualities) {
    return true;
  }
  for (const [quality, required] of Object.entries(qualities)) {
    const handheld = topTwoExcluding(state.handheldTopTwo, quality, exclude?.item);
    const station = topTwoExcluding(state.workstationTopTwo, quality, exclude?.furniture);
    if (Math.max(handheld, station) < required) {
      return false;
    }
  }
  return true;
};

const handheldLevelForModifier = (state: ClosureState, quality: string, excludeItem?: string): number =>
  Math.min(MAX_TOOL_QUALITY_LEVEL, topTwoExcluding(state.handheldTopTwo, quality, excludeItem));

const enqueueScopedRecipes = (worklist: ClosureWorklist, recipeIds: readonly string[] | undefined): void => {
  if (!recipeIds) {
    return;
  }
  for (const id of recipeIds) {
    if (worklist.scopeRecipeMap.has(id)) {
      worklist.pendingRecipes.add(id);
    }
  }
};

interface ClosureRefs {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly powerSegments?: readonly PowerPhaseSegment[] | undefined;
}

const enqueueMatchingItems = (
  refs: ClosureRefs,
  itemIds: readonly string[] | undefined,
  includeEmbedded: boolean,
): void => {
  for (const itemId of itemIds ?? []) {
    if (!refs.state.items.has(itemId)) {
      continue;
    }
    refs.worklist.pendingItems.add(itemId);
    if (includeEmbedded && refs.world.embeddedCraftedDonors.has(itemId)) {
      refs.worklist.pendingEmbeddedLiquidItems.add(itemId);
    }
  }
};

const enqueueMatchingEntities = (
  target: Set<string>,
  ids: readonly string[] | undefined,
  active: (id: string) => boolean,
): void => {
  for (const id of ids ?? []) {
    if (active(id)) {
      target.add(id);
    }
  }
};

const hasDestructibleFurniture = (world: WorldSources, furnitureId: string): boolean =>
  (world.destructibleFurnitureCounts.get(furnitureId) ?? 0) > 0;

const enqueueQualityDependents = (refs: ClosureRefs, quality: string): void => {
  const { index, world, state, worklist } = refs;
  enqueueScopedRecipes(worklist, index.recipesByQuality.get(quality));
  enqueueMatchingItems(refs, index.itemsByDisassemblyQuality.get(quality), true);
  enqueueMatchingItems(refs, index.itemsByUnpackQuality.get(quality), false);
  enqueueMatchingEntities(
    worklist.pendingFurniture,
    index.furnitureByTakeApartQuality.get(quality),
    (id) => hasDestructibleFurniture(world, id) || state.craftableEntities.has(id),
  );
  enqueueMatchingEntities(worklist.pendingFurniture, index.furnitureByPartServiceQuality.get(quality), (id) =>
    hasDestructibleFurniture(world, id),
  );
  enqueueMatchingEntities(worklist.pendingBoardings, index.boardingsByTakeApartQuality.get(quality), (id) =>
    world.placedBoardings.has(id),
  );
  worklist.pendingVehicles = true;
  worklist.powerDirty = true;
  if (state.capSensitiveItems.size > 0) {
    worklist.craftedCapsDirty = true;
  }
};

const enqueueSkillDependents = (refs: ClosureRefs, role: string): void => {
  const { index, world, state, worklist } = refs;
  enqueueScopedRecipes(worklist, index.recipesByRequiredSkill.get(role));
  enqueueMatchingItems(refs, index.itemsByDisassemblySkill.get(role), true);
  enqueueMatchingEntities(
    worklist.pendingFurniture,
    index.furnitureByTakeApartSkill.get(role),
    (id) => hasDestructibleFurniture(world, id) || state.craftableEntities.has(id),
  );
  enqueueMatchingEntities(worklist.pendingFurniture, index.furnitureByPartServiceSkill.get(role), (id) =>
    hasDestructibleFurniture(world, id),
  );
  enqueueMatchingEntities(worklist.pendingBoardings, index.boardingsByTakeApartSkill.get(role), (id) =>
    world.placedBoardings.has(id),
  );
  worklist.powerDirty = true;
  if (state.capSensitiveItems.size > 0) {
    worklist.craftedCapsDirty = true;
  }
};

// ---- Per-source non-accumulating liquid ledger ----

const sumSourceContributions = (bySource: ReadonlyMap<string, number>): number => {
  let sum = 0;
  for (const v of bySource.values()) {
    if (v === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    sum = Math.min(MAX_LIQUID_MICROLITRES, sum + v);
  }
  return sum;
};

const updateExclusiveOrDirectLiquid = (params: {
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly liquid: string;
  readonly sourceKey: string;
  readonly volumeMicrolitres: number;
  readonly nextSource: number;
  readonly exclusiveChoices?: readonly ExclusiveTag[] | undefined;
}): boolean => {
  const { state, worklist, liquid, sourceKey, volumeMicrolitres, nextSource, exclusiveChoices } = params;
  if (exclusiveChoices && exclusiveChoices.length > 0) {
    const embKey = `${sourceKey}:${liquid}`;
    const prevEmb = state.exclusiveEmbeddedLiquids.get(embKey);
    if (!prevEmb || nextSource > prevEmb.volumeMicrolitres) {
      state.exclusiveEmbeddedLiquids.set(embKey, { liquid, volumeMicrolitres: nextSource, exclusiveChoices });
      worklist.powerDirty = true;
      return true;
    }
    return false;
  }
  let directBySource = state.directLiquidContributions.get(liquid);
  if (!directBySource) {
    directBySource = new Map();
    state.directLiquidContributions.set(liquid, directBySource);
  }
  const prevDirectSource = directBySource.get(sourceKey) ?? 0;
  const nextDirectSource = Math.max(prevDirectSource, volumeMicrolitres);
  if (nextDirectSource > prevDirectSource) {
    directBySource.set(sourceKey, nextDirectSource);
    state.directLiquidVolumeMicrolitres.set(liquid, sumSourceContributions(directBySource));
    worklist.powerDirty = true;
    return true;
  }
  return false;
};

const setLiquidContribution = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly liquid: string;
  readonly sourceKey: string;
  readonly volumeMicrolitres: number;
  readonly exclusiveChoices?: readonly ExclusiveTag[] | undefined;
}): boolean => {
  const { index, state, worklist, liquid, sourceKey, volumeMicrolitres, exclusiveChoices } = params;
  let changed = false;
  if (!state.filledLiquids.has(liquid)) {
    state.filledLiquids.add(liquid);
    enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
    worklist.powerDirty = true;
    worklist.skillsDirty = true;
    changed = true;
  }
  if (volumeMicrolitres <= 0) {
    return changed;
  }
  let bySource = state.liquidContributions.get(liquid);
  if (!bySource) {
    bySource = new Map();
    state.liquidContributions.set(liquid, bySource);
  }
  const prevSource = bySource.get(sourceKey) ?? 0;
  const nextSource = Math.max(prevSource, volumeMicrolitres);
  if (nextSource > prevSource) {
    bySource.set(sourceKey, nextSource);
    const prevTotal = state.liquidVolumeMicrolitres.get(liquid) ?? 0;
    const nextTotal = sumSourceContributions(bySource);
    state.liquidVolumeMicrolitres.set(liquid, nextTotal);
    if (nextTotal > prevTotal) {
      enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
      worklist.powerDirty = true;
      worklist.skillsDirty = true;
      changed = true;
    }
  }
  return (
    updateExclusiveOrDirectLiquid({
      state,
      worklist,
      liquid,
      sourceKey,
      volumeMicrolitres,
      nextSource,
      exclusiveChoices,
    }) || changed
  );
};

const enqueueConsumableDeviceQualities = (
  index: StaticReachabilityIndex,
  worklist: ClosureWorklist,
  itemId: string,
): void => {
  for (const devId of index.devicesAcceptingConsumable.get(itemId) ?? []) {
    const dev = index.registry.items.get(devId);
    for (const quality of Object.keys(dev?.tool?.qualities ?? {})) {
      enqueueScopedRecipes(worklist, index.recipesByQuality.get(quality));
    }
  }
};

const raiseConsumableFill = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly itemId: string;
  readonly fill: number;
  readonly isBase: boolean;
}): boolean => {
  const { index, state, worklist, itemId, fill, isBase } = params;
  if (isBase) {
    const prevBase = state.baseMaxConsumableFill.get(itemId) ?? 0;
    if (fill > prevBase) {
      state.baseMaxConsumableFill.set(itemId, fill);
    }
  }
  const prev = state.maxConsumableFill.get(itemId) ?? 0;
  if (fill <= prev) {
    return false;
  }
  state.maxConsumableFill.set(itemId, fill);
  enqueueConsumableDeviceQualities(index, worklist, itemId);
  enqueueScopedRecipes(worklist, worklist.scopedRepairRecipes);
  return true;
};

const noteItemHousingSource = (state: ClosureState, itemId: string, housingOwner: string | undefined): boolean => {
  const prev = state.soleHousingSource.get(itemId);
  const next = housingOwner === undefined || (prev !== undefined && prev !== housingOwner) ? '' : housingOwner;
  if (prev === next) {
    return false;
  }
  state.soleHousingSource.set(itemId, next);
  return prev !== undefined;
};

// ---- Constructive finite copy bounds for craftable cables, filled vessels, and self-disassembly tools ----

const skillUnlockMetAt = (registry: Registry, recipe: RecipeDef, skills: ReadonlyMap<string, number>): boolean => {
  const unlock = recipe.skillUnlock;
  if (!unlock) {
    return false;
  }
  return !claimed(registry.skills, unlock.skill) || (skills.get(unlock.skill) ?? SKILL_LEVEL_MIN) >= unlock.level;
};

const toConstructiveView = (
  state: JointWitnessState,
  preserveSoleItems?: ReadonlySet<string>,
  overrides?: {
    readonly skills?: ReadonlyMap<string, number> | undefined;
    readonly executableRecipes?: ReadonlySet<string> | undefined;
    readonly unconditionalKnowledge?: ReadonlySet<string> | undefined;
  },
): ConstructiveClosureView => ({
  items: state.items,
  filledLiquids: state.filledLiquids,
  craftableEntities: state.craftableEntities,
  craftableBlocks: state.craftableBlocks,
  executableRecipes: overrides?.executableRecipes ?? state.executableRecipes,
  skills: overrides?.skills ?? state.skills,
  replenishingItems: state.replenishing.items,
  replenishingPristineItems: state.replenishing.pristineItems,
  replenishingEmptyVessels: state.replenishing.emptyVessels,
  replenishingServiceableEmptyVessels: state.replenishing.serviceableEmptyVessels,
  replenishingCraftedSealedFilledVessels: state.replenishing.craftedSealedFilledVessels,
  replenishingFactoryFullCells: state.replenishing.factoryFullCells,
  replenishingLiquids: state.replenishing.liquids,
  replenishingPourableLiquids: state.replenishing.pourableLiquids,
  power: state.power,
  preserveSoleItems,
  unconditionalKnowledge: overrides?.unconditionalKnowledge ?? state.unconditionalNonSkillKnowledge,
  allowBooks: state.allowBooks,
});

const noteConstructiveUnproven = (state: ClosureState, key: string, unproven: boolean): void => {
  if (unproven) {
    state.constructiveUnproven.add(key);
  } else {
    state.constructiveUnproven.delete(key);
  }
};

const hasMultipleItemCopies = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { index, world, state, itemId, preserveSoleItems } = params;
  if (
    state.multiCopyItems.has(itemId) ||
    state.replenishing.items.has(itemId) ||
    (world.directFiniteItemCaps.get(itemId) ?? 0) >= 2
  ) {
    state.multiCopyItems.add(itemId);
    state.constructiveUnproven.delete(`item:${itemId}`);
    return true;
  }
  const res = solveConstructiveMaxTarget({
    index,
    world,
    state: toConstructiveView(state, preserveSoleItems),
    directOnly: false,
    itemWeights: new Map([[itemId, 1]]),
    goal: 2,
    stopBelowGoal: true,
  });
  noteConstructiveUnproven(state, `item:${itemId}`, res.unproven);
  if (res.value >= 2) {
    state.multiCopyItems.add(itemId);
    return true;
  }
  return false;
};

const hasMultipleFurnitureCopies = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly furnitureId: string;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { index, world, state, furnitureId, preserveSoleItems } = params;
  if (state.multiCopyEntities.has(furnitureId) || (world.directPlacedFurnitureCounts.get(furnitureId) ?? 0) >= 2) {
    state.multiCopyEntities.add(furnitureId);
    state.constructiveUnproven.delete(`entity:${furnitureId}`);
    return true;
  }
  if (!state.craftableEntities.has(furnitureId) && (world.placedFurnitureCounts.get(furnitureId) ?? 0) < 2) {
    return false;
  }
  const res = solveConstructiveMaxTarget({
    index,
    world,
    state: toConstructiveView(state, preserveSoleItems),
    directOnly: false,
    entityWeights: new Map([[furnitureId, 1]]),
    goal: 2,
    stopBelowGoal: true,
  });
  noteConstructiveUnproven(state, `entity:${furnitureId}`, res.unproven);
  if (res.value >= 2) {
    state.multiCopyEntities.add(furnitureId);
    return true;
  }
  return false;
};

const applyCraftOrRecoveryFills = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly chargeShare?: number | undefined;
  readonly skipVesselLiquid?: boolean | undefined;
}): void => {
  const { index, state, worklist, itemId, def, chargeShare = 1, skipVesselLiquid = false } = params;
  const { vessel } = def;
  if (!skipVesselLiquid && vessel?.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > 0) {
    const { liquid } = vessel.initialContents;
    if (!state.filledLiquids.has(liquid)) {
      state.filledLiquids.add(liquid);
      enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
      worklist.skillsDirty = true;
    }
    state.capSensitiveItems.add(itemId);
    worklist.craftedCapsDirty = true;
    worklist.powerDirty = true;
  }
  if (def.consumable) {
    const clampedShare = Math.max(0, Math.min(1, chargeShare));
    const energy = quantizeBatteryFillShare(index.registry, itemId, clampedShare);
    const fill =
      energy !== undefined && def.consumable.rechargeable
        ? energy / def.consumable.rechargeable.microjoulesPerCharge
        : def.consumable.capacity * clampedShare;
    if (fill > 0) {
      raiseConsumableFill({ index, state, worklist, itemId, fill, isBase: true });
    }
  }
};

const recordVesselCapabilities = (refs: ClosureRefs, vessel: NonNullable<ItemDef['vessel']>): void => {
  const { world, state, worklist } = refs;
  if (vessel.pour !== undefined) {
    worklist.powerDirty = true;
    worklist.craftedCapsDirty = true;
  }
  if (world.embeddedCraftedDonors.size === 0) {
    return;
  }
  for (const embeddedItem of world.embeddedCraftedDonors.keys()) {
    if (state.items.has(embeddedItem)) {
      worklist.pendingEmbeddedLiquidItems.add(embeddedItem);
    }
  }
};

const recordIgniterAndVesselCapabilities = (refs: ClosureRefs, def: ItemDef): void => {
  const { world, state, worklist } = refs;
  if (def.igniter !== undefined && !state.hasIgniter) {
    state.hasIgniter = true;
    for (const blockId of world.placedBlocks) {
      worklist.pendingBlocks.add(blockId);
    }
    for (const blockId of state.craftableBlocks) {
      worklist.pendingBlocks.add(blockId);
    }
  }
  if (def.vessel !== undefined) {
    recordVesselCapabilities(refs, def.vessel);
  }
};

const recordBookRecipes = (
  state: ClosureState,
  worklist: ClosureWorklist,
  recipes: readonly string[],
  isUnconditionalBook: boolean,
): void => {
  for (const recipeId of recipes) {
    state.nonSkillKnowledge.add(recipeId);
    if (isUnconditionalBook) {
      state.unconditionalBookKnown.add(recipeId);
      state.unconditionalNonSkillKnowledge.add(recipeId);
    }
    if (state.knowledge.has(recipeId)) {
      continue;
    }
    state.knowledge.add(recipeId);
    if (worklist.scopeRecipeMap.has(recipeId)) {
      worklist.pendingRecipes.add(recipeId);
    }
  }
};

const isCapSensitiveItem = (def: ItemDef | undefined): boolean =>
  Boolean(
    def &&
      (def.cable !== undefined ||
        (def.vessel?.initialContents.kind === 'filled' && def.vessel.initialContents.volumeMicrolitres > 0) ||
        (def.tool !== undefined && Object.keys(def.tool.qualities).length > 0)),
  );

const toolCanBeUsableInClosure = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: JointWitnessState,
  itemId: string,
): boolean => {
  if (
    !itemCanBeBrokenInWorld(index, world, itemId) ||
    state.pristineItems.has(itemId) ||
    state.craftableItems.has(itemId) ||
    world.replenishingPristineItems.has(itemId) ||
    state.replenishing.pristineItems.has(itemId) ||
    (state.maxHousingItemCondition.get(itemId)?.max ?? 0) > 0
  ) {
    return true;
  }
  if ((world.damagedItemBins.get(itemId) ?? []).some((b) => b.count > 0 && (b.maxCondition ?? b.condition) > 0)) {
    return true;
  }
  return (index.recipesByRepairTargetItem.get(itemId) ?? []).some((rId) => state.executableRecipes.has(rId));
};

const recordItemToolQualities = (
  refs: ClosureRefs,
  itemId: string,
  def: ItemDef | undefined,
  forceEnqueue = false,
): void => {
  const { index, world, state } = refs;
  const qualityEntries = Object.entries(def?.tool?.qualities ?? {});
  if (qualityEntries.length === 0 || !toolCanBeUsableInClosure(index, world, state, itemId)) {
    return;
  }
  const needsMulti = qualityEntries.some(
    ([quality, level]) => topTwoExcluding(state.handheldTopTwo, quality, itemId) < level,
  );
  const multipleCopies = needsMulti && hasMultipleItemCopies({ index, world, state, itemId });
  for (const [quality, level] of qualityEntries) {
    if (recordTopTwo(state.handheldTopTwo, quality, { owner: itemId, level, multipleCopies }) || forceEnqueue) {
      enqueueQualityDependents(refs, quality);
    }
  }
};

const recordItemCapabilities = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly allowBooks: boolean;
}): void => {
  const { index, world, state, worklist, itemId, def, allowBooks } = params;
  const refs: ClosureRefs = { index, world, state, worklist };
  recordIgniterAndVesselCapabilities(refs, def);
  if (isCapSensitiveItem(def)) {
    state.capSensitiveItems.add(itemId);
    worklist.craftedCapsDirty = true;
  }
  if (
    def.cable !== undefined ||
    index.furnitureAcceptingPart.has(itemId) ||
    def.consumable?.rechargeable ||
    worklist.powerBundleRelevantItems.has(itemId)
  ) {
    worklist.powerDirty = true;
  }
  if (def.ammo !== undefined) {
    state.cartridges.add(itemId);
    worklist.skillsDirty = true;
    enqueueScopedRecipes(worklist, worklist.scopedRepairRecipes);
  }
  if (def.weapon?.melee !== undefined || def.tool?.cut !== undefined || def.firearm !== undefined) {
    enqueueScopedRecipes(worklist, worklist.scopedRepairRecipes);
  }
  if (def.consumable !== undefined) {
    enqueueConsumableDeviceQualities(index, worklist, itemId);
  }
  if (allowBooks && def.book) {
    const isUnconditionalBook =
      world.replenishingItems.has(itemId) || (world.directFiniteItemCaps.get(itemId) ?? 0) >= 1;
    recordBookRecipes(state, worklist, def.book.recipes, isUnconditionalBook);
  }
  recordItemToolQualities(refs, itemId, def);
};

const markItemCraftable = (refs: ClosureRefs, itemId: string, def: ItemDef | undefined): boolean => {
  const { state, worklist } = refs;
  if (state.craftableItems.has(itemId)) {
    return false;
  }
  state.craftableItems.add(itemId);
  if (isCapSensitiveItem(def)) {
    state.capSensitiveItems.add(itemId);
    worklist.craftedCapsDirty = true;
  }
  if (def?.cable !== undefined || worklist.powerBundleRelevantItems.has(itemId)) {
    worklist.powerDirty = true;
  }
  recordItemToolQualities(refs, itemId, def);
  return true;
};

const raiseRecoveredConsumableFill = (params: {
  readonly refs: ClosureRefs;
  readonly itemId: string;
  readonly def: ItemDef | undefined;
  readonly chargeShare: number;
}): boolean => {
  const { refs, itemId, def, chargeShare } = params;
  if (!def?.consumable) {
    return false;
  }
  const clampedShare = Math.max(0, Math.min(1, chargeShare));
  const energy = quantizeBatteryFillShare(refs.index.registry, itemId, clampedShare);
  const fill =
    energy !== undefined && def.consumable.rechargeable
      ? energy / def.consumable.rechargeable.microjoulesPerCharge
      : def.consumable.capacity * clampedShare;
  return fill > 0 && raiseConsumableFill({ ...refs, itemId, fill, isBase: true });
};

const handleExistingItem = (params: {
  readonly refs: ClosureRefs;
  readonly itemId: string;
  readonly def: ItemDef | undefined;
  readonly fromCraftOrRecovery: boolean;
  readonly becameCraftable: boolean;
  readonly chargeShare?: number | undefined;
  readonly skipVesselLiquid?: boolean | undefined;
}): boolean => {
  const { refs, itemId, def, fromCraftOrRecovery, becameCraftable, chargeShare = 1, skipVesselLiquid = false } = params;
  const { index, world, state, worklist } = refs;
  if ((fromCraftOrRecovery || becameCraftable) && state.capSensitiveItems.size > 0) {
    worklist.craftedCapsDirty = true;
  }
  if ((fromCraftOrRecovery || becameCraftable) && worklist.powerBundleRelevantItems.has(itemId)) {
    worklist.powerDirty = true;
  }
  if (fromCraftOrRecovery && !skipVesselLiquid && !state.freshlyProducedItems.has(itemId)) {
    state.freshlyProducedItems.add(itemId);
    worklist.pendingItems.add(itemId);
    if (def) {
      applyCraftOrRecoveryFills({ index, world, state, worklist, itemId, def, chargeShare, skipVesselLiquid });
    }
    return true;
  }
  if (fromCraftOrRecovery && raiseRecoveredConsumableFill({ refs, itemId, def, chargeShare })) {
    return true;
  }
  if (becameCraftable && def?.vessel?.initialContents.kind === 'filled') {
    applyCraftOrRecoveryFills({ index, world, state, worklist, itemId, def });
  }
  return becameCraftable;
};

const betterConditionUpperBound = (current: ConditionUpperBound | undefined, candidate: ConditionUpperBound): boolean =>
  current === undefined ||
  candidate.max > current.max ||
  (candidate.max === current.max && candidate.inclusive && !current.inclusive);

const noteItemConditionBounds = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly itemId: string;
  readonly fromWorldSeed?: boolean | undefined;
  readonly housingConditionRange?: readonly [number, number] | undefined;
  readonly conditionMaxInclusive?: boolean | undefined;
}): boolean => {
  const { index, state, worklist, itemId, fromWorldSeed, housingConditionRange, conditionMaxInclusive } = params;
  let changed = false;
  if (housingConditionRange !== undefined) {
    const [low, high] = housingConditionRange;
    const maxInc = conditionMaxInclusive !== false;
    if (high >= 1 && maxInc && !state.pristineItems.has(itemId)) {
      state.pristineItems.add(itemId);
      changed = true;
    }
    const candidate: ConditionUpperBound = { max: high, inclusive: maxInc };
    if (betterConditionUpperBound(state.maxHousingItemCondition.get(itemId), candidate)) {
      state.maxHousingItemCondition.set(itemId, candidate);
      changed = true;
    }
    if (low < 1 && low < (state.housingDamagedItems.get(itemId) ?? 1)) {
      state.housingDamagedItems.set(itemId, low);
      enqueueScopedRecipes(worklist, index.recipesByRepairTargetItem.get(itemId));
      worklist.skillsDirty = true;
      changed = true;
    }
  } else if (!(fromWorldSeed || state.pristineItems.has(itemId))) {
    state.pristineItems.add(itemId);
    changed = true;
  }
  if (changed && index.furnitureAcceptingPart.has(itemId)) {
    worklist.powerDirty = true;
  }
  return changed;
};

const enqueueReachableEmbeddedDonors = (world: WorldSources, state: ClosureState, worklist: ClosureWorklist): void => {
  for (const embeddedItem of world.embeddedCraftedDonors.keys()) {
    if (state.items.has(embeddedItem)) {
      worklist.pendingEmbeddedLiquidItems.add(embeddedItem);
    }
  }
};

const enqueueExistingItemUpdates = (params: {
  readonly refs: ClosureRefs;
  readonly itemId: string;
  readonly def: ItemDef | undefined;
  readonly condWidened: boolean;
  readonly fromCraftOrRecovery: boolean;
  readonly becameCraftable: boolean;
  readonly chargeShare: number;
  readonly skipVesselLiquid: boolean;
}): boolean => {
  const { refs, itemId, def, condWidened, fromCraftOrRecovery, becameCraftable, chargeShare, skipVesselLiquid } =
    params;
  if (condWidened) {
    recordItemToolQualities(refs, itemId, def, true);
    if (def?.vessel?.pour !== undefined) {
      enqueueReachableEmbeddedDonors(refs.world, refs.state, refs.worklist);
    }
  }
  return handleExistingItem({
    refs,
    itemId,
    def,
    fromCraftOrRecovery,
    becameCraftable,
    chargeShare,
    skipVesselLiquid,
  });
};

const addItemToState = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly itemId: string;
  readonly allowBooks: boolean;
  readonly fromCraftOrRecovery?: boolean | undefined;
  readonly fromCraft?: boolean | undefined;
  readonly fromWorldSeed?: boolean | undefined;
  readonly housingOwner?: string | undefined;
  readonly housingConditionRange?: readonly [number, number] | undefined;
  readonly conditionMaxInclusive?: boolean | undefined;
  readonly chargeShare?: number | undefined;
  readonly skipVesselLiquid?: boolean | undefined;
}): boolean => {
  const {
    index,
    world,
    state,
    worklist,
    itemId,
    allowBooks,
    fromCraftOrRecovery,
    fromCraft,
    fromWorldSeed,
    housingOwner,
    housingConditionRange,
    conditionMaxInclusive,
    chargeShare = 1,
    skipVesselLiquid = false,
  } = params;
  const refs: ClosureRefs = { index, world, state, worklist };
  const def = index.registry.items.get(itemId);
  const sourceWidened = noteItemHousingSource(state, itemId, housingOwner);
  const condWidened = noteItemConditionBounds({
    index,
    state,
    worklist,
    itemId,
    fromWorldSeed,
    housingConditionRange,
    conditionMaxInclusive,
  });
  if (sourceWidened && index.furnitureAcceptingPart.has(itemId)) {
    worklist.powerDirty = true;
  }
  const becameCraftable = fromCraft === true && markItemCraftable(refs, itemId, def);
  if (state.items.has(itemId)) {
    const updated = enqueueExistingItemUpdates({
      refs,
      itemId,
      def,
      condWidened,
      fromCraftOrRecovery: fromCraftOrRecovery === true,
      becameCraftable,
      chargeShare,
      skipVesselLiquid,
    });
    return sourceWidened || condWidened || updated;
  }

  state.items.add(itemId);
  worklist.pendingItems.add(itemId);
  worklist.skillsDirty = true;
  if (state.capSensitiveItems.size > 0) {
    worklist.craftedCapsDirty = true;
  }
  if (world.embeddedCraftedDonors.has(itemId)) {
    worklist.pendingEmbeddedLiquidItems.add(itemId);
  }
  enqueueScopedRecipes(worklist, index.recipesByInputItem.get(itemId));
  enqueueScopedRecipes(worklist, index.recipesByRepairTargetItem.get(itemId));

  if (fromCraftOrRecovery && !skipVesselLiquid) {
    state.freshlyProducedItems.add(itemId);
  }
  if (!def) {
    return true;
  }
  if (fromCraftOrRecovery) {
    applyCraftOrRecoveryFills({ index, world, state, worklist, itemId, def, chargeShare, skipVesselLiquid });
  }
  recordItemCapabilities({ index, world, state, worklist, itemId, def, allowBooks });
  return true;
};

const addWorkstationToState = (
  state: ClosureState,
  furnitureId: string,
  def: FurnitureDef,
  multipleCopies: boolean,
): void => {
  const { workstation } = def;
  if (!workstation) {
    return;
  }
  state.workstations.add(workstation.id);
  if (!isMachine(def)) {
    state.unpoweredWorkstations.add(workstation.id);
  }
  state.workstationBonuses.set(
    workstation.id,
    Math.max(state.workstationBonuses.get(workstation.id) ?? 0, workstation.workFactorBonus),
  );
  for (const [quality, level] of Object.entries(workstation.qualities)) {
    state.workstationQualities.set(quality, Math.max(state.workstationQualities.get(quality) ?? 0, level));
    recordTopTwo(state.workstationTopTwo, quality, { owner: furnitureId, level, multipleCopies });
  }
};

const upgradeMultiCopyWorkstations = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  workstations: readonly { readonly furnitureId: string; readonly def: FurnitureDef }[],
): void => {
  for (const { furnitureId, def } of workstations) {
    if (state.multiCopyEntities.has(furnitureId)) {
      continue;
    }
    const needsMulti = Object.entries(def.workstation!.qualities).some(
      ([q, level]) => topTwoExcluding(state.workstationTopTwo, q, furnitureId) < level,
    );
    if (needsMulti && hasMultipleFurnitureCopies({ index, world, state, furnitureId })) {
      addWorkstationToState(state, furnitureId, def, true);
    }
  }
};

/**
 * Rebuilds active workstations registering every furniture type at most ONCE by `furnitureId`
 * (no synthetic duplicate owner) with true constructive copy multiplicity.
 */
const rebuildWorkstations = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  worklist?: ClosureWorklist,
): void => {
  const prevStations = new Map(state.workstationBonuses);
  const prevTopTwo = new Map<string, { readonly best: number; readonly second: number }>();
  for (const [q, tracker] of state.workstationTopTwo) {
    prevTopTwo.set(q, { best: tracker.bestLevel, second: tracker.secondLevel });
  }

  state.workstations.clear();
  state.unpoweredWorkstations.clear();
  state.workstationQualities.clear();
  state.workstationBonuses.clear();
  state.workstationTopTwo.clear();

  const seen = new Set<string>();
  const workstations: { readonly furnitureId: string; readonly def: FurnitureDef }[] = [];
  const register = (furnitureId: string) => {
    if (seen.has(furnitureId)) {
      return;
    }
    const def = index.registry.furniture.get(furnitureId);
    if (!def?.workstation) {
      return;
    }
    if (isMachine(def) && !state.power.operationalMachines.has(furnitureId)) {
      return;
    }
    seen.add(furnitureId);
    workstations.push({ furnitureId, def });
    const directMulti =
      state.multiCopyEntities.has(furnitureId) || (world.directPlacedFurnitureCounts.get(furnitureId) ?? 0) >= 2;
    if (directMulti) {
      state.multiCopyEntities.add(furnitureId);
      state.constructiveUnproven.delete(`entity:${furnitureId}`);
    }
    addWorkstationToState(state, furnitureId, def, directMulti);
  };

  for (const furnitureId of world.placedFurniture) {
    register(furnitureId);
  }
  for (const furnitureId of state.craftableEntities) {
    register(furnitureId);
  }
  upgradeMultiCopyWorkstations(index, world, state, workstations);

  if (!worklist) {
    return;
  }
  for (const [stationId, bonus] of state.workstationBonuses) {
    const prevBonus = prevStations.get(stationId);
    if (prevBonus === undefined || bonus > prevBonus) {
      enqueueScopedRecipes(worklist, index.recipesByWorkstation.get(stationId));
    }
  }
  for (const [q, tracker] of state.workstationTopTwo) {
    const prev = prevTopTwo.get(q);
    if (!prev || tracker.bestLevel > prev.best || tracker.secondLevel > prev.second) {
      enqueueQualityDependents({ index, world, state, worklist }, q);
    }
  }
};

const hasMachineEnergyCover = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  stationId: string,
  durationGameSeconds: number,
): boolean => {
  if (state.unpoweredWorkstations.has(stationId)) {
    return true;
  }
  const providers = index.furnitureByWorkstation.get(stationId) ?? [];
  const anyMachine = providers.some((id) => isMachine(index.registry.furniture.get(id)!));
  if (!anyMachine) {
    return true;
  }
  return providers.some(
    (id) => (state.power.maxCoverGameSecondsByFurniture.get(id) ?? 0) >= durationGameSeconds - EPSILON,
  );
};

const hasDirectUnpoweredOrInfiniteWorkstation = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly stationId: string;
  readonly requiredFurnitureId?: string | undefined;
}): boolean => {
  const { index, world, state, stationId, requiredFurnitureId } = params;
  for (const furnId of index.furnitureByWorkstation.get(stationId) ?? []) {
    if (requiredFurnitureId !== undefined && furnId !== requiredFurnitureId) {
      continue;
    }
    const def = index.registry.furniture.get(furnId);
    if (!def?.workstation) {
      continue;
    }
    if (!isMachine(def)) {
      if ((world.directPlacedFurnitureCounts.get(furnId) ?? 0) >= 1) {
        return true;
      }
      continue;
    }
    if (state.power.witnessesByFurniture?.get(furnId)?.some((w) => w.isUnconditionalInfinite)) {
      return true;
    }
  }
  return false;
};

const isDirectUnpoweredOrInfiniteFurniture = (params: {
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly furnId: string;
  readonly def: FurnitureDef;
}): boolean => {
  const { world, state, furnId, def } = params;
  if (!isMachine(def)) {
    return (world.directPlacedFurnitureCounts.get(furnId) ?? 0) >= 1;
  }
  return Boolean(state.power.witnessesByFurniture?.get(furnId)?.some((w) => w.isUnconditionalInfinite));
};

const hasDirectUnpoweredOrInfiniteQuality = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly quality: string;
  readonly level: number;
}): boolean => {
  const { index, world, state, quality, level } = params;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const furnId of furnIds) {
      const def = index.registry.furniture.get(furnId);
      if (
        def?.workstation &&
        (def.workstation.qualities[quality] ?? 0) >= level &&
        isDirectUnpoweredOrInfiniteFurniture({ world, state, furnId, def })
      ) {
        return true;
      }
    }
  }
  return false;
};

const isItemRepairRecipe = (recipe: RecipeDef): boolean =>
  isRepairRecipe(recipe) &&
  recipe.repair?.entity === undefined &&
  recipe.repair?.block === undefined &&
  'item' in recipe.result;

const isDirectReplenishingItem = (world: WorldSources, state: JointWitnessState, itemId: string): boolean =>
  world.replenishingItems.has(itemId) || state.replenishing.items.has(itemId);

const isDirectReplenishingPristineItem = (world: WorldSources, state: JointWitnessState, itemId: string): boolean =>
  world.replenishingPristineItems.has(itemId) || state.replenishing.pristineItems.has(itemId);

const isDirectReplenishingEmptyVessel = (world: WorldSources, state: JointWitnessState, itemId: string): boolean =>
  world.replenishingEmptyVessels.has(itemId) || state.replenishing.emptyVessels.has(itemId);

const isDirectReplenishingServiceableEmptyVessel = (
  world: WorldSources,
  state: JointWitnessState,
  itemId: string,
): boolean =>
  world.replenishingServiceableEmptyVessels.has(itemId) || state.replenishing.serviceableEmptyVessels.has(itemId);

const pickDirectQualityTool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly quality: string;
  readonly level: number;
  readonly componentItems: ReadonlySet<string>;
}): string | undefined => {
  const { index, world, state, quality, level, componentItems } = params;
  let chosen: string | undefined;
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (entry.level < level || entry.hasConsumableSlot || !state.items.has(entry.item)) {
      continue;
    }
    const replenishing = isDirectReplenishingPristineItem(world, state, entry.item);
    const hasDirect = replenishing || directUsableToolCount(world, entry.item) >= 1;
    if (!hasDirect) {
      continue;
    }
    if (!componentItems.has(entry.item) || replenishing) {
      return entry.item;
    }
    chosen ??= entry.item;
  }
  return chosen;
};

const collectDirectReservedQualityTools = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly recipe: RecipeDef;
  readonly componentItems: ReadonlySet<string>;
}): Set<string> | undefined => {
  const { index, world, state, recipe, componentItems } = params;
  const reservedToolItems = new Set<string>();
  for (const [quality, level] of Object.entries(recipe.qualities)) {
    if (hasDirectUnpoweredOrInfiniteQuality({ index, world, state, quality, level })) {
      continue;
    }
    const chosen = pickDirectQualityTool({ index, world, state, quality, level, componentItems });
    if (chosen === undefined) {
      return undefined;
    }
    reservedToolItems.add(chosen);
  }
  return reservedToolItems;
};

const hasReachablePourableVesselForLiquid = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: JointWitnessState,
  liquid: string,
): boolean => {
  const usablePourable = (vId: string): boolean => {
    if (!state.items.has(vId)) {
      return false;
    }
    return (
      index.registry.items.get(vId)?.vessel?.pour !== undefined && toolCanBeUsableInClosure(index, world, state, vId)
    );
  };
  return (
    (index.fillableVesselsByLiquid.get(liquid) ?? []).some(usablePourable) ||
    index.anyFillableVessels.some(usablePourable)
  );
};

const directSealedFilledCountForItem = (world: WorldSources, itemId: string): number => {
  let total = 0;
  for (const entry of world.directSealedFilledVessels.get(itemId) ?? []) {
    if (entry.count === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    if (entry.count > 0 && entry.volumeMicrolitres > 0) {
      total += entry.count;
    }
  }
  return total;
};

const directBrokenFilledCountForItem = (world: WorldSources, itemId: string): number => {
  let total = 0;
  for (const entry of world.directBrokenFilledVessels.get(itemId) ?? []) {
    if (entry.count === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    if (entry.count > 0 && entry.volumeMicrolitres > 0) {
      total += entry.count;
    }
  }
  return total;
};

const directSealedLiquidVolume = (world: WorldSources, liquid: string): number => {
  let total = 0;
  for (const entries of world.directSealedFilledVessels.values()) {
    for (const entry of entries) {
      if (entry.liquid !== liquid || entry.count <= 0 || entry.volumeMicrolitres <= 0) {
        continue;
      }
      if (entry.count === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
      total = Math.min(MAX_LIQUID_MICROLITRES, total + entry.count * entry.volumeMicrolitres);
    }
  }
  return total;
};

const directServiceableVesselCount = (params: {
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly itemId: string;
  readonly itemSpend?: ReadonlyMap<string, number> | undefined;
}): number => {
  const { world, state, itemId, itemSpend } = params;
  if (isDirectReplenishingServiceableEmptyVessel(world, state, itemId)) {
    return Number.POSITIVE_INFINITY;
  }
  if (world.replenishingFilledPourableVessels.has(itemId) || isDirectReplenishingItem(world, state, itemId)) {
    return Math.max(0, (world.directServiceableEmptyVesselCounts.get(itemId) ?? 0) - (itemSpend?.get(itemId) ?? 0));
  }
  const total = world.directFiniteItemCaps.get(itemId) ?? 0;
  return usableToolCopiesAfterParts({
    total,
    damagedBins: world.directDamagedItemBins.get(itemId),
    explicitPristine: world.directPristineItemCaps.get(itemId),
    reservedTotal: itemSpend?.get(itemId) ?? 0,
  });
};

const hasDirectServiceablePourableVessel = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly liquid: string;
  readonly itemSpend?: ReadonlyMap<string, number> | undefined;
}): boolean => {
  const { index, world, state, liquid, itemSpend } = params;
  const compatible = [...(index.fillableVesselsByLiquid.get(liquid) ?? []), ...index.anyFillableVessels];
  for (const vId of compatible) {
    if (index.registry.items.get(vId)?.vessel?.pour === undefined) {
      continue;
    }
    if (isDirectReplenishingServiceableEmptyVessel(world, state, vId)) {
      return true;
    }
    if ((world.directServiceableEmptyVesselCounts.get(vId) ?? 0) - (itemSpend?.get(vId) ?? 0) >= 1) {
      return true;
    }
  }
  return hasUnoccupiedPourableVesselForLiquid({
    index,
    liquid,
    currentPourableLiquids: world.directFinitePourableLiquidVolumeMicrolitres,
    pourableVesselCount: (vId) =>
      index.registry.items.get(vId)?.vessel?.pour === undefined
        ? 0
        : directServiceableVesselCount({ world, state, itemId: vId, itemSpend }),
  }).ok;
};

const hasTrivialDirectWitness = (
  index: StaticReachabilityIndex,
  recipe: RecipeDef,
  state: JointWitnessState,
  preserveSoleItems?: ReadonlySet<string>,
): boolean => {
  if (typeof recipe.workstation === 'string' || Object.keys(recipe.qualities).length > 0) {
    return false;
  }
  if (recipe.components.length === 0) {
    return true;
  }
  return (
    recipe.components.length === 1 &&
    recipe.components[0]!.some(
      (alt) =>
        'item' in alt &&
        alt.count === 1 &&
        index.registry.items.get(alt.item)?.vessel === undefined &&
        state.witnessedItems.has(alt.item) &&
        !preserveSoleItems?.has(alt.item),
    )
  );
};

const collectRecipeComponentItems = (recipe: RecipeDef): Set<string> => {
  const componentItems = new Set<string>();
  for (const group of recipe.components) {
    for (const alt of group) {
      if ('item' in alt) {
        componentItems.add(alt.item);
      }
    }
  }
  return componentItems;
};

const hasUsableReservedDirectCopy = (params: {
  readonly world: WorldSources;
  readonly itemId: string;
  readonly total: number;
  readonly reservedTotal: number;
}): boolean =>
  usableToolCopiesAfterParts({
    total: params.total,
    damagedBins: params.world.directDamagedItemBins.get(params.itemId),
    explicitPristine: params.world.directPristineItemCaps.get(params.itemId),
    reservedTotal: params.reservedTotal,
  }) >= 1;

const tryPayReplenishingDirectVesselAlt = (params: {
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly alt: { readonly item: string; readonly count: number };
  readonly spent: number;
  readonly itemSpend: Map<string, number>;
  readonly reservedToolItems: ReadonlySet<string>;
}): boolean => {
  const { world, state, alt, spent, itemSpend, reservedToolItems } = params;
  if (!isDirectReplenishingEmptyVessel(world, state, alt.item)) {
    return false;
  }
  if (
    reservedToolItems.has(alt.item) &&
    !isDirectReplenishingPristineItem(world, state, alt.item) &&
    !hasUsableReservedDirectCopy({
      world,
      itemId: alt.item,
      total: Number.POSITIVE_INFINITY,
      reservedTotal: spent + alt.count,
    })
  ) {
    return false;
  }
  itemSpend.set(alt.item, spent + alt.count);
  return true;
};

const tryPayFiniteEmptyFromReplenishingVesselAlt = (params: {
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly alt: { readonly item: string; readonly count: number };
  readonly spent: number;
  readonly itemSpend: Map<string, number>;
  readonly reservedToolItems: ReadonlySet<string>;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { world, state, alt, spent, itemSpend, reservedToolItems, preserveSoleItems } = params;
  const emptyCap = world.directEmptyVesselCounts.get(alt.item) ?? 0;
  const keep = preserveSoleItems?.has(alt.item) ? 1 : 0;
  if (emptyCap < spent + alt.count + (reservedToolItems.has(alt.item) ? 0 : keep)) {
    return false;
  }
  if (
    reservedToolItems.has(alt.item) &&
    !isDirectReplenishingPristineItem(world, state, alt.item) &&
    !hasUsableReservedDirectCopy({
      world,
      itemId: alt.item,
      total: Number.POSITIVE_INFINITY,
      reservedTotal: spent + alt.count,
    })
  ) {
    return false;
  }
  itemSpend.set(alt.item, spent + alt.count);
  return true;
};

const tryPayDirectVesselItemAlt = (params: {
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly vessel: NonNullable<ItemDef['vessel']>;
  readonly alt: { readonly item: string; readonly count: number };
  readonly spent: number;
  readonly itemSpend: Map<string, number>;
  readonly reservedToolItems: ReadonlySet<string>;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { world, state, vessel, alt, spent, itemSpend, reservedToolItems, preserveSoleItems } = params;
  if (isDirectReplenishingEmptyVessel(world, state, alt.item)) {
    return tryPayReplenishingDirectVesselAlt({ world, state, alt, spent, itemSpend, reservedToolItems });
  }
  if (isDirectReplenishingItem(world, state, alt.item)) {
    return tryPayFiniteEmptyFromReplenishingVesselAlt({
      world,
      state,
      alt,
      spent,
      itemSpend,
      reservedToolItems,
      preserveSoleItems,
    });
  }
  const total = world.directFiniteItemCaps.get(alt.item) ?? 0;
  const brokenFilled = directBrokenFilledCountForItem(world, alt.item);
  const sealedFilled = vessel.pour === undefined ? directSealedFilledCountForItem(world, alt.item) : 0;
  const occupied =
    brokenFilled === Number.POSITIVE_INFINITY || sealedFilled === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : brokenFilled + sealedFilled;
  const solidCap = Math.max(0, total - occupied);
  const keep = preserveSoleItems?.has(alt.item) ? 1 : 0;
  if (solidCap < spent + alt.count + (reservedToolItems.has(alt.item) ? 0 : keep)) {
    return false;
  }
  if (
    reservedToolItems.has(alt.item) &&
    !hasUsableReservedDirectCopy({ world, itemId: alt.item, total, reservedTotal: spent + alt.count })
  ) {
    return false;
  }
  itemSpend.set(alt.item, spent + alt.count);
  return true;
};

const tryPayDirectItemAlt = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly alt: { readonly item: string; readonly count: number };
  readonly itemSpend: Map<string, number>;
  readonly reservedToolItems: ReadonlySet<string>;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { index, world, state, alt, itemSpend, reservedToolItems, preserveSoleItems } = params;
  if (!state.items.has(alt.item)) {
    return false;
  }
  const vessel = index.registry.items.get(alt.item)?.vessel;
  const spent = itemSpend.get(alt.item) ?? 0;
  if (vessel !== undefined) {
    return tryPayDirectVesselItemAlt({
      world,
      state,
      vessel,
      alt,
      spent,
      itemSpend,
      reservedToolItems,
      preserveSoleItems,
    });
  }
  if (reservedToolItems.has(alt.item)) {
    if (isDirectReplenishingPristineItem(world, state, alt.item)) {
      return true;
    }
    const total = isDirectReplenishingItem(world, state, alt.item)
      ? Number.POSITIVE_INFINITY
      : (world.directFiniteItemCaps.get(alt.item) ?? 0);
    if (!hasUsableReservedDirectCopy({ world, itemId: alt.item, total, reservedTotal: spent + alt.count })) {
      return false;
    }
    itemSpend.set(alt.item, spent + alt.count);
    return true;
  }
  if (isDirectReplenishingItem(world, state, alt.item)) {
    return true;
  }
  const keep = preserveSoleItems?.has(alt.item) ? 1 : 0;
  if ((world.directFiniteItemCaps.get(alt.item) ?? 0) < spent + alt.count + keep) {
    return false;
  }
  itemSpend.set(alt.item, spent + alt.count);
  return true;
};

const tryPayDirectLiquidAlt = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly alt: { readonly liquid: string; readonly volumeMicrolitres: number };
  readonly liquidSpend: Map<string, number>;
}): boolean => {
  const { index, world, state, alt, liquidSpend } = params;
  if (!state.filledLiquids.has(alt.liquid)) {
    return false;
  }
  if (state.replenishing.pourableLiquids.has(alt.liquid)) {
    return true;
  }
  const pourable = world.directPourableLiquidVolumeMicrolitres.get(alt.liquid) ?? 0;
  const sealed = directSealedLiquidVolume(world, alt.liquid);
  const tankRaw = world.directVehicleTankLiquidVolumeMicrolitres.get(alt.liquid) ?? 0;
  const tank =
    tankRaw > 0 && hasDirectServiceablePourableVessel({ index, world, state, liquid: alt.liquid }) ? tankRaw : 0;
  const avail =
    pourable === Number.POSITIVE_INFINITY || sealed === Number.POSITIVE_INFINITY || tank === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : pourable + sealed + tank;
  if (avail === Number.POSITIVE_INFINITY) {
    return true;
  }
  const needed = (liquidSpend.get(alt.liquid) ?? 0) + alt.volumeMicrolitres;
  if (avail >= needed - EPSILON) {
    liquidSpend.set(alt.liquid, needed);
    return true;
  }
  return false;
};

const tryPayDirectComponentGroup = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly group: RecipeDef['components'][number];
  readonly itemSpend: Map<string, number>;
  readonly liquidSpend: Map<string, number>;
  readonly reservedToolItems: ReadonlySet<string>;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { index, world, state, group, itemSpend, liquidSpend, reservedToolItems, preserveSoleItems } = params;
  for (const alt of group) {
    const paid =
      'item' in alt
        ? tryPayDirectItemAlt({ index, world, state, alt, itemSpend, reservedToolItems, preserveSoleItems })
        : tryPayDirectLiquidAlt({ index, world, state, alt, liquidSpend });
    if (paid) {
      return true;
    }
  }
  return false;
};

interface DirectBlowWearSpec {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly itemSpend: ReadonlyMap<string, number>;
  readonly resistance: Readonly<Record<string, number>>;
  readonly minimumStrength: number;
  readonly durability: number;
  readonly repairFloor: number;
  readonly includeCut: boolean;
}

const hasDirectSurvivingItem = (
  world: WorldSources,
  state: JointWitnessState,
  itemSpend: ReadonlyMap<string, number>,
  itemId: string,
): boolean =>
  isDirectReplenishingItem(world, state, itemId) ||
  (world.directFiniteItemCaps.get(itemId) ?? 0) >= (itemSpend.get(itemId) ?? 0) + 1;

const hasDirectActorBashWear = (spec: DirectBlowWearSpec): boolean => {
  const { index, world, resistance, minimumStrength, durability, repairFloor } = spec;
  const { registry } = index;
  for (const actorId of world.replenishingActors) {
    const actor = readActorSummary(index, actorId);
    const body = actor?.canBashObstacle ? registry.meleeClasses.get(actor.bashStrike!)?.body : undefined;
    if (
      body &&
      bestValidBlowDamage({
        blow: { strength: body.impulse, kind: body.damageKind as DamageKind },
        maxChargeMultiplier: 1,
        resistance,
        minimumStrength,
        durability,
        repairFloor,
      })
    ) {
      return true;
    }
  }
  return false;
};

const hasDirectMeleeOrCutBlowWear = (spec: DirectBlowWearSpec): boolean => {
  const { index, world, state, itemSpend, resistance, minimumStrength, durability, repairFloor, includeCut } = spec;
  const { registry } = index;
  for (const entry of index.meleeBlowItems) {
    const zeroCost = entry.zeroWear || isDirectReplenishingItem(world, state, entry.item);
    if (
      zeroCost &&
      hasDirectSurvivingItem(world, state, itemSpend, entry.item) &&
      bestValidBlowDamage({
        blow: { strength: entry.impulse, kind: entry.damageKind as DamageKind },
        maxChargeMultiplier: entry.maxChargeMultiplier,
        resistance,
        minimumStrength,
        durability,
        repairFloor,
      })
    ) {
      return true;
    }
  }
  if (!includeCut) {
    return false;
  }
  for (const entry of index.cutToolBlowItems) {
    const def = registry.items.get(entry.item);
    if (
      def &&
      cutToolStrikeFuel(registry, def) <= 0 &&
      hasDirectSurvivingItem(world, state, itemSpend, entry.item) &&
      bestValidBlowDamage({
        blow: { strength: entry.strength, kind: entry.damageKind as DamageKind },
        maxChargeMultiplier: 1,
        resistance,
        minimumStrength,
        durability,
        repairFloor,
      })
    ) {
      return true;
    }
  }
  return false;
};

const hasDirectRepairBlowWear = (spec: DirectBlowWearSpec): boolean =>
  hasDirectActorBashWear(spec) || hasDirectMeleeOrCutBlowWear(spec);

const hasDirectAttachmentShotWear = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly itemSpend: ReadonlyMap<string, number>;
  readonly targetId: string;
}): boolean => {
  const { index, world, state, itemSpend, targetId } = params;
  for (const gun of index.firearmsAcceptingAttachment.get(targetId) ?? []) {
    const cal = hasDirectSurvivingItem(world, state, itemSpend, gun) ? index.firearmCalibre.get(gun) : undefined;
    if (
      cal !== undefined &&
      (index.ammoByCalibre.get(cal) ?? []).some((a) => isDirectReplenishingItem(world, state, a))
    ) {
      return true;
    }
  }
  return false;
};

const hasDirectWearableActorWear = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  def: ItemDef,
  ceiling: number,
): boolean => {
  for (const actorId of world.replenishingActors) {
    const actor = readActorSummary(index, actorId);
    if (actor && wearableConditionAfterActor({ index, actor, def, ceiling }) !== undefined) {
      return true;
    }
  }
  return false;
};

const hasDirectRepairItemWear = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly itemSpend: ReadonlyMap<string, number>;
  readonly targetId: string;
  readonly ceiling: number;
}): boolean => {
  const { index, world, state, itemSpend, targetId, ceiling } = params;
  const { registry } = index;
  if (
    (world.directDamagedItemBins.get(targetId) ?? []).some(
      (b) => b.count > 0 && (b.minRepairCondition ?? b.condition) < ceiling - EPSILON,
    )
  ) {
    return true;
  }
  const def = registry.items.get(targetId);
  if (!def) {
    return false;
  }
  if (
    (world.directActorTypes.size > 0 || world.hasSolidWorld) &&
    conditionStepWearValid(def.weapon?.melee.wearPerHit ?? 0, ceiling)
  ) {
    return true;
  }
  const wearPerShot = def.firearmAttachmentEffects?.wearPerShot ?? 0;
  if (
    conditionStepWearValid(wearPerShot, ceiling) &&
    hasDirectAttachmentShotWear({ index, world, state, itemSpend, targetId })
  ) {
    return true;
  }
  return (def.wearable?.wearPerDamage ?? 0) > 0 && hasDirectWearableActorWear(index, world, def, ceiling);
};

const hasDirectRepairEntityOrBlockWear = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly itemSpend: ReadonlyMap<string, number>;
  readonly repair: NonNullable<RecipeDef['repair']>;
  readonly ceiling: number;
}): boolean => {
  const { index, world, state, itemSpend, repair, ceiling } = params;
  const { registry } = index;
  if (repair.entity !== undefined) {
    const def = registry.furniture.get(repair.entity);
    const mat = def ? registry.furnitureMaterials.get(def.material) : undefined;
    if (!(def && mat && def.breach.durability > 0)) {
      return false;
    }
    const dur = def.breach.durability;
    const floor = damageAtCondition(ceiling, dur);
    if (
      (world.directDamagedFurnitureBins.get(repair.entity) ?? []).some(
        (b) => b.count > 0 && b.wear * dur > floor + EPSILON && b.wear * dur < dur - EPSILON,
      )
    ) {
      return true;
    }
    return hasDirectRepairBlowWear({
      index,
      world,
      state,
      itemSpend,
      resistance: mat.resistance,
      minimumStrength: def.breach.minimumStrength,
      durability: dur,
      repairFloor: floor,
      includeCut: false,
    });
  }
  if (repair.block !== undefined) {
    const blk = registry.blocks[registry.blockIds.get(repair.block) ?? -1];
    const mat = blk?.solid ? registry.blockMaterials.get(blk.material) : undefined;
    return Boolean(
      mat?.breakable &&
        mat.durability > 0 &&
        hasDirectRepairBlowWear({
          index,
          world,
          state,
          itemSpend,
          resistance: mat.resistance,
          minimumStrength: mat.minimumStrength,
          durability: mat.durability,
          repairFloor: damageAtCondition(ceiling, mat.durability),
          includeCut: true,
        }),
    );
  }
  return false;
};

const reserveDirectRepairTarget = (params: {
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly recipe: RecipeDef;
  readonly itemSpend: Map<string, number>;
  readonly reservedToolItems: ReadonlySet<string>;
}): { readonly ok: boolean; readonly targetItem: string | undefined } => {
  const { world, state, recipe, itemSpend, reservedToolItems } = params;
  const { repair } = recipe;
  if (!repair) {
    return { ok: false, targetItem: undefined };
  }
  if (repair.entity !== undefined) {
    return { ok: (world.directPlacedFurnitureCounts.get(repair.entity) ?? 0) >= 1, targetItem: undefined };
  }
  if (repair.block !== undefined) {
    return { ok: world.directPlacedBlocks.has(repair.block), targetItem: undefined };
  }
  if (!('item' in recipe.result)) {
    return { ok: false, targetItem: undefined };
  }
  const targetItem = recipe.result.item;
  if (!hasDirectSurvivingItem(world, state, itemSpend, targetItem)) {
    return { ok: false, targetItem: undefined };
  }
  if (
    reservedToolItems.has(targetItem) &&
    !isDirectReplenishingPristineItem(world, state, targetItem) &&
    usableToolCopiesAfterParts({
      total: isDirectReplenishingItem(world, state, targetItem)
        ? Number.POSITIVE_INFINITY
        : (world.directFiniteItemCaps.get(targetItem) ?? 0),
      damagedBins: world.directDamagedItemBins.get(targetItem),
      explicitPristine: world.directPristineItemCaps.get(targetItem),
      reservedTotal: 1,
    }) < 1
  ) {
    return { ok: false, targetItem: undefined };
  }
  if (!isDirectReplenishingItem(world, state, targetItem)) {
    itemSpend.set(targetItem, 1);
  }
  return { ok: true, targetItem };
};

const directPourableRemainsCovered = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly itemSpend: ReadonlyMap<string, number>;
}): boolean => {
  const { index, world, state, itemSpend } = params;
  const hasInfPourableForLiquid = (vId: string, liq: string): boolean => {
    const vessel = index.registry.items.get(vId)?.vessel;
    if (vessel?.pour === undefined) {
      return false;
    }
    if (isDirectReplenishingServiceableEmptyVessel(world, state, vId)) {
      return true;
    }
    if ((world.replenishingFilledPourableVessels.get(vId) ?? []).some((e) => e.liquid === liq)) {
      return true;
    }
    return Boolean(
      isDirectReplenishingPristineItem(world, state, vId) &&
        vessel.initialContents.kind === 'filled' &&
        vessel.initialContents.liquid === liq &&
        vessel.initialContents.volumeMicrolitres > EPSILON,
    );
  };
  for (const [liq, vol] of world.directPourableLiquidVolumeMicrolitres) {
    if (vol !== Number.POSITIVE_INFINITY) {
      continue;
    }
    const covered =
      (index.fillableVesselsByLiquid.get(liq) ?? []).some((vId) => hasInfPourableForLiquid(vId, liq)) ||
      index.anyFillableVessels.some((vId) => hasInfPourableForLiquid(vId, liq));
    if (!covered) {
      return false;
    }
  }
  const directPourableNeeds = new Map<string, number>();
  for (const [liq, vol] of world.directFinitePourableLiquidVolumeMicrolitres) {
    if (vol > EPSILON) {
      directPourableNeeds.set(liq, vol);
    }
  }
  if (directPourableNeeds.size === 0) {
    return true;
  }
  return unconsumedVesselCapacityCoversLiquids({
    index,
    liquidSpend: directPourableNeeds,
    vesselCountAfterSpend: (vId) =>
      index.registry.items.get(vId)?.vessel?.pour === undefined
        ? 0
        : directServiceableVesselCount({ world, state, itemId: vId, itemSpend }),
  }).ok;
};

const directAvailableLiquidVolume = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly liquid: string;
  readonly itemSpend: ReadonlyMap<string, number>;
}): { readonly totalAvail: number; readonly sealed: number } => {
  const { index, world, state, liquid, itemSpend } = params;
  const pourable = world.directPourableLiquidVolumeMicrolitres.get(liquid) ?? 0;
  const sealed = directSealedLiquidVolume(world, liquid);
  const tankRaw = world.directVehicleTankLiquidVolumeMicrolitres.get(liquid) ?? 0;
  const tank =
    tankRaw > 0 && hasDirectServiceablePourableVessel({ index, world, state, liquid, itemSpend }) ? tankRaw : 0;
  const totalAvail =
    pourable === Number.POSITIVE_INFINITY || sealed === Number.POSITIVE_INFINITY || tank === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : pourable + sealed + tank;
  return { totalAvail, sealed };
};

const collectDirectRemainingLiquidNeeds = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly itemSpend: ReadonlyMap<string, number>;
  readonly liquidSpend: ReadonlyMap<string, number>;
}): { readonly remNeed: Map<string, number>; readonly anyTankDraw: boolean } | undefined => {
  const { index, world, state, itemSpend, liquidSpend } = params;
  const remNeed = new Map<string, number>();
  let anyTankDraw = false;
  for (const [liq, need] of liquidSpend) {
    if (need <= EPSILON || state.replenishing.pourableLiquids.has(liq)) {
      continue;
    }
    const { totalAvail, sealed } = directAvailableLiquidVolume({ index, world, state, liquid: liq, itemSpend });
    if (totalAvail + EPSILON < need) {
      return undefined;
    }
    const rem = sealed === Number.POSITIVE_INFINITY ? 0 : Math.max(0, need - sealed);
    if (rem > EPSILON) {
      remNeed.set(liq, rem);
      const pourable = world.directPourableLiquidVolumeMicrolitres.get(liq) ?? 0;
      if (rem > pourable + EPSILON) {
        anyTankDraw = true;
      }
    }
  }
  return { remNeed, anyTankDraw };
};

const directLooseNonSealedVesselCount = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly itemId: string;
  readonly itemSpend: ReadonlyMap<string, number>;
}): number => {
  const { index, world, state, itemId, itemSpend } = params;
  const usable = directServiceableVesselCount({ world, state, itemId, itemSpend });
  if (usable === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  const def = index.registry.items.get(itemId);
  const sealed = def?.vessel?.pour === undefined ? directSealedFilledCountForItem(world, itemId) : 0;
  return sealed === Number.POSITIVE_INFINITY ? 0 : Math.max(0, usable - sealed);
};

const buildDirectJointLiquidDemand = (
  world: WorldSources,
  remNeed: ReadonlyMap<string, number>,
  anyTankDraw: boolean,
): Map<string, number> | undefined => {
  const jointDemand = new Map<string, number>();
  if (anyTankDraw) {
    for (const [other, vol] of world.directFinitePourableLiquidVolumeMicrolitres) {
      if (vol > EPSILON) {
        jointDemand.set(other, vol);
      }
    }
  }
  for (const [liq, rem] of remNeed) {
    if (rem > (jointDemand.get(liq) ?? 0)) {
      jointDemand.set(liq, rem);
    }
  }
  return jointDemand;
};

const directPostSpendSatisfiesVesselConservation = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly itemSpend: ReadonlyMap<string, number>;
  readonly liquidSpend: ReadonlyMap<string, number>;
}): boolean => {
  const { index, world, state, itemSpend, liquidSpend } = params;
  const spentPourableVessel = [...itemSpend.entries()].some(
    ([itemId, count]) => count > 0 && index.registry.items.get(itemId)?.vessel?.pour !== undefined,
  );
  if (
    spentPourableVessel &&
    world.directPourableLiquidVolumeMicrolitres.size > 0 &&
    !directPourableRemainsCovered({ index, world, state, itemSpend })
  ) {
    return false;
  }
  if (liquidSpend.size === 0) {
    return true;
  }
  const parsed = collectDirectRemainingLiquidNeeds({ index, world, state, itemSpend, liquidSpend });
  if (parsed === undefined) {
    return false;
  }
  if (parsed.remNeed.size === 0) {
    return true;
  }
  const jointDemand = buildDirectJointLiquidDemand(world, parsed.remNeed, parsed.anyTankDraw);
  if (jointDemand === undefined) {
    return false;
  }
  return unconsumedVesselCapacityCoversLiquids({
    index,
    liquidSpend: jointDemand,
    vesselCountAfterSpend: (vId) => directLooseNonSealedVesselCount({ index, world, state, itemId: vId, itemSpend }),
  }).ok;
};

const hasDirectRepairTargetAndWear = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: JointWitnessState;
  readonly recipe: RecipeDef;
  readonly itemSpend: Map<string, number>;
  readonly liquidSpend: Map<string, number>;
  readonly reservedToolItems: ReadonlySet<string>;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { index, world, state, recipe, itemSpend, liquidSpend, reservedToolItems, preserveSoleItems } = params;
  const target = reserveDirectRepairTarget({ world, state, recipe, itemSpend, reservedToolItems });
  if (!target.ok) {
    return false;
  }
  for (const group of recipe.components) {
    if (
      !tryPayDirectComponentGroup({
        index,
        world,
        state,
        group,
        itemSpend,
        liquidSpend,
        reservedToolItems,
        preserveSoleItems,
      })
    ) {
      return false;
    }
  }
  if (!directPostSpendSatisfiesVesselConservation({ index, world, state, itemSpend, liquidSpend })) {
    return false;
  }
  const ceiling = safeRepairCeiling(index, recipe);
  return target.targetItem === undefined
    ? hasDirectRepairEntityOrBlockWear({ index, world, state, itemSpend, repair: recipe.repair!, ceiling })
    : hasDirectRepairItemWear({ index, world, state, itemSpend, targetId: target.targetItem, ceiling });
};

/**
 * Sound direct non-exclusive recipe witness fast path: checks unconditional knowledge and skill-floor
 * requirements, then walks recipe components, unpowered or unconditionally self-sustaining workstations,
 * surviving tool and sole-preservation reserves, solid-vessel eligibility and liquid conservation, and
 * (for repair recipes) a direct target and wear path. Everything else falls through to the exact
 * constructive witness solver.
 */
const hasDirectRecipeWitness = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipe: RecipeDef;
  readonly state: JointWitnessState;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
  readonly requiredWorkstationFurnitureId?: string | undefined;
}): boolean => {
  const { index, world, recipe, state, preserveSoleItems, requiredWorkstationFurnitureId } = params;
  if (
    !(
      state.unconditionalNonSkillKnowledge.has(recipe.id) ||
      skillUnlockMetAt(index.registry, recipe, state.repeatableFloor)
    )
  ) {
    return false;
  }
  if (!skillsReady(index.registry, recipe.skills, state.repeatableFloor)) {
    return false;
  }
  const repair = isRepairRecipe(recipe);
  if (
    !repair &&
    requiredWorkstationFurnitureId === undefined &&
    hasTrivialDirectWitness(index, recipe, state, preserveSoleItems)
  ) {
    return true;
  }
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  if (
    station !== undefined &&
    !hasDirectUnpoweredOrInfiniteWorkstation({
      index,
      world,
      state,
      stationId: station,
      requiredFurnitureId: requiredWorkstationFurnitureId,
    })
  ) {
    return false;
  }
  const componentItems = collectRecipeComponentItems(recipe);
  const reservedToolItems = collectDirectReservedQualityTools({ index, world, state, recipe, componentItems });
  if (!reservedToolItems) {
    return false;
  }
  const itemSpend = new Map<string, number>();
  const liquidSpend = new Map<string, number>();
  if (repair) {
    return hasDirectRepairTargetAndWear({
      index,
      world,
      state,
      recipe,
      itemSpend,
      liquidSpend,
      reservedToolItems,
      preserveSoleItems,
    });
  }
  for (const group of recipe.components) {
    if (
      !tryPayDirectComponentGroup({
        index,
        world,
        state,
        group,
        itemSpend,
        liquidSpend,
        reservedToolItems,
        preserveSoleItems,
      })
    ) {
      return false;
    }
  }
  return directPostSpendSatisfiesVesselConservation({ index, world, state, itemSpend, liquidSpend });
};

const canExecuteRecipeOptimistic = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipe: RecipeDef;
  readonly state: ClosureState;
  readonly tools: boolean;
}): boolean => {
  const { index, world, recipe, state, tools } = params;
  const { registry } = index;
  if (!state.knowledge.has(recipe.id)) {
    return false;
  }
  if (!skillsReady(registry, recipe.skills, state.skills)) {
    return false;
  }
  if (!inputsReady(recipe, state.items, state.filledLiquids)) {
    return false;
  }
  if (
    isRepairRecipe(recipe) &&
    repairExecutabilityIssue({
      index,
      world,
      state,
      replenishingItems: state.replenishing.items,
      replenishingFactoryFullCells: state.replenishing.factoryFullCells,
      recipe,
    }) !== undefined
  ) {
    return false;
  }
  if (!tools) {
    return true;
  }
  if (!heatAvailable(0)) {
    return false;
  }
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  if (station !== undefined && !state.workstations.has(station)) {
    return false;
  }
  const durationGameSeconds = recipeWorkDurationSeconds(
    registry,
    recipe,
    state.skills,
    station === undefined ? 0 : (state.workstationBonuses.get(station) ?? 0),
  );
  const fuelIssues = craftFuelIssues({
    registry,
    index,
    recipe,
    durationGameSeconds,
    reachableItems: state.items,
    maxConsumableFill: state.maxConsumableFill,
    operationalWorkstationQualities: state.workstationQualities,
    isToolUsable: (itemId) => toolCanBeUsableInClosure(index, world, state, itemId),
  });
  if (fuelIssues.length > 0) {
    return false;
  }
  return station === undefined || hasMachineEnergyCover(index, state, station, durationGameSeconds);
};

interface DerivationCtx {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly tools: boolean;
  readonly allowBooks: boolean;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}

const collectYieldToolLevels = (
  state: ClosureState,
  yields: readonly { readonly toolModifier?: { readonly quality: string } | undefined }[],
  tools: boolean,
): Record<string, number> => {
  const toolLevels: Record<string, number> = {};
  for (const row of yields) {
    if (row.toolModifier) {
      toolLevels[row.toolModifier.quality] = tools
        ? handheldLevelForModifier(state, row.toolModifier.quality)
        : MAX_TOOL_QUALITY_LEVEL;
    }
  }
  return toolLevels;
};

const eligibleEmbeddedRecoveryOps = (
  ctx: DerivationCtx,
  def: ItemDef,
  excludeItem: string | undefined,
): ('disassembly' | 'salvage')[] => {
  const ops: ('disassembly' | 'salvage')[] = [];
  if (
    def.disassembly?.liquidRecovery &&
    (!ctx.tools ||
      recoveryQualitiesMet(ctx.state, def.disassembly.qualities, excludeItem ? { item: excludeItem } : undefined))
  ) {
    ops.push('disassembly');
  }
  if (def.salvageLiquidRecovery) {
    ops.push('salvage');
  }
  return ops;
};

const embeddedRecoverySkillLevel = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  def: ItemDef,
  op: 'disassembly' | 'salvage',
): number => {
  const role = op === 'disassembly' ? def.disassembly?.skill : def.salvageLiquidRecovery?.skill;
  return role !== undefined && claimed(index.registry.skills, role)
    ? (state.skills.get(role) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
};

const maxReachableSinglePourableCapacity = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  liquid: string,
): number => {
  let maxCap = 0;
  const check = (vId: string) => {
    if (!state.items.has(vId)) {
      return;
    }
    const vessel = index.registry.items.get(vId)?.vessel;
    if (vessel?.pour !== undefined && toolCanBeUsableInClosure(index, world, state, vId)) {
      maxCap = Math.max(maxCap, vessel.capacityMicrolitres);
    }
  };
  for (const vId of index.fillableVesselsByLiquid.get(liquid) ?? []) {
    check(vId);
  }
  for (const vId of index.anyFillableVessels) {
    check(vId);
  }
  return maxCap;
};

const recordEmbeddedDonorOutput = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly donorCount: number;
  readonly out: { readonly liquid: string; readonly volumeMicrolitres: number };
  readonly anyFillableLiquids: Set<string>;
  readonly pourableByLiquid: Map<string, number>;
}): void => {
  const { index, world, state, donorCount, out, anyFillableLiquids, pourableByLiquid } = params;
  if (out.volumeMicrolitres <= 0 || !hasFillableVesselForLiquid(index, state.items, out.liquid)) {
    return;
  }
  anyFillableLiquids.add(out.liquid);
  const singleCap = maxReachableSinglePourableCapacity(index, world, state, out.liquid);
  if (singleCap <= EPSILON) {
    return;
  }
  const perDonor = Math.min(out.volumeMicrolitres, singleCap);
  const scaled =
    donorCount === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Math.min(MAX_LIQUID_MICROLITRES, perDonor * donorCount);
  pourableByLiquid.set(out.liquid, Math.max(pourableByLiquid.get(out.liquid) ?? 0, scaled));
};

const bestEmbeddedDonorLiquids = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly donor: EmbeddedCraftedDonor;
  readonly ops: readonly ('disassembly' | 'salvage')[];
  readonly toolLevel: (quality: string) => number;
}): { readonly pourableByLiquid: Map<string, number>; readonly anyFillableLiquids: Set<string> } => {
  const { index, world, state, itemId, def, donor, ops, toolLevel } = params;
  // `def.light.burnTimeGameHours` is already stored in game seconds (see `lights.ts`).
  const burnTimeGameSeconds = def.light?.burnTimeGameHours;
  const syntheticItem = {
    uid: 0,
    type: itemId,
    count: 1,
    condition: 1,
    craftedLiquids: donor.liquids.map((row) => ({
      liquid: row.liquid,
      volumeMicrolitres: row.volumeMicrolitres,
    })),
    ...(burnTimeGameSeconds === undefined || donor.burnShare >= 1
      ? {}
      : { burnRemainingGameSeconds: burnTimeGameSeconds * donor.burnShare }),
  };
  const pourableByLiquid = new Map<string, number>();
  const anyFillableLiquids = new Set<string>();
  for (const op of ops) {
    const skillLevel = embeddedRecoverySkillLevel(index, state, def, op);
    for (const out of disassemblyLiquidOutputs(index.registry, syntheticItem, skillLevel, {
      toolLevel,
      operation: op,
    })) {
      recordEmbeddedDonorOutput({
        index,
        world,
        state,
        donorCount: donor.count,
        out,
        anyFillableLiquids,
        pourableByLiquid,
      });
    }
  }
  return { pourableByLiquid, anyFillableLiquids };
};

const applySingleEmbeddedDonorLiquid = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly liquid: string;
  readonly vol: number;
  readonly sourceKey: string;
  readonly exclusiveChoices?: readonly ExclusiveTag[] | undefined;
}): boolean => {
  const { index, state, worklist, liquid, vol, sourceKey, exclusiveChoices } = params;
  if (vol > EPSILON) {
    return setLiquidContribution({
      index,
      state,
      worklist,
      liquid,
      sourceKey,
      volumeMicrolitres: vol,
      exclusiveChoices,
    });
  }
  if (state.filledLiquids.has(liquid)) {
    return false;
  }
  state.filledLiquids.add(liquid);
  enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
  worklist.skillsDirty = true;
  return true;
};

const hasDirectEmptyNonPourableReceiver = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly donorItemId: string;
  readonly liquid: string;
}): boolean => {
  const { index, world, state, donorItemId, liquid } = params;
  const compatible = [...(index.fillableVesselsByLiquid.get(liquid) ?? []), ...index.anyFillableVessels];
  for (const vId of compatible) {
    const vessel = index.registry.items.get(vId)?.vessel;
    if (!vessel || vessel.pour !== undefined || vessel.capacityMicrolitres <= EPSILON) {
      continue;
    }
    if (isDirectReplenishingServiceableEmptyVessel(world, state, vId)) {
      return true;
    }
    const reserve = vId === donorItemId ? 1 : 0;
    if ((world.directServiceableEmptyVesselCounts.get(vId) ?? 0) - reserve >= 1) {
      return true;
    }
  }
  return false;
};

const hasDirectPartialSealedReceiver = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly donorItemId: string;
  readonly liquid: string;
}): boolean => {
  const { index, world, donorItemId, liquid } = params;
  for (const [vId, entries] of world.directSealedFilledVessels) {
    const cap = index.registry.items.get(vId)?.vessel?.capacityMicrolitres ?? 0;
    if (cap <= EPSILON) {
      continue;
    }
    const minCount = vId === donorItemId ? 2 : 1;
    if (entries.some((e) => e.liquid === liquid && e.count >= minCount && e.volumeMicrolitres < cap - EPSILON)) {
      return true;
    }
  }
  return false;
};

const hasDirectEmbeddedLiquidReceiver = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly donorItemId: string;
  readonly liquid: string;
}): boolean => {
  const { index, world, state, donorItemId, liquid } = params;
  const itemSpend = new Map([[donorItemId, 1]]);
  return (
    hasDirectServiceablePourableVessel({ index, world, state, liquid, itemSpend }) ||
    hasDirectEmptyNonPourableReceiver(params) ||
    hasDirectPartialSealedReceiver({ index, world, donorItemId, liquid })
  );
};

const directRecoveryToolLevel = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly donorItemId: string;
  readonly needCopies: number;
  readonly quality: string;
}): number => {
  const { index, world, donorItemId, needCopies, quality } = params;
  let best = 0;
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (entry.level <= best || entry.hasConsumableSlot) {
      continue;
    }
    const needTool = entry.item === donorItemId ? needCopies + 1 : 1;
    if (directUsableToolCount(world, entry.item) >= needTool) {
      best = entry.level;
    }
  }
  return best;
};

const directOpRecoversEmbeddedLiquid = (params: {
  readonly ctx: DerivationCtx;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly needCopies: number;
  readonly syntheticItem: Parameters<typeof disassemblyLiquidOutputs>[1];
  readonly op: 'disassembly' | 'salvage';
  readonly liquid: string;
}): boolean => {
  const { ctx, itemId, def, needCopies, syntheticItem, op, liquid } = params;
  const { index, world, state } = ctx;
  const quals = op === 'disassembly' ? def.disassembly?.qualities : undefined;
  if (
    !directQualitiesCoveredByWorld({ index, world, state, qualities: quals, extraCopyItem: { itemId, needCopies } })
  ) {
    return false;
  }
  const role = op === 'disassembly' ? def.disassembly?.skill : def.salvageLiquidRecovery?.skill;
  const skillLevel =
    role !== undefined && claimed(index.registry.skills, role)
      ? (state.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
  const outs = disassemblyLiquidOutputs(index.registry, syntheticItem, skillLevel, {
    toolLevel: (quality) => directRecoveryToolLevel({ index, world, donorItemId: itemId, needCopies, quality }),
    operation: op,
  });
  return outs.some((o) => o.liquid === liquid && o.volumeMicrolitres > EPSILON);
};

const hasDirectEmbeddedDonorLiquidWitness = (params: {
  readonly ctx: DerivationCtx;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly donor: EmbeddedCraftedDonor;
  readonly ops: readonly ('disassembly' | 'salvage')[];
  readonly liquid: string;
}): boolean => {
  const { ctx, itemId, def, donor, ops, liquid } = params;
  const { index, world, state, preserveSoleItems } = ctx;
  if ((donor.exclusiveChoices?.length ?? 0) > 0 || donor.vesselFill !== undefined) {
    return false;
  }
  const needCopies = preserveSoleItems?.has(itemId) ? 2 : 1;
  const directCopies = world.replenishingItems.has(itemId)
    ? Number.POSITIVE_INFINITY
    : (world.directFiniteItemCaps.get(itemId) ?? 0);
  if (directCopies < needCopies) {
    return false;
  }
  if (
    def.vessel !== undefined &&
    !hasDirectEmptyVesselForRecovery({
      index,
      world,
      replenishingEmptyVessels: state.replenishing.emptyVessels,
      itemId,
    })
  ) {
    return false;
  }
  if (!hasDirectEmbeddedLiquidReceiver({ index, world, state, donorItemId: itemId, liquid })) {
    return false;
  }
  const burnTimeGameSeconds = def.light?.burnTimeGameHours;
  const syntheticItem = {
    uid: 0,
    type: itemId,
    count: 1,
    condition: 1,
    craftedLiquids: donor.liquids.map((row) => ({ liquid: row.liquid, volumeMicrolitres: row.volumeMicrolitres })),
    ...(burnTimeGameSeconds === undefined || donor.burnShare >= 1
      ? {}
      : { burnRemainingGameSeconds: burnTimeGameSeconds * donor.burnShare }),
  };
  return ops.some((op) => directOpRecoversEmbeddedLiquid({ ctx, itemId, def, needCopies, syntheticItem, op, liquid }));
};

const verifyOrDeferEmbeddedLiquid = (params: {
  readonly ctx: DerivationCtx;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly donor: EmbeddedCraftedDonor;
  readonly ops: readonly ('disassembly' | 'salvage')[];
  readonly liquid: string;
}): boolean => {
  const { ctx, itemId, def, donor, ops, liquid } = params;
  if (!ctx.tools) {
    return true;
  }
  const verifyKey = `${itemId}\0${liquid}`;
  if (ctx.state.verifiedEmbeddedLiquidRecoveries.has(verifyKey)) {
    return true;
  }
  if (hasDirectEmbeddedDonorLiquidWitness({ ctx, itemId, def, donor, ops, liquid })) {
    ctx.state.verifiedEmbeddedLiquidRecoveries.add(verifyKey);
    return true;
  }
  ctx.worklist.deferredWitnessEmbeddedLiquids.add(verifyKey);
  ctx.worklist.deferredWitnessDirty = true;
  return false;
};

const applyEmbeddedDonorContributions = (params: {
  readonly ctx: DerivationCtx;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly donors: readonly EmbeddedCraftedDonor[];
  readonly ops: readonly ('disassembly' | 'salvage')[];
  readonly toolLevel: (quality: string) => number;
}): boolean => {
  const { ctx, itemId, def, donors, ops, toolLevel } = params;
  const { index, world, state, worklist } = ctx;
  let changed = false;
  for (let donorIdx = 0; donorIdx < donors.length; donorIdx += 1) {
    const donor = donors[donorIdx]!;
    if (donor.count <= 0) {
      continue;
    }
    const { pourableByLiquid, anyFillableLiquids } = bestEmbeddedDonorLiquids({
      index,
      world,
      state,
      itemId,
      def,
      donor,
      ops,
      toolLevel,
    });
    const sourceKey = `embedded:${itemId}:${donorIdx}`;
    for (const liquid of anyFillableLiquids) {
      if (!verifyOrDeferEmbeddedLiquid({ ctx, itemId, def, donor, ops, liquid })) {
        continue;
      }
      const hit = applySingleEmbeddedDonorLiquid({
        index,
        state,
        worklist,
        liquid,
        vol: pourableByLiquid.get(liquid) ?? 0,
        sourceKey,
        exclusiveChoices: donor.exclusiveChoices,
      });
      changed = changed || hit;
    }
  }
  return changed;
};

/**
 * Computes the best realizable liquid volume per atomic embedded donor across mutually exclusive eligible
 * operations (`disassembly` vs `salvage`), preserving compound liquids, copy multiplicity and game-second burn units.
 */
const propagateEmbeddedLiquidRecovery = (ctx: DerivationCtx, itemId: string): boolean => {
  const { index, world, state, tools, preserveSoleItems } = ctx;
  const donors = world.embeddedCraftedDonors.get(itemId);
  const def = index.registry.items.get(itemId);
  if (!(donors && donors.length > 0 && state.items.has(itemId) && def)) {
    return false;
  }
  const needsMulti =
    preserveSoleItems?.has(itemId) === true ||
    (tools && def.tool !== undefined && Object.keys(def.tool.qualities).length > 0);
  const multiple = needsMulti && hasMultipleItemCopies({ index, world, state, itemId, preserveSoleItems });
  if (preserveSoleItems?.has(itemId) && !multiple) {
    return false;
  }
  const excludeItem = multiple ? undefined : itemId;
  const ops = eligibleEmbeddedRecoveryOps(ctx, def, excludeItem);
  if (ops.length === 0) {
    return false;
  }
  const toolLevel = tools
    ? (quality: string) => handheldLevelForModifier(state, quality, excludeItem)
    : () => MAX_TOOL_QUALITY_LEVEL;
  return applyEmbeddedDonorContributions({ ctx, itemId, def, donors, ops, toolLevel });
};

const directWorkstationCoversQuality = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly quality: string;
  readonly required: number;
  readonly excludeFurniture?: string | undefined;
}): boolean => {
  const { index, world, state, quality, required, excludeFurniture } = params;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const furnId of furnIds) {
      if (furnId === excludeFurniture) {
        continue;
      }
      const furnDef = index.registry.furniture.get(furnId);
      if (
        furnDef?.workstation &&
        (furnDef.workstation.qualities[quality] ?? 0) >= required &&
        isDirectUnpoweredOrInfiniteFurniture({ world, state, furnId, def: furnDef })
      ) {
        return true;
      }
    }
  }
  return false;
};

const directQualitiesCoveredByWorld = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly excludeFurniture?: string | undefined;
  readonly extraCopyItem?: { readonly itemId: string; readonly needCopies: number } | undefined;
}): boolean => {
  const { index, world, state, qualities, excludeFurniture, extraCopyItem } = params;
  for (const [quality, required] of Object.entries(qualities ?? {})) {
    if (directWorkstationCoversQuality({ index, world, state, quality, required, excludeFurniture })) {
      continue;
    }
    const toolCovers = (index.itemsByQuality.get(quality) ?? []).some((entry) => {
      if (entry.level < required || entry.hasConsumableSlot) {
        return false;
      }
      const needTool = extraCopyItem && entry.item === extraCopyItem.itemId ? extraCopyItem.needCopies + 1 : 1;
      return directUsableToolCount(world, entry.item) >= needTool;
    });
    if (!toolCovers) {
      return false;
    }
  }
  return true;
};

const directUsableIgniterCopies = (world: WorldSources, igId: string, excludeSelfItemId?: string): number => {
  if (world.replenishingItems.has(igId)) {
    return Number.POSITIVE_INFINITY;
  }
  const count = directUsableToolCount(world, igId);
  return igId === excludeSelfItemId ? Math.max(0, count - 1) : count;
};

const directAvailableIgniterCycles = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  excludeSelfItemId?: string,
): number => {
  let total = 0;
  for (const igId of index.igniterItems) {
    const usable = directUsableIgniterCopies(world, igId, excludeSelfItemId);
    if (usable <= 0) {
      continue;
    }
    const cpc = igniterCyclesPerCopy(index.registry.items.get(igId));
    if (usable === Number.POSITIVE_INFINITY || cpc === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += usable * cpc;
  }
  return total;
};

const directBurnableNonPourableSealedCount = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  itemId: string,
): number => {
  const def = index.registry.items.get(itemId);
  const lf = def?.light?.liquidFuel;
  if (
    !(def?.vessel && def.vessel.pour === undefined && lf && lf.microlitresPerGameSecond > 0 && lf.accepts.length > 0)
  ) {
    return 0;
  }
  const needsFirestarter = def.light?.burning?.ignition === 'firestarter';
  const maxCycles = needsFirestarter ? directAvailableIgniterCycles(index, world, itemId) : Number.POSITIVE_INFINITY;
  if (maxCycles <= 0) {
    return 0;
  }
  let total = 0;
  for (const entry of world.directSealedFilledVessels.get(itemId) ?? []) {
    if (entry.count <= 0 || entry.volumeMicrolitres <= EPSILON || !lf.accepts.includes(entry.liquid)) {
      continue;
    }
    if (entry.count === Number.POSITIVE_INFINITY) {
      return maxCycles;
    }
    total += entry.count;
    if (total >= maxCycles) {
      return maxCycles;
    }
  }
  return Math.min(total, maxCycles);
};

const hasDirectEmptyVesselForRecovery = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly replenishingEmptyVessels?: ReadonlySet<string> | undefined;
  readonly itemId: string;
}): boolean => {
  const { index, world, replenishingEmptyVessels, itemId } = params;
  if (index.registry.items.get(itemId)?.vessel === undefined) {
    return true;
  }
  if (world.replenishingEmptyVessels.has(itemId) || replenishingEmptyVessels?.has(itemId)) {
    return true;
  }
  const empty = world.directEmptyVesselCounts.get(itemId) ?? 0;
  const burnable = directBurnableNonPourableSealedCount(index, world, itemId);
  return empty === Number.POSITIVE_INFINITY || burnable === Number.POSITIVE_INFINITY || empty + burnable >= 1;
};

const hasDirectClosureItemRecoveryWitness = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
  readonly requireEmptyVessel?: boolean | undefined;
}): boolean => {
  const { index, world, state, itemId, qualities, preserveSoleItems, requireEmptyVessel = false } = params;
  const needCopies = preserveSoleItems?.has(itemId) ? 2 : 1;
  const directItemCount = world.replenishingItems.has(itemId)
    ? Number.POSITIVE_INFINITY
    : (world.directFiniteItemCaps.get(itemId) ?? 0);
  if (
    requireEmptyVessel &&
    !hasDirectEmptyVesselForRecovery({
      index,
      world,
      replenishingEmptyVessels: state.replenishing.emptyVessels,
      itemId,
    })
  ) {
    return false;
  }
  if (Object.keys(qualities ?? {}).length === 0) {
    return !requireEmptyVessel || directItemCount >= needCopies;
  }
  if (directItemCount < needCopies) {
    return false;
  }
  return directQualitiesCoveredByWorld({
    index,
    world,
    state,
    qualities,
    extraCopyItem: { itemId, needCopies },
  });
};

const hasDirectClosureFurnTakeApartWitness = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly furnitureId: string;
  readonly qualities: Readonly<Record<string, number>> | undefined;
}): boolean => {
  const { index, world, state, furnitureId, qualities } = params;
  if (Object.keys(qualities ?? {}).length === 0) {
    return (world.removableFurnitureCounts.get(furnitureId) ?? 0) >= 1 || state.craftableEntities.has(furnitureId);
  }
  if ((world.directRemovableFurnitureCounts.get(furnitureId) ?? 0) < 1) {
    return false;
  }
  const excludeFurniture = (world.directPlacedFurnitureCounts.get(furnitureId) ?? 0) >= 2 ? undefined : furnitureId;
  return directQualitiesCoveredByWorld({ index, world, state, qualities, excludeFurniture });
};

const hasDirectClosureBoardingWitness = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly boardingId: string;
  readonly qualities: Readonly<Record<string, number>> | undefined;
}): boolean => {
  const { index, world, state, boardingId, qualities } = params;
  if (Object.keys(qualities ?? {}).length === 0) {
    return true;
  }
  if ((world.directPlacedBoardingCounts.get(boardingId) ?? 0) < 1) {
    return false;
  }
  return directQualitiesCoveredByWorld({ index, world, state, qualities });
};

const findDirectModifierToolLevel = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly quality: string;
  readonly minLevel: number;
  readonly extraCopyItem?: { readonly itemId: string; readonly needCopies: number } | undefined;
}): number => {
  const { index, world, quality, minLevel, extraCopyItem } = params;
  let best = 0;
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (entry.level < minLevel || entry.hasConsumableSlot) {
      continue;
    }
    const needTool = extraCopyItem && entry.item === extraCopyItem.itemId ? extraCopyItem.needCopies + 1 : 1;
    if (directUsableToolCount(world, entry.item) >= needTool && entry.level > best) {
      best = entry.level;
    }
  }
  return best;
};

const paretoSkillModifierPairsForYieldRow = (params: {
  readonly work: RecoveryWork;
  readonly row: RecoveryWork['yields'][number];
  readonly floorSkill: number;
  readonly maxSkill: number;
  readonly maxModLevel: number;
}): readonly { readonly reqSkill: number; readonly minLevel: number }[] => {
  const { work, row, floorSkill, maxSkill, maxModLevel } = params;
  const singleWork: RecoveryWork = { ...work, yields: [row] };
  const quality = row.toolModifier?.quality;
  const pairs: { readonly reqSkill: number; readonly minLevel: number }[] = [];
  let bestMinLvl = Number.POSITIVE_INFINITY;
  for (let s = floorSkill; s <= maxSkill; s += 1) {
    if (pieceDisassemblyOutputs(singleWork, s, {}).length > 0) {
      if (bestMinLvl > 0) {
        pairs.push({ reqSkill: s, minLevel: 0 });
      }
      break;
    }
    if (quality === undefined || maxModLevel <= 0) {
      continue;
    }
    const upper = Math.min(maxModLevel, bestMinLvl - 1);
    for (let lvl = 1; lvl <= upper; lvl += 1) {
      if (pieceDisassemblyOutputs(singleWork, s, { [quality]: lvl }).length > 0) {
        bestMinLvl = lvl;
        pairs.push({ reqSkill: s, minLevel: lvl });
        break;
      }
    }
  }
  return pairs;
};

const recoveryModBaseKey = (
  ownerKind: 'item' | 'furn' | 'boarding',
  ownerId: string,
  quality: string | undefined,
  reqSkill: number,
): string => `${ownerKind}:${ownerId}:${quality ?? ''}:sk${reqSkill}`;

const tryImmediateGatedYieldPair = (params: {
  readonly ctx: DerivationCtx;
  readonly ownerKind: 'item' | 'furn' | 'boarding';
  readonly ownerId: string;
  readonly quality: string | undefined;
  readonly floorSkill: number;
  readonly directBaseReady: boolean;
  readonly extraCopyItem: { readonly itemId: string; readonly needCopies: number } | undefined;
  readonly reqSkill: number;
  readonly minLevel: number;
}): boolean => {
  const { ctx, ownerKind, ownerId, quality, floorSkill, directBaseReady, extraCopyItem, reqSkill, minLevel } = params;
  const { index, world, state } = ctx;
  if (reqSkill <= floorSkill && minLevel === 0) {
    return true;
  }
  const effectiveQuality = minLevel > 0 ? quality : undefined;
  const baseKey = recoveryModBaseKey(ownerKind, ownerId, effectiveQuality, reqSkill);
  if ((state.verifiedRecoveryModifierLevel.get(baseKey) ?? -1) >= minLevel) {
    return true;
  }
  if (!(reqSkill <= floorSkill && minLevel > 0 && effectiveQuality !== undefined && directBaseReady)) {
    return false;
  }
  const directLvl = findDirectModifierToolLevel({
    index,
    world,
    quality: effectiveQuality,
    minLevel,
    extraCopyItem,
  });
  if (directLvl < minLevel) {
    return false;
  }
  state.verifiedRecoveryModifierLevel.set(
    baseKey,
    Math.max(state.verifiedRecoveryModifierLevel.get(baseKey) ?? -1, directLvl),
  );
  return true;
};

const recordVerifiedFurnYieldItem = (state: ClosureState, furnitureId: string, itemId: string): void => {
  let verified = state.verifiedFurnYieldItems.get(furnitureId);
  if (!verified) {
    verified = new Set();
    state.verifiedFurnYieldItems.set(furnitureId, verified);
  }
  verified.add(itemId);
};

const emitGatedYieldRow = (params: {
  readonly ctx: DerivationCtx;
  readonly ownerKind: 'item' | 'furn' | 'boarding';
  readonly ownerId: string;
  readonly work: RecoveryWork;
  readonly row: RecoveryWork['yields'][number];
  readonly floorSkill: number;
  readonly maxSkill: number;
  readonly excludeItem: string | undefined;
  readonly directBaseReady: boolean;
  readonly requiredParts: readonly string[] | undefined;
  readonly extraCopyItem: { readonly itemId: string; readonly needCopies: number } | undefined;
  readonly add: (id: string | undefined) => void;
}): void => {
  const {
    ctx,
    ownerKind,
    ownerId,
    work,
    row,
    floorSkill,
    maxSkill,
    excludeItem,
    directBaseReady,
    requiredParts,
    extraCopyItem,
    add,
  } = params;
  const { state, worklist } = ctx;
  const quality = row.toolModifier?.quality;
  const maxModLevel = quality === undefined ? 0 : handheldLevelForModifier(state, quality, excludeItem);
  const pairs = paretoSkillModifierPairsForYieldRow({ work, row, floorSkill, maxSkill, maxModLevel });
  if (pairs.length === 0) {
    return;
  }
  for (const { reqSkill, minLevel } of pairs) {
    if (
      tryImmediateGatedYieldPair({
        ctx,
        ownerKind,
        ownerId,
        quality,
        floorSkill,
        directBaseReady,
        extraCopyItem,
        reqSkill,
        minLevel,
      })
    ) {
      if (ownerKind === 'furn') {
        recordVerifiedFurnYieldItem(state, ownerId, row.item);
      }
      add(row.item);
      return;
    }
  }
  for (const { reqSkill, minLevel } of pairs) {
    const effectiveQuality = minLevel > 0 ? quality : undefined;
    const baseKey = recoveryModBaseKey(ownerKind, ownerId, effectiveQuality, reqSkill);
    const reqKey = `${baseKey}:m${minLevel}`;
    if (!worklist.deferredWitnessRecoveryModifiers.has(reqKey)) {
      worklist.deferredWitnessRecoveryModifiers.set(reqKey, {
        ownerKind,
        ownerId,
        quality: effectiveQuality,
        skillRole: work.skill,
        reqSkill,
        minLevel,
        baseQualities: work.qualities,
        requiredParts,
      });
      worklist.deferredWitnessDirty = true;
    }
  }
};

const emitRecoveryWorkYields = (params: {
  readonly ctx: DerivationCtx;
  readonly ownerKind: 'item' | 'furn' | 'boarding';
  readonly ownerId: string;
  readonly work: RecoveryWork;
  readonly skillLevel: number;
  readonly excludeItem?: string | undefined;
  readonly directBaseReady: boolean;
  readonly requiredParts?: readonly string[] | undefined;
  readonly extraCopyItem?: { readonly itemId: string; readonly needCopies: number } | undefined;
  readonly add: (id: string | undefined) => void;
}): void => {
  const { ctx, ownerKind, ownerId, work, skillLevel, excludeItem, directBaseReady, requiredParts, extraCopyItem, add } =
    params;
  if (!ctx.tools) {
    const toolLevels = collectYieldToolLevels(ctx.state, work.yields, false);
    for (const output of pieceDisassemblyOutputs(work, skillLevel, toolLevels)) {
      add(output.item);
    }
    return;
  }
  const floorSkill = claimed(ctx.index.registry.skills, work.skill)
    ? Math.min(skillLevel, ctx.state.repeatableFloor.get(work.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  for (const row of work.yields) {
    emitGatedYieldRow({
      ctx,
      ownerKind,
      ownerId,
      work,
      row,
      floorSkill,
      maxSkill: skillLevel,
      excludeItem,
      directBaseReady,
      requiredParts,
      extraCopyItem,
      add,
    });
  }
};

const disassemblySelfRelevant = (def: ItemDef, itemId: string, state: ClosureState, tools: boolean): boolean => {
  const toolQualities = def.tool?.qualities;
  if (!(tools && toolQualities !== undefined && def.disassembly)) {
    return false;
  }
  return (
    !recoveryQualitiesMet(state, def.disassembly.qualities, { item: itemId }) ||
    def.disassembly.yields.some(
      (y) => y.toolModifier !== undefined && toolQualities[y.toolModifier.quality] !== undefined,
    )
  );
};

const propagateItemDisassembly = (
  ctx: DerivationCtx,
  itemId: string,
  def: ItemDef,
  add: (id: string | undefined) => void,
): void => {
  const { index, world, state, worklist, tools, preserveSoleItems } = ctx;
  const { disassembly } = def;
  if (!disassembly) {
    return;
  }
  const multiple =
    disassemblySelfRelevant(def, itemId, state, tools) &&
    hasMultipleItemCopies({ index, world, state, itemId, preserveSoleItems });
  const exclude = multiple ? undefined : { item: itemId };
  if (tools && !recoveryQualitiesMet(state, disassembly.qualities, exclude)) {
    return;
  }
  const needCopies = preserveSoleItems?.has(itemId) ? 2 : 1;
  const directBaseReady = hasDirectClosureItemRecoveryWitness({
    index,
    world,
    state,
    itemId,
    qualities: disassembly.qualities,
    preserveSoleItems,
    requireEmptyVessel: def.vessel !== undefined,
  });
  if (tools && !state.verifiedDisassemblyItems.has(itemId) && !directBaseReady) {
    worklist.deferredWitnessRecoveries.add(itemId);
    worklist.deferredWitnessDirty = true;
    return;
  }
  const skillLevel = claimed(index.registry.skills, disassembly.skill)
    ? (state.skills.get(disassembly.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  emitRecoveryWorkYields({
    ctx,
    ownerKind: 'item',
    ownerId: itemId,
    work: disassembly,
    skillLevel,
    excludeItem: multiple ? undefined : itemId,
    directBaseReady,
    requiredParts: needCopies >= 2 ? [itemId, itemId] : [itemId],
    extraCopyItem: { itemId, needCopies },
    add,
  });
};

const propagateSpentCaseForItem = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  itemId: string,
  add: (id: string | undefined) => void,
): void => {
  const gunCalibre = index.firearmCalibre.get(itemId);
  if (
    gunCalibre !== undefined &&
    (index.ammoByCalibre.get(gunCalibre) ?? []).some((ammo) => state.cartridges.has(ammo) || state.items.has(ammo))
  ) {
    add(spentCaseId(gunCalibre));
  }
  const ammoCalibre = index.registry.items.get(itemId)?.ammo?.calibre;
  if (
    ammoCalibre !== undefined &&
    (index.firearmsByCalibre.get(ammoCalibre) ?? []).some((gun) => state.items.has(gun))
  ) {
    add(spentCaseId(ammoCalibre));
  }
};

const canUnpackItem = (ctx: DerivationCtx, itemId: string, def: ItemDef): boolean => {
  if (!def.unpack) {
    return false;
  }
  const { index, world, state, worklist, tools, preserveSoleItems } = ctx;
  if (!tools) {
    return true;
  }
  const marginalOk =
    recoveryQualitiesMet(state, def.unpack.qualities, { item: itemId }) ||
    (def.tool !== undefined &&
      recoveryQualitiesMet(state, def.unpack.qualities) &&
      hasMultipleItemCopies({ index, world, state, itemId, preserveSoleItems }));
  if (!marginalOk) {
    return false;
  }
  if (
    state.verifiedUnpackItems.has(itemId) ||
    hasDirectClosureItemRecoveryWitness({ index, world, state, itemId, qualities: def.unpack.qualities })
  ) {
    return true;
  }
  worklist.deferredWitnessRecoveries.add(itemId);
  worklist.deferredWitnessDirty = true;
  return false;
};

const propagateItemSalvage = (
  ctx: DerivationCtx,
  itemId: string,
  def: ItemDef,
  add: (id: string | undefined) => void,
): void => {
  if (def.salvage === undefined) {
    return;
  }
  const { index, world, state, worklist, tools } = ctx;
  const ready =
    !tools ||
    def.vessel === undefined ||
    state.verifiedSalvageItems.has(itemId) ||
    hasDirectEmptyVesselForRecovery({
      index,
      world,
      replenishingEmptyVessels: state.replenishing.emptyVessels,
      itemId,
    });
  if (!ready) {
    worklist.deferredWitnessRecoveries.add(itemId);
    worklist.deferredWitnessDirty = true;
    return;
  }
  for (const output of def.salvage) {
    add(output.item);
  }
};

const propagateSingleItemDerivation = (
  ctx: DerivationCtx,
  itemId: string,
  add: (id: string | undefined) => void,
): void => {
  const { index, world, state, preserveSoleItems } = ctx;
  state.stats.itemPropagations += 1;
  const def = index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  add(def.serving?.empty);
  if (state.freshlyProducedItems.has(itemId)) {
    for (const fitted of index.defaultFittedByItem.get(itemId) ?? []) {
      add(fitted.item);
    }
    add(def.consumableSlot?.comesWith);
  }
  if (canUnpackItem(ctx, itemId, def)) {
    add(def.unpack!.item);
  }
  const solePreserved =
    preserveSoleItems?.has(itemId) === true &&
    !hasMultipleItemCopies({ index, world, state, itemId, preserveSoleItems });
  if (!solePreserved) {
    propagateItemSalvage(ctx, itemId, def, add);
    propagateItemDisassembly(ctx, itemId, def, add);
  }
  propagateSpentCaseForItem(index, state, itemId, add);
};

const canServiceHousingSlot = (
  ctx: DerivationCtx,
  slot: NonNullable<ReturnType<StaticReachabilityIndex['partBlueprintByFurniture']['get']>>['slots'][number],
): boolean =>
  !ctx.tools ||
  (recoveryQualitiesMet(ctx.state, slot.service.qualities) &&
    skillsReady(ctx.index.registry, slot.service.skills, ctx.state.skills));

interface DerivedItemMeta {
  readonly housingOwner?: string | undefined;
  readonly housingConditionRange?: readonly [number, number] | undefined;
  readonly conditionMaxInclusive?: boolean | undefined;
  readonly chargeShare?: number | undefined;
  readonly skipVesselLiquid?: boolean | undefined;
}

type AddDerivedItem = (id: string | undefined, meta?: DerivedItemMeta) => void;

const propagateFurnitureParts = (ctx: DerivationCtx, furnitureId: string, add: AddDerivedItem): void => {
  const { index, world, state, preserveSoleItems } = ctx;
  if (!hasDestructibleFurniture(world, furnitureId)) {
    return;
  }
  const blueprint = index.partBlueprintByFurniture.get(furnitureId);
  if (!blueprint || blueprint.slots.length === 0) {
    return;
  }
  const among = blueprint.failure?.among ?? [];
  const serviceableSlots = blueprint.slots.filter((slot) => canServiceHousingSlot(ctx, slot));
  if (serviceableSlots.length === 0) {
    return;
  }
  const housingOwner = hasMultipleFurnitureCopies({ index, world, state, furnitureId, preserveSoleItems })
    ? undefined
    : furnitureId;
  for (const slot of serviceableSlots) {
    if (!(among.length === 1 && among[0] === slot.id) && slot.initial) {
      add(slot.initial.item, {
        housingOwner,
        housingConditionRange: slot.initial.condition,
        conditionMaxInclusive: slot.initial.condition[0] === slot.initial.condition[1],
      });
    }
    if (among.includes(slot.id) && slot.failed) {
      add(slot.failed.item, {
        housingOwner,
        housingConditionRange: slot.failed.condition,
        conditionMaxInclusive: slot.failed.condition[0] === slot.failed.condition[1],
      });
    }
  }
};

const isFurnitureRemovableInState = (world: WorldSources, state: ClosureState, furnitureId: string): boolean =>
  (world.removableFurnitureCounts.get(furnitureId) ?? 0) > 0 ||
  state.unlockedConditionalFurniture.has(furnitureId) ||
  state.craftableEntities.has(furnitureId);

const propagateFurnitureTakeApart = (
  ctx: DerivationCtx,
  furnitureId: string,
  def: FurnitureDef,
  add: (id: string | undefined) => void,
): void => {
  const yieldWork = def.takeApart?.yield;
  if (!yieldWork) {
    return;
  }
  const { index, world, state, worklist, tools, preserveSoleItems } = ctx;
  if (!isFurnitureRemovableInState(world, state, furnitureId)) {
    return;
  }
  const readyWithoutSelf = !tools || recoveryQualitiesMet(state, yieldWork.qualities, { furniture: furnitureId });
  if (
    !(
      readyWithoutSelf ||
      (def.workstation !== undefined &&
        recoveryQualitiesMet(state, yieldWork.qualities) &&
        hasMultipleFurnitureCopies({ index, world, state, furnitureId, preserveSoleItems }))
    )
  ) {
    return;
  }
  if (
    tools &&
    !state.verifiedFurnTakeApart.has(furnitureId) &&
    !hasDirectClosureFurnTakeApartWitness({
      index,
      world,
      state,
      furnitureId,
      qualities: yieldWork.qualities,
    })
  ) {
    worklist.deferredWitnessFurnTakeApart.add(furnitureId);
    worklist.deferredWitnessDirty = true;
    return;
  }
  const excludeFurniture = (world.directPlacedFurnitureCounts.get(furnitureId) ?? 0) >= 2 ? undefined : furnitureId;
  const directBaseReady =
    (world.directRemovableFurnitureCounts.get(furnitureId) ?? 0) >= 1 &&
    directQualitiesCoveredByWorld({ index, world, state, qualities: yieldWork.qualities, excludeFurniture });
  const skillLevel = claimed(index.registry.skills, yieldWork.skill)
    ? (state.skills.get(yieldWork.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  emitRecoveryWorkYields({
    ctx,
    ownerKind: 'furn',
    ownerId: furnitureId,
    work: yieldWork,
    skillLevel,
    directBaseReady,
    add,
  });
};

/** Essential shelter pieces in structural-floor mode stay standing providers and never yield destructive outputs. */
const propagateSingleFurnitureDerivation = (ctx: DerivationCtx, furnitureId: string, add: AddDerivedItem): void => {
  if (!(hasDestructibleFurniture(ctx.world, furnitureId) || ctx.state.craftableEntities.has(furnitureId))) {
    return;
  }
  const def = ctx.index.registry.furniture.get(furnitureId);
  if (!def) {
    return;
  }
  if (!isNonBodyDoor(def) && def.ruin) {
    for (const drop of def.ruin.debris) {
      add(drop.item);
    }
  }
  if (def.window) {
    add(def.window.shards.item);
  }
  propagateFurnitureTakeApart(ctx, furnitureId, def, add);
  propagateFurnitureParts(ctx, furnitureId, add);
};

const propagateSingleBoardingDerivation = (
  ctx: DerivationCtx,
  boardingId: string,
  add: (id: string | undefined) => void,
): void => {
  const { index, world, state, worklist, tools } = ctx;
  const { registry } = index;
  const work = registry.boardings.get(boardingId)?.takeApart;
  if (!work || (tools && !recoveryQualitiesMet(state, work.qualities))) {
    return;
  }
  if (
    tools &&
    !state.verifiedBoardings.has(boardingId) &&
    !hasDirectClosureBoardingWitness({ index, world, state, boardingId, qualities: work.qualities })
  ) {
    worklist.deferredWitnessBoardings.add(boardingId);
    worklist.deferredWitnessDirty = true;
    return;
  }
  const directBaseReady =
    (world.directPlacedBoardingCounts.get(boardingId) ?? 0) >= 1 &&
    directQualitiesCoveredByWorld({ index, world, state, qualities: work.qualities });
  const skillLevel = claimed(registry.skills, work.skill)
    ? (state.skills.get(work.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  emitRecoveryWorkYields({
    ctx,
    ownerKind: 'boarding',
    ownerId: boardingId,
    work,
    skillLevel,
    directBaseReady,
    add,
  });
};

const propagateSingleBlockDerivation = (
  ctx: DerivationCtx,
  blockId: string,
  add: (id: string | undefined) => void,
): void => {
  const { index, world, state } = ctx;
  const recovery = index.blockRecovery.get(blockId);
  if (!recovery) {
    return;
  }
  for (const item of recovery.directYields) {
    add(item);
  }
  if (state.hasIgniter || world.hasFires) {
    for (const item of recovery.burnYields) {
      add(item);
    }
  }
};

const creditUncoveredVehicleResources = (params: {
  readonly ctx: DerivationCtx;
  readonly vIdx: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly coverId: string;
  readonly add: AddDerivedItem;
}): boolean => {
  const { ctx, vIdx, plan, coverId, add } = params;
  const { index, state, worklist } = ctx;
  const unlocks = vehicleCoverGatedUnlocks(index, plan, coverId);
  let changed = false;
  for (const entry of unlocks.items) {
    add(entry.item, { skipVesselLiquid: entry.skipVesselLiquid });
  }
  const coverKey = `${vIdx}:${coverId}`;
  if ((unlocks.items.length > 0 || unlocks.liquids.length > 0) && !state.uncoveredVehicleCovers.has(coverKey)) {
    state.uncoveredVehicleCovers.add(coverKey);
    worklist.craftedCapsDirty = true;
    worklist.powerDirty = true;
    worklist.skillsDirty = true;
    worklist.deferredWitnessDirty = true;
    changed = true;
  }
  for (const liq of unlocks.liquids) {
    if (!state.uncoveredVehicleLiquids.has(liq.liquid)) {
      state.uncoveredVehicleLiquids.add(liq.liquid);
      worklist.craftedCapsDirty = true;
      worklist.powerDirty = true;
      changed = true;
    }
    if (!state.filledLiquids.has(liq.liquid)) {
      state.filledLiquids.add(liq.liquid);
      enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liq.liquid));
      worklist.skillsDirty = true;
      worklist.craftedCapsDirty = true;
      worklist.powerDirty = true;
      changed = true;
    }
  }
  return changed;
};

const canPeelDerivationFitting = (
  ctx: DerivationCtx,
  fitting: VehicleFittingPlan,
  peeled: ReadonlySet<string>,
): boolean => {
  if (peeled.has(fitting.id) || !fitting.removable) {
    return false;
  }
  if (fitting.blockedBy.some((blockerId) => !peeled.has(blockerId))) {
    return false;
  }
  return !(
    ctx.tools &&
    fitting.qualities.length > 0 &&
    !recoveryQualitiesMet(ctx.state, Object.fromEntries(fitting.qualities))
  );
};

const creditPeeledVehicleFittingLiquid = (ctx: DerivationCtx, fitting: VehicleFittingPlan): boolean => {
  const { index, state, worklist } = ctx;
  const liq = fitting.liquid;
  if (!(liq && liq.volumeMicrolitres > EPSILON) || tankHasImmediateMountedFiller(fitting)) {
    return false;
  }
  let changed = false;
  if (!state.uncoveredVehicleLiquids.has(liq.liquid)) {
    state.uncoveredVehicleLiquids.add(liq.liquid);
    worklist.craftedCapsDirty = true;
    worklist.powerDirty = true;
    worklist.deferredWitnessDirty = true;
    changed = true;
  }
  if (!state.filledLiquids.has(liq.liquid)) {
    state.filledLiquids.add(liq.liquid);
    enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liq.liquid));
    worklist.skillsDirty = true;
    worklist.craftedCapsDirty = true;
    worklist.powerDirty = true;
    worklist.deferredWitnessDirty = true;
    changed = true;
  }
  return changed;
};

const propagateSingleVehiclePeeling = (params: {
  readonly ctx: DerivationCtx;
  readonly vIdx: number;
  readonly vehicle: WorldSources['vehicles'][number];
  readonly add: AddDerivedItem;
}): boolean => {
  const { ctx, vIdx, vehicle, add } = params;
  const plan = cachedVehicleFittingPlan(ctx.index, vehicle);
  const peeled = new Set<string>();
  let progressed = true;
  let changed = false;
  while (progressed) {
    progressed = false;
    for (const fitting of plan) {
      if (!canPeelDerivationFitting(ctx, fitting, peeled)) {
        continue;
      }
      peeled.add(fitting.id);
      add(fitting.part, {
        chargeShare: fitting.chargeShare,
        housingConditionRange: [fitting.conditionMin, fitting.conditionMax],
        conditionMaxInclusive: fitting.conditionMaxInclusive,
        skipVesselLiquid: true,
      });
      if (creditPeeledVehicleFittingLiquid(ctx, fitting)) {
        changed = true;
      }
      if (creditUncoveredVehicleResources({ ctx, vIdx, plan, coverId: fitting.id, add })) {
        changed = true;
      }
      progressed = true;
    }
  }
  return changed;
};

const refreshConditionalFurnitureRemovals = (ctx: DerivationCtx): boolean => {
  const { index, world, state, worklist, tools, preserveSoleItems } = ctx;
  let changed = false;
  for (const [idx, cond] of world.conditionallyRemovableFurniture.entries()) {
    if (worklist.unlockedConditionalIndices.has(idx) || !hasDestructibleFurniture(world, cond.furniture)) {
      continue;
    }
    const unblocked =
      !tools ||
      cond.blockers.every((blockerId) => {
        const blockerDef = index.registry.furniture.get(blockerId);
        const work = blockerDef?.takeApart?.yield;
        if (!work) {
          return false;
        }
        return (
          recoveryQualitiesMet(state, work.qualities, { furniture: blockerId }) ||
          (blockerDef?.workstation !== undefined &&
            recoveryQualitiesMet(state, work.qualities) &&
            hasMultipleFurnitureCopies({ index, world, state, furnitureId: blockerId, preserveSoleItems }))
        );
      });
    if (!unblocked) {
      continue;
    }
    worklist.unlockedConditionalIndices.add(idx);
    if (!state.unlockedConditionalFurniture.has(cond.furniture)) {
      state.unlockedConditionalFurniture.add(cond.furniture);
      worklist.pendingFurniture.add(cond.furniture);
      changed = true;
    }
  }
  return changed;
};

const hasPendingDerivation = (worklist: ClosureWorklist): boolean =>
  worklist.pendingItems.size > 0 ||
  worklist.pendingFurniture.size > 0 ||
  worklist.pendingBoardings.size > 0 ||
  worklist.pendingBlocks.size > 0 ||
  worklist.pendingEmbeddedLiquidItems.size > 0 ||
  worklist.pendingVehicles;

const drainSet = (set: Set<string>, fn: (id: string) => void): void => {
  if (set.size === 0) {
    return;
  }
  const batch = [...set];
  set.clear();
  for (const id of batch) {
    fn(id);
  }
};

const drainDerivationWorklist = (ctx: DerivationCtx): boolean => {
  const { index, world, state, worklist, allowBooks } = ctx;
  let changed = refreshConditionalFurnitureRemovals(ctx);
  const add: AddDerivedItem = (id, meta) => {
    if (
      id !== undefined &&
      addItemToState({
        index,
        world,
        state,
        worklist,
        itemId: id,
        allowBooks,
        fromCraftOrRecovery: true,
        housingOwner: meta?.housingOwner,
        housingConditionRange: meta?.housingConditionRange,
        conditionMaxInclusive: meta?.conditionMaxInclusive,
        chargeShare: meta?.chargeShare,
        skipVesselLiquid: meta?.skipVesselLiquid,
      })
    ) {
      changed = true;
    }
  };

  while (hasPendingDerivation(worklist)) {
    drainSet(worklist.pendingItems, (itemId) => propagateSingleItemDerivation(ctx, itemId, add));
    drainSet(worklist.pendingEmbeddedLiquidItems, (itemId) => {
      changed = propagateEmbeddedLiquidRecovery(ctx, itemId) || changed;
    });
    drainSet(worklist.pendingFurniture, (furnitureId) => propagateSingleFurnitureDerivation(ctx, furnitureId, add));
    drainSet(worklist.pendingBoardings, (boardingId) => propagateSingleBoardingDerivation(ctx, boardingId, add));
    drainSet(worklist.pendingBlocks, (blockId) => propagateSingleBlockDerivation(ctx, blockId, add));
    if (worklist.pendingVehicles) {
      worklist.pendingVehicles = false;
      for (const [vIdx, vehicle] of world.vehicles.entries()) {
        if (propagateSingleVehiclePeeling({ ctx, vIdx, vehicle, add })) {
          changed = true;
        }
      }
    }
    changed = refreshConditionalFurnitureRemovals(ctx) || changed;
  }
  return changed;
};

// ---- Indexed incremental replenishing pool (strictly unconditional replenishment only) ----

interface UncondReplenishHelpers {
  readonly hasUncondItem: (id: string) => boolean;
  readonly hasUncondUsableTool: (id: string) => boolean;
  readonly uncondQualitiesMet: (qualities: Readonly<Record<string, number>> | undefined) => boolean;
  readonly uncondHandheldModifier: (quality: string) => number;
}

const createUncondReplenishHelpers = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly items: ReadonlySet<string>;
  readonly pristineItems: ReadonlySet<string>;
}): UncondReplenishHelpers => {
  const { index, world, state, items, pristineItems } = params;
  const hasUncondItem = (id: string): boolean => items.has(id) || (world.directFiniteItemCaps.get(id) ?? 0) >= 1;
  const hasUncondUsableTool = (id: string): boolean =>
    pristineItems.has(id) ||
    (items.has(id) && !itemCanBeBrokenInWorld(index, world, id)) ||
    directUsableToolCount(world, id) >= 1;
  const hasUncondStationQuality = (quality: string, required: number): boolean => {
    for (const furnIds of index.furnitureByWorkstation.values()) {
      for (const furnId of furnIds) {
        const def = index.registry.furniture.get(furnId);
        if (
          def?.workstation &&
          (def.workstation.qualities[quality] ?? 0) >= required &&
          isDirectUnpoweredOrInfiniteFurniture({ world, state, furnId, def })
        ) {
          return true;
        }
      }
    }
    return false;
  };
  const uncondQualitiesMet = (qualities: Readonly<Record<string, number>> | undefined): boolean => {
    if (!qualities) {
      return true;
    }
    for (const [quality, required] of Object.entries(qualities)) {
      if (hasUncondStationQuality(quality, required)) {
        continue;
      }
      const hasTool = (index.itemsByQuality.get(quality) ?? []).some(
        (entry) => entry.level >= required && !entry.hasConsumableSlot && hasUncondUsableTool(entry.item),
      );
      if (!hasTool) {
        return false;
      }
    }
    return true;
  };
  const uncondHandheldModifier = (quality: string): number => {
    let best = 0;
    for (const entry of index.itemsByQuality.get(quality) ?? []) {
      if (entry.level > best && !entry.hasConsumableSlot && hasUncondUsableTool(entry.item)) {
        best = entry.level;
      }
    }
    return Math.min(MAX_TOOL_QUALITY_LEVEL, best);
  };
  return { hasUncondItem, hasUncondUsableTool, uncondQualitiesMet, uncondHandheldModifier };
};

const propagateReplenishingDisassembly = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly helpers: UncondReplenishHelpers;
  readonly def: ItemDef;
  readonly add: (id: string | undefined) => void;
}): void => {
  const { index, state, helpers, def, add } = params;
  // Replenishing items have unbounded copies, so they never lose their own quality while disassembling one copy.
  if (!(def.disassembly && helpers.uncondQualitiesMet(def.disassembly.qualities))) {
    return;
  }
  const skillLevel = claimed(index.registry.skills, def.disassembly.skill)
    ? (state.repeatableFloor.get(def.disassembly.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  for (const output of disassemblyOutputs(def, skillLevel, helpers.uncondHandheldModifier, 'disassembly')) {
    add(output.item);
  }
};

const isSolidComponentUncondReplenishing = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly items: ReadonlySet<string>;
  readonly emptyVessels: ReadonlySet<string>;
  readonly craftedSealedFilledVessels: ReadonlySet<string>;
  readonly itemId: string;
}): boolean => {
  const { index, world, items, emptyVessels, craftedSealedFilledVessels, itemId } = params;
  if (!items.has(itemId)) {
    return false;
  }
  const def = index.registry.items.get(itemId);
  if (def?.vessel === undefined) {
    return true;
  }
  if (emptyVessels.has(itemId)) {
    return true;
  }
  const lf = def.light?.liquidFuel;
  if (!(lf && lf.microlitresPerGameSecond > 0 && lf.accepts.length > 0)) {
    return false;
  }
  if (def.light?.burning?.ignition === 'firestarter') {
    const hasUncondIgniter = index.igniterItems.some(
      (igId) =>
        items.has(igId) ||
        (igniterCyclesPerCopy(index.registry.items.get(igId)) === Number.POSITIVE_INFINITY &&
          (world.directFiniteItemCaps.get(igId) ?? 0) >= (igId === itemId ? 2 : 1)),
    );
    if (!hasUncondIgniter) {
      return false;
    }
  }
  if (
    craftedSealedFilledVessels.has(itemId) &&
    def.vessel.initialContents.kind === 'filled' &&
    def.vessel.initialContents.volumeMicrolitres > EPSILON &&
    lf.accepts.includes(def.vessel.initialContents.liquid)
  ) {
    return true;
  }
  return (world.directSealedFilledVessels.get(itemId) ?? []).some(
    (entry) =>
      entry.count === Number.POSITIVE_INFINITY &&
      entry.volumeMicrolitres > EPSILON &&
      lf.accepts.includes(entry.liquid),
  );
};

const propagateReplenishingItem = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly helpers: UncondReplenishHelpers;
  readonly itemId: string;
  readonly factoryFresh: boolean;
  readonly items: ReadonlySet<string>;
  readonly emptyVessels: ReadonlySet<string>;
  readonly craftedSealedFilledVessels: ReadonlySet<string>;
  readonly add: (id: string | undefined) => void;
}): void => {
  const { index, world, state, helpers, itemId, factoryFresh, items, emptyVessels, craftedSealedFilledVessels, add } =
    params;
  const def = index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  add(def.serving?.empty);
  if (factoryFresh) {
    for (const fitted of index.defaultFittedByItem.get(itemId) ?? []) {
      add(fitted.item);
    }
    add(def.consumableSlot?.comesWith);
  }
  if (def.unpack && helpers.uncondQualitiesMet(def.unpack.qualities)) {
    add(def.unpack.item);
  }
  if (
    isSolidComponentUncondReplenishing({
      index,
      world,
      items,
      emptyVessels,
      craftedSealedFilledVessels,
      itemId,
    })
  ) {
    for (const output of def.salvage ?? []) {
      add(output.item);
    }
    propagateReplenishingDisassembly({ index, state, helpers, def, add });
  }
  const calibre = def.ammo?.calibre;
  if (calibre !== undefined && (index.firearmsByCalibre.get(calibre) ?? []).some((gun) => helpers.hasUncondItem(gun))) {
    add(spentCaseId(calibre));
  }
};

const drainPendingReplenishingRecipes = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly uncondKnown: ReadonlySet<string>;
  readonly pendingRecipes: Set<string>;
  readonly doneRecipes: Set<string>;
  readonly scopeRecipeMap: ReadonlyMap<string, RecipeDef>;
  readonly items: ReadonlySet<string>;
  readonly emptyVessels: ReadonlySet<string>;
  readonly craftedSealedFilledVessels: ReadonlySet<string>;
  readonly factoryFullCells: ReadonlySet<string>;
  readonly pourableLiquids: ReadonlySet<string>;
  readonly addItem: (id: string | undefined) => void;
}): void => {
  const {
    index,
    world,
    state,
    uncondKnown,
    pendingRecipes,
    doneRecipes,
    scopeRecipeMap,
    items,
    emptyVessels,
    craftedSealedFilledVessels,
    factoryFullCells,
    pourableLiquids,
    addItem,
  } = params;
  const batch = [...pendingRecipes];
  pendingRecipes.clear();
  for (const rId of batch) {
    if (doneRecipes.has(rId)) {
      continue;
    }
    const recipe = scopeRecipeMap.get(rId);
    if (!recipe || isRepairRecipe(recipe) || !('item' in recipe.result)) {
      doneRecipes.add(rId);
      continue;
    }
    const knownUncond = uncondKnown.has(rId) || skillUnlockMetAt(index.registry, recipe, state.repeatableFloor);
    const inputsUncondReady = recipe.components.every((group) =>
      group.some((alt) =>
        'item' in alt
          ? isSolidComponentUncondReplenishing({
              index,
              world,
              items,
              emptyVessels,
              craftedSealedFilledVessels,
              itemId: alt.item,
            })
          : pourableLiquids.has(alt.liquid),
      ),
    );
    if (
      knownUncond &&
      skillsReady(index.registry, recipe.skills, state.repeatableFloor) &&
      inputsUncondReady &&
      recipeOperatingResourcesUnconditionallyReplenish({
        index,
        world,
        recipe,
        skills: state.repeatableFloor,
        replenishingItems: items,
        replenishingFactoryFullCells: factoryFullCells,
        power: state.power,
      })
    ) {
      doneRecipes.add(rId);
      addItem(recipe.result.item);
    }
  }
};

const enqueueReplenishingBookRecipes = (params: {
  readonly state: ClosureState;
  readonly book: NonNullable<ItemDef['book']>;
  readonly uncondKnown: Set<string>;
  readonly enqueueExecutable: (recipeIds: readonly string[] | undefined) => void;
}): void => {
  const { state, book, uncondKnown, enqueueExecutable } = params;
  if (!state.allowBooks) {
    return;
  }
  for (const rId of book.recipes) {
    if (!uncondKnown.has(rId)) {
      uncondKnown.add(rId);
      enqueueExecutable([rId]);
    }
  }
};

const enqueueReplenishQualityDeps = (
  deps: readonly string[] | undefined,
  items: ReadonlySet<string>,
  itemQueue: string[],
): void => {
  for (const dep of deps ?? []) {
    if (items.has(dep)) {
      itemQueue.push(dep);
    }
  }
};

const enqueueReplenishingToolEffects = (params: {
  readonly index: StaticReachabilityIndex;
  readonly def: ItemDef;
  readonly usable: boolean;
  readonly items: ReadonlySet<string>;
  readonly itemQueue: string[];
  readonly bestUncondQualities: Map<string, number>;
  readonly enqueueExecutable: (recipeIds: readonly string[] | undefined) => void;
}): void => {
  const { index, def, usable, items, itemQueue, bestUncondQualities, enqueueExecutable } = params;
  if (!(def.tool && usable)) {
    return;
  }
  for (const [quality, level] of Object.entries(def.tool.qualities)) {
    enqueueExecutable(index.recipesByQuality.get(quality));
    if (!def.consumableSlot && level > (bestUncondQualities.get(quality) ?? 0)) {
      bestUncondQualities.set(quality, level);
      enqueueReplenishQualityDeps(index.itemsByDisassemblyQuality.get(quality), items, itemQueue);
      enqueueReplenishQualityDeps(index.itemsByUnpackQuality.get(quality), items, itemQueue);
    }
  }
};

const enqueueReplenishingToolAndBookEffects = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly helpers: UncondReplenishHelpers;
  readonly id: string;
  readonly items: ReadonlySet<string>;
  readonly itemQueue: string[];
  readonly uncondKnown: Set<string>;
  readonly bestUncondQualities: Map<string, number>;
  readonly enqueueExecutable: (recipeIds: readonly string[] | undefined) => void;
  readonly addItem: (id: string | undefined) => void;
}): void => {
  const { index, state, helpers, id, items, itemQueue, uncondKnown, bestUncondQualities, enqueueExecutable, addItem } =
    params;
  const def = index.registry.items.get(id);
  if (def?.book) {
    enqueueReplenishingBookRecipes({ state, book: def.book, uncondKnown, enqueueExecutable });
  }
  if (def) {
    enqueueReplenishingToolEffects({
      index,
      def,
      usable: helpers.hasUncondUsableTool(id),
      items,
      itemQueue,
      bestUncondQualities,
      enqueueExecutable,
    });
  }
  const gunCal = index.firearmCalibre.get(id);
  if (gunCal !== undefined && (index.ammoByCalibre.get(gunCal) ?? []).some((ammo) => items.has(ammo))) {
    addItem(spentCaseId(gunCal));
  }
};

/**
 * Indexed incremental unconditional replenishment closure: starts from `world.replenishingItems` and propagates ONLY
 * through executable recipes and recovery operations whose knowledge, skills, components, and operating resources
 * (unpowered or unconditionally infinite stations/chargers, direct/replenishing tools and distinct cells) replenish
 * indefinitely without spending any finite or mutually exclusive resource.
 */
const computeReplenishingPool = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  scopeRecipeMap: ReadonlyMap<string, RecipeDef>,
): {
  readonly items: Set<string>;
  readonly pristineItems: Set<string>;
  readonly emptyVessels: Set<string>;
  readonly serviceableEmptyVessels: Set<string>;
  readonly craftedSealedFilledVessels: Set<string>;
  readonly factoryFullCells: Set<string>;
  readonly liquids: Set<string>;
  readonly pourableLiquids: Set<string>;
} => {
  const items = new Set<string>();
  const pristineItems = new Set<string>();
  const emptyVessels = new Set<string>(world.replenishingEmptyVessels);
  const serviceableEmptyVessels = new Set<string>(world.replenishingServiceableEmptyVessels);
  const craftedSealedFilledVessels = new Set<string>();
  const factoryFreshItems = new Set<string>();
  const factoryFullCells = new Set<string>();
  const liquids = new Set<string>();
  const pourableLiquids = new Set<string>();
  const itemQueue: string[] = [];
  const pendingRecipes = new Set<string>();
  const doneRecipes = new Set<string>();
  const uncondKnown = new Set<string>(state.unconditionalNonSkillKnowledge);
  const bestUncondQualities = new Map<string, number>();
  const helpers = createUncondReplenishHelpers({ index, world, state, items, pristineItems });

  const enqueueExecutable = (recipeIds: readonly string[] | undefined) => {
    for (const rId of recipeIds ?? []) {
      if (state.executableRecipes.has(rId) && !doneRecipes.has(rId)) {
        pendingRecipes.add(rId);
      }
    }
  };

  const addLiquid = (liquid: string, pourable: boolean) => {
    let newlyAdded = false;
    if (!liquids.has(liquid)) {
      liquids.add(liquid);
      newlyAdded = true;
    }
    if (pourable && !pourableLiquids.has(liquid)) {
      pourableLiquids.add(liquid);
      newlyAdded = true;
    }
    if (newlyAdded) {
      enqueueExecutable(index.recipesByInputLiquid.get(liquid));
    }
  };

  const enqueueConsumableDeviceRecipes = (id: string) => {
    for (const devId of index.devicesAcceptingConsumable.get(id) ?? []) {
      const dev = index.registry.items.get(devId);
      for (const quality of Object.keys(dev?.tool?.qualities ?? {})) {
        enqueueExecutable(index.recipesByQuality.get(quality));
      }
    }
  };

  const markReplenishingEmptyVessel = (id: string) => {
    if (!emptyVessels.has(id)) {
      emptyVessels.add(id);
      enqueueExecutable(index.recipesByInputItem.get(id));
    }
    serviceableEmptyVessels.add(id);
  };

  const applyFactoryFreshVessel = (id: string, vessel: NonNullable<ItemDef['vessel']>) => {
    const init = vessel.initialContents;
    if (init.kind !== 'filled' || init.volumeMicrolitres <= EPSILON) {
      markReplenishingEmptyVessel(id);
      return;
    }
    addLiquid(init.liquid, vessel.pour !== undefined);
    const selfConsolidates =
      vessel.pour !== undefined &&
      init.volumeMicrolitres < vessel.capacityMicrolitres - EPSILON &&
      (vessel.accepts === 'any' || vessel.accepts.includes(init.liquid));
    if (selfConsolidates) {
      markReplenishingEmptyVessel(id);
    } else if (vessel.pour === undefined && !craftedSealedFilledVessels.has(id)) {
      craftedSealedFilledVessels.add(id);
      enqueueExecutable(index.recipesByInputItem.get(id));
    }
  };

  const applyFactoryFreshEffects = (id: string) => {
    const def = index.registry.items.get(id);
    if (def?.consumable !== undefined && !factoryFullCells.has(id)) {
      factoryFullCells.add(id);
      enqueueConsumableDeviceRecipes(id);
    }
    if (def?.vessel !== undefined) {
      applyFactoryFreshVessel(id, def.vessel);
    }
  };

  const noteItemUpgrades = (id: string, pristine: boolean, factoryFresh: boolean) => {
    const newlyPristine = pristine && !pristineItems.has(id);
    if (newlyPristine) {
      pristineItems.add(id);
    }
    const newlyFactoryFresh = factoryFresh && pristine && !factoryFreshItems.has(id);
    if (newlyFactoryFresh) {
      factoryFreshItems.add(id);
      applyFactoryFreshEffects(id);
    }
    return { newlyPristine, newlyFactoryFresh };
  };

  const addItem = (id: string | undefined, pristine = true, factoryFresh = true) => {
    if (id === undefined || !state.items.has(id)) {
      return;
    }
    const { newlyPristine, newlyFactoryFresh } = noteItemUpgrades(id, pristine, factoryFresh);
    const alreadySeen = items.has(id);
    if (!alreadySeen) {
      items.add(id);
      itemQueue.push(id);
      enqueueExecutable(index.recipesByInputItem.get(id));
      enqueueConsumableDeviceRecipes(id);
    } else if (newlyFactoryFresh) {
      itemQueue.push(id);
    }
    if (!alreadySeen || newlyPristine) {
      enqueueReplenishingToolAndBookEffects({
        index,
        state,
        helpers,
        id,
        items,
        itemQueue,
        uncondKnown,
        bestUncondQualities,
        enqueueExecutable,
        addItem,
      });
    }
  };

  for (const liq of world.replenishingLiquids) {
    addLiquid(liq, world.replenishingPourableLiquids.has(liq));
  }
  for (const liq of world.replenishingPourableLiquids) {
    addLiquid(liq, true);
  }
  for (const id of world.replenishingItems) {
    addItem(id, world.replenishingPristineItems.has(id), false);
  }
  enqueueExecutable(index.recipesNoInputs);

  while (itemQueue.length > 0 || pendingRecipes.size > 0) {
    while (itemQueue.length > 0) {
      const nextId = itemQueue.pop()!;
      propagateReplenishingItem({
        index,
        world,
        state,
        helpers,
        itemId: nextId,
        factoryFresh: factoryFreshItems.has(nextId),
        items,
        emptyVessels,
        craftedSealedFilledVessels,
        add: addItem,
      });
    }
    if (pendingRecipes.size > 0) {
      drainPendingReplenishingRecipes({
        index,
        world,
        state,
        uncondKnown,
        pendingRecipes,
        doneRecipes,
        scopeRecipeMap,
        items,
        emptyVessels,
        craftedSealedFilledVessels,
        factoryFullCells,
        pourableLiquids,
        addItem,
      });
    }
  }
  return {
    items,
    pristineItems,
    emptyVessels,
    serviceableEmptyVessels,
    craftedSealedFilledVessels,
    factoryFullCells,
    liquids,
    pourableLiquids,
  };
};

const sumLiquidWithoutKey = (bySource: ReadonlyMap<string, number> | undefined, skipKey: string): number => {
  if (!bySource) {
    return 0;
  }
  let sum = 0;
  for (const [key, v] of bySource) {
    if (key === skipKey) {
      continue;
    }
    if (v === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    sum = Math.min(MAX_LIQUID_MICROLITRES, sum + v);
  }
  return sum;
};

const replaceLiquidSourceContribution = (params: {
  readonly contributions: Map<string, Map<string, number>>;
  readonly totals: Map<string, number>;
  readonly liquid: string;
  readonly sourceKey: string;
  readonly volumeMicrolitres: number;
}): boolean => {
  const { contributions, totals, liquid, sourceKey, volumeMicrolitres } = params;
  let bySource = contributions.get(liquid);
  if (!bySource) {
    if (volumeMicrolitres <= 0) {
      return false;
    }
    bySource = new Map();
    contributions.set(liquid, bySource);
  }
  const prevSource = bySource.get(sourceKey) ?? 0;
  if (Math.abs(volumeMicrolitres - prevSource) <= EPSILON) {
    return false;
  }
  if (volumeMicrolitres <= 0) {
    bySource.delete(sourceKey);
  } else {
    bySource.set(sourceKey, volumeMicrolitres);
  }
  const prevTotal = totals.get(liquid) ?? 0;
  const nextTotal = sumSourceContributions(bySource);
  totals.set(liquid, nextTotal);
  return Math.abs(nextTotal - prevTotal) > EPSILON;
};

const collectProducedVesselLiquids = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
): Set<string> => {
  const liquids = new Set<string>(state.uncoveredVehicleLiquids);
  for (const [liq, vol] of world.vehicleTankLiquidVolumeMicrolitres) {
    if (vol > EPSILON && hasReachablePourableVesselForLiquid(index, world, state, liq)) {
      liquids.add(liq);
    }
  }
  for (const itemId of state.freshlyProducedItems) {
    const vessel = index.registry.items.get(itemId)?.vessel;
    if (
      vessel?.pour !== undefined &&
      vessel.initialContents.kind === 'filled' &&
      vessel.initialContents.volumeMicrolitres > 0
    ) {
      liquids.add(vessel.initialContents.liquid);
    }
  }
  for (const [itemId, repaired] of state.repairedFilledVesselLiquids) {
    if (index.registry.items.get(itemId)?.vessel?.pour === undefined) {
      continue;
    }
    for (const liq of repaired) {
      liquids.add(liq);
    }
  }
  return liquids;
};

const worldHasGeneratorAcceptingLiquid = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  liquid: string,
): boolean => {
  const accepts = (furnId: string): boolean => {
    const devId = index.registry.furniture.get(furnId)?.power?.device;
    const dev = devId === undefined ? undefined : index.registry.powerDevices.get(devId);
    return dev?.kind === 'generator' && dev.tank?.liquid === liquid;
  };
  for (const fId of world.placedFurniture) {
    if (accepts(fId)) {
      return true;
    }
  }
  for (const fId of state.craftableEntities) {
    if (accepts(fId)) {
      return true;
    }
  }
  return false;
};

const refreshSingleProducedLiquid = (params: {
  readonly refs: ClosureRefs;
  readonly view: ConstructiveClosureView;
  readonly liquid: string;
  readonly tools: boolean;
}): boolean => {
  const { refs, view, liquid, tools } = params;
  const { index, world, state, worklist } = refs;
  const needPowerVolume = tools && worldHasGeneratorAcceptingLiquid(index, world, state, liquid);
  if (!needPowerVolume && state.filledLiquids.has(liquid)) {
    return false;
  }
  let changed = false;
  if (!needPowerVolume) {
    const reachRes = solveConstructiveMaxTarget({
      index,
      world,
      state: view,
      directOnly: false,
      liquidWeights: new Map([[liquid, 1]]),
      goal: 1,
      transferableLiquidsOnly: true,
    });
    noteConstructiveUnproven(state, `liquid:${liquid}`, reachRes.unproven);
    if (reachRes.value > EPSILON && !state.filledLiquids.has(liquid)) {
      state.filledLiquids.add(liquid);
      enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
      worklist.skillsDirty = true;
      worklist.powerDirty = true;
      return true;
    }
    return false;
  }
  const directRes = solveConstructiveMaxTarget({
    index,
    world,
    state: view,
    directOnly: true,
    liquidWeights: new Map([[liquid, 1]]),
    goal: Number.POSITIVE_INFINITY,
    transferableLiquidsOnly: true,
  });
  const margRes = solveConstructiveMaxTarget({
    index,
    world,
    state: view,
    directOnly: false,
    liquidWeights: new Map([[liquid, 1]]),
    goal: Number.POSITIVE_INFINITY,
    transferableLiquidsOnly: true,
  });
  noteConstructiveUnproven(state, `liquid:${liquid}`, directRes.unproven || margRes.unproven);
  if (margRes.value > EPSILON && !state.filledLiquids.has(liquid)) {
    state.filledLiquids.add(liquid);
    enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
    worklist.skillsDirty = true;
    worklist.powerDirty = true;
    changed = true;
  }

  const directBase = sumLiquidWithoutKey(state.directLiquidContributions.get(liquid), 'craftedVessels:joint');
  const directExtra =
    directRes.value === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, directRes.value - directBase);
  const margBase = sumLiquidWithoutKey(state.liquidContributions.get(liquid), 'craftedVessels:joint');
  const margExtra =
    margRes.value === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, margRes.value - margBase);

  const directChanged = replaceLiquidSourceContribution({
    contributions: state.directLiquidContributions,
    totals: state.directLiquidVolumeMicrolitres,
    liquid,
    sourceKey: 'craftedVessels:joint',
    volumeMicrolitres: directExtra,
  });
  const margChanged = replaceLiquidSourceContribution({
    contributions: state.liquidContributions,
    totals: state.liquidVolumeMicrolitres,
    liquid,
    sourceKey: 'craftedVessels:joint',
    volumeMicrolitres: margExtra,
  });
  if (directChanged || margChanged) {
    enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
    worklist.powerDirty = true;
    worklist.skillsDirty = true;
    changed = true;
  }
  return changed;
};

const refreshProducedVesselLiquids = (
  refs: ClosureRefs,
  tools: boolean,
  preserveSoleItems?: ReadonlySet<string>,
): boolean => {
  const { index, world, state } = refs;
  const producedLiquids = collectProducedVesselLiquids(index, world, state);
  if (producedLiquids.size === 0) {
    return false;
  }
  const view = toConstructiveView(state, preserveSoleItems);
  let changed = false;
  for (const liquid of producedLiquids) {
    if (refreshSingleProducedLiquid({ refs, view, liquid, tools })) {
      changed = true;
    }
  }
  return changed;
};

const refreshToolMultiplicity = (
  refs: ClosureRefs,
  itemId: string,
  def: ItemDef,
  preserveSoleItems?: ReadonlySet<string>,
): boolean => {
  const { index, world, state } = refs;
  const qualityEntries = Object.entries(def.tool?.qualities ?? {});
  if (qualityEntries.length === 0 || !toolCanBeUsableInClosure(index, world, state, itemId)) {
    return false;
  }
  const needsMulti = qualityEntries.some(
    ([quality, level]) => topTwoExcluding(state.handheldTopTwo, quality, itemId) < level,
  );
  if (!(needsMulti && hasMultipleItemCopies({ index, world, state, itemId, preserveSoleItems }))) {
    return false;
  }
  let changed = false;
  for (const [quality, level] of qualityEntries) {
    if (recordTopTwo(state.handheldTopTwo, quality, { owner: itemId, level, multipleCopies: true })) {
      enqueueQualityDependents(refs, quality);
      changed = true;
    }
  }
  return changed;
};

const refreshCableCaps = (refs: ClosureRefs, preserveSoleItems?: ReadonlySet<string>): boolean => {
  const { index, world, state, worklist } = refs;
  const nextDirectCables = computeCableCount({ index, world, state, directOnly: true, preserveSoleItems });
  const nextMarginalCables = computeCableCount({ index, world, state, directOnly: false, preserveSoleItems });
  if (nextDirectCables === state.lastDirectCableCount && nextMarginalCables === state.lastMarginalCableCount) {
    return false;
  }
  state.lastDirectCableCount = nextDirectCables;
  state.lastMarginalCableCount = nextMarginalCables;
  worklist.powerDirty = true;
  return true;
};

const refreshWorkstationMultiplicity = (refs: ClosureRefs, preserveSoleItems?: ReadonlySet<string>): boolean => {
  const { index, world, state, worklist } = refs;
  let changed = false;
  for (const entityId of state.craftableEntities) {
    if (state.multiCopyEntities.has(entityId)) {
      continue;
    }
    const def = index.registry.furniture.get(entityId);
    if (!def?.workstation) {
      continue;
    }
    const needsMulti = Object.entries(def.workstation.qualities).some(
      ([q, level]) => topTwoExcluding(state.workstationTopTwo, q, entityId) < level,
    );
    if (needsMulti && hasMultipleFurnitureCopies({ index, world, state, furnitureId: entityId, preserveSoleItems })) {
      worklist.workstationsDirty = true;
      changed = true;
    }
  }
  return changed;
};

const refreshCraftedCaps = (refs: ClosureRefs, tools: boolean, preserveSoleItems?: ReadonlySet<string>): boolean => {
  const { index, world, state, worklist } = refs;
  if (!tools) {
    return refreshProducedVesselLiquids(refs, false, preserveSoleItems);
  }
  if (
    state.capSensitiveItems.size === 0 &&
    state.craftableEntities.size === 0 &&
    collectProducedVesselLiquids(index, world, state).size === 0
  ) {
    return false;
  }
  state.replenishing = computeReplenishingPool(index, world, state, worklist.scopeRecipeMap);
  let changed = refreshProducedVesselLiquids(refs, true, preserveSoleItems);
  let hasCapSensitiveCable = false;
  for (const itemId of state.capSensitiveItems) {
    const def = index.registry.items.get(itemId);
    if (!def) {
      continue;
    }
    if (def.cable !== undefined) {
      hasCapSensitiveCable = true;
    }
    changed = refreshToolMultiplicity(refs, itemId, def, preserveSoleItems) || changed;
  }
  if (hasCapSensitiveCable && refreshCableCaps(refs, preserveSoleItems)) {
    changed = true;
  }
  return refreshWorkstationMultiplicity(refs, preserveSoleItems) || changed;
};

// ---- Power & charger integration ----

const computeCableCount = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly directOnly: boolean;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): number => {
  const { index, world, state, directOnly, preserveSoleItems } = params;
  const weights = new Map<string, number>();
  for (const cableId of index.cableItems) {
    if (!state.items.has(cableId)) {
      continue;
    }
    if (state.replenishing.items.has(cableId)) {
      state.constructiveUnproven.delete(`cables:${directOnly ? 'direct' : 'marginal'}`);
      return Number.POSITIVE_INFINITY;
    }
    weights.set(cableId, 1);
  }
  if (weights.size === 0) {
    state.constructiveUnproven.delete(`cables:${directOnly ? 'direct' : 'marginal'}`);
    return 0;
  }
  const res = solveConstructiveMaxTarget({
    index,
    world,
    state: toConstructiveView(state, preserveSoleItems),
    directOnly,
    itemWeights: weights,
    goal: Number.POSITIVE_INFINITY,
  });
  noteConstructiveUnproven(state, `cables:${directOnly ? 'direct' : 'marginal'}`, res.unproven);
  return res.value;
};

const computeDirectPlacedCableCount = (index: StaticReachabilityIndex, world: WorldSources): number => {
  let total = 0;
  for (const cableId of index.cableItems) {
    if (world.replenishingItems.has(cableId)) {
      return Number.POSITIVE_INFINITY;
    }
    const cap = world.directFiniteItemCaps.get(cableId) ?? 0;
    if (cap === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total = Math.min(MAX_FINITE_COPIES, total + cap);
  }
  return total;
};

const powerWitnessSignaturesChanged = (prev: PowerEvaluation, next: PowerEvaluation): boolean => {
  const prevMap = prev.witnessesByFurniture;
  const nextMap = next.witnessesByFurniture;
  if (!nextMap) {
    return false;
  }
  if (!prevMap || prevMap.size !== nextMap.size) {
    return true;
  }
  for (const [furnId, nextList] of nextMap) {
    const prevList = prevMap.get(furnId);
    if (!prevList || prevList.length !== nextList.length) {
      return true;
    }
    for (let i = 0; i < nextList.length; i += 1) {
      if (
        prevList[i]!.id !== nextList[i]!.id ||
        Math.abs(prevList[i]!.maxCoverGameSeconds - nextList[i]!.maxCoverGameSeconds) > EPSILON
      ) {
        return true;
      }
    }
  }
  return false;
};

const witnessSatisfiesSurvivingCounts = (
  surviving: ReadonlyMap<string, number> | undefined,
  neededCounts: ReadonlyMap<string, number>,
): boolean => {
  if (!surviving) {
    return false;
  }
  for (const [fId, need] of neededCounts) {
    if ((surviving.get(fId) ?? 0) < need) {
      return false;
    }
  }
  return true;
};

const survivingFurnitureSatisfied = (
  baseRes: ConstructiveBundleResult,
  relevantSurviving: readonly string[],
): boolean => {
  const { frontierWitnesses } = baseRes;
  if (!frontierWitnesses || frontierWitnesses.length === 0 || frontierWitnesses.length !== baseRes.liquidMaps.length) {
    return false;
  }
  const neededCounts = new Map<string, number>();
  for (const fId of relevantSurviving) {
    neededCounts.set(fId, (neededCounts.get(fId) ?? 0) + 1);
  }
  return frontierWitnesses.every((bucket) =>
    bucket.some((witness) => witnessSatisfiesSurvivingCounts(witness.survivingFurniture, neededCounts)),
  );
};

const buildBundleBaseKey = (req: ConstructedBundleRequest): string => {
  const entitiesKey = [...req.requiredCraftedEntities].sort(compareCodeUnits).join(',');
  const choicesKey = [...req.chosenChoices]
    .map((c) => `${c.group}:${c.variant}:${c.minCount ?? 1}`)
    .sort(compareCodeUnits)
    .join(',');
  const liquidsKey = [...req.neededLiquids].sort(compareCodeUnits).join(',');
  const servicePartsKey =
    req.requiredServicePartRequirements === undefined
      ? [...(req.requiredServiceParts ?? [])].sort(compareCodeUnits).join(',')
      : serializePartRequirements(req.requiredServicePartRequirements);
  const serviceQualsKey = Object.entries(req.requiredServiceQualities ?? {})
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([q, lvl]) => `${q}=${lvl}`)
    .join(',');
  return `${entitiesKey}|${req.cablesNeeded}|${choicesKey}|${liquidsKey}|${servicePartsKey}|${serviceQualsKey}`;
};

const createMemoizedBundleResolver = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  view: ConstructiveClosureView,
  segments?: readonly PowerPhaseSegment[] | undefined,
): ((req: ConstructedBundleRequest) => ConstructedBundleResolution) => {
  const solveBundle = createConstructiveBundleSession({ index, world, state: view, segments });
  const baseCache = new Map<string, ConstructiveBundleResult>();
  const fullCache = new Map<string, ConstructedBundleResolution>();
  return (req) => {
    const baseKey = buildBundleBaseKey(req);
    let baseRes = baseCache.get(baseKey);
    if (baseRes === undefined) {
      baseRes = solveBundle({
        requiredCraftedEntities: req.requiredCraftedEntities,
        cablesNeeded: req.cablesNeeded,
        lockedChoices: req.chosenChoices,
        neededLiquids: req.neededLiquids,
        requiredServiceParts: req.requiredServiceParts,
        requiredServicePartRequirements: req.requiredServicePartRequirements,
        requiredServiceQualities: req.requiredServiceQualities,
      });
      baseCache.set(baseKey, baseRes);
    }
    const rawSurviving = req.requiredSurvivingFurniture;
    if (!(baseRes.feasible && rawSurviving && rawSurviving.length > 0)) {
      return baseRes;
    }
    const destructible = baseRes.destructibleFurnitureInCone;
    const relevantSurviving = destructible
      ? rawSurviving.filter((fId) => destructible.has(fId)).sort(compareCodeUnits)
      : [...rawSurviving].sort(compareCodeUnits);
    if (relevantSurviving.length === 0) {
      return baseRes;
    }
    if (!baseRes.unproven && survivingFurnitureSatisfied(baseRes, relevantSurviving)) {
      return baseRes;
    }
    const fullKey = `${baseKey}|${relevantSurviving.join(',')}`;
    const cachedFull = fullCache.get(fullKey);
    if (cachedFull !== undefined) {
      return cachedFull;
    }
    const res = solveBundle({
      requiredCraftedEntities: req.requiredCraftedEntities,
      cablesNeeded: req.cablesNeeded,
      lockedChoices: req.chosenChoices,
      neededLiquids: req.neededLiquids,
      requiredServiceParts: req.requiredServiceParts,
      requiredServicePartRequirements: req.requiredServicePartRequirements,
      requiredServiceQualities: req.requiredServiceQualities,
      requiredSurvivingFurniture: relevantSurviving,
    });
    fullCache.set(fullKey, res);
    return res;
  };
};

const bestChargedFillForItem = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  itemId: string,
  capacity: number,
): number => {
  const baseFill = state.baseMaxConsumableFill.get(itemId) ?? 0;
  let bestFill = baseFill;
  for (const chargerId of index.chargersAcceptingCell.get(itemId) ?? []) {
    const cover = state.power.maxCoverGameSecondsByFurniture.get(chargerId) ?? 0;
    if (cover <= 0) {
      continue;
    }
    const added = chargerAddedChargeUnits(index.registry, chargerId, itemId, cover);
    bestFill = Math.max(bestFill, Math.min(capacity, baseFill + added));
  }
  return bestFill;
};

const rechargeReachableBatteries = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  worklist: ClosureWorklist,
): boolean => {
  if (state.power.operationalChargers.size === 0) {
    return false;
  }
  let changed = false;
  for (const itemId of state.items) {
    const def = index.registry.items.get(itemId);
    if (!def?.consumable?.rechargeable) {
      continue;
    }
    const bestFill = bestChargedFillForItem(index, state, itemId, def.consumable.capacity);
    if (raiseConsumableFill({ index, state, worklist, itemId, fill: bestFill, isBase: false })) {
      changed = true;
    }
  }
  return changed;
};

const maxRepairCeilingForItem = (index: StaticReachabilityIndex, state: ClosureState, itemId: string): number => {
  let best = 0;
  for (const rId of index.recipesByRepairTargetItem.get(itemId) ?? []) {
    if (!state.executableRecipes.has(rId)) {
      continue;
    }
    const r = index.registry.recipes.get(rId);
    if (r && isItemRepairRecipe(r) && 'item' in r.result && r.result.item === itemId) {
      best = Math.max(best, safeRepairCeiling(index, r));
    }
  }
  return best;
};

const computeMaxItemConditionMap = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
): Map<string, ConditionUpperBound> => {
  const out = new Map<string, ConditionUpperBound>();
  for (const itemId of state.items) {
    if (state.pristineItems.has(itemId)) {
      out.set(itemId, { max: 1, inclusive: true });
      continue;
    }
    let best: ConditionUpperBound = state.maxHousingItemCondition.get(itemId) ?? { max: 0, inclusive: true };
    const repairCeiling = maxRepairCeilingForItem(index, state, itemId);
    if (repairCeiling > 0 && betterConditionUpperBound(best, { max: repairCeiling, inclusive: true })) {
      best = { max: repairCeiling, inclusive: true };
    }
    for (const bin of world.damagedItemBins.get(itemId) ?? []) {
      const candidate: ConditionUpperBound = {
        max: bin.maxCondition ?? bin.condition,
        inclusive: bin.maxInclusive !== false,
      };
      if (betterConditionUpperBound(best, candidate)) {
        best = candidate;
      }
    }
    out.set(itemId, best);
  }
  return out;
};

const collectPowerTransferableLiquids = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
): { readonly powerFilledLiquids: Set<string>; readonly craftableVesselLiquids: Set<string> } => {
  const rawCraftableVesselLiquids = collectProducedVesselLiquids(index, world, state);
  const powerFilledLiquids = new Set<string>(state.replenishing.pourableLiquids);
  for (const [liq, vol] of state.liquidVolumeMicrolitres) {
    if (vol > EPSILON) {
      powerFilledLiquids.add(liq);
    }
  }
  const craftableVesselLiquids = new Set<string>();
  for (const emb of state.exclusiveEmbeddedLiquids.values()) {
    if (emb.volumeMicrolitres > EPSILON) {
      powerFilledLiquids.add(emb.liquid);
      craftableVesselLiquids.add(emb.liquid);
    }
  }
  for (const liq of rawCraftableVesselLiquids) {
    if (powerFilledLiquids.has(liq)) {
      craftableVesselLiquids.add(liq);
    }
  }
  return { powerFilledLiquids, craftableVesselLiquids };
};

const stepClosurePower = (refs: ClosureRefs, preserveSoleItems?: ReadonlySet<string>): boolean => {
  const { index, world, state, worklist } = refs;
  state.replenishing = computeReplenishingPool(index, world, state, worklist.scopeRecipeMap);
  const prevPower = state.power;
  const prevCover = prevPower.maxCoverGameSecondsByFurniture;
  const directCableCount = computeCableCount({ index, world, state, directOnly: true, preserveSoleItems });
  const cableCount = computeCableCount({ index, world, state, directOnly: false, preserveSoleItems });
  const directPlacedCableCount = computeDirectPlacedCableCount(index, world);
  const hasCraftableCables = [...index.cableItems].some(
    (cableId) =>
      state.items.has(cableId) && (state.craftableItems.has(cableId) || state.freshlyProducedItems.has(cableId)),
  );
  const { powerFilledLiquids, craftableVesselLiquids } = collectPowerTransferableLiquids(index, world, state);
  const maxItemCondition = computeMaxItemConditionMap(index, world, state);
  const constructiveView = toConstructiveView(state, preserveSoleItems);
  const resolveConstructedBundle = createMemoizedBundleResolver(index, world, constructiveView, refs.powerSegments);
  state.lastDirectCableCount = directCableCount;
  state.lastMarginalCableCount = cableCount;
  const nextPower = evaluatePowerState({
    registry: index.registry,
    index,
    segments: refs.powerSegments,
    directPlacedBlocks: world.directPlacedBlocks,
    powerWorld: world.powerWorld,
    craftableEntities: state.craftableEntities,
    reachableItems: state.items,
    maxItemCondition,
    soleHousingSource: state.soleHousingSource,
    filledLiquids: powerFilledLiquids,
    liquidVolumeMicrolitres: state.liquidVolumeMicrolitres,
    directLiquidVolumeMicrolitres: state.directLiquidVolumeMicrolitres,
    exclusiveEmbeddedLiquids: [...state.exclusiveEmbeddedLiquids.values()],
    lootRollBudgets: world.lootRollBudgets,
    placementChoiceGroups: world.placementChoiceGroups,
    skills: state.skills,
    canMeetQualities: (qualities) => recoveryQualitiesMet(state, qualities),
    cableCount,
    directCableCount,
    directPlacedCableCount,
    hasCraftableCables,
    craftableVesselLiquids,
    resolveConstructedBundle,
  });
  let changed =
    nextPower.operationalMachines.size !== prevPower.operationalMachines.size ||
    nextPower.operationalChargers.size !== prevPower.operationalChargers.size ||
    powerWitnessSignaturesChanged(prevPower, nextPower);
  let coverIncreased = false;
  for (const [furnId, cover] of nextPower.maxCoverGameSecondsByFurniture) {
    if (cover > (prevCover.get(furnId) ?? 0) + EPSILON) {
      changed = true;
      coverIncreased = true;
      worklist.skillsDirty = true;
      worklist.craftedCapsDirty = true;
      const stationId = index.registry.furniture.get(furnId)?.workstation?.id;
      if (stationId !== undefined) {
        enqueueScopedRecipes(worklist, index.recipesByWorkstation.get(stationId));
      }
    }
  }
  state.power = nextPower;
  if (changed) {
    worklist.skillsDirty = true;
    worklist.deferredWitnessDirty = true;
  }
  if (
    coverIncreased &&
    (hasCraftableCables ||
      [...state.craftableEntities].some((entId) => index.registry.furniture.get(entId)?.power !== undefined))
  ) {
    worklist.powerDirty = true;
  }
  rebuildWorkstations(index, world, state, worklist);
  worklist.workstationsDirty = false;
  if (rechargeReachableBatteries(index, state, worklist)) {
    changed = true;
    worklist.skillsDirty = true;
    worklist.deferredWitnessDirty = true;
  }
  return changed;
};

// ---- Incremental skill unlocks & recipe execution ----

const advanceSkillUnlocks = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  worklist: ClosureWorklist,
): boolean => {
  const { registry } = index;
  let changed = false;
  for (const [role, entries] of index.recipesBySkillUnlock) {
    const unclaimed = !claimed(registry.skills, role);
    const level = unclaimed ? Number.POSITIVE_INFINITY : (state.skills.get(role) ?? SKILL_LEVEL_MIN);
    let cursor = worklist.skillUnlockCursor.get(role) ?? 0;
    while (cursor < entries.length && entries[cursor]!.level <= level) {
      const recipeId = entries[cursor]!.recipe;
      cursor += 1;
      if (!worklist.scopeRecipeMap.has(recipeId)) {
        continue;
      }
      if (!state.knowledge.has(recipeId)) {
        state.knowledge.add(recipeId);
        worklist.pendingRecipes.add(recipeId);
        changed = true;
      }
    }
    worklist.skillUnlockCursor.set(role, cursor);
  }
  return changed;
};

const applyExecutedRecipeOutput = (refs: ClosureRefs, recipe: RecipeDef, allowBooks: boolean): boolean => {
  const { index, world, state, worklist } = refs;
  if ('item' in recipe.result) {
    return addItemToState({
      index,
      world,
      state,
      worklist,
      itemId: recipe.result.item,
      allowBooks,
      fromCraftOrRecovery: true,
      fromCraft: true,
    });
  }
  if ('entity' in recipe.result && !state.craftableEntities.has(recipe.result.entity)) {
    const entityId = recipe.result.entity;
    state.craftableEntities.add(entityId);
    worklist.pendingFurniture.add(entityId);
    enqueueScopedRecipes(worklist, index.recipesByRepairTargetEntity.get(entityId));
    const def = index.registry.furniture.get(entityId);
    if (def?.power) {
      worklist.powerDirty = true;
      worklist.craftedCapsDirty = true;
    }
    if (def?.workstation) {
      worklist.workstationsDirty = true;
    }
    return true;
  }
  if ('block' in recipe.result && !state.craftableBlocks.has(recipe.result.block)) {
    const blockId = recipe.result.block;
    state.craftableBlocks.add(blockId);
    worklist.pendingBlocks.add(blockId);
    enqueueScopedRecipes(worklist, index.recipesByRepairTargetBlock.get(blockId));
    return true;
  }
  if ('boarding' in recipe.result && !state.craftableBoardings.has(recipe.result.boarding)) {
    state.craftableBoardings.add(recipe.result.boarding);
    return true;
  }
  return false;
};

const requiredBooksForRecipeAt = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: JointWitnessState;
  readonly recipe: RecipeDef;
  readonly skills: ReadonlyMap<string, number>;
  readonly learnedRecipes?: ReadonlySet<string> | undefined;
}): readonly string[] | undefined => {
  const { index, state, recipe, skills, learnedRecipes } = params;
  if (
    state.unconditionalNonSkillKnowledge.has(recipe.id) ||
    learnedRecipes?.has(recipe.id) ||
    skillUnlockMetAt(index.registry, recipe, skills)
  ) {
    return undefined;
  }
  if (!state.allowBooks) {
    return [];
  }
  return (index.booksByRecipe.get(recipe.id) ?? []).filter((book) => state.items.has(book));
};

const hasAnySkillAboveFloor = (state: JointWitnessState): boolean => {
  for (const [role, lvl] of state.skills) {
    if (lvl > (state.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN)) {
      return true;
    }
  }
  return false;
};

const collectExecutableRecipeList = (
  state: JointWitnessState,
  scopeRecipeMap: ReadonlyMap<string, RecipeDef>,
): RecipeDef[] => {
  const list: RecipeDef[] = [];
  for (const rId of state.executableRecipes) {
    const r = scopeRecipeMap.get(rId);
    if (r) {
      list.push(r);
    }
  }
  return list;
};

const tryFloorConstructiveWitness = (params: {
  readonly refs: JointWitnessRefs;
  readonly recipe: RecipeDef;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
  readonly options?: BoundRecipeWitnessOptions | undefined;
}): ConstructiveRecipeWitnessResult | undefined => {
  const { refs, recipe, preserveSoleItems, options } = params;
  const { index, world, state } = refs;
  const floorBooks = requiredBooksForRecipeAt({ index, state, recipe, skills: state.repeatableFloor });
  if (
    !skillsReady(index.registry, recipe.skills, state.repeatableFloor) ||
    (floorBooks !== undefined && floorBooks.length === 0)
  ) {
    return undefined;
  }
  const floorView = toConstructiveView(state, preserveSoleItems, {
    skills: state.repeatableFloor,
    unconditionalKnowledge: state.unconditionalNonSkillKnowledge,
  });
  return solveConstructiveRecipeWitness({
    index,
    world,
    state: floorView,
    recipe,
    segments: refs.powerSegments,
    requiredWorkstationFurnitureId: options?.requiredWorkstationFurnitureId,
    requiredToolItem: options?.requiredToolItem,
    allowSelfHelper: options?.allowSelfHelper,
    requiredCoexistingItem: options?.requiredCoexistingItem,
    requiredTransferableLiquid: options?.requiredTransferableLiquid,
    requiredAnyBook: floorBooks,
  });
};

const collectRelevantFiniteRoles = (
  state: JointWitnessState,
  coneTrainingRoles: ReadonlySet<string> | undefined,
): Set<string> => {
  const relevant = new Set<string>();
  for (const role of coneTrainingRoles ?? []) {
    if ((state.skills.get(role) ?? SKILL_LEVEL_MIN) > (state.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN)) {
      relevant.add(role);
    }
  }
  return relevant;
};

const verifyRecipeJointWitness = (params: {
  readonly refs: JointWitnessRefs;
  readonly recipe: RecipeDef;
  readonly getSkillEngine: () => SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
  readonly options?: BoundRecipeWitnessOptions | undefined;
  readonly skipDirectCheck?: boolean | undefined;
}): ConstructiveRecipeWitnessResult => {
  const { refs, recipe, getSkillEngine, skillView, preserveSoleItems, options, skipDirectCheck } = params;
  const { index, world, state } = refs;
  if (
    !(
      skipDirectCheck ||
      options?.requiredToolItem !== undefined ||
      options?.requiredCoexistingItem !== undefined ||
      options?.requiredTransferableLiquid !== undefined
    ) &&
    hasDirectRecipeWitness({
      index,
      world,
      recipe,
      state,
      preserveSoleItems,
      requiredWorkstationFurnitureId: options?.requiredWorkstationFurnitureId,
    })
  ) {
    return { feasible: true, unproven: false };
  }

  const floorRes = tryFloorConstructiveWitness({ refs, recipe, preserveSoleItems, options });
  if (floorRes?.feasible) {
    return { feasible: true, unproven: false };
  }
  if (!hasAnySkillAboveFloor(state)) {
    return floorRes ?? { feasible: false, unproven: false };
  }

  const fullBooks = requiredBooksForRecipeAt({ index, state, recipe, skills: state.skills });
  if (
    !skillsReady(index.registry, recipe.skills, state.skills) ||
    (fullBooks !== undefined && fullBooks.length === 0)
  ) {
    return { feasible: false, unproven: false };
  }
  const fullView = toConstructiveView(state, preserveSoleItems, {
    skills: state.skills,
    unconditionalKnowledge: state.unconditionalNonSkillKnowledge,
  });
  const optimisticRes = solveConstructiveRecipeWitness({
    index,
    world,
    state: fullView,
    recipe,
    segments: refs.powerSegments,
    requiredWorkstationFurnitureId: options?.requiredWorkstationFurnitureId,
    requiredToolItem: options?.requiredToolItem,
    allowSelfHelper: options?.allowSelfHelper,
    requiredCoexistingItem: options?.requiredCoexistingItem,
    requiredTransferableLiquid: options?.requiredTransferableLiquid,
    requiredAnyBook: fullBooks,
  });
  if (!optimisticRes.feasible) {
    return { feasible: false, unproven: optimisticRes.unproven };
  }

  const relevantFiniteRoles = collectRelevantFiniteRoles(state, optimisticRes.coneTrainingRoles);
  if (relevantFiniteRoles.size === 0) {
    return floorRes ?? { feasible: false, unproven: false };
  }

  const skillEngine = getSkillEngine();
  if (!skillEngine) {
    return floorRes ?? { feasible: false, unproven: false };
  }
  const executableRecipes = refs.getExecutableRecipes();
  return skillEngine.verifyRecipeWithTraining({
    recipe,
    state: skillView,
    executableRecipes,
    replenishing: state.replenishing,
    relevantFiniteRoles,
    requiredWorkstationFurnitureId: options?.requiredWorkstationFurnitureId,
    requiredToolItem: options?.requiredToolItem,
    requiredCoexistingItem: options?.requiredCoexistingItem,
    checkExecutionWitness: ({ skills, poolSnapshot, learnedRecipes }) => {
      const reqBooks = requiredBooksForRecipeAt({ index, state, recipe, skills, learnedRecipes });
      if (reqBooks !== undefined && reqBooks.length === 0) {
        return { feasible: false, unproven: false };
      }
      const execView = toConstructiveView(state, preserveSoleItems, {
        skills,
        unconditionalKnowledge: state.unconditionalNonSkillKnowledge,
      });
      return solveConstructiveRecipeWitness({
        index,
        world,
        state: execView,
        recipe,
        segments: refs.powerSegments,
        requiredWorkstationFurnitureId: options?.requiredWorkstationFurnitureId,
        requiredToolItem: options?.requiredToolItem,
        allowSelfHelper: options?.allowSelfHelper,
        requiredCoexistingItem: options?.requiredCoexistingItem,
        requiredTransferableLiquid: options?.requiredTransferableLiquid,
        requiredAnyBook: reqBooks,
        initialPoolOverride: poolSnapshot,
      });
    },
  });
};

const solveServiceBundleAtView = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly view: ConstructiveClosureView;
  readonly query: BoundServiceWitnessQuery;
  readonly initialPoolOverride?: ResidualWorldPoolSnapshot | undefined;
}) =>
  solveConstructiveBundle({
    index: params.index,
    world: params.world,
    state: params.view,
    requiredCraftedEntities: [],
    cablesNeeded: 0,
    lockedChoices: [],
    neededLiquids: new Set(),
    requiredLiquids: params.query.neededLiquids,
    neededTransferableLiquids: params.query.neededTransferableLiquids,
    requiredRepairedBrokenVessel: params.query.requiredRepairedBrokenVessel,
    requiredEmbeddedLiquidRecovery: params.query.requiredEmbeddedLiquidRecovery,
    requiredPresentFurniture: params.query.requiredFurniture,
    requiredRemovableFurniture: params.query.requiredRemovableFurniture,
    requiredServiceParts: params.query.requiredParts,
    requiredServicePartRequirements: params.query.requiredPartRequirements,
    requiredServiceQualities: params.query.requiredQualities,
    excludeFurnitureFromServiceQualities: params.query.excludeFurnitureFromServiceQualities,
    requiredToolItem: params.query.requiredToolItem,
    requiredToolFuel: params.query.requiredToolFuel,
    allowBrokenRequiredTool: params.query.allowBrokenRequiredTool,
    preliminaryServiceStages: params.query.preliminaryServiceStages,
    requiredVehicleOutcomes: params.query.requiredVehicleOutcomes,
    requiredVehiclePeels: params.query.requiredVehiclePeels,
    requiredTargetVehiclePeels: params.query.requiredTargetVehiclePeels,
    requiredSurvivingVehicleOutcomes: params.query.requiredSurvivingVehicleOutcomes,
    requiredSurvivingVehicleFittings: params.query.requiredSurvivingVehicleFittings,
    requiredActorTypes: params.query.requiredActorTypes,
    requiredBoardings: params.query.requiredBoardings,
    requiredDoorLocks: params.query.requiredDoorLocks,
    requiredLockedDoorFurniture: params.query.requiredLockedDoorFurniture,
    requiredUnlockedKeyedDoors: params.query.requiredUnlockedKeyedDoors,
    requiredEmptyVessels: params.query.requiredEmptyVessels,
    requiredReceivableVehicleTank: params.query.requiredReceivableVehicleTank,
    requiredCutTool: params.query.requiredCutTool,
    requiredIgniterCycles: params.query.requiredIgniterCycles,
    initialPoolOverride: params.initialPoolOverride,
  });

const collectServiceRelevantFiniteRoles = (
  registry: Registry,
  state: JointWitnessState,
  requiredSkills: Readonly<Record<string, number>>,
  coneTrainingRoles: ReadonlySet<string> | undefined,
): Set<string> => {
  const roles = collectRelevantFiniteRoles(state, coneTrainingRoles);
  for (const role of Object.keys(requiredSkills)) {
    if (
      claimed(registry.skills, role) &&
      (state.skills.get(role) ?? SKILL_LEVEL_MIN) > (state.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN)
    ) {
      roles.add(role);
    }
  }
  return roles;
};

const queryAllowsDirectHousingShortcut = (query: BoundServiceWitnessQuery): boolean =>
  query.requiredToolItem === undefined &&
  query.excludeFurnitureFromServiceQualities === undefined &&
  (query.requiredToolFuel ?? 0) <= 0 &&
  !query.allowBrokenRequiredTool &&
  query.requiredFurniture?.length === 1 &&
  (query.requiredRemovableFurniture?.length ?? 0) === 0 &&
  (query.requiredPartRequirements?.length ?? 0) === 0 &&
  (query.preliminaryServiceStages?.length ?? 0) === 0 &&
  (query.requiredVehicleOutcomes?.length ?? 0) === 0 &&
  (query.requiredVehiclePeels?.length ?? 0) === 0 &&
  (query.neededLiquids?.size ?? 0) === 0 &&
  (query.neededTransferableLiquids?.size ?? 0) === 0 &&
  query.requiredRepairedBrokenVessel === undefined &&
  query.requiredEmbeddedLiquidRecovery === undefined &&
  (query.requiredActorTypes?.length ?? 0) === 0 &&
  (query.requiredBoardings?.length ?? 0) === 0 &&
  (query.requiredDoorLocks?.length ?? 0) === 0 &&
  (query.requiredLockedDoorFurniture?.length ?? 0) === 0 &&
  (query.requiredUnlockedKeyedDoors?.length ?? 0) === 0 &&
  (query.requiredEmptyVessels?.length ?? 0) === 0 &&
  query.requiredReceivableVehicleTank === undefined &&
  query.requiredCutTool === undefined &&
  query.requiredIgniterCycles === undefined;

const toSkillServiceTarget = (query: BoundServiceWitnessQuery): SkillServiceTarget => ({
  requiredFurniture: query.requiredFurniture,
  requiredRemovableFurniture: query.requiredRemovableFurniture,
  requiredParts: query.requiredParts,
  requiredPartRequirements: query.requiredPartRequirements,
  requiredQualities: query.requiredQualities,
  requiredToolItem: query.requiredToolItem,
  preliminaryServiceStages: query.preliminaryServiceStages,
  requiredVehicleOutcomes: query.requiredVehicleOutcomes,
  requiredVehiclePeels: query.requiredVehiclePeels,
  requiredSurvivingVehicleFittings: query.requiredSurvivingVehicleFittings,
  neededLiquids: query.neededLiquids,
  neededTransferableLiquids: query.neededTransferableLiquids,
  requiredRepairedBrokenVessel: query.requiredRepairedBrokenVessel,
  requiredEmbeddedLiquidRecovery: query.requiredEmbeddedLiquidRecovery,
  requiredActorTypes: query.requiredActorTypes,
  requiredBoardings: query.requiredBoardings,
  requiredDoorLocks: query.requiredDoorLocks,
  requiredLockedDoorFurniture: query.requiredLockedDoorFurniture,
  requiredUnlockedKeyedDoors: query.requiredUnlockedKeyedDoors,
  requiredEmptyVessels: query.requiredEmptyVessels,
  requiredReceivableVehicleTank: query.requiredReceivableVehicleTank,
  requiredCutTool: query.requiredCutTool,
  requiredIgniterCycles: query.requiredIgniterCycles,
});

const tryServiceFloorWitness = (params: {
  readonly refs: JointWitnessRefs;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
  readonly query: BoundServiceWitnessQuery;
}): { readonly feasible: boolean; readonly unproven: boolean } | undefined => {
  const { refs, preserveSoleItems, query } = params;
  const { index, world, state } = refs;
  if (!skillsReady(index.registry, query.requiredSkills, state.repeatableFloor)) {
    return undefined;
  }
  if (
    queryAllowsDirectHousingShortcut(query) &&
    hasDirectHousingServiceWitness({
      index,
      world,
      furnitureId: query.requiredFurniture![0]!,
      requiredParts: query.requiredParts ?? [],
      qualities: query.requiredQualities ?? {},
    })
  ) {
    return { feasible: true, unproven: false };
  }
  const res = solveServiceBundleAtView({
    index,
    world,
    view: toConstructiveView(state, preserveSoleItems, {
      skills: state.repeatableFloor,
      unconditionalKnowledge: state.unconditionalNonSkillKnowledge,
    }),
    query,
  });
  return { feasible: res.feasible, unproven: res.unproven };
};

const verifyServiceJointWitness = (params: {
  readonly refs: JointWitnessRefs;
  readonly getSkillEngine: () => SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
  readonly query: BoundServiceWitnessQuery;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { refs, getSkillEngine, skillView, preserveSoleItems, query } = params;
  const { index, world, state } = refs;
  if (!skillsReady(index.registry, query.requiredSkills, state.skills)) {
    return { feasible: false, unproven: false };
  }
  const floorRes = tryServiceFloorWitness({ refs, preserveSoleItems, query });
  if (floorRes?.feasible) {
    return { feasible: true, unproven: false };
  }
  const floorFallback = floorRes ?? { feasible: false, unproven: false };
  if (!hasAnySkillAboveFloor(state)) {
    return floorFallback;
  }
  const optimisticRes = solveServiceBundleAtView({
    index,
    world,
    view: toConstructiveView(state, preserveSoleItems, {
      skills: state.skills,
      unconditionalKnowledge: state.unconditionalNonSkillKnowledge,
    }),
    query,
  });
  if (!optimisticRes.feasible) {
    return { feasible: false, unproven: optimisticRes.unproven };
  }
  const relevantFiniteRoles = collectServiceRelevantFiniteRoles(
    index.registry,
    state,
    query.requiredSkills,
    optimisticRes.coneTrainingRoles,
  );
  const skillEngine = relevantFiniteRoles.size > 0 ? getSkillEngine() : undefined;
  if (!skillEngine) {
    return floorFallback;
  }
  return skillEngine.verifyServiceWithTraining({
    requiredSkills: query.requiredSkills,
    state: skillView,
    executableRecipes: refs.getExecutableRecipes(),
    replenishing: state.replenishing,
    relevantFiniteRoles,
    target: toSkillServiceTarget(query),
    checkExecutionWitness: ({ skills, poolSnapshot }) => {
      const res = solveServiceBundleAtView({
        index,
        world,
        view: toConstructiveView(state, preserveSoleItems, {
          skills,
          unconditionalKnowledge: state.unconditionalNonSkillKnowledge,
        }),
        query,
        initialPoolOverride: poolSnapshot,
      });
      return { feasible: res.feasible, unproven: res.unproven };
    },
  });
};

const toJointWitnessRefs = (refs: ClosureRefs): JointWitnessRefs => ({
  index: refs.index,
  world: refs.world,
  state: refs.state,
  powerSegments: refs.powerSegments,
  getExecutableRecipes: () => collectExecutableRecipeList(refs.state, refs.worklist.scopeRecipeMap),
});

const recipeExecutionSignature = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  recipe: RecipeDef,
  preserveSoleItems: ReadonlySet<string> | undefined,
): string | undefined => {
  if (isRepairRecipe(recipe) || !('item' in recipe.result)) {
    return undefined;
  }
  const floorUncond =
    state.unconditionalNonSkillKnowledge.has(recipe.id) ||
    skillUnlockMetAt(index.registry, recipe, state.repeatableFloor);
  const knowledgeTag = floorUncond
    ? 'u'
    : `k:${recipe.skillUnlock ? `${recipe.skillUnlock.skill}=${recipe.skillUnlock.level}` : ''}:${
        state.allowBooks
          ? (index.booksByRecipe.get(recipe.id) ?? [])
              .filter((book) => state.items.has(book))
              .sort(compareCodeUnits)
              .join(',')
          : ''
      }`;
  const skillsKey = Object.entries(recipe.skills)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  const qualsKey = Object.entries(recipe.qualities)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  const compsKey = recipe.components
    .map((group) =>
      group
        .map((alt) => ('item' in alt ? `i:${alt.item}*${alt.count}` : `l:${alt.liquid}*${alt.volumeMicrolitres}`))
        .sort(compareCodeUnits)
        .join('/'),
    )
    .sort(compareCodeUnits)
    .join(';');
  const soleKey =
    preserveSoleItems && preserveSoleItems.size > 0 ? [...preserveSoleItems].sort(compareCodeUnits).join(',') : '';
  return [
    knowledgeTag,
    recipe.workstation ?? '',
    String(recipe.timeGameMinutes),
    recipe.activation ?? '',
    recipe.consumeFitted ? '1' : '0',
    soleKey,
    skillsKey,
    qualsKey,
    compsKey,
  ].join('|');
};

const verifyRecipeWitness = (params: {
  readonly refs: ClosureRefs;
  readonly recipe: RecipeDef;
  readonly recipeId: string;
  readonly allowWitnessSolver: boolean;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { refs, recipe, recipeId, allowWitnessSolver, skillEngine, skillView, preserveSoleItems } = params;
  const { index, world, state, worklist } = refs;
  const sig = recipeExecutionSignature(index, state, recipe, preserveSoleItems);
  if (sig !== undefined && state.verifiedItemRecipeWitnessSigs.has(sig)) {
    state.constructiveUnproven.delete(`recipe:${recipeId}`);
    worklist.deferredWitnessRecipes.delete(recipeId);
    return true;
  }
  if (
    !hasDirectRecipeWitness({
      index,
      world,
      recipe,
      state,
      preserveSoleItems,
    })
  ) {
    if (!allowWitnessSolver) {
      worklist.deferredWitnessRecipes.add(recipeId);
      worklist.deferredWitnessDirty = true;
      return false;
    }
    const witnessRes = verifyRecipeJointWitness({
      refs: toJointWitnessRefs(refs),
      recipe,
      getSkillEngine: () => skillEngine,
      skillView,
      preserveSoleItems,
      skipDirectCheck: true,
    });
    if (!witnessRes.feasible) {
      noteConstructiveUnproven(state, `recipe:${recipeId}`, witnessRes.unproven);
      worklist.deferredWitnessRecipes.add(recipeId);
      return false;
    }
  }
  if (sig !== undefined) {
    state.verifiedItemRecipeWitnessSigs.add(sig);
  }
  state.constructiveUnproven.delete(`recipe:${recipeId}`);
  worklist.deferredWitnessRecipes.delete(recipeId);
  return true;
};

const discloseRepairedBrokenFilledVessel = (refs: ClosureRefs, itemId: string, liquid: string): boolean => {
  const { index, state, worklist } = refs;
  let set = state.repairedFilledVesselLiquids.get(itemId);
  if (!set) {
    set = new Set();
    state.repairedFilledVesselLiquids.set(itemId, set);
  }
  if (set.has(liquid)) {
    return false;
  }
  set.add(liquid);
  if (!state.filledLiquids.has(liquid)) {
    state.filledLiquids.add(liquid);
    enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
    worklist.skillsDirty = true;
  }
  worklist.craftedCapsDirty = true;
  worklist.powerDirty = true;
  return true;
};

const hasDirectBrokenFilledForLiquid = (directBroken: readonly BrokenFilledVesselEntry[], liquid: string): boolean =>
  directBroken.some((e) => e.liquid === liquid && e.count > 0 && e.volumeMicrolitres > 0);

const unlockRepairedBrokenFilledVesselLiquids = (
  refs: ClosureRefs,
  recipe: RecipeDef,
  itemId: string,
  preserveSoleItems?: ReadonlySet<string>,
): void => {
  if (!isItemRepairRecipe(recipe)) {
    return;
  }
  const { index, world, state, worklist } = refs;
  const brokenEntries = world.brokenFilledVessels.get(itemId);
  if (!(brokenEntries && brokenEntries.length > 0 && safeRepairCeiling(index, recipe) > 0)) {
    return;
  }
  const directBroken = world.directBrokenFilledVessels.get(itemId) ?? [];
  let directRecipeOk: boolean | undefined;
  for (const entry of brokenEntries) {
    if (
      entry.count <= 0 ||
      entry.volumeMicrolitres <= 0 ||
      state.repairedFilledVesselLiquids.get(itemId)?.has(entry.liquid)
    ) {
      continue;
    }
    if (hasDirectBrokenFilledForLiquid(directBroken, entry.liquid)) {
      directRecipeOk ??= hasDirectRecipeWitness({ index, world, recipe, state, preserveSoleItems });
      if (directRecipeOk) {
        discloseRepairedBrokenFilledVessel(refs, itemId, entry.liquid);
        continue;
      }
    }
    worklist.deferredWitnessBrokenVesselRepairs.add(`${itemId}\0${entry.liquid}`);
    worklist.deferredWitnessDirty = true;
  }
};

const markItemRecipeResultExecutable = (
  refs: ClosureRefs,
  recipe: RecipeDef,
  itemId: string,
  preserveSoleItems?: ReadonlySet<string>,
): void => {
  if (isRepairRecipe(recipe) && !isItemRepairRecipe(recipe)) {
    return;
  }
  const { index, world, state, worklist } = refs;
  state.witnessedItems.add(itemId);
  if (isItemRepairRecipe(recipe)) {
    const targetDef = index.registry.items.get(itemId);
    recordItemToolQualities(refs, itemId, targetDef, true);
    unlockRepairedBrokenFilledVesselLiquids(refs, recipe, itemId, preserveSoleItems);
    if (targetDef?.vessel?.pour !== undefined) {
      worklist.powerDirty = true;
      worklist.craftedCapsDirty = true;
      for (const embeddedItem of world.embeddedCraftedDonors.keys()) {
        if (state.items.has(embeddedItem)) {
          worklist.pendingEmbeddedLiquidItems.add(embeddedItem);
        }
      }
    }
  }
  if (
    worklist.powerBundleRelevantItems.has(itemId) ||
    (isItemRepairRecipe(recipe) && index.furnitureAcceptingPart.has(itemId))
  ) {
    worklist.powerDirty = true;
  }
};

const markRecipeExecutable = (
  refs: ClosureRefs,
  recipe: RecipeDef,
  recipeId: string,
  preserveSoleItems?: ReadonlySet<string>,
): boolean => {
  const { index, state, worklist } = refs;
  if (state.executableRecipes.has(recipeId)) {
    return false;
  }
  state.executableRecipes.add(recipeId);
  if ('item' in recipe.result && recipe.result.count >= 1) {
    markItemRecipeResultExecutable(refs, recipe, recipe.result.item, preserveSoleItems);
  } else if (
    'entity' in recipe.result &&
    (index.registry.furniture.get(recipe.result.entity)?.power !== undefined ||
      worklist.powerBundleRelevantFurniture.has(recipe.result.entity))
  ) {
    worklist.powerDirty = true;
  }
  worklist.skillsDirty = true;
  worklist.deferredWitnessDirty = true;
  if (state.capSensitiveItems.size > 0 || state.craftableEntities.size > 0) {
    worklist.craftedCapsDirty = true;
  }
  return true;
};

const evaluatePendingRecipe = (params: {
  readonly refs: ClosureRefs;
  readonly recipeId: string;
  readonly tools: boolean;
  readonly allowBooks: boolean;
  readonly allowWitnessSolver: boolean;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { refs, recipeId, tools, allowBooks, allowWitnessSolver, skillEngine, skillView, preserveSoleItems } = params;
  const { index, world, state, worklist } = refs;
  const recipe = worklist.scopeRecipeMap.get(recipeId);
  if (!recipe) {
    return false;
  }
  state.stats.recipeEvaluations += 1;
  if (!canExecuteRecipeOptimistic({ index, world, recipe, state, tools })) {
    return false;
  }
  if (
    tools &&
    !state.executableRecipes.has(recipeId) &&
    !verifyRecipeWitness({
      refs,
      recipe,
      recipeId,
      allowWitnessSolver,
      skillEngine,
      skillView,
      preserveSoleItems,
    })
  ) {
    return false;
  }
  const progressed = markRecipeExecutable(refs, recipe, recipeId, preserveSoleItems);
  if (isRepairRecipe(recipe) || worklist.executedCraftRecipes.has(recipeId)) {
    return progressed;
  }
  worklist.executedCraftRecipes.add(recipeId);
  return applyExecutedRecipeOutput(refs, recipe, allowBooks) || progressed;
};

const drainRecipeWorklist = (params: {
  readonly refs: ClosureRefs;
  readonly tools: boolean;
  readonly allowBooks: boolean;
  readonly allowWitnessSolver: boolean;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): boolean => {
  const { refs, tools, allowBooks, allowWitnessSolver, skillEngine, skillView, preserveSoleItems } = params;
  const { worklist } = refs;
  let changed = false;
  while (worklist.pendingRecipes.size > 0) {
    const batch = [...worklist.pendingRecipes];
    worklist.pendingRecipes.clear();
    for (const recipeId of batch) {
      changed =
        evaluatePendingRecipe({
          refs,
          recipeId,
          tools,
          allowBooks,
          allowWitnessSolver,
          skillEngine,
          skillView,
          preserveSoleItems,
        }) || changed;
    }
  }
  return changed;
};

const requeueDeferredWitnessRecipes = (worklist: ClosureWorklist): void => {
  if (worklist.deferredWitnessRecipes.size === 0) {
    return;
  }
  for (const recipeId of worklist.deferredWitnessRecipes) {
    worklist.pendingRecipes.add(recipeId);
  }
  worklist.deferredWitnessRecipes.clear();
};

const initLiquidContributionMap = (
  volumes: ReadonlyMap<string, number>,
  sourceKey: string,
): Map<string, Map<string, number>> => {
  const map = new Map<string, Map<string, number>>();
  for (const [liquid, vol] of volumes) {
    if (vol > 0) {
      map.set(liquid, new Map([[sourceKey, vol]]));
    }
  }
  return map;
};

const seedInitialClosureWork = (params: {
  readonly refs: ClosureRefs;
  readonly known: ReadonlySet<string>;
  readonly allowBooks: boolean;
}): void => {
  const { refs, known, allowBooks } = params;
  const { index, world, state, worklist } = refs;
  for (const item of world.found) {
    addItemToState({ index, world, state, worklist, itemId: item, allowBooks, fromWorldSeed: true });
  }
  for (const item of world.startCaseItems) {
    addItemToState({ index, world, state, worklist, itemId: item, allowBooks });
  }
  for (const liquid of world.filledLiquids) {
    enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
  }
  for (const rId of index.recipesNoInputs) {
    if (worklist.scopeRecipeMap.has(rId)) {
      worklist.pendingRecipes.add(rId);
    }
  }
  for (const rId of known) {
    if (worklist.scopeRecipeMap.has(rId)) {
      worklist.pendingRecipes.add(rId);
    }
  }
};

interface PowerRelevanceCollector {
  readonly index: StaticReachabilityIndex;
  readonly scopeRecipeMap: ReadonlyMap<string, RecipeDef>;
  readonly recipesByEntity: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly relevantItems: Set<string>;
  readonly relevantFurniture: Set<string>;
  readonly itemQueue: string[];
  readonly furnQueue: string[];
}

const enqueuePowerRelevantItem = (collector: PowerRelevanceCollector, itemId: string): void => {
  if (!collector.relevantItems.has(itemId)) {
    collector.relevantItems.add(itemId);
    collector.itemQueue.push(itemId);
  }
};

const enqueuePowerRelevantFurniture = (collector: PowerRelevanceCollector, furnId: string): void => {
  if (!collector.relevantFurniture.has(furnId)) {
    collector.relevantFurniture.add(furnId);
    collector.furnQueue.push(furnId);
  }
};

const enqueueQualityWorkstations = (collector: PowerRelevanceCollector, quality: string, level: number): void => {
  const { index } = collector;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      if ((index.registry.furniture.get(fId)?.workstation?.qualities[quality] ?? 0) >= level) {
        enqueuePowerRelevantFurniture(collector, fId);
      }
    }
  }
};

const enqueueQualityToolItems = (
  collector: PowerRelevanceCollector,
  qualities: Readonly<Record<string, number>> | undefined,
): void => {
  const { index } = collector;
  for (const [quality, level] of Object.entries(qualities ?? {})) {
    for (const entry of index.itemsByQuality.get(quality) ?? []) {
      if (entry.level >= level) {
        enqueuePowerRelevantItem(collector, entry.item);
      }
    }
    enqueueQualityWorkstations(collector, quality, level);
  }
};

const enqueueRecipeDependencies = (collector: PowerRelevanceCollector, recipe: RecipeDef): void => {
  const { index } = collector;
  for (const group of recipe.components) {
    for (const comp of group) {
      if ('item' in comp) {
        enqueuePowerRelevantItem(collector, comp.item);
      }
    }
  }
  enqueueQualityToolItems(collector, recipe.qualities);
  for (const bookId of index.booksByRecipe.get(recipe.id) ?? []) {
    enqueuePowerRelevantItem(collector, bookId);
  }
  if (typeof recipe.workstation === 'string') {
    for (const fId of index.furnitureByWorkstation.get(recipe.workstation) ?? []) {
      enqueuePowerRelevantFurniture(collector, fId);
    }
  }
};

const seedPowerBundleRelevantItems = (collector: PowerRelevanceCollector, world: WorldSources): void => {
  const { index, scopeRecipeMap } = collector;
  const directLists: readonly Iterable<string>[] = [
    index.cableItems,
    index.furnitureAcceptingPart.keys(),
    index.initialLiquidByVessel.keys(),
    world.embeddedCraftedDonors.keys(),
    index.anyFillableVessels,
    index.chargersAcceptingCell.keys(),
    ...index.fillableVesselsByLiquid.values(),
  ];
  for (const list of directLists) {
    for (const itemId of list) {
      enqueuePowerRelevantItem(collector, itemId);
    }
  }
  for (const quality of index.furnitureByPartServiceQuality.keys()) {
    enqueueQualityToolItems(collector, { [quality]: 1 });
  }
  for (const recipe of scopeRecipeMap.values()) {
    if ('entity' in recipe.result && index.registry.furniture.get(recipe.result.entity)?.power !== undefined) {
      enqueuePowerRelevantFurniture(collector, recipe.result.entity);
    }
  }
};

const enqueueItemDeriverPrecursors = (collector: PowerRelevanceCollector, itemId: string): void => {
  const { index } = collector;
  for (const deriver of index.itemDeriversByOutput.get(itemId) ?? []) {
    enqueuePowerRelevantItem(collector, deriver.source);
    const srcDef = index.registry.items.get(deriver.source);
    if (deriver.kind === 'disassembly') {
      enqueueQualityToolItems(collector, srcDef?.disassembly?.qualities);
    } else if (deriver.kind === 'unpack') {
      enqueueQualityToolItems(collector, srcDef?.unpack?.qualities);
    }
  }
};

const expandPowerRelevantItemPrecursors = (collector: PowerRelevanceCollector, itemId: string): void => {
  const { index, scopeRecipeMap } = collector;
  const itemDef = index.registry.items.get(itemId);
  for (const accepted of itemDef?.consumableSlot?.accepts ?? []) {
    enqueuePowerRelevantItem(collector, accepted);
  }
  if (itemDef?.consumable?.rechargeable) {
    for (const chargerId of index.chargersAcceptingCell.get(itemId) ?? []) {
      enqueuePowerRelevantFurniture(collector, chargerId);
    }
  }
  for (const rId of index.recipesByResultItem.get(itemId) ?? []) {
    const recipe = scopeRecipeMap.get(rId);
    if (recipe) {
      enqueueRecipeDependencies(collector, recipe);
    }
  }
  enqueueItemDeriverPrecursors(collector, itemId);
};

const expandPowerRelevantFurniturePrecursors = (collector: PowerRelevanceCollector, furnId: string): void => {
  for (const recipe of collector.recipesByEntity.get(furnId) ?? []) {
    enqueueRecipeDependencies(collector, recipe);
  }
};

const computePowerBundleRelevantItems = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scopeRecipeMap: ReadonlyMap<string, RecipeDef>,
): { readonly items: Set<string>; readonly furniture: Set<string> } => {
  const recipesByEntity = new Map<string, RecipeDef[]>();
  for (const recipe of scopeRecipeMap.values()) {
    if ('entity' in recipe.result) {
      let list = recipesByEntity.get(recipe.result.entity);
      if (!list) {
        list = [];
        recipesByEntity.set(recipe.result.entity, list);
      }
      list.push(recipe);
    }
  }
  const collector: PowerRelevanceCollector = {
    index,
    scopeRecipeMap,
    recipesByEntity,
    relevantItems: new Set(),
    relevantFurniture: new Set(),
    itemQueue: [],
    furnQueue: [],
  };
  seedPowerBundleRelevantItems(collector, world);
  while (collector.itemQueue.length > 0 || collector.furnQueue.length > 0) {
    if (collector.itemQueue.length > 0) {
      expandPowerRelevantItemPrecursors(collector, collector.itemQueue.pop()!);
    } else {
      expandPowerRelevantFurniturePrecursors(collector, collector.furnQueue.pop()!);
    }
  }
  return { items: collector.relevantItems, furniture: collector.relevantFurniture };
};

const createClosureStateAndWorklist = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipes: readonly RecipeDef[];
  readonly tools: boolean;
  readonly known: ReadonlySet<string>;
  readonly startingSkills: ReadonlyMap<string, number>;
  readonly allowBooks: boolean;
}): { readonly state: ClosureState; readonly worklist: ClosureWorklist } => {
  const { index, world, recipes, tools, known, startingSkills, allowBooks } = params;
  const scopeRecipeMap = new Map<string, RecipeDef>();
  const scopedRepairRecipes: string[] = [];
  for (const recipe of recipes) {
    scopeRecipeMap.set(recipe.id, recipe);
    if (isRepairRecipe(recipe)) {
      scopedRepairRecipes.push(recipe.id);
    }
  }
  const witnessedItems = new Set<string>(world.replenishingItems);
  for (const [itemId, cap] of world.directFiniteItemCaps) {
    if (cap >= 1) {
      witnessedItems.add(itemId);
    }
  }
  const state: ClosureState = {
    items: new Set(),
    witnessedItems,
    verifiedSalvageItems: new Set(),
    verifiedDisassemblyItems: new Set(),
    verifiedUnpackItems: new Set(),
    verifiedFurnTakeApart: new Set(),
    verifiedFurnYieldItems: new Map(),
    verifiedBoardings: new Set(),
    verifiedRecoveryModifierLevel: new Map(),
    freshlyProducedItems: new Set(),
    repairedFilledVesselLiquids: new Map(),
    verifiedEmbeddedLiquidRecoveries: new Set(),
    uncoveredVehicleLiquids: new Set(),
    uncoveredVehicleCovers: new Set(),
    pristineItems: new Set(world.pristineItems),
    maxHousingItemCondition: new Map(),
    housingDamagedItems: new Map(),
    soleHousingSource: new Map(),
    filledLiquids: new Set(world.filledLiquids),
    liquidContributions: initLiquidContributionMap(world.pourableLiquidVolumeMicrolitres, 'world:base'),
    liquidVolumeMicrolitres: new Map(world.pourableLiquidVolumeMicrolitres),
    directLiquidContributions: initLiquidContributionMap(world.directPourableLiquidVolumeMicrolitres, 'world:direct'),
    directLiquidVolumeMicrolitres: new Map(world.directPourableLiquidVolumeMicrolitres),
    exclusiveEmbeddedLiquids: new Map(),
    baseMaxConsumableFill: new Map(world.maxConsumableFill),
    maxConsumableFill: new Map(world.maxConsumableFill),
    cartridges: new Set(world.startCartridges),
    craftableEntities: new Set(),
    craftableBlocks: new Set(),
    craftableBoardings: new Set(),
    craftableItems: new Set(),
    capSensitiveItems: new Set(),
    multiCopyItems: new Set(),
    multiCopyEntities: new Set(),
    unlockedConditionalFurniture: new Set(),
    knowledge: new Set(known),
    nonSkillKnowledge: new Set(known),
    startingKnown: known,
    unconditionalBookKnown: new Set(),
    unconditionalNonSkillKnowledge: new Set(known),
    allowBooks,
    repeatableFloor: new Map(startingSkills),
    skills: new Map(startingSkills),
    workstations: new Set(),
    unpoweredWorkstations: new Set(),
    workstationQualities: new Map(),
    workstationBonuses: new Map(),
    handheldTopTwo: new Map(),
    workstationTopTwo: new Map(),
    executableRecipes: new Set(),
    verifiedItemRecipeWitnessSigs: new Set(),
    replenishing: {
      items: new Set(world.replenishingItems),
      pristineItems: new Set(world.replenishingPristineItems),
      emptyVessels: new Set(world.replenishingEmptyVessels),
      serviceableEmptyVessels: new Set(world.replenishingServiceableEmptyVessels),
      craftedSealedFilledVessels: new Set(),
      factoryFullCells: new Set(),
      liquids: new Set(world.replenishingLiquids),
      pourableLiquids: new Set(world.replenishingPourableLiquids),
    },
    power: {
      operationalMachines: new Set(),
      operationalChargers: new Set(),
      maxCoverGameSecondsByFurniture: new Map(),
      unprovenTargets: new Set(),
    },
    lastDirectCableCount: -1,
    lastMarginalCableCount: -1,
    hasIgniter: false,
    stats: {
      recipeEvaluations: 0,
      itemPropagations: 0,
      constructiveServiceSpendClones: 0,
      skillServiceSpendClones: 0,
    },
    constructiveUnproven: new Set(),
    unproven: [],
  };
  const destructibleIds = [...world.destructibleFurnitureCounts.entries()]
    .filter(([, count]) => count > 0)
    .map(([id]) => id);
  const powerRelevant = computePowerBundleRelevantItems(index, world, scopeRecipeMap);
  const worklist: ClosureWorklist = {
    scopeRecipeMap,
    scopedRepairRecipes,
    powerBundleRelevantItems: powerRelevant.items,
    powerBundleRelevantFurniture: powerRelevant.furniture,
    pendingItems: new Set(),
    pendingRecipes: new Set(),
    deferredWitnessRecipes: new Set(),
    deferredWitnessRecoveries: new Set(),
    deferredWitnessFurnTakeApart: new Set(),
    deferredWitnessBoardings: new Set(),
    deferredWitnessRecoveryModifiers: new Map(),
    deferredWitnessBrokenVesselRepairs: new Set(),
    deferredWitnessEmbeddedLiquids: new Set(),
    pendingFurniture: new Set(destructibleIds),
    pendingBoardings: new Set(world.placedBoardings),
    pendingBlocks: new Set(world.placedBlocks),
    pendingEmbeddedLiquidItems: new Set(),
    executedCraftRecipes: new Set(),
    unlockedConditionalIndices: new Set(),
    skillUnlockCursor: new Map(),
    pendingVehicles: world.vehicles.length > 0,
    powerDirty: tools,
    workstationsDirty: true,
    skillsDirty: true,
    craftedCapsDirty: world.vehicleTankLiquidVolumeMicrolitres.size > 0,
    deferredWitnessDirty: false,
  };

  seedInitialClosureWork({ refs: { index, world, state, worklist }, known, allowBooks });
  rebuildWorkstations(index, world, state, worklist);
  worklist.workstationsDirty = false;
  return { state, worklist };
};

const hasPendingClosureWork = (worklist: ClosureWorklist, tools: boolean): boolean =>
  (tools && worklist.powerDirty) ||
  worklist.workstationsDirty ||
  worklist.craftedCapsDirty ||
  worklist.pendingRecipes.size > 0 ||
  hasPendingDerivation(worklist);

const stepClosureSkills = (params: {
  readonly refs: ClosureRefs;
  readonly skillEngine: SkillProgressionEngine;
  readonly skillView: SkillClosureView;
}): boolean => {
  const { refs, skillEngine, skillView } = params;
  const { index, world, state, worklist } = refs;
  worklist.skillsDirty = false;
  const prevSkills = new Map(state.skills);
  state.replenishing = computeReplenishingPool(index, world, state, worklist.scopeRecipeMap);
  const executableList = collectExecutableRecipeList(state, worklist.scopeRecipeMap);
  const advanced = skillEngine.advance(skillView, executableList, state.replenishing);
  let floorChanged = false;
  for (const [role, lvl] of skillEngine.getRepeatableFloor()) {
    if (lvl > (state.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN)) {
      state.repeatableFloor.set(role, lvl);
      enqueueSkillDependents(refs, role);
      floorChanged = true;
    }
  }
  if (floorChanged) {
    state.replenishing = computeReplenishingPool(index, world, state, worklist.scopeRecipeMap);
    worklist.craftedCapsDirty = true;
  }
  if (!(advanced || floorChanged)) {
    return false;
  }
  for (const [role, nextLevel] of state.skills) {
    if (nextLevel > (prevSkills.get(role) ?? SKILL_LEVEL_MIN)) {
      enqueueSkillDependents(refs, role);
    }
  }
  advanceSkillUnlocks(index, state, worklist);
  worklist.skillsDirty = true;
  worklist.deferredWitnessDirty = true;
  return true;
};

const stepClosurePowerOrWorkstations = (
  refs: ClosureRefs,
  tools: boolean,
  preserveSoleItems?: ReadonlySet<string>,
): boolean => {
  const { index, world, state, worklist } = refs;
  if (tools && worklist.powerDirty) {
    worklist.powerDirty = false;
    return stepClosurePower(refs, preserveSoleItems);
  }
  if (worklist.workstationsDirty) {
    worklist.workstationsDirty = false;
    rebuildWorkstations(index, world, state, worklist);
    return true;
  }
  return false;
};

const verifyDeferredItemRecoveryOp = (params: {
  readonly jointRefs: JointWitnessRefs;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly itemId: string;
  readonly kind: 'unpack' | 'salvage' | 'disassembly';
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly requireEmptyVessel: boolean;
  readonly verifiedSet: Set<string>;
  readonly requiredParts: readonly string[];
}): boolean => {
  const {
    jointRefs,
    skillEngine,
    skillView,
    preserveSoleItems,
    state,
    worklist,
    itemId,
    kind,
    qualities,
    requireEmptyVessel,
    verifiedSet,
    requiredParts,
  } = params;
  if (verifiedSet.has(itemId) || (Object.keys(qualities ?? {}).length === 0 && !requireEmptyVessel)) {
    return false;
  }
  const res = verifyServiceJointWitness({
    refs: jointRefs,
    getSkillEngine: () => skillEngine,
    skillView,
    preserveSoleItems,
    query: {
      requiredSkills: {},
      requiredParts,
      ...(Object.keys(qualities ?? {}).length > 0 ? { requiredQualities: qualities } : {}),
      ...(requireEmptyVessel ? { requiredEmptyVessels: [itemId] } : {}),
    },
  });
  if (res.feasible) {
    verifiedSet.add(itemId);
    state.constructiveUnproven.delete(`${kind}:${itemId}`);
    worklist.pendingItems.add(itemId);
    return true;
  }
  if (res.unproven) {
    state.constructiveUnproven.add(`${kind}:${itemId}`);
  }
  return false;
};

const drainSingleDeferredWitnessRecovery = (params: {
  readonly refs: ClosureRefs;
  readonly jointRefs: JointWitnessRefs;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
  readonly itemId: string;
}): boolean => {
  const { refs, jointRefs, preserveSoleItems, skillEngine, skillView, itemId } = params;
  const { index, state, worklist } = refs;
  const def = index.registry.items.get(itemId);
  if (!def) {
    worklist.deferredWitnessRecoveries.delete(itemId);
    return false;
  }
  const needParts = preserveSoleItems?.has(itemId) ? [itemId, itemId] : [itemId];
  const unpackQuals = def.unpack?.qualities;
  const disassemblyQuals = def.disassembly?.qualities;
  const needsEmptyForSalvage = def.salvage !== undefined && def.vessel !== undefined;
  const needsEmptyForDisassembly = def.disassembly !== undefined && def.vessel !== undefined;
  const shared = {
    jointRefs,
    skillEngine,
    skillView,
    preserveSoleItems,
    state,
    worklist,
    itemId,
    requiredParts: needParts,
  };
  const unpackHit = verifyDeferredItemRecoveryOp({
    ...shared,
    kind: 'unpack',
    qualities: unpackQuals,
    requireEmptyVessel: false,
    verifiedSet: state.verifiedUnpackItems,
  });
  const salvageHit = verifyDeferredItemRecoveryOp({
    ...shared,
    kind: 'salvage',
    qualities: undefined,
    requireEmptyVessel: needsEmptyForSalvage,
    verifiedSet: state.verifiedSalvageItems,
  });
  const disassemblyHit = verifyDeferredItemRecoveryOp({
    ...shared,
    kind: 'disassembly',
    qualities: disassemblyQuals,
    requireEmptyVessel: needsEmptyForDisassembly,
    verifiedSet: state.verifiedDisassemblyItems,
  });
  const unpackDone = Object.keys(unpackQuals ?? {}).length === 0 || state.verifiedUnpackItems.has(itemId);
  const salvageDone = !needsEmptyForSalvage || state.verifiedSalvageItems.has(itemId);
  const disassemblyDone =
    (Object.keys(disassemblyQuals ?? {}).length === 0 && !needsEmptyForDisassembly) ||
    state.verifiedDisassemblyItems.has(itemId);
  if (unpackDone && salvageDone && disassemblyDone) {
    worklist.deferredWitnessRecoveries.delete(itemId);
  }
  return unpackHit || salvageHit || disassemblyHit;
};

const drainDeferredWitnessRecoveries = (params: {
  readonly refs: ClosureRefs;
  readonly derivCtx: DerivationCtx;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
}): boolean => {
  const { refs, derivCtx, skillEngine, skillView } = params;
  const { worklist } = refs;
  if (worklist.deferredWitnessRecoveries.size === 0) {
    return false;
  }
  const jointRefs = toJointWitnessRefs(refs);
  const { preserveSoleItems } = derivCtx;
  let changed = false;
  for (const itemId of [...worklist.deferredWitnessRecoveries]) {
    if (drainSingleDeferredWitnessRecovery({ refs, jointRefs, preserveSoleItems, skillEngine, skillView, itemId })) {
      changed = true;
    }
  }
  return changed;
};

const drainDeferredWitnessFurnTakeApart = (params: {
  readonly refs: ClosureRefs;
  readonly jointRefs: JointWitnessRefs;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
}): boolean => {
  const { refs, jointRefs, preserveSoleItems, skillEngine, skillView } = params;
  const { index, state, worklist } = refs;
  if (worklist.deferredWitnessFurnTakeApart.size === 0) {
    return false;
  }
  let changed = false;
  for (const furnitureId of [...worklist.deferredWitnessFurnTakeApart]) {
    if (state.verifiedFurnTakeApart.has(furnitureId)) {
      worklist.deferredWitnessFurnTakeApart.delete(furnitureId);
      continue;
    }
    const yieldWork = index.registry.furniture.get(furnitureId)?.takeApart?.yield;
    if (!yieldWork) {
      worklist.deferredWitnessFurnTakeApart.delete(furnitureId);
      continue;
    }
    const res = verifyServiceJointWitness({
      refs: jointRefs,
      getSkillEngine: () => skillEngine,
      skillView,
      preserveSoleItems,
      query: {
        requiredSkills: {},
        requiredRemovableFurniture: [furnitureId],
        requiredQualities: yieldWork.qualities,
        excludeFurnitureFromServiceQualities: furnitureId,
      },
    });
    if (res.feasible) {
      state.verifiedFurnTakeApart.add(furnitureId);
      state.constructiveUnproven.delete(`furnTakeApart:${furnitureId}`);
      worklist.deferredWitnessFurnTakeApart.delete(furnitureId);
      worklist.pendingFurniture.add(furnitureId);
      changed = true;
    } else if (res.unproven) {
      state.constructiveUnproven.add(`furnTakeApart:${furnitureId}`);
    }
  }
  return changed;
};

const drainDeferredWitnessBoardings = (params: {
  readonly refs: ClosureRefs;
  readonly jointRefs: JointWitnessRefs;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
}): boolean => {
  const { refs, jointRefs, preserveSoleItems, skillEngine, skillView } = params;
  const { index, state, worklist } = refs;
  if (worklist.deferredWitnessBoardings.size === 0) {
    return false;
  }
  let changed = false;
  for (const boardingId of [...worklist.deferredWitnessBoardings]) {
    if (state.verifiedBoardings.has(boardingId)) {
      worklist.deferredWitnessBoardings.delete(boardingId);
      continue;
    }
    const work = index.registry.boardings.get(boardingId)?.takeApart;
    if (!work) {
      worklist.deferredWitnessBoardings.delete(boardingId);
      continue;
    }
    const res = verifyServiceJointWitness({
      refs: jointRefs,
      getSkillEngine: () => skillEngine,
      skillView,
      preserveSoleItems,
      query: {
        requiredSkills: {},
        requiredBoardings: [boardingId],
        requiredQualities: work.qualities,
      },
    });
    if (res.feasible) {
      state.verifiedBoardings.add(boardingId);
      state.constructiveUnproven.delete(`boarding:${boardingId}`);
      worklist.deferredWitnessBoardings.delete(boardingId);
      worklist.pendingBoardings.add(boardingId);
      changed = true;
    } else if (res.unproven) {
      state.constructiveUnproven.add(`boarding:${boardingId}`);
    }
  }
  return changed;
};

const buildRecoveryModifierQuery = (
  index: StaticReachabilityIndex,
  req: DeferredRecoveryModifierRequest,
  toolId: string | undefined,
): BoundServiceWitnessQuery => {
  const requiredSkills: Record<string, number> =
    req.reqSkill > SKILL_LEVEL_MIN ? { [req.skillRole]: req.reqSkill } : {};
  if (req.ownerKind === 'item') {
    const isVessel = index.registry.items.get(req.ownerId)?.vessel !== undefined;
    return {
      requiredSkills,
      requiredParts: req.requiredParts ?? [req.ownerId],
      requiredQualities: req.baseQualities,
      ...(isVessel ? { requiredEmptyVessels: [req.ownerId] } : {}),
      ...(toolId === undefined ? {} : { requiredToolItem: toolId }),
    };
  }
  if (req.ownerKind === 'furn') {
    return {
      requiredSkills,
      requiredRemovableFurniture: [req.ownerId],
      requiredQualities: req.baseQualities,
      excludeFurnitureFromServiceQualities: req.ownerId,
      ...(toolId === undefined ? {} : { requiredToolItem: toolId }),
    };
  }
  return {
    requiredSkills,
    requiredBoardings: [req.ownerId],
    requiredQualities: req.baseQualities,
    ...(toolId === undefined ? {} : { requiredToolItem: toolId }),
  };
};

const requeueRecoveryModifierOwner = (worklist: ClosureWorklist, req: DeferredRecoveryModifierRequest): void => {
  if (req.ownerKind === 'item') {
    worklist.pendingItems.add(req.ownerId);
  } else if (req.ownerKind === 'furn') {
    worklist.pendingFurniture.add(req.ownerId);
  } else {
    worklist.pendingBoardings.add(req.ownerId);
  }
};

const recordVerifiedRecoveryModifier = (params: {
  readonly refs: ClosureRefs;
  readonly baseKey: string;
  readonly modKey: string;
  readonly req: DeferredRecoveryModifierRequest;
  readonly level: number;
}): void => {
  const { refs, baseKey, modKey, req, level } = params;
  const { state, worklist } = refs;
  state.verifiedRecoveryModifierLevel.set(
    baseKey,
    Math.max(state.verifiedRecoveryModifierLevel.get(baseKey) ?? -1, level),
  );
  state.constructiveUnproven.delete(`mod:${modKey}`);
  worklist.deferredWitnessRecoveryModifiers.delete(modKey);
  requeueRecoveryModifierOwner(worklist, req);
};

const verifySingleRecoveryModifierRequest = (params: {
  readonly refs: ClosureRefs;
  readonly jointRefs: JointWitnessRefs;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
  readonly modKey: string;
  readonly req: DeferredRecoveryModifierRequest;
}): boolean => {
  const { refs, jointRefs, preserveSoleItems, skillEngine, skillView, modKey, req } = params;
  const { index, state, worklist } = refs;
  const baseKey = recoveryModBaseKey(req.ownerKind, req.ownerId, req.quality, req.reqSkill);
  if ((state.verifiedRecoveryModifierLevel.get(baseKey) ?? -1) >= req.minLevel) {
    worklist.deferredWitnessRecoveryModifiers.delete(modKey);
    return false;
  }
  const candidates: readonly { readonly item: string | undefined; readonly level: number }[] =
    req.quality === undefined || req.minLevel <= 0
      ? [{ item: undefined, level: 0 }]
      : (index.itemsByQuality.get(req.quality) ?? [])
          .filter((entry) => entry.level >= req.minLevel && state.items.has(entry.item))
          .sort((a, b) => b.level - a.level || compareCodeUnits(a.item, b.item));
  let anyUnproven = false;
  for (const entry of candidates) {
    const res = verifyServiceJointWitness({
      refs: jointRefs,
      getSkillEngine: () => skillEngine,
      skillView,
      preserveSoleItems,
      query: buildRecoveryModifierQuery(index, req, entry.item),
    });
    if (res.feasible) {
      recordVerifiedRecoveryModifier({ refs, baseKey, modKey, req, level: entry.level });
      return true;
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  if (anyUnproven) {
    state.constructiveUnproven.add(`mod:${modKey}`);
  }
  return false;
};

const drainDeferredWitnessRecoveryModifiers = (params: {
  readonly refs: ClosureRefs;
  readonly jointRefs: JointWitnessRefs;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
}): boolean => {
  const { refs, jointRefs, preserveSoleItems, skillEngine, skillView } = params;
  const { worklist } = refs;
  if (worklist.deferredWitnessRecoveryModifiers.size === 0) {
    return false;
  }
  let changed = false;
  for (const [modKey, req] of [...worklist.deferredWitnessRecoveryModifiers]) {
    if (
      verifySingleRecoveryModifierRequest({
        refs,
        jointRefs,
        preserveSoleItems,
        skillEngine,
        skillView,
        modKey,
        req,
      })
    ) {
      changed = true;
    }
  }
  return changed;
};

const drainDeferredWitnessBrokenVesselRepairs = (params: {
  readonly refs: ClosureRefs;
  readonly jointRefs: JointWitnessRefs;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
}): boolean => {
  const { refs, jointRefs, preserveSoleItems, skillEngine, skillView } = params;
  const { state, worklist } = refs;
  if (worklist.deferredWitnessBrokenVesselRepairs.size === 0) {
    return false;
  }
  let changed = false;
  for (const key of [...worklist.deferredWitnessBrokenVesselRepairs]) {
    const sep = key.indexOf('\0');
    if (sep <= 0) {
      worklist.deferredWitnessBrokenVesselRepairs.delete(key);
      continue;
    }
    const itemId = key.slice(0, sep);
    const liquid = key.slice(sep + 1);
    if (state.repairedFilledVesselLiquids.get(itemId)?.has(liquid)) {
      worklist.deferredWitnessBrokenVesselRepairs.delete(key);
      continue;
    }
    const res = verifyServiceJointWitness({
      refs: jointRefs,
      getSkillEngine: () => skillEngine,
      skillView,
      preserveSoleItems,
      query: {
        requiredSkills: {},
        requiredRepairedBrokenVessel: { itemId, liquid },
      },
    });
    if (res.feasible) {
      discloseRepairedBrokenFilledVessel(refs, itemId, liquid);
      state.constructiveUnproven.delete(`brokenVessel:${key}`);
      worklist.deferredWitnessBrokenVesselRepairs.delete(key);
      changed = true;
    } else if (res.unproven) {
      state.constructiveUnproven.add(`brokenVessel:${key}`);
    }
  }
  return changed;
};

const drainDeferredWitnessEmbeddedLiquids = (params: {
  readonly refs: ClosureRefs;
  readonly jointRefs: JointWitnessRefs;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
}): boolean => {
  const { refs, jointRefs, preserveSoleItems, skillEngine, skillView } = params;
  const { state, worklist } = refs;
  if (worklist.deferredWitnessEmbeddedLiquids.size === 0) {
    return false;
  }
  let changed = false;
  for (const key of [...worklist.deferredWitnessEmbeddedLiquids]) {
    const sep = key.indexOf('\0');
    if (sep <= 0) {
      worklist.deferredWitnessEmbeddedLiquids.delete(key);
      continue;
    }
    const itemId = key.slice(0, sep);
    const liquid = key.slice(sep + 1);
    if (state.verifiedEmbeddedLiquidRecoveries.has(key)) {
      worklist.deferredWitnessEmbeddedLiquids.delete(key);
      continue;
    }
    const res = verifyServiceJointWitness({
      refs: jointRefs,
      getSkillEngine: () => skillEngine,
      skillView,
      preserveSoleItems,
      query: {
        requiredSkills: {},
        requiredEmbeddedLiquidRecovery: { itemId, liquid },
      },
    });
    if (res.feasible) {
      state.verifiedEmbeddedLiquidRecoveries.add(key);
      state.constructiveUnproven.delete(`embeddedLiq:${key}`);
      worklist.deferredWitnessEmbeddedLiquids.delete(key);
      worklist.pendingEmbeddedLiquidItems.add(itemId);
      changed = true;
    } else if (res.unproven) {
      state.constructiveUnproven.add(`embeddedLiq:${key}`);
    }
  }
  return changed;
};

const hasDeferredWitnessWork = (worklist: ClosureWorklist): boolean =>
  worklist.deferredWitnessRecipes.size > 0 ||
  worklist.deferredWitnessRecoveries.size > 0 ||
  worklist.deferredWitnessFurnTakeApart.size > 0 ||
  worklist.deferredWitnessBoardings.size > 0 ||
  worklist.deferredWitnessRecoveryModifiers.size > 0 ||
  worklist.deferredWitnessBrokenVesselRepairs.size > 0 ||
  worklist.deferredWitnessEmbeddedLiquids.size > 0;

const runDeferredWitnessPass = (params: {
  readonly refs: ClosureRefs;
  readonly derivCtx: DerivationCtx;
  readonly tools: boolean;
  readonly allowBooks: boolean;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
}): boolean => {
  const { refs, derivCtx, tools, allowBooks, skillEngine, skillView } = params;
  const { index, world, state, worklist } = refs;
  if (
    !tools ||
    hasPendingClosureWork(worklist, tools) ||
    !worklist.deferredWitnessDirty ||
    !hasDeferredWitnessWork(worklist)
  ) {
    return false;
  }
  worklist.deferredWitnessDirty = false;
  state.replenishing = computeReplenishingPool(index, world, state, worklist.scopeRecipeMap);
  const jointRefs = toJointWitnessRefs(refs);
  const { preserveSoleItems } = derivCtx;
  const recoveryChanged = drainDeferredWitnessRecoveries({ refs, derivCtx, skillEngine, skillView });
  const furnChanged = drainDeferredWitnessFurnTakeApart({ refs, jointRefs, preserveSoleItems, skillEngine, skillView });
  const boardingChanged = drainDeferredWitnessBoardings({ refs, jointRefs, preserveSoleItems, skillEngine, skillView });
  const modChanged = drainDeferredWitnessRecoveryModifiers({
    refs,
    jointRefs,
    preserveSoleItems,
    skillEngine,
    skillView,
  });
  const brokenVesselChanged = drainDeferredWitnessBrokenVesselRepairs({
    refs,
    jointRefs,
    preserveSoleItems,
    skillEngine,
    skillView,
  });
  const embeddedLiquidChanged = drainDeferredWitnessEmbeddedLiquids({
    refs,
    jointRefs,
    preserveSoleItems,
    skillEngine,
    skillView,
  });
  requeueDeferredWitnessRecipes(worklist);
  const recipeChanged = drainRecipeWorklist({
    refs,
    tools,
    allowBooks,
    allowWitnessSolver: true,
    skillEngine,
    skillView,
    preserveSoleItems,
  });
  return (
    recoveryChanged ||
    furnChanged ||
    boardingChanged ||
    modChanged ||
    brokenVesselChanged ||
    embeddedLiquidChanged ||
    recipeChanged
  );
};

const stepClosureIteration = (params: {
  readonly refs: ClosureRefs;
  readonly derivCtx: DerivationCtx;
  readonly tools: boolean;
  readonly allowBooks: boolean;
  readonly skillEngine: SkillProgressionEngine | undefined;
  readonly skillView: SkillClosureView;
}): boolean => {
  const { refs, derivCtx, tools, allowBooks, skillEngine, skillView } = params;
  const { index, world, state, worklist } = refs;
  let changed = drainDerivationWorklist(derivCtx);
  if (worklist.workstationsDirty) {
    worklist.workstationsDirty = false;
    rebuildWorkstations(index, world, state, worklist);
    changed = true;
  }
  changed =
    drainRecipeWorklist({
      refs,
      tools,
      allowBooks,
      allowWitnessSolver: false,
      skillEngine,
      skillView,
      preserveSoleItems: derivCtx.preserveSoleItems,
    }) || changed;

  if (!changed && worklist.craftedCapsDirty) {
    worklist.craftedCapsDirty = false;
    changed = refreshCraftedCaps(refs, tools, derivCtx.preserveSoleItems) || changed;
  }
  if (!changed && skillEngine && worklist.skillsDirty) {
    changed = stepClosureSkills({ refs, skillEngine, skillView }) || changed;
  }
  if (!changed && tools && worklist.powerDirty) {
    changed = stepClosurePowerOrWorkstations(refs, tools, derivCtx.preserveSoleItems);
  }
  if (changed) {
    worklist.deferredWitnessDirty = true;
  } else {
    changed = runDeferredWitnessPass({ refs, derivCtx, tools, allowBooks, skillEngine, skillView });
  }
  return changed || hasPendingClosureWork(worklist, tools) || (skillEngine !== undefined && worklist.skillsDirty);
};

const runClosure = ({
  index,
  world,
  recipes,
  tools,
  known,
  startingSkills,
  allowBooks,
  advanceSkills,
  preserveSoleItems,
}: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipes: readonly RecipeDef[];
  readonly tools: boolean;
  readonly known: ReadonlySet<string>;
  readonly startingSkills: ReadonlyMap<string, number>;
  readonly allowBooks: boolean;
  readonly advanceSkills: boolean;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}): ClosureState => {
  const { state, worklist } = createClosureStateAndWorklist({
    index,
    world,
    recipes,
    tools,
    known,
    startingSkills,
    allowBooks,
  });
  const powerSegments = tools ? buildPowerPhaseSegments(index.registry.dayCycle) : undefined;
  const refs: ClosureRefs = { index, world, state, worklist, powerSegments };
  const skillEngine = advanceSkills ? new SkillProgressionEngine(index, world, startingSkills) : undefined;
  const skillView: SkillClosureView = {
    items: state.items,
    filledLiquids: state.filledLiquids,
    cartridges: state.cartridges,
    craftableEntities: state.craftableEntities,
    craftableBlocks: state.craftableBlocks,
    housingDamagedItems: state.housingDamagedItems,
    nonSkillKnowledge: state.nonSkillKnowledge,
    unconditionalNonSkillKnowledge: state.unconditionalNonSkillKnowledge,
    allowBooks,
    skills: state.skills,
    unpoweredWorkstations: state.unpoweredWorkstations,
    workstationBonuses: state.workstationBonuses,
    maxConsumableFill: state.maxConsumableFill,
    get power() {
      return state.power;
    },
    recoveryQualitiesMet: (qualities, exclude) => recoveryQualitiesMet(state, qualities, exclude),
    handheldLevelForModifier: (quality, excludeItem) => handheldLevelForModifier(state, quality, excludeItem),
    hasFillableVesselFor: (liquid) => hasFillableVesselForLiquid(index, state.items, liquid),
    hasMultipleCopies: (itemId) => hasMultipleItemCopies({ index, world, state, itemId, preserveSoleItems }),
  };

  advanceSkillUnlocks(index, state, worklist);
  const derivCtx: DerivationCtx = { index, world, state, worklist, tools, allowBooks, preserveSoleItems };
  const constructiveClonesBefore = getConstructiveServiceSpendClones();
  const skillClonesBefore = getSkillServiceSpendClones();

  while (stepClosureIteration({ refs, derivCtx, tools, allowBooks, skillEngine, skillView })) {
    // Advance until fixed point.
  }

  state.stats.constructiveServiceSpendClones = getConstructiveServiceSpendClones() - constructiveClonesBefore;
  state.stats.skillServiceSpendClones = getSkillServiceSpendClones() - skillClonesBefore;

  if (tools) {
    const jointRefs = toJointWitnessRefs(refs);
    state.verifyBoundRecipeWitness = (recipe, options) =>
      verifyRecipeJointWitness({
        refs: jointRefs,
        recipe,
        getSkillEngine: () => skillEngine,
        skillView,
        preserveSoleItems,
        options,
      });
    state.verifyBoundServiceWitness = (query) =>
      verifyServiceJointWitness({
        refs: jointRefs,
        getSkillEngine: () => skillEngine,
        skillView,
        preserveSoleItems,
        query,
      });
  }

  for (const specKey of [...world.unprovenVehicleDraws].sort(compareCodeUnits)) {
    state.unproven.push({
      code: 'unproven-vehicle-draw',
      path: `vehicle:${specKey}`,
      message: `vehicle wreck draw enumeration cap reached for "${specKey}" before exhausting all attainable draws`,
    });
  }
  for (const furnId of [...state.power.unprovenTargets].sort(compareCodeUnits)) {
    state.unproven.push({
      code: 'unproven-power-subset',
      path: `furniture:${furnId}.power`,
      message: `power evaluation bound (subset search, joint liquid frontier or simulation cycle cap) reached for "${furnId}" before proving self-sustaining cover`,
    });
  }
  for (const key of [...state.constructiveUnproven].sort(compareCodeUnits)) {
    state.unproven.push({
      code: 'unproven-constructive-bound',
      path: key,
      message: `constructive realizable-copy search cap reached for "${key}" before proving goal`,
    });
  }
  if (skillEngine) {
    for (const role of [...skillEngine.unprovenRoles].sort(compareCodeUnits)) {
      state.unproven.push({
        code: 'unproven-skill-search',
        path: `.skills.${role}`,
        message: `finite skill progression search cap reached for "${role}" before proving target level`,
      });
    }
  }
  return state;
};

// ---- Recipe diagnostics ----

const knowledgeIssues = (recipe: RecipeDef, knowledge: ReadonlySet<string>): RecipeDiagnostic[] =>
  knowledge.has(recipe.id)
    ? []
    : [
        {
          recipe: recipe.id,
          path: recipe.skillUnlock ? '.skillUnlock' : '.knowledge',
          message: `recipe "${recipe.id}" has no knowledge source: not in the supplied starting recipe roots; no reachable book teaches it; ${
            recipe.skillUnlock
              ? `unlock at "${recipe.skillUnlock.skill}" level ${recipe.skillUnlock.level} has no reachable practice source for "${recipe.skillUnlock.skill}"`
              : 'recipe names no skill unlock'
          }`,
        },
      ];

const componentDescriptor = (
  component: RecipeDef['components'][number][number],
): { readonly kind: 'item' | 'liquid'; readonly id: string } =>
  'item' in component ? { kind: 'item', id: component.item } : { kind: 'liquid', id: component.liquid };

const componentPresentIn = (component: RecipeDef['components'][number][number], state: ClosureState): boolean =>
  'item' in component ? state.items.has(component.item) : state.filledLiquids.has(component.liquid);

const diagnoseAnyAlternativeGroup = (
  recipeId: string,
  groupIndex: number,
  group: RecipeDef['components'][number],
  toolSatisfied: boolean,
): RecipeDiagnostic[] => {
  if (toolSatisfied) {
    return [];
  }
  return group.map((component, alternativeIndex) => {
    const { kind, id } = componentDescriptor(component);
    return {
      recipe: recipeId,
      path: `.components[${groupIndex}][${alternativeIndex}].${kind}`,
      message: `${kind} "${id}" is not operationally reachable`,
    };
  });
};

const diagnoseAllAlternativesGroup = (params: {
  readonly recipeId: string;
  readonly groupIndex: number;
  readonly group: RecipeDef['components'][number];
  readonly componentState: ClosureState;
  readonly toolSatisfied: boolean;
}): RecipeDiagnostic[] => {
  const { recipeId, groupIndex, group, componentState, toolSatisfied } = params;
  const issues: RecipeDiagnostic[] = [];
  let anyComponentReady = false;
  for (const [alternativeIndex, component] of group.entries()) {
    if (componentPresentIn(component, componentState)) {
      anyComponentReady = true;
      continue;
    }
    const { kind, id } = componentDescriptor(component);
    issues.push({
      recipe: recipeId,
      path: `.components[${groupIndex}][${alternativeIndex}].${kind}`,
      message: `${kind} "${id}" is neither found nor craftable`,
    });
  }
  if (anyComponentReady && !toolSatisfied) {
    const { kind } = componentDescriptor(group[0]!);
    issues.push({
      recipe: recipeId,
      path: `.components[${groupIndex}][0].${kind}`,
      message: `no alternative in component group ${groupIndex} is operationally reachable with available tools, workstations, power and skills`,
    });
  }
  return issues;
};

const componentIssues = (
  recipe: RecipeDef,
  componentState: ClosureState,
  toolState: ClosureState,
  anyAlternative = false,
): RecipeDiagnostic[] => {
  const issues: RecipeDiagnostic[] = [];
  for (const [groupIndex, group] of recipe.components.entries()) {
    const toolSatisfied = group.some((component) => componentPresentIn(component, toolState));
    const groupIssues = anyAlternative
      ? diagnoseAnyAlternativeGroup(recipe.id, groupIndex, group, toolSatisfied)
      : diagnoseAllAlternativesGroup({
          recipeId: recipe.id,
          groupIndex,
          group,
          componentState,
          toolSatisfied,
        });
    issues.push(...groupIssues);
  }
  return issues;
};

const skillIssues = (
  registry: Registry,
  recipe: RecipeDef,
  skills: ReadonlyMap<string, number>,
): RecipeDiagnostic[] => {
  const issues: RecipeDiagnostic[] = [];
  for (const [skill, level] of Object.entries(recipe.skills)) {
    if (claimed(registry.skills, skill) && (skills.get(skill) ?? 0) < level) {
      issues.push({
        recipe: recipe.id,
        path: `.skills.${skill}`,
        message: `no reachable practice source can raise "${skill}" to level ${level}`,
      });
    }
  }
  return issues;
};

const qualityIssues = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  recipe: RecipeDef,
  state: ClosureState,
): RecipeDiagnostic[] => {
  const stationBonus =
    typeof recipe.workstation === 'string' ? (state.workstationBonuses.get(recipe.workstation) ?? 0) : 0;
  const durationGameSeconds = recipeWorkDurationSeconds(index.registry, recipe, state.skills, stationBonus);
  return craftFuelIssues({
    registry: index.registry,
    index,
    recipe,
    durationGameSeconds,
    reachableItems: state.items,
    maxConsumableFill: state.maxConsumableFill,
    operationalWorkstationQualities: state.workstationQualities,
    isToolUsable: (itemId) => toolCanBeUsableInClosure(index, world, state, itemId),
  }).map(({ quality, level, reason }) => ({
    recipe: recipe.id,
    path: `.qualities.${quality}`,
    message:
      reason === 'fuel'
        ? `no reachable tool providing "${quality}" level ${level} has sufficient compatible consumable fill for this craft duration`
        : `no reachable tool or operational workstation provides "${quality}" level ${level} without bootstrapping its own requirements`,
  }));
};

const workstationIssues = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  recipe: RecipeDef,
  state: ClosureState,
): RecipeDiagnostic[] => {
  if (typeof recipe.workstation !== 'string') {
    return [];
  }
  const providers = index.furnitureByWorkstation.get(recipe.workstation) ?? [];
  if (!state.workstations.has(recipe.workstation)) {
    const presentMachine = providers.some(
      (id) =>
        isMachine(index.registry.furniture.get(id)!) &&
        (world.placedFurniture.has(id) || state.craftableEntities.has(id)),
    );
    return [
      {
        recipe: recipe.id,
        path: '.workstation',
        message: presentMachine
          ? `powered workstation "${recipe.workstation}" has no operational power supply (PowerNetwork.wouldServe)`
          : `workstation "${recipe.workstation}" is neither placed nor craftable in a playable world`,
      },
    ];
  }
  const stationBonus = state.workstationBonuses.get(recipe.workstation) ?? 0;
  const durationGameSeconds = recipeWorkDurationSeconds(index.registry, recipe, state.skills, stationBonus);
  if (!hasMachineEnergyCover(index, state, recipe.workstation, durationGameSeconds)) {
    return [
      {
        recipe: recipe.id,
        path: '.workstation',
        message: `powered workstation "${recipe.workstation}" lacks enough power/battery cover for this craft duration`,
      },
    ];
  }
  return [];
};

const repairIssues = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  recipe: RecipeDef,
  state: ClosureState,
): RecipeDiagnostic[] => {
  if (!isRepairRecipe(recipe)) {
    return [];
  }
  const issue = repairExecutabilityIssue({
    index,
    world,
    state,
    replenishingItems: state.replenishing.items,
    replenishingFactoryFullCells: state.replenishing.factoryFullCells,
    recipe,
  });
  if (issue === 'missing-target') {
    return [
      {
        recipe: recipe.id,
        path: '.repair',
        code: 'repair-target-missing',
        message: `repair recipe "${recipe.id}" has no reachable repair target in this world`,
      },
    ];
  }
  if (issue === 'no-damage-path') {
    return [
      {
        recipe: recipe.id,
        path: '.repair',
        code: 'repair-no-damage-path',
        message: `repair recipe "${recipe.id}" has no reachable damage or wear path below its repair ceiling`,
      },
    ];
  }
  return [];
};

const recipeDiagnostics = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipes: readonly RecipeDef[];
  readonly componentState: ClosureState;
  readonly toolState: ClosureState;
  readonly anyAlternative?: boolean | undefined;
}): RecipeDiagnostic[] => {
  const { index, world, recipes, componentState, toolState, anyAlternative } = params;
  const issues: RecipeDiagnostic[] = [];
  for (const recipe of recipes) {
    const recipeIssues = [
      ...knowledgeIssues(recipe, toolState.knowledge),
      ...componentIssues(recipe, componentState, toolState, anyAlternative === true),
      ...skillIssues(index.registry, recipe, toolState.skills),
      ...qualityIssues(index, world, recipe, toolState),
      ...workstationIssues(index, world, recipe, toolState),
      ...repairIssues(index, world, recipe, toolState),
    ];
    if (recipeIssues.length === 0 && !toolState.executableRecipes.has(recipe.id)) {
      recipeIssues.push({
        recipe: recipe.id,
        path: '.components',
        message: `recipe "${recipe.id}" has no compatible operational execution witness combining its required components, surviving tools/workstation, power/fuel budgets, exclusive placements/loot rolls, and repair wear`,
      });
    }
    issues.push(...recipeIssues);
  }
  return issues;
};

const selectRecipes = (registry: Registry, ids: ReadonlySet<string> | undefined): RecipeDef[] => {
  if (ids === undefined) {
    return [...registry.recipes.values()];
  }
  const out: RecipeDef[] = [];
  for (const id of ids) {
    const recipe = registry.recipes.get(id);
    if (recipe) {
      out.push(recipe);
    }
  }
  return out;
};

// ---- Public solver entrypoints ----

export const checkReachability = (
  registry: Registry,
  known: ReadonlySet<string> = new Set(),
  scope?: ReachabilityScope,
) => {
  const index = scope?.index ?? buildStaticIndex(registry);
  const recipes = selectRecipes(registry, scope?.recipes);
  const world = extractWorldSources(index, scope);
  const allowBooks = scope?.allowBooks !== false;
  const startingSkills = scope?.skills ?? new Map<string, number>();

  const toolState = runClosure({
    index,
    world,
    recipes,
    tools: true,
    known,
    startingSkills,
    allowBooks,
    advanceSkills: true,
  });
  const componentState = runClosure({
    index,
    world,
    recipes,
    tools: false,
    known: toolState.knowledge,
    startingSkills: toolState.skills,
    allowBooks,
    advanceSkills: false,
  });
  const issues = recipeDiagnostics({ index, world, recipes, componentState, toolState });
  const eligible = scope?.skipEconomySummary
    ? []
    : [...registry.itemEconomy.values()].filter((row) => !row.notLoot).map((row) => row.id);
  const witnessContext: ReachabilityWitnessContext = {
    known: new Set(known),
    startingSkills: new Map(startingSkills),
    allowBooks,
    repeatableFloor: toolState.repeatableFloor,
    nonSkillKnowledge: toolState.nonSkillKnowledge,
    unconditionalNonSkillKnowledge: toolState.unconditionalNonSkillKnowledge,
    witnessedItems: toolState.witnessedItems,
    freshlyProducedItems: toolState.freshlyProducedItems,
    repairedFilledVesselLiquids: toolState.repairedFilledVesselLiquids,
    pristineItems: toolState.pristineItems,
    maxHousingItemCondition: toolState.maxHousingItemCondition,
    cartridges: toolState.cartridges,
    housingDamagedItems: toolState.housingDamagedItems,
    unpoweredWorkstations: toolState.unpoweredWorkstations,
    workstationBonuses: toolState.workstationBonuses,
    replenishingItems: toolState.replenishing.items,
    replenishingPristineItems: toolState.replenishing.pristineItems,
    replenishingEmptyVessels: toolState.replenishing.emptyVessels,
    replenishingServiceableEmptyVessels: toolState.replenishing.serviceableEmptyVessels,
    replenishingCraftedSealedFilledVessels: toolState.replenishing.craftedSealedFilledVessels,
    replenishingFactoryFullCells: toolState.replenishing.factoryFullCells,
    replenishingLiquids: toolState.replenishing.liquids,
    replenishingPourableLiquids: toolState.replenishing.pourableLiquids,
    handheldTopTwo: toolState.handheldTopTwo,
    workstationTopTwo: toolState.workstationTopTwo,
  };
  const result = {
    found: world.found,
    placed: world.placed,
    rolled: world.rolled,
    components: componentState.items,
    toolReachable: toolState.items,
    filledLiquids: toolState.filledLiquids,
    craftableEntities: toolState.craftableEntities,
    craftableBlocks: toolState.craftableBlocks,
    craftableItems: toolState.craftableItems,
    multiCopyItems: toolState.multiCopyItems as ReadonlySet<string>,
    multiCopyEntities: toolState.multiCopyEntities as ReadonlySet<string>,
    maxConsumableFill: toolState.maxConsumableFill as ReadonlyMap<string, number>,
    executableRecipes: toolState.executableRecipes,
    workstations: toolState.workstations,
    operationalMachines: toolState.power.operationalMachines,
    power: toolState.power,
    knowledge: toolState.knowledge,
    skills: toolState.skills,
    witnessContext,
    world,
    issues,
    unproven: toolState.unproven as readonly CapabilityDiagnostic[],
    stats: {
      recipeEvaluations: toolState.stats.recipeEvaluations,
      itemPropagations: toolState.stats.itemPropagations,
      constructiveServiceSpendClones: toolState.stats.constructiveServiceSpendClones,
      skillServiceSpendClones: toolState.stats.skillServiceSpendClones,
      wreckDrawVisits: world.wreckDrawVisits,
    } as ClosureStats,
    count: eligible.filter((id) => componentState.items.has(id)).length,
    defined: eligible.length,
    unreachable: eligible.filter((id) => !componentState.items.has(id)).sort(compareCodeUnits),
  };
  if (toolState.verifyBoundRecipeWitness || toolState.verifyBoundServiceWitness) {
    boundWitnessHooks.set(result, {
      verifyBoundRecipeWitness: toolState.verifyBoundRecipeWitness,
      verifyBoundServiceWitness: toolState.verifyBoundServiceWitness,
    });
  }
  return result;
};

export const checkStartReachability = (registry: Registry, start: StartDef, scope: ReachabilityScope = {}) =>
  checkReachability(registry, new Set(start.recipes), {
    ...scope,
    starts: [start],
    skills: new Map(
      Object.entries(startSkills(registry.skills, start)).flatMap(([id, level]) => {
        const role = registry.skills.get(id)?.capability;
        return role ? [[role, level] as const] : [];
      }),
    ),
  });

/** Checks reachability across the union of several starts' kits, starting recipes, and peak starting skills. */
export const checkCatalogueReachability = (
  registry: Registry,
  starts: readonly StartDef[],
  scope: ReachabilityScope = {},
) => {
  const known = new Set<string>();
  const skills = new Map<string, number>();
  for (const start of starts) {
    for (const recipeId of start.recipes) {
      known.add(recipeId);
    }
    for (const [id, level] of Object.entries(startSkills(registry.skills, start))) {
      const role = registry.skills.get(id)?.capability;
      if (role) {
        skills.set(role, Math.max(skills.get(role) ?? 0, level));
      }
    }
  }
  return checkReachability(registry, known, { ...scope, starts, skills });
};

const hasIndependentlyCraftableClampingWorkbench = (registry: Registry, benchState: ClosureState): boolean => {
  for (const furnitureId of benchState.craftableEntities) {
    const def = registry.furniture.get(furnitureId);
    const ws = def?.workstation;
    if (
      def &&
      ws?.id === 'workbench' &&
      (ws.qualities.clamping ?? 0) >= 1 &&
      (!isMachine(def) || benchState.power.operationalMachines.has(furnitureId))
    ) {
      return true;
    }
  }
  return false;
};

const stripClampingStationsFromChoiceGroups = (
  groups: ReadonlyMap<string, WorldSources['placementChoiceGroups'] extends ReadonlyMap<string, infer G> ? G : never>,
  isClampingStation: (furnitureId: string) => boolean,
): WorldSources['placementChoiceGroups'] => {
  const out: WorldSources['placementChoiceGroups'] = new Map();
  for (const [groupId, group] of groups) {
    out.set(groupId, {
      ...group,
      variants: group.variants.map((variant) => ({
        ...variant,
        removableFurniture: variant.removableFurniture.filter((e) => !isClampingStation(e.furniture)),
        fixedFurniture: variant.fixedFurniture.filter((e) => !isClampingStation(e.furniture)),
        damagedFurniture: variant.damagedFurniture.filter((e) => !isClampingStation(e.furniture)),
        ...(variant.conditionalRemovals
          ? { conditionalRemovals: variant.conditionalRemovals.filter((e) => !isClampingStation(e.furniture)) }
          : {}),
      })),
    });
  }
  return out;
};

const worldWithoutPreexistingClampingStations = (registry: Registry, world: WorldSources): WorldSources => {
  const isClampingStation = (furnitureId: string): boolean => {
    const ws = registry.furniture.get(furnitureId)?.workstation;
    return Boolean(ws && (ws.id === 'workbench' || (ws.qualities.clamping ?? 0) > 0));
  };
  const filterSet = (set: ReadonlySet<string>) => new Set([...set].filter((id) => !isClampingStation(id)));
  const filterMap = <V>(map: ReadonlyMap<string, V>) => new Map([...map].filter(([id]) => !isClampingStation(id)));
  return {
    ...world,
    placedFurniture: filterSet(world.placedFurniture),
    destructibleFurnitureCounts: filterMap(world.destructibleFurnitureCounts),
    directDestructibleFurnitureCounts: filterMap(world.directDestructibleFurnitureCounts),
    placedFurnitureCounts: filterMap(world.placedFurnitureCounts),
    directPlacedFurnitureCounts: filterMap(world.directPlacedFurnitureCounts),
    removableFurnitureCounts: filterMap(world.removableFurnitureCounts),
    directRemovableFurnitureCounts: filterMap(world.directRemovableFurnitureCounts),
    conditionallyRemovableFurniture: world.conditionallyRemovableFurniture.filter(
      (entry) => !isClampingStation(entry.furniture),
    ),
    placementChoiceGroups: stripClampingStationsFromChoiceGroups(world.placementChoiceGroups, isClampingStation),
  };
};

const furnitureYieldsPositivePlank = (world: WorldSources, state: ClosureState, furnitureId: string): boolean =>
  hasDestructibleFurniture(world, furnitureId) &&
  (state.verifiedFurnYieldItems.get(furnitureId)?.has('wooden_plank') ?? false);

const hasEligibleNonEssentialPlankFurnitureWitness = (world: WorldSources, state: ClosureState): boolean => {
  for (const [furnitureId, removableCount] of world.removableFurnitureCounts) {
    if (removableCount > 0 && furnitureYieldsPositivePlank(world, state, furnitureId)) {
      return true;
    }
  }
  return false;
};

/**
 * Production Holdout Stage 0–2 zero-random-loot structural floor:
 * checks that guaranteed non-essential placements and guaranteed placed blocks alone close physical `hand_saw`
 * (preserved intact), handheld hammering>=1, a concrete positive eligible non-essential furniture take-apart
 * witness for `wooden_plank`, and an independently craftable clamping `workbench` without relying on pre-existing
 * clamping stations, destructive essential shelter pieces, or destructive salvage of `hand_saw`.
 */
export const checkHoldoutStructuralFloor = (
  registry: Registry,
  scenario: ComposedSiteDef,
  start: StartDef,
  options: {
    readonly index?: StaticReachabilityIndex | undefined;
    readonly recipes?: ReadonlySet<string> | undefined;
    readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
    readonly reuse?: RegistryReadMemo | undefined;
  } = {},
) => {
  const index = options.index ?? buildStaticIndex(registry);
  const recipes = selectRecipes(registry, options.recipes);
  const world = extractGuaranteedComposedSite(index, scenario, start, {
    compiled: options.compiled,
    reuse: options.reuse,
  });
  const startingSkills = new Map(
    Object.entries(startSkills(registry.skills, start)).flatMap(([id, level]) => {
      const role = registry.skills.get(id)?.capability;
      return role ? [[role, level] as const] : [];
    }),
  );
  const preserveSoleItems = new Set(['hand_saw']);
  const state = runClosure({
    index,
    world,
    recipes,
    tools: true,
    known: new Set(start.recipes),
    startingSkills,
    allowBooks: true,
    advanceSkills: true,
    preserveSoleItems,
  });

  const issues: CapabilityDiagnostic[] = [...state.unproven];
  const hasPhysicalHandSaw =
    state.items.has('hand_saw') &&
    toolCanBeUsableInClosure(index, world, state, 'hand_saw') &&
    (registry.items.get('hand_saw')?.tool?.qualities.sawing ?? 0) >= 1;
  if (!hasPhysicalHandSaw) {
    issues.push({
      code: 'holdout-floor-sawing',
      path: '.asks',
      message: 'Holdout guaranteed structural floor lacks a physical hand_saw (sawing>=1) without random loot',
    });
  }
  if (topTwoExcluding(state.handheldTopTwo, 'hammering') < 1) {
    issues.push({
      code: 'holdout-floor-hammering',
      path: '.asks',
      message: 'Holdout guaranteed structural floor lacks a physical handheld hammering>=1 tool without random loot',
    });
  }
  if (!hasEligibleNonEssentialPlankFurnitureWitness(world, state)) {
    issues.push({
      code: 'holdout-floor-plank',
      path: '.asks',
      message:
        'Holdout guaranteed structural floor has no eligible non-essential furniture take-apart yielding positive wooden_plank without random loot or destroying hand_saw',
    });
  }

  const benchWorld = worldWithoutPreexistingClampingStations(registry, world);
  const benchState = runClosure({
    index,
    world: benchWorld,
    recipes,
    tools: true,
    known: new Set(start.recipes),
    startingSkills,
    allowBooks: true,
    advanceSkills: true,
    preserveSoleItems,
  });
  for (const diag of benchState.unproven) {
    if (!issues.some((i) => i.code === diag.code && i.path === diag.path && i.message === diag.message)) {
      issues.push(diag);
    }
  }
  if (!hasIndependentlyCraftableClampingWorkbench(registry, benchState)) {
    issues.push({
      code: 'holdout-floor-workbench',
      path: '.asks',
      message:
        'Holdout guaranteed structural floor cannot independently craft a clamping workbench without pre-existing clamping stations, essential shelter destruction, or random loot',
    });
  }

  return {
    issues,
    toolReachable: state.items,
    craftableEntities: benchState.craftableEntities,
    workstations: benchState.workstations,
    world,
  };
};

// ---- Zero-book core progression helpers ----

const collectCoreStageRecipes = (
  recipes: readonly RecipeDef[],
): { readonly coreRecipes: RecipeDef[]; readonly issues: CapabilityDiagnostic[] } => {
  const issues: CapabilityDiagnostic[] = [];
  const coreByStage = new Map<number, RecipeDef[]>([
    [0, []],
    [1, []],
    [2, []],
    [3, []],
  ]);
  for (const recipe of recipes) {
    if (recipe.coreStage === undefined) {
      continue;
    }
    coreByStage.get(recipe.coreStage)!.push(recipe);
    if (!recipe.skillUnlock) {
      issues.push({
        code: 'zero-book-core-missing-unlock',
        path: `recipes:${recipe.id}.skillUnlock`,
        message: `coreStage ${recipe.coreStage} recipe "${recipe.id}" must declare an explicit skillUnlock for zero-book progression`,
      });
    }
  }
  for (const [stage, stageRecipes] of coreByStage) {
    if (stageRecipes.length === 0) {
      issues.push({
        code: 'zero-book-empty-stage',
        path: '.recipes',
        message: `Holdout zero-book progression has no coreStage ${stage} recipes`,
      });
    }
  }
  return { coreRecipes: [...coreByStage.values()].flat(), issues };
};

const checkZeroBookItemAndBlockMilestones = (
  index: StaticReachabilityIndex,
  toolState: ClosureState,
): CapabilityDiagnostic[] => {
  const { registry } = index;
  const issues: CapabilityDiagnostic[] = [];
  if (registry.items.has('rope') && !toolState.craftableItems.has('rope')) {
    issues.push({
      code: 'zero-book-witness-cordage',
      path: '.recipes',
      message: 'zero-book witness: Stage 0 cordage ("rope") is not craftable from skill 0 without books',
    });
  }
  const anyLightCraftable = [...toolState.craftableItems].some(
    (itemId) => registry.items.get(itemId)?.light !== undefined,
  );
  if (!anyLightCraftable && index.hasAnyLightItem) {
    issues.push({
      code: 'zero-book-witness-light',
      path: '.recipes',
      message: 'zero-book witness: Stage 0 craftable light source is not craftable from skill 0 without books',
    });
  }
  if (registry.blockIds.has('plank_wall') && !toolState.craftableBlocks.has('plank_wall')) {
    issues.push({
      code: 'zero-book-witness-plank-wall',
      path: '.recipes',
      message: 'zero-book witness: Stage 1 structural plank construction ("plank_wall") is not craftable without books',
    });
  }
  if (registry.items.has('repair_kit') && !toolState.craftableItems.has('repair_kit')) {
    issues.push({
      code: 'zero-book-witness-repair-kit',
      path: '.recipes',
      message: 'zero-book witness: Stage 1 repair maintenance ("repair_kit") is not craftable without books',
    });
  }
  return issues;
};

const checkZeroBookMandatoryMilestones = (
  index: StaticReachabilityIndex,
  toolState: ClosureState,
  benchState: ClosureState,
): CapabilityDiagnostic[] => {
  const { registry } = index;
  const issues = checkZeroBookItemAndBlockMilestones(index, toolState);
  if (!hasIndependentlyCraftableClampingWorkbench(registry, benchState)) {
    issues.push({
      code: 'zero-book-witness-workbench',
      path: '.workbench',
      message:
        'zero-book witness: clamping workbench is not independently craftable from skill 0 without books or pre-existing clamping stations',
    });
  }
  if (claimed(registry.skills, 'crafting') && (toolState.skills.get('crafting') ?? 0) < 1) {
    issues.push({
      code: 'zero-book-witness-crafting-skill',
      path: '.skills.crafting',
      message: 'zero-book witness: crafting skill cannot reach level 1 from 0 without books',
    });
  }
  if (claimed(registry.skills, 'mechanics') && (toolState.skills.get('mechanics') ?? 0) < 2) {
    issues.push({
      code: 'zero-book-witness-mechanics-skill',
      path: '.skills.mechanics',
      message: 'zero-book witness: mechanics skill cannot bridge from 0 to level 2 without books',
    });
  }
  return issues;
};

const checkZeroBookPowerParts = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  toolState: ClosureState,
): CapabilityDiagnostic[] => {
  const issues: CapabilityDiagnostic[] = [];
  for (const furnitureId of world.placedFurniture) {
    const requires = index.registry.furniture.get(furnitureId)?.power?.requires;
    if (!requires || requires.length === 0) {
      continue;
    }
    const blueprint = index.partBlueprintByFurniture.get(furnitureId);
    const failureSlots = new Set(blueprint?.failure?.among ?? []);
    for (const req of requires) {
      if (!(req.critical || failureSlots.has(req.slot))) {
        continue;
      }
      if (!req.parts.some((part) => toolState.craftableItems.has(part))) {
        issues.push({
          code: 'zero-book-witness-power-part',
          path: `furniture:${furnitureId}.power.requires`,
          message: `zero-book witness: required power-plant slot "${req.slot}" on "${furnitureId}" has no zero-book craftable replacement part`,
        });
      }
    }
  }
  return issues;
};

const machineHasRunnableZeroBookRecipe = (
  recipes: readonly RecipeDef[],
  toolState: ClosureState,
  furnitureId: string,
  stationId: string,
): { readonly runnable: boolean; readonly unproven: boolean } => {
  let anyUnproven = false;
  for (const candidate of recipes) {
    if (candidate.workstation !== stationId || !toolState.executableRecipes.has(candidate.id)) {
      continue;
    }
    const res = toolState.verifyBoundRecipeWitness
      ? toolState.verifyBoundRecipeWitness(candidate, { requiredWorkstationFurnitureId: furnitureId })
      : { feasible: true, unproven: false };
    if (res.feasible) {
      return { runnable: true, unproven: false };
    }
    if (res.unproven) {
      anyUnproven = true;
    }
  }
  return { runnable: false, unproven: anyUnproven };
};

const checkSingleZeroBookPoweredMachine = (
  def: FurnitureDef,
  recipes: readonly RecipeDef[],
  toolState: ClosureState,
  issues: CapabilityDiagnostic[],
): void => {
  const furnitureId = def.id;
  if (!toolState.craftableEntities.has(furnitureId)) {
    issues.push({
      code: 'zero-book-witness-machine-craft',
      path: `furniture:${furnitureId}`,
      message: `zero-book witness: powered machine "${furnitureId}" is not craftable without books`,
    });
    return;
  }
  if (!toolState.power.operationalMachines.has(furnitureId)) {
    issues.push({
      code: 'zero-book-witness-machine-power',
      path: `furniture:${furnitureId}.power`,
      message: `zero-book witness: powered machine "${furnitureId}" has no operational power supply without books`,
    });
  }
  const check = machineHasRunnableZeroBookRecipe(recipes, toolState, furnitureId, def.workstation!.id);
  if (check.runnable) {
    return;
  }
  if (check.unproven) {
    issues.push({
      code: 'unproven-constructive-bound',
      path: `furniture:${furnitureId}.workstation`,
      message: `constructive realizable-copy search cap reached while proving runnable recipe on powered machine "${furnitureId}"`,
    });
  }
  issues.push({
    code: 'zero-book-witness-machine-recipe',
    path: `furniture:${furnitureId}.workstation`,
    message: `zero-book witness: powered machine "${furnitureId}" has no runnable zero-book recipe`,
  });
};

/**
 * Checks EVERY authored powered machine in `registry.furniture` (independent of surviving recipes so deleting
 * a machine-building recipe completely still fails the witness).
 */
const checkZeroBookPoweredMachines = (
  index: StaticReachabilityIndex,
  recipes: readonly RecipeDef[],
  toolState: ClosureState,
  poweredMachineIds?: readonly string[],
): CapabilityDiagnostic[] => {
  const issues: CapabilityDiagnostic[] = [];
  if (poweredMachineIds !== undefined) {
    for (const furnitureId of poweredMachineIds) {
      const def = index.registry.furniture.get(furnitureId);
      if (def && isMachine(def)) {
        checkSingleZeroBookPoweredMachine(def, recipes, toolState, issues);
      }
    }
    return issues;
  }
  for (const def of index.registry.furniture.values()) {
    if (isMachine(def)) {
      checkSingleZeroBookPoweredMachine(def, recipes, toolState, issues);
    }
  }
  return issues;
};

/**
 * Production Holdout zero-book core progression check (`tagged-core-with-witness`):
 * runs with `known = new Set()`, `allowBooks = false`, and all starting skills forced to `0`.
 * Enforces both content-owned `coreStage` (0–3) tags + explicit `skillUnlock` AND independent
 * mandatory capability witnesses spanning Stages 0–3 that deleting tags/unlocks or recipes cannot evade.
 */
export const checkHoldoutZeroBook = (
  registry: Registry,
  start: StartDef,
  options: {
    readonly index?: StaticReachabilityIndex | undefined;
    readonly recipes?: ReadonlySet<string> | undefined;
    readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
    readonly reuse?: RegistryReadMemo | undefined;
    readonly poweredMachineIds?: readonly string[] | undefined;
  } = {},
) => {
  const index = options.index ?? buildStaticIndex(registry);
  const recipes = selectRecipes(registry, options.recipes);
  const world = extractWorldSources(index, {
    sites: new Set([start.site]),
    starts: [start],
    compiled: options.compiled,
    reuse: options.reuse,
  });

  const toolState = runClosure({
    index,
    world,
    recipes,
    tools: true,
    known: new Set(),
    startingSkills: new Map(),
    allowBooks: false,
    advanceSkills: true,
  });
  const componentState = runClosure({
    index,
    world,
    recipes,
    tools: false,
    known: toolState.knowledge,
    startingSkills: toolState.skills,
    allowBooks: false,
    advanceSkills: false,
  });
  const benchWorld = worldWithoutPreexistingClampingStations(registry, world);
  const benchState =
    benchWorld.placedFurniture.size === world.placedFurniture.size
      ? toolState
      : runClosure({
          index,
          world: benchWorld,
          recipes,
          tools: true,
          known: new Set(),
          startingSkills: new Map(),
          allowBooks: false,
          advanceSkills: true,
        });

  const { coreRecipes, issues } = collectCoreStageRecipes(recipes);
  issues.push(...toolState.unproven);
  if (benchState !== toolState) {
    for (const diag of benchState.unproven) {
      if (!issues.some((i) => i.code === diag.code && i.path === diag.path && i.message === diag.message)) {
        issues.push(diag);
      }
    }
  }
  for (const diag of recipeDiagnostics({
    index,
    world,
    recipes: coreRecipes,
    componentState,
    toolState,
    anyAlternative: true,
  })) {
    issues.push({
      code: 'zero-book-core-recipe',
      path: `recipes:${diag.recipe}${diag.path}`,
      message: `zero-book core recipe failure: ${diag.message}`,
    });
  }
  issues.push(
    ...checkZeroBookMandatoryMilestones(index, toolState, benchState),
    ...checkZeroBookPowerParts(index, world, toolState),
    ...checkZeroBookPoweredMachines(index, recipes, toolState, options.poweredMachineIds),
  );

  return {
    issues,
    skills: toolState.skills,
    knowledge: toolState.knowledge,
    toolReachable: toolState.items,
    craftableEntities: toolState.craftableEntities,
    operationalMachines: toolState.power.operationalMachines,
    world,
  };
};

// ---- Source / sink compatibility lints (concrete accessible operations only) ----

const isDirectlyUsableItem = (def: ItemDef): boolean =>
  Boolean(
    def.food ||
      def.serving ||
      def.treatment ||
      def.analgesic ||
      def.readable ||
      def.paperMap ||
      def.heldDisplay ||
      def.alarm ||
      def.light ||
      def.igniter ||
      def.explosive ||
      def.trap ||
      def.weapon ||
      def.firearm ||
      def.wearable ||
      def.container ||
      def.doorBar ||
      def.remote ||
      def.casting ||
      (def.modifiers && def.modifiers.length > 0),
  );

const noteMinQualityLevel = (map: Map<string, number>, quality: string, level: number): void => {
  if (level <= 0) {
    return;
  }
  const prev = map.get(quality);
  if (prev === undefined || level < prev) {
    map.set(quality, level);
  }
};

const allQualitiesMetIn = (
  availableQualities: ReadonlyMap<string, TopTwoTracker>,
  required: Readonly<Record<string, number>> | undefined,
  excludeOwner?: string,
): boolean => {
  if (!required) {
    return true;
  }
  return Object.entries(required).every(([q, lvl]) => topTwoExcluding(availableQualities, q, excludeOwner) >= lvl);
};

interface CandidateRecipeAlt {
  readonly recipe: RecipeDef;
  readonly groupIdx: number;
  readonly component: RecipeDef['components'][number][number];
}

interface CandidateHousingQualityOp {
  readonly furnitureId: string;
  readonly requiredParts: readonly string[];
  readonly qualities: Readonly<Record<string, number>>;
  readonly skills: Readonly<Record<string, number>>;
}

interface AccessibleSimpleQualityOp {
  readonly kind: 'itemRecovery' | 'furnTakeApart' | 'doorLock' | 'boarding' | 'actorDismember';
  readonly id: string;
  readonly qualities: Readonly<Record<string, number>>;
  readonly baseQualities?: Readonly<Record<string, number>> | undefined;
  readonly isModifier?: boolean | undefined;
  readonly requireEmptyVessel?: boolean | undefined;
  readonly fuel?: number | undefined;
}

interface PreliminaryMountStage {
  readonly requiredParts: readonly string[];
  readonly requiredQualities: Readonly<Record<string, number>>;
  readonly requiredPeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
}

interface AccessibleVehicleQualityOp {
  readonly vIdx: number;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly requiredPeels: readonly string[];
  readonly requiredParts: readonly string[];
  readonly directRequiredParts?: readonly string[] | undefined;
  readonly extraVehicleOutcomes?: readonly number[] | undefined;
  readonly extraVehiclePeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly installQualities: Readonly<Record<string, number>> | undefined;
  readonly preliminaryStages?: readonly PreliminaryMountStage[] | undefined;
  readonly requireSurvivingVehicle: boolean;
  readonly requiredSurvivingFittings?: readonly string[] | undefined;
  readonly acceptedQualities: Readonly<Record<string, number>>;
}

interface PendingVehicleToolTracker {
  readonly pending: Map<string, Readonly<Record<string, number>>>;
  readonly verified: Set<string>;
  readonly unproven: Set<string>;
  readonly needsQuality: (quals: Readonly<Record<string, number>> | undefined) => boolean;
  readonly recordOp: (op: AccessibleVehicleQualityOp) => void;
}

interface SinkContext {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundRecipeWitness?: BoundRecipeWitnessFn | undefined;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly witnessContext?: ReachabilityWitnessContext | undefined;
  readonly reachableItems: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly freshlyProducedItems: ReadonlySet<string>;
  readonly repairedFilledVesselLiquids: ReadonlyMap<string, ReadonlySet<string>>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly maxConsumableFill: ReadonlyMap<string, number>;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly recipeInputItems: ReadonlySet<string>;
  readonly accessibleRecoveryItems: ReadonlySet<string>;
  readonly candidateRecipeAltItems: ReadonlyMap<string, readonly CandidateRecipeAlt[]>;
  readonly candidateRecipeAltLiquids: ReadonlyMap<string, readonly CandidateRecipeAlt[]>;
  readonly liquidConsumerRecipes: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly liquidConsumerFurniture: ReadonlyMap<string, readonly string[]>;
  readonly liquidConsumerLights: ReadonlyMap<string, readonly string[]>;
  readonly liquidConsumerVehicles: ReadonlyMap<string, readonly number[]>;
  readonly verifiedAltLiquids: Map<string, boolean>;
  readonly unprovenAltLiquids: Set<string>;
  readonly accessibleQualityRecipes: readonly RecipeDef[];
  readonly candidateHousingOps: readonly CandidateHousingQualityOp[];
  readonly accessibleSimpleQualityOps: readonly AccessibleSimpleQualityOp[];
  readonly preVerifiedToolSinks: ReadonlySet<string>;
  readonly preUnprovenToolSinks: ReadonlySet<string>;
  readonly verifiedVehicleToolSinks: ReadonlySet<string>;
  readonly unprovenVehicleToolSinks: ReadonlySet<string>;
  readonly usedToolQualityMinLevel: ReadonlyMap<string, number>;
  readonly reachableLiquidsConsumed: ReadonlySet<string>;
  readonly accessibleHousingParts: ReadonlySet<string>;
  readonly unprovenHousingParts: ReadonlySet<string>;
  readonly unprovenHousingQualityMinLevel: ReadonlyMap<string, number>;
  readonly reachableVehicleParts: ReadonlySet<string>;
  readonly unprovenVehicleParts: Set<string>;
  readonly unprovenVehicleQualityMinLevel: ReadonlyMap<string, number>;
  readonly unprovenConstructiveItems: Set<string>;
  readonly socketedFurnitureIds: readonly string[];
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
}

const pushToMapList = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
};

const collectRecipeComponentSinks = (params: {
  readonly recipe: RecipeDef;
  readonly recipeInputItems: Set<string>;
  readonly candidateRecipeAltItems: Map<string, CandidateRecipeAlt[]>;
  readonly reachableLiquidsConsumed: Set<string>;
  readonly liquidConsumerRecipes: Map<string, RecipeDef[]>;
  readonly candidateRecipeAltLiquids: Map<string, CandidateRecipeAlt[]>;
}): void => {
  const {
    recipe,
    recipeInputItems,
    candidateRecipeAltItems,
    reachableLiquidsConsumed,
    liquidConsumerRecipes,
    candidateRecipeAltLiquids,
  } = params;
  const soleLiquidsForRecipe = new Set<string>();
  for (let groupIdx = 0; groupIdx < recipe.components.length; groupIdx += 1) {
    const group = recipe.components[groupIdx]!;
    const sole = group.length === 1;
    for (const component of group) {
      if ('item' in component) {
        if (sole) {
          recipeInputItems.add(component.item);
        } else {
          pushToMapList(candidateRecipeAltItems, component.item, { recipe, groupIdx, component });
        }
      } else if (sole) {
        reachableLiquidsConsumed.add(component.liquid);
        soleLiquidsForRecipe.add(component.liquid);
      } else {
        pushToMapList(candidateRecipeAltLiquids, component.liquid, { recipe, groupIdx, component });
      }
    }
  }
  for (const liq of soleLiquidsForRecipe) {
    pushToMapList(liquidConsumerRecipes, liq, recipe);
  }
};

const recipeQualitiesEligibleForHandheldTools = (params: {
  readonly index: StaticReachabilityIndex;
  readonly recipe: RecipeDef;
  readonly allFurniture: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
}): [string, number][] => {
  const { index, recipe, allFurniture, operationalMachines } = params;
  const qualEntries = Object.entries(recipe.qualities);
  if (qualEntries.length === 0) {
    return [];
  }
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  if (station === undefined) {
    return qualEntries;
  }
  const activeProviders = (index.furnitureByWorkstation.get(station) ?? []).filter((fId) => {
    if (!allFurniture.has(fId)) {
      return false;
    }
    const def = index.registry.furniture.get(fId);
    return def?.workstation !== undefined && (!isMachine(def) || operationalMachines.has(fId));
  });
  if (activeProviders.length === 0) {
    return [];
  }
  return qualEntries.filter(([q, lvl]) =>
    activeProviders.some((fId) => (index.registry.furniture.get(fId)?.workstation?.qualities[q] ?? 0) < lvl),
  );
};

const collectRecipeSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly recipes: readonly RecipeDef[];
  readonly allFurniture: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly recipeInputItems: Set<string>;
  readonly candidateRecipeAltItems: Map<string, CandidateRecipeAlt[]>;
  readonly reachableLiquidsConsumed: Set<string>;
  readonly liquidConsumerRecipes: Map<string, RecipeDef[]>;
  readonly candidateRecipeAltLiquids: Map<string, CandidateRecipeAlt[]>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly accessibleQualityRecipes: RecipeDef[];
}): void => {
  const {
    index,
    recipes,
    allFurniture,
    operationalMachines,
    executableRecipeIds,
    recipeInputItems,
    candidateRecipeAltItems,
    reachableLiquidsConsumed,
    liquidConsumerRecipes,
    candidateRecipeAltLiquids,
    usedToolQualityMinLevel,
    accessibleQualityRecipes,
  } = params;
  for (const recipe of recipes) {
    if (!executableRecipeIds.has(recipe.id)) {
      continue;
    }
    collectRecipeComponentSinks({
      recipe,
      recipeInputItems,
      candidateRecipeAltItems,
      reachableLiquidsConsumed,
      liquidConsumerRecipes,
      candidateRecipeAltLiquids,
    });
    const qualEntries = recipeQualitiesEligibleForHandheldTools({ index, recipe, allFurniture, operationalMachines });
    if (qualEntries.length > 0) {
      accessibleQualityRecipes.push(recipe);
      for (const [quality, level] of qualEntries) {
        noteMinQualityLevel(usedToolQualityMinLevel, quality, level);
      }
    }
  }
};

const noteSimpleToolModifierOp = (params: {
  readonly kind: AccessibleSimpleQualityOp['kind'];
  readonly id: string;
  readonly modifier: { readonly quality: string; readonly bonusByLevel: readonly number[] } | undefined;
  readonly baseQualities?: Readonly<Record<string, number>> | undefined;
  readonly requireEmptyVessel?: boolean | undefined;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly simpleOps: AccessibleSimpleQualityOp[];
}): void => {
  const { kind, id, modifier, baseQualities, requireEmptyVessel, usedToolQualityMinLevel, simpleOps } = params;
  if (!modifier) {
    return;
  }
  const firstPositive = modifier.bonusByLevel.findIndex((bonus) => bonus > 0);
  if (firstPositive >= 0) {
    const level = firstPositive + 1;
    noteMinQualityLevel(usedToolQualityMinLevel, modifier.quality, level);
    simpleOps.push({
      kind,
      id,
      qualities: { [modifier.quality]: level },
      baseQualities,
      isModifier: true,
      ...(requireEmptyVessel ? { requireEmptyVessel: true } : {}),
    });
  }
};

const verifyServiceSinkWitness = (
  ctx: {
    readonly index: StaticReachabilityIndex;
    readonly world: WorldSources;
    readonly constructiveView: ConstructiveClosureView;
    readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  },
  query: BoundServiceWitnessQuery,
): { readonly feasible: boolean; readonly unproven: boolean } => {
  if (ctx.verifyBoundServiceWitness) {
    return ctx.verifyBoundServiceWitness(query);
  }
  if (!skillsReady(ctx.index.registry, query.requiredSkills, ctx.constructiveView.skills)) {
    return { feasible: false, unproven: false };
  }
  const res = solveServiceBundleAtView({
    index: ctx.index,
    world: ctx.world,
    view: ctx.constructiveView,
    query,
  });
  return { feasible: res.feasible, unproven: res.unproven };
};

const isDirectWorldItem = (world: WorldSources, itemId: string): boolean =>
  world.replenishingItems.has(itemId) || (world.directFiniteItemCaps.get(itemId) ?? 0) >= 1;

const hasDirectItemRecoveryWitness = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  itemId: string,
  qualities: Readonly<Record<string, number>>,
): boolean => {
  if (!isDirectWorldItem(world, itemId)) {
    return false;
  }
  const partNeeds = new Map<string, number>([[itemId, 1]]);
  for (const [q, lvl] of Object.entries(qualities)) {
    if (!directQualityMetExcludingParts({ index, world, quality: q, level: lvl, partNeeds })) {
      return false;
    }
  }
  return true;
};

const hasJointItemRecoveryWitness = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly itemId: string;
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly requireEmptyVessel?: boolean | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    availableQualities,
    itemId,
    qualities,
    requireEmptyVessel = false,
  } = params;
  const quals = qualities ?? {};
  const hasQuals = Object.keys(quals).length > 0;
  if (!(hasQuals || requireEmptyVessel)) {
    return { feasible: true, unproven: false };
  }
  if (hasQuals && !allQualitiesMetIn(availableQualities, quals, `item:${itemId}`)) {
    return { feasible: false, unproven: false };
  }
  const directEmptyReady =
    !requireEmptyVessel ||
    hasDirectEmptyVesselForRecovery({
      index,
      world,
      replenishingEmptyVessels: constructiveView.replenishingEmptyVessels,
      itemId,
    });
  if (directEmptyReady && hasDirectItemRecoveryWitness(index, world, itemId, quals)) {
    return { feasible: true, unproven: false };
  }
  return verifyServiceSinkWitness(
    { index, world, constructiveView, verifyBoundServiceWitness },
    {
      requiredSkills: {},
      requiredParts: [itemId],
      ...(hasQuals ? { requiredQualities: quals } : {}),
      ...(requireEmptyVessel ? { requiredEmptyVessels: [itemId] } : {}),
    },
  );
};

const recordVerifiedRecoveryOp = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly itemId: string;
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly requireEmptyVessel?: boolean | undefined;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly accessibleRecoveryItems: Set<string>;
  readonly unprovenConstructiveItems: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly simpleOps: AccessibleSimpleQualityOp[];
}): boolean => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    itemId,
    qualities,
    requireEmptyVessel = false,
    availableQualities,
    accessibleRecoveryItems,
    unprovenConstructiveItems,
    usedToolQualityMinLevel,
    simpleOps,
  } = params;
  const quals = qualities ?? {};
  const res = hasJointItemRecoveryWitness({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    availableQualities,
    itemId,
    qualities: quals,
    requireEmptyVessel,
  });
  if (res.feasible) {
    accessibleRecoveryItems.add(itemId);
    if (Object.keys(quals).length > 0) {
      noteQualityRecord(usedToolQualityMinLevel, quals);
      simpleOps.push({
        kind: 'itemRecovery',
        id: itemId,
        qualities: quals,
        ...(requireEmptyVessel ? { requireEmptyVessel: true } : {}),
      });
    }
    return true;
  }
  if (res.unproven) {
    unprovenConstructiveItems.add(itemId);
  }
  return false;
};

const recordSalvageRecoverySink = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly def: ItemDef;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly accessibleRecoveryItems: Set<string>;
  readonly unprovenConstructiveItems: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly simpleOps: AccessibleSimpleQualityOp[];
}): void => {
  const { def, accessibleRecoveryItems, usedToolQualityMinLevel, simpleOps } = params;
  if (def.salvage === undefined) {
    return;
  }
  const isVessel = def.vessel !== undefined;
  const salvageOk = isVessel
    ? recordVerifiedRecoveryOp({ ...params, itemId: def.id, qualities: undefined, requireEmptyVessel: true })
    : true;
  if (!salvageOk) {
    return;
  }
  accessibleRecoveryItems.add(def.id);
  noteSimpleToolModifierOp({
    kind: 'itemRecovery',
    id: def.id,
    modifier: def.salvageLiquidRecovery?.toolModifier,
    usedToolQualityMinLevel,
    simpleOps,
    ...(isVessel ? { requireEmptyVessel: true } : {}),
  });
};

const collectSingleItemRecoverySinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly def: ItemDef;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly accessibleRecoveryItems: Set<string>;
  readonly unprovenConstructiveItems: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly simpleOps: AccessibleSimpleQualityOp[];
}): void => {
  const { def, usedToolQualityMinLevel, simpleOps } = params;
  const isVessel = def.vessel !== undefined;
  recordSalvageRecoverySink(params);
  if (def.unpack) {
    recordVerifiedRecoveryOp({ ...params, itemId: def.id, qualities: def.unpack.qualities });
  }
  if (!def.disassembly) {
    return;
  }
  const quals = def.disassembly.qualities ?? {};
  if (!recordVerifiedRecoveryOp({ ...params, itemId: def.id, qualities: quals, requireEmptyVessel: isVessel })) {
    return;
  }
  const emptyTag = isVessel ? { requireEmptyVessel: true as const } : {};
  for (const row of def.disassembly.yields) {
    noteSimpleToolModifierOp({
      kind: 'itemRecovery',
      id: def.id,
      modifier: row.toolModifier,
      baseQualities: quals,
      usedToolQualityMinLevel,
      simpleOps,
      ...emptyTag,
    });
  }
  noteSimpleToolModifierOp({
    kind: 'itemRecovery',
    id: def.id,
    modifier: def.disassembly.liquidRecovery?.toolModifier,
    baseQualities: quals,
    usedToolQualityMinLevel,
    simpleOps,
    ...emptyTag,
  });
};

const collectItemSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly reachableItems: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly accessibleRecoveryItems: Set<string>;
  readonly unprovenConstructiveItems: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly reachableLiquidsConsumed: Set<string>;
  readonly liquidConsumerLights: Map<string, string[]>;
  readonly simpleOps: AccessibleSimpleQualityOp[];
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    reachableItems,
    availableQualities,
    accessibleRecoveryItems,
    unprovenConstructiveItems,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
    liquidConsumerLights,
    simpleOps,
  } = params;
  for (const itemId of reachableItems) {
    const def = index.registry.items.get(itemId);
    if (!def) {
      continue;
    }
    collectSingleItemRecoverySinks({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      def,
      availableQualities,
      accessibleRecoveryItems,
      unprovenConstructiveItems,
      usedToolQualityMinLevel,
      simpleOps,
    });
    const lf = def.light?.liquidFuel;
    if (
      lf &&
      lf.microlitresPerGameSecond > 0 &&
      (def.light?.burning?.ignition !== 'firestarter' ||
        index.igniterItems.some(
          (ig) =>
            reachableItems.has(ig) &&
            (ig !== def.id || world.replenishingItems.has(ig) || (world.directFiniteItemCaps.get(ig) ?? 0) >= 2),
        ))
    ) {
      for (const liquid of lf.accepts) {
        reachableLiquidsConsumed.add(liquid);
        pushToMapList(liquidConsumerLights, liquid, def.id);
      }
    }
  }
};

const isFurnitureRemovableForSink = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly craftableEntities: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly furnitureId: string;
}): boolean => {
  const { index, world, craftableEntities, availableQualities, furnitureId } = params;
  if ((world.removableFurnitureCounts.get(furnitureId) ?? 0) > 0 || craftableEntities.has(furnitureId)) {
    return true;
  }
  return world.conditionallyRemovableFurniture.some(
    (cond) =>
      cond.furniture === furnitureId &&
      cond.blockers.every((b) => {
        const work = index.registry.furniture.get(b)?.takeApart?.yield;
        return work !== undefined && allQualitiesMetIn(availableQualities, work.qualities, `furn:${b}`);
      }),
  );
};

const hasDirectHousingServiceWitness = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly furnitureId: string;
  readonly requiredParts: readonly string[];
  readonly qualities: Readonly<Record<string, number>>;
}): boolean => {
  const { index, world, furnitureId, requiredParts, qualities } = params;
  if ((world.directPlacedFurnitureCounts.get(furnitureId) ?? 0) < 1) {
    return false;
  }
  const partNeeds = new Map<string, number>();
  for (const part of requiredParts) {
    partNeeds.set(part, (partNeeds.get(part) ?? 0) + 1);
  }
  for (const [part, need] of partNeeds) {
    if (!(world.replenishingItems.has(part) || (world.directFiniteItemCaps.get(part) ?? 0) >= need)) {
      return false;
    }
  }
  for (const [q, lvl] of Object.entries(qualities)) {
    if (!directQualityMetExcludingParts({ index, world, quality: q, level: lvl, partNeeds })) {
      return false;
    }
  }
  return true;
};

const hasJointHousingServiceWitness = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly furnitureId: string;
  readonly requiredParts: readonly string[];
  readonly qualities: Readonly<Record<string, number>>;
  readonly skills: Readonly<Record<string, number>>;
  readonly requiredToolItem?: string | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    furnitureId,
    requiredParts,
    qualities,
    skills,
    requiredToolItem,
  } = params;
  if (verifyBoundServiceWitness) {
    return verifyBoundServiceWitness({
      requiredSkills: skills,
      requiredFurniture: [furnitureId],
      requiredParts,
      requiredQualities: qualities,
      requiredToolItem,
    });
  }
  if (!skillsReady(index.registry, skills, constructiveView.skills)) {
    return { feasible: false, unproven: false };
  }
  if (
    requiredToolItem === undefined &&
    hasDirectHousingServiceWitness({ index, world, furnitureId, requiredParts, qualities })
  ) {
    return { feasible: true, unproven: false };
  }
  const res = solveConstructiveBundle({
    index,
    world,
    state: constructiveView,
    requiredCraftedEntities: [],
    cablesNeeded: 0,
    lockedChoices: [],
    neededLiquids: new Set(),
    requiredPresentFurniture: [furnitureId],
    requiredServiceParts: requiredParts,
    requiredServiceQualities: qualities,
    requiredToolItem,
  });
  return { feasible: res.feasible, unproven: res.unproven };
};

const collectHousingSlotRemovalSink = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly furnitureId: string;
  readonly among: readonly string[];
  readonly slot: NonNullable<ReturnType<StaticReachabilityIndex['partBlueprintByFurniture']['get']>>['slots'][number];
  readonly reachableItems: ReadonlySet<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly candidateHousingOps: CandidateHousingQualityOp[];
  readonly accessibleHousingParts: Set<string>;
  readonly unprovenHousingQualityMinLevel: Map<string, number>;
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    furnitureId,
    among,
    slot,
    reachableItems,
    usedToolQualityMinLevel,
    candidateHousingOps,
    accessibleHousingParts,
    unprovenHousingQualityMinLevel,
  } = params;
  const alwaysFailed = among.length === 1 && among[0] === slot.id;
  const initItem = alwaysFailed ? undefined : slot.initial?.item;
  const failItem = among.includes(slot.id) ? slot.failed?.item : undefined;
  if (initItem === undefined && failItem === undefined) {
    return;
  }
  if (Object.keys(slot.service.qualities).length > 0) {
    candidateHousingOps.push({
      furnitureId,
      requiredParts: [],
      qualities: slot.service.qualities,
      skills: slot.service.skills,
    });
  }
  const selfAccepted = [initItem, failItem].filter(
    (item): item is string =>
      item !== undefined &&
      slot.accepts.includes(item) &&
      reachableItems.has(item) &&
      !accessibleHousingParts.has(item),
  );
  if (selfAccepted.length === 0 && !needsToolQualityUpdate(usedToolQualityMinLevel, slot.service.qualities)) {
    return;
  }
  const res = hasJointHousingServiceWitness({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    furnitureId,
    requiredParts: [],
    qualities: slot.service.qualities,
    skills: slot.service.skills,
  });
  if (res.feasible) {
    noteQualityRecord(usedToolQualityMinLevel, slot.service.qualities);
    for (const item of selfAccepted) {
      accessibleHousingParts.add(item);
    }
  } else if (res.unproven) {
    noteQualityRecord(unprovenHousingQualityMinLevel, slot.service.qualities);
  }
};

const collectHousingSlotInstallSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly furnitureId: string;
  readonly slot: NonNullable<ReturnType<StaticReachabilityIndex['partBlueprintByFurniture']['get']>>['slots'][number];
  readonly reachableItems: ReadonlySet<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly candidateHousingOps: CandidateHousingQualityOp[];
  readonly accessibleHousingParts: Set<string>;
  readonly unprovenHousingParts: Set<string>;
  readonly unprovenHousingQualityMinLevel: Map<string, number>;
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    furnitureId,
    slot,
    reachableItems,
    usedToolQualityMinLevel,
    candidateHousingOps,
    accessibleHousingParts,
    unprovenHousingParts,
    unprovenHousingQualityMinLevel,
  } = params;
  const hasQuals = Object.keys(slot.service.qualities).length > 0;
  for (const part of slot.accepts) {
    if (!reachableItems.has(part)) {
      continue;
    }
    if (hasQuals) {
      candidateHousingOps.push({
        furnitureId,
        requiredParts: [part],
        qualities: slot.service.qualities,
        skills: slot.service.skills,
      });
    }
    if (accessibleHousingParts.has(part) && !needsToolQualityUpdate(usedToolQualityMinLevel, slot.service.qualities)) {
      continue;
    }
    const res = hasJointHousingServiceWitness({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      furnitureId,
      requiredParts: [part],
      qualities: slot.service.qualities,
      skills: slot.service.skills,
    });
    if (res.feasible) {
      accessibleHousingParts.add(part);
      noteQualityRecord(usedToolQualityMinLevel, slot.service.qualities);
    } else if (res.unproven) {
      unprovenHousingParts.add(part);
      noteQualityRecord(unprovenHousingQualityMinLevel, slot.service.qualities);
    }
  }
};

const collectFurnitureHousingSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly furnitureId: string;
  readonly reachableItems: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly candidateHousingOps: CandidateHousingQualityOp[];
  readonly accessibleHousingParts: Set<string>;
  readonly unprovenHousingParts: Set<string>;
  readonly unprovenHousingQualityMinLevel: Map<string, number>;
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    furnitureId,
    reachableItems,
    skills,
    availableQualities,
    usedToolQualityMinLevel,
    candidateHousingOps,
    accessibleHousingParts,
    unprovenHousingParts,
    unprovenHousingQualityMinLevel,
  } = params;
  const blueprint = index.partBlueprintByFurniture.get(furnitureId);
  if (!blueprint) {
    return;
  }
  const among = blueprint.failure?.among ?? [];
  for (const slot of blueprint.slots) {
    if (
      !(
        allQualitiesMetIn(availableQualities, slot.service.qualities) &&
        skillsReady(index.registry, slot.service.skills, skills)
      )
    ) {
      continue;
    }
    collectHousingSlotRemovalSink({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      furnitureId,
      among,
      slot,
      reachableItems,
      usedToolQualityMinLevel,
      candidateHousingOps,
      accessibleHousingParts,
      unprovenHousingQualityMinLevel,
    });
    collectHousingSlotInstallSinks({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      furnitureId,
      slot,
      reachableItems,
      usedToolQualityMinLevel,
      candidateHousingOps,
      accessibleHousingParts,
      unprovenHousingParts,
      unprovenHousingQualityMinLevel,
    });
  }
};

const collectReachableKeysForLock = (
  registry: Registry,
  reachableItems: ReadonlySet<string>,
  lockId: string,
): string[] => {
  const keys: string[] = [];
  for (const itemId of reachableItems) {
    if (registry.items.get(itemId)?.key?.lock === lockId) {
      keys.push(itemId);
    }
  }
  return keys;
};

const hasReachableKeyForUnlockedDoorFurniture = (
  registry: Registry,
  world: WorldSources,
  reachableItems: ReadonlySet<string>,
  furnitureId: string,
): boolean => {
  if (world.placedUnlockedKeyedDoors.size === 0) {
    return false;
  }
  const prefix = `${furnitureId}\0`;
  for (const ukDoor of world.placedUnlockedKeyedDoors) {
    if (
      ukDoor.startsWith(prefix) &&
      collectReachableKeysForLock(registry, reachableItems, ukDoor.slice(prefix.length)).length > 0
    ) {
      return true;
    }
  }
  return false;
};

const collectFurnitureQualitiesAndParts = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly reachableItems: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly furnitureId: string;
  readonly def: FurnitureDef;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly candidateHousingOps: CandidateHousingQualityOp[];
  readonly simpleOps: AccessibleSimpleQualityOp[];
  readonly accessibleHousingParts: Set<string>;
  readonly unprovenHousingParts: Set<string>;
  readonly unprovenHousingQualityMinLevel: Map<string, number>;
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    reachableItems,
    craftableEntities,
    skills,
    availableQualities,
    furnitureId,
    def,
    usedToolQualityMinLevel,
    candidateHousingOps,
    simpleOps,
    accessibleHousingParts,
    unprovenHousingParts,
    unprovenHousingQualityMinLevel,
  } = params;
  const excludeOwner = `furn:${furnitureId}`;
  const takeApartYield = def.takeApart?.yield;
  if (
    takeApartYield &&
    isFurnitureRemovableForSink({ index, world, craftableEntities, availableQualities, furnitureId }) &&
    allQualitiesMetIn(availableQualities, takeApartYield.qualities, excludeOwner)
  ) {
    const quals = takeApartYield.qualities ?? {};
    if (Object.keys(quals).length > 0) {
      noteQualityRecord(usedToolQualityMinLevel, quals);
      simpleOps.push({ kind: 'furnTakeApart', id: furnitureId, qualities: quals });
    }
    for (const row of takeApartYield.yields) {
      noteSimpleToolModifierOp({
        kind: 'furnTakeApart',
        id: furnitureId,
        modifier: row.toolModifier,
        baseQualities: quals,
        usedToolQualityMinLevel,
        simpleOps,
      });
    }
  }
  collectFurnitureHousingSinks({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    furnitureId,
    reachableItems,
    skills,
    availableQualities,
    usedToolQualityMinLevel,
    candidateHousingOps,
    accessibleHousingParts,
    unprovenHousingParts,
    unprovenHousingQualityMinLevel,
  });
  if (
    world.placedLockedDoorFurniture.has(furnitureId) ||
    hasReachableKeyForUnlockedDoorFurniture(index.registry, world, reachableItems, furnitureId)
  ) {
    for (const method of Object.values(def.door?.methods ?? {})) {
      noteMinQualityLevel(usedToolQualityMinLevel, method.quality, method.level);
      simpleOps.push({
        kind: 'doorLock',
        id: furnitureId,
        qualities: { [method.quality]: method.level },
        fuel: method.fuel,
      });
    }
  }
};

const collectBoardingAndActorSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly simpleOps: AccessibleSimpleQualityOp[];
}): void => {
  const { index, world, availableQualities, usedToolQualityMinLevel, simpleOps } = params;
  const { registry } = index;
  for (const boardingId of world.placedBoardings) {
    const work = registry.boardings.get(boardingId)?.takeApart;
    if (!(work && allQualitiesMetIn(availableQualities, work.qualities))) {
      continue;
    }
    const quals = work.qualities ?? {};
    if (Object.keys(quals).length > 0) {
      noteQualityRecord(usedToolQualityMinLevel, quals);
      simpleOps.push({ kind: 'boarding', id: boardingId, qualities: quals });
    }
    for (const row of work.yields) {
      noteSimpleToolModifierOp({
        kind: 'boarding',
        id: boardingId,
        modifier: row.toolModifier,
        baseQualities: quals,
        usedToolQualityMinLevel,
        simpleOps,
      });
    }
  }
  for (const actorId of world.actorTypes) {
    const dismember = readActorSummary(index, actorId)?.dismember;
    if (dismember) {
      noteMinQualityLevel(usedToolQualityMinLevel, dismember.quality, dismember.level);
      simpleOps.push({ kind: 'actorDismember', id: actorId, qualities: { [dismember.quality]: dismember.level } });
    }
  }
};

const generatorFurnitureAcceptsLiquid = (
  world: WorldSources,
  craftableEntities: ReadonlySet<string>,
  furnitureId: string,
  genSpec: NonNullable<ReturnType<typeof resolveGeneratorHousingBurnSpec>>,
): boolean => {
  const placedHasRoom =
    (world.placedFurnitureCounts.get(furnitureId) ?? 0) > 0 &&
    genSpec.placedInitialFuelMicrolitres < genSpec.capacityMicrolitres - EPSILON;
  const canBurn =
    genSpec.canBurnMechanically &&
    (genSpec.burnsWithoutService || (genSpec.repairPlans?.length ?? 0) > 0 || Boolean(genSpec.repairPlansTruncated));
  return placedHasRoom || craftableEntities.has(furnitureId) || canBurn;
};

const collectWorldFurnitureAndActorSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly reachableItems: ReadonlySet<string>;
  readonly allFurniture: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly candidateHousingOps: CandidateHousingQualityOp[];
  readonly simpleOps: AccessibleSimpleQualityOp[];
  readonly reachableLiquidsConsumed: Set<string>;
  readonly liquidConsumerFurniture: Map<string, string[]>;
  readonly accessibleHousingParts: Set<string>;
  readonly unprovenHousingParts: Set<string>;
  readonly unprovenHousingQualityMinLevel: Map<string, number>;
}): string[] => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    reachableItems,
    allFurniture,
    craftableEntities,
    skills,
    availableQualities,
    usedToolQualityMinLevel,
    candidateHousingOps,
    simpleOps,
    reachableLiquidsConsumed,
    liquidConsumerFurniture,
    accessibleHousingParts,
    unprovenHousingParts,
    unprovenHousingQualityMinLevel,
  } = params;
  const { registry } = index;
  const socketedFurnitureIds: string[] = [];
  for (const furnitureId of allFurniture) {
    const def = registry.furniture.get(furnitureId);
    if (!def) {
      continue;
    }
    if ((def.power?.sockets?.length ?? 0) > 0) {
      socketedFurnitureIds.push(furnitureId);
    }
    const genSpec = resolveGeneratorHousingBurnSpec(registry, furnitureId, reachableItems);
    if (genSpec && generatorFurnitureAcceptsLiquid(world, craftableEntities, furnitureId, genSpec)) {
      reachableLiquidsConsumed.add(genSpec.liquid);
      pushToMapList(liquidConsumerFurniture, genSpec.liquid, furnitureId);
    }
    collectFurnitureQualitiesAndParts({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      reachableItems,
      craftableEntities,
      skills,
      availableQualities,
      furnitureId,
      def,
      usedToolQualityMinLevel,
      candidateHousingOps,
      simpleOps,
      accessibleHousingParts,
      unprovenHousingParts,
      unprovenHousingQualityMinLevel,
    });
  }
  collectBoardingAndActorSinks({ index, world, availableQualities, usedToolQualityMinLevel, simpleOps });
  return socketedFurnitureIds;
};

const MAX_SUPPORT_SPARE_COMBOS = 64;

const mergeQualityReqs = (target: Record<string, number>, reqs: Readonly<Record<string, number>> | undefined): void => {
  if (!reqs) {
    return;
  }
  for (const [q, lvl] of Object.entries(reqs)) {
    if (lvl > (target[q] ?? 0)) {
      target[q] = lvl;
    }
  }
};

const isPlanFittingTransitivelyRemovable = (
  planById: ReadonlyMap<string, VehicleFittingPlan>,
  fitId: string,
  visited = new Set<string>(),
): boolean => {
  if (visited.has(fitId)) {
    return true;
  }
  visited.add(fitId);
  const entry = planById.get(fitId);
  if (!entry?.removable) {
    return false;
  }
  return entry.blockedBy.every((bl) => isPlanFittingTransitivelyRemovable(planById, bl, visited));
};

const collectTransitivePeelSet = (
  planById: ReadonlyMap<string, VehicleFittingPlan>,
  fitIds: readonly string[],
): Set<string> => {
  const seen = new Set<string>();
  const stack = [...fitIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    for (const bl of planById.get(id)?.blockedBy ?? []) {
      stack.push(bl);
    }
  }
  return seen;
};

const collectTransitivePeelQualities = (
  planById: ReadonlyMap<string, VehicleFittingPlan>,
  fitIds: readonly string[],
  out: Record<string, number>,
): boolean => {
  const seen = new Set<string>();
  const stack = [...fitIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const entry = planById.get(id);
    if (!entry?.removable) {
      return false;
    }
    for (const [q, lvl] of entry.qualities) {
      if (lvl > (out[q] ?? 0)) {
        out[q] = lvl;
      }
    }
    for (const bl of entry.blockedBy) {
      stack.push(bl);
    }
  }
  return true;
};

type VehicleBlueprintDef = NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
type BlueprintFittingDef = VehicleBlueprintDef['fittings'][number];

const MAX_ADDON_PEEL_CHECKS = 64;
const MAX_ADDON_PEEL_VISITS = 256;

interface CargoSpaceDonor {
  readonly vIdx: number;
  readonly fitId: string;
  readonly cargo: CargoCells;
  /** True when this donor refers to a physical copy of the same outcome class distinct from the target vehicle. */
  readonly distinctCopy?: boolean | undefined;
}

type VehicleCopyUpperBoundFn = (vIdx: number) => number;

const maxVehicleSpecCountInGroup = (
  group: WorldSources['placementChoiceGroups'] extends ReadonlyMap<string, infer G> ? G : never,
  specKey: string,
): number => {
  let best = 0;
  for (let i = 0; i < group.variants.length; i += 1) {
    if (group.variantCaps !== undefined && (group.variantCaps[i] ?? 0) <= 0) {
      continue;
    }
    const varCount = group.variants[i]!.vehicles.reduce(
      (sum, pv) => (pv.specKey === specKey ? sum + pv.count : sum),
      0,
    );
    if (varCount > best) {
      best = varCount;
    }
  }
  return best;
};

const maxVehicleOutcomeCopies = (world: WorldSources, vIdx: number): number => {
  const veh = world.vehicles[vIdx];
  if (!veh) {
    return 0;
  }
  let total = veh.count;
  for (const group of world.placementChoiceGroups.values()) {
    const bestInGroup = maxVehicleSpecCountInGroup(group, veh.specKey);
    if (bestInGroup <= 0) {
      continue;
    }
    if (!group.root) {
      return Number.POSITIVE_INFINITY;
    }
    total += bestInGroup * (group.initialCount ?? 1);
  }
  return total;
};

const createVehicleCopyUpperBoundFn = (world: WorldSources): VehicleCopyUpperBoundFn => {
  const cache = new Map<number, number>();
  return (vIdx) => {
    const hit = cache.get(vIdx);
    if (hit !== undefined) {
      return hit;
    }
    const bound = maxVehicleOutcomeCopies(world, vIdx);
    cache.set(vIdx, bound);
    return bound;
  };
};

const donorUsageKey = (donor: CargoSpaceDonor): string =>
  `${donor.vIdx}:${donor.fitId}:${donor.distinctCopy ? 'd' : 's'}`;

const expandSameVehicleDistinctCopyDonors = (
  vIdx: number,
  donors: readonly CargoSpaceDonor[],
  getVehicleCopyUpperBound: VehicleCopyUpperBoundFn,
): CargoSpaceDonor[] => {
  const canUseDistinct = getVehicleCopyUpperBound(vIdx) >= 2;
  const out: CargoSpaceDonor[] = [];
  for (const donor of donors) {
    out.push(donor);
    if (canUseDistinct && donor.vIdx === vIdx && !donor.distinctCopy) {
      out.push({ ...donor, distinctCopy: true });
    }
  }
  return out;
};

const donorsRespectCopyBounds = (
  targetVIdx: number,
  donors: readonly CargoSpaceDonor[],
  getVehicleCopyUpperBound: VehicleCopyUpperBoundFn,
): boolean => {
  const sameCopyCounts = new Map<string, number>();
  const distinctCopyCounts = new Map<string, number>();
  const otherCounts = new Map<string, number>();
  for (const donor of donors) {
    if (donor.vIdx === targetVIdx) {
      const targetMap = donor.distinctCopy ? distinctCopyCounts : sameCopyCounts;
      targetMap.set(donor.fitId, (targetMap.get(donor.fitId) ?? 0) + 1);
      continue;
    }
    const key = `${donor.vIdx}:${donor.fitId}`;
    const next = (otherCounts.get(key) ?? 0) + 1;
    if (next > getVehicleCopyUpperBound(donor.vIdx)) {
      return false;
    }
    otherCounts.set(key, next);
  }
  let extraTargetCopies = 0;
  for (const fitId of new Set<string>([...sameCopyCounts.keys(), ...distinctCopyCounts.keys()])) {
    const same = sameCopyCounts.get(fitId) ?? 0;
    const distinct = distinctCopyCounts.get(fitId) ?? 0;
    const extraForFit = Math.max(0, same - 1) + distinct;
    if (extraForFit > extraTargetCopies) {
      extraTargetCopies = extraForFit;
    }
  }
  return 1 + extraTargetCopies <= getVehicleCopyUpperBound(targetVIdx);
};

const bumpFitCount = (map: Map<string, number>, fitId: string): void => {
  map.set(fitId, (map.get(fitId) ?? 0) + 1);
};

const tallyCargoDonorPeels = (params: {
  readonly vIdx: number;
  readonly baseTargetPeels: readonly string[];
  readonly donors: readonly CargoSpaceDonor[];
}): {
  readonly targetPeelIds: Set<string>;
  readonly sameCopyCounts: Map<string, number>;
  readonly distinctCopyCounts: Map<string, number>;
  readonly otherVehicleFitCounts: Map<number, Map<string, number>>;
  readonly extraPeels: { readonly vIdx: number; readonly fitId: string }[];
} => {
  const { vIdx, baseTargetPeels, donors } = params;
  const targetPeelIds = new Set<string>(baseTargetPeels);
  const sameCopyCounts = new Map<string, number>();
  const distinctCopyCounts = new Map<string, number>();
  const otherVehicleFitCounts = new Map<number, Map<string, number>>();
  const extraPeels: { readonly vIdx: number; readonly fitId: string }[] = [];
  for (const donor of donors) {
    if (donor.vIdx === vIdx && !donor.distinctCopy) {
      targetPeelIds.add(donor.fitId);
      bumpFitCount(sameCopyCounts, donor.fitId);
    } else if (donor.vIdx === vIdx) {
      bumpFitCount(distinctCopyCounts, donor.fitId);
      extraPeels.push({ vIdx, fitId: donor.fitId });
    } else {
      let byFit = otherVehicleFitCounts.get(donor.vIdx);
      if (!byFit) {
        byFit = new Map<string, number>();
        otherVehicleFitCounts.set(donor.vIdx, byFit);
      }
      bumpFitCount(byFit, donor.fitId);
      extraPeels.push({ vIdx: donor.vIdx, fitId: donor.fitId });
    }
  }
  for (const [fitId, count] of sameCopyCounts) {
    for (let i = 1; i < count; i += 1) {
      extraPeels.push({ vIdx, fitId });
    }
  }
  return { targetPeelIds, sameCopyCounts, distinctCopyCounts, otherVehicleFitCounts, extraPeels };
};

const buildExtraVehicleOutcomes = (params: {
  readonly vIdx: number;
  readonly sameCopyCounts: ReadonlyMap<string, number>;
  readonly distinctCopyCounts: ReadonlyMap<string, number>;
  readonly otherVehicleFitCounts: ReadonlyMap<number, ReadonlyMap<string, number>>;
}): number[] => {
  const { vIdx, sameCopyCounts, distinctCopyCounts, otherVehicleFitCounts } = params;
  const extraOutcomes: number[] = [];
  let extraTargetCopies = 0;
  for (const fitId of new Set<string>([...sameCopyCounts.keys(), ...distinctCopyCounts.keys()])) {
    const extraForFit = Math.max(0, (sameCopyCounts.get(fitId) ?? 0) - 1) + (distinctCopyCounts.get(fitId) ?? 0);
    if (extraForFit > extraTargetCopies) {
      extraTargetCopies = extraForFit;
    }
  }
  for (let i = 0; i < extraTargetCopies; i += 1) {
    extraOutcomes.push(vIdx);
  }
  for (const [otherVIdx, byFit] of otherVehicleFitCounts) {
    const maxCopies = Math.max(...byFit.values());
    for (let i = 0; i < maxCopies; i += 1) {
      extraOutcomes.push(otherVIdx);
    }
  }
  return extraOutcomes;
};

const collectVehicleMountPeelRequirements = (params: {
  readonly vIdx: number;
  readonly baseTargetPeels: readonly string[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly donors: readonly CargoSpaceDonor[];
}): {
  readonly targetPeels: readonly string[];
  readonly targetPeelSet: ReadonlySet<string>;
  readonly extraVehicleOutcomes: readonly number[] | undefined;
  readonly extraVehiclePeels: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
} => {
  const { vIdx, baseTargetPeels, planById, donors } = params;
  const { targetPeelIds, sameCopyCounts, distinctCopyCounts, otherVehicleFitCounts, extraPeels } = tallyCargoDonorPeels(
    {
      vIdx,
      baseTargetPeels,
      donors,
    },
  );
  const extraOutcomes = buildExtraVehicleOutcomes({ vIdx, sameCopyCounts, distinctCopyCounts, otherVehicleFitCounts });
  const targetPeels = [...targetPeelIds];
  return {
    targetPeels,
    targetPeelSet: collectTransitivePeelSet(planById, targetPeels),
    extraVehicleOutcomes: extraOutcomes.length > 0 ? extraOutcomes : undefined,
    extraVehiclePeels: extraPeels.length > 0 ? extraPeels : undefined,
  };
};

interface VacantMountPlan {
  readonly requiredPeels: readonly string[];
  readonly installQualities: Readonly<Record<string, number>>;
  /** Vacant support fittings in bottom-up installation order (supports before dependents). */
  readonly vacantSupports: readonly BlueprintFittingDef[];
  /** Part counts recovered from peeling `requiredPeels` (and their transitive dependents) on this vehicle. */
  readonly peeledParts: ReadonlyMap<string, number>;
}

const buildSurvivingFittedMap = (
  plan: readonly VehicleFittingPlan[],
  peelSet: ReadonlySet<string>,
): Map<string, string> => {
  const out = new Map<string, string>();
  for (const fit of plan) {
    if (!peelSet.has(fit.id)) {
      out.set(fit.id, fit.part);
    }
  }
  return out;
};

const syntheticFittedVehicleItem = (params: {
  readonly factory: ItemFactory;
  readonly registry: Registry;
  readonly fitting: BlueprintFittingDef;
  readonly part: string;
  readonly cargoOverride?: CargoCells | undefined;
}): Item => {
  const { factory, registry, fitting, part, cargoOverride } = params;
  if (registry.items.get(part)?.vehicle?.cargoSpace) {
    const cargo = cargoOverride ?? (part === fitting.part ? fitting.cargo : undefined);
    if (cargo) {
      return cargoSpaceItem(factory, registry, part, cargo);
    }
  }
  return factory.create(registry, part);
};

interface VehicleBuildCheckContext {
  readonly registry: Registry;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly survivingOpenIds: ReadonlySet<string>;
}

const buildSyntheticVehicleFittings = (params: {
  readonly factory: ItemFactory;
  readonly registry: Registry;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly survivingOpenIds: ReadonlySet<string>;
  readonly fittedById: ReadonlyMap<string, string>;
  readonly cargoByFitId?: ReadonlyMap<string, CargoCells> | undefined;
}):
  | {
      readonly id: string;
      readonly at: ReturnType<typeof copyVehiclePlacement>['at'];
      readonly mirror?: ReturnType<typeof copyVehiclePlacement>['mirror'];
      readonly supportedBy: ReturnType<typeof copyVehiclePlacement>['supportedBy'];
      readonly service?: ReturnType<typeof copyVehiclePlacement>['service'];
      readonly site?: ReturnType<typeof copyVehiclePlacement>['site'];
      readonly behind?: ReturnType<typeof copyVehiclePlacement>['behind'];
      readonly drive?: ReturnType<typeof copyVehiclePlacement>['drive'];
      readonly open?: true;
      readonly item: Item;
    }[]
  | undefined => {
  const { factory, registry, fittingById, survivingOpenIds, fittedById, cargoByFitId } = params;
  const fittings: {
    readonly id: string;
    readonly at: ReturnType<typeof copyVehiclePlacement>['at'];
    readonly mirror?: ReturnType<typeof copyVehiclePlacement>['mirror'];
    readonly supportedBy: ReturnType<typeof copyVehiclePlacement>['supportedBy'];
    readonly service?: ReturnType<typeof copyVehiclePlacement>['service'];
    readonly site?: ReturnType<typeof copyVehiclePlacement>['site'];
    readonly behind?: ReturnType<typeof copyVehiclePlacement>['behind'];
    readonly drive?: ReturnType<typeof copyVehiclePlacement>['drive'];
    readonly open?: true;
    readonly item: Item;
  }[] = [];
  for (const [id, part] of fittedById) {
    const def = fittingById.get(id);
    if (!def) {
      return undefined;
    }
    fittings.push({
      ...copyVehiclePlacement(def),
      ...(survivingOpenIds.has(id) ? { open: true as const } : {}),
      item: syntheticFittedVehicleItem({ factory, registry, fitting: def, part, cargoOverride: cargoByFitId?.get(id) }),
    });
  }
  return fittings;
};

const isVehicleFittedMapValid = (
  ctx: VehicleBuildCheckContext,
  fittedById: ReadonlyMap<string, string>,
  cargoByFitId?: ReadonlyMap<string, CargoCells>,
): boolean => {
  const { registry, blueprint, sites, fittingById, survivingOpenIds } = ctx;
  if (fittedById.size === 0) {
    return false;
  }
  if (vehicleSitesIssues(registry, blueprint.fittings, (support) => fittedById.get(support)).length > 0) {
    return false;
  }
  if (!claimed(registry.inventory, 'player')) {
    return true;
  }
  const fittings = buildSyntheticVehicleFittings({
    factory: new ItemFactory(),
    registry,
    fittingById,
    survivingOpenIds,
    fittedById,
    cargoByFitId,
  });
  return (
    fittings !== undefined &&
    buildProblem(registry, { blueprint: blueprint.id, sites: [...sites], fittings }) === undefined
  );
};

const addVacantPrecedenceEdge = (
  succs: Map<string, Set<string>>,
  inDegree: Map<string, number>,
  from: string,
  to: string,
): void => {
  const out = succs.get(from);
  if (!out || out.has(to)) {
    return;
  }
  out.add(to);
  inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
};

const buildVacantPrecedenceGraph = (
  registry: Registry,
  vacantFittings: readonly BlueprintFittingDef[],
  fittedById: ReadonlyMap<string, string>,
): {
  readonly byId: Map<string, BlueprintFittingDef>;
  readonly succs: Map<string, Set<string>>;
  readonly inDegree: Map<string, number>;
} => {
  const byId = new Map(vacantFittings.map((f) => [f.id, f]));
  const succs = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();
  for (const f of vacantFittings) {
    succs.set(f.id, new Set());
    inDegree.set(f.id, 0);
  }
  for (const f of vacantFittings) {
    for (const supId of f.supportedBy) {
      if (byId.has(supId)) {
        addVacantPrecedenceEdge(succs, inDegree, supId, f.id);
      }
    }
    const coverPart = f.behind !== undefined && byId.has(f.behind) ? fittedById.get(f.behind) : undefined;
    if (f.behind !== undefined && coverPart !== undefined && !registry.items.get(coverPart)?.vehicle?.opening) {
      addVacantPrecedenceEdge(succs, inDegree, f.id, f.behind);
    }
  }
  return { byId, succs, inDegree };
};

/**
 * Returns a valid runtime installation order for `vacantFittings` (each fitted with its assigned part in
 * `fittedById`), or `undefined` if supports (`sup -> f`) and shut non-opening `behind` covers (`f -> f.behind`)
 * form a cycle so no step-by-step installation order can succeed at runtime (`vehiclePartJob.ts`, `coverRefusal`).
 */
const validVacantInstallOrder = (
  registry: Registry,
  vacantFittings: readonly BlueprintFittingDef[],
  fittedById: ReadonlyMap<string, string>,
): readonly BlueprintFittingDef[] | undefined => {
  const { byId, succs, inDegree } = buildVacantPrecedenceGraph(registry, vacantFittings, fittedById);
  const queue = vacantFittings.filter((f) => (inDegree.get(f.id) ?? 0) === 0);
  const order: BlueprintFittingDef[] = [];
  for (const cur of queue) {
    order.push(cur);
    for (const nxt of succs.get(cur.id) ?? []) {
      const deg = (inDegree.get(nxt) ?? 0) - 1;
      inDegree.set(nxt, deg);
      if (deg === 0) {
        queue.push(byId.get(nxt)!);
      }
    }
  }
  return order.length === vacantFittings.length ? order : undefined;
};

const isVacantInstallSequenceValid = (params: {
  readonly buildCtx: VehicleBuildCheckContext;
  readonly survivingFitted: ReadonlyMap<string, string>;
  readonly order: readonly BlueprintFittingDef[];
  readonly candidateFitted: ReadonlyMap<string, string>;
  readonly cargoByFitId?: ReadonlyMap<string, CargoCells> | undefined;
}): boolean => {
  const { buildCtx, survivingFitted, order, candidateFitted, cargoByFitId } = params;
  const stepFitted = new Map(survivingFitted);
  for (const f of order) {
    const part = candidateFitted.get(f.id);
    if (part === undefined) {
      return false;
    }
    stepFitted.set(f.id, part);
    if (!isVehicleFittedMapValid(buildCtx, stepFitted, cargoByFitId)) {
      return false;
    }
  }
  return true;
};

const orderVacantSupportsForPrefix = (
  registry: Registry,
  vacantSupports: readonly BlueprintFittingDef[],
): readonly BlueprintFittingDef[] => {
  if (vacantSupports.length <= 1) {
    return vacantSupports;
  }
  const defaultFitted = new Map(vacantSupports.map((f) => [f.id, f.part]));
  return validVacantInstallOrder(registry, vacantSupports, defaultFitted) ?? vacantSupports;
};

const collectPeeledPartCounts = (
  planById: ReadonlyMap<string, VehicleFittingPlan>,
  peelSet: ReadonlySet<string>,
): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const fitId of peelSet) {
    const part = planById.get(fitId)?.part;
    if (part !== undefined) {
      counts.set(part, (counts.get(part) ?? 0) + 1);
    }
  }
  return counts;
};

const subtractPeeledPartsFromRequired = (
  requiredParts: readonly string[],
  peeledParts: ReadonlyMap<string, number>,
): string[] => {
  if (peeledParts.size === 0) {
    return [...requiredParts];
  }
  const remaining = new Map(peeledParts);
  const out: string[] = [];
  for (const part of requiredParts) {
    const avail = remaining.get(part) ?? 0;
    if (avail > 0) {
      remaining.set(part, avail - 1);
    } else {
      out.push(part);
    }
  }
  return out;
};

const collectCoverPeelForFitting = (params: {
  readonly registry: Registry;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly presentIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly fitting: BlueprintFittingDef;
  readonly requiredPeels: Set<string>;
}): boolean => {
  const { registry, fittingById, planById, presentIds, openIds, fitting, requiredPeels } = params;
  const cover = fitting.behind === undefined ? undefined : fittingById.get(fitting.behind);
  if (cover === undefined || !presentIds.has(cover.id) || !isShutNonOpeningCover(registry, cover, openIds)) {
    return true;
  }
  if (!isPlanFittingTransitivelyRemovable(planById, cover.id)) {
    return false;
  }
  requiredPeels.add(cover.id);
  return true;
};

const visitVacantMountFitting = (params: {
  readonly registry: Registry;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly presentIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly fitting: BlueprintFittingDef;
  readonly isTarget: boolean;
  readonly visited: Set<string>;
  readonly requiredPeels: Set<string>;
  readonly installQualities: Record<string, number>;
  readonly vacantSupports: BlueprintFittingDef[];
}): boolean => {
  const { fitting, isTarget, visited, installQualities, vacantSupports } = params;
  if (visited.has(fitting.id)) {
    return true;
  }
  visited.add(fitting.id);
  if (!(fitting.service && collectCoverPeelForFitting(params))) {
    return false;
  }
  mergeQualityReqs(installQualities, fitting.service.qualities);
  for (const supId of fitting.supportedBy) {
    if (params.presentIds.has(supId)) {
      continue;
    }
    const sup = params.fittingById.get(supId);
    if (!(sup && visitVacantMountFitting({ ...params, fitting: sup, isTarget: false }))) {
      return false;
    }
  }
  if (!isTarget) {
    vacantSupports.push(fitting);
  }
  return true;
};

const collectVacantMountRequirements = (params: {
  readonly registry: Registry;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly presentIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly fitting: BlueprintFittingDef;
}): VacantMountPlan | undefined => {
  const { registry, fittingById, planById, presentIds, openIds, fitting } = params;
  const rootPeels = new Set<string>();
  let peelSet = new Set<string>();
  for (;;) {
    const effectivePresentIds = new Set<string>();
    for (const id of presentIds) {
      if (!peelSet.has(id)) {
        effectivePresentIds.add(id);
      }
    }
    const requiredPeels = new Set<string>(rootPeels);
    const installQualities: Record<string, number> = {};
    const vacantSupports: BlueprintFittingDef[] = [];
    const ok = visitVacantMountFitting({
      registry,
      fittingById,
      planById,
      presentIds: effectivePresentIds,
      openIds,
      fitting,
      isTarget: true,
      visited: new Set<string>(),
      requiredPeels,
      installQualities,
      vacantSupports,
    });
    if (!ok) {
      return undefined;
    }
    for (const id of requiredPeels) {
      rootPeels.add(id);
    }
    const nextPeelSet = collectTransitivePeelSet(planById, [...rootPeels]);
    if (nextPeelSet.size === peelSet.size) {
      return {
        requiredPeels: [...rootPeels],
        installQualities,
        vacantSupports: orderVacantSupportsForPrefix(registry, vacantSupports),
        peeledParts: collectPeeledPartCounts(planById, nextPeelSet),
      };
    }
    peelSet = nextPeelSet;
  }
};

const directItemQualityMetExcludingParts = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly quality: string;
  readonly level: number;
  readonly partNeeds: ReadonlyMap<string, number>;
}): boolean => {
  const { index, world, quality, level, partNeeds } = params;
  for (const e of index.itemsByQuality.get(quality) ?? []) {
    if (e.level < level || e.hasConsumableSlot) {
      continue;
    }
    if (world.replenishingPristineItems.has(e.item)) {
      return true;
    }
    const total = world.replenishingItems.has(e.item)
      ? Number.POSITIVE_INFINITY
      : (world.directFiniteItemCaps.get(e.item) ?? 0);
    const usable = usableToolCopiesAfterParts({
      total,
      damagedBins: world.directDamagedItemBins.get(e.item),
      explicitPristine: world.directPristineItemCaps.get(e.item),
      reservedTotal: partNeeds.get(e.item) ?? 0,
    });
    if (usable >= 1) {
      return true;
    }
  }
  return false;
};

const directFurnitureQualityMet = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  quality: string,
  level: number,
): boolean => {
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      if ((world.directPlacedFurnitureCounts.get(fId) ?? 0) < 1) {
        continue;
      }
      const def = index.registry.furniture.get(fId);
      if (def?.workstation && !isMachine(def) && (def.workstation.qualities[quality] ?? 0) >= level) {
        return true;
      }
    }
  }
  return false;
};

const directQualityMetExcludingParts = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly quality: string;
  readonly level: number;
  readonly partNeeds: ReadonlyMap<string, number>;
}): boolean =>
  directItemQualityMetExcludingParts(params) ||
  directFurnitureQualityMet(params.index, params.world, params.quality, params.level);

const hasSurvivingVehiclePeelPlan = (params: {
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly requiredPeels: readonly string[];
  readonly requireSurvivingVehicle: boolean;
  readonly requiredSurvivingFittings?: readonly string[] | undefined;
}): boolean => {
  const { planById, requiredPeels, requireSurvivingVehicle, requiredSurvivingFittings } = params;
  if (!(requireSurvivingVehicle || (requiredSurvivingFittings?.length ?? 0) > 0)) {
    return true;
  }
  const peelSet = collectTransitivePeelSet(planById, requiredPeels);
  if (peelSet.size >= planById.size) {
    return false;
  }
  return !(requiredSurvivingFittings ?? []).some((id) => !planById.has(id) || peelSet.has(id));
};

const hasDirectVehicleMountWitness = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly vIdx: number;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly requiredPeels: readonly string[];
  readonly requiredParts: readonly string[];
  readonly installQualities: Readonly<Record<string, number>> | undefined;
  readonly requireSurvivingVehicle: boolean;
  readonly requiredSurvivingFittings?: readonly string[] | undefined;
}): boolean => {
  const {
    index,
    world,
    vIdx,
    planById,
    requiredPeels,
    requiredParts,
    installQualities,
    requireSurvivingVehicle,
    requiredSurvivingFittings,
  } = params;
  if (
    (world.vehicles[vIdx]?.count ?? 0) < 1 ||
    !hasSurvivingVehiclePeelPlan({ planById, requiredPeels, requireSurvivingVehicle, requiredSurvivingFittings })
  ) {
    return false;
  }
  const partNeeds = new Map<string, number>();
  for (const part of requiredParts) {
    partNeeds.set(part, (partNeeds.get(part) ?? 0) + 1);
  }
  for (const [part, need] of partNeeds) {
    if (!(world.replenishingItems.has(part) || (world.directFiniteItemCaps.get(part) ?? 0) >= need)) {
      return false;
    }
  }
  const allQualities: Record<string, number> = {};
  mergeQualityReqs(allQualities, installQualities);
  if (!collectTransitivePeelQualities(planById, requiredPeels, allQualities)) {
    return false;
  }
  for (const [q, lvl] of Object.entries(allQualities)) {
    if (!directQualityMetExcludingParts({ index, world, quality: q, level: lvl, partNeeds })) {
      return false;
    }
  }
  return true;
};

const hasJointVehicleMountWitness = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly requiredPeels: readonly string[];
  readonly requiredParts: readonly string[];
  readonly directRequiredParts?: readonly string[] | undefined;
  readonly extraVehicleOutcomes?: readonly number[] | undefined;
  readonly extraVehiclePeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly installQualities: Readonly<Record<string, number>> | undefined;
  readonly preliminaryStages?: readonly PreliminaryMountStage[] | undefined;
  readonly requiredToolItem?: string | undefined;
  readonly requireSurvivingVehicle: boolean;
  readonly requiredSurvivingFittings?: readonly string[] | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    planById,
    requiredPeels,
    requiredParts,
    directRequiredParts,
    extraVehicleOutcomes,
    extraVehiclePeels,
    installQualities,
    preliminaryStages,
    requiredToolItem,
    requireSurvivingVehicle,
    requiredSurvivingFittings,
  } = params;
  if (!hasSurvivingVehiclePeelPlan({ planById, requiredPeels, requireSurvivingVehicle, requiredSurvivingFittings })) {
    return { feasible: false, unproven: false };
  }
  const hasExtraVehicles = (extraVehicleOutcomes?.length ?? 0) > 0 || (extraVehiclePeels?.length ?? 0) > 0;
  const directParts = directRequiredParts ?? [
    ...(preliminaryStages?.flatMap((st) => st.requiredParts) ?? []),
    ...requiredParts,
  ];
  const directQuals: Record<string, number> = {};
  for (const st of preliminaryStages ?? []) {
    mergeQualityReqs(directQuals, st.requiredQualities);
  }
  mergeQualityReqs(directQuals, installQualities);
  if (
    !hasExtraVehicles &&
    requiredToolItem === undefined &&
    hasDirectVehicleMountWitness({
      index,
      world,
      vIdx,
      planById,
      requiredPeels,
      requiredParts: directParts,
      installQualities: directQuals,
      requireSurvivingVehicle,
      requiredSurvivingFittings,
    })
  ) {
    return { feasible: true, unproven: false };
  }
  const targetPeelEntries = requiredPeels.map((fitId) => ({ vIdx, fitId }));
  return verifyServiceSinkWitness(
    { index, world, constructiveView, verifyBoundServiceWitness },
    {
      requiredSkills: {},
      requiredVehicleOutcomes: [vIdx, ...(extraVehicleOutcomes ?? [])],
      requiredVehiclePeels: [...targetPeelEntries, ...(extraVehiclePeels ?? [])],
      requiredTargetVehiclePeels: targetPeelEntries,
      requiredSurvivingVehicleOutcomes: requireSurvivingVehicle ? [vIdx] : undefined,
      requiredSurvivingVehicleFittings: requiredSurvivingFittings?.map((fitId) => ({ vIdx, fitId })),
      preliminaryServiceStages: preliminaryStages,
      requiredParts,
      requiredQualities: installQualities,
      requiredToolItem,
    },
  );
};

type SpareCopyUpperBoundFn = (itemId: string, needed: number) => number;

const createSpareCopyUpperBoundFn = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  constructiveView: ConstructiveClosureView,
): SpareCopyUpperBoundFn => {
  const cache = new Map<string, { readonly value: number; readonly exact: boolean; readonly goalAsked: number }>();
  return (itemId, needed) => {
    if (world.replenishingItems.has(itemId)) {
      return Number.POSITIVE_INFINITY;
    }
    const direct = world.directFiniteItemCaps.get(itemId) ?? 0;
    if (direct >= needed) {
      return direct;
    }
    const hit = cache.get(itemId);
    if (hit && (hit.exact || hit.value >= needed || hit.goalAsked >= needed)) {
      return hit.value;
    }
    const res = solveConstructiveMaxTarget({
      index,
      world,
      state: constructiveView,
      directOnly: false,
      itemWeights: new Map([[itemId, 1]]),
      goal: needed,
      stopBelowGoal: false,
    });
    if (res.unproven) {
      cache.set(itemId, { value: Number.POSITIVE_INFINITY, exact: false, goalAsked: needed });
      return Number.POSITIVE_INFINITY;
    }
    cache.set(itemId, { value: res.value, exact: res.value < needed, goalAsked: needed });
    return res.value;
  };
};

interface SupportSparePrefix {
  readonly parts: readonly string[];
  readonly counts: ReadonlyMap<string, number>;
  readonly fittedById: ReadonlyMap<string, string>;
  readonly cargoByFitId: ReadonlyMap<string, CargoCells>;
  readonly donors: readonly CargoSpaceDonor[];
  readonly donorUseCounts: ReadonlyMap<string, number>;
  readonly sameVehiclePeels: readonly string[];
  readonly survivingFitted: ReadonlyMap<string, string>;
  readonly survivingOpenIds: ReadonlySet<string>;
}

interface SupportSpareOption {
  readonly item: string;
  readonly cargo?: CargoCells | undefined;
  readonly donor?: CargoSpaceDonor | undefined;
}

const orderSupportSpareCandidates = (candidates: readonly string[], world: WorldSources): string[] =>
  [...candidates].sort((a, b) => {
    const aDirect = world.replenishingItems.has(a)
      ? Number.POSITIVE_INFINITY
      : (world.directFiniteItemCaps.get(a) ?? 0);
    const bDirect = world.replenishingItems.has(b)
      ? Number.POSITIVE_INFINITY
      : (world.directFiniteItemCaps.get(b) ?? 0);
    const aRank = aDirect >= 1 ? 0 : 1;
    const bRank = bDirect >= 1 ? 0 : 1;
    if (aRank !== bRank) {
      return aRank - bRank;
    }
    if (aDirect !== bDirect) {
      return bDirect - aDirect;
    }
    return compareCodeUnits(a, b);
  });

const collectSupportSpareOptions = (params: {
  readonly vIdx: number;
  readonly supFitting: BlueprintFittingDef;
  readonly peelSet: ReadonlySet<string>;
  readonly candidates: readonly string[];
  readonly world: WorldSources;
  readonly registry: Registry;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): SupportSpareOption[] => {
  const { vIdx, supFitting, peelSet, candidates, world, registry, cargoDonorsByPart, getVehicleCopyUpperBound } =
    params;
  const canReuseOwnCargo = peelSet.has(supFitting.id) && supFitting.cargo !== undefined;
  const out: SupportSpareOption[] = [];
  for (const item of orderSupportSpareCandidates(candidates, world)) {
    if (!registry.items.get(item)?.vehicle?.cargoSpace) {
      out.push({ item });
      continue;
    }
    const seenDonors = new Set<string>();
    if (canReuseOwnCargo && item === supFitting.part) {
      const ownDonor: CargoSpaceDonor = { vIdx, fitId: supFitting.id, cargo: supFitting.cargo! };
      seenDonors.add(donorUsageKey(ownDonor));
      out.push({ item, cargo: ownDonor.cargo, donor: ownDonor });
    }
    for (const donor of expandSameVehicleDistinctCopyDonors(
      vIdx,
      cargoDonorsByPart.get(item) ?? [],
      getVehicleCopyUpperBound,
    )) {
      const key = donorUsageKey(donor);
      if (seenDonors.has(key)) {
        continue;
      }
      seenDonors.add(key);
      out.push({ item, cargo: donor.cargo, donor });
    }
  }
  return out;
};

const resolveSupportPrefixAfterSameVehicleDonor = (params: {
  readonly prefix: SupportSparePrefix;
  readonly assignedSupports: readonly BlueprintFittingDef[];
  readonly supFitting: BlueprintFittingDef;
  readonly donor: CargoSpaceDonor;
  readonly baseRequiredPeels: readonly string[];
  readonly baseInstallQualities: Readonly<Record<string, number>>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly requiredSurvivingFittings: readonly string[];
}):
  | {
      readonly sameVehiclePeels: readonly string[];
      readonly survivingFitted: ReadonlyMap<string, string>;
      readonly survivingOpenIds: ReadonlySet<string>;
      readonly baseFitted: Map<string, string>;
    }
  | undefined => {
  const {
    prefix,
    assignedSupports,
    supFitting,
    donor,
    baseRequiredPeels,
    baseInstallQualities,
    plan,
    planById,
    openIds,
    availableQualities,
    requiredSurvivingFittings,
  } = params;
  const nextSameVehiclePeels = prefix.sameVehiclePeels.includes(donor.fitId)
    ? prefix.sameVehiclePeels
    : [...prefix.sameVehiclePeels, donor.fitId];
  const combinedPeels = [...new Set([...baseRequiredPeels, ...nextSameVehiclePeels])];
  const peelSet = collectTransitivePeelSet(planById, combinedPeels);
  const nextSurviving = buildSurvivingFittedMap(plan, peelSet);
  if (nextSurviving.size === 0 || requiredSurvivingFittings.some((id) => !nextSurviving.has(id))) {
    return undefined;
  }
  const neededQuals: Record<string, number> = {};
  mergeQualityReqs(neededQuals, baseInstallQualities);
  if (
    !(
      collectTransitivePeelQualities(planById, combinedPeels, neededQuals) &&
      allQualitiesMetIn(availableQualities, neededQuals)
    )
  ) {
    return undefined;
  }
  const baseFitted = new Map(nextSurviving);
  for (const prevSup of assignedSupports) {
    if (prevSup.id === supFitting.id) {
      continue;
    }
    const prevPart = prefix.fittedById.get(prevSup.id);
    if (prevPart !== undefined) {
      baseFitted.set(prevSup.id, prevPart);
    }
  }
  return {
    sameVehiclePeels: nextSameVehiclePeels,
    survivingFitted: nextSurviving,
    survivingOpenIds: new Set([...openIds].filter((id) => nextSurviving.has(id))),
    baseFitted,
  };
};

const tryExtendSupportSparePrefix = (params: {
  readonly prefix: SupportSparePrefix;
  readonly assignedSupports: readonly BlueprintFittingDef[];
  readonly supFitting: BlueprintFittingDef;
  readonly option: SupportSpareOption;
  readonly vIdx: number;
  readonly basePeelSet: ReadonlySet<string>;
  readonly baseRequiredPeels: readonly string[];
  readonly baseInstallQualities: Readonly<Record<string, number>>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly requiredSurvivingFittings: readonly string[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): SupportSparePrefix | undefined => {
  const {
    prefix,
    assignedSupports,
    supFitting,
    option,
    vIdx,
    basePeelSet,
    baseRequiredPeels,
    baseInstallQualities,
    plan,
    planById,
    openIds,
    availableQualities,
    requiredSurvivingFittings,
    buildCtx,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
  } = params;
  const { item, cargo, donor } = option;
  const nextCount = (prefix.counts.get(item) ?? 0) + 1;
  if (nextCount > getCopyUpperBound(item, nextCount)) {
    return undefined;
  }
  let nextDonorUseCounts = prefix.donorUseCounts;
  let nextDonors = prefix.donors;
  let nextSameVehiclePeels = prefix.sameVehiclePeels;
  let nextSurvivingFitted = prefix.survivingFitted;
  let nextSurvivingOpenIds = prefix.survivingOpenIds;
  let nextFitted = new Map(prefix.fittedById);
  let nextCargoByFitId = prefix.cargoByFitId;

  if (donor) {
    const candidateDonors = [...prefix.donors, donor];
    if (!donorsRespectCopyBounds(vIdx, candidateDonors, getVehicleCopyUpperBound)) {
      return undefined;
    }
    const key = donorUsageKey(donor);
    const nextDonorUse = (prefix.donorUseCounts.get(key) ?? 0) + 1;
    if (
      donor.vIdx === vIdx &&
      !donor.distinctCopy &&
      !basePeelSet.has(donor.fitId) &&
      !prefix.sameVehiclePeels.includes(donor.fitId)
    ) {
      const updated = resolveSupportPrefixAfterSameVehicleDonor({
        prefix,
        assignedSupports,
        supFitting,
        donor,
        baseRequiredPeels,
        baseInstallQualities,
        plan,
        planById,
        openIds,
        availableQualities,
        requiredSurvivingFittings,
      });
      if (!updated) {
        return undefined;
      }
      nextSameVehiclePeels = updated.sameVehiclePeels;
      nextSurvivingFitted = updated.survivingFitted;
      nextSurvivingOpenIds = updated.survivingOpenIds;
      nextFitted = updated.baseFitted;
    }
    const countsMap = new Map(prefix.donorUseCounts);
    countsMap.set(key, nextDonorUse);
    nextDonorUseCounts = countsMap;
    nextDonors = candidateDonors;
    const cargoMap = new Map(prefix.cargoByFitId);
    cargoMap.set(supFitting.id, cargo!);
    nextCargoByFitId = cargoMap;
  }

  nextFitted.set(supFitting.id, item);
  const stepBuildCtx: VehicleBuildCheckContext =
    nextSurvivingOpenIds === buildCtx.survivingOpenIds
      ? buildCtx
      : { ...buildCtx, survivingOpenIds: nextSurvivingOpenIds };
  if (
    !(
      validVacantInstallOrder(stepBuildCtx.registry, assignedSupports, nextFitted) &&
      isVehicleFittedMapValid(stepBuildCtx, nextFitted, nextCargoByFitId)
    )
  ) {
    return undefined;
  }
  const nextCounts = new Map(prefix.counts);
  nextCounts.set(item, nextCount);
  return {
    parts: [...prefix.parts, item],
    counts: nextCounts,
    fittedById: nextFitted,
    cargoByFitId: nextCargoByFitId,
    donors: nextDonors,
    donorUseCounts: nextDonorUseCounts,
    sameVehiclePeels: nextSameVehiclePeels,
    survivingFitted: nextSurvivingFitted,
    survivingOpenIds: nextSurvivingOpenIds,
  };
};

const appendSupportSpareLayer = (params: {
  readonly combos: readonly SupportSparePrefix[];
  readonly assignedSupports: readonly BlueprintFittingDef[];
  readonly supFitting: BlueprintFittingDef;
  readonly options: readonly SupportSpareOption[];
  readonly vIdx: number;
  readonly basePeelSet: ReadonlySet<string>;
  readonly baseRequiredPeels: readonly string[];
  readonly baseInstallQualities: Readonly<Record<string, number>>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly requiredSurvivingFittings: readonly string[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): { readonly combos: SupportSparePrefix[]; readonly truncated: boolean } => {
  const { combos, options } = params;
  const next: SupportSparePrefix[] = [];
  for (const prefix of combos) {
    for (const option of options) {
      const extended = tryExtendSupportSparePrefix({ ...params, prefix, option });
      if (!extended) {
        continue;
      }
      if (next.length >= MAX_SUPPORT_SPARE_COMBOS) {
        return { combos: next, truncated: true };
      }
      next.push(extended);
    }
  }
  return { combos: next, truncated: false };
};

const enumerateSupportSpareCombos = (params: {
  readonly vIdx: number;
  readonly vacantSupports: readonly BlueprintFittingDef[];
  readonly baseRequiredPeels: readonly string[];
  readonly baseInstallQualities: Readonly<Record<string, number>>;
  readonly peelSet: ReadonlySet<string>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly survivingFitted: ReadonlyMap<string, string>;
  readonly requiredSurvivingFittings: readonly string[];
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly world: WorldSources;
  readonly buildCtx: VehicleBuildCheckContext;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): { readonly combos: readonly SupportSparePrefix[]; readonly truncated: boolean } => {
  const {
    vIdx,
    vacantSupports,
    baseRequiredPeels,
    baseInstallQualities,
    peelSet,
    plan,
    planById,
    openIds,
    availableQualities,
    survivingFitted,
    requiredSurvivingFittings,
    reachableSparesByMount,
    cargoDonorsByPart,
    world,
    buildCtx,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
  } = params;
  let combos: readonly SupportSparePrefix[] = [
    {
      parts: [],
      counts: new Map(),
      fittedById: survivingFitted,
      cargoByFitId: new Map(),
      donors: [],
      donorUseCounts: new Map(),
      sameVehiclePeels: [],
      survivingFitted,
      survivingOpenIds: buildCtx.survivingOpenIds,
    },
  ];
  let truncated = false;
  const assignedSupports: BlueprintFittingDef[] = [];
  for (const supFitting of vacantSupports) {
    assignedSupports.push(supFitting);
    const rawCandidates = supFitting.service ? (reachableSparesByMount.get(supFitting.service.mount) ?? []) : [];
    const options = collectSupportSpareOptions({
      vIdx,
      supFitting,
      peelSet,
      candidates: rawCandidates,
      world,
      registry: buildCtx.registry,
      cargoDonorsByPart,
      getVehicleCopyUpperBound,
    });
    if (options.length === 0) {
      return { combos: [], truncated: false };
    }
    const { combos: nextCombos, truncated: layerTruncated } = appendSupportSpareLayer({
      combos,
      assignedSupports,
      supFitting,
      options,
      vIdx,
      basePeelSet: peelSet,
      baseRequiredPeels,
      baseInstallQualities,
      plan,
      planById,
      openIds,
      availableQualities,
      requiredSurvivingFittings,
      buildCtx,
      getCopyUpperBound,
      getVehicleCopyUpperBound,
    });
    combos = nextCombos;
    if (layerTruncated) {
      truncated = true;
    }
    if (combos.length === 0) {
      return { combos: [], truncated };
    }
  }
  return { combos, truncated };
};

const needsToolQualityUpdate = (
  usedToolQualityMinLevel: ReadonlyMap<string, number>,
  qualities: Readonly<Record<string, number>> | undefined,
): boolean => {
  if (!qualities) {
    return false;
  }
  for (const [q, lvl] of Object.entries(qualities)) {
    if (lvl > 0) {
      const prev = usedToolQualityMinLevel.get(q);
      if (prev === undefined || lvl < prev) {
        return true;
      }
    }
  }
  return false;
};

const noteQualityRecord = (
  usedToolQualityMinLevel: Map<string, number>,
  qualities: Readonly<Record<string, number>> | undefined,
): void => {
  if (!qualities) {
    return;
  }
  for (const [q, lvl] of Object.entries(qualities)) {
    noteMinQualityLevel(usedToolQualityMinLevel, q, lvl);
  }
};

interface OccupiedCargoSpareParams {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly fitting: VehicleFittingPlan;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly buildCtx: VehicleBuildCheckContext;
  readonly survivingFitted: ReadonlyMap<string, string>;
  readonly requiredSurvivingFittings: readonly string[];
  readonly fitQuals: Readonly<Record<string, number>>;
  readonly spare: string;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}

const testOccupiedOwnCargoSpare = (
  params: OccupiedCargoSpareParams,
): { readonly feasible: boolean; readonly unproven: boolean } => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    fitting,
    fittingById,
    planById,
    buildCtx,
    survivingFitted,
    requiredSurvivingFittings,
    fitQuals,
    spare,
  } = params;
  const ownCargo = spare === fitting.part ? fittingById.get(fitting.id)?.cargo : undefined;
  if (!ownCargo) {
    return { feasible: false, unproven: false };
  }
  const candidateFitted = new Map(survivingFitted);
  candidateFitted.set(fitting.id, spare);
  if (!isVehicleFittedMapValid(buildCtx, candidateFitted, new Map([[fitting.id, ownCargo]]))) {
    return { feasible: false, unproven: false };
  }
  return hasJointVehicleMountWitness({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    planById,
    requiredPeels: [fitting.id],
    requiredParts: [spare],
    directRequiredParts: [],
    installQualities: fitQuals,
    requireSurvivingVehicle: true,
    requiredSurvivingFittings,
  });
};

const testOccupiedDonorCargoSpare = (
  params: OccupiedCargoSpareParams & { readonly donor: CargoSpaceDonor },
): { readonly feasible: boolean; readonly unproven: boolean } => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    fitting,
    plan,
    planById,
    buildCtx,
    requiredSurvivingFittings,
    fitQuals,
    spare,
    donor,
    getVehicleCopyUpperBound,
  } = params;
  const sameCopy = donor.vIdx === vIdx && !donor.distinctCopy;
  if (sameCopy && donor.fitId === fitting.id) {
    return { feasible: false, unproven: false };
  }
  if (!donorsRespectCopyBounds(vIdx, [donor], getVehicleCopyUpperBound)) {
    return { feasible: false, unproven: false };
  }
  const requiredPeels = sameCopy ? [fitting.id, donor.fitId] : [fitting.id];
  const peelSet = collectTransitivePeelSet(planById, requiredPeels);
  const nextSurviving = buildSurvivingFittedMap(plan, peelSet);
  if (nextSurviving.size === 0 || requiredSurvivingFittings.some((id) => !nextSurviving.has(id))) {
    return { feasible: false, unproven: false };
  }
  const candidateFitted = new Map(nextSurviving);
  candidateFitted.set(fitting.id, spare);
  if (!isVehicleFittedMapValid(buildCtx, candidateFitted, new Map([[fitting.id, donor.cargo]]))) {
    return { feasible: false, unproven: false };
  }
  return hasJointVehicleMountWitness({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    planById,
    requiredPeels,
    requiredParts: [spare],
    directRequiredParts: sameCopy || spare === fitting.part ? [] : [spare],
    extraVehicleOutcomes: sameCopy ? undefined : [donor.vIdx],
    extraVehiclePeels: sameCopy ? undefined : [{ vIdx: donor.vIdx, fitId: donor.fitId }],
    installQualities: fitQuals,
    requireSurvivingVehicle: true,
    requiredSurvivingFittings,
  });
};

const testOccupiedCargoSpaceSpare = (
  params: OccupiedCargoSpareParams & { readonly cargoDonors: readonly CargoSpaceDonor[] },
): { readonly feasible: boolean; readonly unproven: boolean } => {
  const own = testOccupiedOwnCargoSpare(params);
  if (own.feasible) {
    return own;
  }
  let anyUnproven = own.unproven;
  for (const donor of expandSameVehicleDistinctCopyDonors(
    params.vIdx,
    params.cargoDonors,
    params.getVehicleCopyUpperBound,
  )) {
    const res = testOccupiedDonorCargoSpare({ ...params, donor });
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

const testSingleOccupiedFittingSpare = (
  params: OccupiedCargoSpareParams & {
    readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  },
): { readonly feasible: boolean; readonly unproven: boolean } => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    fitting,
    planById,
    buildCtx,
    survivingFitted,
    requiredSurvivingFittings,
    fitQuals,
    spare,
    cargoDonorsByPart,
  } = params;
  if (index.registry.items.get(spare)?.vehicle?.cargoSpace) {
    return testOccupiedCargoSpaceSpare({ ...params, cargoDonors: cargoDonorsByPart.get(spare) ?? [] });
  }
  const candidateFitted = new Map(survivingFitted);
  candidateFitted.set(fitting.id, spare);
  if (!isVehicleFittedMapValid(buildCtx, candidateFitted)) {
    return { feasible: false, unproven: false };
  }
  return hasJointVehicleMountWitness({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    planById,
    requiredPeels: [fitting.id],
    requiredParts: [spare],
    directRequiredParts: spare === fitting.part ? [] : [spare],
    installQualities: fitQuals,
    requireSurvivingVehicle: true,
    requiredSurvivingFittings,
  });
};

const testOccupiedFittingInstallSpares = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly openIds: ReadonlySet<string>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fitting: VehicleFittingPlan;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly fitQuals: Readonly<Record<string, number>>;
  readonly spares: readonly string[];
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly reachableVehicleParts: Set<string>;
  readonly unprovenVehicleParts: Set<string>;
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    blueprint,
    sites,
    fittingById,
    openIds,
    plan,
    fitting,
    planById,
    fitQuals,
    spares,
    cargoDonorsByPart,
    getVehicleCopyUpperBound,
    reachableVehicleParts,
    unprovenVehicleParts,
  } = params;
  const peelSet = collectTransitivePeelSet(planById, [fitting.id]);
  const survivingFitted = buildSurvivingFittedMap(plan, peelSet);
  if (survivingFitted.size === 0) {
    return;
  }
  const survivingOpenIds = new Set([...openIds].filter((id) => survivingFitted.has(id)));
  const buildCtx: VehicleBuildCheckContext = {
    registry: index.registry,
    blueprint,
    sites,
    fittingById,
    survivingOpenIds,
  };
  const requiredSurvivingFittings = (fittingById.get(fitting.id)?.supportedBy ?? []).filter((supId) =>
    survivingFitted.has(supId),
  );
  for (const spare of spares) {
    if (reachableVehicleParts.has(spare)) {
      continue;
    }
    const res = testSingleOccupiedFittingSpare({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      vIdx,
      fitting,
      fittingById,
      plan,
      planById,
      buildCtx,
      survivingFitted,
      requiredSurvivingFittings,
      fitQuals,
      spare,
      cargoDonorsByPart,
      getVehicleCopyUpperBound,
    });
    if (res.feasible) {
      reachableVehicleParts.add(spare);
    } else if (res.unproven) {
      unprovenVehicleParts.add(spare);
    }
  }
};

const collectOccupiedFittingSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly openIds: ReadonlySet<string>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fitting: VehicleFittingPlan;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly vehicleToolTracker: PendingVehicleToolTracker;
  readonly reachableVehicleParts: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly unprovenVehicleParts: Set<string>;
  readonly unprovenVehicleQualityMinLevel: Map<string, number>;
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    fitting,
    planById,
    availableQualities,
    reachableSparesByMount,
    vehicleToolTracker,
    reachableVehicleParts,
    usedToolQualityMinLevel,
    unprovenVehicleParts,
    unprovenVehicleQualityMinLevel,
  } = params;
  const peelQuals: Record<string, number> = {};
  if (
    !(
      fitting.removable &&
      isPlanFittingTransitivelyRemovable(planById, fitting.id) &&
      collectTransitivePeelQualities(planById, [fitting.id], peelQuals) &&
      allQualitiesMetIn(availableQualities, peelQuals)
    )
  ) {
    return;
  }
  const fitQuals = Object.fromEntries(fitting.qualities);
  const spares = fitting.serviceMount === undefined ? [] : (reachableSparesByMount.get(fitting.serviceMount) ?? []);
  const needToolRecord = vehicleToolTracker.needsQuality(peelQuals);
  const needPeelCheck =
    needToolRecord ||
    needsToolQualityUpdate(usedToolQualityMinLevel, fitQuals) ||
    spares.some((spare) => !reachableVehicleParts.has(spare));
  if (!needPeelCheck) {
    return;
  }
  const peelRes = hasJointVehicleMountWitness({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    planById,
    requiredPeels: [fitting.id],
    requiredParts: [],
    installQualities: undefined,
    requireSurvivingVehicle: false,
  });
  if (!peelRes.feasible) {
    if (peelRes.unproven) {
      noteQualityRecord(unprovenVehicleQualityMinLevel, fitQuals);
      for (const spare of spares) {
        unprovenVehicleParts.add(spare);
      }
    }
    return;
  }
  noteQualityRecord(usedToolQualityMinLevel, fitQuals);
  if (Object.keys(peelQuals).length > 0) {
    vehicleToolTracker.recordOp({
      vIdx,
      planById,
      requiredPeels: [fitting.id],
      requiredParts: [],
      installQualities: undefined,
      requireSurvivingVehicle: false,
      acceptedQualities: peelQuals,
    });
  }
  testOccupiedFittingInstallSpares({ ...params, fitQuals, spares });
};

const collectOccupiedVehicleOutcomeSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly openIds: ReadonlySet<string>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly vehicleToolTracker: PendingVehicleToolTracker;
  readonly reachableVehicleParts: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly unprovenVehicleParts: Set<string>;
  readonly unprovenVehicleQualityMinLevel: Map<string, number>;
}): void => {
  for (const fitting of params.plan) {
    collectOccupiedFittingSinks({ ...params, fitting });
  }
};

const allNonVacantSupportsSurvive = (
  fitting: BlueprintFittingDef,
  vacantSupports: readonly BlueprintFittingDef[],
  survivingFitted: ReadonlyMap<string, string>,
): boolean => {
  const vacantIds = new Set(vacantSupports.map((s) => s.id));
  const check = (f: BlueprintFittingDef): boolean =>
    f.supportedBy.every((supId) => survivingFitted.has(supId) || vacantIds.has(supId));
  return check(fitting) && vacantSupports.every(check);
};

const buildVacantPreliminaryStages = (params: {
  readonly vIdx: number;
  readonly fitting: BlueprintFittingDef;
  readonly installOrder: readonly BlueprintFittingDef[];
  readonly candidateFitted: ReadonlyMap<string, string>;
  readonly targetPeels: readonly string[];
}): readonly PreliminaryMountStage[] | undefined => {
  const { vIdx, fitting, installOrder, candidateFitted, targetPeels } = params;
  const supportSteps = installOrder.filter((f) => f.id !== fitting.id);
  if (supportSteps.length === 0) {
    return undefined;
  }
  const peelRefs = targetPeels.length > 0 ? targetPeels.map((fitId) => ({ vIdx, fitId })) : undefined;
  return supportSteps.map((sup, idx) => ({
    requiredParts: [candidateFitted.get(sup.id)!],
    requiredQualities: sup.service?.qualities ?? {},
    ...(idx === 0 && peelRefs ? { requiredPeels: peelRefs } : {}),
  }));
};

const testVacantCargoDonorCandidate = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly fitting: BlueprintFittingDef;
  readonly spare: string;
  readonly donor: CargoSpaceDonor;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly reqs: VacantMountPlan;
  readonly combo: SupportSparePrefix;
  readonly allVacant: readonly BlueprintFittingDef[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly requiredSurvivingFittings: readonly string[];
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly vehicleToolTracker?: PendingVehicleToolTracker | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    fitting,
    spare,
    donor,
    plan,
    planById,
    openIds,
    reqs,
    combo,
    allVacant,
    buildCtx,
    requiredSurvivingFittings,
    getVehicleCopyUpperBound,
    vehicleToolTracker,
  } = params;
  const allDonors = [...combo.donors, donor];
  if (!donorsRespectCopyBounds(vIdx, allDonors, getVehicleCopyUpperBound)) {
    return { feasible: false, unproven: false };
  }
  const { targetPeels, targetPeelSet, extraVehicleOutcomes, extraVehiclePeels } = collectVehicleMountPeelRequirements({
    vIdx,
    baseTargetPeels: reqs.requiredPeels,
    planById,
    donors: allDonors,
  });
  const survivingFitted = buildSurvivingFittedMap(plan, targetPeelSet);
  if (survivingFitted.size === 0 || requiredSurvivingFittings.some((id) => !survivingFitted.has(id))) {
    return { feasible: false, unproven: false };
  }
  const candidateFitted = new Map(survivingFitted);
  for (const sup of reqs.vacantSupports) {
    const supPart = combo.fittedById.get(sup.id);
    if (supPart === undefined) {
      return { feasible: false, unproven: false };
    }
    candidateFitted.set(sup.id, supPart);
  }
  candidateFitted.set(fitting.id, spare);
  const cargoByFitId = new Map(combo.cargoByFitId);
  cargoByFitId.set(fitting.id, donor.cargo);
  const installOrder = validVacantInstallOrder(buildCtx.registry, allVacant, candidateFitted);
  const stepBuildCtx: VehicleBuildCheckContext = {
    ...buildCtx,
    survivingOpenIds: new Set([...openIds].filter((id) => survivingFitted.has(id))),
  };
  if (
    !(
      installOrder &&
      isVacantInstallSequenceValid({
        buildCtx: stepBuildCtx,
        survivingFitted,
        order: installOrder,
        candidateFitted,
        cargoByFitId,
      })
    )
  ) {
    return { feasible: false, unproven: false };
  }
  const preliminaryStages = buildVacantPreliminaryStages({
    vIdx,
    fitting,
    installOrder,
    candidateFitted,
    targetPeels,
  });
  const allRequiredParts = [spare, ...combo.parts];
  const peeledParts = collectPeeledPartCounts(planById, targetPeelSet);
  const terminalParts = preliminaryStages ? [spare] : allRequiredParts;
  const terminalQualities = preliminaryStages ? fitting.service?.qualities : reqs.installQualities;
  const directRequiredParts = subtractPeeledPartsFromRequired(allRequiredParts, peeledParts);
  const res = hasJointVehicleMountWitness({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    planById,
    requiredPeels: targetPeels,
    requiredParts: terminalParts,
    directRequiredParts,
    extraVehicleOutcomes,
    extraVehiclePeels,
    installQualities: terminalQualities,
    preliminaryStages,
    requireSurvivingVehicle: true,
    requiredSurvivingFittings,
  });
  if (res.feasible && vehicleToolTracker && Object.keys(reqs.installQualities).length > 0) {
    vehicleToolTracker.recordOp({
      vIdx,
      planById,
      requiredPeels: targetPeels,
      requiredParts: terminalParts,
      directRequiredParts,
      extraVehicleOutcomes,
      extraVehiclePeels,
      installQualities: terminalQualities,
      preliminaryStages,
      requireSurvivingVehicle: true,
      requiredSurvivingFittings,
      acceptedQualities: reqs.installQualities,
    });
  }
  return res;
};

const testVacantCargoDonorsForCombo = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly fitting: BlueprintFittingDef;
  readonly spare: string;
  readonly cargoDonors: readonly CargoSpaceDonor[];
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly reqs: VacantMountPlan;
  readonly combo: SupportSparePrefix;
  readonly allVacant: readonly BlueprintFittingDef[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly requiredSurvivingFittings: readonly string[];
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly vehicleToolTracker?: PendingVehicleToolTracker | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  let anyFeasible = false;
  let anyUnproven = false;
  for (const donor of expandSameVehicleDistinctCopyDonors(
    params.vIdx,
    params.cargoDonors,
    params.getVehicleCopyUpperBound,
  )) {
    const res = testVacantCargoDonorCandidate({ ...params, donor });
    if (res.feasible) {
      if (!params.vehicleToolTracker?.needsQuality(params.reqs.installQualities)) {
        return { feasible: true, unproven: false };
      }
      anyFeasible = true;
    } else {
      anyUnproven = anyUnproven || res.unproven;
    }
  }
  return anyFeasible ? { feasible: true, unproven: false } : { feasible: false, unproven: anyUnproven };
};

const testVacantRegularSpareForCombo = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly fitting: BlueprintFittingDef;
  readonly spare: string;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly reqs: VacantMountPlan;
  readonly combo: SupportSparePrefix;
  readonly allVacant: readonly BlueprintFittingDef[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly requiredSurvivingFittings: readonly string[];
  readonly vehicleToolTracker?: PendingVehicleToolTracker | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    fitting,
    spare,
    planById,
    reqs,
    combo,
    allVacant,
    buildCtx,
    requiredSurvivingFittings,
    vehicleToolTracker,
  } = params;
  const candidateFitted = new Map(combo.fittedById);
  candidateFitted.set(fitting.id, spare);
  const installOrder = validVacantInstallOrder(buildCtx.registry, allVacant, candidateFitted);
  if (!installOrder) {
    return { feasible: false, unproven: false };
  }
  const stepBuildCtx: VehicleBuildCheckContext =
    combo.survivingOpenIds === buildCtx.survivingOpenIds
      ? buildCtx
      : { ...buildCtx, survivingOpenIds: combo.survivingOpenIds };
  const sameOrderAsPrefixes =
    combo.sameVehiclePeels.length === 0 && installOrder.every((f, idx) => f.id === allVacant[idx]?.id);
  const sequenceValid = sameOrderAsPrefixes
    ? isVehicleFittedMapValid(stepBuildCtx, candidateFitted, combo.cargoByFitId)
    : isVacantInstallSequenceValid({
        buildCtx: stepBuildCtx,
        survivingFitted: combo.survivingFitted,
        order: installOrder,
        candidateFitted,
        cargoByFitId: combo.cargoByFitId,
      });
  if (!sequenceValid) {
    return { feasible: false, unproven: false };
  }
  const { targetPeels, targetPeelSet, extraVehicleOutcomes, extraVehiclePeels } = collectVehicleMountPeelRequirements({
    vIdx,
    baseTargetPeels: reqs.requiredPeels,
    planById,
    donors: combo.donors,
  });
  const preliminaryStages = buildVacantPreliminaryStages({
    vIdx,
    fitting,
    installOrder,
    candidateFitted,
    targetPeels,
  });
  const allRequiredParts = [spare, ...combo.parts];
  const peeledParts = collectPeeledPartCounts(planById, targetPeelSet);
  const terminalParts = preliminaryStages ? [spare] : allRequiredParts;
  const terminalQualities = preliminaryStages ? fitting.service?.qualities : reqs.installQualities;
  const directRequiredParts = subtractPeeledPartsFromRequired(allRequiredParts, peeledParts);
  const res = hasJointVehicleMountWitness({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    planById,
    requiredPeels: targetPeels,
    requiredParts: terminalParts,
    directRequiredParts,
    extraVehicleOutcomes,
    extraVehiclePeels,
    installQualities: terminalQualities,
    preliminaryStages,
    requireSurvivingVehicle: true,
    requiredSurvivingFittings,
  });
  if (res.feasible && vehicleToolTracker && Object.keys(reqs.installQualities).length > 0) {
    vehicleToolTracker.recordOp({
      vIdx,
      planById,
      requiredPeels: targetPeels,
      requiredParts: terminalParts,
      directRequiredParts,
      extraVehicleOutcomes,
      extraVehiclePeels,
      installQualities: terminalQualities,
      preliminaryStages,
      requireSurvivingVehicle: true,
      requiredSurvivingFittings,
      acceptedQualities: reqs.installQualities,
    });
  }
  return res;
};

const testVacantFittingSpare = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly fitting: BlueprintFittingDef;
  readonly spare: string;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly reqs: VacantMountPlan;
  readonly supportCombos: readonly SupportSparePrefix[];
  readonly supportTruncated: boolean;
  readonly buildCtx: VehicleBuildCheckContext;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly requiredSurvivingFittings: readonly string[];
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly vehicleToolTracker?: PendingVehicleToolTracker | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { index, fitting, spare, reqs, supportCombos, supportTruncated, getCopyUpperBound, cargoDonorsByPart } = params;
  const cargoDonors = index.registry.items.get(spare)?.vehicle?.cargoSpace
    ? (cargoDonorsByPart.get(spare) ?? [])
    : undefined;
  if (cargoDonors?.length === 0) {
    return { feasible: false, unproven: false };
  }
  const allVacant = [...reqs.vacantSupports, fitting];
  let anyFeasible = false;
  let anyUnproven = supportTruncated;
  for (const combo of supportCombos) {
    const needSpare = (combo.counts.get(spare) ?? 0) + 1;
    if (needSpare > getCopyUpperBound(spare, needSpare)) {
      continue;
    }
    const res = cargoDonors
      ? testVacantCargoDonorsForCombo({ ...params, cargoDonors, combo, allVacant })
      : testVacantRegularSpareForCombo({ ...params, combo, allVacant });
    if (res.feasible && !params.vehicleToolTracker?.needsQuality(reqs.installQualities)) {
      return { feasible: true, unproven: false };
    }
    anyFeasible = anyFeasible || res.feasible;
    anyUnproven = anyUnproven || res.unproven;
  }
  return anyFeasible ? { feasible: true, unproven: false } : { feasible: false, unproven: anyUnproven };
};

const recordVacantFittingSpares = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly fitting: BlueprintFittingDef;
  readonly spares: readonly string[];
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly reqs: VacantMountPlan;
  readonly supportEnum: { readonly combos: readonly SupportSparePrefix[]; readonly truncated: boolean };
  readonly buildCtx: VehicleBuildCheckContext;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly requiredSurvivingFittings: readonly string[];
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly vehicleToolTracker: PendingVehicleToolTracker;
  readonly reachableVehicleParts: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly unprovenVehicleParts: Set<string>;
  readonly unprovenVehicleQualityMinLevel: Map<string, number>;
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    fitting,
    spares,
    plan,
    planById,
    openIds,
    reqs,
    supportEnum,
    buildCtx,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
    requiredSurvivingFittings,
    cargoDonorsByPart,
    vehicleToolTracker,
    reachableVehicleParts,
    usedToolQualityMinLevel,
    unprovenVehicleParts,
    unprovenVehicleQualityMinLevel,
  } = params;
  for (const spare of spares) {
    if (
      !vehicleToolTracker.needsQuality(reqs.installQualities) &&
      reachableVehicleParts.has(spare) &&
      !needsToolQualityUpdate(usedToolQualityMinLevel, reqs.installQualities)
    ) {
      continue;
    }
    const res = testVacantFittingSpare({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      vIdx,
      fitting,
      spare,
      plan,
      planById,
      openIds,
      reqs,
      supportCombos: supportEnum.combos,
      supportTruncated: supportEnum.truncated,
      buildCtx,
      getCopyUpperBound,
      getVehicleCopyUpperBound,
      requiredSurvivingFittings,
      cargoDonorsByPart,
      vehicleToolTracker,
    });
    if (res.feasible) {
      reachableVehicleParts.add(spare);
      noteQualityRecord(usedToolQualityMinLevel, reqs.installQualities);
    } else if (res.unproven) {
      unprovenVehicleParts.add(spare);
      noteQualityRecord(unprovenVehicleQualityMinLevel, reqs.installQualities);
    }
  }
};

const collectVacantFittingSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly fitting: BlueprintFittingDef;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly presentIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly vehicleToolTracker: PendingVehicleToolTracker;
  readonly reachableVehicleParts: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly unprovenVehicleParts: Set<string>;
  readonly unprovenVehicleQualityMinLevel: Map<string, number>;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    blueprint,
    sites,
    fitting,
    fittingById,
    plan,
    planById,
    presentIds,
    openIds,
    availableQualities,
    reachableSparesByMount,
    cargoDonorsByPart,
    vehicleToolTracker,
    reachableVehicleParts,
    usedToolQualityMinLevel,
    unprovenVehicleParts,
    unprovenVehicleQualityMinLevel,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
  } = params;
  if (presentIds.has(fitting.id) || !fitting.service) {
    return;
  }
  const spares = reachableSparesByMount.get(fitting.service.mount);
  if (!spares || spares.length === 0) {
    return;
  }
  const reqs = collectVacantMountRequirements({
    registry: index.registry,
    fittingById,
    planById,
    presentIds,
    openIds,
    fitting,
  });
  if (!(reqs && allQualitiesMetIn(availableQualities, reqs.installQualities))) {
    return;
  }
  const peelSet = collectTransitivePeelSet(planById, reqs.requiredPeels);
  const survivingFitted = buildSurvivingFittedMap(plan, peelSet);
  if (survivingFitted.size === 0 || !allNonVacantSupportsSurvive(fitting, reqs.vacantSupports, survivingFitted)) {
    return;
  }
  const requiredSurvivingFittings = [
    ...new Set([
      ...fitting.supportedBy.filter((supId) => survivingFitted.has(supId)),
      ...reqs.vacantSupports.flatMap((sup) => sup.supportedBy.filter((supId) => survivingFitted.has(supId))),
    ]),
  ];
  const survivingOpenIds = new Set([...openIds].filter((id) => survivingFitted.has(id)));
  const buildCtx: VehicleBuildCheckContext = {
    registry: index.registry,
    blueprint,
    sites,
    fittingById,
    survivingOpenIds,
  };
  const supportEnum = enumerateSupportSpareCombos({
    vIdx,
    vacantSupports: reqs.vacantSupports,
    baseRequiredPeels: reqs.requiredPeels,
    baseInstallQualities: reqs.installQualities,
    peelSet,
    plan,
    planById,
    openIds,
    availableQualities,
    survivingFitted,
    requiredSurvivingFittings,
    reachableSparesByMount,
    cargoDonorsByPart,
    world,
    buildCtx,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
  });
  if (supportEnum.combos.length === 0 && !supportEnum.truncated) {
    return;
  }
  recordVacantFittingSpares({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    fitting,
    spares,
    plan,
    planById,
    openIds,
    reqs,
    supportEnum,
    buildCtx,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
    requiredSurvivingFittings,
    cargoDonorsByPart,
    vehicleToolTracker,
    reachableVehicleParts,
    usedToolQualityMinLevel,
    unprovenVehicleParts,
    unprovenVehicleQualityMinLevel,
  });
};

const collectVacantVehicleOutcomeSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly presentIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly vehicleToolTracker: PendingVehicleToolTracker;
  readonly reachableVehicleParts: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly unprovenVehicleParts: Set<string>;
  readonly unprovenVehicleQualityMinLevel: Map<string, number>;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): void => {
  for (const fitting of params.blueprint.fittings) {
    collectVacantFittingSinks({ ...params, fitting });
  }
};

const EMPTY_STRING_MAP: ReadonlyMap<string, string> = new Map();
const EMPTY_CARGO_MAP: ReadonlyMap<string, CargoCells> = new Map();

interface AddonHostCandidate {
  readonly hostId: string;
  readonly basePeels: readonly string[];
  readonly hostParts: readonly string[];
  readonly hostDonors: readonly CargoSpaceDonor[];
  readonly hostInstallQualities: Readonly<Record<string, number>> | undefined;
  readonly hostStages: readonly PreliminaryMountStage[];
  readonly installedFittings: ReadonlyMap<string, string>;
  readonly installedCargoByFitId: ReadonlyMap<string, CargoCells>;
  readonly requiredSurvivingFittings: readonly string[];
  readonly protectedFittingIds: ReadonlySet<string>;
}

const pushAddonHostForCaps = (
  byCap: Map<string, AddonHostCandidate[]>,
  caps: readonly string[],
  candidate: AddonHostCandidate,
): void => {
  for (const cap of caps) {
    const list = byCap.get(cap);
    if (list) {
      list.push(candidate);
    } else {
      byCap.set(cap, [candidate]);
    }
  }
};

const matchingAddonHostCaps = (
  registry: Registry,
  partId: string,
  reachableAddonsByFloor: ReadonlyMap<string, readonly ItemDef[]>,
): string[] =>
  (registry.items.get(partId)?.vehicle?.capabilities ?? []).filter((cap) => reachableAddonsByFloor.has(cap));

const collectFittingAncestors = (fittingById: ReadonlyMap<string, BlueprintFittingDef>, fitId: string): Set<string> => {
  const ancestors = new Set<string>([fitId]);
  const stack = [fitId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const supId of fittingById.get(cur)?.supportedBy ?? []) {
      if (!ancestors.has(supId)) {
        ancestors.add(supId);
        stack.push(supId);
      }
    }
  }
  return ancestors;
};

const collectPresentAddonHosts = (params: {
  readonly registry: Registry;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly reachableAddonsByFloor: ReadonlyMap<string, readonly ItemDef[]>;
  readonly byCap: Map<string, AddonHostCandidate[]>;
}): void => {
  const { registry, fittingById, plan, reachableAddonsByFloor, byCap } = params;
  for (const fit of plan) {
    const caps = matchingAddonHostCaps(registry, fit.part, reachableAddonsByFloor);
    if (caps.length === 0) {
      continue;
    }
    pushAddonHostForCaps(byCap, caps, {
      hostId: fit.id,
      basePeels: [],
      hostParts: [],
      hostDonors: [],
      hostInstallQualities: undefined,
      hostStages: [],
      installedFittings: EMPTY_STRING_MAP,
      installedCargoByFitId: EMPTY_CARGO_MAP,
      requiredSurvivingFittings: [fit.id],
      protectedFittingIds: collectFittingAncestors(fittingById, fit.id),
    });
  }
};

const hostPartCargoSpecs = (params: {
  readonly registry: Registry;
  readonly vIdx: number;
  readonly partId: string;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): readonly (CargoSpaceDonor | undefined)[] => {
  const { registry, vIdx, partId, cargoDonorsByPart, getVehicleCopyUpperBound } = params;
  if (!registry.items.get(partId)?.vehicle?.cargoSpace) {
    return [undefined];
  }
  return expandSameVehicleDistinctCopyDonors(vIdx, cargoDonorsByPart.get(partId) ?? [], getVehicleCopyUpperBound);
};

const tryBuildReplaceableAddonHost = (params: {
  readonly vIdx: number;
  readonly fit: VehicleFittingPlan;
  readonly hostPart: string;
  readonly hostDonor: CargoSpaceDonor | undefined;
  readonly fitQuals: Readonly<Record<string, number>>;
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly requiredSurvivingFittings: readonly string[];
  readonly protectedFittingIds: ReadonlySet<string>;
}): AddonHostCandidate | undefined => {
  const {
    vIdx,
    fit,
    hostPart,
    hostDonor,
    fitQuals,
    buildCtx,
    plan,
    planById,
    openIds,
    requiredSurvivingFittings,
    protectedFittingIds,
  } = params;
  const sameCopy = hostDonor !== undefined && hostDonor.vIdx === vIdx && !hostDonor.distinctCopy;
  if (sameCopy && hostDonor.fitId === fit.id) {
    return undefined;
  }
  const basePeels = sameCopy ? [fit.id, hostDonor.fitId] : [fit.id];
  const peelSet = collectTransitivePeelSet(planById, basePeels);
  const surviving = buildSurvivingFittedMap(plan, peelSet);
  if (surviving.size === 0 || requiredSurvivingFittings.some((id) => !surviving.has(id))) {
    return undefined;
  }
  const candidateFitted = new Map(surviving);
  candidateFitted.set(fit.id, hostPart);
  const installedCargoByFitId = hostDonor ? new Map([[fit.id, hostDonor.cargo]]) : EMPTY_CARGO_MAP;
  const stepBuildCtx: VehicleBuildCheckContext = {
    ...buildCtx,
    survivingOpenIds: new Set([...openIds].filter((id) => surviving.has(id))),
  };
  if (!isVehicleFittedMapValid(stepBuildCtx, candidateFitted, installedCargoByFitId)) {
    return undefined;
  }
  return {
    hostId: fit.id,
    basePeels,
    hostParts: [hostPart],
    hostDonors: hostDonor ? [hostDonor] : [],
    hostInstallQualities: fitQuals,
    hostStages: [{ requiredParts: [hostPart], requiredQualities: fitQuals }],
    installedFittings: new Map([[fit.id, hostPart]]),
    installedCargoByFitId,
    requiredSurvivingFittings,
    protectedFittingIds,
  };
};

const canPeelReplaceableFit = (
  planById: ReadonlyMap<string, VehicleFittingPlan>,
  fit: VehicleFittingPlan,
  availableQualities: ReadonlyMap<string, TopTwoTracker>,
): Readonly<Record<string, number>> | undefined => {
  if (!(fit.removable && fit.serviceMount !== undefined && isPlanFittingTransitivelyRemovable(planById, fit.id))) {
    return undefined;
  }
  const fitQuals = Object.fromEntries(fit.qualities);
  const peelQuals: Record<string, number> = {};
  mergeQualityReqs(peelQuals, fitQuals);
  if (
    !(collectTransitivePeelQualities(planById, [fit.id], peelQuals) && allQualitiesMetIn(availableQualities, peelQuals))
  ) {
    return undefined;
  }
  return fitQuals;
};

const collectReplaceableHostsForFitting = (params: {
  readonly registry: Registry;
  readonly vIdx: number;
  readonly fit: VehicleFittingPlan;
  readonly buildCtx: VehicleBuildCheckContext;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly reachableAddonsByFloor: ReadonlyMap<string, readonly ItemDef[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly byCap: Map<string, AddonHostCandidate[]>;
}): void => {
  const {
    registry,
    vIdx,
    fit,
    buildCtx,
    fittingById,
    plan,
    planById,
    openIds,
    availableQualities,
    reachableSparesByMount,
    reachableAddonsByFloor,
    cargoDonorsByPart,
    getVehicleCopyUpperBound,
    byCap,
  } = params;
  const fitQuals = canPeelReplaceableFit(planById, fit, availableQualities);
  if (!fitQuals) {
    return;
  }
  const baseSurviving = buildSurvivingFittedMap(plan, collectTransitivePeelSet(planById, [fit.id]));
  if (baseSurviving.size === 0) {
    return;
  }
  const requiredSurvivingFittings = (fittingById.get(fit.id)?.supportedBy ?? []).filter((supId) =>
    baseSurviving.has(supId),
  );
  const protectedFittingIds = collectFittingAncestors(fittingById, fit.id);
  for (const hostPart of reachableSparesByMount.get(fit.serviceMount!) ?? []) {
    if (hostPart === fit.part) {
      continue;
    }
    const caps = matchingAddonHostCaps(registry, hostPart, reachableAddonsByFloor);
    if (caps.length === 0) {
      continue;
    }
    for (const hostDonor of hostPartCargoSpecs({
      registry,
      vIdx,
      partId: hostPart,
      cargoDonorsByPart,
      getVehicleCopyUpperBound,
    })) {
      const candidate = tryBuildReplaceableAddonHost({
        vIdx,
        fit,
        hostPart,
        hostDonor,
        fitQuals,
        buildCtx,
        plan,
        planById,
        openIds,
        requiredSurvivingFittings,
        protectedFittingIds,
      });
      if (candidate) {
        pushAddonHostForCaps(byCap, caps, candidate);
      }
    }
  }
};

const collectReplaceableOccupiedAddonHosts = (params: {
  readonly registry: Registry;
  readonly vIdx: number;
  readonly buildCtx: VehicleBuildCheckContext;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly reachableAddonsByFloor: ReadonlyMap<string, readonly ItemDef[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly byCap: Map<string, AddonHostCandidate[]>;
}): void => {
  for (const fit of params.plan) {
    collectReplaceableHostsForFitting({ ...params, fit });
  }
};

const tryBuildVacantAddonHostCandidate = (params: {
  readonly registry: Registry;
  readonly vIdx: number;
  readonly fitting: BlueprintFittingDef;
  readonly hostPart: string;
  readonly hostDonor: CargoSpaceDonor | undefined;
  readonly reqs: VacantMountPlan;
  readonly combo: SupportSparePrefix;
  readonly allVacant: readonly BlueprintFittingDef[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly requiredSurvivingFittings: readonly string[];
  readonly protectedFittingIds: ReadonlySet<string>;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): AddonHostCandidate | undefined => {
  const {
    registry,
    vIdx,
    fitting,
    hostPart,
    hostDonor,
    reqs,
    combo,
    allVacant,
    buildCtx,
    plan,
    planById,
    openIds,
    requiredSurvivingFittings,
    protectedFittingIds,
    getVehicleCopyUpperBound,
  } = params;
  const allDonors = hostDonor ? [...combo.donors, hostDonor] : combo.donors;
  if (!donorsRespectCopyBounds(vIdx, allDonors, getVehicleCopyUpperBound)) {
    return undefined;
  }
  const { targetPeels, targetPeelSet } = collectVehicleMountPeelRequirements({
    vIdx,
    baseTargetPeels: reqs.requiredPeels,
    planById,
    donors: allDonors,
  });
  const surviving = buildSurvivingFittedMap(plan, targetPeelSet);
  if (surviving.size === 0 || requiredSurvivingFittings.some((id) => !surviving.has(id))) {
    return undefined;
  }
  const installedFittings = new Map<string, string>();
  const candidateFitted = new Map(surviving);
  for (const sup of reqs.vacantSupports) {
    const supPart = combo.fittedById.get(sup.id);
    if (supPart === undefined) {
      return undefined;
    }
    installedFittings.set(sup.id, supPart);
    candidateFitted.set(sup.id, supPart);
  }
  installedFittings.set(fitting.id, hostPart);
  candidateFitted.set(fitting.id, hostPart);
  const installedCargoByFitId = new Map(combo.cargoByFitId);
  if (hostDonor) {
    installedCargoByFitId.set(fitting.id, hostDonor.cargo);
  }
  const installOrder = validVacantInstallOrder(registry, allVacant, candidateFitted);
  const stepBuildCtx: VehicleBuildCheckContext = {
    ...buildCtx,
    survivingOpenIds: new Set([...openIds].filter((id) => surviving.has(id))),
  };
  if (
    !(
      installOrder &&
      isVacantInstallSequenceValid({
        buildCtx: stepBuildCtx,
        survivingFitted: surviving,
        order: installOrder,
        candidateFitted,
        cargoByFitId: installedCargoByFitId,
      })
    )
  ) {
    return undefined;
  }
  return {
    hostId: fitting.id,
    basePeels: targetPeels,
    hostParts: [hostPart, ...combo.parts],
    hostDonors: allDonors,
    hostInstallQualities: reqs.installQualities,
    hostStages: installOrder.map((step) => ({
      requiredParts: [candidateFitted.get(step.id)!],
      requiredQualities: step.service?.qualities ?? {},
    })),
    installedFittings,
    installedCargoByFitId,
    requiredSurvivingFittings,
    protectedFittingIds,
  };
};

const appendVacantHostCandidatesForCombo = (params: {
  readonly registry: Registry;
  readonly vIdx: number;
  readonly fitting: BlueprintFittingDef;
  readonly hostPart: string;
  readonly caps: readonly string[];
  readonly reqs: VacantMountPlan;
  readonly combo: SupportSparePrefix;
  readonly allVacant: readonly BlueprintFittingDef[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly openIds: ReadonlySet<string>;
  readonly requiredSurvivingFittings: readonly string[];
  readonly protectedFittingIds: ReadonlySet<string>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly byCap: Map<string, AddonHostCandidate[]>;
}): void => {
  const {
    registry,
    vIdx,
    hostPart,
    caps,
    combo,
    cargoDonorsByPart,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
    byCap,
  } = params;
  const needHost = (combo.counts.get(hostPart) ?? 0) + 1;
  if (needHost > getCopyUpperBound(hostPart, needHost)) {
    return;
  }
  for (const hostDonor of hostPartCargoSpecs({
    registry,
    vIdx,
    partId: hostPart,
    cargoDonorsByPart,
    getVehicleCopyUpperBound,
  })) {
    const candidate = tryBuildVacantAddonHostCandidate({ ...params, hostDonor });
    if (candidate) {
      pushAddonHostForCaps(byCap, caps, candidate);
    }
  }
};

const collectProtectedVacantHostIds = (
  fittingById: ReadonlyMap<string, BlueprintFittingDef>,
  fitting: BlueprintFittingDef,
  vacantSupports: readonly BlueprintFittingDef[],
): Set<string> => {
  const protectedFittingIds = collectFittingAncestors(fittingById, fitting.id);
  for (const sup of vacantSupports) {
    for (const id of collectFittingAncestors(fittingById, sup.id)) {
      protectedFittingIds.add(id);
    }
  }
  return protectedFittingIds;
};

const noteTruncatedAddonHostCaps = (
  hostParts: readonly { readonly part: string; readonly caps: readonly string[] }[],
  truncatedCaps: Set<string>,
): void => {
  for (const { caps } of hostParts) {
    for (const cap of caps) {
      truncatedCaps.add(cap);
    }
  }
};

const collectVacantHostsForFitting = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly vIdx: number;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly fitting: BlueprintFittingDef;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly presentIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly reachableAddonsByFloor: ReadonlyMap<string, readonly ItemDef[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly byCap: Map<string, AddonHostCandidate[]>;
  readonly truncatedCaps: Set<string>;
}): void => {
  const {
    registry,
    world,
    vIdx,
    blueprint,
    sites,
    fitting,
    fittingById,
    plan,
    planById,
    presentIds,
    openIds,
    availableQualities,
    reachableSparesByMount,
    reachableAddonsByFloor,
    cargoDonorsByPart,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
    byCap,
    truncatedCaps,
  } = params;
  if (presentIds.has(fitting.id) || !fitting.service) {
    return;
  }
  const hostParts = (reachableSparesByMount.get(fitting.service.mount) ?? [])
    .map((part) => ({ part, caps: matchingAddonHostCaps(registry, part, reachableAddonsByFloor) }))
    .filter(({ caps }) => caps.length > 0);
  if (hostParts.length === 0) {
    return;
  }
  const reqs = collectVacantMountRequirements({ registry, fittingById, planById, presentIds, openIds, fitting });
  if (!(reqs && allQualitiesMetIn(availableQualities, reqs.installQualities))) {
    return;
  }
  const peelSet = collectTransitivePeelSet(planById, reqs.requiredPeels);
  const survivingFitted = buildSurvivingFittedMap(plan, peelSet);
  if (survivingFitted.size === 0 || !allNonVacantSupportsSurvive(fitting, reqs.vacantSupports, survivingFitted)) {
    return;
  }
  const requiredSurvivingFittings = [
    ...new Set([
      ...fitting.supportedBy.filter((supId) => survivingFitted.has(supId)),
      ...reqs.vacantSupports.flatMap((sup) => sup.supportedBy.filter((supId) => survivingFitted.has(supId))),
    ]),
  ];
  const buildCtx: VehicleBuildCheckContext = {
    registry,
    blueprint,
    sites,
    fittingById,
    survivingOpenIds: new Set([...openIds].filter((id) => survivingFitted.has(id))),
  };
  const supportEnum = enumerateSupportSpareCombos({
    vIdx,
    vacantSupports: reqs.vacantSupports,
    baseRequiredPeels: reqs.requiredPeels,
    baseInstallQualities: reqs.installQualities,
    peelSet,
    plan,
    planById,
    openIds,
    availableQualities,
    survivingFitted,
    requiredSurvivingFittings,
    reachableSparesByMount,
    cargoDonorsByPart,
    world,
    buildCtx,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
  });
  if (supportEnum.truncated) {
    noteTruncatedAddonHostCaps(hostParts, truncatedCaps);
  }
  const protectedFittingIds = collectProtectedVacantHostIds(fittingById, fitting, reqs.vacantSupports);
  const allVacant = [...reqs.vacantSupports, fitting];
  for (const combo of supportEnum.combos) {
    for (const { part: hostPart, caps } of hostParts) {
      appendVacantHostCandidatesForCombo({
        registry,
        vIdx,
        fitting,
        hostPart,
        caps,
        reqs,
        combo,
        allVacant,
        buildCtx,
        plan,
        planById,
        openIds,
        requiredSurvivingFittings,
        protectedFittingIds,
        cargoDonorsByPart,
        getCopyUpperBound,
        getVehicleCopyUpperBound,
        byCap,
      });
    }
  }
};

const collectVacantInstalledAddonHosts = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly vIdx: number;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly presentIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly reachableAddonsByFloor: ReadonlyMap<string, readonly ItemDef[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly byCap: Map<string, AddonHostCandidate[]>;
  readonly truncatedCaps: Set<string>;
}): void => {
  for (const fitting of params.blueprint.fittings) {
    collectVacantHostsForFitting({ ...params, fitting });
  }
};

const collectAddonHostCandidatesByCap = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly vIdx: number;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly presentIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly reachableAddonsByFloor: ReadonlyMap<string, readonly ItemDef[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): { readonly byCap: Map<string, AddonHostCandidate[]>; readonly truncatedCaps: Set<string> } => {
  const byCap = new Map<string, AddonHostCandidate[]>();
  const truncatedCaps = new Set<string>();
  collectPresentAddonHosts({ ...params, byCap });
  collectReplaceableOccupiedAddonHosts({ ...params, byCap });
  collectVacantInstalledAddonHosts({ ...params, byCap, truncatedCaps });
  return { byCap, truncatedCaps };
};

interface AddonProbeSpec {
  readonly part: string;
  readonly cargo?: CargoCells | undefined;
  readonly donor?: CargoSpaceDonor | undefined;
}

const addonProbeSpecsForPart = (
  vIdx: number,
  def: ItemDef,
  cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>,
  getVehicleCopyUpperBound: VehicleCopyUpperBoundFn,
): AddonProbeSpec[] => {
  if (!def.vehicle?.cargoSpace) {
    return [{ part: def.id }];
  }
  return expandSameVehicleDistinctCopyDonors(vIdx, cargoDonorsByPart.get(def.id) ?? [], getVehicleCopyUpperBound).map(
    (donor) => ({ part: def.id, cargo: donor.cargo, donor }),
  );
};

const freshAddonProbeId = (fittingById: ReadonlyMap<string, BlueprintFittingDef>): string => {
  let id = 'addon_probe';
  let n = 0;
  while (fittingById.has(id)) {
    n += 1;
    id = `addon_probe_${n}`;
  }
  return id;
};

const hasAdmissibleAddonPlacementOnPlan = (params: {
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly peelSet: ReadonlySet<string>;
  readonly host: AddonHostCandidate;
  readonly addonSpec: AddonProbeSpec;
}): boolean => {
  const { buildCtx, plan, peelSet, host, addonSpec } = params;
  const { registry, blueprint, sites, fittingById, survivingOpenIds } = buildCtx;
  if (!claimed(registry.inventory, 'player')) {
    return true;
  }
  const itemDef = registry.items.get(addonSpec.part);
  if (!(itemDef?.vehicle && itemDef.model !== undefined && registry.models.get(itemDef.model)?.parts)) {
    return false;
  }
  const survivingFitted = buildSurvivingFittedMap(plan, peelSet);
  if (survivingFitted.size === 0 || host.requiredSurvivingFittings.some((id) => !survivingFitted.has(id))) {
    return false;
  }
  const fittedById = new Map(survivingFitted);
  for (const [id, part] of host.installedFittings) {
    fittedById.set(id, part);
  }
  if (!fittedById.has(host.hostId)) {
    return false;
  }
  const factory = new ItemFactory();
  const baseFittings = buildSyntheticVehicleFittings({
    factory,
    registry,
    fittingById,
    survivingOpenIds: new Set([...survivingOpenIds].filter((id) => survivingFitted.has(id))),
    fittedById,
    cargoByFitId: host.installedCargoByFitId,
  });
  if (!baseFittings) {
    return false;
  }
  // Mint the probe item from the same ItemFactory as baseFittings so legalAddonPlacements never collides UIDs with an existing fitting.
  const addonItem = addonSpec.cargo
    ? cargoSpaceItem(factory, registry, addonSpec.part, addonSpec.cargo)
    : factory.create(registry, addonSpec.part, 1);
  const placements = legalAddonPlacements(registry, addonItem, { fittings: baseFittings });
  const entry = placements.find(({ support }) => support === host.hostId);
  if (!entry || entry.cells.length === 0) {
    return false;
  }
  const probeId = freshAddonProbeId(fittingById);
  return entry.cells.some(
    (placement) =>
      buildProblem(registry, {
        blueprint: blueprint.id,
        sites: [...sites],
        fittings: [...baseFittings, { id: probeId, ...placement, item: addonItem }],
      }) === undefined,
  );
};

const collectQualityFeasibleAddonPeelables = (params: {
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly host: AddonHostCandidate;
  readonly basePeels: readonly string[];
  readonly basePeelSet: ReadonlySet<string>;
  readonly combinedInstallQuals: Readonly<Record<string, number>>;
}): string[] => {
  const { plan, planById, availableQualities, host, basePeels, basePeelSet, combinedInstallQuals } = params;
  const out: string[] = [];
  for (const fit of plan) {
    if (
      host.protectedFittingIds.has(fit.id) ||
      basePeelSet.has(fit.id) ||
      !isPlanFittingTransitivelyRemovable(planById, fit.id)
    ) {
      continue;
    }
    const candidatePeels = [...basePeels, fit.id];
    const peelSet = collectTransitivePeelSet(planById, candidatePeels);
    if (host.requiredSurvivingFittings.some((id) => peelSet.has(id))) {
      continue;
    }
    const neededQuals: Record<string, number> = {};
    mergeQualityReqs(neededQuals, combinedInstallQuals);
    if (
      collectTransitivePeelQualities(planById, candidatePeels, neededQuals) &&
      allQualitiesMetIn(availableQualities, neededQuals)
    ) {
      out.push(fit.id);
    }
  }
  return out;
};

const subsetContainsAny = (subset: readonly string[], minimalSets: readonly ReadonlySet<string>[]): boolean => {
  const set = new Set(subset);
  return minimalSets.some((min) => [...min].every((id) => set.has(id)));
};

interface AddonClearanceSearchState {
  readonly minimalAdmissible: ReadonlySet<string>[];
  checks: number;
  visits: number;
  anyUnproven: boolean;
  truncated: boolean;
}

const evaluateAddonClearanceSubset = (params: {
  readonly picked: readonly string[];
  readonly basePeels: readonly string[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly host: AddonHostCandidate;
  readonly addonSpec: AddonProbeSpec;
  readonly tryWitness: (clearancePeels: readonly string[]) => {
    readonly feasible: boolean;
    readonly unproven: boolean;
  };
  readonly state: AddonClearanceSearchState;
}): boolean => {
  const { picked, basePeels, buildCtx, plan, planById, host, addonSpec, tryWitness, state } = params;
  if (subsetContainsAny(picked, state.minimalAdmissible)) {
    return false;
  }
  if (state.checks >= MAX_ADDON_PEEL_CHECKS) {
    state.truncated = true;
    return false;
  }
  state.checks += 1;
  const peelSet = collectTransitivePeelSet(planById, [...basePeels, ...picked]);
  if (!hasAdmissibleAddonPlacementOnPlan({ buildCtx, plan, peelSet, host, addonSpec })) {
    return false;
  }
  state.minimalAdmissible.push(new Set(picked));
  const res = tryWitness(picked);
  if (res.feasible) {
    return true;
  }
  state.anyUnproven = state.anyUnproven || res.unproven;
  return false;
};

const searchMinimalAddonClearanceSubsets = (params: {
  readonly candidates: readonly string[];
  readonly basePeels: readonly string[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly host: AddonHostCandidate;
  readonly addonSpec: AddonProbeSpec;
  readonly tryWitness: (clearancePeels: readonly string[]) => {
    readonly feasible: boolean;
    readonly unproven: boolean;
  };
  readonly addonClearanceStats?: { addonClearanceVisits: number } | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  let activeCandidates = [...params.candidates];
  const state: AddonClearanceSearchState = {
    minimalAdmissible: [],
    checks: 0,
    visits: 0,
    anyUnproven: false,
    truncated: false,
  };

  const visitSize = (start: number, targetSize: number, picked: string[]): boolean => {
    if (state.visits >= MAX_ADDON_PEEL_VISITS) {
      state.truncated = true;
      return false;
    }
    state.visits += 1;
    if (picked.length === targetSize) {
      return evaluateAddonClearanceSubset({ ...params, picked, state });
    }
    for (let i = start; i <= activeCandidates.length - (targetSize - picked.length); i += 1) {
      picked.push(activeCandidates[i]!);
      const found = subsetContainsAny(picked, state.minimalAdmissible) ? false : visitSize(i + 1, targetSize, picked);
      picked.pop();
      if (found || state.truncated) {
        return found;
      }
    }
    return false;
  };

  for (let size = 1; size <= activeCandidates.length; size += 1) {
    if (visitSize(0, size, [])) {
      if (params.addonClearanceStats) {
        params.addonClearanceStats.addonClearanceVisits += state.visits;
      }
      return { feasible: true, unproven: false };
    }
    if (state.truncated) {
      break;
    }
    if (size === 1 && state.minimalAdmissible.length > 0) {
      const singletonAdmissible = new Set(state.minimalAdmissible.filter((s) => s.size === 1).map((s) => [...s][0]!));
      activeCandidates = activeCandidates.filter((id) => !singletonAdmissible.has(id));
    }
  }
  if (params.addonClearanceStats) {
    params.addonClearanceStats.addonClearanceVisits += state.visits;
  }
  return { feasible: false, unproven: state.anyUnproven || state.truncated };
};

const selectAddonClearanceCandidates = (params: {
  readonly peelableOthers: readonly string[];
  readonly basePeels: readonly string[];
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly host: AddonHostCandidate;
  readonly addonSpec: AddonProbeSpec;
  readonly hostObstructors: ReadonlySet<string> | undefined;
}): readonly string[] => {
  const { peelableOthers, basePeels, buildCtx, plan, planById, host, addonSpec, hostObstructors } = params;
  if (!hostObstructors || hostObstructors.size === 0) {
    return peelableOthers;
  }
  const obstructing = peelableOthers.filter((id) =>
    [...collectTransitivePeelSet(planById, [id])].some((peeledId) => hostObstructors.has(peeledId)),
  );
  if (obstructing.length === 0 || obstructing.length === peelableOthers.length) {
    return peelableOthers;
  }
  const obstructingPeelSet = collectTransitivePeelSet(planById, [...basePeels, ...obstructing]);
  return hasAdmissibleAddonPlacementOnPlan({ buildCtx, plan, peelSet: obstructingPeelSet, host, addonSpec })
    ? obstructing
    : peelableOthers;
};

const buildAddonHostPreliminaryStages = (
  vIdx: number,
  host: AddonHostCandidate,
): readonly PreliminaryMountStage[] | undefined => {
  if (host.hostStages.length === 0) {
    return undefined;
  }
  const peelRefs = host.basePeels.length > 0 ? host.basePeels.map((fitId) => ({ vIdx, fitId })) : undefined;
  return host.hostStages.map((stage, idx) => (idx === 0 && peelRefs ? { ...stage, requiredPeels: peelRefs } : stage));
};

const testAddonWitnessOnHostItem = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly addonObstructorsByHost: ReadonlyMap<string, ReadonlySet<string>>;
  readonly host: AddonHostCandidate;
  readonly def: ItemDef;
  readonly addonSpec: AddonProbeSpec;
  readonly quals: Readonly<Record<string, number>> | undefined;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly vehicleToolTracker?: PendingVehicleToolTracker | undefined;
  readonly addonClearanceStats?: { addonClearanceVisits: number } | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    buildCtx,
    plan,
    planById,
    availableQualities,
    addonObstructorsByHost,
    host,
    def,
    addonSpec,
    quals,
    getVehicleCopyUpperBound,
    vehicleToolTracker,
    addonClearanceStats,
  } = params;
  const allDonors = addonSpec.donor ? [...host.hostDonors, addonSpec.donor] : host.hostDonors;
  if (!donorsRespectCopyBounds(vIdx, allDonors, getVehicleCopyUpperBound)) {
    return { feasible: false, unproven: false };
  }
  const baseMount = collectVehicleMountPeelRequirements({
    vIdx,
    baseTargetPeels: host.basePeels,
    planById,
    donors: allDonors,
  });
  if (host.requiredSurvivingFittings.some((id) => baseMount.targetPeelSet.has(id))) {
    return { feasible: false, unproven: false };
  }
  const combinedInstallQuals: Record<string, number> = {};
  mergeQualityReqs(combinedInstallQuals, host.hostInstallQualities);
  mergeQualityReqs(combinedInstallQuals, quals);
  if (!allQualitiesMetIn(availableQualities, combinedInstallQuals)) {
    return { feasible: false, unproven: false };
  }
  const allRequiredParts = [...host.hostParts, def.id];
  const preliminaryStages = buildAddonHostPreliminaryStages(vIdx, host);
  const terminalParts = preliminaryStages ? [def.id] : allRequiredParts;
  const terminalQualities = preliminaryStages ? quals : combinedInstallQuals;

  const tryWitness = (clearancePeels: readonly string[]) => {
    const mount = collectVehicleMountPeelRequirements({
      vIdx,
      baseTargetPeels: [...host.basePeels, ...clearancePeels],
      planById,
      donors: allDonors,
    });
    const neededQuals: Record<string, number> = {};
    mergeQualityReqs(neededQuals, combinedInstallQuals);
    if (
      !(
        collectTransitivePeelQualities(planById, mount.targetPeels, neededQuals) &&
        allQualitiesMetIn(availableQualities, neededQuals)
      )
    ) {
      return { feasible: false, unproven: false };
    }
    const peeledParts = collectPeeledPartCounts(planById, mount.targetPeelSet);
    const directRequiredParts = subtractPeeledPartsFromRequired(allRequiredParts, peeledParts);
    const res = hasJointVehicleMountWitness({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      vIdx,
      planById,
      requiredPeels: mount.targetPeels,
      requiredParts: terminalParts,
      directRequiredParts,
      extraVehicleOutcomes: mount.extraVehicleOutcomes,
      extraVehiclePeels: mount.extraVehiclePeels,
      installQualities: terminalQualities,
      preliminaryStages,
      requireSurvivingVehicle: true,
      requiredSurvivingFittings: host.requiredSurvivingFittings,
    });
    if (res.feasible && vehicleToolTracker && Object.keys(neededQuals).length > 0) {
      vehicleToolTracker.recordOp({
        vIdx,
        planById,
        requiredPeels: mount.targetPeels,
        requiredParts: terminalParts,
        directRequiredParts,
        extraVehicleOutcomes: mount.extraVehicleOutcomes,
        extraVehiclePeels: mount.extraVehiclePeels,
        installQualities: terminalQualities,
        preliminaryStages,
        requireSurvivingVehicle: true,
        requiredSurvivingFittings: host.requiredSurvivingFittings,
        acceptedQualities: neededQuals,
      });
    }
    return res;
  };

  if (hasAdmissibleAddonPlacementOnPlan({ buildCtx, plan, peelSet: baseMount.targetPeelSet, host, addonSpec })) {
    return tryWitness([]);
  }
  const peelableOthers = collectQualityFeasibleAddonPeelables({
    plan,
    planById,
    availableQualities,
    host,
    basePeels: baseMount.targetPeels,
    basePeelSet: baseMount.targetPeelSet,
    combinedInstallQuals,
  });
  if (peelableOthers.length === 0) {
    return { feasible: false, unproven: false };
  }
  const maxPeelSet = collectTransitivePeelSet(planById, [...baseMount.targetPeels, ...peelableOthers]);
  if (!hasAdmissibleAddonPlacementOnPlan({ buildCtx, plan, peelSet: maxPeelSet, host, addonSpec })) {
    return { feasible: false, unproven: false };
  }
  const candidates = selectAddonClearanceCandidates({
    peelableOthers,
    basePeels: baseMount.targetPeels,
    buildCtx,
    plan,
    planById,
    host,
    addonSpec,
    hostObstructors: addonObstructorsByHost.get(host.hostId),
  });
  return searchMinimalAddonClearanceSubsets({
    candidates,
    basePeels: baseMount.targetPeels,
    buildCtx,
    plan,
    planById,
    host,
    addonSpec,
    tryWitness,
    addonClearanceStats,
  });
};

const addonHostNeedsPendingTool = (
  tracker: PendingVehicleToolTracker | undefined,
  quals: Readonly<Record<string, number>> | undefined,
  hostQuals: Readonly<Record<string, number>> | undefined,
): boolean => Boolean(tracker && (tracker.needsQuality(quals) || tracker.needsQuality(hostQuals)));

const hasAddonWitnessOnAnyHost = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly addonObstructorsByHost: ReadonlyMap<string, ReadonlySet<string>>;
  readonly hosts: readonly AddonHostCandidate[];
  readonly hostTruncated: boolean;
  readonly def: ItemDef;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly quals: Readonly<Record<string, number>> | undefined;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
  readonly vehicleToolTracker?: PendingVehicleToolTracker | undefined;
  readonly addonClearanceStats?: { addonClearanceVisits: number } | undefined;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const addonSpecs = addonProbeSpecsForPart(
    params.vIdx,
    params.def,
    params.cargoDonorsByPart,
    params.getVehicleCopyUpperBound,
  );
  if (addonSpecs.length === 0) {
    return { feasible: false, unproven: false };
  }
  let anyFeasible = false;
  let anyUnproven = params.hostTruncated;
  for (const host of params.hosts) {
    for (const addonSpec of addonSpecs) {
      const res = testAddonWitnessOnHostItem({ ...params, host, addonSpec });
      if (res.feasible) {
        anyFeasible = true;
        if (!addonHostNeedsPendingTool(params.vehicleToolTracker, params.quals, host.hostInstallQualities)) {
          return { feasible: true, unproven: false };
        }
        continue;
      }
      anyUnproven = anyUnproven || res.unproven;
    }
  }
  return anyFeasible ? { feasible: true, unproven: false } : { feasible: false, unproven: anyUnproven };
};

const collectAddonCapSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly buildCtx: VehicleBuildCheckContext;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly addonObstructorsByHost: ReadonlyMap<string, ReadonlySet<string>>;
  readonly hosts: readonly AddonHostCandidate[];
  readonly hostTruncated: boolean;
  readonly addons: readonly ItemDef[];
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly vehicleToolTracker: PendingVehicleToolTracker;
  readonly addonClearanceStats?: { addonClearanceVisits: number } | undefined;
  readonly reachableVehicleParts: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly unprovenVehicleParts: Set<string>;
  readonly unprovenVehicleQualityMinLevel: Map<string, number>;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): void => {
  const {
    availableQualities,
    hosts,
    addons,
    vehicleToolTracker,
    reachableVehicleParts,
    usedToolQualityMinLevel,
    unprovenVehicleParts,
    unprovenVehicleQualityMinLevel,
  } = params;
  for (const def of addons) {
    const quals = def.vehicle?.service?.qualities;
    const needToolRecord =
      vehicleToolTracker.needsQuality(quals) ||
      hosts.some((h) => vehicleToolTracker.needsQuality(h.hostInstallQualities));
    if (
      (!needToolRecord &&
        reachableVehicleParts.has(def.id) &&
        !needsToolQualityUpdate(usedToolQualityMinLevel, quals)) ||
      !allQualitiesMetIn(availableQualities, quals)
    ) {
      continue;
    }
    const res = hasAddonWitnessOnAnyHost({ ...params, def, quals });
    if (res.feasible) {
      reachableVehicleParts.add(def.id);
      noteQualityRecord(usedToolQualityMinLevel, quals);
    } else if (res.unproven) {
      unprovenVehicleParts.add(def.id);
      noteQualityRecord(unprovenVehicleQualityMinLevel, quals);
    }
  }
};

const collectVehicleAddonOutcomeSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly vIdx: number;
  readonly blueprint: VehicleBlueprintDef;
  readonly sites: readonly ReturnType<typeof copyVehiclePlacement>[];
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly presentIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly reachableSparesByMount: ReadonlyMap<string, readonly string[]>;
  readonly reachableAddonsByFloor: ReadonlyMap<string, readonly ItemDef[]>;
  readonly cargoDonorsByPart: ReadonlyMap<string, readonly CargoSpaceDonor[]>;
  readonly vehicleToolTracker: PendingVehicleToolTracker;
  readonly addonClearanceStats?: { addonClearanceVisits: number } | undefined;
  readonly reachableVehicleParts: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly unprovenVehicleParts: Set<string>;
  readonly unprovenVehicleQualityMinLevel: Map<string, number>;
  readonly getCopyUpperBound: SpareCopyUpperBoundFn;
  readonly getVehicleCopyUpperBound: VehicleCopyUpperBoundFn;
}): void => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    vIdx,
    blueprint,
    sites,
    fittingById,
    presentIds,
    openIds,
    plan,
    planById,
    availableQualities,
    reachableSparesByMount,
    reachableAddonsByFloor,
    cargoDonorsByPart,
    vehicleToolTracker,
    addonClearanceStats,
    reachableVehicleParts,
    usedToolQualityMinLevel,
    unprovenVehicleParts,
    unprovenVehicleQualityMinLevel,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
  } = params;
  if (reachableAddonsByFloor.size === 0) {
    return;
  }
  const buildCtx: VehicleBuildCheckContext = {
    registry: index.registry,
    blueprint,
    sites,
    fittingById,
    survivingOpenIds: openIds,
  };
  const relevantDefs = blueprint.fittings.filter((f) => presentIds.has(f.id) || f.service !== undefined);
  const addonObstructorsByHost = addonHostObstructorIds(index.registry, relevantDefs, index.addonHostPartsByMount);
  const { byCap, truncatedCaps } = collectAddonHostCandidatesByCap({
    registry: index.registry,
    world,
    vIdx,
    blueprint,
    sites,
    buildCtx,
    fittingById,
    plan,
    planById,
    presentIds,
    openIds,
    availableQualities,
    reachableSparesByMount,
    reachableAddonsByFloor,
    cargoDonorsByPart,
    getCopyUpperBound,
    getVehicleCopyUpperBound,
  });
  for (const cap of new Set<string>([...byCap.keys(), ...truncatedCaps])) {
    collectAddonCapSinks({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      vIdx,
      buildCtx,
      plan,
      planById,
      availableQualities,
      addonObstructorsByHost,
      hosts: byCap.get(cap) ?? [],
      hostTruncated: truncatedCaps.has(cap),
      addons: reachableAddonsByFloor.get(cap) ?? [],
      cargoDonorsByPart,
      vehicleToolTracker,
      addonClearanceStats,
      reachableVehicleParts,
      usedToolQualityMinLevel,
      unprovenVehicleParts,
      unprovenVehicleQualityMinLevel,
      getVehicleCopyUpperBound,
    });
  }
};

const indexReachableVehicleSparesAndAddons = (
  registry: Registry,
  reachableItems: ReadonlySet<string>,
): {
  readonly sparesByMount: Map<string, string[]>;
  readonly addonsByFloor: Map<string, ItemDef[]>;
} => {
  const sparesByMount = new Map<string, string[]>();
  const addonsByFloor = new Map<string, ItemDef[]>();
  for (const itemId of reachableItems) {
    const def = registry.items.get(itemId);
    if (!def?.vehicle || partNeedsLiftingGear(registry, itemId)) {
      continue;
    }
    if (def.vehicle.mount !== undefined) {
      const list = sparesByMount.get(def.vehicle.mount);
      if (list) {
        list.push(itemId);
      } else {
        sparesByMount.set(def.vehicle.mount, [itemId]);
      }
    }
    if (
      def.vehicle.addon !== undefined &&
      def.vehicle.service !== undefined &&
      def.vehicle.mount !== undefined &&
      def.vehicle.mount === def.vehicle.service.mount
    ) {
      const list = addonsByFloor.get(def.vehicle.addon.requires);
      if (list) {
        list.push(def);
      } else {
        addonsByFloor.set(def.vehicle.addon.requires, [def]);
      }
    }
  }
  return { sparesByMount, addonsByFloor };
};

const recordVehicleCargoDonors = (params: {
  readonly registry: Registry;
  readonly vIdx: number;
  readonly fittingById: ReadonlyMap<string, BlueprintFittingDef>;
  readonly plan: readonly VehicleFittingPlan[];
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly byPart: Map<string, CargoSpaceDonor[]>;
}): void => {
  const { registry, vIdx, fittingById, plan, availableQualities, byPart } = params;
  const planById = new Map(plan.map((f) => [f.id, f]));
  for (const fit of plan) {
    if (
      !(
        registry.items.get(fit.part)?.vehicle?.cargoSpace &&
        fit.removable &&
        isPlanFittingTransitivelyRemovable(planById, fit.id)
      )
    ) {
      continue;
    }
    const cargo = fittingById.get(fit.id)?.cargo;
    if (!cargo) {
      continue;
    }
    const peelQuals: Record<string, number> = {};
    if (
      !(
        collectTransitivePeelQualities(planById, [fit.id], peelQuals) &&
        allQualitiesMetIn(availableQualities, peelQuals)
      )
    ) {
      continue;
    }
    const list = byPart.get(fit.part);
    const donor: CargoSpaceDonor = { vIdx, fitId: fit.id, cargo };
    if (list) {
      list.push(donor);
    } else {
      byPart.set(fit.part, [donor]);
    }
  }
};

const collectReachableCargoDonorsByPart = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  availableQualities: ReadonlyMap<string, TopTwoTracker>,
): Map<string, CargoSpaceDonor[]> => {
  const byPart = new Map<string, CargoSpaceDonor[]>();
  for (const [vIdx, vehicle] of world.vehicles.entries()) {
    const blueprint = index.registry.vehicleBlueprints.get(vehicle.blueprint);
    if (!blueprint) {
      continue;
    }
    const fittingById = new Map(blueprint.fittings.map((f) => [f.id, f]));
    recordVehicleCargoDonors({
      registry: index.registry,
      vIdx,
      fittingById,
      plan: cachedVehicleFittingPlan(index, vehicle),
      availableQualities,
      byPart,
    });
  }
  return byPart;
};

/**
 * Gathers ONLY operationally serviceable vehicle part sinks verified over concrete vehicle outcomes:
 * each accepted part or addon has a consistent joint witness carrying the vehicle outcome, required cover/occupied
 * peels, compatible spare(s), and service qualities in one branch.
 */
const isAccessibleVehicleTankForFuel = (
  registry: Registry,
  planById: ReadonlyMap<string, VehicleFittingPlan>,
  fit: VehicleFittingPlan,
  fuel: string,
): boolean => {
  const partVessel = registry.items.get(fit.part)?.vessel;
  if (!(partVessel && partVessel.capacityMicrolitres > 0 && tankHasAnyMountedFiller(fit))) {
    return false;
  }
  const acceptsFuel =
    (fit.liquid !== undefined && fit.liquid.volumeMicrolitres > EPSILON && fit.liquid.liquid === fuel) ||
    partVessel.accepts === 'any' ||
    partVessel.accepts.includes(fuel);
  if (!acceptsFuel) {
    return false;
  }
  if (fit.shutCoverId !== undefined && !isPlanFittingTransitivelyRemovable(planById, fit.shutCoverId)) {
    return false;
  }
  const plan = [...planById.values()];
  return (fit.fillerOwners ?? []).some(
    (owner) =>
      isTankOwnerPhysicallyCompatible(plan, fit, owner) &&
      (owner.shutCoverId === undefined || isPlanFittingTransitivelyRemovable(planById, owner.shutCoverId)),
  );
};

const collectVehicleSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly reachableItems: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly vehicleToolTracker: PendingVehicleToolTracker;
  readonly addonClearanceStats?: { addonClearanceVisits: number } | undefined;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly reachableLiquidsConsumed: Set<string>;
  readonly liquidConsumerVehicles: Map<string, number[]>;
}): {
  readonly reachableVehicleParts: Set<string>;
  readonly unprovenVehicleParts: Set<string>;
  readonly unprovenVehicleQualityMinLevel: Map<string, number>;
} => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    reachableItems,
    availableQualities,
    vehicleToolTracker,
    addonClearanceStats,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
    liquidConsumerVehicles,
  } = params;
  const { registry } = index;
  const reachableVehicleParts = new Set<string>();
  const unprovenVehicleParts = new Set<string>();
  const unprovenVehicleQualityMinLevel = new Map<string, number>();
  const { sparesByMount, addonsByFloor } = indexReachableVehicleSparesAndAddons(registry, reachableItems);
  const cargoDonorsByPart = collectReachableCargoDonorsByPart(index, world, availableQualities);
  const getCopyUpperBound = createSpareCopyUpperBoundFn(index, world, constructiveView);
  const getVehicleCopyUpperBound = createVehicleCopyUpperBoundFn(world);

  for (const [vIdx, vehicle] of world.vehicles.entries()) {
    const blueprint = registry.vehicleBlueprints.get(vehicle.blueprint);
    if (!blueprint) {
      continue;
    }
    const plan = cachedVehicleFittingPlan(index, vehicle);
    const planById = new Map(plan.map((f) => [f.id, f]));
    const engineFuels = new Set<string>();
    for (const fitting of plan) {
      const fuel = registry.items.get(fitting.part)?.vehicle?.engine?.fuel;
      if (fuel !== undefined) {
        engineFuels.add(fuel);
      }
    }
    for (const fuel of engineFuels) {
      if (plan.some((fit) => isAccessibleVehicleTankForFuel(registry, planById, fit, fuel))) {
        reachableLiquidsConsumed.add(fuel);
        pushToMapList(liquidConsumerVehicles, fuel, vIdx);
      }
    }
    const presentIds = new Set(plan.map((f) => f.id));
    const openIds = new Set(vehicle.open ?? []);
    const sites = blueprint.fittings.map(copyVehiclePlacement);
    const fittingById = new Map(blueprint.fittings.map((f) => [f.id, f]));
    collectOccupiedVehicleOutcomeSinks({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      vIdx,
      blueprint,
      sites,
      fittingById,
      openIds,
      plan,
      planById,
      availableQualities,
      reachableSparesByMount: sparesByMount,
      cargoDonorsByPart,
      getVehicleCopyUpperBound,
      vehicleToolTracker,
      reachableVehicleParts,
      usedToolQualityMinLevel,
      unprovenVehicleParts,
      unprovenVehicleQualityMinLevel,
    });
    collectVacantVehicleOutcomeSinks({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      vIdx,
      blueprint,
      sites,
      fittingById,
      plan,
      planById,
      presentIds,
      openIds,
      availableQualities,
      reachableSparesByMount: sparesByMount,
      cargoDonorsByPart,
      vehicleToolTracker,
      reachableVehicleParts,
      usedToolQualityMinLevel,
      unprovenVehicleParts,
      unprovenVehicleQualityMinLevel,
      getCopyUpperBound,
      getVehicleCopyUpperBound,
    });
    collectVehicleAddonOutcomeSinks({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      vIdx,
      blueprint,
      sites,
      fittingById,
      presentIds,
      openIds,
      plan,
      planById,
      availableQualities,
      reachableSparesByMount: sparesByMount,
      reachableAddonsByFloor: addonsByFloor,
      cargoDonorsByPart,
      vehicleToolTracker,
      addonClearanceStats,
      reachableVehicleParts,
      usedToolQualityMinLevel,
      unprovenVehicleParts,
      unprovenVehicleQualityMinLevel,
      getCopyUpperBound,
      getVehicleCopyUpperBound,
    });
  }
  return { reachableVehicleParts, unprovenVehicleParts, unprovenVehicleQualityMinLevel };
};

const synthesizeStandalonePower = (operationalMachines: ReadonlySet<string>): PowerEvaluation => {
  const maxCover = new Map<string, number>();
  for (const id of operationalMachines) {
    maxCover.set(id, Number.POSITIVE_INFINITY);
  }
  return {
    operationalMachines,
    operationalChargers: new Set(),
    maxCoverGameSecondsByFurniture: maxCover,
    unprovenTargets: new Set(),
  };
};

const buildStandaloneSinkConstructiveView = (params: {
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly power?: PowerEvaluation | undefined;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly witnessContext?: ReachabilityWitnessContext | undefined;
}): ConstructiveClosureView => ({
  items: params.reachableItems,
  filledLiquids: params.filledLiquids,
  craftableEntities: params.craftableEntities,
  craftableBlocks: params.craftableBlocks,
  executableRecipes: params.executableRecipeIds,
  skills: params.skills,
  replenishingItems: params.witnessContext?.replenishingItems ?? params.world.replenishingItems,
  replenishingPristineItems: params.witnessContext?.replenishingPristineItems ?? params.world.replenishingPristineItems,
  replenishingEmptyVessels: params.witnessContext?.replenishingEmptyVessels ?? params.world.replenishingEmptyVessels,
  replenishingServiceableEmptyVessels:
    params.witnessContext?.replenishingServiceableEmptyVessels ?? params.world.replenishingServiceableEmptyVessels,
  replenishingCraftedSealedFilledVessels: params.witnessContext?.replenishingCraftedSealedFilledVessels ?? new Set(),
  replenishingFactoryFullCells: params.witnessContext?.replenishingFactoryFullCells ?? new Set(),
  replenishingLiquids: params.witnessContext?.replenishingLiquids ?? params.world.replenishingLiquids,
  replenishingPourableLiquids:
    params.witnessContext?.replenishingPourableLiquids ?? params.world.replenishingPourableLiquids,
  power: params.power ?? synthesizeStandalonePower(params.operationalMachines),
  unconditionalKnowledge: params.witnessContext?.unconditionalNonSkillKnowledge,
  allowBooks: params.witnessContext?.allowBooks,
});

const toolCanBeUsableInSink = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly craftableItems: ReadonlySet<string>;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly witnessContext?: ReachabilityWitnessContext | undefined;
  readonly itemId: string;
}): boolean => {
  const { index, world, craftableItems, executableRecipeIds, witnessContext, itemId } = params;
  if (
    !itemCanBeBrokenInWorld(index, world, itemId) ||
    world.pristineItems.has(itemId) ||
    world.replenishingPristineItems.has(itemId) ||
    craftableItems.has(itemId) ||
    witnessContext?.pristineItems.has(itemId) ||
    (witnessContext?.maxHousingItemCondition.get(itemId)?.max ?? 0) > 0
  ) {
    return true;
  }
  if ((world.damagedItemBins.get(itemId) ?? []).some((b) => b.count > 0 && (b.maxCondition ?? b.condition) > 0)) {
    return true;
  }
  return (index.recipesByRepairTargetItem.get(itemId) ?? []).some((rId) => executableRecipeIds.has(rId));
};

const recordItemSinkQualities = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly witnessContext?: ReachabilityWitnessContext | undefined;
  readonly multiCopyItems?: ReadonlySet<string> | undefined;
  readonly standaloneView?: ConstructiveClosureView | undefined;
  readonly qualities: Map<string, TopTwoTracker>;
}): void => {
  const {
    index,
    world,
    reachableItems,
    craftableItems,
    executableRecipeIds,
    witnessContext,
    multiCopyItems,
    standaloneView,
    qualities,
  } = params;
  for (const itemId of reachableItems) {
    const def = index.registry.items.get(itemId);
    if (
      !(
        def?.tool &&
        toolCanBeUsableInSink({ index, world, craftableItems, executableRecipeIds, witnessContext, itemId })
      )
    ) {
      continue;
    }
    let multiple: boolean;
    if (multiCopyItems !== undefined) {
      multiple = multiCopyItems.has(itemId);
    } else if ((world.directFiniteItemCaps.get(itemId) ?? 0) >= 2 || world.replenishingItems.has(itemId)) {
      multiple = true;
    } else if (standaloneView) {
      multiple =
        solveConstructiveMaxTarget({
          index,
          world,
          state: standaloneView,
          directOnly: false,
          itemWeights: new Map([[itemId, 1]]),
          goal: 2,
          stopBelowGoal: true,
        }).value >= 2;
    } else {
      multiple = false;
    }
    for (const [q, level] of Object.entries(def.tool.qualities)) {
      recordTopTwo(qualities, q, { owner: `item:${itemId}`, level, multipleCopies: multiple });
    }
  }
};

const resolveFurnitureMultipleCopies = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly furnitureId: string;
  readonly craftableEntities: ReadonlySet<string>;
  readonly multiCopyEntities?: ReadonlySet<string> | undefined;
  readonly standaloneView?: ConstructiveClosureView | undefined;
}): boolean => {
  const { index, world, furnitureId, craftableEntities, multiCopyEntities, standaloneView } = params;
  if (multiCopyEntities !== undefined) {
    return multiCopyEntities.has(furnitureId);
  }
  if ((world.directPlacedFurnitureCounts.get(furnitureId) ?? 0) >= 2) {
    return true;
  }
  if (
    standaloneView &&
    (craftableEntities.has(furnitureId) || (world.placedFurnitureCounts.get(furnitureId) ?? 0) >= 2)
  ) {
    return (
      solveConstructiveMaxTarget({
        index,
        world,
        state: standaloneView,
        directOnly: false,
        entityWeights: new Map([[furnitureId, 1]]),
        goal: 2,
        stopBelowGoal: true,
      }).value >= 2
    );
  }
  return false;
};

const recordFurnitureSinkQualities = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly allFurniture: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly multiCopyEntities?: ReadonlySet<string> | undefined;
  readonly standaloneView?: ConstructiveClosureView | undefined;
  readonly qualities: Map<string, TopTwoTracker>;
}): void => {
  const {
    index,
    world,
    allFurniture,
    craftableEntities,
    operationalMachines,
    multiCopyEntities,
    standaloneView,
    qualities,
  } = params;
  for (const furnitureId of allFurniture) {
    const def = index.registry.furniture.get(furnitureId);
    if (!def?.workstation || (isMachine(def) && !operationalMachines.has(furnitureId))) {
      continue;
    }
    const multiple = resolveFurnitureMultipleCopies({
      index,
      world,
      furnitureId,
      craftableEntities,
      multiCopyEntities,
      standaloneView,
    });
    for (const [q, level] of Object.entries(def.workstation.qualities)) {
      recordTopTwo(qualities, q, { owner: `furn:${furnitureId}`, level, multipleCopies: multiple });
    }
  }
};

const buildAvailableQualities = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly allFurniture: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly witnessContext?: ReachabilityWitnessContext | undefined;
  readonly multiCopyItems?: ReadonlySet<string> | undefined;
  readonly multiCopyEntities?: ReadonlySet<string> | undefined;
  readonly constructiveView: ConstructiveClosureView;
}): Map<string, TopTwoTracker> => {
  const {
    index,
    world,
    reachableItems,
    craftableItems,
    allFurniture,
    craftableEntities,
    operationalMachines,
    executableRecipeIds,
    witnessContext,
    multiCopyItems,
    multiCopyEntities,
    constructiveView,
  } = params;
  const qualities = new Map<string, TopTwoTracker>();
  const standaloneView = multiCopyItems === undefined || multiCopyEntities === undefined ? constructiveView : undefined;

  recordItemSinkQualities({
    index,
    world,
    reachableItems,
    craftableItems,
    executableRecipeIds,
    witnessContext,
    multiCopyItems,
    standaloneView,
    qualities,
  });
  recordFurnitureSinkQualities({
    index,
    world,
    allFurniture,
    craftableEntities,
    operationalMachines,
    multiCopyEntities,
    standaloneView,
    qualities,
  });
  return qualities;
};

const hasImmediateNonVehicleToolSink = (def: ItemDef, partialSink: SinkContext): boolean => {
  if (
    isDirectlyUsableItem(def) ||
    partialSink.recipeInputItems.has(def.id) ||
    hasAccessibleRecoverySink(def, partialSink) ||
    partialSink.accessibleHousingParts.has(def.id)
  ) {
    return true;
  }
  if (
    def.book?.recipes.some((id) => partialSink.executableRecipeIds.has(id)) ||
    hasKeySink(def, partialSink) ||
    hasCableSink(def, partialSink) ||
    hasWeaponOrAttachmentSink(def, partialSink) ||
    hasCutOperationSink(def, partialSink)
  ) {
    return true;
  }
  return hasConsumableDeviceSink(def, partialSink);
};

const checkPendingVehicleToolsOnOp = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly op: AccessibleVehicleQualityOp;
  readonly pending: Map<string, Readonly<Record<string, number>>>;
  readonly verified: Set<string>;
  readonly unproven: Set<string>;
}): void => {
  const { index, world, constructiveView, verifyBoundServiceWitness, op, pending, verified, unproven } = params;
  for (const [toolId, toolQuals] of [...pending.entries()]) {
    if (!toolMatchesQualityRecord(toolQuals, op.acceptedQualities)) {
      continue;
    }
    const res = hasJointVehicleMountWitness({
      index,
      world,
      constructiveView,
      verifyBoundServiceWitness,
      vIdx: op.vIdx,
      planById: op.planById,
      requiredPeels: op.requiredPeels,
      requiredParts: op.requiredParts,
      directRequiredParts: op.directRequiredParts,
      extraVehicleOutcomes: op.extraVehicleOutcomes,
      extraVehiclePeels: op.extraVehiclePeels,
      installQualities: op.installQualities,
      preliminaryStages: op.preliminaryStages,
      requiredToolItem: toolId,
      requireSurvivingVehicle: op.requireSurvivingVehicle,
      requiredSurvivingFittings: op.requiredSurvivingFittings,
    });
    if (res.feasible) {
      verified.add(toolId);
      pending.delete(toolId);
    } else if (res.unproven) {
      unproven.add(toolId);
    }
  }
};

const createPendingVehicleToolTracker = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly constructiveView: ConstructiveClosureView;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly partialSink: SinkContext;
  readonly preVerifiedToolSinks: Set<string>;
  readonly preUnprovenToolSinks: Set<string>;
}): PendingVehicleToolTracker => {
  const {
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    partialSink,
    preVerifiedToolSinks,
    preUnprovenToolSinks,
  } = params;
  const pending = new Map<string, Readonly<Record<string, number>>>();
  const verified = new Set<string>();
  const unproven = new Set<string>();
  for (const itemId of partialSink.reachableItems) {
    const def = index.registry.items.get(itemId);
    if (
      !def?.tool ||
      Object.keys(def.tool.qualities).length === 0 ||
      hasImmediateNonVehicleToolSink(def, partialSink)
    ) {
      continue;
    }
    const primary = verifyToolAgainstRecipesAndHousing(def.id, def.tool.qualities, partialSink);
    if (primary.feasible) {
      preVerifiedToolSinks.add(def.id);
      continue;
    }
    const simple = verifyToolAgainstSimpleOps(def.id, def.tool.qualities, partialSink);
    if (simple.feasible) {
      preVerifiedToolSinks.add(def.id);
      continue;
    }
    if (primary.unproven || simple.unproven) {
      preUnprovenToolSinks.add(def.id);
    }
    pending.set(def.id, def.tool.qualities);
  }
  return {
    pending,
    verified,
    unproven,
    needsQuality: (quals) => {
      if (!quals || pending.size === 0) {
        return false;
      }
      for (const toolQuals of pending.values()) {
        if (toolMatchesQualityRecord(toolQuals, quals)) {
          return true;
        }
      }
      return false;
    },
    recordOp: (op) => {
      if (pending.size > 0) {
        checkPendingVehicleToolsOnOp({
          index,
          world,
          constructiveView,
          verifyBoundServiceWitness,
          op,
          pending,
          verified,
          unproven,
        });
      }
    },
  };
};

const buildSinkContext = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly maxConsumableFill: ReadonlyMap<string, number>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly power?: PowerEvaluation | undefined;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly recipes: readonly RecipeDef[];
  readonly witnessContext?: ReachabilityWitnessContext | undefined;
  readonly multiCopyItems?: ReadonlySet<string> | undefined;
  readonly multiCopyEntities?: ReadonlySet<string> | undefined;
  readonly verifyBoundRecipeWitness?: BoundRecipeWitnessFn | undefined;
  readonly verifyBoundServiceWitness?: BoundServiceWitnessFn | undefined;
  readonly addonClearanceStats?: { addonClearanceVisits: number } | undefined;
}): SinkContext => {
  const {
    index,
    world,
    reachableItems,
    filledLiquids,
    craftableEntities,
    craftableBlocks,
    craftableItems,
    maxConsumableFill,
    operationalMachines,
    power,
    executableRecipeIds,
    skills,
    recipes,
    witnessContext,
    multiCopyItems,
    multiCopyEntities,
    verifyBoundRecipeWitness,
    verifyBoundServiceWitness,
    addonClearanceStats,
  } = params;
  const recipeInputItems = new Set<string>();
  const accessibleRecoveryItems = new Set<string>();
  const candidateRecipeAltItems = new Map<string, CandidateRecipeAlt[]>();
  const candidateRecipeAltLiquids = new Map<string, CandidateRecipeAlt[]>();
  const liquidConsumerRecipes = new Map<string, RecipeDef[]>();
  const liquidConsumerFurniture = new Map<string, string[]>();
  const liquidConsumerLights = new Map<string, string[]>();
  const liquidConsumerVehicles = new Map<string, number[]>();
  const accessibleQualityRecipes: RecipeDef[] = [];
  const candidateHousingOps: CandidateHousingQualityOp[] = [];
  const accessibleSimpleQualityOps: AccessibleSimpleQualityOp[] = [];
  const usedToolQualityMinLevel = new Map<string, number>();
  const reachableLiquidsConsumed = new Set<string>();
  const accessibleHousingParts = new Set<string>();
  const unprovenHousingParts = new Set<string>();
  const unprovenHousingQualityMinLevel = new Map<string, number>();
  const unprovenConstructiveItems = new Set<string>();
  const preVerifiedToolSinks = new Set<string>();
  const preUnprovenToolSinks = new Set<string>();
  const allFurniture = new Set<string>([...world.placedFurniture, ...craftableEntities]);
  const constructiveView = buildStandaloneSinkConstructiveView({
    world,
    reachableItems,
    filledLiquids,
    craftableEntities,
    craftableBlocks,
    operationalMachines,
    power,
    executableRecipeIds,
    skills,
    witnessContext,
  });
  const availableQualities = buildAvailableQualities({
    index,
    world,
    reachableItems,
    craftableItems,
    allFurniture,
    craftableEntities,
    operationalMachines,
    executableRecipeIds,
    witnessContext,
    multiCopyItems,
    multiCopyEntities,
    constructiveView,
  });

  collectRecipeSinks({
    index,
    recipes,
    allFurniture,
    operationalMachines,
    executableRecipeIds,
    recipeInputItems,
    candidateRecipeAltItems,
    reachableLiquidsConsumed,
    liquidConsumerRecipes,
    candidateRecipeAltLiquids,
    usedToolQualityMinLevel,
    accessibleQualityRecipes,
  });
  collectItemSinks({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    reachableItems,
    availableQualities,
    accessibleRecoveryItems,
    unprovenConstructiveItems,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
    liquidConsumerLights,
    simpleOps: accessibleSimpleQualityOps,
  });
  const socketedFurnitureIds = collectWorldFurnitureAndActorSinks({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    reachableItems,
    allFurniture,
    craftableEntities,
    skills,
    availableQualities,
    usedToolQualityMinLevel,
    candidateHousingOps,
    simpleOps: accessibleSimpleQualityOps,
    reachableLiquidsConsumed,
    liquidConsumerFurniture,
    accessibleHousingParts,
    unprovenHousingParts,
    unprovenHousingQualityMinLevel,
  });
  const partialSink: SinkContext = {
    index,
    world,
    constructiveView,
    verifyBoundRecipeWitness,
    verifyBoundServiceWitness,
    witnessContext,
    reachableItems,
    filledLiquids,
    craftableItems,
    freshlyProducedItems: witnessContext?.freshlyProducedItems ?? new Set(),
    repairedFilledVesselLiquids: witnessContext?.repairedFilledVesselLiquids ?? new Map(),
    craftableBlocks,
    maxConsumableFill,
    executableRecipeIds,
    recipeInputItems,
    accessibleRecoveryItems,
    candidateRecipeAltItems,
    candidateRecipeAltLiquids,
    liquidConsumerRecipes,
    liquidConsumerFurniture,
    liquidConsumerLights,
    liquidConsumerVehicles,
    verifiedAltLiquids: new Map(),
    unprovenAltLiquids: new Set(),
    accessibleQualityRecipes,
    candidateHousingOps,
    accessibleSimpleQualityOps,
    preVerifiedToolSinks,
    preUnprovenToolSinks,
    verifiedVehicleToolSinks: new Set(),
    unprovenVehicleToolSinks: new Set(),
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
    accessibleHousingParts,
    unprovenHousingParts,
    unprovenHousingQualityMinLevel,
    reachableVehicleParts: new Set(),
    unprovenVehicleParts: new Set(),
    unprovenVehicleQualityMinLevel: new Map(),
    unprovenConstructiveItems,
    socketedFurnitureIds,
    availableQualities,
  };
  const vehicleToolTracker = createPendingVehicleToolTracker({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    partialSink,
    preVerifiedToolSinks,
    preUnprovenToolSinks,
  });
  const { reachableVehicleParts, unprovenVehicleParts, unprovenVehicleQualityMinLevel } = collectVehicleSinks({
    index,
    world,
    constructiveView,
    verifyBoundServiceWitness,
    reachableItems,
    availableQualities,
    vehicleToolTracker,
    addonClearanceStats,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
    liquidConsumerVehicles,
  });

  return {
    ...partialSink,
    verifiedVehicleToolSinks: vehicleToolTracker.verified,
    unprovenVehicleToolSinks: vehicleToolTracker.unproven,
    reachableVehicleParts,
    unprovenVehicleParts,
    unprovenVehicleQualityMinLevel,
  };
};

const hasJointPairItemSink = (itemId: string, partners: Iterable<string>, sink: SinkContext): boolean => {
  const list = [...new Set(partners)].filter((p) => sink.reachableItems.has(p));
  if (list.length === 0) {
    return false;
  }
  if (isDirectWorldItem(sink.world, itemId) && list.some((p) => p === itemId || isDirectWorldItem(sink.world, p))) {
    return true;
  }
  let anyUnproven = false;
  for (const partner of list) {
    const res = verifyServiceSinkWitness(sink, {
      requiredSkills: {},
      requiredParts: partner === itemId ? [itemId] : [itemId, partner],
    });
    if (res.feasible) {
      return true;
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  if (anyUnproven) {
    sink.unprovenConstructiveItems.add(itemId);
  }
  return false;
};

const hasConsumableDeviceSink = (def: ItemDef, sink: SinkContext): boolean =>
  def.consumable !== undefined &&
  hasJointPairItemSink(def.id, sink.index.devicesAcceptingConsumable.get(def.id) ?? [], sink);

const hasKeySink = (def: ItemDef, sink: SinkContext): boolean => {
  if (!(def.key && sink.world.placedDoorLocks.has(def.key.lock))) {
    return false;
  }
  if (isDirectWorldItem(sink.world, def.id) && sink.world.directPlacedDoorLocks.has(def.key.lock)) {
    return true;
  }
  const res = verifyServiceSinkWitness(sink, {
    requiredSkills: {},
    requiredParts: [def.id],
    requiredDoorLocks: [def.key.lock],
  });
  if (res.feasible) {
    return true;
  }
  if (res.unproven) {
    sink.unprovenConstructiveItems.add(def.id);
  }
  return false;
};

const hasCableSink = (def: ItemDef, sink: SinkContext): boolean => {
  if (!def.cable || sink.socketedFurnitureIds.length === 0) {
    return false;
  }
  if (
    isDirectWorldItem(sink.world, def.id) &&
    sink.socketedFurnitureIds.some((fId) => (sink.world.directPlacedFurnitureCounts.get(fId) ?? 0) >= 1)
  ) {
    return true;
  }
  let anyUnproven = false;
  for (const furnId of sink.socketedFurnitureIds) {
    const res = verifyServiceSinkWitness(sink, {
      requiredSkills: {},
      requiredParts: [def.id],
      requiredFurniture: [furnId],
    });
    if (res.feasible) {
      return true;
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  if (anyUnproven) {
    sink.unprovenConstructiveItems.add(def.id);
  }
  return false;
};

const hasWeaponOrAttachmentSink = (def: ItemDef, sink: SinkContext): boolean => {
  const { index } = sink;
  const hosts: string[] = [];
  if (def.sling) {
    hosts.push(...index.longGuns);
  }
  if (def.lightMount) {
    hosts.push(...(index.longGunsByLightMountKind.get(def.lightMount.kind) ?? []));
  }
  if (def.opticView !== 'unavailable') {
    hosts.push(...(index.firearmsAcceptingAttachment.get(def.id) ?? []));
  }
  const mag = magazineSpec(index.registry, def.id);
  if (mag) {
    for (const [gun, cal] of index.magazineWellCalibre) {
      if (cal === mag.calibre) {
        hosts.push(gun);
      }
    }
  }
  if (def.ammo) {
    hosts.push(...(index.firearmsByCalibre.get(def.ammo.calibre) ?? []));
  }
  return hosts.length > 0 && hasJointPairItemSink(def.id, hosts, sink);
};

const verifySinkRecipeWitness = (
  sink: SinkContext,
  recipe: RecipeDef,
  options?: BoundRecipeWitnessOptions,
): { readonly feasible: boolean; readonly unproven: boolean } => {
  const effectiveOpts: BoundRecipeWitnessOptions = {
    ...options,
    allowSelfHelper: options?.allowSelfHelper ?? sink.executableRecipeIds.has(recipe.id),
  };
  if (sink.verifyBoundRecipeWitness) {
    const res = sink.verifyBoundRecipeWitness(recipe, effectiveOpts);
    return { feasible: res.feasible, unproven: res.unproven };
  }
  const res = solveConstructiveRecipeWitness({
    index: sink.index,
    world: sink.world,
    state: sink.constructiveView,
    recipe,
    requiredWorkstationFurnitureId: effectiveOpts.requiredWorkstationFurnitureId,
    requiredToolItem: effectiveOpts.requiredToolItem,
    allowSelfHelper: effectiveOpts.allowSelfHelper,
    requiredCoexistingItem: effectiveOpts.requiredCoexistingItem,
    requiredTransferableLiquid: effectiveOpts.requiredTransferableLiquid,
  });
  return { feasible: res.feasible, unproven: res.unproven };
};

const forceRecipeAlternative = (alt: CandidateRecipeAlt): RecipeDef => ({
  ...alt.recipe,
  components: alt.recipe.components.map((group, idx) => (idx === alt.groupIdx ? [alt.component] : group)),
});

const directSinkPourableVesselCount = (sink: SinkContext, replServEmpty: ReadonlySet<string>, vId: string): number => {
  if (sink.index.registry.items.get(vId)?.vessel?.pour === undefined) {
    return 0;
  }
  if (replServEmpty.has(vId)) {
    return Number.POSITIVE_INFINITY;
  }
  if (
    sink.world.replenishingFilledPourableVessels.has(vId) ||
    sink.world.replenishingItems.has(vId) ||
    sink.constructiveView.replenishingItems.has(vId)
  ) {
    return sink.world.directServiceableEmptyVesselCounts.get(vId) ?? 0;
  }
  return directUsableToolCount(sink.world, vId);
};

const hasDirectSinkEmptyPourableVessel = (
  sink: SinkContext,
  replServEmpty: ReadonlySet<string>,
  liquid: string,
): boolean => {
  const compatible = [...(sink.index.fillableVesselsByLiquid.get(liquid) ?? []), ...sink.index.anyFillableVessels];
  return compatible.some(
    (vId) =>
      sink.index.registry.items.get(vId)?.vessel?.pour !== undefined &&
      (replServEmpty.has(vId) || (sink.world.directServiceableEmptyVesselCounts.get(vId) ?? 0) >= 1),
  );
};

const directSinkHasTransferableLiquid = (sink: SinkContext, liquid: string): boolean => {
  const replPourable = sink.constructiveView.replenishingPourableLiquids ?? sink.world.replenishingPourableLiquids;
  if (replPourable.has(liquid) || (sink.world.directPourableLiquidVolumeMicrolitres.get(liquid) ?? 0) > EPSILON) {
    return true;
  }
  if ((sink.world.directVehicleTankLiquidVolumeMicrolitres.get(liquid) ?? 0) <= EPSILON) {
    return false;
  }
  const replServEmpty =
    sink.constructiveView.replenishingServiceableEmptyVessels ?? sink.world.replenishingServiceableEmptyVessels;
  if (hasDirectSinkEmptyPourableVessel(sink, replServEmpty, liquid)) {
    return true;
  }
  return hasUnoccupiedPourableVesselForLiquid({
    index: sink.index,
    liquid,
    currentPourableLiquids: sink.world.directFinitePourableLiquidVolumeMicrolitres,
    pourableVesselCount: (vId) => directSinkPourableVesselCount(sink, replServEmpty, vId),
  }).ok;
};

const directVesselHasTransferableLiquid = (sink: SinkContext, vesselId: string, liquid: string): boolean =>
  directUsableToolCount(sink.world, vesselId) >= 1 && directSinkHasTransferableLiquid(sink, liquid);

const directVesselHasOwnOrTransferableLiquid = (
  sink: SinkContext,
  vesselId: string,
  liquid: string,
  isFilledCandidate: boolean,
): boolean => {
  if (directUsableToolCount(sink.world, vesselId) < 1) {
    return false;
  }
  if (directSinkHasTransferableLiquid(sink, liquid)) {
    return true;
  }
  return (
    isFilledCandidate &&
    (sink.world.directSealedFilledVessels.get(vesselId) ?? []).some(
      (e) => e.liquid === liquid && e.count > 0 && e.volumeMicrolitres > 0,
    )
  );
};

const hasVesselGeneratorCraftConsumer = (params: {
  readonly sink: SinkContext;
  readonly furnId: string;
  readonly vesselId: string;
  readonly liquid: string;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { sink, furnId, vesselId, liquid } = params;
  if (!sink.constructiveView.craftableEntities.has(furnId)) {
    return { feasible: false, unproven: false };
  }
  const opts: BoundRecipeWitnessOptions = {
    requiredCoexistingItem: vesselId,
    requiredTransferableLiquid: liquid,
  };
  let anyUnproven = false;
  for (const recipeId of sink.executableRecipeIds) {
    const recipe = sink.index.registry.recipes.get(recipeId);
    if (!(recipe && 'entity' in recipe.result && recipe.result.entity === furnId)) {
      continue;
    }
    const res = verifySinkRecipeWitness(sink, recipe, opts);
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

const checkGeneratorRepairPlansForVessel = (params: {
  readonly sink: SinkContext;
  readonly furnId: string;
  readonly vesselId: string;
  readonly liquid: string;
  readonly repairPlans: NonNullable<NonNullable<ReturnType<typeof resolveGeneratorHousingBurnSpec>>['repairPlans']>;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { sink, furnId, vesselId, liquid, repairPlans } = params;
  let anyUnproven = false;
  for (const plan of repairPlans) {
    const res = verifyServiceSinkWitness(sink, {
      requiredSkills: plan.skills,
      requiredFurniture: [furnId],
      requiredParts: [vesselId, ...plan.partRequirements.map((r) => r.item)],
      requiredPartRequirements: [{ item: vesselId, minCondition: Number.MIN_VALUE }, ...plan.partRequirements],
      ...(Object.keys(plan.qualities).length > 0 ? { requiredQualities: plan.qualities } : {}),
      neededTransferableLiquids: new Set([liquid]),
    });
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

const checkSingleFurnitureLiquidConsumer = (params: {
  readonly sink: SinkContext;
  readonly furnId: string;
  readonly vesselId: string;
  readonly liquid: string;
  readonly directReady: boolean;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { sink, furnId, vesselId, liquid, directReady } = params;
  const genSpec = resolveGeneratorHousingBurnSpec(sink.index.registry, furnId, sink.reachableItems);
  if (!genSpec || genSpec.liquid !== liquid) {
    return { feasible: false, unproven: false };
  }
  const placedHasRoom = genSpec.placedInitialFuelMicrolitres < genSpec.capacityMicrolitres - EPSILON;
  if (placedHasRoom || (genSpec.canBurnMechanically && genSpec.burnsWithoutService)) {
    if (directReady && (sink.world.directPlacedFurnitureCounts.get(furnId) ?? 0) >= 1) {
      return { feasible: true, unproven: false };
    }
    const res = verifyServiceSinkWitness(sink, {
      requiredSkills: {},
      requiredFurniture: [furnId],
      requiredParts: [vesselId],
      requiredPartRequirements: [{ item: vesselId, minCondition: Number.MIN_VALUE }],
      neededTransferableLiquids: new Set([liquid]),
    });
    return { feasible: res.feasible, unproven: res.unproven || Boolean(genSpec.repairPlansTruncated) };
  }
  const repairRes = checkGeneratorRepairPlansForVessel({
    sink,
    furnId,
    vesselId,
    liquid,
    repairPlans: genSpec.repairPlans ?? [],
  });
  if (repairRes.feasible) {
    return { feasible: true, unproven: false };
  }
  const craftedRes = hasVesselGeneratorCraftConsumer({ sink, furnId, vesselId, liquid });
  if (craftedRes.feasible) {
    return { feasible: true, unproven: false };
  }
  return {
    feasible: false,
    unproven: repairRes.unproven || craftedRes.unproven || Boolean(genSpec.repairPlansTruncated),
  };
};

const hasVesselFurnitureConsumer = (params: {
  readonly sink: SinkContext;
  readonly vesselId: string;
  readonly liquid: string;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { sink, vesselId, liquid } = params;
  if (!sink.index.registry.items.get(vesselId)?.vessel?.pour) {
    return { feasible: false, unproven: false };
  }
  const directReady = directVesselHasTransferableLiquid(sink, vesselId, liquid);
  let anyUnproven = false;
  for (const furnId of sink.liquidConsumerFurniture.get(liquid) ?? []) {
    const res = checkSingleFurnitureLiquidConsumer({ sink, furnId, vesselId, liquid, directReady });
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

const vesselLightConsumerQuery = (params: {
  readonly vesselId: string;
  readonly lightId: string;
  readonly liquid: string;
  readonly requireTransferable: boolean;
  readonly igniterId?: string | undefined;
}): BoundServiceWitnessQuery => {
  const { vesselId, lightId, liquid, requireTransferable, igniterId } = params;
  const requiredParts: string[] = lightId === vesselId ? [vesselId] : [vesselId, lightId];
  const requiredPartRequirements: ServicePartRequirement[] =
    lightId === vesselId
      ? [{ item: vesselId, minCondition: Number.MIN_VALUE }]
      : [
          { item: vesselId, minCondition: Number.MIN_VALUE },
          { item: lightId, minCondition: 0 },
        ];
  if (igniterId !== undefined) {
    if (igniterId === vesselId && igniterId !== lightId) {
      requiredPartRequirements[0] = { item: vesselId, minCondition: 0 };
    } else {
      requiredParts.push(igniterId);
      requiredPartRequirements.push({ item: igniterId, minCondition: 0 });
    }
  }
  return {
    requiredSkills: {},
    requiredParts,
    requiredPartRequirements,
    ...(requireTransferable ? { neededTransferableLiquids: new Set([liquid]) } : { neededLiquids: new Set([liquid]) }),
    ...(igniterId === undefined
      ? {}
      : { requiredIgniterCycles: { cycles: 1, excludeOneOfItem: lightId, itemId: igniterId } }),
  };
};

const checkFirestarterLightConsumer = (params: {
  readonly sink: SinkContext;
  readonly vesselId: string;
  readonly lightId: string;
  readonly liquid: string;
  readonly requireTransferable: boolean;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { sink, vesselId, lightId, liquid, requireTransferable } = params;
  let anyUnproven = false;
  for (const igId of sink.index.igniterItems) {
    if (!sink.reachableItems.has(igId) || igniterCyclesPerCopy(sink.index.registry.items.get(igId)) <= 0) {
      continue;
    }
    const res = verifyServiceSinkWitness(
      sink,
      vesselLightConsumerQuery({ vesselId, lightId, liquid, requireTransferable, igniterId: igId }),
    );
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

const checkSingleVesselLightConsumer = (params: {
  readonly sink: SinkContext;
  readonly vesselId: string;
  readonly lightId: string;
  readonly liquid: string;
  readonly canPour: boolean;
  readonly isFilledCandidate: boolean;
  readonly directTransferable: boolean;
  readonly directSelf: boolean;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { sink, vesselId, lightId, liquid, canPour, isFilledCandidate, directTransferable, directSelf } = params;
  const needsFirestarter = sink.index.registry.items.get(lightId)?.light?.burning?.ignition === 'firestarter';
  const directLightReady =
    lightId === vesselId ? directSelf : directTransferable && directUsableToolCount(sink.world, lightId) >= 1;
  const directIgniterOk = !needsFirestarter || directAvailableIgniterCycles(sink.index, sink.world, lightId) >= 1;
  if (directLightReady && directIgniterOk) {
    return { feasible: true, unproven: false };
  }
  const requireTransferable = lightId !== vesselId || canPour || !isFilledCandidate;
  if (!needsFirestarter) {
    return verifyServiceSinkWitness(sink, vesselLightConsumerQuery({ vesselId, lightId, liquid, requireTransferable }));
  }
  return checkFirestarterLightConsumer({ sink, vesselId, lightId, liquid, requireTransferable });
};

const hasVesselLightConsumer = (params: {
  readonly sink: SinkContext;
  readonly vesselId: string;
  readonly liquid: string;
  readonly isFilledCandidate: boolean;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { sink, vesselId, liquid, isFilledCandidate } = params;
  const canPour = Boolean(sink.index.registry.items.get(vesselId)?.vessel?.pour);
  const directTransferable = directVesselHasTransferableLiquid(sink, vesselId, liquid);
  const directSelf = directVesselHasOwnOrTransferableLiquid(sink, vesselId, liquid, isFilledCandidate);
  let anyUnproven = false;
  for (const lightId of sink.liquidConsumerLights.get(liquid) ?? []) {
    if (lightId !== vesselId && !canPour) {
      continue;
    }
    const res = checkSingleVesselLightConsumer({
      sink,
      vesselId,
      lightId,
      liquid,
      canPour,
      isFilledCandidate,
      directTransferable,
      directSelf,
    });
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

interface VehicleLiquidFillPath {
  readonly immediate: boolean;
  readonly requiredPeels: readonly { readonly vIdx: number; readonly fitId: string }[];
  readonly survivingFittings: readonly { readonly vIdx: number; readonly fitId: string }[];
  readonly requiredReceivableTank: { readonly vIdx: number; readonly fitId: string; readonly liquid: string };
}

const appendFittingLiquidFillPaths = (params: {
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly vIdx: number;
  readonly fit: VehicleFittingPlan;
  readonly liquid: string;
  readonly needsEmptyFirst: boolean;
  readonly paths: VehicleLiquidFillPath[];
}): void => {
  const { planById, vIdx, fit, liquid, needsEmptyFirst, paths } = params;
  if (fit.shutCoverId !== undefined && !isPlanFittingTransitivelyRemovable(planById, fit.shutCoverId)) {
    return;
  }
  const plan = [...planById.values()];
  for (const owner of fit.fillerOwners ?? []) {
    if (
      !isTankOwnerPhysicallyCompatible(plan, fit, owner) ||
      (owner.shutCoverId !== undefined && !isPlanFittingTransitivelyRemovable(planById, owner.shutCoverId))
    ) {
      continue;
    }
    const peelIds = new Set<string>();
    if (fit.shutCoverId !== undefined) {
      peelIds.add(fit.shutCoverId);
    }
    if (owner.shutCoverId !== undefined) {
      peelIds.add(owner.shutCoverId);
    }
    const survivingIds = new Set<string>([fit.id, owner.ownerId]);
    paths.push({
      immediate: peelIds.size === 0 && !needsEmptyFirst,
      requiredPeels: [...peelIds].map((fitId) => ({ vIdx, fitId })),
      survivingFittings: [...survivingIds].map((fitId) => ({ vIdx, fitId })),
      requiredReceivableTank: { vIdx, fitId: fit.id, liquid },
    });
  }
};

const collectVehicleLiquidFillPaths = (
  index: StaticReachabilityIndex,
  vehicle: WorldSources['vehicles'][number],
  vIdx: number,
  liquid: string,
): readonly VehicleLiquidFillPath[] => {
  const plan = cachedVehicleFittingPlan(index, vehicle);
  const planById = new Map(plan.map((f) => [f.id, f]));
  const paths: VehicleLiquidFillPath[] = [];
  for (const fit of plan) {
    const partVessel = index.registry.items.get(fit.part)?.vessel;
    if (!(partVessel && partVessel.capacityMicrolitres > 0 && tankHasAnyMountedFiller(fit))) {
      continue;
    }
    const accepts =
      (fit.liquid !== undefined && fit.liquid.volumeMicrolitres > EPSILON && fit.liquid.liquid === liquid) ||
      partVessel.accepts === 'any' ||
      partVessel.accepts.includes(liquid);
    if (!accepts) {
      continue;
    }
    const needsEmptyFirst = Boolean(
      fit.liquid && fit.liquid.volumeMicrolitres > EPSILON && fit.liquid.liquid !== liquid,
    );
    appendFittingLiquidFillPaths({ planById, vIdx, fit, liquid, needsEmptyFirst, paths });
  }
  paths.sort((a, b) => Number(b.immediate) - Number(a.immediate));
  return paths;
};

const checkVehicleLiquidFillPath = (params: {
  readonly sink: SinkContext;
  readonly vehicle: WorldSources['vehicles'][number];
  readonly vIdx: number;
  readonly vesselId: string;
  readonly liquid: string;
  readonly directReady: boolean;
  readonly path: VehicleLiquidFillPath;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { sink, vehicle, vIdx, vesselId, liquid, directReady, path } = params;
  if (path.immediate && directReady && vehicle.count >= 1) {
    return { feasible: true, unproven: false };
  }
  return verifyServiceSinkWitness(sink, {
    requiredSkills: {},
    requiredVehicleOutcomes: [vIdx],
    ...(path.requiredPeels.length > 0 ? { requiredVehiclePeels: path.requiredPeels } : {}),
    ...(path.survivingFittings.length > 0 ? { requiredSurvivingVehicleFittings: path.survivingFittings } : {}),
    requiredReceivableVehicleTank: path.requiredReceivableTank,
    requiredParts: [vesselId],
    requiredPartRequirements: [{ item: vesselId, minCondition: Number.MIN_VALUE }],
    neededTransferableLiquids: new Set([liquid]),
  });
};

const hasVesselVehicleConsumer = (params: {
  readonly sink: SinkContext;
  readonly vesselId: string;
  readonly liquid: string;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const { sink, vesselId, liquid } = params;
  if (!sink.index.registry.items.get(vesselId)?.vessel?.pour) {
    return { feasible: false, unproven: false };
  }
  const directReady = directVesselHasTransferableLiquid(sink, vesselId, liquid);
  let anyUnproven = false;
  for (const vIdx of sink.liquidConsumerVehicles.get(liquid) ?? []) {
    const vehicle = sink.world.vehicles[vIdx];
    if (!vehicle) {
      continue;
    }
    for (const path of collectVehicleLiquidFillPaths(sink.index, vehicle, vIdx, liquid)) {
      const res = checkVehicleLiquidFillPath({ sink, vehicle, vIdx, vesselId, liquid, directReady, path });
      if (res.feasible) {
        return { feasible: true, unproven: false };
      }
      anyUnproven = anyUnproven || res.unproven;
    }
  }
  return { feasible: false, unproven: anyUnproven };
};

const hasVesselRecipeConsumer = (
  sink: SinkContext,
  vesselId: string,
  liquid: string,
): { readonly feasible: boolean; readonly unproven: boolean } => {
  const canPour = Boolean(sink.index.registry.items.get(vesselId)?.vessel?.pour);
  const opts: BoundRecipeWitnessOptions = canPour
    ? { requiredCoexistingItem: vesselId, requiredTransferableLiquid: liquid }
    : { requiredCoexistingItem: vesselId };
  let anyUnproven = false;
  for (const recipe of sink.liquidConsumerRecipes.get(liquid) ?? []) {
    const res = verifySinkRecipeWitness(sink, recipe, opts);
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  for (const alt of sink.candidateRecipeAltLiquids.get(liquid) ?? []) {
    const res = verifySinkRecipeWitness(sink, forceRecipeAlternative(alt), opts);
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

const hasJointVesselLiquidWitness = (params: {
  readonly sink: SinkContext;
  readonly vesselId: string;
  readonly liquid: string;
  readonly isFilledCandidate: boolean;
}): { readonly feasible: boolean; readonly unproven: boolean } => {
  const checks = [hasVesselFurnitureConsumer(params), hasVesselLightConsumer(params), hasVesselVehicleConsumer(params)];
  let anyUnproven = false;
  for (const r of checks) {
    if (r.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || r.unproven;
  }
  const rec = hasVesselRecipeConsumer(params.sink, params.vesselId, params.liquid);
  if (rec.feasible) {
    return { feasible: true, unproven: false };
  }
  return { feasible: false, unproven: anyUnproven || rec.unproven };
};

const hasPourableVesselSink = (
  defId: string,
  vessel: NonNullable<ItemDef['vessel']>,
  testedLiquids: ReadonlySet<string>,
  sink: SinkContext,
): { readonly feasible: boolean; readonly unproven: boolean } => {
  if (!vessel.pour) {
    return { feasible: false, unproven: false };
  }
  const pourCandidates =
    vessel.accepts === 'any'
      ? [...new Set<string>([...sink.reachableLiquidsConsumed, ...sink.candidateRecipeAltLiquids.keys()])]
      : vessel.accepts;
  let anyUnproven = false;
  for (const liquid of pourCandidates) {
    if (testedLiquids.has(liquid) || !sink.filledLiquids.has(liquid)) {
      continue;
    }
    const res = hasJointVesselLiquidWitness({ sink, vesselId: defId, liquid, isFilledCandidate: false });
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

/**
 * Vessels require a single compatible branch jointly holding the vessel, the carried liquid (honoring empty
 * start/fixed overrides and pourability transfer limits), and an actual operational consumer of that liquid
 * (generator, liquid light, vehicle engine, or recipe).
 */
const hasVesselSink = (def: ItemDef, vessel: NonNullable<ItemDef['vessel']>, sink: SinkContext): boolean => {
  if (
    !toolCanBeUsableInSink({
      index: sink.index,
      world: sink.world,
      craftableItems: sink.craftableItems,
      executableRecipeIds: sink.executableRecipeIds,
      witnessContext: sink.witnessContext,
      itemId: def.id,
    })
  ) {
    return false;
  }
  const filledCandidates = new Set<string>([
    ...(sink.world.filledVesselLiquids.get(def.id) ?? []),
    ...(sink.repairedFilledVesselLiquids.get(def.id) ?? []),
  ]);
  if (
    vessel.initialContents.kind === 'filled' &&
    vessel.initialContents.volumeMicrolitres > 0 &&
    (sink.craftableItems.has(def.id) || sink.freshlyProducedItems.has(def.id))
  ) {
    filledCandidates.add(vessel.initialContents.liquid);
  }
  const testedLiquids = new Set<string>();
  let anyUnproven = false;
  for (const liquid of filledCandidates) {
    if (!sink.filledLiquids.has(liquid)) {
      continue;
    }
    testedLiquids.add(liquid);
    const res = hasJointVesselLiquidWitness({ sink, vesselId: def.id, liquid, isFilledCandidate: true });
    if (res.feasible) {
      return true;
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  const pourRes = hasPourableVesselSink(def.id, vessel, testedLiquids, sink);
  if (pourRes.feasible) {
    return true;
  }
  if (anyUnproven || pourRes.unproven) {
    sink.unprovenConstructiveItems.add(def.id);
  }
  return false;
};

const directCellCoversStrikeFuel = (sink: SinkContext, cellId: string, strikeFuel: number): boolean => {
  if (
    replenishingCellCoversDrain({
      index: sink.index,
      world: sink.world,
      factoryFullCells: sink.constructiveView.replenishingFactoryFullCells,
      cellId,
      drain: strikeFuel,
    })
  ) {
    return true;
  }
  return (sink.world.directConsumableCellBins.get(cellId) ?? []).some((bin) =>
    cellBinCoversDrain(sink.index.registry, cellId, bin, strikeFuel),
  );
};

const collectCuttableBlocks = (
  registry: Registry,
  world: WorldSources,
  craftableBlocks: ReadonlySet<string>,
  cut: NonNullable<NonNullable<ItemDef['tool']>['cut']>,
): string[] => {
  const blow = { strength: cut.strength, kind: cut.damageKind };
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (blockId: string) => {
    if (seen.has(blockId)) {
      return;
    }
    seen.add(blockId);
    const block = registry.blocks[registry.blockIds.get(blockId) ?? -1];
    if (!block?.solid) {
      return;
    }
    const material = registry.blockMaterials.get(block.material);
    if (material !== undefined && bashBlock({ material, damage: 0 }, blow).outcome !== 'resisted') {
      out.push(blockId);
    }
  };
  for (const blockId of world.placedBlocks) {
    visit(blockId);
  }
  for (const blockId of craftableBlocks) {
    visit(blockId);
  }
  return out;
};

/**
 * Matches runtime `cellCutting.ts`: a `tool.cut` entry is an accessible sink ONLY when a single compatible branch
 * jointly holds the tool, a solid block (`placedBlocks ∪ craftableBlocks`) damaged/broken by `bashBlock`, AND any
 * `consumableSlot` compatible cell covering one whole strike's fuel draw.
 */
const hasCutOperationSink = (def: ItemDef, sink: SinkContext): boolean => {
  const cut = def.tool?.cut;
  if (!cut) {
    return false;
  }
  const { registry } = sink.index;
  const strikeFuel = cutToolStrikeFuel(registry, def);
  const slot = def.consumableSlot;
  if (
    slot &&
    strikeFuel > 0 &&
    !slot.accepts.some(
      (cellId) => sink.reachableItems.has(cellId) && (sink.maxConsumableFill.get(cellId) ?? 0) >= strikeFuel,
    )
  ) {
    return false;
  }
  const cuttableBlocks = collectCuttableBlocks(registry, sink.world, sink.craftableBlocks, cut);
  if (cuttableBlocks.length === 0) {
    return false;
  }
  const hasDirectFuel =
    strikeFuel <= 0 || Boolean(slot?.accepts.some((cellId) => directCellCoversStrikeFuel(sink, cellId, strikeFuel)));
  if (
    isDirectWorldItem(sink.world, def.id) &&
    hasDirectFuel &&
    cuttableBlocks.some((blockId) => sink.world.directPlacedBlocks.has(blockId))
  ) {
    return true;
  }
  const res = verifyServiceSinkWitness(sink, {
    requiredSkills: {},
    requiredCutTool: { itemId: def.id, strikeFuel, cuttableBlocks },
  });
  if (res.feasible) {
    return true;
  }
  if (res.unproven) {
    sink.unprovenConstructiveItems.add(def.id);
  }
  return false;
};

const hasVehiclePartSink = (def: ItemDef, sink: SinkContext): boolean =>
  Boolean(def.vehicle && !partNeedsLiftingGear(sink.index.registry, def.id) && sink.reachableVehicleParts.has(def.id));

const toolMatchesQualityRecord = (
  toolQualities: Readonly<Record<string, number>>,
  required: Readonly<Record<string, number>>,
): boolean => {
  for (const [q, reqLvl] of Object.entries(required)) {
    if (reqLvl > 0 && (toolQualities[q] ?? 0) >= reqLvl) {
      return true;
    }
  }
  return false;
};

const verifyDoorForcingQualityOp = (
  toolId: string,
  op: AccessibleSimpleQualityOp,
  requiredQualities: Readonly<Record<string, number>> | undefined,
  sink: SinkContext,
): { readonly feasible: boolean; readonly unproven: boolean } => {
  if ((op.fuel ?? 0) > 0 && !sink.index.registry.items.get(toolId)?.consumableSlot) {
    return { feasible: false, unproven: false };
  }
  return verifyServiceSinkWitness(sink, {
    requiredSkills: {},
    requiredLockedDoorFurniture: [op.id],
    requiredQualities,
    requiredToolItem: toolId,
    requiredToolFuel: op.fuel,
    allowBrokenRequiredTool: true,
  });
};

const verifySimpleToolQualityOp = (
  toolId: string,
  op: AccessibleSimpleQualityOp,
  sink: SinkContext,
): { readonly feasible: boolean; readonly unproven: boolean } => {
  const requiredQualities = op.isModifier ? op.baseQualities : op.qualities;
  if (op.kind === 'doorLock') {
    return verifyDoorForcingQualityOp(toolId, op, requiredQualities, sink);
  }
  if (op.kind === 'itemRecovery') {
    return verifyServiceSinkWitness(sink, {
      requiredSkills: {},
      requiredParts: [op.id],
      requiredQualities,
      requiredToolItem: toolId,
      ...(op.requireEmptyVessel ? { requiredEmptyVessels: [op.id] } : {}),
    });
  }
  if (op.kind === 'furnTakeApart') {
    return verifyServiceSinkWitness(sink, {
      requiredSkills: {},
      requiredRemovableFurniture: [op.id],
      requiredQualities,
      excludeFurnitureFromServiceQualities: op.id,
      requiredToolItem: toolId,
    });
  }
  if (op.kind === 'boarding') {
    return verifyServiceSinkWitness(sink, {
      requiredSkills: {},
      requiredBoardings: [op.id],
      requiredQualities,
      requiredToolItem: toolId,
    });
  }
  return verifyServiceSinkWitness(sink, {
    requiredSkills: {},
    requiredActorTypes: [op.id],
    requiredQualities,
    requiredToolItem: toolId,
    allowBrokenRequiredTool: true,
  });
};

const verifyToolAgainstRecipesAndHousing = (
  toolId: string,
  toolQuals: Readonly<Record<string, number>>,
  sink: SinkContext,
): { readonly feasible: boolean; readonly unproven: boolean } => {
  let anyUnproven = false;
  for (const recipe of sink.accessibleQualityRecipes) {
    if (!toolMatchesQualityRecord(toolQuals, recipe.qualities)) {
      continue;
    }
    const res = verifySinkRecipeWitness(sink, recipe, { requiredToolItem: toolId });
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  for (const op of sink.candidateHousingOps) {
    if (!toolMatchesQualityRecord(toolQuals, op.qualities)) {
      continue;
    }
    const res = hasJointHousingServiceWitness({
      index: sink.index,
      world: sink.world,
      constructiveView: sink.constructiveView,
      verifyBoundServiceWitness: sink.verifyBoundServiceWitness,
      furnitureId: op.furnitureId,
      requiredParts: op.requiredParts,
      qualities: op.qualities,
      skills: op.skills,
      requiredToolItem: toolId,
    });
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

const verifyToolAgainstSimpleOps = (
  toolId: string,
  toolQuals: Readonly<Record<string, number>>,
  sink: SinkContext,
): { readonly feasible: boolean; readonly unproven: boolean } => {
  let anyUnproven = false;
  for (const op of sink.accessibleSimpleQualityOps) {
    if (!toolMatchesQualityRecord(toolQuals, op.qualities)) {
      continue;
    }
    const res = verifySimpleToolQualityOp(toolId, op, sink);
    if (res.feasible) {
      return { feasible: true, unproven: false };
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  return { feasible: false, unproven: anyUnproven };
};

const hasVerifiedToolQualitySink = (def: ItemDef, sink: SinkContext): boolean => {
  const toolQuals = def.tool?.qualities;
  if (!toolQuals) {
    return false;
  }
  const matchesAnyUsed = Object.entries(toolQuals).some(([q, lvl]) => {
    const minReq = sink.usedToolQualityMinLevel.get(q);
    return minReq !== undefined && lvl >= minReq;
  });
  if (!matchesAnyUsed) {
    return false;
  }
  if (sink.preVerifiedToolSinks.has(def.id) || sink.verifiedVehicleToolSinks.has(def.id)) {
    return true;
  }
  if (sink.unprovenVehicleToolSinks.has(def.id)) {
    sink.unprovenVehicleParts.add(def.id);
    return false;
  }
  if (sink.preUnprovenToolSinks.has(def.id)) {
    sink.unprovenConstructiveItems.add(def.id);
  }
  return false;
};

const hasVerifiedRecipeAltItemSink = (itemId: string, sink: SinkContext): boolean => {
  const candidates = sink.candidateRecipeAltItems.get(itemId);
  if (!candidates || candidates.length === 0) {
    return false;
  }
  let anyUnproven = false;
  for (const alt of candidates) {
    const res = verifySinkRecipeWitness(sink, forceRecipeAlternative(alt));
    if (res.feasible) {
      return true;
    }
    anyUnproven = anyUnproven || res.unproven;
  }
  if (anyUnproven) {
    sink.unprovenConstructiveItems.add(itemId);
  }
  return false;
};

const hasToolVesselOrPartSink = (def: ItemDef, sink: SinkContext): boolean => {
  if (hasConsumableDeviceSink(def, sink)) {
    return true;
  }
  if (def.vessel && hasVesselSink(def, def.vessel, sink)) {
    return true;
  }
  if (def.tool && (hasCutOperationSink(def, sink) || hasVerifiedToolQualitySink(def, sink))) {
    return true;
  }
  return sink.accessibleHousingParts.has(def.id) || hasVehiclePartSink(def, sink);
};

const hasAccessibleRecoverySink = (def: ItemDef, sink: SinkContext): boolean =>
  sink.accessibleRecoveryItems.has(def.id);

const hasCompatibleSink = (def: ItemDef, sink: SinkContext): boolean => {
  if (isDirectlyUsableItem(def) || sink.recipeInputItems.has(def.id) || hasAccessibleRecoverySink(def, sink)) {
    return true;
  }
  if (def.book?.recipes.some((id) => sink.executableRecipeIds.has(id))) {
    return true;
  }
  if (hasKeySink(def, sink) || hasCableSink(def, sink)) {
    return true;
  }
  return (
    hasWeaponOrAttachmentSink(def, sink) ||
    hasToolVesselOrPartSink(def, sink) ||
    hasVerifiedRecipeAltItemSink(def.id, sink)
  );
};

const collectPassiveSpentCases = (index: StaticReachabilityIndex, reachable: ReadonlySet<string>): Set<string> => {
  const passive = new Set<string>();
  for (const [calibre, firearms] of index.firearmsByCalibre) {
    if (firearms.some((gun) => reachable.has(gun))) {
      passive.add(spentCaseId(calibre));
    }
  }
  return passive;
};

const collectPassiveEmissions = (
  registry: Registry,
  world: WorldSources,
  reachable: ReadonlySet<string>,
): Set<string> => {
  const passive = new Set<string>();
  for (const itemId of reachable) {
    const empty = registry.items.get(itemId)?.serving?.empty;
    if (empty !== undefined) {
      passive.add(empty);
    }
  }
  for (const blockId of world.placedBlocks) {
    const block = registry.blocks[registry.blockIds.get(blockId) ?? -1];
    const mat = block?.material ? registry.blockMaterials.get(block.material) : undefined;
    for (const row of mat?.rubble ?? []) {
      passive.add(row.item);
    }
  }
  return passive;
};

const resolveExecutableRecipeIdsForSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipes: readonly RecipeDef[];
  readonly toolReachable: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly explicitExecutable?: ReadonlySet<string> | undefined;
}): ReadonlySet<string> => {
  const { index, world, recipes, toolReachable, craftableEntities, craftableBlocks, explicitExecutable } = params;
  if (explicitExecutable) {
    return explicitExecutable;
  }
  return new Set(
    recipes
      .filter(
        (recipe) =>
          !isRepairRecipe(recipe) ||
          repairExecutabilityIssue({
            index,
            world,
            state: { items: toolReachable, craftableEntities, craftableBlocks },
            replenishingItems: world.replenishingItems,
            replenishingFactoryFullCells: new Set(),
            recipe,
          }) === undefined,
      )
      .map(({ id }) => id),
  );
};

const isUnrolledPassiveItem = (
  itemId: string,
  passiveEmissions: ReadonlySet<string>,
  world: WorldSources,
  craftableItems: ReadonlySet<string>,
): boolean =>
  passiveEmissions.has(itemId) && !world.rolled.has(itemId) && !world.placed.has(itemId) && !craftableItems.has(itemId);

const hasUnprovenVehicleMountSink = (def: ItemDef, sink: SinkContext): boolean => {
  if (sink.unprovenVehicleParts.has(def.id)) {
    return true;
  }
  if (!def.tool) {
    return false;
  }
  return Object.entries(def.tool.qualities).some(([q, lvl]) => {
    const minReq = sink.unprovenVehicleQualityMinLevel.get(q);
    return minReq !== undefined && lvl >= minReq;
  });
};

const hasUnprovenHousingSink = (def: ItemDef, sink: SinkContext): boolean => {
  if (sink.unprovenHousingParts.has(def.id)) {
    return true;
  }
  if (!def.tool) {
    return false;
  }
  return Object.entries(def.tool.qualities).some(([q, lvl]) => {
    const minReq = sink.unprovenHousingQualityMinLevel.get(q);
    return minReq !== undefined && lvl >= minReq;
  });
};

const collectOrphanSourceDiagnostics = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly candidates: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly passiveSpentCases: ReadonlySet<string>;
  readonly passiveEmissions: ReadonlySet<string>;
  readonly sink: SinkContext;
}): CapabilityDiagnostic[] => {
  const { registry, world, candidates, craftableItems, passiveSpentCases, passiveEmissions, sink } = params;
  const issues: CapabilityDiagnostic[] = [];
  for (const itemId of [...candidates].sort(compareCodeUnits)) {
    const def = registry.items.get(itemId);
    if (!def || def.workInProgress || passiveSpentCases.has(itemId)) {
      continue;
    }
    if (isUnrolledPassiveItem(itemId, passiveEmissions, world, craftableItems) || hasCompatibleSink(def, sink)) {
      continue;
    }
    if (hasUnprovenVehicleMountSink(def, sink)) {
      issues.push({
        code: 'unproven-vehicle-mount',
        path: `items:${itemId}`,
        message: `vehicle mount support enumeration or witness cap reached before proving sink for "${itemId}"`,
      });
      continue;
    }
    if (hasUnprovenHousingSink(def, sink) || sink.unprovenConstructiveItems.has(itemId)) {
      issues.push({
        code: 'unproven-constructive-bound',
        path: `items:${itemId}`,
        message: `constructive realizable-copy search cap reached before proving sink for "${itemId}"`,
      });
      continue;
    }
    issues.push({
      code: 'orphan-source',
      path: `items:${itemId}`,
      message: `reachable item "${itemId}" has no compatible sink in this world`,
    });
  }
  return issues;
};

interface SourceSinkLintInput {
  readonly world: WorldSources;
  readonly toolReachable: ReadonlySet<string>;
  readonly filledLiquids?: ReadonlySet<string> | undefined;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks?: ReadonlySet<string> | undefined;
  readonly craftableItems?: ReadonlySet<string> | undefined;
  readonly multiCopyItems?: ReadonlySet<string> | undefined;
  readonly multiCopyEntities?: ReadonlySet<string> | undefined;
  readonly maxConsumableFill?: ReadonlyMap<string, number> | undefined;
  readonly operationalMachines?: ReadonlySet<string> | undefined;
  readonly power?: PowerEvaluation | undefined;
  readonly executableRecipes?: ReadonlySet<string> | undefined;
  readonly skills?: ReadonlyMap<string, number> | undefined;
  readonly witnessContext: ReachabilityWitnessContext;
}

const recoveryQualitiesMetInTrackers = (
  handheldTopTwo: ReadonlyMap<string, TopTwoTracker>,
  workstationTopTwo: ReadonlyMap<string, TopTwoTracker>,
  qualities: Readonly<Record<string, number>> | undefined,
  exclude?: { readonly item?: string; readonly furniture?: string },
): boolean => {
  if (!qualities) {
    return true;
  }
  for (const [quality, level] of Object.entries(qualities)) {
    const hand = topTwoExcluding(handheldTopTwo, quality, exclude?.item);
    const station = topTwoExcluding(workstationTopTwo, quality, exclude?.furniture);
    if (Math.max(hand, station) < level) {
      return false;
    }
  }
  return true;
};

const reconstructBoundWitnessHooks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly result: SourceSinkLintInput;
  readonly executableRecipeIds: ReadonlySet<string>;
}): BoundWitnessHooks => {
  const { index, result, executableRecipeIds } = params;
  const ctx = result.witnessContext;
  const filledLiquids = result.filledLiquids ?? result.world.filledLiquids;
  const craftableBlocks = result.craftableBlocks ?? new Set<string>();
  const craftableItems = result.craftableItems ?? new Set<string>();
  const maxConsumableFill = result.maxConsumableFill ?? result.world.maxConsumableFill;
  const power = result.power ?? synthesizeStandalonePower(result.operationalMachines ?? new Set<string>());
  const skills = new Map(result.skills ?? []);
  const replenishing = {
    items: new Set(ctx.replenishingItems),
    pristineItems: new Set(ctx.replenishingPristineItems),
    emptyVessels: new Set(ctx.replenishingEmptyVessels ?? result.world.replenishingEmptyVessels),
    serviceableEmptyVessels: new Set(
      ctx.replenishingServiceableEmptyVessels ?? result.world.replenishingServiceableEmptyVessels,
    ),
    craftedSealedFilledVessels: new Set(ctx.replenishingCraftedSealedFilledVessels ?? []),
    factoryFullCells: new Set(ctx.replenishingFactoryFullCells),
    liquids: new Set(ctx.replenishingLiquids),
    pourableLiquids: new Set(ctx.replenishingPourableLiquids ?? result.world.replenishingPourableLiquids),
  };
  const jointState: JointWitnessState = {
    items: result.toolReachable,
    witnessedItems: ctx.witnessedItems,
    filledLiquids,
    craftableEntities: result.craftableEntities,
    craftableBlocks,
    craftableItems,
    pristineItems: ctx.pristineItems,
    maxHousingItemCondition: ctx.maxHousingItemCondition,
    executableRecipes: executableRecipeIds,
    skills,
    repeatableFloor: ctx.repeatableFloor,
    nonSkillKnowledge: ctx.nonSkillKnowledge,
    unconditionalNonSkillKnowledge: ctx.unconditionalNonSkillKnowledge,
    allowBooks: ctx.allowBooks,
    replenishing,
    power,
  };
  let cachedExecRecipes: readonly RecipeDef[] | undefined;
  const getExecutableRecipes = (): readonly RecipeDef[] => {
    if (!cachedExecRecipes) {
      const list: RecipeDef[] = [];
      for (const rId of executableRecipeIds) {
        const r = index.registry.recipes.get(rId);
        if (r) {
          list.push(r);
        }
      }
      cachedExecRecipes = list;
    }
    return cachedExecRecipes;
  };
  const multiCopyItems = result.multiCopyItems ?? new Set<string>();
  const skillView: SkillClosureView = {
    items: result.toolReachable,
    filledLiquids,
    cartridges: ctx.cartridges,
    craftableEntities: result.craftableEntities,
    craftableBlocks,
    housingDamagedItems: ctx.housingDamagedItems,
    nonSkillKnowledge: ctx.nonSkillKnowledge,
    unconditionalNonSkillKnowledge: ctx.unconditionalNonSkillKnowledge,
    allowBooks: ctx.allowBooks,
    skills,
    unpoweredWorkstations: ctx.unpoweredWorkstations,
    workstationBonuses: ctx.workstationBonuses,
    maxConsumableFill,
    power,
    recoveryQualitiesMet: (qualities, exclude) =>
      recoveryQualitiesMetInTrackers(ctx.handheldTopTwo, ctx.workstationTopTwo, qualities, exclude),
    handheldLevelForModifier: (quality, excludeItem) => topTwoExcluding(ctx.handheldTopTwo, quality, excludeItem),
    hasFillableVesselFor: (liquid) => hasFillableVesselForLiquid(index, result.toolReachable, liquid),
    hasMultipleCopies: (itemId) => multiCopyItems.has(itemId),
  };
  let lazyEngine: SkillProgressionEngine | undefined;
  const getSkillEngine = (): SkillProgressionEngine => {
    if (!lazyEngine) {
      const engine = new SkillProgressionEngine(index, result.world, ctx.startingSkills);
      const advanceView: SkillClosureView = { ...skillView, skills: new Map(ctx.startingSkills) };
      const execRecipes = getExecutableRecipes();
      while (engine.advance(advanceView, execRecipes, replenishing)) {
        // Reconstruct cached floor and role training winners to fixed point.
      }
      lazyEngine = engine;
    }
    return lazyEngine;
  };
  const jointRefs: JointWitnessRefs = {
    index,
    world: result.world,
    state: jointState,
    powerSegments: buildPowerPhaseSegments(index.registry.dayCycle),
    getExecutableRecipes,
  };
  return {
    verifyBoundRecipeWitness: (recipe, options) =>
      verifyRecipeJointWitness({ refs: jointRefs, recipe, getSkillEngine, skillView, options }),
    verifyBoundServiceWitness: (query) =>
      verifyServiceJointWitness({ refs: jointRefs, getSkillEngine, skillView, query }),
  };
};

/**
 * Verifies that every reachable/spawnable non-passive item has at least one operationally accessible compatible sink
 * (executable recipe input, accessible recovery, usable capability, matching lock/firearm/device/accessible housing/
 * serviceable vehicle host/sufficient-level quality from an accessible operation/reachable consumed liquid).
 */
export const checkSourceSinkLints = (
  registry: Registry,
  result: SourceSinkLintInput,
  options: {
    readonly index?: StaticReachabilityIndex | undefined;
    readonly recipes?: ReadonlySet<string> | undefined;
    readonly items?: ReadonlySet<string> | undefined;
    readonly stats?: { addonClearanceVisits: number } | undefined;
  } = {},
): CapabilityDiagnostic[] => {
  const index = options.index ?? buildStaticIndex(registry);
  const recipes = selectRecipes(registry, options.recipes);
  const craftableItems = result.craftableItems ?? new Set<string>();
  const craftableBlocks = result.craftableBlocks ?? new Set<string>();
  const executableRecipeIds = resolveExecutableRecipeIdsForSinks({
    index,
    world: result.world,
    recipes,
    toolReachable: result.toolReachable,
    craftableEntities: result.craftableEntities,
    craftableBlocks,
    explicitExecutable: result.executableRecipes,
  });
  let hooks = boundWitnessHooks.get(result);
  if (!hooks) {
    if (!result.witnessContext) {
      throw new Error('checkSourceSinkLints requires witnessContext from checkReachability');
    }
    hooks = reconstructBoundWitnessHooks({ index, result, executableRecipeIds });
    boundWitnessHooks.set(result, hooks);
  }
  const sink = buildSinkContext({
    index,
    world: result.world,
    reachableItems: result.toolReachable,
    filledLiquids: result.filledLiquids ?? result.world.filledLiquids,
    craftableEntities: result.craftableEntities,
    craftableBlocks,
    craftableItems,
    maxConsumableFill: result.maxConsumableFill ?? result.world.maxConsumableFill,
    operationalMachines: result.operationalMachines ?? new Set<string>(),
    power: result.power,
    executableRecipeIds,
    skills: result.skills ?? new Map<string, number>(),
    recipes,
    witnessContext: result.witnessContext,
    multiCopyItems: result.multiCopyItems,
    multiCopyEntities: result.multiCopyEntities,
    verifyBoundRecipeWitness: hooks.verifyBoundRecipeWitness,
    verifyBoundServiceWitness: hooks.verifyBoundServiceWitness,
    addonClearanceStats: options.stats,
  });
  return collectOrphanSourceDiagnostics({
    registry,
    world: result.world,
    candidates: options.items ?? result.toolReachable,
    craftableItems,
    passiveSpentCases: collectPassiveSpentCases(index, result.toolReachable),
    passiveEmissions: collectPassiveEmissions(registry, result.world, result.toolReachable),
    sink,
  });
};
