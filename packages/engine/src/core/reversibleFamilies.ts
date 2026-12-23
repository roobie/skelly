import type { Registry } from './content.ts';
import type { BoardingDef, ContentSection, FurnitureDef, ItemDef, RecipeDef, RecoveryWork } from './schema.ts';

export interface ReversibleFamilyIssue {
  readonly section: ContentSection;
  readonly id: string;
  readonly path: string;
  readonly message: string;
}

interface RecoveryRoute {
  readonly name: string;
  readonly intact: boolean;
  readonly perUnit: ReadonlyMap<string, number>;
}

const rounded = (value: number, mode: 'floor' | 'round' | 'ceil'): number => {
  if (mode === 'floor') {
    return Math.floor(value);
  }
  if (mode === 'round') {
    return Math.round(value);
  }
  return Math.ceil(value);
};

const addCount = (counts: Map<string, number>, item: string, count: number): void => {
  if (count > 0) {
    counts.set(item, (counts.get(item) ?? 0) + count);
  }
};

const maxWorkOutputs = (work: RecoveryWork): Map<string, number> => {
  const outputs = new Map<string, number>();
  for (const row of work.yields) {
    const maxFraction = Math.max(...row.fractions);
    const maxBonus = row.toolModifier ? Math.max(0, ...row.toolModifier.bonusByLevel) : 0;
    const multiplier = Math.min(1, maxFraction + maxBonus);
    addCount(outputs, row.item, rounded(row.count * multiplier, row.rounding));
  }
  return outputs;
};

const fixedOutputs = (rows: readonly { item: string; count: number }[]): Map<string, number> => {
  const outputs = new Map<string, number>();
  for (const row of rows) {
    addCount(outputs, row.item, row.count);
  }
  return outputs;
};

const scaleOutputs = (perUnit: ReadonlyMap<string, number>, factor: number): Map<string, number> => {
  const scaled = new Map<string, number>();
  for (const [item, count] of perUnit) {
    scaled.set(item, count * factor);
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

const coversAlternativeGroups = (
  groups: readonly SolidGroup[],
  index: number,
  remaining: Map<string, number>,
): boolean => {
  if (index === groups.length) {
    return true;
  }
  for (const alt of groups[index]!) {
    const available = remaining.get(alt.item) ?? 0;
    if (available < alt.count) {
      continue;
    }
    remaining.set(alt.item, available - alt.count);
    if (coversAlternativeGroups(groups, index + 1, remaining)) {
      return true;
    }
    remaining.set(alt.item, available);
  }
  return false;
};

/** Whether any valid solid-only alternative choice for `recipe` is completely covered by `batchOutputs`. */
const coversAnySolidChoice = (recipe: RecipeDef, batchOutputs: ReadonlyMap<string, number>): boolean => {
  const solidGroups = recipe.components.map((group) => group.filter((row) => 'item' in row));
  if (solidGroups.some((group) => group.length === 0)) {
    return false;
  }
  const remaining = new Map(batchOutputs);
  const multiGroups: SolidGroup[] = [];
  for (const group of solidGroups) {
    if (group.length === 1) {
      const only = group[0]!;
      const available = remaining.get(only.item) ?? 0;
      if (available < only.count) {
        return false;
      }
      remaining.set(only.item, available - only.count);
    } else {
      multiGroups.push(group);
    }
  }
  return coversAlternativeGroups(multiGroups, 0, remaining);
};

const analyzeRecipeInputs = (recipe: RecipeDef) => {
  const guaranteedMin = new Map<string, number>();
  const alternativeOnly = new Set<string>();
  const allSolidInputs = new Set<string>();
  for (const group of recipe.components) {
    const solid = group.filter((row) => 'item' in row);
    for (const row of solid) {
      allSolidInputs.add(row.item);
    }
    if (group.length === 1 && solid.length === 1) {
      addCount(guaranteedMin, solid[0]!.item, solid[0]!.count);
      continue;
    }
    if (solid.length === group.length && solid.length > 0 && solid.every((row) => row.item === solid[0]!.item)) {
      addCount(guaranteedMin, solid[0]!.item, Math.min(...solid.map((row) => row.count)));
      continue;
    }
    for (const row of solid) {
      alternativeOnly.add(row.item);
    }
  }
  return { guaranteedMin, alternativeOnly, allSolidInputs };
};

const itemRoutes = (item: ItemDef): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  if (item.disassembly) {
    routes.push({ name: 'disassembly', intact: true, perUnit: maxWorkOutputs(item.disassembly) });
  }
  if (item.salvage) {
    routes.push({ name: 'salvage', intact: false, perUnit: fixedOutputs(item.salvage) });
  }
  return routes;
};

const furnitureRoutes = (furniture: FurnitureDef): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  if (furniture.takeApart?.yield) {
    routes.push({ name: 'takeApart', intact: true, perUnit: maxWorkOutputs(furniture.takeApart.yield) });
  }
  if (furniture.ruin?.debris) {
    routes.push({ name: 'ruin.debris', intact: false, perUnit: fixedOutputs(furniture.ruin.debris) });
  }
  return routes;
};

const boardingRoutes = (boarding: BoardingDef): RecoveryRoute[] =>
  boarding.takeApart ? [{ name: 'takeApart', intact: true, perUnit: maxWorkOutputs(boarding.takeApart) }] : [];

const resolveTarget = (
  registry: Registry,
  recipe: RecipeDef,
  repairedItems: ReadonlySet<string>,
): { targetId: string; degradable: boolean; routes: RecoveryRoute[] } | undefined => {
  const { result } = recipe;
  if ('item' in result) {
    const item = registry.items.get(result.item);
    return item
      ? { targetId: item.id, degradable: isDegradableItem(item, repairedItems), routes: itemRoutes(item) }
      : undefined;
  }
  if ('entity' in result) {
    const furniture = registry.furniture.get(result.entity);
    return furniture ? { targetId: furniture.id, degradable: true, routes: furnitureRoutes(furniture) } : undefined;
  }
  if ('boarding' in result) {
    const boarding = registry.boardings.get(result.boarding);
    return boarding ? { targetId: boarding.id, degradable: true, routes: boardingRoutes(boarding) } : undefined;
  }
  return undefined;
};

interface AnalyzedInputs {
  readonly guaranteedMin: ReadonlyMap<string, number>;
  readonly alternativeOnly: ReadonlySet<string>;
  readonly allSolidInputs: ReadonlySet<string>;
}

const alternativeSubstitutionIssues = (
  recipe: RecipeDef,
  targetId: string,
  batchOutputs: ReadonlyMap<string, number>,
  inputs: AnalyzedInputs,
): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const [yieldItem, batchCount] of batchOutputs) {
    if (inputs.alternativeOnly.has(yieldItem) && batchCount > (inputs.guaranteedMin.get(yieldItem) ?? 0)) {
      issues.push({
        section: 'recipes',
        id: recipe.id,
        path: '.components',
        message: `intact recovery of "${targetId}" returns "${yieldItem}" from an alternative component slot of "${recipe.id}", allowing alternative substitution`,
      });
    }
  }
  return issues;
};

const replenishableResetIssues = (
  registry: Registry,
  recipe: RecipeDef,
  route: { targetId: string; name: string; batchOutputs: ReadonlyMap<string, number> },
  allSolidInputs: ReadonlySet<string>,
): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const [yieldItem, batchCount] of route.batchOutputs) {
    if (batchCount <= 0 || !allSolidInputs.has(yieldItem)) {
      continue;
    }
    const def = registry.items.get(yieldItem);
    if (def && isReplenishableItem(def)) {
      issues.push({
        section: 'recipes',
        id: recipe.id,
        path: '.result',
        message: `recovering "${route.targetId}" via ${route.name} returns replenishable item "${yieldItem}" consumed by "${recipe.id}", resetting its charge, fuel, burn time or fill`,
      });
    }
  }
  return issues;
};

const checkRecipeRoute = (
  registry: Registry,
  recipe: RecipeDef,
  target: { targetId: string; degradable: boolean },
  route: RecoveryRoute,
): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  const batchOutputs = scaleOutputs(route.perUnit, recipe.result.count);
  const inputs = analyzeRecipeInputs(recipe);
  if (target.degradable && coversAnySolidChoice(recipe, batchOutputs)) {
    issues.push({
      section: 'recipes',
      id: recipe.id,
      path: '.result',
      message: `crafting "${recipe.id}" and recovering "${target.targetId}" via ${route.name} returns all solid inputs at max recovery, allowing a lossless wear or charge reset`,
    });
  }
  if (route.intact) {
    issues.push(...alternativeSubstitutionIssues(recipe, target.targetId, batchOutputs, inputs));
  }
  issues.push(
    ...replenishableResetIssues(
      registry,
      recipe,
      { targetId: target.targetId, name: route.name, batchOutputs },
      inputs.allSolidInputs,
    ),
  );
  return issues;
};

const checkExclusiveRoutes = (registry: Registry): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const item of registry.items.values()) {
    if (!(item.disassembly && item.salvage)) {
      continue;
    }
    const intact = maxWorkOutputs(item.disassembly);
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
    const intact = maxWorkOutputs(furniture.takeApart.yield);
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
  const repairedItems = new Set<string>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair' && 'item' in recipe.result && !recipe.repair?.entity && !recipe.repair?.block) {
      repairedItems.add(recipe.result.item);
    }
  }
  const issues: ReversibleFamilyIssue[] = [...checkExclusiveRoutes(registry)];
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair') {
      continue;
    }
    const target = resolveTarget(registry, recipe, repairedItems);
    if (!target || target.routes.length === 0) {
      continue;
    }
    for (const route of target.routes) {
      issues.push(...checkRecipeRoute(registry, recipe, target, route));
    }
  }
  return issues;
};
