// Generic guaranteed structural floor and zero-book progression checks driven by GuaranteePolicy.
// Holds no product-specific item, furniture, or recipe IDs; callers supply GuaranteePolicy.

import { claimed } from '../capabilities.ts';
import { compareCodeUnits } from '../codeUnitOrder.ts';
import type { RecipeDef, Registry } from '../content.ts';
import { ONE_RAT } from '../exactLinear.ts';
import { isMachine } from '../machineWork.ts';
import type { RegistryReadMemo } from '../registryReads.ts';
import type { ComposedSiteDef } from '../schema/scenarios.ts';
import type { StartDef } from '../schema/starts.ts';
import { startSkills } from '../startState.ts';
import type { WorldBounds } from './bounds.ts';
import { type ClosureResult, collectCraftedOutputs, computeClosure } from './closure.ts';
import {
  type BalanceDemand,
  type BalanceLimits,
  type CapabilityDiagnostic,
  type FloorRequirement,
  type GuaranteePolicy,
  itemStock,
  type Milestone,
  placedStock,
  ZERO_STRICT,
} from './contract.ts';
import { diagnoseRecipes } from './diagnostics.ts';
import { extractGuaranteedSiteBounds } from './guaranteedSources.ts';
import { buildWorldClosureInput, foldSitesAndStartBounds } from './siteFold.ts';

export interface PolicyCheckOptions {
  readonly policy: GuaranteePolicy;
  readonly recipeIds?: ReadonlySet<string> | undefined;
  readonly poweredMachineIds?: readonly string[] | undefined;
  readonly memo?: RegistryReadMemo | undefined;
  readonly limits?: BalanceLimits | undefined;
}

export interface PolicyCheckResult {
  readonly issues: readonly CapabilityDiagnostic[];
  readonly closure: ClosureResult;
  readonly bounds: WorldBounds;
}

const matchesStationAblation = (
  ws: { readonly id: string; readonly qualities: Readonly<Record<string, number>> },
  stationId: string | undefined,
  requiredQuality: string | undefined,
): boolean =>
  (stationId !== undefined && ws.id === stationId) ||
  (requiredQuality !== undefined && (ws.qualities[requiredQuality] ?? 0) > 0);

/** Computes the source-ablation set removing every pre-existing target station and every source of its required quality. */
const buildStationAblationSet = (
  registry: Registry,
  stationId: string | undefined,
  requiredQuality: string | undefined,
  extra?: readonly string[],
): Set<string> => {
  const out = new Set<string>(extra ?? []);
  for (const def of registry.furniture.values()) {
    if (def.workstation && matchesStationAblation(def.workstation, stationId, requiredQuality)) {
      out.add(`furniture:${def.id}`);
    }
  }
  if (!requiredQuality) {
    return out;
  }
  for (const item of registry.items.values()) {
    if ((item.tool?.qualities[requiredQuality] ?? 0) > 0) {
      out.add(`item:${item.id}`);
    }
  }
  return out;
};

const opProducesQualifyingStation = (params: {
  readonly registry: Registry;
  readonly closure: ClosureResult;
  readonly recipeId: string;
  readonly stationId: string;
  readonly requiredQuality?: string | undefined;
}): boolean => {
  const { registry, closure, recipeId, stationId, requiredQuality } = params;
  const recipe = registry.recipes.get(recipeId);
  if (!(recipe && 'entity' in recipe.result)) {
    return false;
  }
  const furnId = recipe.result.entity;
  const def = registry.furniture.get(furnId);
  const ws = def?.workstation;
  if (!def || ws?.id !== stationId) {
    return false;
  }
  if (requiredQuality && (ws.qualities[requiredQuality] ?? 0) < 1) {
    return false;
  }
  return !isMachine(def) || closure.operationalMachines.has(furnId);
};

const hasQualifyingCraftedStation = (params: {
  readonly registry: Registry;
  readonly closure: ClosureResult;
  readonly stationId: string;
  readonly requiredQuality?: string | undefined;
  readonly retainedDemands?: readonly BalanceDemand[] | undefined;
}): boolean => {
  const { registry, closure, stationId, requiredQuality, retainedDemands = [] } = params;
  for (const op of closure.admittedOps.values()) {
    if (
      op.kind !== 'craft' ||
      !op.recipeId ||
      !opProducesQualifyingStation({ registry, closure, recipeId: op.recipeId, stationId, requiredQuality })
    ) {
      continue;
    }
    const groups = op.consumes.map((g) => ({
      alternatives: g.alternatives.map((a) => ({ stock: a.stock, amount: a.amount, requireEmpty: a.requireEmpty })),
    }));
    const bookCandidates: (string | undefined)[] = [undefined, ...(op.bookRoutes ?? [])];
    const ok = bookCandidates.some(
      (book) =>
        closure.queryGoal({
          directDemands: [...retainedDemands],
          groups,
          requiredLevels: op.requiredSkills ?? {},
          book,
        }).kind === 'feasible',
    );
    if (ok) {
      return true;
    }
  }
  return false;
};

const checkFloorUsableItem = (
  registry: Registry,
  req: FloorRequirement,
  baseClosure: ClosureResult,
): CapabilityDiagnostic[] => {
  const itemId = req.item!;
  const ok =
    baseClosure.usableItems.has(itemId) &&
    (!req.quality || (registry.items.get(itemId)?.tool?.qualities[req.quality] ?? 0) >= (req.level ?? 1));
  if (ok) {
    return [];
  }
  const qualNote = req.quality ? ` (${req.quality}>=${req.level ?? 1})` : '';
  return [
    {
      contract: 'C',
      code: req.id,
      path: '.asks',
      message: `guaranteed structural floor lacks a usable "${itemId}"${qualNote} without random loot`,
    },
  ];
};

const checkFloorQuality = (
  registry: Registry,
  req: FloorRequirement,
  baseClosure: ClosureResult,
): CapabilityDiagnostic[] => {
  const quality = req.quality!;
  const level = req.level ?? 1;
  const ok = [...baseClosure.usableItems].some(
    (id) => (registry.items.get(id)?.tool?.qualities[quality] ?? 0) >= level,
  );
  if (ok) {
    return [];
  }
  return [
    {
      contract: 'C',
      code: req.id,
      path: '.asks',
      message: `guaranteed structural floor lacks a usable handheld "${quality}>=${level}" tool without random loot`,
    },
  ];
};

const checkFloorPlankYield = (
  req: FloorRequirement,
  baseBounds: WorldBounds,
  baseClosure: ClosureResult,
): CapabilityDiagnostic[] => {
  const yieldItem = req.yieldItem!;
  const ok = [...baseBounds.placed.entries()].some(([furnId, entry]) => {
    if (entry.nonEssentialCount === 0 || entry.removableCount === 0) {
      return false;
    }
    const op = baseClosure.admittedOps.get(`pieceTakeApart:${furnId}`);
    return Boolean(op?.mints.some((m) => m.stock.dim === 'item' && m.stock.type === yieldItem && m.amount.num > 0n));
  });
  if (ok) {
    return [];
  }
  return [
    {
      contract: 'C',
      code: req.id,
      path: '.asks',
      message: `guaranteed structural floor has no eligible non-essential furniture take-apart yielding positive "${yieldItem}" without random loot`,
    },
  ];
};

const checkFloorCraftedWithRetained = (params: {
  readonly registry: Registry;
  readonly scenario: ComposedSiteDef;
  readonly start: StartDef;
  readonly req: FloorRequirement;
  readonly startingSkills: Readonly<Record<string, number>>;
  readonly startingKnown: ReadonlySet<string>;
  readonly options: PolicyCheckOptions;
}): CapabilityDiagnostic[] => {
  const { registry, scenario, start, req, startingSkills, startingKnown, options } = params;
  // Ablate existing target stations and all sources of the required station quality BEFORE aggregation.
  const benchWithout = buildStationAblationSet(registry, req.stationId, req.requiredStationQuality, req.ablateSources);
  const retainedPolicy: BalanceDemand[] = req.retainedItem
    ? [{ stock: itemStock(req.retainedItem, ZERO_STRICT), amount: ONE_RAT }]
    : [];
  const benchBounds = extractGuaranteedSiteBounds({
    registry,
    scenario,
    start,
    withoutSources: benchWithout,
    memo: options.memo,
  });
  const benchClosure = computeClosure(
    buildWorldClosureInput({
      registry,
      bounds: benchBounds,
      recipeIds: options.recipeIds,
      withoutSources: benchWithout,
      allowBooks: true,
      startingSkills,
      startingKnownRecipes: startingKnown,
      startAttributes: start.attributes,
      retainedPolicy,
      destructibleMode: 'nonEssentialRemovable',
      limits: options.limits,
      memo: options.memo,
    }),
  );
  if (benchClosure.internalError) {
    return [
      {
        contract: 'internal',
        code: 'reachability-internal',
        path: '.asks',
        message: `validator internal error during floor station check "${req.id}": ${benchClosure.internalError.reason}`,
      },
    ];
  }
  const ok =
    req.stationId !== undefined &&
    hasQualifyingCraftedStation({
      registry,
      closure: benchClosure,
      stationId: req.stationId,
      requiredQuality: req.requiredStationQuality,
    });
  if (ok) {
    return [];
  }
  const retainNote = req.retainedItem ? ` while retaining usable "${req.retainedItem}"` : '';
  return [
    {
      contract: 'C',
      code: req.id,
      path: '.asks',
      message: `guaranteed structural floor cannot independently craft "${req.stationId}"${retainNote} without pre-existing sources or random loot`,
    },
  ];
};

const evaluateFloorRequirement = (params: {
  readonly registry: Registry;
  readonly scenario: ComposedSiteDef;
  readonly start: StartDef;
  readonly req: FloorRequirement;
  readonly baseBounds: WorldBounds;
  readonly baseClosure: ClosureResult;
  readonly startingSkills: Readonly<Record<string, number>>;
  readonly startingKnown: ReadonlySet<string>;
  readonly options: PolicyCheckOptions;
}): CapabilityDiagnostic[] => {
  const { registry, req, baseBounds, baseClosure } = params;
  if (req.kind === 'usableItem') {
    return checkFloorUsableItem(registry, req, baseClosure);
  }
  if (req.kind === 'quality') {
    return checkFloorQuality(registry, req, baseClosure);
  }
  if (req.kind === 'plankYield') {
    return checkFloorPlankYield(req, baseBounds, baseClosure);
  }
  return checkFloorCraftedWithRetained(params);
};

export const checkHoldoutStructuralFloor = (
  registry: Registry,
  scenario: ComposedSiteDef,
  start: StartDef,
  options: PolicyCheckOptions,
): PolicyCheckResult => {
  const { policy } = options;
  const bounds = extractGuaranteedSiteBounds({ registry, scenario, start, memo: options.memo });
  const startingSkills = startSkills(registry.skills, start);
  const startingKnown = new Set(start.recipes);
  const closure = computeClosure(
    buildWorldClosureInput({
      registry,
      bounds,
      recipeIds: options.recipeIds,
      allowBooks: true,
      startingSkills,
      startingKnownRecipes: startingKnown,
      startAttributes: start.attributes,
      destructibleMode: 'nonEssentialRemovable',
      limits: options.limits,
      memo: options.memo,
    }),
  );
  const issues: CapabilityDiagnostic[] = [];
  if (closure.internalError) {
    issues.push({
      contract: 'internal',
      code: 'reachability-internal',
      path: '.asks',
      message: `validator internal error on goal "${closure.internalError.goalId}": ${closure.internalError.reason}`,
    });
    return { issues, closure, bounds };
  }
  for (const req of policy.floor) {
    issues.push(
      ...evaluateFloorRequirement({
        registry,
        scenario,
        start,
        req,
        baseBounds: bounds,
        baseClosure: closure,
        startingSkills,
        startingKnown,
        options,
      }),
    );
  }
  return { issues, closure, bounds };
};

const collectCoreStageIssues = (
  recipes: readonly RecipeDef[],
  stages: readonly number[],
): { readonly coreIds: string[]; readonly issues: CapabilityDiagnostic[] } => {
  const issues: CapabilityDiagnostic[] = [];
  const byStage = new Map<number, RecipeDef[]>(stages.map((s) => [s, []]));
  for (const recipe of recipes) {
    if (recipe.coreStage === undefined) {
      continue;
    }
    const bucket = byStage.get(recipe.coreStage);
    if (bucket) {
      bucket.push(recipe);
    }
    if (!recipe.skillUnlock) {
      issues.push({
        contract: 'C',
        code: 'zero-book-core-missing-unlock',
        path: `recipes:${recipe.id}.skillUnlock`,
        message: `coreStage ${recipe.coreStage} recipe "${recipe.id}" must declare an explicit skillUnlock for zero-book progression`,
      });
    }
  }
  for (const [stage, list] of byStage) {
    if (list.length === 0) {
      issues.push({
        contract: 'C',
        code: 'zero-book-empty-stage',
        path: '.recipes',
        message: `zero-book progression has no coreStage ${stage} recipes`,
      });
    }
  }
  const coreIds = [...byStage.values()]
    .flat()
    .map((r) => r.id)
    .sort(compareCodeUnits);
  return { coreIds, issues };
};

const checkFurniturePowerParts = (
  registry: Registry,
  furnId: string,
  craftedItems: ReadonlySet<string>,
  milestoneId: string,
): CapabilityDiagnostic[] => {
  const def = registry.furniture.get(furnId);
  const reqs = def?.power?.requires;
  if (!(def && reqs?.length)) {
    return [];
  }
  const bp = def.takeApart?.parts ? registry.partBlueprints.get(def.takeApart.parts) : undefined;
  const failureSlots = new Set(bp?.failure?.among ?? []);
  const issues: CapabilityDiagnostic[] = [];
  for (const req of reqs) {
    if (!(req.critical || failureSlots.has(req.slot)) || req.parts.some((part) => craftedItems.has(part))) {
      continue;
    }
    issues.push({
      contract: 'C',
      code: milestoneId,
      path: `furniture:${furnId}.power.requires`,
      message: `zero-book witness: required power-plant slot "${req.slot}" on "${furnId}" has no zero-book craftable replacement part`,
    });
  }
  return issues;
};

const checkPowerPartsMilestone = (
  registry: Registry,
  bounds: WorldBounds,
  craftedItems: ReadonlySet<string>,
  milestoneId: string,
): CapabilityDiagnostic[] => {
  const issues: CapabilityDiagnostic[] = [];
  for (const furnId of [...bounds.placed.keys()].sort(compareCodeUnits)) {
    issues.push(...checkFurniturePowerParts(registry, furnId, craftedItems, milestoneId));
  }
  return issues;
};

const machineHasOwnRunnableRecipe = (params: {
  readonly registry: Registry;
  readonly closure: ClosureResult;
  readonly bounds: WorldBounds;
  readonly furnId: string;
  readonly stationId: string;
}): boolean => {
  const { registry, closure, bounds, furnId, stationId } = params;
  if (!closure.operationalMachines.has(furnId)) {
    return false;
  }
  const alreadyPlaced = (bounds.placed.get(furnId)?.count ?? 0) !== 0;
  for (const op of closure.admittedOps.values()) {
    if (!op.recipeId || op.kind === 'sharpen') {
      continue;
    }
    const recipe = registry.recipes.get(op.recipeId);
    if (recipe?.workstation !== stationId) {
      continue;
    }
    if (alreadyPlaced) {
      return true;
    }
    // Machine itself must be craftable alongside the recipe's inputs.
    const groups = op.consumes.map((g) => ({
      alternatives: g.alternatives.map((a) => ({ stock: a.stock, amount: a.amount, requireEmpty: a.requireEmpty })),
    }));
    const res = closure.queryGoal({
      directDemands: [{ stock: placedStock(furnId), amount: ONE_RAT }],
      groups,
      requiredLevels: op.requiredSkills ?? {},
    });
    if (res.kind === 'feasible') {
      return true;
    }
  }
  return false;
};

const checkPoweredMachinesMilestone = (params: {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly closure: ClosureResult;
  readonly craftedEntities: ReadonlySet<string>;
  readonly poweredMachineIds?: readonly string[] | undefined;
}): CapabilityDiagnostic[] => {
  const { registry, bounds, closure, craftedEntities, poweredMachineIds } = params;
  const targetIds =
    poweredMachineIds ??
    [...registry.furniture.values()]
      .filter((def) => isMachine(def))
      .map((def) => def.id)
      .sort(compareCodeUnits);
  const issues: CapabilityDiagnostic[] = [];
  for (const furnId of targetIds) {
    const def = registry.furniture.get(furnId);
    if (!(def && isMachine(def))) {
      continue;
    }
    if (!craftedEntities.has(furnId)) {
      issues.push({
        contract: 'C',
        code: 'zero-book-witness-machine-craft',
        path: `furniture:${furnId}`,
        message: `zero-book witness: powered machine "${furnId}" is not craftable without books`,
      });
      continue;
    }
    if (!closure.operationalMachines.has(furnId)) {
      issues.push({
        contract: 'C',
        code: 'zero-book-witness-machine-power',
        path: `furniture:${furnId}.power`,
        message: `zero-book witness: powered machine "${furnId}" has no operational power supply without books`,
      });
    }
    if (!machineHasOwnRunnableRecipe({ registry, closure, bounds, furnId, stationId: def.workstation!.id })) {
      issues.push({
        contract: 'C',
        code: 'zero-book-witness-machine-recipe',
        path: `furniture:${furnId}.workstation`,
        message: `zero-book witness: powered machine "${furnId}" has no runnable zero-book recipe`,
      });
    }
  }
  return issues;
};

const checkIndependentStationMilestone = (params: {
  readonly registry: Registry;
  readonly start: StartDef;
  readonly milestone: Milestone;
  readonly options: PolicyCheckOptions;
}): CapabilityDiagnostic[] => {
  const { registry, start, milestone, options } = params;
  const stationId = milestone.stationId!;
  const benchWithout = buildStationAblationSet(registry, stationId, milestone.requiredStationQuality);
  const { bounds: benchBounds, defaultOutfitMixes } = foldSitesAndStartBounds({
    registry,
    siteIds: [start.site],
    start,
    withoutSources: benchWithout,
    memo: options.memo,
  });
  const benchClosure = computeClosure(
    buildWorldClosureInput({
      registry,
      bounds: benchBounds,
      defaultOutfitMixes,
      recipeIds: options.recipeIds,
      withoutSources: benchWithout,
      allowBooks: false,
      startingSkills: {},
      startingKnownRecipes: new Set(),
      startAttributes: start.attributes,
      limits: options.limits,
      memo: options.memo,
    }),
  );
  if (benchClosure.internalError) {
    return [
      {
        contract: 'internal',
        code: 'reachability-internal',
        path: `.${stationId}`,
        message: `validator internal error during zero-book station witness: ${benchClosure.internalError.reason}`,
      },
    ];
  }
  return hasQualifyingCraftedStation({
    registry,
    closure: benchClosure,
    stationId,
    requiredQuality: milestone.requiredStationQuality,
  })
    ? []
    : [
        {
          contract: 'C',
          code: milestone.id,
          path: `.${stationId}`,
          message: `zero-book witness: "${stationId}" is not independently craftable from skill 0 without books or pre-existing sources`,
        },
      ];
};

const checkCraftedOutputMilestone = (
  registry: Registry,
  milestone: Milestone,
  crafted: ReturnType<typeof collectCraftedOutputs>,
): CapabilityDiagnostic[] => {
  if (milestone.kind === 'craftedItem') {
    return !(milestone.item && registry.items.has(milestone.item)) || crafted.items.has(milestone.item)
      ? []
      : [
          {
            contract: 'C',
            code: milestone.id,
            path: '.recipes',
            message: `zero-book witness: "${milestone.item}" is not craftable from skill 0 without books`,
          },
        ];
  }
  if (milestone.kind === 'craftedBlock') {
    return !(milestone.block && registry.blockIds.has(milestone.block)) || crafted.blocks.has(milestone.block)
      ? []
      : [
          {
            contract: 'C',
            code: milestone.id,
            path: '.recipes',
            message: `zero-book witness: block "${milestone.block}" is not craftable from skill 0 without books`,
          },
        ];
  }
  const hasAny = [...registry.items.values()].some((def) => def.light !== undefined);
  const craftedAny = [...crafted.items].some((id) => registry.items.get(id)?.light !== undefined);
  return !hasAny || craftedAny
    ? []
    : [
        {
          contract: 'C',
          code: milestone.id,
          path: '.recipes',
          message: 'zero-book witness: craftable light source is not craftable from skill 0 without books',
        },
      ];
};

const evaluateZeroBookMilestone = (params: {
  readonly registry: Registry;
  readonly start: StartDef;
  readonly milestone: Milestone;
  readonly bounds: WorldBounds;
  readonly closure: ClosureResult;
  readonly crafted: ReturnType<typeof collectCraftedOutputs>;
  readonly options: PolicyCheckOptions;
}): CapabilityDiagnostic[] => {
  const { registry, start, milestone, bounds, closure, crafted, options } = params;
  switch (milestone.kind) {
    case 'craftedItem':
    case 'craftedBlock':
    case 'craftedWithCapability':
      return checkCraftedOutputMilestone(registry, milestone, crafted);
    case 'independentStation':
      return checkIndependentStationMilestone({ registry, start, milestone, options });
    case 'skillLevel': {
      const role = milestone.skill!;
      const targetLevel = milestone.level ?? 1;
      const provider = claimed(registry.skills, role);
      return !provider || (closure.achievableSkillLevels.get(provider.id) ?? 0) >= targetLevel
        ? []
        : [
            {
              contract: 'C',
              code: milestone.id,
              path: `.skills.${role}`,
              message: `zero-book witness: "${role}" skill cannot reach level ${targetLevel} from 0 without books`,
            },
          ];
    }
    case 'powerParts':
      return checkPowerPartsMilestone(registry, bounds, crafted.items, milestone.id);
    case 'poweredMachine':
      return checkPoweredMachinesMilestone({
        registry,
        bounds,
        closure,
        craftedEntities: crafted.entities,
        poweredMachineIds: options.poweredMachineIds,
      });
    default:
      return [];
  }
};

export const checkHoldoutZeroBook = (
  registry: Registry,
  start: StartDef,
  options: PolicyCheckOptions,
): PolicyCheckResult => {
  const { policy } = options;
  const { bounds, defaultOutfitMixes } = foldSitesAndStartBounds({
    registry,
    siteIds: [start.site],
    start,
    memo: options.memo,
  });
  // Deliberately zero starting skills, zero known recipes, allowBooks: false so `allSkills` can never leak in.
  const closureInput = buildWorldClosureInput({
    registry,
    bounds,
    defaultOutfitMixes,
    recipeIds: options.recipeIds,
    allowBooks: false,
    startingSkills: {},
    startingKnownRecipes: new Set(),
    startAttributes: start.attributes,
    limits: options.limits,
    memo: options.memo,
  });
  const closure = computeClosure(closureInput);
  const issues: CapabilityDiagnostic[] = [];
  if (closure.internalError) {
    issues.push({
      contract: 'internal',
      code: 'reachability-internal',
      path: '.recipes',
      message: `validator internal error on goal "${closure.internalError.goalId}": ${closure.internalError.reason}`,
    });
    return { issues, closure, bounds };
  }
  const scopedRecipes = options.recipeIds
    ? [...options.recipeIds].flatMap((id) => {
        const r = registry.recipes.get(id);
        return r ? [r] : [];
      })
    : [...registry.recipes.values()];
  const { coreIds, issues: coreStageIssues } = collectCoreStageIssues(scopedRecipes, policy.stages);
  issues.push(...coreStageIssues);
  for (const diag of diagnoseRecipes({
    registry,
    mode: 'any-alternative',
    closureInput,
    closure,
    diagnosedRecipeIds: coreIds,
    allowBooks: false,
  })) {
    issues.push({
      contract: 'C',
      code: diag.code === 'reachability-internal' ? 'reachability-internal' : 'zero-book-core-recipe',
      path: `recipes:${diag.recipe}${diag.path}`,
      message: `zero-book core recipe failure: ${diag.message}`,
    });
  }
  const crafted = collectCraftedOutputs(registry, closure);
  for (const milestone of policy.mandatoryMilestones) {
    issues.push(...evaluateZeroBookMilestone({ registry, start, milestone, bounds, closure, crafted, options }));
  }
  return { issues, closure, bounds };
};
