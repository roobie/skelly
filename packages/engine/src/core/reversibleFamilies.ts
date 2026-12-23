import { compareCodeUnits } from './codeUnitOrder.ts';
import type { Registry } from './content.ts';
import { maxAttainableToolLevels, maxRecoveryOutputs } from './disassembly.ts';
import { housingBlueprint, seededHousingPartOutcomes } from './housing.ts';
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
  /** Per-unit outputs reachable through this route, including factory-installed components on fresh outputs. */
  readonly perUnit: ReadonlyMap<string, number>;
  /** Subset of `perUnit` minted fresh (condition 1 / full charge / fresh fill / fresh food) rather than retained. */
  readonly freshYields: ReadonlyMap<string, number>;
}

const addCount = (counts: Map<string, number>, item: string, count: number): void => {
  if (count > 0) {
    counts.set(item, (counts.get(item) ?? 0) + count);
  }
};

const addExpandedItem = (
  registry: Registry,
  counts: Map<string, number>,
  spec: { readonly item: string; readonly count: number; readonly seen?: ReadonlySet<string> },
): void => {
  const { item: itemId, count, seen: initialSeen } = spec;
  if (count <= 0) {
    return;
  }
  const walk = (id: string, seen: ReadonlySet<string>): void => {
    addCount(counts, id, count);
    if (seen.has(id)) {
      return;
    }
    const comesWith = registry.items.get(id)?.consumableSlot?.comesWith;
    if (comesWith) {
      const nextSeen = new Set(seen);
      nextSeen.add(id);
      walk(comesWith, nextSeen);
    }
  };
  walk(itemId, initialSeen ?? new Set());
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
    addExpandedItem(registry, outputs, row);
  }
  return outputs;
};

const combineOutputs = (left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): Map<string, number> => {
  const merged = new Map(left);
  for (const [item, count] of right) {
    addCount(merged, item, count);
  }
  return merged;
};

const targetFactoryOutputs = (registry: Registry, item: ItemDef): Map<string, number> => {
  const outputs = new Map<string, number>();
  const comesWith = item.consumableSlot?.comesWith;
  if (comesWith) {
    addExpandedItem(registry, outputs, { item: comesWith, count: 1, seen: new Set([item.id]) });
  }
  return outputs;
};

const scaleOutputs = (perUnit: ReadonlyMap<string, number>, factor: number): Map<string, number> => {
  const scaled = new Map<string, number>();
  for (const [item, count] of perUnit) {
    addCount(scaled, item, count * factor);
  }
  return scaled;
};

const isDegradableItem = (item: ItemDef, repairedItems: ReadonlySet<string>): boolean =>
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
  repairedItems.has(item.id);

const isReplenishableItem = (item: ItemDef): boolean =>
  item.consumable !== undefined ||
  item.consumableSlot?.comesWith !== undefined ||
  item.igniter !== undefined ||
  item.light?.burnTimeGameHours !== undefined ||
  item.vessel?.initialContents.kind === 'filled' ||
  item.food !== undefined;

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

type SolidGroup = readonly { readonly item: string; readonly count: number }[];

interface ResettableCheckContext {
  readonly registry: Registry;
  readonly repairedItems: ReadonlySet<string>;
}

const coversAlternativeGroups = (
  context: ResettableCheckContext,
  groups: readonly SolidGroup[],
  remaining: Map<string, number>,
  initialResettable: boolean,
): boolean => {
  const search = (index: number, hasResettable: boolean): boolean => {
    if (index === groups.length) {
      return hasResettable;
    }
    for (const alt of groups[index]!) {
      const available = remaining.get(alt.item) ?? 0;
      if (available < alt.count) {
        continue;
      }
      const def = context.registry.items.get(alt.item);
      const nextResettable = hasResettable || Boolean(def && isDegradableItem(def, context.repairedItems));
      remaining.set(alt.item, available - alt.count);
      if (search(index + 1, nextResettable)) {
        return true;
      }
      remaining.set(alt.item, available);
    }
    return false;
  };
  return search(0, initialResettable);
};

/**
 * Whether any valid solid-only choice for `recipe` is completely covered by `batchOutputs` while either
 * the crafted target or at least one item in that covered choice is degradable (so the cycle resets wear/state).
 */
const coversResettableSolidChoice = (
  context: ResettableCheckContext,
  recipe: RecipeDef,
  targetDegradable: boolean,
  batchOutputs: ReadonlyMap<string, number>,
): boolean => {
  const solidGroups = recipe.components.map((group) => group.filter((row) => 'item' in row));
  if (solidGroups.some((group) => group.length === 0)) {
    return false;
  }
  const remaining = new Map(batchOutputs);
  const multiGroups: SolidGroup[] = [];
  let hasResettable = targetDegradable;
  for (const group of solidGroups) {
    if (group.length === 1) {
      const only = group[0]!;
      const available = remaining.get(only.item) ?? 0;
      if (available < only.count) {
        return false;
      }
      remaining.set(only.item, available - only.count);
      const def = context.registry.items.get(only.item);
      if (def && isDegradableItem(def, context.repairedItems)) {
        hasResettable = true;
      }
    } else {
      multiGroups.push(group);
    }
  }
  return coversAlternativeGroups(context, multiGroups, remaining, hasResettable);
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
  const factory = targetFactoryOutputs(registry, item);
  if (item.disassembly) {
    const perUnit = combineOutputs(
      factory,
      expandedOutputs(registry, maxRecoveryOutputs(registry, item.disassembly, toolLevels)),
    );
    routes.push({ name: 'disassembly', intact: true, perUnit, freshYields: perUnit });
  }
  if (item.salvage) {
    const perUnit = combineOutputs(factory, expandedOutputs(registry, item.salvage));
    routes.push({ name: 'salvage', intact: false, perUnit, freshYields: perUnit });
  }
  if (item.unpack) {
    const payload = [{ item: item.unpack.item, count: item.unpack.count }];
    if (item.unpack.inPlace) {
      // In-place opening keeps the instance (no fresh fitted components), except non-perishable -> perishable food
      // starts fresh food exposure (`packages/engine/src/game/unpacking.ts`, `Unpacking`).
      const perUnit = combineOutputs(factory, fixedOutputs(payload));
      const payloadDef = registry.items.get(item.unpack.item);
      const freshFood =
        !item.food && payloadDef?.food !== undefined ? fixedOutputs(payload) : new Map<string, number>();
      routes.push({
        name: 'unpack',
        intact: true,
        perUnit,
        freshYields: combineOutputs(factory, freshFood),
      });
    } else {
      const perUnit = combineOutputs(factory, expandedOutputs(registry, payload));
      routes.push({ name: 'unpack', intact: true, perUnit, freshYields: perUnit });
    }
  }
  if (routes.length === 0 && factory.size > 0) {
    routes.push({ name: 'consumableSlot.comesWith', intact: true, perUnit: factory, freshYields: factory });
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
    if (!(takeApart || debris) && seeded.length > 0) {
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

interface ResolvedTarget {
  readonly key: string;
  readonly targetId: string;
  readonly degradable: boolean;
  readonly routes: RecoveryRoute[];
}

const resolveTarget = (
  registry: Registry,
  recipe: RecipeDef,
  repairedItems: ReadonlySet<string>,
  toolLevels: ReadonlyMap<string, number>,
): ResolvedTarget | undefined => {
  const { result } = recipe;
  if ('item' in result) {
    const item = registry.items.get(result.item);
    return item
      ? {
          key: `item:${item.id}`,
          targetId: item.id,
          degradable: isDegradableItem(item, repairedItems),
          routes: itemRoutes(registry, item, toolLevels),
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
          routes: furnitureRoutes(registry, furniture, toolLevels),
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
          routes: boardingRoutes(registry, boarding, toolLevels),
        }
      : undefined;
  }
  return undefined;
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
  batchOutputs: ReadonlyMap<string, number>,
  familyAlts: ReadonlySet<string>,
): ReversibleFamilyIssue[] => {
  const { recipe, target, inputs } = member;
  const issues: ReversibleFamilyIssue[] = [];
  for (const [yieldItem, batchCount] of batchOutputs) {
    if (familyAlts.has(yieldItem) && batchCount > (inputs.guaranteedMin.get(yieldItem) ?? 0)) {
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
  route: { targetId: string; name: string; freshOutputs: ReadonlyMap<string, number> },
  allSolidInputs: ReadonlySet<string>,
): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const [yieldItem, batchCount] of route.freshOutputs) {
    if (batchCount <= 0 || !allSolidInputs.has(yieldItem)) {
      continue;
    }
    const def = registry.items.get(yieldItem);
    if (def && isReplenishableItem(def)) {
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

const MAX_MIXED_SPLITS = 20_000;

const dedupeRelevantRoutes = (
  routes: readonly RecoveryRoute[],
  allSolidInputs: ReadonlySet<string>,
): RecoveryRoute[] => {
  const uniqueRoutes: RecoveryRoute[] = [];
  const seenKeys = new Set<string>();
  for (const route of routes) {
    const relevant = [...route.perUnit]
      .filter(([item, qty]) => qty > 0 && allSolidInputs.has(item))
      .sort(([a], [b]) => compareCodeUnits(a, b));
    if (relevant.length === 0) {
      continue;
    }
    const signature = relevant.map(([item, qty]) => `${item}:${qty}`).join(',');
    if (!seenKeys.has(signature)) {
      seenKeys.add(signature);
      uniqueRoutes.push(route);
    }
  }
  return uniqueRoutes;
};

const combineSplitOutputs = (routes: readonly RecoveryRoute[], counts: readonly number[]): Map<string, number> => {
  const combined = new Map<string, number>();
  for (let i = 0; i < routes.length; i++) {
    const qty = counts[i]!;
    if (qty === 0) {
      continue;
    }
    for (const [item, perUnit] of routes[i]!.perUnit) {
      addCount(combined, item, perUnit * qty);
    }
  }
  return combined;
};

const formatSplitRouteNames = (routes: readonly RecoveryRoute[], counts: readonly number[]): string =>
  routes.flatMap((route, i) => (counts[i]! > 0 ? [route.name] : [])).join(' + ');

/**
 * Checks every pure route first, then enumerates mixed route combinations across distinct output units
 * when a batch produces multiple units with multiple routes.
 */
const findResettingRouteCombination = (
  routes: readonly RecoveryRoute[],
  count: number,
  allSolidInputs: ReadonlySet<string>,
  triggersReset: (batchOutputs: ReadonlyMap<string, number>) => boolean,
): string | undefined => {
  for (const route of routes) {
    if (triggersReset(scaleOutputs(route.perUnit, count))) {
      return route.name;
    }
  }
  if (count < 2 || routes.length < 2) {
    return undefined;
  }
  const uniqueRoutes = dedupeRelevantRoutes(routes, allSolidInputs);
  if (uniqueRoutes.length < 2) {
    return undefined;
  }
  const counts = new Array<number>(uniqueRoutes.length).fill(0);
  let checked = 0;
  const evaluateLeaf = (remaining: number): string | undefined => {
    counts[uniqueRoutes.length - 1] = remaining;
    if (counts.filter((qty) => qty > 0).length < 2) {
      return undefined;
    }
    checked += 1;
    return triggersReset(combineSplitOutputs(uniqueRoutes, counts))
      ? formatSplitRouteNames(uniqueRoutes, counts)
      : undefined;
  };
  const search = (index: number, remaining: number): string | undefined => {
    if (checked >= MAX_MIXED_SPLITS) {
      return undefined;
    }
    if (index === uniqueRoutes.length - 1) {
      return evaluateLeaf(remaining);
    }
    for (let qty = 0; qty <= remaining; qty++) {
      counts[index] = qty;
      const hit = search(index + 1, remaining - qty);
      if (hit) {
        return hit;
      }
    }
    return undefined;
  };
  return search(0, count);
};

const checkFamilyMember = (
  registry: Registry,
  member: FamilyMember,
  familyAlts: ReadonlySet<string>,
  repairedItems: ReadonlySet<string>,
): ReversibleFamilyIssue[] => {
  const { recipe, target, inputs } = member;
  const issues: ReversibleFamilyIssue[] = [];
  const resetRoute = findResettingRouteCombination(
    target.routes,
    recipe.result.count,
    inputs.allSolidInputs,
    (batchOutputs) => coversResettableSolidChoice({ registry, repairedItems }, recipe, target.degradable, batchOutputs),
  );
  if (resetRoute) {
    issues.push({
      section: 'recipes',
      id: recipe.id,
      path: '.result',
      message: `crafting "${recipe.id}" and recovering "${target.targetId}" via ${resetRoute} returns all solid inputs at max recovery, allowing a lossless wear or charge reset`,
    });
  }
  for (const route of target.routes) {
    if (route.intact) {
      const batchOutputs = scaleOutputs(route.perUnit, recipe.result.count);
      issues.push(...alternativeSubstitutionIssues(member, batchOutputs, familyAlts));
    }
    issues.push(
      ...replenishableResetIssues(
        registry,
        recipe,
        {
          targetId: target.targetId,
          name: route.name,
          freshOutputs: scaleOutputs(route.freshYields, recipe.result.count),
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
    const intact = fixedOutputs(maxRecoveryOutputs(registry, item.disassembly, toolLevels));
    const destructive = fixedOutputs(item.salvage);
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
    const intact = fixedOutputs(maxRecoveryOutputs(registry, furniture.takeApart.yield, toolLevels));
    const destructive = fixedOutputs(furniture.ruin.debris);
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
  const repairedItems = new Set<string>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair' && 'item' in recipe.result && !recipe.repair?.entity && !recipe.repair?.block) {
      repairedItems.add(recipe.result.item);
    }
  }
  const issues: ReversibleFamilyIssue[] = [...checkExclusiveRoutes(registry, toolLevels)];
  const families = new Map<string, FamilyMember[]>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair') {
      continue;
    }
    const target = resolveTarget(registry, recipe, repairedItems, toolLevels);
    if (!target || target.routes.length === 0) {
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
