// Static runtime-faithful reachability solver, Holdout structural floor check,
// zero-book core progression proof, and source/sink compatibility lints.

import { claimed } from './capabilities.ts';
import { practiceForNextLevel } from './character.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import { disassemblyOutputs, pieceDisassemblyOutputs } from './disassembly.ts';
import { isMachine } from './machineWork.ts';
import { magazineSpec } from './magazine.ts';
import {
  buildStaticIndex,
  type StaticReachabilityIndex,
  spentCaseId,
  vehicleFittingPlan,
} from './reachabilityIndex.ts';
import {
  craftFuelIssues,
  evaluatePowerState,
  heatAvailable,
  type PowerEvaluation,
  recipeWorkDurationSeconds,
} from './reachabilityPower.ts';
import { extractGuaranteedComposedSite, extractWorldSources, type WorldSources } from './reachabilityWorld.ts';
import type { RegistryReadMemo } from './registryReads.ts';
import type { ComposedSiteDef } from './schema/scenarios.ts';
import type { StartDef } from './schema/starts.ts';
import { SKILL_LEVEL_MAX, SKILL_LEVEL_MIN } from './skillLevels.ts';
import { craftingActivityTier } from './skillTraining.ts';
import { startSkills } from './startState.ts';
import type { CompiledTemplate } from './templates.ts';
import { gameSecondsToMinutes } from './time.ts';

const MAX_TOOL_QUALITY_LEVEL = 5;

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
): void => {
  const { owner, level, multipleCopies = false } = entry;
  if (level <= 0) {
    return;
  }
  let tracker = map.get(quality);
  if (!tracker) {
    tracker = { bestOwner: owner, bestLevel: level, secondLevel: multipleCopies ? level : 0 };
    map.set(quality, tracker);
    return;
  }
  if (tracker.bestOwner === owner) {
    tracker.bestLevel = Math.max(tracker.bestLevel, level);
    if (multipleCopies) {
      tracker.secondLevel = Math.max(tracker.secondLevel, level);
    }
    return;
  }
  if (level > tracker.bestLevel) {
    tracker.secondLevel = tracker.bestLevel;
    tracker.bestLevel = level;
    tracker.bestOwner = owner;
  } else if (level > tracker.secondLevel) {
    tracker.secondLevel = level;
  }
};

const topTwoExcluding = (map: ReadonlyMap<string, TopTwoTracker>, quality: string, excludeOwner?: string): number => {
  const tracker = map.get(quality);
  if (!tracker) {
    return 0;
  }
  return excludeOwner !== undefined && tracker.bestOwner === excludeOwner ? tracker.secondLevel : tracker.bestLevel;
};

interface ClosureState {
  readonly items: Set<string>;
  readonly freshlyProducedItems: Set<string>;
  readonly soleHousingSource: Map<string, string>;
  readonly filledLiquids: Set<string>;
  readonly maxConsumableFill: Map<string, number>;
  readonly cartridges: Set<string>;
  readonly craftableEntities: Set<string>;
  readonly craftableBlocks: Set<string>;
  readonly craftableItems: Set<string>;
  readonly knowledge: Set<string>;
  readonly skills: Map<string, number>;
  readonly workstations: Set<string>;
  readonly unpoweredWorkstations: Set<string>;
  readonly workstationQualities: Map<string, number>;
  readonly workstationBonuses: Map<string, number>;
  readonly handheldTopTwo: Map<string, TopTwoTracker>;
  readonly workstationTopTwo: Map<string, TopTwoTracker>;
  power: PowerEvaluation;
  hasIgniter: boolean;
  hasPowerCable: boolean;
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

const applyCraftOrRecoveryFills = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  itemId: string,
  def: ItemDef,
): void => {
  const liquid = index.initialLiquidByVessel.get(itemId);
  if (liquid !== undefined) {
    state.filledLiquids.add(liquid);
  }
  if (def.consumable) {
    state.maxConsumableFill.set(itemId, Math.max(state.maxConsumableFill.get(itemId) ?? 0, def.consumable.capacity));
  }
};

const recordItemCapabilities = (state: ClosureState, itemId: string, def: ItemDef, allowBooks: boolean): void => {
  if (def.igniter !== undefined) {
    state.hasIgniter = true;
  }
  if (def.cable !== undefined) {
    state.hasPowerCable = true;
  }
  if (def.ammo !== undefined) {
    state.cartridges.add(itemId);
  }
  if (allowBooks && def.book) {
    for (const recipeId of def.book.recipes) {
      state.knowledge.add(recipeId);
    }
  }
  for (const [quality, level] of Object.entries(def.tool?.qualities ?? {})) {
    recordTopTwo(state.handheldTopTwo, quality, { owner: itemId, level });
  }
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

const addItemToState = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  itemId: string,
  options: {
    readonly allowBooks: boolean;
    readonly fromCraftOrRecovery?: boolean;
    readonly housingOwner?: string | undefined;
  },
): boolean => {
  const def = index.registry.items.get(itemId);
  const sourceWidened = noteItemHousingSource(state, itemId, options.housingOwner);
  if (state.items.has(itemId)) {
    if (!options.fromCraftOrRecovery || state.freshlyProducedItems.has(itemId)) {
      return sourceWidened;
    }
    state.freshlyProducedItems.add(itemId);
    if (def) {
      applyCraftOrRecoveryFills(index, state, itemId, def);
    }
    return true;
  }
  state.items.add(itemId);
  if (options.fromCraftOrRecovery) {
    state.freshlyProducedItems.add(itemId);
  }
  if (!def) {
    return true;
  }
  if (options.fromCraftOrRecovery) {
    applyCraftOrRecoveryFills(index, state, itemId, def);
  }
  recordItemCapabilities(state, itemId, def, options.allowBooks);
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

const rebuildWorkstations = (registry: Registry, world: WorldSources, state: ClosureState): void => {
  state.workstations.clear();
  state.unpoweredWorkstations.clear();
  state.workstationQualities.clear();
  state.workstationBonuses.clear();
  state.workstationTopTwo.clear();

  const seen = new Set<string>();
  const register = (furnitureId: string, multipleCopies: boolean) => {
    const def = registry.furniture.get(furnitureId);
    if (!def?.workstation) {
      return;
    }
    if (isMachine(def) && !state.power.operationalMachines.has(furnitureId)) {
      return;
    }
    if (seen.has(furnitureId) && !multipleCopies) {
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
  // Keep any non-powered placed workstations that were recorded directly (e.g., fixed stations in structural floor).
  for (const stationId of world.workstations) {
    state.workstations.add(stationId);
    state.unpoweredWorkstations.add(stationId);
  }
  for (const [quality, level] of world.workstationQualities) {
    state.workstationQualities.set(quality, Math.max(state.workstationQualities.get(quality) ?? 0, level));
    recordTopTwo(state.workstationTopTwo, quality, {
      owner: `~world-station:${quality}`,
      level,
      multipleCopies: true,
    });
  }
  for (const [stationId, bonus] of world.workstationBonuses) {
    state.workstationBonuses.set(stationId, Math.max(state.workstationBonuses.get(stationId) ?? 0, bonus));
  }
};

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

const canExecuteRecipe = (
  index: StaticReachabilityIndex,
  recipe: RecipeDef,
  state: ClosureState,
  tools: boolean,
): boolean => {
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
  readonly tools: boolean;
  readonly allowBooks: boolean;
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

const propagateItemDisassembly = (
  ctx: DerivationCtx,
  itemId: string,
  def: ItemDef,
  add: (id: string | undefined) => void,
): void => {
  const { index, state, tools } = ctx;
  const { disassembly } = def;
  if (!disassembly || (tools && !recoveryQualitiesMet(state, disassembly.qualities, { item: itemId }))) {
    return;
  }
  const skillLevel = claimed(index.registry.skills, disassembly.skill)
    ? (state.skills.get(disassembly.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const toolLevel = tools
    ? (quality: string) => handheldLevelForModifier(state, quality, itemId)
    : () => MAX_TOOL_QUALITY_LEVEL;
  for (const output of disassemblyOutputs(def, skillLevel, toolLevel, 'disassembly')) {
    add(output.item);
  }
};

const propagateSingleItemDerivation = (
  ctx: DerivationCtx,
  itemId: string,
  add: (id: string | undefined) => void,
): void => {
  const { index, state, tools } = ctx;
  const def = index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  add(def.serving?.empty);
  add(def.packaging?.holder);
  if (state.freshlyProducedItems.has(itemId)) {
    for (const fitted of index.defaultFittedByItem.get(itemId) ?? []) {
      add(fitted.item);
    }
    add(def.consumableSlot?.comesWith);
  }
  if (def.unpack && (!tools || recoveryQualitiesMet(state, def.unpack.qualities, { item: itemId }))) {
    add(def.unpack.item);
  }
  for (const output of def.salvage ?? []) {
    add(output.item);
  }
  propagateItemDisassembly(ctx, itemId, def, add);
};

const propagateSpentCases = (ctx: DerivationCtx, add: (id: string | undefined) => void): void => {
  const { index, state } = ctx;
  for (const [calibre, firearms] of index.firearmsByCalibre) {
    if (!firearms.some((gun) => state.items.has(gun))) {
      continue;
    }
    const matchingAmmo = index.ammoByCalibre.get(calibre) ?? [];
    if (matchingAmmo.some((ammo) => state.cartridges.has(ammo) || state.items.has(ammo))) {
      add(spentCaseId(calibre));
    }
  }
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
  const isNonBodyDoor = Boolean(def.door && !(def.shape && def.container));
  if (!isNonBodyDoor && def.ruin) {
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

const propagateBoardingDerivations = (ctx: DerivationCtx, add: (id: string | undefined) => void): void => {
  const { index, world, state, tools } = ctx;
  const { registry } = index;
  for (const boardingId of world.placedBoardings) {
    const work = registry.boardings.get(boardingId)?.takeApart;
    if (!work || (tools && !recoveryQualitiesMet(state, work.qualities))) {
      continue;
    }
    const skillLevel = claimed(registry.skills, work.skill)
      ? (state.skills.get(work.skill) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
    const toolLevels = collectYieldToolLevels(state, work.yields, tools);
    for (const output of pieceDisassemblyOutputs(work, skillLevel, toolLevels)) {
      add(output.item);
    }
  }
};

const propagateBlockDerivations = (ctx: DerivationCtx, add: (id: string | undefined) => void): void => {
  const { index, world, state } = ctx;
  const canBurn = state.hasIgniter || world.hasFires;
  for (const blockId of new Set([...world.placedBlocks, ...state.craftableBlocks])) {
    const recovery = index.blockRecovery.get(blockId);
    if (!recovery) {
      continue;
    }
    for (const item of recovery.directYields) {
      add(item);
    }
    if (canBurn) {
      for (const item of recovery.burnYields) {
        add(item);
      }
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
      const blocked = plan.some((other) => !peeled.has(other.id) && other.supportedBy.includes(fitting.id));
      if (blocked) {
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

const propagateDerivations = (ctx: DerivationCtx): boolean => {
  const { index, world, state, allowBooks } = ctx;
  let changed = false;
  const add = (id: string | undefined, housingOwner?: string) => {
    if (id !== undefined && addItemToState(index, state, id, { allowBooks, fromCraftOrRecovery: true, housingOwner })) {
      changed = true;
    }
  };
  for (const itemId of [...state.items]) {
    propagateSingleItemDerivation(ctx, itemId, add);
  }
  propagateSpentCases(ctx, add);
  for (const furnitureId of new Set([...world.placedFurniture, ...state.craftableEntities])) {
    propagateSingleFurnitureDerivation(ctx, furnitureId, add);
  }
  propagateBoardingDerivations(ctx, add);
  propagateBlockDerivations(ctx, add);
  for (const vehicle of world.vehicles) {
    propagateSingleVehiclePeeling(ctx, vehicle, add);
  }
  return changed;
};

// ---- Bounded finite vs repeatable skill progression ----

const thresholdForLevel = (registry: Registry, level: number): number => {
  if (claimed(registry.skillProgression, 'progression') === undefined) {
    return 10 * (level + 1);
  }
  return practiceForNextLevel(registry, level);
};

const propagateReplenishingItem = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  itemId: string,
  add: (id: string | undefined) => void,
): void => {
  const { registry } = index;
  const def = registry.items.get(itemId);
  if (!def) {
    return;
  }
  add(def.serving?.empty);
  add(def.packaging?.holder);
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
  if (def.disassembly && recoveryQualitiesMet(state, def.disassembly.qualities, { item: itemId })) {
    const skillLevel = claimed(registry.skills, def.disassembly.skill)
      ? (state.skills.get(def.disassembly.skill) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
    const toolLevel = (quality: string) => handheldLevelForModifier(state, quality, itemId);
    for (const output of disassemblyOutputs(def, skillLevel, toolLevel, 'disassembly')) {
      add(output.item);
    }
  }
};

const stepReplenishingSpentCases = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  items: ReadonlySet<string>,
  add: (id: string | undefined) => void,
): void => {
  for (const [calibre, firearms] of index.firearmsByCalibre) {
    const hasGun = firearms.some((gun) => state.items.has(gun));
    const hasAmmo = (index.ammoByCalibre.get(calibre) ?? []).some((ammo) => items.has(ammo));
    if (hasGun && hasAmmo) {
      add(spentCaseId(calibre));
    }
  }
};

const computeReplenishingPool = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  executableRecipes: readonly RecipeDef[],
): { readonly items: Set<string>; readonly liquids: Set<string> } => {
  const items = new Set<string>(world.replenishingItems);
  const liquids = new Set<string>();
  const syncLiquid = (itemId: string) => {
    const liquid = index.initialLiquidByVessel.get(itemId);
    if (liquid !== undefined) {
      liquids.add(liquid);
    }
  };
  for (const id of items) {
    syncLiquid(id);
  }
  let changed = true;
  const add = (id: string | undefined) => {
    if (id !== undefined && state.items.has(id) && !items.has(id)) {
      items.add(id);
      syncLiquid(id);
      changed = true;
    }
  };
  while (changed) {
    changed = false;
    for (const id of [...items]) {
      propagateReplenishingItem(index, state, id, add);
    }
    stepReplenishingSpentCases(index, state, items, add);
    for (const recipe of executableRecipes) {
      if (recipe.kind !== 'repair' && 'item' in recipe.result && inputsReady(recipe, items, liquids)) {
        add(recipe.result.item);
      }
    }
  }
  return { items, liquids };
};

const hasRecurringAttachmentWear = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  replenishingItems: ReadonlySet<string>,
  itemId: string,
): boolean => {
  const hosts = index.firearmsAcceptingAttachment.get(itemId) ?? [];
  return hosts.some((gun) => {
    if (!state.items.has(gun)) {
      return false;
    }
    const calibre = index.firearmCalibre.get(gun);
    return (
      calibre !== undefined && (index.ammoByCalibre.get(calibre) ?? []).some((ammo) => replenishingItems.has(ammo))
    );
  });
};

const hasRecurringItemRepairWear = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  options: { readonly replenishingItems: ReadonlySet<string>; readonly itemId: string },
): boolean => {
  const def = index.registry.items.get(options.itemId);
  if (!def) {
    return false;
  }
  if ((def.weapon?.melee.wearPerHit ?? 0) > 0 && (world.hasActors || world.hasSolidWorld)) {
    return true;
  }
  if ((def.wearable?.wearPerDamage ?? 0) > 0 && world.hasHostileActors) {
    return true;
  }
  if ((def.firearmAttachmentEffects?.wearPerShot ?? 0) > 0) {
    return hasRecurringAttachmentWear(index, state, options.replenishingItems, def.id);
  }
  return false;
};

const hasRecurringRepairWear = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): boolean => {
  const { index, world, state, replenishingItems, recipe } = params;
  if (recipe.repair?.entity !== undefined) {
    const present =
      world.placedFurniture.has(recipe.repair.entity) || state.craftableEntities.has(recipe.repair.entity);
    return present && (world.hasHostileActors || world.hasSolidWorld);
  }
  if (recipe.repair?.block !== undefined) {
    const present = world.placedBlocks.has(recipe.repair.block) || state.craftableBlocks.has(recipe.repair.block);
    return present && world.hasSolidWorld;
  }
  if (!('item' in recipe.result)) {
    return false;
  }
  return hasRecurringItemRepairWear(index, world, state, { replenishingItems, itemId: recipe.result.item });
};

interface FiniteRoleActivity {
  readonly tier: number;
  readonly practice: number;
  readonly consumes: readonly (readonly [item: string, count: number])[];
  readonly produces?: readonly [item: string, count: number] | undefined;
  readonly maxRuns?: number | undefined;
}

const addSingleFiniteFurnitureYield = (
  registry: Registry,
  state: ClosureState,
  entry: { readonly furnitureId: string; readonly count: number },
  add: (item: string, count: number) => void,
): void => {
  const { furnitureId, count } = entry;
  const def = registry.furniture.get(furnitureId);
  if (!def) {
    return;
  }
  const isNonBodyDoor = Boolean(def.door && !(def.shape && def.container));
  if (!isNonBodyDoor && def.ruin) {
    for (const drop of def.ruin.debris) {
      add(drop.item, drop.count * count);
    }
  }
  if (def.window) {
    add(def.window.shards.item, def.window.shards.count * count);
  }
  const yieldWork = def.takeApart?.yield;
  if (
    !(
      yieldWork && recoveryQualitiesMet(state, yieldWork.qualities, count >= 2 ? undefined : { furniture: furnitureId })
    )
  ) {
    return;
  }
  const skillLevel = claimed(registry.skills, yieldWork.skill)
    ? (state.skills.get(yieldWork.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const toolLevels = collectYieldToolLevels(state, yieldWork.yields, true);
  for (const output of pieceDisassemblyOutputs(yieldWork, skillLevel, toolLevels)) {
    add(output.item, output.count * count);
  }
};

const addFiniteFurnitureYields = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
  add: (item: string, count: number) => void,
): void => {
  for (const [furnitureId, count] of world.placedFurnitureCounts) {
    addSingleFiniteFurnitureYield(index.registry, state, { furnitureId, count }, add);
  }
};

const seedFiniteInventory = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: ClosureState,
): Map<string, number> => {
  const pool = new Map<string, number>();
  const add = (item: string, count: number) => {
    if (count <= 0) {
      return;
    }
    const prev = pool.get(item) ?? 0;
    pool.set(item, prev === Number.POSITIVE_INFINITY ? prev : Math.min(1_000_000, prev + count));
  };
  for (const [item, cap] of world.finiteItemCaps) {
    add(item, cap);
  }
  addFiniteFurnitureYields(index, world, state, add);
  for (const vehicle of world.vehicles) {
    for (const fitting of vehicleFittingPlan(index.registry, vehicle.blueprint, vehicle.removed)) {
      if (fitting.removable) {
        add(fitting.part, vehicle.count);
      }
    }
  }
  for (const item of state.items) {
    if (!pool.has(item)) {
      add(item, world.replenishingItems.has(item) ? Number.POSITIVE_INFINITY : 1);
    }
  }
  return pool;
};

const maxAffordableRuns = (
  activity: FiniteRoleActivity,
  remaining: ReadonlyMap<string, number>,
  usedRuns: number,
): number => {
  let affordable = activity.maxRuns === undefined ? Number.POSITIVE_INFINITY : activity.maxRuns - usedRuns;
  for (const [item, count] of activity.consumes) {
    const have = remaining.get(item) ?? 0;
    const runs = have === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.floor(have / count);
    if (runs < affordable) {
      affordable = runs;
    }
  }
  return affordable;
};

const pickBestFiniteActivity = (params: {
  readonly activities: readonly FiniteRoleActivity[];
  readonly level: number;
  readonly remaining: ReadonlyMap<string, number>;
  readonly runsUsed: readonly number[];
}): number => {
  const { activities, level, remaining, runsUsed } = params;
  let bestIndex = -1;
  let bestScore = -1;
  for (const [i, activity] of activities.entries()) {
    if (activity.tier <= level || activity.practice <= 0) {
      continue;
    }
    if (maxAffordableRuns(activity, remaining, runsUsed[i]!) < 1) {
      continue;
    }
    const totalConsumed = activity.consumes.reduce((sum, [, count]) => sum + count, 0);
    const score = totalConsumed > 0 ? activity.practice / totalConsumed : Number.POSITIVE_INFINITY;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  return bestIndex;
};

const applyFiniteActivityRuns = (chosen: FiniteRoleActivity, runs: number, remaining: Map<string, number>): void => {
  for (const [item, count] of chosen.consumes) {
    const have = remaining.get(item) ?? 0;
    if (have !== Number.POSITIVE_INFINITY) {
      remaining.set(item, have - count * runs);
    }
  }
  if (chosen.produces) {
    const [outItem, outCount] = chosen.produces;
    const have = remaining.get(outItem) ?? 0;
    if (have !== Number.POSITIVE_INFINITY) {
      remaining.set(outItem, Math.min(1_000_000, have + outCount * runs));
    }
  }
};

const evaluateRoleLevel = (params: {
  readonly registry: Registry;
  readonly startLevel: number;
  readonly repeatableTier: number;
  readonly finiteActivities: readonly FiniteRoleActivity[];
  readonly basePool: ReadonlyMap<string, number>;
}): number => {
  const { registry, startLevel, repeatableTier, finiteActivities, basePool } = params;
  let level = startLevel;
  let bankedPractice = 0;
  const remaining = new Map(basePool);
  const runsUsed = finiteActivities.map(() => 0);

  while (level < SKILL_LEVEL_MAX) {
    if (repeatableTier > level) {
      level += 1;
      bankedPractice = 0;
      continue;
    }
    const needed = thresholdForLevel(registry, level);
    while (bankedPractice < needed) {
      const bestIndex = pickBestFiniteActivity({ activities: finiteActivities, level, remaining, runsUsed });
      if (bestIndex < 0) {
        break;
      }
      const chosen = finiteActivities[bestIndex]!;
      const affordable = maxAffordableRuns(chosen, remaining, runsUsed[bestIndex]!);
      const runs = Math.min(affordable, Math.ceil((needed - bankedPractice) / chosen.practice));
      if (runs <= 0 || !Number.isFinite(runs)) {
        break;
      }
      applyFiniteActivityRuns(chosen, runs, remaining);
      runsUsed[bestIndex] = runsUsed[bestIndex]! + runs;
      bankedPractice += chosen.practice * runs;
    }
    if (bankedPractice < needed) {
      break;
    }
    bankedPractice -= needed;
    level += 1;
  }
  return level;
};

interface SkillActivityCollector {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly raiseRepeat: (role: string, tier: number) => void;
  readonly pushFinite: (role: string, activity: FiniteRoleActivity) => void;
}

const collectMatchingAmmoForGuns = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  guns: readonly string[],
): Set<string> => {
  const matchingAmmo = new Set<string>();
  for (const gun of guns) {
    const calibre = index.firearmCalibre.get(gun);
    if (calibre === undefined) {
      continue;
    }
    for (const ammo of index.ammoByCalibre.get(calibre) ?? []) {
      if (state.cartridges.has(ammo) || state.items.has(ammo)) {
        matchingAmmo.add(ammo);
      }
    }
  }
  return matchingAmmo;
};

const addGunAmmoActivities = (
  collector: SkillActivityCollector,
  role: string,
  matchingAmmo: ReadonlySet<string>,
  acts:
    | Readonly<Record<string, { readonly tier?: number | undefined; readonly practice?: number | undefined }>>
    | undefined,
): void => {
  if (matchingAmmo.size === 0) {
    return;
  }
  const { world, replenishingItems, raiseRepeat, pushFinite } = collector;
  const shotTier = acts?.shot?.tier ?? SKILL_LEVEL_MAX;
  const hitTier = acts?.hit?.tier ?? SKILL_LEVEL_MAX;
  if ([...matchingAmmo].some((ammo) => replenishingItems.has(ammo))) {
    raiseRepeat(role, shotTier);
    if (world.hasActors) {
      raiseRepeat(role, hitTier);
    }
    return;
  }
  const shotPractice = acts?.shot?.practice ?? 0;
  const hitPractice = world.hasActors ? (acts?.hit?.practice ?? 0) : 0;
  if (shotPractice <= 0) {
    return;
  }
  const tier = Math.max(shotTier, hitPractice > 0 ? hitTier : 0);
  for (const ammo of matchingAmmo) {
    pushFinite(role, { tier, practice: shotPractice + hitPractice, consumes: [[ammo, 1]] });
  }
};

const addFirearmRoleActivities = (collector: SkillActivityCollector): void => {
  const { index, state, raiseRepeat } = collector;
  const { registry } = index;

  const firearmsSkill = claimed(registry.skills, 'firearmsCombat');
  const reachableFirearms = [...index.firearmCalibre.keys()].filter((gun) => state.items.has(gun));
  if (firearmsSkill && reachableFirearms.length > 0) {
    const acts = firearmsSkill.training?.activities;
    raiseRepeat('firearmsCombat', acts?.readying?.tier ?? SKILL_LEVEL_MAX);
    raiseRepeat('firearmsCombat', acts?.handling?.tier ?? SKILL_LEVEL_MAX);
    const hasFitAttachment = [...index.firearmsAcceptingAttachment.entries()].some(
      ([att, guns]) => state.items.has(att) && guns.some((gun) => state.items.has(gun)),
    );
    if (hasFitAttachment) {
      raiseRepeat('firearmsCombat', acts?.attachment?.tier ?? SKILL_LEVEL_MAX);
    }
    addGunAmmoActivities(
      collector,
      'firearmsCombat',
      collectMatchingAmmoForGuns(index, state, reachableFirearms),
      acts,
    );
  }

  const longGunSkill = claimed(registry.skills, 'longGunSteadiness');
  const reachableLongGuns = [...index.longGuns].filter((gun) => state.items.has(gun));
  if (longGunSkill && reachableLongGuns.length > 0) {
    const acts = longGunSkill.training?.activities;
    raiseRepeat('longGunSteadiness', acts?.acquisition?.tier ?? SKILL_LEVEL_MAX);
    raiseRepeat('longGunSteadiness', acts?.ads?.tier ?? SKILL_LEVEL_MAX);
    addGunAmmoActivities(
      collector,
      'longGunSteadiness',
      collectMatchingAmmoForGuns(index, state, reachableLongGuns),
      acts,
    );
  }
};

const addNonRecipeSkillActivities = (collector: SkillActivityCollector): void => {
  const { index, world, state, raiseRepeat } = collector;
  const { registry } = index;

  if (claimed(registry.skills, 'inventoryManagement') && state.items.size > 0) {
    raiseRepeat('inventoryManagement', SKILL_LEVEL_MAX);
  }

  const meleeActs = claimed(registry.skills, 'meleeCombat')?.training?.activities;
  if (claimed(registry.skills, 'meleeCombat')) {
    if (world.hasActors || world.hasSolidWorld) {
      raiseRepeat('meleeCombat', meleeActs?.hit?.tier ?? SKILL_LEVEL_MAX);
    }
    if (world.hasHostileActors) {
      raiseRepeat('meleeCombat', meleeActs?.block?.tier ?? SKILL_LEVEL_MAX);
    }
  }

  addFirearmRoleActivities(collector);
};

const finiteConsumesForRecipe = (
  index: StaticReachabilityIndex,
  state: ClosureState,
  replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  recipe: RecipeDef,
): [string, number][] => {
  const consumes: [string, number][] = [];
  for (const group of recipe.components) {
    const groupReplenishes = group.some((alt) =>
      'item' in alt ? replenishing.items.has(alt.item) : replenishing.liquids.has(alt.liquid),
    );
    if (groupReplenishes) {
      continue;
    }
    const reachableItem = group.find(
      (alt): alt is { item: string; count: number } => 'item' in alt && state.items.has(alt.item),
    );
    if (reachableItem) {
      consumes.push([reachableItem.item, reachableItem.count]);
      continue;
    }
    const reachableLiquid = group.find(
      (alt): alt is { liquid: string; volumeMicrolitres: number } =>
        'liquid' in alt && state.filledLiquids.has(alt.liquid),
    );
    const vessel = reachableLiquid
      ? (index.vesselsByInitialLiquid.get(reachableLiquid.liquid) ?? []).find((v) => state.items.has(v))
      : undefined;
    if (vessel) {
      consumes.push([vessel, 1]);
    }
  }
  return consumes;
};

const maxRepairRunsForRecipe = (
  world: WorldSources,
  recipe: RecipeDef,
  isRepair: boolean,
  repairRepeatable: boolean,
): number | undefined => {
  if (!isRepair || repairRepeatable) {
    return undefined;
  }
  if ('item' in recipe.result) {
    return Math.max(1, world.finiteItemCaps.get(recipe.result.item) ?? 1);
  }
  return 1;
};

const emitRecipeRoleActivities = (
  collector: SkillActivityCollector,
  roles: readonly (readonly [string, number])[],
  details: {
    readonly repeatable: boolean;
    readonly practice: number;
    readonly consumes: readonly (readonly [string, number])[];
    readonly produces?: readonly [string, number] | undefined;
    readonly maxRuns?: number | undefined;
  },
): void => {
  for (const [role, reqLevel] of roles) {
    const provider = claimed(collector.index.registry.skills, role);
    if (!provider) {
      continue;
    }
    const tier = craftingActivityTier(reqLevel, provider.training?.craftingTierOffset ?? 1);
    if (details.repeatable) {
      collector.raiseRepeat(role, tier);
    } else {
      collector.pushFinite(role, {
        tier,
        practice: details.practice,
        consumes: details.consumes,
        ...(details.produces ? { produces: details.produces } : {}),
        ...(details.maxRuns === undefined ? {} : { maxRuns: details.maxRuns }),
      });
    }
  }
};

const recordRecipeSkillActivities = (
  collector: SkillActivityCollector,
  replenishingLiquids: ReadonlySet<string>,
  recipe: RecipeDef,
): void => {
  const { index, world, state, replenishingItems } = collector;
  const roles = Object.entries(recipe.skills);
  if (roles.length === 0) {
    return;
  }
  const isRepair = recipe.kind === 'repair' || recipe.activation === 'sharpen';
  const inputsReplenish = inputsReady(recipe, replenishingItems, replenishingLiquids);
  const repairRepeatable = !isRepair || hasRecurringRepairWear({ index, world, state, replenishingItems, recipe });
  const repeatable = inputsReplenish && repairRepeatable;
  const consumes = repeatable
    ? []
    : finiteConsumesForRecipe(index, state, { items: replenishingItems, liquids: replenishingLiquids }, recipe);
  const produces: [string, number] | undefined =
    !isRepair && 'item' in recipe.result ? [recipe.result.item, recipe.result.count] : undefined;
  emitRecipeRoleActivities(collector, roles, {
    repeatable,
    practice: gameSecondsToMinutes(recipe.timeGameMinutes),
    consumes,
    produces,
    maxRuns: maxRepairRunsForRecipe(world, recipe, isRepair, repairRepeatable),
  });
};

const advanceBoundedSkills = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly recipes: readonly RecipeDef[];
  readonly startingSkills: ReadonlyMap<string, number>;
}): boolean => {
  const { index, world, state, recipes, startingSkills } = params;
  const { registry } = index;
  const executable = recipes.filter((recipe) => canExecuteRecipe(index, recipe, state, true));
  const { items: replenishingItems, liquids: replenishingLiquids } = computeReplenishingPool(
    index,
    world,
    state,
    executable,
  );
  const repeatableTierByRole = new Map<string, number>();
  const finiteByRole = new Map<string, FiniteRoleActivity[]>();
  const collector: SkillActivityCollector = {
    index,
    world,
    state,
    replenishingItems,
    raiseRepeat: (role, tier) => {
      repeatableTierByRole.set(role, Math.max(repeatableTierByRole.get(role) ?? 0, Math.min(SKILL_LEVEL_MAX, tier)));
    },
    pushFinite: (role, activity) => {
      const list = finiteByRole.get(role);
      if (list) {
        list.push(activity);
      } else {
        finiteByRole.set(role, [activity]);
      }
    },
  };

  addNonRecipeSkillActivities(collector);
  for (const recipe of executable) {
    recordRecipeSkillActivities(collector, replenishingLiquids, recipe);
  }

  const roles = new Set<string>([...repeatableTierByRole.keys(), ...finiteByRole.keys()]);
  if (roles.size === 0) {
    return false;
  }
  const basePool = finiteByRole.size > 0 ? seedFiniteInventory(index, world, state) : new Map<string, number>();
  let changed = false;
  for (const role of roles) {
    const startLevel = startingSkills.get(role) ?? SKILL_LEVEL_MIN;
    const nextLevel = Math.max(
      state.skills.get(role) ?? startLevel,
      evaluateRoleLevel({
        registry,
        startLevel,
        repeatableTier: repeatableTierByRole.get(role) ?? 0,
        finiteActivities: finiteByRole.get(role) ?? [],
        basePool,
      }),
    );
    if (nextLevel > (state.skills.get(role) ?? 0)) {
      state.skills.set(role, nextLevel);
      changed = true;
    }
  }
  return changed;
};

const createClosureState = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly known: ReadonlySet<string>;
  readonly startingSkills: ReadonlyMap<string, number>;
  readonly allowBooks: boolean;
}): ClosureState => {
  const { index, world, known, startingSkills, allowBooks } = params;
  const state: ClosureState = {
    items: new Set(),
    freshlyProducedItems: new Set(),
    soleHousingSource: new Map(),
    filledLiquids: new Set(world.filledLiquids),
    maxConsumableFill: new Map(world.maxConsumableFill),
    cartridges: new Set(world.startCartridges),
    craftableEntities: new Set(),
    craftableBlocks: new Set(),
    craftableItems: new Set(),
    knowledge: new Set(known),
    skills: new Map(startingSkills),
    workstations: new Set(),
    unpoweredWorkstations: new Set(),
    workstationQualities: new Map(),
    workstationBonuses: new Map(),
    handheldTopTwo: new Map(),
    workstationTopTwo: new Map(),
    power: {
      operationalMachines: new Set(),
      operationalChargers: new Set(),
      maxCoverGameSecondsByFurniture: new Map(),
    },
    hasIgniter: false,
    hasPowerCable: false,
  };
  for (const item of world.found) {
    addItemToState(index, state, item, { allowBooks });
  }
  for (const item of world.startCaseItems) {
    addItemToState(index, state, item, { allowBooks });
  }
  rebuildWorkstations(index.registry, world, state);
  return state;
};

const refreshSkillUnlocks = (registry: Registry, recipes: readonly RecipeDef[], state: ClosureState): boolean => {
  let changed = false;
  for (const recipe of recipes) {
    if (!recipe.skillUnlock || state.knowledge.has(recipe.id)) {
      continue;
    }
    const { skill, level } = recipe.skillUnlock;
    if (!claimed(registry.skills, skill) || (state.skills.get(skill) ?? 0) >= level) {
      state.knowledge.add(recipe.id);
      changed = true;
    }
  }
  return changed;
};

const rechargeReachableBatteries = (index: StaticReachabilityIndex, state: ClosureState): boolean => {
  if (state.power.operationalChargers.size === 0) {
    return false;
  }
  let changed = false;
  for (const itemId of state.items) {
    const def = index.registry.items.get(itemId);
    if (!def?.consumable?.rechargeable) {
      continue;
    }
    const chargers = index.chargersAcceptingCell.get(itemId) ?? [];
    if (!chargers.some((charger) => state.power.operationalChargers.has(charger))) {
      continue;
    }
    const prev = state.maxConsumableFill.get(itemId) ?? 0;
    if (def.consumable.capacity > prev) {
      state.maxConsumableFill.set(itemId, def.consumable.capacity);
      changed = true;
    }
  }
  return changed;
};

const stepClosurePower = (index: StaticReachabilityIndex, world: WorldSources, state: ClosureState): boolean => {
  const nextPower = evaluatePowerState({
    registry: index.registry,
    index,
    powerWorld: world.powerWorld,
    craftableEntities: state.craftableEntities,
    reachableItems: state.items,
    soleHousingSource: state.soleHousingSource,
    filledLiquids: state.filledLiquids,
    skills: state.skills,
    canMeetQualities: (qualities) => recoveryQualitiesMet(state, qualities),
    hasPowerCable: state.hasPowerCable,
  });
  let changed =
    nextPower.operationalMachines.size !== state.power.operationalMachines.size ||
    nextPower.operationalChargers.size !== state.power.operationalChargers.size;
  state.power = nextPower;
  rebuildWorkstations(index.registry, world, state);
  if (rechargeReachableBatteries(index, state)) {
    changed = true;
  }
  return changed;
};

const stepClosureRecipes = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ClosureState;
  readonly recipes: readonly RecipeDef[];
  readonly tools: boolean;
  readonly allowBooks: boolean;
}): boolean => {
  const { index, world, state, recipes, tools, allowBooks } = params;
  let changed = false;
  for (const recipe of recipes) {
    if (recipe.kind === 'repair' || !canExecuteRecipe(index, recipe, state, tools)) {
      continue;
    }
    if ('item' in recipe.result) {
      state.craftableItems.add(recipe.result.item);
      if (addItemToState(index, state, recipe.result.item, { allowBooks, fromCraftOrRecovery: true })) {
        changed = true;
      }
    } else if ('entity' in recipe.result && !state.craftableEntities.has(recipe.result.entity)) {
      state.craftableEntities.add(recipe.result.entity);
      rebuildWorkstations(index.registry, world, state);
      changed = true;
    } else if ('block' in recipe.result && !state.craftableBlocks.has(recipe.result.block)) {
      state.craftableBlocks.add(recipe.result.block);
      changed = true;
    }
  }
  return changed;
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
}: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipes: readonly RecipeDef[];
  readonly tools: boolean;
  readonly known: ReadonlySet<string>;
  readonly startingSkills: ReadonlyMap<string, number>;
  readonly allowBooks: boolean;
  readonly advanceSkills: boolean;
}): ClosureState => {
  const { registry } = index;
  const state = createClosureState({ index, world, known, startingSkills, allowBooks });
  refreshSkillUnlocks(registry, recipes, state);

  let changed = true;
  while (changed) {
    changed = false;
    if (tools && stepClosurePower(index, world, state)) {
      changed = true;
    }
    if (propagateDerivations({ index, world, state, tools, allowBooks })) {
      changed = true;
    }
    if (stepClosureRecipes({ index, world, state, recipes, tools, allowBooks })) {
      changed = true;
    }
    if (advanceSkills && advanceBoundedSkills({ index, world, state, recipes, startingSkills })) {
      changed = true;
    }
    if (refreshSkillUnlocks(registry, recipes, state)) {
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

const componentIssues = (
  recipe: RecipeDef,
  components: ReadonlySet<string>,
  componentLiquids: ReadonlySet<string>,
  anyAlternative = false,
): RecipeDiagnostic[] =>
  recipe.components.flatMap((group, groupIndex) => {
    if (
      anyAlternative &&
      group.some((component) =>
        'item' in component ? components.has(component.item) : componentLiquids.has(component.liquid),
      )
    ) {
      return [];
    }
    return group.flatMap((component, alternativeIndex) => {
      const kind = 'item' in component ? 'item' : 'liquid';
      const id = 'item' in component ? component.item : component.liquid;
      const ready = 'item' in component ? components.has(component.item) : componentLiquids.has(component.liquid);
      return ready
        ? []
        : [
            {
              recipe: recipe.id,
              path: `.components[${groupIndex}][${alternativeIndex}].${kind}`,
              message: `${kind} "${id}" is neither found nor craftable`,
            },
          ];
    });
  });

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
      ...componentIssues(recipe, componentState.items, componentState.filledLiquids, anyAlternative === true),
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
    craftableItems: toolState.craftableItems,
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

/**
 * Production Holdout Stage 0–2 zero-random-loot structural floor:
 * proves that guaranteed non-essential placements alone close physical hand saw, hammering tool,
 * recoverable wooden plank furniture, and an independently craftable clamping workbench.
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
  const state = runClosure({
    index,
    world,
    recipes,
    tools: true,
    known: new Set(start.recipes),
    startingSkills,
    allowBooks: true,
    advanceSkills: true,
  });

  const issues: CapabilityDiagnostic[] = [];
  const hasHandheld = (quality: string, level: number) => topTwoExcluding(state.handheldTopTwo, quality) >= level;

  if (!hasHandheld('sawing', 1)) {
    issues.push({
      code: 'holdout-floor-sawing',
      path: '.asks',
      message: 'Holdout guaranteed structural floor lacks a physical handheld sawing>=1 tool without random loot',
    });
  }
  if (!hasHandheld('hammering', 1)) {
    issues.push({
      code: 'holdout-floor-hammering',
      path: '.asks',
      message: 'Holdout guaranteed structural floor lacks a physical handheld hammering>=1 tool without random loot',
    });
  }
  const hasNonEssentialPlankFurniture = [...world.placedFurniture].some((furnitureId) => {
    const yieldWork = registry.furniture.get(furnitureId)?.takeApart?.yield;
    return yieldWork?.yields.some((row) => row.item === 'wooden_plank') === true;
  });
  if (!(hasNonEssentialPlankFurniture && state.items.has('wooden_plank'))) {
    issues.push({
      code: 'holdout-floor-plank',
      path: '.asks',
      message:
        'Holdout guaranteed structural floor cannot recover wooden_plank from non-essential furniture without random loot',
    });
  }
  const clampingStationOk =
    state.craftableEntities.has('workbench') &&
    state.workstations.has('workbench') &&
    (state.workstationQualities.get('clamping') ?? 0) >= 1;
  if (!clampingStationOk) {
    issues.push({
      code: 'holdout-floor-workbench',
      path: '.asks',
      message: 'Holdout guaranteed structural floor cannot craft a clamping workbench without random loot',
    });
  }

  return {
    issues,
    toolReachable: state.items,
    craftableEntities: state.craftableEntities,
    workstations: state.workstations,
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

const checkZeroBookMandatoryMilestones = (registry: Registry, toolState: ClosureState): CapabilityDiagnostic[] => {
  const issues: CapabilityDiagnostic[] = [];
  const hasWorkbench =
    toolState.craftableEntities.has('workbench') &&
    toolState.workstations.has('workbench') &&
    (toolState.workstationQualities.get('clamping') ?? 0) >= 1;
  if (!hasWorkbench) {
    issues.push({
      code: 'zero-book-witness-workbench',
      path: '.workbench',
      message: 'zero-book witness: clamping workbench is not craftable from skill 0 without books',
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

const checkZeroBookPoweredMachines = (
  index: StaticReachabilityIndex,
  recipes: readonly RecipeDef[],
  toolState: ClosureState,
): CapabilityDiagnostic[] => {
  const issues: CapabilityDiagnostic[] = [];
  for (const recipe of recipes) {
    if (recipe.kind === 'repair' || !('entity' in recipe.result)) {
      continue;
    }
    const furnitureId = recipe.result.entity;
    const def = index.registry.furniture.get(furnitureId);
    if (!(def && isMachine(def))) {
      continue;
    }
    if (!toolState.craftableEntities.has(furnitureId)) {
      issues.push({
        code: 'zero-book-witness-machine-craft',
        path: `recipes:${recipe.id}`,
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
      (candidate) => candidate.workstation === stationId && canExecuteRecipe(index, candidate, toolState, true),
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
 * Enforces both content-owned `coreStage` (0–3) tags + explicit `skillUnlock` AND an independent
 * mandatory-milestone witness that deleting tags/unlocks cannot evade.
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
    ...checkZeroBookMandatoryMilestones(registry, toolState),
    ...checkZeroBookPowerParts(index, world, toolState),
    ...checkZeroBookPoweredMachines(index, recipes, toolState),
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

interface SinkContext {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly scopeRecipeIds: ReadonlySet<string>;
  readonly recipeInputItems: ReadonlySet<string>;
  readonly usedToolQualities: ReadonlySet<string>;
  readonly reachableLiquidsConsumed: ReadonlySet<string>;
  readonly reachableVehicleMounts: ReadonlySet<string>;
  readonly reachableVehicleAddonFloors: ReadonlySet<string>;
  readonly hasSocketedFurniture: boolean;
  readonly allFurniture: ReadonlySet<string>;
}

const collectRecipeSinks = (
  recipes: readonly RecipeDef[],
  recipeInputItems: Set<string>,
  reachableLiquidsConsumed: Set<string>,
  usedToolQualities: Set<string>,
): void => {
  for (const recipe of recipes) {
    for (const group of recipe.components) {
      for (const component of group) {
        if ('item' in component) {
          recipeInputItems.add(component.item);
        } else {
          reachableLiquidsConsumed.add(component.liquid);
        }
      }
    }
    for (const quality of Object.keys(recipe.qualities)) {
      usedToolQualities.add(quality);
    }
  }
};

const collectSingleItemSinks = (
  def: ItemDef,
  usedToolQualities: Set<string>,
  reachableLiquidsConsumed: Set<string>,
): void => {
  for (const q of Object.keys(def.unpack?.qualities ?? {})) {
    usedToolQualities.add(q);
  }
  for (const q of Object.keys(def.disassembly?.qualities ?? {})) {
    usedToolQualities.add(q);
  }
  for (const row of def.disassembly?.yields ?? []) {
    if (row.toolModifier) {
      usedToolQualities.add(row.toolModifier.quality);
    }
  }
  for (const liquid of def.light?.liquidFuel?.accepts ?? []) {
    reachableLiquidsConsumed.add(liquid);
  }
};

const collectItemSinks = (
  registry: Registry,
  reachableItems: ReadonlySet<string>,
  usedToolQualities: Set<string>,
  reachableLiquidsConsumed: Set<string>,
): void => {
  for (const itemId of reachableItems) {
    const def = registry.items.get(itemId);
    if (def) {
      collectSingleItemSinks(def, usedToolQualities, reachableLiquidsConsumed);
    }
  }
};

const collectFurnitureQualities = (
  index: StaticReachabilityIndex,
  furnitureId: string,
  def: FurnitureDef,
  usedToolQualities: Set<string>,
): void => {
  for (const q of Object.keys(def.takeApart?.yield?.qualities ?? {})) {
    usedToolQualities.add(q);
  }
  for (const row of def.takeApart?.yield?.yields ?? []) {
    if (row.toolModifier) {
      usedToolQualities.add(row.toolModifier.quality);
    }
  }
  for (const slot of index.partBlueprintByFurniture.get(furnitureId)?.slots ?? []) {
    for (const q of Object.keys(slot.service.qualities)) {
      usedToolQualities.add(q);
    }
  }
  for (const method of Object.values(def.door?.methods ?? {})) {
    usedToolQualities.add(method.quality);
  }
};

const collectBoardingAndActorSinks = (
  registry: Registry,
  world: WorldSources,
  usedToolQualities: Set<string>,
): void => {
  for (const boardingId of world.placedBoardings) {
    const work = registry.boardings.get(boardingId)?.takeApart;
    for (const q of Object.keys(work?.qualities ?? {})) {
      usedToolQualities.add(q);
    }
    for (const row of work?.yields ?? []) {
      if (row.toolModifier) {
        usedToolQualities.add(row.toolModifier.quality);
      }
    }
  }
  for (const actorId of world.actorTypes) {
    const dismember = registry.actors.get(actorId)?.downed?.dismember;
    if (dismember) {
      usedToolQualities.add(dismember.quality);
    }
  }
};

const collectWorldFurnitureAndActorSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly allFurniture: ReadonlySet<string>;
  readonly usedToolQualities: Set<string>;
  readonly reachableLiquidsConsumed: Set<string>;
}): boolean => {
  const { index, world, allFurniture, usedToolQualities, reachableLiquidsConsumed } = params;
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
    collectFurnitureQualities(index, furnitureId, def, usedToolQualities);
  }
  collectBoardingAndActorSinks(registry, world, usedToolQualities);
  return hasSocketedFurniture;
};

const collectVehicleSinks = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly usedToolQualities: Set<string>;
  readonly reachableLiquidsConsumed: Set<string>;
}): { readonly mounts: Set<string>; readonly addonFloors: Set<string> } => {
  const { index, world, usedToolQualities, reachableLiquidsConsumed } = params;
  const mounts = new Set<string>();
  const addonFloors = new Set<string>();
  for (const vehicle of world.vehicles) {
    for (const mount of index.blueprintMounts.get(vehicle.blueprint) ?? []) {
      mounts.add(mount);
    }
    for (const floor of index.blueprintAddonFloors.get(vehicle.blueprint) ?? []) {
      addonFloors.add(floor);
    }
    for (const fitting of vehicleFittingPlan(index.registry, vehicle.blueprint, vehicle.removed)) {
      for (const [q] of fitting.qualities) {
        usedToolQualities.add(q);
      }
      const fuel = index.registry.items.get(fitting.part)?.vehicle?.engine?.fuel;
      if (fuel !== undefined) {
        reachableLiquidsConsumed.add(fuel);
      }
    }
  }
  return { mounts, addonFloors };
};

const buildSinkContext = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly reachableItems: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly recipes: readonly RecipeDef[];
}): SinkContext => {
  const { index, world, reachableItems, craftableEntities, recipes } = params;
  const recipeInputItems = new Set<string>();
  const usedToolQualities = new Set<string>();
  const reachableLiquidsConsumed = new Set<string>();
  const allFurniture = new Set<string>([...world.placedFurniture, ...craftableEntities]);

  collectRecipeSinks(recipes, recipeInputItems, reachableLiquidsConsumed, usedToolQualities);
  collectItemSinks(index.registry, reachableItems, usedToolQualities, reachableLiquidsConsumed);
  const hasSocketedFurniture = collectWorldFurnitureAndActorSinks({
    index,
    world,
    allFurniture,
    usedToolQualities,
    reachableLiquidsConsumed,
  });
  const { mounts, addonFloors } = collectVehicleSinks({ index, world, usedToolQualities, reachableLiquidsConsumed });

  return {
    index,
    world,
    reachableItems,
    scopeRecipeIds: new Set(recipes.map(({ id }) => id)),
    recipeInputItems,
    usedToolQualities,
    reachableLiquidsConsumed,
    reachableVehicleMounts: mounts,
    reachableVehicleAddonFloors: addonFloors,
    hasSocketedFurniture,
    allFurniture,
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
    (vessel.accepts === 'any' || vessel.accepts.some((l) => sink.reachableLiquidsConsumed.has(l)));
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
  if (def.tool && (def.tool.cut || Object.keys(def.tool.qualities).some((q) => sink.usedToolQualities.has(q)))) {
    return true;
  }
  if ((index.furnitureAcceptingPart.get(def.id) ?? []).some((furniture) => sink.allFurniture.has(furniture))) {
    return true;
  }
  return Boolean(
    def.vehicle &&
      ((def.vehicle.mount && sink.reachableVehicleMounts.has(def.vehicle.mount)) ||
        (def.vehicle.addon && sink.reachableVehicleAddonFloors.has(def.vehicle.addon.requires))),
  );
};

const hasCompatibleSink = (def: ItemDef, sink: SinkContext): boolean => {
  if (isDirectlyUsableItem(def) || sink.recipeInputItems.has(def.id) || def.unpack || def.disassembly || def.salvage) {
    return true;
  }
  if (def.book?.recipes.some((id) => sink.scopeRecipeIds.has(id))) {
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
 * Verifies that every reachable/spawnable non-passive item has at least one accessible compatible sink
 * (recipe input, recovery, usable capability, matching lock/firearm/device/housing/vehicle/liquid consumer).
 */
export const checkSourceSinkLints = (
  registry: Registry,
  result: {
    readonly world: WorldSources;
    readonly toolReachable: ReadonlySet<string>;
    readonly craftableEntities: ReadonlySet<string>;
    readonly craftableItems?: ReadonlySet<string> | undefined;
  },
  options: {
    readonly index?: StaticReachabilityIndex | undefined;
    readonly recipes?: ReadonlySet<string> | undefined;
    readonly items?: ReadonlySet<string> | undefined;
  } = {},
): CapabilityDiagnostic[] => {
  const index = options.index ?? buildStaticIndex(registry);
  const recipes = selectRecipes(registry, options.recipes);
  const sink = buildSinkContext({
    index,
    world: result.world,
    reachableItems: result.toolReachable,
    craftableEntities: result.craftableEntities,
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
      !result.craftableItems?.has(itemId);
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
