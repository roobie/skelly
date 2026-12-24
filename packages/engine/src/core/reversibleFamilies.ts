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
  readonly intact: boolean;
  /** Per-unit recovery outputs from one recovered target unit (excluding target's own batch factory children). */
  readonly perUnit: ReadonlyMap<string, number>;
  /** Subset of `perUnit` minted fresh (condition 1 / full charge / fresh fill / fresh food) rather than retained. */
  readonly freshYields: ReadonlyMap<string, number>;
}

const RESET_TARGET_STOCK = '@resetTarget';
const RESET_EVENT_STOCK = '@resetEvent';
const RESET_OBJECTIVE = new Set([RESET_EVENT_STOCK]);

const addCount = (counts: Map<string, number>, item: string, count: number): void => {
  if (count > 0) {
    counts.set(item, (counts.get(item) ?? 0) + count);
  }
};

const addBigCount = (counts: Map<string, bigint>, item: string, delta: bigint): void => {
  const total = (counts.get(item) ?? 0n) + delta;
  if (total === 0n) {
    counts.delete(item);
  } else {
    counts.set(item, total);
  }
};

const fixedOutputs = (rows: readonly { item: string; count: number }[]): Map<string, number> => {
  const outputs = new Map<string, number>();
  for (const row of rows) {
    addCount(outputs, row.item, row.count);
  }
  return outputs;
};

const expandedOutputs = (registry: Registry, rows: readonly { item: string; count: number }[]): Map<string, number> => {
  const outputs = new Map<string, number>();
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
  const children = new Map<string, number>();
  addFactoryFittedChildren(registry, children, def.id, Math.ceil(recipe.result.count / itemStackLimit(def)));
  for (const [item, count] of children) {
    addBigCount(outputs, item, BigInt(count));
  }
  return outputs;
};

const combineBatchOutputs = (
  batchFactory: ReadonlyMap<string, bigint>,
  perUnit: ReadonlyMap<string, number>,
  factor: number,
): Map<string, bigint> => {
  const merged = new Map(batchFactory);
  const scale = BigInt(factor);
  for (const [item, count] of perUnit) {
    if (count > 0) {
      addBigCount(merged, item, BigInt(count) * scale);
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

const isReplenishableItem = (registry: Registry, item: ItemDef): boolean =>
  item.consumable !== undefined ||
  item.igniter !== undefined ||
  item.light?.burnTimeGameHours !== undefined ||
  item.vessel?.initialContents.kind === 'filled' ||
  item.food !== undefined ||
  defaultFittedEntries(registry, item).length > 0;

const dominatesOutputs = (candidate: ReadonlyMap<string, number>, baseline: ReadonlyMap<string, number>): boolean => {
  if (candidate.size === 0 || baseline.size === 0) {
    return false;
  }
  for (const [item, count] of baseline) {
    if ((candidate.get(item) ?? 0) < count) {
      return false;
    }
  }
  return true;
};

interface AnalyzedInputs {
  readonly guaranteedMin: ReadonlyMap<string, number>;
  readonly maxInput: ReadonlyMap<string, number>;
  readonly allSolidInputs: ReadonlySet<string>;
}

const analyzeRecipeInputs = (recipe: RecipeDef): AnalyzedInputs => {
  const guaranteedMin = new Map<string, number>();
  const maxInput = new Map<string, number>();
  const allSolidInputs = new Set<string>();
  for (const group of recipe.components) {
    const solid = group.filter((row) => 'item' in row);
    const groupMax = new Map<string, number>();
    for (const row of solid) {
      allSolidInputs.add(row.item);
      if (row.count > (groupMax.get(row.item) ?? 0)) {
        groupMax.set(row.item, row.count);
      }
    }
    for (const [item, count] of groupMax) {
      addCount(maxInput, item, count);
    }
    if (group.length === 1 && solid.length === 1) {
      addCount(guaranteedMin, solid[0]!.item, solid[0]!.count);
      continue;
    }
    if (solid.length === group.length && solid.length > 0 && solid.every((row) => row.item === solid[0]!.item)) {
      addCount(guaranteedMin, solid[0]!.item, Math.min(...solid.map((row) => row.count)));
    }
  }
  return { guaranteedMin, maxInput, allSolidInputs };
};

const itemRoutes = (registry: Registry, item: ItemDef, toolLevels: ReadonlyMap<string, number>): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  if (item.disassembly) {
    const perUnit = expandedOutputs(registry, maxRecoveryOutputs(registry, item.disassembly, toolLevels));
    routes.push({ name: 'disassembly', intact: true, perUnit, freshYields: perUnit });
  }
  if (item.salvage) {
    const perUnit = expandedOutputs(registry, item.salvage);
    routes.push({ name: 'salvage', intact: false, perUnit, freshYields: perUnit });
  }
  if (item.unpack) {
    const payload = [{ item: item.unpack.item, count: item.unpack.count }];
    if (item.unpack.inPlace) {
      // In-place opening keeps the instance (no fresh fitted components), except non-perishable -> perishable food
      // starts fresh food exposure (`packages/engine/src/game/unpacking.ts`, `Unpacking`).
      const perUnit = fixedOutputs(payload);
      const payloadDef = registry.items.get(item.unpack.item);
      const freshFood =
        !item.food && payloadDef?.food !== undefined ? fixedOutputs(payload) : new Map<string, number>();
      routes.push({ name: 'unpack', intact: true, perUnit, freshYields: freshFood });
    } else {
      const perUnit = expandedOutputs(registry, payload);
      routes.push({ name: 'unpack', intact: true, perUnit, freshYields: perUnit });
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
      routes.push({ name: 'takeApart', intact: true, perUnit, freshYields: perUnit });
    }
    if (debris) {
      const perUnit = expandedOutputs(registry, [...seeded, ...debris]);
      routes.push({ name: 'ruin.debris', intact: false, perUnit, freshYields: perUnit });
    }
    if (!takeApart && seeded.length > 0) {
      const perUnit = expandedOutputs(registry, seeded);
      routes.push({ name: 'takeApart.parts', intact: true, perUnit, freshYields: perUnit });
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
  return [{ name: 'takeApart', intact: true, perUnit, freshYields: perUnit }];
};

const placedBlockIds = (recipe: RecipeDef): string[] => {
  if (!('block' in recipe.result)) {
    return [];
  }
  return recipe.facingBlocks ? [...new Set([recipe.facingBlocks.x, recipe.facingBlocks.z])] : [recipe.result.block];
};

const blockRoutes = (
  registry: Registry,
  startIds: readonly string[],
  rubbleIds: ReadonlySet<string>,
): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  const seen = new Set<string>();
  const queue = [...startIds];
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
        routes.push({ name: route, intact: false, perUnit, freshYields: perUnit });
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

const resolveTarget = (registry: Registry, recipe: RecipeDef, context: ResolveContext): ResolvedTarget | undefined => {
  const { result } = recipe;
  if ('item' in result) {
    const item = registry.items.get(result.item);
    return item
      ? {
          key: `item:${item.id}`,
          targetId: item.id,
          degradable: isDegradableItem(registry, item, context.repairedItems),
          routes: itemRoutes(registry, item, context.toolLevels),
        }
      : undefined;
  }
  if ('entity' in result) {
    const furniture = registry.furniture.get(result.entity);
    return furniture
      ? {
          key: `entity:${furniture.id}`,
          targetId: furniture.id,
          degradable: true,
          routes: furnitureRoutes(registry, furniture, context.toolLevels),
        }
      : undefined;
  }
  if ('boarding' in result) {
    const boarding = registry.boardings.get(result.boarding);
    return boarding
      ? {
          key: `boarding:${boarding.id}`,
          targetId: boarding.id,
          degradable: true,
          routes: boardingRoutes(registry, boarding, context.toolLevels),
        }
      : undefined;
  }
  const blockIds = placedBlockIds(recipe);
  const validBlocks = blockIds
    .map((id) => registry.blocks[registry.blockIds.get(id) ?? -1])
    .filter((block): block is NonNullable<typeof block> => block !== undefined);
  if (validBlocks.length === 0) {
    return undefined;
  }
  const degradable = validBlocks.some(
    (block) => block.solid && registry.blockMaterials.get(block.material)?.breakable === true,
  );
  return {
    key: `block:${result.block}`,
    targetId: result.block,
    degradable,
    routes: blockRoutes(registry, blockIds, context.rubbleIds),
  };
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
      const aMax = BigInt(a.inputs.maxInput.get(item) ?? 0);
      const aCount = BigInt(a.recipe.result.count);
      return family.some((b) => {
        const bMin = BigInt(b.inputs.guaranteedMin.get(item) ?? 0);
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
): ReversibleFamilyIssue[] => {
  const { recipe, target, inputs } = member;
  const issues: ReversibleFamilyIssue[] = [];
  for (const [yieldItem, batchCount] of batchOutputs) {
    if (familyAlts.has(yieldItem) && batchCount > BigInt(inputs.guaranteedMin.get(yieldItem) ?? 0)) {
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
  allSolidInputs: ReadonlySet<string>,
): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const [yieldItem, batchCount] of route.freshOutputs) {
    if (batchCount <= 0n || !allSolidInputs.has(yieldItem)) {
      continue;
    }
    const def = registry.items.get(yieldItem);
    if (def && isReplenishableItem(registry, def)) {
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

const buildAlternativeResetOps = (
  recipeId: string,
  craftBalance: Map<string, bigint>,
  multiGroups: readonly (readonly MaterialChoice[])[],
  itemDegradable: (id: string) => boolean,
): MaterialOperation[] => {
  const ops: MaterialOperation[] = [];
  for (let index = 0; index < multiGroups.length; index++) {
    const groupStock = `@resetGroup:${index}`;
    addBigCount(craftBalance, groupStock, -1n);
    for (const choice of multiGroups[index]!) {
      const choiceBalance = new Map<string, bigint>([
        [choice.item, -BigInt(choice.count)],
        [groupStock, 1n],
      ]);
      if (itemDegradable(choice.item)) {
        addBigCount(choiceBalance, RESET_EVENT_STOCK, 1n);
      }
      ops.push({ balance: choiceBalance, section: 'recipes', id: recipeId, path: '.choice' });
    }
  }
  ops.push({ balance: craftBalance, section: 'recipes', id: recipeId, path: '.craft' });
  return ops;
};

const buildCraftResetOps = (
  registry: Registry,
  member: FamilyMember,
  batchFactory: ReadonlyMap<string, bigint>,
  repairedItems: ReadonlySet<string>,
): MaterialOperation[] | undefined => {
  const { recipe, target, inputs } = member;
  const solidGroups: MaterialChoice[][] = recipe.components.map((group) =>
    group.filter((row): row is MaterialChoice => 'item' in row),
  );
  if (solidGroups.some((group) => group.length === 0)) {
    return undefined;
  }
  const craftBalance = new Map<string, bigint>([[RESET_TARGET_STOCK, BigInt(recipe.result.count)]]);
  for (const [item, count] of batchFactory) {
    if (inputs.allSolidInputs.has(item)) {
      addBigCount(craftBalance, item, count);
    }
  }
  const multiGroups: MaterialChoice[][] = [];
  let alwaysResets = target.degradable;
  let someAltResets = false;
  const itemDegradable = (id: string): boolean => {
    const def = registry.items.get(id);
    return def !== undefined && isDegradableItem(registry, def, repairedItems);
  };
  for (const group of solidGroups) {
    if (group.length === 1) {
      const only = group[0]!;
      addBigCount(craftBalance, only.item, -BigInt(only.count));
      alwaysResets ||= itemDegradable(only.item);
    } else {
      multiGroups.push(group);
      someAltResets ||= group.some((choice) => itemDegradable(choice.item));
    }
  }
  if (!(alwaysResets || someAltResets)) {
    return undefined;
  }
  if (alwaysResets) {
    addBigCount(craftBalance, RESET_EVENT_STOCK, 1n);
    return [{ balance: craftBalance, groups: multiGroups, section: 'recipes', id: recipe.id, path: '.craft' }];
  }
  return buildAlternativeResetOps(recipe.id, craftBalance, multiGroups, itemDegradable);
};

const buildRecoveryResetOps = (member: FamilyMember): MaterialOperation[] => {
  const { recipe, target, inputs } = member;
  const ops: MaterialOperation[] = [];
  for (const route of target.routes) {
    const balance = new Map<string, bigint>([[RESET_TARGET_STOCK, -1n]]);
    for (const [item, qty] of route.perUnit) {
      if (qty > 0 && inputs.allSolidInputs.has(item)) {
        addBigCount(balance, item, BigInt(qty));
      }
    }
    if (balance.size > 1) {
      ops.push({ balance, section: 'recipes', id: route.name, path: '.recovery' });
    }
  }
  if ('item' in recipe.result && inputs.allSolidInputs.has(recipe.result.item)) {
    ops.push({
      balance: new Map<string, bigint>([
        [RESET_TARGET_STOCK, -1n],
        [recipe.result.item, 1n],
      ]),
      section: 'recipes',
      id: 'direct craft',
      path: '.direct',
    });
  }
  return ops;
};

const wearResetIssue = (
  registry: Registry,
  member: FamilyMember,
  batchFactory: ReadonlyMap<string, bigint>,
  repairedItems: ReadonlySet<string>,
): ReversibleFamilyIssue | undefined => {
  const craftOps = buildCraftResetOps(registry, member, batchFactory, repairedItems);
  if (!craftOps) {
    return undefined;
  }
  const result = materialCycle([...craftOps, ...buildRecoveryResetOps(member)], {}, RESET_OBJECTIVE);
  if (result.kind === 'balanced') {
    return undefined;
  }
  if (result.kind === 'limit') {
    return {
      section: 'recipes',
      id: member.recipe.id,
      path: '.result',
      message: `cannot verify reversible wear/charge safety for "${member.recipe.id}" within solver limits`,
    };
  }
  const routeNames = [
    ...new Set(result.operations.filter((op) => op.path === '.recovery' || op.path === '.direct').map((op) => op.id)),
  ];
  const fallbackLabel = batchFactory.size > 0 ? 'factory-fitted component' : 'direct craft';
  const label = routeNames.length > 0 ? routeNames.join(' + ') : fallbackLabel;
  return {
    section: 'recipes',
    id: member.recipe.id,
    path: '.result',
    message: `crafting "${member.recipe.id}" and recovering "${member.target.targetId}" via ${label} returns all solid inputs at max recovery, allowing a lossless wear or charge reset`,
  };
};

const checkFamilyMember = (
  registry: Registry,
  member: FamilyMember,
  familyAlts: ReadonlySet<string>,
  repairedItems: ReadonlySet<string>,
): ReversibleFamilyIssue[] => {
  const { recipe, target, inputs } = member;
  const issues: ReversibleFamilyIssue[] = [];
  const batchFactory = targetBatchFactoryOutputs(registry, recipe);
  const resetIssue = wearResetIssue(registry, member, batchFactory, repairedItems);
  if (resetIssue) {
    issues.push(resetIssue);
  }
  if (target.routes.length === 0 && batchFactory.size > 0) {
    issues.push(...alternativeSubstitutionIssues(member, batchFactory, familyAlts));
    issues.push(
      ...replenishableResetIssues(
        registry,
        recipe,
        { targetId: target.targetId, name: 'factory-fitted component', freshOutputs: batchFactory },
        inputs.allSolidInputs,
      ),
    );
    return issues;
  }
  for (const route of target.routes) {
    if (route.intact) {
      const batchOutputs = combineBatchOutputs(batchFactory, route.perUnit, recipe.result.count);
      issues.push(...alternativeSubstitutionIssues(member, batchOutputs, familyAlts));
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
        inputs.allSolidInputs,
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

/**
 * Compiled-registry authoring audit for reversible crafting and recovery families.
 * Runs in `authoringIssues` (`validate`), never in `buildRegistry`.
 */
export const reversibleFamilyIssues = (registry: Registry): ReversibleFamilyIssue[] => {
  const toolLevels = maxAttainableToolLevels(registry);
  const rubbleIds = rubbleBlockIds(registry);
  const repairedItems = new Set<string>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair' && 'item' in recipe.result && !recipe.repair?.entity && !recipe.repair?.block) {
      repairedItems.add(recipe.result.item);
    }
  }
  const context: ResolveContext = { repairedItems, toolLevels, rubbleIds };
  const issues: ReversibleFamilyIssue[] = [...checkExclusiveRoutes(registry, toolLevels)];
  const families = new Map<string, FamilyMember[]>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair') {
      continue;
    }
    const target = resolveTarget(registry, recipe, context);
    if (!target) {
      continue;
    }
    const members = families.get(target.key) ?? [];
    members.push({ recipe, target, inputs: analyzeRecipeInputs(recipe) });
    families.set(target.key, members);
  }
  for (const family of families.values()) {
    const familyAlts = familyAlternativeItems(family);
    for (const member of family) {
      issues.push(...checkFamilyMember(registry, member, familyAlts, repairedItems));
    }
  }
  return issues;
};
