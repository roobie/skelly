import type { Registry } from './content.ts';
import { maxAttainableToolLevels, maxRecoveryOutputs } from './disassembly.ts';
import { housingBlueprint, seededHousingPartOutcomes } from './housing.ts';
import { addFactoryCreatedItems, addFactoryFittedChildren, defaultFittedEntries, itemStackLimit } from './items.ts';
import { type MaterialChoice, type MaterialOperation, materialCycle } from './materialCycles.ts';
import { blockTransitions, rubbleBlockIds } from './rubble.ts';
import type { BoardingDef, ContentSection, FurnitureDef, ItemDef, RecipeDef } from './schema.ts';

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
  /** Subset of `perUnit` minted fresh (condition 1 / full charge / fresh fill / fresh food) rather than retained. */
  readonly freshYields: ReadonlyMap<string, bigint>;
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
}

const addBigCount = (counts: Map<string, bigint>, item: string, delta: bigint): void => {
  const total = (counts.get(item) ?? 0n) + delta;
  if (total === 0n) {
    counts.delete(item);
  } else {
    counts.set(item, total);
  }
};

const addBigCounts = (target: Map<string, bigint>, source: ReadonlyMap<string, bigint>): void => {
  for (const [item, count] of source) {
    addBigCount(target, item, count);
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

const targetBatchFactoryOutputs = (registry: Registry, recipe: RecipeDef): Map<string, bigint> => {
  const outputs = new Map<string, bigint>();
  if (!('item' in recipe.result)) {
    return outputs;
  }
  const def = registry.items.get(recipe.result.item);
  if (!def) {
    return outputs;
  }
  const total = BigInt(recipe.result.count);
  const limit = BigInt(itemStackLimit(def));
  addFactoryFittedChildren(registry, outputs, def.id, (total + limit - 1n) / limit);
  return outputs;
};

const combineBatchOutputs = (
  batchFactory: ReadonlyMap<string, bigint>,
  perUnit: ReadonlyMap<string, bigint>,
  factor: number,
): Map<string, bigint> => {
  const merged = new Map(batchFactory);
  const scale = BigInt(factor);
  for (const [item, count] of perUnit) {
    if (count > 0n) {
      addBigCount(merged, item, count * scale);
    }
  }
  return merged;
};

const isDegradableItem = (registry: Registry, item: ItemDef, repairedItems: ReadonlySet<string>): boolean =>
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
  item.food !== undefined ||
  item.explosive !== undefined ||
  item.trap !== undefined ||
  item.cable !== undefined ||
  item.firearmAttachmentEffects !== undefined ||
  defaultFittedEntries(registry, item).length > 0 ||
  repairedItems.has(item.id);

const isDegradableItemId = (registry: Registry, id: string, repairedItems: ReadonlySet<string>): boolean => {
  const def = registry.items.get(id);
  return def !== undefined && isDegradableItem(registry, def, repairedItems);
};

const anyDegradableYield = (
  registry: Registry,
  yields: ReadonlyMap<string, bigint>,
  repairedItems: ReadonlySet<string>,
): boolean => {
  for (const [item, count] of yields) {
    if (count > 0n && isDegradableItemId(registry, item, repairedItems)) {
      return true;
    }
  }
  return false;
};

const isReplenishableItem = (registry: Registry, item: ItemDef): boolean =>
  item.consumable !== undefined ||
  item.igniter !== undefined ||
  item.light?.burnTimeGameHours !== undefined ||
  item.vessel?.initialContents.kind === 'filled' ||
  item.food !== undefined ||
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

const itemRoutes = (registry: Registry, item: ItemDef, toolLevels: ReadonlyMap<string, number>): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  if (item.disassembly) {
    const perUnit = expandedOutputs(registry, maxRecoveryOutputs(registry, item.disassembly, toolLevels));
    routes.push({ name: 'disassembly', path: '.disassembly.yields', intact: true, perUnit, freshYields: perUnit });
  }
  if (item.salvage) {
    const perUnit = expandedOutputs(registry, item.salvage);
    routes.push({ name: 'salvage', path: '.salvage', intact: false, perUnit, freshYields: perUnit });
  }
  if (item.unpack) {
    const payload = [{ item: item.unpack.item, count: item.unpack.count }];
    if (item.unpack.inPlace) {
      // In-place opening keeps the instance (no fresh fitted components), except non-perishable -> perishable food
      // starts fresh food exposure (`packages/engine/src/game/unpacking.ts`, `Unpacking`).
      const perUnit = fixedOutputs(payload);
      const payloadDef = registry.items.get(item.unpack.item);
      const freshFood =
        !item.food && payloadDef?.food !== undefined ? fixedOutputs(payload) : new Map<string, bigint>();
      routes.push({ name: 'unpack', path: '.unpack', intact: true, perUnit, freshYields: freshFood });
    } else {
      const perUnit = expandedOutputs(registry, payload);
      routes.push({ name: 'unpack', path: '.unpack', intact: true, perUnit, freshYields: perUnit });
    }
  }
  return routes;
};

const furnitureRoutes = (
  registry: Registry,
  furniture: FurnitureDef,
  toolLevels: ReadonlyMap<string, number>,
): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  const blueprint = housingBlueprint(registry, furniture.id);
  const seededOutcomes = blueprint ? seededHousingPartOutcomes(blueprint) : [[]];
  const takeApart = furniture.takeApart?.yield
    ? maxRecoveryOutputs(registry, furniture.takeApart.yield, toolLevels)
    : undefined;
  const debris = furniture.ruin?.debris;
  for (const seeded of seededOutcomes) {
    if (takeApart) {
      const perUnit = expandedOutputs(registry, [...seeded, ...takeApart]);
      routes.push({ name: 'takeApart', path: '.takeApart.yield', intact: true, perUnit, freshYields: perUnit });
    }
    if (debris) {
      const perUnit = expandedOutputs(registry, [...seeded, ...debris]);
      routes.push({ name: 'ruin.debris', path: '.ruin.debris', intact: false, perUnit, freshYields: perUnit });
    }
    if (!takeApart && seeded.length > 0) {
      const perUnit = expandedOutputs(registry, seeded);
      routes.push({ name: 'takeApart.parts', path: '.takeApart.parts', intact: true, perUnit, freshYields: perUnit });
    }
  }
  return routes;
};

const boardingRoutes = (
  registry: Registry,
  boarding: BoardingDef,
  toolLevels: ReadonlyMap<string, number>,
): RecoveryRoute[] => {
  if (!boarding.takeApart) {
    return [];
  }
  const perUnit = expandedOutputs(registry, maxRecoveryOutputs(registry, boarding.takeApart, toolLevels));
  return [{ name: 'takeApart', path: '.takeApart', intact: true, perUnit, freshYields: perUnit }];
};

const placedBlockIds = (recipe: RecipeDef): string[] => {
  if (!('block' in recipe.result)) {
    return [];
  }
  return recipe.facingBlocks ? [...new Set([recipe.facingBlocks.x, recipe.facingBlocks.z])] : [recipe.result.block];
};

const blockRoutes = (registry: Registry, startId: string, rubbleIds: ReadonlySet<string>): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  const seen = new Set<string>();
  const queue = [startId];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const step = blockTransitions(registry, id, rubbleIds);
    for (const { route, items } of step.yields) {
      const perUnit = expandedOutputs(registry, items);
      if (perUnit.size > 0) {
        routes.push({ name: route, path: '.material', intact: false, perUnit, freshYields: perUnit });
      }
    }
    queue.push(...step.nextBlocks);
  }
  return routes;
};

interface ResolvedTarget {
  readonly key: string;
  readonly targetId: string;
  readonly degradable: boolean;
  readonly routes: RecoveryRoute[];
}

interface ResolveContext {
  readonly repairedItems: ReadonlySet<string>;
  readonly toolLevels: ReadonlyMap<string, number>;
  readonly rubbleIds: ReadonlySet<string>;
}

const resolveTargets = (registry: Registry, recipe: RecipeDef, context: ResolveContext): ResolvedTarget[] => {
  const { result } = recipe;
  if ('item' in result) {
    const item = registry.items.get(result.item);
    return item
      ? [
          {
            key: `item:${item.id}`,
            targetId: item.id,
            degradable: isDegradableItem(registry, item, context.repairedItems),
            routes: itemRoutes(registry, item, context.toolLevels),
          },
        ]
      : [];
  }
  if ('entity' in result) {
    const furniture = registry.furniture.get(result.entity);
    return furniture
      ? [
          {
            key: `entity:${furniture.id}`,
            targetId: furniture.id,
            degradable: true,
            routes: furnitureRoutes(registry, furniture, context.toolLevels),
          },
        ]
      : [];
  }
  if ('boarding' in result) {
    const boarding = registry.boardings.get(result.boarding);
    return boarding
      ? [
          {
            key: `boarding:${boarding.id}`,
            targetId: boarding.id,
            degradable: true,
            routes: boardingRoutes(registry, boarding, context.toolLevels),
          },
        ]
      : [];
  }
  const targets: ResolvedTarget[] = [];
  for (const id of placedBlockIds(recipe)) {
    const block = registry.blocks[registry.blockIds.get(id) ?? -1];
    if (!block) {
      continue;
    }
    targets.push({
      key: `block:${block.id}`,
      targetId: block.id,
      degradable: block.solid && registry.blockMaterials.get(block.material)?.breakable === true,
      routes: blockRoutes(registry, block.id, context.rubbleIds),
    });
  }
  return targets;
};

interface FamilyMember {
  readonly recipe: RecipeDef;
  readonly target: ResolvedTarget;
  readonly inputs: AnalyzedInputs;
}

/**
 * Items whose per-unit input requirement varies across a target's producing recipes or alternative slots.
 * Single-recipe fixed inputs (such as a bounded fastener exchange) are excluded.
 */
const familyAlternativeItems = (family: readonly FamilyMember[]): Set<string> => {
  const items = new Set<string>();
  const allSolid = new Set<string>();
  for (const { inputs } of family) {
    for (const item of inputs.allSolidInputs) {
      allSolid.add(item);
    }
  }
  for (const item of allSolid) {
    const varying = family.some((a) => {
      const aMax = a.inputs.maxInput.get(item) ?? 0n;
      const aCount = BigInt(a.recipe.result.count);
      return family.some((b) => {
        const bMin = b.inputs.guaranteedMin.get(item) ?? 0n;
        const bCount = BigInt(b.recipe.result.count);
        return aMax * bCount > bMin * aCount;
      });
    });
    if (varying) {
      items.add(item);
    }
  }
  return items;
};

const alternativeSubstitutionIssues = (
  member: FamilyMember,
  batchOutputs: ReadonlyMap<string, bigint>,
  familyAlts: ReadonlySet<string>,
  reported: Set<string>,
): ReversibleFamilyIssue[] => {
  const { recipe, target, inputs } = member;
  const issues: ReversibleFamilyIssue[] = [];
  for (const [yieldItem, batchCount] of batchOutputs) {
    if (
      !reported.has(yieldItem) &&
      familyAlts.has(yieldItem) &&
      batchCount > (inputs.guaranteedMin.get(yieldItem) ?? 0n)
    ) {
      reported.add(yieldItem);
      issues.push({
        section: 'recipes',
        id: recipe.id,
        path: '.components',
        message: `intact recovery of "${target.targetId}" returns "${yieldItem}" from an alternative component binding of "${recipe.id}", allowing alternative substitution`,
      });
    }
  }
  return issues;
};

const replenishableResetIssues = (
  registry: Registry,
  recipe: RecipeDef,
  route: { targetId: string; name: string; freshOutputs: ReadonlyMap<string, bigint> },
  state: { allSolidInputs: ReadonlySet<string>; reported: Set<string> },
): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const [yieldItem, batchCount] of route.freshOutputs) {
    if (batchCount <= 0n || state.reported.has(yieldItem) || !state.allSolidInputs.has(yieldItem)) {
      continue;
    }
    const def = registry.items.get(yieldItem);
    if (def && isReplenishableItem(registry, def)) {
      state.reported.add(yieldItem);
      issues.push({
        section: 'recipes',
        id: recipe.id,
        path: '.result',
        message: `recovering "${route.targetId}" via ${route.name} returns replenishable item "${yieldItem}" consumed by "${recipe.id}", resetting its charge, fuel, burn time, fill or factory component`,
      });
    }
  }
  return issues;
};

const pushResetOp = (graph: ResetGraph, op: MaterialOperation, meta: ResetOpMeta): void => {
  graph.ops.push(op);
  graph.meta.set(op, meta);
};

const allocResetStock = (graph: ResetGraph): string => {
  const stock = `@reset:${graph.objective.size}`;
  graph.objective.add(stock);
  return stock;
};

const pushRecoveryResetOp = (
  graph: ResetGraph,
  registry: Registry,
  args: {
    sourceStock: string;
    route: RecoveryRoute;
    section: ContentSection;
    id: string;
    repairedItems: ReadonlySet<string>;
  },
): void => {
  const balance = new Map<string, bigint>([[args.sourceStock, -1n]]);
  addBigCounts(balance, args.route.perUnit);
  if (anyDegradableYield(registry, args.route.freshYields, args.repairedItems)) {
    addBigCount(balance, allocResetStock(graph), 1n);
  }
  if (balance.size === 0) {
    return;
  }
  pushResetOp(
    graph,
    { balance, section: 'items', id: args.id, path: args.route.path },
    { section: args.section, id: args.id, path: args.route.path, role: 'recovery', routeLabel: args.route.name },
  );
};

const appendItemResetOps = (graph: ResetGraph, registry: Registry, context: ResolveContext): void => {
  for (const item of registry.items.values()) {
    for (const route of itemRoutes(registry, item, context.toolLevels)) {
      pushRecoveryResetOp(graph, registry, {
        sourceStock: item.id,
        route,
        section: 'items',
        id: item.id,
        repairedItems: context.repairedItems,
      });
    }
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
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (seenBlocks.has(id)) {
      continue;
    }
    seenBlocks.add(id);
    const step = blockTransitions(registry, id, context.rubbleIds);
    for (const { route, items } of step.yields) {
      const perUnit = expandedOutputs(registry, items);
      if (perUnit.size === 0) {
        continue;
      }
      pushRecoveryResetOp(graph, registry, {
        sourceStock: `@block:${id}`,
        route: { name: route, path: '.material', intact: false, perUnit, freshYields: perUnit },
        section: 'blocks',
        id,
        repairedItems: context.repairedItems,
      });
    }
    for (const next of step.nextBlocks) {
      pushResetOp(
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
      );
      queue.push(next);
    }
  }
};

const appendWorldResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  placedBlocks: ReadonlySet<string>,
): void => {
  for (const furniture of registry.furniture.values()) {
    for (const route of furnitureRoutes(registry, furniture, context.toolLevels)) {
      pushRecoveryResetOp(graph, registry, {
        sourceStock: `@entity:${furniture.id}`,
        route,
        section: 'furniture',
        id: furniture.id,
        repairedItems: context.repairedItems,
      });
    }
  }
  for (const boarding of registry.boardings.values()) {
    for (const route of boardingRoutes(registry, boarding, context.toolLevels)) {
      pushRecoveryResetOp(graph, registry, {
        sourceStock: `@boarding:${boarding.id}`,
        route,
        section: 'boardings',
        id: boarding.id,
        repairedItems: context.repairedItems,
      });
    }
  }
  appendBlockResetOps(graph, registry, context, placedBlocks);
};

const appendAlternativeCraftResetOps = (
  graph: ResetGraph,
  registry: Registry,
  args: {
    recipeId: string;
    craftBalance: Map<string, bigint>;
    multiGroups: readonly (readonly MaterialChoice[])[];
    repairedItems: ReadonlySet<string>;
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
      if (isDegradableItemId(registry, choice.item, args.repairedItems)) {
        addBigCount(choiceBalance, allocResetStock(graph), 1n);
      }
      pushResetOp(graph, { balance: choiceBalance, section: 'recipes', id: args.recipeId, path: '.result' }, meta);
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
  repairedItems: ReadonlySet<string>,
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
  let alwaysResets = target.degradable;
  let someAltResets = false;
  for (const group of solidGroups) {
    if (group.length === 1) {
      const only = group[0]!;
      addBigCount(craftBalance, only.item, -BigInt(only.count));
      alwaysResets ||= isDegradableItemId(registry, only.item, repairedItems);
    } else {
      multiGroups.push(group);
      someAltResets ||= group.some((choice) => isDegradableItemId(registry, choice.item, repairedItems));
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
      repairedItems,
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
  placedBlocks: ReadonlySet<string>,
): ReversibleFamilyIssue[] => {
  const graph: ResetGraph = { ops: [], objective: new Set(), meta: new Map(), nextGroup: 0 };
  appendItemResetOps(graph, registry, context);
  appendWorldResetOps(graph, registry, context, placedBlocks);
  for (const member of members) {
    appendCraftResetOps(graph, registry, member, context.repairedItems);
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

const checkFamilyMember = (
  registry: Registry,
  member: FamilyMember,
  familyAlts: ReadonlySet<string>,
): ReversibleFamilyIssue[] => {
  const { recipe, target, inputs } = member;
  const issues: ReversibleFamilyIssue[] = [];
  const batchFactory = targetBatchFactoryOutputs(registry, recipe);
  const reportedAlt = new Set<string>();
  const reportedReplenish = new Set<string>();
  const replenishState = { allSolidInputs: inputs.allSolidInputs, reported: reportedReplenish };

  // Removable factory-fitted children stay intact regardless of whether destructive recovery routes also exist.
  if (batchFactory.size > 0) {
    issues.push(...alternativeSubstitutionIssues(member, batchFactory, familyAlts, reportedAlt));
  }
  if ('item' in recipe.result) {
    const directFresh = expandedOutputs(registry, [{ item: recipe.result.item, count: recipe.result.count }]);
    issues.push(
      ...replenishableResetIssues(
        registry,
        recipe,
        { targetId: target.targetId, name: 'direct craft', freshOutputs: directFresh },
        replenishState,
      ),
    );
  }
  for (const route of target.routes) {
    if (route.intact) {
      const batchOutputs = combineBatchOutputs(batchFactory, route.perUnit, recipe.result.count);
      issues.push(...alternativeSubstitutionIssues(member, batchOutputs, familyAlts, reportedAlt));
    }
    issues.push(
      ...replenishableResetIssues(
        registry,
        recipe,
        {
          targetId: target.targetId,
          name: route.name,
          freshOutputs: combineBatchOutputs(batchFactory, route.freshYields, recipe.result.count),
        },
        replenishState,
      ),
    );
  }
  return issues;
};

const checkExclusiveRoutes = (registry: Registry, toolLevels: ReadonlyMap<string, number>): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const item of registry.items.values()) {
    if (!(item.disassembly && item.salvage)) {
      continue;
    }
    const intact = expandedOutputs(registry, maxRecoveryOutputs(registry, item.disassembly, toolLevels));
    const destructive = expandedOutputs(registry, item.salvage);
    if (dominatesOutputs(destructive, intact)) {
      issues.push({
        section: 'items',
        id: item.id,
        path: '.salvage',
        message: `destructive salvage of "${item.id}" matches or exceeds max intact disassembly`,
      });
    }
  }
  for (const furniture of registry.furniture.values()) {
    if (!(furniture.takeApart?.yield && furniture.ruin?.debris)) {
      continue;
    }
    const intact = expandedOutputs(registry, maxRecoveryOutputs(registry, furniture.takeApart.yield, toolLevels));
    const destructive = expandedOutputs(registry, furniture.ruin.debris);
    if (dominatesOutputs(destructive, intact)) {
      issues.push({
        section: 'furniture',
        id: furniture.id,
        path: '.ruin.debris',
        message: `ruin debris of "${furniture.id}" matches or exceeds max intact take-apart yield`,
      });
    }
  }
  return issues;
};

const collectRepairedItems = (registry: Registry): Set<string> => {
  const repairedItems = new Set<string>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair' && 'item' in recipe.result && !recipe.repair?.entity && !recipe.repair?.block) {
      repairedItems.add(recipe.result.item);
    }
  }
  return repairedItems;
};

const collectFamilyMembers = (
  registry: Registry,
  context: ResolveContext,
): {
  families: Map<string, FamilyMember[]>;
  allMembers: FamilyMember[];
  placedBlocks: Set<string>;
} => {
  const families = new Map<string, FamilyMember[]>();
  const allMembers: FamilyMember[] = [];
  const placedBlocks = new Set<string>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair') {
      continue;
    }
    const inputs = analyzeRecipeInputs(recipe);
    for (const target of resolveTargets(registry, recipe, context)) {
      if ('block' in recipe.result) {
        placedBlocks.add(target.targetId);
      }
      const member: FamilyMember = { recipe, target, inputs };
      allMembers.push(member);
      const members = families.get(target.key) ?? [];
      members.push(member);
      families.set(target.key, members);
    }
  }
  return { families, allMembers, placedBlocks };
};

/**
 * Compiled-registry authoring audit for reversible crafting and recovery families.
 * Runs in `authoringIssues` (`validate`), never in `buildRegistry`.
 */
export const reversibleFamilyIssues = (registry: Registry): ReversibleFamilyIssue[] => {
  const context: ResolveContext = {
    repairedItems: collectRepairedItems(registry),
    toolLevels: maxAttainableToolLevels(registry),
    rubbleIds: rubbleBlockIds(registry),
  };
  const issues: ReversibleFamilyIssue[] = [...checkExclusiveRoutes(registry, context.toolLevels)];
  const { families, allMembers, placedBlocks } = collectFamilyMembers(registry, context);
  issues.push(...globalWearResetIssues(registry, allMembers, context, placedBlocks));
  for (const family of families.values()) {
    const familyAlts = familyAlternativeItems(family);
    for (const member of family) {
      issues.push(...checkFamilyMember(registry, member, familyAlts));
    }
  }
  return issues;
};
