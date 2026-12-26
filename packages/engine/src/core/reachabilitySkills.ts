// Monotonic forward skill progression solver shared across all roles using runtime `Character` rules:
// preserves real tier caps, excess-practice discard, waiting-recovery conversion, separate firearm
// shot/hit tiers, runtime-faithful repair admission and exact damage distributions, mutually exclusive
// loot rolls and placement choices, surviving tools/stations/charge/power budgets, and bounded backward-
// relevance-cone forward state-space search with dominance pruning and explicit unproven tracking.

import { type Blow, strengthPast } from './blow.ts';
import { type DamageKind, damageResponse } from './body.ts';
import { claimed } from './capabilities.ts';
import { Character, type CharacterState, practiceForNextLevel, skillEffectLevel } from './character.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { ItemDef, RecipeDef, Registry } from './content.ts';
import { disassemblyLiquidOutputs, disassemblyOutputs, pieceDisassemblyOutputs } from './disassembly.ts';
import { damageAtCondition, repairCeiling } from './items.ts';
import { isMachine } from './machineWork.ts';
import { modified } from './modifiers.ts';
import { type StaticReachabilityIndex, spentCaseId, vehicleFittingPlan } from './reachabilityIndex.ts';
import {
  chargerAddedChargeUnits,
  heatAvailable,
  type PowerEvaluation,
  recipeWorkDurationSeconds,
} from './reachabilityPower.ts';
import type {
  LootRollBudget,
  LootRollOption,
  PlacementChoiceGroup,
  PlacementVariantDelta,
  WorldSources,
} from './reachabilityWorld.ts';
import { SKILL_LEVEL_MAX, SKILL_LEVEL_MIN } from './skillLevels.ts';
import { craftingActivityTier } from './skillTraining.ts';
import { gameSecondsToMinutes } from './time.ts';

const MAX_FINITE_STOCK = 1_000_000;
const MAX_LIQUID_STOCK = 1_000_000_000_000;
const MAX_TOOL_QUALITY_LEVEL = 5;
const MAX_WAITING_SLEEP_CYCLES = 32;
const MAX_SKILL_SEARCH_STATES = 4096;
const EPSILON = 1e-9;

const FURN_REM_PREFIX = '~furn-rem:';
const FURN_FIXED_PREFIX = '~furn-fixed:';
const FURN_ESS_PREFIX = '~furn-ess:';
const BOARDING_PREFIX = '~boarding:';
const SLOT_PREFIX = '~slot:';
const VEHICLE_PREFIX = '~veh:';
const LOOT_PREFIX = '~loot:';
const CHOICE_PREFIX = '~choice:';

const isNonBodyDoor = (def: { readonly door?: unknown; readonly shape?: unknown; readonly container?: unknown }) =>
  Boolean(def.door && !(def.shape && def.container));

// ---- R2.4: Runtime-faithful repair admission & damage/wear predicates ----

export const isRepairRecipe = (recipe: RecipeDef): boolean =>
  recipe.kind === 'repair' || recipe.activation === 'sharpen';

export const safeRepairCeiling = (registry: Registry, recipe: RecipeDef): number =>
  claimed(registry.inventory, 'player') === undefined ? 1 : repairCeiling(registry, recipe);

export interface RepairTargetState {
  readonly items: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly maxConsumableFill?: ReadonlyMap<string, number> | undefined;
  readonly power?: PowerEvaluation | undefined;
}

export type RepairExecutabilityIssue = 'missing-target' | 'no-damage-path';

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

interface BlowSource {
  readonly blow: Blow;
  readonly maxChargeMultiplier: number;
  readonly recurring: boolean;
}

const safeStrengthPast = (blow: Blow, resistance: Readonly<Record<string, number>>): number =>
  Object.hasOwn(resistance, blow.kind) ? strengthPast(blow, resistance) : 0;

/**
 * True iff repeated strikes of `source` can land total damage strictly in `(repairFloor, durability)` without
 * either being resisted (`eff < minimumStrength`) or destroying the target before crossing `repairFloor`.
 */
const blowSourceProducesRepairableDamage = (params: {
  readonly source: BlowSource;
  readonly resistance: Readonly<Record<string, number>>;
  readonly minimumStrength: number;
  readonly durability: number;
  readonly repairFloor: number;
}): boolean => {
  const { source, resistance, minimumStrength, durability, repairFloor } = params;
  if (repairFloor >= durability - EPSILON) {
    return false;
  }
  const effBase = safeStrengthPast(source.blow, resistance);
  if (effBase <= EPSILON) {
    return false;
  }
  const checkStrength = (eff: number): boolean => {
    if (eff < minimumStrength - EPSILON || eff >= durability - EPSILON) {
      return false;
    }
    const kMin = Math.floor(repairFloor / eff) + 1;
    return kMin * eff < durability - EPSILON;
  };
  if (checkStrength(effBase)) {
    return true;
  }
  if (source.maxChargeMultiplier <= 1 + EPSILON) {
    return false;
  }
  const effMax = effBase * source.maxChargeMultiplier;
  if (effMax < minimumStrength - EPSILON) {
    return false;
  }
  const fLow = Math.max(minimumStrength, effBase);
  if (fLow >= durability - EPSILON) {
    return false;
  }
  if (effMax > repairFloor + EPSILON) {
    return true;
  }
  return checkStrength(fLow);
};

const isCellRecurring = (
  index: StaticReachabilityIndex,
  state: RepairTargetState,
  replenishingItems: ReadonlySet<string>,
  cellId: string,
): boolean => {
  if (replenishingItems.has(cellId)) {
    return true;
  }
  if (!(index.registry.items.get(cellId)?.consumable?.rechargeable && state.power)) {
    return false;
  }
  const chargers = index.chargersAcceptingCell.get(cellId) ?? [];
  return chargers.some((ch) => state.power!.maxCoverGameSecondsByFurniture.get(ch) === Number.POSITIVE_INFINITY);
};

const cutToolConsumableStatus = (
  index: StaticReachabilityIndex,
  state: RepairTargetState,
  replenishingItems: ReadonlySet<string>,
  def: ItemDef,
): { readonly usable: boolean; readonly recurring: boolean } => {
  const slot = def.consumableSlot;
  if (!slot || slot.drainPerGameHour <= 0) {
    return { usable: true, recurring: true };
  }
  let usable = false;
  let recurring = false;
  for (const cId of slot.accepts) {
    if (!state.items.has(cId)) {
      continue;
    }
    const fill = state.maxConsumableFill?.get(cId) ?? index.registry.items.get(cId)?.consumable?.capacity ?? 0;
    if (fill > EPSILON) {
      usable = true;
    }
    if (isCellRecurring(index, state, replenishingItems, cId)) {
      recurring = true;
    }
  }
  return { usable, recurring };
};

const actorCanBashObstacle = (actor: NonNullable<ReturnType<Registry['actors']['get']>>): boolean => {
  const intervals = actor.agent?.obstacleBashIntervalSimSeconds;
  if (!(actor.bashStrike !== undefined && intervals)) {
    return false;
  }
  return (
    intervals.chase !== null || intervals.noise !== null || intervals.release !== null || intervals.investigate !== null
  );
};

const collectItemBlowSources = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly includeCutTools: boolean;
  readonly sources: BlowSource[];
}): void => {
  const { index, state, replenishingItems, includeCutTools, sources } = params;
  for (const entry of index.meleeBlowItems) {
    if (!state.items.has(entry.item)) {
      continue;
    }
    sources.push({
      blow: { strength: entry.impulse, kind: entry.damageKind as DamageKind },
      maxChargeMultiplier: entry.maxChargeMultiplier,
      recurring: entry.zeroWear || replenishingItems.has(entry.item),
    });
  }
  if (!includeCutTools) {
    return;
  }
  for (const entry of index.cutToolBlowItems) {
    if (!state.items.has(entry.item)) {
      continue;
    }
    const def = index.registry.items.get(entry.item);
    if (!def) {
      continue;
    }
    const status = cutToolConsumableStatus(index, state, replenishingItems, def);
    if (status.usable) {
      sources.push({
        blow: { strength: entry.strength, kind: entry.damageKind as DamageKind },
        maxChargeMultiplier: 1,
        recurring: status.recurring,
      });
    }
  }
};

const collectWorldBlowSources = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly includeCutTools: boolean;
}): BlowSource[] => {
  const { index, world, state, replenishingItems, includeCutTools } = params;
  const { registry } = index;
  const sources: BlowSource[] = [];
  const unarmedBody = claimed(registry.meleeClasses, 'unarmed')?.body;
  if (unarmedBody && unarmedBody.impulse > 0) {
    sources.push({
      blow: { strength: unarmedBody.impulse, kind: unarmedBody.damageKind as DamageKind },
      maxChargeMultiplier: 1,
      recurring: true,
    });
  }
  collectItemBlowSources({ index, state, replenishingItems, includeCutTools, sources });
  for (const actorId of world.actorTypes) {
    const actor = registry.actors.get(actorId);
    if (!(actor && actorCanBashObstacle(actor))) {
      continue;
    }
    const body = registry.meleeClasses.get(actor.bashStrike!)?.body;
    if (body && body.impulse > 0) {
      sources.push({
        blow: { strength: body.impulse, kind: body.damageKind as DamageKind },
        maxChargeMultiplier: 1,
        recurring: world.replenishingActors.has(actorId),
      });
    }
  }
  return sources;
};

const collectActorAttackDamageKinds = (
  registry: Registry,
  actor: NonNullable<ReturnType<Registry['actors']['get']>>,
): DamageKind[] => {
  const kinds: DamageKind[] = [];
  for (const move of actor.attack?.moves ?? []) {
    const kind = registry.meleeClasses.get(move.strike)?.body?.damageKind;
    if (kind !== undefined) {
      kinds.push(kind as DamageKind);
    }
  }
  for (const move of actor.pounce?.moves ?? []) {
    const kind = registry.meleeClasses.get(move.strike)?.body?.damageKind;
    if (kind !== undefined) {
      kinds.push(kind as DamageKind);
    }
  }
  if (actor.acidSpit) {
    for (const move of actor.acidSpit.moves) {
      kinds.push(move.damageKind as DamageKind);
    }
    kinds.push(actor.acidSpit.puddle.damageKind as DamageKind);
  }
  return kinds;
};

const wearableWearStatus = (
  registry: Registry,
  world: WorldSources,
  def: ItemDef,
): { readonly any: boolean; readonly recurring: boolean } => {
  if ((def.wearable?.wearPerDamage ?? 0) <= 0) {
    return { any: false, recurring: false };
  }
  const impervious = new Set<string>(def.wearable?.imperviousTo ?? []);
  const outerWear = claimed(registry.body, 'player')?.outerWearMultiplier;
  let any = false;
  let recurring = false;
  for (const actorId of world.actorTypes) {
    const actor = registry.actors.get(actorId);
    if (!actor) {
      continue;
    }
    const wears = collectActorAttackDamageKinds(registry, actor).some(
      (kind) => !impervious.has(kind) && (outerWear === undefined || damageResponse(outerWear, kind) > 0),
    );
    if (!wears) {
      continue;
    }
    any = true;
    if (world.replenishingActors.has(actorId)) {
      recurring = true;
      break;
    }
  }
  return { any, recurring };
};

const conditionStepWearValid = (wearPerUse: number, ceiling: number): boolean => {
  if (wearPerUse <= EPSILON || wearPerUse >= 1 - EPSILON) {
    return false;
  }
  const kMin = Math.floor(Math.max(0, 1 - ceiling) / wearPerUse) + 1;
  return kMin * wearPerUse < 1 - EPSILON;
};

const finiteShotsForAmmo = (world: WorldSources, state: RepairTargetState, ammoList: readonly string[]): number => {
  let shots = 0;
  for (const ammo of ammoList) {
    if (state.items.has(ammo) || world.startCartridges.has(ammo)) {
      shots += world.finiteItemCaps.get(ammo) ?? 1;
    }
  }
  return shots;
};

const attachmentWearStatus = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly def: ItemDef;
  readonly ceiling: number;
}): { readonly any: boolean; readonly recurring: boolean } => {
  const { index, world, state, replenishingItems, def, ceiling } = params;
  const wearPerShot = def.firearmAttachmentEffects?.wearPerShot ?? 0;
  if (!conditionStepWearValid(wearPerShot, ceiling)) {
    return { any: false, recurring: false };
  }
  const kMin = Math.floor(Math.max(0, 1 - ceiling) / wearPerShot) + 1;
  let any = false;
  for (const gun of index.firearmsAcceptingAttachment.get(def.id) ?? []) {
    if (!state.items.has(gun)) {
      continue;
    }
    const calibre = index.firearmCalibre.get(gun);
    if (calibre === undefined) {
      continue;
    }
    const ammoList = index.ammoByCalibre.get(calibre) ?? [];
    if (ammoList.some((ammo) => replenishingItems.has(ammo))) {
      return { any: true, recurring: true };
    }
    if (finiteShotsForAmmo(world, state, ammoList) >= kMin) {
      any = true;
    }
  }
  return { any, recurring: false };
};

const entityDamagePathStatus = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly entityId: string;
  readonly ceiling: number;
}): { readonly any: boolean; readonly recurring: boolean } => {
  const { index, world, state, replenishingItems, entityId, ceiling } = params;
  const { registry } = index;
  const def = registry.furniture.get(entityId);
  if (!def || def.breach.durability <= 0) {
    return { any: false, recurring: false };
  }
  const repairFloor = damageAtCondition(ceiling, def.breach.durability);
  const mat = registry.furnitureMaterials.get(def.material);
  let any = false;
  const recurring = false;
  if (mat) {
    for (const source of collectWorldBlowSources({ index, world, state, replenishingItems, includeCutTools: false })) {
      if (
        blowSourceProducesRepairableDamage({
          source,
          resistance: mat.resistance,
          minimumStrength: def.breach.minimumStrength,
          durability: def.breach.durability,
          repairFloor,
        })
      ) {
        any = true;
        if (source.recurring) {
          return { any: true, recurring: true };
        }
      }
    }
  }
  if (!any) {
    const bins = world.damagedFurnitureBins.get(entityId) ?? [];
    any = bins.some(
      (bin) =>
        bin.count > 0 &&
        bin.wear > EPSILON &&
        bin.wear < 1 - EPSILON &&
        bin.wear * def.breach.durability > repairFloor + EPSILON,
    );
  }
  return { any, recurring };
};

const blockDamagePathStatus = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly blockId: string;
  readonly ceiling: number;
}): { readonly any: boolean; readonly recurring: boolean } => {
  const { index, world, state, replenishingItems, blockId, ceiling } = params;
  const { registry } = index;
  const idx = registry.blockIds.get(blockId);
  const block = idx === undefined ? undefined : registry.blocks[idx];
  const mat = block?.solid ? registry.blockMaterials.get(block.material) : undefined;
  if (!mat?.breakable || mat.durability <= 0) {
    return { any: false, recurring: false };
  }
  const repairFloor = damageAtCondition(ceiling, mat.durability);
  let any = false;
  for (const source of collectWorldBlowSources({ index, world, state, replenishingItems, includeCutTools: true })) {
    if (
      blowSourceProducesRepairableDamage({
        source,
        resistance: mat.resistance,
        minimumStrength: mat.minimumStrength,
        durability: mat.durability,
        repairFloor,
      })
    ) {
      any = true;
      if (source.recurring) {
        return { any: true, recurring: true };
      }
    }
  }
  return { any, recurring: false };
};

const itemDamagePathStatus = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly itemId: string;
  readonly ceiling: number;
}): { readonly any: boolean; readonly recurring: boolean } => {
  const { index, world, state, replenishingItems, itemId, ceiling } = params;
  const { registry } = index;
  const def = registry.items.get(itemId);
  if (!def) {
    return { any: false, recurring: false };
  }
  let any = false;
  let recurring = false;
  const meleeWear = def.weapon?.melee.wearPerHit ?? 0;
  if ((world.hasActors || world.hasSolidWorld) && conditionStepWearValid(meleeWear, ceiling)) {
    return { any: true, recurring: true };
  }
  const wear = wearableWearStatus(registry, world, def);
  any = any || wear.any;
  recurring = recurring || wear.recurring;
  const att = attachmentWearStatus({ index, world, state, replenishingItems, def, ceiling });
  any = any || att.any;
  recurring = recurring || att.recurring;
  if (!any) {
    const bins = world.damagedItemBins.get(itemId) ?? [];
    any = bins.some((bin) => bin.count > 0 && bin.condition < ceiling - EPSILON);
  }
  return { any, recurring };
};

const repairDamageStatus = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): { readonly any: boolean; readonly recurring: boolean } => {
  const { index, world, state, replenishingItems, recipe } = params;
  const ceiling = safeRepairCeiling(index.registry, recipe);
  if (recipe.repair?.entity !== undefined) {
    return entityDamagePathStatus({
      index,
      world,
      state,
      replenishingItems,
      entityId: recipe.repair.entity,
      ceiling,
    });
  }
  if (recipe.repair?.block !== undefined) {
    return blockDamagePathStatus({
      index,
      world,
      state,
      replenishingItems,
      blockId: recipe.repair.block,
      ceiling,
    });
  }
  if (!('item' in recipe.result)) {
    return { any: false, recurring: false };
  }
  return itemDamagePathStatus({
    index,
    world,
    state,
    replenishingItems,
    itemId: recipe.result.item,
    ceiling,
  });
};

export const hasRecurringRepairWear = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): boolean =>
  repairTargetReachable(params.index.registry, params.world, params.state, params.recipe) &&
  repairDamageStatus(params).recurring;

export const repairHasDamageOrWearPath = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): boolean =>
  repairTargetReachable(params.index.registry, params.world, params.state, params.recipe) &&
  repairDamageStatus(params).any;

/** Unified repair admission predicate shared by closure execution, diagnostics, zero-book witnesses and sink lints. */
export const repairExecutabilityIssue = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): RepairExecutabilityIssue | undefined => {
  if (!repairTargetReachable(params.index.registry, params.world, params.state, params.recipe)) {
    return 'missing-target';
  }
  return repairDamageStatus(params).any ? undefined : 'no-damage-path';
};

// ---- R2.2: Operating resource replenishment predicate ----

const stationFurnitureReplenishesQuality = (params: {
  readonly index: StaticReachabilityIndex;
  readonly furnId: string;
  readonly unpowered: boolean;
  readonly power: PowerEvaluation;
  readonly quality: string;
  readonly level: number;
}): boolean => {
  const { index, furnId, unpowered, power, quality, level } = params;
  const def = index.registry.furniture.get(furnId);
  if (!def?.workstation || (def.workstation.qualities[quality] ?? 0) < level) {
    return false;
  }
  if (unpowered && !isMachine(def)) {
    return true;
  }
  return isMachine(def) && power.maxCoverGameSecondsByFurniture.get(furnId) === Number.POSITIVE_INFINITY;
};

const qualityReplenishesViaStation = (params: {
  readonly index: StaticReachabilityIndex;
  readonly unpoweredWorkstations: ReadonlySet<string>;
  readonly power: PowerEvaluation;
  readonly quality: string;
  readonly level: number;
}): boolean => {
  const { index, unpoweredWorkstations, power, quality, level } = params;
  for (const [stationId, furnIds] of index.furnitureByWorkstation) {
    const unpowered = unpoweredWorkstations.has(stationId);
    if (
      furnIds.some((furnId) => stationFurnitureReplenishesQuality({ index, furnId, unpowered, power, quality, level }))
    ) {
      return true;
    }
  }
  return false;
};

const fuelledToolReplenishes = (params: {
  readonly index: StaticReachabilityIndex;
  readonly toolItemId: string;
  readonly durationGameSeconds: number;
  readonly items: ReadonlySet<string>;
  readonly maxConsumableFill: ReadonlyMap<string, number>;
  readonly replenishingItems: ReadonlySet<string>;
  readonly power: PowerEvaluation;
}): boolean => {
  const {
    index,
    toolItemId,
    durationGameSeconds: duration,
    items,
    maxConsumableFill,
    replenishingItems,
    power,
  } = params;
  const slot = index.registry.items.get(toolItemId)?.consumableSlot;
  if (!slot) {
    return true;
  }
  const drain = slot.drainPerGameHour * duration;
  if (drain <= 0) {
    return true;
  }
  return slot.accepts.some((cId) => {
    if (!items.has(cId)) {
      return false;
    }
    if ((maxConsumableFill.get(cId) ?? 0) < drain - EPSILON) {
      return false;
    }
    const cDef = index.registry.items.get(cId);
    if (!cDef?.consumable || cDef.consumable.capacity < drain - EPSILON) {
      return false;
    }
    if (replenishingItems.has(cId)) {
      return true;
    }
    if (cDef.consumable.rechargeable) {
      return (index.chargersAcceptingCell.get(cId) ?? []).some(
        (ch) => power.maxCoverGameSecondsByFurniture.get(ch) === Number.POSITIVE_INFINITY,
      );
    }
    return false;
  });
};

const replenishingStationBonus = (params: {
  readonly index: StaticReachabilityIndex;
  readonly station: string | undefined;
  readonly unpoweredWorkstations: ReadonlySet<string>;
  readonly workstationBonuses: ReadonlyMap<string, number>;
  readonly power: PowerEvaluation;
}): number | undefined => {
  const { index, station, unpoweredWorkstations, workstationBonuses, power } = params;
  if (station === undefined) {
    return 0;
  }
  if (unpoweredWorkstations.has(station)) {
    return workstationBonuses.get(station) ?? 0;
  }
  let bestInfiniteBonus = -1;
  for (const furnId of index.furnitureByWorkstation.get(station) ?? []) {
    if (power.maxCoverGameSecondsByFurniture.get(furnId) === Number.POSITIVE_INFINITY) {
      const bonus = index.registry.furniture.get(furnId)?.workstation?.workFactorBonus ?? 0;
      if (bonus > bestInfiniteBonus) {
        bestInfiniteBonus = bonus;
      }
    }
  }
  return bestInfiniteBonus >= 0 ? bestInfiniteBonus : undefined;
};

const qualityReplenishesForRecipe = (params: {
  readonly index: StaticReachabilityIndex;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly items: ReadonlySet<string>;
  readonly unpoweredWorkstations: ReadonlySet<string>;
  readonly maxConsumableFill: ReadonlyMap<string, number>;
  readonly replenishingItems: ReadonlySet<string>;
  readonly power: PowerEvaluation;
}): boolean => {
  const {
    index,
    quality,
    level,
    durationGameSeconds: duration,
    items,
    unpoweredWorkstations,
    maxConsumableFill,
    replenishingItems,
    power,
  } = params;
  if (qualityReplenishesViaStation({ index, unpoweredWorkstations, power, quality, level })) {
    return true;
  }
  const candidates = (index.itemsByQuality.get(quality) ?? []).filter(
    (entry) => entry.level >= level && items.has(entry.item),
  );
  if (candidates.length === 0) {
    return false;
  }
  if (candidates.some((entry) => !entry.hasConsumableSlot)) {
    return true;
  }
  return candidates.some(({ item }) =>
    fuelledToolReplenishes({
      index,
      toolItemId: item,
      durationGameSeconds: duration,
      items,
      maxConsumableFill,
      replenishingItems,
      power,
    }),
  );
};

/**
 * True iff a recipe's non-component operating resources (workstation power, fuelled tool consumables, heat)
 * can support unbounded repeated executions rather than exhausting a finite generator tank or finite cartridge.
 */
export const recipeOperatingResourcesReplenish = (params: {
  readonly index: StaticReachabilityIndex;
  readonly recipe: RecipeDef;
  readonly items: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly unpoweredWorkstations: ReadonlySet<string>;
  readonly workstationBonuses: ReadonlyMap<string, number>;
  readonly maxConsumableFill: ReadonlyMap<string, number>;
  readonly replenishingItems: ReadonlySet<string>;
  readonly power: PowerEvaluation;
}): boolean => {
  const {
    index,
    recipe,
    items,
    skills,
    unpoweredWorkstations,
    workstationBonuses,
    maxConsumableFill,
    replenishingItems,
    power,
  } = params;
  if (!heatAvailable(0)) {
    return false;
  }
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  const replenishingBonus = replenishingStationBonus({
    index,
    station,
    unpoweredWorkstations,
    workstationBonuses,
    power,
  });
  if (replenishingBonus === undefined) {
    return false;
  }
  const durationGameSeconds = recipeWorkDurationSeconds(index.registry, recipe, skills, replenishingBonus);
  return Object.entries(recipe.qualities).every(([quality, level]) =>
    qualityReplenishesForRecipe({
      index,
      quality,
      level,
      durationGameSeconds,
      items,
      unpoweredWorkstations,
      maxConsumableFill,
      replenishingItems,
      power,
    }),
  );
};

// ---- Shared SkillClosureView & MutableFinitePool ----

export interface SkillClosureView {
  readonly items: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly cartridges: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly skills: Map<string, number>;
  readonly unpoweredWorkstations: ReadonlySet<string>;
  readonly workstationBonuses: ReadonlyMap<string, number>;
  readonly maxConsumableFill: ReadonlyMap<string, number>;
  readonly power: PowerEvaluation;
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
  readonly condition: number;
}

interface DamagedFurnitureSlot {
  count: number;
  readonly damage: number;
  readonly durability: number;
}

interface EmbeddedLiquidEntry {
  readonly item: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly burnShare: number;
  readonly sourceIdx?: number | undefined;
  consumed: boolean;
}

interface PoolConeFilter {
  readonly cone: RelevanceCone;
  readonly mode: 'onlyCone' | 'outsideCone';
}

const matchesConeFilter = (inCone: boolean, filter: PoolConeFilter | undefined): boolean => {
  if (filter === undefined) {
    return true;
  }
  return filter.mode === 'onlyCone' ? inCone : !inCone;
};

interface MutableFinitePool {
  readonly stock: Map<string, number>;
  readonly liquids: Map<string, number>;
  readonly consumableCharge: Map<string, number>;
  readonly machineCoverGameSeconds: Map<string, number>;
  readonly damagedItems: Map<string, DamagedItemSlot[]>;
  readonly damagedFurniture: Map<string, DamagedFurnitureSlot[]>;
  readonly embeddedLiquids: EmbeddedLiquidEntry[];
}

const cloneFinitePool = (pool: MutableFinitePool): MutableFinitePool => ({
  stock: new Map(pool.stock),
  liquids: new Map(pool.liquids),
  consumableCharge: new Map(pool.consumableCharge),
  machineCoverGameSeconds: new Map(pool.machineCoverGameSeconds),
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
  if (amount <= EPSILON) {
    return true;
  }
  const current = map.get(key) ?? 0;
  if (current === Number.POSITIVE_INFINITY) {
    return true;
  }
  if (current < amount - EPSILON) {
    return false;
  }
  const next = current - amount;
  if (next <= EPSILON) {
    map.delete(key);
  } else {
    map.set(key, next);
  }
  return true;
};

const addDamagedItemSlot = (map: Map<string, DamagedItemSlot[]>, itemId: string, count: number, condition: number) => {
  if (count <= 0 || condition >= 1 - EPSILON) {
    return;
  }
  let list = map.get(itemId);
  if (!list) {
    list = [];
    map.set(itemId, list);
  }
  const existing = list.find((s) => Math.abs(s.condition - condition) <= EPSILON);
  if (existing) {
    existing.count =
      existing.count === Number.POSITIVE_INFINITY || count === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_FINITE_STOCK, existing.count + count);
  } else {
    list.push({ count, condition });
  }
};

const addDamagedFurnitureSlot = (params: {
  readonly map: Map<string, DamagedFurnitureSlot[]>;
  readonly furnitureId: string;
  readonly count: number;
  readonly damage: number;
  readonly durability: number;
}): void => {
  const { map, furnitureId, count, damage, durability } = params;
  if (count <= 0 || damage <= EPSILON || damage >= durability - EPSILON) {
    return;
  }
  let list = map.get(furnitureId);
  if (!list) {
    list = [];
    map.set(furnitureId, list);
  }
  const existing = list.find((s) => Math.abs(s.damage - damage) <= EPSILON && s.durability === durability);
  if (existing) {
    existing.count = Math.min(MAX_FINITE_STOCK, existing.count + count);
  } else {
    list.push({ count, damage, durability });
  }
};

const poolFurnitureCount = (pool: MutableFinitePool, furnitureId: string): number =>
  (pool.stock.get(`${FURN_REM_PREFIX}${furnitureId}`) ?? 0) +
  (pool.stock.get(`${FURN_FIXED_PREFIX}${furnitureId}`) ?? 0) +
  (pool.stock.get(`${FURN_ESS_PREFIX}${furnitureId}`) ?? 0);

const poolWorkstationActive = (registry: Registry, pool: MutableFinitePool, furnitureId: string): boolean => {
  if (poolFurnitureCount(pool, furnitureId) < 1) {
    return false;
  }
  const def = registry.furniture.get(furnitureId);
  if (!def?.workstation) {
    return false;
  }
  return !isMachine(def) || (pool.machineCoverGameSeconds.get(furnitureId) ?? 0) > EPSILON;
};

const poolMeetsQualityViaItem = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  quality: string,
  required: { readonly level: number; readonly excludeItem?: string | undefined },
): boolean => {
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (entry.level < required.level) {
      continue;
    }
    const need = required.excludeItem === entry.item ? 2 : 1;
    if ((pool.stock.get(entry.item) ?? 0) >= need) {
      return true;
    }
  }
  return false;
};

const poolMeetsQualityViaWorkstation = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  quality: string,
  required: { readonly level: number; readonly excludeFurniture?: string | undefined },
): boolean => {
  const { registry } = index;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const furnId of furnIds) {
      const def = registry.furniture.get(furnId);
      if (!def?.workstation || (def.workstation.qualities[quality] ?? 0) < required.level) {
        continue;
      }
      const need = required.excludeFurniture === furnId ? 2 : 1;
      if (poolFurnitureCount(pool, furnId) >= need && poolWorkstationActive(registry, pool, furnId)) {
        return true;
      }
    }
  }
  return false;
};

/** Checks quality satisfaction strictly against SURVIVING tools & operational workstations in `pool` (R2.2). */
const poolMeetsQualities = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  qualities: Readonly<Record<string, number>> | undefined,
  exclude?: { readonly item?: string; readonly furniture?: string },
): boolean => {
  if (!qualities) {
    return true;
  }
  return Object.entries(qualities).every(
    ([quality, level]) =>
      poolMeetsQualityViaItem(index, pool, quality, { level, excludeItem: exclude?.item }) ||
      poolMeetsQualityViaWorkstation(index, pool, quality, { level, excludeFurniture: exclude?.furniture }),
  );
};

const poolHandheldLevelForModifier = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  quality: string,
  excludeItem?: string,
): number => {
  let best = 0;
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    const need = excludeItem === entry.item ? 2 : 1;
    if (entry.level > best && (pool.stock.get(entry.item) ?? 0) >= need) {
      best = entry.level;
    }
  }
  return Math.min(MAX_TOOL_QUALITY_LEVEL, best);
};

const poolHasFillableVesselFor = (index: StaticReachabilityIndex, pool: MutableFinitePool, liquid: string): boolean =>
  (index.fillableVesselsByLiquid.get(liquid) ?? []).some((v) => (pool.stock.get(v) ?? 0) >= 1) ||
  index.anyFillableVessels.some((v) => (pool.stock.get(v) ?? 0) >= 1);

const creditConsumableToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly count: number;
  readonly chargeShare: number;
  readonly filter?: PoolConeFilter | undefined;
}): void => {
  const { index, pool, itemId, count, chargeShare, filter } = params;
  const def = index.registry.items.get(itemId);
  if (
    !(def?.consumable && chargeShare > 0 && matchesConeFilter(filter?.cone.consumables.has(itemId) ?? true, filter))
  ) {
    return;
  }
  const added =
    count === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : def.consumable.capacity * Math.min(1, chargeShare) * count;
  addStock(pool.consumableCharge, itemId, added, MAX_LIQUID_STOCK);
};

const creditItemToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly count: number;
  readonly chargeShare?: number | undefined;
  readonly filter?: PoolConeFilter | undefined;
}): void => {
  const { index, pool, itemId, count, chargeShare = 1, filter } = params;
  if (count <= 0) {
    return;
  }
  if (matchesConeFilter(filter?.cone.items.has(itemId) ?? true, filter)) {
    addStock(pool.stock, itemId, count);
  }
  const def = index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  creditConsumableToPool({ index, pool, itemId, count, chargeShare, filter });
  const { vessel } = def;
  if (
    vessel?.initialContents.kind === 'filled' &&
    vessel.initialContents.volumeMicrolitres > 0 &&
    matchesConeFilter(filter?.cone.liquids.has(vessel.initialContents.liquid) ?? true, filter)
  ) {
    addStock(
      pool.liquids,
      vessel.initialContents.liquid,
      count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : vessel.initialContents.volumeMicrolitres * count,
      MAX_LIQUID_STOCK,
    );
  }
};

const scaleRollAmount = (amount: number, rolls: number): number =>
  rolls === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : amount * rolls;

const applyLootOptionItems = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly option: LootRollOption;
  readonly rolls: number;
  readonly filter?: PoolConeFilter | undefined;
}): void => {
  const { index, pool, option, rolls, filter } = params;
  for (const entry of option.items) {
    const total = scaleRollAmount(entry.count, rolls);
    if (matchesConeFilter(filter?.cone.items.has(entry.item) ?? true, filter)) {
      addStock(pool.stock, entry.item, total);
    }
    creditConsumableToPool({
      index,
      pool,
      itemId: entry.item,
      count: total,
      chargeShare: entry.chargeShare ?? 1,
      filter,
    });
  }
};

const applyLootOptionToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly option: LootRollOption;
  readonly rolls: number;
  readonly filter?: PoolConeFilter | undefined;
}): void => {
  const { pool, option, rolls, filter } = params;
  applyLootOptionItems(params);
  for (const liq of option.liquids) {
    if (matchesConeFilter(filter?.cone.liquids.has(liq.liquid) ?? true, filter)) {
      addStock(pool.liquids, liq.liquid, scaleRollAmount(liq.volumeMicrolitres, rolls), MAX_LIQUID_STOCK);
    }
  }
  for (const dmg of option.damagedItems) {
    if (matchesConeFilter(filter?.cone.damagedItems.has(dmg.item) ?? true, filter)) {
      addDamagedItemSlot(pool.damagedItems, dmg.item, scaleRollAmount(dmg.count, rolls), dmg.condition);
    }
  }
  for (const sub of option.subRolls) {
    if (matchesConeFilter(filter?.cone.lootBudgets.has(sub.budgetId) ?? true, filter)) {
      addStock(pool.stock, `${LOOT_PREFIX}${sub.budgetId}`, scaleRollAmount(sub.count, rolls));
    }
  }
};

const applyVariantFurnitureToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly pool: MutableFinitePool;
  readonly list: readonly { readonly furniture: string; readonly count: number }[];
  readonly prefix: string;
  readonly filter?: PoolConeFilter | undefined;
}): void => {
  const { index, world, pool, list, prefix, filter } = params;
  for (const f of list) {
    if (!matchesConeFilter(filter?.cone.furniture.has(f.furniture) ?? true, filter)) {
      continue;
    }
    if (world.destructibleFurniture.has(f.furniture)) {
      addStock(pool.stock, `${prefix}${f.furniture}`, f.count);
      for (const slot of index.partBlueprintByFurniture.get(f.furniture)?.slots ?? []) {
        addStock(pool.stock, `${SLOT_PREFIX}${f.furniture}:${slot.id}`, f.count);
      }
    } else {
      addStock(pool.stock, `${FURN_ESS_PREFIX}${f.furniture}`, f.count);
    }
  }
};

const applyVariantDamageToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly variant: PlacementVariantDelta;
  readonly filter?: PoolConeFilter | undefined;
}): void => {
  const { index, pool, variant, filter } = params;
  for (const dmg of variant.damagedItems) {
    if (matchesConeFilter(filter?.cone.damagedItems.has(dmg.item) ?? true, filter)) {
      addDamagedItemSlot(pool.damagedItems, dmg.item, dmg.count, dmg.condition);
    }
  }
  for (const dmg of variant.damagedFurniture) {
    if (!matchesConeFilter(filter?.cone.damagedFurniture.has(dmg.furniture) ?? true, filter)) {
      continue;
    }
    const def = index.registry.furniture.get(dmg.furniture);
    if (def && def.breach.durability > 0) {
      addDamagedFurnitureSlot({
        map: pool.damagedFurniture,
        furnitureId: dmg.furniture,
        count: dmg.count,
        damage: dmg.wear * def.breach.durability,
        durability: def.breach.durability,
      });
    }
  }
};

const applyVariantEmbeddedLiquidsToPool = (
  pool: MutableFinitePool,
  variant: PlacementVariantDelta,
  filter?: PoolConeFilter | undefined,
): void => {
  for (const emb of variant.embeddedLiquids) {
    const inCone = filter ? filter.cone.items.has(emb.item) || filter.cone.liquids.has(emb.entry.liquid) : true;
    if (matchesConeFilter(inCone, filter)) {
      pool.embeddedLiquids.push({
        item: emb.item,
        liquid: emb.entry.liquid,
        volumeMicrolitres: emb.entry.volumeMicrolitres,
        burnShare: emb.entry.burnShare,
        consumed: false,
      });
    }
  }
};

const applyVariantDamageAndExtrasToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly variant: PlacementVariantDelta;
  readonly filter?: PoolConeFilter | undefined;
}): void => {
  const { pool, variant, filter } = params;
  applyVariantDamageToPool(params);
  for (const b of variant.boardings) {
    if (matchesConeFilter(filter?.cone.boardings.has(b.boarding) ?? true, filter)) {
      addStock(pool.stock, `${BOARDING_PREFIX}${b.boarding}`, b.count);
    }
  }
  for (const roll of variant.lootRolls) {
    if (matchesConeFilter(filter?.cone.lootBudgets.has(roll.budgetId) ?? true, filter)) {
      addStock(pool.stock, `${LOOT_PREFIX}${roll.budgetId}`, roll.rolls);
    }
  }
  applyVariantEmbeddedLiquidsToPool(pool, variant, filter);
  for (const childId of variant.childGroups) {
    if (matchesConeFilter(filter?.cone.choiceGroups.has(childId) ?? true, filter)) {
      addStock(pool.stock, `${CHOICE_PREFIX}${childId}`, 1);
    }
  }
};

const applyVariantDeltaToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly pool: MutableFinitePool;
  readonly variant: PlacementVariantDelta;
  readonly filter?: PoolConeFilter | undefined;
}): void => {
  const { index, world, pool, variant, filter } = params;
  for (const entry of variant.items) {
    if (matchesConeFilter(filter?.cone.items.has(entry.item) ?? true, filter)) {
      addStock(pool.stock, entry.item, entry.count);
    }
    creditConsumableToPool({
      index,
      pool,
      itemId: entry.item,
      count: entry.count,
      chargeShare: entry.chargeShare ?? 1,
      filter,
    });
  }
  for (const liq of variant.liquids) {
    if (matchesConeFilter(filter?.cone.liquids.has(liq.liquid) ?? true, filter)) {
      addStock(pool.liquids, liq.liquid, liq.volumeMicrolitres, MAX_LIQUID_STOCK);
    }
  }
  applyVariantFurnitureToPool({
    index,
    world,
    pool,
    list: variant.removableFurniture,
    prefix: FURN_REM_PREFIX,
    filter,
  });
  applyVariantFurnitureToPool({ index, world, pool, list: variant.fixedFurniture, prefix: FURN_FIXED_PREFIX, filter });
  applyVariantDamageAndExtrasToPool({ index, pool, variant, filter });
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

// ---- Exact Relevance Cone & Connected Component Partitioning (R2.3) ----

interface RelevanceCone {
  readonly roles: string[];
  readonly goalLevels: Map<string, number>;
  readonly items: Set<string>;
  readonly liquids: Set<string>;
  readonly furniture: Set<string>;
  readonly boardings: Set<string>;
  readonly vehicleKeys: Set<string>;
  readonly lootBudgets: Set<string>;
  readonly choiceGroups: Set<string>;
  readonly consumables: Set<string>;
  readonly machines: Set<string>;
  readonly damagedItems: Set<string>;
  readonly damagedFurniture: Set<string>;
  readonly recipes: Set<RecipeDef>;
  readonly trainingRecipes: Set<RecipeDef>;
  readonly shotCalibres: Map<string, { readonly awards: readonly PracticeAward[] }>;
  /** Items consumed ONLY by firearm shots (never by any recipe, recovery, or tool in the cone). */
  readonly pureShotAmmo: Set<string>;
}

const emptyCone = (roles: string[]): RelevanceCone => ({
  roles,
  goalLevels: new Map(),
  items: new Set(),
  liquids: new Set(),
  furniture: new Set(),
  boardings: new Set(),
  vehicleKeys: new Set(),
  lootBudgets: new Set(),
  choiceGroups: new Set(),
  consumables: new Set(),
  machines: new Set(),
  damagedItems: new Set(),
  damagedFurniture: new Set(),
  recipes: new Set(),
  trainingRecipes: new Set(),
  shotCalibres: new Map(),
  pureShotAmmo: new Set(),
});

interface ConeBuildCtx {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly executableRecipes: readonly RecipeDef[];
  readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
  readonly recipesByOutputItem: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly recipesByOutputEntity: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly recipesByOutputLiquid: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly itemDisassemblySources: ReadonlyMap<string, readonly string[]>;
  readonly itemSalvageSources: ReadonlyMap<string, readonly string[]>;
  readonly itemUnpackSources: ReadonlyMap<string, readonly string[]>;
  readonly itemServingSources: ReadonlyMap<string, readonly string[]>;
  readonly furnTakeApartSources: ReadonlyMap<string, readonly string[]>;
  readonly furnRuinSources: ReadonlyMap<string, readonly string[]>;
  readonly furnHousingSources: ReadonlyMap<string, readonly string[]>;
  readonly boardingSources: ReadonlyMap<string, readonly string[]>;
  readonly vehicleSources: ReadonlyMap<string, readonly { readonly vIdx: number; readonly fittingId: string }[]>;
}

const pushListEntry = <T>(map: Map<string, T[]>, key: string, val: T): void => {
  const list = map.get(key);
  if (list) {
    list.push(val);
  } else {
    map.set(key, [val]);
  }
};

const indexRecipeOutputMaps = (index: StaticReachabilityIndex, executableRecipes: readonly RecipeDef[]) => {
  const recipesByOutputItem = new Map<string, RecipeDef[]>();
  const recipesByOutputEntity = new Map<string, RecipeDef[]>();
  const recipesByOutputLiquid = new Map<string, RecipeDef[]>();
  for (const recipe of executableRecipes) {
    if (isRepairRecipe(recipe)) {
      continue;
    }
    if ('item' in recipe.result) {
      pushListEntry(recipesByOutputItem, recipe.result.item, recipe);
      const liq = index.initialLiquidByVessel.get(recipe.result.item);
      if (liq !== undefined) {
        pushListEntry(recipesByOutputLiquid, liq, recipe);
      }
    } else if ('entity' in recipe.result) {
      pushListEntry(recipesByOutputEntity, recipe.result.entity, recipe);
    }
  }
  return { recipesByOutputItem, recipesByOutputEntity, recipesByOutputLiquid };
};

const indexItemRecoveryMaps = (index: StaticReachabilityIndex, state: SkillClosureView) => {
  const itemDisassemblySources = new Map<string, string[]>();
  const itemSalvageSources = new Map<string, string[]>();
  const itemUnpackSources = new Map<string, string[]>();
  const itemServingSources = new Map<string, string[]>();
  for (const itemId of state.items) {
    const def = index.registry.items.get(itemId);
    if (!def) {
      continue;
    }
    if (def.serving?.empty !== undefined) {
      pushListEntry(itemServingSources, def.serving.empty, itemId);
    }
    if (def.unpack) {
      pushListEntry(itemUnpackSources, def.unpack.item, itemId);
    }
    for (const s of def.salvage ?? []) {
      pushListEntry(itemSalvageSources, s.item, itemId);
    }
    for (const y of def.disassembly?.yields ?? []) {
      pushListEntry(itemDisassemblySources, y.item, itemId);
    }
  }
  return { itemDisassemblySources, itemSalvageSources, itemUnpackSources, itemServingSources };
};

const indexSingleFurnitureRecovery = (params: {
  readonly index: StaticReachabilityIndex;
  readonly furnId: string;
  readonly def: NonNullable<ReturnType<Registry['furniture']['get']>>;
  readonly furnTakeApartSources: Map<string, string[]>;
  readonly furnRuinSources: Map<string, string[]>;
  readonly furnHousingSources: Map<string, string[]>;
}): void => {
  const { index, furnId, def, furnTakeApartSources, furnRuinSources, furnHousingSources } = params;
  if (!isNonBodyDoor(def) && def.ruin) {
    for (const d of def.ruin.debris) {
      pushListEntry(furnRuinSources, d.item, furnId);
    }
  }
  if (def.window) {
    pushListEntry(furnRuinSources, def.window.shards.item, furnId);
  }
  for (const y of def.takeApart?.yield?.yields ?? []) {
    pushListEntry(furnTakeApartSources, y.item, furnId);
  }
  for (const slot of index.partBlueprintByFurniture.get(furnId)?.slots ?? []) {
    if (slot.initial) {
      pushListEntry(furnHousingSources, slot.initial.item, furnId);
    }
    if (slot.failed) {
      pushListEntry(furnHousingSources, slot.failed.item, furnId);
    }
  }
};

const indexFurnitureRecoveryMaps = (index: StaticReachabilityIndex, world: WorldSources, state: SkillClosureView) => {
  const furnTakeApartSources = new Map<string, string[]>();
  const furnRuinSources = new Map<string, string[]>();
  const furnHousingSources = new Map<string, string[]>();
  for (const furnId of new Set([...world.placedFurniture, ...state.craftableEntities])) {
    if (!(world.destructibleFurniture.has(furnId) || state.craftableEntities.has(furnId))) {
      continue;
    }
    const def = index.registry.furniture.get(furnId);
    if (def) {
      indexSingleFurnitureRecovery({ index, furnId, def, furnTakeApartSources, furnRuinSources, furnHousingSources });
    }
  }
  return { furnTakeApartSources, furnRuinSources, furnHousingSources };
};

const buildReverseSourceMaps = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: SkillClosureView,
  executableRecipes: readonly RecipeDef[],
) => {
  const boardingSources = new Map<string, string[]>();
  for (const bId of world.placedBoardings) {
    for (const y of index.registry.boardings.get(bId)?.takeApart?.yields ?? []) {
      pushListEntry(boardingSources, y.item, bId);
    }
  }
  const vehicleSources = new Map<string, { readonly vIdx: number; readonly fittingId: string }[]>();
  for (const [vIdx, veh] of world.vehicles.entries()) {
    for (const fit of vehicleFittingPlan(index.registry, veh.blueprint, veh.removed)) {
      if (fit.removable) {
        pushListEntry(vehicleSources, fit.part, { vIdx, fittingId: fit.id });
      }
    }
  }
  return {
    ...indexRecipeOutputMaps(index, executableRecipes),
    ...indexItemRecoveryMaps(index, state),
    ...indexFurnitureRecoveryMaps(index, world, state),
    boardingSources,
    vehicleSources,
  };
};

interface ConeEnqueueHandles {
  readonly addItem: (id: string) => void;
  readonly addLiquid: (id: string) => void;
  readonly addFurn: (id: string) => void;
  readonly addRecipe: (r: RecipeDef) => void;
}

const addToolConsumablesToCone = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  toolItemId: string,
  handles: ConeEnqueueHandles,
): void => {
  const { index, state } = ctx;
  const slot = index.registry.items.get(toolItemId)?.consumableSlot;
  for (const cId of slot?.accepts ?? []) {
    if (!state.items.has(cId)) {
      continue;
    }
    cone.consumables.add(cId);
    handles.addItem(cId);
    for (const ch of index.chargersAcceptingCell.get(cId) ?? []) {
      if (state.power.operationalChargers.has(ch)) {
        cone.machines.add(ch);
        handles.addFurn(ch);
      }
    }
  }
};

const addWorkstationQualitiesToCone = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly quality: string;
  readonly level: number;
  readonly addFurn: (id: string) => void;
}): void => {
  const { ctx, cone, quality, level, addFurn } = params;
  const { index, world, state } = ctx;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      const def = index.registry.furniture.get(fId);
      if (
        def?.workstation &&
        (def.workstation.qualities[quality] ?? 0) >= level &&
        (world.placedFurniture.has(fId) || state.craftableEntities.has(fId))
      ) {
        addFurn(fId);
        if (isMachine(def)) {
          cone.machines.add(fId);
        }
      }
    }
  }
};

const addQualityToolsToCone = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly handles: ConeEnqueueHandles;
  readonly includeConsumables: boolean;
}): void => {
  const { ctx, cone, qualities, handles, includeConsumables } = params;
  if (!qualities) {
    return;
  }
  const { index, state } = ctx;
  for (const [quality, level] of Object.entries(qualities)) {
    for (const entry of index.itemsByQuality.get(quality) ?? []) {
      if (entry.level >= level && state.items.has(entry.item)) {
        handles.addItem(entry.item);
        if (includeConsumables && entry.hasConsumableSlot) {
          addToolConsumablesToCone(ctx, cone, entry.item, handles);
        }
      }
    }
    addWorkstationQualitiesToCone({ ctx, cone, quality, level, addFurn: handles.addFurn });
  }
};

const addToolModifiersToCone = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  yields: readonly { readonly toolModifier?: { readonly quality: string } | undefined }[] | undefined,
  handles: ConeEnqueueHandles,
): void => {
  for (const y of yields ?? []) {
    if (y.toolModifier) {
      addQualityToolsToCone({
        ctx,
        cone,
        qualities: { [y.toolModifier.quality]: 1 },
        handles,
        includeConsumables: false,
      });
    }
  }
};

const expandConeRecipeComponents = (ctx: ConeBuildCtx, recipe: RecipeDef, handles: ConeEnqueueHandles): void => {
  const { state, replenishing } = ctx;
  for (const group of recipe.components) {
    if (group.some((a) => ('item' in a ? replenishing.items.has(a.item) : replenishing.liquids.has(a.liquid)))) {
      continue;
    }
    for (const alt of group) {
      if ('item' in alt && state.items.has(alt.item)) {
        handles.addItem(alt.item);
      } else if ('liquid' in alt && state.filledLiquids.has(alt.liquid)) {
        handles.addLiquid(alt.liquid);
      }
    }
  }
};

const expandConeRecipeWorkstation = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  recipe: RecipeDef,
  handles: ConeEnqueueHandles,
): void => {
  if (typeof recipe.workstation !== 'string') {
    return;
  }
  const { index, world, state } = ctx;
  for (const fId of index.furnitureByWorkstation.get(recipe.workstation) ?? []) {
    if (!(world.placedFurniture.has(fId) || state.craftableEntities.has(fId))) {
      continue;
    }
    handles.addFurn(fId);
    if (isMachine(index.registry.furniture.get(fId)!)) {
      cone.machines.add(fId);
    }
  }
};

const expandConeRecipe = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  recipe: RecipeDef,
  handles: ConeEnqueueHandles,
): void => {
  const { index, world, state, replenishing } = ctx;
  expandConeRecipeComponents(ctx, recipe, handles);
  addQualityToolsToCone({ ctx, cone, qualities: recipe.qualities, handles, includeConsumables: true });
  expandConeRecipeWorkstation(ctx, cone, recipe, handles);
  if (
    isRepairRecipe(recipe) &&
    !hasRecurringRepairWear({ index, world, state, replenishingItems: replenishing.items, recipe })
  ) {
    if (recipe.repair?.entity !== undefined) {
      cone.damagedFurniture.add(recipe.repair.entity);
    } else if (recipe.repair?.block === undefined && 'item' in recipe.result) {
      cone.damagedItems.add(recipe.result.item);
    }
  }
};

const expandConeItemVehicles = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  itemId: string,
  handles: ConeEnqueueHandles,
): void => {
  const { index, world } = ctx;
  for (const vs of ctx.vehicleSources.get(itemId) ?? []) {
    const veh = world.vehicles[vs.vIdx]!;
    const plan = vehicleFittingPlan(index.registry, veh.blueprint, veh.removed);
    const addFittingWithDependants = (fitId: string) => {
      const key = `${VEHICLE_PREFIX}${vs.vIdx}:${fitId}`;
      if (cone.vehicleKeys.has(key)) {
        return;
      }
      cone.vehicleKeys.add(key);
      const fit = plan.find((f) => f.id === fitId);
      if (fit && fit.qualities.length > 0) {
        addQualityToolsToCone({
          ctx,
          cone,
          qualities: Object.fromEntries(fit.qualities),
          handles,
          includeConsumables: false,
        });
      }
      for (const other of plan) {
        if (other.supportedBy.includes(fitId)) {
          addFittingWithDependants(other.id);
        }
      }
    };
    addFittingWithDependants(vs.fittingId);
  }
};

const expandConeItemFurnitureAndBoardings = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  itemId: string,
  handles: ConeEnqueueHandles,
): void => {
  const { index } = ctx;
  for (const fId of ctx.furnRuinSources.get(itemId) ?? []) {
    handles.addFurn(fId);
  }
  for (const fId of ctx.furnTakeApartSources.get(itemId) ?? []) {
    handles.addFurn(fId);
    const work = index.registry.furniture.get(fId)?.takeApart?.yield;
    addQualityToolsToCone({ ctx, cone, qualities: work?.qualities, handles, includeConsumables: false });
    addToolModifiersToCone(ctx, cone, work?.yields, handles);
  }
  for (const fId of ctx.furnHousingSources.get(itemId) ?? []) {
    handles.addFurn(fId);
    for (const slot of index.partBlueprintByFurniture.get(fId)?.slots ?? []) {
      if (slot.initial?.item === itemId || slot.failed?.item === itemId) {
        addQualityToolsToCone({ ctx, cone, qualities: slot.service.qualities, handles, includeConsumables: false });
      }
    }
  }
  for (const bId of ctx.boardingSources.get(itemId) ?? []) {
    cone.boardings.add(bId);
    const work = index.registry.boardings.get(bId)?.takeApart;
    addQualityToolsToCone({ ctx, cone, qualities: work?.qualities, handles, includeConsumables: false });
  }
};

const expandConeItem = (ctx: ConeBuildCtx, cone: RelevanceCone, itemId: string, handles: ConeEnqueueHandles): void => {
  const { index } = ctx;
  for (const r of ctx.recipesByOutputItem.get(itemId) ?? []) {
    handles.addRecipe(r);
  }
  for (const src of ctx.itemServingSources.get(itemId) ?? []) {
    handles.addItem(src);
  }
  for (const src of ctx.itemSalvageSources.get(itemId) ?? []) {
    handles.addItem(src);
  }
  for (const src of ctx.itemUnpackSources.get(itemId) ?? []) {
    handles.addItem(src);
    addQualityToolsToCone({
      ctx,
      cone,
      qualities: index.registry.items.get(src)?.unpack?.qualities,
      handles,
      includeConsumables: false,
    });
  }
  for (const src of ctx.itemDisassemblySources.get(itemId) ?? []) {
    handles.addItem(src);
    const dis = index.registry.items.get(src)?.disassembly;
    addQualityToolsToCone({ ctx, cone, qualities: dis?.qualities, handles, includeConsumables: false });
    addToolModifiersToCone(ctx, cone, dis?.yields, handles);
  }
  expandConeItemFurnitureAndBoardings(ctx, cone, itemId, handles);
  expandConeItemVehicles(ctx, cone, itemId, handles);
};

const expandConeLiquid = (ctx: ConeBuildCtx, cone: RelevanceCone, liq: string, handles: ConeEnqueueHandles): void => {
  const { index, world, state } = ctx;
  for (const r of ctx.recipesByOutputLiquid.get(liq) ?? []) {
    handles.addRecipe(r);
  }
  for (const [embItem, entries] of world.embeddedCraftedLiquids) {
    if (!(state.items.has(embItem) && entries.some((e) => e.liquid === liq))) {
      continue;
    }
    handles.addItem(embItem);
    const def = index.registry.items.get(embItem);
    addQualityToolsToCone({ ctx, cone, qualities: def?.disassembly?.qualities, handles, includeConsumables: false });
    for (const v of [...(index.fillableVesselsByLiquid.get(liq) ?? []), ...index.anyFillableVessels]) {
      if (state.items.has(v)) {
        handles.addItem(v);
      }
    }
  }
};

const markConeLootBudgets = (world: WorldSources, cone: RelevanceCone): void => {
  const budgetTouchesCone = new Map<string, boolean>();
  const checkBudget = (budgetId: string, visiting: Set<string>): boolean => {
    const cached = budgetTouchesCone.get(budgetId);
    if (cached !== undefined) {
      return cached;
    }
    if (visiting.has(budgetId)) {
      return false;
    }
    const budget = world.lootRollBudgets.get(budgetId);
    if (!budget) {
      budgetTouchesCone.set(budgetId, false);
      return false;
    }
    visiting.add(budgetId);
    const hit = budget.options.some(
      (opt) =>
        opt.items.some((e) => cone.items.has(e.item)) ||
        opt.liquids.some((l) => cone.liquids.has(l.liquid)) ||
        opt.damagedItems.some((d) => cone.damagedItems.has(d.item)) ||
        opt.subRolls.some((s) => checkBudget(s.budgetId, visiting)),
    );
    visiting.delete(budgetId);
    budgetTouchesCone.set(budgetId, hit);
    if (hit) {
      cone.lootBudgets.add(budgetId);
    }
    return hit;
  };
  for (const budgetId of world.lootRollBudgets.keys()) {
    checkBudget(budgetId, new Set());
  }
};

const variantTouchesCone = (
  v: PlacementVariantDelta,
  cone: RelevanceCone,
  checkGroup: (groupId: string) => boolean,
): boolean =>
  v.items.some((e) => cone.items.has(e.item)) ||
  v.liquids.some((l) => cone.liquids.has(l.liquid)) ||
  v.damagedItems.some((d) => cone.damagedItems.has(d.item)) ||
  v.damagedFurniture.some((d) => cone.damagedFurniture.has(d.furniture)) ||
  v.removableFurniture.some((f) => cone.furniture.has(f.furniture)) ||
  v.fixedFurniture.some((f) => cone.furniture.has(f.furniture)) ||
  v.boardings.some((b) => cone.boardings.has(b.boarding)) ||
  v.embeddedLiquids.some((e) => cone.liquids.has(e.entry.liquid) || cone.items.has(e.item)) ||
  v.lootRolls.some((r) => cone.lootBudgets.has(r.budgetId)) ||
  v.childGroups.some((c) => checkGroup(c));

const markConeChoiceGroups = (world: WorldSources, cone: RelevanceCone): void => {
  const groupTouchesCone = new Map<string, boolean>();
  const checkGroup = (groupId: string): boolean => {
    const cached = groupTouchesCone.get(groupId);
    if (cached !== undefined) {
      return cached;
    }
    const group = world.placementChoiceGroups.get(groupId);
    if (!group) {
      groupTouchesCone.set(groupId, false);
      return false;
    }
    let hit = false;
    for (const v of group.variants) {
      if (variantTouchesCone(v, cone, checkGroup)) {
        hit = true;
      }
    }
    groupTouchesCone.set(groupId, hit);
    if (hit) {
      cone.choiceGroups.add(groupId);
    }
    return hit;
  };
  for (const groupId of world.placementChoiceGroups.keys()) {
    checkGroup(groupId);
  }
};

const addRecipeComponentItemIds = (recipe: RecipeDef, out: Set<string>): void => {
  for (const group of recipe.components) {
    for (const alt of group) {
      if ('item' in alt) {
        out.add(alt.item);
      }
    }
  }
};

const collectConeNonShotItems = (index: StaticReachabilityIndex, cone: RelevanceCone): Set<string> => {
  const nonShotUsedItems = new Set<string>();
  for (const r of cone.recipes) {
    addRecipeComponentItemIds(r, nonShotUsedItems);
    for (const q of Object.keys(r.qualities)) {
      for (const entry of index.itemsByQuality.get(q) ?? []) {
        nonShotUsedItems.add(entry.item);
      }
    }
  }
  return nonShotUsedItems;
};

const classifyConePureShotAmmo = (index: StaticReachabilityIndex, cone: RelevanceCone): void => {
  const nonShotUsedItems = collectConeNonShotItems(index, cone);
  for (const id of cone.items) {
    const def = index.registry.items.get(id);
    if (def?.disassembly || def?.salvage || def?.unpack || def?.serving?.empty || def?.tool) {
      nonShotUsedItems.add(id);
    }
  }
  for (const cal of cone.shotCalibres.keys()) {
    for (const ammo of index.ammoByCalibre.get(cal) ?? []) {
      if (cone.items.has(ammo) && !nonShotUsedItems.has(ammo)) {
        cone.pureShotAmmo.add(ammo);
      }
    }
  }
};

const seedConeFirearmCalibres = (ctx: ConeBuildCtx, cone: RelevanceCone, handles: ConeEnqueueHandles): void => {
  const { index, state } = ctx;
  for (const cal of cone.shotCalibres.keys()) {
    for (const gun of index.firearmsByCalibre.get(cal) ?? []) {
      if (state.items.has(gun)) {
        handles.addItem(gun);
      }
    }
    for (const ammo of index.ammoByCalibre.get(cal) ?? []) {
      if (state.items.has(ammo) || state.cartridges.has(ammo)) {
        handles.addItem(ammo);
      }
    }
  }
};

const drainConeQueues = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly recipeQueue: RecipeDef[];
  readonly itemQueue: string[];
  readonly liquidQueue: string[];
  readonly furnQueue: string[];
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, cone, recipeQueue, itemQueue, liquidQueue, furnQueue, handles } = params;
  while (recipeQueue.length > 0 || itemQueue.length > 0 || liquidQueue.length > 0 || furnQueue.length > 0) {
    while (recipeQueue.length > 0) {
      expandConeRecipe(ctx, cone, recipeQueue.pop()!, handles);
    }
    while (itemQueue.length > 0) {
      expandConeItem(ctx, cone, itemQueue.pop()!, handles);
    }
    while (liquidQueue.length > 0) {
      expandConeLiquid(ctx, cone, liquidQueue.pop()!, handles);
    }
    while (furnQueue.length > 0) {
      for (const r of ctx.recipesByOutputEntity.get(furnQueue.pop()!) ?? []) {
        handles.addRecipe(r);
      }
    }
  }
};

const populateBackwardCone = (ctx: ConeBuildCtx, cone: RelevanceCone): void => {
  const { index, world, replenishing } = ctx;
  const itemQueue: string[] = [];
  const liquidQueue: string[] = [];
  const furnQueue: string[] = [];
  const recipeQueue: RecipeDef[] = [...cone.trainingRecipes];

  const handles: ConeEnqueueHandles = {
    addItem: (id) => {
      if (!(replenishing.items.has(id) || cone.items.has(id))) {
        cone.items.add(id);
        itemQueue.push(id);
      }
    },
    addLiquid: (id) => {
      if (!(replenishing.liquids.has(id) || cone.liquids.has(id))) {
        cone.liquids.add(id);
        liquidQueue.push(id);
      }
    },
    addFurn: (id) => {
      if (!cone.furniture.has(id)) {
        cone.furniture.add(id);
        furnQueue.push(id);
      }
    },
    addRecipe: (r) => {
      if (!cone.recipes.has(r)) {
        cone.recipes.add(r);
        recipeQueue.push(r);
      }
    },
  };

  for (const r of cone.trainingRecipes) {
    cone.recipes.add(r);
  }
  seedConeFirearmCalibres(ctx, cone, handles);
  drainConeQueues({ ctx, cone, recipeQueue, itemQueue, liquidQueue, furnQueue, handles });
  markConeLootBudgets(world, cone);
  markConeChoiceGroups(world, cone);
  classifyConePureShotAmmo(index, cone);
};

const conesShareResource = (a: RelevanceCone, b: RelevanceCone): boolean => {
  const overlaps = <T>(s1: ReadonlySet<T>, s2: ReadonlySet<T>): boolean => {
    for (const v of s1) {
      if (s2.has(v)) {
        return true;
      }
    }
    return false;
  };
  return (
    overlaps(a.items, b.items) ||
    overlaps(a.liquids, b.liquids) ||
    overlaps(a.furniture, b.furniture) ||
    overlaps(a.boardings, b.boardings) ||
    overlaps(a.vehicleKeys, b.vehicleKeys) ||
    overlaps(a.lootBudgets, b.lootBudgets) ||
    overlaps(a.choiceGroups, b.choiceGroups) ||
    overlaps(a.consumables, b.consumables) ||
    overlaps(a.machines, b.machines) ||
    overlaps(a.damagedItems, b.damagedItems) ||
    overlaps(a.damagedFurniture, b.damagedFurniture)
  );
};

const mergeCones = (target: RelevanceCone, src: RelevanceCone): void => {
  for (const r of src.roles) {
    if (!target.roles.includes(r)) {
      target.roles.push(r);
    }
  }
  for (const [k, v] of src.goalLevels) {
    target.goalLevels.set(k, Math.max(target.goalLevels.get(k) ?? 0, v));
  }
  const addAll = <T>(t: Set<T>, s: ReadonlySet<T>) => {
    for (const v of s) {
      t.add(v);
    }
  };
  addAll(target.items, src.items);
  addAll(target.liquids, src.liquids);
  addAll(target.furniture, src.furniture);
  addAll(target.boardings, src.boardings);
  addAll(target.vehicleKeys, src.vehicleKeys);
  addAll(target.lootBudgets, src.lootBudgets);
  addAll(target.choiceGroups, src.choiceGroups);
  addAll(target.consumables, src.consumables);
  addAll(target.machines, src.machines);
  addAll(target.damagedItems, src.damagedItems);
  addAll(target.damagedFurniture, src.damagedFurniture);
  addAll(target.recipes, src.recipes);
  addAll(target.trainingRecipes, src.trainingRecipes);
  addAll(target.pureShotAmmo, src.pureShotAmmo);
  for (const [cal, entry] of src.shotCalibres) {
    const prev = target.shotCalibres.get(cal);
    if (prev) {
      target.shotCalibres.set(cal, { awards: [...prev.awards, ...entry.awards] });
    } else {
      target.shotCalibres.set(cal, entry);
    }
  }
};

// ---- Exact Projected Option Pruning for Loot Budgets & Choice Groups ----

const appendProjectedOptionItemsAndLiquids = (opt: LootRollOption, cone: RelevanceCone, parts: string[]): void => {
  const items = new Map<string, number>();
  for (const e of opt.items) {
    if (cone.items.has(e.item)) {
      const k = `${e.item}@${Math.round((e.chargeShare ?? 1) * 1000)}`;
      items.set(k, (items.get(k) ?? 0) + e.count);
    }
  }
  for (const k of [...items.keys()].sort(compareCodeUnits)) {
    parts.push(`i:${k}=${items.get(k)}`);
  }
  const liqs = new Map<string, number>();
  for (const l of opt.liquids) {
    if (cone.liquids.has(l.liquid)) {
      liqs.set(l.liquid, (liqs.get(l.liquid) ?? 0) + l.volumeMicrolitres);
    }
  }
  for (const k of [...liqs.keys()].sort(compareCodeUnits)) {
    parts.push(`l:${k}=${liqs.get(k)}`);
  }
};

const projectedOptionSignature = (opt: LootRollOption, cone: RelevanceCone): string => {
  const parts: string[] = [];
  appendProjectedOptionItemsAndLiquids(opt, cone, parts);
  const dmgs = opt.damagedItems
    .filter((d) => cone.damagedItems.has(d.item))
    .map((d) => `d:${d.item}@${Math.round(d.condition * 1e6)}=${d.count}`)
    .sort(compareCodeUnits);
  parts.push(...dmgs);
  const subs = opt.subRolls
    .filter((s) => cone.lootBudgets.has(s.budgetId))
    .map((s) => `s:${s.budgetId}=${s.count}`)
    .sort(compareCodeUnits);
  parts.push(...subs);
  return parts.join('|');
};

const pruneLootOptionsForCone = (budget: LootRollBudget, cone: RelevanceCone): LootRollOption[] => {
  const seen = new Set<string>();
  const unique: LootRollOption[] = [];
  for (const opt of budget.options) {
    const sig = projectedOptionSignature(opt, cone);
    if (sig === '' || seen.has(sig)) {
      continue;
    }
    seen.add(sig);
    unique.push(opt);
  }
  return unique;
};

const appendVariantDamageAndEmbedded = (v: PlacementVariantDelta, cone: RelevanceCone, parts: string[]): void => {
  for (const d of v.damagedItems) {
    if (cone.damagedItems.has(d.item)) {
      parts.push(`di:${d.item}@${Math.round(d.condition * 1e6)}=${d.count}`);
    }
  }
  for (const d of v.damagedFurniture) {
    if (cone.damagedFurniture.has(d.furniture)) {
      parts.push(`df:${d.furniture}@${Math.round(d.wear * 1e6)}=${d.count}`);
    }
  }
  for (const e of v.embeddedLiquids) {
    if (cone.liquids.has(e.entry.liquid) || cone.items.has(e.item)) {
      parts.push(`e:${e.item}:${e.entry.liquid}=${e.entry.volumeMicrolitres}@${Math.round(e.entry.burnShare * 1000)}`);
    }
  }
};

const appendVariantItemsAndLiquids = (v: PlacementVariantDelta, cone: RelevanceCone, parts: string[]): void => {
  for (const e of v.items) {
    if (cone.items.has(e.item)) {
      parts.push(`i:${e.item}@${Math.round((e.chargeShare ?? 1) * 1000)}=${e.count}`);
    }
  }
  for (const l of v.liquids) {
    if (cone.liquids.has(l.liquid)) {
      parts.push(`l:${l.liquid}=${l.volumeMicrolitres}`);
    }
  }
  appendVariantDamageAndEmbedded(v, cone, parts);
};

const appendVariantFurnitureAndBoardings = (v: PlacementVariantDelta, cone: RelevanceCone, parts: string[]): void => {
  for (const f of v.removableFurniture) {
    if (cone.furniture.has(f.furniture)) {
      parts.push(`fr:${f.furniture}=${f.count}`);
    }
  }
  for (const f of v.fixedFurniture) {
    if (cone.furniture.has(f.furniture)) {
      parts.push(`ff:${f.furniture}=${f.count}`);
    }
  }
  for (const b of v.boardings) {
    if (cone.boardings.has(b.boarding)) {
      parts.push(`b:${b.boarding}=${b.count}`);
    }
  }
};

const projectedVariantSignature = (v: PlacementVariantDelta, cone: RelevanceCone): string => {
  const parts: string[] = [];
  appendVariantItemsAndLiquids(v, cone, parts);
  appendVariantFurnitureAndBoardings(v, cone, parts);
  for (const r of v.lootRolls) {
    if (cone.lootBudgets.has(r.budgetId)) {
      parts.push(`r:${r.budgetId}=${r.rolls}`);
    }
  }
  for (const c of v.childGroups) {
    if (cone.choiceGroups.has(c)) {
      parts.push(`c:${c}`);
    }
  }
  parts.sort(compareCodeUnits);
  return parts.join('|');
};

const pruneVariantsForCone = (group: PlacementChoiceGroup, cone: RelevanceCone): PlacementVariantDelta[] => {
  const seen = new Set<string>();
  const unique: PlacementVariantDelta[] = [];
  for (const variant of group.variants) {
    const sig = projectedVariantSignature(variant, cone);
    if (sig === '' || seen.has(sig)) {
      continue;
    }
    seen.add(sig);
    unique.push(variant);
  }
  return unique;
};

// ---- Exact Recipe Input & Operating-Resource Enumeration against Current Pool ----

interface AggregatedInputs {
  readonly items: ReadonlyMap<string, number>;
  readonly liquids: ReadonlyMap<string, number>;
}

const adjustCountMap = (map: Map<string, number>, key: string, delta: number): void => {
  const next = (map.get(key) ?? 0) + delta;
  if (next <= 0) {
    map.delete(key);
  } else {
    map.set(key, next);
  }
};

type RecipeGroupChoice =
  | { readonly kind: 'free' }
  | { readonly kind: 'item'; readonly id: string; readonly count: number }
  | { readonly kind: 'liquid'; readonly id: string; readonly volume: number };

const collectSingleGroupChoices = (
  group: RecipeDef['components'][number],
  replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  pool: MutableFinitePool,
): RecipeGroupChoice[] => {
  if (group.some((a) => ('item' in a ? replenishing.items.has(a.item) : replenishing.liquids.has(a.liquid)))) {
    return [{ kind: 'free' }];
  }
  const opts: RecipeGroupChoice[] = [];
  for (const alt of group) {
    if ('item' in alt && (pool.stock.get(alt.item) ?? 0) >= alt.count) {
      opts.push({ kind: 'item', id: alt.item, count: alt.count });
    } else if ('liquid' in alt && (pool.liquids.get(alt.liquid) ?? 0) >= alt.volumeMicrolitres) {
      opts.push({ kind: 'liquid', id: alt.liquid, volume: alt.volumeMicrolitres });
    }
  }
  return opts;
};

const collectSatisfiableGroupChoices = (
  recipe: RecipeDef,
  replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  pool: MutableFinitePool,
): RecipeGroupChoice[][] | undefined => {
  const groupChoices: RecipeGroupChoice[][] = [];
  for (const group of recipe.components) {
    const opts = collectSingleGroupChoices(group, replenishing, pool);
    if (opts.length === 0) {
      return undefined;
    }
    groupChoices.push(opts);
  }
  return groupChoices;
};

const inputsAffordableInPool = (
  pool: MutableFinitePool,
  items: ReadonlyMap<string, number>,
  liquids: ReadonlyMap<string, number>,
): boolean => {
  for (const [id, need] of items) {
    if ((pool.stock.get(id) ?? 0) < need) {
      return false;
    }
  }
  for (const [id, need] of liquids) {
    if ((pool.liquids.get(id) ?? 0) < need) {
      return false;
    }
  }
  return true;
};

const aggregatedInputsKey = (items: ReadonlyMap<string, number>, liquids: ReadonlyMap<string, number>): string => {
  const iPart = [...items.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
  const lPart = [...liquids.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
  return `${iPart}|${lPart}`;
};

const applyGroupChoiceDelta = (
  choice: RecipeGroupChoice,
  items: Map<string, number>,
  liquids: Map<string, number>,
  sign: 1 | -1,
): void => {
  if (choice.kind === 'item') {
    adjustCountMap(items, choice.id, sign * choice.count);
  } else if (choice.kind === 'liquid') {
    adjustCountMap(liquids, choice.id, sign * choice.volume);
  }
};

const walkRecipeGroupCombinations = (params: {
  readonly idx: number;
  readonly groupChoices: readonly (readonly RecipeGroupChoice[])[];
  readonly pool: MutableFinitePool;
  readonly items: Map<string, number>;
  readonly liquids: Map<string, number>;
  readonly seen: Set<string>;
  readonly results: AggregatedInputs[];
}): void => {
  const { idx, groupChoices, pool, items, liquids, seen, results } = params;
  if (idx === groupChoices.length) {
    if (!inputsAffordableInPool(pool, items, liquids)) {
      return;
    }
    const key = aggregatedInputsKey(items, liquids);
    if (!seen.has(key)) {
      seen.add(key);
      results.push({ items: new Map(items), liquids: new Map(liquids) });
    }
    return;
  }
  for (const choice of groupChoices[idx]!) {
    applyGroupChoiceDelta(choice, items, liquids, 1);
    walkRecipeGroupCombinations({ ...params, idx: idx + 1 });
    applyGroupChoiceDelta(choice, items, liquids, -1);
  }
};

/** Enumerates EVERY satisfiable component combination available in `pool` (no arbitrary `.slice(0, 3)` or cap 8). */
const enumerateSatisfiableRecipeInputs = (
  recipe: RecipeDef,
  replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  pool: MutableFinitePool,
): AggregatedInputs[] => {
  const groupChoices = collectSatisfiableGroupChoices(recipe, replenishing, pool);
  if (!groupChoices) {
    return [];
  }
  const results: AggregatedInputs[] = [];
  walkRecipeGroupCombinations({
    idx: 0,
    groupChoices,
    pool,
    items: new Map(),
    liquids: new Map(),
    seen: new Set(),
    results,
  });
  return results;
};

interface OperatingCostPlan {
  readonly machineFurniture?: string | undefined;
  readonly machineGameSeconds: number;
  readonly consumableDrains: ReadonlyMap<string, number>;
  readonly durationGameSeconds: number;
}

interface StationOption {
  readonly furnId: string | undefined;
  readonly bonus: number;
  readonly powered: boolean;
}

const resolveStationOptions = (
  index: StaticReachabilityIndex,
  recipe: RecipeDef,
  postSpendPool: MutableFinitePool,
): StationOption[] => {
  const station = typeof recipe.workstation === 'string' ? recipe.workstation : undefined;
  if (station === undefined) {
    return [{ furnId: undefined, bonus: 0, powered: false }];
  }
  const { registry } = index;
  let bestUnpoweredBonus = -1;
  const poweredOpts: StationOption[] = [];
  for (const furnId of index.furnitureByWorkstation.get(station) ?? []) {
    const def = registry.furniture.get(furnId);
    if (!def?.workstation || poolFurnitureCount(postSpendPool, furnId) < 1) {
      continue;
    }
    if (isMachine(def)) {
      poweredOpts.push({ furnId, bonus: def.workstation.workFactorBonus, powered: true });
    } else {
      bestUnpoweredBonus = Math.max(bestUnpoweredBonus, def.workstation.workFactorBonus);
    }
  }
  return bestUnpoweredBonus >= 0 ? [{ furnId: undefined, bonus: bestUnpoweredBonus, powered: false }] : poweredOpts;
};

const isQualityCoveredFreeInPool = (
  index: StaticReachabilityIndex,
  postSpendPool: MutableFinitePool,
  quality: string,
  level: number,
): boolean => {
  if (poolMeetsQualityViaWorkstation(index, postSpendPool, quality, { level })) {
    return true;
  }
  return (index.itemsByQuality.get(quality) ?? []).some(
    (entry) => entry.level >= level && !entry.hasConsumableSlot && (postSpendPool.stock.get(entry.item) ?? 0) >= 1,
  );
};

const addAcceptedConsumableDrains = (params: {
  readonly postSpendPool: MutableFinitePool;
  readonly state: SkillClosureView;
  readonly accepts: readonly string[];
  readonly drain: number;
  readonly qOpts: Map<string, number>;
}): void => {
  const { postSpendPool, state, accepts, drain, qOpts } = params;
  for (const cId of accepts) {
    const ok =
      (postSpendPool.stock.get(cId) ?? 0) >= 1 &&
      (state.maxConsumableFill.get(cId) ?? 0) >= drain - EPSILON &&
      (postSpendPool.consumableCharge.get(cId) ?? 0) >= drain - EPSILON;
    if (!ok) {
      continue;
    }
    const prev = qOpts.get(cId);
    if (prev === undefined || drain < prev) {
      qOpts.set(cId, drain);
    }
  }
};

const resolveQualityFuelChoice = (params: {
  readonly index: StaticReachabilityIndex;
  readonly postSpendPool: MutableFinitePool;
  readonly state: SkillClosureView;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
}): readonly (readonly [string, number] | undefined)[] | undefined => {
  const { index, postSpendPool, state, quality, level, durationGameSeconds: duration } = params;
  if (isQualityCoveredFreeInPool(index, postSpendPool, quality, level)) {
    return [undefined];
  }
  const qOpts = new Map<string, number>();
  for (const entry of index.itemsByQuality.get(quality) ?? []) {
    if (entry.level < level || (postSpendPool.stock.get(entry.item) ?? 0) < 1) {
      continue;
    }
    const slot = index.registry.items.get(entry.item)?.consumableSlot;
    const drain = slot ? slot.drainPerGameHour * duration : 0;
    if (drain <= EPSILON) {
      return [undefined];
    }
    addAcceptedConsumableDrains({ postSpendPool, state, accepts: slot!.accepts, drain, qOpts });
  }
  return qOpts.size > 0 ? [...qOpts.entries()] : undefined;
};

const drainsAffordableInPool = (postSpendPool: MutableFinitePool, drains: ReadonlyMap<string, number>): boolean => {
  for (const [cId, drain] of drains) {
    if ((postSpendPool.consumableCharge.get(cId) ?? 0) < drain - EPSILON) {
      return false;
    }
  }
  return true;
};

const walkFuelChoicePlans = (params: {
  readonly idx: number;
  readonly fuelChoicesPerQuality: readonly (readonly (readonly [string, number] | undefined)[])[];
  readonly postSpendPool: MutableFinitePool;
  readonly sOpt: StationOption;
  readonly durationGameSeconds: number;
  readonly drains: Map<string, number>;
  readonly plans: OperatingCostPlan[];
}): void => {
  const { idx, fuelChoicesPerQuality, postSpendPool, sOpt, durationGameSeconds: duration, drains, plans } = params;
  if (idx === fuelChoicesPerQuality.length) {
    if (drainsAffordableInPool(postSpendPool, drains)) {
      plans.push({
        machineFurniture: sOpt.powered ? sOpt.furnId : undefined,
        machineGameSeconds: sOpt.powered ? duration : 0,
        consumableDrains: new Map(drains),
        durationGameSeconds: duration,
      });
    }
    return;
  }
  for (const choice of fuelChoicesPerQuality[idx]!) {
    if (choice !== undefined) {
      adjustCountMap(drains, choice[0], choice[1]);
    }
    walkFuelChoicePlans({ ...params, idx: idx + 1 });
    if (choice !== undefined) {
      adjustCountMap(drains, choice[0], -choice[1]);
    }
  }
};

const combineFuelChoicePlans = (params: {
  readonly fuelChoicesPerQuality: readonly (readonly (readonly [string, number] | undefined)[])[];
  readonly postSpendPool: MutableFinitePool;
  readonly sOpt: StationOption;
  readonly durationGameSeconds: number;
  readonly plans: OperatingCostPlan[];
}): void => {
  walkFuelChoicePlans({ ...params, idx: 0, drains: new Map() });
};

/**
 * Checks surviving workstations, surviving tools, finite machine power cover, and finite fuelled-tool
 * consumable charge against `postSpendPool` (AFTER spending component inputs so consumed tools cannot self-serve).
 */
const resolveOperatingCostPlans = (params: {
  readonly index: StaticReachabilityIndex;
  readonly recipe: RecipeDef;
  readonly postSpendPool: MutableFinitePool;
  readonly state: SkillClosureView;
  readonly skills: ReadonlyMap<string, number>;
}): OperatingCostPlan[] => {
  const { index, recipe, postSpendPool, state, skills } = params;
  if (!heatAvailable(0)) {
    return [];
  }
  const stationOpts = resolveStationOptions(index, recipe, postSpendPool);
  const plans: OperatingCostPlan[] = [];
  for (const sOpt of stationOpts) {
    const durationGameSeconds = recipeWorkDurationSeconds(index.registry, recipe, skills, sOpt.bonus);
    if (
      sOpt.powered &&
      (postSpendPool.machineCoverGameSeconds.get(sOpt.furnId!) ?? 0) < durationGameSeconds - EPSILON
    ) {
      continue;
    }
    const fuelChoicesPerQuality: (readonly (readonly [string, number] | undefined)[])[] = [];
    let ok = true;
    for (const [quality, level] of Object.entries(recipe.qualities)) {
      const choice = resolveQualityFuelChoice({ index, postSpendPool, state, quality, level, durationGameSeconds });
      if (!choice) {
        ok = false;
        break;
      }
      fuelChoicesPerQuality.push(choice);
    }
    if (ok) {
      combineFuelChoicePlans({ fuelChoicesPerQuality, postSpendPool, sOpt, durationGameSeconds, plans });
    }
  }
  return plans;
};

const consumeDamagedFurnitureSlot = (
  slots: DamagedFurnitureSlot[] | undefined,
  ceiling: number,
  gain: number,
): boolean => {
  if (!slots || slots.length === 0) {
    return false;
  }
  const targetDamageFloor = damageAtCondition(ceiling, slots[0]!.durability);
  const slot = slots.find((s) => s.count > 0 && s.damage > targetDamageFloor + EPSILON);
  if (!slot) {
    return false;
  }
  const nextDamage = Math.max(targetDamageFloor, slot.damage - gain);
  slot.count -= 1;
  if (nextDamage > targetDamageFloor + EPSILON) {
    addDamagedFurnitureSlot({
      map: new Map([['_', slots]]),
      furnitureId: '_',
      count: 1,
      damage: nextDamage,
      durability: slot.durability,
    });
  }
  return true;
};

const consumeDamagedItemSlot = (slots: DamagedItemSlot[] | undefined, ceiling: number, gain: number): boolean => {
  if (!slots || slots.length === 0) {
    return false;
  }
  const slot = slots.find((s) => s.count > 0 && s.condition < ceiling - EPSILON);
  if (!slot) {
    return false;
  }
  const nextCond = Math.min(ceiling, slot.condition + gain);
  slot.count -= 1;
  if (nextCond < ceiling - EPSILON) {
    addDamagedItemSlot(new Map([['_', slots]]), '_', 1, nextCond);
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

// ---- Priority Queue & Search State Representation ----

interface ProgSnapshot {
  readonly levels: Map<string, number>;
  readonly practice: Map<string, number>;
  readonly charState?: Readonly<CharacterState> | undefined;
}

type SearchSideEffect =
  | { readonly kind: 'variant'; readonly variant: PlacementVariantDelta }
  | { readonly kind: 'loot'; readonly option: LootRollOption; readonly rolls: number }
  | { readonly kind: 'items'; readonly items: readonly { readonly item: string; readonly count: number }[] }
  | { readonly kind: 'furn'; readonly furniture: string; readonly count: number };

interface SearchNode {
  readonly prog: ProgSnapshot;
  readonly pool: MutableFinitePool;
  readonly parent: SearchNode | undefined;
  readonly appliedAwards: readonly PracticeAward[];
  readonly sideEffects: readonly SearchSideEffect[];
  readonly finiteCost: number;
  readonly priorityKey: readonly [number, number, number];
}

const projectPositiveEntries = (src: ReadonlyMap<string, number>, keys: Iterable<string>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const key of keys) {
    const v = src.get(key);
    if (v !== undefined && v > 0) {
      out.set(key, v);
    }
  }
  return out;
};

const projectDamagedMap = <T extends object>(
  src: ReadonlyMap<string, readonly T[]>,
  keys: Iterable<string>,
): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const key of keys) {
    const list = src.get(key);
    if (list && list.length > 0) {
      out.set(
        key,
        list.map((s) => ({ ...s })),
      );
    }
  }
  return out;
};

const projectConeStockMap = (
  worldPool: MutableFinitePool,
  cone: RelevanceCone,
  index: StaticReachabilityIndex,
  replenishingItems: ReadonlySet<string>,
): Map<string, number> => {
  const stock = projectPositiveEntries(worldPool.stock, cone.items);
  const copyStock = (k: string) => {
    const v = worldPool.stock.get(k);
    if (v !== undefined && v > 0) {
      stock.set(k, v);
    }
  };
  for (const id of replenishingItems) {
    stock.set(id, Number.POSITIVE_INFINITY);
  }
  for (const fId of cone.furniture) {
    copyStock(`${FURN_REM_PREFIX}${fId}`);
    copyStock(`${FURN_FIXED_PREFIX}${fId}`);
    copyStock(`${FURN_ESS_PREFIX}${fId}`);
    for (const slot of index.partBlueprintByFurniture.get(fId)?.slots ?? []) {
      copyStock(`${SLOT_PREFIX}${fId}:${slot.id}`);
    }
  }
  for (const bId of cone.boardings) {
    copyStock(`${BOARDING_PREFIX}${bId}`);
  }
  for (const vKey of cone.vehicleKeys) {
    copyStock(vKey);
  }
  for (const bId of cone.lootBudgets) {
    copyStock(`${LOOT_PREFIX}${bId}`);
  }
  for (const gId of cone.choiceGroups) {
    copyStock(`${CHOICE_PREFIX}${gId}`);
  }
  return stock;
};

const projectPoolForCone = (
  worldPool: MutableFinitePool,
  cone: RelevanceCone,
  index: StaticReachabilityIndex,
  replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
): MutableFinitePool => {
  const stock = projectConeStockMap(worldPool, cone, index, replenishing.items);
  const liquids = projectPositiveEntries(worldPool.liquids, cone.liquids);
  for (const liq of replenishing.liquids) {
    liquids.set(liq, Number.POSITIVE_INFINITY);
  }
  const consumableCharge = projectPositiveEntries(worldPool.consumableCharge, cone.consumables);
  for (const id of replenishing.items) {
    if (index.registry.items.get(id)?.consumable) {
      consumableCharge.set(id, Number.POSITIVE_INFINITY);
    }
  }
  const machineCoverGameSeconds = projectPositiveEntries(worldPool.machineCoverGameSeconds, cone.machines);
  const damagedItems = projectDamagedMap(worldPool.damagedItems, cone.damagedItems);
  const damagedFurniture = projectDamagedMap(worldPool.damagedFurniture, cone.damagedFurniture);
  const embeddedLiquids: EmbeddedLiquidEntry[] = [];
  for (let i = 0; i < worldPool.embeddedLiquids.length; i += 1) {
    const e = worldPool.embeddedLiquids[i]!;
    if (!e.consumed && (cone.items.has(e.item) || cone.liquids.has(e.liquid))) {
      embeddedLiquids.push({ ...e, sourceIdx: i });
    }
  }
  return { stock, liquids, consumableCharge, machineCoverGameSeconds, damagedItems, damagedFurniture, embeddedLiquids };
};

const syncMapKey = (target: Map<string, number>, src: ReadonlyMap<string, number>, key: string): void => {
  const v = src.get(key);
  if (v === undefined || v <= EPSILON) {
    target.delete(key);
  } else {
    target.set(key, v);
  }
};

const syncDamagedMap = <T extends object>(
  target: Map<string, T[]>,
  src: ReadonlyMap<string, readonly T[]>,
  keys: Iterable<string>,
): void => {
  for (const key of keys) {
    const list = src.get(key);
    if (list && list.length > 0) {
      target.set(
        key,
        list.map((s) => ({ ...s })),
      );
    } else {
      target.delete(key);
    }
  }
};

const commitConeStockToWorld = (params: {
  readonly worldPool: MutableFinitePool;
  readonly conePool: MutableFinitePool;
  readonly cone: RelevanceCone;
  readonly index: StaticReachabilityIndex;
  readonly replenishingItems: ReadonlySet<string>;
}): void => {
  const { worldPool, conePool, cone, index, replenishingItems } = params;
  for (const id of cone.items) {
    if (!replenishingItems.has(id)) {
      syncMapKey(worldPool.stock, conePool.stock, id);
    }
  }
  for (const fId of cone.furniture) {
    syncMapKey(worldPool.stock, conePool.stock, `${FURN_REM_PREFIX}${fId}`);
    syncMapKey(worldPool.stock, conePool.stock, `${FURN_FIXED_PREFIX}${fId}`);
    syncMapKey(worldPool.stock, conePool.stock, `${FURN_ESS_PREFIX}${fId}`);
    for (const slot of index.partBlueprintByFurniture.get(fId)?.slots ?? []) {
      syncMapKey(worldPool.stock, conePool.stock, `${SLOT_PREFIX}${fId}:${slot.id}`);
    }
  }
  for (const bId of cone.boardings) {
    syncMapKey(worldPool.stock, conePool.stock, `${BOARDING_PREFIX}${bId}`);
  }
  for (const vKey of cone.vehicleKeys) {
    syncMapKey(worldPool.stock, conePool.stock, vKey);
  }
  for (const bId of cone.lootBudgets) {
    syncMapKey(worldPool.stock, conePool.stock, `${LOOT_PREFIX}${bId}`);
  }
  for (const gId of cone.choiceGroups) {
    syncMapKey(worldPool.stock, conePool.stock, `${CHOICE_PREFIX}${gId}`);
  }
};

const commitConePoolToWorld = (params: {
  readonly worldPool: MutableFinitePool;
  readonly conePool: MutableFinitePool;
  readonly cone: RelevanceCone;
  readonly index: StaticReachabilityIndex;
  readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
}): void => {
  const { worldPool, conePool, cone, index, replenishing } = params;
  commitConeStockToWorld({ worldPool, conePool, cone, index, replenishingItems: replenishing.items });
  for (const liq of cone.liquids) {
    if (!replenishing.liquids.has(liq)) {
      syncMapKey(worldPool.liquids, conePool.liquids, liq);
    }
  }
  for (const cId of cone.consumables) {
    if (!replenishing.items.has(cId)) {
      syncMapKey(worldPool.consumableCharge, conePool.consumableCharge, cId);
    }
  }
  for (const mId of cone.machines) {
    syncMapKey(worldPool.machineCoverGameSeconds, conePool.machineCoverGameSeconds, mId);
  }
  syncDamagedMap(worldPool.damagedItems, conePool.damagedItems, cone.damagedItems);
  syncDamagedMap(worldPool.damagedFurniture, conePool.damagedFurniture, cone.damagedFurniture);
  for (const entry of conePool.embeddedLiquids) {
    if (entry.sourceIdx !== undefined) {
      worldPool.embeddedLiquids[entry.sourceIdx]!.consumed = entry.consumed;
    } else if (!entry.consumed) {
      worldPool.embeddedLiquids.push({
        item: entry.item,
        liquid: entry.liquid,
        volumeMicrolitres: entry.volumeMicrolitres,
        burnShare: entry.burnShare,
        consumed: false,
      });
    }
  }
};

const compareNodePriority = (a: SearchNode, b: SearchNode): number => {
  // Higher total levels raised first, then higher progress ratio toward goal, then lower finite cost.
  if (a.priorityKey[0] !== b.priorityKey[0]) {
    return b.priorityKey[0] - a.priorityKey[0];
  }
  if (Math.abs(a.priorityKey[1] - b.priorityKey[1]) > EPSILON) {
    return b.priorityKey[1] - a.priorityKey[1];
  }
  return a.priorityKey[2] - b.priorityKey[2];
};

interface PriorityQueue<T> {
  readonly size: () => number;
  readonly push: (item: T) => void;
  readonly pop: () => T | undefined;
}

const createPriorityQueue = <T>(compare: (a: T, b: T) => number): PriorityQueue<T> => {
  const items: T[] = [];
  const siftDown = (startIdx: number): void => {
    let idx = startIdx;
    const len = items.length;
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && compare(items[left]!, items[smallest]!) < 0) {
        smallest = left;
      }
      if (right < len && compare(items[right]!, items[smallest]!) < 0) {
        smallest = right;
      }
      if (smallest === idx) {
        break;
      }
      const tmp = items[idx]!;
      items[idx] = items[smallest]!;
      items[smallest] = tmp;
      idx = smallest;
    }
  };
  return {
    size: () => items.length,
    push: (item: T) => {
      items.push(item);
      let idx = items.length - 1;
      while (idx > 0) {
        const parent = (idx - 1) >> 1;
        if (compare(items[idx]!, items[parent]!) >= 0) {
          break;
        }
        const tmp = items[idx]!;
        items[idx] = items[parent]!;
        items[parent] = tmp;
        idx = parent;
      }
    },
    pop: () => {
      if (items.length === 0) {
        return;
      }
      const top = items[0]!;
      const last = items.pop()!;
      if (items.length > 0) {
        items[0] = last;
        siftDown(0);
      }
      return top;
    },
  };
};

interface ProjectedKeys {
  readonly roles: readonly string[];
  readonly stockKeys: readonly string[];
  readonly liquidKeys: readonly string[];
  readonly consumableKeys: readonly string[];
  readonly machineKeys: readonly string[];
  readonly damagedItemKeys: readonly string[];
  readonly damagedFurnitureKeys: readonly string[];
  readonly embeddedIndices: readonly number[];
}

const buildProjectedKeys = (
  cone: RelevanceCone,
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
): ProjectedKeys => {
  const stockKeySet = new Set<string>();
  for (const id of cone.items) {
    stockKeySet.add(id);
  }
  for (const fId of cone.furniture) {
    stockKeySet.add(`${FURN_REM_PREFIX}${fId}`);
    stockKeySet.add(`${FURN_FIXED_PREFIX}${fId}`);
    stockKeySet.add(`${FURN_ESS_PREFIX}${fId}`);
    for (const slot of index.partBlueprintByFurniture.get(fId)?.slots ?? []) {
      stockKeySet.add(`${SLOT_PREFIX}${fId}:${slot.id}`);
    }
  }
  for (const bId of cone.boardings) {
    stockKeySet.add(`${BOARDING_PREFIX}${bId}`);
  }
  for (const vKey of cone.vehicleKeys) {
    stockKeySet.add(vKey);
  }
  for (const lId of cone.lootBudgets) {
    stockKeySet.add(`${LOOT_PREFIX}${lId}`);
  }
  for (const cId of cone.choiceGroups) {
    stockKeySet.add(`${CHOICE_PREFIX}${cId}`);
  }
  const embeddedIndices: number[] = [];
  for (let i = 0; i < pool.embeddedLiquids.length; i += 1) {
    const e = pool.embeddedLiquids[i]!;
    if (cone.items.has(e.item) || cone.liquids.has(e.liquid)) {
      embeddedIndices.push(i);
    }
  }
  return {
    roles: [...cone.roles].sort(compareCodeUnits),
    stockKeys: [...stockKeySet].sort(compareCodeUnits),
    liquidKeys: [...cone.liquids].sort(compareCodeUnits),
    consumableKeys: [...cone.consumables].sort(compareCodeUnits),
    machineKeys: [...cone.machines].sort(compareCodeUnits),
    damagedItemKeys: [...cone.damagedItems].sort(compareCodeUnits),
    damagedFurnitureKeys: [...cone.damagedFurniture].sort(compareCodeUnits),
    embeddedIndices,
  };
};

const roundQuant = (val: number): number =>
  val === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.round(val * 1e5) / 1e5;

const extractNumericPoolVector = (pool: MutableFinitePool, keys: ProjectedKeys): number[] => {
  const vec: number[] = [];
  for (const k of keys.stockKeys) {
    vec.push(pool.stock.get(k) ?? 0);
  }
  for (const k of keys.liquidKeys) {
    vec.push(roundQuant(pool.liquids.get(k) ?? 0));
  }
  for (const k of keys.consumableKeys) {
    vec.push(roundQuant(pool.consumableCharge.get(k) ?? 0));
  }
  for (const k of keys.machineKeys) {
    vec.push(roundQuant(pool.machineCoverGameSeconds.get(k) ?? 0));
  }
  return vec;
};

const discretePoolExtrasKey = (pool: MutableFinitePool, keys: ProjectedKeys): string => {
  const parts: string[] = [];
  for (const k of keys.damagedItemKeys) {
    const slots = (pool.damagedItems.get(k) ?? [])
      .filter((s) => s.count > 0)
      .map((s) => `${Math.round(s.condition * 1e6)}:${s.count}`)
      .sort(compareCodeUnits);
    if (slots.length > 0) {
      parts.push(`di:${k}=${slots.join(',')}`);
    }
  }
  for (const k of keys.damagedFurnitureKeys) {
    const slots = (pool.damagedFurniture.get(k) ?? [])
      .filter((s) => s.count > 0)
      .map((s) => `${Math.round(s.damage * 1e5)}:${s.count}`)
      .sort(compareCodeUnits);
    if (slots.length > 0) {
      parts.push(`df:${k}=${slots.join(',')}`);
    }
  }
  const embEntries = pool.embeddedLiquids
    .filter((e) => !e.consumed)
    .map((e) => `${e.item}:${e.liquid}:${Math.round(e.volumeMicrolitres)}`)
    .sort(compareCodeUnits);
  if (embEntries.length > 0) {
    parts.push(`em:${embEntries.join(';')}`);
  }
  return parts.join('|');
};

const progKeyFor = (prog: ProgSnapshot, roles: readonly string[], registry: Registry): string =>
  roles
    .map((role) => {
      const lvl = prog.levels.get(role) ?? 0;
      const prac = roundQuant(prog.practice.get(role) ?? 0);
      const skillId = claimed(registry.skills, role)?.id;
      const waiting =
        skillId !== undefined && prog.charState?.waitingPractice[skillId]
          ? prog.charState.waitingPractice[skillId]!.map((w) => `${w.tier}:${roundQuant(w.amount)}`).join(',')
          : '';
      return `${role}=${lvl}+${prac}${waiting ? `[${waiting}]` : ''}`;
    })
    .join(';');

const vectorDominates = (a: readonly number[], b: readonly number[]): boolean => {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]! < b[i]! - EPSILON) {
      return false;
    }
  }
  return true;
};

const waitingPracticeKey = (prog: ProgSnapshot, skillId: string): string =>
  (prog.charState?.waitingPractice[skillId] ?? []).map((w) => `${w.tier}:${roundQuant(w.amount)}`).join(',');

const roleProgDominates = (a: ProgSnapshot, b: ProgSnapshot, role: string, registry: Registry): boolean => {
  const aLvl = a.levels.get(role) ?? 0;
  const bLvl = b.levels.get(role) ?? 0;
  if (aLvl < bLvl) {
    return false;
  }
  if (aLvl > bLvl) {
    return true;
  }
  if ((a.practice.get(role) ?? 0) < (b.practice.get(role) ?? 0) - EPSILON) {
    return false;
  }
  const skillId = claimed(registry.skills, role)?.id;
  return skillId === undefined || waitingPracticeKey(a, skillId) === waitingPracticeKey(b, skillId);
};

const progDominates = (a: ProgSnapshot, b: ProgSnapshot, roles: readonly string[], registry: Registry): boolean =>
  roles.every((role) => roleProgDominates(a, b, role, registry));

const indexVehiclePartKeysByItem = (registry: Registry, world: WorldSources): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  for (const [vIdx, veh] of world.vehicles.entries()) {
    for (const fit of vehicleFittingPlan(registry, veh.blueprint, veh.removed)) {
      if (!fit.removable) {
        continue;
      }
      let list = out.get(fit.part);
      if (!list) {
        list = [];
        out.set(fit.part, list);
      }
      list.push(`${VEHICLE_PREFIX}${vIdx}:${fit.id}`);
    }
  }
  return out;
};

/**
 * Persistent forward-only skill progression state owned by one `runClosure`.
 * Applies every practice award through runtime `Character` (with fallback only when a minimal test registry omits
 * `skillProgression`), shares one finite stock pool across all roles, preserves mutually exclusive loot/placement
 * budgets, surviving tools/workstations/charge/power cover, and explores competing allocations with bounded
 * forward search + explicit `unprovenRoles` tracking on budget exhaustion.
 */
export class SkillProgressionEngine {
  private readonly index: StaticReachabilityIndex;
  private readonly world: WorldSources;
  private readonly hasProgressionContent: boolean;
  private readonly character: Character | undefined;
  private readonly fallbackLevel = new Map<string, number>();
  private readonly fallbackPractice = new Map<string, number>();
  private readonly pool: MutableFinitePool;
  private readonly syncedPowerCover = new Map<string, number>();
  private readonly unlockedConditionals = new Set<number>();
  private readonly vehiclePartKeysByItem: ReadonlyMap<string, readonly string[]>;
  readonly unprovenRoles = new Set<string>();

  constructor(index: StaticReachabilityIndex, world: WorldSources, startingSkills: ReadonlyMap<string, number>) {
    this.index = index;
    this.world = world;
    const { registry } = index;
    this.vehiclePartKeysByItem = indexVehiclePartKeysByItem(registry, world);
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
    for (const [furnitureId, totalCount] of world.directPlacedFurnitureCounts) {
      if (!world.destructibleFurniture.has(furnitureId)) {
        addStock(stock, `${FURN_ESS_PREFIX}${furnitureId}`, totalCount);
        continue;
      }
      const remCount = Math.min(totalCount, world.directRemovableFurnitureCounts.get(furnitureId) ?? 0);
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
    for (const [item, cap] of world.directFiniteItemCaps) {
      addStock(stock, item, cap);
    }
    this.seedFurnitureStock(stock);
    for (const [boardingId, count] of world.directPlacedBoardingCounts) {
      addStock(stock, `${BOARDING_PREFIX}${boardingId}`, count);
    }
    for (const [vIdx, vehicle] of world.vehicles.entries()) {
      for (const fitting of vehicleFittingPlan(index.registry, vehicle.blueprint, vehicle.removed)) {
        if (fitting.removable) {
          addStock(stock, `${VEHICLE_PREFIX}${vIdx}:${fitting.id}`, vehicle.count);
        }
      }
    }
    for (const budget of world.lootRollBudgets.values()) {
      if (budget.initialRolls > 0) {
        addStock(stock, `${LOOT_PREFIX}${budget.id}`, budget.initialRolls);
      }
    }
    for (const group of world.placementChoiceGroups.values()) {
      if (group.root) {
        addStock(stock, `${CHOICE_PREFIX}${group.id}`, 1);
      }
    }
    return stock;
  }

  private initPool(): MutableFinitePool {
    const { index, world } = this;
    const liquids = new Map<string, number>();
    for (const [liquid, vol] of world.directLiquidVolumeMicrolitres) {
      addStock(liquids, liquid, vol, MAX_LIQUID_STOCK);
    }
    const consumableCharge = new Map<string, number>();
    for (const [itemId, charge] of world.directConsumableCharge) {
      addStock(consumableCharge, itemId, charge, MAX_LIQUID_STOCK);
    }
    const damagedItems = new Map<string, DamagedItemSlot[]>();
    for (const [itemId, bins] of world.directDamagedItemBins) {
      for (const bin of bins) {
        addDamagedItemSlot(damagedItems, itemId, bin.count, bin.condition);
      }
    }
    const damagedFurniture = new Map<string, DamagedFurnitureSlot[]>();
    for (const [furnitureId, bins] of world.directDamagedFurnitureBins) {
      const def = index.registry.furniture.get(furnitureId);
      if (def && def.breach.durability > 0) {
        for (const bin of bins) {
          addDamagedFurnitureSlot({
            map: damagedFurniture,
            furnitureId,
            count: bin.count,
            damage: bin.wear * def.breach.durability,
            durability: def.breach.durability,
          });
        }
      }
    }
    const embeddedLiquids: EmbeddedLiquidEntry[] = [];
    for (const [item, entries] of world.directEmbeddedCraftedLiquids) {
      for (const entry of entries) {
        embeddedLiquids.push({
          item,
          liquid: entry.liquid,
          volumeMicrolitres: entry.volumeMicrolitres,
          burnShare: entry.burnShare,
          consumed: false,
        });
      }
    }
    return {
      stock: this.initWorldStock(),
      liquids,
      consumableCharge,
      machineCoverGameSeconds: new Map(),
      damagedItems,
      damagedFurniture,
      embeddedLiquids,
    };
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

  private flushWaitingRecoveryOn(character: Character, skillId: string): void {
    if (!this.index.registry.skills.get(skillId)?.waitingRecovery) {
      return;
    }
    const waitingTotal = (snap: Readonly<CharacterState>) =>
      (snap.waitingPractice[skillId] ?? []).reduce((s, r) => s + r.amount, 0);
    for (let i = 0; i < MAX_WAITING_SLEEP_CYCLES; i += 1) {
      const before = character.snapshotState();
      if ((before.waitingPractice[skillId]?.length ?? 0) === 0) {
        break;
      }
      const beforeLvl = character.skills[skillId]!;
      const beforePrac = character.practice[skillId]!;
      const beforeAmt = waitingTotal(before);
      character.convertSleepingRecovery(
        { fatigue: 100, calories: 100, hydration: 100 },
        { fatigue: 0, calories: 100, hydration: 100 },
      );
      const afterAmt = waitingTotal(character.snapshotState());
      const unchanged =
        character.skills[skillId]! === beforeLvl &&
        Math.abs(character.practice[skillId]! - beforePrac) <= EPSILON &&
        Math.abs(afterAmt - beforeAmt) <= EPSILON;
      if (unchanged) {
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
      this.flushWaitingRecoveryOn(this.character, provider.id);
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

  private syncPowerCoverDeltas(state: SkillClosureView): void {
    // Sync positive increments of power cover monotonically so spent generator cover is never restored.
    for (const [furnId, cover] of state.power.maxCoverGameSecondsByFurniture) {
      const prevSynced = this.syncedPowerCover.get(furnId) ?? 0;
      if (cover === Number.POSITIVE_INFINITY) {
        this.syncedPowerCover.set(furnId, Number.POSITIVE_INFINITY);
        this.pool.machineCoverGameSeconds.set(furnId, Number.POSITIVE_INFINITY);
      } else if (cover > prevSynced + EPSILON) {
        this.syncedPowerCover.set(furnId, cover);
        addStock(this.pool.machineCoverGameSeconds, furnId, cover - prevSynced, MAX_LIQUID_STOCK);
      }
    }
  }

  private unlockConditionalFurnitureInPool(): void {
    for (const [idx, cond] of this.world.conditionallyRemovableFurniture.entries()) {
      if (this.unlockedConditionals.has(idx) || (cond.exclusiveChoices && cond.exclusiveChoices.length > 0)) {
        continue;
      }
      const unblocked = cond.blockers.every((blockerId) => {
        const work = this.index.registry.furniture.get(blockerId)?.takeApart?.yield;
        return work !== undefined && poolMeetsQualities(this.index, this.pool, work.qualities);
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

  private syncDynamicSources(
    state: SkillClosureView,
    replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  ): void {
    for (const item of replenishing.items) {
      this.pool.stock.set(item, Number.POSITIVE_INFINITY);
      if (this.index.registry.items.get(item)?.consumable) {
        this.pool.consumableCharge.set(item, Number.POSITIVE_INFINITY);
      }
    }
    for (const liquid of replenishing.liquids) {
      this.pool.liquids.set(liquid, Number.POSITIVE_INFINITY);
    }
    this.syncPowerCoverDeltas(state);
    this.unlockConditionalFurnitureInPool();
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

  private isRepeatableTrainingRecipe(
    recipe: RecipeDef,
    state: SkillClosureView,
    replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  ): boolean {
    if (Object.keys(recipe.skills).length === 0) {
      return false;
    }
    const inputsReplenish = recipe.components.every((group) =>
      group.some((alt) => ('item' in alt ? replenishing.items.has(alt.item) : replenishing.liquids.has(alt.liquid))),
    );
    if (!inputsReplenish) {
      return false;
    }
    if (
      !recipeOperatingResourcesReplenish({
        index: this.index,
        recipe,
        items: state.items,
        skills: state.skills,
        unpoweredWorkstations: state.unpoweredWorkstations,
        workstationBonuses: state.workstationBonuses,
        maxConsumableFill: state.maxConsumableFill,
        replenishingItems: replenishing.items,
        power: state.power,
      })
    ) {
      return false;
    }
    return (
      !isRepairRecipe(recipe) ||
      hasRecurringRepairWear({
        index: this.index,
        world: this.world,
        state,
        replenishingItems: replenishing.items,
        recipe,
      })
    );
  }

  private collectRepeatableRecipeTiers(params: {
    readonly state: SkillClosureView;
    readonly executableRecipes: readonly RecipeDef[];
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly raise: (role: string, tier: number) => void;
  }): void {
    const { state, executableRecipes, replenishing, raise } = params;
    for (const recipe of executableRecipes) {
      if (!this.isRepeatableTrainingRecipe(recipe, state, replenishing)) {
        continue;
      }
      for (const award of recipeAwardsFor(this.index.registry, recipe)) {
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

  private minLevelInRange(levels: Iterable<number>, currentLevel: number, maxTier: number): number {
    let best = Number.POSITIVE_INFINITY;
    for (const level of levels) {
      if (level > currentLevel && level <= maxTier && level < best) {
        best = level;
      }
    }
    return best;
  }

  private nextNeededLevelForRole(role: string, currentLevel: number, maxTier: number): number {
    const { index } = this;
    const unlockLevels = (index.recipesBySkillUnlock.get(role) ?? []).map((e) => e.level);
    const reqLevels = (index.recipesByRequiredSkill.get(role) ?? []).map(
      (rId) => (index.registry.recipes.get(rId)?.skills as Partial<Record<string, number>> | undefined)?.[role] ?? 0,
    );
    const partLevels: number[] = [];
    for (const fId of index.furnitureByPartServiceSkill.get(role) ?? []) {
      for (const slot of index.partBlueprintByFurniture.get(fId)?.slots ?? []) {
        partLevels.push((slot.service.skills as Partial<Record<string, number>>)[role] ?? 0);
      }
    }
    const best = Math.min(
      this.minLevelInRange(unlockLevels, currentLevel, maxTier),
      this.minLevelInRange(reqLevels, currentLevel, maxTier),
      this.minLevelInRange(partLevels, currentLevel, maxTier),
    );
    return best <= maxTier ? best : Math.min(maxTier, currentLevel + 1);
  }

  private collectFirearmRoleAwards(role: string): { readonly awards: PracticeAward[]; readonly maxTier: number } {
    const acts = claimed(this.index.registry.skills, role)?.training?.activities;
    const shotP = acts?.shot?.practice ?? 0;
    const hitP = this.world.hasActors ? (acts?.hit?.practice ?? 0) : 0;
    const shotTier = Math.min(SKILL_LEVEL_MAX, acts?.shot?.tier ?? SKILL_LEVEL_MAX);
    const hitTier = Math.min(SKILL_LEVEL_MAX, acts?.hit?.tier ?? SKILL_LEVEL_MAX);
    const cur = this.levelOf(role);
    const awards: PracticeAward[] = [];
    let maxTier = 0;
    if (shotP > 0 && cur < shotTier) {
      awards.push({ role, amount: shotP, tier: shotTier });
      maxTier = Math.max(maxTier, shotTier);
    }
    if (hitP > 0 && cur < hitTier) {
      awards.push({ role, amount: hitP, tier: hitTier });
      maxTier = Math.max(maxTier, hitTier);
    }
    return { awards, maxTier };
  }

  private addFirearmRoleCones(params: {
    readonly role: string;
    readonly guns: readonly string[];
    readonly state: SkillClosureView;
    readonly replenishingItems: ReadonlySet<string>;
    readonly ensureRole: (role: string) => { readonly cone: RelevanceCone; maxTier: number };
  }): void {
    const { role, guns, state, replenishingItems, ensureRole } = params;
    const { awards, maxTier } = this.collectFirearmRoleAwards(role);
    if (awards.length === 0) {
      return;
    }
    for (const gun of guns) {
      const cal = state.items.has(gun) ? this.index.firearmCalibre.get(gun) : undefined;
      if (cal === undefined) {
        continue;
      }
      const hasFiniteAmmo = (this.index.ammoByCalibre.get(cal) ?? []).some(
        (a) => (state.items.has(a) || state.cartridges.has(a)) && !replenishingItems.has(a),
      );
      if (!hasFiniteAmmo) {
        continue;
      }
      const entry = ensureRole(role);
      entry.maxTier = Math.max(entry.maxTier, maxTier);
      const prev = entry.cone.shotCalibres.get(cal);
      entry.cone.shotCalibres.set(cal, { awards: prev ? [...prev.awards, ...awards] : awards });
    }
  }

  private mergeOverlappingCones(cones: readonly RelevanceCone[]): RelevanceCone[] {
    const merged: RelevanceCone[] = [];
    for (const cone of cones) {
      const colliding: number[] = [];
      for (let i = 0; i < merged.length; i += 1) {
        if (conesShareResource(merged[i]!, cone)) {
          colliding.push(i);
        }
      }
      if (colliding.length === 0) {
        merged.push(cone);
        continue;
      }
      const base = merged[colliding[0]!]!;
      mergeCones(base, cone);
      for (let k = colliding.length - 1; k >= 1; k -= 1) {
        mergeCones(base, merged[colliding[k]!]!);
        merged.splice(colliding[k]!, 1);
      }
    }
    return merged;
  }

  private buildRoleCones(
    state: SkillClosureView,
    executableRecipes: readonly RecipeDef[],
    replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  ): RelevanceCone[] {
    const { index, world } = this;
    const rev = buildReverseSourceMaps(index, world, state, executableRecipes);
    const ctx: ConeBuildCtx = { index, world, state, pool: this.pool, executableRecipes, replenishing, ...rev };

    const perRole = new Map<string, { readonly cone: RelevanceCone; maxTier: number }>();
    const ensureRole = (role: string) => {
      let entry = perRole.get(role);
      if (!entry) {
        entry = { cone: emptyCone([role]), maxTier: 0 };
        perRole.set(role, entry);
      }
      return entry;
    };

    for (const recipe of executableRecipes) {
      for (const award of recipeAwardsFor(index.registry, recipe)) {
        const tier = Math.min(SKILL_LEVEL_MAX, award.tier);
        if (award.amount > 0 && this.levelOf(award.role) < tier) {
          const entry = ensureRole(award.role);
          entry.cone.trainingRecipes.add(recipe);
          entry.maxTier = Math.max(entry.maxTier, tier);
        }
      }
    }
    if (claimed(index.registry.skills, 'firearmsCombat')) {
      this.addFirearmRoleCones({
        role: 'firearmsCombat',
        guns: [...index.firearmCalibre.keys()],
        state,
        replenishingItems: replenishing.items,
        ensureRole,
      });
    }
    if (claimed(index.registry.skills, 'longGunSteadiness')) {
      this.addFirearmRoleCones({
        role: 'longGunSteadiness',
        guns: [...index.longGuns],
        state,
        replenishingItems: replenishing.items,
        ensureRole,
      });
    }

    const cones: RelevanceCone[] = [];
    for (const [role, entry] of perRole) {
      const cur = this.levelOf(role);
      entry.cone.goalLevels.set(role, this.nextNeededLevelForRole(role, cur, entry.maxTier));
      populateBackwardCone(ctx, entry.cone);
      cones.push(entry.cone);
    }
    return this.mergeOverlappingCones(cones);
  }

  private snapshotProg(roles: readonly string[]): ProgSnapshot {
    const levels = new Map<string, number>();
    const practice = new Map<string, number>();
    for (const role of roles) {
      levels.set(role, this.levelOf(role));
      practice.set(role, this.practiceOf(role));
    }
    const needsCharState =
      this.character !== undefined &&
      roles.some((r) => claimed(this.index.registry.skills, r)?.waitingRecovery !== undefined);
    return {
      levels,
      practice,
      ...(needsCharState ? { charState: this.character!.snapshotState() } : {}),
    };
  }

  private stepProgWithCharacter(
    charState: Readonly<CharacterState>,
    useful: readonly PracticeAward[],
    roles: readonly string[],
  ): ProgSnapshot {
    const char = Character.restoreState(this.index.registry, charState);
    for (const a of useful) {
      const provider = claimed(this.index.registry.skills, a.role);
      if (!provider) {
        continue;
      }
      const clampedTier = Math.min(SKILL_LEVEL_MAX, Math.max(SKILL_LEVEL_MIN, a.tier));
      char.awardPractice(provider.id, a.amount, clampedTier);
      this.flushWaitingRecoveryOn(char, provider.id);
    }
    const nextLevels = new Map<string, number>();
    const nextPractice = new Map<string, number>();
    for (const role of roles) {
      const provider = claimed(this.index.registry.skills, role);
      nextLevels.set(role, provider ? (char.skills[provider.id] ?? SKILL_LEVEL_MIN) : SKILL_LEVEL_MIN);
      nextPractice.set(role, provider ? (char.practice[provider.id] ?? 0) : 0);
    }
    return { levels: nextLevels, practice: nextPractice, charState: char.snapshotState() };
  }

  private stepProg(base: ProgSnapshot, awards: readonly PracticeAward[], roles: readonly string[]): ProgSnapshot {
    const useful = awards.filter(
      (a) =>
        a.amount > 0 && roles.includes(a.role) && (base.levels.get(a.role) ?? 0) < Math.min(SKILL_LEVEL_MAX, a.tier),
    );
    if (useful.length === 0) {
      return base;
    }
    if (base.charState) {
      return this.stepProgWithCharacter(base.charState, useful, roles);
    }
    const nextLevels = new Map(base.levels);
    const nextPractice = new Map(base.practice);
    for (const a of useful) {
      const clampedTier = Math.min(SKILL_LEVEL_MAX, Math.max(SKILL_LEVEL_MIN, a.tier));
      let level = nextLevels.get(a.role) ?? SKILL_LEVEL_MIN;
      if (level >= clampedTier) {
        continue;
      }
      let remaining = (nextPractice.get(a.role) ?? 0) + this.effectivePracticeGain(a.amount);
      while (level < clampedTier && remaining >= this.thresholdAt(level)) {
        remaining -= this.thresholdAt(level);
        level += 1;
      }
      nextLevels.set(a.role, level);
      nextPractice.set(a.role, level >= clampedTier ? 0 : remaining);
    }
    return { levels: nextLevels, practice: nextPractice };
  }

  private nodePriority(
    prog: ProgSnapshot,
    cone: RelevanceCone,
    initialLevels: ReadonlyMap<string, number>,
    finiteCost: number,
  ): readonly [number, number, number] {
    let totalRaised = 0;
    let bestProgress = 0;
    for (const role of cone.roles) {
      const goal = cone.goalLevels.get(role) ?? SKILL_LEVEL_MAX;
      const init = initialLevels.get(role) ?? 0;
      const cur = Math.min(goal, prog.levels.get(role) ?? 0);
      totalRaised += Math.max(0, cur - init);
      if (cur < goal) {
        const threshold = this.thresholdAt(cur);
        const ratio = threshold > 0 ? Math.min(1, (prog.practice.get(role) ?? 0) / threshold) : 0;
        bestProgress = Math.max(bestProgress, ratio);
      }
    }
    return [totalRaised, bestProgress, finiteCost];
  }

  private runsNeededForNextLevel(
    prog: ProgSnapshot,
    awards: readonly PracticeAward[],
    roles: readonly string[],
  ): number {
    if (prog.charState) {
      return 1;
    }
    const perRun = new Map<string, number>();
    for (const a of awards) {
      if (!roles.includes(a.role)) {
        continue;
      }
      const lvl = prog.levels.get(a.role) ?? 0;
      if (lvl < Math.min(SKILL_LEVEL_MAX, a.tier)) {
        perRun.set(a.role, (perRun.get(a.role) ?? 0) + this.effectivePracticeGain(a.amount));
      }
    }
    let minRuns = Number.POSITIVE_INFINITY;
    for (const [role, gain] of perRun) {
      if (gain > EPSILON) {
        const lvl = prog.levels.get(role) ?? 0;
        const need = Math.max(0, this.thresholdAt(lvl) - (prog.practice.get(role) ?? 0));
        minRuns = Math.min(minRuns, Math.max(1, Math.ceil((need - EPSILON) / gain)));
      }
    }
    return Number.isFinite(minRuns) ? minRuns : 1;
  }

  private foldSingleChoiceGroups(
    pool: MutableFinitePool,
    cone: RelevanceCone,
    prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>,
    effects: SearchSideEffect[],
  ): boolean {
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    let changed = false;
    for (const gId of cone.choiceGroups) {
      const key = `${CHOICE_PREFIX}${gId}`;
      if ((pool.stock.get(key) ?? 0) < 1) {
        continue;
      }
      const variants = prunedGroups.get(gId) ?? [];
      if (variants.length <= 1) {
        spendStock(pool.stock, key, 1);
        if (variants.length === 1) {
          applyVariantDeltaToPool({
            index: this.index,
            world: this.world,
            pool,
            variant: variants[0]!,
            filter: onlyCone,
          });
          effects.push({ kind: 'variant', variant: variants[0]! });
        }
        changed = true;
      }
    }
    return changed;
  }

  private foldSingleLootBudgets(
    pool: MutableFinitePool,
    cone: RelevanceCone,
    prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>,
    effects: SearchSideEffect[],
  ): boolean {
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    let changed = false;
    for (const bId of cone.lootBudgets) {
      const key = `${LOOT_PREFIX}${bId}`;
      const rolls = pool.stock.get(key) ?? 0;
      if (rolls < 1) {
        continue;
      }
      const opts = prunedBudgets.get(bId) ?? [];
      if (opts.length <= 1) {
        pool.stock.delete(key);
        if (opts.length === 1) {
          applyLootOptionToPool({ index: this.index, pool, option: opts[0]!, rolls, filter: onlyCone });
          effects.push({ kind: 'loot', option: opts[0]!, rolls });
        }
        changed = true;
      }
    }
    return changed;
  }

  private topUpInfiniteChargedCells(pool: MutableFinitePool, cone: RelevanceCone): boolean {
    let changed = false;
    for (const cId of cone.consumables) {
      if ((pool.stock.get(cId) ?? 0) < 1 || pool.consumableCharge.get(cId) === Number.POSITIVE_INFINITY) {
        continue;
      }
      const chargers = this.index.chargersAcceptingCell.get(cId) ?? [];
      const hasInfinite = chargers.some(
        (ch) => poolFurnitureCount(pool, ch) >= 1 && pool.machineCoverGameSeconds.get(ch) === Number.POSITIVE_INFINITY,
      );
      if (hasInfinite) {
        pool.consumableCharge.set(cId, Number.POSITIVE_INFINITY);
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Lossless deterministic reduction on a search state:
   * - folds choice groups and loot budgets with 0 or 1 non-dominated relevant options;
   * - tops up rechargeable cells with infinite-cover chargers to `Infinity`.
   */
  private normalizeSearchPool(
    pool: MutableFinitePool,
    cone: RelevanceCone,
    prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>,
    prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>,
  ): SearchSideEffect[] {
    const effects: SearchSideEffect[] = [];
    let changed = true;
    while (changed) {
      changed = this.foldSingleChoiceGroups(pool, cone, prunedGroups, effects);
      changed = this.foldSingleLootBudgets(pool, cone, prunedBudgets, effects) || changed;
      changed = this.topUpInfiniteChargedCells(pool, cone) || changed;
    }
    return effects;
  }

  private expandChargersForCell(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cId: string;
    readonly room: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cId, room, pushChild } = params;
    for (const ch of this.index.chargersAcceptingCell.get(cId) ?? []) {
      const cover = pool.machineCoverGameSeconds.get(ch) ?? 0;
      if (cover <= EPSILON || poolFurnitureCount(pool, ch) < 1) {
        continue;
      }
      const added = chargerAddedChargeUnits(this.index.registry, ch, cId, cover);
      if (added <= EPSILON) {
        continue;
      }
      const nextPool = cloneFinitePool(pool);
      const usedSec = added > room ? cover * (room / added) : cover;
      spendStock(nextPool.machineCoverGameSeconds, ch, usedSec);
      addStock(nextPool.consumableCharge, cId, Math.min(room, added), MAX_LIQUID_STOCK);
      pushChild({ nextProg: prog, nextPool, awards: [], costDelta: 0.25 });
    }
  }

  private expandFiniteChargerTransitions(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, pushChild } = params;
    for (const cId of cone.consumables) {
      const cDef = this.index.registry.items.get(cId);
      const count = pool.stock.get(cId) ?? 0;
      if (!(cDef?.consumable?.rechargeable && count >= 1)) {
        continue;
      }
      const room = cDef.consumable.capacity * count - (pool.consumableCharge.get(cId) ?? 0);
      if (room > EPSILON) {
        this.expandChargersForCell({ pool, prog, cId, room, pushChild });
      }
    }
  }

  private expandFirstChoiceGroupBranch(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, prunedGroups, pushChild } = params;
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    for (const gId of cone.choiceGroups) {
      const key = `${CHOICE_PREFIX}${gId}`;
      if ((pool.stock.get(key) ?? 0) < 1) {
        continue;
      }
      for (const variant of prunedGroups.get(gId) ?? []) {
        const nextPool = cloneFinitePool(pool);
        spendStock(nextPool.stock, key, 1);
        applyVariantDeltaToPool({ index: this.index, world: this.world, pool: nextPool, variant, filter: onlyCone });
        pushChild({ nextProg: prog, nextPool, awards: [], costDelta: 0.1, effect: { kind: 'variant', variant } });
      }
      return;
    }
  }

  private expandChoiceAndLootBranches(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, prunedBudgets, pushChild } = params;
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    this.expandFirstChoiceGroupBranch(params);
    for (const bId of cone.lootBudgets) {
      const key = `${LOOT_PREFIX}${bId}`;
      const rolls = pool.stock.get(key) ?? 0;
      if (rolls < 1) {
        continue;
      }
      for (const opt of prunedBudgets.get(bId) ?? []) {
        const nextPool = cloneFinitePool(pool);
        spendStock(nextPool.stock, key, 1);
        applyLootOptionToPool({ index: this.index, pool: nextPool, option: opt, rolls: 1, filter: onlyCone });
        pushChild({
          nextProg: prog,
          nextPool,
          awards: [],
          costDelta: 0.1,
          effect: { kind: 'loot', option: opt, rolls: 1 },
        });
        if (rolls >= 2) {
          const allPool = cloneFinitePool(pool);
          spendStock(allPool.stock, key, rolls);
          applyLootOptionToPool({ index: this.index, pool: allPool, option: opt, rolls, filter: onlyCone });
          pushChild({
            nextProg: prog,
            nextPool: allPool,
            awards: [],
            costDelta: 0.1 * rolls,
            effect: { kind: 'loot', option: opt, rolls },
          });
        }
      }
      return;
    }
  }

  private expandSearchState(params: {
    readonly node: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>;
    readonly initialLevels: ReadonlyMap<string, number>;
    readonly emit: (next: SearchNode) => void;
  }): void {
    const { node, cone, state, replenishing, prunedBudgets, prunedGroups, initialLevels, emit } = params;
    const { prog, pool } = node;
    const currentSkills = new Map(state.skills);
    for (const [role, lvl] of prog.levels) {
      currentSkills.set(role, lvl);
    }

    const pushChild = (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => {
      const normEffects = this.normalizeSearchPool(child.nextPool, cone, prunedBudgets, prunedGroups);
      emit({
        prog: child.nextProg,
        pool: child.nextPool,
        parent: node,
        appliedAwards: child.awards,
        sideEffects: child.effect ? [child.effect, ...normEffects] : normEffects,
        finiteCost: node.finiteCost + child.costDelta,
        priorityKey: this.nodePriority(child.nextProg, cone, initialLevels, node.finiteCost + child.costDelta),
      });
    };

    this.expandFiniteChargerTransitions({ pool, prog, cone, pushChild });
    this.expandRecipeActions({ pool, prog, cone, state, replenishing, skills: currentSkills, pushChild });
    this.expandFirearmShots({ pool, prog, cone, replenishing, pushChild });
    this.expandNonCraftProducers({ pool, prog, cone, skills: currentSkills, pushChild });
    this.expandChoiceAndLootBranches({ pool, prog, cone, prunedBudgets, prunedGroups, pushChild });
  }

  private poolWorkToolLevels(
    pool: MutableFinitePool,
    yields: readonly { readonly toolModifier?: { readonly quality: string } | undefined }[],
  ): Record<string, number> {
    const toolLevels: Record<string, number> = {};
    for (const row of yields) {
      if (row.toolModifier) {
        toolLevels[row.toolModifier.quality] = poolHandheldLevelForModifier(this.index, pool, row.toolModifier.quality);
      }
    }
    return toolLevels;
  }

  private expandFurnitureTakeApart(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly fId: string;
    readonly def: NonNullable<ReturnType<Registry['furniture']['get']>>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, skills, fId, def, pushChild } = params;
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    const remKey = `${FURN_REM_PREFIX}${fId}`;
    const yieldWork = def.takeApart?.yield;
    if (
      !(
        yieldWork &&
        (pool.stock.get(remKey) ?? 0) >= 1 &&
        poolMeetsQualities(this.index, pool, yieldWork.qualities, { furniture: fId })
      )
    ) {
      return;
    }
    const skillLevel = claimed(this.index.registry.skills, yieldWork.skill)
      ? (skills.get(yieldWork.skill) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
    const outputs = pieceDisassemblyOutputs(yieldWork, skillLevel, this.poolWorkToolLevels(pool, yieldWork.yields));
    if (!outputs.some((o) => cone.items.has(o.item))) {
      return;
    }
    const nextPool = cloneFinitePool(pool);
    spendStock(nextPool.stock, remKey, 1);
    for (const o of outputs) {
      creditItemToPool({ index: this.index, pool: nextPool, itemId: o.item, count: o.count, filter: onlyCone });
    }
    pushChild({ nextProg: prog, nextPool, awards: [], costDelta: 0.5, effect: { kind: 'items', items: outputs } });
  }

  private expandFurnitureTakeApartAndRuin(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly fId: string;
    readonly def: NonNullable<ReturnType<Registry['furniture']['get']>>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, fId, def, pushChild } = params;
    this.expandFurnitureTakeApart(params);
    const fixedKey = `${FURN_FIXED_PREFIX}${fId}`;
    const remKey = `${FURN_REM_PREFIX}${fId}`;
    let ruinKey: string | undefined;
    if ((pool.stock.get(fixedKey) ?? 0) >= 1) {
      ruinKey = fixedKey;
    } else if ((pool.stock.get(remKey) ?? 0) >= 1) {
      ruinKey = remKey;
    }
    if (ruinKey === undefined || !this.world.destructibleFurniture.has(fId)) {
      return;
    }
    const ruinOut: { item: string; count: number }[] = [];
    if (!isNonBodyDoor(def) && def.ruin) {
      for (const d of def.ruin.debris) {
        ruinOut.push({ item: d.item, count: d.count });
      }
    }
    if (def.window) {
      ruinOut.push({ item: def.window.shards.item, count: def.window.shards.count });
    }
    if (!ruinOut.some((o) => cone.items.has(o.item))) {
      return;
    }
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    const nextPool = cloneFinitePool(pool);
    spendStock(nextPool.stock, ruinKey, 1);
    for (const o of ruinOut) {
      creditItemToPool({ index: this.index, pool: nextPool, itemId: o.item, count: o.count, filter: onlyCone });
    }
    pushChild({ nextProg: prog, nextPool, awards: [], costDelta: 0.6, effect: { kind: 'items', items: ruinOut } });
  }

  private extractableHousingParts(
    slot: NonNullable<ReturnType<StaticReachabilityIndex['partBlueprintByFurniture']['get']>>['slots'][number],
    among: readonly string[],
    cone: RelevanceCone,
  ): string[] {
    const candidates: string[] = [];
    if (slot.initial && !(among.length === 1 && among[0] === slot.id) && cone.items.has(slot.initial.item)) {
      candidates.push(slot.initial.item);
    }
    if (slot.failed && cone.items.has(slot.failed.item) && !candidates.includes(slot.failed.item)) {
      candidates.push(slot.failed.item);
    }
    return candidates;
  }

  private expandFurnitureHousingSlots(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly fId: string;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, skills, fId, pushChild } = params;
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    const bp = this.index.partBlueprintByFurniture.get(fId);
    const among = bp?.failure?.among ?? [];
    for (const slot of bp?.slots ?? []) {
      const slotKey = `${SLOT_PREFIX}${fId}:${slot.id}`;
      if ((pool.stock.get(slotKey) ?? 0) < 1) {
        continue;
      }
      const skillsOk = Object.entries(slot.service.skills).every(
        ([role, lvl]) => !claimed(this.index.registry.skills, role) || (skills.get(role) ?? 0) >= lvl,
      );
      if (!(skillsOk && poolMeetsQualities(this.index, pool, slot.service.qualities))) {
        continue;
      }
      for (const part of this.extractableHousingParts(slot, among, cone)) {
        const nextPool = cloneFinitePool(pool);
        spendStock(nextPool.stock, slotKey, 1);
        creditItemToPool({ index: this.index, pool: nextPool, itemId: part, count: 1, filter: onlyCone });
        pushChild({
          nextProg: prog,
          nextPool,
          awards: [],
          costDelta: 0.5,
          effect: { kind: 'items', items: [{ item: part, count: 1 }] },
        });
      }
    }
  }

  private expandBoardingProducers(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, skills, pushChild } = params;
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    for (const bId of cone.boardings) {
      const bKey = `${BOARDING_PREFIX}${bId}`;
      const work = this.index.registry.boardings.get(bId)?.takeApart;
      if (!(work && (pool.stock.get(bKey) ?? 0) >= 1 && poolMeetsQualities(this.index, pool, work.qualities))) {
        continue;
      }
      const skillLevel = claimed(this.index.registry.skills, work.skill)
        ? (skills.get(work.skill) ?? SKILL_LEVEL_MIN)
        : SKILL_LEVEL_MIN;
      const outputs = pieceDisassemblyOutputs(work, skillLevel, this.poolWorkToolLevels(pool, work.yields));
      if (!outputs.some((o) => cone.items.has(o.item))) {
        continue;
      }
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, bKey, 1);
      for (const o of outputs) {
        creditItemToPool({ index: this.index, pool: nextPool, itemId: o.item, count: o.count, filter: onlyCone });
      }
      pushChild({ nextProg: prog, nextPool, awards: [], costDelta: 0.5, effect: { kind: 'items', items: outputs } });
    }
  }

  private expandBoardingAndVehicleProducers(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, pushChild } = params;
    this.expandBoardingProducers(params);
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    for (const [vIdx, veh] of this.world.vehicles.entries()) {
      const plan = vehicleFittingPlan(this.index.registry, veh.blueprint, veh.removed);
      for (const fit of plan) {
        const vKey = `${VEHICLE_PREFIX}${vIdx}:${fit.id}`;
        const curCount = pool.stock.get(vKey) ?? 0;
        if (!(cone.vehicleKeys.has(vKey) && fit.removable && curCount >= 1)) {
          continue;
        }
        const blocked = plan.some(
          (other) =>
            other.supportedBy.includes(fit.id) &&
            (pool.stock.get(`${VEHICLE_PREFIX}${vIdx}:${other.id}`) ?? 0) >= curCount,
        );
        if (
          blocked ||
          (fit.qualities.length > 0 && !poolMeetsQualities(this.index, pool, Object.fromEntries(fit.qualities)))
        ) {
          continue;
        }
        const nextPool = cloneFinitePool(pool);
        spendStock(nextPool.stock, vKey, 1);
        creditItemToPool({ index: this.index, pool: nextPool, itemId: fit.part, count: 1, filter: onlyCone });
        pushChild({
          nextProg: prog,
          nextPool,
          awards: [],
          costDelta: 0.5,
          effect: { kind: 'items', items: [{ item: fit.part, count: 1 }] },
        });
      }
    }
  }

  private expandItemServingAndUnpack(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly itemId: string;
    readonly def: ItemDef;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, itemId, def, pushChild } = params;
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    if (def.serving?.empty !== undefined && cone.items.has(def.serving.empty)) {
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, itemId, 1);
      creditItemToPool({ index: this.index, pool: nextPool, itemId: def.serving.empty, count: 1, filter: onlyCone });
      pushChild({
        nextProg: prog,
        nextPool,
        awards: [],
        costDelta: 0.4,
        effect: { kind: 'items', items: [{ item: def.serving.empty, count: 1 }] },
      });
    }
    if (
      def.unpack &&
      cone.items.has(def.unpack.item) &&
      poolMeetsQualities(this.index, pool, def.unpack.qualities, { item: itemId })
    ) {
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, itemId, 1);
      creditItemToPool({
        index: this.index,
        pool: nextPool,
        itemId: def.unpack.item,
        count: def.unpack.count,
        filter: onlyCone,
      });
      pushChild({
        nextProg: prog,
        nextPool,
        awards: [],
        costDelta: 0.4,
        effect: { kind: 'items', items: [{ item: def.unpack.item, count: def.unpack.count }] },
      });
    }
  }

  private expandItemDisassembly(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly itemId: string;
    readonly count: number;
    readonly def: ItemDef;
    readonly hasEmbedded: boolean;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, skills, itemId, count, def, hasEmbedded, pushChild } = params;
    if (!(def.disassembly && poolMeetsQualities(this.index, pool, def.disassembly.qualities, { item: itemId }))) {
      return;
    }
    const skillLevel = claimed(this.index.registry.skills, def.disassembly.skill)
      ? (skills.get(def.disassembly.skill) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
    const excludeItem = count >= 2 ? undefined : itemId;
    const outputs = disassemblyOutputs(
      def,
      skillLevel,
      (q) => poolHandheldLevelForModifier(this.index, pool, q, excludeItem),
      'disassembly',
    );
    if (!(outputs.some((o) => cone.items.has(o.item)) || (def.disassembly.liquidRecovery && hasEmbedded))) {
      return;
    }
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    const nextPool = cloneFinitePool(pool);
    spendStock(nextPool.stock, itemId, 1);
    for (const o of outputs) {
      creditItemToPool({ index: this.index, pool: nextPool, itemId: o.item, count: o.count, filter: onlyCone });
    }
    this.applyEmbeddedLiquidOnPool(nextPool, itemId, 'disassembly', skills);
    pushChild({
      nextProg: prog,
      nextPool,
      awards: [],
      costDelta: 0.5,
      effect: outputs.length > 0 ? { kind: 'items', items: outputs } : undefined,
    });
  }

  private expandSingleItemProducers(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly itemId: string;
    readonly count: number;
    readonly def: ItemDef;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, skills, itemId, def, pushChild } = params;
    this.expandItemServingAndUnpack(params);
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    const hasEmbedded = pool.embeddedLiquids.some(
      (e) => !e.consumed && e.item === itemId && cone.liquids.has(e.liquid),
    );
    if (def.salvage?.some((s) => cone.items.has(s.item)) || (def.salvageLiquidRecovery && hasEmbedded)) {
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, itemId, 1);
      const salvOuts = def.salvage ?? [];
      for (const s of salvOuts) {
        creditItemToPool({ index: this.index, pool: nextPool, itemId: s.item, count: s.count, filter: onlyCone });
      }
      this.applyEmbeddedLiquidOnPool(nextPool, itemId, 'salvage', skills);
      pushChild({
        nextProg: prog,
        nextPool,
        awards: [],
        costDelta: 0.6,
        effect: salvOuts.length > 0 ? { kind: 'items', items: salvOuts } : undefined,
      });
    }
    this.expandItemDisassembly({ ...params, hasEmbedded });
  }

  private expandNonCraftProducers(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, skills, pushChild } = params;
    const { index, world } = this;
    for (const fId of cone.furniture) {
      if (!(world.destructibleFurniture.has(fId) || (pool.stock.get(`${FURN_REM_PREFIX}${fId}`) ?? 0) > 0)) {
        continue;
      }
      const def = index.registry.furniture.get(fId);
      if (!def) {
        continue;
      }
      this.expandFurnitureTakeApartAndRuin({ pool, prog, cone, skills, fId, def, pushChild });
      this.expandFurnitureHousingSlots({ pool, prog, cone, skills, fId, pushChild });
    }
    this.expandBoardingAndVehicleProducers({ pool, prog, cone, skills, pushChild });
    for (const itemId of cone.items) {
      const count = pool.stock.get(itemId) ?? 0;
      const def = count >= 1 ? index.registry.items.get(itemId) : undefined;
      if (def) {
        this.expandSingleItemProducers({ pool, prog, cone, skills, itemId, count, def, pushChild });
      }
    }
  }

  private applyEmbeddedLiquidOnPool(
    pool: MutableFinitePool,
    itemId: string,
    operation: 'disassembly' | 'salvage',
    skills: ReadonlyMap<string, number>,
  ): void {
    const { index } = this;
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
        ? (skills.get(role) ?? SKILL_LEVEL_MIN)
        : SKILL_LEVEL_MIN;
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
      toolLevel: (q) => poolHandheldLevelForModifier(index, pool, q),
      operation,
    });
    entry.consumed = true;
    for (const out of outputs) {
      if (out.volumeMicrolitres > 0 && poolHasFillableVesselFor(index, pool, out.liquid)) {
        addStock(pool.liquids, out.liquid, out.volumeMicrolitres, MAX_LIQUID_STOCK);
      }
    }
  }

  private applyRecipeResultToPool(
    pool: MutableFinitePool,
    cone: RelevanceCone,
    recipe: RecipeDef,
    runs: number,
  ): SearchSideEffect | undefined {
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    if (isRepairRecipe(recipe)) {
      return undefined;
    }
    if ('item' in recipe.result) {
      creditItemToPool({
        index: this.index,
        pool,
        itemId: recipe.result.item,
        count: recipe.result.count * runs,
        filter: onlyCone,
      });
      return { kind: 'items', items: [{ item: recipe.result.item, count: recipe.result.count * runs }] };
    }
    if ('entity' in recipe.result) {
      if (cone.furniture.has(recipe.result.entity)) {
        addStock(pool.stock, `${FURN_REM_PREFIX}${recipe.result.entity}`, runs);
      }
      return { kind: 'furn', furniture: recipe.result.entity, count: runs };
    }
    return undefined;
  }

  private spendRecipeInputsFromPool(pool: MutableFinitePool, inputs: AggregatedInputs, multiplier = 1): boolean {
    for (const [id, cnt] of inputs.items) {
      if (!spendStock(pool.stock, id, cnt * multiplier)) {
        return false;
      }
    }
    for (const [id, vol] of inputs.liquids) {
      if (!spendStock(pool.liquids, id, vol * multiplier)) {
        return false;
      }
    }
    return true;
  }

  private spendOperatingPlanFromPool(pool: MutableFinitePool, op: OperatingCostPlan, multiplier = 1): boolean {
    if (
      op.machineFurniture !== undefined &&
      !spendStock(pool.machineCoverGameSeconds, op.machineFurniture, op.machineGameSeconds * multiplier)
    ) {
      return false;
    }
    for (const [cId, drain] of op.consumableDrains) {
      if (!spendStock(pool.consumableCharge, cId, drain * multiplier)) {
        return false;
      }
    }
    return true;
  }

  private emitRecipeOperatingTransition(params: {
    readonly pool: MutableFinitePool;
    readonly postSpend: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly recipe: RecipeDef;
    readonly inputs: AggregatedInputs;
    readonly op: OperatingCostPlan;
    readonly awards: readonly PracticeAward[];
    readonly givesUsefulPractice: boolean;
    readonly recurringRepair: boolean;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const {
      pool,
      postSpend,
      prog,
      cone,
      recipe,
      inputs,
      op,
      awards,
      givesUsefulPractice,
      recurringRepair,
      skills,
      pushChild,
    } = params;
    const nextPool = cloneFinitePool(postSpend);
    if (!this.spendOperatingPlanFromPool(nextPool, op, 1)) {
      return;
    }
    if (
      isRepairRecipe(recipe) &&
      !recurringRepair &&
      !consumeOneFiniteRepairTarget(this.index.registry, nextPool, recipe, skills)
    ) {
      return;
    }
    const singleEffect = this.applyRecipeResultToPool(nextPool, cone, recipe, 1);
    const nextProg = givesUsefulPractice ? this.stepProg(prog, awards, cone.roles) : prog;
    const costDelta = [...inputs.items.values()].reduce((s, c) => s + c, 0) + inputs.liquids.size + 1;
    pushChild({
      nextProg,
      nextPool,
      awards: givesUsefulPractice ? awards : [],
      costDelta,
      effect: singleEffect,
    });

    if (!(givesUsefulPractice && recurringRepair && !prog.charState)) {
      return;
    }
    const runsNeeded = this.runsNeededForNextLevel(prog, awards, cone.roles);
    const extraRuns = runsNeeded >= 2 ? this.affordableBatchRuns({ pool, inputs, op, recipe, maxRuns: runsNeeded }) : 0;
    if (extraRuns < 2) {
      return;
    }
    const batchPool = cloneFinitePool(pool);
    this.spendRecipeInputsFromPool(batchPool, inputs, extraRuns);
    this.spendOperatingPlanFromPool(batchPool, op, extraRuns);
    const batchEffect = this.applyRecipeResultToPool(batchPool, cone, recipe, extraRuns);
    const scaledAwards = awards.map((a) => ({ ...a, amount: a.amount * extraRuns }));
    pushChild({
      nextProg: this.stepProg(prog, scaledAwards, cone.roles),
      nextPool: batchPool,
      awards: scaledAwards,
      costDelta: costDelta * extraRuns,
      effect: batchEffect,
    });
  }

  private isRecipeActionRelevant(
    recipe: RecipeDef,
    awards: readonly PracticeAward[],
    prog: ProgSnapshot,
    cone: RelevanceCone,
  ): { readonly relevant: boolean; readonly givesUsefulPractice: boolean } {
    const givesUsefulPractice = awards.some(
      (a) =>
        cone.roles.includes(a.role) &&
        a.amount > 0 &&
        (prog.levels.get(a.role) ?? 0) < Math.min(SKILL_LEVEL_MAX, a.tier),
    );
    if (givesUsefulPractice) {
      return { relevant: true, givesUsefulPractice: true };
    }
    if (isRepairRecipe(recipe)) {
      return { relevant: false, givesUsefulPractice: false };
    }
    if ('item' in recipe.result) {
      const liq = this.index.initialLiquidByVessel.get(recipe.result.item);
      const relevant = cone.items.has(recipe.result.item) || (liq !== undefined && cone.liquids.has(liq));
      return { relevant, givesUsefulPractice: false };
    }
    const relevant = 'entity' in recipe.result && cone.furniture.has(recipe.result.entity);
    return { relevant, givesUsefulPractice: false };
  }

  private expandRecipeActions(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
    readonly recipeFilter?: ReadonlySet<RecipeDef> | undefined;
  }): void {
    const { pool, prog, cone, state, replenishing, skills, pushChild, recipeFilter } = params;
    const { index, world } = this;
    for (const recipe of recipeFilter ?? cone.recipes) {
      const awards = recipeAwardsFor(index.registry, recipe);
      const { relevant, givesUsefulPractice } = this.isRecipeActionRelevant(recipe, awards, prog, cone);
      if (!relevant) {
        continue;
      }
      const recurringRepair =
        !isRepairRecipe(recipe) ||
        hasRecurringRepairWear({ index, world, state, replenishingItems: replenishing.items, recipe });

      for (const inputs of enumerateSatisfiableRecipeInputs(recipe, replenishing, pool)) {
        const postSpend = cloneFinitePool(pool);
        if (!this.spendRecipeInputsFromPool(postSpend, inputs, 1)) {
          continue;
        }
        const opPlans = resolveOperatingCostPlans({ index, recipe, postSpendPool: postSpend, state, skills });
        for (const op of opPlans) {
          this.emitRecipeOperatingTransition({
            pool,
            postSpend,
            prog,
            cone,
            recipe,
            inputs,
            op,
            awards,
            givesUsefulPractice,
            recurringRepair,
            skills,
            pushChild,
          });
        }
      }
    }
  }

  private affordableInputBatchRuns(
    pool: MutableFinitePool,
    inputs: AggregatedInputs,
    toolItems: ReadonlySet<string>,
    maxRuns: number,
  ): number {
    let affordable = maxRuns;
    for (const [id, cnt] of inputs.items) {
      const have = pool.stock.get(id) ?? 0;
      if (have !== Number.POSITIVE_INFINITY) {
        const reserve = toolItems.has(id) ? 1 : 0;
        affordable = Math.min(affordable, Math.floor(Math.max(0, have - reserve) / cnt));
      }
    }
    for (const [id, vol] of inputs.liquids) {
      const have = pool.liquids.get(id) ?? 0;
      if (have !== Number.POSITIVE_INFINITY) {
        affordable = Math.min(affordable, Math.floor(have / vol));
      }
    }
    return affordable;
  }

  private collectRecipeToolItems(recipe: RecipeDef): Set<string> {
    const toolItems = new Set<string>();
    for (const q of Object.keys(recipe.qualities)) {
      for (const e of this.index.itemsByQuality.get(q) ?? []) {
        toolItems.add(e.item);
      }
    }
    return toolItems;
  }

  private affordableBatchRuns(params: {
    readonly pool: MutableFinitePool;
    readonly inputs: AggregatedInputs;
    readonly op: OperatingCostPlan;
    readonly recipe: RecipeDef;
    readonly maxRuns: number;
  }): number {
    const { pool, inputs, op, recipe, maxRuns } = params;
    let affordable = this.affordableInputBatchRuns(pool, inputs, this.collectRecipeToolItems(recipe), maxRuns);
    if (op.machineFurniture !== undefined && op.machineGameSeconds > EPSILON) {
      const cover = pool.machineCoverGameSeconds.get(op.machineFurniture) ?? 0;
      if (cover !== Number.POSITIVE_INFINITY) {
        affordable = Math.min(affordable, Math.floor((cover + EPSILON) / op.machineGameSeconds));
      }
    }
    for (const [cId, drain] of op.consumableDrains) {
      if (drain > EPSILON) {
        const charge = pool.consumableCharge.get(cId) ?? 0;
        if (charge !== Number.POSITIVE_INFINITY) {
          affordable = Math.min(affordable, Math.floor((charge + EPSILON) / drain));
        }
      }
    }
    return Math.max(0, affordable);
  }

  private emitShotTransition(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly ammo: string;
    readonly spentCase: string;
    readonly runs: number;
    readonly awards: readonly PracticeAward[];
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, ammo, spentCase, runs, awards, pushChild } = params;
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    const nextPool = cloneFinitePool(pool);
    spendStock(nextPool.stock, ammo, runs);
    creditItemToPool({ index: this.index, pool: nextPool, itemId: spentCase, count: runs, filter: onlyCone });
    const scaledAwards = runs === 1 ? awards : awards.map((a) => ({ ...a, amount: a.amount * runs }));
    pushChild({
      nextProg: this.stepProg(prog, scaledAwards, cone.roles),
      nextPool,
      awards: scaledAwards,
      costDelta: runs,
      effect: { kind: 'items', items: [{ item: spentCase, count: runs }] },
    });
  }

  private expandCalibreShots(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly calibre: string;
    readonly awards: readonly PracticeAward[];
    readonly replenishingItems: ReadonlySet<string>;
    readonly emittedPureShot: { value: boolean };
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, calibre, awards, replenishingItems, emittedPureShot, pushChild } = params;
    const spentCase = spentCaseId(calibre);
    for (const ammo of this.index.ammoByCalibre.get(calibre) ?? []) {
      const have = pool.stock.get(ammo) ?? 0;
      if (replenishingItems.has(ammo) || have < 1) {
        continue;
      }
      const runsNeeded = this.runsNeededForNextLevel(prog, awards, cone.roles);
      if (cone.pureShotAmmo.has(ammo) && !prog.charState) {
        if (emittedPureShot.value) {
          continue;
        }
        emittedPureShot.value = true;
        this.emitShotTransition({
          pool,
          prog,
          cone,
          ammo,
          spentCase,
          runs: Math.max(1, Math.min(have, runsNeeded)),
          awards,
          pushChild,
        });
        continue;
      }
      this.emitShotTransition({ pool, prog, cone, ammo, spentCase, runs: 1, awards, pushChild });
      const batchRuns = Math.min(have, runsNeeded);
      if (batchRuns >= 2 && !prog.charState) {
        this.emitShotTransition({ pool, prog, cone, ammo, spentCase, runs: batchRuns, awards, pushChild });
      }
    }
  }

  private expandFirearmShots(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => void;
  }): void {
    const { pool, prog, cone, replenishing, pushChild } = params;
    const emittedPureShot = { value: false };
    const sortedCalibres = [...cone.shotCalibres.entries()].sort(
      ([cA, a], [cB, b]) => b.awards.length - a.awards.length || compareCodeUnits(cA, cB),
    );
    for (const [calibre, { awards }] of sortedCalibres) {
      const hasGun = (this.index.firearmsByCalibre.get(calibre) ?? []).some((g) => (pool.stock.get(g) ?? 0) >= 1);
      const useful = awards.some(
        (a) =>
          cone.roles.includes(a.role) &&
          a.amount > 0 &&
          (prog.levels.get(a.role) ?? 0) < Math.min(SKILL_LEVEL_MAX, a.tier),
      );
      if (!(hasGun && useful)) {
        continue;
      }
      this.expandCalibreShots({
        pool,
        prog,
        cone,
        calibre,
        awards,
        replenishingItems: replenishing.items,
        emittedPureShot,
        pushChild,
      });
    }
  }

  private replayOutsideConeSideEffect(eff: SearchSideEffect, cone: RelevanceCone): void {
    const outsideCone: PoolConeFilter = { cone, mode: 'outsideCone' };
    if (eff.kind === 'variant') {
      applyVariantDeltaToPool({
        index: this.index,
        world: this.world,
        pool: this.pool,
        variant: eff.variant,
        filter: outsideCone,
      });
      return;
    }
    if (eff.kind === 'loot') {
      applyLootOptionToPool({
        index: this.index,
        pool: this.pool,
        option: eff.option,
        rolls: eff.rolls,
        filter: outsideCone,
      });
      return;
    }
    if (eff.kind === 'items') {
      for (const entry of eff.items) {
        creditItemToPool({
          index: this.index,
          pool: this.pool,
          itemId: entry.item,
          count: entry.count,
          filter: outsideCone,
        });
      }
      return;
    }
    if (!cone.furniture.has(eff.furniture)) {
      addStock(this.pool.stock, `${FURN_REM_PREFIX}${eff.furniture}`, eff.count);
    }
  }

  private commitWinningSearchNode(
    winner: SearchNode,
    cone: RelevanceCone,
    replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  ): boolean {
    const chain: SearchNode[] = [];
    for (let cur: SearchNode | undefined = winner; cur !== undefined; cur = cur.parent) {
      chain.push(cur);
    }
    chain.reverse();
    commitConePoolToWorld({
      worldPool: this.pool,
      conePool: winner.pool,
      cone,
      index: this.index,
      replenishing,
    });
    for (const step of chain) {
      for (const eff of step.sideEffects) {
        this.replayOutsideConeSideEffect(eff, cone);
      }
    }
    let leveled = false;
    for (const step of chain) {
      for (const award of step.appliedAwards) {
        leveled = this.awardOne(award.role, award.amount, award.tier) || leveled;
      }
    }
    return leveled;
  }

  private noteNestedMax(outer: Map<string, Map<number, number>>, k1: string, k2: number, val: number): void {
    let m = outer.get(k1);
    if (!m) {
      m = new Map();
      outer.set(k1, m);
    }
    m.set(k2, Math.max(m.get(k2) ?? 0, val));
  }

  private relaxItemEntriesIntoMaxMaps(params: {
    readonly entries: readonly {
      readonly item: string;
      readonly count: number;
      readonly chargeShare?: number | undefined;
    }[];
    readonly cone: RelevanceCone;
    readonly maxItem: Map<string, number>;
    readonly maxCharge: Map<string, number>;
  }): void {
    const { entries, cone, maxItem, maxCharge } = params;
    for (const e of entries) {
      if (cone.items.has(e.item)) {
        maxItem.set(e.item, Math.max(maxItem.get(e.item) ?? 0, e.count));
      }
      const def = this.index.registry.items.get(e.item);
      if (def?.consumable && cone.consumables.has(e.item)) {
        const ch = def.consumable.capacity * Math.min(1, e.chargeShare ?? 1) * e.count;
        maxCharge.set(e.item, Math.max(maxCharge.get(e.item) ?? 0, ch));
      }
    }
  }

  private relaxVariantItemsAndLiquids(params: {
    readonly variant: PlacementVariantDelta;
    readonly cone: RelevanceCone;
    readonly item: Map<string, number>;
    readonly charge: Map<string, number>;
    readonly liq: Map<string, number>;
  }): void {
    const { variant: v, cone, item, charge, liq } = params;
    this.relaxItemEntriesIntoMaxMaps({ entries: v.items, cone, maxItem: item, maxCharge: charge });
    for (const l of v.liquids) {
      if (cone.liquids.has(l.liquid)) {
        liq.set(l.liquid, Math.max(liq.get(l.liquid) ?? 0, l.volumeMicrolitres));
      }
    }
    for (const emb of v.embeddedLiquids) {
      if (cone.liquids.has(emb.entry.liquid)) {
        liq.set(emb.entry.liquid, Math.max(liq.get(emb.entry.liquid) ?? 0, emb.entry.volumeMicrolitres));
      }
    }
  }

  private relaxVariantDamageAndChildren(params: {
    readonly variant: PlacementVariantDelta;
    readonly cone: RelevanceCone;
    readonly count: number;
    readonly optStock: Map<string, number>;
    readonly groupQueue: string[];
    readonly dmgItem: Map<string, Map<number, number>>;
    readonly dmgFurn: Map<string, Map<number, number>>;
  }): void {
    const { variant: v, cone, count, optStock, groupQueue, dmgItem, dmgFurn } = params;
    for (const d of v.damagedItems) {
      if (cone.damagedItems.has(d.item)) {
        this.noteNestedMax(dmgItem, d.item, d.condition, d.count);
      }
    }
    for (const d of v.damagedFurniture) {
      if (cone.damagedFurniture.has(d.furniture)) {
        this.noteNestedMax(dmgFurn, d.furniture, d.wear, d.count);
      }
    }
    for (const c of v.childGroups) {
      if (cone.choiceGroups.has(c)) {
        addStock(optStock, `${CHOICE_PREFIX}${c}`, count);
        groupQueue.push(c);
      }
    }
  }

  private relaxChoiceVariantIntoMaps(params: {
    readonly variant: PlacementVariantDelta;
    readonly cone: RelevanceCone;
    readonly count: number;
    readonly optStock: Map<string, number>;
    readonly groupQueue: string[];
    readonly maxMaps: {
      readonly item: Map<string, number>;
      readonly charge: Map<string, number>;
      readonly liq: Map<string, number>;
      readonly furn: Map<string, number>;
      readonly board: Map<string, number>;
      readonly rolls: Map<string, number>;
      readonly dmgItem: Map<string, Map<number, number>>;
      readonly dmgFurn: Map<string, Map<number, number>>;
    };
  }): void {
    const { variant: v, cone, count, optStock, groupQueue, maxMaps } = params;
    this.relaxVariantItemsAndLiquids({
      variant: v,
      cone,
      item: maxMaps.item,
      charge: maxMaps.charge,
      liq: maxMaps.liq,
    });
    for (const f of [...v.removableFurniture, ...v.fixedFurniture]) {
      if (cone.furniture.has(f.furniture)) {
        maxMaps.furn.set(f.furniture, Math.max(maxMaps.furn.get(f.furniture) ?? 0, f.count));
      }
    }
    for (const b of v.boardings) {
      if (cone.boardings.has(b.boarding)) {
        maxMaps.board.set(b.boarding, Math.max(maxMaps.board.get(b.boarding) ?? 0, b.count));
      }
    }
    for (const r of v.lootRolls) {
      if (cone.lootBudgets.has(r.budgetId)) {
        maxMaps.rolls.set(r.budgetId, Math.max(maxMaps.rolls.get(r.budgetId) ?? 0, r.rolls));
      }
    }
    this.relaxVariantDamageAndChildren({
      variant: v,
      cone,
      count,
      optStock,
      groupQueue,
      dmgItem: maxMaps.dmgItem,
      dmgFurn: maxMaps.dmgFurn,
    });
  }

  private applyChoiceMaxDamageToPool(params: {
    readonly count: number;
    readonly dmgItem: ReadonlyMap<string, ReadonlyMap<number, number>>;
    readonly dmgFurn: ReadonlyMap<string, ReadonlyMap<number, number>>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
    readonly optDamagedFurn: Map<string, DamagedFurnitureSlot[]>;
  }): void {
    const { count, dmgItem, dmgFurn, optDamagedItems, optDamagedFurn } = params;
    for (const [item, condMap] of dmgItem) {
      for (const [cond, cnt] of condMap) {
        addDamagedItemSlot(optDamagedItems, item, cnt * count, cond);
      }
    }
    for (const [fId, wearMap] of dmgFurn) {
      const def = this.index.registry.furniture.get(fId);
      if (def && def.breach.durability > 0) {
        for (const [wear, cnt] of wearMap) {
          addDamagedFurnitureSlot({
            map: optDamagedFurn,
            furnitureId: fId,
            count: cnt * count,
            damage: wear * def.breach.durability,
            durability: def.breach.durability,
          });
        }
      }
    }
  }

  private applyChoiceMaxMapsToPool(params: {
    readonly count: number;
    readonly maxMaps: {
      readonly item: ReadonlyMap<string, number>;
      readonly charge: ReadonlyMap<string, number>;
      readonly liq: ReadonlyMap<string, number>;
      readonly furn: ReadonlyMap<string, number>;
      readonly board: ReadonlyMap<string, number>;
      readonly rolls: ReadonlyMap<string, number>;
      readonly dmgItem: ReadonlyMap<string, ReadonlyMap<number, number>>;
      readonly dmgFurn: ReadonlyMap<string, ReadonlyMap<number, number>>;
    };
    readonly optStock: Map<string, number>;
    readonly optLiquids: Map<string, number>;
    readonly optCharge: Map<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
    readonly optDamagedFurn: Map<string, DamagedFurnitureSlot[]>;
  }): void {
    const { count, maxMaps, optStock, optLiquids, optCharge, optDamagedItems, optDamagedFurn } = params;
    for (const [k, v] of maxMaps.item) {
      addStock(optStock, k, v * count);
    }
    for (const [k, v] of maxMaps.charge) {
      addStock(optCharge, k, v * count, MAX_LIQUID_STOCK);
    }
    for (const [k, v] of maxMaps.liq) {
      addStock(optLiquids, k, v * count, MAX_LIQUID_STOCK);
    }
    for (const [k, v] of maxMaps.furn) {
      addStock(optStock, `${FURN_REM_PREFIX}${k}`, v * count);
    }
    for (const [k, v] of maxMaps.board) {
      addStock(optStock, `${BOARDING_PREFIX}${k}`, v * count);
    }
    for (const [k, v] of maxMaps.rolls) {
      addStock(optStock, `${LOOT_PREFIX}${k}`, v * count);
    }
    this.applyChoiceMaxDamageToPool({
      count,
      dmgItem: maxMaps.dmgItem,
      dmgFurn: maxMaps.dmgFurn,
      optDamagedItems,
      optDamagedFurn,
    });
  }

  private relaxAllChoiceGroups(params: {
    readonly cone: RelevanceCone;
    readonly prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>;
    readonly optStock: Map<string, number>;
    readonly optLiquids: Map<string, number>;
    readonly optCharge: Map<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
    readonly optDamagedFurn: Map<string, DamagedFurnitureSlot[]>;
  }): void {
    const { cone, prunedGroups, optStock, optLiquids, optCharge, optDamagedItems, optDamagedFurn } = params;
    const expandedGroups = new Set<string>();
    const groupQueue: string[] = [];
    for (const gId of cone.choiceGroups) {
      if ((optStock.get(`${CHOICE_PREFIX}${gId}`) ?? 0) >= 1) {
        groupQueue.push(gId);
      }
    }
    while (groupQueue.length > 0) {
      const gId = groupQueue.pop()!;
      const count = optStock.get(`${CHOICE_PREFIX}${gId}`) ?? 0;
      if (expandedGroups.has(gId) || count < 1) {
        continue;
      }
      expandedGroups.add(gId);
      const maxMaps = {
        item: new Map<string, number>(),
        charge: new Map<string, number>(),
        liq: new Map<string, number>(),
        furn: new Map<string, number>(),
        board: new Map<string, number>(),
        rolls: new Map<string, number>(),
        dmgItem: new Map<string, Map<number, number>>(),
        dmgFurn: new Map<string, Map<number, number>>(),
      };
      for (const variant of prunedGroups.get(gId) ?? []) {
        this.relaxChoiceVariantIntoMaps({ variant, cone, count, optStock, groupQueue, maxMaps });
      }
      this.applyChoiceMaxMapsToPool({
        count,
        maxMaps,
        optStock,
        optLiquids,
        optCharge,
        optDamagedItems,
        optDamagedFurn,
      });
    }
  }

  private propagateSubRollsForBudget(params: {
    readonly cone: RelevanceCone;
    readonly options: readonly LootRollOption[];
    readonly rolls: number;
    readonly forceInfinite: boolean;
    readonly budgetRolls: Map<string, number>;
  }): boolean {
    const { cone, options, rolls, forceInfinite, budgetRolls } = params;
    let grew = false;
    for (const opt of options) {
      for (const sub of opt.subRolls) {
        if (!cone.lootBudgets.has(sub.budgetId)) {
          continue;
        }
        const next =
          rolls === Number.POSITIVE_INFINITY || forceInfinite
            ? Number.POSITIVE_INFINITY
            : Math.min(MAX_FINITE_STOCK, (budgetRolls.get(sub.budgetId) ?? 0) + rolls * sub.count);
        if (next > (budgetRolls.get(sub.budgetId) ?? 0)) {
          budgetRolls.set(sub.budgetId, next);
          grew = true;
        }
      }
    }
    return grew;
  }

  private propagateOptimisticBudgetRolls(
    cone: RelevanceCone,
    prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>,
    optStock: ReadonlyMap<string, number>,
  ): Map<string, number> {
    const budgetRolls = new Map<string, number>();
    for (const bId of cone.lootBudgets) {
      const r = optStock.get(`${LOOT_PREFIX}${bId}`) ?? 0;
      if (r > 0) {
        budgetRolls.set(bId, r);
      }
    }
    const maxBudgetRounds = cone.lootBudgets.size + 2;
    for (let round = 0; round < maxBudgetRounds; round += 1) {
      let grew = false;
      for (const [bId, rolls] of [...budgetRolls.entries()]) {
        if (rolls > 0) {
          grew =
            this.propagateSubRollsForBudget({
              cone,
              options: prunedBudgets.get(bId) ?? [],
              rolls,
              forceInfinite: round >= cone.lootBudgets.size,
              budgetRolls,
            }) || grew;
        }
      }
      if (!grew) {
        break;
      }
    }
    return budgetRolls;
  }

  private collectBudgetOptionMaxMaps(
    cone: RelevanceCone,
    options: readonly LootRollOption[],
  ): {
    readonly maxItem: Map<string, number>;
    readonly maxCharge: Map<string, number>;
    readonly maxLiq: Map<string, number>;
    readonly maxDmg: Map<string, Map<number, number>>;
  } {
    const maxItem = new Map<string, number>();
    const maxCharge = new Map<string, number>();
    const maxLiq = new Map<string, number>();
    const maxDmg = new Map<string, Map<number, number>>();
    for (const opt of options) {
      this.relaxLootOptionIntoMaxMaps({ opt, cone, maxItem, maxCharge, maxLiq, maxDmg });
    }
    return { maxItem, maxCharge, maxLiq, maxDmg };
  }

  private relaxLootOptionIntoMaxMaps(params: {
    readonly opt: LootRollOption;
    readonly cone: RelevanceCone;
    readonly maxItem: Map<string, number>;
    readonly maxCharge: Map<string, number>;
    readonly maxLiq: Map<string, number>;
    readonly maxDmg: Map<string, Map<number, number>>;
  }): void {
    const { opt, cone, maxItem, maxCharge, maxLiq, maxDmg } = params;
    this.relaxItemEntriesIntoMaxMaps({ entries: opt.items, cone, maxItem, maxCharge });
    for (const l of opt.liquids) {
      if (cone.liquids.has(l.liquid)) {
        maxLiq.set(l.liquid, Math.max(maxLiq.get(l.liquid) ?? 0, l.volumeMicrolitres));
      }
    }
    for (const d of opt.damagedItems) {
      if (cone.damagedItems.has(d.item)) {
        this.noteNestedMax(maxDmg, d.item, d.condition, d.count);
      }
    }
  }

  private applySingleBudgetMaxMaps(params: {
    readonly rolls: number;
    readonly maps: ReturnType<SkillProgressionEngine['collectBudgetOptionMaxMaps']>;
    readonly optStock: Map<string, number>;
    readonly optLiquids: Map<string, number>;
    readonly optCharge: Map<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
  }): void {
    const { rolls, maps, optStock, optLiquids, optCharge, optDamagedItems } = params;
    for (const [k, v] of maps.maxItem) {
      addStock(optStock, k, scaleRollAmount(v, rolls));
    }
    for (const [k, v] of maps.maxCharge) {
      addStock(optCharge, k, scaleRollAmount(v, rolls), MAX_LIQUID_STOCK);
    }
    for (const [k, v] of maps.maxLiq) {
      addStock(optLiquids, k, scaleRollAmount(v, rolls), MAX_LIQUID_STOCK);
    }
    for (const [item, condMap] of maps.maxDmg) {
      for (const [cond, cnt] of condMap) {
        addDamagedItemSlot(optDamagedItems, item, scaleRollAmount(cnt, rolls), cond);
      }
    }
  }

  private relaxOptimisticChargers(
    cone: RelevanceCone,
    optMachine: ReadonlyMap<string, number>,
    optCharge: Map<string, number>,
  ): void {
    const { registry } = this.index;
    for (const cId of cone.consumables) {
      if (!registry.items.get(cId)?.consumable?.rechargeable) {
        continue;
      }
      for (const ch of this.index.chargersAcceptingCell.get(cId) ?? []) {
        const cover = optMachine.get(ch) ?? 0;
        if (cover > EPSILON) {
          const added =
            cover === Number.POSITIVE_INFINITY
              ? Number.POSITIVE_INFINITY
              : chargerAddedChargeUnits(registry, ch, cId, cover);
          addStock(optCharge, cId, added, MAX_LIQUID_STOCK);
        }
      }
    }
  }

  private relaxAllLootBudgets(params: {
    readonly cone: RelevanceCone;
    readonly startPool: MutableFinitePool;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly optStock: Map<string, number>;
    readonly optLiquids: Map<string, number>;
    readonly optCharge: Map<string, number>;
    readonly optMachine: ReadonlyMap<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
  }): void {
    const { cone, startPool, prunedBudgets, optStock, optLiquids, optCharge, optMachine, optDamagedItems } = params;
    const budgetRolls = this.propagateOptimisticBudgetRolls(cone, prunedBudgets, optStock);
    for (const [bId, rolls] of budgetRolls) {
      if (rolls <= 0) {
        continue;
      }
      const maps = this.collectBudgetOptionMaxMaps(cone, prunedBudgets.get(bId) ?? []);
      this.applySingleBudgetMaxMaps({ rolls, maps, optStock, optLiquids, optCharge, optDamagedItems });
    }
    for (const emb of startPool.embeddedLiquids) {
      if (!emb.consumed && cone.liquids.has(emb.liquid)) {
        addStock(optLiquids, emb.liquid, emb.volumeMicrolitres, MAX_LIQUID_STOCK);
      }
    }
    this.relaxOptimisticChargers(cone, optMachine, optCharge);
  }

  private optimisticWorkItemYield(
    work: NonNullable<NonNullable<ReturnType<Registry['furniture']['get']>>['takeApart']>['yield'],
    itemId: string,
  ): number {
    if (!work) {
      return 0;
    }
    const toolLvls: Record<string, number> = {};
    for (const row of work.yields) {
      if (row.toolModifier) {
        toolLvls[row.toolModifier.quality] = MAX_TOOL_QUALITY_LEVEL;
      }
    }
    let best = 0;
    for (const o of pieceDisassemblyOutputs(work, SKILL_LEVEL_MAX, toolLvls)) {
      if (o.item === itemId) {
        best = Math.max(best, o.count);
      }
    }
    return best;
  }

  private optimisticFurnItemYield(def: NonNullable<ReturnType<Registry['furniture']['get']>>, itemId: string): number {
    let per = this.optimisticWorkItemYield(def.takeApart?.yield, itemId);
    if (!isNonBodyDoor(def) && def.ruin) {
      for (const d of def.ruin.debris) {
        if (d.item === itemId) {
          per = Math.max(per, d.count);
        }
      }
    }
    if (def.window?.shards.item === itemId) {
      per = Math.max(per, def.window.shards.count);
    }
    return per;
  }

  private optimisticFurnRepairRuns(slots: readonly DamagedFurnitureSlot[], ceiling: number, minGain: number): number {
    if (slots.length === 0) {
      return 0;
    }
    const floor = damageAtCondition(ceiling, slots[0]!.durability);
    let cap = 0;
    for (const s of slots) {
      if (s.count > 0 && s.damage > floor + EPSILON) {
        cap += s.count * Math.ceil((s.damage - floor - EPSILON) / minGain);
      }
    }
    return cap;
  }

  private optimisticItemRepairRuns(slots: readonly DamagedItemSlot[], ceiling: number, minGain: number): number {
    let cap = 0;
    for (const s of slots) {
      if (s.count > 0 && s.condition < ceiling - EPSILON) {
        cap += s.count * Math.ceil((ceiling - s.condition - EPSILON) / minGain);
      }
    }
    return cap;
  }

  private optimisticRepairCap(params: {
    readonly recipe: RecipeDef;
    readonly state: SkillClosureView;
    readonly replenishingItems: ReadonlySet<string>;
    readonly optDamagedItems: ReadonlyMap<string, readonly DamagedItemSlot[]>;
    readonly optDamagedFurn: ReadonlyMap<string, readonly DamagedFurnitureSlot[]>;
  }): number {
    const { recipe, state, replenishingItems, optDamagedItems, optDamagedFurn } = params;
    const { index, world } = this;
    if (!isRepairRecipe(recipe) || hasRecurringRepairWear({ index, world, state, replenishingItems, recipe })) {
      return Number.POSITIVE_INFINITY;
    }
    const { repair } = recipe;
    const minGain = repair ? repair.amount + repair.perSkill * skillEffectLevel(SKILL_LEVEL_MIN) : 0;
    if (!repair || minGain <= EPSILON) {
      return 0;
    }
    const ceiling = safeRepairCeiling(index.registry, recipe);
    if (repair.entity !== undefined) {
      return this.optimisticFurnRepairRuns(optDamagedFurn.get(repair.entity) ?? [], ceiling, minGain);
    }
    if (repair.block === undefined && 'item' in recipe.result) {
      return this.optimisticItemRepairRuns(optDamagedItems.get(recipe.result.item) ?? [], ceiling, minGain);
    }
    return 0;
  }

  private createOptimisticEvaluator(params: {
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly optStock: ReadonlyMap<string, number>;
    readonly optLiquids: ReadonlyMap<string, number>;
    readonly optMachine: ReadonlyMap<string, number>;
    readonly optDamagedItems: ReadonlyMap<string, readonly DamagedItemSlot[]>;
    readonly optDamagedFurn: ReadonlyMap<string, readonly DamagedFurnitureSlot[]>;
  }): {
    readonly optItemCount: (id: string) => number;
    readonly optRecipeRuns: (recipe: RecipeDef) => number;
  } {
    const { cone, state, replenishing, optStock, optLiquids, optMachine, optDamagedItems, optDamagedFurn } = params;
    const { index, world } = this;
    const { registry } = index;
    const maxSkills = new Map<string, number>();
    for (const def of registry.skills.values()) {
      if (def.capability) {
        maxSkills.set(def.capability, SKILL_LEVEL_MAX);
      }
    }
    const {
      recipesByOutputItem: recipesByItem,
      recipesByOutputEntity: recipesByFurn,
      recipesByOutputLiquid: recipesByLiq,
    } = indexRecipeOutputMaps(index, [...cone.recipes]);

    const itemMemo = new Map<string, number>();
    const liqMemo = new Map<string, number>();
    const furnMemo = new Map<string, number>();
    const visiting = new Set<string>();
    const addCapped = (a: number, b: number, cap = MAX_FINITE_STOCK) =>
      a === Number.POSITIVE_INFINITY || b === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(cap, a + b);

    const optFurnCount = (fId: string): number => {
      const cached = furnMemo.get(fId);
      if (cached !== undefined) {
        return cached;
      }
      const vKey = `f:${fId}`;
      if (visiting.has(vKey)) {
        return Number.POSITIVE_INFINITY;
      }
      visiting.add(vKey);
      let total =
        (optStock.get(`${FURN_REM_PREFIX}${fId}`) ?? 0) +
        (optStock.get(`${FURN_FIXED_PREFIX}${fId}`) ?? 0) +
        (optStock.get(`${FURN_ESS_PREFIX}${fId}`) ?? 0);
      for (const r of recipesByFurn.get(fId) ?? []) {
        total = addCapped(total, optRecipeRuns(r));
      }
      visiting.delete(vKey);
      furnMemo.set(fId, total);
      return total;
    };

    const recipeVesselLiquidVol = (r: RecipeDef, liq: string): number => {
      if (!('item' in r.result)) {
        return 0;
      }
      const vDef = registry.items.get(r.result.item)?.vessel;
      if (!(vDef?.initialContents.kind === 'filled' && vDef.initialContents.liquid === liq)) {
        return 0;
      }
      return scaleRollAmount(r.result.count * vDef.initialContents.volumeMicrolitres, optRecipeRuns(r));
    };

    const optLiqVol = (liq: string): number => {
      if (replenishing.liquids.has(liq)) {
        return Number.POSITIVE_INFINITY;
      }
      const cached = liqMemo.get(liq);
      if (cached !== undefined) {
        return cached;
      }
      const vKey = `l:${liq}`;
      if (visiting.has(vKey)) {
        return Number.POSITIVE_INFINITY;
      }
      visiting.add(vKey);
      let total = optLiquids.get(liq) ?? 0;
      for (const r of recipesByLiq.get(liq) ?? []) {
        total = addCapped(total, recipeVesselLiquidVol(r, liq), MAX_LIQUID_STOCK);
      }
      visiting.delete(vKey);
      liqMemo.set(liq, total);
      return total;
    };

    const optSingleFurnDerived = (fId: string, id: string): number => {
      const fCnt = world.destructibleFurniture.has(fId) ? optFurnCount(fId) : 0;
      const def = fCnt > 0 ? registry.furniture.get(fId) : undefined;
      if (!def) {
        return 0;
      }
      let per = this.optimisticFurnItemYield(def, id);
      for (const slot of index.partBlueprintByFurniture.get(fId)?.slots ?? []) {
        if (slot.initial?.item === id || slot.failed?.item === id) {
          per += 1;
        }
      }
      return per > 0 ? scaleRollAmount(per, fCnt) : 0;
    };

    const optFurnDerivedItemCount = (id: string): number => {
      let total = 0;
      for (const fId of cone.furniture) {
        total = addCapped(total, optSingleFurnDerived(fId, id));
      }
      return total;
    };

    const optVehicleDerivedItemCount = (id: string): number => {
      const keys = this.vehiclePartKeysByItem.get(id);
      if (!keys) {
        return 0;
      }
      let total = 0;
      for (const key of keys) {
        total = addCapped(total, optStock.get(key) ?? 0);
      }
      return total;
    };

    const optBoardingAndVehicleItemCount = (id: string): number => {
      let total = optVehicleDerivedItemCount(id);
      for (const bId of cone.boardings) {
        const bCnt = optStock.get(`${BOARDING_PREFIX}${bId}`) ?? 0;
        const per = bCnt > 0 ? this.optimisticWorkItemYield(registry.boardings.get(bId)?.takeApart, id) : 0;
        if (per > 0) {
          total = addCapped(total, bCnt * per);
        }
      }
      return total;
    };

    const optIndirectItemCount = (id: string): number => {
      let total = addCapped(optFurnDerivedItemCount(id), optBoardingAndVehicleItemCount(id));
      for (const der of index.itemDeriversByOutput.get(id) ?? []) {
        if (der.source !== id && cone.items.has(der.source)) {
          total = addCapped(total, scaleRollAmount(der.count, optItemCount(der.source)));
        }
      }
      for (const r of recipesByItem.get(id) ?? []) {
        if ('item' in r.result) {
          total = addCapped(total, scaleRollAmount(r.result.count, optRecipeRuns(r)));
        }
      }
      return total;
    };

    const optItemCount = (id: string): number => {
      if (replenishing.items.has(id)) {
        return Number.POSITIVE_INFINITY;
      }
      const cached = itemMemo.get(id);
      if (cached !== undefined) {
        return cached;
      }
      const vKey = `i:${id}`;
      if (visiting.has(vKey)) {
        return Number.POSITIVE_INFINITY;
      }
      visiting.add(vKey);
      const total = addCapped(optStock.get(id) ?? 0, optIndirectItemCount(id));
      visiting.delete(vKey);
      itemMemo.set(id, total);
      return total;
    };

    const bestWorkstationOptimisticState = (station: string) => {
      let bestBonus = 0;
      let hasUnpowered = false;
      let bestCover = 0;
      for (const fId of index.furnitureByWorkstation.get(station) ?? []) {
        const def = registry.furniture.get(fId);
        if (!def?.workstation || optFurnCount(fId) < 1) {
          continue;
        }
        bestBonus = Math.max(bestBonus, def.workstation.workFactorBonus);
        if (isMachine(def)) {
          bestCover = Math.max(bestCover, optMachine.get(fId) ?? 0);
        } else {
          hasUnpowered = true;
        }
      }
      return { bestBonus, hasUnpowered, bestCover };
    };

    const optStationRuns = (recipe: RecipeDef): number => {
      if (typeof recipe.workstation !== 'string') {
        return Number.POSITIVE_INFINITY;
      }
      const { bestBonus, hasUnpowered, bestCover } = bestWorkstationOptimisticState(recipe.workstation);
      if (hasUnpowered || bestCover === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
      const minDur = recipeWorkDurationSeconds(registry, recipe, maxSkills, bestBonus);
      return minDur > EPSILON ? Math.floor((bestCover + EPSILON) / minDur) : 0;
    };

    const optRecipeRuns = (recipe: RecipeDef): number => {
      let maxRuns = Number.POSITIVE_INFINITY;
      for (const group of recipe.components) {
        if (group.some((a) => ('item' in a ? replenishing.items.has(a.item) : replenishing.liquids.has(a.liquid)))) {
          continue;
        }
        let gRuns = 0;
        for (const alt of group) {
          const r =
            'item' in alt
              ? (() => {
                  const c = optItemCount(alt.item);
                  return c === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.floor(c / alt.count);
                })()
              : (() => {
                  const v = optLiqVol(alt.liquid);
                  return v === Number.POSITIVE_INFINITY
                    ? Number.POSITIVE_INFINITY
                    : Math.floor(v / alt.volumeMicrolitres);
                })();
          gRuns = addCapped(gRuns, r);
        }
        maxRuns = Math.min(maxRuns, gRuns);
        if (maxRuns <= 0) {
          return 0;
        }
      }
      maxRuns = Math.min(maxRuns, optStationRuns(recipe));
      maxRuns = Math.min(
        maxRuns,
        this.optimisticRepairCap({
          recipe,
          state,
          replenishingItems: replenishing.items,
          optDamagedItems,
          optDamagedFurn,
        }),
      );
      return Math.max(0, maxRuns);
    };

    return { optItemCount, optRecipeRuns };
  }

  private optimisticRecipeRolePractice(params: {
    readonly cone: RelevanceCone;
    readonly role: string;
    readonly curLvl: number;
    readonly need: number;
    readonly optRecipeRuns: (recipe: RecipeDef) => number;
  }): number {
    const { cone, role, curLvl, need, optRecipeRuns } = params;
    let optPractice = 0;
    for (const recipe of cone.trainingRecipes) {
      for (const a of recipeAwardsFor(this.index.registry, recipe)) {
        if (a.role === role && a.amount > 0 && curLvl < Math.min(SKILL_LEVEL_MAX, a.tier)) {
          const added = scaleRollAmount(this.effectivePracticeGain(a.amount), optRecipeRuns(recipe));
          optPractice = added === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : optPractice + added;
        }
      }
      if (optPractice >= need - EPSILON) {
        return optPractice;
      }
    }
    return optPractice;
  }

  private optimisticRolePractice(params: {
    readonly cone: RelevanceCone;
    readonly role: string;
    readonly curLvl: number;
    readonly need: number;
    readonly optItemCount: (id: string) => number;
    readonly optRecipeRuns: (recipe: RecipeDef) => number;
  }): number {
    const { cone, role, curLvl, need, optItemCount } = params;
    let optPractice = this.optimisticRecipeRolePractice(params);
    if (optPractice >= need - EPSILON) {
      return optPractice;
    }
    for (const [cal, { awards }] of cone.shotCalibres) {
      const perShot = awards
        .filter((a) => a.role === role && a.amount > 0 && curLvl < Math.min(SKILL_LEVEL_MAX, a.tier))
        .reduce((s, a) => s + this.effectivePracticeGain(a.amount), 0);
      if (!(perShot > 0 && (this.index.firearmsByCalibre.get(cal) ?? []).some((g) => optItemCount(g) >= 1))) {
        continue;
      }
      for (const ammo of this.index.ammoByCalibre.get(cal) ?? []) {
        const added = scaleRollAmount(perShot, optItemCount(ammo));
        optPractice = added === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : optPractice + added;
      }
      if (optPractice >= need - EPSILON) {
        return optPractice;
      }
    }
    return optPractice;
  }

  /**
   * Sound optimistic upper-bound feasibility filter: relaxes all mutual exclusion (choice variants, loot
   * options, shared resource consumption) and returns Infinity on any production cycle. If even that relaxed
   * upper bound cannot supply enough practice for `role` to reach `curLevel + 1`, `role` is mathematically
   * impossible and its goal is clamped to `curLevel` without marking it `unproven`.
   */
  private pruneImpossibleRolesInCone(params: {
    readonly cone: RelevanceCone;
    readonly startPool: MutableFinitePool;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>;
    readonly initialProg: ProgSnapshot;
  }): void {
    const { cone, startPool, state, replenishing, prunedBudgets, prunedGroups, initialProg } = params;
    const optStock = new Map(startPool.stock);
    const optLiquids = new Map(startPool.liquids);
    const optCharge = new Map(startPool.consumableCharge);
    const optMachine = new Map(startPool.machineCoverGameSeconds);
    const optDamagedItems = new Map<string, DamagedItemSlot[]>(
      [...startPool.damagedItems].map(([k, l]) => [k, l.map((s) => ({ ...s }))]),
    );
    const optDamagedFurn = new Map<string, DamagedFurnitureSlot[]>(
      [...startPool.damagedFurniture].map(([k, l]) => [k, l.map((s) => ({ ...s }))]),
    );

    this.relaxAllChoiceGroups({ cone, prunedGroups, optStock, optLiquids, optCharge, optDamagedItems, optDamagedFurn });
    this.relaxAllLootBudgets({
      cone,
      startPool,
      prunedBudgets,
      optStock,
      optLiquids,
      optCharge,
      optMachine,
      optDamagedItems,
    });
    const { optItemCount, optRecipeRuns } = this.createOptimisticEvaluator({
      cone,
      state,
      replenishing,
      optStock,
      optLiquids,
      optMachine,
      optDamagedItems,
      optDamagedFurn,
    });

    for (const role of cone.roles) {
      const curLvl = initialProg.levels.get(role) ?? 0;
      const goalLvl = cone.goalLevels.get(role) ?? curLvl;
      const skillId = claimed(this.index.registry.skills, role)?.id;
      const hasWaiting = skillId !== undefined && (initialProg.charState?.waitingPractice[skillId]?.length ?? 0) > 0;
      if (curLvl >= goalLvl || hasWaiting) {
        continue;
      }
      const need = this.thresholdAt(curLvl) - (initialProg.practice.get(role) ?? 0);
      if (this.optimisticRolePractice({ cone, role, curLvl, need, optItemCount, optRecipeRuns }) < need - EPSILON) {
        cone.goalLevels.set(role, curLvl);
      }
    }
  }

  private buildConeSupplyGraph(params: {
    readonly cone: RelevanceCone;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>;
  }) {
    type SupplyStep =
      | { readonly kind: 'budget'; readonly budgetId: string; readonly opt: LootRollOption; readonly perRoll: number }
      | { readonly kind: 'choice'; readonly groupId: string; readonly variant: PlacementVariantDelta }
      | { readonly kind: 'furn'; readonly furnId: string }
      | { readonly kind: 'boarding'; readonly boardingId: string }
      | { readonly kind: 'vehicle'; readonly vIdx: number; readonly fitId: string }
      | { readonly kind: 'item'; readonly itemId: string }
      | { readonly kind: 'recipe'; readonly recipe: RecipeDef }
      | { readonly kind: 'charger'; readonly chargerId: string; readonly cellId: string };

    const { cone, prunedBudgets, prunedGroups } = params;
    const suppliers = new Map<string, SupplyStep[]>();
    const addSup = (targetKey: string, step: SupplyStep) => {
      pushListEntry(suppliers, targetKey, step);
    };

    this.addBudgetAndChoiceSuppliers(cone, prunedBudgets, prunedGroups, addSup);
    this.addWorldAndItemSuppliers(cone, addSup);
    this.addRecipeAndChargerSuppliers(cone, addSup);
    return suppliers;
  }

  private addBudgetItemSuppliers(params: {
    readonly cone: RelevanceCone;
    readonly budgetId: string;
    readonly opt: LootRollOption;
    readonly addSup: (
      targetKey: string,
      step: {
        readonly kind: 'budget';
        readonly budgetId: string;
        readonly opt: LootRollOption;
        readonly perRoll: number;
      },
    ) => void;
  }): void {
    const { cone, budgetId, opt, addSup } = params;
    for (const e of opt.items) {
      if (cone.items.has(e.item)) {
        addSup(`item:${e.item}`, { kind: 'budget', budgetId, opt, perRoll: e.count });
      }
      if (cone.consumables.has(e.item) && (e.chargeShare ?? 1) > 0) {
        addSup(`charge:${e.item}`, { kind: 'budget', budgetId, opt, perRoll: e.count });
      }
    }
  }

  private addSingleBudgetOptionSuppliers(params: {
    readonly cone: RelevanceCone;
    readonly budgetId: string;
    readonly opt: LootRollOption;
    readonly addSup: (
      targetKey: string,
      step: {
        readonly kind: 'budget';
        readonly budgetId: string;
        readonly opt: LootRollOption;
        readonly perRoll: number;
      },
    ) => void;
  }): void {
    const { cone, budgetId, opt, addSup } = params;
    this.addBudgetItemSuppliers(params);
    for (const l of opt.liquids) {
      if (cone.liquids.has(l.liquid)) {
        addSup(`liq:${l.liquid}`, { kind: 'budget', budgetId, opt, perRoll: l.volumeMicrolitres });
      }
    }
    for (const d of opt.damagedItems) {
      if (cone.damagedItems.has(d.item)) {
        addSup(`dmgItem:${d.item}`, { kind: 'budget', budgetId, opt, perRoll: d.count });
      }
    }
    for (const s of opt.subRolls) {
      if (cone.lootBudgets.has(s.budgetId)) {
        addSup(`budget:${s.budgetId}`, { kind: 'budget', budgetId, opt, perRoll: s.count });
      }
    }
  }

  private addBudgetAndChoiceSuppliers(
    cone: RelevanceCone,
    prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>,
    prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>,
    addSup: (
      targetKey: string,
      step:
        | { readonly kind: 'budget'; readonly budgetId: string; readonly opt: LootRollOption; readonly perRoll: number }
        | { readonly kind: 'choice'; readonly groupId: string; readonly variant: PlacementVariantDelta },
    ) => void,
  ): void {
    for (const [budgetId, opts] of prunedBudgets) {
      for (const opt of opts) {
        this.addSingleBudgetOptionSuppliers({ cone, budgetId, opt, addSup });
      }
    }
    for (const [gId, variants] of prunedGroups) {
      for (const v of variants) {
        this.addSingleChoiceVariantSuppliers(cone, gId, v, addSup);
      }
    }
  }

  private addChoiceVariantItemAndLiquidSuppliers(
    cone: RelevanceCone,
    v: PlacementVariantDelta,
    step: { readonly kind: 'choice'; readonly groupId: string; readonly variant: PlacementVariantDelta },
    addSup: (
      targetKey: string,
      step: { readonly kind: 'choice'; readonly groupId: string; readonly variant: PlacementVariantDelta },
    ) => void,
  ): void {
    for (const e of v.items) {
      if (cone.items.has(e.item)) {
        addSup(`item:${e.item}`, step);
      }
      if (cone.consumables.has(e.item) && (e.chargeShare ?? 1) > 0) {
        addSup(`charge:${e.item}`, step);
      }
    }
    for (const l of v.liquids) {
      if (cone.liquids.has(l.liquid)) {
        addSup(`liq:${l.liquid}`, step);
      }
    }
    for (const emb of v.embeddedLiquids) {
      if (cone.liquids.has(emb.entry.liquid)) {
        addSup(`liq:${emb.entry.liquid}`, step);
      }
    }
  }

  private addChoiceVariantDamageAndRollSuppliers(
    cone: RelevanceCone,
    v: PlacementVariantDelta,
    step: { readonly kind: 'choice'; readonly groupId: string; readonly variant: PlacementVariantDelta },
    addSup: (
      targetKey: string,
      step: { readonly kind: 'choice'; readonly groupId: string; readonly variant: PlacementVariantDelta },
    ) => void,
  ): void {
    for (const d of v.damagedItems) {
      if (cone.damagedItems.has(d.item)) {
        addSup(`dmgItem:${d.item}`, step);
      }
    }
    for (const d of v.damagedFurniture) {
      if (cone.damagedFurniture.has(d.furniture)) {
        addSup(`dmgFurn:${d.furniture}`, step);
      }
    }
    for (const r of v.lootRolls) {
      if (cone.lootBudgets.has(r.budgetId)) {
        addSup(`budget:${r.budgetId}`, step);
      }
    }
    for (const c of v.childGroups) {
      if (cone.choiceGroups.has(c)) {
        addSup(`choice:${c}`, step);
      }
    }
  }

  private addSingleChoiceVariantSuppliers(
    cone: RelevanceCone,
    groupId: string,
    v: PlacementVariantDelta,
    addSup: (
      targetKey: string,
      step: { readonly kind: 'choice'; readonly groupId: string; readonly variant: PlacementVariantDelta },
    ) => void,
  ): void {
    const step = { kind: 'choice' as const, groupId, variant: v };
    this.addChoiceVariantItemAndLiquidSuppliers(cone, v, step, addSup);
    for (const f of [...v.removableFurniture, ...v.fixedFurniture]) {
      if (cone.furniture.has(f.furniture)) {
        addSup(`furn:${f.furniture}`, step);
      }
    }
    for (const b of v.boardings) {
      if (cone.boardings.has(b.boarding)) {
        addSup(`boarding:${b.boarding}`, step);
      }
    }
    this.addChoiceVariantDamageAndRollSuppliers(cone, v, step, addSup);
  }

  private addFurnitureHousingSuppliers(
    cone: RelevanceCone,
    fId: string,
    step: { readonly kind: 'furn'; readonly furnId: string },
    addSup: (targetKey: string, step: { readonly kind: 'furn'; readonly furnId: string }) => void,
  ): void {
    for (const s of this.index.partBlueprintByFurniture.get(fId)?.slots ?? []) {
      if (s.initial && cone.items.has(s.initial.item)) {
        addSup(`item:${s.initial.item}`, step);
      }
      if (s.failed && cone.items.has(s.failed.item)) {
        addSup(`item:${s.failed.item}`, step);
      }
    }
  }

  private addSingleFurnitureSuppliers(
    cone: RelevanceCone,
    fId: string,
    def: NonNullable<ReturnType<Registry['furniture']['get']>>,
    addSup: (targetKey: string, step: { readonly kind: 'furn'; readonly furnId: string }) => void,
  ): void {
    const step = { kind: 'furn' as const, furnId: fId };
    if (!isNonBodyDoor(def) && def.ruin) {
      for (const d of def.ruin.debris) {
        if (cone.items.has(d.item)) {
          addSup(`item:${d.item}`, step);
        }
      }
    }
    if (def.window && cone.items.has(def.window.shards.item)) {
      addSup(`item:${def.window.shards.item}`, step);
    }
    for (const y of def.takeApart?.yield?.yields ?? []) {
      if (cone.items.has(y.item)) {
        addSup(`item:${y.item}`, step);
      }
    }
    this.addFurnitureHousingSuppliers(cone, fId, step, addSup);
  }

  private addSingleItemSuppliers(
    cone: RelevanceCone,
    itemId: string,
    def: ItemDef,
    addSup: (targetKey: string, step: { readonly kind: 'item'; readonly itemId: string }) => void,
  ): void {
    const step = { kind: 'item' as const, itemId };
    const simpleTargets = [def.serving?.empty, def.unpack?.item];
    for (const outId of simpleTargets) {
      if (outId !== undefined && cone.items.has(outId)) {
        addSup(`item:${outId}`, step);
      }
    }
    for (const row of [...(def.salvage ?? []), ...(def.disassembly?.yields ?? [])]) {
      if (cone.items.has(row.item)) {
        addSup(`item:${row.item}`, step);
      }
    }
    for (const emb of this.world.embeddedCraftedLiquids.get(itemId) ?? []) {
      if (cone.liquids.has(emb.liquid)) {
        addSup(`liq:${emb.liquid}`, step);
      }
    }
  }

  private addBoardingAndVehicleSuppliers(
    cone: RelevanceCone,
    addSup: (
      targetKey: string,
      step:
        | { readonly kind: 'boarding'; readonly boardingId: string }
        | { readonly kind: 'vehicle'; readonly vIdx: number; readonly fitId: string },
    ) => void,
  ): void {
    const { registry } = this.index;
    for (const bId of cone.boardings) {
      const step = { kind: 'boarding' as const, boardingId: bId };
      for (const y of registry.boardings.get(bId)?.takeApart?.yields ?? []) {
        if (cone.items.has(y.item)) {
          addSup(`item:${y.item}`, step);
        }
      }
    }
    for (const [vIdx, veh] of this.world.vehicles.entries()) {
      for (const fit of vehicleFittingPlan(registry, veh.blueprint, veh.removed)) {
        if (fit.removable && cone.vehicleKeys.has(`${VEHICLE_PREFIX}${vIdx}:${fit.id}`) && cone.items.has(fit.part)) {
          addSup(`item:${fit.part}`, { kind: 'vehicle', vIdx, fitId: fit.id });
        }
      }
    }
  }

  private addWorldAndItemSuppliers(
    cone: RelevanceCone,
    addSup: (
      targetKey: string,
      step:
        | { readonly kind: 'furn'; readonly furnId: string }
        | { readonly kind: 'boarding'; readonly boardingId: string }
        | { readonly kind: 'vehicle'; readonly vIdx: number; readonly fitId: string }
        | { readonly kind: 'item'; readonly itemId: string },
    ) => void,
  ): void {
    const { registry } = this.index;
    for (const fId of cone.furniture) {
      const def = registry.furniture.get(fId);
      if (def) {
        this.addSingleFurnitureSuppliers(cone, fId, def, addSup);
      }
    }
    this.addBoardingAndVehicleSuppliers(cone, addSup);
    for (const itemId of cone.items) {
      const def = registry.items.get(itemId);
      if (def) {
        this.addSingleItemSuppliers(cone, itemId, def, addSup);
      }
    }
  }

  private addSingleRecipeSuppliers(
    cone: RelevanceCone,
    r: RecipeDef,
    addSup: (targetKey: string, step: { readonly kind: 'recipe'; readonly recipe: RecipeDef }) => void,
  ): void {
    const step = { kind: 'recipe' as const, recipe: r };
    if ('item' in r.result) {
      if (cone.items.has(r.result.item)) {
        addSup(`item:${r.result.item}`, step);
      }
      if (cone.consumables.has(r.result.item)) {
        addSup(`charge:${r.result.item}`, step);
      }
      const liq = this.index.initialLiquidByVessel.get(r.result.item);
      if (liq !== undefined && cone.liquids.has(liq)) {
        addSup(`liq:${liq}`, step);
      }
    } else if ('entity' in r.result && cone.furniture.has(r.result.entity)) {
      addSup(`furn:${r.result.entity}`, step);
    }
  }

  private addRecipeAndChargerSuppliers(
    cone: RelevanceCone,
    addSup: (
      targetKey: string,
      step:
        | { readonly kind: 'recipe'; readonly recipe: RecipeDef }
        | { readonly kind: 'charger'; readonly chargerId: string; readonly cellId: string },
    ) => void,
  ): void {
    for (const r of cone.recipes) {
      if (!isRepairRecipe(r)) {
        this.addSingleRecipeSuppliers(cone, r, addSup);
      }
    }
    for (const cId of cone.consumables) {
      if (!this.index.registry.items.get(cId)?.consumable?.rechargeable) {
        continue;
      }
      for (const ch of this.index.chargersAcceptingCell.get(cId) ?? []) {
        if (cone.machines.has(ch)) {
          addSup(`charge:${cId}`, { kind: 'charger', chargerId: ch, cellId: cId });
        }
      }
    }
  }

  private enqueueQualityItems(
    cone: RelevanceCone,
    qualities: Readonly<Record<string, number>> | undefined,
    enqueue: (k: string) => void,
  ): void {
    for (const [q, lvl] of Object.entries(qualities ?? {})) {
      for (const e of this.index.itemsByQuality.get(q) ?? []) {
        if (e.level >= lvl && cone.items.has(e.item)) {
          enqueue(`item:${e.item}`);
        }
      }
    }
  }

  private enqueueFurnSupplyPrereqs(furnId: string, cone: RelevanceCone, enqueue: (k: string) => void): void {
    enqueue(`furn:${furnId}`);
    this.enqueueQualityItems(cone, this.index.registry.furniture.get(furnId)?.takeApart?.yield?.qualities, enqueue);
    for (const slot of this.index.partBlueprintByFurniture.get(furnId)?.slots ?? []) {
      this.enqueueQualityItems(cone, slot.service.qualities, enqueue);
    }
  }

  private enqueueSupplyPrereqs(params: {
    readonly step: ReturnType<SkillProgressionEngine['buildConeSupplyGraph']> extends Map<string, (infer S)[]>
      ? S
      : never;
    readonly cone: RelevanceCone;
    readonly curPool: MutableFinitePool;
    readonly enqueue: (k: string) => void;
  }): void {
    const { step: s, cone, curPool, enqueue } = params;
    const { registry } = this.index;
    switch (s.kind) {
      case 'budget':
        enqueue(`budget:${s.budgetId}`);
        return;
      case 'choice':
        enqueue(`choice:${s.groupId}`);
        return;
      case 'furn':
        this.enqueueFurnSupplyPrereqs(s.furnId, cone, enqueue);
        return;
      case 'boarding':
        enqueue(`boarding:${s.boardingId}`);
        this.enqueueQualityItems(cone, registry.boardings.get(s.boardingId)?.takeApart?.qualities, enqueue);
        return;
      case 'item': {
        enqueue(`item:${s.itemId}`);
        const def = registry.items.get(s.itemId);
        this.enqueueQualityItems(cone, def?.disassembly?.qualities, enqueue);
        this.enqueueQualityItems(cone, def?.unpack?.qualities, enqueue);
        return;
      }
      case 'charger':
        if (poolFurnitureCount(curPool, s.chargerId) < 1) {
          enqueue(`furn:${s.chargerId}`);
        }
        if ((curPool.stock.get(s.cellId) ?? 0) < 1) {
          enqueue(`item:${s.cellId}`);
        }
        return;
      case 'recipe':
        this.enqueueRecipeSupplyPrereqs(s.recipe, cone, curPool, enqueue);
        return;
      default:
        return;
    }
  }

  private enqueueRecipeComponentPrereqs(
    recipe: RecipeDef,
    curPool: MutableFinitePool,
    enqueue: (k: string) => void,
  ): void {
    for (const group of recipe.components) {
      for (const alt of group) {
        if ('item' in alt && (curPool.stock.get(alt.item) ?? 0) < alt.count) {
          enqueue(`item:${alt.item}`);
        } else if ('liquid' in alt && (curPool.liquids.get(alt.liquid) ?? 0) < alt.volumeMicrolitres) {
          enqueue(`liq:${alt.liquid}`);
        }
      }
    }
  }

  private enqueueRecipeSupplyPrereqs(
    recipe: RecipeDef,
    cone: RelevanceCone,
    curPool: MutableFinitePool,
    enqueue: (k: string) => void,
  ): void {
    this.enqueueRecipeComponentPrereqs(recipe, curPool, enqueue);
    if (typeof recipe.workstation === 'string') {
      for (const fId of this.index.furnitureByWorkstation.get(recipe.workstation) ?? []) {
        if (cone.furniture.has(fId) && poolFurnitureCount(curPool, fId) < 1) {
          enqueue(`furn:${fId}`);
        }
      }
    }
    for (const [q, lvl] of Object.entries(recipe.qualities)) {
      if (!poolMeetsQualities(this.index, curPool, { [q]: lvl })) {
        this.enqueueQualityItems(cone, { [q]: lvl }, enqueue);
      }
    }
  }

  private tryImmediateChargerAction(params: {
    readonly chargerId: string;
    readonly cellId: string;
    readonly cur: SearchNode;
    readonly makeChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => SearchNode;
  }): SearchNode | undefined {
    const { chargerId, cellId, cur, makeChild } = params;
    const cover = cur.pool.machineCoverGameSeconds.get(chargerId) ?? 0;
    const cDef = this.index.registry.items.get(cellId);
    const cellCount = cur.pool.stock.get(cellId) ?? 0;
    if (!(cDef?.consumable && cover > EPSILON && poolFurnitureCount(cur.pool, chargerId) >= 1 && cellCount >= 1)) {
      return undefined;
    }
    const curCh = cur.pool.consumableCharge.get(cellId) ?? 0;
    const room = cDef.consumable.capacity * cellCount - curCh;
    const added = chargerAddedChargeUnits(this.index.registry, chargerId, cellId, cover);
    if (!(room > EPSILON && added > EPSILON)) {
      return undefined;
    }
    const nextPool = cloneFinitePool(cur.pool);
    const usedSec = added > room ? cover * (room / added) : cover;
    spendStock(nextPool.machineCoverGameSeconds, chargerId, usedSec);
    addStock(nextPool.consumableCharge, cellId, Math.min(room, added), MAX_LIQUID_STOCK);
    return makeChild({ nextProg: cur.prog, nextPool, awards: [], costDelta: 0.25 });
  }

  private tryImmediateSupplyAction(params: {
    readonly step: ReturnType<SkillProgressionEngine['buildConeSupplyGraph']> extends Map<string, (infer S)[]>
      ? S
      : never;
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly neededUnits: number;
    readonly makeChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => SearchNode;
  }): SearchNode | undefined {
    const { step: s, cur, cone, neededUnits, makeChild } = params;
    const onlyCone: PoolConeFilter = { cone, mode: 'onlyCone' };
    if (s.kind === 'budget') {
      const bKey = `${LOOT_PREFIX}${s.budgetId}`;
      const rolls = cur.pool.stock.get(bKey) ?? 0;
      if (rolls < 1) {
        return undefined;
      }
      const batch = Math.min(rolls, s.perRoll > 0 ? Math.max(1, Math.ceil(neededUnits / s.perRoll)) : 1);
      const nextPool = cloneFinitePool(cur.pool);
      spendStock(nextPool.stock, bKey, batch);
      applyLootOptionToPool({ index: this.index, pool: nextPool, option: s.opt, rolls: batch, filter: onlyCone });
      return makeChild({
        nextProg: cur.prog,
        nextPool,
        awards: [],
        costDelta: 0.1 * batch,
        effect: { kind: 'loot', option: s.opt, rolls: batch },
      });
    }
    if (s.kind === 'choice') {
      const gKey = `${CHOICE_PREFIX}${s.groupId}`;
      if ((cur.pool.stock.get(gKey) ?? 0) < 1) {
        return undefined;
      }
      const nextPool = cloneFinitePool(cur.pool);
      spendStock(nextPool.stock, gKey, 1);
      applyVariantDeltaToPool({
        index: this.index,
        world: this.world,
        pool: nextPool,
        variant: s.variant,
        filter: onlyCone,
      });
      return makeChild({
        nextProg: cur.prog,
        nextPool,
        awards: [],
        costDelta: 0.1,
        effect: { kind: 'variant', variant: s.variant },
      });
    }
    return s.kind === 'charger'
      ? this.tryImmediateChargerAction({ chargerId: s.chargerId, cellId: s.cellId, cur, makeChild })
      : undefined;
  }

  private recordGainedConeOutputs(params: {
    readonly curPool: MutableFinitePool;
    readonly nextPool: MutableFinitePool;
    readonly node: SearchNode;
    readonly cone: RelevanceCone;
    readonly out: { readonly key: string; readonly node: SearchNode }[];
  }): void {
    const { curPool, nextPool, node, cone, out } = params;
    for (const id of cone.items) {
      if ((nextPool.stock.get(id) ?? 0) > (curPool.stock.get(id) ?? 0)) {
        out.push({ key: `item:${id}`, node });
      }
    }
    for (const liq of cone.liquids) {
      if ((nextPool.liquids.get(liq) ?? 0) > (curPool.liquids.get(liq) ?? 0) + EPSILON) {
        out.push({ key: `liq:${liq}`, node });
      }
    }
    for (const fId of cone.furniture) {
      if (poolFurnitureCount(nextPool, fId) > poolFurnitureCount(curPool, fId)) {
        out.push({ key: `furn:${fId}`, node });
      }
    }
  }

  private collectReadyWitnessProducers(params: {
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly makeChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => SearchNode;
  }): { readonly key: string; readonly node: SearchNode }[] {
    const { cur, cone, state, replenishing, currentSkills, makeChild } = params;
    const out: { readonly key: string; readonly node: SearchNode }[] = [];
    const collect = (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => {
      this.recordGainedConeOutputs({
        curPool: cur.pool,
        nextPool: child.nextPool,
        node: makeChild(child),
        cone,
        out,
      });
    };
    this.expandNonCraftProducers({ pool: cur.pool, prog: cur.prog, cone, skills: currentSkills, pushChild: collect });
    this.expandRecipeActions({
      pool: cur.pool,
      prog: cur.prog,
      cone,
      state,
      replenishing,
      skills: currentSkills,
      pushChild: collect,
    });
    return out;
  }

  private collectGroupWitnessDeficit(
    group: RecipeDef['components'][number],
    curPool: MutableFinitePool,
    cone: RelevanceCone,
  ): { readonly targets: string[]; readonly need: number } {
    const targets: string[] = [];
    let minNeed = Number.POSITIVE_INFINITY;
    for (const a of group) {
      if ('item' in a && cone.items.has(a.item)) {
        targets.push(`item:${a.item}`);
        minNeed = Math.min(minNeed, Math.max(1, a.count - (curPool.stock.get(a.item) ?? 0)));
      } else if ('liquid' in a && cone.liquids.has(a.liquid)) {
        targets.push(`liq:${a.liquid}`);
        minNeed = Math.min(minNeed, Math.max(1, a.volumeMicrolitres - (curPool.liquids.get(a.liquid) ?? 0)));
      }
    }
    return { targets, need: Number.isFinite(minNeed) ? minNeed : 1 };
  }

  private appendComponentWitnessDeficits(params: {
    readonly recipe: RecipeDef;
    readonly curPool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly deficits: { readonly targets: string[]; readonly need: number }[];
  }): void {
    const { recipe, curPool, cone, replenishing, deficits } = params;
    for (const group of recipe.components) {
      const satisfied = group.some((a) =>
        'item' in a
          ? replenishing.items.has(a.item) || (curPool.stock.get(a.item) ?? 0) >= a.count
          : replenishing.liquids.has(a.liquid) || (curPool.liquids.get(a.liquid) ?? 0) >= a.volumeMicrolitres,
      );
      if (!satisfied) {
        deficits.push(this.collectGroupWitnessDeficit(group, curPool, cone));
      }
    }
  }

  private appendRepairWitnessDeficits(params: {
    readonly recipe: RecipeDef;
    readonly curPool: MutableFinitePool;
    readonly state: SkillClosureView;
    readonly replenishingItems: ReadonlySet<string>;
    readonly deficits: { readonly targets: string[]; readonly need: number }[];
  }): void {
    const { recipe, curPool, state, replenishingItems, deficits } = params;
    if (
      !isRepairRecipe(recipe) ||
      hasRecurringRepairWear({ index: this.index, world: this.world, state, replenishingItems, recipe })
    ) {
      return;
    }
    const ceiling = safeRepairCeiling(this.index.registry, recipe);
    if (recipe.repair?.entity !== undefined) {
      const slots = curPool.damagedFurniture.get(recipe.repair.entity) ?? [];
      if (!slots.some((s) => s.count > 0 && s.damage > damageAtCondition(ceiling, s.durability) + EPSILON)) {
        deficits.push({ targets: [`dmgFurn:${recipe.repair.entity}`], need: 1 });
      }
    } else if (recipe.repair?.block === undefined && 'item' in recipe.result) {
      const slots = curPool.damagedItems.get(recipe.result.item) ?? [];
      if (!slots.some((s) => s.count > 0 && s.condition < ceiling - EPSILON)) {
        deficits.push({ targets: [`dmgItem:${recipe.result.item}`], need: 1 });
      }
    }
  }

  private collectRecipeWitnessDeficits(params: {
    readonly recipe: RecipeDef;
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly currentSkills: ReadonlyMap<string, number>;
  }): { readonly targets: string[]; readonly need: number }[] {
    const { recipe, cur, cone, state, replenishing, currentSkills } = params;
    const deficits: { readonly targets: string[]; readonly need: number }[] = [];
    this.appendComponentWitnessDeficits({ recipe, curPool: cur.pool, cone, replenishing, deficits });
    if (typeof recipe.workstation === 'string') {
      const providers = this.index.furnitureByWorkstation.get(recipe.workstation) ?? [];
      if (!providers.some((fId) => poolWorkstationActive(this.index.registry, cur.pool, fId))) {
        deficits.push({ targets: providers.filter((f) => cone.furniture.has(f)).map((f) => `furn:${f}`), need: 1 });
      }
    }
    this.appendQualityWitnessDeficits({ recipe, cur, cone, state, currentSkills, deficits });
    this.appendRepairWitnessDeficits({
      recipe,
      curPool: cur.pool,
      state,
      replenishingItems: replenishing.items,
      deficits,
    });
    return deficits;
  }

  private collectMissingFuelTargets(cone: RelevanceCone, quality: string, level: number): string[] {
    const targets: string[] = [];
    for (const e of this.index.itemsByQuality.get(quality) ?? []) {
      if (e.level < level || !e.hasConsumableSlot) {
        continue;
      }
      for (const cId of this.index.registry.items.get(e.item)?.consumableSlot?.accepts ?? []) {
        if (cone.consumables.has(cId)) {
          targets.push(`charge:${cId}`, `item:${cId}`);
        }
      }
    }
    return targets;
  }

  private collectMissingQualityProviderTargets(cone: RelevanceCone, quality: string, level: number): string[] {
    const targets: string[] = [];
    for (const e of this.index.itemsByQuality.get(quality) ?? []) {
      if (e.level >= level && cone.items.has(e.item)) {
        targets.push(`item:${e.item}`);
      }
    }
    for (const fIds of this.index.furnitureByWorkstation.values()) {
      for (const fId of fIds) {
        if (
          cone.furniture.has(fId) &&
          (this.index.registry.furniture.get(fId)?.workstation?.qualities[quality] ?? 0) >= level
        ) {
          targets.push(`furn:${fId}`);
        }
      }
    }
    return targets;
  }

  private appendQualityWitnessDeficits(params: {
    readonly recipe: RecipeDef;
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly deficits: { readonly targets: string[]; readonly need: number }[];
  }): void {
    const { recipe, cur, cone, state, currentSkills, deficits } = params;
    for (const [q, lvl] of Object.entries(recipe.qualities)) {
      if (poolMeetsQualities(this.index, cur.pool, { [q]: lvl })) {
        const opPlans = resolveOperatingCostPlans({
          index: this.index,
          recipe,
          postSpendPool: cur.pool,
          state,
          skills: currentSkills,
        });
        if (opPlans.length > 0) {
          continue;
        }
        const targets = this.collectMissingFuelTargets(cone, q, lvl);
        if (targets.length > 0) {
          deficits.push({ targets, need: 1 });
        }
        continue;
      }
      deficits.push({ targets: this.collectMissingQualityProviderTargets(cone, q, lvl), need: 1 });
    }
  }

  private pickBestWitnessTrainingStep(params: {
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly makeChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => SearchNode;
  }): SearchNode | undefined {
    const { cur, cone, state, replenishing, currentSkills, makeChild } = params;
    let bestTrain: SearchNode | undefined;
    let bestTrainScore = -1;
    const considerTrain = (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => {
      if (child.awards.length === 0) {
        return;
      }
      const gain = child.awards.reduce((s, a) => {
        const curLvl = cur.prog.levels.get(a.role) ?? 0;
        const goal = cone.goalLevels.get(a.role) ?? 0;
        return cone.roles.includes(a.role) && curLvl < goal && curLvl < Math.min(SKILL_LEVEL_MAX, a.tier)
          ? s + a.amount
          : s;
      }, 0);
      if (gain <= 0) {
        return;
      }
      const cand = makeChild(child);
      const score = (cand.priorityKey[0] - cur.priorityKey[0]) * 1_000_000 + gain / (child.costDelta + 0.5);
      if (score > bestTrainScore) {
        bestTrainScore = score;
        bestTrain = cand;
      }
    };
    this.expandRecipeActions({
      pool: cur.pool,
      prog: cur.prog,
      cone,
      state,
      replenishing,
      skills: currentSkills,
      pushChild: considerTrain,
      recipeFilter: cone.trainingRecipes,
    });
    this.expandFirearmShots({ pool: cur.pool, prog: cur.prog, cone, replenishing, pushChild: considerTrain });
    return bestTrain;
  }

  private pickRecipeWitnessDeficitStep(params: {
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly isUsefulAward: (a: PracticeAward) => boolean;
    readonly materializeTarget: (targetKeys: readonly string[], neededUnits: number) => SearchNode | undefined;
  }): SearchNode | undefined {
    const { cur, cone, state, replenishing, currentSkills, isUsefulAward, materializeTarget } = params;
    for (const recipe of cone.trainingRecipes) {
      if (!recipeAwardsFor(this.index.registry, recipe).some(isUsefulAward)) {
        continue;
      }
      const deficits = this.collectRecipeWitnessDeficits({ recipe, cur, cone, state, replenishing, currentSkills });
      if (deficits.length === 0 || deficits.some((d) => d.targets.length === 0)) {
        continue;
      }
      const step = this.firstMaterializableDeficit(deficits, materializeTarget);
      if (step) {
        return step;
      }
    }
    return undefined;
  }

  private firstMaterializableDeficit(
    deficits: readonly { readonly targets: string[]; readonly need: number }[],
    materializeTarget: (targetKeys: readonly string[], neededUnits: number) => SearchNode | undefined,
  ): SearchNode | undefined {
    let candidateStep: SearchNode | undefined;
    for (const d of deficits) {
      const step = materializeTarget(d.targets, d.need);
      if (!step) {
        return undefined;
      }
      candidateStep ??= step;
    }
    return candidateStep;
  }

  private tryCalibreWitnessDeficit(params: {
    readonly cal: string;
    readonly awards: readonly PracticeAward[];
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly replenishingItems: ReadonlySet<string>;
    readonly materializeTarget: (targetKeys: readonly string[], neededUnits: number) => SearchNode | undefined;
  }): SearchNode | undefined {
    const { cal, awards, cur, cone, replenishingItems, materializeTarget } = params;
    const allGuns = this.index.firearmsByCalibre.get(cal) ?? [];
    const guns = allGuns.filter((g) => cone.items.has(g));
    const ammos = (this.index.ammoByCalibre.get(cal) ?? []).filter(
      (a) => cone.items.has(a) && !replenishingItems.has(a),
    );
    const hasGun = allGuns.some((g) => (cur.pool.stock.get(g) ?? 0) >= 1);
    const hasAmmo = ammos.some((a) => (cur.pool.stock.get(a) ?? 0) >= 1);
    const gunStep = hasGun
      ? undefined
      : materializeTarget(
          guns.map((g) => `item:${g}`),
          1,
        );
    const ammoStep = hasAmmo
      ? undefined
      : materializeTarget(
          ammos.map((a) => `item:${a}`),
          this.runsNeededForNextLevel(cur.prog, awards, cone.roles),
        );
    return (hasGun || gunStep !== undefined) && (hasAmmo || ammoStep !== undefined) ? (gunStep ?? ammoStep) : undefined;
  }

  private pickShotWitnessDeficitStep(params: {
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly replenishingItems: ReadonlySet<string>;
    readonly isUsefulAward: (a: PracticeAward) => boolean;
    readonly materializeTarget: (targetKeys: readonly string[], neededUnits: number) => SearchNode | undefined;
  }): SearchNode | undefined {
    const { cur, cone, replenishingItems, isUsefulAward, materializeTarget } = params;
    for (const [cal, { awards }] of cone.shotCalibres) {
      if (!awards.some(isUsefulAward)) {
        continue;
      }
      const step = this.tryCalibreWitnessDeficit({ cal, awards, cur, cone, replenishingItems, materializeTarget });
      if (step) {
        return step;
      }
    }
    return undefined;
  }

  private pickWitnessDeficitStep(params: {
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly materializeTarget: (targetKeys: readonly string[], neededUnits: number) => SearchNode | undefined;
  }): SearchNode | undefined {
    const { cur, cone, replenishing, materializeTarget } = params;
    const isUsefulAward = (a: PracticeAward) => {
      const lvl = cur.prog.levels.get(a.role) ?? 0;
      return (
        cone.roles.includes(a.role) &&
        a.amount > 0 &&
        lvl < (cone.goalLevels.get(a.role) ?? 0) &&
        lvl < Math.min(SKILL_LEVEL_MAX, a.tier)
      );
    };
    return (
      this.pickRecipeWitnessDeficitStep({ ...params, isUsefulAward }) ??
      this.pickShotWitnessDeficitStep({
        cur,
        cone,
        replenishingItems: replenishing.items,
        isUsefulAward,
        materializeTarget,
      })
    );
  }

  private materializeWitnessTarget(params: {
    readonly targetKeys: readonly string[];
    readonly neededUnits: number;
    readonly suppliers: ReturnType<SkillProgressionEngine['buildConeSupplyGraph']>;
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly producerCache: { items?: { readonly key: string; readonly node: SearchNode }[] | undefined };
    readonly makeChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly awards: readonly PracticeAward[];
      readonly costDelta: number;
      readonly effect?: SearchSideEffect | undefined;
    }) => SearchNode;
  }): SearchNode | undefined {
    const {
      targetKeys,
      neededUnits,
      suppliers,
      cur,
      cone,
      state,
      replenishing,
      currentSkills,
      producerCache,
      makeChild,
    } = params;
    const visitedTargets = new Set<string>(targetKeys);
    const queue: string[] = [...targetKeys];
    const enqueue = (k: string) => {
      if (!visitedTargets.has(k)) {
        visitedTargets.add(k);
        queue.push(k);
      }
    };
    while (queue.length > 0) {
      const target = queue.shift()!;
      const steps = suppliers.get(target);
      if (!steps) {
        continue;
      }
      for (const step of steps) {
        const immediate = this.tryImmediateSupplyAction({ step, cur, cone, neededUnits, makeChild });
        if (immediate) {
          return immediate;
        }
      }
      producerCache.items ??= this.collectReadyWitnessProducers({
        cur,
        cone,
        state,
        replenishing,
        currentSkills,
        makeChild,
      });
      const ready = producerCache.items.find((p) => p.key === target);
      if (ready) {
        return ready.node;
      }
      for (const step of steps) {
        this.enqueueSupplyPrereqs({ step, cone, curPool: cur.pool, enqueue });
      }
    }
    return undefined;
  }

  /**
   * Phase 1 (Exact Deficit-Driven Sound Witness): constructs a concrete valid execution trace directly on
   * the projected `ConePool` using macro-batched ready training actions and shortest-path supply-graph
   * materialization for concrete missing deficits. Every step obeys every finite constraint identically to Phase 2.
   */
  private runSoundWitness(params: {
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>;
    readonly startNode: SearchNode;
    readonly initialLevels: ReadonlyMap<string, number>;
  }): SearchNode | undefined {
    const { cone, state, replenishing, prunedBudgets, prunedGroups, startNode, initialLevels } = params;
    const suppliers = this.buildConeSupplyGraph({ cone, prunedBudgets, prunedGroups });
    const reachedAll = (prog: ProgSnapshot): boolean =>
      cone.roles.every((role) => (prog.levels.get(role) ?? 0) >= (cone.goalLevels.get(role) ?? 0));

    let cur = startNode;
    let bestRaised: SearchNode | undefined;

    for (let stepIdx = 0; stepIdx < 256; stepIdx += 1) {
      if (cur.priorityKey[0] > 0 && (!bestRaised || compareNodePriority(cur, bestRaised) < 0)) {
        bestRaised = cur;
      }
      if (reachedAll(cur.prog)) {
        return cur;
      }
      const currentSkills = new Map(state.skills);
      for (const [role, lvl] of cur.prog.levels) {
        currentSkills.set(role, lvl);
      }
      const makeChild = (child: {
        readonly nextProg: ProgSnapshot;
        readonly nextPool: MutableFinitePool;
        readonly awards: readonly PracticeAward[];
        readonly costDelta: number;
        readonly effect?: SearchSideEffect | undefined;
      }): SearchNode => {
        const normEffects = this.normalizeSearchPool(child.nextPool, cone, prunedBudgets, prunedGroups);
        return {
          prog: child.nextProg,
          pool: child.nextPool,
          parent: cur,
          appliedAwards: child.awards,
          sideEffects: child.effect ? [child.effect, ...normEffects] : normEffects,
          finiteCost: cur.finiteCost + child.costDelta,
          priorityKey: this.nodePriority(child.nextProg, cone, initialLevels, cur.finiteCost + child.costDelta),
        };
      };

      const bestTrain = this.pickBestWitnessTrainingStep({
        cur,
        cone,
        state,
        replenishing,
        currentSkills,
        makeChild,
      });
      if (bestTrain) {
        cur = bestTrain;
        continue;
      }

      const producerCache: { items?: { readonly key: string; readonly node: SearchNode }[] | undefined } = {};
      const nextStep = this.pickWitnessDeficitStep({
        cur,
        cone,
        state,
        replenishing,
        currentSkills,
        materializeTarget: (targetKeys, neededUnits) =>
          this.materializeWitnessTarget({
            targetKeys,
            neededUnits,
            suppliers,
            cur,
            cone,
            state,
            replenishing,
            currentSkills,
            producerCache,
            makeChild,
          }),
      });
      if (!nextStep) {
        break;
      }
      cur = nextStep;
    }
    return bestRaised;
  }

  private checkAndUpdateParetoFrontiers(params: {
    readonly current: SearchNode;
    readonly projKeys: ProjectedKeys;
    readonly byPoolFrontier: Map<string, ProgSnapshot[]>;
    readonly byProgFrontier: Map<string, number[][]>;
  }): boolean {
    const { current, projKeys, byPoolFrontier, byProgFrontier } = params;
    const { registry } = this.index;
    const pKey = progKeyFor(current.prog, projKeys.roles, registry);
    const vec = extractNumericPoolVector(current.pool, projKeys);
    const extras = discretePoolExtrasKey(current.pool, projKeys);
    const poolKey = `${vec.join(',')}|${extras}`;
    const progExtrasKey = `${pKey}||${extras}`;

    const samePool = byPoolFrontier.get(poolKey);
    if (samePool?.some((prev) => progDominates(prev, current.prog, projKeys.roles, registry))) {
      return false;
    }
    const sameProg = byProgFrontier.get(progExtrasKey);
    if (sameProg?.some((prev) => vectorDominates(prev, vec))) {
      return false;
    }
    const keptPool = samePool
      ? samePool.filter((prev) => !progDominates(current.prog, prev, projKeys.roles, registry))
      : [];
    keptPool.push(current.prog);
    byPoolFrontier.set(poolKey, keptPool);

    const keptProg = sameProg ? sameProg.filter((prev) => !vectorDominates(vec, prev)) : [];
    keptProg.push(vec);
    byProgFrontier.set(progExtrasKey, keptProg);
    return true;
  }

  private admitSearchNode(params: {
    readonly node: SearchNode;
    readonly projKeys: ProjectedKeys;
    readonly visited: Set<string>;
    readonly queue: ReturnType<typeof createPriorityQueue<SearchNode>>;
  }): void {
    const { node, projKeys, visited, queue } = params;
    const pKey = progKeyFor(node.prog, projKeys.roles, this.index.registry);
    const vec = extractNumericPoolVector(node.pool, projKeys);
    const extras = discretePoolExtrasKey(node.pool, projKeys);
    const fullKey = `${pKey}||${vec.join(',')}|${extras}`;
    if (!visited.has(fullKey)) {
      visited.add(fullKey);
      queue.push(node);
    }
  }

  private runExactComponentSearch(params: {
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PlacementVariantDelta[]>;
    readonly startNode: SearchNode;
    readonly initialLevels: ReadonlyMap<string, number>;
    readonly witness: SearchNode | undefined;
    readonly reachedAllGoals: (prog: ProgSnapshot) => boolean;
  }): { readonly winner: SearchNode | undefined; readonly exhausted: boolean; readonly reachedAll: boolean } {
    const {
      cone,
      state,
      replenishing,
      prunedBudgets,
      prunedGroups,
      startNode,
      initialLevels,
      witness,
      reachedAllGoals,
    } = params;
    const projKeys = buildProjectedKeys(cone, this.index, startNode.pool);
    const queue = createPriorityQueue<SearchNode>(compareNodePriority);
    const visited = new Set<string>();
    const byPoolFrontier = new Map<string, ProgSnapshot[]>();
    const byProgFrontier = new Map<string, number[][]>();
    const emit = (node: SearchNode) => this.admitSearchNode({ node, projKeys, visited, queue });

    emit(startNode);
    let bestRaisedNode: SearchNode | undefined = witness;
    let expanded = 0;

    while (queue.size() > 0) {
      const current = queue.pop()!;
      if (!this.checkAndUpdateParetoFrontiers({ current, projKeys, byPoolFrontier, byProgFrontier })) {
        continue;
      }
      if (current.priorityKey[0] > 0 && (!bestRaisedNode || compareNodePriority(current, bestRaisedNode) < 0)) {
        bestRaisedNode = current;
      }
      if (current.priorityKey[0] > 0 && reachedAllGoals(current.prog)) {
        return { winner: current, exhausted: false, reachedAll: true };
      }
      if (expanded >= MAX_SKILL_SEARCH_STATES) {
        return { winner: bestRaisedNode, exhausted: true, reachedAll: false };
      }
      expanded += 1;
      this.expandSearchState({
        node: current,
        cone,
        state,
        replenishing,
        prunedBudgets,
        prunedGroups,
        initialLevels,
        emit,
      });
    }
    return { winner: bestRaisedNode, exhausted: false, reachedAll: false };
  }

  private buildPrunedConeSources(cone: RelevanceCone): {
    readonly prunedBudgets: Map<string, readonly LootRollOption[]>;
    readonly prunedGroups: Map<string, readonly PlacementVariantDelta[]>;
  } {
    const prunedBudgets = new Map<string, readonly LootRollOption[]>();
    for (const bId of cone.lootBudgets) {
      const budget = this.world.lootRollBudgets.get(bId);
      if (budget) {
        prunedBudgets.set(bId, pruneLootOptionsForCone(budget, cone));
      }
    }
    const prunedGroups = new Map<string, readonly PlacementVariantDelta[]>();
    for (const gId of cone.choiceGroups) {
      const group = this.world.placementChoiceGroups.get(gId);
      if (group) {
        prunedGroups.set(gId, pruneVariantsForCone(group, cone));
      }
    }
    return { prunedBudgets, prunedGroups };
  }

  private finalizeComponentOutcome(params: {
    readonly outcome: {
      readonly winner: SearchNode | undefined;
      readonly exhausted: boolean;
      readonly reachedAll: boolean;
    };
    readonly cone: RelevanceCone;
    readonly initialLevels: ReadonlyMap<string, number>;
    readonly replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> };
  }): boolean {
    const { outcome, cone, initialLevels, replenishing } = params;
    if (outcome.reachedAll && outcome.winner) {
      for (const role of cone.roles) {
        this.unprovenRoles.delete(role);
      }
      return this.commitWinningSearchNode(outcome.winner, cone, replenishing);
    }
    if (outcome.winner) {
      return this.commitWinningSearchNode(outcome.winner, cone, replenishing);
    }
    if (outcome.exhausted) {
      for (const role of cone.roles) {
        if ((initialLevels.get(role) ?? 0) < (cone.goalLevels.get(role) ?? 0)) {
          this.unprovenRoles.add(role);
        }
      }
    }
    return false;
  }

  private searchComponent(
    cone: RelevanceCone,
    state: SkillClosureView,
    replenishing: { readonly items: ReadonlySet<string>; readonly liquids: ReadonlySet<string> },
  ): boolean {
    const { prunedBudgets, prunedGroups } = this.buildPrunedConeSources(cone);
    const initialProg = this.snapshotProg(cone.roles);
    const initialLevels = new Map(initialProg.levels);
    const startPool = projectPoolForCone(this.pool, cone, this.index, replenishing);
    const startEffects = this.normalizeSearchPool(startPool, cone, prunedBudgets, prunedGroups);

    this.pruneImpossibleRolesInCone({
      cone,
      startPool,
      state,
      replenishing,
      prunedBudgets,
      prunedGroups,
      initialProg,
    });

    const reachedAllGoals = (prog: ProgSnapshot): boolean =>
      cone.roles.every((role) => (prog.levels.get(role) ?? 0) >= (cone.goalLevels.get(role) ?? 0));
    if (reachedAllGoals(initialProg)) {
      return false;
    }

    const startNode: SearchNode = {
      prog: initialProg,
      pool: startPool,
      parent: undefined,
      appliedAwards: [],
      sideEffects: startEffects,
      finiteCost: 0,
      priorityKey: this.nodePriority(initialProg, cone, initialLevels, 0),
    };

    const witness = this.runSoundWitness({
      cone,
      state,
      replenishing,
      prunedBudgets,
      prunedGroups,
      startNode,
      initialLevels,
    });
    if (witness && reachedAllGoals(witness.prog)) {
      for (const role of cone.roles) {
        this.unprovenRoles.delete(role);
      }
      return this.commitWinningSearchNode(witness, cone, replenishing);
    }

    const outcome = this.runExactComponentSearch({
      cone,
      state,
      replenishing,
      prunedBudgets,
      prunedGroups,
      startNode,
      initialLevels,
      witness,
      reachedAllGoals,
    });
    return this.finalizeComponentOutcome({ outcome, cone, initialLevels, replenishing });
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

    for (const cone of this.buildRoleCones(state, executableRecipes, replenishing)) {
      if (this.searchComponent(cone, state, replenishing)) {
        anyLevelRaised = true;
      }
    }

    for (const def of this.index.registry.skills.values()) {
      const role = def.capability;
      if (!role) {
        continue;
      }
      const next = this.levelOf(role);
      if (next > (state.skills.get(role) ?? 0)) {
        state.skills.set(role, next);
        this.unprovenRoles.delete(role);
        anyLevelRaised = true;
      }
    }
    return anyLevelRaised;
  }
}
