// Monotonic forward skill progression solver shared across all roles using runtime `Character` rules:
// preserves real tier caps, excess-practice discard, waiting-recovery conversion, separate firearm
// shot/hit tiers, repair target/damage bounds, mutually exclusive furniture/housing conversions,
// aggregated repeated component requirements, and finite multi-step derivation chains.

import { claimed } from './capabilities.ts';
import { Character, practiceForNextLevel, skillEffectLevel } from './character.ts';
import type { RecipeDef, Registry } from './content.ts';
import { disassemblyLiquidOutputs, disassemblyOutputs, pieceDisassemblyOutputs } from './disassembly.ts';
import { damageAtCondition, repairCeiling } from './items.ts';
import { modified } from './modifiers.ts';
import { type StaticReachabilityIndex, spentCaseId, vehicleFittingPlan } from './reachabilityIndex.ts';
import type { WorldSources } from './reachabilityWorld.ts';
import { SKILL_LEVEL_MAX, SKILL_LEVEL_MIN } from './skillLevels.ts';
import { craftingActivityTier } from './skillTraining.ts';
import { gameSecondsToMinutes } from './time.ts';

const MAX_FINITE_STOCK = 1_000_000;
const MAX_LIQUID_STOCK = 1_000_000_000_000;
const MAX_DEMAND_DEPTH = 4;
const MAX_WAITING_SLEEP_CYCLES = 32;
const EPSILON = 1e-9;

const FURN_REM_PREFIX = '~furn-rem:';
const FURN_FIXED_PREFIX = '~furn-fixed:';
const BOARDING_PREFIX = '~boarding:';
const SLOT_PREFIX = '~slot:';
const VEHICLE_PREFIX = '~veh:';

const isNonBodyDoor = (def: { readonly door?: unknown; readonly shape?: unknown; readonly container?: unknown }) =>
  Boolean(def.door && !(def.shape && def.container));

export const isRepairRecipe = (recipe: RecipeDef): boolean =>
  recipe.kind === 'repair' || recipe.activation === 'sharpen';

export const safeRepairCeiling = (registry: Registry, recipe: RecipeDef): number =>
  claimed(registry.inventory, 'player') === undefined ? 1 : repairCeiling(registry, recipe);

export interface RepairTargetState {
  readonly items: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
}

/**
 * Checks that a repair recipe declares `recipe.repair` and its target item, entity, or block is reachable
 * (mirroring runtime repair admission in `packages/engine/src/core/craftWork.ts`).
 */
export const repairTargetReachable = (
  registry: Registry,
  world: WorldSources,
  state: RepairTargetState,
  recipe: RecipeDef,
): boolean => {
  if (!recipe.repair) {
    return false;
  }
  if (recipe.repair.entity !== undefined) {
    const def = registry.furniture.get(recipe.repair.entity);
    return Boolean(
      def &&
        def.breach.durability > 0 &&
        (world.placedFurniture.has(recipe.repair.entity) || state.craftableEntities.has(recipe.repair.entity)),
    );
  }
  if (recipe.repair.block !== undefined) {
    const blockIdx = registry.blockIds.get(recipe.repair.block);
    const block = blockIdx === undefined ? undefined : registry.blocks[blockIdx];
    const material = block?.solid ? registry.blockMaterials.get(block.material) : undefined;
    return Boolean(
      material?.breakable &&
        (world.placedBlocks.has(recipe.repair.block) || state.craftableBlocks.has(recipe.repair.block)),
    );
  }
  return 'item' in recipe.result && state.items.has(recipe.result.item);
};

const hasRecurringAttachmentWear = (
  index: StaticReachabilityIndex,
  reachableItems: ReadonlySet<string>,
  replenishingItems: ReadonlySet<string>,
  itemId: string,
): boolean => {
  const hosts = index.firearmsAcceptingAttachment.get(itemId) ?? [];
  return hosts.some((gun) => {
    if (!reachableItems.has(gun)) {
      return false;
    }
    const calibre = index.firearmCalibre.get(gun);
    return (
      calibre !== undefined && (index.ammoByCalibre.get(calibre) ?? []).some((ammo) => replenishingItems.has(ammo))
    );
  });
};

export const hasRecurringRepairWear = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): boolean => {
  const { index, world, state, replenishingItems, recipe } = params;
  const { registry } = index;
  if (!repairTargetReachable(registry, world, state, recipe)) {
    return false;
  }
  if (recipe.repair?.entity !== undefined) {
    return world.hasHostileActors;
  }
  if (recipe.repair?.block !== undefined) {
    return world.hasHostileActors;
  }
  if (!('item' in recipe.result)) {
    return false;
  }
  const itemId = recipe.result.item;
  if (!state.items.has(itemId)) {
    return false;
  }
  const def = registry.items.get(itemId);
  if (!def) {
    return false;
  }
  if ((def.weapon?.melee.wearPerHit ?? 0) > 0 && (world.hasActors || world.hasSolidWorld)) {
    return true;
  }
  if ((def.wearable?.wearPerDamage ?? 0) > 0 && world.hasHostileActors) {
    return true;
  }
  if ((def.firearmAttachmentEffects?.wearPerShot ?? 0) > 0) {
    return hasRecurringAttachmentWear(index, state.items, replenishingItems, def.id);
  }
  return false;
};

/**
 * Checks whether a repair recipe has either a realizable recurring wear path OR existing finite damaged
 * target stock below the recipe's repair ceiling.
 */
export const repairHasDamageOrWearPath = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): boolean => {
  const { index, world, state, recipe } = params;
  if (!repairTargetReachable(index.registry, world, state, recipe)) {
    return false;
  }
  if (hasRecurringRepairWear(params)) {
    return true;
  }
  const ceiling = safeRepairCeiling(index.registry, recipe);
  if (recipe.repair?.entity !== undefined) {
    const def = index.registry.furniture.get(recipe.repair.entity);
    return Boolean(
      def &&
        (world.damagedFurnitureCounts.get(recipe.repair.entity) ?? 0) > 0 &&
        damageAtCondition(ceiling, def.breach.durability) < def.breach.durability,
    );
  }
  if (recipe.repair?.block !== undefined) {
    return false;
  }
  if (!('item' in recipe.result)) {
    return false;
  }
  const damaged = world.damagedItemCaps.get(recipe.result.item);
  return damaged !== undefined && damaged.count > 0 && damaged.minCondition < ceiling;
};

export interface SkillClosureView {
  readonly items: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly cartridges: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly skills: Map<string, number>;
  readonly recoveryQualitiesMet: (
    qualities: Readonly<Record<string, number>> | undefined,
    exclude?: { readonly item?: string; readonly furniture?: string },
  ) => boolean;
  readonly handheldLevelForModifier: (quality: string, excludeItem?: string) => number;
  readonly hasFillableVesselFor: (liquid: string) => boolean;
  readonly hasMultipleCopies: (itemId: string) => boolean;
}

interface PracticeAward {
  readonly role: string;
  readonly amount: number;
  readonly tier: number;
}

interface DamagedItemSlot {
  count: number;
  condition: number;
}

interface DamagedFurnitureSlot {
  count: number;
  damage: number;
  durability: number;
}

interface EmbeddedLiquidEntry {
  readonly item: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly burnShare: number;
  consumed: boolean;
}

interface MutableFinitePool {
  readonly stock: Map<string, number>;
  readonly liquids: Map<string, number>;
  readonly damagedItems: Map<string, DamagedItemSlot[]>;
  readonly damagedFurniture: Map<string, DamagedFurnitureSlot[]>;
  readonly embeddedLiquids: EmbeddedLiquidEntry[];
}

const cloneFinitePool = (pool: MutableFinitePool): MutableFinitePool => ({
  stock: new Map(pool.stock),
  liquids: new Map(pool.liquids),
  damagedItems: new Map([...pool.damagedItems].map(([k, list]) => [k, list.map((s) => ({ ...s }))])),
  damagedFurniture: new Map([...pool.damagedFurniture].map(([k, list]) => [k, list.map((s) => ({ ...s }))])),
  embeddedLiquids: pool.embeddedLiquids.map((e) => ({ ...e })),
});

const addStock = (map: Map<string, number>, key: string, delta: number, cap = MAX_FINITE_STOCK): void => {
  if (delta <= 0) {
    return;
  }
  const current = map.get(key) ?? 0;
  if (current === Number.POSITIVE_INFINITY) {
    return;
  }
  map.set(key, delta === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(cap, current + delta));
};

const spendStock = (map: Map<string, number>, key: string, amount: number): boolean => {
  if (amount <= 0) {
    return true;
  }
  const current = map.get(key) ?? 0;
  if (current === Number.POSITIVE_INFINITY) {
    return true;
  }
  if (current < amount) {
    return false;
  }
  map.set(key, current - amount);
  return true;
};

interface AggregatedInputs {
  readonly items: ReadonlyMap<string, number>;
  readonly liquids: ReadonlyMap<string, number>;
}

type GroupChoice =
  | { readonly kind: 'free' }
  | { readonly kind: 'item'; readonly id: string; readonly count: number }
  | { readonly kind: 'liquid'; readonly id: string; readonly volume: number };

const buildGroupOptions = (
  group: RecipeDef['components'][number],
  replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  pool: MutableFinitePool,
  state: SkillClosureView,
): readonly GroupChoice[] => {
  const hasFree = group.some((alt) =>
    'item' in alt ? replenishing.items.has(alt.item) : replenishing.liquids.has(alt.liquid),
  );
  if (hasFree) {
    return [{ kind: 'free' }];
  }
  const opts: Exclude<GroupChoice, { readonly kind: 'free' }>[] = [];
  for (const alt of group) {
    if ('item' in alt && state.items.has(alt.item)) {
      opts.push({ kind: 'item', id: alt.item, count: alt.count });
    } else if ('liquid' in alt && state.filledLiquids.has(alt.liquid)) {
      opts.push({ kind: 'liquid', id: alt.liquid, volume: alt.volumeMicrolitres });
    }
  }
  opts.sort((a, b) => {
    const aHave =
      a.kind === 'item' ? (pool.stock.get(a.id) ?? 0) >= a.count : (pool.liquids.get(a.id) ?? 0) >= a.volume;
    const bHave =
      b.kind === 'item' ? (pool.stock.get(b.id) ?? 0) >= b.count : (pool.liquids.get(b.id) ?? 0) >= b.volume;
    return Number(bHave) - Number(aHave);
  });
  return opts.slice(0, 3);
};

const adjustCountMap = (map: Map<string, number>, key: string, delta: number): void => {
  const next = (map.get(key) ?? 0) + delta;
  if (next <= 0) {
    map.delete(key);
  } else {
    map.set(key, next);
  }
};

/**
 * Picks a satisfiable combination of alternatives across a recipe's component groups, aggregating repeated
 * identical items and liquids into single summed demands so `[[x, 1], [x, 1]]` requires `x: 2`.
 */
const aggregateRecipeInputs = (
  recipe: RecipeDef,
  replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  pool: MutableFinitePool,
  state: SkillClosureView,
): AggregatedInputs[] => {
  const groupChoices: (readonly GroupChoice[])[] = [];
  for (const group of recipe.components) {
    const opts = buildGroupOptions(group, replenishing, pool, state);
    if (opts.length === 0) {
      return [];
    }
    groupChoices.push(opts);
  }

  const results: AggregatedInputs[] = [];
  const items = new Map<string, number>();
  const liquids = new Map<string, number>();

  const combine = (idx: number) => {
    if (results.length >= 8) {
      return;
    }
    if (idx === groupChoices.length) {
      results.push({ items: new Map(items), liquids: new Map(liquids) });
      return;
    }
    for (const choice of groupChoices[idx]!) {
      if (choice.kind === 'item') {
        adjustCountMap(items, choice.id, choice.count);
        combine(idx + 1);
        adjustCountMap(items, choice.id, -choice.count);
      } else if (choice.kind === 'liquid') {
        adjustCountMap(liquids, choice.id, choice.volume);
        combine(idx + 1);
        adjustCountMap(liquids, choice.id, -choice.volume);
      } else {
        combine(idx + 1);
      }
    }
  };
  combine(0);
  return results;
};

const recipeAwardsFor = (registry: Registry, recipe: RecipeDef): PracticeAward[] => {
  const amount = gameSecondsToMinutes(recipe.timeGameMinutes);
  const awards: PracticeAward[] = [];
  for (const [role, reqLevel] of Object.entries(recipe.skills)) {
    const provider = claimed(registry.skills, role);
    if (!provider) {
      continue;
    }
    const tier = craftingActivityTier(reqLevel, provider.training?.craftingTierOffset ?? 1);
    awards.push({ role, amount, tier });
  }
  return awards;
};

interface ProducerTables {
  readonly itemProducers: Map<string, ProducerAction[]>;
  readonly liquidProducers: Map<string, ProducerAction[]>;
}

type ProducerAction =
  | {
      readonly kind: 'furnTakeApart';
      readonly furniture: string;
      readonly outputs: readonly { readonly item: string; readonly count: number }[];
    }
  | {
      readonly kind: 'furnRuin';
      readonly furniture: string;
      readonly outputs: readonly { readonly item: string; readonly count: number }[];
    }
  | {
      readonly kind: 'boardingTakeApart';
      readonly boarding: string;
      readonly outputs: readonly { readonly item: string; readonly count: number }[];
    }
  | { readonly kind: 'housingSlot'; readonly token: string; readonly item: string }
  | { readonly kind: 'vehiclePeel'; readonly token: string; readonly item: string }
  | { readonly kind: 'itemUnpack'; readonly source: string; readonly item: string; readonly count: number }
  | {
      readonly kind: 'itemSalvage';
      readonly source: string;
      readonly outputs: readonly { readonly item: string; readonly count: number }[];
    }
  | {
      readonly kind: 'itemDisassembly';
      readonly source: string;
      readonly outputs: readonly { readonly item: string; readonly count: number }[];
    }
  | { readonly kind: 'itemServingEmpty'; readonly source: string; readonly item: string }
  | { readonly kind: 'craftRecipe'; readonly recipe: RecipeDef };

const pushProducer = (map: Map<string, ProducerAction[]>, key: string, action: ProducerAction): void => {
  const list = map.get(key);
  if (list) {
    list.push(action);
  } else {
    map.set(key, [action]);
  }
};

const canPeelFitting = (
  plan: ReturnType<typeof vehicleFittingPlan>,
  fitting: ReturnType<typeof vehicleFittingPlan>[number],
  peeled: ReadonlySet<string>,
  state: SkillClosureView,
): boolean => {
  if (peeled.has(fitting.id) || !fitting.removable) {
    return false;
  }
  if (plan.some((other) => !peeled.has(other.id) && other.supportedBy.includes(fitting.id))) {
    return false;
  }
  return fitting.qualities.length === 0 || state.recoveryQualitiesMet(Object.fromEntries(fitting.qualities));
};

const addVehiclePeelProducers = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: SkillClosureView,
  itemProducers: Map<string, ProducerAction[]>,
): void => {
  for (const [vIdx, vehicle] of world.vehicles.entries()) {
    const plan = vehicleFittingPlan(index.registry, vehicle.blueprint, vehicle.removed);
    const peeled = new Set<string>();
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const fitting of plan) {
        if (!canPeelFitting(plan, fitting, peeled, state)) {
          continue;
        }
        peeled.add(fitting.id);
        pushProducer(itemProducers, fitting.part, {
          kind: 'vehiclePeel',
          token: `${VEHICLE_PREFIX}${vIdx}:${fitting.id}`,
          item: fitting.part,
        });
        progressed = true;
      }
    }
  }
};

const yieldToolLevelsFor = (
  state: SkillClosureView,
  yields: readonly { readonly toolModifier?: { readonly quality: string } | undefined }[],
): Record<string, number> => {
  const toolLevels: Record<string, number> = {};
  for (const row of yields) {
    if (row.toolModifier) {
      toolLevels[row.toolModifier.quality] = state.handheldLevelForModifier(row.toolModifier.quality);
    }
  }
  return toolLevels;
};

const addFurnitureRuinProducers = (
  furnitureId: string,
  def: NonNullable<ReturnType<Registry['furniture']['get']>>,
  itemProducers: Map<string, ProducerAction[]>,
): void => {
  const ruinOutputs: { item: string; count: number }[] = [];
  if (!isNonBodyDoor(def) && def.ruin) {
    for (const drop of def.ruin.debris) {
      ruinOutputs.push({ item: drop.item, count: drop.count });
    }
  }
  if (def.window) {
    ruinOutputs.push({ item: def.window.shards.item, count: def.window.shards.count });
  }
  if (ruinOutputs.length === 0) {
    return;
  }
  const action: ProducerAction = { kind: 'furnRuin', furniture: furnitureId, outputs: ruinOutputs };
  for (const out of ruinOutputs) {
    pushProducer(itemProducers, out.item, action);
  }
};

const addFurnitureTakeApartProducers = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: SkillClosureView;
  readonly furnitureId: string;
  readonly def: NonNullable<ReturnType<Registry['furniture']['get']>>;
  readonly itemProducers: Map<string, ProducerAction[]>;
}): void => {
  const { index, world, state, furnitureId, def, itemProducers } = params;
  const yieldWork = def.takeApart?.yield;
  if (!yieldWork) {
    return;
  }
  const copies =
    (world.placedFurnitureCounts.get(furnitureId) ?? 0) + (state.craftableEntities.has(furnitureId) ? 1 : 0);
  if (!state.recoveryQualitiesMet(yieldWork.qualities, copies >= 2 ? undefined : { furniture: furnitureId })) {
    return;
  }
  const skillLevel = claimed(index.registry.skills, yieldWork.skill)
    ? (state.skills.get(yieldWork.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const outputs = pieceDisassemblyOutputs(yieldWork, skillLevel, yieldToolLevelsFor(state, yieldWork.yields));
  if (outputs.length === 0) {
    return;
  }
  const action: ProducerAction = { kind: 'furnTakeApart', furniture: furnitureId, outputs };
  for (const out of outputs) {
    pushProducer(itemProducers, out.item, action);
  }
};

const addFurnitureHousingProducers = (
  index: StaticReachabilityIndex,
  state: SkillClosureView,
  furnitureId: string,
  itemProducers: Map<string, ProducerAction[]>,
): void => {
  const blueprint = index.partBlueprintByFurniture.get(furnitureId);
  const among = blueprint?.failure?.among ?? [];
  for (const slot of blueprint?.slots ?? []) {
    const skillsOk = Object.entries(slot.service.skills).every(
      ([role, level]) => !claimed(index.registry.skills, role) || (state.skills.get(role) ?? 0) >= level,
    );
    if (!(skillsOk && state.recoveryQualitiesMet(slot.service.qualities))) {
      continue;
    }
    const token = `${SLOT_PREFIX}${furnitureId}:${slot.id}`;
    if (slot.initial && !(among.length === 1 && among[0] === slot.id)) {
      pushProducer(itemProducers, slot.initial.item, { kind: 'housingSlot', token, item: slot.initial.item });
    }
    if (slot.failed) {
      pushProducer(itemProducers, slot.failed.item, { kind: 'housingSlot', token, item: slot.failed.item });
    }
  }
};

const addFurnitureProducers = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: SkillClosureView,
  itemProducers: Map<string, ProducerAction[]>,
): void => {
  for (const furnitureId of world.placedFurniture) {
    const def = index.registry.furniture.get(furnitureId);
    if (!def) {
      continue;
    }
    addFurnitureRuinProducers(furnitureId, def, itemProducers);
    addFurnitureTakeApartProducers({ index, world, state, furnitureId, def, itemProducers });
    addFurnitureHousingProducers(index, state, furnitureId, itemProducers);
  }
};

const registerFillableLiquidAction = (
  state: SkillClosureView,
  liquidProducers: Map<string, ProducerAction[]>,
  action: ProducerAction,
): void => {
  for (const liquid of state.filledLiquids) {
    if (state.hasFillableVesselFor(liquid)) {
      pushProducer(liquidProducers, liquid, action);
    }
  }
};

const addItemSalvageProducers = (
  state: SkillClosureView,
  itemId: string,
  def: NonNullable<ReturnType<Registry['items']['get']>>,
  tables: ProducerTables,
): void => {
  if (!def.salvage || def.salvage.length === 0) {
    return;
  }
  const action: ProducerAction = { kind: 'itemSalvage', source: itemId, outputs: def.salvage };
  for (const out of def.salvage) {
    pushProducer(tables.itemProducers, out.item, action);
  }
  if (def.salvageLiquidRecovery) {
    registerFillableLiquidAction(state, tables.liquidProducers, action);
  }
};

const addItemDisassemblyProducers = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly itemId: string;
  readonly def: NonNullable<ReturnType<Registry['items']['get']>>;
  readonly tables: ProducerTables;
}): void => {
  const { index, state, itemId, def, tables } = params;
  const excludeItem = state.hasMultipleCopies(itemId) ? undefined : itemId;
  if (
    !(
      def.disassembly &&
      state.recoveryQualitiesMet(
        def.disassembly.qualities,
        excludeItem === undefined ? undefined : { item: excludeItem },
      )
    )
  ) {
    return;
  }
  const skillLevel = claimed(index.registry.skills, def.disassembly.skill)
    ? (state.skills.get(def.disassembly.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const outputs = disassemblyOutputs(
    def,
    skillLevel,
    (q) => state.handheldLevelForModifier(q, excludeItem),
    'disassembly',
  );
  if (outputs.length === 0) {
    return;
  }
  const action: ProducerAction = { kind: 'itemDisassembly', source: itemId, outputs };
  for (const out of outputs) {
    pushProducer(tables.itemProducers, out.item, action);
  }
  if (def.disassembly.liquidRecovery) {
    registerFillableLiquidAction(state, tables.liquidProducers, action);
  }
};

const addItemProducers = (index: StaticReachabilityIndex, state: SkillClosureView, tables: ProducerTables): void => {
  for (const itemId of state.items) {
    const def = index.registry.items.get(itemId);
    if (!def) {
      continue;
    }
    if (def.serving?.empty !== undefined) {
      pushProducer(tables.itemProducers, def.serving.empty, {
        kind: 'itemServingEmpty',
        source: itemId,
        item: def.serving.empty,
      });
    }
    if (def.unpack && state.recoveryQualitiesMet(def.unpack.qualities, { item: itemId })) {
      pushProducer(tables.itemProducers, def.unpack.item, {
        kind: 'itemUnpack',
        source: itemId,
        item: def.unpack.item,
        count: def.unpack.count,
      });
    }
    addItemSalvageProducers(state, itemId, def, tables);
    addItemDisassemblyProducers({ index, state, itemId, def, tables });
  }
};

const addBoardingProducers = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: SkillClosureView,
  itemProducers: Map<string, ProducerAction[]>,
): void => {
  for (const boardingId of world.placedBoardings) {
    const work = index.registry.boardings.get(boardingId)?.takeApart;
    if (!(work && state.recoveryQualitiesMet(work.qualities))) {
      continue;
    }
    const skillLevel = claimed(index.registry.skills, work.skill)
      ? (state.skills.get(work.skill) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
    const outputs = pieceDisassemblyOutputs(work, skillLevel, yieldToolLevelsFor(state, work.yields));
    if (outputs.length === 0) {
      continue;
    }
    const action: ProducerAction = { kind: 'boardingTakeApart', boarding: boardingId, outputs };
    for (const out of outputs) {
      pushProducer(itemProducers, out.item, action);
    }
  }
};

const buildProducerTables = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: SkillClosureView,
  executableRecipes: readonly RecipeDef[],
): ProducerTables => {
  const tables: ProducerTables = { itemProducers: new Map(), liquidProducers: new Map() };
  addFurnitureProducers(index, world, state, tables.itemProducers);
  addBoardingProducers(index, world, state, tables.itemProducers);
  addVehiclePeelProducers(index, world, state, tables.itemProducers);
  addItemProducers(index, state, tables);

  for (const recipe of executableRecipes) {
    if (isRepairRecipe(recipe) || !('item' in recipe.result)) {
      continue;
    }
    const action: ProducerAction = { kind: 'craftRecipe', recipe };
    pushProducer(tables.itemProducers, recipe.result.item, action);
    const liquid = index.initialLiquidByVessel.get(recipe.result.item);
    if (liquid !== undefined) {
      pushProducer(tables.liquidProducers, liquid, action);
    }
  }
  return tables;
};

const recoverEmbeddedLiquidsForItem = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly state: SkillClosureView;
  readonly itemId: string;
  readonly operation: 'disassembly' | 'salvage';
}): void => {
  const { index, pool, state, itemId, operation } = params;
  const def = index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  const hasRecovery =
    operation === 'disassembly' ? Boolean(def.disassembly?.liquidRecovery) : Boolean(def.salvageLiquidRecovery);
  if (!hasRecovery) {
    return;
  }
  const entry = pool.embeddedLiquids.find((e) => !e.consumed && e.item === itemId);
  if (!entry) {
    return;
  }
  const role = operation === 'disassembly' ? def.disassembly?.skill : def.salvageLiquidRecovery?.skill;
  const skillLevel =
    role !== undefined && claimed(index.registry.skills, role)
      ? (state.skills.get(role) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
  const excludeItem = state.hasMultipleCopies(itemId) ? undefined : itemId;
  const burnTime = def.light?.burnTimeGameHours;
  const syntheticItem = {
    uid: 0,
    type: itemId,
    count: 1,
    condition: 1,
    craftedLiquids: [{ liquid: entry.liquid, volumeMicrolitres: entry.volumeMicrolitres }],
    ...(burnTime === undefined || entry.burnShare >= 1
      ? {}
      : { burnRemainingGameSeconds: burnTime * 3600 * entry.burnShare }),
  };
  const outputs = disassemblyLiquidOutputs(index.registry, syntheticItem, skillLevel, {
    toolLevel: (q) => state.handheldLevelForModifier(q, excludeItem),
    operation,
  });
  entry.consumed = true;
  for (const out of outputs) {
    if (out.volumeMicrolitres > 0 && state.hasFillableVesselFor(out.liquid)) {
      addStock(pool.liquids, out.liquid, out.volumeMicrolitres, MAX_LIQUID_STOCK);
    }
  }
};

const creditOutputList = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  outputs: readonly { readonly item: string; readonly count: number }[],
): number => {
  for (const out of outputs) {
    creditCraftOutputToPool(index, pool, out.item, out.count);
  }
  return 1;
};

const creditCraftOutputToPool = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  itemId: string,
  count: number,
): void => {
  addStock(pool.stock, itemId, count);
  const def = index.registry.items.get(itemId);
  const vessel = def?.vessel;
  if (vessel?.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > 0) {
    addStock(
      pool.liquids,
      vessel.initialContents.liquid,
      count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : vessel.initialContents.volumeMicrolitres * count,
      MAX_LIQUID_STOCK,
    );
  }
};

interface DemandResult {
  readonly ok: boolean;
  readonly pool: MutableFinitePool;
  readonly incidentalAwards: PracticeAward[];
  readonly rawConsumed: number;
}

const applyWorldSimpleProducer = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  action: Extract<
    ProducerAction,
    { readonly kind: 'furnTakeApart' | 'furnRuin' | 'boardingTakeApart' | 'housingSlot' | 'vehiclePeel' }
  >,
): number => {
  switch (action.kind) {
    case 'furnTakeApart':
      return spendStock(pool.stock, `${FURN_REM_PREFIX}${action.furniture}`, 1)
        ? creditOutputList(index, pool, action.outputs)
        : 0;
    case 'furnRuin': {
      const ok =
        spendStock(pool.stock, `${FURN_FIXED_PREFIX}${action.furniture}`, 1) ||
        spendStock(pool.stock, `${FURN_REM_PREFIX}${action.furniture}`, 1);
      return ok ? creditOutputList(index, pool, action.outputs) : 0;
    }
    case 'boardingTakeApart':
      return spendStock(pool.stock, `${BOARDING_PREFIX}${action.boarding}`, 1)
        ? creditOutputList(index, pool, action.outputs)
        : 0;
    case 'housingSlot':
    case 'vehiclePeel':
      if (!spendStock(pool.stock, action.token, 1)) {
        return 0;
      }
      creditCraftOutputToPool(index, pool, action.item, 1);
      return 1;
    default:
      return 0;
  }
};

const applySimpleProducer = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  state: SkillClosureView,
  action: Exclude<ProducerAction, { readonly kind: 'craftRecipe' }>,
): number => {
  if (!isItemSourceProducer(action)) {
    return applyWorldSimpleProducer(index, pool, action);
  }
  if (!spendStock(pool.stock, action.source, 1)) {
    return 0;
  }
  if (action.kind === 'itemServingEmpty') {
    creditCraftOutputToPool(index, pool, action.item, 1);
    return 1;
  }
  if (action.kind === 'itemUnpack') {
    creditCraftOutputToPool(index, pool, action.item, action.count);
    return 1;
  }
  creditOutputList(index, pool, action.outputs);
  recoverEmbeddedLiquidsForItem({
    index,
    pool,
    state,
    itemId: action.source,
    operation: action.kind === 'itemSalvage' ? 'salvage' : 'disassembly',
  });
  return 1;
};

interface DemandCtx {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
  readonly producers: ProducerTables;
}

interface DemandBudget {
  readonly depth: number;
  readonly visiting: Set<string>;
}

const failedDemand = (pool: MutableFinitePool): DemandResult => ({
  ok: false,
  pool,
  incidentalAwards: [],
  rawConsumed: 0,
});

const copyPoolInto = (target: MutableFinitePool, source: MutableFinitePool): void => {
  target.stock.clear();
  for (const [k, v] of source.stock) {
    target.stock.set(k, v);
  }
  target.liquids.clear();
  for (const [k, v] of source.liquids) {
    target.liquids.set(k, v);
  }
  for (let i = 0; i < target.embeddedLiquids.length; i += 1) {
    target.embeddedLiquids[i]!.consumed = source.embeddedLiquids[i]!.consumed;
  }
};

const satisfyDemandMap = (params: {
  readonly entries: ReadonlyMap<string, number>;
  readonly working: MutableFinitePool;
  readonly store: Map<string, number>;
  readonly produce: (id: string, shortfall: number) => DemandResult;
  readonly costFor: (needed: number) => number;
  readonly incidentalAwards: PracticeAward[];
}): { readonly ok: boolean; readonly rawConsumed: number } => {
  const { entries, working, store, produce, costFor, incidentalAwards } = params;
  let rawConsumed = 0;
  for (const [id, needed] of entries) {
    const have = store.get(id) ?? 0;
    if (have < needed) {
      const produced = produce(id, needed - have);
      if (!produced.ok) {
        return { ok: false, rawConsumed: 0 };
      }
      copyPoolInto(working, produced.pool);
      incidentalAwards.push(...produced.incidentalAwards);
      rawConsumed += produced.rawConsumed;
    }
    if (!spendStock(store, id, needed)) {
      return { ok: false, rawConsumed: 0 };
    }
    rawConsumed += costFor(needed);
  }
  return { ok: true, rawConsumed };
};

const satisfyAggregatedInputs = (
  ctx: DemandCtx,
  pool: MutableFinitePool,
  inputs: AggregatedInputs,
  budget: DemandBudget,
): DemandResult => {
  const working = cloneFinitePool(pool);
  const incidentalAwards: PracticeAward[] = [];
  const itemRes = satisfyDemandMap({
    entries: inputs.items,
    working,
    store: working.stock,
    produce: (id, shortfall) => produceItemDemand(ctx, working, { id, shortfall }, budget),
    costFor: (needed) => needed,
    incidentalAwards,
  });
  if (!itemRes.ok) {
    return failedDemand(pool);
  }
  const liquidRes = satisfyDemandMap({
    entries: inputs.liquids,
    working,
    store: working.liquids,
    produce: (id, shortfall) => produceLiquidDemand(ctx, working, { id, shortfall }, budget),
    costFor: () => 1,
    incidentalAwards,
  });
  if (!liquidRes.ok) {
    return failedDemand(pool);
  }
  return { ok: true, pool: working, incidentalAwards, rawConsumed: itemRes.rawConsumed + liquidRes.rawConsumed };
};

const isItemSourceProducer = (
  action: Exclude<ProducerAction, { readonly kind: 'craftRecipe' }>,
): action is Extract<
  ProducerAction,
  { readonly kind: 'itemUnpack' | 'itemSalvage' | 'itemDisassembly' | 'itemServingEmpty' }
> =>
  action.kind === 'itemUnpack' ||
  action.kind === 'itemSalvage' ||
  action.kind === 'itemDisassembly' ||
  action.kind === 'itemServingEmpty';

const tryNonCraftProducer = (
  ctx: DemandCtx,
  pool: MutableFinitePool,
  action: Exclude<ProducerAction, { readonly kind: 'craftRecipe' }>,
  budget: DemandBudget,
): DemandResult => {
  const working = cloneFinitePool(pool);
  if (isItemSourceProducer(action) && (working.stock.get(action.source) ?? 0) < 1) {
    const sub = produceItemDemand(
      ctx,
      working,
      { id: action.source, shortfall: 1 },
      { depth: budget.depth + 1, visiting: budget.visiting },
    );
    if (!sub.ok) {
      return failedDemand(pool);
    }
    const spent = applySimpleProducer(ctx.index, sub.pool, ctx.state, action);
    return spent > 0
      ? { ok: true, pool: sub.pool, incidentalAwards: sub.incidentalAwards, rawConsumed: sub.rawConsumed }
      : failedDemand(pool);
  }
  const spent = applySimpleProducer(ctx.index, working, ctx.state, action);
  return spent > 0 ? { ok: true, pool: working, incidentalAwards: [], rawConsumed: spent } : failedDemand(pool);
};

const tryProducerOnce = (
  ctx: DemandCtx,
  pool: MutableFinitePool,
  action: ProducerAction,
  budget: DemandBudget,
): DemandResult => {
  if (action.kind !== 'craftRecipe') {
    return tryNonCraftProducer(ctx, pool, action, budget);
  }
  const { recipe } = action;
  const nextBudget: DemandBudget = { depth: budget.depth + 1, visiting: budget.visiting };
  for (const inputs of aggregateRecipeInputs(recipe, ctx.replenishing, pool, ctx.state)) {
    const res = satisfyAggregatedInputs(ctx, pool, inputs, nextBudget);
    if (!res.ok) {
      continue;
    }
    if ('item' in recipe.result) {
      creditCraftOutputToPool(ctx.index, res.pool, recipe.result.item, recipe.result.count);
    }
    res.incidentalAwards.push(...recipeAwardsFor(ctx.index.registry, recipe));
    return res;
  }
  return failedDemand(pool);
};

const orderItemProducers = (actions: readonly ProducerAction[]): ProducerAction[] =>
  [...actions].sort((a, b) => {
    const aCraft = a.kind === 'craftRecipe' ? 1 : 0;
    const bCraft = b.kind === 'craftRecipe' ? 1 : 0;
    if (aCraft !== bCraft) {
      return aCraft - bCraft;
    }
    return a.kind === 'craftRecipe' && b.kind === 'craftRecipe'
      ? b.recipe.timeGameMinutes - a.recipe.timeGameMinutes
      : 0;
  });

const runProducerDemandLoop = (params: {
  readonly ctx: DemandCtx;
  readonly pool: MutableFinitePool;
  readonly actions: readonly ProducerAction[];
  readonly shortfall: number;
  readonly measure: (p: MutableFinitePool) => number;
  readonly budget: DemandBudget;
}): DemandResult => {
  const { ctx, pool, actions, shortfall, measure, budget } = params;
  let working = cloneFinitePool(pool);
  const incidentalAwards: PracticeAward[] = [];
  let rawConsumed = 0;
  let remaining = shortfall;

  let progressed = true;
  while (remaining > 0 && progressed) {
    progressed = false;
    for (const action of actions) {
      const before = measure(working);
      const attempt = tryProducerOnce(ctx, working, action, budget);
      const gained = attempt.ok ? measure(attempt.pool) - before : 0;
      if (gained <= 0) {
        continue;
      }
      working = attempt.pool;
      incidentalAwards.push(...attempt.incidentalAwards);
      rawConsumed += attempt.rawConsumed;
      remaining -= gained;
      progressed = true;
      break;
    }
  }
  return remaining <= 0 ? { ok: true, pool: working, incidentalAwards, rawConsumed } : failedDemand(pool);
};

const produceItemDemand = (
  ctx: DemandCtx,
  pool: MutableFinitePool,
  target: { readonly id: string; readonly shortfall: number },
  budget: DemandBudget,
): DemandResult => {
  if (target.shortfall <= 0) {
    return { ok: true, pool, incidentalAwards: [], rawConsumed: 0 };
  }
  const visitKey = `i:${target.id}`;
  const actions = ctx.producers.itemProducers.get(target.id);
  if (budget.depth >= MAX_DEMAND_DEPTH || budget.visiting.has(visitKey) || !actions || actions.length === 0) {
    return failedDemand(pool);
  }
  budget.visiting.add(visitKey);
  const res = runProducerDemandLoop({
    ctx,
    pool,
    actions: orderItemProducers(actions),
    shortfall: target.shortfall,
    measure: (p) => p.stock.get(target.id) ?? 0,
    budget,
  });
  budget.visiting.delete(visitKey);
  return res;
};

const produceLiquidDemand = (
  ctx: DemandCtx,
  pool: MutableFinitePool,
  target: { readonly id: string; readonly shortfall: number },
  budget: DemandBudget,
): DemandResult => {
  if (target.shortfall <= 0) {
    return { ok: true, pool, incidentalAwards: [], rawConsumed: 0 };
  }
  const visitKey = `l:${target.id}`;
  const actions = ctx.producers.liquidProducers.get(target.id);
  if (budget.depth >= MAX_DEMAND_DEPTH || budget.visiting.has(visitKey) || !actions || actions.length === 0) {
    return failedDemand(pool);
  }
  budget.visiting.add(visitKey);
  const res = runProducerDemandLoop({
    ctx,
    pool,
    actions,
    shortfall: target.shortfall,
    measure: (p) => p.liquids.get(target.id) ?? 0,
    budget,
  });
  budget.visiting.delete(visitKey);
  return res;
};

const consumeDamagedFurnitureSlot = (
  slots: DamagedFurnitureSlot[] | undefined,
  ceiling: number,
  gain: number,
): boolean => {
  if (!slots) {
    return false;
  }
  const targetDamageFloor = damageAtCondition(ceiling, slots[0]?.durability ?? 1);
  const slot = slots.find((s) => s.count > 0 && s.damage > targetDamageFloor + EPSILON);
  if (!slot) {
    return false;
  }
  const nextDamage = Math.max(targetDamageFloor, slot.damage - gain);
  slot.count -= 1;
  if (nextDamage > targetDamageFloor + EPSILON) {
    slots.push({ count: 1, damage: nextDamage, durability: slot.durability });
  }
  return true;
};

const consumeDamagedItemSlot = (slots: DamagedItemSlot[] | undefined, ceiling: number, gain: number): boolean => {
  if (!slots) {
    return false;
  }
  const slot = slots.find((s) => s.count > 0 && s.condition < ceiling - EPSILON);
  if (!slot) {
    return false;
  }
  const nextCond = Math.min(ceiling, slot.condition + gain);
  slot.count -= 1;
  if (nextCond < ceiling - EPSILON) {
    slots.push({ count: 1, condition: nextCond });
  }
  return true;
};

const consumeOneFiniteRepairTarget = (
  registry: Registry,
  pool: MutableFinitePool,
  recipe: RecipeDef,
  skills: ReadonlyMap<string, number>,
): boolean => {
  const { repair } = recipe;
  if (!repair) {
    return false;
  }
  const ceiling = safeRepairCeiling(registry, recipe);
  const repairSkillLevel = claimed(registry.skills, repair.skill)
    ? (skills.get(repair.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const gain = repair.amount + repair.perSkill * skillEffectLevel(repairSkillLevel);
  if (gain <= 0) {
    return false;
  }
  if (repair.entity !== undefined) {
    return consumeDamagedFurnitureSlot(pool.damagedFurniture.get(repair.entity), ceiling, gain);
  }
  if (repair.block !== undefined || !('item' in recipe.result)) {
    return false;
  }
  return consumeDamagedItemSlot(pool.damagedItems.get(recipe.result.item), ceiling, gain);
};

interface EvaluatedFiniteCandidate {
  readonly score: number;
  readonly minRemaining: number;
  readonly nextPool: MutableFinitePool;
  readonly awards: readonly PracticeAward[];
  readonly batchableDirect?:
    | {
        readonly inputs: AggregatedInputs;
        readonly produces?: readonly [string, number] | undefined;
        readonly awards: readonly PracticeAward[];
        readonly isFirearmShot?: { readonly ammo: string; readonly calibre: string } | undefined;
      }
    | undefined;
}

/**
 * Persistent forward-only skill progression state owned by one `runClosure`.
 * Applies every practice award through runtime `Character` (with fallback only when a minimal test registry omits
 * `skillProgression`), shares one finite stock pool across all roles, and never resets or runs retroactively.
 */
export class SkillProgressionEngine {
  private readonly index: StaticReachabilityIndex;
  private readonly world: WorldSources;
  private readonly hasProgressionContent: boolean;
  private readonly character: Character | undefined;
  private readonly fallbackLevel = new Map<string, number>();
  private readonly fallbackPractice = new Map<string, number>();
  private readonly pool: MutableFinitePool;
  private readonly unlockedConditionals = new Set<number>();

  constructor(index: StaticReachabilityIndex, world: WorldSources, startingSkills: ReadonlyMap<string, number>) {
    this.index = index;
    this.world = world;
    const { registry } = index;
    this.hasProgressionContent = claimed(registry.skillProgression, 'progression') !== undefined;

    if (this.hasProgressionContent) {
      this.character = new Character(registry);
      const bySkillId: Record<string, number> = {};
      for (const [role, level] of startingSkills) {
        const provider = claimed(registry.skills, role);
        if (provider) {
          bySkillId[provider.id] = Math.max(bySkillId[provider.id] ?? 0, level);
        }
      }
      this.character.initializeProgression(bySkillId, []);
    } else {
      for (const [role, level] of startingSkills) {
        this.fallbackLevel.set(role, level);
        this.fallbackPractice.set(role, 0);
      }
    }

    this.pool = this.initPool();
  }

  private seedFurnitureStock(stock: Map<string, number>): void {
    const { index, world } = this;
    for (const [furnitureId, totalCount] of world.placedFurnitureCounts) {
      const remCount = Math.min(totalCount, world.removableFurnitureCounts.get(furnitureId) ?? 0);
      const fixedCount = Math.max(0, totalCount - remCount);
      if (remCount > 0) {
        addStock(stock, `${FURN_REM_PREFIX}${furnitureId}`, remCount);
      }
      if (fixedCount > 0) {
        addStock(stock, `${FURN_FIXED_PREFIX}${furnitureId}`, fixedCount);
      }
      for (const slot of index.partBlueprintByFurniture.get(furnitureId)?.slots ?? []) {
        addStock(stock, `${SLOT_PREFIX}${furnitureId}:${slot.id}`, totalCount);
      }
    }
  }

  private initWorldStock(): Map<string, number> {
    const { index, world } = this;
    const stock = new Map<string, number>();
    for (const [item, cap] of world.finiteItemCaps) {
      addStock(stock, item, cap);
    }
    this.seedFurnitureStock(stock);
    for (const [boardingId, count] of world.placedBoardingCounts) {
      addStock(stock, `${BOARDING_PREFIX}${boardingId}`, count);
    }
    for (const [vIdx, vehicle] of world.vehicles.entries()) {
      for (const fitting of vehicleFittingPlan(index.registry, vehicle.blueprint, vehicle.removed)) {
        if (fitting.removable) {
          addStock(stock, `${VEHICLE_PREFIX}${vIdx}:${fitting.id}`, vehicle.count);
        }
      }
    }
    return stock;
  }

  private initPool(): MutableFinitePool {
    const { index, world } = this;
    const liquids = new Map<string, number>();
    for (const [liquid, vol] of world.liquidVolumeMicrolitres) {
      addStock(liquids, liquid, vol, MAX_LIQUID_STOCK);
    }
    const damagedItems = new Map<string, DamagedItemSlot[]>();
    for (const [itemId, record] of world.damagedItemCaps) {
      if (record.count > 0 && record.minCondition < 1) {
        damagedItems.set(itemId, [{ count: record.count, condition: record.minCondition }]);
      }
    }
    const damagedFurniture = new Map<string, DamagedFurnitureSlot[]>();
    for (const [furnitureId, count] of world.damagedFurnitureCounts) {
      const def = index.registry.furniture.get(furnitureId);
      if (def && def.breach.durability > 0 && count > 0) {
        damagedFurniture.set(furnitureId, [
          { count, damage: Math.max(1, def.breach.durability - 1), durability: def.breach.durability },
        ]);
      }
    }
    const embeddedLiquids: EmbeddedLiquidEntry[] = [];
    for (const [item, entries] of world.embeddedCraftedLiquids) {
      for (const entry of entries) {
        embeddedLiquids.push({ ...entry, item, consumed: false });
      }
    }
    return { stock: this.initWorldStock(), liquids, damagedItems, damagedFurniture, embeddedLiquids };
  }

  private levelOf(role: string): number {
    const provider = claimed(this.index.registry.skills, role);
    if (!provider) {
      return SKILL_LEVEL_MIN;
    }
    if (this.character) {
      return this.character.skills[provider.id] ?? SKILL_LEVEL_MIN;
    }
    return this.fallbackLevel.get(role) ?? SKILL_LEVEL_MIN;
  }

  private practiceOf(role: string): number {
    const provider = claimed(this.index.registry.skills, role);
    if (!provider) {
      return 0;
    }
    if (this.character) {
      return this.character.practice[provider.id] ?? 0;
    }
    return this.fallbackPractice.get(role) ?? 0;
  }

  private thresholdAt(level: number): number {
    return this.hasProgressionContent ? practiceForNextLevel(this.index.registry, level) : 10 * (level + 1);
  }

  private effectivePracticeGain(amount: number): number {
    if (!this.character) {
      return amount;
    }
    return modified('practice.gain', amount, this.character, {
      attributes: claimed(this.index.registry.skillProgression, 'progression')?.attributes?.practice,
    });
  }

  private flushWaitingRecovery(skillId: string): void {
    if (!(this.character && this.index.registry.skills.get(skillId)?.waitingRecovery)) {
      return;
    }
    for (let i = 0; i < MAX_WAITING_SLEEP_CYCLES; i += 1) {
      const before = this.character.snapshotState();
      const beforeWaiting = before.waitingPractice[skillId];
      if (!beforeWaiting || beforeWaiting.length === 0) {
        break;
      }
      const beforeLvl = this.character.skills[skillId]!;
      const beforePrac = this.character.practice[skillId]!;
      const beforeAmt = beforeWaiting.reduce((s, r) => s + r.amount, 0);
      this.character.convertSleepingRecovery(
        { fatigue: 100, calories: 100, hydration: 100 },
        { fatigue: 0, calories: 100, hydration: 100 },
      );
      const after = this.character.snapshotState();
      const afterAmt = (after.waitingPractice[skillId] ?? []).reduce((s, r) => s + r.amount, 0);
      if (
        this.character.skills[skillId]! === beforeLvl &&
        Math.abs(this.character.practice[skillId]! - beforePrac) <= EPSILON &&
        Math.abs(afterAmt - beforeAmt) <= EPSILON
      ) {
        break;
      }
    }
  }

  private awardOne(role: string, amount: number, tier: number): boolean {
    if (amount <= 0) {
      return false;
    }
    const provider = claimed(this.index.registry.skills, role);
    if (!provider) {
      return false;
    }
    const clampedTier = Math.min(SKILL_LEVEL_MAX, Math.max(SKILL_LEVEL_MIN, tier));
    const beforeLevel = this.levelOf(role);
    if (beforeLevel >= clampedTier) {
      return false;
    }
    if (this.character) {
      this.character.awardPractice(provider.id, amount, clampedTier);
      this.flushWaitingRecovery(provider.id);
      return this.levelOf(role) > beforeLevel;
    }
    let level = beforeLevel;
    let remaining = (this.fallbackPractice.get(role) ?? 0) + amount;
    while (level < clampedTier && remaining >= this.thresholdAt(level)) {
      remaining -= this.thresholdAt(level);
      level += 1;
    }
    this.fallbackLevel.set(role, level);
    this.fallbackPractice.set(role, level >= clampedTier ? 0 : remaining);
    return level > beforeLevel;
  }

  private awardRepeatableToTier(role: string, tier: number): boolean {
    const clampedTier = Math.min(SKILL_LEVEL_MAX, Math.max(SKILL_LEVEL_MIN, tier));
    let leveled = false;
    for (let guard = 0; guard < SKILL_LEVEL_MAX; guard += 1) {
      const level = this.levelOf(role);
      if (level >= clampedTier) {
        break;
      }
      const need = this.thresholdAt(level);
      const gain1 = this.effectivePracticeGain(1);
      if (gain1 <= 0) {
        break;
      }
      const rawNeeded = Math.ceil((need / gain1) * 1.01) + 1;
      if (!this.awardOne(role, rawNeeded, clampedTier)) {
        break;
      }
      leveled = true;
    }
    return leveled;
  }

  private syncDynamicSources(
    state: SkillClosureView,
    replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  ): void {
    for (const item of replenishing.items) {
      this.pool.stock.set(item, Number.POSITIVE_INFINITY);
    }
    for (const liquid of replenishing.liquids) {
      this.pool.liquids.set(liquid, Number.POSITIVE_INFINITY);
    }
    for (const [idx, cond] of this.world.conditionallyRemovableFurniture.entries()) {
      if (this.unlockedConditionals.has(idx)) {
        continue;
      }
      const unblocked = cond.blockers.every((blockerId) => {
        const work = this.index.registry.furniture.get(blockerId)?.takeApart?.yield;
        return work !== undefined && state.recoveryQualitiesMet(work.qualities);
      });
      if (!unblocked) {
        continue;
      }
      this.unlockedConditionals.add(idx);
      if (spendStock(this.pool.stock, `${FURN_FIXED_PREFIX}${cond.furniture}`, 1)) {
        addStock(this.pool.stock, `${FURN_REM_PREFIX}${cond.furniture}`, 1);
      }
    }
  }

  private hasFitFirearmAttachment(state: SkillClosureView): boolean {
    return [...this.index.firearmsAcceptingAttachment.entries()].some(
      ([att, hosts]) => state.items.has(att) && hosts.some((g) => state.items.has(g)),
    );
  }

  private hasReplenishingAmmoForGuns(guns: readonly string[], replenishingItems: ReadonlySet<string>): boolean {
    return guns.some((gun) => {
      const calibre = this.index.firearmCalibre.get(gun);
      return (
        calibre !== undefined &&
        (this.index.ammoByCalibre.get(calibre) ?? []).some((ammo) => replenishingItems.has(ammo))
      );
    });
  }

  private collectRepeatableFirearmTiers(params: {
    readonly role: string;
    readonly guns: readonly string[];
    readonly state: SkillClosureView;
    readonly replenishingItems: ReadonlySet<string>;
    readonly raise: (role: string, tier: number) => void;
  }): void {
    const { role, guns, state, replenishingItems, raise } = params;
    const skill = claimed(this.index.registry.skills, role);
    if (!skill || guns.length === 0) {
      return;
    }
    const acts = skill.training?.activities;
    const tierOf = (act: { readonly tier?: number | undefined } | undefined) => act?.tier ?? SKILL_LEVEL_MAX;
    if (role === 'firearmsCombat') {
      raise(role, tierOf(acts?.readying));
      raise(role, tierOf(acts?.handling));
      if (this.hasFitFirearmAttachment(state)) {
        raise(role, tierOf(acts?.attachment));
      }
    } else {
      raise(role, tierOf(acts?.acquisition));
      raise(role, tierOf(acts?.ads));
    }
    if (this.hasReplenishingAmmoForGuns(guns, replenishingItems)) {
      raise(role, tierOf(acts?.shot));
      if (this.world.hasActors) {
        raise(role, tierOf(acts?.hit));
      }
    }
  }

  private collectRepeatableRecipeTiers(params: {
    readonly state: SkillClosureView;
    readonly executableRecipes: readonly RecipeDef[];
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly raise: (role: string, tier: number) => void;
  }): void {
    const { state, executableRecipes, replenishing, raise } = params;
    const { index, world } = this;
    for (const recipe of executableRecipes) {
      if (Object.keys(recipe.skills).length === 0) {
        continue;
      }
      const inputsReplenish = recipe.components.every((group) =>
        group.some((alt) => ('item' in alt ? replenishing.items.has(alt.item) : replenishing.liquids.has(alt.liquid))),
      );
      if (!inputsReplenish) {
        continue;
      }
      if (
        isRepairRecipe(recipe) &&
        !hasRecurringRepairWear({ index, world, state, replenishingItems: replenishing.items, recipe })
      ) {
        continue;
      }
      for (const award of recipeAwardsFor(index.registry, recipe)) {
        raise(award.role, award.tier);
      }
    }
  }

  private applyRepeatableActivities(
    state: SkillClosureView,
    executableRecipes: readonly RecipeDef[],
    replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  ): boolean {
    const { index, world } = this;
    const { registry } = index;
    const repeatTiers = new Map<string, number>();
    const raise = (role: string, tier: number) => {
      if (claimed(registry.skills, role)) {
        repeatTiers.set(role, Math.max(repeatTiers.get(role) ?? 0, Math.min(SKILL_LEVEL_MAX, tier)));
      }
    };

    if (state.items.size > 0) {
      raise('inventoryManagement', SKILL_LEVEL_MAX);
    }
    const meleeActs = claimed(registry.skills, 'meleeCombat')?.training?.activities;
    if (world.hasActors || world.hasSolidWorld) {
      raise('meleeCombat', meleeActs?.hit?.tier ?? SKILL_LEVEL_MAX);
    }
    if (world.hasHostileActors) {
      raise('meleeCombat', meleeActs?.block?.tier ?? SKILL_LEVEL_MAX);
    }

    this.collectRepeatableFirearmTiers({
      role: 'firearmsCombat',
      guns: [...index.firearmCalibre.keys()].filter((g) => state.items.has(g)),
      state,
      replenishingItems: replenishing.items,
      raise,
    });
    this.collectRepeatableFirearmTiers({
      role: 'longGunSteadiness',
      guns: [...index.longGuns].filter((g) => state.items.has(g)),
      state,
      replenishingItems: replenishing.items,
      raise,
    });
    this.collectRepeatableRecipeTiers({ state, executableRecipes, replenishing, raise });

    let leveled = false;
    for (const [role, tier] of repeatTiers) {
      leveled = this.awardRepeatableToTier(role, tier) || leveled;
    }
    return leveled;
  }

  private usefulPracticeScore(awards: readonly PracticeAward[]): number {
    let total = 0;
    for (const award of awards) {
      if (award.amount > 0 && this.levelOf(award.role) < Math.min(SKILL_LEVEL_MAX, award.tier)) {
        total += award.amount;
      }
    }
    return total;
  }

  private minRemainingToLevel(awards: readonly PracticeAward[]): number {
    let best = Number.POSITIVE_INFINITY;
    for (const award of awards) {
      const level = this.levelOf(award.role);
      if (award.amount > 0 && level < Math.min(SKILL_LEVEL_MAX, award.tier)) {
        best = Math.min(best, this.thresholdAt(level) - this.practiceOf(award.role));
      }
    }
    return best;
  }

  private collectReachableGunCalibres(state: SkillClosureView): Map<string, { hasAny: boolean; hasLong: boolean }> {
    const { index } = this;
    const calibres = new Map<string, { hasAny: boolean; hasLong: boolean }>();
    const mark = (gun: string, isLong: boolean) => {
      const cal = index.firearmCalibre.get(gun);
      if (!cal) {
        return;
      }
      const entry = calibres.get(cal) ?? { hasAny: false, hasLong: false };
      if (isLong) {
        entry.hasLong = true;
      } else {
        entry.hasAny = true;
      }
      calibres.set(cal, entry);
    };
    if (claimed(index.registry.skills, 'firearmsCombat')) {
      for (const g of index.firearmCalibre.keys()) {
        if (state.items.has(g)) {
          mark(g, false);
        }
      }
    }
    if (claimed(index.registry.skills, 'longGunSteadiness')) {
      for (const g of index.longGuns) {
        if (state.items.has(g)) {
          mark(g, true);
        }
      }
    }
    return calibres;
  }

  private appendShotHitAwards(role: string, awards: PracticeAward[]): void {
    const acts = claimed(this.index.registry.skills, role)?.training?.activities;
    const shotP = acts?.shot?.practice ?? 0;
    const hitP = this.world.hasActors ? (acts?.hit?.practice ?? 0) : 0;
    if (shotP > 0) {
      awards.push({ role, amount: shotP, tier: acts?.shot?.tier ?? SKILL_LEVEL_MAX });
    }
    if (hitP > 0) {
      awards.push({ role, amount: hitP, tier: acts?.hit?.tier ?? SKILL_LEVEL_MAX });
    }
  }

  private pushCalibreAmmoCandidates(params: {
    readonly ctx: DemandCtx;
    readonly calibre: string;
    readonly awards: readonly PracticeAward[];
    readonly candidates: EvaluatedFiniteCandidate[];
  }): void {
    const { ctx, calibre, awards, candidates } = params;
    const { index } = this;
    for (const ammo of index.ammoByCalibre.get(calibre) ?? []) {
      if (!(ctx.state.cartridges.has(ammo) || ctx.state.items.has(ammo)) || ctx.replenishing.items.has(ammo)) {
        continue;
      }
      const inputs: AggregatedInputs = { items: new Map([[ammo, 1]]), liquids: new Map() };
      const directAvailable = (this.pool.stock.get(ammo) ?? 0) >= 1;
      const res = satisfyAggregatedInputs(ctx, this.pool, inputs, { depth: 0, visiting: new Set() });
      if (!res.ok) {
        continue;
      }
      creditCraftOutputToPool(index, res.pool, spentCaseId(calibre), 1);
      const allAwards = [...res.incidentalAwards, ...awards];
      const totalUseful = this.usefulPracticeScore(allAwards);
      if (totalUseful <= 0) {
        continue;
      }
      candidates.push({
        score: totalUseful / Math.max(1, res.rawConsumed),
        minRemaining: this.minRemainingToLevel(allAwards),
        nextPool: res.pool,
        awards: allAwards,
        ...(directAvailable && res.incidentalAwards.length === 0
          ? { batchableDirect: { inputs, awards, isFirearmShot: { ammo, calibre } } }
          : {}),
      });
    }
  }

  private collectFirearmFiniteCandidates(ctx: DemandCtx, candidates: EvaluatedFiniteCandidate[]): void {
    for (const [calibre, flags] of this.collectReachableGunCalibres(ctx.state)) {
      const awards: PracticeAward[] = [];
      if (flags.hasAny) {
        this.appendShotHitAwards('firearmsCombat', awards);
      }
      if (flags.hasLong) {
        this.appendShotHitAwards('longGunSteadiness', awards);
      }
      if (this.usefulPracticeScore(awards) > 0) {
        this.pushCalibreAmmoCandidates({ ctx, calibre, awards, candidates });
      }
    }
  }

  private hasDirectStockFor(inputs: AggregatedInputs): boolean {
    return (
      [...inputs.items].every(([id, count]) => (this.pool.stock.get(id) ?? 0) >= count) &&
      [...inputs.liquids].every(([id, vol]) => (this.pool.liquids.get(id) ?? 0) >= vol)
    );
  }

  private tryRecipeInputsCandidate(params: {
    readonly ctx: DemandCtx;
    readonly recipe: RecipeDef;
    readonly ownAwards: readonly PracticeAward[];
    readonly inputs: AggregatedInputs;
    readonly isRepair: boolean;
    readonly recurringRepair: boolean;
  }): EvaluatedFiniteCandidate | undefined {
    const { ctx, recipe, ownAwards, inputs, isRepair, recurringRepair } = params;
    const directStockOk = this.hasDirectStockFor(inputs);
    const res = satisfyAggregatedInputs(ctx, this.pool, inputs, { depth: 0, visiting: new Set() });
    if (!res.ok) {
      return undefined;
    }
    if (
      isRepair &&
      !recurringRepair &&
      !consumeOneFiniteRepairTarget(this.index.registry, res.pool, recipe, ctx.state.skills)
    ) {
      return undefined;
    }
    if (!isRepair && 'item' in recipe.result) {
      creditCraftOutputToPool(this.index, res.pool, recipe.result.item, recipe.result.count);
    }
    const allAwards = [...res.incidentalAwards, ...ownAwards];
    const totalUseful = this.usefulPracticeScore(allAwards);
    if (totalUseful <= 0) {
      return undefined;
    }
    const produces: readonly [string, number] | undefined =
      !isRepair && 'item' in recipe.result ? [recipe.result.item, recipe.result.count] : undefined;
    return {
      score: totalUseful / Math.max(1, res.rawConsumed),
      minRemaining: this.minRemainingToLevel(allAwards),
      nextPool: res.pool,
      awards: allAwards,
      ...(directStockOk && res.incidentalAwards.length === 0 && recurringRepair
        ? { batchableDirect: { inputs, produces, awards: ownAwards } }
        : {}),
    };
  }

  private evaluateRecipeFiniteCandidate(
    ctx: DemandCtx,
    recipe: RecipeDef,
    ownAwards: readonly PracticeAward[],
  ): EvaluatedFiniteCandidate | undefined {
    const { index, world } = this;
    const isRepair = isRepairRecipe(recipe);
    const recurringRepair =
      !isRepair ||
      hasRecurringRepairWear({ index, world, state: ctx.state, replenishingItems: ctx.replenishing.items, recipe });
    for (const inputs of aggregateRecipeInputs(recipe, ctx.replenishing, this.pool, ctx.state)) {
      const candidate = this.tryRecipeInputsCandidate({ ctx, recipe, ownAwards, inputs, isRepair, recurringRepair });
      if (candidate) {
        return candidate;
      }
    }
    return undefined;
  }

  private collectRecipeFiniteCandidates(
    ctx: DemandCtx,
    executableRecipes: readonly RecipeDef[],
    candidates: EvaluatedFiniteCandidate[],
  ): void {
    for (const recipe of executableRecipes) {
      const ownAwards = recipeAwardsFor(this.index.registry, recipe);
      if (this.usefulPracticeScore(ownAwards) <= 0) {
        continue;
      }
      const candidate = this.evaluateRecipeFiniteCandidate(ctx, recipe, ownAwards);
      if (candidate) {
        candidates.push(candidate);
      }
    }
  }

  private affordableDirectRuns(inputs: AggregatedInputs): number {
    let affordable = Number.POSITIVE_INFINITY;
    for (const [id, count] of inputs.items) {
      const have = this.pool.stock.get(id) ?? 0;
      if (have !== Number.POSITIVE_INFINITY) {
        affordable = Math.min(affordable, Math.floor(have / count));
      }
    }
    for (const [id, vol] of inputs.liquids) {
      const have = this.pool.liquids.get(id) ?? 0;
      if (have !== Number.POSITIVE_INFINITY) {
        affordable = Math.min(affordable, Math.floor(have / vol));
      }
    }
    return affordable;
  }

  private safeBatchRuns(affordable: number, awards: readonly PracticeAward[]): number {
    const perRunByRole = new Map<string, number>();
    for (const award of awards) {
      if (this.levelOf(award.role) >= Math.min(SKILL_LEVEL_MAX, award.tier)) {
        continue;
      }
      if (claimed(this.index.registry.skills, award.role)?.waitingRecovery) {
        return 1;
      }
      perRunByRole.set(award.role, (perRunByRole.get(award.role) ?? 0) + this.effectivePracticeGain(award.amount));
    }
    let safeBatch = affordable;
    for (const [role, perRun] of perRunByRole) {
      if (perRun > 0) {
        const need = this.thresholdAt(this.levelOf(role)) - this.practiceOf(role);
        safeBatch = Math.min(safeBatch, Math.max(1, Math.floor((need - EPSILON) / perRun)));
      }
    }
    return Math.max(1, Math.min(affordable, safeBatch));
  }

  private executeBatchableDirect(batch: NonNullable<EvaluatedFiniteCandidate['batchableDirect']>): boolean {
    const { inputs, produces, awards, isFirearmShot } = batch;
    const affordable = this.affordableDirectRuns(inputs);
    if (affordable <= 0 || !Number.isFinite(affordable)) {
      return false;
    }
    const runs = this.safeBatchRuns(affordable, awards);
    for (const [id, count] of inputs.items) {
      spendStock(this.pool.stock, id, count * runs);
    }
    for (const [id, vol] of inputs.liquids) {
      spendStock(this.pool.liquids, id, vol * runs);
    }
    if (produces) {
      creditCraftOutputToPool(this.index, this.pool, produces[0], produces[1] * runs);
    }
    if (isFirearmShot) {
      creditCraftOutputToPool(this.index, this.pool, spentCaseId(isFirearmShot.calibre), runs);
    }
    let leveled = false;
    for (const award of awards) {
      leveled = this.awardOne(award.role, award.amount * runs, award.tier) || leveled;
    }
    return leveled;
  }

  private commitPool(next: MutableFinitePool): void {
    this.pool.stock.clear();
    for (const [k, v] of next.stock) {
      this.pool.stock.set(k, v);
    }
    this.pool.liquids.clear();
    for (const [k, v] of next.liquids) {
      this.pool.liquids.set(k, v);
    }
    this.pool.damagedItems.clear();
    for (const [k, v] of next.damagedItems) {
      this.pool.damagedItems.set(k, v);
    }
    this.pool.damagedFurniture.clear();
    for (const [k, v] of next.damagedFurniture) {
      this.pool.damagedFurniture.set(k, v);
    }
    for (let i = 0; i < this.pool.embeddedLiquids.length; i += 1) {
      this.pool.embeddedLiquids[i]!.consumed = next.embeddedLiquids[i]!.consumed;
    }
  }

  private applyFiniteCandidate(best: EvaluatedFiniteCandidate): boolean {
    if (best.batchableDirect) {
      return this.executeBatchableDirect(best.batchableDirect);
    }
    this.commitPool(best.nextPool);
    let stepLeveled = false;
    for (const award of best.awards) {
      stepLeveled = this.awardOne(award.role, award.amount, award.tier) || stepLeveled;
    }
    return stepLeveled;
  }

  private runFiniteTrainingLoop(ctx: DemandCtx, executableRecipes: readonly RecipeDef[]): boolean {
    for (let step = 0; step < 512; step += 1) {
      const candidates: EvaluatedFiniteCandidate[] = [];
      this.collectFirearmFiniteCandidates(ctx, candidates);
      this.collectRecipeFiniteCandidates(ctx, executableRecipes, candidates);
      if (candidates.length === 0) {
        return false;
      }
      candidates.sort((a, b) => b.score - a.score || a.minRemaining - b.minRemaining);
      if (this.applyFiniteCandidate(candidates[0]!)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Advances skills monotonically forward from the current state using currently executable activities and
   * the shared finite stock pool. Writes updated levels back into `state.skills` and returns true iff any skill rose.
   */
  advance(
    state: SkillClosureView,
    executableRecipes: readonly RecipeDef[],
    replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  ): boolean {
    this.syncDynamicSources(state, replenishing);
    let anyLevelRaised = this.applyRepeatableActivities(state, executableRecipes, replenishing);
    const producers = buildProducerTables(this.index, this.world, state, executableRecipes);
    anyLevelRaised =
      this.runFiniteTrainingLoop({ index: this.index, state, replenishing, producers }, executableRecipes) ||
      anyLevelRaised;

    for (const def of this.index.registry.skills.values()) {
      const role = def.capability;
      if (!role) {
        continue;
      }
      const next = this.levelOf(role);
      if (next > (state.skills.get(role) ?? 0)) {
        state.skills.set(role, next);
        anyLevelRaised = true;
      }
    }
    return anyLevelRaised;
  }
}
