// Static runtime-faithful indexed incremental reachability solver, Holdout structural floor check,
// zero-book core progression proof, and source/sink compatibility lints.

import { claimed } from './capabilities.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import { disassemblyLiquidOutputs, disassemblyOutputs, pieceDisassemblyOutputs } from './disassembly.ts';
import { isMachine } from './machineWork.ts';
import { magazineSpec } from './magazine.ts';
import {
  buildStaticIndex,
  type StaticReachabilityIndex,
  spentCaseId,
  vehicleFittingPlan,
} from './reachabilityIndex.ts';
import {
  chargerAddedChargeUnits,
  craftFuelIssues,
  evaluatePowerState,
  heatAvailable,
  type PowerEvaluation,
  recipeWorkDurationSeconds,
} from './reachabilityPower.ts';
import {
  isRepairRecipe,
  repairHasDamageOrWearPath,
  repairTargetReachable,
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
const EPSILON = 1e-9;

export interface RecipeDiagnostic {
  readonly recipe: string;
  /** Suffix of the winning recipe's origin path. */
  readonly path: string;
  readonly message: string;
}

export interface CapabilityDiagnostic {
  readonly code: string;
  readonly path: string;
  readonly message: string;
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
  /** When false, books never teach recipes (used by the zero-book core proof). */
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

interface ClosureState {
  readonly items: Set<string>;
  readonly freshlyProducedItems: Set<string>;
  readonly soleHousingSource: Map<string, string>;
  readonly filledLiquids: Set<string>;
  readonly liquidVolumeMicrolitres: Map<string, number>;
  readonly baseMaxConsumableFill: Map<string, number>;
  readonly maxConsumableFill: Map<string, number>;
  readonly cartridges: Set<string>;
  readonly craftableEntities: Set<string>;
  readonly craftableBlocks: Set<string>;
  readonly craftableBoardings: Set<string>;
  readonly craftableItems: Set<string>;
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
  power: PowerEvaluation;
  hasIgniter: boolean;
}

interface ClosureWorklist {
  readonly scopeRecipeMap: ReadonlyMap<string, RecipeDef>;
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

const hasMultipleItemCopies = (world: WorldSources, state: ClosureState, itemId: string): boolean =>
  (world.finiteItemCaps.get(itemId) ?? 0) >= 2 ||
  state.craftableItems.has(itemId) ||
  world.replenishingItems.has(itemId);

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
    (id) => world.placedFurniture.has(id) || state.craftableEntities.has(id),
  );
  enqueueMatchingEntities(worklist.pendingFurniture, index.furnitureByPartServiceQuality.get(quality), (id) =>
    world.placedFurniture.has(id),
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
    (id) => world.placedFurniture.has(id) || state.craftableEntities.has(id),
  );
  enqueueMatchingEntities(worklist.pendingFurniture, index.furnitureByPartServiceSkill.get(role), (id) =>
    world.placedFurniture.has(id),
  );
  enqueueMatchingEntities(worklist.pendingBoardings, index.boardingsByTakeApartSkill.get(role), (id) =>
    world.placedBoardings.has(id),
  );
  worklist.powerDirty = true;
};

const addLiquidToState = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
}): boolean => {
  const { index, state, worklist, liquid, volumeMicrolitres } = params;
  let changed = false;
  if (!state.filledLiquids.has(liquid)) {
    state.filledLiquids.add(liquid);
    enqueueScopedRecipes(worklist, index.recipesByInputLiquid.get(liquid));
    worklist.powerDirty = true;
    worklist.skillsDirty = true;
    changed = true;
  }
  if (volumeMicrolitres > 0) {
    const prev = state.liquidVolumeMicrolitres.get(liquid) ?? 0;
    const next =
      prev === Number.POSITIVE_INFINITY || volumeMicrolitres === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_LIQUID_MICROLITRES, prev + volumeMicrolitres);
    if (next > prev) {
      state.liquidVolumeMicrolitres.set(liquid, next);
      worklist.powerDirty = true;
      changed = true;
    }
  }
  return changed;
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

const applyCraftOrRecoveryFills = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ClosureState;
  readonly worklist: ClosureWorklist;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly infiniteVolume: boolean;
}): void => {
  const { index, state, worklist, itemId, def, infiniteVolume } = params;
  const { vessel } = def;
  if (vessel?.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > 0) {
    addLiquidToState({
      index,
      state,
      worklist,
      liquid: vessel.initialContents.liquid,
      volumeMicrolitres: infiniteVolume ? Number.POSITIVE_INFINITY : vessel.initialContents.volumeMicrolitres,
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
  }
  if (def.consumable !== undefined) {
    enqueueConsumableDeviceQualities(index, worklist, itemId);
  }
  if (allowBooks && def.book) {
    recordBookRecipes(state, worklist, def.book.recipes);
  }
  const multipleCopies = hasMultipleItemCopies(world, state, itemId);
  for (const [quality, level] of Object.entries(def.tool?.qualities ?? {})) {
    if (recordTopTwo(state.handheldTopTwo, quality, { owner: itemId, level, multipleCopies })) {
      enqueueQualityDependents(refs, quality);
    }
  }
};

const markItemCraftable = (refs: ClosureRefs, itemId: string, def: ItemDef | undefined): boolean => {
  const { state, worklist } = refs;
  if (state.craftableItems.has(itemId)) {
    return false;
  }
  state.craftableItems.add(itemId);
  if (def?.cable !== undefined) {
    worklist.powerDirty = true;
  }
  for (const [quality, level] of Object.entries(def?.tool?.qualities ?? {})) {
    if (recordTopTwo(state.handheldTopTwo, quality, { owner: itemId, level, multipleCopies: true })) {
      enqueueQualityDependents(refs, quality);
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
  const { index, state, worklist } = refs;
  if (fromCraftOrRecovery && !state.freshlyProducedItems.has(itemId)) {
    state.freshlyProducedItems.add(itemId);
    worklist.pendingItems.add(itemId);
    if (def) {
      applyCraftOrRecoveryFills({ index, state, worklist, itemId, def, infiniteVolume: fromCraft });
    }
    return true;
  }
  if (becameCraftable && def?.vessel?.initialContents.kind === 'filled') {
    addLiquidToState({
      index,
      state,
      worklist,
      liquid: def.vessel.initialContents.liquid,
      volumeMicrolitres: Number.POSITIVE_INFINITY,
    });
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
    applyCraftOrRecoveryFills({ index, state, worklist, itemId, def, infiniteVolume: Boolean(fromCraft) });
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
  duration: number,
): boolean => {
  if (state.unpoweredWorkstations.has(stationId)) {
    return true;
  }
  const providers = index.furnitureByWorkstation.get(stationId) ?? [];
  const anyMachine = providers.some((id) => isMachine(index.registry.furniture.get(id)!));
  if (!anyMachine) {
    return true;
  }
  return providers.some((id) => (state.power.maxCoverGameSecondsByFurniture.get(id) ?? 0) >= duration);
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
  if (isRepairRecipe(recipe) && !repairTargetReachable(registry, world, state, recipe)) {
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
  const duration = recipeWorkDurationSeconds(
    registry,
    recipe,
    state.skills,
    station === undefined ? 0 : (state.workstationBonuses.get(station) ?? 0),
  );
  const fuelIssues = craftFuelIssues({
    registry,
    index,
    recipe,
    durationGameSeconds: duration,
    reachableItems: state.items,
    maxConsumableFill: state.maxConsumableFill,
    operationalWorkstationQualities: state.workstationQualities,
  });
  if (fuelIssues.length > 0) {
    return false;
  }
  return station === undefined || hasMachineEnergyCover(index, state, station, duration);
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

const applyEmbeddedRecoveryOp = (params: {
  readonly ctx: DerivationCtx;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly entries: readonly {
    readonly liquid: string;
    readonly volumeMicrolitres: number;
    readonly burnShare: number;
  }[];
  readonly op: 'disassembly' | 'salvage';
  readonly excludeItem: string | undefined;
}): boolean => {
  const { ctx, itemId, def, entries, op, excludeItem } = params;
  const { index, state, worklist, tools } = ctx;
  const role = op === 'disassembly' ? def.disassembly?.skill : def.salvageLiquidRecovery?.skill;
  const skillLevel =
    role !== undefined && claimed(index.registry.skills, role)
      ? (state.skills.get(role) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
  const toolLevel = tools
    ? (quality: string) => handheldLevelForModifier(state, quality, excludeItem)
    : () => MAX_TOOL_QUALITY_LEVEL;
  const burnTime = def.light?.burnTimeGameHours;

  let changed = false;
  for (const entry of entries) {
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
    for (const out of disassemblyLiquidOutputs(index.registry, syntheticItem, skillLevel, {
      toolLevel,
      operation: op,
    })) {
      if (
        out.volumeMicrolitres > 0 &&
        hasFillableVesselForLiquid(index, state.items, out.liquid) &&
        addLiquidToState({ index, state, worklist, liquid: out.liquid, volumeMicrolitres: out.volumeMicrolitres })
      ) {
        changed = true;
      }
    }
  }
  return changed;
};

const propagateEmbeddedLiquidRecovery = (ctx: DerivationCtx, itemId: string): boolean => {
  const { index, world, state, preserveSoleItems } = ctx;
  const entries = world.embeddedCraftedLiquids.get(itemId);
  const def = index.registry.items.get(itemId);
  if (!(entries && entries.length > 0 && state.items.has(itemId) && def)) {
    return false;
  }
  const multiple = hasMultipleItemCopies(world, state, itemId);
  if (preserveSoleItems?.has(itemId) && !multiple) {
    return false;
  }
  const excludeItem = multiple ? undefined : itemId;
  let changed = false;
  for (const op of eligibleEmbeddedRecoveryOps(ctx, def, excludeItem)) {
    if (applyEmbeddedRecoveryOp({ ctx, itemId, def, entries, op, excludeItem })) {
      changed = true;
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
  const multiple = hasMultipleItemCopies(world, state, itemId);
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
  if (!(preserveSoleItems?.has(itemId) === true && !hasMultipleItemCopies(world, state, itemId))) {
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
  if (!world.placedFurniture.has(furnitureId)) {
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

const propagateSingleFurnitureDerivation = (
  ctx: DerivationCtx,
  furnitureId: string,
  add: (id: string | undefined, housingOwner?: string) => void,
): void => {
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
    if (worklist.unlockedConditionalIndices.has(idx)) {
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

// ---- Indexed incremental replenishing pool ----

const propagateReplenishingDisassembly = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly add: (id: string | undefined) => void;
}): void => {
  const { index, world, state, itemId, def, add } = params;
  const multiple = hasMultipleItemCopies(world, state, itemId);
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
  readonly pendingRecipes: Set<string>;
  readonly doneRecipes: Set<string>;
  readonly scopeRecipeMap: ReadonlyMap<string, RecipeDef>;
  readonly items: ReadonlySet<string>;
  readonly liquids: ReadonlySet<string>;
  readonly addItem: (id: string | undefined) => void;
}): void => {
  const { pendingRecipes, doneRecipes, scopeRecipeMap, items, liquids, addItem } = params;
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
    if (inputsReady(recipe, items, liquids)) {
      doneRecipes.add(rId);
      addItem(recipe.result.item);
    }
  }
};

/**
 * Indexed incremental replenishment closure: starts from `world.replenishingItems` and propagates ONLY through
 * reverse input indices (`recipesByInputItem`, `recipesByInputLiquid`) scoped to currently executable recipes.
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
      drainPendingReplenishingRecipes({ pendingRecipes, doneRecipes, scopeRecipeMap, items, liquids, addItem });
    }
  }
  return { items, liquids };
};

// ---- Power & charger integration ----

const computeCableCount = (index: StaticReachabilityIndex, world: WorldSources, state: ClosureState): number => {
  let total = 0;
  for (const cableId of index.cableItems) {
    if (!state.items.has(cableId)) {
      continue;
    }
    if (state.craftableItems.has(cableId) || world.replenishingItems.has(cableId)) {
      return Number.POSITIVE_INFINITY;
    }
    const cap = world.finiteItemCaps.get(cableId) ?? 0;
    if (cap === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += cap;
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
    skills: state.skills,
    canMeetQualities: (qualities) => recoveryQualitiesMet(state, qualities),
    cableCount: computeCableCount(index, world, state),
  });
  let changed =
    nextPower.operationalMachines.size !== state.power.operationalMachines.size ||
    nextPower.operationalChargers.size !== state.power.operationalChargers.size;
  for (const [furnId, cover] of nextPower.maxCoverGameSecondsByFurniture) {
    if (cover > (prevCover.get(furnId) ?? 0) + EPSILON) {
      changed = true;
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
      const recipe = worklist.scopeRecipeMap.get(recipeId);
      if (!(recipe && canExecuteRecipe({ index, world, recipe, state, tools }))) {
        continue;
      }
      if (!state.executableRecipes.has(recipeId)) {
        state.executableRecipes.add(recipeId);
        worklist.skillsDirty = true;
      }
      if (isRepairRecipe(recipe) || worklist.executedCraftRecipes.has(recipeId)) {
        continue;
      }
      worklist.executedCraftRecipes.add(recipeId);
      changed = applyExecutedRecipeOutput(refs, recipe, allowBooks) || changed;
    }
  }
  return changed;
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
  for (const recipe of recipes) {
    scopeRecipeMap.set(recipe.id, recipe);
  }
  const state: ClosureState = {
    items: new Set(),
    freshlyProducedItems: new Set(),
    soleHousingSource: new Map(),
    filledLiquids: new Set(world.filledLiquids),
    liquidVolumeMicrolitres: new Map(world.liquidVolumeMicrolitres),
    baseMaxConsumableFill: new Map(world.maxConsumableFill),
    maxConsumableFill: new Map(world.maxConsumableFill),
    cartridges: new Set(world.startCartridges),
    craftableEntities: new Set(),
    craftableBlocks: new Set(),
    craftableBoardings: new Set(),
    craftableItems: new Set(),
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
    power: {
      operationalMachines: new Set(),
      operationalChargers: new Set(),
      maxCoverGameSecondsByFurniture: new Map(),
    },
    hasIgniter: false,
  };
  const worklist: ClosureWorklist = {
    scopeRecipeMap,
    pendingItems: new Set(),
    pendingRecipes: new Set(),
    pendingFurniture: new Set(world.placedFurniture),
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
  };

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
    if (scopeRecipeMap.has(rId)) {
      worklist.pendingRecipes.add(rId);
    }
  }
  for (const rId of known) {
    if (scopeRecipeMap.has(rId)) {
      worklist.pendingRecipes.add(rId);
    }
  }
  rebuildWorkstations(index, world, state, worklist);
  worklist.workstationsDirty = false;
  return { state, worklist };
};

const hasPendingClosureWork = (worklist: ClosureWorklist, tools: boolean): boolean =>
  (tools && worklist.powerDirty) ||
  worklist.workstationsDirty ||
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
  const replenishing = computeReplenishingPool(index, world, state, worklist.scopeRecipeMap);
  const executableList: RecipeDef[] = [];
  for (const rId of state.executableRecipes) {
    const recipe = worklist.scopeRecipeMap.get(rId);
    if (recipe) {
      executableList.push(recipe);
    }
  }
  if (!skillEngine.advance(skillView, executableList, replenishing)) {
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
    recoveryQualitiesMet: (qualities, exclude) => recoveryQualitiesMet(state, qualities, exclude),
    handheldLevelForModifier: (quality, excludeItem) => handheldLevelForModifier(state, quality, excludeItem),
    hasFillableVesselFor: (liquid) => hasFillableVesselForLiquid(index, state.items, liquid),
    hasMultipleCopies: (itemId) => hasMultipleItemCopies(world, state, itemId),
  };

  advanceSkillUnlocks(index, state, worklist);
  const derivCtx: DerivationCtx = { index, world, state, worklist, tools, allowBooks, preserveSoleItems };

  let changed = true;
  while (changed) {
    changed = drainDerivationWorklist(derivCtx);
    if (worklist.workstationsDirty) {
      worklist.workstationsDirty = false;
      rebuildWorkstations(index, world, state, worklist);
      changed = true;
    }
    changed = drainRecipeWorklist({ index, world, state, worklist, tools, allowBooks }) || changed;

    if (!changed && tools && worklist.powerDirty) {
      changed = stepClosurePowerOrWorkstations(refs, tools);
    }

    const settled = !(changed || hasPendingClosureWork(worklist, tools));
    if (settled && skillEngine && worklist.skillsDirty) {
      changed = stepClosureSkills({ refs, skillEngine, skillView });
    } else if (hasPendingClosureWork(worklist, tools)) {
      changed = true;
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
  const duration = recipeWorkDurationSeconds(index.registry, recipe, state.skills, stationBonus);
  return craftFuelIssues({
    registry: index.registry,
    index,
    recipe,
    durationGameSeconds: duration,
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
  const duration = recipeWorkDurationSeconds(index.registry, recipe, state.skills, stationBonus);
  if (!hasMachineEnergyCover(index, state, recipe.workstation, duration)) {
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
  const placedFurniture = new Set([...world.placedFurniture].filter((id) => !isClampingStation(id)));
  const placedFurnitureCounts = new Map([...world.placedFurnitureCounts].filter(([id]) => !isClampingStation(id)));
  const removableFurnitureCounts = new Map(
    [...world.removableFurnitureCounts].filter(([id]) => !isClampingStation(id)),
  );
  const conditionallyRemovableFurniture = world.conditionallyRemovableFurniture.filter(
    (entry) => !isClampingStation(entry.furniture),
  );
  return {
    ...world,
    placedFurniture,
    placedFurnitureCounts,
    removableFurnitureCounts,
    conditionallyRemovableFurniture,
  };
};

const furnitureYieldsPositivePlank = (
  registry: Registry,
  world: WorldSources,
  state: ClosureState,
  furnitureId: string,
): boolean => {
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
 * proves that guaranteed non-essential placements alone close physical `hand_saw` (preserved intact),
 * handheld hammering>=1, a concrete positive eligible non-essential furniture take-apart witness for `wooden_plank`,
 * and an independently craftable clamping `workbench` without relying on pre-existing clamping stations or
 * destructive salvage of `hand_saw`.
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

  const issues: CapabilityDiagnostic[] = [];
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
  const clampingStationOk =
    benchState.craftableEntities.has('workbench') &&
    benchState.workstations.has('workbench') &&
    (benchState.workstationQualities.get('clamping') ?? 0) >= 1;
  if (!clampingStationOk) {
    issues.push({
      code: 'holdout-floor-workbench',
      path: '.asks',
      message:
        'Holdout guaranteed structural floor cannot independently craft a clamping workbench without pre-existing clamping stations or random loot',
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
 * Production Holdout zero-book core progression proof (`tagged-core-with-witness`):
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

// ---- Source / sink compatibility lints ----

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

interface SinkContext {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly recipeInputItems: ReadonlySet<string>;
  readonly usedToolQualityMinLevel: ReadonlyMap<string, number>;
  readonly reachableLiquidsConsumed: ReadonlySet<string>;
  readonly reachableVehicleMounts: ReadonlySet<string>;
  readonly reachableVehicleAddonFloors: ReadonlySet<string>;
  readonly hasSocketedFurniture: boolean;
  readonly allFurniture: ReadonlySet<string>;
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
  usedToolQualityMinLevel: Map<string, number>,
  reachableLiquidsConsumed: Set<string>,
): void => {
  for (const [q, level] of Object.entries(def.unpack?.qualities ?? {})) {
    noteMinQualityLevel(usedToolQualityMinLevel, q, level);
  }
  for (const [q, level] of Object.entries(def.disassembly?.qualities ?? {})) {
    noteMinQualityLevel(usedToolQualityMinLevel, q, level);
  }
  for (const row of def.disassembly?.yields ?? []) {
    noteToolModifierMinLevel(usedToolQualityMinLevel, row.toolModifier);
  }
  noteToolModifierMinLevel(usedToolQualityMinLevel, def.disassembly?.liquidRecovery?.toolModifier);
  noteToolModifierMinLevel(usedToolQualityMinLevel, def.salvageLiquidRecovery?.toolModifier);
  for (const liquid of def.light?.liquidFuel?.accepts ?? []) {
    reachableLiquidsConsumed.add(liquid);
  }
};

const collectItemSinks = (
  registry: Registry,
  reachableItems: ReadonlySet<string>,
  usedToolQualityMinLevel: Map<string, number>,
  reachableLiquidsConsumed: Set<string>,
): void => {
  for (const itemId of reachableItems) {
    const def = registry.items.get(itemId);
    if (def) {
      collectSingleItemSinks(def, usedToolQualityMinLevel, reachableLiquidsConsumed);
    }
  }
};

const collectFurnitureQualities = (
  index: StaticReachabilityIndex,
  furnitureId: string,
  def: FurnitureDef,
  usedToolQualityMinLevel: Map<string, number>,
): void => {
  for (const [q, level] of Object.entries(def.takeApart?.yield?.qualities ?? {})) {
    noteMinQualityLevel(usedToolQualityMinLevel, q, level);
  }
  for (const row of def.takeApart?.yield?.yields ?? []) {
    noteToolModifierMinLevel(usedToolQualityMinLevel, row.toolModifier);
  }
  for (const slot of index.partBlueprintByFurniture.get(furnitureId)?.slots ?? []) {
    for (const [q, level] of Object.entries(slot.service.qualities)) {
      noteMinQualityLevel(usedToolQualityMinLevel, q, level);
    }
  }
  for (const method of Object.values(def.door?.methods ?? {})) {
    noteMinQualityLevel(usedToolQualityMinLevel, method.quality, method.level);
  }
};

const collectBoardingAndActorSinks = (
  registry: Registry,
  world: WorldSources,
  usedToolQualityMinLevel: Map<string, number>,
): void => {
  for (const boardingId of world.placedBoardings) {
    const work = registry.boardings.get(boardingId)?.takeApart;
    for (const [q, level] of Object.entries(work?.qualities ?? {})) {
      noteMinQualityLevel(usedToolQualityMinLevel, q, level);
    }
    for (const row of work?.yields ?? []) {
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
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly reachableLiquidsConsumed: Set<string>;
}): boolean => {
  const { index, world, allFurniture, usedToolQualityMinLevel, reachableLiquidsConsumed } = params;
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
    collectFurnitureQualities(index, furnitureId, def, usedToolQualityMinLevel);
  }
  collectBoardingAndActorSinks(registry, world, usedToolQualityMinLevel);
  return hasSocketedFurniture;
};

const collectVacantVehicleMounts = (
  blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>,
  gone: ReadonlySet<string>,
  mounts: Set<string>,
  usedToolQualityMinLevel: Map<string, number>,
): void => {
  for (const fitting of blueprint.fittings) {
    if (!(gone.has(fitting.id) && fitting.service)) {
      continue;
    }
    mounts.add(fitting.service.mount);
    for (const [q, level] of Object.entries(fitting.service.qualities)) {
      noteMinQualityLevel(usedToolQualityMinLevel, q, level);
    }
  }
};

const collectPresentVehicleParts = (params: {
  readonly registry: Registry;
  readonly plan: ReturnType<typeof vehicleFittingPlan>;
  readonly addonFloors: Set<string>;
  readonly reachableLiquidsConsumed: Set<string>;
  readonly usedToolQualityMinLevel: Map<string, number>;
}): void => {
  const { registry, plan, addonFloors, reachableLiquidsConsumed, usedToolQualityMinLevel } = params;
  for (const fitting of plan) {
    const partDef = registry.items.get(fitting.part)?.vehicle;
    for (const cap of partDef?.capabilities ?? []) {
      addonFloors.add(cap);
    }
    if (partDef?.engine?.fuel !== undefined) {
      reachableLiquidsConsumed.add(partDef.engine.fuel);
    }
    if (fitting.removable) {
      for (const [q, level] of fitting.qualities) {
        noteMinQualityLevel(usedToolQualityMinLevel, q, level);
      }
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
      if (fitting.serviceMount !== undefined) {
        mounts.add(fitting.serviceMount);
      }
      progressed = true;
    }
  }
};

/**
 * Gathers ONLY operationally serviceable vehicle mounts (vacant `fitting.service` sites or removable occupied
 * `fitting.service` sites) and addon floor capabilities from present fittings.
 */
const collectVehicleSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly availableQualities: ReadonlyMap<string, TopTwoTracker>;
  readonly usedToolQualityMinLevel: Map<string, number>;
  readonly reachableLiquidsConsumed: Set<string>;
}): { readonly mounts: Set<string>; readonly addonFloors: Set<string> } => {
  const { index, world, availableQualities, usedToolQualityMinLevel, reachableLiquidsConsumed } = params;
  const { registry } = index;
  const mounts = new Set<string>();
  const addonFloors = new Set<string>();

  for (const vehicle of world.vehicles) {
    const blueprint = registry.vehicleBlueprints.get(vehicle.blueprint);
    if (!blueprint) {
      continue;
    }
    const plan = vehicleFittingPlan(registry, vehicle.blueprint, vehicle.removed);
    collectVacantVehicleMounts(blueprint, new Set(vehicle.removed ?? []), mounts, usedToolQualityMinLevel);
    collectPresentVehicleParts({ registry, plan, addonFloors, reachableLiquidsConsumed, usedToolQualityMinLevel });
    peelServiceableVehicleMounts(plan, availableQualities, mounts);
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
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly executableRecipeIds: ReadonlySet<string>;
  readonly recipes: readonly RecipeDef[];
}): SinkContext => {
  const {
    index,
    world,
    reachableItems,
    craftableEntities,
    craftableItems,
    operationalMachines,
    executableRecipeIds,
    recipes,
  } = params;
  const recipeInputItems = new Set<string>();
  const usedToolQualityMinLevel = new Map<string, number>();
  const reachableLiquidsConsumed = new Set<string>();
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
  collectItemSinks(index.registry, reachableItems, usedToolQualityMinLevel, reachableLiquidsConsumed);
  const hasSocketedFurniture = collectWorldFurnitureAndActorSinks({
    index,
    world,
    allFurniture,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
  });
  const { mounts, addonFloors } = collectVehicleSinks({
    index,
    world,
    availableQualities,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
  });

  return {
    index,
    world,
    reachableItems,
    craftableItems,
    executableRecipeIds,
    recipeInputItems,
    usedToolQualityMinLevel,
    reachableLiquidsConsumed,
    reachableVehicleMounts: mounts,
    reachableVehicleAddonFloors: addonFloors,
    hasSocketedFurniture,
    allFurniture,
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

const hasVesselSink = (vessel: NonNullable<ItemDef['vessel']>, sink: SinkContext): boolean => {
  const filledSink =
    vessel.initialContents.kind === 'filled' && sink.reachableLiquidsConsumed.has(vessel.initialContents.liquid);
  const pourSink =
    Boolean(vessel.pour) &&
    (vessel.accepts === 'any'
      ? sink.reachableLiquidsConsumed.size > 0
      : vessel.accepts.some((l) => sink.reachableLiquidsConsumed.has(l)));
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
  if ((index.furnitureAcceptingPart.get(def.id) ?? []).some((furniture) => sink.allFurniture.has(furniture))) {
    return true;
  }
  if (def.vehicle) {
    if (def.vehicle.addon) {
      return sink.reachableVehicleAddonFloors.has(def.vehicle.addon.requires);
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
  const qualitiesOk = (required: Readonly<Record<string, number>> | undefined): boolean => {
    if (!required) {
      return true;
    }
    return Object.entries(required).every(
      ([q, lvl]) => topTwoExcluding(sink.availableQualities, q, excludeOwner) >= lvl,
    );
  };
  if (def.unpack !== undefined && qualitiesOk(def.unpack.qualities)) {
    return true;
  }
  return def.disassembly !== undefined && qualitiesOk(def.disassembly.qualities);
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

const filterExecutableSinkRecipes = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipes: readonly RecipeDef[];
  readonly rawExecutable: ReadonlySet<string>;
  readonly targetState: {
    readonly items: ReadonlySet<string>;
    readonly craftableEntities: ReadonlySet<string>;
    readonly craftableBlocks: ReadonlySet<string>;
  };
}): Set<string> => {
  const { index, world, recipes, rawExecutable, targetState } = params;
  const executableRecipeIds = new Set<string>();
  for (const recipe of recipes) {
    if (!rawExecutable.has(recipe.id)) {
      continue;
    }
    if (
      isRepairRecipe(recipe) &&
      !repairHasDamageOrWearPath({
        index,
        world,
        state: targetState,
        replenishingItems: world.replenishingItems,
        recipe,
      })
    ) {
      continue;
    }
    executableRecipeIds.add(recipe.id);
  }
  return executableRecipeIds;
};

/**
 * Verifies that every reachable/spawnable non-passive item has at least one operationally accessible compatible sink
 * (executable recipe input, accessible recovery, usable capability, matching lock/firearm/device/housing/serviceable
 * vehicle host/sufficient-level quality/consumed liquid).
 */
export const checkSourceSinkLints = (
  registry: Registry,
  result: {
    readonly world: WorldSources;
    readonly toolReachable: ReadonlySet<string>;
    readonly craftableEntities: ReadonlySet<string>;
    readonly craftableBlocks?: ReadonlySet<string> | undefined;
    readonly craftableItems?: ReadonlySet<string> | undefined;
    readonly operationalMachines?: ReadonlySet<string> | undefined;
    readonly executableRecipes?: ReadonlySet<string> | undefined;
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
  const executableRecipeIds = filterExecutableSinkRecipes({
    index,
    world: result.world,
    recipes,
    rawExecutable: result.executableRecipes ?? new Set(recipes.map(({ id }) => id)),
    targetState: {
      items: result.toolReachable,
      craftableEntities: result.craftableEntities,
      craftableBlocks: result.craftableBlocks ?? new Set<string>(),
    },
  });

  const sink = buildSinkContext({
    index,
    world: result.world,
    reachableItems: result.toolReachable,
    craftableEntities: result.craftableEntities,
    craftableItems,
    operationalMachines: result.operationalMachines ?? new Set<string>(),
    executableRecipeIds,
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
