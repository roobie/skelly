// Constructive realizable-copy, power-bundle, and recipe-admission witness solver:
// computes bounded realizable allocations (reporting `unproven` if `MAX_CONSTRUCTIVE_STATES`,
// `MAX_BUNDLE_LIQUID_FRONTIER`, `RECIPE_COMBINATION_CAP`, or pooled `MAX_WITNESS_BINDINGS` is hit
// before proving feasibility/optimality) sharing finite stock, distinct physical consumable cell
// bins per simultaneously powered tool with integer microjoule rounding (`consumable.ts`,
// `drawConsumable`), physical generator fuel and battery energy across distinct pooled bindings
// (debiting workstation and quality providers once per job while retaining and seeding alternative
// and duration-incomparable faster stations for both target and intermediate recipes even when
// individually active), tank liquids (reconstructing replenishing liquids across bundle cache hits
// and scheduling pre-bundle liquid production before contested construction), minimum-condition
// service replacement parts with inline item repairs (accepting ready conditional zero-resource
// quality machines, discovering workstation quality providers for service repairs and take-apart
// blockers, and revalidating earlier paid workstations, cables, reserved cell bins and quality
// providers after service repairs regardless of declaration order), required power-source housing
// slots independently of extraction cones, housing slot exclusivity, extracted-part condition bins
// and `failure.among` conservation, recursive vehicle blocker peels, cover-gated cargo/liquids,
// recovered vehicle battery charge, atomic embedded-liquid donors, per-witness surviving-furniture,
// post-repair cable availability and choice provenance, branch-local conditional zero-input crafting,
// multi-draw placement choice groups with per-variant caps and conditional-removal provenance,
// mutually exclusive loot rolls, and repair wear provenance.

import type { DamageKind } from './body.ts';
import { claimed } from './capabilities.ts';
import { skillEffectLevel } from './character.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import {
  batteryCapacityMicrojoules,
  batteryMicrojoulesCovers,
  drawBatteryMicrojoules,
  drawBatteryMicrojoulesSteps,
  quantizeBatteryFillShare,
  quantizeBatteryMicrojoules,
} from './consumable.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import { disassemblyLiquidOutputs, disassemblyOutputs, pieceDisassemblyOutputs } from './disassembly.ts';
import { damageAtCondition } from './items.ts';
import { isMachine } from './machineWork.ts';
import {
  type ConditionSupport,
  cachedVehicleFittingPlan,
  choicesCompatible,
  conditionSupportContainedIn,
  conditionSupportEquals,
  type ExclusiveTag,
  formatConditionSupportTag,
  igniterCyclesPerCopy,
  normalizeConditionSupport,
  readActorSummary,
  repairedConditionSupportBounds,
  type StaticReachabilityIndex,
  spentCaseId,
  tankHasAnyMountedFiller,
  tankHasImmediateMountedFiller,
  type VehicleCoverGatedUnlocks,
  type VehicleFittingPlan,
  vehicleCoverGatedUnlocks,
} from './reachabilityIndex.ts';
import {
  buildPowerPhaseSegments,
  chargerAddedChargeUnits,
  chargerAddedMicrojoules,
  conditionMeetsMinimum,
  type GeneratorHousingRepairPlan,
  groupPartRequirements,
  type PowerEvaluation,
  type PowerGridWitness,
  type PowerPhaseSegment,
  type PowerWitnessRunResult,
  type PowerWitnessServiceNode,
  recipeWorkDurationSeconds,
  resolveGeneratorHousingBurnSpec,
  type ServicePartRequirement,
  serializeConditionalRemovalsTopology,
  serializePartRequirements,
  simulatePowerWitnessAlternativesForDuration,
  simulatePowerWitnessForDuration,
} from './reachabilityPower.ts';
import {
  bestValidBlowDamage,
  conditionStepWearValid,
  cutToolStrikeFuel,
  isRepairRecipe,
  type ResidualWorldPoolSnapshot,
  safeRepairCeiling,
  wearableConditionAfterActor,
} from './reachabilitySkills.ts';
import {
  applyEmbeddedDonorTransitionPlan,
  type BrokenFilledVesselEntry,
  type ConcreteOverflowAllocation,
  type ConcreteOverflowHolder,
  type ConditionalBlockerNode,
  type ConsumableCellBin,
  cellBinChargeAtMost,
  cloneOpenedVehicleTankState,
  collectSinglePourableVesselReceipts,
  compareCellBinCharge,
  computeVesselClampedLiquidBranches,
  directUsableToolCount,
  type EmbeddedDonorFillTransition,
  type EmbeddedDonorVesselFill,
  type ExtraLiquidHolder,
  findConcreteLiquidOverflowAssignments,
  findVehicleFittingInPlan,
  fittingTouchedByCover,
  hasUnoccupiedPourableVesselForLiquid,
  isFittingBlockedBy,
  isTankOwnerPhysicallyCompatible,
  itemCanBeBrokenInWorld,
  type LootRollBudget,
  type LootRollOption,
  MAX_DONOR_PROFILE_BRANCHES,
  maxAccessibleTankCopiesForOwner,
  type OpenedVehicleTankState,
  type PlacementChoiceGroup,
  type PlacementVariantDelta,
  planEmbeddedDonorProfileTransitions,
  type SealedFilledVesselEntry,
  serializeOpenedVehicleTankState,
  unconsumedVesselCapacityCoversLiquids,
  usableToolCopiesAfterParts,
  usableToolCopyCount,
  type WorldSources,
} from './reachabilityWorld.ts';
import { RECIPE_COMBINATION_CAP } from './schema/recipes.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';

const MAX_TOOL_QUALITY_LEVEL = 5;
const MAX_FINITE_COPIES = 1_000_000;
const MAX_LIQUID_MICROLITRES = 1_000_000_000_000;
const MAX_CONSTRUCTIVE_STATES = 1024;
const MAX_BUNDLE_LIQUID_FRONTIER = 64;
const MAX_AMMO_WEAR_ALLOCATIONS = 32;
const RECIPE_COMBO_LIMIT = Number(RECIPE_COMBINATION_CAP);
const EPSILON = 1e-9;
const DUAL_TOL = 1e-6;

const ITEM_PFX = 'i:';
const LIQ_PFX = 'l:';
const FURN_REM_PFX = 'fr:';
const FURN_FIX_PFX = 'ff:';
const FURN_ESS_PFX = 'fe:';
const PROD_FURN_PFX = 'pf:';
const BLOCK_PFX = 'b:';
const BOARD_PFX = 'bd:';
const LOCK_PFX = 'dl:';
const LOCKFURN_PFX = 'ldf:';
const LOCKKEYED_PFX = 'lkd:';
const UKDOOR_PFX = 'ukd:';
const BLK_PFX = 'blk:';
const SLOT_PFX = 'hs:';
const HOUSING_FAIL_PFX = 'hf:';
const HOUSING_INTACT_PFX = 'hi:';
const VEH_PFX = 'vf:';
const VEH_PEEL_PFX = 'vp:';
const VEH_OUTCOME_PFX = 'vo:';
const STAGE_PFX = 'st:';
const REP_ITEM_PFX = 'ri:';
const ACTOR_PFX = 'a:';
const DRAIN_LIQ_PFX = 'dlq:';

const canonNum = (n: number): number => (Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : n);
const isNonBodyDoor = (def: FurnitureDef): boolean => Boolean(def.door && !(def.shape && def.container));

const addBounded = (a: number, b: number, cap = MAX_FINITE_COPIES): number => {
  if (a === Number.POSITIVE_INFINITY || b === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.min(cap, a + b);
};

const scaleAmount = (amount: number, count: number, cap = MAX_FINITE_COPIES): number => {
  if (amount <= 0 || count <= 0) {
    return 0;
  }
  if (amount === Number.POSITIVE_INFINITY || count === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.min(cap, amount * count);
};

const capForKey = (key: string): number => (key.startsWith(LIQ_PFX) ? MAX_LIQUID_MICROLITRES : MAX_FINITE_COPIES);

export interface ConstructiveClosureView {
  readonly items: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks?: ReadonlySet<string> | undefined;
  readonly executableRecipes: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly replenishingItems: ReadonlySet<string>;
  readonly replenishingPristineItems: ReadonlySet<string>;
  readonly replenishingEmptyVessels?: ReadonlySet<string> | undefined;
  readonly replenishingServiceableEmptyVessels?: ReadonlySet<string> | undefined;
  readonly replenishingCraftedSealedFilledVessels?: ReadonlySet<string> | undefined;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly replenishingLiquids: ReadonlySet<string>;
  readonly replenishingPourableLiquids?: ReadonlySet<string> | undefined;
  readonly power: PowerEvaluation;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
  readonly unconditionalKnowledge?: ReadonlySet<string> | undefined;
  readonly allowBooks?: boolean | undefined;
}

export interface ConstructiveQuery {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly directOnly: boolean;
  readonly itemWeights?: ReadonlyMap<string, number> | undefined;
  readonly liquidWeights?: ReadonlyMap<string, number> | undefined;
  readonly entityWeights?: ReadonlyMap<string, number> | undefined;
  /** When true, `liquidWeights` measures transferable (pourable or pourable-accessible tank) liquid volume only. */
  readonly transferableLiquidsOnly?: boolean | undefined;
  readonly goal: number;
  /** When true and `goal` is finite, proving the maximum is strictly below `goal` ends the search cleanly. */
  readonly stopBelowGoal?: boolean | undefined;
}

export interface ConstructiveResult {
  readonly value: number;
  readonly unproven: boolean;
}

interface PreliminaryServiceStage {
  readonly requiredParts: readonly string[];
  readonly requiredQualities: Readonly<Record<string, number>>;
  readonly requiredPeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly requiredToolItem?: string | undefined;
}

export interface RequiredCutToolTarget {
  readonly itemId: string;
  readonly strikeFuel: number;
  readonly cuttableBlocks: readonly string[];
}

export interface ConstructiveBundleQuery {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly requiredCraftedEntities: readonly string[];
  readonly cablesNeeded: number;
  readonly lockedChoices: readonly ExclusiveTag[];
  readonly neededLiquids: ReadonlySet<string>;
  /** Liquids that must have strictly positive stock in the final satisfied bundle state. */
  readonly requiredLiquids?: ReadonlySet<string> | undefined;
  /** Liquids that must have strictly positive transferable (pourable or pourable-accessible tank) volume in the final state. */
  readonly neededTransferableLiquids?: ReadonlySet<string> | undefined;
  /** Broken filled vessel `(itemId, liquid)` that must be unlocked by an executable repair in the same witness state. */
  readonly requiredRepairedBrokenVessel?: { readonly itemId: string; readonly liquid: string } | undefined;
  /** Embedded liquid `(itemId, liquid)` that must be recovered into a physical receiver in the same witness state. */
  readonly requiredEmbeddedLiquidRecovery?: { readonly itemId: string; readonly liquid: string } | undefined;
  readonly requiredServiceParts?: readonly string[] | undefined;
  readonly requiredServicePartRequirements?: readonly ServicePartRequirement[] | undefined;
  readonly requiredServiceQualities?: Readonly<Record<string, number>> | undefined;
  readonly excludeFurnitureFromServiceQualities?: string | undefined;
  readonly requiredToolItem?: string | undefined;
  readonly requiredToolFuel?: number | undefined;
  readonly allowBrokenRequiredTool?: boolean | undefined;
  readonly preliminaryServiceStages?: readonly PreliminaryServiceStage[] | undefined;
  readonly requiredSurvivingFurniture?: readonly string[] | undefined;
  /** Housing/furniture ids that must physically remain standing (placed or crafted, without requiring intact power slots). */
  readonly requiredPresentFurniture?: readonly string[] | undefined;
  /** Furniture ids that must have at least one removable (non-blocked, non-essential) standing copy. */
  readonly requiredRemovableFurniture?: readonly string[] | undefined;
  readonly requiredVehicleOutcomes?: readonly number[] | undefined;
  readonly requiredVehiclePeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  /** Peels that specifically remove fittings from the surviving target copy of each `vIdx`; defaults to `requiredVehiclePeels`. */
  readonly requiredTargetVehiclePeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly requiredSurvivingVehicleOutcomes?: readonly number[] | undefined;
  readonly requiredSurvivingVehicleFittings?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly requiredActorTypes?: readonly string[] | undefined;
  readonly requiredBoardings?: readonly string[] | undefined;
  readonly requiredDoorLocks?: readonly string[] | undefined;
  readonly requiredLockedDoorFurniture?: readonly string[] | undefined;
  readonly requiredUnlockedKeyedDoors?: readonly string[] | undefined;
  /** Vessel item ids that must each have a legally spendable empty copy in the satisfied witness state. */
  readonly requiredEmptyVessels?: readonly string[] | undefined;
  /** Mounted vehicle tank `(vIdx, fitId)` that must be accessible and able to receive `liquid` in the witness state. */
  readonly requiredReceivableVehicleTank?:
    | { readonly vIdx: number; readonly fitId: string; readonly liquid: string }
    | undefined;
  readonly requiredCutTool?: RequiredCutToolTarget | undefined;
  readonly requiredIgniterCycles?:
    | { readonly cycles: number; readonly excludeOneOfItem?: string | undefined; readonly itemId?: string | undefined }
    | undefined;
  readonly initialPoolOverride?: ResidualWorldPoolSnapshot | undefined;
}

export interface ConstructiveBundleWitnessSummary {
  readonly availableCables: number;
  readonly survivingFurniture: ReadonlyMap<string, number> | undefined;
}

export interface ConstructiveBundleResult {
  readonly feasible: boolean;
  readonly unproven: boolean;
  readonly liquidMaps: readonly ReadonlyMap<string, number>[];
  readonly destructibleFurnitureInCone?: ReadonlySet<string> | undefined;
  readonly frontierWitnesses?: readonly (readonly ConstructiveBundleWitnessSummary[])[] | undefined;
  readonly coneTrainingRoles?: ReadonlySet<string> | undefined;
}

export interface ConstructiveRecipeWitnessQuery {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly recipe: RecipeDef;
  readonly segments?: readonly PowerPhaseSegment[] | undefined;
  readonly requiredWorkstationFurnitureId?: string | undefined;
  readonly requiredToolItem?: string | undefined;
  readonly requiredAnyBook?: readonly string[] | undefined;
  /** Allow earlier executions of `recipe.id` (with its full original alternatives) as helper ops in the cone. */
  readonly allowSelfHelper?: boolean | undefined;
  /** Item id that must coexist with the terminal execution (not spent beforehand or by station service repair). */
  readonly requiredCoexistingItem?: string | undefined;
  /** Liquid that must remain strictly positive in transferable (pourable or pourable-accessible tank) form. */
  readonly requiredTransferableLiquid?: string | undefined;
  readonly initialPoolOverride?: ResidualWorldPoolSnapshot | undefined;
}

export interface ConstructiveRecipeWitnessResult {
  readonly feasible: boolean;
  readonly unproven: boolean;
  readonly coneTrainingRoles?: ReadonlySet<string> | undefined;
}

interface ResourceAmount {
  readonly key: string;
  readonly amount: number;
}

interface EmbeddedDonorState {
  readonly item: string;
  remainingCount: number;
  readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly burnShare: number;
  readonly vesselFill?: EmbeddedDonorVesselFill | undefined;
}

interface BrokenFilledVesselState {
  readonly item: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  remainingCount: number;
}

interface DamagedItemBin {
  count: number;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly minRepairCondition?: number | undefined;
}

interface DamagedTargetBin {
  count: number;
  readonly damage: number;
  readonly durability: number;
}

type OpKind =
  | { readonly tag: 'recipe'; readonly recipe: RecipeDef }
  | { readonly tag: 'unpack'; readonly itemId: string }
  | { readonly tag: 'salvage'; readonly itemId: string }
  | { readonly tag: 'disassembly'; readonly itemId: string; readonly def: ItemDef }
  | { readonly tag: 'furnRuin'; readonly furnId: string }
  | { readonly tag: 'furnTakeApart'; readonly furnId: string; readonly def: FurnitureDef }
  | {
      readonly tag: 'housingSlot';
      readonly furnId: string;
      readonly slotId: string;
      readonly conditionRange: readonly [number, number];
      readonly conditionMaxInclusive: boolean;
    }
  | {
      readonly tag: 'itemRepair';
      readonly recipe: RecipeDef;
      readonly itemId: string;
      readonly ceiling: number;
      readonly gain: number;
    }
  | {
      readonly tag: 'boardingTakeApart';
      readonly boardingId: string;
      readonly work: NonNullable<NonNullable<ReturnType<Registry['boardings']['get']>>['takeApart']>;
    }
  | {
      readonly tag: 'vehiclePeel';
      readonly vIdx: number;
      readonly fitId: string;
      readonly fitPart: string;
      readonly blockers: readonly string[];
      readonly chargeShare: number;
      readonly chargeMicrojoules?: number | undefined;
      readonly conditionMin: number;
      readonly conditionMax: number;
      readonly conditionMaxInclusive: boolean;
      readonly conditionSupport?: ConditionSupport | undefined;
      readonly fitLiquid?: { readonly liquid: string; readonly volumeMicrolitres: number } | undefined;
      readonly coverUnlocks?: VehicleCoverGatedUnlocks | undefined;
    }
  | { readonly tag: 'firearmShot'; readonly calibre: string }
  | {
      readonly tag: 'lockDoor';
      readonly furnId: string;
      readonly ukDoor: string;
      readonly keyId: string;
    }
  | {
      readonly tag: 'removeBlocker';
      readonly blockerIdx: number;
      readonly blocker: ConditionalBlockerNode;
      readonly work: NonNullable<NonNullable<FurnitureDef['takeApart']>['yield']>;
    }
  | {
      readonly tag: 'repairGenHousing';
      readonly furnId: string;
      readonly plan: GeneratorHousingRepairPlan;
      readonly liquid: string;
    }
  | {
      readonly tag: 'serviceStage';
      readonly stageIdx: number;
      readonly requiredPeels?: readonly string[] | undefined;
      readonly requiredToolItem?: string | undefined;
    };

interface ConstructiveOp {
  readonly id: string;
  readonly kind: OpKind;
  readonly inputs: readonly ResourceAmount[];
  /** Static outputs (or upper-bound outputs when tool modifiers apply dynamically). */
  readonly outputs: readonly ResourceAmount[];
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly workstation: string | undefined;
  readonly dynamicToolModifiers: boolean;
}

interface ConeData {
  readonly targetWeights: Map<string, number>;
  readonly producedTargetEntities: Set<string>;
  readonly coneItems: Set<string>;
  readonly coneEntities: Set<string>;
  readonly coneLiquids: Set<string>;
  readonly coneFurniture: Set<string>;
  readonly housingFurniture: Set<string>;
  readonly coneBoardings: Set<string>;
  readonly coneDoorLocks: Set<string>;
  readonly coneLockedDoorFurniture: Set<string>;
  readonly coneLockedKeyedDoors: Set<string>;
  readonly coneUnlockedKeyedDoors: Set<string>;
  readonly coneConditionalIndices: Set<number>;
  readonly coneBlockerIndices: Set<number>;
  readonly coneSolidVesselItems: Set<string>;
  readonly coneBlocks: Set<string>;
  readonly coneVehicleKeys: Set<string>;
  readonly coneVehicleSpecs: Set<string>;
  readonly coneVehicleOutcomes: Set<number>;
  readonly coneVehiclePeels: Set<string>;
  readonly coneConsumables: Set<string>;
  readonly coneMachines: Set<string>;
  readonly conePowerGenIds: Set<string>;
  readonly conePowerBatIds: Set<string>;
  readonly coneActorDamageIds: Set<string>;
  readonly coneRepairBlowItems: Set<string>;
  readonly coneDamagedItems: Set<string>;
  readonly serviceConditionItems: Set<string>;
  readonly coneDamagedFurniture: Set<string>;
  readonly coneDamagedBlocks: Set<string>;
  readonly trackedChoiceGroups: Set<string>;
  readonly embeddedDonorItems: Set<string>;
  readonly conditionalBookRecipes: Map<string, readonly string[]>;
  readonly ops: ConstructiveOp[];
  truncatedCombinations: boolean;
}

interface ProjectedVariant {
  readonly variantIdx: number;
  readonly variant: PlacementVariantDelta;
  readonly cap: number;
}

interface ConeBudgetRef {
  readonly budget: LootRollBudget;
  readonly options: readonly LootRollOption[];
}

interface ConeGroupRef {
  readonly group: PlacementChoiceGroup;
  readonly variants: readonly ProjectedVariant[];
}

interface VehicleTankOverflowState {
  readonly tankKey: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  remainingCount: number;
}

interface SearchState {
  readonly stock: Map<string, number>;
  /** Strictly finite serviceable loose pourable liquid volumes occupying finite pourable vessels. */
  readonly pourableLiquids: Map<string, number>;
  /** Liquids with unbounded replenishing loose pourable supply (separate from finite vessel occupancy). */
  readonly infinitePourableLiquids: Set<string>;
  readonly vehicleTankLiquids: Map<string, number>;
  readonly vehicleTankOverflow: VehicleTankOverflowState[];
  readonly openedVehicleTanks: Map<string, OpenedVehicleTankState>;
  readonly sealedFilledVessels: BrokenFilledVesselState[];
  readonly freedSealedEmpty: Map<string, number>;
  readonly extraEmptyVessels: Map<string, number>;
  readonly extraServiceableEmptyVessels: Map<string, number>;
  readonly drainedReplenishingLiquid: Map<string, number>;
  readonly usedIgniterCycles: Map<string, { readonly used: number; readonly perCopy: number }>;
  readonly repairedBrokenFilled: Set<string>;
  readonly recoveredEmbeddedLiquids: Set<string>;
  readonly fixedKeyedDoorCaps: Map<string, number>;
  readonly consumableCells: Map<string, ConsumableCellBin[]>;
  readonly powerGenFuel: Map<string, number>;
  readonly powerBatWh: Map<string, number>;
  readonly repairedPowerNodes: Set<string>;
  readonly repairedGenFurniture: Set<string>;
  readonly genOverflowUsed: Map<string, number>;
  readonly rolls: Map<string, number>;
  readonly pendingGroupCounts: Map<string, number>;
  readonly committedChoiceCounts: Map<string, number>;
  readonly allCommittedPicks?: Map<string, number> | undefined;
  readonly removedBlockers: Map<number, number>;
  readonly unlockedConditionals: Map<number, number>;
  readonly embeddedDonors: EmbeddedDonorState[];
  readonly brokenFilledVessels: BrokenFilledVesselState[];
  readonly damagedItems: Map<string, DamagedItemBin[]>;
  /** Exact pristine (`condition >= 1`) counts for items that also have an infinite damaged bin. */
  readonly pristineItems: Map<string, number>;
  readonly damagedFurniture: Map<string, DamagedTargetBin[]>;
  readonly damagedBlocks: Map<string, DamagedTargetBin[]>;
  readonly learnedRecipes: Set<string>;
  /** Shared immutable set of items whose normal non-service spending should consume lowest-condition copies first. */
  readonly dropDamagedOnSpend?: ReadonlySet<string> | undefined;
  /** Shared immutable set of items whose upper condition matters for housing service requirements. */
  readonly serviceConditionItems?: ReadonlySet<string> | undefined;
}

interface InternalEnv {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly directOnly: boolean;
  readonly segments: readonly PowerPhaseSegment[];
  readonly cone: ConeData;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlyMap<string, ConeGroupRef>;
  readonly lockedByGroup: ReadonlyMap<string, ReadonlyMap<number, number>>;
  readonly lockedChoices: readonly ExclusiveTag[];
  readonly targetRecipe?: RecipeDef | undefined;
  readonly targetRecipeCombos?: readonly (readonly ResourceAmount[])[] | undefined;
  readonly repairTargetMode: boolean;
  readonly requiredWorkstationFurnitureId?: string | undefined;
  readonly requiredToolItem?: string | undefined;
  readonly requiredAnyBook?: readonly string[] | undefined;
  readonly requiredCoexistingItem?: string | undefined;
  readonly requiredTransferableLiquid?: string | undefined;
  readonly initialPoolOverride?: ResidualWorldPoolSnapshot | undefined;
  readonly requiredEntities?: ReadonlyMap<string, number> | undefined;
  readonly requiredServiceParts?: ReadonlyMap<string, number> | undefined;
  readonly requiredServicePartReqs?: ReadonlyMap<string, readonly number[]> | undefined;
  readonly requiredServiceQualities?: Readonly<Record<string, number>> | undefined;
  readonly excludeFurnitureFromServiceQualities?: string | undefined;
  readonly requiredToolFuel?: number | undefined;
  readonly allowBrokenRequiredTool?: boolean | undefined;
  readonly requiredServiceStagesCount?: number | undefined;
  readonly requiredSurvivingFurniture?: ReadonlyMap<string, number> | undefined;
  readonly requiredPresentFurniture?: ReadonlyMap<string, number> | undefined;
  readonly requiredRemovableFurniture?: ReadonlyMap<string, number> | undefined;
  readonly requiredVehicleOutcomes?: ReadonlyMap<number, number> | undefined;
  readonly requiredVehiclePeels?: ReadonlyMap<string, number> | undefined;
  readonly requiredTargetVehiclePeels?: ReadonlyMap<string, number> | undefined;
  readonly requiredSurvivingVehicleOutcomes?: readonly number[] | undefined;
  readonly requiredSurvivingVehicleFittings?: readonly string[] | undefined;
  readonly requiredLiquids?: readonly string[] | undefined;
  readonly transferableLiquidsOnly?: boolean | undefined;
  readonly neededTransferableLiquids?: readonly string[] | undefined;
  readonly requiredRepairedBrokenVessel?: { readonly itemId: string; readonly liquid: string } | undefined;
  readonly requiredEmbeddedLiquidRecovery?: { readonly itemId: string; readonly liquid: string } | undefined;
  readonly requiredActorTypes?: readonly string[] | undefined;
  readonly requiredBoardings?: readonly string[] | undefined;
  readonly requiredDoorLocks?: readonly string[] | undefined;
  readonly requiredLockedDoorFurniture?: readonly string[] | undefined;
  readonly requiredUnlockedKeyedDoors?: readonly string[] | undefined;
  readonly requiredEmptyVessels?: ReadonlyMap<string, number> | undefined;
  readonly requiredReceivableVehicleTank?:
    | { readonly vIdx: number; readonly fitId: string; readonly liquid: string }
    | undefined;
  readonly requiredCutTool?: RequiredCutToolTarget | undefined;
  readonly requiredIgniterCycles?:
    | { readonly cycles: number; readonly excludeOneOfItem?: string | undefined; readonly itemId?: string | undefined }
    | undefined;
  readonly cablesNeeded?: number | undefined;
  readonly neededLiquidList?: readonly string[] | undefined;
  readonly trackAllPicks?: boolean | undefined;
  powerBindingTruncated?: boolean | undefined;
  coneVehicleTankFittings?:
    | ReadonlyMap<
        number,
        {
          readonly vIdx: number;
          readonly outcomeKey: string;
          readonly plan: readonly VehicleFittingPlan[];
          readonly tanks: readonly {
            readonly fit: VehicleFittingPlan;
            readonly partVessel: NonNullable<ItemDef['vessel']>;
          }[];
        }
      >
    | undefined;
  coneReplenishingFilledPourableItems?: readonly string[] | undefined;
}

// ---- Low-level stock, cell, choice, and power helpers ----

const choiceCountKey = (groupId: string, variantIdx: number): string => `${groupId}\0${variantIdx}`;

const getChoiceCount = (s: SearchState, groupId: string, variantIdx: number): number =>
  s.committedChoiceCounts.get(choiceCountKey(groupId, variantIdx)) ?? 0;

const incChoiceCount = (s: SearchState, groupId: string, variantIdx: number, delta: number): void => {
  const key = choiceCountKey(groupId, variantIdx);
  s.committedChoiceCounts.set(key, (s.committedChoiceCounts.get(key) ?? 0) + delta);
};

const remainingVariantCap = (s: SearchState, group: PlacementChoiceGroup, variantIdx: number): number => {
  if (!group.variantCaps) {
    return Number.POSITIVE_INFINITY;
  }
  const cap = group.variantCaps[variantIdx] ?? group.initialCount ?? 1;
  return Math.max(0, cap - getChoiceCount(s, group.id, variantIdx));
};

const addStock = (stock: Map<string, number>, key: string, delta: number): void => {
  if (delta <= 0) {
    return;
  }
  stock.set(key, addBounded(stock.get(key) ?? 0, delta, capForKey(key)));
};

interface FurnStockKeys {
  readonly rem: string;
  readonly fix: string;
  readonly ess: string;
  readonly prod: string;
}

const furnStockKeysCache = new Map<string, FurnStockKeys>();

const getFurnStockKeys = (furnId: string): FurnStockKeys => {
  let keys = furnStockKeysCache.get(furnId);
  if (!keys) {
    keys = {
      rem: `${FURN_REM_PFX}${furnId}`,
      fix: `${FURN_FIX_PFX}${furnId}`,
      ess: `${FURN_ESS_PFX}${furnId}`,
      prod: `${PROD_FURN_PFX}${furnId}`,
    };
    furnStockKeysCache.set(furnId, keys);
  }
  return keys;
};

const furnCount = (stock: ReadonlyMap<string, number>, furnId: string): number => {
  const keys = getFurnStockKeys(furnId);
  return addBounded(addBounded(stock.get(keys.rem) ?? 0, stock.get(keys.fix) ?? 0), stock.get(keys.ess) ?? 0);
};

/**
 * Surviving operational copies of `furnId`: a placed destructible housing with `power.requires`
 * cannot both have a required slot stripped by `housingSlot` and still serve as a surviving power node.
 */
const survivingPowerFurnCount = (
  index: StaticReachabilityIndex,
  cone: ConeData,
  stock: ReadonlyMap<string, number>,
  furnId: string,
): number => {
  const keys = getFurnStockKeys(furnId);
  const requires = index.registry.furniture.get(furnId)?.power?.requires;
  if (!requires || requires.length === 0 || !cone.housingFurniture.has(furnId)) {
    return addBounded(addBounded(stock.get(keys.rem) ?? 0, stock.get(keys.fix) ?? 0), stock.get(keys.ess) ?? 0);
  }
  const ess = stock.get(keys.ess) ?? 0;
  const destPlaced = addBounded(stock.get(keys.rem) ?? 0, stock.get(keys.fix) ?? 0);
  if (destPlaced <= 0) {
    return ess;
  }
  const prod = stock.get(keys.prod) ?? 0;
  const craftedSurviving = Math.min(destPlaced, prod);
  const placedDest = destPlaced - craftedSurviving;
  let minSlot = placedDest;
  for (const req of requires) {
    const have = stock.get(`${SLOT_PFX}${furnId}:${req.slot}`) ?? 0;
    if (have < minSlot) {
      minSlot = have;
    }
  }
  return addBounded(addBounded(ess, craftedSurviving), minSlot);
};

const totalCablesInStock = (index: StaticReachabilityIndex, stock: ReadonlyMap<string, number>): number => {
  let total = 0;
  for (const cableId of index.cableItems) {
    const qty = stock.get(`${ITEM_PFX}${cableId}`) ?? 0;
    if (qty === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += qty;
  }
  return total;
};

const formatCondNum = (n: number): string => (Object.is(n, -0) ? '0' : String(n));

const cellBinCondMin = (b: ConsumableCellBin): number => b.condition ?? 1;

const cellBinCondMax = (b: ConsumableCellBin): number => b.maxCondition ?? b.condition ?? 1;

const cellBinCondMaxInclusive = (b: ConsumableCellBin): boolean => b.maxInclusive !== false;

const cellBinIsPristine = (b: ConsumableCellBin): boolean => cellBinCondMin(b) >= 1 && cellBinCondMaxInclusive(b);

const cellBinCondFields = (
  condition?: number,
  maxCondition?: number,
  maxInclusive?: boolean,
  conditionSupport?: ConditionSupport,
): {
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
} => {
  const maxInc = maxInclusive !== false;
  if (condition === undefined || (condition >= 1 && maxInc)) {
    return {};
  }
  const hi = maxCondition === undefined ? condition : Math.max(condition, maxCondition);
  const normSup = normalizeConditionSupport(condition, hi, maxInc, conditionSupport);
  return {
    condition,
    ...(hi === condition ? {} : { maxCondition: hi }),
    ...(maxInc ? {} : { maxInclusive: false }),
    ...(normSup ? { conditionSupport: normSup } : {}),
  };
};

const cellBinCondMatches = (params: {
  readonly bin: ConsumableCellBin;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}): boolean => {
  const { bin: b, condition, maxCondition, maxInclusive, conditionSupport } = params;
  const tMin = condition ?? 1;
  const tMax = maxCondition === undefined ? tMin : Math.max(tMin, maxCondition);
  const tInc = maxInclusive !== false;
  const normSup = normalizeConditionSupport(tMin, tMax, tInc, conditionSupport);
  return (
    cellBinCondMin(b) === tMin &&
    cellBinCondMax(b) === tMax &&
    cellBinCondMaxInclusive(b) === tInc &&
    conditionSupportEquals(b.conditionSupport, normSup)
  );
};

const cellBinChargeKey = (bin: ConsumableCellBin): string =>
  bin.energyMicrojoules === undefined ? `${bin.charge}` : `e${bin.energyMicrojoules}`;

const cellBinCondKey = (bin: ConsumableCellBin): string => {
  if (cellBinIsPristine(bin)) {
    return '';
  }
  const lo = cellBinCondMin(bin);
  const hi = cellBinCondMax(bin);
  const close = cellBinCondMaxInclusive(bin) ? '' : ')';
  const sup = formatConditionSupportTag(bin.conditionSupport);
  return lo === hi
    ? `@${formatCondNum(lo)}${close}${sup}`
    : `@${formatCondNum(lo)}..${formatCondNum(hi)}${close}${sup}`;
};

const cellBinIdentityKey = (bin: ConsumableCellBin): string => `${cellBinChargeKey(bin)}${cellBinCondKey(bin)}`;

const cellBinCovers = (registry: Registry, cellId: string, bin: ConsumableCellBin, drain: number): boolean => {
  if (bin.count < 1) {
    return false;
  }
  if (drain <= 0) {
    return true;
  }
  if (bin.energyMicrojoules !== undefined) {
    return batteryMicrojoulesCovers(registry, cellId, bin.energyMicrojoules, drain);
  }
  return bin.charge >= drain;
};

const upsertCellBinEntry = (params: {
  readonly map: Map<string, ConsumableCellBin[]>;
  readonly itemId: string;
  readonly count: number;
  readonly entry: ConsumableCellBin;
  readonly matches: (bin: ConsumableCellBin) => boolean;
}): void => {
  const { map, itemId, count, entry, matches } = params;
  let list = map.get(itemId);
  if (!list) {
    list = [];
    map.set(itemId, list);
  }
  const existing = list.find(matches);
  if (existing) {
    existing.count = addBounded(existing.count, count);
    return;
  }
  list.push(entry);
  list.sort(
    (a, b) =>
      compareCellBinCharge(b, a) ||
      cellBinCondMax(b) - cellBinCondMax(a) ||
      Number(cellBinCondMaxInclusive(b)) - Number(cellBinCondMaxInclusive(a)) ||
      cellBinCondMin(b) - cellBinCondMin(a),
  );
};

const addCellBin = (params: {
  readonly map: Map<string, ConsumableCellBin[]>;
  readonly itemId: string;
  readonly count: number;
  readonly charge: number;
  readonly energyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly keepZero: boolean;
}): void => {
  const {
    map,
    itemId,
    count,
    charge,
    energyMicrojoules,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    keepZero,
  } = params;
  if (count <= 0) {
    return;
  }
  const condFields = cellBinCondFields(condition, maxCondition, maxInclusive, conditionSupport);
  if (energyMicrojoules !== undefined) {
    const normalizedEnergy = Math.max(0, Math.floor(energyMicrojoules));
    if (!keepZero && normalizedEnergy <= 0) {
      return;
    }
    upsertCellBinEntry({
      map,
      itemId,
      count,
      entry: {
        count,
        charge: normalizedEnergy === 0 ? 0 : Math.max(0, charge),
        energyMicrojoules: normalizedEnergy,
        ...condFields,
      },
      matches: (b) =>
        b.energyMicrojoules === normalizedEnergy &&
        cellBinCondMatches({ bin: b, condition, maxCondition, maxInclusive, conditionSupport }),
    });
    return;
  }
  if (!keepZero && charge <= 0) {
    return;
  }
  const c = Math.max(0, charge);
  upsertCellBinEntry({
    map,
    itemId,
    count,
    entry: { count, charge: c, ...condFields },
    matches: (b) =>
      b.energyMicrojoules === undefined &&
      b.charge === c &&
      cellBinCondMatches({ bin: b, condition, maxCondition, maxInclusive, conditionSupport }),
  });
};

const creditConsumable = (params: {
  readonly index: StaticReachabilityIndex;
  readonly s: SearchState;
  readonly cone: ConeData;
  readonly itemId: string;
  readonly count: number;
  readonly chargeShare: number;
  readonly energyMicrojoules?: number | undefined;
  readonly rawCharge?: boolean | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}): void => {
  const {
    index,
    s,
    cone,
    itemId,
    count,
    chargeShare,
    energyMicrojoules,
    rawCharge,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
  } = params;
  const def = index.registry.items.get(itemId);
  if (!(def?.consumable && cone.coneConsumables.has(itemId) && count > 0)) {
    return;
  }
  const top = s.consumableCells.get(itemId)?.[0];
  const incomingPristine = (condition ?? 1) >= 1 && maxInclusive !== false;
  if (
    top &&
    top.count === Number.POSITIVE_INFINITY &&
    top.charge >= def.consumable.capacity &&
    cellBinIsPristine(top) &&
    incomingPristine
  ) {
    return;
  }
  const clampedShare = Math.max(0, Math.min(1, chargeShare));
  let resolvedEnergy = energyMicrojoules;
  if (resolvedEnergy === undefined && !rawCharge) {
    resolvedEnergy = quantizeBatteryFillShare(index.registry, itemId, clampedShare);
  }
  const resolvedCharge =
    resolvedEnergy !== undefined && def.consumable.rechargeable
      ? resolvedEnergy / def.consumable.rechargeable.microjoulesPerCharge
      : def.consumable.capacity * clampedShare;
  addCellBin({
    map: s.consumableCells,
    itemId,
    count,
    charge: resolvedCharge,
    energyMicrojoules: resolvedEnergy,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    keepZero: Boolean(def.consumable.rechargeable) || index.furnitureAcceptingPart.has(itemId),
  });
};

const binUpperCondition = (b: DamagedItemBin): number => b.maxCondition ?? b.condition;

const binMaxInclusive = (b: DamagedItemBin): boolean => b.maxInclusive !== false;

const damagedBinMatches = (params: {
  readonly bin: DamagedItemBin;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly minRepairCondition?: number | undefined;
}): boolean => {
  const {
    bin: b,
    condition: cond,
    maxCondition: maxCond,
    maxInclusive: maxInc = true,
    conditionSupport,
    minRepairCondition,
  } = params;
  const targetMax = maxCond ?? cond;
  const normSup = normalizeConditionSupport(cond, targetMax, maxInc, conditionSupport);
  const binRepair = b.minRepairCondition ?? b.condition;
  const targetRepair = minRepairCondition ?? cond;
  return (
    b.condition === cond &&
    binUpperCondition(b) === targetMax &&
    binMaxInclusive(b) === maxInc &&
    conditionSupportEquals(b.conditionSupport, normSup) &&
    binRepair === targetRepair
  );
};

const formatDamagedItemBin = (b: DamagedItemBin): string => {
  const close = binMaxInclusive(b) ? '' : ')';
  const sup = formatConditionSupportTag(b.conditionSupport);
  const rep = b.minRepairCondition === undefined ? '' : `!${formatCondNum(b.minRepairCondition)}`;
  return b.maxCondition !== undefined && b.maxCondition !== b.condition
    ? `${formatCondNum(b.condition)}..${formatCondNum(b.maxCondition)}${close}${sup}${rep}:${b.count}`
    : `${formatCondNum(b.condition)}${close}${sup}${rep}:${b.count}`;
};

interface DamagedItemBinInput {
  readonly count: number;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly minRepairCondition?: number | undefined;
}

const makeDamagedItemBin = (params: {
  readonly count: number;
  readonly condition: number;
  readonly mc: number | undefined;
  readonly maxInc: boolean;
  readonly normSup: ConditionSupport | undefined;
  readonly minRepairCondition: number | undefined;
}): DamagedItemBin => {
  const { count, condition, mc, maxInc, normSup, minRepairCondition } = params;
  return {
    count,
    condition,
    ...(mc !== undefined && mc !== condition ? { maxCondition: mc } : {}),
    ...(maxInc ? {} : { maxInclusive: false }),
    ...(normSup ? { conditionSupport: normSup } : {}),
    ...(minRepairCondition === undefined ? {} : { minRepairCondition }),
  };
};

const addDamagedItemBin = (map: Map<string, DamagedItemBin[]>, itemId: string, entry: DamagedItemBinInput): void => {
  const { count, condition, maxCondition, conditionSupport, minRepairCondition } = entry;
  const maxInc = entry.maxInclusive !== false;
  if (count <= 0 || (condition >= 1 && maxInc)) {
    return;
  }
  const mc = maxCondition === undefined ? undefined : Math.max(condition, maxCondition);
  const normSup = normalizeConditionSupport(condition, mc ?? condition, maxInc, conditionSupport);
  const keepRepair =
    minRepairCondition !== undefined && minRepairCondition > condition ? minRepairCondition : undefined;
  let list = map.get(itemId);
  if (!list) {
    list = [];
    map.set(itemId, list);
  }
  const existing = list.find((b) =>
    damagedBinMatches({
      bin: b,
      condition,
      maxCondition: mc,
      maxInclusive: maxInc,
      conditionSupport: normSup,
      minRepairCondition: keepRepair,
    }),
  );
  if (existing) {
    existing.count = addBounded(existing.count, count);
  } else {
    list.push(makeDamagedItemBin({ count, condition, mc, maxInc, normSup, minRepairCondition: keepRepair }));
  }
};

const repairedConditionBounds = (params: {
  readonly low: number;
  readonly high: number;
  readonly maxInc: boolean;
  readonly support?: ConditionSupport | undefined;
  readonly ceiling: number;
  readonly gain: number;
}): {
  readonly nextLow: number;
  readonly nextHigh: number;
  readonly nextInc: boolean;
  readonly nextSupport?: ConditionSupport | undefined;
} => repairedConditionSupportBounds(params);

const damagedBinCanImproveUpper = (b: DamagedItemBin, ceiling: number): boolean => {
  const hi = binUpperCondition(b);
  return hi < ceiling || (hi === ceiling && !binMaxInclusive(b));
};

const addDamagedTargetBin = (params: {
  readonly map: Map<string, DamagedTargetBin[]>;
  readonly id: string;
  readonly count: number;
  readonly damage: number;
  readonly durability: number;
}): void => {
  const { map, id, count, damage, durability } = params;
  if (count <= 0 || damage <= EPSILON || damage >= durability - EPSILON) {
    return;
  }
  const d = canonNum(damage);
  let list = map.get(id);
  if (!list) {
    list = [];
    map.set(id, list);
  }
  const existing = list.find((b) => Math.abs(b.damage - d) <= EPSILON && b.durability === durability);
  if (existing) {
    existing.count = addBounded(existing.count, count);
  } else {
    list.push({ count, damage: d, durability });
  }
};

const trimBinsToCap = <T extends { count: number }>(list: T[], cap: number, sortFn?: (a: T, b: T) => number): T[] => {
  if (cap === Number.POSITIVE_INFINITY) {
    return list;
  }
  let total = 0;
  for (const b of list) {
    total = addBounded(total, b.count);
  }
  if (total <= cap) {
    return list;
  }
  if (sortFn) {
    list.sort(sortFn);
  }
  let excess = total === Number.POSITIVE_INFINITY ? MAX_FINITE_COPIES : total - cap;
  for (let i = list.length - 1; i >= 0 && excess > 0; i -= 1) {
    const b = list[i]!;
    if (b.count === Number.POSITIVE_INFINITY) {
      b.count = cap;
      excess = 0;
    } else if (b.count <= excess) {
      excess -= b.count;
      b.count = 0;
    } else {
      b.count -= excess;
      excess = 0;
    }
  }
  return list.filter((b) => b.count > 0);
};

const clampMapBins = <T extends { count: number }>(
  map: Map<string, T[]>,
  key: string,
  cap: number,
  sortFn?: (a: T, b: T) => number,
): void => {
  const list = map.get(key);
  if (!list) {
    return;
  }
  const kept = trimBinsToCap(list, cap, sortFn);
  if (kept.length === 0) {
    map.delete(key);
  } else {
    map.set(key, kept);
  }
};

const totalEmbeddedDonorCount = (donors: readonly EmbeddedDonorState[], itemId: string): number => {
  let total = 0;
  for (const d of donors) {
    if (d.item === itemId && d.remainingCount > 0) {
      total = addBounded(total, d.remainingCount);
    }
  }
  return total;
};

const trimEmbeddedDonorsToCap = (donors: EmbeddedDonorState[], itemId: string, have: number): void => {
  if (have === Number.POSITIVE_INFINITY || donors.length === 0) {
    return;
  }
  const total = totalEmbeddedDonorCount(donors, itemId);
  if (total <= have) {
    return;
  }
  let excess = total === Number.POSITIVE_INFINITY ? MAX_FINITE_COPIES : total - have;
  for (let i = donors.length - 1; i >= 0 && excess > 0; i -= 1) {
    const d = donors[i]!;
    if (d.item !== itemId || d.remainingCount <= 0) {
      continue;
    }
    if (d.remainingCount === Number.POSITIVE_INFINITY) {
      d.remainingCount = have;
      return;
    }
    const drop = Math.min(d.remainingCount, excess);
    d.remainingCount -= drop;
    excess -= drop;
  }
};

const countBrokenItemCopies = (s: SearchState, itemId: string): number => {
  let total = 0;
  for (const bin of s.damagedItems.get(itemId) ?? []) {
    if (bin.count <= 0 || bin.condition > 0) {
      continue;
    }
    if (bin.count === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += bin.count;
  }
  return total;
};

const trimBrokenFilledVesselsToCap = (s: SearchState, itemId: string): void => {
  if (s.brokenFilledVessels.length === 0) {
    return;
  }
  const brokenCap = countBrokenItemCopies(s, itemId);
  if (brokenCap === Number.POSITIVE_INFINITY) {
    return;
  }
  let total = 0;
  for (const bfv of s.brokenFilledVessels) {
    if (bfv.item === itemId && bfv.remainingCount > 0) {
      total = addBounded(total, bfv.remainingCount);
    }
  }
  if (total <= brokenCap) {
    return;
  }
  let excess = total - brokenCap;
  for (let i = s.brokenFilledVessels.length - 1; i >= 0 && excess > 0; i -= 1) {
    const bfv = s.brokenFilledVessels[i]!;
    if (bfv.item !== itemId || bfv.remainingCount <= 0) {
      continue;
    }
    if (bfv.remainingCount === Number.POSITIVE_INFINITY) {
      bfv.remainingCount = brokenCap;
      return;
    }
    const drop = Math.min(bfv.remainingCount, excess);
    bfv.remainingCount -= drop;
    excess -= drop;
  }
};

const clampItemAttachments = (s: SearchState, itemId: string): void => {
  const have = s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0;
  clampMapBins(s.consumableCells, itemId, have);
  clampMapBins(s.damagedItems, itemId, have, (a, b) => a.condition - b.condition);
  trimEmbeddedDonorsToCap(s.embeddedDonors, itemId, have);
  trimBrokenFilledVesselsToCap(s, itemId);
};

const clampFurnitureAttachments = (s: SearchState, furnId: string): void => {
  const have = furnCount(s.stock, furnId);
  const prodKey = `${PROD_FURN_PFX}${furnId}`;
  const prod = s.stock.get(prodKey) ?? 0;
  if (prod > have) {
    if (have <= 0) {
      s.stock.delete(prodKey);
    } else {
      s.stock.set(prodKey, have);
    }
  }
  const dmg = s.damagedFurniture.get(furnId);
  if (dmg) {
    const kept = trimBinsToCap(dmg, have, (a, b) => b.damage - a.damage);
    if (kept.length === 0) {
      s.damagedFurniture.delete(furnId);
    } else {
      s.damagedFurniture.set(furnId, kept);
    }
  }
};

const countBrokenFilledCopies = (s: SearchState, itemId: string): number => {
  let total = 0;
  for (const bfv of s.brokenFilledVessels) {
    if (bfv.item === itemId && bfv.remainingCount > 0) {
      total = addBounded(total, bfv.remainingCount);
    }
  }
  return total;
};

const computeDroppableBrokenBudget = (s: SearchState, itemId: string): number => {
  const minBroken = countBrokenFilledCopies(s, itemId);
  if (minBroken <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  const totalBroken = countBrokenItemCopies(s, itemId);
  if (totalBroken === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(0, totalBroken - minBroken);
};

const consumeDamagedBinForDrop = (bin: DamagedItemBin, state: { rem: number; droppableBroken: number }): void => {
  const isBroken = bin.condition <= 0;
  if (isBroken && state.droppableBroken <= 0) {
    return;
  }
  if (bin.count === Number.POSITIVE_INFINITY) {
    if (isBroken && state.droppableBroken !== Number.POSITIVE_INFINITY) {
      state.rem -= state.droppableBroken;
      state.droppableBroken = 0;
      return;
    }
    state.rem = 0;
    return;
  }
  const cap = isBroken ? Math.min(bin.count, state.droppableBroken) : bin.count;
  const take = Math.min(cap, state.rem);
  bin.count -= take;
  state.rem -= take;
  if (isBroken && state.droppableBroken !== Number.POSITIVE_INFINITY) {
    state.droppableBroken -= take;
  }
};

const dropLowestConditionDamagedBins = (s: SearchState, itemId: string, amount: number): void => {
  const list = s.damagedItems.get(itemId);
  if (!list || list.length === 0 || amount <= 0 || amount === Number.POSITIVE_INFINITY) {
    return;
  }
  list.sort((a, b) => binUpperCondition(a) - binUpperCondition(b) || a.condition - b.condition);
  const dropState = { rem: amount, droppableBroken: computeDroppableBrokenBudget(s, itemId) };
  for (const bin of list) {
    if (dropState.rem <= 0) {
      break;
    }
    consumeDamagedBinForDrop(bin, dropState);
  }
  const kept = list.filter((b) => b.count > 0);
  if (kept.length === 0) {
    s.damagedItems.delete(itemId);
  } else {
    s.damagedItems.set(itemId, kept);
  }
};

const decrementMatchingDamagedBin = (params: {
  readonly map: Map<string, DamagedItemBin[]>;
  readonly itemId: string;
  readonly count: number;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}): void => {
  const { map, itemId, count, condition, maxCondition, maxInclusive = true, conditionSupport } = params;
  const list = map.get(itemId);
  if (!list || count <= 0) {
    return;
  }
  const match = list.find(
    (b) => b.count > 0 && damagedBinMatches({ bin: b, condition, maxCondition, maxInclusive, conditionSupport }),
  );
  if (!match || match.count === Number.POSITIVE_INFINITY) {
    return;
  }
  match.count = Math.max(0, match.count - count);
  if (match.count <= 0) {
    const kept = list.filter((b) => b.count > 0);
    if (kept.length === 0) {
      map.delete(itemId);
    } else {
      map.set(itemId, kept);
    }
  }
};

const compareCellBinsForSpend = (a: ConsumableCellBin, b: ConsumableCellBin, dropDamagedFirst: boolean): number => {
  const chDiff = compareCellBinCharge(a, b);
  if (chDiff !== 0) {
    return chDiff;
  }
  const incDiff = Number(cellBinCondMaxInclusive(a)) - Number(cellBinCondMaxInclusive(b));
  if (dropDamagedFirst) {
    return cellBinCondMax(a) - cellBinCondMax(b) || incDiff || cellBinCondMin(a) - cellBinCondMin(b);
  }
  return cellBinCondMin(b) - cellBinCondMin(a) || cellBinCondMax(a) - cellBinCondMax(b) || incDiff;
};

const spendConsumableCellsInLockstep = (s: SearchState, itemId: string, amount: number): boolean => {
  const list = s.consumableCells.get(itemId);
  if (!list || list.length === 0 || amount <= 0 || amount === Number.POSITIVE_INFINITY) {
    return false;
  }
  const dropDamagedFirst = Boolean(s.dropDamagedOnSpend?.has(itemId));
  const ordered = [...list].sort((a, b) => compareCellBinsForSpend(a, b, dropDamagedFirst));
  let rem = amount;
  for (const bin of ordered) {
    if (rem <= 0) {
      break;
    }
    if (bin.count === Number.POSITIVE_INFINITY) {
      rem = 0;
      break;
    }
    const take = Math.min(bin.count, rem);
    bin.count -= take;
    rem -= take;
    if (!cellBinIsPristine(bin)) {
      decrementMatchingDamagedBin({
        map: s.damagedItems,
        itemId,
        count: take,
        condition: cellBinCondMin(bin),
        maxCondition: bin.maxCondition,
        maxInclusive: cellBinCondMaxInclusive(bin),
        conditionSupport: bin.conditionSupport,
      });
    }
  }
  const kept = list.filter((b) => b.count > 0);
  if (kept.length === 0) {
    s.consumableCells.delete(itemId);
  } else {
    s.consumableCells.set(itemId, kept);
  }
  return true;
};

const applyItemSpendAttachments = (params: {
  readonly s: SearchState;
  readonly itemId: string;
  readonly amount: number;
  readonly next: number;
  readonly skipDropDamagedPreference: boolean;
  readonly skipCellAndDamageClamp: boolean;
}): void => {
  const { s, itemId, amount, next, skipDropDamagedPreference, skipCellAndDamageClamp } = params;
  const usedIg = s.usedIgniterCycles.get(itemId);
  if (usedIg && amount > 0) {
    const nextUsed = Math.max(0, usedIg.used - amount * usedIg.perCopy);
    if (nextUsed <= 0) {
      s.usedIgniterCycles.delete(itemId);
    } else {
      s.usedIgniterCycles.set(itemId, { used: nextUsed, perCopy: usedIg.perCopy });
    }
  }
  if (skipCellAndDamageClamp) {
    trimEmbeddedDonorsToCap(s.embeddedDonors, itemId, next);
    trimBrokenFilledVesselsToCap(s, itemId);
    return;
  }
  if (spendConsumableCellsInLockstep(s, itemId, amount)) {
    clampItemAttachments(s, itemId);
    return;
  }
  if (!skipDropDamagedPreference && s.dropDamagedOnSpend?.has(itemId)) {
    dropLowestConditionDamagedBins(s, itemId, amount);
  }
  clampItemAttachments(s, itemId);
};

const spendKeyWithOptions = (params: {
  readonly s: SearchState;
  readonly key: string;
  readonly amount: number;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly skipDropDamagedPreference: boolean;
  readonly skipCellAndDamageClamp?: boolean | undefined;
}): boolean => {
  const { s, key, amount, preserveSoleItems, skipDropDamagedPreference, skipCellAndDamageClamp = false } = params;
  if (amount <= EPSILON) {
    return true;
  }
  const have = s.stock.get(key) ?? 0;
  if (have === Number.POSITIVE_INFINITY) {
    return true;
  }
  const minKeep = key.startsWith(ITEM_PFX) && preserveSoleItems?.has(key.slice(ITEM_PFX.length)) ? 1 : 0;
  if (have - amount < minKeep - EPSILON) {
    return false;
  }
  const next = Math.max(0, have - amount);
  if (next <= EPSILON) {
    s.stock.delete(key);
  } else {
    s.stock.set(key, next);
  }
  if (key.startsWith(ITEM_PFX)) {
    applyItemSpendAttachments({
      s,
      itemId: key.slice(ITEM_PFX.length),
      amount,
      next,
      skipDropDamagedPreference,
      skipCellAndDamageClamp,
    });
  } else if (key.startsWith(FURN_REM_PFX) || key.startsWith(FURN_FIX_PFX) || key.startsWith(FURN_ESS_PFX)) {
    clampFurnitureAttachments(s, key.slice(3));
  }
  return true;
};

const spendKey = (
  s: SearchState,
  key: string,
  amount: number,
  preserveSoleItems: ReadonlySet<string> | undefined,
): boolean => spendKeyWithOptions({ s, key, amount, preserveSoleItems, skipDropDamagedPreference: false });

const replaceCellCharge = (params: {
  readonly s: SearchState;
  readonly itemId: string;
  readonly fromCharge: number;
  readonly toCharge: number;
  readonly fromEnergyMicrojoules?: number | undefined;
  readonly toEnergyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly keepZero: boolean;
}): boolean => {
  const {
    s,
    itemId,
    fromCharge,
    toCharge,
    fromEnergyMicrojoules,
    toEnergyMicrojoules,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    keepZero,
  } = params;
  const list = s.consumableCells.get(itemId);
  const bin = list?.find(
    (b) =>
      b.count > 0 &&
      (fromEnergyMicrojoules === undefined
        ? b.energyMicrojoules === undefined && b.charge === fromCharge
        : b.energyMicrojoules === fromEnergyMicrojoules) &&
      cellBinCondMatches({ bin: b, condition, maxCondition, maxInclusive, conditionSupport }),
  );
  if (!(list && bin)) {
    return false;
  }
  if (bin.count === Number.POSITIVE_INFINITY) {
    return true;
  }
  bin.count -= 1;
  const kept = list.filter((b) => b.count > 0);
  if (kept.length === 0) {
    s.consumableCells.delete(itemId);
  } else {
    s.consumableCells.set(itemId, kept);
  }
  addCellBin({
    map: s.consumableCells,
    itemId,
    count: 1,
    charge: toCharge,
    energyMicrojoules: toEnergyMicrojoules,
    condition: bin.condition,
    maxCondition: bin.maxCondition,
    maxInclusive: bin.maxInclusive,
    conditionSupport: bin.conditionSupport,
    keepZero,
  });
  return true;
};

const sealedLiquidTotal = (s: SearchState, liquid: string): number => {
  let total = 0;
  for (const sfv of s.sealedFilledVessels) {
    if (sfv.liquid === liquid && sfv.remainingCount > 0 && sfv.volumeMicrolitres > EPSILON) {
      total = addBounded(
        total,
        scaleAmount(sfv.volumeMicrolitres, sfv.remainingCount, MAX_LIQUID_MICROLITRES),
        MAX_LIQUID_MICROLITRES,
      );
    }
  }
  return total;
};

const syncLiquidStockKey = (s: SearchState, liquid: string): void => {
  const pour = s.infinitePourableLiquids.has(liquid) ? Number.POSITIVE_INFINITY : (s.pourableLiquids.get(liquid) ?? 0);
  const veh = s.vehicleTankLiquids.get(liquid) ?? 0;
  const sealed = sealedLiquidTotal(s, liquid);
  const total = addBounded(addBounded(pour, veh, MAX_LIQUID_MICROLITRES), sealed, MAX_LIQUID_MICROLITRES);
  const key = `${LIQ_PFX}${liquid}`;
  if (total <= EPSILON) {
    s.stock.delete(key);
  } else {
    s.stock.set(key, total);
  }
};

const addPourableLiquid = (s: SearchState, liquid: string, delta: number): void => {
  if (delta <= EPSILON) {
    return;
  }
  if (delta === Number.POSITIVE_INFINITY) {
    s.infinitePourableLiquids.add(liquid);
    syncLiquidStockKey(s, liquid);
    return;
  }
  s.pourableLiquids.set(liquid, addBounded(s.pourableLiquids.get(liquid) ?? 0, delta, MAX_LIQUID_MICROLITRES));
  syncLiquidStockKey(s, liquid);
};

const addVehicleTankLiquid = (s: SearchState, liquid: string, delta: number): void => {
  if (delta <= EPSILON) {
    return;
  }
  s.vehicleTankLiquids.set(liquid, addBounded(s.vehicleTankLiquids.get(liquid) ?? 0, delta, MAX_LIQUID_MICROLITRES));
  syncLiquidStockKey(s, liquid);
};

const addSealedFilledVessel = (s: SearchState, entry: BrokenFilledVesselState): void => {
  if (entry.remainingCount <= 0 || entry.volumeMicrolitres <= EPSILON) {
    return;
  }
  const existing = s.sealedFilledVessels.find(
    (b) =>
      b.item === entry.item &&
      b.liquid === entry.liquid &&
      Math.abs(b.volumeMicrolitres - entry.volumeMicrolitres) <= EPSILON,
  );
  if (existing) {
    existing.remainingCount = addBounded(existing.remainingCount, entry.remainingCount);
  } else {
    s.sealedFilledVessels.push({ ...entry });
  }
  syncLiquidStockKey(s, entry.liquid);
};

const isReplenishingEmptyVessel = (env: InternalEnv, itemId: string): boolean => {
  if (env.state.replenishingEmptyVessels !== undefined) {
    return env.state.replenishingEmptyVessels.has(itemId);
  }
  const def = env.index.registry.items.get(itemId);
  return env.state.replenishingItems.has(itemId) && def?.vessel?.initialContents.kind !== 'filled';
};

const isReplenishingServiceableEmptyVessel = (env: InternalEnv, itemId: string): boolean => {
  if (env.state.replenishingServiceableEmptyVessels !== undefined) {
    return env.state.replenishingServiceableEmptyVessels.has(itemId);
  }
  const def = env.index.registry.items.get(itemId);
  return env.state.replenishingPristineItems.has(itemId) && def?.vessel?.initialContents.kind !== 'filled';
};

const effectiveReplenishingFilledPourableEntries = (
  env: InternalEnv,
  itemId: string,
): readonly { readonly liquid: string; readonly volumeMicrolitres: number }[] => {
  const worldEntries = env.world.replenishingFilledPourableVessels.get(itemId);
  if (worldEntries && worldEntries.length > 0) {
    return worldEntries;
  }
  const vessel = env.index.registry.items.get(itemId)?.vessel;
  if (
    vessel?.pour !== undefined &&
    vessel.initialContents.kind === 'filled' &&
    vessel.initialContents.volumeMicrolitres > EPSILON &&
    env.state.replenishingPristineItems.has(itemId) &&
    !isReplenishingServiceableEmptyVessel(env, itemId)
  ) {
    return [{ liquid: vessel.initialContents.liquid, volumeMicrolitres: vessel.initialContents.volumeMicrolitres }];
  }
  return [];
};

const serviceablePourableVesselCount = (env: InternalEnv, s: SearchState, vId: string): number => {
  const def = env.index.registry.items.get(vId);
  if (def?.vessel?.pour === undefined) {
    return 0;
  }
  if (isReplenishingServiceableEmptyVessel(env, vId)) {
    return Number.POSITIVE_INFINITY;
  }
  if (effectiveReplenishingFilledPourableEntries(env, vId).length > 0) {
    return s.extraServiceableEmptyVessels.get(vId) ?? 0;
  }
  return usableStateToolCopyCount(s, vId);
};

const hasUnoccupiedPourableVesselInState = (env: InternalEnv, s: SearchState, liquid: string): boolean => {
  const res = hasUnoccupiedPourableVesselForLiquid({
    index: env.index,
    liquid,
    currentPourableLiquids: s.pourableLiquids,
    pourableVesselCount: (vId) => serviceablePourableVesselCount(env, s, vId),
    othersKnownCovered: true,
  });
  if (res.unproven) {
    env.powerBindingTruncated = true;
  }
  return res.ok;
};

const stateHasServiceablePourableVessel = (env: InternalEnv, s: SearchState, liquid: string): boolean =>
  hasUnoccupiedPourableVesselInState(env, s, liquid);

const collectConeReplenishingFilledPourableCandidatesForLiquid = (
  env: InternalEnv,
  liquid: string,
): { readonly itemId: string; readonly volumeMicrolitres: number }[] => {
  const out: { readonly itemId: string; readonly volumeMicrolitres: number }[] = [];
  for (const itemId of env.cone.coneItems) {
    if (isReplenishingServiceableEmptyVessel(env, itemId) && isReplenishingEmptyVessel(env, itemId)) {
      continue;
    }
    for (const entry of effectiveReplenishingFilledPourableEntries(env, itemId)) {
      if (entry.liquid === liquid && entry.volumeMicrolitres > EPSILON) {
        out.push({ itemId, volumeMicrolitres: entry.volumeMicrolitres });
      }
    }
  }
  return out;
};

const recordReplenishingLiquidDrain = (env: InternalEnv, s: SearchState, liquid: string, amount: number): void => {
  if (amount <= EPSILON) {
    return;
  }
  const cands = collectConeReplenishingFilledPourableCandidatesForLiquid(env, liquid);
  if (amount === Number.POSITIVE_INFINITY) {
    s.pourableLiquids.delete(liquid);
    for (const c of cands) {
      s.extraEmptyVessels.set(c.itemId, Number.POSITIVE_INFINITY);
      s.extraServiceableEmptyVessels.set(c.itemId, Number.POSITIVE_INFINITY);
    }
    s.drainedReplenishingLiquid.delete(liquid);
    syncLiquidStockKey(s, liquid);
    return;
  }
  if (cands.length === 0) {
    debitFiniteLiquidPool(s.pourableLiquids, liquid, amount);
    syncLiquidStockKey(s, liquid);
    return;
  }
  const nextDrained = addBounded(s.drainedReplenishingLiquid.get(liquid) ?? 0, amount, MAX_LIQUID_MICROLITRES);
  if (cands.length === 1 && (s.pourableLiquids.get(liquid) ?? 0) <= EPSILON) {
    const sole = cands[0]!;
    const freed = Math.floor((nextDrained + EPSILON) / sole.volumeMicrolitres);
    if (freed > 0) {
      addStock(s.extraEmptyVessels, sole.itemId, freed);
      addStock(s.extraServiceableEmptyVessels, sole.itemId, freed);
    }
    const rem = Math.max(0, nextDrained - freed * sole.volumeMicrolitres);
    if (rem <= EPSILON) {
      s.drainedReplenishingLiquid.delete(liquid);
    } else {
      s.drainedReplenishingLiquid.set(liquid, rem);
    }
    return;
  }
  s.drainedReplenishingLiquid.set(liquid, nextDrained);
};

const mountedTankAccessibleCountForKey = (env: InternalEnv, s: SearchState, tankKey: string): number => {
  const sep = tankKey.indexOf(':');
  if (sep <= 0) {
    return 0;
  }
  const vIdx = Number(tankKey.slice(0, sep));
  const fitId = tankKey.slice(sep + 1);
  const vCount = s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0;
  const veh = env.world.vehicles[vIdx];
  if (!(vCount > 0 && veh)) {
    return 0;
  }
  const plan = cachedVehicleFittingPlan(env.index, veh);
  const fit = findVehicleFittingInPlan(plan, fitId);
  if (!fit) {
    return 0;
  }
  return mountedTankAccessibleCountInState({ env, s, vIdx, vCount, plan, fit });
};

const maxAccessibleVolumeForSingleTankEntries = (
  entries: readonly VehicleTankOverflowState[],
  accessibleCopies: number,
): number => {
  if (accessibleCopies <= 0 || entries.length === 0) {
    return 0;
  }
  const ordered = entries.length > 1 ? [...entries].sort((a, b) => b.volumeMicrolitres - a.volumeMicrolitres) : entries;
  let remCopies = accessibleCopies;
  let total = 0;
  for (const e of ordered) {
    if (remCopies <= 0) {
      break;
    }
    const take = remCopies === Number.POSITIVE_INFINITY ? e.remainingCount : Math.min(e.remainingCount, remCopies);
    total = addBounded(total, scaleAmount(e.volumeMicrolitres, take, MAX_LIQUID_MICROLITRES), MAX_LIQUID_MICROLITRES);
    if (remCopies !== Number.POSITIVE_INFINITY) {
      remCopies = take === Number.POSITIVE_INFINITY ? 0 : Math.max(0, remCopies - take);
    }
  }
  return total;
};

const accessibleVehicleTankLiquidForLiquid = (env: InternalEnv, s: SearchState, liquid: string): number => {
  const veh = s.vehicleTankLiquids.get(liquid) ?? 0;
  if (veh <= EPSILON) {
    return 0;
  }
  const byTank = new Map<string, VehicleTankOverflowState[]>();
  let trackedTotal = 0;
  for (const e of s.vehicleTankOverflow) {
    if (e.liquid !== liquid || e.remainingCount <= 0 || e.volumeMicrolitres <= EPSILON) {
      continue;
    }
    trackedTotal = addBounded(
      trackedTotal,
      scaleAmount(e.volumeMicrolitres, e.remainingCount, MAX_LIQUID_MICROLITRES),
      MAX_LIQUID_MICROLITRES,
    );
    let list = byTank.get(e.tankKey);
    if (!list) {
      list = [];
      byTank.set(e.tankKey, list);
    }
    list.push(e);
  }
  let accessible = 0;
  for (const [tankKey, entries] of byTank) {
    const copies = mountedTankAccessibleCountForKey(env, s, tankKey);
    if (copies > 0) {
      accessible = addBounded(
        accessible,
        maxAccessibleVolumeForSingleTankEntries(entries, copies),
        MAX_LIQUID_MICROLITRES,
      );
    }
  }
  if (veh > trackedTotal + EPSILON) {
    const untracked = veh - trackedTotal;
    const fallbackCap = accessibleVehicleTankCapForLiquid(env, s, liquid, untracked);
    accessible = addBounded(accessible, Math.min(untracked, fallbackCap), MAX_LIQUID_MICROLITRES);
  }
  return Math.min(veh, accessible);
};

const transferableLiquidInState = (env: InternalEnv, s: SearchState, liquid: string): number => {
  if (s.infinitePourableLiquids.has(liquid)) {
    return Number.POSITIVE_INFINITY;
  }
  const pour = s.pourableLiquids.get(liquid) ?? 0;
  const veh = s.vehicleTankLiquids.get(liquid) ?? 0;
  if (veh > EPSILON && hasUnoccupiedPourableVesselInState(env, s, liquid)) {
    const accessibleVeh = accessibleVehicleTankLiquidForLiquid(env, s, liquid);
    if (accessibleVeh > EPSILON) {
      return addBounded(pour, accessibleVeh, MAX_LIQUID_MICROLITRES);
    }
  }
  return pour;
};

const extractTransferableLiquidMap = (env: InternalEnv, s: SearchState): Map<string, number> => {
  const out = new Map<string, number>();
  for (const liq of env.cone.coneLiquids) {
    const v = transferableLiquidInState(env, s, liq);
    if (v > EPSILON) {
      out.set(liq, v);
    }
  }
  return out;
};

const debitFiniteLiquidPool = (map: Map<string, number>, liquid: string, amount: number): number => {
  const cur = map.get(liquid) ?? 0;
  if (cur === Number.POSITIVE_INFINITY || cur <= EPSILON) {
    return 0;
  }
  const take = Math.min(cur, amount);
  const next = cur - take;
  if (next <= EPSILON) {
    map.delete(liquid);
  } else {
    map.set(liquid, next);
  }
  return take;
};

const addVehicleTankOverflowEntry = (s: SearchState, entry: VehicleTankOverflowState): void => {
  if (entry.remainingCount <= 0 || entry.volumeMicrolitres <= EPSILON) {
    return;
  }
  const existing = s.vehicleTankOverflow.find(
    (e) =>
      e.tankKey === entry.tankKey &&
      e.liquid === entry.liquid &&
      Math.abs(e.volumeMicrolitres - entry.volumeMicrolitres) <= EPSILON,
  );
  if (existing) {
    existing.remainingCount = addBounded(existing.remainingCount, entry.remainingCount);
  } else {
    s.vehicleTankOverflow.push({ ...entry });
  }
};

const compactVehicleTankOverflow = (s: SearchState): void => {
  let write = 0;
  for (const e of s.vehicleTankOverflow) {
    if (e.remainingCount > 0 && e.volumeMicrolitres > EPSILON) {
      s.vehicleTankOverflow[write] = e;
      write += 1;
    }
  }
  s.vehicleTankOverflow.length = write;
};

const minBoundedCopies = (a: number, b: number): number => {
  if (a === Number.POSITIVE_INFINITY) {
    return b;
  }
  return b === Number.POSITIVE_INFINITY ? a : Math.min(a, b);
};

const decrementBoundedCount = (entry: { remainingCount: number }, count: number): void => {
  if (entry.remainingCount !== Number.POSITIVE_INFINITY) {
    entry.remainingCount -= count;
  }
};

const debitSingleVehicleTankOverflowEntry = (
  e: VehicleTankOverflowState,
  rem: number,
  maxCopies: number,
  splitAdds: VehicleTankOverflowState[],
): { readonly nextRem: number; readonly copiesUsed: number } => {
  if (maxCopies <= 0 || rem <= EPSILON) {
    return { nextRem: rem, copiesUsed: 0 };
  }
  const avail = minBoundedCopies(e.remainingCount, maxCopies);
  if (avail === Number.POSITIVE_INFINITY) {
    return { nextRem: 0, copiesUsed: 0 };
  }
  let nextRem = rem;
  const fullCopies = Math.min(avail, Math.floor((nextRem + EPSILON) / e.volumeMicrolitres));
  let copiesUsed = 0;
  if (fullCopies > 0) {
    decrementBoundedCount(e, fullCopies);
    nextRem = Math.max(0, nextRem - fullCopies * e.volumeMicrolitres);
    copiesUsed += fullCopies;
  }
  if (nextRem > EPSILON && avail - copiesUsed > 0) {
    decrementBoundedCount(e, 1);
    const leftVol = Math.max(0, e.volumeMicrolitres - nextRem);
    if (leftVol > EPSILON) {
      splitAdds.push({ tankKey: e.tankKey, liquid: e.liquid, volumeMicrolitres: leftVol, remainingCount: 1 });
    }
    return { nextRem: 0, copiesUsed: copiesUsed + 1 };
  }
  return { nextRem, copiesUsed };
};

const vehicleTankKeySpecificity = (index: StaticReachabilityIndex, world: WorldSources, tankKey: string): number => {
  const sep = tankKey.indexOf(':');
  if (sep <= 0) {
    return 1;
  }
  const vIdx = Number(tankKey.slice(0, sep));
  const fitId = tankKey.slice(sep + 1);
  const veh = world.vehicles[vIdx];
  if (!veh) {
    return 1;
  }
  const fit = cachedVehicleFittingPlan(index, veh).find((f) => f.id === fitId);
  const vessel = fit ? index.registry.items.get(fit.part)?.vessel : undefined;
  if (!vessel) {
    return 1;
  }
  return vessel.accepts === 'any' ? Number.POSITIVE_INFINITY : vessel.accepts.length;
};

const orderTankEntriesForAccessibleDebit = (
  entries: VehicleTankOverflowState[],
  accessibleCopies: number,
  remNeed: number,
): VehicleTankOverflowState[] => {
  const asc = [...entries].sort((a, b) => {
    if (Math.abs(a.volumeMicrolitres - b.volumeMicrolitres) > EPSILON) {
      return a.volumeMicrolitres - b.volumeMicrolitres;
    }
    const aInf = a.remainingCount === Number.POSITIVE_INFINITY ? 1 : 0;
    const bInf = b.remainingCount === Number.POSITIVE_INFINITY ? 1 : 0;
    return aInf - bInf;
  });
  if (accessibleCopies === Number.POSITIVE_INFINITY || asc.length <= 1) {
    return asc;
  }
  let ascCap = 0;
  let left = accessibleCopies;
  for (const e of asc) {
    if (left <= 0) {
      break;
    }
    const take = e.remainingCount === Number.POSITIVE_INFINITY ? left : Math.min(e.remainingCount, left);
    ascCap = addBounded(ascCap, scaleAmount(e.volumeMicrolitres, take, MAX_LIQUID_MICROLITRES), MAX_LIQUID_MICROLITRES);
    left -= take;
  }
  if (ascCap + EPSILON >= remNeed) {
    return asc;
  }
  return [...entries].sort((a, b) => b.volumeMicrolitres - a.volumeMicrolitres);
};

const collectAccessibleVehicleTankDebitGroups = (
  env: InternalEnv,
  s: SearchState,
  liquid: string,
): {
  readonly tankKey: string;
  readonly spec: number;
  readonly accessible: number;
  readonly entries: VehicleTankOverflowState[];
}[] => {
  const byTank = new Map<string, VehicleTankOverflowState[]>();
  for (const e of s.vehicleTankOverflow) {
    if (e.remainingCount <= 0 || e.liquid !== liquid || e.volumeMicrolitres <= EPSILON) {
      continue;
    }
    const list = byTank.get(e.tankKey);
    if (list) {
      list.push(e);
    } else {
      byTank.set(e.tankKey, [e]);
    }
  }
  const groups: {
    readonly tankKey: string;
    readonly spec: number;
    readonly accessible: number;
    readonly entries: VehicleTankOverflowState[];
  }[] = [];
  for (const [tankKey, entries] of byTank) {
    const accessible = mountedTankAccessibleCountForKey(env, s, tankKey);
    if (accessible > 0) {
      groups.push({ tankKey, spec: vehicleTankKeySpecificity(env.index, env.world, tankKey), accessible, entries });
    }
  }
  groups.sort((a, b) => {
    if (b.spec !== a.spec) {
      return b.spec > a.spec ? 1 : -1;
    }
    return compareCodeUnits(a.tankKey, b.tankKey);
  });
  return groups;
};

const debitVehicleTankOverflowGroup = (params: {
  readonly entries: VehicleTankOverflowState[];
  readonly accessible: number;
  readonly initialRem: number;
  readonly splitAdds: VehicleTankOverflowState[];
}): number => {
  const { entries, accessible, initialRem, splitAdds } = params;
  let rem = initialRem;
  let remAccessible = accessible;
  for (const e of orderTankEntriesForAccessibleDebit(entries, accessible, rem)) {
    if (rem <= EPSILON || remAccessible <= 0) {
      break;
    }
    const { nextRem, copiesUsed } = debitSingleVehicleTankOverflowEntry(e, rem, remAccessible, splitAdds);
    rem = nextRem;
    if (remAccessible !== Number.POSITIVE_INFINITY) {
      remAccessible = Math.max(0, remAccessible - copiesUsed);
    }
  }
  return rem;
};

const debitVehicleTankOverflow = (env: InternalEnv, s: SearchState, liquid: string, amount: number): number => {
  if (amount <= EPSILON || s.vehicleTankOverflow.length === 0) {
    return 0;
  }
  let rem = amount;
  const splitAdds: VehicleTankOverflowState[] = [];
  for (const g of collectAccessibleVehicleTankDebitGroups(env, s, liquid)) {
    if (rem <= EPSILON) {
      break;
    }
    rem = debitVehicleTankOverflowGroup({ entries: g.entries, accessible: g.accessible, initialRem: rem, splitAdds });
  }
  compactVehicleTankOverflow(s);
  for (const add of splitAdds) {
    addVehicleTankOverflowEntry(s, add);
  }
  return Math.max(0, amount - rem);
};

const debitTransferableLiquid = (env: InternalEnv, s: SearchState, liquid: string, amount: number): void => {
  if (amount <= EPSILON) {
    return;
  }
  if (s.infinitePourableLiquids.has(liquid)) {
    recordReplenishingLiquidDrain(env, s, liquid, amount);
    return;
  }
  const rem = amount - debitFiniteLiquidPool(s.pourableLiquids, liquid, amount);
  if (rem > EPSILON) {
    let trackedBefore = 0;
    for (const e of s.vehicleTankOverflow) {
      if (e.liquid === liquid && e.remainingCount > 0 && e.volumeMicrolitres > EPSILON) {
        trackedBefore = addBounded(
          trackedBefore,
          scaleAmount(e.volumeMicrolitres, e.remainingCount, MAX_LIQUID_MICROLITRES),
          MAX_LIQUID_MICROLITRES,
        );
      }
    }
    const untrackedBefore = Math.max(0, (s.vehicleTankLiquids.get(liquid) ?? 0) - trackedBefore);
    const trackedTaken = debitVehicleTankOverflow(env, s, liquid, rem);
    const extraUntracked = Math.min(Math.max(0, rem - trackedTaken), untrackedBefore);
    const totalTankTaken = trackedTaken + extraUntracked;
    if (totalTankTaken > EPSILON) {
      debitFiniteLiquidPool(s.vehicleTankLiquids, liquid, totalTankTaken);
    }
  }
  syncLiquidStockKey(s, liquid);
};

const applyPowerResult = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly res: PowerWitnessRunResult;
  readonly coneLiquids: ReadonlySet<string>;
  readonly prevTransferableLiquids: ReadonlyMap<string, number>;
}): void => {
  const { env, s, res, coneLiquids, prevTransferableLiquids } = params;
  s.powerGenFuel.clear();
  for (const [k, v] of res.nextGenOwnFuelLitres) {
    s.powerGenFuel.set(k, v <= EPSILON ? 0 : v);
  }
  s.powerBatWh.clear();
  for (const [k, v] of res.nextBatteryStoredWh) {
    s.powerBatWh.set(k, v <= EPSILON ? 0 : v);
  }
  for (const liq of coneLiquids) {
    const prev = prevTransferableLiquids.get(liq) ?? 0;
    if (prev <= EPSILON || prev === Number.POSITIVE_INFINITY) {
      continue;
    }
    const next = res.nextLiquidVolumeMicrolitres.get(liq) ?? 0;
    const spent = prev - next;
    if (spent > EPSILON) {
      debitTransferableLiquid(env, s, liq, spent);
    }
  }
};

const cloneNestedBinMap = <T extends object>(map: ReadonlyMap<string, readonly T[]>): Map<string, T[]> => {
  if (map.size === 0) {
    return new Map();
  }
  const out = new Map<string, T[]>();
  for (const [k, list] of map) {
    out.set(
      k,
      list.map((b) => ({ ...b })),
    );
  }
  return out;
};

const cloneIgniterCycleMap = (
  map: ReadonlyMap<string, { readonly used: number; readonly perCopy: number }>,
): Map<string, { readonly used: number; readonly perCopy: number }> => {
  if (map.size === 0) {
    return new Map();
  }
  const out = new Map<string, { readonly used: number; readonly perCopy: number }>();
  for (const [k, v] of map) {
    out.set(k, { used: v.used, perCopy: v.perCopy });
  }
  return out;
};

const cloneSearchState = (s: SearchState): SearchState => ({
  stock: new Map(s.stock),
  pourableLiquids: new Map(s.pourableLiquids),
  infinitePourableLiquids: new Set(s.infinitePourableLiquids),
  vehicleTankLiquids: new Map(s.vehicleTankLiquids),
  vehicleTankOverflow: s.vehicleTankOverflow.length === 0 ? [] : s.vehicleTankOverflow.map((e) => ({ ...e })),
  openedVehicleTanks:
    s.openedVehicleTanks.size === 0
      ? new Map()
      : new Map([...s.openedVehicleTanks].map(([k, v]) => [k, cloneOpenedVehicleTankState(v)])),
  sealedFilledVessels: s.sealedFilledVessels.length === 0 ? [] : s.sealedFilledVessels.map((b) => ({ ...b })),
  freedSealedEmpty: new Map(s.freedSealedEmpty),
  extraEmptyVessels: new Map(s.extraEmptyVessels),
  extraServiceableEmptyVessels: new Map(s.extraServiceableEmptyVessels),
  drainedReplenishingLiquid: new Map(s.drainedReplenishingLiquid),
  usedIgniterCycles: cloneIgniterCycleMap(s.usedIgniterCycles),
  repairedBrokenFilled: new Set(s.repairedBrokenFilled),
  recoveredEmbeddedLiquids: new Set(s.recoveredEmbeddedLiquids),
  fixedKeyedDoorCaps: new Map(s.fixedKeyedDoorCaps),
  consumableCells: cloneNestedBinMap(s.consumableCells),
  powerGenFuel: new Map(s.powerGenFuel),
  powerBatWh: new Map(s.powerBatWh),
  repairedPowerNodes: new Set(s.repairedPowerNodes),
  repairedGenFurniture: new Set(s.repairedGenFurniture),
  genOverflowUsed: new Map(s.genOverflowUsed),
  rolls: new Map(s.rolls),
  pendingGroupCounts: new Map(s.pendingGroupCounts),
  committedChoiceCounts: new Map(s.committedChoiceCounts),
  ...(s.allCommittedPicks ? { allCommittedPicks: new Map(s.allCommittedPicks) } : {}),
  removedBlockers: new Map(s.removedBlockers),
  unlockedConditionals: new Map(s.unlockedConditionals),
  embeddedDonors:
    s.embeddedDonors.length === 0
      ? []
      : s.embeddedDonors.map((d) => ({
          ...d,
          ...(d.vesselFill ? { vesselFill: { ...d.vesselFill } } : {}),
        })),
  brokenFilledVessels: s.brokenFilledVessels.length === 0 ? [] : s.brokenFilledVessels.map((b) => ({ ...b })),
  damagedItems: cloneNestedBinMap(s.damagedItems),
  pristineItems: new Map(s.pristineItems),
  damagedFurniture: cloneNestedBinMap(s.damagedFurniture),
  damagedBlocks: cloneNestedBinMap(s.damagedBlocks),
  learnedRecipes: new Set(s.learnedRecipes),
  ...(s.dropDamagedOnSpend ? { dropDamagedOnSpend: s.dropDamagedOnSpend } : {}),
  ...(s.serviceConditionItems ? { serviceConditionItems: s.serviceConditionItems } : {}),
});

const pushPowerAndServiceSerialization = (s: SearchState, parts: string[]): void => {
  if (s.powerGenFuel.size > 0) {
    parts.push(
      `gf:${[...s.powerGenFuel.entries()]
        .sort((a, b) => compareCodeUnits(a[0], b[0]))
        .map(([k, v]) => `${k}=${canonNum(v)}`)
        .join(',')}`,
    );
  }
  if (s.powerBatWh.size > 0) {
    parts.push(
      `bw:${[...s.powerBatWh.entries()]
        .sort((a, b) => compareCodeUnits(a[0], b[0]))
        .map(([k, v]) => `${k}=${canonNum(v)}`)
        .join(',')}`,
    );
  }
  if (s.repairedPowerNodes.size > 0) {
    parts.push(`rp:${[...s.repairedPowerNodes].sort(compareCodeUnits).join(',')}`);
  }
  if (s.repairedGenFurniture.size > 0) {
    parts.push(`rgf:${[...s.repairedGenFurniture].sort(compareCodeUnits).join(',')}`);
  }
  pushIfNonEmptyPart(parts, 'gou:', serializePositiveNumericMap(s.genOverflowUsed, EPSILON, true));
};

const pushIfNonEmptyPart = (parts: string[], prefix: string, value: string): void => {
  if (value) {
    parts.push(`${prefix}${value}`);
  }
};

const serializePositiveNumericMap = (
  map: ReadonlyMap<string, number>,
  threshold: number,
  canonicalize: boolean,
): string => {
  if (map.size === 0) {
    return '';
  }
  const keys: string[] = [];
  for (const [k, v] of map) {
    if (v > threshold) {
      keys.push(k);
    }
  }
  if (keys.length === 0) {
    return '';
  }
  keys.sort(compareCodeUnits);
  const out = new Array<string>(keys.length);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i]!;
    const v = map.get(k)!;
    out[i] = `${k}=${canonicalize ? canonNum(v) : v}`;
  }
  return out.join(',');
};

const formatDonorVesselFill = (vf: EmbeddedDonorVesselFill | undefined): string => {
  if (!vf) {
    return '';
  }
  let tag = 'S';
  if (vf.broken) {
    tag = 'B';
  } else if (vf.pourable) {
    tag = 'P';
  }
  return `/${tag}:${vf.liquid}=${canonNum(vf.volumeMicrolitres)}`;
};

const serializeFilledVesselStates = (entries: readonly BrokenFilledVesselState[], canonicalize: boolean): string =>
  entries.length === 0
    ? ''
    : entries
        .filter((b) => b.remainingCount > 0)
        .map(
          (b) =>
            `${b.item}:${b.liquid}=${canonicalize ? canonNum(b.volumeMicrolitres) : b.volumeMicrolitres}*${b.remainingCount}`,
        )
        .sort(compareCodeUnits)
        .join(';');

const serializeEmbeddedDonors = (donors: readonly EmbeddedDonorState[]): string =>
  donors.length === 0
    ? ''
    : donors
        .filter((d) => d.remainingCount > 0)
        .map(
          (d) =>
            `${d.item}:${d.remainingCount}@${canonNum(d.burnShare)}${formatDonorVesselFill(d.vesselFill)}[${d.liquids.map((l) => `${l.liquid}=${l.volumeMicrolitres}`).join(',')}]`,
        )
        .sort(compareCodeUnits)
        .join(';');

const serializePositiveNumberKeyMap = (map: ReadonlyMap<number, number>): string =>
  map.size === 0
    ? ''
    : [...map.entries()]
        .filter(([, v]) => v > 0)
        .sort((a, b) => a[0] - b[0])
        .map(([k, v]) => `${k}=${v}`)
        .join(',');

const pushDonorAndVesselSerialization = (s: SearchState, parts: string[]): void => {
  pushIfNonEmptyPart(parts, 'em:', serializeEmbeddedDonors(s.embeddedDonors));
  pushIfNonEmptyPart(parts, 'bfv:', serializeFilledVesselStates(s.brokenFilledVessels, false));
  pushIfNonEmptyPart(parts, 'pl:', serializePositiveNumericMap(s.pourableLiquids, EPSILON, true));
  if (s.infinitePourableLiquids.size > 0) {
    parts.push(`ipl:${[...s.infinitePourableLiquids].sort(compareCodeUnits).join(',')}`);
  }
  pushIfNonEmptyPart(parts, 'vl:', serializePositiveNumericMap(s.vehicleTankLiquids, EPSILON, true));
  if (s.vehicleTankOverflow.length > 0) {
    const vto = s.vehicleTankOverflow
      .filter((e) => e.remainingCount > 0 && e.volumeMicrolitres > EPSILON)
      .map((e) => `${e.tankKey}:${e.liquid}@${canonNum(e.volumeMicrolitres)}*${e.remainingCount}`)
      .sort(compareCodeUnits)
      .join(';');
    pushIfNonEmptyPart(parts, 'vto:', vto);
  }
  if (s.openedVehicleTanks.size > 0) {
    const ovt = [...s.openedVehicleTanks.entries()]
      .filter(
        ([, v]) =>
          v.opened > 0 ||
          v.peeledOpened > 0 ||
          (v.ownerPeeledAfterOpen !== undefined && Object.values(v.ownerPeeledAfterOpen).some((c) => c > 0)),
      )
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([k, v]) => `${k}=${serializeOpenedVehicleTankState(v)}`)
      .join(',');
    pushIfNonEmptyPart(parts, 'ovt:', ovt);
  }
  pushIfNonEmptyPart(parts, 'sfv:', serializeFilledVesselStates(s.sealedFilledVessels, true));
  pushIfNonEmptyPart(parts, 'fse:', serializePositiveNumericMap(s.freedSealedEmpty, 0, false));
  pushIfNonEmptyPart(parts, 'eev:', serializePositiveNumericMap(s.extraEmptyVessels, 0, false));
  pushIfNonEmptyPart(parts, 'esev:', serializePositiveNumericMap(s.extraServiceableEmptyVessels, 0, false));
  pushIfNonEmptyPart(parts, 'drl:', serializePositiveNumericMap(s.drainedReplenishingLiquid, EPSILON, true));
  if (s.usedIgniterCycles.size > 0) {
    const uic = [...s.usedIgniterCycles.entries()]
      .filter(([, v]) => v.used > 0)
      .sort((a, b) => compareCodeUnits(a[0], b[0]))
      .map(([k, v]) => `${k}=${v.used}`)
      .join(',');
    pushIfNonEmptyPart(parts, 'uic:', uic);
  }
  if (s.repairedBrokenFilled.size > 0) {
    parts.push(`rbf:${[...s.repairedBrokenFilled].sort(compareCodeUnits).join(',')}`);
  }
  if (s.recoveredEmbeddedLiquids.size > 0) {
    parts.push(`rel:${[...s.recoveredEmbeddedLiquids].sort(compareCodeUnits).join(',')}`);
  }
  pushIfNonEmptyPart(parts, 'fkdc:', serializePositiveNumericMap(s.fixedKeyedDoorCaps, 0, false));
  pushIfNonEmptyPart(parts, 'rb:', serializePositiveNumberKeyMap(s.removedBlockers));
  pushIfNonEmptyPart(parts, 'uc:', serializePositiveNumberKeyMap(s.unlockedConditionals));
};

const serializeSearchState = (s: SearchState, trackedGroups: ReadonlySet<string>): string => {
  const parts: string[] = [];
  parts.push(serializePositiveNumericMap(s.stock, EPSILON, true));
  if (s.consumableCells.size > 0) {
    parts.push(
      `cc:${[...s.consumableCells.entries()]
        .sort((a, b) => compareCodeUnits(a[0], b[0]))
        .map(([k, list]) => `${k}=${list.map((b) => `${cellBinIdentityKey(b)}:${b.count}`).join('+')}`)
        .join(';')}`,
    );
  }
  pushPowerAndServiceSerialization(s, parts);
  if (s.rolls.size > 0) {
    parts.push(
      `r:${[...s.rolls.entries()]
        .filter(([, v]) => v > 0)
        .sort((a, b) => compareCodeUnits(a[0], b[0]))
        .map(([k, v]) => `${k}=${v}`)
        .join(',')}`,
    );
  }
  if (s.pendingGroupCounts.size > 0) {
    parts.push(
      `pg:${[...s.pendingGroupCounts.entries()]
        .filter(([, v]) => v > 0)
        .sort((a, b) => compareCodeUnits(a[0], b[0]))
        .map(([k, v]) => `${k}=${v}`)
        .join(',')}`,
    );
  }
  if (trackedGroups.size > 0 && s.committedChoiceCounts.size > 0) {
    const ch = [...s.committedChoiceCounts.entries()]
      .filter(([, v]) => v > 0)
      .sort((a, b) => compareCodeUnits(a[0], b[0]))
      .map(([k, v]) => `${k}=${v}`)
      .join(',');
    if (ch) {
      parts.push(`ch:${ch}`);
    }
  }
  pushDonorAndVesselSerialization(s, parts);
  if (s.damagedItems.size > 0) {
    parts.push(
      `di:${[...s.damagedItems.entries()]
        .sort((a, b) => compareCodeUnits(a[0], b[0]))
        .map(([k, list]) => `${k}=${list.map(formatDamagedItemBin).sort(compareCodeUnits).join('+')}`)
        .join(';')}`,
    );
  }
  if (s.pristineItems.size > 0) {
    parts.push(
      `pr:${[...s.pristineItems.entries()]
        .filter(([, v]) => v > 0)
        .sort((a, b) => compareCodeUnits(a[0], b[0]))
        .map(([k, v]) => `${k}=${canonNum(v)}`)
        .join(',')}`,
    );
  }
  if (s.damagedFurniture.size > 0) {
    parts.push(
      `df:${[...s.damagedFurniture.entries()]
        .sort((a, b) => compareCodeUnits(a[0], b[0]))
        .map(([k, list]) => `${k}=${list.map((b) => `${canonNum(b.damage)}:${b.count}`).join('+')}`)
        .join(';')}`,
    );
  }
  if (s.damagedBlocks.size > 0) {
    parts.push(
      `db:${[...s.damagedBlocks.entries()]
        .sort((a, b) => compareCodeUnits(a[0], b[0]))
        .map(([k, list]) => `${k}=${list.map((b) => `${canonNum(b.damage)}:${b.count}`).join('+')}`)
        .join(';')}`,
    );
  }
  if (s.learnedRecipes.size > 0) {
    parts.push(`lr:${[...s.learnedRecipes].sort(compareCodeUnits).join(',')}`);
  }
  return parts.join('|');
};

// ---- Recipe combination enumeration up to RECIPE_COMBINATION_CAP ----

const addMergedAmounts = (entries: readonly ResourceAmount[]): ResourceAmount[] => {
  const merged = new Map<string, number>();
  for (const entry of entries) {
    if (entry.amount <= 0) {
      continue;
    }
    merged.set(entry.key, addBounded(merged.get(entry.key) ?? 0, entry.amount, MAX_LIQUID_MICROLITRES));
  }
  return [...merged.entries()].sort((a, b) => compareCodeUnits(a[0], b[0])).map(([key, amount]) => ({ key, amount }));
};

const collectGroupAlternatives = (
  group: RecipeDef['components'][number],
  state: ConstructiveClosureView,
): ResourceAmount[] => {
  const alts: ResourceAmount[] = [];
  for (const alt of group) {
    if ('item' in alt) {
      if (state.items.has(alt.item) && alt.count > 0) {
        alts.push({ key: `${ITEM_PFX}${alt.item}`, amount: alt.count });
      }
    } else if (state.filledLiquids.has(alt.liquid) && alt.volumeMicrolitres > 0) {
      alts.push({ key: `${LIQ_PFX}${alt.liquid}`, amount: alt.volumeMicrolitres });
    }
  }
  return alts;
};

const appendCombinationGroup = (
  combos: readonly ResourceAmount[][],
  alts: readonly ResourceAmount[],
  alreadyTruncated: boolean,
): { readonly next: ResourceAmount[][]; readonly truncated: boolean } => {
  const next: ResourceAmount[][] = [];
  let truncated = alreadyTruncated;
  for (const prefix of combos) {
    for (const alt of alts) {
      if (next.length >= RECIPE_COMBO_LIMIT) {
        truncated = true;
        break;
      }
      next.push([...prefix, alt]);
    }
    if (truncated) {
      break;
    }
  }
  return { next, truncated };
};

const expandRecipeCombinations = (
  recipe: RecipeDef,
  state: ConstructiveClosureView,
): { readonly combos: ResourceAmount[][]; readonly truncated: boolean } | undefined => {
  const groupChoices: ResourceAmount[][] = [];
  for (const group of recipe.components) {
    const alts = collectGroupAlternatives(group, state);
    if (alts.length === 0) {
      return undefined;
    }
    groupChoices.push(alts);
  }
  let combos: ResourceAmount[][] = [[]];
  let truncated = false;
  for (const alts of groupChoices) {
    ({ next: combos, truncated } = appendCombinationGroup(combos, alts, truncated));
  }
  return { combos: combos.map(addMergedAmounts), truncated };
};

// ---- Live power witness, workstation, and quality evaluation on SearchState ----

const witnessesForFurniture = (state: ConstructiveClosureView, furnId: string): readonly PowerGridWitness[] =>
  state.power.witnessesByFurniture?.get(furnId) ?? [];

interface CompiledWitnessMeta {
  readonly choiceChecks: readonly { readonly key: string; readonly minCount: number }[];
  readonly reqCounts: readonly (readonly [string, number])[];
  readonly reqChecks: readonly { readonly prodKey: string; readonly need: number }[];
  readonly nodeCounts: readonly (readonly [string, number])[];
}

const witnessMetaCache = new WeakMap<PowerGridWitness, CompiledWitnessMeta>();

const compiledWitnessMeta = (witness: PowerGridWitness): CompiledWitnessMeta => {
  let meta = witnessMetaCache.get(witness);
  if (meta) {
    return meta;
  }
  const choiceChecks = witness.exclusiveChoices.map((tag) => ({
    key: choiceCountKey(tag.group, tag.variant),
    minCount: tag.minCount ?? 1,
  }));
  const reqMap = new Map<string, number>();
  for (const entId of witness.requiredCraftedEntities) {
    reqMap.set(entId, (reqMap.get(entId) ?? 0) + 1);
  }
  const reqCounts = [...reqMap.entries()];
  const reqChecks = reqCounts.map(([entId, need]) => ({ prodKey: `${PROD_FURN_PFX}${entId}`, need }));
  const nodeMap = new Map<string, number>();
  for (const n of witness.nodes) {
    nodeMap.set(n.furniture, (nodeMap.get(n.furniture) ?? 0) + 1);
  }
  meta = {
    choiceChecks,
    reqCounts,
    reqChecks,
    nodeCounts: [...nodeMap.entries()],
  };
  witnessMetaCache.set(witness, meta);
  return meta;
};

const unrepairedServiceNodes = (s: SearchState, witness: PowerGridWitness): readonly PowerWitnessServiceNode[] =>
  witness.requiredServiceNodes.length === 0
    ? []
    : witness.requiredServiceNodes.filter((sn) => !s.repairedPowerNodes.has(sn.nodeId));

const mergeMaxLevels = (dst: Record<string, number>, src: Readonly<Record<string, number>>): void => {
  for (const [key, lvl] of Object.entries(src)) {
    if (lvl > (dst[key] ?? 0)) {
      dst[key] = lvl;
    }
  }
};

const collectUnrepairedServiceNeeds = (
  unrepaired: readonly PowerWitnessServiceNode[],
): {
  readonly partNeeds: Map<string, number>;
  readonly partReqs: Map<string, number[]>;
  readonly qualities: Record<string, number>;
  readonly skills: Record<string, number>;
} => {
  const partNeeds = new Map<string, number>();
  const allReqs: ServicePartRequirement[] = [];
  const qualities: Record<string, number> = {};
  const skills: Record<string, number> = {};
  for (const sn of unrepaired) {
    for (const part of sn.parts) {
      partNeeds.set(part, (partNeeds.get(part) ?? 0) + 1);
    }
    allReqs.push(...sn.partRequirements);
    mergeMaxLevels(qualities, sn.qualities);
    mergeMaxLevels(skills, sn.skills);
  }
  return { partNeeds, partReqs: groupPartRequirements(allReqs), qualities, skills };
};

const usableStateToolCopyCount = (s: SearchState, itemId: string): number =>
  usableToolCopyCount(
    s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0,
    s.damagedItems.get(itemId),
    s.pristineItems.get(itemId),
  );

const usableStateToolCopiesAfterParts = (params: {
  readonly s: SearchState;
  readonly itemId: string;
  readonly partNeeds: ReadonlyMap<string, number> | undefined;
  readonly partReqs?: ReadonlyMap<string, readonly number[]> | undefined;
}): number => {
  const { s, itemId, partNeeds, partReqs } = params;
  const reservedTotal = partNeeds?.get(itemId) ?? 0;
  const mins = partReqs?.get(itemId);
  const reservedUsable = mins ? mins.filter((m) => m > 0).length : 0;
  return usableToolCopiesAfterParts({
    total: s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0,
    damagedBins: s.damagedItems.get(itemId),
    explicitPristine: s.pristineItems.get(itemId),
    reservedTotal,
    reservedUsable,
  });
};

const stockHasServiceQualityItem = (params: {
  readonly index: StaticReachabilityIndex;
  readonly s: SearchState;
  readonly partNeeds: ReadonlyMap<string, number>;
  readonly partReqs?: ReadonlyMap<string, readonly number[]> | undefined;
  readonly quality: string;
  readonly level: number;
  readonly allowBrokenTools?: boolean | undefined;
}): boolean => {
  const { index, s, partNeeds, partReqs, quality, level, allowBrokenTools = false } = params;
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (entry.level < level) {
      continue;
    }
    if (allowBrokenTools) {
      const have = s.stock.get(`${ITEM_PFX}${entry.item}`) ?? 0;
      if (have === Number.POSITIVE_INFINITY || have - (partNeeds.get(entry.item) ?? 0) >= 1) {
        return true;
      }
      continue;
    }
    if (usableStateToolCopiesAfterParts({ s, itemId: entry.item, partNeeds, partReqs }) >= 1) {
      return true;
    }
  }
  return false;
};

const isZeroResourceWitnessReadyAfterParts = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly witness: PowerGridWitness;
  readonly partNeeds: ReadonlyMap<string, number>;
}): boolean => {
  const { env, s, witness, partNeeds } = params;
  if (!(witness.isZeroPowerResourceInfinite && unrepairedServiceNodes(s, witness).length === 0)) {
    return false;
  }
  const meta = compiledWitnessMeta(witness);
  for (const check of meta.choiceChecks) {
    if ((s.committedChoiceCounts.get(check.key) ?? 0) < check.minCount) {
      return false;
    }
  }
  for (const check of meta.reqChecks) {
    if ((s.stock.get(check.prodKey) ?? 0) < check.need) {
      return false;
    }
  }
  if (witness.cablesNeeded > 0 && cablesAvailableAfterPartNeeds(env.index, s.stock, partNeeds) < witness.cablesNeeded) {
    return false;
  }
  for (const [nodeFurnId, need] of meta.nodeCounts) {
    if (survivingPowerFurnCount(env.index, env.cone, s.stock, nodeFurnId) < need) {
      return false;
    }
  }
  return true;
};

const isServiceQualityWorkstationReady = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly partNeeds: ReadonlyMap<string, number>;
  readonly fId: string;
  readonly quality: string;
  readonly level: number;
}): boolean => {
  const { env, s, partNeeds, fId, quality, level } = params;
  const { index, state } = env;
  if (furnCount(s.stock, fId) < 1) {
    return false;
  }
  const def = index.registry.furniture.get(fId);
  if (!(def?.workstation && (def.workstation.qualities[quality] ?? 0) >= level)) {
    return false;
  }
  if (!isMachine(def) || hasUnconditionalInfinitePower(state, fId)) {
    return true;
  }
  return witnessesForFurniture(state, fId).some((witness) =>
    isZeroResourceWitnessReadyAfterParts({ env, s, witness, partNeeds }),
  );
};

const stockHasServiceQualityWorkstation = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly partNeeds: ReadonlyMap<string, number>;
  readonly quality: string;
  readonly level: number;
  readonly excludeFurniture?: string | undefined;
}): boolean => {
  const { env, s, partNeeds, quality, level, excludeFurniture } = params;
  for (const furnIds of env.index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      if (fId !== excludeFurniture && isServiceQualityWorkstationReady({ env, s, partNeeds, fId, quality, level })) {
        return true;
      }
    }
  }
  return false;
};

const stockMeetsServiceQualitiesAfterParts = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly partNeeds: ReadonlyMap<string, number>;
  readonly partReqs?: ReadonlyMap<string, readonly number[]> | undefined;
  readonly qualities: Readonly<Record<string, number>>;
  readonly excludeFurniture?: string | undefined;
  readonly allowBrokenTools?: boolean | undefined;
}): boolean => {
  const { env, s, partNeeds, partReqs, qualities, excludeFurniture, allowBrokenTools } = params;
  for (const [quality, level] of Object.entries(qualities)) {
    const met =
      stockHasServiceQualityItem({ index: env.index, s, partNeeds, partReqs, quality, level, allowBrokenTools }) ||
      stockHasServiceQualityWorkstation({ env, s, partNeeds, quality, level, excludeFurniture });
    if (!met) {
      return false;
    }
  }
  return true;
};

const cablesAvailableAfterPartNeeds = (
  index: StaticReachabilityIndex,
  stock: ReadonlyMap<string, number>,
  partNeeds: ReadonlyMap<string, number>,
): number => {
  let total = 0;
  for (const cableId of index.cableItems) {
    const qty = stock.get(`${ITEM_PFX}${cableId}`) ?? 0;
    if (qty === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += Math.max(0, qty - (partNeeds.get(cableId) ?? 0));
  }
  return total;
};

const hasInfiniteDamagedBin = (bins: readonly { readonly count: number }[] | undefined): boolean =>
  bins?.some((b) => b.count === Number.POSITIVE_INFINITY) ?? false;

const snapshotPristineBeforeInfiniteDamage = (s: SearchState, itemId: string, prevStock?: number): void => {
  const existingBins = s.damagedItems.get(itemId);
  if (hasInfiniteDamagedBin(existingBins)) {
    return;
  }
  const total = prevStock ?? s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0;
  const existingPristine = explicitPristineItemCount(total, existingBins, s.pristineItems, itemId);
  if (existingPristine > 0) {
    s.pristineItems.set(itemId, existingPristine);
  }
};

const addPristineItemIfTracked = (s: SearchState, itemId: string, delta: number): void => {
  if (delta <= 0 || !hasInfiniteDamagedBin(s.damagedItems.get(itemId))) {
    return;
  }
  const cur = s.pristineItems.get(itemId) ?? 0;
  if (cur === Number.POSITIVE_INFINITY) {
    return;
  }
  s.pristineItems.set(itemId, addBounded(cur, delta));
};

const spendPristineItemIfTracked = (s: SearchState, itemId: string, amount: number): boolean => {
  if (amount <= 0 || !hasInfiniteDamagedBin(s.damagedItems.get(itemId))) {
    return true;
  }
  const cur = s.pristineItems.get(itemId) ?? 0;
  if (cur === Number.POSITIVE_INFINITY) {
    return true;
  }
  if (cur < amount) {
    return false;
  }
  const next = cur - amount;
  if (next <= 0) {
    s.pristineItems.delete(itemId);
  } else {
    s.pristineItems.set(itemId, next);
  }
  return true;
};

const explicitPristineItemCount = (
  total: number,
  bins: readonly DamagedItemBin[] | undefined,
  pristineItems: ReadonlyMap<string, number>,
  itemId: string,
): number => {
  if (total <= 0) {
    return 0;
  }
  let finiteDamaged = 0;
  let hasInfDamaged = false;
  for (const b of bins ?? []) {
    if (b.count === Number.POSITIVE_INFINITY) {
      hasInfDamaged = true;
    } else {
      finiteDamaged += b.count;
    }
  }
  if (hasInfDamaged) {
    return pristineItems.get(itemId) ?? 0;
  }
  if (total === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(0, total - finiteDamaged);
};

const collectAvailableItemConditions = (
  total: number,
  bins: readonly DamagedItemBin[],
  explicitPristine?: number | undefined,
): { readonly cond: number; readonly maxInc: boolean; count: number }[] | 'infinite-pristine' => {
  let hasInfDamaged = false;
  let finiteDamaged = 0;
  const available: { readonly cond: number; readonly maxInc: boolean; count: number }[] = [];
  for (const b of bins) {
    if (b.count === Number.POSITIVE_INFINITY) {
      hasInfDamaged = true;
    } else {
      finiteDamaged += b.count;
    }
    available.push({ cond: binUpperCondition(b), maxInc: binMaxInclusive(b), count: b.count });
  }
  if (hasInfDamaged) {
    const pristine = explicitPristine ?? 0;
    if (pristine === Number.POSITIVE_INFINITY) {
      return 'infinite-pristine';
    }
    if (pristine > 0) {
      available.push({ cond: 1, maxInc: true, count: pristine });
    }
    return available;
  }
  if (total === Number.POSITIVE_INFINITY) {
    return 'infinite-pristine';
  }
  const pristine = Math.max(0, total - finiteDamaged);
  if (pristine > 0) {
    available.push({ cond: 1, maxInc: true, count: pristine });
  }
  return available;
};

const stockMeetsItemConditionReqs = (s: SearchState, itemId: string, minConditions: readonly number[]): boolean => {
  if (minConditions.length === 0) {
    return true;
  }
  const total = s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0;
  if (total < minConditions.length) {
    return false;
  }
  const bins = (s.damagedItems.get(itemId) ?? []).filter((b) => b.count > 0);
  if (bins.length === 0) {
    return true;
  }
  const available = collectAvailableItemConditions(total, bins, s.pristineItems.get(itemId));
  if (available === 'infinite-pristine') {
    return true;
  }
  available.sort((a, b) => b.cond - a.cond || Number(b.maxInc) - Number(a.maxInc));
  let idx = 0;
  for (const reqMin of minConditions) {
    while (idx < available.length && available[idx]!.count <= 0) {
      idx += 1;
    }
    if (idx >= available.length || !conditionMeetsMinimum(available[idx]!.cond, reqMin, available[idx]!.maxInc)) {
      return false;
    }
    if (available[idx]!.count !== Number.POSITIVE_INFINITY) {
      available[idx]!.count -= 1;
    }
  }
  return true;
};

const upperBoundAtMost = (aCond: number, aInc: boolean, bCond: number, bInc: boolean): boolean =>
  aCond < bCond || (aCond === bCond && (!aInc || bInc));

const decrementDamagedBinEntry = (
  map: Map<string, DamagedItemBin[]>,
  itemId: string,
  list: DamagedItemBin[],
  bin: DamagedItemBin,
): void => {
  if (bin.count === Number.POSITIVE_INFINITY) {
    return;
  }
  bin.count -= 1;
  if (bin.count <= 0) {
    const kept = list.filter((b) => b.count > 0);
    if (kept.length === 0) {
      map.delete(itemId);
    } else {
      map.set(itemId, kept);
    }
  }
};

const hasPristineCopyAvailable = (
  total: number,
  list: readonly DamagedItemBin[],
  explicitPristine?: number | undefined,
): boolean => {
  if (hasInfiniteDamagedBin(list)) {
    return (explicitPristine ?? 0) >= 1;
  }
  if (total === Number.POSITIVE_INFINITY) {
    return true;
  }
  let totalDamaged = 0;
  for (const bin of list) {
    totalDamaged = addBounded(totalDamaged, bin.count);
  }
  return total - totalDamaged >= 1;
};

const MAX_ITEM_SPEND_BRANCHES = 16;

interface NonCellSpendCandidate {
  readonly bin: DamagedItemBin | undefined;
  readonly condMin: number;
  readonly condMax: number;
  readonly maxInc: boolean;
}

const nonCellCandidateDominates = (
  a: NonCellSpendCandidate,
  b: NonCellSpendCandidate,
  ignoreLowCond: boolean,
): boolean =>
  upperBoundAtMost(a.condMax, a.maxInc, b.condMax, b.maxInc) &&
  (ignoreLowCond ||
    (a.condMin >= b.condMin && conditionSupportContainedIn(a.bin?.conditionSupport, b.bin?.conditionSupport)));

const filterParetoMinimalNonCellCandidates = (
  qualifying: readonly NonCellSpendCandidate[],
  ignoreLowCond: boolean,
): NonCellSpendCandidate[] => {
  if (qualifying.length <= 1) {
    return [...qualifying];
  }
  const kept: NonCellSpendCandidate[] = [];
  for (let i = 0; i < qualifying.length; i += 1) {
    const cand = qualifying[i]!;
    const dominated = qualifying.some(
      (other, j) =>
        i !== j &&
        nonCellCandidateDominates(other, cand, ignoreLowCond) &&
        (!nonCellCandidateDominates(cand, other, ignoreLowCond) || j < i),
    );
    if (!dominated) {
      kept.push(cand);
    }
  }
  return kept;
};

const paretoMinimalQualifyingNonCellCandidates = (params: {
  readonly total: number;
  readonly list: readonly DamagedItemBin[];
  readonly explicitPristine?: number | undefined;
  readonly minCondition: number;
  readonly ignoreLowCond: boolean;
}): NonCellSpendCandidate[] => {
  const { total, list, explicitPristine, minCondition, ignoreLowCond } = params;
  const qualifying: NonCellSpendCandidate[] = [];
  for (const bin of list) {
    if (bin.count > 0 && conditionMeetsMinimum(binUpperCondition(bin), minCondition, binMaxInclusive(bin))) {
      qualifying.push({
        bin,
        condMin: bin.condition,
        condMax: binUpperCondition(bin),
        maxInc: binMaxInclusive(bin),
      });
    }
  }
  if (hasPristineCopyAvailable(total, list, explicitPristine)) {
    qualifying.push({ bin: undefined, condMin: 1, condMax: 1, maxInc: true });
  }
  return filterParetoMinimalNonCellCandidates(qualifying, ignoreLowCond);
};

const cellBinSpendDominates = (params: {
  readonly registry: Registry;
  readonly itemId: string;
  readonly a: ConsumableCellBin;
  readonly b: ConsumableCellBin;
  readonly ignoreLowCond: boolean;
}): boolean => {
  const { registry, itemId, a, b, ignoreLowCond } = params;
  return (
    cellBinChargeAtMost(registry, itemId, a, b) &&
    upperBoundAtMost(cellBinCondMax(a), cellBinCondMaxInclusive(a), cellBinCondMax(b), cellBinCondMaxInclusive(b)) &&
    (ignoreLowCond ||
      (cellBinCondMin(a) >= cellBinCondMin(b) && conditionSupportContainedIn(a.conditionSupport, b.conditionSupport)))
  );
};

const paretoMinimalQualifyingCellBins = (params: {
  readonly registry: Registry;
  readonly itemId: string;
  readonly list: readonly ConsumableCellBin[];
  readonly minCondition: number;
  readonly ignoreLowCond?: boolean | undefined;
}): ConsumableCellBin[] => {
  const { registry, itemId, list, minCondition, ignoreLowCond = false } = params;
  const qualifying = list.filter(
    (b) => b.count > 0 && conditionMeetsMinimum(cellBinCondMax(b), minCondition, cellBinCondMaxInclusive(b)),
  );
  if (qualifying.length <= 1) {
    return qualifying;
  }
  const kept: ConsumableCellBin[] = [];
  for (let i = 0; i < qualifying.length; i += 1) {
    const cand = qualifying[i]!;
    let dominated = false;
    for (let j = 0; j < qualifying.length; j += 1) {
      if (i === j) {
        continue;
      }
      const other = qualifying[j]!;
      if (
        cellBinSpendDominates({ registry, itemId, a: other, b: cand, ignoreLowCond }) &&
        (!cellBinSpendDominates({ registry, itemId, a: cand, b: other, ignoreLowCond }) || j < i)
      ) {
        dominated = true;
        break;
      }
    }
    if (!dominated) {
      kept.push(cand);
    }
  }
  kept.sort((a, b) => {
    const chargeDiff = compareCellBinCharge(a, b);
    if (chargeDiff !== 0) {
      return chargeDiff;
    }
    const maxDiff = cellBinCondMax(a) - cellBinCondMax(b);
    if (maxDiff !== 0) {
      return maxDiff;
    }
    return cellBinCondMin(b) - cellBinCondMin(a);
  });
  return kept;
};

const itemBinStateSignature = (s: SearchState, itemId: string): string => {
  const cells = (s.consumableCells.get(itemId) ?? [])
    .filter((b) => b.count > 0)
    .map((b) => `${cellBinIdentityKey(b)}:${b.count}`)
    .sort(compareCodeUnits)
    .join(',');
  const dmgs = (s.damagedItems.get(itemId) ?? [])
    .filter((b) => b.count > 0)
    .map(formatDamagedItemBin)
    .sort(compareCodeUnits)
    .join(',');
  const pristine = s.pristineItems.get(itemId);
  const donorSig =
    s.embeddedDonors.length === 0
      ? ''
      : serializeEmbeddedDonors(s.embeddedDonors.filter((d) => d.item === itemId && d.remainingCount > 0));
  const base = pristine === undefined ? `${cells}|${dmgs}` : `${cells}|${dmgs}|p:${pristine}`;
  return donorSig ? `${base}|em:${donorSig}` : base;
};

const itemsBinStateSignature = (s: SearchState, itemIds: readonly string[]): string =>
  itemIds.length === 1
    ? itemBinStateSignature(s, itemIds[0]!)
    : itemIds.map((id) => `${id}=${itemBinStateSignature(s, id)}`).join(';');

const spendChosenCellBinForItem = (params: {
  readonly s: SearchState;
  readonly itemId: string;
  readonly chosen: ConsumableCellBin;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
}): boolean => {
  const { s, itemId, chosen, preserveSoleItems } = params;
  const list = s.consumableCells.get(itemId);
  const match = list?.find((b) => b.count > 0 && cellBinIdentityKey(b) === cellBinIdentityKey(chosen));
  if (!(list && match)) {
    return false;
  }
  if (match.count !== Number.POSITIVE_INFINITY) {
    match.count -= 1;
    if (match.count <= 0) {
      const kept = list.filter((b) => b.count > 0);
      if (kept.length === 0) {
        s.consumableCells.delete(itemId);
      } else {
        s.consumableCells.set(itemId, kept);
      }
    }
  }
  if (cellBinIsPristine(match)) {
    if (!spendPristineItemIfTracked(s, itemId, 1)) {
      return false;
    }
  } else {
    decrementMatchingDamagedBin({
      map: s.damagedItems,
      itemId,
      count: 1,
      condition: cellBinCondMin(match),
      maxCondition: match.maxCondition,
      maxInclusive: cellBinCondMaxInclusive(match),
      conditionSupport: match.conditionSupport,
    });
  }
  return spendKeyWithOptions({
    s,
    key: `${ITEM_PFX}${itemId}`,
    amount: 1,
    preserveSoleItems,
    skipDropDamagedPreference: true,
    skipCellAndDamageClamp: true,
  });
};

const spendChosenNonCellCandidate = (params: {
  readonly s: SearchState;
  readonly itemId: string;
  readonly cand: NonCellSpendCandidate;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
}): boolean => {
  const { s, itemId, cand, preserveSoleItems } = params;
  if (cand.bin !== undefined) {
    const list = s.damagedItems.get(itemId);
    const match = list?.find(
      (b) =>
        b.count > 0 &&
        damagedBinMatches({
          bin: b,
          condition: cand.bin!.condition,
          maxCondition: cand.bin!.maxCondition,
          maxInclusive: cand.maxInc,
          conditionSupport: cand.bin!.conditionSupport,
        }),
    );
    if (!(list && match)) {
      return false;
    }
    decrementDamagedBinEntry(s.damagedItems, itemId, list, match);
  } else if (!spendPristineItemIfTracked(s, itemId, 1)) {
    return false;
  }
  return spendKeyWithOptions({
    s,
    key: `${ITEM_PFX}${itemId}`,
    amount: 1,
    preserveSoleItems,
    skipDropDamagedPreference: true,
    skipCellAndDamageClamp: true,
  });
};

let constructiveServiceSpendClones = 0;

export const getConstructiveServiceSpendClones = (): number => constructiveServiceSpendClones;

const appendCellServicePartBranches = (params: {
  readonly registry: Registry;
  readonly s: SearchState;
  readonly itemId: string;
  readonly cellList: readonly ConsumableCellBin[];
  readonly minCondition: number;
  readonly ignoreLowCond: boolean;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: SearchState[];
}): boolean => {
  const { registry, s, itemId, cellList, minCondition, ignoreLowCond, trackedItemIds, seen, out } = params;
  const candidates = paretoMinimalQualifyingCellBins({
    registry,
    itemId,
    list: cellList,
    minCondition,
    ignoreLowCond,
  });
  for (let i = 0; i < candidates.length; i += 1) {
    let child: SearchState;
    if (i === candidates.length - 1) {
      child = s;
    } else {
      constructiveServiceSpendClones += 1;
      child = cloneSearchState(s);
    }
    if (
      spendChosenCellBinForItem({ s: child, itemId, chosen: candidates[i]!, preserveSoleItems: undefined }) &&
      pushUniqueItemSpendBranch({ child, itemIds: trackedItemIds, seen, out })
    ) {
      return true;
    }
  }
  return false;
};

const appendNonCellServicePartBranches = (params: {
  readonly s: SearchState;
  readonly itemId: string;
  readonly total: number;
  readonly list: readonly DamagedItemBin[];
  readonly minCondition: number;
  readonly ignoreLowCond: boolean;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: SearchState[];
}): boolean => {
  const { s, itemId, total, list, minCondition, ignoreLowCond, trackedItemIds, seen, out } = params;
  const candidates = paretoMinimalQualifyingNonCellCandidates({
    total,
    list,
    explicitPristine: s.pristineItems.get(itemId),
    minCondition,
    ignoreLowCond,
  });
  for (let i = 0; i < candidates.length; i += 1) {
    let child: SearchState;
    if (i === candidates.length - 1) {
      child = s;
    } else {
      constructiveServiceSpendClones += 1;
      child = cloneSearchState(s);
    }
    if (
      spendChosenNonCellCandidate({ s: child, itemId, cand: candidates[i]!, preserveSoleItems: undefined }) &&
      pushUniqueItemSpendBranch({ child, itemIds: trackedItemIds, seen, out })
    ) {
      return true;
    }
  }
  return false;
};

const appendServicePartBranches = (params: {
  readonly registry: Registry;
  readonly s: SearchState;
  readonly itemId: string;
  readonly minCondition: number;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: SearchState[];
}): boolean => {
  const { registry, s, itemId, minCondition, trackedItemIds, seen, out } = params;
  const total = s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0;
  if (total < 1) {
    return false;
  }
  const ignoreLowCond = Boolean(s.dropDamagedOnSpend?.has(itemId));
  const cellList = s.consumableCells.get(itemId);
  if (cellList) {
    return appendCellServicePartBranches({
      registry,
      s,
      itemId,
      cellList,
      minCondition,
      ignoreLowCond,
      trackedItemIds,
      seen,
      out,
    });
  }
  const list = s.damagedItems.get(itemId);
  if (!list || list.length === 0) {
    return (
      spendKeyWithOptions({
        s,
        key: `${ITEM_PFX}${itemId}`,
        amount: 1,
        preserveSoleItems: undefined,
        skipDropDamagedPreference: true,
        skipCellAndDamageClamp: true,
      }) && pushUniqueItemSpendBranch({ child: s, itemIds: trackedItemIds, seen, out })
    );
  }
  return appendNonCellServicePartBranches({
    s,
    itemId,
    total,
    list,
    minCondition,
    ignoreLowCond,
    trackedItemIds,
    seen,
    out,
  });
};

const totalCellBinCount = (list: readonly ConsumableCellBin[]): number => {
  let total = 0;
  for (const b of list) {
    total = addBounded(total, b.count);
  }
  return total;
};

const pushUniqueItemSpendBranch = (params: {
  readonly child: SearchState;
  readonly itemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: SearchState[];
}): boolean => {
  const { child, itemIds, seen, out } = params;
  const sig = itemsBinStateSignature(child, itemIds);
  if (seen.has(sig)) {
    return false;
  }
  if (out.length >= MAX_ITEM_SPEND_BRANCHES) {
    return true;
  }
  seen.add(sig);
  out.push(child);
  return false;
};

interface FrontierSpendEntry {
  readonly st: SearchState;
  readonly rem: number;
}

const pushUniqueFrontierSpendEntry = (params: {
  readonly entry: FrontierSpendEntry;
  readonly itemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: FrontierSpendEntry[];
}): boolean => {
  const { entry, itemIds, seen, out } = params;
  const sig = `${entry.rem}|${itemsBinStateSignature(entry.st, itemIds)}`;
  if (seen.has(sig)) {
    return false;
  }
  if (out.length >= MAX_ITEM_SPEND_BRANCHES) {
    return true;
  }
  seen.add(sig);
  out.push(entry);
  return false;
};

const isDualRoleNonCellItem = (s: SearchState, itemId: string): boolean => {
  const dmgList = s.damagedItems.get(itemId);
  return Boolean(
    dmgList && dmgList.length > 0 && !s.dropDamagedOnSpend?.has(itemId) && s.serviceConditionItems?.has(itemId),
  );
};

const prepareFrontierCellSpendEntry = (params: {
  readonly st: SearchState;
  readonly key: string;
  readonly itemId: string;
  readonly amount: number;
  readonly have: number;
  readonly list: readonly ConsumableCellBin[];
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
}): FrontierSpendEntry | undefined => {
  const { st, key, itemId, amount, have, list, preserveSoleItems } = params;
  const totalCells = totalCellBinCount(list);
  const untracked = totalCells === Number.POSITIVE_INFINITY ? 0 : Math.max(0, have - totalCells);
  const spendUntracked = Math.min(amount, untracked);
  if (spendUntracked > EPSILON) {
    if (
      !spendKeyWithOptions({
        s: st,
        key,
        amount: spendUntracked,
        preserveSoleItems,
        skipDropDamagedPreference: false,
        skipCellAndDamageClamp: true,
      })
    ) {
      return undefined;
    }
    clampMapBins(st.damagedItems, itemId, st.stock.get(key) ?? 0, (a, b) => a.condition - b.condition);
  }
  const remAmount = amount - spendUntracked;
  if (remAmount <= EPSILON) {
    return { st, rem: 0 };
  }
  if (list.length <= 1) {
    return spendKey(st, key, remAmount, preserveSoleItems) ? { st, rem: 0 } : undefined;
  }
  return { st, rem: Math.round(remAmount) };
};

const prepareFrontierItemSpendEntry = (params: {
  readonly st: SearchState;
  readonly key: string;
  readonly itemId: string;
  readonly amount: number;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
}): FrontierSpendEntry | undefined => {
  const { st, key, itemId, amount, preserveSoleItems } = params;
  const have = st.stock.get(key) ?? 0;
  if (have === Number.POSITIVE_INFINITY) {
    return { st, rem: 0 };
  }
  const minKeep = preserveSoleItems?.has(itemId) ? 1 : 0;
  if (have - amount < minKeep - EPSILON) {
    return undefined;
  }
  const list = st.consumableCells.get(itemId);
  if (list && list.length > 0) {
    return prepareFrontierCellSpendEntry({ st, key, itemId, amount, have, list, preserveSoleItems });
  }
  if (isDualRoleNonCellItem(st, itemId)) {
    return { st, rem: Math.round(amount) };
  }
  return spendKey(st, key, amount, preserveSoleItems) ? { st, rem: 0 } : undefined;
};

const expandFrontierSingleCellUnit = (params: {
  readonly registry: Registry;
  readonly entry: FrontierSpendEntry;
  readonly itemId: string;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: FrontierSpendEntry[];
}): boolean => {
  const { registry, entry, itemId, preserveSoleItems, trackedItemIds, seen, out } = params;
  const list = entry.st.consumableCells.get(itemId) ?? [];
  const cands = paretoMinimalQualifyingCellBins({
    registry,
    itemId,
    list,
    minCondition: 0,
    ignoreLowCond: Boolean(entry.st.dropDamagedOnSpend?.has(itemId)),
  });
  for (let i = 0; i < cands.length; i += 1) {
    const child = i === cands.length - 1 ? entry.st : cloneSearchState(entry.st);
    if (
      spendChosenCellBinForItem({ s: child, itemId, chosen: cands[i]!, preserveSoleItems }) &&
      pushUniqueFrontierSpendEntry({
        entry: { st: child, rem: entry.rem - 1 },
        itemIds: trackedItemIds,
        seen,
        out,
      })
    ) {
      return true;
    }
  }
  return false;
};

const expandFrontierSingleDualNonCellUnit = (params: {
  readonly entry: FrontierSpendEntry;
  readonly itemId: string;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: FrontierSpendEntry[];
}): boolean => {
  const { entry, itemId, preserveSoleItems, trackedItemIds, seen, out } = params;
  const key = `${ITEM_PFX}${itemId}`;
  const total = entry.st.stock.get(key) ?? 0;
  const list = entry.st.damagedItems.get(itemId);
  if (!list || list.length === 0) {
    if (spendKey(entry.st, key, 1, preserveSoleItems)) {
      return pushUniqueFrontierSpendEntry({
        entry: { st: entry.st, rem: entry.rem - 1 },
        itemIds: trackedItemIds,
        seen,
        out,
      });
    }
    return false;
  }
  const cands = paretoMinimalQualifyingNonCellCandidates({
    total,
    list,
    explicitPristine: entry.st.pristineItems.get(itemId),
    minCondition: 0,
    ignoreLowCond: false,
  });
  for (let i = 0; i < cands.length; i += 1) {
    const child = i === cands.length - 1 ? entry.st : cloneSearchState(entry.st);
    if (
      spendChosenNonCellCandidate({ s: child, itemId, cand: cands[i]!, preserveSoleItems }) &&
      pushUniqueFrontierSpendEntry({
        entry: { st: child, rem: entry.rem - 1 },
        itemIds: trackedItemIds,
        seen,
        out,
      })
    ) {
      return true;
    }
  }
  return false;
};

const stepFrontierItemUnit = (params: {
  readonly registry: Registry;
  readonly entries: readonly FrontierSpendEntry[];
  readonly itemId: string;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly trackedItemIds: readonly string[];
  readonly onTruncated?: (() => void) | undefined;
}): FrontierSpendEntry[] => {
  const { registry, entries, itemId, preserveSoleItems, trackedItemIds, onTruncated } = params;
  const nextEntries: FrontierSpendEntry[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.rem <= 0) {
      if (pushUniqueFrontierSpendEntry({ entry, itemIds: trackedItemIds, seen, out: nextEntries })) {
        onTruncated?.();
        return nextEntries;
      }
      continue;
    }
    const truncated =
      (entry.st.consumableCells.get(itemId)?.length ?? 0) > 0
        ? expandFrontierSingleCellUnit({
            registry,
            entry,
            itemId,
            preserveSoleItems,
            trackedItemIds,
            seen,
            out: nextEntries,
          })
        : expandFrontierSingleDualNonCellUnit({
            entry,
            itemId,
            preserveSoleItems,
            trackedItemIds,
            seen,
            out: nextEntries,
          });
    if (truncated) {
      onTruncated?.();
      return nextEntries;
    }
  }
  return nextEntries;
};

const isStateDonorEligibleForSolidSpend = (d: EmbeddedDonorState, itemId: string): boolean =>
  d.item === itemId &&
  d.remainingCount > 0 &&
  !d.vesselFill?.broken &&
  !(d.vesselFill !== undefined && !d.vesselFill.pourable);

const countStateNonDonorOccupiedForSolidSpend = (s: SearchState, itemId: string): number => {
  let donorBroken = 0;
  let donorSealed = 0;
  for (const d of s.embeddedDonors) {
    if (d.item !== itemId || d.remainingCount <= 0 || !d.vesselFill) {
      continue;
    }
    if (d.vesselFill.broken) {
      donorBroken = addBounded(donorBroken, d.remainingCount);
    } else if (!d.vesselFill.pourable) {
      donorSealed = addBounded(donorSealed, d.remainingCount);
    }
  }
  const totalBroken = countBrokenFilledCopies(s, itemId);
  let totalSealed = 0;
  for (const sfv of s.sealedFilledVessels) {
    if (sfv.item === itemId && sfv.remainingCount > 0) {
      totalSealed = addBounded(totalSealed, sfv.remainingCount);
    }
  }
  const nonDonorBroken = remainingEmptyTankCopies(totalBroken, donorBroken);
  const nonDonorSealed = remainingEmptyTankCopies(totalSealed, donorSealed);
  return addBounded(nonDonorBroken, nonDonorSealed);
};

const expandSingleStateSolidSpendDonorDrops = (params: {
  readonly st: SearchState;
  readonly itemId: string;
  readonly amount: number;
  readonly onTruncated?: (() => void) | undefined;
  readonly out: SearchState[];
}): void => {
  const { st, itemId, amount, onTruncated, out } = params;
  const have = st.stock.get(`${ITEM_PFX}${itemId}`) ?? 0;
  if (have === Number.POSITIVE_INFINITY || amount <= EPSILON || st.embeddedDonors.length === 0) {
    out.push(st);
    return;
  }
  const totalAllDonors = totalEmbeddedDonorCount(st.embeddedDonors, itemId);
  if (totalAllDonors <= 0) {
    out.push(st);
    return;
  }
  const totalNonDonor = remainingEmptyTankCopies(have, totalAllDonors);
  const nonDonorOccupied = countStateNonDonorOccupiedForSolidSpend(st, itemId);
  const freeNonDonor = remainingEmptyTankCopies(totalNonDonor, nonDonorOccupied);
  const excess = freeNonDonor === Number.POSITIVE_INFINITY ? 0 : Math.max(0, Math.round(amount) - freeNonDonor);
  if (excess <= 0) {
    out.push(st);
    return;
  }
  const { groups, activeTransitions, plans, truncated } = planEmbeddedDonorProfileTransitions({
    donors: st.embeddedDonors,
    matches: (d) => isStateDonorEligibleForSolidSpend(d, itemId),
    transitions: [{ copies: excess, nextFill: undefined, drop: true }],
    maxBranches: MAX_DONOR_PROFILE_BRANCHES,
  });
  if (truncated) {
    onTruncated?.();
  }
  if (plans.length === 0) {
    out.push(st);
    return;
  }
  if (plans.length === 1) {
    applyEmbeddedDonorTransitionPlan({ donors: st.embeddedDonors, groups, activeTransitions, plan: plans[0]! });
    out.push(st);
    return;
  }
  for (let k = 0; k < plans.length; k += 1) {
    if (out.length >= MAX_DONOR_PROFILE_BRANCHES) {
      onTruncated?.();
      break;
    }
    const next = k === plans.length - 1 ? st : cloneSearchState(st);
    applyEmbeddedDonorTransitionPlan({ donors: next.embeddedDonors, groups, activeTransitions, plan: plans[k]! });
    out.push(next);
  }
};

const expandStateSolidSpendDonorDrops = (params: {
  readonly states: SearchState[];
  readonly itemId: string;
  readonly amount: number;
  readonly onTruncated?: (() => void) | undefined;
}): SearchState[] => {
  const { states, itemId, amount, onTruncated } = params;
  if (amount <= EPSILON || states.length === 0) {
    return states;
  }
  const out: SearchState[] = [];
  for (const st of states) {
    expandSingleStateSolidSpendDonorDrops({ st, itemId, amount, onTruncated, out });
  }
  return out;
};

const spendKeyOnFrontier = (params: {
  readonly registry: Registry;
  readonly states: SearchState[];
  readonly key: string;
  readonly amount: number;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly trackedItemIds: readonly string[];
  readonly onTruncated?: (() => void) | undefined;
  readonly skipDonorBranching?: boolean | undefined;
}): SearchState[] => {
  const {
    registry,
    states,
    key,
    amount,
    preserveSoleItems,
    trackedItemIds,
    onTruncated,
    skipDonorBranching = false,
  } = params;
  if (!key.startsWith(ITEM_PFX) || amount <= EPSILON) {
    return states.filter((st) => spendKey(st, key, amount, preserveSoleItems));
  }
  const itemId = key.slice(ITEM_PFX.length);
  const donorExpanded = skipDonorBranching
    ? states
    : expandStateSolidSpendDonorDrops({ states, itemId, amount, onTruncated });
  let entries: FrontierSpendEntry[] = [];
  for (const st of donorExpanded) {
    const prepared = prepareFrontierItemSpendEntry({ st, key, itemId, amount, preserveSoleItems });
    if (prepared) {
      entries.push(prepared);
    }
  }
  while (entries.length > 0 && entries.some((e) => e.rem > 0)) {
    entries = stepFrontierItemUnit({ registry, entries, itemId, preserveSoleItems, trackedItemIds, onTruncated });
  }
  return entries.map((e) => e.st);
};

const spendKeyBranches = (params: {
  readonly registry: Registry;
  readonly s: SearchState;
  readonly key: string;
  readonly amount: number;
  readonly preserveSoleItems: ReadonlySet<string> | undefined;
  readonly onTruncated?: (() => void) | undefined;
  readonly skipDonorBranching?: boolean | undefined;
}): SearchState[] =>
  spendKeyOnFrontier({
    registry: params.registry,
    states: [params.s],
    key: params.key,
    amount: params.amount,
    preserveSoleItems: params.preserveSoleItems,
    trackedItemIds: params.key.startsWith(ITEM_PFX) ? [params.key.slice(ITEM_PFX.length)] : [],
    onTruncated: params.onTruncated,
    skipDonorBranching: params.skipDonorBranching,
  });

const isLiquidFuelLight = (def: ItemDef | undefined): boolean =>
  Boolean(
    def?.light?.liquidFuel &&
      def.light.liquidFuel.microlitresPerGameSecond > 0 &&
      def.light.liquidFuel.accepts.length > 0,
  );

const lightNeedsFirestarter = (def: ItemDef | undefined): boolean => def?.light?.burning?.ignition === 'firestarter';

const usableIgniterCopies = (raw: number, excludeOne: boolean): number => {
  if (raw === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  const floored = Math.floor(raw);
  return excludeOne ? Math.max(0, floored - 1) : floored;
};

const availableStateIgniterCyclesForItem = (
  index: StaticReachabilityIndex,
  s: SearchState,
  itemId: string,
  excludeOneOfItem?: string,
): number => {
  const raw = s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0;
  const usable = usableIgniterCopies(raw, itemId === excludeOneOfItem);
  if (usable <= 0) {
    return 0;
  }
  const cpc = igniterCyclesPerCopy(index.registry.items.get(itemId));
  if (usable === Number.POSITIVE_INFINITY || cpc === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(0, usable * cpc - (s.usedIgniterCycles.get(itemId)?.used ?? 0));
};

const availableStateIgniterCycles = (
  index: StaticReachabilityIndex,
  s: SearchState,
  excludeOneOfItem?: string,
): number => {
  let total = 0;
  for (const igId of index.igniterItems) {
    const rem = availableStateIgniterCyclesForItem(index, s, igId, excludeOneOfItem);
    if (rem === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total = addBounded(total, rem);
  }
  return total;
};

const hasInfiniteStateIgniterCycles = (
  index: StaticReachabilityIndex,
  s: SearchState,
  excludeOneOfItem?: string,
): boolean => {
  for (const igId of index.igniterItems) {
    const raw = s.stock.get(`${ITEM_PFX}${igId}`) ?? 0;
    const usable = usableIgniterCopies(raw, igId === excludeOneOfItem);
    if (usable <= 0) {
      continue;
    }
    const cpc = igniterCyclesPerCopy(index.registry.items.get(igId));
    if (usable === Number.POSITIVE_INFINITY || cpc === Number.POSITIVE_INFINITY) {
      return true;
    }
  }
  return false;
};

const debitStateIgniterCycles = (
  index: StaticReachabilityIndex,
  s: SearchState,
  cycles: number,
  excludeOneOfItem?: string,
): void => {
  if (cycles <= 0 || !Number.isFinite(cycles)) {
    return;
  }
  if (hasInfiniteStateIgniterCycles(index, s, excludeOneOfItem)) {
    return;
  }
  let remNeed = cycles;
  for (const igId of index.igniterItems) {
    if (remNeed <= 0) {
      break;
    }
    const raw = s.stock.get(`${ITEM_PFX}${igId}`) ?? 0;
    const usable = usableIgniterCopies(raw, igId === excludeOneOfItem);
    if (usable <= 0) {
      continue;
    }
    const cpc = igniterCyclesPerCopy(index.registry.items.get(igId));
    if (cpc <= 0) {
      continue;
    }
    const prevUsed = s.usedIgniterCycles.get(igId)?.used ?? 0;
    const avail = Math.max(0, usable * cpc - prevUsed);
    if (avail <= 0) {
      continue;
    }
    const take = Math.min(avail, remNeed);
    s.usedIgniterCycles.set(igId, { used: prevUsed + take, perCopy: cpc });
    remNeed -= take;
  }
};

const canSelfBurnLiquid = (def: ItemDef | undefined, liquid: string): boolean =>
  Boolean(isLiquidFuelLight(def) && def?.light?.liquidFuel?.accepts.includes(liquid));

const initialSealedBurnCycles = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly def: ItemDef | undefined;
  readonly itemId: string;
  readonly nonBurnableOnly: boolean;
  readonly extraIgniterCycles: number;
}): number => {
  const { env, s, def, itemId, nonBurnableOnly, extraIgniterCycles } = params;
  if (!(nonBurnableOnly && isLiquidFuelLight(def))) {
    return 0;
  }
  if (!lightNeedsFirestarter(def)) {
    return Number.POSITIVE_INFINITY;
  }
  return addBounded(availableStateIgniterCycles(env.index, s, itemId), extraIgniterCycles);
};

const remainingUnburnedSealedCount = (sfvCount: number, burnBudget: { rem: number }): number => {
  if (burnBudget.rem === Number.POSITIVE_INFINITY) {
    return 0;
  }
  if (sfvCount === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  const burnable = Math.min(sfvCount, burnBudget.rem);
  burnBudget.rem -= burnable;
  return sfvCount - burnable;
};

const countSealedFilledCopies = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly def: ItemDef | undefined;
  readonly itemId: string;
  readonly nonBurnableOnly: boolean;
  readonly extraIgniterCycles?: number | undefined;
}): number => {
  const { env, s, def, itemId, nonBurnableOnly, extraIgniterCycles = 0 } = params;
  const burnBudget = {
    rem: initialSealedBurnCycles({ env, s, def, itemId, nonBurnableOnly, extraIgniterCycles }),
  };
  let total = 0;
  for (const sfv of s.sealedFilledVessels) {
    if (sfv.item !== itemId || sfv.remainingCount <= 0) {
      continue;
    }
    if (nonBurnableOnly && canSelfBurnLiquid(def, sfv.liquid) && burnBudget.rem > 0) {
      const leftover = remainingUnburnedSealedCount(sfv.remainingCount, burnBudget);
      if (leftover === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
      if (leftover > 0) {
        total = addBounded(total, leftover);
      }
      continue;
    }
    total = addBounded(total, sfv.remainingCount);
  }
  return total;
};

const infinitePourableSolidVesselEligibleCount = (
  env: InternalEnv,
  s: SearchState,
  itemId: string,
  brokenFilled: number,
): number => {
  if (isReplenishingEmptyVessel(env, itemId)) {
    return Number.POSITIVE_INFINITY;
  }
  if (effectiveReplenishingFilledPourableEntries(env, itemId).length > 0) {
    return s.extraEmptyVessels.get(itemId) ?? 0;
  }
  return brokenFilled === Number.POSITIVE_INFINITY ? usableStateToolCopyCount(s, itemId) : Number.POSITIVE_INFINITY;
};

const solidVesselEligibleCount = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly def: ItemDef;
  readonly itemId: string;
  readonly extraIgniterCycles?: number | undefined;
}): number => {
  const { env, s, def, itemId, extraIgniterCycles = 0 } = params;
  const total = s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0;
  const brokenFilled = countBrokenFilledCopies(s, itemId);
  if (def.vessel?.pour !== undefined) {
    if (total === Number.POSITIVE_INFINITY) {
      return infinitePourableSolidVesselEligibleCount(env, s, itemId, brokenFilled);
    }
    return Math.max(0, total - brokenFilled);
  }
  const nonBurnableSealed = countSealedFilledCopies({
    env,
    s,
    def,
    itemId,
    nonBurnableOnly: true,
    extraIgniterCycles,
  });
  const occupied = addBounded(brokenFilled, nonBurnableSealed);
  if (occupied <= 0) {
    return total;
  }
  if (total !== Number.POSITIVE_INFINITY) {
    return Math.max(0, total - occupied);
  }
  if (occupied !== Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  if (isReplenishingEmptyVessel(env, itemId)) {
    return Number.POSITIVE_INFINITY;
  }
  return addBounded(s.freedSealedEmpty.get(itemId) ?? 0, s.extraEmptyVessels.get(itemId) ?? 0);
};

const debitPositiveCountMap = (map: Map<string, number>, key: string, amount: number): number => {
  const cur = map.get(key) ?? 0;
  if (cur <= 0 || amount <= 0) {
    return 0;
  }
  const take = cur === Number.POSITIVE_INFINITY ? amount : Math.min(cur, amount);
  if (cur !== Number.POSITIVE_INFINITY) {
    const next = cur - take;
    if (next <= 0) {
      map.delete(key);
    } else {
      map.set(key, next);
    }
  }
  return take;
};

const debitFreedSealedEmpty = (s: SearchState, itemId: string, spendCount: number): void => {
  const rem = spendCount - debitPositiveCountMap(s.extraEmptyVessels, itemId, spendCount);
  debitPositiveCountMap(s.extraServiceableEmptyVessels, itemId, spendCount - rem);
  if (rem > 0) {
    debitPositiveCountMap(s.freedSealedEmpty, itemId, rem);
  }
};

const debitServiceableFreedSealedEmpty = (s: SearchState, itemId: string, usedCopies: number): void => {
  const fromServ = debitPositiveCountMap(s.extraServiceableEmptyVessels, itemId, usedCopies);
  if (fromServ > 0) {
    debitPositiveCountMap(s.extraEmptyVessels, itemId, fromServ);
  }
  const rem = usedCopies - fromServ;
  if (rem > 0) {
    debitPositiveCountMap(s.freedSealedEmpty, itemId, rem);
  }
};

const debitFreedReplenishingPourableEmpty = (s: SearchState, itemId: string, spendCount: number): void => {
  const fromExtra = debitPositiveCountMap(s.extraEmptyVessels, itemId, spendCount);
  if (fromExtra > 0) {
    debitPositiveCountMap(s.extraServiceableEmptyVessels, itemId, fromExtra);
  }
};

const clearBurnedSealedDonorFillBranches = (params: {
  readonly env: InternalEnv;
  readonly states: readonly SearchState[];
  readonly itemId: string;
  readonly liquid: string;
  readonly vol: number;
  readonly copies: number;
  readonly origCount: number;
}): SearchState[] => {
  const { env, states, itemId, liquid, vol, copies, origCount } = params;
  if (copies <= 0) {
    return [...states];
  }
  const out: SearchState[] = [];
  for (const st of states) {
    const matchingDonorCount = countMatchingSealedEmbeddedDonors(st.embeddedDonors, itemId, liquid, vol);
    if (matchingDonorCount <= 0) {
      out.push(st);
      continue;
    }
    expandStateDonorBranch({
      env,
      s: st,
      matches: (d) =>
        Boolean(
          d.item === itemId &&
            d.vesselFill &&
            !d.vesselFill.pourable &&
            !d.vesselFill.broken &&
            d.vesselFill.liquid === liquid &&
            Math.abs(d.vesselFill.volumeMicrolitres - vol) <= EPSILON,
        ),
      active: [{ copies, nextFill: undefined }],
      nonDonorCount: computeFreeNonDonorCount(origCount, matchingDonorCount),
      preferNonDonorFirst: true,
      out,
    });
  }
  return out;
};

const burnSelfFuelSealedVessels = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly def: ItemDef;
  readonly itemId: string;
  readonly initialNeedBurn: number;
  readonly extraIgniterCycles?: number | undefined;
}): { readonly states: SearchState[]; readonly burnedCount: number } => {
  const { env, s, def, itemId, initialNeedBurn, extraIgniterCycles = 0 } = params;
  let needBurn = initialNeedBurn;
  let burnedCount = 0;
  const burnable = s.sealedFilledVessels
    .filter((sfv) => sfv.item === itemId && sfv.remainingCount > 0 && canSelfBurnLiquid(def, sfv.liquid))
    .sort((a, b) => a.volumeMicrolitres - b.volumeMicrolitres);
  const touchedLiquids = new Set<string>();
  const burnedRecords: {
    readonly liquid: string;
    readonly vol: number;
    readonly copies: number;
    readonly origCount: number;
  }[] = [];
  for (const sfv of burnable) {
    if (needBurn <= 0) {
      break;
    }
    const origCount = sfv.remainingCount;
    if (sfv.remainingCount === Number.POSITIVE_INFINITY) {
      burnedCount += needBurn;
      burnedRecords.push({ liquid: sfv.liquid, vol: sfv.volumeMicrolitres, copies: needBurn, origCount });
      needBurn = 0;
      break;
    }
    const take = Math.min(sfv.remainingCount, needBurn);
    sfv.remainingCount -= take;
    needBurn -= take;
    burnedCount += take;
    burnedRecords.push({ liquid: sfv.liquid, vol: sfv.volumeMicrolitres, copies: take, origCount });
    touchedLiquids.add(sfv.liquid);
  }
  for (const liq of touchedLiquids) {
    syncLiquidStockKey(s, liq);
  }
  if (burnedCount > 0 && lightNeedsFirestarter(def)) {
    const remDebit = Math.max(0, burnedCount - extraIgniterCycles);
    if (remDebit > 0) {
      debitStateIgniterCycles(env.index, s, remDebit, itemId);
    }
  }
  let states: SearchState[] = [s];
  for (const rec of burnedRecords) {
    states = clearBurnedSealedDonorFillBranches({
      env,
      states,
      itemId,
      liquid: rec.liquid,
      vol: rec.vol,
      copies: rec.copies,
      origCount: rec.origCount,
    });
  }
  return { states, burnedCount };
};

const burnSelfFuelForSolidVesselSpend = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly def: ItemDef;
  readonly itemId: string;
  readonly spendCount: number;
  readonly minKeep: number;
  readonly extraIgniterCycles?: number | undefined;
}): { readonly states: SearchState[]; readonly burnedCount: number } => {
  const { env, s, def, itemId, spendCount, minKeep, extraIgniterCycles = 0 } = params;
  const total = s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0;
  if (def.vessel?.pour !== undefined) {
    if (
      total === Number.POSITIVE_INFINITY &&
      !isReplenishingEmptyVessel(env, itemId) &&
      effectiveReplenishingFilledPourableEntries(env, itemId).length > 0
    ) {
      debitFreedReplenishingPourableEmpty(s, itemId, spendCount);
    }
    return { states: [s], burnedCount: 0 };
  }
  const brokenFilled = countBrokenFilledCopies(s, itemId);
  const allSealed = countSealedFilledCopies({ env, s, def, itemId, nonBurnableOnly: false });
  if (total === Number.POSITIVE_INFINITY) {
    if (allSealed === Number.POSITIVE_INFINITY && !isReplenishingEmptyVessel(env, itemId)) {
      debitFreedSealedEmpty(s, itemId, spendCount);
    }
    return { states: [s], burnedCount: 0 };
  }
  const currentlyEmpty = Math.max(0, total - addBounded(brokenFilled, allSealed));
  const needBurn = Math.max(0, spendCount + minKeep - currentlyEmpty);
  if (needBurn > 0) {
    return burnSelfFuelSealedVessels({ env, s, def, itemId, initialNeedBurn: needBurn, extraIgniterCycles });
  }
  return { states: [s], burnedCount: 0 };
};

const looseServiceableNonSealedCopies = (env: InternalEnv, s: SearchState, vId: string): number => {
  const def = env.index.registry.items.get(vId);
  if (def?.vessel?.pour !== undefined) {
    return serviceablePourableVesselCount(env, s, vId);
  }
  if (isReplenishingServiceableEmptyVessel(env, vId)) {
    return Number.POSITIVE_INFINITY;
  }
  const usable = env.state.replenishingPristineItems.has(vId)
    ? Number.POSITIVE_INFINITY
    : usableStateToolCopyCount(s, vId);
  if (usable <= 0) {
    return 0;
  }
  const sealed = countSealedFilledCopies({ env, s, def, itemId: vId, nonBurnableOnly: false });
  if (sealed <= 0) {
    return usable;
  }
  if (usable !== Number.POSITIVE_INFINITY) {
    return Math.max(0, usable - sealed);
  }
  if (sealed !== Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return addBounded(s.freedSealedEmpty.get(vId) ?? 0, s.extraServiceableEmptyVessels.get(vId) ?? 0);
};

const serviceableVesselCopies = (env: InternalEnv, s: SearchState, vessel: ItemDef['vessel'], vId: string): number =>
  vessel?.pour === undefined
    ? looseServiceableNonSealedCopies(env, s, vId)
    : serviceablePourableVesselCount(env, s, vId);

const rawMountedFittingCountInState = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vIdx: number;
  readonly vCount: number;
  readonly fittingId: string;
  readonly removable: boolean;
  readonly extraMountedKey?: string | undefined;
  readonly extraMountedDelta?: number | undefined;
}): number => {
  const { env, s, vIdx, vCount, fittingId, removable, extraMountedKey, extraMountedDelta = 0 } = params;
  const fitKey = `${VEH_PFX}${vIdx}:${fittingId}`;
  let mounted = removable && env.cone.coneVehicleKeys.has(fitKey) ? (s.stock.get(fitKey) ?? 0) : vCount;
  if (fitKey === extraMountedKey && extraMountedDelta > 0) {
    mounted = addBounded(mounted, extraMountedDelta);
  }
  return mounted;
};

const rawCoverMountedCountInState = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vIdx: number;
  readonly coverId: string;
  readonly extraMountedKey?: string | undefined;
  readonly extraMountedDelta?: number | undefined;
}): number | undefined => {
  const { env, s, vIdx, coverId, extraMountedKey, extraMountedDelta = 0 } = params;
  const coverKey = `${VEH_PFX}${vIdx}:${coverId}`;
  if (!env.cone.coneVehicleKeys.has(coverKey)) {
    return undefined;
  }
  const rawCover = s.stock.get(coverKey) ?? 0;
  return coverKey === extraMountedKey && extraMountedDelta > 0 ? addBounded(rawCover, extraMountedDelta) : rawCover;
};

const unshutFittingCountInState = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vIdx: number;
  readonly vCount: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fittingId: string;
  readonly removable: boolean;
  readonly shutCoverId: string | undefined;
  readonly extraMountedKey?: string | undefined;
  readonly extraMountedDelta?: number | undefined;
}): number => {
  const {
    env,
    s,
    vIdx,
    vCount,
    plan,
    fittingId,
    removable,
    shutCoverId,
    extraMountedKey,
    extraMountedDelta = 0,
  } = params;
  const rawMounted = rawMountedFittingCountInState({
    env,
    s,
    vIdx,
    vCount,
    fittingId,
    removable,
    extraMountedKey,
    extraMountedDelta,
  });
  if (shutCoverId === undefined) {
    return rawMounted;
  }
  const coverMounted = rawCoverMountedCountInState({
    env,
    s,
    vIdx,
    coverId: shutCoverId,
    extraMountedKey,
    extraMountedDelta,
  });
  if (coverMounted === undefined) {
    return 0;
  }
  if (vCount === Number.POSITIVE_INFINITY) {
    return coverMounted === Number.POSITIVE_INFINITY ? 0 : rawMounted;
  }
  if (removable && isFittingBlockedBy(plan, fittingId, shutCoverId)) {
    return Math.max(0, rawMounted - coverMounted);
  }
  return Math.min(rawMounted, Math.max(0, vCount - coverMounted));
};

const mountedTankAccessibleCountInState = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vIdx: number;
  readonly vCount: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fit: VehicleFittingPlan;
}): number => {
  const { env, s, vIdx, vCount, plan, fit } = params;
  const rawMounted = rawMountedFittingCountInState({
    env,
    s,
    vIdx,
    vCount,
    fittingId: fit.id,
    removable: fit.removable,
  });
  if (rawMounted <= 0 || !fit.fillerOwners || fit.fillerOwners.length === 0) {
    return 0;
  }
  const isImmediate = tankHasImmediateMountedFiller(fit);
  const openedMounted = isImmediate
    ? rawMounted
    : Math.min(rawMounted, s.openedVehicleTanks.get(`${vIdx}:${fit.id}`)?.opened ?? 0);
  if (openedMounted <= 0) {
    return 0;
  }
  let bestOwner = 0;
  for (const owner of fit.fillerOwners) {
    const ownerAcc = maxAccessibleTankCopiesForOwner({
      plan,
      fit,
      owner,
      vCount,
      getMountedCount: (fittingId, removable) =>
        rawMountedFittingCountInState({ env, s, vIdx, vCount, fittingId, removable }),
      getCoverMountedCount: (coverId) => rawCoverMountedCountInState({ env, s, vIdx, coverId }),
      ignoreInfiniteCoverFull: !isImmediate,
    });
    if (ownerAcc > bestOwner) {
      bestOwner = ownerAcc;
    }
  }
  return Math.min(openedMounted, bestOwner);
};

const getConeVehicleTankFittings = (
  env: InternalEnv,
): ReadonlyMap<
  number,
  {
    readonly vIdx: number;
    readonly outcomeKey: string;
    readonly plan: readonly VehicleFittingPlan[];
    readonly tanks: readonly {
      readonly fit: VehicleFittingPlan;
      readonly partVessel: NonNullable<ItemDef['vessel']>;
    }[];
  }
> => {
  if (env.coneVehicleTankFittings !== undefined) {
    return env.coneVehicleTankFittings;
  }
  const map = new Map<
    number,
    {
      readonly vIdx: number;
      readonly outcomeKey: string;
      readonly plan: readonly VehicleFittingPlan[];
      readonly tanks: readonly {
        readonly fit: VehicleFittingPlan;
        readonly partVessel: NonNullable<ItemDef['vessel']>;
      }[];
    }
  >();
  for (const vIdx of env.cone.coneVehicleOutcomes) {
    const veh = env.world.vehicles[vIdx];
    if (!veh) {
      continue;
    }
    const plan = cachedVehicleFittingPlan(env.index, veh);
    const tanks: { readonly fit: VehicleFittingPlan; readonly partVessel: NonNullable<ItemDef['vessel']> }[] = [];
    for (const fit of plan) {
      const partVessel = env.index.registry.items.get(fit.part)?.vessel;
      if (partVessel && partVessel.capacityMicrolitres > 0) {
        tanks.push({ fit, partVessel });
      }
    }
    if (tanks.length > 0) {
      map.set(vIdx, { vIdx, outcomeKey: `${VEH_OUTCOME_PFX}${vIdx}`, plan, tanks });
    }
  }
  env.coneVehicleTankFittings = map;
  return map;
};

const getConeReplenishingFilledPourableItems = (env: InternalEnv): readonly string[] => {
  if (env.coneReplenishingFilledPourableItems !== undefined) {
    return env.coneReplenishingFilledPourableItems;
  }
  const items: string[] = [];
  for (const vId of env.cone.coneItems) {
    const vessel = env.index.registry.items.get(vId)?.vessel;
    if (
      vessel?.pour !== undefined &&
      !isReplenishingServiceableEmptyVessel(env, vId) &&
      effectiveReplenishingFilledPourableEntries(env, vId).length > 0
    ) {
      items.push(vId);
    }
  }
  env.coneReplenishingFilledPourableItems = items;
  return items;
};

const singleVehicleAccessibleTankCapForLiquid = (
  env: InternalEnv,
  s: SearchState,
  entry: {
    readonly vIdx: number;
    readonly outcomeKey: string;
    readonly plan: readonly VehicleFittingPlan[];
    readonly tanks: readonly {
      readonly fit: VehicleFittingPlan;
      readonly partVessel: NonNullable<ItemDef['vessel']>;
    }[];
  },
  liquid: string,
): number => {
  const vCount = s.stock.get(entry.outcomeKey) ?? 0;
  if (vCount <= 0) {
    return 0;
  }
  let cap = 0;
  for (const { fit, partVessel } of entry.tanks) {
    const acceptsLiq =
      fit.liquid?.liquid === liquid || partVessel.accepts === 'any' || partVessel.accepts.includes(liquid);
    if (!acceptsLiq) {
      continue;
    }
    const accessible = mountedTankAccessibleCountInState({ env, s, vIdx: entry.vIdx, vCount, plan: entry.plan, fit });
    if (accessible > 0) {
      cap = addBounded(
        cap,
        scaleAmount(partVessel.capacityMicrolitres, accessible, MAX_LIQUID_MICROLITRES),
        MAX_LIQUID_MICROLITRES,
      );
    }
  }
  return cap;
};

const accessibleVehicleTankCapForLiquid = (
  env: InternalEnv,
  s: SearchState,
  liquid: string,
  limit = MAX_LIQUID_MICROLITRES,
): number => {
  let cap = 0;
  for (const entry of getConeVehicleTankFittings(env).values()) {
    const vCap = singleVehicleAccessibleTankCapForLiquid(env, s, entry, liquid);
    if (vCap > 0) {
      cap = addBounded(cap, vCap, MAX_LIQUID_MICROLITRES);
      if (cap >= limit) {
        return cap;
      }
    }
  }
  return cap;
};

const remainingEmptyTankCopies = (mounted: number, usedCopies: number): number => {
  if (mounted !== Number.POSITIVE_INFINITY) {
    return Math.max(0, mounted - usedCopies);
  }
  return usedCopies === Number.POSITIVE_INFINITY ? 0 : Number.POSITIVE_INFINITY;
};

const appendPartialTankOverflowHolders = (params: {
  readonly s: SearchState;
  readonly tankKey: string;
  readonly mounted: number;
  readonly cap: number;
  readonly targetLiquids: ReadonlyMap<string, number>;
  readonly holders: ConcreteOverflowHolder[];
  readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
}): number => {
  const { s, tankKey, mounted, cap, targetLiquids, holders, extraHoldersForTotalCheck } = params;
  let usedCopies = 0;
  let remMounted = mounted;
  for (let i = 0; i < s.vehicleTankOverflow.length; i += 1) {
    const e = s.vehicleTankOverflow[i]!;
    if (e.tankKey !== tankKey || e.remainingCount <= 0) {
      continue;
    }
    usedCopies = addBounded(usedCopies, e.remainingCount);
    const active = remMounted === Number.POSITIVE_INFINITY ? e.remainingCount : Math.min(e.remainingCount, remMounted);
    if (remMounted !== Number.POSITIVE_INFINITY) {
      remMounted = Math.max(0, remMounted - active);
    }
    const room = cap - e.volumeMicrolitres;
    if (active > 0 && room > EPSILON && targetLiquids.has(e.liquid)) {
      holders.push({ id: `vehTankPart:${i}`, capacity: room, count: active, accepts: [e.liquid], priority: 31 });
      extraHoldersForTotalCheck.push({ capacity: room, count: active, accepts: [e.liquid] });
    }
  }
  return usedCopies;
};

const appendSingleEmptyTankFittingHolders = (params: {
  readonly s: SearchState;
  readonly tankKey: string;
  readonly mounted: number;
  readonly partVessel: NonNullable<ItemDef['vessel']>;
  readonly targetLiquids: ReadonlyMap<string, number>;
  readonly holders: ConcreteOverflowHolder[];
  readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
}): void => {
  const { s, tankKey, mounted, partVessel, targetLiquids, holders, extraHoldersForTotalCheck } = params;
  const cap = partVessel.capacityMicrolitres;
  const usedCopies = appendPartialTankOverflowHolders({
    s,
    tankKey,
    mounted,
    cap,
    targetLiquids,
    holders,
    extraHoldersForTotalCheck,
  });
  const emptyCopies = remainingEmptyTankCopies(mounted, usedCopies);
  if (emptyCopies <= 0) {
    return;
  }
  const matchesTarget =
    partVessel.accepts === 'any' ? targetLiquids.size > 0 : partVessel.accepts.some((liq) => targetLiquids.has(liq));
  if (!matchesTarget) {
    return;
  }
  holders.push({
    id: `vehTankEmpty:${tankKey}`,
    capacity: cap,
    count: emptyCopies,
    accepts: partVessel.accepts,
    priority: 30,
  });
  extraHoldersForTotalCheck.push({ capacity: cap, count: emptyCopies, accepts: partVessel.accepts });
};

const appendSingleVehicleTankOverflowHolders = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vIdx: number;
  readonly vCount: number;
  readonly targetLiquids: ReadonlyMap<string, number>;
  readonly holders: ConcreteOverflowHolder[];
  readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
}): void => {
  const { env, s, vIdx, vCount, targetLiquids, holders, extraHoldersForTotalCheck } = params;
  const plan = cachedVehicleFittingPlan(env.index, env.world.vehicles[vIdx]!);
  for (const fit of plan) {
    const partVessel = env.index.registry.items.get(fit.part)?.vessel;
    if (!(partVessel && partVessel.capacityMicrolitres > 0)) {
      continue;
    }
    const mounted = mountedTankAccessibleCountInState({ env, s, vIdx, vCount, plan, fit });
    if (mounted <= 0) {
      continue;
    }
    appendSingleEmptyTankFittingHolders({
      s,
      tankKey: `${vIdx}:${fit.id}`,
      mounted,
      partVessel,
      targetLiquids,
      holders,
      extraHoldersForTotalCheck,
    });
  }
};

const appendMountedVehicleTankOverflowHolders = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly targetLiquids: ReadonlyMap<string, number>;
  readonly holders: ConcreteOverflowHolder[];
  readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
}): void => {
  const { env, s, targetLiquids, holders, extraHoldersForTotalCheck } = params;
  for (const vIdx of env.cone.coneVehicleOutcomes) {
    const vCount = s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0;
    if (vCount <= 0) {
      continue;
    }
    appendSingleVehicleTankOverflowHolders({
      env,
      s,
      vIdx,
      vCount,
      targetLiquids,
      holders,
      extraHoldersForTotalCheck,
    });
  }
};

interface GeneratorSinkEntry {
  readonly furnId: string;
  readonly liquid: string;
  readonly canBurnUnlimited: boolean;
  readonly finiteRoom: number;
}

const buildStandingGeneratorSinkEntry = (
  env: InternalEnv,
  s: SearchState,
  fId: string,
  targetLiquids: ReadonlyMap<string, number>,
): GeneratorSinkEntry | undefined => {
  const standing = furnCount(s.stock, fId);
  if (standing <= 0) {
    return undefined;
  }
  const spec = resolveGeneratorHousingBurnSpec(env.index.registry, fId, env.state.items);
  if (!(spec && targetLiquids.has(spec.liquid))) {
    return undefined;
  }
  if (spec.repairPlansTruncated && !spec.burnsWithoutService && !s.repairedGenFurniture.has(fId)) {
    env.powerBindingTruncated = true;
  }
  const canBurnUnlimited =
    spec.canBurnMechanically &&
    survivingPowerFurnCount(env.index, env.cone, s.stock, fId) >= 1 &&
    (spec.burnsWithoutService || s.repairedGenFurniture.has(fId));
  const crafted = Math.min(standing, s.stock.get(`${PROD_FURN_PFX}${fId}`) ?? 0);
  const placed = standing === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, standing - crafted);
  const placedFree = Math.max(0, spec.capacityMicrolitres - spec.placedInitialFuelMicrolitres);
  const rawRoom = addBounded(
    scaleAmount(spec.capacityMicrolitres, crafted, MAX_LIQUID_MICROLITRES),
    scaleAmount(placedFree, placed, MAX_LIQUID_MICROLITRES),
    MAX_LIQUID_MICROLITRES,
  );
  const used = s.genOverflowUsed.get(fId) ?? 0;
  const finiteRoom = rawRoom === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, rawRoom - used);
  return canBurnUnlimited || finiteRoom > EPSILON
    ? { furnId: fId, liquid: spec.liquid, canBurnUnlimited, finiteRoom }
    : undefined;
};

const collectStandingGeneratorSinkEntries = (
  env: InternalEnv,
  s: SearchState,
  targetLiquids: ReadonlyMap<string, number>,
): GeneratorSinkEntry[] => {
  const out: GeneratorSinkEntry[] = [];
  for (const fId of env.cone.coneFurniture) {
    const entry = buildStandingGeneratorSinkEntry(env, s, fId, targetLiquids);
    if (entry) {
      out.push(entry);
    }
  }
  return out;
};

const creditWitnessGeneratorOverflowForFurniture = (params: {
  readonly s: SearchState;
  readonly w: PowerGridWitness;
  readonly furnId: string;
  readonly liquid: string;
  readonly initialRem: number;
}): number => {
  const { s, w, furnId, liquid, initialRem } = params;
  let rem = initialRem;
  for (const n of w.nodes) {
    if (
      rem <= EPSILON ||
      n.furniture !== furnId ||
      n.device.kind !== 'generator' ||
      n.device.tank?.liquid !== liquid ||
      !s.powerGenFuel.has(n.id) ||
      furnCount(s.stock, n.furniture) < 1
    ) {
      continue;
    }
    const curLitres = s.powerGenFuel.get(n.id) ?? 0;
    const freeLitres = Math.max(0, n.device.tank.capacityLitres - curLitres);
    if (freeLitres <= EPSILON) {
      continue;
    }
    const addLitres = Math.min(freeLitres, rem / 1_000_000);
    s.powerGenFuel.set(n.id, curLitres + addLitres);
    rem -= addLitres * 1_000_000;
  }
  return rem;
};

const creditStandingGeneratorOverflowForFurniture = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly furnId: string;
  readonly liquid: string;
  readonly overflowMicrolitres: number;
}): void => {
  const { env, s, furnId, liquid, overflowMicrolitres } = params;
  s.genOverflowUsed.set(
    furnId,
    addBounded(s.genOverflowUsed.get(furnId) ?? 0, overflowMicrolitres, MAX_LIQUID_MICROLITRES),
  );
  let rem = overflowMicrolitres;
  for (const mId of env.cone.coneMachines) {
    if (rem <= EPSILON) {
      break;
    }
    for (const w of witnessesForFurniture(env.state, mId)) {
      rem = creditWitnessGeneratorOverflowForFurniture({ s, w, furnId, liquid, initialRem: rem });
    }
  }
};

const appendNonPourableConcreteHolders = (
  env: InternalEnv,
  s: SearchState,
  targetLiquids: ReadonlyMap<string, number>,
  holders: ConcreteOverflowHolder[],
): void => {
  const seen = new Set<string>();
  const addCandidate = (vId: string): void => {
    if (seen.has(vId)) {
      return;
    }
    seen.add(vId);
    const vessel = env.index.registry.items.get(vId)?.vessel;
    if (!vessel || vessel.pour !== undefined || vessel.capacityMicrolitres <= EPSILON) {
      return;
    }
    const freeCopies = looseServiceableNonSealedCopies(env, s, vId);
    if (freeCopies > 0) {
      holders.push({
        id: `nonPour:${vId}`,
        capacity: vessel.capacityMicrolitres,
        count: freeCopies,
        accepts: vessel.accepts,
        priority: 10,
      });
    }
  };
  for (const liq of targetLiquids.keys()) {
    for (const vId of env.index.fillableVesselsByLiquid.get(liq) ?? []) {
      addCandidate(vId);
    }
  }
  for (const vId of env.index.anyFillableVessels) {
    addCandidate(vId);
  }
};

const nonBurnablePourCoveredWithoutLight = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vId: string;
  readonly def: ItemDef;
  readonly burnAccepts: readonly string[];
  readonly deductOneCopy: boolean;
}): boolean => {
  const { env, s, vId, def, burnAccepts, deductOneCopy } = params;
  const { vessel } = def;
  if (!vessel || vessel.pour === undefined) {
    return true;
  }
  const nonBurnable = new Map<string, number>();
  for (const [liq, vol] of s.pourableLiquids) {
    if (
      vol > EPSILON &&
      Number.isFinite(vol) &&
      !burnAccepts.includes(liq) &&
      (vessel.accepts === 'any' || vessel.accepts.includes(liq))
    ) {
      nonBurnable.set(liq, vol);
    }
  }
  if (nonBurnable.size === 0) {
    return true;
  }
  const check = unconsumedVesselCapacityCoversLiquids({
    index: env.index,
    liquidSpend: nonBurnable,
    vesselCountAfterSpend: (id) => {
      const cnt = serviceablePourableVesselCount(env, s, id);
      if (id !== vId || !deductOneCopy || cnt === Number.POSITIVE_INFINITY) {
        return cnt;
      }
      return Math.max(0, cnt - 1);
    },
  });
  if (check.unproven) {
    env.powerBindingTruncated = true;
  }
  return check.ok;
};

const pushSingleLiquidFuelLightBurnHolder = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vId: string;
  readonly def: ItemDef;
  readonly vessel: NonNullable<ItemDef['vessel']>;
  readonly burnAccepts: readonly string[];
  readonly isSpent: boolean;
  readonly extraPreSpendIgniterCycles: number;
  readonly holders: ConcreteOverflowHolder[];
  readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
}): void => {
  const {
    env,
    s,
    vId,
    def,
    vessel,
    burnAccepts,
    isSpent,
    extraPreSpendIgniterCycles,
    holders,
    extraHoldersForTotalCheck,
  } = params;
  if (!lightNeedsFirestarter(def)) {
    holders.push({
      id: `lightBurn:${vId}`,
      capacity: Number.POSITIVE_INFINITY,
      count: Number.POSITIVE_INFINITY,
      accepts: burnAccepts,
      priority: 5,
    });
    extraHoldersForTotalCheck.push({
      capacity: Number.POSITIVE_INFINITY,
      count: Number.POSITIVE_INFINITY,
      accepts: burnAccepts,
    });
    return;
  }
  const availCycles = addBounded(
    availableStateIgniterCycles(env.index, s, isSpent ? undefined : vId),
    extraPreSpendIgniterCycles,
  );
  if (availCycles <= 0) {
    return;
  }
  holders.push({
    id: `lightBurnFire:${vId}`,
    capacity: vessel.capacityMicrolitres,
    count: availCycles,
    accepts: burnAccepts,
    priority: 5,
  });
  extraHoldersForTotalCheck.push({ capacity: vessel.capacityMicrolitres, count: availCycles, accepts: burnAccepts });
};

const hasSelfBurnableSealedLightFill = (env: InternalEnv, s: SearchState, def: ItemDef, vId: string): boolean => {
  if (def.vessel?.pour !== undefined) {
    return false;
  }
  const usable = env.state.replenishingPristineItems.has(vId)
    ? Number.POSITIVE_INFINITY
    : usableStateToolCopyCount(s, vId);
  if (usable <= 0) {
    return false;
  }
  let nonBurnableSealed = 0;
  let hasBurnable = false;
  for (const sfv of s.sealedFilledVessels) {
    if (sfv.item !== vId || sfv.remainingCount <= 0 || sfv.volumeMicrolitres <= EPSILON) {
      continue;
    }
    if (canSelfBurnLiquid(def, sfv.liquid)) {
      hasBurnable = true;
    } else {
      nonBurnableSealed = addBounded(nonBurnableSealed, sfv.remainingCount);
    }
  }
  return hasBurnable && (usable === Number.POSITIVE_INFINITY || usable > nonBurnableSealed);
};

const serviceableSelfBurnableLightCopies = (
  env: InternalEnv,
  s: SearchState,
  def: ItemDef | undefined,
  vId: string,
): number => {
  const base = serviceableVesselCopies(env, s, def?.vessel, vId);
  if (base > 0 || !def || !isLiquidFuelLight(def) || def.vessel?.pour !== undefined) {
    return base;
  }
  return hasSelfBurnableSealedLightFill(env, s, def, vId) ? 1 : 0;
};

const pushSelfEmptyLiquidFuelLightBurnHolder = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vId: string;
  readonly def: ItemDef;
  readonly vessel: NonNullable<ItemDef['vessel']>;
  readonly burnAccepts: readonly string[];
  readonly extraPreSpendIgniterCycles: number;
  readonly holders: ConcreteOverflowHolder[];
  readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
}): void => {
  const { env, s, vId, def, vessel, burnAccepts, extraPreSpendIgniterCycles, holders, extraHoldersForTotalCheck } =
    params;
  if (!lightNeedsFirestarter(def)) {
    holders.push({
      id: `lightBurnSelfEmpty:${vId}`,
      capacity: Number.POSITIVE_INFINITY,
      count: Number.POSITIVE_INFINITY,
      accepts: burnAccepts,
      priority: 4,
    });
    extraHoldersForTotalCheck.push({
      capacity: Number.POSITIVE_INFINITY,
      count: Number.POSITIVE_INFINITY,
      accepts: burnAccepts,
    });
    return;
  }
  const availCycles = addBounded(availableStateIgniterCycles(env.index, s, vId), extraPreSpendIgniterCycles);
  const remCycles = availCycles === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : availCycles - 1;
  if (remCycles <= 0) {
    return;
  }
  holders.push({
    id: `lightBurnSelfEmptyFire:${vId}`,
    capacity: vessel.capacityMicrolitres,
    count: remCycles,
    accepts: burnAccepts,
    priority: 4,
  });
  extraHoldersForTotalCheck.push({
    capacity: vessel.capacityMicrolitres,
    count: remCycles,
    accepts: burnAccepts,
  });
};

const tryAppendSingleLiquidFuelLightBurnHolder = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vId: string;
  readonly targetLiquids: ReadonlyMap<string, number>;
  readonly spentBurnerIds: ReadonlySet<string> | undefined;
  readonly extraPreSpendIgniterCycles: number;
  readonly holders: ConcreteOverflowHolder[];
  readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
}): void => {
  const { env, s, vId, targetLiquids, spentBurnerIds, extraPreSpendIgniterCycles, holders, extraHoldersForTotalCheck } =
    params;
  const def = env.index.registry.items.get(vId);
  const vessel = def?.vessel;
  if (!(vessel && vessel.capacityMicrolitres > EPSILON && isLiquidFuelLight(def))) {
    return;
  }
  const allBurnAccepts = def!.light!.liquidFuel!.accepts;
  const burnAccepts = allBurnAccepts.filter((liq) => targetLiquids.has(liq));
  if (burnAccepts.length === 0) {
    return;
  }
  const isSpent = spentBurnerIds?.has(vId) === true;
  const hasSurvivingEmpty = serviceableVesselCopies(env, s, vessel, vId) >= 1;
  if (!(isSpent || hasSurvivingEmpty)) {
    if (hasSelfBurnableSealedLightFill(env, s, def!, vId)) {
      pushSelfEmptyLiquidFuelLightBurnHolder({
        env,
        s,
        vId,
        def: def!,
        vessel,
        burnAccepts,
        extraPreSpendIgniterCycles,
        holders,
        extraHoldersForTotalCheck,
      });
    }
    return;
  }
  if (
    !nonBurnablePourCoveredWithoutLight({
      env,
      s,
      vId,
      def: def!,
      burnAccepts: allBurnAccepts,
      deductOneCopy: !isSpent && hasSurvivingEmpty,
    })
  ) {
    return;
  }
  pushSingleLiquidFuelLightBurnHolder({
    env,
    s,
    vId,
    def: def!,
    vessel,
    burnAccepts,
    isSpent,
    extraPreSpendIgniterCycles,
    holders,
    extraHoldersForTotalCheck,
  });
};

const appendLiquidFuelLightBurnHolders = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly targetLiquids: ReadonlyMap<string, number>;
  readonly spentBurnerIds: ReadonlySet<string> | undefined;
  readonly extraPreSpendIgniterCycles: number;
  readonly holders: ConcreteOverflowHolder[];
  readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
}): void => {
  const { env, s, targetLiquids, spentBurnerIds, extraPreSpendIgniterCycles, holders, extraHoldersForTotalCheck } =
    params;
  const seen = new Set<string>();
  const addLight = (vId: string): void => {
    if (seen.has(vId)) {
      return;
    }
    seen.add(vId);
    tryAppendSingleLiquidFuelLightBurnHolder({
      env,
      s,
      vId,
      targetLiquids,
      spentBurnerIds,
      extraPreSpendIgniterCycles,
      holders,
      extraHoldersForTotalCheck,
    });
  };
  for (const vId of spentBurnerIds ?? []) {
    addLight(vId);
  }
  for (const liq of targetLiquids.keys()) {
    for (const vId of env.index.fillableVesselsByLiquid.get(liq) ?? []) {
      addLight(vId);
    }
  }
  for (const vId of env.index.anyFillableVessels) {
    addLight(vId);
  }
};

const countFirestarterAllocCycles = (allocations: readonly ConcreteOverflowAllocation[]): number => {
  let total = 0;
  const selfEmptiedFire = new Set<string>();
  for (const alloc of allocations) {
    if (alloc.volumeMicrolitres <= EPSILON) {
      continue;
    }
    if (alloc.holderId.startsWith('lightBurnFire:')) {
      total = addBounded(total, alloc.count);
    } else if (alloc.holderId.startsWith('lightBurnSelfEmptyFire:')) {
      const vId = alloc.holderId.slice(23);
      total = addBounded(total, alloc.count);
      if (!selfEmptiedFire.has(vId)) {
        selfEmptiedFire.add(vId);
        total = addBounded(total, 1);
      }
    }
  }
  return total;
};

const appendDrainedReplenishingConcreteHolders = (
  s: SearchState,
  targetLiquids: ReadonlyMap<string, number>,
  holders: ConcreteOverflowHolder[],
  extraHoldersForTotalCheck: ExtraLiquidHolder[],
): void => {
  for (const liq of targetLiquids.keys()) {
    const drained = s.drainedReplenishingLiquid.get(liq) ?? 0;
    if (drained > EPSILON) {
      holders.push({ id: `drainedRepl:${liq}`, capacity: drained, count: 1, accepts: [liq], priority: 45 });
      extraHoldersForTotalCheck.push({ capacity: drained, count: 1, accepts: [liq] });
    }
  }
};

const buildConcreteOverflowHolders = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly targetLiquids: ReadonlyMap<string, number>;
  readonly spentBurnerIds?: ReadonlySet<string> | undefined;
  readonly extraPreSpendIgniterCycles?: number | undefined;
}): {
  readonly holders: ConcreteOverflowHolder[];
  readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
  readonly maxFirestarterCycles: number;
} => {
  const { env, s, targetLiquids, spentBurnerIds, extraPreSpendIgniterCycles = 0 } = params;
  const holders: ConcreteOverflowHolder[] = [];
  const extraHoldersForTotalCheck: ExtraLiquidHolder[] = [];
  appendDrainedReplenishingConcreteHolders(s, targetLiquids, holders, extraHoldersForTotalCheck);
  for (const gen of collectStandingGeneratorSinkEntries(env, s, targetLiquids)) {
    if (gen.canBurnUnlimited) {
      holders.push({
        id: `genBurn:${gen.furnId}`,
        capacity: Number.POSITIVE_INFINITY,
        count: 1,
        accepts: [gen.liquid],
        priority: 50,
      });
      extraHoldersForTotalCheck.push({ capacity: Number.POSITIVE_INFINITY, count: 1, accepts: [gen.liquid] });
    } else if (gen.finiteRoom > EPSILON) {
      holders.push({
        id: `genTank:${gen.furnId}`,
        capacity: gen.finiteRoom,
        count: 1,
        accepts: [gen.liquid],
        priority: 40,
      });
      extraHoldersForTotalCheck.push({ capacity: gen.finiteRoom, count: 1, accepts: [gen.liquid] });
    }
  }
  appendMountedVehicleTankOverflowHolders({ env, s, targetLiquids, holders, extraHoldersForTotalCheck });
  for (let i = 0; i < s.sealedFilledVessels.length; i += 1) {
    const sfv = s.sealedFilledVessels[i]!;
    if (sfv.remainingCount <= 0 || !targetLiquids.has(sfv.liquid)) {
      continue;
    }
    const cap = env.index.registry.items.get(sfv.item)?.vessel?.capacityMicrolitres ?? 0;
    const room = cap - sfv.volumeMicrolitres;
    if (room > EPSILON) {
      holders.push({ id: `sfv:${i}`, capacity: room, count: sfv.remainingCount, accepts: [sfv.liquid], priority: 20 });
      extraHoldersForTotalCheck.push({ capacity: room, count: sfv.remainingCount, accepts: [sfv.liquid] });
    }
  }
  appendNonPourableConcreteHolders(env, s, targetLiquids, holders);
  appendLiquidFuelLightBurnHolders({
    env,
    s,
    targetLiquids,
    spentBurnerIds,
    extraPreSpendIgniterCycles,
    holders,
    extraHoldersForTotalCheck,
  });
  const maxFirestarterCycles = addBounded(availableStateIgniterCycles(env.index, s), extraPreSpendIgniterCycles);
  return { holders, extraHoldersForTotalCheck, maxFirestarterCycles };
};

interface StateOverflowBranch {
  readonly state: SearchState;
  readonly pendingSfvAdds: BrokenFilledVesselState[];
  readonly pendingVtoAdds: VehicleTankOverflowState[];
  readonly selfEmptiedLights: Set<string>;
}

const cloneStateOverflowBranch = (branch: StateOverflowBranch): StateOverflowBranch => ({
  state: cloneSearchState(branch.state),
  pendingSfvAdds: branch.pendingSfvAdds.map((e) => ({ ...e })),
  pendingVtoAdds: branch.pendingVtoAdds.map((e) => ({ ...e })),
  selfEmptiedLights: new Set(branch.selfEmptiedLights),
});

const applyStateDonorTransitionsToOverflowBranches = (params: {
  readonly env: InternalEnv;
  readonly branch: StateOverflowBranch;
  readonly matches: (d: EmbeddedDonorState) => boolean;
  readonly transitions: readonly EmbeddedDonorFillTransition[];
  readonly nonDonorCount?: number | undefined;
  readonly preferNonDonorFirst?: boolean | undefined;
  readonly out: StateOverflowBranch[];
}): void => {
  const { env, branch, matches, transitions, nonDonorCount = 0, preferNonDonorFirst = true, out } = params;
  const active = transitions.filter((t) => t.copies > 0);
  if (active.length === 0) {
    out.push(branch);
    return;
  }
  const { groups, activeTransitions, plans, truncated } = planEmbeddedDonorProfileTransitions({
    donors: branch.state.embeddedDonors,
    matches,
    transitions: active,
    nonDonorCount,
    preferNonDonorFirst,
    maxBranches: MAX_DONOR_PROFILE_BRANCHES,
  });
  if (truncated) {
    env.powerBindingTruncated = true;
  }
  if (plans.length === 0) {
    out.push(branch);
    return;
  }
  if (plans.length === 1) {
    applyEmbeddedDonorTransitionPlan({
      donors: branch.state.embeddedDonors,
      groups,
      activeTransitions,
      plan: plans[0]!,
    });
    out.push(branch);
    return;
  }
  for (let k = 0; k < plans.length; k += 1) {
    if (out.length >= MAX_DONOR_PROFILE_BRANCHES) {
      env.powerBindingTruncated = true;
      break;
    }
    const next = k === plans.length - 1 ? branch : cloneStateOverflowBranch(branch);
    applyEmbeddedDonorTransitionPlan({
      donors: next.state.embeddedDonors,
      groups,
      activeTransitions,
      plan: plans[k]!,
    });
    out.push(next);
  }
};

const computeFreeNonDonorCount = (totalAvailable: number, donorCount: number): number => {
  if (totalAvailable === Number.POSITIVE_INFINITY) {
    return donorCount === Number.POSITIVE_INFINITY ? 0 : Number.POSITIVE_INFINITY;
  }
  const finiteDonors = donorCount === Number.POSITIVE_INFINITY ? totalAvailable : donorCount;
  return Math.max(0, totalAvailable - finiteDonors);
};

const countPendingSfvCopiesForItem = (pendingSfvAdds: readonly BrokenFilledVesselState[], vId: string): number => {
  let count = 0;
  for (const p of pendingSfvAdds) {
    if (p.item === vId && p.remainingCount > 0) {
      count = addBounded(count, p.remainingCount);
    }
  }
  return count;
};

const countEmptyEmbeddedDonorsForItem = (donors: readonly EmbeddedDonorState[], vId: string): number => {
  let count = 0;
  for (const d of donors) {
    if (d.item === vId && d.remainingCount > 0 && d.vesselFill === undefined) {
      count = addBounded(count, d.remainingCount);
    }
  }
  return count;
};

const countMatchingSealedEmbeddedDonors = (
  donors: readonly EmbeddedDonorState[],
  item: string,
  liquid: string,
  oldVol: number,
): number => {
  let count = 0;
  for (const d of donors) {
    const vf = d.vesselFill;
    if (
      d.item === item &&
      d.remainingCount > 0 &&
      vf &&
      !vf.pourable &&
      !vf.broken &&
      vf.liquid === liquid &&
      Math.abs(vf.volumeMicrolitres - oldVol) <= EPSILON
    ) {
      count = addBounded(count, d.remainingCount);
    }
  }
  return count;
};

const applySingleSealedOverflowAllocationBranches = (params: {
  readonly env: InternalEnv;
  readonly branch: StateOverflowBranch;
  readonly vId: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly copies: number;
  readonly out: StateOverflowBranch[];
}): void => {
  const { env, branch, vId, liquid, volumeMicrolitres, copies, out } = params;
  const target = branch.state;
  const def = env.index.registry.items.get(vId);
  const cap = def?.vessel?.capacityMicrolitres ?? 0;
  if (cap <= EPSILON || copies <= 0 || volumeMicrolitres <= EPSILON) {
    out.push(branch);
    return;
  }
  const pendingForItem = countPendingSfvCopiesForItem(branch.pendingSfvAdds, vId);
  const freeAvailable = remainingEmptyTankCopies(looseServiceableNonSealedCopies(env, target, vId), pendingForItem);
  const usable = env.state.replenishingPristineItems.has(vId)
    ? Number.POSITIVE_INFINITY
    : usableStateToolCopyCount(target, vId);
  const preSealed = countSealedFilledCopies({ env, s: target, def, itemId: vId, nonBurnableOnly: false });
  const consumesInfiniteEmptyCredit =
    !isReplenishingServiceableEmptyVessel(env, vId) &&
    usable === Number.POSITIVE_INFINITY &&
    preSealed === Number.POSITIVE_INFINITY;
  const emptyDonorCount = countEmptyEmbeddedDonorsForItem(target.embeddedDonors, vId);
  let rem = volumeMicrolitres;
  const fullCopies = Math.min(copies, Math.floor((rem + EPSILON) / cap));
  if (fullCopies > 0) {
    addSealedFilledVessel(target, { item: vId, liquid, volumeMicrolitres: cap, remainingCount: fullCopies });
    rem = Math.max(0, rem - fullCopies * cap);
  }
  const partialCopies = rem > EPSILON && fullCopies < copies ? 1 : 0;
  if (partialCopies > 0) {
    addSealedFilledVessel(target, { item: vId, liquid, volumeMicrolitres: rem, remainingCount: 1 });
  }
  const usedCopies = fullCopies + partialCopies;
  if (consumesInfiniteEmptyCredit && usedCopies > 0) {
    debitServiceableFreedSealedEmpty(target, vId, usedCopies);
  }
  const transitions: EmbeddedDonorFillTransition[] = [];
  if (fullCopies > 0) {
    transitions.push({ copies: fullCopies, nextFill: { liquid, volumeMicrolitres: cap, pourable: false } });
  }
  if (partialCopies > 0) {
    transitions.push({ copies: partialCopies, nextFill: { liquid, volumeMicrolitres: rem, pourable: false } });
  }
  applyStateDonorTransitionsToOverflowBranches({
    env,
    branch,
    matches: (d) => d.item === vId && d.vesselFill === undefined,
    transitions,
    nonDonorCount: computeFreeNonDonorCount(freeAvailable, emptyDonorCount),
    preferNonDonorFirst: true,
    out,
  });
};

const applyPartialSfvTopUpAllocationBranches = (params: {
  readonly env: InternalEnv;
  readonly branch: StateOverflowBranch;
  readonly sfvIdx: number;
  readonly volumeMicrolitres: number;
  readonly copies: number;
  readonly out: StateOverflowBranch[];
}): void => {
  const { env, branch, sfvIdx, volumeMicrolitres, copies, out } = params;
  const target = branch.state;
  const sfv = target.sealedFilledVessels[sfvIdx];
  if (!sfv || sfv.remainingCount <= 0 || copies <= 0 || volumeMicrolitres <= EPSILON) {
    out.push(branch);
    return;
  }
  const cap = env.index.registry.items.get(sfv.item)?.vessel?.capacityMicrolitres ?? 0;
  const oldVol = sfv.volumeMicrolitres;
  const room = cap - oldVol;
  if (room <= EPSILON) {
    out.push(branch);
    return;
  }
  const origCount = sfv.remainingCount;
  const used = origCount === Number.POSITIVE_INFINITY ? copies : Math.min(origCount, copies);
  if (sfv.remainingCount !== Number.POSITIVE_INFINITY) {
    sfv.remainingCount -= used;
  }
  let rem = volumeMicrolitres;
  const fullTops = Math.min(used, Math.floor((rem + EPSILON) / room));
  if (fullTops > 0) {
    branch.pendingSfvAdds.push({
      item: sfv.item,
      liquid: sfv.liquid,
      volumeMicrolitres: cap,
      remainingCount: fullTops,
    });
    rem = Math.max(0, rem - fullTops * room);
  }
  const partialTops = rem > EPSILON && fullTops < used ? 1 : 0;
  const partialVol = oldVol + rem;
  if (partialTops > 0) {
    branch.pendingSfvAdds.push({
      item: sfv.item,
      liquid: sfv.liquid,
      volumeMicrolitres: partialVol,
      remainingCount: 1,
    });
  }
  const matchingDonorCount = countMatchingSealedEmbeddedDonors(target.embeddedDonors, sfv.item, sfv.liquid, oldVol);
  const transitions: EmbeddedDonorFillTransition[] = [];
  if (fullTops > 0) {
    transitions.push({ copies: fullTops, nextFill: { liquid: sfv.liquid, volumeMicrolitres: cap, pourable: false } });
  }
  if (partialTops > 0) {
    transitions.push({
      copies: partialTops,
      nextFill: { liquid: sfv.liquid, volumeMicrolitres: partialVol, pourable: false },
    });
  }
  applyStateDonorTransitionsToOverflowBranches({
    env,
    branch,
    matches: (d) => {
      const vf = d.vesselFill;
      return Boolean(
        d.item === sfv.item &&
          vf &&
          !vf.pourable &&
          !vf.broken &&
          vf.liquid === sfv.liquid &&
          Math.abs(vf.volumeMicrolitres - oldVol) <= EPSILON,
      );
    },
    transitions,
    nonDonorCount: computeFreeNonDonorCount(origCount, matchingDonorCount),
    preferNonDonorFirst: true,
    out,
  });
};

const lookupVehicleTankFittingCapacity = (env: InternalEnv, tankKey: string): number => {
  const sep = tankKey.indexOf(':');
  if (sep <= 0) {
    return 0;
  }
  const vIdx = Number(tankKey.slice(0, sep));
  const fitId = tankKey.slice(sep + 1);
  const veh = env.world.vehicles[vIdx];
  if (!veh) {
    return 0;
  }
  const fit = cachedVehicleFittingPlan(env.index, veh).find((f) => f.id === fitId);
  return fit ? (env.index.registry.items.get(fit.part)?.vessel?.capacityMicrolitres ?? 0) : 0;
};

const applyEmptyVehicleTankOverflowAllocation = (params: {
  readonly env: InternalEnv;
  readonly target: SearchState;
  readonly tankKey: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly copies: number;
  readonly pendingVtoAdds: VehicleTankOverflowState[];
}): void => {
  const { env, target, tankKey, liquid, volumeMicrolitres, copies, pendingVtoAdds } = params;
  const cap = lookupVehicleTankFittingCapacity(env, tankKey);
  if (cap <= EPSILON || copies <= 0 || volumeMicrolitres <= EPSILON) {
    return;
  }
  addVehicleTankLiquid(target, liquid, volumeMicrolitres);
  let rem = volumeMicrolitres;
  const fullCopies = Math.min(copies, Math.floor((rem + EPSILON) / cap));
  if (fullCopies > 0) {
    pendingVtoAdds.push({ tankKey, liquid, volumeMicrolitres: cap, remainingCount: fullCopies });
    rem = Math.max(0, rem - fullCopies * cap);
  }
  if (rem > EPSILON && fullCopies < copies) {
    pendingVtoAdds.push({ tankKey, liquid, volumeMicrolitres: rem, remainingCount: 1 });
  }
};

const applyPartialVehicleTankOverflowAllocation = (params: {
  readonly env: InternalEnv;
  readonly target: SearchState;
  readonly vtoIdx: number;
  readonly volumeMicrolitres: number;
  readonly copies: number;
  readonly pendingVtoAdds: VehicleTankOverflowState[];
}): void => {
  const { env, target, vtoIdx, volumeMicrolitres, copies, pendingVtoAdds } = params;
  const entry = target.vehicleTankOverflow[vtoIdx];
  if (!entry || entry.remainingCount <= 0 || copies <= 0 || volumeMicrolitres <= EPSILON) {
    return;
  }
  const cap = lookupVehicleTankFittingCapacity(env, entry.tankKey);
  const room = cap - entry.volumeMicrolitres;
  if (room <= EPSILON) {
    return;
  }
  addVehicleTankLiquid(target, entry.liquid, volumeMicrolitres);
  const used = entry.remainingCount === Number.POSITIVE_INFINITY ? copies : Math.min(entry.remainingCount, copies);
  if (entry.remainingCount !== Number.POSITIVE_INFINITY) {
    entry.remainingCount -= used;
  }
  let rem = volumeMicrolitres;
  const fullTops = Math.min(used, Math.floor((rem + EPSILON) / room));
  if (fullTops > 0) {
    pendingVtoAdds.push({
      tankKey: entry.tankKey,
      liquid: entry.liquid,
      volumeMicrolitres: cap,
      remainingCount: fullTops,
    });
    rem = Math.max(0, rem - fullTops * room);
  }
  if (rem > EPSILON && fullTops < used) {
    pendingVtoAdds.push({
      tankKey: entry.tankKey,
      liquid: entry.liquid,
      volumeMicrolitres: entry.volumeMicrolitres + rem,
      remainingCount: 1,
    });
  }
};

const debitDrainedReplenishingLiquid = (target: SearchState, liq: string, volumeMicrolitres: number): void => {
  const cur = target.drainedReplenishingLiquid.get(liq) ?? 0;
  if (cur === Number.POSITIVE_INFINITY) {
    return;
  }
  const rem = Math.max(0, cur - volumeMicrolitres);
  if (rem <= EPSILON) {
    target.drainedReplenishingLiquid.delete(liq);
  } else {
    target.drainedReplenishingLiquid.set(liq, rem);
  }
};

const applyNonBranchingStateOverflowAlloc = (
  env: InternalEnv,
  branch: StateOverflowBranch,
  alloc: ConcreteOverflowAllocation,
): void => {
  const { state: target, pendingVtoAdds } = branch;
  if (alloc.holderId.startsWith('drainedRepl:')) {
    debitDrainedReplenishingLiquid(target, alloc.holderId.slice(12), alloc.volumeMicrolitres);
  } else if (alloc.holderId.startsWith('pourPool:')) {
    addPourableLiquid(target, alloc.liquid, alloc.volumeMicrolitres);
  } else if (alloc.holderId.startsWith('genTank:')) {
    creditStandingGeneratorOverflowForFurniture({
      env,
      s: target,
      furnId: alloc.holderId.slice(8),
      liquid: alloc.liquid,
      overflowMicrolitres: alloc.volumeMicrolitres,
    });
  } else if (alloc.holderId.startsWith('vehTankPart:')) {
    applyPartialVehicleTankOverflowAllocation({
      env,
      target,
      vtoIdx: Number(alloc.holderId.slice(12)),
      volumeMicrolitres: alloc.volumeMicrolitres,
      copies: alloc.count,
      pendingVtoAdds,
    });
  } else if (alloc.holderId.startsWith('vehTankEmpty:')) {
    applyEmptyVehicleTankOverflowAllocation({
      env,
      target,
      tankKey: alloc.holderId.slice(13),
      liquid: alloc.liquid,
      volumeMicrolitres: alloc.volumeMicrolitres,
      copies: alloc.count,
      pendingVtoAdds,
    });
  }
};

const collectDistinctBurnableSealedIndices = (
  entries: readonly BrokenFilledVesselState[],
  def: ItemDef,
  vId: string,
): number[] => {
  const burnableIndices: number[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < entries.length; i += 1) {
    const sfv = entries[i]!;
    if (
      sfv.item !== vId ||
      sfv.remainingCount <= 0 ||
      sfv.volumeMicrolitres <= EPSILON ||
      !canSelfBurnLiquid(def, sfv.liquid)
    ) {
      continue;
    }
    const sig = `${sfv.liquid}@${canonNum(sfv.volumeMicrolitres)}`;
    if (!seen.has(sig)) {
      seen.add(sig);
      burnableIndices.push(i);
    }
  }
  return burnableIndices;
};

const emitSelfEmptiedLightChild = (params: {
  readonly env: InternalEnv;
  readonly child: StateOverflowBranch;
  readonly vId: string;
  readonly sfvIdx: number;
  readonly touchedLiquids: Set<string>;
  readonly out: StateOverflowBranch[];
}): void => {
  const { env, child, vId, sfvIdx, touchedLiquids, out } = params;
  child.selfEmptiedLights.add(vId);
  const sfv = child.state.sealedFilledVessels[sfvIdx]!;
  const origCount = sfv.remainingCount;
  const burnedLiq = sfv.liquid;
  const burnedVol = sfv.volumeMicrolitres;
  touchedLiquids.add(burnedLiq);
  if (sfv.remainingCount === Number.POSITIVE_INFINITY) {
    if (!isReplenishingEmptyVessel(env, vId)) {
      child.state.freedSealedEmpty.set(vId, addBounded(child.state.freedSealedEmpty.get(vId) ?? 0, 1));
    }
  } else {
    sfv.remainingCount -= 1;
  }
  const matchingDonorCount = countMatchingSealedEmbeddedDonors(child.state.embeddedDonors, vId, burnedLiq, burnedVol);
  applyStateDonorTransitionsToOverflowBranches({
    env,
    branch: child,
    matches: (d) =>
      Boolean(
        d.item === vId &&
          d.vesselFill &&
          !d.vesselFill.pourable &&
          !d.vesselFill.broken &&
          d.vesselFill.liquid === burnedLiq &&
          Math.abs(d.vesselFill.volumeMicrolitres - burnedVol) <= EPSILON,
      ),
    transitions: [{ copies: 1, nextFill: undefined }],
    nonDonorCount: computeFreeNonDonorCount(origCount, matchingDonorCount),
    preferNonDonorFirst: false,
    out,
  });
};

const applySelfEmptyLightOverflowBranches = (params: {
  readonly env: InternalEnv;
  readonly branches: readonly StateOverflowBranch[];
  readonly vId: string;
  readonly touchedLiquids: Set<string>;
}): { readonly branches: StateOverflowBranch[]; readonly emptiedNow: boolean } => {
  const { env, branches, vId, touchedLiquids } = params;
  const def = env.index.registry.items.get(vId);
  if (!def) {
    return { branches: [...branches], emptiedNow: false };
  }
  const out: StateOverflowBranch[] = [];
  let emptiedNow = false;
  for (const branch of branches) {
    if (branch.selfEmptiedLights.has(vId)) {
      out.push(branch);
      continue;
    }
    const burnableIndices = collectDistinctBurnableSealedIndices(branch.state.sealedFilledVessels, def, vId);
    if (burnableIndices.length === 0) {
      continue;
    }
    emptiedNow = true;
    for (let bIdx = 0; bIdx < burnableIndices.length; bIdx += 1) {
      const child = bIdx === burnableIndices.length - 1 ? branch : cloneStateOverflowBranch(branch);
      emitSelfEmptiedLightChild({ env, child, vId, sfvIdx: burnableIndices[bIdx]!, touchedLiquids, out });
    }
  }
  return { branches: out, emptiedNow };
};

const applySingleConcreteOverflowAllocationBranches = (params: {
  readonly env: InternalEnv;
  readonly branches: readonly StateOverflowBranch[];
  readonly alloc: ConcreteOverflowAllocation;
  readonly touchedLiquids: Set<string>;
}): { readonly branches: StateOverflowBranch[]; readonly fireCycles: number } => {
  const { env, branches, alloc, touchedLiquids } = params;
  if (
    alloc.holderId.startsWith('genBurn:') ||
    alloc.holderId.startsWith('lightBurn:') ||
    alloc.holderId.startsWith('pourPoolInf:')
  ) {
    return { branches: [...branches], fireCycles: 0 };
  }
  if (alloc.holderId.startsWith('lightBurnFire:')) {
    return { branches: [...branches], fireCycles: alloc.count };
  }
  if (alloc.holderId.startsWith('lightBurnSelfEmpty:')) {
    const res = applySelfEmptyLightOverflowBranches({
      env,
      branches,
      vId: alloc.holderId.slice(19),
      touchedLiquids,
    });
    return { branches: res.branches, fireCycles: 0 };
  }
  if (alloc.holderId.startsWith('lightBurnSelfEmptyFire:')) {
    const res = applySelfEmptyLightOverflowBranches({
      env,
      branches,
      vId: alloc.holderId.slice(23),
      touchedLiquids,
    });
    return { branches: res.branches, fireCycles: addBounded(alloc.count, res.emptiedNow ? 1 : 0) };
  }
  if (alloc.holderId.startsWith('sfv:')) {
    const next: StateOverflowBranch[] = [];
    const sfvIdx = Number(alloc.holderId.slice(4));
    for (const branch of branches) {
      applyPartialSfvTopUpAllocationBranches({
        env,
        branch,
        sfvIdx,
        volumeMicrolitres: alloc.volumeMicrolitres,
        copies: alloc.count,
        out: next,
      });
    }
    return { branches: next, fireCycles: 0 };
  }
  if (alloc.holderId.startsWith('nonPour:')) {
    const next: StateOverflowBranch[] = [];
    const vId = alloc.holderId.slice(8);
    for (const branch of branches) {
      applySingleSealedOverflowAllocationBranches({
        env,
        branch,
        vId,
        liquid: alloc.liquid,
        volumeMicrolitres: alloc.volumeMicrolitres,
        copies: alloc.count,
        out: next,
      });
    }
    return { branches: next, fireCycles: 0 };
  }
  for (const branch of branches) {
    applyNonBranchingStateOverflowAlloc(env, branch, alloc);
  }
  return { branches: [...branches], fireCycles: 0 };
};

const applyConcreteOverflowAllocationsBranches = (
  env: InternalEnv,
  target: SearchState,
  allocations: readonly ConcreteOverflowAllocation[],
  extraPreSpendIgniterCycles = 0,
): SearchState[] => {
  let branches: StateOverflowBranch[] = [
    { state: target, pendingSfvAdds: [], pendingVtoAdds: [], selfEmptiedLights: new Set() },
  ];
  const touchedLiquids = new Set<string>();
  let fireCyclesUsed = 0;
  for (const alloc of allocations) {
    if (alloc.volumeMicrolitres <= EPSILON) {
      continue;
    }
    touchedLiquids.add(alloc.liquid);
    const { branches: nextBranches, fireCycles } = applySingleConcreteOverflowAllocationBranches({
      env,
      branches,
      alloc,
      touchedLiquids,
    });
    branches = nextBranches;
    if (fireCycles > 0) {
      fireCyclesUsed = addBounded(fireCyclesUsed, fireCycles);
    }
  }
  const remDebit = Math.max(0, fireCyclesUsed - extraPreSpendIgniterCycles);
  const out: SearchState[] = [];
  for (const { state, pendingSfvAdds, pendingVtoAdds } of branches) {
    if (remDebit > 0) {
      debitStateIgniterCycles(env.index, state, remDebit);
    }
    compactSealedFilledVessels(state);
    for (const add of pendingSfvAdds) {
      addSealedFilledVessel(state, add);
    }
    compactVehicleTankOverflow(state);
    for (const add of pendingVtoAdds) {
      addVehicleTankOverflowEntry(state, add);
    }
    for (const liq of touchedLiquids) {
      syncLiquidStockKey(state, liq);
    }
    out.push(state);
  }
  return out;
};

const collectFinitePositivePourableLiquids = (s: SearchState): Map<string, number> => {
  const currentPour = new Map<string, number>();
  for (const [liq, val] of s.pourableLiquids) {
    if (val > EPSILON && Number.isFinite(val)) {
      currentPour.set(liq, val);
    }
  }
  return currentPour;
};

const applySinglePourBranchAssignmentBranches = (params: {
  readonly env: InternalEnv;
  readonly target: SearchState;
  readonly currentPour: ReadonlyMap<string, number>;
  readonly branchPour: ReadonlyMap<string, number>;
  readonly allocs: readonly ConcreteOverflowAllocation[];
  readonly extraPreSpendIgniterCycles: number;
}): SearchState[] => {
  const { env, target, currentPour, branchPour, allocs, extraPreSpendIgniterCycles } = params;
  for (const liq of currentPour.keys()) {
    const nextVol = branchPour.get(liq) ?? 0;
    if (nextVol > EPSILON) {
      target.pourableLiquids.set(liq, nextVol);
    } else {
      target.pourableLiquids.delete(liq);
    }
  }
  const nextStates = applyConcreteOverflowAllocationsBranches(env, target, allocs, extraPreSpendIgniterCycles);
  for (const st of nextStates) {
    for (const liq of currentPour.keys()) {
      syncLiquidStockKey(st, liq);
    }
  }
  return nextStates;
};

const emitReconciledPourBranchStates = (params: {
  readonly env: InternalEnv;
  readonly base: SearchState;
  readonly reuseBase: boolean;
  readonly currentPour: ReadonlyMap<string, number>;
  readonly branchPour: ReadonlyMap<string, number>;
  readonly holders: readonly ConcreteOverflowHolder[];
  readonly maxFirestarterCycles: number;
  readonly extraPreSpendIgniterCycles: number;
  readonly out: SearchState[];
}): void => {
  const {
    env,
    base,
    reuseBase,
    currentPour,
    branchPour,
    holders,
    maxFirestarterCycles,
    extraPreSpendIgniterCycles,
    out,
  } = params;
  const overflowDemands = new Map<string, number>();
  for (const [liq, prevVol] of currentPour) {
    const ov = Math.max(0, prevVol - (branchPour.get(liq) ?? 0));
    if (ov > EPSILON) {
      overflowDemands.set(liq, ov);
    }
  }
  const result = findConcreteLiquidOverflowAssignments({ demands: overflowDemands, holders });
  if (result.unproven) {
    env.powerBindingTruncated = true;
  }
  if (!result.ok) {
    return;
  }
  const valid = result.assignments.filter((a) => countFirestarterAllocCycles(a) <= maxFirestarterCycles);
  for (let idx = 0; idx < valid.length; idx += 1) {
    const target = reuseBase && idx === valid.length - 1 ? base : cloneSearchState(base);
    for (const st of applySinglePourBranchAssignmentBranches({
      env,
      target,
      currentPour,
      branchPour,
      allocs: valid[idx]!,
      extraPreSpendIgniterCycles,
    })) {
      out.push(st);
    }
  }
};

const computeSpentBurnerIdsForState = (
  env: InternalEnv,
  s: SearchState,
  spentLightPreServiceable: ReadonlyMap<string, number> | undefined,
): Set<string> | undefined => {
  if (!spentLightPreServiceable || spentLightPreServiceable.size === 0) {
    return undefined;
  }
  const ids = new Set<string>();
  for (const [vId, preServ] of spentLightPreServiceable) {
    if (preServ <= 0) {
      continue;
    }
    const def = env.index.registry.items.get(vId);
    const postServ = serviceableSelfBurnableLightCopies(env, s, def, vId);
    if (preServ === Number.POSITIVE_INFINITY || postServ < preServ) {
      ids.add(vId);
    }
  }
  return ids.size > 0 ? ids : undefined;
};

const reconcilePourableLiquidsAfterVesselSpend = (
  env: InternalEnv,
  s: SearchState,
  spentLightPreServiceable?: ReadonlyMap<string, number>,
  extraPreSpendIgniterCycles = 0,
): SearchState[] => {
  const currentPour = collectFinitePositivePourableLiquids(s);
  if (currentPour.size === 0) {
    return [s];
  }
  const pourVesselCount = (vId: string): number => serviceablePourableVesselCount(env, s, vId);
  const pourCheck = unconsumedVesselCapacityCoversLiquids({
    index: env.index,
    liquidSpend: currentPour,
    vesselCountAfterSpend: pourVesselCount,
  });
  if (pourCheck.unproven) {
    env.powerBindingTruncated = true;
  }
  if (pourCheck.ok) {
    return [s];
  }
  const spentBurnerIds = computeSpentBurnerIdsForState(env, s, spentLightPreServiceable);
  const { holders, extraHoldersForTotalCheck, maxFirestarterCycles } = buildConcreteOverflowHolders({
    env,
    s,
    targetLiquids: currentPour,
    spentBurnerIds,
    extraPreSpendIgniterCycles,
  });
  const totalCheck = unconsumedVesselCapacityCoversLiquids({
    index: env.index,
    liquidSpend: currentPour,
    vesselCountAfterSpend: (vId) => looseServiceableNonSealedCopies(env, s, vId),
    extraHolders: extraHoldersForTotalCheck,
  });
  if (totalCheck.unproven) {
    env.powerBindingTruncated = true;
  }
  if (!totalCheck.ok) {
    return [];
  }
  const pourBranches = computeVesselClampedLiquidBranches({
    index: env.index,
    currentLiquids: currentPour,
    vesselCount: pourVesselCount,
    onTruncated: () => {
      env.powerBindingTruncated = true;
    },
  });
  const out: SearchState[] = [];
  for (let i = 0; i < pourBranches.length; i += 1) {
    emitReconciledPourBranchStates({
      env,
      base: s,
      reuseBase: i === pourBranches.length - 1,
      currentPour,
      branchPour: pourBranches[i]!,
      holders,
      maxFirestarterCycles,
      extraPreSpendIgniterCycles,
      out,
    });
  }
  return out;
};

const reconcileFrontierPourableLiquids = (
  env: InternalEnv,
  states: readonly SearchState[],
  spentLightPreServiceable?: ReadonlyMap<string, number>,
  extraPreSpendIgniterCycles = 0,
): SearchState[] => {
  const reconciled: SearchState[] = [];
  for (const st of states) {
    reconciled.push(
      ...reconcilePourableLiquidsAfterVesselSpend(env, st, spentLightPreServiceable, extraPreSpendIgniterCycles),
    );
  }
  return reconciled;
};

const collectRemainingLiquidSpendAfterSealed = (
  env: InternalEnv,
  s: SearchState,
  liquidSpend: ReadonlyMap<string, number>,
): { readonly remNeed: Map<string, number>; readonly anyTankDraw: boolean } | undefined => {
  const remNeed = new Map<string, number>();
  let anyTankDraw = false;
  for (const [liq, need] of liquidSpend) {
    if (need <= EPSILON) {
      continue;
    }
    const sealed = sealedLiquidTotal(s, liq);
    const trans = transferableLiquidInState(env, s, liq);
    if (addBounded(sealed, trans, MAX_LIQUID_MICROLITRES) + EPSILON < need) {
      return undefined;
    }
    const rem = sealed === Number.POSITIVE_INFINITY ? 0 : Math.max(0, need - sealed);
    if (rem <= EPSILON) {
      continue;
    }
    if (s.infinitePourableLiquids.has(liq)) {
      continue;
    }
    const pourCur = s.pourableLiquids.get(liq) ?? 0;
    if (rem > pourCur + EPSILON) {
      anyTankDraw = true;
    }
    remNeed.set(liq, rem);
  }
  return { remNeed, anyTankDraw };
};

const collectRefillableSealedHolders = (
  env: InternalEnv,
  s: SearchState,
  remNeed: ReadonlyMap<string, number>,
): ExtraLiquidHolder[] => {
  const extraHolders: ExtraLiquidHolder[] = [];
  for (const sfv of s.sealedFilledVessels) {
    if (sfv.remainingCount <= 0 || !remNeed.has(sfv.liquid)) {
      continue;
    }
    const cap = env.index.registry.items.get(sfv.item)?.vessel?.capacityMicrolitres ?? 0;
    const room = cap - sfv.volumeMicrolitres;
    if (room > EPSILON && hasUnoccupiedPourableVesselInState(env, s, sfv.liquid)) {
      extraHolders.push({ capacity: room, count: sfv.remainingCount, accepts: [sfv.liquid] });
    }
  }
  return extraHolders;
};

const canDrawCraftingLiquids = (
  env: InternalEnv,
  s: SearchState,
  liquidSpend: ReadonlyMap<string, number>,
): boolean => {
  const parsed = collectRemainingLiquidSpendAfterSealed(env, s, liquidSpend);
  if (parsed === undefined) {
    return false;
  }
  const { remNeed, anyTankDraw } = parsed;
  if (remNeed.size === 0 || !anyTankDraw) {
    return true;
  }
  const jointDemand = new Map<string, number>();
  for (const [other, vol] of s.pourableLiquids) {
    if (vol > EPSILON && Number.isFinite(vol)) {
      jointDemand.set(other, vol);
    }
  }
  for (const [liq, rem] of remNeed) {
    const prev = jointDemand.get(liq) ?? 0;
    if (rem > prev) {
      jointDemand.set(liq, rem);
    }
  }
  const res = unconsumedVesselCapacityCoversLiquids({
    index: env.index,
    liquidSpend: jointDemand,
    vesselCountAfterSpend: (vId) => looseServiceableNonSealedCopies(env, s, vId),
    extraHolders: collectRefillableSealedHolders(env, s, remNeed),
  });
  if (res.unproven) {
    env.powerBindingTruncated = true;
  }
  return res.ok;
};

const expandStateDonorBranch = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly matches: (d: EmbeddedDonorState) => boolean;
  readonly active: readonly EmbeddedDonorFillTransition[];
  readonly nonDonorCount?: number | undefined;
  readonly preferNonDonorFirst?: boolean | undefined;
  readonly out: SearchState[];
}): void => {
  const { env, s, matches, active, nonDonorCount = 0, preferNonDonorFirst = true, out } = params;
  const { groups, activeTransitions, plans, truncated } = planEmbeddedDonorProfileTransitions({
    donors: s.embeddedDonors,
    matches,
    transitions: active,
    nonDonorCount,
    preferNonDonorFirst,
    maxBranches: MAX_DONOR_PROFILE_BRANCHES,
  });
  if (truncated) {
    env.powerBindingTruncated = true;
  }
  if (plans.length <= 1) {
    if (plans.length === 1) {
      applyEmbeddedDonorTransitionPlan({ donors: s.embeddedDonors, groups, activeTransitions, plan: plans[0]! });
    }
    out.push(s);
    return;
  }
  for (let k = 0; k < plans.length; k += 1) {
    if (out.length >= MAX_DONOR_PROFILE_BRANCHES) {
      env.powerBindingTruncated = true;
      break;
    }
    const next = k === plans.length - 1 ? s : cloneSearchState(s);
    applyEmbeddedDonorTransitionPlan({ donors: next.embeddedDonors, groups, activeTransitions, plan: plans[k]! });
    out.push(next);
  }
};

const applyStateDonorTransitionsToBranches = (params: {
  readonly env: InternalEnv;
  readonly branches: readonly SearchState[];
  readonly matches: (d: EmbeddedDonorState) => boolean;
  readonly transitions: readonly EmbeddedDonorFillTransition[];
  readonly nonDonorCount?: ((s: SearchState) => number) | undefined;
  readonly preferNonDonorFirst?: boolean | undefined;
}): SearchState[] => {
  const { env, branches, matches, transitions, nonDonorCount, preferNonDonorFirst = true } = params;
  const active = transitions.filter((t) => t.copies > 0);
  if (active.length === 0) {
    return [...branches];
  }
  const out: SearchState[] = [];
  for (const s of branches) {
    expandStateDonorBranch({
      env,
      s,
      matches,
      active,
      nonDonorCount: nonDonorCount?.(s) ?? 0,
      preferNonDonorFirst,
      out,
    });
  }
  return out;
};

const computeStateSealedDebitPlan = (
  ref: BrokenFilledVesselState,
  initialRem: number,
  splitAdds: BrokenFilledVesselState[],
): {
  readonly rem: number;
  readonly emptiedCopies: number;
  readonly partialLeftover: number;
  readonly totalConsumed: number;
} => {
  const { item, liquid, volumeMicrolitres: prevVol, remainingCount } = ref;
  const isInf = remainingCount === Number.POSITIVE_INFINITY;
  const fullCopies = isInf
    ? Math.floor((initialRem + EPSILON) / prevVol)
    : Math.min(remainingCount, Math.floor((initialRem + EPSILON) / prevVol));
  let rem = Math.max(0, initialRem - fullCopies * prevVol);
  const availAfterFull = isInf ? Number.POSITIVE_INFINITY : remainingCount - fullCopies;
  let partialLeftover = 0;
  let extraEmpty = 0;
  if (rem > EPSILON && availAfterFull > 0) {
    const leftover = prevVol - rem;
    if (leftover > EPSILON) {
      partialLeftover = leftover;
      splitAdds.push({ item, liquid, volumeMicrolitres: leftover, remainingCount: 1 });
    } else {
      extraEmpty = 1;
    }
    rem = 0;
  }
  const emptiedCopies = fullCopies + extraEmpty;
  const totalConsumed = emptiedCopies + (partialLeftover > EPSILON ? 1 : 0);
  return { rem, emptiedCopies, partialLeftover, totalConsumed };
};

const debitStateSealedVesselEntryAcrossBranches = (params: {
  readonly env: InternalEnv;
  readonly branches: readonly SearchState[];
  readonly sfvIdx: number;
  readonly initialRem: number;
  readonly splitAdds: BrokenFilledVesselState[];
}): { readonly rem: number; readonly branches: SearchState[] } => {
  const { env, branches, sfvIdx, initialRem, splitAdds } = params;
  const ref = branches[0]?.sealedFilledVessels[sfvIdx];
  if (!ref || ref.remainingCount <= 0 || ref.volumeMicrolitres <= EPSILON || initialRem <= EPSILON) {
    return { rem: initialRem, branches: [...branches] };
  }
  const { item, liquid, volumeMicrolitres: prevVol, remainingCount } = ref;
  const isInf = remainingCount === Number.POSITIVE_INFINITY;
  const hasInfiniteSealed =
    isInf ||
    branches[0]!.sealedFilledVessels.some((e) => e.item === item && e.remainingCount === Number.POSITIVE_INFINITY);
  const { rem, emptiedCopies, partialLeftover, totalConsumed } = computeStateSealedDebitPlan(
    ref,
    initialRem,
    splitAdds,
  );
  if (totalConsumed <= 0) {
    return { rem, branches: [...branches] };
  }
  for (const s of branches) {
    if (!isInf) {
      s.sealedFilledVessels[sfvIdx]!.remainingCount -= totalConsumed;
    }
    if (hasInfiniteSealed && emptiedCopies > 0) {
      s.freedSealedEmpty.set(item, addBounded(s.freedSealedEmpty.get(item) ?? 0, emptiedCopies));
    }
  }
  const transitions: EmbeddedDonorFillTransition[] = [
    ...(emptiedCopies > 0 ? [{ copies: emptiedCopies, nextFill: undefined }] : []),
    ...(partialLeftover > EPSILON
      ? [{ copies: 1, nextFill: { liquid, volumeMicrolitres: partialLeftover, pourable: false } }]
      : []),
  ];
  const nextBranches = applyStateDonorTransitionsToBranches({
    env,
    branches,
    matches: (d) =>
      Boolean(
        d.item === item &&
          d.vesselFill &&
          !d.vesselFill.pourable &&
          !d.vesselFill.broken &&
          d.vesselFill.liquid === liquid &&
          Math.abs(d.vesselFill.volumeMicrolitres - prevVol) <= EPSILON,
      ),
    transitions,
    nonDonorCount: (s) =>
      computeFreeNonDonorCount(
        remainingCount,
        countMatchingSealedEmbeddedDonors(s.embeddedDonors, item, liquid, prevVol),
      ),
    preferNonDonorFirst: false,
  });
  return { rem, branches: nextBranches };
};

const compactSealedFilledVessels = (s: SearchState): void => {
  if (!s.sealedFilledVessels.some((sfv) => sfv.remainingCount <= 0)) {
    return;
  }
  let writeIdx = 0;
  for (const entry of s.sealedFilledVessels) {
    if (entry.remainingCount > 0) {
      s.sealedFilledVessels[writeIdx] = entry;
      writeIdx += 1;
    }
  }
  s.sealedFilledVessels.length = writeIdx;
};

const debitSingleCraftingLiquidBranches = (
  env: InternalEnv,
  branches: readonly SearchState[],
  liq: string,
  need: number,
): SearchState[] => {
  const [ref] = branches;
  if (!ref || need <= EPSILON) {
    return [...branches];
  }
  const matchingIndices = ref.sealedFilledVessels
    .map((sfv, idx) => ({ sfv, idx }))
    .filter(({ sfv }) => sfv.liquid === liq && sfv.remainingCount > 0 && sfv.volumeMicrolitres > EPSILON)
    .sort((a, b) => {
      const aInCone = env.cone.coneItems.has(a.sfv.item) ? 0 : 1;
      const bInCone = env.cone.coneItems.has(b.sfv.item) ? 0 : 1;
      if (aInCone !== bInCone) {
        return aInCone - bInCone;
      }
      return a.sfv.volumeMicrolitres - b.sfv.volumeMicrolitres;
    })
    .map(({ idx }) => idx);
  let curBranches: SearchState[] = [...branches];
  let rem = need;
  const splitAdds: BrokenFilledVesselState[] = [];
  for (const sfvIdx of matchingIndices) {
    if (rem <= EPSILON) {
      break;
    }
    ({ rem, branches: curBranches } = debitStateSealedVesselEntryAcrossBranches({
      env,
      branches: curBranches,
      sfvIdx,
      initialRem: rem,
      splitAdds,
    }));
  }
  for (const s of curBranches) {
    compactSealedFilledVessels(s);
    for (const add of splitAdds) {
      addSealedFilledVessel(s, { ...add });
    }
    if (rem > EPSILON) {
      debitTransferableLiquid(env, s, liq, rem);
    }
    syncLiquidStockKey(s, liq);
  }
  return curBranches;
};

const debitStateCraftingLiquidsBranches = (
  env: InternalEnv,
  s: SearchState,
  liquidSpend: ReadonlyMap<string, number>,
): SearchState[] => {
  let branches: SearchState[] = [s];
  for (const [liq, need] of liquidSpend) {
    branches = debitSingleCraftingLiquidBranches(env, branches, liq, need);
  }
  return branches;
};

interface FurnitureDoorLockKeys {
  readonly ldfKey: string | undefined;
  readonly lkdKeys: readonly string[];
  readonly ukdKeys: readonly string[];
}

const collectFurnitureDoorLockTagKeys = (cone: ConeData, furnId: string): FurnitureDoorLockKeys => {
  const ukPrefix = `${furnId}\0`;
  const ldfKey = cone.coneLockedDoorFurniture.has(furnId) ? `${LOCKFURN_PFX}${furnId}` : undefined;
  const lkdKeys: string[] = [];
  for (const lkDoor of cone.coneLockedKeyedDoors) {
    if (lkDoor.startsWith(ukPrefix)) {
      lkdKeys.push(`${LOCKKEYED_PFX}${lkDoor}`);
    }
  }
  const ukdKeys: string[] = [];
  for (const ukDoor of cone.coneUnlockedKeyedDoors) {
    if (ukDoor.startsWith(ukPrefix)) {
      ukdKeys.push(`${UKDOOR_PFX}${ukDoor}`);
    }
  }
  return { ldfKey, lkdKeys, ukdKeys };
};

const decrementStockKeyByOne = (stock: Map<string, number>, key: string): void => {
  const nextVal = (stock.get(key) ?? 0) - 1;
  if (nextVal <= 0) {
    stock.delete(key);
  } else {
    stock.set(key, nextVal);
  }
};

const sumPositiveStockKeys = (
  stock: ReadonlyMap<string, number>,
  keys: readonly string[],
): { readonly total: number; readonly positive: string[] } => {
  let total = 0;
  const positive: string[] = [];
  for (const k of keys) {
    const cnt = stock.get(k) ?? 0;
    if (cnt > 0) {
      total = addBounded(total, cnt);
      positive.push(k);
    }
  }
  return { total, positive };
};

const applyDoorLockClampDecrement = (params: {
  readonly branch: SearchState;
  readonly branchIdx: number;
  readonly posUkd: readonly string[];
  readonly posLkd: readonly string[];
  readonly ldfKey: string | undefined;
}): void => {
  const { branch, branchIdx, posUkd, posLkd, ldfKey } = params;
  if (branchIdx < posUkd.length) {
    decrementStockKeyByOne(branch.stock, posUkd[branchIdx]!);
    return;
  }
  if (branchIdx < posUkd.length + posLkd.length) {
    decrementStockKeyByOne(branch.stock, posLkd[branchIdx - posUkd.length]!);
    if (ldfKey !== undefined && (branch.stock.get(ldfKey) ?? 0) > 0) {
      decrementStockKeyByOne(branch.stock, ldfKey);
    }
    return;
  }
  decrementStockKeyByOne(branch.stock, ldfKey!);
};

const fixedDoorLockCapSumForFurniture = (fixedKeyedDoorCaps: ReadonlyMap<string, number>, furnId: string): number => {
  const prefix = `${furnId}\0`;
  let total = 0;
  for (const [k, cnt] of fixedKeyedDoorCaps) {
    if (cnt > 0 && k.startsWith(prefix)) {
      total = addBounded(total, cnt);
    }
  }
  return total;
};

const collectFurnitureKeyedPairs = (keys: FurnitureDoorLockKeys, furnId: string): Set<string> => {
  const prefix = `${furnId}\0`;
  const keyedPairs = new Set<string>();
  for (const k of keys.lkdKeys) {
    const keyed = k.slice(LOCKKEYED_PFX.length);
    if (keyed.startsWith(prefix)) {
      keyedPairs.add(keyed);
    }
  }
  for (const k of keys.ukdKeys) {
    const keyed = k.slice(UKDOOR_PFX.length);
    if (keyed.startsWith(prefix)) {
      keyedPairs.add(keyed);
    }
  }
  return keyedPairs;
};

const stepClampPerKeyedDoorLockState = (params: {
  readonly st: SearchState;
  readonly furnId: string;
  readonly keys: FurnitureDoorLockKeys;
  readonly nonRem: number;
  readonly remCount: number;
  readonly nextFrontier: SearchState[];
}): boolean => {
  const { st, furnId, keys, nonRem, remCount, nextFrontier } = params;
  for (const keyed of collectFurnitureKeyedPairs(keys, furnId)) {
    const lkdKey = `${LOCKKEYED_PFX}${keyed}`;
    const ukdKey = `${UKDOOR_PFX}${keyed}`;
    const lkd = st.stock.get(lkdKey) ?? 0;
    const ukd = st.stock.get(ukdKey) ?? 0;
    const keyedBound = addBounded(Math.min(st.fixedKeyedDoorCaps.get(keyed) ?? 0, nonRem), remCount);
    if (addBounded(lkd, ukd) <= keyedBound) {
      continue;
    }
    const posUkd = ukd > 0 ? [ukdKey] : [];
    const posLkd = lkd > 0 ? [lkdKey] : [];
    const count = posUkd.length + posLkd.length;
    for (let i = 0; i < count; i += 1) {
      const branch = i === count - 1 ? st : cloneSearchState(st);
      applyDoorLockClampDecrement({ branch, branchIdx: i, posUkd, posLkd, ldfKey: keys.ldfKey });
      nextFrontier.push(branch);
    }
    return true;
  }
  return false;
};

const stepClampDoorLocksState = (params: {
  readonly st: SearchState;
  readonly furnId: string;
  readonly keys: FurnitureDoorLockKeys;
  readonly nonRem: number;
  readonly remCount: number;
  readonly nextFrontier: SearchState[];
}): boolean => {
  const { st, furnId, keys, nonRem, remCount, nextFrontier } = params;
  if (stepClampPerKeyedDoorLockState(params)) {
    return true;
  }
  const fixedTotalCap = Math.min(fixedDoorLockCapSumForFurniture(st.fixedKeyedDoorCaps, furnId), nonRem);
  const totalBound = addBounded(fixedTotalCap, remCount);
  const ldf = keys.ldfKey === undefined ? 0 : (st.stock.get(keys.ldfKey) ?? 0);
  const { total: sumLkd, positive: posLkd } = sumPositiveStockKeys(st.stock, keys.lkdKeys);
  const { total: sumUkd, positive: posUkd } = sumPositiveStockKeys(st.stock, keys.ukdKeys);
  const lockedTotal = keys.ldfKey === undefined ? sumLkd : Math.max(ldf, sumLkd);
  if (addBounded(lockedTotal, sumUkd) <= totalBound) {
    nextFrontier.push(st);
    return false;
  }
  const count = posUkd.length + posLkd.length + (keys.ldfKey !== undefined && ldf > sumLkd ? 1 : 0);
  if (count === 0) {
    nextFrontier.push(st);
    return false;
  }
  for (let i = 0; i < count; i += 1) {
    const branch = i === count - 1 ? st : cloneSearchState(st);
    applyDoorLockClampDecrement({ branch, branchIdx: i, posUkd, posLkd, ldfKey: keys.ldfKey });
    nextFrontier.push(branch);
  }
  return true;
};

const clampDoorLocksToStandingFurniture = (env: InternalEnv, s: SearchState, furnId: string): SearchState[] => {
  const remCount = s.stock.get(`${FURN_REM_PFX}${furnId}`) ?? 0;
  if (remCount === Number.POSITIVE_INFINITY) {
    return [s];
  }
  const nonRem = addBounded(s.stock.get(`${FURN_FIX_PFX}${furnId}`) ?? 0, s.stock.get(`${FURN_ESS_PFX}${furnId}`) ?? 0);
  const keys = collectFurnitureDoorLockTagKeys(env.cone, furnId);
  if (keys.ldfKey === undefined && keys.lkdKeys.length === 0 && keys.ukdKeys.length === 0) {
    return [s];
  }
  let frontier: SearchState[] = [s];
  while (true) {
    let anyExceeded = false;
    const nextFrontier: SearchState[] = [];
    for (const st of frontier) {
      if (stepClampDoorLocksState({ st, furnId, keys, nonRem, remCount, nextFrontier })) {
        anyExceeded = true;
      }
    }
    frontier = nextFrontier;
    if (!anyExceeded) {
      break;
    }
  }
  return frontier;
};

const computeSpentIgniterCyclesForInput = (
  baseState: SearchState,
  inp: ResourceAmount,
  itemId: string,
  cpc: number,
): number => {
  if (cpc <= 0) {
    return 0;
  }
  const raw = baseState.stock.get(inp.key) ?? 0;
  if (raw === Number.POSITIVE_INFINITY || cpc === Number.POSITIVE_INFINITY) {
    return raw >= 1 ? Number.POSITIVE_INFINITY : 0;
  }
  const availOnBase = Math.max(0, Math.floor(raw) * cpc - (baseState.usedIgniterCycles.get(itemId)?.used ?? 0));
  return Math.min(availOnBase, Math.floor(inp.amount) * cpc);
};

const collectPreSpendLightAndIgniterContext = (
  env: InternalEnv,
  baseState: SearchState,
  inputs: readonly ResourceAmount[],
): { readonly spentLightPreServiceable: Map<string, number>; readonly extraPreSpendIgniterCycles: number } => {
  const spentLightPreServiceable = new Map<string, number>();
  let extraPreSpendIgniterCycles = 0;
  for (const inp of inputs) {
    if (!(inp.key.startsWith(ITEM_PFX) && inp.amount > EPSILON)) {
      continue;
    }
    const itemId = inp.key.slice(ITEM_PFX.length);
    const def = env.index.registry.items.get(itemId);
    if (def?.vessel && isLiquidFuelLight(def) && !spentLightPreServiceable.has(itemId)) {
      const preServ = serviceableSelfBurnableLightCopies(env, baseState, def, itemId);
      if (preServ > 0) {
        spentLightPreServiceable.set(itemId, preServ);
      }
    }
    const spentCycles = computeSpentIgniterCyclesForInput(baseState, inp, itemId, igniterCyclesPerCopy(def));
    if (spentCycles > 0) {
      extraPreSpendIgniterCycles = addBounded(extraPreSpendIgniterCycles, spentCycles);
    }
  }
  return { spentLightPreServiceable, extraPreSpendIgniterCycles };
};

const filterAndBurnSolidVesselFrontier = (params: {
  readonly env: InternalEnv;
  readonly states: readonly SearchState[];
  readonly def: ItemDef;
  readonly itemId: string;
  readonly amount: number;
  readonly minKeep: number;
  readonly extraIgniterCycles: number;
}): { readonly states: SearchState[]; readonly maxBurned: number } => {
  const { env, states, def, itemId, amount, minKeep, extraIgniterCycles } = params;
  const eligible: SearchState[] = [];
  let maxBurned = 0;
  for (const st of states) {
    if (solidVesselEligibleCount({ env, s: st, def, itemId, extraIgniterCycles }) + EPSILON >= amount + minKeep) {
      const { states: burnedStates, burnedCount } = burnSelfFuelForSolidVesselSpend({
        env,
        s: st,
        def,
        itemId,
        spendCount: amount,
        minKeep,
        extraIgniterCycles,
      });
      if (burnedCount > maxBurned) {
        maxBurned = burnedCount;
      }
      eligible.push(...burnedStates);
    }
  }
  return { states: eligible, maxBurned };
};

const prepareItemInputSpendOnFrontier = (params: {
  readonly env: InternalEnv;
  readonly states: SearchState[];
  readonly itemId: string;
  readonly amount: number;
  readonly trackedItemIds: string[];
  readonly extraIgniterCycles: number;
}): { readonly states: SearchState[]; readonly spentVessel: boolean; readonly usedExtraIgniterCycles: number } => {
  const { env, states, itemId, amount, trackedItemIds, extraIgniterCycles } = params;
  if (!trackedItemIds.includes(itemId)) {
    trackedItemIds.push(itemId);
  }
  const def = env.index.registry.items.get(itemId);
  if (!(amount > EPSILON && def?.vessel !== undefined)) {
    return { states, spentVessel: false, usedExtraIgniterCycles: 0 };
  }
  const minKeep = env.state.preserveSoleItems?.has(itemId) ? 1 : 0;
  const res = filterAndBurnSolidVesselFrontier({ env, states, def, itemId, amount, minKeep, extraIgniterCycles });
  return {
    states: res.states,
    spentVessel: true,
    usedExtraIgniterCycles: lightNeedsFirestarter(def) ? res.maxBurned : 0,
  };
};

const deductUsedExtraIgniterCycles = (remaining: number, used: number): number =>
  used > 0 && Number.isFinite(remaining) ? Math.max(0, remaining - used) : remaining;

const spendNonLiquidInputsOnFrontier = (params: {
  readonly env: InternalEnv;
  readonly initialStates: SearchState[];
  readonly inputs: readonly ResourceAmount[];
  readonly trackedItemIds: string[];
  readonly initialExtraIgniterCycles: number;
  readonly onTruncated: () => void;
}): {
  readonly states: SearchState[];
  readonly liquidInputs: ResourceAmount[];
  readonly spentVessel: boolean;
  readonly remainingExtraIgniterCycles: number;
} => {
  const { env, initialStates, inputs, trackedItemIds, initialExtraIgniterCycles, onTruncated } = params;
  const { registry } = env.index;
  const { preserveSoleItems } = env.state;
  let states = initialStates;
  const liquidInputs: ResourceAmount[] = [];
  let spentVessel = false;
  let remExtraIgniterCycles = initialExtraIgniterCycles;
  for (const inp of inputs) {
    if (inp.key.startsWith(LIQ_PFX)) {
      liquidInputs.push(inp);
      continue;
    }
    if (inp.key.startsWith(ITEM_PFX)) {
      const {
        states: nextStates,
        spentVessel: spentItemVessel,
        usedExtraIgniterCycles,
      } = prepareItemInputSpendOnFrontier({
        env,
        states,
        itemId: inp.key.slice(ITEM_PFX.length),
        amount: inp.amount,
        trackedItemIds,
        extraIgniterCycles: remExtraIgniterCycles,
      });
      if (spentItemVessel) {
        spentVessel = true;
      }
      remExtraIgniterCycles = deductUsedExtraIgniterCycles(remExtraIgniterCycles, usedExtraIgniterCycles);
      states = nextStates;
      if (states.length === 0) {
        return { states: [], liquidInputs, spentVessel, remainingExtraIgniterCycles: remExtraIgniterCycles };
      }
    }
    states = spendKeyOnFrontier({
      registry,
      states,
      key: inp.key,
      amount: inp.amount,
      preserveSoleItems,
      trackedItemIds,
      onTruncated,
    });
    if (states.length === 0) {
      return { states: [], liquidInputs, spentVessel, remainingExtraIgniterCycles: remExtraIgniterCycles };
    }
  }
  return { states, liquidInputs, spentVessel, remainingExtraIgniterCycles: remExtraIgniterCycles };
};

const spendInputsBranches = (params: {
  readonly env: InternalEnv;
  readonly baseState: SearchState;
  readonly inputs: readonly ResourceAmount[];
}): SearchState[] => {
  const { env, baseState, inputs } = params;
  const onTruncated = () => {
    env.powerBindingTruncated = true;
  };
  const { spentLightPreServiceable, extraPreSpendIgniterCycles } = collectPreSpendLightAndIgniterContext(
    env,
    baseState,
    inputs,
  );
  const trackedItemIds: string[] = [];
  const step1 = spendNonLiquidInputsOnFrontier({
    env,
    initialStates: [cloneSearchState(baseState)],
    inputs,
    trackedItemIds,
    initialExtraIgniterCycles: extraPreSpendIgniterCycles,
    onTruncated,
  });
  const states = step1.spentVessel
    ? reconcileFrontierPourableLiquids(env, step1.states, spentLightPreServiceable, step1.remainingExtraIgniterCycles)
    : step1.states;
  if (states.length === 0) {
    return [];
  }
  if (step1.liquidInputs.length === 0) {
    return states;
  }
  const liquidSpend = new Map<string, number>();
  for (const inp of step1.liquidInputs) {
    if (inp.amount > EPSILON) {
      const liq = inp.key.slice(LIQ_PFX.length);
      liquidSpend.set(liq, addBounded(liquidSpend.get(liq) ?? 0, inp.amount, MAX_LIQUID_MICROLITRES));
    }
  }
  const out: SearchState[] = [];
  for (const st of states) {
    if (!canDrawCraftingLiquids(env, st, liquidSpend)) {
      continue;
    }
    for (const nextSt of debitStateCraftingLiquidsBranches(env, st, liquidSpend)) {
      out.push(nextSt);
    }
  }
  return out;
};

const allItemConditionReqsMet = (
  s: SearchState,
  partReqs: ReadonlyMap<string, readonly number[]> | undefined,
): boolean => {
  for (const [partId, mins] of partReqs ?? []) {
    if (!stockMeetsItemConditionReqs(s, partId, mins)) {
      return false;
    }
  }
  return true;
};

const stateHasServiceNeeds = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly partNeeds: ReadonlyMap<string, number>;
  readonly partReqs?: ReadonlyMap<string, readonly number[]> | undefined;
  readonly qualities: Readonly<Record<string, number>>;
  readonly skills?: Readonly<Record<string, number>> | undefined;
  readonly cablesNeeded: number;
  readonly excludeFurniture?: string | undefined;
  readonly allowBrokenTools?: boolean | undefined;
}): boolean => {
  const { env, s, partNeeds, partReqs, qualities, skills, cablesNeeded, excludeFurniture, allowBrokenTools } = params;
  const { index, state } = env;
  for (const [role, lvl] of Object.entries(skills ?? {})) {
    if (claimed(index.registry.skills, role) && (state.skills.get(role) ?? 0) < lvl) {
      return false;
    }
  }
  for (const [partId, need] of partNeeds) {
    if ((s.stock.get(`${ITEM_PFX}${partId}`) ?? 0) < need) {
      return false;
    }
  }
  if (!allItemConditionReqsMet(s, partReqs)) {
    return false;
  }
  if (cablesNeeded > 0 && cablesAvailableAfterPartNeeds(index, s.stock, partNeeds) < cablesNeeded) {
    return false;
  }
  return stockMeetsServiceQualitiesAfterParts({
    env,
    s,
    partNeeds,
    partReqs,
    qualities,
    excludeFurniture,
    allowBrokenTools,
  });
};

const spendServicePartStepUnique = (params: {
  readonly registry: Registry;
  readonly states: SearchState[];
  readonly itemId: string;
  readonly minCond: number;
  readonly trackedItemIds: readonly string[];
  readonly onTruncated?: (() => void) | undefined;
}): SearchState[] => {
  const { registry, states, itemId, minCond, trackedItemIds, onTruncated } = params;
  const donorExpanded = expandStateSolidSpendDonorDrops({ states, itemId, amount: 1, onTruncated });
  const nextStates: SearchState[] = [];
  const seen = new Set<string>();
  for (const st of donorExpanded) {
    if (
      appendServicePartBranches({
        registry,
        s: st,
        itemId,
        minCondition: minCond,
        trackedItemIds,
        seen,
        out: nextStates,
      })
    ) {
      onTruncated?.();
      return nextStates;
    }
  }
  return nextStates;
};

const applyServicePartRequirementsBranches = (
  registry: Registry,
  baseState: SearchState,
  partRequirements: readonly ServicePartRequirement[],
  onTruncated?: (() => void) | undefined,
): SearchState[] => {
  const byItem = groupPartRequirements(partRequirements);
  let states: SearchState[] = [cloneSearchState(baseState)];
  const trackedItemIds: string[] = [];
  for (const [itemId, mins] of byItem) {
    trackedItemIds.push(itemId);
    // Match smallest required thresholds to lowest qualifying copies first so residual conditions stay maximal.
    mins.sort((a, b) => a - b);
    for (const minCond of mins) {
      states = spendServicePartStepUnique({ registry, states, itemId, minCond, trackedItemIds, onTruncated });
      if (states.length === 0) {
        return [];
      }
    }
  }
  return states;
};

const applyWitnessServiceRepairBranches = (
  registry: Registry,
  baseState: SearchState,
  unrepaired: readonly PowerWitnessServiceNode[],
  onTruncated?: (() => void) | undefined,
): SearchState[] => {
  const allReqs: ServicePartRequirement[] = [];
  for (const sn of unrepaired) {
    allReqs.push(...sn.partRequirements);
  }
  const states = applyServicePartRequirementsBranches(registry, baseState, allReqs, onTruncated);
  for (const st of states) {
    for (const sn of unrepaired) {
      st.repairedPowerNodes.add(sn.nodeId);
      if (resolveGeneratorHousingBurnSpec(registry, sn.furniture) !== undefined) {
        st.repairedGenFurniture.add(sn.furniture);
      }
    }
  }
  return states;
};

const isWitnessReadyInState = (env: InternalEnv, s: SearchState, witness: PowerGridWitness): boolean => {
  const { index } = env;
  const meta = compiledWitnessMeta(witness);
  for (const check of meta.choiceChecks) {
    if ((s.committedChoiceCounts.get(check.key) ?? 0) < check.minCount) {
      return false;
    }
  }
  for (const check of meta.reqChecks) {
    if ((s.stock.get(check.prodKey) ?? 0) < check.need) {
      return false;
    }
  }
  const unrepaired = unrepairedServiceNodes(s, witness);
  if (
    unrepaired.length === 0 &&
    witness.cablesNeeded > 0 &&
    totalCablesInStock(index, s.stock) < witness.cablesNeeded
  ) {
    return false;
  }
  for (const [fId, need] of meta.nodeCounts) {
    if (survivingPowerFurnCount(index, env.cone, s.stock, fId) < need) {
      return false;
    }
  }
  if (unrepaired.length === 0) {
    return true;
  }
  const { partNeeds, partReqs, qualities, skills } = collectUnrepairedServiceNeeds(unrepaired);
  return stateHasServiceNeeds({
    env,
    s,
    partNeeds,
    partReqs,
    qualities,
    skills,
    cablesNeeded: witness.cablesNeeded,
    excludeFurniture: witness.targetFurniture,
  });
};

const hasUnconditionalInfinitePower = (state: ConstructiveClosureView, furnId: string): boolean => {
  const list = state.power.witnessesByFurniture?.get(furnId);
  if (list && list.length > 0) {
    return list.some((w) => w.isUnconditionalInfinite);
  }
  return state.power.maxCoverGameSecondsByFurniture.get(furnId) === Number.POSITIVE_INFINITY;
};

const hasInfiniteChargerInState = (env: InternalEnv, s: SearchState, cellId: string): boolean => {
  for (const ch of env.index.chargersAcceptingCell.get(cellId) ?? []) {
    if (furnCount(s.stock, ch) < 1) {
      continue;
    }
    if (hasUnconditionalInfinitePower(env.state, ch)) {
      return true;
    }
    for (const w of witnessesForFurniture(env.state, ch)) {
      if (
        w.maxCoverGameSeconds === Number.POSITIVE_INFINITY &&
        unrepairedServiceNodes(s, w).length === 0 &&
        isWitnessReadyInState(env, s, w)
      ) {
        return true;
      }
    }
  }
  return false;
};

const anyPowerWitnessActiveInState = (
  env: InternalEnv,
  s: SearchState,
  witnesses: readonly PowerGridWitness[],
  durationGameSeconds: number,
): boolean => {
  const liquids = extractTransferableLiquidMap(env, s);
  let anyTruncated = false;
  for (const w of witnesses) {
    if (!isWitnessReadyInState(env, s, w)) {
      continue;
    }
    if (w.isZeroPowerResourceInfinite) {
      return true;
    }
    const res = simulatePowerWitnessForDuration({
      witness: w,
      durationGameSeconds,
      segments: env.segments,
      genOwnFuelLitres: s.powerGenFuel,
      batteryStoredWh: s.powerBatWh,
      liquidVolumeMicrolitres: liquids,
    });
    if (res.ok) {
      return true;
    }
    anyTruncated = anyTruncated || res.truncated === true;
  }
  if (anyTruncated) {
    env.powerBindingTruncated = true;
  }
  return false;
};

const isWorkstationActiveInState = (
  env: InternalEnv,
  s: SearchState,
  furnId: string,
  durationGameSeconds = 1,
): boolean => {
  if (furnCount(s.stock, furnId) < 1) {
    return false;
  }
  const def = env.index.registry.furniture.get(furnId);
  if (!def?.workstation) {
    return false;
  }
  if (!isMachine(def) || hasUnconditionalInfinitePower(env.state, furnId)) {
    return true;
  }
  const witnesses = witnessesForFurniture(env.state, furnId);
  if (witnesses.length === 0) {
    return (env.state.power.maxCoverGameSecondsByFurniture.get(furnId) ?? 0) >= durationGameSeconds - EPSILON;
  }
  return anyPowerWitnessActiveInState(env, s, witnesses, durationGameSeconds);
};

type PaidMachineWitnessMap = ReadonlyMap<string, PowerGridWitness | undefined>;

const isPaidMachineReady = (
  env: InternalEnv,
  s: SearchState,
  paidMachines: PaidMachineWitnessMap | undefined,
  furnId: string,
): boolean => {
  if (!paidMachines?.has(furnId) || furnCount(s.stock, furnId) < 1) {
    return false;
  }
  const witness = paidMachines.get(furnId);
  return witness === undefined || isWitnessReadyInState(env, s, witness);
};

const isMachineFreeQualityProviderInState = (
  env: InternalEnv,
  s: SearchState,
  furnId: string,
  paidMachines?: PaidMachineWitnessMap,
): boolean => {
  if (isPaidMachineReady(env, s, paidMachines, furnId) || hasUnconditionalInfinitePower(env.state, furnId)) {
    return true;
  }
  return witnessesForFurniture(env.state, furnId).some(
    (w) =>
      w.isZeroPowerResourceInfinite && unrepairedServiceNodes(s, w).length === 0 && isWitnessReadyInState(env, s, w),
  );
};

const stateHasQualityItem = (params: {
  readonly index: StaticReachabilityIndex;
  readonly s: SearchState;
  readonly quality: string;
  readonly level: number;
  readonly allowFuelledWithZeroDrain: boolean;
}): boolean => {
  const { index, s, quality, level, allowFuelledWithZeroDrain } = params;
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (entry.level < level) {
      continue;
    }
    if ((!entry.hasConsumableSlot || allowFuelledWithZeroDrain) && usableStateToolCopyCount(s, entry.item) >= 1) {
      return true;
    }
  }
  return false;
};

const workstationBlockedByQuality = (
  def: FurnitureDef,
  blockedQualityForWorkstations: readonly [string, number] | undefined,
): boolean =>
  blockedQualityForWorkstations !== undefined &&
  (def.workstation?.qualities[blockedQualityForWorkstations[0]] ?? 0) >= blockedQualityForWorkstations[1];

const isActiveQualityWorkstationFurniture = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly fId: string;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly paidMachines: PaidMachineWitnessMap | undefined;
  readonly freeOnly: boolean;
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): boolean => {
  const { env, s, fId, quality, level, durationGameSeconds, paidMachines, freeOnly, blockedQualityForWorkstations } =
    params;
  const def = env.index.registry.furniture.get(fId);
  if (
    !(def?.workstation && (def.workstation.qualities[quality] ?? 0) >= level && furnCount(s.stock, fId) >= 1) ||
    workstationBlockedByQuality(def, blockedQualityForWorkstations)
  ) {
    return false;
  }
  if (!isMachine(def)) {
    return true;
  }
  if (freeOnly) {
    return isMachineFreeQualityProviderInState(env, s, fId, paidMachines);
  }
  return isPaidMachineReady(env, s, paidMachines, fId) || isWorkstationActiveInState(env, s, fId, durationGameSeconds);
};

const stateHasActiveQualityWorkstation = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds?: number | undefined;
  readonly paidMachines?: PaidMachineWitnessMap | undefined;
  readonly freeOnly?: boolean | undefined;
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): boolean => {
  const {
    env,
    s,
    quality,
    level,
    durationGameSeconds = 1,
    paidMachines,
    freeOnly = false,
    blockedQualityForWorkstations,
  } = params;
  for (const furnIds of env.index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      if (
        isActiveQualityWorkstationFurniture({
          env,
          s,
          fId,
          quality,
          level,
          durationGameSeconds,
          paidMachines,
          freeOnly,
          blockedQualityForWorkstations,
        })
      ) {
        return true;
      }
    }
  }
  return false;
};

const stateMeetsQualityWithoutFuel = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly quality: string;
  readonly level: number;
  readonly allowFuelledWithZeroDrain: boolean;
  readonly durationGameSeconds?: number | undefined;
  readonly paidMachines?: PaidMachineWitnessMap | undefined;
  readonly freeMachinesOnly?: boolean | undefined;
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): boolean => {
  const {
    env,
    s,
    quality,
    level,
    allowFuelledWithZeroDrain,
    durationGameSeconds = 1,
    paidMachines,
    freeMachinesOnly = false,
    blockedQualityForWorkstations,
  } = params;
  return (
    stateHasQualityItem({ index: env.index, s, quality, level, allowFuelledWithZeroDrain }) ||
    stateHasActiveQualityWorkstation({
      env,
      s,
      quality,
      level,
      durationGameSeconds,
      paidMachines,
      freeOnly: freeMachinesOnly,
      blockedQualityForWorkstations,
    })
  );
};

const stateMeetsAllStaticQualities = (
  env: InternalEnv,
  s: SearchState,
  qualities: Readonly<Record<string, number>> | undefined,
): boolean => {
  if (!qualities) {
    return true;
  }
  for (const [q, lvl] of Object.entries(qualities)) {
    if (!stateMeetsQualityWithoutFuel({ env, s, quality: q, level: lvl, allowFuelledWithZeroDrain: true })) {
      return false;
    }
  }
  return true;
};

const stateHandheldModifierLevel = (index: StaticReachabilityIndex, s: SearchState, quality: string): number => {
  let best = 0;
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (entry.level > best && usableStateToolCopyCount(s, entry.item) >= 1) {
      best = entry.level;
    }
  }
  return Math.min(MAX_TOOL_QUALITY_LEVEL, best);
};

const workstationAllowsRequiredTool = (
  registry: Registry,
  fId: string,
  recipeQualities: Readonly<Record<string, number>>,
  requiredToolItem: string | undefined,
): boolean => {
  if (requiredToolItem === undefined) {
    return true;
  }
  const toolQuals = registry.items.get(requiredToolItem)?.tool?.qualities;
  if (!toolQuals) {
    return false;
  }
  const wsQuals = registry.furniture.get(fId)?.workstation?.qualities;
  return Object.entries(recipeQualities).some(([q, lvl]) => (wsQuals?.[q] ?? 0) < lvl && (toolQuals[q] ?? 0) >= lvl);
};

const stateHasFillableVessel = (index: StaticReachabilityIndex, s: SearchState, liquid: string): boolean =>
  (index.fillableVesselsByLiquid.get(liquid) ?? []).some((v) => (s.stock.get(`${ITEM_PFX}${v}`) ?? 0) >= 1) ||
  index.anyFillableVessels.some((v) => (s.stock.get(`${ITEM_PFX}${v}`) ?? 0) >= 1);

interface WorkstationBranch {
  readonly state: SearchState;
  readonly durationGameSeconds: number;
  readonly activeFurnitureId?: string | undefined;
  readonly activeWitness?: PowerGridWitness | undefined;
  readonly zeroFiniteCost: boolean;
}

const bestUnpoweredWorkstation = (
  registry: Registry,
  stock: ReadonlyMap<string, number>,
  providers: readonly string[],
): { readonly bonus: number; readonly fId: string | undefined } => {
  let bonus = -1;
  let bestId: string | undefined;
  for (const fId of providers) {
    const def = registry.furniture.get(fId);
    if (def?.workstation && !isMachine(def) && furnCount(stock, fId) >= 1 && def.workstation.workFactorBonus > bonus) {
      bonus = def.workstation.workFactorBonus;
      bestId = fId;
    }
  }
  return { bonus, fId: bestId };
};

const isEligibleMachineProvider = (params: {
  readonly def: FurnitureDef | undefined;
  readonly stock: ReadonlyMap<string, number>;
  readonly fId: string;
  readonly bestUnpoweredBonus: number;
  readonly hasFuelOrPowerQuality: boolean;
  readonly recipeQualities: Readonly<Record<string, number>>;
}): boolean => {
  const { def, stock, fId, bestUnpoweredBonus, hasFuelOrPowerQuality, recipeQualities } = params;
  if (!(def?.workstation && isMachine(def) && furnCount(stock, fId) >= 1)) {
    return false;
  }
  if (bestUnpoweredBonus < 0) {
    return true;
  }
  if (hasFuelOrPowerQuality && def.workstation.workFactorBonus > bestUnpoweredBonus + EPSILON) {
    return true;
  }
  return Object.entries(recipeQualities).some(([q, lvl]) => (def.workstation!.qualities[q] ?? 0) >= lvl);
};

const isCableFragileZeroCostWitness = (index: StaticReachabilityIndex, w: PowerGridWitness): boolean =>
  !w.isUnconditionalInfinite && w.cablesNeeded > 0 && hasAnyCableServicePart(index);

const pushWorkstationPowerResultBranches = (params: {
  readonly env: InternalEnv;
  readonly repairedBase: readonly SearchState[];
  readonly results: readonly PowerWitnessRunResult[];
  readonly prevLiquids: ReadonlyMap<string, number>;
  readonly fId: string;
  readonly w: PowerGridWitness;
  readonly dur: number;
  readonly branches: WorkstationBranch[];
}): boolean => {
  const { env, repairedBase, results, prevLiquids, fId, w, dur, branches } = params;
  let added = false;
  for (const res of results) {
    for (const base of repairedBase) {
      const next = cloneSearchState(base);
      applyPowerResult({ env, s: next, res, coneLiquids: env.cone.coneLiquids, prevTransferableLiquids: prevLiquids });
      branches.push({
        state: next,
        durationGameSeconds: dur,
        activeFurnitureId: fId,
        activeWitness: w,
        zeroFiniteCost: false,
      });
      added = true;
    }
  }
  return added;
};

const tryAppendMachineWitnessBranch = (params: {
  readonly env: InternalEnv;
  readonly postSpend: SearchState;
  readonly fId: string;
  readonly w: PowerGridWitness;
  readonly dur: number;
  readonly liquids: ReadonlyMap<string, number>;
  readonly branches: WorkstationBranch[];
}): 'zero_cost' | 'added' | 'none' => {
  const { env, postSpend, fId, w, dur, liquids, branches } = params;
  const unrepaired = unrepairedServiceNodes(postSpend, w);
  if (w.isUnconditionalInfinite || (w.isZeroPowerResourceInfinite && unrepaired.length === 0)) {
    branches.push({
      state: postSpend,
      durationGameSeconds: dur,
      activeFurnitureId: fId,
      activeWitness: w,
      zeroFiniteCost: true,
    });
    return isCableFragileZeroCostWitness(env.index, w) ? 'added' : 'zero_cost';
  }
  const onTruncated = (): void => {
    env.powerBindingTruncated = true;
  };
  if (w.isZeroPowerResourceInfinite) {
    const repairedStates = applyWitnessServiceRepairBranches(env.index.registry, postSpend, unrepaired, onTruncated);
    if (repairedStates.length === 0) {
      return 'none';
    }
    for (const next of repairedStates) {
      branches.push({
        state: next,
        durationGameSeconds: dur,
        activeFurnitureId: fId,
        activeWitness: w,
        zeroFiniteCost: true,
      });
    }
    return 'added';
  }
  const { results, truncated } = simulatePowerWitnessAlternativesForDuration({
    witness: w,
    durationGameSeconds: dur,
    segments: env.segments,
    genOwnFuelLitres: postSpend.powerGenFuel,
    batteryStoredWh: postSpend.powerBatWh,
    liquidVolumeMicrolitres: liquids,
  });
  if (truncated) {
    env.powerBindingTruncated = true;
  }
  if (results.length === 0) {
    return 'none';
  }
  const repairedBase =
    unrepaired.length > 0
      ? applyWitnessServiceRepairBranches(env.index.registry, postSpend, unrepaired, onTruncated)
      : [postSpend];
  if (repairedBase.length === 0) {
    return 'none';
  }
  return pushWorkstationPowerResultBranches({
    env,
    repairedBase,
    results,
    prevLiquids: liquids,
    fId,
    w,
    dur,
    branches,
  })
    ? 'added'
    : 'none';
};

const collectMachineWitnessBranches = (params: {
  readonly env: InternalEnv;
  readonly postSpend: SearchState;
  readonly fId: string;
  readonly dur: number;
  readonly liquids: ReadonlyMap<string, number>;
  readonly stopAtFirst: boolean;
  readonly branches: WorkstationBranch[];
}): { readonly foundZeroCost: boolean; readonly stoppedEarly: boolean } => {
  const { env, postSpend, fId, dur, liquids, stopAtFirst, branches } = params;
  const { state } = env;
  const witnesses = witnessesForFurniture(state, fId);
  if (witnesses.length === 0) {
    const cover = state.power.maxCoverGameSecondsByFurniture.get(fId) ?? 0;
    if (cover >= dur - EPSILON) {
      branches.push({
        state: postSpend,
        durationGameSeconds: dur,
        activeFurnitureId: fId,
        zeroFiniteCost: cover === Number.POSITIVE_INFINITY,
      });
    }
    return { foundZeroCost: false, stoppedEarly: false };
  }
  for (const w of witnesses) {
    if (!isWitnessReadyInState(env, postSpend, w)) {
      continue;
    }
    const status = tryAppendMachineWitnessBranch({ env, postSpend, fId, w, dur, liquids, branches });
    if (status === 'zero_cost') {
      return { foundZeroCost: true, stoppedEarly: false };
    }
    if (status === 'added' && stopAtFirst) {
      return { foundZeroCost: false, stoppedEarly: true };
    }
  }
  return { foundZeroCost: false, stoppedEarly: false };
};

const recipeNeedsFuelOrPowerQuality = (params: {
  readonly env: InternalEnv;
  readonly postSpend: SearchState;
  readonly recipe: RecipeDef;
  readonly requiredToolItem: string | undefined;
}): boolean => {
  const { env, postSpend, recipe, requiredToolItem } = params;
  if (requiredToolItem !== undefined && env.index.registry.items.get(requiredToolItem)?.consumableSlot !== undefined) {
    return true;
  }
  return Object.entries(recipe.qualities).some(
    ([q, lvl]) =>
      !isQualityUnconditionallySafeFree({
        env,
        s: postSpend,
        quality: q,
        level: lvl,
        paidMachines: undefined,
      }),
  );
};

const resolveWorkstationBranches = (params: {
  readonly env: InternalEnv;
  readonly postSpend: SearchState;
  readonly recipe: RecipeDef;
  readonly stopAtFirst?: boolean | undefined;
  readonly requiredFurnitureId?: string | undefined;
  readonly requiredToolItem?: string | undefined;
}): WorkstationBranch[] => {
  const { env, postSpend, recipe, stopAtFirst = false, requiredFurnitureId, requiredToolItem } = params;
  const { index, state } = env;
  const { registry } = index;
  if (typeof recipe.workstation !== 'string') {
    return [
      {
        state: postSpend,
        durationGameSeconds: recipeWorkDurationSeconds(registry, recipe, state.skills, 0),
        zeroFiniteCost: true,
      },
    ];
  }
  const allProviders = index.furnitureByWorkstation.get(recipe.workstation) ?? [];
  const providers = allProviders.filter(
    (fId) =>
      (requiredFurnitureId === undefined || fId === requiredFurnitureId) &&
      workstationAllowsRequiredTool(registry, fId, recipe.qualities, requiredToolItem),
  );
  const { bonus: bestUnpoweredBonus, fId: bestUnpoweredId } = bestUnpoweredWorkstation(
    registry,
    postSpend.stock,
    providers,
  );
  const branches: WorkstationBranch[] = [];
  if (bestUnpoweredBonus >= 0 && bestUnpoweredId !== undefined) {
    branches.push({
      state: postSpend,
      durationGameSeconds: recipeWorkDurationSeconds(registry, recipe, state.skills, bestUnpoweredBonus),
      activeFurnitureId: bestUnpoweredId,
      zeroFiniteCost: true,
    });
  }
  const hasFuelOrPowerQuality = recipeNeedsFuelOrPowerQuality({ env, postSpend, recipe, requiredToolItem });
  const liquids = extractTransferableLiquidMap(env, postSpend);
  for (const fId of providers) {
    const def = registry.furniture.get(fId);
    if (
      !isEligibleMachineProvider({
        def,
        stock: postSpend.stock,
        fId,
        bestUnpoweredBonus,
        hasFuelOrPowerQuality,
        recipeQualities: recipe.qualities,
      })
    ) {
      continue;
    }
    const dur = recipeWorkDurationSeconds(registry, recipe, state.skills, def!.workstation!.workFactorBonus);
    const step = collectMachineWitnessBranches({
      env,
      postSpend,
      fId,
      dur,
      liquids,
      stopAtFirst: stopAtFirst && !hasFuelOrPowerQuality,
      branches,
    });
    if (step.stoppedEarly) {
      return branches;
    }
    if (
      !hasFuelOrPowerQuality &&
      bestUnpoweredBonus < 0 &&
      (step.foundZeroCost || (stopAtFirst && branches.length > 0))
    ) {
      break;
    }
  }
  return branches;
};

interface DeferredCellDrain {
  readonly itemId: string;
  readonly fromCharge: number;
  readonly toCharge: number;
  readonly fromEnergyMicrojoules?: number | undefined;
  readonly toEnergyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly keepZero: boolean;
}

interface QualityBranch {
  readonly state: SearchState;
  readonly paidTools: ReadonlySet<string>;
  readonly paidMachines: PaidMachineWitnessMap;
  readonly freeQualities: readonly (readonly [string, number])[];
  readonly reservedCellBins: ReadonlyMap<string, number>;
  readonly reservedCellsByItem: ReadonlyMap<string, number>;
  readonly deferredDrains: readonly DeferredCellDrain[];
  readonly zeroFiniteCost: boolean;
}

const isToolSafeFromServiceRepair = (index: StaticReachabilityIndex, s: SearchState, itemId: string): boolean =>
  usableStateToolCopyCount(s, itemId) === Number.POSITIVE_INFINITY || !index.furnitureAcceptingPart.has(itemId);

const hasAnyCableServicePart = (index: StaticReachabilityIndex): boolean => {
  for (const cId of index.cableItems) {
    if (index.furnitureAcceptingPart.has(cId)) {
      return true;
    }
  }
  return false;
};

const isPaidMachineUnconditionallySafe = (
  paidMachines: PaidMachineWitnessMap | undefined,
  fId: string,
  cableSafe: boolean,
): boolean => Boolean(paidMachines?.has(fId) && (cableSafe || (paidMachines.get(fId)?.cablesNeeded ?? 0) <= 0));

const isQualityWorkstationUnconditionallySafe = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly fId: string;
  readonly quality: string;
  readonly level: number;
  readonly paidMachines: PaidMachineWitnessMap | undefined;
  readonly cableSafe: boolean;
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): boolean => {
  const { env, s, fId, quality, level, paidMachines, cableSafe, blockedQualityForWorkstations } = params;
  const def = env.index.registry.furniture.get(fId);
  if (
    !(def?.workstation && (def.workstation.qualities[quality] ?? 0) >= level && furnCount(s.stock, fId) >= 1) ||
    workstationBlockedByQuality(def, blockedQualityForWorkstations)
  ) {
    return false;
  }
  if (
    !isMachine(def) ||
    isPaidMachineUnconditionallySafe(paidMachines, fId, cableSafe) ||
    hasUnconditionalInfinitePower(env.state, fId)
  ) {
    return true;
  }
  return cableSafe && isMachineFreeQualityProviderInState(env, s, fId, paidMachines);
};

const isQualityUnconditionallySafeFree = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly quality: string;
  readonly level: number;
  readonly paidMachines: PaidMachineWitnessMap | undefined;
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): boolean => {
  const { env, s, quality, level, paidMachines, blockedQualityForWorkstations } = params;
  const { index } = env;
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (
      entry.level >= level &&
      !entry.hasConsumableSlot &&
      usableStateToolCopyCount(s, entry.item) >= 1 &&
      isToolSafeFromServiceRepair(index, s, entry.item)
    ) {
      return true;
    }
  }
  const cableSafe = !hasAnyCableServicePart(index);
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      if (
        isQualityWorkstationUnconditionallySafe({
          env,
          s,
          fId,
          quality,
          level,
          paidMachines,
          cableSafe,
          blockedQualityForWorkstations,
        })
      ) {
        return true;
      }
    }
  }
  return false;
};

const paidMachineWitnessesSurvive = (
  env: InternalEnv,
  state: SearchState,
  paidMachines: PaidMachineWitnessMap,
): boolean => {
  for (const [paidFurnId, witness] of paidMachines) {
    if (furnCount(state.stock, paidFurnId) < 1) {
      return false;
    }
    if (witness !== undefined && !isWitnessReadyInState(env, state, witness)) {
      return false;
    }
  }
  return true;
};

const reservedCellBinsSurvive = (state: SearchState, reservedCellBins: ReadonlyMap<string, number>): boolean => {
  for (const [binKey, need] of reservedCellBins) {
    const sep = binKey.indexOf('\0');
    const cellId = binKey.slice(0, sep);
    const idKey = binKey.slice(sep + 1);
    const bin = (state.consumableCells.get(cellId) ?? []).find((b) => cellBinIdentityKey(b) === idKey);
    if (!bin || (bin.count !== Number.POSITIVE_INFINITY && bin.count < need)) {
      return false;
    }
  }
  return true;
};

const qualityBranchSurvivesPostRepair = (params: {
  readonly env: InternalEnv;
  readonly state: SearchState;
  readonly branch: QualityBranch;
  readonly paidMachines: PaidMachineWitnessMap;
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): boolean => {
  const { env, state, branch, paidMachines, blockedQualityForWorkstations } = params;
  if (!paidMachineWitnessesSurvive(env, state, paidMachines)) {
    return false;
  }
  for (const toolItem of branch.paidTools) {
    if (usableStateToolCopyCount(state, toolItem) < 1) {
      return false;
    }
  }
  for (const [cellId, need] of branch.reservedCellsByItem) {
    if ((state.stock.get(`${ITEM_PFX}${cellId}`) ?? 0) < need) {
      return false;
    }
  }
  if (!reservedCellBinsSurvive(state, branch.reservedCellBins)) {
    return false;
  }
  for (const [q, lvl] of branch.freeQualities) {
    if (
      !stateMeetsQualityWithoutFuel({
        env,
        s: state,
        quality: q,
        level: lvl,
        allowFuelledWithZeroDrain: false,
        paidMachines,
        freeMachinesOnly: true,
        blockedQualityForWorkstations,
      })
    ) {
      return false;
    }
  }
  return true;
};

const cellBinReserveKey = (cellId: string, bin: ConsumableCellBin): string => `${cellId}\0${cellBinIdentityKey(bin)}`;

const withPaidToolAndCellReserve = (params: {
  readonly branch: QualityBranch;
  readonly toolItem: string;
  readonly cellId: string;
  readonly binKey?: string | undefined;
  readonly drain?: DeferredCellDrain | undefined;
  readonly zeroFiniteCost: boolean;
}): QualityBranch => {
  const { branch, toolItem, cellId, binKey, drain, zeroFiniteCost } = params;
  const paidTools = new Set(branch.paidTools);
  paidTools.add(toolItem);
  const reservedCellsByItem = new Map(branch.reservedCellsByItem);
  reservedCellsByItem.set(cellId, (reservedCellsByItem.get(cellId) ?? 0) + 1);
  let { reservedCellBins } = branch;
  if (binKey !== undefined) {
    const nextBins = new Map(reservedCellBins);
    nextBins.set(binKey, (nextBins.get(binKey) ?? 0) + 1);
    reservedCellBins = nextBins;
  }
  const deferredDrains = drain ? [...branch.deferredDrains, drain] : branch.deferredDrains;
  return {
    state: branch.state,
    paidTools,
    paidMachines: branch.paidMachines,
    freeQualities: branch.freeQualities,
    reservedCellBins,
    reservedCellsByItem,
    deferredDrains,
    zeroFiniteCost: branch.zeroFiniteCost && zeroFiniteCost,
  };
};

const computeDrainedCellOutcome = (
  registry: Registry,
  cellId: string,
  bin: ConsumableCellBin,
  drain: number,
): { readonly toCharge: number; readonly toEnergyMicrojoules?: number | undefined } => {
  const mpc = registry.items.get(cellId)?.consumable?.rechargeable?.microjoulesPerCharge;
  if (mpc === undefined) {
    return { toCharge: Math.max(0, bin.charge - drain) };
  }
  const startEnergy = bin.energyMicrojoules ?? quantizeBatteryMicrojoules(registry, cellId, bin.charge);
  if (startEnergy === undefined) {
    return { toCharge: Math.max(0, bin.charge - drain) };
  }
  const toEnergyMicrojoules = drawBatteryMicrojoules(registry, cellId, startEnergy, drain);
  return { toCharge: toEnergyMicrojoules / mpc, toEnergyMicrojoules };
};

const expandFiniteCellBinDrains = (params: {
  readonly registry: Registry;
  readonly branch: QualityBranch;
  readonly toolItem: string;
  readonly cellId: string;
  readonly drain: number;
  readonly keepZero: boolean;
  readonly seenCellDrains: Set<string>;
  readonly nextBranches: QualityBranch[];
}): void => {
  const { registry, branch, toolItem, cellId, drain, keepZero, seenCellDrains, nextBranches } = params;
  for (const bin of branch.state.consumableCells.get(cellId) ?? []) {
    if (!cellBinCovers(registry, cellId, bin, drain)) {
      continue;
    }
    const binKey = cellBinReserveKey(cellId, bin);
    const usedInBin = branch.reservedCellBins.get(binKey) ?? 0;
    if (bin.count !== Number.POSITIVE_INFINITY && usedInBin >= bin.count) {
      continue;
    }
    const { toCharge, toEnergyMicrojoules } = computeDrainedCellOutcome(registry, cellId, bin, drain);
    const condSuffix = cellBinCondKey(bin);
    const fromTag = bin.energyMicrojoules === undefined ? formatCondNum(bin.charge) : `e${bin.energyMicrojoules}`;
    const toTag = toEnergyMicrojoules === undefined ? formatCondNum(toCharge) : `e${toEnergyMicrojoules}`;
    const sig = `${toolItem}:${cellId}:${fromTag}->${toTag}${condSuffix}`;
    if (seenCellDrains.has(sig)) {
      continue;
    }
    seenCellDrains.add(sig);
    nextBranches.push(
      withPaidToolAndCellReserve({
        branch,
        toolItem,
        cellId,
        binKey,
        drain: {
          itemId: cellId,
          fromCharge: bin.charge,
          toCharge,
          fromEnergyMicrojoules: bin.energyMicrojoules,
          toEnergyMicrojoules,
          condition: bin.condition,
          maxCondition: bin.maxCondition,
          maxInclusive: bin.maxInclusive,
          conditionSupport: bin.conditionSupport,
          keepZero,
        },
        zeroFiniteCost: false,
      }),
    );
  }
};

const expandQualityToolCellDrains = (params: {
  readonly env: InternalEnv;
  readonly branch: QualityBranch;
  readonly toolItem: string;
  readonly cellId: string;
  readonly drain: number;
  readonly seenCellDrains: Set<string>;
  readonly nextBranches: QualityBranch[];
}): boolean => {
  const { env, branch, toolItem, cellId, drain, seenCellDrains, nextBranches } = params;
  const { index, state } = env;
  const cur = branch.state;
  const cDef = index.registry.items.get(cellId)?.consumable;
  const totalPhysical = cur.stock.get(`${ITEM_PFX}${cellId}`) ?? 0;
  if (!cDef || totalPhysical < 1) {
    return false;
  }
  if (
    (state.replenishingFactoryFullCells.has(cellId) && cDef.capacity >= drain) ||
    (cur.consumableCells.get(cellId) ?? []).some(
      (b) => b.count === Number.POSITIVE_INFINITY && cellBinCovers(index.registry, cellId, b, drain),
    )
  ) {
    const paidTools = new Set(branch.paidTools);
    paidTools.add(toolItem);
    nextBranches.push({ ...branch, paidTools });
    return isToolSafeFromServiceRepair(index, cur, toolItem);
  }
  const usedPhysical = branch.reservedCellsByItem.get(cellId) ?? 0;
  if (usedPhysical >= totalPhysical) {
    return false;
  }
  if (cDef.rechargeable && cDef.capacity >= drain && hasInfiniteChargerInState(env, cur, cellId)) {
    const sig = `${toolItem}:${cellId}:infCharge`;
    if (!seenCellDrains.has(sig)) {
      seenCellDrains.add(sig);
      nextBranches.push(withPaidToolAndCellReserve({ branch, toolItem, cellId, zeroFiniteCost: true }));
    }
    return false;
  }
  expandFiniteCellBinDrains({
    registry: index.registry,
    branch,
    toolItem,
    cellId,
    drain,
    keepZero: Boolean(cDef.rechargeable) || index.furnitureAcceptingPart.has(cellId),
    seenCellDrains,
    nextBranches,
  });
  return false;
};

const satisfyQualityFromCandidateTool = (params: {
  readonly env: InternalEnv;
  readonly branch: QualityBranch;
  readonly toolItem: string;
  readonly durationGameSeconds: number;
  readonly seenCellDrains: Set<string>;
  readonly nextBranches: QualityBranch[];
}): boolean => {
  const { env, branch, toolItem, durationGameSeconds, seenCellDrains, nextBranches } = params;
  const slot = env.index.registry.items.get(toolItem)?.consumableSlot;
  if (!slot) {
    return false;
  }
  const drain = slot.drainPerGameHour * durationGameSeconds;
  if (drain <= 0) {
    const paidTools = new Set(branch.paidTools);
    paidTools.add(toolItem);
    nextBranches.push({ ...branch, paidTools });
    return isToolSafeFromServiceRepair(env.index, branch.state, toolItem);
  }
  for (const cellId of slot.accepts) {
    if (expandQualityToolCellDrains({ env, branch, toolItem, cellId, drain, seenCellDrains, nextBranches })) {
      return true;
    }
  }
  return false;
};

const appendQualityMachineBranchesForFurniture = (params: {
  readonly env: InternalEnv;
  readonly branch: QualityBranch;
  readonly fId: string;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly liquids: ReadonlyMap<string, number>;
  readonly nextBranches: QualityBranch[];
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): void => {
  const {
    env,
    branch,
    fId,
    quality,
    level,
    durationGameSeconds,
    liquids,
    nextBranches,
    blockedQualityForWorkstations,
  } = params;
  const cur = branch.state;
  if (branch.paidMachines.has(fId) || furnCount(cur.stock, fId) < 1) {
    return;
  }
  const def = env.index.registry.furniture.get(fId);
  if (
    !(def?.workstation && isMachine(def) && (def.workstation.qualities[quality] ?? 0) >= level) ||
    workstationBlockedByQuality(def, blockedQualityForWorkstations)
  ) {
    return;
  }
  const mBranches: WorkstationBranch[] = [];
  collectMachineWitnessBranches({
    env,
    postSpend: cur,
    fId,
    dur: durationGameSeconds,
    liquids,
    stopAtFirst: false,
    branches: mBranches,
  });
  for (const mb of mBranches) {
    const paidMachines = new Map(branch.paidMachines);
    paidMachines.set(fId, mb.activeWitness);
    if (
      !qualityBranchSurvivesPostRepair({
        env,
        state: mb.state,
        branch,
        paidMachines,
        blockedQualityForWorkstations,
      })
    ) {
      continue;
    }
    nextBranches.push({
      state: mb.state,
      paidTools: branch.paidTools,
      paidMachines,
      freeQualities: branch.freeQualities,
      reservedCellBins: branch.reservedCellBins,
      reservedCellsByItem: branch.reservedCellsByItem,
      deferredDrains: branch.deferredDrains,
      zeroFiniteCost: branch.zeroFiniteCost && mb.zeroFiniteCost,
    });
  }
};

const expandQualityMachineBranches = (params: {
  readonly env: InternalEnv;
  readonly branch: QualityBranch;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly nextBranches: QualityBranch[];
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): void => {
  const { env, branch, quality, level, durationGameSeconds, nextBranches, blockedQualityForWorkstations } = params;
  const liquids = extractTransferableLiquidMap(env, branch.state);
  for (const furnIds of env.index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      appendQualityMachineBranchesForFurniture({
        env,
        branch,
        fId,
        quality,
        level,
        durationGameSeconds,
        liquids,
        nextBranches,
        blockedQualityForWorkstations,
      });
    }
  }
};

const tryAlreadyPaidQualityTools = (params: {
  readonly env: InternalEnv;
  readonly branch: QualityBranch;
  readonly candidates: readonly {
    readonly item: string;
    readonly level: number;
    readonly hasConsumableSlot: boolean;
  }[];
  readonly level: number;
  readonly nextBranches: QualityBranch[];
}): boolean => {
  const { env, branch, candidates, level, nextBranches } = params;
  const cur = branch.state;
  let pushedFragilePaid = false;
  for (const e of candidates) {
    if (e.level < level || !branch.paidTools.has(e.item) || usableStateToolCopyCount(cur, e.item) < 1) {
      continue;
    }
    if (isToolSafeFromServiceRepair(env.index, cur, e.item)) {
      nextBranches.push(branch);
      return true;
    }
    if (!pushedFragilePaid) {
      pushedFragilePaid = true;
      nextBranches.push(branch);
    }
  }
  return false;
};

const expandQualityForBranch = (params: {
  readonly env: InternalEnv;
  readonly branch: QualityBranch;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly nextBranches: QualityBranch[];
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): void => {
  const { env, branch, quality, level, durationGameSeconds, nextBranches, blockedQualityForWorkstations } = params;
  const cur = branch.state;
  if (
    isQualityUnconditionallySafeFree({
      env,
      s: cur,
      quality,
      level,
      paidMachines: branch.paidMachines,
      blockedQualityForWorkstations,
    })
  ) {
    nextBranches.push(branch);
    return;
  }
  const hasFragileFree = stateMeetsQualityWithoutFuel({
    env,
    s: cur,
    quality,
    level,
    allowFuelledWithZeroDrain: false,
    paidMachines: branch.paidMachines,
    freeMachinesOnly: true,
    blockedQualityForWorkstations,
  });
  if (hasFragileFree) {
    nextBranches.push({ ...branch, freeQualities: [...branch.freeQualities, [quality, level]] });
  }
  const candidates = env.index.itemsByQuality.get(quality) ?? [];
  if (tryAlreadyPaidQualityTools({ env, branch, candidates, level, nextBranches })) {
    return;
  }
  const seenCellDrains = new Set<string>();
  for (const entry of candidates) {
    if (entry.level < level || !entry.hasConsumableSlot || usableStateToolCopyCount(cur, entry.item) < 1) {
      continue;
    }
    if (
      satisfyQualityFromCandidateTool({
        env,
        branch,
        toolItem: entry.item,
        durationGameSeconds,
        seenCellDrains,
        nextBranches,
      })
    ) {
      return;
    }
  }
  expandQualityMachineBranches({
    env,
    branch,
    quality,
    level,
    durationGameSeconds,
    nextBranches,
    blockedQualityForWorkstations,
  });
};

const finalizeQualityBranch = (
  branch: QualityBranch,
): { readonly state: SearchState; readonly zeroFiniteCost: boolean } | undefined => {
  if (branch.deferredDrains.length === 0) {
    return { state: branch.state, zeroFiniteCost: branch.zeroFiniteCost };
  }
  const finalState = cloneSearchState(branch.state);
  for (const drain of branch.deferredDrains) {
    if (
      !replaceCellCharge({
        s: finalState,
        itemId: drain.itemId,
        fromCharge: drain.fromCharge,
        toCharge: drain.toCharge,
        fromEnergyMicrojoules: drain.fromEnergyMicrojoules,
        toEnergyMicrojoules: drain.toEnergyMicrojoules,
        condition: drain.condition,
        maxCondition: drain.maxCondition,
        maxInclusive: drain.maxInclusive,
        conditionSupport: drain.conditionSupport,
        keepZero: drain.keepZero,
      })
    ) {
      return undefined;
    }
  }
  return { state: finalState, zeroFiniteCost: branch.zeroFiniteCost };
};

const MAX_QUALITY_BRANCHES = 32;

const deferredDrainKey = (d: DeferredCellDrain): string => {
  const condKey = cellBinCondKey({
    count: 1,
    charge: d.fromCharge,
    condition: d.condition,
    maxCondition: d.maxCondition,
    maxInclusive: d.maxInclusive,
    conditionSupport: d.conditionSupport,
  });
  const fromTag = d.fromEnergyMicrojoules === undefined ? formatCondNum(d.fromCharge) : `e${d.fromEnergyMicrojoules}`;
  const toTag = d.toEnergyMicrojoules === undefined ? formatCondNum(d.toCharge) : `e${d.toEnergyMicrojoules}`;
  return `${d.itemId}:${fromTag}->${toTag}${condKey}:${d.keepZero ? 1 : 0}`;
};

const qualityBranchSignature = (
  branch: QualityBranch,
  baseState: SearchState,
  trackedGroups: ReadonlySet<string>,
): string => {
  const stateTag = branch.state === baseState ? '' : serializeSearchState(branch.state, trackedGroups);
  const toolsTag = [...branch.paidTools].sort(compareCodeUnits).join(',');
  const machinesTag = [...branch.paidMachines.keys()].sort(compareCodeUnits).join(',');
  const freeTag = branch.freeQualities
    .map(([q, lvl]) => `${q}=${lvl}`)
    .sort(compareCodeUnits)
    .join(',');
  const binsTag = [...branch.reservedCellBins.entries()]
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
  const reservedItemsTag = [...branch.reservedCellsByItem.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
  const drainsTag = branch.deferredDrains.map(deferredDrainKey).sort(compareCodeUnits).join(';');
  return `${branch.zeroFiniteCost ? 1 : 0}|${toolsTag}|${machinesTag}|${freeTag}|${binsTag}|${reservedItemsTag}|${drainsTag}|${stateTag}`;
};

const expandQualityLayerBounded = (params: {
  readonly env: InternalEnv;
  readonly baseState: SearchState;
  readonly branches: readonly QualityBranch[];
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly blockedQualityForWorkstations?: readonly [string, number] | undefined;
}): QualityBranch[] => {
  const { env, baseState, branches, quality, level, durationGameSeconds, blockedQualityForWorkstations } = params;
  const nextBranches: QualityBranch[] = [];
  const seen = new Set<string>();
  for (const branch of branches) {
    const stepNext: QualityBranch[] = [];
    expandQualityForBranch({
      env,
      branch,
      quality,
      level,
      durationGameSeconds,
      nextBranches: stepNext,
      blockedQualityForWorkstations,
    });
    for (const cand of stepNext) {
      const sig = qualityBranchSignature(cand, baseState, env.cone.trackedChoiceGroups);
      if (seen.has(sig)) {
        continue;
      }
      if (nextBranches.length >= MAX_QUALITY_BRANCHES) {
        env.powerBindingTruncated = true;
        return nextBranches;
      }
      seen.add(sig);
      nextBranches.push(cand);
    }
  }
  return nextBranches;
};

const seedRequiredToolBranches = (params: {
  readonly env: InternalEnv;
  readonly initBranch: QualityBranch;
  readonly requiredToolItem: string;
  readonly durationGameSeconds: number;
}): QualityBranch[] => {
  const { env, initBranch, requiredToolItem, durationGameSeconds } = params;
  if (usableStateToolCopyCount(initBranch.state, requiredToolItem) < 1) {
    return [];
  }
  if (env.index.registry.items.get(requiredToolItem)?.consumableSlot === undefined) {
    return [{ ...initBranch, paidTools: new Set([requiredToolItem]) }];
  }
  const seedBranches: QualityBranch[] = [];
  satisfyQualityFromCandidateTool({
    env,
    branch: initBranch,
    toolItem: requiredToolItem,
    durationGameSeconds,
    seenCellDrains: new Set(),
    nextBranches: seedBranches,
  });
  return seedBranches;
};

const resolveToolEligibleQualityEntries = (params: {
  readonly registry: Registry;
  readonly entries: readonly (readonly [string, number])[];
  readonly activeFurnitureId: string | undefined;
  readonly requiredToolItem: string | undefined;
}): readonly (readonly [string, number])[] | undefined => {
  const { registry, entries, activeFurnitureId, requiredToolItem } = params;
  const activeWorkstationQuals =
    activeFurnitureId === undefined ? undefined : registry.furniture.get(activeFurnitureId)?.workstation?.qualities;
  const toolEligibleEntries = activeWorkstationQuals
    ? entries.filter(([q, lvl]) => (activeWorkstationQuals[q] ?? 0) < lvl)
    : entries;
  if (requiredToolItem !== undefined) {
    const reqQuals = registry.items.get(requiredToolItem)?.tool?.qualities;
    if (!toolEligibleEntries.some(([q, lvl]) => (reqQuals?.[q] ?? 0) >= lvl)) {
      return undefined;
    }
  }
  return toolEligibleEntries;
};

const runQualityLayersForCandidate = (params: {
  readonly env: InternalEnv;
  readonly branchState: SearchState;
  readonly seeded: readonly QualityBranch[];
  readonly toolEligibleEntries: readonly (readonly [string, number])[];
  readonly durationGameSeconds: number;
  readonly blockedQualityForWorkstations: readonly [string, number] | undefined;
}): QualityBranch[] => {
  const { env, branchState, seeded, toolEligibleEntries, durationGameSeconds, blockedQualityForWorkstations } = params;
  let branches: readonly QualityBranch[] = seeded;
  for (const [quality, level] of toolEligibleEntries) {
    const nextBranches = expandQualityLayerBounded({
      env,
      baseState: branchState,
      branches,
      quality,
      level,
      durationGameSeconds,
      blockedQualityForWorkstations,
    });
    if (nextBranches.length === 0) {
      return [];
    }
    branches = nextBranches;
  }
  return [...branches];
};

const appendFinalizedQualityBranches = (params: {
  readonly env: InternalEnv;
  readonly branches: readonly QualityBranch[];
  readonly seenOut: Set<string> | undefined;
  readonly out: { readonly state: SearchState; readonly zeroFiniteCost: boolean }[];
}): void => {
  const { env, branches, seenOut, out } = params;
  for (const branch of branches) {
    const finalized = finalizeQualityBranch(branch);
    if (!finalized) {
      continue;
    }
    if (seenOut) {
      const sig = `${finalized.zeroFiniteCost ? 1 : 0}|${serializeSearchState(finalized.state, env.cone.trackedChoiceGroups)}`;
      if (seenOut.has(sig)) {
        continue;
      }
      seenOut.add(sig);
    }
    out.push(finalized);
  }
};

const collectFinalizedQualityOutputs = (params: {
  readonly env: InternalEnv;
  readonly branchState: SearchState;
  readonly seeded: readonly QualityBranch[];
  readonly toolEligibleEntries: readonly (readonly [string, number])[];
  readonly durationGameSeconds: number;
  readonly blockedCandidates: readonly (readonly [string, number] | undefined)[];
}): { readonly state: SearchState; readonly zeroFiniteCost: boolean }[] => {
  const { env, branchState, seeded, toolEligibleEntries, durationGameSeconds, blockedCandidates } = params;
  const out: { readonly state: SearchState; readonly zeroFiniteCost: boolean }[] = [];
  const seenOut = blockedCandidates.length > 1 ? new Set<string>() : undefined;
  for (const blockedQualityForWorkstations of blockedCandidates) {
    const branches = runQualityLayersForCandidate({
      env,
      branchState,
      seeded,
      toolEligibleEntries,
      durationGameSeconds,
      blockedQualityForWorkstations,
    });
    appendFinalizedQualityBranches({ env, branches, seenOut, out });
  }
  return out;
};

const applyRecipeQualitiesToBranch = (params: {
  readonly env: InternalEnv;
  readonly branchState: SearchState;
  readonly qualities: Readonly<Record<string, number>>;
  readonly durationGameSeconds: number;
  readonly activeFurnitureId?: string | undefined;
  readonly activeWitness?: PowerGridWitness | undefined;
  readonly initialZeroFiniteCost?: boolean | undefined;
  readonly requiredToolItem?: string | undefined;
}): { readonly state: SearchState; readonly zeroFiniteCost: boolean }[] => {
  const {
    env,
    branchState,
    qualities,
    durationGameSeconds,
    activeFurnitureId,
    activeWitness,
    initialZeroFiniteCost = true,
    requiredToolItem,
  } = params;
  const entries = Object.entries(qualities);
  if (entries.length === 0 && requiredToolItem === undefined) {
    return [{ state: branchState, zeroFiniteCost: initialZeroFiniteCost }];
  }
  const toolEligibleEntries = resolveToolEligibleQualityEntries({
    registry: env.index.registry,
    entries,
    activeFurnitureId,
    requiredToolItem,
  });
  if (!toolEligibleEntries) {
    return [];
  }
  const initialPaidMachines = new Map<string, PowerGridWitness | undefined>();
  if (activeFurnitureId !== undefined) {
    initialPaidMachines.set(activeFurnitureId, activeWitness);
  }
  const initBranch: QualityBranch = {
    state: branchState,
    paidTools: new Set(),
    paidMachines: initialPaidMachines,
    freeQualities: [],
    reservedCellBins: new Map(),
    reservedCellsByItem: new Map(),
    deferredDrains: [],
    zeroFiniteCost: initialZeroFiniteCost,
  };
  const seeded: QualityBranch[] =
    requiredToolItem === undefined
      ? [initBranch]
      : seedRequiredToolBranches({ env, initBranch, requiredToolItem, durationGameSeconds });
  if (seeded.length === 0) {
    return [];
  }
  // When verifying handheld participation, `crafting.ts`, `bestCraftAllocation`, excludes any quality supplied
  // by an in-reach workstation; therefore at least one quality covered by `requiredToolItem` must remain
  // unshadowed by every workstation used for the recipe's other qualities.
  const reqToolQuals =
    requiredToolItem === undefined ? undefined : env.index.registry.items.get(requiredToolItem)?.tool?.qualities;
  const blockedCandidates: readonly (readonly [string, number] | undefined)[] =
    requiredToolItem === undefined
      ? [undefined]
      : toolEligibleEntries.filter(([q, lvl]) => (reqToolQuals?.[q] ?? 0) >= lvl);
  return collectFinalizedQualityOutputs({
    env,
    branchState,
    seeded,
    toolEligibleEntries,
    durationGameSeconds,
    blockedCandidates,
  });
};

// ---- Backward cone construction ----

const createEmptyCone = (): ConeData => ({
  targetWeights: new Map(),
  producedTargetEntities: new Set(),
  coneItems: new Set(),
  coneEntities: new Set(),
  coneLiquids: new Set(),
  coneFurniture: new Set(),
  housingFurniture: new Set(),
  coneBoardings: new Set(),
  coneDoorLocks: new Set(),
  coneLockedDoorFurniture: new Set(),
  coneLockedKeyedDoors: new Set(),
  coneUnlockedKeyedDoors: new Set(),
  coneConditionalIndices: new Set(),
  coneBlockerIndices: new Set(),
  coneSolidVesselItems: new Set(),
  coneBlocks: new Set(),
  coneVehicleKeys: new Set(),
  coneVehicleSpecs: new Set(),
  coneVehicleOutcomes: new Set(),
  coneVehiclePeels: new Set(),
  coneConsumables: new Set(),
  coneMachines: new Set(),
  conePowerGenIds: new Set(),
  conePowerBatIds: new Set(),
  coneActorDamageIds: new Set(),
  coneRepairBlowItems: new Set(),
  coneDamagedItems: new Set(),
  serviceConditionItems: new Set(),
  coneDamagedFurniture: new Set(),
  coneDamagedBlocks: new Set(),
  trackedChoiceGroups: new Set(),
  embeddedDonorItems: new Set(),
  conditionalBookRecipes: new Map(),
  ops: [],
  truncatedCombinations: false,
});

const addFurnitureYieldEntry = (out: Map<string, string[]>, itemId: string, furnId: string): void => {
  let list = out.get(itemId);
  if (!list) {
    list = [];
    out.set(itemId, list);
  }
  if (list.at(-1) !== furnId) {
    list.push(furnId);
  }
};

const addFurnitureDefYields = (out: Map<string, string[]>, def: FurnitureDef, furnId: string): void => {
  if (!isNonBodyDoor(def) && def.ruin) {
    for (const row of def.ruin.debris) {
      addFurnitureYieldEntry(out, row.item, furnId);
    }
  }
  if (def.window?.shards) {
    addFurnitureYieldEntry(out, def.window.shards.item, furnId);
  }
  for (const row of def.takeApart?.yield?.yields ?? []) {
    addFurnitureYieldEntry(out, row.item, furnId);
  }
};

const buildFurnitureByYieldMap = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  craftableEntities: ReadonlySet<string>,
): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  const allFurn = new Set<string>(craftableEntities);
  for (const [furnId, count] of world.destructibleFurnitureCounts) {
    if (count > 0) {
      allFurn.add(furnId);
    }
  }
  for (const furnId of allFurn) {
    const def = index.registry.furniture.get(furnId);
    if (def) {
      addFurnitureDefYields(out, def, furnId);
    }
  }
  return out;
};

interface ConeBuilder {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly cone: ConeData;
  readonly furnitureByYield: ReadonlyMap<string, readonly string[]>;
  readonly seenOpIds: Set<string>;
  readonly expandedKeys: Set<string>;
  readonly drainRegisteredLiquids: Set<string>;
  readonly tankDrainRegisteredLiquids: Set<string>;
  readonly vesselEmptyingRegisteredItems: Set<string>;
  readonly sealedReceiverEmptyingRegisteredItems: Set<string>;
  readonly queue: string[];
  readonly skipRecipeId?: string | undefined;
  readonly initialPoolOverride?: ResidualWorldPoolSnapshot | undefined;
  readonly preLearnedRecipes?: ReadonlySet<string> | undefined;
  readonly queueKey: (key: string) => void;
  readonly registerQualities: (qualities: Readonly<Record<string, number>> | undefined, includeFuel: boolean) => void;
  readonly registerWorkstation: (stationId: string | undefined) => void;
  readonly registerMachineWitnesses: (furnId: string) => void;
  readonly registerServicePartCondition: (itemId: string) => void;
}

const registerPowerNodeDevice = (cone: ConeData, n: PowerGridWitness['nodes'][number]): void => {
  if (n.device.kind === 'generator') {
    cone.conePowerGenIds.add(n.id);
  } else if (n.device.kind === 'battery') {
    cone.conePowerBatIds.add(n.id);
  }
};

const registerWitnessCables = (b: ConeBuilder, cablesNeeded: number): void => {
  if (cablesNeeded <= 0) {
    return;
  }
  for (const cableId of b.index.cableItems) {
    if (b.state.items.has(cableId)) {
      b.queueKey(`${ITEM_PFX}${cableId}`);
    }
  }
};

const registerRequiredPowerHousing = (index: StaticReachabilityIndex, cone: ConeData, furnId: string): void => {
  if (
    index.partBlueprintByFurniture.has(furnId) &&
    (index.registry.furniture.get(furnId)?.power?.requires?.length ?? 0) > 0
  ) {
    cone.housingFurniture.add(furnId);
  }
};

const registerWitnessHelperPools = (
  index: StaticReachabilityIndex,
  cone: ConeData,
  helperPools: PowerGridWitness['helperPools'],
): void => {
  for (const pool of helperPools) {
    for (const cand of pool.candidateMembers) {
      for (const n of cand) {
        cone.coneFurniture.add(n.furniture);
        registerRequiredPowerHousing(index, cone, n.furniture);
        registerPowerNodeDevice(cone, n);
      }
    }
  }
};

const registerWitnessDependencies = (b: ConeBuilder, witness: PowerGridWitness): void => {
  for (const tag of witness.exclusiveChoices) {
    b.cone.trackedChoiceGroups.add(tag.group);
  }
  for (const entId of witness.requiredCraftedEntities) {
    b.cone.producedTargetEntities.add(entId);
    b.queueKey(`${FURN_REM_PFX}${entId}`);
  }
  registerWitnessCables(b, witness.cablesNeeded);
  for (const liq of witness.tankLiquids) {
    b.queueKey(`${LIQ_PFX}${liq}`);
  }
  registerRequiredPowerHousing(b.index, b.cone, witness.targetFurniture);
  for (const n of witness.nodes) {
    b.cone.coneFurniture.add(n.furniture);
    registerRequiredPowerHousing(b.index, b.cone, n.furniture);
    registerPowerNodeDevice(b.cone, n);
  }
  for (const sn of witness.requiredServiceNodes) {
    for (const partId of sn.parts) {
      b.queueKey(`${ITEM_PFX}${partId}`);
    }
    for (const req of sn.partRequirements) {
      if (req.minCondition > 0) {
        b.registerServicePartCondition(req.item);
      }
    }
    b.registerQualities(sn.qualities, false);
  }
  registerWitnessHelperPools(b.index, b.cone, witness.helperPools);
};

const enqueueConeKeyIfNew = (b: ConeBuilder, key: string): void => {
  if (!b.expandedKeys.has(key)) {
    b.expandedKeys.add(key);
    b.queue.push(key);
  }
};

const queueConeKey = (b: ConeBuilder, key: string): void => {
  const { index, cone } = b;
  if (key.startsWith(ITEM_PFX)) {
    const id = key.slice(ITEM_PFX.length);
    cone.coneItems.add(id);
    if (index.registry.items.get(id)?.consumable) {
      cone.coneConsumables.add(id);
    }
    enqueueConeKeyIfNew(b, key);
  } else if (key.startsWith(FURN_REM_PFX)) {
    const id = key.slice(FURN_REM_PFX.length);
    cone.coneEntities.add(id);
    cone.coneFurniture.add(id);
    enqueueConeKeyIfNew(b, key);
  } else if (key.startsWith(LIQ_PFX)) {
    cone.coneLiquids.add(key.slice(LIQ_PFX.length));
    enqueueConeKeyIfNew(b, key);
  } else if (key.startsWith(BLOCK_PFX)) {
    cone.coneBlocks.add(key.slice(BLOCK_PFX.length));
    enqueueConeKeyIfNew(b, key);
  }
};

const hasRootItemStock = (b: ConeBuilder, itemId: string): boolean =>
  b.initialPoolOverride
    ? (b.initialPoolOverride.items.get(itemId) ?? 0) >= 1
    : (b.world.directFiniteItemCaps.get(itemId) ?? 0) >= 1;

const hasRootFurnitureStock = (b: ConeBuilder, fId: string): boolean => {
  if (!b.initialPoolOverride) {
    return (b.world.directPlacedFurnitureCounts.get(fId) ?? 0) >= 1;
  }
  const ov = b.initialPoolOverride;
  return (
    (ov.removableFurniture.get(fId) ?? 0) +
      (ov.fixedFurniture.get(fId) ?? 0) +
      (ov.essentialFurniture.get(fId) ?? 0) +
      (ov.producedFurniture.get(fId) ?? 0) >=
    1
  );
};

const registerConeFurnitureProvider = (b: ConeBuilder, fId: string, includeMachineWitnesses: boolean): void => {
  b.cone.coneFurniture.add(fId);
  if (b.state.craftableEntities.has(fId) && !hasRootFurnitureStock(b, fId)) {
    b.queueKey(`${FURN_REM_PFX}${fId}`);
  }
  if (includeMachineWitnesses) {
    b.registerMachineWitnesses(fId);
  }
};

const registerConeMachineWitnesses = (b: ConeBuilder, furnId: string): void => {
  if (b.cone.coneMachines.has(furnId)) {
    return;
  }
  b.cone.coneMachines.add(furnId);
  for (const w of witnessesForFurniture(b.state, furnId)) {
    registerWitnessDependencies(b, w);
  }
};

const registerConsumableAndChargers = (b: ConeBuilder, cellId: string): void => {
  const { index, world, state, cone } = b;
  cone.coneConsumables.add(cellId);
  b.queueKey(`${ITEM_PFX}${cellId}`);
  if (!index.registry.items.get(cellId)?.consumable?.rechargeable) {
    return;
  }
  for (const ch of index.chargersAcceptingCell.get(cellId) ?? []) {
    if (world.placedFurniture.has(ch) || state.craftableEntities.has(ch)) {
      registerConeFurnitureProvider(b, ch, true);
    }
  }
};

const registerQualityFuelForItem = (b: ConeBuilder, itemId: string): void => {
  const slot = b.index.registry.items.get(itemId)?.consumableSlot;
  for (const cId of slot?.accepts ?? []) {
    if (b.state.items.has(cId)) {
      registerConsumableAndChargers(b, cId);
    }
  }
};

const hasRootUsableToolStock = (b: ConeBuilder, itemId: string): boolean => {
  if (b.initialPoolOverride) {
    return (
      usableToolCopyCount(
        b.initialPoolOverride.items.get(itemId) ?? 0,
        b.initialPoolOverride.damagedItems.get(itemId),
        b.initialPoolOverride.pristineItems.get(itemId),
      ) >= 1
    );
  }
  return directUsableToolCount(b.world, itemId) >= 1;
};

const registerToolRepairIfBreakable = (b: ConeBuilder, itemId: string): void => {
  if (itemCanBeBrokenInWorld(b.index, b.world, itemId, b.initialPoolOverride?.damagedItems.get(itemId))) {
    addItemRepairOpsForServicePart(b, itemId);
  }
};

const registerQualityItems = (b: ConeBuilder, quality: string, level: number, includeFuel: boolean): void => {
  const { index, state, cone } = b;
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (entry.level < level || !state.items.has(entry.item)) {
      continue;
    }
    cone.coneItems.add(entry.item);
    registerToolRepairIfBreakable(b, entry.item);
    if (!hasRootUsableToolStock(b, entry.item)) {
      b.queueKey(`${ITEM_PFX}${entry.item}`);
    }
    if (includeFuel && entry.hasConsumableSlot) {
      registerQualityFuelForItem(b, entry.item);
    }
  }
};

const registerQualityWorkstations = (b: ConeBuilder, quality: string, level: number): void => {
  const { index, world, state } = b;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      const def = index.registry.furniture.get(fId);
      const reachable = world.placedFurniture.has(fId) || state.craftableEntities.has(fId);
      if (def?.workstation && (def.workstation.qualities[quality] ?? 0) >= level && reachable) {
        registerConeFurnitureProvider(b, fId, isMachine(def));
      }
    }
  }
};

const registerConeQualities = (
  b: ConeBuilder,
  qualities: Readonly<Record<string, number>> | undefined,
  includeFuel: boolean,
): void => {
  if (!qualities) {
    return;
  }
  for (const [q, lvl] of Object.entries(qualities)) {
    registerQualityItems(b, q, lvl, includeFuel);
    registerQualityWorkstations(b, q, lvl);
  }
};

const registerConeWorkstation = (b: ConeBuilder, stationId: string | undefined): void => {
  if (stationId === undefined) {
    return;
  }
  const { index, world, state } = b;
  for (const fId of index.furnitureByWorkstation.get(stationId) ?? []) {
    const def = index.registry.furniture.get(fId);
    if (def?.workstation && (world.placedFurniture.has(fId) || state.craftableEntities.has(fId))) {
      registerConeFurnitureProvider(b, fId, isMachine(def));
    }
  }
};

const createConeBuilder = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly cone: ConeData;
  readonly skipRecipeId?: string | undefined;
  readonly initialPoolOverride?: ResidualWorldPoolSnapshot | undefined;
  readonly preLearnedRecipes?: ReadonlySet<string> | undefined;
}): ConeBuilder => {
  const { index, world, state, cone, skipRecipeId, initialPoolOverride, preLearnedRecipes } = params;
  const builder: ConeBuilder = {
    index,
    world,
    state,
    cone,
    furnitureByYield: buildFurnitureByYieldMap(index, world, state.craftableEntities),
    seenOpIds: new Set<string>(),
    expandedKeys: new Set<string>(),
    drainRegisteredLiquids: new Set<string>(),
    tankDrainRegisteredLiquids: new Set<string>(),
    vesselEmptyingRegisteredItems: new Set<string>(),
    sealedReceiverEmptyingRegisteredItems: new Set<string>(),
    queue: [],
    skipRecipeId,
    initialPoolOverride,
    preLearnedRecipes,
    queueKey: (key) => queueConeKey(builder, key),
    registerQualities: (qualities, includeFuel) => registerConeQualities(builder, qualities, includeFuel),
    registerWorkstation: (stationId) => registerConeWorkstation(builder, stationId),
    registerMachineWitnesses: (furnId) => registerConeMachineWitnesses(builder, furnId),
    registerServicePartCondition: (itemId) => addItemRepairOpsForServicePart(builder, itemId),
  };
  return builder;
};

const recipePrimaryOutput = (recipe: RecipeDef): ResourceAmount | undefined => {
  if ('item' in recipe.result && recipe.result.count > 0) {
    return { key: `${ITEM_PFX}${recipe.result.item}`, amount: recipe.result.count };
  }
  if ('entity' in recipe.result) {
    return { key: `${FURN_REM_PFX}${recipe.result.entity}`, amount: 1 };
  }
  if ('block' in recipe.result) {
    return { key: `${BLOCK_PFX}${recipe.result.block}`, amount: 1 };
  }
  return undefined;
};

const inputsConsumeLiquid = (inputs: readonly ResourceAmount[]): boolean =>
  inputs.some((inp) => inp.amount > EPSILON && inp.key.startsWith(LIQ_PFX));

const inputsConsumeVessel = (registry: Registry, inputs: readonly ResourceAmount[]): boolean =>
  inputs.some(
    (inp) =>
      inp.amount > EPSILON &&
      inp.key.startsWith(ITEM_PFX) &&
      registry.items.get(inp.key.slice(ITEM_PFX.length))?.vessel,
  );

const reachableVesselsForLiquid = (
  index: StaticReachabilityIndex,
  state: ConstructiveClosureView,
  liquid: string,
): Set<string> => {
  const out = new Set<string>();
  for (const v of index.fillableVesselsByLiquid.get(liquid) ?? []) {
    if (state.items.has(v)) {
      out.add(v);
    }
  }
  for (const v of index.anyFillableVessels) {
    if (state.items.has(v)) {
      out.add(v);
    }
  }
  for (const [v, initLiq] of index.initialLiquidByVessel) {
    if (initLiq === liquid && state.items.has(v)) {
      out.add(v);
    }
  }
  return out;
};

const queueVesselsForComboLiquids = (b: ConeBuilder, inputs: readonly ResourceAmount[]): void => {
  for (const inp of inputs) {
    if (!inp.key.startsWith(LIQ_PFX) || inp.amount <= EPSILON) {
      continue;
    }
    for (const v of reachableVesselsForLiquid(b.index, b.state, inp.key.slice(LIQ_PFX.length))) {
      registerToolRepairIfBreakable(b, v);
      b.queueKey(`${ITEM_PFX}${v}`);
    }
  }
};

const postSpendSatisfiesRecipeVesselConservation = (
  _env: InternalEnv,
  _inputs: readonly ResourceAmount[],
  _postSpend: SearchState,
): boolean => true;

const registerDrainRecipesForLiquid = (b: ConeBuilder, liquid: string): void => {
  if (b.drainRegisteredLiquids.has(liquid)) {
    return;
  }
  b.drainRegisteredLiquids.add(liquid);
  const { index, state } = b;
  for (const rId of state.executableRecipes) {
    if (rId === b.skipRecipeId) {
      continue;
    }
    const recipe = index.registry.recipes.get(rId);
    if (
      recipe &&
      !isRepairRecipe(recipe) &&
      recipe.components.some((group) => group.some((alt) => 'liquid' in alt && alt.liquid === liquid))
    ) {
      addRecipeOpsToCone(b, rId);
    }
  }
};

const registerGeneratorRepairPlans = (
  b: ConeBuilder,
  fId: string,
  liquid: string,
  repairPlans: readonly GeneratorHousingRepairPlan[],
): void => {
  const { index, state, cone } = b;
  for (let pIdx = 0; pIdx < repairPlans.length; pIdx += 1) {
    const plan = repairPlans[pIdx]!;
    const skillsOk = Object.entries(plan.skills).every(
      ([role, lvl]) => !claimed(index.registry.skills, role) || (state.skills.get(role) ?? 0) >= lvl,
    );
    if (!skillsOk) {
      continue;
    }
    const opId = `rgh:${fId}#${pIdx}`;
    if (b.seenOpIds.has(opId)) {
      continue;
    }
    b.seenOpIds.add(opId);
    b.registerQualities(plan.qualities, false);
    for (const req of plan.partRequirements) {
      b.queueKey(`${ITEM_PFX}${req.item}`);
      if (req.minCondition > 0) {
        b.registerServicePartCondition(req.item);
      }
    }
    cone.ops.push({
      id: opId,
      kind: { tag: 'repairGenHousing', furnId: fId, plan, liquid },
      inputs: [],
      outputs: [],
      qualities: Object.keys(plan.qualities).length > 0 ? plan.qualities : undefined,
      workstation: undefined,
      dynamicToolModifiers: false,
    });
  }
};

const registerStandingGeneratorsForLiquid = (b: ConeBuilder, liquid: string): void => {
  const { index, world, state, cone } = b;
  const candidates = new Set<string>(world.placedFurniture);
  for (const fId of state.craftableEntities) {
    candidates.add(fId);
  }
  const sorted = [...candidates].sort(compareCodeUnits);
  for (const fId of sorted) {
    const spec = resolveGeneratorHousingBurnSpec(index.registry, fId, state.items);
    if (!spec || spec.liquid !== liquid) {
      continue;
    }
    cone.coneFurniture.add(fId);
    registerRequiredPowerHousing(index, cone, fId);
    if (spec.repairPlansTruncated) {
      cone.truncatedCombinations = true;
    }
    if (spec.canBurnMechanically && !spec.burnsWithoutService && spec.repairPlans) {
      registerGeneratorRepairPlans(b, fId, liquid, spec.repairPlans);
    }
  }
};

const addPositiveLiquidVesselEntries = (
  entries:
    | readonly { readonly count: number; readonly volumeMicrolitres: number; readonly liquid: string }[]
    | undefined,
  out: Set<string>,
): void => {
  for (const e of entries ?? []) {
    if (e.count > 0 && e.volumeMicrolitres > EPSILON) {
      out.add(e.liquid);
    }
  }
};

const addEmbeddedDonorVesselFillLiquids = (
  donors: readonly { readonly vesselFill?: EmbeddedDonorVesselFill | undefined }[] | undefined,
  out: Set<string>,
): void => {
  for (const donor of donors ?? []) {
    if (donor.vesselFill && donor.vesselFill.volumeMicrolitres > EPSILON) {
      out.add(donor.vesselFill.liquid);
    }
  }
};

const addVehicleTankTrackedLiquidsForItem = (
  b: ConeBuilder,
  itemId: string,
  trackedLiquids: Set<string>,
  mountedTankLiquids: Set<string>,
): void => {
  for (const veh of b.world.vehicles) {
    for (const fit of cachedVehicleFittingPlan(b.index, veh)) {
      if (fit.part !== itemId || !fit.removable || !fit.liquid || fit.liquid.volumeMicrolitres <= EPSILON) {
        continue;
      }
      trackedLiquids.add(fit.liquid.liquid);
      if (tankHasAnyMountedFiller(fit)) {
        mountedTankLiquids.add(fit.liquid.liquid);
      }
    }
  }
};

const addCompatibleWorldPourableLiquids = (
  b: ConeBuilder,
  vessel: NonNullable<ItemDef['vessel']>,
  trackedLiquids: Set<string>,
): void => {
  if (vessel.pour === undefined) {
    return;
  }
  for (const [liq, vol] of b.world.pourableLiquidVolumeMicrolitres) {
    if (vol > EPSILON && (vessel.accepts === 'any' || vessel.accepts.includes(liq))) {
      trackedLiquids.add(liq);
    }
  }
};

const collectVesselTrackedLiquids = (
  b: ConeBuilder,
  itemId: string,
  vessel: NonNullable<ItemDef['vessel']>,
): { readonly trackedLiquids: Set<string>; readonly mountedTankLiquids: Set<string> } => {
  const trackedLiquids = new Set<string>();
  const mountedTankLiquids = new Set<string>();
  addPositiveLiquidVesselEntries(b.world.sealedFilledVessels.get(itemId), trackedLiquids);
  addPositiveLiquidVesselEntries(b.world.brokenFilledVessels.get(itemId), trackedLiquids);
  for (const entry of b.world.replenishingFilledPourableVessels.get(itemId) ?? []) {
    if (entry.volumeMicrolitres > EPSILON) {
      trackedLiquids.add(entry.liquid);
    }
  }
  addEmbeddedDonorVesselFillLiquids(b.world.embeddedCraftedDonors.get(itemId), trackedLiquids);
  if (vessel.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > EPSILON) {
    trackedLiquids.add(vessel.initialContents.liquid);
  }
  addVehicleTankTrackedLiquidsForItem(b, itemId, trackedLiquids, mountedTankLiquids);
  addCompatibleWorldPourableLiquids(b, vessel, trackedLiquids);
  return { trackedLiquids, mountedTankLiquids };
};

const queueReachableIgnitersInCone = (b: ConeBuilder): void => {
  for (const igId of b.index.igniterItems) {
    if (b.state.items.has(igId)) {
      b.queueKey(`${ITEM_PFX}${igId}`);
    }
  }
};

const registerPourableVesselReceptaclesForLiquid = (b: ConeBuilder, liq: string): void => {
  for (const v of reachableVesselsForLiquid(b.index, b.state, liq)) {
    registerToolRepairIfBreakable(b, v);
    b.queueKey(`${ITEM_PFX}${v}`);
    const vDef = b.index.registry.items.get(v);
    if (isLiquidFuelLight(vDef) && vDef!.light!.liquidFuel!.accepts.includes(liq) && lightNeedsFirestarter(vDef)) {
      queueReachableIgnitersInCone(b);
    }
  }
  registerStandingGeneratorsForLiquid(b, liq);
  registerVehicleTankOutcomesForLiquid(b, liq, true);
};

const registerTrackedLiquidEmptying = (
  b: ConeBuilder,
  vessel: NonNullable<ItemDef['vessel']>,
  liq: string,
  isMountedTank: boolean,
): void => {
  if (isMountedTank) {
    registerVehicleTankOccupantDrain(b, liq);
    return;
  }
  if (vessel.pour !== undefined) {
    registerPourableVesselReceptaclesForLiquid(b, liq);
  }
  registerDrainRecipesForLiquid(b, liq);
};

const registerSealedReceiverEmptyingOps = (b: ConeBuilder, itemId: string): void => {
  if (b.vesselEmptyingRegisteredItems.has(itemId) || b.sealedReceiverEmptyingRegisteredItems.has(itemId)) {
    return;
  }
  b.sealedReceiverEmptyingRegisteredItems.add(itemId);
  const def = b.index.registry.items.get(itemId);
  const vessel = def?.vessel;
  if (!vessel || vessel.pour !== undefined) {
    return;
  }
  const hasInfiniteEmpty =
    b.state.replenishingEmptyVessels === undefined
      ? b.state.replenishingItems.has(itemId) && vessel.initialContents.kind !== 'filled'
      : b.state.replenishingEmptyVessels.has(itemId);
  if (hasInfiniteEmpty) {
    return;
  }
  if (isLiquidFuelLight(def) && lightNeedsFirestarter(def)) {
    queueReachableIgnitersInCone(b);
  }
  const { trackedLiquids, mountedTankLiquids } = collectVesselTrackedLiquids(b, itemId, vessel);
  for (const liq of trackedLiquids) {
    b.cone.coneLiquids.add(liq);
    registerTrackedLiquidEmptying(b, vessel, liq, mountedTankLiquids.has(liq));
  }
};

const registerVesselEmptyingOpsForItem = (b: ConeBuilder, itemId: string): void => {
  if (b.vesselEmptyingRegisteredItems.has(itemId)) {
    return;
  }
  b.vesselEmptyingRegisteredItems.add(itemId);
  const def = b.index.registry.items.get(itemId);
  const vessel = def?.vessel;
  if (!vessel) {
    return;
  }
  b.cone.coneSolidVesselItems.add(itemId);
  if (isLiquidFuelLight(def) && lightNeedsFirestarter(def)) {
    queueReachableIgnitersInCone(b);
  }
  const { trackedLiquids, mountedTankLiquids } = collectVesselTrackedLiquids(b, itemId, vessel);
  const hasInfiniteEmpty =
    b.state.replenishingEmptyVessels === undefined
      ? b.state.replenishingItems.has(itemId) && vessel.initialContents.kind !== 'filled'
      : b.state.replenishingEmptyVessels.has(itemId);
  for (const liq of trackedLiquids) {
    b.cone.coneLiquids.add(liq);
    if (!hasInfiniteEmpty) {
      registerTrackedLiquidEmptying(b, vessel, liq, mountedTankLiquids.has(liq));
    }
  }
};

const registerVesselEmptyingOpsForInputs = (b: ConeBuilder, inputs: readonly ResourceAmount[]): void => {
  for (const inp of inputs) {
    if (inp.key.startsWith(ITEM_PFX) && inp.amount > EPSILON) {
      registerVesselEmptyingOpsForItem(b, inp.key.slice(ITEM_PFX.length));
    }
  }
};

const pushRecipeComboOps = (params: {
  readonly b: ConeBuilder;
  readonly recipe: RecipeDef;
  readonly station: string | undefined;
  readonly outputs: readonly ResourceAmount[];
  readonly combos: readonly (readonly ResourceAmount[])[];
}): void => {
  const { b, recipe, station, outputs, combos } = params;
  const qualities = Object.keys(recipe.qualities).length > 0 ? recipe.qualities : undefined;
  for (let i = 0; i < combos.length; i += 1) {
    const opId = `rec:${recipe.id}#${i}`;
    if (b.seenOpIds.has(opId)) {
      continue;
    }
    b.seenOpIds.add(opId);
    const inputs = combos[i]!;
    b.cone.ops.push({
      id: opId,
      kind: { tag: 'recipe', recipe },
      inputs,
      outputs,
      qualities,
      workstation: station,
      dynamicToolModifiers: false,
    });
    for (const inp of inputs) {
      b.queueKey(inp.key);
    }
    queueVesselsForComboLiquids(b, inputs);
    registerVesselEmptyingOpsForInputs(b, inputs);
  }
};

const registerHelperRecipeBookRequirement = (b: ConeBuilder, recipe: RecipeDef): boolean => {
  const { index, state } = b;
  if (state.unconditionalKnowledge === undefined) {
    return true;
  }
  if (state.unconditionalKnowledge.has(recipe.id) || b.preLearnedRecipes?.has(recipe.id)) {
    return true;
  }
  const unlock = recipe.skillUnlock;
  if (
    unlock !== undefined &&
    (!claimed(index.registry.skills, unlock.skill) ||
      (state.skills.get(unlock.skill) ?? SKILL_LEVEL_MIN) >= unlock.level)
  ) {
    return true;
  }
  if (!state.allowBooks) {
    return false;
  }
  const books = (index.booksByRecipe.get(recipe.id) ?? []).filter((book) => state.items.has(book));
  if (books.length === 0) {
    return false;
  }
  if (!b.cone.conditionalBookRecipes.has(recipe.id)) {
    b.cone.conditionalBookRecipes.set(recipe.id, books);
    for (const book of books) {
      b.queueKey(`${ITEM_PFX}${book}`);
    }
  }
  return true;
};

const stateMeetsRecipeSkills = (registry: Registry, state: ConstructiveClosureView, recipe: RecipeDef): boolean => {
  for (const [role, lvl] of Object.entries(recipe.skills)) {
    if (claimed(registry.skills, role) && (state.skills.get(role) ?? SKILL_LEVEL_MIN) < lvl) {
      return false;
    }
  }
  return true;
};

const addRecipeOpsToCone = (b: ConeBuilder, recipeId: string): void => {
  if (recipeId === b.skipRecipeId || !b.state.executableRecipes.has(recipeId)) {
    return;
  }
  const recipe = b.index.registry.recipes.get(recipeId);
  if (!recipe || isRepairRecipe(recipe)) {
    return;
  }
  if (!stateMeetsRecipeSkills(b.index.registry, b.state, recipe)) {
    return;
  }
  if (!registerHelperRecipeBookRequirement(b, recipe)) {
    return;
  }
  const primary = recipePrimaryOutput(recipe);
  if (!primary) {
    return;
  }
  const expanded = expandRecipeCombinations(recipe, b.state);
  if (!expanded) {
    return;
  }
  if (expanded.truncated) {
    b.cone.truncatedCombinations = true;
  }
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  b.registerWorkstation(station);
  b.registerQualities(recipe.qualities, true);
  const outputs: ResourceAmount[] = [primary];
  if ('entity' in recipe.result) {
    outputs.push({ key: `${PROD_FURN_PFX}${recipe.result.entity}`, amount: 1 });
  }
  pushRecipeComboOps({ b, recipe, station, outputs, combos: expanded.combos });
};

const pushItemRepairComboOps = (params: {
  readonly b: ConeBuilder;
  readonly recipe: RecipeDef;
  readonly itemId: string;
  readonly ceiling: number;
  readonly gain: number;
  readonly station: string | undefined;
  readonly combos: readonly (readonly ResourceAmount[])[];
}): void => {
  const { b, recipe, itemId, ceiling, gain, station, combos } = params;
  const qualities = Object.keys(recipe.qualities).length > 0 ? recipe.qualities : undefined;
  for (let i = 0; i < combos.length; i += 1) {
    const opId = `irep:${recipe.id}#${i}`;
    if (b.seenOpIds.has(opId)) {
      continue;
    }
    b.seenOpIds.add(opId);
    const inputs = combos[i]!;
    b.cone.ops.push({
      id: opId,
      kind: { tag: 'itemRepair', recipe, itemId, ceiling, gain },
      inputs,
      outputs: [],
      qualities,
      workstation: station,
      dynamicToolModifiers: false,
    });
    for (const inp of inputs) {
      b.queueKey(inp.key);
    }
    queueVesselsForComboLiquids(b, inputs);
    registerVesselEmptyingOpsForInputs(b, inputs);
  }
};

const tryAddItemRepairRecipeForPart = (b: ConeBuilder, itemId: string, rId: string): void => {
  if (rId === b.skipRecipeId || !b.state.executableRecipes.has(rId)) {
    return;
  }
  const recipe = b.index.registry.recipes.get(rId);
  if (
    !(
      recipe &&
      isRepairRecipe(recipe) &&
      recipe.repair &&
      recipe.repair.entity === undefined &&
      recipe.repair.block === undefined &&
      'item' in recipe.result &&
      recipe.result.item === itemId &&
      stateMeetsRecipeSkills(b.index.registry, b.state, recipe) &&
      registerHelperRecipeBookRequirement(b, recipe)
    )
  ) {
    return;
  }
  const ceiling = safeRepairCeiling(b.index, recipe);
  const skillLevel = claimed(b.index.registry.skills, recipe.repair.skill)
    ? (b.state.skills.get(recipe.repair.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const gain = recipe.repair.amount + recipe.repair.perSkill * skillEffectLevel(skillLevel);
  if (gain <= EPSILON) {
    return;
  }
  const expanded = expandRecipeCombinations(recipe, b.state);
  if (!expanded) {
    return;
  }
  if (expanded.truncated) {
    b.cone.truncatedCombinations = true;
  }
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  b.registerWorkstation(station);
  b.registerQualities(recipe.qualities, true);
  pushItemRepairComboOps({ b, recipe, itemId, ceiling, gain, station, combos: expanded.combos });
};

const addItemRepairOpsForServicePart = (b: ConeBuilder, itemId: string): void => {
  if (b.cone.serviceConditionItems.has(itemId)) {
    return;
  }
  b.cone.serviceConditionItems.add(itemId);
  b.cone.coneDamagedItems.add(itemId);
  for (const rId of b.index.recipesByRepairTargetItem.get(itemId) ?? []) {
    tryAddItemRepairRecipeForPart(b, itemId, rId);
  }
};

const addDisassemblyDeriverOp = (b: ConeBuilder, opId: string, srcId: string, def: ItemDef): void => {
  const dis = def.disassembly;
  if (!dis) {
    return;
  }
  const skillLevel = claimed(b.index.registry.skills, dis.skill)
    ? (b.state.skills.get(dis.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const maxRows = disassemblyOutputs(def, skillLevel, () => MAX_TOOL_QUALITY_LEVEL, 'disassembly');
  if (maxRows.length === 0) {
    return;
  }
  b.seenOpIds.add(opId);
  b.registerQualities(dis.qualities, false);
  let hasMod = false;
  for (const y of dis.yields) {
    if (y.toolModifier) {
      b.registerQualities({ [y.toolModifier.quality]: 1 }, false);
      hasMod = true;
    }
  }
  const srcKey = `${ITEM_PFX}${srcId}`;
  b.cone.ops.push({
    id: opId,
    kind: { tag: 'disassembly', itemId: srcId, def },
    inputs: [{ key: srcKey, amount: 1 }],
    outputs: addMergedAmounts(maxRows.map((o) => ({ key: `${ITEM_PFX}${o.item}`, amount: o.count }))),
    qualities: dis.qualities,
    workstation: undefined,
    dynamicToolModifiers: hasMod,
  });
  b.queueKey(srcKey);
  registerVesselEmptyingOpsForItem(b, srcId);
};

const addItemDeriverOp = (
  b: ConeBuilder,
  der: { readonly kind: string; readonly source: string },
  opId: string,
  def: ItemDef,
): void => {
  const srcId = der.source;
  const srcKey = `${ITEM_PFX}${srcId}`;
  if (der.kind === 'unpack' && def.unpack) {
    b.seenOpIds.add(opId);
    b.registerQualities(def.unpack.qualities, false);
    b.cone.ops.push({
      id: opId,
      kind: { tag: 'unpack', itemId: srcId },
      inputs: [{ key: srcKey, amount: 1 }],
      outputs: [{ key: `${ITEM_PFX}${def.unpack.item}`, amount: def.unpack.count }],
      qualities: def.unpack.qualities,
      workstation: undefined,
      dynamicToolModifiers: false,
    });
    b.queueKey(srcKey);
    registerVesselEmptyingOpsForItem(b, srcId);
  } else if (der.kind === 'salvage' && def.salvage && def.salvage.length > 0) {
    b.seenOpIds.add(opId);
    b.cone.ops.push({
      id: opId,
      kind: { tag: 'salvage', itemId: srcId },
      inputs: [{ key: srcKey, amount: 1 }],
      outputs: addMergedAmounts(def.salvage.map((o) => ({ key: `${ITEM_PFX}${o.item}`, amount: o.count }))),
      qualities: undefined,
      workstation: undefined,
      dynamicToolModifiers: false,
    });
    b.queueKey(srcKey);
    registerVesselEmptyingOpsForItem(b, srcId);
  } else if (der.kind === 'disassembly') {
    addDisassemblyDeriverOp(b, opId, srcId, def);
  }
};

const addItemDeriverOps = (b: ConeBuilder, targetItem: string): void => {
  const { index, state, seenOpIds } = b;
  for (const der of index.itemDeriversByOutput.get(targetItem) ?? []) {
    const srcId = der.source;
    const opId = `irec:${der.kind}:${srcId}`;
    const def = srcId !== targetItem && state.items.has(srcId) ? index.registry.items.get(srcId) : undefined;
    if (!def || seenOpIds.has(opId)) {
      continue;
    }
    addItemDeriverOp(b, der, opId, def);
  }
};

const addFurnitureRuinOps = (b: ConeBuilder, furnId: string, def: FurnitureDef): void => {
  const ruinRows: ResourceAmount[] = [];
  if (!isNonBodyDoor(def) && def.ruin) {
    for (const row of def.ruin.debris) {
      ruinRows.push({ key: `${ITEM_PFX}${row.item}`, amount: row.count });
    }
  }
  if (def.window?.shards) {
    ruinRows.push({ key: `${ITEM_PFX}${def.window.shards.item}`, amount: def.window.shards.count });
  }
  const ruinOut = addMergedAmounts(ruinRows);
  if (ruinOut.length === 0) {
    return;
  }
  for (const [suffix, inKey] of [
    ['fix', `${FURN_FIX_PFX}${furnId}`],
    ['rem', `${FURN_REM_PFX}${furnId}`],
  ] as const) {
    const opId = `fruin:${suffix}:${furnId}`;
    if (!b.seenOpIds.has(opId)) {
      b.seenOpIds.add(opId);
      b.cone.ops.push({
        id: opId,
        kind: { tag: 'furnRuin', furnId },
        inputs: [{ key: inKey, amount: 1 }],
        outputs: ruinOut,
        qualities: undefined,
        workstation: undefined,
        dynamicToolModifiers: false,
      });
    }
  }
};

const addFurnitureTakeApartOp = (b: ConeBuilder, furnId: string, def: FurnitureDef): void => {
  const yieldWork = def.takeApart?.yield;
  const taId = `fta:${furnId}`;
  if (!yieldWork || b.seenOpIds.has(taId)) {
    return;
  }
  const skillLevel = claimed(b.index.registry.skills, yieldWork.skill)
    ? (b.state.skills.get(yieldWork.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const maxToolLevels: Record<string, number> = {};
  let hasMod = false;
  for (const y of yieldWork.yields) {
    if (y.toolModifier) {
      maxToolLevels[y.toolModifier.quality] = MAX_TOOL_QUALITY_LEVEL;
      b.registerQualities({ [y.toolModifier.quality]: 1 }, false);
      hasMod = true;
    }
  }
  const maxRows = pieceDisassemblyOutputs(yieldWork, skillLevel, maxToolLevels);
  if (maxRows.length === 0) {
    return;
  }
  b.seenOpIds.add(taId);
  b.registerQualities(yieldWork.qualities, false);
  b.cone.ops.push({
    id: taId,
    kind: { tag: 'furnTakeApart', furnId, def },
    inputs: [{ key: `${FURN_REM_PFX}${furnId}`, amount: 1 }],
    outputs: addMergedAmounts(maxRows.map((o) => ({ key: `${ITEM_PFX}${o.item}`, amount: o.count }))),
    qualities: yieldWork.qualities,
    workstation: undefined,
    dynamicToolModifiers: hasMod,
  });
};

const addFurnitureYieldOps = (b: ConeBuilder, targetItem: string): void => {
  const { index, world, state, cone } = b;
  for (const furnId of b.furnitureByYield.get(targetItem) ?? []) {
    const destructible = (world.destructibleFurnitureCounts.get(furnId) ?? 0) > 0;
    const craftable = state.craftableEntities.has(furnId);
    const def = destructible || craftable ? index.registry.furniture.get(furnId) : undefined;
    if (!def) {
      continue;
    }
    cone.coneFurniture.add(furnId);
    if (craftable || world.conditionallyRemovableFurniture.some((cond) => cond.furniture === furnId)) {
      b.queueKey(`${FURN_REM_PFX}${furnId}`);
    }
    addFurnitureRuinOps(b, furnId, def);
    addFurnitureTakeApartOp(b, furnId, def);
  }
};

const addSpentCaseOpsForItem = (b: ConeBuilder, targetItem: string): void => {
  const cal = b.index.calibreBySpentCase.get(targetItem);
  if (cal === undefined) {
    return;
  }
  const guns = (b.index.firearmsByCalibre.get(cal) ?? []).filter((g) => b.state.items.has(g));
  const ammos = (b.index.ammoByCalibre.get(cal) ?? []).filter((a) => b.state.items.has(a));
  if (guns.length === 0 || ammos.length === 0) {
    return;
  }
  for (const g of guns) {
    b.cone.coneItems.add(g);
    if (!hasRootItemStock(b, g)) {
      b.queueKey(`${ITEM_PFX}${g}`);
    }
  }
  for (const ammo of ammos) {
    const opId = `shot:${cal}:${ammo}`;
    if (b.seenOpIds.has(opId)) {
      continue;
    }
    b.seenOpIds.add(opId);
    b.cone.ops.push({
      id: opId,
      kind: { tag: 'firearmShot', calibre: cal },
      inputs: [{ key: `${ITEM_PFX}${ammo}`, amount: 1 }],
      outputs: [{ key: `${ITEM_PFX}${targetItem}`, amount: 1 }],
      qualities: undefined,
      workstation: undefined,
      dynamicToolModifiers: false,
    });
    b.queueKey(`${ITEM_PFX}${ammo}`);
  }
};

const pushHousingSlotAlternativeOp = (params: {
  readonly b: ConeBuilder;
  readonly furnId: string;
  readonly slotId: string;
  readonly variant: 'init' | 'fail';
  readonly itemId: string;
  readonly conditionRange: readonly [number, number];
  readonly budgetKey?: string | undefined;
  readonly qualities: Readonly<Record<string, number>>;
}): void => {
  const { b, furnId, slotId, variant, itemId, conditionRange, budgetKey, qualities } = params;
  const opId = `hslot:${furnId}:${slotId}:${variant}`;
  if (b.seenOpIds.has(opId)) {
    return;
  }
  b.seenOpIds.add(opId);
  b.cone.housingFurniture.add(furnId);
  b.registerQualities(qualities, false);
  const inputs: ResourceAmount[] = [{ key: `${SLOT_PFX}${furnId}:${slotId}`, amount: 1 }];
  if (budgetKey !== undefined) {
    inputs.push({ key: budgetKey, amount: 1 });
  }
  b.cone.ops.push({
    id: opId,
    kind: {
      tag: 'housingSlot',
      furnId,
      slotId,
      conditionRange,
      conditionMaxInclusive: conditionRange[0] === conditionRange[1],
    },
    inputs,
    outputs: [{ key: `${ITEM_PFX}${itemId}`, amount: 1 }],
    qualities,
    workstation: undefined,
    dynamicToolModifiers: false,
  });
};

const addHousingSlotOp = (params: {
  readonly b: ConeBuilder;
  readonly furnId: string;
  readonly among: readonly string[];
  readonly slot: NonNullable<ReturnType<StaticReachabilityIndex['partBlueprintByFurniture']['get']>>['slots'][number];
  readonly targetItem: string;
}): void => {
  const { b, furnId, among, slot, targetItem } = params;
  const { index, state } = b;
  const inAmong = among.includes(slot.id);
  const alwaysFailed = among.length === 1 && among[0] === slot.id;
  const multiAmong = among.length >= 2 && inAmong;
  const initMatch = !alwaysFailed && slot.initial?.item === targetItem;
  const failMatch = inAmong && slot.failed?.item === targetItem;
  if (!(initMatch || failMatch)) {
    return;
  }
  const skillsOk = Object.entries(slot.service.skills).every(
    ([role, lvl]) => !claimed(index.registry.skills, role) || (state.skills.get(role) ?? 0) >= lvl,
  );
  if (!skillsOk) {
    return;
  }
  if (initMatch) {
    pushHousingSlotAlternativeOp({
      b,
      furnId,
      slotId: slot.id,
      variant: 'init',
      itemId: slot.initial!.item,
      conditionRange: slot.initial!.condition,
      budgetKey: multiAmong ? `${HOUSING_INTACT_PFX}${furnId}` : undefined,
      qualities: slot.service.qualities,
    });
  }
  if (failMatch) {
    pushHousingSlotAlternativeOp({
      b,
      furnId,
      slotId: slot.id,
      variant: 'fail',
      itemId: slot.failed!.item,
      conditionRange: slot.failed!.condition,
      budgetKey: multiAmong ? `${HOUSING_FAIL_PFX}${furnId}` : undefined,
      qualities: slot.service.qualities,
    });
  }
};

const addHousingSlotOpsForItem = (b: ConeBuilder, targetItem: string): void => {
  for (const [furnId, blueprint] of b.index.partBlueprintByFurniture) {
    if ((b.world.destructibleFurnitureCounts.get(furnId) ?? 0) <= 0) {
      continue;
    }
    const among = blueprint.failure?.among ?? [];
    for (const slot of blueprint.slots) {
      addHousingSlotOp({ b, furnId, among, slot, targetItem });
    }
  }
};

const addBoardingTakeApartOpsForItem = (b: ConeBuilder, targetItem: string): void => {
  const { index, world, state, cone, seenOpIds } = b;
  const { registry } = index;
  for (const bId of world.placedBoardings) {
    const work = registry.boardings.get(bId)?.takeApart;
    if (!work?.yields.some((y) => y.item === targetItem)) {
      continue;
    }
    cone.coneBoardings.add(bId);
    const opId = `bta:${bId}`;
    if (seenOpIds.has(opId)) {
      continue;
    }
    const skillLevel = claimed(registry.skills, work.skill)
      ? (state.skills.get(work.skill) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
    const maxToolLevels: Record<string, number> = {};
    let hasMod = false;
    for (const y of work.yields) {
      if (y.toolModifier) {
        maxToolLevels[y.toolModifier.quality] = MAX_TOOL_QUALITY_LEVEL;
        b.registerQualities({ [y.toolModifier.quality]: 1 }, false);
        hasMod = true;
      }
    }
    const maxRows = pieceDisassemblyOutputs(work, skillLevel, maxToolLevels);
    if (maxRows.length === 0) {
      continue;
    }
    seenOpIds.add(opId);
    b.registerQualities(work.qualities, false);
    cone.ops.push({
      id: opId,
      kind: { tag: 'boardingTakeApart', boardingId: bId, work },
      inputs: [{ key: `${BOARD_PFX}${bId}`, amount: 1 }],
      outputs: addMergedAmounts(maxRows.map((o) => ({ key: `${ITEM_PFX}${o.item}`, amount: o.count }))),
      qualities: work.qualities,
      workstation: undefined,
      dynamicToolModifiers: hasMod,
    });
  }
};

const collectVehiclePeelRawOutputs = (params: {
  readonly cone: ConeData;
  readonly vIdx: number;
  readonly fit: VehicleFittingPlan;
  readonly unlocks: VehicleCoverGatedUnlocks;
  readonly hasFitLiquid: boolean;
  readonly tankEntersPoolAtStart: boolean | undefined;
}): ResourceAmount[] => {
  const { cone, vIdx, fit, unlocks, hasFitLiquid, tankEntersPoolAtStart } = params;
  const rawOutputs: ResourceAmount[] = [{ key: `${ITEM_PFX}${fit.part}`, amount: 1 }];
  const vpKey = `${VEH_PEEL_PFX}${vIdx}:${fit.id}`;
  if (cone.coneVehiclePeels.has(vpKey)) {
    rawOutputs.push({ key: vpKey, amount: 1 });
  }
  for (const entry of unlocks.items) {
    rawOutputs.push({ key: `${ITEM_PFX}${entry.item}`, amount: 1 });
  }
  for (const liq of unlocks.liquids) {
    rawOutputs.push({ key: `${LIQ_PFX}${liq.liquid}`, amount: liq.volumeMicrolitres });
  }
  if (hasFitLiquid && !tankEntersPoolAtStart) {
    rawOutputs.push({ key: `${LIQ_PFX}${fit.liquid!.liquid}`, amount: fit.liquid!.volumeMicrolitres });
  }
  return rawOutputs;
};

const buildVehiclePeelOpKind = (params: {
  readonly vIdx: number;
  readonly fit: VehicleFittingPlan;
  readonly blockers: readonly VehicleFittingPlan[];
  readonly unlocks: VehicleCoverGatedUnlocks;
  readonly hasFitLiquid: boolean;
}): Extract<OpKind, { readonly tag: 'vehiclePeel' }> => {
  const { vIdx, fit, blockers, unlocks, hasFitLiquid } = params;
  const hasCoverUnlocks = unlocks.items.length > 0 || unlocks.liquids.length > 0;
  return {
    tag: 'vehiclePeel',
    vIdx,
    fitId: fit.id,
    fitPart: fit.part,
    blockers: blockers.map((bl) => `${VEH_PFX}${vIdx}:${bl.id}`),
    chargeShare: fit.chargeShare,
    ...(fit.chargeMicrojoules === undefined ? {} : { chargeMicrojoules: fit.chargeMicrojoules }),
    conditionMin: fit.conditionMin,
    conditionMax: fit.conditionMax,
    conditionMaxInclusive: fit.conditionMaxInclusive,
    ...(fit.conditionSupport ? { conditionSupport: fit.conditionSupport } : {}),
    ...(hasFitLiquid ? { fitLiquid: fit.liquid } : {}),
    ...(hasCoverUnlocks ? { coverUnlocks: unlocks } : {}),
  };
};

const addVehicleFitAndBlockers = (
  b: ConeBuilder,
  vIdx: number,
  plan: readonly VehicleFittingPlan[],
  fitId: string,
): void => {
  const fit = plan.find((f) => f.id === fitId);
  if (!fit?.removable) {
    return;
  }
  const blockers = plan.filter((other) => fit.blockedBy.includes(other.id));
  if (blockers.some((bl) => !bl.removable)) {
    return;
  }
  const vKey = `${VEH_PFX}${vIdx}:${fit.id}`;
  b.cone.coneVehicleKeys.add(vKey);
  b.cone.coneVehicleSpecs.add(b.world.vehicles[vIdx]!.specKey);
  const unlocks = vehicleCoverGatedUnlocks(b.index, plan, fit.id);
  const hasFitLiquid = Boolean(fit.liquid && fit.liquid.volumeMicrolitres > EPSILON);
  if (hasFitLiquid || unlocks.vehicleTankLiquids.length > 0) {
    b.cone.coneVehicleOutcomes.add(vIdx);
  }
  const opId = `vpeel:${vIdx}:${fit.id}`;
  if (b.seenOpIds.has(opId)) {
    return;
  }
  b.seenOpIds.add(opId);
  const quals = fit.qualities.length > 0 ? Object.fromEntries(fit.qualities) : undefined;
  b.registerQualities(quals, false);
  const tankEntersPoolAtStart = hasFitLiquid ? tankHasImmediateMountedFiller(fit) : undefined;
  const rawOutputs = collectVehiclePeelRawOutputs({
    cone: b.cone,
    vIdx,
    fit,
    unlocks,
    hasFitLiquid,
    tankEntersPoolAtStart,
  });
  b.cone.ops.push({
    id: opId,
    kind: buildVehiclePeelOpKind({ vIdx, fit, blockers, unlocks, hasFitLiquid }),
    inputs: [{ key: vKey, amount: 1 }],
    outputs: addMergedAmounts(rawOutputs),
    qualities: quals,
    workstation: undefined,
    dynamicToolModifiers: false,
  });
  for (const bl of blockers) {
    addVehicleFitAndBlockers(b, vIdx, plan, bl.id);
  }
};

interface WorldVehiclePeelEntry {
  readonly vIdx: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fitId: string;
}

interface WorldVehiclePeelIndex {
  readonly byItem: ReadonlyMap<string, readonly WorldVehiclePeelEntry[]>;
  readonly byLiquid: ReadonlyMap<string, readonly WorldVehiclePeelEntry[]>;
}

const worldVehiclePeelIndexCache = new WeakMap<WorldSources, WorldVehiclePeelIndex>();

const pushWorldVehiclePeelEntry = (
  map: Map<string, WorldVehiclePeelEntry[]>,
  key: string,
  entry: WorldVehiclePeelEntry,
): void => {
  const list = map.get(key);
  if (!list) {
    map.set(key, [entry]);
    return;
  }
  const last = list.at(-1);
  if (!(last && last.vIdx === entry.vIdx && last.fitId === entry.fitId)) {
    list.push(entry);
  }
};

const indexSingleVehiclePeels = (params: {
  readonly index: StaticReachabilityIndex;
  readonly vIdx: number;
  readonly veh: WorldSources['vehicles'][number];
  readonly byItem: Map<string, WorldVehiclePeelEntry[]>;
  readonly byLiquid: Map<string, WorldVehiclePeelEntry[]>;
}): void => {
  const { index, vIdx, veh, byItem, byLiquid } = params;
  const plan = cachedVehicleFittingPlan(index, veh);
  for (const fit of plan) {
    if (!fit.removable) {
      continue;
    }
    const entry: WorldVehiclePeelEntry = { vIdx, plan, fitId: fit.id };
    pushWorldVehiclePeelEntry(byItem, fit.part, entry);
    if (fit.liquid && fit.liquid.volumeMicrolitres > EPSILON) {
      pushWorldVehiclePeelEntry(byLiquid, fit.liquid.liquid, entry);
    }
    const unlocks = vehicleCoverGatedUnlocks(index, plan, fit.id);
    for (const e of unlocks.items) {
      pushWorldVehiclePeelEntry(byItem, e.item, entry);
    }
    for (const l of unlocks.liquids) {
      pushWorldVehiclePeelEntry(byLiquid, l.liquid, entry);
    }
  }
};

const getWorldVehiclePeelIndex = (index: StaticReachabilityIndex, world: WorldSources): WorldVehiclePeelIndex => {
  const cached = worldVehiclePeelIndexCache.get(world);
  if (cached) {
    return cached;
  }
  const byItem = new Map<string, WorldVehiclePeelEntry[]>();
  const byLiquid = new Map<string, WorldVehiclePeelEntry[]>();
  for (let vIdx = 0; vIdx < world.vehicles.length; vIdx += 1) {
    indexSingleVehiclePeels({ index, vIdx, veh: world.vehicles[vIdx]!, byItem, byLiquid });
  }
  const built: WorldVehiclePeelIndex = { byItem, byLiquid };
  worldVehiclePeelIndexCache.set(world, built);
  return built;
};

const addVehiclePeelOpsForItem = (b: ConeBuilder, targetItem: string): void => {
  for (const entry of getWorldVehiclePeelIndex(b.index, b.world).byItem.get(targetItem) ?? []) {
    addVehicleFitAndBlockers(b, entry.vIdx, entry.plan, entry.fitId);
  }
};

const addWorldRecoveryOpsForItem = (b: ConeBuilder, targetItem: string): void => {
  addHousingSlotOpsForItem(b, targetItem);
  addBoardingTakeApartOpsForItem(b, targetItem);
  addVehiclePeelOpsForItem(b, targetItem);
};

const expandConeLiquidEmbeddedDonor = (b: ConeBuilder, liquid: string, donorItem: string): void => {
  const { index, state, cone } = b;
  cone.embeddedDonorItems.add(donorItem);
  b.queueKey(`${ITEM_PFX}${donorItem}`);
  const def = index.registry.items.get(donorItem);
  if (def?.vessel !== undefined) {
    registerVesselEmptyingOpsForItem(b, donorItem);
  }
  if (def?.disassembly?.liquidRecovery) {
    b.registerQualities(def.disassembly.qualities, false);
    if (def.disassembly.liquidRecovery.toolModifier) {
      b.registerQualities({ [def.disassembly.liquidRecovery.toolModifier.quality]: 1 }, false);
    }
  }
  if (def?.salvageLiquidRecovery?.toolModifier) {
    b.registerQualities({ [def.salvageLiquidRecovery.toolModifier.quality]: 1 }, false);
  }
  for (const v of [...(index.fillableVesselsByLiquid.get(liquid) ?? []), ...index.anyFillableVessels]) {
    if (!state.items.has(v)) {
      continue;
    }
    cone.coneItems.add(v);
    if (!hasRootItemStock(b, v)) {
      b.queueKey(`${ITEM_PFX}${v}`);
    }
    if (index.registry.items.get(v)?.vessel?.pour === undefined) {
      registerSealedReceiverEmptyingOps(b, v);
    }
  }
};

const tankFittingMatchesLiquidCone = (
  index: StaticReachabilityIndex,
  fit: VehicleFittingPlan,
  liquid: string,
  includeEmptyReceivers: boolean,
): boolean => {
  if (!tankHasAnyMountedFiller(fit)) {
    return false;
  }
  if (fit.liquid && fit.liquid.volumeMicrolitres > 0 && fit.liquid.liquid === liquid) {
    return true;
  }
  if (!includeEmptyReceivers) {
    return false;
  }
  const partVessel = index.registry.items.get(fit.part)?.vessel;
  return Boolean(
    partVessel &&
      partVessel.capacityMicrolitres > 0 &&
      (partVessel.accepts === 'any' || partVessel.accepts.includes(liquid)),
  );
};

const registerTankCoverPeels = (
  b: ConeBuilder,
  vIdx: number,
  plan: readonly VehicleFittingPlan[],
  fit: VehicleFittingPlan,
): void => {
  if (fit.shutCoverId !== undefined) {
    addVehicleFitAndBlockers(b, vIdx, plan, fit.shutCoverId);
  }
  for (const owner of fit.fillerOwners ?? []) {
    if (owner.shutCoverId !== undefined) {
      addVehicleFitAndBlockers(b, vIdx, plan, owner.shutCoverId);
    }
  }
};

const registerVehicleTankOccupantDrain = (b: ConeBuilder, occupantLiq: string): void => {
  if (b.tankDrainRegisteredLiquids.has(occupantLiq)) {
    return;
  }
  b.tankDrainRegisteredLiquids.add(occupantLiq);
  b.cone.coneLiquids.add(occupantLiq);
  registerPourableVesselReceptaclesForLiquid(b, occupantLiq);
  registerDrainRecipesForLiquid(b, occupantLiq);
  registerCompetingPourableLiquidsForTankAccess(b, occupantLiq);
};

const registerVehicleTankOutcomesForLiquid = (
  b: ConeBuilder,
  liquid: string,
  includeEmptyReceivers = false,
): boolean => {
  if (includeEmptyReceivers) {
    b.tankDrainRegisteredLiquids.add(liquid);
  }
  let matchedAny = false;
  const occupantLiquids: string[] = [];
  for (let vIdx = 0; vIdx < b.world.vehicles.length; vIdx += 1) {
    const veh = b.world.vehicles[vIdx]!;
    const plan = cachedVehicleFittingPlan(b.index, veh);
    let vehMatched = false;
    for (const fit of plan) {
      if (!tankFittingMatchesLiquidCone(b.index, fit, liquid, includeEmptyReceivers)) {
        continue;
      }
      vehMatched = true;
      matchedAny = true;
      registerTankCoverPeels(b, vIdx, plan, fit);
      if (
        includeEmptyReceivers &&
        fit.liquid &&
        fit.liquid.volumeMicrolitres > EPSILON &&
        fit.liquid.liquid !== liquid
      ) {
        occupantLiquids.push(fit.liquid.liquid);
      }
    }
    if (vehMatched) {
      b.cone.coneVehicleOutcomes.add(vIdx);
      b.cone.coneVehicleSpecs.add(veh.specKey);
    }
  }
  for (const occupantLiq of occupantLiquids) {
    registerVehicleTankOccupantDrain(b, occupantLiq);
  }
  return matchedAny;
};

const collectCompetingPourableLiquidsForVessel = (
  b: ConeBuilder,
  v: string,
  liquid: string,
  competing: Set<string>,
): void => {
  const { index, world } = b;
  const vessel = index.registry.items.get(v)?.vessel;
  if (vessel?.pour === undefined) {
    return;
  }
  for (const [otherLiq, vol] of world.pourableLiquidVolumeMicrolitres) {
    if (otherLiq !== liquid && vol > EPSILON && (vessel.accepts === 'any' || vessel.accepts.includes(otherLiq))) {
      competing.add(otherLiq);
    }
  }
  for (const entry of world.replenishingFilledPourableVessels.get(v) ?? []) {
    if (entry.liquid !== liquid && entry.volumeMicrolitres > EPSILON) {
      competing.add(entry.liquid);
    }
  }
};

const registerCompetingPourableLiquidsForTankAccess = (b: ConeBuilder, liquid: string): void => {
  const { index, state, cone } = b;
  const competing = new Set<string>();
  for (const v of reachableVesselsForLiquid(index, state, liquid)) {
    collectCompetingPourableLiquidsForVessel(b, v, liquid, competing);
  }
  for (const otherLiq of competing) {
    cone.coneLiquids.add(otherLiq);
    registerPourableVesselReceptaclesForLiquid(b, otherLiq);
    registerDrainRecipesForLiquid(b, otherLiq);
  }
};

const expandConeLiquid = (b: ConeBuilder, liquid: string): void => {
  const { index, world, state } = b;
  const hasVehicleTankSource = registerVehicleTankOutcomesForLiquid(b, liquid, false);
  for (const v of reachableVesselsForLiquid(index, state, liquid)) {
    registerToolRepairIfBreakable(b, v);
    b.queueKey(`${ITEM_PFX}${v}`);
  }
  if (hasVehicleTankSource) {
    registerCompetingPourableLiquidsForTankAccess(b, liquid);
  }
  for (const [vesselId, entries] of world.brokenFilledVessels) {
    if (state.items.has(vesselId) && entries.some((e) => e.liquid === liquid)) {
      registerToolRepairIfBreakable(b, vesselId);
      b.queueKey(`${ITEM_PFX}${vesselId}`);
    }
  }
  let hasEmbeddedDonor = false;
  for (const [donorItem, donors] of world.embeddedCraftedDonors) {
    if (state.items.has(donorItem) && donors.some((d) => d.liquids.some((l) => l.liquid === liquid))) {
      expandConeLiquidEmbeddedDonor(b, liquid, donorItem);
      hasEmbeddedDonor = true;
    }
  }
  if (hasEmbeddedDonor && !hasVehicleTankSource) {
    registerCompetingPourableLiquidsForTankAccess(b, liquid);
  }
  for (const entry of getWorldVehiclePeelIndex(index, world).byLiquid.get(liquid) ?? []) {
    addVehicleFitAndBlockers(b, entry.vIdx, entry.plan, entry.fitId);
  }
};

const collectSingleBlockerTakeApartOutputs = (
  b: ConeBuilder,
  work: NonNullable<NonNullable<FurnitureDef['takeApart']>['yield']>,
  outputs: ResourceAmount[],
): boolean => {
  const { index, state } = b;
  const skillLevel = claimed(index.registry.skills, work.skill)
    ? (state.skills.get(work.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const maxToolLevels: Record<string, number> = {};
  let hasMod = false;
  for (const y of work.yields) {
    if (y.toolModifier) {
      maxToolLevels[y.toolModifier.quality] = MAX_TOOL_QUALITY_LEVEL;
      hasMod = true;
    }
  }
  for (const row of pieceDisassemblyOutputs(work, skillLevel, maxToolLevels)) {
    if (row.count > 0) {
      outputs.push({ key: `${ITEM_PFX}${row.item}`, amount: row.count });
    }
  }
  return hasMod;
};

const registerBlockerAboveDependencies = (
  b: ConeBuilder,
  blocker: WorldSources['conditionalBlockers'][number],
): void => {
  if (blocker.aboveBlockers.length === 0) {
    return;
  }
  for (let condIdx = 0; condIdx < b.world.conditionallyRemovableFurniture.length; condIdx += 1) {
    const c = b.world.conditionallyRemovableFurniture[condIdx]!;
    if (c.furniture === blocker.furniture) {
      registerConditionalFurnitureInCone(b, condIdx);
    }
  }
  for (const aboveIdx of blocker.aboveBlockers) {
    registerBlockerInCone(b, aboveIdx);
  }
};

const registerBlockerInCone = (b: ConeBuilder, blockerIdx: number): boolean => {
  const blocker = b.world.conditionalBlockers[blockerIdx];
  if (!blocker) {
    return false;
  }
  if (b.cone.coneBlockerIndices.has(blockerIdx)) {
    return true;
  }
  const work = b.index.registry.furniture.get(blocker.furniture)?.takeApart?.yield;
  if (!work) {
    return false;
  }
  b.cone.coneBlockerIndices.add(blockerIdx);
  b.cone.coneFurniture.add(blocker.furniture);
  if (blocker.lockId !== undefined) {
    const keyed = `${blocker.furniture}\0${blocker.lockId}`;
    if (
      b.cone.coneDoorLocks.has(blocker.lockId) ||
      b.cone.coneLockedDoorFurniture.has(blocker.furniture) ||
      b.cone.coneLockedKeyedDoors.has(keyed) ||
      b.cone.coneUnlockedKeyedDoors.has(keyed)
    ) {
      b.cone.coneLockedKeyedDoors.add(keyed);
      b.cone.coneUnlockedKeyedDoors.add(keyed);
    }
  }
  for (const tag of blocker.exclusiveChoices ?? []) {
    b.cone.trackedChoiceGroups.add(tag.group);
  }
  b.registerQualities(work.qualities, false);
  for (const y of work.yields) {
    if (y.toolModifier) {
      b.registerQualities({ [y.toolModifier.quality]: 1 }, false);
    }
  }
  const outputs: ResourceAmount[] = [];
  const hasMod = collectSingleBlockerTakeApartOutputs(b, work, outputs);
  const opId = `rblk:${blockerIdx}`;
  if (!b.seenOpIds.has(opId)) {
    b.seenOpIds.add(opId);
    b.cone.ops.push({
      id: opId,
      kind: { tag: 'removeBlocker', blockerIdx, blocker, work },
      inputs: [{ key: `${FURN_REM_PFX}${blocker.furniture}`, amount: 1 }],
      outputs: addMergedAmounts(outputs),
      qualities: work.qualities,
      workstation: undefined,
      dynamicToolModifiers: hasMod,
    });
  }
  registerBlockerAboveDependencies(b, blocker);
  return true;
};

const registerConditionalFurnitureInCone = (b: ConeBuilder, condIdx: number): void => {
  if (b.cone.coneConditionalIndices.has(condIdx)) {
    return;
  }
  const cond = b.world.conditionallyRemovableFurniture[condIdx];
  if (!cond || cond.blockerIds.length === 0) {
    return;
  }
  b.cone.coneConditionalIndices.add(condIdx);
  b.cone.coneFurniture.add(cond.furniture);
  for (const tag of cond.exclusiveChoices ?? []) {
    b.cone.trackedChoiceGroups.add(tag.group);
  }
  for (const bIdx of cond.blockerIds) {
    registerBlockerInCone(b, bIdx);
  }
};

const expandConeFurniture = (b: ConeBuilder, furnId: string): void => {
  const { index, world, state } = b;
  if (state.craftableEntities.has(furnId)) {
    for (const recipeId of state.executableRecipes) {
      const recipe = index.registry.recipes.get(recipeId);
      if (recipe && 'entity' in recipe.result && recipe.result.entity === furnId) {
        addRecipeOpsToCone(b, recipeId);
      }
    }
  }
  for (let condIdx = 0; condIdx < world.conditionallyRemovableFurniture.length; condIdx += 1) {
    const cond = world.conditionallyRemovableFurniture[condIdx]!;
    if (cond.furniture === furnId) {
      registerConditionalFurnitureInCone(b, condIdx);
    }
  }
};

const expandConeBlock = (b: ConeBuilder, blockId: string): void => {
  for (const recipeId of b.state.executableRecipes) {
    const recipe = b.index.registry.recipes.get(recipeId);
    if (recipe && 'block' in recipe.result && recipe.result.block === blockId) {
      addRecipeOpsToCone(b, recipeId);
    }
  }
};

interface ConeBlowTargetSpec {
  readonly b: ConeBuilder;
  readonly resistance: Readonly<Record<string, number>>;
  readonly minimumStrength: number;
  readonly durability: number;
  readonly repairFloor: number;
}

const addActorConeBlowSources = (spec: ConeBlowTargetSpec): void => {
  const { b, resistance, minimumStrength, durability, repairFloor } = spec;
  const { registry } = b.index;
  for (const actorId of b.world.actorTypes) {
    const actor = readActorSummary(b.index, actorId);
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
      b.cone.coneActorDamageIds.add(actorId);
    }
  }
};

const addMeleeConeBlowSources = (spec: ConeBlowTargetSpec): void => {
  const { b, resistance, minimumStrength, durability, repairFloor } = spec;
  const { index, world, state, cone } = b;
  for (const entry of index.meleeBlowItems) {
    if (!state.items.has(entry.item)) {
      continue;
    }
    if (
      !bestValidBlowDamage({
        blow: { strength: entry.impulse, kind: entry.damageKind as DamageKind },
        maxChargeMultiplier: entry.maxChargeMultiplier,
        resistance,
        minimumStrength,
        durability,
        repairFloor,
      })
    ) {
      continue;
    }
    cone.coneItems.add(entry.item);
    cone.coneRepairBlowItems.add(entry.item);
    if ((world.directFiniteItemCaps.get(entry.item) ?? 0) < 1) {
      b.queueKey(`${ITEM_PFX}${entry.item}`);
    }
  }
};

const addCutToolConeBlowSources = (spec: ConeBlowTargetSpec): void => {
  const { b, resistance, minimumStrength, durability, repairFloor } = spec;
  const { index, world, state, cone } = b;
  for (const entry of index.cutToolBlowItems) {
    if (!state.items.has(entry.item)) {
      continue;
    }
    if (
      !bestValidBlowDamage({
        blow: { strength: entry.strength, kind: entry.damageKind as DamageKind },
        maxChargeMultiplier: 1,
        resistance,
        minimumStrength,
        durability,
        repairFloor,
      })
    ) {
      continue;
    }
    cone.coneItems.add(entry.item);
    cone.coneRepairBlowItems.add(entry.item);
    if ((world.directFiniteItemCaps.get(entry.item) ?? 0) < 1) {
      b.queueKey(`${ITEM_PFX}${entry.item}`);
    }
    for (const cId of index.registry.items.get(entry.item)?.consumableSlot?.accepts ?? []) {
      if (state.items.has(cId)) {
        cone.coneConsumables.add(cId);
        b.queueKey(`${ITEM_PFX}${cId}`);
      }
    }
  }
};

const hasDirectOrReplenishingBlowActor = (b: ConeBuilder): boolean => {
  for (const actorId of b.cone.coneActorDamageIds) {
    if (b.world.replenishingActors.has(actorId) || (b.world.directActorDamageCounts.get(actorId) ?? 0) >= 1) {
      return true;
    }
  }
  return false;
};

const addConeBlowSources = (spec: ConeBlowTargetSpec, includeCut: boolean): void => {
  addActorConeBlowSources(spec);
  if (hasDirectOrReplenishingBlowActor(spec.b)) {
    return;
  }
  addMeleeConeBlowSources(spec);
  if (includeCut) {
    addCutToolConeBlowSources(spec);
  }
};

const expandRepairAttachmentWearSources = (b: ConeBuilder, itemId: string): void => {
  const { index, state } = b;
  for (const gun of index.firearmsAcceptingAttachment.get(itemId) ?? []) {
    if (!state.items.has(gun)) {
      continue;
    }
    b.queueKey(`${ITEM_PFX}${gun}`);
    const cal = index.firearmCalibre.get(gun);
    if (cal === undefined) {
      continue;
    }
    for (const ammo of index.ammoByCalibre.get(cal) ?? []) {
      if (state.items.has(ammo)) {
        b.queueKey(`${ITEM_PFX}${ammo}`);
      }
    }
  }
};

const expandRepairWearableActorSources = (b: ConeBuilder, def: ItemDef, ceiling: number): void => {
  for (const actorId of b.world.actorTypes) {
    const actor = readActorSummary(b.index, actorId);
    if (actor && wearableConditionAfterActor({ index: b.index, actor, def, ceiling }) !== undefined) {
      b.cone.coneActorDamageIds.add(actorId);
    }
  }
};

const expandRepairItemTargetIntoCone = (b: ConeBuilder, itemId: string, ceiling: number): void => {
  b.cone.coneDamagedItems.add(itemId);
  b.queueKey(`${ITEM_PFX}${itemId}`);
  const def = b.index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  const wearPerShot = def.firearmAttachmentEffects?.wearPerShot ?? 0;
  if (conditionStepWearValid(wearPerShot, ceiling)) {
    expandRepairAttachmentWearSources(b, itemId);
  }
  if ((def.wearable?.wearPerDamage ?? 0) > 0) {
    expandRepairWearableActorSources(b, def, ceiling);
  }
};

const expandRepairTargetIntoCone = (b: ConeBuilder, recipe: RecipeDef): void => {
  const { registry } = b.index;
  const { repair } = recipe;
  if (!repair) {
    return;
  }
  const ceiling = safeRepairCeiling(b.index, recipe);
  if (repair.entity !== undefined) {
    b.cone.coneDamagedFurniture.add(repair.entity);
    b.queueKey(`${FURN_REM_PFX}${repair.entity}`);
    const def = registry.furniture.get(repair.entity);
    const mat = def ? registry.furnitureMaterials.get(def.material) : undefined;
    if (def && mat && def.breach.durability > 0) {
      addConeBlowSources(
        {
          b,
          resistance: mat.resistance,
          minimumStrength: def.breach.minimumStrength,
          durability: def.breach.durability,
          repairFloor: damageAtCondition(ceiling, def.breach.durability),
        },
        false,
      );
    }
  } else if (repair.block !== undefined) {
    b.cone.coneDamagedBlocks.add(repair.block);
    b.queueKey(`${BLOCK_PFX}${repair.block}`);
    const blk = registry.blocks[registry.blockIds.get(repair.block) ?? -1];
    const mat = blk?.solid ? registry.blockMaterials.get(blk.material) : undefined;
    if (mat?.breakable && mat.durability > 0) {
      addConeBlowSources(
        {
          b,
          resistance: mat.resistance,
          minimumStrength: mat.minimumStrength,
          durability: mat.durability,
          repairFloor: damageAtCondition(ceiling, mat.durability),
        },
        true,
      );
    }
  } else if ('item' in recipe.result) {
    expandRepairItemTargetIntoCone(b, recipe.result.item, ceiling);
  }
};

const filledVesselLiquidOutputsForOp = (
  index: StaticReachabilityIndex,
  cone: ConeData,
  outputs: readonly ResourceAmount[],
): ResourceAmount[] => {
  const extras: ResourceAmount[] = [];
  for (const out of outputs) {
    if (!out.key.startsWith(ITEM_PFX)) {
      continue;
    }
    const itemId = out.key.slice(ITEM_PFX.length);
    const vessel = index.registry.items.get(itemId)?.vessel;
    if (
      vessel?.initialContents.kind === 'filled' &&
      vessel.initialContents.volumeMicrolitres > 0 &&
      cone.coneLiquids.has(vessel.initialContents.liquid)
    ) {
      extras.push({
        key: `${LIQ_PFX}${vessel.initialContents.liquid}`,
        amount: scaleAmount(vessel.initialContents.volumeMicrolitres, out.amount, MAX_LIQUID_MICROLITRES),
      });
    }
  }
  return extras;
};

const attachFilledVesselLiquidOutputs = (index: StaticReachabilityIndex, cone: ConeData): void => {
  if (cone.coneLiquids.size === 0) {
    return;
  }
  for (let i = 0; i < cone.ops.length; i += 1) {
    const op = cone.ops[i]!;
    if (op.kind.tag === 'vehiclePeel') {
      continue;
    }
    const extras = filledVesselLiquidOutputsForOp(index, cone, op.outputs);
    if (extras.length > 0) {
      cone.ops[i] = { ...op, outputs: addMergedAmounts([...op.outputs, ...extras]) };
    }
  }
};

const expandConeItemKey = (b: ConeBuilder, itemId: string): void => {
  for (const rId of b.index.recipesByResultItem.get(itemId) ?? []) {
    addRecipeOpsToCone(b, rId);
  }
  addItemDeriverOps(b, itemId);
  addFurnitureYieldOps(b, itemId);
  addWorldRecoveryOpsForItem(b, itemId);
  addSpentCaseOpsForItem(b, itemId);
};

const trackConditionalFurnitureChoices = (b: ConeBuilder): void => {
  for (const cond of b.world.conditionallyRemovableFurniture) {
    if (!b.cone.coneFurniture.has(cond.furniture)) {
      continue;
    }
    for (const tag of cond.exclusiveChoices ?? []) {
      b.cone.trackedChoiceGroups.add(tag.group);
    }
  }
};

const drainConeBuilder = (b: ConeBuilder): void => {
  while (b.queue.length > 0) {
    const key = b.queue.pop()!;
    if (key.startsWith(ITEM_PFX)) {
      expandConeItemKey(b, key.slice(ITEM_PFX.length));
    } else if (key.startsWith(FURN_REM_PFX)) {
      expandConeFurniture(b, key.slice(FURN_REM_PFX.length));
    } else if (key.startsWith(LIQ_PFX)) {
      expandConeLiquid(b, key.slice(LIQ_PFX.length));
    } else if (key.startsWith(BLOCK_PFX)) {
      expandConeBlock(b, key.slice(BLOCK_PFX.length));
    }
  }
  attachFilledVesselLiquidOutputs(b.index, b.cone);
  trackConditionalFurnitureChoices(b);
};

// ---- Exclusive choice group & loot budget projection ----

interface WorldExclusiveReverseIndex {
  readonly budgetOrder: Map<string, number>;
  readonly budgetsByItem: Map<string, string[]>;
  readonly budgetsByLiquid: Map<string, string[]>;
  readonly budgetsByDamagedItem: Map<string, string[]>;
  readonly budgetsByActor: Map<string, string[]>;
  readonly budgetsByEmbeddedDonorItem: Map<string, string[]>;
  readonly budgetsByEmbeddedDonorLiquid: Map<string, string[]>;
  readonly budgetParents: Map<string, string[]>;
  readonly groupOrder: Map<string, number>;
  readonly groupsByItem: Map<string, string[]>;
  readonly groupsByLiquid: Map<string, string[]>;
  readonly groupsByFurniture: Map<string, string[]>;
  readonly groupsByBoarding: Map<string, string[]>;
  readonly groupsByDoorLock: Map<string, string[]>;
  readonly groupsByLockedDoorFurniture: Map<string, string[]>;
  readonly groupsByLockedKeyedDoor: Map<string, string[]>;
  readonly groupsByUnlockedKeyedDoor: Map<string, string[]>;
  readonly groupsByBlock: Map<string, string[]>;
  readonly groupsByVehicleSpec: Map<string, string[]>;
  readonly groupsByActor: Map<string, string[]>;
  readonly groupsByDamagedItem: Map<string, string[]>;
  readonly groupsByDamagedFurniture: Map<string, string[]>;
  readonly groupsByEmbeddedDonorItem: Map<string, string[]>;
  readonly groupsByEmbeddedDonorLiquid: Map<string, string[]>;
  readonly groupsByBudget: Map<string, string[]>;
  readonly groupParents: Map<string, string[]>;
  readonly childParentOf: Map<string, { readonly groupId: string; readonly variantIdx: number }>;
  readonly childParentMulti: Set<string>;
}

const pushUniqueTail = (map: Map<string, string[]>, key: string, value: string): void => {
  const list = map.get(key);
  if (!list) {
    map.set(key, [value]);
    return;
  }
  if (list.at(-1) !== value) {
    list.push(value);
  }
};

const indexEmbeddedDonorsIntoReverse = (
  byItem: Map<string, string[]>,
  byLiquid: Map<string, string[]>,
  donors:
    | readonly {
        readonly item: string;
        readonly donor: { readonly count: number; readonly liquids: readonly { readonly liquid: string }[] };
      }[]
    | undefined,
  ownerId: string,
): void => {
  for (const e of donors ?? []) {
    if (e.donor.count <= 0) {
      continue;
    }
    pushUniqueTail(byItem, e.item, ownerId);
    for (const l of e.donor.liquids) {
      pushUniqueTail(byLiquid, l.liquid, ownerId);
    }
  }
};

const indexBudgetOptionLiquidsIntoReverse = (
  idx: WorldExclusiveReverseIndex,
  bId: string,
  opt: LootRollOption,
): void => {
  for (const l of opt.liquids) {
    if (l.volumeMicrolitres > 0) {
      pushUniqueTail(idx.budgetsByLiquid, l.liquid, bId);
    }
  }
  for (const bfv of opt.brokenFilledVessels ?? []) {
    if (bfv.count > 0 && bfv.volumeMicrolitres > 0) {
      pushUniqueTail(idx.budgetsByLiquid, bfv.liquid, bId);
    }
  }
};

const indexBudgetOptionIntoReverse = (idx: WorldExclusiveReverseIndex, bId: string, opt: LootRollOption): void => {
  for (const e of opt.items) {
    if (e.count > 0) {
      pushUniqueTail(idx.budgetsByItem, e.item, bId);
    }
  }
  indexBudgetOptionLiquidsIntoReverse(idx, bId, opt);
  for (const d of opt.damagedItems) {
    if (d.count > 0) {
      pushUniqueTail(idx.budgetsByDamagedItem, d.item, bId);
    }
  }
  for (const a of opt.actorTypes ?? []) {
    pushUniqueTail(idx.budgetsByActor, a, bId);
  }
  indexEmbeddedDonorsIntoReverse(
    idx.budgetsByEmbeddedDonorItem,
    idx.budgetsByEmbeddedDonorLiquid,
    opt.embeddedDonors,
    bId,
  );
  for (const s of opt.subRolls) {
    if (s.count > 0) {
      pushUniqueTail(idx.budgetParents, s.budgetId, bId);
    }
  }
};

const indexVariantLocksIntoReverse = (idx: WorldExclusiveReverseIndex, gId: string, v: PlacementVariantDelta): void => {
  for (const lockId of v.doorLocks) {
    pushUniqueTail(idx.groupsByDoorLock, lockId, gId);
  }
  for (const furnId of v.lockedDoorFurniture) {
    pushUniqueTail(idx.groupsByLockedDoorFurniture, furnId, gId);
  }
  for (const lkDoor of v.lockedKeyedDoors ?? []) {
    pushUniqueTail(idx.groupsByLockedKeyedDoor, lkDoor, gId);
  }
  for (const ukDoor of v.unlockedKeyedDoors) {
    pushUniqueTail(idx.groupsByUnlockedKeyedDoor, ukDoor, gId);
  }
};

const indexVariantFurnitureIntoReverse = (
  idx: WorldExclusiveReverseIndex,
  gId: string,
  v: PlacementVariantDelta,
  directPlacedBlocks: ReadonlySet<string>,
): void => {
  for (const f of v.removableFurniture) {
    if (f.count > 0) {
      pushUniqueTail(idx.groupsByFurniture, f.furniture, gId);
    }
  }
  for (const f of v.fixedFurniture) {
    if (f.count > 0) {
      pushUniqueTail(idx.groupsByFurniture, f.furniture, gId);
    }
  }
  for (const b of v.boardings) {
    if (b.count > 0) {
      pushUniqueTail(idx.groupsByBoarding, b.boarding, gId);
    }
  }
  indexVariantLocksIntoReverse(idx, gId, v);
  for (const bl of v.blocks) {
    if (!directPlacedBlocks.has(bl)) {
      pushUniqueTail(idx.groupsByBlock, bl, gId);
    }
  }
  for (const veh of v.vehicles) {
    if (veh.count > 0) {
      pushUniqueTail(idx.groupsByVehicleSpec, veh.specKey, gId);
    }
  }
};

const indexVariantPrimaryIntoReverse = (
  idx: WorldExclusiveReverseIndex,
  gId: string,
  v: PlacementVariantDelta,
  directPlacedBlocks: ReadonlySet<string>,
): void => {
  for (const e of v.items) {
    if (e.count > 0) {
      pushUniqueTail(idx.groupsByItem, e.item, gId);
    }
  }
  for (const l of v.liquids) {
    if (l.volumeMicrolitres > 0) {
      pushUniqueTail(idx.groupsByLiquid, l.liquid, gId);
    }
  }
  for (const bfv of v.brokenFilledVessels ?? []) {
    if (bfv.count > 0 && bfv.volumeMicrolitres > 0) {
      pushUniqueTail(idx.groupsByLiquid, bfv.liquid, gId);
    }
  }
  indexVariantFurnitureIntoReverse(idx, gId, v, directPlacedBlocks);
};

const indexVariantSecondaryIntoReverse = (
  idx: WorldExclusiveReverseIndex,
  gId: string,
  v: PlacementVariantDelta,
): void => {
  for (const a of v.actorTypes) {
    if (a.count > 0) {
      pushUniqueTail(idx.groupsByActor, a.actor, gId);
    }
  }
  for (const d of v.damagedItems) {
    if (d.count > 0) {
      pushUniqueTail(idx.groupsByDamagedItem, d.item, gId);
    }
  }
  for (const d of v.damagedFurniture) {
    if (d.count > 0) {
      pushUniqueTail(idx.groupsByDamagedFurniture, d.furniture, gId);
    }
  }
  indexEmbeddedDonorsIntoReverse(idx.groupsByEmbeddedDonorItem, idx.groupsByEmbeddedDonorLiquid, v.embeddedDonors, gId);
  for (const r of v.lootRolls) {
    if (r.rolls > 0) {
      pushUniqueTail(idx.groupsByBudget, r.budgetId, gId);
    }
  }
  for (const c of v.childGroups) {
    pushUniqueTail(idx.groupParents, c, gId);
  }
};

const buildWorldExclusiveReverseIndex = (world: WorldSources): WorldExclusiveReverseIndex => {
  const idx: WorldExclusiveReverseIndex = {
    budgetOrder: new Map(),
    budgetsByItem: new Map(),
    budgetsByLiquid: new Map(),
    budgetsByDamagedItem: new Map(),
    budgetsByActor: new Map(),
    budgetsByEmbeddedDonorItem: new Map(),
    budgetsByEmbeddedDonorLiquid: new Map(),
    budgetParents: new Map(),
    groupOrder: new Map(),
    groupsByItem: new Map(),
    groupsByLiquid: new Map(),
    groupsByFurniture: new Map(),
    groupsByBoarding: new Map(),
    groupsByDoorLock: new Map(),
    groupsByLockedDoorFurniture: new Map(),
    groupsByLockedKeyedDoor: new Map(),
    groupsByUnlockedKeyedDoor: new Map(),
    groupsByBlock: new Map(),
    groupsByVehicleSpec: new Map(),
    groupsByActor: new Map(),
    groupsByDamagedItem: new Map(),
    groupsByDamagedFurniture: new Map(),
    groupsByEmbeddedDonorItem: new Map(),
    groupsByEmbeddedDonorLiquid: new Map(),
    groupsByBudget: new Map(),
    groupParents: new Map(),
    childParentOf: new Map(),
    childParentMulti: new Set(),
  };
  let bOrd = 0;
  for (const [bId, budget] of world.lootRollBudgets) {
    idx.budgetOrder.set(bId, bOrd);
    bOrd += 1;
    for (const opt of budget.options) {
      indexBudgetOptionIntoReverse(idx, bId, opt);
    }
  }
  let gOrd = 0;
  for (const [gId, group] of world.placementChoiceGroups) {
    idx.groupOrder.set(gId, gOrd);
    gOrd += 1;
    for (let vIdx = 0; vIdx < group.variants.length; vIdx += 1) {
      const v = group.variants[vIdx]!;
      indexVariantPrimaryIntoReverse(idx, gId, v, world.directPlacedBlocks);
      indexVariantSecondaryIntoReverse(idx, gId, v);
      for (const childId of v.childGroups) {
        const prev = idx.childParentOf.get(childId);
        if (prev !== undefined && (prev.groupId !== gId || prev.variantIdx !== vIdx)) {
          idx.childParentMulti.add(childId);
        }
        idx.childParentOf.set(childId, { groupId: gId, variantIdx: vIdx });
      }
    }
  }
  return idx;
};

// `WorldSources` is constructed immutably once per reachability check, so its reverse index is safe to memoize per instance.
const worldExclusiveReverseCache = new WeakMap<WorldSources, WorldExclusiveReverseIndex>();

const getWorldExclusiveReverseIndex = (world: WorldSources): WorldExclusiveReverseIndex => {
  let idx = worldExclusiveReverseCache.get(world);
  if (!idx) {
    idx = buildWorldExclusiveReverseIndex(world);
    worldExclusiveReverseCache.set(world, idx);
  }
  return idx;
};

const buildSkipReplenishingResources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ConstructiveClosureView,
): SkipReplenishingResources => {
  const replPourable = state.replenishingPourableLiquids ?? state.replenishingLiquids;
  const items = new Set<string>();
  for (const id of state.replenishingPristineItems) {
    const def = index.registry.items.get(id);
    if (def?.consumable !== undefined && !state.replenishingFactoryFullCells.has(id)) {
      continue;
    }
    if (def?.vessel !== undefined) {
      const replEmpty =
        state.replenishingServiceableEmptyVessels === undefined
          ? def.vessel.initialContents.kind !== 'filled'
          : state.replenishingServiceableEmptyVessels.has(id);
      if (!replEmpty) {
        continue;
      }
    }
    items.add(id);
  }
  return {
    items,
    liquids: replPourable,
    actors: world.replenishingActors,
  };
};

interface SkipReplenishingResources {
  readonly items: ReadonlySet<string>;
  readonly liquids: ReadonlySet<string>;
  readonly actors: ReadonlySet<string>;
}

const seedReverseIds = (params: {
  readonly keys: Iterable<string>;
  readonly map: ReadonlyMap<string, readonly string[]>;
  readonly seen: Set<string>;
  readonly queue: string[];
  readonly skip?: ReadonlySet<string> | undefined;
}): void => {
  const { keys, map, seen, queue, skip } = params;
  for (const k of keys) {
    if (skip?.has(k)) {
      continue;
    }
    const ids = map.get(k);
    if (!ids) {
      continue;
    }
    for (const id of ids) {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
  }
};

const closeReverseParents = (
  parents: ReadonlyMap<string, readonly string[]>,
  seen: Set<string>,
  queue: string[],
): void => {
  while (queue.length > 0) {
    const id = queue.pop()!;
    const pIds = parents.get(id);
    if (!pIds) {
      continue;
    }
    for (const pId of pIds) {
      if (!seen.has(pId)) {
        seen.add(pId);
        queue.push(pId);
      }
    }
  }
};

const joinFilteredSorted = <T>(
  arr: readonly T[] | undefined,
  match: (x: T) => boolean,
  format: (x: T) => string,
  sep = ',',
): string => {
  if (!arr || arr.length === 0) {
    return '';
  }
  let first: string | undefined;
  let out: string[] | undefined;
  for (const item of arr) {
    if (!match(item)) {
      continue;
    }
    const formatted = format(item);
    if (first === undefined) {
      first = formatted;
    } else {
      out ??= [first];
      out.push(formatted);
    }
  }
  if (out) {
    out.sort(compareCodeUnits);
    return out.join(sep);
  }
  return first ?? '';
};

const formatEmbeddedDonor = (e: {
  readonly item: string;
  readonly donor: {
    readonly count: number;
    readonly burnShare: number;
    readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
    readonly vesselFill?: EmbeddedDonorVesselFill | undefined;
  };
}): string =>
  `${e.item}:${e.donor.count}@${formatCondNum(e.donor.burnShare)}${formatDonorVesselFill(e.donor.vesselFill)}[${e.donor.liquids.map((l) => `${l.liquid}=${l.volumeMicrolitres}`).join(',')}]`;

const formatProjectedOptionItem = (
  e: {
    readonly item: string;
    readonly count: number;
    readonly chargeShare?: number | undefined;
    readonly energyMicrojoules?: number | undefined;
    readonly rawCharge?: boolean | undefined;
    readonly condition?: number | undefined;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
  },
  includeCondition: boolean,
): string => {
  const energy = e.energyMicrojoules === undefined ? '' : `#${e.energyMicrojoules}`;
  const raw = e.rawCharge ? '~r' : '';
  let cond = '';
  if (includeCondition) {
    const lo = e.condition ?? 1;
    const hi = e.maxCondition ?? lo;
    const inc = e.maxInclusive !== false;
    if (!(lo >= 1 && hi >= 1 && inc)) {
      const close = inc ? ']' : ')';
      const sup = formatConditionSupportTag(e.conditionSupport);
      cond =
        lo === hi ? `[${formatCondNum(lo)}${close}${sup}` : `[${formatCondNum(lo)}..${formatCondNum(hi)}${close}${sup}`;
    }
  }
  return `${e.item}:${e.count}@${formatCondNum(e.chargeShare ?? 1)}${energy}${raw}${cond}`;
};

const projectedOptionKey = (
  opt: LootRollOption,
  cone: ConeData,
  relevantBudgetIds: ReadonlySet<string>,
  skip?: SkipReplenishingResources,
): string => {
  const items =
    cone.coneItems.size > 0 || cone.coneConsumables.size > 0
      ? joinFilteredSorted(
          opt.items,
          (e) =>
            e.count > 0 &&
            !(skip?.items.has(e.item) ?? false) &&
            (cone.coneItems.has(e.item) || cone.coneConsumables.has(e.item)),
          (e) => formatProjectedOptionItem(e, cone.coneConsumables.has(e.item)),
        )
      : '';
  const pourLiqs =
    cone.coneLiquids.size > 0
      ? joinFilteredSorted(
          opt.pourableLiquids,
          (l) => l.volumeMicrolitres > 0 && !(skip?.liquids.has(l.liquid) ?? false) && cone.coneLiquids.has(l.liquid),
          (l) => `${l.liquid}:${formatCondNum(l.volumeMicrolitres)}`,
        )
      : '';
  const sfvs =
    cone.coneLiquids.size > 0 || cone.coneItems.size > 0
      ? joinFilteredSorted(
          opt.sealedFilledVessels,
          (b) =>
            b.count > 0 &&
            b.volumeMicrolitres > 0 &&
            (cone.coneItems.has(b.item) || (!(skip?.liquids.has(b.liquid) ?? false) && cone.coneLiquids.has(b.liquid))),
          (b) => `${b.item}:${b.liquid}:${formatCondNum(b.volumeMicrolitres)}*${b.count}`,
        )
      : '';
  const bfvs =
    cone.coneLiquids.size > 0 || cone.coneItems.size > 0
      ? joinFilteredSorted(
          opt.brokenFilledVessels,
          (b) =>
            b.count > 0 &&
            b.volumeMicrolitres > 0 &&
            (cone.coneItems.has(b.item) || (!(skip?.liquids.has(b.liquid) ?? false) && cone.coneLiquids.has(b.liquid))),
          (b) => `${b.item}:${b.liquid}:${formatCondNum(b.volumeMicrolitres)}*${b.count}`,
        )
      : '';
  const dmgs =
    cone.coneDamagedItems.size > 0
      ? joinFilteredSorted(
          opt.damagedItems,
          (d) => d.count > 0 && cone.coneDamagedItems.has(d.item),
          (d) => {
            const close = d.maxInclusive === false ? ')' : '';
            const sup = formatConditionSupportTag(d.conditionSupport);
            return d.maxCondition !== undefined && d.maxCondition !== d.condition
              ? `${d.item}:${d.count}@${formatCondNum(d.condition)}..${formatCondNum(d.maxCondition)}${close}${sup}`
              : `${d.item}:${d.count}@${formatCondNum(d.condition)}${close}${sup}`;
          },
        )
      : '';
  const embs =
    cone.embeddedDonorItems.size > 0 || cone.coneLiquids.size > 0
      ? joinFilteredSorted(
          opt.embeddedDonors,
          (e) =>
            e.donor.count > 0 &&
            (cone.embeddedDonorItems.has(e.item) ||
              e.donor.liquids.some((l) => !(skip?.liquids.has(l.liquid) ?? false) && cone.coneLiquids.has(l.liquid))),
          formatEmbeddedDonor,
          ';',
        )
      : '';
  const actors =
    cone.coneActorDamageIds.size > 0
      ? joinFilteredSorted(
          opt.actorTypes,
          (a) => !(skip?.actors.has(a) ?? false) && cone.coneActorDamageIds.has(a),
          (a) => a,
        )
      : '';
  const subs =
    relevantBudgetIds.size > 0
      ? joinFilteredSorted(
          opt.subRolls,
          (s) => s.count > 0 && relevantBudgetIds.has(s.budgetId),
          (s) => `${s.budgetId}*${s.count}`,
        )
      : '';
  const empties =
    cone.coneItems.size > 0
      ? joinFilteredSorted(
          opt.emptyVessels,
          (e) => e.count > 0 && !(skip?.items.has(e.item) ?? false) && cone.coneItems.has(e.item),
          (e) => `${e.item}:${e.count}/${e.serviceable ? 1 : 0}`,
        )
      : '';
  return `${items}|${pourLiqs}|${sfvs}|${bfvs}|${dmgs}|${embs}|${actors}|${subs}|${empties}`;
};

const projectedVariantLiquidAndVesselKey = (
  v: PlacementVariantDelta,
  cone: ConeData,
  skip?: SkipReplenishingResources,
): string => {
  const pourLiqs =
    cone.coneLiquids.size > 0
      ? joinFilteredSorted(
          v.pourableLiquids,
          (l) => l.volumeMicrolitres > 0 && !(skip?.liquids.has(l.liquid) ?? false) && cone.coneLiquids.has(l.liquid),
          (l) => `${l.liquid}:${formatCondNum(l.volumeMicrolitres)}`,
        )
      : '';
  const vehLiqs =
    cone.coneLiquids.size > 0
      ? joinFilteredSorted(
          v.vehicleTankLiquids,
          (l) => l.volumeMicrolitres > 0 && !(skip?.liquids.has(l.liquid) ?? false) && cone.coneLiquids.has(l.liquid),
          (l) => `${l.liquid}:${formatCondNum(l.volumeMicrolitres)}`,
        )
      : '';
  const hasLiqOrItem = cone.coneLiquids.size > 0 || cone.coneItems.size > 0;
  const keepFilledVessel = (b: {
    readonly item: string;
    readonly liquid: string;
    readonly count: number;
    readonly volumeMicrolitres: number;
  }): boolean =>
    b.count > 0 &&
    b.volumeMicrolitres > 0 &&
    (cone.coneItems.has(b.item) || (!(skip?.liquids.has(b.liquid) ?? false) && cone.coneLiquids.has(b.liquid)));
  const sfvs = hasLiqOrItem
    ? joinFilteredSorted(
        v.sealedFilledVessels,
        keepFilledVessel,
        (b) => `${b.item}:${b.liquid}:${formatCondNum(b.volumeMicrolitres)}*${b.count}`,
      )
    : '';
  const bfvs = hasLiqOrItem
    ? joinFilteredSorted(
        v.brokenFilledVessels,
        keepFilledVessel,
        (b) => `${b.item}:${b.liquid}:${formatCondNum(b.volumeMicrolitres)}*${b.count}`,
      )
    : '';
  const empties =
    cone.coneItems.size > 0
      ? joinFilteredSorted(
          v.emptyVessels,
          (e) => e.count > 0 && !(skip?.items.has(e.item) ?? false) && cone.coneItems.has(e.item),
          (e) => `${e.item}:${e.count}/${e.serviceable ? 1 : 0}`,
        )
      : '';
  return `${pourLiqs}|${vehLiqs}|${sfvs}|${bfvs}|${empties}`;
};

const projectedVariantFurnitureAndBoardingKey = (
  v: PlacementVariantDelta,
  cone: ConeData,
  conditionalBlockers: readonly ConditionalBlockerNode[],
): string => {
  const hasFurn = cone.coneFurniture.size > 0 || cone.housingFurniture.size > 0;
  const remF = hasFurn
    ? joinFilteredSorted(
        v.removableFurniture,
        (f) => f.count > 0 && (cone.coneFurniture.has(f.furniture) || cone.housingFurniture.has(f.furniture)),
        (f) => `${f.furniture}:${f.count}`,
      )
    : '';
  const fixF = hasFurn
    ? joinFilteredSorted(
        v.fixedFurniture,
        (f) => f.count > 0 && (cone.coneFurniture.has(f.furniture) || cone.housingFurniture.has(f.furniture)),
        (f) => `${f.furniture}:${f.count}`,
      )
    : '';
  const condRem =
    cone.coneFurniture.size > 0
      ? serializeConditionalRemovalsTopology(
          (v.conditionalRemovals ?? []).filter((c) => cone.coneFurniture.has(c.furniture)),
          conditionalBlockers,
        )
      : '';
  const bds =
    cone.coneBoardings.size > 0
      ? joinFilteredSorted(
          v.boardings,
          (b) => b.count > 0 && cone.coneBoardings.has(b.boarding),
          (b) => `${b.boarding}:${b.count}`,
        )
      : '';
  return `${remF}|${fixF}|${condRem}|${bds}`;
};

const projectedVariantDoorBlockVehicleKey = (
  v: PlacementVariantDelta,
  cone: ConeData,
  directPlacedBlocks?: ReadonlySet<string>,
): string => {
  const dls =
    cone.coneDoorLocks.size > 0
      ? joinFilteredSorted(
          v.doorLocks,
          (l) => cone.coneDoorLocks.has(l),
          (l) => l,
        )
      : '';
  const ldfs =
    cone.coneLockedDoorFurniture.size > 0
      ? joinFilteredSorted(
          v.lockedDoorFurniture,
          (f) => cone.coneLockedDoorFurniture.has(f),
          (f) => f,
        )
      : '';
  const lkds =
    cone.coneLockedKeyedDoors.size > 0
      ? joinFilteredSorted(
          v.lockedKeyedDoors,
          (u) => cone.coneLockedKeyedDoors.has(u),
          (u) => u,
        )
      : '';
  const ukds =
    cone.coneUnlockedKeyedDoors.size > 0
      ? joinFilteredSorted(
          v.unlockedKeyedDoors,
          (u) => cone.coneUnlockedKeyedDoors.has(u),
          (u) => u,
        )
      : '';
  const fkds =
    cone.coneLockedDoorFurniture.size > 0 || cone.coneLockedKeyedDoors.size > 0 || cone.coneUnlockedKeyedDoors.size > 0
      ? joinFilteredSorted(
          v.fixedKeyedDoors,
          (u) => {
            const sep = u.indexOf('\0');
            return (
              cone.coneLockedKeyedDoors.has(u) ||
              cone.coneUnlockedKeyedDoors.has(u) ||
              (sep > 0 && cone.coneLockedDoorFurniture.has(u.slice(0, sep)))
            );
          },
          (u) => u,
        )
      : '';
  const blks =
    cone.coneBlocks.size > 0
      ? joinFilteredSorted(
          v.blocks,
          (b) => cone.coneBlocks.has(b) && !(directPlacedBlocks?.has(b) ?? false),
          (b) => b,
        )
      : '';
  const vehs =
    cone.coneVehicleSpecs.size > 0
      ? joinFilteredSorted(
          v.vehicles,
          (ve) => ve.count > 0 && cone.coneVehicleSpecs.has(ve.specKey),
          (ve) => `${ve.specKey}*${ve.count}`,
        )
      : '';
  return `${dls}|${ldfs}|${lkds}|${ukds}|${fkds}|${blks}|${vehs}`;
};

const projectedVariantPrimaryKey = (params: {
  readonly variant: PlacementVariantDelta;
  readonly cone: ConeData;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[];
  readonly directPlacedBlocks?: ReadonlySet<string> | undefined;
  readonly skip?: SkipReplenishingResources | undefined;
}): string => {
  const { variant: v, cone, conditionalBlockers, directPlacedBlocks, skip } = params;
  const items =
    cone.coneItems.size > 0 || cone.coneConsumables.size > 0
      ? joinFilteredSorted(
          v.items,
          (e) =>
            e.count > 0 &&
            !(skip?.items.has(e.item) ?? false) &&
            (cone.coneItems.has(e.item) || cone.coneConsumables.has(e.item)),
          (e) => formatProjectedOptionItem(e, cone.coneConsumables.has(e.item)),
        )
      : '';
  const liquids = projectedVariantLiquidAndVesselKey(v, cone, skip);
  const furnAndBoards = projectedVariantFurnitureAndBoardingKey(v, cone, conditionalBlockers);
  const doorsAndVehicles = projectedVariantDoorBlockVehicleKey(v, cone, directPlacedBlocks);
  return `${items}|${liquids}|${furnAndBoards}|${doorsAndVehicles}`;
};

const projectedVariantKey = (params: {
  readonly variant: PlacementVariantDelta;
  readonly cone: ConeData;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[];
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroupIds: ReadonlySet<string>;
  readonly directPlacedBlocks?: ReadonlySet<string> | undefined;
  readonly skip?: SkipReplenishingResources | undefined;
  readonly childGroupSig?: ((gId: string) => string) | undefined;
}): string => {
  const {
    variant: v,
    cone,
    conditionalBlockers,
    relevantBudgets,
    relevantGroupIds,
    directPlacedBlocks,
    skip,
    childGroupSig = (c: string) => c,
  } = params;
  const primary = projectedVariantPrimaryKey({ variant: v, cone, conditionalBlockers, directPlacedBlocks, skip });
  const acts =
    cone.coneActorDamageIds.size > 0
      ? joinFilteredSorted(
          v.actorTypes,
          (a) => a.count > 0 && !(skip?.actors.has(a.actor) ?? false) && cone.coneActorDamageIds.has(a.actor),
          (a) => `${a.actor}:${a.count}`,
        )
      : '';
  const dmgI =
    cone.coneDamagedItems.size > 0
      ? joinFilteredSorted(
          v.damagedItems,
          (d) => d.count > 0 && cone.coneDamagedItems.has(d.item),
          (d) => {
            const close = d.maxInclusive === false ? ')' : '';
            const sup = formatConditionSupportTag(d.conditionSupport);
            return d.maxCondition !== undefined && d.maxCondition !== d.condition
              ? `${d.item}:${d.count}@${formatCondNum(d.condition)}..${formatCondNum(d.maxCondition)}${close}${sup}`
              : `${d.item}:${d.count}@${formatCondNum(d.condition)}${close}${sup}`;
          },
        )
      : '';
  const dmgF =
    cone.coneDamagedFurniture.size > 0
      ? joinFilteredSorted(
          v.damagedFurniture,
          (d) => d.count > 0 && cone.coneDamagedFurniture.has(d.furniture),
          (d) => `${d.furniture}:${d.count}@${formatCondNum(d.wear)}`,
        )
      : '';
  const embs =
    cone.embeddedDonorItems.size > 0 || cone.coneLiquids.size > 0
      ? joinFilteredSorted(
          v.embeddedDonors,
          (e) =>
            e.donor.count > 0 &&
            (cone.embeddedDonorItems.has(e.item) ||
              e.donor.liquids.some((l) => !(skip?.liquids.has(l.liquid) ?? false) && cone.coneLiquids.has(l.liquid))),
          formatEmbeddedDonor,
          ';',
        )
      : '';
  const rolls =
    relevantBudgets.size > 0
      ? joinFilteredSorted(
          v.lootRolls,
          (r) => r.rolls > 0 && relevantBudgets.has(r.budgetId),
          (r) => `${r.budgetId}*${r.rolls}`,
        )
      : '';
  const ch =
    relevantGroupIds.size > 0
      ? joinFilteredSorted(
          v.childGroups,
          (c) => relevantGroupIds.has(c),
          (c) => childGroupSig(c),
        )
      : '';
  return `${primary}|${acts}|${dmgI}|${dmgF}|${embs}|${rolls}|${ch}`;
};

const EMPTY_OPTION_KEY = '|'.repeat(8);

const dedupBudgetOptions = (
  budget: LootRollBudget,
  cone: ConeData,
  relevantBudgetIds: ReadonlySet<string>,
  skip?: SkipReplenishingResources,
): LootRollOption[] => {
  const seen = new Set<string>();
  const options: LootRollOption[] = [];
  for (const opt of budget.options) {
    const sig = projectedOptionKey(opt, cone, relevantBudgetIds, skip);
    if (sig === EMPTY_OPTION_KEY || seen.has(sig)) {
      continue;
    }
    seen.add(sig);
    options.push(opt);
  }
  return options;
};

const collectRelevantBudgets = (
  world: WorldSources,
  rev: WorldExclusiveReverseIndex,
  cone: ConeData,
  skip?: SkipReplenishingResources,
): Map<string, ConeBudgetRef> => {
  const relevantBudgetIds = new Set<string>();
  const queue: string[] = [];
  seedReverseIds({ keys: cone.coneItems, map: rev.budgetsByItem, seen: relevantBudgetIds, queue, skip: skip?.items });
  seedReverseIds({
    keys: cone.coneConsumables,
    map: rev.budgetsByItem,
    seen: relevantBudgetIds,
    queue,
    skip: skip?.items,
  });
  seedReverseIds({
    keys: cone.coneLiquids,
    map: rev.budgetsByLiquid,
    seen: relevantBudgetIds,
    queue,
    skip: skip?.liquids,
  });
  seedReverseIds({
    keys: cone.coneLiquids,
    map: rev.budgetsByEmbeddedDonorLiquid,
    seen: relevantBudgetIds,
    queue,
    skip: skip?.liquids,
  });
  seedReverseIds({ keys: cone.coneDamagedItems, map: rev.budgetsByDamagedItem, seen: relevantBudgetIds, queue });
  seedReverseIds({
    keys: cone.coneActorDamageIds,
    map: rev.budgetsByActor,
    seen: relevantBudgetIds,
    queue,
    skip: skip?.actors,
  });
  seedReverseIds({
    keys: cone.embeddedDonorItems,
    map: rev.budgetsByEmbeddedDonorItem,
    seen: relevantBudgetIds,
    queue,
  });
  closeReverseParents(rev.budgetParents, relevantBudgetIds, queue);
  const orderedIds = [...relevantBudgetIds].sort((a, b) => rev.budgetOrder.get(a)! - rev.budgetOrder.get(b)!);
  const relevantBudgets = new Map<string, ConeBudgetRef>();
  for (const id of orderedIds) {
    const budget = world.lootRollBudgets.get(id)!;
    const options = dedupBudgetOptions(budget, cone, relevantBudgetIds, skip);
    if (options.length > 0) {
      relevantBudgets.set(id, { budget, options });
    }
  }
  return relevantBudgets;
};

const EMPTY_VARIANT_KEY = '|'.repeat(21);

const variantHasRelevantItemsOrLiquids = (
  v: PlacementVariantDelta,
  cone: ConeData,
  skip?: SkipReplenishingResources,
): boolean =>
  ((cone.coneItems.size > 0 || cone.coneConsumables.size > 0) &&
    (v.items.some(
      (e) =>
        e.count > 0 &&
        !(skip?.items.has(e.item) ?? false) &&
        (cone.coneItems.has(e.item) || cone.coneConsumables.has(e.item)),
    ) ||
      (v.emptyVessels ?? []).some(
        (e) => e.count > 0 && !(skip?.items.has(e.item) ?? false) && cone.coneItems.has(e.item),
      ))) ||
  (cone.coneLiquids.size > 0 &&
    ((v.pourableLiquids ?? []).some(
      (l) => l.volumeMicrolitres > 0 && !(skip?.liquids.has(l.liquid) ?? false) && cone.coneLiquids.has(l.liquid),
    ) ||
      (v.vehicleTankLiquids ?? []).some(
        (l) => l.volumeMicrolitres > 0 && !(skip?.liquids.has(l.liquid) ?? false) && cone.coneLiquids.has(l.liquid),
      )));

const variantHasRelevantFilledVessels = (
  v: PlacementVariantDelta,
  cone: ConeData,
  skip?: SkipReplenishingResources,
): boolean => {
  if (!(cone.coneLiquids.size > 0 || cone.coneItems.size > 0)) {
    return false;
  }
  const matches = (b: {
    readonly item: string;
    readonly liquid: string;
    readonly count: number;
    readonly volumeMicrolitres: number;
  }): boolean =>
    b.count > 0 &&
    b.volumeMicrolitres > 0 &&
    (cone.coneItems.has(b.item) || (!(skip?.liquids.has(b.liquid) ?? false) && cone.coneLiquids.has(b.liquid)));
  return (v.sealedFilledVessels ?? []).some(matches) || (v.brokenFilledVessels ?? []).some(matches);
};

const variantHasRelevantDoorFeature = (v: PlacementVariantDelta, cone: ConeData): boolean =>
  (cone.coneDoorLocks.size > 0 && v.doorLocks.some((l) => cone.coneDoorLocks.has(l))) ||
  (cone.coneLockedDoorFurniture.size > 0 && v.lockedDoorFurniture.some((f) => cone.coneLockedDoorFurniture.has(f))) ||
  (cone.coneLockedKeyedDoors.size > 0 && (v.lockedKeyedDoors ?? []).some((u) => cone.coneLockedKeyedDoors.has(u))) ||
  (cone.coneUnlockedKeyedDoors.size > 0 && v.unlockedKeyedDoors.some((u) => cone.coneUnlockedKeyedDoors.has(u))) ||
  ((cone.coneLockedDoorFurniture.size > 0 ||
    cone.coneLockedKeyedDoors.size > 0 ||
    cone.coneUnlockedKeyedDoors.size > 0) &&
    (v.fixedKeyedDoors ?? []).some((u) => {
      const sep = u.indexOf('\0');
      return (
        cone.coneLockedKeyedDoors.has(u) ||
        cone.coneUnlockedKeyedDoors.has(u) ||
        (sep > 0 && cone.coneLockedDoorFurniture.has(u.slice(0, sep)))
      );
    }));

const variantHasRelevantWorldFeature = (
  v: PlacementVariantDelta,
  cone: ConeData,
  directPlacedBlocks: ReadonlySet<string>,
): boolean =>
  ((cone.coneFurniture.size > 0 || cone.housingFurniture.size > 0) &&
    (v.removableFurniture.some(
      (f) => f.count > 0 && (cone.coneFurniture.has(f.furniture) || cone.housingFurniture.has(f.furniture)),
    ) ||
      v.fixedFurniture.some(
        (f) => f.count > 0 && (cone.coneFurniture.has(f.furniture) || cone.housingFurniture.has(f.furniture)),
      ))) ||
  (cone.coneFurniture.size > 0 && (v.conditionalRemovals ?? []).some((c) => cone.coneFurniture.has(c.furniture))) ||
  (cone.coneBoardings.size > 0 && v.boardings.some((b) => b.count > 0 && cone.coneBoardings.has(b.boarding))) ||
  variantHasRelevantDoorFeature(v, cone) ||
  (cone.coneBlocks.size > 0 && v.blocks.some((b) => cone.coneBlocks.has(b) && !directPlacedBlocks.has(b))) ||
  (cone.coneVehicleSpecs.size > 0 && v.vehicles.some((ve) => ve.count > 0 && cone.coneVehicleSpecs.has(ve.specKey)));

const variantHasRelevantPrimary = (
  v: PlacementVariantDelta,
  cone: ConeData,
  directPlacedBlocks: ReadonlySet<string>,
  skip?: SkipReplenishingResources,
): boolean =>
  variantHasRelevantItemsOrLiquids(v, cone, skip) ||
  variantHasRelevantFilledVessels(v, cone, skip) ||
  variantHasRelevantWorldFeature(v, cone, directPlacedBlocks);

const variantHasRelevantSecondary = (params: {
  readonly v: PlacementVariantDelta;
  readonly cone: ConeData;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroupIds: ReadonlySet<string>;
  readonly skip?: SkipReplenishingResources | undefined;
}): boolean => {
  const { v, cone, relevantBudgets, relevantGroupIds, skip } = params;
  return (
    (cone.coneActorDamageIds.size > 0 &&
      v.actorTypes.some(
        (a) => a.count > 0 && !(skip?.actors.has(a.actor) ?? false) && cone.coneActorDamageIds.has(a.actor),
      )) ||
    (cone.coneDamagedItems.size > 0 && v.damagedItems.some((d) => d.count > 0 && cone.coneDamagedItems.has(d.item))) ||
    (cone.coneDamagedFurniture.size > 0 &&
      v.damagedFurniture.some((d) => d.count > 0 && cone.coneDamagedFurniture.has(d.furniture))) ||
    ((cone.embeddedDonorItems.size > 0 || cone.coneLiquids.size > 0) &&
      v.embeddedDonors.some(
        (e) =>
          e.donor.count > 0 &&
          (cone.embeddedDonorItems.has(e.item) ||
            e.donor.liquids.some((l) => !(skip?.liquids.has(l.liquid) ?? false) && cone.coneLiquids.has(l.liquid))),
      )) ||
    (relevantBudgets.size > 0 && v.lootRolls.some((r) => r.rolls > 0 && relevantBudgets.has(r.budgetId))) ||
    (relevantGroupIds.size > 0 && v.childGroups.some((c) => relevantGroupIds.has(c)))
  );
};

const shouldKeepUntrackedVariant = (params: {
  readonly v: PlacementVariantDelta;
  readonly hasCaps: boolean;
  readonly cone: ConeData;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[];
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroupIds: ReadonlySet<string>;
  readonly directPlacedBlocks: ReadonlySet<string>;
  readonly skip?: SkipReplenishingResources | undefined;
  readonly seen: Set<string>;
}): boolean => {
  const { v, hasCaps, cone, conditionalBlockers, relevantBudgets, relevantGroupIds, directPlacedBlocks, skip, seen } =
    params;
  if (
    !(
      variantHasRelevantPrimary(v, cone, directPlacedBlocks, skip) ||
      variantHasRelevantSecondary({ v, cone, relevantBudgets, relevantGroupIds, skip })
    )
  ) {
    return false;
  }
  if (hasCaps) {
    return true;
  }
  const sig = projectedVariantKey({
    variant: v,
    cone,
    conditionalBlockers,
    relevantBudgets,
    relevantGroupIds,
    directPlacedBlocks,
    skip,
  });
  if (sig === EMPTY_VARIANT_KEY || seen.has(sig)) {
    return false;
  }
  seen.add(sig);
  return true;
};

const projectGroupVariants = (params: {
  readonly group: PlacementChoiceGroup;
  readonly isTracked: boolean;
  readonly hasCaps: boolean;
  readonly cone: ConeData;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[];
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroupIds: ReadonlySet<string>;
  readonly directPlacedBlocks: ReadonlySet<string>;
  readonly skip?: SkipReplenishingResources | undefined;
}): ProjectedVariant[] => {
  const {
    group,
    isTracked,
    hasCaps,
    cone,
    conditionalBlockers,
    relevantBudgets,
    relevantGroupIds,
    directPlacedBlocks,
    skip,
  } = params;
  const seen = new Set<string>();
  const variants: ProjectedVariant[] = [];
  for (let vIdx = 0; vIdx < group.variants.length; vIdx += 1) {
    const v = group.variants[vIdx]!;
    const cap = group.variantCaps ? (group.variantCaps[vIdx] ?? group.initialCount ?? 1) : Number.POSITIVE_INFINITY;
    if (cap <= 0) {
      continue;
    }
    if (
      !(
        isTracked ||
        shouldKeepUntrackedVariant({
          v,
          hasCaps,
          cone,
          conditionalBlockers,
          relevantBudgets,
          relevantGroupIds,
          directPlacedBlocks,
          skip,
          seen,
        })
      )
    ) {
      continue;
    }
    variants.push({ variantIdx: vIdx, variant: v, cap });
  }
  return variants;
};

const seedRelevantGroupIds = (params: {
  readonly world: WorldSources;
  readonly rev: WorldExclusiveReverseIndex;
  readonly cone: ConeData;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly skip?: SkipReplenishingResources | undefined;
}): Set<string> => {
  const { world, rev, cone, relevantBudgets, skip } = params;
  const relevantGroupIds = new Set<string>();
  const queue: string[] = [];
  for (const gId of cone.trackedChoiceGroups) {
    if (world.placementChoiceGroups.has(gId) && !relevantGroupIds.has(gId)) {
      relevantGroupIds.add(gId);
      queue.push(gId);
    }
  }
  seedReverseIds({ keys: cone.coneItems, map: rev.groupsByItem, seen: relevantGroupIds, queue, skip: skip?.items });
  seedReverseIds({
    keys: cone.coneConsumables,
    map: rev.groupsByItem,
    seen: relevantGroupIds,
    queue,
    skip: skip?.items,
  });
  seedReverseIds({
    keys: cone.coneLiquids,
    map: rev.groupsByLiquid,
    seen: relevantGroupIds,
    queue,
    skip: skip?.liquids,
  });
  seedReverseIds({
    keys: cone.coneLiquids,
    map: rev.groupsByEmbeddedDonorLiquid,
    seen: relevantGroupIds,
    queue,
    skip: skip?.liquids,
  });
  seedReverseIds({ keys: cone.coneFurniture, map: rev.groupsByFurniture, seen: relevantGroupIds, queue });
  seedReverseIds({ keys: cone.housingFurniture, map: rev.groupsByFurniture, seen: relevantGroupIds, queue });
  seedReverseIds({ keys: cone.coneBoardings, map: rev.groupsByBoarding, seen: relevantGroupIds, queue });
  seedReverseIds({ keys: cone.coneDoorLocks, map: rev.groupsByDoorLock, seen: relevantGroupIds, queue });
  seedReverseIds({
    keys: cone.coneLockedDoorFurniture,
    map: rev.groupsByLockedDoorFurniture,
    seen: relevantGroupIds,
    queue,
  });
  seedReverseIds({
    keys: cone.coneLockedKeyedDoors,
    map: rev.groupsByLockedKeyedDoor,
    seen: relevantGroupIds,
    queue,
  });
  seedReverseIds({
    keys: cone.coneUnlockedKeyedDoors,
    map: rev.groupsByUnlockedKeyedDoor,
    seen: relevantGroupIds,
    queue,
  });
  seedReverseIds({ keys: cone.coneBlocks, map: rev.groupsByBlock, seen: relevantGroupIds, queue });
  seedReverseIds({ keys: cone.coneVehicleSpecs, map: rev.groupsByVehicleSpec, seen: relevantGroupIds, queue });
  seedReverseIds({
    keys: cone.coneActorDamageIds,
    map: rev.groupsByActor,
    seen: relevantGroupIds,
    queue,
    skip: skip?.actors,
  });
  seedReverseIds({ keys: cone.coneDamagedItems, map: rev.groupsByDamagedItem, seen: relevantGroupIds, queue });
  seedReverseIds({ keys: cone.coneDamagedFurniture, map: rev.groupsByDamagedFurniture, seen: relevantGroupIds, queue });
  seedReverseIds({ keys: cone.embeddedDonorItems, map: rev.groupsByEmbeddedDonorItem, seen: relevantGroupIds, queue });
  seedReverseIds({ keys: relevantBudgets.keys(), map: rev.groupsByBudget, seen: relevantGroupIds, queue });
  closeReverseParents(rev.groupParents, relevantGroupIds, queue);
  return relevantGroupIds;
};

const collectRelevantGroups = (params: {
  readonly world: WorldSources;
  readonly rev: WorldExclusiveReverseIndex;
  readonly cone: ConeData;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly skip?: SkipReplenishingResources | undefined;
}): Map<string, ConeGroupRef> => {
  const { world, rev, cone, relevantBudgets, skip } = params;
  const relevantGroupIds = seedRelevantGroupIds({ world, rev, cone, relevantBudgets, skip });
  const orderedIds = [...relevantGroupIds].sort((a, b) => rev.groupOrder.get(a)! - rev.groupOrder.get(b)!);
  const relevantGroups = new Map<string, ConeGroupRef>();
  for (const id of orderedIds) {
    const group = world.placementChoiceGroups.get(id)!;
    const isTracked = cone.trackedChoiceGroups.has(id);
    const hasCaps = group.variantCaps !== undefined;
    if (hasCaps) {
      cone.trackedChoiceGroups.add(id);
    }
    const variants = projectGroupVariants({
      group,
      isTracked,
      hasCaps,
      cone,
      conditionalBlockers: world.conditionalBlockers,
      relevantBudgets,
      relevantGroupIds,
      directPlacedBlocks: world.directPlacedBlocks,
      skip,
    });
    if (variants.length > 0 || isTracked) {
      relevantGroups.set(id, { group, variants });
    }
  }
  return relevantGroups;
};

const collectRelevantExclusiveSources = (
  world: WorldSources,
  cone: ConeData,
  skip?: SkipReplenishingResources,
): {
  readonly relevantBudgets: Map<string, ConeBudgetRef>;
  readonly relevantGroups: Map<string, ConeGroupRef>;
} => {
  const rev = getWorldExclusiveReverseIndex(world);
  const relevantBudgets = collectRelevantBudgets(world, rev, cone, skip);
  const relevantGroups = collectRelevantGroups({ world, rev, cone, relevantBudgets, skip });
  return { relevantBudgets, relevantGroups };
};

// ---- Applying loot options, placement variants, and deterministic normalization ----

const creditLiquidAndSealedVesselDeltas = (params: {
  readonly cone: ConeData;
  readonly s: SearchState;
  readonly pourableLiquids?: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[] | undefined;
  readonly sealedFilledVessels?: readonly SealedFilledVesselEntry[] | undefined;
  readonly multiplier: number;
}): void => {
  const { cone, s, pourableLiquids, sealedFilledVessels, multiplier } = params;
  for (const liq of pourableLiquids ?? []) {
    if (cone.coneLiquids.has(liq.liquid)) {
      addPourableLiquid(s, liq.liquid, scaleAmount(liq.volumeMicrolitres, multiplier, MAX_LIQUID_MICROLITRES));
    }
  }
  for (const sfv of sealedFilledVessels ?? []) {
    if (
      sfv.count > 0 &&
      sfv.volumeMicrolitres > EPSILON &&
      (cone.coneItems.has(sfv.item) || cone.coneLiquids.has(sfv.liquid))
    ) {
      addSealedFilledVessel(s, {
        item: sfv.item,
        liquid: sfv.liquid,
        volumeMicrolitres: sfv.volumeMicrolitres,
        remainingCount: scaleAmount(sfv.count, multiplier),
      });
    }
  }
};

const creditItemsAndLiquids = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly items: readonly {
    readonly item: string;
    readonly count: number;
    readonly chargeShare?: number | undefined;
    readonly energyMicrojoules?: number | undefined;
    readonly rawCharge?: boolean | undefined;
    readonly condition?: number | undefined;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
  }[];
  readonly pourableLiquids?: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[] | undefined;
  readonly sealedFilledVessels?: readonly SealedFilledVesselEntry[] | undefined;
  readonly multiplier: number;
}): void => {
  const { env, s, items, pourableLiquids, sealedFilledVessels, multiplier } = params;
  const { index, cone } = env;
  for (const row of items) {
    const total = scaleAmount(row.count, multiplier);
    if (cone.coneItems.has(row.item)) {
      addStock(s.stock, `${ITEM_PFX}${row.item}`, total);
      if ((row.condition ?? 1) >= 1 && row.maxInclusive !== false) {
        addPristineItemIfTracked(s, row.item, total);
      }
    }
    creditConsumable({
      index,
      s,
      cone,
      itemId: row.item,
      count: total,
      chargeShare: row.chargeShare ?? 1,
      energyMicrojoules: row.energyMicrojoules,
      rawCharge: row.rawCharge,
      condition: row.condition,
      maxCondition: row.maxCondition,
      maxInclusive: row.maxInclusive,
      conditionSupport: row.conditionSupport,
    });
  }
  creditLiquidAndSealedVesselDeltas({
    cone,
    s,
    pourableLiquids,
    sealedFilledVessels,
    multiplier,
  });
};

const creditDamagedItemsAndDonors = (params: {
  readonly cone: ConeData;
  readonly s: SearchState;
  readonly damagedItems: readonly {
    readonly item: string;
    readonly count: number;
    readonly condition: number;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
    readonly minRepairCondition?: number | undefined;
  }[];
  readonly embeddedDonors: readonly {
    readonly item: string;
    readonly donor: {
      readonly count: number;
      readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
      readonly burnShare: number;
      readonly vesselFill?: EmbeddedDonorVesselFill | undefined;
    };
  }[];
  readonly multiplier: number;
}): void => {
  const { cone, s, damagedItems, embeddedDonors, multiplier } = params;
  for (const dmg of damagedItems) {
    if (cone.coneDamagedItems.has(dmg.item)) {
      const scaled = scaleAmount(dmg.count, multiplier);
      if (scaled === Number.POSITIVE_INFINITY) {
        snapshotPristineBeforeInfiniteDamage(s, dmg.item);
      }
      addDamagedItemBin(s.damagedItems, dmg.item, {
        count: scaled,
        condition: dmg.condition,
        maxCondition: dmg.maxCondition,
        maxInclusive: dmg.maxInclusive,
        conditionSupport: dmg.conditionSupport,
        minRepairCondition: dmg.minRepairCondition,
      });
    }
  }
  for (const emb of embeddedDonors) {
    if (
      emb.donor.count > 0 &&
      (cone.embeddedDonorItems.has(emb.item) || emb.donor.liquids.some((l) => cone.coneLiquids.has(l.liquid)))
    ) {
      s.embeddedDonors.push({
        item: emb.item,
        remainingCount: scaleAmount(emb.donor.count, multiplier),
        liquids: emb.donor.liquids,
        burnShare: emb.donor.burnShare,
        ...(emb.donor.vesselFill ? { vesselFill: { ...emb.donor.vesselFill } } : {}),
      });
    }
  }
};

const creditBrokenFilledVessels = (
  cone: ConeData,
  s: SearchState,
  entries: readonly BrokenFilledVesselEntry[] | undefined,
  multiplier: number,
): void => {
  for (const e of entries ?? []) {
    if (e.count <= 0 || e.volumeMicrolitres <= 0 || !(cone.coneLiquids.has(e.liquid) || cone.coneItems.has(e.item))) {
      continue;
    }
    const scaled = scaleAmount(e.count, multiplier);
    const existing = s.brokenFilledVessels.find(
      (b) => b.item === e.item && b.liquid === e.liquid && b.volumeMicrolitres === e.volumeMicrolitres,
    );
    if (existing) {
      existing.remainingCount = addBounded(existing.remainingCount, scaled);
    } else {
      s.brokenFilledVessels.push({
        item: e.item,
        liquid: e.liquid,
        volumeMicrolitres: e.volumeMicrolitres,
        remainingCount: scaled,
      });
    }
  }
};

const tracksExtraEmptyVesselCopies = (env: InternalEnv, itemId: string): boolean => {
  const def = env.index.registry.items.get(itemId);
  if (!def?.vessel) {
    return false;
  }
  if (isReplenishingEmptyVessel(env, itemId) && isReplenishingServiceableEmptyVessel(env, itemId)) {
    return false;
  }
  return effectiveReplenishingFilledPourableEntries(env, itemId).length > 0 || env.state.replenishingItems.has(itemId);
};

const creditEmptyVesselDeltas = (
  env: InternalEnv,
  s: SearchState,
  entries: readonly { readonly item: string; readonly count: number; readonly serviceable: boolean }[] | undefined,
  multiplier: number,
): void => {
  for (const e of entries ?? []) {
    if (!(env.cone.coneItems.has(e.item) && tracksExtraEmptyVesselCopies(env, e.item))) {
      continue;
    }
    if (e.count > 0) {
      const scaled = scaleAmount(e.count, multiplier);
      s.extraEmptyVessels.set(e.item, addBounded(s.extraEmptyVessels.get(e.item) ?? 0, scaled));
      if (e.serviceable) {
        s.extraServiceableEmptyVessels.set(e.item, addBounded(s.extraServiceableEmptyVessels.get(e.item) ?? 0, scaled));
      }
    }
  }
};

const applyLootOption = (env: InternalEnv, s: SearchState, option: LootRollOption, rolls: number): void => {
  const { world, cone, relevantBudgets } = env;
  creditDamagedItemsAndDonors({
    cone,
    s,
    damagedItems: option.damagedItems,
    embeddedDonors: option.embeddedDonors ?? [],
    multiplier: rolls,
  });
  creditBrokenFilledVessels(cone, s, option.brokenFilledVessels, rolls);
  creditItemsAndLiquids({
    env,
    s,
    items: option.items,
    pourableLiquids: option.pourableLiquids,
    sealedFilledVessels: option.sealedFilledVessels,
    multiplier: rolls,
  });
  creditEmptyVesselDeltas(env, s, option.emptyVessels, rolls);
  for (const actorId of option.actorTypes ?? []) {
    if (cone.coneActorDamageIds.has(actorId) && !world.replenishingActors.has(actorId)) {
      addStock(s.stock, `${ACTOR_PFX}${actorId}`, scaleAmount(1, rolls));
    }
  }
  for (const sub of option.subRolls) {
    if (sub.count > 0 && relevantBudgets.has(sub.budgetId)) {
      s.rolls.set(sub.budgetId, addBounded(s.rolls.get(sub.budgetId) ?? 0, scaleAmount(sub.count, rolls)));
    }
  }
};

const creditFurnitureHousingSlots = (
  index: StaticReachabilityIndex,
  stock: Map<string, number>,
  furnId: string,
  count: number,
): void => {
  const bp = index.partBlueprintByFurniture.get(furnId);
  if (!bp) {
    return;
  }
  for (const slot of bp.slots) {
    addStock(stock, `${SLOT_PFX}${furnId}:${slot.id}`, count);
  }
  const amongLen = bp.failure?.among.length ?? 0;
  if (amongLen >= 2) {
    addStock(stock, `${HOUSING_FAIL_PFX}${furnId}`, count);
    addStock(stock, `${HOUSING_INTACT_PFX}${furnId}`, scaleAmount(amongLen - 1, count));
  }
};

const applyVariantFurniture = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly list: readonly { readonly furniture: string; readonly count: number }[];
  readonly prefix: string;
  readonly multiplier: number;
}): void => {
  const { env, s, list, prefix, multiplier } = params;
  const { index, world, cone } = env;
  for (const f of list) {
    const total = scaleAmount(f.count, multiplier);
    if (total <= 0) {
      continue;
    }
    const isDestructible = (world.destructibleFurnitureCounts.get(f.furniture) ?? 0) > 0;
    if (cone.coneFurniture.has(f.furniture)) {
      addStock(s.stock, `${isDestructible ? prefix : FURN_ESS_PFX}${f.furniture}`, total);
    }
    if (cone.housingFurniture.has(f.furniture) && isDestructible) {
      creditFurnitureHousingSlots(index, s.stock, f.furniture, total);
    }
  }
};

const creditVariantDamagedFurnitureAndRolls = (
  env: InternalEnv,
  s: SearchState,
  variant: PlacementVariantDelta,
  count: number,
): void => {
  const { index, cone, relevantBudgets } = env;
  for (const dmg of variant.damagedFurniture) {
    const def = cone.coneDamagedFurniture.has(dmg.furniture) ? index.registry.furniture.get(dmg.furniture) : undefined;
    if (def && def.breach.durability > 0) {
      addDamagedTargetBin({
        map: s.damagedFurniture,
        id: dmg.furniture,
        count: scaleAmount(dmg.count, count),
        damage: dmg.wear * def.breach.durability,
        durability: def.breach.durability,
      });
    }
  }
  for (const r of variant.lootRolls) {
    if (r.rolls > 0 && relevantBudgets.has(r.budgetId)) {
      s.rolls.set(r.budgetId, addBounded(s.rolls.get(r.budgetId) ?? 0, scaleAmount(r.rolls, count)));
    }
  }
};

const creditVehicleInitTankEntries = (params: {
  readonly vIdx: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly count: number;
  readonly vehicleTankLiquids: Map<string, number>;
  readonly vehicleTankOverflow: VehicleTankOverflowState[];
  readonly syncStock?: ((liq: string) => void) | undefined;
}): void => {
  const { vIdx, plan, count, vehicleTankLiquids, vehicleTankOverflow, syncStock } = params;
  if (count <= 0) {
    return;
  }
  for (const fit of plan) {
    if (
      fit.shutCoverId !== undefined ||
      !(fit.liquid && fit.liquid.volumeMicrolitres > EPSILON) ||
      !tankHasImmediateMountedFiller(fit)
    ) {
      continue;
    }
    const tankKey = `${vIdx}:${fit.id}`;
    const liq = fit.liquid.liquid;
    const vol = fit.liquid.volumeMicrolitres;
    const existing = vehicleTankOverflow.find(
      (e) => e.tankKey === tankKey && e.liquid === liq && Math.abs(e.volumeMicrolitres - vol) <= EPSILON,
    );
    if (existing) {
      existing.remainingCount = addBounded(existing.remainingCount, count);
    } else {
      vehicleTankOverflow.push({ tankKey, liquid: liq, volumeMicrolitres: vol, remainingCount: count });
    }
    const totalVol = scaleAmount(vol, count, MAX_LIQUID_MICROLITRES);
    vehicleTankLiquids.set(liq, addBounded(vehicleTankLiquids.get(liq) ?? 0, totalVol, MAX_LIQUID_MICROLITRES));
    syncStock?.(liq);
  }
};

const creditVariantVehicles = (
  env: InternalEnv,
  s: SearchState,
  vehicles: PlacementVariantDelta['vehicles'],
  count: number,
): void => {
  const { index, world, cone } = env;
  for (const ve of vehicles) {
    if (!(ve.count > 0 && cone.coneVehicleSpecs.has(ve.specKey))) {
      continue;
    }
    const vIdx = world.vehicleIdxBySpecKey.get(ve.specKey);
    if (vIdx === undefined) {
      continue;
    }
    const added = scaleAmount(ve.count, count);
    const plan = cachedVehicleFittingPlan(index, world.vehicles[vIdx]!);
    if (cone.coneVehicleOutcomes.has(vIdx)) {
      addStock(s.stock, `${VEH_OUTCOME_PFX}${vIdx}`, added);
      creditVehicleInitTankEntries({
        vIdx,
        plan,
        count: added,
        vehicleTankLiquids: s.vehicleTankLiquids,
        vehicleTankOverflow: s.vehicleTankOverflow,
        syncStock: (liq) => syncLiquidStockKey(s, liq),
      });
    }
    for (const fit of plan) {
      const vKey = `${VEH_PFX}${vIdx}:${fit.id}`;
      if (fit.removable && cone.coneVehicleKeys.has(vKey)) {
        addStock(s.stock, vKey, added);
      }
    }
  }
};

const creditFixedKeyedDoorCaps = (
  cone: ConeData,
  s: SearchState,
  fixedKeyedDoors: readonly string[] | undefined,
  count: number,
): void => {
  for (const fkDoor of fixedKeyedDoors ?? []) {
    const sep = fkDoor.indexOf('\0');
    if (
      cone.coneLockedKeyedDoors.has(fkDoor) ||
      cone.coneUnlockedKeyedDoors.has(fkDoor) ||
      (sep > 0 && cone.coneLockedDoorFurniture.has(fkDoor.slice(0, sep)))
    ) {
      addStock(s.fixedKeyedDoorCaps, fkDoor, count);
    }
  }
};

const creditVariantLockDeltas = (
  cone: ConeData,
  s: SearchState,
  variant: PlacementVariantDelta,
  count: number,
): void => {
  for (const lockId of variant.doorLocks) {
    if (cone.coneDoorLocks.has(lockId)) {
      addStock(s.stock, `${LOCK_PFX}${lockId}`, count);
    }
  }
  for (const furnId of variant.lockedDoorFurniture) {
    if (cone.coneLockedDoorFurniture.has(furnId)) {
      addStock(s.stock, `${LOCKFURN_PFX}${furnId}`, count);
    }
  }
  for (const lkDoor of variant.lockedKeyedDoors ?? []) {
    if (cone.coneLockedKeyedDoors.has(lkDoor)) {
      addStock(s.stock, `${LOCKKEYED_PFX}${lkDoor}`, count);
    }
  }
  for (const ukDoor of variant.unlockedKeyedDoors) {
    if (cone.coneUnlockedKeyedDoors.has(ukDoor)) {
      addStock(s.stock, `${UKDOOR_PFX}${ukDoor}`, count);
    }
  }
  creditFixedKeyedDoorCaps(cone, s, variant.fixedKeyedDoors, count);
};

const creditVariantWorldDeltas = (
  env: InternalEnv,
  s: SearchState,
  variant: PlacementVariantDelta,
  count: number,
): void => {
  const { world, cone } = env;
  for (const b of variant.boardings) {
    if (cone.coneBoardings.has(b.boarding)) {
      addStock(s.stock, `${BOARD_PFX}${b.boarding}`, scaleAmount(b.count, count));
    }
  }
  creditVariantLockDeltas(cone, s, variant, count);
  for (const blockId of variant.blocks) {
    if (cone.coneBlocks.has(blockId)) {
      s.stock.set(`${BLOCK_PFX}${blockId}`, Number.POSITIVE_INFINITY);
    }
  }
  creditVariantVehicles(env, s, variant.vehicles, count);
  for (const entry of variant.actorTypes) {
    if (cone.coneActorDamageIds.has(entry.actor) && !world.replenishingActors.has(entry.actor)) {
      addStock(s.stock, `${ACTOR_PFX}${entry.actor}`, scaleAmount(entry.count, count));
    }
  }
  creditVariantDamagedFurnitureAndRolls(env, s, variant, count);
};

const enqueueVariantChildGroups = (
  env: InternalEnv,
  s: SearchState,
  childGroups: readonly string[],
  count: number,
): boolean => {
  const { relevantGroups, lockedByGroup } = env;
  for (const childId of childGroups) {
    const childRef = relevantGroups.get(childId);
    if (!childRef) {
      continue;
    }
    const childDraws = scaleAmount(childRef.group.initialCount ?? 1, count);
    s.pendingGroupCounts.set(childId, addBounded(s.pendingGroupCounts.get(childId) ?? 0, childDraws));
    const locked = lockedByGroup.get(childId);
    if (locked && !commitLockedDrawsForGroup(env, s, childId, locked)) {
      return false;
    }
  }
  return true;
};

const applyVariantPick = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly groupId: string;
  readonly variantIdx: number;
  readonly variant: PlacementVariantDelta;
  readonly count: number;
}): boolean => {
  const { env, s, groupId, variantIdx, variant, count } = params;
  const { cone } = env;
  if (count <= 0) {
    return true;
  }
  if (cone.trackedChoiceGroups.has(groupId)) {
    incChoiceCount(s, groupId, variantIdx, count);
  }
  if (s.allCommittedPicks) {
    const key = choiceCountKey(groupId, variantIdx);
    s.allCommittedPicks.set(key, (s.allCommittedPicks.get(key) ?? 0) + count);
  }
  creditDamagedItemsAndDonors({
    cone,
    s,
    damagedItems: variant.damagedItems,
    embeddedDonors: variant.embeddedDonors,
    multiplier: count,
  });
  creditBrokenFilledVessels(cone, s, variant.brokenFilledVessels, count);
  creditItemsAndLiquids({
    env,
    s,
    items: variant.items,
    pourableLiquids: variant.pourableLiquids,
    sealedFilledVessels: variant.sealedFilledVessels,
    multiplier: count,
  });
  creditEmptyVesselDeltas(env, s, variant.emptyVessels, count);
  applyVariantFurniture({ env, s, list: variant.removableFurniture, prefix: FURN_REM_PFX, multiplier: count });
  applyVariantFurniture({ env, s, list: variant.fixedFurniture, prefix: FURN_FIX_PFX, multiplier: count });
  creditVariantWorldDeltas(env, s, variant, count);
  syncUnlockedConditionals(env, s);
  return enqueueVariantChildGroups(env, s, variant.childGroups, count);
};

const commitLockedDrawsForGroup = (
  env: InternalEnv,
  s: SearchState,
  groupId: string,
  locked: ReadonlyMap<number, number>,
): boolean => {
  const group = env.world.placementChoiceGroups.get(groupId);
  if (!group) {
    return false;
  }
  let rem = s.pendingGroupCounts.get(groupId) ?? 0;
  for (const [vIdx, minCount] of locked) {
    const have = getChoiceCount(s, groupId, vIdx);
    const need = Math.max(0, minCount - have);
    if (need <= 0) {
      continue;
    }
    if (vIdx < 0 || vIdx >= group.variants.length || need > rem || need > remainingVariantCap(s, group, vIdx)) {
      return false;
    }
    rem -= need;
    if (rem <= 0) {
      s.pendingGroupCounts.delete(groupId);
    } else {
      s.pendingGroupCounts.set(groupId, rem);
    }
    if (!applyVariantPick({ env, s, groupId, variantIdx: vIdx, variant: group.variants[vIdx]!, count: need })) {
      return false;
    }
  }
  return true;
};

const pushMergedSealedFilledVessel = (list: BrokenFilledVesselState[], entry: BrokenFilledVesselState): void => {
  const existing = list.find(
    (b) => b.item === entry.item && b.liquid === entry.liquid && b.volumeMicrolitres === entry.volumeMicrolitres,
  );
  if (existing) {
    existing.remainingCount = addBounded(existing.remainingCount, entry.remainingCount);
  } else {
    list.push({ ...entry });
  }
};

const seedDirectSealedFilledVessels = (env: InternalEnv, out: BrokenFilledVesselState[]): void => {
  const { world, cone } = env;
  for (const [itemId, entries] of world.directSealedFilledVessels) {
    for (const e of entries) {
      if (
        e.count > 0 &&
        e.volumeMicrolitres > EPSILON &&
        (cone.coneItems.has(itemId) || cone.coneLiquids.has(e.liquid))
      ) {
        pushMergedSealedFilledVessel(out, {
          item: e.item,
          liquid: e.liquid,
          volumeMicrolitres: e.volumeMicrolitres,
          remainingCount: e.count,
        });
      }
    }
  }
};

const seedReplenishingCraftedSealedFilledVessels = (env: InternalEnv, out: BrokenFilledVesselState[]): void => {
  const { index, state, cone } = env;
  for (const [vId, initLiq] of index.initialLiquidByVessel) {
    const isReplCrafted =
      state.replenishingCraftedSealedFilledVessels === undefined
        ? state.replenishingItems.has(vId) && state.replenishingLiquids.has(initLiq)
        : state.replenishingCraftedSealedFilledVessels.has(vId);
    if (!isReplCrafted) {
      continue;
    }
    const vessel = index.registry.items.get(vId)?.vessel;
    if (
      vessel &&
      vessel.pour === undefined &&
      vessel.initialContents.kind === 'filled' &&
      vessel.initialContents.volumeMicrolitres > EPSILON &&
      (cone.coneItems.has(vId) || cone.coneLiquids.has(initLiq))
    ) {
      pushMergedSealedFilledVessel(out, {
        item: vId,
        liquid: initLiq,
        volumeMicrolitres: vessel.initialContents.volumeMicrolitres,
        remainingCount: Number.POSITIVE_INFINITY,
      });
    }
  }
};

const syncSeededLiquidStock = (params: {
  readonly coneLiquids: ReadonlySet<string>;
  readonly pourableLiquids: ReadonlyMap<string, number>;
  readonly infinitePourableLiquids: ReadonlySet<string>;
  readonly vehicleTankLiquids: ReadonlyMap<string, number>;
  readonly sealedFilledVessels: readonly BrokenFilledVesselState[];
  readonly stock: Map<string, number>;
}): void => {
  const { coneLiquids, pourableLiquids, infinitePourableLiquids, vehicleTankLiquids, sealedFilledVessels, stock } =
    params;
  const touchedLiquids = new Set<string>(coneLiquids);
  for (const sfv of sealedFilledVessels) {
    touchedLiquids.add(sfv.liquid);
  }
  for (const liq of vehicleTankLiquids.keys()) {
    touchedLiquids.add(liq);
  }
  for (const liq of touchedLiquids) {
    let sealed = 0;
    for (const sfv of sealedFilledVessels) {
      if (sfv.liquid === liq && sfv.remainingCount > 0 && sfv.volumeMicrolitres > EPSILON) {
        sealed = addBounded(
          sealed,
          scaleAmount(sfv.volumeMicrolitres, sfv.remainingCount, MAX_LIQUID_MICROLITRES),
          MAX_LIQUID_MICROLITRES,
        );
      }
    }
    const pour = infinitePourableLiquids.has(liq) ? Number.POSITIVE_INFINITY : (pourableLiquids.get(liq) ?? 0);
    const total = addBounded(
      addBounded(pour, vehicleTankLiquids.get(liq) ?? 0, MAX_LIQUID_MICROLITRES),
      sealed,
      MAX_LIQUID_MICROLITRES,
    );
    if (total > EPSILON) {
      stock.set(`${LIQ_PFX}${liq}`, total);
    }
  }
};

const seedInitialDirectLiquidMaps = (
  env: InternalEnv,
): {
  readonly pourableLiquids: Map<string, number>;
  readonly infinitePourableLiquids: Set<string>;
  readonly vehicleTankLiquids: Map<string, number>;
  readonly vehicleTankOverflow: VehicleTankOverflowState[];
} => {
  const { index, world, state, cone } = env;
  const replPourable = state.replenishingPourableLiquids ?? state.replenishingLiquids;
  const pourableLiquids = new Map<string, number>();
  const infinitePourableLiquids = new Set<string>();
  const vehicleTankLiquids = new Map<string, number>();
  const vehicleTankOverflow: VehicleTankOverflowState[] = [];
  for (const liq of cone.coneLiquids) {
    if (
      replPourable.has(liq) ||
      (world.directPourableLiquidVolumeMicrolitres.get(liq) ?? 0) === Number.POSITIVE_INFINITY
    ) {
      infinitePourableLiquids.add(liq);
    }
    const finiteVol = world.directFinitePourableLiquidVolumeMicrolitres.get(liq) ?? 0;
    if (finiteVol > EPSILON && Number.isFinite(finiteVol)) {
      pourableLiquids.set(liq, finiteVol);
    }
  }
  for (const vIdx of cone.coneVehicleOutcomes) {
    const veh = world.vehicles[vIdx];
    if (!veh || veh.count <= 0) {
      continue;
    }
    creditVehicleInitTankEntries({
      vIdx,
      plan: cachedVehicleFittingPlan(index, veh),
      count: veh.count,
      vehicleTankLiquids,
      vehicleTankOverflow,
    });
  }
  return { pourableLiquids, infinitePourableLiquids, vehicleTankLiquids, vehicleTankOverflow };
};

const seedInitialItemAndLiquidStock = (
  env: InternalEnv,
  stock: Map<string, number>,
): {
  readonly pourableLiquids: Map<string, number>;
  readonly infinitePourableLiquids: Set<string>;
  readonly vehicleTankLiquids: Map<string, number>;
  readonly vehicleTankOverflow: VehicleTankOverflowState[];
  readonly sealedFilledVessels: BrokenFilledVesselState[];
} => {
  const { world, state, cone } = env;
  for (const itemId of cone.coneItems) {
    const cap = state.replenishingItems.has(itemId)
      ? Number.POSITIVE_INFINITY
      : (world.directFiniteItemCaps.get(itemId) ?? 0);
    if (cap > 0) {
      stock.set(`${ITEM_PFX}${itemId}`, cap);
    }
  }
  const { pourableLiquids, infinitePourableLiquids, vehicleTankLiquids, vehicleTankOverflow } =
    seedInitialDirectLiquidMaps(env);
  const sealedFilledVessels: BrokenFilledVesselState[] = [];
  seedDirectSealedFilledVessels(env, sealedFilledVessels);
  seedReplenishingCraftedSealedFilledVessels(env, sealedFilledVessels);
  syncSeededLiquidStock({
    coneLiquids: cone.coneLiquids,
    pourableLiquids,
    infinitePourableLiquids,
    vehicleTankLiquids,
    sealedFilledVessels,
    stock,
  });
  return { pourableLiquids, infinitePourableLiquids, vehicleTankLiquids, vehicleTankOverflow, sealedFilledVessels };
};

const seedInitialFurnitureStock = (env: InternalEnv, stock: Map<string, number>): void => {
  const { index, world, cone } = env;
  for (const furnId of cone.coneFurniture) {
    const placed = world.directPlacedFurnitureCounts.get(furnId) ?? 0;
    const dest = Math.min(placed, world.directDestructibleFurnitureCounts.get(furnId) ?? 0);
    const ess = Math.max(0, placed - dest);
    const rem = Math.min(dest, world.directRemovableFurnitureCounts.get(furnId) ?? 0);
    const fix = Math.max(0, dest - rem);
    if (ess > 0) {
      stock.set(`${FURN_ESS_PFX}${furnId}`, ess);
    }
    if (rem > 0) {
      stock.set(`${FURN_REM_PFX}${furnId}`, rem);
    }
    if (fix > 0) {
      stock.set(`${FURN_FIX_PFX}${furnId}`, fix);
    }
  }
  for (const furnId of cone.housingFurniture) {
    const dest = world.directDestructibleFurnitureCounts.get(furnId) ?? 0;
    if (dest > 0) {
      creditFurnitureHousingSlots(index, stock, furnId, dest);
    }
  }
};

const seedInitialSingleVehicleStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly cone: ConeData;
  readonly stock: Map<string, number>;
  readonly vIdx: number;
  readonly veh: WorldSources['vehicles'][number];
}): void => {
  const { index, cone, stock, vIdx, veh } = params;
  if (veh.count <= 0) {
    return;
  }
  if (cone.coneVehicleOutcomes.has(vIdx)) {
    stock.set(`${VEH_OUTCOME_PFX}${vIdx}`, veh.count);
  }
  for (const fit of cachedVehicleFittingPlan(index, veh)) {
    const vKey = `${VEH_PFX}${vIdx}:${fit.id}`;
    if (fit.removable && cone.coneVehicleKeys.has(vKey)) {
      stock.set(vKey, veh.count);
    }
  }
};

const seedInitialVehicleAndActorStock = (env: InternalEnv, stock: Map<string, number>): void => {
  const { index, world, cone } = env;
  for (let vIdx = 0; vIdx < world.vehicles.length; vIdx += 1) {
    seedInitialSingleVehicleStock({ index, cone, stock, vIdx, veh: world.vehicles[vIdx]! });
  }
  for (const actorId of cone.coneActorDamageIds) {
    const cnt = world.replenishingActors.has(actorId)
      ? Number.POSITIVE_INFINITY
      : (world.directActorDamageCounts.get(actorId) ?? 0);
    if (cnt > 0) {
      stock.set(`${ACTOR_PFX}${actorId}`, cnt);
    }
  }
};

const seedDirectSetUnitStock = (
  coneSet: ReadonlySet<string>,
  directSet: ReadonlySet<string>,
  prefix: string,
  stock: Map<string, number>,
): void => {
  for (const id of coneSet) {
    if (directSet.has(id)) {
      stock.set(`${prefix}${id}`, 1);
    }
  }
};

const seedDirectCountMapStock = (
  coneSet: ReadonlySet<string>,
  counts: ReadonlyMap<string, number>,
  prefix: string,
  stock: Map<string, number>,
): void => {
  for (const id of coneSet) {
    const cnt = counts.get(id) ?? 0;
    if (cnt > 0) {
      stock.set(`${prefix}${id}`, cnt);
    }
  }
};

const seedInitialWorldObjectStock = (env: InternalEnv, stock: Map<string, number>): void => {
  const { world, cone } = env;
  seedDirectCountMapStock(cone.coneBoardings, world.directPlacedBoardingCounts, BOARD_PFX, stock);
  seedDirectSetUnitStock(cone.coneDoorLocks, world.directPlacedDoorLocks, LOCK_PFX, stock);
  seedDirectCountMapStock(
    cone.coneLockedDoorFurniture,
    world.directPlacedLockedDoorFurnitureCounts,
    LOCKFURN_PFX,
    stock,
  );
  seedDirectCountMapStock(cone.coneLockedKeyedDoors, world.directPlacedLockedKeyedDoorCounts, LOCKKEYED_PFX, stock);
  seedDirectCountMapStock(cone.coneUnlockedKeyedDoors, world.directPlacedUnlockedKeyedDoorCounts, UKDOOR_PFX, stock);
  for (const blockId of cone.coneBlocks) {
    if (world.directPlacedBlocks.has(blockId)) {
      stock.set(`${BLOCK_PFX}${blockId}`, Number.POSITIVE_INFINITY);
    }
  }
  seedInitialVehicleAndActorStock(env, stock);
};

const appendUnbinnedZeroChargeCells = (params: {
  readonly cDef: NonNullable<ItemDef['consumable']>;
  readonly stock: ReadonlyMap<string, number>;
  readonly damagedItems: ReadonlyMap<string, readonly DamagedItemBin[]>;
  readonly pristineItems: ReadonlyMap<string, number>;
  readonly consumableCells: Map<string, ConsumableCellBin[]>;
  readonly cId: string;
  readonly binnedCount: number;
  readonly binnedPristine: number;
}): void => {
  const { cDef, stock, damagedItems, pristineItems, consumableCells, cId, binnedCount, binnedPristine } = params;
  const dmgList = damagedItems.get(cId);
  const totalHave = stock.get(`${ITEM_PFX}${cId}`) ?? 0;
  const needed = hasInfiniteDamagedBin(dmgList)
    ? explicitPristineItemCount(totalHave, dmgList, pristineItems, cId)
    : totalHave;
  const binned = hasInfiniteDamagedBin(dmgList) ? binnedPristine : binnedCount;
  if (needed > binned) {
    addCellBin({
      map: consumableCells,
      itemId: cId,
      count: needed === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : needed - binned,
      charge: 0,
      ...(cDef.rechargeable ? { energyMicrojoules: 0 } : {}),
      keepZero: true,
    });
  }
};

const seedConsumableCellBinsFromSource = (params: {
  readonly env: InternalEnv;
  readonly sourceBins: readonly ConsumableCellBin[] | undefined;
  readonly stock: ReadonlyMap<string, number>;
  readonly damagedItems: ReadonlyMap<string, readonly DamagedItemBin[]>;
  readonly pristineItems: ReadonlyMap<string, number>;
  readonly consumableCells: Map<string, ConsumableCellBin[]>;
  readonly cId: string;
}): void => {
  const { env, sourceBins, stock, damagedItems, pristineItems, consumableCells, cId } = params;
  const { index, state } = env;
  const cDef = index.registry.items.get(cId)?.consumable;
  if (!cDef) {
    return;
  }
  const keepZero = Boolean(cDef.rechargeable) || index.furnitureAcceptingPart.has(cId);
  let binnedCount = 0;
  let binnedPristine = 0;
  for (const bin of sourceBins ?? []) {
    addCellBin({
      map: consumableCells,
      itemId: cId,
      count: bin.count,
      charge: bin.charge,
      energyMicrojoules: bin.energyMicrojoules,
      condition: bin.condition,
      maxCondition: bin.maxCondition,
      maxInclusive: bin.maxInclusive,
      conditionSupport: bin.conditionSupport,
      keepZero,
    });
    binnedCount = addBounded(binnedCount, bin.count);
    if (cellBinIsPristine(bin)) {
      binnedPristine = addBounded(binnedPristine, bin.count);
    }
  }
  if (state.replenishingFactoryFullCells.has(cId)) {
    const capEnergy = batteryCapacityMicrojoules(index.registry, cId);
    addCellBin({
      map: consumableCells,
      itemId: cId,
      count: Number.POSITIVE_INFINITY,
      charge: cDef.capacity,
      ...(capEnergy === undefined ? {} : { energyMicrojoules: capEnergy }),
      keepZero,
    });
    return;
  }
  if (keepZero) {
    appendUnbinnedZeroChargeCells({
      cDef,
      stock,
      damagedItems,
      pristineItems,
      consumableCells,
      cId,
      binnedCount,
      binnedPristine,
    });
  }
};

const seedConsumableCellBinsForItem = (params: {
  readonly env: InternalEnv;
  readonly stock: ReadonlyMap<string, number>;
  readonly damagedItems: ReadonlyMap<string, readonly DamagedItemBin[]>;
  readonly pristineItems: ReadonlyMap<string, number>;
  readonly consumableCells: Map<string, ConsumableCellBin[]>;
  readonly cId: string;
}): void =>
  seedConsumableCellBinsFromSource({
    ...params,
    sourceBins: params.env.world.directConsumableCellBins.get(params.cId),
  });

const seedInitialConsumableCells = (
  env: InternalEnv,
  stock: ReadonlyMap<string, number>,
  damagedItems: ReadonlyMap<string, readonly DamagedItemBin[]>,
  pristineItems: ReadonlyMap<string, number>,
): Map<string, ConsumableCellBin[]> => {
  const consumableCells = new Map<string, ConsumableCellBin[]>();
  for (const cId of env.cone.coneConsumables) {
    seedConsumableCellBinsForItem({ env, stock, damagedItems, pristineItems, consumableCells, cId });
  }
  return consumableCells;
};

interface MachinePowerSummary {
  readonly genFuel: readonly (readonly [string, number])[];
  readonly batWh: readonly (readonly [string, number])[];
  readonly protectedFurniture: readonly string[];
  readonly protectedCrafted: readonly string[];
  readonly protectedServiceParts: readonly string[];
  readonly protectedServiceQualities: readonly string[];
  readonly dedupedForDeficit: readonly PowerGridWitness[];
}

const machinePowerSummaryCache = new WeakMap<PowerEvaluation, Map<string, MachinePowerSummary>>();

const collectNodePowerEntry = (
  genFuel: Map<string, number>,
  batWh: Map<string, number>,
  n: PowerGridWitness['nodes'][number],
): void => {
  if (n.device.kind === 'generator' && !genFuel.has(n.id)) {
    genFuel.set(n.id, n.fuelLitres);
  } else if (n.device.kind === 'battery' && !batWh.has(n.id)) {
    batWh.set(n.id, n.device.capacityWh * n.storedShare);
  }
};

const witnessDeficitDedupKey = (w: PowerGridWitness): string => {
  const meta = compiledWitnessMeta(w);
  const excl = w.exclusiveChoices
    .map((c) => `${c.group}:${c.variant}:${c.minCount ?? 1}`)
    .sort(compareCodeUnits)
    .join(',');
  const reqs = [...meta.reqCounts]
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  const nodes = [...meta.nodeCounts]
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  const svc = w.requiredServiceNodes
    .map((sn) => `${sn.nodeId}=${sn.parts.join('+')}`)
    .sort(compareCodeUnits)
    .join(';');
  const liqs = [...w.tankLiquids].sort(compareCodeUnits).join(',');
  return `${w.cablesNeeded}|${excl}|${reqs}|${nodes}|${svc}|${liqs}`;
};

const recordWitnessSummaryFields = (
  w: PowerGridWitness,
  acc: {
    readonly genFuel: Map<string, number>;
    readonly batWh: Map<string, number>;
    readonly protectedFurniture: Set<string>;
    readonly protectedCrafted: Set<string>;
    readonly protectedServiceParts: Set<string>;
    readonly protectedServiceQualities: Set<string>;
  },
): void => {
  for (const n of w.nodes) {
    collectNodePowerEntry(acc.genFuel, acc.batWh, n);
    acc.protectedFurniture.add(n.furniture);
  }
  for (const pool of w.helperPools) {
    for (const cand of pool.candidateMembers) {
      for (const n of cand) {
        collectNodePowerEntry(acc.genFuel, acc.batWh, n);
      }
    }
  }
  for (const ent of w.requiredCraftedEntities) {
    acc.protectedCrafted.add(ent);
  }
  for (const sn of w.requiredServiceNodes) {
    for (const partId of sn.parts) {
      acc.protectedServiceParts.add(partId);
    }
    for (const q of Object.keys(sn.qualities)) {
      acc.protectedServiceQualities.add(q);
    }
  }
};

const getMachinePowerSummary = (state: ConstructiveClosureView, mId: string): MachinePowerSummary => {
  let byMachine = machinePowerSummaryCache.get(state.power);
  if (!byMachine) {
    byMachine = new Map();
    machinePowerSummaryCache.set(state.power, byMachine);
  }
  const cached = byMachine.get(mId);
  if (cached) {
    return cached;
  }
  const genFuel = new Map<string, number>();
  const batWh = new Map<string, number>();
  const protectedFurniture = new Set<string>();
  const protectedCrafted = new Set<string>();
  const protectedServiceParts = new Set<string>();
  const protectedServiceQualities = new Set<string>();
  const bestByDeficitKey = new Map<string, PowerGridWitness>();
  for (const w of witnessesForFurniture(state, mId)) {
    recordWitnessSummaryFields(w, {
      genFuel,
      batWh,
      protectedFurniture,
      protectedCrafted,
      protectedServiceParts,
      protectedServiceQualities,
    });
    const dk = witnessDeficitDedupKey(w);
    const prev = bestByDeficitKey.get(dk);
    if (!prev || w.maxCoverGameSeconds > prev.maxCoverGameSeconds) {
      bestByDeficitKey.set(dk, w);
    }
  }
  const summary: MachinePowerSummary = {
    genFuel: [...genFuel.entries()],
    batWh: [...batWh.entries()],
    protectedFurniture: [...protectedFurniture],
    protectedCrafted: [...protectedCrafted],
    protectedServiceParts: [...protectedServiceParts],
    protectedServiceQualities: [...protectedServiceQualities],
    dedupedForDeficit: [...bestByDeficitKey.values()],
  };
  byMachine.set(mId, summary);
  return summary;
};

const seedInitialPowerResources = (
  env: InternalEnv,
): { readonly powerGenFuel: Map<string, number>; readonly powerBatWh: Map<string, number> } => {
  const { state, cone } = env;
  const powerGenFuel = new Map<string, number>();
  const powerBatWh = new Map<string, number>();
  for (const mId of cone.coneMachines) {
    const summary = getMachinePowerSummary(state, mId);
    for (const [id, fuel] of summary.genFuel) {
      if (cone.conePowerGenIds.has(id) && !powerGenFuel.has(id)) {
        powerGenFuel.set(id, fuel);
      }
    }
    for (const [id, wh] of summary.batWh) {
      if (cone.conePowerBatIds.has(id) && !powerBatWh.has(id)) {
        powerBatWh.set(id, wh);
      }
    }
  }
  return { powerGenFuel, powerBatWh };
};

const seedInitialBrokenFilledVessels = (env: InternalEnv): BrokenFilledVesselState[] => {
  const { world, cone } = env;
  const out: BrokenFilledVesselState[] = [];
  for (const entries of world.directBrokenFilledVessels.values()) {
    for (const e of entries) {
      if (e.count > 0 && e.volumeMicrolitres > 0 && (cone.coneLiquids.has(e.liquid) || cone.coneItems.has(e.item))) {
        out.push({
          item: e.item,
          liquid: e.liquid,
          volumeMicrolitres: e.volumeMicrolitres,
          remainingCount: e.count,
        });
      }
    }
  }
  return out;
};

const seedInitialEmbeddedDonors = (env: InternalEnv): EmbeddedDonorState[] => {
  const { world, cone } = env;
  const embeddedDonors: EmbeddedDonorState[] = [];
  for (const [itemId, donors] of world.directEmbeddedCraftedDonors) {
    for (const donor of donors) {
      if (
        donor.count > 0 &&
        (cone.embeddedDonorItems.has(itemId) || donor.liquids.some((l) => cone.coneLiquids.has(l.liquid)))
      ) {
        embeddedDonors.push({
          item: itemId,
          remainingCount: donor.count,
          liquids: donor.liquids,
          burnShare: donor.burnShare,
          ...(donor.vesselFill ? { vesselFill: { ...donor.vesselFill } } : {}),
        });
      }
    }
  }
  return embeddedDonors;
};

const seedInitialDamagedTargets = (
  env: InternalEnv,
): {
  readonly damagedItems: Map<string, DamagedItemBin[]>;
  readonly damagedFurniture: Map<string, DamagedTargetBin[]>;
} => {
  const { index, world, cone } = env;
  const damagedItems = new Map<string, DamagedItemBin[]>();
  for (const itemId of cone.coneDamagedItems) {
    for (const bin of world.directDamagedItemBins.get(itemId) ?? []) {
      addDamagedItemBin(damagedItems, itemId, bin);
    }
  }
  const damagedFurniture = new Map<string, DamagedTargetBin[]>();
  for (const fId of cone.coneDamagedFurniture) {
    const def = index.registry.furniture.get(fId);
    if (def && def.breach.durability > 0) {
      for (const bin of world.directDamagedFurnitureBins.get(fId) ?? []) {
        addDamagedTargetBin({
          map: damagedFurniture,
          id: fId,
          count: bin.count,
          damage: bin.wear * def.breach.durability,
          durability: def.breach.durability,
        });
      }
    }
  }
  return { damagedItems, damagedFurniture };
};

const seedInitialPendingSources = (
  env: InternalEnv,
): { readonly rolls: Map<string, number>; readonly pendingGroupCounts: Map<string, number> } => {
  const rolls = new Map<string, number>();
  const pendingGroupCounts = new Map<string, number>();
  if (env.directOnly) {
    return { rolls, pendingGroupCounts };
  }
  for (const [bId, ref] of env.relevantBudgets) {
    if (ref.budget.initialRolls > 0) {
      rolls.set(bId, ref.budget.initialRolls);
    }
  }
  for (const [gId, ref] of env.relevantGroups) {
    if (ref.group.root) {
      pendingGroupCounts.set(gId, ref.group.initialCount ?? 1);
    }
  }
  return { rolls, pendingGroupCounts };
};

const setPositiveStock = (stock: Map<string, number>, key: string, value: number, threshold = 0): void => {
  if (value > threshold) {
    stock.set(key, value);
  }
};

const seedOverrideFurnitureStock = (
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
  stock: Map<string, number>,
): void => {
  for (const furnId of cone.coneFurniture) {
    setPositiveStock(stock, `${FURN_ESS_PFX}${furnId}`, override.essentialFurniture.get(furnId) ?? 0);
    setPositiveStock(stock, `${FURN_REM_PFX}${furnId}`, override.removableFurniture.get(furnId) ?? 0);
    setPositiveStock(stock, `${FURN_FIX_PFX}${furnId}`, override.fixedFurniture.get(furnId) ?? 0);
    setPositiveStock(stock, `${PROD_FURN_PFX}${furnId}`, override.producedFurniture.get(furnId) ?? 0);
  }
};

const collectOverrideSealedFilledVessels = (
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
): BrokenFilledVesselState[] => {
  const sealedFilledVessels: BrokenFilledVesselState[] = [];
  for (const sfv of override.sealedFilledVessels ?? []) {
    if (
      sfv.remainingCount > 0 &&
      sfv.volumeMicrolitres > EPSILON &&
      (cone.coneItems.has(sfv.item) || cone.coneLiquids.has(sfv.liquid))
    ) {
      sealedFilledVessels.push({ ...sfv });
    }
  }
  return sealedFilledVessels;
};

const vtoEntryInConstructiveCone = (
  cone: ConeData,
  e: { readonly tankKey: string; readonly liquid: string },
): boolean => {
  if (cone.coneLiquids.has(e.liquid) || cone.coneVehicleKeys.has(`${VEH_PFX}${e.tankKey}`)) {
    return true;
  }
  const sep = e.tankKey.indexOf(':');
  return sep > 0 && cone.coneVehicleOutcomes.has(Number(e.tankKey.slice(0, sep)));
};

const seedOverrideVehicleTankLiquids = (
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
  vehicleTankLiquids: Map<string, number>,
  vehicleTankOverflow: VehicleTankOverflowState[],
): void => {
  if (override.vehicleTankOverflow === undefined) {
    for (const liq of cone.coneLiquids) {
      const vVol = override.vehicleTankLiquids?.get(liq) ?? 0;
      if (vVol > EPSILON) {
        vehicleTankLiquids.set(liq, vVol);
      }
    }
    return;
  }
  for (const e of override.vehicleTankOverflow) {
    if (e.remainingCount > 0 && e.volumeMicrolitres > EPSILON && vtoEntryInConstructiveCone(cone, e)) {
      vehicleTankOverflow.push({ ...e });
      const totalVol = scaleAmount(e.volumeMicrolitres, e.remainingCount, MAX_LIQUID_MICROLITRES);
      vehicleTankLiquids.set(
        e.liquid,
        addBounded(vehicleTankLiquids.get(e.liquid) ?? 0, totalVol, MAX_LIQUID_MICROLITRES),
      );
    }
  }
};

const seedOverrideLiquidMaps = (
  env: InternalEnv,
  override: ResidualWorldPoolSnapshot,
): {
  readonly pourableLiquids: Map<string, number>;
  readonly infinitePourableLiquids: Set<string>;
  readonly vehicleTankLiquids: Map<string, number>;
  readonly vehicleTankOverflow: VehicleTankOverflowState[];
} => {
  const { state, cone } = env;
  const replPourable = state.replenishingPourableLiquids ?? state.replenishingLiquids;
  const pourableLiquids = new Map<string, number>();
  const infinitePourableLiquids = new Set<string>();
  const vehicleTankLiquids = new Map<string, number>();
  const vehicleTankOverflow: VehicleTankOverflowState[] = [];
  for (const liq of cone.coneLiquids) {
    const raw =
      override.pourableLiquids?.get(liq) ??
      (override.pourableLiquids === undefined ? (override.liquids.get(liq) ?? 0) : 0);
    if (replPourable.has(liq) || override.infinitePourableLiquids?.has(liq) || raw === Number.POSITIVE_INFINITY) {
      infinitePourableLiquids.add(liq);
    }
    if (Number.isFinite(raw) && raw > EPSILON) {
      pourableLiquids.set(liq, raw);
    }
  }
  seedOverrideVehicleTankLiquids(cone, override, vehicleTankLiquids, vehicleTankOverflow);
  return { pourableLiquids, infinitePourableLiquids, vehicleTankLiquids, vehicleTankOverflow };
};

const seedOverrideItemLiquidAndFurnStock = (
  env: InternalEnv,
  override: ResidualWorldPoolSnapshot,
  stock: Map<string, number>,
): {
  readonly pourableLiquids: Map<string, number>;
  readonly infinitePourableLiquids: Set<string>;
  readonly vehicleTankLiquids: Map<string, number>;
  readonly vehicleTankOverflow: VehicleTankOverflowState[];
  readonly sealedFilledVessels: BrokenFilledVesselState[];
  readonly freedSealedEmpty: Map<string, number>;
  readonly repairedBrokenFilled: Set<string>;
} => {
  const { state, cone } = env;
  for (const itemId of cone.coneItems) {
    const cap = state.replenishingItems.has(itemId) ? Number.POSITIVE_INFINITY : (override.items.get(itemId) ?? 0);
    setPositiveStock(stock, `${ITEM_PFX}${itemId}`, cap);
  }
  const freedSealedEmpty = new Map<string, number>(override.freedSealedEmpty ?? []);
  const repairedBrokenFilled = new Set<string>(override.repairedBrokenFilled ?? []);
  const { pourableLiquids, infinitePourableLiquids, vehicleTankLiquids, vehicleTankOverflow } = seedOverrideLiquidMaps(
    env,
    override,
  );
  const sealedFilledVessels = collectOverrideSealedFilledVessels(cone, override);
  syncSeededLiquidStock({
    coneLiquids: cone.coneLiquids,
    pourableLiquids,
    infinitePourableLiquids,
    vehicleTankLiquids,
    sealedFilledVessels,
    stock,
  });
  seedOverrideFurnitureStock(cone, override, stock);
  return {
    pourableLiquids,
    infinitePourableLiquids,
    vehicleTankLiquids,
    vehicleTankOverflow,
    sealedFilledVessels,
    freedSealedEmpty,
    repairedBrokenFilled,
  };
};

const seedOverrideHousingStock = (
  index: StaticReachabilityIndex,
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
  stock: Map<string, number>,
): void => {
  for (const furnId of cone.housingFurniture) {
    const bp = index.partBlueprintByFurniture.get(furnId);
    for (const slot of bp?.slots ?? []) {
      setPositiveStock(
        stock,
        `${SLOT_PFX}${furnId}:${slot.id}`,
        override.housingSlots.get(`${furnId}:${slot.id}`) ?? 0,
      );
    }
    if ((bp?.failure?.among.length ?? 0) >= 2) {
      setPositiveStock(stock, `${HOUSING_FAIL_PFX}${furnId}`, override.housingFailBudgets.get(furnId) ?? 0);
      setPositiveStock(stock, `${HOUSING_INTACT_PFX}${furnId}`, override.housingIntactBudgets.get(furnId) ?? 0);
    }
  }
};

const countOverrideCommittedVehicles = (
  world: WorldSources,
  committedChoiceCounts: ReadonlyMap<string, number>,
  specKey: string,
): number => {
  let added = 0;
  for (const [k, cnt] of committedChoiceCounts) {
    if (cnt <= 0) {
      continue;
    }
    const sep = k.indexOf('\0');
    const variant = world.placementChoiceGroups.get(k.slice(0, sep))?.variants[Number(k.slice(sep + 1))];
    for (const ve of variant?.vehicles ?? []) {
      if (ve.specKey === specKey && ve.count > 0) {
        added = addBounded(added, scaleAmount(ve.count, cnt));
      }
    }
  }
  return added;
};

const seedOverrideVehicleOutcomes = (
  world: WorldSources,
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
  stock: Map<string, number>,
): void => {
  for (const vIdx of cone.coneVehicleOutcomes) {
    const veh = world.vehicles[vIdx];
    const total = veh
      ? addBounded(veh.count, countOverrideCommittedVehicles(world, override.committedChoiceCounts, veh.specKey))
      : 0;
    setPositiveStock(stock, `${VEH_OUTCOME_PFX}${vIdx}`, total);
  }
};

const addMatchingConeIds = (
  coneSet: ReadonlySet<string>,
  source: Iterable<string> | undefined,
  out: Set<string>,
): void => {
  for (const id of source ?? []) {
    if (coneSet.has(id)) {
      out.add(id);
    }
  }
};

const seedOverridePlacedDoorLocks = (
  world: WorldSources,
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
  stock: Map<string, number>,
): void => {
  const locks = new Set<string>();
  addMatchingConeIds(cone.coneDoorLocks, world.directPlacedDoorLocks, locks);
  for (const [k, cnt] of override.committedChoiceCounts) {
    if (cnt <= 0) {
      continue;
    }
    const sep = k.indexOf('\0');
    const variant = world.placementChoiceGroups.get(k.slice(0, sep))?.variants[Number(k.slice(sep + 1))];
    addMatchingConeIds(cone.coneDoorLocks, variant?.doorLocks, locks);
  }
  for (const lockId of locks) {
    stock.set(`${LOCK_PFX}${lockId}`, 1);
  }
};

const addMatchingConeCounts = (
  coneSet: ReadonlySet<string>,
  ids: Iterable<string> | undefined,
  delta: number,
  counts: Map<string, number>,
): void => {
  for (const id of ids ?? []) {
    if (coneSet.has(id)) {
      counts.set(id, addBounded(counts.get(id) ?? 0, delta));
    }
  }
};

const addCommittedChoiceDoorCounts = (params: {
  readonly world: WorldSources;
  readonly cone: ConeData;
  readonly committedChoiceCounts: ReadonlyMap<string, number>;
  readonly lockedCounts: Map<string, number>;
  readonly lockedKeyedCounts: Map<string, number>;
  readonly unlockedCounts: Map<string, number>;
}): void => {
  const { world, cone, committedChoiceCounts, lockedCounts, lockedKeyedCounts, unlockedCounts } = params;
  for (const [k, cnt] of committedChoiceCounts) {
    if (cnt <= 0) {
      continue;
    }
    const sep = k.indexOf('\0');
    const variant = world.placementChoiceGroups.get(k.slice(0, sep))?.variants[Number(k.slice(sep + 1))];
    addMatchingConeCounts(cone.coneLockedDoorFurniture, variant?.lockedDoorFurniture, cnt, lockedCounts);
    addMatchingConeCounts(cone.coneLockedKeyedDoors, variant?.lockedKeyedDoors, cnt, lockedKeyedCounts);
    addMatchingConeCounts(cone.coneUnlockedKeyedDoors, variant?.unlockedKeyedDoors, cnt, unlockedCounts);
  }
};

const applyClampedOverrideDoorCountsToStock = (
  stock: Map<string, number>,
  lockedCounts: ReadonlyMap<string, number>,
  lockedKeyedCounts: ReadonlyMap<string, number>,
  unlockedCounts: ReadonlyMap<string, number>,
): void => {
  for (const [furnId, cnt] of lockedCounts) {
    const clamped = Math.min(cnt, furnCount(stock, furnId));
    setPositiveStock(stock, `${LOCKFURN_PFX}${furnId}`, clamped);
  }
  for (const [lkDoor, cnt] of lockedKeyedCounts) {
    const sep = lkDoor.indexOf('\0');
    const fId = sep > 0 ? lkDoor.slice(0, sep) : '';
    const clamped = fId ? Math.min(cnt, furnCount(stock, fId)) : cnt;
    setPositiveStock(stock, `${LOCKKEYED_PFX}${lkDoor}`, clamped);
  }
  for (const [ukDoor, cnt] of unlockedCounts) {
    const sep = ukDoor.indexOf('\0');
    const fId = sep > 0 ? ukDoor.slice(0, sep) : '';
    const standing = fId ? furnCount(stock, fId) : cnt;
    const usedLocked = fId ? (stock.get(`${LOCKFURN_PFX}${fId}`) ?? 0) : 0;
    const clamped = Math.min(cnt, Math.max(0, standing - usedLocked));
    setPositiveStock(stock, `${UKDOOR_PFX}${ukDoor}`, clamped);
  }
};

const seedClampedOverrideDoorFurnitureCounts = (
  world: WorldSources,
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
  stock: Map<string, number>,
): void => {
  const lockedCounts = new Map<string, number>();
  const lockedKeyedCounts = new Map<string, number>();
  const unlockedCounts = new Map<string, number>();
  for (const furnId of cone.coneLockedDoorFurniture) {
    const cnt = world.directPlacedLockedDoorFurnitureCounts.get(furnId) ?? 0;
    if (cnt > 0) {
      lockedCounts.set(furnId, cnt);
    }
  }
  for (const lkDoor of cone.coneLockedKeyedDoors) {
    const cnt = world.directPlacedLockedKeyedDoorCounts.get(lkDoor) ?? 0;
    if (cnt > 0) {
      lockedKeyedCounts.set(lkDoor, cnt);
    }
  }
  for (const ukDoor of cone.coneUnlockedKeyedDoors) {
    const cnt = world.directPlacedUnlockedKeyedDoorCounts.get(ukDoor) ?? 0;
    if (cnt > 0) {
      unlockedCounts.set(ukDoor, cnt);
    }
  }
  addCommittedChoiceDoorCounts({
    world,
    cone,
    committedChoiceCounts: override.committedChoiceCounts,
    lockedCounts,
    lockedKeyedCounts,
    unlockedCounts,
  });
  applyClampedOverrideDoorCountsToStock(stock, lockedCounts, lockedKeyedCounts, unlockedCounts);
};

const seedOverrideDoorLockStock = (
  world: WorldSources,
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
  stock: Map<string, number>,
): void => {
  if (
    cone.coneDoorLocks.size === 0 &&
    cone.coneLockedDoorFurniture.size === 0 &&
    cone.coneLockedKeyedDoors.size === 0 &&
    cone.coneUnlockedKeyedDoors.size === 0
  ) {
    return;
  }
  seedOverridePlacedDoorLocks(world, cone, override, stock);
  if (
    override.lockedDoorFurniture !== undefined ||
    override.lockedKeyedDoors !== undefined ||
    override.unlockedKeyedDoors !== undefined
  ) {
    for (const furnId of cone.coneLockedDoorFurniture) {
      setPositiveStock(stock, `${LOCKFURN_PFX}${furnId}`, override.lockedDoorFurniture?.get(furnId) ?? 0);
    }
    for (const lkDoor of cone.coneLockedKeyedDoors) {
      setPositiveStock(stock, `${LOCKKEYED_PFX}${lkDoor}`, override.lockedKeyedDoors?.get(lkDoor) ?? 0);
    }
    for (const ukDoor of cone.coneUnlockedKeyedDoors) {
      setPositiveStock(stock, `${UKDOOR_PFX}${ukDoor}`, override.unlockedKeyedDoors?.get(ukDoor) ?? 0);
    }
    return;
  }
  seedClampedOverrideDoorFurnitureCounts(world, cone, override, stock);
};

const seedOverrideWorldStock = (
  env: InternalEnv,
  override: ResidualWorldPoolSnapshot,
  stock: Map<string, number>,
): void => {
  const { index, world, cone } = env;
  seedOverrideHousingStock(index, cone, override, stock);
  for (const bId of cone.coneBoardings) {
    setPositiveStock(stock, `${BOARD_PFX}${bId}`, override.boardings.get(bId) ?? 0);
  }
  seedOverrideDoorLockStock(world, cone, override, stock);
  for (const blockId of cone.coneBlocks) {
    setPositiveStock(stock, `${BLOCK_PFX}${blockId}`, override.blocks.get(blockId) ?? 0);
  }
  seedOverrideVehicleOutcomes(world, cone, override, stock);
  for (const vKey of cone.coneVehicleKeys) {
    setPositiveStock(stock, vKey, override.vehicleFittings.get(vKey.slice(VEH_PFX.length)) ?? 0);
  }
  for (const actorId of cone.coneActorDamageIds) {
    const cnt = world.replenishingActors.has(actorId)
      ? Number.POSITIVE_INFINITY
      : (override.actorDamage.get(actorId) ?? 0);
    setPositiveStock(stock, `${ACTOR_PFX}${actorId}`, cnt);
  }
};

const seedOverrideConsumableItem = (params: {
  readonly env: InternalEnv;
  readonly override: ResidualWorldPoolSnapshot;
  readonly stock: ReadonlyMap<string, number>;
  readonly damagedItems: ReadonlyMap<string, readonly DamagedItemBin[]>;
  readonly pristineItems: ReadonlyMap<string, number>;
  readonly consumableCells: Map<string, ConsumableCellBin[]>;
  readonly cId: string;
}): void =>
  seedConsumableCellBinsFromSource({
    env: params.env,
    sourceBins: params.override.consumableCells.get(params.cId),
    stock: params.stock,
    damagedItems: params.damagedItems,
    pristineItems: params.pristineItems,
    consumableCells: params.consumableCells,
    cId: params.cId,
  });

const seedOverrideConsumableCells = (params: {
  readonly env: InternalEnv;
  readonly override: ResidualWorldPoolSnapshot;
  readonly stock: ReadonlyMap<string, number>;
  readonly damagedItems: ReadonlyMap<string, readonly DamagedItemBin[]>;
  readonly pristineItems: ReadonlyMap<string, number>;
}): Map<string, ConsumableCellBin[]> => {
  const consumableCells = new Map<string, ConsumableCellBin[]>();
  for (const cId of params.env.cone.coneConsumables) {
    seedOverrideConsumableItem({ ...params, consumableCells, cId });
  }
  return consumableCells;
};

const seedOverrideDamagedMaps = (
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
): {
  readonly damagedItems: Map<string, DamagedItemBin[]>;
  readonly damagedFurniture: Map<string, DamagedTargetBin[]>;
  readonly damagedBlocks: Map<string, DamagedTargetBin[]>;
} => {
  const damagedItems = new Map<string, DamagedItemBin[]>();
  for (const itemId of cone.coneDamagedItems) {
    for (const bin of override.damagedItems.get(itemId) ?? []) {
      addDamagedItemBin(damagedItems, itemId, bin);
    }
  }
  const damagedFurniture = new Map<string, DamagedTargetBin[]>();
  for (const fId of cone.coneDamagedFurniture) {
    for (const bin of override.damagedFurniture.get(fId) ?? []) {
      addDamagedTargetBin({
        map: damagedFurniture,
        id: fId,
        count: bin.count,
        damage: bin.damage,
        durability: bin.durability,
      });
    }
  }
  const damagedBlocks = new Map<string, DamagedTargetBin[]>();
  for (const bId of cone.coneDamagedBlocks) {
    for (const bin of override.damagedBlocks.get(bId) ?? []) {
      addDamagedTargetBin({
        map: damagedBlocks,
        id: bId,
        count: bin.count,
        damage: bin.damage,
        durability: bin.durability,
      });
    }
  }
  return { damagedItems, damagedFurniture, damagedBlocks };
};

const applyPowerOverrideMap = (
  target: Map<string, number>,
  source: ReadonlyMap<string, number>,
  allowedIds: ReadonlySet<string>,
): void => {
  for (const [k, v] of source) {
    if (allowedIds.has(k)) {
      target.set(k, v <= EPSILON ? 0 : v);
    }
  }
};

const seedOverridePendingSources = (
  env: InternalEnv,
  override: ResidualWorldPoolSnapshot,
): { readonly rolls: Map<string, number>; readonly pendingGroupCounts: Map<string, number> } => {
  const rolls = new Map<string, number>();
  const pendingGroupCounts = new Map<string, number>();
  if (env.directOnly) {
    return { rolls, pendingGroupCounts };
  }
  for (const bId of env.relevantBudgets.keys()) {
    const r = override.rolls.get(bId) ?? 0;
    if (r > 0) {
      rolls.set(bId, r);
    }
  }
  for (const gId of env.relevantGroups.keys()) {
    const cnt = override.pendingGroupCounts.get(gId) ?? 0;
    if (cnt > 0) {
      pendingGroupCounts.set(gId, cnt);
    }
  }
  return { rolls, pendingGroupCounts };
};

const seedOverrideEmbeddedDonors = (cone: ConeData, override: ResidualWorldPoolSnapshot): EmbeddedDonorState[] => {
  const embeddedDonors: EmbeddedDonorState[] = [];
  for (const d of override.embeddedDonors) {
    if (
      d.remainingCount > 0 &&
      (cone.embeddedDonorItems.has(d.item) || d.liquids.some((l) => cone.coneLiquids.has(l.liquid)))
    ) {
      embeddedDonors.push({ ...d, ...(d.vesselFill ? { vesselFill: { ...d.vesselFill } } : {}) });
    }
  }
  return embeddedDonors;
};

const computeDropDamagedOnSpend = (env: InternalEnv): ReadonlySet<string> | undefined => {
  if (env.cone.serviceConditionItems.size === 0) {
    return undefined;
  }
  const repairTargetItem =
    env.repairTargetMode && env.targetRecipe && 'item' in env.targetRecipe.result
      ? env.targetRecipe.result.item
      : undefined;
  const requiredBrokenVesselItem = env.requiredRepairedBrokenVessel?.itemId;
  const out = new Set<string>();
  for (const itemId of env.cone.serviceConditionItems) {
    if (itemId !== repairTargetItem && itemId !== requiredBrokenVesselItem) {
      out.add(itemId);
    }
  }
  return out.size > 0 ? out : undefined;
};

const seedTrackedPristineItems = (
  damagedItems: ReadonlyMap<string, readonly DamagedItemBin[]>,
  replenishingPristineItems: ReadonlySet<string>,
  sourcePristineCaps: ReadonlyMap<string, number>,
): Map<string, number> => {
  const pristineItems = new Map<string, number>();
  for (const [itemId, bins] of damagedItems) {
    if (!hasInfiniteDamagedBin(bins)) {
      continue;
    }
    const cap = replenishingPristineItems.has(itemId)
      ? Number.POSITIVE_INFINITY
      : (sourcePristineCaps.get(itemId) ?? 0);
    if (cap > 0) {
      pristineItems.set(itemId, cap);
    }
  }
  return pristineItems;
};

const seedDirectEmptyVesselMaps = (
  env: InternalEnv,
): { readonly extraEmptyVessels: Map<string, number>; readonly extraServiceableEmptyVessels: Map<string, number> } => {
  const extraEmptyVessels = new Map<string, number>();
  const extraServiceableEmptyVessels = new Map<string, number>();
  for (const itemId of env.cone.coneItems) {
    if (!tracksExtraEmptyVesselCopies(env, itemId)) {
      continue;
    }
    const empty = env.world.directEmptyVesselCounts.get(itemId) ?? 0;
    if (empty > 0) {
      extraEmptyVessels.set(itemId, empty);
    }
    const serv = env.world.directServiceableEmptyVesselCounts.get(itemId) ?? 0;
    if (serv > 0) {
      extraServiceableEmptyVessels.set(itemId, serv);
    }
  }
  return { extraEmptyVessels, extraServiceableEmptyVessels };
};

const seedTrackedFixedKeyedDoorCaps = (
  cone: ConeData,
  src: ReadonlyMap<string, number> | undefined,
): Map<string, number> => {
  const out = new Map<string, number>();
  if (!src) {
    return out;
  }
  for (const [keyed, cnt] of src) {
    if (cnt <= 0) {
      continue;
    }
    const sep = keyed.indexOf('\0');
    if (
      cone.coneLockedKeyedDoors.has(keyed) ||
      cone.coneUnlockedKeyedDoors.has(keyed) ||
      (sep > 0 && cone.coneLockedDoorFurniture.has(keyed.slice(0, sep)))
    ) {
      out.set(keyed, cnt);
    }
  }
  return out;
};

const seedOverrideOpenedVehicleTanks = (
  cone: ConeData,
  override: ResidualWorldPoolSnapshot,
): Map<string, OpenedVehicleTankState> => {
  const openedVehicleTanks = new Map<string, OpenedVehicleTankState>();
  for (const [k, v] of override.openedVehicleTanks ?? []) {
    const hasOwnerPeeled = v.ownerPeeledAfterOpen
      ? Object.values(v.ownerPeeledAfterOpen).some((cnt) => cnt > 0)
      : false;
    if (!(v.opened > 0 || v.peeledOpened > 0 || hasOwnerPeeled)) {
      continue;
    }
    const sep = k.indexOf(':');
    const vIdx = sep > 0 ? Number(k.slice(0, sep)) : -1;
    if (cone.coneVehicleOutcomes.has(vIdx) || cone.coneVehicleKeys.has(`${VEH_PFX}${k}`)) {
      openedVehicleTanks.set(k, cloneOpenedVehicleTankState(v));
    }
  }
  return openedVehicleTanks;
};

const seedInitialStateFromOverride = (env: InternalEnv, override: ResidualWorldPoolSnapshot): SearchState => {
  const { cone } = env;
  const stock = new Map<string, number>();
  const {
    pourableLiquids,
    infinitePourableLiquids,
    vehicleTankLiquids,
    vehicleTankOverflow,
    sealedFilledVessels,
    freedSealedEmpty,
    repairedBrokenFilled,
  } = seedOverrideItemLiquidAndFurnStock(env, override, stock);
  seedOverrideWorldStock(env, override, stock);
  const { damagedItems, damagedFurniture, damagedBlocks } = seedOverrideDamagedMaps(cone, override);
  const pristineItems = seedTrackedPristineItems(
    damagedItems,
    env.state.replenishingPristineItems,
    override.pristineItems,
  );
  const consumableCells = seedOverrideConsumableCells({ env, override, stock, damagedItems, pristineItems });
  const { powerGenFuel, powerBatWh } = seedInitialPowerResources(env);
  applyPowerOverrideMap(powerGenFuel, override.powerGenFuel, cone.conePowerGenIds);
  applyPowerOverrideMap(powerBatWh, override.powerBatWh, cone.conePowerBatIds);
  const { rolls, pendingGroupCounts } = seedOverridePendingSources(env, override);
  const embeddedDonors = seedOverrideEmbeddedDonors(cone, override);
  const brokenFilledVessels: BrokenFilledVesselState[] = (override.brokenFilledVessels ?? [])
    .filter(
      (b) =>
        b.remainingCount > 0 &&
        b.volumeMicrolitres > 0 &&
        (cone.coneLiquids.has(b.liquid) || cone.coneItems.has(b.item)),
    )
    .map((b) => ({ ...b }));
  const dropDamagedOnSpend = computeDropDamagedOnSpend(env);
  const serviceConditionItems = cone.serviceConditionItems.size > 0 ? cone.serviceConditionItems : undefined;
  const fixedKeyedDoorCaps = seedTrackedFixedKeyedDoorCaps(cone, override.fixedKeyedDoorCaps);
  const openedVehicleTanks = seedOverrideOpenedVehicleTanks(cone, override);
  return {
    stock,
    pourableLiquids,
    infinitePourableLiquids,
    vehicleTankLiquids,
    vehicleTankOverflow,
    openedVehicleTanks,
    sealedFilledVessels,
    freedSealedEmpty,
    extraEmptyVessels: new Map(override.extraEmptyVessels ?? []),
    extraServiceableEmptyVessels: new Map(override.extraServiceableEmptyVessels ?? []),
    drainedReplenishingLiquid: new Map(override.drainedReplenishingLiquid ?? []),
    usedIgniterCycles: new Map(
      [...(override.usedIgniterCycles ?? [])]
        .filter(([, used]) => used > 0)
        .map(([id, used]) => [id, { used, perCopy: igniterCyclesPerCopy(env.index.registry.items.get(id)) }]),
    ),
    repairedBrokenFilled,
    recoveredEmbeddedLiquids: new Set(override.recoveredEmbeddedLiquids ?? []),
    fixedKeyedDoorCaps,
    consumableCells,
    powerGenFuel,
    powerBatWh,
    repairedPowerNodes: new Set(override.repairedPowerNodes),
    repairedGenFurniture: new Set(override.repairedGenFurniture ?? []),
    genOverflowUsed: new Map(override.genOverflowUsed ?? []),
    rolls,
    pendingGroupCounts,
    committedChoiceCounts: new Map(override.committedChoiceCounts),
    removedBlockers: new Map(override.removedBlockers ?? []),
    unlockedConditionals: new Map(override.unlockedConditionals),
    embeddedDonors,
    brokenFilledVessels,
    damagedItems,
    pristineItems,
    damagedFurniture,
    damagedBlocks,
    learnedRecipes: new Set(override.learnedRecipes),
    ...(dropDamagedOnSpend ? { dropDamagedOnSpend } : {}),
    ...(serviceConditionItems ? { serviceConditionItems } : {}),
  };
};

const seedInitialState = (env: InternalEnv): SearchState | undefined => {
  let root: SearchState;
  if (env.initialPoolOverride) {
    root = seedInitialStateFromOverride(env, env.initialPoolOverride);
  } else {
    const stock = new Map<string, number>();
    const { pourableLiquids, infinitePourableLiquids, vehicleTankLiquids, vehicleTankOverflow, sealedFilledVessels } =
      seedInitialItemAndLiquidStock(env, stock);
    const { extraEmptyVessels, extraServiceableEmptyVessels } = seedDirectEmptyVesselMaps(env);
    seedInitialFurnitureStock(env, stock);
    seedInitialWorldObjectStock(env, stock);
    const { damagedItems, damagedFurniture } = seedInitialDamagedTargets(env);
    const pristineItems = seedTrackedPristineItems(
      damagedItems,
      env.state.replenishingPristineItems,
      env.world.directPristineItemCaps,
    );
    const consumableCells = seedInitialConsumableCells(env, stock, damagedItems, pristineItems);
    const { powerGenFuel, powerBatWh } = seedInitialPowerResources(env);
    const embeddedDonors = seedInitialEmbeddedDonors(env);
    const brokenFilledVessels = seedInitialBrokenFilledVessels(env);
    const { rolls, pendingGroupCounts } = seedInitialPendingSources(env);
    const dropDamagedOnSpend = computeDropDamagedOnSpend(env);
    const serviceConditionItems = env.cone.serviceConditionItems.size > 0 ? env.cone.serviceConditionItems : undefined;
    const fixedKeyedDoorCaps = seedTrackedFixedKeyedDoorCaps(env.cone, env.world.directFixedKeyedDoorCounts);

    root = {
      stock,
      pourableLiquids,
      infinitePourableLiquids,
      vehicleTankLiquids,
      vehicleTankOverflow,
      openedVehicleTanks: new Map(),
      sealedFilledVessels,
      freedSealedEmpty: new Map(),
      extraEmptyVessels,
      extraServiceableEmptyVessels,
      drainedReplenishingLiquid: new Map(),
      usedIgniterCycles: new Map(),
      repairedBrokenFilled: new Set(),
      recoveredEmbeddedLiquids: new Set(),
      fixedKeyedDoorCaps,
      consumableCells,
      powerGenFuel,
      powerBatWh,
      repairedPowerNodes: new Set(),
      repairedGenFurniture: new Set(),
      genOverflowUsed: new Map(),
      rolls,
      pendingGroupCounts,
      committedChoiceCounts: new Map(),
      ...(env.trackAllPicks ? { allCommittedPicks: new Map() } : {}),
      removedBlockers: new Map(),
      unlockedConditionals: new Map(),
      embeddedDonors,
      brokenFilledVessels,
      damagedItems,
      pristineItems,
      damagedFurniture,
      damagedBlocks: new Map(),
      learnedRecipes: new Set(),
      ...(dropDamagedOnSpend ? { dropDamagedOnSpend } : {}),
      ...(serviceConditionItems ? { serviceConditionItems } : {}),
    };
  }

  for (const [gId, locked] of env.lockedByGroup) {
    if (root.pendingGroupCounts.has(gId) && !commitLockedDrawsForGroup(env, root, gId, locked)) {
      return undefined;
    }
  }
  return root;
};

// ---- Dynamic op execution ----

const computePieceDisassemblyDynamicRows = (
  env: InternalEnv,
  work: NonNullable<FurnitureDef['takeApart']>['yield'] & object,
  postSpend: SearchState,
): readonly { readonly item: string; readonly count: number }[] => {
  const { index, state } = env;
  const skillLevel = claimed(index.registry.skills, work.skill)
    ? (state.skills.get(work.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const levels: Record<string, number> = {};
  for (const y of work.yields) {
    if (y.toolModifier) {
      levels[y.toolModifier.quality] = stateHandheldModifierLevel(index, postSpend, y.toolModifier.quality);
    }
  }
  return pieceDisassemblyOutputs(work, skillLevel, levels);
};

const dynamicOpRawYieldRows = (
  env: InternalEnv,
  op: ConstructiveOp,
  postSpend: SearchState,
): readonly { readonly item: string; readonly count: number }[] => {
  const { index, state } = env;
  if (op.kind.tag === 'disassembly') {
    const dis = op.kind.def.disassembly!;
    const skillLevel = claimed(index.registry.skills, dis.skill)
      ? (state.skills.get(dis.skill) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
    return disassemblyOutputs(
      op.kind.def,
      skillLevel,
      (q) => stateHandheldModifierLevel(index, postSpend, q),
      'disassembly',
    );
  }
  if (op.kind.tag === 'furnTakeApart') {
    return computePieceDisassemblyDynamicRows(env, op.kind.def.takeApart!.yield!, postSpend);
  }
  if (op.kind.tag === 'boardingTakeApart') {
    return computePieceDisassemblyDynamicRows(env, op.kind.work, postSpend);
  }
  return [];
};

const computeDynamicOpOutputs = (
  env: InternalEnv,
  op: ConstructiveOp,
  postSpend: SearchState,
): readonly ResourceAmount[] => {
  if (!op.dynamicToolModifiers) {
    return op.outputs;
  }
  const { index, cone } = env;
  const { registry } = index;
  const rows = dynamicOpRawYieldRows(env, op, postSpend);
  const out: ResourceAmount[] = [];
  for (const row of rows) {
    if (row.count <= 0) {
      continue;
    }
    out.push({ key: `${ITEM_PFX}${row.item}`, amount: row.count });
    const vessel = registry.items.get(row.item)?.vessel;
    if (
      vessel?.initialContents.kind === 'filled' &&
      vessel.initialContents.volumeMicrolitres > 0 &&
      cone.coneLiquids.has(vessel.initialContents.liquid)
    ) {
      out.push({
        key: `${LIQ_PFX}${vessel.initialContents.liquid}`,
        amount: scaleAmount(vessel.initialContents.volumeMicrolitres, row.count, MAX_LIQUID_MICROLITRES),
      });
    }
  }
  return addMergedAmounts(out);
};

const opChargeShare = (op: ConstructiveOp): number => (op.kind.tag === 'vehiclePeel' ? op.kind.chargeShare : 1);

const opChargeMicrojoules = (op: ConstructiveOp): number | undefined =>
  op.kind.tag === 'vehiclePeel' ? op.kind.chargeMicrojoules : undefined;

const opFitPart = (op: ConstructiveOp): string | undefined =>
  op.kind.tag === 'vehiclePeel' ? op.kind.fitPart : undefined;

const opFitCondition = (
  op: ConstructiveOp,
):
  | {
      readonly min: number;
      readonly max: number;
      readonly maxInclusive: boolean;
      readonly support?: ConditionSupport | undefined;
    }
  | undefined =>
  op.kind.tag === 'vehiclePeel'
    ? {
        min: op.kind.conditionMin,
        max: op.kind.conditionMax,
        maxInclusive: op.kind.conditionMaxInclusive,
        support: op.kind.conditionSupport,
      }
    : undefined;

const opHousingConditionRange = (op: ConstructiveOp): readonly [number, number] | undefined =>
  op.kind.tag === 'housingSlot' ? op.kind.conditionRange : undefined;

const opHousingConditionMaxInclusive = (op: ConstructiveOp): boolean | undefined =>
  op.kind.tag === 'housingSlot' ? op.kind.conditionMaxInclusive : undefined;

const creditConditionedItemOutput = (params: {
  readonly index: StaticReachabilityIndex;
  readonly cone: ConeData;
  readonly s: SearchState;
  readonly itemId: string;
  readonly count: number;
  readonly prevStock: number;
  readonly chargeShare: number;
  readonly energyMicrojoules?: number | undefined;
  readonly min: number;
  readonly max: number;
  readonly maxInclusive: boolean;
  readonly support?: ConditionSupport | undefined;
}): void => {
  const { index, cone, s, itemId, count, prevStock, chargeShare, energyMicrojoules, min, max, maxInclusive, support } =
    params;
  if (min >= 1 && maxInclusive) {
    addPristineItemIfTracked(s, itemId, count);
  } else if (cone.coneDamagedItems.has(itemId)) {
    if (count === Number.POSITIVE_INFINITY) {
      snapshotPristineBeforeInfiniteDamage(s, itemId, prevStock);
    }
    addDamagedItemBin(s.damagedItems, itemId, {
      count,
      condition: min,
      maxCondition: max,
      maxInclusive,
      conditionSupport: support,
    });
  }
  creditConsumable({
    index,
    s,
    cone,
    itemId,
    count,
    chargeShare,
    energyMicrojoules,
    condition: min,
    maxCondition: max,
    maxInclusive,
    conditionSupport: support,
  });
};

const creditSingleItemOutput = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly itemId: string;
  readonly outKey: string;
  readonly prevStock: number;
  readonly delta: number;
  readonly runs: number;
  readonly chargeShare: number;
  readonly energyMicrojoules?: number | undefined;
  readonly fitPart?: string | undefined;
  readonly fitCondition?:
    | {
        readonly min: number;
        readonly max: number;
        readonly maxInclusive: boolean;
        readonly support?: ConditionSupport | undefined;
      }
    | undefined;
  readonly housingConditionRange?: readonly [number, number] | undefined;
  readonly housingConditionMaxInclusive?: boolean | undefined;
}): void => {
  const {
    env,
    s,
    itemId,
    outKey,
    prevStock,
    delta,
    runs,
    chargeShare,
    energyMicrojoules,
    fitPart,
    fitCondition,
    housingConditionRange,
    housingConditionMaxInclusive,
  } = params;
  const { index, cone } = env;
  if (housingConditionRange !== undefined) {
    creditConditionedItemOutput({
      index,
      cone,
      s,
      itemId,
      count: delta,
      prevStock,
      chargeShare: 1,
      min: housingConditionRange[0],
      max: housingConditionRange[1],
      maxInclusive: housingConditionMaxInclusive !== false,
    });
    return;
  }
  if (fitPart !== undefined && itemId === fitPart) {
    const fitCopies = Math.min(delta, scaleAmount(1, runs, capForKey(outKey)));
    creditConditionedItemOutput({
      index,
      cone,
      s,
      itemId,
      count: fitCopies,
      prevStock,
      chargeShare,
      energyMicrojoules,
      min: fitCondition?.min ?? 1,
      max: fitCondition?.max ?? 1,
      maxInclusive: fitCondition?.maxInclusive ?? true,
      support: fitCondition?.support,
    });
    if (delta !== Number.POSITIVE_INFINITY && delta > fitCopies) {
      addPristineItemIfTracked(s, itemId, delta - fitCopies);
      creditConsumable({ index, s, cone, itemId, count: delta - fitCopies, chargeShare: 1 });
    }
  } else {
    addPristineItemIfTracked(s, itemId, delta);
    creditConsumable({ index, s, cone, itemId, count: delta, chargeShare: 1 });
  }
};

const creditFilledVesselInitialLiquid = (env: InternalEnv, s: SearchState, itemId: string, count: number): void => {
  const vessel = env.index.registry.items.get(itemId)?.vessel;
  if (!(vessel?.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > EPSILON)) {
    return;
  }
  const liq = vessel.initialContents.liquid;
  if (vessel.pour !== undefined) {
    if (env.cone.coneLiquids.has(liq)) {
      addPourableLiquid(s, liq, scaleAmount(vessel.initialContents.volumeMicrolitres, count, MAX_LIQUID_MICROLITRES));
    }
  } else if (env.cone.coneItems.has(itemId) || env.cone.coneLiquids.has(liq)) {
    addSealedFilledVessel(s, {
      item: itemId,
      liquid: liq,
      volumeMicrolitres: vessel.initialContents.volumeMicrolitres,
      remainingCount: count,
    });
  }
};

const creditProducedEmptyVesselExtra = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly itemId: string;
  readonly delta: number;
  readonly serviceable: boolean;
  readonly isFilledOutput: boolean;
}): void => {
  const { env, s, itemId, delta, serviceable, isFilledOutput } = params;
  if (isFilledOutput || delta <= 0 || !tracksExtraEmptyVesselCopies(env, itemId)) {
    return;
  }
  s.extraEmptyVessels.set(itemId, addBounded(s.extraEmptyVessels.get(itemId) ?? 0, delta));
  if (serviceable) {
    s.extraServiceableEmptyVessels.set(itemId, addBounded(s.extraServiceableEmptyVessels.get(itemId) ?? 0, delta));
  }
};

const creditVehicleCoverStaticUnlocks = (
  env: InternalEnv,
  s: SearchState,
  unlocks: VehicleCoverGatedUnlocks | undefined,
  runs: number,
): void => {
  if (unlocks === undefined) {
    return;
  }
  for (const l of unlocks.pourableLiquids) {
    if (env.cone.coneLiquids.has(l.liquid)) {
      addPourableLiquid(s, l.liquid, scaleAmount(l.volumeMicrolitres, runs, MAX_LIQUID_MICROLITRES));
    }
  }
  for (const sfv of unlocks.sealedFilledVessels) {
    if (sfv.volumeMicrolitres > EPSILON && (env.cone.coneItems.has(sfv.item) || env.cone.coneLiquids.has(sfv.liquid))) {
      addSealedFilledVessel(s, {
        item: sfv.item,
        liquid: sfv.liquid,
        volumeMicrolitres: sfv.volumeMicrolitres,
        remainingCount: runs,
      });
    }
  }
};

const computeNewlyUnlockedTankCopies = (nextAcc: number, prevAcc: number): number => {
  if (nextAcc === Number.POSITIVE_INFINITY) {
    return prevAcc === Number.POSITIVE_INFINITY ? 0 : Number.POSITIVE_INFINITY;
  }
  return Math.max(0, nextAcc - prevAcc);
};

const computeStateTankOwnerCoverDelta = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vIdx: number;
  readonly vCount: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fit: VehicleFittingPlan;
  readonly owner: NonNullable<VehicleFittingPlan['fillerOwners']>[number];
  readonly coverId: string;
  readonly runs: number;
  readonly prev: OpenedVehicleTankState;
}): number => {
  const { env, s, vIdx, vCount, plan, fit, owner, coverId, runs, prev } = params;
  if (!isTankOwnerPhysicallyCompatible(plan, fit, owner)) {
    return 0;
  }
  if (vCount === Number.POSITIVE_INFINITY) {
    if (
      (fit.shutCoverId !== undefined && fit.shutCoverId !== coverId) ||
      (owner.shutCoverId !== undefined && owner.shutCoverId !== coverId)
    ) {
      return 0;
    }
    const ownerAcc = maxAccessibleTankCopiesForOwner({
      plan,
      fit,
      owner,
      vCount,
      getMountedCount: (fittingId, removable) =>
        rawMountedFittingCountInState({ env, s, vIdx, vCount, fittingId, removable }),
      getCoverMountedCount: (cId) => rawCoverMountedCountInState({ env, s, vIdx, coverId: cId }),
      ignoreInfiniteCoverFull: true,
    });
    return ownerAcc > 0 ? Math.min(runs, ownerAcc) : 0;
  }
  const pOwner = owner.ownerId === fit.id ? prev.peeledOpened : (prev.ownerPeeledAfterOpen?.[owner.ownerId] ?? 0);
  const effectiveMounted = (fittingId: string, removable: boolean): number => {
    const raw = rawMountedFittingCountInState({ env, s, vIdx, vCount, fittingId, removable });
    const fromFit = fittingId === fit.id || isFittingBlockedBy(plan, fittingId, fit.id);
    const fromOwner =
      owner.ownerId !== fit.id && (fittingId === owner.ownerId || isFittingBlockedBy(plan, fittingId, owner.ownerId));
    let boost = 0;
    if (fromFit && fromOwner) {
      boost = Math.min(prev.peeledOpened, pOwner);
    } else if (fromFit) {
      boost = prev.peeledOpened;
    } else if (fromOwner) {
      boost = pOwner;
    }
    return boost > 0 ? Math.min(vCount, addBounded(raw, boost)) : raw;
  };
  const coverKey = `${VEH_PFX}${vIdx}:${coverId}`;
  const afterAcc = maxAccessibleTankCopiesForOwner({
    plan,
    fit,
    owner,
    vCount,
    getMountedCount: effectiveMounted,
    getCoverMountedCount: (cId) => rawCoverMountedCountInState({ env, s, vIdx, coverId: cId }),
  });
  const beforeAcc = maxAccessibleTankCopiesForOwner({
    plan,
    fit,
    owner,
    vCount,
    getMountedCount: effectiveMounted,
    getCoverMountedCount: (cId) =>
      rawCoverMountedCountInState({
        env,
        s,
        vIdx,
        coverId: cId,
        extraMountedKey: coverKey,
        extraMountedDelta: runs,
      }),
  });
  return computeNewlyUnlockedTankCopies(afterAcc, beforeAcc);
};

const computeStateTankCoverOpenDelta = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vIdx: number;
  readonly vCount: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fit: VehicleFittingPlan;
  readonly coverId: string;
  readonly runs: number;
  readonly prev: OpenedVehicleTankState;
}): number => {
  const { env, s, vIdx, vCount, plan, fit, coverId, runs, prev } = params;
  const rawMounted = rawMountedFittingCountInState({
    env,
    s,
    vIdx,
    vCount,
    fittingId: fit.id,
    removable: fit.removable,
  });
  const unopenedMounted = remainingEmptyTankCopies(rawMounted, prev.opened);
  if (unopenedMounted <= 0) {
    return 0;
  }
  let bestOwnerDelta = 0;
  for (const owner of fit.fillerOwners ?? []) {
    const ownerDelta = computeStateTankOwnerCoverDelta({
      env,
      s,
      vIdx,
      vCount,
      plan,
      fit,
      owner,
      coverId,
      runs,
      prev,
    });
    if (ownerDelta > bestOwnerDelta) {
      bestOwnerDelta = ownerDelta;
    }
  }
  return Math.min(runs, unopenedMounted, bestOwnerDelta);
};

const recordStatePeeledTankOwnerAfterOpen = (
  env: InternalEnv,
  s: SearchState,
  vehiclePeelKind: Extract<OpKind, { readonly tag: 'vehiclePeel' }>,
  runs: number,
): void => {
  const { vIdx, fitId: peeledId } = vehiclePeelKind;
  const vCount = s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0;
  if (vCount <= 0 || vCount === Number.POSITIVE_INFINITY) {
    return;
  }
  const plan = cachedVehicleFittingPlan(env.index, env.world.vehicles[vIdx]!);
  for (const fit of plan) {
    const partVessel = env.index.registry.items.get(fit.part)?.vessel;
    if (
      !(partVessel && partVessel.capacityMicrolitres > 0 && tankHasAnyMountedFiller(fit)) ||
      tankHasImmediateMountedFiller(fit) ||
      !fit.fillerOwners?.some((o) => o.ownerId === peeledId && o.ownerId !== fit.id)
    ) {
      continue;
    }
    const tankKey = `${vIdx}:${fit.id}`;
    const prev = s.openedVehicleTanks.get(tankKey);
    if (!prev) {
      continue;
    }
    const totalEverOpened = addBounded(prev.opened, prev.peeledOpened);
    const prevPeeled = prev.ownerPeeledAfterOpen?.[peeledId] ?? 0;
    const add = Math.min(runs, remainingEmptyTankCopies(totalEverOpened, prevPeeled));
    if (add <= 0) {
      continue;
    }
    s.openedVehicleTanks.set(tankKey, {
      opened: prev.opened,
      peeledOpened: prev.peeledOpened,
      ownerPeeledAfterOpen: { ...(prev.ownerPeeledAfterOpen ?? {}), [peeledId]: addBounded(prevPeeled, add) },
    });
  }
};

const creditVehicleCoverUnlockedTanks = (
  env: InternalEnv,
  s: SearchState,
  vehiclePeelKind: Extract<OpKind, { readonly tag: 'vehiclePeel' }>,
  runs: number,
): void => {
  const { vIdx, fitId: coverId } = vehiclePeelKind;
  const vCount = s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0;
  if (vCount <= 0) {
    return;
  }
  const plan = cachedVehicleFittingPlan(env.index, env.world.vehicles[vIdx]!);
  for (const fit of plan) {
    const partVessel = env.index.registry.items.get(fit.part)?.vessel;
    if (
      !(partVessel && partVessel.capacityMicrolitres > 0 && tankHasAnyMountedFiller(fit)) ||
      tankHasImmediateMountedFiller(fit) ||
      !fittingTouchedByCover(fit, coverId)
    ) {
      continue;
    }
    const tankKey = `${vIdx}:${fit.id}`;
    const prev = s.openedVehicleTanks.get(tankKey) ?? { opened: 0, peeledOpened: 0 };
    const newlyUnlocked = computeStateTankCoverOpenDelta({
      env,
      s,
      vIdx,
      vCount,
      plan,
      fit,
      coverId,
      runs,
      prev,
    });
    if (newlyUnlocked <= 0) {
      continue;
    }
    s.openedVehicleTanks.set(tankKey, {
      opened: addBounded(prev.opened, newlyUnlocked),
      peeledOpened: prev.peeledOpened,
      ...(prev.ownerPeeledAfterOpen ? { ownerPeeledAfterOpen: { ...prev.ownerPeeledAfterOpen } } : {}),
    });
    if (fit.liquid && fit.liquid.volumeMicrolitres > EPSILON) {
      addVehicleTankOverflowEntry(s, {
        tankKey,
        liquid: fit.liquid.liquid,
        volumeMicrolitres: fit.liquid.volumeMicrolitres,
        remainingCount: newlyUnlocked,
      });
      addVehicleTankLiquid(
        s,
        fit.liquid.liquid,
        scaleAmount(fit.liquid.volumeMicrolitres, newlyUnlocked, MAX_LIQUID_MICROLITRES),
      );
      syncLiquidStockKey(s, fit.liquid.liquid);
    }
  }
};

const creditVehiclePeelCoverUnlocks = (
  env: InternalEnv,
  s: SearchState,
  vehiclePeelKind: Extract<OpKind, { readonly tag: 'vehiclePeel' }>,
  runs: number,
): void => {
  creditVehicleCoverStaticUnlocks(env, s, vehiclePeelKind.coverUnlocks, runs);
  recordStatePeeledTankOwnerAfterOpen(env, s, vehiclePeelKind, runs);
  creditVehicleCoverUnlockedTanks(env, s, vehiclePeelKind, runs);
};

const resolveProducedOutputMaxCondition = (params: {
  readonly itemId: string;
  readonly fitPart: string | undefined;
  readonly fitConditionMax: number | undefined;
  readonly housingConditionRange: readonly [number, number] | undefined;
}): number => {
  const { itemId, fitPart, fitConditionMax, housingConditionRange } = params;
  if (housingConditionRange !== undefined) {
    return housingConditionRange[1];
  }
  if (fitPart !== undefined && itemId === fitPart) {
    return fitConditionMax ?? 1;
  }
  return 1;
};

const creditProducedItemVesselEffects = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly itemId: string;
  readonly delta: number;
  readonly fitPart: string | undefined;
  readonly fitConditionMax: number | undefined;
  readonly housingConditionRange: readonly [number, number] | undefined;
  readonly vehiclePeelKind: Extract<OpKind, { readonly tag: 'vehiclePeel' }> | undefined;
  readonly overflowPeelFill?: { readonly liquid: string; readonly volumeMicrolitres: number } | undefined;
}): void => {
  const { env, s, itemId, delta, fitPart, fitConditionMax, housingConditionRange, vehiclePeelKind, overflowPeelFill } =
    params;
  const isFilledOutput =
    vehiclePeelKind === undefined
      ? env.index.registry.items.get(itemId)?.vessel?.initialContents.kind === 'filled'
      : itemId === vehiclePeelKind.fitPart && overflowPeelFill !== undefined;
  const maxCond = resolveProducedOutputMaxCondition({ itemId, fitPart, fitConditionMax, housingConditionRange });
  creditProducedEmptyVesselExtra({ env, s, itemId, delta, serviceable: maxCond > 0, isFilledOutput });
  if (vehiclePeelKind === undefined) {
    creditFilledVesselInitialLiquid(env, s, itemId, delta);
  }
};

const creditPeeledOverflowFillToState = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly fitPart: string;
  readonly fitConditionMax: number | undefined;
  readonly fill: { readonly liquid: string; readonly volumeMicrolitres: number };
}): void => {
  const { env, s, fitPart, fitConditionMax, fill } = params;
  if ((fitConditionMax ?? 1) <= 0) {
    if (env.cone.coneLiquids.has(fill.liquid) || env.cone.coneItems.has(fitPart)) {
      const existing = s.brokenFilledVessels.find(
        (b) =>
          b.item === fitPart &&
          b.liquid === fill.liquid &&
          Math.abs(b.volumeMicrolitres - fill.volumeMicrolitres) <= EPSILON,
      );
      if (existing) {
        existing.remainingCount = addBounded(existing.remainingCount, 1);
      } else {
        s.brokenFilledVessels.push({
          item: fitPart,
          liquid: fill.liquid,
          volumeMicrolitres: fill.volumeMicrolitres,
          remainingCount: 1,
        });
      }
    }
    return;
  }
  const partVessel = env.index.registry.items.get(fitPart)?.vessel;
  if (partVessel?.pour !== undefined) {
    addPourableLiquid(s, fill.liquid, fill.volumeMicrolitres);
    return;
  }
  if (env.cone.coneItems.has(fitPart) || env.cone.coneLiquids.has(fill.liquid)) {
    addSealedFilledVessel(s, {
      item: fitPart,
      liquid: fill.liquid,
      volumeMicrolitres: fill.volumeMicrolitres,
      remainingCount: 1,
    });
  }
};

const creditOpOutputs = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly outputs: readonly ResourceAmount[];
  readonly runs: number;
  readonly chargeShare?: number | undefined;
  readonly energyMicrojoules?: number | undefined;
  readonly fitPart?: string | undefined;
  readonly fitCondition?:
    | {
        readonly min: number;
        readonly max: number;
        readonly maxInclusive: boolean;
        readonly support?: ConditionSupport | undefined;
      }
    | undefined;
  readonly housingConditionRange?: readonly [number, number] | undefined;
  readonly housingConditionMaxInclusive?: boolean | undefined;
  readonly vehiclePeelKind?: Extract<OpKind, { readonly tag: 'vehiclePeel' }> | undefined;
  readonly overflowPeelFill?: { readonly liquid: string; readonly volumeMicrolitres: number } | undefined;
}): void => {
  const {
    env,
    s,
    outputs,
    runs,
    chargeShare = 1,
    energyMicrojoules,
    fitPart,
    fitCondition,
    housingConditionRange,
    housingConditionMaxInclusive,
    vehiclePeelKind,
    overflowPeelFill,
  } = params;
  for (const out of outputs) {
    if (out.key.startsWith(LIQ_PFX)) {
      continue;
    }
    const delta = scaleAmount(out.amount, runs, capForKey(out.key));
    if (delta <= 0) {
      continue;
    }
    const prevStock = s.stock.get(out.key) ?? 0;
    addStock(s.stock, out.key, delta);
    if (!out.key.startsWith(ITEM_PFX)) {
      continue;
    }
    const itemId = out.key.slice(ITEM_PFX.length);
    creditSingleItemOutput({
      env,
      s,
      itemId,
      outKey: out.key,
      prevStock,
      delta,
      runs,
      chargeShare,
      energyMicrojoules,
      fitPart,
      fitCondition,
      housingConditionRange,
      housingConditionMaxInclusive,
    });
    creditProducedItemVesselEffects({
      env,
      s,
      itemId,
      delta,
      fitPart,
      fitConditionMax: fitCondition?.max,
      housingConditionRange,
      vehiclePeelKind,
      overflowPeelFill,
    });
  }
  if (vehiclePeelKind !== undefined) {
    if (overflowPeelFill !== undefined) {
      creditPeeledOverflowFillToState({
        env,
        s,
        fitPart: vehiclePeelKind.fitPart,
        fitConditionMax: fitCondition?.max,
        fill: overflowPeelFill,
      });
      syncLiquidStockKey(s, overflowPeelFill.liquid);
    }
    creditVehiclePeelCoverUnlocks(env, s, vehiclePeelKind, runs);
  }
};

const hasSufficientInputsInState = (
  s: SearchState,
  inputs: readonly ResourceAmount[],
  preserveSoleItems: ReadonlySet<string> | undefined,
): boolean => {
  for (const inp of inputs) {
    const have = s.stock.get(inp.key) ?? 0;
    const minKeep = inp.key.startsWith(ITEM_PFX) && preserveSoleItems?.has(inp.key.slice(ITEM_PFX.length)) ? 1 : 0;
    if (have - inp.amount < minKeep - EPSILON) {
      return false;
    }
  }
  return true;
};

const hasConditionalRecipeBook = (env: InternalEnv, s: SearchState, recipeId: string): boolean => {
  const reqBooks = env.cone.conditionalBookRecipes.get(recipeId);
  return (
    !reqBooks || s.learnedRecipes.has(recipeId) || reqBooks.some((b) => (s.stock.get(`${ITEM_PFX}${b}`) ?? 0) >= 1)
  );
};

const hasRepairableDamagedBin = (s: SearchState, itemId: string, ceiling: number): boolean =>
  (s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0) >= 1 &&
  (s.damagedItems.get(itemId) ?? []).some((b) => b.count > 0 && damagedBinCanImproveUpper(b, ceiling));

const itemOutputChargeAndCondition = (
  op: ConstructiveOp,
  itemId: string,
): {
  readonly min: number;
  readonly max: number;
  readonly maxInc: boolean;
  readonly support?: ConditionSupport | undefined;
  readonly chargeShare: number;
  readonly energyMicrojoules?: number | undefined;
} => {
  if (op.kind.tag === 'housingSlot') {
    return {
      min: op.kind.conditionRange[0],
      max: op.kind.conditionRange[1],
      maxInc: op.kind.conditionMaxInclusive !== false,
      chargeShare: 1,
    };
  }
  if (op.kind.tag === 'vehiclePeel' && itemId === op.kind.fitPart) {
    return {
      min: op.kind.conditionMin,
      max: op.kind.conditionMax,
      maxInc: op.kind.conditionMaxInclusive,
      support: op.kind.conditionSupport,
      chargeShare: opChargeShare(op),
      energyMicrojoules: opChargeMicrojoules(op),
    };
  }
  return { min: 1, max: 1, maxInc: true, chargeShare: 1 };
};

const cellBinsDominateOutput = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly itemId: string;
  readonly min: number;
  readonly max: number;
  readonly maxInc: boolean;
  readonly support?: ConditionSupport | undefined;
  readonly chargeShare: number;
  readonly energyMicrojoules?: number | undefined;
}): boolean => {
  const { env, s, itemId, min, max, maxInc, support, chargeShare, energyMicrojoules } = params;
  const def = env.index.registry.items.get(itemId);
  if (!(def?.consumable && env.cone.coneConsumables.has(itemId))) {
    return true;
  }
  const clampedShare = Math.max(0, Math.min(1, chargeShare));
  const resolvedEnergy =
    energyMicrojoules === undefined
      ? quantizeBatteryFillShare(env.index.registry, itemId, clampedShare)
      : energyMicrojoules;
  const resolvedCharge =
    resolvedEnergy !== undefined && def.consumable.rechargeable
      ? resolvedEnergy / def.consumable.rechargeable.microjoulesPerCharge
      : def.consumable.capacity * clampedShare;
  const targetBin: ConsumableCellBin = {
    count: 1,
    charge: resolvedCharge,
    ...(resolvedEnergy === undefined ? {} : { energyMicrojoules: resolvedEnergy }),
  };
  const isPristine = min >= 1 && maxInc;
  return (s.consumableCells.get(itemId) ?? []).some((b) => {
    if (b.count !== Number.POSITIVE_INFINITY) {
      return false;
    }
    if (!cellBinChargeAtMost(env.index.registry, itemId, targetBin, b)) {
      return false;
    }
    return isPristine
      ? cellBinIsPristine(b)
      : cellBinCondMatches({
          bin: b,
          condition: min,
          maxCondition: max,
          maxInclusive: maxInc,
          conditionSupport: support,
        });
  });
};

const liquidOutputFullySaturatedInState = (
  env: InternalEnv,
  s: SearchState,
  op: ConstructiveOp,
  liq: string,
): boolean => {
  if (s.infinitePourableLiquids.has(liq)) {
    return true;
  }
  return !op.outputs.some((o) => {
    if (!o.key.startsWith(ITEM_PFX)) {
      return false;
    }
    const v = env.index.registry.items.get(o.key.slice(ITEM_PFX.length))?.vessel;
    return v?.pour !== undefined && v.initialContents.kind === 'filled' && v.initialContents.liquid === liq;
  });
};

const outputFullySaturatedInState = (
  env: InternalEnv,
  s: SearchState,
  op: ConstructiveOp,
  out: ResourceAmount,
): boolean => {
  if ((s.stock.get(out.key) ?? 0) !== Number.POSITIVE_INFINITY) {
    return false;
  }
  if (out.key.startsWith(LIQ_PFX)) {
    return liquidOutputFullySaturatedInState(env, s, op, out.key.slice(LIQ_PFX.length));
  }
  if (!out.key.startsWith(ITEM_PFX)) {
    return true;
  }
  const itemId = out.key.slice(ITEM_PFX.length);
  const { min, max, maxInc, support, chargeShare, energyMicrojoules } = itemOutputChargeAndCondition(op, itemId);
  const isPristine = min >= 1 && maxInc;
  if (!isPristine && env.cone.coneDamagedItems.has(itemId)) {
    const hasInfMatching = (s.damagedItems.get(itemId) ?? []).some(
      (b) =>
        b.count === Number.POSITIVE_INFINITY &&
        damagedBinMatches({
          bin: b,
          condition: min,
          maxCondition: max,
          maxInclusive: maxInc,
          conditionSupport: support,
        }),
    );
    if (!hasInfMatching) {
      return false;
    }
  }
  if (
    isPristine &&
    hasInfiniteDamagedBin(s.damagedItems.get(itemId)) &&
    (s.pristineItems.get(itemId) ?? 0) !== Number.POSITIVE_INFINITY
  ) {
    return false;
  }
  return cellBinsDominateOutput({ env, s, itemId, min, max, maxInc, support, chargeShare, energyMicrojoules });
};

const opCanStillDrainTrackedReplenishingLiquid = (env: InternalEnv, s: SearchState, op: ConstructiveOp): boolean =>
  op.inputs.some((inp) => {
    if (!(inp.key.startsWith(LIQ_PFX) && inp.amount > EPSILON)) {
      return false;
    }
    const liq = inp.key.slice(LIQ_PFX.length);
    if (!s.infinitePourableLiquids.has(liq)) {
      return false;
    }
    if ((s.pourableLiquids.get(liq) ?? 0) > EPSILON) {
      return true;
    }
    return collectConeReplenishingFilledPourableCandidatesForLiquid(env, liq).some(
      (c) =>
        (s.extraEmptyVessels.get(c.itemId) ?? 0) !== Number.POSITIVE_INFINITY ||
        (s.extraServiceableEmptyVessels.get(c.itemId) ?? 0) !== Number.POSITIVE_INFINITY,
    );
  });

const outputsFullySaturatedInState = (
  env: InternalEnv,
  s: SearchState,
  op: ConstructiveOp,
  outputs: readonly ResourceAmount[],
): boolean =>
  outputs.length > 0 &&
  !opCanStillDrainTrackedReplenishingLiquid(env, s, op) &&
  outputs.every((o) => outputFullySaturatedInState(env, s, op, o));

const isNoopInfiniteOp = (env: InternalEnv, s: SearchState, op: ConstructiveOp): boolean =>
  op.kind.tag !== 'itemRepair' &&
  op.kind.tag !== 'repairGenHousing' &&
  op.inputs.length === 0 &&
  !op.dynamicToolModifiers &&
  outputsFullySaturatedInState(env, s, op, op.outputs);

const exclusiveChoicesCopyCap = (s: SearchState, choices: readonly ExclusiveTag[] | undefined): number => {
  if (!choices || choices.length === 0) {
    return 1;
  }
  let cap = Number.POSITIVE_INFINITY;
  for (const t of choices) {
    const have = getChoiceCount(s, t.group, t.variant);
    const copies = Math.floor(have / (t.minCount ?? 1));
    if (copies < cap) {
      cap = copies;
    }
  }
  return cap === Number.POSITIVE_INFINITY ? 0 : cap;
};

const tryUnlockSingleConditional = (env: InternalEnv, s: SearchState, condIdx: number): boolean => {
  const cond = env.world.conditionallyRemovableFurniture[condIdx];
  if (!cond || cond.blockerIds.length === 0) {
    return false;
  }
  const choiceCap = exclusiveChoicesCopyCap(s, cond.exclusiveChoices);
  if (choiceCap <= 0) {
    return false;
  }
  let minRemoved = choiceCap;
  for (const bIdx of cond.blockerIds) {
    const rem = s.removedBlockers.get(bIdx) ?? 0;
    if (rem < minRemoved) {
      minRemoved = rem;
    }
  }
  const already = s.unlockedConditionals.get(condIdx) ?? 0;
  const need = minRemoved - already;
  if (need <= 0) {
    return false;
  }
  const fixHave = s.stock.get(`${FURN_FIX_PFX}${cond.furniture}`) ?? 0;
  const convert = fixHave === Number.POSITIVE_INFINITY ? need : Math.min(need, fixHave);
  if (convert > 0 && spendKey(s, `${FURN_FIX_PFX}${cond.furniture}`, convert, undefined)) {
    addStock(s.stock, `${FURN_REM_PFX}${cond.furniture}`, convert);
    if (cond.lockId !== undefined) {
      debitPositiveCountMap(s.fixedKeyedDoorCaps, `${cond.furniture}\0${cond.lockId}`, convert);
    }
    s.unlockedConditionals.set(condIdx, already + convert);
    return true;
  }
  return false;
};

const syncUnlockedConditionals = (env: InternalEnv, s: SearchState): void => {
  if (env.cone.coneConditionalIndices.size === 0) {
    return;
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const condIdx of env.cone.coneConditionalIndices) {
      if (tryUnlockSingleConditional(env, s, condIdx)) {
        changed = true;
      }
    }
  }
};

const checkRemoveBlockerPrecondition = (
  s: SearchState,
  kind: Extract<OpKind, { readonly tag: 'removeBlocker' }>,
): boolean => {
  const { blockerIdx, blocker } = kind;
  const removed = s.removedBlockers.get(blockerIdx) ?? 0;
  if (removed >= exclusiveChoicesCopyCap(s, blocker.exclusiveChoices)) {
    return false;
  }
  for (const aboveIdx of blocker.aboveBlockers) {
    if ((s.removedBlockers.get(aboveIdx) ?? 0) <= removed) {
      return false;
    }
  }
  return (s.stock.get(`${FURN_REM_PFX}${blocker.furniture}`) ?? 0) >= 1;
};

const checkRepairGenHousingPrecondition = (
  env: InternalEnv,
  s: SearchState,
  kind: Extract<OpKind, { readonly tag: 'repairGenHousing' }>,
): boolean => {
  if (
    s.repairedGenFurniture.has(kind.furnId) ||
    survivingPowerFurnCount(env.index, env.cone, s.stock, kind.furnId) < 1
  ) {
    return false;
  }
  return stateHasServiceNeeds({
    env,
    s,
    partNeeds: countStringEntries(kind.plan.partRequirements.map((r) => r.item)),
    partReqs: groupPartRequirements(kind.plan.partRequirements),
    qualities: kind.plan.qualities,
    cablesNeeded: 0,
  });
};

const checkSpecialOpPreconditions = (env: InternalEnv, s: SearchState, op: ConstructiveOp): boolean => {
  if (op.kind.tag === 'vehiclePeel') {
    const myRem = s.stock.get(op.inputs[0]!.key) ?? 0;
    return myRem >= 1 && !op.kind.blockers.some((bl) => myRem <= (s.stock.get(bl) ?? 0));
  }
  if (op.kind.tag === 'serviceStage') {
    return (
      (s.stock.get(`${STAGE_PFX}${op.kind.stageIdx}`) ?? 0) < 1 &&
      (op.kind.requiredPeels ?? []).every((vpKey) => (s.stock.get(vpKey) ?? 0) >= 1)
    );
  }
  if (op.kind.tag === 'firearmShot') {
    const guns = env.index.firearmsByCalibre.get(op.kind.calibre) ?? [];
    return guns.some((g) => (s.stock.get(`${ITEM_PFX}${g}`) ?? 0) >= 1);
  }
  if (op.kind.tag === 'lockDoor') {
    return (s.stock.get(`${ITEM_PFX}${op.kind.keyId}`) ?? 0) >= 1 && furnCount(s.stock, op.kind.furnId) >= 1;
  }
  if (op.kind.tag === 'removeBlocker') {
    return checkRemoveBlockerPrecondition(s, op.kind);
  }
  if (op.kind.tag === 'repairGenHousing') {
    return checkRepairGenHousingPrecondition(env, s, op.kind);
  }
  return true;
};

const checkSingleOpPreconditions = (env: InternalEnv, s: SearchState, op: ConstructiveOp): boolean => {
  if (isNoopInfiniteOp(env, s, op)) {
    return false;
  }
  if (
    (op.kind.tag === 'recipe' || op.kind.tag === 'itemRepair') &&
    !hasConditionalRecipeBook(env, s, op.kind.recipe.id)
  ) {
    return false;
  }
  if (op.kind.tag === 'itemRepair' && !hasRepairableDamagedBin(s, op.kind.itemId, op.kind.ceiling)) {
    return false;
  }
  if (!checkSpecialOpPreconditions(env, s, op)) {
    return false;
  }
  return hasSufficientInputsInState(s, op.inputs, env.state.preserveSoleItems);
};

const expandSingleOpBranches = (
  env: InternalEnv,
  postSpend: SearchState,
  op: ConstructiveOp,
): { readonly state: SearchState; readonly zeroFiniteCost: boolean }[] => {
  if (op.kind.tag !== 'recipe' && op.kind.tag !== 'itemRepair') {
    if (
      op.kind.tag === 'serviceStage' &&
      op.kind.requiredToolItem !== undefined &&
      usableStateToolCopyCount(postSpend, op.kind.requiredToolItem) < 1
    ) {
      return [];
    }
    return stateMeetsAllStaticQualities(env, postSpend, op.qualities)
      ? [{ state: postSpend, zeroFiniteCost: true }]
      : [];
  }
  const wsBranches = resolveWorkstationBranches({ env, postSpend, recipe: op.kind.recipe });
  const branches: { readonly state: SearchState; readonly zeroFiniteCost: boolean }[] = [];
  for (const wb of wsBranches) {
    branches.push(
      ...applyRecipeQualitiesToBranch({
        env,
        branchState: wb.state,
        qualities: op.kind.recipe.qualities,
        durationGameSeconds: wb.durationGameSeconds,
        activeFurnitureId: wb.activeFurnitureId,
        activeWitness: wb.activeWitness,
        initialZeroFiniteCost: wb.zeroFiniteCost,
      }),
    );
  }
  return branches;
};

const updateRepairedCellBin = (params: {
  readonly next: SearchState;
  readonly itemId: string;
  readonly cellKey: string;
  readonly nextLow: number;
  readonly nextHigh: number;
  readonly nextInc: boolean;
  readonly nextSupport?: ConditionSupport | undefined;
}): void => {
  const { next, itemId, cellKey, nextLow, nextHigh, nextInc, nextSupport } = params;
  const list = next.consumableCells.get(itemId);
  const match = list?.find((b) => b.count > 0 && cellBinIdentityKey(b) === cellKey);
  if (!(list && match)) {
    return;
  }
  const { charge, energyMicrojoules } = match;
  if (match.count !== Number.POSITIVE_INFINITY) {
    match.count -= 1;
    if (match.count <= 0) {
      const kept = list.filter((b) => b.count > 0);
      if (kept.length === 0) {
        next.consumableCells.delete(itemId);
      } else {
        next.consumableCells.set(itemId, kept);
      }
    }
  }
  addCellBin({
    map: next.consumableCells,
    itemId,
    count: 1,
    charge,
    energyMicrojoules,
    ...(nextLow < 1 || !nextInc
      ? { condition: nextLow, maxCondition: nextHigh, maxInclusive: nextInc, conditionSupport: nextSupport }
      : {}),
    keepZero: true,
  });
};

const applyDamagedBinRepairToState = (params: {
  readonly next: SearchState;
  readonly itemId: string;
  readonly targetBin: DamagedItemBin;
  readonly prevInc: boolean;
  readonly nextLow: number;
  readonly nextHigh: number;
  readonly nextInc: boolean;
  readonly nextSupport?: ConditionSupport | undefined;
  readonly cellKey?: string | undefined;
}): boolean => {
  const { next, itemId, targetBin, prevInc, nextLow, nextHigh, nextInc, nextSupport, cellKey } = params;
  const list = next.damagedItems.get(itemId);
  const match = list?.find(
    (b) =>
      b.count > 0 &&
      damagedBinMatches({
        bin: b,
        condition: targetBin.condition,
        maxCondition: targetBin.maxCondition,
        maxInclusive: prevInc,
        conditionSupport: targetBin.conditionSupport,
        minRepairCondition: targetBin.minRepairCondition,
      }),
  );
  if (!(list && match)) {
    return false;
  }
  decrementDamagedBinEntry(next.damagedItems, itemId, list, match);
  if (nextLow < 1 || !nextInc) {
    addDamagedItemBin(next.damagedItems, itemId, {
      count: 1,
      condition: nextLow,
      maxCondition: nextHigh,
      maxInclusive: nextInc,
      conditionSupport: nextSupport,
      minRepairCondition: targetBin.minRepairCondition,
    });
  } else {
    addPristineItemIfTracked(next, itemId, 1);
  }
  if (cellKey !== undefined) {
    updateRepairedCellBin({ next, itemId, cellKey, nextLow, nextHigh, nextInc, nextSupport });
  }
  return true;
};

const collectMatchingBrokenFilledVesselIndices = (s: SearchState, itemId: string): number[] => {
  const matchingIdx: number[] = [];
  for (let i = 0; i < s.brokenFilledVessels.length; i += 1) {
    const bfv = s.brokenFilledVessels[i]!;
    if (bfv.item === itemId && bfv.remainingCount > 0) {
      matchingIdx.push(i);
    }
  }
  return matchingIdx;
};

const clearBrokenFlagOnMatchingDonor = (
  donors: EmbeddedDonorState[],
  bfv: BrokenFilledVesselState,
  canPour: boolean,
): void => {
  for (const d of donors) {
    const vf = d.vesselFill;
    if (
      d.item === bfv.item &&
      d.remainingCount > 0 &&
      vf?.broken &&
      vf.liquid === bfv.liquid &&
      Math.abs(vf.volumeMicrolitres - bfv.volumeMicrolitres) <= EPSILON
    ) {
      if (d.remainingCount !== Number.POSITIVE_INFINITY) {
        d.remainingCount -= 1;
      }
      donors.push({
        item: d.item,
        remainingCount: 1,
        liquids: d.liquids,
        burnShare: d.burnShare,
        vesselFill: { liquid: vf.liquid, volumeMicrolitres: vf.volumeMicrolitres, pourable: canPour },
      });
      return;
    }
  }
};

const unlockSingleBrokenVesselBranch = (
  next: SearchState,
  vesselIdx: number,
  canPour: boolean,
  reuseNext: boolean,
): SearchState => {
  const branch = reuseNext ? next : cloneSearchState(next);
  const bfv = branch.brokenFilledVessels[vesselIdx]!;
  if (bfv.remainingCount !== Number.POSITIVE_INFINITY) {
    bfv.remainingCount = Math.max(0, bfv.remainingCount - 1);
  }
  if (canPour) {
    addPourableLiquid(branch, bfv.liquid, bfv.volumeMicrolitres);
  } else {
    addSealedFilledVessel(branch, {
      item: bfv.item,
      liquid: bfv.liquid,
      volumeMicrolitres: bfv.volumeMicrolitres,
      remainingCount: 1,
    });
  }
  clearBrokenFlagOnMatchingDonor(branch.embeddedDonors, bfv, canPour);
  branch.repairedBrokenFilled.add(`${bfv.item}\0${bfv.liquid}`);
  return branch;
};

const emitUnlockedBrokenVesselRepairBranches = (params: {
  readonly env: InternalEnv;
  readonly next: SearchState;
  readonly itemId: string;
  readonly wasBroken: boolean;
  readonly becameUsable: boolean;
  readonly out: SearchState[];
}): void => {
  const { env, next, itemId, wasBroken, becameUsable, out } = params;
  if (!(wasBroken && becameUsable)) {
    out.push(next);
    return;
  }
  const matchingIdx = collectMatchingBrokenFilledVesselIndices(next, itemId);
  if (matchingIdx.length === 0) {
    out.push(next);
    return;
  }
  const prevBrokenCount = addBounded(countBrokenItemCopies(next, itemId), 1);
  const brokenFilledCount = countBrokenFilledCopies(next, itemId);
  const hasBrokenEmptyAlternative =
    prevBrokenCount === Number.POSITIVE_INFINITY
      ? brokenFilledCount !== Number.POSITIVE_INFINITY
      : prevBrokenCount > brokenFilledCount;
  const canPour = env.index.registry.items.get(itemId)?.vessel?.pour !== undefined;
  for (let k = 0; k < matchingIdx.length; k += 1) {
    const reuseNext = !hasBrokenEmptyAlternative && k === matchingIdx.length - 1;
    out.push(unlockSingleBrokenVesselBranch(next, matchingIdx[k]!, canPour, reuseNext));
  }
  if (hasBrokenEmptyAlternative) {
    out.push(next);
  }
};

const emitTargetBinRepairBranches = (params: {
  readonly env: InternalEnv;
  readonly br: SearchState;
  readonly itemId: string;
  readonly targetBin: DamagedItemBin;
  readonly ceiling: number;
  readonly gain: number;
  readonly reuseLast: boolean;
  readonly out: SearchState[];
}): void => {
  const { env, br, itemId, targetBin, ceiling, gain, reuseLast, out } = params;
  const prevInc = binMaxInclusive(targetBin);
  const { nextLow, nextHigh, nextInc, nextSupport } = repairedConditionBounds({
    low: targetBin.condition,
    high: binUpperCondition(targetBin),
    maxInc: prevInc,
    support: targetBin.conditionSupport,
    ceiling,
    gain,
  });
  const matchingCells = (br.consumableCells.get(itemId) ?? []).filter(
    (b) =>
      b.count > 0 &&
      cellBinCondMatches({
        bin: b,
        condition: targetBin.condition,
        maxCondition: targetBin.maxCondition,
        maxInclusive: prevInc,
        conditionSupport: targetBin.conditionSupport,
      }),
  );
  const cellKeys: (string | undefined)[] =
    matchingCells.length > 0 ? matchingCells.map((c) => cellBinIdentityKey(c)) : [undefined];
  const wasBroken = targetBin.condition <= 0;
  const becameUsable = nextHigh > 0;
  for (let c = 0; c < cellKeys.length; c += 1) {
    const next = reuseLast && c === cellKeys.length - 1 ? br : cloneSearchState(br);
    if (
      applyDamagedBinRepairToState({
        next,
        itemId,
        targetBin,
        prevInc,
        nextLow,
        nextHigh,
        nextInc,
        nextSupport,
        cellKey: cellKeys[c],
      })
    ) {
      emitUnlockedBrokenVesselRepairBranches({ env, next, itemId, wasBroken, becameUsable, out });
    }
  }
};

const emitItemRepairOpBranches = (params: {
  readonly env: InternalEnv;
  readonly br: SearchState;
  readonly itemId: string;
  readonly ceiling: number;
  readonly gain: number;
  readonly out: SearchState[];
}): void => {
  const { env, br, itemId, ceiling, gain, out } = params;
  if ((br.stock.get(`${ITEM_PFX}${itemId}`) ?? 0) < 1) {
    return;
  }
  const qualifying = (br.damagedItems.get(itemId) ?? []).filter(
    (b) => b.count > 0 && damagedBinCanImproveUpper(b, ceiling),
  );
  for (let i = 0; i < qualifying.length; i += 1) {
    emitTargetBinRepairBranches({
      env,
      br,
      itemId,
      targetBin: qualifying[i]!,
      ceiling,
      gain,
      reuseLast: i === qualifying.length - 1,
      out,
    });
  }
};

const recordInfiniteOpReplenishingDrains = (
  env: InternalEnv,
  br: SearchState,
  inputs: readonly ResourceAmount[],
): void => {
  for (const inp of inputs) {
    if (inp.key.startsWith(LIQ_PFX) && inp.amount > EPSILON) {
      const liq = inp.key.slice(LIQ_PFX.length);
      if (br.infinitePourableLiquids.has(liq)) {
        recordReplenishingLiquidDrain(env, br, liq, Number.POSITIVE_INFINITY);
      }
    }
  }
};

const collectDistinctTankOverflowIndices = (
  entries: readonly VehicleTankOverflowState[],
  tankKey: string,
): { readonly distinctOvIndices: number[]; readonly totalOvCopies: number } => {
  const distinctOvIndices: number[] = [];
  const seenOv = new Set<string>();
  let totalOvCopies = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i]!;
    if (e.tankKey !== tankKey || e.remainingCount <= 0 || e.volumeMicrolitres <= EPSILON) {
      continue;
    }
    totalOvCopies = addBounded(totalOvCopies, e.remainingCount);
    const sig = `${e.liquid}@${canonNum(e.volumeMicrolitres)}`;
    if (!seenOv.has(sig)) {
      seenOv.add(sig);
      distinctOvIndices.push(i);
    }
  }
  return { distinctOvIndices, totalOvCopies };
};

const decrementStateOpenedVehicleTank = (s: SearchState, tankKey: string): void => {
  const prev = s.openedVehicleTanks.get(tankKey);
  if (!prev || prev.opened <= 0) {
    return;
  }
  s.openedVehicleTanks.set(tankKey, {
    opened: prev.opened === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, prev.opened - 1),
    peeledOpened: addBounded(prev.peeledOpened, 1),
    ...(prev.ownerPeeledAfterOpen ? { ownerPeeledAfterOpen: { ...prev.ownerPeeledAfterOpen } } : {}),
  });
};

const applySinglePeelOverflowRemoval = (
  branch: SearchState,
  ovIdx: number,
  tankKey: string,
  isCoverGated: boolean,
): { readonly liquid: string; readonly volumeMicrolitres: number } => {
  const ovEntry = branch.vehicleTankOverflow[ovIdx]!;
  const fill = { liquid: ovEntry.liquid, volumeMicrolitres: ovEntry.volumeMicrolitres };
  if (ovEntry.remainingCount !== Number.POSITIVE_INFINITY) {
    ovEntry.remainingCount -= 1;
  }
  compactVehicleTankOverflow(branch);
  debitFiniteLiquidPool(branch.vehicleTankLiquids, fill.liquid, fill.volumeMicrolitres);
  if (isCoverGated) {
    decrementStateOpenedVehicleTank(branch, tankKey);
  }
  return fill;
};

type VehicleTankFillerMode = 'none' | 'immediate' | 'coverGated';

const openedTankCountBeforePeel = (
  tankFillerMode: VehicleTankFillerMode,
  mountedBefore: number,
  openedVehicleTanks: ReadonlyMap<string, OpenedVehicleTankState>,
  tankKey: string,
): number => {
  if (tankFillerMode === 'immediate') {
    return mountedBefore;
  }
  if (tankFillerMode === 'coverGated') {
    return Math.min(mountedBefore, openedVehicleTanks.get(tankKey)?.opened ?? 0);
  }
  return 0;
};

const emitVehiclePeelOverflowBranches = (params: {
  readonly env: InternalEnv;
  readonly br: SearchState;
  readonly outputs: readonly ResourceAmount[];
  readonly chargeShare: number;
  readonly energyMicrojoules: number | undefined;
  readonly fitPart: string | undefined;
  readonly fitCondition: ReturnType<typeof opFitCondition>;
  readonly vehiclePeelKind: Extract<OpKind, { readonly tag: 'vehiclePeel' }>;
  readonly mountedBefore: number;
  readonly peelableBefore: number;
  readonly tankFillerMode: VehicleTankFillerMode;
  readonly out: SearchState[];
}): boolean => {
  const {
    env,
    br,
    outputs,
    chargeShare,
    energyMicrojoules,
    fitPart,
    fitCondition,
    vehiclePeelKind,
    mountedBefore,
    peelableBefore,
    tankFillerMode,
    out,
  } = params;
  const isCoverGated = tankFillerMode === 'coverGated';
  const tankKey = `${vehiclePeelKind.vIdx}:${vehiclePeelKind.fitId}`;
  const fitLiquid =
    vehiclePeelKind.fitLiquid && vehiclePeelKind.fitLiquid.volumeMicrolitres > EPSILON
      ? vehiclePeelKind.fitLiquid
      : undefined;
  const { distinctOvIndices, totalOvCopies } = collectDistinctTankOverflowIndices(br.vehicleTankOverflow, tankKey);
  if (distinctOvIndices.length === 0 && fitLiquid === undefined && !isCoverGated) {
    return false;
  }
  const openedBefore = openedTankCountBeforePeel(tankFillerMode, mountedBefore, br.openedVehicleTanks, tankKey);
  const emptyOpenedCopies = remainingEmptyTankCopies(openedBefore, totalOvCopies);
  const unopenedPeelable = tankFillerMode === 'immediate' ? 0 : remainingEmptyTankCopies(peelableBefore, openedBefore);
  let remainingEmits = distinctOvIndices.length + (emptyOpenedCopies > 0 ? 1 : 0) + (unopenedPeelable > 0 ? 1 : 0);
  const nextBranch = (): SearchState => {
    remainingEmits -= 1;
    return remainingEmits > 0 ? cloneSearchState(br) : br;
  };
  const creditPeel = (
    branch: SearchState,
    overflowPeelFill?: { readonly liquid: string; readonly volumeMicrolitres: number },
  ): void => {
    creditOpOutputs({
      env,
      s: branch,
      outputs,
      runs: 1,
      chargeShare,
      energyMicrojoules,
      fitPart,
      fitCondition,
      vehiclePeelKind,
      ...(overflowPeelFill === undefined ? {} : { overflowPeelFill }),
    });
    out.push(branch);
  };
  for (const ovIdx of distinctOvIndices) {
    const branch = nextBranch();
    creditPeel(branch, applySinglePeelOverflowRemoval(branch, ovIdx, tankKey, isCoverGated));
  }
  if (emptyOpenedCopies > 0) {
    const branch = nextBranch();
    if (isCoverGated) {
      decrementStateOpenedVehicleTank(branch, tankKey);
    }
    creditPeel(branch);
  }
  if (unopenedPeelable > 0) {
    creditPeel(nextBranch(), fitLiquid);
  }
  return true;
};

const finalizeSingleExecutedOpBranch = (params: {
  readonly env: InternalEnv;
  readonly op: ConstructiveOp;
  readonly br: SearchState;
  readonly zeroFiniteCost: boolean;
  readonly allInputsInfinite: boolean;
  readonly mountedBefore: number;
  readonly peelableBefore: number;
  readonly tankFillerMode: VehicleTankFillerMode;
  readonly opMeta: {
    readonly chargeShare: number;
    readonly energyMicrojoules: number | undefined;
    readonly fitPart: string | undefined;
    readonly fitCondition: ReturnType<typeof opFitCondition>;
    readonly housingConditionRange: ReturnType<typeof opHousingConditionRange>;
    readonly housingConditionMaxInclusive: ReturnType<typeof opHousingConditionMaxInclusive>;
    readonly vehiclePeelKind: Extract<OpKind, { readonly tag: 'vehiclePeel' }> | undefined;
  };
  readonly out: SearchState[];
}): void => {
  const { env, op, br, zeroFiniteCost, allInputsInfinite, mountedBefore, peelableBefore, tankFillerMode, opMeta, out } =
    params;
  const outputs = computeDynamicOpOutputs(env, op, br);
  const runs = op.kind.tag === 'recipe' && allInputsInfinite && zeroFiniteCost ? Number.POSITIVE_INFINITY : 1;
  if (runs === Number.POSITIVE_INFINITY && outputsFullySaturatedInState(env, br, op, outputs)) {
    return;
  }
  if (runs === Number.POSITIVE_INFINITY) {
    recordInfiniteOpReplenishingDrains(env, br, op.inputs);
  }
  if (
    opMeta.vehiclePeelKind !== undefined &&
    emitVehiclePeelOverflowBranches({
      env,
      br,
      outputs,
      chargeShare: opMeta.chargeShare,
      energyMicrojoules: opMeta.energyMicrojoules,
      fitPart: opMeta.fitPart,
      fitCondition: opMeta.fitCondition,
      vehiclePeelKind: opMeta.vehiclePeelKind,
      mountedBefore,
      peelableBefore,
      tankFillerMode,
      out,
    })
  ) {
    return;
  }
  creditOpOutputs({
    env,
    s: br,
    outputs,
    runs,
    chargeShare: opMeta.chargeShare,
    energyMicrojoules: opMeta.energyMicrojoules,
    fitPart: opMeta.fitPart,
    fitCondition: opMeta.fitCondition,
    housingConditionRange: opMeta.housingConditionRange,
    housingConditionMaxInclusive: opMeta.housingConditionMaxInclusive,
    vehiclePeelKind: opMeta.vehiclePeelKind,
  });
  out.push(br);
};

const finalizeExecutedOpBranches = (params: {
  readonly env: InternalEnv;
  readonly op: ConstructiveOp;
  readonly rawBranches: readonly { readonly state: SearchState; readonly zeroFiniteCost: boolean }[];
  readonly allInputsInfinite: boolean;
  readonly mountedBefore?: number | undefined;
  readonly peelableBefore?: number | undefined;
  readonly tankFillerMode?: VehicleTankFillerMode | undefined;
}): SearchState[] => {
  const {
    env,
    op,
    rawBranches,
    allInputsInfinite,
    mountedBefore = 0,
    peelableBefore = 0,
    tankFillerMode = 'none',
  } = params;
  const out: SearchState[] = [];
  if (op.kind.tag === 'itemRepair') {
    const { itemId, ceiling, gain } = op.kind;
    for (const { state: br } of rawBranches) {
      emitItemRepairOpBranches({ env, br, itemId, ceiling, gain, out });
    }
    return out;
  }
  const opMeta = {
    chargeShare: opChargeShare(op),
    energyMicrojoules: opChargeMicrojoules(op),
    fitPart: opFitPart(op),
    fitCondition: opFitCondition(op),
    housingConditionRange: opHousingConditionRange(op),
    housingConditionMaxInclusive: opHousingConditionMaxInclusive(op),
    vehiclePeelKind: op.kind.tag === 'vehiclePeel' ? op.kind : undefined,
  };
  for (const { state: br, zeroFiniteCost } of rawBranches) {
    finalizeSingleExecutedOpBranch({
      env,
      op,
      br,
      zeroFiniteCost,
      allInputsInfinite,
      mountedBefore,
      peelableBefore,
      tankFillerMode,
      opMeta,
      out,
    });
  }
  return out;
};

const collectRelevantPieceDisassemblyOutputs = (
  env: InternalEnv,
  rows: ReturnType<typeof computePieceDisassemblyDynamicRows>,
): ResourceAmount[] => {
  const yieldOutputs: ResourceAmount[] = [];
  for (const row of rows) {
    if (row.count <= 0) {
      continue;
    }
    const vessel = env.index.registry.items.get(row.item)?.vessel;
    const relevantLiq =
      vessel?.initialContents.kind === 'filled' && env.cone.coneLiquids.has(vessel.initialContents.liquid);
    if (env.cone.coneItems.has(row.item) || env.cone.coneConsumables.has(row.item) || relevantLiq) {
      yieldOutputs.push({ key: `${ITEM_PFX}${row.item}`, amount: row.count });
    }
  }
  return yieldOutputs;
};

const decrementLockedKeyedDoorStock = (
  stock: Map<string, number>,
  lkdKey: string,
  ldfKey: string | undefined,
): void => {
  if ((stock.get(lkdKey) ?? 0) > 0) {
    decrementStockKeyByOne(stock, lkdKey);
  }
  if (ldfKey !== undefined && (stock.get(ldfKey) ?? 0) > 0) {
    decrementStockKeyByOne(stock, ldfKey);
  }
};

const decrementBlockerKeyedLock = (params: {
  readonly env: InternalEnv;
  readonly start: SearchState;
  readonly furnId: string;
  readonly lockId: string | undefined;
  readonly lockLocked: boolean | undefined;
}): void => {
  const { env, start, furnId, lockId, lockLocked } = params;
  if (lockId === undefined) {
    return;
  }
  const keyed = `${furnId}\0${lockId}`;
  const lkdKey = `${LOCKKEYED_PFX}${keyed}`;
  const ukdKey = `${UKDOOR_PFX}${keyed}`;
  const ldfKey = env.cone.coneLockedDoorFurniture.has(furnId) ? `${LOCKFURN_PFX}${furnId}` : undefined;
  if (lockLocked) {
    decrementLockedKeyedDoorStock(start.stock, lkdKey, ldfKey);
    return;
  }
  if ((start.stock.get(ukdKey) ?? 0) > 0) {
    decrementStockKeyByOne(start.stock, ukdKey);
  } else if ((start.stock.get(lkdKey) ?? 0) > 0) {
    decrementLockedKeyedDoorStock(start.stock, lkdKey, ldfKey);
  }
};

const executeRemoveBlockerOp = (
  env: InternalEnv,
  s: SearchState,
  kind: Extract<OpKind, { readonly tag: 'removeBlocker' }>,
): SearchState[] => {
  const { blockerIdx, blocker, work } = kind;
  const start = cloneSearchState(s);
  if (!spendKey(start, `${FURN_REM_PFX}${blocker.furniture}`, 1, undefined)) {
    return [];
  }
  decrementBlockerKeyedLock({
    env,
    start,
    furnId: blocker.furniture,
    lockId: blocker.lockId,
    lockLocked: blocker.lockLocked,
  });
  const out: SearchState[] = [];
  for (const clamped of clampDoorLocksToStandingFurniture(env, start, blocker.furniture)) {
    if (!stateMeetsAllStaticQualities(env, clamped, work.qualities)) {
      continue;
    }
    const yieldOutputs = collectRelevantPieceDisassemblyOutputs(
      env,
      computePieceDisassemblyDynamicRows(env, work, clamped),
    );
    if (yieldOutputs.length > 0) {
      creditOpOutputs({ env, s: clamped, outputs: addMergedAmounts(yieldOutputs), runs: 1 });
    }
    clamped.removedBlockers.set(blockerIdx, (clamped.removedBlockers.get(blockerIdx) ?? 0) + 1);
    syncUnlockedConditionals(env, clamped);
    out.push(clamped);
  }
  return out;
};

const executeRepairGenHousingOp = (
  env: InternalEnv,
  s: SearchState,
  kind: Extract<OpKind, { readonly tag: 'repairGenHousing' }>,
): SearchState[] => {
  const spentStates = applyServicePartRequirementsBranches(env.index.registry, s, kind.plan.partRequirements, () => {
    env.powerBindingTruncated = true;
  });
  const out: SearchState[] = [];
  for (const next of spentStates) {
    if (
      survivingPowerFurnCount(env.index, env.cone, next.stock, kind.furnId) >= 1 &&
      stockMeetsServiceQualitiesAfterParts({
        env,
        s: next,
        partNeeds: new Map(),
        qualities: kind.plan.qualities,
      })
    ) {
      next.repairedGenFurniture.add(kind.furnId);
      out.push(next);
    }
  }
  return out;
};

const postSpendPassesSingleOpChecks = (env: InternalEnv, op: ConstructiveOp, postSpend: SearchState): boolean => {
  if (
    (op.kind.tag === 'recipe' || op.kind.tag === 'itemRepair') &&
    !postSpendSatisfiesRecipeVesselConservation(env, op.inputs, postSpend)
  ) {
    return false;
  }
  if (op.kind.tag === 'firearmShot') {
    const guns = env.index.firearmsByCalibre.get(op.kind.calibre) ?? [];
    if (!guns.some((g) => (postSpend.stock.get(`${ITEM_PFX}${g}`) ?? 0) >= 1)) {
      return false;
    }
  }
  return true;
};

const inputHasInfiniteEligibleSupply = (env: InternalEnv, s: SearchState, inp: ResourceAmount): boolean => {
  if ((s.stock.get(inp.key) ?? 0) !== Number.POSITIVE_INFINITY) {
    return false;
  }
  if (inp.key.startsWith(ITEM_PFX)) {
    const itemId = inp.key.slice(ITEM_PFX.length);
    const def = env.index.registry.items.get(itemId);
    if (def?.vessel !== undefined) {
      return solidVesselEligibleCount({ env, s, def, itemId }) === Number.POSITIVE_INFINITY;
    }
    return true;
  }
  if (inp.key.startsWith(LIQ_PFX)) {
    const liq = inp.key.slice(LIQ_PFX.length);
    if (transferableLiquidInState(env, s, liq) === Number.POSITIVE_INFINITY) {
      return true;
    }
    return s.sealedFilledVessels.some(
      (sfv) => sfv.liquid === liq && sfv.volumeMicrolitres > EPSILON && sfv.remainingCount === Number.POSITIVE_INFINITY,
    );
  }
  return true;
};

const vehiclePeelTankMetaBefore = (
  env: InternalEnv,
  s: SearchState,
  op: ConstructiveOp,
): {
  readonly mountedBefore: number;
  readonly peelableBefore: number;
  readonly tankFillerMode: VehicleTankFillerMode;
} => {
  if (op.kind.tag !== 'vehiclePeel') {
    return { mountedBefore: 0, peelableBefore: 0, tankFillerMode: 'none' };
  }
  const peelKind = op.kind;
  const mountedBefore = s.stock.get(`${VEH_PFX}${peelKind.vIdx}:${peelKind.fitId}`) ?? 0;
  const vCount = s.stock.get(`${VEH_OUTCOME_PFX}${peelKind.vIdx}`) ?? 0;
  const veh = env.world.vehicles[peelKind.vIdx];
  if (!(vCount > 0 && veh)) {
    return { mountedBefore, peelableBefore: mountedBefore, tankFillerMode: 'none' };
  }
  const plan = cachedVehicleFittingPlan(env.index, veh);
  const fit = plan.find((f) => f.id === peelKind.fitId);
  if (!fit) {
    return { mountedBefore, peelableBefore: mountedBefore, tankFillerMode: 'none' };
  }
  const partVessel = env.index.registry.items.get(fit.part)?.vessel;
  let tankFillerMode: VehicleTankFillerMode = 'none';
  if (partVessel && partVessel.capacityMicrolitres > 0) {
    if (tankHasImmediateMountedFiller(fit)) {
      tankFillerMode = 'immediate';
    } else if (tankHasAnyMountedFiller(fit)) {
      tankFillerMode = 'coverGated';
    }
  }
  const peelableBefore =
    fit.shutCoverId !== undefined && isFittingBlockedBy(plan, fit.id, fit.shutCoverId)
      ? unshutFittingCountInState({
          env,
          s,
          vIdx: peelKind.vIdx,
          vCount,
          plan,
          fittingId: fit.id,
          removable: fit.removable,
          shutCoverId: fit.shutCoverId,
        })
      : mountedBefore;
  return { mountedBefore, peelableBefore, tankFillerMode };
};

const executeSingleOp = (env: InternalEnv, s: SearchState, op: ConstructiveOp): SearchState[] => {
  if (!checkSingleOpPreconditions(env, s, op)) {
    return [];
  }
  if (op.kind.tag === 'removeBlocker') {
    return executeRemoveBlockerOp(env, s, op.kind);
  }
  if (op.kind.tag === 'repairGenHousing') {
    return executeRepairGenHousingOp(env, s, op.kind);
  }
  const { mountedBefore, peelableBefore, tankFillerMode } = vehiclePeelTankMetaBefore(env, s, op);
  const allInputsInfinite = op.inputs.every((inp) => inputHasInfiniteEligibleSupply(env, s, inp));
  let postSpends = spendInputsBranches({
    env,
    baseState: s,
    inputs: op.inputs,
  });
  if (postSpends.length === 0) {
    return [];
  }
  if (op.kind.tag === 'furnTakeApart' || op.kind.tag === 'furnRuin') {
    const fId = op.kind.furnId;
    postSpends = postSpends.flatMap((st) => clampDoorLocksToStandingFurniture(env, st, fId));
  }
  const expanded: ReturnType<typeof expandSingleOpBranches> = [];
  for (const postSpend of postSpends) {
    if (postSpendPassesSingleOpChecks(env, op, postSpend)) {
      expanded.push(...expandSingleOpBranches(env, postSpend, op));
    }
  }
  return finalizeExecutedOpBranches({
    env,
    op,
    rawBranches: expanded,
    allInputsInfinite,
    mountedBefore,
    peelableBefore,
    tankFillerMode,
  });
};

const creditEmbeddedDonorItemYields = (params: {
  readonly env: InternalEnv;
  readonly next: SearchState;
  readonly def: ItemDef;
  readonly opKind: 'disassembly' | 'salvage';
  readonly skillLvl: number;
}): void => {
  const { env, next, def, opKind, skillLvl } = params;
  const { index, cone } = env;
  let yields: readonly { readonly item: string; readonly count: number }[] = [];
  if (opKind === 'disassembly' && def.disassembly) {
    yields = disassemblyOutputs(def, skillLvl, (q) => stateHandheldModifierLevel(index, next, q), 'disassembly');
  } else if (opKind === 'salvage' && def.salvage) {
    yields = def.salvage;
  }
  for (const y of yields) {
    if (cone.coneItems.has(y.item)) {
      addStock(next.stock, `${ITEM_PFX}${y.item}`, y.count);
      creditConsumable({ index, s: next, cone, itemId: y.item, count: y.count, chargeShare: 1 });
    }
    creditFilledVesselInitialLiquid(env, next, y.item, y.count);
  }
};

const trySelfBurnFilledSealedDonor = (params: {
  readonly env: InternalEnv;
  readonly base: SearchState;
  readonly donorItem: string;
  readonly def: ItemDef;
  readonly vf: EmbeddedDonorVesselFill;
}): boolean => {
  const { env, base, donorItem, def, vf } = params;
  if (!canSelfBurnLiquid(def, vf.liquid)) {
    return false;
  }
  const needsFire = lightNeedsFirestarter(def);
  if (needsFire && availableStateIgniterCycles(env.index, base, donorItem) < 1) {
    return false;
  }
  const match =
    base.sealedFilledVessels.find(
      (sfv) =>
        sfv.item === donorItem &&
        sfv.liquid === vf.liquid &&
        sfv.remainingCount > 0 &&
        Math.abs(sfv.volumeMicrolitres - vf.volumeMicrolitres) <= EPSILON,
    ) ??
    base.sealedFilledVessels.find(
      (sfv) => sfv.item === donorItem && sfv.liquid === vf.liquid && sfv.remainingCount > 0,
    );
  if (!match) {
    return false;
  }
  if (match.remainingCount !== Number.POSITIVE_INFINITY) {
    match.remainingCount -= 1;
  }
  compactSealedFilledVessels(base);
  syncLiquidStockKey(base, vf.liquid);
  if (needsFire) {
    debitStateIgniterCycles(env.index, base, 1, donorItem);
  }
  return true;
};

const spendEmbeddedDonorItemStates = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly donorIdx: number;
  readonly donor: EmbeddedDonorState;
  readonly def: ItemDef;
}): SearchState[] => {
  const { env, s, donorIdx, donor, def } = params;
  const { index, state } = env;
  if (donor.vesselFill?.broken) {
    return [];
  }
  const base = cloneSearchState(s);
  const clonedDonor = base.embeddedDonors[donorIdx]!;
  if (clonedDonor.remainingCount !== Number.POSITIVE_INFINITY) {
    clonedDonor.remainingCount = Math.max(0, clonedDonor.remainingCount - 1);
  }
  const preServ =
    def.vessel !== undefined && isLiquidFuelLight(def)
      ? serviceableSelfBurnableLightCopies(env, base, def, donor.item)
      : 0;
  const spentLightPreServiceable = preServ > 0 ? new Map([[donor.item, preServ]]) : undefined;
  if (donor.vesselFill && !donor.vesselFill.pourable) {
    if (!trySelfBurnFilledSealedDonor({ env, base, donorItem: donor.item, def, vf: donor.vesselFill })) {
      return [];
    }
    return spendKeyBranches({
      registry: index.registry,
      s: base,
      key: `${ITEM_PFX}${donor.item}`,
      amount: 1,
      preserveSoleItems: state.preserveSoleItems,
      onTruncated: () => {
        env.powerBindingTruncated = true;
      },
      skipDonorBranching: true,
    });
  }
  let postBurnStates: SearchState[] = [base];
  if (def.vessel !== undefined) {
    const minKeep = state.preserveSoleItems?.has(donor.item) ? 1 : 0;
    if (solidVesselEligibleCount({ env, s: base, def, itemId: donor.item }) < 1 + minKeep) {
      return [];
    }
    postBurnStates = burnSelfFuelForSolidVesselSpend({
      env,
      s: base,
      def,
      itemId: donor.item,
      spendCount: 1,
      minKeep,
    }).states;
  }
  const spentRaw = spendKeyOnFrontier({
    registry: index.registry,
    states: postBurnStates,
    key: `${ITEM_PFX}${donor.item}`,
    amount: 1,
    preserveSoleItems: state.preserveSoleItems,
    trackedItemIds: [donor.item],
    onTruncated: () => {
      env.powerBindingTruncated = true;
    },
    skipDonorBranching: true,
  });
  return def.vessel === undefined
    ? spentRaw
    : reconcileFrontierPourableLiquids(env, spentRaw, spentLightPreServiceable);
};

interface EmbeddedRecoveryBranch {
  readonly state: SearchState;
  readonly placedAny: boolean;
  readonly reservedPourable: ReadonlyMap<string, number>;
  readonly unreservedBasePourable: ReadonlyMap<string, number>;
}

const receiverAcceptsGroupKey = (accepts: 'any' | readonly string[], multiLiquid: boolean): string => {
  if (!multiLiquid) {
    return '_';
  }
  return accepts === 'any' ? '*' : [...accepts].sort(compareCodeUnits).join(',');
};

const stateEmptyReceiverConsumesInfiniteCredit = (
  env: InternalEnv,
  s: SearchState,
  def: ItemDef | undefined,
  vId: string,
): boolean => {
  const usable = env.state.replenishingPristineItems.has(vId)
    ? Number.POSITIVE_INFINITY
    : usableStateToolCopyCount(s, vId);
  const preSealed = countSealedFilledCopies({ env, s, def, itemId: vId, nonBurnableOnly: false });
  return (
    !isReplenishingServiceableEmptyVessel(env, vId) &&
    usable === Number.POSITIVE_INFINITY &&
    preSealed === Number.POSITIVE_INFINITY
  );
};

const emptyNonPourableReceiverKey = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly def: ItemDef;
  readonly vId: string;
  readonly multiLiquid: boolean;
}): string => {
  const { env, s, def, vId, multiLiquid } = params;
  const vessel = def.vessel!;
  const acceptsKey = receiverAcceptsGroupKey(vessel.accepts, multiLiquid);
  const solidBit = env.cone.coneSolidVesselItems.has(vId) ? 1 : 0;
  const donorBit = countEmptyEmbeddedDonorsForItem(s.embeddedDonors, vId) > 0 ? 1 : 0;
  const infCreditBit = stateEmptyReceiverConsumesInfiniteCredit(env, s, def, vId) ? 1 : 0;
  const capPart = multiLiquid ? `@${vessel.capacityMicrolitres}` : '';
  return `${acceptsKey}${capPart}@${solidBit}@${donorBit}@${infCreditBit}`;
};

const collectBestEmptyNonPourableReceivers = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly multiLiquid: boolean;
}): { readonly itemId: string; readonly received: number }[] => {
  const { env, s, liquid, volumeMicrolitres, multiLiquid } = params;
  const bestByKey = new Map<string, { readonly itemId: string; readonly received: number }>();
  const consider = (vId: string): void => {
    const def = env.index.registry.items.get(vId);
    const vessel = def?.vessel;
    if (!vessel || vessel.pour !== undefined || vessel.capacityMicrolitres <= EPSILON) {
      return;
    }
    if (looseServiceableNonSealedCopies(env, s, vId) < 1) {
      return;
    }
    const received = Math.min(volumeMicrolitres, vessel.capacityMicrolitres);
    if (received <= EPSILON) {
      return;
    }
    const key = emptyNonPourableReceiverKey({ env, s, def: def!, vId, multiLiquid });
    const prev = bestByKey.get(key);
    if (!prev || received > prev.received + EPSILON) {
      bestByKey.set(key, { itemId: vId, received });
    }
  };
  for (const vId of env.index.fillableVesselsByLiquid.get(liquid) ?? []) {
    consider(vId);
  }
  for (const vId of env.index.anyFillableVessels) {
    consider(vId);
  }
  return [...bestByKey.values()];
};

const findBestPartialSealedReceiver = (
  env: InternalEnv,
  s: SearchState,
  liquid: string,
  volumeMicrolitres: number,
): { readonly idx: number; readonly received: number } | undefined => {
  let bestIdx = -1;
  let bestReceived = 0;
  for (let i = 0; i < s.sealedFilledVessels.length; i += 1) {
    const sfv = s.sealedFilledVessels[i]!;
    if (sfv.remainingCount <= 0 || sfv.liquid !== liquid) {
      continue;
    }
    const cap = env.index.registry.items.get(sfv.item)?.vessel?.capacityMicrolitres ?? 0;
    const received = Math.min(volumeMicrolitres, Math.max(0, cap - sfv.volumeMicrolitres));
    if (received > bestReceived + EPSILON) {
      bestReceived = received;
      bestIdx = i;
    }
  }
  return bestIdx >= 0 ? { idx: bestIdx, received: bestReceived } : undefined;
};

const expandPourableRecoveredLiquidBranches = (params: {
  readonly env: InternalEnv;
  readonly branch: EmbeddedRecoveryBranch;
  readonly recoveryKey: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly multiLiquid: boolean;
  readonly nextFrontier: EmbeddedRecoveryBranch[];
}): number => {
  const { env, branch, recoveryKey, liquid, volumeMicrolitres, multiLiquid, nextFrontier } = params;
  const { state, reservedPourable, unreservedBasePourable } = branch;
  const pourRes = collectSinglePourableVesselReceipts({
    index: env.index,
    liquid,
    recoveredVolume: volumeMicrolitres,
    unreservedBasePourable,
    pourableVesselCount: (vId) => {
      const baseCnt = serviceablePourableVesselCount(env, state, vId);
      return baseCnt === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.max(0, baseCnt - (reservedPourable.get(vId) ?? 0));
    },
    multiLiquid,
  });
  if (pourRes.unproven) {
    env.powerBindingTruncated = true;
  }
  let bestPourReceived = 0;
  for (const cand of pourRes.candidates) {
    bestPourReceived = Math.max(bestPourReceived, cand.received);
    const next = cloneSearchState(state);
    addPourableLiquid(next, liquid, cand.received);
    next.recoveredEmbeddedLiquids.add(recoveryKey);
    const nextReserved = new Map(reservedPourable);
    nextReserved.set(cand.vesselId, (nextReserved.get(cand.vesselId) ?? 0) + 1);
    const nextUnreserved = new Map(unreservedBasePourable);
    if (cand.nextRemSame > EPSILON) {
      nextUnreserved.set(liquid, cand.nextRemSame);
    } else {
      nextUnreserved.delete(liquid);
    }
    nextFrontier.push({
      state: next,
      placedAny: true,
      reservedPourable: nextReserved,
      unreservedBasePourable: nextUnreserved,
    });
  }
  return bestPourReceived;
};

const expandRecoveredPartialSealedBranch = (params: {
  readonly env: InternalEnv;
  readonly branch: EmbeddedRecoveryBranch;
  readonly recoveryKey: string;
  readonly liquid: string;
  readonly partial: { readonly idx: number; readonly received: number };
  readonly nextFrontier: EmbeddedRecoveryBranch[];
}): void => {
  const { env, branch, recoveryKey, liquid, partial, nextFrontier } = params;
  const { state, reservedPourable, unreservedBasePourable } = branch;
  const next = cloneSearchState(state);
  const sfv = next.sealedFilledVessels[partial.idx]!;
  const sfvItem = sfv.item;
  const oldVol = sfv.volumeMicrolitres;
  const origCount = sfv.remainingCount;
  const newVol = oldVol + partial.received;
  const matchingDonorCount = countMatchingSealedEmbeddedDonors(next.embeddedDonors, sfvItem, liquid, oldVol);
  if (sfv.remainingCount !== Number.POSITIVE_INFINITY) {
    sfv.remainingCount = Math.max(0, sfv.remainingCount - 1);
  }
  addSealedFilledVessel(next, {
    item: sfvItem,
    liquid,
    volumeMicrolitres: newVol,
    remainingCount: 1,
  });
  compactSealedFilledVessels(next);
  next.recoveredEmbeddedLiquids.add(recoveryKey);
  const donorOut: SearchState[] = [];
  expandStateDonorBranch({
    env,
    s: next,
    matches: (d) => {
      const vf = d.vesselFill;
      return Boolean(
        d.item === sfvItem &&
          vf &&
          !vf.pourable &&
          !vf.broken &&
          vf.liquid === liquid &&
          Math.abs(vf.volumeMicrolitres - oldVol) <= EPSILON,
      );
    },
    active: [{ copies: 1, nextFill: { liquid, volumeMicrolitres: newVol, pourable: false } }],
    nonDonorCount: computeFreeNonDonorCount(origCount, matchingDonorCount),
    preferNonDonorFirst: true,
    out: donorOut,
  });
  for (const br of donorOut) {
    nextFrontier.push({ state: br, placedAny: true, reservedPourable, unreservedBasePourable });
  }
};

const expandRecoveredEmptyNonPourableBranch = (params: {
  readonly env: InternalEnv;
  readonly branch: EmbeddedRecoveryBranch;
  readonly recoveryKey: string;
  readonly liquid: string;
  readonly cand: { readonly itemId: string; readonly received: number };
  readonly nextFrontier: EmbeddedRecoveryBranch[];
}): void => {
  const { env, branch, recoveryKey, liquid, cand, nextFrontier } = params;
  const { state, reservedPourable, unreservedBasePourable } = branch;
  const next = cloneSearchState(state);
  const def = env.index.registry.items.get(cand.itemId);
  const freeAvailable = looseServiceableNonSealedCopies(env, next, cand.itemId);
  const consumesInfiniteEmptyCredit = stateEmptyReceiverConsumesInfiniteCredit(env, next, def, cand.itemId);
  const emptyDonorCount = countEmptyEmbeddedDonorsForItem(next.embeddedDonors, cand.itemId);
  addSealedFilledVessel(next, { item: cand.itemId, liquid, volumeMicrolitres: cand.received, remainingCount: 1 });
  if (consumesInfiniteEmptyCredit) {
    debitServiceableFreedSealedEmpty(next, cand.itemId, 1);
  }
  next.recoveredEmbeddedLiquids.add(recoveryKey);
  const donorOut: SearchState[] = [];
  expandStateDonorBranch({
    env,
    s: next,
    matches: (d) => d.item === cand.itemId && d.vesselFill === undefined,
    active: [{ copies: 1, nextFill: { liquid, volumeMicrolitres: cand.received, pourable: false } }],
    nonDonorCount: computeFreeNonDonorCount(freeAvailable, emptyDonorCount),
    preferNonDonorFirst: true,
    out: donorOut,
  });
  for (const br of donorOut) {
    nextFrontier.push({ state: br, placedAny: true, reservedPourable, unreservedBasePourable });
  }
};

const expandSingleRecoveredLiquidBranch = (params: {
  readonly env: InternalEnv;
  readonly branch: EmbeddedRecoveryBranch;
  readonly donorItem: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly multiLiquid: boolean;
  readonly nextFrontier: EmbeddedRecoveryBranch[];
}): void => {
  const { env, branch, donorItem, liquid, volumeMicrolitres, multiLiquid, nextFrontier } = params;
  const { state } = branch;
  const recoveryKey = `${donorItem}\0${liquid}`;
  const bestPourReceived = expandPourableRecoveredLiquidBranches({
    env,
    branch,
    recoveryKey,
    liquid,
    volumeMicrolitres,
    multiLiquid,
    nextFrontier,
  });
  const partial = findBestPartialSealedReceiver(env, state, liquid, volumeMicrolitres);
  if (partial && (multiLiquid || partial.received > bestPourReceived + EPSILON)) {
    expandRecoveredPartialSealedBranch({ env, branch, recoveryKey, liquid, partial, nextFrontier });
  }
  const partialBest = partial?.received ?? 0;
  for (const cand of collectBestEmptyNonPourableReceivers({ env, s: state, liquid, volumeMicrolitres, multiLiquid })) {
    if (!multiLiquid && cand.received <= Math.max(bestPourReceived, partialBest) + EPSILON) {
      continue;
    }
    expandRecoveredEmptyNonPourableBranch({ env, branch, recoveryKey, liquid, cand, nextFrontier });
  }
  if (multiLiquid) {
    nextFrontier.push(branch);
  }
};

const expandRecoveredEmbeddedDonorLiquidStates = (
  env: InternalEnv,
  base: SearchState,
  donorItem: string,
  recovered: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[],
): SearchState[] => {
  const multiLiquid = recovered.length > 1;
  const initUnreserved = new Map<string, number>();
  for (const [liq, vol] of base.pourableLiquids) {
    if (vol > EPSILON && Number.isFinite(vol)) {
      initUnreserved.set(liq, vol);
    }
  }
  let frontier: EmbeddedRecoveryBranch[] = [
    { state: base, placedAny: false, reservedPourable: new Map(), unreservedBasePourable: initUnreserved },
  ];
  for (const r of recovered) {
    const nextFrontier: EmbeddedRecoveryBranch[] = [];
    for (const branch of frontier) {
      expandSingleRecoveredLiquidBranch({
        env,
        branch,
        donorItem,
        liquid: r.liquid,
        volumeMicrolitres: r.volumeMicrolitres,
        multiLiquid,
        nextFrontier,
      });
    }
    frontier = nextFrontier;
    if (frontier.length === 0) {
      return [];
    }
  }
  return frontier.filter((b) => b.placedAny).map((b) => b.state);
};

const tryApplyEmbeddedDonorOp = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly donorIdx: number;
  readonly donor: EmbeddedDonorState;
  readonly def: ItemDef;
  readonly synth: Parameters<typeof disassemblyLiquidOutputs>[1];
  readonly opKind: 'disassembly' | 'salvage';
}): SearchState[] => {
  const { env, s, donorIdx, donor, def, synth, opKind } = params;
  const { index, state, cone } = env;
  const { registry } = index;
  const spentStates = spendEmbeddedDonorItemStates({ env, s, donorIdx, donor, def });
  const out: SearchState[] = [];
  const role = opKind === 'disassembly' ? def.disassembly?.skill : def.salvageLiquidRecovery?.skill;
  const skillLvl =
    role !== undefined && claimed(registry.skills, role)
      ? (state.skills.get(role) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
  for (const next of spentStates) {
    if (opKind === 'disassembly' && !stateMeetsAllStaticQualities(env, next, def.disassembly?.qualities)) {
      continue;
    }
    const recovered = disassemblyLiquidOutputs(registry, synth, skillLvl, {
      toolLevel: (q) => stateHandheldModifierLevel(index, next, q),
      operation: opKind,
    }).filter((r) => r.volumeMicrolitres > EPSILON && cone.coneLiquids.has(r.liquid));
    if (recovered.length === 0) {
      continue;
    }
    for (const receivedState of expandRecoveredEmbeddedDonorLiquidStates(env, next, donor.item, recovered)) {
      creditEmbeddedDonorItemYields({ env, next: receivedState, def, opKind, skillLvl });
      out.push(receivedState);
    }
  }
  return out;
};

const embeddedDonorOpKinds = (def: ItemDef): ('disassembly' | 'salvage')[] => {
  const ops: ('disassembly' | 'salvage')[] = [];
  if (def.disassembly?.liquidRecovery) {
    ops.push('disassembly');
  }
  if (def.salvageLiquidRecovery) {
    ops.push('salvage');
  }
  return ops;
};

const buildSyntheticEmbeddedDonor = (
  def: ItemDef,
  donor: EmbeddedDonorState,
): Parameters<typeof disassemblyLiquidOutputs>[1] => {
  const burnSecs = def.light?.burnTimeGameHours;
  return {
    uid: 0,
    type: donor.item,
    count: 1,
    condition: 1,
    craftedLiquids: donor.liquids.map((r) => ({ liquid: r.liquid, volumeMicrolitres: r.volumeMicrolitres })),
    ...(burnSecs === undefined || donor.burnShare >= 1 ? {} : { burnRemainingGameSeconds: burnSecs * donor.burnShare }),
  };
};

const expandSingleEmbeddedDonor = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly donorIdx: number;
  readonly donor: EmbeddedDonorState;
  readonly seen: Set<string>;
  readonly out: SearchState[];
}): void => {
  const { env, s, donorIdx, donor, seen, out } = params;
  if (donor.remainingCount <= 0 || !donor.liquids.some((l) => env.cone.coneLiquids.has(l.liquid))) {
    return;
  }
  const def = env.index.registry.items.get(donor.item);
  const ops = def ? embeddedDonorOpKinds(def) : [];
  const sig = `${donor.item}@${formatCondNum(donor.burnShare)}${formatDonorVesselFill(donor.vesselFill)}[${donor.liquids.map((l) => `${l.liquid}=${l.volumeMicrolitres}`).join(',')}]`;
  if (!def || ops.length === 0 || seen.has(sig)) {
    return;
  }
  seen.add(sig);
  const synth = buildSyntheticEmbeddedDonor(def, donor);
  for (const opKind of ops) {
    for (const next of tryApplyEmbeddedDonorOp({ env, s, donorIdx, donor, def, synth, opKind })) {
      out.push(next);
    }
  }
};

const expandEmbeddedDonorActions = (env: InternalEnv, s: SearchState): SearchState[] => {
  if (s.embeddedDonors.length === 0) {
    return [];
  }
  const out: SearchState[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < s.embeddedDonors.length; i += 1) {
    expandSingleEmbeddedDonor({ env, s, donorIdx: i, donor: s.embeddedDonors[i]!, seen, out });
  }
  return out;
};

const collectBlockedPourableDemandLiquids = (env: InternalEnv, s: SearchState): Set<string> => {
  const blocked = new Set<string>();
  for (const liq of env.cone.coneLiquids) {
    if (
      accessibleVehicleTankLiquidForLiquid(env, s, liq) > EPSILON &&
      !hasUnoccupiedPourableVesselInState(env, s, liq)
    ) {
      blocked.add(liq);
    }
  }
  for (const d of s.embeddedDonors) {
    if (d.remainingCount <= 0) {
      continue;
    }
    for (const l of d.liquids) {
      if (env.cone.coneLiquids.has(l.liquid) && !hasUnoccupiedPourableVesselInState(env, s, l.liquid)) {
        blocked.add(l.liquid);
      }
    }
  }
  return blocked;
};

const holderTotalRoomForSingleLiquid = (holders: readonly ConcreteOverflowHolder[], liquid: string): number => {
  let total = 0;
  for (const h of holders) {
    if (h.capacity <= EPSILON || h.count <= 0) {
      continue;
    }
    if (h.accepts === 'any' || h.accepts.includes(liquid)) {
      total = addBounded(total, scaleAmount(h.capacity, h.count, MAX_LIQUID_MICROLITRES), MAX_LIQUID_MICROLITRES);
    }
  }
  return total;
};

const appendSingleFinitePourableOffload = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly otherLiq: string;
  readonly vol: number;
  readonly out: SearchState[];
}): void => {
  const { env, s, otherLiq, vol, out } = params;
  const { holders, maxFirestarterCycles } = buildConcreteOverflowHolders({
    env,
    s,
    targetLiquids: new Map([[otherLiq, vol]]),
  });
  const maxOffload = Math.min(vol, holderTotalRoomForSingleLiquid(holders, otherLiq));
  if (maxOffload <= EPSILON) {
    return;
  }
  const result = findConcreteLiquidOverflowAssignments({
    demands: new Map([[otherLiq, maxOffload]]),
    holders,
  });
  if (result.unproven) {
    env.powerBindingTruncated = true;
  }
  if (!result.ok) {
    return;
  }
  for (const allocs of result.assignments) {
    if (countFirestarterAllocCycles(allocs) > maxFirestarterCycles) {
      continue;
    }
    const next = cloneSearchState(s);
    const rem = Math.max(0, vol - maxOffload);
    if (rem <= EPSILON) {
      next.pourableLiquids.delete(otherLiq);
    } else {
      next.pourableLiquids.set(otherLiq, rem);
    }
    for (const nextSt of applyConcreteOverflowAllocationsBranches(env, next, allocs)) {
      syncLiquidStockKey(nextSt, otherLiq);
      out.push(nextSt);
    }
  }
};

const resolveAccessibleTankFitting = (
  env: InternalEnv,
  s: SearchState,
  tankKey: string,
):
  | {
      readonly vIdx: number;
      readonly fitId: string;
      readonly plan: readonly VehicleFittingPlan[];
      readonly fit: VehicleFittingPlan;
      readonly partVessel: NonNullable<ItemDef['vessel']>;
    }
  | undefined => {
  const sep = tankKey.indexOf(':');
  if (sep <= 0) {
    return undefined;
  }
  const vIdx = Number(tankKey.slice(0, sep));
  const fitId = tankKey.slice(sep + 1);
  const vCount = s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0;
  const veh = env.world.vehicles[vIdx];
  if (!(vCount > 0 && veh)) {
    return undefined;
  }
  const plan = cachedVehicleFittingPlan(env.index, veh);
  const fit = findVehicleFittingInPlan(plan, fitId);
  const partVessel = fit ? env.index.registry.items.get(fit.part)?.vessel : undefined;
  if (!(fit && partVessel && partVessel.capacityMicrolitres > 0)) {
    return undefined;
  }
  if (mountedTankAccessibleCountInState({ env, s, vIdx, vCount, plan, fit }) <= 0) {
    return undefined;
  }
  return { vIdx, fitId, plan, fit, partVessel };
};

const tankAcceptsOtherConeLiquid = (
  coneLiquids: ReadonlySet<string>,
  accepts: 'any' | readonly string[],
  occupiedLiquid: string,
): boolean => {
  for (const liq of coneLiquids) {
    if (liq !== occupiedLiquid && (accepts === 'any' || accepts.includes(liq))) {
      return true;
    }
  }
  return false;
};

const tankHasPeelableFillerOwnerInCone = (
  cone: ConeData,
  vIdx: number,
  plan: readonly VehicleFittingPlan[],
  fit: VehicleFittingPlan,
): boolean => {
  for (const o of fit.fillerOwners ?? []) {
    const oFit = plan.find((f) => f.id === o.ownerId);
    if (
      oFit?.removable &&
      (cone.coneItems.has(oFit.part) || cone.coneVehiclePeels.has(`${VEH_PEEL_PFX}${vIdx}:${o.ownerId}`))
    ) {
      return true;
    }
  }
  return false;
};

const isDrainableVehicleTankEntry = (env: InternalEnv, s: SearchState, e: VehicleTankOverflowState): boolean => {
  if (!(e.remainingCount > 0 && Number.isFinite(e.remainingCount) && e.volumeMicrolitres > EPSILON)) {
    return false;
  }
  if (!env.cone.coneLiquids.has(e.liquid)) {
    return false;
  }
  const resolved = resolveAccessibleTankFitting(env, s, e.tankKey);
  if (!resolved) {
    return false;
  }
  const { vIdx, fitId, plan, fit, partVessel } = resolved;
  const req = env.requiredReceivableVehicleTank;
  if (req !== undefined && req.vIdx === vIdx && req.fitId === fitId && e.liquid !== req.liquid) {
    return true;
  }
  if (tankAcceptsOtherConeLiquid(env.cone.coneLiquids, partVessel.accepts, e.liquid)) {
    return true;
  }
  if (fit.removable && env.cone.coneItems.has(fit.part)) {
    return true;
  }
  return tankHasPeelableFillerOwnerInCone(env.cone, vIdx, plan, fit);
};

const computeLoosePourableRoomForLiquid = (
  env: InternalEnv,
  s: SearchState,
  liquid: string,
  maxNeeded: number,
): number => {
  if (maxNeeded <= EPSILON) {
    return 0;
  }
  const compatible = [...(env.index.fillableVesselsByLiquid.get(liquid) ?? []), ...env.index.anyFillableVessels];
  for (const candId of compatible) {
    if (serviceablePourableVesselCount(env, s, candId) === Number.POSITIVE_INFINITY) {
      return maxNeeded;
    }
  }
  const testAdd = (delta: number): boolean => {
    const demand = new Map<string, number>(s.pourableLiquids);
    demand.set(liquid, addBounded(demand.get(liquid) ?? 0, delta, MAX_LIQUID_MICROLITRES));
    const res = unconsumedVesselCapacityCoversLiquids({
      index: env.index,
      liquidSpend: demand,
      vesselCountAfterSpend: (vId) => serviceablePourableVesselCount(env, s, vId),
    });
    if (res.unproven) {
      env.powerBindingTruncated = true;
    }
    return res.ok;
  };
  if (testAdd(maxNeeded)) {
    return maxNeeded;
  }
  if (maxNeeded < 1 || !testAdd(1)) {
    return 0;
  }
  let lo = 1;
  let hi = Math.floor(maxNeeded) - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (testAdd(mid)) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
};

const appendVehicleTankDrainToLooseActions = (env: InternalEnv, s: SearchState, out: SearchState[]): void => {
  if (s.vehicleTankOverflow.length === 0) {
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < s.vehicleTankOverflow.length; i += 1) {
    const e = s.vehicleTankOverflow[i]!;
    if (!isDrainableVehicleTankEntry(env, s, e)) {
      continue;
    }
    const sig = `${e.tankKey}\0${e.liquid}@${canonNum(e.volumeMicrolitres)}`;
    if (seen.has(sig)) {
      continue;
    }
    seen.add(sig);
    const take = computeLoosePourableRoomForLiquid(env, s, e.liquid, e.volumeMicrolitres);
    if (take <= EPSILON) {
      continue;
    }
    const next = cloneSearchState(s);
    const entry = next.vehicleTankOverflow[i]!;
    entry.remainingCount -= 1;
    const leftVol = Math.max(0, e.volumeMicrolitres - take);
    if (leftVol > EPSILON) {
      addVehicleTankOverflowEntry(next, {
        tankKey: e.tankKey,
        liquid: e.liquid,
        volumeMicrolitres: leftVol,
        remainingCount: 1,
      });
    }
    compactVehicleTankOverflow(next);
    debitFiniteLiquidPool(next.vehicleTankLiquids, e.liquid, take);
    addPourableLiquid(next, e.liquid, take);
    syncLiquidStockKey(next, e.liquid);
    out.push(next);
  }
};

const appendFinitePourableOffloadActions = (
  env: InternalEnv,
  s: SearchState,
  blockedLiquids: ReadonlySet<string>,
  out: SearchState[],
): void => {
  const hasBlockedDrainableTank = s.vehicleTankOverflow.some(
    (e) =>
      isDrainableVehicleTankEntry(env, s, e) &&
      computeLoosePourableRoomForLiquid(env, s, e.liquid, e.volumeMicrolitres) < e.volumeMicrolitres - EPSILON,
  );
  for (const [otherLiq, vol] of s.pourableLiquids) {
    if (!(vol > EPSILON && Number.isFinite(vol))) {
      continue;
    }
    if (
      blockedLiquids.size === 0 &&
      (s.drainedReplenishingLiquid.get(otherLiq) ?? 0) <= EPSILON &&
      !hasBlockedDrainableTank
    ) {
      continue;
    }
    appendSingleFinitePourableOffload({ env, s, otherLiq, vol, out });
  }
};

const minNeededPourableCopiesOfSelf = (env: InternalEnv, s: SearchState, selfId: string, selfCount: number): number => {
  if (selfCount <= 0 || s.pourableLiquids.size === 0) {
    return 0;
  }
  const coversWith = (capSelf: number): boolean => {
    const res = unconsumedVesselCapacityCoversLiquids({
      index: env.index,
      liquidSpend: s.pourableLiquids,
      vesselCountAfterSpend: (vId) => (vId === selfId ? capSelf : serviceablePourableVesselCount(env, s, vId)),
    });
    if (res.unproven) {
      env.powerBindingTruncated = true;
    }
    return res.ok;
  };
  if (coversWith(0)) {
    return 0;
  }
  let lo = 1;
  let hi = selfCount;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (coversWith(mid)) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
};

const computeOrdinaryPourableRoomForReplenishingDrain = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly selfId: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
}): { readonly infinite: boolean; readonly finiteRoom: number } => {
  const { env, s, selfId, liquid, volumeMicrolitres } = params;
  const compatible = [...(env.index.fillableVesselsByLiquid.get(liquid) ?? []), ...env.index.anyFillableVessels];
  for (const candId of compatible) {
    if (candId !== selfId && serviceablePourableVesselCount(env, s, candId) === Number.POSITIVE_INFINITY) {
      return { infinite: true, finiteRoom: 0 };
    }
  }
  const selfCount = serviceablePourableVesselCount(env, s, selfId);
  const selfCap = Number.isFinite(selfCount) ? minNeededPourableCopiesOfSelf(env, s, selfId, selfCount) : 0;
  const testAdd = (delta: number): boolean => {
    const demand = new Map<string, number>(s.pourableLiquids);
    demand.set(liquid, addBounded(demand.get(liquid) ?? 0, delta, MAX_LIQUID_MICROLITRES));
    const res = unconsumedVesselCapacityCoversLiquids({
      index: env.index,
      liquidSpend: demand,
      vesselCountAfterSpend: (vId) => (vId === selfId ? selfCap : serviceablePourableVesselCount(env, s, vId)),
    });
    if (res.unproven) {
      env.powerBindingTruncated = true;
    }
    return res.ok;
  };
  if (testAdd(volumeMicrolitres)) {
    return { infinite: false, finiteRoom: volumeMicrolitres };
  }
  if (volumeMicrolitres < 1 || !testAdd(1)) {
    return { infinite: false, finiteRoom: 0 };
  }
  let lo = 1;
  let hi = Math.floor(volumeMicrolitres) - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (testAdd(mid)) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return { infinite: false, finiteRoom: lo };
};

const allocationsUseOnlyUnboundedHolders = (
  allocs: readonly ConcreteOverflowAllocation[],
  holders: readonly ConcreteOverflowHolder[],
): boolean => {
  if (allocs.length === 0) {
    return false;
  }
  const byId = new Map<string, ConcreteOverflowHolder>();
  for (const h of holders) {
    byId.set(h.id, h);
  }
  return allocs.every((a) => {
    if (
      a.holderId.startsWith('genBurn:') ||
      a.holderId.startsWith('lightBurn:') ||
      a.holderId.startsWith('pourPoolInf:')
    ) {
      return true;
    }
    return byId.get(a.holderId)?.count === Number.POSITIVE_INFINITY;
  });
};

const appendReplenishingPourRoomHolder = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vId: string;
  readonly entry: { readonly liquid: string; readonly volumeMicrolitres: number };
  readonly holders: ConcreteOverflowHolder[];
}): void => {
  const { env, s, vId, entry, holders } = params;
  const pourRoom = computeOrdinaryPourableRoomForReplenishingDrain({
    env,
    s,
    selfId: vId,
    liquid: entry.liquid,
    volumeMicrolitres: entry.volumeMicrolitres,
  });
  if (pourRoom.infinite) {
    holders.push({
      id: `pourPoolInf:${entry.liquid}`,
      capacity: Number.POSITIVE_INFINITY,
      count: 1,
      accepts: [entry.liquid],
      priority: 15,
    });
  } else if (pourRoom.finiteRoom > EPSILON) {
    holders.push({
      id: `pourPool:${entry.liquid}`,
      capacity: pourRoom.finiteRoom,
      count: 1,
      accepts: [entry.liquid],
      priority: 15,
    });
  }
};

const appendSingleReplenishingPourableDrainAction = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vId: string;
  readonly entry: { readonly liquid: string; readonly volumeMicrolitres: number };
  readonly seenEntries: Set<string>;
  readonly out: SearchState[];
}): void => {
  const { env, s, vId, entry, seenEntries, out } = params;
  const sig = `${vId}\0${entry.liquid}\0${entry.volumeMicrolitres}`;
  if (
    seenEntries.has(sig) ||
    entry.volumeMicrolitres <= EPSILON ||
    ((s.extraEmptyVessels.get(vId) ?? 0) === Number.POSITIVE_INFINITY &&
      (s.extraServiceableEmptyVessels.get(vId) ?? 0) === Number.POSITIVE_INFINITY)
  ) {
    return;
  }
  seenEntries.add(sig);
  const demands = new Map([[entry.liquid, entry.volumeMicrolitres]]);
  const { holders, maxFirestarterCycles } = buildConcreteOverflowHolders({ env, s, targetLiquids: demands });
  appendReplenishingPourRoomHolder({ env, s, vId, entry, holders });
  const result = findConcreteLiquidOverflowAssignments({
    demands,
    holders,
    allowFiniteAlternativesToUnbounded: false,
  });
  if (result.unproven) {
    env.powerBindingTruncated = true;
  }
  if (!result.ok) {
    return;
  }
  for (const allocs of result.assignments) {
    if (countFirestarterAllocCycles(allocs) > maxFirestarterCycles) {
      continue;
    }
    const next = cloneSearchState(s);
    if (allocationsUseOnlyUnboundedHolders(allocs, holders)) {
      next.extraEmptyVessels.set(vId, Number.POSITIVE_INFINITY);
      next.extraServiceableEmptyVessels.set(vId, Number.POSITIVE_INFINITY);
    } else {
      addStock(next.extraEmptyVessels, vId, 1);
      addStock(next.extraServiceableEmptyVessels, vId, 1);
    }
    for (const nextSt of applyConcreteOverflowAllocationsBranches(env, next, allocs)) {
      out.push(nextSt);
    }
  }
};

const appendClaimDrainedReplenishingEmptyAction = (params: {
  readonly s: SearchState;
  readonly vId: string;
  readonly entry: { readonly liquid: string; readonly volumeMicrolitres: number };
  readonly out: SearchState[];
}): void => {
  const { s, vId, entry, out } = params;
  const drained = s.drainedReplenishingLiquid.get(entry.liquid) ?? 0;
  if (drained + EPSILON < entry.volumeMicrolitres || entry.volumeMicrolitres <= EPSILON) {
    return;
  }
  const next = cloneSearchState(s);
  if (drained === Number.POSITIVE_INFINITY) {
    next.extraEmptyVessels.set(vId, Number.POSITIVE_INFINITY);
    next.extraServiceableEmptyVessels.set(vId, Number.POSITIVE_INFINITY);
  } else {
    const rem = Math.max(0, drained - entry.volumeMicrolitres);
    if (rem <= EPSILON) {
      next.drainedReplenishingLiquid.delete(entry.liquid);
    } else {
      next.drainedReplenishingLiquid.set(entry.liquid, rem);
    }
    addStock(next.extraEmptyVessels, vId, 1);
    addStock(next.extraServiceableEmptyVessels, vId, 1);
  }
  out.push(next);
};

const appendReplenishingPourableDrainActions = (
  env: InternalEnv,
  s: SearchState,
  blockedLiquids: ReadonlySet<string>,
  out: SearchState[],
): void => {
  const candidates = getConeReplenishingFilledPourableItems(env);
  if (candidates.length === 0) {
    return;
  }
  const seenEntries = new Set<string>();
  for (const vId of candidates) {
    const vessel = env.index.registry.items.get(vId)!.vessel!;
    const entries = effectiveReplenishingFilledPourableEntries(env, vId);
    const relevant =
      env.cone.coneSolidVesselItems.has(vId) ||
      [...blockedLiquids].some((liq) => vessel.accepts === 'any' || vessel.accepts.includes(liq));
    if (!relevant) {
      continue;
    }
    for (const entry of entries) {
      appendClaimDrainedReplenishingEmptyAction({ s, vId, entry, out });
      appendSingleReplenishingPourableDrainAction({ env, s, vId, entry, seenEntries, out });
    }
  }
};

const expandPourableOffloadActions = (env: InternalEnv, s: SearchState): SearchState[] => {
  const blockedLiquids = collectBlockedPourableDemandLiquids(env, s);
  const out: SearchState[] = [];
  appendFinitePourableOffloadActions(env, s, blockedLiquids, out);
  appendVehicleTankDrainToLooseActions(env, s, out);
  appendReplenishingPourableDrainActions(env, s, blockedLiquids, out);
  return out;
};

const computeChargedCellOutcome = (params: {
  readonly registry: Registry;
  readonly chargerId: string;
  readonly cellId: string;
  readonly capacity: number;
  readonly bin: ConsumableCellBin;
  readonly achievedGameSeconds: number;
}): { readonly toCharge: number; readonly toEnergyMicrojoules?: number | undefined } | undefined => {
  const { registry, chargerId, cellId, capacity, bin, achievedGameSeconds } = params;
  const mpc = registry.items.get(cellId)?.consumable?.rechargeable?.microjoulesPerCharge;
  if (mpc !== undefined) {
    const currentEnergy = bin.energyMicrojoules ?? quantizeBatteryMicrojoules(registry, cellId, bin.charge);
    if (currentEnergy !== undefined) {
      const capEnergy = capacity * mpc;
      const addedEnergy = chargerAddedMicrojoules(registry, chargerId, cellId, achievedGameSeconds);
      const toEnergyMicrojoules = Math.min(capEnergy, currentEnergy + addedEnergy);
      return toEnergyMicrojoules > currentEnergy
        ? { toCharge: toEnergyMicrojoules / mpc, toEnergyMicrojoules }
        : undefined;
    }
  }
  const toCharge = Math.min(
    capacity,
    bin.charge + chargerAddedChargeUnits(registry, chargerId, cellId, achievedGameSeconds),
  );
  return toCharge > bin.charge + EPSILON ? { toCharge } : undefined;
};

const emitZeroCostChargerBranches = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly unrepaired: readonly PowerWitnessServiceNode[];
  readonly cId: string;
  readonly capacity: number;
  readonly capEnergy: number | undefined;
  readonly bin: ConsumableCellBin;
  readonly out: SearchState[];
}): void => {
  const { env, s, unrepaired, cId, capacity, capEnergy, bin, out } = params;
  const repairedStates =
    unrepaired.length === 0
      ? [cloneSearchState(s)]
      : applyWitnessServiceRepairBranches(env.index.registry, s, unrepaired, () => {
          env.powerBindingTruncated = true;
        });
  for (const next of repairedStates) {
    if (
      replaceCellCharge({
        s: next,
        itemId: cId,
        fromCharge: bin.charge,
        toCharge: capacity,
        fromEnergyMicrojoules: bin.energyMicrojoules,
        toEnergyMicrojoules: capEnergy,
        condition: bin.condition,
        maxCondition: bin.maxCondition,
        maxInclusive: bin.maxInclusive,
        conditionSupport: bin.conditionSupport,
        keepZero: true,
      })
    ) {
      out.push(next);
    }
  }
};

const expandSingleChargerBinWitness = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly liquids: ReadonlyMap<string, number>;
  readonly cId: string;
  readonly ch: string;
  readonly capacity: number;
  readonly bin: ConsumableCellBin;
  readonly dur: number;
  readonly w: PowerGridWitness;
  readonly out: SearchState[];
}): void => {
  const { env, s, liquids, cId, ch, capacity, bin, dur, w, out } = params;
  const unrepaired = unrepairedServiceNodes(s, w);
  const capEnergy = batteryCapacityMicrojoules(env.index.registry, cId);
  if (w.isZeroPowerResourceInfinite) {
    emitZeroCostChargerBranches({ env, s, unrepaired, cId, capacity, capEnergy, bin, out });
    return;
  }
  const { results, truncated } = simulatePowerWitnessAlternativesForDuration({
    witness: w,
    durationGameSeconds: dur,
    segments: env.segments,
    genOwnFuelLitres: s.powerGenFuel,
    batteryStoredWh: s.powerBatWh,
    liquidVolumeMicrolitres: liquids,
    allowPartial: true,
  });
  if (truncated) {
    env.powerBindingTruncated = true;
  }
  const repairedBase =
    unrepaired.length > 0
      ? applyWitnessServiceRepairBranches(env.index.registry, s, unrepaired, () => {
          env.powerBindingTruncated = true;
        })
      : [s];
  if (repairedBase.length === 0) {
    return;
  }
  for (const res of results) {
    if (res.achievedGameSeconds <= EPSILON) {
      continue;
    }
    const charged = computeChargedCellOutcome({
      registry: env.index.registry,
      chargerId: ch,
      cellId: cId,
      capacity,
      bin,
      achievedGameSeconds: res.achievedGameSeconds,
    });
    if (!charged) {
      continue;
    }
    for (const base of repairedBase) {
      const next = cloneSearchState(base);
      applyPowerResult({ env, s: next, res, coneLiquids: env.cone.coneLiquids, prevTransferableLiquids: liquids });
      if (
        replaceCellCharge({
          s: next,
          itemId: cId,
          fromCharge: bin.charge,
          toCharge: charged.toCharge,
          fromEnergyMicrojoules: bin.energyMicrojoules,
          toEnergyMicrojoules: charged.toEnergyMicrojoules,
          condition: bin.condition,
          maxCondition: bin.maxCondition,
          maxInclusive: bin.maxInclusive,
          conditionSupport: bin.conditionSupport,
          keepZero: true,
        })
      ) {
        out.push(next);
      }
    }
  }
};

const expandChargerBinWitnesses = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly liquids: ReadonlyMap<string, number>;
  readonly cId: string;
  readonly ch: string;
  readonly capacity: number;
  readonly bin: ConsumableCellBin;
  readonly dur: number;
  readonly out: SearchState[];
}): void => {
  const { env, s, liquids, cId, ch, capacity, bin, dur, out } = params;
  for (const w of witnessesForFurniture(env.state, ch)) {
    if (w.isUnconditionalInfinite || !isWitnessReadyInState(env, s, w)) {
      continue;
    }
    expandSingleChargerBinWitness({ env, s, liquids, cId, ch, capacity, bin, dur, w, out });
  }
};

const remainingChargeForBin = (params: {
  readonly registry: Registry;
  readonly cId: string;
  readonly capacity: number;
  readonly capEnergy: number | undefined;
  readonly mpc: number | undefined;
  readonly bin: ConsumableCellBin;
}): number | undefined => {
  const { registry, cId, capacity, capEnergy, mpc, bin } = params;
  if (bin.count < 1) {
    return undefined;
  }
  if (mpc !== undefined && capEnergy !== undefined) {
    const currentEnergy = bin.energyMicrojoules ?? quantizeBatteryMicrojoules(registry, cId, bin.charge);
    if (currentEnergy !== undefined) {
      return currentEnergy >= capEnergy ? undefined : (capEnergy - currentEnergy) / mpc;
    }
  }
  return bin.charge >= capacity - EPSILON ? undefined : capacity - bin.charge;
};

const expandFiniteChargerActionsForCell = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly liquids: ReadonlyMap<string, number>;
  readonly cId: string;
  readonly capacity: number;
  readonly out: SearchState[];
}): void => {
  const { env, s, liquids, cId, capacity, out } = params;
  const { index, state } = env;
  const capEnergy = batteryCapacityMicrojoules(index.registry, cId);
  const mpc = index.registry.items.get(cId)?.consumable?.rechargeable?.microjoulesPerCharge;
  for (const bin of s.consumableCells.get(cId) ?? []) {
    const remainingCharge = remainingChargeForBin({ registry: index.registry, cId, capacity, capEnergy, mpc, bin });
    if (remainingCharge === undefined) {
      continue;
    }
    for (const ch of index.chargersAcceptingCell.get(cId) ?? []) {
      const rate = chargerAddedChargeUnits(index.registry, ch, cId, 1);
      if (rate <= EPSILON || furnCount(s.stock, ch) < 1 || hasUnconditionalInfinitePower(state, ch)) {
        continue;
      }
      expandChargerBinWitnesses({ env, s, liquids, cId, ch, capacity, bin, dur: remainingCharge / rate, out });
    }
  }
};

const expandFiniteChargerActions = (env: InternalEnv, s: SearchState): SearchState[] => {
  const { index, cone } = env;
  const out: SearchState[] = [];
  const liquids = extractTransferableLiquidMap(env, s);
  for (const cId of cone.coneConsumables) {
    const cDef = index.registry.items.get(cId)?.consumable;
    if (cDef?.rechargeable) {
      expandFiniteChargerActionsForCell({ env, s, liquids, cId, capacity: cDef.capacity, out });
    }
  }
  return out;
};

// ---- Repair target checks & finite damage transitions (for targetRecipe witnesses) ----

const totalDamagedTargetBins = (map: ReadonlyMap<string, readonly DamagedTargetBin[]>, id: string): number =>
  (map.get(id) ?? []).reduce((sum, b) => addBounded(sum, b.count), 0);

const repairTargetPresentInState = (s: SearchState, recipe: RecipeDef): boolean => {
  const { repair } = recipe;
  if (!repair) {
    return false;
  }
  if (repair.entity !== undefined) {
    return furnCount(s.stock, repair.entity) >= 1;
  }
  if (repair.block !== undefined) {
    return (s.stock.get(`${BLOCK_PFX}${repair.block}`) ?? 0) >= 1;
  }
  return 'item' in recipe.result && (s.stock.get(`${ITEM_PFX}${recipe.result.item}`) ?? 0) >= 1;
};

const hasDamagedBelowCeilingInState = (index: StaticReachabilityIndex, s: SearchState, recipe: RecipeDef): boolean => {
  const { registry } = index;
  const { repair } = recipe;
  if (!repair) {
    return false;
  }
  const ceiling = safeRepairCeiling(index, recipe);
  if (repair.entity !== undefined) {
    const dur = registry.furniture.get(repair.entity)?.breach.durability ?? 0;
    const floor = damageAtCondition(ceiling, dur);
    return (s.damagedFurniture.get(repair.entity) ?? []).some(
      (b) => b.count > 0 && b.damage > floor + EPSILON && b.damage < b.durability - EPSILON,
    );
  }
  if (repair.block !== undefined) {
    const blk = registry.blocks[registry.blockIds.get(repair.block) ?? -1];
    const dur = blk?.solid ? (registry.blockMaterials.get(blk.material)?.durability ?? 0) : 0;
    const floor = damageAtCondition(ceiling, dur);
    return (s.damagedBlocks.get(repair.block) ?? []).some(
      (b) => b.count > 0 && b.damage > floor + EPSILON && b.damage < b.durability - EPSILON,
    );
  }
  if ('item' in recipe.result) {
    return (s.damagedItems.get(recipe.result.item) ?? []).some((b) => b.count > 0 && b.condition < ceiling);
  }
  return false;
};

interface BlowWearTargetSpec {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly resistance: Readonly<Record<string, number>>;
  readonly minimumStrength: number;
  readonly durability: number;
  readonly repairFloor: number;
}

const hasRecurringActorBashWear = (spec: BlowWearTargetSpec): boolean => {
  const { env, resistance, minimumStrength, durability, repairFloor } = spec;
  const { registry } = env.index;
  for (const actorId of env.world.replenishingActors) {
    const actor = readActorSummary(env.index, actorId);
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

const hasRecurringMeleeBlowWear = (spec: BlowWearTargetSpec): boolean => {
  const { env, s, resistance, minimumStrength, durability, repairFloor } = spec;
  const { index, state } = env;
  for (const entry of index.meleeBlowItems) {
    const zeroCost = entry.zeroWear || state.replenishingItems.has(entry.item);
    if (
      zeroCost &&
      (s.stock.get(`${ITEM_PFX}${entry.item}`) ?? 0) >= 1 &&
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
  return false;
};

const hasRecurringCutToolFuel = (env: InternalEnv, s: SearchState, def: ItemDef): boolean => {
  const { index, state } = env;
  const strikeFuel = cutToolStrikeFuel(index.registry, def);
  if (strikeFuel <= 0) {
    return true;
  }
  for (const cId of def.consumableSlot?.accepts ?? []) {
    if ((s.stock.get(`${ITEM_PFX}${cId}`) ?? 0) < 1) {
      continue;
    }
    const cDef = index.registry.items.get(cId)?.consumable;
    if (
      cDef &&
      ((state.replenishingFactoryFullCells.has(cId) && cDef.capacity >= strikeFuel) ||
        (s.consumableCells.get(cId) ?? []).some(
          (b) => b.count === Number.POSITIVE_INFINITY && cellBinCovers(index.registry, cId, b, strikeFuel),
        ))
    ) {
      return true;
    }
    if (cDef?.rechargeable && cDef.capacity >= strikeFuel && hasInfiniteChargerInState(env, s, cId)) {
      return true;
    }
  }
  return false;
};

const hasRecurringCutToolBlowWear = (spec: BlowWearTargetSpec): boolean => {
  const { env, s, resistance, minimumStrength, durability, repairFloor } = spec;
  const { index } = env;
  for (const entry of index.cutToolBlowItems) {
    if ((s.stock.get(`${ITEM_PFX}${entry.item}`) ?? 0) < 1) {
      continue;
    }
    const def = index.registry.items.get(entry.item)!;
    if (
      hasRecurringCutToolFuel(env, s, def) &&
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

const hasRecurringBlowWear = (spec: BlowWearTargetSpec, includeCut: boolean): boolean =>
  hasRecurringActorBashWear(spec) ||
  hasRecurringMeleeBlowWear(spec) ||
  (includeCut && hasRecurringCutToolBlowWear(spec));

const hasRecurringAttachmentShotWear = (env: InternalEnv, s: SearchState, itemId: string): boolean => {
  const { index, state } = env;
  for (const gun of index.firearmsAcceptingAttachment.get(itemId) ?? []) {
    if ((s.stock.get(`${ITEM_PFX}${gun}`) ?? 0) < 1) {
      continue;
    }
    const cal = index.firearmCalibre.get(gun);
    if (cal !== undefined && (index.ammoByCalibre.get(cal) ?? []).some((a) => state.replenishingItems.has(a))) {
      return true;
    }
  }
  return false;
};

const hasRecurringWearableActorWear = (env: InternalEnv, def: ItemDef, ceiling: number): boolean => {
  for (const actorId of env.world.replenishingActors) {
    const actor = readActorSummary(env.index, actorId);
    if (actor && wearableConditionAfterActor({ index: env.index, actor, def, ceiling }) !== undefined) {
      return true;
    }
  }
  return false;
};

const hasRecurringItemRepairWear = (env: InternalEnv, s: SearchState, itemId: string, ceiling: number): boolean => {
  const def = env.index.registry.items.get(itemId);
  if (!def) {
    return false;
  }
  const meleeWear = def.weapon?.melee.wearPerHit ?? 0;
  if ((env.world.hasActors || env.world.hasSolidWorld) && conditionStepWearValid(meleeWear, ceiling)) {
    return true;
  }
  const wearPerShot = def.firearmAttachmentEffects?.wearPerShot ?? 0;
  if (conditionStepWearValid(wearPerShot, ceiling) && hasRecurringAttachmentShotWear(env, s, itemId)) {
    return true;
  }
  return (def.wearable?.wearPerDamage ?? 0) > 0 && hasRecurringWearableActorWear(env, def, ceiling);
};

const hasActiveRecurringRepairWearInState = (env: InternalEnv, s: SearchState, recipe: RecipeDef): boolean => {
  const { registry } = env.index;
  const { repair } = recipe;
  if (!repair) {
    return false;
  }
  const ceiling = safeRepairCeiling(env.index, recipe);
  if (repair.entity !== undefined) {
    const def = registry.furniture.get(repair.entity);
    const mat = def ? registry.furnitureMaterials.get(def.material) : undefined;
    return Boolean(
      def &&
        mat &&
        def.breach.durability > 0 &&
        hasRecurringBlowWear(
          {
            env,
            s,
            resistance: mat.resistance,
            minimumStrength: def.breach.minimumStrength,
            durability: def.breach.durability,
            repairFloor: damageAtCondition(ceiling, def.breach.durability),
          },
          false,
        ),
    );
  }
  if (repair.block !== undefined) {
    const blk = registry.blocks[registry.blockIds.get(repair.block) ?? -1];
    const mat = blk?.solid ? registry.blockMaterials.get(blk.material) : undefined;
    return Boolean(
      mat?.breakable &&
        mat.durability > 0 &&
        hasRecurringBlowWear(
          {
            env,
            s,
            resistance: mat.resistance,
            minimumStrength: mat.minimumStrength,
            durability: mat.durability,
            repairFloor: damageAtCondition(ceiling, mat.durability),
          },
          true,
        ),
    );
  }
  return 'item' in recipe.result && hasRecurringItemRepairWear(env, s, recipe.result.item, ceiling);
};

interface AmmoAllocationSearch {
  readonly available: readonly { readonly ammo: string; readonly have: number }[];
  readonly suffix: readonly number[];
  readonly cap: number;
  readonly out: { readonly ammo: string; readonly count: number }[][];
  readonly cur: { readonly ammo: string; readonly count: number }[];
  overflow: boolean;
}

const dfsMixedAmmoAllocations = (ctx: AmmoAllocationSearch, idx: number, left: number): void => {
  if (ctx.overflow) {
    return;
  }
  const { available, suffix, cap, out, cur } = ctx;
  const row = available[idx]!;
  if (idx === available.length - 1) {
    if (left < 0 || left > row.have) {
      return;
    }
    if (out.length >= cap) {
      ctx.overflow = true;
      return;
    }
    out.push(left > 0 ? [...cur, { ammo: row.ammo, count: left }] : [...cur]);
    return;
  }
  const lo = Math.max(0, left - suffix[idx + 1]!);
  const hi = Math.min(row.have, left);
  for (let take = hi; take >= lo && !ctx.overflow; take -= 1) {
    if (take > 0) {
      cur.push({ ammo: row.ammo, count: take });
    }
    dfsMixedAmmoAllocations(ctx, idx + 1, left - take);
    if (take > 0) {
      cur.pop();
    }
  }
};

const enumerateMixedAmmoAllocations = (
  available: readonly { readonly ammo: string; readonly have: number }[],
  need: number,
  cap: number,
): { readonly ammo: string; readonly count: number }[][] | undefined => {
  const n = available.length;
  const suffix = new Array<number>(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    suffix[i] = suffix[i + 1]! + Math.min(available[i]!.have, need);
  }
  if (suffix[0]! < need) {
    return [];
  }
  const ctx: AmmoAllocationSearch = { available, suffix, cap, out: [], cur: [], overflow: false };
  dfsMixedAmmoAllocations(ctx, 0, need);
  return ctx.overflow ? undefined : ctx.out;
};

interface FiniteBlowWearSpec extends BlowWearTargetSpec {
  readonly startDamage: number;
  readonly atFloor: DamagedTargetBin | undefined;
  readonly repair: NonNullable<RecipeDef['repair']>;
  readonly applyBin: (next: SearchState, dmg: number) => void;
  readonly out: SearchState[];
}

const decrementDamagedTargetBin = (list: DamagedTargetBin[] | undefined, damage: number): void => {
  const slot = list?.find((b) => b.count > 0 && Math.abs(b.damage - damage) <= EPSILON);
  if (slot) {
    slot.count -= 1;
  }
};

const decrementDamagedItemBin = (
  list: DamagedItemBin[] | undefined,
  condition: number,
  maxCondition?: number,
  maxInclusive = true,
): void => {
  const slot = list?.find(
    (b) =>
      b.count > 0 &&
      (maxCondition === undefined
        ? b.condition === condition
        : damagedBinMatches({ bin: b, condition, maxCondition, maxInclusive })),
  );
  if (slot) {
    slot.count -= 1;
  }
};

const findActorBashBlowHit = (spec: FiniteBlowWearSpec, actorId: string) => {
  const { registry } = spec.env.index;
  const actor = readActorSummary(spec.env.index, actorId);
  const body = actor?.canBashObstacle ? registry.meleeClasses.get(actor.bashStrike!)?.body : undefined;
  if (!body) {
    return;
  }
  return bestValidBlowDamage({
    blow: { strength: body.impulse, kind: body.damageKind as DamageKind },
    maxChargeMultiplier: 1,
    resistance: spec.resistance,
    minimumStrength: spec.minimumStrength,
    durability: spec.durability,
    repairFloor: spec.repairFloor,
    startDamage: spec.startDamage,
  });
};

const emitFiniteActorBashWear = (spec: FiniteBlowWearSpec): void => {
  const { env, s, atFloor, repair, applyBin, out } = spec;
  for (const actorId of env.cone.coneActorDamageIds) {
    const aKey = `${ACTOR_PFX}${actorId}`;
    if ((s.stock.get(aKey) ?? 0) < 1) {
      continue;
    }
    const hit = findActorBashBlowHit(spec, actorId);
    if (!hit) {
      continue;
    }
    const next = cloneSearchState(s);
    spendKey(next, aKey, 1, undefined);
    if (atFloor) {
      const list = repair.entity ? next.damagedFurniture.get(repair.entity) : next.damagedBlocks.get(repair.block!);
      decrementDamagedTargetBin(list, atFloor.damage);
    }
    applyBin(next, hit.damage);
    out.push(next);
  }
};

const selectMeleeWearStartCondition = (
  s: SearchState,
  itemId: string,
  minCond: number,
): { readonly startCond: number; readonly existing: DamagedItemBin | undefined } | undefined => {
  const existing = (s.damagedItems.get(itemId) ?? []).find((b) => b.count > 0 && b.condition > minCond + EPSILON);
  if (existing) {
    return { startCond: existing.condition, existing };
  }
  const hasPristine =
    explicitPristineItemCount(
      s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0,
      s.damagedItems.get(itemId),
      s.pristineItems,
      itemId,
    ) >= 1;
  if (hasPristine && minCond + EPSILON < 1) {
    return { startCond: 1, existing: undefined };
  }
  return undefined;
};

const tryEmitFiniteMeleeBlowEntry = (
  spec: FiniteBlowWearSpec,
  entry: StaticReachabilityIndex['meleeBlowItems'][number],
): void => {
  const { env, s, resistance, minimumStrength, durability, repairFloor, startDamage, applyBin, out } = spec;
  const { index, state } = env;
  const wearPerHit = index.registry.items.get(entry.item)?.weapon?.melee.wearPerHit ?? 0;
  if (wearPerHit <= EPSILON) {
    return;
  }
  const hit = bestValidBlowDamage({
    blow: { strength: entry.impulse, kind: entry.damageKind as DamageKind },
    maxChargeMultiplier: entry.maxChargeMultiplier,
    resistance,
    minimumStrength,
    durability,
    repairFloor,
    startDamage,
  });
  const picked = hit ? selectMeleeWearStartCondition(s, entry.item, (hit.kMin - 1) * wearPerHit) : undefined;
  if (!(hit && picked)) {
    return;
  }
  const next = cloneSearchState(s);
  const nextCond = picked.startCond - hit.kMin * wearPerHit;
  if (picked.existing) {
    decrementDamagedItemBin(next.damagedItems.get(entry.item), picked.existing.condition);
  } else if (!spendPristineItemIfTracked(next, entry.item, 1)) {
    return;
  }
  if (nextCond <= EPSILON) {
    const branches = expandStateSolidSpendDonorDrops({
      states: [next],
      itemId: entry.item,
      amount: 1,
      onTruncated: () => {
        env.powerBindingTruncated = true;
      },
    });
    for (const br of branches) {
      if (spendKey(br, `${ITEM_PFX}${entry.item}`, 1, state.preserveSoleItems)) {
        applyBin(br, hit.damage);
        out.push(br);
      }
    }
    return;
  }
  addDamagedItemBin(next.damagedItems, entry.item, { count: 1, condition: nextCond });
  applyBin(next, hit.damage);
  out.push(next);
};

const emitFiniteMeleeBlowWear = (spec: FiniteBlowWearSpec): void => {
  const { env, s } = spec;
  for (const entry of env.index.meleeBlowItems) {
    if (
      entry.zeroWear ||
      env.state.replenishingItems.has(entry.item) ||
      (s.stock.get(`${ITEM_PFX}${entry.item}`) ?? 0) < 1
    ) {
      continue;
    }
    tryEmitFiniteMeleeBlowEntry(spec, entry);
  }
};

const computeRechargeableCutToolBinDrain = (params: {
  readonly registry: Registry;
  readonly cId: string;
  readonly mpc: number;
  readonly bin: ConsumableCellBin;
  readonly strikeFuel: number;
  readonly steps: number;
}): { readonly toCharge: number; readonly toEnergyMicrojoules: number } | undefined => {
  const { registry, cId, mpc, bin, strikeFuel, steps } = params;
  if (bin.energyMicrojoules !== undefined) {
    const res = drawBatteryMicrojoulesSteps({
      registry,
      itemType: cId,
      currentMicrojoules: bin.energyMicrojoules,
      amountPerStep: strikeFuel,
      steps,
    });
    return res.covered
      ? { toCharge: res.remainingMicrojoules / mpc, toEnergyMicrojoules: res.remainingMicrojoules }
      : undefined;
  }
  if (!cellBinCovers(registry, cId, bin, strikeFuel)) {
    return undefined;
  }
  const startEnergy = quantizeBatteryMicrojoules(registry, cId, bin.charge);
  if (startEnergy === undefined) {
    return undefined;
  }
  const afterFirst = drawBatteryMicrojoules(registry, cId, startEnergy, strikeFuel);
  if (steps <= 1) {
    return { toCharge: afterFirst / mpc, toEnergyMicrojoules: afterFirst };
  }
  const rest = drawBatteryMicrojoulesSteps({
    registry,
    itemType: cId,
    currentMicrojoules: afterFirst,
    amountPerStep: strikeFuel,
    steps: steps - 1,
  });
  return rest.covered
    ? { toCharge: rest.remainingMicrojoules / mpc, toEnergyMicrojoules: rest.remainingMicrojoules }
    : undefined;
};

const computeCutToolBinDrain = (params: {
  readonly registry: Registry;
  readonly cId: string;
  readonly mpc: number | undefined;
  readonly bin: ConsumableCellBin;
  readonly strikeFuel: number;
  readonly steps: number;
}): { readonly toCharge: number; readonly toEnergyMicrojoules?: number | undefined } | undefined => {
  const { registry, cId, mpc, bin, strikeFuel, steps } = params;
  if (mpc !== undefined) {
    return computeRechargeableCutToolBinDrain({ registry, cId, mpc, bin, strikeFuel, steps });
  }
  const totalFuel = steps * strikeFuel;
  if (!cellBinCovers(registry, cId, bin, totalFuel)) {
    return undefined;
  }
  return { toCharge: Math.max(0, bin.charge - totalFuel) };
};

const emitFiniteCutToolCellWear = (params: {
  readonly s: SearchState;
  readonly index: StaticReachabilityIndex;
  readonly accepts: readonly string[];
  readonly strikeFuel: number;
  readonly steps: number;
  readonly hitDamage: number;
  readonly applyBin: (next: SearchState, dmg: number) => void;
  readonly out: SearchState[];
}): void => {
  const { s, index, accepts, strikeFuel, steps, hitDamage, applyBin, out } = params;
  const { registry } = index;
  for (const cId of accepts) {
    const cDef = registry.items.get(cId)?.consumable;
    if (!cDef) {
      continue;
    }
    const keepZero = Boolean(cDef.rechargeable) || index.furnitureAcceptingPart.has(cId);
    const mpc = cDef.rechargeable?.microjoulesPerCharge;
    for (const bin of s.consumableCells.get(cId) ?? []) {
      const drained = computeCutToolBinDrain({ registry, cId, mpc, bin, strikeFuel, steps });
      if (!drained) {
        continue;
      }
      const next = cloneSearchState(s);
      replaceCellCharge({
        s: next,
        itemId: cId,
        fromCharge: bin.charge,
        toCharge: drained.toCharge,
        fromEnergyMicrojoules: bin.energyMicrojoules,
        toEnergyMicrojoules: drained.toEnergyMicrojoules,
        condition: bin.condition,
        maxCondition: bin.maxCondition,
        maxInclusive: bin.maxInclusive,
        conditionSupport: bin.conditionSupport,
        keepZero,
      });
      applyBin(next, hitDamage);
      out.push(next);
    }
  }
};

const emitFiniteCutToolBlowWear = (spec: FiniteBlowWearSpec): void => {
  const { env, s, resistance, minimumStrength, durability, repairFloor, startDamage, applyBin, out } = spec;
  const { index } = env;
  const { registry } = index;
  for (const entry of index.cutToolBlowItems) {
    if ((s.stock.get(`${ITEM_PFX}${entry.item}`) ?? 0) < 1) {
      continue;
    }
    const def = registry.items.get(entry.item)!;
    const strikeFuel = cutToolStrikeFuel(registry, def);
    const hit =
      strikeFuel > 0
        ? bestValidBlowDamage({
            blow: { strength: entry.strength, kind: entry.damageKind as DamageKind },
            maxChargeMultiplier: 1,
            resistance,
            minimumStrength,
            durability,
            repairFloor,
            startDamage,
          })
        : undefined;
    if (!(hit && def.consumableSlot)) {
      continue;
    }
    emitFiniteCutToolCellWear({
      s,
      index,
      accepts: def.consumableSlot.accepts,
      strikeFuel,
      steps: hit.kMin,
      hitDamage: hit.damage,
      applyBin,
      out,
    });
  }
};

const emitBlowWearActions = (spec: FiniteBlowWearSpec, includeCut: boolean): void => {
  emitFiniteActorBashWear(spec);
  emitFiniteMeleeBlowWear(spec);
  if (includeCut) {
    emitFiniteCutToolBlowWear(spec);
  }
};

const selectStartDamage = (atFloor: DamagedTargetBin | undefined, hasPristine: boolean): number | undefined => {
  if (atFloor) {
    return atFloor.damage;
  }
  if (hasPristine) {
    return 0;
  }
  return undefined;
};

const expandEntityRepairDamageActions = (
  env: InternalEnv,
  s: SearchState,
  repair: NonNullable<RecipeDef['repair']>,
  ceiling: number,
): SearchState[] => {
  const fId = repair.entity!;
  const { registry } = env.index;
  const def = registry.furniture.get(fId);
  const mat = def ? registry.furnitureMaterials.get(def.material) : undefined;
  if (!(def && mat && def.breach.durability > 0)) {
    return [];
  }
  const floor = damageAtCondition(ceiling, def.breach.durability);
  const existing = s.damagedFurniture.get(fId) ?? [];
  const atFloor = existing.find((b) => b.count > 0 && b.damage > EPSILON && b.damage <= floor + EPSILON);
  const hasPristine = furnCount(s.stock, fId) > totalDamagedTargetBins(s.damagedFurniture, fId);
  const startDamage = selectStartDamage(atFloor, hasPristine);
  if (startDamage === undefined) {
    return [];
  }
  const out: SearchState[] = [];
  emitBlowWearActions(
    {
      env,
      s,
      resistance: mat.resistance,
      minimumStrength: def.breach.minimumStrength,
      durability: def.breach.durability,
      repairFloor: floor,
      startDamage,
      atFloor,
      repair,
      applyBin: (next, dmg) =>
        addDamagedTargetBin({
          map: next.damagedFurniture,
          id: fId,
          count: 1,
          damage: dmg,
          durability: def.breach.durability,
        }),
      out,
    },
    false,
  );
  return out;
};

const expandBlockRepairDamageActions = (
  env: InternalEnv,
  s: SearchState,
  repair: NonNullable<RecipeDef['repair']>,
  ceiling: number,
): SearchState[] => {
  const bId = repair.block!;
  const { registry } = env.index;
  const blk = registry.blocks[registry.blockIds.get(bId) ?? -1];
  const mat = blk?.solid ? registry.blockMaterials.get(blk.material) : undefined;
  if (!(mat?.breakable && mat.durability > 0)) {
    return [];
  }
  const floor = damageAtCondition(ceiling, mat.durability);
  const existing = s.damagedBlocks.get(bId) ?? [];
  const atFloor = existing.find((b) => b.count > 0 && b.damage > EPSILON && b.damage <= floor + EPSILON);
  const hasPristine = (s.stock.get(`${BLOCK_PFX}${bId}`) ?? 0) > totalDamagedTargetBins(s.damagedBlocks, bId);
  const startDamage = selectStartDamage(atFloor, hasPristine);
  if (startDamage === undefined) {
    return [];
  }
  const out: SearchState[] = [];
  emitBlowWearActions(
    {
      env,
      s,
      resistance: mat.resistance,
      minimumStrength: mat.minimumStrength,
      durability: mat.durability,
      repairFloor: floor,
      startDamage,
      atFloor,
      repair,
      applyBin: (next, dmg) =>
        addDamagedTargetBin({
          map: next.damagedBlocks,
          id: bId,
          count: 1,
          damage: dmg,
          durability: mat.durability,
        }),
      out,
    },
    true,
  );
  return out;
};

const emitWearableActorRepairDamage = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly ceiling: number;
  readonly startCond: number;
  readonly atCeiling: DamagedItemBin | undefined;
  readonly out: SearchState[];
}): void => {
  const { env, s, itemId, def, ceiling, startCond, atCeiling, out } = params;
  for (const actorId of env.cone.coneActorDamageIds) {
    const aKey = `${ACTOR_PFX}${actorId}`;
    if ((s.stock.get(aKey) ?? 0) < 1) {
      continue;
    }
    const actor = readActorSummary(env.index, actorId);
    const nextCond = actor
      ? wearableConditionAfterActor({ index: env.index, actor, def, ceiling, startCondition: startCond })
      : undefined;
    if (nextCond === undefined) {
      continue;
    }
    const next = cloneSearchState(s);
    spendKey(next, aKey, 1, undefined);
    if (atCeiling) {
      decrementDamagedItemBin(next.damagedItems.get(itemId), atCeiling.condition);
    } else if (!spendPristineItemIfTracked(next, itemId, 1)) {
      continue;
    }
    addDamagedItemBin(next.damagedItems, itemId, { count: 1, condition: nextCond });
    out.push(next);
  }
};

const applyAttachmentAmmoAllocation = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly gun: string;
  readonly itemId: string;
  readonly spentCase: string;
  readonly atCeiling: DamagedItemBin | undefined;
  readonly alloc: readonly { readonly ammo: string; readonly count: number }[];
  readonly shots: number;
  readonly cond: number;
  readonly out: SearchState[];
}): void => {
  const { env, s, gun, itemId, spentCase, atCeiling, alloc, shots, cond, out } = params;
  let branches: SearchState[] = [cloneSearchState(s)];
  for (const row of alloc) {
    branches = expandStateSolidSpendDonorDrops({
      states: branches,
      itemId: row.ammo,
      amount: row.count,
      onTruncated: () => {
        env.powerBindingTruncated = true;
      },
    });
    branches = branches.filter((br) => spendKey(br, `${ITEM_PFX}${row.ammo}`, row.count, env.state.preserveSoleItems));
    if (branches.length === 0) {
      return;
    }
  }
  for (const next of branches) {
    if ((next.stock.get(`${ITEM_PFX}${gun}`) ?? 0) < 1) {
      continue;
    }
    if (env.cone.coneItems.has(spentCase)) {
      addStock(next.stock, `${ITEM_PFX}${spentCase}`, shots);
      addPristineItemIfTracked(next, spentCase, shots);
    }
    if (atCeiling) {
      decrementDamagedItemBin(next.damagedItems.get(itemId), atCeiling.condition);
    } else if (!spendPristineItemIfTracked(next, itemId, 1)) {
      continue;
    }
    addDamagedItemBin(next.damagedItems, itemId, { count: 1, condition: cond });
    out.push(next);
  }
};

const collectFiniteCalibreAmmo = (
  env: InternalEnv,
  s: SearchState,
  cal: string,
): { readonly avail: readonly { readonly ammo: string; readonly have: number }[]; readonly total: number } => {
  const avail: { readonly ammo: string; readonly have: number }[] = [];
  let total = 0;
  for (const ammo of env.index.ammoByCalibre.get(cal) ?? []) {
    const have = s.stock.get(`${ITEM_PFX}${ammo}`) ?? 0;
    if (!env.state.replenishingItems.has(ammo) && have >= 1) {
      avail.push({ ammo, have });
      total = addBounded(total, have);
    }
  }
  return { avail, total };
};

const emitAttachmentWearForCalibre = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly gun: string;
  readonly cal: string;
  readonly itemId: string;
  readonly wearPerShot: number;
  readonly startCond: number;
  readonly kMin: number;
  readonly nextCond: number;
  readonly atCeiling: DamagedItemBin | undefined;
  readonly out: SearchState[];
}): void => {
  const { env, s, gun, cal, itemId, wearPerShot, startCond, kMin, nextCond, atCeiling, out } = params;
  const sc = spentCaseId(cal);
  const { avail, total } = collectFiniteCalibreAmmo(env, s, cal);
  if (avail.length === 0) {
    return;
  }
  const allocs = total >= kMin ? enumerateMixedAmmoAllocations(avail, kMin, MAX_AMMO_WEAR_ALLOCATIONS) : undefined;
  if (allocs) {
    for (const alloc of allocs) {
      applyAttachmentAmmoAllocation({
        env,
        s,
        gun,
        itemId,
        spentCase: sc,
        atCeiling,
        alloc,
        shots: kMin,
        cond: nextCond,
        out,
      });
    }
    return;
  }
  const stepCond = startCond - wearPerShot;
  if ((total >= kMin || env.cone.coneItems.has(sc)) && stepCond > EPSILON) {
    for (const { ammo } of avail) {
      applyAttachmentAmmoAllocation({
        env,
        s,
        gun,
        itemId,
        spentCase: sc,
        atCeiling,
        alloc: [{ ammo, count: 1 }],
        shots: 1,
        cond: stepCond,
        out,
      });
    }
  }
};

const emitAttachmentShotRepairDamage = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly itemId: string;
  readonly wearPerShot: number;
  readonly ceiling: number;
  readonly startCond: number;
  readonly atCeiling: DamagedItemBin | undefined;
  readonly out: SearchState[];
}): void => {
  const { env, s, itemId, wearPerShot, ceiling, startCond, atCeiling, out } = params;
  const kMin = Math.floor(Math.max(0, startCond - ceiling) / wearPerShot) + 1;
  const nextCond = startCond - kMin * wearPerShot;
  if (nextCond <= EPSILON || nextCond >= ceiling - EPSILON) {
    return;
  }
  const seenCal = new Set<string>();
  for (const gun of env.index.firearmsAcceptingAttachment.get(itemId) ?? []) {
    if ((s.stock.get(`${ITEM_PFX}${gun}`) ?? 0) < 1) {
      continue;
    }
    const cal = env.index.firearmCalibre.get(gun);
    if (cal === undefined || seenCal.has(cal)) {
      continue;
    }
    seenCal.add(cal);
    emitAttachmentWearForCalibre({ env, s, gun, cal, itemId, wearPerShot, startCond, kMin, nextCond, atCeiling, out });
  }
};

const expandItemRepairDamageActions = (
  env: InternalEnv,
  s: SearchState,
  itemId: string,
  ceiling: number,
): SearchState[] => {
  const def = env.index.registry.items.get(itemId);
  if (!def) {
    return [];
  }
  const existing = s.damagedItems.get(itemId) ?? [];
  const atCeiling = existing.find((b) => b.count > 0 && b.condition >= ceiling - EPSILON && b.condition < 1 - EPSILON);
  const hasPristine =
    explicitPristineItemCount(s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0, existing, s.pristineItems, itemId) >= 1;
  let startCond: number | undefined;
  if (atCeiling) {
    startCond = atCeiling.condition;
  } else if (hasPristine) {
    startCond = 1;
  }
  if (startCond === undefined) {
    return [];
  }
  const out: SearchState[] = [];
  if ((def.wearable?.wearPerDamage ?? 0) > 0) {
    emitWearableActorRepairDamage({ env, s, itemId, def, ceiling, startCond, atCeiling, out });
  }
  const wearPerShot = def.firearmAttachmentEffects?.wearPerShot ?? 0;
  if (conditionStepWearValid(wearPerShot, ceiling)) {
    emitAttachmentShotRepairDamage({ env, s, itemId, wearPerShot, ceiling, startCond, atCeiling, out });
  }
  return out;
};

const expandTargetRepairDamageActions = (env: InternalEnv, s: SearchState): SearchState[] => {
  const recipe = env.targetRecipe;
  if (!(recipe && isRepairRecipe(recipe) && repairTargetPresentInState(s, recipe))) {
    return [];
  }
  if (hasDamagedBelowCeilingInState(env.index, s, recipe) || hasActiveRecurringRepairWearInState(env, s, recipe)) {
    return [];
  }
  const ceiling = safeRepairCeiling(env.index, recipe);
  const { repair } = recipe;
  if (repair?.entity !== undefined) {
    return expandEntityRepairDamageActions(env, s, repair, ceiling);
  }
  if (repair?.block !== undefined) {
    return expandBlockRepairDamageActions(env, s, repair, ceiling);
  }
  if ('item' in recipe.result) {
    return expandItemRepairDamageActions(env, s, recipe.result.item, ceiling);
  }
  return [];
};

const repairTargetAndWearSurviveInState = (env: InternalEnv, s: SearchState, targetRecipe: RecipeDef): boolean =>
  repairTargetPresentInState(s, targetRecipe) &&
  (hasDamagedBelowCeilingInState(env.index, s, targetRecipe) ||
    hasActiveRecurringRepairWearInState(env, s, targetRecipe));

const collectRecipeOperatingStates = (params: {
  readonly env: InternalEnv;
  readonly postSpend: SearchState;
  readonly recipe: RecipeDef;
  readonly stopAtFirstWorkstation: boolean;
  readonly requiredFurnitureId?: string | undefined;
}): { readonly wsBranches: readonly WorkstationBranch[]; readonly finalStates: readonly SearchState[] } => {
  const { env, postSpend, recipe, stopAtFirstWorkstation, requiredFurnitureId } = params;
  const wsBranches = resolveWorkstationBranches({
    env,
    postSpend,
    recipe,
    stopAtFirst: stopAtFirstWorkstation,
    requiredFurnitureId,
    requiredToolItem: env.requiredToolItem,
  });
  if (wsBranches.length === 0) {
    return { wsBranches, finalStates: [] };
  }
  if (Object.keys(recipe.qualities).length === 0 && env.requiredToolItem === undefined) {
    return { wsBranches, finalStates: wsBranches.map((wb) => wb.state) };
  }
  const finalStates: SearchState[] = [];
  for (const wb of wsBranches) {
    for (const qb of applyRecipeQualitiesToBranch({
      env,
      branchState: wb.state,
      qualities: recipe.qualities,
      durationGameSeconds: wb.durationGameSeconds,
      activeFurnitureId: wb.activeFurnitureId,
      activeWitness: wb.activeWitness,
      initialZeroFiniteCost: wb.zeroFiniteCost,
      requiredToolItem: env.requiredToolItem,
    })) {
      finalStates.push(qb.state);
    }
  }
  return { wsBranches, finalStates };
};

const canExecuteTargetRecipePostSpend = (params: {
  readonly env: InternalEnv;
  readonly postSpend: SearchState;
  readonly targetRecipe: RecipeDef;
  readonly repair: boolean;
  readonly hasDamaged: boolean;
  readonly comboConsumesCoexisting: boolean;
}): boolean => {
  const { env, postSpend, targetRecipe, repair, hasDamaged, comboConsumesCoexisting } = params;
  if (env.requiredToolItem !== undefined && usableStateToolCopyCount(postSpend, env.requiredToolItem) < 1) {
    return false;
  }
  const needSurvivingCoexisting = env.requiredCoexistingItem !== undefined && !comboConsumesCoexisting;
  const coexistingIsVessel =
    needSurvivingCoexisting && env.index.registry.items.get(env.requiredCoexistingItem!)?.vessel !== undefined;
  const hasCoexisting = (st: SearchState): boolean =>
    !needSurvivingCoexisting ||
    (coexistingIsVessel
      ? usableStateToolCopyCount(st, env.requiredCoexistingItem!) >= 1
      : (st.stock.get(`${ITEM_PFX}${env.requiredCoexistingItem!}`) ?? 0) >= 1);
  if (!hasCoexisting(postSpend)) {
    return false;
  }
  if (repair) {
    if (!repairTargetPresentInState(postSpend, targetRecipe)) {
      return false;
    }
    const damagedSurvives = hasDamaged && hasDamagedBelowCeilingInState(env.index, postSpend, targetRecipe);
    if (!(damagedSurvives || hasActiveRecurringRepairWearInState(env, postSpend, targetRecipe))) {
      return false;
    }
  }
  const hasQualities = Object.keys(targetRecipe.qualities).length > 0;
  const { finalStates } = collectRecipeOperatingStates({
    env,
    postSpend,
    recipe: targetRecipe,
    stopAtFirstWorkstation: !(hasQualities || repair || env.requiredToolItem !== undefined || needSurvivingCoexisting),
    requiredFurnitureId: env.requiredWorkstationFurnitureId,
  });
  return finalStates.some(
    (st) =>
      (!repair || repairTargetAndWearSurviveInState(env, st, targetRecipe)) &&
      (env.requiredToolItem === undefined || usableStateToolCopyCount(st, env.requiredToolItem) >= 1) &&
      hasCoexisting(st),
  );
};

const canExecuteTargetRecipeCombo = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly targetRecipe: RecipeDef;
  readonly inputs: readonly ResourceAmount[];
  readonly repair: boolean;
  readonly hasDamaged: boolean;
}): boolean => {
  const { env, s, targetRecipe, inputs, repair, hasDamaged } = params;
  const { state } = env;
  if (!hasSufficientInputsInState(s, inputs, state.preserveSoleItems)) {
    return false;
  }
  const coexistingKey =
    env.requiredCoexistingItem === undefined ? undefined : `${ITEM_PFX}${env.requiredCoexistingItem}`;
  const comboConsumesCoexisting = coexistingKey !== undefined && inputs.some((inp) => inp.key === coexistingKey);
  const postSpends = spendInputsBranches({
    env,
    baseState: s,
    inputs,
  });
  return postSpends.some(
    (postSpend) =>
      postSpendSatisfiesRecipeVesselConservation(env, inputs, postSpend) &&
      canExecuteTargetRecipePostSpend({ env, postSpend, targetRecipe, repair, hasDamaged, comboConsumesCoexisting }),
  );
};

const hasTargetBookLearnedInState = (env: InternalEnv, s: SearchState): boolean => {
  const { requiredAnyBook, targetRecipe } = env;
  if (!(requiredAnyBook && requiredAnyBook.length > 0 && targetRecipe)) {
    return true;
  }
  return (
    s.learnedRecipes.has(targetRecipe.id) ||
    requiredAnyBook.some((book) => (s.stock.get(`${ITEM_PFX}${book}`) ?? 0) >= 1)
  );
};

const canExecuteTargetRecipeInState = (env: InternalEnv, s: SearchState): boolean => {
  const { targetRecipe, targetRecipeCombos, index } = env;
  if (!(targetRecipe && targetRecipeCombos)) {
    return false;
  }
  if (!hasTargetBookLearnedInState(env, s)) {
    return false;
  }
  if (env.requiredCoexistingItem !== undefined && (s.stock.get(`${ITEM_PFX}${env.requiredCoexistingItem}`) ?? 0) < 1) {
    return false;
  }
  if (
    env.requiredTransferableLiquid !== undefined &&
    transferableLiquidInState(env, s, env.requiredTransferableLiquid) <= EPSILON
  ) {
    return false;
  }
  const repair = isRepairRecipe(targetRecipe);
  if (repair && !repairTargetPresentInState(s, targetRecipe)) {
    return false;
  }
  const hasDamaged = repair && hasDamagedBelowCeilingInState(index, s, targetRecipe);
  return targetRecipeCombos.some((inputs) =>
    canExecuteTargetRecipeCombo({ env, s, targetRecipe, inputs, repair, hasDamaged }),
  );
};

// ---- Lossless normalization & contention analysis ----

const hasUncontestedDirectWorkstation = (
  env: InternalEnv,
  station: string,
  protectedKeys: ReadonlySet<string>,
): boolean =>
  (env.index.furnitureByWorkstation.get(station) ?? []).some((fId) => {
    const def = env.index.registry.furniture.get(fId);
    return (
      def?.workstation !== undefined &&
      !isMachine(def) &&
      (env.world.directPlacedFurnitureCounts.get(fId) ?? 0) >= 1 &&
      !protectedKeys.has(`${FURN_REM_PFX}${fId}`) &&
      !protectedKeys.has(`${FURN_FIX_PFX}${fId}`)
    );
  });

const hasUncontestedDirectQuality = (
  env: InternalEnv,
  quality: string,
  level: number,
  protectedKeys: ReadonlySet<string>,
): boolean => {
  const itemOk = (env.index.itemsByQuality.get(quality) ?? []).some(
    (e) =>
      e.level >= level &&
      !e.hasConsumableSlot &&
      directUsableToolCount(env.world, e.item) >= 1 &&
      !protectedKeys.has(`${ITEM_PFX}${e.item}`),
  );
  if (itemOk) {
    return true;
  }
  for (const fIds of env.index.furnitureByWorkstation.values()) {
    for (const fId of fIds) {
      const def = env.index.registry.furniture.get(fId);
      const furnOk =
        def?.workstation !== undefined &&
        !isMachine(def) &&
        (def.workstation.qualities[quality] ?? 0) >= level &&
        (env.world.directPlacedFurnitureCounts.get(fId) ?? 0) >= 1 &&
        !protectedKeys.has(`${FURN_REM_PFX}${fId}`) &&
        !protectedKeys.has(`${FURN_FIX_PFX}${fId}`);
      if (furnOk) {
        return true;
      }
    }
  }
  return false;
};

const isOpUncontested = (params: {
  readonly env: InternalEnv;
  readonly op: ConstructiveOp;
  readonly consumersByKey: ReadonlyMap<string, number>;
  readonly producedKeys: ReadonlySet<string>;
  readonly protectedKeys: ReadonlySet<string>;
}): boolean => {
  const { env, op, consumersByKey, producedKeys, protectedKeys } = params;
  if (
    env.initialPoolOverride !== undefined ||
    op.dynamicToolModifiers ||
    op.kind.tag === 'vehiclePeel' ||
    op.kind.tag === 'firearmShot' ||
    op.kind.tag === 'itemRepair' ||
    op.kind.tag === 'serviceStage' ||
    op.kind.tag === 'lockDoor' ||
    op.kind.tag === 'removeBlocker' ||
    op.kind.tag === 'repairGenHousing'
  ) {
    return false;
  }
  if (op.kind.tag === 'recipe' && env.cone.conditionalBookRecipes.has(op.kind.recipe.id)) {
    return false;
  }
  if (inputsConsumeLiquid(op.inputs) || inputsConsumeVessel(env.index.registry, op.inputs)) {
    return false;
  }
  if (op.workstation !== undefined && !hasUncontestedDirectWorkstation(env, op.workstation, protectedKeys)) {
    return false;
  }
  for (const [q, lvl] of Object.entries(op.qualities ?? {})) {
    if (!hasUncontestedDirectQuality(env, q, lvl, protectedKeys)) {
      return false;
    }
  }
  return op.inputs.every(
    (inp) =>
      (consumersByKey.get(inp.key) ?? 0) === 1 &&
      !env.cone.targetWeights.has(inp.key) &&
      !producedKeys.has(inp.key) &&
      !protectedKeys.has(inp.key),
  );
};

const addFurnitureKeysProtected = (protectedKeys: Set<string>, furnId: string, includeProduced = false): void => {
  protectedKeys.add(`${FURN_REM_PFX}${furnId}`);
  protectedKeys.add(`${FURN_FIX_PFX}${furnId}`);
  if (includeProduced) {
    protectedKeys.add(`${PROD_FURN_PFX}${furnId}`);
  }
};

const addQualityProvidersProtected = (
  index: StaticReachabilityIndex,
  qualities: Readonly<Record<string, number>> | undefined,
  protectedKeys: Set<string>,
): void => {
  for (const q of Object.keys(qualities ?? {})) {
    for (const e of index.itemsByQuality.get(q) ?? []) {
      protectedKeys.add(`${ITEM_PFX}${e.item}`);
    }
    for (const fIds of index.furnitureByWorkstation.values()) {
      for (const fId of fIds) {
        if ((index.registry.furniture.get(fId)?.workstation?.qualities[q] ?? 0) > 0) {
          addFurnitureKeysProtected(protectedKeys, fId);
        }
      }
    }
  }
};

const addPrefixedKeysProtected = (
  protectedKeys: Set<string>,
  prefix: string,
  ids: Iterable<string> | undefined,
): void => {
  if (!ids) {
    return;
  }
  for (const id of ids) {
    protectedKeys.add(`${prefix}${id}`);
  }
};

const addConditionalBookKeysProtected = (cone: ConeData, protectedKeys: Set<string>): void => {
  for (const books of cone.conditionalBookRecipes.values()) {
    addPrefixedKeysProtected(protectedKeys, ITEM_PFX, books);
  }
};

const addVehicleProtectedKeys = (env: InternalEnv, protectedKeys: Set<string>): void => {
  for (const vIdx of env.requiredVehicleOutcomes?.keys() ?? []) {
    protectedKeys.add(`${VEH_OUTCOME_PFX}${vIdx}`);
  }
  for (const vpKey of env.requiredVehiclePeels?.keys() ?? []) {
    protectedKeys.add(vpKey);
    protectedKeys.add(`${VEH_PFX}${vpKey.slice(VEH_PEEL_PFX.length)}`);
  }
  for (const vKey of env.requiredSurvivingVehicleFittings ?? []) {
    protectedKeys.add(vKey);
  }
  if (env.requiredReceivableVehicleTank !== undefined) {
    const { vIdx, fitId } = env.requiredReceivableVehicleTank;
    protectedKeys.add(`${VEH_OUTCOME_PFX}${vIdx}`);
    protectedKeys.add(`${VEH_PFX}${vIdx}:${fitId}`);
  }
};

const addRecipeAndEntityProtectedKeys = (env: InternalEnv, protectedKeys: Set<string>): void => {
  const { cone, index } = env;
  for (const entId of env.requiredEntities?.keys() ?? []) {
    addFurnitureKeysProtected(protectedKeys, entId, true);
  }
  for (const furnId of env.requiredSurvivingFurniture?.keys() ?? []) {
    addFurnitureKeysProtected(protectedKeys, furnId);
    for (const req of index.registry.furniture.get(furnId)?.power?.requires ?? []) {
      protectedKeys.add(`${SLOT_PFX}${furnId}:${req.slot}`);
    }
  }
  for (const furnId of env.requiredPresentFurniture?.keys() ?? []) {
    addFurnitureKeysProtected(protectedKeys, furnId);
  }
  for (const furnId of env.requiredRemovableFurniture?.keys() ?? []) {
    addFurnitureKeysProtected(protectedKeys, furnId);
  }
  for (const liq of cone.coneLiquids) {
    addPrefixedKeysProtected(protectedKeys, ITEM_PFX, reachableVesselsForLiquid(env.index, env.state, liq));
  }
};

const addDoorLockProtectedKeys = (env: InternalEnv, protectedKeys: Set<string>): void => {
  addPrefixedKeysProtected(protectedKeys, LOCK_PFX, env.requiredDoorLocks);
  for (const lockId of env.requiredDoorLocks ?? []) {
    for (const furnId of env.world.placedDoorLockFurniture.get(lockId) ?? []) {
      addFurnitureKeysProtected(protectedKeys, furnId);
      protectedKeys.add(`${LOCKKEYED_PFX}${furnId}\0${lockId}`);
      protectedKeys.add(`${UKDOOR_PFX}${furnId}\0${lockId}`);
    }
  }
  addPrefixedKeysProtected(protectedKeys, LOCKFURN_PFX, env.requiredLockedDoorFurniture);
  addPrefixedKeysProtected(protectedKeys, UKDOOR_PFX, env.requiredUnlockedKeyedDoors);
  for (const furnId of env.requiredLockedDoorFurniture ?? []) {
    addFurnitureKeysProtected(protectedKeys, furnId);
  }
  for (const ukDoor of env.requiredUnlockedKeyedDoors ?? []) {
    const sep = ukDoor.indexOf('\0');
    if (sep > 0) {
      addFurnitureKeysProtected(protectedKeys, ukDoor.slice(0, sep));
    }
  }
};

const addBaseProtectedKeys = (env: InternalEnv, protectedKeys: Set<string>): void => {
  const { cone, state, index } = env;
  addPrefixedKeysProtected(protectedKeys, ITEM_PFX, state.preserveSoleItems);
  addPrefixedKeysProtected(protectedKeys, ITEM_PFX, cone.embeddedDonorItems);
  addPrefixedKeysProtected(protectedKeys, ITEM_PFX, cone.coneConsumables);
  addPrefixedKeysProtected(protectedKeys, ITEM_PFX, cone.serviceConditionItems);
  addPrefixedKeysProtected(protectedKeys, ITEM_PFX, cone.coneDamagedItems);
  for (const cableId of index.cableItems) {
    if (cone.coneItems.has(cableId)) {
      protectedKeys.add(`${ITEM_PFX}${cableId}`);
    }
  }
  addPrefixedKeysProtected(protectedKeys, LIQ_PFX, cone.coneLiquids);
  addRecipeAndEntityProtectedKeys(env, protectedKeys);
  addPrefixedKeysProtected(protectedKeys, ITEM_PFX, env.requiredServiceParts?.keys());
  if (env.requiredToolItem !== undefined) {
    protectedKeys.add(`${ITEM_PFX}${env.requiredToolItem}`);
  }
  addPrefixedKeysProtected(protectedKeys, ACTOR_PFX, env.requiredActorTypes);
  addPrefixedKeysProtected(protectedKeys, BOARD_PFX, env.requiredBoardings);
  addDoorLockProtectedKeys(env, protectedKeys);
  addPrefixedKeysProtected(protectedKeys, ITEM_PFX, env.requiredEmptyVessels?.keys());
  if (env.requiredRepairedBrokenVessel !== undefined) {
    protectedKeys.add(`${ITEM_PFX}${env.requiredRepairedBrokenVessel.itemId}`);
    protectedKeys.add(`${LIQ_PFX}${env.requiredRepairedBrokenVessel.liquid}`);
  }
  if (env.requiredCutTool !== undefined) {
    protectedKeys.add(`${ITEM_PFX}${env.requiredCutTool.itemId}`);
    addPrefixedKeysProtected(protectedKeys, BLOCK_PFX, env.requiredCutTool.cuttableBlocks);
  }
  if (env.requiredIgniterCycles !== undefined) {
    if (env.requiredIgniterCycles.itemId === undefined) {
      addPrefixedKeysProtected(protectedKeys, ITEM_PFX, index.igniterItems);
    } else {
      protectedKeys.add(`${ITEM_PFX}${env.requiredIgniterCycles.itemId}`);
    }
  }
  addConditionalBookKeysProtected(cone, protectedKeys);
  addQualityProvidersProtected(index, env.requiredServiceQualities, protectedKeys);
  addVehicleProtectedKeys(env, protectedKeys);
};

const addMachineSummaryProtectedKeys = (
  index: StaticReachabilityIndex,
  summary: MachinePowerSummary,
  protectedKeys: Set<string>,
): void => {
  for (const nf of summary.protectedFurniture) {
    addFurnitureKeysProtected(protectedKeys, nf);
    for (const req of index.registry.furniture.get(nf)?.power?.requires ?? []) {
      protectedKeys.add(`${SLOT_PFX}${nf}:${req.slot}`);
    }
  }
  for (const ent of summary.protectedCrafted) {
    addFurnitureKeysProtected(protectedKeys, ent, true);
  }
  for (const partId of summary.protectedServiceParts) {
    protectedKeys.add(`${ITEM_PFX}${partId}`);
  }
  if (summary.protectedServiceQualities.length > 0) {
    const quals: Record<string, number> = {};
    for (const q of summary.protectedServiceQualities) {
      quals[q] = 1;
    }
    addQualityProvidersProtected(index, quals, protectedKeys);
  }
};

const addMachineProtectedKeys = (env: InternalEnv, protectedKeys: Set<string>): void => {
  for (const fId of env.cone.coneMachines) {
    addFurnitureKeysProtected(protectedKeys, fId);
    addMachineSummaryProtectedKeys(env.index, getMachinePowerSummary(env.state, fId), protectedKeys);
  }
};

const addRepairTargetProtectedKeys = (env: InternalEnv, protectedKeys: Set<string>): void => {
  const targetRecipe = env.targetRecipe!;
  const { repair, result } = targetRecipe;
  if (repair?.entity !== undefined) {
    addFurnitureKeysProtected(protectedKeys, repair.entity);
  } else if (repair?.block !== undefined) {
    protectedKeys.add(`${BLOCK_PFX}${repair.block}`);
  } else if ('item' in result) {
    protectedKeys.add(`${ITEM_PFX}${result.item}`);
  }
  for (const itemId of env.cone.coneRepairBlowItems) {
    protectedKeys.add(`${ITEM_PFX}${itemId}`);
  }
  for (const aId of env.cone.coneActorDamageIds) {
    protectedKeys.add(`${ACTOR_PFX}${aId}`);
  }
};

const addRecipeComponentKeysProtected = (recipe: RecipeDef, protectedKeys: Set<string>): void => {
  for (const group of recipe.components) {
    for (const alt of group) {
      protectedKeys.add('item' in alt ? `${ITEM_PFX}${alt.item}` : `${LIQ_PFX}${alt.liquid}`);
    }
  }
};

const addTargetRecipeProtectedKeys = (env: InternalEnv, protectedKeys: Set<string>): void => {
  const { targetRecipe, index } = env;
  if (!targetRecipe) {
    return;
  }
  addRecipeComponentKeysProtected(targetRecipe, protectedKeys);
  if (typeof targetRecipe.workstation === 'string') {
    const providers = index.furnitureByWorkstation.get(targetRecipe.workstation) ?? [];
    for (const fId of providers) {
      if (
        (env.requiredWorkstationFurnitureId === undefined || fId === env.requiredWorkstationFurnitureId) &&
        workstationAllowsRequiredTool(index.registry, fId, targetRecipe.qualities, env.requiredToolItem)
      ) {
        addFurnitureKeysProtected(protectedKeys, fId);
      }
    }
  }
  addConditionalBookKeysProtected(env.cone, protectedKeys);
  addQualityProvidersProtected(index, targetRecipe.qualities, protectedKeys);
  if (env.requiredToolItem !== undefined) {
    protectedKeys.add(`${ITEM_PFX}${env.requiredToolItem}`);
  }
  if (env.requiredCoexistingItem !== undefined) {
    protectedKeys.add(`${ITEM_PFX}${env.requiredCoexistingItem}`);
  }
  if (env.repairTargetMode) {
    addRepairTargetProtectedKeys(env, protectedKeys);
  }
};

const addRemoveBlockerProtectedKeys = (
  index: StaticReachabilityIndex,
  kind: Extract<OpKind, { readonly tag: 'removeBlocker' }>,
  protectedKeys: Set<string>,
): void => {
  addFurnitureKeysProtected(protectedKeys, kind.blocker.furniture);
  addQualityProvidersProtected(index, kind.work.qualities, protectedKeys);
  for (const y of kind.work.yields) {
    if (y.toolModifier) {
      addQualityProvidersProtected(index, { [y.toolModifier.quality]: 1 }, protectedKeys);
    }
  }
};

const addRepairGenHousingProtectedKeys = (
  index: StaticReachabilityIndex,
  kind: Extract<OpKind, { readonly tag: 'repairGenHousing' }>,
  protectedKeys: Set<string>,
): void => {
  addFurnitureKeysProtected(protectedKeys, kind.furnId);
  addPrefixedKeysProtected(
    protectedKeys,
    ITEM_PFX,
    kind.plan.partRequirements.map((r) => r.item),
  );
  addQualityProvidersProtected(index, kind.plan.qualities, protectedKeys);
};

const addSingleOpProtectedKeys = (
  index: StaticReachabilityIndex,
  op: ConstructiveOp,
  protectedKeys: Set<string>,
): void => {
  if (op.workstation !== undefined) {
    for (const fId of index.furnitureByWorkstation.get(op.workstation) ?? []) {
      addFurnitureKeysProtected(protectedKeys, fId);
    }
  }
  if (op.kind.tag === 'serviceStage' && op.kind.requiredToolItem !== undefined) {
    protectedKeys.add(`${ITEM_PFX}${op.kind.requiredToolItem}`);
  }
  if (op.kind.tag === 'lockDoor') {
    protectedKeys.add(`${ITEM_PFX}${op.kind.keyId}`);
    addFurnitureKeysProtected(protectedKeys, op.kind.furnId);
  }
  if (op.kind.tag === 'removeBlocker') {
    addRemoveBlockerProtectedKeys(index, op.kind, protectedKeys);
  }
  if (op.kind.tag === 'repairGenHousing') {
    addRepairGenHousingProtectedKeys(index, op.kind, protectedKeys);
  }
  addQualityProvidersProtected(index, op.qualities, protectedKeys);
};

const collectOpContentionStats = (
  env: InternalEnv,
  consumersByKey: Map<string, number>,
  producedKeys: Set<string>,
  protectedKeys: Set<string>,
): void => {
  const { cone, index } = env;
  for (const op of cone.ops) {
    for (const inp of op.inputs) {
      consumersByKey.set(inp.key, (consumersByKey.get(inp.key) ?? 0) + 1);
    }
    for (const out of op.outputs) {
      producedKeys.add(out.key);
    }
    addSingleOpProtectedKeys(index, op, protectedKeys);
  }
};

const analyzeContention = (
  env: InternalEnv,
): { readonly uncontestedOps: readonly ConstructiveOp[]; readonly contestedOps: readonly ConstructiveOp[] } => {
  const consumersByKey = new Map<string, number>();
  const producedKeys = new Set<string>();
  const protectedKeys = new Set<string>();
  addBaseProtectedKeys(env, protectedKeys);
  addMachineProtectedKeys(env, protectedKeys);
  addTargetRecipeProtectedKeys(env, protectedKeys);
  collectOpContentionStats(env, consumersByKey, producedKeys, protectedKeys);

  const uncontestedOps: ConstructiveOp[] = [];
  const contestedOps: ConstructiveOp[] = [];
  for (const op of env.cone.ops) {
    if (isOpUncontested({ env, op, consumersByKey, producedKeys, protectedKeys })) {
      uncontestedOps.push(op);
    } else {
      contestedOps.push(op);
    }
  }
  return { uncontestedOps, contestedOps };
};

const findSingleEligibleVariant = (
  s: SearchState,
  ref: ConeGroupRef,
): { readonly kind: 'none' } | { readonly kind: 'one'; readonly pv: ProjectedVariant } | { readonly kind: 'many' } => {
  let only: ProjectedVariant | undefined;
  for (const pv of ref.variants) {
    if (remainingVariantCap(s, ref.group, pv.variantIdx) >= 1) {
      if (only !== undefined) {
        return { kind: 'many' };
      }
      only = pv;
    }
  }
  return only === undefined ? { kind: 'none' } : { kind: 'one', pv: only };
};

const foldDeterministicChoiceGroups = (
  env: InternalEnv,
  s: SearchState,
): { readonly ok: boolean; readonly changed: boolean } => {
  let changed = false;
  let toApply:
    | { readonly gId: string; readonly rem: number; readonly ref: ConeGroupRef; readonly pv: ProjectedVariant }[]
    | undefined;
  for (const [gId, rem] of s.pendingGroupCounts) {
    if (rem <= 0) {
      s.pendingGroupCounts.delete(gId);
      continue;
    }
    const ref = env.relevantGroups.get(gId);
    if (!ref) {
      s.pendingGroupCounts.delete(gId);
      changed = true;
      continue;
    }
    const check = findSingleEligibleVariant(s, ref);
    if (check.kind === 'many') {
      continue;
    }
    s.pendingGroupCounts.delete(gId);
    changed = true;
    if (check.kind === 'one') {
      toApply ??= [];
      toApply.push({ gId, rem, ref, pv: check.pv });
    }
  }
  if (toApply) {
    for (const { gId, rem, ref, pv } of toApply) {
      const take = Math.min(rem, remainingVariantCap(s, ref.group, pv.variantIdx));
      if (!applyVariantPick({ env, s, groupId: gId, variantIdx: pv.variantIdx, variant: pv.variant, count: take })) {
        return { ok: false, changed };
      }
    }
  }
  return { ok: true, changed };
};

const applyCollapsedSingleOptionBudget = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly bId: string;
  readonly rolls: number;
  readonly option: LootRollOption;
  readonly budgetCollapsed: Map<string, number>;
  readonly exhaustedInfiniteBudgets: Set<string>;
}): void => {
  const { env, s, bId, rolls, option, budgetCollapsed, exhaustedInfiniteBudgets } = params;
  const visits = budgetCollapsed.get(bId) ?? 0;
  const eff = visits > env.relevantBudgets.size ? Number.POSITIVE_INFINITY : rolls;
  budgetCollapsed.set(bId, visits + 1);
  if (eff === Number.POSITIVE_INFINITY) {
    exhaustedInfiniteBudgets.add(bId);
  }
  applyLootOption(env, s, option, eff);
};

const foldDeterministicLootBudgets = (
  env: InternalEnv,
  s: SearchState,
  budgetCollapsed: Map<string, number>,
  exhaustedInfiniteBudgets: Set<string>,
): boolean => {
  let changed = false;
  for (const [bId, rolls] of [...s.rolls]) {
    if (rolls <= 0 || exhaustedInfiniteBudgets.has(bId)) {
      s.rolls.delete(bId);
      continue;
    }
    const ref = env.relevantBudgets.get(bId);
    if (ref && ref.options.length > 1) {
      continue;
    }
    s.rolls.delete(bId);
    if (ref?.options.length === 1) {
      applyCollapsedSingleOptionBudget({
        env,
        s,
        bId,
        rolls,
        option: ref.options[0]!,
        budgetCollapsed,
        exhaustedInfiniteBudgets,
      });
    }
    changed = true;
  }
  return changed;
};

const cellBinsEqual = (a: readonly ConsumableCellBin[], b: readonly ConsumableCellBin[]): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const ba = a[i]!;
    const bb = b[i]!;
    if (ba.count !== bb.count || cellBinIdentityKey(ba) !== cellBinIdentityKey(bb)) {
      return false;
    }
  }
  return true;
};

const topUpCellBinsPreservingCondition = (
  bins: readonly ConsumableCellBin[],
  count: number,
  cap: number,
  capEnergy: number,
): ConsumableCellBin[] => {
  const nextMap = new Map<string, ConsumableCellBin[]>();
  let tracked = 0;
  let hasInfPristine = false;
  for (const bin of bins) {
    if (bin.count <= 0) {
      continue;
    }
    tracked = addBounded(tracked, bin.count);
    const condFields = cellBinCondFields(bin.condition, bin.maxCondition, bin.maxInclusive, bin.conditionSupport);
    if (bin.count === Number.POSITIVE_INFINITY && cellBinIsPristine(bin)) {
      hasInfPristine = true;
    }
    upsertCellBinEntry({
      map: nextMap,
      itemId: '_',
      count: bin.count,
      entry: { count: bin.count, charge: cap, energyMicrojoules: capEnergy, ...condFields },
      matches: (existing) =>
        existing.energyMicrojoules === capEnergy &&
        cellBinCondMatches({
          bin: existing,
          condition: condFields.condition,
          maxCondition: condFields.maxCondition,
          maxInclusive: condFields.maxInclusive,
          conditionSupport: condFields.conditionSupport,
        }),
    });
  }
  if (count === Number.POSITIVE_INFINITY) {
    if (!hasInfPristine) {
      upsertCellBinEntry({
        map: nextMap,
        itemId: '_',
        count: Number.POSITIVE_INFINITY,
        entry: { count: Number.POSITIVE_INFINITY, charge: cap, energyMicrojoules: capEnergy },
        matches: (existing) => existing.energyMicrojoules === capEnergy && cellBinIsPristine(existing),
      });
    }
  } else {
    const untracked = tracked === Number.POSITIVE_INFINITY ? 0 : Math.max(0, count - tracked);
    if (untracked > 0) {
      upsertCellBinEntry({
        map: nextMap,
        itemId: '_',
        count: untracked,
        entry: { count: untracked, charge: cap, energyMicrojoules: capEnergy },
        matches: (existing) => existing.energyMicrojoules === capEnergy && cellBinIsPristine(existing),
      });
    }
  }
  return nextMap.get('_') ?? [];
};

const topUpInfinitelyChargedCells = (env: InternalEnv, s: SearchState): boolean => {
  const { index, cone } = env;
  let changed = false;
  for (const cId of cone.coneConsumables) {
    const cDef = index.registry.items.get(cId)?.consumable;
    const count = s.stock.get(`${ITEM_PFX}${cId}`) ?? 0;
    if (!(cDef?.rechargeable && count >= 1 && hasInfiniteChargerInState(env, s, cId))) {
      continue;
    }
    const cap = cDef.capacity;
    const capEnergy = cap * cDef.rechargeable.microjoulesPerCharge;
    const bins = s.consumableCells.get(cId) ?? [];
    const nextBins = topUpCellBinsPreservingCondition(bins, count, cap, capEnergy);
    if (!cellBinsEqual(bins, nextBins)) {
      s.consumableCells.set(cId, nextBins);
      changed = true;
    }
  }
  return changed;
};

const availableUncontestedOpRuns = (s: SearchState, inputs: readonly ResourceAmount[]): number => {
  let avail = Number.POSITIVE_INFINITY;
  for (const inp of inputs) {
    const have = s.stock.get(inp.key) ?? 0;
    if (have !== Number.POSITIVE_INFINITY) {
      avail = Math.min(avail, Math.floor(have / inp.amount));
    }
  }
  return avail;
};

const tryRunUncontestedOp = (
  env: InternalEnv,
  s: SearchState,
  op: ConstructiveOp,
  exhaustedInfinite: Set<string>,
): boolean => {
  if (exhaustedInfinite.has(op.id)) {
    return false;
  }
  if (outputsFullySaturatedInState(env, s, op, op.outputs)) {
    exhaustedInfinite.add(op.id);
    return false;
  }
  const avail = availableUncontestedOpRuns(s, op.inputs);
  if (avail <= 0) {
    return false;
  }
  for (const inp of op.inputs) {
    spendKey(s, inp.key, avail === Number.POSITIVE_INFINITY ? 0 : inp.amount * avail, env.state.preserveSoleItems);
  }
  creditOpOutputs({
    env,
    s,
    outputs: op.outputs,
    runs: avail,
    chargeShare: opChargeShare(op),
    energyMicrojoules: opChargeMicrojoules(op),
    fitPart: opFitPart(op),
    fitCondition: opFitCondition(op),
    housingConditionRange: opHousingConditionRange(op),
    housingConditionMaxInclusive: opHousingConditionMaxInclusive(op),
  });
  if (avail === Number.POSITIVE_INFINITY) {
    exhaustedInfinite.add(op.id);
  }
  return true;
};

const runUncontestedOpsBatch = (
  env: InternalEnv,
  s: SearchState,
  uncontestedOps: readonly ConstructiveOp[],
  exhaustedInfinite: Set<string>,
): boolean => {
  let changed = false;
  for (const op of uncontestedOps) {
    if (tryRunUncontestedOp(env, s, op, exhaustedInfinite)) {
      changed = true;
    }
  }
  return changed;
};

const recordLearnedBooksInState = (env: InternalEnv, s: SearchState): boolean => {
  if (env.cone.conditionalBookRecipes.size === 0) {
    return false;
  }
  let changed = false;
  for (const [rId, books] of env.cone.conditionalBookRecipes) {
    if (s.learnedRecipes.has(rId)) {
      continue;
    }
    if (books.some((b) => (s.stock.get(`${ITEM_PFX}${b}`) ?? 0) >= 1)) {
      s.learnedRecipes.add(rId);
      changed = true;
    }
  }
  return changed;
};

const normalizeState = (env: InternalEnv, s: SearchState, uncontestedOps: readonly ConstructiveOp[]): boolean => {
  const budgetCollapsed = new Map<string, number>();
  const exhaustedInfiniteBudgets = new Set<string>();
  const exhaustedInfinite = new Set<string>();
  let changed = true;
  while (changed) {
    const booksChanged = recordLearnedBooksInState(env, s);
    const groupsStep = foldDeterministicChoiceGroups(env, s);
    if (!groupsStep.ok) {
      return false;
    }
    const budgetsChanged = foldDeterministicLootBudgets(env, s, budgetCollapsed, exhaustedInfiniteBudgets);
    const cellsChanged = topUpInfinitelyChargedCells(env, s);
    const opsChanged = runUncontestedOpsBatch(env, s, uncontestedOps, exhaustedInfinite);
    changed = booksChanged || groupsStep.changed || budgetsChanged || cellsChanged || opsChanged;
  }
  return true;
};

// ---- Self-certifying weak LP duality upper bound ----

interface VerifiedDual {
  readonly weights: ReadonlyMap<string, number>;
}

const evalDualMap = (items: readonly ResourceAmount[], weights: ReadonlyMap<string, number>): number => {
  let sum = 0;
  for (const row of items) {
    const w = weights.get(row.key) ?? 0;
    if (w > 0) {
      sum += w * row.amount;
    }
  }
  return sum;
};

const raiseConditionalFurnitureDualWeights = (
  world: WorldSources,
  cone: ConeData,
  weights: Map<string, number>,
): boolean => {
  let raised = false;
  for (const condIdx of cone.coneConditionalIndices) {
    const cond = world.conditionallyRemovableFurniture[condIdx];
    if (!cond) {
      continue;
    }
    const remW = weights.get(`${FURN_REM_PFX}${cond.furniture}`) ?? 0;
    const fixKey = `${FURN_FIX_PFX}${cond.furniture}`;
    const fixW = weights.get(fixKey) ?? 0;
    if (remW > fixW + EPSILON) {
      weights.set(fixKey, remW);
      raised = true;
    }
  }
  return raised;
};

const runCandidateDualRaisePass = (params: {
  readonly world: WorldSources;
  readonly cone: ConeData;
  readonly weights: Map<string, number>;
  readonly preferredInputKey: string | undefined;
  readonly slotPick: number;
}): boolean => {
  const { world, cone, weights, preferredInputKey, slotPick } = params;
  let raised = raiseConditionalFurnitureDualWeights(world, cone, weights);
  for (const op of cone.ops) {
    if (op.inputs.length === 0) {
      continue;
    }
    const outVal = evalDualMap(op.outputs, weights);
    const inVal = evalDualMap(op.inputs, weights);
    if (outVal <= inVal + EPSILON) {
      continue;
    }
    const chosen =
      (preferredInputKey === undefined ? undefined : op.inputs.find((i) => i.key === preferredInputKey)) ??
      op.inputs[slotPick % op.inputs.length]!;
    weights.set(chosen.key, (weights.get(chosen.key) ?? 0) + (outVal - inVal) / chosen.amount);
    raised = true;
  }
  return raised;
};

const verifyCandidateDual = (world: WorldSources, cone: ConeData, weights: ReadonlyMap<string, number>): boolean => {
  for (const condIdx of cone.coneConditionalIndices) {
    const cond = world.conditionallyRemovableFurniture[condIdx];
    if (!cond) {
      continue;
    }
    const remW = weights.get(`${FURN_REM_PFX}${cond.furniture}`) ?? 0;
    const fixW = weights.get(`${FURN_FIX_PFX}${cond.furniture}`) ?? 0;
    if (remW - fixW > DUAL_TOL) {
      return false;
    }
  }
  return cone.ops.every((op) => evalDualMap(op.outputs, weights) - evalDualMap(op.inputs, weights) <= DUAL_TOL);
};

const buildCandidateDual = (params: {
  readonly world: WorldSources;
  readonly cone: ConeData;
  readonly targetWeights: ReadonlyMap<string, number>;
  readonly preferredInputKey: string | undefined;
  readonly slotPick: number;
}): VerifiedDual | undefined => {
  const { world, cone, targetWeights, preferredInputKey, slotPick } = params;
  const weights = new Map<string, number>(targetWeights);
  const maxPasses = cone.ops.length + 3;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (!runCandidateDualRaisePass({ world, cone, weights, preferredInputKey, slotPick })) {
      break;
    }
  }
  return verifyCandidateDual(world, cone, weights) ? { weights } : undefined;
};

const donorDualValue = (
  donor: {
    readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
    readonly burnShare: number;
  },
  count: number,
  weights: ReadonlyMap<string, number>,
): number => {
  let best = 0;
  for (const l of donor.liquids) {
    const w = weights.get(`${LIQ_PFX}${l.liquid}`) ?? 0;
    if (w > 0) {
      best += w * l.volumeMicrolitres;
    }
  }
  if (best <= 0 || count <= 0) {
    return 0;
  }
  return count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : best * count;
};

const boundedTopDualSum = (
  entries: readonly { readonly val: number; readonly cap: number }[],
  draws: number,
): number => {
  if (draws <= 0 || entries.length === 0) {
    return 0;
  }
  if (draws === Number.POSITIVE_INFINITY) {
    return entries.some((e) => e.val > 0 && e.cap > 0) ? Number.POSITIVE_INFINITY : 0;
  }
  const sorted = [...entries].sort((a, b) => b.val - a.val);
  let rem = draws;
  let total = 0;
  for (const { val, cap } of sorted) {
    if (rem <= 0 || val <= 0) {
      break;
    }
    const take = Math.min(rem, cap);
    if (take <= 0) {
      continue;
    }
    if (val === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += val * take;
    rem -= take;
  }
  return total;
};

interface PreparedDual {
  readonly weights: ReadonlyMap<string, number>;
  readonly budgetVals: ReadonlyMap<string, number>;
  readonly groupVariantVals: ReadonlyMap<string, readonly { readonly variantIdx: number; readonly val: number }[]>;
}

const collectPreferredDualInputKeys = (
  cone: ConeData,
  targetWeights: ReadonlyMap<string, number>,
): (string | undefined)[] => {
  const preferred: (string | undefined)[] = [undefined];
  const seen = new Set<string>();
  for (const op of cone.ops) {
    if (!op.outputs.some((o) => targetWeights.has(o.key))) {
      continue;
    }
    for (const inp of op.inputs) {
      if (!seen.has(inp.key)) {
        seen.add(inp.key);
        preferred.push(inp.key);
      }
    }
    if (preferred.length >= 12) {
      break;
    }
  }
  return preferred;
};

const evalBrokenFilledVesselsDual = (
  brokenFilledVessels: readonly BrokenFilledVesselEntry[] | undefined,
  weights: ReadonlyMap<string, number>,
): number => {
  let val = 0;
  for (const bfv of brokenFilledVessels ?? []) {
    const lw = weights.get(`${LIQ_PFX}${bfv.liquid}`) ?? 0;
    if (lw > 0 && bfv.count > 0 && bfv.volumeMicrolitres > 0) {
      if (bfv.count === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
      val += lw * bfv.volumeMicrolitres * bfv.count;
    }
  }
  return val;
};

const evalItemsLiquidsDonorsDual = (params: {
  readonly items: readonly { readonly item: string; readonly count: number }[];
  readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly brokenFilledVessels?: readonly BrokenFilledVesselEntry[] | undefined;
  readonly embeddedDonors: readonly {
    readonly donor: {
      readonly count: number;
      readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
      readonly burnShare: number;
      readonly vesselFill?: EmbeddedDonorVesselFill | undefined;
    };
  }[];
  readonly weights: ReadonlyMap<string, number>;
}): number => {
  const { items, liquids, brokenFilledVessels, embeddedDonors, weights } = params;
  let val = evalBrokenFilledVesselsDual(brokenFilledVessels, weights);
  if (val === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  for (const e of items) {
    val += (weights.get(`${ITEM_PFX}${e.item}`) ?? 0) * e.count;
  }
  for (const l of liquids) {
    val += (weights.get(`${LIQ_PFX}${l.liquid}`) ?? 0) * l.volumeMicrolitres;
  }
  for (const emb of embeddedDonors) {
    const dv = donorDualValue(emb.donor, emb.donor.count, weights);
    if (dv === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    val += dv;
  }
  return val;
};

const evalBudgetOptionDual = (params: {
  readonly opt: LootRollOption;
  readonly weights: ReadonlyMap<string, number>;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly evalBudget: (bId: string, visiting: Set<string>) => number;
  readonly visiting: Set<string>;
}): number => {
  const { opt, weights, relevantBudgets, evalBudget, visiting } = params;
  let val = evalItemsLiquidsDonorsDual({
    items: opt.items,
    liquids: opt.liquids,
    brokenFilledVessels: opt.brokenFilledVessels,
    embeddedDonors: opt.embeddedDonors ?? [],
    weights,
  });
  if (val === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  for (const sub of opt.subRolls) {
    if (!relevantBudgets.has(sub.budgetId)) {
      continue;
    }
    const sv = evalBudget(sub.budgetId, visiting);
    if (sv === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    val += sub.count * sv;
  }
  return val;
};

const computeBudgetDualValues = (
  relevantBudgets: ReadonlyMap<string, ConeBudgetRef>,
  weights: ReadonlyMap<string, number>,
): Map<string, number> => {
  const memo = new Map<string, number>();
  const evalBudget = (bId: string, visiting: Set<string>): number => {
    const cached = memo.get(bId);
    if (cached !== undefined) {
      return cached;
    }
    if (visiting.has(bId)) {
      return Number.POSITIVE_INFINITY;
    }
    const ref = relevantBudgets.get(bId);
    if (!ref) {
      memo.set(bId, 0);
      return 0;
    }
    visiting.add(bId);
    let best = 0;
    for (const opt of ref.options) {
      const val = evalBudgetOptionDual({ opt, weights, relevantBudgets, evalBudget, visiting });
      if (val > best) {
        best = val;
      }
    }
    visiting.delete(bId);
    memo.set(bId, best);
    return best;
  };
  const positive = new Map<string, number>();
  for (const bId of relevantBudgets.keys()) {
    const val = evalBudget(bId, new Set());
    if (val > 0) {
      positive.set(bId, val);
    }
  }
  return positive;
};

const furnVariantKey = (furnId: string, dest: boolean, isRemovable: boolean): string => {
  const keys = getFurnStockKeys(furnId);
  if (!dest) {
    return keys.ess;
  }
  return isRemovable ? keys.rem : keys.fix;
};

const evalHousingSlotDual = (
  index: StaticReachabilityIndex,
  furnId: string,
  count: number,
  weights: ReadonlyMap<string, number>,
): number => {
  const bp = index.partBlueprintByFurniture.get(furnId);
  if (!bp) {
    return 0;
  }
  let val = 0;
  for (const slot of bp.slots) {
    const w = weights.get(`${SLOT_PFX}${furnId}:${slot.id}`);
    if (w) {
      val += w * count;
    }
  }
  const amongLen = bp.failure?.among.length ?? 0;
  if (amongLen >= 2) {
    const wf = weights.get(`${HOUSING_FAIL_PFX}${furnId}`);
    if (wf) {
      val += wf * count;
    }
    const wi = weights.get(`${HOUSING_INTACT_PFX}${furnId}`);
    if (wi) {
      val += wi * (amongLen - 1) * count;
    }
  }
  return val;
};

const evalVariantFurnitureListDual = (params: {
  readonly env: InternalEnv;
  readonly list: readonly { readonly furniture: string; readonly count: number }[];
  readonly isRemovable: boolean;
  readonly weights: ReadonlyMap<string, number>;
  readonly hasFurnWeight: boolean;
  readonly hasSlotWeight: boolean;
}): number => {
  const { env, list, isRemovable, weights, hasFurnWeight, hasSlotWeight } = params;
  if (list.length === 0 || !(hasFurnWeight || hasSlotWeight)) {
    return 0;
  }
  const { world, cone, index } = env;
  let val = 0;
  for (const f of list) {
    const dest = (world.destructibleFurnitureCounts.get(f.furniture) ?? 0) > 0;
    if (hasFurnWeight) {
      const w = weights.get(furnVariantKey(f.furniture, dest, isRemovable));
      if (w) {
        val += w * f.count;
      }
    }
    if (hasSlotWeight && dest && cone.housingFurniture.has(f.furniture)) {
      val += evalHousingSlotDual(index, f.furniture, f.count, weights);
    }
  }
  return val;
};

const evalVariantRollsAndChildrenDual = (params: {
  readonly v: PlacementVariantDelta;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly budgetVals: ReadonlyMap<string, number>;
  readonly evalGroup: (gId: string) => number;
}): number => {
  const { v, relevantBudgets, budgetVals, evalGroup } = params;
  let val = 0;
  for (const r of v.lootRolls) {
    if (!relevantBudgets.has(r.budgetId)) {
      continue;
    }
    const bv = budgetVals.get(r.budgetId) ?? 0;
    if (bv === Number.POSITIVE_INFINITY || r.rolls === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    val += r.rolls * bv;
  }
  for (const c of v.childGroups) {
    const cv = evalGroup(c);
    if (cv === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    val += cv;
  }
  return val;
};

interface DualWeightPresence {
  readonly hasFurnWeight: boolean;
  readonly hasSlotWeight: boolean;
  readonly hasBoardWeight: boolean;
  readonly hasLockWeight: boolean;
  readonly hasVehicleWeight: boolean;
}

const isFurnDualKey = (k: string): boolean =>
  k.startsWith(FURN_REM_PFX) || k.startsWith(FURN_FIX_PFX) || k.startsWith(FURN_ESS_PFX);

const isSlotDualKey = (k: string): boolean =>
  k.startsWith(SLOT_PFX) || k.startsWith(HOUSING_FAIL_PFX) || k.startsWith(HOUSING_INTACT_PFX);

const summarizeDualWeightPresence = (weights: ReadonlyMap<string, number>): DualWeightPresence => {
  let hasFurnWeight = false;
  let hasSlotWeight = false;
  let hasBoardWeight = false;
  let hasLockWeight = false;
  let hasVehicleWeight = false;
  for (const [k, w] of weights) {
    if (w <= 0) {
      continue;
    }
    if (isFurnDualKey(k)) {
      hasFurnWeight = true;
    } else if (isSlotDualKey(k)) {
      hasSlotWeight = true;
    } else if (k.startsWith(BOARD_PFX)) {
      hasBoardWeight = true;
    } else if (
      k.startsWith(LOCK_PFX) ||
      k.startsWith(LOCKFURN_PFX) ||
      k.startsWith(LOCKKEYED_PFX) ||
      k.startsWith(UKDOOR_PFX)
    ) {
      hasLockWeight = true;
    } else if (k.startsWith(VEH_PFX) || k.startsWith(VEH_OUTCOME_PFX)) {
      hasVehicleWeight = true;
    }
  }
  return { hasFurnWeight, hasSlotWeight, hasBoardWeight, hasLockWeight, hasVehicleWeight };
};

const evalVariantVehiclesDual = (
  env: InternalEnv,
  vehicles: PlacementVariantDelta['vehicles'],
  weights: ReadonlyMap<string, number>,
): number => {
  let val = 0;
  for (const ve of vehicles) {
    const vIdx = env.world.vehicleIdxBySpecKey.get(ve.specKey);
    if (vIdx === undefined) {
      continue;
    }
    val += (weights.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0) * ve.count;
    for (const fit of cachedVehicleFittingPlan(env.index, env.world.vehicles[vIdx]!)) {
      if (fit.removable) {
        val += (weights.get(`${VEH_PFX}${vIdx}:${fit.id}`) ?? 0) * ve.count;
      }
    }
  }
  return val;
};

const evalVariantLocksDual = (v: PlacementVariantDelta, weights: ReadonlyMap<string, number>): number => {
  let val = 0;
  for (const lockId of v.doorLocks) {
    val += weights.get(`${LOCK_PFX}${lockId}`) ?? 0;
  }
  for (const furnId of v.lockedDoorFurniture) {
    val += weights.get(`${LOCKFURN_PFX}${furnId}`) ?? 0;
  }
  for (const lkDoor of v.lockedKeyedDoors ?? []) {
    val += weights.get(`${LOCKKEYED_PFX}${lkDoor}`) ?? 0;
  }
  for (const ukDoor of v.unlockedKeyedDoors) {
    val += weights.get(`${UKDOOR_PFX}${ukDoor}`) ?? 0;
  }
  return val;
};

const evalPlacementVariantDual = (params: {
  readonly env: InternalEnv;
  readonly v: PlacementVariantDelta;
  readonly weights: ReadonlyMap<string, number>;
  readonly weightPresence: DualWeightPresence;
  readonly budgetVals: ReadonlyMap<string, number>;
  readonly evalGroup: (gId: string) => number;
}): number => {
  const { env, v, weights, weightPresence, budgetVals, evalGroup } = params;
  const baseVal = evalItemsLiquidsDonorsDual({
    items: v.items,
    liquids: v.liquids,
    brokenFilledVessels: v.brokenFilledVessels,
    embeddedDonors: v.embeddedDonors,
    weights,
  });
  if (baseVal === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  let val =
    baseVal +
    evalVariantFurnitureListDual({
      env,
      list: v.removableFurniture,
      isRemovable: true,
      weights,
      hasFurnWeight: weightPresence.hasFurnWeight,
      hasSlotWeight: weightPresence.hasSlotWeight,
    }) +
    evalVariantFurnitureListDual({
      env,
      list: v.fixedFurniture,
      isRemovable: false,
      weights,
      hasFurnWeight: weightPresence.hasFurnWeight,
      hasSlotWeight: weightPresence.hasSlotWeight,
    });
  if (weightPresence.hasBoardWeight) {
    for (const b of v.boardings) {
      val += (weights.get(`${BOARD_PFX}${b.boarding}`) ?? 0) * b.count;
    }
  }
  if (weightPresence.hasLockWeight) {
    val += evalVariantLocksDual(v, weights);
  }
  if (weightPresence.hasVehicleWeight) {
    val += evalVariantVehiclesDual(env, v.vehicles, weights);
  }
  const extra = evalVariantRollsAndChildrenDual({
    v,
    relevantBudgets: env.relevantBudgets,
    budgetVals,
    evalGroup,
  });
  return extra === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : val + extra;
};

const computeGroupDualValues = (
  env: InternalEnv,
  weights: ReadonlyMap<string, number>,
  budgetVals: ReadonlyMap<string, number>,
): Map<string, { readonly variantIdx: number; readonly val: number }[]> => {
  const weightPresence = summarizeDualWeightPresence(weights);
  const groupVariantVals = new Map<string, { readonly variantIdx: number; readonly val: number }[]>();
  const groupMaxVals = new Map<string, number>();
  const evalGroup = (gId: string): number => {
    const cached = groupMaxVals.get(gId);
    if (cached !== undefined) {
      return cached;
    }
    const ref = env.relevantGroups.get(gId);
    if (!ref) {
      groupMaxVals.set(gId, 0);
      return 0;
    }
    const entries = ref.variants.map((pv) => ({
      variantIdx: pv.variantIdx,
      val: evalPlacementVariantDual({ env, v: pv.variant, weights, weightPresence, budgetVals, evalGroup }),
      cap: pv.cap,
    }));
    entries.sort((a, b) => b.val - a.val);
    const positive: { readonly variantIdx: number; readonly val: number }[] = [];
    for (const { variantIdx, val } of entries) {
      if (val <= 0) {
        break;
      }
      positive.push({ variantIdx, val });
    }
    if (positive.length > 0) {
      groupVariantVals.set(gId, positive);
    }
    const total = boundedTopDualSum(entries, ref.group.initialCount ?? 1);
    groupMaxVals.set(gId, total);
    return total;
  };
  for (const gId of env.relevantGroups.keys()) {
    evalGroup(gId);
  }
  return groupVariantVals;
};

const sumWeightedMapIntersection = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number => {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let total = 0;
  for (const [k, v1] of small) {
    if (v1 <= 0) {
      continue;
    }
    const v2 = large.get(k) ?? 0;
    if (v2 <= 0) {
      continue;
    }
    if (v1 === Number.POSITIVE_INFINITY || v2 === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += v1 * v2;
  }
  return total;
};

const evalPreparedDualStockAndDonors = (s: SearchState, weights: ReadonlyMap<string, number>): number => {
  let total = sumWeightedMapIntersection(s.stock, weights);
  if (total === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  for (const d of s.embeddedDonors) {
    const dv = donorDualValue(d, d.remainingCount, weights);
    if (dv === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += dv;
  }
  for (const bfv of s.brokenFilledVessels) {
    const lw = weights.get(`${LIQ_PFX}${bfv.liquid}`) ?? 0;
    if (lw > 0 && bfv.remainingCount > 0 && bfv.volumeMicrolitres > 0) {
      if (bfv.remainingCount === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
      total += lw * bfv.volumeMicrolitres * bfv.remainingCount;
    }
  }
  return total;
};

const evalPreparedDualRolls = (s: SearchState, budgetVals: ReadonlyMap<string, number>): number =>
  sumWeightedMapIntersection(s.rolls, budgetVals);

const evalSinglePreparedDualGroup = (
  s: SearchState,
  group: PlacementChoiceGroup,
  vVals: readonly { readonly variantIdx: number; readonly val: number }[],
  draws: number,
): number => {
  if (draws <= 0 || vVals.length === 0) {
    return 0;
  }
  if (!group.variantCaps) {
    const top = vVals[0]!.val;
    return top === Number.POSITIVE_INFINITY || draws === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : top * draws;
  }
  let rem = draws;
  let total = 0;
  for (const { variantIdx, val } of vVals) {
    if (rem <= 0) {
      break;
    }
    const cap = remainingVariantCap(s, group, variantIdx);
    const take = Math.min(rem, cap);
    if (take <= 0) {
      continue;
    }
    if (val === Number.POSITIVE_INFINITY || take === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += val * take;
    rem -= take;
  }
  return total;
};

const evalPreparedDualGroupsByVals = (
  s: SearchState,
  groupVariantVals: ReadonlyMap<string, readonly { readonly variantIdx: number; readonly val: number }[]>,
  relevantGroups: ReadonlyMap<string, ConeGroupRef>,
): number => {
  let total = 0;
  for (const [gId, vVals] of groupVariantVals) {
    const rem = vVals.length > 0 ? (s.pendingGroupCounts.get(gId) ?? 0) : 0;
    const ref = rem > 0 ? relevantGroups.get(gId) : undefined;
    if (!ref) {
      continue;
    }
    const gv = evalSinglePreparedDualGroup(s, ref.group, vVals, rem);
    if (gv === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += gv;
  }
  return total;
};

const evalPreparedDualGroupsByPending = (
  s: SearchState,
  groupVariantVals: ReadonlyMap<string, readonly { readonly variantIdx: number; readonly val: number }[]>,
  relevantGroups: ReadonlyMap<string, ConeGroupRef>,
): number => {
  let total = 0;
  for (const [gId, rem] of s.pendingGroupCounts) {
    const ref = rem > 0 ? relevantGroups.get(gId) : undefined;
    const vVals = ref ? groupVariantVals.get(gId) : undefined;
    if (!(ref && vVals && vVals.length > 0)) {
      continue;
    }
    const gv = evalSinglePreparedDualGroup(s, ref.group, vVals, rem);
    if (gv === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += gv;
  }
  return total;
};

const evalPreparedDualGroups = (
  s: SearchState,
  groupVariantVals: ReadonlyMap<string, readonly { readonly variantIdx: number; readonly val: number }[]>,
  relevantGroups: ReadonlyMap<string, ConeGroupRef>,
): number => {
  if (groupVariantVals.size === 0 || s.pendingGroupCounts.size === 0) {
    return 0;
  }
  return groupVariantVals.size < s.pendingGroupCounts.size
    ? evalPreparedDualGroupsByVals(s, groupVariantVals, relevantGroups)
    : evalPreparedDualGroupsByPending(s, groupVariantVals, relevantGroups);
};

const evalPreparedDualRollsAndGroups = (
  s: SearchState,
  p: PreparedDual,
  relevantGroups: ReadonlyMap<string, ConeGroupRef>,
): number => {
  const rolls = evalPreparedDualRolls(s, p.budgetVals);
  if (rolls === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  const groups = evalPreparedDualGroups(s, p.groupVariantVals, relevantGroups);
  return groups === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : rolls + groups;
};

const evalPreparedDualBound = (
  s: SearchState,
  p: PreparedDual,
  relevantGroups: ReadonlyMap<string, ConeGroupRef>,
): number => {
  const base = evalPreparedDualStockAndDonors(s, p.weights);
  if (base === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  const rest = evalPreparedDualRollsAndGroups(s, p, relevantGroups);
  return rest === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : base + rest;
};

interface DualEvaluator {
  readonly upperBound: (s: SearchState) => number;
  readonly prepared: readonly PreparedDual[];
}

const createDualEvaluator = (env: InternalEnv, targetWeights: ReadonlyMap<string, number>): DualEvaluator => {
  const { cone, relevantBudgets, relevantGroups } = env;
  const preferred = collectPreferredDualInputKeys(cone, targetWeights);
  const duals: VerifiedDual[] = [];
  for (let i = 0; i < preferred.length; i += 1) {
    const d = buildCandidateDual({
      world: env.world,
      cone,
      targetWeights,
      preferredInputKey: preferred[i],
      slotPick: i,
    });
    if (d) {
      duals.push(d);
    }
  }
  const prepared: PreparedDual[] = duals.map(({ weights }) => {
    const budgetVals = computeBudgetDualValues(relevantBudgets, weights);
    const groupVariantVals = computeGroupDualValues(env, weights, budgetVals);
    return { weights, budgetVals, groupVariantVals };
  });

  return {
    prepared,
    upperBound: (s: SearchState): number => {
      let best = Number.POSITIVE_INFINITY;
      for (const p of prepared) {
        const total = evalPreparedDualBound(s, p, relevantGroups);
        if (total < best) {
          best = total;
        }
      }
      return best;
    },
  };
};

// ---- Scoring, target checks, greedy witness, and bounded DFS ----

const computeScore = (env: InternalEnv, s: SearchState, targetWeights: ReadonlyMap<string, number>): number => {
  let total = 0;
  for (const [key, weight] of targetWeights) {
    const qty =
      env.transferableLiquidsOnly && key.startsWith(LIQ_PFX)
        ? transferableLiquidInState(env, s, key.slice(LIQ_PFX.length))
        : (s.stock.get(key) ?? 0);
    if (qty <= 0) {
      continue;
    }
    if (qty === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total = addBounded(total, qty * weight, MAX_LIQUID_MICROLITRES);
  }
  return total;
};

const hasRequiredToolAfterParts = (params: {
  readonly s: SearchState;
  readonly partNeeds: ReadonlyMap<string, number> | undefined;
  readonly partReqs: ReadonlyMap<string, readonly number[]> | undefined;
  readonly requiredToolItem: string | undefined;
  readonly allowBroken?: boolean | undefined;
}): boolean => {
  const { s, partNeeds, partReqs, requiredToolItem, allowBroken = false } = params;
  if (requiredToolItem === undefined) {
    return true;
  }
  if (allowBroken) {
    const have = s.stock.get(`${ITEM_PFX}${requiredToolItem}`) ?? 0;
    return have === Number.POSITIVE_INFINITY || have - (partNeeds?.get(requiredToolItem) ?? 0) >= 1;
  }
  return usableStateToolCopiesAfterParts({ s, itemId: requiredToolItem, partNeeds, partReqs }) >= 1;
};

const hasRequiredToolFuelInState = (env: InternalEnv, s: SearchState): boolean => {
  const fuel = env.requiredToolFuel ?? 0;
  if (fuel <= 0 || env.requiredToolItem === undefined) {
    return true;
  }
  const accepts = env.index.registry.items.get(env.requiredToolItem)?.consumableSlot?.accepts;
  if (!accepts || accepts.length === 0) {
    return false;
  }
  return accepts.some((cId) => cellCoversToolDrainInState(env, s, cId, fuel));
};

const effectiveExcludedServiceFurniture = (env: InternalEnv, s: SearchState): string | undefined => {
  const excl = env.excludeFurnitureFromServiceQualities;
  return excl !== undefined && furnCount(s.stock, excl) < 2 ? excl : undefined;
};

const satisfiesBundleServiceAndCablesWithParts = (
  env: InternalEnv,
  s: SearchState,
  partNeeds: ReadonlyMap<string, number> | undefined,
  partReqsOverride?: ReadonlyMap<string, readonly number[]> | undefined,
): boolean => {
  const partReqs = partReqsOverride ?? env.requiredServicePartReqs;
  const serviceQualities = env.requiredServiceQualities;
  const cablesNeed = env.cablesNeeded ?? 0;
  const allowBroken = env.allowBrokenRequiredTool === true;
  if (
    !(
      hasRequiredToolAfterParts({
        s,
        partNeeds,
        partReqs,
        requiredToolItem: env.requiredToolItem,
        allowBroken,
      }) && hasRequiredToolFuelInState(env, s)
    )
  ) {
    return false;
  }
  const excludeFurniture = effectiveExcludedServiceFurniture(env, s);
  if ((partNeeds && partNeeds.size > 0) || (partReqs && partReqs.size > 0)) {
    return stateHasServiceNeeds({
      env,
      s,
      partNeeds: partNeeds ?? new Map(),
      partReqs,
      qualities: serviceQualities ?? {},
      cablesNeeded: cablesNeed,
      excludeFurniture,
      allowBrokenTools: allowBroken,
    });
  }
  if (
    serviceQualities &&
    Object.keys(serviceQualities).length > 0 &&
    !stockMeetsServiceQualitiesAfterParts({
      env,
      s,
      partNeeds: new Map(),
      qualities: serviceQualities,
      excludeFurniture,
      allowBrokenTools: allowBroken,
    })
  ) {
    return false;
  }
  return cablesNeed <= 0 || totalCablesInStock(env.index, s.stock) >= cablesNeed;
};

const satisfiesBundleServiceAndCables = (env: InternalEnv, s: SearchState): boolean =>
  satisfiesBundleServiceAndCablesWithParts(env, s, env.requiredServiceParts);

const collectVehicleTransitivePeelSet = (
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

const fittingSurvivesPeelSet = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vIdx: number;
  readonly planById: ReadonlyMap<string, VehicleFittingPlan>;
  readonly peelSet: ReadonlySet<string>;
  readonly fit: VehicleFittingPlan;
}): boolean => {
  const { env, s, vIdx, planById, peelSet, fit } = params;
  if (peelSet.has(fit.id)) {
    return false;
  }
  const total = s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0;
  const vKey = `${VEH_PFX}${vIdx}:${fit.id}`;
  const rem = fit.removable && env.cone.coneVehicleKeys.has(vKey) ? (s.stock.get(vKey) ?? 0) : total;
  if (rem < 1) {
    return false;
  }
  const blockersOfFit = collectVehicleTransitivePeelSet(planById, fit.blockedBy);
  for (const pId of peelSet) {
    if (!blockersOfFit.has(pId)) {
      continue;
    }
    const pFit = planById.get(pId);
    const pKey = `${VEH_PFX}${vIdx}:${pId}`;
    const pRem = pFit?.removable && env.cone.coneVehicleKeys.has(pKey) ? (s.stock.get(pKey) ?? 0) : total;
    if (rem <= pRem) {
      return false;
    }
  }
  return true;
};

const vehicleOutcomeSurvivesPeels = (env: InternalEnv, s: SearchState, vIdx: number): boolean => {
  const veh = env.world.vehicles[vIdx];
  if (!veh) {
    return false;
  }
  const plan = cachedVehicleFittingPlan(env.index, veh);
  const planById = new Map(plan.map((f) => [f.id, f]));
  const pfx = `${VEH_PEEL_PFX}${vIdx}:`;
  const targetPeels = env.requiredTargetVehiclePeels ?? env.requiredVehiclePeels;
  const reqFitIds = [...(targetPeels?.keys() ?? [])].filter((k) => k.startsWith(pfx)).map((k) => k.slice(pfx.length));
  const peelSet = collectVehicleTransitivePeelSet(planById, reqFitIds);
  const vPfx = `${VEH_PFX}${vIdx}:`;
  const reqSurviving = (env.requiredSurvivingVehicleFittings ?? [])
    .filter((k) => k.startsWith(vPfx))
    .map((k) => k.slice(vPfx.length));
  if (reqSurviving.length > 0) {
    return reqSurviving.every((fitId) => {
      const fit = planById.get(fitId);
      return fit !== undefined && fittingSurvivesPeelSet({ env, s, vIdx, planById, peelSet, fit });
    });
  }
  return plan.some((fit) => fittingSurvivesPeelSet({ env, s, vIdx, planById, peelSet, fit }));
};

const vehicleOutcomeRequiresSurvival = (env: InternalEnv, vIdx: number): boolean => {
  if (env.requiredSurvivingVehicleOutcomes?.includes(vIdx)) {
    return true;
  }
  const vPfx = `${VEH_PFX}${vIdx}:`;
  return (env.requiredSurvivingVehicleFittings ?? []).some((k) => k.startsWith(vPfx));
};

const hasAccessibleReceivableVehicleTankInState = (
  env: InternalEnv,
  s: SearchState,
  target: { readonly vIdx: number; readonly fitId: string; readonly liquid: string },
): boolean => {
  const { vIdx, fitId, liquid } = target;
  const vCount = s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0;
  if (vCount <= 0) {
    return false;
  }
  const veh = env.world.vehicles[vIdx];
  if (!veh) {
    return false;
  }
  const plan = cachedVehicleFittingPlan(env.index, veh);
  const fit = plan.find((f) => f.id === fitId);
  if (!fit) {
    return false;
  }
  const mounted = mountedTankAccessibleCountInState({ env, s, vIdx, vCount, plan, fit });
  if (mounted <= 0) {
    return false;
  }
  const tankKey = `${vIdx}:${fitId}`;
  let otherLiquidCopies = 0;
  for (const e of s.vehicleTankOverflow) {
    if (e.tankKey === tankKey && e.liquid !== liquid && e.remainingCount > 0 && e.volumeMicrolitres > EPSILON) {
      otherLiquidCopies = addBounded(otherLiquidCopies, e.remainingCount);
    }
  }
  return remainingEmptyTankCopies(mounted, otherLiquidCopies) >= 1;
};

const satisfiesRequiredVehicleOutcomeSurvival = (
  env: InternalEnv,
  s: SearchState,
  outcomes: ReadonlyMap<number, number> | undefined,
): boolean => {
  for (const vIdx of outcomes?.keys() ?? []) {
    if (vehicleOutcomeRequiresSurvival(env, vIdx) && !vehicleOutcomeSurvivesPeels(env, s, vIdx)) {
      return false;
    }
  }
  return true;
};

const satisfiesBundleVehicles = (env: InternalEnv, s: SearchState): boolean => {
  const outcomes = env.requiredVehicleOutcomes;
  for (const [vIdx, need] of outcomes ?? []) {
    if ((s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0) < need) {
      return false;
    }
  }
  for (const [vpKey, need] of env.requiredVehiclePeels ?? []) {
    if ((s.stock.get(vpKey) ?? 0) < need) {
      return false;
    }
  }
  if (!satisfiesRequiredVehicleOutcomeSurvival(env, s, outcomes)) {
    return false;
  }
  return (
    env.requiredReceivableVehicleTank === undefined ||
    hasAccessibleReceivableVehicleTankInState(env, s, env.requiredReceivableVehicleTank)
  );
};

const mapCountsSatisfied = (
  needs: ReadonlyMap<string, number> | undefined,
  actual: (id: string) => number,
): boolean => {
  for (const [id, need] of needs ?? []) {
    if (actual(id) < need) {
      return false;
    }
  }
  return true;
};

const satisfiesBundleFurniture = (env: InternalEnv, s: SearchState): boolean =>
  mapCountsSatisfied(env.requiredEntities, (entId) =>
    Math.min(s.stock.get(`${PROD_FURN_PFX}${entId}`) ?? 0, furnCount(s.stock, entId)),
  ) &&
  mapCountsSatisfied(env.requiredSurvivingFurniture, (furnId) =>
    survivingPowerFurnCount(env.index, env.cone, s.stock, furnId),
  ) &&
  mapCountsSatisfied(env.requiredPresentFurniture, (furnId) => furnCount(s.stock, furnId)) &&
  mapCountsSatisfied(env.requiredRemovableFurniture, (furnId) => s.stock.get(`${FURN_REM_PFX}${furnId}`) ?? 0);

const satisfiesBundleCutTool = (env: InternalEnv, s: SearchState): boolean => {
  const cut = env.requiredCutTool;
  if (!cut) {
    return true;
  }
  if ((s.stock.get(`${ITEM_PFX}${cut.itemId}`) ?? 0) < 1) {
    return false;
  }
  if (!cut.cuttableBlocks.some((b) => (s.stock.get(`${BLOCK_PFX}${b}`) ?? 0) >= 1)) {
    return false;
  }
  if (cut.strikeFuel <= 0) {
    return true;
  }
  const accepts = env.index.registry.items.get(cut.itemId)?.consumableSlot?.accepts ?? [];
  return accepts.some((cId) => cellCoversToolDrainInState(env, s, cId, cut.strikeFuel));
};

const stockHasAllUnitPrefixed = (
  stock: ReadonlyMap<string, number>,
  prefix: string,
  ids: readonly string[] | undefined,
): boolean => (ids ?? []).every((id) => (stock.get(`${prefix}${id}`) ?? 0) >= 1);

const satisfiesBundleLiquidRequirements = (env: InternalEnv, s: SearchState): boolean => {
  for (const liq of env.requiredLiquids ?? []) {
    if ((s.stock.get(`${LIQ_PFX}${liq}`) ?? 0) <= EPSILON) {
      return false;
    }
  }
  for (const liq of env.neededTransferableLiquids ?? []) {
    if (transferableLiquidInState(env, s, liq) <= EPSILON) {
      return false;
    }
  }
  if (
    env.requiredRepairedBrokenVessel !== undefined &&
    !s.repairedBrokenFilled.has(
      `${env.requiredRepairedBrokenVessel.itemId}\0${env.requiredRepairedBrokenVessel.liquid}`,
    )
  ) {
    return false;
  }
  return !(
    env.requiredEmbeddedLiquidRecovery !== undefined &&
    !s.recoveredEmbeddedLiquids.has(
      `${env.requiredEmbeddedLiquidRecovery.itemId}\0${env.requiredEmbeddedLiquidRecovery.liquid}`,
    )
  );
};

const hasSurvivingDoorForLock = (env: InternalEnv, s: SearchState, lockId: string): boolean => {
  const furnIds = env.world.placedDoorLockFurniture.get(lockId);
  if (!furnIds || furnIds.size === 0) {
    return (s.stock.get(`${LOCK_PFX}${lockId}`) ?? 0) >= 1;
  }
  for (const fId of furnIds) {
    if (furnCount(s.stock, fId) < 1) {
      continue;
    }
    const keyed = `${fId}\0${lockId}`;
    if ((s.stock.get(`${LOCKKEYED_PFX}${keyed}`) ?? 0) >= 1 || (s.stock.get(`${UKDOOR_PFX}${keyed}`) ?? 0) >= 1) {
      return true;
    }
  }
  return false;
};

const satisfiesUnlockedKeyedDoorRequirements = (
  s: SearchState,
  requiredUnlockedKeyedDoors: readonly string[] | undefined,
): boolean => {
  for (const ukDoor of requiredUnlockedKeyedDoors ?? []) {
    if ((s.stock.get(`${UKDOOR_PFX}${ukDoor}`) ?? 0) < 1) {
      return false;
    }
    const sep = ukDoor.indexOf('\0');
    if (sep > 0 && furnCount(s.stock, ukDoor.slice(0, sep)) < 1) {
      return false;
    }
  }
  return true;
};

const satisfiesBundleDoorFurnitureRequirements = (env: InternalEnv, s: SearchState): boolean => {
  for (const lockId of env.requiredDoorLocks ?? []) {
    if (!hasSurvivingDoorForLock(env, s, lockId)) {
      return false;
    }
  }
  for (const fId of env.requiredLockedDoorFurniture ?? []) {
    if ((s.stock.get(`${LOCKFURN_PFX}${fId}`) ?? 0) < 1 || furnCount(s.stock, fId) < 1) {
      return false;
    }
  }
  return satisfiesUnlockedKeyedDoorRequirements(s, env.requiredUnlockedKeyedDoors);
};

const satisfiesBundleIgniterCycles = (env: InternalEnv, s: SearchState): boolean => {
  const req = env.requiredIgniterCycles;
  if (!req || req.cycles <= 0) {
    return true;
  }
  const avail =
    req.itemId === undefined
      ? availableStateIgniterCycles(env.index, s, req.excludeOneOfItem)
      : availableStateIgniterCyclesForItem(env.index, s, req.itemId, req.excludeOneOfItem);
  return avail >= req.cycles;
};

const satisfiesBundleWorldAndLiquids = (env: InternalEnv, s: SearchState): boolean =>
  satisfiesBundleLiquidRequirements(env, s) &&
  satisfiesBundleDoorFurnitureRequirements(env, s) &&
  stockHasAllUnitPrefixed(s.stock, ACTOR_PFX, env.requiredActorTypes) &&
  stockHasAllUnitPrefixed(s.stock, BOARD_PFX, env.requiredBoardings) &&
  satisfiesBundleCutTool(env, s) &&
  satisfiesBundleIgniterCycles(env, s);

const satisfiesBundleCoreRequirements = (env: InternalEnv, s: SearchState): boolean =>
  satisfiesBundleFurniture(env, s) &&
  satisfiesBundleVehicles(env, s) &&
  satisfiesBundleServiceAndCables(env, s) &&
  satisfiesBundleWorldAndLiquids(env, s);

const satisfiesBundleEmptyVessels = (env: InternalEnv, s: SearchState): boolean => {
  const reqVessels = env.requiredEmptyVessels;
  if (!reqVessels || reqVessels.size === 0) {
    return true;
  }
  const inputs: ResourceAmount[] = [...reqVessels.entries()].map(([itemId, amount]) => ({
    key: `${ITEM_PFX}${itemId}`,
    amount,
  }));
  const remainingPartNeeds = new Map<string, number>();
  for (const [partId, need] of env.requiredServiceParts ?? []) {
    const rem = need - (reqVessels.get(partId) ?? 0);
    if (rem > 0) {
      remainingPartNeeds.set(partId, rem);
    }
  }
  const remainingPartReqs = new Map<string, readonly number[]>();
  for (const [partId, mins] of env.requiredServicePartReqs ?? []) {
    const spent = reqVessels.get(partId) ?? 0;
    if (spent <= 0) {
      remainingPartReqs.set(partId, mins);
    } else if (mins.length > spent) {
      const sorted = [...mins].sort((a, b) => a - b);
      remainingPartReqs.set(partId, sorted.slice(spent));
    }
  }
  const spentStates = spendInputsBranches({ env, baseState: s, inputs });
  return spentStates.some(
    (post) =>
      satisfiesBundleFurniture(env, post) &&
      satisfiesBundleVehicles(env, post) &&
      satisfiesBundleServiceAndCablesWithParts(env, post, remainingPartNeeds, remainingPartReqs) &&
      satisfiesBundleWorldAndLiquids(env, post),
  );
};

const satisfiesBundle = (env: InternalEnv, s: SearchState): boolean => {
  for (const tag of env.lockedChoices) {
    if (getChoiceCount(s, tag.group, tag.variant) < (tag.minCount ?? 1)) {
      return false;
    }
  }
  if (
    env.requiredServiceStagesCount !== undefined &&
    env.requiredServiceStagesCount > 0 &&
    (s.stock.get(`${STAGE_PFX}${env.requiredServiceStagesCount - 1}`) ?? 0) < 1
  ) {
    return false;
  }
  if (!satisfiesBundleCoreRequirements(env, s)) {
    return false;
  }
  return satisfiesBundleEmptyVessels(env, s);
};

const cloneWithChoiceGroupTake = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly gId: string;
  readonly rem: number;
  readonly pv: ProjectedVariant;
  readonly take: number;
}): SearchState | undefined => {
  const { env, s, gId, rem, pv, take } = params;
  const next = cloneSearchState(s);
  if (rem - take <= 0) {
    next.pendingGroupCounts.delete(gId);
  } else {
    next.pendingGroupCounts.set(gId, rem - take);
  }
  return applyVariantPick({ env, s: next, groupId: gId, variantIdx: pv.variantIdx, variant: pv.variant, count: take })
    ? next
    : undefined;
};

const expandChoiceGroupStep = (env: InternalEnv, s: SearchState, gId: string): SearchState[] => {
  const ref = env.relevantGroups.get(gId);
  const rem = s.pendingGroupCounts.get(gId) ?? 0;
  if (!ref || rem < 1) {
    return [];
  }
  const out: SearchState[] = [];
  for (const pv of ref.variants) {
    const cap = remainingVariantCap(s, ref.group, pv.variantIdx);
    if (cap < 1) {
      continue;
    }
    const maxTake = Math.min(rem, cap);
    if (maxTake >= 2) {
      const batch = cloneWithChoiceGroupTake({ env, s, gId, rem, pv, take: maxTake });
      if (batch) {
        out.push(batch);
      }
    }
    const single = cloneWithChoiceGroupTake({ env, s, gId, rem, pv, take: 1 });
    if (single) {
      out.push(single);
    }
  }
  return out;
};

const cloneWithBudgetRollTake = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly bId: string;
  readonly rolls: number;
  readonly opt: LootRollOption;
  readonly take: number;
}): SearchState => {
  const { env, s, bId, rolls, opt, take } = params;
  const next = cloneSearchState(s);
  if (rolls - take <= 0) {
    next.rolls.delete(bId);
  } else {
    next.rolls.set(bId, rolls - take);
  }
  applyLootOption(env, next, opt, take);
  return next;
};

const expandBudgetRollStep = (env: InternalEnv, s: SearchState, bId: string): SearchState[] => {
  const ref = env.relevantBudgets.get(bId);
  const rolls = s.rolls.get(bId) ?? 0;
  if (!ref || rolls < 1) {
    return [];
  }
  const out: SearchState[] = [];
  for (const opt of ref.options) {
    if (rolls >= 2) {
      out.push(cloneWithBudgetRollTake({ env, s, bId, rolls, opt, take: rolls }));
    }
    out.push(cloneWithBudgetRollTake({ env, s, bId, rolls, opt, take: 1 }));
  }
  return out;
};

const pickFirstActiveKey = (
  map: ReadonlyMap<string, number>,
  allowed: ReadonlyMap<string, unknown>,
): string | undefined => {
  for (const [k, v] of map) {
    if (v > 0 && allowed.has(k)) {
      return k;
    }
  }
  return undefined;
};

// ---- Shared locked choice-group helpers ----

const propagateLockedAncestorGroups = (
  parentOf: ReadonlyMap<string, { readonly groupId: string; readonly variantIdx: number }>,
  lockedByGroup: Map<string, Map<number, number>>,
  trackedGroups: Set<string>,
): void => {
  const queue = [...lockedByGroup.keys()];
  while (queue.length > 0) {
    const gId = queue.pop()!;
    const par = parentOf.get(gId);
    if (!par) {
      continue;
    }
    trackedGroups.add(par.groupId);
    let m = lockedByGroup.get(par.groupId);
    if (!m) {
      m = new Map();
      lockedByGroup.set(par.groupId, m);
    }
    if ((m.get(par.variantIdx) ?? 0) < 1) {
      m.set(par.variantIdx, 1);
      queue.push(par.groupId);
    }
  }
};

const buildLockedGroupMap = (
  world: WorldSources,
  lockedChoices: readonly ExclusiveTag[],
  trackedGroups: Set<string>,
): Map<string, Map<number, number>> => {
  const lockedByGroup = new Map<string, Map<number, number>>();
  for (const tag of lockedChoices) {
    trackedGroups.add(tag.group);
    let m = lockedByGroup.get(tag.group);
    if (!m) {
      m = new Map();
      lockedByGroup.set(tag.group, m);
    }
    m.set(tag.variant, Math.max(m.get(tag.variant) ?? 0, tag.minCount ?? 1));
  }
  propagateLockedAncestorGroups(getWorldExclusiveReverseIndex(world).childParentOf, lockedByGroup, trackedGroups);
  return lockedByGroup;
};

// ---- Shared deficit index and backward deficit propagation (used by MaxTarget, Bundle & RecipeWitness) ----

interface RecipeDeficit {
  readonly distByKey: Map<string, number>;
  readonly activeBudgets: Set<string>;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
  readonly needDamagedTarget: boolean;
  readonly budgetScoreMemo: Map<string, number>;
}

interface RecipeDeficitIndex {
  readonly opsByOutputKey: Map<string, ConstructiveOp[]>;
  readonly contestedOpsByOutputKey: Map<string, ConstructiveOp[]>;
  readonly budgetsByKey: Map<string, string[]>;
  readonly damagedItemBudgets: Map<string, string[]>;
  readonly budgetParents: Map<string, string[]>;
  readonly groupsByKey: Map<string, string[]>;
  readonly damagedItemGroups: Map<string, string[]>;
  readonly damagedFurnGroups: Map<string, string[]>;
  readonly groupsByBudget: Map<string, string[]>;
  readonly groupParents: Map<string, string[]>;
}

const pushMapList = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(value);
};

// Callers populate each map sequentially per unique budget/group id, so checking only the tail suffices in O(1).
const pushMapUnique = (map: Map<string, string[]>, key: string, value: string): void => {
  pushUniqueTail(map, key, value);
};

const indexRemoveBlockerOutputKeys = (params: {
  readonly op: ConstructiveOp;
  readonly blockerIdx: number;
  readonly world: WorldSources;
  readonly cone: ConeData;
  readonly outMap: Map<string, ConstructiveOp[]>;
}): void => {
  const { op, blockerIdx, world, cone, outMap } = params;
  pushMapList(outMap, `${BLK_PFX}${blockerIdx}`, op);
  for (const condIdx of cone.coneConditionalIndices) {
    const cond = world.conditionallyRemovableFurniture[condIdx];
    if (cond?.blockerIds.includes(blockerIdx)) {
      pushMapList(outMap, `${FURN_REM_PFX}${cond.furniture}`, op);
    }
  }
};

const indexSpecialOpOutputKeys = (
  op: ConstructiveOp,
  world: WorldSources,
  cone: ConeData,
  outMap: Map<string, ConstructiveOp[]>,
): void => {
  switch (op.kind.tag) {
    case 'vehiclePeel':
      pushMapList(outMap, `${VEH_PEEL_PFX}${op.kind.vIdx}:${op.kind.fitId}`, op);
      if (op.kind.fitLiquid !== undefined && cone.coneLiquids.has(op.kind.fitLiquid.liquid)) {
        pushMapList(outMap, `${LIQ_PFX}${op.kind.fitLiquid.liquid}`, op);
      }
      return;
    case 'itemRepair':
      pushMapList(outMap, `${REP_ITEM_PFX}${op.kind.itemId}`, op);
      for (const bfv of world.brokenFilledVessels.get(op.kind.itemId) ?? []) {
        if (cone.coneLiquids.has(bfv.liquid)) {
          pushMapList(outMap, `${LIQ_PFX}${bfv.liquid}`, op);
        }
      }
      return;
    case 'removeBlocker':
      indexRemoveBlockerOutputKeys({ op, blockerIdx: op.kind.blockerIdx, world, cone, outMap });
      return;
    case 'repairGenHousing':
      pushMapList(outMap, `${DRAIN_LIQ_PFX}${op.kind.liquid}`, op);
      return;
    default:
      return;
  }
};

const indexOpsByOutputKey = (
  ops: readonly ConstructiveOp[],
  world: WorldSources,
  cone: ConeData,
): Map<string, ConstructiveOp[]> => {
  const outMap = new Map<string, ConstructiveOp[]>();
  for (const op of ops) {
    for (const out of op.outputs) {
      pushMapList(outMap, out.key, op);
    }
    for (const inp of op.inputs) {
      if (inp.key.startsWith(LIQ_PFX) && inp.amount > EPSILON) {
        pushMapList(outMap, `${DRAIN_LIQ_PFX}${inp.key.slice(LIQ_PFX.length)}`, op);
      }
    }
    indexSpecialOpOutputKeys(op, world, cone, outMap);
  }
  return outMap;
};

const indexBrokenFilledVesselLiquidDeficit = (
  cone: ConeData,
  entries: readonly BrokenFilledVesselEntry[] | undefined,
  keyMap: Map<string, string[]>,
  targetId: string,
): void => {
  for (const bfv of entries ?? []) {
    if (bfv.count > 0 && bfv.volumeMicrolitres > 0 && cone.coneLiquids.has(bfv.liquid)) {
      pushMapUnique(keyMap, `${LIQ_PFX}${bfv.liquid}`, targetId);
    }
  }
};

const indexEmbeddedDonorLiquidDeficit = (
  cone: ConeData,
  donors: readonly { readonly donor: { readonly liquids: readonly { readonly liquid: string }[] } }[] | undefined,
  keyMap: Map<string, string[]>,
  targetId: string,
): void => {
  for (const emb of donors ?? []) {
    for (const l of emb.donor.liquids) {
      if (cone.coneLiquids.has(l.liquid)) {
        pushMapUnique(keyMap, `${LIQ_PFX}${l.liquid}`, targetId);
      }
    }
  }
};

const indexBudgetOptionStockDeficit = (
  cone: ConeData,
  bId: string,
  opt: LootRollOption,
  budgetsByKey: Map<string, string[]>,
): void => {
  for (const e of opt.items) {
    if (cone.coneItems.has(e.item)) {
      pushMapUnique(budgetsByKey, `${ITEM_PFX}${e.item}`, bId);
    }
  }
  for (const l of opt.liquids) {
    if (cone.coneLiquids.has(l.liquid)) {
      pushMapUnique(budgetsByKey, `${LIQ_PFX}${l.liquid}`, bId);
    }
  }
  for (const a of opt.actorTypes ?? []) {
    if (cone.coneActorDamageIds.has(a)) {
      pushMapUnique(budgetsByKey, `${ACTOR_PFX}${a}`, bId);
    }
  }
};

const indexBudgetOptionDeficit = (params: {
  readonly env: InternalEnv;
  readonly bId: string;
  readonly opt: LootRollOption;
  readonly budgetsByKey: Map<string, string[]>;
  readonly damagedItemBudgets: Map<string, string[]>;
  readonly budgetParents: Map<string, string[]>;
}): void => {
  const { env, bId, opt, budgetsByKey, damagedItemBudgets, budgetParents } = params;
  const { cone, relevantBudgets } = env;
  indexBudgetOptionStockDeficit(cone, bId, opt, budgetsByKey);
  for (const dmg of opt.damagedItems ?? []) {
    if (cone.coneDamagedItems.has(dmg.item)) {
      pushMapUnique(damagedItemBudgets, dmg.item, bId);
    }
  }
  indexEmbeddedDonorLiquidDeficit(cone, opt.embeddedDonors, budgetsByKey, bId);
  indexBrokenFilledVesselLiquidDeficit(cone, opt.brokenFilledVessels, budgetsByKey, bId);
  for (const sub of opt.subRolls) {
    if (relevantBudgets.has(sub.budgetId)) {
      pushMapUnique(budgetParents, sub.budgetId, bId);
    }
  }
};

const indexVariantFurnitureDeficit = (params: {
  readonly env: InternalEnv;
  readonly gId: string;
  readonly v: PlacementVariantDelta;
  readonly groupsByKey: Map<string, string[]>;
}): void => {
  const { env, gId, v, groupsByKey } = params;
  const { index, cone } = env;
  const indexHousing = (furnId: string) => {
    if (!cone.housingFurniture.has(furnId)) {
      return;
    }
    const bp = index.partBlueprintByFurniture.get(furnId);
    for (const sl of bp?.slots ?? []) {
      pushMapUnique(groupsByKey, `${SLOT_PFX}${furnId}:${sl.id}`, gId);
    }
    if ((bp?.failure?.among.length ?? 0) >= 2) {
      pushMapUnique(groupsByKey, `${HOUSING_FAIL_PFX}${furnId}`, gId);
      pushMapUnique(groupsByKey, `${HOUSING_INTACT_PFX}${furnId}`, gId);
    }
  };
  for (const f of v.removableFurniture) {
    if (cone.coneFurniture.has(f.furniture)) {
      pushMapUnique(groupsByKey, `${FURN_REM_PFX}${f.furniture}`, gId);
    }
    indexHousing(f.furniture);
  }
  for (const f of v.fixedFurniture) {
    if (cone.coneFurniture.has(f.furniture)) {
      pushMapUnique(groupsByKey, `${FURN_FIX_PFX}${f.furniture}`, gId);
      pushMapUnique(groupsByKey, `${FURN_ESS_PFX}${f.furniture}`, gId);
    }
    indexHousing(f.furniture);
  }
};

const indexVariantVehicleDeficit = (
  env: InternalEnv,
  gId: string,
  vehicles: PlacementVariantDelta['vehicles'],
  groupsByKey: Map<string, string[]>,
): void => {
  const { cone } = env;
  for (const ve of vehicles) {
    if (!(ve.count > 0 && cone.coneVehicleSpecs.has(ve.specKey))) {
      continue;
    }
    const vIdx = env.world.vehicleIdxBySpecKey.get(ve.specKey);
    if (vIdx === undefined) {
      continue;
    }
    if (cone.coneVehicleOutcomes.has(vIdx)) {
      pushMapUnique(groupsByKey, `${VEH_OUTCOME_PFX}${vIdx}`, gId);
    }
    for (const fit of cachedVehicleFittingPlan(env.index, env.world.vehicles[vIdx]!)) {
      const vKey = `${VEH_PFX}${vIdx}:${fit.id}`;
      if (fit.removable && cone.coneVehicleKeys.has(vKey)) {
        pushMapUnique(groupsByKey, vKey, gId);
      }
    }
  }
};

const indexMatchingVariantConeIds = (params: {
  readonly coneSet: ReadonlySet<string>;
  readonly ids: Iterable<string> | undefined;
  readonly prefix: string;
  readonly gId: string;
  readonly groupsByKey: Map<string, string[]>;
}): void => {
  const { coneSet, ids, prefix, gId, groupsByKey } = params;
  for (const id of ids ?? []) {
    if (coneSet.has(id)) {
      pushMapUnique(groupsByKey, `${prefix}${id}`, gId);
    }
  }
};

const indexVariantWorldObjectsDeficit = (params: {
  readonly cone: ConeData;
  readonly gId: string;
  readonly v: PlacementVariantDelta;
  readonly groupsByKey: Map<string, string[]>;
}): void => {
  const { cone, gId, v, groupsByKey } = params;
  indexMatchingVariantConeIds({ coneSet: cone.coneDoorLocks, ids: v.doorLocks, prefix: LOCK_PFX, gId, groupsByKey });
  indexMatchingVariantConeIds({
    coneSet: cone.coneLockedDoorFurniture,
    ids: v.lockedDoorFurniture,
    prefix: LOCKFURN_PFX,
    gId,
    groupsByKey,
  });
  indexMatchingVariantConeIds({
    coneSet: cone.coneLockedKeyedDoors,
    ids: v.lockedKeyedDoors,
    prefix: LOCKKEYED_PFX,
    gId,
    groupsByKey,
  });
  indexMatchingVariantConeIds({
    coneSet: cone.coneUnlockedKeyedDoors,
    ids: v.unlockedKeyedDoors,
    prefix: UKDOOR_PFX,
    gId,
    groupsByKey,
  });
  indexMatchingVariantConeIds({ coneSet: cone.coneBlocks, ids: v.blocks, prefix: BLOCK_PFX, gId, groupsByKey });
  for (const a of v.actorTypes) {
    if (cone.coneActorDamageIds.has(a.actor)) {
      pushMapUnique(groupsByKey, `${ACTOR_PFX}${a.actor}`, gId);
    }
  }
};

const indexVariantStockDeficit = (params: {
  readonly env: InternalEnv;
  readonly gId: string;
  readonly v: PlacementVariantDelta;
  readonly groupsByKey: Map<string, string[]>;
}): void => {
  const { env, gId, v, groupsByKey } = params;
  const { cone } = env;
  for (const e of v.items) {
    if (cone.coneItems.has(e.item)) {
      pushMapUnique(groupsByKey, `${ITEM_PFX}${e.item}`, gId);
    }
  }
  for (const l of v.liquids) {
    if (cone.coneLiquids.has(l.liquid)) {
      pushMapUnique(groupsByKey, `${LIQ_PFX}${l.liquid}`, gId);
    }
  }
  for (const b of v.boardings) {
    if (cone.coneBoardings.has(b.boarding)) {
      pushMapUnique(groupsByKey, `${BOARD_PFX}${b.boarding}`, gId);
    }
  }
  indexVariantWorldObjectsDeficit({ cone, gId, v, groupsByKey });
  indexVariantVehicleDeficit(env, gId, v.vehicles, groupsByKey);
};

const indexVariantExtrasDeficit = (params: {
  readonly env: InternalEnv;
  readonly gId: string;
  readonly v: PlacementVariantDelta;
  readonly groupsByKey: Map<string, string[]>;
  readonly damagedItemGroups: Map<string, string[]>;
  readonly damagedFurnGroups: Map<string, string[]>;
  readonly groupsByBudget: Map<string, string[]>;
  readonly groupParents: Map<string, string[]>;
}): void => {
  const { env, gId, v, groupsByKey, damagedItemGroups, damagedFurnGroups, groupsByBudget, groupParents } = params;
  const { cone, relevantBudgets, relevantGroups } = env;
  for (const dmg of v.damagedItems) {
    if (cone.coneDamagedItems.has(dmg.item)) {
      pushMapUnique(damagedItemGroups, dmg.item, gId);
    }
  }
  for (const dmg of v.damagedFurniture) {
    if (cone.coneDamagedFurniture.has(dmg.furniture)) {
      pushMapUnique(damagedFurnGroups, dmg.furniture, gId);
    }
  }
  indexEmbeddedDonorLiquidDeficit(cone, v.embeddedDonors, groupsByKey, gId);
  indexBrokenFilledVesselLiquidDeficit(cone, v.brokenFilledVessels, groupsByKey, gId);
  for (const r of v.lootRolls) {
    if (relevantBudgets.has(r.budgetId)) {
      pushMapUnique(groupsByBudget, r.budgetId, gId);
    }
  }
  for (const c of v.childGroups) {
    if (relevantGroups.has(c)) {
      pushMapUnique(groupParents, c, gId);
    }
  }
};

const buildRecipeDeficitIndex = (env: InternalEnv, contestedOps: readonly ConstructiveOp[]): RecipeDeficitIndex => {
  const { cone, world, relevantBudgets, relevantGroups } = env;
  const opsByOutputKey = indexOpsByOutputKey(cone.ops, world, cone);
  const contestedOpsByOutputKey = indexOpsByOutputKey(contestedOps, world, cone);
  const budgetsByKey = new Map<string, string[]>();
  const damagedItemBudgets = new Map<string, string[]>();
  const budgetParents = new Map<string, string[]>();
  for (const [bId, ref] of relevantBudgets) {
    for (const opt of ref.options) {
      indexBudgetOptionDeficit({ env, bId, opt, budgetsByKey, damagedItemBudgets, budgetParents });
    }
  }
  const groupsByKey = new Map<string, string[]>();
  const damagedItemGroups = new Map<string, string[]>();
  const damagedFurnGroups = new Map<string, string[]>();
  const groupsByBudget = new Map<string, string[]>();
  const groupParents = new Map<string, string[]>();
  for (const [gId, ref] of relevantGroups) {
    for (const pv of ref.variants) {
      const v = pv.variant;
      indexVariantStockDeficit({ env, gId, v, groupsByKey });
      indexVariantFurnitureDeficit({ env, gId, v, groupsByKey });
      indexVariantExtrasDeficit({
        env,
        gId,
        v,
        groupsByKey,
        damagedItemGroups,
        damagedFurnGroups,
        groupsByBudget,
        groupParents,
      });
    }
  }
  return {
    opsByOutputKey,
    contestedOpsByOutputKey,
    budgetsByKey,
    damagedItemBudgets,
    budgetParents,
    groupsByKey,
    damagedItemGroups,
    damagedFurnGroups,
    groupsByBudget,
    groupParents,
  };
};

const activeWorkstationBonus = (
  env: InternalEnv,
  s: SearchState,
  station: string | undefined,
  requiredFurnitureId?: string,
): number => {
  if (station === undefined) {
    return 0;
  }
  let best = 0;
  const targetQuals = env.targetRecipe?.qualities;
  for (const fId of env.index.furnitureByWorkstation.get(station) ?? []) {
    if (requiredFurnitureId !== undefined && fId !== requiredFurnitureId) {
      continue;
    }
    if (targetQuals && !workstationAllowsRequiredTool(env.index.registry, fId, targetQuals, env.requiredToolItem)) {
      continue;
    }
    const def = env.index.registry.furniture.get(fId);
    if (def?.workstation && isWorkstationActiveInState(env, s, fId) && def.workstation.workFactorBonus > best) {
      best = def.workstation.workFactorBonus;
    }
  }
  return best;
};

const cellCoversToolDrainInState = (env: InternalEnv, s: SearchState, cellId: string, drain: number): boolean => {
  const cDef = env.index.registry.items.get(cellId)?.consumable;
  if (!cDef || (s.stock.get(`${ITEM_PFX}${cellId}`) ?? 0) < 1) {
    return false;
  }
  if (
    (env.state.replenishingFactoryFullCells.has(cellId) && cDef.capacity >= drain) ||
    (s.consumableCells.get(cellId) ?? []).some(
      (b) => b.count === Number.POSITIVE_INFINITY && cellBinCovers(env.index.registry, cellId, b, drain),
    )
  ) {
    return true;
  }
  if (cDef.rechargeable && cDef.capacity >= drain && hasInfiniteChargerInState(env, s, cellId)) {
    return true;
  }
  return (s.consumableCells.get(cellId) ?? []).some((bin) => cellBinCovers(env.index.registry, cellId, bin, drain));
};

const toolEntryCoversQualityDrain = (
  env: InternalEnv,
  s: SearchState,
  toolItem: string,
  durationGameSeconds: number,
): boolean => {
  const slot = env.index.registry.items.get(toolItem)?.consumableSlot;
  const drain = slot ? slot.drainPerGameHour * durationGameSeconds : 0;
  if (!slot || drain <= 0) {
    return true;
  }
  return slot.accepts.some((cellId) => cellCoversToolDrainInState(env, s, cellId, drain));
};

const stateSatisfiesQualityInState = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly paidMachines?: PaidMachineWitnessMap | undefined;
}): boolean => {
  const { env, s, quality, level, durationGameSeconds, paidMachines } = params;
  if (
    stateMeetsQualityWithoutFuel({
      env,
      s,
      quality,
      level,
      allowFuelledWithZeroDrain: false,
      durationGameSeconds,
      paidMachines,
    })
  ) {
    return true;
  }
  for (const entry of env.index.itemsByQuality.get(quality) ?? []) {
    if (entry.level < level || usableStateToolCopyCount(s, entry.item) < 1) {
      continue;
    }
    if (toolEntryCoversQualityDrain(env, s, entry.item, durationGameSeconds)) {
      return true;
    }
  }
  return false;
};

const witnessChoiceAndNodeMissingCost = (env: InternalEnv, s: SearchState, w: PowerGridWitness): number => {
  let missing = 0;
  for (const tag of w.exclusiveChoices) {
    const have = getChoiceCount(s, tag.group, tag.variant);
    const need = tag.minCount ?? 1;
    if (have < need) {
      missing += (need - have) * 4;
    }
  }
  const meta = compiledWitnessMeta(w);
  for (const [ent, need] of meta.reqCounts) {
    const have = s.stock.get(`${PROD_FURN_PFX}${ent}`) ?? 0;
    if (have < need) {
      missing += (need - have) * 3;
    }
  }
  for (const [nf, need] of meta.nodeCounts) {
    const have = survivingPowerFurnCount(env.index, env.cone, s.stock, nf);
    if (have < need) {
      missing += (need - have) * 2;
    }
  }
  return missing;
};

const witnessServiceMissingCost = (env: InternalEnv, s: SearchState, w: PowerGridWitness): number => {
  const unrepaired = unrepairedServiceNodes(s, w);
  if (unrepaired.length === 0) {
    return 0;
  }
  let missing = 0;
  const { partNeeds, partReqs, qualities } = collectUnrepairedServiceNeeds(unrepaired);
  for (const [partId, need] of partNeeds) {
    const have = s.stock.get(`${ITEM_PFX}${partId}`) ?? 0;
    if (have < need) {
      missing += (need - have) * 3;
    }
  }
  for (const [partId, mins] of partReqs) {
    if ((s.stock.get(`${ITEM_PFX}${partId}`) ?? 0) >= mins.length && !stockMeetsItemConditionReqs(s, partId, mins)) {
      missing += 3;
    }
  }
  for (const [q, lvl] of Object.entries(qualities)) {
    if (
      !stockMeetsServiceQualitiesAfterParts({
        env,
        s,
        partNeeds,
        qualities: { [q]: lvl },
        excludeFurniture: w.targetFurniture,
      })
    ) {
      missing += 2;
    }
  }
  return missing;
};

const witnessMissingCost = (env: InternalEnv, s: SearchState, w: PowerGridWitness): number => {
  let missing = witnessChoiceAndNodeMissingCost(env, s, w) + witnessServiceMissingCost(env, s, w);
  if (w.cablesNeeded > 0) {
    const unrepaired = unrepairedServiceNodes(s, w);
    const partNeeds =
      unrepaired.length > 0 ? collectUnrepairedServiceNeeds(unrepaired).partNeeds : new Map<string, number>();
    const haveCables = cablesAvailableAfterPartNeeds(env.index, s.stock, partNeeds);
    if (haveCables < w.cablesNeeded) {
      missing += w.cablesNeeded - haveCables;
    }
  }
  for (const liq of w.tankLiquids) {
    if (transferableLiquidInState(env, s, liq) <= EPSILON) {
      missing += 2;
    }
  }
  return missing;
};

const seedMissingServiceQualities = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly partNeeds: ReadonlyMap<string, number>;
  readonly partReqs?: ReadonlyMap<string, readonly number[]> | undefined;
  readonly qualities: Readonly<Record<string, number>>;
  readonly excludeFurniture?: string | undefined;
  readonly allowBrokenTools?: boolean | undefined;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string> | undefined;
  readonly visitedWitnessFurniture?: Set<string> | undefined;
  readonly forceJointContention?: boolean | undefined;
}): void => {
  const {
    env,
    s,
    partNeeds,
    partReqs,
    qualities,
    excludeFurniture,
    allowBrokenTools,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
    visitedWitnessFurniture,
    forceJointContention = false,
  } = params;
  for (const [q, lvl] of Object.entries(qualities)) {
    if (
      !forceJointContention &&
      stockMeetsServiceQualitiesAfterParts({
        env,
        s,
        partNeeds,
        partReqs,
        qualities: { [q]: lvl },
        excludeFurniture,
        allowBrokenTools,
      })
    ) {
      continue;
    }
    seedQualityDeficitDeps({
      env,
      s,
      q,
      lvl,
      addKey: addSeed,
      activeGroups,
      requiredChoiceVariants,
      excludeFurniture,
      visitedWitnessFurniture,
      forceJointContention,
    });
  }
};

const seedSingleWitnessServiceDeps = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly w: PowerGridWitness;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string> | undefined;
  readonly visitedWitnessFurniture: Set<string>;
  readonly forceJointContention?: boolean | undefined;
}): void => {
  const {
    env,
    s,
    w,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
    visitedWitnessFurniture,
    forceJointContention = false,
  } = params;
  const unrepaired = unrepairedServiceNodes(s, w);
  if (unrepaired.length === 0) {
    return;
  }
  const { partNeeds, partReqs, qualities } = collectUnrepairedServiceNeeds(unrepaired);
  for (const [partId, need] of partNeeds) {
    if (forceJointContention || (s.stock.get(`${ITEM_PFX}${partId}`) ?? 0) < need) {
      addSeed(`${ITEM_PFX}${partId}`);
    }
  }
  for (const [partId, mins] of partReqs) {
    if (forceJointContention || !stockMeetsItemConditionReqs(s, partId, mins)) {
      addSeed(`${ITEM_PFX}${partId}`);
      if (!forceJointContention || mins.some((m) => m > 0)) {
        addSeed(`${REP_ITEM_PFX}${partId}`);
      }
    }
  }
  seedMissingServiceQualities({
    env,
    s,
    partNeeds,
    partReqs,
    qualities,
    excludeFurniture: w.targetFurniture,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
    visitedWitnessFurniture,
    forceJointContention,
  });
};

const seedSurvivingFurnitureDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly furnId: string;
  readonly need: number;
  readonly addSeed: (k: string) => void;
}): void => {
  const { env, s, furnId, need, addSeed } = params;
  if (survivingPowerFurnCount(env.index, env.cone, s.stock, furnId) >= need) {
    return;
  }
  addSeed(`${FURN_REM_PFX}${furnId}`);
  addSeed(`${FURN_FIX_PFX}${furnId}`);
  addSeed(`${FURN_ESS_PFX}${furnId}`);
  if (env.cone.housingFurniture.has(furnId)) {
    for (const req of env.index.registry.furniture.get(furnId)?.power?.requires ?? []) {
      addSeed(`${SLOT_PFX}${furnId}:${req.slot}`);
    }
  }
};

const seedSingleWitnessNodeAndEntityDeps = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly w: PowerGridWitness;
  readonly addSeed: (k: string) => void;
  readonly forceJointContention?: boolean | undefined;
}): void => {
  const { env, s, w, addSeed, forceJointContention = false } = params;
  const meta = compiledWitnessMeta(w);
  for (const [ent, need] of meta.reqCounts) {
    if (forceJointContention || (s.stock.get(`${PROD_FURN_PFX}${ent}`) ?? 0) < need) {
      addSeed(`${PROD_FURN_PFX}${ent}`);
    }
    if (forceJointContention || furnCount(s.stock, ent) < need) {
      addSeed(`${FURN_REM_PFX}${ent}`);
    }
  }
  for (const [nf, need] of meta.nodeCounts) {
    seedSurvivingFurnitureDeficit({ env, s, furnId: nf, need, addSeed });
  }
};

const seedSingleWitnessCableDeps = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly w: PowerGridWitness;
  readonly addSeed: (k: string) => void;
  readonly forceJointContention?: boolean | undefined;
}): void => {
  const { env, s, w, addSeed, forceJointContention = false } = params;
  if (w.cablesNeeded <= 0) {
    return;
  }
  if (!forceJointContention) {
    const unrepaired = unrepairedServiceNodes(s, w);
    const partNeeds =
      unrepaired.length > 0 ? collectUnrepairedServiceNeeds(unrepaired).partNeeds : new Map<string, number>();
    if (cablesAvailableAfterPartNeeds(env.index, s.stock, partNeeds) >= w.cablesNeeded) {
      return;
    }
  }
  for (const cId of env.index.cableItems) {
    if (env.state.items.has(cId)) {
      addSeed(`${ITEM_PFX}${cId}`);
    }
  }
};

const seedPourableVesselsForLiquid = (env: InternalEnv, liq: string, addSeed: (k: string) => void): void => {
  for (const v of reachableVesselsForLiquid(env.index, env.state, liq)) {
    if (env.index.registry.items.get(v)?.vessel?.pour !== undefined) {
      addSeed(`${ITEM_PFX}${v}`);
      if (env.cone.serviceConditionItems.has(v)) {
        addSeed(`${REP_ITEM_PFX}${v}`);
      }
    }
  }
};

const seedSingleWitnessDeps = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly w: PowerGridWitness;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string> | undefined;
  readonly visitedWitnessFurniture: Set<string>;
  readonly forceJointContention?: boolean | undefined;
}): void => {
  const { env, s, w, addSeed, activeGroups, requiredChoiceVariants, visitedWitnessFurniture, forceJointContention } =
    params;
  for (const tag of w.exclusiveChoices) {
    if (getChoiceCount(s, tag.group, tag.variant) < (tag.minCount ?? 1)) {
      activeGroups.add(tag.group);
      requiredChoiceVariants?.add(choiceCountKey(tag.group, tag.variant));
    }
  }
  seedSingleWitnessNodeAndEntityDeps({ env, s, w, addSeed, forceJointContention });
  for (const liq of w.tankLiquids) {
    addSeed(`${LIQ_PFX}${liq}`);
    if (!stateHasServiceablePourableVessel(env, s, liq)) {
      seedPourableVesselsForLiquid(env, liq, addSeed);
    }
  }
  seedSingleWitnessCableDeps({ env, s, w, addSeed, forceJointContention });
  seedSingleWitnessServiceDeps({
    env,
    s,
    w,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
    visitedWitnessFurniture,
    forceJointContention,
  });
};

const selectViableWitnesses = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly fId: string;
  readonly minCoverGameSeconds: number;
  readonly singleBestWitness: boolean;
}): { readonly viable: readonly PowerGridWitness[]; readonly bestW: PowerGridWitness | undefined } => {
  const { env, s, fId, minCoverGameSeconds, singleBestWitness } = params;
  const viable: PowerGridWitness[] = [];
  let bestW: PowerGridWitness | undefined;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const w of getMachinePowerSummary(env.state, fId).dedupedForDeficit) {
    if (w.maxCoverGameSeconds < minCoverGameSeconds - EPSILON) {
      continue;
    }
    viable.push(w);
    const cost = witnessMissingCost(env, s, w);
    const better =
      bestW === undefined ||
      cost < bestCost ||
      (cost === bestCost && w.maxCoverGameSeconds > bestW.maxCoverGameSeconds);
    if (!better) {
      continue;
    }
    bestW = w;
    bestCost = cost;
    if (singleBestWitness && cost === 0 && w.maxCoverGameSeconds === Number.POSITIVE_INFINITY) {
      break;
    }
  }
  return { viable, bestW };
};

const seedWitnessDeficitDeps = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly fId: string;
  readonly minCoverGameSeconds: number;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string> | undefined;
  readonly singleBestWitness?: boolean | undefined;
  readonly visitedWitnessFurniture?: Set<string> | undefined;
  readonly forceJointContention?: boolean | undefined;
}): void => {
  const {
    env,
    s,
    fId,
    minCoverGameSeconds,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
    singleBestWitness = false,
    visitedWitnessFurniture,
    forceJointContention = false,
  } = params;
  const visited = visitedWitnessFurniture ?? new Set<string>();
  const visitKey = forceJointContention ? `force:${fId}` : fId;
  if (visited.has(visitKey)) {
    return;
  }
  visited.add(visitKey);
  if (furnCount(s.stock, fId) < 1) {
    addSeed(`${FURN_REM_PFX}${fId}`);
    addSeed(`${FURN_FIX_PFX}${fId}`);
    addSeed(`${FURN_ESS_PFX}${fId}`);
  }
  const { viable, bestW } = selectViableWitnesses({ env, s, fId, minCoverGameSeconds, singleBestWitness });
  if (!bestW) {
    return;
  }
  seedSingleWitnessDeps({
    env,
    s,
    w: bestW,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
    visitedWitnessFurniture: visited,
    forceJointContention,
  });
  if (singleBestWitness) {
    return;
  }
  // In exact explore: seed deps of all viable witnesses for completeness, but steer
  // requiredChoiceVariants strictly toward the single closest witness so conflicting variants don't tie.
  for (const w of viable) {
    if (w !== bestW) {
      seedSingleWitnessDeps({
        env,
        s,
        w,
        addSeed,
        activeGroups,
        requiredChoiceVariants: undefined,
        visitedWitnessFurniture: visited,
        forceJointContention,
      });
    }
  }
};

const seedQualityItemFuelDeps = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly itemId: string;
  readonly addKey: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string> | undefined;
  readonly visitedWitnessFurniture?: Set<string> | undefined;
  readonly forceJointContention?: boolean | undefined;
}): void => {
  const {
    env,
    s,
    itemId,
    addKey,
    activeGroups,
    requiredChoiceVariants,
    visitedWitnessFurniture,
    forceJointContention,
  } = params;
  const { index, state, world } = env;
  for (const cId of index.registry.items.get(itemId)?.consumableSlot?.accepts ?? []) {
    if (!state.items.has(cId)) {
      continue;
    }
    addKey(`${ITEM_PFX}${cId}`);
    if (!index.registry.items.get(cId)?.consumable?.rechargeable) {
      continue;
    }
    for (const ch of index.chargersAcceptingCell.get(cId) ?? []) {
      if (world.placedFurniture.has(ch) || state.craftableEntities.has(ch)) {
        seedWitnessDeficitDeps({
          env,
          s,
          fId: ch,
          minCoverGameSeconds: 1,
          addSeed: addKey,
          activeGroups,
          requiredChoiceVariants,
          visitedWitnessFurniture,
          forceJointContention,
        });
      }
    }
  }
};

const seedQualityWorkstationDeficitDeps = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly q: string;
  readonly lvl: number;
  readonly addKey: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string> | undefined;
  readonly excludeFurniture?: string | undefined;
  readonly visitedWitnessFurniture?: Set<string> | undefined;
  readonly forceJointContention?: boolean | undefined;
}): void => {
  const {
    env,
    s,
    q,
    lvl,
    addKey,
    activeGroups,
    requiredChoiceVariants,
    excludeFurniture,
    visitedWitnessFurniture,
    forceJointContention,
  } = params;
  const { index } = env;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      if (fId === excludeFurniture) {
        continue;
      }
      const def = index.registry.furniture.get(fId);
      if (def?.workstation && (def.workstation.qualities[q] ?? 0) >= lvl) {
        seedWitnessDeficitDeps({
          env,
          s,
          fId,
          minCoverGameSeconds: 1,
          addSeed: addKey,
          activeGroups,
          requiredChoiceVariants,
          visitedWitnessFurniture,
          forceJointContention,
        });
      }
    }
  }
};

const seedQualityDeficitDeps = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly q: string;
  readonly lvl: number;
  readonly addKey: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string> | undefined;
  readonly excludeFurniture?: string | undefined;
  readonly visitedWitnessFurniture?: Set<string> | undefined;
  readonly forceJointContention?: boolean | undefined;
}): void => {
  const {
    env,
    s,
    q,
    lvl,
    addKey,
    activeGroups,
    requiredChoiceVariants,
    visitedWitnessFurniture,
    forceJointContention,
  } = params;
  const { index, state } = env;
  for (const e of index.itemsByQuality.get(q) ?? []) {
    if (e.level < lvl || !state.items.has(e.item)) {
      continue;
    }
    addKey(`${ITEM_PFX}${e.item}`);
    if (env.cone.serviceConditionItems.has(e.item)) {
      addKey(`${REP_ITEM_PFX}${e.item}`);
    }
    if (e.hasConsumableSlot) {
      seedQualityItemFuelDeps({
        env,
        s,
        itemId: e.item,
        addKey,
        activeGroups,
        requiredChoiceVariants,
        visitedWitnessFurniture,
        forceJointContention,
      });
    }
  }
  seedQualityWorkstationDeficitDeps(params);
};

const seedVehicleTankOverflowDrainDeficits = (env: InternalEnv, s: SearchState, addSeed: (k: string) => void): void => {
  for (const ov of s.vehicleTankOverflow) {
    if (ov.remainingCount > 0 && ov.volumeMicrolitres > EPSILON) {
      addSeed(`${DRAIN_LIQ_PFX}${ov.liquid}`);
      seedFirestarterIgnitersForLiquid(env, s, ov.liquid, addSeed);
    }
  }
};

const seedReplenishingVesselDrainDeficits = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly itemId: string;
  readonly includeReceivers: boolean;
  readonly addSeed: (k: string) => void;
}): void => {
  const { env, s, itemId, includeReceivers, addSeed } = params;
  for (const entry of effectiveReplenishingFilledPourableEntries(env, itemId)) {
    addSeed(`${DRAIN_LIQ_PFX}${entry.liquid}`);
    seedFirestarterIgnitersForLiquid(env, s, entry.liquid, addSeed);
    if (includeReceivers) {
      for (const v of reachableVesselsForLiquid(env.index, env.state, entry.liquid)) {
        addSeed(`${ITEM_PFX}${v}`);
      }
    }
  }
};

const seedInputVesselDrainDeficits = (
  env: InternalEnv,
  s: SearchState,
  itemId: string,
  addSeed: (k: string) => void,
): void => {
  const def = env.index.registry.items.get(itemId);
  const vessel = def?.vessel;
  if (vessel === undefined) {
    return;
  }
  if (isLiquidFuelLight(def) && lightNeedsFirestarter(def)) {
    seedConeIgnitersIfMissing(env, s, addSeed, itemId);
  }
  for (const sfv of s.sealedFilledVessels) {
    if (sfv.item === itemId && sfv.remainingCount > 0 && sfv.volumeMicrolitres > EPSILON) {
      addSeed(`${DRAIN_LIQ_PFX}${sfv.liquid}`);
    }
  }
  if (vessel.pour === undefined) {
    return;
  }
  for (const [liq, vol] of s.pourableLiquids) {
    if (vol > EPSILON && (vessel.accepts === 'any' || vessel.accepts.includes(liq))) {
      addSeed(`${DRAIN_LIQ_PFX}${liq}`);
      seedFirestarterIgnitersForLiquid(env, s, liq, addSeed);
    }
  }
  seedReplenishingVesselDrainDeficits({ env, s, itemId, includeReceivers: false, addSeed });
  seedVehicleTankOverflowDrainDeficits(env, s, addSeed);
};

const propagateOpInputsDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly op: ConstructiveOp;
  readonly hasQualities: boolean;
  readonly nextDist: number;
  readonly alwaysPropagateInputs: boolean;
  readonly addKey: (k: string, d: number) => void;
}): void => {
  const { env, s, op, hasQualities, nextDist, alwaysPropagateInputs, addKey } = params;
  const { state, index } = env;
  const addNext = (k: string): void => addKey(k, nextDist);
  for (const inp of op.inputs) {
    const itemId = inp.key.startsWith(ITEM_PFX) ? inp.key.slice(ITEM_PFX.length) : undefined;
    const preserveTool = hasQualities && itemId !== undefined && index.registry.items.get(itemId)?.tool !== undefined;
    const keep = itemId !== undefined && (state.preserveSoleItems?.has(itemId) || preserveTool) ? 1 : 0;
    if (alwaysPropagateInputs || (s.stock.get(inp.key) ?? 0) < inp.amount + keep - EPSILON) {
      addKey(inp.key, nextDist);
    }
    if (itemId !== undefined) {
      seedInputVesselDrainDeficits(env, s, itemId, addNext);
    }
  }
};

const opWorkstationDurationForProvider = (env: InternalEnv, op: ConstructiveOp, workFactorBonus: number): number =>
  op.kind.tag === 'recipe' || op.kind.tag === 'itemRepair'
    ? recipeWorkDurationSeconds(env.index.registry, op.kind.recipe, env.state.skills, workFactorBonus)
    : 1;

const propagateOpWorkstationDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly op: ConstructiveOp;
  readonly forceAlternativeStations: boolean;
  readonly forceJointContention?: boolean | undefined;
  readonly nextDist: number;
  readonly addKey: (k: string, d: number) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const {
    env,
    s,
    op,
    forceAlternativeStations,
    forceJointContention = false,
    nextDist,
    addKey,
    activeGroups,
    requiredChoiceVariants,
  } = params;
  if (op.workstation === undefined) {
    return;
  }
  const { index } = env;
  const providers = index.furnitureByWorkstation.get(op.workstation) ?? [];
  const activeProviders = new Set<string>();
  for (const fId of providers) {
    const def = index.registry.furniture.get(fId);
    if (!def?.workstation) {
      continue;
    }
    const dur = opWorkstationDurationForProvider(env, op, def.workstation.workFactorBonus);
    if (isWorkstationActiveInState(env, s, fId, dur)) {
      activeProviders.add(fId);
    }
  }
  if (activeProviders.size > 0 && !forceAlternativeStations) {
    return;
  }
  for (const fId of providers) {
    if (activeProviders.has(fId) && !forceAlternativeStations) {
      continue;
    }
    const def = index.registry.furniture.get(fId);
    if (!def?.workstation) {
      continue;
    }
    const dur = opWorkstationDurationForProvider(env, op, def.workstation.workFactorBonus);
    seedWitnessDeficitDeps({
      env,
      s,
      fId,
      minCoverGameSeconds: dur,
      addSeed: (wk) => addKey(wk, nextDist),
      activeGroups,
      requiredChoiceVariants,
      forceJointContention,
    });
  }
};

const inputCanConflictWithStationOrQualities = (index: StaticReachabilityIndex, key: string): boolean => {
  if (
    key.startsWith(LIQ_PFX) ||
    key.startsWith(FURN_REM_PFX) ||
    key.startsWith(FURN_FIX_PFX) ||
    key.startsWith(SLOT_PFX)
  ) {
    return true;
  }
  if (!key.startsWith(ITEM_PFX)) {
    return false;
  }
  const itemId = key.slice(ITEM_PFX.length);
  const def = index.registry.items.get(itemId);
  return Boolean(
    def?.tool || def?.consumable || index.cableItems.has(itemId) || index.furnitureAcceptingPart.has(itemId),
  );
};

const evalSingleIntermediatePostSpend = (
  env: InternalEnv,
  evalState: SearchState,
  op: ConstructiveOp,
  recipe: RecipeDef,
): { readonly stationOk: boolean; readonly qualOk: boolean; readonly targetOk: boolean } => {
  const isItemRepair = op.kind.tag === 'itemRepair';
  const hasQualities = Object.keys(recipe.qualities).length > 0;
  const { wsBranches, finalStates } = collectRecipeOperatingStates({
    env,
    postSpend: evalState,
    recipe,
    stopAtFirstWorkstation: !(hasQualities || isItemRepair),
  });
  if (wsBranches.length === 0) {
    return { stationOk: false, qualOk: !hasQualities, targetOk: true };
  }
  if (finalStates.length === 0) {
    return { stationOk: true, qualOk: false, targetOk: true };
  }
  const itemRepairKind = op.kind.tag === 'itemRepair' ? op.kind : undefined;
  const targetOk =
    itemRepairKind === undefined ||
    !hasRepairableDamagedBin(evalState, itemRepairKind.itemId, itemRepairKind.ceiling) ||
    finalStates.some((st) => hasRepairableDamagedBin(st, itemRepairKind.itemId, itemRepairKind.ceiling));
  return { stationOk: true, qualOk: true, targetOk };
};

const evalIntermediateRecipePostSpend = (
  env: InternalEnv,
  s: SearchState,
  op: ConstructiveOp,
): {
  readonly stationOk: boolean;
  readonly qualOk: boolean;
  readonly targetOk: boolean;
  readonly spentInputs: boolean;
} => {
  if (op.kind.tag !== 'recipe' && op.kind.tag !== 'itemRepair') {
    return { stationOk: true, qualOk: true, targetOk: true, spentInputs: false };
  }
  const { recipe } = op.kind;
  const canConflict = op.inputs.some((inp) => inputCanConflictWithStationOrQualities(env.index, inp.key));
  let evalStates: SearchState[] = [s];
  let spentInputs = false;
  if (canConflict && hasSufficientInputsInState(s, op.inputs, env.state.preserveSoleItems)) {
    const postSpends = spendInputsBranches({
      env,
      baseState: s,
      inputs: op.inputs,
    }).filter((st) => postSpendSatisfiesRecipeVesselConservation(env, op.inputs, st));
    if (postSpends.length > 0) {
      evalStates = postSpends;
      spentInputs = true;
    }
  }
  let anyStationOk = false;
  let anyQualOk = false;
  let anyTargetOk = false;
  for (const evalState of evalStates) {
    const res = evalSingleIntermediatePostSpend(env, evalState, op, recipe);
    if (res.stationOk && res.qualOk && res.targetOk) {
      return { ...res, spentInputs };
    }
    anyStationOk ||= res.stationOk;
    anyQualOk ||= res.qualOk;
    anyTargetOk ||= res.targetOk;
  }
  return { stationOk: anyStationOk, qualOk: anyQualOk, targetOk: anyTargetOk, spentInputs };
};

const shouldCheckIntermediateRecipeJointReadiness = (
  env: InternalEnv,
  op: ConstructiveOp,
  opQualEntries: readonly (readonly [string, number])[] | undefined,
): boolean => {
  if (op.kind.tag !== 'recipe' && op.kind.tag !== 'itemRepair') {
    return false;
  }
  const qualCount = opQualEntries?.length ?? 0;
  if (qualCount >= 2 || (qualCount >= 1 && op.workstation !== undefined)) {
    return true;
  }
  if (op.kind.tag === 'itemRepair' && (op.workstation !== undefined || qualCount >= 1)) {
    return true;
  }
  return (
    (qualCount >= 1 || op.workstation !== undefined) &&
    op.inputs.some((inp) => inputCanConflictWithStationOrQualities(env.index, inp.key))
  );
};

const seedOpConflictingInputs = (
  index: StaticReachabilityIndex,
  op: ConstructiveOp,
  nextDist: number,
  addKey: (k: string, d: number) => void,
): void => {
  for (const inp of op.inputs) {
    if (inputCanConflictWithStationOrQualities(index, inp.key)) {
      addKey(inp.key, nextDist);
    }
  }
};

const seedIndividualMissingOpQualities = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly op: ConstructiveOp;
  readonly opQualEntries: readonly (readonly [string, number])[] | undefined;
  readonly seedQual: (q: string, lvl: number) => void;
}): boolean => {
  const { env, s, op, opQualEntries, seedQual } = params;
  if (!opQualEntries || opQualEntries.length === 0) {
    return false;
  }
  const opDur =
    op.kind.tag === 'recipe' || op.kind.tag === 'itemRepair'
      ? recipeWorkDurationSeconds(
          env.index.registry,
          op.kind.recipe,
          env.state.skills,
          activeWorkstationBonus(env, s, op.workstation),
        )
      : 0;
  let anyFailed = false;
  for (const [q, lvl] of opQualEntries) {
    if (!stateSatisfiesQualityInState({ env, s, quality: q, level: lvl, durationGameSeconds: opDur })) {
      anyFailed = true;
      seedQual(q, lvl);
    }
  }
  return anyFailed;
};

const seedJointOpDeficitIfFailed = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly op: ConstructiveOp;
  readonly opQualEntries: readonly (readonly [string, number])[] | undefined;
  readonly nextDist: number;
  readonly addKey: (k: string, d: number) => void;
  readonly seedQual: (q: string, lvl: number, forceJointContention: boolean) => void;
}): boolean => {
  const { env, s, op, opQualEntries, nextDist, addKey, seedQual } = params;
  if (!shouldCheckIntermediateRecipeJointReadiness(env, op, opQualEntries)) {
    return false;
  }
  const joint = evalIntermediateRecipePostSpend(env, s, op);
  if (joint.stationOk && joint.qualOk && joint.targetOk) {
    return false;
  }
  for (const [q, lvl] of opQualEntries ?? []) {
    seedQual(q, lvl, true);
  }
  if (!joint.targetOk && op.kind.tag === 'itemRepair') {
    addKey(`${ITEM_PFX}${op.kind.itemId}`, nextDist);
  }
  if (joint.spentInputs) {
    seedOpConflictingInputs(env.index, op, nextDist, addKey);
  }
  return true;
};

const propagateOpWorkstationAndQualitiesDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly op: ConstructiveOp;
  readonly opQualEntries: readonly (readonly [string, number])[] | undefined;
  readonly nextDist: number;
  readonly addKey: (k: string, d: number) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, op, opQualEntries, nextDist, addKey, activeGroups, requiredChoiceVariants } = params;
  const seededQualities = new Set<string>();
  const seedQual = (q: string, lvl: number, forceJointContention: boolean) => {
    const key = forceJointContention ? `force:${q}` : q;
    if (seededQualities.has(key)) {
      return;
    }
    seededQualities.add(key);
    seedQualityDeficitDeps({
      env,
      s,
      q,
      lvl,
      addKey: (qk) => addKey(qk, nextDist),
      activeGroups,
      requiredChoiceVariants,
      forceJointContention,
    });
  };
  const indivFailed = seedIndividualMissingOpQualities({
    env,
    s,
    op,
    opQualEntries,
    seedQual: (q, lvl) => seedQual(q, lvl, false),
  });
  const stationOkBeforeSpend =
    op.workstation === undefined ||
    ((op.kind.tag === 'recipe' || op.kind.tag === 'itemRepair') &&
      resolveWorkstationBranches({ env, postSpend: s, recipe: op.kind.recipe, stopAtFirst: true }).length > 0);
  const jointFailed =
    !indivFailed &&
    stationOkBeforeSpend &&
    seedJointOpDeficitIfFailed({ env, s, op, opQualEntries, nextDist, addKey, seedQual });
  propagateOpWorkstationDeficit({
    env,
    s,
    op,
    forceAlternativeStations: jointFailed || indivFailed,
    forceJointContention: jointFailed,
    nextDist,
    addKey,
    activeGroups,
    requiredChoiceVariants,
  });
};

const propagateRecipeBookDeficit = (
  env: InternalEnv,
  s: SearchState,
  recipeId: string,
  addNext: (k: string) => void,
): void => {
  const reqBooks = env.cone.conditionalBookRecipes.get(recipeId);
  if (!reqBooks || s.learnedRecipes.has(recipeId) || reqBooks.some((b) => (s.stock.get(`${ITEM_PFX}${b}`) ?? 0) >= 1)) {
    return;
  }
  for (const b of reqBooks) {
    addNext(`${ITEM_PFX}${b}`);
  }
};

const propagateFirearmShotDeficit = (
  env: InternalEnv,
  s: SearchState,
  calibre: string,
  addNext: (k: string) => void,
): void => {
  const guns = env.index.firearmsByCalibre.get(calibre) ?? [];
  if (guns.some((g) => (s.stock.get(`${ITEM_PFX}${g}`) ?? 0) >= 1)) {
    return;
  }
  for (const gun of guns) {
    if (env.state.items.has(gun)) {
      addNext(`${ITEM_PFX}${gun}`);
    }
  }
};

const propagateItemRepairDeficit = (
  env: InternalEnv,
  s: SearchState,
  kind: Extract<OpKind, { readonly tag: 'itemRepair' }>,
  addNext: (k: string) => void,
): void => {
  propagateRecipeBookDeficit(env, s, kind.recipe.id, addNext);
  if (!hasRepairableDamagedBin(s, kind.itemId, kind.ceiling)) {
    addNext(`${ITEM_PFX}${kind.itemId}`);
  }
};

const propagateServiceStageDeficit = (
  s: SearchState,
  kind: Extract<OpKind, { readonly tag: 'serviceStage' }>,
  addNext: (k: string) => void,
): void => {
  for (const vpKey of kind.requiredPeels ?? []) {
    if ((s.stock.get(vpKey) ?? 0) < 1) {
      addNext(vpKey);
    }
  }
  if (kind.requiredToolItem !== undefined && (s.stock.get(`${ITEM_PFX}${kind.requiredToolItem}`) ?? 0) < 1) {
    addNext(`${ITEM_PFX}${kind.requiredToolItem}`);
  }
};

const propagateVehiclePeelDeficit = (
  s: SearchState,
  op: ConstructiveOp,
  kind: Extract<OpKind, { readonly tag: 'vehiclePeel' }>,
  addNext: (k: string) => void,
): void => {
  const myRem = s.stock.get(op.inputs[0]!.key) ?? 0;
  const pfx = `${VEH_PFX}${kind.vIdx}:`;
  for (const blKey of kind.blockers) {
    if (myRem < 1 || (s.stock.get(blKey) ?? 0) >= myRem) {
      addNext(`${VEH_PEEL_PFX}${kind.vIdx}:${blKey.slice(pfx.length)}`);
    }
  }
};

const propagateLockDoorDeficit = (
  s: SearchState,
  kind: Extract<OpKind, { readonly tag: 'lockDoor' }>,
  addNext: (k: string) => void,
): void => {
  if ((s.stock.get(`${ITEM_PFX}${kind.keyId}`) ?? 0) < 1) {
    addNext(`${ITEM_PFX}${kind.keyId}`);
  }
  if (furnCount(s.stock, kind.furnId) < 1) {
    addNext(`${FURN_REM_PFX}${kind.furnId}`);
    addNext(`${FURN_FIX_PFX}${kind.furnId}`);
    addNext(`${FURN_ESS_PFX}${kind.furnId}`);
  }
};

const propagateSingleBlockerQualitiesDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly furnitureId: string;
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly addNext: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, furnitureId, qualities, addNext, activeGroups, requiredChoiceVariants } = params;
  const blockerDef = env.index.registry.furniture.get(furnitureId);
  const blockerConsumesSelf = furnCount(s.stock, furnitureId) <= 1;
  for (const [q, lvl] of Object.entries(qualities ?? {})) {
    const selfProvides = (blockerDef?.workstation?.qualities[q] ?? 0) >= lvl;
    if (
      (selfProvides && blockerConsumesSelf) ||
      !stateMeetsQualityWithoutFuel({ env, s, quality: q, level: lvl, allowFuelledWithZeroDrain: false })
    ) {
      seedQualityDeficitDeps({
        env,
        s,
        q,
        lvl,
        addKey: addNext,
        activeGroups,
        requiredChoiceVariants,
        forceJointContention: selfProvides && blockerConsumesSelf,
      });
    }
  }
};

const propagateRemoveBlockerDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly kind: Extract<OpKind, { readonly tag: 'removeBlocker' }>;
  readonly addNext: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, kind, addNext, activeGroups, requiredChoiceVariants } = params;
  const { blockerIdx, blocker, work } = kind;
  const removed = s.removedBlockers.get(blockerIdx) ?? 0;
  for (const tag of blocker.exclusiveChoices ?? []) {
    if (getChoiceCount(s, tag.group, tag.variant) < (tag.minCount ?? 1) * (removed + 1)) {
      activeGroups.add(tag.group);
      requiredChoiceVariants.add(choiceCountKey(tag.group, tag.variant));
    }
  }
  for (const aboveIdx of blocker.aboveBlockers) {
    if ((s.removedBlockers.get(aboveIdx) ?? 0) <= removed) {
      addNext(`${BLK_PFX}${aboveIdx}`);
    }
  }
  if ((s.stock.get(`${FURN_REM_PFX}${blocker.furniture}`) ?? 0) < 1) {
    addNext(`${FURN_REM_PFX}${blocker.furniture}`);
    addNext(`${FURN_FIX_PFX}${blocker.furniture}`);
  }
  propagateSingleBlockerQualitiesDeficit({
    env,
    s,
    furnitureId: blocker.furniture,
    qualities: work.qualities,
    addNext,
    activeGroups,
    requiredChoiceVariants,
  });
};

const propagateRepairGenHousingDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly kind: Extract<OpKind, { readonly tag: 'repairGenHousing' }>;
  readonly addNext: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, kind, addNext, activeGroups, requiredChoiceVariants } = params;
  if (survivingPowerFurnCount(env.index, env.cone, s.stock, kind.furnId) < 1) {
    addNext(`${FURN_REM_PFX}${kind.furnId}`);
    addNext(`${FURN_FIX_PFX}${kind.furnId}`);
    addNext(`${FURN_ESS_PFX}${kind.furnId}`);
  }
  const partNeeds = countStringEntries(kind.plan.partRequirements.map((r) => r.item));
  for (const [partId, need] of partNeeds) {
    if ((s.stock.get(`${ITEM_PFX}${partId}`) ?? 0) < need) {
      addNext(`${ITEM_PFX}${partId}`);
    }
  }
  const partReqs = groupPartRequirements(kind.plan.partRequirements);
  for (const [partId, mins] of partReqs) {
    if (!stockMeetsItemConditionReqs(s, partId, mins)) {
      addNext(`${ITEM_PFX}${partId}`);
      addNext(`${REP_ITEM_PFX}${partId}`);
    }
  }
  seedMissingServiceQualities({
    env,
    s,
    partNeeds,
    partReqs,
    qualities: kind.plan.qualities,
    addSeed: addNext,
    activeGroups,
    requiredChoiceVariants,
  });
};

const propagateOpSpecialDepsDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly op: ConstructiveOp;
  readonly addNext: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, op, addNext, activeGroups, requiredChoiceVariants } = params;
  switch (op.kind.tag) {
    case 'recipe':
      propagateRecipeBookDeficit(env, s, op.kind.recipe.id, addNext);
      return;
    case 'itemRepair':
      propagateItemRepairDeficit(env, s, op.kind, addNext);
      return;
    case 'vehiclePeel':
      propagateVehiclePeelDeficit(s, op, op.kind, addNext);
      return;
    case 'firearmShot':
      propagateFirearmShotDeficit(env, s, op.kind.calibre, addNext);
      return;
    case 'serviceStage':
      propagateServiceStageDeficit(s, op.kind, addNext);
      return;
    case 'lockDoor':
      propagateLockDoorDeficit(s, op.kind, addNext);
      return;
    case 'removeBlocker':
      propagateRemoveBlockerDeficit({ env, s, kind: op.kind, addNext, activeGroups, requiredChoiceVariants });
      return;
    case 'repairGenHousing':
      propagateRepairGenHousingDeficit({ env, s, kind: op.kind, addNext, activeGroups, requiredChoiceVariants });
      return;
    default:
      return;
  }
};

const seedConeIgnitersIfMissing = (
  env: InternalEnv,
  s: SearchState,
  addSeed: (k: string) => void,
  excludeSelfItemId?: string,
): void => {
  if (availableStateIgniterCycles(env.index, s, excludeSelfItemId) >= 1) {
    return;
  }
  for (const igId of env.index.igniterItems) {
    if (env.cone.coneItems.has(igId)) {
      addSeed(`${ITEM_PFX}${igId}`);
    }
  }
};

const seedFirestarterIgnitersForLiquid = (
  env: InternalEnv,
  s: SearchState,
  liq: string,
  addSeed: (k: string) => void,
): void => {
  for (const v of reachableVesselsForLiquid(env.index, env.state, liq)) {
    const def = env.index.registry.items.get(v);
    if (isLiquidFuelLight(def) && def!.light!.liquidFuel!.accepts.includes(liq) && lightNeedsFirestarter(def)) {
      seedConeIgnitersIfMissing(env, s, addSeed, v);
      return;
    }
  }
};

const seedCompetingPourableDrainDeficits = (
  env: InternalEnv,
  s: SearchState,
  liq: string,
  addKey: (k: string) => void,
): void => {
  const { index, state } = env;
  for (const v of reachableVesselsForLiquid(index, state, liq)) {
    const vessel = index.registry.items.get(v)?.vessel;
    if (vessel?.pour === undefined) {
      continue;
    }
    for (const [otherLiq, vol] of s.pourableLiquids) {
      if (
        otherLiq !== liq &&
        vol > EPSILON &&
        Number.isFinite(vol) &&
        (vessel.accepts === 'any' || vessel.accepts.includes(otherLiq))
      ) {
        addKey(`${DRAIN_LIQ_PFX}${otherLiq}`);
        seedFirestarterIgnitersForLiquid(env, s, otherLiq, addKey);
      }
    }
    for (const entry of effectiveReplenishingFilledPourableEntries(env, v)) {
      addKey(`${DRAIN_LIQ_PFX}${entry.liquid}`);
      seedFirestarterIgnitersForLiquid(env, s, entry.liquid, addKey);
    }
  }
};

const propagateMissingQualityProviders = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly addNext: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, qualities, addNext, activeGroups, requiredChoiceVariants } = params;
  for (const [q, lvl] of Object.entries(qualities ?? {})) {
    if (stateMeetsQualityWithoutFuel({ env, s, quality: q, level: lvl, allowFuelledWithZeroDrain: false })) {
      continue;
    }
    seedQualityDeficitDeps({ env, s, q, lvl, addKey: addNext, activeGroups, requiredChoiceVariants });
  }
};

const seedEmbeddedDonorVesselFillDeficits = (s: SearchState, liq: string, addNext: (k: string) => void): void => {
  for (const d of s.embeddedDonors) {
    if (d.remainingCount > 0 && d.vesselFill !== undefined && d.liquids.some((l) => l.liquid === liq)) {
      addNext(`${DRAIN_LIQ_PFX}${d.vesselFill.liquid}`);
      if (d.vesselFill.broken) {
        addNext(`${REP_ITEM_PFX}${d.item}`);
      }
    }
  }
};

const seedSealedReceiverDrainDeficits = (
  env: InternalEnv,
  s: SearchState,
  liq: string,
  addNext: (k: string) => void,
): void => {
  if (env.cone.embeddedDonorItems.size === 0) {
    return;
  }
  const { index, state } = env;
  for (const v of reachableVesselsForLiquid(index, state, liq)) {
    const vessel = index.registry.items.get(v)?.vessel;
    if (!vessel || vessel.pour !== undefined || looseServiceableNonSealedCopies(env, s, v) >= 1) {
      continue;
    }
    for (const sfv of s.sealedFilledVessels) {
      if (sfv.item === v && sfv.remainingCount > 0 && sfv.liquid !== liq) {
        addNext(`${DRAIN_LIQ_PFX}${sfv.liquid}`);
        seedFirestarterIgnitersForLiquid(env, s, sfv.liquid, addNext);
      }
    }
    if (vessel.initialContents.kind === 'filled' && vessel.initialContents.liquid !== liq) {
      addNext(`${DRAIN_LIQ_PFX}${vessel.initialContents.liquid}`);
      seedFirestarterIgnitersForLiquid(env, s, vessel.initialContents.liquid, addNext);
    }
  }
};

const propagateLiquidDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly liq: string;
  readonly addNext: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, liq, addNext, activeGroups, requiredChoiceVariants } = params;
  const { index, state, cone } = env;
  for (const embItem of cone.embeddedDonorItems) {
    if ((s.stock.get(`${ITEM_PFX}${embItem}`) ?? 0) < 1) {
      addNext(`${ITEM_PFX}${embItem}`);
    }
    const def = index.registry.items.get(embItem);
    propagateMissingQualityProviders({
      env,
      s,
      qualities: def?.disassembly?.qualities,
      addNext,
      activeGroups,
      requiredChoiceVariants,
    });
  }
  seedEmbeddedDonorVesselFillDeficits(s, liq, addNext);
  seedSealedReceiverDrainDeficits(env, s, liq, addNext);
  if (!stateHasServiceablePourableVessel(env, s, liq) && accessibleVehicleTankLiquidForLiquid(env, s, liq) > EPSILON) {
    seedPourableVesselsForLiquid(env, liq, addNext);
    seedCompetingPourableDrainDeficits(env, s, liq, addNext);
  }
  if (stateHasFillableVessel(index, s, liq)) {
    return;
  }
  for (const v of [...(index.fillableVesselsByLiquid.get(liq) ?? []), ...index.anyFillableVessels]) {
    if (state.items.has(v)) {
      addNext(`${ITEM_PFX}${v}`);
    }
  }
};

const collectActiveBudgetsForDeficit = (
  env: InternalEnv,
  deficitIndex: RecipeDeficitIndex,
  distByKey: ReadonlyMap<string, number>,
  needDamagedTarget: boolean,
): Set<string> => {
  const activeBudgets = new Set<string>();
  const bQueue: string[] = [];
  const enqueueBudget = (bId: string) => {
    if (!activeBudgets.has(bId)) {
      activeBudgets.add(bId);
      bQueue.push(bId);
    }
  };
  for (const k of distByKey.keys()) {
    for (const bId of deficitIndex.budgetsByKey.get(k) ?? []) {
      enqueueBudget(bId);
    }
  }
  if (needDamagedTarget) {
    for (const itemId of env.cone.coneDamagedItems) {
      for (const bId of deficitIndex.damagedItemBudgets.get(itemId) ?? []) {
        enqueueBudget(bId);
      }
    }
  }
  let bHead = 0;
  while (bHead < bQueue.length) {
    const bId = bQueue[bHead]!;
    bHead += 1;
    for (const parentId of deficitIndex.budgetParents.get(bId) ?? []) {
      enqueueBudget(parentId);
    }
  }
  return activeBudgets;
};

const enqueueDamagedTargetGroups = (
  cone: ConeData,
  deficitIndex: RecipeDeficitIndex,
  enqueueGroup: (gId: string) => void,
): void => {
  for (const itemId of cone.coneDamagedItems) {
    for (const gId of deficitIndex.damagedItemGroups.get(itemId) ?? []) {
      enqueueGroup(gId);
    }
  }
  for (const furnId of cone.coneDamagedFurniture) {
    for (const gId of deficitIndex.damagedFurnGroups.get(furnId) ?? []) {
      enqueueGroup(gId);
    }
  }
};

const enqueueAncestorIds = (
  parentsById: ReadonlyMap<string, readonly string[]>,
  queue: string[],
  enqueue: (id: string) => void,
): void => {
  let head = 0;
  while (head < queue.length) {
    const id = queue[head]!;
    head += 1;
    for (const parentId of parentsById.get(id) ?? []) {
      enqueue(parentId);
    }
  }
};

const collectActiveGroupsForDeficit = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly distByKey: ReadonlyMap<string, number>;
  readonly activeBudgets: ReadonlySet<string>;
  readonly activeGroups: Set<string>;
  readonly needDamagedTarget: boolean;
}): void => {
  const { env, deficitIndex, distByKey, activeBudgets, activeGroups, needDamagedTarget } = params;
  const gQueue: string[] = [...activeGroups];
  const enqueueGroup = (gId: string) => {
    if (!activeGroups.has(gId)) {
      activeGroups.add(gId);
      gQueue.push(gId);
    }
  };
  for (const k of distByKey.keys()) {
    for (const gId of deficitIndex.groupsByKey.get(k) ?? []) {
      enqueueGroup(gId);
    }
  }
  for (const bId of activeBudgets) {
    for (const gId of deficitIndex.groupsByBudget.get(bId) ?? []) {
      enqueueGroup(gId);
    }
  }
  if (needDamagedTarget) {
    enqueueDamagedTargetGroups(env.cone, deficitIndex, enqueueGroup);
  }
  enqueueAncestorIds(deficitIndex.groupParents, gQueue, enqueueGroup);
};

const propagateDeficitBackward = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly s: SearchState;
  readonly distByKey: Map<string, number>;
  readonly queue: string[];
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
  readonly needDamagedTarget: boolean;
  readonly alwaysPropagateInputs?: boolean | undefined;
}): RecipeDeficit => {
  const {
    env,
    deficitIndex,
    s,
    distByKey,
    queue,
    activeGroups,
    requiredChoiceVariants,
    needDamagedTarget,
    alwaysPropagateInputs = false,
  } = params;
  const addKey = (k: string, d: number) => {
    const prev = distByKey.get(k);
    if (prev === undefined || d < prev) {
      distByKey.set(k, d);
      queue.push(k);
    }
  };

  let qHead = 0;
  while (qHead < queue.length) {
    const k = queue[qHead]!;
    qHead += 1;
    const nextDist = distByKey.get(k)! + 1;
    const addNext = (nk: string) => addKey(nk, nextDist);
    for (const op of deficitIndex.opsByOutputKey.get(k) ?? []) {
      const opQualEntries = op.qualities ? Object.entries(op.qualities) : undefined;
      propagateOpInputsDeficit({
        env,
        s,
        op,
        hasQualities: Boolean(opQualEntries?.length),
        nextDist,
        alwaysPropagateInputs,
        addKey,
      });
      propagateOpWorkstationAndQualitiesDeficit({
        env,
        s,
        op,
        opQualEntries,
        nextDist,
        addKey,
        activeGroups,
        requiredChoiceVariants,
      });
      propagateOpSpecialDepsDeficit({ env, s, op, addNext, activeGroups, requiredChoiceVariants });
    }
    if (k.startsWith(LIQ_PFX)) {
      propagateLiquidDeficit({
        env,
        s,
        liq: k.slice(LIQ_PFX.length),
        addNext,
        activeGroups,
        requiredChoiceVariants,
      });
    }
  }

  const activeBudgets = collectActiveBudgetsForDeficit(env, deficitIndex, distByKey, needDamagedTarget);
  collectActiveGroupsForDeficit({ env, deficitIndex, distByKey, activeBudgets, activeGroups, needDamagedTarget });
  return {
    distByKey,
    activeBudgets,
    activeGroups,
    requiredChoiceVariants,
    needDamagedTarget,
    budgetScoreMemo: new Map(),
  };
};

const accumulateDamagedBinsUpper = (
  bins: readonly DamagedItemBin[],
): {
  readonly finiteDamaged: number;
  readonly hasInfDamaged: boolean;
  readonly sumCond: number;
  readonly maxInfCond: number;
  readonly closedBonus: number;
} => {
  let finiteDamaged = 0;
  let hasInfDamaged = false;
  let sumCond = 0;
  let maxInfCond = 0;
  let closedBonus = 0;
  for (const b of bins) {
    const upper = binUpperCondition(b);
    const incBonus = binMaxInclusive(b) ? 1e-6 : 0;
    if (b.count === Number.POSITIVE_INFINITY) {
      hasInfDamaged = true;
      maxInfCond = Math.max(maxInfCond, upper);
      closedBonus += incBonus;
    } else {
      finiteDamaged += b.count;
      sumCond += b.count * upper;
      closedBonus += b.count * incBonus;
    }
  }
  return { finiteDamaged, hasInfDamaged, sumCond, maxInfCond, closedBonus };
};

const sumUpperItemCondition = (s: SearchState, itemId: string): number => {
  const total = s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0;
  if (total <= 0) {
    return 0;
  }
  const bins = (s.damagedItems.get(itemId) ?? []).filter((b) => b.count > 0);
  if (bins.length === 0) {
    return total;
  }
  const { finiteDamaged, hasInfDamaged, sumCond, maxInfCond, closedBonus } = accumulateDamagedBinsUpper(bins);
  if (total === Number.POSITIVE_INFINITY) {
    return hasInfDamaged ? maxInfCond + sumCond + closedBonus : Number.POSITIVE_INFINITY;
  }
  return Math.max(0, total - finiteDamaged) + sumCond + closedBonus;
};

const vehiclePeelKeyShowsProgress = (cur: SearchState, cand: SearchState, k: string): boolean => {
  if ((cand.stock.get(k) ?? 0) > (cur.stock.get(k) ?? 0) + EPSILON) {
    return true;
  }
  const vKey = `${VEH_PFX}${k.slice(VEH_PEEL_PFX.length)}`;
  return (cand.stock.get(vKey) ?? 0) < (cur.stock.get(vKey) ?? 0) - EPSILON;
};

const freedSealedEmptyIncreasedForLiquid = (cur: SearchState, cand: SearchState, liq: string): boolean => {
  for (const [vId, cnt] of cand.freedSealedEmpty) {
    if (cnt <= (cur.freedSealedEmpty.get(vId) ?? 0) + EPSILON) {
      continue;
    }
    if (cur.sealedFilledVessels.some((sfv) => sfv.item === vId && sfv.liquid === liq && sfv.remainingCount > 0)) {
      return true;
    }
  }
  return false;
};

const drainLiquidKeyShowsProgress = (cur: SearchState, cand: SearchState, liq: string): boolean =>
  sealedLiquidTotal(cand, liq) < sealedLiquidTotal(cur, liq) - EPSILON ||
  (cand.pourableLiquids.get(liq) ?? 0) < (cur.pourableLiquids.get(liq) ?? 0) - EPSILON ||
  (cand.vehicleTankLiquids.get(liq) ?? 0) < (cur.vehicleTankLiquids.get(liq) ?? 0) - EPSILON ||
  (cand.drainedReplenishingLiquid.get(liq) ?? 0) > (cur.drainedReplenishingLiquid.get(liq) ?? 0) + EPSILON ||
  freedSealedEmptyIncreasedForLiquid(cur, cand, liq) ||
  cand.repairedGenFurniture.size > cur.repairedGenFurniture.size;

const keyShowsDeficitProgress = (cur: SearchState, cand: SearchState, k: string): boolean => {
  if (k.startsWith(VEH_PEEL_PFX)) {
    return vehiclePeelKeyShowsProgress(cur, cand, k);
  }
  if (k.startsWith(REP_ITEM_PFX)) {
    const itemId = k.slice(REP_ITEM_PFX.length);
    return (
      sumUpperItemCondition(cand, itemId) > sumUpperItemCondition(cur, itemId) + EPSILON ||
      cand.repairedBrokenFilled.size > cur.repairedBrokenFilled.size
    );
  }
  if (k.startsWith(BLK_PFX)) {
    const bIdx = Number(k.slice(BLK_PFX.length));
    return (cand.removedBlockers.get(bIdx) ?? 0) > (cur.removedBlockers.get(bIdx) ?? 0);
  }
  if (k.startsWith(DRAIN_LIQ_PFX)) {
    return drainLiquidKeyShowsProgress(cur, cand, k.slice(DRAIN_LIQ_PFX.length));
  }
  return (cand.stock.get(k) ?? 0) > (cur.stock.get(k) ?? 0) + EPSILON;
};

const scoreStockDeficitProgress = (
  cur: SearchState,
  cand: SearchState,
  distByKey: ReadonlyMap<string, number>,
): number => {
  let score = 0;
  for (const [k, d] of distByKey) {
    if (keyShowsDeficitProgress(cur, cand, k)) {
      score += 100 / (1 + d);
    }
  }
  return score;
};

const scoreChoiceDeficitProgress = (
  cur: SearchState,
  cand: SearchState,
  requiredChoiceVariants: ReadonlySet<string>,
): number => {
  let score = 0;
  for (const [k, v] of cand.committedChoiceCounts) {
    if (v > (cur.committedChoiceCounts.get(k) ?? 0)) {
      score += requiredChoiceVariants.has(k) ? 250 : 1;
    }
  }
  return score;
};

const totalDamagedBinCount = (bins: readonly DamagedItemBin[] | undefined): number => {
  let total = 0;
  for (const b of bins ?? []) {
    if (b.count === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += b.count;
  }
  return total;
};

const scoreDamagedDeficitProgress = (cur: SearchState, cand: SearchState): number => {
  let score = 0;
  for (const [itemId, bins] of cand.damagedItems) {
    if (totalDamagedBinCount(bins) > totalDamagedBinCount(cur.damagedItems.get(itemId))) {
      score += 100;
    }
  }
  return score;
};

const scoreDeficitProgress = (cur: SearchState, cand: SearchState, deficit: RecipeDeficit): number => {
  let score = scoreStockDeficitProgress(cur, cand, deficit.distByKey);
  if (deficit.needDamagedTarget) {
    score += scoreDamagedDeficitProgress(cur, cand);
  }
  for (const bId of deficit.activeBudgets) {
    if ((cand.rolls.get(bId) ?? 0) > (cur.rolls.get(bId) ?? 0)) {
      score += 20;
    }
  }
  for (const gId of deficit.activeGroups) {
    if ((cand.pendingGroupCounts.get(gId) ?? 0) > (cur.pendingGroupCounts.get(gId) ?? 0)) {
      score += 15;
    }
  }
  return score + scoreChoiceDeficitProgress(cur, cand, deficit.requiredChoiceVariants);
};

const scoreHousingSlotsForDeficit = (
  env: InternalEnv,
  furnId: string,
  distByKey: ReadonlyMap<string, number>,
): number => {
  if (!env.cone.housingFurniture.has(furnId)) {
    return 0;
  }
  const bp = env.index.partBlueprintByFurniture.get(furnId);
  if (!bp) {
    return 0;
  }
  let score = 0;
  for (const sl of bp.slots) {
    const sd = distByKey.get(`${SLOT_PFX}${furnId}:${sl.id}`);
    if (sd !== undefined) {
      score += 100 / (1 + sd);
    }
  }
  if ((bp.failure?.among.length ?? 0) >= 2) {
    const fd = distByKey.get(`${HOUSING_FAIL_PFX}${furnId}`);
    if (fd !== undefined) {
      score += 100 / (1 + fd);
    }
    const id = distByKey.get(`${HOUSING_INTACT_PFX}${furnId}`);
    if (id !== undefined) {
      score += 100 / (1 + id);
    }
  }
  return score;
};

const scoreVariantFurnitureForDeficit = (
  env: InternalEnv,
  v: PlacementVariantDelta,
  distByKey: ReadonlyMap<string, number>,
): number => {
  let score = 0;
  for (const f of v.removableFurniture) {
    const d = distByKey.get(`${FURN_REM_PFX}${f.furniture}`);
    if (d !== undefined) {
      score += 100 / (1 + d);
    }
    score += scoreHousingSlotsForDeficit(env, f.furniture, distByKey);
  }
  for (const f of v.fixedFurniture) {
    const d = Math.min(
      distByKey.get(`${FURN_FIX_PFX}${f.furniture}`) ?? Number.POSITIVE_INFINITY,
      distByKey.get(`${FURN_ESS_PFX}${f.furniture}`) ?? Number.POSITIVE_INFINITY,
    );
    if (d < Number.POSITIVE_INFINITY) {
      score += 100 / (1 + d);
    }
    score += scoreHousingSlotsForDeficit(env, f.furniture, distByKey);
  }
  return score;
};

const scorePrefixedIdsForDeficit = (
  prefix: string,
  ids: Iterable<string>,
  distByKey: ReadonlyMap<string, number>,
): number => {
  let score = 0;
  for (const id of ids) {
    const d = distByKey.get(`${prefix}${id}`);
    if (d !== undefined) {
      score += 100 / (1 + d);
    }
  }
  return score;
};

const scoreVariantStockForDeficit = (v: PlacementVariantDelta, distByKey: ReadonlyMap<string, number>): number =>
  scorePrefixedIdsForDeficit(
    ITEM_PFX,
    v.items.map((e) => e.item),
    distByKey,
  ) +
  scorePrefixedIdsForDeficit(
    LIQ_PFX,
    v.liquids.map((l) => l.liquid),
    distByKey,
  ) +
  scorePrefixedIdsForDeficit(
    BOARD_PFX,
    v.boardings.map((b) => b.boarding),
    distByKey,
  ) +
  scorePrefixedIdsForDeficit(LOCK_PFX, v.doorLocks, distByKey) +
  scorePrefixedIdsForDeficit(LOCKFURN_PFX, v.lockedDoorFurniture, distByKey) +
  scorePrefixedIdsForDeficit(LOCKKEYED_PFX, v.lockedKeyedDoors ?? [], distByKey) +
  scorePrefixedIdsForDeficit(UKDOOR_PFX, v.unlockedKeyedDoors, distByKey) +
  scorePrefixedIdsForDeficit(BLOCK_PFX, v.blocks, distByKey) +
  scorePrefixedIdsForDeficit(
    ACTOR_PFX,
    v.actorTypes.map((a) => a.actor),
    distByKey,
  );

const scoreEmbeddedDonorLiquidsForDeficit = (
  donors: readonly { readonly donor: { readonly liquids: readonly { readonly liquid: string }[] } }[] | undefined,
  distByKey: ReadonlyMap<string, number>,
): number => {
  let score = 0;
  for (const emb of donors ?? []) {
    for (const l of emb.donor.liquids) {
      const d = distByKey.get(`${LIQ_PFX}${l.liquid}`);
      if (d !== undefined) {
        score += 80 / (1 + d);
      }
    }
  }
  return score;
};

const scoreBrokenFilledVesselLiquidsForDeficit = (
  entries: readonly BrokenFilledVesselEntry[] | undefined,
  distByKey: ReadonlyMap<string, number>,
): number => {
  let score = 0;
  for (const bfv of entries ?? []) {
    const d = distByKey.get(`${LIQ_PFX}${bfv.liquid}`);
    if (d !== undefined) {
      score += 80 / (1 + d);
    }
  }
  return score;
};

const scoreVariantDamageAndDonorsForDeficit = (
  env: InternalEnv,
  v: PlacementVariantDelta,
  deficit: RecipeDeficit,
): number => {
  const { distByKey, needDamagedTarget } = deficit;
  let score =
    scoreEmbeddedDonorLiquidsForDeficit(v.embeddedDonors, distByKey) +
    scoreBrokenFilledVesselLiquidsForDeficit(v.brokenFilledVessels, distByKey);
  if (!needDamagedTarget) {
    return score;
  }
  const { cone } = env;
  for (const dmg of v.damagedItems) {
    if (cone.coneDamagedItems.has(dmg.item)) {
      score += 120;
    }
  }
  for (const dmg of v.damagedFurniture) {
    if (cone.coneDamagedFurniture.has(dmg.furniture)) {
      score += 120;
    }
  }
  return score;
};

const scoreOptionDamageAndDonorsForDeficit = (
  env: InternalEnv,
  opt: LootRollOption,
  deficit: RecipeDeficit,
): number => {
  const { distByKey, needDamagedTarget } = deficit;
  let score =
    scoreEmbeddedDonorLiquidsForDeficit(opt.embeddedDonors, distByKey) +
    scoreBrokenFilledVesselLiquidsForDeficit(opt.brokenFilledVessels, distByKey);
  if (!needDamagedTarget) {
    return score;
  }
  for (const dmg of opt.damagedItems ?? []) {
    if (env.cone.coneDamagedItems.has(dmg.item)) {
      score += 120;
    }
  }
  for (const a of opt.actorTypes ?? []) {
    const d = distByKey.get(`${ACTOR_PFX}${a}`);
    if (d !== undefined) {
      score += 100 / (1 + d);
    }
  }
  return score;
};

const scoreBudgetForDeficit = (
  env: InternalEnv,
  bId: string,
  deficit: RecipeDeficit,
  visiting: Set<string>,
): number => {
  const cached = deficit.budgetScoreMemo.get(bId);
  if (cached !== undefined) {
    return cached;
  }
  if (!deficit.activeBudgets.has(bId) || visiting.has(bId)) {
    return 0;
  }
  const ref = env.relevantBudgets.get(bId);
  if (!ref || ref.options.length === 0) {
    deficit.budgetScoreMemo.set(bId, 0);
    return 0;
  }
  visiting.add(bId);
  let best = 0;
  for (const opt of ref.options) {
    const sc = scoreOptionForDeficit(env, opt, deficit, visiting);
    if (sc > best) {
      best = sc;
    }
  }
  visiting.delete(bId);
  if (visiting.size === 0) {
    deficit.budgetScoreMemo.set(bId, best);
  }
  return best;
};

const scoreOptionForDeficit = (
  env: InternalEnv,
  opt: LootRollOption,
  deficit: RecipeDeficit,
  visiting?: Set<string>,
): number => {
  const { distByKey } = deficit;
  let score = scoreOptionDamageAndDonorsForDeficit(env, opt, deficit);
  for (const e of opt.items) {
    const d = distByKey.get(`${ITEM_PFX}${e.item}`);
    if (d !== undefined) {
      score += 100 / (1 + d);
    }
  }
  for (const l of opt.liquids) {
    const d = distByKey.get(`${LIQ_PFX}${l.liquid}`);
    if (d !== undefined) {
      score += 100 / (1 + d);
    }
  }
  if (opt.subRolls.length > 0) {
    const seen = visiting ?? new Set<string>();
    for (const sub of opt.subRolls) {
      const subScore = scoreBudgetForDeficit(env, sub.budgetId, deficit, seen);
      if (subScore > 0) {
        score += 0.7 * subScore;
      }
    }
  }
  return score;
};

const scoreVariantVehiclesForDeficit = (
  env: InternalEnv,
  v: PlacementVariantDelta,
  distByKey: ReadonlyMap<string, number>,
): number => {
  let score = 0;
  for (const ve of v.vehicles) {
    if (!(ve.count > 0 && env.cone.coneVehicleSpecs.has(ve.specKey))) {
      continue;
    }
    const vIdx = env.world.vehicleIdxBySpecKey.get(ve.specKey);
    if (vIdx === undefined) {
      continue;
    }
    const voDist = distByKey.get(`${VEH_OUTCOME_PFX}${vIdx}`);
    if (voDist !== undefined) {
      score += 100 / (1 + voDist);
    }
    for (const fit of cachedVehicleFittingPlan(env.index, env.world.vehicles[vIdx]!)) {
      const d = distByKey.get(`${VEH_PFX}${vIdx}:${fit.id}`);
      if (d !== undefined) {
        score += 100 / (1 + d);
      }
    }
  }
  return score;
};

const scoreVariantForDeficit = (params: {
  readonly env: InternalEnv;
  readonly gId: string;
  readonly vIdx: number;
  readonly v: PlacementVariantDelta;
  readonly deficit: RecipeDeficit;
}): number => {
  const { env, gId, vIdx, v, deficit } = params;
  let score = deficit.requiredChoiceVariants.has(choiceCountKey(gId, vIdx)) ? 250 : 0;
  score += scoreVariantStockForDeficit(v, deficit.distByKey);
  score += scoreVariantFurnitureForDeficit(env, v, deficit.distByKey);
  score += scoreVariantVehiclesForDeficit(env, v, deficit.distByKey);
  score += scoreVariantDamageAndDonorsForDeficit(env, v, deficit);
  for (const r of v.lootRolls) {
    const subScore = scoreBudgetForDeficit(env, r.budgetId, deficit, new Set());
    if (subScore > 0) {
      score += 0.7 * subScore;
    }
  }
  for (const c of v.childGroups) {
    if (deficit.activeGroups.has(c)) {
      score += 15;
    }
  }
  if (env.cone.trackedChoiceGroups.has(gId)) {
    score += 1 + (vIdx >= 0 ? 0.001 : 0);
  }
  return score;
};

const expandSingleVariantPick = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly gId: string;
  readonly rem: number;
  readonly pv: ProjectedVariant;
  readonly cap: number;
  readonly greedyOnly: boolean;
  readonly batchGreedy?: boolean | undefined;
}): SearchState[] => {
  const { env, s, gId, rem, pv, cap, greedyOnly, batchGreedy = false } = params;
  const out: SearchState[] = [];
  if (greedyOnly) {
    const take = batchGreedy ? Math.min(rem, cap) : 1;
    const next = cloneWithChoiceGroupTake({ env, s, gId, rem, pv, take });
    if (next) {
      out.push(next);
    }
    return out;
  }
  const maxTake = Math.min(rem, cap);
  if (maxTake >= 2) {
    const batch = cloneWithChoiceGroupTake({ env, s, gId, rem, pv, take: maxTake });
    if (batch) {
      out.push(batch);
    }
  }
  const single = cloneWithChoiceGroupTake({ env, s, gId, rem, pv, take: 1 });
  if (single) {
    out.push(single);
  }
  return out;
};

const scoreActiveDeficitGroup = (
  env: InternalEnv,
  cur: SearchState,
  deficit: RecipeDeficit,
  gId: string,
):
  | {
      readonly gId: string;
      readonly rem: number;
      readonly topScore: number;
      readonly scored: readonly { readonly pv: ProjectedVariant; readonly cap: number; readonly sc: number }[];
    }
  | undefined => {
  const rem = cur.pendingGroupCounts.get(gId) ?? 0;
  const ref = rem > 0 ? env.relevantGroups.get(gId) : undefined;
  if (!ref) {
    return undefined;
  }
  const scored: { readonly pv: ProjectedVariant; readonly cap: number; readonly sc: number }[] = [];
  for (const pv of ref.variants) {
    const cap = remainingVariantCap(cur, ref.group, pv.variantIdx);
    if (cap >= 1) {
      scored.push({ pv, cap, sc: scoreVariantForDeficit({ env, gId, vIdx: pv.variantIdx, v: pv.variant, deficit }) });
    }
  }
  if (scored.length === 0) {
    return undefined;
  }
  scored.sort((a, b) => b.sc - a.sc);
  return { gId, rem, topScore: scored[0]!.sc, scored };
};

const pickBestDeficitGroup = (params: {
  readonly env: InternalEnv;
  readonly cur: SearchState;
  readonly deficit: RecipeDeficit;
  readonly greedyOnly?: boolean | undefined;
  readonly batchGreedy?: boolean | undefined;
}): { readonly gId: string; readonly topScore: number; readonly children: SearchState[] } | undefined => {
  const { env, cur, deficit, greedyOnly = false, batchGreedy = false } = params;
  const candidateIds =
    deficit.activeGroups.size <= cur.pendingGroupCounts.size
      ? deficit.activeGroups
      : [...cur.pendingGroupCounts.keys()].filter((gId) => deficit.activeGroups.has(gId));
  let best: ReturnType<typeof scoreActiveDeficitGroup>;
  for (const gId of candidateIds) {
    const cand = scoreActiveDeficitGroup(env, cur, deficit, gId);
    if (cand && (!best || cand.topScore > best.topScore)) {
      best = cand;
    }
  }
  if (!best) {
    return undefined;
  }
  const children: SearchState[] = [];
  for (const entry of best.scored) {
    children.push(
      ...expandSingleVariantPick({
        env,
        s: cur,
        gId: best.gId,
        rem: best.rem,
        pv: entry.pv,
        cap: entry.cap,
        greedyOnly,
        batchGreedy,
      }),
    );
    if (greedyOnly && children.length > 0) {
      break;
    }
  }
  return children.length > 0 ? { gId: best.gId, topScore: best.topScore, children } : undefined;
};

const expandSingleOptionPick = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly bId: string;
  readonly rolls: number;
  readonly opt: LootRollOption;
  readonly greedyOnly: boolean;
  readonly batchGreedy?: boolean | undefined;
}): SearchState[] => {
  const { env, s, bId, rolls, opt, greedyOnly, batchGreedy = false } = params;
  if (greedyOnly) {
    const take = batchGreedy ? rolls : 1;
    return [cloneWithBudgetRollTake({ env, s, bId, rolls, opt, take })];
  }
  const out: SearchState[] = [];
  if (rolls >= 2) {
    out.push(cloneWithBudgetRollTake({ env, s, bId, rolls, opt, take: rolls }));
  }
  out.push(cloneWithBudgetRollTake({ env, s, bId, rolls, opt, take: 1 }));
  return out;
};

const scoreActiveDeficitBudget = (
  env: InternalEnv,
  cur: SearchState,
  deficit: RecipeDeficit,
  bId: string,
):
  | {
      readonly bId: string;
      readonly rolls: number;
      readonly topScore: number;
      readonly scored: readonly { readonly opt: LootRollOption; readonly sc: number }[];
    }
  | undefined => {
  const rolls = cur.rolls.get(bId) ?? 0;
  const ref = rolls > 0 ? env.relevantBudgets.get(bId) : undefined;
  if (!ref || ref.options.length === 0) {
    return undefined;
  }
  const scored = ref.options.map((opt) => ({ opt, sc: scoreOptionForDeficit(env, opt, deficit) }));
  scored.sort((a, b) => b.sc - a.sc);
  return { bId, rolls, topScore: scored[0]!.sc, scored };
};

const pickBestDeficitBudget = (params: {
  readonly env: InternalEnv;
  readonly cur: SearchState;
  readonly deficit: RecipeDeficit;
  readonly greedyOnly?: boolean | undefined;
  readonly batchGreedy?: boolean | undefined;
}): { readonly bId: string; readonly topScore: number; readonly children: SearchState[] } | undefined => {
  const { env, cur, deficit, greedyOnly = false, batchGreedy = false } = params;
  const candidateIds =
    deficit.activeBudgets.size <= cur.rolls.size
      ? deficit.activeBudgets
      : [...cur.rolls.keys()].filter((bId) => deficit.activeBudgets.has(bId));
  let best: ReturnType<typeof scoreActiveDeficitBudget>;
  for (const bId of candidateIds) {
    const cand = scoreActiveDeficitBudget(env, cur, deficit, bId);
    if (cand && (!best || cand.topScore > best.topScore)) {
      best = cand;
    }
  }
  if (!best) {
    return undefined;
  }
  const children: SearchState[] = [];
  for (const entry of best.scored) {
    children.push(
      ...expandSingleOptionPick({
        env,
        s: cur,
        bId: best.bId,
        rolls: best.rolls,
        opt: entry.opt,
        greedyOnly,
        batchGreedy,
      }),
    );
    if (greedyOnly && children.length > 0) {
      break;
    }
  }
  return children.length > 0 ? { bId: best.bId, topScore: best.topScore, children } : undefined;
};

const collectDeficitCandidateOps = (
  deficitIndex: RecipeDeficitIndex,
  distByKey: ReadonlyMap<string, number>,
): Set<ConstructiveOp> => {
  const candidateOps = new Set<ConstructiveOp>();
  for (const k of distByKey.keys()) {
    for (const op of deficitIndex.contestedOpsByOutputKey.get(k) ?? []) {
      candidateOps.add(op);
    }
  }
  return candidateOps;
};

const collectOrderedDeficitOps = (
  deficitIndex: RecipeDeficitIndex,
  distByKey: ReadonlyMap<string, number>,
): { readonly op: ConstructiveOp; readonly bestDist: number }[] => {
  const candidateOps = new Map<ConstructiveOp, number>();
  for (const [k, d] of distByKey) {
    for (const op of deficitIndex.contestedOpsByOutputKey.get(k) ?? []) {
      const prev = candidateOps.get(op);
      if (prev === undefined || d < prev) {
        candidateOps.set(op, d);
      }
    }
  }
  return [...candidateOps.entries()]
    .map(([op, bestDist]) => ({ op, bestDist }))
    .sort((a, b) => a.bestDist - b.bestDist);
};

// ---- Public API 1: solveConstructiveMaxTarget ----

const hasReplenishingTarget = (query: ConstructiveQuery): boolean => {
  for (const itemId of query.itemWeights?.keys() ?? []) {
    if (query.state.replenishingItems.has(itemId)) {
      return true;
    }
  }
  const replLiqs = query.transferableLiquidsOnly
    ? (query.state.replenishingPourableLiquids ?? query.state.replenishingLiquids)
    : query.state.replenishingLiquids;
  for (const liq of query.liquidWeights?.keys() ?? []) {
    if (replLiqs.has(liq)) {
      return true;
    }
  }
  return false;
};

const seedMaxTargetPourableVessels = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly liq: string;
  readonly distByKey: Map<string, number>;
  readonly queue: string[];
}): void => {
  const { env, s, liq, distByKey, queue } = params;
  if (stateHasServiceablePourableVessel(env, s, liq)) {
    return;
  }
  const addZero = (k: string): void => {
    if (!distByKey.has(k)) {
      distByKey.set(k, 0);
      queue.push(k);
    }
  };
  for (const v of reachableVesselsForLiquid(env.index, env.state, liq)) {
    if (env.index.registry.items.get(v)?.vessel?.pour !== undefined) {
      addZero(`${ITEM_PFX}${v}`);
    }
  }
  seedCompetingPourableDrainDeficits(env, s, liq, addZero);
};

const computeMaxTargetDeficit = (env: InternalEnv, deficitIndex: RecipeDeficitIndex, s: SearchState): RecipeDeficit => {
  const distByKey = new Map<string, number>();
  const queue: string[] = [];
  for (const k of env.cone.targetWeights.keys()) {
    distByKey.set(k, 0);
    queue.push(k);
    if (env.transferableLiquidsOnly && k.startsWith(LIQ_PFX)) {
      seedMaxTargetPourableVessels({ env, s, liq: k.slice(LIQ_PFX.length), distByKey, queue });
    }
  }
  return propagateDeficitBackward({
    env,
    deficitIndex,
    s,
    distByKey,
    queue,
    activeGroups: new Set(),
    requiredChoiceVariants: new Set(),
    needDamagedTarget: false,
    alwaysPropagateInputs: true,
  });
};

const maxTargetNeedsPourableOffload = (env: InternalEnv, cur: SearchState): boolean => {
  if (getConeReplenishingFilledPourableItems(env).length > 0) {
    return true;
  }
  if (!env.transferableLiquidsOnly) {
    return false;
  }
  for (const key of env.cone.targetWeights.keys()) {
    if (!key.startsWith(LIQ_PFX)) {
      continue;
    }
    const liq = key.slice(LIQ_PFX.length);
    if (
      accessibleVehicleTankLiquidForLiquid(env, cur, liq) > EPSILON &&
      !hasUnoccupiedPourableVesselInState(env, cur, liq)
    ) {
      return true;
    }
  }
  return false;
};

const pickMaxTargetDirectGainStep = (
  env: InternalEnv,
  cur: SearchState,
  contestedOps: readonly ConstructiveOp[],
  best: number,
): SearchState | undefined => {
  let nextBestState: SearchState | undefined;
  let nextBestGain = Number.NEGATIVE_INFINITY;
  const consider = (cand: SearchState) => {
    const score = computeScore(env, cand, env.cone.targetWeights);
    if (score > nextBestGain) {
      nextBestGain = score;
      nextBestState = cand;
    }
  };
  for (const op of contestedOps) {
    if (!op.outputs.some((o) => env.cone.targetWeights.has(o.key))) {
      continue;
    }
    for (const ch of executeSingleOp(env, cur, op)) {
      consider(ch);
    }
  }
  for (const ch of expandEmbeddedDonorActions(env, cur)) {
    consider(ch);
  }
  if (maxTargetNeedsPourableOffload(env, cur)) {
    for (const ch of expandPourableOffloadActions(env, cur)) {
      consider(ch);
    }
  }
  return nextBestState && nextBestGain > best + EPSILON ? nextBestState : undefined;
};

const pickMaxTargetDeficitOpStep = (params: {
  readonly env: InternalEnv;
  readonly cur: SearchState;
  readonly deficit: RecipeDeficit;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly baseScore: number;
  readonly seen: ReadonlySet<string>;
}): SearchState | undefined => {
  const { env, cur, deficit, deficitIndex, baseScore, seen } = params;
  let bestNext: SearchState | undefined;
  let bestGain = 0;
  for (const op of collectDeficitCandidateOps(deficitIndex, deficit.distByKey)) {
    if (op.inputs.some((inp) => env.cone.targetWeights.has(inp.key))) {
      continue;
    }
    for (const ch of executeSingleOp(env, cur, op)) {
      if (computeScore(env, ch, env.cone.targetWeights) < baseScore - EPSILON) {
        continue;
      }
      const sc = scoreDeficitProgress(cur, ch, deficit);
      if (sc > bestGain && !seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
        bestGain = sc;
        bestNext = ch;
      }
    }
  }
  return bestNext;
};

const shouldBatchMaxTargetGreedy = (env: InternalEnv, cur: SearchState): boolean => {
  if (env.cone.targetWeights.size !== 1) {
    return false;
  }
  const soleKey = env.cone.targetWeights.keys().next().value!;
  if (!(env.transferableLiquidsOnly && soleKey.startsWith(LIQ_PFX))) {
    return true;
  }
  return stateHasServiceablePourableVessel(env, cur, soleKey.slice(LIQ_PFX.length));
};

const pickMaxTargetDeficitRollOrChoice = (
  env: InternalEnv,
  cur: SearchState,
  deficit: RecipeDeficit,
  seen: ReadonlySet<string>,
): SearchState | undefined => {
  const batchGreedy = shouldBatchMaxTargetGreedy(env, cur);
  const budgetPick = pickBestDeficitBudget({ env, cur, deficit, greedyOnly: true, batchGreedy });
  if (budgetPick && budgetPick.topScore > 0 && budgetPick.children.length > 0) {
    const ch = budgetPick.children[0]!;
    if (!seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
      return ch;
    }
  }
  const groupPick = pickBestDeficitGroup({ env, cur, deficit, greedyOnly: true, batchGreedy });
  if (groupPick && groupPick.topScore > 0 && groupPick.children.length > 0) {
    const ch = groupPick.children[0]!;
    if (!seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
      return ch;
    }
  }
  return undefined;
};

const pickBestScoredChild = (
  env: InternalEnv,
  children: SearchState[],
  targetWeights: ReadonlyMap<string, number>,
): SearchState | undefined => {
  if (children.length === 0) {
    return undefined;
  }
  children.sort((a, b) => computeScore(env, b, targetWeights) - computeScore(env, a, targetWeights));
  return children[0]!;
};

const pickMaxTargetFallbackStep = (
  env: InternalEnv,
  cur: SearchState,
  contestedOps: readonly ConstructiveOp[],
): SearchState | undefined => {
  const gId = pickFirstActiveKey(cur.pendingGroupCounts, env.relevantGroups);
  if (gId !== undefined) {
    const pick = pickBestScoredChild(env, expandChoiceGroupStep(env, cur, gId), env.cone.targetWeights);
    if (pick) {
      return pick;
    }
  }
  const bId = pickFirstActiveKey(cur.rolls, env.relevantBudgets);
  if (bId !== undefined) {
    const pick = pickBestScoredChild(env, expandBudgetRollStep(env, cur, bId), env.cone.targetWeights);
    if (pick) {
      return pick;
    }
  }
  for (const op of contestedOps) {
    if (op.inputs.some((inp) => env.cone.targetWeights.has(inp.key))) {
      continue;
    }
    const children = executeSingleOp(env, cur, op);
    if (children.length > 0) {
      return children[0]!;
    }
  }
  const charged = expandFiniteChargerActions(env, cur);
  return charged[0];
};

const stepMaxTargetGreedy = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly cur: SearchState;
  readonly contestedOps: readonly ConstructiveOp[];
  readonly baseScore: number;
  readonly seen: ReadonlySet<string>;
}): SearchState | undefined => {
  const { env, deficitIndex, cur, contestedOps, baseScore, seen } = params;
  const direct = pickMaxTargetDirectGainStep(env, cur, contestedOps, baseScore);
  if (direct) {
    return direct;
  }
  const deficit = computeMaxTargetDeficit(env, deficitIndex, cur);
  return (
    pickMaxTargetDeficitOpStep({ env, cur, deficit, deficitIndex, baseScore, seen }) ??
    pickMaxTargetDeficitRollOrChoice(env, cur, deficit, seen) ??
    pickMaxTargetFallbackStep(env, cur, contestedOps)
  );
};

const runMaxTargetGreedy = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly root: SearchState;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly contestedOps: readonly ConstructiveOp[];
  readonly goal: number;
}): number => {
  const { env, deficitIndex, root, uncontestedOps, contestedOps, goal } = params;
  let cur = cloneSearchState(root);
  let best = computeScore(env, cur, env.cone.targetWeights);
  const seen = new Set<string>();
  const maxSteps = Math.max(128, env.cone.ops.length + 64);
  for (let step = 0; step < maxSteps; step += 1) {
    if (!normalizeState(env, cur, uncontestedOps)) {
      break;
    }
    const baseScore = computeScore(env, cur, env.cone.targetWeights);
    best = Math.max(best, baseScore);
    if (best >= goal || best === Number.POSITIVE_INFINITY) {
      return best;
    }
    const sig = serializeSearchState(cur, env.cone.trackedChoiceGroups);
    if (seen.has(sig)) {
      break;
    }
    seen.add(sig);
    const next = stepMaxTargetGreedy({ env, deficitIndex, cur, contestedOps, baseScore, seen });
    if (!next) {
      break;
    }
    cur = next;
  }
  return Math.max(best, computeScore(env, cur, env.cone.targetWeights));
};

const queuePourableVesselsForLiquid = (builder: ConeBuilder, liq: string): void => {
  for (const v of reachableVesselsForLiquid(builder.index, builder.state, liq)) {
    if (builder.index.registry.items.get(v)?.vessel?.pour !== undefined) {
      registerToolRepairIfBreakable(builder, v);
      builder.queueKey(`${ITEM_PFX}${v}`);
    }
  }
};

const buildMaxTargetCone = (query: ConstructiveQuery): ConeData => {
  const cone = createEmptyCone();
  const builder = createConeBuilder({
    index: query.index,
    world: query.world,
    state: query.state,
    cone,
  });
  for (const [id, w] of query.itemWeights ?? []) {
    if (w > 0) {
      const k = `${ITEM_PFX}${id}`;
      cone.targetWeights.set(k, w);
      builder.queueKey(k);
    }
  }
  for (const [liq, w] of query.liquidWeights ?? []) {
    if (w > 0) {
      const k = `${LIQ_PFX}${liq}`;
      cone.targetWeights.set(k, w);
      builder.queueKey(k);
      if (query.transferableLiquidsOnly) {
        queuePourableVesselsForLiquid(builder, liq);
      }
    }
  }
  for (const [entId, w] of query.entityWeights ?? []) {
    if (w > 0) {
      cone.targetWeights.set(`${FURN_REM_PFX}${entId}`, w);
      cone.targetWeights.set(`${FURN_FIX_PFX}${entId}`, w);
      cone.targetWeights.set(`${FURN_ESS_PFX}${entId}`, w);
      builder.queueKey(`${FURN_REM_PFX}${entId}`);
    }
  }
  drainConeBuilder(builder);
  return cone;
};

interface MaxTargetSearchContext {
  readonly env: InternalEnv;
  readonly query: ConstructiveQuery;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly contestedOps: readonly ConstructiveOp[];
  readonly duals: { readonly upperBound: (s: SearchState) => number };
  readonly visited: Set<string>;
  best: number;
  expanded: number;
  exhausted: boolean;
}

const isMaxTargetPrunedByBound = (query: ConstructiveQuery, ub: number, best: number): boolean =>
  ub <= best + DUAL_TOL ||
  (Boolean(query.stopBelowGoal) && query.goal < Number.POSITIVE_INFINITY && ub + DUAL_TOL < query.goal);

const exploreMaxTargetChildren = (ctx: MaxTargetSearchContext, children: readonly SearchState[]): boolean => {
  for (const next of children) {
    if (exploreMaxTargetDfs(ctx, next)) {
      return true;
    }
  }
  return false;
};

const exploreMaxTargetActions = (ctx: MaxTargetSearchContext, cur: SearchState, deficit: RecipeDeficit): boolean => {
  const { env, deficitIndex, contestedOps } = ctx;
  const tried = new Set<ConstructiveOp>();
  for (const { op } of collectOrderedDeficitOps(deficitIndex, deficit.distByKey)) {
    tried.add(op);
    if (exploreMaxTargetChildren(ctx, executeSingleOp(env, cur, op))) {
      return true;
    }
  }
  for (const op of contestedOps) {
    if (!tried.has(op) && exploreMaxTargetChildren(ctx, executeSingleOp(env, cur, op))) {
      return true;
    }
  }
  return (
    exploreMaxTargetChildren(ctx, expandEmbeddedDonorActions(env, cur)) ||
    exploreMaxTargetChildren(ctx, expandPourableOffloadActions(env, cur)) ||
    exploreMaxTargetChildren(ctx, expandFiniteChargerActions(env, cur))
  );
};

const pickMaxTargetDfsBranch = (
  env: InternalEnv,
  cur: SearchState,
  deficit: RecipeDeficit,
): readonly SearchState[] | undefined => {
  const groupPick = pickBestDeficitGroup({ env, cur, deficit });
  if (groupPick) {
    return groupPick.children;
  }
  const budgetPick = pickBestDeficitBudget({ env, cur, deficit });
  if (budgetPick) {
    return budgetPick.children;
  }
  const gId = pickFirstActiveKey(cur.pendingGroupCounts, env.relevantGroups);
  if (gId !== undefined) {
    return expandChoiceGroupStep(env, cur, gId);
  }
  const bId = pickFirstActiveKey(cur.rolls, env.relevantBudgets);
  if (bId !== undefined) {
    return expandBudgetRollStep(env, cur, bId);
  }
  return undefined;
};

const exploreMaxTargetDfs = (ctx: MaxTargetSearchContext, cur: SearchState): boolean => {
  const { env, query, deficitIndex, uncontestedOps, duals, visited } = ctx;
  if (!normalizeState(env, cur, uncontestedOps)) {
    return false;
  }
  ctx.best = Math.max(ctx.best, computeScore(env, cur, env.cone.targetWeights));
  if (ctx.best >= query.goal || ctx.best === Number.POSITIVE_INFINITY) {
    return true;
  }
  if (isMaxTargetPrunedByBound(query, duals.upperBound(cur), ctx.best)) {
    return false;
  }
  const sig = serializeSearchState(cur, env.cone.trackedChoiceGroups);
  if (visited.has(sig)) {
    return false;
  }
  visited.add(sig);
  ctx.expanded += 1;
  if (ctx.expanded >= MAX_CONSTRUCTIVE_STATES) {
    ctx.exhausted = true;
    return true;
  }
  const deficit = computeMaxTargetDeficit(env, deficitIndex, cur);
  const branch = pickMaxTargetDfsBranch(env, cur, deficit);
  if (branch) {
    return exploreMaxTargetChildren(ctx, branch);
  }
  return exploreMaxTargetActions(ctx, cur, deficit);
};

/**
 * Exact bounded constructive allocation witness: returns the maximum realizable target weight
 * (capped at `goal` when reached early) and `unproven: true` if `MAX_CONSTRUCTIVE_STATES` or
 * `RECIPE_COMBINATION_CAP` is hit before proving optimality or reaching `goal`.
 */
export const solveConstructiveMaxTarget = (query: ConstructiveQuery): ConstructiveResult => {
  if (hasReplenishingTarget(query)) {
    return { value: Number.POSITIVE_INFINITY, unproven: false };
  }
  const cone = buildMaxTargetCone(query);
  const skipReplenishing = buildSkipReplenishingResources(query.index, query.world, query.state);
  const { relevantBudgets, relevantGroups } = query.directOnly
    ? { relevantBudgets: new Map<string, ConeBudgetRef>(), relevantGroups: new Map<string, ConeGroupRef>() }
    : collectRelevantExclusiveSources(query.world, cone, skipReplenishing);

  const env: InternalEnv = {
    index: query.index,
    world: query.world,
    state: query.state,
    directOnly: query.directOnly,
    segments: buildPowerPhaseSegments(query.index.registry.dayCycle),
    cone,
    relevantBudgets,
    relevantGroups,
    lockedByGroup: new Map(),
    lockedChoices: [],
    repairTargetMode: false,
    transferableLiquidsOnly: query.transferableLiquidsOnly,
  };
  const root = seedInitialState(env);
  if (!root) {
    return { value: 0, unproven: false };
  }
  const directScore = computeScore(env, root, cone.targetWeights);
  if (directScore >= query.goal) {
    return { value: directScore, unproven: false };
  }

  const { uncontestedOps, contestedOps } = analyzeContention(env);
  normalizeState(env, root, uncontestedOps);
  let best = computeScore(env, root, cone.targetWeights);
  if (best >= query.goal || best === Number.POSITIVE_INFINITY) {
    return { value: best, unproven: false };
  }

  const hasTruncation = (): boolean => cone.truncatedCombinations || env.powerBindingTruncated === true;
  const duals = createDualEvaluator(env, cone.targetWeights);
  const rootUb = duals.upperBound(root);
  if (!hasTruncation() && isMaxTargetPrunedByBound(query, rootUb, best)) {
    return { value: best, unproven: false };
  }

  const deficitIndex = buildRecipeDeficitIndex(env, contestedOps);
  best = Math.max(
    best,
    runMaxTargetGreedy({ env, deficitIndex, root, uncontestedOps, contestedOps, goal: query.goal }),
  );
  if (best >= query.goal || best === Number.POSITIVE_INFINITY || (!hasTruncation() && rootUb <= best + DUAL_TOL)) {
    return { value: best, unproven: false };
  }

  const ctx: MaxTargetSearchContext = {
    env,
    query,
    deficitIndex,
    uncontestedOps,
    contestedOps,
    duals,
    visited: new Set<string>(),
    best,
    expanded: 0,
    exhausted: false,
  };
  exploreMaxTargetDfs(ctx, root);
  const reachedGoal = ctx.best >= query.goal || ctx.best === Number.POSITIVE_INFINITY;
  return {
    value: ctx.best,
    unproven: (ctx.exhausted || cone.truncatedCombinations || env.powerBindingTruncated === true) && !reachedGoal,
  };
};

// ---- Public API 2: solveConstructiveBundle (power providers + cables + residual liquids) ----

const seedBundleChoiceDeficits = (
  env: InternalEnv,
  s: SearchState,
  activeGroups: Set<string>,
  requiredChoiceVariants: Set<string>,
): void => {
  for (const tag of env.lockedChoices) {
    if (getChoiceCount(s, tag.group, tag.variant) < (tag.minCount ?? 1)) {
      activeGroups.add(tag.group);
      requiredChoiceVariants.add(choiceCountKey(tag.group, tag.variant));
    }
  }
};

const seedBundleEntityDeficits = (env: InternalEnv, s: SearchState, addSeed: (k: string) => void): void => {
  for (const [entId, need] of env.requiredEntities ?? []) {
    if ((s.stock.get(`${PROD_FURN_PFX}${entId}`) ?? 0) < need) {
      addSeed(`${PROD_FURN_PFX}${entId}`);
    }
    if (furnCount(s.stock, entId) < need) {
      addSeed(`${FURN_REM_PFX}${entId}`);
    }
  }
};

const LIQUID_PRE_BUNDLE_DIST_OFFSET = 1000;

const seedMissingBundleCables = (
  env: InternalEnv,
  s: SearchState,
  addSeed: (k: string, dist?: number) => void,
): void => {
  if (
    (env.cablesNeeded ?? 0) <= 0 ||
    cablesAvailableAfterPartNeeds(env.index, s.stock, env.requiredServiceParts ?? new Map()) >= env.cablesNeeded!
  ) {
    return;
  }
  for (const cableId of env.index.cableItems) {
    if (env.state.items.has(cableId)) {
      addSeed(`${ITEM_PFX}${cableId}`);
    }
  }
};

const seedBundleNeededLiquidDeficits = (
  env: InternalEnv,
  s: SearchState,
  liquidSeedDist: number,
  addSeed: (k: string, dist?: number) => void,
): void => {
  for (const liq of env.neededLiquidList ?? []) {
    addSeed(`${LIQ_PFX}${liq}`, liquidSeedDist);
    if (
      !stateHasServiceablePourableVessel(env, s, liq) &&
      accessibleVehicleTankLiquidForLiquid(env, s, liq) > EPSILON
    ) {
      seedPourableVesselsForLiquid(env, liq, (k) => addSeed(k, liquidSeedDist));
      seedCompetingPourableDrainDeficits(env, s, liq, (k) => addSeed(k, liquidSeedDist));
    }
  }
};

const seedPourableAccessDeficits = (
  env: InternalEnv,
  s: SearchState,
  liquid: string,
  addSeed: (k: string, dist?: number) => void,
): void => {
  if (!stateHasServiceablePourableVessel(env, s, liquid)) {
    seedPourableVesselsForLiquid(env, liquid, (k) => addSeed(k, 0));
    seedCompetingPourableDrainDeficits(env, s, liquid, (k) => addSeed(k, 0));
  }
};

const seedEmbeddedRecoveryDeficits = (
  env: InternalEnv,
  s: SearchState,
  addSeed: (k: string, dist?: number) => void,
): void => {
  const emb = env.requiredEmbeddedLiquidRecovery;
  if (emb === undefined || s.recoveredEmbeddedLiquids.has(`${emb.itemId}\0${emb.liquid}`)) {
    return;
  }
  addSeed(`${LIQ_PFX}${emb.liquid}`, 0);
  addSeed(`${ITEM_PFX}${emb.itemId}`, 0);
  seedPourableAccessDeficits(env, s, emb.liquid, addSeed);
  seedInputVesselDrainDeficits(env, s, emb.itemId, (k) => addSeed(k, 0));
  for (const d of s.embeddedDonors) {
    if (d.item === emb.itemId && d.remainingCount > 0 && d.vesselFill !== undefined) {
      addSeed(`${DRAIN_LIQ_PFX}${d.vesselFill.liquid}`, 0);
      if (d.vesselFill.broken) {
        addSeed(`${REP_ITEM_PFX}${d.item}`, 0);
      }
    }
  }
};

const seedBundleCableAndLiquidDeficits = (
  env: InternalEnv,
  s: SearchState,
  liquidSeedDist: number | undefined,
  addSeed: (k: string, dist?: number) => void,
): void => {
  seedMissingBundleCables(env, s, addSeed);
  for (const liq of env.requiredLiquids ?? []) {
    if ((s.stock.get(`${LIQ_PFX}${liq}`) ?? 0) <= EPSILON) {
      addSeed(`${LIQ_PFX}${liq}`, 0);
    }
  }
  for (const liq of env.neededTransferableLiquids ?? []) {
    if (transferableLiquidInState(env, s, liq) <= EPSILON) {
      addSeed(`${LIQ_PFX}${liq}`, 0);
      seedPourableAccessDeficits(env, s, liq, addSeed);
    }
  }
  seedEmbeddedRecoveryDeficits(env, s, addSeed);
  if (liquidSeedDist !== undefined) {
    seedBundleNeededLiquidDeficits(env, s, liquidSeedDist, addSeed);
  }
};

const seedPresentFurnitureDeficits = (env: InternalEnv, s: SearchState, addSeed: (k: string) => void): void => {
  for (const [furnId, need] of env.requiredPresentFurniture ?? []) {
    if (furnCount(s.stock, furnId) < need) {
      addSeed(`${FURN_REM_PFX}${furnId}`);
      addSeed(`${FURN_FIX_PFX}${furnId}`);
      addSeed(`${FURN_ESS_PFX}${furnId}`);
    }
  }
  for (const [furnId, need] of env.requiredRemovableFurniture ?? []) {
    if ((s.stock.get(`${FURN_REM_PFX}${furnId}`) ?? 0) < need) {
      addSeed(`${FURN_REM_PFX}${furnId}`);
    }
  }
};

const seedBundleCutToolDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, addSeed, activeGroups, requiredChoiceVariants } = params;
  const cut = env.requiredCutTool;
  if (!cut) {
    return;
  }
  if ((s.stock.get(`${ITEM_PFX}${cut.itemId}`) ?? 0) < 1) {
    addSeed(`${ITEM_PFX}${cut.itemId}`);
  }
  if (!cut.cuttableBlocks.some((b) => (s.stock.get(`${BLOCK_PFX}${b}`) ?? 0) >= 1)) {
    for (const b of cut.cuttableBlocks) {
      addSeed(`${BLOCK_PFX}${b}`);
    }
  }
  if (cut.strikeFuel > 0) {
    const accepts = env.index.registry.items.get(cut.itemId)?.consumableSlot?.accepts ?? [];
    if (!accepts.some((cId) => cellCoversToolDrainInState(env, s, cId, cut.strikeFuel))) {
      seedQualityItemFuelDeps({
        env,
        s,
        itemId: cut.itemId,
        addKey: addSeed,
        activeGroups,
        requiredChoiceVariants,
      });
    }
  }
};

const seedMissingUnitPrefixed = (
  stock: ReadonlyMap<string, number>,
  prefix: string,
  ids: readonly string[] | undefined,
  addSeed: (k: string) => void,
): void => {
  for (const id of ids ?? []) {
    if ((stock.get(`${prefix}${id}`) ?? 0) < 1) {
      addSeed(`${prefix}${id}`);
    }
  }
};

const seedFurnitureAllStandingBucketsIfMissing = (
  s: SearchState,
  furnId: string,
  addSeed: (k: string) => void,
): void => {
  if (furnCount(s.stock, furnId) < 1) {
    addSeed(`${FURN_REM_PFX}${furnId}`);
    addSeed(`${FURN_FIX_PFX}${furnId}`);
    addSeed(`${FURN_ESS_PFX}${furnId}`);
  }
};

const seedBundleDoorLockDeficits = (env: InternalEnv, s: SearchState, addSeed: (k: string) => void): void => {
  for (const lockId of env.requiredDoorLocks ?? []) {
    if (hasSurvivingDoorForLock(env, s, lockId)) {
      continue;
    }
    addSeed(`${LOCK_PFX}${lockId}`);
    for (const fId of env.world.placedDoorLockFurniture.get(lockId) ?? []) {
      addSeed(`${LOCKKEYED_PFX}${fId}\0${lockId}`);
      addSeed(`${UKDOOR_PFX}${fId}\0${lockId}`);
      seedFurnitureAllStandingBucketsIfMissing(s, fId, addSeed);
    }
  }
  seedMissingUnitPrefixed(s.stock, LOCKFURN_PFX, env.requiredLockedDoorFurniture, addSeed);
  seedMissingUnitPrefixed(s.stock, UKDOOR_PFX, env.requiredUnlockedKeyedDoors, addSeed);
  for (const furnId of env.requiredLockedDoorFurniture ?? []) {
    seedFurnitureAllStandingBucketsIfMissing(s, furnId, addSeed);
  }
  for (const ukDoor of env.requiredUnlockedKeyedDoors ?? []) {
    const sep = ukDoor.indexOf('\0');
    if (sep > 0) {
      seedFurnitureAllStandingBucketsIfMissing(s, ukDoor.slice(0, sep), addSeed);
    }
  }
};

const seedBundleWorldObjectDeficits = (env: InternalEnv, s: SearchState, addSeed: (k: string) => void): void => {
  for (const [furnId, need] of env.requiredSurvivingFurniture ?? []) {
    seedSurvivingFurnitureDeficit({ env, s, furnId, need, addSeed });
  }
  seedPresentFurnitureDeficits(env, s, addSeed);
  seedMissingUnitPrefixed(s.stock, ACTOR_PFX, env.requiredActorTypes, addSeed);
  seedMissingUnitPrefixed(s.stock, BOARD_PFX, env.requiredBoardings, addSeed);
  seedBundleDoorLockDeficits(env, s, addSeed);
  if (env.requiredRepairedBrokenVessel !== undefined) {
    const { itemId, liquid } = env.requiredRepairedBrokenVessel;
    if (!s.repairedBrokenFilled.has(`${itemId}\0${liquid}`)) {
      addSeed(`${ITEM_PFX}${itemId}`);
      addSeed(`${REP_ITEM_PFX}${itemId}`);
      addSeed(`${LIQ_PFX}${liquid}`);
    }
  }
  if (env.requiredIgniterCycles !== undefined && !satisfiesBundleIgniterCycles(env, s)) {
    if (env.requiredIgniterCycles.itemId === undefined) {
      seedConeIgnitersIfMissing(env, s, addSeed, env.requiredIgniterCycles.excludeOneOfItem);
    } else {
      addSeed(`${ITEM_PFX}${env.requiredIgniterCycles.itemId}`);
    }
  }
};

const seedBundleRequiredToolDeficits = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly partNeeds: ReadonlyMap<string, number>;
  readonly allowBroken: boolean;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, partNeeds, allowBroken, addSeed, activeGroups, requiredChoiceVariants } = params;
  if (
    !hasRequiredToolAfterParts({
      s,
      partNeeds,
      partReqs: env.requiredServicePartReqs,
      requiredToolItem: env.requiredToolItem,
      allowBroken,
    })
  ) {
    addSeed(`${ITEM_PFX}${env.requiredToolItem!}`);
    if (!allowBroken && env.cone.serviceConditionItems.has(env.requiredToolItem!)) {
      addSeed(`${REP_ITEM_PFX}${env.requiredToolItem!}`);
    }
  }
  if (!hasRequiredToolFuelInState(env, s) && env.requiredToolItem !== undefined) {
    seedQualityItemFuelDeps({
      env,
      s,
      itemId: env.requiredToolItem,
      addKey: addSeed,
      activeGroups,
      requiredChoiceVariants,
    });
  }
};

const seedPourableEmptyVesselDrainDeficits = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vId: string;
  readonly vessel: NonNullable<ItemDef['vessel']>;
  readonly addSeed: (k: string) => void;
}): void => {
  const { env, s, vId, vessel, addSeed } = params;
  for (const [liq, vol] of s.pourableLiquids) {
    if (vol > EPSILON && Number.isFinite(vol) && (vessel.accepts === 'any' || vessel.accepts.includes(liq))) {
      addSeed(`${DRAIN_LIQ_PFX}${liq}`);
      seedFirestarterIgnitersForLiquid(env, s, liq, addSeed);
    }
  }
  for (const entry of effectiveReplenishingFilledPourableEntries(env, vId)) {
    addSeed(`${DRAIN_LIQ_PFX}${entry.liquid}`);
    seedFirestarterIgnitersForLiquid(env, s, entry.liquid, addSeed);
  }
  seedVehicleTankOverflowDrainDeficits(env, s, addSeed);
};

const seedSingleEmptyVesselDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly vId: string;
  readonly need: number;
  readonly addSeed: (k: string) => void;
}): void => {
  const { env, s, vId, need, addSeed } = params;
  if ((s.stock.get(`${ITEM_PFX}${vId}`) ?? 0) < need) {
    addSeed(`${ITEM_PFX}${vId}`);
  }
  if (countBrokenFilledCopies(s, vId) > 0) {
    addSeed(`${REP_ITEM_PFX}${vId}`);
  }
  const vDef = env.index.registry.items.get(vId);
  const vessel = vDef?.vessel;
  if (isLiquidFuelLight(vDef) && lightNeedsFirestarter(vDef)) {
    seedConeIgnitersIfMissing(env, s, addSeed, vId);
  }
  if (vessel?.initialContents.kind === 'filled') {
    addSeed(`${DRAIN_LIQ_PFX}${vessel.initialContents.liquid}`);
    seedFirestarterIgnitersForLiquid(env, s, vessel.initialContents.liquid, addSeed);
  }
  for (const sfv of s.sealedFilledVessels) {
    if (sfv.item === vId && sfv.remainingCount > 0) {
      addSeed(`${DRAIN_LIQ_PFX}${sfv.liquid}`);
    }
  }
  if (vessel?.pour !== undefined) {
    seedPourableEmptyVesselDrainDeficits({ env, s, vId, vessel, addSeed });
  }
};

const seedBundleEmptyVesselDeficits = (env: InternalEnv, s: SearchState, addSeed: (k: string) => void): void => {
  if (!(env.requiredEmptyVessels && env.requiredEmptyVessels.size > 0) || satisfiesBundleEmptyVessels(env, s)) {
    return;
  }
  for (const [vId, need] of env.requiredEmptyVessels) {
    seedSingleEmptyVesselDeficit({ env, s, vId, need, addSeed });
  }
};

const seedBundleServiceDeficits = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, addSeed, activeGroups, requiredChoiceVariants } = params;
  const partNeeds = env.requiredServiceParts ?? new Map<string, number>();
  for (const [partId, need] of partNeeds) {
    if ((s.stock.get(`${ITEM_PFX}${partId}`) ?? 0) < need) {
      addSeed(`${ITEM_PFX}${partId}`);
    }
  }
  seedBundleEmptyVesselDeficits(env, s, addSeed);
  const allowBroken = env.allowBrokenRequiredTool === true;
  seedBundleRequiredToolDeficits({ env, s, partNeeds, allowBroken, addSeed, activeGroups, requiredChoiceVariants });
  for (const [partId, mins] of env.requiredServicePartReqs ?? []) {
    if (!stockMeetsItemConditionReqs(s, partId, mins)) {
      addSeed(`${ITEM_PFX}${partId}`);
      addSeed(`${REP_ITEM_PFX}${partId}`);
    }
  }
  seedBundleWorldObjectDeficits(env, s, addSeed);
  seedBundleCutToolDeficit({ env, s, addSeed, activeGroups, requiredChoiceVariants });
  seedMissingServiceQualities({
    env,
    s,
    partNeeds,
    partReqs: env.requiredServicePartReqs,
    qualities: env.requiredServiceQualities ?? {},
    excludeFurniture: effectiveExcludedServiceFurniture(env, s),
    allowBrokenTools: allowBroken,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
  });
};

const seedSurvivingVehicleOutcomeDeficit = (
  env: InternalEnv,
  s: SearchState,
  vIdx: number,
  addSeed: (k: string) => void,
): void => {
  if (!(vehicleOutcomeRequiresSurvival(env, vIdx) && (s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0) >= 1)) {
    return;
  }
  if (vehicleOutcomeSurvivesPeels(env, s, vIdx)) {
    return;
  }
  addSeed(`${VEH_OUTCOME_PFX}${vIdx}`);
  const veh = env.world.vehicles[vIdx];
  if (!veh) {
    return;
  }
  const plan = cachedVehicleFittingPlan(env.index, veh);
  const planById = new Map(plan.map((f) => [f.id, f]));
  const pfx = `${VEH_PEEL_PFX}${vIdx}:`;
  const targetPeels = env.requiredTargetVehiclePeels ?? env.requiredVehiclePeels;
  const reqFitIds = [...(targetPeels?.keys() ?? [])].filter((k) => k.startsWith(pfx)).map((k) => k.slice(pfx.length));
  const peelSet = collectVehicleTransitivePeelSet(planById, reqFitIds);
  for (const pId of peelSet) {
    addSeed(`${VEH_PEEL_PFX}${vIdx}:${pId}`);
  }
  for (const fit of plan) {
    const vKey = `${VEH_PFX}${vIdx}:${fit.id}`;
    if (!peelSet.has(fit.id) && fit.removable && env.cone.coneVehicleKeys.has(vKey)) {
      addSeed(vKey);
    }
  }
};

const seedRequiredReceivableVehicleTankDeficit = (
  env: InternalEnv,
  s: SearchState,
  addSeed: (k: string) => void,
): void => {
  const req = env.requiredReceivableVehicleTank;
  if (req === undefined || hasAccessibleReceivableVehicleTankInState(env, s, req)) {
    return;
  }
  if ((s.stock.get(`${VEH_OUTCOME_PFX}${req.vIdx}`) ?? 0) < 1) {
    addSeed(`${VEH_OUTCOME_PFX}${req.vIdx}`);
  }
  const tankKey = `${req.vIdx}:${req.fitId}`;
  for (const e of s.vehicleTankOverflow) {
    if (e.tankKey === tankKey && e.liquid !== req.liquid && e.remainingCount > 0 && e.volumeMicrolitres > EPSILON) {
      addSeed(`${DRAIN_LIQ_PFX}${e.liquid}`);
    }
  }
};

const seedBundleVehicleDeficits = (env: InternalEnv, s: SearchState, addSeed: (k: string) => void): void => {
  for (const [vIdx, need] of env.requiredVehicleOutcomes ?? []) {
    if ((s.stock.get(`${VEH_OUTCOME_PFX}${vIdx}`) ?? 0) < need) {
      addSeed(`${VEH_OUTCOME_PFX}${vIdx}`);
    } else {
      seedSurvivingVehicleOutcomeDeficit(env, s, vIdx, addSeed);
    }
  }
  for (const [vpKey, need] of env.requiredVehiclePeels ?? []) {
    if ((s.stock.get(vpKey) ?? 0) < need) {
      addSeed(vpKey);
    }
  }
  seedRequiredReceivableVehicleTankDeficit(env, s, addSeed);
};

const computeBundleDeficit = (
  env: InternalEnv,
  deficitIndex: RecipeDeficitIndex,
  s: SearchState,
  liquidSeedDist: number | undefined,
): RecipeDeficit => {
  const distByKey = new Map<string, number>();
  const activeGroups = new Set<string>();
  const requiredChoiceVariants = new Set<string>();
  const queue: string[] = [];
  const addSeed = (k: string, dist = 0) => {
    const prev = distByKey.get(k);
    if (prev === undefined || dist < prev) {
      distByKey.set(k, dist);
      queue.push(k);
    }
  };
  seedBundleChoiceDeficits(env, s, activeGroups, requiredChoiceVariants);
  if (env.requiredServiceStagesCount !== undefined && env.requiredServiceStagesCount > 0) {
    const lastStageKey = `${STAGE_PFX}${env.requiredServiceStagesCount - 1}`;
    if ((s.stock.get(lastStageKey) ?? 0) < 1) {
      addSeed(lastStageKey);
    }
  }
  seedBundleEntityDeficits(env, s, addSeed);
  seedBundleVehicleDeficits(env, s, addSeed);
  seedBundleServiceDeficits({ env, s, addSeed, activeGroups, requiredChoiceVariants });
  seedBundleCableAndLiquidDeficits(env, s, liquidSeedDist, addSeed);
  return propagateDeficitBackward({
    env,
    deficitIndex,
    s,
    distByKey,
    queue,
    activeGroups,
    requiredChoiceVariants,
    needDamagedTarget: false,
  });
};

interface BundleDuals {
  readonly entityChecks: readonly {
    readonly dual: DualEvaluator;
    readonly need: number;
  }[];
  readonly jointEntityDual: DualEvaluator | undefined;
  readonly entityCount: number;
  readonly cableDual: DualEvaluator | undefined;
  readonly cablesNeeded: number;
  readonly liquidDuals: readonly DualEvaluator[];
}

const addDualWeight = (map: Map<string, number>, key: string, delta: number): void => {
  map.set(key, (map.get(key) ?? 0) + delta);
};

const dualHasPositiveWeight = (dual: DualEvaluator, key: string): boolean =>
  dual.prepared.some((p) => (p.weights.get(key) ?? 0) > 0);

const addSurvivingBodyTerm = (weights: Map<string, number>, furnId: string): void => {
  const keys = getFurnStockKeys(furnId);
  addDualWeight(weights, keys.ess, 1);
  addDualWeight(weights, keys.rem, 1);
  addDualWeight(weights, keys.fix, 1);
};

const addSurvivingSlotTerms = (
  weights: Map<string, number>,
  furnId: string,
  slots: readonly string[],
  need: number,
): number => {
  const keys = getFurnStockKeys(furnId);
  for (const slotId of slots) {
    addDualWeight(weights, keys.ess, 1);
    addDualWeight(weights, keys.prod, 1);
    addDualWeight(weights, `${SLOT_PFX}${furnId}:${slotId}`, 1);
  }
  return slots.length * need;
};

const findInteractingSurvivingFurniture = (
  env: InternalEnv,
  reqSurvivingFurniture: ReadonlyMap<string, number>,
  targetDuals: readonly DualEvaluator[],
): {
  readonly slotMatches: readonly {
    readonly furnId: string;
    readonly need: number;
    readonly slots: readonly string[];
  }[];
  readonly bodyMatches: readonly { readonly furnId: string; readonly need: number }[];
} => {
  const slotMatches: { readonly furnId: string; readonly need: number; readonly slots: readonly string[] }[] = [];
  const bodyMatches: { readonly furnId: string; readonly need: number }[] = [];
  for (const [furnId, need] of reqSurvivingFurniture) {
    const keys = getFurnStockKeys(furnId);
    if (targetDuals.some((d) => dualHasPositiveWeight(d, keys.rem) || dualHasPositiveWeight(d, keys.fix))) {
      bodyMatches.push({ furnId, need });
    }
    const requires = env.cone.housingFurniture.has(furnId)
      ? env.index.registry.furniture.get(furnId)?.power?.requires
      : undefined;
    if (requires && requires.length > 0) {
      const matchedSlots = requires
        .map((r) => r.slot)
        .filter((slotId) => targetDuals.some((d) => dualHasPositiveWeight(d, `${SLOT_PFX}${furnId}:${slotId}`)));
      if (matchedSlots.length > 0) {
        slotMatches.push({ furnId, need, slots: matchedSlots });
      }
    }
  }
  return { slotMatches, bodyMatches };
};

const pushCoupledSurvivingDuals = (params: {
  readonly env: InternalEnv;
  readonly targets: readonly { readonly key: string; readonly need: number; readonly dual: DualEvaluator }[];
  readonly reqSurvivingFurniture: ReadonlyMap<string, number>;
  readonly entityChecks: { readonly dual: DualEvaluator; readonly need: number }[];
}): void => {
  const { env, targets, reqSurvivingFurniture, entityChecks } = params;
  const { slotMatches, bodyMatches } = findInteractingSurvivingFurniture(
    env,
    reqSurvivingFurniture,
    targets.map((t) => t.dual),
  );
  let baseNeed = 0;
  for (const t of targets) {
    baseNeed += t.need;
  }
  if (slotMatches.length > 0) {
    const weights = new Map<string, number>();
    for (const t of targets) {
      addDualWeight(weights, t.key, 1);
    }
    let totalNeed = baseNeed;
    for (const m of slotMatches) {
      totalNeed += addSurvivingSlotTerms(weights, m.furnId, m.slots, m.need);
    }
    entityChecks.push({ dual: createDualEvaluator(env, weights), need: totalNeed });
  }
  if (bodyMatches.length > 0) {
    const weights = new Map<string, number>();
    for (const t of targets) {
      addDualWeight(weights, t.key, 1);
    }
    let totalNeed = baseNeed;
    for (const m of bodyMatches) {
      addSurvivingBodyTerm(weights, m.furnId);
      totalNeed += m.need;
    }
    entityChecks.push({ dual: createDualEvaluator(env, weights), need: totalNeed });
  }
};

const appendSurvivingFurnitureDualChecks = (params: {
  readonly env: InternalEnv;
  readonly baseTargets: readonly { readonly key: string; readonly need: number; readonly dual: DualEvaluator }[];
  readonly reqSurvivingFurniture: ReadonlyMap<string, number>;
  readonly entityChecks: { readonly dual: DualEvaluator; readonly need: number }[];
}): void => {
  const { env, baseTargets, reqSurvivingFurniture, entityChecks } = params;
  if (reqSurvivingFurniture.size === 0) {
    return;
  }
  for (const [furnId, need] of reqSurvivingFurniture) {
    const keys = getFurnStockKeys(furnId);
    entityChecks.push({
      dual: createDualEvaluator(
        env,
        new Map([
          [keys.ess, 1],
          [keys.rem, 1],
          [keys.fix, 1],
        ]),
      ),
      need,
    });
    const requires = env.cone.housingFurniture.has(furnId)
      ? env.index.registry.furniture.get(furnId)?.power?.requires
      : undefined;
    for (const req of requires ?? []) {
      entityChecks.push({
        dual: createDualEvaluator(
          env,
          new Map([
            [keys.ess, 1],
            [keys.prod, 1],
            [`${SLOT_PFX}${furnId}:${req.slot}`, 1],
          ]),
        ),
        need,
      });
    }
  }
  for (const target of baseTargets) {
    pushCoupledSurvivingDuals({ env, targets: [target], reqSurvivingFurniture, entityChecks });
  }
  if (baseTargets.length >= 2) {
    pushCoupledSurvivingDuals({ env, targets: baseTargets, reqSurvivingFurniture, entityChecks });
  }
};

const buildBundleDuals = (params: {
  readonly env: InternalEnv;
  readonly reqEntities: ReadonlyMap<string, number>;
  readonly reqServiceParts: ReadonlyMap<string, number>;
  readonly reqSurvivingFurniture: ReadonlyMap<string, number>;
  readonly cablesNeeded: number;
  readonly finiteLiquidList: readonly string[];
  readonly prebuiltLiquidDuals?: readonly DualEvaluator[] | undefined;
}): BundleDuals => {
  const {
    env,
    reqEntities,
    reqServiceParts,
    reqSurvivingFurniture,
    cablesNeeded,
    finiteLiquidList,
    prebuiltLiquidDuals,
  } = params;
  const entityChecks: { readonly dual: DualEvaluator; readonly need: number }[] = [];
  const baseTargets: { readonly key: string; readonly need: number; readonly dual: DualEvaluator }[] = [];
  const jointWeights = new Map<string, number>();
  for (const [entId, need] of reqEntities) {
    const key = `${PROD_FURN_PFX}${entId}`;
    const dual = createDualEvaluator(env, new Map([[key, 1]]));
    entityChecks.push({ dual, need });
    baseTargets.push({ key, need, dual });
    jointWeights.set(key, 1 / need);
  }
  for (const [partId, need] of reqServiceParts) {
    const key = `${ITEM_PFX}${partId}`;
    const dual = createDualEvaluator(env, new Map([[key, 1]]));
    entityChecks.push({ dual, need });
    baseTargets.push({ key, need, dual });
    jointWeights.set(key, 1 / need);
  }
  appendSurvivingFurnitureDualChecks({ env, baseTargets, reqSurvivingFurniture, entityChecks });
  let jointEntityDual: DualEvaluator | undefined;
  if (jointWeights.size >= 2) {
    jointEntityDual = createDualEvaluator(env, jointWeights);
  }
  let cableDual: DualEvaluator | undefined;
  if (cablesNeeded > 0) {
    const w = new Map<string, number>();
    for (const cId of env.index.cableItems) {
      if (env.state.items.has(cId)) {
        w.set(`${ITEM_PFX}${cId}`, 1);
      }
    }
    if (w.size > 0) {
      cableDual = createDualEvaluator(env, w);
    }
  }
  const liquidDuals =
    prebuiltLiquidDuals ?? finiteLiquidList.map((liq) => createDualEvaluator(env, new Map([[`${LIQ_PFX}${liq}`, 1]])));
  return {
    entityChecks,
    jointEntityDual,
    entityCount: jointWeights.size,
    cableDual,
    cablesNeeded,
    liquidDuals,
  };
};

const bundleDualsFail = (duals: BundleDuals, s: SearchState): boolean => {
  for (const ec of duals.entityChecks) {
    if (ec.dual.upperBound(s) + DUAL_TOL < ec.need) {
      return true;
    }
  }
  if (duals.jointEntityDual && duals.jointEntityDual.upperBound(s) + DUAL_TOL < duals.entityCount) {
    return true;
  }
  if (duals.cableDual && duals.cableDual.upperBound(s) + DUAL_TOL < duals.cablesNeeded) {
    return true;
  }
  return false;
};

const isBundleFrontierDominated = (
  duals: BundleDuals,
  frontier: readonly (readonly number[])[],
  s: SearchState,
): boolean => {
  if (frontier.length === 0 || duals.liquidDuals.length === 0) {
    return false;
  }
  const ubs = duals.liquidDuals.map((d) => d.upperBound(s));
  return frontier.some((vec) => vec.every((v, i) => ubs[i]! <= v + DUAL_TOL));
};

const dropsMapCountRequirement = (
  needs: ReadonlyMap<string, number> | undefined,
  curCount: (id: string) => number,
  nextCount: (id: string) => number,
): boolean => {
  for (const [id, need] of needs ?? []) {
    if (curCount(id) >= need && nextCount(id) < need) {
      return true;
    }
  }
  return false;
};

const dropsSurvivingFurniture = (env: InternalEnv, cur: SearchState, ch: SearchState): boolean =>
  dropsMapCountRequirement(
    env.requiredSurvivingFurniture,
    (furnId) => survivingPowerFurnCount(env.index, env.cone, cur.stock, furnId),
    (furnId) => survivingPowerFurnCount(env.index, env.cone, ch.stock, furnId),
  ) ||
  dropsMapCountRequirement(
    env.requiredPresentFurniture,
    (furnId) => furnCount(cur.stock, furnId),
    (furnId) => furnCount(ch.stock, furnId),
  ) ||
  dropsMapCountRequirement(
    env.requiredRemovableFurniture,
    (furnId) => cur.stock.get(`${FURN_REM_PFX}${furnId}`) ?? 0,
    (furnId) => ch.stock.get(`${FURN_REM_PFX}${furnId}`) ?? 0,
  );

const dropsRequiredEntities = (env: InternalEnv, cur: SearchState, ch: SearchState): boolean => {
  for (const [entId, need] of env.requiredEntities ?? []) {
    const hadEnt = (cur.stock.get(`${PROD_FURN_PFX}${entId}`) ?? 0) >= need && furnCount(cur.stock, entId) >= need;
    if (hadEnt && ((ch.stock.get(`${PROD_FURN_PFX}${entId}`) ?? 0) < need || furnCount(ch.stock, entId) < need)) {
      return true;
    }
  }
  return false;
};

const dropsRequiredServiceParts = (env: InternalEnv, cur: SearchState, ch: SearchState): boolean => {
  for (const [partId, need] of env.requiredServiceParts ?? []) {
    if ((cur.stock.get(`${ITEM_PFX}${partId}`) ?? 0) >= need && (ch.stock.get(`${ITEM_PFX}${partId}`) ?? 0) < need) {
      return true;
    }
  }
  for (const [partId, mins] of env.requiredServicePartReqs ?? []) {
    if (stockMeetsItemConditionReqs(cur, partId, mins) && !stockMeetsItemConditionReqs(ch, partId, mins)) {
      return true;
    }
  }
  return false;
};

const dropsAnyRequiredKey = (params: {
  readonly cur: SearchState;
  readonly ch: SearchState;
  readonly prefix: string;
  readonly ids: readonly string[] | undefined;
  readonly threshold: number;
}): boolean =>
  (params.ids ?? []).some((id) => {
    const k = `${params.prefix}${id}`;
    return (params.cur.stock.get(k) ?? 0) > params.threshold && (params.ch.stock.get(k) ?? 0) <= params.threshold;
  });

const dropsRequiredWorldOrLiquids = (env: InternalEnv, cur: SearchState, ch: SearchState): boolean =>
  dropsAnyRequiredKey({ cur, ch, prefix: LIQ_PFX, ids: env.requiredLiquids, threshold: EPSILON }) ||
  (env.neededTransferableLiquids ?? []).some(
    (liq) => transferableLiquidInState(env, cur, liq) > EPSILON && transferableLiquidInState(env, ch, liq) <= EPSILON,
  ) ||
  Boolean(
    env.requiredRepairedBrokenVessel &&
      cur.repairedBrokenFilled.has(
        `${env.requiredRepairedBrokenVessel.itemId}\0${env.requiredRepairedBrokenVessel.liquid}`,
      ) &&
      !ch.repairedBrokenFilled.has(
        `${env.requiredRepairedBrokenVessel.itemId}\0${env.requiredRepairedBrokenVessel.liquid}`,
      ),
  ) ||
  dropsAnyRequiredKey({ cur, ch, prefix: ACTOR_PFX, ids: env.requiredActorTypes, threshold: 0 }) ||
  dropsAnyRequiredKey({ cur, ch, prefix: BOARD_PFX, ids: env.requiredBoardings, threshold: 0 }) ||
  (env.requiredDoorLocks ?? []).some(
    (lockId) => hasSurvivingDoorForLock(env, cur, lockId) && !hasSurvivingDoorForLock(env, ch, lockId),
  ) ||
  dropsAnyRequiredKey({ cur, ch, prefix: LOCKFURN_PFX, ids: env.requiredLockedDoorFurniture, threshold: 0 }) ||
  (env.requiredLockedDoorFurniture ?? []).some(
    (fId) => furnCount(cur.stock, fId) >= 1 && furnCount(ch.stock, fId) < 1,
  ) ||
  dropsAnyRequiredKey({ cur, ch, prefix: UKDOOR_PFX, ids: env.requiredUnlockedKeyedDoors, threshold: 0 }) ||
  (env.requiredUnlockedKeyedDoors ?? []).some((u) => {
    const sep = u.indexOf('\0');
    const fId = sep > 0 ? u.slice(0, sep) : '';
    return fId !== '' && furnCount(cur.stock, fId) >= 1 && furnCount(ch.stock, fId) < 1;
  }) ||
  Boolean(
    env.requiredEmptyVessels &&
      env.requiredEmptyVessels.size > 0 &&
      satisfiesBundleEmptyVessels(env, cur) &&
      !satisfiesBundleEmptyVessels(env, ch),
  ) ||
  Boolean(
    env.requiredReceivableVehicleTank &&
      hasAccessibleReceivableVehicleTankInState(env, cur, env.requiredReceivableVehicleTank) &&
      !hasAccessibleReceivableVehicleTankInState(env, ch, env.requiredReceivableVehicleTank),
  ) ||
  Boolean(
    (env.requiredToolFuel ?? 0) > 0 && hasRequiredToolFuelInState(env, cur) && !hasRequiredToolFuelInState(env, ch),
  ) ||
  Boolean(env.requiredCutTool && satisfiesBundleCutTool(env, cur) && !satisfiesBundleCutTool(env, ch)) ||
  Boolean(
    env.requiredIgniterCycles && satisfiesBundleIgniterCycles(env, cur) && !satisfiesBundleIgniterCycles(env, ch),
  );

const violatesBundlePreservation = (env: InternalEnv, cur: SearchState, ch: SearchState): boolean =>
  dropsSurvivingFurniture(env, cur, ch) ||
  dropsRequiredEntities(env, cur, ch) ||
  dropsRequiredServiceParts(env, cur, ch) ||
  dropsRequiredWorldOrLiquids(env, cur, ch);

const pickBundlePhaseAOpStep = (params: {
  readonly env: InternalEnv;
  readonly cur: SearchState;
  readonly deficit: RecipeDeficit;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly seen: ReadonlySet<string>;
}): SearchState | undefined => {
  const { env, cur, deficit, deficitIndex, seen } = params;
  let bestOpNext: SearchState | undefined;
  let bestOpScore = 0;
  for (const op of collectDeficitCandidateOps(deficitIndex, deficit.distByKey)) {
    for (const ch of executeSingleOp(env, cur, op)) {
      if (satisfiesBundle(env, ch)) {
        return ch;
      }
      if (violatesBundlePreservation(env, cur, ch)) {
        continue;
      }
      const sc = scoreDeficitProgress(cur, ch, deficit);
      if (sc > bestOpScore && !seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
        bestOpScore = sc;
        bestOpNext = ch;
      }
    }
  }
  return bestOpNext;
};

const deficitMentionsLiquidOrVessel = (env: InternalEnv, deficit: RecipeDeficit): boolean => {
  if ((env.requiredEmptyVessels?.size ?? 0) > 0 || env.requiredReceivableVehicleTank !== undefined) {
    return true;
  }
  for (const k of deficit.distByKey.keys()) {
    if (k.startsWith(LIQ_PFX) || k.startsWith(DRAIN_LIQ_PFX)) {
      return true;
    }
    if (k.startsWith(ITEM_PFX) && env.index.registry.items.get(k.slice(ITEM_PFX.length))?.vessel !== undefined) {
      return true;
    }
  }
  return false;
};

const pickBundlePhaseAOffloadStep = (
  env: InternalEnv,
  cur: SearchState,
  seen: ReadonlySet<string>,
): SearchState | undefined => {
  for (const ch of expandPourableOffloadActions(env, cur)) {
    if (satisfiesBundle(env, ch)) {
      return ch;
    }
    if (
      !(violatesBundlePreservation(env, cur, ch) || seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups)))
    ) {
      return ch;
    }
  }
  return undefined;
};

const pickBundlePhaseADonorOrChargerStep = (
  env: InternalEnv,
  cur: SearchState,
  deficit: RecipeDeficit,
  seen: ReadonlySet<string>,
): SearchState | undefined => {
  for (const ch of expandEmbeddedDonorActions(env, cur)) {
    if (
      scoreDeficitProgress(cur, ch, deficit) > 0 &&
      !seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))
    ) {
      return ch;
    }
  }
  if (deficitMentionsLiquidOrVessel(env, deficit)) {
    const offload = pickBundlePhaseAOffloadStep(env, cur, seen);
    if (offload) {
      return offload;
    }
  }
  const charged = expandFiniteChargerActions(env, cur);
  if (charged.length > 0 && !seen.has(serializeSearchState(charged[0]!, env.cone.trackedChoiceGroups))) {
    return charged[0]!;
  }
  return undefined;
};

const pickBundlePhaseAStep = (params: {
  readonly env: InternalEnv;
  readonly cur: SearchState;
  readonly deficit: RecipeDeficit;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly seen: ReadonlySet<string>;
}): SearchState | undefined => {
  const { env, cur, deficit, deficitIndex, seen } = params;
  // Priority 0: direct required choice variant
  if (deficit.requiredChoiceVariants.size > 0) {
    const gp = pickBestDeficitGroup({ env, cur, deficit, greedyOnly: true, batchGreedy: false });
    if (gp && gp.topScore >= 250 && gp.children.length > 0) {
      return gp.children[0]!;
    }
  }
  // Priority 1: executable contested ops / donors / chargers advancing deficit
  const opNext = pickBundlePhaseAOpStep({ env, cur, deficit, deficitIndex, seen });
  if (opNext) {
    return opNext;
  }
  const budgetPick = pickBestDeficitBudget({ env, cur, deficit, greedyOnly: true, batchGreedy: false });
  if (budgetPick && budgetPick.children.length > 0) {
    return budgetPick.children[0]!;
  }
  const groupPick = pickBestDeficitGroup({ env, cur, deficit, greedyOnly: true, batchGreedy: false });
  if (groupPick && groupPick.children.length > 0) {
    return groupPick.children[0]!;
  }
  return pickBundlePhaseADonorOrChargerStep(env, cur, deficit, seen);
};

const runBundleGreedyPhaseA = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly root: SearchState;
  readonly uncontestedOps: readonly ConstructiveOp[];
}): SearchState | undefined => {
  const { env, deficitIndex, root, uncontestedOps } = params;
  let cur = cloneSearchState(root);
  const seen = new Set<string>();
  const maxSteps = Math.max(96, env.cone.ops.length + 64);
  for (let step = 0; step < maxSteps; step += 1) {
    if (!normalizeState(env, cur, uncontestedOps)) {
      return undefined;
    }
    if (satisfiesBundle(env, cur)) {
      break;
    }
    const sig = serializeSearchState(cur, env.cone.trackedChoiceGroups);
    if (seen.has(sig)) {
      return undefined;
    }
    seen.add(sig);
    const deficit = computeBundleDeficit(env, deficitIndex, cur, undefined);
    const next = pickBundlePhaseAStep({ env, cur, deficit, deficitIndex, seen });
    if (!next) {
      break;
    }
    cur = next;
  }
  return normalizeState(env, cur, uncontestedOps) && satisfiesBundle(env, cur) ? cur : undefined;
};

const bundlePhaseBNeedsPourableOffload = (env: InternalEnv, cur: SearchState): boolean => {
  if (
    (getConeReplenishingFilledPourableItems(env).length > 0 && env.cone.coneSolidVesselItems.size > 0) ||
    env.requiredReceivableVehicleTank !== undefined ||
    cur.vehicleTankOverflow.some((e) => isDrainableVehicleTankEntry(env, cur, e))
  ) {
    return true;
  }
  for (const liq of env.neededLiquidList ?? []) {
    if (
      accessibleVehicleTankLiquidForLiquid(env, cur, liq) > EPSILON &&
      !hasUnoccupiedPourableVesselInState(env, cur, liq)
    ) {
      return true;
    }
  }
  return false;
};

const pickBundlePhaseBDonorStep = (
  env: InternalEnv,
  cur: SearchState,
  liqDeficit: RecipeDeficit,
  liqSeen: ReadonlySet<string>,
): SearchState | undefined => {
  let donorNext: SearchState | undefined;
  let donorGain = 0;
  for (const ch of expandEmbeddedDonorActions(env, cur)) {
    if (!satisfiesBundle(env, ch)) {
      continue;
    }
    const gain = scoreDeficitProgress(cur, ch, liqDeficit);
    if (gain > donorGain && !liqSeen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
      donorGain = gain;
      donorNext = ch;
    }
  }
  if (!donorNext && bundlePhaseBNeedsPourableOffload(env, cur)) {
    for (const ch of expandPourableOffloadActions(env, cur)) {
      if (satisfiesBundle(env, ch) && !liqSeen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
        return ch;
      }
    }
  }
  return donorNext;
};

const pickBundlePhaseBOpStep = (params: {
  readonly env: InternalEnv;
  readonly cur: SearchState;
  readonly liqDeficit: RecipeDeficit;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly liqSeen: ReadonlySet<string>;
}): SearchState | undefined => {
  const { env, cur, liqDeficit, deficitIndex, liqSeen } = params;
  let opNext: SearchState | undefined;
  let opGain = 0;
  for (const op of collectDeficitCandidateOps(deficitIndex, liqDeficit.distByKey)) {
    for (const ch of executeSingleOp(env, cur, op)) {
      if (!satisfiesBundle(env, ch)) {
        continue;
      }
      const gain = scoreDeficitProgress(cur, ch, liqDeficit);
      if (gain > opGain && !liqSeen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
        opGain = gain;
        opNext = ch;
      }
    }
  }
  return opNext;
};

const pickBundlePhaseBStep = (params: {
  readonly env: InternalEnv;
  readonly cur: SearchState;
  readonly liqDeficit: RecipeDeficit;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly liqSeen: ReadonlySet<string>;
  readonly batchSingleLiq: boolean;
}): SearchState | undefined => {
  const { env, cur, liqDeficit, deficitIndex, liqSeen, batchSingleLiq } = params;
  const groupPick = pickBestDeficitGroup({
    env,
    cur,
    deficit: liqDeficit,
    greedyOnly: true,
    batchGreedy: batchSingleLiq,
  });
  if (groupPick && groupPick.children.length > 0) {
    return groupPick.children[0]!;
  }
  const budgetPick = pickBestDeficitBudget({
    env,
    cur,
    deficit: liqDeficit,
    greedyOnly: true,
    batchGreedy: batchSingleLiq,
  });
  if (budgetPick && budgetPick.children.length > 0) {
    return budgetPick.children[0]!;
  }
  return (
    pickBundlePhaseBDonorStep(env, cur, liqDeficit, liqSeen) ??
    pickBundlePhaseBOpStep({ env, cur, liqDeficit, deficitIndex, liqSeen })
  );
};

const evalStaticOptionDualValue = (
  opt: LootRollOption,
  weights: ReadonlyMap<string, number>,
  budgetVals: ReadonlyMap<string, number>,
): number => {
  let val = evalItemsLiquidsDonorsDual({
    items: opt.items,
    liquids: opt.liquids,
    brokenFilledVessels: opt.brokenFilledVessels,
    embeddedDonors: opt.embeddedDonors ?? [],
    weights,
  });
  if (val === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  for (const sub of opt.subRolls) {
    const sv = budgetVals.get(sub.budgetId) ?? 0;
    if (sv === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    val += sub.count * sv;
  }
  return val;
};

const sweepSingleLiquidGroupEntry = (params: {
  readonly env: InternalEnv;
  readonly cand: SearchState;
  readonly gId: string;
  readonly rem: number;
  readonly ref: ConeGroupRef;
  readonly vVals: readonly { readonly variantIdx: number; readonly val: number }[];
}): { readonly ok: boolean; readonly changed: boolean } => {
  const { env, cand, gId, rem, ref, vVals } = params;
  let left = rem;
  let changed = false;
  for (const { variantIdx } of vVals) {
    if (left <= 0) {
      break;
    }
    const pv = ref.variants.find((entry) => entry.variantIdx === variantIdx);
    const take = pv ? Math.min(left, remainingVariantCap(cand, ref.group, variantIdx)) : 0;
    if (take <= 0 || !pv) {
      continue;
    }
    if (!applyVariantPick({ env, s: cand, groupId: gId, variantIdx, variant: pv.variant, count: take })) {
      return { ok: false, changed: false };
    }
    left -= take;
    changed = true;
  }
  if (left <= 0) {
    cand.pendingGroupCounts.delete(gId);
  } else if (left < rem) {
    cand.pendingGroupCounts.set(gId, left);
  }
  return { ok: true, changed };
};

const sweepSingleLiquidGroups = (
  env: InternalEnv,
  cand: SearchState,
  dual: PreparedDual,
): { readonly ok: boolean; readonly changed: boolean } => {
  let changed = false;
  for (const [gId, rem] of [...cand.pendingGroupCounts]) {
    const ref = rem > 0 ? env.relevantGroups.get(gId) : undefined;
    const vVals = ref ? dual.groupVariantVals.get(gId) : undefined;
    if (!(ref && vVals && vVals.length > 0)) {
      continue;
    }
    const step = sweepSingleLiquidGroupEntry({ env, cand, gId, rem, ref, vVals });
    if (!step.ok) {
      return { ok: false, changed: false };
    }
    if (step.changed) {
      changed = true;
    }
  }
  return { ok: true, changed };
};

const sweepSingleLiquidBudgets = (env: InternalEnv, cand: SearchState, dual: PreparedDual): boolean => {
  let changed = false;
  for (const [bId, rolls] of [...cand.rolls]) {
    const ref = rolls > 0 ? env.relevantBudgets.get(bId) : undefined;
    if (!ref || ref.options.length === 0) {
      continue;
    }
    let bestOpt: LootRollOption | undefined;
    let bestVal = 0;
    for (const opt of ref.options) {
      const val = evalStaticOptionDualValue(opt, dual.weights, dual.budgetVals);
      if (val > bestVal) {
        bestVal = val;
        bestOpt = opt;
      }
    }
    if (bestOpt) {
      cand.rolls.delete(bId);
      applyLootOption(env, cand, bestOpt, rolls);
      changed = true;
    }
  }
  return changed;
};

const applySingleLiquidGreedySweep = (
  env: InternalEnv,
  start: SearchState,
  uncontestedOps: readonly ConstructiveOp[],
  dual: PreparedDual,
): SearchState => {
  const cand = cloneSearchState(start);
  for (let pass = 0; pass < 32; pass += 1) {
    const gStep = sweepSingleLiquidGroups(env, cand, dual);
    if (!gStep.ok) {
      return start;
    }
    const bChanged = sweepSingleLiquidBudgets(env, cand, dual);
    if (!(gStep.changed || bChanged)) {
      break;
    }
    if (!(normalizeState(env, cand, uncontestedOps) && satisfiesBundle(env, cand))) {
      return start;
    }
  }
  return cand;
};

const runBundleGreedyPhaseB = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly start: SearchState;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly batchSingleLiq: boolean;
  readonly singleLiquidDual: PreparedDual | undefined;
  readonly noteSolution: (s: SearchState) => boolean;
  readonly isFrontierOptimal?: (() => boolean) | undefined;
}): boolean => {
  const {
    env,
    deficitIndex,
    start,
    uncontestedOps,
    batchSingleLiq,
    singleLiquidDual,
    noteSolution,
    isFrontierOptimal,
  } = params;
  let cur = singleLiquidDual ? applySingleLiquidGreedySweep(env, start, uncontestedOps, singleLiquidDual) : start;
  const liqSeen = new Set<string>();
  const maxSteps = Math.max(256, env.cone.ops.length + 64);
  for (let step = 0; step < maxSteps; step += 1) {
    if (!(normalizeState(env, cur, uncontestedOps) && satisfiesBundle(env, cur))) {
      break;
    }
    if (noteSolution(cur) || isFrontierOptimal?.() === true) {
      return true;
    }
    const sig = serializeSearchState(cur, env.cone.trackedChoiceGroups);
    if (liqSeen.has(sig)) {
      break;
    }
    liqSeen.add(sig);
    const liqDeficit = computeBundleDeficit(env, deficitIndex, cur, 0);
    const next = pickBundlePhaseBStep({ env, cur, liqDeficit, deficitIndex, liqSeen, batchSingleLiq });
    if (!next) {
      break;
    }
    cur = next;
  }
  return false;
};

const runBundleGreedy = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly root: SearchState;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly finiteLiquidList: readonly string[];
  readonly singleLiquidDual: PreparedDual | undefined;
  readonly noteSolution: (s: SearchState) => boolean;
  readonly isFrontierOptimal?: (() => boolean) | undefined;
}): boolean => {
  const {
    env,
    deficitIndex,
    root,
    uncontestedOps,
    finiteLiquidList,
    singleLiquidDual,
    noteSolution,
    isFrontierOptimal,
  } = params;
  // Phase A: satisfy lockedChoices + requiredEntities + cablesNeeded
  const cur = runBundleGreedyPhaseA({ env, deficitIndex, root, uncontestedOps });
  if (!cur) {
    return false;
  }
  if (noteSolution(cur) || isFrontierOptimal?.() === true) {
    return true;
  }
  if (finiteLiquidList.length === 0) {
    return true;
  }
  // Phase B: collect residual finite liquids while keeping bundle satisfied
  return runBundleGreedyPhaseB({
    env,
    deficitIndex,
    start: cur,
    uncontestedOps,
    batchSingleLiq: finiteLiquidList.length === 1,
    singleLiquidDual,
    noteSolution,
    isFrontierOptimal,
  });
};

const resolveQueryServicePartReqs = (
  query: Pick<ConstructiveBundleQuery, 'requiredServiceParts' | 'requiredServicePartRequirements'>,
): Map<string, number[]> =>
  groupPartRequirements(
    query.requiredServicePartRequirements ??
      (query.requiredServiceParts ?? []).map((item) => ({ item, minCondition: 0 })),
  );

const registerBundleReceivableVehicleTankTarget = (
  query: ConstructiveBundleQuery,
  cone: ConeData,
  builder: ConeBuilder,
): void => {
  const req = query.requiredReceivableVehicleTank;
  if (req === undefined) {
    return;
  }
  const veh = query.world.vehicles[req.vIdx];
  if (!veh) {
    return;
  }
  cone.coneVehicleOutcomes.add(req.vIdx);
  cone.coneVehicleSpecs.add(veh.specKey);
  const plan = cachedVehicleFittingPlan(query.index, veh);
  const fit = plan.find((f) => f.id === req.fitId);
  if (!fit) {
    return;
  }
  registerTankCoverPeels(builder, req.vIdx, plan, fit);
  if (fit.liquid && fit.liquid.volumeMicrolitres > EPSILON && fit.liquid.liquid !== req.liquid) {
    registerVehicleTankOccupantDrain(builder, fit.liquid.liquid);
  }
};

const registerBundleVehicleTargets = (query: ConstructiveBundleQuery, cone: ConeData, builder: ConeBuilder): void => {
  const { index, world } = query;
  for (const vIdx of query.requiredVehicleOutcomes ?? []) {
    const veh = world.vehicles[vIdx];
    if (!veh) {
      continue;
    }
    cone.coneVehicleOutcomes.add(vIdx);
    cone.coneVehicleSpecs.add(veh.specKey);
    const voKey = `${VEH_OUTCOME_PFX}${vIdx}`;
    cone.targetWeights.set(voKey, (cone.targetWeights.get(voKey) ?? 0) + 1);
  }
  for (const { vIdx, fitId } of query.requiredVehiclePeels ?? []) {
    const veh = world.vehicles[vIdx];
    if (!veh) {
      continue;
    }
    const vpKey = `${VEH_PEEL_PFX}${vIdx}:${fitId}`;
    cone.coneVehiclePeels.add(vpKey);
    cone.coneVehicleOutcomes.add(vIdx);
    cone.coneVehicleSpecs.add(veh.specKey);
    cone.targetWeights.set(vpKey, (cone.targetWeights.get(vpKey) ?? 0) + 1);
    addVehicleFitAndBlockers(builder, vIdx, cachedVehicleFittingPlan(index, veh), fitId);
  }
  registerBundleReceivableVehicleTankTarget(query, cone, builder);
};

const registerBundleFurnitureTargets = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ConstructiveClosureView;
  readonly cone: ConeData;
  readonly builder: ConeBuilder;
  readonly reqEntities: ReadonlyMap<string, number>;
  readonly reqSurvivingFurniture: ReadonlyMap<string, number>;
  readonly reqPresentFurniture: ReadonlyMap<string, number>;
  readonly reqRemovableFurniture: ReadonlyMap<string, number>;
}): void => {
  const {
    index,
    state,
    cone,
    builder,
    reqEntities,
    reqSurvivingFurniture,
    reqPresentFurniture,
    reqRemovableFurniture,
  } = params;
  for (const entId of reqEntities.keys()) {
    cone.producedTargetEntities.add(entId);
    cone.targetWeights.set(`${PROD_FURN_PFX}${entId}`, 1);
    builder.queueKey(`${FURN_REM_PFX}${entId}`);
  }
  for (const furnId of reqSurvivingFurniture.keys()) {
    cone.coneFurniture.add(furnId);
    registerRequiredPowerHousing(index, cone, furnId);
  }
  for (const furnId of reqPresentFurniture.keys()) {
    cone.coneFurniture.add(furnId);
    if (state.craftableEntities.has(furnId)) {
      builder.queueKey(`${FURN_REM_PFX}${furnId}`);
    }
  }
  for (const furnId of reqRemovableFurniture.keys()) {
    cone.coneFurniture.add(furnId);
    builder.queueKey(`${FURN_REM_PFX}${furnId}`);
  }
};

const registerPreliminaryStagesInCone = (stages: readonly PreliminaryServiceStage[], builder: ConeBuilder): void => {
  for (const stage of stages) {
    for (const partId of stage.requiredParts) {
      builder.queueKey(`${ITEM_PFX}${partId}`);
    }
    builder.registerQualities(stage.requiredQualities, false);
    if (stage.requiredToolItem !== undefined) {
      registerToolRepairIfBreakable(builder, stage.requiredToolItem);
      builder.queueKey(`${ITEM_PFX}${stage.requiredToolItem}`);
    }
  }
};

const appendPreliminaryStageOps = (stages: readonly PreliminaryServiceStage[], cone: ConeData): void => {
  for (let idx = 0; idx < stages.length; idx += 1) {
    const stage = stages[idx]!;
    const inputs: ResourceAmount[] = idx > 0 ? [{ key: `${STAGE_PFX}${idx - 1}`, amount: 1 }] : [];
    for (const [partId, amount] of countStringEntries(stage.requiredParts)) {
      inputs.push({ key: `${ITEM_PFX}${partId}`, amount });
    }
    const requiredPeels = stage.requiredPeels?.map((p) => `${VEH_PEEL_PFX}${p.vIdx}:${p.fitId}`);
    cone.ops.push({
      id: `~stage:${idx}`,
      kind: { tag: 'serviceStage', stageIdx: idx, requiredPeels, requiredToolItem: stage.requiredToolItem },
      inputs,
      outputs: [{ key: `${STAGE_PFX}${idx}`, amount: 1 }],
      qualities: stage.requiredQualities,
      workstation: undefined,
      dynamicToolModifiers: false,
    });
  }
  if (stages.length > 0) {
    cone.targetWeights.set(`${STAGE_PFX}${stages.length - 1}`, 1);
  }
};

const registerLockDoorOpsForFurniture = (b: ConeBuilder, furnId: string): void => {
  const { index, world, state, cone } = b;
  const ukPrefix = `${furnId}\0`;
  for (const ukDoor of world.placedUnlockedKeyedDoors) {
    if (!ukDoor.startsWith(ukPrefix)) {
      continue;
    }
    const lockId = ukDoor.slice(ukPrefix.length);
    cone.coneUnlockedKeyedDoors.add(ukDoor);
    for (const keyId of index.keysByLock.get(lockId) ?? []) {
      if (!state.items.has(keyId)) {
        continue;
      }
      b.queueKey(`${ITEM_PFX}${keyId}`);
      const opId = `ldoor:${ukDoor}:${keyId}`;
      if (b.seenOpIds.has(opId)) {
        continue;
      }
      b.seenOpIds.add(opId);
      cone.ops.push({
        id: opId,
        kind: { tag: 'lockDoor', furnId, ukDoor, keyId },
        inputs: [{ key: `${UKDOOR_PFX}${ukDoor}`, amount: 1 }],
        outputs: [
          { key: `${LOCKFURN_PFX}${furnId}`, amount: 1 },
          { key: `${LOCKKEYED_PFX}${ukDoor}`, amount: 1 },
        ],
        qualities: undefined,
        workstation: undefined,
        dynamicToolModifiers: false,
      });
    }
  }
};

const registerBundleDoorTargetSets = (query: ConstructiveBundleQuery, cone: ConeData, builder: ConeBuilder): void => {
  for (const lockId of query.requiredDoorLocks ?? []) {
    cone.coneDoorLocks.add(lockId);
    for (const fId of query.world.placedDoorLockFurniture.get(lockId) ?? []) {
      cone.coneFurniture.add(fId);
      cone.coneLockedKeyedDoors.add(`${fId}\0${lockId}`);
      cone.coneUnlockedKeyedDoors.add(`${fId}\0${lockId}`);
    }
  }
  for (const furnId of query.requiredLockedDoorFurniture ?? []) {
    cone.coneLockedDoorFurniture.add(furnId);
    cone.coneFurniture.add(furnId);
    registerLockDoorOpsForFurniture(builder, furnId);
  }
  for (const ukDoor of query.requiredUnlockedKeyedDoors ?? []) {
    cone.coneUnlockedKeyedDoors.add(ukDoor);
    const sep = ukDoor.indexOf('\0');
    if (sep > 0) {
      cone.coneFurniture.add(ukDoor.slice(0, sep));
    }
  }
};

const registerBundleWorldTargetSets = (query: ConstructiveBundleQuery, cone: ConeData, builder: ConeBuilder): void => {
  for (const aId of query.requiredActorTypes ?? []) {
    cone.coneActorDamageIds.add(aId);
  }
  for (const bId of query.requiredBoardings ?? []) {
    cone.coneBoardings.add(bId);
  }
  registerBundleDoorTargetSets(query, cone, builder);
  if (query.requiredRepairedBrokenVessel !== undefined) {
    const { itemId, liquid } = query.requiredRepairedBrokenVessel;
    cone.coneItems.add(itemId);
    cone.coneLiquids.add(liquid);
    builder.registerServicePartCondition(itemId);
    builder.queueKey(`${ITEM_PFX}${itemId}`);
  }
  if (query.requiredEmbeddedLiquidRecovery !== undefined) {
    const { itemId, liquid } = query.requiredEmbeddedLiquidRecovery;
    cone.coneItems.add(itemId);
    cone.coneLiquids.add(liquid);
    expandConeLiquidEmbeddedDonor(builder, liquid, itemId);
    builder.queueKey(`${LIQ_PFX}${liquid}`);
  }
};

const registerBundleIgniterTargets = (query: ConstructiveBundleQuery, builder: ConeBuilder): void => {
  if (query.requiredIgniterCycles === undefined) {
    return;
  }
  if (query.requiredIgniterCycles.itemId !== undefined) {
    builder.queueKey(`${ITEM_PFX}${query.requiredIgniterCycles.itemId}`);
    return;
  }
  for (const igId of query.index.igniterItems) {
    if (query.state.items.has(igId)) {
      builder.queueKey(`${ITEM_PFX}${igId}`);
    }
  }
};

const registerBundleCutToolTargets = (query: ConstructiveBundleQuery, cone: ConeData, builder: ConeBuilder): void => {
  if (query.requiredCutTool === undefined) {
    return;
  }
  const cutKey = `${ITEM_PFX}${query.requiredCutTool.itemId}`;
  cone.targetWeights.set(cutKey, (cone.targetWeights.get(cutKey) ?? 0) + 1);
  builder.queueKey(cutKey);
  if (query.requiredCutTool.strikeFuel > 0) {
    registerQualityFuelForItem(builder, query.requiredCutTool.itemId);
  }
  for (const blockId of query.requiredCutTool.cuttableBlocks) {
    builder.queueKey(`${BLOCK_PFX}${blockId}`);
  }
};

const registerBundleToolAndWorldTargets = (
  query: ConstructiveBundleQuery,
  cone: ConeData,
  builder: ConeBuilder,
): void => {
  if (query.requiredToolItem !== undefined) {
    const toolKey = `${ITEM_PFX}${query.requiredToolItem}`;
    cone.targetWeights.set(toolKey, (cone.targetWeights.get(toolKey) ?? 0) + 1);
    if (!query.allowBrokenRequiredTool) {
      registerToolRepairIfBreakable(builder, query.requiredToolItem);
    }
    if ((query.requiredToolFuel ?? 0) > 0) {
      registerQualityFuelForItem(builder, query.requiredToolItem);
    }
    builder.queueKey(toolKey);
  }
  registerBundleWorldTargetSets(query, cone, builder);
  registerBundleCutToolTargets(query, cone, builder);
  registerBundleIgniterTargets(query, builder);
};

const registerBundleCableTargets = (builder: ConeBuilder, cablesNeeded: number): void => {
  if (cablesNeeded <= 0) {
    return;
  }
  for (const cableId of builder.index.cableItems) {
    if (builder.state.items.has(cableId)) {
      builder.cone.targetWeights.set(`${ITEM_PFX}${cableId}`, 1);
      builder.queueKey(`${ITEM_PFX}${cableId}`);
    }
  }
};

const registerBundleCableAndLiquidTargets = (params: {
  readonly query: ConstructiveBundleQuery;
  readonly cone: ConeData;
  readonly builder: ConeBuilder;
  readonly neededLiquidList: readonly string[];
}): void => {
  const { query, cone, builder, neededLiquidList } = params;
  const { state, cablesNeeded } = query;
  registerBundleCableTargets(builder, cablesNeeded);
  for (const liq of neededLiquidList) {
    cone.targetWeights.set(`${LIQ_PFX}${liq}`, 1);
    builder.queueKey(`${LIQ_PFX}${liq}`);
    queuePourableVesselsForLiquid(builder, liq);
  }
  for (const liq of query.requiredLiquids ?? []) {
    if (!state.replenishingLiquids.has(liq)) {
      cone.targetWeights.set(`${LIQ_PFX}${liq}`, 1);
      builder.queueKey(`${LIQ_PFX}${liq}`);
    }
  }
  const replPourable = state.replenishingPourableLiquids ?? state.replenishingLiquids;
  for (const liq of query.neededTransferableLiquids ?? []) {
    if (!replPourable.has(liq)) {
      cone.targetWeights.set(`${LIQ_PFX}${liq}`, 1);
      builder.queueKey(`${LIQ_PFX}${liq}`);
      queuePourableVesselsForLiquid(builder, liq);
    }
  }
};

const buildBundleCone = (params: {
  readonly query: ConstructiveBundleQuery;
  readonly reqEntities: ReadonlyMap<string, number>;
  readonly reqServiceParts: ReadonlyMap<string, number>;
  readonly reqServicePartReqs: ReadonlyMap<string, readonly number[]>;
  readonly reqSurvivingFurniture: ReadonlyMap<string, number>;
  readonly reqPresentFurniture: ReadonlyMap<string, number>;
  readonly reqRemovableFurniture: ReadonlyMap<string, number>;
  readonly reqEmptyVessels: ReadonlyMap<string, number>;
  readonly neededLiquidList: readonly string[];
}): { readonly cone: ConeData; readonly lockedByGroup: Map<string, Map<number, number>> } => {
  const {
    query,
    reqEntities,
    reqServiceParts,
    reqServicePartReqs,
    reqSurvivingFurniture,
    reqPresentFurniture,
    reqRemovableFurniture,
    reqEmptyVessels,
    neededLiquidList,
  } = params;
  const { index, world, state, lockedChoices } = query;
  const cone = createEmptyCone();
  const lockedByGroup = buildLockedGroupMap(world, lockedChoices, cone.trackedChoiceGroups);
  const builder = createConeBuilder({
    index,
    world,
    state,
    cone,
    initialPoolOverride: query.initialPoolOverride,
    preLearnedRecipes: query.initialPoolOverride?.learnedRecipes,
  });
  registerBundleFurnitureTargets({
    index,
    state,
    cone,
    builder,
    reqEntities,
    reqSurvivingFurniture,
    reqPresentFurniture,
    reqRemovableFurniture,
  });
  for (const [partId, need] of reqServiceParts) {
    cone.targetWeights.set(`${ITEM_PFX}${partId}`, need);
    builder.queueKey(`${ITEM_PFX}${partId}`);
    registerVesselEmptyingOpsForItem(builder, partId);
  }
  for (const [vId, need] of reqEmptyVessels) {
    const k = `${ITEM_PFX}${vId}`;
    cone.targetWeights.set(k, addBounded(cone.targetWeights.get(k) ?? 0, need));
    builder.queueKey(k);
    registerVesselEmptyingOpsForItem(builder, vId);
  }
  for (const [partId, mins] of reqServicePartReqs) {
    if (mins.some((m) => m > 0)) {
      builder.registerServicePartCondition(partId);
    }
  }
  builder.registerQualities(query.requiredServiceQualities, false);
  registerBundleToolAndWorldTargets(query, cone, builder);
  const stages = query.preliminaryServiceStages ?? [];
  registerPreliminaryStagesInCone(stages, builder);
  registerBundleVehicleTargets(query, cone, builder);
  registerBundleCableAndLiquidTargets({ query, cone, builder, neededLiquidList });
  drainConeBuilder(builder);
  appendPreliminaryStageOps(stages, cone);
  return { cone, lockedByGroup };
};

const formatBundleResult = (params: {
  readonly feasible: boolean;
  readonly searchExhausted: boolean;
  readonly frontierTruncated: boolean;
  readonly truncatedCombinations: boolean;
  readonly neededLiquidList: readonly string[];
  readonly finiteLiquidList: readonly string[];
  readonly replenishingLiquids: ReadonlySet<string>;
  readonly frontier: readonly (readonly number[])[];
}): ConstructiveBundleResult => {
  const {
    feasible,
    searchExhausted,
    frontierTruncated,
    truncatedCombinations,
    neededLiquidList,
    finiteLiquidList,
    replenishingLiquids,
    frontier,
  } = params;
  if (!feasible) {
    return { feasible: false, unproven: searchExhausted || truncatedCombinations, liquidMaps: [] };
  }
  if (finiteLiquidList.length === 0) {
    const outMap = new Map<string, number>();
    for (const liq of neededLiquidList) {
      outMap.set(liq, Number.POSITIVE_INFINITY);
    }
    return { feasible: true, unproven: false, liquidMaps: [outMap] };
  }
  const liquidMaps = frontier.map((vec) => {
    const m = new Map<string, number>();
    for (const liq of neededLiquidList) {
      if (replenishingLiquids.has(liq)) {
        m.set(liq, Number.POSITIVE_INFINITY);
      }
    }
    for (let i = 0; i < finiteLiquidList.length; i += 1) {
      m.set(finiteLiquidList[i]!, vec[i]!);
    }
    return m;
  });
  const allInfinite = frontier.some((vec) => vec.every((v) => v === Number.POSITIVE_INFINITY));
  return {
    feasible: true,
    unproven: (searchExhausted || frontierTruncated || truncatedCombinations) && !allInfinite,
    liquidMaps,
  };
};

interface BundleDfsContext {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly duals: BundleDuals;
  readonly frontier: readonly (readonly number[])[];
  readonly hasFiniteLiquids: boolean;
  readonly noteSolution: (s: SearchState) => boolean;
  readonly isFeasible: () => boolean;
  readonly visited: Set<string>;
  expanded: number;
  exhausted: boolean;
}

const exploreBundleBranchList = (ctx: BundleDfsContext, states: readonly SearchState[]): boolean => {
  for (const next of states) {
    if (exploreBundleDfs(ctx, next)) {
      return true;
    }
  }
  return false;
};

const exploreBundleOpsAndExtras = (ctx: BundleDfsContext, cur: SearchState, deficit: RecipeDeficit): boolean => {
  const { env, deficitIndex } = ctx;
  for (const { op } of collectOrderedDeficitOps(deficitIndex, deficit.distByKey)) {
    if (exploreBundleBranchList(ctx, executeSingleOp(env, cur, op))) {
      return true;
    }
  }
  if (exploreBundleBranchList(ctx, expandEmbeddedDonorActions(env, cur))) {
    return true;
  }
  if (exploreBundleBranchList(ctx, expandPourableOffloadActions(env, cur))) {
    return true;
  }
  return exploreBundleBranchList(ctx, expandFiniteChargerActions(env, cur));
};

const exploreBundleChoicesOrOps = (ctx: BundleDfsContext, cur: SearchState, deficit: RecipeDeficit): boolean => {
  const groupPick = pickBestDeficitGroup({ env: ctx.env, cur, deficit });
  if (groupPick) {
    return exploreBundleBranchList(ctx, groupPick.children);
  }
  const budgetPick = pickBestDeficitBudget({ env: ctx.env, cur, deficit });
  if (budgetPick) {
    return exploreBundleBranchList(ctx, budgetPick.children);
  }
  return exploreBundleOpsAndExtras(ctx, cur, deficit);
};

const exploreBundleDfs = (ctx: BundleDfsContext, cur: SearchState): boolean => {
  if (!normalizeState(ctx.env, cur, ctx.uncontestedOps)) {
    return false;
  }
  const satisfied = satisfiesBundle(ctx.env, cur);
  if (satisfied && ctx.noteSolution(cur)) {
    return true;
  }
  if (bundleDualsFail(ctx.duals, cur)) {
    return false;
  }
  if (ctx.isFeasible() && isBundleFrontierDominated(ctx.duals, ctx.frontier, cur)) {
    return false;
  }
  const sig = serializeSearchState(cur, ctx.env.cone.trackedChoiceGroups);
  if (ctx.visited.has(sig)) {
    return false;
  }
  ctx.visited.add(sig);
  ctx.expanded += 1;
  if (ctx.expanded >= MAX_CONSTRUCTIVE_STATES) {
    ctx.exhausted = true;
    return true;
  }
  let liquidSeedDist: number | undefined;
  if (ctx.hasFiniteLiquids) {
    liquidSeedDist = satisfied ? 0 : LIQUID_PRE_BUNDLE_DIST_OFFSET;
  }
  const deficit = computeBundleDeficit(ctx.env, ctx.deficitIndex, cur, liquidSeedDist);
  return exploreBundleChoicesOrOps(ctx, cur, deficit);
};

const countStringEntries = (entries: readonly string[] | undefined): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const id of entries ?? []) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
};

const countNumberEntries = (entries: readonly number[] | undefined): Map<number, number> => {
  const counts = new Map<number, number>();
  for (const id of entries ?? []) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
};

const serializeNumberCountMap = (m: ReadonlyMap<number, number>): string =>
  [...m.entries()]
    .sort(([a], [b]) => a - b)
    .map(([k, v]) => `${k}=${v}`)
    .join(',');

const serializePreliminaryStages = (stages: readonly PreliminaryServiceStage[] | undefined): string =>
  (stages ?? [])
    .map((s) => {
      const parts = serializeCountMap(countStringEntries(s.requiredParts));
      const quals = Object.entries(s.requiredQualities)
        .sort(([a], [b]) => compareCodeUnits(a, b))
        .map(([q, lvl]) => `${q}=${lvl}`)
        .join(',');
      const peels = (s.requiredPeels ?? [])
        .map((p) => `${p.vIdx}:${p.fitId}`)
        .sort(compareCodeUnits)
        .join(',');
      return `${parts}/${quals}/${peels}/${s.requiredToolItem ?? ''}`;
    })
    .join(';');

const addClaimedRole = (registry: Registry, roles: Set<string>, role: string | undefined): void => {
  if (role !== undefined && claimed(registry.skills, role)) {
    roles.add(role);
  }
};

const collectRecipeOpTrainingRoles = (
  registry: Registry,
  recipe: RecipeDef,
  includeRepairSkill: boolean,
  roles: Set<string>,
): void => {
  for (const r of Object.keys(recipe.skills)) {
    addClaimedRole(registry, roles, r);
  }
  addClaimedRole(registry, roles, recipe.skillUnlock?.skill);
  if (includeRepairSkill) {
    addClaimedRole(registry, roles, recipe.repair?.skill);
  }
};

const collectOpTrainingRoles = (index: StaticReachabilityIndex, op: ConstructiveOp, roles: Set<string>): void => {
  const { registry } = index;
  switch (op.kind.tag) {
    case 'recipe':
    case 'itemRepair':
      collectRecipeOpTrainingRoles(registry, op.kind.recipe, op.kind.tag === 'itemRepair', roles);
      return;
    case 'disassembly':
      addClaimedRole(registry, roles, op.kind.def.disassembly?.skill);
      return;
    case 'furnTakeApart':
      addClaimedRole(registry, roles, op.kind.def.takeApart?.yield?.skill);
      return;
    case 'boardingTakeApart':
      addClaimedRole(registry, roles, op.kind.work.skill);
      return;
    case 'removeBlocker':
      addClaimedRole(registry, roles, op.kind.work.skill);
      return;
    case 'repairGenHousing':
      for (const r of Object.keys(op.kind.plan.skills)) {
        addClaimedRole(registry, roles, r);
      }
      return;
    case 'housingSlot': {
      const { furnId, slotId } = op.kind;
      const slot = index.partBlueprintByFurniture.get(furnId)?.slots.find((s) => s.id === slotId);
      for (const r of Object.keys(slot?.service.skills ?? {})) {
        addClaimedRole(registry, roles, r);
      }
      return;
    }
    default:
      return;
  }
};

const collectConeTrainingRoles = (
  index: StaticReachabilityIndex,
  state: ConstructiveClosureView,
  cone: ConeData,
  recipe?: RecipeDef,
): Set<string> => {
  const { registry } = index;
  const roles = new Set<string>();
  if (recipe) {
    for (const r of Object.keys(recipe.skills)) {
      addClaimedRole(registry, roles, r);
    }
    addClaimedRole(registry, roles, recipe.skillUnlock?.skill);
  }
  for (const op of cone.ops) {
    collectOpTrainingRoles(index, op, roles);
  }
  for (const fId of cone.coneMachines) {
    for (const w of witnessesForFurniture(state, fId)) {
      for (const sn of w.requiredServiceNodes) {
        for (const r of Object.keys(sn.skills)) {
          addClaimedRole(registry, roles, r);
        }
      }
    }
  }
  for (const embItem of cone.embeddedDonorItems) {
    const def = registry.items.get(embItem);
    addClaimedRole(registry, roles, def?.disassembly?.skill);
    addClaimedRole(registry, roles, def?.salvageLiquidRecovery?.skill);
  }
  return roles;
};

const collectDestructibleFurnitureInCone = (cone: ConeData): Set<string> => {
  const destructible = new Set<string>();
  for (const op of cone.ops) {
    if (op.kind.tag === 'furnRuin' || op.kind.tag === 'furnTakeApart' || op.kind.tag === 'housingSlot') {
      destructible.add(op.kind.furnId);
    } else if (op.kind.tag === 'removeBlocker') {
      destructible.add(op.kind.blocker.furniture);
    }
  }
  return destructible;
};

const serializeCountMap = (m: ReadonlyMap<string, number>): string =>
  [...m.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');

const allPositiveCapVariants = (group: PlacementChoiceGroup): ProjectedVariant[] => {
  const out: ProjectedVariant[] = [];
  for (let vIdx = 0; vIdx < group.variants.length; vIdx += 1) {
    const cap = group.variantCaps ? (group.variantCaps[vIdx] ?? group.initialCount ?? 1) : Number.POSITIVE_INFINITY;
    if (cap > 0) {
      out.push({ variantIdx: vIdx, variant: group.variants[vIdx]!, cap });
    }
  }
  return out;
};

interface CachedChoicesBundleEntry {
  readonly solvedAtCables: number;
  readonly result: ConstructiveBundleResult;
}

interface OptimalUnconstrainedWitnessRecord {
  readonly availableCables: number;
  readonly survivingFurniture: ReadonlyMap<string, number> | undefined;
  readonly committedPicks: ReadonlyMap<string, ReadonlyMap<number, number>>;
  readonly pendingGroupCounts: ReadonlyMap<string, number>;
}

interface OptimalUnconstrainedWitness {
  readonly result: ConstructiveBundleResult;
  readonly solvedAtCables: number;
  readonly hitsZeroCableDual: boolean;
  readonly witnesses: readonly OptimalUnconstrainedWitnessRecord[];
}

interface PreparedBundleShape {
  readonly reqEntities: ReadonlyMap<string, number>;
  readonly reqServiceParts: ReadonlyMap<string, number>;
  readonly reqServicePartReqs: ReadonlyMap<string, readonly number[]>;
  readonly reqServiceQualities: Readonly<Record<string, number>> | undefined;
  readonly excludeFurnitureFromServiceQualities: string | undefined;
  readonly reqToolItem: string | undefined;
  readonly reqToolFuel: number | undefined;
  readonly allowBrokenRequiredTool: boolean | undefined;
  readonly reqServiceStagesCount: number;
  readonly reqSurvivingFurniture: ReadonlyMap<string, number>;
  readonly reqPresentFurniture: ReadonlyMap<string, number>;
  readonly reqRemovableFurniture: ReadonlyMap<string, number>;
  readonly reqVehicleOutcomes: ReadonlyMap<number, number>;
  readonly reqVehiclePeels: ReadonlyMap<string, number>;
  readonly reqTargetVehiclePeels: ReadonlyMap<string, number> | undefined;
  readonly reqSurvivingVehicleOutcomes: readonly number[];
  readonly reqSurvivingVehicleFittings: readonly string[];
  readonly reqLiquids: readonly string[];
  readonly neededTransferableLiquids: readonly string[];
  readonly reqRepairedBrokenVessel: { readonly itemId: string; readonly liquid: string } | undefined;
  readonly reqEmbeddedLiquidRecovery: { readonly itemId: string; readonly liquid: string } | undefined;
  readonly reqActorTypes: readonly string[];
  readonly reqBoardings: readonly string[];
  readonly reqDoorLocks: readonly string[];
  readonly reqLockedDoorFurniture: readonly string[];
  readonly reqUnlockedKeyedDoors: readonly string[];
  readonly reqEmptyVessels: ReadonlyMap<string, number>;
  readonly reqReceivableVehicleTank:
    | { readonly vIdx: number; readonly fitId: string; readonly liquid: string }
    | undefined;
  readonly reqCutTool: RequiredCutToolTarget | undefined;
  readonly reqIgniterCycles:
    | { readonly cycles: number; readonly excludeOneOfItem?: string | undefined; readonly itemId?: string | undefined }
    | undefined;
  readonly neededLiquidList: readonly string[];
  readonly finiteLiquidList: readonly string[];
  readonly baseCone: ConeData;
  readonly coneTrainingRoles: ReadonlySet<string>;
  readonly skipReplenishing: SkipReplenishingResources;
  readonly baseRelevantBudgets: Map<string, ConeBudgetRef>;
  readonly baseRelevantGroups: Map<string, ConeGroupRef>;
  readonly baseRelevantGroupIds: ReadonlySet<string>;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly contestedOps: readonly ConstructiveOp[];
  readonly deficitIndex: RecipeDeficitIndex;
  readonly destructibleFurnitureInCone: ReadonlySet<string>;
  readonly groupStructuralSigCache: Map<string, string>;
  readonly conditionalRemovalChoiceGroups: ReadonlySet<string>;
  readonly powerWitnessChoiceGroups: ReadonlySet<string>;
  readonly variantCanonByGroup: Map<string, readonly number[]>;
  readonly cacheByChoices: Map<string, CachedChoicesBundleEntry[]>;
  unconstrainedOptimal: OptimalUnconstrainedWitness | undefined;
  liquidDuals: readonly DualEvaluator[] | undefined;
  entityAndCableDuals:
    | {
        readonly entityChecks: readonly { readonly dual: DualEvaluator; readonly need: number }[];
        readonly jointEntityDual: DualEvaluator | undefined;
        readonly entityCount: number;
        readonly cableDual: DualEvaluator | undefined;
      }
    | undefined;
}

const buildBundleShapeBaseEnv = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly segments: readonly PowerPhaseSegment[];
  readonly shape: PreparedBundleShape;
  readonly cablesNeeded: number;
  readonly cone: ConeData;
  readonly relevantGroups: Map<string, ConeGroupRef>;
  readonly lockedByGroup: ReadonlyMap<string, ReadonlyMap<number, number>>;
  readonly lockedChoices: readonly ExclusiveTag[];
  readonly trackAllPicks?: boolean | undefined;
}): InternalEnv => ({
  index: params.index,
  world: params.world,
  state: params.state,
  directOnly: false,
  segments: params.segments,
  cone: params.cone,
  relevantBudgets: params.shape.baseRelevantBudgets,
  relevantGroups: params.relevantGroups,
  lockedByGroup: params.lockedByGroup,
  lockedChoices: params.lockedChoices,
  repairTargetMode: false,
  requiredEntities: params.shape.reqEntities,
  requiredServiceParts: params.shape.reqServiceParts,
  requiredServicePartReqs: params.shape.reqServicePartReqs,
  requiredServiceQualities: params.shape.reqServiceQualities,
  excludeFurnitureFromServiceQualities: params.shape.excludeFurnitureFromServiceQualities,
  requiredToolItem: params.shape.reqToolItem,
  requiredToolFuel: params.shape.reqToolFuel,
  allowBrokenRequiredTool: params.shape.allowBrokenRequiredTool,
  requiredServiceStagesCount: params.shape.reqServiceStagesCount,
  requiredSurvivingFurniture: params.shape.reqSurvivingFurniture,
  requiredPresentFurniture: params.shape.reqPresentFurniture,
  requiredRemovableFurniture: params.shape.reqRemovableFurniture,
  requiredVehicleOutcomes: params.shape.reqVehicleOutcomes,
  requiredVehiclePeels: params.shape.reqVehiclePeels,
  requiredTargetVehiclePeels: params.shape.reqTargetVehiclePeels,
  requiredSurvivingVehicleOutcomes: params.shape.reqSurvivingVehicleOutcomes,
  requiredSurvivingVehicleFittings: params.shape.reqSurvivingVehicleFittings,
  requiredLiquids: params.shape.reqLiquids,
  neededTransferableLiquids: params.shape.neededTransferableLiquids,
  requiredRepairedBrokenVessel: params.shape.reqRepairedBrokenVessel,
  requiredEmbeddedLiquidRecovery: params.shape.reqEmbeddedLiquidRecovery,
  requiredActorTypes: params.shape.reqActorTypes,
  requiredBoardings: params.shape.reqBoardings,
  requiredDoorLocks: params.shape.reqDoorLocks,
  requiredLockedDoorFurniture: params.shape.reqLockedDoorFurniture,
  requiredUnlockedKeyedDoors: params.shape.reqUnlockedKeyedDoors,
  requiredEmptyVessels: params.shape.reqEmptyVessels,
  requiredReceivableVehicleTank: params.shape.reqReceivableVehicleTank,
  requiredCutTool: params.shape.reqCutTool,
  requiredIgniterCycles: params.shape.reqIgniterCycles,
  cablesNeeded: params.cablesNeeded,
  neededLiquidList: params.shape.finiteLiquidList,
  trackAllPicks: params.trackAllPicks,
});

const collectConditionalRemovalChoiceGroups = (world: WorldSources, cone: ConeData): Set<string> => {
  const out = new Set<string>();
  for (const cond of world.conditionallyRemovableFurniture) {
    if (!cone.coneFurniture.has(cond.furniture)) {
      continue;
    }
    for (const tag of cond.exclusiveChoices ?? []) {
      out.add(tag.group);
    }
  }
  for (const bIdx of cone.coneBlockerIndices) {
    const blocker = world.conditionalBlockers[bIdx];
    for (const tag of blocker?.exclusiveChoices ?? []) {
      out.add(tag.group);
    }
  }
  return out;
};

const collectPowerWitnessChoiceGroups = (state: ConstructiveClosureView, cone: ConeData): Set<string> => {
  const out = new Set<string>();
  for (const mId of cone.coneMachines) {
    for (const w of getMachinePowerSummary(state, mId).dedupedForDeficit) {
      for (const tag of w.exclusiveChoices) {
        out.add(tag.group);
      }
    }
  }
  return out;
};

const formatConditionalRemovalsForGroupVariant = (
  world: WorldSources,
  cone: ConeData,
  groupId: string,
): Map<number, string> => {
  const byVar = new Map<number, string[]>();
  for (const cond of world.conditionallyRemovableFurniture) {
    if (!cone.coneFurniture.has(cond.furniture)) {
      continue;
    }
    const matching = (cond.exclusiveChoices ?? []).filter((t) => t.group === groupId);
    if (matching.length === 0) {
      continue;
    }
    const rest = (cond.exclusiveChoices ?? [])
      .filter((t) => t.group !== groupId)
      .map((t) => `${t.group}:${t.variant}:${t.minCount ?? 1}`)
      .sort(compareCodeUnits)
      .join(',');
    const entry = `${serializeConditionalRemovalsTopology([cond], world.conditionalBlockers)}{${rest}}`;
    for (const t of matching) {
      const list = byVar.get(t.variant) ?? [];
      list.push(`${t.minCount ?? 1}:${entry}`);
      byVar.set(t.variant, list);
    }
  }
  const out = new Map<number, string>();
  for (const [vIdx, list] of byVar) {
    list.sort(compareCodeUnits);
    out.set(vIdx, list.join(';'));
  }
  return out;
};

const canonicalWitnessSigForGroup = (w: PowerGridWitness, groupId: string): string => {
  const otherExcl = w.exclusiveChoices
    .filter((t) => t.group !== groupId)
    .map((t) => `${t.group}:${t.variant}:${t.minCount ?? 1}`)
    .sort(compareCodeUnits)
    .join(',');
  const nodesSig = w.nodes
    .map((n) => `${n.furniture}:${n.device.kind}:${formatCondNum(n.fuelLitres)}:${formatCondNum(n.storedShare)}`)
    .sort(compareCodeUnits)
    .join(',');
  const reqs = [...w.requiredCraftedEntities].sort(compareCodeUnits).join(',');
  const svcs = w.requiredServiceNodes
    .map((sn) => `${sn.furniture}=${serializePartRequirements(sn.partRequirements)}`)
    .sort(compareCodeUnits)
    .join(';');
  const liqs = [...w.tankLiquids].sort(compareCodeUnits).join(',');
  return `${w.targetFurniture}|${formatCondNum(w.maxCoverGameSeconds)}|${w.cablesNeeded}|${otherExcl}|${nodesSig}|${reqs}|${svcs}|${liqs}|${w.helperPools.length}`;
};

const witnessSigsByPowerEvalCache = new WeakMap<PowerEvaluation, Map<string, Map<string, Map<number, string[]>>>>();

const collectMachineWitnessSigsForGroup = (
  list: readonly PowerGridWitness[],
  groupId: string,
): Map<number, string[]> | undefined => {
  let byVar: Map<number, string[]> | undefined;
  for (const w of list) {
    if (!w.exclusiveChoices.some((t) => t.group === groupId)) {
      continue;
    }
    const sig = canonicalWitnessSigForGroup(w, groupId);
    byVar ??= new Map();
    for (const t of w.exclusiveChoices) {
      if (t.group !== groupId) {
        continue;
      }
      const entries = byVar.get(t.variant) ?? [];
      entries.push(`${t.minCount ?? 1}:${sig}`);
      byVar.set(t.variant, entries);
    }
  }
  return byVar;
};

const getPowerWitnessSigsByGroup = (
  power: PowerEvaluation,
  groupId: string,
): ReadonlyMap<string, ReadonlyMap<number, readonly string[]>> => {
  let byGroup = witnessSigsByPowerEvalCache.get(power);
  if (!byGroup) {
    byGroup = new Map();
    witnessSigsByPowerEvalCache.set(power, byGroup);
  }
  let byMachine = byGroup.get(groupId);
  if (byMachine) {
    return byMachine;
  }
  byMachine = new Map();
  for (const [mId, list] of power.witnessesByFurniture ?? []) {
    const byVar = collectMachineWitnessSigsForGroup(list, groupId);
    if (byVar) {
      byMachine.set(mId, byVar);
    }
  }
  byGroup.set(groupId, byMachine);
  return byMachine;
};

const formatPowerWitnessesForGroupVariant = (
  state: ConstructiveClosureView,
  cone: ConeData,
  groupId: string,
): Map<number, string> => {
  const byMachine = getPowerWitnessSigsByGroup(state.power, groupId);
  const byVar = new Map<number, string[]>();
  for (const mId of cone.coneMachines) {
    const mVars = byMachine.get(mId);
    if (!mVars) {
      continue;
    }
    for (const [vIdx, sigs] of mVars) {
      let list = byVar.get(vIdx);
      if (!list) {
        list = [];
        byVar.set(vIdx, list);
      }
      for (const s of sigs) {
        list.push(s);
      }
    }
  }
  const out = new Map<number, string>();
  for (const [vIdx, list] of byVar) {
    list.sort(compareCodeUnits);
    out.set(vIdx, list.join(';'));
  }
  return out;
};

const computeGroupStructuralSig = (
  world: WorldSources,
  shape: PreparedBundleShape,
  groupId: string,
  visiting: Set<string>,
): string => {
  const cached = shape.groupStructuralSigCache.get(groupId);
  if (cached !== undefined) {
    return cached;
  }
  if (
    visiting.has(groupId) ||
    shape.conditionalRemovalChoiceGroups.has(groupId) ||
    shape.powerWitnessChoiceGroups.has(groupId)
  ) {
    return `id:${groupId}`;
  }
  const group = world.placementChoiceGroups.get(groupId);
  if (!group) {
    return `id:${groupId}`;
  }
  visiting.add(groupId);
  const childSig = (cId: string): string => computeGroupStructuralSig(world, shape, cId, visiting);
  const variantSigs: string[] = [];
  for (let vIdx = 0; vIdx < group.variants.length; vIdx += 1) {
    const cap = group.variantCaps ? (group.variantCaps[vIdx] ?? group.initialCount ?? 1) : -1;
    const key = projectedVariantKey({
      variant: group.variants[vIdx]!,
      cone: shape.baseCone,
      conditionalBlockers: world.conditionalBlockers,
      relevantBudgets: shape.baseRelevantBudgets,
      relevantGroupIds: shape.baseRelevantGroupIds,
      directPlacedBlocks: world.directPlacedBlocks,
      skip: shape.skipReplenishing,
      childGroupSig: childSig,
    });
    variantSigs.push(`${cap}:${key}`);
  }
  visiting.delete(groupId);
  variantSigs.sort(compareCodeUnits);
  const sig = `g(${group.initialCount ?? 1}|${variantSigs.join('^')})`;
  shape.groupStructuralSigCache.set(groupId, sig);
  return sig;
};

const getCanonicalVariantMapForGroup = (
  world: WorldSources,
  state: ConstructiveClosureView,
  shape: PreparedBundleShape,
  group: PlacementChoiceGroup,
): readonly number[] => {
  let map = shape.variantCanonByGroup.get(group.id);
  if (map) {
    return map;
  }
  const crByVar = shape.conditionalRemovalChoiceGroups.has(group.id)
    ? formatConditionalRemovalsForGroupVariant(world, shape.baseCone, group.id)
    : undefined;
  const pwByVar = shape.powerWitnessChoiceGroups.has(group.id)
    ? formatPowerWitnessesForGroupVariant(state, shape.baseCone, group.id)
    : undefined;
  const childSig = (cId: string): string => computeGroupStructuralSig(world, shape, cId, new Set([group.id]));
  const firstBySig = new Map<string, number>();
  const canon: number[] = [];
  for (let vIdx = 0; vIdx < group.variants.length; vIdx += 1) {
    const baseSig = projectedVariantKey({
      variant: group.variants[vIdx]!,
      cone: shape.baseCone,
      conditionalBlockers: world.conditionalBlockers,
      relevantBudgets: shape.baseRelevantBudgets,
      relevantGroupIds: shape.baseRelevantGroupIds,
      directPlacedBlocks: world.directPlacedBlocks,
      skip: shape.skipReplenishing,
      childGroupSig: childSig,
    });
    const sig = `${baseSig}|cr=${crByVar?.get(vIdx) ?? ''}|pw=${pwByVar?.get(vIdx) ?? ''}`;
    const prev = firstBySig.get(sig);
    if (prev === undefined) {
      firstBySig.set(sig, vIdx);
      canon.push(vIdx);
    } else {
      canon.push(prev);
    }
  }
  map = canon;
  shape.variantCanonByGroup.set(group.id, map);
  return map;
};

const pushUnseenGroupChildren = (
  world: WorldSources,
  groupId: string,
  seen: ReadonlySet<string>,
  stack: string[],
): void => {
  const cg = world.placementChoiceGroups.get(groupId);
  if (!cg) {
    return;
  }
  for (const cv of cg.variants) {
    for (const nextId of cv.childGroups) {
      if (!seen.has(nextId)) {
        stack.push(nextId);
      }
    }
  }
};

const variantHasLockedDescendant = (
  world: WorldSources,
  variant: PlacementVariantDelta,
  lockedByGroup: ReadonlyMap<string, ReadonlyMap<number, number>>,
): boolean => {
  if (variant.childGroups.length === 0) {
    return false;
  }
  const seen = new Set<string>();
  const stack = [...variant.childGroups];
  while (stack.length > 0) {
    const cId = stack.pop()!;
    if (seen.has(cId)) {
      continue;
    }
    seen.add(cId);
    if (lockedByGroup.has(cId)) {
      return true;
    }
    pushUnseenGroupChildren(world, cId, seen, stack);
  }
  return false;
};

const hasUniqueRootAncestorChain = (world: WorldSources, rev: WorldExclusiveReverseIndex, gId: string): boolean => {
  const seen = new Set<string>([gId]);
  let cur = gId;
  while (true) {
    const par = rev.childParentOf.get(cur);
    if (!par) {
      return true;
    }
    if (
      seen.has(par.groupId) ||
      rev.childParentMulti.has(par.groupId) ||
      !world.placementChoiceGroups.has(par.groupId)
    ) {
      return false;
    }
    seen.add(par.groupId);
    cur = par.groupId;
  }
};

const isLocallyValidIrrelevantLockedGroup = (
  world: WorldSources,
  rev: WorldExclusiveReverseIndex,
  gId: string,
  locked: ReadonlyMap<number, number>,
): boolean => {
  const group = world.placementChoiceGroups.get(gId);
  if (!group || rev.childParentMulti.has(gId)) {
    return false;
  }
  const draws = group.initialCount ?? 1;
  let total = 0;
  for (const [vIdx, minCount] of locked) {
    const cap = group.variantCaps ? (group.variantCaps[vIdx] ?? draws) : draws;
    if (vIdx < 0 || vIdx >= group.variants.length || minCount > cap) {
      return false;
    }
    total += minCount;
  }
  return total <= draws && hasUniqueRootAncestorChain(world, rev, gId);
};

const canonicalizeLockedVariantsForGroup = (params: {
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly shape: PreparedBundleShape;
  readonly group: PlacementChoiceGroup;
  readonly locked: ReadonlyMap<number, number>;
  readonly lockedByGroup: ReadonlyMap<string, ReadonlyMap<number, number>>;
}): Map<number, number> | undefined => {
  const { world, state, shape, group, locked, lockedByGroup } = params;
  if (group.variantCaps) {
    return new Map(locked);
  }
  const canon = getCanonicalVariantMapForGroup(world, state, shape, group);
  const merged = new Map<number, number>();
  for (const [vIdx, minCount] of locked) {
    if (vIdx < 0 || vIdx >= group.variants.length) {
      return undefined;
    }
    const cIdx = variantHasLockedDescendant(world, group.variants[vIdx]!, lockedByGroup) ? vIdx : canon[vIdx]!;
    merged.set(cIdx, (merged.get(cIdx) ?? 0) + minCount);
  }
  return merged;
};

const formatCanonicalLockedChoices = (
  relevantLockedByGroup: ReadonlyMap<string, ReadonlyMap<number, number>>,
): { readonly canonicalChoices: readonly ExclusiveTag[]; readonly cacheKey: string } => {
  const canonicalChoices: ExclusiveTag[] = [];
  const keyParts: string[] = [];
  for (const gId of [...relevantLockedByGroup.keys()].sort(compareCodeUnits)) {
    const m = relevantLockedByGroup.get(gId)!;
    for (const vIdx of [...m.keys()].sort((a, b) => a - b)) {
      const minCount = m.get(vIdx)!;
      canonicalChoices.push({ group: gId, variant: vIdx, minCount });
      keyParts.push(`${gId}:${vIdx}:${minCount}`);
    }
  }
  return { canonicalChoices, cacheKey: keyParts.join(',') };
};

const projectLockedChoicesForShape = (params: {
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly rev: WorldExclusiveReverseIndex;
  readonly shape: PreparedBundleShape;
  readonly lockedChoices: readonly ExclusiveTag[];
}):
  | { readonly fallback: true }
  | {
      readonly fallback: false;
      readonly relevantLockedByGroup: Map<string, Map<number, number>>;
      readonly canonicalChoices: readonly ExclusiveTag[];
      readonly cacheKey: string;
    } => {
  const { world, state, rev, shape, lockedChoices } = params;
  if (lockedChoices.length === 0) {
    return { fallback: false, relevantLockedByGroup: new Map(), canonicalChoices: [], cacheKey: '' };
  }
  const lockedByGroup = buildLockedGroupMap(world, lockedChoices, new Set());
  const relevantLockedByGroup = new Map<string, Map<number, number>>();
  for (const [gId, locked] of lockedByGroup) {
    if (!shape.baseRelevantGroups.has(gId)) {
      if (!isLocallyValidIrrelevantLockedGroup(world, rev, gId, locked)) {
        return { fallback: true };
      }
      continue;
    }
    const group = world.placementChoiceGroups.get(gId);
    const mapped = group
      ? canonicalizeLockedVariantsForGroup({ world, state, shape, group, locked, lockedByGroup })
      : undefined;
    if (!mapped) {
      return { fallback: true };
    }
    relevantLockedByGroup.set(gId, mapped);
  }
  return { fallback: false, relevantLockedByGroup, ...formatCanonicalLockedChoices(relevantLockedByGroup) };
};

const snapshotDestructibleFurniture = (
  env: InternalEnv,
  s: SearchState,
  destructibleList: readonly string[],
): Map<string, number> => {
  const out = new Map<string, number>();
  for (const fId of destructibleList) {
    out.set(fId, survivingPowerFurnCount(env.index, env.cone, s.stock, fId));
  }
  return out;
};

const MAX_WITNESSES_PER_FRONTIER_POINT = 16;

interface BundleWitnessRecord {
  readonly availableCables: number;
  readonly survivingFurniture: ReadonlyMap<string, number> | undefined;
  readonly state: SearchState | undefined;
}

const survivingMapDominates = (
  a: ReadonlyMap<string, number> | undefined,
  b: ReadonlyMap<string, number> | undefined,
): boolean => {
  if (!b) {
    return true;
  }
  if (!a) {
    return false;
  }
  for (const [fId, cnt] of b) {
    if ((a.get(fId) ?? 0) < cnt) {
      return false;
    }
  }
  return true;
};

const witnessRecordDominates = (
  a: BundleWitnessRecord,
  b: BundleWitnessRecord,
  preserveChoiceProvenance: boolean,
): boolean => {
  if (preserveChoiceProvenance) {
    return false;
  }
  return a.availableCables >= b.availableCables && survivingMapDominates(a.survivingFurniture, b.survivingFurniture);
};

const appendFrontierTieWitness = (params: {
  readonly bucket: BundleWitnessRecord[];
  readonly candidate: BundleWitnessRecord;
  readonly preserveChoiceProvenance: boolean;
}): void => {
  const { bucket, candidate, preserveChoiceProvenance } = params;
  for (const existing of bucket) {
    if (witnessRecordDominates(existing, candidate, preserveChoiceProvenance)) {
      return;
    }
  }
  if (!preserveChoiceProvenance) {
    for (let i = bucket.length - 1; i >= 0; i -= 1) {
      if (witnessRecordDominates(candidate, bucket[i]!, false)) {
        bucket.splice(i, 1);
      }
    }
  }
  if (bucket.length < MAX_WITNESSES_PER_FRONTIER_POINT) {
    bucket.push(candidate);
  }
};

const pruneDominatedParetoEntries = (params: {
  readonly frontier: number[][];
  readonly frontierWitnesses: BundleWitnessRecord[][];
  readonly vec: readonly number[];
}): void => {
  const { frontier, frontierWitnesses, vec } = params;
  for (let i = frontier.length - 1; i >= 0; i -= 1) {
    if (vec.every((v, idx) => v >= frontier[i]![idx]! - EPSILON)) {
      frontier.splice(i, 1);
      frontierWitnesses.splice(i, 1);
    }
  }
};

const recordParetoLiquidsWithWitnesses = (params: {
  readonly frontier: number[][];
  readonly frontierWitnesses: BundleWitnessRecord[][];
  readonly vec: number[];
  readonly record: BundleWitnessRecord;
  readonly preserveChoiceProvenance: boolean;
}): { readonly added: boolean; readonly truncated: boolean } => {
  const { frontier, frontierWitnesses, vec, record, preserveChoiceProvenance } = params;
  for (let j = 0; j < frontier.length; j += 1) {
    const existing = frontier[j]!;
    if (existing.every((v, i) => v >= vec[i]! - EPSILON)) {
      if (vec.every((v, i) => v >= existing[i]! - EPSILON)) {
        appendFrontierTieWitness({
          bucket: frontierWitnesses[j]!,
          candidate: record,
          preserveChoiceProvenance,
        });
      }
      return { added: false, truncated: false };
    }
  }
  pruneDominatedParetoEntries({ frontier, frontierWitnesses, vec });
  if (frontier.length >= MAX_BUNDLE_LIQUID_FRONTIER) {
    return { added: false, truncated: true };
  }
  frontier.push(vec);
  frontierWitnesses.push([record]);
  return { added: true, truncated: false };
};

const toFrontierWitnessSummaries = (
  records: readonly (readonly BundleWitnessRecord[])[],
): readonly (readonly ConstructiveBundleWitnessSummary[])[] =>
  records.map((bucket) =>
    bucket.map((r) => ({ availableCables: r.availableCables, survivingFurniture: r.survivingFurniture })),
  );

const parseCommittedPicksMap = (raw: ReadonlyMap<string, number>): Map<string, Map<number, number>> => {
  const byGroup = new Map<string, Map<number, number>>();
  for (const [key, cnt] of raw) {
    if (cnt <= 0) {
      continue;
    }
    const sep = key.lastIndexOf('\0');
    const gId = key.slice(0, sep);
    const vIdx = Number(key.slice(sep + 1));
    let m = byGroup.get(gId);
    if (!m) {
      m = new Map();
      byGroup.set(gId, m);
    }
    m.set(vIdx, cnt);
  }
  return byGroup;
};

const groupAncestorDepth = (world: WorldSources, rev: WorldExclusiveReverseIndex, gId: string): number => {
  let depth = 0;
  let cur = gId;
  const seen = new Set<string>([gId]);
  while (true) {
    const par = rev.childParentOf.get(cur);
    if (!par || seen.has(par.groupId) || !world.placementChoiceGroups.has(par.groupId)) {
      return depth;
    }
    seen.add(par.groupId);
    depth += 1;
    cur = par.groupId;
  }
};

const creditOverlayChildren = (
  world: WorldSources,
  childGroups: readonly string[],
  need: number,
  pending: Map<string, number>,
): void => {
  for (const childId of childGroups) {
    if (pending.has(childId)) {
      const child = world.placementChoiceGroups.get(childId);
      pending.set(childId, (pending.get(childId) ?? 0) + need * (child?.initialCount ?? 1));
    }
  }
};

const applyLockedGroupOverlayStep = (params: {
  readonly world: WorldSources;
  readonly group: PlacementChoiceGroup;
  readonly locked: ReadonlyMap<number, number>;
  readonly comm: Map<number, number>;
  readonly pending: Map<string, number>;
}): boolean => {
  const { world, group, locked, comm, pending } = params;
  let rem = pending.get(group.id) ?? 0;
  for (const [vIdx, minCount] of locked) {
    const have = comm.get(vIdx) ?? 0;
    const need = Math.max(0, minCount - have);
    if (need === 0) {
      continue;
    }
    const cap = group.variantCaps ? (group.variantCaps[vIdx] ?? group.initialCount ?? 1) : Number.POSITIVE_INFINITY;
    if (vIdx < 0 || vIdx >= group.variants.length || need > rem || have + need > cap) {
      return false;
    }
    rem -= need;
    comm.set(vIdx, have + need);
    creditOverlayChildren(world, group.variants[vIdx]!.childGroups, need, pending);
  }
  pending.set(group.id, rem);
  return true;
};

const canOverlayLockedChoicesOnWitness = (params: {
  readonly world: WorldSources;
  readonly rev: WorldExclusiveReverseIndex;
  readonly shape: PreparedBundleShape;
  readonly witness: OptimalUnconstrainedWitnessRecord;
  readonly relevantLockedByGroup: ReadonlyMap<string, ReadonlyMap<number, number>>;
}): boolean => {
  const { world, rev, shape, witness, relevantLockedByGroup } = params;
  const ordered = [...relevantLockedByGroup.keys()];
  if (ordered.some((gId) => rev.childParentMulti.has(gId) || !world.placementChoiceGroups.has(gId))) {
    return false;
  }
  ordered.sort((a, b) => groupAncestorDepth(world, rev, a) - groupAncestorDepth(world, rev, b));
  const pending = new Map<string, number>();
  const committed = new Map<string, Map<number, number>>();
  for (const gId of ordered) {
    pending.set(gId, shape.baseRelevantGroups.has(gId) ? (witness.pendingGroupCounts.get(gId) ?? 0) : 0);
    committed.set(gId, new Map(witness.committedPicks.get(gId)));
  }
  return ordered.every((gId) =>
    applyLockedGroupOverlayStep({
      world,
      group: world.placementChoiceGroups.get(gId)!,
      locked: relevantLockedByGroup.get(gId)!,
      comm: committed.get(gId)!,
      pending,
    }),
  );
};

const filterFrontierWitnessesForCables = (
  frontierWitnesses: readonly (readonly ConstructiveBundleWitnessSummary[])[] | undefined,
  cablesNeeded: number,
): readonly (readonly ConstructiveBundleWitnessSummary[])[] | undefined => {
  if (!frontierWitnesses || frontierWitnesses.length === 0) {
    return undefined;
  }
  const filtered: ConstructiveBundleWitnessSummary[][] = [];
  for (const bucket of frontierWitnesses) {
    const kept = bucket.filter((w) => w.availableCables >= cablesNeeded);
    if (kept.length === 0) {
      return undefined;
    }
    filtered.push(kept);
  }
  return filtered;
};

const lookupCachedChoicesBundle = (
  entries: readonly CachedChoicesBundleEntry[] | undefined,
  cablesNeeded: number,
): ConstructiveBundleResult | undefined => {
  if (!entries) {
    return undefined;
  }
  for (const entry of entries) {
    if (entry.solvedAtCables === cablesNeeded) {
      return entry.result;
    }
    if (entry.result.unproven) {
      continue;
    }
    if (!entry.result.feasible && entry.solvedAtCables <= cablesNeeded) {
      return entry.result;
    }
    if (entry.result.feasible && entry.solvedAtCables <= cablesNeeded) {
      const filtered = filterFrontierWitnessesForCables(entry.result.frontierWitnesses, cablesNeeded);
      if (filtered) {
        return { ...entry.result, frontierWitnesses: filtered };
      }
    }
  }
  return undefined;
};

interface BundleCoreRunOutcome {
  readonly result: ConstructiveBundleResult;
  readonly unconstrainedOptimal: OptimalUnconstrainedWitness | undefined;
}

const buildOptimalUnconstrainedWitness = (params: {
  readonly env: InternalEnv;
  readonly result: ConstructiveBundleResult;
  readonly finiteLiquidList: readonly string[];
  readonly frontier: readonly (readonly number[])[];
  readonly frontierWitnesses: readonly (readonly BundleWitnessRecord[])[];
  readonly zeroLiquidWitness: BundleWitnessRecord | undefined;
  readonly liquidDuals: readonly DualEvaluator[] | undefined;
  readonly root: SearchState;
}): OptimalUnconstrainedWitness | undefined => {
  const { env, result, finiteLiquidList, frontier, frontierWitnesses, zeroLiquidWitness, liquidDuals, root } = params;
  if (!(env.trackAllPicks && result.feasible && !result.unproven)) {
    return undefined;
  }
  let sourceRecords: readonly BundleWitnessRecord[] = [];
  if (finiteLiquidList.length === 0) {
    sourceRecords = zeroLiquidWitness ? [zeroLiquidWitness] : [];
  } else if (frontier.length === 1) {
    sourceRecords = frontierWitnesses[0] ?? [];
  }
  const witnesses: OptimalUnconstrainedWitnessRecord[] = [];
  for (const rec of sourceRecords) {
    if (!rec.state?.allCommittedPicks) {
      continue;
    }
    witnesses.push({
      availableCables: rec.availableCables,
      survivingFurniture: rec.survivingFurniture,
      committedPicks: parseCommittedPicksMap(rec.state.allCommittedPicks),
      pendingGroupCounts: new Map(rec.state.pendingGroupCounts),
    });
  }
  if (witnesses.length === 0) {
    return undefined;
  }
  let hitsZeroCableDual = finiteLiquidList.length === 0;
  if (finiteLiquidList.length > 0 && liquidDuals && liquidDuals.length === finiteLiquidList.length) {
    const vec = frontier[0]!;
    hitsZeroCableDual = finiteLiquidList.every((_, i) => vec[i]! >= liquidDuals[i]!.upperBound(root) - EPSILON);
  }
  // Any completed (`!unproven`) unconstrained solve with a single dominating frontier point yields the
  // exact global optimum over all choice commitments at `env.cablesNeeded` (and all higher cable counts
  // achieved by the matched witness), even when the linear dual relaxation is loose.
  return {
    result,
    solvedAtCables: env.cablesNeeded ?? 0,
    hitsZeroCableDual,
    witnesses,
  };
};

const runBundleSolverCore = (params: {
  readonly env: InternalEnv;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly deficitIndex: RecipeDeficitIndex;
  readonly destructibleFurnitureInCone: ReadonlySet<string>;
  readonly neededLiquidList: readonly string[];
  readonly finiteLiquidList: readonly string[];
  readonly getLiquidDuals: () => readonly DualEvaluator[];
  readonly getBundleDuals: () => BundleDuals;
}): BundleCoreRunOutcome => {
  const {
    env,
    uncontestedOps,
    deficitIndex,
    destructibleFurnitureInCone,
    neededLiquidList,
    finiteLiquidList,
    getLiquidDuals,
    getBundleDuals,
  } = params;
  const root = seedInitialState(env);
  if (!(root && normalizeState(env, root, uncontestedOps))) {
    return {
      result: { feasible: false, unproven: false, liquidMaps: [] },
      unconstrainedOptimal: undefined,
    };
  }

  const frontier: number[][] = [];
  const frontierWitnesses: BundleWitnessRecord[][] = [];
  const destructibleList = [...destructibleFurnitureInCone];
  let zeroLiquidWitness: BundleWitnessRecord | undefined;
  let feasible = false;
  let frontierTruncated = false;
  let cachedLiquidDuals: readonly DualEvaluator[] | undefined;

  const noteSolution = (s: SearchState): boolean => {
    if (!satisfiesBundle(env, s)) {
      return false;
    }
    feasible = true;
    const snap = destructibleList.length > 0 ? snapshotDestructibleFurniture(env, s, destructibleList) : undefined;
    const record: BundleWitnessRecord = {
      availableCables: cablesAvailableAfterPartNeeds(env.index, s.stock, env.requiredServiceParts ?? new Map()),
      survivingFurniture: snap,
      state: env.trackAllPicks ? cloneSearchState(s) : undefined,
    };
    if (finiteLiquidList.length === 0) {
      zeroLiquidWitness = record;
      return true;
    }
    const vec = finiteLiquidList.map((liq) => transferableLiquidInState(env, s, liq));
    const rec = recordParetoLiquidsWithWitnesses({
      frontier,
      frontierWitnesses,
      vec,
      record,
      preserveChoiceProvenance: env.trackAllPicks === true,
    });
    if (rec.truncated) {
      frontierTruncated = true;
    }
    return vec.every((v) => v === Number.POSITIVE_INFINITY);
  };

  const buildResult = (searchExhausted: boolean): BundleCoreRunOutcome => {
    const formatted = formatBundleResult({
      feasible,
      searchExhausted,
      frontierTruncated,
      truncatedCombinations: env.cone.truncatedCombinations || env.powerBindingTruncated === true,
      neededLiquidList,
      finiteLiquidList,
      replenishingLiquids: env.state.replenishingPourableLiquids ?? env.state.replenishingLiquids,
      frontier,
    });
    let witnessSummaries: readonly (readonly ConstructiveBundleWitnessSummary[])[] | undefined;
    if (formatted.feasible && !formatted.unproven) {
      if (finiteLiquidList.length === 0) {
        witnessSummaries = zeroLiquidWitness ? toFrontierWitnessSummaries([[zeroLiquidWitness]]) : undefined;
      } else {
        witnessSummaries = toFrontierWitnessSummaries(frontierWitnesses);
      }
    }
    const result: ConstructiveBundleResult = {
      ...formatted,
      destructibleFurnitureInCone,
      frontierWitnesses: witnessSummaries,
    };
    const unconstrainedOptimal = buildOptimalUnconstrainedWitness({
      env,
      result,
      finiteLiquidList,
      frontier,
      frontierWitnesses,
      zeroLiquidWitness,
      liquidDuals: cachedLiquidDuals,
      root,
    });
    return { result, unconstrainedOptimal };
  };

  if (noteSolution(root)) {
    return buildResult(false);
  }

  cachedLiquidDuals = getLiquidDuals();
  const singleLiquidDual = finiteLiquidList.length === 1 ? cachedLiquidDuals[0]?.prepared[0] : undefined;
  const liquidOnlyDuals: BundleDuals = {
    entityChecks: [],
    jointEntityDual: undefined,
    entityCount: 0,
    cableDual: undefined,
    cablesNeeded: env.cablesNeeded ?? 0,
    liquidDuals: cachedLiquidDuals,
  };
  const isFrontierOptimal = (): boolean =>
    feasible && (finiteLiquidList.length === 0 || isBundleFrontierDominated(liquidOnlyDuals, frontier, root));
  if (
    runBundleGreedy({
      env,
      deficitIndex,
      root,
      uncontestedOps,
      finiteLiquidList,
      singleLiquidDual,
      noteSolution,
      isFrontierOptimal,
    })
  ) {
    return buildResult(false);
  }

  if (isFrontierOptimal()) {
    return buildResult(false);
  }

  const duals = getBundleDuals();
  if (bundleDualsFail(duals, root)) {
    return buildResult(false);
  }

  if (feasible && isBundleFrontierDominated(duals, frontier, root)) {
    return buildResult(false);
  }

  const dfsCtx: BundleDfsContext = {
    env,
    deficitIndex,
    uncontestedOps,
    duals,
    frontier,
    hasFiniteLiquids: finiteLiquidList.length > 0,
    noteSolution,
    isFeasible: () => feasible,
    visited: new Set<string>(),
    expanded: 0,
    exhausted: false,
  };
  exploreBundleDfs(dfsCtx, root);
  return buildResult(dfsCtx.exhausted);
};

const attachNeededReplenishingLiquids = (
  result: ConstructiveBundleResult,
  neededLiquidList: readonly string[],
  replenishingLiquids: ReadonlySet<string>,
): ConstructiveBundleResult => {
  if (!result.feasible || result.liquidMaps.length === 0) {
    return result;
  }
  const neededReplenishing = neededLiquidList.filter((liq) => replenishingLiquids.has(liq));
  if (neededReplenishing.length === 0) {
    return result;
  }
  return {
    ...result,
    liquidMaps: result.liquidMaps.map((baseMap) => {
      const next = new Map(baseMap);
      for (const liq of neededReplenishing) {
        next.set(liq, Number.POSITIVE_INFINITY);
      }
      return next;
    }),
  };
};

/**
 * Creates a per-wave constructive bundle solver session over an immutable `(index, world, state)` snapshot.
 * Reuses each bundle shape's backward cone, relevant choice-group/budget projections, contention partition,
 * deficit index, and linear duals across varying `lockedChoices` and `cablesNeeded`, while pruning choice
 * locks outside the shape's relevant-group closure, canonicalizing cap-free isomorphic variants, and
 * reusing exact cable-monotonic and dual-optimal unconstrained solutions.
 */
export const createConstructiveBundleSession = (session: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly segments?: readonly PowerPhaseSegment[] | undefined;
}): ((query: Omit<ConstructiveBundleQuery, 'index' | 'world' | 'state'>) => ConstructiveBundleResult) => {
  const { index, world, state } = session;
  const segments = session.segments ?? buildPowerPhaseSegments(index.registry.dayCycle);
  const skipReplenishing = buildSkipReplenishingResources(index, world, state);
  const rev = getWorldExclusiveReverseIndex(world);
  const shapes = new Map<string, PreparedBundleShape>();

  const replPourable = state.replenishingPourableLiquids ?? state.replenishingLiquids;
  const formatBundleExtraWorldKeys = (
    query: Omit<ConstructiveBundleQuery, 'index' | 'world' | 'state'>,
  ): {
    readonly reqCutTool:
      | { readonly itemId: string; readonly strikeFuel: number; readonly cuttableBlocks: string[] }
      | undefined;
    readonly cutKey: string;
    readonly igKey: string;
    readonly rbfKey: string;
    readonly relKey: string;
    readonly retKey: string;
  } => {
    const reqCutTool = query.requiredCutTool
      ? {
          itemId: query.requiredCutTool.itemId,
          strikeFuel: query.requiredCutTool.strikeFuel,
          cuttableBlocks: [...new Set(query.requiredCutTool.cuttableBlocks)].sort(compareCodeUnits),
        }
      : undefined;
    const cutKey = reqCutTool
      ? `${reqCutTool.itemId}@${formatCondNum(reqCutTool.strikeFuel)}[${reqCutTool.cuttableBlocks.join(',')}]`
      : '';
    const ig = query.requiredIgniterCycles;
    const igKey = ig ? `${ig.cycles}:${ig.itemId ?? ''}:${ig.excludeOneOfItem ?? ''}` : '';
    const rbf = query.requiredRepairedBrokenVessel;
    const rbfKey = rbf ? `${rbf.itemId}:${rbf.liquid}` : '';
    const rel = query.requiredEmbeddedLiquidRecovery;
    const relKey = rel ? `${rel.itemId}:${rel.liquid}` : '';
    const ret = query.requiredReceivableVehicleTank;
    const retKey = ret ? `${ret.vIdx}:${ret.fitId}:${ret.liquid}` : '';
    return { reqCutTool, cutKey, igKey, rbfKey, relKey, retKey };
  };

  const normalizeBundleWorldTargets = (query: Omit<ConstructiveBundleQuery, 'index' | 'world' | 'state'>) => {
    const reqLiquids = [...(query.requiredLiquids ?? [])]
      .filter((l) => !state.replenishingLiquids.has(l))
      .sort(compareCodeUnits);
    const neededTransferableLiquids = [...(query.neededTransferableLiquids ?? [])]
      .filter((l) => !replPourable.has(l))
      .sort(compareCodeUnits);
    const reqActorTypes = [...new Set(query.requiredActorTypes ?? [])].sort(compareCodeUnits);
    const reqBoardings = [...new Set(query.requiredBoardings ?? [])].sort(compareCodeUnits);
    const reqDoorLocks = [...new Set(query.requiredDoorLocks ?? [])].sort(compareCodeUnits);
    const reqLockedDoorFurniture = [...new Set(query.requiredLockedDoorFurniture ?? [])].sort(compareCodeUnits);
    const reqUnlockedKeyedDoors = [...new Set(query.requiredUnlockedKeyedDoors ?? [])].sort(compareCodeUnits);
    const { reqCutTool, cutKey, igKey, rbfKey, relKey, retKey } = formatBundleExtraWorldKeys(query);
    const worldKey = `${reqLiquids.join(',')}|${neededTransferableLiquids.join(',')}|${rbfKey}|${relKey}|${retKey}|${reqActorTypes.join(',')}|${reqBoardings.join(',')}|${reqDoorLocks.join(',')}|${reqLockedDoorFurniture.join(',')}|${reqUnlockedKeyedDoors.join(',')}|${cutKey}|${igKey}`;
    return {
      reqLiquids,
      neededTransferableLiquids,
      reqRepairedBrokenVessel: query.requiredRepairedBrokenVessel,
      reqEmbeddedLiquidRecovery: query.requiredEmbeddedLiquidRecovery,
      reqReceivableVehicleTank: query.requiredReceivableVehicleTank,
      reqActorTypes,
      reqBoardings,
      reqDoorLocks,
      reqLockedDoorFurniture,
      reqUnlockedKeyedDoors,
      reqCutTool,
      reqIgniterCycles: query.requiredIgniterCycles,
      worldKey,
    };
  };

  const formatBundleToolOptsKey = (query: Omit<ConstructiveBundleQuery, 'index' | 'world' | 'state'>): string => {
    const toolFuelKey = query.requiredToolFuel === undefined ? '' : formatCondNum(query.requiredToolFuel);
    return `${query.excludeFurnitureFromServiceQualities ?? ''}|${toolFuelKey}|${query.allowBrokenRequiredTool ? 1 : 0}`;
  };

  const parseBundleShapeTargets = (params: {
    readonly query: Omit<ConstructiveBundleQuery, 'index' | 'world' | 'state'>;
    readonly reqEntities: ReadonlyMap<string, number>;
    readonly reqServiceParts: ReadonlyMap<string, number>;
    readonly reqSurvivingFurniture: ReadonlyMap<string, number>;
    readonly reqPresentFurniture: ReadonlyMap<string, number>;
    readonly reqRemovableFurniture: ReadonlyMap<string, number>;
    readonly reqEmptyVessels: ReadonlyMap<string, number>;
    readonly finiteLiquidList: readonly string[];
  }) => {
    const {
      query,
      reqEntities,
      reqServiceParts,
      reqSurvivingFurniture,
      reqPresentFurniture,
      reqRemovableFurniture,
      reqEmptyVessels,
      finiteLiquidList,
    } = params;
    const qualsKey = Object.entries(query.requiredServiceQualities ?? {})
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([q, lvl]) => `${q}=${lvl}`)
      .join(',');
    const reqsKey = serializePartRequirements(
      query.requiredServicePartRequirements ??
        (query.requiredServiceParts ?? []).map((item) => ({ item, minCondition: 0 })),
    );
    const reqVehicleOutcomes = countNumberEntries(query.requiredVehicleOutcomes);
    const reqVehiclePeels = countStringEntries(
      (query.requiredVehiclePeels ?? []).map((p) => `${VEH_PEEL_PFX}${p.vIdx}:${p.fitId}`),
    );
    const reqTargetVehiclePeels =
      query.requiredTargetVehiclePeels === undefined
        ? undefined
        : countStringEntries(query.requiredTargetVehiclePeels.map((p) => `${VEH_PEEL_PFX}${p.vIdx}:${p.fitId}`));
    const reqServiceStagesCount = query.preliminaryServiceStages?.length ?? 0;
    const reqSurvivingVehicleFittings = [
      ...new Set((query.requiredSurvivingVehicleFittings ?? []).map((p) => `${VEH_PFX}${p.vIdx}:${p.fitId}`)),
    ].sort(compareCodeUnits);
    const reqSurvivingVehicleOutcomes = [...new Set(query.requiredSurvivingVehicleOutcomes ?? [])].sort(
      (a, b) => a - b,
    );
    const {
      reqLiquids,
      neededTransferableLiquids,
      reqRepairedBrokenVessel,
      reqEmbeddedLiquidRecovery,
      reqReceivableVehicleTank,
      reqActorTypes,
      reqBoardings,
      reqDoorLocks,
      reqLockedDoorFurniture,
      reqUnlockedKeyedDoors,
      reqCutTool,
      reqIgniterCycles,
      worldKey,
    } = normalizeBundleWorldTargets(query);
    const targetPeelsKey = reqTargetVehiclePeels === undefined ? '*' : serializeCountMap(reqTargetVehiclePeels);
    const shapeKey = [
      serializeCountMap(reqEntities),
      query.cablesNeeded > 0 ? '1' : '0',
      finiteLiquidList.join(','),
      serializeCountMap(reqServiceParts),
      reqsKey,
      qualsKey,
      query.requiredToolItem ?? '',
      formatBundleToolOptsKey(query),
      serializePreliminaryStages(query.preliminaryServiceStages),
      serializeCountMap(reqSurvivingFurniture),
      serializeCountMap(reqPresentFurniture),
      serializeCountMap(reqRemovableFurniture),
      serializeNumberCountMap(reqVehicleOutcomes),
      serializeCountMap(reqVehiclePeels),
      targetPeelsKey,
      reqSurvivingVehicleOutcomes.join(','),
      reqSurvivingVehicleFittings.join(','),
      serializeCountMap(reqEmptyVessels),
      worldKey,
    ].join('|');
    return {
      shapeKey,
      reqVehicleOutcomes,
      reqVehiclePeels,
      reqTargetVehiclePeels,
      reqServiceStagesCount,
      reqSurvivingVehicleFittings,
      reqSurvivingVehicleOutcomes,
      reqLiquids,
      neededTransferableLiquids,
      reqRepairedBrokenVessel,
      reqEmbeddedLiquidRecovery,
      reqReceivableVehicleTank,
      reqActorTypes,
      reqBoardings,
      reqDoorLocks,
      reqLockedDoorFurniture,
      reqUnlockedKeyedDoors,
      reqCutTool,
      reqIgniterCycles,
    };
  };

  const getOrBuildShape = (params: {
    readonly query: Omit<ConstructiveBundleQuery, 'index' | 'world' | 'state'>;
    readonly reqEntities: Map<string, number>;
    readonly reqServiceParts: Map<string, number>;
    readonly reqServicePartReqs: Map<string, number[]>;
    readonly reqSurvivingFurniture: Map<string, number>;
    readonly reqPresentFurniture: Map<string, number>;
    readonly reqRemovableFurniture: Map<string, number>;
    readonly reqEmptyVessels: Map<string, number>;
    readonly finiteLiquidList: readonly string[];
  }): PreparedBundleShape => {
    const {
      query,
      reqEntities,
      reqServiceParts,
      reqServicePartReqs,
      reqSurvivingFurniture,
      reqPresentFurniture,
      reqRemovableFurniture,
      reqEmptyVessels,
      finiteLiquidList,
    } = params;
    const {
      shapeKey,
      reqVehicleOutcomes,
      reqVehiclePeels,
      reqTargetVehiclePeels,
      reqServiceStagesCount,
      reqSurvivingVehicleFittings,
      reqSurvivingVehicleOutcomes,
      reqLiquids,
      neededTransferableLiquids,
      reqRepairedBrokenVessel,
      reqEmbeddedLiquidRecovery,
      reqReceivableVehicleTank,
      reqActorTypes,
      reqBoardings,
      reqDoorLocks,
      reqLockedDoorFurniture,
      reqUnlockedKeyedDoors,
      reqCutTool,
      reqIgniterCycles,
    } = parseBundleShapeTargets({
      query,
      reqEntities,
      reqServiceParts,
      reqSurvivingFurniture,
      reqPresentFurniture,
      reqRemovableFurniture,
      reqEmptyVessels,
      finiteLiquidList,
    });
    let shape = shapes.get(shapeKey);
    if (shape) {
      return shape;
    }
    const { cone: baseCone } = buildBundleCone({
      query: { ...query, index, world, state, lockedChoices: [] },
      reqEntities,
      reqServiceParts,
      reqServicePartReqs,
      reqSurvivingFurniture,
      reqPresentFurniture,
      reqRemovableFurniture,
      reqEmptyVessels,
      neededLiquidList: finiteLiquidList,
    });
    const coneTrainingRoles = collectConeTrainingRoles(index, state, baseCone);
    const { relevantBudgets: baseRelevantBudgets, relevantGroups: baseRelevantGroups } =
      collectRelevantExclusiveSources(world, baseCone, skipReplenishing);
    const baseEnv: InternalEnv = {
      index,
      world,
      state,
      directOnly: false,
      segments,
      cone: baseCone,
      relevantBudgets: baseRelevantBudgets,
      relevantGroups: baseRelevantGroups,
      lockedByGroup: new Map(),
      lockedChoices: [],
      repairTargetMode: false,
      requiredEntities: reqEntities,
      requiredServiceParts: reqServiceParts,
      requiredServicePartReqs: reqServicePartReqs,
      requiredServiceQualities: query.requiredServiceQualities,
      excludeFurnitureFromServiceQualities: query.excludeFurnitureFromServiceQualities,
      requiredToolItem: query.requiredToolItem,
      requiredToolFuel: query.requiredToolFuel,
      allowBrokenRequiredTool: query.allowBrokenRequiredTool,
      requiredServiceStagesCount: reqServiceStagesCount,
      requiredSurvivingFurniture: reqSurvivingFurniture,
      requiredPresentFurniture: reqPresentFurniture,
      requiredRemovableFurniture: reqRemovableFurniture,
      requiredVehicleOutcomes: reqVehicleOutcomes,
      requiredVehiclePeels: reqVehiclePeels,
      requiredTargetVehiclePeels: reqTargetVehiclePeels,
      requiredSurvivingVehicleOutcomes: reqSurvivingVehicleOutcomes,
      requiredSurvivingVehicleFittings: reqSurvivingVehicleFittings,
      requiredLiquids: reqLiquids,
      neededTransferableLiquids,
      requiredRepairedBrokenVessel: reqRepairedBrokenVessel,
      requiredEmbeddedLiquidRecovery: reqEmbeddedLiquidRecovery,
      requiredActorTypes: reqActorTypes,
      requiredBoardings: reqBoardings,
      requiredDoorLocks: reqDoorLocks,
      requiredLockedDoorFurniture: reqLockedDoorFurniture,
      requiredUnlockedKeyedDoors: reqUnlockedKeyedDoors,
      requiredEmptyVessels: reqEmptyVessels,
      requiredReceivableVehicleTank: reqReceivableVehicleTank,
      requiredCutTool: reqCutTool,
      requiredIgniterCycles: reqIgniterCycles,
      cablesNeeded: query.cablesNeeded > 0 ? 1 : 0,
      neededLiquidList: finiteLiquidList,
    };
    const { uncontestedOps, contestedOps } = analyzeContention(baseEnv);
    const deficitIndex = buildRecipeDeficitIndex(baseEnv, contestedOps);
    shape = {
      reqEntities,
      reqServiceParts,
      reqServicePartReqs,
      reqServiceQualities: query.requiredServiceQualities,
      excludeFurnitureFromServiceQualities: query.excludeFurnitureFromServiceQualities,
      reqToolItem: query.requiredToolItem,
      reqToolFuel: query.requiredToolFuel,
      allowBrokenRequiredTool: query.allowBrokenRequiredTool,
      reqServiceStagesCount,
      reqSurvivingFurniture,
      reqPresentFurniture,
      reqRemovableFurniture,
      reqVehicleOutcomes,
      reqVehiclePeels,
      reqTargetVehiclePeels,
      reqSurvivingVehicleOutcomes,
      reqSurvivingVehicleFittings,
      reqLiquids,
      neededTransferableLiquids,
      reqRepairedBrokenVessel,
      reqEmbeddedLiquidRecovery,
      reqActorTypes,
      reqBoardings,
      reqDoorLocks,
      reqLockedDoorFurniture,
      reqUnlockedKeyedDoors,
      reqEmptyVessels,
      reqReceivableVehicleTank,
      reqCutTool,
      reqIgniterCycles,
      neededLiquidList: finiteLiquidList,
      finiteLiquidList,
      baseCone,
      coneTrainingRoles,
      skipReplenishing,
      baseRelevantBudgets,
      baseRelevantGroups,
      baseRelevantGroupIds: new Set(baseRelevantGroups.keys()),
      uncontestedOps,
      contestedOps,
      deficitIndex,
      destructibleFurnitureInCone: collectDestructibleFurnitureInCone(baseCone),
      groupStructuralSigCache: new Map(),
      conditionalRemovalChoiceGroups: collectConditionalRemovalChoiceGroups(world, baseCone),
      powerWitnessChoiceGroups: collectPowerWitnessChoiceGroups(state, baseCone),
      variantCanonByGroup: new Map(),
      cacheByChoices: new Map(),
      unconstrainedOptimal: undefined,
      liquidDuals: undefined,
      entityAndCableDuals: undefined,
    };
    shapes.set(shapeKey, shape);
    return shape;
  };

  const tryLookupSessionCache = (params: {
    readonly shape: PreparedBundleShape;
    readonly cablesNeeded: number;
    readonly cacheKey: string;
    readonly relevantLockedByGroup: ReadonlyMap<string, ReadonlyMap<number, number>>;
  }): ConstructiveBundleResult | undefined => {
    const { shape, cablesNeeded, cacheKey, relevantLockedByGroup } = params;
    const cached = lookupCachedChoicesBundle(shape.cacheByChoices.get(cacheKey), cablesNeeded);
    if (cached) {
      return cached;
    }
    if (cacheKey !== '') {
      const unconstrained = lookupCachedChoicesBundle(shape.cacheByChoices.get(''), cablesNeeded);
      if (unconstrained && !unconstrained.feasible && !unconstrained.unproven) {
        return unconstrained;
      }
    }
    const opt = shape.unconstrainedOptimal;
    if (
      relevantLockedByGroup.size > 0 &&
      opt &&
      (shape.finiteLiquidList.length === 0 || cablesNeeded >= opt.solvedAtCables || opt.hitsZeroCableDual)
    ) {
      const matching = opt.witnesses.filter(
        (witness) =>
          cablesNeeded <= witness.availableCables &&
          canOverlayLockedChoicesOnWitness({
            world,
            rev,
            shape,
            witness,
            relevantLockedByGroup,
          }),
      );
      if (matching.length > 0) {
        return {
          ...opt.result,
          frontierWitnesses: [
            matching.map((w) => ({
              availableCables: w.availableCables,
              survivingFurniture: w.survivingFurniture,
            })),
          ],
        };
      }
    }
    return undefined;
  };

  const buildQueryConeAndGroups = (
    shape: PreparedBundleShape,
    relevantLockedByGroup: ReadonlyMap<string, ReadonlyMap<number, number>>,
  ): { readonly cone: ConeData; readonly relevantGroups: Map<string, ConeGroupRef> } => {
    if (relevantLockedByGroup.size === 0) {
      return { cone: shape.baseCone, relevantGroups: shape.baseRelevantGroups };
    }
    const relevantGroups = new Map(shape.baseRelevantGroups);
    const tracked = new Set(shape.baseCone.trackedChoiceGroups);
    for (const gId of relevantLockedByGroup.keys()) {
      tracked.add(gId);
      const group = world.placementChoiceGroups.get(gId)!;
      relevantGroups.set(gId, { group, variants: allPositiveCapVariants(group) });
    }
    return { cone: { ...shape.baseCone, trackedChoiceGroups: tracked }, relevantGroups };
  };

  return (query) => {
    if (query.initialPoolOverride !== undefined) {
      return solveConstructiveBundle({ ...query, index, world, state });
    }
    if (!choicesCompatible(query.lockedChoices, [], world.placementChoiceGroups)) {
      return { feasible: false, unproven: false, liquidMaps: [] };
    }
    const reqEntities = countStringEntries(query.requiredCraftedEntities);
    const reqServiceParts = countStringEntries(query.requiredServiceParts);
    const reqServicePartReqs = resolveQueryServicePartReqs(query);
    const reqSurvivingFurniture = countStringEntries(query.requiredSurvivingFurniture);
    const reqPresentFurniture = countStringEntries(query.requiredPresentFurniture);
    const reqRemovableFurniture = countStringEntries(query.requiredRemovableFurniture);
    const reqEmptyVessels = countStringEntries(query.requiredEmptyVessels);
    const neededLiquidList = [...query.neededLiquids].sort(compareCodeUnits);
    const finiteLiquidList = neededLiquidList.filter((l) => !replPourable.has(l));
    const shape = getOrBuildShape({
      query,
      reqEntities,
      reqServiceParts,
      reqServicePartReqs,
      reqSurvivingFurniture,
      reqPresentFurniture,
      reqRemovableFurniture,
      reqEmptyVessels,
      finiteLiquidList,
    });
    const projected = projectLockedChoicesForShape({
      world,
      state,
      rev,
      shape,
      lockedChoices: query.lockedChoices,
    });
    if (projected.fallback) {
      return solveConstructiveBundle({ ...query, index, world, state });
    }
    const fastHit = tryLookupSessionCache({
      shape,
      cablesNeeded: query.cablesNeeded,
      cacheKey: projected.cacheKey,
      relevantLockedByGroup: projected.relevantLockedByGroup,
    });
    if (fastHit) {
      return {
        ...attachNeededReplenishingLiquids(fastHit, neededLiquidList, replPourable),
        coneTrainingRoles: shape.coneTrainingRoles,
      };
    }

    const { cone, relevantGroups } = buildQueryConeAndGroups(shape, projected.relevantLockedByGroup);

    const trackAllPicks = projected.relevantLockedByGroup.size === 0 && shape.unconstrainedOptimal === undefined;
    const env = buildBundleShapeBaseEnv({
      index,
      world,
      state,
      segments,
      shape,
      cablesNeeded: query.cablesNeeded,
      cone,
      relevantGroups,
      lockedByGroup: projected.relevantLockedByGroup,
      lockedChoices: projected.canonicalChoices,
      trackAllPicks,
    });
    const baseDualEnv = buildBundleShapeBaseEnv({
      index,
      world,
      state,
      segments,
      shape,
      cablesNeeded: query.cablesNeeded > 0 ? 1 : 0,
      cone: shape.baseCone,
      relevantGroups: shape.baseRelevantGroups,
      lockedByGroup: new Map(),
      lockedChoices: [],
    });

    const getLiquidDuals = (): readonly DualEvaluator[] => {
      shape.liquidDuals ??= finiteLiquidList.map((liq) =>
        createDualEvaluator(baseDualEnv, new Map([[`${LIQ_PFX}${liq}`, 1]])),
      );
      return shape.liquidDuals;
    };
    const getBundleDuals = (): BundleDuals => {
      const liquidDuals = getLiquidDuals();
      if (!shape.entityAndCableDuals) {
        const built = buildBundleDuals({
          env: baseDualEnv,
          reqEntities,
          reqServiceParts,
          reqSurvivingFurniture,
          cablesNeeded: query.cablesNeeded > 0 ? 1 : 0,
          finiteLiquidList,
          prebuiltLiquidDuals: liquidDuals,
        });
        shape.entityAndCableDuals = {
          entityChecks: built.entityChecks,
          jointEntityDual: built.jointEntityDual,
          entityCount: built.entityCount,
          cableDual: built.cableDual,
        };
      }
      return {
        ...shape.entityAndCableDuals,
        cablesNeeded: query.cablesNeeded,
        liquidDuals,
      };
    };

    const outcome = runBundleSolverCore({
      env,
      uncontestedOps: shape.uncontestedOps,
      deficitIndex: shape.deficitIndex,
      destructibleFurnitureInCone: shape.destructibleFurnitureInCone,
      neededLiquidList: finiteLiquidList,
      finiteLiquidList,
      getLiquidDuals,
      getBundleDuals,
    });
    const list = shape.cacheByChoices.get(projected.cacheKey) ?? [];
    list.push({
      solvedAtCables: query.cablesNeeded,
      result: outcome.result,
    });
    shape.cacheByChoices.set(projected.cacheKey, list);
    if (outcome.unconstrainedOptimal && !shape.unconstrainedOptimal) {
      shape.unconstrainedOptimal = outcome.unconstrainedOptimal;
    }
    return {
      ...attachNeededReplenishingLiquids(outcome.result, neededLiquidList, replPourable),
      coneTrainingRoles: shape.coneTrainingRoles,
    };
  };
};

const buildBundleInternalEnv = (params: {
  readonly query: ConstructiveBundleQuery;
  readonly cone: ConeData;
  readonly lockedByGroup: ReadonlyMap<string, ReadonlyMap<number, number>>;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlyMap<string, ConeGroupRef>;
  readonly reqEntities: ReadonlyMap<string, number>;
  readonly reqServiceParts: ReadonlyMap<string, number>;
  readonly reqServicePartReqs: ReadonlyMap<string, readonly number[]>;
  readonly reqSurvivingFurniture: ReadonlyMap<string, number>;
  readonly reqPresentFurniture: ReadonlyMap<string, number>;
  readonly reqRemovableFurniture: ReadonlyMap<string, number>;
  readonly reqEmptyVessels: ReadonlyMap<string, number>;
  readonly replPourable: ReadonlySet<string>;
  readonly finiteLiquidList: readonly string[];
}): InternalEnv => {
  const {
    query,
    cone,
    lockedByGroup,
    relevantBudgets,
    relevantGroups,
    reqEntities,
    reqServiceParts,
    reqServicePartReqs,
    reqSurvivingFurniture,
    reqPresentFurniture,
    reqRemovableFurniture,
    reqEmptyVessels,
    replPourable,
    finiteLiquidList,
  } = params;
  const { index, world, state, cablesNeeded, lockedChoices, initialPoolOverride } = query;
  const reqTargetVehiclePeels =
    query.requiredTargetVehiclePeels === undefined
      ? undefined
      : countStringEntries(query.requiredTargetVehiclePeels.map((p) => `${VEH_PEEL_PFX}${p.vIdx}:${p.fitId}`));
  return {
    index,
    world,
    state,
    directOnly: false,
    segments: buildPowerPhaseSegments(index.registry.dayCycle),
    cone,
    relevantBudgets,
    relevantGroups,
    lockedByGroup,
    lockedChoices,
    repairTargetMode: false,
    initialPoolOverride,
    requiredEntities: reqEntities,
    requiredServiceParts: reqServiceParts,
    requiredServicePartReqs: reqServicePartReqs,
    requiredServiceQualities: query.requiredServiceQualities,
    excludeFurnitureFromServiceQualities: query.excludeFurnitureFromServiceQualities,
    requiredToolItem: query.requiredToolItem,
    requiredToolFuel: query.requiredToolFuel,
    allowBrokenRequiredTool: query.allowBrokenRequiredTool,
    requiredServiceStagesCount: query.preliminaryServiceStages?.length ?? 0,
    requiredSurvivingFurniture: reqSurvivingFurniture,
    requiredPresentFurniture: reqPresentFurniture,
    requiredRemovableFurniture: reqRemovableFurniture,
    requiredVehicleOutcomes: countNumberEntries(query.requiredVehicleOutcomes),
    requiredVehiclePeels: countStringEntries(
      (query.requiredVehiclePeels ?? []).map((p) => `${VEH_PEEL_PFX}${p.vIdx}:${p.fitId}`),
    ),
    requiredTargetVehiclePeels: reqTargetVehiclePeels,
    requiredSurvivingVehicleOutcomes: [...new Set(query.requiredSurvivingVehicleOutcomes ?? [])].sort((a, b) => a - b),
    requiredSurvivingVehicleFittings: [
      ...new Set((query.requiredSurvivingVehicleFittings ?? []).map((p) => `${VEH_PFX}${p.vIdx}:${p.fitId}`)),
    ].sort(compareCodeUnits),
    requiredLiquids: [...(query.requiredLiquids ?? [])]
      .filter((l) => !state.replenishingLiquids.has(l))
      .sort(compareCodeUnits),
    neededTransferableLiquids: [...(query.neededTransferableLiquids ?? [])]
      .filter((l) => !replPourable.has(l))
      .sort(compareCodeUnits),
    requiredRepairedBrokenVessel: query.requiredRepairedBrokenVessel,
    requiredEmbeddedLiquidRecovery: query.requiredEmbeddedLiquidRecovery,
    requiredActorTypes: [...new Set(query.requiredActorTypes ?? [])].sort(compareCodeUnits),
    requiredBoardings: [...new Set(query.requiredBoardings ?? [])].sort(compareCodeUnits),
    requiredDoorLocks: [...new Set(query.requiredDoorLocks ?? [])].sort(compareCodeUnits),
    requiredLockedDoorFurniture: [...new Set(query.requiredLockedDoorFurniture ?? [])].sort(compareCodeUnits),
    requiredUnlockedKeyedDoors: [...new Set(query.requiredUnlockedKeyedDoors ?? [])].sort(compareCodeUnits),
    requiredEmptyVessels: reqEmptyVessels,
    requiredReceivableVehicleTank: query.requiredReceivableVehicleTank,
    requiredCutTool: query.requiredCutTool
      ? {
          itemId: query.requiredCutTool.itemId,
          strikeFuel: query.requiredCutTool.strikeFuel,
          cuttableBlocks: [...new Set(query.requiredCutTool.cuttableBlocks)].sort(compareCodeUnits),
        }
      : undefined,
    requiredIgniterCycles: query.requiredIgniterCycles,
    cablesNeeded,
    neededLiquidList: finiteLiquidList,
  };
};

/**
 * Verifies joint constructibility of `requiredCraftedEntities` and `cablesNeeded` under `lockedChoices`,
 * returning Pareto-non-dominated residual liquid maps for `neededLiquids` after all crafting/fuel deductions.
 */
export const solveConstructiveBundle = (query: ConstructiveBundleQuery): ConstructiveBundleResult => {
  const {
    index,
    world,
    state,
    requiredCraftedEntities,
    cablesNeeded,
    lockedChoices,
    neededLiquids,
    initialPoolOverride,
  } = query;
  if (!choicesCompatible(lockedChoices, [], world.placementChoiceGroups)) {
    return { feasible: false, unproven: false, liquidMaps: [] };
  }
  const reqEntities = countStringEntries(requiredCraftedEntities);
  const reqServiceParts = countStringEntries(query.requiredServiceParts);
  const reqServicePartReqs = resolveQueryServicePartReqs(query);
  const reqSurvivingFurniture = countStringEntries(query.requiredSurvivingFurniture);
  const reqPresentFurniture = countStringEntries(query.requiredPresentFurniture);
  const reqRemovableFurniture = countStringEntries(query.requiredRemovableFurniture);
  const reqEmptyVessels = countStringEntries(query.requiredEmptyVessels);
  const replPourable = state.replenishingPourableLiquids ?? state.replenishingLiquids;
  const neededLiquidList = [...neededLiquids].sort(compareCodeUnits);
  const finiteLiquidList = neededLiquidList.filter((l) => !replPourable.has(l));
  const { cone, lockedByGroup } = buildBundleCone({
    query,
    reqEntities,
    reqServiceParts,
    reqServicePartReqs,
    reqSurvivingFurniture,
    reqPresentFurniture,
    reqRemovableFurniture,
    reqEmptyVessels,
    neededLiquidList,
  });
  const coneTrainingRoles = collectConeTrainingRoles(index, state, cone);
  const skipReplenishing: SkipReplenishingResources | undefined = initialPoolOverride
    ? undefined
    : buildSkipReplenishingResources(index, world, state);
  const { relevantBudgets, relevantGroups } = collectRelevantExclusiveSources(world, cone, skipReplenishing);
  const env = buildBundleInternalEnv({
    query,
    cone,
    lockedByGroup,
    relevantBudgets,
    relevantGroups,
    reqEntities,
    reqServiceParts,
    reqServicePartReqs,
    reqSurvivingFurniture,
    reqPresentFurniture,
    reqRemovableFurniture,
    reqEmptyVessels,
    replPourable,
    finiteLiquidList,
  });
  const { uncontestedOps, contestedOps } = analyzeContention(env);
  const deficitIndex = buildRecipeDeficitIndex(env, contestedOps);
  let liquidDuals: readonly DualEvaluator[] | undefined;
  return {
    ...runBundleSolverCore({
      env,
      uncontestedOps,
      deficitIndex,
      destructibleFurnitureInCone: collectDestructibleFurnitureInCone(cone),
      neededLiquidList,
      finiteLiquidList,
      getLiquidDuals: () => {
        liquidDuals ??= finiteLiquidList.map((liq) => createDualEvaluator(env, new Map([[`${LIQ_PFX}${liq}`, 1]])));
        return liquidDuals;
      },
      getBundleDuals: () =>
        buildBundleDuals({
          env,
          reqEntities,
          reqServiceParts,
          reqSurvivingFurniture,
          cablesNeeded,
          finiteLiquidList,
          prebuiltLiquidDuals: liquidDuals,
        }),
    }).result,
    coneTrainingRoles,
  };
};

// ---- Public API 3: solveConstructiveRecipeWitness (joint operational recipe admission) ----

interface ComboDualCheck {
  readonly combo: readonly ResourceAmount[];
  readonly required: readonly { readonly key: string; readonly need: number }[];
  readonly jointDual: { readonly upperBound: (s: SearchState) => number } | undefined;
}

interface RecipeDualBundle {
  readonly targetRecipeId: string;
  readonly keyDuals: Map<string, { readonly upperBound: (s: SearchState) => number }>;
  readonly bookDual: { readonly upperBound: (s: SearchState) => number } | undefined;
  readonly coexistingDual: { readonly upperBound: (s: SearchState) => number } | undefined;
  readonly checks: ComboDualCheck[];
}

const comboKeyNeed = (inp: ResourceAmount, preserveSoleItems: ReadonlySet<string> | undefined): number =>
  inp.amount + (inp.key.startsWith(ITEM_PFX) && preserveSoleItems?.has(inp.key.slice(ITEM_PFX.length)) ? 1 : 0);

const buildComboJointDual = (
  env: InternalEnv,
  required: readonly { readonly key: string; readonly need: number }[],
  comboCount: number,
): { readonly upperBound: (s: SearchState) => number } | undefined => {
  if (required.length < 2 || comboCount > 64) {
    return undefined;
  }
  const w = new Map<string, number>();
  for (const r of required) {
    if (r.need > EPSILON) {
      w.set(r.key, 1 / r.need);
    }
  }
  return w.size >= 2 ? createDualEvaluator(env, w) : undefined;
};

const buildRecipeDualBundle = (env: InternalEnv, combos: readonly (readonly ResourceAmount[])[]): RecipeDualBundle => {
  const keyDuals = new Map<string, { readonly upperBound: (s: SearchState) => number }>();
  const getKeyDual = (key: string) => {
    let d = keyDuals.get(key);
    if (!d) {
      d = createDualEvaluator(env, new Map([[key, 1]]));
      keyDuals.set(key, d);
    }
    return d;
  };
  let bookDual: { readonly upperBound: (s: SearchState) => number } | undefined;
  if (env.requiredAnyBook && env.requiredAnyBook.length > 0) {
    bookDual = createDualEvaluator(env, new Map(env.requiredAnyBook.map((b) => [`${ITEM_PFX}${b}`, 1])));
  }
  const coexistingDual =
    env.requiredCoexistingItem === undefined ? undefined : getKeyDual(`${ITEM_PFX}${env.requiredCoexistingItem}`);
  const checks: ComboDualCheck[] = [];
  for (const combo of combos) {
    const required = combo.map((inp) => {
      const need = comboKeyNeed(inp, env.state.preserveSoleItems);
      getKeyDual(inp.key);
      return { key: inp.key, need };
    });
    const jointDual = buildComboJointDual(env, required, combos.length);
    checks.push({ combo, required, jointDual });
  }
  return { targetRecipeId: env.targetRecipe!.id, keyDuals, bookDual, coexistingDual, checks };
};

const comboPassesDual = (bundle: RecipeDualBundle, check: ComboDualCheck, s: SearchState): boolean => {
  if (bundle.bookDual && !s.learnedRecipes.has(bundle.targetRecipeId) && bundle.bookDual.upperBound(s) + DUAL_TOL < 1) {
    return false;
  }
  if (bundle.coexistingDual && bundle.coexistingDual.upperBound(s) + DUAL_TOL < 1) {
    return false;
  }
  for (const r of check.required) {
    const dual = bundle.keyDuals.get(r.key);
    if (dual && dual.upperBound(s) + DUAL_TOL < r.need) {
      return false;
    }
  }
  if (check.jointDual && check.jointDual.upperBound(s) + DUAL_TOL < check.required.length) {
    return false;
  }
  return true;
};

const seedRepairTargetKey = (recipe: RecipeDef, addSeed: (k: string) => void): void => {
  const { repair } = recipe;
  if (repair?.entity !== undefined) {
    addSeed(`${FURN_REM_PFX}${repair.entity}`);
    addSeed(`${FURN_FIX_PFX}${repair.entity}`);
    addSeed(`${FURN_ESS_PFX}${repair.entity}`);
  } else if (repair?.block !== undefined) {
    addSeed(`${BLOCK_PFX}${repair.block}`);
  } else if ('item' in recipe.result) {
    addSeed(`${ITEM_PFX}${recipe.result.item}`);
  }
};

const seedRepairActorAndBlowDeps = (env: InternalEnv, s: SearchState, addSeed: (k: string) => void): void => {
  const { index, state, cone } = env;
  const { registry } = index;
  for (const aId of cone.coneActorDamageIds) {
    if ((s.stock.get(`${ACTOR_PFX}${aId}`) ?? 0) < 1) {
      addSeed(`${ACTOR_PFX}${aId}`);
    }
  }
  for (const itemId of cone.coneRepairBlowItems) {
    if ((s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0) < 1) {
      addSeed(`${ITEM_PFX}${itemId}`);
    }
    for (const cId of registry.items.get(itemId)?.consumableSlot?.accepts ?? []) {
      if (state.items.has(cId)) {
        addSeed(`${ITEM_PFX}${cId}`);
      }
    }
  }
};

const seedCalibreAmmoDeps = (env: InternalEnv, cal: string | undefined, addSeed: (k: string) => void): void => {
  if (cal === undefined) {
    return;
  }
  for (const ammo of env.index.ammoByCalibre.get(cal) ?? []) {
    if (env.state.items.has(ammo)) {
      addSeed(`${ITEM_PFX}${ammo}`);
    }
  }
};

const seedAttachmentWearGunDeps = (
  env: InternalEnv,
  s: SearchState,
  itemId: string,
  addSeed: (k: string) => void,
): void => {
  const { index, state } = env;
  const wearPerShot = index.registry.items.get(itemId)?.firearmAttachmentEffects?.wearPerShot ?? 0;
  if (wearPerShot <= EPSILON) {
    return;
  }
  for (const gun of index.firearmsAcceptingAttachment.get(itemId) ?? []) {
    if (!state.items.has(gun)) {
      continue;
    }
    if ((s.stock.get(`${ITEM_PFX}${gun}`) ?? 0) < 1) {
      addSeed(`${ITEM_PFX}${gun}`);
    }
    seedCalibreAmmoDeps(env, index.firearmCalibre.get(gun), addSeed);
  }
};

const hasAvailableActorOrBlowWearInState = (env: InternalEnv, s: SearchState): boolean => {
  for (const aId of env.cone.coneActorDamageIds) {
    if ((s.stock.get(`${ACTOR_PFX}${aId}`) ?? 0) >= 1) {
      return true;
    }
  }
  const { registry } = env.index;
  for (const itemId of env.cone.coneRepairBlowItems) {
    if ((s.stock.get(`${ITEM_PFX}${itemId}`) ?? 0) < 1) {
      continue;
    }
    const def = registry.items.get(itemId);
    const drain = def?.tool?.cut ? cutToolStrikeFuel(registry, def) : 0;
    if (drain <= 0) {
      return true;
    }
    const accepts = def?.consumableSlot?.accepts ?? [];
    if (accepts.some((cId) => (s.consumableCells.get(cId) ?? []).some((b) => cellBinCovers(registry, cId, b, drain)))) {
      return true;
    }
  }
  return false;
};

const seedRepairWearDeps = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly recipe: RecipeDef;
  readonly forceActorAndBlowDeps: boolean;
  readonly addSeed: (k: string) => void;
}): void => {
  const { env, s, recipe, forceActorAndBlowDeps, addSeed } = params;
  if (forceActorAndBlowDeps || !hasAvailableActorOrBlowWearInState(env, s)) {
    seedRepairActorAndBlowDeps(env, s, addSeed);
  }
  if (!(recipe.repair?.entity || recipe.repair?.block) && 'item' in recipe.result) {
    seedAttachmentWearGunDeps(env, s, recipe.result.item, addSeed);
  }
};

interface PostSpendDeficitFlags {
  anyPostSpendStationFail: boolean;
  anyPostSpendJointQualityFail: boolean;
  readonly failedPostSpendQualities: Set<string>;
  anyPostSpendRepairTargetFail: boolean;
  anyPostSpendRepairWearFail: boolean;
}

const seedFailedVesselSpendDeficit = (
  env: InternalEnv,
  s: SearchState,
  itemId: string,
  addSeed: (k: string) => void,
): void => {
  const def = env.index.registry.items.get(itemId);
  const vessel = def?.vessel;
  if (vessel === undefined) {
    return;
  }
  if (isLiquidFuelLight(def) && lightNeedsFirestarter(def)) {
    seedConeIgnitersIfMissing(env, s, addSeed, itemId);
  }
  for (const sfv of s.sealedFilledVessels) {
    if (sfv.item === itemId && sfv.remainingCount > 0 && sfv.volumeMicrolitres > EPSILON) {
      addSeed(`${DRAIN_LIQ_PFX}${sfv.liquid}`);
    }
  }
  if (vessel.pour === undefined) {
    return;
  }
  for (const [liq, vol] of s.pourableLiquids) {
    if (vol <= EPSILON) {
      continue;
    }
    addSeed(`${DRAIN_LIQ_PFX}${liq}`);
    seedFirestarterIgnitersForLiquid(env, s, liq, addSeed);
    for (const v of reachableVesselsForLiquid(env.index, env.state, liq)) {
      addSeed(`${ITEM_PFX}${v}`);
    }
  }
  seedReplenishingVesselDrainDeficits({ env, s, itemId, includeReceivers: true, addSeed });
  seedVehicleTankOverflowDrainDeficits(env, s, addSeed);
};

const seedFailedComboSpendDeficits = (
  env: InternalEnv,
  s: SearchState,
  combo: readonly ResourceAmount[],
  addSeed: (k: string) => void,
): void => {
  for (const inp of combo) {
    addSeed(inp.key);
    if (inp.key.startsWith(ITEM_PFX)) {
      seedFailedVesselSpendDeficit(env, s, inp.key.slice(ITEM_PFX.length), addSeed);
    } else if (inp.key.startsWith(LIQ_PFX) && inp.amount > EPSILON) {
      const liq = inp.key.slice(LIQ_PFX.length);
      if (
        accessibleVehicleTankLiquidForLiquid(env, s, liq) > EPSILON &&
        !stateHasServiceablePourableVessel(env, s, liq)
      ) {
        seedPourableVesselsForLiquid(env, liq, addSeed);
      }
    }
  }
  if (inputsConsumeLiquid(combo)) {
    seedPostSpendVesselConservationDeficit(env, combo, addSeed);
  }
};

const trySpendComboForDeficit = (
  env: InternalEnv,
  s: SearchState,
  combo: readonly ResourceAmount[],
  addSeed: (k: string) => void,
): SearchState[] => {
  const { preserveSoleItems } = env.state;
  let allAffordable = true;
  for (const inp of combo) {
    const need = comboKeyNeed(inp, preserveSoleItems);
    const have = s.stock.get(inp.key) ?? 0;
    if (have < need - EPSILON) {
      addSeed(inp.key);
      allAffordable = false;
    }
  }
  if (!allAffordable) {
    for (const inp of combo) {
      if (inp.key.startsWith(ITEM_PFX)) {
        seedInputVesselDrainDeficits(env, s, inp.key.slice(ITEM_PFX.length), addSeed);
      }
    }
    return [];
  }
  const postSpends = spendInputsBranches({
    env,
    baseState: s,
    inputs: combo,
  });
  if (postSpends.length === 0) {
    seedFailedComboSpendDeficits(env, s, combo, addSeed);
  }
  return postSpends;
};

const checkPostSpendRepairDeficit = (
  env: InternalEnv,
  postSpend: SearchState,
  recipe: RecipeDef,
  flags: PostSpendDeficitFlags,
): void => {
  if (!env.repairTargetMode) {
    return;
  }
  if (!repairTargetPresentInState(postSpend, recipe)) {
    flags.anyPostSpendRepairTargetFail = true;
  } else if (
    !(
      hasDamagedBelowCeilingInState(env.index, postSpend, recipe) ||
      hasActiveRecurringRepairWearInState(env, postSpend, recipe)
    )
  ) {
    flags.anyPostSpendRepairWearFail = true;
  }
};

const seedQualityConflictComboInputs = (
  registry: Registry,
  combo: readonly ResourceAmount[],
  addSeed: (k: string) => void,
): void => {
  for (const inp of combo) {
    const itemId = inp.key.startsWith(ITEM_PFX) ? inp.key.slice(ITEM_PFX.length) : undefined;
    if (itemId !== undefined && (registry.items.get(itemId)?.tool || registry.items.get(itemId)?.consumable)) {
      addSeed(inp.key);
    }
  }
};

const recordFailedPostSpendQualities = (
  env: InternalEnv,
  wsBranches: readonly WorkstationBranch[],
  qualities: RecipeDef['qualities'],
  flags: PostSpendDeficitFlags,
): void => {
  let anyIndividualFail = false;
  for (const [q, lvl] of Object.entries(qualities)) {
    const individualOk = wsBranches.some((wb) =>
      stateSatisfiesQualityInState({
        env,
        s: wb.state,
        quality: q,
        level: lvl,
        durationGameSeconds: wb.durationGameSeconds,
        paidMachines:
          wb.activeFurnitureId === undefined ? undefined : new Map([[wb.activeFurnitureId, wb.activeWitness]]),
      }),
    );
    if (!individualOk) {
      flags.failedPostSpendQualities.add(q);
      anyIndividualFail = true;
    }
  }
  if (!anyIndividualFail) {
    flags.anyPostSpendJointQualityFail = true;
  }
};

const recordPostSpendRepairTargetConflict = (params: {
  readonly env: InternalEnv;
  readonly postSpend: SearchState;
  readonly finalStates: readonly SearchState[];
  readonly recipe: RecipeDef;
  readonly hasQualities: boolean;
  readonly flags: PostSpendDeficitFlags;
}): void => {
  const { env, postSpend, finalStates, recipe, hasQualities, flags } = params;
  if (!env.repairTargetMode || finalStates.some((st) => repairTargetAndWearSurviveInState(env, st, recipe))) {
    return;
  }
  const targetBefore = repairTargetPresentInState(postSpend, recipe);
  if (!targetBefore) {
    return;
  }
  if (!finalStates.some((st) => repairTargetPresentInState(st, recipe))) {
    flags.anyPostSpendRepairTargetFail = true;
  } else if (repairTargetAndWearSurviveInState(env, postSpend, recipe)) {
    flags.anyPostSpendRepairWearFail = true;
  } else {
    return;
  }
  if (recipe.workstation !== undefined) {
    flags.anyPostSpendStationFail = true;
  }
  if (hasQualities) {
    flags.anyPostSpendJointQualityFail = true;
  }
};

const seedPostSpendMissingToolOrCoexisting = (params: {
  readonly env: InternalEnv;
  readonly postSpend: SearchState;
  readonly combo: readonly ResourceAmount[];
  readonly needSurvivingCoexisting: boolean;
  readonly coexistingKey: string | undefined;
  readonly addSeed: (k: string) => void;
}): boolean => {
  const { env, postSpend, combo, needSurvivingCoexisting, coexistingKey, addSeed } = params;
  if (env.requiredToolItem !== undefined && usableStateToolCopyCount(postSpend, env.requiredToolItem) < 1) {
    addSeed(`${ITEM_PFX}${env.requiredToolItem}`);
    if (env.cone.serviceConditionItems.has(env.requiredToolItem)) {
      addSeed(`${REP_ITEM_PFX}${env.requiredToolItem}`);
    }
    for (const inp of combo) {
      addSeed(inp.key);
    }
    return true;
  }
  if (needSurvivingCoexisting && coexistingKey !== undefined && (postSpend.stock.get(coexistingKey) ?? 0) < 1) {
    addSeed(coexistingKey);
    for (const inp of combo) {
      addSeed(inp.key);
    }
    return true;
  }
  return false;
};

const seedPostSpendVesselConservationDeficit = (
  env: InternalEnv,
  combo: readonly ResourceAmount[],
  addSeed: (k: string) => void,
): void => {
  for (const inp of combo) {
    if (!inp.key.startsWith(LIQ_PFX) || inp.amount <= EPSILON) {
      continue;
    }
    for (const v of reachableVesselsForLiquid(env.index, env.state, inp.key.slice(LIQ_PFX.length))) {
      addSeed(`${ITEM_PFX}${v}`);
      if (env.cone.serviceConditionItems.has(v)) {
        addSeed(`${REP_ITEM_PFX}${v}`);
      }
    }
  }
};

const seedComboKeys = (combo: readonly ResourceAmount[], addSeed: (k: string) => void): void => {
  for (const inp of combo) {
    addSeed(inp.key);
  }
};

const checkPostSpendStationAndQualityDeficit = (params: {
  readonly env: InternalEnv;
  readonly postSpend: SearchState;
  readonly recipe: RecipeDef;
  readonly combo: readonly ResourceAmount[];
  readonly stationOkBeforeSpend: boolean;
  readonly qualitiesOkBeforeSpend: boolean;
  readonly addSeed: (k: string) => void;
  readonly flags: PostSpendDeficitFlags;
}): void => {
  const { env, postSpend, recipe, combo, stationOkBeforeSpend, qualitiesOkBeforeSpend, addSeed, flags } = params;
  const coexistingKey =
    env.requiredCoexistingItem === undefined ? undefined : `${ITEM_PFX}${env.requiredCoexistingItem}`;
  const needSurvivingCoexisting = coexistingKey !== undefined && !combo.some((inp) => inp.key === coexistingKey);
  if (!postSpendSatisfiesRecipeVesselConservation(env, combo, postSpend)) {
    seedPostSpendVesselConservationDeficit(env, combo, addSeed);
    return;
  }
  if (
    seedPostSpendMissingToolOrCoexisting({ env, postSpend, combo, needSurvivingCoexisting, coexistingKey, addSeed })
  ) {
    return;
  }
  const hasQualities = Object.keys(recipe.qualities).length > 0;
  const { wsBranches, finalStates } = collectRecipeOperatingStates({
    env,
    postSpend,
    recipe,
    stopAtFirstWorkstation: !(
      hasQualities ||
      env.repairTargetMode ||
      env.requiredToolItem !== undefined ||
      needSurvivingCoexisting
    ),
    requiredFurnitureId: env.requiredWorkstationFurnitureId,
  });
  if (wsBranches.length === 0) {
    flags.anyPostSpendStationFail = true;
    if (stationOkBeforeSpend) {
      seedComboKeys(combo, addSeed);
    }
    return;
  }
  if (finalStates.length === 0) {
    recordFailedPostSpendQualities(env, wsBranches, recipe.qualities, flags);
    if (qualitiesOkBeforeSpend) {
      seedQualityConflictComboInputs(env.index.registry, combo, addSeed);
    }
    return;
  }
  if (needSurvivingCoexisting && !finalStates.some((st) => (st.stock.get(coexistingKey!) ?? 0) >= 1)) {
    addSeed(coexistingKey!);
  }
  recordPostSpendRepairTargetConflict({ env, postSpend, finalStates, recipe, hasQualities, flags });
};

const seedRecipeWorkstationDeficits = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly recipe: RecipeDef;
  readonly station: string;
  readonly singleBestWitness: boolean;
  readonly forceJointContention?: boolean | undefined;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const {
    env,
    s,
    recipe,
    station,
    singleBestWitness,
    forceJointContention = false,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
  } = params;
  const { index, state } = env;
  const { registry } = index;
  for (const fId of index.furnitureByWorkstation.get(station) ?? []) {
    if (env.requiredWorkstationFurnitureId !== undefined && fId !== env.requiredWorkstationFurnitureId) {
      continue;
    }
    if (!workstationAllowsRequiredTool(registry, fId, recipe.qualities, env.requiredToolItem)) {
      continue;
    }
    const def = registry.furniture.get(fId);
    if (!def?.workstation) {
      continue;
    }
    const dur = recipeWorkDurationSeconds(registry, recipe, state.skills, def.workstation.workFactorBonus);
    seedWitnessDeficitDeps({
      env,
      s,
      fId,
      minCoverGameSeconds: dur,
      addSeed,
      activeGroups,
      requiredChoiceVariants,
      singleBestWitness,
      forceJointContention,
    });
  }
};

const seedRecipeStationAndQualityDeficits = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly recipe: RecipeDef;
  readonly station: string | undefined;
  readonly stationOkBeforeSpend: boolean;
  readonly satisfiedQualitiesBeforeSpend: ReadonlySet<string>;
  readonly flags: PostSpendDeficitFlags;
  readonly singleBestWitness: boolean;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const {
    env,
    s,
    recipe,
    station,
    stationOkBeforeSpend,
    satisfiedQualitiesBeforeSpend,
    flags,
    singleBestWitness,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
  } = params;
  const stationContention = flags.anyPostSpendStationFail && stationOkBeforeSpend;
  const jointQualityContention = flags.anyPostSpendJointQualityFail;
  const anyPostSpendBrokenQuality = [...flags.failedPostSpendQualities].some((q) =>
    satisfiedQualitiesBeforeSpend.has(q),
  );
  const postSpendContention = stationContention || jointQualityContention || anyPostSpendBrokenQuality;
  let anyQualityDeficit = false;
  for (const [q, lvl] of Object.entries(recipe.qualities)) {
    const missingBeforeSpend = !satisfiedQualitiesBeforeSpend.has(q);
    const brokenAfterSpend = flags.failedPostSpendQualities.has(q) && !missingBeforeSpend;
    if (jointQualityContention || flags.failedPostSpendQualities.has(q) || missingBeforeSpend) {
      anyQualityDeficit = true;
      seedQualityDeficitDeps({
        env,
        s,
        q,
        lvl,
        addKey: addSeed,
        activeGroups,
        requiredChoiceVariants,
        forceJointContention: jointQualityContention || brokenAfterSpend || stationContention,
      });
    }
  }
  if (station !== undefined && (postSpendContention || !stationOkBeforeSpend || anyQualityDeficit)) {
    seedRecipeWorkstationDeficits({
      env,
      s,
      recipe,
      station,
      singleBestWitness: singleBestWitness && !anyQualityDeficit && !postSpendContention,
      forceJointContention: postSpendContention,
      addSeed,
      activeGroups,
      requiredChoiceVariants,
    });
  }
};

const seedRecipeRepairDeficits = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly recipe: RecipeDef;
  readonly flags: PostSpendDeficitFlags;
  readonly addSeed: (k: string) => void;
}): boolean => {
  const { env, s, recipe, flags, addSeed } = params;
  if (!env.repairTargetMode) {
    return false;
  }
  if (flags.anyPostSpendRepairTargetFail || !repairTargetPresentInState(s, recipe)) {
    seedRepairTargetKey(recipe, addSeed);
  }
  if (
    flags.anyPostSpendRepairWearFail ||
    !(hasDamagedBelowCeilingInState(env.index, s, recipe) || hasActiveRecurringRepairWearInState(env, s, recipe))
  ) {
    if (!(recipe.repair?.entity || recipe.repair?.block) && 'item' in recipe.result) {
      addSeed(`${ITEM_PFX}${recipe.result.item}`);
    }
    const hasWorldWearSource = !flags.anyPostSpendRepairWearFail && hasAvailableActorOrBlowWearInState(env, s);
    seedRepairWearDeps({ env, s, recipe, forceActorAndBlowDeps: flags.anyPostSpendRepairWearFail, addSeed });
    return !hasWorldWearSource;
  }
  return false;
};

const seedRequiredRecipeToolDeficit = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly baseDurationGameSeconds: number;
  readonly addSeed: (k: string) => void;
  readonly activeGroups: Set<string>;
  readonly requiredChoiceVariants: Set<string>;
}): void => {
  const { env, s, baseDurationGameSeconds, addSeed, activeGroups, requiredChoiceVariants } = params;
  const reqTool = env.requiredToolItem;
  if (reqTool === undefined) {
    return;
  }
  if (usableStateToolCopyCount(s, reqTool) < 1) {
    addSeed(`${ITEM_PFX}${reqTool}`);
    if (env.cone.serviceConditionItems.has(reqTool)) {
      addSeed(`${REP_ITEM_PFX}${reqTool}`);
    }
  }
  if (
    env.index.registry.items.get(reqTool)?.consumableSlot !== undefined &&
    !toolEntryCoversQualityDrain(env, s, reqTool, baseDurationGameSeconds)
  ) {
    seedQualityItemFuelDeps({
      env,
      s,
      itemId: reqTool,
      addKey: addSeed,
      activeGroups,
      requiredChoiceVariants,
    });
  }
};

const seedRecipePreSpendTargets = (env: InternalEnv, s: SearchState, addSeed: (k: string) => void): void => {
  if (!hasTargetBookLearnedInState(env, s)) {
    for (const book of env.requiredAnyBook ?? []) {
      addSeed(`${ITEM_PFX}${book}`);
    }
  }
  if (env.requiredCoexistingItem !== undefined && (s.stock.get(`${ITEM_PFX}${env.requiredCoexistingItem}`) ?? 0) < 1) {
    addSeed(`${ITEM_PFX}${env.requiredCoexistingItem}`);
  }
  if (
    env.requiredTransferableLiquid !== undefined &&
    transferableLiquidInState(env, s, env.requiredTransferableLiquid) <= EPSILON
  ) {
    const liq = env.requiredTransferableLiquid;
    addSeed(`${LIQ_PFX}${liq}`);
    if (!stateHasServiceablePourableVessel(env, s, liq)) {
      seedPourableVesselsForLiquid(env, liq, addSeed);
    }
  }
};

const collectSatisfiedRecipeQualitiesBeforeSpend = (
  env: InternalEnv,
  s: SearchState,
  recipe: RecipeDef,
  baseDurationGameSeconds: number,
): Set<string> => {
  const satisfied = new Set<string>();
  for (const [q, lvl] of Object.entries(recipe.qualities)) {
    if (
      stateSatisfiesQualityInState({ env, s, quality: q, level: lvl, durationGameSeconds: baseDurationGameSeconds })
    ) {
      satisfied.add(q);
    }
  }
  return satisfied;
};

const checkTargetCombosPostSpendDeficits = (params: {
  readonly env: InternalEnv;
  readonly s: SearchState;
  readonly recipe: RecipeDef;
  readonly targetCombos: readonly (readonly ResourceAmount[])[];
  readonly stationOkBeforeSpend: boolean;
  readonly qualitiesOkBeforeSpend: boolean;
  readonly addSeed: (k: string) => void;
  readonly flags: PostSpendDeficitFlags;
}): void => {
  const { env, s, recipe, targetCombos, stationOkBeforeSpend, qualitiesOkBeforeSpend, addSeed, flags } = params;
  for (const combo of targetCombos) {
    for (const postSpend of trySpendComboForDeficit(env, s, combo, addSeed)) {
      checkPostSpendRepairDeficit(env, postSpend, recipe, flags);
      checkPostSpendStationAndQualityDeficit({
        env,
        postSpend,
        recipe,
        combo,
        stationOkBeforeSpend,
        qualitiesOkBeforeSpend,
        addSeed,
        flags,
      });
    }
  }
};

const computeRecipeDeficit = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly s: SearchState;
  readonly targetCombos: readonly (readonly ResourceAmount[])[];
  readonly singleBestWitness?: boolean | undefined;
}): RecipeDeficit => {
  const { env, deficitIndex, s, targetCombos, singleBestWitness = false } = params;
  const { index, state } = env;
  const recipe = env.targetRecipe!;
  const distByKey = new Map<string, number>();
  const activeGroups = new Set<string>();
  const requiredChoiceVariants = new Set<string>();
  const queue: string[] = [];
  const addSeed = (k: string) => {
    if (!distByKey.has(k)) {
      distByKey.set(k, 0);
      queue.push(k);
    }
  };
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  seedRecipePreSpendTargets(env, s, addSeed);
  const baseDurationGameSeconds = recipeWorkDurationSeconds(
    index.registry,
    recipe,
    state.skills,
    activeWorkstationBonus(env, s, station, env.requiredWorkstationFurnitureId),
  );
  const stationOkBeforeSpend =
    station === undefined ||
    resolveWorkstationBranches({
      env,
      postSpend: s,
      recipe,
      stopAtFirst: true,
      requiredFurnitureId: env.requiredWorkstationFurnitureId,
      requiredToolItem: env.requiredToolItem,
    }).length > 0;
  const satisfiedQualitiesBeforeSpend = collectSatisfiedRecipeQualitiesBeforeSpend(
    env,
    s,
    recipe,
    baseDurationGameSeconds,
  );
  const qualitiesOkBeforeSpend = satisfiedQualitiesBeforeSpend.size === Object.keys(recipe.qualities).length;
  const flags: PostSpendDeficitFlags = {
    anyPostSpendStationFail: false,
    anyPostSpendJointQualityFail: false,
    failedPostSpendQualities: new Set<string>(),
    anyPostSpendRepairTargetFail: false,
    anyPostSpendRepairWearFail: false,
  };
  checkTargetCombosPostSpendDeficits({
    env,
    s,
    recipe,
    targetCombos,
    stationOkBeforeSpend,
    qualitiesOkBeforeSpend,
    addSeed,
    flags,
  });
  seedRequiredRecipeToolDeficit({ env, s, baseDurationGameSeconds, addSeed, activeGroups, requiredChoiceVariants });
  seedRecipeStationAndQualityDeficits({
    env,
    s,
    recipe,
    station,
    stationOkBeforeSpend,
    satisfiedQualitiesBeforeSpend,
    flags,
    singleBestWitness,
    addSeed,
    activeGroups,
    requiredChoiceVariants,
  });
  const needDamagedTarget = seedRecipeRepairDeficits({ env, s, recipe, flags, addSeed });
  return propagateDeficitBackward({
    env,
    deficitIndex,
    s,
    distByKey,
    queue,
    activeGroups,
    requiredChoiceVariants,
    needDamagedTarget,
  });
};

const comboMissingScore = (
  combo: readonly ResourceAmount[],
  s: SearchState,
  preserveSoleItems: ReadonlySet<string> | undefined,
): number => {
  let missingKeys = 0;
  for (const inp of combo) {
    const need = comboKeyNeed(inp, preserveSoleItems);
    if ((s.stock.get(inp.key) ?? 0) < need - EPSILON) {
      missingKeys += 1;
    }
  }
  return missingKeys;
};

type GreedyStepOutcome =
  | { readonly tag: 'solved' }
  | { readonly tag: 'advance'; readonly next: SearchState }
  | { readonly tag: 'stuck' };

const tryRepairWearGreedyStep = (env: InternalEnv, cur: SearchState): GreedyStepOutcome | undefined => {
  const wearStates = expandTargetRepairDamageActions(env, cur);
  for (const ws of wearStates) {
    if (canExecuteTargetRecipeInState(env, ws)) {
      return { tag: 'solved' };
    }
  }
  return wearStates.length > 0 ? { tag: 'advance', next: wearStates[0]! } : undefined;
};

interface GreedyTargetReadiness {
  readonly station: string | undefined;
  readonly stationOk: boolean;
  readonly satisfiedQualities: readonly (readonly [string, number])[];
  readonly baseDurationGameSeconds: number;
}

const snapshotGreedyTargetReadiness = (env: InternalEnv, s: SearchState): GreedyTargetReadiness => {
  const recipe = env.targetRecipe!;
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  const baseDurationGameSeconds = recipeWorkDurationSeconds(
    env.index.registry,
    recipe,
    env.state.skills,
    activeWorkstationBonus(env, s, station, env.requiredWorkstationFurnitureId),
  );
  const stationOk =
    station !== undefined &&
    resolveWorkstationBranches({
      env,
      postSpend: s,
      recipe,
      stopAtFirst: true,
      requiredFurnitureId: env.requiredWorkstationFurnitureId,
      requiredToolItem: env.requiredToolItem,
    }).length > 0;
  const satisfiedQualities: (readonly [string, number])[] = [];
  for (const [q, lvl] of Object.entries(recipe.qualities)) {
    if (
      stateSatisfiesQualityInState({ env, s, quality: q, level: lvl, durationGameSeconds: baseDurationGameSeconds })
    ) {
      satisfiedQualities.push([q, lvl]);
    }
  }
  return { station, stationOk, satisfiedQualities, baseDurationGameSeconds };
};

const regressedTargetReadiness = (env: InternalEnv, ch: SearchState, readiness: GreedyTargetReadiness): boolean => {
  if (
    readiness.stationOk &&
    resolveWorkstationBranches({
      env,
      postSpend: ch,
      recipe: env.targetRecipe!,
      stopAtFirst: true,
      requiredFurnitureId: env.requiredWorkstationFurnitureId,
      requiredToolItem: env.requiredToolItem,
    }).length === 0
  ) {
    return true;
  }
  for (const [q, lvl] of readiness.satisfiedQualities) {
    if (
      !stateSatisfiesQualityInState({
        env,
        s: ch,
        quality: q,
        level: lvl,
        durationGameSeconds: readiness.baseDurationGameSeconds,
      })
    ) {
      return true;
    }
  }
  return false;
};

const scoreComboGreedyOpCandidate = (params: {
  readonly env: InternalEnv;
  readonly combo: readonly ResourceAmount[];
  readonly cur: SearchState;
  readonly ch: SearchState;
  readonly deficit: RecipeDeficit;
  readonly readiness: GreedyTargetReadiness;
}): number => {
  const { env, combo, cur, ch, deficit, readiness } = params;
  const preserveSole = env.state.preserveSoleItems;
  let penalty = 0;
  for (const inp of combo) {
    const need = comboKeyNeed(inp, preserveSole);
    if ((cur.stock.get(inp.key) ?? 0) >= need - EPSILON && (ch.stock.get(inp.key) ?? 0) < need - EPSILON) {
      penalty += 60;
      break;
    }
  }
  if (regressedTargetReadiness(env, ch, readiness)) {
    penalty += 120;
  }
  return scoreDeficitProgress(cur, ch, deficit) - penalty;
};

const pickComboGreedyOpStep = (params: {
  readonly env: InternalEnv;
  readonly cur: SearchState;
  readonly deficit: RecipeDeficit;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly combo: readonly ResourceAmount[];
  readonly seen: ReadonlySet<string>;
}): GreedyStepOutcome | undefined => {
  const { env, cur, deficit, deficitIndex, combo, seen } = params;
  const readiness = snapshotGreedyTargetReadiness(env, cur);
  let bestOpNext: SearchState | undefined;
  let bestOpScore = 0;
  for (const op of collectDeficitCandidateOps(deficitIndex, deficit.distByKey)) {
    for (const ch of executeSingleOp(env, cur, op)) {
      if (canExecuteTargetRecipeInState(env, ch)) {
        return { tag: 'solved' };
      }
      const sc = scoreComboGreedyOpCandidate({ env, combo, cur, ch, deficit, readiness });
      if (sc > bestOpScore && !seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
        bestOpScore = sc;
        bestOpNext = ch;
      }
    }
  }
  return bestOpNext ? { tag: 'advance', next: bestOpNext } : undefined;
};

const pickComboGreedyPourableOffloadStep = (
  env: InternalEnv,
  cur: SearchState,
  seen: ReadonlySet<string>,
): GreedyStepOutcome | undefined => {
  let firstUnseen: SearchState | undefined;
  for (const ch of expandPourableOffloadActions(env, cur)) {
    if (canExecuteTargetRecipeInState(env, ch)) {
      return { tag: 'solved' };
    }
    if (!(firstUnseen || seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups)))) {
      firstUnseen = ch;
    }
  }
  return firstUnseen ? { tag: 'advance', next: firstUnseen } : undefined;
};

const pickComboGreedyDonorStep = (
  env: InternalEnv,
  cur: SearchState,
  deficit: RecipeDeficit,
  seen: ReadonlySet<string>,
): GreedyStepOutcome | undefined => {
  let donorNext: SearchState | undefined;
  let donorScore = 0;
  for (const ch of expandEmbeddedDonorActions(env, cur)) {
    if (canExecuteTargetRecipeInState(env, ch)) {
      return { tag: 'solved' };
    }
    const sc = scoreDeficitProgress(cur, ch, deficit);
    if (sc > donorScore && !seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
      donorScore = sc;
      donorNext = ch;
    }
  }
  if (!donorNext) {
    return pickComboGreedyPourableOffloadStep(env, cur, seen);
  }
  return { tag: 'advance', next: donorNext };
};

const pickComboGreedyChargerStep = (
  env: InternalEnv,
  cur: SearchState,
  seen: ReadonlySet<string>,
): GreedyStepOutcome | undefined => {
  for (const ch of expandFiniteChargerActions(env, cur)) {
    if (canExecuteTargetRecipeInState(env, ch)) {
      return { tag: 'solved' };
    }
    if (!seen.has(serializeSearchState(ch, env.cone.trackedChoiceGroups))) {
      return { tag: 'advance', next: ch };
    }
  }
  return undefined;
};

const pickComboGreedyRollOrChoiceStep = (
  env: InternalEnv,
  cur: SearchState,
  deficit: RecipeDeficit,
): GreedyStepOutcome => {
  // Priority 2: Pending loot rolls (1 roll at a time so multi-item budgets aren't exhausted by 1 item)
  const budgetPick = pickBestDeficitBudget({ env, cur, deficit, greedyOnly: true, batchGreedy: false });
  if (budgetPick && budgetPick.children.length > 0) {
    return { tag: 'advance', next: budgetPick.children[0]! };
  }
  // Priority 3: Pending placement choice groups (1 pick at a time)
  const groupPick = pickBestDeficitGroup({ env, cur, deficit, greedyOnly: true, batchGreedy: false });
  if (groupPick && groupPick.children.length > 0) {
    return { tag: 'advance', next: groupPick.children[0]! };
  }
  return { tag: 'stuck' };
};

const stepSingleComboGreedy = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly cur: SearchState;
  readonly singleCombo: readonly (readonly ResourceAmount[])[];
  readonly combo: readonly ResourceAmount[];
  readonly seen: ReadonlySet<string>;
}): GreedyStepOutcome => {
  const { env, deficitIndex, cur, singleCombo, combo, seen } = params;
  if (env.repairTargetMode) {
    const wearStep = tryRepairWearGreedyStep(env, cur);
    if (wearStep) {
      return wearStep;
    }
  }
  const deficit = computeRecipeDeficit({
    env,
    deficitIndex,
    s: cur,
    targetCombos: singleCombo,
    singleBestWitness: true,
  });
  // Priority 0: direct required choice variant (for power witness or conditional furniture)
  if (deficit.requiredChoiceVariants.size > 0) {
    const gp = pickBestDeficitGroup({ env, cur, deficit, greedyOnly: true, batchGreedy: false });
    if (gp && gp.topScore >= 250 && gp.children.length > 0) {
      return { tag: 'advance', next: gp.children[0]! };
    }
  }
  // Priority 1: Immediately executable contested ops / donors / chargers advancing a missing key
  const actionStep =
    pickComboGreedyOpStep({ env, cur, deficit, deficitIndex, combo, seen }) ??
    pickComboGreedyDonorStep(env, cur, deficit, seen) ??
    pickComboGreedyChargerStep(env, cur, seen);
  if (actionStep) {
    return actionStep;
  }
  return pickComboGreedyRollOrChoiceStep(env, cur, deficit);
};

const runSingleComboGreedy = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly root: SearchState;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly combo: readonly ResourceAmount[];
}): boolean => {
  const { env, deficitIndex, root, uncontestedOps, combo } = params;
  let cur = cloneSearchState(root);
  const seen = new Set<string>();
  const singleCombo = [combo];
  const maxSteps = Math.max(96, env.cone.ops.length + 64);
  for (let step = 0; step < maxSteps; step += 1) {
    if (!normalizeState(env, cur, uncontestedOps)) {
      return false;
    }
    if (canExecuteTargetRecipeInState(env, cur)) {
      return true;
    }
    const sig = serializeSearchState(cur, env.cone.trackedChoiceGroups);
    if (seen.has(sig)) {
      return false;
    }
    seen.add(sig);
    const outcome = stepSingleComboGreedy({ env, deficitIndex, cur, singleCombo, combo, seen });
    if (outcome.tag === 'solved') {
      return true;
    }
    if (outcome.tag === 'stuck') {
      break;
    }
    cur = outcome.next;
  }
  return canExecuteTargetRecipeInState(env, cur);
};

const runRecipeWitnessGreedy = (params: {
  readonly env: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly root: SearchState;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly combos: readonly (readonly ResourceAmount[])[];
}): boolean => {
  const { env, deficitIndex, root, uncontestedOps, combos } = params;
  const ordered = combos
    .map((combo, idx) => ({ combo, idx, miss: comboMissingScore(combo, root, env.state.preserveSoleItems) }))
    .sort((a, b) => a.miss - b.miss || a.idx - b.idx);
  const limit = Math.min(ordered.length, 4);
  for (let i = 0; i < limit; i += 1) {
    if (runSingleComboGreedy({ env, deficitIndex, root, uncontestedOps, combo: ordered[i]!.combo })) {
      return true;
    }
  }
  return false;
};

const registerTargetWorkstationInCone = (
  builder: ConeBuilder,
  query: ConstructiveRecipeWitnessQuery,
  station: string | undefined,
): void => {
  const { index, world, state, requiredWorkstationFurnitureId, requiredToolItem, recipe } = query;
  if (station === undefined) {
    return;
  }
  if (requiredWorkstationFurnitureId === undefined && requiredToolItem === undefined) {
    builder.registerWorkstation(station);
    return;
  }
  const providers =
    requiredWorkstationFurnitureId === undefined
      ? (index.furnitureByWorkstation.get(station) ?? [])
      : [requiredWorkstationFurnitureId];
  for (const fId of providers) {
    const def = index.registry.furniture.get(fId);
    if (
      def?.workstation?.id === station &&
      workstationAllowsRequiredTool(index.registry, fId, recipe.qualities, requiredToolItem) &&
      (world.placedFurniture.has(fId) || state.craftableEntities.has(fId))
    ) {
      registerConeFurnitureProvider(builder, fId, isMachine(def));
    }
  }
};

const registerRecipeWitnessExtraTargets = (
  builder: ConeBuilder,
  query: ConstructiveRecipeWitnessQuery,
  repairMode: boolean,
): void => {
  const { index, recipe, requiredAnyBook } = query;
  if (query.requiredTransferableLiquid !== undefined) {
    builder.queueKey(`${LIQ_PFX}${query.requiredTransferableLiquid}`);
    queuePourableVesselsForLiquid(builder, query.requiredTransferableLiquid);
  }
  if (requiredAnyBook && requiredAnyBook.length > 0) {
    builder.cone.conditionalBookRecipes.set(recipe.id, requiredAnyBook);
    for (const book of requiredAnyBook) {
      builder.queueKey(`${ITEM_PFX}${book}`);
    }
  }
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  registerTargetWorkstationInCone(builder, query, station);
  builder.registerQualities(recipe.qualities, true);
  if (query.requiredToolItem !== undefined) {
    registerToolRepairIfBreakable(builder, query.requiredToolItem);
    builder.queueKey(`${ITEM_PFX}${query.requiredToolItem}`);
  }
  if (query.requiredCoexistingItem !== undefined) {
    if (index.registry.items.get(query.requiredCoexistingItem)?.vessel !== undefined) {
      registerToolRepairIfBreakable(builder, query.requiredCoexistingItem);
    }
    builder.queueKey(`${ITEM_PFX}${query.requiredCoexistingItem}`);
  }
  if (repairMode) {
    expandRepairTargetIntoCone(builder, recipe);
  }
};

const buildRecipeWitnessCone = (
  query: ConstructiveRecipeWitnessQuery,
  expanded: { readonly combos: readonly (readonly ResourceAmount[])[]; readonly truncated: boolean },
  repairMode: boolean,
): ConeData => {
  const { index, world, state, recipe, initialPoolOverride } = query;
  const cone = createEmptyCone();
  if (expanded.truncated) {
    cone.truncatedCombinations = true;
  }
  const builder = createConeBuilder({
    index,
    world,
    state,
    cone,
    skipRecipeId: query.allowSelfHelper ? undefined : recipe.id,
    initialPoolOverride,
    preLearnedRecipes: initialPoolOverride?.learnedRecipes,
  });
  for (const combo of expanded.combos) {
    for (const inp of combo) {
      builder.queueKey(inp.key);
    }
    queueVesselsForComboLiquids(builder, combo);
    registerVesselEmptyingOpsForInputs(builder, combo);
  }
  registerRecipeWitnessExtraTargets(builder, query, repairMode);
  drainConeBuilder(builder);
  return cone;
};

interface RecipeWitnessDfsContext {
  readonly liveEnv: InternalEnv;
  readonly deficitIndex: RecipeDeficitIndex;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly liveDualBundle: RecipeDualBundle;
  readonly repairMode: boolean;
  readonly visited: Set<string>;
  expandedStates: number;
  exhausted: boolean;
}

const exploreRecipeWitnessBranchList = (ctx: RecipeWitnessDfsContext, states: readonly SearchState[]): boolean => {
  for (const next of states) {
    if (exploreRecipeWitnessDfs(ctx, next)) {
      return true;
    }
    if (ctx.exhausted) {
      return false;
    }
  }
  return false;
};

const exploreRecipeWitnessOpsAndExtras = (
  ctx: RecipeWitnessDfsContext,
  cur: SearchState,
  deficit: RecipeDeficit,
): boolean => {
  const { liveEnv, deficitIndex, repairMode } = ctx;
  if (repairMode) {
    if (exploreRecipeWitnessBranchList(ctx, expandTargetRepairDamageActions(liveEnv, cur))) {
      return true;
    }
    if (ctx.exhausted) {
      return false;
    }
  }
  for (const { op } of collectOrderedDeficitOps(deficitIndex, deficit.distByKey)) {
    if (exploreRecipeWitnessBranchList(ctx, executeSingleOp(liveEnv, cur, op))) {
      return true;
    }
    if (ctx.exhausted) {
      return false;
    }
  }
  if (exploreRecipeWitnessBranchList(ctx, expandEmbeddedDonorActions(liveEnv, cur))) {
    return true;
  }
  if (ctx.exhausted) {
    return false;
  }
  if (exploreRecipeWitnessBranchList(ctx, expandPourableOffloadActions(liveEnv, cur))) {
    return true;
  }
  if (ctx.exhausted) {
    return false;
  }
  return exploreRecipeWitnessBranchList(ctx, expandFiniteChargerActions(liveEnv, cur));
};

const exploreRecipeWitnessDfs = (ctx: RecipeWitnessDfsContext, cur: SearchState): boolean => {
  if (!normalizeState(ctx.liveEnv, cur, ctx.uncontestedOps)) {
    return false;
  }
  if (canExecuteTargetRecipeInState(ctx.liveEnv, cur)) {
    return true;
  }
  const curLive = ctx.liveDualBundle.checks.filter((c) => comboPassesDual(ctx.liveDualBundle, c, cur));
  if (curLive.length === 0) {
    return false;
  }
  const sig = serializeSearchState(cur, ctx.liveEnv.cone.trackedChoiceGroups);
  if (ctx.visited.has(sig)) {
    return false;
  }
  ctx.visited.add(sig);
  ctx.expandedStates += 1;
  if (ctx.expandedStates >= MAX_CONSTRUCTIVE_STATES) {
    ctx.exhausted = true;
    return false;
  }
  const deficit = computeRecipeDeficit({
    env: ctx.liveEnv,
    deficitIndex: ctx.deficitIndex,
    s: cur,
    targetCombos: curLive.map((c) => c.combo),
  });
  const groupPick = pickBestDeficitGroup({ env: ctx.liveEnv, cur, deficit });
  if (groupPick) {
    return exploreRecipeWitnessBranchList(ctx, groupPick.children);
  }
  const budgetPick = pickBestDeficitBudget({ env: ctx.liveEnv, cur, deficit });
  if (budgetPick) {
    return exploreRecipeWitnessBranchList(ctx, budgetPick.children);
  }
  return exploreRecipeWitnessOpsAndExtras(ctx, cur, deficit);
};

const tryDirectRecipeWitnessFastPass = (params: {
  readonly query: ConstructiveRecipeWitnessQuery;
  readonly segments: readonly PowerPhaseSegment[];
  readonly cone: ConeData;
  readonly combos: readonly (readonly ResourceAmount[])[];
  readonly repairMode: boolean;
}): boolean => {
  const { query, segments, cone, combos, repairMode } = params;
  const directEnv: InternalEnv = {
    index: query.index,
    world: query.world,
    state: query.state,
    directOnly: true,
    segments,
    cone,
    relevantBudgets: new Map(),
    relevantGroups: new Map(),
    lockedByGroup: new Map(),
    lockedChoices: [],
    targetRecipe: query.recipe,
    targetRecipeCombos: combos,
    repairTargetMode: repairMode,
    requiredWorkstationFurnitureId: query.requiredWorkstationFurnitureId,
    requiredToolItem: query.requiredToolItem,
    requiredAnyBook: query.requiredAnyBook,
    requiredCoexistingItem: query.requiredCoexistingItem,
    requiredTransferableLiquid: query.requiredTransferableLiquid,
    initialPoolOverride: undefined,
  };
  const directRoot = seedInitialState(directEnv);
  if (!directRoot) {
    return false;
  }
  const { uncontestedOps, contestedOps } = analyzeContention(directEnv);
  if (!normalizeState(directEnv, directRoot, uncontestedOps)) {
    return false;
  }
  if (canExecuteTargetRecipeInState(directEnv, directRoot)) {
    return true;
  }
  const deficitIndex = buildRecipeDeficitIndex(directEnv, contestedOps);
  return runRecipeWitnessGreedy({
    env: directEnv,
    deficitIndex,
    root: directRoot,
    uncontestedOps,
    combos,
  });
};

/**
 * Verifies a single compatible operational execution witness for `recipe` combining simultaneous
 * component quantities, surviving tool/workstation providers, shared cell/power resources,
 * exclusive placements/loot rolls, and (for repair recipes) a compatible target and wear path.
 */
export const solveConstructiveRecipeWitness = (
  query: ConstructiveRecipeWitnessQuery,
): ConstructiveRecipeWitnessResult => {
  const {
    index,
    world,
    state,
    recipe,
    requiredWorkstationFurnitureId,
    requiredToolItem,
    requiredAnyBook,
    requiredCoexistingItem,
    requiredTransferableLiquid,
    initialPoolOverride,
  } = query;
  const expanded = expandRecipeCombinations(recipe, state);
  if (!expanded) {
    return { feasible: false, unproven: false };
  }
  const repairMode = isRepairRecipe(recipe);
  const cone = buildRecipeWitnessCone(query, expanded, repairMode);
  const coneTrainingRoles = collectConeTrainingRoles(index, state, cone, recipe);
  const segments = query.segments ?? buildPowerPhaseSegments(index.registry.dayCycle);
  if (
    initialPoolOverride === undefined &&
    tryDirectRecipeWitnessFastPass({ query, segments, cone, combos: expanded.combos, repairMode })
  ) {
    return { feasible: true, unproven: false, coneTrainingRoles };
  }
  const skipReplenishing: SkipReplenishingResources | undefined = initialPoolOverride
    ? undefined
    : buildSkipReplenishingResources(index, world, state);
  const { relevantBudgets, relevantGroups } = collectRelevantExclusiveSources(world, cone, skipReplenishing);
  const env: InternalEnv = {
    index,
    world,
    state,
    directOnly: false,
    segments,
    cone,
    relevantBudgets,
    relevantGroups,
    lockedByGroup: new Map(),
    lockedChoices: [],
    targetRecipe: recipe,
    targetRecipeCombos: expanded.combos,
    repairTargetMode: repairMode,
    requiredWorkstationFurnitureId,
    requiredToolItem,
    requiredAnyBook,
    requiredCoexistingItem,
    requiredTransferableLiquid,
    initialPoolOverride,
  };
  const root = seedInitialState(env);
  if (!root) {
    return { feasible: false, unproven: false, coneTrainingRoles };
  }
  const { uncontestedOps, contestedOps } = analyzeContention(env);
  if (!normalizeState(env, root, uncontestedOps)) {
    return { feasible: false, unproven: false, coneTrainingRoles };
  }
  if (canExecuteTargetRecipeInState(env, root)) {
    return { feasible: true, unproven: false, coneTrainingRoles };
  }

  const deficitIndex = buildRecipeDeficitIndex(env, contestedOps);

  // Fast feasible witness search before constructing LP duals
  if (runRecipeWitnessGreedy({ env, deficitIndex, root, uncontestedOps, combos: expanded.combos })) {
    return { feasible: true, unproven: false, coneTrainingRoles };
  }

  const dualBundle = buildRecipeDualBundle(env, expanded.combos);
  const rootLiveChecks = dualBundle.checks.filter((c) => comboPassesDual(dualBundle, c, root));
  if (rootLiveChecks.length === 0) {
    return {
      feasible: false,
      unproven: cone.truncatedCombinations || env.powerBindingTruncated === true,
      coneTrainingRoles,
    };
  }
  const liveDualBundle: RecipeDualBundle = {
    targetRecipeId: dualBundle.targetRecipeId,
    keyDuals: dualBundle.keyDuals,
    bookDual: dualBundle.bookDual,
    coexistingDual: dualBundle.coexistingDual,
    checks: rootLiveChecks,
  };
  const liveEnv: InternalEnv = {
    ...env,
    targetRecipeCombos: rootLiveChecks.map((c) => c.combo),
  };

  if (
    rootLiveChecks.length < expanded.combos.length &&
    runRecipeWitnessGreedy({
      env: liveEnv,
      deficitIndex,
      root,
      uncontestedOps,
      combos: rootLiveChecks.map((c) => c.combo),
    })
  ) {
    return { feasible: true, unproven: false, coneTrainingRoles };
  }

  const dfsCtx: RecipeWitnessDfsContext = {
    liveEnv,
    deficitIndex,
    uncontestedOps,
    liveDualBundle,
    repairMode,
    visited: new Set<string>(),
    expandedStates: 0,
    exhausted: false,
  };
  if (exploreRecipeWitnessDfs(dfsCtx, root)) {
    return { feasible: true, unproven: false, coneTrainingRoles };
  }
  return {
    feasible: false,
    unproven: dfsCtx.exhausted || cone.truncatedCombinations || liveEnv.powerBindingTruncated === true,
    coneTrainingRoles,
  };
};
