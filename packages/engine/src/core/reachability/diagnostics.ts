// Contract A (any-alternative) and Contract B (all-alternatives) recipe diagnostics with verified stock wording.

import { claimed } from '../capabilities.ts';
import type { RecipeDef, Registry } from '../content.ts';
import { ONE_RAT } from '../exactLinear.ts';
import { isMachine } from '../machineWork.ts';
import { recipeSkillRequirements } from '../recipeSkills.ts';
import type { ClosureInput, ClosureResult } from './closure.ts';
import {
  type BalanceDemand,
  type BalanceGoal,
  fuelBurnOpId,
  itemStock,
  liquidStock,
  type Operation,
  type Stock,
  stockKey,
  ZERO_INCLUSIVE,
} from './contract.ts';
import { getBooksByRecipe } from './staticIndex.ts';

export interface RecipeDiagnostic {
  readonly recipe: string;
  readonly path: string;
  readonly message: string;
  readonly code: string;
}

export interface DiagnoseRecipesInput {
  readonly registry: Registry;
  readonly mode: 'any-alternative' | 'all-alternatives';
  readonly closureInput: ClosureInput;
  readonly closure: ClosureResult;
  readonly diagnosedRecipeIds: readonly string[];
  readonly allowBooks: boolean;
}

const stockLabel = (stock: Stock): string => {
  if (stock.dim === 'item') {
    return `item "${stock.type}"`;
  }
  if (stock.dim === 'liquid') {
    return `liquid "${stock.liquid}"`;
  }
  if (stock.dim === 'placed') {
    return `placed "${stock.type}"`;
  }
  return stockKey(stock);
};

const stockShortName = (stock: Stock): string => {
  if (stock.dim === 'item') {
    return stock.type;
  }
  if (stock.dim === 'liquid') {
    return stock.liquid;
  }
  return stockKey(stock);
};

const repairOpportunityTarget = (recipe: RecipeDef): string | undefined => {
  if (recipe.repair?.entity) {
    return `entity:${recipe.repair.entity}`;
  }
  if (recipe.repair?.block) {
    return `block:${recipe.repair.block}`;
  }
  if ('item' in recipe.result) {
    return recipe.result.item;
  }
  return undefined;
};

const formatScarceStock = (
  stock: Stock,
  closureInput: ClosureInput,
  mintedBy: ReadonlyMap<string, readonly Operation[]>,
): string => {
  if (stock.dim === 'emptyVessel') {
    return `vessel "${stock.type}" cannot be emptied`;
  }
  const key = stockKey(stock);
  const bound = closureInput.finiteStockBounds.get(key);
  const label = stockLabel(stock);
  if (bound && bound.num > 0n) {
    return `not enough ${label}`;
  }
  const producers = mintedBy.get(key) ?? [];
  if (producers.length === 0) {
    return `no source for ${label}`;
  }
  const inputs = [
    ...new Set(
      producers.flatMap((op) => op.consumes.flatMap((g) => g.alternatives.map((a) => stockShortName(a.stock)))),
    ),
  ].slice(0, 4);
  return `insufficient production chain for ${label}${inputs.length > 0 ? ` (inputs: ${inputs.join(', ')})` : ''}`;
};

const indexMintedStocks = (ops: readonly Operation[]): Map<string, Operation[]> => {
  const out = new Map<string, Operation[]>();
  for (const op of ops) {
    for (const m of op.mints) {
      if (m.amount.num <= 0n) {
        continue;
      }
      const key = stockKey(m.stock);
      const list = out.get(key) ?? [];
      list.push(op);
      out.set(key, list);
    }
  }
  return out;
};

const recipeHasUnlockRoute = (params: {
  readonly registry: Registry;
  readonly recipe: RecipeDef;
  readonly closure: ClosureResult;
  readonly startingKnown: ReadonlySet<string>;
  readonly booksByRecipe: ReadonlyMap<string, readonly string[]>;
  readonly allowBooks: boolean;
}): boolean => {
  const { registry, recipe, closure, startingKnown, booksByRecipe, allowBooks } = params;
  if (startingKnown.has(recipe.id)) {
    return true;
  }
  if (recipe.skillUnlock) {
    const provider = claimed(registry.skills, recipe.skillUnlock.skill);
    if (!provider || (closure.achievableSkillLevels.get(provider.id) ?? 0) >= recipe.skillUnlock.level) {
      return true;
    }
  }
  if (allowBooks) {
    const books = booksByRecipe.get(recipe.id) ?? [];
    if (books.some((b) => closure.presentItems.has(b))) {
      return true;
    }
  }
  return false;
};

const recipeSkillDiagnostics = (registry: Registry, recipe: RecipeDef, closure: ClosureResult): RecipeDiagnostic[] => {
  const out: RecipeDiagnostic[] = [];
  for (const [role, level] of Object.entries(recipe.skills)) {
    const provider = claimed(registry.skills, role);
    if (provider && (closure.achievableSkillLevels.get(provider.id) ?? 0) < level) {
      out.push({
        recipe: recipe.id,
        path: `.skills.${role}`,
        code: 'skill-unavailable',
        message: `no reachable practice source can raise "${role}" to level ${level}`,
      });
    }
  }
  return out;
};

const stationProvidesQuality = (
  registry: Registry,
  closure: ClosureResult,
  quality: string,
  level: number,
): boolean => {
  for (const placedId of closure.placedTypes) {
    const def = registry.furniture.get(placedId);
    if (def?.workstation && !isMachine(def) && (def.workstation.qualities[quality] ?? 0) >= level) {
      return true;
    }
  }
  return false;
};

const handheldProvidesQuality = (params: {
  readonly registry: Registry;
  readonly closure: ClosureResult;
  readonly quality: string;
  readonly level: number;
  readonly excludeItem?: string | undefined;
}): boolean => {
  const { registry, closure, quality, level, excludeItem } = params;
  for (const itemId of closure.usableItems) {
    if (itemId === excludeItem && !closure.mayHaveTwo(itemId)) {
      continue;
    }
    if ((registry.items.get(itemId)?.tool?.qualities[quality] ?? 0) >= level) {
      return true;
    }
  }
  return false;
};

const recipeQualityDiagnostics = (
  registry: Registry,
  recipe: RecipeDef,
  closureInput: ClosureInput,
  closure: ClosureResult,
): RecipeDiagnostic[] => {
  if (recipe.activation === 'sharpen' && recipe.workstation) {
    // Sharpening wheel qualities are checked on the single wheel piece under workstation diagnostics.
    return [];
  }
  const out: RecipeDiagnostic[] = [];
  const excludeBlade = recipe.activation === 'sharpen' && 'item' in recipe.result ? recipe.result.item : undefined;
  for (const [quality, level] of Object.entries(recipe.qualities)) {
    const viaStation = recipe.activation !== 'sharpen' && stationProvidesQuality(registry, closure, quality, level);
    const viaHandheld = handheldProvidesQuality({ registry, closure, quality, level, excludeItem: excludeBlade });
    if (!(viaStation || viaHandheld)) {
      out.push({
        recipe: recipe.id,
        path: `.qualities.${quality}`,
        code: 'quality-unavailable',
        message: `no reachable tool or workstation provides "${quality}" level ${level}`,
      });
    }
  }
  if (
    out.length === 0 &&
    recipe.activation !== 'sharpen' &&
    closureInput.powerHook?.toolFuelCovered &&
    !closureInput.powerHook.toolFuelCovered(recipe, closure.readView)
  ) {
    const firstQ = Object.keys(recipe.qualities)[0] ?? 'tool';
    out.push({
      recipe: recipe.id,
      path: `.qualities.${firstQ}`,
      code: 'quality-unavailable',
      message: `no reachable tool providing "${firstQ}" has sufficient compatible consumable charge for this craft`,
    });
  }
  return out;
};

const recipeProcessDiagnostics = (
  registry: Registry,
  recipe: RecipeDef,
  closure: ClosureResult,
): RecipeDiagnostic[] => {
  const { processor } = recipe;
  if (processor === undefined) {
    return [];
  }
  const issues: RecipeDiagnostic[] = [];
  if (!closure.placedTypes.has(processor)) {
    issues.push({
      recipe: recipe.id,
      path: '.processor',
      code: 'processor-unavailable',
      message: `processor "${processor}" is neither placed nor craftable in this world`,
    });
  }
  const lit = [...closure.presentItems].some((id) => {
    const igniter = registry.items.get(id)?.igniter;
    return igniter !== undefined && (closure.itemCharge.get(id) ?? 0) >= igniter.perIgnition;
  });
  if (!lit) {
    issues.push({
      recipe: recipe.id,
      path: '.processor',
      code: 'ignition-unavailable',
      message: 'nothing that can light the processor is obtainable in this world',
    });
  }
  return issues;
};

const recipeStationDiagnostics = (
  registry: Registry,
  recipe: RecipeDef,
  closure: ClosureResult,
): RecipeDiagnostic[] => {
  if (typeof recipe.workstation !== 'string') {
    return [];
  }
  const stationId = recipe.workstation;
  if (recipe.activation === 'sharpen') {
    const hasWheel = [...closure.placedTypes].some((id) => {
      const ws = registry.furniture.get(id)?.workstation;
      return (
        ws?.id === stationId && Object.entries(recipe.qualities).every(([q, lvl]) => (ws.qualities[q] ?? 0) >= lvl)
      );
    });
    return hasWheel
      ? []
      : [
          {
            recipe: recipe.id,
            path: '.workstation',
            code: 'station-unavailable',
            message: `no reachable sharpening wheel "${stationId}" supplies the required qualities`,
          },
        ];
  }
  let sawUnservedMachine = false;
  for (const id of closure.placedTypes) {
    const def = registry.furniture.get(id);
    if (def?.workstation?.id !== stationId) {
      continue;
    }
    if (!isMachine(def) || closure.operationalMachines.has(id)) {
      return [];
    }
    sawUnservedMachine = true;
  }
  return [
    {
      recipe: recipe.id,
      path: '.workstation',
      code: 'station-unavailable',
      message: sawUnservedMachine
        ? `powered workstation "${stationId}" has no operational power supply`
        : `workstation "${stationId}" is neither placed nor craftable in this world`,
    },
  ];
};

const recipeHeatDiagnostics = (registry: Registry, recipe: RecipeDef, closure: ClosureResult): RecipeDiagnostic[] => {
  const level = recipe.heat?.level;
  if (
    level === undefined ||
    [...registry.furniture.values()].some(
      ({ id, heatSource }) =>
        heatSource !== undefined && heatSource.level >= level && closure.admittedOps.has(fuelBurnOpId(id)),
    )
  ) {
    return [];
  }
  return [
    {
      recipe: recipe.id,
      path: '.heat',
      code: 'heat-unavailable',
      message: `no heat source of level ${level} can be placed, fuelled and lit in this world`,
    },
  ];
};

const repairTargetDiagnostics = (
  recipe: RecipeDef,
  closureInput: ClosureInput,
  closure: ClosureResult,
  mintedBy: ReadonlyMap<string, readonly Operation[]>,
): RecipeDiagnostic[] => {
  if (!recipe.repair) {
    return [];
  }
  let targetKey: string;
  let oppTarget: string;
  let reachable: boolean;
  if (recipe.repair.entity) {
    targetKey = `entity:${recipe.repair.entity}`;
    oppTarget = targetKey;
    reachable = closure.placedTypes.has(recipe.repair.entity);
  } else if (recipe.repair.block) {
    targetKey = `block:${recipe.repair.block}`;
    oppTarget = targetKey;
    reachable = closure.placedTypes.has(targetKey);
  } else if ('item' in recipe.result) {
    targetKey = recipe.result.item;
    oppTarget = targetKey;
    reachable = closure.presentItems.has(targetKey);
  } else {
    return [];
  }
  if (!reachable) {
    return [
      {
        recipe: recipe.id,
        path: '.repair',
        code: 'repair-target-missing',
        message: `repair recipe "${recipe.id}" has no reachable repair target in this world`,
      },
    ];
  }
  const oppStock = { dim: 'repairOpportunity' as const, target: oppTarget, recipe: recipe.id };
  const oppKey = stockKey(oppStock);
  const initBound = closureInput.finiteStockBounds.get(oppKey);
  const hasDamage =
    (closure.damageableBy.get(targetKey)?.size ?? 0) > 0 ||
    (initBound === undefined && !closureInput.finiteStocks.has(oppKey)) ||
    (initBound !== undefined && initBound.num > 0n) ||
    (mintedBy.get(oppKey) ?? []).some((op) => closure.admittedOps.has(op.id));
  if (!hasDamage) {
    return [
      {
        recipe: recipe.id,
        path: '.repair',
        code: 'repair-no-damage-path',
        message: `repair recipe "${recipe.id}" has no reachable damage or wear path below its repair ceiling`,
      },
    ];
  }
  return [];
};

const shortfallReason = (params: {
  readonly demand: BalanceDemand;
  readonly fallback: string;
  readonly closureInput: ClosureInput;
  readonly closure: ClosureResult;
  readonly mintedBy: ReadonlyMap<string, readonly Operation[]>;
}): string | undefined => {
  const { demand, fallback, closureInput, closure, mintedBy } = params;
  const res = closure.queryGoal({ directDemands: [demand], groups: [], requiredLevels: {} });
  if (res.kind !== 'shortfall') {
    return undefined;
  }
  const reasons = res.scarce.map((s) => formatScarceStock(s, closureInput, mintedBy));
  return reasons.length > 0 ? reasons.join('; ') : fallback;
};

const checkSingleAlternative = (params: {
  readonly alt: RecipeDef['components'][number][number];
  readonly mode: 'any-alternative' | 'all-alternatives';
  readonly closureInput: ClosureInput;
  readonly closure: ClosureResult;
  readonly mintedBy: ReadonlyMap<string, readonly Operation[]>;
}): string | undefined => {
  const { alt, mode, closureInput, closure, mintedBy } = params;
  if ('item' in alt) {
    if (!closure.presentItems.has(alt.item)) {
      return `item "${alt.item}" has no reachable source`;
    }
    // Contract B asks whether each authored option has a usable source in the universe (not a joint/quantity stock
    // shortfall, which belongs to Contract A and Contract D). Still check that a vessel can be emptied as a component.
    const demand: BalanceDemand = {
      stock: itemStock(alt.item, ZERO_INCLUSIVE),
      amount: mode === 'all-alternatives' ? ONE_RAT : { num: BigInt(alt.count), den: 1n },
      requireEmpty: true,
    };
    return shortfallReason({ demand, fallback: `not enough item "${alt.item}"`, closureInput, closure, mintedBy });
  }
  if (!closure.drawableLiquids.has(alt.liquid)) {
    return `liquid "${alt.liquid}" has no reachable drawable source`;
  }
  if (mode === 'all-alternatives') {
    return undefined;
  }
  const demand: BalanceDemand = {
    stock: liquidStock(alt.liquid),
    amount: { num: BigInt(Math.round(alt.volumeMicrolitres)), den: 1n },
  };
  return shortfallReason({ demand, fallback: `not enough liquid "${alt.liquid}"`, closureInput, closure, mintedBy });
};

const diagnoseComponentAlternative = (params: {
  readonly part: RecipeDef['components'][number][number];
  readonly mode: 'any-alternative' | 'all-alternatives';
  readonly evEntry: { readonly eligible: boolean } | undefined;
  readonly closureInput: ClosureInput;
  readonly closure: ClosureResult;
  readonly mintedBy: ReadonlyMap<string, readonly Operation[]>;
}): { readonly kind: 'item' | 'liquid'; readonly reason: string } | undefined => {
  const { part, mode, evEntry, closureInput, closure, mintedBy } = params;
  if (mode === 'any-alternative' && evEntry?.eligible) {
    return undefined;
  }
  const kind = 'item' in part ? 'item' : 'liquid';
  const name = 'item' in part ? part.item : part.liquid;
  const singleReason = checkSingleAlternative({ alt: part, mode, closureInput, closure, mintedBy });
  if (closure.getInternalError()) {
    return undefined;
  }
  if (singleReason !== undefined) {
    return { kind, reason: singleReason };
  }
  if (mode === 'any-alternative' && evEntry && !evEntry.eligible) {
    return { kind, reason: `${kind} "${name}" cannot be jointly funded for this recipe` };
  }
  return undefined;
};

const diagnoseComponentGroup = (params: {
  readonly recipe: RecipeDef;
  readonly groupIndex: number;
  readonly mode: 'any-alternative' | 'all-alternatives';
  readonly ev: ReturnType<ClosureResult['evidenceOf']> | undefined;
  readonly closureInput: ClosureInput;
  readonly closure: ClosureResult;
  readonly mintedBy: ReadonlyMap<string, readonly Operation[]>;
}): RecipeDiagnostic[] => {
  const { recipe, groupIndex, mode, ev, closureInput, closure, mintedBy } = params;
  const group = recipe.components[groupIndex]!;
  const altFailures: { idx: number; kind: 'item' | 'liquid'; reason: string }[] = [];
  for (let a = 0; a < group.length; a += 1) {
    const evEntry = ev?.alternatives.find((e) => e.group === groupIndex && e.index === a);
    const fail = diagnoseComponentAlternative({ part: group[a]!, mode, evEntry, closureInput, closure, mintedBy });
    if (closure.getInternalError()) {
      return [];
    }
    if (fail) {
      altFailures.push({ idx: a, ...fail });
    }
  }
  if (mode === 'any-alternative' && altFailures.length < group.length) {
    return [];
  }
  const code = mode === 'all-alternatives' ? 'alternative-unavailable' : 'component-unavailable';
  return altFailures.map((fail) => ({
    recipe: recipe.id,
    path: `.components[${groupIndex}][${fail.idx}].${fail.kind}`,
    code,
    message: fail.reason,
  }));
};

const recipeComponentDiagnostics = (params: {
  readonly recipe: RecipeDef;
  readonly mode: 'any-alternative' | 'all-alternatives';
  readonly closureInput: ClosureInput;
  readonly closure: ClosureResult;
  readonly mintedBy: ReadonlyMap<string, readonly Operation[]>;
}): RecipeDiagnostic[] => {
  const { recipe, mode, closureInput, closure, mintedBy } = params;
  const ev =
    mode === 'any-alternative' && closure.admittedRecipes.has(recipe.id)
      ? closure.evidenceOf(`recipe:${recipe.id}`)
      : undefined;
  if (closure.getInternalError()) {
    return [];
  }
  const out: RecipeDiagnostic[] = [];
  for (let g = 0; g < recipe.components.length; g += 1) {
    out.push(...diagnoseComponentGroup({ recipe, groupIndex: g, mode, ev, closureInput, closure, mintedBy }));
    if (closure.getInternalError()) {
      return [];
    }
  }
  return out;
};

const jointShortfallDiagnostic = (params: {
  readonly registry: Registry;
  readonly recipe: RecipeDef;
  readonly closureInput: ClosureInput;
  readonly closure: ClosureResult;
  readonly mintedBy: ReadonlyMap<string, readonly Operation[]>;
}): RecipeDiagnostic => {
  const { registry, recipe, closureInput, closure, mintedBy } = params;
  const requiredLevels: Record<string, number> = {};
  for (const { skill, level } of recipeSkillRequirements(registry, recipe)) {
    requiredLevels[skill] = Math.max(requiredLevels[skill] ?? 0, level);
  }
  const groups = recipe.components.map((group) => ({
    alternatives: group.map(
      (part): BalanceDemand =>
        'item' in part
          ? {
              stock: itemStock(part.item, ZERO_INCLUSIVE),
              amount: { num: BigInt(part.count), den: 1n },
              requireEmpty: true,
            }
          : { stock: liquidStock(part.liquid), amount: { num: BigInt(Math.round(part.volumeMicrolitres)), den: 1n } },
    ),
  }));
  const directDemands: BalanceDemand[] = [];
  const oppTarget = recipe.repair ? repairOpportunityTarget(recipe) : undefined;
  if (oppTarget) {
    directDemands.push({
      stock: { dim: 'repairOpportunity', target: oppTarget, recipe: recipe.id },
      amount: ONE_RAT,
    });
  }
  const goal: BalanceGoal = { directDemands, groups, requiredLevels };
  const res = closure.queryGoal(goal);
  const scarceText =
    res.kind === 'shortfall' && res.scarce.length > 0
      ? res.scarce.map((s) => formatScarceStock(s, closureInput, mintedBy)).join('; ')
      : `insufficient combined stock for recipe "${recipe.id}"`;
  return {
    recipe: recipe.id,
    path: '.components',
    code: 'stock-shortfall',
    message: `recipe "${recipe.id}" shortfall: ${scarceText}`,
  };
};

const diagnoseSingleRecipe = (
  input: DiagnoseRecipesInput,
  recipe: RecipeDef,
  ctx: {
    readonly booksByRecipe: ReadonlyMap<string, readonly string[]>;
    readonly mintedBy: ReadonlyMap<string, readonly Operation[]>;
    readonly startingKnown: ReadonlySet<string>;
  },
): RecipeDiagnostic[] => {
  const { registry, mode, closureInput, closure, allowBooks } = input;
  const perRecipe: RecipeDiagnostic[] = [];
  if (
    !recipeHasUnlockRoute({
      registry,
      recipe,
      closure,
      startingKnown: ctx.startingKnown,
      booksByRecipe: ctx.booksByRecipe,
      allowBooks,
    })
  ) {
    const unlockDetail = recipe.skillUnlock
      ? `recipe "${recipe.id}" has no reachable knowledge source (skill "${recipe.skillUnlock.skill}" level ${recipe.skillUnlock.level} or book)`
      : `recipe "${recipe.id}" has no reachable knowledge source`;
    perRecipe.push({
      recipe: recipe.id,
      path: recipe.skillUnlock ? '.skillUnlock' : '.knowledge',
      code: 'unlock-unavailable',
      message: unlockDetail,
    });
  }
  perRecipe.push(
    ...recipeComponentDiagnostics({ recipe, mode, closureInput, closure, mintedBy: ctx.mintedBy }),
    ...recipeSkillDiagnostics(registry, recipe, closure),
    ...recipeQualityDiagnostics(registry, recipe, closureInput, closure),
    ...recipeStationDiagnostics(registry, recipe, closure),
    ...recipeHeatDiagnostics(registry, recipe, closure),
    ...recipeProcessDiagnostics(registry, recipe, closure),
    ...repairTargetDiagnostics(recipe, closureInput, closure, ctx.mintedBy),
  );
  if (perRecipe.length === 0 && mode === 'any-alternative' && !closure.admittedRecipes.has(recipe.id)) {
    const diag = jointShortfallDiagnostic({ registry, recipe, closureInput, closure, mintedBy: ctx.mintedBy });
    if (!closure.getInternalError()) {
      perRecipe.push(diag);
    }
  }
  return closure.getInternalError() ? [] : perRecipe;
};

export const diagnoseRecipes = (input: DiagnoseRecipesInput): RecipeDiagnostic[] => {
  const { registry, mode, closureInput, closure, diagnosedRecipeIds } = input;
  const internalDiag = (err: { readonly goalId: string; readonly reason: string }): RecipeDiagnostic[] => [
    {
      recipe: diagnosedRecipeIds[0] ?? '',
      path: '',
      code: 'reachability-internal',
      message: `validator could not decide: internal error on goal "${err.goalId}" (${err.reason})`,
    },
  ];
  const initErr = closure.getInternalError();
  if (initErr) {
    return internalDiag(initErr);
  }
  const ctx = {
    booksByRecipe: getBooksByRecipe(registry),
    mintedBy: indexMintedStocks(closureInput.operations),
    startingKnown: closureInput.startingKnownRecipes ?? new Set<string>(),
  };
  const prefix =
    mode === 'all-alternatives' ? 'authored alternative has no source: ' : 'cannot be done from this start: ';
  const issues: RecipeDiagnostic[] = [];
  for (const recipeId of diagnosedRecipeIds) {
    const recipe = registry.recipes.get(recipeId);
    if (!recipe || (mode === 'any-alternative' && closure.admittedRecipes.has(recipeId))) {
      continue;
    }
    for (const diag of diagnoseSingleRecipe(input, recipe, ctx)) {
      issues.push({ ...diag, message: `${prefix}${diag.message}` });
    }
    const lateErr = closure.getInternalError();
    if (lateErr) {
      return internalDiag(lateErr);
    }
  }
  return issues;
};
