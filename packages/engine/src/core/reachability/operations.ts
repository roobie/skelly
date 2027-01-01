// Compiles content definitions (recipes, recovery, unpacking, blocks, liquids, practice triggers) into Operations.

import { innateAttributes } from '../attributes.ts';
import { isBodyDoor } from '../blockEntities.ts';
import { type Blow, strengthPast } from '../blow.ts';
import type { DamageKind } from '../body.ts';
import { claimed } from '../capabilities.ts';
import { compareCodeUnits } from '../codeUnitOrder.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from '../content.ts';
import {
  disassemblyLiquidOutputs,
  disassemblyOutputs,
  pieceDisassemblyOutputs,
  pieceRecoveryWork,
} from '../disassembly.ts';
import { ONE_RAT, type Rational, ratFromNumber } from '../exactLinear.ts';
import { firearmSlotIds, isExportedSingleFit, isLongGun, LIGHT_MOUNT_SLOT, SLING_SLOT } from '../firearmFitting.ts';
import { liftableFurniture } from '../furnitureMove.ts';
import { fitsFirebox } from '../heat.ts';
import {
  addFactoryFittedChildren,
  addIndexedFactoryFittedChildren,
  createFittedItemIndex,
  type FittedItemIndex,
  itemStackLimit,
} from '../items.ts';
import { vesselAccepts } from '../liquids.ts';
import { resolveBodyStrike, resolveMeleeStrike } from '../meleeStrike.ts';
import type { Modifier } from '../modifiers.ts';
import { primaryActionForItemType } from '../primaryAction.ts';
import { recipeSkillRequirements } from '../recipeSkills.ts';
import { blockBreakYields, blockFallResult, rubbleClearWork } from '../rubble.ts';
import { SKILL_LEVEL_MAX } from '../skillLevels.ts';
import {
  craftingActivityTier,
  firearmShotPracticeSkill,
  firearmSteadinessSkill,
  skillActivityPractice,
  skillActivityPracticeRate,
} from '../skillTraining.ts';
import { fillsWith } from '../terrainFill.ts';
import { gameSecondsToMinutes } from '../time.ts';
import { TREE_SHAPES } from '../treeShapes.ts';
import { isAblated } from './bounds.ts';
import { gapRepairOpportunityEffects, type RepairOppEffects, safeRepairCeiling } from './condition.ts';
import {
  type AtomicRequirement,
  type EmptyingCredit,
  fuelBurnOpId,
  groundKind,
  housingPartStock,
  itemStock,
  liquidStock,
  type Operation,
  type OperationAlternative,
  type OperationAward,
  type OperationGroup,
  type OperationKind,
  type OperationMint,
  type OperationTransition,
  placedStock,
  type Requirement,
  repairOpportunityStock,
  treeKind,
  ZERO_INCLUSIVE,
  ZERO_STRICT,
} from './contract.ts';
import { getBooksByRecipe } from './staticIndex.ts';

export interface FittedTankTransferHost {
  readonly id: string;
  readonly itemType: string;
  readonly accepts: 'any' | readonly string[];
  readonly excludeRemovalOp?: string | undefined;
  readonly playerFitted?: boolean | undefined;
  readonly reusableAfterFit?: boolean | undefined;
  readonly removeQualities?: Readonly<Record<string, number>> | undefined;
  readonly initialLiquids?: readonly string[] | undefined;
  readonly fillerQualities?: Readonly<Record<string, number>> | undefined;
  readonly fillerRestorePartGroups?: readonly (readonly string[])[] | undefined;
  readonly fitQualities?: Readonly<Record<string, number>> | undefined;
  readonly requiredSupportGroups?: readonly (readonly string[])[] | undefined;
}

export interface OperationBuildInput {
  readonly registry: Registry;
  readonly recipeIds?: ReadonlySet<string> | undefined;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly allowBooks?: boolean | undefined;
  readonly extraOperations?: readonly Operation[] | undefined;
  readonly hasActorTarget?: boolean | undefined;
  readonly hasHostileGuardableStrike?: boolean | undefined;
  readonly maxGuardableDamage?: number | undefined;
  readonly hasStrikablePiece?: boolean | undefined;
  readonly hasSolidTerrain?: boolean | undefined;
  readonly hasBashableTerrain?: boolean | undefined;
  readonly actorBashBlows?: readonly Blow[] | undefined;
  readonly startAttributes?: Readonly<Record<string, number>> | undefined;
  readonly placedFurnitureIds?: ReadonlySet<string> | undefined;
  readonly fittedIndex?: FittedItemIndex | undefined;
  readonly generatorsByLiquid?: ReadonlyMap<string, readonly string[]> | undefined;
  readonly fittedTanks?: readonly FittedTankTransferHost[] | undefined;
  readonly startFireStrengthByBlock?: ReadonlyMap<string, number> | undefined;
  readonly embeddedLiquidsByItem?:
    | ReadonlyMap<string, readonly { readonly liquid: string; readonly volumeMicrolitres: number }[]>
    | undefined;
}

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const intRat = (n: number): Rational => ({ num: BigInt(Math.round(n)), den: 1n });

/** Mints every recursively factory-fitted child created across `instances` parent instances (`ItemFactory.create`). */
export const mintFactoryFittedChildren = (params: {
  readonly registry: Registry;
  readonly itemId: string;
  readonly instances: bigint;
  readonly fittedIndex?: FittedItemIndex | undefined;
  readonly withoutSources?: ReadonlySet<string> | undefined;
}): OperationMint[] => {
  const { registry, itemId, instances, fittedIndex, withoutSources } = params;
  if (instances <= 0n) {
    return [];
  }
  const counts = new Map<string, bigint>();
  if (fittedIndex) {
    addIndexedFactoryFittedChildren(fittedIndex, counts, itemId, instances);
  } else {
    addFactoryFittedChildren(registry, counts, itemId, instances);
  }
  const out: OperationMint[] = [];
  for (const [childId, qty] of [...counts.entries()].sort(([a], [b]) => compareCodeUnits(a, b))) {
    if (qty <= 0n || isAblated(withoutSources, 'item', childId)) {
      continue;
    }
    const childDef = registry.items.get(childId);
    if (!childDef) {
      continue;
    }
    const init = childDef.vessel?.initialContents;
    const filled = init?.kind === 'filled' && init.volumeMicrolitres > 0;
    out.push({
      stock: itemStock(childId, ZERO_INCLUSIVE),
      amount: { num: qty, den: 1n },
      maxCondition: 1,
      mayBeEmpty: !filled,
    });
    if (filled) {
      out.push({
        stock: liquidStock(init.liquid),
        amount: { num: qty * BigInt(Math.round(init.volumeMicrolitres)), den: 1n },
      });
    }
  }
  return out;
};

const mintItems = (registry: Registry, item: string, count: number, fittedIndex?: FittedItemIndex): OperationMint[] => {
  const countBig = BigInt(Math.round(count));
  const def = registry.items.get(item);
  const limit = BigInt(def ? itemStackLimit(def) : 1);
  const instances = countBig > 0n ? (countBig + limit - 1n) / limit : 0n;
  const children = mintFactoryFittedChildren({ registry, itemId: item, instances, fittedIndex });
  const init = def?.vessel?.initialContents;
  if (init?.kind === 'filled' && init.volumeMicrolitres > 0) {
    const volBig = countBig * BigInt(Math.round(init.volumeMicrolitres));
    return [
      {
        stock: itemStock(item, ZERO_INCLUSIVE),
        amount: { num: countBig, den: 1n },
        maxCondition: 1,
        mayBeEmpty: false,
      },
      { stock: liquidStock(init.liquid), amount: { num: volBig, den: 1n } },
      ...children,
    ];
  }
  return [
    { stock: itemStock(item, ZERO_INCLUSIVE), amount: { num: countBig, den: 1n }, maxCondition: 1, mayBeEmpty: true },
    ...children,
  ];
};

const makeOp = (
  base: Pick<Operation, 'id' | 'kind' | 'origin' | 'source'> &
    Partial<Omit<Operation, 'id' | 'kind' | 'origin' | 'source'>>,
): Operation => ({
  requires: [],
  consumes: [],
  mints: [],
  transitions: [],
  empties: [],
  awards: [],
  ...base,
});

const originOf = (section: string, id: string) => ({ section, id, path: `${section}:${id}` });
const firearmCalibreOf = (registry: Registry, item: ItemDef): string | undefined =>
  item.model === undefined ? undefined : registry.models.get(item.model)?.gun?.calibre;

const recipeAwards = (registry: Registry, recipe: RecipeDef): OperationAward[] => {
  const raw = gameSecondsToMinutes(recipe.timeGameMinutes);
  const awards: OperationAward[] = [];
  for (const { skill, level, provider } of recipeSkillRequirements(registry, recipe)) {
    const offset = provider.training?.craftingTierOffset;
    if (offset !== undefined) {
      awards.push({
        skill,
        from: level,
        tier: craftingActivityTier(level, offset),
        rawAmount: raw,
        gain: ratFromNumber(raw) ?? 'unbounded',
        via: provider.waitingRecovery ? 'waiting' : 'awake',
      });
    }
  }
  return awards;
};

const recipeRequiredSkills = (registry: Registry, recipe: RecipeDef): Record<string, number> => {
  const skills: Record<string, number> = {};
  for (const { skill, level } of recipeSkillRequirements(registry, recipe)) {
    skills[skill] = Math.max(skills[skill] ?? 0, level);
  }
  return skills;
};

const sharpenRequirements = (recipe: RecipeDef): Requirement[] => {
  const requires: Requirement[] = [];
  const bladeType = 'item' in recipe.result ? recipe.result.item : undefined;
  if (recipe.workstation) {
    requires.push({
      kind: 'station',
      stationId: recipe.workstation,
      requireService: false,
      sharpeningQualities: recipe.qualities,
    });
  } else {
    for (const [quality, level] of Object.entries(recipe.qualities)) {
      requires.push({ kind: 'quality', quality, level, via: 'handheld', excludeItem: bladeType });
    }
  }
  if (bladeType) {
    requires.push({ kind: 'present', type: bladeType });
  }
  return requires;
};

const recipeRequirements = (recipe: RecipeDef): Requirement[] => {
  if (recipe.activation === 'sharpen') {
    return sharpenRequirements(recipe);
  }
  const requires: Requirement[] = Object.entries(recipe.qualities).map(([quality, level]) => ({
    kind: 'quality',
    quality,
    level,
  }));
  if (recipe.workstation) {
    requires.push({ kind: 'station', stationId: recipe.workstation, requireService: true });
  }
  if (recipe.heat) {
    // A process is heated by the firebox of the piece it is fired in, whatever else burns nearby.
    requires.push({ kind: 'heat', level: recipe.heat.level, source: recipe.processor });
  }
  if (recipe.processor !== undefined) {
    requires.push({ kind: 'placed', type: recipe.processor }, { kind: 'firestarter' });
  }
  if (recipe.repair?.entity) {
    requires.push({ kind: 'placed', type: recipe.repair.entity });
  } else if (recipe.repair?.block) {
    requires.push({ kind: 'placed', type: `block:${recipe.repair.block}` });
  } else if (recipe.repair && 'item' in recipe.result) {
    requires.push({ kind: 'present', type: recipe.result.item });
  }
  return requires;
};

const repairTargetOf = (recipe: RecipeDef): { type: string; opp: string } | undefined => {
  if (recipe.repair?.entity) {
    return { type: recipe.repair.entity, opp: `entity:${recipe.repair.entity}` };
  }
  if (recipe.repair?.block) {
    return { type: `block:${recipe.repair.block}`, opp: `block:${recipe.repair.block}` };
  }
  if ('item' in recipe.result) {
    return { type: recipe.result.item, opp: recipe.result.item };
  }
  return undefined;
};

const placedIdOfResult = (result: Exclude<RecipeDef['result'], { item: string }>): string => {
  if ('entity' in result) {
    return result.entity;
  }
  if ('block' in result) {
    return `block:${result.block}`;
  }
  return `boarding:${result.boarding}`;
};

const recipeOutputs = (
  registry: Registry,
  recipe: RecipeDef,
  fittedIndex?: FittedItemIndex,
): { mints: OperationMint[]; transitions: OperationTransition[]; outputItems: string[] } => {
  if (recipe.repair) {
    const target = repairTargetOf(recipe);
    return {
      mints: [],
      transitions: target
        ? [
            {
              type: target.type,
              ceiling: safeRepairCeiling(registry, recipe),
              opportunity: repairOpportunityStock(target.opp, recipe.id),
            },
          ]
        : [],
      outputItems: [],
    };
  }
  if ('item' in recipe.result) {
    return {
      mints: mintItems(registry, recipe.result.item, recipe.result.count, fittedIndex),
      transitions: [],
      outputItems: [recipe.result.item],
    };
  }
  return {
    mints: [{ stock: placedStock(placedIdOfResult(recipe.result)), amount: ONE_RAT }],
    transitions: [],
    outputItems: [],
  };
};

const recipeKind = (recipe: RecipeDef): OperationKind => {
  if (recipe.activation === 'sharpen') {
    return 'sharpen';
  }
  if (recipe.kind === 'process') {
    return 'process';
  }
  return recipe.repair ? 'repair' : 'craft';
};

const buildRecipeOps = (params: {
  readonly registry: Registry;
  readonly recipe: RecipeDef;
  readonly booksByRecipe: ReadonlyMap<string, readonly string[]>;
  readonly allowBooks: boolean;
  readonly fittedIndex?: FittedItemIndex | undefined;
}): Operation[] => {
  const { registry, recipe, booksByRecipe, allowBooks, fittedIndex } = params;
  const consumes: OperationGroup[] = recipe.components.map((group) => ({
    alternatives: group.map((part): OperationAlternative => {
      if ('item' in part) {
        return { stock: itemStock(part.item, ZERO_INCLUSIVE), amount: intRat(part.count), requireEmpty: true };
      }
      const vol = intRat(part.volumeMicrolitres);
      return {
        stock: liquidStock(part.liquid),
        amount: vol,
        liquidDraw: { liquid: part.liquid, volumeMicrolitres: vol },
      };
    }),
  }));
  const { mints, transitions, outputItems } = recipeOutputs(registry, recipe, fittedIndex);
  const unlockProvider = recipe.skillUnlock ? claimed(registry.skills, recipe.skillUnlock.skill) : undefined;
  const base = makeOp({
    id: `recipe:${recipe.id}`,
    kind: recipeKind(recipe),
    origin: originOf('recipes', recipe.id),
    source: `recipe:${recipe.id}`,
    requires: recipeRequirements(recipe),
    consumes,
    mints,
    transitions,
    // A process runs with nobody at it, so it teaches nothing.
    awards: recipe.kind === 'process' ? [] : recipeAwards(registry, recipe),
    recipeId: recipe.id,
    bookRoutes: allowBooks ? (booksByRecipe.get(recipe.id) ?? []) : [],
    skillUnlock:
      recipe.skillUnlock && unlockProvider ? { skill: unlockProvider.id, level: recipe.skillUnlock.level } : undefined,
    requiredSkills: recipeRequiredSkills(registry, recipe),
    outputItems: outputItems.length > 0 ? outputItems : undefined,
  });
  if (!(recipe.facingBlocks && 'block' in recipe.result)) {
    return [base];
  }
  const primaryBlock = recipe.result.block;
  const extraBlocks = [...new Set([recipe.facingBlocks.x, recipe.facingBlocks.z])].filter((b) => b !== primaryBlock);
  return [
    base,
    ...extraBlocks.map((b) => ({
      ...base,
      id: `recipe:${recipe.id}:facing:${b}`,
      mints: [{ stock: placedStock(`block:${b}`), amount: ONE_RAT }],
    })),
  ];
};

export const computeItemDisassemblyMints = (params: {
  readonly registry: Registry;
  readonly def: ItemDef;
  readonly skillLevel: number;
  readonly handheldToolLevel: (quality: string) => number;
  readonly fittedIndex?: FittedItemIndex | undefined;
}): OperationMint[] =>
  disassemblyOutputs(params.def, params.skillLevel, params.handheldToolLevel, 'disassembly').flatMap(
    ({ item, count }) => mintItems(params.registry, item, count, params.fittedIndex),
  );

export const computeItemLiquidRecoveryMints = (params: {
  registry: Registry;
  def: ItemDef;
  operation: 'disassembly' | 'salvage';
  liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  skillLevel: number;
  handheldToolLevel: (quality: string) => number;
  fittedIndex?: FittedItemIndex | undefined;
}): OperationMint[] => {
  const { registry, def, operation, liquids, skillLevel, handheldToolLevel, fittedIndex } = params;
  const solid = disassemblyOutputs(def, skillLevel, handheldToolLevel, operation).flatMap(({ item, count }) =>
    mintItems(registry, item, count, fittedIndex),
  );
  const recovered =
    liquids.length > 0
      ? disassemblyLiquidOutputs(
          registry,
          { uid: 0, type: def.id, count: 1, condition: 1, craftedLiquids: [...liquids] },
          skillLevel,
          { toolLevel: handheldToolLevel, operation },
        )
      : [];
  return [
    ...solid,
    ...recovered.map((r) => ({
      stock: liquidStock(r.liquid),
      amount: intRat(r.volumeMicrolitres),
      recovered: true as const,
    })),
  ];
};

export const computePieceTakeApartMints = (params: {
  registry: Registry;
  furnitureId: string;
  boarding: string | undefined;
  skillLevel: number;
  handheldToolLevels: Record<string, number>;
  fittedIndex?: FittedItemIndex | undefined;
}): OperationMint[] => {
  const work = pieceRecoveryWork(params.registry, params.furnitureId, params.boarding);
  return work
    ? pieceDisassemblyOutputs(work, params.skillLevel, params.handheldToolLevels).flatMap(({ item, count }) =>
        mintItems(params.registry, item, count, params.fittedIndex),
      )
    : [];
};

const recordEmbedded = (out: Map<string, Map<string, number>>, itemId: string, liquid: string, vol: number): void => {
  if (vol <= 0) {
    return;
  }
  let map = out.get(itemId);
  if (!map) {
    map = new Map();
    out.set(itemId, map);
  }
  map.set(liquid, Math.max(map.get(liquid) ?? 0, vol));
};

const addRecipeGroupLiquidMax = (
  group: RecipeDef['components'][number],
  resultCount: bigint,
  recipeSum: Map<string, bigint>,
): void => {
  const groupMax = new Map<string, bigint>();
  for (const part of group) {
    if (!('liquid' in part)) {
      continue;
    }
    const volBig = BigInt(Math.round(part.volumeMicrolitres));
    if (volBig <= 0n || volBig > MAX_SAFE_BIGINT || volBig % resultCount !== 0n) {
      continue;
    }
    const perUnit = volBig / resultCount;
    if (perUnit > (groupMax.get(part.liquid) ?? 0n)) {
      groupMax.set(part.liquid, perUnit);
    }
  }
  for (const [liq, perUnit] of groupMax) {
    const next = (recipeSum.get(liq) ?? 0n) + perUnit;
    recipeSum.set(liq, next > MAX_SAFE_BIGINT ? MAX_SAFE_BIGINT : next);
  }
};

/** Aggregates per-unit embedded liquids across component groups matching `packages/engine/src/core/crafting.ts`, `nextLiquidPerUnit`. */
const collectEmbeddedLiquids = (
  registry: Registry,
  extra?: ReadonlyMap<string, readonly { readonly liquid: string; readonly volumeMicrolitres: number }[]>,
): Map<string, Map<string, number>> => {
  const out = new Map<string, Map<string, number>>();
  for (const [itemId, list] of extra ?? []) {
    for (const row of list) {
      recordEmbedded(out, itemId, row.liquid, row.volumeMicrolitres);
    }
  }
  for (const recipe of registry.recipes.values()) {
    if (recipe.repair || !('item' in recipe.result)) {
      continue;
    }
    const resultCount = BigInt(Math.round(recipe.result.count));
    if (resultCount <= 0n) {
      continue;
    }
    const recipeSum = new Map<string, bigint>();
    for (const group of recipe.components) {
      addRecipeGroupLiquidMax(group, resultCount, recipeSum);
    }
    for (const [liq, total] of recipeSum) {
      recordEmbedded(out, recipe.result.item, liq, Number(total));
    }
  }
  return out;
};

interface ItemRecoveryParams {
  readonly registry: Registry;
  readonly item: ItemDef;
  readonly embedded: ReadonlyMap<string, number> | undefined;
  readonly vessels: readonly ItemDef[];
  readonly fittedIndex?: FittedItemIndex | undefined;
}

const buildItemLiquidRecoveryOps = (params: ItemRecoveryParams): Operation[] => {
  const { registry, item, embedded, vessels, fittedIndex } = params;
  if (!embedded?.size) {
    return [];
  }
  const ops: Operation[] = [];
  const modes: { op: 'disassembly' | 'salvage'; qualities: Readonly<Record<string, number>> }[] = [];
  if (item.disassembly?.liquidRecovery) {
    modes.push({ op: 'disassembly', qualities: item.disassembly.qualities ?? {} });
  }
  if (item.salvage && item.salvageLiquidRecovery) {
    modes.push({ op: 'salvage', qualities: {} });
  }
  const liquids: { readonly liquid: string; readonly volumeMicrolitres: number }[] = [];
  const receiverIds = new Set<string>();
  for (const [liquid, volumeMicrolitres] of [...embedded.entries()].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const compat = vessels.filter((v) => vesselAccepts(v.vessel!, liquid));
    if (compat.length === 0) {
      continue;
    }
    liquids.push({ liquid, volumeMicrolitres });
    for (const v of compat) {
      receiverIds.add(v.id);
    }
  }
  if (liquids.length === 0) {
    return [];
  }
  const receivers: AtomicRequirement[] = [...receiverIds]
    .sort(compareCodeUnits)
    .map((id): AtomicRequirement => (id === item.id ? { kind: 'mayHaveTwo', type: id } : { kind: 'usable', type: id }));
  for (const { op, qualities } of modes) {
    ops.push(
      makeOp({
        id: `liquidRecover:${op}:${item.id}`,
        kind: 'liquidRecover',
        origin: originOf('items', item.id),
        source: `item:${item.id}`,
        requires: [
          ...Object.entries(qualities).map(
            ([quality, level]): AtomicRequirement => ({ kind: 'quality', quality, level, excludeItem: item.id }),
          ),
          { anyOf: receivers },
        ],
        consumes: [
          { alternatives: [{ stock: itemStock(item.id, ZERO_INCLUSIVE), amount: ONE_RAT, requireEmpty: true }] },
        ],
        mints: computeItemLiquidRecoveryMints({
          registry,
          def: item,
          operation: op,
          liquids,
          skillLevel: 0,
          handheldToolLevel: () => 0,
          fittedIndex,
        }),
        selfSource: itemStock(item.id, ZERO_INCLUSIVE),
        embeddedLiquidSpec: { item: item.id, op, liquids },
      }),
    );
  }
  return ops;
};

const buildItemRecoveryAndUnpackOps = (params: ItemRecoveryParams): Operation[] => {
  const { registry, item, fittedIndex } = params;
  const ops: Operation[] = [];
  const origin = originOf('items', item.id);
  const source = `item:${item.id}`;
  const selfStock = itemStock(item.id, ZERO_INCLUSIVE);
  const consumeEmpty: OperationGroup[] = [
    { alternatives: [{ stock: selfStock, amount: ONE_RAT, requireEmpty: true }] },
  ];
  const consumeAny: OperationGroup[] = [{ alternatives: [{ stock: selfStock, amount: ONE_RAT }] }];

  if (item.disassembly) {
    ops.push(
      makeOp({
        id: `disassembly:${item.id}`,
        kind: 'disassembly',
        origin,
        source,
        requires: Object.entries(item.disassembly.qualities ?? {}).map(([quality, level]) => ({
          kind: 'quality',
          quality,
          level,
          excludeItem: item.id,
        })),
        consumes: consumeEmpty,
        mints: computeItemDisassemblyMints({
          registry,
          def: item,
          skillLevel: 0,
          handheldToolLevel: () => 0,
          fittedIndex,
        }),
        selfSource: selfStock,
      }),
    );
  }
  if (item.salvage?.length) {
    ops.push(
      makeOp({
        id: `salvage:${item.id}`,
        kind: 'salvage',
        origin,
        source,
        consumes: consumeEmpty,
        mints: item.salvage.flatMap(({ item: out, count }) => mintItems(registry, out, count, fittedIndex)),
        selfSource: selfStock,
      }),
    );
  }
  if (item.unpack) {
    ops.push(
      makeOp({
        id: `unpack:${item.id}`,
        kind: 'unpack',
        origin,
        source,
        requires: Object.entries(item.unpack.qualities ?? {}).map(([quality, level]) => ({
          kind: 'quality',
          quality,
          level,
          excludeItem: item.id,
        })),
        consumes: consumeAny,
        mints: mintItems(registry, item.unpack.item, item.unpack.count, fittedIndex),
        selfSource: selfStock,
      }),
    );
  }
  if (item.serving) {
    ops.push(
      makeOp({
        id: `serving:${item.id}`,
        kind: 'unpack',
        origin,
        source,
        consumes: consumeAny,
        mints: mintItems(registry, item.serving.empty, 1, fittedIndex),
        selfSource: selfStock,
      }),
    );
  }
  ops.push(...buildItemLiquidRecoveryOps(params));
  return ops;
};

type DirectRuinAccess =
  | { readonly unconditional: true }
  | { readonly unconditional: false; readonly reqs: AtomicRequirement[] };

interface RuinEvalContext {
  readonly registry: Registry;
  readonly innates: Readonly<Record<string, number>>;
  readonly actorBashBlows: readonly Blow[];
  readonly allPositiveModifiers: readonly Modifier[];
  readonly impulseBoostersByKind: ReadonlyMap<string, readonly string[]>;
}

const isBreachableDoor = (def: FurnitureDef): boolean => def.door !== undefined && !isBodyDoor(def);

const positiveModifiersFor = (item: ItemDef): Modifier[] => {
  const out: Modifier[] = [];
  for (const m of item.modifiers ?? []) {
    if ((m.multiply ?? 1) <= 1 && (m.add ?? 0) <= 0) {
      continue;
    }
    if (m.attribute !== undefined) {
      out.push({ source: item.id, attribute: m.attribute, multiply: m.multiply, add: m.add });
    } else if (m.effect !== undefined) {
      out.push({ source: item.id, effect: m.effect, multiply: m.multiply, add: m.add });
    }
  }
  return out;
};

const itemBreaksBreach = (
  ctx: RuinEvalContext,
  item: ItemDef,
  passes: (blow: Blow) => boolean,
): AtomicRequirement | undefined => {
  const melee = item.weapon?.melee;
  if (melee) {
    const kind = ctx.registry.damageKinds.get(melee.type);
    const mult = melee.charge ? Math.max(1, melee.charge.impulseMultiplier) : 1;
    const mods = ctx.allPositiveModifiers.length > 0 ? ctx.allPositiveModifiers : positiveModifiersFor(item);
    const strike = resolveMeleeStrike({ damage: melee.damage, impulse: melee.impulse }, kind, {
      attributes: ctx.innates,
      modifiers: mods,
    });
    if (passes({ strength: strike.impulse * mult, kind: melee.type as DamageKind })) {
      return { kind: 'usable', type: item.id };
    }
  }
  const exp = item.explosive;
  if (
    exp &&
    (passes({ strength: exp.blast.materialStrength, kind: exp.blast.materialKind as DamageKind }) ||
      (exp.fragments.count > 0 && passes({ strength: exp.fragments.damage, kind: 'fragment' })))
  ) {
    return { kind: 'present', type: item.id };
  }
  return undefined;
};

const collectDirectRuinReqs = (
  ctx: RuinEvalContext,
  unarmedId: string | undefined,
  passes: (blow: Blow) => boolean,
): AtomicRequirement[] => {
  const reqs = new Map<string, AtomicRequirement>();
  const addReq = (req: AtomicRequirement): void => {
    reqs.set(req.kind === 'usable' || req.kind === 'present' ? `${req.kind}:${req.type}` : JSON.stringify(req), req);
  };
  if (unarmedId && ctx.allPositiveModifiers.length > 0) {
    const boosted = resolveBodyStrike(ctx.registry, unarmedId, {
      attributes: ctx.innates,
      modifiers: ctx.allPositiveModifiers,
    });
    if (passes({ strength: boosted.impulse, kind: boosted.kind as DamageKind })) {
      for (const id of ctx.impulseBoostersByKind.get(boosted.kind) ?? []) {
        addReq({ kind: 'present', type: id });
      }
    }
  }
  for (const item of ctx.registry.items.values()) {
    const req = itemBreaksBreach(ctx, item, passes);
    if (req) {
      addReq(req);
    }
  }
  return [...reqs.values()];
};

const computeDirectFurnitureRuin = (ctx: RuinEvalContext, def: FurnitureDef): DirectRuinAccess => {
  if (isBreachableDoor(def)) {
    return { unconditional: false, reqs: [] };
  }
  if (def.climbable?.load !== undefined) {
    return { unconditional: true };
  }
  const mat = ctx.registry.furnitureMaterials.get(def.material);
  if (!mat) {
    return { unconditional: false, reqs: [] };
  }
  const passes = (blow: Blow): boolean =>
    Object.hasOwn(mat.resistance, blow.kind) && strengthPast(blow, mat.resistance) >= def.breach.minimumStrength;
  const unarmed = claimed(ctx.registry.meleeClasses, 'unarmed');
  const baseUnarmed = unarmed?.body
    ? resolveBodyStrike(ctx.registry, unarmed.id, { attributes: ctx.innates, modifiers: [] })
    : undefined;
  if (
    (baseUnarmed && passes({ strength: baseUnarmed.impulse, kind: baseUnarmed.kind as DamageKind })) ||
    ctx.actorBashBlows.some(passes)
  ) {
    return { unconditional: true };
  }
  return { unconditional: false, reqs: collectDirectRuinReqs(ctx, unarmed?.body ? unarmed.id : undefined, passes) };
};

const mergeRuinAccess = (a: DirectRuinAccess, b: DirectRuinAccess): DirectRuinAccess => {
  if (a.unconditional || b.unconditional) {
    return { unconditional: true };
  }
  const reqs = new Map<string, AtomicRequirement>();
  for (const req of [...a.reqs, ...b.reqs]) {
    reqs.set(req.kind === 'usable' || req.kind === 'present' ? `${req.kind}:${req.type}` : JSON.stringify(req), req);
  }
  return { unconditional: false, reqs: [...reqs.values()] };
};

const buildRuinEvalContext = (input: OperationBuildInput): RuinEvalContext => {
  const { registry } = input;
  const allPositiveModifiers: Modifier[] = [];
  const impulseBoostersByKind = new Map<string, string[]>();
  const attrsByKind = new Map<string, Set<string>>();
  for (const [kindId, kindDef] of registry.damageKinds) {
    attrsByKind.set(kindId, new Set(Object.keys(kindDef.attributes?.impulse ?? {})));
  }
  for (const item of registry.items.values()) {
    const pos = positiveModifiersFor(item);
    if (pos.length === 0) {
      continue;
    }
    allPositiveModifiers.push(...pos);
    for (const [kindId, attrs] of attrsByKind) {
      if (pos.some((m) => m.effect === 'melee.impulse' || (m.attribute !== undefined && attrs.has(m.attribute)))) {
        const list = impulseBoostersByKind.get(kindId) ?? [];
        list.push(item.id);
        impulseBoostersByKind.set(kindId, list);
      }
    }
  }
  return {
    registry,
    innates: innateAttributes(registry, input.startAttributes),
    actorBashBlows: input.actorBashBlows ?? [],
    allPositiveModifiers,
    impulseBoostersByKind,
  };
};

const resolveFurnitureRuinAccess = (
  input: OperationBuildInput,
  def: FurnitureDef,
  directByFurn: ReadonlyMap<string, DirectRuinAccess>,
): DirectRuinAccess => {
  if (input.hasBashableTerrain) {
    return { unconditional: true };
  }
  let access = directByFurn.get(def.id)!;
  for (const otherId of input.placedFurnitureIds ?? []) {
    if (access.unconditional) {
      break;
    }
    const otherDef = otherId === def.id ? undefined : input.registry.furniture.get(otherId);
    if (otherDef && otherDef.solid !== false && !isBreachableDoor(otherDef)) {
      access = mergeRuinAccess(access, directByFurn.get(otherId)!);
    }
  }
  return access;
};

const solidBlockPlacedReqs = (registry: Registry): AtomicRequirement[] =>
  registry.blocks
    .filter((b) => Boolean(b?.solid))
    .map((b): AtomicRequirement => ({ kind: 'placed', type: `block:${b.id}` }));

const breakableBlockPlacedReqs = (registry: Registry): AtomicRequirement[] =>
  registry.blocks
    .filter((b) => Boolean(b?.solid && registry.blockMaterials.get(b.material)?.breakable))
    .map((b): AtomicRequirement => ({ kind: 'placed', type: `block:${b.id}` }));

const appendCascadeRuinOps = (params: {
  readonly def: FurnitureDef;
  readonly mints: OperationMint[];
  readonly placedFurnitureIds: ReadonlySet<string> | undefined;
  readonly craftableSolid: readonly string[];
  readonly breakableBlockReqs: readonly AtomicRequirement[];
  readonly directByFurn: ReadonlyMap<string, DirectRuinAccess>;
  readonly ops: Operation[];
}): void => {
  const { def, mints, placedFurnitureIds, craftableSolid, breakableBlockReqs, directByFurn, ops } = params;
  const selfStock = placedStock(def.id);
  for (const supId of craftableSolid) {
    if (supId === def.id || placedFurnitureIds?.has(supId)) {
      continue;
    }
    const supAccess = directByFurn.get(supId)!;
    if (!supAccess.unconditional && supAccess.reqs.length === 0) {
      continue;
    }
    ops.push(
      makeOp({
        id: `furnitureRuin:${def.id}:cascade:furniture:${supId}`,
        kind: 'furnitureRuin',
        origin: originOf('furniture', def.id),
        source: `furniture:${def.id}`,
        requires: [{ kind: 'placed', type: supId }, ...(supAccess.unconditional ? [] : [{ anyOf: supAccess.reqs }])],
        consumes: [{ alternatives: [{ stock: selfStock, amount: ONE_RAT }] }],
        mints,
        selfSource: selfStock,
      }),
    );
  }
  if (breakableBlockReqs.length > 0) {
    ops.push(
      makeOp({
        id: `furnitureRuin:${def.id}:cascade:terrain`,
        kind: 'furnitureRuin',
        origin: originOf('furniture', def.id),
        source: `furniture:${def.id}`,
        requires: [{ anyOf: breakableBlockReqs }],
        consumes: [{ alternatives: [{ stock: selfStock, amount: ONE_RAT }] }],
        mints,
        selfSource: selfStock,
      }),
    );
  }
};

const collectCraftableEntities = (registry: Registry): Set<string> =>
  new Set([...registry.recipes.values()].flatMap((r) => (!r.repair && 'entity' in r.result ? [r.result.entity] : [])));

const appendRuinOpsForFurniture = (params: {
  readonly input: OperationBuildInput;
  readonly def: FurnitureDef;
  readonly fittedIndex: FittedItemIndex;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableSolid: readonly string[];
  readonly breakableBlockReqs: readonly AtomicRequirement[];
  readonly directByFurn: ReadonlyMap<string, DirectRuinAccess>;
  readonly ops: Operation[];
}): void => {
  const { input, def, fittedIndex, craftableEntities, craftableSolid, breakableBlockReqs, directByFurn, ops } = params;
  const breachableDoor = isBreachableDoor(def);
  const bp = def.takeApart?.parts ? input.registry.partBlueprints.get(def.takeApart.parts) : undefined;
  const debris = breachableDoor ? [] : (def.ruin?.debris ?? []);
  if (debris.length === 0 && !bp) {
    return;
  }
  const access = resolveFurnitureRuinAccess(input, def, directByFurn);
  const selfStock = placedStock(def.id);
  const mints: OperationMint[] = [
    ...debris.flatMap(({ item, count }) => mintItems(input.registry, item, count, fittedIndex)),
    ...(bp ? bp.slots.map((slot) => ({ stock: housingPartStock(def.id, `${slot.id}:ruin`), amount: ONE_RAT })) : []),
  ];
  if (access.unconditional || access.reqs.length > 0) {
    ops.push(
      makeOp({
        id: `furnitureRuin:${def.id}`,
        kind: 'furnitureRuin',
        origin: originOf('furniture', def.id),
        source: `furniture:${def.id}`,
        requires: access.unconditional ? [] : [{ anyOf: access.reqs }],
        consumes: [{ alternatives: [{ stock: selfStock, amount: ONE_RAT }] }],
        mints,
        selfSource: selfStock,
      }),
    );
  }
  if (!access.unconditional && (liftableFurniture(def) || craftableEntities.has(def.id))) {
    appendCascadeRuinOps({
      def,
      mints,
      placedFurnitureIds: input.placedFurnitureIds,
      craftableSolid,
      breakableBlockReqs,
      directByFurn,
      ops,
    });
  }
};

const buildFurnitureRuinOps = (input: OperationBuildInput, fittedIndex: FittedItemIndex): Operation[] => {
  const { registry } = input;
  const ctx = buildRuinEvalContext(input);
  const directByFurn = new Map<string, DirectRuinAccess>();
  for (const def of registry.furniture.values()) {
    directByFurn.set(def.id, computeDirectFurnitureRuin(ctx, def));
  }
  const craftableEntities = collectCraftableEntities(registry);
  const craftableSolid = [...craftableEntities]
    .filter((id) => {
      const f = registry.furniture.get(id);
      return Boolean(f && f.solid !== false && !isBreachableDoor(f));
    })
    .sort(compareCodeUnits);
  const breakableBlockReqs = input.hasBashableTerrain ? [] : breakableBlockPlacedReqs(registry);
  const ops: Operation[] = [];
  for (const def of registry.furniture.values()) {
    appendRuinOpsForFurniture({
      input,
      def,
      fittedIndex,
      craftableEntities,
      craftableSolid,
      breakableBlockReqs,
      directByFurn,
      ops,
    });
  }
  return ops;
};

const buildFurnitureAndBoardingOps = (input: OperationBuildInput, fittedIndex: FittedItemIndex): Operation[] => {
  const { registry } = input;
  const ops: Operation[] = [];
  for (const furniture of registry.furniture.values()) {
    const work = furniture.takeApart?.yield;
    if (!work) {
      continue;
    }
    const selfStock = placedStock(furniture.id);
    ops.push(
      makeOp({
        id: `pieceTakeApart:${furniture.id}`,
        kind: 'pieceTakeApart',
        origin: originOf('furniture', furniture.id),
        source: `furniture:${furniture.id}`,
        requires: Object.entries(work.qualities ?? {}).map(([quality, level]) => ({
          kind: 'quality',
          quality,
          level,
          excludeStation: furniture.id,
        })),
        consumes: [{ alternatives: [{ stock: selfStock, amount: ONE_RAT }] }],
        mints: computePieceTakeApartMints({
          registry,
          furnitureId: furniture.id,
          boarding: undefined,
          skillLevel: 0,
          handheldToolLevels: {},
          fittedIndex,
        }),
        selfSource: selfStock,
      }),
    );
  }
  for (const boarding of registry.boardings.values()) {
    const work = boarding.takeApart;
    if (!work) {
      continue;
    }
    const selfStock = placedStock(`boarding:${boarding.id}`);
    ops.push(
      makeOp({
        id: `boardingRemove:${boarding.id}`,
        kind: 'boardingRemove',
        origin: originOf('boardings', boarding.id),
        source: `boarding:${boarding.id}`,
        requires: Object.entries(work.qualities ?? {}).map(([quality, level]) => ({ kind: 'quality', quality, level })),
        consumes: [{ alternatives: [{ stock: selfStock, amount: ONE_RAT }] }],
        mints: computePieceTakeApartMints({
          registry,
          furnitureId: '',
          boarding: boarding.id,
          skillLevel: 0,
          handheldToolLevels: {},
          fittedIndex,
        }),
        selfSource: selfStock,
      }),
    );
  }
  ops.push(...buildFurnitureRuinOps(input, fittedIndex), ...buildFuelBurnOps(registry));
  return ops;
};

/** Burning is an end use of the fuel: it needs the heat source standing and something to light it, and mints nothing. */
const buildFuelBurnOps = (registry: Registry): Operation[] =>
  [...registry.furniture.values()].flatMap((furniture) => {
    const fuels = [...registry.items.values()].filter((item) => fitsFirebox(registry, furniture, item));
    return fuels.length === 0
      ? []
      : [
          makeOp({
            id: fuelBurnOpId(furniture.id),
            kind: 'fuelBurn',
            origin: originOf('furniture', furniture.id),
            source: `furniture:${furniture.id}`,
            requires: [{ kind: 'placed', type: furniture.id }, { kind: 'firestarter' }],
            consumes: [
              { alternatives: fuels.map((item) => ({ stock: itemStock(item.id, ZERO_INCLUSIVE), amount: ONE_RAT })) },
            ],
          }),
        ];
  });

/**
 * Felling takes a planted tree, never a block of wood, which content also builds with. Only the claimed generator
 * plants any, so another palette's trunk draws on no stock.
 */
const buildFellOps = (
  registry: Registry,
  { id, fell }: NonNullable<Registry['blocks'][number]>,
  fittedIndex?: FittedItemIndex,
): Operation[] =>
  fell && claimed(registry.siteGeneration, 'authoredSite')?.palette.trees.trunk === id
    ? TREE_SHAPES.map((shape) =>
        makeOp({
          id: `fell:${id}:${shape}`,
          kind: 'fell',
          origin: originOf('blocks', id),
          source: `block:${id}`,
          requires: Object.entries(fell.qualities).map(
            ([quality, level]): AtomicRequirement => ({ kind: 'quality', quality, level, via: 'handheld' }),
          ),
          consumes: [treeKind(), treeKind(shape)].map((kind) => ({
            alternatives: [{ stock: { dim: 'harvest', kind }, amount: ONE_RAT }],
          })),
          mints: fell.shapes[shape].outputs.flatMap(({ item, count }) => mintItems(registry, item, count, fittedIndex)),
        }),
      )
    : [];

/**
 * Digging takes one cell of ground the world made. The cell it takes is a standing block too, so what is dug cannot
 * also be broken. It asks no tool.
 */
const buildDigOps = (
  registry: Registry,
  { id, dig }: NonNullable<Registry['blocks'][number]>,
  fittedIndex?: FittedItemIndex,
): Operation[] =>
  dig
    ? [
        makeOp({
          id: `dig:${id}`,
          kind: 'dig',
          origin: originOf('blocks', id),
          source: `block:${id}`,
          consumes: [placedStock(`block:${id}`), { dim: 'harvest' as const, kind: groundKind(id) }].map((stock) => ({
            alternatives: [{ stock, amount: ONE_RAT }],
          })),
          mints: dig.outputs.flatMap(({ item, count }) => mintItems(registry, item, count, fittedIndex)),
        }),
      ]
    : [];

const buildOpsForBlock = (
  registry: Registry,
  block: NonNullable<Registry['blocks'][number]>,
  startFireStrengthByBlock?: ReadonlyMap<string, number>,
  fittedIndex?: FittedItemIndex,
): Operation[] => {
  const material = registry.blockMaterials.get(block.material);
  if (!material) {
    return [];
  }
  const ops: Operation[] = [];
  const origin = originOf('blocks', block.id);
  const source = `block:${block.id}`;
  const blockStock = placedStock(source);
  const consumes: OperationGroup[] = [{ alternatives: [{ stock: blockStock, amount: ONE_RAT }] }];

  ops.push(...buildFellOps(registry, block, fittedIndex), ...buildDigOps(registry, block, fittedIndex));
  const clearWork = rubbleClearWork(registry, block.id);
  if (clearWork?.outputs.length) {
    ops.push(
      makeOp({
        id: `rubbleClear:${block.id}`,
        kind: 'rubbleClear',
        origin,
        source,
        consumes,
        mints: clearWork.outputs.flatMap(({ item, count }) => mintItems(registry, item, count, fittedIndex)),
        selfSource: blockStock,
      }),
    );
  }
  if (block.solid && (material.breakable || material.crumblesUnderLoad)) {
    const mints = blockBreakYields(registry, block).flatMap(({ item, count }) =>
      mintItems(registry, item, count, fittedIndex),
    );
    const fallsTo = blockFallResult(registry, block);
    if ('block' in fallsTo && fallsTo.block !== block.id && registry.blockIds.has(fallsTo.block)) {
      mints.push({ stock: placedStock(`block:${fallsTo.block}`), amount: ONE_RAT });
    }
    if (mints.length > 0) {
      ops.push(
        makeOp({
          id: `blockBreak:${block.id}`,
          kind: 'blockBreak',
          origin,
          source,
          consumes,
          mints,
          selfSource: blockStock,
        }),
      );
    }
  }
  const burnTarget = material.flammability ? (block.burnsTo ?? material.flammability.burnsTo) : undefined;
  if (
    material.flammability &&
    burnTarget &&
    burnTarget !== block.id &&
    registry.blockIds.has(burnTarget) &&
    (startFireStrengthByBlock?.get(block.id) ?? 0) > material.flammability.ignitionStrength
  ) {
    ops.push(
      makeOp({
        id: `blockBurn:${block.id}`,
        kind: 'blockBurn',
        origin,
        source,
        consumes,
        mints: [{ stock: placedStock(`block:${burnTarget}`), amount: ONE_RAT }],
        selfSource: blockStock,
      }),
    );
  }
  return ops;
};

const lightAcceptsLiquid = (item: ItemDef, liquid: string): boolean => {
  const fuel = item.light?.liquidFuel;
  return Boolean(
    fuel &&
      fuel.microlitresPerGameSecond > 0 &&
      fuel.accepts.includes(liquid) &&
      item.vessel &&
      vesselAccepts(item.vessel, liquid),
  );
};

const distinctTankRequirement = (tank: FittedTankTransferHost, looseType: string): Requirement | undefined => {
  if (tank.itemType !== looseType) {
    return undefined;
  }
  return tank.playerFitted
    ? { kind: 'mayHaveTwo', type: looseType }
    : { kind: 'distinctLooseCopy', type: looseType, excludeRemovalOp: tank.excludeRemovalOp };
};

const buildVesselLiquidOps = (params: {
  registry: Registry;
  item: ItemDef;
  liquid: string;
  vessels: readonly ItemDef[];
  generatorsByLiquid?: ReadonlyMap<string, readonly string[]> | undefined;
  fittedTanks?: readonly FittedTankTransferHost[] | undefined;
}): Operation[] => {
  const { registry, item, liquid, vessels, generatorsByLiquid, fittedTanks } = params;
  const vessel = item.vessel!;
  const origin = originOf('items', item.id);
  const source = `item:${item.id}`;
  const passesFillerGate = Boolean(vessel.pour) && primaryActionForItemType(registry, item.id) === 'none';
  const empties = [{ vessel: item.id, credit: ONE_RAT }];
  const ops: Operation[] = [];

  if (lightAcceptsLiquid(item, liquid)) {
    ops.push(
      makeOp({
        id: `liquidBurn:${item.id}:${liquid}`,
        kind: 'liquidBurn',
        origin,
        source,
        requires: [{ kind: 'litLight', item: item.id }],
        consumes: [{ alternatives: [{ stock: liquidStock(liquid), amount: ONE_RAT }] }],
        empties,
        wholeRunEmptySpec: { vessel: item.id, liquid, consumesLiquid: true },
        liquidTransfer: { liquid, donorItem: item.id },
      }),
    );
  }
  const generators = generatorsByLiquid?.get(liquid);
  if (passesFillerGate && generators && generators.length > 0) {
    ops.push(
      makeOp({
        id: `generatorRefuel:${item.id}:${liquid}`,
        kind: 'generatorRefuel',
        origin,
        source,
        requires: [
          { kind: 'usable', type: item.id },
          { kind: 'liquid', liquid, as: 'transferable' },
          { anyOf: generators.map((type): AtomicRequirement => ({ kind: 'placed', type })) },
        ],
        consumes: [{ alternatives: [{ stock: liquidStock(liquid), amount: ONE_RAT }] }],
        empties,
        wholeRunEmptySpec: { vessel: item.id, liquid, consumesLiquid: true },
        liquidTransfer: { liquid, donorItem: item.id },
      }),
    );
  }
  if (vessel.pour) {
    const looseReceivers = vessels.filter((o) => vesselAccepts(o.vessel!, liquid)).map((o) => o.id);
    const receivers: AtomicRequirement[] = [
      ...looseReceivers.filter((id) => id !== item.id).map((id): AtomicRequirement => ({ kind: 'usable', type: id })),
      { kind: 'mayHaveTwo', type: item.id },
    ];
    ops.push(
      makeOp({
        id: `liquidPourLoose:${item.id}:${liquid}`,
        kind: 'liquidPour',
        origin,
        source,
        requires: [
          { kind: 'usable', type: item.id },
          { kind: 'liquid', liquid, as: 'transferable' },
          { anyOf: receivers },
        ],
        empties,
        wholeRunEmptySpec: { vessel: item.id, liquid, consumesLiquid: false },
        liquidTransfer: { liquid, donorItem: item.id, looseReceivers },
      }),
    );
  }
  if (passesFillerGate) {
    ops.push(...buildFillerPourOps(item, liquid, fittedTanks, empties));
  }
  return ops;
};

const partGroupReqs = (groups: readonly (readonly string[])[] | undefined): Requirement[] =>
  (groups ?? []).map((parts) => ({
    anyOf: parts.map((type): AtomicRequirement => ({ kind: 'present', type })),
  }));

const fillerReqsOf = (tank: FittedTankTransferHost): Requirement[] => [
  ...Object.entries(tank.fillerQualities ?? {}).map(
    ([quality, level]): AtomicRequirement => ({ kind: 'quality', quality, level }),
  ),
  ...partGroupReqs(tank.fillerRestorePartGroups),
];

const tankHostFitReqsOf = (tank: FittedTankTransferHost): Requirement[] => {
  if (!tank.playerFitted) {
    return [];
  }
  return [
    { kind: 'usable', type: tank.itemType },
    ...Object.entries(tank.fitQualities ?? {}).map(
      ([quality, level]): AtomicRequirement => ({
        kind: 'quality',
        quality,
        level,
      }),
    ),
    ...partGroupReqs(tank.requiredSupportGroups),
  ];
};

const buildFillerPourOps = (
  item: ItemDef,
  liquid: string,
  fittedTanks: readonly FittedTankTransferHost[] | undefined,
  empties: readonly EmptyingCredit[],
): Operation[] => {
  const ops: Operation[] = [];
  for (const tank of fittedTanks ?? []) {
    if (!vesselAccepts(tank, liquid)) {
      continue;
    }
    const distinctReq = distinctTankRequirement(tank, item.id);
    ops.push(
      makeOp({
        id: `liquidPourFiller:${item.id}:${tank.id}:${liquid}`,
        kind: 'liquidPour',
        origin: originOf('items', item.id),
        source: `item:${item.id}`,
        requires: [
          { kind: 'usable', type: item.id },
          { kind: 'liquid', liquid, as: 'transferable' },
          ...tankHostFitReqsOf(tank),
          ...fillerReqsOf(tank),
          ...(distinctReq ? [distinctReq] : []),
        ],
        empties,
        wholeRunEmptySpec: { vessel: item.id, liquid, consumesLiquid: false },
        liquidTransfer: { liquid, donorItem: item.id, ...(tank.playerFitted ? { receiverItem: tank.itemType } : {}) },
      }),
    );
  }
  return ops;
};

const buildSingleTankDrainOp = (
  tank: FittedTankTransferHost,
  receiver: ItemDef,
  liquid: string,
  baseReqs: readonly Requirement[],
): Operation => {
  const distinctReq = distinctTankRequirement(tank, receiver.id);
  const requires: Requirement[] = [
    { kind: 'usable', type: receiver.id },
    ...baseReqs,
    ...(distinctReq ? [distinctReq] : []),
  ];
  return makeOp({
    id: `liquidDrain:${tank.id}:${receiver.id}:${liquid}`,
    kind: 'liquidDrain',
    origin: originOf('items', tank.itemType),
    source: `tank:${tank.id}`,
    requires,
    empties: [{ vessel: tank.itemType, credit: ONE_RAT }],
    wholeRunEmptySpec: {
      vessel: tank.itemType,
      liquid,
      consumesLiquid: false,
      ...(tank.playerFitted
        ? {
            playerFitted: true,
            reusableAfterFit: tank.reusableAfterFit,
            removeQualities: tank.removeQualities,
          }
        : {}),
    },
    ...(tank.playerFitted ? {} : { unlocksDrawableLiquids: [liquid] }),
    liquidTransfer: { liquid, ...(tank.playerFitted ? { donorItem: tank.itemType } : {}), receiverItem: receiver.id },
  });
};

const buildTankDrainOpsForTank = (
  tank: FittedTankTransferHost,
  vessels: readonly ItemDef[],
  allLiquids: readonly string[],
): Operation[] => {
  const ops: Operation[] = [];
  const liquids = (tank.initialLiquids ?? allLiquids).filter((l) => vesselAccepts(tank, l));
  const baseReqs = [...tankHostFitReqsOf(tank), ...fillerReqsOf(tank)];
  for (const liquid of liquids) {
    for (const receiver of vessels) {
      if (receiver.vessel?.pour && vesselAccepts(receiver.vessel, liquid)) {
        ops.push(buildSingleTankDrainOp(tank, receiver, liquid, baseReqs));
      }
    }
  }
  return ops;
};

const safeActivity = (registry: Registry, skillId: string, activityId: string) => {
  const act = registry.skills.get(skillId)?.training?.activities?.[activityId];
  return act?.practice === undefined ? undefined : skillActivityPractice(registry, skillId, activityId);
};

const safeActivityRate = (registry: Registry, skillId: string, activityId: string) => {
  const act = registry.skills.get(skillId)?.training?.activities?.[activityId];
  return act?.practicePerSimSecond === undefined ? undefined : skillActivityPracticeRate(registry, skillId, activityId);
};

const triggerAward = (params: {
  registry: Registry;
  skillId: string;
  rawAmount: number;
  tier: number | undefined;
  finite?: boolean | undefined;
}): OperationAward => ({
  skill: params.skillId,
  from: 0,
  tier: params.tier ?? SKILL_LEVEL_MAX,
  rawAmount: params.rawAmount,
  gain: params.finite ? (ratFromNumber(params.rawAmount) ?? 'unbounded') : 'unbounded',
  via: params.registry.skills.get(params.skillId)?.waitingRecovery ? 'waiting' : 'awake',
});

export const compatibleAttachmentsForGun = (registry: Registry, gun: ItemDef): string[] => {
  const model = gun.model === undefined ? undefined : registry.models.get(gun.model);
  const slotIds = firearmSlotIds(registry, gun);
  const out: string[] = [];
  for (const item of registry.items.values()) {
    if (item.id === gun.id) {
      continue;
    }
    const attId = item.model === undefined ? undefined : registry.models.get(item.model)?.gun?.attachment?.id;
    const fits =
      (attId !== undefined && slotIds.some((slot) => isExportedSingleFit(model, slot, attId))) ||
      (slotIds.includes(SLING_SLOT) && item.sling !== undefined) ||
      (slotIds.includes(LIGHT_MOUNT_SLOT) &&
        item.lightMount?.kind === gun.lightMountSite?.kind &&
        item.lightMount !== undefined);
    if (fits) {
      out.push(item.id);
    }
  }
  return out;
};

const attachmentRepairEffectsForShot = (registry: Registry, gun: ItemDef): RepairOppEffects => {
  const compatible = compatibleAttachmentsForGun(registry, gun);
  if (compatible.length === 0) {
    return { mints: [], unlocksUnbounded: [] };
  }
  const mints: OperationMint[] = [];
  const unlocksUnbounded: string[] = [];
  for (const attId of compatible) {
    const wearPerShot = registry.items.get(attId)?.firearmAttachmentEffects?.wearPerShot ?? 0;
    if (wearPerShot <= 0) {
      continue;
    }
    const gap = ratFromNumber(wearPerShot);
    if (!gap) {
      continue;
    }
    const eff = gapRepairOpportunityEffects(registry, attId, gap);
    mints.push(...eff.mints);
    unlocksUnbounded.push(...eff.unlocksUnbounded);
  }
  return { mints, unlocksUnbounded };
};

const pushSimpleTrigger = (ops: Operation[], id: string, requires: Requirement[], award: OperationAward): void => {
  ops.push(
    makeOp({
      id,
      kind: 'trigger',
      origin: originOf('skills', id),
      source: `trigger:${id}`,
      requires,
      awards: [award],
    }),
  );
};

const buildSnipingTrigger = (
  registry: Registry,
  item: ItemDef,
  firearmsSkillId: string | undefined,
  ops: Operation[],
): void => {
  if (!isLongGun(item)) {
    return;
  }
  const sid = firearmSteadinessSkill(registry, item);
  if (!(sid && sid !== firearmsSkillId && registry.skills.has(sid))) {
    return;
  }
  const acq = safeActivity(registry, sid, 'acquisition');
  const ads = safeActivityRate(registry, sid, 'ads');
  const raw = acq?.practice ?? ads?.practicePerSecond ?? 0;
  if (raw > 0) {
    pushSimpleTrigger(
      ops,
      `trigger:sniping:${item.id}`,
      [{ kind: 'usable', type: item.id }],
      triggerAward({
        registry,
        skillId: sid,
        rawAmount: raw,
        tier: Math.max(acq?.tier ?? 0, ads?.tier ?? 0) || undefined,
      }),
    );
  }
};

const buildGunHandlingTriggers = (registry: Registry, item: ItemDef): Operation[] => {
  const ops: Operation[] = [];
  const gunReq: Requirement[] = [{ kind: 'usable', type: item.id }];
  const firearmsSkill = claimed(registry.skills, 'firearmsCombat');
  if (firearmsSkill) {
    const handling = safeActivity(registry, firearmsSkill.id, 'handling');
    if (handling && handling.practice > 0) {
      pushSimpleTrigger(
        ops,
        `trigger:firearm:handling:${item.id}`,
        gunReq,
        triggerAward({ registry, skillId: firearmsSkill.id, rawAmount: handling.practice, tier: handling.tier }),
      );
    }
    const readying = safeActivityRate(registry, firearmsSkill.id, 'readying');
    if (readying && readying.practicePerSecond > 0) {
      pushSimpleTrigger(
        ops,
        `trigger:firearm:readying:${item.id}`,
        gunReq,
        triggerAward({
          registry,
          skillId: firearmsSkill.id,
          rawAmount: readying.practicePerSecond,
          tier: readying.tier,
        }),
      );
    }
    const attAct = safeActivity(registry, firearmsSkill.id, 'attachment');
    const atts = attAct && attAct.practice > 0 ? compatibleAttachmentsForGun(registry, item) : [];
    if (attAct && atts.length > 0) {
      pushSimpleTrigger(
        ops,
        `trigger:firearm:attachment:${item.id}`,
        [...gunReq, { anyOf: atts.map((id) => ({ kind: 'present', type: id })) }],
        triggerAward({ registry, skillId: firearmsSkill.id, rawAmount: attAct.practice, tier: attAct.tier }),
      );
    }
  }
  buildSnipingTrigger(registry, item, firearmsSkill?.id, ops);
  return ops;
};

const appendGunShotOpsForSkill = (params: {
  input: OperationBuildInput;
  item: ItemDef;
  sid: string;
  gunReq: readonly Requirement[];
  roundGroup: OperationGroup;
  attEffects: RepairOppEffects;
  ops: Operation[];
}): void => {
  const { input, item, sid, gunReq, roundGroup, attEffects, ops } = params;
  const { registry } = input;
  const shot = safeActivity(registry, sid, 'shot');
  const shotAward =
    shot && shot.practice > 0
      ? triggerAward({ registry, skillId: sid, rawAmount: shot.practice, tier: shot.tier, finite: true })
      : undefined;
  const unboundedField =
    attEffects.unlocksUnbounded.length > 0 ? { unlocksUnboundedRepairOpps: attEffects.unlocksUnbounded } : {};
  if (shotAward) {
    const id = `trigger:shot:${item.id}:${sid}`;
    ops.push(
      makeOp({
        id,
        kind: 'trigger',
        origin: originOf('skills', id),
        source: `trigger:${id}`,
        requires: gunReq,
        consumes: [roundGroup],
        mints: attEffects.mints,
        awards: [shotAward],
        ...unboundedField,
      }),
    );
  }
  const hit = input.hasActorTarget ? safeActivity(registry, sid, 'hit') : undefined;
  if (hit && hit.practice > 0) {
    const id = `trigger:hit:${item.id}:${sid}`;
    const hitAward = triggerAward({ registry, skillId: sid, rawAmount: hit.practice, tier: hit.tier, finite: true });
    ops.push(
      makeOp({
        id,
        kind: 'trigger',
        origin: originOf('skills', id),
        source: `trigger:${id}`,
        requires: gunReq,
        consumes: [roundGroup],
        mints: attEffects.mints,
        awards: shotAward ? [shotAward, hitAward] : [hitAward],
        ...unboundedField,
      }),
    );
  }
};

const buildGunShotTriggers = (
  input: OperationBuildInput,
  item: ItemDef,
  ammoByCalibre: ReadonlyMap<string, readonly string[]>,
): Operation[] => {
  const { registry } = input;
  const calibre = firearmCalibreOf(registry, item);
  const rounds = calibre ? (ammoByCalibre.get(calibre) ?? []) : [];
  if (rounds.length === 0) {
    return [];
  }
  const gunReq: Requirement[] = [{ kind: 'usable', type: item.id }];
  const roundGroup: OperationGroup = {
    alternatives: rounds.map((roundId) => ({ stock: itemStock(roundId, ZERO_STRICT), amount: ONE_RAT })),
  };
  const attEffects = attachmentRepairEffectsForShot(registry, item);
  const ops: Operation[] = [];
  const skillIds = new Set(
    [false, true].map((s) => firearmShotPracticeSkill(registry, item, s)).filter((s): s is string => s !== undefined),
  );
  for (const sid of skillIds) {
    if (registry.skills.has(sid)) {
      appendGunShotOpsForSkill({ input, item, sid, gunReq, roundGroup, attEffects, ops });
    }
  }
  if (ops.length === 0 && (attEffects.mints.length > 0 || attEffects.unlocksUnbounded.length > 0)) {
    const id = `trigger:shotWear:${item.id}`;
    ops.push(
      makeOp({
        id,
        kind: 'trigger',
        origin: originOf('items', item.id),
        source: `trigger:${id}`,
        requires: gunReq,
        consumes: [roundGroup],
        mints: attEffects.mints,
        ...(attEffects.unlocksUnbounded.length > 0 ? { unlocksUnboundedRepairOpps: attEffects.unlocksUnbounded } : {}),
      }),
    );
  }
  return ops;
};

const buildMeleeContactTriggerOp = (input: OperationBuildInput, meleeSkillId: string): Operation | undefined => {
  const { registry } = input;
  const contactAct = safeActivity(registry, meleeSkillId, 'hit') ?? safeActivity(registry, meleeSkillId, 'contact');
  if (!contactAct || contactAct.practice <= 0) {
    return undefined;
  }
  const hasInitialTarget = Boolean(
    input.hasActorTarget || input.hasStrikablePiece || input.hasSolidTerrain || input.hasBashableTerrain,
  );
  const dynamicTargetReqs = hasInitialTarget
    ? []
    : [
        ...solidBlockPlacedReqs(registry),
        ...[...registry.furniture.keys()].map((type): AtomicRequirement => ({ kind: 'placed', type })),
      ];
  if (!hasInitialTarget && dynamicTargetReqs.length === 0) {
    return undefined;
  }
  const hasUnarmed = claimed(registry.meleeClasses, 'unarmed') !== undefined;
  const weapons: AtomicRequirement[] = [...registry.items.values()]
    .filter((i) => i.weapon?.melee !== undefined)
    .map((i) => ({ kind: 'usable', type: i.id }));
  if (!hasUnarmed && weapons.length === 0) {
    return undefined;
  }
  const id = 'trigger:meleeContact';
  return makeOp({
    id,
    kind: 'trigger',
    origin: originOf('skills', id),
    source: `trigger:${id}`,
    requires: [
      ...(hasUnarmed ? [] : [{ anyOf: weapons }]),
      ...(hasInitialTarget ? [] : [{ anyOf: dynamicTargetReqs }]),
    ],
    awards: [triggerAward({ registry, skillId: meleeSkillId, rawAmount: contactAct.practice, tier: contactAct.tier })],
  });
};

const buildMeleeTriggerOps = (input: OperationBuildInput): Operation[] => {
  const { registry } = input;
  const meleeSkill = claimed(registry.skills, 'meleeCombat');
  if (!meleeSkill) {
    return [];
  }
  const ops: Operation[] = [];
  const contactOp = buildMeleeContactTriggerOp(input, meleeSkill.id);
  if (contactOp) {
    ops.push(contactOp);
  }
  const blockAct = safeActivity(registry, meleeSkill.id, 'block');
  if (input.hasHostileGuardableStrike && blockAct && blockAct.practice > 0 && (input.maxGuardableDamage ?? 1) > 0) {
    const id = 'trigger:meleeBlock';
    ops.push(
      makeOp({
        id,
        kind: 'trigger',
        origin: originOf('skills', id),
        source: `trigger:${id}`,
        awards: [
          triggerAward({
            registry,
            skillId: meleeSkill.id,
            rawAmount: blockAct.practice * (input.maxGuardableDamage ?? 1),
            tier: blockAct.tier,
          }),
        ],
      }),
    );
  }
  return ops;
};

const buildPracticeTriggerOps = (input: OperationBuildInput): Operation[] => {
  const { registry } = input;
  const ops: Operation[] = [];
  const invSkill = claimed(registry.skills, 'inventoryManagement');
  const invAct = invSkill ? safeActivity(registry, invSkill.id, 'handling') : undefined;
  if (invSkill && invAct && invAct.practice > 0 && registry.items.size > 0) {
    const id = 'trigger:inventoryHandling';
    const anyItem: AtomicRequirement[] = [...registry.items.keys()].map((type) => ({ kind: 'present', type }));
    ops.push(
      makeOp({
        id,
        kind: 'trigger',
        origin: originOf('skills', id),
        source: `trigger:${id}`,
        requires: [{ anyOf: anyItem }],
        awards: [triggerAward({ registry, skillId: invSkill.id, rawAmount: invAct.practice, tier: invAct.tier })],
      }),
    );
  }
  ops.push(...buildMeleeTriggerOps(input));
  const ammoByCalibre = new Map<string, string[]>();
  for (const item of registry.items.values()) {
    if (item.ammo?.calibre) {
      const list = ammoByCalibre.get(item.ammo.calibre) ?? [];
      list.push(item.id);
      ammoByCalibre.set(item.ammo.calibre, list);
    }
  }
  for (const item of registry.items.values()) {
    if (item.firearm) {
      ops.push(...buildGunHandlingTriggers(registry, item), ...buildGunShotTriggers(input, item, ammoByCalibre));
    }
  }
  return ops;
};

const buildAllLiquidOps = (
  input: OperationBuildInput,
  vessels: readonly ItemDef[],
  allLiquids: readonly string[],
): Operation[] => {
  const ops: Operation[] = [];
  for (const vessel of vessels) {
    for (const liquid of allLiquids) {
      if (vesselAccepts(vessel.vessel!, liquid)) {
        ops.push(
          ...buildVesselLiquidOps({
            registry: input.registry,
            item: vessel,
            liquid,
            vessels,
            generatorsByLiquid: input.generatorsByLiquid,
            fittedTanks: input.fittedTanks,
          }),
        );
      }
    }
  }
  for (const tank of input.fittedTanks ?? []) {
    ops.push(...buildTankDrainOpsForTank(tank, vessels, allLiquids));
  }
  return ops;
};

/**
 * Filling a held vessel from a block's liquid, one operation for each vessel that can: it repeats for ever, but only
 * where the block stands and that vessel is usable, so no liquid exists without both.
 */
const buildCollectOps = (
  registry: Registry,
  block: NonNullable<Registry['blocks'][number]>,
  vessels: readonly ItemDef[],
): Operation[] => {
  const liquid = block.collectsLiquid;
  if (liquid === undefined) {
    return [];
  }
  return vessels
    .filter((vessel) => fillsWith(registry, vessel.id, liquid))
    .map((vessel) =>
      makeOp({
        id: `liquidCollect:${block.id}:${vessel.id}`,
        kind: 'liquidCollect',
        origin: originOf('blocks', block.id),
        source: `block:${block.id}`,
        requires: [
          { kind: 'placed', type: `block:${block.id}` },
          { kind: 'usable', type: vessel.id },
        ],
        mints: [{ stock: liquidStock(liquid), amount: intRat(vessel.vessel!.pour!.incrementMicrolitres) }],
        liquidTransfer: { liquid, receiverItem: vessel.id },
      }),
    );
};

export const buildOperations = (input: OperationBuildInput): Operation[] => {
  const { registry, withoutSources } = input;
  const fittedIndex = input.fittedIndex ?? createFittedItemIndex(registry);
  const allowBooks = input.allowBooks ?? true;
  const booksByRecipe = getBooksByRecipe(registry);
  const vessels = [...registry.items.values()].filter((i) => i.vessel !== undefined);
  const allLiquids = [...registry.liquids.keys()].sort(compareCodeUnits);
  const embeddedByItem = collectEmbeddedLiquids(registry, input.embeddedLiquidsByItem);
  const ops: Operation[] = [];

  for (const recipe of registry.recipes.values()) {
    if (!input.recipeIds || input.recipeIds.has(recipe.id)) {
      ops.push(...buildRecipeOps({ registry, recipe, booksByRecipe, allowBooks, fittedIndex }));
    }
  }
  for (const item of registry.items.values()) {
    ops.push(
      ...buildItemRecoveryAndUnpackOps({ registry, item, embedded: embeddedByItem.get(item.id), vessels, fittedIndex }),
    );
  }
  ops.push(...buildFurnitureAndBoardingOps(input, fittedIndex));
  for (const block of registry.blocks) {
    if (block) {
      ops.push(
        ...buildOpsForBlock(registry, block, input.startFireStrengthByBlock, fittedIndex),
        ...buildCollectOps(registry, block, vessels),
      );
    }
  }
  ops.push(
    ...buildAllLiquidOps(input, vessels, allLiquids),
    ...buildPracticeTriggerOps(input),
    ...(input.extraOperations ?? []),
  );

  return withoutSources?.size ? ops.filter((op) => !(withoutSources.has(op.source) || withoutSources.has(op.id))) : ops;
};
