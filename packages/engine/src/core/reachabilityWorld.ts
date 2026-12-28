// Runtime-faithful world-source extraction for static reachability:
// handles authored layouts, composed sites, assembled cities, builtin StressCity / forest,
// loot-context admission, mutually exclusive loot rolls, placement choices and multi-outcome vehicle
// wreck-state draw choice groups, transformed assembly placements, styles, aftermath odds,
// removal/support eligibility, exact damage/wear distributions, fuel volumes, and Holdout's
// guaranteed-only floor.

import { type AftermathOdds, aftermathWeight, innerAftermathOdds } from './aftermathOdds.ts';
import { buildingFootprint } from './authoredPlacement.ts';
import { claimed } from './capabilities.ts';
import { benchmarkCityGrid } from './cityPlan.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { fillCells } from './composeFill.ts';
import {
  batteryMicrojoulesCovers,
  CONSUMABLE_SLOT,
  quantizeBatteryFillShare,
  quantizeBatteryMicrojoules,
} from './consumable.ts';
import type { FurnitureDef, ItemDef, Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { liftableFurniture } from './furnitureMove.ts';
import { spawnHolder } from './holders.ts';
import {
  corpseLootPoint,
  type LootContext,
  lootDepthOf,
  lootTypeIssueWithAttachments,
  placedTypeIssueWithAttachments,
  withLootDepth,
} from './loot.ts';
import { magazineSpec } from './magazine.ts';
import { populationOutfitMix } from './populationOutfits.ts';
import {
  type ActorReachabilitySummary,
  type ConditionSupport,
  cachedVehicleDrawOutcomes,
  cachedVehicleFittingPlan,
  choicesCompatible,
  conditionSupportEquals,
  type ExclusiveTag,
  formatConditionSupportTag,
  isEssentialShelterPiece,
  MAX_RNG_NEXT,
  normalizeConditionSupport,
  reachabilityStaticKey,
  readActorSummary,
  type StaticReachabilityIndex,
  sharedLootRollConditionCandidates,
  spentCaseId,
  summarizeTemplate,
  summarizeTemplateDirect,
  type TemplateGroundLootSummary,
  type TemplatePieceSummary,
  type TemplateSummary,
  tankHasImmediateMountedFiller,
  type VehicleDrawOutcome,
  type VehicleFittingPlan,
  type VehicleFittingSpec,
  vehicleCoverGatedUnlocks,
  vehicleFittingSpecKey,
  vesselInitialLiquidForFill,
  withIndexRegistry,
} from './reachabilityIndex.ts';
import type { PowerWorldSummary, StaticPowerNode } from './reachabilityPower.ts';
import type { RegistryReadMemo } from './registryReads.ts';
import { scenarioSources } from './scenarioComposition.ts';
import type { ComposedSiteDef } from './schema/scenarios.ts';
import type { StartDef } from './schema/starts.ts';
import type {
  Approach,
  CityScenarioDef,
  FixedLootItemDef,
  FixedLootOverrideDef,
  ScenarioDef,
  SiteLayoutDef,
} from './schema.ts';
import { HORDE_MEMBERS, TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import { sitePalette } from './sitePalette.ts';
import {
  type CompiledTemplate,
  compileMapPiece,
  compileTemplate,
  kitSlotChoices,
  type Turn,
  turned,
} from './templates.ts';

const MAX_FINITE_CAP = 1_000_000;
const MAX_LIQUID_MICROLITRES = 1_000_000_000_000;
const EPSILON = 1e-9;

const isCableItem = (registry: Registry, itemId: string): boolean => registry.items.get(itemId)?.cable !== undefined;

const firearmCalibreOf = (registry: Registry, itemId: string): string | undefined => {
  const def = registry.items.get(itemId);
  return def?.firearm && def.model !== undefined ? registry.models.get(def.model)?.gun?.calibre : undefined;
};

const defaultFittedForItem = (
  index: StaticReachabilityIndex,
  itemId: string,
): readonly { readonly slot: string; readonly item: string }[] => {
  const def = index.registry.items.get(itemId);
  if (!(def?.model !== undefined && index.registry.models.get(def.model)?.gun)) {
    return [];
  }
  const fitted = index.defaultFittedByItem.get(itemId) ?? [];
  for (const entry of fitted) {
    void index.registry.items.get(entry.item);
  }
  return fitted;
};
const CORPSE_CONTEXT = corpseLootPoint('', 0, [0, 0, 0]).context;

export interface ParkedVehicleSource extends VehicleFittingSpec {
  readonly specKey: string;
  /** Concrete outcome fitting plan resolved from `vehicleDrawOutcomes`. */
  readonly outcomePlan?: readonly VehicleFittingPlan[] | undefined;
  /** Direct (non-exclusive) vehicle count; 0 when this outcome only appears inside exclusive choice variants. */
  count: number;
}

export interface PlacementVariantVehicle {
  readonly specKey: string;
  readonly count: number;
}

export interface DamagedItemBin {
  count: number;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  /**
   * Conservative worst-case (highest) starting condition for repair-practice eligibility across intersected
   * guaranteed-floor variants when variants disagree on condition. Omitted when equal to `condition`.
   */
  readonly minRepairCondition?: number | undefined;
}

export interface DamagedFurnitureBin {
  count: number;
  readonly wear: number;
}

export interface ConsumableCellBin {
  count: number;
  readonly charge: number;
  readonly energyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}

export interface EmbeddedDonorVesselFill {
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly pourable: boolean;
  readonly broken?: true | undefined;
}

export interface EmbeddedCraftedDonor {
  readonly count: number;
  readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly burnShare: number;
  readonly vesselFill?: EmbeddedDonorVesselFill | undefined;
  readonly exclusiveChoices?: readonly ExclusiveTag[] | undefined;
}

export interface ConditionalBlockerNode {
  /** Furniture type ID of this `takeApart`-mode standing blocker piece. */
  readonly furniture: string;
  /** Indices into `WorldSources.conditionalBlockers` that must be cleared before this blocker can be taken apart. */
  readonly aboveBlockers: readonly number[];
  /** Placed door lock ID carried by this standing blocker piece, when locked/keyed. */
  readonly lockId?: string | undefined;
  /** Whether the placed door lock carried by this standing blocker starts locked. */
  readonly lockLocked?: boolean | undefined;
  readonly exclusiveChoices?: readonly ExclusiveTag[] | undefined;
}

export interface ConditionalFurnitureRemoval {
  readonly furniture: string;
  /** Unique furniture IDs of transitive blockers (used by optimistic closure and cone seeding). */
  readonly blockers: readonly string[];
  /** Immediate `takeApart` blocker instance indices in `WorldSources.conditionalBlockers` required to unblock this piece. */
  readonly blockerIds: readonly number[];
  /** Placed door lock ID carried by this conditionally removable copy, when locked/keyed. */
  readonly lockId?: string | undefined;
  readonly exclusiveChoices?: readonly ExclusiveTag[] | undefined;
}

export interface ReplenishingFilledPourableEntry {
  readonly item: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
}

export interface LootRollOptionItem {
  readonly item: string;
  readonly count: number;
  readonly chargeShare?: number | undefined;
  readonly energyMicrojoules?: number | undefined;
  /** True for authored fixed-loot `charge` rows, which runtime keeps as raw `charges` until first draw/charge. */
  readonly rawCharge?: boolean | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}

export interface BrokenFilledVesselEntry {
  readonly item: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly count: number;
}

export type SealedFilledVesselEntry = BrokenFilledVesselEntry;

export interface LootRollOption {
  readonly items: readonly LootRollOptionItem[];
  readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly pourableLiquids?: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[] | undefined;
  readonly sealedFilledVessels?: readonly SealedFilledVesselEntry[] | undefined;
  readonly brokenFilledVessels?: readonly BrokenFilledVesselEntry[] | undefined;
  /** Empty vessel copies spawned by this variant (tracks finite empty copies alongside replenishing filled copies). */
  readonly emptyVessels?:
    | readonly { readonly item: string; readonly count: number; readonly serviceable: boolean }[]
    | undefined;
  readonly damagedItems: readonly {
    readonly item: string;
    readonly count: number;
    readonly condition: number;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
  }[];
  readonly subRolls: readonly { readonly budgetId: string; readonly count: number }[];
  readonly embeddedDonors?: readonly { readonly item: string; readonly donor: EmbeddedCraftedDonor }[] | undefined;
  readonly actorTypes?: readonly string[] | undefined;
}

export interface LootRollBudget {
  readonly id: string;
  initialRolls: number;
  readonly options: readonly LootRollOption[];
}

export interface PlacementVariantDelta {
  readonly items: readonly LootRollOptionItem[];
  readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly pourableLiquids?: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[] | undefined;
  readonly vehicleTankLiquids?: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[] | undefined;
  readonly sealedFilledVessels?: readonly SealedFilledVesselEntry[] | undefined;
  readonly brokenFilledVessels?: readonly BrokenFilledVesselEntry[] | undefined;
  /** Empty vessel copies spawned by this variant (tracks finite empty copies alongside replenishing filled copies). */
  readonly emptyVessels?:
    | readonly { readonly item: string; readonly count: number; readonly serviceable: boolean }[]
    | undefined;
  readonly damagedItems: readonly {
    readonly item: string;
    readonly count: number;
    readonly condition: number;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
  }[];
  readonly damagedFurniture: readonly { readonly furniture: string; readonly wear: number; readonly count: number }[];
  readonly removableFurniture: readonly { readonly furniture: string; readonly count: number }[];
  readonly fixedFurniture: readonly { readonly furniture: string; readonly count: number }[];
  readonly conditionalRemovals?:
    | readonly {
        readonly furniture: string;
        readonly blockers: readonly string[];
        readonly blockerIds: readonly number[];
        readonly lockId?: string | undefined;
      }[]
    | undefined;
  readonly boardings: readonly { readonly boarding: string; readonly count: number }[];
  readonly doorLocks: readonly string[];
  readonly lockedDoorFurniture: readonly string[];
  /** Initially locked keyed doors (`${furnitureId}\0${lockId}`), clamped when `furnitureId` is dismantled. */
  readonly lockedKeyedDoors?: readonly string[] | undefined;
  readonly unlockedKeyedDoors: readonly string[];
  /** Fixed or conditionally-removable keyed doors (`${furnitureId}\0${lockId}`) in this variant. */
  readonly fixedKeyedDoors?: readonly string[] | undefined;
  readonly lootRolls: readonly { readonly budgetId: string; readonly rolls: number }[];
  readonly embeddedDonors: readonly { readonly item: string; readonly donor: EmbeddedCraftedDonor }[];
  readonly blocks: readonly string[];
  readonly vehicles: readonly PlacementVariantVehicle[];
  readonly actorTypes: readonly { readonly actor: string; readonly count: number }[];
  readonly childGroups: readonly string[];
  readonly cableCount: number;
}

export interface PlacementChoiceGroup {
  readonly id: string;
  readonly root: boolean;
  readonly variants: readonly PlacementVariantDelta[];
  /** Number of draws from this group (default 1). */
  readonly initialCount?: number | undefined;
  /** Per-variant draw ceiling (`atMost` remaining after forced `atLeast` placements), when constrained. */
  readonly variantCaps?: readonly number[] | undefined;
}

export interface WorldSources {
  readonly found: Set<string>;
  readonly placed: Set<string>;
  readonly rolled: Set<string>;
  /** World items that have at least one pristine (`condition >= 1`) placement, start-kit, vehicle, or loot source. */
  readonly pristineItems: Set<string>;
  readonly replenishingItems: Set<string>;
  /** World items with an unbounded pristine (`condition >= 1`) replenishing source. */
  readonly replenishingPristineItems: Set<string>;
  /** Vessels with a replenishing source spawning empty (honoring explicit `liquidContents` overrides). */
  readonly replenishingEmptyVessels: Set<string>;
  /** Vessels with a replenishing source spawning empty AND serviceable (`condition > 0`). */
  readonly replenishingServiceableEmptyVessels: Set<string>;
  /** Serviceable replenishing pourable vessels spawning filled (cannot provide empty capacity without draining). */
  readonly replenishingFilledPourableVessels: Map<string, ReplenishingFilledPourableEntry[]>;
  /** Direct non-exclusive finite empty vessel counts (all conditions, including broken empty copies). */
  readonly directEmptyVesselCounts: Map<string, number>;
  /** Direct non-exclusive finite serviceable (`condition > 0`) empty vessel counts. */
  readonly directServiceableEmptyVesselCounts: Map<string, number>;
  /** Marginal upper bound per item (summed across disjoint sources, max across exclusive variants/entries). */
  readonly finiteItemCaps: Map<string, number>;
  /** Direct non-exclusive deterministic finite stock (excludes multi-entry loot rolls and exclusive placement variants). */
  readonly directFiniteItemCaps: Map<string, number>;
  /** Direct non-exclusive deterministic strictly-pristine (`condition >= 1`) stock per item. */
  readonly directPristineItemCaps: Map<string, number>;
  /** Direct non-exclusive total initial charge units per consumable item. */
  readonly directConsumableCharge: Map<string, number>;
  /** Direct non-exclusive individual consumable cell bins preserving exact per-cell charge and count. */
  readonly directConsumableCellBins: Map<string, ConsumableCellBin[]>;
  /** Marginal per-item damaged bins preserving exact authored conditions. */
  readonly damagedItemBins: Map<string, DamagedItemBin[]>;
  /** Direct non-exclusive damaged item bins for finite progression seeding. */
  readonly directDamagedItemBins: Map<string, DamagedItemBin[]>;
  /** Marginal per-furniture damaged bins preserving exact authored wear (0 < wear < 1). */
  readonly damagedFurnitureBins: Map<string, DamagedFurnitureBin[]>;
  /** Direct non-exclusive damaged furniture bins for finite progression seeding. */
  readonly directDamagedFurnitureBins: Map<string, DamagedFurnitureBin[]>;
  readonly filledLiquids: Set<string>;
  /** Liquids with an unbounded serviceable replenishing world source (honoring empty overrides and condition). */
  readonly replenishingLiquids: Set<string>;
  /** Liquids with an unbounded serviceable replenishing pourable loose vessel source. */
  readonly replenishingPourableLiquids: Set<string>;
  /** Marginal upper bound per liquid in microlitres (union of pourable, vehicle tank, and sealed loose stock). */
  readonly liquidVolumeMicrolitres: Map<string, number>;
  /** Direct non-exclusive deterministic liquid volume in microlitres (union). */
  readonly directLiquidVolumeMicrolitres: Map<string, number>;
  /** Marginal serviceable loose pourable liquid volume in microlitres. */
  readonly pourableLiquidVolumeMicrolitres: Map<string, number>;
  /** Direct non-exclusive serviceable loose pourable liquid volume in microlitres. */
  readonly directPourableLiquidVolumeMicrolitres: Map<string, number>;
  /** Direct non-exclusive finite (non-replenishing) serviceable loose pourable liquid volume in microlitres. */
  readonly directFinitePourableLiquidVolumeMicrolitres: Map<string, number>;
  /** Marginal mounted vehicle tank liquid volume in microlitres (requires a pourable loose vessel to draw). */
  readonly vehicleTankLiquidVolumeMicrolitres: Map<string, number>;
  /** Direct non-exclusive mounted vehicle tank liquid volume in microlitres. */
  readonly directVehicleTankLiquidVolumeMicrolitres: Map<string, number>;
  /** Serviceable non-pourable loose vessels spawning filled; usable by crafting/self-light, never transferable. */
  readonly sealedFilledVessels: Map<string, SealedFilledVesselEntry[]>;
  readonly directSealedFilledVessels: Map<string, SealedFilledVesselEntry[]>;
  /** Filled vessels spawning broken (`condition <= 0`); liquid stays locked until a copy is repaired. */
  readonly brokenFilledVessels: Map<string, BrokenFilledVesselEntry[]>;
  readonly directBrokenFilledVessels: Map<string, BrokenFilledVesselEntry[]>;
  readonly embeddedCraftedDonors: Map<string, EmbeddedCraftedDonor[]>;
  readonly directEmbeddedCraftedDonors: Map<string, EmbeddedCraftedDonor[]>;
  readonly maxConsumableFill: Map<string, number>;
  readonly startCaseItems: Set<string>;
  readonly startCartridges: Set<string>;
  readonly placedFurniture: Set<string>;
  /** Marginal non-essential destructible furniture counts (excludes essential shelter in structural floor). */
  readonly destructibleFurnitureCounts: Map<string, number>;
  /** Direct non-exclusive destructible furniture counts (excludes essential shelter in structural floor). */
  readonly directDestructibleFurnitureCounts: Map<string, number>;
  readonly placedFurnitureCounts: Map<string, number>;
  readonly directPlacedFurnitureCounts: Map<string, number>;
  readonly removableFurnitureCounts: Map<string, number>;
  readonly directRemovableFurnitureCounts: Map<string, number>;
  readonly conditionallyRemovableFurniture: ConditionalFurnitureRemoval[];
  /** Deduplicated placed blocker instances referenced by `conditionallyRemovableFurniture[*].blockerIds`. */
  readonly conditionalBlockers: ConditionalBlockerNode[];
  readonly placedBoardings: Set<string>;
  readonly placedBoardingCounts: Map<string, number>;
  readonly directPlacedBoardingCounts: Map<string, number>;
  readonly placedDoorLocks: Set<string>;
  readonly directPlacedDoorLocks: Set<string>;
  /** Furniture types carrying each placed lock ID (`lockId -> Set<furnitureId>`). */
  readonly placedDoorLockFurniture: Map<string, Set<string>>;
  readonly placedLockedDoorFurniture: Set<string>;
  readonly directPlacedLockedDoorFurniture: Set<string>;
  readonly directPlacedLockedDoorFurnitureCounts: Map<string, number>;
  /** Initially locked keyed doors (`${furnitureId}\0${lockId}`), clamped when `furnitureId` is dismantled. */
  readonly directPlacedLockedKeyedDoorCounts: Map<string, number>;
  /** Initially unlocked keyed doors (`${furnitureId}\0${lockId}`), lockable via matching key before prying. */
  readonly placedUnlockedKeyedDoors: Set<string>;
  readonly directPlacedUnlockedKeyedDoors: Set<string>;
  readonly directPlacedUnlockedKeyedDoorCounts: Map<string, number>;
  /** Direct non-free-removable (permanently fixed or conditional) keyed doors (`${furnitureId}\0${lockId}`). */
  readonly directFixedKeyedDoorCounts: Map<string, number>;
  /** Vessels observed spawning serviceable with positive liquid volume (excludes fill:0 / empty / broken overrides). */
  readonly filledVesselLiquids: Map<string, Set<string>>;
  readonly placedBlocks: Set<string>;
  /** Direct non-exclusive placed/terrain blocks (excludes variant-only placement blocks). */
  readonly directPlacedBlocks: Set<string>;
  readonly powerWorld: PowerWorldSummary;
  readonly lootRollBudgets: Map<string, LootRollBudget>;
  readonly placementChoiceGroups: Map<string, PlacementChoiceGroup>;
  readonly vehicles: ParkedVehicleSource[];
  readonly vehicleIdxBySpecKey: Map<string, number>;
  /** Vehicle specs whose wreck draw enumeration hit `MAX_WRECK_DRAW_CANDIDATES` before exhausting all draws. */
  readonly unprovenVehicleDraws: Set<string>;
  /** Total wreck-draw candidate traversal visits across all vehicle specs extracted into this world. */
  wreckDrawVisits: number;
  readonly actorTypes: Set<string>;
  /** Direct non-exclusive actor types (excludes variant-only and multi-actor-choice spawns). */
  readonly directActorTypes: Set<string>;
  /** Direct finite actor damage-source counts (excludes replenishing actors and choice-dependent actors). */
  readonly directActorDamageCounts: Map<string, number>;
  readonly replenishingActors: Set<string>;
  readonly hasActors: boolean;
  readonly hasHostileActors: boolean;
  readonly hasSolidWorld: boolean;
  readonly hasFires: boolean;
}

export interface WorldExtractionScope {
  readonly sites?: ReadonlySet<string> | undefined;
  readonly starts?: readonly StartDef[] | undefined;
  readonly items?: ReadonlySet<string> | undefined;
  readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
  readonly reuse?: RegistryReadMemo | undefined;
}

interface LootTableWalkResult {
  readonly budgetId: string;
  readonly maxRolls: number;
  readonly items: Map<string, number>;
  readonly pristineItems: Set<string>;
  readonly damagedItems: Map<string, DamagedItemBin[]>;
  readonly holders: Map<string, number>;
  readonly cartridges: Map<string, number>;
  readonly liquids: Map<string, number>;
  readonly pourableLiquids: Map<string, number>;
  readonly sealedFilledVessels: Map<string, SealedFilledVesselEntry[]>;
  readonly brokenFilledVessels: Map<string, BrokenFilledVesselEntry[]>;
  readonly options: readonly LootRollOption[];
  readonly subBudgets: ReadonlyMap<string, LootRollBudget>;
}

interface LeafSummaryResolver {
  readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
  readonly reuse?: RegistryReadMemo | undefined;
  readonly localSummaries: Map<string, TemplateSummary | undefined>;
}

interface ExtractionEnv {
  readonly leafResolver: LeafSummaryResolver;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly replenishingActors: Set<string>;
  readonly replenishingActorOutfits: Map<string, Set<string>>;
  readonly switchOverrides: ReadonlyMap<string, boolean>;
  readonly placementCounter: { value: number };
  readonly starts?: readonly StartDef[] | undefined;
}

interface TransformFrame {
  readonly size: readonly [number, number, number];
  readonly origin: readonly [number, number, number];
  readonly turn: Turn;
}

interface MarginalSummary {
  readonly items: Map<string, number>;
  readonly liquids: Map<string, number>;
  readonly pourableLiquids: Map<string, number>;
  readonly vehicleTankLiquids: Map<string, number>;
  readonly damagedItems: Map<string, DamagedItemBin[]>;
  readonly damagedFurniture: Map<string, DamagedFurnitureBin[]>;
  readonly placedFurnitureCounts: Map<string, number>;
  readonly destructibleFurnitureCounts: Map<string, number>;
  readonly removableFurnitureCounts: Map<string, number>;
  readonly boardings: Map<string, number>;
}

interface MutableVariantDelta {
  readonly items: LootRollOptionItem[];
  readonly liquids: { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly pourableLiquids: { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly vehicleTankLiquids: { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly sealedFilledVessels: SealedFilledVesselEntry[];
  readonly brokenFilledVessels: BrokenFilledVesselEntry[];
  readonly emptyVessels: { readonly item: string; readonly count: number; readonly serviceable: boolean }[];
  readonly damagedItems: {
    readonly item: string;
    readonly count: number;
    readonly condition: number;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
  }[];
  readonly damagedFurniture: { readonly furniture: string; readonly wear: number; readonly count: number }[];
  readonly removableFurniture: { readonly furniture: string; readonly count: number }[];
  readonly fixedFurniture: { readonly furniture: string; readonly count: number }[];
  readonly conditionalRemovals: {
    readonly furniture: string;
    readonly blockers: readonly string[];
    readonly blockerIds: readonly number[];
    readonly lockId?: string | undefined;
  }[];
  readonly boardings: { readonly boarding: string; readonly count: number }[];
  readonly doorLocks: string[];
  readonly lockedDoorFurniture: string[];
  readonly lockedKeyedDoors: string[];
  readonly unlockedKeyedDoors: string[];
  readonly fixedKeyedDoors: string[];
  readonly lootRolls: { readonly budgetId: string; readonly rolls: number }[];
  readonly embeddedDonors: { readonly item: string; readonly donor: EmbeddedCraftedDonor }[];
  readonly blocks: string[];
  readonly vehicles: { readonly specKey: string; readonly count: number }[];
  readonly actorTypes: { readonly actor: string; readonly count: number }[];
  readonly childGroups: string[];
  cableCount: number;
}

interface ResourceTarget {
  readonly marginal: MarginalSummary;
  readonly variant: MutableVariantDelta | undefined;
  readonly choices: readonly ExclusiveTag[];
}

const nextCounterValue = (counter: { value: number }): number => {
  const current = counter.value;
  counter.value = current + 1;
  return current;
};

const clampShare = (share: number | undefined): number => Math.max(0, Math.min(1, share ?? 1));

const addFiniteCap = (caps: Map<string, number>, item: string, delta: number): void => {
  if (delta <= 0) {
    return;
  }
  const current = caps.get(item) ?? 0;
  if (current === Number.POSITIVE_INFINITY) {
    return;
  }
  const next =
    delta === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, current + delta);
  caps.set(item, next);
};

const maxFiniteCap = (caps: Map<string, number>, item: string, candidate: number): void => {
  if (candidate <= 0) {
    return;
  }
  const current = caps.get(item) ?? 0;
  if (candidate > current) {
    caps.set(
      item,
      candidate === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, candidate),
    );
  }
};

const addLiquidVolume = (volumes: Map<string, number>, liquid: string, microlitres: number): void => {
  if (microlitres <= 0) {
    return;
  }
  const current = volumes.get(liquid) ?? 0;
  if (current === Number.POSITIVE_INFINITY) {
    return;
  }
  const next =
    microlitres === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Math.min(MAX_LIQUID_MICROLITRES, current + microlitres);
  volumes.set(liquid, next);
};

const maxLiquidVolume = (volumes: Map<string, number>, liquid: string, microlitres: number): void => {
  if (microlitres <= 0) {
    return;
  }
  const current = volumes.get(liquid) ?? 0;
  if (microlitres > current) {
    volumes.set(
      liquid,
      microlitres === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_LIQUID_MICROLITRES, microlitres),
    );
  }
};

const damagedBinMatches = (params: {
  readonly bin: DamagedItemBin;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly minRepairCondition?: number | undefined;
}): boolean => {
  const { bin, condition, maxCondition, maxInclusive = true, conditionSupport, minRepairCondition } = params;
  const binMax = bin.maxCondition ?? bin.condition;
  const targetMax = maxCondition ?? condition;
  const normSup = normalizeConditionSupport(condition, targetMax, maxInclusive, conditionSupport);
  const binRepair = bin.minRepairCondition ?? bin.condition;
  const targetRepair = minRepairCondition ?? condition;
  return (
    bin.condition === condition &&
    binMax === targetMax &&
    (bin.maxInclusive !== false) === maxInclusive &&
    conditionSupportEquals(bin.conditionSupport, normSup) &&
    binRepair === targetRepair
  );
};

interface DamagedItemBinInput {
  readonly count: number;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly minRepairCondition?: number | undefined;
}

const makeDamagedBinEntry = (entry: DamagedItemBinInput): DamagedItemBin => {
  const { count, condition, maxCondition, conditionSupport, minRepairCondition } = entry;
  const maxInc = entry.maxInclusive !== false;
  const capped = count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, count);
  const targetMax = maxCondition ?? condition;
  const keepMax = maxCondition !== undefined && maxCondition !== condition;
  const normSup = normalizeConditionSupport(condition, targetMax, maxInc, conditionSupport);
  const keepRepair = minRepairCondition !== undefined && minRepairCondition > condition;
  return {
    count: capped,
    condition,
    ...(keepMax ? { maxCondition } : {}),
    ...(maxInc ? {} : { maxInclusive: false }),
    ...(normSup ? { conditionSupport: normSup } : {}),
    ...(keepRepair ? { minRepairCondition } : {}),
  };
};

const recordDamagedItemBin = (
  damaged: Map<string, DamagedItemBin[]>,
  item: string,
  entry: DamagedItemBinInput,
): void => {
  const { count, condition, maxCondition, conditionSupport, minRepairCondition } = entry;
  const maxInc = entry.maxInclusive !== false;
  if (count <= 0 || (condition >= 1 && maxInc)) {
    return;
  }
  const list = damaged.get(item) ?? [];
  const existing = list.find((bin) =>
    damagedBinMatches({ bin, condition, maxCondition, maxInclusive: maxInc, conditionSupport, minRepairCondition }),
  );
  if (existing) {
    existing.count =
      existing.count === Number.POSITIVE_INFINITY || count === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_FINITE_CAP, existing.count + count);
  } else {
    list.push(makeDamagedBinEntry(entry));
    damaged.set(item, list);
  }
};

const maxDamagedItemBin = (damaged: Map<string, DamagedItemBin[]>, item: string, entry: DamagedItemBinInput): void => {
  const { count, condition, maxCondition, conditionSupport, minRepairCondition } = entry;
  const maxInc = entry.maxInclusive !== false;
  if (count <= 0 || (condition >= 1 && maxInc)) {
    return;
  }
  const list = damaged.get(item) ?? [];
  const existing = list.find((bin) =>
    damagedBinMatches({ bin, condition, maxCondition, maxInclusive: maxInc, conditionSupport, minRepairCondition }),
  );
  if (existing) {
    if (count > existing.count) {
      existing.count = count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, count);
    }
  } else {
    list.push(makeDamagedBinEntry(entry));
    damaged.set(item, list);
  }
};

const recordDamagedFurnitureBin = (
  damaged: Map<string, DamagedFurnitureBin[]>,
  furniture: string,
  count: number,
  wear: number,
): void => {
  if (count <= 0 || !(wear > 0 && wear < 1)) {
    return;
  }
  const list = damaged.get(furniture) ?? [];
  const existing = list.find((bin) => Math.abs(bin.wear - wear) <= EPSILON);
  if (existing) {
    existing.count = Math.min(MAX_FINITE_CAP, existing.count + count);
  } else {
    list.push({ count: Math.min(MAX_FINITE_CAP, count), wear });
    damaged.set(furniture, list);
  }
};

const maxDamagedFurnitureBin = (
  damaged: Map<string, DamagedFurnitureBin[]>,
  furniture: string,
  count: number,
  wear: number,
): void => {
  if (count <= 0 || !(wear > 0 && wear < 1)) {
    return;
  }
  const list = damaged.get(furniture) ?? [];
  const existing = list.find((bin) => Math.abs(bin.wear - wear) <= EPSILON);
  if (existing) {
    if (count > existing.count) {
      existing.count = Math.min(MAX_FINITE_CAP, count);
    }
  } else {
    list.push({ count: Math.min(MAX_FINITE_CAP, count), wear });
    damaged.set(furniture, list);
  }
};

const emptyMarginalSummary = (): MarginalSummary => ({
  items: new Map(),
  liquids: new Map(),
  pourableLiquids: new Map(),
  vehicleTankLiquids: new Map(),
  damagedItems: new Map(),
  damagedFurniture: new Map(),
  placedFurnitureCounts: new Map(),
  destructibleFurnitureCounts: new Map(),
  removableFurnitureCounts: new Map(),
  boardings: new Map(),
});

const createVariantDelta = (): MutableVariantDelta => ({
  items: [],
  liquids: [],
  pourableLiquids: [],
  vehicleTankLiquids: [],
  sealedFilledVessels: [],
  brokenFilledVessels: [],
  emptyVessels: [],
  damagedItems: [],
  damagedFurniture: [],
  removableFurniture: [],
  fixedFurniture: [],
  conditionalRemovals: [],
  boardings: [],
  doorLocks: [],
  lockedDoorFurniture: [],
  lockedKeyedDoors: [],
  unlockedKeyedDoors: [],
  fixedKeyedDoors: [],
  lootRolls: [],
  embeddedDonors: [],
  blocks: [],
  vehicles: [],
  actorTypes: [],
  childGroups: [],
  cableCount: 0,
});

const pushUniqueString = (list: string[], value: string): void => {
  if (!list.includes(value)) {
    list.push(value);
  }
};

const addVariantActorCount = (
  list: { readonly actor: string; readonly count: number }[],
  actor: string,
  count: number,
): void => {
  if (count <= 0) {
    return;
  }
  const idx = list.findIndex((entry) => entry.actor === actor);
  if (idx >= 0) {
    const prev = list[idx]!;
    list[idx] = { actor, count: Math.min(MAX_FINITE_CAP, prev.count + count) };
  } else {
    list.push({ actor, count: Math.min(MAX_FINITE_CAP, count) });
  }
};

const addVariantVehicleCount = (
  list: { readonly specKey: string; readonly count: number }[],
  specKey: string,
  count: number,
): void => {
  if (count <= 0) {
    return;
  }
  const idx = list.findIndex((entry) => entry.specKey === specKey);
  if (idx >= 0) {
    const prev = list[idx]!;
    list[idx] = { specKey, count: Math.min(MAX_FINITE_CAP, prev.count + count) };
  } else {
    list.push({ specKey, count: Math.min(MAX_FINITE_CAP, count) });
  }
};

const sumMarginalInto = (target: MarginalSummary, src: MarginalSummary): void => {
  for (const [id, cap] of src.items) {
    addFiniteCap(target.items, id, cap);
  }
  for (const [liq, vol] of src.liquids) {
    addLiquidVolume(target.liquids, liq, vol);
  }
  for (const [liq, vol] of src.pourableLiquids) {
    addLiquidVolume(target.pourableLiquids, liq, vol);
  }
  for (const [liq, vol] of src.vehicleTankLiquids) {
    addLiquidVolume(target.vehicleTankLiquids, liq, vol);
  }
  for (const [id, bins] of src.damagedItems) {
    for (const bin of bins) {
      recordDamagedItemBin(target.damagedItems, id, bin);
    }
  }
  for (const [id, bins] of src.damagedFurniture) {
    for (const bin of bins) {
      recordDamagedFurnitureBin(target.damagedFurniture, id, bin.count, bin.wear);
    }
  }
  for (const [id, count] of src.placedFurnitureCounts) {
    addFiniteCap(target.placedFurnitureCounts, id, count);
  }
  for (const [id, count] of src.destructibleFurnitureCounts) {
    addFiniteCap(target.destructibleFurnitureCounts, id, count);
  }
  for (const [id, count] of src.removableFurnitureCounts) {
    addFiniteCap(target.removableFurnitureCounts, id, count);
  }
  for (const [id, count] of src.boardings) {
    addFiniteCap(target.boardings, id, count);
  }
};

const maxSingleMarginalSummary = (out: MarginalSummary, src: MarginalSummary): void => {
  for (const [id, cap] of src.items) {
    maxFiniteCap(out.items, id, cap);
  }
  for (const [liq, vol] of src.liquids) {
    maxLiquidVolume(out.liquids, liq, vol);
  }
  for (const [liq, vol] of src.pourableLiquids) {
    maxLiquidVolume(out.pourableLiquids, liq, vol);
  }
  for (const [liq, vol] of src.vehicleTankLiquids) {
    maxLiquidVolume(out.vehicleTankLiquids, liq, vol);
  }
  for (const [id, bins] of src.damagedItems) {
    for (const bin of bins) {
      maxDamagedItemBin(out.damagedItems, id, bin);
    }
  }
  for (const [id, bins] of src.damagedFurniture) {
    for (const bin of bins) {
      maxDamagedFurnitureBin(out.damagedFurniture, id, bin.count, bin.wear);
    }
  }
  for (const [id, count] of src.placedFurnitureCounts) {
    maxFiniteCap(out.placedFurnitureCounts, id, count);
  }
  for (const [id, count] of src.destructibleFurnitureCounts) {
    maxFiniteCap(out.destructibleFurnitureCounts, id, count);
  }
  for (const [id, count] of src.removableFurnitureCounts) {
    maxFiniteCap(out.removableFurnitureCounts, id, count);
  }
  for (const [id, count] of src.boardings) {
    maxFiniteCap(out.boardings, id, count);
  }
};

const maxMarginalSummaries = (summaries: readonly MarginalSummary[]): MarginalSummary => {
  const out = emptyMarginalSummary();
  for (const src of summaries) {
    maxSingleMarginalSummary(out, src);
  }
  return out;
};

const scaleQuantity = (value: number, mult: number): number =>
  value === Number.POSITIVE_INFINITY ? value : value * mult;

const scaleMapInto = (
  target: Map<string, number>,
  source: ReadonlyMap<string, number>,
  mult: number,
  addFn: (map: Map<string, number>, key: string, value: number) => void,
): void => {
  for (const [key, value] of source) {
    addFn(target, key, scaleQuantity(value, mult));
  }
};

const scaleDamagedBinsInto = (out: MarginalSummary, src: MarginalSummary, mult: number): void => {
  for (const [id, bins] of src.damagedItems) {
    for (const bin of bins) {
      recordDamagedItemBin(out.damagedItems, id, {
        count: scaleQuantity(bin.count, mult),
        condition: bin.condition,
        maxCondition: bin.maxCondition,
        maxInclusive: bin.maxInclusive,
        conditionSupport: bin.conditionSupport,
      });
    }
  }
  for (const [id, bins] of src.damagedFurniture) {
    for (const bin of bins) {
      recordDamagedFurnitureBin(out.damagedFurniture, id, bin.count * mult, bin.wear);
    }
  }
};

const scaleMarginalSummary = (src: MarginalSummary, mult: number): MarginalSummary => {
  if (mult === 1) {
    return src;
  }
  const out = emptyMarginalSummary();
  if (mult <= 0) {
    return out;
  }
  scaleMapInto(out.items, src.items, mult, addFiniteCap);
  scaleMapInto(out.liquids, src.liquids, mult, addLiquidVolume);
  scaleMapInto(out.pourableLiquids, src.pourableLiquids, mult, addLiquidVolume);
  scaleMapInto(out.vehicleTankLiquids, src.vehicleTankLiquids, mult, addLiquidVolume);
  scaleDamagedBinsInto(out, src, mult);
  scaleMapInto(out.placedFurnitureCounts, src.placedFurnitureCounts, mult, addFiniteCap);
  scaleMapInto(out.destructibleFurnitureCounts, src.destructibleFurnitureCounts, mult, addFiniteCap);
  scaleMapInto(out.removableFurnitureCounts, src.removableFurnitureCounts, mult, addFiniteCap);
  scaleMapInto(out.boardings, src.boardings, mult, addFiniteCap);
  return out;
};

/** Exact cap-bounded marginal sum over `draws` picks from `summaries` with per-variant caps `caps`. */
const boundedTopSum = (values: readonly { readonly val: number; readonly cap: number }[], draws: number): number => {
  const sorted = [...values].sort((a, b) => b.val - a.val);
  let rem = draws;
  let total = 0;
  for (const entry of sorted) {
    if (rem <= 0 || entry.val <= 0) {
      break;
    }
    const take = Math.min(rem, entry.cap);
    if (take <= 0) {
      continue;
    }
    if (entry.val === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += entry.val * take;
    rem -= take;
  }
  return total;
};

const boundedMaxMapInto = (params: {
  readonly target: Map<string, number>;
  readonly maps: readonly ReadonlyMap<string, number>[];
  readonly caps: readonly number[];
  readonly draws: number;
  readonly addFn: (m: Map<string, number>, k: string, v: number) => void;
}): void => {
  const { target, maps, caps, draws, addFn } = params;
  const keys = new Set<string>();
  for (const m of maps) {
    for (const k of m.keys()) {
      keys.add(k);
    }
  }
  for (const k of keys) {
    const entries = maps.map((m, i) => ({ val: m.get(k) ?? 0, cap: caps[i]! }));
    addFn(target, k, boundedTopSum(entries, draws));
  }
};

const boundedMaxDamagedItemsInto = (
  target: Map<string, DamagedItemBin[]>,
  summaries: readonly MarginalSummary[],
  caps: readonly number[],
  draws: number,
): void => {
  const dmgItemsByKey = new Map<
    string,
    {
      readonly item: string;
      readonly cond: number;
      readonly maxCond?: number | undefined;
      readonly maxInc: boolean;
      readonly conditionSupport?: ConditionSupport | undefined;
    }
  >();
  for (const s of summaries) {
    for (const [id, bins] of s.damagedItems) {
      for (const bin of bins) {
        const maxInc = bin.maxInclusive !== false;
        const supTag = formatConditionSupportTag(bin.conditionSupport);
        dmgItemsByKey.set(
          `${id}\0${bin.condition}\0${bin.maxCondition ?? bin.condition}\0${maxInc ? ']' : ')'}${supTag}`,
          {
            item: id,
            cond: bin.condition,
            maxCond: bin.maxCondition,
            maxInc,
            conditionSupport: bin.conditionSupport,
          },
        );
      }
    }
  }
  for (const { item, cond, maxCond, maxInc, conditionSupport } of dmgItemsByKey.values()) {
    const entries = summaries.map((s, i) => ({
      val:
        (s.damagedItems.get(item) ?? []).find((b) =>
          damagedBinMatches({ bin: b, condition: cond, maxCondition: maxCond, maxInclusive: maxInc, conditionSupport }),
        )?.count ?? 0,
      cap: caps[i]!,
    }));
    recordDamagedItemBin(target, item, {
      count: boundedTopSum(entries, draws),
      condition: cond,
      maxCondition: maxCond,
      maxInclusive: maxInc,
      conditionSupport,
    });
  }
};

const boundedMaxDamagedFurnitureInto = (
  target: Map<string, DamagedFurnitureBin[]>,
  summaries: readonly MarginalSummary[],
  caps: readonly number[],
  draws: number,
): void => {
  const dmgFurnByKey = new Map<string, { readonly furn: string; readonly wear: number }>();
  for (const s of summaries) {
    for (const [id, bins] of s.damagedFurniture) {
      for (const bin of bins) {
        dmgFurnByKey.set(`${id}\0${bin.wear}`, { furn: id, wear: bin.wear });
      }
    }
  }
  for (const { furn, wear } of dmgFurnByKey.values()) {
    const entries = summaries.map((s, i) => ({
      val: (s.damagedFurniture.get(furn) ?? []).find((b) => Math.abs(b.wear - wear) <= EPSILON)?.count ?? 0,
      cap: caps[i]!,
    }));
    recordDamagedFurnitureBin(target, furn, boundedTopSum(entries, draws), wear);
  }
};

const boundedMaxMarginalSummaries = (
  summaries: readonly MarginalSummary[],
  draws: number,
  caps: readonly number[],
): MarginalSummary => {
  if (draws <= 1) {
    return maxMarginalSummaries(summaries);
  }
  const out = emptyMarginalSummary();
  boundedMaxMapInto({
    target: out.items,
    maps: summaries.map((s) => s.items),
    caps,
    draws,
    addFn: addFiniteCap,
  });
  boundedMaxMapInto({
    target: out.liquids,
    maps: summaries.map((s) => s.liquids),
    caps,
    draws,
    addFn: addLiquidVolume,
  });
  boundedMaxMapInto({
    target: out.pourableLiquids,
    maps: summaries.map((s) => s.pourableLiquids),
    caps,
    draws,
    addFn: addLiquidVolume,
  });
  boundedMaxMapInto({
    target: out.vehicleTankLiquids,
    maps: summaries.map((s) => s.vehicleTankLiquids),
    caps,
    draws,
    addFn: addLiquidVolume,
  });
  boundedMaxMapInto({
    target: out.placedFurnitureCounts,
    maps: summaries.map((s) => s.placedFurnitureCounts),
    caps,
    draws,
    addFn: addFiniteCap,
  });
  boundedMaxMapInto({
    target: out.destructibleFurnitureCounts,
    maps: summaries.map((s) => s.destructibleFurnitureCounts),
    caps,
    draws,
    addFn: addFiniteCap,
  });
  boundedMaxMapInto({
    target: out.removableFurnitureCounts,
    maps: summaries.map((s) => s.removableFurnitureCounts),
    caps,
    draws,
    addFn: addFiniteCap,
  });
  boundedMaxMapInto({
    target: out.boardings,
    maps: summaries.map((s) => s.boardings),
    caps,
    draws,
    addFn: addFiniteCap,
  });
  boundedMaxDamagedItemsInto(out.damagedItems, summaries, caps, draws);
  boundedMaxDamagedFurnitureInto(out.damagedFurniture, summaries, caps, draws);
  return out;
};

const applyMarginalToWorld = (world: WorldSources, summary: MarginalSummary): void => {
  for (const [id, cap] of summary.items) {
    addFiniteCap(world.finiteItemCaps, id, cap);
  }
  for (const [liq, vol] of summary.liquids) {
    addLiquidVolume(world.liquidVolumeMicrolitres, liq, vol);
  }
  for (const [liq, vol] of summary.pourableLiquids) {
    addLiquidVolume(world.pourableLiquidVolumeMicrolitres, liq, vol);
  }
  for (const [liq, vol] of summary.vehicleTankLiquids) {
    addLiquidVolume(world.vehicleTankLiquidVolumeMicrolitres, liq, vol);
  }
  for (const [id, bins] of summary.damagedItems) {
    for (const bin of bins) {
      recordDamagedItemBin(world.damagedItemBins, id, bin);
    }
  }
  for (const [id, bins] of summary.damagedFurniture) {
    for (const bin of bins) {
      recordDamagedFurnitureBin(world.damagedFurnitureBins, id, bin.count, bin.wear);
    }
  }
  for (const [id, count] of summary.placedFurnitureCounts) {
    addFiniteCap(world.placedFurnitureCounts, id, count);
  }
  for (const [id, count] of summary.destructibleFurnitureCounts) {
    addFiniteCap(world.destructibleFurnitureCounts, id, count);
  }
  for (const [id, count] of summary.removableFurnitureCounts) {
    addFiniteCap(world.removableFurnitureCounts, id, count);
  }
  for (const [id, count] of summary.boardings) {
    addFiniteCap(world.placedBoardingCounts, id, count);
  }
};

const addBoundedCellCap = (current: number, delta: number): number =>
  current === Number.POSITIVE_INFINITY || delta === Number.POSITIVE_INFINITY
    ? Number.POSITIVE_INFINITY
    : Math.min(MAX_FINITE_CAP, current + delta);

const upsertWorldCellBin = (params: {
  readonly binsMap: Map<string, ConsumableCellBin[]>;
  readonly itemId: string;
  readonly count: number;
  readonly entry: ConsumableCellBin;
  readonly matches: (bin: ConsumableCellBin) => boolean;
}): void => {
  const { binsMap, itemId, count, entry, matches } = params;
  const list = binsMap.get(itemId) ?? [];
  const existing = list.find(matches);
  if (existing) {
    existing.count = addBoundedCellCap(existing.count, count);
    return;
  }
  list.push(entry);
  binsMap.set(itemId, list);
};

const cellBinConditionMatches = (params: {
  readonly bin: ConsumableCellBin;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}): boolean => {
  const { bin, condition, maxCondition, maxInclusive, conditionSupport } = params;
  const bMin = bin.condition ?? 1;
  const bMax = bin.maxCondition ?? bMin;
  const bInc = bin.maxInclusive !== false;
  const tMin = condition ?? 1;
  const tMax = maxCondition ?? tMin;
  const tInc = maxInclusive !== false;
  const normSup = normalizeConditionSupport(tMin, tMax, tInc, conditionSupport);
  return bMin === tMin && bMax === tMax && bInc === tInc && conditionSupportEquals(bin.conditionSupport, normSup);
};

const cellBinConditionFields = (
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
  const targetMax = maxCondition ?? condition;
  const keepMax = maxCondition !== undefined && maxCondition !== condition;
  const normSup = normalizeConditionSupport(condition, targetMax, maxInc, conditionSupport);
  return {
    condition,
    ...(keepMax ? { maxCondition } : {}),
    ...(maxInc ? {} : { maxInclusive: false }),
    ...(normSup ? { conditionSupport: normSup } : {}),
  };
};

const recordConsumableCellBin = (params: {
  readonly binsMap: Map<string, ConsumableCellBin[]>;
  readonly itemId: string;
  readonly count: number;
  readonly charge: number;
  readonly energyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly keepZero?: boolean | undefined;
}): void => {
  const {
    binsMap,
    itemId,
    count,
    charge,
    energyMicrojoules,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    keepZero = false,
  } = params;
  if (count <= 0) {
    return;
  }
  const boundedCount = count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, count);
  const condFields = cellBinConditionFields(condition, maxCondition, maxInclusive, conditionSupport);
  if (energyMicrojoules !== undefined) {
    const normalizedEnergy = Math.max(0, Math.floor(energyMicrojoules));
    if (!keepZero && normalizedEnergy <= 0) {
      return;
    }
    upsertWorldCellBin({
      binsMap,
      itemId,
      count,
      entry: {
        count: boundedCount,
        charge: normalizedEnergy === 0 ? 0 : charge,
        energyMicrojoules: normalizedEnergy,
        ...condFields,
      },
      matches: (bin) =>
        bin.energyMicrojoules === normalizedEnergy &&
        cellBinConditionMatches({ bin, condition, maxCondition, maxInclusive, conditionSupport }),
    });
    return;
  }
  if (!keepZero && charge <= 0) {
    return;
  }
  const normalizedCharge = Math.max(0, charge);
  upsertWorldCellBin({
    binsMap,
    itemId,
    count,
    entry: { count: boundedCount, charge: normalizedCharge, ...condFields },
    matches: (bin) =>
      bin.energyMicrojoules === undefined &&
      bin.charge === normalizedCharge &&
      cellBinConditionMatches({ bin, condition, maxCondition, maxInclusive, conditionSupport }),
  });
};

type ChargeQuantizeMode = 'fill' | 'fixedLoot';

const quantizeChargeForMode = (
  registry: Registry,
  itemId: string,
  clampedShare: number,
  chargeMode: ChargeQuantizeMode,
): number | undefined =>
  chargeMode === 'fixedLoot' ? undefined : quantizeBatteryFillShare(registry, itemId, clampedShare);

const noteConsumableFill = (
  registry: Registry,
  fills: Map<string, number>,
  itemId: string,
  shareOrOpts:
    | number
    | { readonly share?: number | undefined; readonly chargeMode?: ChargeQuantizeMode | undefined } = 1,
): void => {
  const consumable = registry.items.get(itemId)?.consumable;
  if (!consumable) {
    return;
  }
  const share = typeof shareOrOpts === 'number' ? shareOrOpts : (shareOrOpts.share ?? 1);
  const chargeMode: ChargeQuantizeMode = typeof shareOrOpts === 'number' ? 'fill' : (shareOrOpts.chargeMode ?? 'fill');
  const clamped = clampShare(share);
  const energyMicrojoules = quantizeChargeForMode(registry, itemId, clamped, chargeMode);
  const value =
    energyMicrojoules !== undefined && consumable.rechargeable
      ? energyMicrojoules / consumable.rechargeable.microjoulesPerCharge
      : clamped * consumable.capacity;
  const previous = fills.get(itemId);
  if (previous === undefined || value > previous) {
    fills.set(itemId, value);
  }
};

const addDirectConsumableCharge = (params: {
  readonly index: StaticReachabilityIndex;
  readonly charges: Map<string, number>;
  readonly cellBins?: Map<string, ConsumableCellBin[]> | undefined;
  readonly itemId: string;
  readonly count: number;
  readonly share?: number | undefined;
  readonly energyMicrojoules?: number | undefined;
  readonly chargeMode?: ChargeQuantizeMode | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}): void => {
  const {
    index,
    charges,
    cellBins,
    itemId,
    count,
    share = 1,
    energyMicrojoules: explicitEnergy,
    chargeMode = 'fill',
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
  } = params;
  const { registry } = index;
  const consumable = registry.items.get(itemId)?.consumable;
  if (!consumable || count <= 0) {
    return;
  }
  const clamped = clampShare(share);
  const energyMicrojoules =
    explicitEnergy === undefined ? quantizeChargeForMode(registry, itemId, clamped, chargeMode) : explicitEnergy;
  const perCopy =
    energyMicrojoules !== undefined && consumable.rechargeable
      ? energyMicrojoules / consumable.rechargeable.microjoulesPerCharge
      : clamped * consumable.capacity;
  const keepZero = Boolean(consumable.rechargeable) || index.furnitureAcceptingPart.has(itemId);
  if (perCopy <= 0 && !keepZero) {
    return;
  }
  if (cellBins) {
    recordConsumableCellBin({
      binsMap: cellBins,
      itemId,
      count,
      charge: perCopy,
      energyMicrojoules,
      condition,
      maxCondition,
      maxInclusive,
      conditionSupport,
      keepZero,
    });
  }
  if (perCopy <= 0) {
    return;
  }
  const delta = count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : perCopy * count;
  const prev = charges.get(itemId) ?? 0;
  if (prev === Number.POSITIVE_INFINITY) {
    return;
  }
  charges.set(itemId, delta === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : prev + delta);
};

const aftermathOddsKey = (odds: AftermathOdds | undefined): string => {
  if (!odds) {
    return '';
  }
  return Object.entries(odds)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
};

const transformBox = (
  box: { readonly pos: readonly [number, number, number]; readonly size: readonly [number, number, number] },
  frames: readonly TransformFrame[],
): { readonly pos: Vec3; readonly size: Vec3 } => {
  let pos: Vec3 = [box.pos[0], box.pos[1], box.pos[2]];
  let size: Vec3 = [box.size[0], box.size[1], box.size[2]];
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const frame = frames[i]!;
    const frameSize: Vec3 = [frame.size[0], frame.size[1], frame.size[2]];
    const [ax, az] = turned(frameSize, frame.turn, pos[0], pos[2]);
    const [bx, bz] = turned(frameSize, frame.turn, pos[0] + size[0] - 1, pos[2] + size[2] - 1);
    pos = [frame.origin[0] + Math.min(ax, bx), frame.origin[1] + pos[1], frame.origin[2] + Math.min(az, bz)];
    size = [Math.abs(bx - ax) + 1, size[1], Math.abs(bz - az) + 1];
  }
  return { pos, size };
};

const compileLeafDirect = (registry: Registry, id: string, style?: string): CompiledTemplate | undefined => {
  const template = registry.templates.get(id);
  if (template) {
    return compileTemplate(registry, template);
  }
  const piece = registry.mapPieces.get(id);
  if (!piece) {
    return undefined;
  }
  return compileMapPiece(registry, piece, style === undefined ? undefined : { seed: 0, siteId: '', style });
};

const resolveLeafSummary = (
  index: StaticReachabilityIndex,
  id: string,
  style: string | undefined,
  resolver: LeafSummaryResolver,
): TemplateSummary | undefined => {
  const localKey = `${id}\0${style ?? ''}`;
  if (resolver.localSummaries.has(localKey)) {
    return resolver.localSummaries.get(localKey);
  }
  let summary: TemplateSummary | undefined;
  if (resolver.reuse) {
    summary = resolver.reuse.run(index.registry, `reachability:leafSummary:${id}@${style ?? ''}`, (reading) => {
      const leaf = compileLeafDirect(reading, id, style);
      return leaf ? summarizeTemplateDirect(reading, leaf) : undefined;
    });
  } else {
    let leaf: CompiledTemplate | undefined;
    if (style === undefined && resolver.compiled?.has(id)) {
      leaf = resolver.compiled.get(id);
    } else {
      leaf = compileLeafDirect(index.registry, id, style);
      if (style === undefined) {
        resolver.compiled?.set(id, leaf);
      }
    }
    summary = leaf ? summarizeTemplate(index, leaf) : undefined;
  }
  resolver.localSummaries.set(localKey, summary);
  return summary;
};

interface TransformedPiece {
  readonly summary: TemplatePieceSummary;
  readonly pos: Vec3;
  readonly size: Vec3;
  readonly inheritedDepth?: CompiledTemplate['pieces'][number]['lootDepth'];
}

interface PlacementTreeGroup {
  readonly id: string;
  readonly variants: readonly PlacementTreeNode[];
}

interface PlacementTreeNode {
  readonly pieces: TransformedPiece[];
  readonly groundLoot: {
    readonly point: TemplateGroundLootSummary;
    readonly inheritedDepth?: CompiledTemplate['pieces'][number]['lootDepth'];
  }[];
  readonly vehicles: VehicleFittingSpec[];
  readonly spawns: TemplateSummary['spawns'][number][];
  readonly blocks: Set<string>;
  hasSolid: boolean;
  readonly childGroups: PlacementTreeGroup[];
}

const emptyPlacementTreeNode = (): PlacementTreeNode => ({
  pieces: [],
  groundLoot: [],
  vehicles: [],
  spawns: [],
  blocks: new Set(),
  hasSolid: false,
  childGroups: [],
});

const mergeDisjointTreeNode = (target: PlacementTreeNode, child: PlacementTreeNode): void => {
  target.pieces.push(...child.pieces);
  target.groundLoot.push(...child.groundLoot);
  target.vehicles.push(...child.vehicles);
  target.spawns.push(...child.spawns);
  for (const block of child.blocks) {
    target.blocks.add(block);
  }
  if (child.hasSolid) {
    target.hasSolid = true;
  }
  target.childGroups.push(...child.childGroups);
};

interface WalkTarget {
  readonly id: string;
  readonly style: string | undefined;
  readonly inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'];
  readonly activeOdds: AftermathOdds | undefined;
  readonly frames: readonly TransformFrame[];
}

const buildLeafTreeNode = (
  summary: TemplateSummary,
  inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'],
  frames: readonly TransformFrame[],
): PlacementTreeNode => {
  const out = emptyPlacementTreeNode();
  out.hasSolid = summary.hasSolid;
  for (const block of summary.blocks) {
    out.blocks.add(block);
  }
  for (const piece of summary.pieces) {
    const transformed = transformBox(piece, frames);
    out.pieces.push({ summary: piece, pos: transformed.pos, size: transformed.size, inheritedDepth });
  }
  for (const point of summary.groundLoot) {
    out.groundLoot.push({ point, inheritedDepth });
  }
  out.vehicles.push(...summary.vehicles);
  out.spawns.push(...summary.spawns);
  return out;
};

const refSizeOf = (registry: Registry, id: string): readonly [number, number, number] | undefined =>
  registry.mapPieces.get(id)?.size ?? registry.mapAssemblies.get(id)?.size ?? registry.templates.get(id)?.size;

/**
 * Walks a template, piece, or assembly tree preserving transformed root coordinates, styles, aftermath odds,
 * nested `lowerTiers` loot depth, and the exact tree of mutually exclusive multi-choice slots.
 */
const expandPlacementTree = (params: {
  readonly index: StaticReachabilityIndex;
  readonly rootId: string;
  readonly placementKey: string;
  readonly style?: string | undefined;
  readonly resolver: LeafSummaryResolver;
  readonly odds?: AftermathOdds | undefined;
}): PlacementTreeNode => {
  const { index, rootId, placementKey, style: rootStyle, resolver, odds: rootOdds } = params;
  const { registry } = index;
  const activeStack = new Set<string>();
  const slotCounter = { value: 0 };

  const expandSlot = (
    slot: NonNullable<ReturnType<Registry['mapAssemblies']['get']>>['slots'][number],
    target: WalkTarget,
    nextDepth: CompiledTemplate['pieces'][number]['lootDepth'],
    nextOdds: AftermathOdds | undefined,
  ): { readonly direct?: PlacementTreeNode; readonly group?: PlacementTreeGroup } => {
    const choiceResults: PlacementTreeNode[] = [];
    for (const choice of kitSlotChoices(registry, slot)) {
      if (aftermathWeight(registry, choice, nextOdds) <= 0) {
        continue;
      }
      const childSize = refSizeOf(registry, choice.ref.id);
      if (!childSize) {
        continue;
      }
      choiceResults.push(
        walk({
          id: choice.ref.id,
          style: choice.ref.style ?? target.style,
          inheritedDepth: nextDepth,
          activeOdds: nextOdds,
          frames: [...target.frames, { size: childSize, origin: slot.at, turn: slot.turn }],
        }),
      );
    }
    if (choiceResults.length === 0) {
      return {};
    }
    if (choiceResults.length === 1) {
      return { direct: choiceResults[0]! };
    }
    return {
      group: {
        id: `${placementKey}:slot:${nextCounterValue(slotCounter)}`,
        variants: choiceResults,
      },
    };
  };

  const populateAssemblyNode = (
    assembly: NonNullable<ReturnType<Registry['mapAssemblies']['get']>>,
    target: WalkTarget,
    nextDepth: WalkTarget['inheritedDepth'],
    nextOdds: AftermathOdds | undefined,
  ): PlacementTreeNode => {
    const out = emptyPlacementTreeNode();
    for (const slot of assembly.slots) {
      const expanded = expandSlot(slot, target, nextDepth, nextOdds);
      if (expanded.direct) {
        mergeDisjointTreeNode(out, expanded.direct);
      } else if (expanded.group) {
        out.childGroups.push(expanded.group);
      }
    }
    for (const join of assembly.joins) {
      const seamPiece = registry.mapPieces.get(join.seam.piece);
      if (!seamPiece) {
        continue;
      }
      mergeDisjointTreeNode(
        out,
        walk({
          id: join.seam.piece,
          style: target.style,
          inheritedDepth: nextDepth,
          activeOdds: nextOdds,
          frames: [...target.frames, { size: seamPiece.size, origin: join.seam.at, turn: join.seam.turn }],
        }),
      );
    }
    return out;
  };

  const walk = (target: WalkTarget): PlacementTreeNode => {
    if (activeStack.has(target.id)) {
      return emptyPlacementTreeNode();
    }
    const summary = resolveLeafSummary(index, target.id, target.style, resolver);
    if (summary) {
      return buildLeafTreeNode(summary, target.inheritedDepth, target.frames);
    }
    const assembly = registry.mapAssemblies.get(target.id);
    if (!assembly) {
      return emptyPlacementTreeNode();
    }
    activeStack.add(target.id);
    const nextDepth =
      assembly.lootContext.lowerTiers === true ? lootDepthOf(assembly.lootContext) : target.inheritedDepth;
    const nextOdds = innerAftermathOdds(target.activeOdds, assembly.aftermathOdds);
    const out = populateAssemblyNode(assembly, target, nextDepth, nextOdds);
    activeStack.delete(target.id);
    return out;
  };

  return walk({ id: rootId, style: rootStyle, inheritedDepth: undefined, activeOdds: rootOdds, frames: [] });
};

const rootLootContextOf = (registry: Registry, id: string): LootContext | undefined =>
  registry.templates.get(id)?.lootContext ??
  registry.mapAssemblies.get(id)?.lootContext ??
  registry.mapPieces.get(id)?.lootContext;

const rootApproachOf = (registry: Registry, id: string): Approach | undefined =>
  registry.templates.get(id)?.access?.approach ?? registry.mapAssemblies.get(id)?.access?.approach;

const contextKey = (ctx: LootContext): string =>
  `${ctx.usage.join(',')}|${ctx.tier}|${ctx.lowerTiers === true ? 1 : 0}|${ctx.abundance ?? ''}`;

const isNonBodyDoor = (def: FurnitureDef): boolean => Boolean(def.door && !(def.shape && def.container));

interface PieceRemovalStatus {
  readonly removable: boolean;
  /** Non-empty when removal requires first taking apart fastened piece(s) standing above. */
  readonly takeApartBlockers: readonly string[];
  /** Immediate `takeApart` blocker node indices (offset by `baseBlockerIdx`) gating this piece. */
  readonly blockerIds: readonly number[];
}

const boxesOverlapHorizontally = (
  a: { readonly pos: readonly [number, number, number]; readonly size: readonly [number, number, number] },
  b: { readonly pos: readonly [number, number, number]; readonly size: readonly [number, number, number] },
): boolean =>
  a.pos[0] < b.pos[0] + b.size[0] &&
  b.pos[0] < a.pos[0] + a.size[0] &&
  a.pos[2] < b.pos[2] + b.size[2] &&
  b.pos[2] < a.pos[2] + a.size[2];

interface StandingPieceBox {
  readonly furniture: string;
  readonly pos: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly fixed?: true | undefined;
  readonly essential?: true | undefined;
  readonly lockId?: string | undefined;
  readonly lockLocked?: boolean | undefined;
  readonly exclusiveChoices?: readonly ExclusiveTag[] | undefined;
}

const buildSupportGraph = (pieces: readonly StandingPieceBox[]): number[][] => {
  const n = pieces.length;
  const above: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i += 1) {
    const lower = pieces[i]!;
    const topY = lower.pos[1] + lower.size[1];
    for (let j = 0; j < n; j += 1) {
      if (i === j) {
        continue;
      }
      const upper = pieces[j]!;
      if (
        choicesCompatible(lower.exclusiveChoices, upper.exclusiveChoices) &&
        upper.pos[1] <= topY &&
        topY < upper.pos[1] + upper.size[1] &&
        boxesOverlapHorizontally(lower, upper)
      ) {
        above[i]!.push(j);
      }
    }
  }
  return above;
};

const classifyPieceClearMode = (registry: Registry, piece: StandingPieceBox): 'free' | 'takeApart' | 'stuck' => {
  const def = registry.furniture.get(piece.furniture);
  if (!def) {
    return 'stuck';
  }
  const liftable = piece.fixed !== true && liftableFurniture(def) && def.massKg !== undefined;
  if (piece.essential) {
    return liftable ? 'free' : 'stuck';
  }
  const ruinable = def.ruin !== undefined && !isNonBodyDoor(def);
  if (liftable || ruinable) {
    return 'free';
  }
  return def.takeApart?.yield === undefined ? 'stuck' : 'takeApart';
};

const collectAboveBlockerIndices = (
  aboveIndices: readonly number[],
  blockerIndicesFor: readonly (readonly number[])[],
  ownClearMode: readonly ('free' | 'takeApart' | 'stuck')[],
): number[] => {
  const seen = new Set<number>();
  const ordered: number[] = [];
  const push = (idx: number) => {
    if (!seen.has(idx)) {
      seen.add(idx);
      ordered.push(idx);
    }
  };
  for (const j of aboveIndices) {
    for (const upperIdx of blockerIndicesFor[j]!) {
      push(upperIdx);
    }
    if (ownClearMode[j] === 'takeApart') {
      push(j);
    }
  }
  return ordered;
};

const collectImmediateBlockerPieceIndices = (
  pieceIdx: number,
  above: readonly (readonly number[])[],
  ownClearMode: readonly ('free' | 'takeApart' | 'stuck')[],
): number[] => {
  const seen = new Set<number>();
  const visitedFree = new Set<number>();
  const stack = [...above[pieceIdx]!];
  while (stack.length > 0) {
    const j = stack.pop()!;
    if (ownClearMode[j] === 'takeApart') {
      seen.add(j);
    } else if (ownClearMode[j] === 'free' && !visitedFree.has(j)) {
      visitedFree.add(j);
      for (const k of above[j]!) {
        stack.push(k);
      }
    }
  }
  return [...seen].sort((a, b) => a - b);
};

/**
 * Evaluates `furnitureMove.ts#removalRefusal` support relationships over a placement's standing pieces:
 * a piece cannot be taken apart while a compatible un-clearable piece stands on its top layer (`pos[1] + size[1]`).
 * Returns per-piece removal statuses plus deduplicated `ConditionalBlockerNode` DAG entries preserving shared
 * blockers and independent sibling order.
 */
const evaluatePieceRemovability = (
  registry: Registry,
  pieces: readonly StandingPieceBox[],
  baseBlockerIdx = 0,
): { readonly statuses: PieceRemovalStatus[]; readonly blockers: ConditionalBlockerNode[] } => {
  const n = pieces.length;
  const above = buildSupportGraph(pieces);
  const ownClearMode = pieces.map((piece) => classifyPieceClearMode(registry, piece));

  const clearable = new Array<boolean>(n).fill(false);
  const blockerIndicesFor: number[][] = Array.from({ length: n }, () => []);
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (let i = 0; i < n; i += 1) {
      if (clearable[i] || ownClearMode[i] === 'stuck' || !above[i]!.every((j) => clearable[j])) {
        continue;
      }
      clearable[i] = true;
      blockerIndicesFor[i] = collectAboveBlockerIndices(above[i]!, blockerIndicesFor, ownClearMode);
      progressed = true;
    }
  }

  const neededBlockerPieces = new Set<number>();
  for (let i = 0; i < n; i += 1) {
    if (!above[i]!.every((j) => clearable[j])) {
      continue;
    }
    for (const bPiece of collectAboveBlockerIndices(above[i]!, blockerIndicesFor, ownClearMode)) {
      neededBlockerPieces.add(bPiece);
    }
  }
  const blockerPieceToGlobal = new Map<number, number>();
  const orderedBlockerPieces = [...neededBlockerPieces].sort((a, b) => a - b);
  for (let k = 0; k < orderedBlockerPieces.length; k += 1) {
    blockerPieceToGlobal.set(orderedBlockerPieces[k]!, baseBlockerIdx + k);
  }
  const blockers: ConditionalBlockerNode[] = orderedBlockerPieces.map((bPiece) => {
    const imm = collectImmediateBlockerPieceIndices(bPiece, above, ownClearMode);
    const aboveBlockers = imm.map((p) => blockerPieceToGlobal.get(p)!).filter((id) => id !== undefined);
    const piece = pieces[bPiece]!;
    return {
      furniture: piece.furniture,
      aboveBlockers,
      ...(piece.lockId === undefined
        ? {}
        : { lockId: piece.lockId, ...(piece.lockLocked ? { lockLocked: true } : {}) }),
      ...(piece.exclusiveChoices && piece.exclusiveChoices.length > 0
        ? { exclusiveChoices: piece.exclusiveChoices }
        : {}),
    };
  });

  const statuses = pieces.map((_, i): PieceRemovalStatus => {
    if (!above[i]!.every((j) => clearable[j])) {
      return { removable: false, takeApartBlockers: [], blockerIds: [] };
    }
    const transitive = collectAboveBlockerIndices(above[i]!, blockerIndicesFor, ownClearMode);
    const immediate = collectImmediateBlockerPieceIndices(i, above, ownClearMode);
    return {
      removable: true,
      takeApartBlockers: transitive.map((idx) => pieces[idx]!.furniture),
      blockerIds: immediate.map((idx) => blockerPieceToGlobal.get(idx)!).filter((id) => id !== undefined),
    };
  });
  return { statuses, blockers };
};

const createWorldAccumulator = (): WorldSources => {
  const conditionalBlockers: ConditionalBlockerNode[] = [];
  return {
    found: new Set(),
    placed: new Set(),
    rolled: new Set(),
    pristineItems: new Set(),
    replenishingItems: new Set(),
    replenishingPristineItems: new Set(),
    replenishingEmptyVessels: new Set(),
    replenishingServiceableEmptyVessels: new Set(),
    replenishingFilledPourableVessels: new Map(),
    directEmptyVesselCounts: new Map(),
    directServiceableEmptyVesselCounts: new Map(),
    finiteItemCaps: new Map(),
    directFiniteItemCaps: new Map(),
    directPristineItemCaps: new Map(),
    directConsumableCharge: new Map(),
    directConsumableCellBins: new Map(),
    damagedItemBins: new Map(),
    directDamagedItemBins: new Map(),
    damagedFurnitureBins: new Map(),
    directDamagedFurnitureBins: new Map(),
    filledLiquids: new Set(),
    replenishingLiquids: new Set(),
    replenishingPourableLiquids: new Set(),
    liquidVolumeMicrolitres: new Map(),
    directLiquidVolumeMicrolitres: new Map(),
    pourableLiquidVolumeMicrolitres: new Map(),
    directPourableLiquidVolumeMicrolitres: new Map(),
    directFinitePourableLiquidVolumeMicrolitres: new Map(),
    vehicleTankLiquidVolumeMicrolitres: new Map(),
    directVehicleTankLiquidVolumeMicrolitres: new Map(),
    sealedFilledVessels: new Map(),
    directSealedFilledVessels: new Map(),
    brokenFilledVessels: new Map(),
    directBrokenFilledVessels: new Map(),
    embeddedCraftedDonors: new Map(),
    directEmbeddedCraftedDonors: new Map(),
    maxConsumableFill: new Map(),
    startCaseItems: new Set(),
    startCartridges: new Set(),
    placedFurniture: new Set(),
    destructibleFurnitureCounts: new Map(),
    directDestructibleFurnitureCounts: new Map(),
    placedFurnitureCounts: new Map(),
    directPlacedFurnitureCounts: new Map(),
    removableFurnitureCounts: new Map(),
    directRemovableFurnitureCounts: new Map(),
    conditionallyRemovableFurniture: [],
    conditionalBlockers,
    placedBoardings: new Set(),
    placedBoardingCounts: new Map(),
    directPlacedBoardingCounts: new Map(),
    placedDoorLocks: new Set(),
    directPlacedDoorLocks: new Set(),
    placedDoorLockFurniture: new Map(),
    placedLockedDoorFurniture: new Set(),
    directPlacedLockedDoorFurniture: new Set(),
    directPlacedLockedDoorFurnitureCounts: new Map(),
    directPlacedLockedKeyedDoorCounts: new Map(),
    placedUnlockedKeyedDoors: new Set(),
    directPlacedUnlockedKeyedDoors: new Set(),
    directPlacedUnlockedKeyedDoorCounts: new Map(),
    directFixedKeyedDoorCounts: new Map(),
    filledVesselLiquids: new Map(),
    placedBlocks: new Set(),
    directPlacedBlocks: new Set(),
    powerWorld: {
      nodes: [],
      wiredGrids: new Set(),
      wiredGridChoices: new Map(),
      exclusiveResourceGroups: new Map(),
      conditionalBlockers,
    },
    lootRollBudgets: new Map(),
    placementChoiceGroups: new Map(),
    vehicles: [],
    vehicleIdxBySpecKey: new Map(),
    unprovenVehicleDraws: new Set(),
    wreckDrawVisits: 0,
    actorTypes: new Set(),
    directActorTypes: new Set(),
    directActorDamageCounts: new Map(),
    replenishingActors: new Set(),
    hasActors: false,
    hasHostileActors: false,
    hasSolidWorld: false,
    hasFires: false,
  };
};

const registerLootBudget = (world: WorldSources, budget: LootRollBudget, addedInitialRolls: number): void => {
  const existing = world.lootRollBudgets.get(budget.id);
  if (existing) {
    existing.initialRolls = Math.min(MAX_FINITE_CAP, existing.initialRolls + addedInitialRolls);
    return;
  }
  world.lootRollBudgets.set(budget.id, {
    id: budget.id,
    initialRolls: Math.min(MAX_FINITE_CAP, addedInitialRolls),
    options: budget.options,
  });
};

const recordDirectItemAndCharge = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly itemId: string;
  readonly effectiveCap: number;
  readonly pristineCap: number;
  readonly chargeShare?: number | undefined;
  readonly chargeMode?: ChargeQuantizeMode | undefined;
  readonly condFields: ReturnType<typeof cellBinConditionFields>;
  readonly alsoFiniteCaps: boolean;
}): void => {
  const { index, world, itemId, effectiveCap, pristineCap, chargeShare, chargeMode, condFields, alsoFiniteCaps } =
    params;
  if (alsoFiniteCaps) {
    addFiniteCap(world.finiteItemCaps, itemId, effectiveCap);
  }
  addFiniteCap(world.directFiniteItemCaps, itemId, effectiveCap);
  if (pristineCap > 0) {
    addFiniteCap(world.directPristineItemCaps, itemId, pristineCap);
  }
  addDirectConsumableCharge({
    index,
    charges: world.directConsumableCharge,
    cellBins: world.directConsumableCellBins,
    itemId,
    count: effectiveCap,
    share: chargeShare,
    chargeMode,
    ...condFields,
  });
};

const pushVariantItemStock = (params: {
  readonly registry: Registry;
  readonly variant: MutableVariantDelta;
  readonly itemId: string;
  readonly effectiveCap: number;
  readonly chargeShare?: number | undefined;
  readonly chargeMode?: ChargeQuantizeMode | undefined;
  readonly condFields: ReturnType<typeof cellBinConditionFields>;
}): void => {
  const { registry, variant, itemId, effectiveCap, chargeShare, chargeMode, condFields } = params;
  variant.items.push({
    item: itemId,
    count: effectiveCap,
    ...(chargeShare === undefined ? {} : { chargeShare }),
    ...(chargeMode === 'fixedLoot' ? { rawCharge: true } : {}),
    ...condFields,
  });
  if (isCableItem(registry, itemId)) {
    variant.cableCount = Math.min(MAX_FINITE_CAP, variant.cableCount + effectiveCap);
  }
};

const recordItemStockAvailability = (params: {
  readonly world: WorldSources;
  readonly itemId: string;
  readonly cap: number;
  readonly channel: 'placed' | 'rolled';
  readonly replenishing?: boolean | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
}): { readonly effectiveCap: number; readonly pristineCap: number } => {
  const { world, itemId, cap, channel, replenishing, condition, maxCondition, maxInclusive } = params;
  (channel === 'placed' ? world.placed : world.rolled).add(itemId);
  const canBePristine = (maxCondition ?? condition ?? 1) >= 1 && maxInclusive !== false;
  const strictlyPristine = (condition ?? 1) >= 1 && maxInclusive !== false;
  if (canBePristine) {
    world.pristineItems.add(itemId);
  }
  const effectiveCap = replenishing ? Number.POSITIVE_INFINITY : cap;
  if (replenishing) {
    world.replenishingItems.add(itemId);
    if (canBePristine) {
      world.replenishingPristineItems.add(itemId);
    }
  }
  const pristineCap = strictlyPristine || (replenishing && canBePristine) ? effectiveCap : 0;
  return { effectiveCap, pristineCap };
};

const recordItemStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly itemId: string;
  readonly cap: number;
  readonly channel: 'placed' | 'rolled';
  readonly replenishing?: boolean | undefined;
  readonly chargeShare?: number | undefined;
  readonly chargeMode?: ChargeQuantizeMode | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const {
    index,
    world,
    itemId,
    cap,
    channel,
    replenishing,
    chargeShare,
    chargeMode,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    target,
  } = params;
  const { effectiveCap, pristineCap } = recordItemStockAvailability({
    world,
    itemId,
    cap,
    channel,
    replenishing,
    condition,
    maxCondition,
    maxInclusive,
  });
  const condFields = cellBinConditionFields(condition, maxCondition, maxInclusive, conditionSupport);
  if (!target) {
    recordDirectItemAndCharge({
      index,
      world,
      itemId,
      effectiveCap,
      pristineCap,
      chargeShare,
      chargeMode,
      condFields,
      alsoFiniteCaps: true,
    });
    return;
  }
  addFiniteCap(target.marginal.items, itemId, effectiveCap);
  if (target.variant && !replenishing) {
    pushVariantItemStock({
      registry: index.registry,
      variant: target.variant,
      itemId,
      effectiveCap,
      chargeShare,
      chargeMode,
      condFields,
    });
    return;
  }
  recordDirectItemAndCharge({
    index,
    world,
    itemId,
    effectiveCap,
    pristineCap,
    chargeShare,
    chargeMode,
    condFields,
    alsoFiniteCaps: false,
  });
};

const recordLiquidStock = (params: {
  readonly world: WorldSources;
  readonly liquid: string;
  readonly microlitres: number;
  readonly source: 'pourable' | 'vehicleTank' | 'sealed';
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { world, liquid, microlitres, source, replenishing, target } = params;
  if (microlitres <= 0) {
    return;
  }
  world.filledLiquids.add(liquid);
  if (replenishing) {
    world.replenishingLiquids.add(liquid);
    if (source === 'pourable') {
      world.replenishingPourableLiquids.add(liquid);
    }
  }
  const effective = replenishing ? Number.POSITIVE_INFINITY : microlitres;
  const recordBucket = (
    worldMarginal: Map<string, number>,
    worldDirect: Map<string, number>,
    targetMarginal: Map<string, number> | undefined,
    variantList: { readonly liquid: string; readonly volumeMicrolitres: number }[] | undefined,
  ): void => {
    if (target) {
      addLiquidVolume(targetMarginal!, liquid, effective);
      if (target.variant && !replenishing) {
        variantList!.push({ liquid, volumeMicrolitres: effective });
        return;
      }
      addLiquidVolume(worldDirect, liquid, effective);
      return;
    }
    addLiquidVolume(worldMarginal, liquid, effective);
    addLiquidVolume(worldDirect, liquid, effective);
  };
  recordBucket(
    world.liquidVolumeMicrolitres,
    world.directLiquidVolumeMicrolitres,
    target?.marginal.liquids,
    target?.variant?.liquids,
  );
  if (source === 'pourable') {
    recordBucket(
      world.pourableLiquidVolumeMicrolitres,
      world.directPourableLiquidVolumeMicrolitres,
      target?.marginal.pourableLiquids,
      target?.variant?.pourableLiquids,
    );
    if (!replenishing && Number.isFinite(microlitres) && !target?.variant) {
      addLiquidVolume(world.directFinitePourableLiquidVolumeMicrolitres, liquid, microlitres);
    }
  } else if (source === 'vehicleTank') {
    recordBucket(
      world.vehicleTankLiquidVolumeMicrolitres,
      world.directVehicleTankLiquidVolumeMicrolitres,
      target?.marginal.vehicleTankLiquids,
      target?.variant?.vehicleTankLiquids,
    );
  }
};

const addBrokenFilledVesselEntry = (
  map: Map<string, BrokenFilledVesselEntry[]>,
  entry: BrokenFilledVesselEntry,
): void => {
  if (entry.count <= 0 || entry.volumeMicrolitres <= 0) {
    return;
  }
  let list = map.get(entry.item);
  if (!list) {
    list = [];
    map.set(entry.item, list);
  }
  const existing = list.find((e) => e.liquid === entry.liquid && e.volumeMicrolitres === entry.volumeMicrolitres);
  if (existing) {
    (existing as { count: number }).count =
      existing.count === Number.POSITIVE_INFINITY || entry.count === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_FINITE_CAP, existing.count + entry.count);
    return;
  }
  list.push({ ...entry });
};

const recordBrokenFilledVessel = (params: {
  readonly world: WorldSources;
  readonly itemId: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly count: number;
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { world, itemId, liquid, volumeMicrolitres, count, replenishing, target } = params;
  if (count <= 0 || volumeMicrolitres <= 0) {
    return;
  }
  const effCount = replenishing ? Number.POSITIVE_INFINITY : count;
  const entry: BrokenFilledVesselEntry = { item: itemId, liquid, volumeMicrolitres, count: effCount };
  addBrokenFilledVesselEntry(world.brokenFilledVessels, entry);
  if (target?.variant && !replenishing) {
    target.variant.brokenFilledVessels.push(entry);
    return;
  }
  addBrokenFilledVesselEntry(world.directBrokenFilledVessels, entry);
};

const recordSealedFilledVessel = (params: {
  readonly world: WorldSources;
  readonly itemId: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly count: number;
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { world, itemId, liquid, volumeMicrolitres, count, replenishing, target } = params;
  if (count <= 0 || volumeMicrolitres <= 0) {
    return;
  }
  const effCount = replenishing ? Number.POSITIVE_INFINITY : count;
  const entry: SealedFilledVesselEntry = { item: itemId, liquid, volumeMicrolitres, count: effCount };
  addBrokenFilledVesselEntry(world.sealedFilledVessels, entry);
  if (target?.variant && !replenishing) {
    target.variant.sealedFilledVessels.push(entry);
    return;
  }
  addBrokenFilledVesselEntry(world.directSealedFilledVessels, entry);
};

const recordFilledVesselLiquid = (world: WorldSources, itemId: string, liquid: string): void => {
  let set = world.filledVesselLiquids.get(itemId);
  if (!set) {
    set = new Set();
    world.filledVesselLiquids.set(itemId, set);
  }
  set.add(liquid);
};

const addReplenishingFilledPourableEntry = (
  map: Map<string, ReplenishingFilledPourableEntry[]>,
  entry: ReplenishingFilledPourableEntry,
): void => {
  if (entry.volumeMicrolitres <= 0) {
    return;
  }
  let list = map.get(entry.item);
  if (!list) {
    list = [];
    map.set(entry.item, list);
  }
  if (!list.some((e) => e.liquid === entry.liquid && e.volumeMicrolitres === entry.volumeMicrolitres)) {
    list.push({ ...entry });
  }
};

/**
 * A replenishing serviceable pourable vessel spawning partially full can pour one copy into
 * other unbounded copies of itself (`liquids.ts`, `planLiquidTransfer`), producing unbounded
 * empty copies with no external sink.
 */
const canReplenishingPourableSelfConsolidate = (
  vessel: NonNullable<ItemDef['vessel']>,
  liquid: string,
  volumeMicrolitres: number,
): boolean =>
  vessel.pour !== undefined &&
  volumeMicrolitres > 0 &&
  volumeMicrolitres < vessel.capacityMicrolitres - EPSILON &&
  (vessel.accepts === 'any' || vessel.accepts.includes(liquid));

const recordReplenishingEmptyVessel = (world: WorldSources, itemId: string, serviceable: boolean): void => {
  world.replenishingEmptyVessels.add(itemId);
  if (serviceable) {
    world.replenishingServiceableEmptyVessels.add(itemId);
  }
};

const addVariantEmptyVessel = (
  list: { readonly item: string; readonly count: number; readonly serviceable: boolean }[],
  item: string,
  count: number,
  serviceable: boolean,
): void => {
  if (count <= 0) {
    return;
  }
  const idx = list.findIndex((entry) => entry.item === item && entry.serviceable === serviceable);
  if (idx >= 0) {
    const prev = list[idx]!;
    list[idx] = { item, count: Math.min(MAX_FINITE_CAP, prev.count + count), serviceable };
  } else {
    list.push({ item, count, serviceable });
  }
};

const recordEmptyVessel = (params: {
  readonly world: WorldSources;
  readonly itemId: string;
  readonly count: number;
  readonly serviceable: boolean;
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { world, itemId, count, serviceable, replenishing, target } = params;
  if (count <= 0) {
    return;
  }
  if (replenishing) {
    recordReplenishingEmptyVessel(world, itemId, serviceable);
    return;
  }
  if (target?.variant) {
    addVariantEmptyVessel(target.variant.emptyVessels, itemId, count, serviceable);
  } else if (!target) {
    addFiniteCap(world.directEmptyVesselCounts, itemId, count);
    if (serviceable) {
      addFiniteCap(world.directServiceableEmptyVesselCounts, itemId, count);
    }
  }
};

const recordReplenishingPourableInitialLiquid = (
  world: WorldSources,
  vessel: NonNullable<ItemDef['vessel']>,
  itemId: string,
  liq: { readonly liquid: string; readonly volumeMicrolitres: number },
): void => {
  if (canReplenishingPourableSelfConsolidate(vessel, liq.liquid, liq.volumeMicrolitres)) {
    recordReplenishingEmptyVessel(world, itemId, true);
  } else {
    addReplenishingFilledPourableEntry(world.replenishingFilledPourableVessels, {
      item: itemId,
      liquid: liq.liquid,
      volumeMicrolitres: liq.volumeMicrolitres,
    });
  }
};

const recordVesselInitialLiquid = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly itemId: string;
  readonly count: number;
  readonly fillShare?: number | readonly [number, number] | undefined;
  readonly condition?: number | undefined;
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { registry, world, itemId, count, fillShare, condition, replenishing, target } = params;
  const vessel = count > 0 ? registry.items.get(itemId)?.vessel : undefined;
  if (!vessel) {
    return;
  }
  const liq = vesselInitialLiquidForFill(registry, itemId, fillShare);
  if (!liq) {
    recordEmptyVessel({
      world,
      itemId,
      count,
      serviceable: condition === undefined || condition > 0,
      replenishing,
      target,
    });
    return;
  }
  if (condition !== undefined && condition <= 0) {
    recordBrokenFilledVessel({
      world,
      itemId,
      liquid: liq.liquid,
      volumeMicrolitres: liq.volumeMicrolitres,
      count,
      replenishing,
      target,
    });
    return;
  }
  recordFilledVesselLiquid(world, itemId, liq.liquid);
  if (vessel.pour === undefined) {
    recordSealedFilledVessel({
      world,
      itemId,
      liquid: liq.liquid,
      volumeMicrolitres: liq.volumeMicrolitres,
      count,
      replenishing,
      target,
    });
  } else if (replenishing) {
    recordReplenishingPourableInitialLiquid(world, vessel, itemId, liq);
  }
  const total =
    replenishing || count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : liq.volumeMicrolitres * count;
  recordLiquidStock({
    world,
    liquid: liq.liquid,
    microlitres: total,
    source: vessel.pour === undefined ? 'sealed' : 'pourable',
    replenishing,
    target,
  });
};

const addDefaultFitted = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly itemId: string;
  readonly count: number;
  readonly skipSlots?: ReadonlySet<string> | undefined;
  readonly chargeShare?: number | undefined;
  readonly chargeMode?: ChargeQuantizeMode | undefined;
  readonly replenishing?: boolean | undefined;
  readonly channel: 'placed' | 'rolled';
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, itemId, count, skipSlots, chargeShare, chargeMode, replenishing, channel, target } = params;
  const { registry } = index;
  const def = registry.items.get(itemId);
  if (!def) {
    return;
  }
  for (const fitted of defaultFittedForItem(index, itemId)) {
    if (skipSlots?.has(fitted.slot)) {
      continue;
    }
    recordItemStock({
      index,
      world,
      itemId: fitted.item,
      cap: count,
      channel,
      replenishing,
      chargeShare: chargeShare ?? 1,
      chargeMode,
      target,
    });
    noteConsumableFill(registry, world.maxConsumableFill, fitted.item, {
      share: chargeShare ?? 1,
      chargeMode,
    });
  }
  const comesWith = def.consumableSlot?.comesWith;
  if (comesWith !== undefined && !skipSlots?.has(CONSUMABLE_SLOT)) {
    recordItemStock({
      index,
      world,
      itemId: comesWith,
      cap: count,
      channel,
      replenishing,
      chargeShare: chargeShare ?? 1,
      chargeMode,
      target,
    });
    noteConsumableFill(registry, world.maxConsumableFill, comesWith, {
      share: chargeShare ?? 1,
      chargeMode,
    });
  }
};

const resolveHolderUnitCount = (
  def: NonNullable<ReturnType<Registry['items']['get']>>,
  holder: string | undefined,
  fill: number | undefined,
): number => {
  if (holder === undefined || !def.packaging) {
    return 1;
  }
  if (fill === undefined) {
    return def.packaging.count;
  }
  return Math.max(1, Math.round(fill * def.packaging.count));
};

const buildEntryMagazineCartridges = (params: {
  readonly registry: Registry;
  readonly itemId: string;
  readonly table: NonNullable<ReturnType<Registry['loot']['get']>>;
  readonly entryId: string;
  readonly rawEntryCount: number;
  readonly magSpread: readonly [number, number] | undefined;
  readonly budgetKeyPrefix: string;
  readonly subBudgets: Map<string, LootRollBudget>;
}): {
  readonly cartridges: Map<string, number>;
  readonly directCartridgeItems: LootRollOptionItem[];
  readonly subRolls: { readonly budgetId: string; readonly count: number }[];
} => {
  const { registry, itemId, table, entryId, rawEntryCount, magSpread, budgetKeyPrefix, subBudgets } = params;
  const cartridges = new Map<string, number>();
  const directCartridgeItems: LootRollOptionItem[] = [];
  const subRolls: { readonly budgetId: string; readonly count: number }[] = [];
  const spec = magazineSpec(registry, itemId);
  if (!(spec && magSpread)) {
    return { cartridges, directCartridgeItems, subRolls };
  }
  const maxLoad = Math.round(magSpread[1] * spec.capacity);
  if (maxLoad <= 0) {
    return { cartridges, directCartridgeItems, subRolls };
  }
  const eligible = (table.cartridgeOdds ?? []).filter(
    (odd) => odd.weight > 0 && registry.items.get(odd.item)?.ammo?.calibre === spec.calibre,
  );
  if (eligible.length === 0) {
    return { cartridges, directCartridgeItems, subRolls };
  }
  const cap = Math.min(MAX_FINITE_CAP, rawEntryCount * maxLoad);
  for (const odd of eligible) {
    maxFiniteCap(cartridges, odd.item, cap);
  }
  if (eligible.length === 1) {
    directCartridgeItems.push({ item: eligible[0]!.item, count: cap });
  } else {
    const magBudgetId = `${budgetKeyPrefix}#mag:${entryId}`;
    if (!subBudgets.has(magBudgetId)) {
      subBudgets.set(magBudgetId, {
        id: magBudgetId,
        initialRolls: 0,
        options: eligible.map((odd) => ({
          items: [{ item: odd.item, count: 1 }],
          liquids: [],
          damagedItems: [],
          subRolls: [],
        })),
      });
    }
    subRolls.push({ budgetId: magBudgetId, count: cap });
  }
  return { cartridges, directCartridgeItems, subRolls };
};

const maxBrokenFilledVesselEntry = (
  map: Map<string, BrokenFilledVesselEntry[]>,
  entry: BrokenFilledVesselEntry,
): void => {
  if (entry.count <= 0 || entry.volumeMicrolitres <= 0) {
    return;
  }
  let list = map.get(entry.item);
  if (!list) {
    list = [];
    map.set(entry.item, list);
  }
  const existing = list.find((e) => e.liquid === entry.liquid && e.volumeMicrolitres === entry.volumeMicrolitres);
  if (existing) {
    (existing as { count: number }).count = Math.max(existing.count, entry.count);
    return;
  }
  list.push({ ...entry });
};

interface SingleEntryOutcome {
  readonly marginalItems: Map<string, number>;
  readonly pristineItems: Set<string>;
  readonly marginalDamagedItems: Map<string, DamagedItemBin[]>;
  readonly marginalHolders: Map<string, number>;
  readonly marginalCartridges: Map<string, number>;
  readonly marginalLiquids: Map<string, number>;
  readonly marginalPourableLiquids: Map<string, number>;
  readonly marginalSealedFilledVessels: Map<string, SealedFilledVesselEntry[]>;
  readonly marginalBrokenFilledVessels: Map<string, BrokenFilledVesselEntry[]>;
  readonly options: readonly LootRollOption[];
}

/**
 * Exact inclusive hundredths bounds `[min, max]` produced by `loot.ts`, `rollOnce`:
 * `Math.round(rng.range(low, high) * 100) / 100`, where `rng.range(low, high)` is half-open `[low, high)`.
 */
const roundedLootConditionBounds = ([low, high]: readonly [number, number]): readonly [number, number] => {
  const minRounded = Math.round(low * 100) / 100;
  if (high <= low) {
    return [minRounded, minRounded];
  }
  const maxDraw = low + MAX_RNG_NEXT * (high - low);
  const maxRounded = Math.round(maxDraw * 100) / 100;
  return [minRounded, Math.max(minRounded, maxRounded)];
};

const recordLootEntryCondition = (params: {
  readonly itemId: string;
  readonly perRollUnits: number;
  readonly condition: readonly [number, number] | undefined;
  readonly pristineItems: Set<string>;
  readonly marginalDamagedItems: Map<string, DamagedItemBin[]>;
  readonly optionDamaged: {
    readonly item: string;
    readonly count: number;
    readonly condition: number;
    readonly maxCondition?: number | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
  }[];
}): void => {
  const { itemId, perRollUnits, condition, pristineItems, marginalDamagedItems, optionDamaged } = params;
  if (condition === undefined) {
    pristineItems.add(itemId);
    return;
  }
  const [minCond, maxCond] = condition;
  const conditionSupport: ConditionSupport | undefined = minCond < maxCond ? { kind: 'hundredths' } : undefined;
  if (maxCond >= 1) {
    pristineItems.add(itemId);
  }
  if (minCond < 1) {
    recordDamagedItemBin(marginalDamagedItems, itemId, {
      count: perRollUnits,
      condition: minCond,
      maxCondition: maxCond,
      conditionSupport,
    });
    optionDamaged.push({
      item: itemId,
      count: perRollUnits,
      condition: minCond,
      ...(maxCond === minCond ? {} : { maxCondition: maxCond }),
      ...(conditionSupport ? { conditionSupport } : {}),
    });
  }
};

const lootEntryConditionFields = (
  roundedCondition: readonly [number, number] | undefined,
): ReturnType<typeof cellBinConditionFields> => {
  if (roundedCondition === undefined) {
    return {};
  }
  const support: ConditionSupport | undefined =
    roundedCondition[0] < roundedCondition[1] ? { kind: 'hundredths' } : undefined;
  return cellBinConditionFields(roundedCondition[0], roundedCondition[1], true, support);
};

const buildSharedConditionRolledOption = (params: {
  readonly itemId: string;
  readonly perRollUnits: number;
  readonly cond: number;
  readonly tailItems: readonly LootRollOptionItem[];
  readonly optionLiquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly optionPourableLiquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly optionSealedFilledVessels: readonly SealedFilledVesselEntry[];
  readonly optionBrokenFilledVessels: readonly BrokenFilledVesselEntry[];
  readonly subRolls: readonly { readonly budgetId: string; readonly count: number }[];
}): LootRollOption => {
  const {
    itemId,
    perRollUnits,
    cond,
    tailItems,
    optionLiquids,
    optionPourableLiquids,
    optionSealedFilledVessels,
    optionBrokenFilledVessels,
    subRolls,
  } = params;
  let brokenEntries: readonly BrokenFilledVesselEntry[] | undefined;
  if (cond <= 0 && (optionBrokenFilledVessels.length > 0 || optionLiquids.length > 0)) {
    brokenEntries =
      optionBrokenFilledVessels.length > 0
        ? optionBrokenFilledVessels
        : optionLiquids.map((l) => ({
            item: itemId,
            liquid: l.liquid,
            volumeMicrolitres: l.volumeMicrolitres / perRollUnits,
            count: perRollUnits,
          }));
  }
  return {
    items: [
      { item: itemId, count: perRollUnits, chargeShare: 1, ...cellBinConditionFields(cond, cond, true) },
      ...tailItems,
    ],
    liquids: cond > 0 ? optionLiquids : [],
    ...(cond > 0 && optionPourableLiquids.length > 0 ? { pourableLiquids: optionPourableLiquids } : {}),
    ...(cond > 0 && optionSealedFilledVessels.length > 0 ? { sealedFilledVessels: optionSealedFilledVessels } : {}),
    ...(brokenEntries ? { brokenFilledVessels: brokenEntries } : {}),
    damagedItems: cond < 1 ? [{ item: itemId, count: perRollUnits, condition: cond }] : [],
    subRolls,
  };
};

const buildSingleLootEntryOptions = (params: {
  readonly index: StaticReachabilityIndex;
  readonly itemId: string;
  readonly perRollUnits: number;
  readonly roundedCondition: readonly [number, number] | undefined;
  readonly entryCondFields: ReturnType<typeof cellBinConditionFields>;
  readonly tailItems: readonly LootRollOptionItem[];
  readonly optionLiquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly optionPourableLiquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly optionSealedFilledVessels: readonly SealedFilledVesselEntry[];
  readonly optionBrokenFilledVessels: readonly BrokenFilledVesselEntry[];
  readonly optionDamaged: readonly {
    readonly item: string;
    readonly count: number;
    readonly condition: number;
    readonly maxCondition?: number | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
  }[];
  readonly subRolls: readonly { readonly budgetId: string; readonly count: number }[];
}): readonly LootRollOption[] => {
  const {
    index,
    itemId,
    perRollUnits,
    roundedCondition,
    entryCondFields,
    tailItems,
    optionLiquids,
    optionPourableLiquids,
    optionSealedFilledVessels,
    optionBrokenFilledVessels,
    optionDamaged,
    subRolls,
  } = params;
  const sharedConds =
    perRollUnits > 1 && roundedCondition !== undefined
      ? sharedLootRollConditionCandidates(index, itemId, roundedCondition[0], roundedCondition[1])
      : undefined;
  if (sharedConds === undefined) {
    return [
      {
        items: [{ item: itemId, count: perRollUnits, chargeShare: 1, ...entryCondFields }, ...tailItems],
        liquids: optionLiquids,
        ...(optionPourableLiquids.length > 0 ? { pourableLiquids: optionPourableLiquids } : {}),
        ...(optionSealedFilledVessels.length > 0 ? { sealedFilledVessels: optionSealedFilledVessels } : {}),
        ...(optionBrokenFilledVessels.length > 0 ? { brokenFilledVessels: optionBrokenFilledVessels } : {}),
        damagedItems: optionDamaged,
        subRolls,
      },
    ];
  }
  return sharedConds.map((cond) =>
    buildSharedConditionRolledOption({
      itemId,
      perRollUnits,
      cond,
      tailItems,
      optionLiquids,
      optionPourableLiquids,
      optionSealedFilledVessels,
      optionBrokenFilledVessels,
      subRolls,
    }),
  );
};

const recordRolledVesselContents = (params: {
  readonly itemId: string;
  readonly itemDef: ItemDef | undefined;
  readonly perRollUnits: number;
  readonly roundedCondition: readonly [number, number] | undefined;
  readonly marginalLiquids: Map<string, number>;
  readonly optionLiquids: { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly marginalPourableLiquids: Map<string, number>;
  readonly optionPourableLiquids: { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly marginalSealedFilledVessels: Map<string, SealedFilledVesselEntry[]>;
  readonly optionSealedFilledVessels: SealedFilledVesselEntry[];
  readonly marginalBrokenFilledVessels: Map<string, BrokenFilledVesselEntry[]>;
  readonly optionBrokenFilledVessels: BrokenFilledVesselEntry[];
}): void => {
  const {
    itemId,
    itemDef,
    perRollUnits,
    roundedCondition,
    marginalLiquids,
    optionLiquids,
    marginalPourableLiquids,
    optionPourableLiquids,
    marginalSealedFilledVessels,
    optionSealedFilledVessels,
    marginalBrokenFilledVessels,
    optionBrokenFilledVessels,
  } = params;
  const rolledInit = itemDef?.vessel?.initialContents;
  if (!(rolledInit?.kind === 'filled' && rolledInit.volumeMicrolitres > 0)) {
    return;
  }
  const minRolledCond = roundedCondition === undefined ? 1 : roundedCondition[0];
  const maxRolledCond = roundedCondition === undefined ? 1 : roundedCondition[1];
  const isPourable = itemDef?.vessel?.pour !== undefined;
  if (maxRolledCond > 0) {
    const vol = rolledInit.volumeMicrolitres * perRollUnits;
    addLiquidVolume(marginalLiquids, rolledInit.liquid, vol);
    optionLiquids.push({ liquid: rolledInit.liquid, volumeMicrolitres: vol });
    if (isPourable) {
      addLiquidVolume(marginalPourableLiquids, rolledInit.liquid, vol);
      optionPourableLiquids.push({ liquid: rolledInit.liquid, volumeMicrolitres: vol });
    } else {
      const sealedEntry: SealedFilledVesselEntry = {
        item: itemId,
        liquid: rolledInit.liquid,
        volumeMicrolitres: rolledInit.volumeMicrolitres,
        count: perRollUnits,
      };
      addBrokenFilledVesselEntry(marginalSealedFilledVessels, sealedEntry);
      optionSealedFilledVessels.push(sealedEntry);
    }
  }
  if (minRolledCond <= 0) {
    const brokenEntry: BrokenFilledVesselEntry = {
      item: itemId,
      liquid: rolledInit.liquid,
      volumeMicrolitres: rolledInit.volumeMicrolitres,
      count: perRollUnits,
    };
    addBrokenFilledVesselEntry(marginalBrokenFilledVessels, brokenEntry);
    if (maxRolledCond <= 0) {
      optionBrokenFilledVessels.push(brokenEntry);
    }
  }
};

const evaluateSingleLootItemEntry = (params: {
  readonly index: StaticReachabilityIndex;
  readonly entry: NonNullable<ReturnType<Registry['loot']['get']>>['entries'][number];
  readonly table: NonNullable<ReturnType<Registry['loot']['get']>>;
  readonly context: LootContext;
  readonly magSpread: readonly [number, number] | undefined;
  readonly budgetKeyPrefix: string;
  readonly subBudgets: Map<string, LootRollBudget>;
}): SingleEntryOutcome => {
  const { index, entry, table, context, magSpread, budgetKeyPrefix, subBudgets } = params;
  const { registry } = index;
  const empty: SingleEntryOutcome = {
    marginalItems: new Map(),
    pristineItems: new Set(),
    marginalDamagedItems: new Map(),
    marginalHolders: new Map(),
    marginalCartridges: new Map(),
    marginalLiquids: new Map(),
    marginalPourableLiquids: new Map(),
    marginalSealedFilledVessels: new Map(),
    marginalBrokenFilledVessels: new Map(),
    options: [],
  };
  if (entry.item === undefined || (entry.count?.[1] ?? 1) <= 0) {
    return empty;
  }
  if (lootTypeIssueWithAttachments(registry, entry.item, context, index.attachmentByModelAttachmentId) !== undefined) {
    return empty;
  }
  const holder = spawnHolder(registry, entry.item, entry.loose);
  const itemDef = registry.items.get(entry.item);
  const unitCount = itemDef ? resolveHolderUnitCount(itemDef, holder, entry.fill?.[1]) : 1;
  const rawEntryCount = entry.count?.[1] ?? 1;
  const perRollUnits = Math.min(MAX_FINITE_CAP, rawEntryCount * unitCount);

  const roundedCondition = entry.condition === undefined ? undefined : roundedLootConditionBounds(entry.condition);
  const entryCondFields = lootEntryConditionFields(roundedCondition);
  const tailItems: LootRollOptionItem[] = [];
  const optionLiquids: { readonly liquid: string; readonly volumeMicrolitres: number }[] = [];
  const optionPourableLiquids: { readonly liquid: string; readonly volumeMicrolitres: number }[] = [];
  const optionSealedFilledVessels: SealedFilledVesselEntry[] = [];
  const optionBrokenFilledVessels: BrokenFilledVesselEntry[] = [];
  const optionDamaged: {
    readonly item: string;
    readonly count: number;
    readonly condition: number;
    readonly maxCondition?: number | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
  }[] = [];

  addFiniteCap(empty.marginalItems, entry.item, perRollUnits);
  recordLootEntryCondition({
    itemId: entry.item,
    perRollUnits,
    condition: roundedCondition,
    pristineItems: empty.pristineItems,
    marginalDamagedItems: empty.marginalDamagedItems,
    optionDamaged,
  });
  recordRolledVesselContents({
    itemId: entry.item,
    itemDef,
    perRollUnits,
    roundedCondition,
    marginalLiquids: empty.marginalLiquids,
    optionLiquids,
    marginalPourableLiquids: empty.marginalPourableLiquids,
    optionPourableLiquids,
    marginalSealedFilledVessels: empty.marginalSealedFilledVessels,
    optionSealedFilledVessels,
    marginalBrokenFilledVessels: empty.marginalBrokenFilledVessels,
    optionBrokenFilledVessels,
  });
  for (const fitted of defaultFittedForItem(index, entry.item)) {
    addFiniteCap(empty.marginalItems, fitted.item, perRollUnits);
    empty.pristineItems.add(fitted.item);
    tailItems.push({ item: fitted.item, count: perRollUnits, chargeShare: 1 });
  }
  const comesWith = itemDef?.consumableSlot?.comesWith;
  if (comesWith !== undefined) {
    addFiniteCap(empty.marginalItems, comesWith, perRollUnits);
    empty.pristineItems.add(comesWith);
    tailItems.push({ item: comesWith, count: perRollUnits, chargeShare: 1 });
  }
  if (holder !== undefined) {
    addFiniteCap(empty.marginalHolders, holder, rawEntryCount);
    empty.pristineItems.add(holder);
    tailItems.push({ item: holder, count: rawEntryCount, chargeShare: 1 });
  }

  const mag = buildEntryMagazineCartridges({
    registry,
    itemId: entry.item,
    table,
    entryId: entry.id,
    rawEntryCount,
    magSpread,
    budgetKeyPrefix,
    subBudgets,
  });
  for (const [cart, cap] of mag.cartridges) {
    addFiniteCap(empty.marginalCartridges, cart, cap);
  }
  tailItems.push(...mag.directCartridgeItems);

  return {
    ...empty,
    options: buildSingleLootEntryOptions({
      index,
      itemId: entry.item,
      perRollUnits,
      roundedCondition,
      entryCondFields,
      tailItems,
      optionLiquids,
      optionPourableLiquids,
      optionSealedFilledVessels,
      optionBrokenFilledVessels,
      optionDamaged,
      subRolls: mag.subRolls,
    }),
  };
};

const scaleOption = (option: LootRollOption, mult: number): LootRollOption => ({
  items: option.items.map((row) => ({ ...row, count: Math.min(MAX_FINITE_CAP, row.count * mult) })),
  liquids: option.liquids.map((row) => ({
    ...row,
    volumeMicrolitres: Math.min(MAX_LIQUID_MICROLITRES, row.volumeMicrolitres * mult),
  })),
  ...(option.pourableLiquids && option.pourableLiquids.length > 0
    ? {
        pourableLiquids: option.pourableLiquids.map((row) => ({
          ...row,
          volumeMicrolitres: Math.min(MAX_LIQUID_MICROLITRES, row.volumeMicrolitres * mult),
        })),
      }
    : {}),
  ...(option.sealedFilledVessels && option.sealedFilledVessels.length > 0
    ? {
        sealedFilledVessels: option.sealedFilledVessels.map((row) => ({
          ...row,
          count: Math.min(MAX_FINITE_CAP, row.count * mult),
        })),
      }
    : {}),
  ...(option.brokenFilledVessels && option.brokenFilledVessels.length > 0
    ? {
        brokenFilledVessels: option.brokenFilledVessels.map((row) => ({
          ...row,
          count: Math.min(MAX_FINITE_CAP, row.count * mult),
        })),
      }
    : {}),
  damagedItems: option.damagedItems.map((row) => ({ ...row, count: Math.min(MAX_FINITE_CAP, row.count * mult) })),
  subRolls: option.subRolls.map((row) => ({ ...row, count: Math.min(MAX_FINITE_CAP, row.count * mult) })),
});

const mergeLootRollMax = (
  target: {
    readonly items: Map<string, number>;
    readonly pristineItems: Set<string>;
    readonly damagedItems: Map<string, DamagedItemBin[]>;
    readonly holders: Map<string, number>;
    readonly cartridges: Map<string, number>;
    readonly liquids: Map<string, number>;
    readonly pourableLiquids: Map<string, number>;
    readonly sealedFilledVessels: Map<string, SealedFilledVesselEntry[]>;
    readonly brokenFilledVessels: Map<string, BrokenFilledVesselEntry[]>;
  },
  candidate: {
    readonly items: ReadonlyMap<string, number>;
    readonly pristineItems: ReadonlySet<string>;
    readonly damagedItems: ReadonlyMap<string, readonly DamagedItemBin[]>;
    readonly holders: ReadonlyMap<string, number>;
    readonly cartridges: ReadonlyMap<string, number>;
    readonly liquids: ReadonlyMap<string, number>;
    readonly pourableLiquids: ReadonlyMap<string, number>;
    readonly sealedFilledVessels: ReadonlyMap<string, readonly SealedFilledVesselEntry[]>;
    readonly brokenFilledVessels: ReadonlyMap<string, readonly BrokenFilledVesselEntry[]>;
  },
): void => {
  for (const [id, cap] of candidate.items) {
    maxFiniteCap(target.items, id, cap);
  }
  for (const id of candidate.pristineItems) {
    target.pristineItems.add(id);
  }
  for (const [id, bins] of candidate.damagedItems) {
    for (const bin of bins) {
      maxDamagedItemBin(target.damagedItems, id, bin);
    }
  }
  for (const [id, cap] of candidate.holders) {
    maxFiniteCap(target.holders, id, cap);
  }
  for (const [id, cap] of candidate.cartridges) {
    maxFiniteCap(target.cartridges, id, cap);
  }
  for (const [liq, vol] of candidate.liquids) {
    maxLiquidVolume(target.liquids, liq, vol);
  }
  for (const [liq, vol] of candidate.pourableLiquids) {
    maxLiquidVolume(target.pourableLiquids, liq, vol);
  }
  for (const entries of candidate.sealedFilledVessels.values()) {
    for (const entry of entries) {
      maxBrokenFilledVesselEntry(target.sealedFilledVessels, entry);
    }
  }
  for (const entries of candidate.brokenFilledVessels.values()) {
    for (const entry of entries) {
      maxBrokenFilledVesselEntry(target.brokenFilledVessels, entry);
    }
  }
};

const scaleLootResult = (
  base: {
    readonly items: ReadonlyMap<string, number>;
    readonly pristineItems: ReadonlySet<string>;
    readonly damagedItems: ReadonlyMap<string, readonly DamagedItemBin[]>;
    readonly holders: ReadonlyMap<string, number>;
    readonly cartridges: ReadonlyMap<string, number>;
    readonly liquids: ReadonlyMap<string, number>;
    readonly pourableLiquids: ReadonlyMap<string, number>;
    readonly sealedFilledVessels: ReadonlyMap<string, readonly SealedFilledVesselEntry[]>;
    readonly brokenFilledVessels: ReadonlyMap<string, readonly BrokenFilledVesselEntry[]>;
  },
  rolls: number,
) => {
  const items = new Map<string, number>();
  const pristineItems = new Set(base.pristineItems);
  const damagedItems = new Map<string, DamagedItemBin[]>();
  const holders = new Map<string, number>();
  const cartridges = new Map<string, number>();
  const liquids = new Map<string, number>();
  const pourableLiquids = new Map<string, number>();
  const sealedFilledVessels = new Map<string, SealedFilledVesselEntry[]>();
  const brokenFilledVessels = new Map<string, BrokenFilledVesselEntry[]>();
  for (const [id, cap] of base.items) {
    addFiniteCap(items, id, cap * rolls);
  }
  for (const [id, bins] of base.damagedItems) {
    for (const bin of bins) {
      recordDamagedItemBin(damagedItems, id, {
        count: bin.count * rolls,
        condition: bin.condition,
        maxCondition: bin.maxCondition,
        maxInclusive: bin.maxInclusive,
        conditionSupport: bin.conditionSupport,
      });
    }
  }
  for (const [id, cap] of base.holders) {
    addFiniteCap(holders, id, cap * rolls);
  }
  for (const [id, cap] of base.cartridges) {
    addFiniteCap(cartridges, id, cap * rolls);
  }
  for (const [liq, vol] of base.liquids) {
    addLiquidVolume(liquids, liq, vol * rolls);
  }
  for (const [liq, vol] of base.pourableLiquids) {
    addLiquidVolume(pourableLiquids, liq, vol * rolls);
  }
  for (const entries of base.sealedFilledVessels.values()) {
    for (const entry of entries) {
      addBrokenFilledVesselEntry(sealedFilledVessels, {
        ...entry,
        count: Math.min(MAX_FINITE_CAP, entry.count * rolls),
      });
    }
  }
  for (const entries of base.brokenFilledVessels.values()) {
    for (const entry of entries) {
      addBrokenFilledVesselEntry(brokenFilledVessels, {
        ...entry,
        count: Math.min(MAX_FINITE_CAP, entry.count * rolls),
      });
    }
  }
  return {
    items,
    pristineItems,
    damagedItems,
    holders,
    cartridges,
    liquids,
    pourableLiquids,
    sealedFilledVessels,
    brokenFilledVessels,
  };
};

const recordChildLootTableOption = (
  child: LootTableWalkResult,
  options: LootRollOption[],
  subBudgets: Map<string, LootRollBudget>,
): void => {
  for (const [subId, subBudget] of child.subBudgets) {
    subBudgets.set(subId, subBudget);
  }
  if (child.maxRolls <= 0 || child.options.length === 0) {
    return;
  }
  if (child.options.length === 1 && child.options[0]!.subRolls.length === 0) {
    options.push(scaleOption(child.options[0]!, child.maxRolls));
    return;
  }
  subBudgets.set(child.budgetId, { id: child.budgetId, initialRolls: 0, options: child.options });
  options.push({
    items: [],
    liquids: [],
    damagedItems: [],
    subRolls: [{ budgetId: child.budgetId, count: child.maxRolls }],
  });
};

const emptyLootTableWalkResult = (budgetId: string, maxRolls = 0): LootTableWalkResult => ({
  budgetId,
  maxRolls,
  items: new Map(),
  pristineItems: new Set(),
  damagedItems: new Map(),
  holders: new Map(),
  cartridges: new Map(),
  liquids: new Map(),
  pourableLiquids: new Map(),
  sealedFilledVessels: new Map(),
  brokenFilledVessels: new Map(),
  options: [],
  subBudgets: new Map(),
});

const walkLootTableEntries = (params: {
  readonly index: StaticReachabilityIndex;
  readonly table: NonNullable<ReturnType<Registry['loot']['get']>>;
  readonly budgetId: string;
  readonly context: LootContext;
  readonly required: boolean;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly stack: Set<string>;
}) => {
  const { index, table, budgetId, context, required, memo, stack } = params;
  const magSpread = claimed(index.registry.lootPolicy, 'magazines')?.magazineLoad;
  const oneRollMax = {
    items: new Map<string, number>(),
    pristineItems: new Set<string>(),
    damagedItems: new Map<string, DamagedItemBin[]>(),
    holders: new Map<string, number>(),
    cartridges: new Map<string, number>(),
    liquids: new Map<string, number>(),
    pourableLiquids: new Map<string, number>(),
    sealedFilledVessels: new Map<string, SealedFilledVesselEntry[]>(),
    brokenFilledVessels: new Map<string, BrokenFilledVesselEntry[]>(),
  };
  const options: LootRollOption[] = [];
  const subBudgets = new Map<string, LootRollBudget>();

  for (const entry of table.entries) {
    if (entry.weight <= 0) {
      continue;
    }
    if (entry.table === undefined) {
      const outcome = evaluateSingleLootItemEntry({
        index,
        entry,
        table,
        context,
        magSpread,
        budgetKeyPrefix: budgetId,
        subBudgets,
      });
      mergeLootRollMax(oneRollMax, {
        items: outcome.marginalItems,
        pristineItems: outcome.pristineItems,
        damagedItems: outcome.marginalDamagedItems,
        holders: outcome.marginalHolders,
        cartridges: outcome.marginalCartridges,
        liquids: outcome.marginalLiquids,
        pourableLiquids: outcome.marginalPourableLiquids,
        sealedFilledVessels: outcome.marginalSealedFilledVessels,
        brokenFilledVessels: outcome.marginalBrokenFilledVessels,
      });
      if (outcome.options.length > 0) {
        options.push(...outcome.options);
      }
      continue;
    }
    const child = walkLootTable({ index, tableId: entry.table, context, required, memo, stack });
    mergeLootRollMax(oneRollMax, child);
    recordChildLootTableOption(child, options, subBudgets);
  }
  return { oneRollMax, options, subBudgets };
};

const walkLootTable = (params: {
  readonly index: StaticReachabilityIndex;
  readonly tableId: string;
  readonly context: LootContext;
  readonly required: boolean;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly stack?: Set<string> | undefined;
}): LootTableWalkResult => {
  const { index, tableId, context, required, memo } = params;
  const stack = params.stack ?? new Set<string>();
  const budgetId = `${tableId}\0${contextKey(context)}\0${required ? 1 : 0}`;
  const cached = memo.get(budgetId);
  if (cached) {
    return cached;
  }
  if ((!required && context.abundance === 0) || stack.has(tableId)) {
    return emptyLootTableWalkResult(budgetId);
  }
  const table = index.registry.loot.get(tableId);
  if (!table || table.rolls[1] <= 0) {
    const empty = emptyLootTableWalkResult(budgetId);
    memo.set(budgetId, empty);
    return empty;
  }

  stack.add(tableId);
  const { oneRollMax, options, subBudgets } = walkLootTableEntries({
    index,
    table,
    budgetId,
    context,
    required,
    memo,
    stack,
  });
  stack.delete(tableId);

  const scaled = scaleLootResult(oneRollMax, table.rolls[1]);
  const result: LootTableWalkResult = {
    budgetId,
    maxRolls: table.rolls[1],
    ...scaled,
    options,
    subBudgets,
  };
  if (stack.size === 0) {
    memo.set(budgetId, result);
  }
  return result;
};

const creditDirectOptionRow = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  row: LootRollOption['items'][number],
  target: ResourceTarget | undefined,
): void => {
  if (target?.variant) {
    target.variant.items.push(row);
    if (isCableItem(index.registry, row.item)) {
      target.variant.cableCount = Math.min(MAX_FINITE_CAP, target.variant.cableCount + row.count);
    }
    return;
  }
  addFiniteCap(world.directFiniteItemCaps, row.item, row.count);
  if ((row.condition ?? 1) >= 1 && row.maxInclusive !== false) {
    addFiniteCap(world.directPristineItemCaps, row.item, row.count);
  }
  addDirectConsumableCharge({
    index,
    charges: world.directConsumableCharge,
    cellBins: world.directConsumableCellBins,
    itemId: row.item,
    count: row.count,
    share: row.chargeShare,
    energyMicrojoules: row.energyMicrojoules,
    chargeMode: row.rawCharge ? 'fixedLoot' : 'fill',
    condition: row.condition,
    maxCondition: row.maxCondition,
    maxInclusive: row.maxInclusive,
    conditionSupport: row.conditionSupport,
  });
};

const creditDirectOptionLiquidsAndVessels = (
  world: WorldSources,
  scaled: LootRollOption,
  target: ResourceTarget | undefined,
): void => {
  const variant = target?.variant;
  if (variant) {
    variant.liquids.push(...scaled.liquids);
    variant.pourableLiquids.push(...(scaled.pourableLiquids ?? []));
    variant.sealedFilledVessels.push(...(scaled.sealedFilledVessels ?? []));
    variant.brokenFilledVessels.push(...(scaled.brokenFilledVessels ?? []));
    return;
  }
  for (const row of scaled.liquids) {
    addLiquidVolume(world.directLiquidVolumeMicrolitres, row.liquid, row.volumeMicrolitres);
  }
  for (const row of scaled.pourableLiquids ?? []) {
    addLiquidVolume(world.directPourableLiquidVolumeMicrolitres, row.liquid, row.volumeMicrolitres);
    if (Number.isFinite(row.volumeMicrolitres)) {
      addLiquidVolume(world.directFinitePourableLiquidVolumeMicrolitres, row.liquid, row.volumeMicrolitres);
    }
  }
  for (const row of scaled.sealedFilledVessels ?? []) {
    addBrokenFilledVesselEntry(world.directSealedFilledVessels, row);
  }
  for (const row of scaled.brokenFilledVessels ?? []) {
    addBrokenFilledVesselEntry(world.directBrokenFilledVessels, row);
  }
};

const creditDirectOptionToTarget = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly option: LootRollOption;
  readonly rolls: number;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, option, rolls, target } = params;
  const scaled = scaleOption(option, rolls);
  for (const row of scaled.items) {
    creditDirectOptionRow(index, world, row, target);
  }
  creditDirectOptionLiquidsAndVessels(world, scaled, target);
  for (const row of scaled.damagedItems) {
    if (target?.variant) {
      target.variant.damagedItems.push(row);
    } else {
      recordDamagedItemBin(world.directDamagedItemBins, row.item, row);
    }
  }
};

const scaleRolledCap = (perRollMax: number, multiplier: number, ceiling: number): number =>
  multiplier === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(ceiling, perRollMax * multiplier);

const applyWalkedDamagedItems = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly walkedDamaged: ReadonlyMap<string, readonly DamagedItemBin[]>;
  readonly marginalDamaged: Map<string, DamagedItemBin[]>;
  readonly directDamaged: Map<string, DamagedItemBin[]>;
  readonly multiplier: number;
  readonly replenishing: boolean;
}): void => {
  const { index, world, walkedDamaged, marginalDamaged, directDamaged, multiplier, replenishing } = params;
  for (const [itemId, bins] of walkedDamaged) {
    for (const bin of bins) {
      recordDamagedItemBin(marginalDamaged, itemId, {
        count: scaleRolledCap(bin.count, multiplier, MAX_FINITE_CAP),
        condition: bin.condition,
        maxCondition: bin.maxCondition,
        maxInclusive: bin.maxInclusive,
        conditionSupport: bin.conditionSupport,
      });
      if (replenishing) {
        recordDamagedItemBin(directDamaged, itemId, {
          count: Number.POSITIVE_INFINITY,
          condition: bin.condition,
          maxCondition: bin.maxCondition,
          maxInclusive: bin.maxInclusive,
          conditionSupport: bin.conditionSupport,
        });
        addDirectConsumableCharge({
          index,
          charges: world.directConsumableCharge,
          cellBins: world.directConsumableCellBins,
          itemId,
          count: Number.POSITIVE_INFINITY,
          share: 1,
          condition: bin.condition,
          maxCondition: bin.maxCondition,
          maxInclusive: bin.maxInclusive,
          conditionSupport: bin.conditionSupport,
        });
      }
    }
  }
};

const recordWalkedBrokenVessels = (
  world: WorldSources,
  walked: LootTableWalkResult,
  multiplier: number,
  replenishing: boolean,
): void => {
  for (const entries of walked.brokenFilledVessels.values()) {
    for (const entry of entries) {
      const scaledEntry: BrokenFilledVesselEntry = {
        ...entry,
        count: scaleRolledCap(entry.count, multiplier, MAX_FINITE_CAP),
      };
      addBrokenFilledVesselEntry(world.brokenFilledVessels, scaledEntry);
      if (replenishing) {
        addBrokenFilledVesselEntry(world.directBrokenFilledVessels, {
          ...entry,
          count: Number.POSITIVE_INFINITY,
        });
      }
    }
  }
};

const recordWalkedSealedVessels = (
  world: WorldSources,
  walked: LootTableWalkResult,
  multiplier: number,
  replenishing: boolean,
): void => {
  for (const entries of walked.sealedFilledVessels.values()) {
    for (const entry of entries) {
      const scaledEntry: SealedFilledVesselEntry = {
        ...entry,
        count: scaleRolledCap(entry.count, multiplier, MAX_FINITE_CAP),
      };
      addBrokenFilledVesselEntry(world.sealedFilledVessels, scaledEntry);
      if (replenishing) {
        addBrokenFilledVesselEntry(world.directSealedFilledVessels, {
          ...entry,
          count: Number.POSITIVE_INFINITY,
        });
      }
    }
  }
};

const applyWalkedTableLiquidMarginals = (params: {
  readonly world: WorldSources;
  readonly walked: LootTableWalkResult;
  readonly marginalLiquids: Map<string, number>;
  readonly marginalPourableLiquids: Map<string, number>;
  readonly multiplier: number;
  readonly replenishing: boolean;
}): void => {
  const { world, walked, marginalLiquids, marginalPourableLiquids, multiplier, replenishing } = params;
  for (const [liquid, vol] of walked.liquids) {
    world.filledLiquids.add(liquid);
    addLiquidVolume(marginalLiquids, liquid, scaleRolledCap(vol, multiplier, MAX_LIQUID_MICROLITRES));
    if (replenishing && vol > 0) {
      world.replenishingLiquids.add(liquid);
      addLiquidVolume(world.directLiquidVolumeMicrolitres, liquid, Number.POSITIVE_INFINITY);
    }
  }
  for (const [liquid, vol] of walked.pourableLiquids) {
    addLiquidVolume(marginalPourableLiquids, liquid, scaleRolledCap(vol, multiplier, MAX_LIQUID_MICROLITRES));
    if (replenishing && vol > 0) {
      world.replenishingPourableLiquids.add(liquid);
      addLiquidVolume(world.directPourableLiquidVolumeMicrolitres, liquid, Number.POSITIVE_INFINITY);
    }
  }
};

const recordReplenishingRolledVessel = (
  world: WorldSources,
  itemId: string,
  vessel: NonNullable<ItemDef['vessel']>,
  hasUsableRolledCopy: boolean,
): void => {
  const rolledInit = vessel.initialContents;
  if (rolledInit.kind === 'filled' && rolledInit.volumeMicrolitres > 0) {
    if (hasUsableRolledCopy && vessel.pour !== undefined) {
      if (canReplenishingPourableSelfConsolidate(vessel, rolledInit.liquid, rolledInit.volumeMicrolitres)) {
        recordReplenishingEmptyVessel(world, itemId, true);
      } else {
        addReplenishingFilledPourableEntry(world.replenishingFilledPourableVessels, {
          item: itemId,
          liquid: rolledInit.liquid,
          volumeMicrolitres: rolledInit.volumeMicrolitres,
        });
      }
    }
    return;
  }
  recordReplenishingEmptyVessel(world, itemId, hasUsableRolledCopy);
};

const noteReplenishingRolledItem = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly itemId: string;
  readonly vessel: ItemDef['vessel'];
  readonly isPristine: boolean;
  readonly hasUsableRolledCopy: boolean;
}): void => {
  const { index, world, itemId, vessel, isPristine, hasUsableRolledCopy } = params;
  world.replenishingItems.add(itemId);
  addFiniteCap(world.directFiniteItemCaps, itemId, Number.POSITIVE_INFINITY);
  if (vessel) {
    recordReplenishingRolledVessel(world, itemId, vessel, hasUsableRolledCopy);
  }
  if (!isPristine) {
    return;
  }
  world.replenishingPristineItems.add(itemId);
  addFiniteCap(world.directPristineItemCaps, itemId, Number.POSITIVE_INFINITY);
  addDirectConsumableCharge({
    index,
    charges: world.directConsumableCharge,
    cellBins: world.directConsumableCellBins,
    itemId,
    count: Number.POSITIVE_INFINITY,
    share: 1,
  });
};

const applyWalkedTableMarginals = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly walked: LootTableWalkResult;
  readonly multiplier: number;
  readonly replenishing: boolean;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, walked, multiplier, replenishing, target } = params;
  const { registry } = index;
  const marginalItems = target ? target.marginal.items : world.finiteItemCaps;
  const marginalLiquids = target ? target.marginal.liquids : world.liquidVolumeMicrolitres;
  const marginalPourableLiquids = target ? target.marginal.pourableLiquids : world.pourableLiquidVolumeMicrolitres;
  const marginalDamaged = target ? target.marginal.damagedItems : world.damagedItemBins;

  const noteRolledItem = (itemId: string, perRollMax: number, isPristine: boolean) => {
    world.rolled.add(itemId);
    addFiniteCap(marginalItems, itemId, scaleRolledCap(perRollMax, multiplier, MAX_FINITE_CAP));
    noteConsumableFill(registry, world.maxConsumableFill, itemId, 1);
    const vessel = registry.items.get(itemId)?.vessel;
    const rolledInit = vessel?.initialContents;
    const hasUsableRolledCopy =
      isPristine || (walked.damagedItems.get(itemId) ?? []).some((bin) => (bin.maxCondition ?? bin.condition) > 0);
    if (hasUsableRolledCopy && rolledInit?.kind === 'filled' && rolledInit.volumeMicrolitres > 0) {
      recordFilledVesselLiquid(world, itemId, rolledInit.liquid);
    }
    if (replenishing) {
      noteReplenishingRolledItem({ index, world, itemId, vessel, isPristine, hasUsableRolledCopy });
    }
  };

  for (const [itemId, perRollMax] of walked.items) {
    noteRolledItem(itemId, perRollMax, walked.pristineItems.has(itemId));
  }
  for (const itemId of walked.pristineItems) {
    world.pristineItems.add(itemId);
  }
  for (const [holder, perRollMax] of walked.holders) {
    world.pristineItems.add(holder);
    noteRolledItem(holder, perRollMax, true);
  }
  for (const [cartridge, perRollMax] of walked.cartridges) {
    world.startCartridges.add(cartridge);
    world.pristineItems.add(cartridge);
    noteRolledItem(cartridge, perRollMax, true);
  }
  applyWalkedTableLiquidMarginals({
    world,
    walked,
    marginalLiquids,
    marginalPourableLiquids,
    multiplier,
    replenishing,
  });
  recordWalkedSealedVessels(world, walked, multiplier, replenishing);
  recordWalkedBrokenVessels(world, walked, multiplier, replenishing);
  applyWalkedDamagedItems({
    index,
    world,
    walkedDamaged: walked.damagedItems,
    marginalDamaged,
    directDamaged: world.directDamagedItemBins,
    multiplier,
    replenishing,
  });
};

const addTableStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly tableId: string;
  readonly context: LootContext;
  readonly required?: boolean | undefined;
  readonly count?: number | undefined;
  readonly replenishing?: boolean | undefined;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, tableId, context, required, count, replenishing, memo, target } = params;
  const walked = walkLootTable({ index, tableId, context, required: required === true, memo });
  const isReplenishing = replenishing === true;
  const multiplier = isReplenishing ? Number.POSITIVE_INFINITY : (count ?? 1);

  applyWalkedTableMarginals({
    index,
    world,
    walked,
    multiplier,
    replenishing: isReplenishing,
    target,
  });

  if (isReplenishing || walked.maxRolls <= 0 || walked.options.length === 0) {
    return;
  }
  const totalRolls = Math.min(MAX_FINITE_CAP, walked.maxRolls * (count ?? 1));
  if (walked.options.length === 1 && walked.options[0]!.subRolls.length === 0) {
    creditDirectOptionToTarget({ index, world, option: walked.options[0]!, rolls: totalRolls, target });
    return;
  }
  for (const subBudget of walked.subBudgets.values()) {
    registerLootBudget(world, subBudget, 0);
  }
  const rootBudget: LootRollBudget = { id: walked.budgetId, initialRolls: 0, options: walked.options };
  if (target?.variant) {
    registerLootBudget(world, rootBudget, 0);
    target.variant.lootRolls.push({ budgetId: walked.budgetId, rolls: totalRolls });
  } else {
    registerLootBudget(world, rootBudget, totalRolls);
  }
};

const collectRowEmbeddedLiquids = (
  craftedLiquids: NonNullable<FixedLootItemDef['craftedLiquids']>,
): readonly { readonly liquid: string; readonly volumeMicrolitres: number }[] => {
  const byLiquid = new Map<string, number>();
  for (const crafted of craftedLiquids) {
    if (crafted.volumeMicrolitres > 0) {
      addLiquidVolume(byLiquid, crafted.liquid, crafted.volumeMicrolitres);
    }
  }
  return [...byLiquid.entries()]
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([liquid, volumeMicrolitres]) => ({ liquid, volumeMicrolitres }));
};

export const resolveCraftedDonorVesselFill = (def: ItemDef | undefined): EmbeddedDonorVesselFill | undefined => {
  const vessel = def?.vessel;
  if (vessel?.initialContents.kind !== 'filled' || vessel.initialContents.volumeMicrolitres <= 0) {
    return undefined;
  }
  return {
    liquid: vessel.initialContents.liquid,
    volumeMicrolitres: vessel.initialContents.volumeMicrolitres,
    pourable: vessel.pour !== undefined,
  };
};

const resolveFixedDonorVesselFill = (
  registry: Registry,
  row: FixedLootItemDef,
): EmbeddedDonorVesselFill | undefined => {
  const vessel = registry.items.get(row.item)?.vessel;
  if (!vessel) {
    return undefined;
  }
  const contents = row.liquidContents === undefined ? vessel.initialContents : row.liquidContents;
  if (contents.kind !== 'filled' || contents.volumeMicrolitres <= 0) {
    return undefined;
  }
  const broken = row.condition !== undefined && row.condition <= 0;
  return {
    liquid: contents.liquid,
    volumeMicrolitres: contents.volumeMicrolitres,
    pourable: vessel.pour !== undefined,
    ...(broken ? { broken: true as const } : {}),
  };
};

const recordEmbeddedCraftedDonors = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly count: number;
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, row, count, replenishing, target } = params;
  const { craftedLiquids } = row;
  if (!craftedLiquids || craftedLiquids.length === 0 || count <= 0) {
    return;
  }
  const liquids = collectRowEmbeddedLiquids(craftedLiquids);
  if (liquids.length === 0) {
    return;
  }
  const effectiveCount = replenishing ? Number.POSITIVE_INFINITY : count;
  const choices = target && target.choices.length > 0 && !replenishing ? target.choices : undefined;
  const vesselFill = resolveFixedDonorVesselFill(index.registry, row);
  const donor: EmbeddedCraftedDonor = {
    count: effectiveCount,
    liquids,
    // Authored fixed loot cannot set `burnRemainingGameSeconds`, so placed donors always spawn unburned.
    burnShare: 1,
    ...(vesselFill ? { vesselFill } : {}),
    ...(choices ? { exclusiveChoices: choices } : {}),
  };
  const list = world.embeddedCraftedDonors.get(row.item) ?? [];
  list.push(donor);
  world.embeddedCraftedDonors.set(row.item, list);
  if (target?.variant && !replenishing) {
    target.variant.embeddedDonors.push({ item: row.item, donor });
  } else {
    const directList = world.directEmbeddedCraftedDonors.get(row.item) ?? [];
    directList.push(donor);
    world.directEmbeddedCraftedDonors.set(row.item, directList);
  }
};

const recordExplicitFixedLiquidContents = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly itemId: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly count: number;
  readonly broken: boolean;
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, itemId, liquid, volumeMicrolitres, count, broken, replenishing, target } = params;
  if (broken) {
    recordBrokenFilledVessel({ world, itemId, liquid, volumeMicrolitres, count, replenishing, target });
    return;
  }
  recordFilledVesselLiquid(world, itemId, liquid);
  const vessel = index.registry.items.get(itemId)?.vessel;
  const isPourable = vessel?.pour !== undefined;
  if (isPourable) {
    if (replenishing) {
      if (vessel && canReplenishingPourableSelfConsolidate(vessel, liquid, volumeMicrolitres)) {
        recordReplenishingEmptyVessel(world, itemId, true);
      } else {
        addReplenishingFilledPourableEntry(world.replenishingFilledPourableVessels, {
          item: itemId,
          liquid,
          volumeMicrolitres,
        });
      }
    }
  } else {
    recordSealedFilledVessel({ world, itemId, liquid, volumeMicrolitres, count, replenishing, target });
  }
  const total =
    replenishing || count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : volumeMicrolitres * count;
  recordLiquidStock({
    world,
    liquid,
    microlitres: total,
    source: isPourable ? 'pourable' : 'sealed',
    replenishing,
    target,
  });
};

const addFixedLiquids = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly count: number;
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, row, count, replenishing, target } = params;
  const broken = row.condition !== undefined && row.condition <= 0;
  if (row.liquidContents === undefined) {
    recordVesselInitialLiquid({
      registry: index.registry,
      world,
      itemId: row.item,
      count,
      condition: row.condition,
      replenishing,
      target,
    });
  } else if (row.liquidContents.kind === 'filled' && row.liquidContents.volumeMicrolitres > 0) {
    recordExplicitFixedLiquidContents({
      index,
      world,
      itemId: row.item,
      liquid: row.liquidContents.liquid,
      volumeMicrolitres: row.liquidContents.volumeMicrolitres,
      count,
      broken,
      replenishing,
      target,
    });
  } else if (index.registry.items.get(row.item)?.vessel !== undefined) {
    recordEmptyVessel({ world, itemId: row.item, count, serviceable: !broken, replenishing, target });
  }
  recordEmbeddedCraftedDonors({ index, world, row, count, replenishing, target });
};

const resolveFixedMagazineType = (registry: Registry, row: FixedLootItemDef): string | undefined => {
  if (magazineSpec(registry, row.item) !== undefined) {
    return row.item;
  }
  const fittedMag = row.fitted?.magazine;
  if (fittedMag !== undefined && magazineSpec(registry, fittedMag) !== undefined) {
    return fittedMag;
  }
  return undefined;
};

const registerFixedMagazineBudget = (params: {
  readonly world: WorldSources;
  readonly magType: string;
  readonly eligible: readonly { readonly item: string }[];
  readonly roundCap: number;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { world, magType, eligible, roundCap, target } = params;
  const budgetId = `~fixedMag:${magType}:${eligible
    .map((e) => e.item)
    .sort(compareCodeUnits)
    .join(',')}`;
  const marginalItems = target ? target.marginal.items : world.finiteItemCaps;
  for (const odd of eligible) {
    world.startCartridges.add(odd.item);
    world.placed.add(odd.item);
    addFiniteCap(marginalItems, odd.item, roundCap);
  }
  const budget: LootRollBudget = {
    id: budgetId,
    initialRolls: 0,
    options: eligible.map((odd) => ({
      items: [{ item: odd.item, count: 1 }],
      liquids: [],
      damagedItems: [],
      subRolls: [],
    })),
  };
  if (target?.variant) {
    registerLootBudget(world, budget, 0);
    target.variant.lootRolls.push({ budgetId, rolls: roundCap });
  } else {
    registerLootBudget(world, budget, roundCap);
  }
};

const addFixedMagazineRounds = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, row, replenishing, target } = params;
  const { registry } = index;
  const magType = resolveFixedMagazineType(registry, row);
  if (magType === undefined) {
    return;
  }
  const spec = magazineSpec(registry, magType)!;
  const spread = claimed(registry.lootPolicy, 'magazines')?.magazineLoad;
  const load = row.load ?? (spread === undefined ? 0 : Math.round(spread[1] * spec.capacity));
  if (load <= 0) {
    return;
  }
  const roundCap = replenishing ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, load * (row.count ?? 1));
  const recordRound = (roundId: string) => {
    world.startCartridges.add(roundId);
    recordItemStock({ index, world, itemId: roundId, cap: roundCap, channel: 'placed', replenishing, target });
  };
  if (row.cartridge !== undefined) {
    recordRound(row.cartridge);
    return;
  }
  const eligible = (row.cartridgeOdds ?? []).filter(
    (odd) => odd.weight > 0 && registry.items.get(odd.item)?.ammo?.calibre === spec.calibre,
  );
  if (eligible.length === 0) {
    return;
  }
  if (eligible.length === 1 || replenishing) {
    for (const odd of eligible) {
      recordRound(odd.item);
    }
    return;
  }
  registerFixedMagazineBudget({ world, magType, eligible, roundCap, target });
};

const recordFixedItemDamageAndFitted = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly cap: number;
  readonly replenishing?: boolean | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, row, cap, replenishing, target } = params;
  const { registry } = index;
  if (row.condition !== undefined && row.condition < 1) {
    const marginalDamaged = target ? target.marginal.damagedItems : world.damagedItemBins;
    recordDamagedItemBin(marginalDamaged, row.item, { count: cap, condition: row.condition });
    if (target?.variant && !replenishing) {
      target.variant.damagedItems.push({ item: row.item, count: cap, condition: row.condition });
    } else {
      recordDamagedItemBin(world.directDamagedItemBins, row.item, { count: cap, condition: row.condition });
    }
  }
  const skipSlots = new Set(Object.keys(row.fitted ?? {}));
  const chargeMode: ChargeQuantizeMode = row.charge === undefined ? 'fill' : 'fixedLoot';
  for (const childId of Object.values(row.fitted ?? {})) {
    recordItemStock({
      index,
      world,
      itemId: childId,
      cap,
      channel: 'placed',
      replenishing,
      chargeShare: row.charge ?? 1,
      chargeMode,
      target,
    });
    noteConsumableFill(registry, world.maxConsumableFill, childId, { share: row.charge ?? 1, chargeMode });
  }
  addDefaultFitted({
    index,
    world,
    itemId: row.item,
    count: cap,
    skipSlots,
    chargeShare: row.charge,
    chargeMode,
    channel: 'placed',
    replenishing,
    target,
  });
};

const addFixedItemStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly context: LootContext;
  readonly fixture?: boolean | undefined;
  readonly replenishing?: boolean | undefined;
  readonly multiplier?: number | undefined;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, row, context, fixture, replenishing, multiplier, target } = params;
  const { registry } = index;
  const def = registry.items.get(row.item);
  if (!def) {
    return;
  }
  if (
    !fixture &&
    placedTypeIssueWithAttachments({
      registry,
      type: row.item,
      context,
      fitted: row.fitted,
      attachmentByModelAttachmentId: index.attachmentByModelAttachmentId,
    }) !== undefined
  ) {
    return;
  }
  const holder = spawnHolder(registry, row.item, row.loose);
  const perHolder = resolveHolderUnitCount(def, holder, row.fill);
  const holderCount = (row.count ?? 1) * (multiplier ?? 1);
  const cap = replenishing ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, holderCount * perHolder);
  const chargeMode: ChargeQuantizeMode = row.charge === undefined ? 'fill' : 'fixedLoot';

  recordItemStock({
    index,
    world,
    itemId: row.item,
    cap,
    channel: 'placed',
    replenishing,
    chargeShare: row.charge ?? 1,
    chargeMode,
    condition: row.condition,
    target,
  });
  noteConsumableFill(registry, world.maxConsumableFill, row.item, { share: row.charge ?? 1, chargeMode });
  if (holder !== undefined) {
    recordItemStock({ index, world, itemId: holder, cap: holderCount, channel: 'placed', replenishing, target });
    if (replenishing) {
      recordVesselInitialLiquid({ registry, world, itemId: holder, count: holderCount, replenishing, target });
    }
  }
  addFixedLiquids({ index, world, row, count: cap, replenishing, target });
  recordFixedItemDamageAndFitted({ index, world, row, cap, replenishing, target });
  addFixedMagazineRounds({ index, world, row, replenishing, target });
};

interface FurniturePresenceOptions {
  readonly grid: string | undefined;
  readonly wired: boolean;
  readonly nodeId: string;
  readonly storedShare?: number | undefined;
  readonly enabledOverride?: boolean | undefined;
  readonly lockId?: string | undefined;
  readonly lockLocked?: boolean | undefined;
  readonly boardingType?: string | undefined;
  readonly wear?: number | undefined;
  readonly removal?: PieceRemovalStatus | undefined;
  readonly target?: ResourceTarget | undefined;
}

const recordConditionalRemovalEntry = (params: {
  readonly world: WorldSources;
  readonly furnitureId: string;
  readonly removal: PieceRemovalStatus;
  readonly target?: ResourceTarget | undefined;
  readonly lockId?: string | undefined;
}): void => {
  const { world, furnitureId, removal, target, lockId } = params;
  const lockPatch = lockId === undefined ? {} : { lockId };
  world.conditionallyRemovableFurniture.push({
    furniture: furnitureId,
    blockers: removal.takeApartBlockers,
    blockerIds: removal.blockerIds,
    ...lockPatch,
    ...(target && target.choices.length > 0 ? { exclusiveChoices: target.choices } : {}),
  });
  if (target?.variant) {
    target.variant.conditionalRemovals.push({
      furniture: furnitureId,
      blockers: removal.takeApartBlockers,
      blockerIds: removal.blockerIds,
      ...lockPatch,
    });
  }
};

const recordFurnitureRemoval = (params: {
  readonly world: WorldSources;
  readonly furnitureId: string;
  readonly removal: PieceRemovalStatus;
  readonly target?: ResourceTarget | undefined;
  readonly lockId?: string | undefined;
}): void => {
  const { world, furnitureId, removal, target, lockId } = params;
  if (removal.removable && removal.takeApartBlockers.length === 0) {
    const marginalRem = target ? target.marginal.removableFurnitureCounts : world.removableFurnitureCounts;
    addFiniteCap(marginalRem, furnitureId, 1);
    if (target?.variant) {
      target.variant.removableFurniture.push({ furniture: furnitureId, count: 1 });
    } else {
      addFiniteCap(world.directRemovableFurnitureCounts, furnitureId, 1);
    }
    return;
  }
  if (removal.removable && removal.takeApartBlockers.length > 0) {
    recordConditionalRemovalEntry(params);
  }
  if (lockId !== undefined) {
    const keyedKey = `${furnitureId}\0${lockId}`;
    if (target?.variant) {
      target.variant.fixedKeyedDoors.push(keyedKey);
    } else {
      addFiniteCap(world.directFixedKeyedDoorCounts, keyedKey, 1);
    }
  }
  if (target?.variant) {
    target.variant.fixedFurniture.push({ furniture: furnitureId, count: 1 });
  }
};

const recordFurniturePowerNode = (
  registry: Registry,
  world: WorldSources,
  furnitureId: string,
  options: FurniturePresenceOptions,
): void => {
  const def = registry.furniture.get(furnitureId);
  if (!def?.power) {
    return;
  }
  const device = registry.powerDevices.get(def.power.device);
  const cableOnly = device?.kind === 'switch' && device.cableOnly === true;
  const effectiveGrid = options.wired && !cableOnly ? options.grid : undefined;
  const choices = options.target && options.target.choices.length > 0 ? options.target.choices : undefined;
  (world.powerWorld.nodes as StaticPowerNode[]).push({
    id: options.nodeId,
    furniture: furnitureId,
    grid: effectiveGrid,
    storedShare: options.storedShare ?? 0,
    ...(options.enabledOverride === undefined ? {} : { enabledOverride: options.enabledOverride }),
    ...(choices ? { exclusiveChoices: choices } : {}),
  });
};

const recordFurnitureWearAndBoarding = (
  world: WorldSources,
  furnitureId: string,
  options: FurniturePresenceOptions,
): void => {
  const { target } = options;
  if (options.wear !== undefined && options.wear > 0 && options.wear < 1) {
    const marginalDmg = target ? target.marginal.damagedFurniture : world.damagedFurnitureBins;
    recordDamagedFurnitureBin(marginalDmg, furnitureId, 1, options.wear);
    if (target?.variant) {
      target.variant.damagedFurniture.push({ furniture: furnitureId, wear: options.wear, count: 1 });
    } else {
      recordDamagedFurnitureBin(world.directDamagedFurnitureBins, furnitureId, 1, options.wear);
    }
  }
  if (options.boardingType === undefined) {
    return;
  }
  world.placedBoardings.add(options.boardingType);
  const marginalBoard = target ? target.marginal.boardings : world.placedBoardingCounts;
  addFiniteCap(marginalBoard, options.boardingType, 1);
  if (target?.variant) {
    target.variant.boardings.push({ boarding: options.boardingType, count: 1 });
  } else {
    addFiniteCap(world.directPlacedBoardingCounts, options.boardingType, 1);
  }
};

const recordFurnitureLockPresence = (
  world: WorldSources,
  furnitureId: string,
  options: FurniturePresenceOptions,
): void => {
  const { lockId, lockLocked, target } = options;
  if (lockId === undefined) {
    return;
  }
  world.placedDoorLocks.add(lockId);
  let lockFurns = world.placedDoorLockFurniture.get(lockId);
  if (!lockFurns) {
    lockFurns = new Set();
    world.placedDoorLockFurniture.set(lockId, lockFurns);
  }
  lockFurns.add(furnitureId);
  if (target?.variant) {
    pushUniqueString(target.variant.doorLocks, lockId);
  } else {
    world.directPlacedDoorLocks.add(lockId);
  }
  const keyedKey = `${furnitureId}\0${lockId}`;
  if (lockLocked) {
    world.placedLockedDoorFurniture.add(furnitureId);
    if (target?.variant) {
      target.variant.lockedDoorFurniture.push(furnitureId);
      target.variant.lockedKeyedDoors.push(keyedKey);
    } else {
      world.directPlacedLockedDoorFurniture.add(furnitureId);
      addFiniteCap(world.directPlacedLockedDoorFurnitureCounts, furnitureId, 1);
      addFiniteCap(world.directPlacedLockedKeyedDoorCounts, keyedKey, 1);
    }
    return;
  }
  world.placedUnlockedKeyedDoors.add(keyedKey);
  if (target?.variant) {
    target.variant.unlockedKeyedDoors.push(keyedKey);
  } else {
    world.directPlacedUnlockedKeyedDoors.add(keyedKey);
    addFiniteCap(world.directPlacedUnlockedKeyedDoorCounts, keyedKey, 1);
  }
};

const addFurniturePresence = (
  registry: Registry,
  world: WorldSources,
  furnitureId: string,
  options: FurniturePresenceOptions,
): void => {
  if (!registry.furniture.has(furnitureId)) {
    return;
  }
  const { target } = options;
  world.placedFurniture.add(furnitureId);
  const marginalPlaced = target ? target.marginal.placedFurnitureCounts : world.placedFurnitureCounts;
  const marginalDestructible = target ? target.marginal.destructibleFurnitureCounts : world.destructibleFurnitureCounts;
  addFiniteCap(marginalPlaced, furnitureId, 1);
  addFiniteCap(marginalDestructible, furnitureId, 1);
  if (!target?.variant) {
    addFiniteCap(world.directPlacedFurnitureCounts, furnitureId, 1);
    addFiniteCap(world.directDestructibleFurnitureCounts, furnitureId, 1);
  }
  recordFurnitureWearAndBoarding(world, furnitureId, options);
  recordFurnitureRemoval({
    world,
    furnitureId,
    removal: options.removal ?? { removable: true, takeApartBlockers: [], blockerIds: [] },
    target,
    lockId: options.lockId,
  });
  recordFurnitureLockPresence(world, furnitureId, options);
  recordFurniturePowerNode(registry, world, furnitureId, options);
};

const upsertWorldVehicle = (params: {
  readonly world: WorldSources;
  readonly vehicle: VehicleFittingSpec;
  readonly specKey: string;
  readonly directDelta: number;
  readonly outcomePlan?: readonly VehicleFittingPlan[] | undefined;
}): void => {
  const { world, vehicle, specKey, directDelta, outcomePlan } = params;
  const existingIdx = world.vehicleIdxBySpecKey.get(specKey);
  if (existingIdx !== undefined) {
    if (directDelta > 0) {
      const existing = world.vehicles[existingIdx]!;
      existing.count = Math.min(MAX_FINITE_CAP, existing.count + directDelta);
    }
    return;
  }
  world.vehicleIdxBySpecKey.set(specKey, world.vehicles.length);
  world.vehicles.push({
    blueprint: vehicle.blueprint,
    ...(vehicle.state === undefined ? {} : { state: vehicle.state }),
    ...(vehicle.removed ? { removed: vehicle.removed } : {}),
    ...(vehicle.open ? { open: vehicle.open } : {}),
    ...(vehicle.wear ? { wear: vehicle.wear } : {}),
    ...(vehicle.liquids ? { liquids: vehicle.liquids } : {}),
    ...(vehicle.charge ? { charge: vehicle.charge } : {}),
    ...(outcomePlan ? { outcomePlan } : {}),
    specKey,
    count: Math.min(MAX_FINITE_CAP, Math.max(0, directDelta)),
  });
};

const recordUncoveredVehicleFitting = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fitting: VehicleFittingPlan;
  readonly count: number;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, plan, fitting, count, target } = params;
  const { registry } = index;
  if (fitting.liquid && fitting.liquid.volumeMicrolitres > 0 && tankHasImmediateMountedFiller(fitting)) {
    recordLiquidStock({
      world,
      liquid: fitting.liquid.liquid,
      microlitres: fitting.liquid.volumeMicrolitres * count,
      source: 'vehicleTank',
      target,
    });
  }
  for (const owner of fitting.fillerOwners ?? []) {
    if (owner.shutCoverId !== undefined) {
      vehicleCoverGatedUnlocks(index, plan, owner.shutCoverId);
    }
  }
  for (const stowed of fitting.stowed) {
    recordItemStock({ index, world, itemId: stowed.item, cap: count, channel: 'placed', chargeShare: 1, target });
    noteConsumableFill(registry, world.maxConsumableFill, stowed.item, 1);
    addDefaultFitted({ index, world, itemId: stowed.item, count, channel: 'placed', target });
    recordVesselInitialLiquid({
      registry,
      world,
      itemId: stowed.item,
      count,
      fillShare: stowed.fillRange,
      target,
    });
  }
};

const recordConcreteVehicleOutcome = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly outcome: VehicleDrawOutcome;
  readonly count: number;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, outcome, count, target } = params;
  upsertWorldVehicle({
    world,
    vehicle: outcome.spec,
    specKey: outcome.outcomeKey,
    directDelta: target?.variant ? 0 : count,
    outcomePlan: outcome.plan,
  });
  if (target?.variant) {
    addVariantVehicleCount(target.variant.vehicles, outcome.outcomeKey, count);
  }
  for (const fitting of outcome.plan) {
    if (fitting.shutCoverId !== undefined) {
      // Touch covered cargo definitions through `index.registry` so `RegistryReadMemo` tracks their fields.
      vehicleCoverGatedUnlocks(index, outcome.plan, fitting.shutCoverId);
      continue;
    }
    recordUncoveredVehicleFitting({ index, world, plan: outcome.plan, fitting, count, target });
  }
};

const addMultiOutcomeVehicleGroup = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly specKey: string;
  readonly outcomes: readonly VehicleDrawOutcome[];
  readonly count: number;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, specKey, outcomes, count, target } = params;
  const parentChoice = target?.variant ? target.choices.at(-1) : undefined;
  const groupId = parentChoice
    ? `${parentChoice.group}#${parentChoice.variant}:~veh-draw:${specKey}`
    : `~veh-draw:${specKey}`;
  const existing = world.placementChoiceGroups.get(groupId);
  const baseChoices = target?.choices ?? [];
  const variantDeltas: PlacementVariantDelta[] = [];
  const variantMarginals: MarginalSummary[] = [];
  for (const [oIdx, outcome] of outcomes.entries()) {
    const childDelta = createVariantDelta();
    const childMarginal = emptyMarginalSummary();
    recordConcreteVehicleOutcome({
      index,
      world,
      outcome,
      count: 1,
      target: {
        marginal: childMarginal,
        variant: childDelta,
        choices: [...baseChoices, { group: groupId, variant: oIdx }],
      },
    });
    variantDeltas.push(childDelta);
    variantMarginals.push(childMarginal);
  }
  const scaledMarginal = scaleMarginalSummary(maxMarginalSummaries(variantMarginals), count);
  if (target) {
    sumMarginalInto(target.marginal, scaledMarginal);
  } else {
    applyMarginalToWorld(world, scaledMarginal);
  }
  if (existing) {
    world.placementChoiceGroups.set(groupId, {
      ...existing,
      initialCount: Math.min(MAX_FINITE_CAP, (existing.initialCount ?? 1) + count),
    });
    return;
  }
  world.placementChoiceGroups.set(groupId, {
    id: groupId,
    root: target?.variant === undefined,
    initialCount: count,
    variants: variantDeltas,
  });
  if (target?.variant) {
    target.variant.childGroups.push(groupId);
  }
};

const addVehiclePresence = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  vehicle: VehicleFittingSpec,
  options: { readonly count?: number | undefined; readonly target?: ResourceTarget | undefined } = {},
): void => {
  const { count = 1, target } = options;
  const { outcomes, truncated, drawVisits } = cachedVehicleDrawOutcomes(index, vehicle);
  world.wreckDrawVisits += drawVisits;
  if (truncated) {
    world.unprovenVehicleDraws.add(vehicleFittingSpecKey(vehicle));
  }
  if (outcomes.length === 0) {
    return;
  }
  if (outcomes.length === 1) {
    recordConcreteVehicleOutcome({ index, world, outcome: outcomes[0]!, count, target });
    return;
  }
  addMultiOutcomeVehicleGroup({
    index,
    world,
    specKey: vehicleFittingSpecKey(vehicle),
    outcomes,
    count,
    target,
  });
};

const addSingleOutfitStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly actor: ActorReachabilitySummary;
  readonly outfit: NonNullable<ReturnType<Registry['actorOutfits']['get']>>;
  readonly bagMultiplier: number;
  readonly replenishing: boolean;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, actor, outfit, bagMultiplier, replenishing, memo, target } = params;
  for (const [slot, recipe] of Object.entries(outfit.worn ?? {})) {
    if (actor.outfitBagMax !== undefined || actor.wearSlots.includes(slot)) {
      addFixedItemStock({
        index,
        world,
        row: recipe,
        context: CORPSE_CONTEXT,
        replenishing,
        multiplier: bagMultiplier,
        target,
      });
    }
  }
  const { carried } = outfit;
  if (carried?.kind === 'table') {
    addTableStock({
      index,
      world,
      tableId: carried.table,
      context: CORPSE_CONTEXT,
      required: true,
      count: bagMultiplier,
      replenishing,
      memo,
      target,
    });
  } else if (carried?.kind === 'fixed') {
    for (const row of carried.items) {
      addFixedItemStock({
        index,
        world,
        row,
        context: CORPSE_CONTEXT,
        replenishing,
        multiplier: bagMultiplier,
        target,
      });
    }
    if (carried.table !== undefined) {
      addTableStock({
        index,
        world,
        tableId: carried.table,
        context: CORPSE_CONTEXT,
        required: true,
        count: bagMultiplier,
        replenishing,
        memo,
        target,
      });
    }
  }
};

const buildOutfitOptionFromVariant = (tempVariant: MutableVariantDelta): LootRollOption => ({
  items: tempVariant.items,
  liquids: tempVariant.liquids,
  ...(tempVariant.pourableLiquids.length > 0 ? { pourableLiquids: tempVariant.pourableLiquids } : {}),
  ...(tempVariant.sealedFilledVessels.length > 0 ? { sealedFilledVessels: tempVariant.sealedFilledVessels } : {}),
  ...(tempVariant.brokenFilledVessels.length > 0 ? { brokenFilledVessels: tempVariant.brokenFilledVessels } : {}),
  damagedItems: tempVariant.damagedItems,
  subRolls: tempVariant.lootRolls.map((r) => ({ budgetId: r.budgetId, count: r.rolls })),
  ...(tempVariant.embeddedDonors.length > 0 ? { embeddedDonors: tempVariant.embeddedDonors } : {}),
});

const registerMultiEntryOutfitBudget = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly actor: ActorReachabilitySummary;
  readonly budgetId: string;
  readonly outfitIds: readonly string[];
  readonly bagMultiplier: number;
  readonly count: number;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, actor, budgetId, outfitIds, bagMultiplier, count, memo, target } = params;
  const { registry } = index;
  const options: LootRollOption[] = [];
  const marginals: MarginalSummary[] = [];
  for (const outfitId of outfitIds) {
    const outfit = registry.actorOutfits.get(outfitId);
    if (!outfit) {
      continue;
    }
    const tempVariant = createVariantDelta();
    const tempMarginal = emptyMarginalSummary();
    addSingleOutfitStock({
      index,
      world,
      actor,
      outfit,
      bagMultiplier,
      replenishing: false,
      memo,
      target: {
        marginal: tempMarginal,
        variant: tempVariant,
        choices: target?.choices ?? [],
      },
    });
    options.push(buildOutfitOptionFromVariant(tempVariant));
    marginals.push(tempMarginal);
  }
  if (options.length === 0) {
    return;
  }
  const budget: LootRollBudget = { id: budgetId, initialRolls: 0, options };
  if (target?.variant) {
    registerLootBudget(world, budget, 0);
    target.variant.lootRolls.push({ budgetId, rolls: count });
  } else {
    registerLootBudget(world, budget, count);
  }
  const scaledMarginal = scaleMarginalSummary(maxMarginalSummaries(marginals), count);
  if (target) {
    sumMarginalInto(target.marginal, scaledMarginal);
  } else {
    applyMarginalToWorld(world, scaledMarginal);
  }
};

const addActorOutfit = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly actorId: string;
  readonly mixId: string;
  readonly replenishing: boolean;
  readonly count?: number | undefined;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, actorId, mixId, replenishing, count = 1, memo, target } = params;
  const { registry } = index;
  const actor = readActorSummary(index, actorId);
  const mix = registry.outfitMixes.get(mixId);
  if (!(actor && mix) || count <= 0) {
    return;
  }
  const bagMultiplier = actor.outfitBagMax ?? 1;
  const activeEntries = mix.entries.filter((entry) => entry.weight > 0 && registry.actorOutfits.has(entry.outfit));
  if (activeEntries.length === 0) {
    return;
  }
  if (replenishing) {
    for (const entry of activeEntries) {
      const outfit = registry.actorOutfits.get(entry.outfit)!;
      addSingleOutfitStock({ index, world, actor, outfit, bagMultiplier, replenishing: true, memo, target });
    }
    return;
  }
  if (activeEntries.length === 1) {
    const outfit = registry.actorOutfits.get(activeEntries[0]!.outfit)!;
    addSingleOutfitStock({
      index,
      world,
      actor,
      outfit,
      bagMultiplier: Math.min(MAX_FINITE_CAP, bagMultiplier * count),
      replenishing: false,
      memo,
      target,
    });
    return;
  }
  const outfitIds = [...new Set(activeEntries.map((entry) => entry.outfit))].sort(compareCodeUnits);
  registerMultiEntryOutfitBudget({
    index,
    world,
    actor,
    budgetId: `~outfit:${actorId}:${mixId}`,
    outfitIds,
    bagMultiplier,
    count,
    memo,
    target,
  });
};

const addActorOutfitChoices = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly actorId: string;
  readonly mixIds: readonly string[];
  readonly count: number;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, actorId, mixIds, count, memo, target } = params;
  if (mixIds.length === 0 || count <= 0) {
    return;
  }
  if (mixIds.length === 1) {
    addActorOutfit({ index, world, actorId, mixId: mixIds[0]!, replenishing: false, count, memo, target });
    return;
  }
  const { registry } = index;
  const actor = readActorSummary(index, actorId);
  if (!actor) {
    return;
  }
  const bagMultiplier = actor.outfitBagMax ?? 1;
  const outfitIds = new Set<string>();
  for (const mixId of mixIds) {
    const mix = registry.outfitMixes.get(mixId);
    for (const entry of mix?.entries ?? []) {
      if (entry.weight > 0 && registry.actorOutfits.has(entry.outfit)) {
        outfitIds.add(entry.outfit);
      }
    }
  }
  const sorted = [...outfitIds].sort(compareCodeUnits);
  if (sorted.length === 0) {
    return;
  }
  if (sorted.length === 1) {
    const outfit = registry.actorOutfits.get(sorted[0]!)!;
    addSingleOutfitStock({
      index,
      world,
      actor,
      outfit,
      bagMultiplier: Math.min(MAX_FINITE_CAP, bagMultiplier * count),
      replenishing: false,
      memo,
      target,
    });
    return;
  }
  registerMultiEntryOutfitBudget({
    index,
    world,
    actor,
    budgetId: `~outfit:${actorId}:mixes:${[...mixIds].sort(compareCodeUnits).join(',')}`,
    outfitIds: sorted,
    bagMultiplier,
    count,
    memo,
    target,
  });
};

const emitFiniteActorSpawn = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly actorId: string;
  readonly outfitMixes?: readonly string[] | undefined;
  readonly count?: number | undefined;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, actorId, outfitMixes = [], count = 1, memo, target } = params;
  const actor = count > 0 ? readActorSummary(index, actorId) : undefined;
  if (!actor) {
    return;
  }
  world.actorTypes.add(actorId);
  if (target?.variant) {
    addVariantActorCount(target.variant.actorTypes, actorId, count);
  } else {
    world.directActorTypes.add(actorId);
    addFiniteCap(world.directActorDamageCounts, actorId, count);
  }
  const lootTable = actor.loot;
  if (lootTable !== undefined) {
    addTableStock({
      index,
      world,
      tableId: lootTable,
      context: CORPSE_CONTEXT,
      count,
      replenishing: false,
      memo,
      target,
    });
  }
  if (outfitMixes.length > 0) {
    addActorOutfitChoices({ index, world, actorId, mixIds: outfitMixes, count, memo, target });
  }
};

const emitActorChoiceDraws = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly entries: readonly { readonly actor: string; readonly weight: number }[];
  readonly draws: number;
  readonly outfitMixes?: readonly string[] | undefined;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly target?: ResourceTarget | undefined;
}): void => {
  const { index, world, entries, draws, outfitMixes = [], memo, target } = params;
  if (draws <= 0) {
    return;
  }
  const seen = new Set<string>();
  const eligible: string[] = [];
  for (const row of entries) {
    if (row.weight > 0 && readActorSummary(index, row.actor) !== undefined && !seen.has(row.actor)) {
      seen.add(row.actor);
      eligible.push(row.actor);
    }
  }
  if (eligible.length === 0) {
    return;
  }
  if (eligible.length === 1) {
    emitFiniteActorSpawn({ index, world, actorId: eligible[0]!, outfitMixes, count: draws, memo, target });
    return;
  }
  eligible.sort(compareCodeUnits);
  const options: LootRollOption[] = [];
  const marginals: MarginalSummary[] = [];
  for (const actorId of eligible) {
    const tempVariant = createVariantDelta();
    const tempMarginal = emptyMarginalSummary();
    emitFiniteActorSpawn({
      index,
      world,
      actorId,
      outfitMixes,
      count: 1,
      memo,
      target: {
        marginal: tempMarginal,
        variant: tempVariant,
        choices: target?.choices ?? [],
      },
    });
    options.push({
      ...buildOutfitOptionFromVariant(tempVariant),
      actorTypes: [actorId],
    });
    marginals.push(tempMarginal);
  }
  const mixPart = outfitMixes.length > 0 ? `:mix:${[...outfitMixes].sort(compareCodeUnits).join(',')}` : '';
  const budgetId = `~actorDraw:${eligible.join(',')}${mixPart}`;
  const budget: LootRollBudget = { id: budgetId, initialRolls: 0, options };
  if (target?.variant) {
    registerLootBudget(world, budget, 0);
    target.variant.lootRolls.push({ budgetId, rolls: draws });
  } else {
    registerLootBudget(world, budget, draws);
  }
  const scaledMarginal = scaleMarginalSummary(maxMarginalSummaries(marginals), draws);
  if (target) {
    sumMarginalInto(target.marginal, scaledMarginal);
  } else {
    applyMarginalToWorld(world, scaledMarginal);
  }
};

interface BuildingVisitContext {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly rootId: string;
  readonly style?: string | undefined;
  readonly buildingLootContext: LootContext;
  readonly fixedLoot?: readonly FixedLootOverrideDef[] | undefined;
  readonly grid: string;
  readonly wired: boolean;
  readonly fixture: boolean;
  readonly includeSpawns: boolean;
  readonly includeApproach: 'any' | 'trail' | 'none';
  readonly aftermathOdds?: AftermathOdds | undefined;
  readonly buildingOutfitMix?: string | undefined;
  readonly leafResolver: LeafSummaryResolver;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly switchOverrides: ReadonlyMap<string, boolean>;
  readonly placementKey: string;
  readonly outerChoices?: readonly ExclusiveTag[] | undefined;
  readonly outerVariant?: MutableVariantDelta | undefined;
}

const visitTemplatePiece = (
  ctx: BuildingVisitContext,
  transformed: TransformedPiece,
  options: {
    readonly overridesByPos: ReadonlyMap<string, FixedLootOverrideDef>;
    readonly serial: { value: number };
    readonly removal: PieceRemovalStatus;
    readonly target: ResourceTarget;
  },
): void => {
  const { index, world, buildingLootContext, grid, wired, fixture } = ctx;
  const { registry } = index;
  const piece = transformed.summary;
  const posKey = transformed.pos.join(',');
  const override = options.overridesByPos.get(posKey);
  const baseContext = withLootDepth(
    buildingLootContext,
    piece.lootDepth ?? transformed.inheritedDepth,
    override?.lootTier,
  );
  const usage = override?.lootUsage ?? piece.lootUsage;
  const pointContext: LootContext = usage === undefined ? baseContext : { ...baseContext, usage: [...usage] };
  const switchOverride = ctx.switchOverrides.get(`${piece.furniture}@${posKey}`);

  addFurniturePresence(registry, world, piece.furniture, {
    grid,
    wired,
    nodeId: `${ctx.placementKey}:${piece.furniture}:${nextCounterValue(options.serial)}`,
    storedShare: piece.stored,
    enabledOverride: switchOverride,
    lockId: piece.lockId,
    lockLocked: piece.lockLocked,
    boardingType: piece.boardingType,
    wear: piece.wear,
    removal: options.removal,
    target: options.target,
  });

  const fixedItems = [...(piece.items ?? []), ...(override?.items ?? [])];
  for (const row of fixedItems) {
    addFixedItemStock({ index, world, row, context: pointContext, fixture, target: options.target });
  }
  const def = registry.furniture.get(piece.furniture);
  if (piece.loot !== undefined && def?.container) {
    addTableStock({
      index,
      world,
      tableId: piece.loot,
      context: pointContext,
      required: fixedItems.some((item) => item.placement !== 'surface'),
      memo: ctx.memo,
      target: options.target,
    });
  }
};

const visitGroundLootPoint = (
  ctx: BuildingVisitContext,
  point: TemplateGroundLootSummary,
  inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'],
  target: ResourceTarget,
): void => {
  const { index, world, buildingLootContext, fixture } = ctx;
  const baseContext = withLootDepth(buildingLootContext, point.lootDepth ?? inheritedDepth);
  const pointContext: LootContext =
    point.lootUsage === undefined ? baseContext : { ...baseContext, usage: [...point.lootUsage] };
  if (point.supply.kind === 'table') {
    addTableStock({ index, world, tableId: point.supply.table, context: pointContext, memo: ctx.memo, target });
  } else if (point.supply.kind === 'fixed') {
    for (const row of point.supply.items) {
      addFixedItemStock({ index, world, row, context: pointContext, fixture, target });
    }
    if (point.supply.table !== undefined) {
      addTableStock({
        index,
        world,
        tableId: point.supply.table,
        context: pointContext,
        required: true,
        memo: ctx.memo,
        target,
      });
    }
  }
};

const recordTemplateSpawns = (
  ctx: BuildingVisitContext,
  spawns: readonly TemplateSummary['spawns'][number][],
  target: ResourceTarget,
): void => {
  if (!ctx.includeSpawns) {
    return;
  }
  const { index, world, memo } = ctx;
  for (const spawn of spawns) {
    const mix = spawn.outfitMix ?? ctx.buildingOutfitMix;
    emitFiniteActorSpawn({
      index,
      world,
      actorId: spawn.actor,
      outfitMixes: mix === undefined ? [] : [mix],
      count: 1,
      memo,
      target,
    });
  }
};

const collectTaggedPieces = (
  node: PlacementTreeNode,
  choices: readonly ExclusiveTag[],
  out: { readonly piece: TransformedPiece; readonly box: StandingPieceBox }[],
): void => {
  for (const piece of node.pieces) {
    out.push({
      piece,
      box: {
        furniture: piece.summary.furniture,
        pos: piece.pos,
        size: piece.size,
        ...(piece.summary.fixed ? { fixed: true as const } : {}),
        ...(piece.summary.lockId === undefined
          ? {}
          : { lockId: piece.summary.lockId, ...(piece.summary.lockLocked ? { lockLocked: true } : {}) }),
        ...(choices.length > 0 ? { exclusiveChoices: choices } : {}),
      },
    });
  }
  for (const group of node.childGroups) {
    for (const [vIdx, variant] of group.variants.entries()) {
      collectTaggedPieces(variant, [...choices, { group: group.id, variant: vIdx }], out);
    }
  }
};

const visitPlacementTree = (params: {
  readonly ctx: BuildingVisitContext;
  readonly node: PlacementTreeNode;
  readonly choices: readonly ExclusiveTag[];
  readonly variant: MutableVariantDelta | undefined;
  readonly overridesByPos: ReadonlyMap<string, FixedLootOverrideDef>;
  readonly removalByPiece: ReadonlyMap<TransformedPiece, PieceRemovalStatus>;
  readonly serial: { value: number };
}): MarginalSummary => {
  const { ctx, node, choices, variant, overridesByPos, removalByPiece, serial } = params;
  const { world } = ctx;
  if (node.hasSolid) {
    (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }
  for (const block of node.blocks) {
    world.placedBlocks.add(block);
    if (variant) {
      pushUniqueString(variant.blocks, block);
    } else {
      world.directPlacedBlocks.add(block);
    }
  }
  const marginal = emptyMarginalSummary();
  const target: ResourceTarget = { marginal, variant, choices };
  for (const piece of node.pieces) {
    visitTemplatePiece(ctx, piece, {
      overridesByPos,
      serial,
      removal: removalByPiece.get(piece) ?? { removable: true, takeApartBlockers: [], blockerIds: [] },
      target,
    });
  }
  for (const { point, inheritedDepth } of node.groundLoot) {
    visitGroundLootPoint(ctx, point, inheritedDepth, target);
  }
  for (const vehicle of node.vehicles) {
    addVehiclePresence(ctx.index, world, vehicle, { target });
  }
  recordTemplateSpawns(ctx, node.spawns, target);

  for (const group of node.childGroups) {
    const variantDeltas: PlacementVariantDelta[] = [];
    const variantMarginals: MarginalSummary[] = [];
    for (const [vIdx, childNode] of group.variants.entries()) {
      const childDelta = createVariantDelta();
      const childMarginal = visitPlacementTree({
        ctx,
        node: childNode,
        choices: [...choices, { group: group.id, variant: vIdx }],
        variant: childDelta,
        overridesByPos,
        removalByPiece,
        serial,
      });
      variantDeltas.push(childDelta);
      variantMarginals.push(childMarginal);
    }
    world.placementChoiceGroups.set(group.id, {
      id: group.id,
      root: variant === undefined,
      variants: variantDeltas,
    });
    if (variant) {
      variant.childGroups.push(group.id);
    }
    sumMarginalInto(marginal, maxMarginalSummaries(variantMarginals));
  }
  return marginal;
};

const recordBuildingApproachSurface = (ctx: BuildingVisitContext): void => {
  const { index, world, rootId } = ctx;
  if (ctx.includeApproach === 'none') {
    return;
  }
  const approach = rootApproachOf(index.registry, rootId);
  if (!approach) {
    return;
  }
  const accepted = ctx.includeApproach === 'any' || (ctx.includeApproach === 'trail' && approach.kind === 'trail');
  if (!(accepted && index.registry.blockIds.has(approach.surface))) {
    return;
  }
  world.placedBlocks.add(approach.surface);
  if (ctx.outerVariant) {
    pushUniqueString(ctx.outerVariant.blocks, approach.surface);
  } else {
    world.directPlacedBlocks.add(approach.surface);
  }
  const blk = index.registry.blocks[index.registry.blockIds.get(approach.surface)!];
  if (blk?.solid) {
    (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }
};

const visitBuildingPlacement = (ctx: BuildingVisitContext): MarginalSummary => {
  const { index, world, rootId, style, fixedLoot, grid, wired } = ctx;
  const outerChoices = ctx.outerChoices ?? [];
  if (wired) {
    (world.powerWorld.wiredGrids as Set<string>).add(grid);
    if (outerChoices.length > 0) {
      (world.powerWorld.wiredGridChoices as Map<string, readonly ExclusiveTag[]>).set(grid, outerChoices);
    }
  }
  const overridesByPos = new Map<string, FixedLootOverrideDef>();
  for (const override of fixedLoot ?? []) {
    overridesByPos.set(override.at.join(','), override);
  }
  const tree = expandPlacementTree({
    index,
    rootId,
    placementKey: ctx.placementKey,
    style,
    resolver: ctx.leafResolver,
    odds: ctx.aftermathOdds,
  });
  const taggedPieces: { readonly piece: TransformedPiece; readonly box: StandingPieceBox }[] = [];
  collectTaggedPieces(tree, outerChoices, taggedPieces);
  const baseBlockerIdx = world.conditionalBlockers.length;
  const { statuses: removalStatuses, blockers: newBlockers } = evaluatePieceRemovability(
    index.registry,
    taggedPieces.map((entry) => entry.box),
    baseBlockerIdx,
  );
  if (newBlockers.length > 0) {
    world.conditionalBlockers.push(...newBlockers);
  }
  const removalByPiece = new Map<TransformedPiece, PieceRemovalStatus>();
  for (const [i, entry] of taggedPieces.entries()) {
    removalByPiece.set(entry.piece, removalStatuses[i]!);
  }
  const marginal = visitPlacementTree({
    ctx,
    node: tree,
    choices: outerChoices,
    variant: ctx.outerVariant,
    overridesByPos,
    removalByPiece,
    serial: { value: 0 },
  });
  recordBuildingApproachSurface(ctx);
  if (outerChoices.length === 0) {
    applyMarginalToWorld(world, marginal);
  }
  return marginal;
};

const addDirectBlock = (registry: Registry, world: WorldSources, blockId: string | undefined): void => {
  if (blockId === undefined) {
    return;
  }
  const idx = registry.blockIds.get(blockId);
  if (idx === undefined) {
    return;
  }
  world.placedBlocks.add(blockId);
  world.directPlacedBlocks.add(blockId);
  if (registry.blocks[idx]?.solid) {
    (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }
};

const addPaletteBlockIds = (registry: Registry, world: WorldSources, ids: readonly number[]): void => {
  for (const id of ids) {
    const def = registry.blocks[id];
    if (!def) {
      continue;
    }
    world.placedBlocks.add(def.id);
    world.directPlacedBlocks.add(def.id);
    if (def.solid) {
      (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
    }
  }
};

const addCoverProfileBlocks = (
  registry: Registry,
  world: WorldSources,
  treeBlocks: readonly number[],
  profile: NonNullable<
    NonNullable<ReturnType<Registry['siteGeneration']['get']>>['vegetation']
  >['regionProfiles'][string],
): void => {
  if ((profile.density ?? 0) > 0) {
    addPaletteBlockIds(registry, world, treeBlocks);
  }
  addDirectBlock(registry, world, profile.surface);
  if (profile.mix) {
    addDirectBlock(registry, world, profile.mix.fallback);
    for (const layer of profile.mix.layers) {
      addDirectBlock(registry, world, layer.surface);
    }
  }
};

const addNaturalPaletteBlocks = (
  registry: Registry,
  world: WorldSources,
  options: { readonly includeTrees: boolean; readonly coverClasses?: readonly string[] },
): void => {
  const siteGen = claimed(registry.siteGeneration, 'authoredSite');
  if (!siteGen) {
    return;
  }
  const palette = sitePalette(registry);
  const treeBlocks = [palette.trees.trunk, palette.trees.branch, palette.trees.leaves, palette.leafLitter];
  addPaletteBlockIds(registry, world, [
    palette.terrain.grass,
    palette.terrain.dirt,
    palette.terrain.rock,
    palette.terrain.sand,
    palette.terrain.water,
    ...(options.includeTrees ? treeBlocks : []),
  ]);
  const regionProfiles = siteGen.vegetation?.regionProfiles ?? {};
  for (const classId of options.coverClasses ?? []) {
    const profile = regionProfiles[classId];
    if (profile) {
      addCoverProfileBlocks(registry, world, treeBlocks, profile);
    }
  }
};

const buildSwitchOverrideMap = (starts: readonly StartDef[] | undefined): Map<string, boolean> => {
  const overrides = new Map<string, boolean>();
  for (const start of starts ?? []) {
    for (const entry of start.switches ?? []) {
      if ('at' in entry) {
        overrides.set(`${entry.furniture}@${entry.at.join(',')}`, entry.enabled);
      }
    }
  }
  return overrides;
};

const addPoolBuildingSources = (
  registry: Registry,
  poolId: string,
): readonly { readonly id: string; readonly style?: string | undefined }[] =>
  (registry.mapPools.get(poolId)?.choices ?? [])
    .filter(({ weight, atLeast }) => weight > 0 || atLeast !== undefined)
    .map(({ ref }) => ({ id: ref.id, ...(ref.style ? { style: ref.style } : {}) }));

const extractLayoutShowroom = (index: StaticReachabilityIndex, world: WorldSources, layout: SiteLayoutDef): void => {
  const { showroom } = layout;
  if (!showroom) {
    return;
  }
  const showroomGrid = showroom.grid ?? `showroom:${layout.id}`;
  (world.powerWorld.wiredGrids as Set<string>).add(showroomGrid);
  if (showroom.catalogue && index.registry.catalogueRows.size > 0) {
    addDirectBlock(index.registry, world, showroom.catalogue.floor);
  }
  for (const [sIdx, slot] of showroom.slots.entries()) {
    addFurniturePresence(index.registry, world, slot.furniture, {
      grid: showroomGrid,
      wired: true,
      nodeId: `showroom:${layout.id}:${slot.furniture}:${sIdx}`,
    });
    for (const item of slot.items ?? []) {
      addFixedItemStock({ index, world, row: item, context: layout.lootContext, fixture: true });
    }
  }
};

const buildLayoutOutfitResolver = (registry: Registry, layout: SiteLayoutDef) => {
  const s = TEMPLATE_BLOCK_SIZE;
  const rectBlocks = (r: { readonly x0: number; readonly z0: number; readonly x1: number; readonly z1: number }) => ({
    x0: r.x0 / s,
    z0: r.z0 / s,
    x1: r.x1 / s,
    z1: r.z1 / s,
  });
  const populationSources = layout.buildings
    .filter(
      (b) =>
        registry.templates.has(b.template) ||
        registry.mapAssemblies.has(b.template) ||
        registry.mapPieces.has(b.template),
    )
    .map((building) => ({
      ...rectBlocks(buildingFootprint(registry, building)),
      outfitMix: building.outfitMix,
    }));
  const population = layout.population && {
    ...layout.population,
    areas: layout.population.areas.map(({ bounds, bottom, top, ...sourceArea }) => ({
      ...sourceArea,
      bounds: rectBlocks(bounds),
      bottom: bottom / s,
      top: top / s,
    })),
  };
  return (position: readonly [number, number, number], explicitMix?: string): string | undefined =>
    populationOutfitMix(
      [position[0] / s, position[1] / s, position[2] / s],
      population,
      populationSources,
      explicitMix,
    );
};

const resolveSettlementHordeActorId = (index: StaticReachabilityIndex): string | undefined => {
  const claimants = index.settlementHordeClaimants;
  if (claimants.length > 1) {
    throw new Error(`competing claimants for capability "settlementHorde": ${claimants.join(', ')}`);
  }
  const [actorId] = claimants;
  return actorId === undefined ? undefined : readActorSummary(index, actorId)?.id;
};

const extractLayoutActors = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly layout: SiteLayoutDef;
  readonly env: ExtractionEnv;
  readonly outfitMixAt: (position: readonly [number, number, number], explicitMix?: string) => string | undefined;
}): void => {
  const { index, world, layout, env, outfitMixAt } = params;
  for (const spawn of layout.actors) {
    if ((spawn.chance ?? 1) > 0) {
      const mix = outfitMixAt(spawn.position, spawn.outfitMix);
      emitFiniteActorSpawn({
        index,
        world,
        actorId: spawn.type,
        outfitMixes: mix === undefined ? [] : [mix],
        count: 1,
        memo: env.memo,
      });
    }
  }
  for (const horde of layout.hordes ?? []) {
    const type = horde.type ?? resolveSettlementHordeActorId(index);
    if (type === undefined) {
      continue;
    }
    const [, maxMembers] = horde.members ?? HORDE_MEMBERS;
    const mix = outfitMixAt(horde.position);
    emitFiniteActorSpawn({
      index,
      world,
      actorId: type,
      outfitMixes: mix === undefined ? [] : [mix],
      count: maxMembers,
      memo: env.memo,
    });
  }
};

const extractLayoutSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  layout: SiteLayoutDef,
  env: ExtractionEnv,
): void => {
  const { registry } = index;
  const outfitMixAt = buildLayoutOutfitResolver(registry, layout);
  const includeApproach = layout.tracks.length > 0 ? 'any' : 'none';
  for (const [bIdx, building] of layout.buildings.entries()) {
    const rootCtx = rootLootContextOf(registry, building.template) ?? layout.lootContext;
    const buildingLootContext: LootContext = building.lootContext ?? {
      usage: rootCtx.usage,
      tier: layout.lootContext.tier,
    };
    visitBuildingPlacement({
      index,
      world,
      rootId: building.template,
      buildingLootContext,
      fixedLoot: building.fixedLoot,
      grid: building.grid ?? `layout:${layout.id}#${bIdx}`,
      wired: building.wired !== false,
      fixture: layout.demo === true,
      includeSpawns: layout.authoredMarkers !== false,
      includeApproach,
      aftermathOdds: innerAftermathOdds(layout.aftermathOdds, building.aftermathOdds),
      buildingOutfitMix: building.outfitMix ?? outfitMixAt(building.position),
      leafResolver: env.leafResolver,
      memo: env.memo,
      switchOverrides: env.switchOverrides,
      placementKey: `layout:${layout.id}:${nextCounterValue(env.placementCounter)}`,
    });
  }
  for (const vehicle of layout.vehicles ?? []) {
    addVehiclePresence(index, world, vehicle);
  }
  extractLayoutShowroom(index, world, layout);
  extractLayoutActors({ index, world, layout, env, outfitMixAt });
  for (const track of layout.tracks) {
    addDirectBlock(registry, world, track.surface);
  }
  for (const paving of layout.paving ?? []) {
    addDirectBlock(registry, world, paving.surface);
  }
  const coverClasses = layout.cover?.rules.flatMap((rule) => rule.classes) ?? [];
  addNaturalPaletteBlocks(registry, world, {
    includeTrees: layout.woodlands.length > 0,
    coverClasses,
  });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const addOccupantActors = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly occupants:
    | {
        readonly count: readonly [number, number];
        readonly actors: readonly { readonly actor: string; readonly weight: number }[];
      }
    | undefined;
  readonly multiplier?: number | undefined;
  readonly memo: Map<string, LootTableWalkResult>;
}): void => {
  const { index, world, occupants, multiplier = 1, memo } = params;
  if (!occupants || occupants.count[1] <= 0 || multiplier <= 0) {
    return;
  }
  emitActorChoiceDraws({
    index,
    world,
    entries: occupants.actors,
    draws: Math.min(MAX_FINITE_CAP, occupants.count[1] * multiplier),
    memo,
  });
};

type ComposedSourceVisitor = (params: {
  readonly rootId: string;
  readonly gridKey: string;
  readonly style?: string | undefined;
  readonly outerChoices?: readonly ExclusiveTag[] | undefined;
  readonly outerVariant?: MutableVariantDelta | undefined;
}) => MarginalSummary;

const visitExclusiveComposedSources = (params: {
  readonly world: WorldSources;
  readonly groupId: string;
  readonly sources: readonly { readonly id: string; readonly style?: string | undefined }[];
  readonly gridKeyPrefix: string;
  readonly visitSourceId: ComposedSourceVisitor;
}): void => {
  const { world, groupId, sources, gridKeyPrefix, visitSourceId } = params;
  if (sources.length === 0) {
    return;
  }
  if (sources.length === 1) {
    const only = sources[0]!;
    visitSourceId({ rootId: only.id, gridKey: `${gridKeyPrefix}:${only.id}`, style: only.style });
    return;
  }
  const variantDeltas: PlacementVariantDelta[] = [];
  const variantMarginals: MarginalSummary[] = [];
  for (const [vIdx, source] of sources.entries()) {
    const delta = createVariantDelta();
    const marginal = visitSourceId({
      rootId: source.id,
      gridKey: `${gridKeyPrefix}:${source.id}:${vIdx}`,
      style: source.style,
      outerChoices: [{ group: groupId, variant: vIdx }],
      outerVariant: delta,
    });
    variantDeltas.push(delta);
    variantMarginals.push(marginal);
  }
  world.placementChoiceGroups.set(groupId, { id: groupId, root: true, variants: variantDeltas });
  applyMarginalToWorld(world, maxMarginalSummaries(variantMarginals));
};

const extractComposedCompoundAsk = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenarioId: string,
  options: {
    readonly ask: Extract<ComposedSiteDef['asks'][number], { readonly kind: 'compound' }>;
    readonly visitSourceId: ComposedSourceVisitor;
    readonly memo: Map<string, LootTableWalkResult>;
  },
): void => {
  const { registry } = index;
  const { ask, visitSourceId, memo } = options;
  for (const child of ask.children) {
    const sources =
      child.template === undefined ? addPoolBuildingSources(registry, child.pool!) : [{ id: child.template }];
    visitExclusiveComposedSources({
      world,
      groupId: `composed:${scenarioId}:pool:${ask.id}:${child.id}`,
      sources,
      gridKeyPrefix: `composed:${scenarioId}:${ask.id}:${child.id}`,
      visitSourceId,
    });
  }
  addDirectBlock(registry, world, ask.paving?.surface);
  addOccupantActors({ index, world, occupants: ask.occupants, multiplier: 1, memo });
};

const hasFunctionalPowerNode = (registry: Registry, nodes: readonly StaticPowerNode[]): boolean =>
  nodes.some((node) => {
    const def = registry.furniture.get(node.furniture);
    if (!def?.power) {
      return false;
    }
    const device = registry.powerDevices.get(def.power.device);
    return device?.kind !== 'consumer' || def.workstation !== undefined || def.charger !== undefined;
  });

const tagChoicesForCopy = (
  choices: readonly ExclusiveTag[] | undefined,
  copyTag: ExclusiveTag,
): readonly ExclusiveTag[] =>
  (choices ?? []).map((tag) => (tag.group === copyTag.group && tag.variant === copyTag.variant ? copyTag : tag));

const cloneFillVariantPowerCopy = (params: {
  readonly world: WorldSources;
  readonly baseNodes: readonly StaticPowerNode[];
  readonly groupId: string;
  readonly variantIdx: number;
  readonly copy: number;
}): void => {
  const { world, baseNodes, groupId, variantIdx, copy } = params;
  const nodes = world.powerWorld.nodes as StaticPowerNode[];
  const wiredGrids = world.powerWorld.wiredGrids as Set<string>;
  const wiredGridChoices = world.powerWorld.wiredGridChoices as Map<string, readonly ExclusiveTag[]>;
  const seenGrids = new Set<string>();
  const copyTag: ExclusiveTag = { group: groupId, variant: variantIdx, minCount: copy };
  for (const node of baseNodes) {
    const nextGrid = node.grid === undefined ? undefined : `${node.grid}#copy${copy}`;
    nodes.push({
      ...node,
      id: `${node.id}#copy${copy}`,
      grid: nextGrid,
      exclusiveChoices: tagChoicesForCopy(node.exclusiveChoices, copyTag),
    });
    if (nextGrid !== undefined && !seenGrids.has(nextGrid)) {
      seenGrids.add(nextGrid);
      if (wiredGrids.has(node.grid!)) {
        wiredGrids.add(nextGrid);
        wiredGridChoices.set(nextGrid, [copyTag]);
      }
    }
  }
};

const cloneFillVariantPowerCopies = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly baseNodes: readonly StaticPowerNode[];
  readonly groupId: string;
  readonly variantIdx: number;
  readonly maxCopies: number;
}): void => {
  const { registry, world, baseNodes, groupId, variantIdx, maxCopies } = params;
  if (maxCopies <= 1 || !hasFunctionalPowerNode(registry, baseNodes)) {
    return;
  }
  for (let copy = 2; copy <= maxCopies; copy += 1) {
    cloneFillVariantPowerCopy({ world, baseNodes, groupId, variantIdx, copy });
  }
};

interface FillPoolCandidate {
  readonly ref: { readonly id: string; readonly style?: string | undefined };
  readonly cap: number;
}

const placeForcedFillChoices = (params: {
  readonly choices: NonNullable<ReturnType<Registry['mapPools']['get']>>['choices'];
  readonly count: number;
  readonly gridKeyPrefix: string;
  readonly visitSourceId: ComposedSourceVisitor;
}): { readonly forcedByIdx: readonly number[]; readonly remaining: number } => {
  const { choices, count, gridKeyPrefix, visitSourceId } = params;
  let remaining = count;
  const forcedByIdx = new Array<number>(choices.length).fill(0);
  for (let i = 0; i < choices.length && remaining > 0; i += 1) {
    const choice = choices[i]!;
    const take = Math.min(choice.atLeast ?? 0, remaining);
    forcedByIdx[i] = take;
    remaining -= take;
    for (let k = 0; k < take; k += 1) {
      visitSourceId({
        rootId: choice.ref.id,
        gridKey: `${gridKeyPrefix}:forced:${i}:${k}:${choice.ref.id}`,
        style: choice.ref.style,
      });
    }
  }
  return { forcedByIdx, remaining };
};

const collectWeightedFillCandidates = (
  choices: NonNullable<ReturnType<Registry['mapPools']['get']>>['choices'],
  forcedByIdx: readonly number[],
  remaining: number,
): { readonly weighted: readonly FillPoolCandidate[]; readonly totalSlots: number } => {
  const weighted: FillPoolCandidate[] = [];
  let totalCap = 0;
  for (let i = 0; i < choices.length && remaining > 0; i += 1) {
    const choice = choices[i]!;
    if (choice.weight <= 0) {
      continue;
    }
    const remCap = choice.atMost === undefined ? remaining : Math.max(0, choice.atMost - forcedByIdx[i]!);
    if (remCap <= 0) {
      continue;
    }
    const cap = Math.min(remaining, remCap);
    weighted.push({ ref: choice.ref, cap });
    totalCap = Math.min(remaining, totalCap + cap);
  }
  return { weighted, totalSlots: Math.min(remaining, totalCap) };
};

const emitWeightedFillSlots = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly weighted: readonly FillPoolCandidate[];
  readonly totalSlots: number;
  readonly groupId: string;
  readonly gridKeyPrefix: string;
  readonly visitSourceId: ComposedSourceVisitor;
}): void => {
  const { registry, world, weighted, totalSlots, groupId, gridKeyPrefix, visitSourceId } = params;
  if (totalSlots <= 0 || weighted.length === 0) {
    return;
  }
  if (weighted.length === 1) {
    const only = weighted[0]!.ref;
    for (let k = 0; k < totalSlots; k += 1) {
      visitSourceId({
        rootId: only.id,
        gridKey: `${gridKeyPrefix}:only:${k}:${only.id}`,
        style: only.style,
      });
    }
    return;
  }
  const variantDeltas: PlacementVariantDelta[] = [];
  const variantMarginals: MarginalSummary[] = [];
  const caps = weighted.map((w) => w.cap);
  const hasBindingCaps = caps.some((c) => c < totalSlots);
  for (const [vIdx, entry] of weighted.entries()) {
    const nodesBefore = world.powerWorld.nodes.length;
    const delta = createVariantDelta();
    const marginal = visitSourceId({
      rootId: entry.ref.id,
      gridKey: `${gridKeyPrefix}:${entry.ref.id}:${vIdx}`,
      style: entry.ref.style,
      outerChoices: [{ group: groupId, variant: vIdx }],
      outerVariant: delta,
    });
    const addedNodes = world.powerWorld.nodes.slice(nodesBefore);
    cloneFillVariantPowerCopies({
      registry,
      world,
      baseNodes: addedNodes,
      groupId,
      variantIdx: vIdx,
      maxCopies: Math.min(totalSlots, entry.cap),
    });
    variantDeltas.push(delta);
    variantMarginals.push(marginal);
  }
  world.placementChoiceGroups.set(groupId, {
    id: groupId,
    root: true,
    variants: variantDeltas,
    ...(totalSlots > 1 ? { initialCount: totalSlots } : {}),
    ...(hasBindingCaps ? { variantCaps: caps } : {}),
  });
  applyMarginalToWorld(world, boundedMaxMarginalSummaries(variantMarginals, totalSlots, caps));
};

const extractFillPoolRow = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly poolId: string;
  readonly count: number;
  readonly occupants:
    | {
        readonly count: readonly [number, number];
        readonly actors: readonly { readonly actor: string; readonly weight: number }[];
      }
    | undefined;
  readonly groupId: string;
  readonly gridKeyPrefix: string;
  readonly visitSourceId: ComposedSourceVisitor;
  readonly memo: Map<string, LootTableWalkResult>;
}): void => {
  const { index, world, poolId, count, occupants, groupId, gridKeyPrefix, visitSourceId, memo } = params;
  const { registry } = index;
  const pool = registry.mapPools.get(poolId);
  if (!pool || count <= 0) {
    return;
  }
  const { forcedByIdx, remaining } = placeForcedFillChoices({
    choices: pool.choices,
    count,
    gridKeyPrefix,
    visitSourceId,
  });
  const totalForced = count - remaining;
  const { weighted, totalSlots } = collectWeightedFillCandidates(pool.choices, forcedByIdx, remaining);
  emitWeightedFillSlots({ registry, world, weighted, totalSlots, groupId, gridKeyPrefix, visitSourceId });
  const totalPlacedCells = totalForced + totalSlots;
  if (occupants && totalPlacedCells > 0) {
    addOccupantActors({ index, world, occupants, multiplier: totalPlacedCells, memo });
  }
};

const extractComposedFillAsk = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ComposedSiteDef,
  options: {
    readonly ask: Extract<ComposedSiteDef['asks'][number], { readonly kind: 'fill' }>;
    readonly visitSourceId: ComposedSourceVisitor;
    readonly memo: Map<string, LootTableWalkResult>;
  },
): void => {
  const { ask, visitSourceId, memo } = options;
  for (const [rowIdx, row] of ask.mix.entries()) {
    if (row.count <= 0) {
      continue;
    }
    extractFillPoolRow({
      index,
      world,
      poolId: row.pool,
      count: row.count,
      occupants: row.occupants,
      groupId: `composed:${scenario.id}:fill:${ask.id}:mix:${rowIdx}`,
      gridKeyPrefix: `composed:${scenario.id}:${ask.id}:mix:${rowIdx}`,
      visitSourceId,
      memo,
    });
  }
  // A fill `rest` row with `emptyShare >= 1` leaves 100% of remaining cells empty and places nothing.
  if ((ask.rest.emptyShare ?? 0) < 1) {
    const totalGridCells = fillCells(scenario.bounds, ask.cellMetres).length;
    const unconditionalMixCount = ask.mix.reduce((sum, row) => sum + (row.distance ? 0 : row.count), 0);
    const maxRestCells = Math.round(
      Math.max(0, totalGridCells - unconditionalMixCount) * (1 - (ask.rest.emptyShare ?? 0)),
    );
    if (maxRestCells > 0) {
      extractFillPoolRow({
        index,
        world,
        poolId: ask.rest.pool,
        count: maxRestCells,
        occupants: ask.rest.occupants,
        groupId: `composed:${scenario.id}:fill:${ask.id}:rest`,
        gridKeyPrefix: `composed:${scenario.id}:${ask.id}:rest`,
        visitSourceId,
        memo,
      });
    }
  }
};

const extractComposedPlaceAsk = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenarioId: string,
  options: {
    readonly ask: Extract<ComposedSiteDef['asks'][number], { readonly kind: 'place' }>;
    readonly visitSourceId: ComposedSourceVisitor;
  },
): void => {
  const { ask, visitSourceId } = options;
  const sources =
    ask.template === undefined ? addPoolBuildingSources(index.registry, ask.pool!) : [{ id: ask.template }];
  visitExclusiveComposedSources({
    world,
    groupId: `composed:${scenarioId}:pool:${ask.id}`,
    sources,
    gridKeyPrefix: `composed:${scenarioId}:${ask.id}`,
    visitSourceId,
  });
  for (const vehicle of ask.vehicles ?? []) {
    addVehiclePresence(index, world, vehicle);
  }
};

const extractComposedAsk = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ComposedSiteDef,
  options: {
    readonly ask: ComposedSiteDef['asks'][number];
    readonly visitSourceId: ComposedSourceVisitor;
    readonly memo: Map<string, LootTableWalkResult>;
  },
): void => {
  const { registry } = index;
  const { ask, visitSourceId, memo } = options;
  if (ask.kind === 'place') {
    extractComposedPlaceAsk(index, world, scenario.id, { ask, visitSourceId });
  } else if (ask.kind === 'compound') {
    extractComposedCompoundAsk(index, world, scenario.id, { ask, visitSourceId, memo });
  } else if (ask.kind === 'fill') {
    extractComposedFillAsk(index, world, scenario, { ask, visitSourceId, memo });
  } else if (ask.kind === 'roads') {
    for (const road of ask.roads) {
      addDirectBlock(registry, world, registry.roadProfiles.get(road.profile)?.surface);
    }
  }
};

const extractComposedSiteActors = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ComposedSiteDef,
  env: ExtractionEnv,
): void => {
  const roamingDraws = scenario.population.roaming.reduce((sum, group) => sum + group.members[1], 0);
  if (roamingDraws > 0) {
    const entries = [...index.ordinarySpawnWeights].map(([actor, weight]) => ({ actor, weight }));
    emitActorChoiceDraws({ index, world, entries, draws: roamingDraws, memo: env.memo });
  }
  for (const rule of scenario.eventRules) {
    for (const effect of rule.effects) {
      for (const member of effect.members) {
        emitFiniteActorSpawn({ index, world, actorId: member.actor, count: member.count, memo: env.memo });
      }
    }
  }
  for (const row of scenario.waves?.roster ?? []) {
    world.actorTypes.add(row.actor);
    world.directActorTypes.add(row.actor);
    env.replenishingActors.add(row.actor);
  }
};

const extractComposedSiteSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ComposedSiteDef,
  env: ExtractionEnv,
): void => {
  const { registry } = index;
  const includeApproach =
    scenario.asks.some((a) => a.kind === 'roads') || (scenario.links?.length ?? 0) > 0 ? 'any' : 'none';
  const visitSourceId: ComposedSourceVisitor = ({ rootId, gridKey, style, outerChoices, outerVariant }) => {
    const rootCtx = rootLootContextOf(registry, rootId) ?? scenario.lootContext;
    return visitBuildingPlacement({
      index,
      world,
      rootId,
      style,
      buildingLootContext: { usage: rootCtx.usage, tier: scenario.lootContext.tier },
      grid: gridKey,
      wired: true,
      fixture: false,
      includeSpawns: scenario.population.authoredMarkers,
      includeApproach,
      aftermathOdds: scenario.aftermathOdds,
      leafResolver: env.leafResolver,
      memo: env.memo,
      switchOverrides: env.switchOverrides,
      placementKey: `composed:${scenario.id}:${nextCounterValue(env.placementCounter)}`,
      outerChoices,
      outerVariant,
    });
  };
  for (const ask of scenario.asks) {
    extractComposedAsk(index, world, scenario, {
      ask,
      visitSourceId,
      memo: env.memo,
    });
  }
  extractComposedSiteActors(index, world, scenario, env);
  const coverClasses = scenario.cover?.rules.flatMap((rule) => rule.classes) ?? [];
  addNaturalPaletteBlocks(registry, world, {
    includeTrees: scenario.woodlands.length > 0,
    coverClasses,
  });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const collectCityPopulationMixes = (scenario: CityScenarioDef): Set<string> => {
  const popMixes = new Set<string>();
  if (scenario.population.outfit?.defaultOutfitMix) {
    popMixes.add(scenario.population.outfit.defaultOutfitMix);
  }
  for (const area of scenario.population.outfit?.areas ?? []) {
    popMixes.add(area.outfitMix);
  }
  for (const lot of scenario.city.lots ?? []) {
    if (lot.outfitMix) {
      popMixes.add(lot.outfitMix);
    }
  }
  return popMixes;
};

const addCompositionFixedLoot = (
  scenario: CityScenarioDef,
  addFixedFor: (templateId: string, overrides: readonly FixedLootOverrideDef[] | undefined) => void,
): void => {
  const { composition } = scenario;
  if (!composition) {
    return;
  }
  addFixedFor(scenario.serviceTemplate, composition.fixedLoot);
  for (const lead of composition.leads) {
    addFixedFor(lead.template, lead.fixedLoot);
  }
  for (const event of composition.events ?? []) {
    addFixedFor(event.template, event.fixedLoot);
  }
  for (const stop of composition.stops ?? []) {
    const lot = scenario.city.lots?.find(({ id }) => id === stop.lot);
    if (lot?.source && lot.source.kind !== 'pool') {
      addFixedFor(lot.source.id, stop.fixedLoot);
    }
  }
};

const collectCityFixedLoot = (
  scenario: CityScenarioDef,
  starts: readonly StartDef[] | undefined,
): Map<string, FixedLootOverrideDef[]> => {
  const fixedLootByTemplate = new Map<string, FixedLootOverrideDef[]>();
  const addFixedFor = (templateId: string, overrides: readonly FixedLootOverrideDef[] | undefined) => {
    if (!overrides || overrides.length === 0) {
      return;
    }
    const list = fixedLootByTemplate.get(templateId) ?? [];
    list.push(...overrides);
    fixedLootByTemplate.set(templateId, list);
  };
  addCompositionFixedLoot(scenario, addFixedFor);
  for (const start of starts ?? []) {
    if (start.site === scenario.id && start.placement) {
      addFixedFor(start.placement.template, start.placement.fixedLoot);
    }
  }
  return fixedLootByTemplate;
};

const addCitySettlementPressureActors = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  env: ExtractionEnv,
  popMixes: readonly string[],
): void => {
  for (const [type, weight] of index.ordinarySpawnWeights) {
    if (weight <= 0) {
      continue;
    }
    world.actorTypes.add(type);
    world.directActorTypes.add(type);
    env.replenishingActors.add(type);
    if (popMixes.length > 0) {
      const mixes = env.replenishingActorOutfits.get(type) ?? new Set<string>();
      for (const mix of popMixes) {
        mixes.add(mix);
      }
      env.replenishingActorOutfits.set(type, mixes);
    }
  }
};

const extractCityEventRuleActors = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly eventRules: CityScenarioDef['eventRules'];
  readonly popMixes: readonly string[];
  readonly memo: Map<string, LootTableWalkResult>;
}): void => {
  const { index, world, eventRules, popMixes, memo } = params;
  for (const rule of eventRules) {
    for (const effect of rule.effects) {
      for (const member of effect.members) {
        emitFiniteActorSpawn({
          index,
          world,
          actorId: member.actor,
          outfitMixes: popMixes,
          count: member.count,
          memo,
        });
      }
    }
  }
};

const extractCityActors = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: CityScenarioDef,
  env: ExtractionEnv,
): void => {
  const popMixes = [...collectCityPopulationMixes(scenario)];
  if (scenario.population.hordes > 0) {
    const actorId = resolveSettlementHordeActorId(index);
    if (actorId !== undefined) {
      emitFiniteActorSpawn({
        index,
        world,
        actorId,
        outfitMixes: popMixes,
        count: scenario.population.hordes * HORDE_MEMBERS[1],
        memo: env.memo,
      });
    }
  }
  if (scenario.population.settlementPressure) {
    addCitySettlementPressureActors(index, world, env, popMixes);
  }
  extractCityEventRuleActors({
    index,
    world,
    eventRules: scenario.eventRules,
    popMixes,
    memo: env.memo,
  });
};

const extractCityScenarioSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: CityScenarioDef,
  env: ExtractionEnv,
): void => {
  const { registry } = index;
  const content = scenarioSources(registry, [scenario], env.starts);
  const fixedLootByTemplate = collectCityFixedLoot(scenario, env.starts);
  const allTemplates = new Set<string>([
    ...content.templates,
    ...(scenario.city.streetProps ?? []),
    ...(scenario.city.perimeter?.lining ? [scenario.city.perimeter.lining.assembly] : []),
    ...(scenario.city.perimeter?.gate ? [scenario.city.perimeter.gate.assembly] : []),
  ]);
  for (const templateId of allTemplates) {
    const rootCtx = rootLootContextOf(registry, templateId);
    if (!rootCtx) {
      continue;
    }
    visitBuildingPlacement({
      index,
      world,
      rootId: templateId,
      buildingLootContext: rootCtx,
      fixedLoot: fixedLootByTemplate.get(templateId),
      grid: `city:${scenario.id}:${templateId}`,
      wired: true,
      fixture: false,
      includeSpawns: scenario.population.authoredMarkers,
      includeApproach: 'trail',
      aftermathOdds: scenario.aftermathOdds,
      buildingOutfitMix: scenario.population.outfit?.defaultOutfitMix,
      leafResolver: env.leafResolver,
      memo: env.memo,
      switchOverrides: env.switchOverrides,
      placementKey: `city:${scenario.id}:${nextCounterValue(env.placementCounter)}`,
    });
  }
  if (scenario.city.perimeter) {
    addDirectBlock(registry, world, scenario.city.perimeter.block);
    if (scenario.city.perimeter.wire) {
      addDirectBlock(registry, world, scenario.city.perimeter.wire.block);
    }
  }
  extractCityActors(index, world, scenario, env);
  addNaturalPaletteBlocks(registry, world, { includeTrees: false });
  if (claimed(registry.siteGeneration, 'authoredSite')) {
    addPaletteBlockIds(registry, world, [sitePalette(registry).paving]);
  }
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const extractStressCitySources = (index: StaticReachabilityIndex, world: WorldSources, env: ExtractionEnv): void => {
  const { registry } = index;
  if (registry.cityBenchmarks.size !== 1) {
    return;
  }
  const grid = benchmarkCityGrid(registry);
  const templateIds = new Set<string>();
  for (const choice of [...grid.templates, ...(grid.ring?.templates ?? [])]) {
    if (choice.weight > 0 && choice.atMost !== 0) {
      templateIds.add(choice.id);
    }
  }
  for (const prop of grid.streetProps ?? []) {
    templateIds.add(prop);
  }
  for (const templateId of templateIds) {
    const rootCtx = rootLootContextOf(registry, templateId);
    if (!rootCtx) {
      continue;
    }
    visitBuildingPlacement({
      index,
      world,
      rootId: templateId,
      buildingLootContext: rootCtx,
      grid: `stress-city:${templateId}`,
      wired: true,
      fixture: false,
      // `StressCity` (`CitySite`) spawns no actors.
      includeSpawns: false,
      includeApproach: 'trail',
      leafResolver: env.leafResolver,
      memo: env.memo,
      switchOverrides: env.switchOverrides,
      placementKey: `stress-city:${nextCounterValue(env.placementCounter)}`,
    });
  }
  addNaturalPaletteBlocks(registry, world, { includeTrees: false });
  if (claimed(registry.siteGeneration, 'authoredSite')) {
    addPaletteBlockIds(registry, world, [sitePalette(registry).paving]);
  }
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const collectOccupiedKitSlots = (kit: StartDef['kit']): Map<string, Set<string>> => {
  const occupied = new Map<string, Set<string>>();
  for (const entry of kit) {
    if (entry.destination.kind !== 'slot') {
      continue;
    }
    let slots = occupied.get(entry.destination.parent);
    if (!slots) {
      slots = new Set();
      occupied.set(entry.destination.parent, slots);
    }
    slots.add(entry.destination.slot);
  }
  return occupied;
};

const addStartCylinderChambers = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  entry: StartDef['kit'][number],
  count: number,
): void => {
  if (!entry.cylinder) {
    return;
  }
  const calibre = firearmCalibreOf(index.registry, entry.item);
  for (const chamber of entry.cylinder.chambers) {
    if (chamber.state === 'round') {
      world.startCartridges.add(chamber.roundType);
      recordItemStock({ index, world, itemId: chamber.roundType, cap: count, channel: 'placed' });
    } else if (chamber.state === 'case' && calibre !== undefined) {
      const caseId = spentCaseId(calibre);
      world.startCaseItems.add(caseId);
      recordItemStock({ index, world, itemId: caseId, cap: count, channel: 'placed' });
    }
  }
};

const addStartKitEntry = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  entry: StartDef['kit'][number],
  occupiedSlotsByParent: ReadonlyMap<string, ReadonlySet<string>>,
): void => {
  const { registry } = index;
  if (!registry.items.has(entry.item)) {
    return;
  }
  const count = entry.count ?? 1;
  recordItemStock({
    index,
    world,
    itemId: entry.item,
    cap: count,
    channel: 'placed',
    chargeShare: entry.fill ?? 1,
    condition: entry.condition,
  });
  if (entry.condition !== undefined && entry.condition < 1) {
    recordDamagedItemBin(world.damagedItemBins, entry.item, { count, condition: entry.condition });
    recordDamagedItemBin(world.directDamagedItemBins, entry.item, { count, condition: entry.condition });
  }
  noteConsumableFill(registry, world.maxConsumableFill, entry.item, entry.fill ?? 1);
  recordVesselInitialLiquid({
    registry,
    world,
    itemId: entry.item,
    count,
    fillShare: entry.fill,
    condition: entry.condition,
  });
  const skipSlots = new Set<string>([...(entry.emptySlots ?? []), ...(occupiedSlotsByParent.get(entry.id) ?? [])]);
  addDefaultFitted({
    index,
    world,
    itemId: entry.item,
    count,
    skipSlots,
    channel: 'placed',
  });
  for (const round of [...(entry.cartridges ?? []), ...(entry.tube ?? [])]) {
    world.startCartridges.add(round);
    recordItemStock({ index, world, itemId: round, cap: count, channel: 'placed' });
  }
  addStartCylinderChambers(index, world, entry, count);
};

const addStartKitSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  starts: readonly StartDef[] | undefined,
  extraItems: ReadonlySet<string> | undefined,
): void => {
  const { registry } = index;
  for (const start of starts ?? []) {
    if ((start.fires?.length ?? 0) > 0) {
      (world as { hasFires: boolean }).hasFires = true;
    }
    const occupied = collectOccupiedKitSlots(start.kit);
    for (const entry of start.kit) {
      addStartKitEntry(index, world, entry, occupied);
    }
  }
  for (const itemId of extraItems ?? []) {
    if (!registry.items.has(itemId)) {
      continue;
    }
    recordItemStock({ index, world, itemId, cap: 1, channel: 'placed', chargeShare: 1 });
    noteConsumableFill(registry, world.maxConsumableFill, itemId, 1);
    recordVesselInitialLiquid({ registry, world, itemId, count: 1 });
    addDefaultFitted({ index, world, itemId, count: 1, channel: 'placed' });
  }
};

const isActorHostile = (index: StaticReachabilityIndex, actorId: string): boolean =>
  readActorSummary(index, actorId)?.hostile ?? false;

const collectExplicitSiteSelections = (
  registry: Registry,
  siteIds: ReadonlySet<string>,
  pushLayout: (layout: SiteLayoutDef | undefined) => void,
  scenarios: ScenarioDef[],
): void => {
  for (const siteId of siteIds) {
    const layout = registry.layouts.get(siteId);
    if (layout && !layout.demo) {
      pushLayout(layout);
    }
    const scenario = registry.scenarios.get(siteId);
    if (scenario) {
      scenarios.push(scenario);
    }
  }
};

const collectSelectedSites = (
  registry: Registry,
  scope: WorldExtractionScope,
): { readonly layouts: SiteLayoutDef[]; readonly scenarios: ScenarioDef[] } => {
  const layouts: SiteLayoutDef[] = [];
  const scenarios: ScenarioDef[] = [];
  const seenLayoutIds = new Set<string>();
  const pushLayout = (layout: SiteLayoutDef | undefined) => {
    if (layout && !seenLayoutIds.has(layout.id)) {
      seenLayoutIds.add(layout.id);
      layouts.push(layout);
    }
  };

  if (scope.sites === undefined) {
    for (const layout of registry.layouts.values()) {
      if (!layout.demo) {
        pushLayout(layout);
      }
    }
    scenarios.push(...registry.scenarios.values());
  } else {
    collectExplicitSiteSelections(registry, scope.sites, pushLayout, scenarios);
  }
  for (const { site } of scope.starts ?? []) {
    if (scope.sites === undefined || scope.sites.has(site)) {
      const layout = registry.layouts.get(site);
      if (layout?.demo) {
        pushLayout(layout);
      }
    }
  }
  return { layouts, scenarios };
};

const wantsBuiltinSite = (registry: Registry, scope: WorldExtractionScope, siteId: string): boolean => {
  if (registry.layouts.has(siteId) || registry.scenarios.has(siteId)) {
    return false;
  }
  if (scope.sites?.has(siteId)) {
    return true;
  }
  const selected = scope.sites === undefined || scope.sites.has(siteId);
  return selected && (scope.starts ?? []).some((start) => start.site === siteId);
};

const populateExclusivePowerResourceGroups = (index: StaticReachabilityIndex, world: WorldSources): void => {
  const target = world.powerWorld.exclusiveResourceGroups as Map<string, PlacementChoiceGroup>;
  target.clear();
  const budgetHasResource = new Map<string, boolean>();
  const checkBudget = (budgetId: string, visiting: Set<string>): boolean => {
    const cached = budgetHasResource.get(budgetId);
    if (cached !== undefined) {
      return cached;
    }
    if (visiting.has(budgetId)) {
      return false;
    }
    const budget = world.lootRollBudgets.get(budgetId);
    if (!budget) {
      budgetHasResource.set(budgetId, false);
      return false;
    }
    visiting.add(budgetId);
    let relevant = false;
    for (const option of budget.options) {
      if (
        option.liquids.length > 0 ||
        (option.embeddedDonors?.length ?? 0) > 0 ||
        option.items.some(({ item }) => isCableItem(index.registry, item)) ||
        option.subRolls.some(({ budgetId: subId }) => checkBudget(subId, visiting))
      ) {
        relevant = true;
        break;
      }
    }
    visiting.delete(budgetId);
    budgetHasResource.set(budgetId, relevant);
    return relevant;
  };
  const hasResource = new Map<string, boolean>();
  const variantHasPowerResource = (variant: PlacementChoiceGroup['variants'][number]): boolean => {
    let relevant =
      variant.liquids.length > 0 ||
      variant.cableCount > 0 ||
      variant.embeddedDonors.length > 0 ||
      variant.lootRolls.some(({ budgetId }) => checkBudget(budgetId, new Set()));
    for (const childId of variant.childGroups) {
      if (checkGroup(childId)) {
        relevant = true;
      }
    }
    return relevant;
  };
  const checkGroup = (groupId: string): boolean => {
    const cached = hasResource.get(groupId);
    if (cached !== undefined) {
      return cached;
    }
    const group = world.placementChoiceGroups.get(groupId);
    if (!group) {
      hasResource.set(groupId, false);
      return false;
    }
    let relevant = false;
    for (const variant of group.variants) {
      if (variantHasPowerResource(variant)) {
        relevant = true;
      }
    }
    hasResource.set(groupId, relevant);
    if (relevant) {
      target.set(groupId, group);
    }
    return relevant;
  };
  for (const groupId of world.placementChoiceGroups.keys()) {
    checkGroup(groupId);
  }
};

const finalizeWorldSources = (index: StaticReachabilityIndex, world: WorldSources, env: ExtractionEnv): void => {
  const { registry } = index;
  for (const actorId of env.replenishingActors) {
    world.actorTypes.add(actorId);
    world.directActorTypes.add(actorId);
    world.replenishingActors.add(actorId);
    const lootTable = readActorSummary(index, actorId)?.loot;
    if (lootTable !== undefined) {
      addTableStock({ index, world, tableId: lootTable, context: CORPSE_CONTEXT, replenishing: true, memo: env.memo });
    }
    for (const mixId of env.replenishingActorOutfits.get(actorId) ?? []) {
      addActorOutfit({ index, world, actorId, mixId, replenishing: true, memo: env.memo });
    }
  }
  for (const item of world.placed) {
    world.found.add(item);
  }
  for (const item of world.rolled) {
    world.found.add(item);
  }
  for (const item of world.found) {
    if (registry.items.get(item)?.ammo) {
      world.startCartridges.add(item);
    }
  }
  populateExclusivePowerResourceGroups(index, world);
  (world as { hasActors: boolean }).hasActors = world.actorTypes.size > 0;
  (world as { hasHostileActors: boolean }).hasHostileActors = [...world.actorTypes].some((id) =>
    isActorHostile(index, id),
  );
};

interface SiteWorldFragment {
  readonly world: WorldSources;
  readonly replenishingActors: ReadonlySet<string>;
  readonly replenishingActorOutfits: ReadonlyMap<string, ReadonlySet<string>>;
}

const mergeSet = <T>(target: Set<T>, source: ReadonlySet<T>): void => {
  for (const item of source) {
    target.add(item);
  }
};

const mergeMaxMap = (target: Map<string, number>, source: ReadonlyMap<string, number>): void => {
  for (const [id, value] of source) {
    const prev = target.get(id) ?? 0;
    if (value > prev) {
      target.set(id, value);
    }
  }
};

const mergeCountMap = (target: Map<string, number>, source: ReadonlyMap<string, number>): void => {
  for (const [id, count] of source) {
    addFiniteCap(target, id, count);
  }
};

const mergeDamagedItemBins = (
  target: Map<string, DamagedItemBin[]>,
  source: ReadonlyMap<string, readonly DamagedItemBin[]>,
): void => {
  for (const [id, bins] of source) {
    for (const bin of bins) {
      recordDamagedItemBin(target, id, bin);
    }
  }
};

const mergeDamagedFurnitureBins = (
  target: Map<string, DamagedFurnitureBin[]>,
  source: ReadonlyMap<string, readonly DamagedFurnitureBin[]>,
): void => {
  for (const [id, bins] of source) {
    for (const bin of bins) {
      recordDamagedFurnitureBin(target, id, bin.count, bin.wear);
    }
  }
};

const mergeConsumableCellBins = (
  target: Map<string, ConsumableCellBin[]>,
  source: ReadonlyMap<string, readonly ConsumableCellBin[]>,
): void => {
  for (const [id, bins] of source) {
    for (const bin of bins) {
      recordConsumableCellBin({
        binsMap: target,
        itemId: id,
        count: bin.count,
        charge: bin.charge,
        energyMicrojoules: bin.energyMicrojoules,
        condition: bin.condition,
        maxCondition: bin.maxCondition,
        maxInclusive: bin.maxInclusive,
        conditionSupport: bin.conditionSupport,
        keepZero: true,
      });
    }
  }
};

const remapGroupBlockerIds = (group: PlacementChoiceGroup, offset: number): PlacementChoiceGroup => {
  if (offset <= 0 || !group.variants.some((v) => (v.conditionalRemovals?.length ?? 0) > 0)) {
    return group;
  }
  return {
    ...group,
    variants: group.variants.map((v) =>
      (v.conditionalRemovals?.length ?? 0) === 0
        ? v
        : {
            ...v,
            conditionalRemovals: v.conditionalRemovals!.map((c) => ({
              ...c,
              blockerIds: c.blockerIds.map((id) => id + offset),
            })),
          },
    ),
  };
};

const mergePlacementChoiceGroups = (target: WorldSources, src: WorldSources, blockerOffset: number): void => {
  for (const [groupId, rawGroup] of src.placementChoiceGroups) {
    const group = remapGroupBlockerIds(rawGroup, blockerOffset);
    const existing = target.placementChoiceGroups.get(groupId);
    if (existing && group.root && groupId.startsWith('~veh-draw:')) {
      target.placementChoiceGroups.set(groupId, {
        ...existing,
        initialCount: Math.min(MAX_FINITE_CAP, (existing.initialCount ?? 1) + (group.initialCount ?? 1)),
      });
    } else {
      target.placementChoiceGroups.set(groupId, group);
    }
  }
};

const mergeBrokenFilledVesselMap = (
  target: Map<string, BrokenFilledVesselEntry[]>,
  src: ReadonlyMap<string, readonly BrokenFilledVesselEntry[]>,
): void => {
  for (const entries of src.values()) {
    for (const entry of entries) {
      addBrokenFilledVesselEntry(target, entry);
    }
  }
};

const mergeWorldVesselMaps = (target: WorldSources, src: WorldSources): void => {
  for (const [itemId, liquids] of src.filledVesselLiquids) {
    for (const liquid of liquids) {
      recordFilledVesselLiquid(target, itemId, liquid);
    }
  }
  for (const entries of src.replenishingFilledPourableVessels.values()) {
    for (const entry of entries) {
      addReplenishingFilledPourableEntry(target.replenishingFilledPourableVessels, entry);
    }
  }
  mergeBrokenFilledVesselMap(target.sealedFilledVessels, src.sealedFilledVessels);
  mergeBrokenFilledVesselMap(target.directSealedFilledVessels, src.directSealedFilledVessels);
  mergeBrokenFilledVesselMap(target.brokenFilledVessels, src.brokenFilledVessels);
  mergeBrokenFilledVesselMap(target.directBrokenFilledVessels, src.directBrokenFilledVessels);
};

const mergeLiquidVolumeMap = (target: Map<string, number>, src: ReadonlyMap<string, number>): void => {
  for (const [liquid, volume] of src) {
    addLiquidVolume(target, liquid, volume);
  }
};

const mergeEmbeddedDonorMap = (
  target: Map<string, EmbeddedCraftedDonor[]>,
  src: ReadonlyMap<string, readonly EmbeddedCraftedDonor[]>,
): void => {
  for (const [itemId, entries] of src) {
    const list = target.get(itemId) ?? [];
    list.push(...entries);
    target.set(itemId, list);
  }
};

const mergeWorldMaps = (target: WorldSources, src: WorldSources, blockerOffset: number): void => {
  mergeCountMap(target.finiteItemCaps, src.finiteItemCaps);
  mergeCountMap(target.directFiniteItemCaps, src.directFiniteItemCaps);
  mergeCountMap(target.directPristineItemCaps, src.directPristineItemCaps);
  mergeCountMap(target.directEmptyVesselCounts, src.directEmptyVesselCounts);
  mergeCountMap(target.directServiceableEmptyVesselCounts, src.directServiceableEmptyVesselCounts);
  for (const [id, charge] of src.directConsumableCharge) {
    const prev = target.directConsumableCharge.get(id) ?? 0;
    target.directConsumableCharge.set(
      id,
      prev === Number.POSITIVE_INFINITY || charge === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : prev + charge,
    );
  }
  mergeConsumableCellBins(target.directConsumableCellBins, src.directConsumableCellBins);
  mergeDamagedItemBins(target.damagedItemBins, src.damagedItemBins);
  mergeDamagedItemBins(target.directDamagedItemBins, src.directDamagedItemBins);
  mergeDamagedFurnitureBins(target.damagedFurnitureBins, src.damagedFurnitureBins);
  mergeDamagedFurnitureBins(target.directDamagedFurnitureBins, src.directDamagedFurnitureBins);
  mergeLiquidVolumeMap(target.liquidVolumeMicrolitres, src.liquidVolumeMicrolitres);
  mergeLiquidVolumeMap(target.directLiquidVolumeMicrolitres, src.directLiquidVolumeMicrolitres);
  mergeLiquidVolumeMap(target.pourableLiquidVolumeMicrolitres, src.pourableLiquidVolumeMicrolitres);
  mergeLiquidVolumeMap(target.directPourableLiquidVolumeMicrolitres, src.directPourableLiquidVolumeMicrolitres);
  mergeLiquidVolumeMap(
    target.directFinitePourableLiquidVolumeMicrolitres,
    src.directFinitePourableLiquidVolumeMicrolitres,
  );
  mergeLiquidVolumeMap(target.vehicleTankLiquidVolumeMicrolitres, src.vehicleTankLiquidVolumeMicrolitres);
  mergeLiquidVolumeMap(target.directVehicleTankLiquidVolumeMicrolitres, src.directVehicleTankLiquidVolumeMicrolitres);
  mergeEmbeddedDonorMap(target.embeddedCraftedDonors, src.embeddedCraftedDonors);
  mergeEmbeddedDonorMap(target.directEmbeddedCraftedDonors, src.directEmbeddedCraftedDonors);
  mergeMaxMap(target.maxConsumableFill, src.maxConsumableFill);
  mergeCountMap(target.placedFurnitureCounts, src.placedFurnitureCounts);
  mergeCountMap(target.directPlacedFurnitureCounts, src.directPlacedFurnitureCounts);
  mergeCountMap(target.destructibleFurnitureCounts, src.destructibleFurnitureCounts);
  mergeCountMap(target.directDestructibleFurnitureCounts, src.directDestructibleFurnitureCounts);
  mergeCountMap(target.removableFurnitureCounts, src.removableFurnitureCounts);
  mergeCountMap(target.directRemovableFurnitureCounts, src.directRemovableFurnitureCounts);
  mergeCountMap(target.placedBoardingCounts, src.placedBoardingCounts);
  mergeCountMap(target.directPlacedBoardingCounts, src.directPlacedBoardingCounts);
  mergeCountMap(target.directPlacedLockedDoorFurnitureCounts, src.directPlacedLockedDoorFurnitureCounts);
  mergeCountMap(target.directPlacedLockedKeyedDoorCounts, src.directPlacedLockedKeyedDoorCounts);
  mergeCountMap(target.directPlacedUnlockedKeyedDoorCounts, src.directPlacedUnlockedKeyedDoorCounts);
  mergeCountMap(target.directFixedKeyedDoorCounts, src.directFixedKeyedDoorCounts);
  for (const [lockId, furns] of src.placedDoorLockFurniture) {
    let dest = target.placedDoorLockFurniture.get(lockId);
    if (!dest) {
      dest = new Set();
      target.placedDoorLockFurniture.set(lockId, dest);
    }
    mergeSet(dest, furns);
  }
  mergeWorldVesselMaps(target, src);
  for (const budget of src.lootRollBudgets.values()) {
    registerLootBudget(target, budget, budget.initialRolls);
  }
  mergePlacementChoiceGroups(target, src, blockerOffset);
};

const mergeSiteFragment = (target: WorldSources, env: ExtractionEnv, fragment: SiteWorldFragment): void => {
  const { world: src } = fragment;
  const blockerOffset = target.conditionalBlockers.length;
  mergeSet(target.placed, src.placed);
  mergeSet(target.rolled, src.rolled);
  mergeSet(target.pristineItems, src.pristineItems);
  mergeSet(target.replenishingItems, src.replenishingItems);
  mergeSet(target.replenishingPristineItems, src.replenishingPristineItems);
  mergeSet(target.replenishingEmptyVessels, src.replenishingEmptyVessels);
  mergeSet(target.replenishingServiceableEmptyVessels, src.replenishingServiceableEmptyVessels);
  mergeSet(target.filledLiquids, src.filledLiquids);
  mergeSet(target.replenishingLiquids, src.replenishingLiquids);
  mergeSet(target.replenishingPourableLiquids, src.replenishingPourableLiquids);
  mergeSet(target.startCartridges, src.startCartridges);
  mergeSet(target.startCaseItems, src.startCaseItems);
  mergeSet(target.placedFurniture, src.placedFurniture);
  mergeSet(target.placedBoardings, src.placedBoardings);
  mergeSet(target.placedDoorLocks, src.placedDoorLocks);
  mergeSet(target.directPlacedDoorLocks, src.directPlacedDoorLocks);
  mergeSet(target.placedLockedDoorFurniture, src.placedLockedDoorFurniture);
  mergeSet(target.directPlacedLockedDoorFurniture, src.directPlacedLockedDoorFurniture);
  mergeSet(target.placedUnlockedKeyedDoors, src.placedUnlockedKeyedDoors);
  mergeSet(target.directPlacedUnlockedKeyedDoors, src.directPlacedUnlockedKeyedDoors);
  mergeSet(target.placedBlocks, src.placedBlocks);
  mergeSet(target.directPlacedBlocks, src.directPlacedBlocks);
  mergeSet(target.actorTypes, src.actorTypes);
  mergeSet(target.directActorTypes, src.directActorTypes);
  mergeCountMap(target.directActorDamageCounts, src.directActorDamageCounts);
  mergeSet(target.powerWorld.wiredGrids as Set<string>, src.powerWorld.wiredGrids);
  for (const [grid, tags] of src.powerWorld.wiredGridChoices ?? []) {
    (target.powerWorld.wiredGridChoices as Map<string, readonly ExclusiveTag[]>).set(grid, tags);
  }
  mergeWorldMaps(target, src, blockerOffset);
  for (const b of src.conditionalBlockers) {
    target.conditionalBlockers.push(
      blockerOffset > 0 && b.aboveBlockers.length > 0
        ? { ...b, aboveBlockers: b.aboveBlockers.map((id) => id + blockerOffset) }
        : b,
    );
  }
  for (const c of src.conditionallyRemovableFurniture) {
    target.conditionallyRemovableFurniture.push(
      blockerOffset > 0 && c.blockerIds.length > 0
        ? { ...c, blockerIds: c.blockerIds.map((id) => id + blockerOffset) }
        : c,
    );
  }
  (target.powerWorld.nodes as StaticPowerNode[]).push(...src.powerWorld.nodes);
  for (const vehicle of src.vehicles) {
    upsertWorldVehicle({
      world: target,
      vehicle,
      specKey: vehicle.specKey,
      directDelta: vehicle.count,
      outcomePlan: vehicle.outcomePlan,
    });
  }
  mergeSet(target.unprovenVehicleDraws, src.unprovenVehicleDraws);
  target.wreckDrawVisits += src.wreckDrawVisits;
  if (src.hasSolidWorld) {
    (target as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }
  if (src.hasFires) {
    (target as { hasFires: boolean }).hasFires = true;
  }
  mergeSet(env.replenishingActors, fragment.replenishingActors);
  for (const [actorId, mixes] of fragment.replenishingActorOutfits) {
    const dest = env.replenishingActorOutfits.get(actorId) ?? new Set<string>();
    mergeSet(dest, mixes);
    env.replenishingActorOutfits.set(actorId, dest);
  }
};

const extractSiteWithMemo = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  env: ExtractionEnv,
  site: {
    readonly cacheKey: string | undefined;
    readonly run: (siteIndex: StaticReachabilityIndex, siteWorld: WorldSources, siteEnv: ExtractionEnv) => void;
  },
): void => {
  const { reuse, compiled } = env.leafResolver;
  if (!(reuse && site.cacheKey) || compiled || env.switchOverrides.size > 0) {
    site.run(index, world, env);
    return;
  }
  const memoKey = `${site.cacheKey}|idx:${reachabilityStaticKey(index)}`;
  const fragment = reuse.run(index.registry, memoKey, (reading): SiteWorldFragment => {
    const localWorld = createWorldAccumulator();
    const localEnv: ExtractionEnv = {
      leafResolver: { reuse, localSummaries: new Map() },
      memo: new Map(),
      replenishingActors: new Set(),
      replenishingActorOutfits: new Map(),
      switchOverrides: new Map(),
      placementCounter: { value: 0 },
      starts: [],
    };
    site.run(withIndexRegistry(index, reading), localWorld, localEnv);
    return {
      world: localWorld,
      replenishingActors: localEnv.replenishingActors,
      replenishingActorOutfits: localEnv.replenishingActorOutfits,
    };
  });
  mergeSiteFragment(world, env, fragment);
};

const extractScenarioSite = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ScenarioDef,
  env: ExtractionEnv,
): void => {
  if (scenario.kind === 'composedSite') {
    extractSiteWithMemo(index, world, env, {
      cacheKey: `reachability:site:composed:${scenario.id}`,
      run: (siteIndex, siteWorld, siteEnv) => {
        const current = siteIndex.registry.scenarios.get(scenario.id);
        if (current?.kind === 'composedSite') {
          extractComposedSiteSources(siteIndex, siteWorld, current, siteEnv);
        }
      },
    });
    return;
  }
  const hasStartPlacement = (env.starts ?? []).some((s) => s.site === scenario.id && s.placement !== undefined);
  extractSiteWithMemo(index, world, env, {
    cacheKey: hasStartPlacement ? undefined : `reachability:site:city:${scenario.id}`,
    run: (siteIndex, siteWorld, siteEnv) => {
      const current = siteIndex.registry.scenarios.get(scenario.id);
      if (current && current.kind !== 'composedSite') {
        extractCityScenarioSources(siteIndex, siteWorld, current, siteEnv);
      }
    },
  });
};

export const extractWorldSources = (index: StaticReachabilityIndex, scope: WorldExtractionScope = {}): WorldSources => {
  const { registry } = index;
  const world = createWorldAccumulator();
  const env: ExtractionEnv = {
    leafResolver: { compiled: scope.compiled, reuse: scope.reuse, localSummaries: new Map() },
    memo: new Map(),
    replenishingActors: new Set(),
    replenishingActorOutfits: new Map(),
    switchOverrides: buildSwitchOverrideMap(scope.starts),
    placementCounter: { value: 0 },
    starts: scope.starts,
  };

  const { layouts, scenarios } = collectSelectedSites(registry, scope);
  for (const layout of layouts) {
    extractSiteWithMemo(index, world, env, {
      cacheKey: `reachability:site:layout:${layout.id}`,
      run: (siteIndex, siteWorld, siteEnv) => {
        const current = siteIndex.registry.layouts.get(layout.id);
        if (current) {
          extractLayoutSources(siteIndex, siteWorld, current, siteEnv);
        }
      },
    });
  }
  for (const scenario of scenarios) {
    extractScenarioSite(index, world, scenario, env);
  }
  if (wantsBuiltinSite(registry, scope, 'city')) {
    extractSiteWithMemo(index, world, env, {
      cacheKey: 'reachability:site:stressCity',
      run: (siteIndex, siteWorld, siteEnv) => extractStressCitySources(siteIndex, siteWorld, siteEnv),
    });
  }
  if (wantsBuiltinSite(registry, scope, 'forest')) {
    addNaturalPaletteBlocks(registry, world, { includeTrees: true });
    (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }

  addStartKitSources(index, world, scope.starts, scope.items);
  finalizeWorldSources(index, world, env);
  return world;
};

// ---- Guaranteed structural floor extraction (zero random loot, recursive intersection) ----

interface GuaranteedBundle {
  readonly items: Map<string, number>;
  readonly pristineItems: Map<string, number>;
  readonly damagedItemBins: Map<string, DamagedItemBin[]>;
  readonly consumableCharge: Map<string, number>;
  readonly consumableCellBins: Map<string, ConsumableCellBin[]>;
  readonly nonEssentialRemovableFurniture: Map<string, number>;
  readonly nonEssentialFurniture: Map<string, number>;
  readonly allFurniture: Map<string, number>;
  readonly boardings: Map<string, number>;
  readonly blocks: Set<string>;
  readonly filledLiquids: Set<string>;
  readonly liquidVolumeMicrolitres: Map<string, number>;
  readonly pourableLiquidVolumeMicrolitres: Map<string, number>;
  readonly sealedFilledVessels: Map<string, SealedFilledVesselEntry[]>;
  readonly maxConsumableFill: Map<string, number>;
}

interface GuaranteedWalkEnv {
  readonly index: StaticReachabilityIndex;
  readonly leafResolver: LeafSummaryResolver;
  readonly memo: Map<string, GuaranteedBundle>;
}

const emptyBundle = (): GuaranteedBundle => ({
  items: new Map(),
  pristineItems: new Map(),
  damagedItemBins: new Map(),
  consumableCharge: new Map(),
  consumableCellBins: new Map(),
  nonEssentialRemovableFurniture: new Map(),
  nonEssentialFurniture: new Map(),
  allFurniture: new Map(),
  boardings: new Map(),
  blocks: new Set(),
  filledLiquids: new Set(),
  liquidVolumeMicrolitres: new Map(),
  pourableLiquidVolumeMicrolitres: new Map(),
  sealedFilledVessels: new Map(),
  maxConsumableFill: new Map(),
});

const unionBundles = (bundles: readonly GuaranteedBundle[]): GuaranteedBundle => {
  const out = emptyBundle();
  for (const bundle of bundles) {
    mergeCountMap(out.items, bundle.items);
    mergeCountMap(out.pristineItems, bundle.pristineItems);
    mergeDamagedItemBins(out.damagedItemBins, bundle.damagedItemBins);
    for (const [id, charge] of bundle.consumableCharge) {
      out.consumableCharge.set(id, (out.consumableCharge.get(id) ?? 0) + charge);
    }
    mergeConsumableCellBins(out.consumableCellBins, bundle.consumableCellBins);
    mergeCountMap(out.nonEssentialRemovableFurniture, bundle.nonEssentialRemovableFurniture);
    mergeCountMap(out.nonEssentialFurniture, bundle.nonEssentialFurniture);
    mergeCountMap(out.allFurniture, bundle.allFurniture);
    mergeCountMap(out.boardings, bundle.boardings);
    mergeSet(out.blocks, bundle.blocks);
    mergeSet(out.filledLiquids, bundle.filledLiquids);
    for (const [liquid, vol] of bundle.liquidVolumeMicrolitres) {
      addLiquidVolume(out.liquidVolumeMicrolitres, liquid, vol);
    }
    for (const [liquid, vol] of bundle.pourableLiquidVolumeMicrolitres) {
      addLiquidVolume(out.pourableLiquidVolumeMicrolitres, liquid, vol);
    }
    for (const entries of bundle.sealedFilledVessels.values()) {
      for (const entry of entries) {
        addBrokenFilledVesselEntry(out.sealedFilledVessels, entry);
      }
    }
    mergeMaxMap(out.maxConsumableFill, bundle.maxConsumableFill);
  }
  return out;
};

const intersectCountMaps = (maps: readonly ReadonlyMap<string, number>[]): Map<string, number> => {
  if (maps.length === 0) {
    return new Map();
  }
  const result = new Map<string, number>();
  for (const [key, firstVal] of maps[0]!) {
    let minVal = firstVal;
    for (const other of maps.slice(1)) {
      const next = other.get(key) ?? 0;
      if (next < minVal) {
        minVal = next;
      }
      if (minVal <= 0) {
        break;
      }
    }
    if (minVal > 0) {
      result.set(key, minVal);
    }
  }
  return result;
};

const intersectSets = (sets: readonly ReadonlySet<string>[]): Set<string> => {
  if (sets.length === 0) {
    return new Set();
  }
  const result = new Set<string>();
  for (const val of sets[0]!) {
    if (sets.slice(1).every((other) => other.has(val))) {
      result.add(val);
    }
  }
  return result;
};

const pickLowerChargeBin = (a: ConsumableCellBin, b: ConsumableCellBin): ConsumableCellBin => {
  if (a.energyMicrojoules !== undefined && b.energyMicrojoules !== undefined) {
    return a.energyMicrojoules <= b.energyMicrojoules ? a : b;
  }
  if (a.charge !== b.charge) {
    return a.charge < b.charge ? a : b;
  }
  return a.energyMicrojoules === undefined ? b : a;
};

const lowerCellBin = (a: ConsumableCellBin, b: ConsumableCellBin): ConsumableCellBin => {
  const chargeLower = pickLowerChargeBin(a, b);
  const aMin = a.condition ?? 1;
  const bMin = b.condition ?? 1;
  const aMax = a.maxCondition ?? aMin;
  const bMax = b.maxCondition ?? bMin;
  const aInc = a.maxInclusive !== false;
  const bInc = b.maxInclusive !== false;
  const minCond = Math.min(aMin, bMin);
  let maxCond: number;
  let maxInc: boolean;
  if (aMax < bMax) {
    maxCond = aMax;
    maxInc = aInc;
  } else if (bMax < aMax) {
    maxCond = bMax;
    maxInc = bInc;
  } else {
    maxCond = aMax;
    maxInc = aInc && bInc;
  }
  const preservedSupport =
    aMin === bMin && aMax === bMax && aInc === bInc && conditionSupportEquals(a.conditionSupport, b.conditionSupport)
      ? a.conditionSupport
      : undefined;
  return {
    count: Math.min(a.count, b.count),
    charge: chargeLower.charge,
    ...(chargeLower.energyMicrojoules === undefined ? {} : { energyMicrojoules: chargeLower.energyMicrojoules }),
    ...cellBinConditionFields(minCond, maxCond, maxInc, preservedSupport),
  };
};

const intersectTwoCellBinLists = (
  a: readonly ConsumableCellBin[],
  b: readonly ConsumableCellBin[],
): ConsumableCellBin[] => {
  const sa = [...a].sort((x, y) => y.charge - x.charge).map((bin) => ({ ...bin }));
  const sb = [...b].sort((x, y) => y.charge - x.charge).map((bin) => ({ ...bin }));
  const out = new Map<string, ConsumableCellBin[]>();
  let ia = 0;
  let ib = 0;
  while (ia < sa.length && ib < sb.length) {
    const ba = sa[ia]!;
    const bb = sb[ib]!;
    const take = Math.min(ba.count, bb.count);
    if (take > 0) {
      const lower = lowerCellBin(ba, bb);
      recordConsumableCellBin({
        binsMap: out,
        itemId: '~',
        count: take,
        charge: lower.charge,
        energyMicrojoules: lower.energyMicrojoules,
        condition: lower.condition,
        maxCondition: lower.maxCondition,
        maxInclusive: lower.maxInclusive,
        conditionSupport: lower.conditionSupport,
        keepZero: true,
      });
    }
    if (ba.count !== Number.POSITIVE_INFINITY) {
      ba.count -= take;
    }
    if (bb.count !== Number.POSITIVE_INFINITY) {
      bb.count -= take;
    }
    if (ba.count <= 0) {
      ia += 1;
    }
    if (bb.count <= 0) {
      ib += 1;
    }
    if (take === Number.POSITIVE_INFINITY) {
      break;
    }
  }
  return out.get('~') ?? [];
};

const intersectCellBinMaps = (
  maps: readonly ReadonlyMap<string, readonly ConsumableCellBin[]>[],
): Map<string, ConsumableCellBin[]> => {
  if (maps.length === 0) {
    return new Map();
  }
  const result = new Map<string, ConsumableCellBin[]>();
  for (const [id, first] of maps[0]!) {
    let cur = first.map((bin) => ({ ...bin }));
    for (const other of maps.slice(1)) {
      const next = other.get(id);
      if (!next || next.length === 0) {
        cur = [];
        break;
      }
      cur = intersectTwoCellBinLists(cur, next);
      if (cur.length === 0) {
        break;
      }
    }
    if (cur.length > 0) {
      result.set(id, cur);
    }
  }
  return result;
};

interface DescendingConditionEntry {
  count: number;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly minRepairCondition: number;
}

interface AscendingRepairEntry {
  count: number;
  readonly repair: number;
}

const buildDescendingConditionList = (
  damaged: readonly DamagedItemBin[],
  pristine: number,
): DescendingConditionEntry[] => {
  const list: DescendingConditionEntry[] = damaged
    .filter((b) => b.count > 0)
    .map((b) => ({
      count: b.count,
      condition: b.condition,
      maxCondition: b.maxCondition,
      maxInclusive: b.maxInclusive,
      conditionSupport: b.conditionSupport,
      minRepairCondition: b.minRepairCondition ?? b.condition,
    }));
  if (pristine > 0) {
    list.push({ count: pristine, condition: 1, minRepairCondition: 1 });
  }
  list.sort(
    (x, y) =>
      (y.maxCondition ?? y.condition) - (x.maxCondition ?? x.condition) ||
      Number(y.maxInclusive !== false) - Number(x.maxInclusive !== false) ||
      y.condition - x.condition,
  );
  return list;
};

const buildAscendingRepairList = (damaged: readonly DamagedItemBin[], pristine: number): AscendingRepairEntry[] => {
  const list: AscendingRepairEntry[] = damaged
    .filter((b) => b.count > 0)
    .map((b) => ({ count: b.count, repair: b.minRepairCondition ?? b.condition }));
  if (pristine > 0) {
    list.push({ count: pristine, repair: 1 });
  }
  list.sort((x, y) => x.repair - y.repair);
  return list;
};

const lowerConditionEntryPair = (
  ba: DescendingConditionEntry,
  bb: DescendingConditionEntry,
  take: number,
): DescendingConditionEntry => {
  const aMax = ba.maxCondition ?? ba.condition;
  const bMax = bb.maxCondition ?? bb.condition;
  const aInc = ba.maxInclusive !== false;
  const bInc = bb.maxInclusive !== false;
  const minCond = Math.min(ba.condition, bb.condition);
  const maxCond = Math.min(aMax, bMax);
  let maxInc: boolean;
  if (aMax < bMax) {
    maxInc = aInc;
  } else if (bMax < aMax) {
    maxInc = bInc;
  } else {
    maxInc = aInc && bInc;
  }
  const sameSupport =
    ba.condition === bb.condition &&
    aMax === bMax &&
    aInc === bInc &&
    conditionSupportEquals(ba.conditionSupport, bb.conditionSupport);
  return {
    count: take,
    condition: minCond,
    ...(maxCond === minCond ? {} : { maxCondition: maxCond }),
    ...(maxInc ? {} : { maxInclusive: false }),
    ...(sameSupport && ba.conditionSupport ? { conditionSupport: ba.conditionSupport } : {}),
    minRepairCondition: Math.max(ba.minRepairCondition, bb.minRepairCondition),
  };
};

const pairTopConditionDescending = (
  sa: DescendingConditionEntry[],
  sb: DescendingConditionEntry[],
): DescendingConditionEntry[] => {
  const out: DescendingConditionEntry[] = [];
  let ia = 0;
  let ib = 0;
  while (ia < sa.length && ib < sb.length) {
    const ba = sa[ia]!;
    const bb = sb[ib]!;
    const take = Math.min(ba.count, bb.count);
    if (take > 0) {
      out.push(lowerConditionEntryPair(ba, bb, take));
    }
    if (take === Number.POSITIVE_INFINITY) {
      break;
    }
    if (ba.count !== Number.POSITIVE_INFINITY) {
      ba.count -= take;
    }
    if (bb.count !== Number.POSITIVE_INFINITY) {
      bb.count -= take;
    }
    if (ba.count <= 0) {
      ia += 1;
    }
    if (bb.count <= 0) {
      ib += 1;
    }
  }
  return out;
};

const pairBottomRepairAscending = (sa: AscendingRepairEntry[], sb: AscendingRepairEntry[]): AscendingRepairEntry[] => {
  const out: AscendingRepairEntry[] = [];
  let ia = 0;
  let ib = 0;
  while (ia < sa.length && ib < sb.length) {
    const ba = sa[ia]!;
    const bb = sb[ib]!;
    const take = Math.min(ba.count, bb.count);
    if (take > 0) {
      out.push({ count: take, repair: Math.max(ba.repair, bb.repair) });
    }
    if (take === Number.POSITIVE_INFINITY) {
      break;
    }
    if (ba.count !== Number.POSITIVE_INFINITY) {
      ba.count -= take;
    }
    if (bb.count !== Number.POSITIVE_INFINITY) {
      bb.count -= take;
    }
    if (ba.count <= 0) {
      ia += 1;
    }
    if (bb.count <= 0) {
      ib += 1;
    }
  }
  return out;
};

const emitIntersectedCopyEntry = (params: {
  readonly entry: DescendingConditionEntry;
  readonly repair: number;
  readonly count: number;
  readonly out: Map<string, DamagedItemBin[]>;
  readonly pristineRef: { count: number };
}): void => {
  const { entry, repair, count, out, pristineRef } = params;
  if (count <= 0) {
    return;
  }
  if (entry.condition >= 1 && entry.maxInclusive !== false && repair >= 1) {
    pristineRef.count =
      pristineRef.count === Number.POSITIVE_INFINITY || count === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_FINITE_CAP, pristineRef.count + count);
    return;
  }
  const minRepair = Math.max(entry.condition, repair);
  recordDamagedItemBin(out, '~', {
    count,
    condition: entry.condition,
    maxCondition: entry.maxCondition,
    maxInclusive: entry.maxInclusive,
    conditionSupport: entry.conditionSupport,
    ...(minRepair > entry.condition ? { minRepairCondition: minRepair } : {}),
  });
};

const emitFiniteBottomRepairBins = (
  botBins: readonly AscendingRepairEntry[],
  infTop: DescendingConditionEntry | undefined,
  out: Map<string, DamagedItemBin[]>,
): void => {
  for (const bot of botBins) {
    if (bot.count === Number.POSITIVE_INFINITY) {
      break;
    }
    const baseCond = infTop ? Math.min(infTop.condition, bot.repair) : bot.repair;
    if (baseCond < 1 || bot.repair < 1) {
      recordDamagedItemBin(out, '~', {
        count: bot.count,
        condition: baseCond,
        ...(bot.repair > baseCond ? { minRepairCondition: bot.repair } : {}),
      });
    }
  }
};

const intersectInfiniteDamagedCopySets = (
  topBins: readonly DescendingConditionEntry[],
  botBins: readonly AscendingRepairEntry[],
  out: Map<string, DamagedItemBin[]>,
  pristineRef: { count: number },
): void => {
  const infTop = topBins.find((b) => b.count === Number.POSITIVE_INFINITY);
  const infBot = botBins.find((b) => b.count === Number.POSITIVE_INFINITY);
  for (const top of topBins) {
    const repair =
      top.count === Number.POSITIVE_INFINITY && infBot && infBot.repair >= top.condition
        ? infBot.repair
        : top.minRepairCondition;
    emitIntersectedCopyEntry({ entry: top, repair, count: top.count, out, pristineRef });
  }
  if (infBot && (!infTop || infBot.repair < infTop.condition) && infBot.repair < 1) {
    recordDamagedItemBin(out, '~', { count: Number.POSITIVE_INFINITY, condition: infBot.repair });
  }
  emitFiniteBottomRepairBins(botBins, infTop, out);
};

const intersectTwoDamagedCopySets = (params: {
  readonly aDamaged: readonly DamagedItemBin[];
  readonly aPristine: number;
  readonly bDamaged: readonly DamagedItemBin[];
  readonly bPristine: number;
}): { readonly pristine: number; readonly damaged: DamagedItemBin[] } => {
  const { aDamaged, aPristine, bDamaged, bPristine } = params;
  const topBins = pairTopConditionDescending(
    buildDescendingConditionList(aDamaged, aPristine),
    buildDescendingConditionList(bDamaged, bPristine),
  );
  const botBins = pairBottomRepairAscending(
    buildAscendingRepairList(aDamaged, aPristine),
    buildAscendingRepairList(bDamaged, bPristine),
  );
  const out = new Map<string, DamagedItemBin[]>();
  const pristineRef = { count: 0 };
  if (topBins.some((b) => b.count === Number.POSITIVE_INFINITY)) {
    intersectInfiniteDamagedCopySets(topBins, botBins, out, pristineRef);
    return { pristine: pristineRef.count, damaged: out.get('~') ?? [] };
  }
  const topAsc = [...topBins].reverse().map((b) => ({ ...b }));
  const botAsc = botBins.map((b) => ({ ...b }));
  let it = 0;
  let ib = 0;
  while (it < topAsc.length && ib < botAsc.length) {
    const top = topAsc[it]!;
    const bot = botAsc[ib]!;
    const take = Math.min(top.count, bot.count);
    emitIntersectedCopyEntry({ entry: top, repair: bot.repair, count: take, out, pristineRef });
    top.count -= take;
    bot.count -= take;
    if (top.count <= 0) {
      it += 1;
    }
    if (bot.count <= 0) {
      ib += 1;
    }
  }
  return { pristine: pristineRef.count, damaged: out.get('~') ?? [] };
};

const intersectDamagedItemBinMaps = (
  bundles: readonly GuaranteedBundle[],
  intersectedItems: ReadonlyMap<string, number>,
): Map<string, DamagedItemBin[]> => {
  const result = new Map<string, DamagedItemBin[]>();
  if (bundles.length === 0) {
    return result;
  }
  for (const id of intersectedItems.keys()) {
    let curPristine = bundles[0]!.pristineItems.get(id) ?? 0;
    let curDamaged = (bundles[0]!.damagedItemBins.get(id) ?? []).map((b) => ({ ...b }));
    for (const other of bundles.slice(1)) {
      const next = intersectTwoDamagedCopySets({
        aDamaged: curDamaged,
        aPristine: curPristine,
        bDamaged: other.damagedItemBins.get(id) ?? [],
        bPristine: other.pristineItems.get(id) ?? 0,
      });
      curPristine = next.pristine;
      curDamaged = next.damaged;
      if (curPristine <= 0 && curDamaged.length === 0) {
        break;
      }
    }
    if (curDamaged.length > 0) {
      result.set(id, curDamaged);
    }
  }
  return result;
};

const intersectSealedFilledVesselMaps = (
  bundles: readonly GuaranteedBundle[],
): Map<string, SealedFilledVesselEntry[]> => {
  const result = new Map<string, SealedFilledVesselEntry[]>();
  if (bundles.length === 0) {
    return result;
  }
  for (const [itemId, firstEntries] of bundles[0]!.sealedFilledVessels) {
    for (const entry of firstEntries) {
      let minCount = entry.count;
      for (let i = 1; i < bundles.length && minCount > 0; i += 1) {
        const match = (bundles[i]!.sealedFilledVessels.get(itemId) ?? []).find(
          (e) => e.liquid === entry.liquid && e.volumeMicrolitres === entry.volumeMicrolitres,
        );
        minCount = Math.min(minCount, match?.count ?? 0);
      }
      if (minCount > 0) {
        addBrokenFilledVesselEntry(result, { ...entry, count: minCount });
      }
    }
  }
  return result;
};

const intersectBundles = (bundles: readonly GuaranteedBundle[]): GuaranteedBundle => {
  if (bundles.length === 0) {
    return emptyBundle();
  }
  if (bundles.length === 1) {
    return bundles[0]!;
  }
  const items = intersectCountMaps(bundles.map((bundle) => bundle.items));
  return {
    items,
    pristineItems: intersectCountMaps(bundles.map((bundle) => bundle.pristineItems)),
    damagedItemBins: intersectDamagedItemBinMaps(bundles, items),
    consumableCharge: intersectCountMaps(bundles.map((bundle) => bundle.consumableCharge)),
    consumableCellBins: intersectCellBinMaps(bundles.map((bundle) => bundle.consumableCellBins)),
    nonEssentialRemovableFurniture: intersectCountMaps(bundles.map((bundle) => bundle.nonEssentialRemovableFurniture)),
    nonEssentialFurniture: intersectCountMaps(bundles.map((bundle) => bundle.nonEssentialFurniture)),
    allFurniture: intersectCountMaps(bundles.map((bundle) => bundle.allFurniture)),
    boardings: intersectCountMaps(bundles.map((bundle) => bundle.boardings)),
    blocks: intersectSets(bundles.map((bundle) => bundle.blocks)),
    filledLiquids: intersectSets(bundles.map((bundle) => bundle.filledLiquids)),
    liquidVolumeMicrolitres: intersectCountMaps(bundles.map((bundle) => bundle.liquidVolumeMicrolitres)),
    pourableLiquidVolumeMicrolitres: intersectCountMaps(
      bundles.map((bundle) => bundle.pourableLiquidVolumeMicrolitres),
    ),
    sealedFilledVessels: intersectSealedFilledVesselMaps(bundles),
    maxConsumableFill: intersectCountMaps(bundles.map((bundle) => bundle.maxConsumableFill)),
  };
};

const addGuaranteedDefaultFitted = (params: {
  readonly index: StaticReachabilityIndex;
  readonly bundle: GuaranteedBundle;
  readonly row: FixedLootItemDef;
  readonly def: NonNullable<ReturnType<Registry['items']['get']>>;
  readonly count: number;
}): void => {
  const { index, bundle, row, def, count } = params;
  const { registry } = index;
  const skipped = new Set(Object.keys(row.fitted ?? {}));
  const chargeMode: ChargeQuantizeMode = row.charge === undefined ? 'fill' : 'fixedLoot';
  for (const childId of Object.values(row.fitted ?? {})) {
    addFiniteCap(bundle.items, childId, count);
    addFiniteCap(bundle.pristineItems, childId, count);
    noteConsumableFill(registry, bundle.maxConsumableFill, childId, { share: row.charge ?? 1, chargeMode });
    addDirectConsumableCharge({
      index,
      charges: bundle.consumableCharge,
      cellBins: bundle.consumableCellBins,
      itemId: childId,
      count,
      share: row.charge ?? 1,
      chargeMode,
    });
  }
  for (const fitted of defaultFittedForItem(index, row.item)) {
    if (!skipped.has(fitted.slot)) {
      addFiniteCap(bundle.items, fitted.item, count);
      addFiniteCap(bundle.pristineItems, fitted.item, count);
      noteConsumableFill(registry, bundle.maxConsumableFill, fitted.item, { share: row.charge ?? 1, chargeMode });
      addDirectConsumableCharge({
        index,
        charges: bundle.consumableCharge,
        cellBins: bundle.consumableCellBins,
        itemId: fitted.item,
        count,
        share: row.charge ?? 1,
        chargeMode,
      });
    }
  }
  const comesWith = def.consumableSlot?.comesWith;
  if (comesWith !== undefined && !skipped.has(CONSUMABLE_SLOT)) {
    addFiniteCap(bundle.items, comesWith, count);
    addFiniteCap(bundle.pristineItems, comesWith, count);
    noteConsumableFill(registry, bundle.maxConsumableFill, comesWith, { share: row.charge ?? 1, chargeMode });
    addDirectConsumableCharge({
      index,
      charges: bundle.consumableCharge,
      cellBins: bundle.consumableCellBins,
      itemId: comesWith,
      count,
      share: row.charge ?? 1,
      chargeMode,
    });
  }
};

const addGuaranteedFixedRowLiquids = (
  bundle: GuaranteedBundle,
  row: FixedLootItemDef,
  def: NonNullable<ReturnType<Registry['items']['get']>>,
  cap: number,
): void => {
  if (row.condition !== undefined && row.condition <= 0) {
    return;
  }
  const contents = row.liquidContents ?? def.vessel?.initialContents;
  if (contents?.kind === 'filled' && contents.volumeMicrolitres > 0) {
    bundle.filledLiquids.add(contents.liquid);
    addLiquidVolume(bundle.liquidVolumeMicrolitres, contents.liquid, contents.volumeMicrolitres * cap);
    if (def.vessel?.pour === undefined) {
      addBrokenFilledVesselEntry(bundle.sealedFilledVessels, {
        item: row.item,
        liquid: contents.liquid,
        volumeMicrolitres: contents.volumeMicrolitres,
        count: cap,
      });
    } else {
      addLiquidVolume(bundle.pourableLiquidVolumeMicrolitres, contents.liquid, contents.volumeMicrolitres * cap);
    }
  }
};

const addGuaranteedFixedRow = (
  index: StaticReachabilityIndex,
  bundle: GuaranteedBundle,
  row: FixedLootItemDef,
  context: LootContext,
): void => {
  const { registry } = index;
  const def = registry.items.get(row.item);
  if (
    !def ||
    placedTypeIssueWithAttachments({
      registry,
      type: row.item,
      context,
      fitted: row.fitted,
      attachmentByModelAttachmentId: index.attachmentByModelAttachmentId,
    }) !== undefined
  ) {
    return;
  }
  const holder = spawnHolder(registry, row.item, row.loose);
  const perHolder = resolveHolderUnitCount(def, holder, row.fill);
  const holderCount = row.count ?? 1;
  const cap = holderCount * perHolder;
  const chargeMode: ChargeQuantizeMode = row.charge === undefined ? 'fill' : 'fixedLoot';
  addFiniteCap(bundle.items, row.item, cap);
  if ((row.condition ?? 1) >= 1) {
    addFiniteCap(bundle.pristineItems, row.item, cap);
  } else {
    recordDamagedItemBin(bundle.damagedItemBins, row.item, { count: cap, condition: row.condition! });
  }
  noteConsumableFill(registry, bundle.maxConsumableFill, row.item, { share: row.charge ?? 1, chargeMode });
  addDirectConsumableCharge({
    index,
    charges: bundle.consumableCharge,
    cellBins: bundle.consumableCellBins,
    itemId: row.item,
    count: cap,
    share: row.charge ?? 1,
    chargeMode,
    condition: row.condition,
  });
  if (holder !== undefined) {
    addFiniteCap(bundle.items, holder, holderCount);
    addFiniteCap(bundle.pristineItems, holder, holderCount);
  }
  addGuaranteedFixedRowLiquids(bundle, row, def, cap);
  addGuaranteedDefaultFitted({ index, bundle, row, def, count: cap });
  // Only deterministic authored cartridges/loads count as guaranteed; rolled magazine loads do not.
  if (row.cartridge !== undefined && (row.load ?? 0) > 0) {
    addFiniteCap(bundle.items, row.cartridge, row.load! * holderCount);
    addFiniteCap(bundle.pristineItems, row.cartridge, row.load! * holderCount);
  }
};

const addGuaranteedPieceToBundle = (params: {
  readonly index: StaticReachabilityIndex;
  readonly bundle: GuaranteedBundle;
  readonly piece: TemplatePieceSummary;
  readonly inheritedDepth?: CompiledTemplate['pieces'][number]['lootDepth'];
  readonly buildingLootContext: LootContext;
  readonly removable: boolean;
}): void => {
  const { index, bundle, piece, inheritedDepth, buildingLootContext, removable } = params;
  bundle.allFurniture.set(piece.furniture, (bundle.allFurniture.get(piece.furniture) ?? 0) + 1);
  if (!isEssentialShelterPiece(index.registry, piece)) {
    bundle.nonEssentialFurniture.set(piece.furniture, (bundle.nonEssentialFurniture.get(piece.furniture) ?? 0) + 1);
    if (removable) {
      bundle.nonEssentialRemovableFurniture.set(
        piece.furniture,
        (bundle.nonEssentialRemovableFurniture.get(piece.furniture) ?? 0) + 1,
      );
    }
  }
  if (piece.boardingType !== undefined) {
    bundle.boardings.set(piece.boardingType, (bundle.boardings.get(piece.boardingType) ?? 0) + 1);
  }
  const baseContext = withLootDepth(buildingLootContext, piece.lootDepth ?? inheritedDepth);
  const pointContext: LootContext =
    piece.lootUsage === undefined ? baseContext : { ...baseContext, usage: [...piece.lootUsage] };
  for (const row of piece.items ?? []) {
    addGuaranteedFixedRow(index, bundle, row, pointContext);
  }
};

const collectGuaranteedTaggedPieces = (
  registry: Registry,
  node: PlacementTreeNode,
  choices: readonly ExclusiveTag[],
  out: { readonly piece: TransformedPiece; readonly box: StandingPieceBox }[],
): void => {
  for (const piece of node.pieces) {
    const essential = isEssentialShelterPiece(registry, piece.summary);
    out.push({
      piece,
      box: {
        furniture: piece.summary.furniture,
        pos: piece.pos,
        size: piece.size,
        ...(piece.summary.fixed ? { fixed: true as const } : {}),
        ...(essential ? { essential: true as const } : {}),
        ...(piece.summary.lockId === undefined
          ? {}
          : { lockId: piece.summary.lockId, ...(piece.summary.lockLocked ? { lockLocked: true } : {}) }),
        ...(choices.length > 0 ? { exclusiveChoices: choices } : {}),
      },
    });
  }
  for (const group of node.childGroups) {
    for (const [vIdx, variant] of group.variants.entries()) {
      collectGuaranteedTaggedPieces(registry, variant, [...choices, { group: group.id, variant: vIdx }], out);
    }
  }
};

const foldGuaranteedPlacementTree = (
  index: StaticReachabilityIndex,
  node: PlacementTreeNode,
  buildingLootContext: LootContext,
  removalByPiece: ReadonlyMap<TransformedPiece, PieceRemovalStatus>,
): GuaranteedBundle => {
  const bundle = emptyBundle();
  for (const block of node.blocks) {
    bundle.blocks.add(block);
  }
  for (const transformed of node.pieces) {
    const status = removalByPiece.get(transformed) ?? { removable: true, takeApartBlockers: [], blockerIds: [] };
    addGuaranteedPieceToBundle({
      index,
      bundle,
      piece: transformed.summary,
      inheritedDepth: transformed.inheritedDepth,
      buildingLootContext,
      removable: status.removable && status.takeApartBlockers.length === 0,
    });
  }
  for (const { point, inheritedDepth } of node.groundLoot) {
    if (point.supply.kind !== 'fixed') {
      continue;
    }
    const baseContext = withLootDepth(buildingLootContext, point.lootDepth ?? inheritedDepth);
    const pointContext: LootContext =
      point.lootUsage === undefined ? baseContext : { ...baseContext, usage: [...point.lootUsage] };
    for (const row of point.supply.items) {
      addGuaranteedFixedRow(index, bundle, row, pointContext);
    }
  }
  if (node.childGroups.length === 0) {
    return bundle;
  }
  const parts: GuaranteedBundle[] = [bundle];
  for (const group of node.childGroups) {
    parts.push(
      intersectBundles(
        group.variants.map((variant) =>
          foldGuaranteedPlacementTree(index, variant, buildingLootContext, removalByPiece),
        ),
      ),
    );
  }
  return unionBundles(parts);
};

interface GuaranteedTarget {
  readonly rootId: string;
  readonly style: string | undefined;
  readonly buildingLootContext: LootContext;
  readonly odds: AftermathOdds | undefined;
}

/**
 * Expands the full transformed placement tree (slots, joins, nested assemblies) and evaluates cross-slot/join
 * `evaluatePieceRemovability` with essential shelter treated as protected, then recursively intersects alternatives.
 */
const guaranteedSourceBundle = (env: GuaranteedWalkEnv, target: GuaranteedTarget): GuaranteedBundle => {
  const { rootId, style, buildingLootContext, odds } = target;
  const key = `${rootId}\0${style ?? ''}\0${contextKey(buildingLootContext)}\0${aftermathOddsKey(odds)}`;
  const cached = env.memo.get(key);
  if (cached) {
    return cached;
  }
  const tree = expandPlacementTree({
    index: env.index,
    rootId,
    placementKey: `guaranteed:${rootId}`,
    style,
    resolver: env.leafResolver,
    odds,
  });
  const tagged: { readonly piece: TransformedPiece; readonly box: StandingPieceBox }[] = [];
  collectGuaranteedTaggedPieces(env.index.registry, tree, [], tagged);
  const { statuses } = evaluatePieceRemovability(
    env.index.registry,
    tagged.map((entry) => entry.box),
  );
  const removalByPiece = new Map<TransformedPiece, PieceRemovalStatus>();
  for (const [i, entry] of tagged.entries()) {
    removalByPiece.set(entry.piece, statuses[i]!);
  }
  const result = foldGuaranteedPlacementTree(env.index, tree, buildingLootContext, removalByPiece);
  env.memo.set(key, result);
  return result;
};

const guaranteedPoolOrTemplateBundle = (
  env: GuaranteedWalkEnv,
  source: { readonly template?: string | undefined; readonly pool?: string | undefined },
  siteContext: LootContext,
  odds: AftermathOdds | undefined,
): GuaranteedBundle => {
  const { registry } = env.index;
  const resolveOne = (id: string, style?: string): GuaranteedBundle => {
    const rootCtx = rootLootContextOf(registry, id) ?? siteContext;
    return guaranteedSourceBundle(env, {
      rootId: id,
      style,
      buildingLootContext: { usage: rootCtx.usage, tier: siteContext.tier },
      odds,
    });
  };
  if (source.template !== undefined) {
    return resolveOne(source.template);
  }
  return intersectBundles(
    addPoolBuildingSources(registry, source.pool!).map((choice) => resolveOne(choice.id, choice.style)),
  );
};

const mergeGuaranteedLiquidsIntoWorld = (world: WorldSources, guaranteed: GuaranteedBundle): void => {
  for (const liquid of guaranteed.filledLiquids) {
    world.filledLiquids.add(liquid);
  }
  for (const [liquid, vol] of guaranteed.liquidVolumeMicrolitres) {
    addLiquidVolume(world.liquidVolumeMicrolitres, liquid, vol);
    addLiquidVolume(world.directLiquidVolumeMicrolitres, liquid, vol);
  }
  for (const [liquid, vol] of guaranteed.pourableLiquidVolumeMicrolitres) {
    addLiquidVolume(world.pourableLiquidVolumeMicrolitres, liquid, vol);
    addLiquidVolume(world.directPourableLiquidVolumeMicrolitres, liquid, vol);
    if (Number.isFinite(vol)) {
      addLiquidVolume(world.directFinitePourableLiquidVolumeMicrolitres, liquid, vol);
    }
  }
  for (const entries of guaranteed.sealedFilledVessels.values()) {
    for (const entry of entries) {
      addBrokenFilledVesselEntry(world.sealedFilledVessels, entry);
      addBrokenFilledVesselEntry(world.directSealedFilledVessels, entry);
    }
  }
};

const mergeGuaranteedBundleIntoWorld = (world: WorldSources, guaranteed: GuaranteedBundle): void => {
  for (const [item, count] of guaranteed.items) {
    world.placed.add(item);
    addFiniteCap(world.finiteItemCaps, item, count);
    addFiniteCap(world.directFiniteItemCaps, item, count);
  }
  for (const [item, count] of guaranteed.pristineItems) {
    world.pristineItems.add(item);
    addFiniteCap(world.directPristineItemCaps, item, count);
  }
  mergeDamagedItemBins(world.damagedItemBins, guaranteed.damagedItemBins);
  mergeDamagedItemBins(world.directDamagedItemBins, guaranteed.damagedItemBins);
  for (const [item, charge] of guaranteed.consumableCharge) {
    world.directConsumableCharge.set(item, (world.directConsumableCharge.get(item) ?? 0) + charge);
  }
  mergeConsumableCellBins(world.directConsumableCellBins, guaranteed.consumableCellBins);
  mergeGuaranteedLiquidsIntoWorld(world, guaranteed);
  mergeMaxMap(world.maxConsumableFill, guaranteed.maxConsumableFill);
  // Standing guaranteed furniture registers for workstations, while ONLY non-essential furniture counts enter
  // `destructibleFurnitureCounts` (ruin/shards/parts) and non-essential removable counts enter `removableFurnitureCounts`.
  for (const [furnitureId, count] of guaranteed.allFurniture) {
    world.placedFurniture.add(furnitureId);
    addFiniteCap(world.placedFurnitureCounts, furnitureId, count);
    addFiniteCap(world.directPlacedFurnitureCounts, furnitureId, count);
  }
  for (const [furnitureId, count] of guaranteed.nonEssentialFurniture) {
    addFiniteCap(world.destructibleFurnitureCounts, furnitureId, count);
    addFiniteCap(world.directDestructibleFurnitureCounts, furnitureId, count);
  }
  for (const [furnitureId, count] of guaranteed.nonEssentialRemovableFurniture) {
    addFiniteCap(world.removableFurnitureCounts, furnitureId, count);
    addFiniteCap(world.directRemovableFurnitureCounts, furnitureId, count);
  }
  for (const [boarding, count] of guaranteed.boardings) {
    world.placedBoardings.add(boarding);
    addFiniteCap(world.placedBoardingCounts, boarding, count);
    addFiniteCap(world.directPlacedBoardingCounts, boarding, count);
  }
  for (const block of guaranteed.blocks) {
    world.placedBlocks.add(block);
    world.directPlacedBlocks.add(block);
  }
};

const collectGuaranteedAskBundle = (
  env: GuaranteedWalkEnv,
  world: WorldSources,
  scenario: ComposedSiteDef,
  ask: ComposedSiteDef['asks'][number],
): GuaranteedBundle | undefined => {
  if (ask.kind === 'place') {
    for (const vehicle of ask.vehicles ?? []) {
      addVehiclePresence(env.index, world, vehicle);
    }
    return guaranteedPoolOrTemplateBundle(env, ask, scenario.lootContext, scenario.aftermathOdds);
  }
  if (ask.kind === 'compound' && (ask.chance ?? 1) >= 1) {
    const childBundles = ask.children.map((child) =>
      guaranteedPoolOrTemplateBundle(env, child, scenario.lootContext, scenario.aftermathOdds),
    );
    if (ask.paving?.surface) {
      world.placedBlocks.add(ask.paving.surface);
      world.directPlacedBlocks.add(ask.paving.surface);
    }
    return unionBundles(childBundles);
  }
  return undefined;
};

/**
 * Extracts only guaranteed, zero-random-loot, non-essential structural sources for a composed site:
 * - Walks ONLY `place` asks and `compound` asks with `(chance ?? 1) >= 1`.
 * - Recursively intersects positive-weight alternatives across BOTH assembly slots AND pool-backed asks/children
 *   (including actual placed blocks).
 * - Excludes ALL random loot tables, actor loot/outfits, rolled magazine loads, probabilistic terrain/cover,
 *   unserviceable vehicle fittings, irremovable supporting pieces, and destructive recovery from essential shelter.
 */
export const extractGuaranteedComposedSite = (
  index: StaticReachabilityIndex,
  scenario: ComposedSiteDef,
  start: StartDef,
  options: {
    readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
    readonly reuse?: RegistryReadMemo | undefined;
  } = {},
): WorldSources => {
  const { registry } = index;
  const world = createWorldAccumulator();
  const env: GuaranteedWalkEnv = {
    index,
    leafResolver: { compiled: options.compiled, reuse: options.reuse, localSummaries: new Map() },
    memo: new Map(),
  };
  const askBundles: GuaranteedBundle[] = [];

  for (const ask of scenario.asks) {
    const bundle = collectGuaranteedAskBundle(env, world, scenario, ask);
    if (bundle) {
      askBundles.push(bundle);
    }
  }

  mergeGuaranteedBundleIntoWorld(world, unionBundles(askBundles));
  addStartKitSources(index, world, [start], undefined);
  for (const item of world.placed) {
    world.found.add(item);
  }
  for (const item of world.found) {
    if (registry.items.get(item)?.ammo) {
      world.startCartridges.add(item);
    }
  }
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  return world;
};

/**
 * Total order over consumable cell bins consistent with initial draw coverage and post-draw
 * quantized microjoules (equal charge orders raw below quantized because draw floors raw charges).
 */
export const compareCellBinCharge = (a: ConsumableCellBin, b: ConsumableCellBin): number => {
  if (a.energyMicrojoules !== undefined && b.energyMicrojoules !== undefined) {
    return a.energyMicrojoules - b.energyMicrojoules;
  }
  if (a.charge !== b.charge) {
    return a.charge - b.charge;
  }
  return (a.energyMicrojoules === undefined ? 0 : 1) - (b.energyMicrojoules === undefined ? 0 : 1);
};

/**
 * True when spending bin `a` instead of bin `b` cannot lose any future draw witness:
 * `b` covers every initial draw `a` covers and retains at least as much post-draw energy.
 */
export const cellBinChargeAtMost = (
  registry: Registry,
  itemId: string,
  a: ConsumableCellBin,
  b: ConsumableCellBin,
): boolean => {
  if (a.charge > b.charge) {
    return false;
  }
  if (registry.items.get(itemId)?.consumable?.rechargeable === undefined) {
    return true;
  }
  const effA = a.energyMicrojoules ?? quantizeBatteryMicrojoules(registry, itemId, a.charge);
  const effB = b.energyMicrojoules ?? quantizeBatteryMicrojoules(registry, itemId, b.charge);
  return effA === undefined || effB === undefined ? true : effA <= effB;
};

const summarizeToolDamagedBins = (
  damagedBins: readonly DamagedItemBin[],
): {
  readonly hasInfUsable: boolean;
  readonly hasInfBroken: boolean;
  readonly finiteBroken: number;
  readonly finiteUsableDamaged: number;
} => {
  let hasInfBroken = false;
  let finiteBroken = 0;
  let finiteUsableDamaged = 0;
  for (const bin of damagedBins) {
    if (bin.count <= 0) {
      continue;
    }
    const upper = bin.maxCondition ?? bin.condition;
    if (upper <= 0) {
      if (bin.count === Number.POSITIVE_INFINITY) {
        hasInfBroken = true;
      } else {
        finiteBroken += bin.count;
      }
    } else if (bin.count === Number.POSITIVE_INFINITY) {
      return { hasInfUsable: true, hasInfBroken, finiteBroken, finiteUsableDamaged };
    } else {
      finiteUsableDamaged += bin.count;
    }
  }
  return { hasInfUsable: false, hasInfBroken, finiteBroken, finiteUsableDamaged };
};

/**
 * Counts copies of a tool item that can satisfy a quality requirement (`condition > 0`), matching
 * `crafting.ts`, `indexCraftReach`.
 */
export const usableToolCopyCount = (
  total: number,
  damagedBins: readonly DamagedItemBin[] | undefined,
  explicitPristine?: number | undefined,
): number => {
  if (total <= 0) {
    return 0;
  }
  if (!damagedBins || damagedBins.length === 0) {
    return total;
  }
  const { hasInfUsable, hasInfBroken, finiteBroken, finiteUsableDamaged } = summarizeToolDamagedBins(damagedBins);
  if (hasInfUsable) {
    return Number.POSITIVE_INFINITY;
  }
  if (hasInfBroken) {
    const prist = explicitPristine ?? 0;
    return prist === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Math.min(MAX_FINITE_CAP, prist + finiteUsableDamaged);
  }
  return total === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, total - finiteBroken);
};

/** Remaining usable (`condition > 0`) tool copies after reserving `reservedTotal` (of which `reservedUsable` require `condition > 0`). */
export const usableToolCopiesAfterParts = (params: {
  readonly total: number;
  readonly damagedBins: readonly DamagedItemBin[] | undefined;
  readonly explicitPristine?: number | undefined;
  readonly reservedTotal: number;
  readonly reservedUsable?: number | undefined;
}): number => {
  const { total, damagedBins, explicitPristine, reservedTotal, reservedUsable = 0 } = params;
  const usable = usableToolCopyCount(total, damagedBins, explicitPristine);
  if (usable <= 0) {
    return 0;
  }
  const usableLeft =
    usable === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, usable - reservedUsable);
  const totalLeft = total === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, total - reservedTotal);
  return Math.min(usableLeft, totalLeft);
};

export const directUsableToolCount = (world: WorldSources, itemId: string): number => {
  if (world.replenishingPristineItems.has(itemId)) {
    return Number.POSITIVE_INFINITY;
  }
  return usableToolCopyCount(
    world.directFiniteItemCaps.get(itemId) ?? 0,
    world.directDamagedItemBins.get(itemId),
    world.directPristineItemCaps.get(itemId) ?? 0,
  );
};

const worldStaticBrokenItemsCache = new WeakMap<WorldSources, ReadonlySet<string>>();

const collectBlueprintBrokenItems = (index: StaticReachabilityIndex, broken: Set<string>): void => {
  for (const bp of index.partBlueprintByFurniture.values()) {
    for (const slot of bp.slots) {
      if (slot.initial && slot.initial.condition[1] <= 0) {
        broken.add(slot.initial.item);
      }
      if (slot.failed && slot.failed.condition[1] <= 0) {
        broken.add(slot.failed.item);
      }
    }
  }
};

const staticBrokenItemsInWorld = (index: StaticReachabilityIndex, world: WorldSources): ReadonlySet<string> => {
  const cached = worldStaticBrokenItemsCache.get(world);
  if (cached) {
    return cached;
  }
  const broken = new Set<string>();
  collectBlueprintBrokenItems(index, broken);
  for (const veh of world.vehicles) {
    for (const fit of cachedVehicleFittingPlan(index, veh)) {
      if (fit.conditionMax <= 0) {
        broken.add(fit.part);
      }
    }
  }
  worldStaticBrokenItemsCache.set(world, broken);
  return broken;
};

export const itemCanBeBrokenInWorld = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  itemId: string,
  extraDamaged?: readonly DamagedItemBin[] | undefined,
): boolean => {
  if (world.damagedItemBins.get(itemId)?.some((b) => b.count > 0 && (b.maxCondition ?? b.condition) <= 0)) {
    return true;
  }
  if (extraDamaged?.some((b) => b.count > 0 && (b.maxCondition ?? b.condition) <= 0)) {
    return true;
  }
  return staticBrokenItemsInWorld(index, world).has(itemId);
};

const collectVesselsHoldingLiquid = (index: StaticReachabilityIndex, liquid: string): Set<string> => {
  const candidates = new Set<string>([
    ...(index.fillableVesselsByLiquid.get(liquid) ?? []),
    ...index.anyFillableVessels,
  ]);
  for (const [vId, initLiq] of index.initialLiquidByVessel) {
    if (initLiq === liquid) {
      candidates.add(vId);
    }
  }
  return candidates;
};

export const cellBinCoversDrain = (
  registry: Registry,
  cellId: string,
  bin: ConsumableCellBin,
  drain: number,
): boolean => {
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

export const replenishingCellCoversDrain = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly factoryFullCells: ReadonlySet<string>;
  readonly cellId: string;
  readonly drain: number;
}): boolean => {
  const { index, world, factoryFullCells, cellId, drain } = params;
  const cDef = index.registry.items.get(cellId)?.consumable;
  if (!cDef) {
    return false;
  }
  if (drain <= 0) {
    return (
      factoryFullCells.has(cellId) ||
      (world.directConsumableCellBins.get(cellId) ?? []).some((b) => b.count === Number.POSITIVE_INFINITY)
    );
  }
  if (factoryFullCells.has(cellId) && cDef.capacity >= drain) {
    return true;
  }
  return (world.directConsumableCellBins.get(cellId) ?? []).some(
    (b) => b.count === Number.POSITIVE_INFINITY && cellBinCoversDrain(index.registry, cellId, b, drain),
  );
};

interface SharedVesselGroup {
  readonly capacity: number;
  count: number;
  readonly compat: readonly number[];
}

const MAX_VESSEL_ASSIGNMENT_NODES = 4096;
const MAX_VESSEL_CLAMP_BRANCHES = 32;

export interface ExtraLiquidHolder {
  readonly capacity: number;
  readonly count: number;
  readonly accepts: 'any' | readonly string[];
}

const matchExtraHolderDemands = (accepts: ExtraLiquidHolder['accepts'], demandLiquids: readonly string[]): number[] => {
  const compat: number[] = [];
  for (let dIdx = 0; dIdx < demandLiquids.length; dIdx += 1) {
    if (accepts === 'any' || accepts.includes(demandLiquids[dIdx]!)) {
      compat.push(dIdx);
    }
  }
  return compat;
};

const appendExtraLiquidHolders = (params: {
  readonly extraHolders: readonly ExtraLiquidHolder[] | undefined;
  readonly demandLiquids: readonly string[];
  readonly infiniteCovered: Set<number>;
  readonly vessels: { readonly capacity: number; readonly count: number; readonly compat: number[] }[];
}): void => {
  const { extraHolders, demandLiquids, infiniteCovered, vessels } = params;
  for (const holder of extraHolders ?? []) {
    if (holder.capacity <= 0 || holder.count <= 0) {
      continue;
    }
    const compat = matchExtraHolderDemands(holder.accepts, demandLiquids);
    if (compat.length === 0) {
      continue;
    }
    if (
      holder.count === Number.POSITIVE_INFINITY ||
      (!Number.isFinite(holder.capacity) && holder.count >= compat.length)
    ) {
      for (const dIdx of compat) {
        infiniteCovered.add(dIdx);
      }
      continue;
    }
    vessels.push({ capacity: holder.capacity, count: holder.count, compat });
  }
};

const collectActiveVesselPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly demandLiquids: readonly string[];
  readonly vesselCount: (vesselId: string) => number;
  readonly extraHolders?: readonly ExtraLiquidHolder[] | undefined;
}): {
  readonly infiniteCovered: Set<number>;
  readonly vessels: { readonly capacity: number; readonly count: number; readonly compat: number[] }[];
} => {
  const { index, demandLiquids, vesselCount, extraHolders } = params;
  const infiniteCovered = new Set<number>();
  const byVessel = new Map<string, { readonly capacity: number; readonly count: number; readonly compat: number[] }>();
  for (let dIdx = 0; dIdx < demandLiquids.length; dIdx += 1) {
    const liq = demandLiquids[dIdx]!;
    for (const vId of collectVesselsHoldingLiquid(index, liq)) {
      const cap = index.registry.items.get(vId)?.vessel?.capacityMicrolitres ?? 0;
      const cnt = vesselCount(vId);
      if (cap <= 0 || cnt <= 0) {
        continue;
      }
      if (cnt === Number.POSITIVE_INFINITY) {
        infiniteCovered.add(dIdx);
        continue;
      }
      let entry = byVessel.get(vId);
      if (!entry) {
        entry = { capacity: cap, count: cnt, compat: [] };
        byVessel.set(vId, entry);
      }
      entry.compat.push(dIdx);
    }
  }
  const vessels = [...byVessel.values()];
  appendExtraLiquidHolders({ extraHolders, demandLiquids, infiniteCovered, vessels });
  return { infiniteCovered, vessels };
};

const reduceDedicatedVessels = (params: {
  readonly remNeeds: number[];
  readonly vessels: { readonly capacity: number; readonly count: number; readonly compat: number[] }[];
  readonly usedVessel: boolean[];
}): void => {
  const { remNeeds, vessels, usedVessel } = params;
  let changed = true;
  while (changed) {
    changed = false;
    for (let vIdx = 0; vIdx < vessels.length; vIdx += 1) {
      if (usedVessel[vIdx]) {
        continue;
      }
      const v = vessels[vIdx]!;
      const active = v.compat.filter((dIdx) => remNeeds[dIdx]! > EPSILON);
      if (active.length === 0) {
        usedVessel[vIdx] = true;
        continue;
      }
      if (active.length === 1) {
        usedVessel[vIdx] = true;
        const target = active[0]!;
        remNeeds[target] = Math.max(0, remNeeds[target]! - v.count * v.capacity);
        changed = true;
      }
    }
  }
};

const buildSharedVesselGroups = (params: {
  readonly remNeeds: readonly number[];
  readonly vessels: readonly {
    readonly capacity: number;
    readonly count: number;
    readonly compat: readonly number[];
  }[];
  readonly usedVessel: readonly boolean[];
}): { readonly activeDemands: readonly number[]; readonly groups: readonly SharedVesselGroup[] } => {
  const { remNeeds, vessels, usedVessel } = params;
  const activeDemands: number[] = [];
  const remap = new Map<number, number>();
  for (let dIdx = 0; dIdx < remNeeds.length; dIdx += 1) {
    if (remNeeds[dIdx]! > EPSILON) {
      remap.set(dIdx, activeDemands.length);
      activeDemands.push(dIdx);
    }
  }
  const byKey = new Map<string, SharedVesselGroup>();
  for (let vIdx = 0; vIdx < vessels.length; vIdx += 1) {
    if (usedVessel[vIdx]) {
      continue;
    }
    const v = vessels[vIdx]!;
    const mapped = v.compat.map((d) => remap.get(d)).filter((d): d is number => d !== undefined);
    if (mapped.length === 0) {
      continue;
    }
    const key = `${v.capacity}:${mapped.join(',')}`;
    const prev = byKey.get(key);
    if (prev) {
      prev.count = Math.min(MAX_FINITE_CAP, prev.count + v.count);
    } else {
      byKey.set(key, { capacity: v.capacity, count: v.count, compat: mapped });
    }
  }
  const groups = [...byKey.values()].sort((a, b) => b.capacity - a.capacity);
  return { activeDemands, groups };
};

const computeSuffixVesselCapacities = (
  groups: readonly SharedVesselGroup[],
  numDemands: number,
): { readonly suffixTotal: readonly number[]; readonly suffixByDemand: readonly (readonly number[])[] } => {
  const n = groups.length;
  const suffixTotal = new Array<number>(n + 1).fill(0);
  const suffixByDemand = Array.from({ length: n + 1 }, () => new Array<number>(numDemands).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    const g = groups[i]!;
    const gCap = g.count * g.capacity;
    suffixTotal[i] = suffixTotal[i + 1]! + gCap;
    const row = suffixByDemand[i]!;
    const nextRow = suffixByDemand[i + 1]!;
    for (let d = 0; d < numDemands; d += 1) {
      row[d] = nextRow[d]!;
    }
    for (const d of g.compat) {
      row[d] = row[d]! + gCap;
    }
  }
  return { suffixTotal, suffixByDemand };
};

const chargeVesselSearchBudget = (budget: { nodes: number; truncated: boolean }): boolean => {
  if (budget.truncated || budget.nodes >= MAX_VESSEL_ASSIGNMENT_NODES) {
    budget.truncated = true;
    return false;
  }
  budget.nodes += 1;
  return true;
};

const suffixCoversEveryRemainingDemand = (rem: readonly number[], suffixCaps: readonly number[]): boolean => {
  for (let d = 0; d < rem.length; d += 1) {
    const need = rem[d]!;
    if (need > EPSILON && suffixCaps[d]! < need - EPSILON) {
      return false;
    }
  }
  return true;
};

const computeGroupAllocationBounds = (
  g: SharedVesselGroup,
  needy: readonly number[],
  rem: readonly number[],
  nextSuffix: readonly number[],
): { readonly caps: number[]; readonly lo: number[]; readonly suffixLo: number[] } => {
  const caps = needy.map((d) => (Number.isFinite(g.capacity) ? Math.ceil((rem[d]! - EPSILON) / g.capacity) : 1));
  const lo = needy.map((d) => {
    const mustCover = rem[d]! - nextSuffix[d]!;
    if (mustCover <= EPSILON) {
      return 0;
    }
    return Number.isFinite(g.capacity) ? Math.ceil((mustCover - EPSILON) / g.capacity) : 1;
  });
  const suffixLo = new Array<number>(needy.length + 1).fill(0);
  for (let i = needy.length - 1; i >= 0; i -= 1) {
    suffixLo[i] = suffixLo[i + 1]! + lo[i]!;
  }
  return { caps, lo, suffixLo };
};

const reduceDemandByGroupUse = (curRem: readonly number[], d: number, use: number, capacity: number): number[] => {
  const nextRem = [...curRem];
  if (use > 0) {
    nextRem[d] = Math.max(0, nextRem[d]! - use * capacity);
  }
  return nextRem;
};

const searchSharedVesselAssignment = (params: {
  readonly groups: readonly SharedVesselGroup[];
  readonly suffixTotal: readonly number[];
  readonly suffixByDemand: readonly (readonly number[])[];
  readonly rem: number[];
  readonly gIdx: number;
  readonly budget: { nodes: number; truncated: boolean };
}): boolean => {
  const { groups, suffixTotal, suffixByDemand, rem, gIdx, budget } = params;
  let totalNeed = 0;
  for (const need of rem) {
    if (need > EPSILON) {
      totalNeed += need;
    }
  }
  if (totalNeed <= EPSILON) {
    return true;
  }
  if (!chargeVesselSearchBudget(budget)) {
    return false;
  }
  if (gIdx >= groups.length || suffixTotal[gIdx]! < totalNeed - EPSILON) {
    return false;
  }
  if (!suffixCoversEveryRemainingDemand(rem, suffixByDemand[gIdx]!)) {
    return false;
  }
  const g = groups[gIdx]!;
  const needy = g.compat.filter((d) => rem[d]! > EPSILON);
  if (needy.length === 0) {
    return searchSharedVesselAssignment({ ...params, gIdx: gIdx + 1 });
  }
  const { caps, lo, suffixLo } = computeGroupAllocationBounds(g, needy, rem, suffixByDemand[gIdx + 1]!);
  if (suffixLo[0]! > g.count) {
    return false;
  }
  const sumCaps = caps.reduce((a, b) => a + b, 0);
  if (g.count >= sumCaps) {
    const nextRem = [...rem];
    for (const d of needy) {
      nextRem[d] = 0;
    }
    return searchSharedVesselAssignment({ ...params, rem: nextRem, gIdx: gIdx + 1 });
  }
  const assignCopies = (pos: number, left: number, curRem: number[]): boolean => {
    if (!chargeVesselSearchBudget(budget)) {
      return false;
    }
    const loPos = lo[pos]!;
    const hi = Math.min(left - suffixLo[pos + 1]!, caps[pos]!);
    if (hi < loPos) {
      return false;
    }
    const d = needy[pos]!;
    if (pos === needy.length - 1) {
      const nextRem = reduceDemandByGroupUse(curRem, d, hi, g.capacity);
      return searchSharedVesselAssignment({ ...params, rem: nextRem, gIdx: gIdx + 1 });
    }
    for (let use = hi; use >= loPos; use -= 1) {
      const nextRem = reduceDemandByGroupUse(curRem, d, use, g.capacity);
      if (assignCopies(pos + 1, left - use, nextRem)) {
        return true;
      }
      if (budget.truncated) {
        return false;
      }
    }
    return false;
  };
  return assignCopies(0, g.count, rem);
};

/**
 * Checks that indivisible serviceable vessels remaining unconsumed can physically hold every required
 * liquid simultaneously (`crafting.ts`, `indexCraftReach` -> `items.ts`, `craftComponentEligible`).
 */
export const unconsumedVesselCapacityCoversLiquids = (params: {
  readonly index: StaticReachabilityIndex;
  readonly liquidSpend: ReadonlyMap<string, number>;
  readonly vesselCountAfterSpend: (vesselId: string) => number;
  readonly extraHolders?: readonly ExtraLiquidHolder[] | undefined;
}): { readonly ok: boolean; readonly unproven: boolean } => {
  const { index, liquidSpend, vesselCountAfterSpend, extraHolders } = params;
  const demandLiquids: string[] = [];
  const remNeeds: number[] = [];
  for (const [liquid, need] of liquidSpend) {
    if (need > EPSILON) {
      demandLiquids.push(liquid);
      remNeeds.push(need);
    }
  }
  if (demandLiquids.length === 0) {
    return { ok: true, unproven: false };
  }
  const { infiniteCovered, vessels } = collectActiveVesselPool({
    index,
    demandLiquids,
    vesselCount: vesselCountAfterSpend,
    extraHolders,
  });
  for (const dIdx of infiniteCovered) {
    remNeeds[dIdx] = 0;
  }
  const usedVessel = new Array<boolean>(vessels.length).fill(false);
  reduceDedicatedVessels({ remNeeds, vessels, usedVessel });
  const { activeDemands, groups } = buildSharedVesselGroups({ remNeeds, vessels, usedVessel });
  if (activeDemands.length === 0) {
    return { ok: true, unproven: false };
  }
  const activeRem = activeDemands.map((dIdx) => remNeeds[dIdx]!);
  if (activeRem.length === 1) {
    const cap = groups.reduce((acc, g) => acc + g.count * g.capacity, 0);
    return { ok: cap >= activeRem[0]! - EPSILON, unproven: false };
  }
  const { suffixTotal, suffixByDemand } = computeSuffixVesselCapacities(groups, activeRem.length);
  const budget = { nodes: 0, truncated: false };
  const ok = searchSharedVesselAssignment({
    groups,
    suffixTotal,
    suffixByDemand,
    rem: activeRem,
    gIdx: 0,
    budget,
  });
  return { ok, unproven: !ok && budget.truncated };
};

const vectorDominates = (b: readonly number[], a: readonly number[]): boolean => {
  let anyGt = false;
  for (let k = 0; k < a.length; k += 1) {
    if (b[k]! < a[k]! - EPSILON) {
      return false;
    }
    if (b[k]! > a[k]! + EPSILON) {
      anyGt = true;
    }
  }
  return anyGt;
};

const pruneParetoClampedVectors = (vectors: readonly (readonly number[])[]): number[][] => {
  const unique = new Map<string, readonly number[]>();
  for (const v of vectors) {
    unique.set(v.join(','), v);
  }
  const list = [...unique.values()];
  return list.filter((a, i) => !list.some((b, j) => i !== j && vectorDominates(b, a))).map((a) => [...a]);
};

interface ClampGroupState {
  truncated: boolean;
  steps: number;
}

const expandClampGroupStep = (params: {
  readonly g: SharedVesselGroup;
  readonly needy: readonly number[];
  readonly caps: readonly number[];
  readonly maxNeeds: readonly number[];
  readonly pushVec: (vec: number[]) => void;
  readonly clampState: ClampGroupState;
  readonly onTruncated?: (() => void) | undefined;
  readonly pos: number;
  readonly left: number;
  readonly vec: number[];
}): void => {
  const { g, needy, caps, maxNeeds, pushVec, clampState, onTruncated, pos, left, vec } = params;
  if (clampState.truncated) {
    return;
  }
  if (clampState.steps >= MAX_VESSEL_ASSIGNMENT_NODES) {
    clampState.truncated = true;
    onTruncated?.();
    return;
  }
  clampState.steps += 1;
  const d = needy[pos]!;
  const hi = Math.min(left, caps[pos]!);
  if (pos === needy.length - 1) {
    const fin = [...vec];
    if (hi > 0) {
      fin[d] = Math.min(maxNeeds[d]!, fin[d]! + hi * g.capacity);
    }
    pushVec(fin);
    return;
  }
  for (let use = hi; use >= 0 && !clampState.truncated; use -= 1) {
    const nxt = [...vec];
    if (use > 0) {
      nxt[d] = Math.min(maxNeeds[d]!, nxt[d]! + use * g.capacity);
    }
    expandClampGroupStep({ ...params, pos: pos + 1, left: left - use, vec: nxt });
  }
};

const expandClampFrontierForGroup = (params: {
  readonly g: SharedVesselGroup;
  readonly frontier: readonly number[][];
  readonly maxNeeds: readonly number[];
  readonly onTruncated?: (() => void) | undefined;
}): number[][] => {
  const { g, frontier, maxNeeds, onTruncated } = params;
  const nextRaw: number[][] = [];
  const seen = new Set<string>();
  const clampState: ClampGroupState = { truncated: false, steps: 0 };
  const pushVec = (vec: number[]) => {
    const key = vec.join(',');
    if (seen.has(key)) {
      return;
    }
    if (nextRaw.length >= MAX_VESSEL_CLAMP_BRANCHES) {
      clampState.truncated = true;
      onTruncated?.();
      return;
    }
    seen.add(key);
    nextRaw.push(vec);
  };
  for (const cur of frontier) {
    if (clampState.truncated) {
      break;
    }
    const needy = g.compat.filter((d) => cur[d]! < maxNeeds[d]! - EPSILON);
    if (needy.length === 0) {
      pushVec([...cur]);
      continue;
    }
    const caps = needy.map((d) =>
      Number.isFinite(g.capacity) ? Math.ceil((maxNeeds[d]! - cur[d]! - EPSILON) / g.capacity) : 1,
    );
    if (g.count >= caps.reduce((a, b) => a + b, 0)) {
      const filled = [...cur];
      for (const d of needy) {
        filled[d] = maxNeeds[d]!;
      }
      pushVec(filled);
      continue;
    }
    expandClampGroupStep({
      g,
      needy,
      caps,
      maxNeeds,
      pushVec,
      clampState,
      onTruncated,
      pos: 0,
      left: g.count,
      vec: cur,
    });
  }
  return pruneParetoClampedVectors(nextRaw);
};

const enumerateSharedClampCapacities = (params: {
  readonly groups: readonly SharedVesselGroup[];
  readonly maxNeeds: readonly number[];
  readonly onTruncated?: (() => void) | undefined;
}): number[][] => {
  const { groups, maxNeeds, onTruncated } = params;
  let frontier: number[][] = [new Array<number>(maxNeeds.length).fill(0)];
  for (const g of groups) {
    frontier = expandClampFrontierForGroup({ g, frontier, maxNeeds, onTruncated });
  }
  return frontier;
};

const partitionLiquidsForClamp = (currentLiquids: ReadonlyMap<string, number>) => {
  const infiniteLiquids: string[] = [];
  const finiteLiquids = new Map<string, number>();
  const demandLiquids: string[] = [];
  const origVols: number[] = [];
  for (const [liq, vol] of currentLiquids) {
    if (!Number.isFinite(vol)) {
      if (vol > 0) {
        infiniteLiquids.push(liq);
      }
    } else if (vol > EPSILON) {
      finiteLiquids.set(liq, vol);
      demandLiquids.push(liq);
      origVols.push(vol);
    }
  }
  return { infiniteLiquids, finiteLiquids, demandLiquids, origVols };
};

const buildBaseClampedLiquidMap = (
  infiniteLiquids: readonly string[],
  demandLiquids: readonly string[],
  baseKept: readonly number[],
): Map<string, number> => {
  const out = new Map<string, number>();
  for (const liq of infiniteLiquids) {
    out.set(liq, Number.POSITIVE_INFINITY);
  }
  for (let i = 0; i < demandLiquids.length; i += 1) {
    const kept = baseKept[i]!;
    if (kept > EPSILON) {
      out.set(demandLiquids[i]!, kept);
    }
  }
  return out;
};

/**
 * Clamps held liquids to Pareto-maximal volumes physically holdable by surviving indivisible serviceable vessels.
 * Fast-paths without cloning whenever current liquids already fit.
 */
export const computeVesselClampedLiquidBranches = (params: {
  readonly index: StaticReachabilityIndex;
  readonly currentLiquids: ReadonlyMap<string, number>;
  readonly vesselCount: (vesselId: string) => number;
  readonly extraHolders?: readonly ExtraLiquidHolder[] | undefined;
  readonly onTruncated?: (() => void) | undefined;
}): readonly ReadonlyMap<string, number>[] => {
  const { index, currentLiquids, vesselCount, extraHolders, onTruncated } = params;
  const { infiniteLiquids, finiteLiquids, demandLiquids, origVols } = partitionLiquidsForClamp(currentLiquids);
  if (demandLiquids.length === 0) {
    return [currentLiquids];
  }
  const check = unconsumedVesselCapacityCoversLiquids({
    index,
    liquidSpend: finiteLiquids,
    vesselCountAfterSpend: vesselCount,
    extraHolders,
  });
  if (check.ok) {
    return [currentLiquids];
  }
  if (check.unproven) {
    onTruncated?.();
  }
  const { infiniteCovered, vessels } = collectActiveVesselPool({
    index,
    demandLiquids,
    vesselCount,
    extraHolders,
  });
  const remNeeds = [...origVols];
  for (const dIdx of infiniteCovered) {
    remNeeds[dIdx] = 0;
  }
  const usedVessel = new Array<boolean>(vessels.length).fill(false);
  reduceDedicatedVessels({ remNeeds, vessels, usedVessel });
  const { activeDemands, groups } = buildSharedVesselGroups({ remNeeds, vessels, usedVessel });
  const baseKept = origVols.map((orig, i) => orig - remNeeds[i]!);
  if (activeDemands.length === 0) {
    return [buildBaseClampedLiquidMap(infiniteLiquids, demandLiquids, baseKept)];
  }
  const activeMaxNeeds = activeDemands.map((dIdx) => remNeeds[dIdx]!);
  const sharedVecs =
    activeDemands.length === 1
      ? [
          [
            Math.min(
              activeMaxNeeds[0]!,
              groups.reduce((acc, g) => acc + g.count * g.capacity, 0),
            ),
          ],
        ]
      : enumerateSharedClampCapacities({ groups, maxNeeds: activeMaxNeeds, onTruncated });
  return sharedVecs.map((vec) => {
    const out = buildBaseClampedLiquidMap(infiniteLiquids, demandLiquids, baseKept);
    for (let a = 0; a < activeDemands.length; a += 1) {
      const dIdx = activeDemands[a]!;
      const total = Math.min(origVols[dIdx]!, baseKept[dIdx]! + vec[a]!);
      if (total > EPSILON) {
        out.set(demandLiquids[dIdx]!, total);
      }
    }
    return out;
  });
};

const collectServiceablePourableVesselsForLiquid = (
  index: StaticReachabilityIndex,
  liquid: string,
  pourableVesselCount: (vesselId: string) => number,
): readonly {
  readonly id: string;
  readonly capacity: number;
  readonly count: number;
  readonly accepts: 'any' | readonly string[];
}[] => {
  const out: {
    readonly id: string;
    readonly capacity: number;
    readonly count: number;
    readonly accepts: 'any' | readonly string[];
  }[] = [];
  for (const vId of collectVesselsHoldingLiquid(index, liquid)) {
    const vessel = index.registry.items.get(vId)?.vessel;
    if (!vessel?.pour || vessel.capacityMicrolitres <= 0) {
      continue;
    }
    const count = pourableVesselCount(vId);
    if (count > 0) {
      out.push({ id: vId, capacity: vessel.capacityMicrolitres, count, accepts: vessel.accepts });
    }
  }
  return out;
};

const candidateHasTrivialFreeCopy = (params: {
  readonly candidate: {
    readonly capacity: number;
    readonly count: number;
    readonly accepts: 'any' | readonly string[];
  };
  readonly liquid: string;
  readonly minVolumeMicrolitres: number;
  readonly currentPourableLiquids: ReadonlyMap<string, number>;
}): boolean => {
  const { candidate, liquid, minVolumeMicrolitres, currentPourableLiquids } = params;
  if (candidate.capacity + EPSILON < minVolumeMicrolitres) {
    return false;
  }
  if (candidate.count === Number.POSITIVE_INFINITY) {
    return true;
  }
  let maxOtherCopies = 0;
  for (const [other, vol] of currentPourableLiquids) {
    if (other === liquid || !Number.isFinite(vol) || vol <= EPSILON) {
      continue;
    }
    if (candidate.accepts === 'any' || candidate.accepts.includes(other)) {
      maxOtherCopies += Math.ceil((vol - EPSILON) / candidate.capacity);
      if (maxOtherCopies >= candidate.count) {
        return false;
      }
    }
  }
  return maxOtherCopies < candidate.count;
};

/**
 * Checks whether at least one serviceable pourable vessel accepting `liquid` is physically unoccupied
 * (or holding only `liquid`), reserving indivisible vessels for every other finite pourable liquid
 * currently held (`liquids.ts`, `planLiquidTransfer`).
 */
export const hasUnoccupiedPourableVesselForLiquid = (params: {
  readonly index: StaticReachabilityIndex;
  readonly liquid: string;
  readonly currentPourableLiquids: ReadonlyMap<string, number>;
  readonly pourableVesselCount: (vesselId: string) => number;
  readonly minVolumeMicrolitres?: number | undefined;
  /** True when `currentPourableLiquids` is already guaranteed feasible under `pourableVesselCount`. */
  readonly othersKnownCovered?: boolean | undefined;
}): { readonly ok: boolean; readonly unproven: boolean } => {
  const {
    index,
    liquid,
    currentPourableLiquids,
    pourableVesselCount,
    minVolumeMicrolitres = 1,
    othersKnownCovered = false,
  } = params;
  const candidates = collectServiceablePourableVesselsForLiquid(index, liquid, pourableVesselCount);
  if (candidates.length === 0) {
    return { ok: false, unproven: false };
  }
  const hasOtherFinite = [...currentPourableLiquids.entries()].some(
    ([other, vol]) => other !== liquid && Number.isFinite(vol) && vol > EPSILON,
  );
  if (!hasOtherFinite && minVolumeMicrolitres <= 1) {
    return { ok: true, unproven: false };
  }
  if (candidates.some((c) => c.count === Number.POSITIVE_INFINITY)) {
    return { ok: true, unproven: false };
  }
  if (
    othersKnownCovered &&
    candidates.some((candidate) =>
      candidateHasTrivialFreeCopy({ candidate, liquid, minVolumeMicrolitres, currentPourableLiquids }),
    )
  ) {
    return { ok: true, unproven: false };
  }
  const demand = new Map<string, number>();
  for (const [other, vol] of currentPourableLiquids) {
    if (other !== liquid && Number.isFinite(vol) && vol > EPSILON) {
      demand.set(other, vol);
    }
  }
  demand.set(liquid, Math.max(1, minVolumeMicrolitres));
  return unconsumedVesselCapacityCoversLiquids({
    index,
    liquidSpend: demand,
    vesselCountAfterSpend: (vId) =>
      index.registry.items.get(vId)?.vessel?.pour === undefined ? 0 : pourableVesselCount(vId),
  });
};

export interface ConcreteOverflowHolder {
  readonly id: string;
  readonly capacity: number;
  readonly count: number;
  readonly accepts: 'any' | readonly string[];
  readonly priority?: number | undefined;
}

export interface ConcreteOverflowAllocation {
  readonly holderId: string;
  readonly liquid: string;
  readonly count: number;
  readonly volumeMicrolitres: number;
}

interface ActiveOverflowHolder {
  readonly id: string;
  readonly capacity: number;
  readonly count: number;
  readonly priority: number;
  readonly specificity: number;
  readonly compat: readonly number[];
}

interface SharedOverflowGroup extends SharedVesselGroup {
  readonly priority: number;
  readonly specificity: number;
  readonly members: readonly ActiveOverflowHolder[];
}

const holderSpecificity = (accepts: 'any' | readonly string[]): number =>
  accepts === 'any' ? 1_000_000 : accepts.length;

const isUnboundedOverflowHolder = (h: ActiveOverflowHolder): boolean =>
  h.count === Number.POSITIVE_INFINITY || (!Number.isFinite(h.capacity) && h.count >= h.compat.length);

const applyInfiniteOverflowHolders = (params: {
  readonly holders: readonly ActiveOverflowHolder[];
  readonly demandLiquids: readonly string[];
  readonly remNeeds: number[];
  readonly allocations: ConcreteOverflowAllocation[];
}): void => {
  const { holders, demandLiquids, remNeeds, allocations } = params;
  for (const h of holders) {
    if (!isUnboundedOverflowHolder(h)) {
      continue;
    }
    for (const dIdx of h.compat) {
      const need = remNeeds[dIdx]!;
      if (need <= EPSILON) {
        continue;
      }
      const copies = Number.isFinite(h.capacity) ? Math.ceil((need - EPSILON) / h.capacity) : 1;
      allocations.push({ holderId: h.id, liquid: demandLiquids[dIdx]!, count: copies, volumeMicrolitres: need });
      remNeeds[dIdx] = 0;
    }
  }
};

const applySingleDedicatedHolder = (params: {
  readonly holder: ActiveOverflowHolder;
  readonly demandLiquids: readonly string[];
  readonly remNeeds: number[];
  readonly allocations: ConcreteOverflowAllocation[];
}): 'unused' | 'empty' | 'allocated' => {
  const { holder, demandLiquids, remNeeds, allocations } = params;
  const active = holder.compat.filter((idx) => remNeeds[idx]! > EPSILON);
  if (active.length === 0) {
    return 'empty';
  }
  if (active.length !== 1) {
    return 'unused';
  }
  const dIdx = active[0]!;
  const need = remNeeds[dIdx]!;
  const copies = Number.isFinite(holder.capacity)
    ? Math.min(holder.count, Math.ceil((need - EPSILON) / holder.capacity))
    : 1;
  const vol = Number.isFinite(holder.capacity) ? Math.min(need, copies * holder.capacity) : need;
  if (copies > 0 && vol > EPSILON) {
    allocations.push({ holderId: holder.id, liquid: demandLiquids[dIdx]!, count: copies, volumeMicrolitres: vol });
    remNeeds[dIdx] = Math.max(0, need - vol);
    return 'allocated';
  }
  return 'empty';
};

const reduceDedicatedOverflowHolders = (params: {
  readonly holders: readonly ActiveOverflowHolder[];
  readonly used: boolean[];
  readonly demandLiquids: readonly string[];
  readonly remNeeds: number[];
  readonly allocations: ConcreteOverflowAllocation[];
}): void => {
  const { holders, used, demandLiquids, remNeeds, allocations } = params;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < holders.length; i += 1) {
      if (used[i]) {
        continue;
      }
      const status = applySingleDedicatedHolder({
        holder: holders[i]!,
        demandLiquids,
        remNeeds,
        allocations,
      });
      if (status !== 'unused') {
        used[i] = true;
      }
      if (status === 'allocated') {
        changed = true;
      }
    }
  }
};

const buildSharedOverflowGroups = (params: {
  readonly holders: readonly ActiveOverflowHolder[];
  readonly used: readonly boolean[];
  readonly remNeeds: readonly number[];
}): { readonly activeDemands: readonly number[]; readonly groups: readonly SharedOverflowGroup[] } => {
  const { holders, used, remNeeds } = params;
  const activeDemands: number[] = [];
  const remap = new Map<number, number>();
  for (let dIdx = 0; dIdx < remNeeds.length; dIdx += 1) {
    if (remNeeds[dIdx]! > EPSILON) {
      remap.set(dIdx, activeDemands.length);
      activeDemands.push(dIdx);
    }
  }
  const byKey = new Map<
    string,
    {
      readonly capacity: number;
      readonly priority: number;
      readonly specificity: number;
      readonly compat: number[];
      count: number;
      readonly members: ActiveOverflowHolder[];
    }
  >();
  for (let i = 0; i < holders.length; i += 1) {
    if (used[i]) {
      continue;
    }
    const h = holders[i]!;
    const mapped = h.compat.map((d) => remap.get(d)).filter((d): d is number => d !== undefined);
    if (mapped.length === 0) {
      continue;
    }
    const key = `${h.priority}:${h.specificity}:${h.capacity}:${mapped.join(',')}`;
    const prev = byKey.get(key);
    if (prev) {
      prev.count = Math.min(MAX_FINITE_CAP, prev.count + h.count);
      prev.members.push(h);
    } else {
      byKey.set(key, {
        capacity: h.capacity,
        priority: h.priority,
        specificity: h.specificity,
        compat: mapped,
        count: h.count,
        members: [h],
      });
    }
  }
  const groups = [...byKey.values()].sort(
    (a, b) => b.priority - a.priority || a.specificity - b.specificity || b.capacity - a.capacity,
  );
  return { activeDemands, groups };
};

interface OverflowGroupPick {
  readonly dIdx: number;
  readonly copies: number;
}

const searchSharedOverflowAssignment = (params: {
  readonly groups: readonly SharedOverflowGroup[];
  readonly suffixTotal: readonly number[];
  readonly suffixByDemand: readonly (readonly number[])[];
  readonly rem: number[];
  readonly gIdx: number;
  readonly picks: OverflowGroupPick[][];
  readonly budget: { nodes: number; truncated: boolean };
}): boolean => {
  const { groups, suffixTotal, suffixByDemand, rem, gIdx, picks, budget } = params;
  let totalNeed = 0;
  for (const need of rem) {
    if (need > EPSILON) {
      totalNeed += need;
    }
  }
  if (totalNeed <= EPSILON) {
    return true;
  }
  if (!chargeVesselSearchBudget(budget)) {
    return false;
  }
  if (gIdx >= groups.length || suffixTotal[gIdx]! < totalNeed - EPSILON) {
    return false;
  }
  if (!suffixCoversEveryRemainingDemand(rem, suffixByDemand[gIdx]!)) {
    return false;
  }
  const g = groups[gIdx]!;
  const needy = g.compat.filter((d) => rem[d]! > EPSILON);
  if (needy.length === 0) {
    picks[gIdx] = [];
    return searchSharedOverflowAssignment({ ...params, gIdx: gIdx + 1 });
  }
  const { caps, lo, suffixLo } = computeGroupAllocationBounds(g, needy, rem, suffixByDemand[gIdx + 1]!);
  if (suffixLo[0]! > g.count) {
    return false;
  }
  if (g.count >= caps.reduce((a, b) => a + b, 0)) {
    const nextRem = [...rem];
    picks[gIdx] = needy.map((d, idx) => {
      nextRem[d] = 0;
      return { dIdx: d, copies: caps[idx]! };
    });
    return searchSharedOverflowAssignment({ ...params, rem: nextRem, gIdx: gIdx + 1 });
  }
  const curPicks: OverflowGroupPick[] = [];
  return assignOverflowGroupCopies({
    searchParams: params,
    g,
    needy,
    caps,
    lo,
    suffixLo,
    curPicks,
    pos: 0,
    left: g.count,
    curRem: rem,
  });
};

const assignOverflowGroupCopies = (params: {
  readonly searchParams: {
    readonly groups: readonly SharedOverflowGroup[];
    readonly suffixTotal: readonly number[];
    readonly suffixByDemand: readonly (readonly number[])[];
    readonly rem: number[];
    readonly gIdx: number;
    readonly picks: OverflowGroupPick[][];
    readonly budget: { nodes: number; truncated: boolean };
  };
  readonly g: SharedOverflowGroup;
  readonly needy: readonly number[];
  readonly caps: readonly number[];
  readonly lo: readonly number[];
  readonly suffixLo: readonly number[];
  readonly curPicks: OverflowGroupPick[];
  readonly pos: number;
  readonly left: number;
  readonly curRem: number[];
}): boolean => {
  const { searchParams, g, needy, caps, lo, suffixLo, curPicks, pos, left, curRem } = params;
  const { gIdx, picks, budget } = searchParams;
  if (!chargeVesselSearchBudget(budget)) {
    return false;
  }
  const loPos = lo[pos]!;
  const hi = Math.min(left - suffixLo[pos + 1]!, caps[pos]!);
  if (hi < loPos) {
    return false;
  }
  const d = needy[pos]!;
  const isLast = pos === needy.length - 1;
  const end = isLast ? hi : loPos;
  for (let use = hi; use >= end; use -= 1) {
    const nextRem = [...curRem];
    nextRem[d] = use > 0 ? Math.max(0, nextRem[d]! - use * g.capacity) : nextRem[d]!;
    if (use > 0) {
      curPicks.push({ dIdx: d, copies: use });
    }
    let ok: boolean;
    if (isLast) {
      picks[gIdx] = [...curPicks];
      ok = searchSharedOverflowAssignment({ ...searchParams, rem: nextRem, gIdx: gIdx + 1 });
    } else {
      ok = assignOverflowGroupCopies({ ...params, pos: pos + 1, left: left - use, curRem: nextRem });
    }
    if (ok) {
      return true;
    }
    if (use > 0) {
      curPicks.pop();
    }
    if (budget.truncated) {
      return false;
    }
  }
  return false;
};

const unpackSingleGroupPicks = (params: {
  readonly group: SharedOverflowGroup;
  readonly groupPicks: readonly OverflowGroupPick[];
  readonly activeDemands: readonly number[];
  readonly demandLiquids: readonly string[];
  readonly remNeeds: number[];
  readonly allocations: ConcreteOverflowAllocation[];
}): void => {
  const { group, groupPicks, activeDemands, demandLiquids, remNeeds, allocations } = params;
  let mIdx = 0;
  let memberLeft = group.members[0]?.count ?? 0;
  for (const pick of groupPicks) {
    const origDemandIdx = activeDemands[pick.dIdx]!;
    const liquid = demandLiquids[origDemandIdx]!;
    let copiesNeed = pick.copies;
    while (copiesNeed > 0 && mIdx < group.members.length) {
      const take = Math.min(copiesNeed, memberLeft);
      const member = group.members[mIdx]!;
      const vol = take > 0 ? Math.min(remNeeds[origDemandIdx]!, take * member.capacity) : 0;
      if (vol > EPSILON) {
        allocations.push({ holderId: member.id, liquid, count: take, volumeMicrolitres: vol });
        remNeeds[origDemandIdx] = Math.max(0, remNeeds[origDemandIdx]! - vol);
      }
      copiesNeed -= take;
      memberLeft -= take;
      if (memberLeft <= 0) {
        mIdx += 1;
        memberLeft = group.members[mIdx]?.count ?? 0;
      }
    }
  }
};

const unpackOverflowGroupPicks = (params: {
  readonly groups: readonly SharedOverflowGroup[];
  readonly picks: readonly (readonly OverflowGroupPick[])[];
  readonly activeDemands: readonly number[];
  readonly demandLiquids: readonly string[];
  readonly remNeeds: number[];
  readonly allocations: ConcreteOverflowAllocation[];
}): void => {
  const { groups, picks, activeDemands, demandLiquids, remNeeds, allocations } = params;
  for (let gIdx = 0; gIdx < groups.length; gIdx += 1) {
    const groupPicks = picks[gIdx] ?? [];
    if (groupPicks.length > 0) {
      unpackSingleGroupPicks({
        group: groups[gIdx]!,
        groupPicks,
        activeDemands,
        demandLiquids,
        remNeeds,
        allocations,
      });
    }
  }
};

/**
 * Finds a concrete indivisible receiver assignment covering every overflow demand in `demands`
 * across heterogeneous holders (generators, vehicle tanks, partially filled and empty non-pourable
 * vessels), reporting `unproven: true` if backtracking hits `MAX_VESSEL_ASSIGNMENT_NODES`.
 */
export const findConcreteLiquidOverflowAssignment = (params: {
  readonly demands: ReadonlyMap<string, number>;
  readonly holders: readonly ConcreteOverflowHolder[];
}): {
  readonly ok: boolean;
  readonly unproven: boolean;
  readonly allocations: readonly ConcreteOverflowAllocation[];
} => {
  const { demands, holders } = params;
  const demandLiquids: string[] = [];
  const remNeeds: number[] = [];
  for (const [liquid, vol] of demands) {
    if (vol > EPSILON) {
      demandLiquids.push(liquid);
      remNeeds.push(vol);
    }
  }
  if (demandLiquids.length === 0) {
    return { ok: true, unproven: false, allocations: [] };
  }
  const activeHolders: ActiveOverflowHolder[] = [];
  for (const h of holders) {
    if (h.capacity <= 0 || h.count <= 0) {
      continue;
    }
    const compat = matchExtraHolderDemands(h.accepts, demandLiquids);
    if (compat.length > 0) {
      activeHolders.push({
        id: h.id,
        capacity: h.capacity,
        count: h.count,
        priority: h.priority ?? 0,
        specificity: holderSpecificity(h.accepts),
        compat,
      });
    }
  }
  activeHolders.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.specificity - b.specificity ||
      b.capacity - a.capacity ||
      compareCodeUnits(a.id, b.id),
  );
  const allocations: ConcreteOverflowAllocation[] = [];
  applyInfiniteOverflowHolders({ holders: activeHolders, demandLiquids, remNeeds, allocations });
  const finiteHolders = activeHolders.filter((h) => !isUnboundedOverflowHolder(h));
  const used = new Array<boolean>(finiteHolders.length).fill(false);
  reduceDedicatedOverflowHolders({ holders: finiteHolders, used, demandLiquids, remNeeds, allocations });
  const { activeDemands, groups } = buildSharedOverflowGroups({ holders: finiteHolders, used, remNeeds });
  if (activeDemands.length === 0) {
    return { ok: true, unproven: false, allocations };
  }
  const activeRem = activeDemands.map((dIdx) => remNeeds[dIdx]!);
  const { suffixTotal, suffixByDemand } = computeSuffixVesselCapacities(groups, activeRem.length);
  const picks: OverflowGroupPick[][] = Array.from({ length: groups.length }, () => []);
  const budget = { nodes: 0, truncated: false };
  const ok = searchSharedOverflowAssignment({
    groups,
    suffixTotal,
    suffixByDemand,
    rem: activeRem,
    gIdx: 0,
    picks,
    budget,
  });
  if (!ok) {
    return { ok: false, unproven: budget.truncated, allocations: [] };
  }
  unpackOverflowGroupPicks({ groups, picks, activeDemands, demandLiquids, remNeeds, allocations });
  return { ok: true, unproven: false, allocations };
};

const serializeOverflowAllocations = (allocations: readonly ConcreteOverflowAllocation[]): string =>
  allocations
    .map((a) => `${a.holderId}:${a.liquid}:${a.count}:${Math.round(a.volumeMicrolitres)}`)
    .sort(compareCodeUnits)
    .join('|');

const addBoundedOverflowCap = (a: number, b: number): number =>
  a === Number.POSITIVE_INFINITY || b === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : a + b;

const computeOverflowHolderSuffixBounds = (
  holders: readonly ActiveOverflowHolder[],
  numDemands: number,
): {
  readonly suffixTotal: readonly number[];
  readonly suffixByDemand: readonly (readonly number[])[];
  readonly maxFutureInfPriority: readonly (readonly number[])[];
} => {
  const n = holders.length;
  const suffixTotal = new Array<number>(n + 1).fill(0);
  const suffixByDemand: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(numDemands).fill(0));
  const maxFutureInfPriority: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(numDemands).fill(Number.NEGATIVE_INFINITY),
  );
  for (let i = n - 1; i >= 0; i -= 1) {
    const h = holders[i]!;
    const holderCap = isUnboundedOverflowHolder(h) ? Number.POSITIVE_INFINITY : h.count * h.capacity;
    suffixTotal[i] = addBoundedOverflowCap(suffixTotal[i + 1]!, holderCap);
    for (let d = 0; d < numDemands; d += 1) {
      suffixByDemand[i]![d] = suffixByDemand[i + 1]![d]!;
      maxFutureInfPriority[i]![d] = maxFutureInfPriority[i + 1]![d]!;
    }
    const infPrio = Number.isFinite(h.capacity) ? Number.NEGATIVE_INFINITY : h.priority;
    for (const d of h.compat) {
      suffixByDemand[i]![d] = addBoundedOverflowCap(suffixByDemand[i + 1]![d]!, holderCap);
      if (infPrio > maxFutureInfPriority[i]![d]!) {
        maxFutureInfPriority[i]![d] = infPrio;
      }
    }
  }
  return { suffixTotal, suffixByDemand, maxFutureInfPriority };
};

interface OverflowHolderPick {
  readonly holderIdx: number;
  readonly dIdx: number;
  readonly copies: number;
}

interface EnumerateOverflowCtx {
  readonly holders: readonly ActiveOverflowHolder[];
  readonly demandLiquids: readonly string[];
  readonly origDemands: readonly number[];
  readonly suffixTotal: readonly number[];
  readonly suffixByDemand: readonly (readonly number[])[];
  readonly maxFutureInfPriority: readonly (readonly number[])[];
  readonly baseAllocations: readonly ConcreteOverflowAllocation[];
  readonly maxAssignments: number;
  readonly assignments: (readonly ConcreteOverflowAllocation[])[];
  readonly seenSigs: Set<string>;
  readonly budget: { nodes: number; truncated: boolean };
}

const copiesNeededForOverflow = (vol: number, cap: number): number => {
  if (vol <= EPSILON) {
    return 0;
  }
  return Number.isFinite(cap) ? Math.ceil((vol - EPSILON) / cap) : 1;
};

const partitionSingleDemandOverflowPicks = (
  ctx: EnumerateOverflowCtx,
  dIdx: number,
  picks: readonly OverflowHolderPick[],
): {
  readonly finPicks: OverflowHolderPick[];
  readonly infPick: OverflowHolderPick | undefined;
  readonly totFinCap: number;
} => {
  const finPicks: OverflowHolderPick[] = [];
  let infPick: OverflowHolderPick | undefined;
  let totFinCap = 0;
  for (const p of picks) {
    if (p.dIdx !== dIdx || p.copies <= 0) {
      continue;
    }
    const h = ctx.holders[p.holderIdx]!;
    if (Number.isFinite(h.capacity)) {
      finPicks.push(p);
      totFinCap += p.copies * h.capacity;
    } else {
      infPick = p;
    }
  }
  return { finPicks, infPick, totFinCap };
};

const buildFullFiniteOverflowAllocs = (params: {
  readonly ctx: EnumerateOverflowCtx;
  readonly liquid: string;
  readonly finPicks: readonly OverflowHolderPick[];
  readonly partialIdx?: number | undefined;
  readonly slack?: number | undefined;
}): ConcreteOverflowAllocation[] => {
  const { ctx, liquid, finPicks, partialIdx, slack = 0 } = params;
  return finPicks.map((p, idx) => {
    const h = ctx.holders[p.holderIdx]!;
    const fullVol = p.copies * h.capacity;
    return {
      holderId: h.id,
      liquid,
      count: p.copies,
      volumeMicrolitres: idx === partialIdx ? fullVol - slack : fullVol,
    };
  });
};

const expandSingleDemandOverflowPicks = (
  ctx: EnumerateOverflowCtx,
  dIdx: number,
  picks: readonly OverflowHolderPick[],
): ConcreteOverflowAllocation[][] => {
  const need = ctx.origDemands[dIdx]!;
  if (need <= EPSILON) {
    return [[]];
  }
  const liquid = ctx.demandLiquids[dIdx]!;
  const { finPicks, infPick, totFinCap } = partitionSingleDemandOverflowPicks(ctx, dIdx, picks);
  if (infPick !== undefined) {
    const infVol = need - totFinCap;
    if (infVol <= EPSILON) {
      return [];
    }
    const allocs = buildFullFiniteOverflowAllocs({ ctx, liquid, finPicks });
    allocs.push({
      holderId: ctx.holders[infPick.holderIdx]!.id,
      liquid,
      count: infPick.copies,
      volumeMicrolitres: infVol,
    });
    return [allocs];
  }
  const slack = totFinCap - need;
  if (slack < -EPSILON) {
    return [];
  }
  if (slack <= EPSILON) {
    return [buildFullFiniteOverflowAllocs({ ctx, liquid, finPicks })];
  }
  const variants: ConcreteOverflowAllocation[][] = [];
  for (let pIdx = finPicks.length - 1; pIdx >= 0; pIdx -= 1) {
    const partialHolder = ctx.holders[finPicks[pIdx]!.holderIdx]!;
    if (partialHolder.capacity > slack + EPSILON) {
      variants.push(buildFullFiniteOverflowAllocs({ ctx, liquid, finPicks, partialIdx: pIdx, slack }));
    }
  }
  return variants;
};

const emitCartesianOverflowVariants = (params: {
  readonly ctx: EnumerateOverflowCtx;
  readonly perDemand: readonly (readonly (readonly ConcreteOverflowAllocation[])[])[];
  readonly dIdx: number;
  readonly acc: ConcreteOverflowAllocation[];
}): void => {
  const { ctx, perDemand, dIdx, acc } = params;
  if (ctx.budget.truncated) {
    return;
  }
  if (dIdx >= perDemand.length) {
    const full = ctx.baseAllocations.length > 0 ? [...ctx.baseAllocations, ...acc] : [...acc];
    const sig = serializeOverflowAllocations(full);
    if (ctx.seenSigs.has(sig)) {
      return;
    }
    if (ctx.assignments.length >= ctx.maxAssignments) {
      ctx.budget.truncated = true;
      return;
    }
    ctx.seenSigs.add(sig);
    ctx.assignments.push(full);
    return;
  }
  for (const variant of perDemand[dIdx]!) {
    if (ctx.budget.truncated || !chargeVesselSearchBudget(ctx.budget)) {
      return;
    }
    const prevLen = acc.length;
    for (const a of variant) {
      acc.push(a);
    }
    emitCartesianOverflowVariants({ ctx, perDemand, dIdx: dIdx + 1, acc });
    acc.length = prevLen;
  }
};

const recordCompleteOverflowPicks = (ctx: EnumerateOverflowCtx, curPicks: readonly OverflowHolderPick[]): void => {
  const perDemand: ConcreteOverflowAllocation[][][] = [];
  for (let d = 0; d < ctx.origDemands.length; d += 1) {
    const variants = expandSingleDemandOverflowPicks(ctx, d, curPicks);
    if (variants.length === 0) {
      return;
    }
    perDemand.push(variants);
  }
  emitCartesianOverflowVariants({ ctx, perDemand, dIdx: 0, acc: [] });
};

const isUnboundedInfiniteCapHolder = (h: ActiveOverflowHolder): boolean =>
  !Number.isFinite(h.capacity) && h.count >= h.compat.length;

const canAnyRemainingHolderAddOverflowSlack = (params: {
  readonly ctx: EnumerateOverflowCtx;
  readonly hIdx: number;
  readonly remCap: readonly number[];
  readonly maxCap: readonly number[];
  readonly hasInf: readonly boolean[];
}): boolean => {
  const { ctx, hIdx, remCap, maxCap, hasInf } = params;
  for (let j = hIdx; j < ctx.holders.length; j += 1) {
    const hj = ctx.holders[j]!;
    if (!Number.isFinite(hj.capacity)) {
      continue;
    }
    for (const d of hj.compat) {
      if (!hasInf[d] && remCap[d]! + maxCap[d]! - EPSILON >= hj.capacity) {
        return true;
      }
    }
  }
  return false;
};

const enumerateUnboundedOverflowHolder = (params: {
  readonly ctx: EnumerateOverflowCtx;
  readonly h: ActiveOverflowHolder;
  readonly hIdx: number;
  readonly needy: readonly number[];
  readonly pos: number;
  readonly remCap: number[];
  readonly maxCap: number[];
  readonly hasInf: boolean[];
  readonly curPicks: OverflowHolderPick[];
}): void => {
  const { ctx, h, hIdx, needy, pos, remCap, maxCap, hasInf, curPicks } = params;
  if (ctx.budget.truncated) {
    return;
  }
  if (pos >= needy.length) {
    enumerateOverflowAssignmentsDfs({ ctx, hIdx: hIdx + 1, remCap, maxCap, hasInf, curPicks });
    return;
  }
  if (!chargeVesselSearchBudget(ctx.budget)) {
    return;
  }
  const d = needy[pos]!;
  const vol = remCap[d]!;
  const nextRem = [...remCap];
  const nextInf = [...hasInf];
  nextRem[d] = 0;
  nextInf[d] = true;
  curPicks.push({ holderIdx: hIdx, dIdx: d, copies: 1 });
  enumerateUnboundedOverflowHolder({
    ctx,
    h,
    hIdx,
    needy,
    pos: pos + 1,
    remCap: nextRem,
    maxCap,
    hasInf: nextInf,
    curPicks,
  });
  curPicks.pop();
  if (!ctx.budget.truncated && ctx.suffixByDemand[hIdx + 1]![d]! >= vol - EPSILON) {
    enumerateUnboundedOverflowHolder({ ctx, h, hIdx, needy, pos: pos + 1, remCap, maxCap, hasInf, curPicks });
  }
};

const computeFiniteHolderAllocationBounds = (params: {
  readonly h: ActiveOverflowHolder;
  readonly candidates: readonly number[];
  readonly remCap: readonly number[];
  readonly maxCap: readonly number[];
  readonly nextSuffixByDemand: readonly number[];
}): { readonly caps: number[]; readonly lo: number[]; readonly suffixLo: number[] } => {
  const { h, candidates, remCap, maxCap, nextSuffixByDemand } = params;
  const caps = candidates.map((d) => {
    const need = remCap[d]!;
    if (!Number.isFinite(h.capacity)) {
      return need > EPSILON ? 1 : 0;
    }
    const maxAllowedSlack = need > EPSILON ? Math.max(maxCap[d]!, h.capacity) : maxCap[d]!;
    if (need + maxAllowedSlack - EPSILON < h.capacity) {
      return 0;
    }
    return Math.max(0, Math.floor((need + maxAllowedSlack - EPSILON) / h.capacity));
  });
  const lo = candidates.map((d) => {
    const need = remCap[d]!;
    if (need <= EPSILON) {
      return 0;
    }
    const after = nextSuffixByDemand[d]!;
    if (after === Number.POSITIVE_INFINITY || after >= need - EPSILON) {
      return 0;
    }
    return copiesNeededForOverflow(need - after, h.capacity);
  });
  const suffixLo = new Array<number>(candidates.length + 1).fill(0);
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    suffixLo[i] = suffixLo[i + 1]! + lo[i]!;
  }
  return { caps, lo, suffixLo };
};

const applyFiniteOverflowHolderUse = (params: {
  readonly ctx: EnumerateOverflowCtx;
  readonly h: ActiveOverflowHolder;
  readonly hIdx: number;
  readonly candidates: readonly number[];
  readonly bounds: {
    readonly caps: readonly number[];
    readonly lo: readonly number[];
    readonly suffixLo: readonly number[];
  };
  readonly pos: number;
  readonly left: number;
  readonly d: number;
  readonly use: number;
  readonly remCap: readonly number[];
  readonly maxCap: readonly number[];
  readonly hasInf: readonly boolean[];
  readonly curPicks: OverflowHolderPick[];
}): void => {
  const { ctx, h, hIdx, candidates, bounds, pos, left, d, use, remCap, maxCap, hasInf, curPicks } = params;
  if (ctx.budget.truncated || !chargeVesselSearchBudget(ctx.budget)) {
    return;
  }
  const nextRem = [...remCap];
  const nextMax = [...maxCap];
  const nextInf = [...hasInf];
  if (use > 0) {
    if (Number.isFinite(h.capacity)) {
      nextRem[d] = nextRem[d]! - use * h.capacity;
      nextMax[d] = Math.max(nextMax[d]!, h.capacity);
    } else {
      nextRem[d] = 0;
      nextInf[d] = true;
    }
    curPicks.push({ holderIdx: hIdx, dIdx: d, copies: use });
  }
  enumerateFiniteOverflowHolder({
    ctx,
    h,
    hIdx,
    candidates,
    bounds,
    pos: pos + 1,
    left: left === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : left - use,
    remCap: nextRem,
    maxCap: nextMax,
    hasInf: nextInf,
    curPicks,
  });
  if (use > 0) {
    curPicks.pop();
  }
};

const enumerateFiniteOverflowHolder = (params: {
  readonly ctx: EnumerateOverflowCtx;
  readonly h: ActiveOverflowHolder;
  readonly hIdx: number;
  readonly candidates: readonly number[];
  readonly bounds: {
    readonly caps: readonly number[];
    readonly lo: readonly number[];
    readonly suffixLo: readonly number[];
  };
  readonly pos: number;
  readonly left: number;
  readonly remCap: number[];
  readonly maxCap: number[];
  readonly hasInf: boolean[];
  readonly curPicks: OverflowHolderPick[];
}): void => {
  const { ctx, h, hIdx, candidates, bounds, pos, left, remCap, maxCap, hasInf, curPicks } = params;
  if (ctx.budget.truncated) {
    return;
  }
  if (pos >= candidates.length) {
    enumerateOverflowAssignmentsDfs({ ctx, hIdx: hIdx + 1, remCap, maxCap, hasInf, curPicks });
    return;
  }
  const d = candidates[pos]!;
  const loPos = bounds.lo[pos]!;
  const maxByLeft = left === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : left - bounds.suffixLo[pos + 1]!;
  const hi = Math.min(maxByLeft, bounds.caps[pos]!);
  if (hi < loPos) {
    return;
  }
  const preferLowUse =
    remCap[d]! <= EPSILON || (Number.isFinite(h.capacity) && ctx.maxFutureInfPriority[hIdx + 1]![d]! > h.priority);
  if (!preferLowUse) {
    for (let use = hi; use >= loPos && !ctx.budget.truncated; use -= 1) {
      applyFiniteOverflowHolderUse({
        ctx,
        h,
        hIdx,
        candidates,
        bounds,
        pos,
        left,
        d,
        use,
        remCap,
        maxCap,
        hasInf,
        curPicks,
      });
    }
    return;
  }
  for (let use = loPos; use <= hi && !ctx.budget.truncated; use += 1) {
    applyFiniteOverflowHolderUse({
      ctx,
      h,
      hIdx,
      candidates,
      bounds,
      pos,
      left,
      d,
      use,
      remCap,
      maxCap,
      hasInf,
      curPicks,
    });
  }
};

const enumerateOverflowAssignmentsDfs = (params: {
  readonly ctx: EnumerateOverflowCtx;
  readonly hIdx: number;
  readonly remCap: number[];
  readonly maxCap: number[];
  readonly hasInf: boolean[];
  readonly curPicks: OverflowHolderPick[];
}): void => {
  const { ctx, hIdx, remCap, maxCap, hasInf, curPicks } = params;
  if (ctx.budget.truncated || !chargeVesselSearchBudget(ctx.budget)) {
    return;
  }
  let totalNeed = 0;
  for (const need of remCap) {
    if (need > EPSILON) {
      totalNeed += need;
    }
  }
  if (
    totalNeed <= EPSILON &&
    (hIdx >= ctx.holders.length || !canAnyRemainingHolderAddOverflowSlack({ ctx, hIdx, remCap, maxCap, hasInf }))
  ) {
    recordCompleteOverflowPicks(ctx, curPicks);
    return;
  }
  if (
    hIdx >= ctx.holders.length ||
    ctx.suffixTotal[hIdx]! < totalNeed - EPSILON ||
    !suffixCoversEveryRemainingDemand(remCap, ctx.suffixByDemand[hIdx]!)
  ) {
    return;
  }
  const h = ctx.holders[hIdx]!;
  if (isUnboundedInfiniteCapHolder(h)) {
    const needy = h.compat.filter((d) => remCap[d]! > EPSILON && !hasInf[d]);
    if (needy.length === 0) {
      enumerateOverflowAssignmentsDfs({ ctx, hIdx: hIdx + 1, remCap, maxCap, hasInf, curPicks });
      return;
    }
    enumerateUnboundedOverflowHolder({ ctx, h, hIdx, needy, pos: 0, remCap, maxCap, hasInf, curPicks });
    return;
  }
  const candidates = h.compat.filter((d) => {
    if (hasInf[d]) {
      return false;
    }
    if (remCap[d]! > EPSILON) {
      return true;
    }
    return Number.isFinite(h.capacity) && remCap[d]! + maxCap[d]! - EPSILON >= h.capacity;
  });
  if (candidates.length === 0) {
    enumerateOverflowAssignmentsDfs({ ctx, hIdx: hIdx + 1, remCap, maxCap, hasInf, curPicks });
    return;
  }
  const bounds = computeFiniteHolderAllocationBounds({
    h,
    candidates,
    remCap,
    maxCap,
    nextSuffixByDemand: ctx.suffixByDemand[hIdx + 1]!,
  });
  if (bounds.suffixLo[0]! > h.count) {
    return;
  }
  enumerateFiniteOverflowHolder({
    ctx,
    h,
    hIdx,
    candidates,
    bounds,
    pos: 0,
    left: h.count,
    remCap,
    maxCap,
    hasInf,
    curPicks,
  });
};

/**
 * Exhaustively enumerates up to `maxAssignments` distinct extremal concrete overflow assignments
 * within `MAX_VESSEL_ASSIGNMENT_NODES` so sequential steps can preserve arbitrary subsets of
 * holders (e.g., universal vehicle tanks or multi-liquid sealed receivers) and choose which
 * receiver holds partial slack, reporting `unproven: true` whenever the assignment cap or node
 * budget truncates enumeration.
 */
const buildActiveOverflowHolders = (
  holders: readonly ConcreteOverflowHolder[],
  demandLiquids: readonly string[],
): ActiveOverflowHolder[] => {
  const activeHolders: ActiveOverflowHolder[] = [];
  for (const h of holders) {
    if (h.capacity <= 0 || h.count <= 0) {
      continue;
    }
    const compat = matchExtraHolderDemands(h.accepts, demandLiquids);
    if (compat.length > 0) {
      activeHolders.push({
        id: h.id,
        capacity: h.capacity,
        count: h.count,
        priority: h.priority ?? 0,
        specificity: holderSpecificity(h.accepts),
        compat,
      });
    }
  }
  activeHolders.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.specificity - b.specificity ||
      b.capacity - a.capacity ||
      compareCodeUnits(a.id, b.id),
  );
  return activeHolders;
};

export const findConcreteLiquidOverflowAssignments = (params: {
  readonly demands: ReadonlyMap<string, number>;
  readonly holders: readonly ConcreteOverflowHolder[];
  readonly maxAssignments?: number | undefined;
  readonly allowFiniteAlternativesToUnbounded?: boolean | undefined;
}): {
  readonly ok: boolean;
  readonly unproven: boolean;
  readonly assignments: readonly (readonly ConcreteOverflowAllocation[])[];
} => {
  const { demands, holders, maxAssignments = 16, allowFiniteAlternativesToUnbounded = true } = params;
  const demandLiquids: string[] = [];
  const remNeeds: number[] = [];
  for (const [liquid, vol] of demands) {
    if (vol > EPSILON) {
      demandLiquids.push(liquid);
      remNeeds.push(vol);
    }
  }
  if (demandLiquids.length === 0) {
    return { ok: true, unproven: false, assignments: [[]] };
  }
  const activeHolders = buildActiveOverflowHolders(holders, demandLiquids);
  const baseAllocations: ConcreteOverflowAllocation[] = [];
  let searchHolders: ActiveOverflowHolder[];
  if (allowFiniteAlternativesToUnbounded) {
    // Finite-capacity holders run before infinite-capacity holders so mixed finite+infinite assignments are enumerated.
    const finiteCapHolders = activeHolders.filter((h) => Number.isFinite(h.capacity));
    const infCapHolders = activeHolders.filter((h) => !Number.isFinite(h.capacity));
    searchHolders = [...finiteCapHolders, ...infCapHolders];
  } else {
    applyInfiniteOverflowHolders({ holders: activeHolders, demandLiquids, remNeeds, allocations: baseAllocations });
    if (remNeeds.every((v) => v <= EPSILON)) {
      return { ok: true, unproven: false, assignments: [baseAllocations] };
    }
    searchHolders = activeHolders.filter(
      (h) => !isUnboundedOverflowHolder(h) && h.compat.some((d) => remNeeds[d]! > EPSILON),
    );
  }
  const origDemands = [...remNeeds];
  const { suffixTotal, suffixByDemand, maxFutureInfPriority } = computeOverflowHolderSuffixBounds(
    searchHolders,
    demandLiquids.length,
  );
  const assignments: (readonly ConcreteOverflowAllocation[])[] = [];
  const seenSigs = new Set<string>();
  const budget = { nodes: 0, truncated: false };
  enumerateOverflowAssignmentsDfs({
    ctx: {
      holders: searchHolders,
      demandLiquids,
      origDemands,
      suffixTotal,
      suffixByDemand,
      maxFutureInfPriority,
      baseAllocations,
      maxAssignments: Math.max(1, maxAssignments),
      assignments,
      seenSigs,
      budget,
    },
    hIdx: 0,
    remCap: remNeeds,
    maxCap: new Array<number>(demandLiquids.length).fill(0),
    hasInf: new Array<boolean>(demandLiquids.length).fill(false),
    curPicks: [],
  });
  if (assignments.length === 0) {
    return { ok: false, unproven: budget.truncated, assignments: [] };
  }
  return { ok: true, unproven: budget.truncated, assignments };
};

const testSinglePourableCandidate = (params: {
  readonly index: StaticReachabilityIndex;
  readonly liquid: string;
  readonly curSameVol: number;
  readonly otherFinitePourable: ReadonlyMap<string, number>;
  readonly pourableVesselCount: (vesselId: string) => number;
  readonly candidateId: string;
  readonly candidateCap: number;
  readonly volume: number;
}): { readonly ok: boolean; readonly unproven: boolean } => {
  const { index, liquid, curSameVol, otherFinitePourable, pourableVesselCount, candidateId, candidateCap, volume } =
    params;
  const remSame = Math.max(0, curSameVol + volume - candidateCap);
  const demand = new Map(otherFinitePourable);
  if (remSame > EPSILON) {
    demand.set(liquid, remSame);
  }
  if (demand.size === 0) {
    return { ok: true, unproven: false };
  }
  return unconsumedVesselCapacityCoversLiquids({
    index,
    liquidSpend: demand,
    vesselCountAfterSpend: (vId) => {
      if (index.registry.items.get(vId)?.vessel?.pour === undefined) {
        return 0;
      }
      const raw = pourableVesselCount(vId);
      if (vId !== candidateId || raw === Number.POSITIVE_INFINITY) {
        return raw;
      }
      return Math.max(0, raw - 1);
    },
  });
};

const maxReceiptForSinglePourableCandidate = (params: {
  readonly index: StaticReachabilityIndex;
  readonly liquid: string;
  readonly curSameVol: number;
  readonly otherFinitePourable: ReadonlyMap<string, number>;
  readonly pourableVesselCount: (vesselId: string) => number;
  readonly candidate: { readonly id: string; readonly capacity: number; readonly count: number };
  readonly maxNeeded: number;
}): { readonly received: number; readonly unproven: boolean } => {
  const { index, liquid, curSameVol, otherFinitePourable, pourableVesselCount, candidate, maxNeeded } = params;
  const hiTarget = Math.min(maxNeeded, candidate.capacity);
  const fullCheck = testSinglePourableCandidate({
    index,
    liquid,
    curSameVol,
    otherFinitePourable,
    pourableVesselCount,
    candidateId: candidate.id,
    candidateCap: candidate.capacity,
    volume: hiTarget,
  });
  if (fullCheck.ok) {
    return { received: hiTarget, unproven: false };
  }
  let { unproven } = fullCheck;
  if (hiTarget < 1 || curSameVol <= EPSILON || curSameVol + hiTarget <= candidate.capacity + EPSILON) {
    return { received: 0, unproven };
  }
  const minCheck = testSinglePourableCandidate({
    index,
    liquid,
    curSameVol,
    otherFinitePourable,
    pourableVesselCount,
    candidateId: candidate.id,
    candidateCap: candidate.capacity,
    volume: 1,
  });
  if (!minCheck.ok) {
    return { received: 0, unproven: unproven || minCheck.unproven };
  }
  let lo = 1;
  let hi = Math.ceil(hiTarget) - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const midCheck = testSinglePourableCandidate({
      index,
      liquid,
      curSameVol,
      otherFinitePourable,
      pourableVesselCount,
      candidateId: candidate.id,
      candidateCap: candidate.capacity,
      volume: mid,
    });
    if (midCheck.ok) {
      lo = mid;
    } else {
      unproven = unproven || midCheck.unproven;
      hi = mid - 1;
    }
  }
  return { received: lo, unproven };
};

const collectOtherFinitePourableLiquids = (
  currentPourableLiquids: ReadonlyMap<string, number>,
  skipLiquid: string,
): Map<string, number> => {
  const otherFinite = new Map<string, number>();
  for (const [other, vol] of currentPourableLiquids) {
    if (other !== skipLiquid && Number.isFinite(vol) && vol > EPSILON) {
      otherFinite.set(other, vol);
    }
  }
  return otherFinite;
};

/**
 * Exact maximum microlitres of `liquid` (up to `recoveredVolume`) receivable into a SINGLE loose
 * serviceable pourable vessel copy (`inventory.ts`, `planLiquidReceipts` / `liquids.ts`,
 * `validLiquidRecoveryChoices`), preserving room for all existing finite pourable liquids.
 */
export const maxSinglePourableVesselReceipt = (params: {
  readonly index: StaticReachabilityIndex;
  readonly liquid: string;
  readonly recoveredVolume: number;
  readonly currentPourableLiquids: ReadonlyMap<string, number>;
  readonly pourableVesselCount: (vesselId: string) => number;
}): { readonly received: number; readonly vesselId: string | undefined; readonly unproven: boolean } => {
  const { index, liquid, recoveredVolume, currentPourableLiquids, pourableVesselCount } = params;
  if (recoveredVolume <= EPSILON) {
    return { received: 0, vesselId: undefined, unproven: false };
  }
  const candidates = [...collectServiceablePourableVesselsForLiquid(index, liquid, pourableVesselCount)].sort(
    (a, b) => b.capacity - a.capacity || compareCodeUnits(a.id, b.id),
  );
  const curSameRaw = currentPourableLiquids.get(liquid) ?? 0;
  const curSameVol = Number.isFinite(curSameRaw) ? curSameRaw : 0;
  const otherFinitePourable = collectOtherFinitePourableLiquids(currentPourableLiquids, liquid);
  let best = 0;
  let bestVesselId: string | undefined;
  let unproven = false;
  for (const cand of candidates) {
    if (cand.capacity <= best) {
      break;
    }
    const res = maxReceiptForSinglePourableCandidate({
      index,
      liquid,
      curSameVol,
      otherFinitePourable,
      pourableVesselCount,
      candidate: cand,
      maxNeeded: recoveredVolume,
    });
    unproven = unproven || res.unproven;
    if (res.received > best) {
      best = res.received;
      bestVesselId = cand.id;
      if (best >= recoveredVolume - EPSILON) {
        return { received: recoveredVolume, vesselId: bestVesselId, unproven: false };
      }
    }
  }
  return { received: best, vesselId: bestVesselId, unproven };
};

export interface SinglePourableVesselReceiptCandidate {
  readonly vesselId: string;
  readonly received: number;
  readonly nextRemSame: number;
}

const pourableVesselClassKey = (index: StaticReachabilityIndex, vId: string, capacity: number): string => {
  const accepts = index.registry.items.get(vId)?.vessel?.accepts;
  const acceptsKey = accepts === 'any' || accepts === undefined ? '*' : [...accepts].sort(compareCodeUnits).join(',');
  return `${acceptsKey}@${capacity}`;
};

/**
 * Enumerates distinct `(accepts, capacity)` single-copy pourable vessel receipts for atomic compound
 * recovery (`liquids.ts`, `validLiquidRecoveryChoices`), returning `nextRemSame` so callers reserve
 * the physical receiver copy without allowing a later liquid in the same operation to repack or reuse it.
 */
export const collectSinglePourableVesselReceipts = (params: {
  readonly index: StaticReachabilityIndex;
  readonly liquid: string;
  readonly recoveredVolume: number;
  readonly unreservedBasePourable: ReadonlyMap<string, number>;
  readonly pourableVesselCount: (vesselId: string) => number;
  readonly multiLiquid: boolean;
}): { readonly candidates: readonly SinglePourableVesselReceiptCandidate[]; readonly unproven: boolean } => {
  const { index, liquid, recoveredVolume, unreservedBasePourable, pourableVesselCount, multiLiquid } = params;
  if (recoveredVolume <= EPSILON) {
    return { candidates: [], unproven: false };
  }
  const curSameRaw = unreservedBasePourable.get(liquid) ?? 0;
  const curSameVol = Number.isFinite(curSameRaw) ? curSameRaw : 0;
  const otherFinitePourable = collectOtherFinitePourableLiquids(unreservedBasePourable, liquid);
  if (!multiLiquid) {
    const best = maxSinglePourableVesselReceipt({
      index,
      liquid,
      recoveredVolume,
      currentPourableLiquids: unreservedBasePourable,
      pourableVesselCount,
    });
    if (best.received <= EPSILON || best.vesselId === undefined) {
      return { candidates: [], unproven: best.unproven };
    }
    const cap = index.registry.items.get(best.vesselId)?.vessel?.capacityMicrolitres ?? 0;
    return {
      candidates: [
        {
          vesselId: best.vesselId,
          received: best.received,
          nextRemSame: Math.max(0, curSameVol + best.received - cap),
        },
      ],
      unproven: best.unproven,
    };
  }
  const raw = [...collectServiceablePourableVesselsForLiquid(index, liquid, pourableVesselCount)].sort(
    (a, b) => b.capacity - a.capacity || compareCodeUnits(a.id, b.id),
  );
  const seenClasses = new Set<string>();
  const out: SinglePourableVesselReceiptCandidate[] = [];
  let unproven = false;
  for (const cand of raw) {
    const clsKey = pourableVesselClassKey(index, cand.id, cand.capacity);
    if (seenClasses.has(clsKey)) {
      continue;
    }
    seenClasses.add(clsKey);
    const res = maxReceiptForSinglePourableCandidate({
      index,
      liquid,
      curSameVol,
      otherFinitePourable,
      pourableVesselCount,
      candidate: cand,
      maxNeeded: recoveredVolume,
    });
    unproven = unproven || res.unproven;
    if (res.received > EPSILON) {
      out.push({
        vesselId: cand.id,
        received: res.received,
        nextRemSame: Math.max(0, curSameVol + res.received - cand.capacity),
      });
    }
  }
  out.sort((a, b) => b.received - a.received || compareCodeUnits(a.vesselId, b.vesselId));
  return { candidates: out, unproven };
};

export interface OpenedVehicleTankState {
  opened: number;
  peeledOpened: number;
  ownerPeeledAfterOpen?: Record<string, number> | undefined;
}

export const cloneOpenedVehicleTankState = (s: OpenedVehicleTankState): OpenedVehicleTankState => ({
  opened: s.opened,
  peeledOpened: s.peeledOpened,
  ...(s.ownerPeeledAfterOpen ? { ownerPeeledAfterOpen: { ...s.ownerPeeledAfterOpen } } : {}),
});

export const serializeOpenedVehicleTankState = (s: OpenedVehicleTankState): string => {
  const base = `${s.opened}/${s.peeledOpened}`;
  const owners = s.ownerPeeledAfterOpen
    ? Object.entries(s.ownerPeeledAfterOpen)
        .filter(([, cnt]) => cnt > 0)
        .sort(([a], [b]) => compareCodeUnits(a, b))
        .map(([id, cnt]) => `${id}:${cnt}`)
        .join(';')
    : '';
  return owners.length > 0 ? `${base}/${owners}` : base;
};

interface TankOwnerDagInfo {
  readonly compatible: boolean;
  readonly mustMounted: readonly VehicleFittingPlan[];
  readonly mustRemoved: readonly VehicleFittingPlan[];
  readonly blockedPairs: readonly { readonly mountedId: string; readonly coverId: string }[];
}

interface PlanBlockerGraph {
  readonly byId: ReadonlyMap<string, VehicleFittingPlan>;
  readonly blockedByTransitive: ReadonlyMap<string, ReadonlySet<string>>;
  readonly tankOwnerDagCache: Map<string, TankOwnerDagInfo>;
}

const PLAN_BLOCKER_GRAPH_CACHE = new WeakMap<readonly VehicleFittingPlan[], PlanBlockerGraph>();

const computeTransitiveBlockers = (
  byId: ReadonlyMap<string, VehicleFittingPlan>,
  fitId: string,
): ReadonlySet<string> => {
  const visited = new Set<string>();
  const stack = [...(byId.get(fitId)?.blockedBy ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) {
      continue;
    }
    visited.add(id);
    const f = byId.get(id);
    if (f) {
      for (const b of f.blockedBy) {
        stack.push(b);
      }
    }
  }
  return visited;
};

const getPlanBlockerGraph = (plan: readonly VehicleFittingPlan[]): PlanBlockerGraph => {
  const cached = PLAN_BLOCKER_GRAPH_CACHE.get(plan);
  if (cached) {
    return cached;
  }
  const byId = new Map<string, VehicleFittingPlan>();
  for (const f of plan) {
    byId.set(f.id, f);
  }
  const blockedByTransitive = new Map<string, ReadonlySet<string>>();
  for (const f of plan) {
    blockedByTransitive.set(f.id, computeTransitiveBlockers(byId, f.id));
  }
  const graph: PlanBlockerGraph = { byId, blockedByTransitive, tankOwnerDagCache: new Map() };
  PLAN_BLOCKER_GRAPH_CACHE.set(plan, graph);
  return graph;
};

export const findVehicleFittingInPlan = (
  plan: readonly VehicleFittingPlan[],
  fitId: string,
): VehicleFittingPlan | undefined => getPlanBlockerGraph(plan).byId.get(fitId);

export const isFittingBlockedBy = (plan: readonly VehicleFittingPlan[], fitId: string, coverId: string): boolean =>
  getPlanBlockerGraph(plan).blockedByTransitive.get(fitId)?.has(coverId) ?? false;

export const fittingTouchedByCover = (fit: VehicleFittingPlan, coverId: string): boolean =>
  fit.shutCoverId === coverId || (fit.fillerOwners?.some((owner) => owner.shutCoverId === coverId) ?? false);

const collectRequiredCoversForTankOwner = (
  fit: VehicleFittingPlan,
  owner: NonNullable<VehicleFittingPlan['fillerOwners']>[number],
): string[] => {
  const covers: string[] = [];
  if (fit.shutCoverId !== undefined) {
    covers.push(fit.shutCoverId);
  }
  if (owner.shutCoverId !== undefined && owner.shutCoverId !== fit.shutCoverId) {
    covers.push(owner.shutCoverId);
  }
  return covers;
};

const isTankOwnerCompatibleInGraph = (
  graph: PlanBlockerGraph,
  mustStay: readonly string[],
  mustRemove: readonly string[],
): boolean => {
  for (const u of mustStay) {
    for (const r of mustRemove) {
      if (u === r || graph.blockedByTransitive.get(r)?.has(u)) {
        return false;
      }
    }
  }
  return true;
};

const collectBlockedMountedCoverPairs = (
  graph: PlanBlockerGraph,
  mustMounted: readonly VehicleFittingPlan[],
  mustRemoved: readonly VehicleFittingPlan[],
): { readonly mountedId: string; readonly coverId: string }[] => {
  const blockedPairs: { readonly mountedId: string; readonly coverId: string }[] = [];
  for (const w of mustMounted) {
    const blockedSet = graph.blockedByTransitive.get(w.id);
    if (!blockedSet) {
      continue;
    }
    for (const b of mustRemoved) {
      if (blockedSet.has(b.id)) {
        blockedPairs.push({ mountedId: w.id, coverId: b.id });
      }
    }
  }
  return blockedPairs;
};

const getTankOwnerDagInfo = (
  plan: readonly VehicleFittingPlan[],
  fit: VehicleFittingPlan,
  owner: NonNullable<VehicleFittingPlan['fillerOwners']>[number],
): TankOwnerDagInfo => {
  const graph = getPlanBlockerGraph(plan);
  const key = `${fit.id}\0${owner.ownerId}\0${owner.shutCoverId ?? ''}`;
  const cached = graph.tankOwnerDagCache.get(key);
  if (cached) {
    return cached;
  }
  const mustStay = owner.ownerId === fit.id ? [fit.id] : [fit.id, owner.ownerId];
  const mustRemove = collectRequiredCoversForTankOwner(fit, owner);
  const compatible = isTankOwnerCompatibleInGraph(graph, mustStay, mustRemove);
  const isBlocked = (a: string, b: string): boolean => graph.blockedByTransitive.get(a)?.has(b) ?? false;
  const mustMounted = compatible ? plan.filter((f) => mustStay.some((u) => f.id === u || isBlocked(f.id, u))) : [];
  const mustRemoved = compatible ? plan.filter((f) => mustRemove.some((r) => f.id === r || isBlocked(r, f.id))) : [];
  const blockedPairs = compatible ? collectBlockedMountedCoverPairs(graph, mustMounted, mustRemoved) : [];
  const info: TankOwnerDagInfo = { compatible, mustMounted, mustRemoved, blockedPairs };
  graph.tankOwnerDagCache.set(key, info);
  return info;
};

export const isTankOwnerPhysicallyCompatible = (
  plan: readonly VehicleFittingPlan[],
  fit: VehicleFittingPlan,
  owner: NonNullable<VehicleFittingPlan['fillerOwners']>[number],
): boolean => getTankOwnerDagInfo(plan, fit, owner).compatible;

const applyMustRemovedCoverBounds = (params: {
  readonly mustRemoved: readonly VehicleFittingPlan[];
  readonly vCount: number;
  readonly initialBound: number;
  readonly getCoverMountedCount: (coverId: string) => number | undefined;
  readonly ignoreInfiniteCoverFull: boolean;
}): { readonly bound: number; readonly coverById: Map<string, number> } => {
  const { mustRemoved, vCount, initialBound, getCoverMountedCount, ignoreInfiniteCoverFull } = params;
  const coverById = new Map<string, number>();
  let bound = initialBound;
  for (const b of mustRemoved) {
    if (!b.removable) {
      return { bound: 0, coverById };
    }
    const mb = getCoverMountedCount(b.id);
    if (mb === undefined) {
      return { bound: 0, coverById };
    }
    coverById.set(b.id, mb);
    if (vCount === Number.POSITIVE_INFINITY) {
      if (!ignoreInfiniteCoverFull && mb === Number.POSITIVE_INFINITY) {
        return { bound: 0, coverById };
      }
    } else {
      bound = Math.min(bound, Math.max(0, vCount - mb));
    }
  }
  return { bound, coverById };
};

export const maxAccessibleTankCopiesForOwner = (params: {
  readonly plan: readonly VehicleFittingPlan[];
  readonly fit: VehicleFittingPlan;
  readonly owner: NonNullable<VehicleFittingPlan['fillerOwners']>[number];
  readonly vCount: number;
  readonly getMountedCount: (fitId: string, removable: boolean) => number;
  readonly getCoverMountedCount: (coverId: string) => number | undefined;
  readonly ignoreInfiniteCoverFull?: boolean | undefined;
}): number => {
  const { plan, fit, owner, vCount, getMountedCount, getCoverMountedCount, ignoreInfiniteCoverFull = false } = params;
  if (vCount <= 0) {
    return 0;
  }
  const dag = getTankOwnerDagInfo(plan, fit, owner);
  if (!dag.compatible) {
    return 0;
  }
  const needMountedMap = dag.blockedPairs.length > 0 && vCount !== Number.POSITIVE_INFINITY;
  const mountedById = needMountedMap ? new Map<string, number>() : undefined;
  let bound = vCount;
  for (const w of dag.mustMounted) {
    const mw = getMountedCount(w.id, w.removable);
    mountedById?.set(w.id, mw);
    bound = Math.min(bound, mw);
  }
  if (bound <= 0 || dag.mustRemoved.length === 0) {
    return Math.max(0, bound);
  }
  const { bound: coverBound, coverById } = applyMustRemovedCoverBounds({
    mustRemoved: dag.mustRemoved,
    vCount,
    initialBound: bound,
    getCoverMountedCount,
    ignoreInfiniteCoverFull,
  });
  bound = coverBound;
  if (vCount === Number.POSITIVE_INFINITY || bound <= 0 || !mountedById) {
    return Math.max(0, bound);
  }
  for (const pair of dag.blockedPairs) {
    bound = Math.min(bound, Math.max(0, mountedById.get(pair.mountedId)! - coverById.get(pair.coverId)!));
  }
  return Math.max(0, bound);
};

export interface EmbeddedDonorProfileLike {
  readonly item: string;
  remainingCount: number;
  readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly burnShare: number;
  readonly vesselFill?: EmbeddedDonorVesselFill | undefined;
}

export interface EmbeddedDonorFillTransition {
  readonly copies: number;
  readonly nextFill: EmbeddedDonorVesselFill | undefined;
  readonly drop?: boolean | undefined;
}

export interface EmbeddedDonorProfileGroup {
  readonly key: string;
  readonly indices: readonly number[];
  readonly totalCount: number;
}

export interface EmbeddedDonorTransitionStep {
  readonly groupIdx: number;
  readonly transitionIdx: number;
  readonly copies: number;
}

export const MAX_DONOR_PROFILE_BRANCHES = 16;

const embeddedDonorProfileSignature = (d: EmbeddedDonorProfileLike): string => {
  const liqs = d.liquids
    .map((l) => `${l.liquid}@${Math.round(l.volumeMicrolitres * 1000)}`)
    .sort(compareCodeUnits)
    .join(',');
  return `${Math.round(d.burnShare * 1e6)}|${liqs}`;
};

const addDonorCountBounded = (a: number, b: number): number =>
  a === Number.POSITIVE_INFINITY || b === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : a + b;

const groupMatchingEmbeddedDonors = <T extends EmbeddedDonorProfileLike>(
  donors: readonly T[],
  matches: (d: T) => boolean,
): EmbeddedDonorProfileGroup[] => {
  const byKey = new Map<string, { readonly indices: number[]; totalCount: number }>();
  for (let i = 0; i < donors.length; i += 1) {
    const d = donors[i]!;
    if (d.remainingCount <= 0 || !matches(d)) {
      continue;
    }
    const key = embeddedDonorProfileSignature(d);
    const prev = byKey.get(key);
    if (prev) {
      prev.indices.push(i);
      prev.totalCount = addDonorCountBounded(prev.totalCount, d.remainingCount);
    } else {
      byKey.set(key, { indices: [i], totalCount: d.remainingCount });
    }
  }
  return [...byKey.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([key, g]) => ({ key, indices: g.indices, totalCount: g.totalCount }));
};

interface DonorTransitionEnumCtx {
  readonly groups: readonly EmbeddedDonorProfileGroup[];
  readonly needCounts: readonly number[];
  readonly maxBranches: number;
  readonly plans: (readonly EmbeddedDonorTransitionStep[])[];
  truncated: boolean;
}

const computeDonorSuffixCap = (remCaps: readonly number[], gIdx: number): number => {
  let suffixCap = 0;
  for (let j = gIdx + 1; j < remCaps.length; j += 1) {
    suffixCap = addDonorCountBounded(suffixCap, remCaps[j]!);
  }
  return suffixCap;
};

const computeDonorTakeBounds = (
  remCaps: readonly number[],
  gIdx: number,
  remNeed: number,
): { readonly lo: number; readonly hi: number } => {
  const suffixCap = computeDonorSuffixCap(remCaps, gIdx);
  const capHere = remCaps[gIdx]!;
  return {
    lo: suffixCap === Number.POSITIVE_INFINITY ? 0 : Math.max(0, remNeed - suffixCap),
    hi: capHere === Number.POSITIVE_INFINITY ? remNeed : Math.min(remNeed, capHere),
  };
};

const withDecrementedDonorCap = (remCaps: readonly number[], gIdx: number, take: number): number[] => {
  const nextCaps = [...remCaps];
  const capHere = remCaps[gIdx]!;
  if (capHere !== Number.POSITIVE_INFINITY) {
    nextCaps[gIdx] = capHere - take;
  }
  return nextCaps;
};

const enumerateDonorTransitionStep = (params: {
  readonly ctx: DonorTransitionEnumCtx;
  readonly tIdx: number;
  readonly gIdx: number;
  readonly remNeed: number;
  readonly remCaps: number[];
  readonly curSteps: EmbeddedDonorTransitionStep[];
}): void => {
  const { ctx, tIdx, gIdx, remNeed, remCaps, curSteps } = params;
  if (ctx.truncated) {
    return;
  }
  if (tIdx >= ctx.needCounts.length) {
    if (ctx.plans.length >= ctx.maxBranches) {
      ctx.truncated = true;
    } else {
      ctx.plans.push([...curSteps]);
    }
    return;
  }
  if (remNeed <= 0) {
    const nextT = tIdx + 1;
    enumerateDonorTransitionStep({
      ctx,
      tIdx: nextT,
      gIdx: 0,
      remNeed: ctx.needCounts[nextT] ?? 0,
      remCaps,
      curSteps,
    });
    return;
  }
  if (gIdx >= ctx.groups.length) {
    return;
  }
  const { lo, hi } = computeDonorTakeBounds(remCaps, gIdx, remNeed);
  for (let take = hi; take >= lo && !ctx.truncated; take -= 1) {
    if (take > 0) {
      curSteps.push({ groupIdx: gIdx, transitionIdx: tIdx, copies: take });
    }
    enumerateDonorTransitionStep({
      ctx,
      tIdx,
      gIdx: gIdx + 1,
      remNeed: remNeed - take,
      remCaps: withDecrementedDonorCap(remCaps, gIdx, take),
      curSteps,
    });
    if (take > 0) {
      curSteps.pop();
    }
  }
};

const computeDonorTransitionNeedCounts = (
  groups: readonly EmbeddedDonorProfileGroup[],
  activeTransitions: readonly EmbeddedDonorFillTransition[],
): number[] => {
  let remBudget = 0;
  for (const g of groups) {
    remBudget = addDonorCountBounded(remBudget, g.totalCount);
  }
  const needCounts: number[] = [];
  for (const t of activeTransitions) {
    const assign = remBudget === Number.POSITIVE_INFINITY ? t.copies : Math.min(t.copies, remBudget);
    needCounts.push(assign);
    if (remBudget !== Number.POSITIVE_INFINITY) {
      remBudget -= assign;
    }
  }
  return needCounts;
};

export const planEmbeddedDonorProfileTransitions = <T extends EmbeddedDonorProfileLike>(params: {
  readonly donors: readonly T[];
  readonly matches: (d: T) => boolean;
  readonly transitions: readonly EmbeddedDonorFillTransition[];
  readonly nonDonorCount?: number | undefined;
  readonly preferNonDonorFirst?: boolean | undefined;
  readonly maxBranches?: number | undefined;
}): {
  readonly groups: readonly EmbeddedDonorProfileGroup[];
  readonly activeTransitions: readonly EmbeddedDonorFillTransition[];
  readonly plans: readonly (readonly EmbeddedDonorTransitionStep[])[];
  readonly truncated: boolean;
} => {
  const {
    donors,
    matches,
    transitions,
    nonDonorCount = 0,
    preferNonDonorFirst = true,
    maxBranches = MAX_DONOR_PROFILE_BRANCHES,
  } = params;
  const activeTransitions = transitions.filter((t) => t.copies > 0);
  if (activeTransitions.length === 0 || donors.length === 0) {
    return { groups: [], activeTransitions: [], plans: [], truncated: false };
  }
  const donorGroups = groupMatchingEmbeddedDonors(donors, matches);
  if (donorGroups.length === 0) {
    return { groups: [], activeTransitions: [], plans: [], truncated: false };
  }
  const nonDonorGroup: EmbeddedDonorProfileGroup | undefined =
    nonDonorCount > 0 ? { key: '\0nonDonor', indices: [], totalCount: nonDonorCount } : undefined;
  let groups: EmbeddedDonorProfileGroup[];
  if (!nonDonorGroup) {
    groups = donorGroups;
  } else if (preferNonDonorFirst) {
    groups = [nonDonorGroup, ...donorGroups];
  } else {
    groups = [...donorGroups, nonDonorGroup];
  }
  const needCounts = computeDonorTransitionNeedCounts(groups, activeTransitions);
  if (needCounts.every((n) => n <= 0)) {
    return { groups, activeTransitions, plans: [], truncated: false };
  }
  if (groups.length === 1) {
    const singlePlan = needCounts
      .map((copies, transitionIdx) => ({ groupIdx: 0, transitionIdx, copies }))
      .filter((s) => s.copies > 0);
    return { groups, activeTransitions, plans: [singlePlan], truncated: false };
  }
  const ctx: DonorTransitionEnumCtx = {
    groups,
    needCounts,
    maxBranches: Math.max(1, maxBranches),
    plans: [],
    truncated: false,
  };
  enumerateDonorTransitionStep({
    ctx,
    tIdx: 0,
    gIdx: 0,
    remNeed: needCounts[0]!,
    remCaps: groups.map((g) => g.totalCount),
    curSteps: [],
  });
  return { groups, activeTransitions, plans: ctx.plans, truncated: ctx.truncated };
};

const applySingleDonorTransitionStep = <T extends EmbeddedDonorProfileLike>(params: {
  readonly donors: T[];
  readonly indices: readonly number[];
  readonly copies: number;
  readonly nextFill: EmbeddedDonorFillTransition['nextFill'];
  readonly drop: boolean;
  readonly added: T[];
}): void => {
  const { donors, indices, copies, nextFill, drop, added } = params;
  if (indices.length === 0) {
    return;
  }
  let left = copies;
  for (const idx of indices) {
    if (left <= 0) {
      break;
    }
    const d = donors[idx]!;
    if (d.remainingCount <= 0) {
      continue;
    }
    const take = d.remainingCount === Number.POSITIVE_INFINITY ? left : Math.min(d.remainingCount, left);
    if (d.remainingCount !== Number.POSITIVE_INFINITY) {
      d.remainingCount -= take;
    }
    left -= take;
    if (drop) {
      continue;
    }
    const nextDonor: EmbeddedDonorProfileLike = {
      item: d.item,
      remainingCount: take,
      liquids: d.liquids,
      burnShare: d.burnShare,
      ...(nextFill === undefined ? {} : { vesselFill: { ...nextFill } }),
    };
    added.push(nextDonor as T);
  }
};

export const applyEmbeddedDonorTransitionPlan = <T extends EmbeddedDonorProfileLike>(params: {
  readonly donors: T[];
  readonly groups: readonly EmbeddedDonorProfileGroup[];
  readonly activeTransitions: readonly EmbeddedDonorFillTransition[];
  readonly plan: readonly EmbeddedDonorTransitionStep[];
}): void => {
  const { donors, groups, activeTransitions, plan } = params;
  const added: T[] = [];
  for (const step of plan) {
    const tr = activeTransitions[step.transitionIdx]!;
    applySingleDonorTransitionStep({
      donors,
      indices: groups[step.groupIdx]!.indices,
      copies: step.copies,
      nextFill: tr.nextFill,
      drop: Boolean(tr.drop),
      added,
    });
  }
  for (const a of added) {
    donors.push(a);
  }
};
