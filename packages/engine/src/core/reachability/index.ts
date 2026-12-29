// Public facade for static capability validation (ADR 0017).
// Exports Contracts A, B, C, and D with explicit diagnostic mode, separate diagnosedRecipeIds,
// source ablation, and nested RegistryReadMemo compatibility.

import { compareCodeUnits } from '../codeUnitOrder.ts';
import { batteryCapacityMicrojoules } from '../consumable.ts';
import type { Registry } from '../content.ts';
import { defaultFittedEntries } from '../items.ts';
import { isMachine } from '../machineWork.ts';
import type { StartDef } from '../schema/starts.ts';
import { startSkills } from '../startState.ts';
import { addItemToBounds, createWorldBounds, isAblated, mergeWorldBounds, type WorldBounds } from './bounds.ts';
import { collectCraftedOutputs, computeClosure } from './closure.ts';
import type { CapabilityDiagnostic, ReachabilityScope } from './contract.ts';
import { diagnoseRecipes, type RecipeDiagnostic } from './diagnostics.ts';
import { addStartKitBounds } from './lootBounds.ts';
import {
  attainableBlockIds,
  buildWorldClosureInput,
  foldCityStartPlacementBounds,
  foldSiteBounds,
  resolveStartBlockAtCell,
} from './siteFold.ts';
import { attachSourceSinkLintInput } from './sourceSinks.ts';

export type {
  CapabilityDiagnostic,
  FloorRequirement,
  GuaranteePolicy,
  Milestone,
  ReachabilityScope,
} from './contract.ts';
export type { RecipeDiagnostic } from './diagnostics.ts';
export type { PolicyCheckOptions, PolicyCheckResult } from './holdout.ts';
export type { SourceSinkLintInput, SourceSinkLintOptions } from './sourceSinks.ts';

export interface ReachabilityResult {
  readonly found: ReadonlySet<string>;
  readonly placed: ReadonlySet<string>;
  readonly rolled: ReadonlySet<string>;
  readonly components: ReadonlySet<string>;
  readonly toolReachable: ReadonlySet<string>;
  readonly presentItems: ReadonlySet<string>;
  readonly usableItems: ReadonlySet<string>;
  readonly placedTypes: ReadonlySet<string>;
  readonly workstations: ReadonlySet<string>;
  readonly drawableLiquids: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly craftableItems: ReadonlySet<string>;
  readonly executableRecipes: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly runnableVehicles: ReadonlySet<string>;
  readonly achievableSkillLevels: ReadonlyMap<string, number>;
  readonly defined: number;
  readonly unreachable: readonly string[];
  readonly issues: readonly RecipeDiagnostic[];
  readonly internalErrors: readonly CapabilityDiagnostic[];
}

const defaultPlayableSiteIds = (registry: Registry): string[] => {
  const sites = new Set<string>();
  for (const layout of registry.layouts.values()) {
    if (!layout.demo) {
      sites.add(layout.id);
    }
  }
  for (const id of registry.scenarios.keys()) {
    sites.add(id);
  }
  return [...sites].sort(compareCodeUnits);
};

const addSeedSingleItem = (
  registry: Registry,
  bounds: WorldBounds,
  itemId: string,
  withoutSources?: ReadonlySet<string>,
): void => {
  if (isAblated(withoutSources, 'item', itemId)) {
    return;
  }
  const def = registry.items.get(itemId);
  if (!def) {
    return;
  }
  const init = def.vessel?.initialContents;
  const filledLiquid =
    init?.kind === 'filled' && init.volumeMicrolitres > 0
      ? { liquid: init.liquid, minVolume: init.volumeMicrolitres, maxVolume: init.volumeMicrolitres }
      : undefined;
  addItemToBounds(bounds, {
    type: itemId,
    count: 1,
    minCondition: 1,
    maxCondition: 1,
    mayBeEmpty: !filledLiquid,
    filledLiquid,
    maxCharge: batteryCapacityMicrojoules(registry, itemId) ?? def.igniter?.capacity ?? def.consumable?.capacity,
    origin: 'scope:itemIds',
  });
  for (const fitted of defaultFittedEntries(registry, def)) {
    if (isAblated(withoutSources, 'item', fitted.item)) {
      continue;
    }
    const childDef = registry.items.get(fitted.item);
    addItemToBounds(bounds, {
      type: fitted.item,
      count: 1,
      minCondition: 1,
      maxCondition: 1,
      maxCharge:
        batteryCapacityMicrojoules(registry, fitted.item) ??
        childDef?.igniter?.capacity ??
        childDef?.consumable?.capacity,
      origin: 'scope:itemIds:fitted',
    });
  }
};

const addSeedItemIds = (
  registry: Registry,
  bounds: WorldBounds,
  itemIds: ReadonlySet<string> | undefined,
  withoutSources?: ReadonlySet<string>,
): void => {
  for (const itemId of itemIds ?? []) {
    addSeedSingleItem(registry, bounds, itemId, withoutSources);
  }
};

const resolveDiagnosedRecipeIds = (registry: Registry, scope: ReachabilityScope): string[] => {
  if (scope.diagnosedRecipeIds) {
    return [...scope.diagnosedRecipeIds].sort(compareCodeUnits);
  }
  if (scope.recipeIds) {
    return [...scope.recipeIds].sort(compareCodeUnits);
  }
  return [...registry.recipes.keys()].sort(compareCodeUnits);
};

const classifyFoundItems = (expandedBounds: WorldBounds) => {
  const found = new Set<string>(expandedBounds.items.keys());
  const placed = new Set<string>();
  const rolled = new Set<string>();
  for (const [itemId, entry] of expandedBounds.items) {
    for (const origin of entry.origins) {
      (origin.endsWith(':rolled') ? rolled : placed).add(itemId);
    }
  }
  return { found, placed, rolled };
};

const collectReachableWorkstations = (
  registry: Registry,
  placedTypes: ReadonlySet<string>,
  operationalMachines: ReadonlySet<string>,
): Set<string> => {
  const workstations = new Set<string>();
  for (const furnId of placedTypes) {
    const def = registry.furniture.get(furnId);
    if (def?.workstation && (!isMachine(def) || operationalMachines.has(furnId))) {
      workstations.add(def.workstation.id);
    }
  }
  return workstations;
};

const foldScopeBounds = (
  registry: Registry,
  starts: readonly StartDef[],
  scope: ReachabilityScope,
): { readonly bounds: WorldBounds; readonly defaultOutfitMixes: Set<string> } => {
  const siteIds = scope.siteIds ? [...scope.siteIds] : defaultPlayableSiteIds(registry);
  const bounds = createWorldBounds();
  const defaultOutfitMixes = new Set<string>();
  const siteBlocksById = new Map<string, string[]>();
  for (const siteId of siteIds) {
    const folded = foldSiteBounds(registry, siteId, {
      withoutSources: scope.withoutSources,
      memo: scope.memo,
    });
    mergeWorldBounds(bounds, folded.bounds, 'add');
    for (const mix of folded.defaultOutfitMixes) {
      defaultOutfitMixes.add(mix);
    }
    const siteBlockSet = new Set(attainableBlockIds(folded.bounds));
    const startPlacements = starts
      .filter((s) => s.site === siteId && s.placement !== undefined)
      .map((s) => s.placement!);
    if (startPlacements.length > 0) {
      const placementUnion = createWorldBounds();
      for (const placement of startPlacements) {
        mergeWorldBounds(
          placementUnion,
          foldCityStartPlacementBounds(registry, siteId, placement, {
            withoutSources: scope.withoutSources,
            memo: scope.memo,
          }),
          'max',
        );
      }
      mergeWorldBounds(bounds, placementUnion, 'add');
      for (const id of attainableBlockIds(placementUnion)) {
        siteBlockSet.add(id);
      }
    }
    siteBlocksById.set(siteId, [...siteBlockSet]);
  }
  const allFallbackBlocks = attainableBlockIds(bounds);
  for (const start of starts) {
    addStartKitBounds(
      { registry, withoutSources: scope.withoutSources },
      bounds,
      start,
      resolveStartBlockAtCell(registry, start, scope.memo, siteBlocksById.get(start.site) ?? allFallbackBlocks),
    );
  }
  addSeedItemIds(registry, bounds, scope.itemIds, scope.withoutSources);
  return { bounds, defaultOutfitMixes };
};

const runReachabilityCore = (
  registry: Registry,
  starts: readonly StartDef[],
  scope: ReachabilityScope,
): ReachabilityResult => {
  const { bounds, defaultOutfitMixes } = foldScopeBounds(registry, starts, scope);
  const allowBooks = scope.allowBooks !== false;
  let expandedBounds = bounds;
  const closureInput = buildWorldClosureInput({
    registry,
    bounds,
    defaultOutfitMixes,
    recipeIds: scope.recipeIds,
    withoutSources: scope.withoutSources,
    allowBooks,
    startingSkills: scope.startingSkills,
    startingKnownRecipes: scope.startingKnownRecipes,
    startAttributes: scope.startAttributes,
    limits: scope.limits,
    memo: scope.memo,
    expandedBounds: (expanded) => {
      expandedBounds = expanded;
    },
  });
  const closure = computeClosure(closureInput);
  const diagnosedIds = resolveDiagnosedRecipeIds(registry, scope);
  const rawIssues = closure.getInternalError()
    ? []
    : diagnoseRecipes({
        registry,
        mode: scope.mode,
        closureInput,
        closure,
        diagnosedRecipeIds: diagnosedIds,
        allowBooks,
      });
  const lateInternal = closure.getInternalError();
  const issues = lateInternal ? [] : rawIssues;
  const internalErrors: CapabilityDiagnostic[] = lateInternal
    ? [
        {
          contract: 'internal',
          code: 'reachability-internal',
          path: lateInternal.goalId,
          message: `validator could not decide: internal error on goal "${lateInternal.goalId}" (${lateInternal.reason})`,
        },
      ]
    : [];

  const {
    items: craftableItems,
    blocks: craftableBlocks,
    entities: craftableEntities,
  } = collectCraftedOutputs(registry, closure);
  const { found, placed, rolled } = classifyFoundItems(expandedBounds);
  const workstations = collectReachableWorkstations(registry, closure.placedTypes, closure.operationalMachines);
  const eligible = [...registry.itemEconomy.values()].filter((row) => !row.notLoot).map((row) => row.id);
  const unreachable = eligible.filter((id) => !closure.presentItems.has(id)).sort(compareCodeUnits);

  const result: ReachabilityResult = {
    found,
    placed,
    rolled,
    components: closure.presentItems,
    toolReachable: closure.presentItems,
    presentItems: closure.presentItems,
    usableItems: closure.usableItems,
    placedTypes: closure.placedTypes,
    workstations,
    drawableLiquids: closure.drawableLiquids,
    craftableEntities,
    craftableBlocks,
    craftableItems,
    executableRecipes: closure.admittedRecipes,
    operationalMachines: closure.operationalMachines,
    runnableVehicles: closure.runnableVehicles,
    achievableSkillLevels: closure.achievableSkillLevels,
    defined: eligible.length,
    unreachable,
    issues,
    internalErrors,
  };
  attachSourceSinkLintInput(result, { bounds, closure, withoutSources: scope.withoutSources });
  return result;
};

export const checkReachability = (registry: Registry, scope: ReachabilityScope): ReachabilityResult => {
  const start = scope.startId ? registry.starts.get(scope.startId) : undefined;
  return runReachabilityCore(registry, start ? [start] : [], scope);
};

export const checkStartReachability = (
  registry: Registry,
  start: StartDef,
  scope: ReachabilityScope,
): ReachabilityResult => {
  const skills = scope.startingSkills ?? startSkills(registry.skills, start);
  const known = scope.startingKnownRecipes ?? new Set(start.recipes);
  const siteIds = scope.siteIds ?? [start.site];
  return runReachabilityCore(registry, [start], {
    ...scope,
    siteIds,
    startingSkills: skills,
    startingKnownRecipes: known,
    startAttributes: scope.startAttributes ?? start.attributes,
  });
};

export const checkCatalogueReachability = (
  registry: Registry,
  starts: readonly StartDef[],
  scope: ReachabilityScope,
): ReachabilityResult => {
  const known = new Set<string>(scope.startingKnownRecipes ?? []);
  const skills: Record<string, number> = { ...(scope.startingSkills ?? {}) };
  const siteSet = new Set<string>(scope.siteIds ?? []);
  for (const start of starts) {
    if (!scope.siteIds) {
      siteSet.add(start.site);
    }
    for (const rId of start.recipes) {
      known.add(rId);
    }
    for (const [skillId, level] of Object.entries(startSkills(registry.skills, start))) {
      skills[skillId] = Math.max(skills[skillId] ?? 0, level);
    }
  }
  return runReachabilityCore(registry, starts, {
    ...scope,
    siteIds: [...siteSet].sort(compareCodeUnits),
    startingSkills: skills,
    startingKnownRecipes: known,
  });
};
