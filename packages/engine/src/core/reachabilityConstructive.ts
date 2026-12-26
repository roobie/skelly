// Constructive realizable-copy witness for static reachability admission:
// computes bounded exact realizable maximum copies/weights (reporting `unproven` if `MAX_CONSTRUCTIVE_STATES`
// is exhausted before proving optimality) respecting shared finite inputs, competing recipes,
// accessible recoveries (actual disassembly outputs), destructible vs essential furniture counts,
// removable vs non-removable furniture copies, surviving sole tool/workstation providers, and (when
// not `directOnly`) mutually exclusive placement choices and loot rolls.

import { claimed } from './capabilities.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import { disassemblyOutputs, pieceDisassemblyOutputs } from './disassembly.ts';
import type { StaticReachabilityIndex } from './reachabilityIndex.ts';
import { vehicleFittingPlan } from './reachabilityIndex.ts';
import type { LootRollBudget, LootRollOption, PlacementChoiceGroup, WorldSources } from './reachabilityWorld.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';

const MAX_TOOL_QUALITY_LEVEL = 5;
const MAX_FINITE_COPIES = 1_000_000;
const MAX_LIQUID_MICROLITRES = 1_000_000_000_000;
const MAX_CONSTRUCTIVE_STATES = 1024;
const EPSILON = 1e-9;
const DUAL_TOL = 1e-6;

const ITEM_PFX = 'i:';
const PROD_PFX = 'p:';
const LIQ_PFX = 'l:';
const FURN_REM_PFX = 'fr:';
const FURN_FIX_PFX = 'ff:';
const FURN_ESS_PFX = 'fe:';

const isNonBodyDoor = (def: FurnitureDef): boolean => Boolean(def.door && !(def.shape && def.container));

const addBounded = (a: number, b: number, cap = MAX_FINITE_COPIES): number => {
  if (a === Number.POSITIVE_INFINITY || b === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.min(cap, a + b);
};

const capForKey = (key: string): number => (key.startsWith(LIQ_PFX) ? MAX_LIQUID_MICROLITRES : MAX_FINITE_COPIES);

export interface ConstructiveClosureView {
  readonly items: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly unlockedConditionalFurniture: ReadonlySet<string>;
  readonly executableRecipes: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly replenishingItems: ReadonlySet<string>;
  readonly replenishingLiquids: ReadonlySet<string>;
  readonly liquidVolumeMicrolitres: ReadonlyMap<string, number>;
  readonly directLiquidVolumeMicrolitres: ReadonlyMap<string, number>;
  readonly recoveryQualitiesMet: (
    qualities: Readonly<Record<string, number>> | undefined,
    exclude?: { readonly item?: string; readonly furniture?: string },
  ) => boolean;
  readonly handheldLevelForModifier: (quality: string, excludeItem?: string) => number;
  readonly computeRecipeOperatingMaxRuns: (recipe: RecipeDef, directOnly: boolean) => number;
  readonly preserveSoleItems?: ReadonlySet<string> | undefined;
}

export interface ConstructiveQuery {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: ConstructiveClosureView;
  readonly directOnly: boolean;
  readonly itemWeights?: ReadonlyMap<string, number> | undefined;
  /** Weights on newly produced (crafted or recovered) copies of an item, excluding direct/rolled/variant spawns. */
  readonly producedItemWeights?: ReadonlyMap<string, number> | undefined;
  readonly liquidWeights?: ReadonlyMap<string, number> | undefined;
  readonly entityWeights?: ReadonlyMap<string, number> | undefined;
  /** Exclude crafted-vessel liquid contributions when querying filled-vessel liquids to avoid self-bootstrapping. */
  readonly baseLiquidVolumeOverride?: ReadonlyMap<string, number> | undefined;
  readonly goal: number;
  /** When true and `goal` is finite, proving the maximum is strictly below `goal` ends the search cleanly. */
  readonly stopBelowGoal?: boolean | undefined;
}

export interface ConstructiveResult {
  readonly value: number;
  readonly unproven: boolean;
}

interface ResourceAmount {
  readonly key: string;
  readonly amount: number;
}

interface ConstructiveOp {
  readonly id: string;
  readonly inputs: readonly ResourceAmount[];
  readonly outputs: readonly ResourceAmount[];
  /** Keys that must retain at least 1 copy AFTER executing this op (e.g. sole quality provider). */
  readonly minSurviving: readonly string[];
  readonly maxRuns: number;
}

interface ConeData {
  readonly targetWeights: Map<string, number>;
  readonly producedTargetItems: Set<string>;
  readonly coneItems: Set<string>;
  readonly coneEntities: Set<string>;
  readonly coneLiquids: Set<string>;
  readonly coneFurniture: Set<string>;
  readonly housingFurniture: Set<string>;
  readonly coneBoardings: Set<string>;
  readonly ops: ConstructiveOp[];
}

interface ConeBudgetOption {
  readonly deltas: readonly ResourceAmount[];
  readonly subRolls: readonly { readonly budgetId: string; readonly count: number }[];
}

interface ConeBudgetRef {
  readonly budget: LootRollBudget;
  readonly relevantOptions: readonly ConeBudgetOption[];
}

interface SearchState {
  readonly stock: Map<string, number>;
  readonly runs: Map<string, number>;
  readonly rolls: Map<string, number>;
  readonly pendingGroups: string[];
}

const collectToolLevelsForYields = (
  state: ConstructiveClosureView,
  yields: readonly { readonly toolModifier?: { readonly quality: string } | undefined }[],
): Record<string, number> => {
  const levels: Record<string, number> = {};
  for (const row of yields) {
    if (row.toolModifier) {
      levels[row.toolModifier.quality] = Math.min(
        MAX_TOOL_QUALITY_LEVEL,
        state.handheldLevelForModifier(row.toolModifier.quality),
      );
    }
  }
  return levels;
};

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

const collectRecipeAlternativeChoices = (
  recipe: RecipeDef,
  state: ConstructiveClosureView,
): ResourceAmount[][] | undefined => {
  const groupChoices: ResourceAmount[][] = [];
  for (const group of recipe.components) {
    const alts = collectGroupAlternatives(group, state);
    if (alts.length === 0) {
      return undefined;
    }
    groupChoices.push(alts);
  }
  return groupChoices;
};

const expandRecipeCombinations = (groupChoices: readonly (readonly ResourceAmount[])[]): ResourceAmount[][] => {
  let combos: ResourceAmount[][] = [[]];
  for (const alts of groupChoices) {
    const next: ResourceAmount[][] = [];
    for (const prefix of combos) {
      for (const alt of alts) {
        next.push([...prefix, alt]);
        if (next.length >= 32) {
          break;
        }
      }
      if (next.length >= 32) {
        break;
      }
    }
    combos = next;
  }
  return combos.map(addMergedAmounts);
};

const collectSoleToolKeepKeys = (
  index: StaticReachabilityIndex,
  state: ConstructiveClosureView,
  qualities: Readonly<Record<string, number>> | undefined,
  inputs: readonly ResourceAmount[],
): string[] => {
  if (!qualities) {
    return [];
  }
  const keep: string[] = [];
  for (const input of inputs) {
    if (!input.key.startsWith(ITEM_PFX)) {
      continue;
    }
    const itemId = input.key.slice(ITEM_PFX.length);
    const itemQuals = index.registry.items.get(itemId)?.tool?.qualities;
    if (!itemQuals) {
      continue;
    }
    const providesAny = Object.entries(qualities).some(([q, lvl]) => (itemQuals[q] ?? 0) >= lvl);
    if (providesAny && !state.recoveryQualitiesMet(qualities, { item: itemId })) {
      keep.push(input.key);
    }
  }
  return keep;
};

const addProducedMirrors = (
  outputs: readonly ResourceAmount[],
  producedTargetItems: ReadonlySet<string>,
): ResourceAmount[] => {
  if (producedTargetItems.size === 0) {
    return [...outputs];
  }
  const expanded: ResourceAmount[] = [...outputs];
  for (const out of outputs) {
    if (out.key.startsWith(ITEM_PFX)) {
      const itemId = out.key.slice(ITEM_PFX.length);
      if (producedTargetItems.has(itemId)) {
        expanded.push({ key: `${PROD_PFX}${itemId}`, amount: out.amount });
      }
    }
  }
  return expanded;
};

const recipePrimaryOutput = (recipe: RecipeDef): { readonly key: string; readonly count: number } | undefined => {
  if ('item' in recipe.result && recipe.result.count > 0) {
    return { key: `${ITEM_PFX}${recipe.result.item}`, count: recipe.result.count };
  }
  if ('entity' in recipe.result) {
    return { key: `${FURN_REM_PFX}${recipe.result.entity}`, count: 1 };
  }
  return undefined;
};

const addRecipeOpsForTarget = (params: {
  readonly query: ConstructiveQuery;
  readonly recipeId: string;
  readonly seenOpIds: Set<string>;
  readonly cone: ConeData;
  readonly queueKey: (key: string) => void;
}): void => {
  const { query, recipeId, seenOpIds, cone, queueKey } = params;
  const { index, state, directOnly } = query;
  if (!state.executableRecipes.has(recipeId)) {
    return;
  }
  const recipe = index.registry.recipes.get(recipeId);
  const primary = recipe ? recipePrimaryOutput(recipe) : undefined;
  if (!(recipe && primary)) {
    return;
  }
  const maxRuns = state.computeRecipeOperatingMaxRuns(recipe, directOnly);
  const groupChoices = maxRuns > 0 ? collectRecipeAlternativeChoices(recipe, state) : undefined;
  if (!groupChoices) {
    return;
  }
  const combos = expandRecipeCombinations(groupChoices);
  const outputs = addProducedMirrors([{ key: primary.key, amount: primary.count }], cone.producedTargetItems);
  for (let i = 0; i < combos.length; i += 1) {
    const opId = `rec:${recipeId}#${i}`;
    if (seenOpIds.has(opId)) {
      continue;
    }
    seenOpIds.add(opId);
    const inputs = combos[i]!;
    cone.ops.push({
      id: opId,
      inputs,
      outputs,
      minSurviving: collectSoleToolKeepKeys(index, state, recipe.qualities, inputs),
      maxRuns,
    });
    for (const input of inputs) {
      queueKey(input.key);
    }
  }
};

const pushUnpackOp = (params: {
  readonly state: ConstructiveClosureView;
  readonly def: ItemDef;
  readonly srcId: string;
  readonly opId: string;
  readonly seenOpIds: Set<string>;
  readonly cone: ConeData;
  readonly queueKey: (key: string) => void;
}): void => {
  const { state, def, srcId, opId, seenOpIds, cone, queueKey } = params;
  if (!def.unpack) {
    return;
  }
  const canWithoutSelf = state.recoveryQualitiesMet(def.unpack.qualities, { item: srcId });
  if (!(canWithoutSelf || state.recoveryQualitiesMet(def.unpack.qualities))) {
    return;
  }
  const srcKey = `${ITEM_PFX}${srcId}`;
  seenOpIds.add(opId);
  cone.ops.push({
    id: opId,
    inputs: [{ key: srcKey, amount: 1 }],
    outputs: addProducedMirrors(
      [{ key: `${ITEM_PFX}${def.unpack.item}`, amount: def.unpack.count }],
      cone.producedTargetItems,
    ),
    minSurviving: canWithoutSelf ? [] : [srcKey],
    maxRuns: Number.POSITIVE_INFINITY,
  });
  queueKey(srcKey);
};

const pushSalvageOp = (params: {
  readonly state: ConstructiveClosureView;
  readonly def: ItemDef;
  readonly srcId: string;
  readonly opId: string;
  readonly seenOpIds: Set<string>;
  readonly cone: ConeData;
  readonly queueKey: (key: string) => void;
}): void => {
  const { state, def, srcId, opId, seenOpIds, cone, queueKey } = params;
  if (!def.salvage || def.salvage.length === 0) {
    return;
  }
  const srcKey = `${ITEM_PFX}${srcId}`;
  seenOpIds.add(opId);
  cone.ops.push({
    id: opId,
    inputs: [{ key: srcKey, amount: 1 }],
    outputs: addProducedMirrors(
      addMergedAmounts(def.salvage.map((o) => ({ key: `${ITEM_PFX}${o.item}`, amount: o.count }))),
      cone.producedTargetItems,
    ),
    minSurviving: state.preserveSoleItems?.has(srcId) ? [srcKey] : [],
    maxRuns: Number.POSITIVE_INFINITY,
  });
  queueKey(srcKey);
};

const pushDisassemblyOp = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ConstructiveClosureView;
  readonly def: ItemDef;
  readonly srcId: string;
  readonly opId: string;
  readonly seenOpIds: Set<string>;
  readonly cone: ConeData;
  readonly queueKey: (key: string) => void;
}): void => {
  const { index, state, def, srcId, opId, seenOpIds, cone, queueKey } = params;
  if (!def.disassembly) {
    return;
  }
  const canWithoutSelf = state.recoveryQualitiesMet(def.disassembly.qualities, { item: srcId });
  if (!(canWithoutSelf || state.recoveryQualitiesMet(def.disassembly.qualities))) {
    return;
  }
  const skillLevel = claimed(index.registry.skills, def.disassembly.skill)
    ? (state.skills.get(def.disassembly.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const excludeItem = canWithoutSelf ? srcId : undefined;
  const outRows = disassemblyOutputs(
    def,
    skillLevel,
    (q) => state.handheldLevelForModifier(q, excludeItem),
    'disassembly',
  );
  if (outRows.length === 0) {
    return;
  }
  const srcKey = `${ITEM_PFX}${srcId}`;
  seenOpIds.add(opId);
  cone.ops.push({
    id: opId,
    inputs: [{ key: srcKey, amount: 1 }],
    outputs: addProducedMirrors(
      addMergedAmounts(outRows.map((o) => ({ key: `${ITEM_PFX}${o.item}`, amount: o.count }))),
      cone.producedTargetItems,
    ),
    minSurviving: !canWithoutSelf || state.preserveSoleItems?.has(srcId) ? [srcKey] : [],
    maxRuns: Number.POSITIVE_INFINITY,
  });
  queueKey(srcKey);
};

const addItemRecoveryOps = (params: {
  readonly query: ConstructiveQuery;
  readonly targetItem: string;
  readonly seenOpIds: Set<string>;
  readonly cone: ConeData;
  readonly queueKey: (key: string) => void;
}): void => {
  const { query, targetItem, seenOpIds, cone, queueKey } = params;
  const { index, state } = query;
  for (const deriver of index.itemDeriversByOutput.get(targetItem) ?? []) {
    const srcId = deriver.source;
    const opId = `irec:${deriver.kind}:${srcId}`;
    const def = srcId !== targetItem && state.items.has(srcId) ? index.registry.items.get(srcId) : undefined;
    if (!def || seenOpIds.has(opId)) {
      continue;
    }
    if (deriver.kind === 'unpack') {
      pushUnpackOp({ state, def, srcId, opId, seenOpIds, cone, queueKey });
    } else if (deriver.kind === 'salvage') {
      pushSalvageOp({ state, def, srcId, opId, seenOpIds, cone, queueKey });
    } else if (deriver.kind === 'disassembly') {
      pushDisassemblyOp({ index, state, def, srcId, opId, seenOpIds, cone, queueKey });
    }
  }
};

const pushFurnitureRuinOps = (params: {
  readonly def: FurnitureDef;
  readonly furnId: string;
  readonly seenOpIds: Set<string>;
  readonly cone: ConeData;
}): void => {
  const { def, furnId, seenOpIds, cone } = params;
  const ruinRows: ResourceAmount[] = [];
  if (!isNonBodyDoor(def) && def.ruin) {
    for (const row of def.ruin.debris) {
      ruinRows.push({ key: `${ITEM_PFX}${row.item}`, amount: row.count });
    }
  }
  if (def.window?.shards) {
    ruinRows.push({ key: `${ITEM_PFX}${def.window.shards.item}`, amount: def.window.shards.count });
  }
  const ruinOutputs = addProducedMirrors(addMergedAmounts(ruinRows), cone.producedTargetItems);
  if (ruinOutputs.length === 0) {
    return;
  }
  for (const [suffix, inKey] of [
    ['fix', `${FURN_FIX_PFX}${furnId}`],
    ['rem', `${FURN_REM_PFX}${furnId}`],
  ] as const) {
    const opId = `fruin:${suffix}:${furnId}`;
    if (!seenOpIds.has(opId)) {
      seenOpIds.add(opId);
      cone.ops.push({
        id: opId,
        inputs: [{ key: inKey, amount: 1 }],
        outputs: ruinOutputs,
        minSurviving: [],
        maxRuns: Number.POSITIVE_INFINITY,
      });
    }
  }
};

const pushFurnitureTakeApartOp = (params: {
  readonly query: ConstructiveQuery;
  readonly def: FurnitureDef;
  readonly furnId: string;
  readonly seenOpIds: Set<string>;
  readonly cone: ConeData;
}): void => {
  const { query, def, furnId, seenOpIds, cone } = params;
  const yieldWork = def.takeApart?.yield;
  const opId = `fta:${furnId}`;
  if (!yieldWork || seenOpIds.has(opId)) {
    return;
  }
  const { index, world, state } = query;
  const canWithoutSelf = state.recoveryQualitiesMet(yieldWork.qualities, { furniture: furnId });
  if (!(canWithoutSelf || state.recoveryQualitiesMet(yieldWork.qualities))) {
    return;
  }
  const skillLevel = claimed(index.registry.skills, yieldWork.skill)
    ? (state.skills.get(yieldWork.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const taRows = pieceDisassemblyOutputs(yieldWork, skillLevel, collectToolLevelsForYields(state, yieldWork.yields));
  const taOutputs = addProducedMirrors(
    addMergedAmounts(taRows.map((o) => ({ key: `${ITEM_PFX}${o.item}`, amount: o.count }))),
    cone.producedTargetItems,
  );
  if (taOutputs.length === 0) {
    return;
  }
  const remKey = `${FURN_REM_PFX}${furnId}`;
  const hasStandingBackup =
    (world.directPlacedFurnitureCounts.get(furnId) ?? 0) > (world.directRemovableFurnitureCounts.get(furnId) ?? 0);
  seenOpIds.add(opId);
  cone.ops.push({
    id: opId,
    inputs: [{ key: remKey, amount: 1 }],
    outputs: taOutputs,
    minSurviving: canWithoutSelf || hasStandingBackup ? [] : [remKey],
    maxRuns: Number.POSITIVE_INFINITY,
  });
};

const addFurnitureOpsForItem = (params: {
  readonly query: ConstructiveQuery;
  readonly targetItem: string;
  readonly furnitureByYield: ReadonlyMap<string, readonly string[]>;
  readonly seenOpIds: Set<string>;
  readonly cone: ConeData;
  readonly queueKey: (key: string) => void;
}): void => {
  const { query, targetItem, furnitureByYield, seenOpIds, cone, queueKey } = params;
  const { index, world, state } = query;
  for (const furnId of furnitureByYield.get(targetItem) ?? []) {
    const destructible = (world.destructibleFurnitureCounts.get(furnId) ?? 0) > 0;
    const craftable = state.craftableEntities.has(furnId);
    const def = destructible || craftable ? index.registry.furniture.get(furnId) : undefined;
    if (!def) {
      continue;
    }
    cone.coneFurniture.add(furnId);
    if (craftable) {
      queueKey(`${FURN_REM_PFX}${furnId}`);
    }
    pushFurnitureRuinOps({ def, furnId, seenOpIds, cone });
    pushFurnitureTakeApartOp({ query, def, furnId, seenOpIds, cone });
  }
};

const recordFurnitureYieldItems = (
  def: FurnitureDef,
  furnId: string,
  addYield: (itemId: string, fId: string) => void,
): void => {
  if (!isNonBodyDoor(def) && def.ruin) {
    for (const row of def.ruin.debris) {
      addYield(row.item, furnId);
    }
  }
  if (def.window?.shards) {
    addYield(def.window.shards.item, furnId);
  }
  for (const row of def.takeApart?.yield?.yields ?? []) {
    addYield(row.item, furnId);
  }
};

const buildFurnitureByYieldMap = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  craftableEntities: ReadonlySet<string>,
): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  const addYield = (itemId: string, furnId: string) => {
    let list = out.get(itemId);
    if (!list) {
      list = [];
      out.set(itemId, list);
    }
    if (list.at(-1) !== furnId) {
      list.push(furnId);
    }
  };
  const allFurn = new Set<string>(craftableEntities);
  for (const [furnId, count] of world.destructibleFurnitureCounts) {
    if (count > 0) {
      allFurn.add(furnId);
    }
  }
  for (const furnId of allFurn) {
    const def = index.registry.furniture.get(furnId);
    if (def) {
      recordFurnitureYieldItems(def, furnId, addYield);
    }
  }
  return out;
};

const seedWeightEntries = (
  entries: ReadonlyMap<string, number> | undefined,
  prefix: string,
  cone: ConeData,
  queueKey: (key: string) => void,
): void => {
  for (const [id, w] of entries ?? []) {
    if (w > 0) {
      const key = `${prefix}${id}`;
      cone.targetWeights.set(key, w);
      queueKey(key);
    }
  }
};

const seedConeTargets = (query: ConstructiveQuery, cone: ConeData, queueKey: (key: string) => void): void => {
  seedWeightEntries(query.itemWeights, ITEM_PFX, cone, queueKey);
  for (const [itemId, w] of query.producedItemWeights ?? []) {
    if (w > 0) {
      cone.producedTargetItems.add(itemId);
      cone.targetWeights.set(`${PROD_PFX}${itemId}`, w);
      queueKey(`${ITEM_PFX}${itemId}`);
    }
  }
  seedWeightEntries(query.liquidWeights, LIQ_PFX, cone, queueKey);
  for (const [entId, w] of query.entityWeights ?? []) {
    if (w > 0) {
      cone.targetWeights.set(`${FURN_REM_PFX}${entId}`, w);
      cone.targetWeights.set(`${FURN_FIX_PFX}${entId}`, w);
      cone.targetWeights.set(`${FURN_ESS_PFX}${entId}`, w);
      queueKey(`${FURN_REM_PFX}${entId}`);
    }
  }
};

const collectHousingAndBoardingSources = (query: ConstructiveQuery, cone: ConeData): void => {
  const { index, world } = query;
  for (const [furnId, blueprint] of index.partBlueprintByFurniture) {
    if ((world.destructibleFurnitureCounts.get(furnId) ?? 0) <= 0) {
      continue;
    }
    const relevant = blueprint.slots.some(
      (slot) =>
        (slot.initial?.item !== undefined && cone.coneItems.has(slot.initial.item)) ||
        (slot.failed?.item !== undefined && cone.coneItems.has(slot.failed.item)),
    );
    if (relevant) {
      cone.housingFurniture.add(furnId);
    }
  }
  for (const bId of world.placedBoardings) {
    const yields = index.registry.boardings.get(bId)?.takeApart?.yields ?? [];
    if (yields.some((y) => cone.coneItems.has(y.item))) {
      cone.coneBoardings.add(bId);
    }
  }
};

const opDominates = (a: ConstructiveOp, b: ConstructiveOp): boolean => {
  if (a.maxRuns < b.maxRuns || a.minSurviving.length !== b.minSurviving.length) {
    return false;
  }
  const aKeep = new Set(a.minSurviving);
  if (b.minSurviving.some((k) => !aKeep.has(k))) {
    return false;
  }
  const aOut = new Map(a.outputs.map((o) => [o.key, o.amount]));
  return b.outputs.every((o) => (aOut.get(o.key) ?? 0) >= o.amount - EPSILON);
};

const dropDominatedOpsInGroup = (group: readonly ConstructiveOp[]): ConstructiveOp[] => {
  const kept: ConstructiveOp[] = [];
  for (let i = 0; i < group.length; i += 1) {
    const cand = group[i]!;
    const dominated = group.some((other, j) => {
      if (i === j || !opDominates(other, cand)) {
        return false;
      }
      return !opDominates(cand, other) || j < i;
    });
    if (!dominated) {
      kept.push(cand);
    }
  }
  return kept;
};

const filterAndPruneConeOps = (cone: ConeData): void => {
  const neededKeys = new Set<string>(cone.targetWeights.keys());
  for (const op of cone.ops) {
    for (const inp of op.inputs) {
      neededKeys.add(inp.key);
    }
  }
  const byInputSig = new Map<string, ConstructiveOp[]>();
  for (const op of cone.ops) {
    const filteredOutputs = op.outputs.filter((o) => neededKeys.has(o.key));
    if (filteredOutputs.length === 0) {
      continue;
    }
    const sig = op.inputs.map((i) => `${i.key}=${i.amount}`).join(',');
    const list = byInputSig.get(sig) ?? [];
    list.push({ ...op, outputs: filteredOutputs });
    byInputSig.set(sig, list);
  }
  const kept = [...byInputSig.values()].flatMap(dropDominatedOpsInGroup);
  kept.sort((a, b) => {
    const aT = a.outputs.some((o) => cone.targetWeights.has(o.key)) ? 0 : 1;
    const bT = b.outputs.some((o) => cone.targetWeights.has(o.key)) ? 0 : 1;
    return aT === bT ? compareCodeUnits(a.id, b.id) : aT - bT;
  });
  cone.ops.splice(0, cone.ops.length, ...kept);
};

const expandQueuedConeKey = (params: {
  readonly query: ConstructiveQuery;
  readonly key: string;
  readonly furnitureByYield: ReadonlyMap<string, readonly string[]>;
  readonly seenOpIds: Set<string>;
  readonly cone: ConeData;
  readonly queueKey: (k: string) => void;
}): void => {
  const { query, key, furnitureByYield, seenOpIds, cone, queueKey } = params;
  const { index } = query;
  if (key.startsWith(ITEM_PFX)) {
    const itemId = key.slice(ITEM_PFX.length);
    for (const rId of index.recipesByResultItem.get(itemId) ?? []) {
      addRecipeOpsForTarget({ query, recipeId: rId, seenOpIds, cone, queueKey });
    }
    addItemRecoveryOps({ query, targetItem: itemId, seenOpIds, cone, queueKey });
    addFurnitureOpsForItem({ query, targetItem: itemId, furnitureByYield, seenOpIds, cone, queueKey });
  } else if (key.startsWith(FURN_REM_PFX)) {
    const entId = key.slice(FURN_REM_PFX.length);
    for (const recipe of index.registry.recipes.values()) {
      if ('entity' in recipe.result && recipe.result.entity === entId) {
        addRecipeOpsForTarget({ query, recipeId: recipe.id, seenOpIds, cone, queueKey });
      }
    }
  }
};

const buildBackwardCone = (query: ConstructiveQuery): ConeData => {
  const { index, world, state } = query;
  const cone: ConeData = {
    targetWeights: new Map(),
    producedTargetItems: new Set(),
    coneItems: new Set(),
    coneEntities: new Set(),
    coneLiquids: new Set(),
    coneFurniture: new Set(),
    housingFurniture: new Set(),
    coneBoardings: new Set(),
    ops: [],
  };
  const furnitureByYield = buildFurnitureByYieldMap(index, world, state.craftableEntities);
  const seenOpIds = new Set<string>();
  const queue: string[] = [];

  const queueKey = (key: string) => {
    if (key.startsWith(ITEM_PFX)) {
      const id = key.slice(ITEM_PFX.length);
      if (!cone.coneItems.has(id)) {
        cone.coneItems.add(id);
        queue.push(key);
      }
    } else if (key.startsWith(FURN_REM_PFX)) {
      const id = key.slice(FURN_REM_PFX.length);
      if (!cone.coneEntities.has(id)) {
        cone.coneEntities.add(id);
        cone.coneFurniture.add(id);
        queue.push(key);
      }
    } else if (key.startsWith(LIQ_PFX)) {
      cone.coneLiquids.add(key.slice(LIQ_PFX.length));
    }
  };

  seedConeTargets(query, cone, queueKey);
  while (queue.length > 0) {
    expandQueuedConeKey({ query, key: queue.pop()!, furnitureByYield, seenOpIds, cone, queueKey });
  }
  collectHousingAndBoardingSources(query, cone);
  filterAndPruneConeOps(cone);
  return cone;
};

const addStockWithProduced = (
  stock: Map<string, number>,
  itemId: string,
  delta: number,
  producedTargetItems: ReadonlySet<string>,
): void => {
  if (delta <= 0) {
    return;
  }
  const iKey = `${ITEM_PFX}${itemId}`;
  stock.set(iKey, addBounded(stock.get(iKey) ?? 0, delta));
  if (producedTargetItems.has(itemId)) {
    const pKey = `${PROD_PFX}${itemId}`;
    stock.set(pKey, addBounded(stock.get(pKey) ?? 0, delta));
  }
};

const applyHousingSlotYields = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ConstructiveClosureView;
  readonly cone: ConeData;
  readonly furnId: string;
  readonly count: number;
  readonly stock: Map<string, number>;
}): void => {
  const { index, state, cone, furnId, count, stock } = params;
  if (count <= 0 || !cone.housingFurniture.has(furnId)) {
    return;
  }
  const { registry } = index;
  const blueprint = index.partBlueprintByFurniture.get(furnId);
  if (!blueprint) {
    return;
  }
  const among = blueprint.failure?.among ?? [];
  for (const slot of blueprint.slots) {
    const reqSkillsOk = Object.entries(slot.service.skills).every(
      ([role, lvl]) => !claimed(registry.skills, role) || (state.skills.get(role) ?? 0) >= lvl,
    );
    if (!(reqSkillsOk && state.recoveryQualitiesMet(slot.service.qualities))) {
      continue;
    }
    if (
      !(among.length === 1 && among[0] === slot.id) &&
      slot.initial?.item !== undefined &&
      cone.coneItems.has(slot.initial.item)
    ) {
      addStockWithProduced(stock, slot.initial.item, count, cone.producedTargetItems);
    }
    if (slot.failed?.item !== undefined && cone.coneItems.has(slot.failed.item)) {
      addStockWithProduced(stock, slot.failed.item, count, cone.producedTargetItems);
    }
  }
};

const applyBoardingYields = (params: {
  readonly registry: Registry;
  readonly state: ConstructiveClosureView;
  readonly cone: ConeData;
  readonly boardingId: string;
  readonly count: number;
  readonly stock: Map<string, number>;
}): void => {
  const { registry, state, cone, boardingId, count, stock } = params;
  if (count <= 0 || !cone.coneBoardings.has(boardingId)) {
    return;
  }
  const work = registry.boardings.get(boardingId)?.takeApart;
  if (!(work && state.recoveryQualitiesMet(work.qualities))) {
    return;
  }
  const skillLevel = claimed(registry.skills, work.skill)
    ? (state.skills.get(work.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  for (const out of pieceDisassemblyOutputs(work, skillLevel, collectToolLevelsForYields(state, work.yields))) {
    if (cone.coneItems.has(out.item)) {
      addStockWithProduced(stock, out.item, out.count * count, cone.producedTargetItems);
    }
  }
};

const peelOneVehiclePass = (params: {
  readonly plan: ReturnType<typeof vehicleFittingPlan>;
  readonly state: ConstructiveClosureView;
  readonly cone: ConeData;
  readonly vehCount: number;
  readonly peeled: Set<string>;
  readonly stock: Map<string, number>;
}): boolean => {
  const { plan, state, cone, vehCount, peeled, stock } = params;
  let progressed = false;
  for (const fitting of plan) {
    const blocked =
      peeled.has(fitting.id) ||
      !fitting.removable ||
      plan.some((other) => !peeled.has(other.id) && other.supportedBy.includes(fitting.id)) ||
      (fitting.qualities.length > 0 && !state.recoveryQualitiesMet(Object.fromEntries(fitting.qualities)));
    if (blocked) {
      continue;
    }
    peeled.add(fitting.id);
    progressed = true;
    if (cone.coneItems.has(fitting.part)) {
      addStockWithProduced(stock, fitting.part, vehCount, cone.producedTargetItems);
    }
  }
  return progressed;
};

const peelSingleVehicleToStock = (params: {
  readonly registry: Registry;
  readonly state: ConstructiveClosureView;
  readonly cone: ConeData;
  readonly veh: WorldSources['vehicles'][number];
  readonly stock: Map<string, number>;
}): void => {
  const { registry, state, cone, veh, stock } = params;
  const plan = vehicleFittingPlan(registry, veh.blueprint, veh.removed);
  const peeled = new Set<string>();
  while (peelOneVehiclePass({ plan, state, cone, vehCount: veh.count, peeled, stock })) {
    // Repeat until no more fittings can be peeled.
  }
};

const addNonCompetingWorldYields = (query: ConstructiveQuery, cone: ConeData, stock: Map<string, number>): void => {
  const { index, world, state } = query;
  for (const [furnId, count] of world.directDestructibleFurnitureCounts) {
    applyHousingSlotYields({ index, state, cone, furnId, count, stock });
  }
  for (const [bId, count] of world.directPlacedBoardingCounts) {
    applyBoardingYields({ registry: index.registry, state, cone, boardingId: bId, count, stock });
  }
  for (const veh of world.vehicles) {
    peelSingleVehicleToStock({ registry: index.registry, state, cone, veh, stock });
  }
};

const seedFurnitureDirectStock = (query: ConstructiveQuery, cone: ConeData, stock: Map<string, number>): void => {
  const { world, state } = query;
  for (const furnId of cone.coneFurniture) {
    const placed = world.directPlacedFurnitureCounts.get(furnId) ?? 0;
    const dest = world.directDestructibleFurnitureCounts.get(furnId) ?? 0;
    const ess = Math.max(0, placed - dest);
    if (ess > 0) {
      stock.set(`${FURN_ESS_PFX}${furnId}`, ess);
    }
    if (dest <= 0) {
      continue;
    }
    const unlockedCond = state.unlockedConditionalFurniture.has(furnId)
      ? world.conditionallyRemovableFurniture.filter((c) => c.furniture === furnId && !c.exclusiveChoices?.length)
          .length
      : 0;
    const rem = Math.min(dest, (world.directRemovableFurnitureCounts.get(furnId) ?? 0) + unlockedCond);
    const fix = dest - rem;
    if (rem > 0) {
      stock.set(`${FURN_REM_PFX}${furnId}`, rem);
    }
    if (fix > 0) {
      stock.set(`${FURN_FIX_PFX}${furnId}`, fix);
    }
  }
};

const seedDirectStock = (query: ConstructiveQuery, cone: ConeData): Map<string, number> => {
  const { world, state } = query;
  const stock = new Map<string, number>();
  for (const itemId of cone.coneItems) {
    const cap = state.replenishingItems.has(itemId)
      ? Number.POSITIVE_INFINITY
      : (world.directFiniteItemCaps.get(itemId) ?? 0);
    if (cap > 0) {
      stock.set(`${ITEM_PFX}${itemId}`, cap);
    }
  }
  const baseLiq = query.baseLiquidVolumeOverride ?? state.directLiquidVolumeMicrolitres;
  for (const liq of cone.coneLiquids) {
    const vol = state.replenishingLiquids.has(liq) ? Number.POSITIVE_INFINITY : (baseLiq.get(liq) ?? 0);
    if (vol > 0) {
      stock.set(`${LIQ_PFX}${liq}`, vol);
    }
  }
  seedFurnitureDirectStock(query, cone, stock);
  addNonCompetingWorldYields(query, cone, stock);
  return stock;
};

const projectOptionForCone = (
  opt: LootRollOption,
  cone: ConeData,
  relevantBudgets: ReadonlySet<string>,
): ConeBudgetOption => {
  const raw: ResourceAmount[] = [];
  for (const row of opt.items) {
    if (cone.coneItems.has(row.item) && row.count > 0) {
      raw.push({ key: `${ITEM_PFX}${row.item}`, amount: row.count });
    }
  }
  for (const liq of opt.liquids) {
    if (cone.coneLiquids.has(liq.liquid) && liq.volumeMicrolitres > 0) {
      raw.push({ key: `${LIQ_PFX}${liq.liquid}`, amount: liq.volumeMicrolitres });
    }
  }
  return {
    deltas: addMergedAmounts(raw),
    subRolls: opt.subRolls.filter((s) => s.count > 0 && relevantBudgets.has(s.budgetId)),
  };
};

const collectRelevantBudgets = (world: WorldSources, cone: ConeData): Map<string, ConeBudgetRef> => {
  const relevantBudgetIds = new Set<string>();
  const memo = new Map<string, boolean>();
  const visiting = new Set<string>();
  const checkBudget = (id: string): boolean => {
    const cached = memo.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const budget = visiting.has(id) ? undefined : world.lootRollBudgets.get(id);
    if (!budget) {
      return false;
    }
    visiting.add(id);
    const rel = budget.options.some(
      (opt) =>
        opt.items.some((e) => cone.coneItems.has(e.item) && e.count > 0) ||
        opt.liquids.some((l) => cone.coneLiquids.has(l.liquid) && l.volumeMicrolitres > 0) ||
        opt.subRolls.some((s) => s.count > 0 && checkBudget(s.budgetId)),
    );
    visiting.delete(id);
    memo.set(id, rel);
    if (rel) {
      relevantBudgetIds.add(id);
    }
    return rel;
  };
  for (const id of world.lootRollBudgets.keys()) {
    checkBudget(id);
  }
  const result = new Map<string, ConeBudgetRef>();
  for (const id of relevantBudgetIds) {
    const budget = world.lootRollBudgets.get(id)!;
    const seenSig = new Set<string>();
    const opts: ConeBudgetOption[] = [];
    for (const opt of budget.options) {
      const proj = projectOptionForCone(opt, cone, relevantBudgetIds);
      if (proj.deltas.length === 0 && proj.subRolls.length === 0) {
        continue;
      }
      const sig = `${proj.deltas.map((d) => `${d.key}=${d.amount}`).join(',')}|${proj.subRolls.map((s) => `${s.budgetId}*${s.count}`).join(',')}`;
      if (!seenSig.has(sig)) {
        seenSig.add(sig);
        opts.push(proj);
      }
    }
    if (opts.length > 0) {
      result.set(id, { budget, relevantOptions: opts });
    }
  }
  return result;
};

const variantMatchesCone = (
  v: PlacementChoiceGroup['variants'][number],
  cone: ConeData,
  relevantBudgets: ReadonlyMap<string, ConeBudgetRef>,
  checkGroup: (id: string) => boolean,
): boolean =>
  v.items.some((e) => cone.coneItems.has(e.item) && e.count > 0) ||
  v.liquids.some((l) => cone.coneLiquids.has(l.liquid) && l.volumeMicrolitres > 0) ||
  v.removableFurniture.some(
    (f) => (cone.coneFurniture.has(f.furniture) || cone.housingFurniture.has(f.furniture)) && f.count > 0,
  ) ||
  v.fixedFurniture.some(
    (f) => (cone.coneFurniture.has(f.furniture) || cone.housingFurniture.has(f.furniture)) && f.count > 0,
  ) ||
  v.boardings.some((b) => cone.coneBoardings.has(b.boarding) && b.count > 0) ||
  v.lootRolls.some((r) => r.rolls > 0 && relevantBudgets.has(r.budgetId)) ||
  v.childGroups.some((c) => checkGroup(c));

const collectRelevantExclusiveSources = (
  world: WorldSources,
  cone: ConeData,
): {
  readonly relevantBudgets: Map<string, ConeBudgetRef>;
  readonly relevantGroups: Set<string>;
} => {
  const relevantBudgets = collectRelevantBudgets(world, cone);
  const relevantGroups = new Set<string>();
  const groupMemo = new Map<string, boolean>();
  const checkGroup = (id: string): boolean => {
    const cached = groupMemo.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const group = world.placementChoiceGroups.get(id);
    const rel = group ? group.variants.some((v) => variantMatchesCone(v, cone, relevantBudgets, checkGroup)) : false;
    groupMemo.set(id, rel);
    if (rel) {
      relevantGroups.add(id);
    }
    return rel;
  };
  for (const id of world.placementChoiceGroups.keys()) {
    checkGroup(id);
  }
  return { relevantBudgets, relevantGroups };
};

const opAvailableRuns = (op: ConstructiveOp, stock: ReadonlyMap<string, number>, runsUsed: number): number => {
  let runs = op.maxRuns === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, op.maxRuns - runsUsed);
  if (runs <= 0) {
    return 0;
  }
  const keepSet = op.minSurviving.length > 0 ? new Set(op.minSurviving) : undefined;
  for (const input of op.inputs) {
    const have = stock.get(input.key) ?? 0;
    if (have === Number.POSITIVE_INFINITY) {
      continue;
    }
    const spendable = keepSet?.has(input.key) ? Math.max(0, have - 1) : have;
    runs = Math.min(runs, Math.floor(spendable / input.amount));
    if (runs <= 0) {
      return 0;
    }
  }
  return runs;
};

const clampProducedTargetMirror = (
  stock: Map<string, number>,
  key: string,
  next: number,
  producedTargetItems: ReadonlySet<string>,
): void => {
  if (!key.startsWith(ITEM_PFX)) {
    return;
  }
  const itemId = key.slice(ITEM_PFX.length);
  if (!producedTargetItems.has(itemId)) {
    return;
  }
  const pKey = `${PROD_PFX}${itemId}`;
  if ((stock.get(pKey) ?? 0) <= next) {
    return;
  }
  if (next <= EPSILON) {
    stock.delete(pKey);
  } else {
    stock.set(pKey, next);
  }
};

const spendOpInputs = (
  op: ConstructiveOp,
  runs: number,
  stock: Map<string, number>,
  producedTargetItems: ReadonlySet<string>,
): void => {
  for (const input of op.inputs) {
    const have = stock.get(input.key) ?? 0;
    if (have === Number.POSITIVE_INFINITY) {
      continue;
    }
    const next = Math.max(0, have - input.amount * runs);
    if (next <= EPSILON) {
      stock.delete(input.key);
    } else {
      stock.set(input.key, next);
    }
    clampProducedTargetMirror(stock, input.key, next, producedTargetItems);
  }
};

const applyOpRuns = (params: {
  readonly op: ConstructiveOp;
  readonly runs: number;
  readonly stock: Map<string, number>;
  readonly runsMap: Map<string, number>;
  readonly producedTargetItems: ReadonlySet<string>;
}): void => {
  const { op, runs, stock, runsMap, producedTargetItems } = params;
  spendOpInputs(op, runs, stock, producedTargetItems);
  for (const output of op.outputs) {
    const delta = runs === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : output.amount * runs;
    stock.set(output.key, addBounded(stock.get(output.key) ?? 0, delta, capForKey(output.key)));
  }
  if (op.maxRuns !== Number.POSITIVE_INFINITY) {
    runsMap.set(op.id, addBounded(runsMap.get(op.id) ?? 0, runs));
  }
};

const computeScore = (stock: ReadonlyMap<string, number>, targetWeights: ReadonlyMap<string, number>): number => {
  let total = 0;
  for (const [key, weight] of targetWeights) {
    const qty = stock.get(key) ?? 0;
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

const applyVariantFurnitureDelta = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ConstructiveClosureView;
  readonly cone: ConeData;
  readonly list: readonly { readonly furniture: string; readonly count: number }[];
  readonly prefix: string;
  readonly stock: Map<string, number>;
}): void => {
  const { index, state, cone, list, prefix, stock } = params;
  for (const f of list) {
    if (f.count <= 0) {
      continue;
    }
    if (cone.coneFurniture.has(f.furniture)) {
      const key = `${prefix}${f.furniture}`;
      stock.set(key, addBounded(stock.get(key) ?? 0, f.count));
    }
    applyHousingSlotYields({ index, state, cone, furnId: f.furniture, count: f.count, stock });
  }
};

const applyVariantItemsAndLiquids = (
  variant: PlacementChoiceGroup['variants'][number],
  cone: ConeData,
  stock: Map<string, number>,
): void => {
  for (const row of variant.items) {
    if (cone.coneItems.has(row.item) && row.count > 0) {
      const key = `${ITEM_PFX}${row.item}`;
      stock.set(key, addBounded(stock.get(key) ?? 0, row.count));
    }
  }
  for (const liq of variant.liquids) {
    if (cone.coneLiquids.has(liq.liquid) && liq.volumeMicrolitres > 0) {
      const key = `${LIQ_PFX}${liq.liquid}`;
      stock.set(key, addBounded(stock.get(key) ?? 0, liq.volumeMicrolitres, MAX_LIQUID_MICROLITRES));
    }
  }
};

const applyVariantDeltaToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: ConstructiveClosureView;
  readonly variant: PlacementChoiceGroup['variants'][number];
  readonly cone: ConeData;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlySet<string>;
  readonly stock: Map<string, number>;
  readonly rolls: Map<string, number>;
  readonly pendingGroups: string[];
}): void => {
  const { index, state, variant, cone, relevantBudgets, relevantGroups, stock, rolls, pendingGroups } = params;
  applyVariantItemsAndLiquids(variant, cone, stock);
  applyVariantFurnitureDelta({
    index,
    state,
    cone,
    list: variant.removableFurniture,
    prefix: FURN_REM_PFX,
    stock,
  });
  applyVariantFurnitureDelta({ index, state, cone, list: variant.fixedFurniture, prefix: FURN_FIX_PFX, stock });
  for (const b of variant.boardings) {
    applyBoardingYields({ registry: index.registry, state, cone, boardingId: b.boarding, count: b.count, stock });
  }
  for (const r of variant.lootRolls) {
    if (r.rolls > 0 && relevantBudgets.has(r.budgetId)) {
      rolls.set(r.budgetId, addBounded(rolls.get(r.budgetId) ?? 0, r.rolls));
    }
  }
  for (const childId of variant.childGroups) {
    if (relevantGroups.has(childId)) {
      pendingGroups.push(childId);
    }
  }
};

const cloneSearchState = (s: SearchState): SearchState => ({
  stock: new Map(s.stock),
  runs: new Map(s.runs),
  rolls: new Map(s.rolls),
  pendingGroups: [...s.pendingGroups],
});

const serializeSearchState = (s: SearchState): string => {
  const stockPart = [...s.stock.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  const runsPart = [...s.runs.entries()]
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  const rollsPart = [...s.rolls.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  return `${stockPart}|${runsPart}|${rollsPart}|${s.pendingGroups.join(',')}`;
};

const analyzeOpContention = (
  cone: ConeData,
): { readonly uncontestedOps: readonly ConstructiveOp[]; readonly contestedOps: readonly ConstructiveOp[] } => {
  const consumersByKey = new Map<string, number>();
  const producedKeys = new Set<string>();
  const survivingNeeded = new Set<string>();
  for (const op of cone.ops) {
    for (const inp of op.inputs) {
      consumersByKey.set(inp.key, (consumersByKey.get(inp.key) ?? 0) + 1);
    }
    for (const out of op.outputs) {
      producedKeys.add(out.key);
    }
    for (const keep of op.minSurviving) {
      survivingNeeded.add(keep);
    }
  }
  const uncontestedOps: ConstructiveOp[] = [];
  const contestedOps: ConstructiveOp[] = [];
  for (const op of cone.ops) {
    const isUncontested =
      op.minSurviving.length === 0 &&
      op.inputs.every(
        (inp) =>
          (consumersByKey.get(inp.key) ?? 0) === 1 &&
          !cone.targetWeights.has(inp.key) &&
          !producedKeys.has(inp.key) &&
          !survivingNeeded.has(inp.key),
      );
    if (isUncontested) {
      uncontestedOps.push(op);
    } else {
      contestedOps.push(op);
    }
  }
  return { uncontestedOps, contestedOps };
};

const applySingleCollapsedBudget = (params: {
  readonly state: SearchState;
  readonly bId: string;
  readonly effectiveCount: number;
  readonly only: ConeBudgetOption;
  readonly budgetCount: number;
  readonly collapsedBudgetCount: Map<string, number>;
}): boolean => {
  const { state, bId, effectiveCount, only, budgetCount, collapsedBudgetCount } = params;
  let progressed = false;
  state.rolls.delete(bId);
  for (const delta of only.deltas) {
    const before = state.stock.get(delta.key) ?? 0;
    const addAmt =
      effectiveCount === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : delta.amount * effectiveCount;
    const after = addBounded(before, addAmt, capForKey(delta.key));
    if (after > before) {
      state.stock.set(delta.key, after);
      progressed = true;
    }
  }
  for (const sub of only.subRolls) {
    if (effectiveCount === Number.POSITIVE_INFINITY && (collapsedBudgetCount.get(sub.budgetId) ?? 0) > budgetCount) {
      continue;
    }
    const addRolls =
      effectiveCount === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : sub.count * effectiveCount;
    state.rolls.set(sub.budgetId, addBounded(state.rolls.get(sub.budgetId) ?? 0, addRolls));
    progressed = true;
  }
  return progressed;
};

const collapseSingleOptionBudgets = (
  state: SearchState,
  relevantBudgets: ReadonlyMap<string, ConeBudgetRef>,
  collapsedBudgetCount: Map<string, number>,
): boolean => {
  let progressed = false;
  for (const [bId, count] of [...state.rolls]) {
    const ref = count > 0 ? relevantBudgets.get(bId) : undefined;
    if (ref?.relevantOptions.length !== 1) {
      continue;
    }
    const prevVisits = collapsedBudgetCount.get(bId) ?? 0;
    const effectiveCount = prevVisits > relevantBudgets.size ? Number.POSITIVE_INFINITY : count;
    collapsedBudgetCount.set(bId, prevVisits + 1);
    if (
      applySingleCollapsedBudget({
        state,
        bId,
        effectiveCount,
        only: ref.relevantOptions[0]!,
        budgetCount: relevantBudgets.size,
        collapsedBudgetCount,
      })
    ) {
      progressed = true;
    }
  }
  return progressed;
};

const stepUncontestedOpsOnce = (
  state: SearchState,
  uncontestedOps: readonly ConstructiveOp[],
  exhaustedInfiniteOps: Set<string>,
  producedTargetItems: ReadonlySet<string>,
): boolean => {
  let progressed = false;
  for (const op of uncontestedOps) {
    if (exhaustedInfiniteOps.has(op.id)) {
      continue;
    }
    if (op.outputs.every((out) => (state.stock.get(out.key) ?? 0) === Number.POSITIVE_INFINITY)) {
      exhaustedInfiniteOps.add(op.id);
      continue;
    }
    const avail = opAvailableRuns(op, state.stock, state.runs.get(op.id) ?? 0);
    if (avail > 0) {
      applyOpRuns({ op, runs: avail, stock: state.stock, runsMap: state.runs, producedTargetItems });
      if (avail === Number.POSITIVE_INFINITY) {
        exhaustedInfiniteOps.add(op.id);
      }
      progressed = true;
    }
  }
  return progressed;
};

const collapseUncontested = (
  state: SearchState,
  uncontestedOps: readonly ConstructiveOp[],
  relevantBudgets: ReadonlyMap<string, ConeBudgetRef>,
  producedTargetItems: ReadonlySet<string>,
): void => {
  const collapsedBudgetCount = new Map<string, number>();
  const exhaustedInfiniteOps = new Set<string>();
  let progressed = true;
  while (progressed) {
    const budgetMoved = collapseSingleOptionBudgets(state, relevantBudgets, collapsedBudgetCount);
    const opsMoved = stepUncontestedOpsOnce(state, uncontestedOps, exhaustedInfiniteOps, producedTargetItems);
    progressed = budgetMoved || opsMoved;
  }
};

// ---- Self-Certifying Weak LP Duality Upper Bound ----

interface VerifiedDual {
  readonly weights: ReadonlyMap<string, number>;
  readonly finiteSlackOps: readonly { readonly op: ConstructiveOp; readonly gain: number }[];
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

const relaxDualPass = (
  ops: readonly ConstructiveOp[],
  weights: Map<string, number>,
  preferredInputKey: string | undefined,
  slotPick: number,
): boolean => {
  let raised = false;
  for (const op of ops) {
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

const buildCandidateDual = (
  cone: ConeData,
  preferredInputKey: string | undefined,
  slotPick: number,
): VerifiedDual | undefined => {
  const weights = new Map<string, number>(cone.targetWeights);
  const maxPasses = cone.ops.length + 3;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (!relaxDualPass(cone.ops, weights, preferredInputKey, slotPick)) {
      break;
    }
  }
  // Self-certify weak duality: every unbounded op must satisfy outVal <= inVal + DUAL_TOL.
  const finiteSlackOps: { readonly op: ConstructiveOp; readonly gain: number }[] = [];
  for (const op of cone.ops) {
    const gain = evalDualMap(op.outputs, weights) - evalDualMap(op.inputs, weights);
    if (gain <= DUAL_TOL) {
      continue;
    }
    if (op.maxRuns === Number.POSITIVE_INFINITY) {
      return undefined;
    }
    finiteSlackOps.push({ op, gain });
  }
  return { weights, finiteSlackOps };
};

const buildVerifiedDuals = (cone: ConeData): VerifiedDual[] => {
  const preferredKeys: (string | undefined)[] = [undefined];
  const seen = new Set<string>();
  for (const op of cone.ops) {
    if (!op.outputs.some((o) => cone.targetWeights.has(o.key))) {
      continue;
    }
    for (const inp of op.inputs) {
      if (!seen.has(inp.key)) {
        seen.add(inp.key);
        preferredKeys.push(inp.key);
      }
    }
    if (preferredKeys.length >= 12) {
      break;
    }
  }
  const duals: VerifiedDual[] = [];
  for (let i = 0; i < preferredKeys.length; i += 1) {
    const d = buildCandidateDual(cone, preferredKeys[i], i);
    if (d) {
      duals.push(d);
    }
  }
  return duals;
};

const evaluateBudgetDualMax = (params: {
  readonly budgetId: string;
  readonly weights: ReadonlyMap<string, number>;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly memo: Map<string, number>;
  readonly visiting: Set<string>;
}): number => {
  const { budgetId, weights, relevantBudgets, memo, visiting } = params;
  const cached = memo.get(budgetId);
  if (cached !== undefined) {
    return cached;
  }
  if (visiting.has(budgetId)) {
    return Number.POSITIVE_INFINITY;
  }
  const ref = relevantBudgets.get(budgetId);
  if (!ref) {
    memo.set(budgetId, 0);
    return 0;
  }
  visiting.add(budgetId);
  let best = 0;
  for (const opt of ref.relevantOptions) {
    let val = evalDualMap(opt.deltas, weights);
    for (const sub of opt.subRolls) {
      const subVal = evaluateBudgetDualMax({
        budgetId: sub.budgetId,
        weights,
        relevantBudgets,
        memo,
        visiting,
      });
      if (subVal === Number.POSITIVE_INFINITY) {
        val = Number.POSITIVE_INFINITY;
        break;
      }
      val += sub.count * subVal;
    }
    if (val > best) {
      best = val;
    }
  }
  visiting.delete(budgetId);
  memo.set(budgetId, best);
  return best;
};

const sumWeightedStock = (stock: ReadonlyMap<string, number>, weights: ReadonlyMap<string, number>): number => {
  let total = 0;
  for (const [k, qty] of stock) {
    const w = weights.get(k) ?? 0;
    if (w <= 0 || qty <= 0) {
      continue;
    }
    if (qty === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += w * qty;
  }
  return total;
};

const sumWeightedRolls = (rolls: ReadonlyMap<string, number>, budgetVals: ReadonlyMap<string, number>): number => {
  let total = 0;
  for (const [bId, cnt] of rolls) {
    const bv = budgetVals.get(bId) ?? 0;
    if (bv <= 0 || cnt <= 0) {
      continue;
    }
    if (bv === Number.POSITIVE_INFINITY || cnt === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += bv * cnt;
  }
  return total;
};

const evaluateVariantDualValue = (params: {
  readonly variant: PlacementChoiceGroup['variants'][number];
  readonly query: ConstructiveQuery;
  readonly cone: ConeData;
  readonly weights: ReadonlyMap<string, number>;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlySet<string>;
  readonly budgetMemo: Map<string, number>;
  readonly groupMemo: Map<string, number>;
}): number => {
  const { variant, query, cone, weights, relevantBudgets, relevantGroups, budgetMemo, groupMemo } = params;
  const tmpStock = new Map<string, number>();
  const tmpRolls = new Map<string, number>();
  const tmpChildren: string[] = [];
  applyVariantDeltaToPool({
    index: query.index,
    state: query.state,
    variant,
    cone,
    relevantBudgets,
    relevantGroups,
    stock: tmpStock,
    rolls: tmpRolls,
    pendingGroups: tmpChildren,
  });
  let val = sumWeightedStock(tmpStock, weights);
  if (val === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  for (const [bId, cnt] of tmpRolls) {
    if (cnt <= 0) {
      continue;
    }
    const bVal = evaluateBudgetDualMax({
      budgetId: bId,
      weights,
      relevantBudgets,
      memo: budgetMemo,
      visiting: new Set(),
    });
    if (bVal === Number.POSITIVE_INFINITY || cnt === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    val += cnt * bVal;
  }
  for (const childId of tmpChildren) {
    const cVal = evaluateGroupDualMax({
      groupId: childId,
      query,
      cone,
      weights,
      relevantBudgets,
      relevantGroups,
      budgetMemo,
      groupMemo,
    });
    if (cVal === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    val += cVal;
  }
  return val;
};

const evaluateGroupDualMax = (params: {
  readonly groupId: string;
  readonly query: ConstructiveQuery;
  readonly cone: ConeData;
  readonly weights: ReadonlyMap<string, number>;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlySet<string>;
  readonly budgetMemo: Map<string, number>;
  readonly groupMemo: Map<string, number>;
}): number => {
  const { groupId, query, groupMemo } = params;
  const cached = groupMemo.get(groupId);
  if (cached !== undefined) {
    return cached;
  }
  const group = query.world.placementChoiceGroups.get(groupId);
  if (!group) {
    groupMemo.set(groupId, 0);
    return 0;
  }
  let best = 0;
  for (const variant of group.variants) {
    best = Math.max(best, evaluateVariantDualValue({ ...params, variant }));
  }
  groupMemo.set(groupId, best);
  return best;
};

interface PreparedDual {
  readonly dual: VerifiedDual;
  readonly budgetVals: ReadonlyMap<string, number>;
  readonly groupVals: ReadonlyMap<string, number>;
}

const evalPreparedDual = (p: PreparedDual, s: SearchState): number => {
  const stockPart = sumWeightedStock(s.stock, p.dual.weights);
  if (stockPart === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  const rollPart = sumWeightedRolls(s.rolls, p.budgetVals);
  if (rollPart === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  let total = stockPart + rollPart;
  for (const gId of s.pendingGroups) {
    const gv = p.groupVals.get(gId) ?? 0;
    if (gv === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += gv;
  }
  for (const slack of p.dual.finiteSlackOps) {
    const rem = Math.max(0, slack.op.maxRuns - (s.runs.get(slack.op.id) ?? 0));
    total += rem * slack.gain;
  }
  return total;
};

interface DualEvaluator {
  readonly upperBound: (s: SearchState) => number;
}

const createDualEvaluator = (params: {
  readonly query: ConstructiveQuery;
  readonly cone: ConeData;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlySet<string>;
}): DualEvaluator => {
  const { query, cone, relevantBudgets, relevantGroups } = params;
  const prepared: PreparedDual[] = buildVerifiedDuals(cone).map((dual) => {
    const budgetVals = new Map<string, number>();
    const groupVals = new Map<string, number>();
    for (const bId of relevantBudgets.keys()) {
      evaluateBudgetDualMax({
        budgetId: bId,
        weights: dual.weights,
        relevantBudgets,
        memo: budgetVals,
        visiting: new Set(),
      });
    }
    for (const gId of relevantGroups) {
      evaluateGroupDualMax({
        groupId: gId,
        query,
        cone,
        weights: dual.weights,
        relevantBudgets,
        relevantGroups,
        budgetMemo: budgetVals,
        groupMemo: groupVals,
      });
    }
    return { dual, budgetVals, groupVals };
  });
  return {
    upperBound: (s: SearchState): number =>
      prepared.reduce((best, p) => Math.min(best, evalPreparedDual(p, s)), Number.POSITIVE_INFINITY),
  };
};

// ---- Fast Target-Directed Sound Greedy Witness ----

const collectNeededKeysBackward = (cone: ConeData, contestedOps: readonly ConstructiveOp[]): Set<string> => {
  const needed = new Set<string>(cone.targetWeights.keys());
  const queue = [...needed];
  while (queue.length > 0) {
    const key = queue.pop()!;
    for (const op of contestedOps) {
      if (!op.outputs.some((o) => o.key === key)) {
        continue;
      }
      for (const inp of op.inputs) {
        if (!needed.has(inp.key)) {
          needed.add(inp.key);
          queue.push(inp.key);
        }
      }
    }
  }
  return needed;
};

const pickGreedyTargetOp = (
  s: SearchState,
  cone: ConeData,
  contestedOps: readonly ConstructiveOp[],
): { readonly op: ConstructiveOp; readonly avail: number } | undefined => {
  let best: { readonly op: ConstructiveOp; readonly avail: number; readonly gain: number } | undefined;
  for (const op of contestedOps) {
    const avail = opAvailableRuns(op, s.stock, s.runs.get(op.id) ?? 0);
    if (avail <= 0) {
      continue;
    }
    const gain = evalDualMap(op.outputs, cone.targetWeights) - evalDualMap(op.inputs, cone.targetWeights);
    if (gain > EPSILON && (!best || gain > best.gain)) {
      best = { op, avail, gain };
    }
  }
  return best;
};

const collectMissingForOp = (params: {
  readonly op: ConstructiveOp;
  readonly stock: ReadonlyMap<string, number>;
  readonly missing: Set<string>;
  readonly wanted: Set<string>;
  readonly queue: string[];
}): void => {
  const { op, stock, missing, wanted, queue } = params;
  const keepSet = op.minSurviving.length > 0 ? new Set(op.minSurviving) : undefined;
  for (const inp of op.inputs) {
    const need = inp.amount + (keepSet?.has(inp.key) ? 1 : 0);
    if ((stock.get(inp.key) ?? 0) < need) {
      missing.add(inp.key);
      if (!wanted.has(inp.key)) {
        wanted.add(inp.key);
        queue.push(inp.key);
      }
    }
  }
};

const findMissingInputsForTargets = (
  s: SearchState,
  cone: ConeData,
  contestedOps: readonly ConstructiveOp[],
): Set<string> => {
  const wanted = new Set<string>(cone.targetWeights.keys());
  const missing = new Set<string>();
  const queue = [...wanted];
  while (queue.length > 0) {
    const key = queue.pop()!;
    for (const op of contestedOps) {
      if (op.outputs.some((o) => o.key === key)) {
        collectMissingForOp({ op, stock: s.stock, missing, wanted, queue });
      }
    }
  }
  return missing;
};

const scoreGreedyVariant = (params: {
  readonly query: ConstructiveQuery;
  readonly cone: ConeData;
  readonly variant: PlacementChoiceGroup['variants'][number];
  readonly missing: ReadonlySet<string>;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlySet<string>;
}): number => {
  const { query, cone, variant, missing, relevantBudgets, relevantGroups } = params;
  const tmpStock = new Map<string, number>();
  const tmpRolls = new Map<string, number>();
  const tmpChildren: string[] = [];
  applyVariantDeltaToPool({
    index: query.index,
    state: query.state,
    variant,
    cone,
    relevantBudgets,
    relevantGroups,
    stock: tmpStock,
    rolls: tmpRolls,
    pendingGroups: tmpChildren,
  });
  let hits = 0;
  for (const [k, qty] of tmpStock) {
    if (qty > 0 && (missing.has(k) || cone.targetWeights.has(k))) {
      hits += qty;
    }
  }
  for (const cnt of tmpRolls.values()) {
    hits += cnt * 0.1;
  }
  return hits;
};

const tryGreedyResolveGroup = (params: {
  readonly query: ConstructiveQuery;
  readonly cone: ConeData;
  readonly s: SearchState;
  readonly missing: ReadonlySet<string>;
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlySet<string>;
}): boolean => {
  const { query, cone, s, missing, relevantBudgets, relevantGroups } = params;
  const gId = s.pendingGroups.shift()!;
  const group = query.world.placementChoiceGroups.get(gId);
  if (!group || group.variants.length === 0) {
    return true;
  }
  let bestVar = group.variants[0]!;
  let bestHits = -1;
  for (const variant of group.variants) {
    const hits = scoreGreedyVariant({ query, cone, variant, missing, relevantBudgets, relevantGroups });
    if (hits > bestHits) {
      bestHits = hits;
      bestVar = variant;
    }
  }
  applyVariantDeltaToPool({
    index: query.index,
    state: query.state,
    variant: bestVar,
    cone,
    relevantBudgets,
    relevantGroups,
    stock: s.stock,
    rolls: s.rolls,
    pendingGroups: s.pendingGroups,
  });
  return true;
};

const tryGreedyResolveRoll = (
  cone: ConeData,
  s: SearchState,
  missing: ReadonlySet<string>,
  relevantBudgets: ReadonlyMap<string, ConeBudgetRef>,
): boolean => {
  for (const [bId, rollCount] of s.rolls) {
    const ref = rollCount > 0 ? relevantBudgets.get(bId) : undefined;
    if (!ref) {
      continue;
    }
    const chosen =
      ref.relevantOptions.find((opt) => opt.deltas.some((d) => missing.has(d.key) || cone.targetWeights.has(d.key))) ??
      ref.relevantOptions[0]!;
    if (rollCount <= 1) {
      s.rolls.delete(bId);
    } else {
      s.rolls.set(bId, rollCount - 1);
    }
    for (const delta of chosen.deltas) {
      s.stock.set(delta.key, addBounded(s.stock.get(delta.key) ?? 0, delta.amount, capForKey(delta.key)));
    }
    for (const sub of chosen.subRolls) {
      s.rolls.set(sub.budgetId, addBounded(s.rolls.get(sub.budgetId) ?? 0, sub.count));
    }
    return true;
  }
  return false;
};

const stepGreedyWitnessOnce = (params: {
  readonly query: ConstructiveQuery;
  readonly cone: ConeData;
  readonly s: SearchState;
  readonly contestedOps: readonly ConstructiveOp[];
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlySet<string>;
  readonly allNeeded: ReadonlySet<string>;
}): boolean => {
  const { query, cone, s, contestedOps, relevantBudgets, relevantGroups, allNeeded } = params;
  const targetOp = pickGreedyTargetOp(s, cone, contestedOps);
  if (targetOp) {
    const runs = targetOp.avail === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : 1;
    applyOpRuns({
      op: targetOp.op,
      runs,
      stock: s.stock,
      runsMap: s.runs,
      producedTargetItems: cone.producedTargetItems,
    });
    return true;
  }
  const missing = findMissingInputsForTargets(s, cone, contestedOps);
  const producer = contestedOps.find(
    (op) =>
      op.outputs.some((o) => missing.has(o.key)) &&
      op.inputs.every((i) => !cone.targetWeights.has(i.key)) &&
      opAvailableRuns(op, s.stock, s.runs.get(op.id) ?? 0) > 0,
  );
  if (producer) {
    const avail = opAvailableRuns(producer, s.stock, s.runs.get(producer.id) ?? 0);
    applyOpRuns({
      op: producer,
      runs: avail === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : 1,
      stock: s.stock,
      runsMap: s.runs,
      producedTargetItems: cone.producedTargetItems,
    });
    return true;
  }
  const activeMissing = missing.size > 0 ? missing : allNeeded;
  if (s.pendingGroups.length > 0) {
    return tryGreedyResolveGroup({ query, cone, s, missing: activeMissing, relevantBudgets, relevantGroups });
  }
  return tryGreedyResolveRoll(cone, s, activeMissing, relevantBudgets);
};

const runGreedyWitness = (params: {
  readonly query: ConstructiveQuery;
  readonly cone: ConeData;
  readonly root: SearchState;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly contestedOps: readonly ConstructiveOp[];
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlySet<string>;
}): number => {
  const { query, cone, root, uncontestedOps, contestedOps, relevantBudgets, relevantGroups } = params;
  const s = cloneSearchState(root);
  let best = computeScore(s.stock, cone.targetWeights);
  const allNeeded = collectNeededKeysBackward(cone, contestedOps);

  for (let step = 0; step < 256; step += 1) {
    collapseUncontested(s, uncontestedOps, relevantBudgets, cone.producedTargetItems);
    best = Math.max(best, computeScore(s.stock, cone.targetWeights));
    if (best >= query.goal || best === Number.POSITIVE_INFINITY) {
      return best;
    }
    if (!stepGreedyWitnessOnce({ query, cone, s, contestedOps, relevantBudgets, relevantGroups, allNeeded })) {
      break;
    }
  }
  return Math.max(best, computeScore(s.stock, cone.targetWeights));
};

// ---- Bounded Exact DFS Fallback ----

interface DfsContext {
  readonly query: ConstructiveQuery;
  readonly cone: ConeData;
  readonly uncontestedOps: readonly ConstructiveOp[];
  readonly contestedOps: readonly ConstructiveOp[];
  readonly relevantBudgets: ReadonlyMap<string, ConeBudgetRef>;
  readonly relevantGroups: ReadonlySet<string>;
  readonly duals: DualEvaluator;
  readonly visited: Set<string>;
  best: number;
  expanded: number;
  exhausted: boolean;
}

const dfsResolvePendingGroup = (ctx: DfsContext, cur: SearchState, explore: (s: SearchState) => boolean): boolean => {
  const { query, cone, relevantBudgets, relevantGroups } = ctx;
  const groupId = cur.pendingGroups[0]!;
  const restGroups = cur.pendingGroups.slice(1);
  const group = query.world.placementChoiceGroups.get(groupId);
  if (!group) {
    return explore({ ...cloneSearchState(cur), pendingGroups: restGroups });
  }
  const seenVariantSigs = new Set<string>();
  for (const variant of group.variants) {
    const next = cloneSearchState(cur);
    next.pendingGroups.splice(0, next.pendingGroups.length, ...restGroups);
    applyVariantDeltaToPool({
      index: query.index,
      state: query.state,
      variant,
      cone,
      relevantBudgets,
      relevantGroups,
      stock: next.stock,
      rolls: next.rolls,
      pendingGroups: next.pendingGroups,
    });
    const vSig = serializeSearchState(next);
    if (seenVariantSigs.has(vSig)) {
      continue;
    }
    seenVariantSigs.add(vSig);
    if (explore(next)) {
      return true;
    }
  }
  return false;
};

const dfsSpendOneBudgetRoll = (
  ctx: DfsContext,
  cur: SearchState,
  bId: string,
  explore: (s: SearchState) => boolean,
): boolean => {
  const rollCount = cur.rolls.get(bId) ?? 0;
  const ref = ctx.relevantBudgets.get(bId);
  if (!ref || rollCount <= 0) {
    return false;
  }
  for (const opt of ref.relevantOptions) {
    const next = cloneSearchState(cur);
    if (rollCount <= 1) {
      next.rolls.delete(bId);
    } else {
      next.rolls.set(bId, rollCount - 1);
    }
    for (const delta of opt.deltas) {
      next.stock.set(delta.key, addBounded(next.stock.get(delta.key) ?? 0, delta.amount, capForKey(delta.key)));
    }
    for (const sub of opt.subRolls) {
      next.rolls.set(sub.budgetId, addBounded(next.rolls.get(sub.budgetId) ?? 0, sub.count));
    }
    if (explore(next)) {
      return true;
    }
  }
  return false;
};

const dfsBranchContestedOps = (ctx: DfsContext, cur: SearchState, explore: (s: SearchState) => boolean): boolean => {
  for (const op of ctx.contestedOps) {
    const avail = opAvailableRuns(op, cur.stock, cur.runs.get(op.id) ?? 0);
    if (avail <= 0) {
      continue;
    }
    const next = cloneSearchState(cur);
    applyOpRuns({
      op,
      runs: avail === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : 1,
      stock: next.stock,
      runsMap: next.runs,
      producedTargetItems: ctx.cone.producedTargetItems,
    });
    if (explore(next)) {
      return true;
    }
  }
  return false;
};

const shouldPruneByDual = (ctx: DfsContext, cur: SearchState): boolean => {
  const ub = ctx.duals.upperBound(cur);
  if (ub + DUAL_TOL <= ctx.best) {
    return true;
  }
  return Boolean(
    ctx.query.stopBelowGoal && ctx.query.goal < Number.POSITIVE_INFINITY && ub + DUAL_TOL < ctx.query.goal,
  );
};

const firstActiveBudgetId = (
  rolls: ReadonlyMap<string, number>,
  relevantBudgets: ReadonlyMap<string, ConeBudgetRef>,
): string | undefined => {
  for (const [bId, rollCount] of rolls) {
    if (rollCount > 0 && relevantBudgets.has(bId)) {
      return bId;
    }
  }
  return undefined;
};

const runBoundedDfs = (ctx: DfsContext, root: SearchState): void => {
  const { query, cone, uncontestedOps, relevantBudgets, visited } = ctx;
  const explore = (cur: SearchState): boolean => {
    collapseUncontested(cur, uncontestedOps, relevantBudgets, cone.producedTargetItems);
    ctx.best = Math.max(ctx.best, computeScore(cur.stock, cone.targetWeights));
    if (ctx.best >= query.goal || ctx.best === Number.POSITIVE_INFINITY) {
      return true;
    }
    if (shouldPruneByDual(ctx, cur)) {
      return false;
    }
    const key = serializeSearchState(cur);
    if (visited.has(key)) {
      return false;
    }
    visited.add(key);
    ctx.expanded += 1;
    if (ctx.expanded >= MAX_CONSTRUCTIVE_STATES) {
      ctx.exhausted = true;
      return true;
    }
    if (cur.pendingGroups.length > 0) {
      return dfsResolvePendingGroup(ctx, cur, explore);
    }
    const nextBudget = firstActiveBudgetId(cur.rolls, relevantBudgets);
    if (nextBudget !== undefined) {
      return dfsSpendOneBudgetRoll(ctx, cur, nextBudget, explore);
    }
    return dfsBranchContestedOps(ctx, cur, explore);
  };
  explore(root);
};

const hasReplenishingTarget = (query: ConstructiveQuery): boolean => {
  const { state } = query;
  for (const itemId of query.itemWeights?.keys() ?? []) {
    if (state.replenishingItems.has(itemId)) {
      return true;
    }
  }
  for (const liq of query.liquidWeights?.keys() ?? []) {
    if (state.replenishingLiquids.has(liq)) {
      return true;
    }
  }
  return false;
};

const seedInitialExclusiveSources = (
  query: ConstructiveQuery,
  cone: ConeData,
): {
  readonly relevantBudgets: Map<string, ConeBudgetRef>;
  readonly relevantGroups: Set<string>;
  readonly initialRolls: Map<string, number>;
  readonly initialPendingGroups: string[];
} => {
  const relevantBudgets = new Map<string, ConeBudgetRef>();
  const relevantGroups = new Set<string>();
  const initialRolls = new Map<string, number>();
  const initialPendingGroups: string[] = [];
  if (!query.directOnly) {
    const excl = collectRelevantExclusiveSources(query.world, cone);
    for (const [id, ref] of excl.relevantBudgets) {
      relevantBudgets.set(id, ref);
      if (ref.budget.initialRolls > 0) {
        initialRolls.set(id, ref.budget.initialRolls);
      }
    }
    for (const id of excl.relevantGroups) {
      relevantGroups.add(id);
      if (query.world.placementChoiceGroups.get(id)?.root) {
        initialPendingGroups.push(id);
      }
    }
  }
  return { relevantBudgets, relevantGroups, initialRolls, initialPendingGroups };
};

/**
 * Exact bounded constructive allocation witness: returns the maximum realizable target weight
 * (capped at `goal` when reached early) and `unproven: true` if `MAX_CONSTRUCTIVE_STATES` is hit
 * before proving optimality or reaching `goal`.
 */
export const solveConstructiveMaxTarget = (query: ConstructiveQuery): ConstructiveResult => {
  if (hasReplenishingTarget(query)) {
    return { value: Number.POSITIVE_INFINITY, unproven: false };
  }
  const cone = buildBackwardCone(query);
  const initialStock = seedDirectStock(query, cone);
  const directScore = computeScore(initialStock, cone.targetWeights);
  if (directScore >= query.goal) {
    return { value: directScore, unproven: false };
  }

  const { relevantBudgets, relevantGroups, initialRolls, initialPendingGroups } = seedInitialExclusiveSources(
    query,
    cone,
  );
  const { uncontestedOps, contestedOps } = analyzeOpContention(cone);
  const root: SearchState = {
    stock: initialStock,
    runs: new Map(),
    rolls: initialRolls,
    pendingGroups: initialPendingGroups,
  };
  collapseUncontested(root, uncontestedOps, relevantBudgets, cone.producedTargetItems);

  let best = computeScore(root.stock, cone.targetWeights);
  if (best >= query.goal || best === Number.POSITIVE_INFINITY) {
    return { value: best, unproven: false };
  }

  const duals = createDualEvaluator({ query, cone, relevantBudgets, relevantGroups });
  const rootUb = duals.upperBound(root);
  if (
    rootUb + DUAL_TOL <= best ||
    (query.stopBelowGoal && query.goal < Number.POSITIVE_INFINITY && rootUb + DUAL_TOL < query.goal)
  ) {
    return { value: best, unproven: false };
  }

  best = Math.max(
    best,
    runGreedyWitness({ query, cone, root, uncontestedOps, contestedOps, relevantBudgets, relevantGroups }),
  );
  if (best >= query.goal || best === Number.POSITIVE_INFINITY || rootUb + DUAL_TOL <= best) {
    return { value: best, unproven: false };
  }

  const ctx: DfsContext = {
    query,
    cone,
    uncontestedOps,
    contestedOps,
    relevantBudgets,
    relevantGroups,
    duals,
    visited: new Set(),
    best,
    expanded: 0,
    exhausted: false,
  };
  runBoundedDfs(ctx, root);
  return {
    value: ctx.best,
    unproven: ctx.exhausted && ctx.best < query.goal && ctx.best < Number.POSITIVE_INFINITY,
  };
};
