import type { Registry } from './content.ts';
import { maxAttainableToolLevels, maxRecoveryOutputs } from './disassembly.ts';
import { isPerishableDef } from './food.ts';
import { housingBlueprint, type SeededHousingPartSummary, seededHousingPartSummary } from './housing.ts';
import { addFactoryCreatedItems, addFactoryFittedChildren, defaultFittedEntries, itemStackLimit } from './items.ts';
import { type MaterialChoice, type MaterialOperation, materialCycle } from './materialCycles.ts';
import { blockTransitions, rubbleBlockIds } from './rubble.ts';
import type { BoardingDef, ContentSection, FurnitureDef, ItemDef, PartBlueprintDef, RecipeDef } from './schema.ts';

export interface ReversibleFamilyIssue {
  readonly section: ContentSection;
  readonly id: string;
  readonly path: string;
  readonly message: string;
}

interface RecoveryRoute {
  readonly name: string;
  readonly path: string;
  readonly intact: boolean;
  /** Per-unit recovery outputs from one recovered target unit (excluding target's own batch factory children). */
  readonly perUnit: ReadonlyMap<string, bigint>;
  /** Whether taking this route destroys degraded state or mints fresh condition/charge/exposure state. */
  readonly resetsState: boolean;
}

interface ResetOpMeta {
  readonly section: ContentSection;
  readonly id: string;
  readonly path: string;
  readonly role: 'craft' | 'recovery';
  readonly routeLabel?: string;
}

interface ResetGraph {
  readonly ops: MaterialOperation[];
  readonly objective: Set<string>;
  readonly meta: Map<MaterialOperation, ResetOpMeta>;
  nextGroup: number;
  limitExceeded: boolean;
  limitOrigin?: ResetOpMeta;
}

interface CraftedWorldTargets {
  readonly entities: ReadonlySet<string>;
  readonly boardings: ReadonlySet<string>;
  readonly blocks: ReadonlySet<string>;
}

const MAX_INTACT_TRAVERSAL_STEPS = 2_000_000;
const MAX_REVERSIBLE_FAMILY_ISSUES = 256;
const MAX_RESET_GRAPH_OPERATIONS = 65_536;

const appendAll = <T>(target: T[], items: readonly T[]): void => {
  for (const item of items) {
    target.push(item);
  }
};

interface IntactSccDag {
  readonly sccs: readonly (readonly string[])[];
  readonly sccOf: ReadonlyMap<string, number>;
  readonly cyclic: readonly boolean[];
  readonly multipliesInside: readonly boolean[];
  readonly reverseEdges: ReadonlyMap<number, readonly number[]>;
}

interface ResolveContext {
  readonly conditionCarrying: ReadonlySet<string>;
  readonly conditionYielding: ReadonlySet<string>;
  readonly toolLevels: ReadonlyMap<string, number>;
  readonly rubbleIds: ReadonlySet<string>;
  readonly intactRoutes: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>;
  readonly intactDag: IntactSccDag;
  readonly itemRoutesCache: Map<string, readonly RecoveryRoute[]>;
  readonly itemTargetCache: Map<string, ResolvedTarget>;
  readonly worldTargetCache: Map<string, ResolvedTarget>;
  readonly housingSummaryCache: Map<string, SeededHousingPartSummary>;
  intactStepsRemaining: number;
  issueCount: number;
  limitExceeded: boolean;
  issuesTruncated: boolean;
  truncatedOrigin?: Pick<ReversibleFamilyIssue, 'section' | 'id' | 'path'>;
  limitOrigin?: Pick<ReversibleFamilyIssue, 'section' | 'id' | 'path'>;
}

const addBigCount = (counts: Map<string, bigint>, item: string, delta: bigint): void => {
  const total = (counts.get(item) ?? 0n) + delta;
  if (total === 0n) {
    counts.delete(item);
  } else {
    counts.set(item, total);
  }
};

const addBigCounts = (target: Map<string, bigint>, source: ReadonlyMap<string, bigint>, scale = 1n): void => {
  if (scale <= 0n) {
    return;
  }
  for (const [item, count] of source) {
    addBigCount(target, item, count * scale);
  }
};

const fixedOutputs = (rows: readonly { item: string; count: number }[]): Map<string, bigint> => {
  const outputs = new Map<string, bigint>();
  for (const row of rows) {
    if (row.count > 0) {
      addBigCount(outputs, row.item, BigInt(row.count));
    }
  }
  return outputs;
};

const expandedOutputs = (registry: Registry, rows: readonly { item: string; count: number }[]): Map<string, bigint> => {
  const outputs = new Map<string, bigint>();
  for (const row of rows) {
    addFactoryCreatedItems(registry, outputs, row.item, row.count);
  }
  return outputs;
};

const factoryFittedOnly = (registry: Registry, itemId: string, count: number): Map<string, bigint> => {
  const outputs = new Map<string, bigint>();
  const def = registry.items.get(itemId);
  if (!def || count <= 0) {
    return outputs;
  }
  const total = BigInt(count);
  const limit = BigInt(itemStackLimit(def));
  addFactoryFittedChildren(registry, outputs, def.id, (total + limit - 1n) / limit);
  return outputs;
};

const targetBatchFactoryOutputs = (registry: Registry, recipe: RecipeDef): Map<string, bigint> =>
  'item' in recipe.result ? factoryFittedOnly(registry, recipe.result.item, recipe.result.count) : new Map();

const isPerishableItem = (registry: Registry, item: ItemDef): boolean => {
  if (item.serving && !registry.items.has(item.serving.food)) {
    return false;
  }
  return isPerishableDef(registry, item);
};

const isPerishableItemId = (registry: Registry, id: string): boolean => {
  const def = registry.items.get(id);
  return def !== undefined && isPerishableItem(registry, def);
};

const isConditionDegradableItem = (registry: Registry, item: ItemDef, conditionItems: ReadonlySet<string>): boolean =>
  item.wearable !== undefined ||
  item.weapon !== undefined ||
  item.firearm !== undefined ||
  item.tool !== undefined ||
  item.consumable !== undefined ||
  item.consumableSlot !== undefined ||
  item.vessel !== undefined ||
  item.container !== undefined ||
  item.light !== undefined ||
  item.igniter !== undefined ||
  item.explosive !== undefined ||
  item.trap !== undefined ||
  item.cable !== undefined ||
  item.vehicle !== undefined ||
  item.firearmAttachmentEffects !== undefined ||
  defaultFittedEntries(registry, item).length > 0 ||
  conditionItems.has(item.id);

const addBlueprintSlotItems = (slot: PartBlueprintDef['slots'][number], items: Set<string>): void => {
  for (const id of slot.accepts) {
    items.add(id);
  }
  if (slot.initial) {
    items.add(slot.initial.item);
  }
  if (slot.failed) {
    items.add(slot.failed.item);
  }
};

const addHousingConditionItems = (registry: Registry, items: Set<string>): void => {
  for (const blueprint of registry.partBlueprints.values()) {
    for (const slot of blueprint.slots) {
      addBlueprintSlotItems(slot, items);
    }
  }
  for (const furniture of registry.furniture.values()) {
    for (const requirement of furniture.power?.requires ?? []) {
      for (const id of requirement.parts) {
        items.add(id);
      }
    }
  }
};

const collectConditionItems = (registry: Registry): Set<string> => {
  const items = new Set<string>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair' && 'item' in recipe.result && !recipe.repair?.entity && !recipe.repair?.block) {
      items.add(recipe.result.item);
    }
  }
  addHousingConditionItems(registry, items);
  for (const blueprint of registry.vehicleBlueprints.values()) {
    for (const fitting of blueprint.fittings) {
      items.add(fitting.part);
    }
  }
  return items;
};

const bfsReach = (seeds: readonly string[], edges: ReadonlyMap<string, readonly string[]>): Set<string> => {
  const reached = new Set<string>(seeds);
  const queue = [...seeds];
  while (queue.length > 0) {
    const id = queue.pop()!;
    for (const next of edges.get(id) ?? []) {
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  return reached;
};

/**
 * In-place unpack (`Inventory.transform`) preserves `Item.condition` across types.
 * Track both items that can carry worn condition from a degradable item (`conditionCarrying`)
 * and items whose fresh creation at condition 1 can transform into one (`conditionYielding`).
 */
const computeConditionReach = (
  registry: Registry,
  conditionItems: ReadonlySet<string>,
): { conditionCarrying: Set<string>; conditionYielding: Set<string> } => {
  const seeds: string[] = [];
  const forward = new Map<string, string[]>();
  const backward = new Map<string, string[]>();
  for (const item of registry.items.values()) {
    if (isConditionDegradableItem(registry, item, conditionItems)) {
      seeds.push(item.id);
    }
    if (item.unpack?.inPlace) {
      const target = item.unpack.item;
      const fwd = forward.get(item.id) ?? [];
      fwd.push(target);
      forward.set(item.id, fwd);
      const bwd = backward.get(target) ?? [];
      bwd.push(item.id);
      backward.set(target, bwd);
    }
  }
  return {
    conditionCarrying: bfsReach(seeds, forward),
    conditionYielding: bfsReach(seeds, backward),
  };
};

const anyConditionYielding = (yields: ReadonlyMap<string, bigint>, context: ResolveContext): boolean => {
  for (const [item, count] of yields) {
    if (count > 0n && context.conditionYielding.has(item)) {
      return true;
    }
  }
  return false;
};

const anyPerishableYield = (registry: Registry, yields: ReadonlyMap<string, bigint>): boolean => {
  for (const [item, count] of yields) {
    if (count > 0n && isPerishableItemId(registry, item)) {
      return true;
    }
  }
  return false;
};

const anyYieldResetsState = (
  registry: Registry,
  yields: ReadonlyMap<string, bigint>,
  context: ResolveContext,
): boolean => anyConditionYielding(yields, context) || anyPerishableYield(registry, yields);

const isStateCarryingInput = (registry: Registry, itemId: string, context: ResolveContext): boolean =>
  context.conditionCarrying.has(itemId) || isPerishableItemId(registry, itemId);

const isReplenishableItem = (registry: Registry, item: ItemDef): boolean =>
  item.consumable !== undefined ||
  item.igniter !== undefined ||
  item.light?.burnTimeGameHours !== undefined ||
  item.vessel?.initialContents.kind === 'filled' ||
  isPerishableItem(registry, item) ||
  defaultFittedEntries(registry, item).length > 0;

const dominatesOutputs = (candidate: ReadonlyMap<string, bigint>, baseline: ReadonlyMap<string, bigint>): boolean => {
  if (candidate.size === 0 || baseline.size === 0) {
    return false;
  }
  for (const [item, count] of baseline) {
    if ((candidate.get(item) ?? 0n) < count) {
      return false;
    }
  }
  return true;
};

interface AnalyzedInputs {
  readonly guaranteedMin: ReadonlyMap<string, bigint>;
  readonly maxInput: ReadonlyMap<string, bigint>;
  readonly allSolidInputs: ReadonlySet<string>;
}

const minHomogeneousSolidCount = (group: RecipeDef['components'][number]): { item: string; count: bigint } | null => {
  if (group.length === 0) {
    return null;
  }
  const first = group[0]!;
  if (!('item' in first)) {
    return null;
  }
  let minCount = BigInt(first.count);
  for (let i = 1; i < group.length; i += 1) {
    const row = group[i]!;
    if (!('item' in row) || row.item !== first.item) {
      return null;
    }
    const count = BigInt(row.count);
    if (count < minCount) {
      minCount = count;
    }
  }
  return { item: first.item, count: minCount };
};

const analyzeRecipeInputs = (recipe: RecipeDef): AnalyzedInputs => {
  const guaranteedMin = new Map<string, bigint>();
  const maxInput = new Map<string, bigint>();
  const allSolidInputs = new Set<string>();
  for (const group of recipe.components) {
    const groupMax = new Map<string, bigint>();
    for (const row of group) {
      if (!('item' in row)) {
        continue;
      }
      allSolidInputs.add(row.item);
      const count = BigInt(row.count);
      if (count > (groupMax.get(row.item) ?? 0n)) {
        groupMax.set(row.item, count);
      }
    }
    addBigCounts(maxInput, groupMax);
    const homogeneous = minHomogeneousSolidCount(group);
    if (homogeneous) {
      addBigCount(guaranteedMin, homogeneous.item, homogeneous.count);
    }
  }
  return { guaranteedMin, maxInput, allSolidInputs };
};

const unpackRoute = (registry: Registry, item: ItemDef, context: ResolveContext): RecoveryRoute => {
  const unpack = item.unpack!;
  const payload = [{ item: unpack.item, count: unpack.count }];
  const sourcePerishable = isPerishableItem(registry, item);
  const payloadPerishable = isPerishableItemId(registry, unpack.item);
  if (unpack.inPlace) {
    // In-place opening keeps the instance (condition, slots, and matching perishable exposure).
    // Admission rejects dropping perishability (`content.ts`, `checkVessels`), so only non-perishable -> perishable mints state.
    return {
      name: 'unpack',
      path: '.unpack',
      intact: true,
      perUnit: fixedOutputs(payload),
      resetsState: !sourcePerishable && payloadPerishable,
    };
  }
  // Non-in-place unpack creates fresh condition=1 instances and fresh fitted children,
  // preserving food exposure only on the top-level payload when both sides are perishable (`Unpacking.createOutput`).
  const perUnit = expandedOutputs(registry, payload);
  const fittedChildren = factoryFittedOnly(registry, unpack.item, unpack.count);
  const resetsState =
    context.conditionCarrying.has(item.id) ||
    anyConditionYielding(perUnit, context) ||
    sourcePerishable !== payloadPerishable ||
    anyPerishableYield(registry, fittedChildren);
  return { name: 'unpack', path: '.unpack', intact: true, perUnit, resetsState };
};

const itemRoutes = (registry: Registry, item: ItemDef, context: ResolveContext): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  const sourceDestructiveReset = isStateCarryingInput(registry, item.id, context);
  if (item.disassembly) {
    const perUnit = expandedOutputs(registry, maxRecoveryOutputs(registry, item.disassembly, context.toolLevels));
    routes.push({
      name: 'disassembly',
      path: '.disassembly.yields',
      intact: true,
      perUnit,
      resetsState: sourceDestructiveReset || anyYieldResetsState(registry, perUnit, context),
    });
  }
  if (item.salvage) {
    const perUnit = expandedOutputs(registry, item.salvage);
    routes.push({
      name: 'salvage',
      path: '.salvage',
      intact: false,
      perUnit,
      resetsState: sourceDestructiveReset || anyYieldResetsState(registry, perUnit, context),
    });
  }
  if (item.unpack) {
    routes.push(unpackRoute(registry, item, context));
  }
  return routes;
};

const cachedItemRoutes = (registry: Registry, item: ItemDef, context: ResolveContext): readonly RecoveryRoute[] => {
  const existing = context.itemRoutesCache.get(item.id);
  if (existing) {
    return existing;
  }
  const routes = itemRoutes(registry, item, context);
  context.itemRoutesCache.set(item.id, routes);
  return routes;
};

const cachedHousingSummary = (blueprint: PartBlueprintDef, context: ResolveContext): SeededHousingPartSummary => {
  const existing = context.housingSummaryCache.get(blueprint.id);
  if (existing) {
    return existing;
  }
  const summary = seededHousingPartSummary(blueprint);
  context.housingSummaryCache.set(blueprint.id, summary);
  return summary;
};

const housingBaselineRows = (summary: SeededHousingPartSummary): { item: string; count: number }[] => {
  const rows: { item: string; count: number }[] = summary.fixed.map(({ item, count }) => ({ item, count }));
  for (const group of summary.failureGroups) {
    if (group.initial !== undefined) {
      rows.push({ item: group.initial, count: group.count });
    }
  }
  return rows;
};

const hasAnyHousingPart = (summary: SeededHousingPartSummary | undefined): boolean =>
  summary !== undefined &&
  (summary.fixed.length > 0 ||
    summary.failureGroups.some((group) => group.initial !== undefined || group.failed !== undefined));

const windowShardYields = (furniture: FurnitureDef): readonly { item: string; count: number }[] =>
  furniture.window?.initialPane === 'intact'
    ? [{ item: furniture.window.shards.item, count: furniture.window.shards.count }]
    : [];

const furnitureRoutes = (
  registry: Registry,
  furniture: FurnitureDef,
  context: ResolveContext,
  summary: SeededHousingPartSummary | undefined,
): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  const shards = windowShardYields(furniture);
  const seeded = [...(summary ? housingBaselineRows(summary) : []), ...shards];
  const takeApart = furniture.takeApart?.yield
    ? maxRecoveryOutputs(registry, furniture.takeApart.yield, context.toolLevels)
    : undefined;
  const debris = furniture.ruin?.debris;
  if (takeApart) {
    const perUnit = expandedOutputs(registry, [...seeded, ...takeApart]);
    routes.push({
      name: 'takeApart',
      path: '.takeApart.yield',
      intact: true,
      perUnit,
      resetsState: anyYieldResetsState(registry, perUnit, context),
    });
  }
  if (debris) {
    const perUnit = expandedOutputs(registry, [...seeded, ...debris]);
    routes.push({
      name: 'ruin.debris',
      path: '.ruin.debris',
      intact: false,
      perUnit,
      resetsState: anyYieldResetsState(registry, perUnit, context),
    });
  }
  if (!takeApart && hasAnyHousingPart(summary)) {
    const perUnit = expandedOutputs(registry, seeded);
    routes.push({
      name: 'takeApart.parts',
      path: '.takeApart.parts',
      intact: true,
      perUnit,
      resetsState: anyYieldResetsState(registry, perUnit, context),
    });
  }
  if (routes.length === 0 && shards.length > 0) {
    const perUnit = expandedOutputs(registry, shards);
    routes.push({
      name: 'window.shards',
      path: '.window.shards',
      intact: false,
      perUnit,
      resetsState: anyYieldResetsState(registry, perUnit, context),
    });
  }
  return routes;
};

const housingAchievableSeeds = (
  registry: Registry,
  furniture: FurnitureDef,
  summary: SeededHousingPartSummary,
  context: ResolveContext,
): Set<string> => {
  const seeds = new Set<string>();
  const addRows = (rows: readonly { item: string; count: number }[]) => {
    if (rows.length > 0) {
      addPositiveKeys(seeds, expandedOutputs(registry, rows));
    }
  };
  addRows(summary.fixed);
  addRows(windowShardYields(furniture));
  if (furniture.takeApart?.yield) {
    addRows(maxRecoveryOutputs(registry, furniture.takeApart.yield, context.toolLevels));
  }
  if (furniture.ruin?.debris) {
    addRows(furniture.ruin.debris);
  }
  for (const group of summary.failureGroups) {
    // An initial item appears in some achievable outcome iff another slot can take the mandatory failure.
    if (group.initial !== undefined && (group.count > 1 || summary.failureGroups.length > 1)) {
      addRows([{ item: group.initial, count: 1 }]);
    }
    if (group.failed !== undefined) {
      addRows([{ item: group.failed, count: 1 }]);
    }
  }
  return seeds;
};

const boardingRoutes = (registry: Registry, boarding: BoardingDef, context: ResolveContext): RecoveryRoute[] => {
  if (!boarding.takeApart) {
    return [];
  }
  const perUnit = expandedOutputs(registry, maxRecoveryOutputs(registry, boarding.takeApart, context.toolLevels));
  return [
    {
      name: 'takeApart',
      path: '.takeApart',
      intact: true,
      perUnit,
      resetsState: anyYieldResetsState(registry, perUnit, context),
    },
  ];
};

const placedBlockIds = (recipe: RecipeDef): string[] => {
  if (!('block' in recipe.result)) {
    return [];
  }
  return recipe.facingBlocks ? [...new Set([recipe.facingBlocks.x, recipe.facingBlocks.z])] : [recipe.result.block];
};

const blockRoutes = (registry: Registry, startId: string, context: ResolveContext): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  const seen = new Set<string>();
  const queue = [startId];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const step = blockTransitions(registry, id, context.rubbleIds);
    for (const { route, items } of step.yields) {
      const perUnit = expandedOutputs(registry, items);
      if (perUnit.size > 0) {
        routes.push({
          name: route,
          path: '.material',
          intact: false,
          perUnit,
          resetsState: anyYieldResetsState(registry, perUnit, context),
        });
      }
    }
    appendAll(queue, step.nextBlocks);
  }
  return routes;
};

interface ResolvedTarget {
  readonly key: string;
  readonly targetId: string;
  readonly degradable: boolean;
  readonly routes: readonly RecoveryRoute[];
  readonly housing?: SeededHousingPartSummary | undefined;
  readonly achievableSeeds?: ReadonlySet<string> | undefined;
}

const resolveEntityTarget = (registry: Registry, entityId: string, context: ResolveContext): ResolvedTarget[] => {
  const key = `entity:${entityId}`;
  const cached = context.worldTargetCache.get(key);
  if (cached) {
    return [cached];
  }
  const furniture = registry.furniture.get(entityId);
  if (!furniture) {
    return [];
  }
  const blueprint = housingBlueprint(registry, furniture.id);
  const summary = blueprint ? cachedHousingSummary(blueprint, context) : undefined;
  const hasFailure = summary !== undefined && summary.failureGroups.length > 0;
  const resolved: ResolvedTarget = {
    key,
    targetId: furniture.id,
    degradable: true,
    routes: furnitureRoutes(registry, furniture, context, summary),
    ...(hasFailure
      ? { housing: summary, achievableSeeds: housingAchievableSeeds(registry, furniture, summary, context) }
      : {}),
  };
  context.worldTargetCache.set(key, resolved);
  return [resolved];
};

const resolveBlockTargets = (registry: Registry, recipe: RecipeDef, context: ResolveContext): ResolvedTarget[] => {
  const targets: ResolvedTarget[] = [];
  for (const id of placedBlockIds(recipe)) {
    const key = `block:${id}`;
    const cached = context.worldTargetCache.get(key);
    if (cached) {
      targets.push(cached);
      continue;
    }
    const block = registry.blocks[registry.blockIds.get(id) ?? -1];
    if (!block) {
      continue;
    }
    const resolved: ResolvedTarget = {
      key,
      targetId: block.id,
      degradable: block.solid && registry.blockMaterials.get(block.material)?.breakable === true,
      routes: blockRoutes(registry, block.id, context),
    };
    context.worldTargetCache.set(key, resolved);
    targets.push(resolved);
  }
  return targets;
};

const resolveTargets = (registry: Registry, recipe: RecipeDef, context: ResolveContext): ResolvedTarget[] => {
  const { result } = recipe;
  if ('item' in result) {
    const cached = context.itemTargetCache.get(result.item);
    if (cached) {
      return [cached];
    }
    const item = registry.items.get(result.item);
    if (!item) {
      return [];
    }
    const resolved: ResolvedTarget = {
      key: `item:${item.id}`,
      targetId: item.id,
      degradable: context.conditionYielding.has(item.id) || isPerishableItem(registry, item),
      routes: [],
    };
    context.itemTargetCache.set(item.id, resolved);
    return [resolved];
  }
  if ('entity' in result) {
    return resolveEntityTarget(registry, result.entity, context);
  }
  if ('boarding' in result) {
    const key = `boarding:${result.boarding}`;
    const cached = context.worldTargetCache.get(key);
    if (cached) {
      return [cached];
    }
    const boarding = registry.boardings.get(result.boarding);
    if (!boarding) {
      return [];
    }
    const resolved: ResolvedTarget = {
      key,
      targetId: boarding.id,
      degradable: true,
      routes: boardingRoutes(registry, boarding, context),
    };
    context.worldTargetCache.set(key, resolved);
    return [resolved];
  }
  return resolveBlockTargets(registry, recipe, context);
};

interface FamilyMember {
  readonly recipe: RecipeDef;
  readonly target: ResolvedTarget;
  readonly inputs: AnalyzedInputs;
}

interface NormalizedRequirementRange {
  seen: number;
  maxNum: bigint;
  maxDen: bigint;
  minNum: bigint;
  minDen: bigint;
}

const recordRequirementRange = (
  ranges: Map<string, NormalizedRequirementRange>,
  item: string,
  bounds: { readonly max: bigint; readonly min: bigint; readonly count: bigint },
): void => {
  const { max, min, count } = bounds;
  const range = ranges.get(item);
  if (!range) {
    ranges.set(item, { seen: 1, maxNum: max, maxDen: count, minNum: min, minDen: count });
    return;
  }
  range.seen += 1;
  if (max * range.maxDen > range.maxNum * count) {
    range.maxNum = max;
    range.maxDen = count;
  }
  if (min * range.minDen < range.minNum * count) {
    range.minNum = min;
    range.minDen = count;
  }
};

/**
 * Items whose per-unit input requirement varies across a target's producing recipes or alternative slots.
 * Single-recipe fixed inputs (such as a bounded fastener exchange) are excluded.
 */
const familyAlternativeItems = (family: readonly FamilyMember[]): Set<string> => {
  const ranges = new Map<string, NormalizedRequirementRange>();
  for (const { recipe, inputs } of family) {
    const count = BigInt(recipe.result.count);
    for (const item of inputs.allSolidInputs) {
      recordRequirementRange(ranges, item, {
        max: inputs.maxInput.get(item) ?? 0n,
        min: inputs.guaranteedMin.get(item) ?? 0n,
        count,
      });
    }
  }
  const items = new Set<string>();
  for (const [item, range] of ranges) {
    // Any recipe in the family that omits this input has guaranteed minimum 0 per unit.
    const trueMinNum = range.seen < family.length ? 0n : range.minNum;
    const trueMinDen = range.seen < family.length ? 1n : range.minDen;
    if (range.maxNum * trueMinDen > trueMinNum * range.maxDen) {
      items.add(item);
    }
  }
  return items;
};

const buildIntactRouteMap = (
  registry: Registry,
  toolLevels: ReadonlyMap<string, number>,
): Map<string, ReadonlyMap<string, bigint>[]> => {
  const routes = new Map<string, ReadonlyMap<string, bigint>[]>();
  for (const item of registry.items.values()) {
    const list: ReadonlyMap<string, bigint>[] = [];
    if (item.disassembly) {
      list.push(expandedOutputs(registry, maxRecoveryOutputs(registry, item.disassembly, toolLevels)));
    }
    if (item.unpack) {
      const payload = [{ item: item.unpack.item, count: item.unpack.count }];
      list.push(item.unpack.inPlace ? fixedOutputs(payload) : expandedOutputs(registry, payload));
    }
    if (list.length > 0) {
      routes.set(item.id, list);
    }
  }
  return routes;
};

const positiveRouteChildren = (
  id: string,
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): string[] => {
  const children = new Set<string>();
  for (const route of routeMap.get(id) ?? []) {
    for (const [child, qty] of route) {
      if (qty > 0n) {
        children.add(child);
      }
    }
  }
  return [...children];
};

interface TarjanFrame {
  readonly id: string;
  readonly selfIndex: number;
  readonly children: readonly string[];
  next: number;
}

/** Strongly connected components in reverse topological order (sinks first), via iterative Tarjan's algorithm. */
const tarjanSccs = (
  nodes: readonly string[],
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): string[][] => {
  let nextIndex = 0;
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const popScc = (root: string): string[] => {
    const scc: string[] = [];
    while (stack.length > 0) {
      const member = stack.pop()!;
      onStack.delete(member);
      scc.push(member);
      if (member === root) {
        break;
      }
    }
    return scc;
  };

  const pushFrame = (callStack: TarjanFrame[], id: string): void => {
    const selfIndex = nextIndex;
    nextIndex += 1;
    index.set(id, selfIndex);
    lowlink.set(id, selfIndex);
    stack.push(id);
    onStack.add(id);
    callStack.push({ id, selfIndex, children: positiveRouteChildren(id, routeMap), next: 0 });
  };

  const advanceFrame = (callStack: TarjanFrame[], frame: TarjanFrame): boolean => {
    if (frame.next >= frame.children.length) {
      return false;
    }
    const child = frame.children[frame.next]!;
    frame.next += 1;
    if (!index.has(child)) {
      pushFrame(callStack, child);
    } else if (onStack.has(child)) {
      lowlink.set(frame.id, Math.min(lowlink.get(frame.id)!, index.get(child)!));
    }
    return true;
  };

  const visitComponent = (start: string): void => {
    const callStack: TarjanFrame[] = [];
    pushFrame(callStack, start);
    while (callStack.length > 0) {
      const frame = callStack.at(-1)!;
      if (advanceFrame(callStack, frame)) {
        continue;
      }
      callStack.pop();
      if (lowlink.get(frame.id) === frame.selfIndex) {
        sccs.push(popScc(frame.id));
      }
      const parent = callStack.at(-1);
      if (parent) {
        lowlink.set(parent.id, Math.min(lowlink.get(parent.id)!, lowlink.get(frame.id)!));
      }
    }
  };

  for (const id of nodes) {
    if (!index.has(id)) {
      visitComponent(id);
    }
  }
  return sccs;
};

const hasSelfIntactLoop = (
  id: string,
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): boolean => (routeMap.get(id) ?? []).some((route) => (route.get(id) ?? 0n) > 0n);

const countInsideScc = (
  route: ReadonlyMap<string, bigint>,
  sccIndex: number,
  sccOf: ReadonlyMap<string, number>,
): bigint => {
  let total = 0n;
  for (const [child, qty] of route) {
    if (qty > 0n && sccOf.get(child) === sccIndex) {
      total += qty;
    }
  }
  return total;
};

const addReverseEdge = (reverse: Map<number, Set<number>>, fromScc: number, toScc: number): void => {
  if (fromScc === toScc) {
    return;
  }
  let parents = reverse.get(toScc);
  if (!parents) {
    parents = new Set();
    reverse.set(toScc, parents);
  }
  parents.add(fromScc);
};

const recordRouteEdges = (
  sccIndex: number,
  route: ReadonlyMap<string, bigint>,
  sccOf: ReadonlyMap<string, number>,
  reverseSets: Map<number, Set<number>>,
): boolean => {
  for (const [child, qty] of route) {
    const childScc = qty > 0n ? sccOf.get(child) : undefined;
    if (childScc !== undefined) {
      addReverseEdge(reverseSets, sccIndex, childScc);
    }
  }
  return countInsideScc(route, sccIndex, sccOf) >= 2n;
};

const indexSccRoutes = (
  sccIndex: number,
  scc: readonly string[],
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
  state: { readonly sccOf: ReadonlyMap<string, number>; readonly reverseSets: Map<number, Set<number>> },
): boolean => {
  let multiplies = false;
  for (const id of scc) {
    for (const route of routeMap.get(id) ?? []) {
      if (recordRouteEdges(sccIndex, route, state.sccOf, state.reverseSets)) {
        multiplies = true;
      }
    }
  }
  return multiplies;
};

/** Precomputes the intact-recovery SCC condensation DAG in O(V + E) time and O(V + E) memory without recursion. */
const buildIntactSccDag = (
  registry: Registry,
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): IntactSccDag => {
  const sccs = tarjanSccs([...registry.items.keys()], routeMap);
  const sccOf = new Map<string, number>();
  for (let sccIndex = 0; sccIndex < sccs.length; sccIndex += 1) {
    for (const id of sccs[sccIndex]!) {
      sccOf.set(id, sccIndex);
    }
  }
  const cyclic = new Array<boolean>(sccs.length).fill(false);
  const multipliesInside = new Array<boolean>(sccs.length).fill(false);
  const reverseSets = new Map<number, Set<number>>();
  for (let sccIndex = 0; sccIndex < sccs.length; sccIndex += 1) {
    const scc = sccs[sccIndex]!;
    cyclic[sccIndex] = scc.length > 1 || hasSelfIntactLoop(scc[0]!, routeMap);
    multipliesInside[sccIndex] = indexSccRoutes(sccIndex, scc, routeMap, { sccOf, reverseSets });
  }
  const reverseEdges = new Map<number, readonly number[]>();
  for (const [toScc, fromSet] of reverseSets) {
    reverseEdges.set(toScc, [...fromSet]);
  }
  return { sccs, sccOf, cyclic, multipliesInside, reverseEdges };
};

const clampAmount = (value: bigint, cap: bigint): bigint => (value >= cap ? cap : value);

const addClampedScaled = (current: bigint, qty: bigint, childAmount: bigint | undefined, cap: bigint): bigint => {
  if (current >= cap || qty <= 0n || childAmount === undefined || childAmount <= 0n) {
    return current;
  }
  const remaining = cap - current;
  // Avoid multiplying huge BigInts when qty or childAmount already exceeds the remaining threshold.
  if (qty >= remaining || childAmount >= remaining) {
    return cap;
  }
  return clampAmount(current + qty * childAmount, cap);
};

const routeClampedAmount = (
  route: ReadonlyMap<string, bigint>,
  sccOf: ReadonlyMap<string, number>,
  amounts: ReadonlyMap<number, bigint>,
  cap: bigint,
): bigint => {
  let total = 0n;
  for (const [child, qty] of route) {
    if (qty <= 0n) {
      continue;
    }
    const childScc = sccOf.get(child);
    total = addClampedScaled(total, qty, childScc === undefined ? undefined : amounts.get(childScc), cap);
    if (total >= cap) {
      return cap;
    }
  }
  return total;
};

const hasPositiveOutsideChild = (
  route: ReadonlyMap<string, bigint>,
  sccIndex: number,
  sccOf: ReadonlyMap<string, number>,
  amounts: ReadonlyMap<number, bigint>,
): boolean => {
  for (const [child, qty] of route) {
    if (qty <= 0n) {
      continue;
    }
    const childScc = sccOf.get(child);
    if (childScc === undefined || childScc === sccIndex) {
      continue;
    }
    if ((amounts.get(childScc) ?? 0n) > 0n) {
      return true;
    }
  }
  return false;
};

interface ReachSearchState {
  readonly reached: Set<string>;
  readonly queue: string[];
}

const seedReachSearch = (seeds: Iterable<string>, context: ResolveContext): ReachSearchState | undefined => {
  const reached = new Set<string>();
  const queue: string[] = [];
  for (const id of seeds) {
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      return undefined;
    }
    if (!reached.has(id)) {
      reached.add(id);
      queue.push(id);
    }
  }
  return { reached, queue };
};

const enqueuePositiveChildren = (
  entries: Iterable<readonly [string, bigint]>,
  search: ReachSearchState,
  context: ResolveContext,
): boolean => {
  for (const [child, qty] of entries) {
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      return false;
    }
    if (qty > 0n && !search.reached.has(child)) {
      search.reached.add(child);
      search.queue.push(child);
    }
  }
  return true;
};

const forwardReachableIntact = (seeds: Iterable<string>, context: ResolveContext): Set<string> | undefined => {
  const search = seedReachSearch(seeds, context);
  if (!search) {
    return undefined;
  }
  while (search.queue.length > 0) {
    const id = search.queue.pop()!;
    for (const route of context.intactRoutes.get(id) ?? []) {
      if (!enqueuePositiveChildren(route, search, context)) {
        return undefined;
      }
    }
  }
  return search.reached;
};

const forwardReachableSccs = (items: ReadonlySet<string>, sccOf: ReadonlyMap<string, number>): Set<number> => {
  const sccs = new Set<number>();
  for (const id of items) {
    const sccIndex = sccOf.get(id);
    if (sccIndex !== undefined) {
      sccs.add(sccIndex);
    }
  }
  return sccs;
};

const restrictedReverseReachableSccs = (
  targetScc: number,
  allowedSccs: ReadonlySet<number>,
  context: ResolveContext,
): number[] | 'limit' => {
  const visited = new Set<number>([targetScc]);
  const queue = [targetScc];
  while (queue.length > 0) {
    const current = queue.pop()!;
    for (const parent of context.intactDag.reverseEdges.get(current) ?? []) {
      context.intactStepsRemaining -= 1;
      if (context.intactStepsRemaining < 0) {
        return 'limit';
      }
      if (allowedSccs.has(parent) && !visited.has(parent)) {
        visited.add(parent);
        queue.push(parent);
      }
    }
  }
  // Tarjan emits SCCs in reverse topological order (sinks first), so ascending index order is bottom-up.
  return [...visited].sort((a, b) => a - b);
};

interface ClampedTargetEval {
  readonly targetScc: number;
  readonly cap: bigint;
  readonly amounts: ReadonlyMap<number, bigint>;
  readonly context: ResolveContext;
}

const evalSccRouteClamped = (
  route: ReadonlyMap<string, bigint>,
  sccIndex: number,
  state: ClampedTargetEval,
): bigint => {
  const { intactDag: dag } = state.context;
  if (dag.cyclic[sccIndex] && countInsideScc(route, sccIndex, dag.sccOf) > 0n) {
    return hasPositiveOutsideChild(route, sccIndex, dag.sccOf, state.amounts) ? state.cap : 0n;
  }
  return routeClampedAmount(route, dag.sccOf, state.amounts, state.cap);
};

const evalItemRoutesClamped = (
  routes: readonly ReadonlyMap<string, bigint>[],
  sccIndex: number,
  initial: bigint,
  state: ClampedTargetEval,
): bigint | 'limit' => {
  let best = initial;
  for (const route of routes) {
    state.context.intactStepsRemaining -= Math.max(1, route.size);
    if (state.context.intactStepsRemaining < 0) {
      return 'limit';
    }
    const next = evalSccRouteClamped(route, sccIndex, state);
    if (next > best) {
      best = next;
    }
    if (best >= state.cap) {
      return state.cap;
    }
  }
  return best;
};

const evalSccTargetClamped = (sccIndex: number, state: ClampedTargetEval): bigint | 'limit' => {
  const { intactDag: dag, intactRoutes } = state.context;
  let best = sccIndex === state.targetScc ? clampAmount(1n, state.cap) : 0n;
  for (const id of dag.sccs[sccIndex]!) {
    const next = evalItemRoutesClamped(intactRoutes.get(id) ?? [], sccIndex, best, state);
    if (next === 'limit' || next >= state.cap) {
      return next;
    }
    best = next;
  }
  return dag.cyclic[sccIndex] && dag.multipliesInside[sccIndex] && best > 0n ? state.cap : best;
};

const outputItemAmount = (
  item: string,
  target: string,
  amounts: ReadonlyMap<number, bigint>,
  sccOf: ReadonlyMap<string, number>,
): bigint | undefined => {
  const sccIndex = sccOf.get(item);
  if (sccIndex !== undefined) {
    return amounts.get(sccIndex);
  }
  return item === target ? 1n : undefined;
};

const outputsExceedCap = (
  outputs: ReadonlyMap<string, bigint>,
  target: string,
  amounts: ReadonlyMap<number, bigint>,
  state: { readonly cap: bigint; readonly sccOf: ReadonlyMap<string, number> },
): boolean => {
  let total = 0n;
  for (const [item, qty] of outputs) {
    const amount = outputItemAmount(item, target, amounts, state.sccOf);
    total = addClampedScaled(total, qty, amount, state.cap);
    if (total >= state.cap) {
      return true;
    }
  }
  return false;
};

interface IntactExceedQuery {
  readonly outputs: ReadonlyMap<string, bigint>;
  readonly target: string;
  readonly guaranteed: bigint;
  readonly allowedSccs: ReadonlySet<number>;
}

/**
 * Checks whether intact recovery starting from `outputs` can yield strictly more than `guaranteed` units
 * of `target`. Saturates all intermediate counts at `cap = guaranteed + 1n` and discards temporary reach
 * state after each query so memory stays O(V_fwd) with bounded BigInt width.
 */
const intactExceedsGuaranteed = (
  query: IntactExceedQuery,
  context: ResolveContext,
): 'exceeds' | 'bounded' | 'limit' => {
  const cap = query.guaranteed + 1n;
  const targetScc = context.intactDag.sccOf.get(query.target);
  if (targetScc === undefined) {
    return (query.outputs.get(query.target) ?? 0n) >= cap ? 'exceeds' : 'bounded';
  }
  const order = restrictedReverseReachableSccs(targetScc, query.allowedSccs, context);
  if (order === 'limit') {
    return 'limit';
  }
  const amounts = new Map<number, bigint>();
  const evalState: ClampedTargetEval = { targetScc, cap, amounts, context };
  for (const sccIndex of order) {
    const value = evalSccTargetClamped(sccIndex, evalState);
    if (value === 'limit') {
      return 'limit';
    }
    if (value > 0n) {
      amounts.set(sccIndex, value);
    }
  }
  return outputsExceedCap(query.outputs, query.target, amounts, { cap, sccOf: context.intactDag.sccOf })
    ? 'exceeds'
    : 'bounded';
};

/** Every item reachable from `seeds` via any chain of item recovery routes (`disassembly`, `salvage`, `unpack`). */
const collectReachableRecoveryItems = (
  registry: Registry,
  seeds: Iterable<string>,
  context: ResolveContext,
): Set<string> | undefined => {
  const search = seedReachSearch(seeds, context);
  if (!search) {
    return undefined;
  }
  while (search.queue.length > 0) {
    const id = search.queue.pop()!;
    const def = registry.items.get(id);
    if (!def) {
      continue;
    }
    for (const route of cachedItemRoutes(registry, def, context)) {
      if (!enqueuePositiveChildren(route.perUnit, search, context)) {
        return undefined;
      }
    }
  }
  return search.reached;
};

const pushBoundedIssue = (
  issues: ReversibleFamilyIssue[],
  issue: ReversibleFamilyIssue,
  context: ResolveContext,
): boolean => {
  if (context.issueCount >= MAX_REVERSIBLE_FAMILY_ISSUES) {
    context.truncatedOrigin ??= { section: issue.section, id: issue.id, path: issue.path };
    context.issuesTruncated = true;
    return false;
  }
  context.issueCount += 1;
  issues.push(issue);
  return true;
};

interface SubstitutionQuery {
  readonly batchOutputs: ReadonlyMap<string, bigint>;
  readonly familyAlts: ReadonlySet<string>;
  readonly reported: Set<string>;
}

interface SubstitutionScanState {
  readonly batchOutputs: ReadonlyMap<string, bigint>;
  readonly forwardReachable: ReadonlySet<string>;
  readonly reported: Set<string>;
  readonly issues: ReversibleFamilyIssue[];
  allowedSccs?: ReadonlySet<number>;
}

const substitutionIssue = (recipeId: string, targetId: string, yieldItem: string): ReversibleFamilyIssue => ({
  section: 'recipes',
  id: recipeId,
  path: '.components',
  message: `intact recovery of "${targetId}" returns "${yieldItem}" from an alternative component binding of "${recipeId}", allowing alternative substitution`,
});

const checkSubstitutionCandidate = (
  member: FamilyMember,
  yieldItem: string,
  state: SubstitutionScanState,
  context: ResolveContext,
): boolean => {
  const { recipe, target, inputs } = member;
  const guaranteed = inputs.guaranteedMin.get(yieldItem) ?? 0n;
  if (guaranteed === 0n) {
    state.reported.add(yieldItem);
    return pushBoundedIssue(state.issues, substitutionIssue(recipe.id, target.targetId, yieldItem), context);
  }
  state.allowedSccs ??= forwardReachableSccs(state.forwardReachable, context.intactDag.sccOf);
  const verdict = intactExceedsGuaranteed(
    { outputs: state.batchOutputs, target: yieldItem, guaranteed, allowedSccs: state.allowedSccs },
    context,
  );
  if (verdict === 'limit') {
    context.limitExceeded = true;
    return false;
  }
  if (verdict === 'exceeds') {
    state.reported.add(yieldItem);
    return pushBoundedIssue(state.issues, substitutionIssue(recipe.id, target.targetId, yieldItem), context);
  }
  return true;
};

const alternativeSubstitutionIssues = (
  member: FamilyMember,
  query: SubstitutionQuery,
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  const { batchOutputs, familyAlts, reported } = query;
  if (batchOutputs.size === 0 || familyAlts.size === 0 || context.limitExceeded || context.issuesTruncated) {
    return [];
  }
  const forwardReachable = forwardReachableIntact(batchOutputs.keys(), context);
  if (!forwardReachable) {
    return [];
  }
  // Iterate the smaller set so large inert families check O(|forwardReachable|) instead of O(|familyAlts|).
  const [candidates, lookup] =
    familyAlts.size <= forwardReachable.size ? [familyAlts, forwardReachable] : [forwardReachable, familyAlts];
  const state: SubstitutionScanState = { batchOutputs, forwardReachable, reported, issues: [] };
  for (const yieldItem of candidates) {
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      break;
    }
    if (reported.has(yieldItem) || !lookup.has(yieldItem)) {
      continue;
    }
    if (!checkSubstitutionCandidate(member, yieldItem, state, context)) {
      break;
    }
  }
  return state.issues;
};

const replenishableResetIssues = (
  registry: Registry,
  member: FamilyMember,
  reachableItems: ReadonlySet<string>,
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  const { recipe, target, inputs } = member;
  const issues: ReversibleFamilyIssue[] = [];
  const [candidates, lookup] =
    inputs.allSolidInputs.size <= reachableItems.size
      ? [inputs.allSolidInputs, reachableItems]
      : [reachableItems, inputs.allSolidInputs];
  for (const yieldItem of candidates) {
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      break;
    }
    if (!lookup.has(yieldItem)) {
      continue;
    }
    const def = registry.items.get(yieldItem);
    if (
      def &&
      isReplenishableItem(registry, def) &&
      !pushBoundedIssue(
        issues,
        {
          section: 'recipes',
          id: recipe.id,
          path: '.result',
          message: `recovering "${target.targetId}" returns replenishable item "${yieldItem}" consumed by "${recipe.id}", resetting its charge, fuel, burn time, fill, freshness or factory component`,
        },
        context,
      )
    ) {
      break;
    }
  }
  return issues;
};

const pushResetOp = (graph: ResetGraph, op: MaterialOperation, meta: ResetOpMeta): boolean => {
  if (graph.limitExceeded) {
    return false;
  }
  if (graph.ops.length >= MAX_RESET_GRAPH_OPERATIONS) {
    graph.limitExceeded = true;
    graph.limitOrigin = meta;
    return false;
  }
  graph.ops.push(op);
  graph.meta.set(op, meta);
  return true;
};

const allocResetStock = (graph: ResetGraph): string => {
  const stock = `@reset:${graph.objective.size}`;
  graph.objective.add(stock);
  return stock;
};

const pushRecoveryResetOp = (
  graph: ResetGraph,
  args: {
    sourceStock: string;
    route: RecoveryRoute;
    section: ContentSection;
    id: string;
  },
): boolean => {
  const balance = new Map<string, bigint>([[args.sourceStock, -1n]]);
  addBigCounts(balance, args.route.perUnit);
  if (args.route.resetsState) {
    addBigCount(balance, allocResetStock(graph), 1n);
  }
  if (balance.size === 0) {
    return true;
  }
  return pushResetOp(
    graph,
    { balance, section: 'items', id: args.id, path: args.route.path },
    { section: args.section, id: args.id, path: args.route.path, role: 'recovery', routeLabel: args.route.name },
  );
};

const appendItemResetOps = (graph: ResetGraph, registry: Registry, context: ResolveContext): void => {
  for (const item of registry.items.values()) {
    for (const route of cachedItemRoutes(registry, item, context)) {
      if (
        !pushRecoveryResetOp(graph, {
          sourceStock: item.id,
          route,
          section: 'items',
          id: item.id,
        })
      ) {
        return;
      }
    }
  }
};

const appendSingleBlockResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  args: { id: string; queue: string[] },
): void => {
  const { id, queue } = args;
  const step = blockTransitions(registry, id, context.rubbleIds);
  for (const { route, items } of step.yields) {
    const perUnit = expandedOutputs(registry, items);
    if (perUnit.size === 0) {
      continue;
    }
    if (
      !pushRecoveryResetOp(graph, {
        sourceStock: `@block:${id}`,
        route: {
          name: route,
          path: '.material',
          intact: false,
          perUnit,
          resetsState: anyYieldResetsState(registry, perUnit, context),
        },
        section: 'blocks',
        id,
      })
    ) {
      return;
    }
  }
  for (const next of step.nextBlocks) {
    if (
      !pushResetOp(
        graph,
        {
          balance: new Map<string, bigint>([
            [`@block:${id}`, -1n],
            [`@block:${next}`, 1n],
          ]),
          section: 'items',
          id,
          path: '.material',
        },
        { section: 'blocks', id, path: '.material', role: 'recovery', routeLabel: 'block.transition' },
      )
    ) {
      return;
    }
    queue.push(next);
  }
};

const appendBlockResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  placedBlocks: ReadonlySet<string>,
): void => {
  const seenBlocks = new Set<string>();
  const queue = [...placedBlocks];
  while (queue.length > 0 && !graph.limitExceeded) {
    const id = queue.pop()!;
    if (seenBlocks.has(id)) {
      continue;
    }
    seenBlocks.add(id);
    appendSingleBlockResetOps(graph, registry, context, { id, queue });
  }
};

interface HousingResetInput {
  readonly graph: ResetGraph;
  readonly registry: Registry;
  readonly furniture: FurnitureDef;
  readonly summary: SeededHousingPartSummary;
  readonly context: ResolveContext;
}

const housingResetRoutes = (
  registry: Registry,
  furniture: FurnitureDef,
  context: ResolveContext,
): { name: string; path: string; extra: readonly { item: string; count: number }[] }[] => {
  const routes: { name: string; path: string; extra: readonly { item: string; count: number }[] }[] = [];
  if (furniture.takeApart?.yield) {
    routes.push({
      name: 'takeApart',
      path: '.takeApart.yield',
      extra: maxRecoveryOutputs(registry, furniture.takeApart.yield, context.toolLevels),
    });
  }
  if (furniture.ruin?.debris) {
    routes.push({ name: 'ruin.debris', path: '.ruin.debris', extra: furniture.ruin.debris });
  }
  return routes.length > 0 ? routes : [{ name: 'takeApart.parts', path: '.takeApart.parts', extra: [] }];
};

const appendHousingRouteResetOps = (input: HousingResetInput): boolean => {
  const { graph, registry, furniture, summary, context } = input;
  const sourceStock = `@entity:${furniture.id}`;
  const failMin = `@hfmin:${furniture.id}`;
  const failCap = `@hfcap:${furniture.id}`;
  const shards = windowShardYields(furniture);
  for (const route of housingResetRoutes(registry, furniture, context)) {
    const fixedOutputsMap = expandedOutputs(registry, [...summary.fixed, ...shards, ...route.extra]);
    const balance = new Map<string, bigint>([
      [sourceStock, -1n],
      [failMin, -1n],
      [failCap, 1n],
    ]);
    addBigCounts(balance, fixedOutputsMap);
    summary.failureGroups.forEach((group, index) => {
      addBigCount(balance, `@hslot:${furniture.id}:${index}`, BigInt(group.count));
    });
    if (anyYieldResetsState(registry, fixedOutputsMap, context)) {
      addBigCount(balance, allocResetStock(graph), 1n);
    }
    if (
      !pushResetOp(
        graph,
        { balance, section: 'items', id: furniture.id, path: route.path },
        { section: 'furniture', id: furniture.id, path: route.path, role: 'recovery', routeLabel: route.name },
      )
    ) {
      return false;
    }
  }
  return true;
};

const appendHousingGroupResetOps = (input: HousingResetInput, index: number, partMeta: ResetOpMeta): boolean => {
  const { graph, registry, furniture, summary, context } = input;
  const group = summary.failureGroups[index]!;
  const slotToken = `@hslot:${furniture.id}:${index}`;
  if (group.initial !== undefined) {
    const keepOutputs = expandedOutputs(registry, [{ item: group.initial, count: 1 }]);
    const balance = new Map<string, bigint>([[slotToken, -1n]]);
    addBigCounts(balance, keepOutputs);
    if (anyYieldResetsState(registry, keepOutputs, context)) {
      addBigCount(balance, allocResetStock(graph), 1n);
    }
    if (!pushResetOp(graph, { balance, section: 'items', id: furniture.id, path: '.takeApart.parts' }, partMeta)) {
      return false;
    }
  }
  const failBalance = new Map<string, bigint>([
    [slotToken, -1n],
    [`@hfmin:${furniture.id}`, 1n],
    [`@hfcap:${furniture.id}`, -1n],
  ]);
  if (group.failed !== undefined) {
    const failOutputs = expandedOutputs(registry, [{ item: group.failed, count: 1 }]);
    addBigCounts(failBalance, failOutputs);
    if (anyYieldResetsState(registry, failOutputs, context)) {
      addBigCount(failBalance, allocResetStock(graph), 1n);
    }
  }
  return pushResetOp(
    graph,
    { balance: failBalance, section: 'items', id: furniture.id, path: '.takeApart.parts' },
    partMeta,
  );
};

const appendHousingResetOps = (input: HousingResetInput): void => {
  if (!appendHousingRouteResetOps(input)) {
    return;
  }
  const partMeta: ResetOpMeta = {
    section: 'furniture',
    id: input.furniture.id,
    path: '.takeApart.parts',
    role: 'recovery',
    routeLabel: 'takeApart.parts',
  };
  for (let index = 0; index < input.summary.failureGroups.length; index += 1) {
    if (!appendHousingGroupResetOps(input, index, partMeta)) {
      return;
    }
  }
};

const appendEntityResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  entities: ReadonlySet<string>,
): void => {
  for (const id of entities) {
    if (graph.limitExceeded) {
      return;
    }
    const furniture = registry.furniture.get(id);
    if (!furniture) {
      continue;
    }
    const blueprint = housingBlueprint(registry, furniture.id);
    const summary = blueprint ? cachedHousingSummary(blueprint, context) : undefined;
    if (summary && summary.failureGroups.length > 0) {
      appendHousingResetOps({ graph, registry, furniture, summary, context });
      continue;
    }
    for (const route of furnitureRoutes(registry, furniture, context, summary)) {
      if (
        !pushRecoveryResetOp(graph, {
          sourceStock: `@entity:${furniture.id}`,
          route,
          section: 'furniture',
          id: furniture.id,
        })
      ) {
        return;
      }
    }
  }
};

const appendBoardingResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  boardings: ReadonlySet<string>,
): void => {
  for (const id of boardings) {
    if (graph.limitExceeded) {
      return;
    }
    const boarding = registry.boardings.get(id);
    if (!boarding) {
      continue;
    }
    for (const route of boardingRoutes(registry, boarding, context)) {
      if (
        !pushRecoveryResetOp(graph, {
          sourceStock: `@boarding:${boarding.id}`,
          route,
          section: 'boardings',
          id: boarding.id,
        })
      ) {
        return;
      }
    }
  }
};

const appendWorldResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  worldTargets: CraftedWorldTargets,
): void => {
  appendEntityResetOps(graph, registry, context, worldTargets.entities);
  if (!graph.limitExceeded) {
    appendBoardingResetOps(graph, registry, context, worldTargets.boardings);
  }
  if (!graph.limitExceeded) {
    appendBlockResetOps(graph, registry, context, worldTargets.blocks);
  }
};

const appendAlternativeCraftResetOps = (
  graph: ResetGraph,
  registry: Registry,
  args: {
    recipeId: string;
    craftBalance: Map<string, bigint>;
    multiGroups: readonly (readonly MaterialChoice[])[];
    context: ResolveContext;
  },
): void => {
  const meta: ResetOpMeta = { section: 'recipes', id: args.recipeId, path: '.result', role: 'craft' };
  for (const group of args.multiGroups) {
    const groupStock = `@resetGroup:${graph.nextGroup}`;
    graph.nextGroup += 1;
    addBigCount(args.craftBalance, groupStock, -1n);
    for (const choice of group) {
      const choiceBalance = new Map<string, bigint>([
        [choice.item, -BigInt(choice.count)],
        [groupStock, 1n],
      ]);
      if (isStateCarryingInput(registry, choice.item, args.context)) {
        addBigCount(choiceBalance, allocResetStock(graph), 1n);
      }
      if (
        !pushResetOp(graph, { balance: choiceBalance, section: 'recipes', id: args.recipeId, path: '.result' }, meta)
      ) {
        return;
      }
    }
  }
  if (args.craftBalance.size > 0) {
    pushResetOp(graph, { balance: args.craftBalance, section: 'recipes', id: args.recipeId, path: '.result' }, meta);
  }
};

const craftOutputBalance = (registry: Registry, recipe: RecipeDef, target: ResolvedTarget): Map<string, bigint> => {
  const balance = new Map<string, bigint>();
  if ('item' in recipe.result) {
    addFactoryCreatedItems(registry, balance, recipe.result.item, recipe.result.count);
  } else if ('entity' in recipe.result) {
    addBigCount(balance, `@entity:${recipe.result.entity}`, BigInt(recipe.result.count));
  } else if ('boarding' in recipe.result) {
    addBigCount(balance, `@boarding:${recipe.result.boarding}`, BigInt(recipe.result.count));
  } else {
    addBigCount(balance, `@block:${target.targetId}`, BigInt(recipe.result.count));
  }
  return balance;
};

const appendCraftResetOps = (
  graph: ResetGraph,
  registry: Registry,
  member: FamilyMember,
  context: ResolveContext,
): void => {
  const { recipe, target } = member;
  const solidGroups: MaterialChoice[][] = recipe.components.map((group) =>
    group.filter((row): row is MaterialChoice => 'item' in row),
  );
  if (solidGroups.some((group) => group.length === 0)) {
    return;
  }
  const craftBalance = craftOutputBalance(registry, recipe, target);
  const multiGroups: MaterialChoice[][] = [];
  let alwaysResets = target.degradable || anyYieldResetsState(registry, craftBalance, context);
  let someAltResets = false;
  for (const group of solidGroups) {
    if (group.length === 1) {
      const only = group[0]!;
      addBigCount(craftBalance, only.item, -BigInt(only.count));
      alwaysResets ||= isStateCarryingInput(registry, only.item, context);
    } else {
      multiGroups.push(group);
      someAltResets ||= group.some((choice) => isStateCarryingInput(registry, choice.item, context));
    }
  }
  const meta: ResetOpMeta = { section: 'recipes', id: recipe.id, path: '.result', role: 'craft' };
  if (alwaysResets) {
    addBigCount(craftBalance, allocResetStock(graph), 1n);
    pushResetOp(
      graph,
      { balance: craftBalance, groups: multiGroups, section: 'recipes', id: recipe.id, path: '.result' },
      meta,
    );
    return;
  }
  if (someAltResets) {
    appendAlternativeCraftResetOps(graph, registry, {
      recipeId: recipe.id,
      craftBalance,
      multiGroups,
      context,
    });
    return;
  }
  if (craftBalance.size > 0 || multiGroups.length > 0) {
    pushResetOp(
      graph,
      { balance: craftBalance, groups: multiGroups, section: 'recipes', id: recipe.id, path: '.result' },
      meta,
    );
  }
};

const formatWearResetIssue = (graph: ResetGraph, operations: readonly MaterialOperation[]): ReversibleFamilyIssue => {
  const metas = operations.map((op) => graph.meta.get(op)!).filter((meta) => meta !== undefined);
  const craftMetas: ResetOpMeta[] = [];
  const seenCrafts = new Set<string>();
  const recoveryLabels = new Set<string>();
  for (const meta of metas) {
    if (meta.role === 'craft') {
      if (!seenCrafts.has(meta.id)) {
        seenCrafts.add(meta.id);
        craftMetas.push(meta);
      }
    } else if (meta.routeLabel && meta.routeLabel !== 'block.transition') {
      recoveryLabels.add(meta.routeLabel);
    }
  }
  const routeText = [...recoveryLabels].join(' + ');
  if (craftMetas.length === 1) {
    const craft = craftMetas[0]!;
    const label = routeText || 'direct craft';
    return {
      section: craft.section,
      id: craft.id,
      path: craft.path,
      message: `crafting "${craft.id}" and recovering via ${label} returns all solid inputs at max recovery, allowing a lossless wear or charge reset`,
    };
  }
  if (craftMetas.length > 1) {
    const first = craftMetas[0]!;
    const suffix = routeText ? ` and ${routeText}` : '';
    return {
      section: first.section,
      id: first.id,
      path: first.path,
      message: `recipes ${craftMetas.map((meta) => `"${meta.id}"`).join(' + ')}${suffix} return all solid inputs at max recovery, allowing a lossless wear or charge reset`,
    };
  }
  const first = metas[0]!;
  return {
    section: first.section,
    id: first.id,
    path: first.path,
    message: `recovering "${first.id}" via ${routeText || 'self-recovery'} returns all solid inputs while minting fresh degradable state, allowing a lossless wear or charge reset`,
  };
};

const globalWearResetIssues = (
  registry: Registry,
  members: readonly FamilyMember[],
  context: ResolveContext,
  worldTargets: CraftedWorldTargets,
): ReversibleFamilyIssue[] => {
  const graph: ResetGraph = { ops: [], objective: new Set(), meta: new Map(), nextGroup: 0, limitExceeded: false };
  appendItemResetOps(graph, registry, context);
  if (!graph.limitExceeded) {
    appendWorldResetOps(graph, registry, context, worldTargets);
  }
  for (const member of members) {
    if (graph.limitExceeded) {
      break;
    }
    appendCraftResetOps(graph, registry, member, context);
  }
  if (graph.limitExceeded) {
    const origin = graph.limitOrigin ?? graph.meta.get(graph.ops[0]!);
    return [
      {
        section: origin?.section ?? 'recipes',
        id: origin?.id ?? 'recipes',
        path: origin?.path ?? '.result',
        message: 'cannot verify reversible wear/charge safety within solver limits',
      },
    ];
  }
  if (graph.objective.size === 0) {
    return [];
  }
  const result = materialCycle(graph.ops, {}, graph.objective);
  if (result.kind === 'balanced') {
    return [];
  }
  if (result.kind === 'limit') {
    const fallback = graph.meta.get(graph.ops[0]!);
    return [
      {
        section: fallback?.section ?? 'recipes',
        id: fallback?.id ?? 'recipes',
        path: fallback?.path ?? '.result',
        message: 'cannot verify reversible wear/charge safety within solver limits',
      },
    ];
  }
  return [formatWearResetIssue(graph, result.operations)];
};

const addPositiveKeys = (target: Set<string>, counts: ReadonlyMap<string, bigint>): void => {
  for (const [item, count] of counts) {
    if (count > 0n) {
      target.add(item);
    }
  }
};

const addScaledSigned = (target: Map<string, bigint>, source: ReadonlyMap<string, bigint>, scale: bigint): void => {
  for (const [item, count] of source) {
    addBigCount(target, item, count * scale);
  }
};

const evaluateHousingFailureGroup = (
  registry: Registry,
  member: FamilyMember,
  args: {
    batchOutputs: Map<string, bigint>;
    familyAlts: ReadonlySet<string>;
    reported: Set<string>;
    scale: bigint;
    group: SeededHousingPartSummary['failureGroups'][number];
  },
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  const removed =
    args.group.initial === undefined ? undefined : expandedOutputs(registry, [{ item: args.group.initial, count: 1 }]);
  const added =
    args.group.failed === undefined ? undefined : expandedOutputs(registry, [{ item: args.group.failed, count: 1 }]);
  if (removed) {
    addScaledSigned(args.batchOutputs, removed, -args.scale);
  }
  if (added) {
    addScaledSigned(args.batchOutputs, added, args.scale);
  }
  const issues = alternativeSubstitutionIssues(
    member,
    { batchOutputs: args.batchOutputs, familyAlts: args.familyAlts, reported: args.reported },
    context,
  );
  if (added) {
    addScaledSigned(args.batchOutputs, added, -args.scale);
  }
  if (removed) {
    addScaledSigned(args.batchOutputs, removed, args.scale);
  }
  return issues;
};

/** Evaluates only achievable mandatory-failure outcomes (never the unachievable all-initial baseline). */
const checkHousingFailureOutcomes = (
  registry: Registry,
  member: FamilyMember,
  args: {
    batchOutputs: Map<string, bigint>;
    familyAlts: ReadonlySet<string>;
    reported: Set<string>;
    scale: bigint;
    housing: SeededHousingPartSummary;
  },
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const group of args.housing.failureGroups) {
    if (context.limitExceeded || context.issuesTruncated) {
      break;
    }
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      break;
    }
    appendAll(issues, evaluateHousingFailureGroup(registry, member, { ...args, group }, context));
  }
  return issues;
};

const checkWorldMemberIntact = (
  registry: Registry,
  member: FamilyMember,
  familyAlts: ReadonlySet<string>,
  context: ResolveContext,
): { issues: ReversibleFamilyIssue[]; seeds: Set<string> } => {
  const { recipe, target } = member;
  const issues: ReversibleFamilyIssue[] = [];
  const reportedAlt = new Set<string>();
  const seeds = target.housing ? new Set<string>(target.achievableSeeds ?? []) : new Set<string>();
  const scale = BigInt(recipe.result.count);
  for (const route of target.routes) {
    if (route.intact && familyAlts.size > 0 && !(context.limitExceeded || context.issuesTruncated)) {
      const batchOutputs = new Map<string, bigint>();
      addBigCounts(batchOutputs, route.perUnit, scale);
      if (target.housing) {
        appendAll(
          issues,
          checkHousingFailureOutcomes(
            registry,
            member,
            { batchOutputs, familyAlts, reported: reportedAlt, scale, housing: target.housing },
            context,
          ),
        );
      } else {
        appendAll(
          issues,
          alternativeSubstitutionIssues(member, { batchOutputs, familyAlts, reported: reportedAlt }, context),
        );
      }
    }
    if (!target.housing) {
      addPositiveKeys(seeds, route.perUnit);
    }
  }
  return { issues, seeds };
};

const checkItemMemberIntact = (
  registry: Registry,
  member: FamilyMember,
  familyAlts: ReadonlySet<string>,
  context: ResolveContext,
): { issues: ReversibleFamilyIssue[]; seeds: Set<string> } => {
  const { recipe } = member;
  if (!('item' in recipe.result)) {
    return { issues: [], seeds: new Set() };
  }
  const batchFactory = targetBatchFactoryOutputs(registry, recipe);
  const batchOutputs = new Map<string, bigint>(batchFactory);
  addBigCount(batchOutputs, recipe.result.item, BigInt(recipe.result.count));
  const seeds = new Set([recipe.result.item]);
  addPositiveKeys(seeds, batchFactory);
  return {
    issues:
      familyAlts.size > 0
        ? alternativeSubstitutionIssues(member, { batchOutputs, familyAlts, reported: new Set() }, context)
        : [],
    seeds,
  };
};

const checkFamilyMember = (
  registry: Registry,
  member: FamilyMember,
  familyAlts: ReadonlySet<string>,
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  if (context.limitExceeded || context.issuesTruncated) {
    return [];
  }
  const { issues, seeds } =
    'item' in member.recipe.result
      ? checkItemMemberIntact(registry, member, familyAlts, context)
      : checkWorldMemberIntact(registry, member, familyAlts, context);
  if (context.limitExceeded || context.issuesTruncated) {
    return issues;
  }
  const reachable = collectReachableRecoveryItems(registry, seeds, context);
  if (!reachable) {
    return issues;
  }
  return [...issues, ...replenishableResetIssues(registry, member, reachable, context)];
};

const appendIntactRouteOp = (
  id: string,
  route: ReadonlyMap<string, bigint>,
  state: { readonly ops: MaterialOperation[]; readonly visited: Set<string>; readonly queue: string[] },
): boolean => {
  const balance = new Map<string, bigint>([[id, -1n]]);
  addBigCounts(balance, route);
  if (balance.size > 0) {
    if (state.ops.length >= MAX_RESET_GRAPH_OPERATIONS) {
      return false;
    }
    state.ops.push({ balance, section: 'items', id, path: '.unpack' });
  }
  for (const [child, qty] of route) {
    if (qty > 0n && !state.visited.has(child)) {
      state.visited.add(child);
      state.queue.push(child);
    }
  }
  return true;
};

const collectReachableIntactOps = (
  seeds: Iterable<string>,
  intactRoutes: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): MaterialOperation[] | undefined => {
  const visited = new Set<string>(seeds);
  const state = { ops: [] as MaterialOperation[], visited, queue: [...visited] };
  while (state.queue.length > 0) {
    const id = state.queue.pop()!;
    for (const route of intactRoutes.get(id) ?? []) {
      if (!appendIntactRouteOp(id, route, state)) {
        return undefined;
      }
    }
  }
  return state.ops;
};

/**
 * Checks whether `destructive` can match or exceed `intact` over repeatable batches, directly or through
 * subsequent intact recovery, using the exact cone solver so mutually exclusive recovery routes on the
 * same unit are never merged.
 */
const destructiveDominatesIntact = (
  destructive: ReadonlyMap<string, bigint>,
  intact: ReadonlyMap<string, bigint>,
  intactRoutes: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): 'dominates' | 'safe' | 'limit' => {
  if (destructive.size === 0) {
    return 'safe';
  }
  if (intact.size === 0 || dominatesOutputs(destructive, intact)) {
    return 'dominates';
  }
  const intactOps = collectReachableIntactOps(destructive.keys(), intactRoutes);
  if (!intactOps) {
    return 'limit';
  }
  if (intactOps.length === 0) {
    return 'safe';
  }
  const balance = new Map<string, bigint>([['@dom', 1n]]);
  addBigCounts(balance, destructive);
  for (const [item, count] of intact) {
    addBigCount(balance, item, -count);
  }
  const result = materialCycle(
    [{ balance, section: 'items', id: '@dom', path: '.salvage' }, ...intactOps],
    {},
    new Set(['@dom']),
  );
  if (result.kind === 'gain') {
    return 'dominates';
  }
  return result.kind === 'limit' ? 'limit' : 'safe';
};

const exclusiveRouteIssue = (
  verdict: 'dominates' | 'safe' | 'limit',
  meta: { section: ContentSection; id: string; path: string; dominatesMessage: string; limitMessage: string },
): ReversibleFamilyIssue | undefined => {
  if (verdict === 'safe') {
    return undefined;
  }
  return {
    section: meta.section,
    id: meta.id,
    path: meta.path,
    message: verdict === 'dominates' ? meta.dominatesMessage : meta.limitMessage,
  };
};

const checkItemExclusiveRoutes = (
  registry: Registry,
  item: ItemDef,
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  if (!(item.salvage && (item.disassembly || item.unpack))) {
    return [];
  }
  const destructive = expandedOutputs(registry, item.salvage);
  const issues: ReversibleFamilyIssue[] = [];
  if (item.disassembly) {
    const intact = expandedOutputs(registry, maxRecoveryOutputs(registry, item.disassembly, context.toolLevels));
    const issue = exclusiveRouteIssue(destructiveDominatesIntact(destructive, intact, context.intactRoutes), {
      section: 'items',
      id: item.id,
      path: '.salvage',
      dominatesMessage: `destructive salvage of "${item.id}" matches or exceeds max intact disassembly`,
      limitMessage: `cannot verify salvage dominance for "${item.id}" within solver limits`,
    });
    if (issue) {
      issues.push(issue);
    }
  }
  if (item.unpack) {
    const intact = unpackRoute(registry, item, context).perUnit;
    const issue = exclusiveRouteIssue(destructiveDominatesIntact(destructive, intact, context.intactRoutes), {
      section: 'items',
      id: item.id,
      path: '.salvage',
      dominatesMessage: `destructive salvage of "${item.id}" matches or exceeds intact unpack`,
      limitMessage: `cannot verify salvage dominance for "${item.id}" within solver limits`,
    });
    if (issue) {
      issues.push(issue);
    }
  }
  return issues;
};

const checkExclusiveRoutes = (registry: Registry, context: ResolveContext): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const item of registry.items.values()) {
    appendAll(issues, checkItemExclusiveRoutes(registry, item, context));
  }
  for (const furniture of registry.furniture.values()) {
    if (!(furniture.takeApart?.yield && furniture.ruin?.debris)) {
      continue;
    }
    const intact = expandedOutputs(
      registry,
      maxRecoveryOutputs(registry, furniture.takeApart.yield, context.toolLevels),
    );
    const destructive = expandedOutputs(registry, furniture.ruin.debris);
    const issue = exclusiveRouteIssue(destructiveDominatesIntact(destructive, intact, context.intactRoutes), {
      section: 'furniture',
      id: furniture.id,
      path: '.ruin.debris',
      dominatesMessage: `ruin debris of "${furniture.id}" matches or exceeds max intact take-apart yield`,
      limitMessage: `cannot verify ruin-debris dominance for "${furniture.id}" within solver limits`,
    });
    if (issue) {
      issues.push(issue);
    }
  }
  return issues;
};

const collectFamilyMembers = (
  registry: Registry,
  context: ResolveContext,
): {
  families: Map<string, FamilyMember[]>;
  allMembers: FamilyMember[];
  worldTargets: CraftedWorldTargets;
} => {
  const families = new Map<string, FamilyMember[]>();
  const allMembers: FamilyMember[] = [];
  const entities = new Set<string>();
  const boardings = new Set<string>();
  const blocks = new Set<string>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair') {
      continue;
    }
    const inputs = analyzeRecipeInputs(recipe);
    for (const target of resolveTargets(registry, recipe, context)) {
      if ('entity' in recipe.result) {
        entities.add(target.targetId);
      } else if ('boarding' in recipe.result) {
        boardings.add(target.targetId);
      } else if ('block' in recipe.result) {
        blocks.add(target.targetId);
      }
      const member: FamilyMember = { recipe, target, inputs };
      allMembers.push(member);
      const members = families.get(target.key) ?? [];
      members.push(member);
      families.set(target.key, members);
    }
  }
  return { families, allMembers, worldTargets: { entities, boardings, blocks } };
};

const auditLimitSummaryIssue = (
  context: ResolveContext,
  allMembers: readonly FamilyMember[],
): ReversibleFamilyIssue | undefined => {
  const fallbackOrigin =
    allMembers.length > 0
      ? { section: 'recipes' as const, id: allMembers[0]!.recipe.id, path: '.components' }
      : undefined;
  if (context.issuesTruncated) {
    const origin = context.truncatedOrigin ?? fallbackOrigin;
    return origin
      ? {
          ...origin,
          message: `additional reversible family issues omitted beyond audit limit (${MAX_REVERSIBLE_FAMILY_ISSUES})`,
        }
      : undefined;
  }
  if (context.limitExceeded) {
    const origin = context.limitOrigin ?? fallbackOrigin;
    return origin
      ? { ...origin, message: 'cannot verify remaining reversible family checks within traversal limits' }
      : undefined;
  }
  return undefined;
};

/**
 * Compiled-registry authoring audit for reversible crafting and recovery families.
 * Runs in `authoringIssues` (`validate`), never in `buildRegistry`.
 */
export const reversibleFamilyIssues = (registry: Registry): ReversibleFamilyIssue[] => {
  const conditionItems = collectConditionItems(registry);
  const { conditionCarrying, conditionYielding } = computeConditionReach(registry, conditionItems);
  const toolLevels = maxAttainableToolLevels(registry);
  const intactRoutes = buildIntactRouteMap(registry, toolLevels);
  const context: ResolveContext = {
    conditionCarrying,
    conditionYielding,
    toolLevels,
    rubbleIds: rubbleBlockIds(registry),
    intactRoutes,
    intactDag: buildIntactSccDag(registry, intactRoutes),
    itemRoutesCache: new Map(),
    itemTargetCache: new Map(),
    worldTargetCache: new Map(),
    housingSummaryCache: new Map(),
    intactStepsRemaining: MAX_INTACT_TRAVERSAL_STEPS,
    issueCount: 0,
    limitExceeded: false,
    issuesTruncated: false,
  };
  const issues: ReversibleFamilyIssue[] = [...checkExclusiveRoutes(registry, context)];
  const { families, allMembers, worldTargets } = collectFamilyMembers(registry, context);
  appendAll(issues, globalWearResetIssues(registry, allMembers, context, worldTargets));
  for (const family of families.values()) {
    if (context.limitExceeded || context.issuesTruncated) {
      break;
    }
    const familyAlts = familyAlternativeItems(family);
    for (const member of family) {
      if (context.limitExceeded || context.issuesTruncated) {
        break;
      }
      appendAll(issues, checkFamilyMember(registry, member, familyAlts, context));
      if (context.limitExceeded && !context.limitOrigin) {
        context.limitOrigin = { section: 'recipes', id: member.recipe.id, path: '.components' };
      }
    }
  }
  const summary = auditLimitSummaryIssue(context, allMembers);
  if (summary) {
    issues.push(summary);
  }
  return issues;
};
