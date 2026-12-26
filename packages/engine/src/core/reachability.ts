// Static runtime-faithful indexed incremental reachability solver, Holdout structural floor check,
// zero-book core progression check, and source/sink compatibility lints.

import { claimed } from './capabilities.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import { disassemblyLiquidOutputs, disassemblyOutputs, pieceDisassemblyOutputs } from './disassembly.ts';
import { isMachine } from './machineWork.ts';
import { magazineSpec } from './magazine.ts';
import {
  buildStaticIndex,
  type ExclusiveTag,
  type StaticReachabilityIndex,
  spentCaseId,
  vehicleFittingPlan,
} from './reachabilityIndex.ts';
import {
  chargerAddedChargeUnits,
  craftFuelIssues,
  type ExclusiveEmbeddedLiquidSource,
  evaluatePowerState,
  heatAvailable,
  type PowerEvaluation,
  recipeWorkDurationSeconds,
} from './reachabilityPower.ts';
import {
  isRepairRecipe,
  recipeOperatingResourcesReplenish,
  repairExecutabilityIssue,
  type SkillClosureView,
  SkillProgressionEngine,
} from './reachabilitySkills.ts';
import { extractGuaranteedComposedSite, extractWorldSources, type WorldSources } from './reachabilityWorld.ts';
import type { RegistryReadMemo } from './registryReads.ts';
import type { ComposedSiteDef } from './schema/scenarios.ts';
import type { StartDef } from './schema/starts.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';
import { startSkills } from './startState.ts';
import type { CompiledTemplate } from './templates.ts';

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
}

/** Walk only positive-probability, positive-count loot, once per table (context-agnostic legacy helper). */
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
    tracker.secondLevel = tracker.bestLevel;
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

interface WorldDerivedCopyIndex {
  readonly vehicleRemovableCounts: ReadonlyMap<string, number>;
  readonly boardingYieldCounts: ReadonlyMap<string, number>;
  readonly directBoardingYieldCounts: ReadonlyMap<string, number>;
  readonly furnitureByYieldItem: ReadonlyMap<string, readonly string[]>;
}

interface ClosureState {
  readonly worldDerivedCopies: WorldDerivedCopyIndex;
  readonly items: Set<string>;
  readonly freshlyProducedItems: Set<string>;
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
  readonly capSensitiveCraftables: Set<string>;
  readonly unlockedConditionalFurniture: Set<string>;
  readonly knowledge: Set<string>;
  readonly skills: Map<string, number>;
  readonly workstations: Set<string>;
  readonly unpoweredWorkstations: Set<string>;
  readonly workstationQualities: Map<string, number>;
  readonly workstationBonuses: Map<string, number>;
  readonly handheldTopTwo: Map<string, TopTwoTracker>;
  readonly workstationTopTwo: Map<string, TopTwoTracker>;
  readonly executableRecipes: Set<string>;
  replenishing: { readonly items: Set<string>; readonly liquids: Set<string> };
  power: PowerEvaluation;
  hasIgniter: boolean;
  readonly stats: { recipeEvaluations: number; itemPropagations: number };
  readonly unproven: CapabilityDiagnostic[];
}

interface ClosureWorklist {
  readonly scopeRecipeMap: ReadonlyMap<string, RecipeDef>;
  readonly scopedRepairRecipes: readonly string[];
  readonly pendingItems: Set<string>;
  readonly pendingRecipes: Set<string>;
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
    if (includeEmbedded && refs.world.embeddedCraftedLiquids.has(itemId)) {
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

const enqueueQualityDependents = (refs: ClosureRefs, quality: string): void => {
  const { index, world, state, worklist } = refs;
  enqueueScopedRecipes(worklist, index.recipesByQuality.get(quality));
  enqueueMatchingItems(refs, index.itemsByDisassemblyQuality.get(quality), true);
  enqueueMatchingItems(refs, index.itemsByUnpackQuality.get(quality), false);
  enqueueMatchingEntities(
    worklist.pendingFurniture,
    index.furnitureByTakeApartQuality.get(quality),
    (id) => world.destructibleFurniture.has(id) || state.craftableEntities.has(id),
  );
  enqueueMatchingEntities(worklist.pendingFurniture, index.furnitureByPartServiceQuality.get(quality), (id) =>
    world.destructibleFurniture.has(id),
  );
  enqueueMatchingEntities(worklist.pendingBoardings, index.boardingsByTakeApartQuality.get(quality), (id) =>
    world.placedBoardings.has(id),
  );
  worklist.pendingVehicles = true;
  worklist.powerDirty = true;
};

const enqueueSkillDependents = (refs: ClosureRefs, role: string): void => {
  const { index, world, state, worklist } = refs;
  enqueueScopedRecipes(worklist, index.recipesByRequiredSkill.get(role));
  enqueueMatchingItems(refs, index.itemsByDisassemblySkill.get(role), true);
  enqueueMatchingEntities(
    worklist.pendingFurniture,
    index.furnitureByTakeApartSkill.get(role),
    (id) => world.destructibleFurniture.has(id) || state.craftableEntities.has(id),
  );
  enqueueMatchingEntities(worklist.pendingFurniture, index.furnitureByPartServiceSkill.get(role), (id) =>
    world.destructibleFurniture.has(id),
  );
  enqueueMatchingEntities(worklist.pendingBoardings, index.boardingsByTakeApartSkill.get(role), (id) =>
    world.placedBoardings.has(id),
  );
  worklist.powerDirty = true;
};

// ---- R2.7: Per-source non-accumulating liquid ledger ----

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
      worklist.powerDirty = true;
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
  if (fill <= prev + EPSILON) {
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

// ---- R2.2: Finite copy bounds for craftable cables, filled vessels, and self-disassembly tools ----

const addBounded = (a: number, b: number, cap = MAX_FINITE_COPIES): number => {
  if (a === Number.POSITIVE_INFINITY || b === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.min(cap, a + b);
};

const workstationCoverMaxRuns = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  recipe: RecipeDef,
  durationGameSeconds: number,
): number => {
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  if (station === undefined || state.unpoweredWorkstations.has(station)) {
    return Number.POSITIVE_INFINITY;
  }
  let bestCover = 0;
  for (const furnId of index.furnitureByWorkstation.get(station) ?? []) {
    bestCover = Math.max(bestCover, state.power.maxCoverGameSecondsByFurniture.get(furnId) ?? 0);
  }
  if (bestCover === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return durationGameSeconds > EPSILON ? Math.floor((bestCover + EPSILON) / durationGameSeconds) : 0;
};

const consumableChargeRuns = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly directOnly: boolean;
  readonly cellId: string;
  readonly drain: number;
}): number => {
  const { index, world, state, directOnly, cellId, drain } = params;
  if (!state.items.has(cellId) || (state.maxConsumableFill.get(cellId) ?? 0) < drain - EPSILON) {
    return 0;
  }
  const cDef = index.registry.items.get(cellId);
  if (!cDef?.consumable) {
    return 0;
  }
  if (state.replenishing.items.has(cellId)) {
    return Number.POSITIVE_INFINITY;
  }
  const chargers = index.chargersAcceptingCell.get(cellId) ?? [];
  if (
    cDef.consumable.rechargeable &&
    chargers.some((ch) => state.power.maxCoverGameSecondsByFurniture.get(ch) === Number.POSITIVE_INFINITY)
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const baseCharge = directOnly
    ? (world.directConsumableCharge.get(cellId) ?? 0)
    : (world.finiteItemCaps.get(cellId) ?? 0) * cDef.consumable.capacity;
  let chargerAdded = 0;
  if (cDef.consumable.rechargeable) {
    for (const ch of chargers) {
      chargerAdded += chargerAddedChargeUnits(
        index.registry,
        ch,
        cellId,
        state.power.maxCoverGameSecondsByFurniture.get(ch) ?? 0,
      );
    }
  }
  return Math.floor((baseCharge + chargerAdded + EPSILON) / drain);
};

const qualityToolsMaxRuns = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly directOnly: boolean;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
}): number => {
  const { index, world, state, directOnly, quality, level, durationGameSeconds: duration } = params;
  if ((state.workstationQualities.get(quality) ?? 0) >= level) {
    return Number.POSITIVE_INFINITY;
  }
  const candidates = (index.itemsByQuality.get(quality) ?? []).filter(
    (entry) => entry.level >= level && state.items.has(entry.item),
  );
  if (candidates.some((entry) => !entry.hasConsumableSlot)) {
    return Number.POSITIVE_INFINITY;
  }
  let bestQualityRuns = 0;
  for (const entry of candidates) {
    const slot = index.registry.items.get(entry.item)?.consumableSlot;
    if (!slot || slot.drainPerGameHour * duration <= EPSILON) {
      return Number.POSITIVE_INFINITY;
    }
    const drain = slot.drainPerGameHour * duration;
    let toolRuns = 0;
    for (const cellId of slot.accepts) {
      toolRuns = addBounded(toolRuns, consumableChargeRuns({ index, world, state, directOnly, cellId, drain }));
      if (toolRuns === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
    }
    bestQualityRuns = Math.max(bestQualityRuns, toolRuns);
  }
  return bestQualityRuns;
};

const recipeAltMaxRuns = (
  state: ClosureState,
  alt: RecipeDef['components'][number][number],
  liquidSource: ReadonlyMap<string, number>,
  itemCopies: (id: string) => number,
): number => {
  if ('item' in alt) {
    if (!state.items.has(alt.item)) {
      return 0;
    }
    const avail = itemCopies(alt.item);
    return avail === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.floor(avail / alt.count);
  }
  if (!state.filledLiquids.has(alt.liquid)) {
    return 0;
  }
  const avail = state.replenishing.liquids.has(alt.liquid)
    ? Number.POSITIVE_INFINITY
    : (liquidSource.get(alt.liquid) ?? 0);
  return avail === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.floor(avail / alt.volumeMicrolitres);
};

const recipeComponentGroupMaxRuns = (params: {
  readonly state: ClosureState;
  readonly group: RecipeDef['components'][number];
  readonly liquidSource: ReadonlyMap<string, number>;
  readonly itemCopies: (id: string) => number;
}): number => {
  const { state, group, liquidSource, itemCopies } = params;
  let groupRuns = 0;
  for (const alt of group) {
    groupRuns = addBounded(groupRuns, recipeAltMaxRuns(state, alt, liquidSource, itemCopies));
  }
  return groupRuns;
};

const recipeComponentsMaxRuns = (params: {
  readonly state: ClosureState;
  readonly recipe: RecipeDef;
  readonly directOnly: boolean;
  readonly itemCopies: (id: string) => number;
}): number => {
  const { state, recipe, directOnly, itemCopies } = params;
  let maxRuns = Number.POSITIVE_INFINITY;
  const soloItemDemand = new Map<string, number>();
  for (const group of recipe.components) {
    if (group.length === 1 && 'item' in group[0]!) {
      soloItemDemand.set(group[0]!.item, (soloItemDemand.get(group[0]!.item) ?? 0) + group[0]!.count);
    }
  }
  for (const [id, totalNeed] of soloItemDemand) {
    const avail = itemCopies(id);
    if (avail !== Number.POSITIVE_INFINITY) {
      maxRuns = Math.min(maxRuns, Math.floor(avail / totalNeed));
    }
  }
  const liquidSource = directOnly ? state.directLiquidVolumeMicrolitres : state.liquidVolumeMicrolitres;
  for (const group of recipe.components) {
    if (group.length === 1 && 'item' in group[0]!) {
      continue;
    }
    maxRuns = Math.min(maxRuns, recipeComponentGroupMaxRuns({ state, group, liquidSource, itemCopies }));
  }
  return maxRuns;
};

const computeRecipeMaxRuns = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly recipe: RecipeDef;
  readonly directOnly: boolean;
  readonly itemCopies: (id: string) => number;
}): number => {
  const { index, world, state, recipe, directOnly, itemCopies } = params;
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  const durationGameSeconds = recipeWorkDurationSeconds(
    index.registry,
    recipe,
    state.skills,
    station === undefined ? 0 : (state.workstationBonuses.get(station) ?? 0),
  );
  let maxRuns = workstationCoverMaxRuns(index, state, recipe, durationGameSeconds);
  for (const [quality, level] of Object.entries(recipe.qualities)) {
    maxRuns = Math.min(
      maxRuns,
      qualityToolsMaxRuns({ index, world, state, directOnly, quality, level, durationGameSeconds }),
    );
  }
  maxRuns = Math.min(maxRuns, recipeComponentsMaxRuns({ state, recipe, directOnly, itemCopies }));
  return Math.max(0, maxRuns);
};

const maxYieldForItem = (
  rows: readonly { readonly item: string; readonly count: number }[],
  itemId: string,
): number => {
  let best = 0;
  for (const row of rows) {
    if (row.item === itemId && row.count > best) {
      best = row.count;
    }
  }
  return best;
};

const furniturePieceDerivedCopies = (def: FurnitureDef, itemId: string, canTakeApart: boolean): number => {
  let perPiece = 0;
  if (!isNonBodyDoor(def) && def.ruin) {
    perPiece = Math.max(perPiece, maxYieldForItem(def.ruin.debris, itemId));
  }
  if (def.window?.shards.item === itemId) {
    perPiece = Math.max(perPiece, def.window.shards.count);
  }
  if (canTakeApart && def.takeApart?.yield) {
    perPiece = Math.max(perPiece, maxYieldForItem(def.takeApart.yield.yields, itemId));
  }
  return perPiece;
};

const furnitureHousingSlotMatches = (index: StaticReachabilityIndex, furnId: string, itemId: string): number => {
  let matches = 0;
  for (const slot of index.partBlueprintByFurniture.get(furnId)?.slots ?? []) {
    if (slot.initial?.item === itemId || slot.failed?.item === itemId) {
      matches += 1;
    }
  }
  return matches;
};

const collectFurnitureYieldItems = (index: StaticReachabilityIndex, furnId: string, def: FurnitureDef): Set<string> => {
  const items = new Set<string>();
  if (!isNonBodyDoor(def) && def.ruin) {
    for (const row of def.ruin.debris) {
      items.add(row.item);
    }
  }
  if (def.window?.shards) {
    items.add(def.window.shards.item);
  }
  for (const row of def.takeApart?.yield?.yields ?? []) {
    items.add(row.item);
  }
  for (const slot of index.partBlueprintByFurniture.get(furnId)?.slots ?? []) {
    if (slot.initial?.item !== undefined) {
      items.add(slot.initial.item);
    }
    if (slot.failed?.item !== undefined) {
      items.add(slot.failed.item);
    }
  }
  return items;
};

const indexBoardingYieldCounts = (registry: Registry, counts: ReadonlyMap<string, number>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [bId, count] of counts) {
    if (count <= 0) {
      continue;
    }
    for (const y of registry.boardings.get(bId)?.takeApart?.yields ?? []) {
      out.set(y.item, addBounded(out.get(y.item) ?? 0, y.count * count));
    }
  }
  return out;
};

const indexVehicleRemovableCounts = (registry: Registry, world: WorldSources): Map<string, number> => {
  const out = new Map<string, number>();
  for (const veh of world.vehicles) {
    for (const fit of vehicleFittingPlan(registry, veh.blueprint, veh.removed)) {
      if (fit.removable) {
        out.set(fit.part, addBounded(out.get(fit.part) ?? 0, veh.count));
      }
    }
  }
  return out;
};

const indexFurnitureByYieldItem = (index: StaticReachabilityIndex, world: WorldSources): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  for (const furnId of world.destructibleFurniture) {
    const def = index.registry.furniture.get(furnId);
    if (!def) {
      continue;
    }
    for (const itemId of collectFurnitureYieldItems(index, furnId, def)) {
      let list = out.get(itemId);
      if (!list) {
        list = [];
        out.set(itemId, list);
      }
      if (list.at(-1) !== furnId) {
        list.push(furnId);
      }
    }
  }
  return out;
};

const buildWorldDerivedCopyIndex = (index: StaticReachabilityIndex, world: WorldSources): WorldDerivedCopyIndex => ({
  vehicleRemovableCounts: indexVehicleRemovableCounts(index.registry, world),
  boardingYieldCounts: indexBoardingYieldCounts(index.registry, world.placedBoardingCounts),
  directBoardingYieldCounts: indexBoardingYieldCounts(index.registry, world.directPlacedBoardingCounts),
  furnitureByYieldItem: indexFurnitureByYieldItem(index, world),
});

const furnitureDerivedCopies = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly directOnly: boolean;
}): number => {
  const { index, world, state, itemId, directOnly } = params;
  const sources = state.worldDerivedCopies.furnitureByYieldItem.get(itemId);
  if (!sources || sources.length === 0) {
    return 0;
  }
  let total = 0;
  const furnCounts = directOnly ? world.directPlacedFurnitureCounts : world.placedFurnitureCounts;
  const remCounts = directOnly ? world.directRemovableFurnitureCounts : world.removableFurnitureCounts;
  for (const furnId of sources) {
    const count = furnCounts.get(furnId) ?? 0;
    if (count <= 0) {
      continue;
    }
    const def = index.registry.furniture.get(furnId);
    if (!def) {
      continue;
    }
    const canTakeApart = (remCounts.get(furnId) ?? 0) > 0 || state.unlockedConditionalFurniture.has(furnId);
    const perPiece =
      furniturePieceDerivedCopies(def, itemId, canTakeApart) + furnitureHousingSlotMatches(index, furnId, itemId);
    total = addBounded(total, perPiece * count);
  }
  return total;
};

const derivedCopiesFromWorld = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly directOnly: boolean;
}): number => {
  const { state, itemId, directOnly } = params;
  let total = furnitureDerivedCopies(params);
  const boardingMap = directOnly
    ? state.worldDerivedCopies.directBoardingYieldCounts
    : state.worldDerivedCopies.boardingYieldCounts;
  total = addBounded(total, boardingMap.get(itemId) ?? 0);
  total = addBounded(total, state.worldDerivedCopies.vehicleRemovableCounts.get(itemId) ?? 0);
  return total;
};

const isItemDeriverAccessible = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  deriver: { readonly kind: string; readonly source: string },
  targetId: string,
): boolean => {
  if (deriver.source === targetId || !state.items.has(deriver.source)) {
    return false;
  }
  const def = index.registry.items.get(deriver.source);
  if (!def) {
    return false;
  }
  if (deriver.kind === 'unpack') {
    return recoveryQualitiesMet(state, def.unpack?.qualities, { item: deriver.source });
  }
  if (deriver.kind === 'disassembly') {
    return recoveryQualitiesMet(state, def.disassembly?.qualities, { item: deriver.source });
  }
  return true;
};

const craftedItemCopies = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly directOnly: boolean;
  readonly evalTotal: (id: string) => number;
}): number => {
  const { index, world, state, itemId, directOnly, evalTotal } = params;
  let fromCraft = 0;
  for (const rId of index.recipesByResultItem.get(itemId) ?? []) {
    if (!state.executableRecipes.has(rId)) {
      continue;
    }
    const recipe = index.registry.recipes.get(rId);
    if (!(recipe && 'item' in recipe.result)) {
      continue;
    }
    const runs = computeRecipeMaxRuns({ index, world, state, recipe, directOnly, itemCopies: evalTotal });
    fromCraft = addBounded(
      fromCraft,
      runs === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : runs * recipe.result.count,
    );
  }
  return fromCraft;
};

/**
 * Sound finite upper bound on total copies of `itemId` (world + non-craft derivations + finite executable recipes).
 * Returns `Infinity` ONLY when `itemId` is genuinely replenishing (`state.replenishing.items`).
 */
const computeTotalItemCopies = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly directOnly: boolean;
  readonly sharedMemo?: Map<string, number> | undefined;
}): { readonly total: number; readonly fromCraft: number } => {
  const { index, world, state, itemId, directOnly, sharedMemo } = params;
  if (state.replenishing.items.has(itemId)) {
    return { total: Number.POSITIVE_INFINITY, fromCraft: Number.POSITIVE_INFINITY };
  }
  const memo = sharedMemo ?? new Map<string, number>();
  const visiting = new Set<string>();
  const worldCapMap = directOnly ? world.directFiniteItemCaps : world.finiteItemCaps;

  const evalDerivedFromItems = (id: string): number => {
    let derived = 0;
    for (const deriver of index.itemDeriversByOutput.get(id) ?? []) {
      if (!isItemDeriverAccessible(index, state, deriver, id)) {
        continue;
      }
      const srcAvail = evalTotal(deriver.source);
      derived = addBounded(
        derived,
        srcAvail === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : srcAvail * deriver.count,
      );
    }
    return derived;
  };

  const evalTotal = (id: string): number => {
    if (state.replenishing.items.has(id)) {
      return Number.POSITIVE_INFINITY;
    }
    const cached = memo.get(id);
    if (cached !== undefined) {
      return cached;
    }
    if (visiting.has(id)) {
      return worldCapMap.get(id) ?? 0;
    }
    visiting.add(id);
    let total = addBounded(
      worldCapMap.get(id) ?? 0,
      derivedCopiesFromWorld({ index, world, state, itemId: id, directOnly }),
    );
    total = addBounded(total, evalDerivedFromItems(id));
    total = addBounded(total, craftedItemCopies({ index, world, state, itemId: id, directOnly, evalTotal }));
    visiting.delete(id);
    memo.set(id, total);
    return total;
  };

  visiting.add(itemId);
  const fromCraft = craftedItemCopies({ index, world, state, itemId, directOnly, evalTotal });
  visiting.delete(itemId);
  const worldAndDerived = addBounded(
    worldCapMap.get(itemId) ?? 0,
    derivedCopiesFromWorld({ index, world, state, itemId, directOnly }),
  );
  return { total: addBounded(worldAndDerived, fromCraft), fromCraft };
};

const hasMultipleItemCopies = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly sharedMemo?: Map<string, number> | undefined;
}): boolean => {
  const { index, world, state, itemId, sharedMemo } = params;
  if ((world.finiteItemCaps.get(itemId) ?? 0) >= 2 || state.replenishing.items.has(itemId)) {
    return true;
  }
  if (!state.craftableItems.has(itemId)) {
    return false;
  }
  return computeTotalItemCopies({ index, world, state, itemId, directOnly: false, sharedMemo }).total >= 2;
};

const applyCraftOrRecoveryFills = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly fromCraft: boolean;
}): void => {
  const { index, world, state, worklist, itemId, def, fromCraft } = params;
  const { vessel } = def;
  if (vessel?.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > 0) {
    const copies = fromCraft
      ? Math.max(1, computeTotalItemCopies({ index, world, state, itemId, directOnly: false }).fromCraft)
      : 1;
    const vol =
      copies === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_LIQUID_MICROLITRES, copies * vessel.initialContents.volumeMicrolitres);
    setLiquidContribution({
      index,
      state,
      worklist,
      liquid: vessel.initialContents.liquid,
      sourceKey: fromCraft ? `craftedVessel:${itemId}` : `recoveredVessel:${itemId}`,
      volumeMicrolitres: vol,
    });
  }
  if (def.consumable) {
    raiseConsumableFill({ index, state, worklist, itemId, fill: def.consumable.capacity, isBase: true });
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
  if (def.vessel !== undefined && world.embeddedCraftedLiquids.size > 0) {
    for (const embeddedItem of world.embeddedCraftedLiquids.keys()) {
      if (state.items.has(embeddedItem)) {
        worklist.pendingEmbeddedLiquidItems.add(embeddedItem);
      }
    }
  }
};

const recordBookRecipes = (state: ClosureState, worklist: ClosureWorklist, recipes: readonly string[]): void => {
  for (const recipeId of recipes) {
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
  if (def.cable !== undefined || index.furnitureAcceptingPart.has(itemId) || def.consumable?.rechargeable) {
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
    recordBookRecipes(state, worklist, def.book.recipes);
  }
  const qualityEntries = Object.entries(def.tool?.qualities ?? {});
  if (qualityEntries.length > 0) {
    const multipleCopies = hasMultipleItemCopies({ index, world, state, itemId });
    for (const [quality, level] of qualityEntries) {
      if (recordTopTwo(state.handheldTopTwo, quality, { owner: itemId, level, multipleCopies })) {
        enqueueQualityDependents(refs, quality);
      }
    }
  }
};

const markItemCraftable = (refs: ClosureRefs, itemId: string, def: ItemDef | undefined): boolean => {
  const { index, world, state, worklist } = refs;
  if (state.craftableItems.has(itemId)) {
    return false;
  }
  state.craftableItems.add(itemId);
  if (isCapSensitiveItem(def)) {
    state.capSensitiveCraftables.add(itemId);
    worklist.craftedCapsDirty = true;
  }
  if (def?.cable !== undefined) {
    worklist.powerDirty = true;
  }
  const qualityEntries = Object.entries(def?.tool?.qualities ?? {});
  if (qualityEntries.length > 0) {
    const multipleCopies = hasMultipleItemCopies({ index, world, state, itemId });
    for (const [quality, level] of qualityEntries) {
      if (recordTopTwo(state.handheldTopTwo, quality, { owner: itemId, level, multipleCopies })) {
        enqueueQualityDependents(refs, quality);
      }
    }
  }
  return true;
};

const handleExistingItem = (params: {
  readonly refs: ClosureRefs;
  readonly itemId: string;
  readonly def: ItemDef | undefined;
  readonly fromCraftOrRecovery: boolean;
  readonly fromCraft: boolean;
  readonly becameCraftable: boolean;
}): boolean => {
  const { refs, itemId, def, fromCraftOrRecovery, fromCraft, becameCraftable } = params;
  const { index, world, state, worklist } = refs;
  if (fromCraftOrRecovery && !state.freshlyProducedItems.has(itemId)) {
    state.freshlyProducedItems.add(itemId);
    worklist.pendingItems.add(itemId);
    if (def) {
      applyCraftOrRecoveryFills({ index, world, state, worklist, itemId, def, fromCraft });
    }
    return true;
  }
  if (becameCraftable && def?.vessel?.initialContents.kind === 'filled') {
    applyCraftOrRecoveryFills({ index, world, state, worklist, itemId, def, fromCraft: true });
  }
  return becameCraftable;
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
  readonly housingOwner?: string | undefined;
}): boolean => {
  const { index, world, state, worklist, itemId, allowBooks, fromCraftOrRecovery, fromCraft, housingOwner } = params;
  const refs: ClosureRefs = { index, world, state, worklist };
  const def = index.registry.items.get(itemId);
  const sourceWidened = noteItemHousingSource(state, itemId, housingOwner);
  if (sourceWidened && index.furnitureAcceptingPart.has(itemId)) {
    worklist.powerDirty = true;
  }
  const becameCraftable = fromCraft === true && markItemCraftable(refs, itemId, def);
  if (state.items.has(itemId)) {
    const updated = handleExistingItem({
      refs,
      itemId,
      def,
      fromCraftOrRecovery: fromCraftOrRecovery === true,
      fromCraft: fromCraft === true,
      becameCraftable,
    });
    return sourceWidened || updated;
  }

  state.items.add(itemId);
  worklist.pendingItems.add(itemId);
  worklist.skillsDirty = true;
  if (state.capSensitiveCraftables.size > 0) {
    worklist.craftedCapsDirty = true;
  }
  if (world.embeddedCraftedLiquids.has(itemId)) {
    worklist.pendingEmbeddedLiquidItems.add(itemId);
  }
  enqueueScopedRecipes(worklist, index.recipesByInputItem.get(itemId));
  enqueueScopedRecipes(worklist, index.recipesByRepairTargetItem.get(itemId));

  if (fromCraftOrRecovery) {
    state.freshlyProducedItems.add(itemId);
  }
  if (!def) {
    return true;
  }
  if (fromCraftOrRecovery) {
    applyCraftOrRecoveryFills({ index, world, state, worklist, itemId, def, fromCraft: Boolean(fromCraft) });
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

/**
 * Rebuilds active workstations registering every furniture type at most ONCE by `furnitureId`
 * (no synthetic duplicate owner) with true copy multiplicity (`placedFurnitureCounts >= 2 || craftable`).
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
  const register = (furnitureId: string, multipleCopies: boolean) => {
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
    addWorkstationToState(state, furnitureId, def, multipleCopies);
  };

  for (const furnitureId of world.placedFurniture) {
    const count =
      (world.placedFurnitureCounts.get(furnitureId) ?? 1) + (state.craftableEntities.has(furnitureId) ? 1 : 0);
    register(furnitureId, count >= 2);
  }
  for (const furnitureId of state.craftableEntities) {
    register(furnitureId, true);
  }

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

const canExecuteRecipe = (params: {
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

const bestEmbeddedEntryLiquids = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly entry: { readonly liquid: string; readonly volumeMicrolitres: number; readonly burnShare: number };
  readonly ops: readonly ('disassembly' | 'salvage')[];
  readonly toolLevel: (quality: string) => number;
}): Map<string, number> => {
  const { index, state, itemId, def, entry, ops, toolLevel } = params;
  const burnTime = def.light?.burnTimeGameHours;
  const syntheticItem = {
    uid: 0,
    type: itemId,
    count: 1,
    condition: 1,
    craftedLiquids: [{ liquid: entry.liquid, volumeMicrolitres: entry.volumeMicrolitres }],
    ...(burnTime === undefined || entry.burnShare >= 1
      ? {}
      : { burnRemainingGameSeconds: burnTime * 3600 * entry.burnShare }),
  };
  const bestByLiquid = new Map<string, number>();
  for (const op of ops) {
    const skillLevel = embeddedRecoverySkillLevel(index, state, def, op);
    for (const out of disassemblyLiquidOutputs(index.registry, syntheticItem, skillLevel, {
      toolLevel,
      operation: op,
    })) {
      if (out.volumeMicrolitres > 0 && hasFillableVesselForLiquid(index, state.items, out.liquid)) {
        bestByLiquid.set(out.liquid, Math.max(bestByLiquid.get(out.liquid) ?? 0, out.volumeMicrolitres));
      }
    }
  }
  return bestByLiquid;
};

/**
 * R2.7: Computes the best realizable liquid volume per embedded donor entry across mutually exclusive
 * eligible operations (`disassembly` vs `salvage`), updating the per-source ledger without accumulating.
 */
const propagateEmbeddedLiquidRecovery = (ctx: DerivationCtx, itemId: string): boolean => {
  const { index, world, state, worklist, tools, preserveSoleItems } = ctx;
  const entries = world.embeddedCraftedLiquids.get(itemId);
  const def = index.registry.items.get(itemId);
  if (!(entries && entries.length > 0 && state.items.has(itemId) && def)) {
    return false;
  }
  const multiple = hasMultipleItemCopies({ index, world, state, itemId });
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

  let changed = false;
  for (let entryIdx = 0; entryIdx < entries.length; entryIdx += 1) {
    const entry = entries[entryIdx]!;
    const bestByLiquid = bestEmbeddedEntryLiquids({ index, state, itemId, def, entry, ops, toolLevel });
    const sourceKey = `embedded:${itemId}:${entryIdx}`;
    for (const [liquid, vol] of bestByLiquid) {
      if (
        setLiquidContribution({
          index,
          state,
          worklist,
          liquid,
          sourceKey,
          volumeMicrolitres: vol,
          exclusiveChoices: entry.exclusiveChoices,
        })
      ) {
        changed = true;
      }
    }
  }
  return changed;
};

const propagateItemDisassembly = (
  ctx: DerivationCtx,
  itemId: string,
  def: ItemDef,
  add: (id: string | undefined) => void,
): void => {
  const { index, world, state, tools } = ctx;
  const { disassembly } = def;
  if (!disassembly) {
    return;
  }
  const multiple = hasMultipleItemCopies({ index, world, state, itemId });
  const exclude = multiple ? undefined : { item: itemId };
  if (tools && !recoveryQualitiesMet(state, disassembly.qualities, exclude)) {
    return;
  }
  const skillLevel = claimed(index.registry.skills, disassembly.skill)
    ? (state.skills.get(disassembly.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const toolLevel = tools
    ? (quality: string) => handheldLevelForModifier(state, quality, multiple ? undefined : itemId)
    : () => MAX_TOOL_QUALITY_LEVEL;
  for (const output of disassemblyOutputs(def, skillLevel, toolLevel, 'disassembly')) {
    add(output.item);
  }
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

const propagateSingleItemDerivation = (
  ctx: DerivationCtx,
  itemId: string,
  add: (id: string | undefined) => void,
): void => {
  const { index, world, state, tools, preserveSoleItems } = ctx;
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
  if (def.unpack && (!tools || recoveryQualitiesMet(state, def.unpack.qualities, { item: itemId }))) {
    add(def.unpack.item);
  }
  if (!(preserveSoleItems?.has(itemId) === true && !hasMultipleItemCopies({ index, world, state, itemId }))) {
    for (const output of def.salvage ?? []) {
      add(output.item);
    }
    propagateItemDisassembly(ctx, itemId, def, add);
  }
  propagateSpentCaseForItem(index, state, itemId, add);
};

const propagateFurnitureParts = (
  ctx: DerivationCtx,
  furnitureId: string,
  add: (id: string | undefined, housingOwner?: string) => void,
): void => {
  const { index, world, state, tools } = ctx;
  if (!world.destructibleFurniture.has(furnitureId)) {
    return;
  }
  const blueprint = index.partBlueprintByFurniture.get(furnitureId);
  const among = blueprint?.failure?.among ?? [];
  const housingOwner = (world.placedFurnitureCounts.get(furnitureId) ?? 0) >= 2 ? undefined : furnitureId;
  for (const slot of blueprint?.slots ?? []) {
    if (
      !tools ||
      (recoveryQualitiesMet(state, slot.service.qualities) &&
        skillsReady(index.registry, slot.service.skills, state.skills))
    ) {
      if (!(among.length === 1 && among[0] === slot.id)) {
        add(slot.initial?.item, housingOwner);
      }
      add(slot.failed?.item, housingOwner);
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
  const { index, world, state, tools } = ctx;
  if (!isFurnitureRemovableInState(world, state, furnitureId)) {
    return;
  }
  const copies =
    (world.placedFurnitureCounts.get(furnitureId) ?? 0) + (state.craftableEntities.has(furnitureId) ? 1 : 0);
  const exclude = copies >= 2 ? undefined : { furniture: furnitureId };
  if (tools && !recoveryQualitiesMet(state, yieldWork.qualities, exclude)) {
    return;
  }
  const skillLevel = claimed(index.registry.skills, yieldWork.skill)
    ? (state.skills.get(yieldWork.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const toolLevels = collectYieldToolLevels(state, yieldWork.yields, tools);
  for (const output of pieceDisassemblyOutputs(yieldWork, skillLevel, toolLevels)) {
    add(output.item);
  }
};

/** R2.8: Essential shelter pieces in structural-floor mode stay standing providers and never yield destructive outputs. */
const propagateSingleFurnitureDerivation = (
  ctx: DerivationCtx,
  furnitureId: string,
  add: (id: string | undefined, housingOwner?: string) => void,
): void => {
  if (!(ctx.world.destructibleFurniture.has(furnitureId) || ctx.state.craftableEntities.has(furnitureId))) {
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
  const { index, state, tools } = ctx;
  const { registry } = index;
  const work = registry.boardings.get(boardingId)?.takeApart;
  if (!work || (tools && !recoveryQualitiesMet(state, work.qualities))) {
    return;
  }
  const skillLevel = claimed(registry.skills, work.skill)
    ? (state.skills.get(work.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const toolLevels = collectYieldToolLevels(state, work.yields, tools);
  for (const output of pieceDisassemblyOutputs(work, skillLevel, toolLevels)) {
    add(output.item);
  }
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

const propagateSingleVehiclePeeling = (
  ctx: DerivationCtx,
  vehicle: WorldSources['vehicles'][number],
  add: (id: string | undefined) => void,
): void => {
  const { index, state, tools } = ctx;
  const plan = vehicleFittingPlan(index.registry, vehicle.blueprint, vehicle.removed);
  const peeled = new Set<string>();
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const fitting of plan) {
      if (peeled.has(fitting.id) || !fitting.removable) {
        continue;
      }
      if (plan.some((other) => !peeled.has(other.id) && other.supportedBy.includes(fitting.id))) {
        continue;
      }
      if (
        tools &&
        fitting.qualities.length > 0 &&
        !recoveryQualitiesMet(state, Object.fromEntries(fitting.qualities))
      ) {
        continue;
      }
      peeled.add(fitting.id);
      add(fitting.part);
      progressed = true;
    }
  }
};

const refreshConditionalFurnitureRemovals = (ctx: DerivationCtx): boolean => {
  const { index, world, state, worklist, tools } = ctx;
  let changed = false;
  for (const [idx, cond] of world.conditionallyRemovableFurniture.entries()) {
    if (worklist.unlockedConditionalIndices.has(idx) || !world.destructibleFurniture.has(cond.furniture)) {
      continue;
    }
    const unblocked =
      !tools ||
      cond.blockers.every((blockerId) => {
        const work = index.registry.furniture.get(blockerId)?.takeApart?.yield;
        return work !== undefined && recoveryQualitiesMet(state, work.qualities);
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
  const add = (id: string | undefined, housingOwner?: string) => {
    if (
      id !== undefined &&
      addItemToState({ index, world, state, worklist, itemId: id, allowBooks, fromCraftOrRecovery: true, housingOwner })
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
      for (const vehicle of world.vehicles) {
        propagateSingleVehiclePeeling(ctx, vehicle, add);
      }
    }
    changed = refreshConditionalFurnitureRemovals(ctx) || changed;
  }
  return changed;
};

// ---- Indexed incremental replenishing pool (R2.2: gated on operating resource replenishment) ----

const propagateReplenishingDisassembly = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly add: (id: string | undefined) => void;
}): void => {
  const { index, world, state, itemId, def, add } = params;
  const multiple = hasMultipleItemCopies({ index, world, state, itemId });
  const exclude = multiple ? undefined : { item: itemId };
  if (!(def.disassembly && recoveryQualitiesMet(state, def.disassembly.qualities, exclude))) {
    return;
  }
  const skillLevel = claimed(index.registry.skills, def.disassembly.skill)
    ? (state.skills.get(def.disassembly.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const toolLevel = (quality: string) => handheldLevelForModifier(state, quality, multiple ? undefined : itemId);
  for (const output of disassemblyOutputs(def, skillLevel, toolLevel, 'disassembly')) {
    add(output.item);
  }
};

const propagateReplenishingItem = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly add: (id: string | undefined) => void;
}): void => {
  const { index, world, state, itemId, add } = params;
  const def = index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  add(def.serving?.empty);
  for (const fitted of index.defaultFittedByItem.get(itemId) ?? []) {
    add(fitted.item);
  }
  add(def.consumableSlot?.comesWith);
  if (def.unpack && recoveryQualitiesMet(state, def.unpack.qualities, { item: itemId })) {
    add(def.unpack.item);
  }
  for (const output of def.salvage ?? []) {
    add(output.item);
  }
  propagateReplenishingDisassembly({ index, world, state, itemId, def, add });
  if (def.ammo !== undefined) {
    const { calibre } = def.ammo;
    if ((index.firearmsByCalibre.get(calibre) ?? []).some((gun) => state.items.has(gun))) {
      add(spentCaseId(calibre));
    }
  }
};

const drainPendingReplenishingRecipes = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly pendingRecipes: Set<string>;
  readonly doneRecipes: Set<string>;
  readonly scopeRecipeMap: ReadonlyMap<string, RecipeDef>;
  readonly items: ReadonlySet<string>;
  readonly liquids: ReadonlySet<string>;
  readonly addItem: (id: string | undefined) => void;
}): void => {
  const { index, state, pendingRecipes, doneRecipes, scopeRecipeMap, items, liquids, addItem } = params;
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
    if (
      inputsReady(recipe, items, liquids) &&
      recipeOperatingResourcesReplenish({
        index,
        recipe,
        items: state.items,
        skills: state.skills,
        unpoweredWorkstations: state.unpoweredWorkstations,
        workstationBonuses: state.workstationBonuses,
        maxConsumableFill: state.maxConsumableFill,
        replenishingItems: items,
        power: state.power,
      })
    ) {
      doneRecipes.add(rId);
      addItem(recipe.result.item);
    }
  }
};

/**
 * Indexed incremental replenishment closure: starts from `world.replenishingItems` and propagates ONLY through
 * executable recipes whose components AND operating resources (power/consumables/heat) replenish indefinitely.
 */
const computeReplenishingPool = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  scopeRecipeMap: ReadonlyMap<string, RecipeDef>,
): { readonly items: Set<string>; readonly liquids: Set<string> } => {
  const items = new Set<string>();
  const liquids = new Set<string>();
  const itemQueue: string[] = [];
  const pendingRecipes = new Set<string>();
  const doneRecipes = new Set<string>();

  const enqueueExecutable = (recipeIds: readonly string[] | undefined) => {
    for (const rId of recipeIds ?? []) {
      if (state.executableRecipes.has(rId) && !doneRecipes.has(rId)) {
        pendingRecipes.add(rId);
      }
    }
  };

  const addLiquid = (liquid: string) => {
    if (liquids.has(liquid)) {
      return;
    }
    liquids.add(liquid);
    enqueueExecutable(index.recipesByInputLiquid.get(liquid));
  };

  const addItem = (id: string | undefined) => {
    if (id === undefined || !state.items.has(id) || items.has(id)) {
      return;
    }
    items.add(id);
    itemQueue.push(id);
    const liquid = index.initialLiquidByVessel.get(id);
    if (liquid !== undefined) {
      addLiquid(liquid);
    }
    enqueueExecutable(index.recipesByInputItem.get(id));
    for (const devId of index.devicesAcceptingConsumable.get(id) ?? []) {
      const dev = index.registry.items.get(devId);
      for (const quality of Object.keys(dev?.tool?.qualities ?? {})) {
        enqueueExecutable(index.recipesByQuality.get(quality));
      }
    }
  };

  for (const id of world.replenishingItems) {
    addItem(id);
  }
  enqueueExecutable(index.recipesNoInputs);

  while (itemQueue.length > 0 || pendingRecipes.size > 0) {
    while (itemQueue.length > 0) {
      propagateReplenishingItem({ index, world, state, itemId: itemQueue.pop()!, add: addItem });
    }
    if (pendingRecipes.size > 0) {
      drainPendingReplenishingRecipes({
        index,
        state,
        pendingRecipes,
        doneRecipes,
        scopeRecipeMap,
        items,
        liquids,
        addItem,
      });
    }
  }
  return { items, liquids };
};

const refreshCraftedVesselCap = (
  refs: ClosureRefs,
  itemId: string,
  def: ItemDef,
  sharedMemo: Map<string, number>,
): boolean => {
  const { index, world, state, worklist } = refs;
  const { vessel } = def;
  if (!(vessel?.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > 0)) {
    return false;
  }
  const { fromCraft } = computeTotalItemCopies({ index, world, state, itemId, directOnly: false, sharedMemo });
  const copies = Math.max(1, fromCraft);
  const vol =
    copies === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Math.min(MAX_LIQUID_MICROLITRES, copies * vessel.initialContents.volumeMicrolitres);
  return setLiquidContribution({
    index,
    state,
    worklist,
    liquid: vessel.initialContents.liquid,
    sourceKey: `craftedVessel:${itemId}`,
    volumeMicrolitres: vol,
  });
};

const refreshCraftedToolQualities = (
  refs: ClosureRefs,
  itemId: string,
  def: ItemDef,
  sharedMemo: Map<string, number>,
): boolean => {
  const { index, world, state } = refs;
  const qualityEntries = Object.entries(def.tool?.qualities ?? {});
  if (qualityEntries.length === 0 || !hasMultipleItemCopies({ index, world, state, itemId, sharedMemo })) {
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

const refreshCraftedCaps = (refs: ClosureRefs): boolean => {
  const { index, world, state, worklist } = refs;
  if (state.capSensitiveCraftables.size === 0) {
    return false;
  }
  state.replenishing = computeReplenishingPool(index, world, state, worklist.scopeRecipeMap);
  const sharedMemo = new Map<string, number>();
  let changed = false;
  for (const itemId of state.capSensitiveCraftables) {
    const def = index.registry.items.get(itemId);
    if (!def) {
      continue;
    }
    changed = refreshCraftedVesselCap(refs, itemId, def, sharedMemo) || changed;
    changed = refreshCraftedToolQualities(refs, itemId, def, sharedMemo) || changed;
  }
  return changed;
};

// ---- Power & charger integration ----

const computeCableCount = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  directOnly: boolean,
): number => {
  const sharedMemo = new Map<string, number>();
  let total = 0;
  for (const cableId of index.cableItems) {
    if (!state.items.has(cableId)) {
      continue;
    }
    if (state.replenishing.items.has(cableId)) {
      return Number.POSITIVE_INFINITY;
    }
    const baseCap = (directOnly ? world.directFiniteItemCaps.get(cableId) : world.finiteItemCaps.get(cableId)) ?? 0;
    const craftExtra = state.craftableItems.has(cableId)
      ? computeTotalItemCopies({ index, world, state, itemId: cableId, directOnly, sharedMemo }).fromCraft
      : 0;
    const combined = addBounded(baseCap, craftExtra);
    if (combined === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total = addBounded(total, combined);
  }
  return total;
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

const stepClosurePower = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  worklist: ClosureWorklist,
): boolean => {
  state.replenishing = computeReplenishingPool(index, world, state, worklist.scopeRecipeMap);
  const prevCover = state.power.maxCoverGameSecondsByFurniture;
  const nextPower = evaluatePowerState({
    registry: index.registry,
    index,
    powerWorld: world.powerWorld,
    craftableEntities: state.craftableEntities,
    reachableItems: state.items,
    soleHousingSource: state.soleHousingSource,
    filledLiquids: state.filledLiquids,
    liquidVolumeMicrolitres: state.liquidVolumeMicrolitres,
    directLiquidVolumeMicrolitres: state.directLiquidVolumeMicrolitres,
    exclusiveEmbeddedLiquids: [...state.exclusiveEmbeddedLiquids.values()],
    lootRollBudgets: world.lootRollBudgets,
    placementChoiceGroups: world.placementChoiceGroups,
    skills: state.skills,
    canMeetQualities: (qualities) => recoveryQualitiesMet(state, qualities),
    cableCount: computeCableCount(index, world, state, false),
    directCableCount: computeCableCount(index, world, state, true),
  });
  let changed =
    nextPower.operationalMachines.size !== state.power.operationalMachines.size ||
    nextPower.operationalChargers.size !== state.power.operationalChargers.size;
  for (const [furnId, cover] of nextPower.maxCoverGameSecondsByFurniture) {
    if (cover > (prevCover.get(furnId) ?? 0) + EPSILON) {
      changed = true;
      worklist.skillsDirty = true;
      worklist.craftedCapsDirty = true;
      const stationId = index.registry.furniture.get(furnId)?.workstation?.id;
      if (stationId !== undefined) {
        enqueueScopedRecipes(worklist, index.recipesByWorkstation.get(stationId));
      }
    }
  }
  state.power = nextPower;
  rebuildWorkstations(index, world, state, worklist);
  worklist.workstationsDirty = false;
  if (rechargeReachableBatteries(index, state, worklist)) {
    changed = true;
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

const evaluatePendingRecipe = (refs: ClosureRefs, recipeId: string, tools: boolean, allowBooks: boolean): boolean => {
  const { index, world, state, worklist } = refs;
  const recipe = worklist.scopeRecipeMap.get(recipeId);
  if (!recipe) {
    return false;
  }
  state.stats.recipeEvaluations += 1;
  if (!canExecuteRecipe({ index, world, recipe, state, tools })) {
    return false;
  }
  if (!state.executableRecipes.has(recipeId)) {
    state.executableRecipes.add(recipeId);
    worklist.skillsDirty = true;
    if (state.capSensitiveCraftables.size > 0) {
      worklist.craftedCapsDirty = true;
    }
  }
  if (isRepairRecipe(recipe) || worklist.executedCraftRecipes.has(recipeId)) {
    return false;
  }
  worklist.executedCraftRecipes.add(recipeId);
  return applyExecutedRecipeOutput(refs, recipe, allowBooks);
};

const drainRecipeWorklist = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly tools: boolean;
  readonly allowBooks: boolean;
}): boolean => {
  const { index, world, state, worklist, tools, allowBooks } = params;
  const refs: ClosureRefs = { index, world, state, worklist };
  let changed = false;
  while (worklist.pendingRecipes.size > 0) {
    const batch = [...worklist.pendingRecipes];
    worklist.pendingRecipes.clear();
    for (const recipeId of batch) {
      changed = evaluatePendingRecipe(refs, recipeId, tools, allowBooks) || changed;
    }
  }
  return changed;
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
    addItemToState({ index, world, state, worklist, itemId: item, allowBooks });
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
  const state: ClosureState = {
    worldDerivedCopies: buildWorldDerivedCopyIndex(index, world),
    items: new Set(),
    freshlyProducedItems: new Set(),
    soleHousingSource: new Map(),
    filledLiquids: new Set(world.filledLiquids),
    liquidContributions: initLiquidContributionMap(world.liquidVolumeMicrolitres, 'world:base'),
    liquidVolumeMicrolitres: new Map(world.liquidVolumeMicrolitres),
    directLiquidContributions: initLiquidContributionMap(world.directLiquidVolumeMicrolitres, 'world:direct'),
    directLiquidVolumeMicrolitres: new Map(world.directLiquidVolumeMicrolitres),
    exclusiveEmbeddedLiquids: new Map(),
    baseMaxConsumableFill: new Map(world.maxConsumableFill),
    maxConsumableFill: new Map(world.maxConsumableFill),
    cartridges: new Set(world.startCartridges),
    craftableEntities: new Set(),
    craftableBlocks: new Set(),
    craftableBoardings: new Set(),
    craftableItems: new Set(),
    capSensitiveCraftables: new Set(),
    unlockedConditionalFurniture: new Set(),
    knowledge: new Set(known),
    skills: new Map(startingSkills),
    workstations: new Set(),
    unpoweredWorkstations: new Set(),
    workstationQualities: new Map(),
    workstationBonuses: new Map(),
    handheldTopTwo: new Map(),
    workstationTopTwo: new Map(),
    executableRecipes: new Set(),
    replenishing: { items: new Set(world.replenishingItems), liquids: new Set() },
    power: {
      operationalMachines: new Set(),
      operationalChargers: new Set(),
      maxCoverGameSecondsByFurniture: new Map(),
      unprovenTargets: new Set(),
    },
    hasIgniter: false,
    stats: { recipeEvaluations: 0, itemPropagations: 0 },
    unproven: [],
  };
  const worklist: ClosureWorklist = {
    scopeRecipeMap,
    scopedRepairRecipes,
    pendingItems: new Set(),
    pendingRecipes: new Set(),
    pendingFurniture: new Set(world.destructibleFurniture),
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
    craftedCapsDirty: false,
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
  const executableList: RecipeDef[] = [];
  for (const rId of state.executableRecipes) {
    const recipe = worklist.scopeRecipeMap.get(rId);
    if (recipe) {
      executableList.push(recipe);
    }
  }
  if (!skillEngine.advance(skillView, executableList, state.replenishing)) {
    return false;
  }
  for (const [role, nextLevel] of state.skills) {
    if (nextLevel > (prevSkills.get(role) ?? SKILL_LEVEL_MIN)) {
      enqueueSkillDependents(refs, role);
    }
  }
  advanceSkillUnlocks(index, state, worklist);
  worklist.skillsDirty = true;
  return true;
};

const stepClosurePowerOrWorkstations = (refs: ClosureRefs, tools: boolean): boolean => {
  const { index, world, state, worklist } = refs;
  if (tools && worklist.powerDirty) {
    worklist.powerDirty = false;
    return stepClosurePower(index, world, state, worklist);
  }
  if (worklist.workstationsDirty) {
    worklist.workstationsDirty = false;
    rebuildWorkstations(index, world, state, worklist);
    return true;
  }
  return false;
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
  changed = drainRecipeWorklist({ index, world, state, worklist, tools, allowBooks }) || changed;

  if (!changed && worklist.craftedCapsDirty) {
    worklist.craftedCapsDirty = false;
    changed = refreshCraftedCaps(refs) || changed;
  }
  if (!changed && tools && worklist.powerDirty) {
    changed = stepClosurePowerOrWorkstations(refs, tools);
  }
  const settled = !(changed || hasPendingClosureWork(worklist, tools));
  if (settled && skillEngine && worklist.skillsDirty) {
    return stepClosureSkills({ refs, skillEngine, skillView });
  }
  return changed || hasPendingClosureWork(worklist, tools);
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
  const refs: ClosureRefs = { index, world, state, worklist };
  const skillEngine = advanceSkills ? new SkillProgressionEngine(index, world, startingSkills) : undefined;
  const skillView: SkillClosureView = {
    items: state.items,
    filledLiquids: state.filledLiquids,
    cartridges: state.cartridges,
    craftableEntities: state.craftableEntities,
    craftableBlocks: state.craftableBlocks,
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
    hasMultipleCopies: (itemId) => hasMultipleItemCopies({ index, world, state, itemId }),
  };

  advanceSkillUnlocks(index, state, worklist);
  const derivCtx: DerivationCtx = { index, world, state, worklist, tools, allowBooks, preserveSoleItems };

  while (stepClosureIteration({ refs, derivCtx, tools, allowBooks, skillEngine, skillView })) {
    // Advance until fixed point.
  }

  for (const furnId of [...state.power.unprovenTargets].sort(compareCodeUnits)) {
    state.unproven.push({
      code: 'unproven-power-subset',
      path: `furniture:${furnId}.power`,
      message: `power subset search cap reached for "${furnId}" before proving self-sustaining cover`,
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

const qualityIssues = (index: StaticReachabilityIndex, recipe: RecipeDef, state: ClosureState): RecipeDiagnostic[] => {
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
    issues.push(
      ...knowledgeIssues(recipe, toolState.knowledge),
      ...componentIssues(recipe, componentState, toolState, anyAlternative === true),
      ...skillIssues(index.registry, recipe, toolState.skills),
      ...qualityIssues(index, recipe, toolState),
      ...workstationIssues(index, world, recipe, toolState),
      ...repairIssues(index, world, recipe, toolState),
    );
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
  const eligible = [...registry.itemEconomy.values()].filter((row) => !row.notLoot).map((row) => row.id);
  return {
    found: world.found,
    placed: world.placed,
    rolled: world.rolled,
    components: componentState.items,
    toolReachable: toolState.items,
    filledLiquids: toolState.filledLiquids,
    craftableEntities: toolState.craftableEntities,
    craftableBlocks: toolState.craftableBlocks,
    craftableItems: toolState.craftableItems,
    executableRecipes: toolState.executableRecipes,
    workstations: toolState.workstations,
    operationalMachines: toolState.power.operationalMachines,
    knowledge: toolState.knowledge,
    skills: toolState.skills,
    world,
    issues,
    unproven: toolState.unproven as readonly CapabilityDiagnostic[],
    stats: {
      recipeEvaluations: toolState.stats.recipeEvaluations,
      itemPropagations: toolState.stats.itemPropagations,
    } as ClosureStats,
    count: eligible.filter((id) => componentState.items.has(id)).length,
    defined: eligible.length,
    unreachable: eligible.filter((id) => !componentState.items.has(id)).sort(compareCodeUnits),
  };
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
    destructibleFurniture: filterSet(world.destructibleFurniture),
    placedFurnitureCounts: filterMap(world.placedFurnitureCounts),
    directPlacedFurnitureCounts: filterMap(world.directPlacedFurnitureCounts),
    removableFurnitureCounts: filterMap(world.removableFurnitureCounts),
    directRemovableFurnitureCounts: filterMap(world.directRemovableFurnitureCounts),
    conditionallyRemovableFurniture: world.conditionallyRemovableFurniture.filter(
      (entry) => !isClampingStation(entry.furniture),
    ),
  };
};

const furnitureYieldsPositivePlank = (
  registry: Registry,
  world: WorldSources,
  state: ClosureState,
  furnitureId: string,
): boolean => {
  if (!world.destructibleFurniture.has(furnitureId)) {
    return false;
  }
  const yieldWork = registry.furniture.get(furnitureId)?.takeApart?.yield;
  if (!yieldWork) {
    return false;
  }
  const copies =
    (world.placedFurnitureCounts.get(furnitureId) ?? 0) + (state.craftableEntities.has(furnitureId) ? 1 : 0);
  if (!recoveryQualitiesMet(state, yieldWork.qualities, copies >= 2 ? undefined : { furniture: furnitureId })) {
    return false;
  }
  const skillLevel = claimed(registry.skills, yieldWork.skill)
    ? (state.skills.get(yieldWork.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const outputs = pieceDisassemblyOutputs(yieldWork, skillLevel, collectYieldToolLevels(state, yieldWork.yields, true));
  return outputs.some((output) => output.item === 'wooden_plank' && output.count > 0);
};

const hasEligibleNonEssentialPlankFurnitureWitness = (
  registry: Registry,
  world: WorldSources,
  state: ClosureState,
): boolean => {
  for (const [furnitureId, removableCount] of world.removableFurnitureCounts) {
    if (removableCount > 0 && furnitureYieldsPositivePlank(registry, world, state, furnitureId)) {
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
    state.items.has('hand_saw') && (registry.items.get('hand_saw')?.tool?.qualities.sawing ?? 0) >= 1;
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
  if (!hasEligibleNonEssentialPlankFurnitureWitness(registry, world, state)) {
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
  issues.push(...benchState.unproven);
  const clampingStationOk =
    benchState.craftableEntities.has('workbench') &&
    benchState.workstations.has('workbench') &&
    (benchState.workstationQualities.get('clamping') ?? 0) >= 1;
  if (!clampingStationOk) {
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

const checkZeroBookItemAndBlockMilestones = (registry: Registry, toolState: ClosureState): CapabilityDiagnostic[] => {
  const issues: CapabilityDiagnostic[] = [];
  if (registry.items.has('rope') && !toolState.craftableItems.has('rope')) {
    issues.push({
      code: 'zero-book-witness-cordage',
      path: '.recipes',
      message: 'zero-book witness: Stage 0 cordage ("rope") is not craftable from skill 0 without books',
    });
  }
  const anyLightDefined = [...registry.items.values()].some((item) => item.light !== undefined);
  const anyLightCraftable = [...toolState.craftableItems].some(
    (itemId) => registry.items.get(itemId)?.light !== undefined,
  );
  if (anyLightDefined && !anyLightCraftable) {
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
  registry: Registry,
  toolState: ClosureState,
  benchState: ClosureState,
): CapabilityDiagnostic[] => {
  const issues = checkZeroBookItemAndBlockMilestones(registry, toolState);
  const hasWorkbench =
    benchState.craftableEntities.has('workbench') &&
    benchState.workstations.has('workbench') &&
    (benchState.workstationQualities.get('clamping') ?? 0) >= 1;
  if (!hasWorkbench) {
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

/**
 * Checks EVERY authored powered machine in `registry.furniture` (independent of surviving recipes so deleting
 * a machine-building recipe completely still fails the witness).
 */
const checkZeroBookPoweredMachines = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  recipes: readonly RecipeDef[],
  toolState: ClosureState,
): CapabilityDiagnostic[] => {
  const issues: CapabilityDiagnostic[] = [];
  const machines = [...index.registry.furniture.values()].filter((def) => isMachine(def));
  for (const def of machines) {
    const furnitureId = def.id;
    if (!toolState.craftableEntities.has(furnitureId)) {
      issues.push({
        code: 'zero-book-witness-machine-craft',
        path: `furniture:${furnitureId}`,
        message: `zero-book witness: powered machine "${furnitureId}" is not craftable without books`,
      });
      continue;
    }
    if (!toolState.power.operationalMachines.has(furnitureId)) {
      issues.push({
        code: 'zero-book-witness-machine-power',
        path: `furniture:${furnitureId}.power`,
        message: `zero-book witness: powered machine "${furnitureId}" has no operational power supply without books`,
      });
    }
    const stationId = def.workstation!.id;
    const hasRunnable = recipes.some(
      (candidate) =>
        candidate.workstation === stationId &&
        canExecuteRecipe({ index, world, recipe: candidate, state: toolState, tools: true }),
    );
    if (!hasRunnable) {
      issues.push({
        code: 'zero-book-witness-machine-recipe',
        path: `furniture:${furnitureId}.workstation`,
        message: `zero-book witness: powered machine "${furnitureId}" has no runnable zero-book recipe`,
      });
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
    issues.push(...benchState.unproven);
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
    ...checkZeroBookMandatoryMilestones(registry, toolState, benchState),
    ...checkZeroBookPowerParts(index, world, toolState),
    ...checkZeroBookPoweredMachines(index, world, recipes, toolState),
  );

  return {
    issues,
    skills: toolState.skills,
    knowledge: toolState.knowledge,
    toolReachable: toolState.items,
    craftableEntities: toolState.craftableEntities,
    operationalMachines: toolState.power.operationalMachines,
  };
};

// ---- Source / sink compatibility lints (R2.9: concrete accessible operations only) ----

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

const noteToolModifierMinLevel = (
  map: Map<string, number>,
  modifier: { readonly quality: string; readonly bonusByLevel: readonly number[] } | undefined,
): void => {
  if (!modifier) {
    return;
  }
  const firstPositive = modifier.bonusByLevel.findIndex((bonus) => bonus > 0);
  if (firstPositive >= 0) {
    noteMinQualityLevel(map, modifier.quality, firstPositive + 1);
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

interface SinkContext {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly recipeInputItems: ReadonlySet<string>;
  readonly usedToolQualityMinLevel: ReadonlyMap<string, number>;
  readonly reachableLiquidsConsumed: ReadonlySet<string>;
  readonly accessibleHousingParts: ReadonlySet<string>;
  readonly reachableVehicleMounts: ReadonlySet<string>;
  readonly reachableVehicleAddonFloors: ReadonlySet<string>;
  readonly hasSocketedFurniture: boolean;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
}

const collectRecipeSinks = (params: {
  readonly recipes: readonly RecipeDef[];
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly recipeInputItems: Set<string>;
  readonly reachableLiquidsConsumed: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
}): void => {
  const { recipes, executableRecipeIds, recipeInputItems, reachableLiquidsConsumed, usedToolQualityMinLevel } = params;
  for (const recipe of recipes) {
    if (!executableRecipeIds.has(recipe.id)) {
      continue;
    }
    for (const group of recipe.components) {
      for (const component of group) {
        if ('item' in component) {
          recipeInputItems.add(component.item);
        } else {
          reachableLiquidsConsumed.add(component.liquid);
        }
      }
    }
    for (const [quality, level] of Object.entries(recipe.qualities)) {
      noteMinQualityLevel(usedToolQualityMinLevel, quality, level);
    }
  }
};

const collectSingleItemSinks = (
  def: ItemDef,
  availableQualities: ReadonlyMap<string, TopTwoTracker>,
  usedToolQualityMinLevel: Map<string, number>,
  reachableLiquidsConsumed: Set<string>,
): void => {
  const excludeOwner = `item:${def.id}`;
  if (def.unpack && allQualitiesMetIn(availableQualities, def.unpack.qualities, excludeOwner)) {
    for (const [q, level] of Object.entries(def.unpack.qualities ?? {})) {
      noteMinQualityLevel(usedToolQualityMinLevel, q, level);
    }
  }
  if (def.disassembly && allQualitiesMetIn(availableQualities, def.disassembly.qualities, excludeOwner)) {
    for (const [q, level] of Object.entries(def.disassembly.qualities ?? {})) {
      noteMinQualityLevel(usedToolQualityMinLevel, q, level);
    }
    for (const row of def.disassembly.yields) {
      noteToolModifierMinLevel(usedToolQualityMinLevel, row.toolModifier);
    }
    noteToolModifierMinLevel(usedToolQualityMinLevel, def.disassembly.liquidRecovery?.toolModifier);
  }
  noteToolModifierMinLevel(usedToolQualityMinLevel, def.salvageLiquidRecovery?.toolModifier);
  for (const liquid of def.light?.liquidFuel?.accepts ?? []) {
    reachableLiquidsConsumed.add(liquid);
  }
};

const collectItemSinks = (params: {
  readonly registry: Registry;
  readonly reachableItems: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly reachableLiquidsConsumed: Set<string>;
}): void => {
  const { registry, reachableItems, availableQualities, usedToolQualityMinLevel, reachableLiquidsConsumed } = params;
  for (const itemId of reachableItems) {
    const def = registry.items.get(itemId);
    if (def) {
      collectSingleItemSinks(def, availableQualities, usedToolQualityMinLevel, reachableLiquidsConsumed);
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
        return work !== undefined && allQualitiesMetIn(availableQualities, work.qualities);
      }),
  );
};

const collectFurnitureHousingSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly furnitureId: string;
  readonly skills: ReadonlyMap<string, number>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly accessibleHousingParts: Set<string>;
}): void => {
  const { index, furnitureId, skills, availableQualities, usedToolQualityMinLevel, accessibleHousingParts } = params;
  for (const slot of index.partBlueprintByFurniture.get(furnitureId)?.slots ?? []) {
    if (
      !(
        allQualitiesMetIn(availableQualities, slot.service.qualities) &&
        skillsReady(index.registry, slot.service.skills, skills)
      )
    ) {
      continue;
    }
    for (const [q, level] of Object.entries(slot.service.qualities)) {
      noteMinQualityLevel(usedToolQualityMinLevel, q, level);
    }
    for (const part of slot.accepts) {
      accessibleHousingParts.add(part);
    }
  }
};

const collectFurnitureQualitiesAndParts = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly craftableEntities: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly furnitureId: string;
  readonly def: FurnitureDef;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly accessibleHousingParts: Set<string>;
}): void => {
  const {
    index,
    world,
    craftableEntities,
    skills,
    availableQualities,
    furnitureId,
    def,
    usedToolQualityMinLevel,
    accessibleHousingParts,
  } = params;
  const excludeOwner = `furn:${furnitureId}`;
  const takeApartYield = def.takeApart?.yield;
  if (
    takeApartYield &&
    isFurnitureRemovableForSink({ index, world, craftableEntities, availableQualities, furnitureId }) &&
    allQualitiesMetIn(availableQualities, takeApartYield.qualities, excludeOwner)
  ) {
    for (const [q, level] of Object.entries(takeApartYield.qualities ?? {})) {
      noteMinQualityLevel(usedToolQualityMinLevel, q, level);
    }
    for (const row of takeApartYield.yields) {
      noteToolModifierMinLevel(usedToolQualityMinLevel, row.toolModifier);
    }
  }
  collectFurnitureHousingSinks({
    index,
    furnitureId,
    skills,
    availableQualities,
    usedToolQualityMinLevel,
    accessibleHousingParts,
  });
  for (const method of Object.values(def.door?.methods ?? {})) {
    noteMinQualityLevel(usedToolQualityMinLevel, method.quality, method.level);
  }
};

const collectBoardingAndActorSinks = (
  registry: Registry,
  world: WorldSources,
  availableQualities: ReadonlyMap<string, TopTwoTracker>,
  usedToolQualityMinLevel: Map<string, number>,
): void => {
  for (const boardingId of world.placedBoardings) {
    const work = registry.boardings.get(boardingId)?.takeApart;
    if (!(work && allQualitiesMetIn(availableQualities, work.qualities))) {
      continue;
    }
    for (const [q, level] of Object.entries(work.qualities ?? {})) {
      noteMinQualityLevel(usedToolQualityMinLevel, q, level);
    }
    for (const row of work.yields) {
      noteToolModifierMinLevel(usedToolQualityMinLevel, row.toolModifier);
    }
  }
  for (const actorId of world.actorTypes) {
    const dismember = registry.actors.get(actorId)?.downed?.dismember;
    if (dismember) {
      noteMinQualityLevel(usedToolQualityMinLevel, dismember.quality, dismember.level);
    }
  }
};

const collectWorldFurnitureAndActorSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly allFurniture: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly reachableLiquidsConsumed: Set<string>;
  readonly accessibleHousingParts: Set<string>;
}): boolean => {
  const {
    index,
    world,
    allFurniture,
    craftableEntities,
    skills,
    availableQualities,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
    accessibleHousingParts,
  } = params;
  const { registry } = index;
  let hasSocketedFurniture = false;
  for (const furnitureId of allFurniture) {
    const def = registry.furniture.get(furnitureId);
    if (!def) {
      continue;
    }
    if ((def.power?.sockets?.length ?? 0) > 0) {
      hasSocketedFurniture = true;
    }
    const device = def.power ? registry.powerDevices.get(def.power.device) : undefined;
    if (device?.kind === 'generator' && device.tank) {
      reachableLiquidsConsumed.add(device.tank.liquid);
    }
    collectFurnitureQualitiesAndParts({
      index,
      world,
      craftableEntities,
      skills,
      availableQualities,
      furnitureId,
      def,
      usedToolQualityMinLevel,
      accessibleHousingParts,
    });
  }
  collectBoardingAndActorSinks(registry, world, availableQualities, usedToolQualityMinLevel);
  return hasSocketedFurniture;
};

const stepVacantVehicleMountPass = (params: {
  readonly blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
  readonly gone: ReadonlySet<string>;
  readonly reachableMountKinds: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly presentOrRestorable: Set<string>;
  readonly accepted: Set<string>;
  readonly mounts: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
}): boolean => {
  const {
    blueprint,
    gone,
    reachableMountKinds,
    availableQualities,
    presentOrRestorable,
    accepted,
    mounts,
    usedToolQualityMinLevel,
  } = params;
  let progressed = false;
  for (const fitting of blueprint.fittings) {
    if (!(gone.has(fitting.id) && fitting.service) || accepted.has(fitting.id)) {
      continue;
    }
    const supported = fitting.supportedBy.every((sup) => presentOrRestorable.has(sup));
    if (!(supported && allQualitiesMetIn(availableQualities, fitting.service.qualities))) {
      continue;
    }
    accepted.add(fitting.id);
    mounts.add(fitting.service.mount);
    for (const [q, level] of Object.entries(fitting.service.qualities)) {
      noteMinQualityLevel(usedToolQualityMinLevel, q, level);
    }
    if (reachableMountKinds.has(fitting.service.mount)) {
      presentOrRestorable.add(fitting.id);
      progressed = true;
    }
  }
  return progressed;
};

/**
 * R2.9: Vacant vehicle mounts are accepted ONLY when all supporting fittings are present (or restorable by a
 * reachable part) AND all `fitting.service.qualities` are met.
 */
const collectVacantVehicleMounts = (params: {
  readonly registry: Registry;
  readonly blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
  readonly gone: ReadonlySet<string>;
  readonly reachableItems: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly mounts: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
}): void => {
  const { registry, blueprint, gone, reachableItems, availableQualities, mounts, usedToolQualityMinLevel } = params;
  const reachableMountKinds = new Set<string>();
  for (const itemId of reachableItems) {
    const m = registry.items.get(itemId)?.vehicle?.mount;
    if (m !== undefined) {
      reachableMountKinds.add(m);
    }
  }
  const presentOrRestorable = new Set(blueprint.fittings.filter(({ id }) => !gone.has(id)).map(({ id }) => id));
  const accepted = new Set<string>();
  while (
    stepVacantVehicleMountPass({
      blueprint,
      gone,
      reachableMountKinds,
      availableQualities,
      presentOrRestorable,
      accepted,
      mounts,
      usedToolQualityMinLevel,
    })
  ) {
    // Repeat until no newly restorable fitting unlocks further supported mounts.
  }
};

const collectPresentVehicleParts = (params: {
  readonly registry: Registry;
  readonly plan: ReturnType<typeof vehicleFittingPlan>;
  readonly addonFloors: Set<string>;
  readonly reachableLiquidsConsumed: Set<string>;
}): void => {
  const { registry, plan, addonFloors, reachableLiquidsConsumed } = params;
  for (const fitting of plan) {
    const partDef = registry.items.get(fitting.part)?.vehicle;
    for (const cap of partDef?.capabilities ?? []) {
      addonFloors.add(cap);
    }
    if (partDef?.engine?.fuel !== undefined) {
      reachableLiquidsConsumed.add(partDef.engine.fuel);
    }
  }
};

const canPeelVehicleSinkFitting = (
  plan: ReturnType<typeof vehicleFittingPlan>,
  fitting: ReturnType<typeof vehicleFittingPlan>[number],
  peeled: ReadonlySet<string>,
  availableQualities: ReadonlyMap<string, TopTwoTracker>,
): boolean => {
  if (peeled.has(fitting.id) || !fitting.removable) {
    return false;
  }
  if (plan.some((other) => !peeled.has(other.id) && other.supportedBy.includes(fitting.id))) {
    return false;
  }
  return fitting.qualities.every(([q, lvl]) => topTwoExcluding(availableQualities, q) >= lvl);
};

const peelServiceableVehicleMounts = (
  plan: ReturnType<typeof vehicleFittingPlan>,
  availableQualities: ReadonlyMap<string, TopTwoTracker>,
  mounts: Set<string>,
  usedToolQualityMinLevel: Map<string, number>,
): void => {
  const peeled = new Set<string>();
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const fitting of plan) {
      if (!canPeelVehicleSinkFitting(plan, fitting, peeled, availableQualities)) {
        continue;
      }
      peeled.add(fitting.id);
      for (const [q, level] of fitting.qualities) {
        noteMinQualityLevel(usedToolQualityMinLevel, q, level);
      }
      if (fitting.serviceMount !== undefined) {
        mounts.add(fitting.serviceMount);
      }
      progressed = true;
    }
  }
};

/**
 * Gathers ONLY operationally serviceable vehicle mounts (vacant `fitting.service` sites whose supports and
 * service qualities are met, or peelable occupied `fitting.service` sites) and addon floor capabilities.
 */
const collectVehicleSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly reachableLiquidsConsumed: Set<string>;
}): { readonly mounts: Set<string>; readonly addonFloors: Set<string> } => {
  const { index, world, reachableItems, availableQualities, usedToolQualityMinLevel, reachableLiquidsConsumed } =
    params;
  const { registry } = index;
  const mounts = new Set<string>();
  const addonFloors = new Set<string>();

  for (const vehicle of world.vehicles) {
    const blueprint = registry.vehicleBlueprints.get(vehicle.blueprint);
    if (!blueprint) {
      continue;
    }
    const plan = vehicleFittingPlan(registry, vehicle.blueprint, vehicle.removed);
    collectVacantVehicleMounts({
      registry,
      blueprint,
      gone: new Set(vehicle.removed ?? []),
      reachableItems,
      availableQualities,
      mounts,
      usedToolQualityMinLevel,
    });
    collectPresentVehicleParts({ registry, plan, addonFloors, reachableLiquidsConsumed });
    peelServiceableVehicleMounts(plan, availableQualities, mounts, usedToolQualityMinLevel);
  }
  return { mounts, addonFloors };
};

const recordItemSinkQualities = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly qualities: Map<string, TopTwoTracker>;
}): void => {
  const { registry, world, reachableItems, craftableItems, qualities } = params;
  for (const itemId of reachableItems) {
    const def = registry.items.get(itemId);
    if (!def?.tool) {
      continue;
    }
    const multiple =
      (world.finiteItemCaps.get(itemId) ?? 0) >= 2 || craftableItems.has(itemId) || world.replenishingItems.has(itemId);
    for (const [q, level] of Object.entries(def.tool.qualities)) {
      recordTopTwo(qualities, q, { owner: `item:${itemId}`, level, multipleCopies: multiple });
    }
  }
};

const buildAvailableQualities = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly allFurniture: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
}): Map<string, TopTwoTracker> => {
  const { registry, world, reachableItems, craftableItems, allFurniture, craftableEntities, operationalMachines } =
    params;
  const qualities = new Map<string, TopTwoTracker>();
  recordItemSinkQualities({ registry, world, reachableItems, craftableItems, qualities });
  for (const furnitureId of allFurniture) {
    const def = registry.furniture.get(furnitureId);
    if (!def?.workstation || (isMachine(def) && !operationalMachines.has(furnitureId))) {
      continue;
    }
    const multiple = (world.placedFurnitureCounts.get(furnitureId) ?? 0) >= 2 || craftableEntities.has(furnitureId);
    for (const [q, level] of Object.entries(def.workstation.qualities)) {
      recordTopTwo(qualities, q, { owner: `furn:${furnitureId}`, level, multipleCopies: multiple });
    }
  }
  return qualities;
};

const buildSinkContext = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly recipes: readonly RecipeDef[];
}): SinkContext => {
  const {
    index,
    world,
    reachableItems,
    filledLiquids,
    craftableEntities,
    craftableItems,
    operationalMachines,
    executableRecipeIds,
    skills,
    recipes,
  } = params;
  const recipeInputItems = new Set<string>();
  const usedToolQualityMinLevel = new Map<string, number>();
  const reachableLiquidsConsumed = new Set<string>();
  const accessibleHousingParts = new Set<string>();
  const allFurniture = new Set<string>([...world.placedFurniture, ...craftableEntities]);
  const availableQualities = buildAvailableQualities({
    registry: index.registry,
    world,
    reachableItems,
    craftableItems,
    allFurniture,
    craftableEntities,
    operationalMachines,
  });

  collectRecipeSinks({
    recipes,
    executableRecipeIds,
    recipeInputItems,
    reachableLiquidsConsumed,
    usedToolQualityMinLevel,
  });
  collectItemSinks({
    registry: index.registry,
    reachableItems,
    availableQualities,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
  });
  const hasSocketedFurniture = collectWorldFurnitureAndActorSinks({
    index,
    world,
    allFurniture,
    craftableEntities,
    skills,
    availableQualities,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
    accessibleHousingParts,
  });
  const { mounts, addonFloors } = collectVehicleSinks({
    index,
    world,
    reachableItems,
    availableQualities,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
  });

  return {
    index,
    world,
    reachableItems,
    filledLiquids,
    craftableItems,
    executableRecipeIds,
    recipeInputItems,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
    accessibleHousingParts,
    reachableVehicleMounts: mounts,
    reachableVehicleAddonFloors: addonFloors,
    hasSocketedFurniture,
    availableQualities,
  };
};

const hasWeaponOrAttachmentSink = (def: ItemDef, sink: SinkContext): boolean => {
  const { index, reachableItems } = sink;
  if (def.sling && [...index.longGuns].some((gun) => reachableItems.has(gun))) {
    return true;
  }
  if (
    def.lightMount &&
    (index.longGunsByLightMountKind.get(def.lightMount.kind) ?? []).some((gun) => reachableItems.has(gun))
  ) {
    return true;
  }
  if (def.opticView !== 'unavailable') {
    const hosts = index.firearmsAcceptingAttachment.get(def.id) ?? [];
    if (hosts.some((gun) => reachableItems.has(gun))) {
      return true;
    }
  }
  const mag = magazineSpec(index.registry, def.id);
  if (
    mag &&
    [...index.magazineWellCalibre.entries()].some(([gun, cal]) => cal === mag.calibre && reachableItems.has(gun))
  ) {
    return true;
  }
  return Boolean(
    def.ammo && (index.firearmsByCalibre.get(def.ammo.calibre) ?? []).some((gun) => reachableItems.has(gun)),
  );
};

/** R2.9: Pourable empty vessels require a liquid that is BOTH reachable (`filledLiquids`) AND consumed (`reachableLiquidsConsumed`). */
const hasVesselSink = (vessel: NonNullable<ItemDef['vessel']>, sink: SinkContext): boolean => {
  const filledSink =
    vessel.initialContents.kind === 'filled' && sink.reachableLiquidsConsumed.has(vessel.initialContents.liquid);
  const pourSink =
    Boolean(vessel.pour) &&
    (vessel.accepts === 'any'
      ? [...sink.reachableLiquidsConsumed].some((l) => sink.filledLiquids.has(l))
      : vessel.accepts.some((l) => sink.reachableLiquidsConsumed.has(l) && sink.filledLiquids.has(l)));
  return filledSink || pourSink;
};

const hasToolVesselOrPartSink = (def: ItemDef, sink: SinkContext): boolean => {
  const { index, reachableItems } = sink;
  if (def.consumable && (index.devicesAcceptingConsumable.get(def.id) ?? []).some((dev) => reachableItems.has(dev))) {
    return true;
  }
  if (def.vessel && hasVesselSink(def.vessel, sink)) {
    return true;
  }
  if (
    def.tool &&
    (def.tool.cut ||
      Object.entries(def.tool.qualities).some(([q, lvl]) => {
        const minReq = sink.usedToolQualityMinLevel.get(q);
        return minReq !== undefined && lvl >= minReq;
      }))
  ) {
    return true;
  }
  if (sink.accessibleHousingParts.has(def.id)) {
    return true;
  }
  if (def.vehicle) {
    if (def.vehicle.addon) {
      return (
        sink.reachableVehicleAddonFloors.has(def.vehicle.addon.requires) &&
        allQualitiesMetIn(sink.availableQualities, def.vehicle.service?.qualities)
      );
    }
    if (def.vehicle.mount) {
      return sink.reachableVehicleMounts.has(def.vehicle.mount);
    }
  }
  return false;
};

const hasAccessibleRecoverySink = (def: ItemDef, sink: SinkContext): boolean => {
  if (def.salvage !== undefined) {
    return true;
  }
  const excludeOwner = `item:${def.id}`;
  if (def.unpack !== undefined && allQualitiesMetIn(sink.availableQualities, def.unpack.qualities, excludeOwner)) {
    return true;
  }
  return (
    def.disassembly !== undefined && allQualitiesMetIn(sink.availableQualities, def.disassembly.qualities, excludeOwner)
  );
};

const hasCompatibleSink = (def: ItemDef, sink: SinkContext): boolean => {
  if (isDirectlyUsableItem(def) || sink.recipeInputItems.has(def.id) || hasAccessibleRecoverySink(def, sink)) {
    return true;
  }
  if (def.book?.recipes.some((id) => sink.executableRecipeIds.has(id))) {
    return true;
  }
  if (def.key && sink.world.placedDoorLocks.has(def.key.lock)) {
    return true;
  }
  if (def.cable && sink.hasSocketedFurniture) {
    return true;
  }
  return hasWeaponOrAttachmentSink(def, sink) || hasToolVesselOrPartSink(def, sink);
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

/**
 * Verifies that every reachable/spawnable non-passive item has at least one operationally accessible compatible sink
 * (executable recipe input, accessible recovery, usable capability, matching lock/firearm/device/accessible housing/
 * serviceable vehicle host/sufficient-level quality from an accessible operation/reachable consumed liquid).
 */
export const checkSourceSinkLints = (
  registry: Registry,
  result: {
    readonly world: WorldSources;
    readonly toolReachable: ReadonlySet<string>;
    readonly filledLiquids?: ReadonlySet<string> | undefined;
    readonly craftableEntities: ReadonlySet<string>;
    readonly craftableBlocks?: ReadonlySet<string> | undefined;
    readonly craftableItems?: ReadonlySet<string> | undefined;
    readonly operationalMachines?: ReadonlySet<string> | undefined;
    readonly executableRecipes?: ReadonlySet<string> | undefined;
    readonly skills?: ReadonlyMap<string, number> | undefined;
  },
  options: {
    readonly index?: StaticReachabilityIndex | undefined;
    readonly recipes?: ReadonlySet<string> | undefined;
    readonly items?: ReadonlySet<string> | undefined;
  } = {},
): CapabilityDiagnostic[] => {
  const index = options.index ?? buildStaticIndex(registry);
  const recipes = selectRecipes(registry, options.recipes);
  const craftableItems = result.craftableItems ?? new Set<string>();
  const executableRecipeIds =
    result.executableRecipes ??
    new Set(
      recipes
        .filter(
          (recipe) =>
            !isRepairRecipe(recipe) ||
            repairExecutabilityIssue({
              index,
              world: result.world,
              state: {
                items: result.toolReachable,
                craftableEntities: result.craftableEntities,
                craftableBlocks: result.craftableBlocks ?? new Set<string>(),
              },
              replenishingItems: result.world.replenishingItems,
              recipe,
            }) === undefined,
        )
        .map(({ id }) => id),
    );
  const filledLiquids = result.filledLiquids ?? result.world.filledLiquids;

  const sink = buildSinkContext({
    index,
    world: result.world,
    reachableItems: result.toolReachable,
    filledLiquids,
    craftableEntities: result.craftableEntities,
    craftableItems,
    operationalMachines: result.operationalMachines ?? new Set<string>(),
    executableRecipeIds,
    skills: result.skills ?? new Map<string, number>(),
    recipes,
  });
  const candidates = options.items ?? result.toolReachable;
  const passiveSpentCases = collectPassiveSpentCases(index, result.toolReachable);
  const passiveEmissions = collectPassiveEmissions(registry, result.world, result.toolReachable);

  const issues: CapabilityDiagnostic[] = [];
  for (const itemId of [...candidates].sort(compareCodeUnits)) {
    const def = registry.items.get(itemId);
    if (!def || def.workInProgress || passiveSpentCases.has(itemId)) {
      continue;
    }
    const isUnrolledPassive =
      passiveEmissions.has(itemId) &&
      !result.world.rolled.has(itemId) &&
      !result.world.placed.has(itemId) &&
      !craftableItems.has(itemId);
    if (isUnrolledPassive || hasCompatibleSink(def, sink)) {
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
