// Monotonic forward skill progression solver shared across all roles using runtime `Character` rules:
// preserves real tier caps, excess-practice discard, waiting-recovery conversion, separate firearm
// shot/hit tiers, runtime-faithful repair admission and exact damage distributions, mutually exclusive
// loot rolls and placement choices (including conditional-removal provenance), housing slot
// exclusivity, extracted-part condition bins and `failure.among` conservation, recursive vehicle
// blocker peels (tracking prerequisite blockers in dominance keys even outside the item cone),
// cover-gated cargo/liquids and integer-microjoule recovered battery charge, distinct physical cells
// per simultaneous powered tool with integer microjoule rounding (`consumable.ts`, `drawConsumable`),
// joint mixed powered-workstation / powered-quality / fuelled-tool operating plans across distinct
// pooled power bindings (attachment-aware service-part spending with minimum-condition checks and
// inline item repairs, revalidating earlier paid workstations, cables, reserved cell bins and quality
// providers after service repairs regardless of declaration order, and propagating
// `MAX_WITNESS_BINDINGS` truncation), coupled post-training residual stock/choice verification for
// unlocked recipes, surviving tools/stations/service-parts/charge/power budgets, and bounded
// backward-relevance-cone forward state-space search with dominance pruning and explicit unproven
// tracking.

import { type Blow, strengthPast } from './blow.ts';
import { type DamageKind, damageResponse } from './body.ts';
import { claimed } from './capabilities.ts';
import { Character, type CharacterState, practiceForNextLevel, skillEffectLevel } from './character.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import {
  batteryCapacityMicrojoules,
  batteryMicrojoulesCovers,
  drawBatteryMicrojoules,
  drawBatteryMicrojoulesSteps,
  quantizeBatteryFillShare,
  quantizeBatteryMicrojoules,
} from './consumable.ts';
import type { ItemDef, RecipeDef, Registry } from './content.ts';
import { disassemblyLiquidOutputs, disassemblyOutputs, pieceDisassemblyOutputs } from './disassembly.ts';
import { damageAtCondition } from './items.ts';
import { isMachine } from './machineWork.ts';
import { modified } from './modifiers.ts';
import {
  type ActorReachabilitySummary,
  type ConditionSupport,
  cachedVehicleFittingPlan,
  conditionSupportContainedIn,
  conditionSupportEquals,
  formatConditionSupportTag,
  igniterCyclesPerCopy,
  normalizeConditionSupport,
  readActorSummary,
  repairedConditionSupportBounds,
  type StaticReachabilityIndex,
  spentCaseId,
  tankHasAnyMountedFiller,
  tankHasImmediateMountedFiller,
  type VehicleFittingPlan,
  vehicleCoverGatedUnlocks,
} from './reachabilityIndex.ts';
import {
  buildPowerPhaseSegments,
  chargerAddedChargeUnits,
  chargerAddedMicrojoules,
  conditionMeetsMinimum,
  groupPartRequirements,
  heatAvailable,
  type PowerEvaluation,
  type PowerGridWitness,
  type PowerPhaseSegment,
  type PowerWitnessRunResult,
  type PowerWitnessServiceNode,
  recipeWorkDurationSeconds,
  resolveGeneratorHousingBurnSpec,
  type ServicePartRequirement,
  serializeConditionalRemovalsTopology,
  simulatePowerWitnessAlternativesForDuration,
  simulatePowerWitnessForDuration,
} from './reachabilityPower.ts';
import {
  applyEmbeddedDonorTransitionPlan,
  type BrokenFilledVesselEntry,
  type ConcreteOverflowAllocation,
  type ConcreteOverflowHolder,
  type ConsumableCellBin,
  cellBinChargeAtMost,
  cloneOpenedVehicleTankState,
  collectSinglePourableVesselReceipts,
  compareCellBinCharge,
  computeVesselClampedLiquidBranches,
  directUsableToolCount,
  type EmbeddedCraftedDonor,
  type EmbeddedDonorFillTransition,
  type EmbeddedDonorVesselFill,
  type ExtraLiquidHolder,
  findConcreteLiquidOverflowAssignments,
  findVehicleFittingInPlan,
  fittingTouchedByCover,
  hasUnoccupiedPourableVesselForLiquid,
  isFittingBlockedBy,
  isTankOwnerPhysicallyCompatible,
  itemCanBeBrokenInWorld,
  type LootRollBudget,
  type LootRollOption,
  MAX_DONOR_PROFILE_BRANCHES,
  maxAccessibleTankCopiesForOwner,
  type OpenedVehicleTankState,
  type PlacementChoiceGroup,
  type PlacementVariantDelta,
  planEmbeddedDonorProfileTransitions,
  replenishingCellCoversDrain,
  serializeOpenedVehicleTankState,
  unconsumedVesselCapacityCoversLiquids,
  usableToolCopiesAfterParts,
  usableToolCopyCount,
  type WorldSources,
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
const PROD_FURN_PREFIX = '~prod-furn:';
const BOARDING_PREFIX = '~boarding:';
const SLOT_PREFIX = '~slot:';
const HOUSING_FAIL_PREFIX = '~hfail:';
const HOUSING_INTACT_PREFIX = '~hintact:';
const VEHICLE_PREFIX = '~veh:';
const LOOT_PREFIX = '~loot:';
const CHOICE_PREFIX = '~choice:';
const BLOCK_PREFIX = '~block:';
const ACTOR_DMG_PREFIX = '~actor-dmg:';

const canonNum = (val: number): number => {
  if (!Number.isFinite(val)) {
    return val;
  }
  if (Math.abs(val) <= 1e-12) {
    return 0;
  }
  return Number(val.toPrecision(12));
};

const isNonBodyDoor = (def: { readonly door?: unknown; readonly shape?: unknown; readonly container?: unknown }) =>
  Boolean(def.door && !(def.shape && def.container));

// ---- Runtime-faithful repair admission & damage/wear predicates ----

export const isRepairRecipe = (recipe: RecipeDef): boolean =>
  recipe.kind === 'repair' || recipe.activation === 'sharpen';

export const safeRepairCeiling = (index: StaticReachabilityIndex, recipe: RecipeDef): number => {
  if (index.playerInventoryClaimants.length > 1) {
    throw new Error(`competing claimants for capability "player": ${index.playerInventoryClaimants.join(', ')}`);
  }
  const tuning = index.playerRepairTuning;
  if (tuning === undefined) {
    return 1;
  }
  const word = recipe.repair?.ceiling ?? tuning.repairCeiling;
  const bandIdx = tuning.conditionBands.findIndex((band) => band.word === word);
  if (bandIdx < 0) {
    return 1;
  }
  return bandIdx === tuning.conditionBands.length - 1 ? 1 : tuning.conditionBands[bandIdx]!.from;
};

export interface RepairTargetState {
  readonly items: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly maxConsumableFill?: ReadonlyMap<string, number> | undefined;
  readonly power?: PowerEvaluation | undefined;
  readonly housingDamagedItems?: ReadonlyMap<string, number> | undefined;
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

export const bestValidBlowDamage = (params: {
  readonly blow: Blow;
  readonly maxChargeMultiplier: number;
  readonly resistance: Readonly<Record<string, number>>;
  readonly minimumStrength: number;
  readonly durability: number;
  readonly repairFloor: number;
  readonly startDamage?: number | undefined;
}): { readonly kMin: number; readonly damage: number } | undefined => {
  const { blow, maxChargeMultiplier, resistance, minimumStrength, durability, repairFloor, startDamage = 0 } = params;
  if (repairFloor >= durability - EPSILON || startDamage >= durability - EPSILON) {
    return undefined;
  }
  const effBase = safeStrengthPast(blow, resistance);
  if (effBase <= EPSILON) {
    return undefined;
  }
  const gap = Math.max(0, repairFloor - startDamage);
  const tryStrength = (eff: number): { readonly kMin: number; readonly damage: number } | undefined => {
    if (eff < minimumStrength - EPSILON) {
      return undefined;
    }
    const kMin = Math.floor(gap / eff) + 1;
    const damage = startDamage + kMin * eff;
    return damage > repairFloor + EPSILON && damage < durability - EPSILON ? { kMin, damage } : undefined;
  };
  if (maxChargeMultiplier <= 1 + EPSILON) {
    return tryStrength(effBase);
  }
  const effMax = effBase * maxChargeMultiplier;
  if (effMax < minimumStrength - EPSILON) {
    return undefined;
  }
  const fLow = Math.max(minimumStrength, effBase);
  if (startDamage + fLow >= durability - EPSILON) {
    return undefined;
  }
  if (effMax > gap + EPSILON) {
    const damage = Math.min(startDamage + effMax, durability - 1e-3);
    if (damage > repairFloor + EPSILON && damage < durability - EPSILON) {
      return { kMin: 1, damage };
    }
  }
  return tryStrength(effMax) ?? tryStrength(fLow);
};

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
}): boolean =>
  bestValidBlowDamage({
    blow: params.source.blow,
    maxChargeMultiplier: params.source.maxChargeMultiplier,
    resistance: params.resistance,
    minimumStrength: params.minimumStrength,
    durability: params.durability,
    repairFloor: params.repairFloor,
  }) !== undefined;

const isCellRecurring = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly cellId: string;
  readonly drain: number;
}): boolean => {
  const { index, world, state, replenishingFactoryFullCells, cellId, drain } = params;
  if (replenishingCellCoversDrain({ index, world, factoryFullCells: replenishingFactoryFullCells, cellId, drain })) {
    return true;
  }
  const cDef = index.registry.items.get(cellId)?.consumable;
  if (!(cDef?.rechargeable && cDef.capacity >= drain && state.power)) {
    return false;
  }
  const chargers = index.chargersAcceptingCell.get(cellId) ?? [];
  return chargers.some((ch) => state.power!.maxCoverGameSecondsByFurniture.get(ch) === Number.POSITIVE_INFINITY);
};

export const cutToolStrikeFuel = (registry: Registry, def: ItemDef): number => {
  const slot = def.consumableSlot;
  const cut = def.tool?.cut;
  if (!(slot && cut && slot.drainPerGameHour > 0)) {
    return 0;
  }
  const clockRatio = registry.dayCycle?.clockRatio ?? 1;
  const span = Math.round(cut.strikeIntervalSimSeconds * clockRatio * 1e6) / 1e6;
  return slot.drainPerGameHour * span;
};

const cutToolConsumableStatus = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly def: ItemDef;
}): { readonly usable: boolean; readonly recurring: boolean } => {
  const { index, world, state, replenishingFactoryFullCells, def } = params;
  const slot = def.consumableSlot;
  const strikeFuel = cutToolStrikeFuel(index.registry, def);
  if (!slot || strikeFuel <= 0) {
    return { usable: true, recurring: true };
  }
  let usable = false;
  let recurring = false;
  for (const cId of slot.accepts) {
    if (!state.items.has(cId)) {
      continue;
    }
    const cDef = index.registry.items.get(cId);
    const fill = state.maxConsumableFill?.get(cId) ?? cDef?.consumable?.capacity ?? 0;
    if (fill >= strikeFuel) {
      usable = true;
    }
    if (isCellRecurring({ index, world, state, replenishingFactoryFullCells, cellId: cId, drain: strikeFuel })) {
      recurring = true;
    }
  }
  return { usable, recurring };
};

const resolvePlayerOuterWearMultiplier = (
  index: StaticReachabilityIndex,
): Readonly<Record<string, number>> | undefined => {
  if (index.playerBodyClaimants.length > 1) {
    throw new Error(`competing claimants for capability "player": ${index.playerBodyClaimants.join(', ')}`);
  }
  return index.playerOuterWearMultiplier;
};

const collectItemBlowSources = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly includeCutTools: boolean;
  readonly sources: BlowSource[];
}): void => {
  const { index, world, state, replenishingItems, replenishingFactoryFullCells, includeCutTools, sources } = params;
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
    const status = cutToolConsumableStatus({ index, world, state, replenishingFactoryFullCells, def });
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
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly includeCutTools: boolean;
}): BlowSource[] => {
  const { index, world, state, replenishingItems, replenishingFactoryFullCells, includeCutTools } = params;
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
  collectItemBlowSources({
    index,
    world,
    state,
    replenishingItems,
    replenishingFactoryFullCells,
    includeCutTools,
    sources,
  });
  for (const actorId of world.actorTypes) {
    const actor = readActorSummary(index, actorId);
    if (!actor?.canBashObstacle) {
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

const collectActorAttackDamageKinds = (registry: Registry, actor: ActorReachabilitySummary): DamageKind[] => {
  const kinds: DamageKind[] = [];
  for (const strike of actor.attackMoveStrikes) {
    const kind = registry.meleeClasses.get(strike)?.body?.damageKind;
    if (kind !== undefined) {
      kinds.push(kind as DamageKind);
    }
  }
  for (const strike of actor.pounceMoveStrikes) {
    const kind = registry.meleeClasses.get(strike)?.body?.damageKind;
    if (kind !== undefined) {
      kinds.push(kind as DamageKind);
    }
  }
  for (const move of actor.acidSpitMoves) {
    kinds.push(move.damageKind as DamageKind);
  }
  if (actor.acidSpitPuddle) {
    kinds.push(actor.acidSpitPuddle.damageKind as DamageKind);
  }
  return kinds;
};

const wearableWearStatus = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  def: ItemDef,
): { readonly any: boolean; readonly recurring: boolean } => {
  if ((def.wearable?.wearPerDamage ?? 0) <= 0) {
    return { any: false, recurring: false };
  }
  const impervious = new Set<string>(def.wearable?.imperviousTo ?? []);
  const outerWear = resolvePlayerOuterWearMultiplier(index);
  let any = false;
  let recurring = false;
  for (const actorId of world.actorTypes) {
    const actor = readActorSummary(index, actorId);
    if (!actor) {
      continue;
    }
    const wears = collectActorAttackDamageKinds(index.registry, actor).some(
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

const collectActorWearHits = (
  registry: Registry,
  actor: ActorReachabilitySummary,
): { readonly damage: number; readonly kind: DamageKind; readonly continuous: boolean }[] => {
  const hits: { readonly damage: number; readonly kind: DamageKind; readonly continuous: boolean }[] = [];
  for (const strike of [...actor.attackMoveStrikes, ...actor.pounceMoveStrikes]) {
    const body = registry.meleeClasses.get(strike)?.body;
    if (body && body.damage > 0) {
      hits.push({ damage: body.damage, kind: body.damageKind as DamageKind, continuous: false });
    }
  }
  for (const move of actor.acidSpitMoves) {
    hits.push({ damage: move.damage, kind: move.damageKind as DamageKind, continuous: false });
  }
  if (actor.acidSpitPuddle) {
    hits.push({
      damage: actor.acidSpitPuddle.damagePerSimSecond,
      kind: actor.acidSpitPuddle.damageKind as DamageKind,
      continuous: true,
    });
  }
  return hits;
};

const wearableConditionAfterHit = (params: {
  readonly wearPerHit: number;
  readonly continuous: boolean;
  readonly ceiling: number;
  readonly startCondition: number;
}): number | undefined => {
  const { wearPerHit, continuous, ceiling, startCondition } = params;
  if (wearPerHit <= EPSILON) {
    return undefined;
  }
  if (continuous) {
    const target = Math.max(EPSILON * 10, Math.min(startCondition - EPSILON * 10, ceiling - 0.1));
    return target > EPSILON && target < ceiling - EPSILON ? target : undefined;
  }
  const gap = Math.max(0, startCondition - ceiling);
  const kMin = Math.floor(gap / wearPerHit) + 1;
  const nextCond = startCondition - kMin * wearPerHit;
  return nextCond > EPSILON && nextCond < ceiling - EPSILON ? nextCond : undefined;
};

export const wearableConditionAfterActor = (params: {
  readonly index: StaticReachabilityIndex;
  readonly actor: ActorReachabilitySummary;
  readonly def: ItemDef;
  readonly ceiling: number;
  readonly startCondition?: number | undefined;
}): number | undefined => {
  const { index, actor, def, ceiling, startCondition = 1 } = params;
  const rate = def.wearable?.wearPerDamage ?? 0;
  if (rate <= EPSILON || startCondition <= EPSILON) {
    return undefined;
  }
  const impervious = new Set<string>(def.wearable?.imperviousTo ?? []);
  const outerWear = resolvePlayerOuterWearMultiplier(index);
  let bestCond: number | undefined;
  for (const hit of collectActorWearHits(index.registry, actor)) {
    if (impervious.has(hit.kind)) {
      continue;
    }
    const mult = outerWear === undefined ? 1 : damageResponse(outerWear, hit.kind);
    const nextCond = wearableConditionAfterHit({
      wearPerHit: rate * hit.damage * mult,
      continuous: hit.continuous,
      ceiling,
      startCondition,
    });
    if (nextCond !== undefined) {
      bestCond = bestCond === undefined ? nextCond : Math.min(bestCond, nextCond);
    }
  }
  return bestCond;
};

export const conditionStepWearValid = (wearPerUse: number, ceiling: number): boolean => {
  if (wearPerUse <= EPSILON || wearPerUse >= 1 - EPSILON) {
    return false;
  }
  const kMin = Math.floor(Math.max(0, 1 - ceiling) / wearPerUse) + 1;
  return kMin * wearPerUse < 1 - EPSILON;
};

const derivedAmmoYieldForSet = (
  index: StaticReachabilityIndex,
  itemId: string,
  ammoSet: ReadonlySet<string>,
  visiting: Set<string>,
): number => {
  if (ammoSet.has(itemId)) {
    return 1;
  }
  if (visiting.has(itemId)) {
    return 0;
  }
  const def = index.registry.items.get(itemId);
  if (!def) {
    return 0;
  }
  visiting.add(itemId);
  let best = 0;
  if (def.unpack) {
    best = Math.max(best, def.unpack.count * derivedAmmoYieldForSet(index, def.unpack.item, ammoSet, visiting));
  }
  if (def.disassembly) {
    let sum = 0;
    for (const row of def.disassembly.yields) {
      sum += row.count * derivedAmmoYieldForSet(index, row.item, ammoSet, visiting);
    }
    best = Math.max(best, sum);
  }
  if (def.salvage) {
    let sum = 0;
    for (const row of def.salvage) {
      sum += row.count * derivedAmmoYieldForSet(index, row.item, ammoSet, visiting);
    }
    best = Math.max(best, sum);
  }
  visiting.delete(itemId);
  return best;
};

const hasCraftableAmmoWithZeroCap = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  ammoSet: ReadonlySet<string>,
): boolean => {
  for (const ammo of ammoSet) {
    const recipes = index.recipesByResultItem.get(ammo) ?? [];
    if (recipes.length > 0 && (world.finiteItemCaps.get(ammo) ?? 0) === 0) {
      return true;
    }
  }
  return false;
};

const sumItemEntriesShots = (
  items: readonly { readonly item: string; readonly count: number }[],
  itemShots: (itemId: string) => number,
): number => {
  let total = 0;
  for (const e of items) {
    const y = itemShots(e.item);
    if (y > 0) {
      total = Math.min(MAX_FINITE_STOCK, total + e.count * y);
    }
  }
  return total;
};

const sumDirectAmmoShots = (world: WorldSources, itemShots: (itemId: string) => number): number => {
  let total = 0;
  for (const [itemId, cap] of world.directFiniteItemCaps) {
    const y = itemShots(itemId);
    if (y > 0 && cap > 0) {
      if (cap === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
      total = Math.min(MAX_FINITE_STOCK, total + cap * y);
    }
  }
  return total;
};

const computeLootOptionMaxShots = (params: {
  readonly opt: LootRollOption;
  readonly itemShots: (itemId: string) => number;
  readonly budgetMaxShots: (budgetId: string, visiting: Set<string>) => number;
  readonly visiting: Set<string>;
}): number => {
  const { opt, itemShots, budgetMaxShots, visiting } = params;
  let optTotal = sumItemEntriesShots(opt.items, itemShots);
  for (const sub of opt.subRolls) {
    const subMax = budgetMaxShots(sub.budgetId, visiting);
    if (subMax > 0) {
      optTotal = Math.min(MAX_FINITE_STOCK, optTotal + subMax * sub.count);
    }
  }
  return optTotal;
};

const computeBudgetMaxShots = (params: {
  readonly world: WorldSources;
  readonly itemShots: (itemId: string) => number;
  readonly budgetMemo: Map<string, number>;
  readonly budgetId: string;
  readonly visiting: Set<string>;
}): number => {
  const { world, itemShots, budgetMemo, budgetId, visiting } = params;
  const cached = budgetMemo.get(budgetId);
  if (cached !== undefined) {
    return cached;
  }
  const budget = world.lootRollBudgets.get(budgetId);
  if (!budget || visiting.has(budgetId)) {
    return 0;
  }
  visiting.add(budgetId);
  const subBudgetShots = (subId: string, vis: Set<string>) =>
    computeBudgetMaxShots({ world, itemShots, budgetMemo, budgetId: subId, visiting: vis });
  let best = 0;
  for (const opt of budget.options) {
    const optTotal = computeLootOptionMaxShots({ opt, itemShots, budgetMaxShots: subBudgetShots, visiting });
    if (optTotal > best) {
      best = optTotal;
    }
  }
  visiting.delete(budgetId);
  budgetMemo.set(budgetId, best);
  return best;
};

const computeVariantMaxShots = (params: {
  readonly variant: PlacementVariantDelta;
  readonly itemShots: (itemId: string) => number;
  readonly budgetMaxShots: (budgetId: string) => number;
  readonly groupMaxShots: (groupId: string) => number;
}): number => {
  const { variant, itemShots, budgetMaxShots, groupMaxShots } = params;
  let vSum = sumItemEntriesShots(variant.items, itemShots);
  for (const r of variant.lootRolls) {
    const perRoll = budgetMaxShots(r.budgetId);
    if (perRoll > 0) {
      vSum = Math.min(MAX_FINITE_STOCK, vSum + perRoll * r.rolls);
    }
  }
  for (const c of variant.childGroups) {
    vSum = Math.min(MAX_FINITE_STOCK, vSum + groupMaxShots(c));
  }
  return vSum;
};

const sumTopVariantShots = (perVariant: { readonly val: number; readonly cap: number }[], draws: number): number => {
  perVariant.sort((a, b) => b.val - a.val);
  let rem = draws;
  let best = 0;
  for (const entry of perVariant) {
    if (rem <= 0 || entry.val <= 0) {
      break;
    }
    const take = Math.min(rem, entry.cap);
    best = Math.min(MAX_FINITE_STOCK, best + entry.val * take);
    rem -= take;
  }
  return best;
};

const computeGroupMaxShots = (params: {
  readonly world: WorldSources;
  readonly itemShots: (itemId: string) => number;
  readonly budgetMaxShots: (budgetId: string) => number;
  readonly groupMemo: Map<string, number>;
  readonly groupId: string;
  readonly visiting: Set<string>;
}): number => {
  const { world, itemShots, budgetMaxShots, groupMemo, groupId, visiting } = params;
  const cached = groupMemo.get(groupId);
  if (cached !== undefined) {
    return cached;
  }
  const group = world.placementChoiceGroups.get(groupId);
  if (!group || visiting.has(groupId)) {
    return 0;
  }
  visiting.add(groupId);
  const draws = group.initialCount ?? 1;
  const childGroupShots = (childId: string) =>
    computeGroupMaxShots({ world, itemShots, budgetMaxShots, groupMemo, groupId: childId, visiting });
  const perVariant = group.variants.map((variant, vIdx) => ({
    val: computeVariantMaxShots({ variant, itemShots, budgetMaxShots, groupMaxShots: childGroupShots }),
    cap: group.variantCaps?.[vIdx] ?? draws,
  }));
  visiting.delete(groupId);
  const best = sumTopVariantShots(perVariant, draws);
  groupMemo.set(groupId, best);
  return best;
};

const sumBudgetAndGroupAmmoShots = (world: WorldSources, itemShots: (itemId: string) => number): number => {
  const budgetMemo = new Map<string, number>();
  const budgetMaxShots = (budgetId: string) =>
    computeBudgetMaxShots({ world, itemShots, budgetMemo, budgetId, visiting: new Set() });
  let total = 0;
  for (const budget of world.lootRollBudgets.values()) {
    if (budget.initialRolls > 0) {
      const perRoll = budgetMaxShots(budget.id);
      if (perRoll > 0) {
        total = Math.min(MAX_FINITE_STOCK, total + perRoll * budget.initialRolls);
      }
    }
  }
  const groupMemo = new Map<string, number>();
  for (const group of world.placementChoiceGroups.values()) {
    if (group.root) {
      const groupShots = computeGroupMaxShots({
        world,
        itemShots,
        budgetMaxShots,
        groupMemo,
        groupId: group.id,
        visiting: new Set(),
      });
      total = Math.min(MAX_FINITE_STOCK, total + groupShots);
    }
  }
  return total;
};

const maxJointAmmoShotsForCalibre = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  state: RepairTargetState,
  ammoList: readonly string[],
): number => {
  const ammoSet = new Set(ammoList.filter((a) => state.items.has(a) || world.startCartridges.has(a)));
  if (ammoSet.size === 0) {
    return 0;
  }
  // If any compatible ammo is craftable via a recipe, allow optimistic finite count here (joint recipe/constructive
  // admission verifies exact multiplicity when components are finite).
  if (hasCraftableAmmoWithZeroCap(index, world, ammoSet)) {
    return MAX_FINITE_STOCK;
  }
  const yieldMemo = new Map<string, number>();
  const itemShots = (itemId: string): number => {
    const cached = yieldMemo.get(itemId);
    if (cached !== undefined) {
      return cached;
    }
    const y = derivedAmmoYieldForSet(index, itemId, ammoSet, new Set());
    yieldMemo.set(itemId, y);
    return y;
  };
  const direct = sumDirectAmmoShots(world, itemShots);
  if (direct === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  // Also include removable vehicle stowed/fitted parts if any directly provide compatible ammo.
  return Math.min(MAX_FINITE_STOCK, direct + sumBudgetAndGroupAmmoShots(world, itemShots));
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
    if (maxJointAmmoShotsForCalibre(index, world, state, ammoList) >= kMin) {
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
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly entityId: string;
  readonly ceiling: number;
}): { readonly any: boolean; readonly recurring: boolean } => {
  const { index, world, state, replenishingItems, replenishingFactoryFullCells, entityId, ceiling } = params;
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
    for (const source of collectWorldBlowSources({
      index,
      world,
      state,
      replenishingItems,
      replenishingFactoryFullCells,
      includeCutTools: false,
    })) {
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
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly blockId: string;
  readonly ceiling: number;
}): { readonly any: boolean; readonly recurring: boolean } => {
  const { index, world, state, replenishingItems, replenishingFactoryFullCells, blockId, ceiling } = params;
  const { registry } = index;
  const idx = registry.blockIds.get(blockId);
  const block = idx === undefined ? undefined : registry.blocks[idx];
  const mat = block?.solid ? registry.blockMaterials.get(block.material) : undefined;
  if (!mat?.breakable || mat.durability <= 0) {
    return { any: false, recurring: false };
  }
  const repairFloor = damageAtCondition(ceiling, mat.durability);
  let any = false;
  for (const source of collectWorldBlowSources({
    index,
    world,
    state,
    replenishingItems,
    replenishingFactoryFullCells,
    includeCutTools: true,
  })) {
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

const housingSlotHasDamagedItemBelow = (
  slot: NonNullable<ReturnType<StaticReachabilityIndex['partBlueprintByFurniture']['get']>>['slots'][number],
  among: readonly string[],
  itemId: string,
  ceiling: number,
): boolean => {
  const inAmong = among.includes(slot.id);
  const alwaysFailed = among.length === 1 && among[0] === slot.id;
  if (!alwaysFailed && slot.initial?.item === itemId && slot.initial.condition[0] < ceiling) {
    return true;
  }
  return inAmong && slot.failed?.item === itemId && slot.failed.condition[0] < ceiling;
};

const hasRemovableWornVehiclePartBelow = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  itemId: string,
  ceiling: number,
): boolean => {
  for (const veh of world.vehicles) {
    for (const fit of cachedVehicleFittingPlan(index, veh)) {
      if (fit.removable && fit.part === itemId && fit.conditionMin < ceiling) {
        return true;
      }
    }
  }
  return false;
};

const hasHousingDamagedItemBelow = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly itemId: string;
  readonly ceiling: number;
}): boolean => {
  const { index, world, state, itemId, ceiling } = params;
  if (state.housingDamagedItems !== undefined) {
    return (state.housingDamagedItems.get(itemId) ?? 1) < ceiling;
  }
  for (const [furnId, bp] of index.partBlueprintByFurniture) {
    if ((world.destructibleFurnitureCounts.get(furnId) ?? 0) <= 0) {
      continue;
    }
    const among = bp.failure?.among ?? [];
    if (bp.slots.some((slot) => housingSlotHasDamagedItemBelow(slot, among, itemId, ceiling))) {
      return true;
    }
  }
  return hasRemovableWornVehiclePartBelow(index, world, itemId, ceiling);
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
  const wear = wearableWearStatus(index, world, def);
  any = any || wear.any;
  recurring = recurring || wear.recurring;
  const att = attachmentWearStatus({ index, world, state, replenishingItems, def, ceiling });
  any = any || att.any;
  recurring = recurring || att.recurring;
  if (!any) {
    const bins = world.damagedItemBins.get(itemId) ?? [];
    any = bins.some((bin) => bin.count > 0 && (bin.minRepairCondition ?? bin.condition) < ceiling);
  }
  if (!any) {
    any = hasHousingDamagedItemBelow({ index, world, state, itemId, ceiling });
  }
  return { any, recurring };
};

const repairDamageStatus = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): { readonly any: boolean; readonly recurring: boolean } => {
  const { index, world, state, replenishingItems, replenishingFactoryFullCells, recipe } = params;
  const ceiling = safeRepairCeiling(index, recipe);
  if (recipe.repair?.entity !== undefined) {
    return entityDamagePathStatus({
      index,
      world,
      state,
      replenishingItems,
      replenishingFactoryFullCells,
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
      replenishingFactoryFullCells,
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
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): boolean =>
  repairTargetReachable(params.index.registry, params.world, params.state, params.recipe) &&
  repairDamageStatus(params).recurring;

export const repairHasDamageOrWearPath = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: RepairTargetState;
  readonly replenishingItems: ReadonlySet<string>;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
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
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly recipe: RecipeDef;
}): RepairExecutabilityIssue | undefined => {
  if (!repairTargetReachable(params.index.registry, params.world, params.state, params.recipe)) {
    return 'missing-target';
  }
  return repairDamageStatus(params).any ? undefined : 'no-damage-path';
};

// ---- Operating resource replenishment predicate ----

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

interface RepeatableFuelTool {
  readonly itemId: string;
  readonly accepts: readonly string[];
  readonly coveredQualities: ReadonlySet<string>;
}

const walkDistinctRepeatableCells = (params: {
  readonly idx: number;
  readonly toolCover: readonly RepeatableFuelTool[];
  readonly usedCells: Map<string, number>;
  readonly physicalCellCap: (cellId: string) => number;
}): boolean => {
  const { idx, toolCover, usedCells, physicalCellCap } = params;
  if (idx === toolCover.length) {
    return true;
  }
  const tool = toolCover[idx]!;
  for (const cellId of tool.accepts) {
    const cap = physicalCellCap(cellId);
    const used = usedCells.get(cellId) ?? 0;
    if (cap !== Number.POSITIVE_INFINITY && used >= cap) {
      continue;
    }
    usedCells.set(cellId, used + 1);
    if (walkDistinctRepeatableCells({ idx: idx + 1, toolCover, usedCells, physicalCellCap })) {
      usedCells.set(cellId, used);
      return true;
    }
    usedCells.set(cellId, used);
  }
  return false;
};

const walkMinimalRepeatableCovers = (params: {
  readonly qIdx: number;
  readonly unmet: readonly string[];
  readonly tools: readonly RepeatableFuelTool[];
  readonly chosen: RepeatableFuelTool[];
  readonly physicalCellCap: (cellId: string) => number;
}): boolean => {
  const { qIdx, unmet, tools, chosen, physicalCellCap } = params;
  if (qIdx === unmet.length) {
    return walkDistinctRepeatableCells({ idx: 0, toolCover: chosen, usedCells: new Map(), physicalCellCap });
  }
  const q = unmet[qIdx]!;
  if (chosen.some((t) => t.coveredQualities.has(q))) {
    return walkMinimalRepeatableCovers({ ...params, qIdx: qIdx + 1 });
  }
  for (const tool of tools) {
    if (!tool.coveredQualities.has(q)) {
      continue;
    }
    chosen.push(tool);
    if (walkMinimalRepeatableCovers({ ...params, qIdx: qIdx + 1 })) {
      chosen.pop();
      return true;
    }
    chosen.pop();
  }
  return false;
};

const collectRepeatableQualityTools = (params: {
  readonly index: StaticReachabilityIndex;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly hasToolItem: (itemId: string) => boolean;
  readonly cellRepeatablePhysicalCap: (cellId: string, drain: number) => number;
  readonly byTool: Map<string, { readonly accepts: string[]; readonly covered: Set<string> }>;
}): boolean => {
  const { index, quality, level, durationGameSeconds, hasToolItem, cellRepeatablePhysicalCap, byTool } = params;
  const candidates = (index.itemsByQuality.get(quality) ?? []).filter(
    (entry) => entry.level >= level && hasToolItem(entry.item),
  );
  for (const entry of candidates) {
    const slot = index.registry.items.get(entry.item)?.consumableSlot;
    const drain = slot ? slot.drainPerGameHour * durationGameSeconds : 0;
    if (!slot || drain <= 0) {
      return true;
    }
    const validCells = slot.accepts.filter((cId) => cellRepeatablePhysicalCap(cId, drain) >= 1);
    if (validCells.length === 0) {
      continue;
    }
    let rec = byTool.get(entry.item);
    if (!rec) {
      rec = { accepts: validCells, covered: new Set() };
      byTool.set(entry.item, rec);
    }
    rec.covered.add(quality);
  }
  return false;
};

const qualitiesSimultaneouslyRepeatable = (params: {
  readonly index: StaticReachabilityIndex;
  readonly qualities: Readonly<Record<string, number>>;
  readonly durationGameSeconds: number;
  readonly hasFreeStationQuality: (quality: string, level: number) => boolean;
  readonly hasToolItem: (itemId: string) => boolean;
  readonly cellRepeatablePhysicalCap: (cellId: string, drain: number) => number;
}): boolean => {
  const { index, qualities, durationGameSeconds, hasFreeStationQuality, hasToolItem, cellRepeatablePhysicalCap } =
    params;
  const unmet: string[] = [];
  const byTool = new Map<string, { readonly accepts: string[]; readonly covered: Set<string> }>();
  for (const [quality, level] of Object.entries(qualities)) {
    if (hasFreeStationQuality(quality, level)) {
      continue;
    }
    const freeTool = collectRepeatableQualityTools({
      index,
      quality,
      level,
      durationGameSeconds,
      hasToolItem,
      cellRepeatablePhysicalCap,
      byTool,
    });
    if (!freeTool) {
      unmet.push(quality);
    }
  }
  if (unmet.length === 0) {
    return true;
  }
  const tools: RepeatableFuelTool[] = [...byTool.entries()].map(([itemId, rec]) => ({
    itemId,
    accepts: rec.accepts,
    coveredQualities: rec.covered,
  }));
  return walkMinimalRepeatableCovers({
    qIdx: 0,
    unmet,
    tools,
    chosen: [],
    physicalCellCap: (cellId) => cellRepeatablePhysicalCap(cellId, 0),
  });
};

const hasInfiniteChargerForCell = (index: StaticReachabilityIndex, power: PowerEvaluation, cellId: string): boolean =>
  (index.chargersAcceptingCell.get(cellId) ?? []).some(
    (ch) => power.maxCoverGameSecondsByFurniture.get(ch) === Number.POSITIVE_INFINITY,
  );

const cellRepeatablePhysicalCapForState = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly items: ReadonlySet<string>;
  readonly maxConsumableFill: ReadonlyMap<string, number>;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly power: PowerEvaluation;
  readonly cellPhysicalCount?: ((cellId: string) => number) | undefined;
  readonly cellId: string;
  readonly drain: number;
}): number => {
  const {
    index,
    world,
    items,
    maxConsumableFill,
    replenishingFactoryFullCells,
    power,
    cellPhysicalCount,
    cellId,
    drain,
  } = params;
  if (!items.has(cellId) || (maxConsumableFill.get(cellId) ?? 0) < drain) {
    return 0;
  }
  const cDef = index.registry.items.get(cellId)?.consumable;
  if (!cDef || cDef.capacity < drain) {
    return 0;
  }
  if (replenishingCellCoversDrain({ index, world, factoryFullCells: replenishingFactoryFullCells, cellId, drain })) {
    return Number.POSITIVE_INFINITY;
  }
  if (cDef.rechargeable && hasInfiniteChargerForCell(index, power, cellId)) {
    return cellPhysicalCount ? cellPhysicalCount(cellId) : Number.POSITIVE_INFINITY;
  }
  return 0;
};

/**
 * True iff a recipe's non-component operating resources (workstation power, fuelled tool consumables, heat)
 * can support unbounded repeated executions rather than exhausting a finite generator tank or finite cartridge.
 */
export const recipeOperatingResourcesReplenish = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipe: RecipeDef;
  readonly items: ReadonlySet<string>;
  readonly skills: ReadonlyMap<string, number>;
  readonly unpoweredWorkstations: ReadonlySet<string>;
  readonly workstationBonuses: ReadonlyMap<string, number>;
  readonly maxConsumableFill: ReadonlyMap<string, number>;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly power: PowerEvaluation;
  readonly cellPhysicalCount?: ((cellId: string) => number) | undefined;
}): boolean => {
  const {
    index,
    world,
    recipe,
    items,
    skills,
    unpoweredWorkstations,
    workstationBonuses,
    maxConsumableFill,
    replenishingFactoryFullCells,
    power,
    cellPhysicalCount,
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
  return qualitiesSimultaneouslyRepeatable({
    index,
    qualities: recipe.qualities,
    durationGameSeconds,
    hasFreeStationQuality: (quality, level) =>
      qualityReplenishesViaStation({ index, unpoweredWorkstations, power, quality, level }),
    hasToolItem: (itemId) => items.has(itemId),
    cellRepeatablePhysicalCap: (cellId, drain) =>
      cellRepeatablePhysicalCapForState({
        index,
        world,
        items,
        maxConsumableFill,
        replenishingFactoryFullCells,
        power,
        cellPhysicalCount,
        cellId,
        drain,
      }),
  });
};

/**
 * Strict unconditional replenishment check for global replenishing-pool construction:
 * admits ONLY guaranteed direct or already-replenishing items/tools/cells, direct unpowered or
 * unconditionally-infinite machines/chargers, distinct physical cells for simultaneous fuelled tools,
 * and `skills` evaluated at the unconditional repeatable floor.
 */
export const recipeOperatingResourcesUnconditionallyReplenish = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly recipe: RecipeDef;
  readonly skills: ReadonlyMap<string, number>;
  readonly replenishingItems: ReadonlySet<string>;
  readonly replenishingFactoryFullCells: ReadonlySet<string>;
  readonly power: PowerEvaluation;
}): boolean => {
  const { index, world, recipe, skills, replenishingItems, replenishingFactoryFullCells, power } = params;
  if (!heatAvailable(0)) {
    return false;
  }
  const hasUncondTool = (id: string): boolean => {
    if (directUsableToolCount(world, id) >= 1) {
      return true;
    }
    if (!replenishingItems.has(id)) {
      return false;
    }
    if (world.replenishingPristineItems.has(id) || !world.replenishingItems.has(id)) {
      return true;
    }
    return (
      usableToolCopyCount(
        Number.POSITIVE_INFINITY,
        world.directDamagedItemBins.get(id),
        world.directPristineItemCaps.get(id),
      ) >= 1
    );
  };
  const isUncondStation = (fId: string): boolean => {
    const def = index.registry.furniture.get(fId);
    if (!def?.workstation) {
      return false;
    }
    if (!isMachine(def)) {
      return (world.directPlacedFurnitureCounts.get(fId) ?? 0) >= 1;
    }
    return Boolean(power.witnessesByFurniture?.get(fId)?.some((w) => w.isUnconditionalInfinite));
  };
  let bestBonus = 0;
  if (typeof recipe.workstation === 'string') {
    bestBonus = -1;
    for (const fId of index.furnitureByWorkstation.get(recipe.workstation) ?? []) {
      if (isUncondStation(fId)) {
        bestBonus = Math.max(bestBonus, index.registry.furniture.get(fId)!.workstation!.workFactorBonus);
      }
    }
    if (bestBonus < 0) {
      return false;
    }
  }
  const durationGameSeconds = recipeWorkDurationSeconds(index.registry, recipe, skills, bestBonus);
  return qualitiesSimultaneouslyRepeatable({
    index,
    qualities: recipe.qualities,
    durationGameSeconds,
    hasFreeStationQuality: (quality, level) => {
      for (const furnIds of index.furnitureByWorkstation.values()) {
        for (const fId of furnIds) {
          const def = index.registry.furniture.get(fId);
          if (def?.workstation && (def.workstation.qualities[quality] ?? 0) >= level && isUncondStation(fId)) {
            return true;
          }
        }
      }
      return false;
    },
    hasToolItem: hasUncondTool,
    cellRepeatablePhysicalCap: (cId, drain) => {
      const cDef = index.registry.items.get(cId)?.consumable;
      if (!cDef || cDef.capacity < drain) {
        return 0;
      }
      if (
        replenishingCellCoversDrain({
          index,
          world,
          factoryFullCells: replenishingFactoryFullCells,
          cellId: cId,
          drain,
        })
      ) {
        return Number.POSITIVE_INFINITY;
      }
      const directCopies = world.directFiniteItemCaps.get(cId) ?? 0;
      if (directCopies < 1 || !cDef.rechargeable) {
        return 0;
      }
      const hasUncondCharger = (index.chargersAcceptingCell.get(cId) ?? []).some(
        (ch) =>
          (world.directPlacedFurnitureCounts.get(ch) ?? 0) >= 1 &&
          Boolean(power.witnessesByFurniture?.get(ch)?.some((w) => w.isUnconditionalInfinite)),
      );
      return hasUncondCharger ? directCopies : 0;
    },
  });
};

// ---- Shared ResidualWorldPoolSnapshot, SkillClosureView & MutableFinitePool ----

export interface ReplenishingPool {
  readonly items: ReadonlySet<string>;
  readonly pristineItems: ReadonlySet<string>;
  readonly factoryFullCells: ReadonlySet<string>;
  readonly liquids: ReadonlySet<string>;
  readonly pourableLiquids?: ReadonlySet<string> | undefined;
  readonly emptyVessels?: ReadonlySet<string> | undefined;
  readonly serviceableEmptyVessels?: ReadonlySet<string> | undefined;
  readonly craftedSealedFilledVessels?: ReadonlySet<string> | undefined;
}

export interface ResidualWorldPoolSnapshot {
  readonly items: ReadonlyMap<string, number>;
  readonly pristineItems: ReadonlyMap<string, number>;
  readonly liquids: ReadonlyMap<string, number>;
  readonly pourableLiquids?: ReadonlyMap<string, number> | undefined;
  readonly infinitePourableLiquids?: ReadonlySet<string> | undefined;
  readonly vehicleTankLiquids?: ReadonlyMap<string, number> | undefined;
  readonly vehicleTankOverflow?:
    | readonly {
        readonly tankKey: string;
        readonly liquid: string;
        readonly volumeMicrolitres: number;
        readonly remainingCount: number;
      }[]
    | undefined;
  readonly openedVehicleTanks?: ReadonlyMap<string, OpenedVehicleTankState> | undefined;
  readonly sealedFilledVessels?:
    | readonly {
        readonly item: string;
        readonly liquid: string;
        readonly volumeMicrolitres: number;
        readonly remainingCount: number;
      }[]
    | undefined;
  readonly freedSealedEmpty?: ReadonlyMap<string, number> | undefined;
  readonly extraEmptyVessels?: ReadonlyMap<string, number> | undefined;
  readonly extraServiceableEmptyVessels?: ReadonlyMap<string, number> | undefined;
  readonly drainedReplenishingLiquid?: ReadonlyMap<string, number> | undefined;
  readonly usedIgniterCycles?: ReadonlyMap<string, number> | undefined;
  readonly repairedBrokenFilled?: ReadonlySet<string> | undefined;
  readonly recoveredEmbeddedLiquids?: ReadonlySet<string> | undefined;
  readonly lockedDoorFurniture?: ReadonlyMap<string, number> | undefined;
  readonly lockedKeyedDoors?: ReadonlyMap<string, number> | undefined;
  readonly unlockedKeyedDoors?: ReadonlyMap<string, number> | undefined;
  readonly fixedKeyedDoorCaps?: ReadonlyMap<string, number> | undefined;
  readonly removableFurniture: ReadonlyMap<string, number>;
  readonly fixedFurniture: ReadonlyMap<string, number>;
  readonly essentialFurniture: ReadonlyMap<string, number>;
  readonly producedFurniture: ReadonlyMap<string, number>;
  readonly housingSlots: ReadonlyMap<string, number>;
  readonly housingFailBudgets: ReadonlyMap<string, number>;
  readonly housingIntactBudgets: ReadonlyMap<string, number>;
  readonly blocks: ReadonlyMap<string, number>;
  readonly boardings: ReadonlyMap<string, number>;
  readonly vehicleFittings: ReadonlyMap<string, number>;
  readonly actorDamage: ReadonlyMap<string, number>;
  readonly consumableCells: ReadonlyMap<string, readonly ConsumableCellBin[]>;
  readonly powerGenFuel: ReadonlyMap<string, number>;
  readonly powerBatWh: ReadonlyMap<string, number>;
  readonly repairedPowerNodes: ReadonlySet<string>;
  readonly repairedGenFurniture?: ReadonlySet<string> | undefined;
  readonly genOverflowUsed?: ReadonlyMap<string, number> | undefined;
  readonly rolls: ReadonlyMap<string, number>;
  readonly pendingGroupCounts: ReadonlyMap<string, number>;
  readonly committedChoiceCounts: ReadonlyMap<string, number>;
  readonly removedBlockers?: ReadonlyMap<number, number> | undefined;
  readonly unlockedConditionals: ReadonlyMap<number, number>;
  readonly embeddedDonors: readonly {
    readonly item: string;
    readonly remainingCount: number;
    readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
    readonly burnShare: number;
    readonly vesselFill?: EmbeddedDonorVesselFill | undefined;
  }[];
  readonly brokenFilledVessels?:
    | readonly {
        readonly item: string;
        readonly liquid: string;
        readonly volumeMicrolitres: number;
        readonly remainingCount: number;
      }[]
    | undefined;
  readonly damagedItems: ReadonlyMap<
    string,
    readonly {
      readonly count: number;
      readonly condition: number;
      readonly maxCondition?: number | undefined;
      readonly maxInclusive?: boolean | undefined;
      readonly minRepairCondition?: number | undefined;
    }[]
  >;
  readonly damagedFurniture: ReadonlyMap<
    string,
    readonly { readonly count: number; readonly damage: number; readonly durability: number }[]
  >;
  readonly damagedBlocks: ReadonlyMap<
    string,
    readonly { readonly count: number; readonly damage: number; readonly durability: number }[]
  >;
  readonly learnedRecipes: ReadonlySet<string>;
}

export interface SkillClosureView {
  readonly items: ReadonlySet<string>;
  readonly filledLiquids: ReadonlySet<string>;
  readonly cartridges: ReadonlySet<string>;
  readonly craftableEntities: ReadonlySet<string>;
  readonly craftableBlocks: ReadonlySet<string>;
  readonly nonSkillKnowledge: ReadonlySet<string>;
  readonly unconditionalNonSkillKnowledge: ReadonlySet<string>;
  readonly allowBooks: boolean;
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
  readonly housingDamagedItems?: ReadonlyMap<string, number> | undefined;
}

interface PracticeAward {
  readonly role: string;
  readonly amount: number;
  readonly tier: number;
}

interface DamagedItemSlot {
  count: number;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly minRepairCondition?: number | undefined;
}

interface DamagedFurnitureSlot {
  count: number;
  readonly damage: number;
  readonly durability: number;
}

interface DamagedBlockSlot {
  count: number;
  readonly damage: number;
  readonly durability: number;
}

interface EmbeddedDonorPoolEntry {
  readonly item: string;
  remainingCount: number;
  readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly burnShare: number;
  readonly vesselFill?: EmbeddedDonorVesselFill | undefined;
}

interface BrokenFilledVesselPoolEntry {
  readonly item: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  remainingCount: number;
}

interface VehicleTankOverflowPoolEntry {
  readonly tankKey: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  remainingCount: number;
}

interface MutableFinitePool {
  readonly stock: Map<string, number>;
  readonly liquids: Map<string, number>;
  readonly pourableLiquids: Map<string, number>;
  readonly infinitePourableLiquids: Set<string>;
  readonly vehicleTankLiquids: Map<string, number>;
  readonly vehicleTankOverflow: VehicleTankOverflowPoolEntry[];
  readonly openedVehicleTanks: Map<string, OpenedVehicleTankState>;
  readonly sealedFilledVessels: BrokenFilledVesselPoolEntry[];
  readonly freedSealedEmpty: Map<string, number>;
  readonly extraEmptyVessels: Map<string, number>;
  readonly extraServiceableEmptyVessels: Map<string, number>;
  readonly drainedReplenishingLiquid: Map<string, number>;
  readonly usedIgniterCycles: Map<string, { readonly used: number; readonly perCopy: number }>;
  readonly repairedBrokenFilled: Set<string>;
  readonly recoveredEmbeddedLiquids: Set<string>;
  readonly lockedDoorFurniture: Map<string, number>;
  readonly lockedKeyedDoors: Map<string, number>;
  readonly unlockedKeyedDoors: Map<string, number>;
  readonly fixedKeyedDoorCaps: Map<string, number>;
  readonly consumableCells: Map<string, ConsumableCellBin[]>;
  readonly powerGenFuel: Map<string, number>;
  readonly powerBatWh: Map<string, number>;
  readonly repairedPowerNodes: Set<string>;
  readonly repairedGenFurniture: Set<string>;
  readonly genOverflowUsed: Map<string, number>;
  /** Count of committed picks per `(groupId, variantIdx)`, keyed by `${groupId}\0${variantIdx}`. */
  readonly committedChoiceCounts: Map<string, number>;
  readonly removedBlockers: Map<number, number>;
  readonly unlockedConditionals: Map<number, number>;
  readonly damagedItems: Map<string, DamagedItemSlot[]>;
  /** Exact pristine (`condition >= 1`) counts for items that also have an infinite damaged slot. */
  readonly pristineItems: Map<string, number>;
  readonly damagedFurniture: Map<string, DamagedFurnitureSlot[]>;
  readonly damagedBlocks: Map<string, DamagedBlockSlot[]>;
  readonly embeddedDonors: EmbeddedDonorPoolEntry[];
  readonly brokenFilledVessels: BrokenFilledVesselPoolEntry[];
  readonly learnedRecipes: Set<string>;
  readonly dropDamagedOnSpend?: ReadonlySet<string> | undefined;
  readonly serviceConditionItems?: ReadonlySet<string> | undefined;
  readonly world?: WorldSources | undefined;
  readonly replenishing?: ReplenishingPool | undefined;
  readonly trackedExtraEmptyVessels?: ReadonlySet<string> | undefined;
  readonly coneVehicleKeys?: ReadonlySet<string> | undefined;
  readonly coneItems?: ReadonlySet<string> | undefined;
  readonly onTruncated?: (() => void) | undefined;
}

const committedChoiceKey = (groupId: string, variantIdx: number): string => `${groupId}\0${variantIdx}`;

const getCommittedChoiceCount = (pool: MutableFinitePool, groupId: string, variantIdx: number): number =>
  pool.committedChoiceCounts.get(committedChoiceKey(groupId, variantIdx)) ?? 0;

const incCommittedChoiceCount = (pool: MutableFinitePool, groupId: string, variantIdx: number, delta = 1): void => {
  const key = committedChoiceKey(groupId, variantIdx);
  pool.committedChoiceCounts.set(key, (pool.committedChoiceCounts.get(key) ?? 0) + delta);
};

const choiceVariantRemainingCap = (
  pool: MutableFinitePool,
  group: PlacementChoiceGroup | undefined,
  variantIdx: number,
): number => {
  if (!group?.variantCaps) {
    return Number.POSITIVE_INFINITY;
  }
  const cap = group.variantCaps[variantIdx] ?? group.initialCount ?? 1;
  return Math.max(0, cap - getCommittedChoiceCount(pool, group.id, variantIdx));
};

const cloneFinitePool = (pool: MutableFinitePool): MutableFinitePool => ({
  stock: new Map(pool.stock),
  liquids: new Map(pool.liquids),
  pourableLiquids: new Map(pool.pourableLiquids),
  infinitePourableLiquids: new Set(pool.infinitePourableLiquids),
  vehicleTankLiquids: new Map(pool.vehicleTankLiquids),
  vehicleTankOverflow: pool.vehicleTankOverflow.map((e) => ({ ...e })),
  openedVehicleTanks: new Map([...pool.openedVehicleTanks].map(([k, v]) => [k, cloneOpenedVehicleTankState(v)])),
  sealedFilledVessels: pool.sealedFilledVessels.map((b) => ({ ...b })),
  freedSealedEmpty: new Map(pool.freedSealedEmpty),
  extraEmptyVessels: new Map(pool.extraEmptyVessels),
  extraServiceableEmptyVessels: new Map(pool.extraServiceableEmptyVessels),
  drainedReplenishingLiquid: new Map(pool.drainedReplenishingLiquid),
  usedIgniterCycles: new Map([...pool.usedIgniterCycles].map(([k, v]) => [k, { ...v }])),
  repairedBrokenFilled: new Set(pool.repairedBrokenFilled),
  recoveredEmbeddedLiquids: new Set(pool.recoveredEmbeddedLiquids),
  lockedDoorFurniture: new Map(pool.lockedDoorFurniture),
  lockedKeyedDoors: new Map(pool.lockedKeyedDoors),
  unlockedKeyedDoors: new Map(pool.unlockedKeyedDoors),
  fixedKeyedDoorCaps: new Map(pool.fixedKeyedDoorCaps),
  consumableCells: new Map([...pool.consumableCells].map(([k, list]) => [k, list.map((b) => ({ ...b }))])),
  powerGenFuel: new Map(pool.powerGenFuel),
  powerBatWh: new Map(pool.powerBatWh),
  repairedPowerNodes: new Set(pool.repairedPowerNodes),
  repairedGenFurniture: new Set(pool.repairedGenFurniture),
  genOverflowUsed: new Map(pool.genOverflowUsed),
  committedChoiceCounts: new Map(pool.committedChoiceCounts),
  removedBlockers: new Map(pool.removedBlockers),
  unlockedConditionals: new Map(pool.unlockedConditionals),
  damagedItems: new Map([...pool.damagedItems].map(([k, list]) => [k, list.map((s) => ({ ...s }))])),
  pristineItems: new Map(pool.pristineItems),
  damagedFurniture: new Map([...pool.damagedFurniture].map(([k, list]) => [k, list.map((s) => ({ ...s }))])),
  damagedBlocks: new Map([...pool.damagedBlocks].map(([k, list]) => [k, list.map((s) => ({ ...s }))])),
  embeddedDonors: pool.embeddedDonors.map((d) => ({
    ...d,
    liquids: d.liquids,
    ...(d.vesselFill ? { vesselFill: { ...d.vesselFill } } : {}),
  })),
  brokenFilledVessels: pool.brokenFilledVessels.map((b) => ({ ...b })),
  learnedRecipes: new Set(pool.learnedRecipes),
  ...(pool.dropDamagedOnSpend ? { dropDamagedOnSpend: pool.dropDamagedOnSpend } : {}),
  ...(pool.serviceConditionItems ? { serviceConditionItems: pool.serviceConditionItems } : {}),
  ...(pool.world ? { world: pool.world } : {}),
  ...(pool.replenishing ? { replenishing: pool.replenishing } : {}),
  ...(pool.trackedExtraEmptyVessels ? { trackedExtraEmptyVessels: pool.trackedExtraEmptyVessels } : {}),
  ...(pool.coneVehicleKeys ? { coneVehicleKeys: pool.coneVehicleKeys } : {}),
  ...(pool.coneItems ? { coneItems: pool.coneItems } : {}),
  ...(pool.onTruncated ? { onTruncated: pool.onTruncated } : {}),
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

const formatCondNum = (n: number): string => (Object.is(n, -0) ? '0' : String(n));

const poolCellBinCondMin = (b: ConsumableCellBin): number => b.condition ?? 1;

const poolCellBinCondMax = (b: ConsumableCellBin): number => b.maxCondition ?? b.condition ?? 1;

const poolCellBinCondMaxInclusive = (b: ConsumableCellBin): boolean => b.maxInclusive !== false;

const poolCellBinIsPristine = (b: ConsumableCellBin): boolean =>
  poolCellBinCondMin(b) >= 1 && poolCellBinCondMaxInclusive(b);

const poolCellBinCondFields = (
  condition?: number,
  maxCondition?: number,
  maxInclusive?: boolean,
  conditionSupport?: ConditionSupport,
): {
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
} => {
  const maxInc = maxInclusive !== false;
  if (condition === undefined || (condition >= 1 && maxInc)) {
    return {};
  }
  const hi = maxCondition === undefined ? condition : Math.max(condition, maxCondition);
  const normSup = normalizeConditionSupport(condition, hi, maxInc, conditionSupport);
  return {
    condition,
    ...(hi === condition ? {} : { maxCondition: hi }),
    ...(maxInc ? {} : { maxInclusive: false }),
    ...(normSup ? { conditionSupport: normSup } : {}),
  };
};

const poolCellBinCondMatches = (params: {
  readonly bin: ConsumableCellBin;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}): boolean => {
  const { bin: b, condition, maxCondition, maxInclusive, conditionSupport } = params;
  const tMin = condition ?? 1;
  const tMax = maxCondition === undefined ? tMin : Math.max(tMin, maxCondition);
  const tInc = maxInclusive !== false;
  const normSup = normalizeConditionSupport(tMin, tMax, tInc, conditionSupport);
  return (
    poolCellBinCondMin(b) === tMin &&
    poolCellBinCondMax(b) === tMax &&
    poolCellBinCondMaxInclusive(b) === tInc &&
    conditionSupportEquals(b.conditionSupport, normSup)
  );
};

const poolCellBinChargeKey = (bin: ConsumableCellBin): string =>
  bin.energyMicrojoules === undefined ? `${bin.charge}` : `e${bin.energyMicrojoules}`;

const poolCellBinCondKey = (bin: ConsumableCellBin): string => {
  if (poolCellBinIsPristine(bin)) {
    return '';
  }
  const lo = poolCellBinCondMin(bin);
  const hi = poolCellBinCondMax(bin);
  const close = poolCellBinCondMaxInclusive(bin) ? '' : ')';
  const sup = formatConditionSupportTag(bin.conditionSupport);
  return lo === hi
    ? `@${formatCondNum(lo)}${close}${sup}`
    : `@${formatCondNum(lo)}..${formatCondNum(hi)}${close}${sup}`;
};

const poolCellBinIdentityKey = (bin: ConsumableCellBin): string =>
  `${poolCellBinChargeKey(bin)}${poolCellBinCondKey(bin)}`;

const poolCellBinCovers = (registry: Registry, cId: string, bin: ConsumableCellBin, drain: number): boolean => {
  if (bin.count <= 0) {
    return false;
  }
  if (drain <= 0) {
    return true;
  }
  if (bin.energyMicrojoules !== undefined) {
    return batteryMicrojoulesCovers(registry, cId, bin.energyMicrojoules, drain);
  }
  return bin.charge >= drain;
};

const addBoundedBinCount = (current: number, delta: number): number =>
  current === Number.POSITIVE_INFINITY || delta === Number.POSITIVE_INFINITY
    ? Number.POSITIVE_INFINITY
    : Math.min(MAX_FINITE_STOCK, current + delta);

const upsertConsumableCellBinEntry = (params: {
  readonly map: Map<string, ConsumableCellBin[]>;
  readonly itemId: string;
  readonly count: number;
  readonly entry: ConsumableCellBin;
  readonly matches: (b: ConsumableCellBin) => boolean;
}): void => {
  const { map, itemId, count, entry, matches } = params;
  let list = map.get(itemId);
  if (!list) {
    list = [];
    map.set(itemId, list);
  }
  const existing = list.find(matches);
  if (existing) {
    existing.count = addBoundedBinCount(existing.count, count);
    return;
  }
  list.push(entry);
  list.sort(
    (a, b) =>
      compareCellBinCharge(b, a) ||
      poolCellBinCondMax(b) - poolCellBinCondMax(a) ||
      Number(poolCellBinCondMaxInclusive(b)) - Number(poolCellBinCondMaxInclusive(a)) ||
      poolCellBinCondMin(b) - poolCellBinCondMin(a),
  );
};

const poolCellBinsEqual = (a: readonly ConsumableCellBin[], b: readonly ConsumableCellBin[]): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const ba = a[i]!;
    const bb = b[i]!;
    if (ba.count !== bb.count || poolCellBinIdentityKey(ba) !== poolCellBinIdentityKey(bb)) {
      return false;
    }
  }
  return true;
};

const topUpPoolCellBinsPreservingCondition = (
  bins: readonly ConsumableCellBin[],
  count: number,
  cap: number,
  capEnergy: number,
): ConsumableCellBin[] => {
  const nextMap = new Map<string, ConsumableCellBin[]>();
  let tracked = 0;
  let hasInfPristine = false;
  for (const bin of bins) {
    if (bin.count <= 0) {
      continue;
    }
    tracked = addBoundedBinCount(tracked, bin.count);
    const condFields = poolCellBinCondFields(bin.condition, bin.maxCondition, bin.maxInclusive, bin.conditionSupport);
    if (bin.count === Number.POSITIVE_INFINITY && poolCellBinIsPristine(bin)) {
      hasInfPristine = true;
    }
    upsertConsumableCellBinEntry({
      map: nextMap,
      itemId: '_',
      count: bin.count,
      entry: { count: bin.count, charge: cap, energyMicrojoules: capEnergy, ...condFields },
      matches: (existing) =>
        existing.energyMicrojoules === capEnergy &&
        poolCellBinCondMatches({
          bin: existing,
          condition: condFields.condition,
          maxCondition: condFields.maxCondition,
          maxInclusive: condFields.maxInclusive,
          conditionSupport: condFields.conditionSupport,
        }),
    });
  }
  if (count === Number.POSITIVE_INFINITY) {
    if (!hasInfPristine) {
      upsertConsumableCellBinEntry({
        map: nextMap,
        itemId: '_',
        count: Number.POSITIVE_INFINITY,
        entry: { count: Number.POSITIVE_INFINITY, charge: cap, energyMicrojoules: capEnergy },
        matches: (existing) => existing.energyMicrojoules === capEnergy && poolCellBinIsPristine(existing),
      });
    }
  } else {
    const untracked = tracked === Number.POSITIVE_INFINITY ? 0 : Math.max(0, count - tracked);
    if (untracked > 0) {
      upsertConsumableCellBinEntry({
        map: nextMap,
        itemId: '_',
        count: untracked,
        entry: { count: untracked, charge: cap, energyMicrojoules: capEnergy },
        matches: (existing) => existing.energyMicrojoules === capEnergy && poolCellBinIsPristine(existing),
      });
    }
  }
  return nextMap.get('_') ?? [];
};

const addConsumableCellBin = (params: {
  readonly map: Map<string, ConsumableCellBin[]>;
  readonly itemId: string;
  readonly count: number;
  readonly charge: number;
  readonly energyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly keepZero: boolean;
}): void => {
  const {
    map,
    itemId,
    count,
    charge,
    energyMicrojoules,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    keepZero,
  } = params;
  if (count <= 0) {
    return;
  }
  const condFields = poolCellBinCondFields(condition, maxCondition, maxInclusive, conditionSupport);
  if (energyMicrojoules !== undefined) {
    const normalizedEnergy = Math.max(0, Math.floor(energyMicrojoules));
    if (!keepZero && normalizedEnergy <= 0) {
      return;
    }
    upsertConsumableCellBinEntry({
      map,
      itemId,
      count,
      entry: {
        count,
        charge: normalizedEnergy === 0 ? 0 : Math.max(0, charge),
        energyMicrojoules: normalizedEnergy,
        ...condFields,
      },
      matches: (b) =>
        b.energyMicrojoules === normalizedEnergy &&
        poolCellBinCondMatches({ bin: b, condition, maxCondition, maxInclusive, conditionSupport }),
    });
    return;
  }
  if (!keepZero && charge <= 0) {
    return;
  }
  const c = Math.max(0, charge);
  upsertConsumableCellBinEntry({
    map,
    itemId,
    count,
    entry: { count, charge: c, ...condFields },
    matches: (b) =>
      b.energyMicrojoules === undefined &&
      b.charge === c &&
      poolCellBinCondMatches({ bin: b, condition, maxCondition, maxInclusive, conditionSupport }),
  });
};

const sumBinCounts = (list: readonly { readonly count: number }[]): number => {
  let total = 0;
  for (const entry of list) {
    if (entry.count === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += entry.count;
  }
  return total;
};

const trimCountExcess = (
  current: number,
  excess: number,
  stock: number,
): { readonly next: number; readonly remainingExcess: number } => {
  if (current === Number.POSITIVE_INFINITY) {
    return { next: stock, remainingExcess: 0 };
  }
  if (current <= excess) {
    return { next: 0, remainingExcess: excess - current };
  }
  return { next: current - excess, remainingExcess: 0 };
};

const clampCountedBinsToStock = <T extends { count: number }>(
  list: T[],
  stock: number,
  sortBeforeTrim?: (a: T, b: T) => number,
): T[] | undefined => {
  const total = sumBinCounts(list);
  if (total <= stock) {
    return undefined;
  }
  if (sortBeforeTrim) {
    list.sort(sortBeforeTrim);
  }
  let excess = total === Number.POSITIVE_INFINITY ? MAX_FINITE_STOCK : total - stock;
  for (let i = list.length - 1; i >= 0 && excess > 0; i -= 1) {
    const entry = list[i]!;
    const trimmed = trimCountExcess(entry.count, excess, stock);
    entry.count = trimmed.next;
    excess = trimmed.remainingExcess;
  }
  return list.filter((b) => b.count > 0);
};

const clampConsumableCellsToStock = (pool: MutableFinitePool, itemId: string): void => {
  const list = pool.consumableCells.get(itemId);
  const stock = pool.stock.get(itemId) ?? 0;
  if (!list || stock === Number.POSITIVE_INFINITY) {
    return;
  }
  // Player spends lowest-charge cells first when an item is consumed as a recipe/recovery input.
  const kept = clampCountedBinsToStock(list, stock);
  if (!kept) {
    return;
  }
  if (kept.length === 0) {
    pool.consumableCells.delete(itemId);
  } else {
    pool.consumableCells.set(itemId, kept);
  }
};

const clampDamagedItemsToStock = (pool: MutableFinitePool, itemId: string): void => {
  const list = pool.damagedItems.get(itemId);
  const stock = pool.stock.get(itemId) ?? 0;
  if (!list || stock === Number.POSITIVE_INFINITY) {
    return;
  }
  // Drop highest-condition (least damaged) slots first when physical stock falls below damaged slot count.
  const kept = clampCountedBinsToStock(list, stock, (a, b) => a.condition - b.condition);
  if (!kept) {
    return;
  }
  if (kept.length === 0) {
    pool.damagedItems.delete(itemId);
  } else {
    pool.damagedItems.set(itemId, kept);
  }
};

const sumEmbeddedDonorCounts = (donors: readonly EmbeddedDonorPoolEntry[], itemId: string): number => {
  let total = 0;
  for (const d of donors) {
    if (d.item === itemId && d.remainingCount > 0) {
      if (d.remainingCount === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
      total += d.remainingCount;
    }
  }
  return total;
};

const clampEmbeddedDonorsToStock = (pool: MutableFinitePool, itemId: string): void => {
  const stock = pool.stock.get(itemId) ?? 0;
  if (stock === Number.POSITIVE_INFINITY) {
    return;
  }
  const total = sumEmbeddedDonorCounts(pool.embeddedDonors, itemId);
  if (total <= stock) {
    return;
  }
  let excess = total === Number.POSITIVE_INFINITY ? MAX_FINITE_STOCK : total - stock;
  for (let i = pool.embeddedDonors.length - 1; i >= 0 && excess > 0; i -= 1) {
    const d = pool.embeddedDonors[i]!;
    if (d.item !== itemId || d.remainingCount <= 0) {
      continue;
    }
    const trimmed = trimCountExcess(d.remainingCount, excess, stock);
    d.remainingCount = trimmed.next;
    excess = trimmed.remainingExcess;
  }
};

const countBrokenPoolItemCopies = (pool: MutableFinitePool, itemId: string): number => {
  const stock = pool.stock.get(itemId) ?? 0;
  if (stock <= 0) {
    return 0;
  }
  let broken = 0;
  for (const s of pool.damagedItems.get(itemId) ?? []) {
    if (s.count > 0 && s.condition <= 0) {
      if (s.count === Number.POSITIVE_INFINITY) {
        return stock;
      }
      broken = Math.min(MAX_FINITE_STOCK, broken + s.count);
    }
  }
  return Math.min(stock, broken);
};

const sumBrokenFilledVesselCount = (pool: MutableFinitePool, itemId: string): number => {
  let total = 0;
  for (const bfv of pool.brokenFilledVessels) {
    if (bfv.item === itemId && bfv.remainingCount > 0) {
      total =
        total === Number.POSITIVE_INFINITY || bfv.remainingCount === Number.POSITIVE_INFINITY
          ? Number.POSITIVE_INFINITY
          : total + bfv.remainingCount;
    }
  }
  return total;
};

const clampBrokenFilledVesselsToPool = (pool: MutableFinitePool, itemId: string): void => {
  if (pool.brokenFilledVessels.length === 0) {
    return;
  }
  const brokenCap = countBrokenPoolItemCopies(pool, itemId);
  if (brokenCap === Number.POSITIVE_INFINITY) {
    return;
  }
  const total = sumBrokenFilledVesselCount(pool, itemId);
  if (total <= brokenCap) {
    return;
  }
  let excess = total === Number.POSITIVE_INFINITY ? MAX_FINITE_STOCK : total - brokenCap;
  for (let i = pool.brokenFilledVessels.length - 1; i >= 0 && excess > 0; i -= 1) {
    const bfv = pool.brokenFilledVessels[i]!;
    if (bfv.item !== itemId || bfv.remainingCount <= 0) {
      continue;
    }
    const trimmed = trimCountExcess(bfv.remainingCount, excess, brokenCap);
    bfv.remainingCount = trimmed.next;
    excess = trimmed.remainingExcess;
  }
};

const slotUpperCondition = (slot: DamagedItemSlot): number => slot.maxCondition ?? slot.condition;

const slotMaxInclusive = (slot: DamagedItemSlot): boolean => slot.maxInclusive !== false;

const damagedSlotMatches = (params: {
  readonly slot: DamagedItemSlot;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly minRepairCondition?: number | undefined;
}): boolean => {
  const {
    slot,
    condition: cond,
    maxCondition: maxCond,
    maxInclusive: maxInc = true,
    conditionSupport,
    minRepairCondition,
  } = params;
  const targetMax = maxCond ?? cond;
  const normSup = normalizeConditionSupport(cond, targetMax, maxInc, conditionSupport);
  const slotRepair = slot.minRepairCondition ?? slot.condition;
  const targetRepair = minRepairCondition ?? cond;
  return (
    slot.condition === cond &&
    slotUpperCondition(slot) === targetMax &&
    slotMaxInclusive(slot) === maxInc &&
    conditionSupportEquals(slot.conditionSupport, normSup) &&
    slotRepair === targetRepair
  );
};

const formatDamagedItemSlot = (slot: DamagedItemSlot): string => {
  const close = slotMaxInclusive(slot) ? '' : ')';
  const sup = formatConditionSupportTag(slot.conditionSupport);
  const rep = slot.minRepairCondition === undefined ? '' : `!${formatCondNum(slot.minRepairCondition)}`;
  return slot.maxCondition !== undefined && slot.maxCondition !== slot.condition
    ? `${formatCondNum(slot.condition)}..${formatCondNum(slot.maxCondition)}${close}${sup}${rep}:${slot.count}`
    : `${formatCondNum(slot.condition)}${close}${sup}${rep}:${slot.count}`;
};

const repairedPoolConditionBounds = (params: {
  readonly low: number;
  readonly high: number;
  readonly maxInc: boolean;
  readonly support?: ConditionSupport | undefined;
  readonly ceiling: number;
  readonly gain: number;
}): {
  readonly nextLow: number;
  readonly nextHigh: number;
  readonly nextInc: boolean;
  readonly nextSupport?: ConditionSupport | undefined;
} => repairedConditionSupportBounds(params);

const damagedSlotCanImproveUpper = (slot: DamagedItemSlot, ceiling: number): boolean => {
  const hi = slotUpperCondition(slot);
  return hi < ceiling || (hi === ceiling && !slotMaxInclusive(slot));
};

const decrementMatchingPoolDamagedSlot = (params: {
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly count: number;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}): void => {
  const { pool, itemId, count, condition, maxCondition, maxInclusive = true, conditionSupport } = params;
  const list = pool.damagedItems.get(itemId);
  if (!list || count <= 0) {
    return;
  }
  const match = list.find(
    (s) => s.count > 0 && damagedSlotMatches({ slot: s, condition, maxCondition, maxInclusive, conditionSupport }),
  );
  if (!match || match.count === Number.POSITIVE_INFINITY) {
    return;
  }
  match.count = Math.max(0, match.count - count);
  if (match.count <= 0) {
    const kept = list.filter((s) => s.count > 0);
    if (kept.length === 0) {
      pool.damagedItems.delete(itemId);
    } else {
      pool.damagedItems.set(itemId, kept);
    }
  }
};

const comparePoolCellBinsForSpend = (a: ConsumableCellBin, b: ConsumableCellBin, dropDamagedFirst: boolean): number => {
  const chDiff = compareCellBinCharge(a, b);
  if (chDiff !== 0) {
    return chDiff;
  }
  const incDiff = Number(poolCellBinCondMaxInclusive(a)) - Number(poolCellBinCondMaxInclusive(b));
  if (dropDamagedFirst) {
    return poolCellBinCondMax(a) - poolCellBinCondMax(b) || incDiff || poolCellBinCondMin(a) - poolCellBinCondMin(b);
  }
  return poolCellBinCondMin(b) - poolCellBinCondMin(a) || poolCellBinCondMax(a) - poolCellBinCondMax(b) || incDiff;
};

const spendPoolConsumableCellsInLockstep = (pool: MutableFinitePool, itemId: string, amount: number): boolean => {
  const list = pool.consumableCells.get(itemId);
  if (!list || list.length === 0 || amount <= 0 || amount === Number.POSITIVE_INFINITY) {
    return false;
  }
  const dropDamagedFirst = Boolean(pool.dropDamagedOnSpend?.has(itemId));
  const ordered = [...list].sort((a, b) => comparePoolCellBinsForSpend(a, b, dropDamagedFirst));
  let rem = amount;
  for (const bin of ordered) {
    if (rem <= 0) {
      break;
    }
    if (bin.count === Number.POSITIVE_INFINITY) {
      rem = 0;
      break;
    }
    const take = Math.min(bin.count, rem);
    bin.count -= take;
    rem -= take;
    if (!poolCellBinIsPristine(bin)) {
      decrementMatchingPoolDamagedSlot({
        pool,
        itemId,
        count: take,
        condition: poolCellBinCondMin(bin),
        maxCondition: bin.maxCondition,
        maxInclusive: poolCellBinCondMaxInclusive(bin),
        conditionSupport: bin.conditionSupport,
      });
    }
  }
  const kept = list.filter((b) => b.count > 0);
  if (kept.length === 0) {
    pool.consumableCells.delete(itemId);
  } else {
    pool.consumableCells.set(itemId, kept);
  }
  return true;
};

const computeDroppableBrokenCopies = (pool: MutableFinitePool, itemId: string): number => {
  const minBroken = sumBrokenFilledVesselCount(pool, itemId);
  if (minBroken <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  const totalBroken = countBrokenPoolItemCopies(pool, itemId);
  if (totalBroken === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(0, totalBroken - minBroken);
};

const dropFromDamagedItemSlot = (slot: DamagedItemSlot, budget: { rem: number; droppableBroken: number }): void => {
  const isBroken = slot.condition <= 0;
  if (isBroken && budget.droppableBroken <= 0) {
    return;
  }
  if (slot.count === Number.POSITIVE_INFINITY) {
    if (isBroken && budget.droppableBroken !== Number.POSITIVE_INFINITY) {
      budget.rem -= budget.droppableBroken;
      budget.droppableBroken = 0;
      return;
    }
    budget.rem = 0;
    return;
  }
  const cap = isBroken ? Math.min(slot.count, budget.droppableBroken) : slot.count;
  const take = Math.min(cap, budget.rem);
  slot.count -= take;
  budget.rem -= take;
  if (isBroken && budget.droppableBroken !== Number.POSITIVE_INFINITY) {
    budget.droppableBroken -= take;
  }
};

const dropLowestConditionPoolDamagedSlots = (pool: MutableFinitePool, itemId: string, amount: number): void => {
  const list = pool.damagedItems.get(itemId);
  if (!list || list.length === 0 || amount <= 0 || amount === Number.POSITIVE_INFINITY) {
    return;
  }
  list.sort((a, b) => slotUpperCondition(a) - slotUpperCondition(b) || a.condition - b.condition);
  const budget = { rem: amount, droppableBroken: computeDroppableBrokenCopies(pool, itemId) };
  for (const slot of list) {
    if (budget.rem <= 0) {
      break;
    }
    dropFromDamagedItemSlot(slot, budget);
  }
  const kept = list.filter((s) => s.count > 0);
  if (kept.length === 0) {
    pool.damagedItems.delete(itemId);
  } else {
    pool.damagedItems.set(itemId, kept);
  }
};

const spendPoolItemUnclamped = (pool: MutableFinitePool, itemId: string, amount: number): boolean => {
  const prevStock = pool.stock.get(itemId) ?? 0;
  if (!spendStock(pool.stock, itemId, amount)) {
    return false;
  }
  if (prevStock !== Number.POSITIVE_INFINITY) {
    clampEmbeddedDonorsToStock(pool, itemId);
  }
  clampBrokenFilledVesselsToPool(pool, itemId);
  return true;
};

const spendPoolItem = (
  pool: MutableFinitePool,
  itemId: string,
  amount: number,
  skipDropDamagedPreference = false,
): boolean => {
  const prevStock = pool.stock.get(itemId) ?? 0;
  if (!spendStock(pool.stock, itemId, amount)) {
    return false;
  }
  if (prevStock === Number.POSITIVE_INFINITY) {
    return true;
  }
  const usedIg = pool.usedIgniterCycles.get(itemId);
  if (usedIg && amount > 0) {
    const nextUsed = Math.max(0, usedIg.used - amount * usedIg.perCopy);
    if (nextUsed <= 0) {
      pool.usedIgniterCycles.delete(itemId);
    } else {
      pool.usedIgniterCycles.set(itemId, { used: nextUsed, perCopy: usedIg.perCopy });
    }
  }
  if (spendPoolConsumableCellsInLockstep(pool, itemId, amount)) {
    clampConsumableCellsToStock(pool, itemId);
    clampDamagedItemsToStock(pool, itemId);
    clampEmbeddedDonorsToStock(pool, itemId);
    clampBrokenFilledVesselsToPool(pool, itemId);
    return true;
  }
  if (!skipDropDamagedPreference && pool.dropDamagedOnSpend?.has(itemId)) {
    dropLowestConditionPoolDamagedSlots(pool, itemId, amount);
  }
  clampConsumableCellsToStock(pool, itemId);
  clampDamagedItemsToStock(pool, itemId);
  clampEmbeddedDonorsToStock(pool, itemId);
  clampBrokenFilledVesselsToPool(pool, itemId);
  return true;
};

const clampDamagedFurnitureToStock = (pool: MutableFinitePool, furnitureId: string): void => {
  const list = pool.damagedFurniture.get(furnitureId);
  if (!list) {
    return;
  }
  const stock = poolFurnitureCount(pool, furnitureId);
  if (stock === Number.POSITIVE_INFINITY) {
    return;
  }
  let total = 0;
  for (const s of list) {
    total += s.count;
  }
  if (total <= stock) {
    return;
  }
  list.sort((a, b) => b.damage - a.damage);
  let excess = total - stock;
  for (let i = list.length - 1; i >= 0 && excess > 0; i -= 1) {
    const s = list[i]!;
    if (s.count <= excess) {
      excess -= s.count;
      s.count = 0;
    } else {
      s.count -= excess;
      excess = 0;
    }
  }
  const kept = list.filter((s) => s.count > 0);
  if (kept.length === 0) {
    pool.damagedFurniture.delete(furnitureId);
  } else {
    pool.damagedFurniture.set(furnitureId, kept);
  }
};

const spendPoolFurniture = (pool: MutableFinitePool, prefix: string, furnitureId: string, amount: number): boolean => {
  if (!spendStock(pool.stock, `${prefix}${furnitureId}`, amount)) {
    return false;
  }
  const have = poolFurnitureCount(pool, furnitureId);
  const prodKey = `${PROD_FURN_PREFIX}${furnitureId}`;
  const prod = pool.stock.get(prodKey) ?? 0;
  if (prod > have) {
    if (have <= 0) {
      pool.stock.delete(prodKey);
    } else {
      pool.stock.set(prodKey, have);
    }
  }
  clampDamagedFurnitureToStock(pool, furnitureId);
  return true;
};

interface DamagedItemSlotInput {
  readonly count: number;
  readonly condition: number;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly minRepairCondition?: number | undefined;
}

const makeDamagedItemSlot = (params: {
  readonly count: number;
  readonly condition: number;
  readonly maxCondition: number | undefined;
  readonly maxInc: boolean;
  readonly normSup: ConditionSupport | undefined;
  readonly minRepairCondition: number | undefined;
}): DamagedItemSlot => {
  const { count, condition, maxCondition, maxInc, normSup, minRepairCondition } = params;
  const keepRepair = minRepairCondition !== undefined && minRepairCondition > condition;
  return {
    count,
    condition,
    ...(maxCondition !== undefined && maxCondition !== condition ? { maxCondition } : {}),
    ...(maxInc ? {} : { maxInclusive: false }),
    ...(normSup ? { conditionSupport: normSup } : {}),
    ...(keepRepair ? { minRepairCondition } : {}),
  };
};

const addDamagedItemSlot = (map: Map<string, DamagedItemSlot[]>, itemId: string, entry: DamagedItemSlotInput) => {
  const { count, condition, maxCondition, conditionSupport, minRepairCondition } = entry;
  const maxInc = entry.maxInclusive !== false;
  if (count <= 0 || (condition >= 1 && maxInc)) {
    return;
  }
  const mc = maxCondition === undefined ? undefined : Math.max(condition, maxCondition);
  const normSup = normalizeConditionSupport(condition, mc ?? condition, maxInc, conditionSupport);
  const keepRepair =
    minRepairCondition !== undefined && minRepairCondition > condition ? minRepairCondition : undefined;
  let list = map.get(itemId);
  if (!list) {
    list = [];
    map.set(itemId, list);
  }
  const existing = list.find((s) =>
    damagedSlotMatches({
      slot: s,
      condition,
      maxCondition: mc,
      maxInclusive: maxInc,
      conditionSupport: normSup,
      minRepairCondition: keepRepair,
    }),
  );
  if (existing) {
    existing.count = addBoundedBinCount(existing.count, count);
  } else {
    list.push(
      makeDamagedItemSlot({
        count,
        condition,
        maxCondition: mc,
        maxInc,
        normSup,
        minRepairCondition: keepRepair,
      }),
    );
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
  const d = canonNum(damage);
  let list = map.get(furnitureId);
  if (!list) {
    list = [];
    map.set(furnitureId, list);
  }
  const existing = list.find((s) => Math.abs(s.damage - d) <= EPSILON && s.durability === durability);
  if (existing) {
    existing.count = Math.min(MAX_FINITE_STOCK, existing.count + count);
  } else {
    list.push({ count, damage: d, durability });
  }
};

const addDamagedBlockSlot = (params: {
  readonly map: Map<string, DamagedBlockSlot[]>;
  readonly blockId: string;
  readonly count: number;
  readonly damage: number;
  readonly durability: number;
}): void => {
  const { map, blockId, count, damage, durability } = params;
  if (count <= 0 || damage <= EPSILON || damage >= durability - EPSILON) {
    return;
  }
  const d = canonNum(damage);
  let list = map.get(blockId);
  if (!list) {
    list = [];
    map.set(blockId, list);
  }
  const existing = list.find((s) => Math.abs(s.damage - d) <= EPSILON && s.durability === durability);
  if (existing) {
    existing.count = Math.min(MAX_FINITE_STOCK, existing.count + count);
  } else {
    list.push({ count, damage: d, durability });
  }
};

const poolFurnitureCount = (pool: MutableFinitePool, furnitureId: string): number =>
  (pool.stock.get(`${FURN_REM_PREFIX}${furnitureId}`) ?? 0) +
  (pool.stock.get(`${FURN_FIXED_PREFIX}${furnitureId}`) ?? 0) +
  (pool.stock.get(`${FURN_ESS_PREFIX}${furnitureId}`) ?? 0);

const poolSurvivingPowerFurnCount = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  furnitureId: string,
): number => {
  const requires = index.registry.furniture.get(furnitureId)?.power?.requires;
  if (!requires || requires.length === 0 || !index.partBlueprintByFurniture.has(furnitureId)) {
    return poolFurnitureCount(pool, furnitureId);
  }
  const ess = pool.stock.get(`${FURN_ESS_PREFIX}${furnitureId}`) ?? 0;
  const destPlaced =
    (pool.stock.get(`${FURN_REM_PREFIX}${furnitureId}`) ?? 0) +
    (pool.stock.get(`${FURN_FIXED_PREFIX}${furnitureId}`) ?? 0);
  if (destPlaced <= 0) {
    return ess;
  }
  const prod = pool.stock.get(`${PROD_FURN_PREFIX}${furnitureId}`) ?? 0;
  const craftedSurviving = Math.min(destPlaced, prod);
  const placedDest = destPlaced - craftedSurviving;
  let minSlot = placedDest;
  for (const req of requires) {
    const have = pool.stock.get(`${SLOT_PREFIX}${furnitureId}:${req.slot}`) ?? 0;
    if (have < minSlot) {
      minSlot = have;
    }
  }
  return ess + craftedSurviving + minSlot;
};

const poolCableCount = (index: StaticReachabilityIndex, pool: MutableFinitePool): number => {
  let total = 0;
  for (const cableId of index.cableItems) {
    const c = pool.stock.get(cableId) ?? 0;
    if (c === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += c;
  }
  return total;
};

const witnessesForFurniture = (state: SkillClosureView, furnitureId: string): readonly PowerGridWitness[] =>
  state.power.witnessesByFurniture?.get(furnitureId) ?? [];

const hasUnconditionalInfiniteWitness = (state: SkillClosureView, furnitureId: string): boolean => {
  const list = state.power.witnessesByFurniture?.get(furnitureId);
  if (list && list.length > 0) {
    return list.some((w) => w.isUnconditionalInfinite);
  }
  return state.power.maxCoverGameSecondsByFurniture.get(furnitureId) === Number.POSITIVE_INFINITY;
};

const unrepairedPoolServiceNodes = (
  pool: MutableFinitePool,
  witness: PowerGridWitness,
): readonly PowerWitnessServiceNode[] =>
  witness.requiredServiceNodes.length === 0
    ? []
    : witness.requiredServiceNodes.filter((sn) => !pool.repairedPowerNodes.has(sn.nodeId));

const usablePoolToolCopyCount = (pool: MutableFinitePool, itemId: string): number =>
  usableToolCopyCount(pool.stock.get(itemId) ?? 0, pool.damagedItems.get(itemId), pool.pristineItems.get(itemId));

const addBoundedLiquid = (a: number, b: number): number =>
  a === Number.POSITIVE_INFINITY || b === Number.POSITIVE_INFINITY
    ? Number.POSITIVE_INFINITY
    : Math.min(MAX_LIQUID_STOCK, a + b);

const scalePoolLiquid = (vol: number, count: number): number => {
  if (vol <= EPSILON || count <= 0) {
    return 0;
  }
  if (vol === Number.POSITIVE_INFINITY || count === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.min(MAX_LIQUID_STOCK, vol * count);
};

const sealedPoolLiquidTotal = (pool: MutableFinitePool, liquid: string): number => {
  let total = 0;
  for (const sfv of pool.sealedFilledVessels) {
    if (sfv.liquid === liquid && sfv.remainingCount > 0 && sfv.volumeMicrolitres > EPSILON) {
      total = addBoundedLiquid(total, scalePoolLiquid(sfv.volumeMicrolitres, sfv.remainingCount));
    }
  }
  return total;
};

const syncPoolLiquidKey = (pool: MutableFinitePool, liquid: string): void => {
  const pour = pool.infinitePourableLiquids.has(liquid)
    ? Number.POSITIVE_INFINITY
    : (pool.pourableLiquids.get(liquid) ?? 0);
  const veh = pool.vehicleTankLiquids.get(liquid) ?? 0;
  const sealed = sealedPoolLiquidTotal(pool, liquid);
  const total = addBoundedLiquid(addBoundedLiquid(pour, veh), sealed);
  if (total <= EPSILON) {
    pool.liquids.delete(liquid);
  } else {
    pool.liquids.set(liquid, total);
  }
};

const addPoolPourableLiquid = (pool: MutableFinitePool, liquid: string, delta: number): void => {
  if (delta <= EPSILON) {
    return;
  }
  if (delta === Number.POSITIVE_INFINITY) {
    pool.infinitePourableLiquids.add(liquid);
  } else {
    pool.pourableLiquids.set(liquid, addBoundedLiquid(pool.pourableLiquids.get(liquid) ?? 0, delta));
  }
  syncPoolLiquidKey(pool, liquid);
};

const addPoolVehicleTankLiquid = (pool: MutableFinitePool, liquid: string, delta: number): void => {
  if (delta <= EPSILON) {
    return;
  }
  pool.vehicleTankLiquids.set(liquid, addBoundedLiquid(pool.vehicleTankLiquids.get(liquid) ?? 0, delta));
  syncPoolLiquidKey(pool, liquid);
};

const addPoolVehicleTankOverflowEntry = (pool: MutableFinitePool, entry: VehicleTankOverflowPoolEntry): void => {
  if (entry.remainingCount <= 0 || entry.volumeMicrolitres <= EPSILON) {
    return;
  }
  const existing = pool.vehicleTankOverflow.find(
    (e) =>
      e.tankKey === entry.tankKey &&
      e.liquid === entry.liquid &&
      Math.abs(e.volumeMicrolitres - entry.volumeMicrolitres) <= EPSILON,
  );
  if (existing) {
    existing.remainingCount = addBoundedBinCount(existing.remainingCount, entry.remainingCount);
  } else {
    pool.vehicleTankOverflow.push({ ...entry });
  }
};

const compactPoolVehicleTankOverflow = (pool: MutableFinitePool): void => {
  let write = 0;
  for (const e of pool.vehicleTankOverflow) {
    if (e.remainingCount > 0 && e.volumeMicrolitres > EPSILON) {
      pool.vehicleTankOverflow[write] = e;
      write += 1;
    }
  }
  pool.vehicleTankOverflow.length = write;
};

const minBoundedPoolCopies = (a: number, b: number): number => {
  if (a === Number.POSITIVE_INFINITY) {
    return b;
  }
  return b === Number.POSITIVE_INFINITY ? a : Math.min(a, b);
};

const decrementBoundedPoolCount = (entry: { remainingCount: number }, count: number): void => {
  if (entry.remainingCount !== Number.POSITIVE_INFINITY) {
    entry.remainingCount -= count;
  }
};

const debitSinglePoolVehicleTankOverflowEntry = (
  e: VehicleTankOverflowPoolEntry,
  rem: number,
  maxCopies: number,
  splitAdds: VehicleTankOverflowPoolEntry[],
): { readonly nextRem: number; readonly copiesUsed: number } => {
  if (maxCopies <= 0 || e.remainingCount <= 0 || rem <= EPSILON) {
    return { nextRem: rem, copiesUsed: 0 };
  }
  const avail = minBoundedPoolCopies(e.remainingCount, maxCopies);
  if (avail === Number.POSITIVE_INFINITY) {
    return { nextRem: 0, copiesUsed: 0 };
  }
  let nextRem = rem;
  const fullCopies = Math.min(avail, Math.floor((nextRem + EPSILON) / e.volumeMicrolitres));
  let copiesUsed = 0;
  if (fullCopies > 0) {
    decrementBoundedPoolCount(e, fullCopies);
    copiesUsed += fullCopies;
    nextRem = Math.max(0, nextRem - fullCopies * e.volumeMicrolitres);
  }
  if (nextRem > EPSILON && avail - copiesUsed > 0) {
    decrementBoundedPoolCount(e, 1);
    const leftVol = Math.max(0, e.volumeMicrolitres - nextRem);
    if (leftVol > EPSILON) {
      splitAdds.push({ tankKey: e.tankKey, liquid: e.liquid, volumeMicrolitres: leftVol, remainingCount: 1 });
    }
    return { nextRem: 0, copiesUsed: copiesUsed + 1 };
  }
  return { nextRem, copiesUsed };
};

const poolVehicleTankKeySpecificity = (
  registry: Registry,
  world: WorldSources | undefined,
  tankKey: string,
): number => {
  if (!world) {
    return 1;
  }
  const sep = tankKey.indexOf(':');
  if (sep <= 0) {
    return 1;
  }
  const vIdx = Number(tankKey.slice(0, sep));
  const fitId = tankKey.slice(sep + 1);
  const veh = world.vehicles[vIdx];
  if (!veh) {
    return 1;
  }
  const partId =
    veh.outcomePlan?.find((f) => f.id === fitId)?.part ??
    registry.vehicleBlueprints.get(veh.blueprint)?.fittings.find((f) => f.id === fitId)?.part;
  const vessel = partId === undefined ? undefined : registry.items.get(partId)?.vessel;
  if (!vessel) {
    return 1;
  }
  return vessel.accepts === 'any' ? Number.POSITIVE_INFINITY : vessel.accepts.length;
};

const orderPoolTankEntriesForAccessibleDebit = (
  entries: VehicleTankOverflowPoolEntry[],
  accessibleCopies: number,
  remNeed: number,
): VehicleTankOverflowPoolEntry[] => {
  const asc = [...entries].sort((a, b) => {
    if (Math.abs(a.volumeMicrolitres - b.volumeMicrolitres) > EPSILON) {
      return a.volumeMicrolitres - b.volumeMicrolitres;
    }
    const aInf = a.remainingCount === Number.POSITIVE_INFINITY ? 1 : 0;
    const bInf = b.remainingCount === Number.POSITIVE_INFINITY ? 1 : 0;
    return aInf - bInf;
  });
  if (accessibleCopies === Number.POSITIVE_INFINITY || asc.length <= 1) {
    return asc;
  }
  let ascCap = 0;
  let left = accessibleCopies;
  for (const e of asc) {
    if (left <= 0) {
      break;
    }
    const take = e.remainingCount === Number.POSITIVE_INFINITY ? left : Math.min(e.remainingCount, left);
    ascCap = addBoundedLiquid(ascCap, scalePoolLiquid(e.volumeMicrolitres, take));
    left -= take;
  }
  if (ascCap + EPSILON >= remNeed) {
    return asc;
  }
  return [...entries].sort((a, b) => b.volumeMicrolitres - a.volumeMicrolitres);
};

const collectAccessiblePoolTankDebitGroups = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  liquid: string,
): {
  readonly tankKey: string;
  readonly spec: number;
  readonly accessible: number;
  readonly entries: VehicleTankOverflowPoolEntry[];
}[] => {
  const byTank = new Map<string, VehicleTankOverflowPoolEntry[]>();
  for (const e of pool.vehicleTankOverflow) {
    if (e.remainingCount <= 0 || e.liquid !== liquid || e.volumeMicrolitres <= EPSILON) {
      continue;
    }
    const list = byTank.get(e.tankKey);
    if (list) {
      list.push(e);
    } else {
      byTank.set(e.tankKey, [e]);
    }
  }
  const groups: {
    readonly tankKey: string;
    readonly spec: number;
    readonly accessible: number;
    readonly entries: VehicleTankOverflowPoolEntry[];
  }[] = [];
  for (const [tankKey, entries] of byTank) {
    const accessible = mountedTankAccessibleCountForPoolKey(index, pool, tankKey);
    if (accessible > 0) {
      groups.push({
        tankKey,
        spec: poolVehicleTankKeySpecificity(index.registry, pool.world, tankKey),
        accessible,
        entries,
      });
    }
  }
  groups.sort((a, b) => {
    if (b.spec !== a.spec) {
      return b.spec > a.spec ? 1 : -1;
    }
    return compareCodeUnits(a.tankKey, b.tankKey);
  });
  return groups;
};

const debitPoolVehicleTankOverflowGroup = (params: {
  readonly entries: VehicleTankOverflowPoolEntry[];
  readonly accessible: number;
  readonly initialRem: number;
  readonly splitAdds: VehicleTankOverflowPoolEntry[];
}): number => {
  const { entries, accessible, initialRem, splitAdds } = params;
  let rem = initialRem;
  let remAccessible = accessible;
  for (const e of orderPoolTankEntriesForAccessibleDebit(entries, accessible, rem)) {
    if (rem <= EPSILON || remAccessible <= 0) {
      break;
    }
    const { nextRem, copiesUsed } = debitSinglePoolVehicleTankOverflowEntry(e, rem, remAccessible, splitAdds);
    rem = nextRem;
    if (remAccessible !== Number.POSITIVE_INFINITY) {
      remAccessible = Math.max(0, remAccessible - copiesUsed);
    }
  }
  return rem;
};

const debitPoolVehicleTankOverflow = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  liquid: string,
  amount: number,
): number => {
  if (amount <= EPSILON || pool.vehicleTankOverflow.length === 0) {
    return 0;
  }
  let rem = amount;
  const splitAdds: VehicleTankOverflowPoolEntry[] = [];
  for (const g of collectAccessiblePoolTankDebitGroups(index, pool, liquid)) {
    if (rem <= EPSILON) {
      break;
    }
    rem = debitPoolVehicleTankOverflowGroup({
      entries: g.entries,
      accessible: g.accessible,
      initialRem: rem,
      splitAdds,
    });
  }
  compactPoolVehicleTankOverflow(pool);
  for (const add of splitAdds) {
    addPoolVehicleTankOverflowEntry(pool, add);
  }
  return Math.max(0, amount - rem);
};

const addPoolSealedFilledVessel = (pool: MutableFinitePool, entry: BrokenFilledVesselPoolEntry): void => {
  if (entry.remainingCount <= 0 || entry.volumeMicrolitres <= EPSILON) {
    return;
  }
  const existing = pool.sealedFilledVessels.find(
    (b) =>
      b.item === entry.item &&
      b.liquid === entry.liquid &&
      Math.abs(b.volumeMicrolitres - entry.volumeMicrolitres) <= EPSILON,
  );
  if (existing) {
    existing.remainingCount = addBoundedBinCount(existing.remainingCount, entry.remainingCount);
  } else {
    pool.sealedFilledVessels.push({ ...entry });
  }
  syncPoolLiquidKey(pool, entry.liquid);
};

const isPoolReplenishingEmptyVessel = (
  registry: Registry,
  replenishing: ReplenishingPool | undefined,
  itemId: string,
): boolean => {
  if (!replenishing) {
    return false;
  }
  if (replenishing.emptyVessels !== undefined) {
    return replenishing.emptyVessels.has(itemId);
  }
  const def = registry.items.get(itemId);
  return replenishing.items.has(itemId) && def?.vessel?.initialContents.kind !== 'filled';
};

const isPoolReplenishingServiceableEmptyVessel = (
  registry: Registry,
  replenishing: ReplenishingPool | undefined,
  itemId: string,
): boolean => {
  if (!replenishing) {
    return false;
  }
  if (replenishing.serviceableEmptyVessels !== undefined) {
    return replenishing.serviceableEmptyVessels.has(itemId);
  }
  const def = registry.items.get(itemId);
  return replenishing.pristineItems.has(itemId) && def?.vessel?.initialContents.kind !== 'filled';
};

const effectivePoolReplenishingFilledPourableEntries = (
  registry: Registry,
  world: WorldSources | undefined,
  replenishing: ReplenishingPool | undefined,
  itemId: string,
): readonly { readonly liquid: string; readonly volumeMicrolitres: number }[] => {
  const worldEntries = world?.replenishingFilledPourableVessels.get(itemId);
  if (worldEntries && worldEntries.length > 0) {
    return worldEntries;
  }
  const vessel = registry.items.get(itemId)?.vessel;
  if (
    replenishing &&
    vessel?.pour !== undefined &&
    vessel.initialContents.kind === 'filled' &&
    vessel.initialContents.volumeMicrolitres > EPSILON &&
    replenishing.pristineItems.has(itemId) &&
    !isPoolReplenishingServiceableEmptyVessel(registry, replenishing, itemId)
  ) {
    return [{ liquid: vessel.initialContents.liquid, volumeMicrolitres: vessel.initialContents.volumeMicrolitres }];
  }
  return [];
};

const tracksPoolExtraEmptyVesselCopies = (
  registry: Registry,
  world: WorldSources | undefined,
  replenishing: ReplenishingPool | undefined,
  itemId: string,
): boolean => {
  if (!replenishing?.items.has(itemId)) {
    return false;
  }
  if (registry.items.get(itemId)?.vessel === undefined) {
    return false;
  }
  if (
    isPoolReplenishingEmptyVessel(registry, replenishing, itemId) &&
    isPoolReplenishingServiceableEmptyVessel(registry, replenishing, itemId)
  ) {
    return false;
  }
  return (
    effectivePoolReplenishingFilledPourableEntries(registry, world, replenishing, itemId).length > 0 ||
    (world?.replenishingItems.has(itemId) ?? false) ||
    replenishing.items.has(itemId)
  );
};

const serviceablePoolPourableVesselCount = (registry: Registry, pool: MutableFinitePool, vId: string): number => {
  if (registry.items.get(vId)?.vessel?.pour === undefined) {
    return 0;
  }
  if (isPoolReplenishingServiceableEmptyVessel(registry, pool.replenishing, vId)) {
    return Number.POSITIVE_INFINITY;
  }
  if (effectivePoolReplenishingFilledPourableEntries(registry, pool.world, pool.replenishing, vId).length > 0) {
    return pool.extraServiceableEmptyVessels.get(vId) ?? 0;
  }
  return usablePoolToolCopyCount(pool, vId);
};

const hasUnoccupiedPourableVesselInPool = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  liquid: string,
): boolean => {
  const res = hasUnoccupiedPourableVesselForLiquid({
    index,
    liquid,
    currentPourableLiquids: pool.pourableLiquids,
    pourableVesselCount: (vId) => serviceablePoolPourableVesselCount(index.registry, pool, vId),
    othersKnownCovered: true,
  });
  if (res.unproven) {
    pool.onTruncated?.();
  }
  return res.ok;
};

const countPoolVehiclesBySpecKeyFromWorld = (
  world: WorldSources,
  pool: MutableFinitePool,
  specKey: string,
  directCount: number,
): number => {
  let total = directCount;
  for (const [k, cnt] of pool.committedChoiceCounts) {
    if (cnt <= 0) {
      continue;
    }
    const sep = k.indexOf('\0');
    const variant = world.placementChoiceGroups.get(k.slice(0, sep))?.variants[Number(k.slice(sep + 1))];
    for (const ve of variant?.vehicles ?? []) {
      if (ve.specKey === specKey && ve.count > 0) {
        total =
          total === Number.POSITIVE_INFINITY || cnt === Number.POSITIVE_INFINITY
            ? Number.POSITIVE_INFINITY
            : Math.min(MAX_FINITE_STOCK, total + ve.count * cnt);
      }
    }
  }
  return total;
};

const subtractInfiniteBounded = (total: number, sub: number): number => {
  if (total === Number.POSITIVE_INFINITY) {
    return sub === Number.POSITIVE_INFINITY ? 0 : Number.POSITIVE_INFINITY;
  }
  return Math.max(0, total - sub);
};

const rawMountedFittingCountInPool = (params: {
  readonly pool: MutableFinitePool;
  readonly vehicleKeys: ReadonlySet<string> | undefined;
  readonly vIdx: number;
  readonly vCount: number;
  readonly fittingId: string;
  readonly removable: boolean;
  readonly extraMountedKey?: string | undefined;
  readonly extraMountedDelta?: number | undefined;
}): number => {
  const { pool, vehicleKeys, vIdx, vCount, fittingId, removable, extraMountedKey, extraMountedDelta = 0 } = params;
  const key = `${VEHICLE_PREFIX}${vIdx}:${fittingId}`;
  let mounted = removable && (!vehicleKeys || vehicleKeys.has(key)) ? (pool.stock.get(key) ?? 0) : vCount;
  if (key === extraMountedKey && extraMountedDelta > 0) {
    mounted = addBoundedBinCount(mounted, extraMountedDelta);
  }
  return mounted;
};

const rawCoverMountedCountInPool = (params: {
  readonly pool: MutableFinitePool;
  readonly vehicleKeys: ReadonlySet<string> | undefined;
  readonly vIdx: number;
  readonly coverId: string;
  readonly extraMountedKey?: string | undefined;
  readonly extraMountedDelta?: number | undefined;
}): number | undefined => {
  const { pool, vehicleKeys, vIdx, coverId, extraMountedKey, extraMountedDelta = 0 } = params;
  const coverKey = `${VEHICLE_PREFIX}${vIdx}:${coverId}`;
  if (vehicleKeys && !vehicleKeys.has(coverKey)) {
    return undefined;
  }
  const rawCover = pool.stock.get(coverKey) ?? 0;
  return coverKey === extraMountedKey && extraMountedDelta > 0
    ? addBoundedBinCount(rawCover, extraMountedDelta)
    : rawCover;
};

const unshutFittingCountInPool = (params: {
  readonly pool: MutableFinitePool;
  readonly vehicleKeys: ReadonlySet<string> | undefined;
  readonly vIdx: number;
  readonly vCount: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fittingId: string;
  readonly removable: boolean;
  readonly shutCoverId: string | undefined;
  readonly extraMountedKey?: string | undefined;
  readonly extraMountedDelta?: number | undefined;
}): number => {
  const {
    pool,
    vehicleKeys,
    vIdx,
    vCount,
    plan,
    fittingId,
    removable,
    shutCoverId,
    extraMountedKey,
    extraMountedDelta = 0,
  } = params;
  const rawMounted = rawMountedFittingCountInPool({
    pool,
    vehicleKeys,
    vIdx,
    vCount,
    fittingId,
    removable,
    extraMountedKey,
    extraMountedDelta,
  });
  if (shutCoverId === undefined) {
    return rawMounted;
  }
  const coverMounted = rawCoverMountedCountInPool({
    pool,
    vehicleKeys,
    vIdx,
    coverId: shutCoverId,
    extraMountedKey,
    extraMountedDelta,
  });
  if (coverMounted === undefined) {
    return 0;
  }
  if (vCount === Number.POSITIVE_INFINITY) {
    return coverMounted === Number.POSITIVE_INFINITY ? 0 : rawMounted;
  }
  if (removable && isFittingBlockedBy(plan, fittingId, shutCoverId)) {
    return Math.max(0, rawMounted - coverMounted);
  }
  return Math.min(rawMounted, Math.max(0, vCount - coverMounted));
};

const mountedTankAccessibleCountInPool = (params: {
  readonly pool: MutableFinitePool;
  readonly vehicleKeys: ReadonlySet<string> | undefined;
  readonly vIdx: number;
  readonly vCount: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fit: VehicleFittingPlan;
}): number => {
  const { pool, vehicleKeys, vIdx, vCount, plan, fit } = params;
  const rawMounted = rawMountedFittingCountInPool({
    pool,
    vehicleKeys,
    vIdx,
    vCount,
    fittingId: fit.id,
    removable: fit.removable,
  });
  if (rawMounted <= 0 || !fit.fillerOwners || fit.fillerOwners.length === 0) {
    return 0;
  }
  const isImmediate = tankHasImmediateMountedFiller(fit);
  const openedMounted = isImmediate
    ? rawMounted
    : Math.min(rawMounted, pool.openedVehicleTanks.get(`${vIdx}:${fit.id}`)?.opened ?? 0);
  if (openedMounted <= 0) {
    return 0;
  }
  let bestOwner = 0;
  for (const owner of fit.fillerOwners) {
    const ownerAcc = maxAccessibleTankCopiesForOwner({
      plan,
      fit,
      owner,
      vCount,
      getMountedCount: (fittingId, removable) =>
        rawMountedFittingCountInPool({ pool, vehicleKeys, vIdx, vCount, fittingId, removable }),
      getCoverMountedCount: (coverId) => rawCoverMountedCountInPool({ pool, vehicleKeys, vIdx, coverId }),
      ignoreInfiniteCoverFull: !isImmediate,
    });
    if (ownerAcc > bestOwner) {
      bestOwner = ownerAcc;
    }
  }
  return Math.min(openedMounted, bestOwner);
};

const mountedTankAccessibleCountForPoolKey = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  tankKey: string,
): number => {
  const { world } = pool;
  if (!world) {
    return Number.POSITIVE_INFINITY;
  }
  const sep = tankKey.indexOf(':');
  if (sep <= 0) {
    return 0;
  }
  const vIdx = Number(tankKey.slice(0, sep));
  const fitId = tankKey.slice(sep + 1);
  const veh = world.vehicles[vIdx];
  if (!veh) {
    return 0;
  }
  const vCount = countPoolVehiclesBySpecKeyFromWorld(world, pool, veh.specKey, veh.count);
  if (vCount <= 0) {
    return 0;
  }
  const plan = cachedVehicleFittingPlan(index, veh);
  const fit = findVehicleFittingInPlan(plan, fitId);
  if (!fit) {
    return 0;
  }
  return mountedTankAccessibleCountInPool({
    pool,
    vehicleKeys: pool.coneVehicleKeys,
    vIdx,
    vCount,
    plan,
    fit,
  });
};

const maxAccessibleVolumeForPoolTankEntries = (
  entries: readonly VehicleTankOverflowPoolEntry[],
  accessibleCopies: number,
): number => {
  if (accessibleCopies <= 0 || entries.length === 0) {
    return 0;
  }
  const ordered = entries.length > 1 ? [...entries].sort((a, b) => b.volumeMicrolitres - a.volumeMicrolitres) : entries;
  let remCopies = accessibleCopies;
  let total = 0;
  for (const e of ordered) {
    if (remCopies <= 0) {
      break;
    }
    const take = remCopies === Number.POSITIVE_INFINITY ? e.remainingCount : Math.min(e.remainingCount, remCopies);
    total = addBoundedLiquid(total, scalePoolLiquid(e.volumeMicrolitres, take));
    if (remCopies !== Number.POSITIVE_INFINITY) {
      remCopies = take === Number.POSITIVE_INFINITY ? 0 : Math.max(0, remCopies - take);
    }
  }
  return total;
};

const accessiblePoolVehicleTankLiquidForLiquid = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  liquid: string,
): number => {
  const veh = pool.vehicleTankLiquids.get(liquid) ?? 0;
  if (veh <= EPSILON) {
    return 0;
  }
  const byTank = new Map<string, VehicleTankOverflowPoolEntry[]>();
  let trackedTotal = 0;
  for (const e of pool.vehicleTankOverflow) {
    if (e.liquid !== liquid || e.remainingCount <= 0 || e.volumeMicrolitres <= EPSILON) {
      continue;
    }
    trackedTotal = addBoundedLiquid(trackedTotal, scalePoolLiquid(e.volumeMicrolitres, e.remainingCount));
    let list = byTank.get(e.tankKey);
    if (!list) {
      list = [];
      byTank.set(e.tankKey, list);
    }
    list.push(e);
  }
  let accessible = 0;
  for (const [tankKey, entries] of byTank) {
    const copies = mountedTankAccessibleCountForPoolKey(index, pool, tankKey);
    if (copies > 0) {
      accessible = addBoundedLiquid(accessible, maxAccessibleVolumeForPoolTankEntries(entries, copies));
    }
  }
  if (veh > trackedTotal + EPSILON) {
    const untracked = veh - trackedTotal;
    const fallbackCap = accessiblePoolVehicleTankCapForLiquid(index, pool, liquid);
    accessible = addBoundedLiquid(accessible, Math.min(untracked, fallbackCap));
  }
  return Math.min(veh, accessible);
};

const vehicleAccessibleTankCapForLiquid = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly vIdx: number;
  readonly vCount: number;
  readonly veh: WorldSources['vehicles'][number];
  readonly liquid: string;
}): number => {
  const { index, pool, vIdx, vCount, veh, liquid } = params;
  let cap = 0;
  const plan = cachedVehicleFittingPlan(index, veh);
  for (const fit of plan) {
    const partVessel = index.registry.items.get(fit.part)?.vessel;
    if (!(partVessel && partVessel.capacityMicrolitres > 0)) {
      continue;
    }
    const acceptsLiq =
      fit.liquid?.liquid === liquid || partVessel.accepts === 'any' || partVessel.accepts.includes(liquid);
    if (!acceptsLiq) {
      continue;
    }
    const accessible = mountedTankAccessibleCountInPool({
      pool,
      vehicleKeys: pool.coneVehicleKeys,
      vIdx,
      vCount,
      plan,
      fit,
    });
    if (accessible > 0) {
      cap = addBoundedLiquid(cap, scalePoolLiquid(partVessel.capacityMicrolitres, accessible));
    }
  }
  return cap;
};

const accessiblePoolVehicleTankCapForLiquid = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  liquid: string,
): number => {
  const { world } = pool;
  if (!world) {
    return Number.POSITIVE_INFINITY;
  }
  let cap = 0;
  for (let vIdx = 0; vIdx < world.vehicles.length; vIdx += 1) {
    const veh = world.vehicles[vIdx]!;
    const vCount = countPoolVehiclesBySpecKeyFromWorld(world, pool, veh.specKey, veh.count);
    if (vCount <= 0) {
      continue;
    }
    cap = addBoundedLiquid(cap, vehicleAccessibleTankCapForLiquid({ index, pool, vIdx, vCount, veh, liquid }));
  }
  return cap;
};

const transferablePoolLiquid = (index: StaticReachabilityIndex, pool: MutableFinitePool, liquid: string): number => {
  if (pool.infinitePourableLiquids.has(liquid)) {
    return Number.POSITIVE_INFINITY;
  }
  const pour = pool.pourableLiquids.get(liquid) ?? 0;
  const veh = pool.vehicleTankLiquids.get(liquid) ?? 0;
  if (veh > EPSILON && hasUnoccupiedPourableVesselInPool(index, pool, liquid)) {
    const accessibleVeh = accessiblePoolVehicleTankLiquidForLiquid(index, pool, liquid);
    if (accessibleVeh > EPSILON) {
      return addBoundedLiquid(pour, accessibleVeh);
    }
  }
  return pour;
};

const extractTransferablePoolLiquidMap = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
): Map<string, number> => {
  const out = new Map<string, number>();
  const touched = new Set<string>([
    ...pool.pourableLiquids.keys(),
    ...pool.infinitePourableLiquids,
    ...pool.vehicleTankLiquids.keys(),
  ]);
  for (const liq of touched) {
    const v = transferablePoolLiquid(index, pool, liq);
    if (v > EPSILON) {
      out.set(liq, v);
    }
  }
  return out;
};

const debitFiniteLiquidMap = (map: Map<string, number>, liquid: string, amount: number): number => {
  const cur = map.get(liquid) ?? 0;
  if (cur === Number.POSITIVE_INFINITY || cur <= EPSILON) {
    return 0;
  }
  const take = Math.min(cur, amount);
  const next = cur - take;
  if (next <= EPSILON) {
    map.delete(liquid);
  } else {
    map.set(liquid, next);
  }
  return take;
};

const collectConePoolReplenishingFilledPourableCandidatesForLiquid = (
  registry: Registry,
  pool: MutableFinitePool,
  liquid: string,
): { readonly itemId: string; readonly volumeMicrolitres: number }[] => {
  if (!(pool.coneItems && pool.replenishing)) {
    return [];
  }
  const out: { readonly itemId: string; readonly volumeMicrolitres: number }[] = [];
  for (const itemId of pool.coneItems) {
    if (
      isPoolReplenishingEmptyVessel(registry, pool.replenishing, itemId) &&
      isPoolReplenishingServiceableEmptyVessel(registry, pool.replenishing, itemId)
    ) {
      continue;
    }
    for (const entry of effectivePoolReplenishingFilledPourableEntries(
      registry,
      pool.world,
      pool.replenishing,
      itemId,
    )) {
      if (entry.liquid === liquid && entry.volumeMicrolitres > EPSILON) {
        out.push({ itemId, volumeMicrolitres: entry.volumeMicrolitres });
      }
    }
  }
  return out;
};

const creditPoolInfiniteReplenishingDrains = (
  registry: Registry,
  pool: MutableFinitePool,
  liquids: ReadonlyMap<string, number>,
): void => {
  for (const [liq, vol] of liquids) {
    if (vol > EPSILON && pool.infinitePourableLiquids.has(liq)) {
      recordPoolReplenishingLiquidDrain(registry, pool, liq, Number.POSITIVE_INFINITY);
    }
  }
};

const recordPoolReplenishingLiquidDrain = (
  registry: Registry,
  pool: MutableFinitePool,
  liquid: string,
  amount: number,
): void => {
  if (amount <= EPSILON) {
    return;
  }
  const cands = collectConePoolReplenishingFilledPourableCandidatesForLiquid(registry, pool, liquid);
  if (amount === Number.POSITIVE_INFINITY) {
    pool.pourableLiquids.delete(liquid);
    for (const c of cands) {
      pool.extraEmptyVessels.set(c.itemId, Number.POSITIVE_INFINITY);
      pool.extraServiceableEmptyVessels.set(c.itemId, Number.POSITIVE_INFINITY);
    }
    pool.drainedReplenishingLiquid.delete(liquid);
    syncPoolLiquidKey(pool, liquid);
    return;
  }
  if (cands.length === 0) {
    debitFiniteLiquidMap(pool.pourableLiquids, liquid, amount);
    syncPoolLiquidKey(pool, liquid);
    return;
  }
  const nextDrained = addBoundedLiquid(pool.drainedReplenishingLiquid.get(liquid) ?? 0, amount);
  if (cands.length === 1 && (pool.pourableLiquids.get(liquid) ?? 0) <= EPSILON) {
    const sole = cands[0]!;
    const freed = Math.floor((nextDrained + EPSILON) / sole.volumeMicrolitres);
    if (freed > 0) {
      addStock(pool.extraEmptyVessels, sole.itemId, freed);
      addStock(pool.extraServiceableEmptyVessels, sole.itemId, freed);
    }
    const rem = Math.max(0, nextDrained - freed * sole.volumeMicrolitres);
    if (rem <= EPSILON) {
      pool.drainedReplenishingLiquid.delete(liquid);
    } else {
      pool.drainedReplenishingLiquid.set(liquid, rem);
    }
    return;
  }
  pool.drainedReplenishingLiquid.set(liquid, nextDrained);
};

const debitTransferablePoolLiquid = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  liquid: string,
  amount: number,
): void => {
  if (amount <= EPSILON) {
    return;
  }
  if (pool.infinitePourableLiquids.has(liquid)) {
    recordPoolReplenishingLiquidDrain(index.registry, pool, liquid, amount);
    return;
  }
  const rem = amount - debitFiniteLiquidMap(pool.pourableLiquids, liquid, amount);
  if (rem > EPSILON) {
    let trackedBefore = 0;
    for (const e of pool.vehicleTankOverflow) {
      if (e.liquid === liquid && e.remainingCount > 0 && e.volumeMicrolitres > EPSILON) {
        trackedBefore = addBoundedLiquid(trackedBefore, scalePoolLiquid(e.volumeMicrolitres, e.remainingCount));
      }
    }
    const untrackedBefore = Math.max(0, (pool.vehicleTankLiquids.get(liquid) ?? 0) - trackedBefore);
    const trackedTaken = debitPoolVehicleTankOverflow(index, pool, liquid, rem);
    const extraUntracked = Math.min(Math.max(0, rem - trackedTaken), untrackedBefore);
    const totalTankTaken = trackedTaken + extraUntracked;
    if (totalTankTaken > EPSILON) {
      debitFiniteLiquidMap(pool.vehicleTankLiquids, liquid, totalTankTaken);
    }
  }
  syncPoolLiquidKey(pool, liquid);
};

const isPoolLiquidFuelLight = (def: ItemDef | undefined): boolean =>
  Boolean(
    def?.light?.liquidFuel &&
      def.light.liquidFuel.microlitresPerGameSecond > 0 &&
      def.light.liquidFuel.accepts.length > 0,
  );

const poolLightNeedsFirestarter = (def: ItemDef | undefined): boolean =>
  def?.light?.burning?.ignition === 'firestarter';

const usablePoolIgniterCopies = (pool: MutableFinitePool, igId: string, excludeOneOfItem?: string): number => {
  const raw = pool.stock.get(igId) ?? 0;
  if (raw === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  const floored = Math.floor(raw);
  return igId === excludeOneOfItem ? Math.max(0, floored - 1) : floored;
};

const hasInfinitePoolIgniterCycles = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  excludeOneOfItem?: string,
): boolean => {
  for (const igId of index.igniterItems) {
    const usable = usablePoolIgniterCopies(pool, igId, excludeOneOfItem);
    if (usable <= 0) {
      continue;
    }
    const cpc = igniterCyclesPerCopy(index.registry.items.get(igId));
    if (usable === Number.POSITIVE_INFINITY || cpc === Number.POSITIVE_INFINITY) {
      return true;
    }
  }
  return false;
};

const availablePoolIgniterCycles = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  excludeOneOfItem?: string,
): number => {
  let total = 0;
  for (const igId of index.igniterItems) {
    const usable = usablePoolIgniterCopies(pool, igId, excludeOneOfItem);
    if (usable <= 0) {
      continue;
    }
    const cpc = igniterCyclesPerCopy(index.registry.items.get(igId));
    if (usable === Number.POSITIVE_INFINITY || cpc === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    const rem = Math.max(0, usable * cpc - (pool.usedIgniterCycles.get(igId)?.used ?? 0));
    total = addBoundedBinCount(total, rem);
  }
  return total;
};

const debitPoolIgniterCycles = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  cycles: number,
  excludeOneOfItem?: string,
): void => {
  if (cycles <= 0 || !Number.isFinite(cycles) || hasInfinitePoolIgniterCycles(index, pool, excludeOneOfItem)) {
    return;
  }
  let remNeed = cycles;
  for (const igId of index.igniterItems) {
    if (remNeed <= 0) {
      break;
    }
    const usable = usablePoolIgniterCopies(pool, igId, excludeOneOfItem);
    const cpc = usable > 0 ? igniterCyclesPerCopy(index.registry.items.get(igId)) : 0;
    if (cpc <= 0) {
      continue;
    }
    const prevUsed = pool.usedIgniterCycles.get(igId)?.used ?? 0;
    const avail = Math.max(0, usable * cpc - prevUsed);
    if (avail <= 0) {
      continue;
    }
    const take = Math.min(avail, remNeed);
    pool.usedIgniterCycles.set(igId, { used: prevUsed + take, perCopy: cpc });
    remNeed -= take;
  }
};

const canPoolItemSelfBurnLiquid = (def: ItemDef | undefined, liquid: string): boolean =>
  Boolean(isPoolLiquidFuelLight(def) && def?.light?.liquidFuel?.accepts.includes(liquid));

const isItemReplenishingAsSolidComponent = (
  registry: Registry,
  replenishing: ReplenishingPool,
  itemId: string,
): boolean => {
  if (!replenishing.items.has(itemId)) {
    return false;
  }
  if (registry.items.get(itemId)?.vessel !== undefined) {
    return isPoolReplenishingEmptyVessel(registry, replenishing, itemId);
  }
  return true;
};

const initialPoolBurnCyclesForItem = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly def: ItemDef | undefined;
  readonly itemId: string;
  readonly nonBurnableOnly: boolean;
  readonly extraIgniterCycles: number;
}): number => {
  const { index, pool, def, itemId, nonBurnableOnly, extraIgniterCycles } = params;
  if (!(nonBurnableOnly && isPoolLiquidFuelLight(def))) {
    return 0;
  }
  if (!poolLightNeedsFirestarter(def)) {
    return Number.POSITIVE_INFINITY;
  }
  return addBoundedBinCount(availablePoolIgniterCycles(index, pool, itemId), extraIgniterCycles);
};

const applySelfBurnBudgetToSealedCount = (
  remainingCount: number,
  remBurnCycles: number,
): { readonly unburned: number; readonly nextRemBurnCycles: number } => {
  if (remBurnCycles === Number.POSITIVE_INFINITY) {
    return { unburned: 0, nextRemBurnCycles: remBurnCycles };
  }
  if (remainingCount === Number.POSITIVE_INFINITY) {
    return { unburned: Number.POSITIVE_INFINITY, nextRemBurnCycles: remBurnCycles };
  }
  const burnable = Math.min(remainingCount, remBurnCycles);
  return { unburned: remainingCount - burnable, nextRemBurnCycles: remBurnCycles - burnable };
};

const countPoolSealedFilledCopies = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly def: ItemDef | undefined;
  readonly itemId: string;
  readonly nonBurnableOnly: boolean;
  readonly extraIgniterCycles?: number | undefined;
}): number => {
  const { index, pool, def, itemId, nonBurnableOnly, extraIgniterCycles = 0 } = params;
  let remBurnCycles = initialPoolBurnCyclesForItem({
    index,
    pool,
    def,
    itemId,
    nonBurnableOnly,
    extraIgniterCycles,
  });
  let total = 0;
  for (const sfv of pool.sealedFilledVessels) {
    if (sfv.item !== itemId || sfv.remainingCount <= 0) {
      continue;
    }
    if (nonBurnableOnly && canPoolItemSelfBurnLiquid(def, sfv.liquid) && remBurnCycles > 0) {
      const { unburned, nextRemBurnCycles } = applySelfBurnBudgetToSealedCount(sfv.remainingCount, remBurnCycles);
      remBurnCycles = nextRemBurnCycles;
      if (unburned === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
      if (unburned > 0) {
        total = addBoundedBinCount(total, unburned);
      }
      continue;
    }
    total = addBoundedBinCount(total, sfv.remainingCount);
  }
  return total;
};

const solidPoolPourableVesselEligibleCount = (
  registry: Registry,
  pool: MutableFinitePool,
  itemId: string,
  brokenFilled: number,
): number => {
  const total = pool.stock.get(itemId) ?? 0;
  if (total !== Number.POSITIVE_INFINITY) {
    return Math.max(0, total - brokenFilled);
  }
  if (isPoolReplenishingEmptyVessel(registry, pool.replenishing, itemId)) {
    return Number.POSITIVE_INFINITY;
  }
  if (effectivePoolReplenishingFilledPourableEntries(registry, pool.world, pool.replenishing, itemId).length > 0) {
    return pool.extraEmptyVessels.get(itemId) ?? 0;
  }
  return brokenFilled === Number.POSITIVE_INFINITY ? usablePoolToolCopyCount(pool, itemId) : Number.POSITIVE_INFINITY;
};

const solidPoolVesselEligibleCount = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly def: ItemDef;
  readonly itemId: string;
  readonly extraIgniterCycles?: number | undefined;
}): number => {
  const { index, pool, def, itemId, extraIgniterCycles = 0 } = params;
  const { registry } = index;
  const total = pool.stock.get(itemId) ?? 0;
  const brokenFilled = sumBrokenFilledVesselCount(pool, itemId);
  if (def.vessel?.pour !== undefined) {
    return solidPoolPourableVesselEligibleCount(registry, pool, itemId, brokenFilled);
  }
  const nonBurnableSealed = countPoolSealedFilledCopies({
    index,
    pool,
    def,
    itemId,
    nonBurnableOnly: true,
    extraIgniterCycles,
  });
  const occupied = addBoundedBinCount(brokenFilled, nonBurnableSealed);
  if (occupied <= 0) {
    return total;
  }
  if (total !== Number.POSITIVE_INFINITY) {
    return Math.max(0, total - occupied);
  }
  if (occupied !== Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  if (isPoolReplenishingEmptyVessel(registry, pool.replenishing, itemId)) {
    return Number.POSITIVE_INFINITY;
  }
  return addBoundedBinCount(pool.freedSealedEmpty.get(itemId) ?? 0, pool.extraEmptyVessels.get(itemId) ?? 0);
};

const debitPoolPositiveMap = (map: Map<string, number>, key: string, amount: number): number => {
  const cur = map.get(key) ?? 0;
  if (cur <= 0 || amount <= 0) {
    return 0;
  }
  const take = cur === Number.POSITIVE_INFINITY ? amount : Math.min(cur, amount);
  if (cur !== Number.POSITIVE_INFINITY) {
    const next = cur - take;
    if (next <= 0) {
      map.delete(key);
    } else {
      map.set(key, next);
    }
  }
  return take;
};

const debitFreedSealedEmpty = (pool: MutableFinitePool, itemId: string, spendCount: number): void => {
  const fromExtra = debitPoolPositiveMap(pool.extraEmptyVessels, itemId, spendCount);
  if (fromExtra > 0) {
    debitPoolPositiveMap(pool.extraServiceableEmptyVessels, itemId, fromExtra);
  }
  const rem = spendCount - fromExtra;
  if (rem > 0) {
    debitPoolPositiveMap(pool.freedSealedEmpty, itemId, rem);
  }
};

const debitPoolServiceableFreedSealedEmpty = (pool: MutableFinitePool, itemId: string, usedCopies: number): void => {
  const fromServ = debitPoolPositiveMap(pool.extraServiceableEmptyVessels, itemId, usedCopies);
  if (fromServ > 0) {
    debitPoolPositiveMap(pool.extraEmptyVessels, itemId, fromServ);
  }
  const rem = usedCopies - fromServ;
  if (rem > 0) {
    debitPoolPositiveMap(pool.freedSealedEmpty, itemId, rem);
  }
};

const debitFreedPoolReplenishingPourableEmpty = (pool: MutableFinitePool, itemId: string, spendCount: number): void => {
  const fromExtra = debitPoolPositiveMap(pool.extraEmptyVessels, itemId, spendCount);
  if (fromExtra > 0) {
    debitPoolPositiveMap(pool.extraServiceableEmptyVessels, itemId, fromExtra);
  }
};

const clearBurnedPoolSealedDonorFillBranches = (params: {
  readonly pools: readonly MutableFinitePool[];
  readonly itemId: string;
  readonly liquid: string;
  readonly vol: number;
  readonly copies: number;
  readonly origCount: number;
  readonly onTruncated?: (() => void) | undefined;
}): MutableFinitePool[] => {
  const { pools, itemId, liquid, vol, copies, origCount, onTruncated } = params;
  if (copies <= 0) {
    return [...pools];
  }
  const out: MutableFinitePool[] = [];
  for (const p of pools) {
    const matchingDonorCount = countMatchingPoolSealedEmbeddedDonors(p.embeddedDonors, itemId, liquid, vol);
    if (matchingDonorCount <= 0) {
      out.push(p);
      continue;
    }
    expandPoolDonorBranch({
      pool: p,
      matches: (d) =>
        Boolean(
          d.item === itemId &&
            d.vesselFill &&
            !d.vesselFill.pourable &&
            !d.vesselFill.broken &&
            d.vesselFill.liquid === liquid &&
            Math.abs(d.vesselFill.volumeMicrolitres - vol) <= EPSILON,
        ),
      active: [{ copies, nextFill: undefined }],
      nonDonorCount: computePoolFreeNonDonorCount(origCount, matchingDonorCount),
      preferNonDonorFirst: true,
      onTruncated,
      out,
    });
  }
  return out;
};

const burnSealedSelfFuelVessels = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly def: ItemDef;
  readonly itemId: string;
  readonly initialNeedBurn: number;
  readonly extraIgniterCycles?: number | undefined;
}): { readonly pools: MutableFinitePool[]; readonly burnedCount: number } => {
  const { index, pool, def, itemId, initialNeedBurn, extraIgniterCycles = 0 } = params;
  let needBurn = initialNeedBurn;
  let burnedCount = 0;
  const burnable = pool.sealedFilledVessels
    .filter((sfv) => sfv.item === itemId && sfv.remainingCount > 0 && canPoolItemSelfBurnLiquid(def, sfv.liquid))
    .sort((a, b) => a.volumeMicrolitres - b.volumeMicrolitres);
  const touchedLiquids = new Set<string>();
  const burnedRecords: {
    readonly liquid: string;
    readonly vol: number;
    readonly copies: number;
    readonly origCount: number;
  }[] = [];
  for (const sfv of burnable) {
    if (needBurn <= 0) {
      break;
    }
    const origCount = sfv.remainingCount;
    if (sfv.remainingCount === Number.POSITIVE_INFINITY) {
      burnedCount += needBurn;
      burnedRecords.push({ liquid: sfv.liquid, vol: sfv.volumeMicrolitres, copies: needBurn, origCount });
      needBurn = 0;
      break;
    }
    const take = Math.min(sfv.remainingCount, needBurn);
    sfv.remainingCount -= take;
    needBurn -= take;
    burnedCount += take;
    burnedRecords.push({ liquid: sfv.liquid, vol: sfv.volumeMicrolitres, copies: take, origCount });
    touchedLiquids.add(sfv.liquid);
  }
  for (const liq of touchedLiquids) {
    syncPoolLiquidKey(pool, liq);
  }
  if (burnedCount > 0 && poolLightNeedsFirestarter(def)) {
    const remDebit = Math.max(0, burnedCount - extraIgniterCycles);
    if (remDebit > 0) {
      debitPoolIgniterCycles(index, pool, remDebit, itemId);
    }
  }
  let pools: MutableFinitePool[] = [pool];
  for (const rec of burnedRecords) {
    pools = clearBurnedPoolSealedDonorFillBranches({
      pools,
      itemId,
      liquid: rec.liquid,
      vol: rec.vol,
      copies: rec.copies,
      origCount: rec.origCount,
      onTruncated: pool.onTruncated,
    });
  }
  return { pools, burnedCount };
};

const burnPoolSelfFuelForSolidVesselSpend = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly def: ItemDef;
  readonly itemId: string;
  readonly spendCount: number;
  readonly extraIgniterCycles?: number | undefined;
}): { readonly pools: MutableFinitePool[]; readonly burnedCount: number } => {
  const { index, pool, def, itemId, spendCount, extraIgniterCycles = 0 } = params;
  const { registry } = index;
  const total = pool.stock.get(itemId) ?? 0;
  if (def.vessel?.pour !== undefined) {
    if (
      total === Number.POSITIVE_INFINITY &&
      !isPoolReplenishingEmptyVessel(registry, pool.replenishing, itemId) &&
      effectivePoolReplenishingFilledPourableEntries(registry, pool.world, pool.replenishing, itemId).length > 0
    ) {
      debitFreedPoolReplenishingPourableEmpty(pool, itemId, spendCount);
    }
    return { pools: [pool], burnedCount: 0 };
  }
  const brokenFilled = sumBrokenFilledVesselCount(pool, itemId);
  const allSealed = countPoolSealedFilledCopies({ index, pool, def, itemId, nonBurnableOnly: false });
  if (total === Number.POSITIVE_INFINITY) {
    if (allSealed === Number.POSITIVE_INFINITY && !isPoolReplenishingEmptyVessel(registry, pool.replenishing, itemId)) {
      debitFreedSealedEmpty(pool, itemId, spendCount);
    }
    return { pools: [pool], burnedCount: 0 };
  }
  const currentlyEmpty = Math.max(0, total - addBoundedBinCount(brokenFilled, allSealed));
  const needBurn = Math.max(0, spendCount - currentlyEmpty);
  if (needBurn > 0) {
    return burnSealedSelfFuelVessels({ index, pool, def, itemId, initialNeedBurn: needBurn, extraIgniterCycles });
  }
  return { pools: [pool], burnedCount: 0 };
};

const loosePoolServiceableNonSealedCopies = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  vId: string,
): number => {
  const def = index.registry.items.get(vId);
  if (def?.vessel?.pour !== undefined) {
    return serviceablePoolPourableVesselCount(index.registry, pool, vId);
  }
  if (isPoolReplenishingServiceableEmptyVessel(index.registry, pool.replenishing, vId)) {
    return Number.POSITIVE_INFINITY;
  }
  const usable = usablePoolToolCopyCount(pool, vId);
  if (usable <= 0) {
    return 0;
  }
  const sealed = countPoolSealedFilledCopies({ index, pool, def, itemId: vId, nonBurnableOnly: false });
  if (sealed <= 0) {
    return usable;
  }
  if (usable !== Number.POSITIVE_INFINITY) {
    return Math.max(0, usable - sealed);
  }
  if (sealed !== Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return addBoundedBinCount(pool.freedSealedEmpty.get(vId) ?? 0, pool.extraServiceableEmptyVessels.get(vId) ?? 0);
};

const hasPoolSelfBurnableSealedLightFill = (pool: MutableFinitePool, def: ItemDef, vId: string): boolean => {
  if (def.vessel?.pour !== undefined) {
    return false;
  }
  const usable = usablePoolToolCopyCount(pool, vId);
  if (usable <= 0) {
    return false;
  }
  let nonBurnableSealed = 0;
  let hasBurnable = false;
  for (const sfv of pool.sealedFilledVessels) {
    if (sfv.item !== vId || sfv.remainingCount <= 0 || sfv.volumeMicrolitres <= EPSILON) {
      continue;
    }
    if (canPoolItemSelfBurnLiquid(def, sfv.liquid)) {
      hasBurnable = true;
    } else {
      nonBurnableSealed = addBoundedBinCount(nonBurnableSealed, sfv.remainingCount);
    }
  }
  return hasBurnable && (usable === Number.POSITIVE_INFINITY || usable > nonBurnableSealed);
};

const serviceablePoolLightVesselCount = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  vId: string,
  def: ItemDef | undefined,
): number =>
  def?.vessel?.pour === undefined
    ? loosePoolServiceableNonSealedCopies(index, pool, vId)
    : serviceablePoolPourableVesselCount(index.registry, pool, vId);

const serviceablePoolSelfBurnableLightCopies = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  vId: string,
  def: ItemDef | undefined,
): number => {
  const base = serviceablePoolLightVesselCount(index, pool, vId, def);
  if (base > 0 || !def || !isPoolLiquidFuelLight(def) || def.vessel?.pour !== undefined) {
    return base;
  }
  return hasPoolSelfBurnableSealedLightFill(pool, def, vId) ? 1 : 0;
};

const collectPartiallyFilledSealedVesselRoom = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  remNeed: ReadonlyMap<string, number>,
): ExtraLiquidHolder[] => {
  const extraHolders: ExtraLiquidHolder[] = [];
  for (const sfv of pool.sealedFilledVessels) {
    if (sfv.remainingCount <= 0 || !remNeed.has(sfv.liquid)) {
      continue;
    }
    const cap = index.registry.items.get(sfv.item)?.vessel?.capacityMicrolitres ?? 0;
    const room = cap - sfv.volumeMicrolitres;
    if (room > EPSILON && hasUnoccupiedPourableVesselInPool(index, pool, sfv.liquid)) {
      extraHolders.push({ capacity: room, count: sfv.remainingCount, accepts: [sfv.liquid] });
    }
  }
  return extraHolders;
};

const collectRemainingPoolLiquidSpendAfterSealed = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  liquidSpend: ReadonlyMap<string, number>,
): { readonly remNeed: Map<string, number>; readonly anyTankDraw: boolean } | undefined => {
  const remNeed = new Map<string, number>();
  let anyTankDraw = false;
  for (const [liq, need] of liquidSpend) {
    if (need <= EPSILON) {
      continue;
    }
    const sealed = sealedPoolLiquidTotal(pool, liq);
    const trans = transferablePoolLiquid(index, pool, liq);
    if (addBoundedLiquid(sealed, trans) + EPSILON < need) {
      return undefined;
    }
    const rem = sealed === Number.POSITIVE_INFINITY ? 0 : Math.max(0, need - sealed);
    if (rem <= EPSILON) {
      continue;
    }
    if (pool.infinitePourableLiquids.has(liq)) {
      continue;
    }
    const pourCur = pool.pourableLiquids.get(liq) ?? 0;
    if (rem > pourCur + EPSILON) {
      anyTankDraw = true;
    }
    remNeed.set(liq, rem);
  }
  return { remNeed, anyTankDraw };
};

const canDrawPoolCraftingLiquids = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly liquidSpend: ReadonlyMap<string, number>;
  readonly onTruncated?: (() => void) | undefined;
}): boolean => {
  const { index, pool, liquidSpend, onTruncated } = params;
  const parsed = collectRemainingPoolLiquidSpendAfterSealed(index, pool, liquidSpend);
  if (parsed === undefined) {
    return false;
  }
  const { remNeed, anyTankDraw } = parsed;
  if (remNeed.size === 0 || !anyTankDraw) {
    return true;
  }
  const jointDemand = new Map<string, number>();
  for (const [other, vol] of pool.pourableLiquids) {
    if (vol > EPSILON && Number.isFinite(vol)) {
      jointDemand.set(other, vol);
    }
  }
  for (const [liq, rem] of remNeed) {
    const prev = jointDemand.get(liq) ?? 0;
    if (rem > prev) {
      jointDemand.set(liq, rem);
    }
  }
  const res = unconsumedVesselCapacityCoversLiquids({
    index,
    liquidSpend: jointDemand,
    vesselCountAfterSpend: (vId) => loosePoolServiceableNonSealedCopies(index, pool, vId),
    extraHolders: collectPartiallyFilledSealedVesselRoom(index, pool, remNeed),
  });
  if (res.unproven) {
    onTruncated?.();
  }
  return res.ok;
};

const compactPoolSealedFilledVessels = (pool: MutableFinitePool): void => {
  if (!pool.sealedFilledVessels.some((sfv) => sfv.remainingCount <= 0)) {
    return;
  }
  let writeIdx = 0;
  for (const entry of pool.sealedFilledVessels) {
    if (entry.remainingCount > 0) {
      pool.sealedFilledVessels[writeIdx] = entry;
      writeIdx += 1;
    }
  }
  pool.sealedFilledVessels.length = writeIdx;
};

const expandPoolDonorBranch = (params: {
  readonly pool: MutableFinitePool;
  readonly matches: (d: EmbeddedDonorPoolEntry) => boolean;
  readonly active: readonly EmbeddedDonorFillTransition[];
  readonly nonDonorCount?: number | undefined;
  readonly preferNonDonorFirst?: boolean | undefined;
  readonly onTruncated?: (() => void) | undefined;
  readonly out: MutableFinitePool[];
}): void => {
  const { pool, matches, active, nonDonorCount = 0, preferNonDonorFirst = true, onTruncated, out } = params;
  const { groups, activeTransitions, plans, truncated } = planEmbeddedDonorProfileTransitions({
    donors: pool.embeddedDonors,
    matches,
    transitions: active,
    nonDonorCount,
    preferNonDonorFirst,
    maxBranches: MAX_DONOR_PROFILE_BRANCHES,
  });
  if (truncated) {
    onTruncated?.();
  }
  if (plans.length <= 1) {
    if (plans.length === 1) {
      applyEmbeddedDonorTransitionPlan({ donors: pool.embeddedDonors, groups, activeTransitions, plan: plans[0]! });
    }
    out.push(pool);
    return;
  }
  for (let k = 0; k < plans.length; k += 1) {
    if (out.length >= MAX_DONOR_PROFILE_BRANCHES) {
      onTruncated?.();
      break;
    }
    const next = k === plans.length - 1 ? pool : cloneFinitePool(pool);
    applyEmbeddedDonorTransitionPlan({ donors: next.embeddedDonors, groups, activeTransitions, plan: plans[k]! });
    out.push(next);
  }
};

const applyPoolDonorTransitionsToBranches = (params: {
  readonly branches: readonly MutableFinitePool[];
  readonly matches: (d: EmbeddedDonorPoolEntry) => boolean;
  readonly transitions: readonly EmbeddedDonorFillTransition[];
  readonly nonDonorCount?: ((pool: MutableFinitePool) => number) | undefined;
  readonly preferNonDonorFirst?: boolean | undefined;
  readonly onTruncated?: (() => void) | undefined;
}): MutableFinitePool[] => {
  const { branches, matches, transitions, nonDonorCount, preferNonDonorFirst = true, onTruncated } = params;
  const active = transitions.filter((t) => t.copies > 0);
  if (active.length === 0) {
    return [...branches];
  }
  const out: MutableFinitePool[] = [];
  for (const pool of branches) {
    expandPoolDonorBranch({
      pool,
      matches,
      active,
      nonDonorCount: nonDonorCount?.(pool) ?? 0,
      preferNonDonorFirst,
      onTruncated,
      out,
    });
  }
  return out;
};

const computePoolSealedDebitPlan = (
  ref: BrokenFilledVesselPoolEntry,
  initialRem: number,
  splitAdds: BrokenFilledVesselPoolEntry[],
): {
  readonly rem: number;
  readonly emptiedCopies: number;
  readonly partialLeftover: number;
  readonly totalConsumed: number;
} => {
  const { item, liquid, volumeMicrolitres: prevVol, remainingCount } = ref;
  const isInf = remainingCount === Number.POSITIVE_INFINITY;
  const fullCopies = isInf
    ? Math.floor((initialRem + EPSILON) / prevVol)
    : Math.min(remainingCount, Math.floor((initialRem + EPSILON) / prevVol));
  let rem = Math.max(0, initialRem - fullCopies * prevVol);
  const availAfterFull = isInf ? Number.POSITIVE_INFINITY : remainingCount - fullCopies;
  let partialLeftover = 0;
  let extraEmpty = 0;
  if (rem > EPSILON && availAfterFull > 0) {
    const leftover = prevVol - rem;
    if (leftover > EPSILON) {
      partialLeftover = leftover;
      splitAdds.push({ item, liquid, volumeMicrolitres: leftover, remainingCount: 1 });
    } else {
      extraEmpty = 1;
    }
    rem = 0;
  }
  const emptiedCopies = fullCopies + extraEmpty;
  const totalConsumed = emptiedCopies + (partialLeftover > EPSILON ? 1 : 0);
  return { rem, emptiedCopies, partialLeftover, totalConsumed };
};

const debitSealedVesselEntryAcrossBranches = (params: {
  readonly branches: readonly MutableFinitePool[];
  readonly sfvIdx: number;
  readonly initialRem: number;
  readonly splitAdds: BrokenFilledVesselPoolEntry[];
  readonly onTruncated?: (() => void) | undefined;
}): { readonly rem: number; readonly branches: MutableFinitePool[] } => {
  const { branches, sfvIdx, initialRem, splitAdds, onTruncated } = params;
  const ref = branches[0]?.sealedFilledVessels[sfvIdx];
  if (!ref || ref.remainingCount <= 0 || ref.volumeMicrolitres <= EPSILON || initialRem <= EPSILON) {
    return { rem: initialRem, branches: [...branches] };
  }
  const { item, liquid, volumeMicrolitres: prevVol, remainingCount } = ref;
  const isInf = remainingCount === Number.POSITIVE_INFINITY;
  const hasInfiniteSealed =
    isInf ||
    branches[0]!.sealedFilledVessels.some((e) => e.item === item && e.remainingCount === Number.POSITIVE_INFINITY);
  const { rem, emptiedCopies, partialLeftover, totalConsumed } = computePoolSealedDebitPlan(ref, initialRem, splitAdds);
  if (totalConsumed <= 0) {
    return { rem, branches: [...branches] };
  }
  for (const pool of branches) {
    if (!isInf) {
      pool.sealedFilledVessels[sfvIdx]!.remainingCount -= totalConsumed;
    }
    if (hasInfiniteSealed && emptiedCopies > 0) {
      pool.freedSealedEmpty.set(item, addBoundedBinCount(pool.freedSealedEmpty.get(item) ?? 0, emptiedCopies));
    }
  }
  const transitions: EmbeddedDonorFillTransition[] = [
    ...(emptiedCopies > 0 ? [{ copies: emptiedCopies, nextFill: undefined }] : []),
    ...(partialLeftover > EPSILON
      ? [{ copies: 1, nextFill: { liquid, volumeMicrolitres: partialLeftover, pourable: false } }]
      : []),
  ];
  const nextBranches = applyPoolDonorTransitionsToBranches({
    branches,
    matches: (d) =>
      Boolean(
        d.item === item &&
          d.vesselFill &&
          !d.vesselFill.pourable &&
          !d.vesselFill.broken &&
          d.vesselFill.liquid === liquid &&
          Math.abs(d.vesselFill.volumeMicrolitres - prevVol) <= EPSILON,
      ),
    transitions,
    nonDonorCount: (pool) =>
      computePoolFreeNonDonorCount(
        remainingCount,
        countMatchingPoolSealedEmbeddedDonors(pool.embeddedDonors, item, liquid, prevVol),
      ),
    preferNonDonorFirst: false,
    onTruncated,
  });
  return { rem, branches: nextBranches };
};

const debitSingleCraftingLiquidBranches = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branches: readonly MutableFinitePool[];
  readonly cone: RelevanceCone;
  readonly liq: string;
  readonly need: number;
  readonly onTruncated?: (() => void) | undefined;
}): MutableFinitePool[] => {
  const { index, cone, liq, need, onTruncated } = params;
  const [ref] = params.branches;
  if (!ref || need <= EPSILON) {
    return [...params.branches];
  }
  const matchingIndices = ref.sealedFilledVessels
    .map((sfv, idx) => ({ sfv, idx }))
    .filter(({ sfv }) => sfv.liquid === liq && sfv.remainingCount > 0 && sfv.volumeMicrolitres > EPSILON)
    .sort((a, b) => {
      const aInCone = cone.items.has(a.sfv.item) ? 0 : 1;
      const bInCone = cone.items.has(b.sfv.item) ? 0 : 1;
      return aInCone === bInCone ? a.sfv.volumeMicrolitres - b.sfv.volumeMicrolitres : aInCone - bInCone;
    })
    .map(({ idx }) => idx);
  let curBranches: MutableFinitePool[] = [...params.branches];
  let rem = need;
  const splitAdds: BrokenFilledVesselPoolEntry[] = [];
  for (const sfvIdx of matchingIndices) {
    if (rem <= EPSILON) {
      break;
    }
    ({ rem, branches: curBranches } = debitSealedVesselEntryAcrossBranches({
      branches: curBranches,
      sfvIdx,
      initialRem: rem,
      splitAdds,
      onTruncated,
    }));
  }
  for (const pool of curBranches) {
    compactPoolSealedFilledVessels(pool);
    for (const add of splitAdds) {
      addPoolSealedFilledVessel(pool, { ...add });
    }
    if (rem > EPSILON) {
      debitTransferablePoolLiquid(index, pool, liq, rem);
    }
    syncPoolLiquidKey(pool, liq);
  }
  return curBranches;
};

const debitPoolCraftingLiquidsBranches = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly cone: RelevanceCone;
  readonly liquidSpend: ReadonlyMap<string, number>;
  readonly onTruncated?: (() => void) | undefined;
}): MutableFinitePool[] => {
  const { index, pool, cone, liquidSpend, onTruncated } = params;
  let branches: MutableFinitePool[] = [pool];
  for (const [liq, need] of liquidSpend) {
    if (need > EPSILON) {
      branches = debitSingleCraftingLiquidBranches({ index, branches, cone, liq, need, onTruncated });
    }
  }
  return branches;
};

const decrementPoolCountMapByOne = (map: Map<string, number>, key: string): void => {
  const nextVal = (map.get(key) ?? 0) - 1;
  if (nextVal <= 0) {
    map.delete(key);
  } else {
    map.set(key, nextVal);
  }
};

const collectPositiveDoorKeys = (
  map: ReadonlyMap<string, number>,
  keys: readonly string[],
): { readonly total: number; readonly posKeys: string[] } => {
  let total = 0;
  const posKeys: string[] = [];
  for (const k of keys) {
    const cnt = map.get(k) ?? 0;
    if (cnt > 0) {
      total = addBoundedBinCount(total, cnt);
      posKeys.push(k);
    }
  }
  return { total, posKeys };
};

const decrementDoorLockBranchAtIndex = (params: {
  readonly branch: MutableFinitePool;
  readonly furnId: string;
  readonly posUkd: readonly string[];
  readonly posLkd: readonly string[];
  readonly index: number;
}): void => {
  const { branch, furnId, posUkd, posLkd, index } = params;
  if (index < posUkd.length) {
    decrementPoolCountMapByOne(branch.unlockedKeyedDoors, posUkd[index]!);
    return;
  }
  if (index < posUkd.length + posLkd.length) {
    decrementPoolCountMapByOne(branch.lockedKeyedDoors, posLkd[index - posUkd.length]!);
    if ((branch.lockedDoorFurniture.get(furnId) ?? 0) > 0) {
      decrementPoolCountMapByOne(branch.lockedDoorFurniture, furnId);
    }
    return;
  }
  decrementPoolCountMapByOne(branch.lockedDoorFurniture, furnId);
};

const fixedPoolDoorLockCapSumForFurniture = (
  fixedKeyedDoorCaps: ReadonlyMap<string, number>,
  furnId: string,
): number => {
  const prefix = `${furnId}\0`;
  let total = 0;
  for (const [k, cnt] of fixedKeyedDoorCaps) {
    if (cnt > 0 && k.startsWith(prefix)) {
      total = addBoundedBinCount(total, cnt);
    }
  }
  return total;
};

const stepClampPerKeyedPoolDoorLockState = (params: {
  readonly st: MutableFinitePool;
  readonly furnId: string;
  readonly keyedKeys: readonly string[];
  readonly nonRem: number;
  readonly remCount: number;
  readonly nextFrontier: MutableFinitePool[];
}): boolean => {
  const { st, furnId, keyedKeys, nonRem, remCount, nextFrontier } = params;
  for (const keyed of keyedKeys) {
    const lkd = st.lockedKeyedDoors.get(keyed) ?? 0;
    const ukd = st.unlockedKeyedDoors.get(keyed) ?? 0;
    const fixedCap = Math.min(st.fixedKeyedDoorCaps.get(keyed) ?? 0, nonRem);
    const keyedBound = addBoundedBinCount(fixedCap, remCount);
    if (addBoundedBinCount(lkd, ukd) <= keyedBound) {
      continue;
    }
    const posUkd = ukd > 0 ? [keyed] : [];
    const posLkd = lkd > 0 ? [keyed] : [];
    const count = posUkd.length + posLkd.length;
    for (let i = 0; i < count; i += 1) {
      const branch = i === count - 1 ? st : cloneFinitePool(st);
      decrementDoorLockBranchAtIndex({ branch, furnId, posUkd, posLkd, index: i });
      nextFrontier.push(branch);
    }
    return true;
  }
  return false;
};

const clampDoorLocksOnePass = (params: {
  readonly frontier: readonly MutableFinitePool[];
  readonly furnId: string;
  readonly lkdKeys: readonly string[];
  readonly ukKeys: readonly string[];
  readonly keyedKeys: readonly string[];
  readonly nonRem: number;
  readonly remCount: number;
}): { readonly nextFrontier: MutableFinitePool[]; readonly anyExceeded: boolean } => {
  const { frontier, furnId, lkdKeys, ukKeys, keyedKeys, nonRem, remCount } = params;
  let anyExceeded = false;
  const nextFrontier: MutableFinitePool[] = [];
  for (const st of frontier) {
    if (stepClampPerKeyedPoolDoorLockState({ st, furnId, keyedKeys, nonRem, remCount, nextFrontier })) {
      anyExceeded = true;
      continue;
    }
    const fixedTotalCap = Math.min(fixedPoolDoorLockCapSumForFurniture(st.fixedKeyedDoorCaps, furnId), nonRem);
    const totalBound = addBoundedBinCount(fixedTotalCap, remCount);
    const ldf = st.lockedDoorFurniture.get(furnId) ?? 0;
    const { total: sumLkd, posKeys: posLkd } = collectPositiveDoorKeys(st.lockedKeyedDoors, lkdKeys);
    const { total: sumUkd, posKeys: posUkd } = collectPositiveDoorKeys(st.unlockedKeyedDoors, ukKeys);
    const lockedTotal = Math.max(ldf, sumLkd);
    const total = addBoundedBinCount(lockedTotal, sumUkd);
    const unkeyedLocked = ldf > sumLkd ? 1 : 0;
    const count = posUkd.length + posLkd.length + unkeyedLocked;
    if (total <= totalBound || count === 0) {
      nextFrontier.push(st);
      continue;
    }
    anyExceeded = true;
    for (let i = 0; i < count; i += 1) {
      const branch = i === count - 1 ? st : cloneFinitePool(st);
      decrementDoorLockBranchAtIndex({ branch, furnId, posUkd, posLkd, index: i });
      nextFrontier.push(branch);
    }
  }
  return { nextFrontier, anyExceeded };
};

const collectPoolFurnitureDoorKeys = (
  pool: MutableFinitePool,
  furnId: string,
): { readonly lkdKeys: string[]; readonly ukKeys: string[]; readonly keyedKeys: string[] } => {
  const ukPrefix = `${furnId}\0`;
  const lkdKeys: string[] = [];
  const ukKeys: string[] = [];
  const keyedSet = new Set<string>();
  for (const [k, cnt] of pool.lockedKeyedDoors) {
    if (cnt > 0 && k.startsWith(ukPrefix)) {
      lkdKeys.push(k);
      keyedSet.add(k);
    }
  }
  for (const [k, cnt] of pool.unlockedKeyedDoors) {
    if (cnt > 0 && k.startsWith(ukPrefix)) {
      ukKeys.push(k);
      keyedSet.add(k);
    }
  }
  return { lkdKeys, ukKeys, keyedKeys: [...keyedSet] };
};

const clampPoolDoorLocksToStandingFurniture = (pool: MutableFinitePool, furnId: string): MutableFinitePool[] => {
  const remCount = pool.stock.get(`${FURN_REM_PREFIX}${furnId}`) ?? 0;
  if (remCount === Number.POSITIVE_INFINITY) {
    return [pool];
  }
  const nonRem = addBoundedBinCount(
    pool.stock.get(`${FURN_FIXED_PREFIX}${furnId}`) ?? 0,
    pool.stock.get(`${FURN_ESS_PREFIX}${furnId}`) ?? 0,
  );
  const hasLocked = (pool.lockedDoorFurniture.get(furnId) ?? 0) > 0;
  const { lkdKeys, ukKeys, keyedKeys } = collectPoolFurnitureDoorKeys(pool, furnId);
  if (!hasLocked && keyedKeys.length === 0) {
    return [pool];
  }
  let frontier: MutableFinitePool[] = [pool];
  while (true) {
    const { nextFrontier, anyExceeded } = clampDoorLocksOnePass({
      frontier,
      furnId,
      lkdKeys,
      ukKeys,
      keyedKeys,
      nonRem,
      remCount,
    });
    frontier = nextFrontier;
    if (!anyExceeded) {
      break;
    }
  }
  return frontier;
};

const poolHasServiceQualityItem = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  partNeeds: ReadonlyMap<string, number>,
  need: { readonly q: string; readonly lvl: number },
): boolean => {
  for (const entry of index.itemsByQuality.get(need.q) ?? []) {
    if (entry.level < need.lvl) {
      continue;
    }
    if (
      usableToolCopiesAfterParts({
        total: pool.stock.get(entry.item) ?? 0,
        damagedBins: pool.damagedItems.get(entry.item),
        explicitPristine: pool.pristineItems.get(entry.item),
        reservedTotal: partNeeds.get(entry.item) ?? 0,
      }) >= 1
    ) {
      return true;
    }
  }
  return false;
};

const isMachineFreeQualityProviderInPool = (
  index: StaticReachabilityIndex,
  state: SkillClosureView,
  pool: MutableFinitePool,
  furnId: string,
): boolean => {
  if (hasUnconditionalInfiniteWitness(state, furnId)) {
    return true;
  }
  return witnessesForFurniture(state, furnId).some(
    (w) =>
      w.isZeroPowerResourceInfinite &&
      unrepairedPoolServiceNodes(pool, w).length === 0 &&
      isWitnessReadyInPool({ index, pool, witness: w, state }),
  );
};

const poolHasServiceQualityStation = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly q: string;
  readonly lvl: number;
  readonly excludeFurniture: string;
}): boolean => {
  const { index, state, pool, q, lvl, excludeFurniture } = params;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      if (fId === excludeFurniture || poolFurnitureCount(pool, fId) < 1) {
        continue;
      }
      const def = index.registry.furniture.get(fId);
      if (
        def?.workstation &&
        (def.workstation.qualities[q] ?? 0) >= lvl &&
        (!isMachine(def) || isMachineFreeQualityProviderInPool(index, state, pool, fId))
      ) {
        return true;
      }
    }
  }
  return false;
};

const poolMeetsServiceQualitiesAfterParts = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly partNeeds: ReadonlyMap<string, number>;
  readonly qualities: Readonly<Record<string, number>>;
  readonly excludeFurniture: string;
}): boolean => {
  const { index, state, pool, partNeeds, qualities, excludeFurniture } = params;
  for (const [q, lvl] of Object.entries(qualities)) {
    if (poolHasServiceQualityItem(index, pool, partNeeds, { q, lvl })) {
      continue;
    }
    if (!poolHasServiceQualityStation({ index, state, pool, q, lvl, excludeFurniture })) {
      return false;
    }
  }
  return true;
};

const poolCablesAfterPartNeeds = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  partNeeds: ReadonlyMap<string, number>,
): number => {
  let total = 0;
  for (const cableId of index.cableItems) {
    const qty = pool.stock.get(cableId) ?? 0;
    if (qty === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += Math.max(0, qty - (partNeeds.get(cableId) ?? 0));
  }
  return total;
};

const hasInfiniteDamagedSlot = (slots: readonly { readonly count: number }[] | undefined): boolean =>
  slots?.some((s) => s.count === Number.POSITIVE_INFINITY) ?? false;

const snapshotPoolPristineBeforeInfiniteDamage = (pool: MutableFinitePool, itemId: string): void => {
  const existingSlots = pool.damagedItems.get(itemId);
  if (hasInfiniteDamagedSlot(existingSlots)) {
    return;
  }
  const existingPristine = explicitPoolPristineCount(
    pool.stock.get(itemId) ?? 0,
    existingSlots,
    pool.pristineItems,
    itemId,
  );
  if (existingPristine > 0) {
    pool.pristineItems.set(itemId, existingPristine);
  }
};

const addPoolPristineIfTracked = (pool: MutableFinitePool, itemId: string, delta: number): void => {
  if (delta <= 0 || !hasInfiniteDamagedSlot(pool.damagedItems.get(itemId))) {
    return;
  }
  const cur = pool.pristineItems.get(itemId) ?? 0;
  if (cur === Number.POSITIVE_INFINITY) {
    return;
  }
  pool.pristineItems.set(itemId, addBoundedBinCount(cur, delta));
};

const spendPoolPristineIfTracked = (pool: MutableFinitePool, itemId: string, amount: number): boolean => {
  if (amount <= 0 || !hasInfiniteDamagedSlot(pool.damagedItems.get(itemId))) {
    return true;
  }
  const cur = pool.pristineItems.get(itemId) ?? 0;
  if (cur === Number.POSITIVE_INFINITY) {
    return true;
  }
  if (cur < amount) {
    return false;
  }
  const next = cur - amount;
  if (next <= 0) {
    pool.pristineItems.delete(itemId);
  } else {
    pool.pristineItems.set(itemId, next);
  }
  return true;
};

const explicitPoolPristineCount = (
  total: number,
  slots: readonly DamagedItemSlot[] | undefined,
  pristineItems: ReadonlyMap<string, number>,
  itemId: string,
): number => {
  if (total <= 0) {
    return 0;
  }
  let finiteDamaged = 0;
  let hasInfDamaged = false;
  for (const s of slots ?? []) {
    if (s.count === Number.POSITIVE_INFINITY) {
      hasInfDamaged = true;
    } else {
      finiteDamaged += s.count;
    }
  }
  if (hasInfDamaged) {
    return pristineItems.get(itemId) ?? 0;
  }
  if (total === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(0, total - finiteDamaged);
};

const collectAvailablePoolConditions = (
  total: number,
  slots: readonly DamagedItemSlot[],
  explicitPristine?: number | undefined,
): { readonly cond: number; readonly maxInc: boolean; count: number }[] | 'infinite-pristine' => {
  let hasInfDamaged = false;
  let finiteDamaged = 0;
  const available: { readonly cond: number; readonly maxInc: boolean; count: number }[] = [];
  for (const s of slots) {
    if (s.count === Number.POSITIVE_INFINITY) {
      hasInfDamaged = true;
    } else {
      finiteDamaged += s.count;
    }
    available.push({ cond: slotUpperCondition(s), maxInc: slotMaxInclusive(s), count: s.count });
  }
  if (hasInfDamaged) {
    const pristine = explicitPristine ?? 0;
    if (pristine === Number.POSITIVE_INFINITY) {
      return 'infinite-pristine';
    }
    if (pristine > 0) {
      available.push({ cond: 1, maxInc: true, count: pristine });
    }
    return available;
  }
  if (total === Number.POSITIVE_INFINITY) {
    return 'infinite-pristine';
  }
  const pristine = Math.max(0, total - finiteDamaged);
  if (pristine > 0) {
    available.push({ cond: 1, maxInc: true, count: pristine });
  }
  return available;
};

const poolMeetsItemConditionReqs = (
  pool: MutableFinitePool,
  itemId: string,
  minConditions: readonly number[],
): boolean => {
  if (minConditions.length === 0) {
    return true;
  }
  const total = pool.stock.get(itemId) ?? 0;
  if (total < minConditions.length) {
    return false;
  }
  const slots = (pool.damagedItems.get(itemId) ?? []).filter((s) => s.count > 0);
  if (slots.length === 0) {
    return true;
  }
  const available = collectAvailablePoolConditions(total, slots, pool.pristineItems.get(itemId));
  if (available === 'infinite-pristine') {
    return true;
  }
  available.sort((a, b) => b.cond - a.cond || Number(b.maxInc) - Number(a.maxInc));
  let idx = 0;
  for (const reqMin of minConditions) {
    while (idx < available.length && available[idx]!.count <= 0) {
      idx += 1;
    }
    if (idx >= available.length || !conditionMeetsMinimum(available[idx]!.cond, reqMin, available[idx]!.maxInc)) {
      return false;
    }
    if (available[idx]!.count !== Number.POSITIVE_INFINITY) {
      available[idx]!.count -= 1;
    }
  }
  return true;
};

const poolUpperBoundAtMost = (aCond: number, aInc: boolean, bCond: number, bInc: boolean): boolean =>
  aCond < bCond || (aCond === bCond && (!aInc || bInc));

const decrementPoolDamagedSlot = (
  pool: MutableFinitePool,
  itemId: string,
  list: DamagedItemSlot[],
  slot: DamagedItemSlot,
): void => {
  if (slot.count === Number.POSITIVE_INFINITY) {
    return;
  }
  slot.count -= 1;
  if (slot.count <= 0) {
    const kept = list.filter((s) => s.count > 0);
    if (kept.length === 0) {
      pool.damagedItems.delete(itemId);
    } else {
      pool.damagedItems.set(itemId, kept);
    }
  }
};

const poolHasPristineCopy = (
  total: number,
  list: readonly DamagedItemSlot[],
  explicitPristine?: number | undefined,
): boolean => {
  if (hasInfiniteDamagedSlot(list)) {
    return (explicitPristine ?? 0) >= 1;
  }
  if (total === Number.POSITIVE_INFINITY) {
    return true;
  }
  let totalDamaged = 0;
  for (const slot of list) {
    totalDamaged = addBoundedBinCount(totalDamaged, slot.count);
  }
  return total - totalDamaged >= 1;
};

const MAX_POOL_ITEM_SPEND_BRANCHES = 16;

interface PoolNonCellSpendCandidate {
  readonly slot: DamagedItemSlot | undefined;
  readonly condMin: number;
  readonly condMax: number;
  readonly maxInc: boolean;
}

const poolNonCellCandidateIdentityKey = (cand: PoolNonCellSpendCandidate): string => {
  if (!cand.slot) {
    return 'pristine';
  }
  const close = cand.maxInc ? '' : ')';
  const sup = formatConditionSupportTag(cand.slot.conditionSupport);
  return `dmg:${formatCondNum(cand.condMin)}..${formatCondNum(cand.condMax)}${close}${sup}`;
};

const poolNonCellCandidateDominates = (
  a: PoolNonCellSpendCandidate,
  b: PoolNonCellSpendCandidate,
  ignoreLowCond: boolean,
): boolean =>
  poolUpperBoundAtMost(a.condMax, a.maxInc, b.condMax, b.maxInc) &&
  (ignoreLowCond ||
    (a.condMin >= b.condMin && conditionSupportContainedIn(a.slot?.conditionSupport, b.slot?.conditionSupport)));

const filterParetoMinimalPoolNonCellCandidates = (
  qualifying: readonly PoolNonCellSpendCandidate[],
  ignoreLowCond: boolean,
): PoolNonCellSpendCandidate[] => {
  if (qualifying.length <= 1) {
    return [...qualifying];
  }
  const kept: PoolNonCellSpendCandidate[] = [];
  for (let i = 0; i < qualifying.length; i += 1) {
    const cand = qualifying[i]!;
    const dominated = qualifying.some(
      (other, j) =>
        i !== j &&
        poolNonCellCandidateDominates(other, cand, ignoreLowCond) &&
        (!poolNonCellCandidateDominates(cand, other, ignoreLowCond) || j < i),
    );
    if (!dominated) {
      kept.push(cand);
    }
  }
  return kept;
};

const paretoMinimalQualifyingPoolNonCellCandidates = (params: {
  readonly total: number;
  readonly list: readonly DamagedItemSlot[];
  readonly explicitPristine?: number | undefined;
  readonly minCondition: number;
  readonly ignoreLowCond: boolean;
}): PoolNonCellSpendCandidate[] => {
  const { total, list, explicitPristine, minCondition, ignoreLowCond } = params;
  const qualifying: PoolNonCellSpendCandidate[] = [];
  for (const slot of list) {
    if (slot.count > 0 && conditionMeetsMinimum(slotUpperCondition(slot), minCondition, slotMaxInclusive(slot))) {
      qualifying.push({
        slot,
        condMin: slot.condition,
        condMax: slotUpperCondition(slot),
        maxInc: slotMaxInclusive(slot),
      });
    }
  }
  if (poolHasPristineCopy(total, list, explicitPristine)) {
    qualifying.push({ slot: undefined, condMin: 1, condMax: 1, maxInc: true });
  }
  return filterParetoMinimalPoolNonCellCandidates(qualifying, ignoreLowCond);
};

const poolCellBinSpendDominates = (params: {
  readonly registry: Registry;
  readonly itemId: string;
  readonly a: ConsumableCellBin;
  readonly b: ConsumableCellBin;
  readonly ignoreLowCond: boolean;
}): boolean => {
  const { registry, itemId, a, b, ignoreLowCond } = params;
  return (
    cellBinChargeAtMost(registry, itemId, a, b) &&
    poolUpperBoundAtMost(
      poolCellBinCondMax(a),
      poolCellBinCondMaxInclusive(a),
      poolCellBinCondMax(b),
      poolCellBinCondMaxInclusive(b),
    ) &&
    (ignoreLowCond ||
      (poolCellBinCondMin(a) >= poolCellBinCondMin(b) &&
        conditionSupportContainedIn(a.conditionSupport, b.conditionSupport)))
  );
};

const paretoMinimalQualifyingPoolCellBins = (params: {
  readonly registry: Registry;
  readonly itemId: string;
  readonly list: readonly ConsumableCellBin[];
  readonly minCondition: number;
  readonly ignoreLowCond?: boolean | undefined;
}): ConsumableCellBin[] => {
  const { registry, itemId, list, minCondition, ignoreLowCond = false } = params;
  const qualifying = list.filter(
    (b) => b.count > 0 && conditionMeetsMinimum(poolCellBinCondMax(b), minCondition, poolCellBinCondMaxInclusive(b)),
  );
  if (qualifying.length <= 1) {
    return qualifying;
  }
  const kept: ConsumableCellBin[] = [];
  for (let i = 0; i < qualifying.length; i += 1) {
    const cand = qualifying[i]!;
    let dominated = false;
    for (let j = 0; j < qualifying.length; j += 1) {
      if (i === j) {
        continue;
      }
      const other = qualifying[j]!;
      if (
        poolCellBinSpendDominates({ registry, itemId, a: other, b: cand, ignoreLowCond }) &&
        (!poolCellBinSpendDominates({ registry, itemId, a: cand, b: other, ignoreLowCond }) || j < i)
      ) {
        dominated = true;
        break;
      }
    }
    if (!dominated) {
      kept.push(cand);
    }
  }
  kept.sort((a, b) => {
    const chargeDiff = compareCellBinCharge(a, b);
    if (chargeDiff !== 0) {
      return chargeDiff;
    }
    const maxDiff = poolCellBinCondMax(a) - poolCellBinCondMax(b);
    if (maxDiff !== 0) {
      return maxDiff;
    }
    return poolCellBinCondMin(b) - poolCellBinCondMin(a);
  });
  return kept;
};

const poolItemBinStateSignature = (pool: MutableFinitePool, itemId: string): string => {
  const cells = (pool.consumableCells.get(itemId) ?? [])
    .filter((b) => b.count > 0)
    .map((b) => `${poolCellBinIdentityKey(b)}:${b.count}`)
    .sort(compareCodeUnits)
    .join(',');
  const dmgs = (pool.damagedItems.get(itemId) ?? [])
    .filter((s) => s.count > 0)
    .map(formatDamagedItemSlot)
    .sort(compareCodeUnits)
    .join(',');
  const donors =
    pool.embeddedDonors.length === 0
      ? ''
      : pool.embeddedDonors
          .filter((d) => d.item === itemId && d.remainingCount > 0)
          .map((d) => `${embeddedDonorProfileKey(d)}:${d.remainingCount}`)
          .sort(compareCodeUnits)
          .join(',');
  const pristine = pool.pristineItems.get(itemId);
  const base = pristine === undefined ? `${cells}|${dmgs}` : `${cells}|${dmgs}|p:${pristine}`;
  return donors ? `${base}|em:${donors}` : base;
};

const poolItemsBinStateSignature = (pool: MutableFinitePool, itemIds: readonly string[]): string =>
  itemIds.length === 1
    ? poolItemBinStateSignature(pool, itemIds[0]!)
    : itemIds.map((id) => `${id}=${poolItemBinStateSignature(pool, id)}`).join(';');

const spendChosenPoolCellBinForItem = (pool: MutableFinitePool, itemId: string, chosen: ConsumableCellBin): boolean => {
  const list = pool.consumableCells.get(itemId);
  const match = list?.find((b) => b.count > 0 && poolCellBinIdentityKey(b) === poolCellBinIdentityKey(chosen));
  if (!(list && match)) {
    return false;
  }
  if (match.count !== Number.POSITIVE_INFINITY) {
    match.count -= 1;
    if (match.count <= 0) {
      const kept = list.filter((b) => b.count > 0);
      if (kept.length === 0) {
        pool.consumableCells.delete(itemId);
      } else {
        pool.consumableCells.set(itemId, kept);
      }
    }
  }
  if (poolCellBinIsPristine(match)) {
    if (!spendPoolPristineIfTracked(pool, itemId, 1)) {
      return false;
    }
  } else {
    decrementMatchingPoolDamagedSlot({
      pool,
      itemId,
      count: 1,
      condition: poolCellBinCondMin(match),
      maxCondition: match.maxCondition,
      maxInclusive: poolCellBinCondMaxInclusive(match),
      conditionSupport: match.conditionSupport,
    });
  }
  return spendPoolItemUnclamped(pool, itemId, 1);
};

const spendChosenPoolNonCellCandidate = (
  pool: MutableFinitePool,
  itemId: string,
  cand: PoolNonCellSpendCandidate,
): boolean => {
  if (cand.slot !== undefined) {
    const list = pool.damagedItems.get(itemId);
    const match = list?.find(
      (s) =>
        s.count > 0 &&
        damagedSlotMatches({
          slot: s,
          condition: cand.slot!.condition,
          maxCondition: cand.slot!.maxCondition,
          maxInclusive: cand.maxInc,
          conditionSupport: cand.slot!.conditionSupport,
        }),
    );
    if (!(list && match)) {
      return false;
    }
    decrementPoolDamagedSlot(pool, itemId, list, match);
  } else if (!spendPoolPristineIfTracked(pool, itemId, 1)) {
    return false;
  }
  return spendPoolItemUnclamped(pool, itemId, 1);
};

interface PoolServiceRepairBranch {
  readonly pool: MutableFinitePool;
  readonly spentCellBins: readonly string[];
}

const pushUniquePoolServicePartBranch = (params: {
  readonly child: PoolServiceRepairBranch;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: PoolServiceRepairBranch[];
}): boolean => {
  const { child, trackedItemIds, seen, out } = params;
  const sig = poolItemsBinStateSignature(child.pool, trackedItemIds);
  if (seen.has(sig)) {
    return false;
  }
  if (out.length >= MAX_POOL_ITEM_SPEND_BRANCHES) {
    return true;
  }
  seen.add(sig);
  out.push(child);
  return false;
};

let skillServiceSpendClones = 0;

export const getSkillServiceSpendClones = (): number => skillServiceSpendClones;

const appendPoolCellServicePartBranches = (params: {
  readonly registry: Registry;
  readonly branch: PoolServiceRepairBranch;
  readonly itemId: string;
  readonly cellList: readonly ConsumableCellBin[];
  readonly minCondition: number;
  readonly ignoreLowCond: boolean;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: PoolServiceRepairBranch[];
}): boolean => {
  const { registry, branch, itemId, cellList, minCondition, ignoreLowCond, trackedItemIds, seen, out } = params;
  const candidates = paretoMinimalQualifyingPoolCellBins({
    registry,
    itemId,
    list: cellList,
    minCondition,
    ignoreLowCond,
  });
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i]!;
    let childPool: MutableFinitePool;
    if (i === candidates.length - 1) {
      childPool = branch.pool;
    } else {
      skillServiceSpendClones += 1;
      childPool = cloneFinitePool(branch.pool);
    }
    if (
      spendChosenPoolCellBinForItem(childPool, itemId, cand) &&
      pushUniquePoolServicePartBranch({
        child: {
          pool: childPool,
          spentCellBins: [...branch.spentCellBins, `${itemId}:${poolCellBinIdentityKey(cand)}`],
        },
        trackedItemIds,
        seen,
        out,
      })
    ) {
      return true;
    }
  }
  return false;
};

const appendPoolNonCellServicePartBranches = (params: {
  readonly branch: PoolServiceRepairBranch;
  readonly itemId: string;
  readonly total: number;
  readonly list: readonly DamagedItemSlot[];
  readonly minCondition: number;
  readonly ignoreLowCond: boolean;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: PoolServiceRepairBranch[];
}): boolean => {
  const { branch, itemId, total, list, minCondition, ignoreLowCond, trackedItemIds, seen, out } = params;
  const candidates = paretoMinimalQualifyingPoolNonCellCandidates({
    total,
    list,
    explicitPristine: branch.pool.pristineItems.get(itemId),
    minCondition,
    ignoreLowCond,
  });
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i]!;
    let childPool: MutableFinitePool;
    if (i === candidates.length - 1) {
      childPool = branch.pool;
    } else {
      skillServiceSpendClones += 1;
      childPool = cloneFinitePool(branch.pool);
    }
    if (
      spendChosenPoolNonCellCandidate(childPool, itemId, cand) &&
      pushUniquePoolServicePartBranch({
        child: {
          pool: childPool,
          spentCellBins: [...branch.spentCellBins, `${itemId}:${poolNonCellCandidateIdentityKey(cand)}`],
        },
        trackedItemIds,
        seen,
        out,
      })
    ) {
      return true;
    }
  }
  return false;
};

const appendPoolServicePartBranches = (params: {
  readonly registry: Registry;
  readonly branch: PoolServiceRepairBranch;
  readonly itemId: string;
  readonly minCondition: number;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: PoolServiceRepairBranch[];
}): boolean => {
  const { registry, branch, itemId, minCondition, trackedItemIds, seen, out } = params;
  const { pool } = branch;
  const total = pool.stock.get(itemId) ?? 0;
  if (total < 1) {
    return false;
  }
  const ignoreLowCond = Boolean(pool.dropDamagedOnSpend?.has(itemId));
  const cellList = pool.consumableCells.get(itemId);
  if (cellList) {
    return appendPoolCellServicePartBranches({
      registry,
      branch,
      itemId,
      cellList,
      minCondition,
      ignoreLowCond,
      trackedItemIds,
      seen,
      out,
    });
  }
  const list = pool.damagedItems.get(itemId);
  if (!list || list.length === 0) {
    return (
      spendPoolItemUnclamped(pool, itemId, 1) &&
      pushUniquePoolServicePartBranch({ child: branch, trackedItemIds, seen, out })
    );
  }
  return appendPoolNonCellServicePartBranches({
    branch,
    itemId,
    total,
    list,
    minCondition,
    ignoreLowCond,
    trackedItemIds,
    seen,
    out,
  });
};

const totalPoolCellBinCount = (list: readonly ConsumableCellBin[]): number => {
  let total = 0;
  for (const b of list) {
    total = addBoundedBinCount(total, b.count);
  }
  return total;
};

interface PoolFrontierSpendEntry {
  readonly pool: MutableFinitePool;
  readonly rem: number;
}

const pushUniquePoolFrontierSpendEntry = (params: {
  readonly entry: PoolFrontierSpendEntry;
  readonly itemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: PoolFrontierSpendEntry[];
}): boolean => {
  const { entry, itemIds, seen, out } = params;
  const sig = `${entry.rem}|${poolItemsBinStateSignature(entry.pool, itemIds)}`;
  if (seen.has(sig)) {
    return false;
  }
  if (out.length >= MAX_POOL_ITEM_SPEND_BRANCHES) {
    return true;
  }
  seen.add(sig);
  out.push(entry);
  return false;
};

const isDualRolePoolNonCellItem = (pool: MutableFinitePool, itemId: string): boolean => {
  const dmgList = pool.damagedItems.get(itemId);
  return Boolean(
    dmgList && dmgList.length > 0 && !pool.dropDamagedOnSpend?.has(itemId) && pool.serviceConditionItems?.has(itemId),
  );
};

const preparePoolFrontierCellSpendEntry = (params: {
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly amount: number;
  readonly have: number;
  readonly cellList: readonly ConsumableCellBin[];
}): PoolFrontierSpendEntry | undefined => {
  const { pool, itemId, amount, have, cellList } = params;
  const totalCells = totalPoolCellBinCount(cellList);
  const untracked = totalCells === Number.POSITIVE_INFINITY ? 0 : Math.max(0, have - totalCells);
  const spendUntracked = Math.min(amount, untracked);
  if (spendUntracked > EPSILON) {
    if (!spendPoolItemUnclamped(pool, itemId, spendUntracked)) {
      return undefined;
    }
    clampDamagedItemsToStock(pool, itemId);
  }
  const remAmount = amount - spendUntracked;
  if (remAmount <= EPSILON) {
    return { pool, rem: 0 };
  }
  if (cellList.length <= 1) {
    return spendPoolItem(pool, itemId, remAmount) ? { pool, rem: 0 } : undefined;
  }
  return { pool, rem: Math.round(remAmount) };
};

const preparePoolFrontierSpendEntry = (
  pool: MutableFinitePool,
  itemId: string,
  amount: number,
): PoolFrontierSpendEntry | undefined => {
  const have = pool.stock.get(itemId) ?? 0;
  if (have === Number.POSITIVE_INFINITY) {
    return { pool, rem: 0 };
  }
  if (have < amount - EPSILON) {
    return undefined;
  }
  const cellList = pool.consumableCells.get(itemId);
  if (cellList && cellList.length > 0) {
    return preparePoolFrontierCellSpendEntry({ pool, itemId, amount, have, cellList });
  }
  if (isDualRolePoolNonCellItem(pool, itemId)) {
    return { pool, rem: Math.round(amount) };
  }
  return spendPoolItem(pool, itemId, amount) ? { pool, rem: 0 } : undefined;
};

const expandPoolFrontierSingleCellUnit = (params: {
  readonly registry: Registry;
  readonly entry: PoolFrontierSpendEntry;
  readonly itemId: string;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: PoolFrontierSpendEntry[];
}): boolean => {
  const { registry, entry, itemId, trackedItemIds, seen, out } = params;
  const list = entry.pool.consumableCells.get(itemId) ?? [];
  const cands = paretoMinimalQualifyingPoolCellBins({
    registry,
    itemId,
    list,
    minCondition: 0,
    ignoreLowCond: Boolean(entry.pool.dropDamagedOnSpend?.has(itemId)),
  });
  for (let i = 0; i < cands.length; i += 1) {
    const child = i === cands.length - 1 ? entry.pool : cloneFinitePool(entry.pool);
    if (
      spendChosenPoolCellBinForItem(child, itemId, cands[i]!) &&
      pushUniquePoolFrontierSpendEntry({
        entry: { pool: child, rem: entry.rem - 1 },
        itemIds: trackedItemIds,
        seen,
        out,
      })
    ) {
      return true;
    }
  }
  return false;
};

const expandPoolFrontierSingleDualNonCellUnit = (params: {
  readonly entry: PoolFrontierSpendEntry;
  readonly itemId: string;
  readonly trackedItemIds: readonly string[];
  readonly seen: Set<string>;
  readonly out: PoolFrontierSpendEntry[];
}): boolean => {
  const { entry, itemId, trackedItemIds, seen, out } = params;
  const total = entry.pool.stock.get(itemId) ?? 0;
  const list = entry.pool.damagedItems.get(itemId);
  if (!list || list.length === 0) {
    if (spendPoolItem(entry.pool, itemId, 1)) {
      return pushUniquePoolFrontierSpendEntry({
        entry: { pool: entry.pool, rem: entry.rem - 1 },
        itemIds: trackedItemIds,
        seen,
        out,
      });
    }
    return false;
  }
  const cands = paretoMinimalQualifyingPoolNonCellCandidates({
    total,
    list,
    explicitPristine: entry.pool.pristineItems.get(itemId),
    minCondition: 0,
    ignoreLowCond: false,
  });
  for (let i = 0; i < cands.length; i += 1) {
    const child = i === cands.length - 1 ? entry.pool : cloneFinitePool(entry.pool);
    if (
      spendChosenPoolNonCellCandidate(child, itemId, cands[i]!) &&
      pushUniquePoolFrontierSpendEntry({
        entry: { pool: child, rem: entry.rem - 1 },
        itemIds: trackedItemIds,
        seen,
        out,
      })
    ) {
      return true;
    }
  }
  return false;
};

const stepPoolFrontierItemUnit = (params: {
  readonly registry: Registry;
  readonly entries: readonly PoolFrontierSpendEntry[];
  readonly itemId: string;
  readonly trackedItemIds: readonly string[];
  readonly onTruncated?: (() => void) | undefined;
}): PoolFrontierSpendEntry[] => {
  const { registry, entries, itemId, trackedItemIds, onTruncated } = params;
  const nextEntries: PoolFrontierSpendEntry[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.rem <= 0) {
      if (pushUniquePoolFrontierSpendEntry({ entry, itemIds: trackedItemIds, seen, out: nextEntries })) {
        onTruncated?.();
        return nextEntries;
      }
      continue;
    }
    const truncated =
      (entry.pool.consumableCells.get(itemId)?.length ?? 0) > 0
        ? expandPoolFrontierSingleCellUnit({ registry, entry, itemId, trackedItemIds, seen, out: nextEntries })
        : expandPoolFrontierSingleDualNonCellUnit({ entry, itemId, trackedItemIds, seen, out: nextEntries });
    if (truncated) {
      onTruncated?.();
      return nextEntries;
    }
  }
  return nextEntries;
};

const isPoolDonorEligibleForSolidSpend = (d: EmbeddedDonorPoolEntry, itemId: string): boolean => {
  if (d.item !== itemId || d.remainingCount <= 0) {
    return false;
  }
  const vf = d.vesselFill;
  return !(vf?.broken || (vf && !vf.pourable));
};

const totalPoolEmbeddedDonorCount = (donors: readonly EmbeddedDonorPoolEntry[], itemId: string): number => {
  let total = 0;
  for (const d of donors) {
    if (d.item === itemId && d.remainingCount > 0) {
      total = addBoundedBinCount(total, d.remainingCount);
    }
  }
  return total;
};

const sumPoolVesselEntriesForItem = (entries: readonly BrokenFilledVesselPoolEntry[], itemId: string): number => {
  let total = 0;
  for (const e of entries) {
    if (e.item === itemId && e.remainingCount > 0) {
      total = addBoundedBinCount(total, e.remainingCount);
    }
  }
  return total;
};

const countPoolNonDonorOccupiedForSolidSpend = (pool: MutableFinitePool, itemId: string): number => {
  const totalBroken = sumPoolVesselEntriesForItem(pool.brokenFilledVessels, itemId);
  const totalSealed = sumPoolVesselEntriesForItem(pool.sealedFilledVessels, itemId);
  let donorBroken = 0;
  let donorSealed = 0;
  for (const d of pool.embeddedDonors) {
    if (d.item !== itemId || d.remainingCount <= 0 || !d.vesselFill) {
      continue;
    }
    if (d.vesselFill.broken) {
      donorBroken = addBoundedBinCount(donorBroken, d.remainingCount);
    } else if (!d.vesselFill.pourable) {
      donorSealed = addBoundedBinCount(donorSealed, d.remainingCount);
    }
  }
  const nonDonorBroken = subtractInfiniteBounded(totalBroken, donorBroken);
  const nonDonorSealed = subtractInfiniteBounded(totalSealed, donorSealed);
  return addBoundedBinCount(nonDonorBroken, nonDonorSealed);
};

const expandSinglePoolSolidSpendDonorDrops = (params: {
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly amount: number;
  readonly onTruncated?: (() => void) | undefined;
  readonly out: MutableFinitePool[];
}): void => {
  const { pool, itemId, amount, onTruncated, out } = params;
  const have = pool.stock.get(itemId) ?? 0;
  if (have === Number.POSITIVE_INFINITY || amount <= EPSILON || pool.embeddedDonors.length === 0) {
    out.push(pool);
    return;
  }
  const totalAllDonors = totalPoolEmbeddedDonorCount(pool.embeddedDonors, itemId);
  if (totalAllDonors <= 0) {
    out.push(pool);
    return;
  }
  const totalNonDonor = subtractInfiniteBounded(have, totalAllDonors);
  const nonDonorOccupied = countPoolNonDonorOccupiedForSolidSpend(pool, itemId);
  const freeNonDonor = subtractInfiniteBounded(totalNonDonor, nonDonorOccupied);
  const excess = freeNonDonor === Number.POSITIVE_INFINITY ? 0 : Math.max(0, Math.round(amount) - freeNonDonor);
  if (excess <= 0) {
    out.push(pool);
    return;
  }
  const { groups, activeTransitions, plans, truncated } = planEmbeddedDonorProfileTransitions({
    donors: pool.embeddedDonors,
    matches: (d) => isPoolDonorEligibleForSolidSpend(d, itemId),
    transitions: [{ copies: excess, nextFill: undefined, drop: true }],
    maxBranches: MAX_DONOR_PROFILE_BRANCHES,
  });
  if (truncated) {
    onTruncated?.();
  }
  if (plans.length === 0) {
    out.push(pool);
    return;
  }
  if (plans.length === 1) {
    applyEmbeddedDonorTransitionPlan({ donors: pool.embeddedDonors, groups, activeTransitions, plan: plans[0]! });
    out.push(pool);
    return;
  }
  for (let k = 0; k < plans.length; k += 1) {
    if (out.length >= MAX_DONOR_PROFILE_BRANCHES) {
      onTruncated?.();
      break;
    }
    const next = k === plans.length - 1 ? pool : cloneFinitePool(pool);
    applyEmbeddedDonorTransitionPlan({ donors: next.embeddedDonors, groups, activeTransitions, plan: plans[k]! });
    out.push(next);
  }
};

const expandPoolSolidSpendDonorDrops = (params: {
  readonly pools: MutableFinitePool[];
  readonly itemId: string;
  readonly amount: number;
  readonly onTruncated?: (() => void) | undefined;
}): MutableFinitePool[] => {
  const { pools, itemId, amount, onTruncated } = params;
  if (amount <= EPSILON || pools.length === 0) {
    return pools;
  }
  const out: MutableFinitePool[] = [];
  for (const pool of pools) {
    expandSinglePoolSolidSpendDonorDrops({ pool, itemId, amount, onTruncated, out });
  }
  return out;
};

const spendPoolItemOnFrontier = (params: {
  readonly registry: Registry;
  readonly pools: MutableFinitePool[];
  readonly itemId: string;
  readonly amount: number;
  readonly trackedItemIds: readonly string[];
  readonly onTruncated?: (() => void) | undefined;
  readonly skipDonorBranching?: boolean | undefined;
}): MutableFinitePool[] => {
  const { registry, pools, itemId, amount, trackedItemIds, onTruncated, skipDonorBranching = false } = params;
  if (amount <= EPSILON) {
    return pools;
  }
  const donorExpanded = skipDonorBranching
    ? pools
    : expandPoolSolidSpendDonorDrops({ pools, itemId, amount, onTruncated });
  let entries: PoolFrontierSpendEntry[] = [];
  for (const pool of donorExpanded) {
    const prepared = preparePoolFrontierSpendEntry(pool, itemId, amount);
    if (prepared) {
      entries.push(prepared);
    }
  }
  while (entries.length > 0 && entries.some((e) => e.rem > 0)) {
    entries = stepPoolFrontierItemUnit({ registry, entries, itemId, trackedItemIds, onTruncated });
  }
  return entries.map((e) => e.pool);
};

const spendPoolItemBranches = (params: {
  readonly registry: Registry;
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly amount: number;
  readonly onTruncated?: (() => void) | undefined;
  readonly skipDonorBranching?: boolean | undefined;
}): MutableFinitePool[] => {
  const { registry, pool, itemId, amount, onTruncated, skipDonorBranching } = params;
  return spendPoolItemOnFrontier({
    registry,
    pools: [pool],
    itemId,
    amount,
    trackedItemIds: [itemId],
    onTruncated,
    skipDonorBranching,
  });
};

const poolItemSpendHasAmbiguousBins = (pool: MutableFinitePool, itemId: string): boolean => {
  const have = pool.stock.get(itemId) ?? 0;
  if (have === Number.POSITIVE_INFINITY) {
    return false;
  }
  const cellList = pool.consumableCells.get(itemId);
  if (cellList && cellList.length > 1) {
    return true;
  }
  const dmgList = pool.damagedItems.get(itemId);
  return Boolean(
    dmgList && dmgList.length > 0 && !pool.dropDamagedOnSpend?.has(itemId) && pool.serviceConditionItems?.has(itemId),
  );
};

const collectPoolServicePartMinsByItem = (unrepaired: readonly PowerWitnessServiceNode[]): Map<string, number[]> => {
  const byItem = new Map<string, number[]>();
  for (const sn of unrepaired) {
    for (const req of sn.partRequirements) {
      const list = byItem.get(req.item);
      if (list) {
        list.push(req.minCondition);
      } else {
        byItem.set(req.item, [req.minCondition]);
      }
    }
  }
  return byItem;
};

const spendPoolServicePartStepUnique = (params: {
  readonly registry: Registry;
  readonly branches: PoolServiceRepairBranch[];
  readonly itemId: string;
  readonly minCond: number;
  readonly trackedItemIds: readonly string[];
  readonly onTruncated?: (() => void) | undefined;
}): PoolServiceRepairBranch[] => {
  const { registry, branches, itemId, minCond, trackedItemIds, onTruncated } = params;
  const nextBranches: PoolServiceRepairBranch[] = [];
  const seen = new Set<string>();
  for (const br of branches) {
    const donorPools = expandPoolSolidSpendDonorDrops({
      pools: [br.pool],
      itemId,
      amount: 1,
      onTruncated,
    });
    for (const dPool of donorPools) {
      if (
        appendPoolServicePartBranches({
          registry,
          branch: { pool: dPool, spentCellBins: br.spentCellBins },
          itemId,
          minCondition: minCond,
          trackedItemIds,
          seen,
          out: nextBranches,
        })
      ) {
        onTruncated?.();
        return nextBranches;
      }
    }
  }
  return nextBranches;
};

const applyWitnessServiceRepairToPoolBranches = (
  registry: Registry,
  basePool: MutableFinitePool,
  unrepaired: readonly PowerWitnessServiceNode[],
  onTruncated?: (() => void) | undefined,
): PoolServiceRepairBranch[] => {
  const byItem = collectPoolServicePartMinsByItem(unrepaired);
  let branches: PoolServiceRepairBranch[] = [{ pool: cloneFinitePool(basePool), spentCellBins: [] }];
  const trackedItemIds: string[] = [];
  for (const [itemId, mins] of byItem) {
    trackedItemIds.push(itemId);
    mins.sort((a, b) => a - b);
    for (const minCond of mins) {
      branches = spendPoolServicePartStepUnique({ registry, branches, itemId, minCond, trackedItemIds, onTruncated });
      if (branches.length === 0) {
        return [];
      }
    }
  }
  for (const br of branches) {
    for (const sn of unrepaired) {
      br.pool.repairedPowerNodes.add(sn.nodeId);
      if (resolveGeneratorHousingBurnSpec(registry, sn.furniture) !== undefined) {
        br.pool.repairedGenFurniture.add(sn.furniture);
      }
    }
  }
  return branches;
};

const countStringIds = (items: readonly string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return counts;
};

const mergeMaxLevelMap = (target: Record<string, number>, source: Readonly<Record<string, number>>): void => {
  for (const [k, v] of Object.entries(source)) {
    if (v > (target[k] ?? 0)) {
      target[k] = v;
    }
  }
};

const collectPoolServiceNeeds = (
  unrepaired: readonly PowerWitnessServiceNode[],
): {
  readonly partNeeds: Map<string, number>;
  readonly partReqs: Map<string, number[]>;
  readonly qualities: Record<string, number>;
  readonly reqSkills: Record<string, number>;
} => {
  const partNeeds = new Map<string, number>();
  const allReqs: ServicePartRequirement[] = [];
  const qualities: Record<string, number> = {};
  const reqSkills: Record<string, number> = {};
  for (const sn of unrepaired) {
    for (const p of sn.parts) {
      partNeeds.set(p, (partNeeds.get(p) ?? 0) + 1);
    }
    allReqs.push(...sn.partRequirements);
    mergeMaxLevelMap(qualities, sn.qualities);
    mergeMaxLevelMap(reqSkills, sn.skills);
  }
  return { partNeeds, partReqs: groupPartRequirements(allReqs), qualities, reqSkills };
};

const poolSatisfiesWitnessBaseNodes = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  witness: PowerGridWitness,
): boolean => {
  for (const tag of witness.exclusiveChoices) {
    if (getCommittedChoiceCount(pool, tag.group, tag.variant) < (tag.minCount ?? 1)) {
      return false;
    }
  }
  for (const [entId, need] of countStringIds(witness.requiredCraftedEntities)) {
    if ((pool.stock.get(`${PROD_FURN_PREFIX}${entId}`) ?? 0) < need || poolFurnitureCount(pool, entId) < need) {
      return false;
    }
  }
  for (const [fId, need] of countStringIds(witness.nodes.map((n) => n.furniture))) {
    if (poolSurvivingPowerFurnCount(index, pool, fId) < need) {
      return false;
    }
  }
  return true;
};

const poolMeetsServiceSkillReqs = (
  index: StaticReachabilityIndex,
  reqSkills: Readonly<Record<string, number>>,
  activeSkills: ReadonlyMap<string, number> | undefined,
): boolean => {
  if (!activeSkills) {
    return true;
  }
  for (const [r, lvl] of Object.entries(reqSkills)) {
    if (claimed(index.registry.skills, r) && (activeSkills.get(r) ?? 0) < lvl) {
      return false;
    }
  }
  return true;
};

const poolSatisfiesWitnessService = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly witness: PowerGridWitness;
  readonly unrepaired: readonly PowerWitnessServiceNode[];
  readonly state?: SkillClosureView | undefined;
  readonly skills?: ReadonlyMap<string, number> | undefined;
}): boolean => {
  const { index, pool, witness, unrepaired, state, skills } = params;
  const { partNeeds, partReqs, qualities, reqSkills } = collectPoolServiceNeeds(unrepaired);
  if (!poolMeetsServiceSkillReqs(index, reqSkills, skills ?? state?.skills)) {
    return false;
  }
  for (const [partId, need] of partNeeds) {
    if ((pool.stock.get(partId) ?? 0) < need) {
      return false;
    }
  }
  for (const [partId, mins] of partReqs) {
    if (!poolMeetsItemConditionReqs(pool, partId, mins)) {
      return false;
    }
  }
  if (witness.cablesNeeded > 0 && poolCablesAfterPartNeeds(index, pool, partNeeds) < witness.cablesNeeded) {
    return false;
  }
  return (
    !state ||
    poolMeetsServiceQualitiesAfterParts({
      index,
      state,
      pool,
      partNeeds,
      qualities,
      excludeFurniture: witness.targetFurniture,
    })
  );
};

const isWitnessReadyInPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly witness: PowerGridWitness;
  readonly state?: SkillClosureView | undefined;
  readonly skills?: ReadonlyMap<string, number> | undefined;
}): boolean => {
  const { index, pool, witness, state, skills } = params;
  if (!poolSatisfiesWitnessBaseNodes(index, pool, witness)) {
    return false;
  }
  const unrepaired = unrepairedPoolServiceNodes(pool, witness);
  if (unrepaired.length === 0) {
    return witness.cablesNeeded <= 0 || poolCableCount(index, pool) >= witness.cablesNeeded;
  }
  return poolSatisfiesWitnessService({ index, pool, witness, unrepaired, state, skills });
};

const poolWorkstationActive = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly segments: readonly PowerPhaseSegment[];
  readonly furnitureId: string;
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): boolean => {
  const { index, state, pool, segments, furnitureId, onPowerBindingTruncated } = params;
  if (poolFurnitureCount(pool, furnitureId) < 1) {
    return false;
  }
  const def = index.registry.furniture.get(furnitureId);
  if (!def?.workstation) {
    return false;
  }
  if (!isMachine(def) || hasUnconditionalInfiniteWitness(state, furnitureId)) {
    return true;
  }
  let anyTruncated = false;
  for (const w of witnessesForFurniture(state, furnitureId)) {
    if (!isWitnessReadyInPool({ index, pool, witness: w, state })) {
      continue;
    }
    if (w.isZeroPowerResourceInfinite) {
      return true;
    }
    const res = simulatePowerWitnessForDuration({
      witness: w,
      durationGameSeconds: 1,
      segments,
      genOwnFuelLitres: pool.powerGenFuel,
      batteryStoredWh: pool.powerBatWh,
      liquidVolumeMicrolitres: extractTransferablePoolLiquidMap(index, pool),
    });
    if (res.ok) {
      return true;
    }
    if (res.truncated) {
      anyTruncated = true;
    }
  }
  if (anyTruncated) {
    onPowerBindingTruncated?.();
  }
  return false;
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
    if (
      usableToolCopiesAfterParts({
        total: pool.stock.get(entry.item) ?? 0,
        damagedBins: pool.damagedItems.get(entry.item),
        explicitPristine: pool.pristineItems.get(entry.item),
        reservedTotal: required.excludeItem === entry.item ? 1 : 0,
      }) >= 1
    ) {
      return true;
    }
  }
  return false;
};

const poolMeetsQualityViaWorkstation = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly segments: readonly PowerPhaseSegment[];
  readonly quality: string;
  readonly level: number;
  readonly excludeFurniture?: string | undefined;
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): boolean => {
  const { index, state, pool, segments, quality, level, excludeFurniture, onPowerBindingTruncated } = params;
  const { registry } = index;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const furnId of furnIds) {
      const def = registry.furniture.get(furnId);
      if (!def?.workstation || (def.workstation.qualities[quality] ?? 0) < level) {
        continue;
      }
      const need = excludeFurniture === furnId ? 2 : 1;
      if (
        poolFurnitureCount(pool, furnId) >= need &&
        poolWorkstationActive({ index, state, pool, segments, furnitureId: furnId, onPowerBindingTruncated })
      ) {
        return true;
      }
    }
  }
  return false;
};

/** Checks quality satisfaction strictly against SURVIVING tools & operational workstations in `pool`. */
const poolMeetsQualities = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly segments: readonly PowerPhaseSegment[];
  readonly qualities: Readonly<Record<string, number>> | undefined;
  readonly exclude?: { readonly item?: string; readonly furniture?: string } | undefined;
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): boolean => {
  const { index, state, pool, segments, qualities, exclude, onPowerBindingTruncated } = params;
  if (!qualities) {
    return true;
  }
  return Object.entries(qualities).every(
    ([quality, level]) =>
      poolMeetsQualityViaItem(index, pool, quality, { level, excludeItem: exclude?.item }) ||
      poolMeetsQualityViaWorkstation({
        index,
        state,
        pool,
        segments,
        quality,
        level,
        excludeFurniture: exclude?.furniture,
        onPowerBindingTruncated,
      }),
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
    if (
      entry.level > best &&
      usableToolCopiesAfterParts({
        total: pool.stock.get(entry.item) ?? 0,
        damagedBins: pool.damagedItems.get(entry.item),
        explicitPristine: pool.pristineItems.get(entry.item),
        reservedTotal: excludeItem === entry.item ? 1 : 0,
      }) >= 1
    ) {
      best = entry.level;
    }
  }
  return Math.min(MAX_TOOL_QUALITY_LEVEL, best);
};

const creditConsumableToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly count: number;
  readonly chargeShare: number;
  readonly energyMicrojoules?: number | undefined;
  readonly rawCharge?: boolean | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const {
    index,
    pool,
    itemId,
    count,
    chargeShare,
    energyMicrojoules,
    rawCharge,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    cone,
  } = params;
  const def = index.registry.items.get(itemId);
  if (!(def?.consumable && (!cone || cone.consumables.has(itemId)))) {
    return;
  }
  const clampedShare = Math.max(0, Math.min(1, chargeShare));
  let resolvedEnergy = energyMicrojoules;
  if (resolvedEnergy === undefined && !rawCharge) {
    resolvedEnergy = quantizeBatteryFillShare(index.registry, itemId, clampedShare);
  }
  const charge =
    resolvedEnergy !== undefined && def.consumable.rechargeable
      ? resolvedEnergy / def.consumable.rechargeable.microjoulesPerCharge
      : def.consumable.capacity * clampedShare;
  addConsumableCellBin({
    map: pool.consumableCells,
    itemId,
    count,
    charge,
    energyMicrojoules: resolvedEnergy,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    keepZero: Boolean(def.consumable.rechargeable) || index.furnitureAcceptingPart.has(itemId),
  });
};

const creditInitialVesselLiquidToPool = (params: {
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly vessel: ItemDef['vessel'];
  readonly count: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { pool, itemId, vessel, count, cone } = params;
  if (!(vessel?.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > 0)) {
    return;
  }
  const liq = vessel.initialContents.liquid;
  if (vessel.pour !== undefined) {
    if (!cone || cone.liquids.has(liq)) {
      addPoolPourableLiquid(pool, liq, scalePoolLiquid(vessel.initialContents.volumeMicrolitres, count));
    }
  } else if (!cone || cone.items.has(itemId) || cone.liquids.has(liq)) {
    addPoolSealedFilledVessel(pool, {
      item: itemId,
      liquid: liq,
      volumeMicrolitres: vessel.initialContents.volumeMicrolitres,
      remainingCount: count,
    });
  }
};

const creditExtraEmptyVesselCopiesIfTracked = (params: {
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly count: number;
  readonly isFilledOutput: boolean;
  readonly condition: number | undefined;
  readonly maxCondition: number | undefined;
}): void => {
  const { pool, itemId, count, isFilledOutput, condition, maxCondition } = params;
  if (isFilledOutput || !pool.trackedExtraEmptyVessels?.has(itemId)) {
    return;
  }
  pool.extraEmptyVessels.set(itemId, addBoundedBinCount(pool.extraEmptyVessels.get(itemId) ?? 0, count));
  if ((maxCondition ?? condition ?? 1) > 0) {
    pool.extraServiceableEmptyVessels.set(
      itemId,
      addBoundedBinCount(pool.extraServiceableEmptyVessels.get(itemId) ?? 0, count),
    );
  }
};

const creditItemToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly count: number;
  readonly chargeShare?: number | undefined;
  readonly energyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly skipVesselLiquid?: boolean | undefined;
  readonly isFilledVesselOutput?: boolean | undefined;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const {
    index,
    pool,
    itemId,
    count,
    chargeShare = 1,
    energyMicrojoules,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    skipVesselLiquid = false,
    isFilledVesselOutput,
    cone,
  } = params;
  if (count <= 0) {
    return;
  }
  if (!cone || cone.items.has(itemId)) {
    addStock(pool.stock, itemId, count);
    if ((condition ?? 1) >= 1 && maxInclusive !== false) {
      addPoolPristineIfTracked(pool, itemId, count);
    }
  }
  const def = index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  creditConsumableToPool({
    index,
    pool,
    itemId,
    count,
    chargeShare,
    energyMicrojoules,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    cone,
  });
  const isFilledOutput = isFilledVesselOutput ?? (!skipVesselLiquid && def.vessel?.initialContents.kind === 'filled');
  creditExtraEmptyVesselCopiesIfTracked({ pool, itemId, count, isFilledOutput, condition, maxCondition });
  if (!skipVesselLiquid) {
    creditInitialVesselLiquidToPool({ pool, itemId, vessel: def.vessel, count, cone });
  }
};

const scaleRollAmount = (amount: number, rolls: number): number =>
  rolls === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : amount * rolls;

const applyLootOptionItemsToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly items: LootRollOption['items'];
  readonly rolls: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { index, pool, items, rolls, cone } = params;
  for (const entry of items) {
    const total = scaleRollAmount(entry.count, rolls);
    if (!cone || cone.items.has(entry.item)) {
      addStock(pool.stock, entry.item, total);
      if ((entry.condition ?? 1) >= 1 && entry.maxInclusive !== false) {
        addPoolPristineIfTracked(pool, entry.item, total);
      }
    }
    creditConsumableToPool({
      index,
      pool,
      itemId: entry.item,
      count: total,
      chargeShare: entry.chargeShare ?? 1,
      energyMicrojoules: entry.energyMicrojoules,
      rawCharge: entry.rawCharge,
      condition: entry.condition,
      maxCondition: entry.maxCondition,
      maxInclusive: entry.maxInclusive,
      conditionSupport: entry.conditionSupport,
      cone,
    });
  }
};

const addBrokenFilledVesselToPool = (
  pool: MutableFinitePool,
  entry: BrokenFilledVesselEntry,
  multiplier: number,
  cone?: RelevanceCone,
): void => {
  const total = scaleRollAmount(entry.count, multiplier);
  if (
    total <= 0 ||
    entry.volumeMicrolitres <= 0 ||
    (cone && !(cone.liquids.has(entry.liquid) || cone.items.has(entry.item)))
  ) {
    return;
  }
  const existing = pool.brokenFilledVessels.find(
    (b) => b.item === entry.item && b.liquid === entry.liquid && b.volumeMicrolitres === entry.volumeMicrolitres,
  );
  if (existing) {
    existing.remainingCount = addBoundedBinCount(existing.remainingCount, total);
    return;
  }
  pool.brokenFilledVessels.push({
    item: entry.item,
    liquid: entry.liquid,
    volumeMicrolitres: entry.volumeMicrolitres,
    remainingCount: total,
  });
};

const applyLootOptionExtrasToPool = (params: {
  readonly world?: WorldSources | undefined;
  readonly pool: MutableFinitePool;
  readonly option: LootRollOption;
  readonly rolls: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { world, pool, option, rolls, cone } = params;
  for (const sub of option.subRolls) {
    if (!cone || cone.lootBudgets.has(sub.budgetId)) {
      addStock(pool.stock, `${LOOT_PREFIX}${sub.budgetId}`, scaleRollAmount(sub.count, rolls));
    }
  }
  for (const emb of option.embeddedDonors ?? []) {
    addEmbeddedDonorToPool(pool, emb.item, { ...emb.donor, count: scaleRollAmount(emb.donor.count, rolls) }, cone);
  }
  for (const bfv of option.brokenFilledVessels ?? []) {
    addBrokenFilledVesselToPool(pool, bfv, rolls, cone);
  }
  for (const actorId of option.actorTypes ?? []) {
    if ((!cone || cone.actorDamageIds.has(actorId)) && !world?.replenishingActors.has(actorId)) {
      addStock(pool.stock, `${ACTOR_DMG_PREFIX}${actorId}`, scaleRollAmount(1, rolls));
    }
  }
};

const addScaledDamagedItemsToPool = (
  pool: MutableFinitePool,
  damagedItems: LootRollOption['damagedItems'],
  multiplier: number,
  cone?: RelevanceCone,
): void => {
  for (const dmg of damagedItems) {
    if (!cone || cone.damagedItems.has(dmg.item)) {
      const scaled = scaleRollAmount(dmg.count, multiplier);
      if (scaled === Number.POSITIVE_INFINITY) {
        snapshotPoolPristineBeforeInfiniteDamage(pool, dmg.item);
      }
      addDamagedItemSlot(pool.damagedItems, dmg.item, {
        count: scaled,
        condition: dmg.condition,
        maxCondition: dmg.maxCondition,
        maxInclusive: dmg.maxInclusive,
        conditionSupport: dmg.conditionSupport,
      });
    }
  }
};

const addScaledLiquidsAndSealedVesselsToPool = (params: {
  readonly pool: MutableFinitePool;
  readonly pourableLiquids?: LootRollOption['pourableLiquids'];
  readonly sealedFilledVessels?: LootRollOption['sealedFilledVessels'];
  readonly multiplier: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { pool, pourableLiquids, sealedFilledVessels, multiplier, cone } = params;
  for (const liq of pourableLiquids ?? []) {
    if (!cone || cone.liquids.has(liq.liquid)) {
      addPoolPourableLiquid(pool, liq.liquid, scaleRollAmount(liq.volumeMicrolitres, multiplier));
    }
  }
  for (const sfv of sealedFilledVessels ?? []) {
    if (!cone || cone.items.has(sfv.item) || cone.liquids.has(sfv.liquid)) {
      addPoolSealedFilledVessel(pool, {
        item: sfv.item,
        liquid: sfv.liquid,
        volumeMicrolitres: sfv.volumeMicrolitres,
        remainingCount: scaleRollAmount(sfv.count, multiplier),
      });
    }
  }
};

const addScaledEmptyVesselsToPool = (
  pool: MutableFinitePool,
  emptyVessels: LootRollOption['emptyVessels'],
  multiplier: number,
  cone?: RelevanceCone,
): void => {
  for (const e of emptyVessels ?? []) {
    if ((cone && !cone.items.has(e.item)) || !pool.trackedExtraEmptyVessels?.has(e.item)) {
      continue;
    }
    if (e.count > 0) {
      const scaled = scaleRollAmount(e.count, multiplier);
      pool.extraEmptyVessels.set(e.item, addBoundedBinCount(pool.extraEmptyVessels.get(e.item) ?? 0, scaled));
      if (e.serviceable) {
        pool.extraServiceableEmptyVessels.set(
          e.item,
          addBoundedBinCount(pool.extraServiceableEmptyVessels.get(e.item) ?? 0, scaled),
        );
      }
    }
  }
};

const applyLootOptionToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world?: WorldSources | undefined;
  readonly pool: MutableFinitePool;
  readonly option: LootRollOption;
  readonly rolls: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { index, world, pool, option, rolls, cone } = params;
  addScaledDamagedItemsToPool(pool, option.damagedItems, rolls, cone);
  applyLootOptionItemsToPool({ index, pool, items: option.items, rolls, cone });
  addScaledEmptyVesselsToPool(pool, option.emptyVessels, rolls, cone);
  addScaledLiquidsAndSealedVesselsToPool({
    pool,
    pourableLiquids: option.pourableLiquids,
    sealedFilledVessels: option.sealedFilledVessels,
    multiplier: rolls,
    cone,
  });
  applyLootOptionExtrasToPool({ world, pool, option, rolls, cone });
};

const creditPoolHousingSlots = (
  index: StaticReachabilityIndex,
  stock: Map<string, number>,
  furnitureId: string,
  count: number,
): void => {
  const bp = index.partBlueprintByFurniture.get(furnitureId);
  if (!bp) {
    return;
  }
  for (const slot of bp.slots) {
    addStock(stock, `${SLOT_PREFIX}${furnitureId}:${slot.id}`, count);
  }
  const amongLen = bp.failure?.among.length ?? 0;
  if (amongLen >= 2) {
    addStock(stock, `${HOUSING_FAIL_PREFIX}${furnitureId}`, count);
    addStock(stock, `${HOUSING_INTACT_PREFIX}${furnitureId}`, scaleRollAmount(amongLen - 1, count));
  }
};

const applyVariantFurnitureToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly pool: MutableFinitePool;
  readonly list: readonly { readonly furniture: string; readonly count: number }[];
  readonly prefix: string;
  readonly multiplier: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { index, world, pool, list, prefix, multiplier, cone } = params;
  for (const f of list) {
    if (cone && !cone.furniture.has(f.furniture)) {
      continue;
    }
    const total = scaleRollAmount(f.count, multiplier);
    if ((world.destructibleFurnitureCounts.get(f.furniture) ?? 0) > 0) {
      addStock(pool.stock, `${prefix}${f.furniture}`, total);
      creditPoolHousingSlots(index, pool.stock, f.furniture, total);
    } else {
      addStock(pool.stock, `${FURN_ESS_PREFIX}${f.furniture}`, total);
    }
  }
};

const addEmbeddedDonorToPool = (
  pool: MutableFinitePool,
  item: string,
  donor: EmbeddedCraftedDonor,
  cone?: RelevanceCone,
): void => {
  if (donor.count <= 0) {
    return;
  }
  if (cone && !(cone.items.has(item) || donor.liquids.some((l) => cone.liquids.has(l.liquid)))) {
    return;
  }
  pool.embeddedDonors.push({
    item,
    remainingCount: donor.count,
    liquids: donor.liquids,
    burnShare: donor.burnShare,
    ...(donor.vesselFill ? { vesselFill: { ...donor.vesselFill } } : {}),
  });
};

const applyVariantResourcesToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly pool: MutableFinitePool;
  readonly variant: PlacementVariantDelta;
  readonly multiplier: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { index, world, pool, variant, multiplier, cone } = params;
  applyLootOptionItemsToPool({ index, pool, items: variant.items, rolls: multiplier, cone });
  addScaledEmptyVesselsToPool(pool, variant.emptyVessels, multiplier, cone);
  addScaledLiquidsAndSealedVesselsToPool({
    pool,
    pourableLiquids: variant.pourableLiquids,
    sealedFilledVessels: variant.sealedFilledVessels,
    multiplier,
    cone,
  });
  applyVariantFurnitureToPool({
    index,
    world,
    pool,
    list: variant.removableFurniture,
    prefix: FURN_REM_PREFIX,
    multiplier,
    cone,
  });
  applyVariantFurnitureToPool({
    index,
    world,
    pool,
    list: variant.fixedFurniture,
    prefix: FURN_FIXED_PREFIX,
    multiplier,
    cone,
  });
};

const applyVariantDamagedToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly variant: PlacementVariantDelta;
  readonly multiplier: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { index, pool, variant, multiplier, cone } = params;
  for (const dmg of variant.damagedItems) {
    if (!cone || cone.damagedItems.has(dmg.item)) {
      const scaled = scaleRollAmount(dmg.count, multiplier);
      if (scaled === Number.POSITIVE_INFINITY) {
        snapshotPoolPristineBeforeInfiniteDamage(pool, dmg.item);
      }
      addDamagedItemSlot(pool.damagedItems, dmg.item, {
        count: scaled,
        condition: dmg.condition,
        maxCondition: dmg.maxCondition,
        maxInclusive: dmg.maxInclusive,
        conditionSupport: dmg.conditionSupport,
      });
    }
  }
  for (const dmg of variant.damagedFurniture) {
    if (cone && !cone.damagedFurniture.has(dmg.furniture)) {
      continue;
    }
    const def = index.registry.furniture.get(dmg.furniture);
    if (def && def.breach.durability > 0) {
      addDamagedFurnitureSlot({
        map: pool.damagedFurniture,
        furnitureId: dmg.furniture,
        count: scaleRollAmount(dmg.count, multiplier),
        damage: dmg.wear * def.breach.durability,
        durability: def.breach.durability,
      });
    }
  }
};

const creditPoolVehicleInitTankEntries = (params: {
  readonly vIdx: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly count: number;
  readonly pool: MutableFinitePool;
  readonly syncLiquid?: boolean | undefined;
}): void => {
  const { vIdx, plan, count, pool, syncLiquid = true } = params;
  if (count <= 0) {
    return;
  }
  for (const fit of plan) {
    if (
      fit.shutCoverId !== undefined ||
      !(fit.liquid && fit.liquid.volumeMicrolitres > EPSILON) ||
      !tankHasImmediateMountedFiller(fit)
    ) {
      continue;
    }
    const tankKey = `${vIdx}:${fit.id}`;
    const liq = fit.liquid.liquid;
    const vol = fit.liquid.volumeMicrolitres;
    addPoolVehicleTankOverflowEntry(pool, {
      tankKey,
      liquid: liq,
      volumeMicrolitres: vol,
      remainingCount: count,
    });
    addPoolVehicleTankLiquid(pool, liq, scalePoolLiquid(vol, count));
    if (syncLiquid) {
      syncPoolLiquidKey(pool, liq);
    }
  }
};

const applyVariantVehiclesToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly pool: MutableFinitePool;
  readonly vehicles: PlacementVariantDelta['vehicles'];
  readonly multiplier: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { index, world, pool, vehicles, multiplier, cone } = params;
  for (const ve of vehicles) {
    if (!(ve.count > 0 && (!cone || cone.vehicleSpecs.has(ve.specKey)))) {
      continue;
    }
    const vIdx = world.vehicleIdxBySpecKey.get(ve.specKey);
    if (vIdx === undefined) {
      continue;
    }
    const added = scaleRollAmount(ve.count, multiplier);
    const plan = cachedVehicleFittingPlan(index, world.vehicles[vIdx]!);
    creditPoolVehicleInitTankEntries({ vIdx, plan, count: added, pool });
    for (const fit of plan) {
      const vKey = `${VEHICLE_PREFIX}${vIdx}:${fit.id}`;
      if (fit.removable && (!cone || cone.vehicleKeys.has(vKey))) {
        addStock(pool.stock, vKey, added);
      }
    }
  }
};

const applyVariantWorldExtrasToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly pool: MutableFinitePool;
  readonly variant: PlacementVariantDelta;
  readonly multiplier: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { index, world, pool, variant, multiplier, cone } = params;
  for (const blockId of variant.blocks) {
    if (!cone || cone.blocks.has(blockId)) {
      pool.stock.set(`${BLOCK_PREFIX}${blockId}`, Number.POSITIVE_INFINITY);
    }
  }
  applyVariantVehiclesToPool({ index, world, pool, vehicles: variant.vehicles, multiplier, cone });
  for (const entry of variant.actorTypes) {
    if ((!cone || cone.actorDamageIds.has(entry.actor)) && !world.replenishingActors.has(entry.actor)) {
      addStock(pool.stock, `${ACTOR_DMG_PREFIX}${entry.actor}`, scaleRollAmount(entry.count, multiplier));
    }
  }
  for (const childId of variant.childGroups) {
    if (!cone || cone.choiceGroups.has(childId)) {
      const childDraws = world.placementChoiceGroups.get(childId)?.initialCount ?? 1;
      addStock(pool.stock, `${CHOICE_PREFIX}${childId}`, scaleRollAmount(childDraws, multiplier));
    }
  }
};

const isDoorKeyRelevantToCone = (keyed: string, cone: RelevanceCone): boolean => {
  if (cone.lockedKeyedDoors.has(keyed) || cone.unlockedKeyedDoors.has(keyed)) {
    return true;
  }
  const sep = keyed.indexOf('\0');
  return sep > 0 && cone.lockedDoorFurniture.has(keyed.slice(0, sep));
};

const addVariantDoorLockEntries = (
  target: Map<string, number>,
  entries: readonly string[],
  delta: number,
  include: (key: string) => boolean,
): void => {
  for (const entry of entries) {
    if (include(entry)) {
      addStock(target, entry, delta);
    }
  }
};

const applyVariantDoorLocksToPool = (
  pool: MutableFinitePool,
  variant: PlacementVariantDelta,
  multiplier: number,
  cone?: RelevanceCone,
): void => {
  const delta = scaleRollAmount(1, multiplier);
  addVariantDoorLockEntries(
    pool.lockedDoorFurniture,
    variant.lockedDoorFurniture,
    delta,
    (k) => !cone || cone.lockedDoorFurniture.has(k),
  );
  addVariantDoorLockEntries(
    pool.lockedKeyedDoors,
    variant.lockedKeyedDoors ?? [],
    delta,
    (k) => !cone || cone.lockedKeyedDoors.has(k),
  );
  addVariantDoorLockEntries(
    pool.unlockedKeyedDoors,
    variant.unlockedKeyedDoors,
    delta,
    (k) => !cone || cone.unlockedKeyedDoors.has(k),
  );
  addVariantDoorLockEntries(
    pool.fixedKeyedDoorCaps,
    variant.fixedKeyedDoors ?? [],
    delta,
    (k) => !cone || isDoorKeyRelevantToCone(k, cone),
  );
};

const applyVariantExtrasToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly pool: MutableFinitePool;
  readonly variant: PlacementVariantDelta;
  readonly multiplier: number;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { index, world, pool, variant, multiplier, cone } = params;
  for (const b of variant.boardings) {
    if (!cone || cone.boardings.has(b.boarding)) {
      addStock(pool.stock, `${BOARDING_PREFIX}${b.boarding}`, scaleRollAmount(b.count, multiplier));
    }
  }
  for (const roll of variant.lootRolls) {
    if (!cone || cone.lootBudgets.has(roll.budgetId)) {
      addStock(pool.stock, `${LOOT_PREFIX}${roll.budgetId}`, scaleRollAmount(roll.rolls, multiplier));
    }
  }
  for (const emb of variant.embeddedDonors) {
    addEmbeddedDonorToPool(pool, emb.item, { ...emb.donor, count: scaleRollAmount(emb.donor.count, multiplier) }, cone);
  }
  for (const bfv of variant.brokenFilledVessels ?? []) {
    addBrokenFilledVesselToPool(pool, bfv, multiplier, cone);
  }
  applyVariantDoorLocksToPool(pool, variant, multiplier, cone);
  applyVariantWorldExtrasToPool({ index, world, pool, variant, multiplier, cone });
};

const applyVariantDeltaToPool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly pool: MutableFinitePool;
  readonly groupId: string;
  readonly variantIdx: number;
  readonly variant: PlacementVariantDelta;
  readonly count?: number | undefined;
  readonly cone?: RelevanceCone | undefined;
}): void => {
  const { index, world, pool, groupId, variantIdx, variant, count = 1, cone } = params;
  if (count <= 0) {
    return;
  }
  incCommittedChoiceCount(pool, groupId, variantIdx, count);
  applyVariantDamagedToPool({ index, pool, variant, multiplier: count, cone });
  applyVariantResourcesToPool({ index, world, pool, variant, multiplier: count, cone });
  applyVariantExtrasToPool({ index, world, pool, variant, multiplier: count, cone });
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

const recipeKnownAt = (
  recipe: RecipeDef,
  unconditionalNonSkillKnowledge: ReadonlySet<string>,
  learnedRecipes: ReadonlySet<string> | undefined,
  levels: ReadonlyMap<string, number>,
): boolean => {
  if (unconditionalNonSkillKnowledge.has(recipe.id) || learnedRecipes?.has(recipe.id)) {
    return true;
  }
  const unlock = recipe.skillUnlock;
  return unlock !== undefined && (levels.get(unlock.skill) ?? SKILL_LEVEL_MIN) >= unlock.level;
};

const recipeSkillsMetAt = (registry: Registry, recipe: RecipeDef, levels: ReadonlyMap<string, number>): boolean => {
  for (const [role, reqLevel] of Object.entries(recipe.skills)) {
    if (claimed(registry.skills, role) && (levels.get(role) ?? SKILL_LEVEL_MIN) < reqLevel) {
      return false;
    }
  }
  return true;
};

// ---- Exact Relevance Cone & Connected Component Partitioning ----

interface CalibreRoleAwards {
  readonly awards: readonly PracticeAward[];
  readonly requireLongGun: boolean;
}

interface RelevanceCone {
  readonly roles: string[];
  readonly goalLevels: Map<string, number>;
  readonly items: Set<string>;
  readonly liquids: Set<string>;
  readonly furniture: Set<string>;
  readonly blocks: Set<string>;
  readonly boardings: Set<string>;
  readonly doorLocks: Set<string>;
  readonly lockedDoorFurniture: Set<string>;
  readonly lockedKeyedDoors: Set<string>;
  readonly unlockedKeyedDoors: Set<string>;
  readonly conditionalBlockerIds: Set<number>;
  readonly vehicleKeys: Set<string>;
  readonly vehicleBlockerKeys: Set<string>;
  readonly vehicleSpecs: Set<string>;
  requiredReceivableVehicleTank?:
    | { readonly vIdx: number; readonly fitId: string; readonly liquid: string }
    | undefined;
  readonly lootBudgets: Set<string>;
  readonly choiceGroups: Set<string>;
  readonly witnessChoiceTags: Map<string, Set<number>>;
  readonly consumables: Set<string>;
  readonly machines: Set<string>;
  readonly powerGenIds: Set<string>;
  readonly powerBatIds: Set<string>;
  readonly damagedItems: Set<string>;
  readonly serviceConditionItems: Set<string>;
  readonly repairPracticeDamagedItems: Set<string>;
  readonly damagedFurniture: Set<string>;
  readonly damagedBlocks: Set<string>;
  readonly actorDamageIds: Set<string>;
  readonly recipes: Set<RecipeDef>;
  readonly trainingRecipes: Set<RecipeDef>;
  readonly repeatableRecipes: Set<RecipeDef>;
  readonly drainRecipes: Set<RecipeDef>;
  /** Conditional books required to learn recipes in this cone when not unconditionally known. */
  readonly conditionalBookRecipes: Map<string, readonly string[]>;
  /** Conditional firearm dry-practice entries `(gun -> { role, tier, attachments? })` for guns absent from `basePool`. */
  readonly conditionalDryFirearms: Map<
    string,
    { readonly role: string; readonly tier: number; readonly attachments?: readonly string[] | undefined }[]
  >;
  /** Deduplicated per `(calibre, role)` with explicit long-gun eligibility flag. */
  readonly shotCalibres: Map<string, Map<string, CalibreRoleAwards>>;
  /** Calibres whose `spent_case_<cal>` is consumed by a recipe/recovery in this cone (even with zero firearm practice). */
  readonly caseProductionCalibres: Set<string>;
  /** Items consumed ONLY by firearm shots (never by any recipe, recovery, attachment wear, or tool in the cone). */
  readonly pureShotAmmo: Set<string>;
  /** Set when backward cone construction hits a bounded cap (e.g. generator repair-plan enumeration). */
  truncated: boolean;
}

const emptyCone = (roles: string[]): RelevanceCone => ({
  roles,
  goalLevels: new Map(),
  items: new Set(),
  liquids: new Set(),
  furniture: new Set(),
  blocks: new Set(),
  boardings: new Set(),
  doorLocks: new Set(),
  lockedDoorFurniture: new Set(),
  lockedKeyedDoors: new Set(),
  unlockedKeyedDoors: new Set(),
  conditionalBlockerIds: new Set(),
  vehicleKeys: new Set(),
  vehicleBlockerKeys: new Set(),
  vehicleSpecs: new Set(),
  lootBudgets: new Set(),
  choiceGroups: new Set(),
  witnessChoiceTags: new Map(),
  consumables: new Set(),
  machines: new Set(),
  powerGenIds: new Set(),
  powerBatIds: new Set(),
  damagedItems: new Set(),
  serviceConditionItems: new Set(),
  repairPracticeDamagedItems: new Set(),
  damagedFurniture: new Set(),
  damagedBlocks: new Set(),
  actorDamageIds: new Set(),
  recipes: new Set(),
  trainingRecipes: new Set(),
  repeatableRecipes: new Set(),
  drainRecipes: new Set(),
  conditionalBookRecipes: new Map(),
  conditionalDryFirearms: new Map(),
  shotCalibres: new Map(),
  caseProductionCalibres: new Set(),
  pureShotAmmo: new Set(),
  truncated: false,
});

interface ConeBuildCtx {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly state: SkillClosureView;
  readonly executableRecipes: readonly RecipeDef[];
  readonly replenishing: ReplenishingPool;
  readonly recipesByOutputItem: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly recipesByOutputEntity: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly recipesByOutputBlock: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly recipesByOutputLiquid: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly recipesByInputLiquid: ReadonlyMap<string, readonly RecipeDef[]>;
  readonly itemDisassemblySources: ReadonlyMap<string, readonly string[]>;
  readonly itemSalvageSources: ReadonlyMap<string, readonly string[]>;
  readonly itemUnpackSources: ReadonlyMap<string, readonly string[]>;
  readonly itemServingSources: ReadonlyMap<string, readonly string[]>;
  readonly furnTakeApartSources: ReadonlyMap<string, readonly string[]>;
  readonly furnRuinSources: ReadonlyMap<string, readonly string[]>;
  readonly furnHousingSources: ReadonlyMap<string, readonly string[]>;
  readonly boardingSources: ReadonlyMap<string, readonly string[]>;
  readonly vehicleSources: ReadonlyMap<string, readonly { readonly vIdx: number; readonly fittingId: string }[]>;
  readonly vehicleLiquidSources: ReadonlyMap<string, readonly { readonly vIdx: number; readonly fittingId: string }[]>;
}

const pushListEntry = <T>(map: Map<string, T[]>, key: string, val: T): void => {
  const list = map.get(key);
  if (list) {
    list.push(val);
  } else {
    map.set(key, [val]);
  }
};

const collectRecipeInputLiquids = (recipe: RecipeDef): Set<string> => {
  const inputLiqs = new Set<string>();
  for (const group of recipe.components) {
    for (const alt of group) {
      if ('liquid' in alt && alt.volumeMicrolitres > 0) {
        inputLiqs.add(alt.liquid);
      }
    }
  }
  return inputLiqs;
};

const indexRecipeOutputMaps = (index: StaticReachabilityIndex, executableRecipes: readonly RecipeDef[]) => {
  const recipesByOutputItem = new Map<string, RecipeDef[]>();
  const recipesByOutputEntity = new Map<string, RecipeDef[]>();
  const recipesByOutputBlock = new Map<string, RecipeDef[]>();
  const recipesByOutputLiquid = new Map<string, RecipeDef[]>();
  const recipesByInputLiquid = new Map<string, RecipeDef[]>();
  for (const recipe of executableRecipes) {
    for (const liq of collectRecipeInputLiquids(recipe)) {
      pushListEntry(recipesByInputLiquid, liq, recipe);
    }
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
    } else if ('block' in recipe.result) {
      pushListEntry(recipesByOutputBlock, recipe.result.block, recipe);
    }
  }
  return {
    recipesByOutputItem,
    recipesByOutputEntity,
    recipesByOutputBlock,
    recipesByOutputLiquid,
    recipesByInputLiquid,
  };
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
    if (!((world.destructibleFurnitureCounts.get(furnId) ?? 0) > 0 || state.craftableEntities.has(furnId))) {
      continue;
    }
    const def = index.registry.furniture.get(furnId);
    if (def) {
      indexSingleFurnitureRecovery({ index, furnId, def, furnTakeApartSources, furnRuinSources, furnHousingSources });
    }
  }
  return { furnTakeApartSources, furnRuinSources, furnHousingSources };
};

const indexSingleVehicleFittingReverseSources = (params: {
  readonly index: StaticReachabilityIndex;
  readonly vIdx: number;
  readonly plan: readonly VehicleFittingPlan[];
  readonly fit: VehicleFittingPlan;
  readonly vehicleSources: Map<string, { readonly vIdx: number; readonly fittingId: string }[]>;
  readonly vehicleLiquidSources: Map<string, { readonly vIdx: number; readonly fittingId: string }[]>;
}): void => {
  const { index, vIdx, plan, fit, vehicleSources, vehicleLiquidSources } = params;
  pushListEntry(vehicleSources, fit.part, { vIdx, fittingId: fit.id });
  if (fit.liquid && fit.liquid.volumeMicrolitres > EPSILON && !tankHasImmediateMountedFiller(fit)) {
    pushListEntry(vehicleLiquidSources, fit.liquid.liquid, { vIdx, fittingId: fit.id });
  }
  const unlocks = vehicleCoverGatedUnlocks(index, plan, fit.id);
  for (const entry of unlocks.items) {
    pushListEntry(vehicleSources, entry.item, { vIdx, fittingId: fit.id });
  }
  for (const liq of unlocks.liquids) {
    pushListEntry(vehicleLiquidSources, liq.liquid, { vIdx, fittingId: fit.id });
  }
};

const indexVehicleReverseSources = (index: StaticReachabilityIndex, world: WorldSources) => {
  const vehicleSources = new Map<string, { readonly vIdx: number; readonly fittingId: string }[]>();
  const vehicleLiquidSources = new Map<string, { readonly vIdx: number; readonly fittingId: string }[]>();
  for (const [vIdx, veh] of world.vehicles.entries()) {
    const plan = cachedVehicleFittingPlan(index, veh);
    for (const fit of plan) {
      if (fit.removable) {
        indexSingleVehicleFittingReverseSources({ index, vIdx, plan, fit, vehicleSources, vehicleLiquidSources });
      }
    }
  }
  return { vehicleSources, vehicleLiquidSources };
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
  return {
    ...indexRecipeOutputMaps(index, executableRecipes),
    ...indexItemRecoveryMaps(index, state),
    ...indexFurnitureRecoveryMaps(index, world, state),
    boardingSources,
    ...indexVehicleReverseSources(index, world),
  };
};

interface ConeEnqueueHandles {
  readonly addItem: (id: string) => void;
  readonly addLiquid: (id: string, includeReplenishing?: boolean) => void;
  readonly addFurn: (id: string) => void;
  readonly addMachine: (id: string) => void;
  readonly addRecipe: (r: RecipeDef) => void;
}

const recordWitnessNodesInCone = (cone: RelevanceCone, witness: PowerGridWitness): void => {
  const allNodes = [...witness.nodes, ...witness.helperPools.flatMap((p) => p.candidateMembers.flat())];
  for (const node of allNodes) {
    if (node.device.kind === 'generator' && node.fuelLitres > 0 && Number.isFinite(node.fuelLitres)) {
      cone.powerGenIds.add(node.id);
    } else if (node.device.kind === 'battery' && node.device.capacityWh > 0) {
      cone.powerBatIds.add(node.id);
    }
  }
};

const recordWitnessChoiceTag = (cone: RelevanceCone, group: string, variant: number): void => {
  let set = cone.witnessChoiceTags.get(group);
  if (!set) {
    set = new Set();
    cone.witnessChoiceTags.set(group, set);
  }
  set.add(variant);
};

const registerConeServicePartRequirements = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  partRequirements: readonly ServicePartRequirement[],
  handles: ConeEnqueueHandles,
): void => {
  for (const req of partRequirements) {
    if (req.minCondition <= 0) {
      continue;
    }
    cone.serviceConditionItems.add(req.item);
    cone.damagedItems.add(req.item);
    if (ctx.index.registry.items.get(req.item)?.consumable) {
      cone.consumables.add(req.item);
    }
    for (const rId of ctx.index.recipesByRepairTargetItem.get(req.item) ?? []) {
      const r = ctx.executableRecipes.find((cand) => cand.id === rId);
      if (r && isRepairRecipe(r) && r.repair?.entity === undefined && r.repair?.block === undefined) {
        handles.addRecipe(r);
      }
    }
  }
};

const expandSingleConeMachineWitness = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  witness: PowerGridWitness,
  handles: ConeEnqueueHandles,
): void => {
  const { index, state } = ctx;
  for (const liq of witness.tankLiquids) {
    handles.addLiquid(liq);
  }
  if (witness.cablesNeeded > 0) {
    for (const cableId of index.cableItems) {
      if (state.items.has(cableId)) {
        handles.addItem(cableId);
      }
    }
  }
  for (const entId of witness.requiredCraftedEntities) {
    handles.addFurn(entId);
  }
  for (const n of witness.nodes) {
    handles.addFurn(n.furniture);
  }
  for (const sn of witness.requiredServiceNodes) {
    for (const partId of sn.parts) {
      handles.addItem(partId);
    }
    registerConeServicePartRequirements(ctx, cone, sn.partRequirements, handles);
    addQualityToolsToCone({ ctx, cone, qualities: sn.qualities, handles, includeConsumables: false });
  }
  for (const tag of witness.exclusiveChoices) {
    recordWitnessChoiceTag(cone, tag.group, tag.variant);
  }
  recordWitnessNodesInCone(cone, witness);
};

const expandConeMachineWitnesses = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  furnId: string,
  handles: ConeEnqueueHandles,
): void => {
  if (hasUnconditionalInfiniteWitness(ctx.state, furnId)) {
    return;
  }
  for (const witness of witnessesForFurniture(ctx.state, furnId)) {
    expandSingleConeMachineWitness(ctx, cone, witness, handles);
  }
};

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
        handles.addMachine(ch);
      }
    }
  }
};

const addWorkstationQualitiesToCone = (params: {
  readonly ctx: ConeBuildCtx;
  readonly quality: string;
  readonly level: number;
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, quality, level, handles } = params;
  const { index, world, state } = ctx;
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const fId of furnIds) {
      const def = index.registry.furniture.get(fId);
      if (
        def?.workstation &&
        (def.workstation.qualities[quality] ?? 0) >= level &&
        (world.placedFurniture.has(fId) || state.craftableEntities.has(fId))
      ) {
        if (isMachine(def)) {
          handles.addMachine(fId);
        } else {
          handles.addFurn(fId);
        }
      }
    }
  }
};

const addQualityToolEntryToCone = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly entry: { readonly item: string; readonly level: number; readonly hasConsumableSlot: boolean };
  readonly level: number;
  readonly handles: ConeEnqueueHandles;
  readonly includeConsumables: boolean;
}): void => {
  const { ctx, cone, entry, level, handles, includeConsumables } = params;
  if (entry.level < level || !ctx.state.items.has(entry.item)) {
    return;
  }
  handles.addItem(entry.item);
  if (itemCanBeBrokenInWorld(ctx.index, ctx.world, entry.item)) {
    registerConeServicePartRequirements(ctx, cone, [{ item: entry.item, minCondition: Number.MIN_VALUE }], handles);
  }
  if (includeConsumables && entry.hasConsumableSlot) {
    addToolConsumablesToCone(ctx, cone, entry.item, handles);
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
  for (const [quality, level] of Object.entries(qualities)) {
    for (const entry of ctx.index.itemsByQuality.get(quality) ?? []) {
      addQualityToolEntryToCone({ ctx, cone, entry, level, handles, includeConsumables });
    }
    addWorkstationQualitiesToCone({ ctx, quality, level, handles });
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

const enqueueConeVesselsForLiquids = (
  ctx: ConeBuildCtx,
  liquids: ReadonlySet<string>,
  handles: ConeEnqueueHandles,
): void => {
  const { index, state } = ctx;
  for (const liq of liquids) {
    for (const v of [...(index.fillableVesselsByLiquid.get(liq) ?? []), ...index.anyFillableVessels]) {
      if (state.items.has(v)) {
        handles.addItem(v);
      }
    }
    for (const [v, initLiq] of index.initialLiquidByVessel) {
      if (initLiq === liq && state.items.has(v)) {
        handles.addItem(v);
      }
    }
  }
};

const scanConeRecipeAlt = (params: {
  readonly ctx: ConeBuildCtx;
  readonly alt: RecipeDef['components'][number][number];
  readonly enqueueMissing: boolean;
  readonly handles: ConeEnqueueHandles;
  readonly recipeLiquids: Set<string>;
}): boolean => {
  const { ctx, alt, enqueueMissing, handles, recipeLiquids } = params;
  const { index, state } = ctx;
  if ('item' in alt) {
    if (enqueueMissing && state.items.has(alt.item)) {
      handles.addItem(alt.item);
    }
    return (!enqueueMissing || state.items.has(alt.item)) && index.registry.items.get(alt.item)?.vessel !== undefined;
  }
  if (state.filledLiquids.has(alt.liquid)) {
    if (enqueueMissing) {
      handles.addLiquid(alt.liquid);
    }
    recipeLiquids.add(alt.liquid);
  }
  return false;
};

const scanConeRecipeGroupAlts = (params: {
  readonly ctx: ConeBuildCtx;
  readonly group: RecipeDef['components'][number];
  readonly enqueueMissing: boolean;
  readonly handles: ConeEnqueueHandles;
  readonly recipeLiquids: Set<string>;
}): boolean => {
  const { ctx, group, enqueueMissing, handles, recipeLiquids } = params;
  let hasVessel = false;
  for (const alt of group) {
    if (scanConeRecipeAlt({ ctx, alt, enqueueMissing, handles, recipeLiquids })) {
      hasVessel = true;
    }
  }
  return hasVessel;
};

const addWorldVesselFilledLiquids = (world: WorldSources, vesselId: string, out: Set<string>): void => {
  for (const e of world.sealedFilledVessels.get(vesselId) ?? []) {
    if (e.count > 0 && e.volumeMicrolitres > EPSILON) {
      out.add(e.liquid);
    }
  }
  for (const e of world.brokenFilledVessels.get(vesselId) ?? []) {
    if (e.count > 0 && e.volumeMicrolitres > EPSILON) {
      out.add(e.liquid);
    }
  }
  for (const d of world.embeddedCraftedDonors.get(vesselId) ?? []) {
    if (d.vesselFill && d.vesselFill.volumeMicrolitres > EPSILON) {
      out.add(d.vesselFill.liquid);
    }
  }
};

const addVehicleTankDrainableLiquids = (
  ctx: ConeBuildCtx,
  vesselId: string,
  liqs: Set<string>,
  mountedTankLiquids: Set<string>,
): void => {
  for (const veh of ctx.world.vehicles) {
    for (const fit of cachedVehicleFittingPlan(ctx.index, veh)) {
      if (fit.part !== vesselId || !fit.removable || !fit.liquid || fit.liquid.volumeMicrolitres <= EPSILON) {
        continue;
      }
      liqs.add(fit.liquid.liquid);
      if (tankHasAnyMountedFiller(fit)) {
        mountedTankLiquids.add(fit.liquid.liquid);
      }
    }
  }
};

const collectVesselDrainableLiquids = (
  ctx: ConeBuildCtx,
  vesselId: string,
  vessel: NonNullable<ItemDef['vessel']>,
): { readonly liqs: Set<string>; readonly mountedTankLiquids: Set<string> } => {
  const liqs = new Set<string>();
  const mountedTankLiquids = new Set<string>();
  if (vessel.initialContents.kind === 'filled') {
    liqs.add(vessel.initialContents.liquid);
  }
  addWorldVesselFilledLiquids(ctx.world, vesselId, liqs);
  addVehicleTankDrainableLiquids(ctx, vesselId, liqs, mountedTankLiquids);
  if (vessel.pour === undefined) {
    return { liqs, mountedTankLiquids };
  }
  const { filledLiquids } = ctx.state;
  const candidates = vessel.accepts === 'any' ? filledLiquids : vessel.accepts;
  for (const liq of candidates) {
    if (filledLiquids.has(liq)) {
      liqs.add(liq);
    }
  }
  return { liqs, mountedTankLiquids };
};

const enqueueGeneratorSinksForLiquid = (ctx: ConeBuildCtx, liq: string, handles: ConeEnqueueHandles): void => {
  const { index, world, state } = ctx;
  for (const fId of [...world.placedFurniture, ...state.craftableEntities]) {
    const def = index.registry.furniture.get(fId);
    const dev = def?.power ? index.registry.powerDevices.get(def.power.device) : undefined;
    if (dev?.kind === 'generator' && dev.tank?.liquid === liq) {
      handles.addFurn(fId);
    }
  }
};

const enqueueVehicleTankOccupantDrain = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  liq: string,
  handles: ConeEnqueueHandles,
): void => {
  handles.addLiquid(liq, true);
  for (const r of ctx.recipesByInputLiquid.get(liq) ?? []) {
    cone.drainRecipes.add(r);
    handles.addRecipe(r);
  }
  enqueueGeneratorSinksForLiquid(ctx, liq, handles);
};

const enqueueConeIgnitersIfReachable = (ctx: ConeBuildCtx, handles: ConeEnqueueHandles): void => {
  for (const igId of ctx.index.igniterItems) {
    if (ctx.state.items.has(igId)) {
      handles.addItem(igId);
    }
  }
};

const enqueueDrainOpsForSpentVessel = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  vesselId: string,
  handles: ConeEnqueueHandles,
): void => {
  const def = ctx.index.registry.items.get(vesselId);
  const vessel = def?.vessel;
  if (!vessel) {
    return;
  }
  if (isPoolLiquidFuelLight(def) && poolLightNeedsFirestarter(def)) {
    enqueueConeIgnitersIfReachable(ctx, handles);
  }
  const { liqs, mountedTankLiquids } = collectVesselDrainableLiquids(ctx, vesselId, vessel);
  for (const liq of liqs) {
    handles.addLiquid(liq, true);
    for (const r of ctx.recipesByInputLiquid.get(liq) ?? []) {
      cone.drainRecipes.add(r);
      handles.addRecipe(r);
    }
    if (vessel.pour !== undefined || mountedTankLiquids.has(liq)) {
      enqueueGeneratorSinksForLiquid(ctx, liq, handles);
    }
  }
};

const expandConeRecipeComponents = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  recipe: RecipeDef,
  handles: ConeEnqueueHandles,
): void => {
  const { index, replenishing } = ctx;
  const replPourable = replenishing.pourableLiquids ?? replenishing.liquids;
  let hasVesselAlt = false;
  const recipeLiquids = new Set<string>();
  for (const group of recipe.components) {
    const hasReplenishing = group.some((a) =>
      'item' in a
        ? isItemReplenishingAsSolidComponent(index.registry, replenishing, a.item)
        : replPourable.has(a.liquid),
    );
    if (
      scanConeRecipeGroupAlts({
        ctx,
        group,
        enqueueMissing: !hasReplenishing,
        handles,
        recipeLiquids,
      })
    ) {
      hasVesselAlt = true;
      for (const a of group) {
        if ('item' in a && ctx.state.items.has(a.item) && index.registry.items.get(a.item)?.vessel !== undefined) {
          enqueueDrainOpsForSpentVessel(ctx, cone, a.item, handles);
        }
      }
    }
  }
  if (hasVesselAlt && recipeLiquids.size > 0) {
    enqueueConeVesselsForLiquids(ctx, recipeLiquids, handles);
  }
};

const expandConeRecipeWorkstation = (ctx: ConeBuildCtx, recipe: RecipeDef, handles: ConeEnqueueHandles): void => {
  if (typeof recipe.workstation !== 'string') {
    return;
  }
  const { index, world, state } = ctx;
  for (const fId of index.furnitureByWorkstation.get(recipe.workstation) ?? []) {
    if (!(world.placedFurniture.has(fId) || state.craftableEntities.has(fId))) {
      continue;
    }
    if (isMachine(index.registry.furniture.get(fId)!)) {
      handles.addMachine(fId);
    } else {
      handles.addFurn(fId);
    }
  }
};

const expandConeMeleeBlowSources = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly resistance: Readonly<Record<string, number>>;
  readonly minimumStrength: number;
  readonly durability: number;
  readonly repairFloor: number;
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, cone, resistance, minimumStrength, durability, repairFloor, handles } = params;
  const { index, state, replenishing } = ctx;
  for (const entry of index.meleeBlowItems) {
    if (entry.zeroWear || replenishing.items.has(entry.item) || !state.items.has(entry.item)) {
      continue;
    }
    const ok = bestValidBlowDamage({
      blow: { strength: entry.impulse, kind: entry.damageKind as DamageKind },
      maxChargeMultiplier: entry.maxChargeMultiplier,
      resistance,
      minimumStrength,
      durability,
      repairFloor,
    });
    if (ok) {
      handles.addItem(entry.item);
      cone.damagedItems.add(entry.item);
    }
  }
};

const expandConeCutToolBlowSources = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly resistance: Readonly<Record<string, number>>;
  readonly minimumStrength: number;
  readonly durability: number;
  readonly repairFloor: number;
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, cone, resistance, minimumStrength, durability, repairFloor, handles } = params;
  const { index, state } = ctx;
  for (const entry of index.cutToolBlowItems) {
    if (!state.items.has(entry.item)) {
      continue;
    }
    const ok = bestValidBlowDamage({
      blow: { strength: entry.strength, kind: entry.damageKind as DamageKind },
      maxChargeMultiplier: 1,
      resistance,
      minimumStrength,
      durability,
      repairFloor,
    });
    if (ok) {
      handles.addItem(entry.item);
      addToolConsumablesToCone(ctx, cone, entry.item, handles);
    }
  }
};

const expandConeActorBlowSources = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly resistance: Readonly<Record<string, number>>;
  readonly minimumStrength: number;
  readonly durability: number;
  readonly repairFloor: number;
}): void => {
  const { ctx, cone, resistance, minimumStrength, durability, repairFloor } = params;
  const { index, world } = ctx;
  for (const actorId of world.actorTypes) {
    if (world.replenishingActors.has(actorId)) {
      continue;
    }
    const actor = readActorSummary(index, actorId);
    const body = actor?.canBashObstacle ? index.registry.meleeClasses.get(actor.bashStrike!)?.body : undefined;
    if (
      body &&
      body.impulse > 0 &&
      bestValidBlowDamage({
        blow: { strength: body.impulse, kind: body.damageKind as DamageKind },
        maxChargeMultiplier: 1,
        resistance,
        minimumStrength,
        durability,
        repairFloor,
      })
    ) {
      cone.actorDamageIds.add(actorId);
    }
  }
};

const expandConeFiniteBlowSources = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly resistance: Readonly<Record<string, number>>;
  readonly minimumStrength: number;
  readonly durability: number;
  readonly repairFloor: number;
  readonly includeCutTools: boolean;
  readonly handles: ConeEnqueueHandles;
}): void => {
  expandConeMeleeBlowSources(params);
  if (params.includeCutTools) {
    expandConeCutToolBlowSources(params);
  }
  expandConeActorBlowSources(params);
};

const addCalibreAmmoToCone = (ctx: ConeBuildCtx, calibre: string, handles: ConeEnqueueHandles): void => {
  for (const ammo of ctx.index.ammoByCalibre.get(calibre) ?? []) {
    if (ctx.state.items.has(ammo) || ctx.state.cartridges.has(ammo)) {
      handles.addItem(ammo);
    }
  }
};

const expandConeAttachmentRepairSources = (params: {
  readonly ctx: ConeBuildCtx;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly ceiling: number;
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, itemId, def, ceiling, handles } = params;
  const { index, state } = ctx;
  const wearPerShot = def.firearmAttachmentEffects?.wearPerShot ?? 0;
  if (!conditionStepWearValid(wearPerShot, ceiling)) {
    return;
  }
  for (const gun of index.firearmsAcceptingAttachment.get(itemId) ?? []) {
    if (!state.items.has(gun)) {
      continue;
    }
    handles.addItem(gun);
    const cal = index.firearmCalibre.get(gun);
    if (cal !== undefined) {
      addCalibreAmmoToCone(ctx, cal, handles);
    }
  }
};

const expandConeWearableActorRepairSources = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  def: ItemDef,
  ceiling: number,
): void => {
  if ((def.wearable?.wearPerDamage ?? 0) <= 0) {
    return;
  }
  const { index, world } = ctx;
  for (const actorId of world.actorTypes) {
    if (world.replenishingActors.has(actorId)) {
      continue;
    }
    const actor = readActorSummary(index, actorId);
    if (actor && wearableConditionAfterActor({ index, actor, def, ceiling }) !== undefined) {
      cone.actorDamageIds.add(actorId);
    }
  }
};

const expandConeHousingAndVehicleRepairSources = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly itemId: string;
  readonly ceiling: number;
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, cone, itemId, ceiling, handles } = params;
  const { index } = ctx;
  for (const fId of ctx.furnHousingSources.get(itemId) ?? []) {
    const bp = index.partBlueprintByFurniture.get(fId);
    const among = bp?.failure?.among ?? [];
    let hasDamaged = false;
    for (const slot of bp?.slots ?? []) {
      if (housingSlotHasDamagedItemBelow(slot, among, itemId, ceiling)) {
        hasDamaged = true;
        addQualityToolsToCone({ ctx, cone, qualities: slot.service.qualities, handles, includeConsumables: false });
      }
    }
    if (hasDamaged) {
      handles.addFurn(fId);
    }
  }
  const wornVehicleSources = (ctx.vehicleSources.get(itemId) ?? []).filter((src) => {
    const veh = ctx.world.vehicles[src.vIdx];
    const fit = veh ? cachedVehicleFittingPlan(index, veh).find((f) => f.id === src.fittingId) : undefined;
    return Boolean(fit?.removable && fit.conditionMin < ceiling);
  });
  addVehicleSourcesToCone(ctx, cone, wornVehicleSources, handles);
};

const expandConeFiniteItemRepairSources = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly itemId: string;
  readonly ceiling: number;
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, cone, itemId, ceiling, handles } = params;
  const def = ctx.index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  expandConeAttachmentRepairSources({ ctx, itemId, def, ceiling, handles });
  expandConeWearableActorRepairSources(ctx, cone, def, ceiling);
  expandConeHousingAndVehicleRepairSources({ ctx, cone, itemId, ceiling, handles });
};

const expandConeRepairEntityWear = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly entityId: string;
  readonly ceiling: number;
  readonly recurring: boolean;
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, cone, entityId, ceiling, recurring, handles } = params;
  handles.addFurn(entityId);
  if (recurring) {
    return;
  }
  cone.damagedFurniture.add(entityId);
  const def = ctx.index.registry.furniture.get(entityId);
  const mat = def ? ctx.index.registry.furnitureMaterials.get(def.material) : undefined;
  if (def && mat && def.breach.durability > 0) {
    expandConeFiniteBlowSources({
      ctx,
      cone,
      resistance: mat.resistance,
      minimumStrength: def.breach.minimumStrength,
      durability: def.breach.durability,
      repairFloor: damageAtCondition(ceiling, def.breach.durability),
      includeCutTools: false,
      handles,
    });
  }
};

const expandConeRepairBlockWear = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly blockId: string;
  readonly ceiling: number;
  readonly recurring: boolean;
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, cone, blockId, ceiling, recurring, handles } = params;
  cone.blocks.add(blockId);
  for (const r of ctx.recipesByOutputBlock.get(blockId) ?? []) {
    handles.addRecipe(r);
  }
  if (recurring) {
    return;
  }
  cone.damagedBlocks.add(blockId);
  const { registry } = ctx.index;
  const bIdx = registry.blockIds.get(blockId);
  const blk = bIdx === undefined ? undefined : registry.blocks[bIdx];
  const mat = blk?.solid ? registry.blockMaterials.get(blk.material) : undefined;
  if (mat?.breakable && mat.durability > 0) {
    expandConeFiniteBlowSources({
      ctx,
      cone,
      resistance: mat.resistance,
      minimumStrength: mat.minimumStrength,
      durability: mat.durability,
      repairFloor: damageAtCondition(ceiling, mat.durability),
      includeCutTools: true,
      handles,
    });
  }
};

const expandConeRepairTargetAndWear = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  recipe: RecipeDef,
  handles: ConeEnqueueHandles,
): void => {
  const { index, world, state, replenishing } = ctx;
  const { repair } = recipe;
  if (!repair) {
    return;
  }
  const recurring = hasRecurringRepairWear({
    index,
    world,
    state,
    replenishingItems: replenishing.items,
    replenishingFactoryFullCells: replenishing.factoryFullCells,
    recipe,
  });
  const ceiling = safeRepairCeiling(index, recipe);
  if (repair.entity !== undefined) {
    expandConeRepairEntityWear({ ctx, cone, entityId: repair.entity, ceiling, recurring, handles });
    return;
  }
  if (repair.block !== undefined) {
    expandConeRepairBlockWear({ ctx, cone, blockId: repair.block, ceiling, recurring, handles });
    return;
  }
  if ('item' in recipe.result) {
    handles.addItem(recipe.result.item);
    if (!recurring) {
      cone.damagedItems.add(recipe.result.item);
      cone.repairPracticeDamagedItems.add(recipe.result.item);
      expandConeFiniteItemRepairSources({ ctx, cone, itemId: recipe.result.item, ceiling, handles });
    }
  }
};

const expandConeRecipeRequiredWorkstation = (
  ctx: ConeBuildCtx,
  recipe: RecipeDef,
  handles: ConeEnqueueHandles,
  requiredWorkstationFurnitureId?: string,
): void => {
  if (requiredWorkstationFurnitureId === undefined) {
    expandConeRecipeWorkstation(ctx, recipe, handles);
    return;
  }
  const def = ctx.index.registry.furniture.get(requiredWorkstationFurnitureId);
  if (!def?.workstation) {
    return;
  }
  if (isMachine(def)) {
    handles.addMachine(requiredWorkstationFurnitureId);
  } else {
    handles.addFurn(requiredWorkstationFurnitureId);
  }
};

const expandConeRecipeBooks = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  recipe: RecipeDef,
  handles: ConeEnqueueHandles,
): void => {
  if (!ctx.state.allowBooks || ctx.state.unconditionalNonSkillKnowledge.has(recipe.id)) {
    return;
  }
  const books = (ctx.index.booksByRecipe.get(recipe.id) ?? []).filter((b) => ctx.state.items.has(b));
  if (books.length === 0) {
    return;
  }
  cone.conditionalBookRecipes.set(recipe.id, books);
  for (const book of books) {
    handles.addItem(book);
  }
};

const expandConeRecipe = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly recipe: RecipeDef;
  readonly handles: ConeEnqueueHandles;
  readonly requiredWorkstationFurnitureId?: string | undefined;
}): void => {
  const { ctx, cone, recipe, handles, requiredWorkstationFurnitureId } = params;
  expandConeRecipeComponents(ctx, cone, recipe, handles);
  addQualityToolsToCone({ ctx, cone, qualities: recipe.qualities, handles, includeConsumables: true });
  expandConeRecipeRequiredWorkstation(ctx, recipe, handles, requiredWorkstationFurnitureId);
  expandConeRecipeBooks(ctx, cone, recipe, handles);
  if (isRepairRecipe(recipe)) {
    expandConeRepairTargetAndWear(ctx, cone, recipe, handles);
  }
};

const addVehicleSourcesToCone = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  sources: readonly { readonly vIdx: number; readonly fittingId: string }[],
  handles: ConeEnqueueHandles,
): void => {
  const { index, world } = ctx;
  for (const vs of sources) {
    const veh = world.vehicles[vs.vIdx]!;
    const plan = cachedVehicleFittingPlan(index, veh);
    const addFittingWithDependants = (fitId: string) => {
      const key = `${VEHICLE_PREFIX}${vs.vIdx}:${fitId}`;
      if (cone.vehicleKeys.has(key)) {
        return;
      }
      cone.vehicleKeys.add(key);
      cone.vehicleSpecs.add(veh.specKey);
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
      for (const blockerId of fit?.blockedBy ?? []) {
        cone.vehicleBlockerKeys.add(`${VEHICLE_PREFIX}${vs.vIdx}:${blockerId}`);
        addFittingWithDependants(blockerId);
      }
    };
    addFittingWithDependants(vs.fittingId);
  }
};

const expandConeItemVehicles = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  itemId: string,
  handles: ConeEnqueueHandles,
): void => {
  addVehicleSourcesToCone(ctx, cone, ctx.vehicleSources.get(itemId) ?? [], handles);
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

const expandConeItemSpentCase = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  itemId: string,
  handles: ConeEnqueueHandles,
): void => {
  const { index } = ctx;
  const caseCal = index.calibreBySpentCase.get(itemId);
  if (caseCal === undefined || cone.caseProductionCalibres.has(caseCal)) {
    return;
  }
  const guns = (index.firearmsByCalibre.get(caseCal) ?? []).filter((g) => ctx.state.items.has(g));
  const ammos = (index.ammoByCalibre.get(caseCal) ?? []).filter(
    (a) => ctx.state.items.has(a) || ctx.state.cartridges.has(a),
  );
  if (guns.length === 0 || ammos.length === 0) {
    return;
  }
  cone.caseProductionCalibres.add(caseCal);
  for (const g of guns) {
    handles.addItem(g);
  }
  for (const a of ammos) {
    handles.addItem(a);
  }
};

const expandConeItemPourableVesselLiquids = (ctx: ConeBuildCtx, itemId: string, handles: ConeEnqueueHandles): void => {
  const vessel = ctx.index.registry.items.get(itemId)?.vessel;
  if (vessel?.pour === undefined) {
    return;
  }
  if (vessel.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > EPSILON) {
    handles.addLiquid(vessel.initialContents.liquid, true);
  }
  for (const liq of ctx.world.filledVesselLiquids.get(itemId) ?? []) {
    handles.addLiquid(liq, true);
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
  expandConeItemSpentCase(ctx, cone, itemId, handles);
  expandConeItemPourableVesselLiquids(ctx, itemId, handles);
};

const addConeVesselItemIfReachable = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  vesselId: string,
  handles: ConeEnqueueHandles,
): void => {
  if (!ctx.state.items.has(vesselId)) {
    return;
  }
  handles.addItem(vesselId);
  if (itemCanBeBrokenInWorld(ctx.index, ctx.world, vesselId)) {
    registerConeServicePartRequirements(ctx, cone, [{ item: vesselId, minCondition: Number.MIN_VALUE }], handles);
  }
};

const addConeBrokenVesselSourcesForLiquid = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  liq: string,
  handles: ConeEnqueueHandles,
): void => {
  for (const [vesselId, entries] of ctx.world.brokenFilledVessels) {
    if (entries.some((e) => e.liquid === liq && e.count > 0)) {
      handles.addItem(vesselId);
      registerConeServicePartRequirements(ctx, cone, [{ item: vesselId, minCondition: Number.MIN_VALUE }], handles);
    }
  }
};

const collectFittingTankTargetIds = (
  plan: readonly VehicleFittingPlan[],
  vIdx: number,
  fit: VehicleFittingPlan,
  targets: { readonly vIdx: number; readonly fittingId: string }[],
): void => {
  if (fit.removable) {
    targets.push({ vIdx, fittingId: fit.id });
  }
  if (fit.shutCoverId !== undefined) {
    targets.push({ vIdx, fittingId: fit.shutCoverId });
  }
  for (const owner of fit.fillerOwners ?? []) {
    const ownerFit = plan.find((e) => e.id === owner.ownerId);
    if (ownerFit?.removable) {
      targets.push({ vIdx, fittingId: owner.ownerId });
    }
    if (owner.shutCoverId !== undefined) {
      targets.push({ vIdx, fittingId: owner.shutCoverId });
    }
  }
};

const collectVehicleTankTargetsForLiquid = (params: {
  readonly index: StaticReachabilityIndex;
  readonly cone: RelevanceCone;
  readonly vIdx: number;
  readonly veh: WorldSources['vehicles'][number];
  readonly liq: string;
  readonly targets: { readonly vIdx: number; readonly fittingId: string }[];
  readonly occupantLiquids: Set<string>;
}): void => {
  const { index, cone, vIdx, veh, liq, targets, occupantLiquids } = params;
  const plan = cachedVehicleFittingPlan(index, veh);
  for (const fit of plan) {
    const partVessel = index.registry.items.get(fit.part)?.vessel;
    if (!(partVessel && partVessel.capacityMicrolitres > 0 && tankHasAnyMountedFiller(fit))) {
      continue;
    }
    const acceptsLiq =
      (fit.liquid !== undefined && fit.liquid.volumeMicrolitres > EPSILON && fit.liquid.liquid === liq) ||
      partVessel.accepts === 'any' ||
      partVessel.accepts.includes(liq);
    if (!acceptsLiq) {
      continue;
    }
    cone.vehicleSpecs.add(veh.specKey);
    collectFittingTankTargetIds(plan, vIdx, fit, targets);
    if (fit.liquid && fit.liquid.volumeMicrolitres > EPSILON && fit.liquid.liquid !== liq) {
      occupantLiquids.add(fit.liquid.liquid);
    }
  }
};

const addVehicleTankTargetsForLiquidToCone = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  liq: string,
  handles: ConeEnqueueHandles,
): void => {
  const { index, world } = ctx;
  const targets: { readonly vIdx: number; readonly fittingId: string }[] = [];
  const occupantLiquids = new Set<string>();
  for (let vIdx = 0; vIdx < world.vehicles.length; vIdx += 1) {
    collectVehicleTankTargetsForLiquid({
      index,
      cone,
      vIdx,
      veh: world.vehicles[vIdx]!,
      liq,
      targets,
      occupantLiquids,
    });
  }
  addVehicleSourcesToCone(ctx, cone, targets, handles);
  for (const occLiq of occupantLiquids) {
    enqueueVehicleTankOccupantDrain(ctx, cone, occLiq, handles);
  }
};

const addGeneratorSinksForLiquidToCone = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  liq: string,
  handles: ConeEnqueueHandles,
): void => {
  const { index, world, state } = ctx;
  for (const fId of world.placedFurniture) {
    const spec = resolveGeneratorHousingBurnSpec(index.registry, fId, state.items);
    if (!spec || spec.liquid !== liq) {
      continue;
    }
    if (spec.repairPlansTruncated) {
      cone.truncated = true;
    }
    handles.addFurn(fId);
    for (const plan of spec.repairPlans ?? []) {
      for (const req of plan.partRequirements) {
        handles.addItem(req.item);
      }
      registerConeServicePartRequirements(ctx, cone, plan.partRequirements, handles);
      addQualityToolsToCone({ ctx, cone, qualities: plan.qualities, handles, includeConsumables: false });
    }
  }
};

const collectCompetingLiquidsForConeVessel = (params: {
  readonly world: WorldSources;
  readonly vesselId: string;
  readonly vessel: NonNullable<ItemDef['vessel']>;
  readonly liq: string;
  readonly competing: Set<string>;
}): void => {
  const { world, vesselId, vessel, liq, competing } = params;
  if (
    vessel.initialContents.kind === 'filled' &&
    vessel.initialContents.liquid !== liq &&
    vessel.initialContents.volumeMicrolitres > EPSILON
  ) {
    competing.add(vessel.initialContents.liquid);
  }
  for (const [otherLiq, vol] of world.pourableLiquidVolumeMicrolitres) {
    if (otherLiq !== liq && vol > EPSILON && (vessel.accepts === 'any' || vessel.accepts.includes(otherLiq))) {
      competing.add(otherLiq);
    }
  }
  for (const entry of world.replenishingFilledPourableVessels.get(vesselId) ?? []) {
    if (entry.liquid !== liq && entry.volumeMicrolitres > EPSILON) {
      competing.add(entry.liquid);
    }
  }
};

const enqueueCompetingPourableLiquidsForCone = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  liq: string,
  handles: ConeEnqueueHandles,
): void => {
  const { index, world, state } = ctx;
  const competing = new Set<string>();
  for (const v of [...(index.fillableVesselsByLiquid.get(liq) ?? []), ...index.anyFillableVessels]) {
    const vessel = state.items.has(v) ? index.registry.items.get(v)?.vessel : undefined;
    if (vessel?.pour !== undefined) {
      collectCompetingLiquidsForConeVessel({ world, vesselId: v, vessel, liq, competing });
    }
  }
  for (const otherLiq of competing) {
    handles.addLiquid(otherLiq, true);
    for (const r of ctx.recipesByInputLiquid.get(otherLiq) ?? []) {
      cone.drainRecipes.add(r);
      handles.addRecipe(r);
    }
  }
};

const enqueueSealedReceiverDrainsForConeLiquid = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  liq: string,
  handles: ConeEnqueueHandles,
): void => {
  const { index, state } = ctx;
  for (const v of [...(index.fillableVesselsByLiquid.get(liq) ?? []), ...index.anyFillableVessels]) {
    const vessel = state.items.has(v) ? index.registry.items.get(v)?.vessel : undefined;
    if (vessel && vessel.pour === undefined && !isPoolReplenishingEmptyVessel(index.registry, ctx.replenishing, v)) {
      enqueueDrainOpsForSpentVessel(ctx, cone, v, handles);
    }
  }
};

const expandConeLiquidEmbeddedDonors = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  liq: string,
  handles: ConeEnqueueHandles,
): boolean => {
  const { index, world, state } = ctx;
  let hasEmbeddedDonor = false;
  for (const [embItem, donors] of world.embeddedCraftedDonors) {
    if (!(state.items.has(embItem) && donors.some((d) => d.liquids.some((l) => l.liquid === liq)))) {
      continue;
    }
    hasEmbeddedDonor = true;
    handles.addItem(embItem);
    const def = index.registry.items.get(embItem);
    addQualityToolsToCone({ ctx, cone, qualities: def?.disassembly?.qualities, handles, includeConsumables: false });
    if (def?.vessel !== undefined) {
      enqueueDrainOpsForSpentVessel(ctx, cone, embItem, handles);
    }
  }
  if (hasEmbeddedDonor) {
    enqueueSealedReceiverDrainsForConeLiquid(ctx, cone, liq, handles);
  }
  return hasEmbeddedDonor;
};

const expandConeLiquidProducers = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  liq: string,
  handles: ConeEnqueueHandles,
): boolean => {
  const { index } = ctx;
  for (const r of ctx.recipesByOutputLiquid.get(liq) ?? []) {
    handles.addRecipe(r);
  }
  const vehicleSrcs = ctx.vehicleLiquidSources.get(liq) ?? [];
  addVehicleSourcesToCone(ctx, cone, vehicleSrcs, handles);
  for (const [v, initLiq] of index.initialLiquidByVessel) {
    if (initLiq === liq) {
      addConeVesselItemIfReachable(ctx, cone, v, handles);
    }
  }
  addConeBrokenVesselSourcesForLiquid(ctx, cone, liq, handles);
  const hasEmbeddedDonor = expandConeLiquidEmbeddedDonors(ctx, cone, liq, handles);
  return hasEmbeddedDonor || vehicleSrcs.length > 0;
};

const expandConeLiquid = (ctx: ConeBuildCtx, cone: RelevanceCone, liq: string, handles: ConeEnqueueHandles): void => {
  const { index, world, state } = ctx;
  const replPourable = ctx.replenishing.pourableLiquids ?? ctx.replenishing.liquids;
  const isRepl = replPourable.has(liq);
  const needsCompeting = isRepl || expandConeLiquidProducers(ctx, cone, liq, handles);
  addVehicleTankTargetsForLiquidToCone(ctx, cone, liq, handles);
  addGeneratorSinksForLiquidToCone(ctx, cone, liq, handles);
  for (const v of [...(index.fillableVesselsByLiquid.get(liq) ?? []), ...index.anyFillableVessels]) {
    addConeVesselItemIfReachable(ctx, cone, v, handles);
    const vDef = index.registry.items.get(v);
    if (
      state.items.has(v) &&
      isPoolLiquidFuelLight(vDef) &&
      vDef!.light!.liquidFuel!.accepts.includes(liq) &&
      poolLightNeedsFirestarter(vDef)
    ) {
      enqueueConeIgnitersIfReachable(ctx, handles);
    }
  }
  if (needsCompeting || (world.vehicleTankLiquidVolumeMicrolitres.get(liq) ?? 0) > EPSILON) {
    enqueueCompetingPourableLiquidsForCone(ctx, cone, liq, handles);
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
        (opt.emptyVessels ?? []).some((e) => cone.items.has(e.item)) ||
        (opt.pourableLiquids ?? []).some((l) => cone.liquids.has(l.liquid)) ||
        (opt.sealedFilledVessels ?? []).some((b) => cone.liquids.has(b.liquid) || cone.items.has(b.item)) ||
        (opt.brokenFilledVessels ?? []).some((b) => cone.liquids.has(b.liquid) || cone.items.has(b.item)) ||
        opt.damagedItems.some((d) => cone.damagedItems.has(d.item)) ||
        (opt.embeddedDonors ?? []).some(
          (e) => cone.items.has(e.item) || e.donor.liquids.some((l) => cone.liquids.has(l.liquid)),
        ) ||
        (opt.actorTypes ?? []).some((a) => cone.actorDamageIds.has(a)) ||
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
  (v.emptyVessels ?? []).some((e) => cone.items.has(e.item)) ||
  (v.pourableLiquids ?? []).some((l) => cone.liquids.has(l.liquid)) ||
  (v.vehicleTankLiquids ?? []).some((l) => cone.liquids.has(l.liquid)) ||
  (v.sealedFilledVessels ?? []).some((b) => cone.liquids.has(b.liquid) || cone.items.has(b.item)) ||
  (v.brokenFilledVessels ?? []).some((b) => cone.liquids.has(b.liquid) || cone.items.has(b.item)) ||
  v.damagedItems.some((d) => cone.damagedItems.has(d.item)) ||
  v.damagedFurniture.some((d) => cone.damagedFurniture.has(d.furniture)) ||
  v.removableFurniture.some((f) => cone.furniture.has(f.furniture)) ||
  v.fixedFurniture.some((f) => cone.furniture.has(f.furniture)) ||
  v.boardings.some((b) => cone.boardings.has(b.boarding)) ||
  v.doorLocks.some((lock) => cone.doorLocks.has(lock)) ||
  v.lockedDoorFurniture.some((f) => cone.lockedDoorFurniture.has(f)) ||
  (v.lockedKeyedDoors ?? []).some((u) => cone.lockedKeyedDoors.has(u)) ||
  v.unlockedKeyedDoors.some((u) => cone.unlockedKeyedDoors.has(u)) ||
  (v.fixedKeyedDoors ?? []).some((u) => isDoorKeyRelevantToCone(u, cone)) ||
  v.embeddedDonors.some((e) => cone.items.has(e.item) || e.donor.liquids.some((l) => cone.liquids.has(l.liquid))) ||
  v.blocks.some((b) => cone.blocks.has(b)) ||
  v.vehicles.some((ve) => ve.count > 0 && cone.vehicleSpecs.has(ve.specKey)) ||
  v.actorTypes.some((a) => cone.actorDamageIds.has(a.actor)) ||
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
    let hit = cone.witnessChoiceTags.has(groupId);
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

const addAttachmentWearAmmoToSet = (index: StaticReachabilityIndex, itemId: string, out: Set<string>): void => {
  if ((index.registry.items.get(itemId)?.firearmAttachmentEffects?.wearPerShot ?? 0) <= EPSILON) {
    return;
  }
  for (const gun of index.firearmsAcceptingAttachment.get(itemId) ?? []) {
    const cal = index.firearmCalibre.get(gun);
    if (cal !== undefined) {
      for (const ammo of index.ammoByCalibre.get(cal) ?? []) {
        out.add(ammo);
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
  // Ammo usable to wear a finite repair attachment in this cone must never collapse to pure-shot macro batching.
  for (const itemId of cone.damagedItems) {
    addAttachmentWearAmmoToSet(index, itemId, nonShotUsedItems);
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
    if (cone.caseProductionCalibres.has(cal)) {
      continue;
    }
    for (const ammo of index.ammoByCalibre.get(cal) ?? []) {
      if (cone.items.has(ammo) && !nonShotUsedItems.has(ammo)) {
        cone.pureShotAmmo.add(ammo);
      }
    }
  }
};

const seedConeShotCalibreItems = (ctx: ConeBuildCtx, cal: string, handles: ConeEnqueueHandles): void => {
  const { index, state } = ctx;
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
};

const seedConeConditionalDryFirearms = (cone: RelevanceCone, handles: ConeEnqueueHandles): void => {
  for (const [gun, entries] of cone.conditionalDryFirearms) {
    handles.addItem(gun);
    for (const entry of entries) {
      for (const att of entry.attachments ?? []) {
        handles.addItem(att);
      }
    }
  }
};

const seedConeFirearmCalibres = (ctx: ConeBuildCtx, cone: RelevanceCone, handles: ConeEnqueueHandles): void => {
  for (const cal of cone.shotCalibres.keys()) {
    seedConeShotCalibreItems(ctx, cal, handles);
  }
  seedConeConditionalDryFirearms(cone, handles);
};

const expandConeConditionalBlocker = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  blockerIdx: number,
  handles: ConeEnqueueHandles,
): void => {
  if (cone.conditionalBlockerIds.has(blockerIdx)) {
    return;
  }
  const node = ctx.world.conditionalBlockers[blockerIdx];
  if (!node) {
    return;
  }
  cone.conditionalBlockerIds.add(blockerIdx);
  handles.addFurn(node.furniture);
  if (node.lockId !== undefined) {
    const keyed = `${node.furniture}\0${node.lockId}`;
    if (
      cone.doorLocks.has(node.lockId) ||
      cone.lockedDoorFurniture.has(node.furniture) ||
      cone.lockedKeyedDoors.has(keyed) ||
      cone.unlockedKeyedDoors.has(keyed)
    ) {
      cone.lockedKeyedDoors.add(keyed);
      cone.unlockedKeyedDoors.add(keyed);
    }
  }
  const work = ctx.index.registry.furniture.get(node.furniture)?.takeApart?.yield;
  addQualityToolsToCone({
    ctx,
    cone,
    qualities: work?.qualities,
    handles,
    includeConsumables: false,
  });
  addToolModifiersToCone(ctx, cone, work?.yields, handles);
  for (const tag of node.exclusiveChoices ?? []) {
    recordWitnessChoiceTag(cone, tag.group, tag.variant);
  }
  for (const aboveIdx of node.aboveBlockers) {
    expandConeConditionalBlocker(ctx, cone, aboveIdx, handles);
  }
};

const expandConeFurniture = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  fId: string,
  handles: ConeEnqueueHandles,
): void => {
  for (const r of ctx.recipesByOutputEntity.get(fId) ?? []) {
    handles.addRecipe(r);
  }
  for (const cond of ctx.world.conditionallyRemovableFurniture) {
    if (cond.furniture !== fId) {
      continue;
    }
    for (const blockerIdx of cond.blockerIds) {
      expandConeConditionalBlocker(ctx, cone, blockerIdx, handles);
    }
    for (const tag of cond.exclusiveChoices ?? []) {
      recordWitnessChoiceTag(cone, tag.group, tag.variant);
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
      expandConeRecipe({ ctx, cone, recipe: recipeQueue.pop()!, handles });
    }
    while (itemQueue.length > 0) {
      expandConeItem(ctx, cone, itemQueue.pop()!, handles);
    }
    while (liquidQueue.length > 0) {
      expandConeLiquid(ctx, cone, liquidQueue.pop()!, handles);
    }
    while (furnQueue.length > 0) {
      expandConeFurniture(ctx, cone, furnQueue.pop()!, handles);
    }
  }
};

export interface SkillServicePreliminaryStage {
  readonly requiredParts: readonly string[];
  readonly requiredQualities?: Readonly<Record<string, number>> | undefined;
  readonly requiredToolItem?: string | undefined;
  readonly requiredPeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
}

export interface SkillServiceTarget {
  readonly requiredFurniture?: readonly string[] | undefined;
  readonly requiredRemovableFurniture?: readonly string[] | undefined;
  readonly requiredParts?: readonly string[] | undefined;
  readonly requiredPartRequirements?: readonly ServicePartRequirement[] | undefined;
  readonly requiredQualities?: Readonly<Record<string, number>> | undefined;
  readonly requiredToolItem?: string | undefined;
  readonly requiredVehicleOutcomes?: readonly number[] | undefined;
  readonly requiredVehiclePeels?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly requiredSurvivingVehicleFittings?: readonly { readonly vIdx: number; readonly fitId: string }[] | undefined;
  readonly preliminaryServiceStages?: readonly SkillServicePreliminaryStage[] | undefined;
  readonly neededLiquids?: ReadonlySet<string> | undefined;
  readonly neededTransferableLiquids?: ReadonlySet<string> | undefined;
  readonly requiredRepairedBrokenVessel?: { readonly itemId: string; readonly liquid: string } | undefined;
  readonly requiredEmbeddedLiquidRecovery?: { readonly itemId: string; readonly liquid: string } | undefined;
  readonly requiredIgniterCycles?:
    | {
        readonly cycles: number;
        readonly excludeOneOfItem?: string | undefined;
        readonly itemId?: string | undefined;
      }
    | undefined;
  readonly requiredActorTypes?: readonly string[] | undefined;
  readonly requiredBoardings?: readonly string[] | undefined;
  readonly requiredDoorLocks?: readonly string[] | undefined;
  readonly requiredLockedDoorFurniture?: readonly string[] | undefined;
  readonly requiredUnlockedKeyedDoors?: readonly string[] | undefined;
  readonly requiredEmptyVessels?: readonly string[] | undefined;
  readonly requiredReceivableVehicleTank?:
    | { readonly vIdx: number; readonly fitId: string; readonly liquid: string }
    | undefined;
  readonly requiredBlocks?: readonly string[] | undefined;
  readonly requiredCutTool?:
    | {
        readonly itemId: string;
        readonly strikeFuel: number;
        readonly cuttableBlocks: readonly string[];
      }
    | undefined;
}

const seedExtraVehiclePeelChain = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly vIdx: number;
  readonly fitId: string;
  readonly handles: ConeEnqueueHandles;
}): void => {
  const { ctx, cone, vIdx, fitId, handles } = params;
  const veh = ctx.world.vehicles[vIdx];
  if (!veh) {
    return;
  }
  cone.vehicleSpecs.add(veh.specKey);
  const planById = new Map(cachedVehicleFittingPlan(ctx.index, veh).map((f) => [f.id, f]));
  const seen = new Set<string>();
  const stack = [fitId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    cone.vehicleKeys.add(`${VEHICLE_PREFIX}${vIdx}:${id}`);
    const fit = planById.get(id);
    if (!fit) {
      continue;
    }
    if (fit.qualities.length > 0) {
      addQualityToolsToCone({
        ctx,
        cone,
        qualities: Object.fromEntries(fit.qualities),
        handles,
        includeConsumables: false,
      });
    }
    stack.push(...fit.blockedBy);
  }
};

const seedExtraReceivableVehicleTank = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  req: { readonly vIdx: number; readonly fitId: string; readonly liquid: string } | undefined,
  handles: ConeEnqueueHandles,
): void => {
  if (req === undefined) {
    return;
  }
  cone.requiredReceivableVehicleTank = req;
  const veh = ctx.world.vehicles[req.vIdx];
  if (!veh) {
    return;
  }
  cone.vehicleSpecs.add(veh.specKey);
  const plan = cachedVehicleFittingPlan(ctx.index, veh);
  const fit = plan.find((f) => f.id === req.fitId);
  if (!fit) {
    return;
  }
  const targets: { readonly vIdx: number; readonly fittingId: string }[] = [];
  collectFittingTankTargetIds(plan, req.vIdx, fit, targets);
  addVehicleSourcesToCone(ctx, cone, targets, handles);
  if (fit.liquid && fit.liquid.volumeMicrolitres > EPSILON && fit.liquid.liquid !== req.liquid) {
    enqueueVehicleTankOccupantDrain(ctx, cone, fit.liquid.liquid, handles);
  }
};

const seedExtraServiceTargetVehicles = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  serviceTarget: SkillServiceTarget,
  handles: ConeEnqueueHandles,
): void => {
  for (const vIdx of serviceTarget.requiredVehicleOutcomes ?? []) {
    const veh = ctx.world.vehicles[vIdx];
    if (veh) {
      cone.vehicleSpecs.add(veh.specKey);
    }
  }
  const allPeels = [
    ...(serviceTarget.requiredVehiclePeels ?? []),
    ...(serviceTarget.preliminaryServiceStages?.flatMap((st) => st.requiredPeels ?? []) ?? []),
  ];
  for (const { vIdx, fitId } of allPeels) {
    seedExtraVehiclePeelChain({ ctx, cone, vIdx, fitId, handles });
  }
  for (const { vIdx, fitId } of serviceTarget.requiredSurvivingVehicleFittings ?? []) {
    const veh = ctx.world.vehicles[vIdx];
    if (veh) {
      cone.vehicleSpecs.add(veh.specKey);
      cone.vehicleKeys.add(`${VEHICLE_PREFIX}${vIdx}:${fitId}`);
    }
  }
  seedExtraReceivableVehicleTank(ctx, cone, serviceTarget.requiredReceivableVehicleTank, handles);
};

const seedConeToolItemRequirement = (params: {
  readonly ctx: ConeBuildCtx;
  readonly cone: RelevanceCone;
  readonly toolId: string;
  readonly handles: ConeEnqueueHandles;
  readonly includeConsumables: boolean;
}): void => {
  const { ctx, cone, toolId, handles, includeConsumables } = params;
  handles.addItem(toolId);
  if (itemCanBeBrokenInWorld(ctx.index, ctx.world, toolId)) {
    registerConeServicePartRequirements(ctx, cone, [{ item: toolId, minCondition: Number.MIN_VALUE }], handles);
  }
  if (includeConsumables) {
    addToolConsumablesToCone(ctx, cone, toolId, handles);
  }
};

const seedConeBlocks = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  blocks: readonly string[] | undefined,
  handles: ConeEnqueueHandles,
): void => {
  for (const blockId of blocks ?? []) {
    cone.blocks.add(blockId);
    for (const r of ctx.recipesByOutputBlock.get(blockId) ?? []) {
      handles.addRecipe(r);
    }
  }
};

const seedExtraServicePreliminaryStages = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  stages: readonly SkillServicePreliminaryStage[] | undefined,
  handles: ConeEnqueueHandles,
): void => {
  for (const st of stages ?? []) {
    for (const partId of st.requiredParts) {
      handles.addItem(partId);
    }
    if (st.requiredToolItem !== undefined) {
      seedConeToolItemRequirement({ ctx, cone, toolId: st.requiredToolItem, handles, includeConsumables: false });
    }
    addQualityToolsToCone({ ctx, cone, qualities: st.requiredQualities, handles, includeConsumables: false });
  }
};

const seedLockedDoorFurnitureKeys = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  furnId: string,
  handles: ConeEnqueueHandles,
): void => {
  cone.lockedDoorFurniture.add(furnId);
  handles.addFurn(furnId);
  const ukPrefix = `${furnId}\0`;
  for (const ukDoor of ctx.world.placedUnlockedKeyedDoors) {
    if (!ukDoor.startsWith(ukPrefix)) {
      continue;
    }
    cone.unlockedKeyedDoors.add(ukDoor);
    cone.lockedKeyedDoors.add(ukDoor);
    const lockId = ukDoor.slice(ukPrefix.length);
    for (const keyId of ctx.index.keysByLock.get(lockId) ?? []) {
      if (ctx.state.items.has(keyId)) {
        handles.addItem(keyId);
      }
    }
  }
};

const seedExtraServiceDoorRequirements = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  serviceTarget: SkillServiceTarget,
  handles: ConeEnqueueHandles,
): void => {
  for (const lockId of serviceTarget.requiredDoorLocks ?? []) {
    cone.doorLocks.add(lockId);
    for (const furnId of ctx.world.placedDoorLockFurniture.get(lockId) ?? []) {
      handles.addFurn(furnId);
      const keyed = `${furnId}\0${lockId}`;
      cone.lockedKeyedDoors.add(keyed);
      cone.unlockedKeyedDoors.add(keyed);
    }
  }
  for (const furnId of serviceTarget.requiredLockedDoorFurniture ?? []) {
    seedLockedDoorFurnitureKeys(ctx, cone, furnId, handles);
  }
  for (const ukDoor of serviceTarget.requiredUnlockedKeyedDoors ?? []) {
    cone.unlockedKeyedDoors.add(ukDoor);
    const sep = ukDoor.indexOf('\0');
    if (sep > 0) {
      handles.addFurn(ukDoor.slice(0, sep));
    }
  }
};

const seedExtraServiceIgniterRequirement = (
  ctx: ConeBuildCtx,
  req: SkillServiceTarget['requiredIgniterCycles'],
  handles: ConeEnqueueHandles,
): void => {
  if (req === undefined) {
    return;
  }
  if (req.itemId !== undefined) {
    handles.addItem(req.itemId);
    return;
  }
  for (const igId of ctx.index.igniterItems) {
    if (ctx.state.items.has(igId)) {
      handles.addItem(igId);
    }
  }
};

const seedExtraServiceVesselRecoveryRequirements = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  serviceTarget: SkillServiceTarget,
  handles: ConeEnqueueHandles,
): void => {
  if (serviceTarget.requiredRepairedBrokenVessel !== undefined) {
    const { itemId, liquid } = serviceTarget.requiredRepairedBrokenVessel;
    handles.addItem(itemId);
    handles.addLiquid(liquid);
    registerConeServicePartRequirements(ctx, cone, [{ item: itemId, minCondition: Number.MIN_VALUE }], handles);
  }
  if (serviceTarget.requiredEmbeddedLiquidRecovery !== undefined) {
    const { itemId, liquid } = serviceTarget.requiredEmbeddedLiquidRecovery;
    handles.addItem(itemId);
    handles.addLiquid(liquid, true);
    const def = ctx.index.registry.items.get(itemId);
    addQualityToolsToCone({ ctx, cone, qualities: def?.disassembly?.qualities, handles, includeConsumables: false });
    if (def?.vessel !== undefined) {
      enqueueDrainOpsForSpentVessel(ctx, cone, itemId, handles);
    }
  }
};

const seedExtraServiceWorldRequirements = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  serviceTarget: SkillServiceTarget,
  handles: ConeEnqueueHandles,
): void => {
  for (const liq of serviceTarget.neededLiquids ?? []) {
    handles.addLiquid(liq);
  }
  for (const liq of serviceTarget.neededTransferableLiquids ?? []) {
    handles.addLiquid(liq);
  }
  seedExtraServiceVesselRecoveryRequirements(ctx, cone, serviceTarget, handles);
  for (const actorId of serviceTarget.requiredActorTypes ?? []) {
    cone.actorDamageIds.add(actorId);
  }
  for (const boardingId of serviceTarget.requiredBoardings ?? []) {
    cone.boardings.add(boardingId);
  }
  seedExtraServiceDoorRequirements(ctx, cone, serviceTarget, handles);
  seedConeBlocks(ctx, cone, serviceTarget.requiredBlocks, handles);
  if (serviceTarget.requiredCutTool !== undefined) {
    const { itemId, strikeFuel, cuttableBlocks } = serviceTarget.requiredCutTool;
    seedConeToolItemRequirement({ ctx, cone, toolId: itemId, handles, includeConsumables: strikeFuel > 0 });
    seedConeBlocks(ctx, cone, cuttableBlocks, handles);
  }
  seedExtraServiceIgniterRequirement(ctx, serviceTarget.requiredIgniterCycles, handles);
};

const seedExtraServiceTarget = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  serviceTarget: SkillServiceTarget,
  handles: ConeEnqueueHandles,
): void => {
  for (const fId of [...(serviceTarget.requiredFurniture ?? []), ...(serviceTarget.requiredRemovableFurniture ?? [])]) {
    const def = ctx.index.registry.furniture.get(fId);
    if (def && isMachine(def)) {
      handles.addMachine(fId);
    } else {
      handles.addFurn(fId);
    }
  }
  for (const partId of serviceTarget.requiredParts ?? []) {
    handles.addItem(partId);
  }
  for (const vId of serviceTarget.requiredEmptyVessels ?? []) {
    handles.addItem(vId);
  }
  if (serviceTarget.requiredPartRequirements && serviceTarget.requiredPartRequirements.length > 0) {
    registerConeServicePartRequirements(ctx, cone, serviceTarget.requiredPartRequirements, handles);
  }
  if (serviceTarget.requiredToolItem !== undefined) {
    seedConeToolItemRequirement({
      ctx,
      cone,
      toolId: serviceTarget.requiredToolItem,
      handles,
      includeConsumables: true,
    });
  }
  addQualityToolsToCone({
    ctx,
    cone,
    qualities: serviceTarget.requiredQualities,
    handles,
    includeConsumables: false,
  });
  seedExtraServicePreliminaryStages(ctx, cone, serviceTarget.preliminaryServiceStages, handles);
  seedExtraServiceTargetVehicles(ctx, cone, serviceTarget, handles);
  seedExtraServiceWorldRequirements(ctx, cone, serviceTarget, handles);
};

const populateBackwardCone = (
  ctx: ConeBuildCtx,
  cone: RelevanceCone,
  extraTarget?: {
    readonly recipe: RecipeDef;
    readonly requiredWorkstationFurnitureId?: string | undefined;
    readonly requiredToolItem?: string | undefined;
    readonly requiredCoexistingItem?: string | undefined;
  },
  extraServiceTarget?: SkillServiceTarget,
): void => {
  const { index, world, replenishing } = ctx;
  const itemQueue: string[] = [];
  const liquidQueue: string[] = [];
  const furnQueue: string[] = [];
  const recipeQueue: RecipeDef[] = [...cone.trainingRecipes];

  const replPourable = replenishing.pourableLiquids ?? replenishing.liquids;
  const isSkippedReplenishingItem = (id: string): boolean => {
    if (!replenishing.pristineItems.has(id)) {
      return false;
    }
    const def = index.registry.items.get(id);
    if (def?.consumable !== undefined && !replenishing.factoryFullCells.has(id)) {
      return false;
    }
    if (def?.vessel !== undefined) {
      return replenishing.serviceableEmptyVessels === undefined
        ? def.vessel.initialContents.kind !== 'filled'
        : replenishing.serviceableEmptyVessels.has(id);
    }
    return true;
  };
  const handles: ConeEnqueueHandles = {
    addItem: (id) => {
      if (!(isSkippedReplenishingItem(id) || cone.items.has(id))) {
        cone.items.add(id);
        itemQueue.push(id);
      }
    },
    addLiquid: (id, includeReplenishing = false) => {
      if ((!includeReplenishing && replPourable.has(id)) || cone.liquids.has(id)) {
        return;
      }
      cone.liquids.add(id);
      liquidQueue.push(id);
    },
    addFurn: (id) => {
      if (!cone.furniture.has(id)) {
        cone.furniture.add(id);
        furnQueue.push(id);
      }
    },
    addMachine: (id) => {
      handles.addFurn(id);
      if (!cone.machines.has(id)) {
        cone.machines.add(id);
        expandConeMachineWitnesses(ctx, cone, id, handles);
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
  if (extraTarget) {
    expandConeRecipe({
      ctx,
      cone,
      recipe: extraTarget.recipe,
      handles,
      requiredWorkstationFurnitureId: extraTarget.requiredWorkstationFurnitureId,
    });
    if (extraTarget.requiredToolItem !== undefined) {
      seedConeToolItemRequirement({
        ctx,
        cone,
        toolId: extraTarget.requiredToolItem,
        handles,
        includeConsumables: true,
      });
    }
    if (extraTarget.requiredCoexistingItem !== undefined) {
      handles.addItem(extraTarget.requiredCoexistingItem);
    }
  }
  if (extraServiceTarget) {
    seedExtraServiceTarget(ctx, cone, extraServiceTarget, handles);
  }
  seedConeFirearmCalibres(ctx, cone, handles);
  drainConeQueues({ ctx, cone, recipeQueue, itemQueue, liquidQueue, furnQueue, handles });
  markConeLootBudgets(world, cone);
  markConeChoiceGroups(world, cone);
  classifyConePureShotAmmo(index, cone);
};

const hasSkillRoleAboveFloor = (
  skills: Readonly<Record<string, number>>,
  otherRoles: readonly string[],
  repeatableFloor: ReadonlyMap<string, number>,
): boolean => {
  for (const [role, reqLvl] of Object.entries(skills)) {
    if (otherRoles.includes(role) && reqLvl > (repeatableFloor.get(role) ?? SKILL_LEVEL_MIN)) {
      return true;
    }
  }
  return false;
};

const coneDependsOnRolesAboveFloor = (
  cone: RelevanceCone,
  otherRoles: readonly string[],
  repeatableFloor: ReadonlyMap<string, number>,
  index: StaticReachabilityIndex,
): boolean => {
  for (const r of cone.recipes) {
    if (
      r.skillUnlock !== undefined &&
      otherRoles.includes(r.skillUnlock.skill) &&
      r.skillUnlock.level > (repeatableFloor.get(r.skillUnlock.skill) ?? SKILL_LEVEL_MIN)
    ) {
      return true;
    }
    if (hasSkillRoleAboveFloor(r.skills, otherRoles, repeatableFloor)) {
      return true;
    }
  }
  for (const fId of cone.furniture) {
    for (const slot of index.partBlueprintByFurniture.get(fId)?.slots ?? []) {
      if (hasSkillRoleAboveFloor(slot.service.skills, otherRoles, repeatableFloor)) {
        return true;
      }
    }
  }
  return false;
};

const conesShareResource = (
  a: RelevanceCone,
  b: RelevanceCone,
  repeatableFloor: ReadonlyMap<string, number>,
  index: StaticReachabilityIndex,
): boolean => {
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
    overlaps(a.blocks, b.blocks) ||
    overlaps(a.boardings, b.boardings) ||
    overlaps(a.doorLocks, b.doorLocks) ||
    overlaps(a.lockedDoorFurniture, b.lockedDoorFurniture) ||
    overlaps(a.lockedKeyedDoors, b.lockedKeyedDoors) ||
    overlaps(a.unlockedKeyedDoors, b.unlockedKeyedDoors) ||
    overlaps(a.conditionalBlockerIds, b.conditionalBlockerIds) ||
    overlaps(a.vehicleKeys, b.vehicleKeys) ||
    overlaps(a.vehicleSpecs, b.vehicleSpecs) ||
    overlaps(a.lootBudgets, b.lootBudgets) ||
    overlaps(a.choiceGroups, b.choiceGroups) ||
    overlaps(a.consumables, b.consumables) ||
    overlaps(a.machines, b.machines) ||
    overlaps(a.powerGenIds, b.powerGenIds) ||
    overlaps(a.powerBatIds, b.powerBatIds) ||
    overlaps(a.damagedItems, b.damagedItems) ||
    overlaps(a.damagedFurniture, b.damagedFurniture) ||
    overlaps(a.damagedBlocks, b.damagedBlocks) ||
    overlaps(a.actorDamageIds, b.actorDamageIds) ||
    coneDependsOnRolesAboveFloor(a, b.roles, repeatableFloor, index) ||
    coneDependsOnRolesAboveFloor(b, a.roles, repeatableFloor, index)
  );
};

const addAllToSet = <T>(target: Set<T>, src: ReadonlySet<T>): void => {
  for (const v of src) {
    target.add(v);
  }
};

const mergeMapOfSets = <K, V>(target: Map<K, Set<V>>, src: ReadonlyMap<K, ReadonlySet<V>>): void => {
  for (const [k, values] of src) {
    let set = target.get(k);
    if (!set) {
      set = new Set();
      target.set(k, set);
    }
    addAllToSet(set, values);
  }
};

const mergeMapOfMaps = <K1, K2, V>(target: Map<K1, Map<K2, V>>, src: ReadonlyMap<K1, ReadonlyMap<K2, V>>): void => {
  for (const [k1, entries] of src) {
    let dst = target.get(k1);
    if (!dst) {
      dst = new Map();
      target.set(k1, dst);
    }
    for (const [k2, v] of entries) {
      dst.set(k2, v);
    }
  }
};

const mergeMapOfLists = <K, V>(target: Map<K, V[]>, src: ReadonlyMap<K, readonly V[]>): void => {
  for (const [k, entries] of src) {
    let dst = target.get(k);
    if (!dst) {
      dst = [];
      target.set(k, dst);
    }
    for (const e of entries) {
      dst.push(e);
    }
  }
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
  addAllToSet(target.items, src.items);
  addAllToSet(target.liquids, src.liquids);
  addAllToSet(target.furniture, src.furniture);
  addAllToSet(target.blocks, src.blocks);
  addAllToSet(target.boardings, src.boardings);
  addAllToSet(target.doorLocks, src.doorLocks);
  addAllToSet(target.lockedDoorFurniture, src.lockedDoorFurniture);
  addAllToSet(target.lockedKeyedDoors, src.lockedKeyedDoors);
  addAllToSet(target.unlockedKeyedDoors, src.unlockedKeyedDoors);
  addAllToSet(target.conditionalBlockerIds, src.conditionalBlockerIds);
  addAllToSet(target.vehicleKeys, src.vehicleKeys);
  addAllToSet(target.vehicleBlockerKeys, src.vehicleBlockerKeys);
  addAllToSet(target.vehicleSpecs, src.vehicleSpecs);
  addAllToSet(target.lootBudgets, src.lootBudgets);
  addAllToSet(target.choiceGroups, src.choiceGroups);
  addAllToSet(target.consumables, src.consumables);
  addAllToSet(target.machines, src.machines);
  addAllToSet(target.powerGenIds, src.powerGenIds);
  addAllToSet(target.powerBatIds, src.powerBatIds);
  addAllToSet(target.damagedItems, src.damagedItems);
  addAllToSet(target.serviceConditionItems, src.serviceConditionItems);
  addAllToSet(target.repairPracticeDamagedItems, src.repairPracticeDamagedItems);
  addAllToSet(target.damagedFurniture, src.damagedFurniture);
  addAllToSet(target.damagedBlocks, src.damagedBlocks);
  addAllToSet(target.actorDamageIds, src.actorDamageIds);
  addAllToSet(target.recipes, src.recipes);
  addAllToSet(target.trainingRecipes, src.trainingRecipes);
  addAllToSet(target.repeatableRecipes, src.repeatableRecipes);
  addAllToSet(target.drainRecipes, src.drainRecipes);
  addAllToSet(target.caseProductionCalibres, src.caseProductionCalibres);
  addAllToSet(target.pureShotAmmo, src.pureShotAmmo);
  mergeMapOfSets(target.witnessChoiceTags, src.witnessChoiceTags);
  mergeMapOfMaps(target.shotCalibres, src.shotCalibres);
  for (const [rId, books] of src.conditionalBookRecipes) {
    if (!target.conditionalBookRecipes.has(rId)) {
      target.conditionalBookRecipes.set(rId, books);
    }
  }
  mergeMapOfLists(target.conditionalDryFirearms, src.conditionalDryFirearms);
  if (src.truncated) {
    target.truncated = true;
  }
};

// ---- Exact Projected Option Pruning for Loot Budgets & Choice Groups ----

const formatProjectedPoolConditionSuffix = (e: {
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
}): string => {
  const lo = e.condition ?? 1;
  const hi = e.maxCondition ?? lo;
  const inc = e.maxInclusive !== false;
  if (lo >= 1 && hi >= 1 && inc) {
    return '';
  }
  const close = inc ? ']' : ')';
  const sup = formatConditionSupportTag(e.conditionSupport);
  return lo === hi
    ? `[${formatCondNum(lo)}${close}${sup}`
    : `[${formatCondNum(lo)}..${formatCondNum(hi)}${close}${sup}`;
};

const formatProjectedPoolItemKey = (
  e: {
    readonly item: string;
    readonly chargeShare?: number | undefined;
    readonly energyMicrojoules?: number | undefined;
    readonly rawCharge?: boolean | undefined;
    readonly condition?: number | undefined;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
  },
  includeCondition: boolean,
): string => {
  const energy = e.energyMicrojoules === undefined ? '' : `#${e.energyMicrojoules}`;
  const raw = e.rawCharge ? '~r' : '';
  const cond = includeCondition ? formatProjectedPoolConditionSuffix(e) : '';
  return `${e.item}@${formatCondNum(e.chargeShare ?? 1)}${energy}${raw}${cond}`;
};

const appendProjectedOptionItemsAndLiquids = (opt: LootRollOption, cone: RelevanceCone, parts: string[]): void => {
  const items = new Map<string, number>();
  for (const e of opt.items) {
    if (cone.items.has(e.item) || cone.consumables.has(e.item)) {
      const k = formatProjectedPoolItemKey(e, cone.consumables.has(e.item));
      items.set(k, (items.get(k) ?? 0) + e.count);
    }
  }
  for (const k of [...items.keys()].sort(compareCodeUnits)) {
    parts.push(`i:${k}=${items.get(k)}`);
  }
  const evs = (opt.emptyVessels ?? [])
    .filter((e) => cone.items.has(e.item))
    .map((e) => `ev:${e.item}=${e.count}/${e.serviceable ? 1 : 0}`)
    .sort(compareCodeUnits);
  parts.push(...evs);
  const liqs = new Map<string, number>();
  for (const l of opt.pourableLiquids ?? []) {
    if (cone.liquids.has(l.liquid)) {
      liqs.set(l.liquid, (liqs.get(l.liquid) ?? 0) + l.volumeMicrolitres);
    }
  }
  for (const k of [...liqs.keys()].sort(compareCodeUnits)) {
    parts.push(`lp:${k}=${formatCondNum(liqs.get(k)!)}`);
  }
  const sfvs = (opt.sealedFilledVessels ?? [])
    .filter((b) => cone.liquids.has(b.liquid) || cone.items.has(b.item))
    .map((b) => `sfv:${b.item}:${b.liquid}@${formatCondNum(b.volumeMicrolitres)}=${b.count}`)
    .sort(compareCodeUnits);
  parts.push(...sfvs);
};

const projectedOptionSignature = (opt: LootRollOption, cone: RelevanceCone): string => {
  const parts: string[] = [];
  appendProjectedOptionItemsAndLiquids(opt, cone, parts);
  const dmgs = opt.damagedItems
    .filter((d) => cone.damagedItems.has(d.item))
    .map((d) => {
      const close = d.maxInclusive === false ? ')' : '';
      const sup = formatConditionSupportTag(d.conditionSupport);
      return d.maxCondition !== undefined && d.maxCondition !== d.condition
        ? `d:${d.item}@${formatCondNum(d.condition)}..${formatCondNum(d.maxCondition)}${close}${sup}=${d.count}`
        : `d:${d.item}@${formatCondNum(d.condition)}${close}${sup}=${d.count}`;
    })
    .sort(compareCodeUnits);
  parts.push(...dmgs);
  const embs = (opt.embeddedDonors ?? [])
    .filter((e) => cone.items.has(e.item) || e.donor.liquids.some((l) => cone.liquids.has(l.liquid)))
    .map((e) => embeddedDonorSignature(e.item, e.donor))
    .sort(compareCodeUnits);
  parts.push(...embs);
  const bfvs = (opt.brokenFilledVessels ?? [])
    .filter((b) => cone.liquids.has(b.liquid) || cone.items.has(b.item))
    .map((b) => `bfv:${b.item}:${b.liquid}@${formatCondNum(b.volumeMicrolitres)}=${b.count}`)
    .sort(compareCodeUnits);
  parts.push(...bfvs);
  const acts = (opt.actorTypes ?? [])
    .filter((a) => cone.actorDamageIds.has(a))
    .map((a) => `act:${a}`)
    .sort(compareCodeUnits);
  parts.push(...acts);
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

interface PrunedChoiceVariant {
  readonly variantIdx: number;
  readonly variant: PlacementVariantDelta;
}

const formatPoolDonorVesselFill = (vf: EmbeddedDonorVesselFill | undefined): string => {
  if (!vf) {
    return '';
  }
  let tag = '!s';
  if (vf.broken) {
    tag = '!b';
  } else if (vf.pourable) {
    tag = '~p';
  }
  return `${tag}:${vf.liquid}@${formatCondNum(vf.volumeMicrolitres)}`;
};

const embeddedDonorSignature = (item: string, donor: EmbeddedCraftedDonor): string => {
  const liqs = donor.liquids
    .map((l) => `${l.liquid}=${formatCondNum(l.volumeMicrolitres)}`)
    .sort(compareCodeUnits)
    .join(',');
  return `e:${item}x${donor.count}@${formatCondNum(donor.burnShare)}${formatPoolDonorVesselFill(donor.vesselFill)}[${liqs}]`;
};

const formatProjectedDamagedItemKey = (prefix: string, d: PlacementVariantDelta['damagedItems'][number]): string => {
  const close = d.maxInclusive === false ? ')' : '';
  const sup = formatConditionSupportTag(d.conditionSupport);
  return d.maxCondition !== undefined && d.maxCondition !== d.condition
    ? `${prefix}:${d.item}@${formatCondNum(d.condition)}..${formatCondNum(d.maxCondition)}${close}${sup}=${d.count}`
    : `${prefix}:${d.item}@${formatCondNum(d.condition)}${close}${sup}=${d.count}`;
};

const appendVariantDamageAndEmbedded = (v: PlacementVariantDelta, cone: RelevanceCone, parts: string[]): void => {
  for (const d of v.damagedItems) {
    if (cone.damagedItems.has(d.item)) {
      parts.push(formatProjectedDamagedItemKey('di', d));
    }
  }
  for (const d of v.damagedFurniture) {
    if (cone.damagedFurniture.has(d.furniture)) {
      parts.push(`df:${d.furniture}@${formatCondNum(d.wear)}=${d.count}`);
    }
  }
  for (const e of v.embeddedDonors) {
    if (cone.items.has(e.item) || e.donor.liquids.some((l) => cone.liquids.has(l.liquid))) {
      parts.push(embeddedDonorSignature(e.item, e.donor));
    }
  }
  for (const b of v.brokenFilledVessels ?? []) {
    if (cone.liquids.has(b.liquid) || cone.items.has(b.item)) {
      parts.push(`bfv:${b.item}:${b.liquid}@${formatCondNum(b.volumeMicrolitres)}=${b.count}`);
    }
  }
};

const appendVariantLiquidEntries = (v: PlacementVariantDelta, cone: RelevanceCone, parts: string[]): void => {
  for (const l of v.pourableLiquids ?? []) {
    if (cone.liquids.has(l.liquid)) {
      parts.push(`lp:${l.liquid}=${formatCondNum(l.volumeMicrolitres)}`);
    }
  }
  for (const l of v.vehicleTankLiquids ?? []) {
    if (cone.liquids.has(l.liquid)) {
      parts.push(`lv:${l.liquid}=${formatCondNum(l.volumeMicrolitres)}`);
    }
  }
  for (const sfv of v.sealedFilledVessels ?? []) {
    if (cone.liquids.has(sfv.liquid) || cone.items.has(sfv.item)) {
      parts.push(`sfv:${sfv.item}:${sfv.liquid}@${formatCondNum(sfv.volumeMicrolitres)}=${sfv.count}`);
    }
  }
};

const appendVariantItemsAndLiquids = (v: PlacementVariantDelta, cone: RelevanceCone, parts: string[]): void => {
  for (const e of v.items) {
    if (cone.items.has(e.item) || cone.consumables.has(e.item)) {
      parts.push(`i:${formatProjectedPoolItemKey(e, cone.consumables.has(e.item))}=${e.count}`);
    }
  }
  for (const e of v.emptyVessels ?? []) {
    if (cone.items.has(e.item)) {
      parts.push(`ev:${e.item}=${e.count}/${e.serviceable ? 1 : 0}`);
    }
  }
  appendVariantLiquidEntries(v, cone, parts);
  appendVariantDamageAndEmbedded(v, cone, parts);
};

const appendCountedDoorLockKeys = (params: {
  readonly items: readonly string[];
  readonly allowed: ReadonlySet<string>;
  readonly prefix: string;
  readonly parts: string[];
}): void => {
  const { items, allowed, prefix, parts } = params;
  const counts = new Map<string, number>();
  for (const entry of items) {
    if (allowed.has(entry)) {
      counts.set(entry, (counts.get(entry) ?? 0) + 1);
    }
  }
  for (const [entry, cnt] of counts) {
    parts.push(`${prefix}:${entry}=${cnt}`);
  }
};

const appendVariantDoorLockKeys = (v: PlacementVariantDelta, cone: RelevanceCone, parts: string[]): void => {
  for (const lock of v.doorLocks) {
    if (cone.doorLocks.has(lock)) {
      parts.push(`dl:${lock}`);
    }
  }
  appendCountedDoorLockKeys({ items: v.lockedDoorFurniture, allowed: cone.lockedDoorFurniture, prefix: 'ldf', parts });
  appendCountedDoorLockKeys({
    items: v.lockedKeyedDoors ?? [],
    allowed: cone.lockedKeyedDoors,
    prefix: 'lkd',
    parts,
  });
  appendCountedDoorLockKeys({ items: v.unlockedKeyedDoors, allowed: cone.unlockedKeyedDoors, prefix: 'ukd', parts });
  const fkCounts = new Map<string, number>();
  for (const fk of v.fixedKeyedDoors ?? []) {
    if (isDoorKeyRelevantToCone(fk, cone)) {
      fkCounts.set(fk, (fkCounts.get(fk) ?? 0) + 1);
    }
  }
  for (const [entry, cnt] of fkCounts) {
    parts.push(`fkd:${entry}=${cnt}`);
  }
};

const appendVariantFurnitureAndBoardings = (
  v: PlacementVariantDelta,
  cone: RelevanceCone,
  world: WorldSources,
  parts: string[],
): void => {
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
  if ((v.conditionalRemovals?.length ?? 0) > 0) {
    const topo = serializeConditionalRemovalsTopology(
      (v.conditionalRemovals ?? []).filter((c) => cone.furniture.has(c.furniture)),
      world.conditionalBlockers,
    );
    if (topo !== '') {
      parts.push(`cr:${topo}`);
    }
  }
  for (const b of v.boardings) {
    if (cone.boardings.has(b.boarding)) {
      parts.push(`b:${b.boarding}=${b.count}`);
    }
  }
  appendVariantDoorLockKeys(v, cone, parts);
};

const appendVariantVehicles = (v: PlacementVariantDelta, cone: RelevanceCone, parts: string[]): void => {
  for (const ve of v.vehicles) {
    if (ve.count > 0 && cone.vehicleSpecs.has(ve.specKey)) {
      parts.push(`veh:${ve.specKey}=${ve.count}`);
    }
  }
};

const projectedVariantSignature = (params: {
  readonly groupId: string;
  readonly variantIdx: number;
  readonly v: PlacementVariantDelta;
  readonly cone: RelevanceCone;
  readonly world: WorldSources;
}): string => {
  const { groupId, variantIdx, v, cone, world } = params;
  const parts: string[] = [];
  if (cone.witnessChoiceTags.get(groupId)?.has(variantIdx)) {
    parts.push(`tag:${groupId}=${variantIdx}`);
  }
  appendVariantItemsAndLiquids(v, cone, parts);
  appendVariantFurnitureAndBoardings(v, cone, world, parts);
  appendVariantVehicles(v, cone, parts);
  for (const b of v.blocks) {
    if (cone.blocks.has(b)) {
      parts.push(`blk:${b}`);
    }
  }
  for (const a of v.actorTypes) {
    if (cone.actorDamageIds.has(a.actor)) {
      parts.push(`act:${a.actor}=${a.count}`);
    }
  }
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

const pruneVariantsForCone = (
  group: PlacementChoiceGroup,
  cone: RelevanceCone,
  world: WorldSources,
): PrunedChoiceVariant[] => {
  const seen = new Set<string>();
  const unique: PrunedChoiceVariant[] = [];
  const preserveCappedDuplicates = group.variantCaps !== undefined;
  for (let variantIdx = 0; variantIdx < group.variants.length; variantIdx += 1) {
    const variant = group.variants[variantIdx]!;
    const sig = projectedVariantSignature({ groupId: group.id, variantIdx, v: variant, cone, world });
    if (sig === '' || (!preserveCappedDuplicates && seen.has(sig))) {
      continue;
    }
    seen.add(sig);
    unique.push({ variantIdx, variant });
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

const isFreeReplenishingLiquidAlt = (
  pool: MutableFinitePool,
  replPourable: ReadonlySet<string>,
  liquid: string,
): boolean =>
  replPourable.has(liquid) &&
  (pool.pourableLiquids.get(liquid) ?? 0) <= EPSILON &&
  !(pool.trackedExtraEmptyVessels && pool.infinitePourableLiquids.has(liquid));

const collectSingleGroupChoices = (
  registry: Registry,
  group: RecipeDef['components'][number],
  replenishing: ReplenishingPool,
  pool: MutableFinitePool,
): RecipeGroupChoice[] => {
  const replPourable = replenishing.pourableLiquids ?? replenishing.liquids;
  if (
    group.some((a) =>
      'item' in a
        ? isItemReplenishingAsSolidComponent(registry, replenishing, a.item)
        : isFreeReplenishingLiquidAlt(pool, replPourable, a.liquid),
    )
  ) {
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
  registry: Registry,
  recipe: RecipeDef,
  replenishing: ReplenishingPool,
  pool: MutableFinitePool,
): RecipeGroupChoice[][] | undefined => {
  const groupChoices: RecipeGroupChoice[][] = [];
  for (const group of recipe.components) {
    const opts = collectSingleGroupChoices(registry, group, replenishing, pool);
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

/** Enumerates every satisfiable component combination available in `pool`. */
const enumerateSatisfiableRecipeInputs = (
  registry: Registry,
  recipe: RecipeDef,
  replenishing: ReplenishingPool,
  pool: MutableFinitePool,
): AggregatedInputs[] => {
  const groupChoices = collectSatisfiableGroupChoices(registry, recipe, replenishing, pool);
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

interface ToolCellDrain {
  readonly itemId: string;
  readonly fromCharge: number;
  readonly fromEnergyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly drain: number;
}

interface MachineRunOutcome {
  readonly witness?: PowerGridWitness | undefined;
  readonly powerRes?: PowerWitnessRunResult | undefined;
  readonly prevTransferableLiquids?: ReadonlyMap<string, number> | undefined;
  readonly repairedServiceNodes: readonly PowerWitnessServiceNode[];
}

interface OperatingCostPlan {
  readonly postServicePool: MutableFinitePool;
  readonly machineWitnessResult?: PowerWitnessRunResult | undefined;
  readonly repairedServiceNodes?: readonly PowerWitnessServiceNode[] | undefined;
  readonly cellDrains: readonly ToolCellDrain[];
  readonly durationGameSeconds: number;
}

interface StationOption {
  readonly furnId: string | undefined;
  readonly bonus: number;
  readonly powered: boolean;
}

const stationOptionSuppliesRecipeQuality = (
  registry: Registry,
  furnId: string | undefined,
  recipeQualities: readonly (readonly [string, number])[],
): boolean => {
  const qualities = furnId === undefined ? undefined : registry.furniture.get(furnId)?.workstation?.qualities;
  return qualities !== undefined && recipeQualities.some(([q, lvl]) => (qualities[q] ?? 0) >= lvl);
};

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
  if (bestUnpoweredBonus < 0) {
    return poweredOpts;
  }
  const out: StationOption[] = [{ furnId: undefined, bonus: bestUnpoweredBonus, powered: false }];
  const recipeQualities = Object.entries(recipe.qualities);
  for (const opt of poweredOpts) {
    if (
      opt.bonus > bestUnpoweredBonus + EPSILON ||
      stationOptionSuppliesRecipeQuality(registry, opt.furnId, recipeQualities)
    ) {
      out.push(opt);
    }
  }
  return out;
};

const powerRunResidualKey = (res: PowerWitnessRunResult): string => {
  const mapPart = (m: ReadonlyMap<string, number>) =>
    [...m.entries()]
      .filter(([, v]) => v > EPSILON)
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([k, v]) => `${k}=${canonNum(v)}`)
      .join(',');
  return `${mapPart(res.nextGenOwnFuelLitres)}|${mapPart(res.nextBatteryStoredWh)}|${mapPart(res.nextLiquidVolumeMicrolitres)}`;
};

const appendWitnessMachineOutcomes = (params: {
  readonly index: StaticReachabilityIndex;
  readonly witness: PowerGridWitness;
  readonly postSpendPool: MutableFinitePool;
  readonly segments: readonly PowerPhaseSegment[];
  readonly durationGameSeconds: number;
  readonly seen: Set<string>;
  readonly results: MachineRunOutcome[];
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): void => {
  const { index, witness, postSpendPool, segments, durationGameSeconds, seen, results, onPowerBindingTruncated } =
    params;
  const unrepaired = unrepairedPoolServiceNodes(postSpendPool, witness);
  const svcKey = unrepaired
    .map((sn) => `${sn.nodeId}:${sn.parts.join('+')}`)
    .sort(compareCodeUnits)
    .join(';');
  if (witness.isZeroPowerResourceInfinite) {
    const key = `inf|c:${witness.cablesNeeded}|${svcKey}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push({ witness, powerRes: undefined, repairedServiceNodes: unrepaired });
    }
    return;
  }
  const prevTransferableLiquids = extractTransferablePoolLiquidMap(index, postSpendPool);
  const { results: resultsForWitness, truncated } = simulatePowerWitnessAlternativesForDuration({
    witness,
    durationGameSeconds,
    segments,
    genOwnFuelLitres: postSpendPool.powerGenFuel,
    batteryStoredWh: postSpendPool.powerBatWh,
    liquidVolumeMicrolitres: prevTransferableLiquids,
  });
  if (truncated) {
    onPowerBindingTruncated?.();
  }
  for (const res of resultsForWitness) {
    const key = `${powerRunResidualKey(res)}|c:${witness.cablesNeeded}|${svcKey}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push({ witness, powerRes: res, prevTransferableLiquids, repairedServiceNodes: unrepaired });
    }
  }
};

const simulateMachineOptionsForStation = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly postSpendPool: MutableFinitePool;
  readonly segments: readonly PowerPhaseSegment[];
  readonly sOpt: StationOption;
  readonly durationGameSeconds: number;
  readonly skills?: ReadonlyMap<string, number> | undefined;
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): MachineRunOutcome[] => {
  const { index, state, postSpendPool, segments, sOpt, durationGameSeconds, skills, onPowerBindingTruncated } = params;
  if (!sOpt.powered || hasUnconditionalInfiniteWitness(state, sOpt.furnId!)) {
    return [{ powerRes: undefined, repairedServiceNodes: [] }];
  }
  const results: MachineRunOutcome[] = [];
  const seen = new Set<string>();
  for (const witness of witnessesForFurniture(state, sOpt.furnId!)) {
    if (!isWitnessReadyInPool({ index, pool: postSpendPool, witness, state, skills })) {
      continue;
    }
    appendWitnessMachineOutcomes({
      index,
      witness,
      postSpendPool,
      segments,
      durationGameSeconds,
      seen,
      results,
      onPowerBindingTruncated,
    });
  }
  return results;
};

type PoolPaidMachineWitnessMap = ReadonlyMap<string, PowerGridWitness | undefined>;

const isPoolPaidMachineReady = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly paidMachines: PoolPaidMachineWitnessMap;
  readonly furnId: string;
}): boolean => {
  const { index, state, pool, paidMachines, furnId } = params;
  if (!paidMachines.has(furnId) || poolFurnitureCount(pool, furnId) < 1) {
    return false;
  }
  const witness = paidMachines.get(furnId);
  return witness === undefined || isWitnessReadyInPool({ index, pool, witness, state });
};

const isPoolPaidMachineUnconditionallySafe = (
  paidMachines: PoolPaidMachineWitnessMap,
  furnId: string,
  cableSafe: boolean,
): boolean => Boolean(paidMachines.has(furnId) && (cableSafe || (paidMachines.get(furnId)?.cablesNeeded ?? 0) <= 0));

const isQualityCoveredFreeInBranch = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly paidMachines: PoolPaidMachineWitnessMap;
  readonly quality: string;
  readonly level: number;
}): boolean => {
  const { index, state, pool, paidMachines, quality, level } = params;
  for (const paidFurnId of paidMachines.keys()) {
    if (
      (index.registry.furniture.get(paidFurnId)?.workstation?.qualities[quality] ?? 0) >= level &&
      isPoolPaidMachineReady({ index, state, pool, paidMachines, furnId: paidFurnId })
    ) {
      return true;
    }
  }
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const furnId of furnIds) {
      const def = index.registry.furniture.get(furnId);
      if (
        def?.workstation &&
        (def.workstation.qualities[quality] ?? 0) >= level &&
        poolFurnitureCount(pool, furnId) >= 1 &&
        (!isMachine(def) || isMachineFreeQualityProviderInPool(index, state, pool, furnId))
      ) {
        return true;
      }
    }
  }
  return (index.itemsByQuality.get(quality) ?? []).some(
    (entry) => entry.level >= level && !entry.hasConsumableSlot && usablePoolToolCopyCount(pool, entry.item) >= 1,
  );
};

const isPoolToolSafeFromServiceRepair = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  itemId: string,
): boolean => (pool.stock.get(itemId) ?? 0) === Number.POSITIVE_INFINITY || !index.furnitureAcceptingPart.has(itemId);

const isPoolWorkstationSafeFreeQuality = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly furnId: string;
  readonly quality: string;
  readonly level: number;
  readonly paidMachines: PoolPaidMachineWitnessMap;
  readonly cableSafe: boolean;
}): boolean => {
  const { index, state, pool, furnId, quality, level, paidMachines, cableSafe } = params;
  const def = index.registry.furniture.get(furnId);
  if (
    !(def?.workstation && (def.workstation.qualities[quality] ?? 0) >= level && poolFurnitureCount(pool, furnId) >= 1)
  ) {
    return false;
  }
  if (
    !isMachine(def) ||
    isPoolPaidMachineUnconditionallySafe(paidMachines, furnId, cableSafe) ||
    hasUnconditionalInfiniteWitness(state, furnId)
  ) {
    return true;
  }
  return cableSafe && isMachineFreeQualityProviderInPool(index, state, pool, furnId);
};

const hasSafeFreePoolToolForQuality = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  quality: string,
  level: number,
): boolean =>
  (index.itemsByQuality.get(quality) ?? []).some(
    (entry) =>
      entry.level >= level &&
      !entry.hasConsumableSlot &&
      usablePoolToolCopyCount(pool, entry.item) >= 1 &&
      isPoolToolSafeFromServiceRepair(index, pool, entry.item),
  );

const hasAnyPoolCableServicePart = (index: StaticReachabilityIndex): boolean => {
  for (const cId of index.cableItems) {
    if (index.furnitureAcceptingPart.has(cId)) {
      return true;
    }
  }
  return false;
};

const isQualityUnconditionallySafeFreeInBranch = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly paidMachines: PoolPaidMachineWitnessMap;
  readonly quality: string;
  readonly level: number;
}): boolean => {
  const { index, state, pool, paidMachines, quality, level } = params;
  const cableSafe = !hasAnyPoolCableServicePart(index);
  for (const paidFurnId of paidMachines.keys()) {
    if (
      (index.registry.furniture.get(paidFurnId)?.workstation?.qualities[quality] ?? 0) >= level &&
      isPoolPaidMachineUnconditionallySafe(paidMachines, paidFurnId, cableSafe)
    ) {
      return true;
    }
  }
  if (hasSafeFreePoolToolForQuality(index, pool, quality, level)) {
    return true;
  }
  for (const furnIds of index.furnitureByWorkstation.values()) {
    for (const furnId of furnIds) {
      if (isPoolWorkstationSafeFreeQuality({ index, state, pool, furnId, quality, level, paidMachines, cableSafe })) {
        return true;
      }
    }
  }
  return false;
};

interface SkillQualityBranch {
  readonly pool: MutableFinitePool;
  readonly powerRes: PowerWitnessRunResult | undefined;
  readonly repairedServiceNodes: readonly PowerWitnessServiceNode[];
  readonly spentServiceCellBins: readonly string[];
  readonly paidTools: ReadonlySet<string>;
  readonly paidMachines: PoolPaidMachineWitnessMap;
  readonly freeQualities: readonly (readonly [string, number])[];
  readonly usedCellBins: ReadonlyMap<string, number>;
  readonly usedCellsByItem: ReadonlyMap<string, number>;
  readonly cellDrains: readonly ToolCellDrain[];
}

const canonicalCellDrainsKey = (drains: readonly ToolCellDrain[]): string =>
  [...drains]
    .map((d) => {
      const condKey = poolCellBinCondKey({
        count: 1,
        charge: d.fromCharge,
        condition: d.condition,
        maxCondition: d.maxCondition,
        maxInclusive: d.maxInclusive,
        conditionSupport: d.conditionSupport,
      });
      return d.fromEnergyMicrojoules === undefined
        ? `${d.itemId}@${d.fromCharge}${condKey}-${d.drain}`
        : `${d.itemId}@e${d.fromEnergyMicrojoules}${condKey}-${d.drain}`;
    })
    .sort(compareCodeUnits)
    .join('|');

const skillOperatingPlanKey = (
  powerRes: PowerWitnessRunResult | undefined,
  repairedServiceNodes: readonly PowerWitnessServiceNode[],
  spentServiceCellBins: readonly string[],
  cellDrains: readonly ToolCellDrain[],
): string => {
  const svcKey = repairedServiceNodes
    .map((sn) => `${sn.nodeId}:${sn.parts.join('+')}`)
    .sort(compareCodeUnits)
    .join(';');
  const spentKey = [...spentServiceCellBins].sort(compareCodeUnits).join(',');
  return `${powerRes ? powerRunResidualKey(powerRes) : 'inf'}|${svcKey}|${spentKey}|${canonicalCellDrainsKey(cellDrains)}`;
};

const withPaidToolCellBin = (params: {
  readonly branch: SkillQualityBranch;
  readonly toolItem: string;
  readonly cId: string;
  readonly binKey: string;
  readonly usedInBin: number;
  readonly usedPhysical: number;
  readonly fromCharge: number;
  readonly fromEnergyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly drain: number;
}): SkillQualityBranch => {
  const {
    branch,
    toolItem,
    cId,
    binKey,
    usedInBin,
    usedPhysical,
    fromCharge,
    fromEnergyMicrojoules,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    drain,
  } = params;
  const paidTools = new Set(branch.paidTools);
  paidTools.add(toolItem);
  const usedCellBins = new Map(branch.usedCellBins);
  usedCellBins.set(binKey, usedInBin + 1);
  const usedCellsByItem = new Map(branch.usedCellsByItem);
  usedCellsByItem.set(cId, usedPhysical + 1);
  return {
    ...branch,
    paidTools,
    usedCellBins,
    usedCellsByItem,
    cellDrains: [
      ...branch.cellDrains,
      {
        itemId: cId,
        fromCharge,
        ...(fromEnergyMicrojoules === undefined ? {} : { fromEnergyMicrojoules }),
        ...poolCellBinCondFields(condition, maxCondition, maxInclusive, conditionSupport),
        drain,
      },
    ],
  };
};

const canReserveCellItem = (index: StaticReachabilityIndex, branch: SkillQualityBranch, cId: string): boolean => {
  if (!index.registry.items.get(cId)?.consumable) {
    return false;
  }
  const totalPhysical = branch.pool.stock.get(cId) ?? 0;
  if (totalPhysical < 1) {
    return false;
  }
  return totalPhysical === Number.POSITIVE_INFINITY || (branch.usedCellsByItem.get(cId) ?? 0) < totalPhysical;
};

const expandSkillBranchCellBins = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branch: SkillQualityBranch;
  readonly toolItem: string;
  readonly cId: string;
  readonly drain: number;
  readonly seenDrains: Set<string>;
  readonly nextBranches: SkillQualityBranch[];
}): boolean => {
  const { index, branch, toolItem, cId, drain, seenDrains, nextBranches } = params;
  if (!canReserveCellItem(index, branch, cId)) {
    return false;
  }
  const usedPhysical = branch.usedCellsByItem.get(cId) ?? 0;
  for (const bin of branch.pool.consumableCells.get(cId) ?? []) {
    if (!poolCellBinCovers(index.registry, cId, bin, drain)) {
      continue;
    }
    if (bin.count === Number.POSITIVE_INFINITY) {
      const paidTools = new Set(branch.paidTools);
      paidTools.add(toolItem);
      nextBranches.push({ ...branch, paidTools });
      return isPoolToolSafeFromServiceRepair(index, branch.pool, toolItem);
    }
    const binKey = `${cId}\0${poolCellBinIdentityKey(bin)}`;
    const usedInBin = branch.usedCellBins.get(binKey) ?? 0;
    const sig = `${toolItem}:${binKey}`;
    if (usedInBin >= bin.count || seenDrains.has(sig)) {
      continue;
    }
    seenDrains.add(sig);
    nextBranches.push(
      withPaidToolCellBin({
        branch,
        toolItem,
        cId,
        binKey,
        usedInBin,
        usedPhysical,
        fromCharge: bin.charge,
        fromEnergyMicrojoules: bin.energyMicrojoules,
        condition: bin.condition,
        maxCondition: bin.maxCondition,
        maxInclusive: bin.maxInclusive,
        conditionSupport: bin.conditionSupport,
        drain,
      }),
    );
  }
  return false;
};

const satisfySkillBranchCandidateTool = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branch: SkillQualityBranch;
  readonly toolItem: string;
  readonly durationGameSeconds: number;
  readonly seenDrains: Set<string>;
  readonly nextBranches: SkillQualityBranch[];
}): boolean => {
  const { index, branch, toolItem, durationGameSeconds, seenDrains, nextBranches } = params;
  const slot = index.registry.items.get(toolItem)?.consumableSlot;
  if (!slot) {
    return false;
  }
  const drain = slot.drainPerGameHour * durationGameSeconds;
  if (drain <= 0) {
    const paidTools = new Set(branch.paidTools);
    paidTools.add(toolItem);
    nextBranches.push({ ...branch, paidTools });
    return isPoolToolSafeFromServiceRepair(index, branch.pool, toolItem);
  }
  for (const cId of slot.accepts) {
    if (expandSkillBranchCellBins({ index, branch, toolItem, cId, drain, seenDrains, nextBranches })) {
      return true;
    }
  }
  return false;
};

const tryAlreadyPaidSkillTools = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branch: SkillQualityBranch;
  readonly candidates: readonly {
    readonly item: string;
    readonly level: number;
    readonly hasConsumableSlot: boolean;
  }[];
  readonly level: number;
  readonly nextBranches: SkillQualityBranch[];
}): boolean => {
  const { index, branch, candidates, level, nextBranches } = params;
  let pushedFragilePaid = false;
  for (const entry of candidates) {
    if (
      entry.level < level ||
      !branch.paidTools.has(entry.item) ||
      usablePoolToolCopyCount(branch.pool, entry.item) < 1
    ) {
      continue;
    }
    if (isPoolToolSafeFromServiceRepair(index, branch.pool, entry.item)) {
      nextBranches.push(branch);
      return true;
    }
    if (!pushedFragilePaid) {
      pushedFragilePaid = true;
      nextBranches.push(branch);
    }
  }
  return false;
};

const expandSkillBranchToolsForQuality = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branch: SkillQualityBranch;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly nextBranches: SkillQualityBranch[];
}): boolean => {
  const { index, branch, quality, level, durationGameSeconds, nextBranches } = params;
  const candidates = index.itemsByQuality.get(quality) ?? [];
  if (tryAlreadyPaidSkillTools({ index, branch, candidates, level, nextBranches })) {
    return true;
  }
  const seenDrains = new Set<string>();
  for (const entry of candidates) {
    if (entry.level < level || !entry.hasConsumableSlot || usablePoolToolCopyCount(branch.pool, entry.item) < 1) {
      continue;
    }
    if (
      satisfySkillBranchCandidateTool({
        index,
        branch,
        toolItem: entry.item,
        durationGameSeconds,
        seenDrains,
        nextBranches,
      })
    ) {
      return true;
    }
  }
  return false;
};

const poolPaidMachinesSurvive = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly paidMachines: PoolPaidMachineWitnessMap;
}): boolean => {
  const { index, state, pool, paidMachines } = params;
  for (const paidFurnId of paidMachines.keys()) {
    if (!isPoolPaidMachineReady({ index, state, pool, paidMachines, furnId: paidFurnId })) {
      return false;
    }
  }
  return true;
};

const reservedPoolCellBinsSurvive = (pool: MutableFinitePool, usedCellBins: ReadonlyMap<string, number>): boolean => {
  for (const [binKey, need] of usedCellBins) {
    const sep = binKey.indexOf('\0');
    const cId = binKey.slice(0, sep);
    const idKey = binKey.slice(sep + 1);
    const matching = (pool.consumableCells.get(cId) ?? []).find(
      (b) => b.count > 0 && poolCellBinIdentityKey(b) === idKey,
    );
    if ((matching?.count ?? 0) < need) {
      return false;
    }
  }
  return true;
};

const reservedToolsAndCellsSurvive = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly pool: MutableFinitePool;
  readonly branch: SkillQualityBranch;
  readonly paidMachines: PoolPaidMachineWitnessMap;
}): boolean => {
  const { index, state, pool, branch, paidMachines } = params;
  if (!poolPaidMachinesSurvive({ index, state, pool, paidMachines })) {
    return false;
  }
  for (const toolItem of branch.paidTools) {
    if (usablePoolToolCopyCount(pool, toolItem) < 1) {
      return false;
    }
  }
  for (const [cId, need] of branch.usedCellsByItem) {
    if ((pool.stock.get(cId) ?? 0) < need) {
      return false;
    }
  }
  if (!reservedPoolCellBinsSurvive(pool, branch.usedCellBins)) {
    return false;
  }
  for (const [quality, level] of branch.freeQualities) {
    if (!isQualityCoveredFreeInBranch({ index, state, pool, paidMachines, quality, level })) {
      return false;
    }
  }
  return true;
};

const applyQualityMachineOutcomeToBranches = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly branch: SkillQualityBranch;
  readonly furnId: string;
  readonly outcome: MachineRunOutcome;
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): SkillQualityBranch[] => {
  const { index, state, branch, furnId, outcome, onPowerBindingTruncated } = params;
  const hasService = outcome.repairedServiceNodes.length > 0;
  const paidMachines = new Map(branch.paidMachines);
  paidMachines.set(furnId, outcome.witness);
  const serviceBranches: PoolServiceRepairBranch[] = hasService
    ? applyWitnessServiceRepairToPoolBranches(
        index.registry,
        branch.pool,
        outcome.repairedServiceNodes,
        onPowerBindingTruncated,
      )
    : [{ pool: outcome.powerRes === undefined ? branch.pool : cloneFinitePool(branch.pool), spentCellBins: [] }];
  const out: SkillQualityBranch[] = [];
  for (const sr of serviceBranches) {
    if (hasService && !reservedToolsAndCellsSurvive({ index, state, pool: sr.pool, branch, paidMachines })) {
      continue;
    }
    if (outcome.powerRes !== undefined) {
      applyPowerRunResultToPool(index, sr.pool, outcome.powerRes, outcome.prevTransferableLiquids);
    }
    const repairedServiceNodes = hasService
      ? [...branch.repairedServiceNodes, ...outcome.repairedServiceNodes]
      : branch.repairedServiceNodes;
    const spentServiceCellBins =
      sr.spentCellBins.length > 0 ? [...branch.spentServiceCellBins, ...sr.spentCellBins] : branch.spentServiceCellBins;
    out.push({
      ...branch,
      pool: sr.pool,
      powerRes: outcome.powerRes ?? branch.powerRes,
      repairedServiceNodes,
      spentServiceCellBins,
      paidMachines,
    });
  }
  return out;
};

const appendQualityMachineOutcomesForFurniture = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly branch: SkillQualityBranch;
  readonly furnId: string;
  readonly segments: readonly PowerPhaseSegment[];
  readonly skills: ReadonlyMap<string, number>;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly nextBranches: SkillQualityBranch[];
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): void => {
  const {
    index,
    state,
    branch,
    furnId,
    segments,
    skills,
    quality,
    level,
    durationGameSeconds,
    nextBranches,
    onPowerBindingTruncated,
  } = params;
  if (branch.paidMachines.has(furnId) || poolFurnitureCount(branch.pool, furnId) < 1) {
    return;
  }
  const def = index.registry.furniture.get(furnId);
  if (!(def?.workstation && isMachine(def) && (def.workstation.qualities[quality] ?? 0) >= level)) {
    return;
  }
  const outcomes = simulateMachineOptionsForStation({
    index,
    state,
    postSpendPool: branch.pool,
    segments,
    sOpt: { furnId, bonus: def.workstation.workFactorBonus, powered: true },
    durationGameSeconds,
    skills,
    onPowerBindingTruncated,
  });
  for (const outcome of outcomes) {
    nextBranches.push(
      ...applyQualityMachineOutcomeToBranches({
        index,
        state,
        branch,
        furnId,
        outcome,
        onPowerBindingTruncated,
      }),
    );
  }
};

const expandSkillBranchMachinesForQuality = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly branch: SkillQualityBranch;
  readonly segments: readonly PowerPhaseSegment[];
  readonly skills: ReadonlyMap<string, number>;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly nextBranches: SkillQualityBranch[];
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): void => {
  for (const furnIds of params.index.furnitureByWorkstation.values()) {
    for (const furnId of furnIds) {
      appendQualityMachineOutcomesForFurniture({ ...params, furnId });
    }
  }
};

const expandSkillQualityForBranch = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly branch: SkillQualityBranch;
  readonly segments: readonly PowerPhaseSegment[];
  readonly skills: ReadonlyMap<string, number>;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly nextBranches: SkillQualityBranch[];
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): void => {
  const {
    index,
    state,
    branch,
    segments,
    skills,
    quality,
    level,
    durationGameSeconds,
    nextBranches,
    onPowerBindingTruncated,
  } = params;
  if (
    isQualityUnconditionallySafeFreeInBranch({
      index,
      state,
      pool: branch.pool,
      paidMachines: branch.paidMachines,
      quality,
      level,
    })
  ) {
    nextBranches.push(branch);
    return;
  }
  if (
    isQualityCoveredFreeInBranch({
      index,
      state,
      pool: branch.pool,
      paidMachines: branch.paidMachines,
      quality,
      level,
    })
  ) {
    nextBranches.push({ ...branch, freeQualities: [...branch.freeQualities, [quality, level]] });
  }
  if (expandSkillBranchToolsForQuality({ index, branch, quality, level, durationGameSeconds, nextBranches })) {
    return;
  }
  expandSkillBranchMachinesForQuality({
    index,
    state,
    branch,
    segments,
    skills,
    quality,
    level,
    durationGameSeconds,
    nextBranches,
    onPowerBindingTruncated,
  });
};

const seedInitialSkillQualityBranches = (params: {
  readonly index: StaticReachabilityIndex;
  readonly postSpendPool: MutableFinitePool;
  readonly sOpt: { readonly furnId: string | undefined };
  readonly mRun: MachineRunOutcome;
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): SkillQualityBranch[] => {
  const { index, postSpendPool, sOpt, mRun, onPowerBindingTruncated } = params;
  const hasService = mRun.repairedServiceNodes.length > 0;
  const serviceBranches: PoolServiceRepairBranch[] = hasService
    ? applyWitnessServiceRepairToPoolBranches(
        index.registry,
        postSpendPool,
        mRun.repairedServiceNodes,
        onPowerBindingTruncated,
      )
    : [{ pool: mRun.powerRes === undefined ? postSpendPool : cloneFinitePool(postSpendPool), spentCellBins: [] }];
  const initialPaidMachines = new Map<string, PowerGridWitness | undefined>();
  if (sOpt.furnId !== undefined) {
    initialPaidMachines.set(sOpt.furnId, mRun.witness);
  }
  return serviceBranches.map((sr) => {
    if (mRun.powerRes !== undefined) {
      applyPowerRunResultToPool(index, sr.pool, mRun.powerRes, mRun.prevTransferableLiquids);
    }
    return {
      pool: sr.pool,
      powerRes: mRun.powerRes,
      repairedServiceNodes: mRun.repairedServiceNodes,
      spentServiceCellBins: sr.spentCellBins,
      paidTools: new Set(),
      paidMachines: initialPaidMachines,
      freeQualities: [],
      usedCellBins: new Map(),
      usedCellsByItem: new Map(),
      cellDrains: [],
    };
  });
};

const MAX_SKILL_QUALITY_BRANCHES = 32;

const skillQualityBranchSignature = (branch: SkillQualityBranch, basePool: MutableFinitePool): string => {
  const planKey = skillOperatingPlanKey(
    branch.powerRes,
    branch.repairedServiceNodes,
    branch.spentServiceCellBins,
    branch.cellDrains,
  );
  const toolsTag = [...branch.paidTools].sort(compareCodeUnits).join(',');
  const machinesTag = [...branch.paidMachines.keys()].sort(compareCodeUnits).join(',');
  const freeTag = branch.freeQualities
    .map(([q, lvl]) => `${q}=${lvl}`)
    .sort(compareCodeUnits)
    .join(',');
  const binsTag = [...branch.usedCellBins.entries()]
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
  const usedItemsTag = [...branch.usedCellsByItem.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
  const poolTag =
    branch.pool === basePool
      ? ''
      : poolItemsBinStateSignature(
          branch.pool,
          [...new Set([...branch.pool.damagedItems.keys(), ...branch.pool.consumableCells.keys()])].sort(
            compareCodeUnits,
          ),
        );
  return `${planKey}|${toolsTag}|${machinesTag}|${freeTag}|${binsTag}|${usedItemsTag}|${poolTag}`;
};

const expandSkillQualityLayerBounded = (params: {
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly basePool: MutableFinitePool;
  readonly branches: readonly SkillQualityBranch[];
  readonly segments: readonly PowerPhaseSegment[];
  readonly skills: ReadonlyMap<string, number>;
  readonly quality: string;
  readonly level: number;
  readonly durationGameSeconds: number;
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): SkillQualityBranch[] => {
  const {
    index,
    state,
    basePool,
    branches,
    segments,
    skills,
    quality,
    level,
    durationGameSeconds,
    onPowerBindingTruncated,
  } = params;
  const nextBranches: SkillQualityBranch[] = [];
  const seen = new Set<string>();
  for (const branch of branches) {
    const stepNext: SkillQualityBranch[] = [];
    expandSkillQualityForBranch({
      index,
      state,
      branch,
      segments,
      skills,
      quality,
      level,
      durationGameSeconds,
      nextBranches: stepNext,
      onPowerBindingTruncated,
    });
    for (const cand of stepNext) {
      const sig = skillQualityBranchSignature(cand, basePool);
      if (seen.has(sig)) {
        continue;
      }
      if (nextBranches.length >= MAX_SKILL_QUALITY_BRANCHES) {
        onPowerBindingTruncated?.();
        return nextBranches;
      }
      seen.add(sig);
      nextBranches.push(cand);
    }
  }
  return nextBranches;
};

const appendOperatingPlansForMachineRun = (params: {
  readonly index: StaticReachabilityIndex;
  readonly recipe: RecipeDef;
  readonly postSpendPool: MutableFinitePool;
  readonly state: SkillClosureView;
  readonly segments: readonly PowerPhaseSegment[];
  readonly skills: ReadonlyMap<string, number>;
  readonly sOpt: { readonly furnId: string | undefined; readonly bonus: number; readonly powered: boolean };
  readonly durationGameSeconds: number;
  readonly mRun: MachineRunOutcome;
  readonly plans: OperatingCostPlan[];
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): void => {
  const {
    index,
    recipe,
    postSpendPool,
    state,
    segments,
    skills,
    sOpt,
    durationGameSeconds,
    mRun,
    plans,
    onPowerBindingTruncated,
  } = params;
  let branches = seedInitialSkillQualityBranches({
    index,
    postSpendPool,
    sOpt,
    mRun,
    onPowerBindingTruncated,
  });
  if (branches.length === 0) {
    return;
  }
  for (const [quality, level] of Object.entries(recipe.qualities)) {
    const nextBranches = expandSkillQualityLayerBounded({
      index,
      state,
      basePool: postSpendPool,
      branches,
      segments,
      skills,
      quality,
      level,
      durationGameSeconds,
      onPowerBindingTruncated,
    });
    if (nextBranches.length === 0) {
      return;
    }
    branches = nextBranches;
  }
  const seen = new Set<string>();
  for (const branch of branches) {
    const key = skillOperatingPlanKey(
      branch.powerRes,
      branch.repairedServiceNodes,
      branch.spentServiceCellBins,
      branch.cellDrains,
    );
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    plans.push({
      postServicePool: branch.pool,
      machineWitnessResult: branch.powerRes,
      repairedServiceNodes: branch.repairedServiceNodes.length > 0 ? branch.repairedServiceNodes : undefined,
      cellDrains: branch.cellDrains,
      durationGameSeconds,
    });
  }
};

const appendOperatingPlansForStation = (params: {
  readonly index: StaticReachabilityIndex;
  readonly recipe: RecipeDef;
  readonly postSpendPool: MutableFinitePool;
  readonly state: SkillClosureView;
  readonly segments: readonly PowerPhaseSegment[];
  readonly skills: ReadonlyMap<string, number>;
  readonly sOpt: { readonly furnId: string | undefined; readonly bonus: number; readonly powered: boolean };
  readonly plans: OperatingCostPlan[];
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): void => {
  const { index, recipe, postSpendPool, state, segments, skills, sOpt, plans, onPowerBindingTruncated } = params;
  const durationGameSeconds = recipeWorkDurationSeconds(index.registry, recipe, skills, sOpt.bonus);
  const machineRuns = simulateMachineOptionsForStation({
    index,
    state,
    postSpendPool,
    segments,
    sOpt,
    durationGameSeconds,
    skills,
    onPowerBindingTruncated,
  });
  for (const mRun of machineRuns) {
    appendOperatingPlansForMachineRun({
      index,
      recipe,
      postSpendPool,
      state,
      segments,
      skills,
      sOpt,
      durationGameSeconds,
      mRun,
      plans,
      onPowerBindingTruncated,
    });
  }
};

/**
 * Checks surviving workstations, surviving tools (deduplicated by tool identity as in `crafting.ts#craftFuel`),
 * shared finite power witnesses, and individual physical consumable cell bins against `postSpendPool`
 * (AFTER spending component inputs so consumed tools/cells cannot self-serve).
 */
const resolveOperatingCostPlans = (params: {
  readonly index: StaticReachabilityIndex;
  readonly recipe: RecipeDef;
  readonly postSpendPool: MutableFinitePool;
  readonly state: SkillClosureView;
  readonly segments: readonly PowerPhaseSegment[];
  readonly skills: ReadonlyMap<string, number>;
  readonly onPowerBindingTruncated?: (() => void) | undefined;
}): OperatingCostPlan[] => {
  const { index, recipe, postSpendPool, state, segments, skills, onPowerBindingTruncated } = params;
  if (!heatAvailable(0)) {
    return [];
  }
  const stationOpts = resolveStationOptions(index, recipe, postSpendPool);
  const plans: OperatingCostPlan[] = [];
  for (const sOpt of stationOpts) {
    appendOperatingPlansForStation({
      index,
      recipe,
      postSpendPool,
      state,
      segments,
      skills,
      sOpt,
      plans,
      onPowerBindingTruncated,
    });
  }
  return plans;
};

const repairTargetPresentInPool = (pool: MutableFinitePool, recipe: RecipeDef): boolean => {
  const { repair } = recipe;
  if (!repair) {
    return false;
  }
  if (repair.entity !== undefined) {
    return poolFurnitureCount(pool, repair.entity) >= 1;
  }
  if (repair.block !== undefined) {
    return (pool.stock.get(`${BLOCK_PREFIX}${repair.block}`) ?? 0) >= 1;
  }
  return 'item' in recipe.result && (pool.stock.get(recipe.result.item) ?? 0) >= 1;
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
  if (nextDamage > EPSILON) {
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

const consumeDamagedBlockSlot = (slots: DamagedBlockSlot[] | undefined, ceiling: number, gain: number): boolean => {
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
  if (nextDamage > EPSILON) {
    addDamagedBlockSlot({
      map: new Map([['_', slots]]),
      blockId: '_',
      count: 1,
      damage: nextDamage,
      durability: slot.durability,
    });
  }
  return true;
};

const updateRepairedPoolCellBin = (params: {
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly cellKey: string;
  readonly nextLow: number;
  readonly nextHigh: number;
  readonly nextInc: boolean;
  readonly nextSupport?: ConditionSupport | undefined;
}): void => {
  const { pool, itemId, cellKey, nextLow, nextHigh, nextInc, nextSupport } = params;
  const list = pool.consumableCells.get(itemId);
  const match = list?.find((b) => b.count > 0 && poolCellBinIdentityKey(b) === cellKey);
  if (!(list && match)) {
    return;
  }
  const { charge, energyMicrojoules } = match;
  if (match.count !== Number.POSITIVE_INFINITY) {
    match.count -= 1;
    if (match.count <= 0) {
      const kept = list.filter((b) => b.count > 0);
      if (kept.length === 0) {
        pool.consumableCells.delete(itemId);
      } else {
        pool.consumableCells.set(itemId, kept);
      }
    }
  }
  addConsumableCellBin({
    map: pool.consumableCells,
    itemId,
    count: 1,
    charge,
    energyMicrojoules,
    ...(nextLow < 1 || !nextInc
      ? { condition: nextLow, maxCondition: nextHigh, maxInclusive: nextInc, conditionSupport: nextSupport }
      : {}),
    keepZero: true,
  });
};

const findMatchingPoolCellKeyForSlot = (
  pool: MutableFinitePool,
  itemId: string,
  slot: DamagedItemSlot,
  prevInc: boolean,
): string | undefined => {
  const matching = (pool.consumableCells.get(itemId) ?? []).find(
    (b) =>
      b.count > 0 &&
      poolCellBinCondMatches({
        bin: b,
        condition: slot.condition,
        maxCondition: slot.maxCondition,
        maxInclusive: prevInc,
        conditionSupport: slot.conditionSupport,
      }),
  );
  return matching ? poolCellBinIdentityKey(matching) : undefined;
};

const clearBrokenFlagOnMatchingPoolDonor = (
  donors: EmbeddedDonorPoolEntry[],
  bfv: BrokenFilledVesselPoolEntry,
  canPour: boolean,
): void => {
  for (const d of donors) {
    const vf = d.vesselFill;
    if (
      d.item === bfv.item &&
      d.remainingCount > 0 &&
      vf?.broken &&
      vf.liquid === bfv.liquid &&
      Math.abs(vf.volumeMicrolitres - bfv.volumeMicrolitres) <= EPSILON
    ) {
      if (d.remainingCount !== Number.POSITIVE_INFINITY) {
        d.remainingCount -= 1;
      }
      donors.push({
        item: d.item,
        remainingCount: 1,
        liquids: d.liquids,
        burnShare: d.burnShare,
        vesselFill: { liquid: vf.liquid, volumeMicrolitres: vf.volumeMicrolitres, pourable: canPour },
      });
      return;
    }
  }
};

const unlockRepairedBrokenPoolVessel = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  itemId: string,
  targetBrokenVesselIdx: number | undefined,
): void => {
  if (targetBrokenVesselIdx === -1) {
    return;
  }
  const bfvIdx =
    targetBrokenVesselIdx ?? pool.brokenFilledVessels.findIndex((b) => b.item === itemId && b.remainingCount > 0);
  const bfv = bfvIdx >= 0 ? pool.brokenFilledVessels[bfvIdx] : undefined;
  if (!(bfv && bfv.item === itemId && bfv.remainingCount > 0)) {
    return;
  }
  if (bfv.remainingCount !== Number.POSITIVE_INFINITY) {
    bfv.remainingCount = Math.max(0, bfv.remainingCount - 1);
  }
  const canPour = index.registry.items.get(itemId)?.vessel?.pour !== undefined;
  if (canPour) {
    addPoolPourableLiquid(pool, bfv.liquid, bfv.volumeMicrolitres);
  } else {
    addPoolSealedFilledVessel(pool, {
      item: bfv.item,
      liquid: bfv.liquid,
      volumeMicrolitres: bfv.volumeMicrolitres,
      remainingCount: 1,
    });
  }
  clearBrokenFlagOnMatchingPoolDonor(pool.embeddedDonors, bfv, canPour);
  pool.repairedBrokenFilled.add(`${bfv.item}\0${bfv.liquid}`);
};

const repairSingleDamagedItemSlot = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly slot: DamagedItemSlot;
  readonly ceiling: number;
  readonly gain: number;
  readonly targetCellKey?: string | undefined;
  readonly targetBrokenVesselIdx?: number | undefined;
}): boolean => {
  const { index, pool, itemId, slot, ceiling, gain, targetCellKey, targetBrokenVesselIdx } = params;
  const prevInc = slotMaxInclusive(slot);
  const list = pool.damagedItems.get(itemId);
  const match = list?.find(
    (s) =>
      s.count > 0 &&
      damagedSlotMatches({
        slot: s,
        condition: slot.condition,
        maxCondition: slot.maxCondition,
        maxInclusive: prevInc,
        conditionSupport: slot.conditionSupport,
        minRepairCondition: slot.minRepairCondition,
      }),
  );
  if (!(list && match)) {
    return false;
  }
  if (match.count !== Number.POSITIVE_INFINITY) {
    match.count -= 1;
    const kept = list.filter((s) => s.count > 0);
    if (kept.length === 0) {
      pool.damagedItems.delete(itemId);
    } else {
      pool.damagedItems.set(itemId, kept);
    }
  }
  const { nextLow, nextHigh, nextInc, nextSupport } = repairedPoolConditionBounds({
    low: slot.condition,
    high: slotUpperCondition(slot),
    maxInc: prevInc,
    support: slot.conditionSupport,
    ceiling,
    gain,
  });
  const nextMinRepair =
    slot.minRepairCondition === undefined ? undefined : Math.min(ceiling, slot.minRepairCondition + gain);
  // Preserve residual condition when `ceiling < 1` so subsequent wear starts from `ceiling`, not pristine `1`.
  if (nextLow < 1 || !nextInc) {
    addDamagedItemSlot(pool.damagedItems, itemId, {
      count: 1,
      condition: nextLow,
      maxCondition: nextHigh,
      maxInclusive: nextInc,
      conditionSupport: nextSupport,
      minRepairCondition: nextMinRepair,
    });
  } else {
    addPoolPristineIfTracked(pool, itemId, 1);
  }
  const cellKey = targetCellKey ?? findMatchingPoolCellKeyForSlot(pool, itemId, slot, prevInc);
  if (cellKey !== undefined) {
    updateRepairedPoolCellBin({ pool, itemId, cellKey, nextLow, nextHigh, nextInc, nextSupport });
  }
  if (slot.condition <= 0 && nextHigh > 0) {
    unlockRepairedBrokenPoolVessel(index, pool, itemId, targetBrokenVesselIdx);
  }
  return true;
};

const consumeDamagedItemSlot = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly ceiling: number;
  readonly gain: number;
}): boolean => {
  const { index, pool, itemId, ceiling, gain } = params;
  const slots = pool.damagedItems.get(itemId);
  if (!slots || slots.length === 0) {
    return false;
  }
  const slot = slots.find((s) => s.count > 0 && (s.minRepairCondition ?? s.condition) < ceiling);
  if (!slot) {
    return false;
  }
  return repairSingleDamagedItemSlot({ index, pool, itemId, slot, ceiling, gain });
};

const consumeOneFiniteRepairTarget = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  recipe: RecipeDef,
  skills: ReadonlyMap<string, number>,
): boolean => {
  const { repair } = recipe;
  if (!(repair && repairTargetPresentInPool(pool, recipe))) {
    return false;
  }
  const ceiling = safeRepairCeiling(index, recipe);
  const repairSkillLevel = claimed(index.registry.skills, repair.skill)
    ? (skills.get(repair.skill) ?? SKILL_LEVEL_MIN)
    : SKILL_LEVEL_MIN;
  const gain = repair.amount + repair.perSkill * skillEffectLevel(repairSkillLevel);
  if (gain <= 0) {
    return false;
  }
  if (repair.entity !== undefined) {
    return consumeDamagedFurnitureSlot(pool.damagedFurniture.get(repair.entity), ceiling, gain);
  }
  if (repair.block !== undefined) {
    return consumeDamagedBlockSlot(pool.damagedBlocks.get(repair.block), ceiling, gain);
  }
  if (!('item' in recipe.result)) {
    return false;
  }
  return consumeDamagedItemSlot({ index, pool, itemId: recipe.result.item, ceiling, gain });
};

// ---- Priority Queue & Search State Representation ----

interface ProgSnapshot {
  readonly levels: Map<string, number>;
  readonly practice: Map<string, number>;
  readonly charState?: Readonly<CharacterState> | undefined;
}

interface SearchNode {
  readonly prog: ProgSnapshot;
  readonly pool: MutableFinitePool;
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
  basePool: MutableFinitePool,
  cone: RelevanceCone,
  index: StaticReachabilityIndex,
  replenishingItems: ReadonlySet<string>,
): Map<string, number> => {
  const stock = projectPositiveEntries(basePool.stock, cone.items);
  const copyStock = (k: string) => {
    const v = basePool.stock.get(k);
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
    copyStock(`${PROD_FURN_PREFIX}${fId}`);
    const bp = index.partBlueprintByFurniture.get(fId);
    for (const slot of bp?.slots ?? []) {
      copyStock(`${SLOT_PREFIX}${fId}:${slot.id}`);
    }
    if ((bp?.failure?.among.length ?? 0) >= 2) {
      copyStock(`${HOUSING_FAIL_PREFIX}${fId}`);
      copyStock(`${HOUSING_INTACT_PREFIX}${fId}`);
    }
  }
  for (const bId of cone.blocks) {
    copyStock(`${BLOCK_PREFIX}${bId}`);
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
  for (const aId of cone.actorDamageIds) {
    copyStock(`${ACTOR_DMG_PREFIX}${aId}`);
  }
  return stock;
};

const seedWitnessNodesPowerMaps = (params: {
  readonly witness: PowerGridWitness;
  readonly cone: RelevanceCone;
  readonly powerGenFuel: Map<string, number>;
  readonly powerBatWh: Map<string, number>;
}): void => {
  const { witness, cone, powerGenFuel, powerBatWh } = params;
  const allNodes = [...witness.nodes, ...witness.helperPools.flatMap((p) => p.candidateMembers.flat())];
  for (const node of allNodes) {
    if (node.device.kind === 'generator' && cone.powerGenIds.has(node.id)) {
      powerGenFuel.set(node.id, node.fuelLitres);
    } else if (node.device.kind === 'battery' && cone.powerBatIds.has(node.id)) {
      powerBatWh.set(node.id, node.device.capacityWh * Math.max(0, Math.min(1, node.storedShare)));
    }
  }
};

const seedConeWitnessPowerMaps = (
  state: SkillClosureView,
  cone: RelevanceCone,
): { readonly powerGenFuel: Map<string, number>; readonly powerBatWh: Map<string, number> } => {
  const powerGenFuel = new Map<string, number>();
  const powerBatWh = new Map<string, number>();
  for (const mId of cone.machines) {
    if (hasUnconditionalInfiniteWitness(state, mId)) {
      continue;
    }
    for (const witness of witnessesForFurniture(state, mId)) {
      seedWitnessNodesPowerMaps({ witness, cone, powerGenFuel, powerBatWh });
    }
  }
  return { powerGenFuel, powerBatWh };
};

const applyConePowerOverrides = (
  target: Map<string, number>,
  source: ReadonlyMap<string, number>,
  allowed: ReadonlySet<string>,
): void => {
  for (const [k, v] of source) {
    if (allowed.has(k)) {
      target.set(k, v <= EPSILON ? 0 : v);
    }
  }
};

const projectConeEmbeddedDonors = (
  donors: readonly EmbeddedDonorPoolEntry[],
  cone: RelevanceCone,
): EmbeddedDonorPoolEntry[] => {
  const projected: EmbeddedDonorPoolEntry[] = [];
  for (const donor of donors) {
    if (
      donor.remainingCount > 0 &&
      (cone.items.has(donor.item) || donor.liquids.some((l) => cone.liquids.has(l.liquid)))
    ) {
      projected.push({
        ...donor,
        liquids: donor.liquids,
        ...(donor.vesselFill ? { vesselFill: { ...donor.vesselFill } } : {}),
      });
    }
  }
  return projected;
};

const projectConeBrokenFilledVessels = (
  vessels: readonly BrokenFilledVesselPoolEntry[],
  cone: RelevanceCone,
): BrokenFilledVesselPoolEntry[] => {
  const projected: BrokenFilledVesselPoolEntry[] = [];
  for (const bfv of vessels) {
    if (
      bfv.remainingCount > 0 &&
      bfv.volumeMicrolitres > 0 &&
      (cone.liquids.has(bfv.liquid) || cone.items.has(bfv.item))
    ) {
      projected.push({ ...bfv });
    }
  }
  return projected;
};

const projectConeSealedFilledVessels = (
  vessels: readonly BrokenFilledVesselPoolEntry[],
  cone: RelevanceCone,
  index: StaticReachabilityIndex,
  replenishingCraftedSealedFilledVessels: ReadonlySet<string> | undefined,
): BrokenFilledVesselPoolEntry[] => {
  const projected: BrokenFilledVesselPoolEntry[] = [];
  for (const sfv of vessels) {
    if (
      sfv.remainingCount > 0 &&
      sfv.volumeMicrolitres > EPSILON &&
      (cone.liquids.has(sfv.liquid) || cone.items.has(sfv.item))
    ) {
      projected.push({ ...sfv });
    }
  }
  for (const itemId of replenishingCraftedSealedFilledVessels ?? []) {
    const vessel = index.registry.items.get(itemId)?.vessel;
    const init = vessel?.initialContents;
    if (
      vessel &&
      vessel.pour === undefined &&
      init?.kind === 'filled' &&
      init.volumeMicrolitres > EPSILON &&
      (cone.items.has(itemId) || cone.liquids.has(init.liquid))
    ) {
      const existing = projected.find(
        (b) =>
          b.item === itemId &&
          b.liquid === init.liquid &&
          Math.abs(b.volumeMicrolitres - init.volumeMicrolitres) <= EPSILON,
      );
      if (existing) {
        existing.remainingCount = Number.POSITIVE_INFINITY;
      } else {
        projected.push({
          item: itemId,
          liquid: init.liquid,
          volumeMicrolitres: init.volumeMicrolitres,
          remainingCount: Number.POSITIVE_INFINITY,
        });
      }
    }
  }
  return projected;
};

const projectConePristineItems = (
  damagedItems: ReadonlyMap<string, readonly DamagedItemSlot[]>,
  replenishingPristineItems: ReadonlySet<string>,
  sourcePristine: ReadonlyMap<string, number>,
): Map<string, number> => {
  const pristineItems = new Map<string, number>();
  for (const [id, slots] of damagedItems) {
    if (!hasInfiniteDamagedSlot(slots)) {
      continue;
    }
    const cnt = replenishingPristineItems.has(id) ? Number.POSITIVE_INFINITY : (sourcePristine.get(id) ?? 0);
    if (cnt > 0) {
      pristineItems.set(id, cnt);
    }
  }
  return pristineItems;
};

const projectConeConsumableCells = (
  index: StaticReachabilityIndex,
  basePool: MutableFinitePool,
  cone: RelevanceCone,
  replenishingFactoryFullCells: ReadonlySet<string>,
): Map<string, ConsumableCellBin[]> => {
  const consumableCells = projectDamagedMap(basePool.consumableCells, cone.consumables);
  for (const id of replenishingFactoryFullCells) {
    const def = index.registry.items.get(id);
    if (def?.consumable && cone.consumables.has(id)) {
      const capEnergy = batteryCapacityMicrojoules(index.registry, id);
      const keepZero = Boolean(def.consumable.rechargeable) || index.furnitureAcceptingPart.has(id);
      addConsumableCellBin({
        map: consumableCells,
        itemId: id,
        count: Number.POSITIVE_INFINITY,
        charge: def.consumable.capacity,
        ...(capEnergy === undefined ? {} : { energyMicrojoules: capEnergy }),
        keepZero,
      });
    }
  }
  return consumableCells;
};

const projectConeTrackedExtraEmptyVessels = (params: {
  readonly registry: Registry;
  readonly world: WorldSources | undefined;
  readonly replenishing: ReplenishingPool;
  readonly coneItems: ReadonlySet<string>;
}): Set<string> => {
  const { registry, world, replenishing, coneItems } = params;
  const tracked = new Set<string>();
  for (const itemId of coneItems) {
    if (tracksPoolExtraEmptyVesselCopies(registry, world, replenishing, itemId)) {
      tracked.add(itemId);
    }
  }
  return tracked;
};

const projectConeDropDamagedOnSpend = (cone: RelevanceCone): Set<string> => {
  const out = new Set<string>();
  for (const itemId of cone.serviceConditionItems) {
    if (!cone.repairPracticeDamagedItems.has(itemId)) {
      out.add(itemId);
    }
  }
  return out;
};

const projectFixedKeyedDoorCapsForCone = (
  src: ReadonlyMap<string, number>,
  cone: RelevanceCone,
): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [k, cnt] of src) {
    if (cnt > 0 && isDoorKeyRelevantToCone(k, cone)) {
      out.set(k, cnt);
    }
  }
  return out;
};

const tankKeyInCone = (world: WorldSources | undefined, cone: RelevanceCone, tankKey: string): boolean => {
  if (cone.vehicleKeys.has(`${VEHICLE_PREFIX}${tankKey}`)) {
    return true;
  }
  if (!world) {
    return false;
  }
  const sep = tankKey.indexOf(':');
  if (sep > 0) {
    const veh = world.vehicles[Number(tankKey.slice(0, sep))];
    if (veh && cone.vehicleSpecs.has(veh.specKey)) {
      return true;
    }
  }
  return false;
};

const vehicleTankOverflowEntryInCone = (
  world: WorldSources | undefined,
  cone: RelevanceCone,
  e: { readonly tankKey: string; readonly liquid: string },
): boolean => cone.liquids.has(e.liquid) || tankKeyInCone(world, cone, e.tankKey);

const rebuildPoolVehicleTankLiquidsFromOverflow = (pool: MutableFinitePool): Set<string> => {
  const touched = new Set<string>(pool.vehicleTankLiquids.keys());
  pool.vehicleTankLiquids.clear();
  for (const e of pool.vehicleTankOverflow) {
    if (e.remainingCount > 0 && e.volumeMicrolitres > EPSILON) {
      const vol = scalePoolLiquid(e.volumeMicrolitres, e.remainingCount);
      pool.vehicleTankLiquids.set(e.liquid, addBoundedLiquid(pool.vehicleTankLiquids.get(e.liquid) ?? 0, vol));
      touched.add(e.liquid);
    }
  }
  return touched;
};

const openedVehicleTankHasState = (v: OpenedVehicleTankState): boolean =>
  v.opened > 0 ||
  v.peeledOpened > 0 ||
  Boolean(v.ownerPeeledAfterOpen && Object.values(v.ownerPeeledAfterOpen).some((cnt) => cnt > 0));

const projectConeVehicleTankState = (
  basePool: MutableFinitePool,
  cone: RelevanceCone,
): {
  readonly vehicleTankOverflow: VehicleTankOverflowPoolEntry[];
  readonly vehicleTankLiquids: Map<string, number>;
  readonly openedVehicleTanks: Map<string, OpenedVehicleTankState>;
} => {
  const vehicleTankOverflow = basePool.vehicleTankOverflow
    .filter(
      (e) =>
        e.remainingCount > 0 &&
        e.volumeMicrolitres > EPSILON &&
        vehicleTankOverflowEntryInCone(basePool.world, cone, e),
    )
    .map((e) => ({ ...e }));
  const vehicleTankLiquids = new Map<string, number>();
  for (const e of vehicleTankOverflow) {
    const vol = scalePoolLiquid(e.volumeMicrolitres, e.remainingCount);
    vehicleTankLiquids.set(e.liquid, addBoundedLiquid(vehicleTankLiquids.get(e.liquid) ?? 0, vol));
  }
  const openedVehicleTanks = new Map<string, OpenedVehicleTankState>();
  for (const [k, v] of basePool.openedVehicleTanks) {
    if (openedVehicleTankHasState(v) && tankKeyInCone(basePool.world, cone, k)) {
      openedVehicleTanks.set(k, cloneOpenedVehicleTankState(v));
    }
  }
  return { vehicleTankOverflow, vehicleTankLiquids, openedVehicleTanks };
};

const projectPoolForCone = (params: {
  readonly basePool: MutableFinitePool;
  readonly cone: RelevanceCone;
  readonly index: StaticReachabilityIndex;
  readonly state: SkillClosureView;
  readonly replenishing: ReplenishingPool;
}): MutableFinitePool => {
  const { basePool, cone, index, state, replenishing } = params;
  const stock = projectConeStockMap(basePool, cone, index, replenishing.items);
  const replPourable = replenishing.pourableLiquids ?? replenishing.liquids;
  const pourableLiquids = projectPositiveEntries(basePool.pourableLiquids, cone.liquids);
  const infinitePourableLiquids = new Set<string>();
  for (const liq of cone.liquids) {
    if (basePool.infinitePourableLiquids.has(liq) || replPourable.has(liq)) {
      infinitePourableLiquids.add(liq);
    }
  }
  const sealedFilledVessels = projectConeSealedFilledVessels(
    basePool.sealedFilledVessels,
    cone,
    index,
    replenishing.craftedSealedFilledVessels,
  );
  const freedSealedEmpty = projectPositiveEntries(basePool.freedSealedEmpty, cone.items);
  const trackedExtraEmptyVessels = projectConeTrackedExtraEmptyVessels({
    registry: index.registry,
    world: basePool.world,
    replenishing,
    coneItems: cone.items,
  });
  const extraEmptyVessels = projectPositiveEntries(basePool.extraEmptyVessels, trackedExtraEmptyVessels);
  const extraServiceableEmptyVessels = projectPositiveEntries(
    basePool.extraServiceableEmptyVessels,
    trackedExtraEmptyVessels,
  );
  const lockedDoorFurniture = projectPositiveEntries(basePool.lockedDoorFurniture, cone.lockedDoorFurniture);
  const lockedKeyedDoors = projectPositiveEntries(basePool.lockedKeyedDoors, cone.lockedKeyedDoors);
  const unlockedKeyedDoors = projectPositiveEntries(basePool.unlockedKeyedDoors, cone.unlockedKeyedDoors);
  const fixedKeyedDoorCaps = projectFixedKeyedDoorCapsForCone(basePool.fixedKeyedDoorCaps, cone);
  const { vehicleTankOverflow, vehicleTankLiquids, openedVehicleTanks } = projectConeVehicleTankState(basePool, cone);
  const liquids = new Map<string, number>();
  const consumableCells = projectConeConsumableCells(index, basePool, cone, replenishing.factoryFullCells);
  const { powerGenFuel, powerBatWh } = seedConeWitnessPowerMaps(state, cone);
  applyConePowerOverrides(powerGenFuel, basePool.powerGenFuel, cone.powerGenIds);
  applyConePowerOverrides(powerBatWh, basePool.powerBatWh, cone.powerBatIds);
  const damagedItems = projectDamagedMap(basePool.damagedItems, cone.damagedItems);
  const pristineItems = projectConePristineItems(damagedItems, replenishing.pristineItems, basePool.pristineItems);
  const damagedFurniture = projectDamagedMap(basePool.damagedFurniture, cone.damagedFurniture);
  const damagedBlocks = projectDamagedMap(basePool.damagedBlocks, cone.damagedBlocks);
  const embeddedDonors = projectConeEmbeddedDonors(basePool.embeddedDonors, cone);
  const brokenFilledVessels = projectConeBrokenFilledVessels(basePool.brokenFilledVessels, cone);
  const dropDamagedOnSpend = projectConeDropDamagedOnSpend(cone);
  const serviceConditionItems = cone.serviceConditionItems.size > 0 ? cone.serviceConditionItems : undefined;
  const projected: MutableFinitePool = {
    stock,
    liquids,
    pourableLiquids,
    infinitePourableLiquids,
    vehicleTankLiquids,
    vehicleTankOverflow,
    openedVehicleTanks,
    sealedFilledVessels,
    freedSealedEmpty,
    extraEmptyVessels,
    extraServiceableEmptyVessels,
    drainedReplenishingLiquid: new Map(basePool.drainedReplenishingLiquid),
    usedIgniterCycles: new Map(
      [...basePool.usedIgniterCycles.entries()]
        .filter(([k, v]) => cone.items.has(k) && v.used > 0)
        .map(([k, v]) => [k, { ...v }]),
    ),
    repairedBrokenFilled: new Set(basePool.repairedBrokenFilled),
    recoveredEmbeddedLiquids: new Set(basePool.recoveredEmbeddedLiquids),
    lockedDoorFurniture,
    lockedKeyedDoors,
    unlockedKeyedDoors,
    fixedKeyedDoorCaps,
    consumableCells,
    powerGenFuel,
    powerBatWh,
    repairedPowerNodes: new Set(basePool.repairedPowerNodes),
    repairedGenFurniture: new Set(basePool.repairedGenFurniture),
    genOverflowUsed: projectPositiveEntries(basePool.genOverflowUsed, cone.furniture),
    committedChoiceCounts: new Map(),
    removedBlockers: new Map(),
    unlockedConditionals: new Map(),
    damagedItems,
    pristineItems,
    damagedFurniture,
    damagedBlocks,
    embeddedDonors,
    brokenFilledVessels,
    learnedRecipes: new Set(basePool.learnedRecipes),
    ...(dropDamagedOnSpend.size > 0 ? { dropDamagedOnSpend } : {}),
    ...(serviceConditionItems ? { serviceConditionItems } : {}),
    ...(basePool.world ? { world: basePool.world } : {}),
    replenishing,
    ...(trackedExtraEmptyVessels.size > 0 ? { trackedExtraEmptyVessels } : {}),
    coneVehicleKeys: cone.vehicleKeys,
    coneItems: cone.items,
    ...(basePool.onTruncated ? { onTruncated: basePool.onTruncated } : {}),
  };
  const syncLiqs = new Set<string>([...cone.liquids, ...replPourable, ...vehicleTankLiquids.keys()]);
  for (const sfv of sealedFilledVessels) {
    syncLiqs.add(sfv.liquid);
  }
  for (const liq of syncLiqs) {
    syncPoolLiquidKey(projected, liq);
  }
  return projected;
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
  readonly vehicleBlockerKeys: readonly string[];
  readonly liquidKeys: readonly string[];
  readonly consumableKeys: readonly string[];
  readonly powerGenKeys: readonly string[];
  readonly powerBatKeys: readonly string[];
  readonly witnessChoiceGroupKeys: readonly string[];
  readonly damagedItemKeys: readonly string[];
  readonly damagedFurnitureKeys: readonly string[];
  readonly damagedBlockKeys: readonly string[];
}

const addProjectedFurnitureStockKeys = (
  index: StaticReachabilityIndex,
  cone: RelevanceCone,
  stockKeySet: Set<string>,
): void => {
  for (const fId of cone.furniture) {
    stockKeySet.add(`${FURN_REM_PREFIX}${fId}`);
    stockKeySet.add(`${FURN_FIXED_PREFIX}${fId}`);
    stockKeySet.add(`${FURN_ESS_PREFIX}${fId}`);
    stockKeySet.add(`${PROD_FURN_PREFIX}${fId}`);
    const bp = index.partBlueprintByFurniture.get(fId);
    for (const slot of bp?.slots ?? []) {
      stockKeySet.add(`${SLOT_PREFIX}${fId}:${slot.id}`);
    }
    if ((bp?.failure?.among.length ?? 0) >= 2) {
      stockKeySet.add(`${HOUSING_FAIL_PREFIX}${fId}`);
      stockKeySet.add(`${HOUSING_INTACT_PREFIX}${fId}`);
    }
  }
};

const buildProjectedKeys = (
  cone: RelevanceCone,
  index: StaticReachabilityIndex,
  world: WorldSources,
): ProjectedKeys => {
  const stockKeySet = new Set<string>();
  for (const id of cone.items) {
    stockKeySet.add(id);
  }
  addProjectedFurnitureStockKeys(index, cone, stockKeySet);
  for (const bId of cone.blocks) {
    stockKeySet.add(`${BLOCK_PREFIX}${bId}`);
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
  for (const aId of cone.actorDamageIds) {
    stockKeySet.add(`${ACTOR_DMG_PREFIX}${aId}`);
  }
  const trackedChoiceGroups = new Set<string>(cone.witnessChoiceTags.keys());
  const trackDoors =
    cone.doorLocks.size > 0 ||
    cone.lockedDoorFurniture.size > 0 ||
    cone.lockedKeyedDoors.size > 0 ||
    cone.unlockedKeyedDoors.size > 0;
  for (const gId of cone.choiceGroups) {
    const group = world.placementChoiceGroups.get(gId);
    if (
      group?.variantCaps !== undefined ||
      (trackDoors &&
        group?.variants.some(
          (v) =>
            v.doorLocks.some((l) => cone.doorLocks.has(l)) ||
            v.lockedDoorFurniture.some((f) => cone.lockedDoorFurniture.has(f)) ||
            (v.lockedKeyedDoors ?? []).some((u) => cone.lockedKeyedDoors.has(u)) ||
            v.unlockedKeyedDoors.some((u) => cone.unlockedKeyedDoors.has(u)),
        ))
    ) {
      trackedChoiceGroups.add(gId);
    }
  }
  return {
    roles: [...cone.roles].sort(compareCodeUnits),
    stockKeys: [...stockKeySet].sort(compareCodeUnits),
    vehicleBlockerKeys: [...cone.vehicleBlockerKeys].sort(compareCodeUnits),
    liquidKeys: [...cone.liquids].sort(compareCodeUnits),
    consumableKeys: [...cone.consumables].sort(compareCodeUnits),
    powerGenKeys: [...cone.powerGenIds].sort(compareCodeUnits),
    powerBatKeys: [...cone.powerBatIds].sort(compareCodeUnits),
    witnessChoiceGroupKeys: [...trackedChoiceGroups].sort(compareCodeUnits),
    damagedItemKeys: [...cone.damagedItems].sort(compareCodeUnits),
    damagedFurnitureKeys: [...cone.damagedFurniture].sort(compareCodeUnits),
    damagedBlockKeys: [...cone.damagedBlocks].sort(compareCodeUnits),
  };
};

const extractNumericPoolVector = (pool: MutableFinitePool, keys: ProjectedKeys): number[] => {
  const vec: number[] = [];
  for (const k of keys.stockKeys) {
    vec.push(pool.stock.get(k) ?? 0);
  }
  for (const k of keys.powerGenKeys) {
    vec.push(canonNum(pool.powerGenFuel.get(k) ?? 0));
  }
  for (const k of keys.powerBatKeys) {
    vec.push(canonNum(pool.powerBatWh.get(k) ?? 0));
  }
  for (const k of keys.damagedItemKeys) {
    vec.push(pool.pristineItems.get(k) ?? 0);
  }
  return vec;
};

const appendCommittedChoiceKeys = (pool: MutableFinitePool, keys: ProjectedKeys, parts: string[]): void => {
  if (keys.witnessChoiceGroupKeys.length === 0 || pool.committedChoiceCounts.size === 0) {
    return;
  }
  const tracked = new Set(keys.witnessChoiceGroupKeys);
  const byGroup = new Map<string, string[]>();
  for (const [k, cnt] of pool.committedChoiceCounts) {
    if (cnt <= 0) {
      continue;
    }
    const sep = k.indexOf('\0');
    const gId = k.slice(0, sep);
    if (!tracked.has(gId)) {
      continue;
    }
    const vIdx = k.slice(sep + 1);
    let list = byGroup.get(gId);
    if (!list) {
      list = [];
      byGroup.set(gId, list);
    }
    list.push(`${vIdx}:${cnt}`);
  }
  for (const gId of keys.witnessChoiceGroupKeys) {
    const entries = byGroup.get(gId);
    if (entries && entries.length > 0) {
      entries.sort(compareCodeUnits);
      parts.push(`ch:${gId}=${entries.join(',')}`);
    }
  }
};

const appendPositiveNumberMapKey = (prefix: string, map: ReadonlyMap<number, number>, parts: string[]): void => {
  if (map.size === 0) {
    return;
  }
  const entries = [...map.entries()]
    .filter(([, v]) => v > 0)
    .sort(([a], [b]) => a - b)
    .map(([k, v]) => `${k}=${v}`);
  if (entries.length > 0) {
    parts.push(`${prefix}:${entries.join(',')}`);
  }
};

const appendDiscreteCellAndChoiceKeys = (pool: MutableFinitePool, keys: ProjectedKeys, parts: string[]): void => {
  for (const k of keys.consumableKeys) {
    const bins = (pool.consumableCells.get(k) ?? [])
      .filter((b) => b.count > 0)
      .map((b) => `${poolCellBinIdentityKey(b)}:${b.count}`)
      .sort(compareCodeUnits);
    if (bins.length > 0) {
      parts.push(`cc:${k}=${bins.join(',')}`);
    }
  }
  if (pool.repairedPowerNodes.size > 0) {
    parts.push(`rp:${[...pool.repairedPowerNodes].sort(compareCodeUnits).join(',')}`);
  }
  if (pool.repairedGenFurniture.size > 0) {
    parts.push(`rgf:${[...pool.repairedGenFurniture].sort(compareCodeUnits).join(',')}`);
  }
  appendPositiveMapKey('gou', pool.genOverflowUsed, parts);
  appendCommittedChoiceKeys(pool, keys, parts);
  appendPositiveNumberMapKey('rb', pool.removedBlockers, parts);
  appendPositiveNumberMapKey('uc', pool.unlockedConditionals, parts);
  if (pool.learnedRecipes.size > 0) {
    parts.push(`lr:${[...pool.learnedRecipes].sort(compareCodeUnits).join(',')}`);
  }
  for (const k of keys.vehicleBlockerKeys) {
    const cnt = pool.stock.get(k) ?? 0;
    if (cnt > 0) {
      parts.push(`vb:${k}=${cnt}`);
    }
  }
};

const appendPositiveMapKey = (prefix: string, map: ReadonlyMap<string, number>, parts: string[]): void => {
  if (map.size === 0) {
    return;
  }
  const entries = [...map.entries()]
    .filter(([, v]) => v > 0)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`);
  if (entries.length > 0) {
    parts.push(`${prefix}:${entries.join(',')}`);
  }
};

const appendLiquidAndVesselKeys = (pool: MutableFinitePool, liquidKeys: readonly string[], parts: string[]): void => {
  const brokenVessels = pool.brokenFilledVessels
    .filter((b) => b.remainingCount > 0)
    .map((b) => `${b.item}:${b.liquid}@${formatCondNum(b.volumeMicrolitres)}:${b.remainingCount}`)
    .sort(compareCodeUnits);
  if (brokenVessels.length > 0) {
    parts.push(`bfv:${brokenVessels.join(';')}`);
  }
  const pourLiqs = liquidKeys
    .map((k) => [k, pool.pourableLiquids.get(k) ?? 0] as const)
    .filter(([, v]) => v > EPSILON)
    .map(([k, v]) => `${k}=${canonNum(v)}`);
  if (pourLiqs.length > 0) {
    parts.push(`pl:${pourLiqs.join(',')}`);
  }
  const infPourLiqs = liquidKeys.filter((k) => pool.infinitePourableLiquids.has(k));
  if (infPourLiqs.length > 0) {
    parts.push(`ipl:${infPourLiqs.join(',')}`);
  }
  const tankLiqs = liquidKeys
    .map((k) => [k, pool.vehicleTankLiquids.get(k) ?? 0] as const)
    .filter(([, v]) => v > EPSILON)
    .map(([k, v]) => `${k}=${canonNum(v)}`);
  if (tankLiqs.length > 0) {
    parts.push(`vl:${tankLiqs.join(',')}`);
  }
  const tankOverflow = pool.vehicleTankOverflow
    .filter((e) => e.remainingCount > 0)
    .map((e) => `${e.tankKey}:${e.liquid}@${formatCondNum(e.volumeMicrolitres)}:${e.remainingCount}`)
    .sort(compareCodeUnits);
  if (tankOverflow.length > 0) {
    parts.push(`vto:${tankOverflow.join(';')}`);
  }
  if (pool.openedVehicleTanks.size > 0) {
    const ovt = [...pool.openedVehicleTanks.entries()]
      .filter(([, v]) => openedVehicleTankHasState(v))
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([k, v]) => `${k}=${serializeOpenedVehicleTankState(v)}`)
      .join(',');
    if (ovt) {
      parts.push(`ovt:${ovt}`);
    }
  }
  const sealedVessels = pool.sealedFilledVessels
    .filter((b) => b.remainingCount > 0)
    .map((b) => `${b.item}:${b.liquid}@${formatCondNum(b.volumeMicrolitres)}:${b.remainingCount}`)
    .sort(compareCodeUnits);
  if (sealedVessels.length > 0) {
    parts.push(`sfv:${sealedVessels.join(';')}`);
  }
  appendPositiveMapKey('fse', pool.freedSealedEmpty, parts);
  appendPositiveMapKey('eev', pool.extraEmptyVessels, parts);
  appendPositiveMapKey('esev', pool.extraServiceableEmptyVessels, parts);
  appendPositiveMapKey('drl', pool.drainedReplenishingLiquid, parts);
  if (pool.usedIgniterCycles.size > 0) {
    const uic = [...pool.usedIgniterCycles.entries()]
      .filter(([, v]) => v.used > 0)
      .sort((a, b) => compareCodeUnits(a[0], b[0]))
      .map(([k, v]) => `${k}=${v.used}`)
      .join(',');
    if (uic) {
      parts.push(`uic:${uic}`);
    }
  }
  if (pool.repairedBrokenFilled.size > 0) {
    parts.push(`rbf:${[...pool.repairedBrokenFilled].sort(compareCodeUnits).join(',')}`);
  }
  if (pool.recoveredEmbeddedLiquids.size > 0) {
    parts.push(`rel:${[...pool.recoveredEmbeddedLiquids].sort(compareCodeUnits).join(',')}`);
  }
  appendPositiveMapKey('ldf', pool.lockedDoorFurniture, parts);
  appendPositiveMapKey('lkd', pool.lockedKeyedDoors, parts);
  appendPositiveMapKey('ukd', pool.unlockedKeyedDoors, parts);
  appendPositiveMapKey('fkdc', pool.fixedKeyedDoorCaps, parts);
};

const appendDiscreteDamageAndDonorKeys = (pool: MutableFinitePool, keys: ProjectedKeys, parts: string[]): void => {
  for (const k of keys.damagedItemKeys) {
    const slots = (pool.damagedItems.get(k) ?? [])
      .filter((s) => s.count > 0)
      .map(formatDamagedItemSlot)
      .sort(compareCodeUnits);
    if (slots.length > 0) {
      parts.push(`di:${k}=${slots.join(',')}`);
    }
  }
  for (const k of keys.damagedFurnitureKeys) {
    const slots = (pool.damagedFurniture.get(k) ?? [])
      .filter((s) => s.count > 0)
      .map((s) => `${canonNum(s.damage)}/${s.durability}:${s.count}`)
      .sort(compareCodeUnits);
    if (slots.length > 0) {
      parts.push(`df:${k}=${slots.join(',')}`);
    }
  }
  for (const k of keys.damagedBlockKeys) {
    const slots = (pool.damagedBlocks.get(k) ?? [])
      .filter((s) => s.count > 0)
      .map((s) => `${canonNum(s.damage)}/${s.durability}:${s.count}`)
      .sort(compareCodeUnits);
    if (slots.length > 0) {
      parts.push(`db:${k}=${slots.join(',')}`);
    }
  }
  const donors = pool.embeddedDonors
    .filter((d) => d.remainingCount > 0)
    .map((d) =>
      embeddedDonorSignature(d.item, {
        count: d.remainingCount,
        liquids: d.liquids,
        burnShare: d.burnShare,
        ...(d.vesselFill ? { vesselFill: d.vesselFill } : {}),
      }),
    )
    .sort(compareCodeUnits);
  if (donors.length > 0) {
    parts.push(`em:${donors.join(';')}`);
  }
  appendLiquidAndVesselKeys(pool, keys.liquidKeys, parts);
};

const discretePoolExtrasKey = (pool: MutableFinitePool, keys: ProjectedKeys): string => {
  const parts: string[] = [];
  appendDiscreteCellAndChoiceKeys(pool, keys, parts);
  appendDiscreteDamageAndDonorKeys(pool, keys, parts);
  return parts.join('|');
};

const progKeyFor = (prog: ProgSnapshot, roles: readonly string[], registry: Registry): string =>
  roles
    .map((role) => {
      const lvl = prog.levels.get(role) ?? 0;
      const prac = canonNum(prog.practice.get(role) ?? 0);
      const skillId = claimed(registry.skills, role)?.id;
      const waiting =
        skillId !== undefined && prog.charState?.waitingPractice[skillId]
          ? prog.charState.waitingPractice[skillId]!.map((w) => `${w.tier}:${canonNum(w.amount)}`).join(',')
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
  (prog.charState?.waitingPractice[skillId] ?? []).map((w) => `${w.tier}:${canonNum(w.amount)}`).join(',');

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

const indexVehiclePeelKeys = (
  index: StaticReachabilityIndex,
  world: WorldSources,
): {
  readonly items: Map<string, string[]>;
  readonly liquids: Map<string, { readonly key: string; readonly volumeMicrolitres: number }[]>;
} => {
  const items = new Map<string, string[]>();
  const liquids = new Map<string, { readonly key: string; readonly volumeMicrolitres: number }[]>();
  for (const [vIdx, veh] of world.vehicles.entries()) {
    const plan = cachedVehicleFittingPlan(index, veh);
    for (const fit of plan) {
      if (!fit.removable) {
        continue;
      }
      const key = `${VEHICLE_PREFIX}${vIdx}:${fit.id}`;
      pushListEntry(items, fit.part, key);
      const unlocks = vehicleCoverGatedUnlocks(index, plan, fit.id);
      for (const entry of unlocks.items) {
        pushListEntry(items, entry.item, key);
      }
      for (const liq of unlocks.liquids) {
        pushListEntry(liquids, liq.liquid, { key, volumeMicrolitres: liq.volumeMicrolitres });
      }
    }
  }
  return { items, liquids };
};

const replaceCellCharge = (params: {
  readonly pool: MutableFinitePool;
  readonly itemId: string;
  readonly fromCharge: number;
  readonly toCharge: number;
  readonly fromEnergyMicrojoules?: number | undefined;
  readonly toEnergyMicrojoules?: number | undefined;
  readonly condition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly maxInclusive?: boolean | undefined;
  readonly conditionSupport?: ConditionSupport | undefined;
  readonly keepZero: boolean;
}): boolean => {
  const {
    pool,
    itemId,
    fromCharge,
    toCharge,
    fromEnergyMicrojoules,
    toEnergyMicrojoules,
    condition,
    maxCondition,
    maxInclusive,
    conditionSupport,
    keepZero,
  } = params;
  const list = pool.consumableCells.get(itemId);
  if (!list) {
    return false;
  }
  const bin = list.find(
    (b) =>
      b.count > 0 &&
      (fromEnergyMicrojoules === undefined
        ? b.energyMicrojoules === undefined && b.charge === fromCharge
        : b.energyMicrojoules === fromEnergyMicrojoules) &&
      poolCellBinCondMatches({ bin: b, condition, maxCondition, maxInclusive, conditionSupport }),
  );
  if (!bin) {
    return false;
  }
  if (bin.count === Number.POSITIVE_INFINITY) {
    return true;
  }
  bin.count -= 1;
  const kept = list.filter((b) => b.count > 0);
  if (kept.length === 0) {
    pool.consumableCells.delete(itemId);
  } else {
    pool.consumableCells.set(itemId, kept);
  }
  addConsumableCellBin({
    map: pool.consumableCells,
    itemId,
    count: 1,
    charge: toCharge,
    energyMicrojoules: toEnergyMicrojoules,
    condition: bin.condition,
    maxCondition: bin.maxCondition,
    maxInclusive: bin.maxInclusive,
    conditionSupport: bin.conditionSupport,
    keepZero,
  });
  return true;
};

const debitSpentTransferablePowerLiquids = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  prevTransferableLiquids: ReadonlyMap<string, number>,
  nextLiquidVolumeMicrolitres: ReadonlyMap<string, number>,
): void => {
  for (const [liq, prev] of prevTransferableLiquids) {
    if (prev <= EPSILON || prev === Number.POSITIVE_INFINITY) {
      continue;
    }
    const next = nextLiquidVolumeMicrolitres.get(liq) ?? 0;
    const spent = prev - next;
    if (spent > EPSILON) {
      debitTransferablePoolLiquid(index, pool, liq, spent);
    }
  }
};

const applyPowerRunResultToPool = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  res: PowerWitnessRunResult,
  prevTransferableLiquids?: ReadonlyMap<string, number> | undefined,
): void => {
  pool.powerGenFuel.clear();
  for (const [k, v] of res.nextGenOwnFuelLitres) {
    pool.powerGenFuel.set(k, v <= EPSILON ? 0 : v);
  }
  pool.powerBatWh.clear();
  for (const [k, v] of res.nextBatteryStoredWh) {
    pool.powerBatWh.set(k, v <= EPSILON ? 0 : v);
  }
  if (prevTransferableLiquids) {
    debitSpentTransferablePowerLiquids(index, pool, prevTransferableLiquids, res.nextLiquidVolumeMicrolitres);
  }
};

const totalDamagedItemCount = (pool: MutableFinitePool, itemId: string): number => {
  let total = 0;
  for (const s of pool.damagedItems.get(itemId) ?? []) {
    if (s.count === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    total += s.count;
  }
  return total;
};

const totalDamagedFurnitureCount = (pool: MutableFinitePool, furnitureId: string): number =>
  (pool.damagedFurniture.get(furnitureId) ?? []).reduce((sum, s) => sum + s.count, 0);

const totalDamagedBlockCount = (pool: MutableFinitePool, blockId: string): number =>
  (pool.damagedBlocks.get(blockId) ?? []).reduce((sum, s) => sum + s.count, 0);

const hasPositiveActivityPractice = (
  act: { readonly practice?: number | undefined; readonly practicePerSimSecond?: number | undefined } | undefined,
): boolean => (act?.practice ?? act?.practicePerSimSecond ?? 0) > EPSILON;

const positiveActivityTier = (
  act:
    | {
        readonly practice?: number | undefined;
        readonly practicePerSimSecond?: number | undefined;
        readonly tier?: number | undefined;
      }
    | undefined,
): number => (hasPositiveActivityPractice(act) ? Math.min(SKILL_LEVEL_MAX, act?.tier ?? SKILL_LEVEL_MAX) : 0);

const isZeroRecurringUnpoweredPlan = (op: OperatingCostPlan): boolean =>
  op.machineWitnessResult === undefined && (op.repairedServiceNodes?.length ?? 0) === 0 && op.cellDrains.length === 0;

const inputItemHasInfiniteEligibleSupply = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  id: string,
): boolean => {
  if ((pool.stock.get(id) ?? 0) !== Number.POSITIVE_INFINITY) {
    return false;
  }
  const def = index.registry.items.get(id);
  return (
    def?.vessel === undefined ||
    solidPoolVesselEligibleCount({ index, pool, def, itemId: id }) === Number.POSITIVE_INFINITY
  );
};

const inputLiquidHasInfiniteEligibleSupply = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  liq: string,
): boolean => {
  if ((pool.liquids.get(liq) ?? 0) !== Number.POSITIVE_INFINITY) {
    return false;
  }
  if (transferablePoolLiquid(index, pool, liq) === Number.POSITIVE_INFINITY) {
    return true;
  }
  return pool.sealedFilledVessels.some(
    (sfv) => sfv.liquid === liq && sfv.volumeMicrolitres > EPSILON && sfv.remainingCount === Number.POSITIVE_INFINITY,
  );
};

const allRecipeInputsInfinite = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  inputs: AggregatedInputs,
): boolean =>
  [...inputs.items.keys()].every((id) => inputItemHasInfiniteEligibleSupply(index, pool, id)) &&
  [...inputs.liquids.keys()].every((liq) => inputLiquidHasInfiniteEligibleSupply(index, pool, liq));

const materializeFirstWitnessDeficit = (
  deficits: readonly { readonly targets: readonly string[]; readonly need: number }[],
  materializeTarget: (targetKeys: readonly string[], neededUnits: number) => SearchNode | undefined,
): SearchNode | undefined => {
  if (deficits.length === 0 || deficits.some((d) => d.targets.length === 0)) {
    return undefined;
  }
  let firstStep: SearchNode | undefined;
  for (const d of deficits) {
    const step = materializeTarget(d.targets, d.need);
    if (!step) {
      return undefined;
    }
    firstStep ??= step;
  }
  return firstStep;
};

const syncPoolBinMap = <T extends object>(
  dst: Map<string, T[]>,
  from: ReadonlyMap<string, T[]>,
  keys: ReadonlySet<string>,
): void => {
  for (const k of keys) {
    const bins = from.get(k);
    if (bins && bins.length > 0) {
      dst.set(
        k,
        bins.map((b) => ({ ...b })),
      );
    } else {
      dst.delete(k);
    }
  }
};

const syncDefinedMapKeys = <K, V>(dst: Map<K, V>, from: ReadonlyMap<K, V>, keys: ReadonlySet<K>): void => {
  for (const k of keys) {
    const v = from.get(k);
    if (v !== undefined) {
      dst.set(k, v);
    }
  }
};

const overlayEmbeddedDonorsIntoPool = (
  target: MutableFinitePool,
  cone: RelevanceCone,
  src: MutableFinitePool,
): void => {
  const kept = target.embeddedDonors.filter(
    (d) => !(cone.items.has(d.item) || d.liquids.some((l) => cone.liquids.has(l.liquid))),
  );
  target.embeddedDonors.length = 0;
  target.embeddedDonors.push(...kept);
  for (const d of src.embeddedDonors) {
    if (d.remainingCount > 0) {
      target.embeddedDonors.push({
        ...d,
        liquids: d.liquids,
        ...(d.vesselFill ? { vesselFill: { ...d.vesselFill } } : {}),
      });
    }
  }
};

const overlayBrokenFilledVesselsIntoPool = (
  target: MutableFinitePool,
  cone: RelevanceCone,
  src: MutableFinitePool,
): void => {
  const kept = target.brokenFilledVessels.filter((b) => !(cone.liquids.has(b.liquid) || cone.items.has(b.item)));
  target.brokenFilledVessels.length = 0;
  target.brokenFilledVessels.push(...kept);
  for (const b of src.brokenFilledVessels) {
    if (b.remainingCount > 0) {
      target.brokenFilledVessels.push({ ...b });
    }
  }
};

const overlaySealedFilledVesselsIntoPool = (
  target: MutableFinitePool,
  cone: RelevanceCone,
  src: MutableFinitePool,
): void => {
  const kept = target.sealedFilledVessels.filter((b) => !(cone.liquids.has(b.liquid) || cone.items.has(b.item)));
  target.sealedFilledVessels.length = 0;
  target.sealedFilledVessels.push(...kept);
  for (const b of src.sealedFilledVessels) {
    if (b.remainingCount > 0) {
      target.sealedFilledVessels.push({ ...b });
    }
  }
};

const overlayVehicleTankOverflowIntoPool = (
  target: MutableFinitePool,
  cone: RelevanceCone,
  src: MutableFinitePool,
): Set<string> => {
  const kept = target.vehicleTankOverflow.filter((e) => !vehicleTankOverflowEntryInCone(target.world, cone, e));
  target.vehicleTankOverflow.length = 0;
  target.vehicleTankOverflow.push(...kept);
  for (const e of src.vehicleTankOverflow) {
    if (e.remainingCount > 0 && e.volumeMicrolitres > EPSILON) {
      target.vehicleTankOverflow.push({ ...e });
    }
  }
  for (const k of [...target.openedVehicleTanks.keys()]) {
    if (tankKeyInCone(target.world, cone, k)) {
      target.openedVehicleTanks.delete(k);
    }
  }
  for (const [k, v] of src.openedVehicleTanks) {
    if (openedVehicleTankHasState(v) && tankKeyInCone(target.world, cone, k)) {
      target.openedVehicleTanks.set(k, cloneOpenedVehicleTankState(v));
    }
  }
  return rebuildPoolVehicleTankLiquidsFromOverflow(target);
};

const embeddedDonorProfileKey = (d: EmbeddedDonorPoolEntry): string =>
  `${d.item}@${canonNum(d.burnShare)}${formatPoolDonorVesselFill(d.vesselFill)}[${d.liquids
    .map((l) => `${l.liquid}=${canonNum(l.volumeMicrolitres)}`)
    .sort(compareCodeUnits)
    .join(',')}]`;

type WitnessSupplyStep =
  | { readonly kind: 'budget'; readonly budgetId: string; readonly option: LootRollOption }
  | {
      readonly kind: 'choice';
      readonly groupId: string;
      readonly variantIdx: number;
      readonly variant: PlacementVariantDelta;
    }
  | { readonly kind: 'furn'; readonly furnId: string }
  | { readonly kind: 'boarding'; readonly boardingId: string }
  | { readonly kind: 'vehicle'; readonly vIdx: number; readonly fitId: string }
  | { readonly kind: 'item'; readonly itemId: string }
  | { readonly kind: 'recipe'; readonly recipe: RecipeDef }
  | { readonly kind: 'shot'; readonly calibre: string }
  | { readonly kind: 'charger'; readonly chargerId: string; readonly cellId: string };

const creditGeneratorWitnessNodesOverflow = (params: {
  readonly pool: MutableFinitePool;
  readonly witness: PowerGridWitness;
  readonly furnId: string;
  readonly liquid: string;
  readonly initialRem: number;
}): number => {
  const { pool, witness, furnId, liquid, initialRem } = params;
  let rem = initialRem;
  for (const n of witness.nodes) {
    if (
      rem <= EPSILON ||
      n.furniture !== furnId ||
      n.device.kind !== 'generator' ||
      n.device.tank?.liquid !== liquid ||
      !pool.powerGenFuel.has(n.id) ||
      poolFurnitureCount(pool, n.furniture) < 1
    ) {
      continue;
    }
    const curLitres = pool.powerGenFuel.get(n.id) ?? 0;
    const freeLitres = Math.max(0, n.device.tank.capacityLitres - curLitres);
    if (freeLitres <= EPSILON) {
      continue;
    }
    const addLitres = Math.min(freeLitres, rem / 1_000_000);
    pool.powerGenFuel.set(n.id, curLitres + addLitres);
    rem -= addLitres * 1_000_000;
  }
  return rem;
};

const collectPositiveLiquids = (map: ReadonlyMap<string, number>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [liq, val] of map) {
    if (val > EPSILON && Number.isFinite(val)) {
      out.set(liq, val);
    }
  }
  return out;
};

interface PoolEmbeddedRecoveryBranch {
  readonly pool: MutableFinitePool;
  readonly placedAny: boolean;
  readonly reservedPourable: ReadonlyMap<string, number>;
  readonly unreservedBasePourable: ReadonlyMap<string, number>;
}

const findBestPartialPoolSealedReceiver = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  liquid: string,
  volumeMicrolitres: number,
): { readonly idx: number; readonly received: number } | undefined => {
  let bestIdx = -1;
  let bestRecv = 0;
  for (let i = 0; i < pool.sealedFilledVessels.length; i += 1) {
    const sfv = pool.sealedFilledVessels[i]!;
    if (sfv.remainingCount <= 0 || sfv.liquid !== liquid) {
      continue;
    }
    const cap = index.registry.items.get(sfv.item)?.vessel?.capacityMicrolitres ?? 0;
    const recv = Math.min(volumeMicrolitres, Math.max(0, cap - sfv.volumeMicrolitres));
    if (recv > bestRecv + EPSILON) {
      bestRecv = recv;
      bestIdx = i;
    }
  }
  return bestIdx >= 0 ? { idx: bestIdx, received: bestRecv } : undefined;
};

const poolEmptyReceiverConsumesInfiniteCredit = (
  index: StaticReachabilityIndex,
  pool: MutableFinitePool,
  def: ItemDef | undefined,
  vId: string,
): boolean => {
  const usable = usablePoolToolCopyCount(pool, vId);
  const preSealed = countPoolSealedFilledCopies({ index, pool, def, itemId: vId, nonBurnableOnly: false });
  return (
    !isPoolReplenishingServiceableEmptyVessel(index.registry, pool.replenishing, vId) &&
    usable === Number.POSITIVE_INFINITY &&
    preSealed === Number.POSITIVE_INFINITY
  );
};

const poolReceiverAcceptsGroupKey = (accepts: 'any' | readonly string[], multiLiquid: boolean): string => {
  if (!multiLiquid) {
    return '_';
  }
  return accepts === 'any' ? '*' : [...accepts].sort(compareCodeUnits).join(',');
};

const emptyPoolNonPourableReceiverKey = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly def: ItemDef;
  readonly vId: string;
  readonly multiLiquid: boolean;
}): string => {
  const { index, pool, def, vId, multiLiquid } = params;
  const vessel = def.vessel!;
  const acceptsKey = poolReceiverAcceptsGroupKey(vessel.accepts, multiLiquid);
  const solidBit = pool.coneItems?.has(vId) ? 1 : 0;
  const donorBit = countEmptyPoolEmbeddedDonors(pool.embeddedDonors, vId) > 0 ? 1 : 0;
  const infCreditBit = poolEmptyReceiverConsumesInfiniteCredit(index, pool, def, vId) ? 1 : 0;
  const capPart = multiLiquid ? `@${vessel.capacityMicrolitres}` : '';
  return `${acceptsKey}${capPart}@${solidBit}@${donorBit}@${infCreditBit}`;
};

const collectBestEmptyPoolNonPourableReceivers = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pool: MutableFinitePool;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly multiLiquid: boolean;
}): { readonly itemId: string; readonly received: number }[] => {
  const { index, pool, liquid, volumeMicrolitres, multiLiquid } = params;
  const bestByKey = new Map<string, { readonly itemId: string; readonly received: number }>();
  const seen = new Set<string>();
  const consider = (vId: string): void => {
    if (seen.has(vId)) {
      return;
    }
    seen.add(vId);
    const def = index.registry.items.get(vId);
    const vessel = def?.vessel;
    if (!vessel || vessel.pour !== undefined || vessel.capacityMicrolitres <= EPSILON) {
      return;
    }
    if (loosePoolServiceableNonSealedCopies(index, pool, vId) < 1) {
      return;
    }
    const received = Math.min(volumeMicrolitres, vessel.capacityMicrolitres);
    if (received <= EPSILON) {
      return;
    }
    const key = emptyPoolNonPourableReceiverKey({ index, pool, def: def!, vId, multiLiquid });
    const prev = bestByKey.get(key);
    if (!prev || received > prev.received + EPSILON) {
      bestByKey.set(key, { itemId: vId, received });
    }
  };
  for (const vId of index.fillableVesselsByLiquid.get(liquid) ?? []) {
    consider(vId);
  }
  for (const vId of index.anyFillableVessels) {
    consider(vId);
  }
  return [...bestByKey.values()];
};

const expandPourablePoolRecoveryBranches = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branch: PoolEmbeddedRecoveryBranch;
  readonly recoveryKey: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly multiLiquid: boolean;
  readonly nextFrontier: PoolEmbeddedRecoveryBranch[];
}): number => {
  const { index, branch, recoveryKey, liquid, volumeMicrolitres, multiLiquid, nextFrontier } = params;
  const { pool, reservedPourable, unreservedBasePourable } = branch;
  const pourRes = collectSinglePourableVesselReceipts({
    index,
    liquid,
    recoveredVolume: volumeMicrolitres,
    unreservedBasePourable,
    pourableVesselCount: (vId) => {
      const baseCnt = serviceablePoolPourableVesselCount(index.registry, pool, vId);
      return baseCnt === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.max(0, baseCnt - (reservedPourable.get(vId) ?? 0));
    },
    multiLiquid,
  });
  if (pourRes.unproven) {
    pool.onTruncated?.();
  }
  let bestPourReceived = 0;
  for (const cand of pourRes.candidates) {
    bestPourReceived = Math.max(bestPourReceived, cand.received);
    const next = cloneFinitePool(pool);
    addPoolPourableLiquid(next, liquid, cand.received);
    next.recoveredEmbeddedLiquids.add(recoveryKey);
    const nextReserved = new Map(reservedPourable);
    nextReserved.set(cand.vesselId, (nextReserved.get(cand.vesselId) ?? 0) + 1);
    const nextUnreserved = new Map(unreservedBasePourable);
    if (cand.nextRemSame > EPSILON) {
      nextUnreserved.set(liquid, cand.nextRemSame);
    } else {
      nextUnreserved.delete(liquid);
    }
    nextFrontier.push({
      pool: next,
      placedAny: true,
      reservedPourable: nextReserved,
      unreservedBasePourable: nextUnreserved,
    });
  }
  return bestPourReceived;
};

const expandRecoveredPoolPartialSealedBranch = (params: {
  readonly branch: PoolEmbeddedRecoveryBranch;
  readonly recoveryKey: string;
  readonly liquid: string;
  readonly partial: { readonly idx: number; readonly received: number };
  readonly nextFrontier: PoolEmbeddedRecoveryBranch[];
}): void => {
  const { branch, recoveryKey, liquid, partial, nextFrontier } = params;
  const { pool, reservedPourable, unreservedBasePourable } = branch;
  const next = cloneFinitePool(pool);
  const sfv = next.sealedFilledVessels[partial.idx]!;
  const sfvItem = sfv.item;
  const oldVol = sfv.volumeMicrolitres;
  const origCount = sfv.remainingCount;
  const newVol = oldVol + partial.received;
  const matchingDonorCount = countMatchingPoolSealedEmbeddedDonors(next.embeddedDonors, sfvItem, liquid, oldVol);
  if (sfv.remainingCount !== Number.POSITIVE_INFINITY) {
    sfv.remainingCount = Math.max(0, sfv.remainingCount - 1);
  }
  addPoolSealedFilledVessel(next, {
    item: sfvItem,
    liquid,
    volumeMicrolitres: newVol,
    remainingCount: 1,
  });
  compactPoolSealedFilledVessels(next);
  next.recoveredEmbeddedLiquids.add(recoveryKey);
  const donorOut: MutableFinitePool[] = [];
  expandPoolDonorBranch({
    pool: next,
    matches: (d) => {
      const vf = d.vesselFill;
      return Boolean(
        d.item === sfvItem &&
          vf &&
          !vf.pourable &&
          !vf.broken &&
          vf.liquid === liquid &&
          Math.abs(vf.volumeMicrolitres - oldVol) <= EPSILON,
      );
    },
    active: [{ copies: 1, nextFill: { liquid, volumeMicrolitres: newVol, pourable: false } }],
    nonDonorCount: computePoolFreeNonDonorCount(origCount, matchingDonorCount),
    preferNonDonorFirst: true,
    onTruncated: next.onTruncated,
    out: donorOut,
  });
  for (const br of donorOut) {
    nextFrontier.push({ pool: br, placedAny: true, reservedPourable, unreservedBasePourable });
  }
};

const expandRecoveredPoolEmptyNonPourableBranch = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branch: PoolEmbeddedRecoveryBranch;
  readonly recoveryKey: string;
  readonly liquid: string;
  readonly cand: { readonly itemId: string; readonly received: number };
  readonly nextFrontier: PoolEmbeddedRecoveryBranch[];
}): void => {
  const { index, branch, recoveryKey, liquid, cand, nextFrontier } = params;
  const { pool, reservedPourable, unreservedBasePourable } = branch;
  const next = cloneFinitePool(pool);
  const def = index.registry.items.get(cand.itemId);
  const freeAvailable = loosePoolServiceableNonSealedCopies(index, next, cand.itemId);
  const consumesInfiniteEmptyCredit = poolEmptyReceiverConsumesInfiniteCredit(index, next, def, cand.itemId);
  const emptyDonorCount = countEmptyPoolEmbeddedDonors(next.embeddedDonors, cand.itemId);
  addPoolSealedFilledVessel(next, { item: cand.itemId, liquid, volumeMicrolitres: cand.received, remainingCount: 1 });
  if (consumesInfiniteEmptyCredit) {
    debitPoolServiceableFreedSealedEmpty(next, cand.itemId, 1);
  }
  next.recoveredEmbeddedLiquids.add(recoveryKey);
  const donorOut: MutableFinitePool[] = [];
  expandPoolDonorBranch({
    pool: next,
    matches: (d) => d.item === cand.itemId && d.vesselFill === undefined,
    active: [{ copies: 1, nextFill: { liquid, volumeMicrolitres: cand.received, pourable: false } }],
    nonDonorCount: computePoolFreeNonDonorCount(freeAvailable, emptyDonorCount),
    preferNonDonorFirst: true,
    onTruncated: next.onTruncated,
    out: donorOut,
  });
  for (const br of donorOut) {
    nextFrontier.push({ pool: br, placedAny: true, reservedPourable, unreservedBasePourable });
  }
};

const expandSingleRecoveredPoolLiquidBranch = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branch: PoolEmbeddedRecoveryBranch;
  readonly donorItem: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly multiLiquid: boolean;
  readonly nextFrontier: PoolEmbeddedRecoveryBranch[];
}): void => {
  const { index, branch, donorItem, liquid, volumeMicrolitres, multiLiquid, nextFrontier } = params;
  const { pool } = branch;
  const recoveryKey = `${donorItem}\0${liquid}`;
  const bestPourReceived = expandPourablePoolRecoveryBranches({
    index,
    branch,
    recoveryKey,
    liquid,
    volumeMicrolitres,
    multiLiquid,
    nextFrontier,
  });
  const partial = findBestPartialPoolSealedReceiver(index, pool, liquid, volumeMicrolitres);
  if (partial && (multiLiquid || partial.received > bestPourReceived + EPSILON)) {
    expandRecoveredPoolPartialSealedBranch({ branch, recoveryKey, liquid, partial, nextFrontier });
  }
  const partialBest = partial?.received ?? 0;
  for (const cand of collectBestEmptyPoolNonPourableReceivers({
    index,
    pool,
    liquid,
    volumeMicrolitres,
    multiLiquid,
  })) {
    if (!multiLiquid && cand.received <= Math.max(bestPourReceived, partialBest) + EPSILON) {
      continue;
    }
    expandRecoveredPoolEmptyNonPourableBranch({ index, branch, recoveryKey, liquid, cand, nextFrontier });
  }
  if (multiLiquid) {
    nextFrontier.push(branch);
  }
};

const collectInitialUnreservedPourable = (pool: MutableFinitePool): Map<string, number> => {
  const initUnreserved = new Map<string, number>();
  for (const [liq, vol] of pool.pourableLiquids) {
    if (vol > EPSILON && Number.isFinite(vol)) {
      initUnreserved.set(liq, vol);
    }
  }
  return initUnreserved;
};

const expandRecoveredPoolDonorLiquidStates = (params: {
  readonly index: StaticReachabilityIndex;
  readonly basePool: MutableFinitePool;
  readonly cone: RelevanceCone;
  readonly donorItem: string;
  readonly outputs: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
  readonly allowAllSpill: boolean;
}): MutableFinitePool[] => {
  const { index, basePool, cone, donorItem, outputs, allowAllSpill } = params;
  const relevant = outputs.filter((o) => o.volumeMicrolitres > EPSILON && cone.liquids.has(o.liquid));
  if (relevant.length === 0) {
    return allowAllSpill ? [basePool] : [];
  }
  const multiLiquid = relevant.length > 1;
  let frontier: PoolEmbeddedRecoveryBranch[] = [
    {
      pool: basePool,
      placedAny: false,
      reservedPourable: new Map(),
      unreservedBasePourable: collectInitialUnreservedPourable(basePool),
    },
  ];
  for (const out of relevant) {
    const nextFrontier: PoolEmbeddedRecoveryBranch[] = [];
    for (const branch of frontier) {
      expandSingleRecoveredPoolLiquidBranch({
        index,
        branch,
        donorItem,
        liquid: out.liquid,
        volumeMicrolitres: out.volumeMicrolitres,
        multiLiquid,
        nextFrontier,
      });
    }
    frontier = nextFrontier;
    if (frontier.length === 0) {
      return allowAllSpill ? [basePool] : [];
    }
  }
  const received = frontier.filter((b) => b.placedAny).map((b) => b.pool);
  if (received.length > 0) {
    return received;
  }
  return allowAllSpill ? [basePool] : [];
};

const filterAndBurnSolidVesselPools = (params: {
  readonly index: StaticReachabilityIndex;
  readonly pools: readonly MutableFinitePool[];
  readonly def: ItemDef;
  readonly id: string;
  readonly amount: number;
  readonly extraIgniterCycles?: number | undefined;
}): { readonly pools: MutableFinitePool[]; readonly maxBurned: number } => {
  const { index, pools, def, id, amount, extraIgniterCycles = 0 } = params;
  const eligible: MutableFinitePool[] = [];
  let maxBurned = 0;
  for (const p of pools) {
    if (solidPoolVesselEligibleCount({ index, pool: p, def, itemId: id, extraIgniterCycles }) + EPSILON >= amount) {
      const { pools: burnedPools, burnedCount } = burnPoolSelfFuelForSolidVesselSpend({
        index,
        pool: p,
        def,
        itemId: id,
        spendCount: amount,
        extraIgniterCycles,
      });
      if (burnedCount > maxBurned) {
        maxBurned = burnedCount;
      }
      eligible.push(...burnedPools);
    }
  }
  return { pools: eligible, maxBurned };
};

const copyPositiveCountMap = (src: ReadonlyMap<string, number>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [k, cnt] of src) {
    if (cnt > 0) {
      out.set(k, cnt);
    }
  }
  return out;
};

const computeGeneratorFiniteSinkRoom = (
  pool: MutableFinitePool,
  fId: string,
  standing: number,
  spec: NonNullable<ReturnType<typeof resolveGeneratorHousingBurnSpec>>,
): number => {
  const crafted = Math.min(standing, pool.stock.get(`${PROD_FURN_PREFIX}${fId}`) ?? 0);
  const placed = standing === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, standing - crafted);
  const placedFree = Math.max(0, spec.capacityMicrolitres - spec.placedInitialFuelMicrolitres);
  const rawRoom = addBoundedLiquid(
    scalePoolLiquid(spec.capacityMicrolitres, crafted),
    scalePoolLiquid(placedFree, placed),
  );
  const used = pool.genOverflowUsed.get(fId) ?? 0;
  return rawRoom === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, rawRoom - used);
};

const computePoolFreeNonDonorCount = (totalAvailable: number, donorCount: number): number => {
  if (totalAvailable === Number.POSITIVE_INFINITY) {
    return donorCount === Number.POSITIVE_INFINITY ? 0 : Number.POSITIVE_INFINITY;
  }
  const finiteDonors = donorCount === Number.POSITIVE_INFINITY ? totalAvailable : donorCount;
  return Math.max(0, totalAvailable - finiteDonors);
};

const countPendingPoolSfvCopies = (pendingSfvAdds: readonly BrokenFilledVesselPoolEntry[], vId: string): number => {
  let count = 0;
  for (const p of pendingSfvAdds) {
    if (p.item === vId && p.remainingCount > 0) {
      count = addBoundedBinCount(count, p.remainingCount);
    }
  }
  return count;
};

const countEmptyPoolEmbeddedDonors = (donors: readonly EmbeddedDonorPoolEntry[], vId: string): number => {
  let count = 0;
  for (const d of donors) {
    if (d.item === vId && d.remainingCount > 0 && d.vesselFill === undefined) {
      count = addBoundedBinCount(count, d.remainingCount);
    }
  }
  return count;
};

const countMatchingPoolSealedEmbeddedDonors = (
  donors: readonly EmbeddedDonorPoolEntry[],
  item: string,
  liquid: string,
  oldVol: number,
): number => {
  let count = 0;
  for (const d of donors) {
    const vf = d.vesselFill;
    if (
      d.item === item &&
      d.remainingCount > 0 &&
      vf &&
      !vf.pourable &&
      !vf.broken &&
      vf.liquid === liquid &&
      Math.abs(vf.volumeMicrolitres - oldVol) <= EPSILON
    ) {
      count = addBoundedBinCount(count, d.remainingCount);
    }
  }
  return count;
};

interface PoolOverflowBranchState {
  readonly pool: MutableFinitePool;
  readonly pendingSfvAdds: BrokenFilledVesselPoolEntry[];
  readonly pendingVtoAdds: VehicleTankOverflowPoolEntry[];
  readonly selfEmptiedLights: Set<string>;
}

const clonePoolOverflowBranch = (branch: PoolOverflowBranchState): PoolOverflowBranchState => ({
  pool: cloneFinitePool(branch.pool),
  pendingSfvAdds: branch.pendingSfvAdds.map((e) => ({ ...e })),
  pendingVtoAdds: branch.pendingVtoAdds.map((e) => ({ ...e })),
  selfEmptiedLights: new Set(branch.selfEmptiedLights),
});

const applyDonorTransitionsToOverflowBranches = (params: {
  readonly branch: PoolOverflowBranchState;
  readonly matches: (d: EmbeddedDonorPoolEntry) => boolean;
  readonly transitions: readonly EmbeddedDonorFillTransition[];
  readonly nonDonorCount?: number | undefined;
  readonly preferNonDonorFirst?: boolean | undefined;
  readonly out: PoolOverflowBranchState[];
  readonly onTruncated?: (() => void) | undefined;
}): void => {
  const { branch, matches, transitions, nonDonorCount = 0, preferNonDonorFirst = true, out, onTruncated } = params;
  const active = transitions.filter((t) => t.copies > 0);
  if (active.length === 0) {
    out.push(branch);
    return;
  }
  const { groups, activeTransitions, plans, truncated } = planEmbeddedDonorProfileTransitions({
    donors: branch.pool.embeddedDonors,
    matches,
    transitions: active,
    nonDonorCount,
    preferNonDonorFirst,
    maxBranches: MAX_DONOR_PROFILE_BRANCHES,
  });
  if (truncated) {
    onTruncated?.();
  }
  if (plans.length === 0) {
    out.push(branch);
    return;
  }
  if (plans.length === 1) {
    applyEmbeddedDonorTransitionPlan({
      donors: branch.pool.embeddedDonors,
      groups,
      activeTransitions,
      plan: plans[0]!,
    });
    out.push(branch);
    return;
  }
  for (let k = 0; k < plans.length; k += 1) {
    if (out.length >= MAX_DONOR_PROFILE_BRANCHES) {
      onTruncated?.();
      break;
    }
    const next = k === plans.length - 1 ? branch : clonePoolOverflowBranch(branch);
    applyEmbeddedDonorTransitionPlan({
      donors: next.pool.embeddedDonors,
      groups,
      activeTransitions,
      plan: plans[k]!,
    });
    out.push(next);
  }
};

const applyPoolSfvOverflowAllocationBranches = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branch: PoolOverflowBranchState;
  readonly alloc: ConcreteOverflowAllocation;
  readonly out: PoolOverflowBranchState[];
  readonly onTruncated?: (() => void) | undefined;
}): void => {
  const { index, branch, alloc, out, onTruncated } = params;
  const target = branch.pool;
  const sfv = target.sealedFilledVessels[Number(alloc.holderId.slice(4))];
  if (!sfv) {
    out.push(branch);
    return;
  }
  const cap = index.registry.items.get(sfv.item)?.vessel?.capacityMicrolitres ?? 0;
  const oldVol = sfv.volumeMicrolitres;
  const room = cap - oldVol;
  if (sfv.remainingCount <= 0 || room <= EPSILON) {
    out.push(branch);
    return;
  }
  const origCount = sfv.remainingCount;
  const used = origCount === Number.POSITIVE_INFINITY ? alloc.count : Math.min(origCount, alloc.count);
  if (sfv.remainingCount !== Number.POSITIVE_INFINITY) {
    sfv.remainingCount -= used;
  }
  let rem = alloc.volumeMicrolitres;
  const fullTops = Math.min(used, Math.floor((rem + EPSILON) / room));
  if (fullTops > 0) {
    branch.pendingSfvAdds.push({
      item: sfv.item,
      liquid: sfv.liquid,
      volumeMicrolitres: cap,
      remainingCount: fullTops,
    });
    rem = Math.max(0, rem - fullTops * room);
  }
  const partialTops = rem > EPSILON && fullTops < used ? 1 : 0;
  const partialVol = oldVol + rem;
  if (partialTops > 0) {
    branch.pendingSfvAdds.push({
      item: sfv.item,
      liquid: sfv.liquid,
      volumeMicrolitres: partialVol,
      remainingCount: 1,
    });
  }
  const matchingDonorCount = countMatchingPoolSealedEmbeddedDonors(target.embeddedDonors, sfv.item, sfv.liquid, oldVol);
  const transitions: EmbeddedDonorFillTransition[] = [];
  if (fullTops > 0) {
    transitions.push({ copies: fullTops, nextFill: { liquid: sfv.liquid, volumeMicrolitres: cap, pourable: false } });
  }
  if (partialTops > 0) {
    transitions.push({
      copies: partialTops,
      nextFill: { liquid: sfv.liquid, volumeMicrolitres: partialVol, pourable: false },
    });
  }
  applyDonorTransitionsToOverflowBranches({
    branch,
    matches: (d) => {
      const vf = d.vesselFill;
      return Boolean(
        d.item === sfv.item &&
          vf &&
          !vf.pourable &&
          !vf.broken &&
          vf.liquid === sfv.liquid &&
          Math.abs(vf.volumeMicrolitres - oldVol) <= EPSILON,
      );
    },
    transitions,
    nonDonorCount: computePoolFreeNonDonorCount(origCount, matchingDonorCount),
    preferNonDonorFirst: true,
    out,
    onTruncated,
  });
};

const applyPoolNonPourOverflowAllocationBranches = (params: {
  readonly index: StaticReachabilityIndex;
  readonly branch: PoolOverflowBranchState;
  readonly alloc: ConcreteOverflowAllocation;
  readonly out: PoolOverflowBranchState[];
  readonly onTruncated?: (() => void) | undefined;
}): void => {
  const { index, branch, alloc, out, onTruncated } = params;
  const target = branch.pool;
  const vId = alloc.holderId.slice(8);
  const def = index.registry.items.get(vId);
  const cap = def?.vessel?.capacityMicrolitres ?? 0;
  if (cap <= EPSILON || alloc.count <= 0) {
    out.push(branch);
    return;
  }
  const pendingForItem = countPendingPoolSfvCopies(branch.pendingSfvAdds, vId);
  const freeAvailable = subtractInfiniteBounded(
    loosePoolServiceableNonSealedCopies(index, target, vId),
    pendingForItem,
  );
  const usable = usablePoolToolCopyCount(target, vId);
  const preSealed = countPoolSealedFilledCopies({ index, pool: target, def, itemId: vId, nonBurnableOnly: false });
  const consumesInfiniteEmptyCredit =
    !isPoolReplenishingServiceableEmptyVessel(index.registry, target.replenishing, vId) &&
    usable === Number.POSITIVE_INFINITY &&
    preSealed === Number.POSITIVE_INFINITY;
  const emptyDonorCount = countEmptyPoolEmbeddedDonors(target.embeddedDonors, vId);
  let rem = alloc.volumeMicrolitres;
  const fullCopies = Math.min(alloc.count, Math.floor((rem + EPSILON) / cap));
  if (fullCopies > 0) {
    addPoolSealedFilledVessel(target, {
      item: vId,
      liquid: alloc.liquid,
      volumeMicrolitres: cap,
      remainingCount: fullCopies,
    });
    rem = Math.max(0, rem - fullCopies * cap);
  }
  const partialCopies = rem > EPSILON && fullCopies < alloc.count ? 1 : 0;
  if (partialCopies > 0) {
    addPoolSealedFilledVessel(target, {
      item: vId,
      liquid: alloc.liquid,
      volumeMicrolitres: rem,
      remainingCount: 1,
    });
  }
  const usedCopies = fullCopies + partialCopies;
  if (consumesInfiniteEmptyCredit && usedCopies > 0) {
    debitPoolServiceableFreedSealedEmpty(target, vId, usedCopies);
  }
  const transitions: EmbeddedDonorFillTransition[] = [];
  if (fullCopies > 0) {
    transitions.push({
      copies: fullCopies,
      nextFill: { liquid: alloc.liquid, volumeMicrolitres: cap, pourable: false },
    });
  }
  if (partialCopies > 0) {
    transitions.push({
      copies: partialCopies,
      nextFill: { liquid: alloc.liquid, volumeMicrolitres: rem, pourable: false },
    });
  }
  applyDonorTransitionsToOverflowBranches({
    branch,
    matches: (d) => d.item === vId && d.vesselFill === undefined,
    transitions,
    nonDonorCount: computePoolFreeNonDonorCount(freeAvailable, emptyDonorCount),
    preferNonDonorFirst: true,
    out,
    onTruncated,
  });
};

const countLightBurnFireCycles = (allocations: readonly ConcreteOverflowAllocation[]): number => {
  let fireCycles = 0;
  const selfEmptiedFire = new Set<string>();
  for (const alloc of allocations) {
    if (alloc.volumeMicrolitres <= EPSILON) {
      continue;
    }
    if (alloc.holderId.startsWith('lightBurnFire:')) {
      fireCycles = addBoundedBinCount(fireCycles, alloc.count);
    } else if (alloc.holderId.startsWith('lightBurnSelfEmptyFire:')) {
      const vId = alloc.holderId.slice(23);
      fireCycles = addBoundedBinCount(fireCycles, alloc.count);
      if (!selfEmptiedFire.has(vId)) {
        selfEmptiedFire.add(vId);
        fireCycles = addBoundedBinCount(fireCycles, 1);
      }
    }
  }
  return fireCycles;
};

const groupRepairPartMinimums = (partRequirements: readonly ServicePartRequirement[]): Map<string, number[]> => {
  const byItem = new Map<string, number[]>();
  for (const req of partRequirements) {
    let list = byItem.get(req.item);
    if (!list) {
      list = [];
      byItem.set(req.item, list);
    }
    list.push(req.minCondition);
  }
  return byItem;
};

const maxOverflowRoomForLiquid = (holders: readonly ConcreteOverflowHolder[], liquid: string): number => {
  let maxRoom = 0;
  for (const h of holders) {
    if (h.capacity > EPSILON && h.count > 0 && (h.accepts === 'any' || h.accepts.includes(liquid))) {
      maxRoom = addBoundedLiquid(maxRoom, scalePoolLiquid(h.capacity, h.count));
    }
  }
  return maxRoom;
};

const addPreSpendIgniterCyclesForInput = (params: {
  readonly basePool: MutableFinitePool;
  readonly id: string;
  readonly def: ItemDef | undefined;
  readonly amount: number;
  readonly curExtra: number;
}): number => {
  const { basePool, id, def, amount, curExtra } = params;
  const cpc = igniterCyclesPerCopy(def);
  if (cpc <= 0) {
    return curExtra;
  }
  const raw = basePool.stock.get(id) ?? 0;
  if (raw === Number.POSITIVE_INFINITY || cpc === Number.POSITIVE_INFINITY) {
    return raw >= 1 ? Number.POSITIVE_INFINITY : curExtra;
  }
  const avail = Math.max(0, Math.floor(raw) * cpc - (basePool.usedIgniterCycles.get(id)?.used ?? 0));
  return addBoundedBinCount(curExtra, Math.min(avail, Math.floor(amount) * cpc));
};

const decrementExtraIgniterBudget = (def: ItemDef, maxBurned: number, remExtraIgniterCycles: number): number => {
  if (poolLightNeedsFirestarter(def) && maxBurned > 0 && Number.isFinite(remExtraIgniterCycles)) {
    return Math.max(0, remExtraIgniterCycles - maxBurned);
  }
  return remExtraIgniterCycles;
};

const syncPositiveMapKeys = (
  dst: Map<string, number>,
  from: ReadonlyMap<string, number>,
  keys: Iterable<string>,
  minThreshold = EPSILON,
): void => {
  for (const k of keys) {
    const v = from.get(k);
    if (v !== undefined && v > minThreshold) {
      dst.set(k, v);
    } else {
      dst.delete(k);
    }
  }
};

const mergeMaxPositiveNumberMap = (dst: Map<number, number>, src: ReadonlyMap<number, number>): void => {
  for (const [k, cnt] of src) {
    if (cnt > 0) {
      dst.set(k, Math.max(dst.get(k) ?? 0, cnt));
    }
  }
};

/**
 * Forward-only skill progression solver owned by one `runClosure`.
 * Keeps an immutable base pool of direct non-exclusive finite sources and a monotonic zero-cost repeatable floor,
 * solving each wave's merged relevance cones cleanly from `(repeatableFloor, basePool)` without greedy cross-unlock
 * resource commits. Applies practice through runtime `Character` rules, shares physical power generators/batteries,
 * liquids, individual consumable cells, exclusive placement/loot choices, surviving tools/targets, and atomic
 * embedded-liquid donors, and reports any role whose search hit its state budget without reaching its goal.
 */
export class SkillProgressionEngine {
  private readonly index: StaticReachabilityIndex;
  private readonly world: WorldSources;
  private readonly segments: readonly PowerPhaseSegment[];
  private readonly hasProgressionContent: boolean;
  private readonly templateChar: Character | undefined;
  private readonly repeatableFloor = new Map<string, number>();
  private readonly basePool: MutableFinitePool;
  private readonly vehiclePartKeysByItem: ReadonlyMap<string, readonly string[]>;
  private readonly vehicleLiquidKeysByLiquid: ReadonlyMap<
    string,
    readonly { readonly key: string; readonly volumeMicrolitres: number }[]
  >;
  private readonly winnerByRole = new Map<string, { readonly cone: RelevanceCone; readonly winner: SearchNode }>();
  private powerBindingTruncated = false;
  private readonly markPowerBindingTruncated = (): void => {
    this.powerBindingTruncated = true;
  };
  readonly unprovenRoles = new Set<string>();

  getRepeatableFloor(): ReadonlyMap<string, number> {
    return this.repeatableFloor;
  }

  constructor(index: StaticReachabilityIndex, world: WorldSources, startingSkills: ReadonlyMap<string, number>) {
    this.index = index;
    this.world = world;
    const { registry } = index;
    this.segments = buildPowerPhaseSegments(registry.dayCycle);
    const vehicleKeys = indexVehiclePeelKeys(index, world);
    this.vehiclePartKeysByItem = vehicleKeys.items;
    this.vehicleLiquidKeysByLiquid = vehicleKeys.liquids;
    this.hasProgressionContent = claimed(registry.skillProgression, 'progression') !== undefined;

    for (const [role, level] of startingSkills) {
      this.repeatableFloor.set(role, Math.max(SKILL_LEVEL_MIN, Math.min(SKILL_LEVEL_MAX, level)));
    }
    if (this.hasProgressionContent) {
      this.templateChar = this.makeCharacterAt(this.repeatableFloor);
    }
    this.basePool = this.initBasePool();
  }

  private makeCharacterAt(levels: ReadonlyMap<string, number>): Character {
    const char = new Character(this.index.registry);
    const bySkillId: Record<string, number> = {};
    for (const [role, level] of levels) {
      const provider = claimed(this.index.registry.skills, role);
      if (provider) {
        bySkillId[provider.id] = Math.max(bySkillId[provider.id] ?? 0, level);
      }
    }
    char.initializeProgression(bySkillId, []);
    return char;
  }

  private seedFurnitureStock(stock: Map<string, number>): void {
    const { index, world } = this;
    for (const [furnitureId, totalCount] of world.directPlacedFurnitureCounts) {
      const destCount = Math.min(totalCount, world.directDestructibleFurnitureCounts.get(furnitureId) ?? 0);
      const essCount = Math.max(0, totalCount - destCount);
      const remCount = Math.min(destCount, world.directRemovableFurnitureCounts.get(furnitureId) ?? 0);
      const fixedCount = Math.max(0, destCount - remCount);
      if (essCount > 0) {
        addStock(stock, `${FURN_ESS_PREFIX}${furnitureId}`, essCount);
      }
      if (remCount > 0) {
        addStock(stock, `${FURN_REM_PREFIX}${furnitureId}`, remCount);
      }
      if (fixedCount > 0) {
        addStock(stock, `${FURN_FIXED_PREFIX}${furnitureId}`, fixedCount);
      }
      if (destCount > 0) {
        creditPoolHousingSlots(index, stock, furnitureId, destCount);
      }
    }
  }

  private seedVehicleStock(stock: Map<string, number>): void {
    const { index, world } = this;
    for (const [vIdx, vehicle] of world.vehicles.entries()) {
      if (vehicle.count <= 0) {
        continue;
      }
      for (const fitting of cachedVehicleFittingPlan(index, vehicle)) {
        if (fitting.removable) {
          addStock(stock, `${VEHICLE_PREFIX}${vIdx}:${fitting.id}`, vehicle.count);
        }
      }
    }
  }

  private seedWorldControlTokens(stock: Map<string, number>): void {
    const { world } = this;
    for (const budget of world.lootRollBudgets.values()) {
      if (budget.initialRolls > 0) {
        addStock(stock, `${LOOT_PREFIX}${budget.id}`, budget.initialRolls);
      }
    }
    for (const group of world.placementChoiceGroups.values()) {
      if (group.root) {
        addStock(stock, `${CHOICE_PREFIX}${group.id}`, group.initialCount ?? 1);
      }
    }
    for (const [actorId, count] of world.directActorDamageCounts) {
      if (count > 0 && !world.replenishingActors.has(actorId)) {
        addStock(stock, `${ACTOR_DMG_PREFIX}${actorId}`, count);
      }
    }
  }

  private initWorldStock(): Map<string, number> {
    const { world } = this;
    const stock = new Map<string, number>();
    for (const [item, cap] of world.directFiniteItemCaps) {
      addStock(stock, item, cap);
    }
    this.seedFurnitureStock(stock);
    for (const blockId of world.directPlacedBlocks) {
      stock.set(`${BLOCK_PREFIX}${blockId}`, Number.POSITIVE_INFINITY);
    }
    for (const [boardingId, count] of world.directPlacedBoardingCounts) {
      addStock(stock, `${BOARDING_PREFIX}${boardingId}`, count);
    }
    this.seedVehicleStock(stock);
    this.seedWorldControlTokens(stock);
    return stock;
  }

  private initDamagedFurniturePool(): Map<string, DamagedFurnitureSlot[]> {
    const { index, world } = this;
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
    return damagedFurniture;
  }

  private initEmbeddedDonorsPool(): EmbeddedDonorPoolEntry[] {
    const embeddedDonors: EmbeddedDonorPoolEntry[] = [];
    for (const [item, donors] of this.world.directEmbeddedCraftedDonors) {
      for (const donor of donors) {
        if (donor.count > 0) {
          embeddedDonors.push({
            item,
            remainingCount: donor.count,
            liquids: donor.liquids,
            burnShare: donor.burnShare,
            ...(donor.vesselFill ? { vesselFill: { ...donor.vesselFill } } : {}),
          });
        }
      }
    }
    return embeddedDonors;
  }

  private initBrokenFilledVesselsPool(): BrokenFilledVesselPoolEntry[] {
    const brokenFilledVessels: BrokenFilledVesselPoolEntry[] = [];
    for (const entries of this.world.directBrokenFilledVessels.values()) {
      for (const entry of entries) {
        if (entry.count > 0 && entry.volumeMicrolitres > 0) {
          brokenFilledVessels.push({
            item: entry.item,
            liquid: entry.liquid,
            volumeMicrolitres: entry.volumeMicrolitres,
            remainingCount: entry.count,
          });
        }
      }
    }
    return brokenFilledVessels;
  }

  private initSealedFilledVesselsPool(): BrokenFilledVesselPoolEntry[] {
    const out: BrokenFilledVesselPoolEntry[] = [];
    for (const entries of this.world.directSealedFilledVessels.values()) {
      for (const entry of entries) {
        if (entry.count > 0 && entry.volumeMicrolitres > EPSILON) {
          out.push({
            item: entry.item,
            liquid: entry.liquid,
            volumeMicrolitres: entry.volumeMicrolitres,
            remainingCount: entry.count,
          });
        }
      }
    }
    return out;
  }

  private initConsumableCellsPool(): Map<string, ConsumableCellBin[]> {
    const { index, world } = this;
    const consumableCells = new Map<string, ConsumableCellBin[]>();
    for (const [itemId, bins] of world.directConsumableCellBins) {
      const keepZero =
        Boolean(index.registry.items.get(itemId)?.consumable?.rechargeable) || index.furnitureAcceptingPart.has(itemId);
      for (const bin of bins) {
        addConsumableCellBin({
          map: consumableCells,
          itemId,
          count: bin.count,
          charge: bin.charge,
          energyMicrojoules: bin.energyMicrojoules,
          condition: bin.condition,
          maxCondition: bin.maxCondition,
          maxInclusive: bin.maxInclusive,
          conditionSupport: bin.conditionSupport,
          keepZero,
        });
      }
    }
    return consumableCells;
  }

  private initDamagedItemsPool(): Map<string, DamagedItemSlot[]> {
    const damagedItems = new Map<string, DamagedItemSlot[]>();
    for (const [itemId, bins] of this.world.directDamagedItemBins) {
      for (const bin of bins) {
        addDamagedItemSlot(damagedItems, itemId, bin);
      }
    }
    return damagedItems;
  }

  private initBasePool(): MutableFinitePool {
    const { world } = this;
    const pourableLiquids = new Map<string, number>();
    for (const [liquid, vol] of world.directFinitePourableLiquidVolumeMicrolitres) {
      addStock(pourableLiquids, liquid, vol, MAX_LIQUID_STOCK);
    }
    const infinitePourableLiquids = new Set<string>(world.replenishingPourableLiquids);
    for (const [liquid, vol] of world.directPourableLiquidVolumeMicrolitres) {
      if (vol === Number.POSITIVE_INFINITY) {
        infinitePourableLiquids.add(liquid);
      }
    }
    const vehicleTankLiquids = new Map<string, number>();
    const sealedFilledVessels = this.initSealedFilledVesselsPool();
    const lockedDoorFurniture = copyPositiveCountMap(world.directPlacedLockedDoorFurnitureCounts);
    const lockedKeyedDoors = copyPositiveCountMap(world.directPlacedLockedKeyedDoorCounts);
    const unlockedKeyedDoors = copyPositiveCountMap(world.directPlacedUnlockedKeyedDoorCounts);
    const fixedKeyedDoorCaps = copyPositiveCountMap(world.directFixedKeyedDoorCounts);
    const extraEmptyVessels = copyPositiveCountMap(world.directEmptyVesselCounts);
    const extraServiceableEmptyVessels = copyPositiveCountMap(world.directServiceableEmptyVesselCounts);
    const liquids = new Map<string, number>();
    const consumableCells = this.initConsumableCellsPool();
    const damagedItems = this.initDamagedItemsPool();
    const pristineItems = projectConePristineItems(
      damagedItems,
      world.replenishingPristineItems,
      world.directPristineItemCaps,
    );
    const pool: MutableFinitePool = {
      stock: this.initWorldStock(),
      liquids,
      pourableLiquids,
      infinitePourableLiquids,
      vehicleTankLiquids,
      vehicleTankOverflow: [],
      openedVehicleTanks: new Map(),
      sealedFilledVessels,
      freedSealedEmpty: new Map(),
      extraEmptyVessels,
      extraServiceableEmptyVessels,
      drainedReplenishingLiquid: new Map(),
      usedIgniterCycles: new Map(),
      repairedBrokenFilled: new Set(),
      recoveredEmbeddedLiquids: new Set(),
      lockedDoorFurniture,
      lockedKeyedDoors,
      unlockedKeyedDoors,
      fixedKeyedDoorCaps,
      consumableCells,
      powerGenFuel: new Map(),
      powerBatWh: new Map(),
      repairedPowerNodes: new Set(),
      repairedGenFurniture: new Set(),
      genOverflowUsed: new Map(),
      committedChoiceCounts: new Map(),
      removedBlockers: new Map(),
      unlockedConditionals: new Map(),
      damagedItems,
      pristineItems,
      damagedFurniture: this.initDamagedFurniturePool(),
      damagedBlocks: new Map(),
      embeddedDonors: this.initEmbeddedDonorsPool(),
      brokenFilledVessels: this.initBrokenFilledVesselsPool(),
      learnedRecipes: new Set(),
      world,
      onTruncated: this.markPowerBindingTruncated,
    };
    for (let vIdx = 0; vIdx < world.vehicles.length; vIdx += 1) {
      const veh = world.vehicles[vIdx]!;
      if (veh.count <= 0) {
        continue;
      }
      creditPoolVehicleInitTankEntries({
        vIdx,
        plan: cachedVehicleFittingPlan(this.index, veh),
        count: veh.count,
        pool,
        syncLiquid: false,
      });
    }
    const allLiqs = new Set<string>([
      ...pourableLiquids.keys(),
      ...infinitePourableLiquids,
      ...vehicleTankLiquids.keys(),
    ]);
    for (const sfv of sealedFilledVessels) {
      allLiqs.add(sfv.liquid);
    }
    for (const liq of allLiqs) {
      syncPoolLiquidKey(pool, liq);
    }
    return pool;
  }

  private thresholdAt(level: number): number {
    return this.hasProgressionContent ? practiceForNextLevel(this.index.registry, level) : 10 * (level + 1);
  }

  private effectivePracticeGain(amount: number): number {
    if (!this.templateChar) {
      return amount;
    }
    return modified('practice.gain', amount, this.templateChar, {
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

  private computeRepeatableReachableLevel(role: string, curLevel: number, tier: number): number {
    const clampedTier = Math.min(SKILL_LEVEL_MAX, Math.max(SKILL_LEVEL_MIN, tier));
    if (curLevel >= clampedTier) {
      return curLevel;
    }
    const provider = claimed(this.index.registry.skills, role);
    if (!provider) {
      return curLevel;
    }
    const gain1 = this.effectivePracticeGain(1);
    if (gain1 <= EPSILON) {
      return curLevel;
    }
    if (!this.hasProgressionContent) {
      return clampedTier;
    }
    const char = this.makeCharacterAt(new Map([[role, curLevel]]));
    for (let guard = 0; guard < SKILL_LEVEL_MAX; guard += 1) {
      const lvl = char.skills[provider.id] ?? SKILL_LEVEL_MIN;
      if (lvl >= clampedTier) {
        break;
      }
      const rawNeeded = Math.ceil((this.thresholdAt(lvl) / gain1) * 1.01) + 1;
      char.awardPractice(provider.id, rawNeeded, clampedTier);
      this.flushWaitingRecoveryOn(char, provider.id);
      if ((char.skills[provider.id] ?? SKILL_LEVEL_MIN) <= lvl) {
        break;
      }
    }
    return char.skills[provider.id] ?? curLevel;
  }

  private hasUnconditionalItem(id: string, replenishingItems: ReadonlySet<string>): boolean {
    return replenishingItems.has(id) || (this.basePool.stock.get(id) ?? 0) >= 1;
  }

  private hasUnconditionalFitFirearmAttachment(replenishingItems: ReadonlySet<string>): boolean {
    return [...this.index.firearmsAcceptingAttachment.entries()].some(
      ([att, hosts]) =>
        this.hasUnconditionalItem(att, replenishingItems) &&
        hosts.some((g) => this.hasUnconditionalItem(g, replenishingItems)),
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
    readonly replenishingItems: ReadonlySet<string>;
    readonly raise: (role: string, tier: number) => void;
  }): void {
    const { role, guns, replenishingItems, raise } = params;
    const skill = claimed(this.index.registry.skills, role);
    if (!skill || guns.length === 0) {
      return;
    }
    const acts = skill.training?.activities;
    const raiseIfPositive = (
      act:
        | {
            readonly practice?: number | undefined;
            readonly practicePerSimSecond?: number | undefined;
            readonly tier?: number | undefined;
          }
        | undefined,
    ) => {
      if (hasPositiveActivityPractice(act)) {
        raise(role, act?.tier ?? SKILL_LEVEL_MAX);
      }
    };
    if (role === 'firearmsCombat') {
      raiseIfPositive(acts?.readying);
      raiseIfPositive(acts?.handling);
      if (this.hasUnconditionalFitFirearmAttachment(replenishingItems)) {
        raiseIfPositive(acts?.attachment);
      }
    } else {
      raiseIfPositive(acts?.acquisition);
      raiseIfPositive(acts?.ads);
    }
    if (this.hasReplenishingAmmoForGuns(guns, replenishingItems)) {
      raiseIfPositive(acts?.shot);
      if (this.world.hasActors) {
        raiseIfPositive(acts?.hit);
      }
    }
  }

  private bestUnconditionalWorkstationBonus(station: string, state: SkillClosureView): number {
    let bestBonus = -1;
    for (const fId of this.index.furnitureByWorkstation.get(station) ?? []) {
      const def = this.index.registry.furniture.get(fId);
      if (!def?.workstation || poolFurnitureCount(this.basePool, fId) < 1) {
        continue;
      }
      if (!isMachine(def) || hasUnconditionalInfiniteWitness(state, fId)) {
        bestBonus = Math.max(bestBonus, def.workstation.workFactorBonus);
      }
    }
    return bestBonus;
  }

  private isRecipeOperatingResourcesUnconditionallyInfinite(
    recipe: RecipeDef,
    state: SkillClosureView,
    replenishing: ReplenishingPool,
    skills: ReadonlyMap<string, number>,
  ): boolean {
    if (!heatAvailable(0)) {
      return false;
    }
    const bestBonus =
      typeof recipe.workstation === 'string' ? this.bestUnconditionalWorkstationBonus(recipe.workstation, state) : 0;
    if (bestBonus < 0) {
      return false;
    }
    const durationGameSeconds = recipeWorkDurationSeconds(this.index.registry, recipe, skills, bestBonus);
    return qualitiesSimultaneouslyRepeatable({
      index: this.index,
      qualities: recipe.qualities,
      durationGameSeconds,
      hasFreeStationQuality: (q, lvl) => this.hasUnconditionalInfiniteWorkstationQuality(q, lvl, state),
      hasToolItem: (itemId) =>
        usablePoolToolCopyCount(this.basePool, itemId) >= 1 ||
        (replenishing.items.has(itemId) &&
          (this.world.replenishingPristineItems.has(itemId) || !this.world.replenishingItems.has(itemId))),
      cellRepeatablePhysicalCap: (cId, drain) => {
        const cDef = this.index.registry.items.get(cId)?.consumable;
        if (!cDef || cDef.capacity < drain) {
          return 0;
        }
        if (
          replenishingCellCoversDrain({
            index: this.index,
            world: this.world,
            factoryFullCells: replenishing.factoryFullCells,
            cellId: cId,
            drain,
          })
        ) {
          return Number.POSITIVE_INFINITY;
        }
        const directCopies = this.basePool.stock.get(cId) ?? 0;
        if (directCopies < 1 || !cDef.rechargeable) {
          return 0;
        }
        const hasCharger = (this.index.chargersAcceptingCell.get(cId) ?? []).some(
          (ch) => poolFurnitureCount(this.basePool, ch) >= 1 && hasUnconditionalInfiniteWitness(state, ch),
        );
        return hasCharger ? directCopies : 0;
      },
    });
  }

  private hasUnconditionalInfiniteWorkstationQuality(quality: string, level: number, state: SkillClosureView): boolean {
    const { index } = this;
    for (const furnIds of index.furnitureByWorkstation.values()) {
      for (const fId of furnIds) {
        const def = index.registry.furniture.get(fId);
        if (
          def?.workstation &&
          (def.workstation.qualities[quality] ?? 0) >= level &&
          poolFurnitureCount(this.basePool, fId) >= 1 &&
          (!isMachine(def) || hasUnconditionalInfiniteWitness(state, fId))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private isRecipeZeroFiniteCostCandidate(
    recipe: RecipeDef,
    state: SkillClosureView,
    replenishing: ReplenishingPool,
  ): boolean {
    if (Object.keys(recipe.skills).length === 0) {
      return false;
    }
    const replPourable = replenishing.pourableLiquids ?? replenishing.liquids;
    const inputsReplenish = recipe.components.every((group) =>
      group.some((alt) =>
        'item' in alt
          ? isItemReplenishingAsSolidComponent(this.index.registry, replenishing, alt.item)
          : replPourable.has(alt.liquid),
      ),
    );
    if (!inputsReplenish) {
      return false;
    }
    if (
      !recipeOperatingResourcesReplenish({
        index: this.index,
        world: this.world,
        recipe,
        items: state.items,
        skills: state.skills,
        unpoweredWorkstations: state.unpoweredWorkstations,
        workstationBonuses: state.workstationBonuses,
        maxConsumableFill: state.maxConsumableFill,
        replenishingFactoryFullCells: replenishing.factoryFullCells,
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
        replenishingFactoryFullCells: replenishing.factoryFullCells,
        recipe,
      })
    );
  }

  private isUnconditionallyRepeatableAtFloor(
    recipe: RecipeDef,
    state: SkillClosureView,
    replenishing: ReplenishingPool,
  ): boolean {
    if (!this.isRecipeZeroFiniteCostCandidate(recipe, state, replenishing)) {
      return false;
    }
    if (
      !(
        recipeKnownAt(recipe, state.unconditionalNonSkillKnowledge, undefined, this.repeatableFloor) &&
        recipeSkillsMetAt(this.index.registry, recipe, this.repeatableFloor)
      )
    ) {
      return false;
    }
    if (
      isRepairRecipe(recipe) &&
      !(
        repairTargetPresentInPool(this.basePool, recipe) ||
        ('item' in recipe.result &&
          recipe.repair?.entity === undefined &&
          recipe.repair?.block === undefined &&
          replenishing.items.has(recipe.result.item))
      )
    ) {
      return false;
    }
    return this.isRecipeOperatingResourcesUnconditionallyInfinite(recipe, state, replenishing, this.repeatableFloor);
  }

  private collectNonRecipeRepeatableTiers(
    state: SkillClosureView,
    replenishingItems: ReadonlySet<string>,
    raise: (role: string, tier: number) => void,
  ): void {
    const { index, world } = this;
    const { registry } = index;
    const invAct = claimed(registry.skills, 'inventoryManagement')?.training?.activities?.handling;
    if (state.items.size > 0 && hasPositiveActivityPractice(invAct)) {
      raise('inventoryManagement', invAct?.tier ?? SKILL_LEVEL_MAX);
    }
    const meleeActs = claimed(registry.skills, 'meleeCombat')?.training?.activities;
    if ((world.hasActors || world.hasSolidWorld) && hasPositiveActivityPractice(meleeActs?.hit)) {
      raise('meleeCombat', meleeActs?.hit?.tier ?? SKILL_LEVEL_MAX);
    }
    if (world.hasHostileActors && hasPositiveActivityPractice(meleeActs?.block)) {
      raise('meleeCombat', meleeActs?.block?.tier ?? SKILL_LEVEL_MAX);
    }
    this.collectRepeatableFirearmTiers({
      role: 'firearmsCombat',
      guns: [...index.firearmCalibre.keys()].filter((g) => this.hasUnconditionalItem(g, replenishingItems)),
      replenishingItems,
      raise,
    });
    this.collectRepeatableFirearmTiers({
      role: 'longGunSteadiness',
      guns: [...index.longGuns].filter((g) => this.hasUnconditionalItem(g, replenishingItems)),
      replenishingItems,
      raise,
    });
  }

  private collectRecipeRepeatableTiers(params: {
    readonly state: SkillClosureView;
    readonly executableRecipes: readonly RecipeDef[];
    readonly replenishing: ReplenishingPool;
    readonly raise: (role: string, tier: number) => void;
  }): void {
    const { state, executableRecipes, replenishing, raise } = params;
    for (const recipe of executableRecipes) {
      if (!this.isUnconditionallyRepeatableAtFloor(recipe, state, replenishing)) {
        continue;
      }
      for (const award of recipeAwardsFor(this.index.registry, recipe)) {
        if (award.amount > 0) {
          raise(award.role, award.tier);
        }
      }
    }
  }

  private advanceRepeatableFloorFromTiers(repeatTiers: ReadonlyMap<string, number>): boolean {
    let changed = false;
    for (const [role, tier] of repeatTiers) {
      const cur = this.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN;
      const next = this.computeRepeatableReachableLevel(role, cur, tier);
      if (next > cur) {
        this.repeatableFloor.set(role, next);
        changed = true;
      }
    }
    return changed;
  }

  private applyRepeatableActivities(
    state: SkillClosureView,
    executableRecipes: readonly RecipeDef[],
    replenishing: ReplenishingPool,
  ): boolean {
    const { registry } = this.index;
    let anyRaised = false;
    let changed = true;
    while (changed) {
      const repeatTiers = new Map<string, number>();
      const raise = (role: string, tier: number) => {
        if (claimed(registry.skills, role)) {
          repeatTiers.set(role, Math.max(repeatTiers.get(role) ?? 0, Math.min(SKILL_LEVEL_MAX, tier)));
        }
      };
      this.collectNonRecipeRepeatableTiers(state, replenishing.items, raise);
      this.collectRecipeRepeatableTiers({ state, executableRecipes, replenishing, raise });
      changed = this.advanceRepeatableFloorFromTiers(repeatTiers);
      if (changed) {
        anyRaised = true;
      }
    }
    for (const [role, lvl] of this.repeatableFloor) {
      if (lvl > (state.skills.get(role) ?? SKILL_LEVEL_MIN)) {
        state.skills.set(role, lvl);
        anyRaised = true;
      }
    }
    return anyRaised;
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
    const floor = this.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN;
    const awards: PracticeAward[] = [];
    let maxTier = 0;
    if (shotP > 0 && floor < shotTier) {
      awards.push({ role, amount: shotP, tier: shotTier });
      maxTier = Math.max(maxTier, shotTier);
    }
    if (hitP > 0 && floor < hitTier) {
      awards.push({ role, amount: hitP, tier: hitTier });
      maxTier = Math.max(maxTier, hitTier);
    }
    return { awards, maxTier };
  }

  private dryFirearmTiersForRole(
    role: string,
  ): { readonly dryTier: number; readonly attTier: number; readonly shotHitTier: number } | undefined {
    const acts = claimed(this.index.registry.skills, role)?.training?.activities;
    if (!acts) {
      return undefined;
    }
    const baseActs = role === 'firearmsCombat' ? [acts.readying, acts.handling] : [acts.acquisition, acts.ads];
    const dryTier = baseActs.reduce((best, act) => Math.max(best, positiveActivityTier(act)), 0);
    const attTier = role === 'firearmsCombat' ? positiveActivityTier(acts.attachment) : 0;
    const shotTier = positiveActivityTier(acts.shot);
    const hitTier = this.world.hasActors ? positiveActivityTier(acts.hit) : 0;
    return { dryTier, attTier, shotHitTier: Math.max(shotTier, hitTier) };
  }

  private addConditionalDryFirearmForGun(params: {
    readonly role: string;
    readonly gun: string;
    readonly floor: number;
    readonly tiers: { readonly dryTier: number; readonly attTier: number; readonly shotHitTier: number };
    readonly state: SkillClosureView;
    readonly replenishingItems: ReadonlySet<string>;
    readonly ensureRole: (role: string) => { readonly cone: RelevanceCone; maxTier: number };
  }): void {
    const { role, gun, floor, tiers, state, replenishingItems, ensureRole } = params;
    const cal = this.index.firearmCalibre.get(gun);
    const hasReplenAmmo =
      cal !== undefined && (this.index.ammoByCalibre.get(cal) ?? []).some((a) => replenishingItems.has(a));
    const gunTier = Math.max(tiers.dryTier, hasReplenAmmo ? tiers.shotHitTier : 0);
    if (gunTier > floor && !this.hasUnconditionalItem(gun, replenishingItems)) {
      const entry = ensureRole(role);
      entry.maxTier = Math.max(entry.maxTier, gunTier);
      pushListEntry(entry.cone.conditionalDryFirearms, gun, { role, tier: gunTier });
    }
    if (tiers.attTier <= floor) {
      return;
    }
    const fittingAtts = [...this.index.firearmsAcceptingAttachment.entries()]
      .filter(([att, hosts]) => state.items.has(att) && hosts.includes(gun))
      .map(([att]) => att);
    if (fittingAtts.length > 0) {
      const entry = ensureRole(role);
      entry.maxTier = Math.max(entry.maxTier, tiers.attTier);
      pushListEntry(entry.cone.conditionalDryFirearms, gun, { role, tier: tiers.attTier, attachments: fittingAtts });
    }
  }

  private addConditionalDryFirearmCones(params: {
    readonly role: string;
    readonly guns: readonly string[];
    readonly state: SkillClosureView;
    readonly replenishingItems: ReadonlySet<string>;
    readonly ensureRole: (role: string) => { readonly cone: RelevanceCone; maxTier: number };
  }): void {
    const { role, guns, state, replenishingItems, ensureRole } = params;
    const tiers = this.dryFirearmTiersForRole(role);
    if (!tiers) {
      return;
    }
    const floor = this.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN;
    for (const gun of guns) {
      if (state.items.has(gun)) {
        this.addConditionalDryFirearmForGun({ role, gun, floor, tiers, state, replenishingItems, ensureRole });
      }
    }
  }

  private addFirearmRoleCones(params: {
    readonly role: string;
    readonly guns: readonly string[];
    readonly requireLongGun: boolean;
    readonly state: SkillClosureView;
    readonly replenishingItems: ReadonlySet<string>;
    readonly ensureRole: (role: string) => { readonly cone: RelevanceCone; maxTier: number };
  }): void {
    const { role, guns, requireLongGun, state, replenishingItems, ensureRole } = params;
    this.addConditionalDryFirearmCones({ role, guns, state, replenishingItems, ensureRole });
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
      let byRole = entry.cone.shotCalibres.get(cal);
      if (!byRole) {
        byRole = new Map();
        entry.cone.shotCalibres.set(cal, byRole);
      }
      byRole.set(role, { awards, requireLongGun });
    }
  }

  private mergeOverlappingCones(cones: readonly RelevanceCone[]): RelevanceCone[] {
    const merged: RelevanceCone[] = [];
    for (const cone of cones) {
      const colliding: number[] = [];
      for (let i = 0; i < merged.length; i += 1) {
        if (conesShareResource(merged[i]!, cone, this.repeatableFloor, this.index)) {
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

  private seedTrainingRecipeRoleCones(params: {
    readonly state: SkillClosureView;
    readonly executableRecipes: readonly RecipeDef[];
    readonly replenishing: ReplenishingPool;
    readonly ensureRole: (role: string) => { readonly cone: RelevanceCone; maxTier: number };
  }): void {
    const { state, executableRecipes, replenishing, ensureRole } = params;
    for (const recipe of executableRecipes) {
      const dynamicRepeatable = this.isRecipeZeroFiniteCostCandidate(recipe, state, replenishing);
      for (const award of recipeAwardsFor(this.index.registry, recipe)) {
        const tier = Math.min(SKILL_LEVEL_MAX, award.tier);
        const floor = this.repeatableFloor.get(award.role) ?? SKILL_LEVEL_MIN;
        if (award.amount > 0 && floor < tier) {
          const entry = ensureRole(award.role);
          entry.cone.trainingRecipes.add(recipe);
          if (dynamicRepeatable) {
            entry.cone.repeatableRecipes.add(recipe);
          }
          entry.maxTier = Math.max(entry.maxTier, tier);
        }
      }
    }
  }

  private buildRoleCones(
    state: SkillClosureView,
    executableRecipes: readonly RecipeDef[],
    replenishing: ReplenishingPool,
  ): RelevanceCone[] {
    const { index, world } = this;
    const rev = buildReverseSourceMaps(index, world, state, executableRecipes);
    const ctx: ConeBuildCtx = { index, world, state, executableRecipes, replenishing, ...rev };

    const perRole = new Map<string, { readonly cone: RelevanceCone; maxTier: number }>();
    const ensureRole = (role: string) => {
      let entry = perRole.get(role);
      if (!entry) {
        entry = { cone: emptyCone([role]), maxTier: 0 };
        perRole.set(role, entry);
      }
      return entry;
    };

    this.seedTrainingRecipeRoleCones({ state, executableRecipes, replenishing, ensureRole });
    if (claimed(index.registry.skills, 'firearmsCombat')) {
      this.addFirearmRoleCones({
        role: 'firearmsCombat',
        guns: [...index.firearmCalibre.keys()],
        requireLongGun: false,
        state,
        replenishingItems: replenishing.items,
        ensureRole,
      });
    }
    if (claimed(index.registry.skills, 'longGunSteadiness')) {
      this.addFirearmRoleCones({
        role: 'longGunSteadiness',
        guns: [...index.longGuns],
        requireLongGun: true,
        state,
        replenishingItems: replenishing.items,
        ensureRole,
      });
    }

    const cones: RelevanceCone[] = [];
    for (const [role, entry] of perRole) {
      const curState = state.skills.get(role) ?? SKILL_LEVEL_MIN;
      const goal = curState < entry.maxTier ? this.nextNeededLevelForRole(role, curState, entry.maxTier) : curState;
      entry.cone.goalLevels.set(role, Math.max(curState, goal));
      populateBackwardCone(ctx, entry.cone);
      cones.push(entry.cone);
    }
    return this.mergeOverlappingCones(cones);
  }

  private snapshotProgAtFloor(roles: readonly string[]): ProgSnapshot {
    const levels = new Map<string, number>();
    const practice = new Map<string, number>();
    for (const role of roles) {
      levels.set(role, this.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN);
      practice.set(role, 0);
    }
    const needsCharState =
      this.hasProgressionContent &&
      roles.some((r) => claimed(this.index.registry.skills, r)?.waitingRecovery !== undefined);
    return {
      levels,
      practice,
      ...(needsCharState ? { charState: this.makeCharacterAt(levels).snapshotState() } : {}),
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

  private stepProgRoleToTier(base: ProgSnapshot, role: string, tier: number, roles: readonly string[]): ProgSnapshot {
    const cur = base.levels.get(role) ?? SKILL_LEVEL_MIN;
    const next = this.computeRepeatableReachableLevel(role, cur, tier);
    if (next <= cur) {
      return base;
    }
    if (base.charState) {
      const gain1 = this.effectivePracticeGain(1);
      if (gain1 <= EPSILON) {
        return base;
      }
      let curSnap = base;
      for (let guard = 0; guard < SKILL_LEVEL_MAX; guard += 1) {
        const lvl = curSnap.levels.get(role) ?? SKILL_LEVEL_MIN;
        if (lvl >= next) {
          break;
        }
        const rawNeeded = Math.ceil((this.thresholdAt(lvl) / gain1) * 1.01) + 1;
        const stepped = this.stepProg(curSnap, [{ role, amount: rawNeeded, tier: next }], roles);
        if ((stepped.levels.get(role) ?? SKILL_LEVEL_MIN) <= lvl) {
          break;
        }
        curSnap = stepped;
      }
      return curSnap;
    }
    const nextLevels = new Map(base.levels);
    const nextPractice = new Map(base.practice);
    nextLevels.set(role, next);
    nextPractice.set(role, 0);
    return { levels: nextLevels, practice: nextPractice };
  }

  private hasInfinitePowerInPool(pool: MutableFinitePool, state: SkillClosureView, furnId: string): boolean {
    if (hasUnconditionalInfiniteWitness(state, furnId)) {
      return true;
    }
    return witnessesForFurniture(state, furnId).some(
      (w) =>
        w.maxCoverGameSeconds === Number.POSITIVE_INFINITY &&
        w.tankLiquids.length === 0 &&
        unrepairedPoolServiceNodes(pool, w).length === 0 &&
        isWitnessReadyInPool({ index: this.index, pool, witness: w, state }),
    );
  }

  private bestRepeatableWorkstationBonusInPool(
    station: string,
    pool: MutableFinitePool,
    state: SkillClosureView,
  ): number {
    let bestBonus = -1;
    for (const fId of this.index.furnitureByWorkstation.get(station) ?? []) {
      const def = this.index.registry.furniture.get(fId);
      if (!def?.workstation || poolFurnitureCount(pool, fId) < 1) {
        continue;
      }
      if (!isMachine(def) || this.hasInfinitePowerInPool(pool, state, fId)) {
        bestBonus = Math.max(bestBonus, def.workstation.workFactorBonus);
      }
    }
    return bestBonus;
  }

  private isDynamicRepeatableReadyInPool(params: {
    readonly recipe: RecipeDef;
    readonly pool: MutableFinitePool;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
  }): boolean {
    const { recipe, pool, state, skills } = params;
    if (isRepairRecipe(recipe) && !repairTargetPresentInPool(pool, recipe)) {
      return false;
    }
    const bestBonus =
      typeof recipe.workstation === 'string'
        ? this.bestRepeatableWorkstationBonusInPool(recipe.workstation, pool, state)
        : 0;
    if (bestBonus < 0) {
      return false;
    }
    const dur = recipeWorkDurationSeconds(this.index.registry, recipe, skills, bestBonus);
    return qualitiesSimultaneouslyRepeatable({
      index: this.index,
      qualities: recipe.qualities,
      durationGameSeconds: dur,
      hasFreeStationQuality: (q, lvl) =>
        this.hasRepeatableWorkstationQualityInPool({ quality: q, level: lvl, pool, state }),
      hasToolItem: (itemId) => usablePoolToolCopyCount(pool, itemId) >= 1,
      cellRepeatablePhysicalCap: (cId, drain) => {
        const cDef = this.index.registry.items.get(cId)?.consumable;
        if (!cDef || cDef.capacity < drain) {
          return 0;
        }
        const have = pool.stock.get(cId) ?? 0;
        if (have === Number.POSITIVE_INFINITY) {
          return Number.POSITIVE_INFINITY;
        }
        return cDef.rechargeable && have >= 1 && this.hasInfiniteChargerInPool(pool, state, cId) ? have : 0;
      },
    });
  }

  private hasRepeatableWorkstationQualityInPool(params: {
    readonly quality: string;
    readonly level: number;
    readonly pool: MutableFinitePool;
    readonly state: SkillClosureView;
  }): boolean {
    const { quality, level, pool, state } = params;
    const { index } = this;
    for (const furnIds of index.furnitureByWorkstation.values()) {
      for (const fId of furnIds) {
        const def = index.registry.furniture.get(fId);
        if (
          def?.workstation &&
          (def.workstation.qualities[quality] ?? 0) >= level &&
          poolFurnitureCount(pool, fId) >= 1 &&
          (!isMachine(def) || this.hasInfinitePowerInPool(pool, state, fId))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private applyDynamicRepeatableRecipeOnce(params: {
    readonly prog: ProgSnapshot;
    readonly recipe: RecipeDef;
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly mergedSkills: ReadonlyMap<string, number>;
  }): ProgSnapshot {
    const { recipe, pool, cone, state, mergedSkills } = params;
    if (
      !(
        recipeKnownAt(recipe, state.unconditionalNonSkillKnowledge, pool.learnedRecipes, mergedSkills) &&
        recipeSkillsMetAt(this.index.registry, recipe, mergedSkills) &&
        this.isDynamicRepeatableReadyInPool({ recipe, pool, state, skills: mergedSkills })
      )
    ) {
      return params.prog;
    }
    let cur = params.prog;
    for (const a of recipeAwardsFor(this.index.registry, recipe)) {
      if (a.amount > 0 && cone.roles.includes(a.role)) {
        cur = this.stepProgRoleToTier(cur, a.role, a.tier, cone.roles);
      }
    }
    return cur;
  }

  private applyConditionalDryFirearmsToProg(
    prog: ProgSnapshot,
    pool: MutableFinitePool,
    cone: RelevanceCone,
  ): ProgSnapshot {
    if (cone.conditionalDryFirearms.size === 0) {
      return prog;
    }
    let cur = prog;
    for (const [gun, entries] of cone.conditionalDryFirearms) {
      if ((pool.stock.get(gun) ?? 0) < 1) {
        continue;
      }
      for (const e of entries) {
        if (!cone.roles.includes(e.role)) {
          continue;
        }
        if (e.attachments && !e.attachments.some((att) => (pool.stock.get(att) ?? 0) >= 1)) {
          continue;
        }
        cur = this.stepProgRoleToTier(cur, e.role, e.tier, cone.roles);
      }
    }
    return cur;
  }

  private applyDynamicRepeatableRecipesToProg(params: {
    readonly prog: ProgSnapshot;
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
  }): ProgSnapshot {
    const { pool, cone, state } = params;
    let cur = this.applyConditionalDryFirearmsToProg(params.prog, pool, cone);
    if (cone.repeatableRecipes.size === 0) {
      return cur;
    }
    let changed = true;
    while (changed) {
      changed = false;
      const mergedSkills = new Map(this.repeatableFloor);
      for (const [role, lvl] of cur.levels) {
        mergedSkills.set(role, lvl);
      }
      for (const recipe of cone.repeatableRecipes) {
        const next = this.applyDynamicRepeatableRecipeOnce({ prog: cur, recipe, pool, cone, state, mergedSkills });
        if (next !== cur) {
          cur = next;
          changed = true;
        }
      }
    }
    return cur;
  }

  private nodePriority(
    prog: ProgSnapshot,
    cone: RelevanceCone,
    floorLevels: ReadonlyMap<string, number>,
    finiteCost: number,
  ): readonly [number, number, number] {
    let totalRaised = 0;
    let bestProgress = 0;
    for (const role of cone.roles) {
      const goal = cone.goalLevels.get(role) ?? SKILL_LEVEL_MAX;
      const base = floorLevels.get(role) ?? 0;
      const cur = Math.min(goal, prog.levels.get(role) ?? 0);
      totalRaised += Math.max(0, cur - base);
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

  private hasInfiniteChargerInPool(pool: MutableFinitePool, state: SkillClosureView, cellId: string): boolean {
    for (const ch of this.index.chargersAcceptingCell.get(cellId) ?? []) {
      if (poolFurnitureCount(pool, ch) < 1) {
        continue;
      }
      if (hasUnconditionalInfiniteWitness(state, ch)) {
        return true;
      }
      const hasReadyInfinite = witnessesForFurniture(state, ch).some(
        (w) =>
          w.maxCoverGameSeconds === Number.POSITIVE_INFINITY &&
          w.tankLiquids.length === 0 &&
          unrepairedPoolServiceNodes(pool, w).length === 0 &&
          isWitnessReadyInPool({ index: this.index, pool, witness: w, state }),
      );
      if (hasReadyInfinite) {
        return true;
      }
    }
    return false;
  }

  private foldSingleChoiceGroups(
    pool: MutableFinitePool,
    cone: RelevanceCone,
    prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>,
  ): boolean {
    let changed = false;
    for (const gId of cone.choiceGroups) {
      const key = `${CHOICE_PREFIX}${gId}`;
      const rem = pool.stock.get(key) ?? 0;
      if (rem < 1) {
        continue;
      }
      const group = this.world.placementChoiceGroups.get(gId);
      const eligible = (prunedGroups.get(gId) ?? []).filter(
        (pv) => choiceVariantRemainingCap(pool, group, pv.variantIdx) >= 1,
      );
      if (eligible.length <= 1) {
        pool.stock.delete(key);
        if (eligible.length === 1) {
          const only = eligible[0]!;
          const take = Math.min(rem, choiceVariantRemainingCap(pool, group, only.variantIdx));
          applyVariantDeltaToPool({
            index: this.index,
            world: this.world,
            pool,
            groupId: gId,
            variantIdx: only.variantIdx,
            variant: only.variant,
            count: take,
            cone,
          });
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
  ): boolean {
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
          applyLootOptionToPool({ index: this.index, world: this.world, pool, option: opts[0]!, rolls, cone });
        }
        changed = true;
      }
    }
    return changed;
  }

  private topUpInfiniteChargedCells(pool: MutableFinitePool, cone: RelevanceCone, state: SkillClosureView): boolean {
    let changed = false;
    for (const cId of cone.consumables) {
      const cDef = this.index.registry.items.get(cId);
      const count = pool.stock.get(cId) ?? 0;
      if (!(cDef?.consumable?.rechargeable && count >= 1 && this.hasInfiniteChargerInPool(pool, state, cId))) {
        continue;
      }
      const { capacity, rechargeable } = cDef.consumable;
      const capEnergy = capacity * rechargeable.microjoulesPerCharge;
      const bins = pool.consumableCells.get(cId) ?? [];
      const nextBins = topUpPoolCellBinsPreservingCondition(bins, count, capacity, capEnergy);
      if (!poolCellBinsEqual(bins, nextBins)) {
        pool.consumableCells.set(cId, nextBins);
        changed = true;
      }
    }
    return changed;
  }

  private recordLearnedBooksInPool(pool: MutableFinitePool, cone: RelevanceCone): boolean {
    if (cone.conditionalBookRecipes.size === 0) {
      return false;
    }
    let changed = false;
    for (const [rId, books] of cone.conditionalBookRecipes) {
      if (pool.learnedRecipes.has(rId)) {
        continue;
      }
      if (books.some((b) => (pool.stock.get(b) ?? 0) >= 1)) {
        pool.learnedRecipes.add(rId);
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Lossless deterministic reduction on a search state:
   * - folds choice groups and loot budgets with 0 or 1 non-dominated relevant options;
   * - unlocks newly-unblocked conditional furniture removals;
   * - records newly-held conditional teaching books;
   * - tops up existing rechargeable cells (preserving exact physical count) when an infinite charger is active.
   */
  private normalizeSearchPool(params: {
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
  }): void {
    const { pool, cone, state, prunedBudgets, prunedGroups } = params;
    let changed = true;
    while (changed) {
      changed = this.recordLearnedBooksInPool(pool, cone);
      changed = this.foldSingleChoiceGroups(pool, cone, prunedGroups) || changed;
      changed = this.foldSingleLootBudgets(pool, cone, prunedBudgets) || changed;
      changed = this.syncPoolUnlockedConditionals(pool, cone) || changed;
      changed = this.topUpInfiniteChargedCells(pool, cone, state) || changed;
    }
  }

  private addRecipeCellThresholds(
    recipe: RecipeDef,
    cellId: string,
    skills: ReadonlyMap<string, number>,
    addTarget: (drain: number) => void,
  ): void {
    const { registry } = this.index;
    const dur = recipeWorkDurationSeconds(registry, recipe, skills, 0);
    for (const q of Object.keys(recipe.qualities)) {
      for (const entry of this.index.itemsByQuality.get(q) ?? []) {
        const slot = registry.items.get(entry.item)?.consumableSlot;
        if (slot?.accepts.includes(cellId)) {
          addTarget(slot.drainPerGameHour * dur);
        }
      }
    }
  }

  private collectNeededCellThresholds(params: {
    readonly cone: RelevanceCone;
    readonly cellId: string;
    readonly startCharge: number;
    readonly capacity: number;
    readonly skills: ReadonlyMap<string, number>;
  }): number[] {
    const { cone, cellId, startCharge, capacity, skills } = params;
    const { registry } = this.index;
    const mpc = registry.items.get(cellId)?.consumable?.rechargeable?.microjoulesPerCharge;
    const targets = new Set<number>([capacity]);
    const addTarget = (drain: number) => {
      const adjusted = mpc === undefined ? drain : Math.min(capacity, Math.ceil(drain * mpc) / mpc);
      if (adjusted > startCharge && adjusted < capacity) {
        targets.add(adjusted);
      }
    };
    for (const recipe of cone.recipes) {
      this.addRecipeCellThresholds(recipe, cellId, skills, addTarget);
    }
    for (const entry of this.index.cutToolBlowItems) {
      if (!cone.items.has(entry.item)) {
        continue;
      }
      const def = registry.items.get(entry.item);
      if (def?.consumableSlot?.accepts.includes(cellId)) {
        addTarget(cutToolStrikeFuel(registry, def));
      }
    }
    return [...targets].sort((a, b) => a - b);
  }

  private emitZeroResourceChargerRepair(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cellId: string;
    readonly fromCharge: number;
    readonly fromEnergyMicrojoules?: number | undefined;
    readonly condition?: number | undefined;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
    readonly capacity: number;
    readonly unrepaired: readonly PowerWitnessServiceNode[];
    readonly svcKey: string;
    readonly seen: Set<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const {
      pool,
      prog,
      cellId,
      fromCharge,
      fromEnergyMicrojoules,
      condition,
      maxCondition,
      maxInclusive,
      conditionSupport,
      capacity,
      unrepaired,
      svcKey,
      seen,
      pushChild,
    } = params;
    const capEnergy = batteryCapacityMicrojoules(this.index.registry, cellId);
    const repaired =
      unrepaired.length === 0
        ? [{ pool: cloneFinitePool(pool), spentCellBins: [] }]
        : applyWitnessServiceRepairToPoolBranches(
            this.index.registry,
            pool,
            unrepaired,
            this.markPowerBindingTruncated,
          );
    for (const br of repaired) {
      const spentKey = [...br.spentCellBins].sort(compareCodeUnits).join(',');
      const key = `${capEnergy === undefined ? formatCondNum(capacity) : `e${capEnergy}`}|inf|${svcKey}|${spentKey}`;
      if (seen.has(key)) {
        continue;
      }
      if (
        replaceCellCharge({
          pool: br.pool,
          itemId: cellId,
          fromCharge,
          toCharge: capacity,
          fromEnergyMicrojoules,
          toEnergyMicrojoules: capEnergy,
          condition,
          maxCondition,
          maxInclusive,
          conditionSupport,
          keepZero: true,
        })
      ) {
        seen.add(key);
        pushChild({ nextProg: prog, nextPool: br.pool, costDelta: 0.25 });
      }
    }
  }

  private computePoolChargedCellOutcome(params: {
    readonly chargerId: string;
    readonly cellId: string;
    readonly fromCharge: number;
    readonly fromEnergyMicrojoules?: number | undefined;
    readonly capacity: number;
    readonly achievedGameSeconds: number;
  }): { readonly nextCharge: number; readonly toEnergyMicrojoules?: number | undefined } | undefined {
    const { chargerId, cellId, fromCharge, fromEnergyMicrojoules, capacity, achievedGameSeconds } = params;
    const mpc = this.index.registry.items.get(cellId)?.consumable?.rechargeable?.microjoulesPerCharge;
    const capEnergy = mpc === undefined ? undefined : capacity * mpc;
    if (capEnergy !== undefined && mpc !== undefined) {
      const baseEnergy = fromEnergyMicrojoules ?? quantizeBatteryMicrojoules(this.index.registry, cellId, fromCharge)!;
      const addedEnergy = chargerAddedMicrojoules(this.index.registry, chargerId, cellId, achievedGameSeconds);
      const toEnergyMicrojoules = Math.min(capEnergy, baseEnergy + addedEnergy);
      if (toEnergyMicrojoules <= baseEnergy) {
        return undefined;
      }
      return { nextCharge: toEnergyMicrojoules / mpc, toEnergyMicrojoules };
    }
    const nextCharge = Math.min(
      capacity,
      fromCharge + chargerAddedChargeUnits(this.index.registry, chargerId, cellId, achievedGameSeconds),
    );
    return nextCharge <= fromCharge ? undefined : { nextCharge };
  }

  private emitSingleChargerRunResult(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly chargerId: string;
    readonly cellId: string;
    readonly fromCharge: number;
    readonly fromEnergyMicrojoules?: number | undefined;
    readonly condition?: number | undefined;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
    readonly capacity: number;
    readonly unrepaired: readonly PowerWitnessServiceNode[];
    readonly svcKey: string;
    readonly res: PowerWitnessRunResult;
    readonly prevTransferableLiquids: ReadonlyMap<string, number>;
    readonly seen: Set<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const {
      pool,
      prog,
      chargerId,
      cellId,
      fromCharge,
      fromEnergyMicrojoules,
      condition,
      maxCondition,
      maxInclusive,
      conditionSupport,
      capacity,
      unrepaired,
      svcKey,
      res,
      prevTransferableLiquids,
      seen,
      pushChild,
    } = params;
    if (res.achievedGameSeconds <= EPSILON) {
      return;
    }
    const outcome = this.computePoolChargedCellOutcome({
      chargerId,
      cellId,
      fromCharge,
      fromEnergyMicrojoules,
      capacity,
      achievedGameSeconds: res.achievedGameSeconds,
    });
    if (!outcome) {
      return;
    }
    const { nextCharge, toEnergyMicrojoules } = outcome;
    const repaired =
      unrepaired.length === 0
        ? [{ pool: cloneFinitePool(pool), spentCellBins: [] }]
        : applyWitnessServiceRepairToPoolBranches(
            this.index.registry,
            pool,
            unrepaired,
            this.markPowerBindingTruncated,
          );
    for (const br of repaired) {
      const spentKey = [...br.spentCellBins].sort(compareCodeUnits).join(',');
      const key = `${toEnergyMicrojoules === undefined ? formatCondNum(nextCharge) : `e${toEnergyMicrojoules}`}|${powerRunResidualKey(res)}|${svcKey}|${spentKey}`;
      if (seen.has(key)) {
        continue;
      }
      applyPowerRunResultToPool(this.index, br.pool, res, prevTransferableLiquids);
      if (
        replaceCellCharge({
          pool: br.pool,
          itemId: cellId,
          fromCharge,
          toCharge: nextCharge,
          fromEnergyMicrojoules,
          toEnergyMicrojoules,
          condition,
          maxCondition,
          maxInclusive,
          conditionSupport,
          keepZero: true,
        })
      ) {
        seen.add(key);
        pushChild({ nextProg: prog, nextPool: br.pool, costDelta: 0.25 });
      }
    }
  }

  private expandChargerWitnessForCellTargets(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly chargerId: string;
    readonly rate: number;
    readonly witness: PowerGridWitness;
    readonly cellId: string;
    readonly fromCharge: number;
    readonly fromEnergyMicrojoules?: number | undefined;
    readonly condition?: number | undefined;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
    readonly capacity: number;
    readonly targetCharges: readonly number[];
    readonly seen: Set<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const {
      pool,
      prog,
      chargerId,
      rate,
      witness,
      cellId,
      fromCharge,
      fromEnergyMicrojoules,
      condition,
      maxCondition,
      maxInclusive,
      conditionSupport,
      capacity,
      targetCharges,
      seen,
      pushChild,
    } = params;
    const unrepaired = unrepairedPoolServiceNodes(pool, witness);
    const svcKey = unrepaired
      .map((sn) => `${sn.nodeId}:${sn.parts.join('+')}`)
      .sort(compareCodeUnits)
      .join(';');
    if (witness.isZeroPowerResourceInfinite) {
      this.emitZeroResourceChargerRepair({
        pool,
        prog,
        cellId,
        fromCharge,
        fromEnergyMicrojoules,
        condition,
        maxCondition,
        maxInclusive,
        conditionSupport,
        capacity,
        unrepaired,
        svcKey,
        seen,
        pushChild,
      });
      return;
    }
    const mpc = this.index.registry.items.get(cellId)?.consumable?.rechargeable?.microjoulesPerCharge;
    const startCharge =
      mpc === undefined
        ? fromCharge
        : (fromEnergyMicrojoules ?? quantizeBatteryMicrojoules(this.index.registry, cellId, fromCharge)!) / mpc;
    const prevTransferableLiquids = extractTransferablePoolLiquidMap(this.index, pool);
    for (const targetCharge of targetCharges) {
      const { results: resultsForWitness, truncated } = simulatePowerWitnessAlternativesForDuration({
        witness,
        durationGameSeconds: (targetCharge - startCharge) / rate,
        segments: this.segments,
        genOwnFuelLitres: pool.powerGenFuel,
        batteryStoredWh: pool.powerBatWh,
        liquidVolumeMicrolitres: prevTransferableLiquids,
        allowPartial: true,
      });
      if (truncated) {
        this.powerBindingTruncated = true;
      }
      for (const res of resultsForWitness) {
        this.emitSingleChargerRunResult({
          pool,
          prog,
          chargerId,
          cellId,
          fromCharge,
          fromEnergyMicrojoules,
          condition,
          maxCondition,
          maxInclusive,
          conditionSupport,
          capacity,
          unrepaired,
          svcKey,
          res,
          prevTransferableLiquids,
          seen,
          pushChild,
        });
      }
    }
  }

  private expandChargersForCellBin(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly cellId: string;
    readonly fromCharge: number;
    readonly fromEnergyMicrojoules?: number | undefined;
    readonly condition?: number | undefined;
    readonly maxCondition?: number | undefined;
    readonly maxInclusive?: boolean | undefined;
    readonly conditionSupport?: ConditionSupport | undefined;
    readonly capacity: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const {
      pool,
      prog,
      cone,
      state,
      skills,
      cellId,
      fromCharge,
      fromEnergyMicrojoules,
      condition,
      maxCondition,
      maxInclusive,
      conditionSupport,
      capacity,
      pushChild,
    } = params;
    const { index } = this;
    const mpc = index.registry.items.get(cellId)?.consumable?.rechargeable?.microjoulesPerCharge;
    const startCharge =
      mpc === undefined
        ? fromCharge
        : (fromEnergyMicrojoules ?? quantizeBatteryMicrojoules(index.registry, cellId, fromCharge)!) / mpc;
    const targetCharges = this.collectNeededCellThresholds({ cone, cellId, startCharge, capacity, skills });
    const seen = new Set<string>();
    for (const ch of index.chargersAcceptingCell.get(cellId) ?? []) {
      const rate = chargerAddedChargeUnits(index.registry, ch, cellId, 1);
      if (rate <= EPSILON || poolFurnitureCount(pool, ch) < 1 || hasUnconditionalInfiniteWitness(state, ch)) {
        continue;
      }
      for (const witness of witnessesForFurniture(state, ch)) {
        if (witness.isUnconditionalInfinite || !isWitnessReadyInPool({ index, pool, witness, state, skills })) {
          continue;
        }
        this.expandChargerWitnessForCellTargets({
          pool,
          prog,
          chargerId: ch,
          rate,
          witness,
          cellId,
          fromCharge,
          fromEnergyMicrojoules,
          condition,
          maxCondition,
          maxInclusive,
          conditionSupport,
          capacity,
          targetCharges,
          seen,
          pushChild,
        });
      }
    }
  }

  private expandFiniteChargerTransitions(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, skills, pushChild } = params;
    for (const cId of cone.consumables) {
      const cDef = this.index.registry.items.get(cId);
      if (!cDef?.consumable?.rechargeable) {
        continue;
      }
      const { capacity } = cDef.consumable;
      const capEnergy = capacity * cDef.consumable.rechargeable.microjoulesPerCharge;
      for (const bin of pool.consumableCells.get(cId) ?? []) {
        const currentEnergy =
          bin.energyMicrojoules ?? quantizeBatteryMicrojoules(this.index.registry, cId, bin.charge)!;
        if (bin.count >= 1 && currentEnergy < capEnergy) {
          this.expandChargersForCellBin({
            pool,
            prog,
            cone,
            state,
            skills,
            cellId: cId,
            fromCharge: bin.charge,
            fromEnergyMicrojoules: bin.energyMicrojoules,
            condition: bin.condition,
            maxCondition: bin.maxCondition,
            maxInclusive: bin.maxInclusive,
            conditionSupport: bin.conditionSupport,
            capacity,
            pushChild,
          });
        }
      }
    }
  }

  private eligibleShotAwardsForCalibre(cone: RelevanceCone, calibre: string, hasLongGun: boolean): PracticeAward[] {
    const byRole = cone.shotCalibres.get(calibre);
    if (!byRole) {
      return [];
    }
    const awards: PracticeAward[] = [];
    for (const entry of byRole.values()) {
      if (!entry.requireLongGun || hasLongGun) {
        awards.push(...entry.awards);
      }
    }
    return awards;
  }

  private findStartItemConditionAtCeiling(
    pool: MutableFinitePool,
    itemId: string,
    ceiling: number,
  ): { readonly startCond: number; readonly atCeiling: DamagedItemSlot | undefined } | undefined {
    const existingSlots = pool.damagedItems.get(itemId) ?? [];
    const atCeiling = existingSlots.find(
      (s) => s.count > 0 && s.condition >= ceiling - EPSILON && s.condition < 1 - EPSILON,
    );
    if (atCeiling) {
      return { startCond: atCeiling.condition, atCeiling };
    }
    const hasPristine =
      explicitPoolPristineCount(pool.stock.get(itemId) ?? 0, existingSlots, pool.pristineItems, itemId) >= 1;
    return hasPristine ? { startCond: 1, atCeiling: undefined } : undefined;
  }

  private decrementDamagedItemSlot(pool: MutableFinitePool, itemId: string, condition: number): void {
    const clonedSlot = (pool.damagedItems.get(itemId) ?? []).find((s) => s.count > 0 && s.condition === condition);
    if (clonedSlot) {
      clonedSlot.count -= 1;
    }
  }

  private findStartTargetDamageAtFloor<T extends { readonly count: number; readonly damage: number }>(
    existing: readonly T[],
    repairFloor: number,
    hasPristine: boolean,
  ): { readonly startDamage: number; readonly atFloor: T | undefined } | undefined {
    const atFloor = existing.find((s) => s.count > 0 && s.damage > EPSILON && s.damage <= repairFloor + EPSILON);
    if (atFloor) {
      return { startDamage: atFloor.damage, atFloor };
    }
    return hasPristine ? { startDamage: 0, atFloor: undefined } : undefined;
  }

  private decrementDamagedTargetSlot(
    slots: readonly { count: number; readonly damage: number }[] | undefined,
    damage: number,
  ): void {
    const clonedSlot = (slots ?? []).find((s) => s.count > 0 && Math.abs(s.damage - damage) <= EPSILON);
    if (clonedSlot) {
      clonedSlot.count -= 1;
    }
  }

  private isSharedNonShotAmmoInCone(cone: RelevanceCone, ammo: string): boolean {
    const def = this.index.registry.items.get(ammo);
    if (def?.disassembly || def?.salvage || def?.unpack || def?.serving?.empty || def?.tool) {
      return true;
    }
    for (const r of cone.recipes) {
      if (r.components.some((g) => g.some((a) => 'item' in a && a.item === ammo))) {
        return true;
      }
      for (const q of Object.keys(r.qualities)) {
        if ((this.index.itemsByQuality.get(q) ?? []).some((e) => e.item === ammo)) {
          return true;
        }
      }
    }
    return false;
  }

  private emitAttachmentAmmoAllocation(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly itemId: string;
    readonly cal: string;
    readonly spentCase: string;
    readonly isLongGun: boolean;
    readonly allocation: readonly { readonly ammo: string; readonly count: number }[];
    readonly totalShots: number;
    readonly nextCond: number;
    readonly atCeiling: DamagedItemSlot | undefined;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const {
      pool,
      prog,
      cone,
      itemId,
      cal,
      spentCase,
      isLongGun,
      allocation,
      totalShots,
      nextCond,
      atCeiling,
      pushChild,
    } = params;
    let branches: MutableFinitePool[] = [cloneFinitePool(pool)];
    for (const { ammo, count } of allocation) {
      if (count <= 0) {
        continue;
      }
      branches = expandPoolSolidSpendDonorDrops({
        pools: branches,
        itemId: ammo,
        amount: count,
        onTruncated: this.markPowerBindingTruncated,
      });
      branches = branches.filter((br) => spendPoolItem(br, ammo, count));
      if (branches.length === 0) {
        return;
      }
    }
    const rawAwards = this.eligibleShotAwardsForCalibre(cone, cal, isLongGun);
    const scaled = rawAwards.map((a) => ({ ...a, amount: a.amount * totalShots }));
    const nextProg = scaled.length > 0 ? this.stepProg(prog, scaled, cone.roles) : prog;
    for (const nextPool of branches) {
      creditItemToPool({ index: this.index, pool: nextPool, itemId: spentCase, count: totalShots, cone });
      if (atCeiling) {
        this.decrementDamagedItemSlot(nextPool, itemId, atCeiling.condition);
      } else if (!spendPoolPristineIfTracked(nextPool, itemId, 1)) {
        continue;
      }
      addDamagedItemSlot(nextPool.damagedItems, itemId, { count: 1, condition: nextCond });
      pushChild({ nextProg, nextPool, costDelta: totalShots });
    }
  }

  private recordSharedAmmoLeaf(params: {
    readonly entry: { readonly ammo: string; readonly have: number };
    readonly left: number;
    readonly cap: number;
    readonly cur: readonly { readonly ammo: string; readonly count: number }[];
    readonly out: { readonly ammo: string; readonly count: number }[][];
  }): boolean {
    const { entry, left, cap, cur, out } = params;
    if (left < 0 || left > entry.have) {
      return false;
    }
    if (out.length >= cap) {
      return true;
    }
    out.push(left > 0 ? [...cur, { ammo: entry.ammo, count: left }] : [...cur]);
    return false;
  }

  private searchSharedAmmoAllocations(params: {
    readonly shared: readonly { readonly ammo: string; readonly have: number }[];
    readonly suffixCap: readonly number[];
    readonly cap: number;
    readonly cur: { readonly ammo: string; readonly count: number }[];
    readonly out: { readonly ammo: string; readonly count: number }[][];
    readonly idx: number;
    readonly left: number;
  }): boolean {
    const { shared, suffixCap, cap, cur, out, idx, left } = params;
    if (idx === shared.length - 1) {
      return this.recordSharedAmmoLeaf({ entry: shared[idx]!, left, cap, cur, out });
    }
    const lo = Math.max(0, left - suffixCap[idx + 1]!);
    const hi = Math.min(shared[idx]!.have, left);
    for (let take = hi; take >= lo; take -= 1) {
      if (take > 0) {
        cur.push({ ammo: shared[idx]!.ammo, count: take });
      }
      const overflowed = this.searchSharedAmmoAllocations({ ...params, idx: idx + 1, left: left - take });
      if (take > 0) {
        cur.pop();
      }
      if (overflowed) {
        return true;
      }
    }
    return false;
  }

  private enumerateSharedAmmoAllocations(
    shared: readonly { readonly ammo: string; readonly have: number }[],
    need: number,
    cap: number,
  ): { readonly ammo: string; readonly count: number }[][] | undefined {
    const n = shared.length;
    const suffixCap = new Array<number>(n + 1).fill(0);
    for (let i = n - 1; i >= 0; i -= 1) {
      suffixCap[i] = suffixCap[i + 1]! + Math.min(shared[i]!.have, need);
    }
    if (suffixCap[0]! < need) {
      return [];
    }
    const out: { readonly ammo: string; readonly count: number }[][] = [];
    const cur: { readonly ammo: string; readonly count: number }[] = [];
    const overflow = this.searchSharedAmmoAllocations({ shared, suffixCap, cap, cur, out, idx: 0, left: need });
    return overflow ? undefined : out;
  }

  private collectFiniteCalibreAmmo(
    pool: MutableFinitePool,
    cal: string,
    replenishingItems: ReadonlySet<string>,
  ): { readonly available: { readonly ammo: string; readonly have: number }[]; readonly totalAvail: number } {
    const available: { readonly ammo: string; readonly have: number }[] = [];
    let totalAvail = 0;
    for (const ammo of this.index.ammoByCalibre.get(cal) ?? []) {
      const have = pool.stock.get(ammo) ?? 0;
      if (!replenishingItems.has(ammo) && have >= 1) {
        available.push({ ammo, have });
        totalAvail =
          totalAvail === Number.POSITIVE_INFINITY || have === Number.POSITIVE_INFINITY
            ? Number.POSITIVE_INFINITY
            : totalAvail + have;
      }
    }
    return { available, totalAvail };
  }

  private partitionAndTakeShotOnlyAmmo(
    cone: RelevanceCone,
    available: readonly { readonly ammo: string; readonly have: number }[],
    kMin: number,
  ): {
    readonly prefixAlloc: { readonly ammo: string; readonly count: number }[];
    readonly shared: { readonly ammo: string; readonly have: number }[];
    readonly remaining: number;
  } {
    const shotOnly: { readonly ammo: string; readonly have: number }[] = [];
    const shared: { readonly ammo: string; readonly have: number }[] = [];
    for (const entry of available) {
      if (this.isSharedNonShotAmmoInCone(cone, entry.ammo)) {
        shared.push(entry);
      } else {
        shotOnly.push(entry);
      }
    }
    const prefixAlloc: { readonly ammo: string; readonly count: number }[] = [];
    let remaining = kMin;
    for (const entry of shotOnly) {
      if (remaining <= 0) {
        break;
      }
      const take = Math.min(remaining, entry.have);
      prefixAlloc.push({ ammo: entry.ammo, count: take });
      remaining -= take;
    }
    return { prefixAlloc, shared, remaining };
  }

  private emitSingleShotAttachmentSteps(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly itemId: string;
    readonly cal: string;
    readonly isLongGun: boolean;
    readonly spentCase: string;
    readonly startCond: number;
    readonly wearPerShot: number;
    readonly atCeiling: DamagedItemSlot | undefined;
    readonly available: readonly { readonly ammo: string; readonly have: number }[];
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const stepCond = params.startCond - params.wearPerShot;
    if (stepCond <= EPSILON) {
      return;
    }
    for (const { ammo } of params.available) {
      this.emitAttachmentAmmoAllocation({
        ...params,
        allocation: [{ ammo, count: 1 }],
        totalShots: 1,
        nextCond: stepCond,
      });
    }
  }

  private emitFiniteAttachmentWearForCalibre(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly itemId: string;
    readonly cal: string;
    readonly isLongGun: boolean;
    readonly startCond: number;
    readonly wearPerShot: number;
    readonly kMin: number;
    readonly nextCond: number;
    readonly atCeiling: DamagedItemSlot | undefined;
    readonly replenishingItems: ReadonlySet<string>;
    readonly seenCalAmmo: Set<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, cone, cal, isLongGun, kMin, nextCond, replenishingItems, seenCalAmmo } = params;
    const calKey = `${cal}:${isLongGun ? 1 : 0}`;
    if (seenCalAmmo.has(calKey)) {
      return;
    }
    seenCalAmmo.add(calKey);
    const spentCase = spentCaseId(cal);
    const { available, totalAvail } = this.collectFiniteCalibreAmmo(pool, cal, replenishingItems);
    if (available.length === 0) {
      return;
    }
    if (totalAvail < kMin) {
      if (cone.caseProductionCalibres.has(cal)) {
        this.emitSingleShotAttachmentSteps({ ...params, spentCase, available });
      }
      return;
    }
    const { prefixAlloc, shared, remaining } = this.partitionAndTakeShotOnlyAmmo(cone, available, kMin);
    if (remaining === 0) {
      this.emitAttachmentAmmoAllocation({
        ...params,
        spentCase,
        allocation: prefixAlloc,
        totalShots: kMin,
        nextCond,
      });
      return;
    }
    const sharedAllocs = this.enumerateSharedAmmoAllocations(shared, remaining, 32);
    if (!sharedAllocs) {
      this.emitSingleShotAttachmentSteps({ ...params, spentCase, available });
      return;
    }
    for (const tail of sharedAllocs) {
      this.emitAttachmentAmmoAllocation({
        ...params,
        spentCase,
        allocation: [...prefixAlloc, ...tail],
        totalShots: kMin,
        nextCond,
      });
    }
  }

  private emitFiniteAttachmentWear(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly itemId: string;
    readonly ceiling: number;
    readonly wearPerShot: number;
    readonly replenishingItems: ReadonlySet<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, itemId, ceiling, wearPerShot, replenishingItems, pushChild } = params;
    const { index } = this;
    const start = this.findStartItemConditionAtCeiling(pool, itemId, ceiling);
    if (!start) {
      return;
    }
    const { startCond, atCeiling } = start;
    const kMin = Math.floor(Math.max(0, startCond - ceiling) / wearPerShot) + 1;
    const nextCond = startCond - kMin * wearPerShot;
    if (!(nextCond > EPSILON && nextCond < ceiling - EPSILON)) {
      return;
    }
    const seenCalAmmo = new Set<string>();
    const bestLongByCal = new Map<string, boolean>();
    for (const gun of index.firearmsAcceptingAttachment.get(itemId) ?? []) {
      if ((pool.stock.get(gun) ?? 0) < 1) {
        continue;
      }
      const cal = index.firearmCalibre.get(gun);
      if (cal === undefined) {
        continue;
      }
      bestLongByCal.set(cal, (bestLongByCal.get(cal) ?? false) || index.longGuns.has(gun));
    }
    for (const [cal, isLongGun] of bestLongByCal) {
      this.emitFiniteAttachmentWearForCalibre({
        pool,
        prog,
        cone,
        itemId,
        cal,
        isLongGun,
        startCond,
        wearPerShot,
        kMin,
        nextCond,
        atCeiling,
        replenishingItems,
        seenCalAmmo,
        pushChild,
      });
    }
  }

  private emitFiniteWearableActorWear(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly itemId: string;
    readonly def: ItemDef;
    readonly ceiling: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, itemId, def, ceiling, pushChild } = params;
    const start = this.findStartItemConditionAtCeiling(pool, itemId, ceiling);
    if (!start) {
      return;
    }
    const { startCond: startCondition, atCeiling } = start;
    for (const actorId of cone.actorDamageIds) {
      const tokenKey = `${ACTOR_DMG_PREFIX}${actorId}`;
      if ((pool.stock.get(tokenKey) ?? 0) < 1) {
        continue;
      }
      const actor = readActorSummary(this.index, actorId);
      const nextCond = actor
        ? wearableConditionAfterActor({ index: this.index, actor, def, ceiling, startCondition })
        : undefined;
      if (nextCond === undefined) {
        continue;
      }
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, tokenKey, 1);
      if (atCeiling) {
        this.decrementDamagedItemSlot(nextPool, itemId, atCeiling.condition);
      } else if (!spendPoolPristineIfTracked(nextPool, itemId, 1)) {
        continue;
      }
      addDamagedItemSlot(nextPool.damagedItems, itemId, { count: 1, condition: nextCond });
      pushChild({ nextProg: prog, nextPool, costDelta: 0.5 });
    }
  }

  private findEligibleMeleeWeaponSlot(
    pool: MutableFinitePool,
    itemId: string,
    minCondition: number,
  ): { readonly weaponCond: number; readonly existing: DamagedItemSlot | undefined } | undefined {
    const existing = (pool.damagedItems.get(itemId) ?? []).find(
      (s) => s.count > 0 && s.condition > minCondition + EPSILON,
    );
    if (existing) {
      return { weaponCond: existing.condition, existing };
    }
    const hasPristine =
      explicitPoolPristineCount(
        pool.stock.get(itemId) ?? 0,
        pool.damagedItems.get(itemId),
        pool.pristineItems,
        itemId,
      ) >= 1;
    if (hasPristine && minCondition + EPSILON < 1) {
      return { weaponCond: 1, existing: undefined };
    }
    return undefined;
  }

  private emitFiniteActorBlowDamage(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly resistance: Readonly<Record<string, number>>;
    readonly minimumStrength: number;
    readonly durability: number;
    readonly repairFloor: number;
    readonly startDamage: number;
    readonly applyDamage: (nextPool: MutableFinitePool, nextDamage: number) => void;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const {
      pool,
      prog,
      cone,
      resistance,
      minimumStrength,
      durability,
      repairFloor,
      startDamage,
      applyDamage,
      pushChild,
    } = params;
    const { registry } = this.index;
    for (const actorId of cone.actorDamageIds) {
      const tokenKey = `${ACTOR_DMG_PREFIX}${actorId}`;
      if ((pool.stock.get(tokenKey) ?? 0) < 1) {
        continue;
      }
      const actor = readActorSummary(this.index, actorId);
      const body = actor?.canBashObstacle ? registry.meleeClasses.get(actor.bashStrike!)?.body : undefined;
      const hit = body
        ? bestValidBlowDamage({
            blow: { strength: body.impulse, kind: body.damageKind as DamageKind },
            maxChargeMultiplier: 1,
            resistance,
            minimumStrength,
            durability,
            repairFloor,
            startDamage,
          })
        : undefined;
      if (!hit) {
        continue;
      }
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, tokenKey, 1);
      applyDamage(nextPool, hit.damage);
      pushChild({ nextProg: prog, nextPool, costDelta: 0.5 });
    }
  }

  private applyFiniteMeleeWeaponBlowTransition(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly itemId: string;
    readonly weapon: { readonly weaponCond: number; readonly existing: DamagedItemSlot | undefined };
    readonly totalWear: number;
    readonly damage: number;
    readonly applyDamage: (nextPool: MutableFinitePool, nextDamage: number) => void;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, itemId, weapon, totalWear, damage, applyDamage, pushChild } = params;
    const nextPool = cloneFinitePool(pool);
    const nextWeaponCond = weapon.weaponCond - totalWear;
    if (weapon.existing) {
      this.decrementDamagedItemSlot(nextPool, itemId, weapon.existing.condition);
    } else if (!spendPoolPristineIfTracked(nextPool, itemId, 1)) {
      return;
    }
    if (nextWeaponCond <= EPSILON) {
      const branches = expandPoolSolidSpendDonorDrops({
        pools: [nextPool],
        itemId,
        amount: 1,
        onTruncated: this.markPowerBindingTruncated,
      });
      for (const br of branches) {
        if (spendPoolItem(br, itemId, 1)) {
          applyDamage(br, damage);
          pushChild({ nextProg: prog, nextPool: br, costDelta: 0.5 });
        }
      }
      return;
    }
    addDamagedItemSlot(nextPool.damagedItems, itemId, { count: 1, condition: nextWeaponCond });
    applyDamage(nextPool, damage);
    pushChild({ nextProg: prog, nextPool, costDelta: 0.5 });
  }

  private emitFiniteMeleeBlowDamage(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly replenishingItems: ReadonlySet<string>;
    readonly resistance: Readonly<Record<string, number>>;
    readonly minimumStrength: number;
    readonly durability: number;
    readonly repairFloor: number;
    readonly startDamage: number;
    readonly applyDamage: (nextPool: MutableFinitePool, nextDamage: number) => void;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const {
      pool,
      prog,
      replenishingItems,
      resistance,
      minimumStrength,
      durability,
      repairFloor,
      startDamage,
      applyDamage,
      pushChild,
    } = params;
    const { registry } = this.index;
    for (const entry of this.index.meleeBlowItems) {
      if (entry.zeroWear || replenishingItems.has(entry.item) || (pool.stock.get(entry.item) ?? 0) < 1) {
        continue;
      }
      const wearPerHit = registry.items.get(entry.item)?.weapon?.melee.wearPerHit ?? 0;
      const hit =
        wearPerHit > EPSILON
          ? bestValidBlowDamage({
              blow: { strength: entry.impulse, kind: entry.damageKind as DamageKind },
              maxChargeMultiplier: entry.maxChargeMultiplier,
              resistance,
              minimumStrength,
              durability,
              repairFloor,
              startDamage,
            })
          : undefined;
      const weapon = hit ? this.findEligibleMeleeWeaponSlot(pool, entry.item, (hit.kMin - 1) * wearPerHit) : undefined;
      if (!(hit && weapon)) {
        continue;
      }
      this.applyFiniteMeleeWeaponBlowTransition({
        pool,
        prog,
        itemId: entry.item,
        weapon,
        totalWear: hit.kMin * wearPerHit,
        damage: hit.damage,
        applyDamage,
        pushChild,
      });
    }
  }

  private computePoolCutToolBinDrain(params: {
    readonly cId: string;
    readonly mpc: number | undefined;
    readonly bin: ConsumableCellBin;
    readonly strikeFuel: number;
    readonly steps: number;
  }): { readonly toCharge: number; readonly toEnergyMicrojoules?: number | undefined } | undefined {
    const { cId, mpc, bin, strikeFuel, steps } = params;
    if (mpc !== undefined) {
      if (bin.energyMicrojoules !== undefined) {
        const res = drawBatteryMicrojoulesSteps({
          registry: this.index.registry,
          itemType: cId,
          currentMicrojoules: bin.energyMicrojoules,
          amountPerStep: strikeFuel,
          steps,
        });
        if (!res.covered) {
          return undefined;
        }
        return { toCharge: res.remainingMicrojoules / mpc, toEnergyMicrojoules: res.remainingMicrojoules };
      }
      if (!poolCellBinCovers(this.index.registry, cId, bin, strikeFuel)) {
        return undefined;
      }
      const afterFirst = drawBatteryMicrojoules(
        this.index.registry,
        cId,
        quantizeBatteryMicrojoules(this.index.registry, cId, bin.charge)!,
        strikeFuel,
      );
      if (steps <= 1) {
        return { toCharge: afterFirst / mpc, toEnergyMicrojoules: afterFirst };
      }
      const rest = drawBatteryMicrojoulesSteps({
        registry: this.index.registry,
        itemType: cId,
        currentMicrojoules: afterFirst,
        amountPerStep: strikeFuel,
        steps: steps - 1,
      });
      if (!rest.covered) {
        return undefined;
      }
      return { toCharge: rest.remainingMicrojoules / mpc, toEnergyMicrojoules: rest.remainingMicrojoules };
    }
    const totalFuel = steps * strikeFuel;
    if (!poolCellBinCovers(this.index.registry, cId, bin, totalFuel)) {
      return undefined;
    }
    return { toCharge: Math.max(0, bin.charge - totalFuel) };
  }

  private emitCutToolFuelDamageTransitions(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly accepts: readonly string[];
    readonly strikeFuel: number;
    readonly steps: number;
    readonly damage: number;
    readonly applyDamage: (nextPool: MutableFinitePool, nextDamage: number) => void;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, accepts, strikeFuel, steps, damage, applyDamage, pushChild } = params;
    for (const cId of accepts) {
      const cDef = this.index.registry.items.get(cId)?.consumable;
      if (!cDef) {
        continue;
      }
      const keepZero = Boolean(cDef.rechargeable) || this.index.furnitureAcceptingPart.has(cId);
      const mpc = cDef.rechargeable?.microjoulesPerCharge;
      for (const bin of pool.consumableCells.get(cId) ?? []) {
        const drained = this.computePoolCutToolBinDrain({ cId, mpc, bin, strikeFuel, steps });
        if (!drained) {
          continue;
        }
        const nextPool = cloneFinitePool(pool);
        replaceCellCharge({
          pool: nextPool,
          itemId: cId,
          fromCharge: bin.charge,
          toCharge: drained.toCharge,
          fromEnergyMicrojoules: bin.energyMicrojoules,
          toEnergyMicrojoules: drained.toEnergyMicrojoules,
          condition: bin.condition,
          maxCondition: bin.maxCondition,
          maxInclusive: bin.maxInclusive,
          conditionSupport: bin.conditionSupport,
          keepZero,
        });
        applyDamage(nextPool, damage);
        pushChild({ nextProg: prog, nextPool, costDelta: 0.5 });
      }
    }
  }

  private emitFiniteCutToolBlowDamage(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly resistance: Readonly<Record<string, number>>;
    readonly minimumStrength: number;
    readonly durability: number;
    readonly repairFloor: number;
    readonly startDamage: number;
    readonly applyDamage: (nextPool: MutableFinitePool, nextDamage: number) => void;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, resistance, minimumStrength, durability, repairFloor, startDamage, applyDamage, pushChild } =
      params;
    const { registry } = this.index;
    for (const entry of this.index.cutToolBlowItems) {
      if ((pool.stock.get(entry.item) ?? 0) < 1) {
        continue;
      }
      const def = registry.items.get(entry.item);
      const strikeFuel = def ? cutToolStrikeFuel(registry, def) : 0;
      const hit =
        def && strikeFuel > 0
          ? bestValidBlowDamage({
              blow: { strength: entry.strength, kind: entry.damageKind as DamageKind },
              maxChargeMultiplier: 1,
              resistance,
              minimumStrength,
              durability,
              repairFloor,
              startDamage,
            })
          : undefined;
      if (!hit) {
        continue;
      }
      this.emitCutToolFuelDamageTransitions({
        pool,
        prog,
        accepts: def!.consumableSlot?.accepts ?? [],
        strikeFuel,
        steps: hit.kMin,
        damage: hit.damage,
        applyDamage,
        pushChild,
      });
    }
  }

  private emitFiniteBlowDamage(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly replenishingItems: ReadonlySet<string>;
    readonly resistance: Readonly<Record<string, number>>;
    readonly minimumStrength: number;
    readonly durability: number;
    readonly repairFloor: number;
    readonly startDamage: number;
    readonly includeCutTools: boolean;
    readonly applyDamage: (nextPool: MutableFinitePool, nextDamage: number) => void;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    this.emitFiniteActorBlowDamage(params);
    this.emitFiniteMeleeBlowDamage(params);
    if (params.includeCutTools) {
      this.emitFiniteCutToolBlowDamage(params);
    }
  }

  private expandEntityRepairFiniteDamage(params: {
    readonly entityId: string;
    readonly ceiling: number;
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly replenishingItems: ReadonlySet<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { entityId, ceiling, pool, prog, cone, replenishingItems, pushChild } = params;
    const { registry } = this.index;
    const def = registry.furniture.get(entityId);
    const mat = def ? registry.furnitureMaterials.get(def.material) : undefined;
    if (!(def && mat && def.breach.durability > 0)) {
      return;
    }
    const repairFloor = damageAtCondition(ceiling, def.breach.durability);
    const existing = pool.damagedFurniture.get(entityId) ?? [];
    if (existing.some((s) => s.count > 0 && s.damage > repairFloor + EPSILON)) {
      return;
    }
    const hasPristine = poolFurnitureCount(pool, entityId) > totalDamagedFurnitureCount(pool, entityId);
    const start = this.findStartTargetDamageAtFloor(existing, repairFloor, hasPristine);
    if (!start) {
      return;
    }
    this.emitFiniteBlowDamage({
      pool,
      prog,
      cone,
      replenishingItems,
      resistance: mat.resistance,
      minimumStrength: def.breach.minimumStrength,
      durability: def.breach.durability,
      repairFloor,
      startDamage: start.startDamage,
      includeCutTools: false,
      applyDamage: (nextPool, nextDamage) => {
        if (start.atFloor) {
          this.decrementDamagedTargetSlot(nextPool.damagedFurniture.get(entityId), start.atFloor.damage);
        }
        addDamagedFurnitureSlot({
          map: nextPool.damagedFurniture,
          furnitureId: entityId,
          count: 1,
          damage: nextDamage,
          durability: def.breach.durability,
        });
      },
      pushChild,
    });
  }

  private expandBlockRepairFiniteDamage(params: {
    readonly blockId: string;
    readonly ceiling: number;
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly replenishingItems: ReadonlySet<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { blockId, ceiling, pool, prog, cone, replenishingItems, pushChild } = params;
    const { registry } = this.index;
    const bIdx = registry.blockIds.get(blockId);
    const blk = bIdx === undefined ? undefined : registry.blocks[bIdx];
    const mat = blk?.solid ? registry.blockMaterials.get(blk.material) : undefined;
    if (!(mat?.breakable && mat.durability > 0)) {
      return;
    }
    const repairFloor = damageAtCondition(ceiling, mat.durability);
    const existing = pool.damagedBlocks.get(blockId) ?? [];
    if (existing.some((s) => s.count > 0 && s.damage > repairFloor + EPSILON)) {
      return;
    }
    const hasPristine = (pool.stock.get(`${BLOCK_PREFIX}${blockId}`) ?? 0) > totalDamagedBlockCount(pool, blockId);
    const start = this.findStartTargetDamageAtFloor(existing, repairFloor, hasPristine);
    if (!start) {
      return;
    }
    this.emitFiniteBlowDamage({
      pool,
      prog,
      cone,
      replenishingItems,
      resistance: mat.resistance,
      minimumStrength: mat.minimumStrength,
      durability: mat.durability,
      repairFloor,
      startDamage: start.startDamage,
      includeCutTools: true,
      applyDamage: (nextPool, nextDamage) => {
        if (start.atFloor) {
          this.decrementDamagedTargetSlot(nextPool.damagedBlocks.get(blockId), start.atFloor.damage);
        }
        addDamagedBlockSlot({
          map: nextPool.damagedBlocks,
          blockId,
          count: 1,
          damage: nextDamage,
          durability: mat.durability,
        });
      },
      pushChild,
    });
  }

  private expandItemRepairFiniteDamage(params: {
    readonly itemId: string;
    readonly ceiling: number;
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly replenishingItems: ReadonlySet<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { itemId, ceiling, pool, prog, cone, replenishingItems, pushChild } = params;
    const def = this.index.registry.items.get(itemId);
    if (!def) {
      return;
    }
    if ((pool.damagedItems.get(itemId) ?? []).some((s) => s.count > 0 && s.condition < ceiling - EPSILON)) {
      return;
    }
    const wearPerShot = def.firearmAttachmentEffects?.wearPerShot ?? 0;
    if (conditionStepWearValid(wearPerShot, ceiling)) {
      this.emitFiniteAttachmentWear({
        pool,
        prog,
        cone,
        itemId,
        ceiling,
        wearPerShot,
        replenishingItems,
        pushChild,
      });
    }
    if ((def.wearable?.wearPerDamage ?? 0) > 0) {
      this.emitFiniteWearableActorWear({ pool, prog, cone, itemId, def, ceiling, pushChild });
    }
  }

  private expandSingleRepairFiniteDamage(params: {
    readonly recipe: RecipeDef;
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly replenishingItems: ReadonlySet<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { recipe, pool, prog, cone, replenishingItems, pushChild } = params;
    const { repair } = recipe;
    if (!(repair && repairTargetPresentInPool(pool, recipe))) {
      return;
    }
    const ceiling = safeRepairCeiling(this.index, recipe);
    if (repair.entity !== undefined) {
      this.expandEntityRepairFiniteDamage({
        entityId: repair.entity,
        ceiling,
        pool,
        prog,
        cone,
        replenishingItems,
        pushChild,
      });
      return;
    }
    if (repair.block !== undefined) {
      this.expandBlockRepairFiniteDamage({
        blockId: repair.block,
        ceiling,
        pool,
        prog,
        cone,
        replenishingItems,
        pushChild,
      });
      return;
    }
    if ('item' in recipe.result) {
      this.expandItemRepairFiniteDamage({
        itemId: recipe.result.item,
        ceiling,
        pool,
        prog,
        cone,
        replenishingItems,
        pushChild,
      });
    }
  }

  private repairDamageDedupeKey(recipe: RecipeDef, ceiling: number): string {
    if (recipe.repair?.entity !== undefined) {
      return `e:${recipe.repair.entity}@${ceiling}`;
    }
    if (recipe.repair?.block !== undefined) {
      return `b:${recipe.repair.block}@${ceiling}`;
    }
    if ('item' in recipe.result) {
      return `i:${recipe.result.item}@${ceiling}`;
    }
    return '';
  }

  private expandFiniteDamageTransitions(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, replenishing, pushChild } = params;
    const seen = new Set<string>();
    for (const recipe of cone.recipes) {
      if (
        !isRepairRecipe(recipe) ||
        hasRecurringRepairWear({
          index: this.index,
          world: this.world,
          state,
          replenishingItems: replenishing.items,
          replenishingFactoryFullCells: replenishing.factoryFullCells,
          recipe,
        })
      ) {
        continue;
      }
      const ceiling = canonNum(safeRepairCeiling(this.index, recipe));
      const key = this.repairDamageDedupeKey(recipe, ceiling);
      if (key === '' || seen.has(key)) {
        continue;
      }
      seen.add(key);
      this.expandSingleRepairFiniteDamage({
        recipe,
        pool,
        prog,
        cone,
        replenishingItems: replenishing.items,
        pushChild,
      });
    }
  }

  private expandFirstChoiceGroupBranch(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, prunedGroups, pushChild } = params;
    for (const gId of cone.choiceGroups) {
      const key = `${CHOICE_PREFIX}${gId}`;
      const rem = pool.stock.get(key) ?? 0;
      if (rem < 1) {
        continue;
      }
      const group = this.world.placementChoiceGroups.get(gId);
      for (const { variantIdx, variant } of prunedGroups.get(gId) ?? []) {
        const cap = choiceVariantRemainingCap(pool, group, variantIdx);
        if (cap < 1) {
          continue;
        }
        const nextPool = cloneFinitePool(pool);
        spendStock(nextPool.stock, key, 1);
        applyVariantDeltaToPool({
          index: this.index,
          world: this.world,
          pool: nextPool,
          groupId: gId,
          variantIdx,
          variant,
          count: 1,
          cone,
        });
        pushChild({ nextProg: prog, nextPool, costDelta: 0.1 });
        const maxTake = Math.min(rem, cap);
        if (maxTake >= 2) {
          const batchPool = cloneFinitePool(pool);
          spendStock(batchPool.stock, key, maxTake);
          applyVariantDeltaToPool({
            index: this.index,
            world: this.world,
            pool: batchPool,
            groupId: gId,
            variantIdx,
            variant,
            count: maxTake,
            cone,
          });
          pushChild({ nextProg: prog, nextPool: batchPool, costDelta: 0.1 * maxTake });
        }
      }
      return;
    }
  }

  private expandChoiceAndLootBranches(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, prunedBudgets, pushChild } = params;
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
        applyLootOptionToPool({ index: this.index, world: this.world, pool: nextPool, option: opt, rolls: 1, cone });
        pushChild({ nextProg: prog, nextPool, costDelta: 0.1 });
        if (rolls >= 2) {
          const allPool = cloneFinitePool(pool);
          spendStock(allPool.stock, key, rolls);
          applyLootOptionToPool({ index: this.index, world: this.world, pool: allPool, option: opt, rolls, cone });
          pushChild({ nextProg: prog, nextPool: allPool, costDelta: 0.1 * rolls });
        }
      }
      return;
    }
  }

  private mergedSkillsAt(prog: ProgSnapshot): Map<string, number> {
    const currentSkills = new Map(this.repeatableFloor);
    for (const [role, lvl] of prog.levels) {
      currentSkills.set(role, lvl);
    }
    return currentSkills;
  }

  private expandSearchState(params: {
    readonly node: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
    readonly floorLevels: ReadonlyMap<string, number>;
    readonly emit: (next: SearchNode) => void;
  }): void {
    const { node, cone, state, replenishing, prunedBudgets, prunedGroups, floorLevels, emit } = params;
    const { prog, pool } = node;
    const currentSkills = this.mergedSkillsAt(prog);

    const pushChild = (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => {
      this.normalizeSearchPool({ pool: child.nextPool, cone, state, prunedBudgets, prunedGroups });
      const finalProg = this.applyDynamicRepeatableRecipesToProg({
        prog: child.nextProg,
        pool: child.nextPool,
        cone,
        state,
      });
      emit({
        prog: finalProg,
        pool: child.nextPool,
        finiteCost: node.finiteCost + child.costDelta,
        priorityKey: this.nodePriority(finalProg, cone, floorLevels, node.finiteCost + child.costDelta),
      });
    };

    this.expandFiniteChargerTransitions({ pool, prog, cone, state, skills: currentSkills, pushChild });
    this.expandFiniteDamageTransitions({
      pool,
      prog,
      cone,
      state,
      replenishing,
      pushChild,
    });
    this.expandRecipeActions({ pool, prog, cone, state, replenishing, skills: currentSkills, pushChild });
    this.expandFirearmShots({ pool, prog, cone, replenishing, pushChild });
    this.expandNonCraftProducers({ pool, prog, cone, state, skills: currentSkills, pushChild });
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
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly fId: string;
    readonly def: NonNullable<ReturnType<Registry['furniture']['get']>>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, skills, fId, def, pushChild } = params;
    const remKey = `${FURN_REM_PREFIX}${fId}`;
    const yieldWork = def.takeApart?.yield;
    if (
      !(
        yieldWork &&
        (pool.stock.get(remKey) ?? 0) >= 1 &&
        poolMeetsQualities({
          index: this.index,
          state,
          pool,
          segments: this.segments,
          qualities: yieldWork.qualities,
          exclude: { furniture: fId },
          onPowerBindingTruncated: this.markPowerBindingTruncated,
        })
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
    const baseNextPool = cloneFinitePool(pool);
    spendPoolFurniture(baseNextPool, FURN_REM_PREFIX, fId, 1);
    for (const nextPool of clampPoolDoorLocksToStandingFurniture(baseNextPool, fId)) {
      for (const o of outputs) {
        creditItemToPool({ index: this.index, pool: nextPool, itemId: o.item, count: o.count, cone });
      }
      pushChild({ nextProg: prog, nextPool, costDelta: 0.5 });
    }
  }

  private expandFurnitureTakeApartAndRuin(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly fId: string;
    readonly def: NonNullable<ReturnType<Registry['furniture']['get']>>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, fId, def, pushChild } = params;
    this.expandFurnitureTakeApart(params);
    // Essential standing copies (`FURN_ESS_PREFIX`) are never destructible; ruin spends only non-essential stock.
    let ruinPrefix: string | undefined;
    if ((pool.stock.get(`${FURN_FIXED_PREFIX}${fId}`) ?? 0) >= 1) {
      ruinPrefix = FURN_FIXED_PREFIX;
    } else if ((pool.stock.get(`${FURN_REM_PREFIX}${fId}`) ?? 0) >= 1) {
      ruinPrefix = FURN_REM_PREFIX;
    }
    if (ruinPrefix === undefined) {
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
    const baseNextPool = cloneFinitePool(pool);
    spendPoolFurniture(baseNextPool, ruinPrefix, fId, 1);
    for (const nextPool of clampPoolDoorLocksToStandingFurniture(baseNextPool, fId)) {
      for (const o of ruinOut) {
        creditItemToPool({ index: this.index, pool: nextPool, itemId: o.item, count: o.count, cone });
      }
      pushChild({ nextProg: prog, nextPool, costDelta: 0.6 });
    }
  }

  private poolExclusiveChoicesCopyCap(
    pool: MutableFinitePool,
    choices:
      | readonly { readonly group: string; readonly variant: number; readonly minCount?: number | undefined }[]
      | undefined,
  ): number {
    if (!choices || choices.length === 0) {
      return 1;
    }
    let cap = Number.POSITIVE_INFINITY;
    for (const tag of choices) {
      const have = getCommittedChoiceCount(pool, tag.group, tag.variant);
      const copies = Math.floor(have / (tag.minCount ?? 1));
      if (copies < cap) {
        cap = copies;
      }
    }
    return cap === Number.POSITIVE_INFINITY ? 0 : cap;
  }

  private syncOnePoolUnlockedConditional(
    pool: MutableFinitePool,
    idx: number,
    cond: WorldSources['conditionallyRemovableFurniture'][number],
  ): boolean {
    const choiceCap = this.poolExclusiveChoicesCopyCap(pool, cond.exclusiveChoices);
    if (choiceCap <= 0) {
      return false;
    }
    let minRemoved = choiceCap;
    for (const bIdx of cond.blockerIds) {
      const rem = pool.removedBlockers.get(bIdx) ?? 0;
      if (rem < minRemoved) {
        minRemoved = rem;
      }
    }
    const already = pool.unlockedConditionals.get(idx) ?? 0;
    const need = minRemoved - already;
    if (need <= 0) {
      return false;
    }
    const fixHave = pool.stock.get(`${FURN_FIXED_PREFIX}${cond.furniture}`) ?? 0;
    const convert = fixHave === Number.POSITIVE_INFINITY ? need : Math.min(need, fixHave);
    if (convert > 0 && spendStock(pool.stock, `${FURN_FIXED_PREFIX}${cond.furniture}`, convert)) {
      addStock(pool.stock, `${FURN_REM_PREFIX}${cond.furniture}`, convert);
      if (cond.lockId !== undefined) {
        debitPoolPositiveMap(pool.fixedKeyedDoorCaps, `${cond.furniture}\0${cond.lockId}`, convert);
      }
      pool.unlockedConditionals.set(idx, already + convert);
      return true;
    }
    return false;
  }

  private syncPoolUnlockedConditionals(pool: MutableFinitePool, cone: RelevanceCone): boolean {
    let anyChanged = false;
    let changed = true;
    while (changed) {
      changed = false;
      for (const [idx, cond] of this.world.conditionallyRemovableFurniture.entries()) {
        if (!cone.furniture.has(cond.furniture) || cond.blockerIds.length === 0) {
          continue;
        }
        if (this.syncOnePoolUnlockedConditional(pool, idx, cond)) {
          changed = true;
          anyChanged = true;
        }
      }
    }
    return anyChanged;
  }

  private decrementPoolBlockerKeyedLock(
    postRem: MutableFinitePool,
    furnId: string,
    lockId: string | undefined,
    lockLocked: boolean | undefined,
  ): void {
    if (lockId === undefined) {
      return;
    }
    const keyed = `${furnId}\0${lockId}`;
    const lkd = postRem.lockedKeyedDoors.get(keyed) ?? 0;
    const ukd = postRem.unlockedKeyedDoors.get(keyed) ?? 0;
    if (lockLocked) {
      if (lkd > 0) {
        decrementPoolCountMapByOne(postRem.lockedKeyedDoors, keyed);
      }
      if ((postRem.lockedDoorFurniture.get(furnId) ?? 0) > 0) {
        decrementPoolCountMapByOne(postRem.lockedDoorFurniture, furnId);
      }
      return;
    }
    if (ukd > 0) {
      decrementPoolCountMapByOne(postRem.unlockedKeyedDoors, keyed);
    } else if (lkd > 0) {
      decrementPoolCountMapByOne(postRem.lockedKeyedDoors, keyed);
      if ((postRem.lockedDoorFurniture.get(furnId) ?? 0) > 0) {
        decrementPoolCountMapByOne(postRem.lockedDoorFurniture, furnId);
      }
    }
  }

  private emitClampedConditionalBlockerRemoval(params: {
    readonly postRem: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly bIdx: number;
    readonly blocker: WorldSources['conditionalBlockers'][number];
    readonly work: NonNullable<
      NonNullable<NonNullable<ReturnType<Registry['furniture']['get']>>['takeApart']>['yield']
    >;
    readonly skillLevel: number;
    readonly removed: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { postRem, prog, cone, state, bIdx, blocker, work, skillLevel, removed, pushChild } = params;
    this.decrementPoolBlockerKeyedLock(postRem, blocker.furniture, blocker.lockId, blocker.lockLocked);
    for (const clamped of clampPoolDoorLocksToStandingFurniture(postRem, blocker.furniture)) {
      if (
        !poolMeetsQualities({
          index: this.index,
          state,
          pool: clamped,
          segments: this.segments,
          qualities: work.qualities,
          onPowerBindingTruncated: this.markPowerBindingTruncated,
        })
      ) {
        continue;
      }
      const outputs = pieceDisassemblyOutputs(work, skillLevel, this.poolWorkToolLevels(clamped, work.yields));
      for (const o of outputs) {
        creditItemToPool({ index: this.index, pool: clamped, itemId: o.item, count: o.count, cone });
      }
      clamped.removedBlockers.set(bIdx, removed + 1);
      this.syncPoolUnlockedConditionals(clamped, cone);
      pushChild({ nextProg: prog, nextPool: clamped, costDelta: 0.5 });
    }
  }

  private expandSingleConditionalBlockerRemoval(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly bIdx: number;
    readonly blocker: WorldSources['conditionalBlockers'][number];
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, skills, bIdx, blocker, pushChild } = params;
    const removed = pool.removedBlockers.get(bIdx) ?? 0;
    if (
      removed >= this.poolExclusiveChoicesCopyCap(pool, blocker.exclusiveChoices) ||
      blocker.aboveBlockers.some((aboveIdx) => (pool.removedBlockers.get(aboveIdx) ?? 0) <= removed)
    ) {
      return;
    }
    const work = this.index.registry.furniture.get(blocker.furniture)?.takeApart?.yield;
    if (!work || (pool.stock.get(`${FURN_REM_PREFIX}${blocker.furniture}`) ?? 0) < 1) {
      return;
    }
    const skillLevel = claimed(this.index.registry.skills, work.skill)
      ? (skills.get(work.skill) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
    const postRem = cloneFinitePool(pool);
    if (!spendPoolFurniture(postRem, FURN_REM_PREFIX, blocker.furniture, 1)) {
      return;
    }
    this.emitClampedConditionalBlockerRemoval({
      postRem,
      prog,
      cone,
      state,
      bIdx,
      blocker,
      work,
      skillLevel,
      removed,
      pushChild,
    });
  }

  private expandConditionalBlockerRemovals(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    for (const bIdx of params.cone.conditionalBlockerIds) {
      const blocker = this.world.conditionalBlockers[bIdx];
      if (blocker) {
        this.expandSingleConditionalBlockerRemoval({ ...params, bIdx, blocker });
      }
    }
  }

  private extractableHousingParts(
    fId: string,
    slot: NonNullable<ReturnType<StaticReachabilityIndex['partBlueprintByFurniture']['get']>>['slots'][number],
    among: readonly string[],
    cone: RelevanceCone,
  ): {
    readonly item: string;
    readonly conditionRange: readonly [number, number];
    readonly budgetKey: string | undefined;
  }[] {
    const candidates: {
      readonly item: string;
      readonly conditionRange: readonly [number, number];
      readonly budgetKey: string | undefined;
    }[] = [];
    const inAmong = among.includes(slot.id);
    const alwaysFailed = among.length === 1 && among[0] === slot.id;
    const multiAmong = among.length >= 2 && inAmong;
    const wantPart = (part: { readonly item: string; readonly condition: readonly [number, number] }) =>
      cone.items.has(part.item) ||
      (cone.damagedItems.has(part.item) && (part.condition[0] < 1 || part.condition[0] !== part.condition[1]));
    if (slot.initial && !alwaysFailed && wantPart(slot.initial)) {
      candidates.push({
        item: slot.initial.item,
        conditionRange: slot.initial.condition,
        budgetKey: multiAmong ? `${HOUSING_INTACT_PREFIX}${fId}` : undefined,
      });
    }
    if (slot.failed && inAmong && wantPart(slot.failed)) {
      candidates.push({
        item: slot.failed.item,
        conditionRange: slot.failed.condition,
        budgetKey: multiAmong ? `${HOUSING_FAIL_PREFIX}${fId}` : undefined,
      });
    }
    return candidates;
  }

  private expandSingleHousingSlot(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly fId: string;
    readonly among: readonly string[];
    readonly slot: NonNullable<ReturnType<StaticReachabilityIndex['partBlueprintByFurniture']['get']>>['slots'][number];
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, skills, fId, among, slot, pushChild } = params;
    const slotKey = `${SLOT_PREFIX}${fId}:${slot.id}`;
    if ((pool.stock.get(slotKey) ?? 0) < 1) {
      return;
    }
    const skillsOk = Object.entries(slot.service.skills).every(
      ([role, lvl]) => !claimed(this.index.registry.skills, role) || (skills.get(role) ?? 0) >= lvl,
    );
    if (
      !(
        skillsOk &&
        poolMeetsQualities({
          index: this.index,
          state,
          pool,
          segments: this.segments,
          qualities: slot.service.qualities,
          onPowerBindingTruncated: this.markPowerBindingTruncated,
        })
      )
    ) {
      return;
    }
    for (const cand of this.extractableHousingParts(fId, slot, among, cone)) {
      if (cand.budgetKey !== undefined && (pool.stock.get(cand.budgetKey) ?? 0) < 1) {
        continue;
      }
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, slotKey, 1);
      if (cand.budgetKey !== undefined) {
        spendStock(nextPool.stock, cand.budgetKey, 1);
      }
      const hInc = cand.conditionRange[0] === cand.conditionRange[1];
      creditItemToPool({
        index: this.index,
        pool: nextPool,
        itemId: cand.item,
        count: 1,
        condition: cand.conditionRange[0],
        maxCondition: cand.conditionRange[1],
        maxInclusive: hInc,
        cone,
      });
      if ((cand.conditionRange[0] < 1 || !hInc) && cone.damagedItems.has(cand.item)) {
        addDamagedItemSlot(nextPool.damagedItems, cand.item, {
          count: 1,
          condition: cand.conditionRange[0],
          maxCondition: cand.conditionRange[1],
          maxInclusive: hInc,
        });
      }
      pushChild({ nextProg: prog, nextPool, costDelta: 0.5 });
    }
  }

  private expandFurnitureHousingSlots(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly fId: string;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const bp = this.index.partBlueprintByFurniture.get(params.fId);
    const among = bp?.failure?.among ?? [];
    for (const slot of bp?.slots ?? []) {
      this.expandSingleHousingSlot({ ...params, among, slot });
    }
  }

  private expandBoardingProducers(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, skills, pushChild } = params;
    for (const bId of cone.boardings) {
      const bKey = `${BOARDING_PREFIX}${bId}`;
      const work = this.index.registry.boardings.get(bId)?.takeApart;
      if (
        !(
          work &&
          (pool.stock.get(bKey) ?? 0) >= 1 &&
          poolMeetsQualities({
            index: this.index,
            state,
            pool,
            segments: this.segments,
            qualities: work.qualities,
            onPowerBindingTruncated: this.markPowerBindingTruncated,
          })
        )
      ) {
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
        creditItemToPool({ index: this.index, pool: nextPool, itemId: o.item, count: o.count, cone });
      }
      pushChild({ nextProg: prog, nextPool, costDelta: 0.5 });
    }
  }

  private computePoolTankOwnerCoverDelta(params: {
    readonly nextPool: MutableFinitePool;
    readonly vIdx: number;
    readonly vCount: number;
    readonly plan: readonly VehicleFittingPlan[];
    readonly tankFit: VehicleFittingPlan;
    readonly owner: NonNullable<VehicleFittingPlan['fillerOwners']>[number];
    readonly coverId: string;
    readonly cone: RelevanceCone;
    readonly prev: OpenedVehicleTankState;
  }): number {
    const { nextPool, vIdx, vCount, plan, tankFit, owner, coverId, cone, prev } = params;
    if (!isTankOwnerPhysicallyCompatible(plan, tankFit, owner)) {
      return 0;
    }
    if (vCount === Number.POSITIVE_INFINITY) {
      if (
        (tankFit.shutCoverId !== undefined && tankFit.shutCoverId !== coverId) ||
        (owner.shutCoverId !== undefined && owner.shutCoverId !== coverId)
      ) {
        return 0;
      }
      const ownerAcc = maxAccessibleTankCopiesForOwner({
        plan,
        fit: tankFit,
        owner,
        vCount,
        getMountedCount: (fittingId, removable) =>
          rawMountedFittingCountInPool({
            pool: nextPool,
            vehicleKeys: cone.vehicleKeys,
            vIdx,
            vCount,
            fittingId,
            removable,
          }),
        getCoverMountedCount: (cId) =>
          rawCoverMountedCountInPool({ pool: nextPool, vehicleKeys: cone.vehicleKeys, vIdx, coverId: cId }),
        ignoreInfiniteCoverFull: true,
      });
      return ownerAcc > 0 ? Math.min(1, ownerAcc) : 0;
    }
    const pOwner = owner.ownerId === tankFit.id ? prev.peeledOpened : (prev.ownerPeeledAfterOpen?.[owner.ownerId] ?? 0);
    const effectiveMounted = (fittingId: string, removable: boolean): number => {
      const raw = rawMountedFittingCountInPool({
        pool: nextPool,
        vehicleKeys: cone.vehicleKeys,
        vIdx,
        vCount,
        fittingId,
        removable,
      });
      const fromFit = fittingId === tankFit.id || isFittingBlockedBy(plan, fittingId, tankFit.id);
      const fromOwner =
        owner.ownerId !== tankFit.id &&
        (fittingId === owner.ownerId || isFittingBlockedBy(plan, fittingId, owner.ownerId));
      let boost = 0;
      if (fromFit && fromOwner) {
        boost = Math.min(prev.peeledOpened, pOwner);
      } else if (fromFit) {
        boost = prev.peeledOpened;
      } else if (fromOwner) {
        boost = pOwner;
      }
      return boost > 0 ? Math.min(vCount, addBoundedBinCount(raw, boost)) : raw;
    };
    const coverKey = `${VEHICLE_PREFIX}${vIdx}:${coverId}`;
    const afterAcc = maxAccessibleTankCopiesForOwner({
      plan,
      fit: tankFit,
      owner,
      vCount,
      getMountedCount: effectiveMounted,
      getCoverMountedCount: (cId) =>
        rawCoverMountedCountInPool({ pool: nextPool, vehicleKeys: cone.vehicleKeys, vIdx, coverId: cId }),
    });
    const beforeAcc = maxAccessibleTankCopiesForOwner({
      plan,
      fit: tankFit,
      owner,
      vCount,
      getMountedCount: effectiveMounted,
      getCoverMountedCount: (cId) =>
        rawCoverMountedCountInPool({
          pool: nextPool,
          vehicleKeys: cone.vehicleKeys,
          vIdx,
          coverId: cId,
          extraMountedKey: coverKey,
          extraMountedDelta: 1,
        }),
    });
    return subtractInfiniteBounded(afterAcc, beforeAcc);
  }

  private computePoolTankCoverOpenDelta(params: {
    readonly nextPool: MutableFinitePool;
    readonly vIdx: number;
    readonly vCount: number;
    readonly plan: readonly VehicleFittingPlan[];
    readonly tankFit: VehicleFittingPlan;
    readonly coverId: string;
    readonly cone: RelevanceCone;
    readonly prev: OpenedVehicleTankState;
  }): number {
    const { nextPool, vIdx, vCount, plan, tankFit, coverId, cone, prev } = params;
    const rawMounted = rawMountedFittingCountInPool({
      pool: nextPool,
      vehicleKeys: cone.vehicleKeys,
      vIdx,
      vCount,
      fittingId: tankFit.id,
      removable: tankFit.removable,
    });
    const unopenedMounted = subtractInfiniteBounded(rawMounted, prev.opened);
    if (unopenedMounted <= 0) {
      return 0;
    }
    let bestOwnerDelta = 0;
    for (const owner of tankFit.fillerOwners ?? []) {
      const ownerDelta = this.computePoolTankOwnerCoverDelta({
        nextPool,
        vIdx,
        vCount,
        plan,
        tankFit,
        owner,
        coverId,
        cone,
        prev,
      });
      if (ownerDelta > bestOwnerDelta) {
        bestOwnerDelta = ownerDelta;
      }
    }
    return Math.min(1, unopenedMounted, bestOwnerDelta);
  }

  private recordPoolPeeledTankOwnerAfterOpen(params: {
    readonly nextPool: MutableFinitePool;
    readonly vIdx: number;
    readonly vCount: number;
    readonly plan: readonly VehicleFittingPlan[];
    readonly peeledId: string;
  }): void {
    const { nextPool, vIdx, vCount, plan, peeledId } = params;
    if (vCount <= 0 || vCount === Number.POSITIVE_INFINITY) {
      return;
    }
    for (const tankFit of plan) {
      const partVessel = this.index.registry.items.get(tankFit.part)?.vessel;
      if (
        !(partVessel && partVessel.capacityMicrolitres > 0 && tankHasAnyMountedFiller(tankFit)) ||
        tankHasImmediateMountedFiller(tankFit) ||
        !tankFit.fillerOwners?.some((o) => o.ownerId === peeledId && o.ownerId !== tankFit.id)
      ) {
        continue;
      }
      const tankKey = `${vIdx}:${tankFit.id}`;
      const prev = nextPool.openedVehicleTanks.get(tankKey);
      if (!prev) {
        continue;
      }
      const totalEverOpened = addBoundedBinCount(prev.opened, prev.peeledOpened);
      const prevPeeled = prev.ownerPeeledAfterOpen?.[peeledId] ?? 0;
      const add = Math.min(1, subtractInfiniteBounded(totalEverOpened, prevPeeled));
      if (add <= 0) {
        continue;
      }
      nextPool.openedVehicleTanks.set(tankKey, {
        opened: prev.opened,
        peeledOpened: prev.peeledOpened,
        ownerPeeledAfterOpen: { ...(prev.ownerPeeledAfterOpen ?? {}), [peeledId]: addBoundedBinCount(prevPeeled, add) },
      });
    }
  }

  private creditNewlyAccessibleVehicleTankLiquids(params: {
    readonly nextPool: MutableFinitePool;
    readonly vIdx: number;
    readonly vCount: number;
    readonly plan: readonly VehicleFittingPlan[];
    readonly fitId: string;
    readonly cone: RelevanceCone;
  }): void {
    const { nextPool, vIdx, vCount, plan, fitId, cone } = params;
    for (const tankFit of plan) {
      const partVessel = this.index.registry.items.get(tankFit.part)?.vessel;
      if (
        !(partVessel && partVessel.capacityMicrolitres > 0 && tankHasAnyMountedFiller(tankFit)) ||
        tankHasImmediateMountedFiller(tankFit) ||
        !fittingTouchedByCover(tankFit, fitId)
      ) {
        continue;
      }
      const tankKey = `${vIdx}:${tankFit.id}`;
      const prev = nextPool.openedVehicleTanks.get(tankKey) ?? { opened: 0, peeledOpened: 0 };
      const newlyUnlocked = this.computePoolTankCoverOpenDelta({
        nextPool,
        vIdx,
        vCount,
        plan,
        tankFit,
        coverId: fitId,
        cone,
        prev,
      });
      if (newlyUnlocked <= 0) {
        continue;
      }
      nextPool.openedVehicleTanks.set(tankKey, {
        opened: addBoundedBinCount(prev.opened, newlyUnlocked),
        peeledOpened: prev.peeledOpened,
        ...(prev.ownerPeeledAfterOpen ? { ownerPeeledAfterOpen: { ...prev.ownerPeeledAfterOpen } } : {}),
      });
      if (tankFit.liquid && tankFit.liquid.volumeMicrolitres > EPSILON) {
        addPoolVehicleTankOverflowEntry(nextPool, {
          tankKey,
          liquid: tankFit.liquid.liquid,
          volumeMicrolitres: tankFit.liquid.volumeMicrolitres,
          remainingCount: newlyUnlocked,
        });
        addPoolVehicleTankLiquid(
          nextPool,
          tankFit.liquid.liquid,
          scalePoolLiquid(tankFit.liquid.volumeMicrolitres, newlyUnlocked),
        );
        syncPoolLiquidKey(nextPool, tankFit.liquid.liquid);
      }
    }
  }

  private creditVehicleCoverGatedUnlocks(params: {
    readonly nextPool: MutableFinitePool;
    readonly vIdx: number;
    readonly vCount: number;
    readonly plan: readonly VehicleFittingPlan[];
    readonly fitId: string;
    readonly cone: RelevanceCone;
  }): void {
    const { nextPool, vIdx, vCount, plan, fitId, cone } = params;
    const unlocks = vehicleCoverGatedUnlocks(this.index, plan, fitId);
    for (const entry of unlocks.items) {
      creditItemToPool({
        index: this.index,
        pool: nextPool,
        itemId: entry.item,
        count: 1,
        skipVesselLiquid: true,
        isFilledVesselOutput: false,
        cone,
      });
    }
    for (const liq of unlocks.pourableLiquids) {
      if (cone.liquids.has(liq.liquid)) {
        addPoolPourableLiquid(nextPool, liq.liquid, liq.volumeMicrolitres);
      }
    }
    for (const sfv of unlocks.sealedFilledVessels) {
      if (cone.items.has(sfv.item) || cone.liquids.has(sfv.liquid)) {
        addPoolSealedFilledVessel(nextPool, {
          item: sfv.item,
          liquid: sfv.liquid,
          volumeMicrolitres: sfv.volumeMicrolitres,
          remainingCount: 1,
        });
      }
    }
    if (vCount > 0) {
      this.recordPoolPeeledTankOwnerAfterOpen({ nextPool, vIdx, vCount, plan, peeledId: fitId });
      this.creditNewlyAccessibleVehicleTankLiquids({ nextPool, vIdx, vCount, plan, fitId, cone });
    }
  }

  private creditPeeledPoolOverflowFill(params: {
    readonly nextPool: MutableFinitePool;
    readonly fit: VehicleFittingPlan;
    readonly fill: { readonly liquid: string; readonly volumeMicrolitres: number };
    readonly cone: RelevanceCone;
  }): void {
    const { nextPool, fit, fill, cone } = params;
    if (fit.conditionMax <= 0) {
      if (cone.liquids.has(fill.liquid) || cone.items.has(fit.part)) {
        const existing = nextPool.brokenFilledVessels.find(
          (b) =>
            b.item === fit.part &&
            b.liquid === fill.liquid &&
            Math.abs(b.volumeMicrolitres - fill.volumeMicrolitres) <= EPSILON,
        );
        if (existing) {
          existing.remainingCount = addBoundedBinCount(existing.remainingCount, 1);
        } else {
          nextPool.brokenFilledVessels.push({
            item: fit.part,
            liquid: fill.liquid,
            volumeMicrolitres: fill.volumeMicrolitres,
            remainingCount: 1,
          });
        }
      }
      return;
    }
    const partVessel = this.index.registry.items.get(fit.part)?.vessel;
    if (partVessel?.pour !== undefined) {
      addPoolPourableLiquid(nextPool, fill.liquid, fill.volumeMicrolitres);
      return;
    }
    if (cone.items.has(fit.part) || cone.liquids.has(fill.liquid)) {
      addPoolSealedFilledVessel(nextPool, {
        item: fit.part,
        liquid: fill.liquid,
        volumeMicrolitres: fill.volumeMicrolitres,
        remainingCount: 1,
      });
    }
  }

  private creditVehiclePeelOutputs(params: {
    readonly nextPool: MutableFinitePool;
    readonly vIdx: number;
    readonly vCount: number;
    readonly plan: readonly VehicleFittingPlan[];
    readonly fit: VehicleFittingPlan;
    readonly cone: RelevanceCone;
    readonly overflowPeelFill?: { readonly liquid: string; readonly volumeMicrolitres: number } | undefined;
  }): void {
    const { nextPool, vIdx, vCount, plan, fit, cone, overflowPeelFill } = params;
    creditItemToPool({
      index: this.index,
      pool: nextPool,
      itemId: fit.part,
      count: 1,
      chargeShare: fit.chargeShare,
      energyMicrojoules: fit.chargeMicrojoules,
      condition: fit.conditionMin,
      maxCondition: fit.conditionMax,
      maxInclusive: fit.conditionMaxInclusive,
      conditionSupport: fit.conditionSupport,
      skipVesselLiquid: true,
      isFilledVesselOutput: overflowPeelFill !== undefined,
      cone,
    });
    if ((fit.conditionMin < 1 || !fit.conditionMaxInclusive) && cone.damagedItems.has(fit.part)) {
      addDamagedItemSlot(nextPool.damagedItems, fit.part, {
        count: 1,
        condition: fit.conditionMin,
        maxCondition: fit.conditionMax,
        maxInclusive: fit.conditionMaxInclusive,
        conditionSupport: fit.conditionSupport,
      });
    }
    if (overflowPeelFill !== undefined) {
      this.creditPeeledPoolOverflowFill({ nextPool, fit, fill: overflowPeelFill, cone });
      syncPoolLiquidKey(nextPool, overflowPeelFill.liquid);
    }
    this.creditVehicleCoverGatedUnlocks({ nextPool, vIdx, vCount, plan, fitId: fit.id, cone });
  }

  private collectDistinctPoolTankOverflowIndices(
    entries: readonly VehicleTankOverflowPoolEntry[],
    tankKey: string,
  ): { readonly distinctOvIndices: number[]; readonly totalOvCopies: number } {
    let totalOvCopies = 0;
    const distinctOvIndices: number[] = [];
    const seenOv = new Set<string>();
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i]!;
      if (e.tankKey !== tankKey || e.remainingCount <= 0 || e.volumeMicrolitres <= EPSILON) {
        continue;
      }
      totalOvCopies = addBoundedBinCount(totalOvCopies, e.remainingCount);
      const sig = `${e.liquid}@${canonNum(e.volumeMicrolitres)}`;
      if (!seenOv.has(sig)) {
        seenOv.add(sig);
        distinctOvIndices.push(i);
      }
    }
    return { distinctOvIndices, totalOvCopies };
  }

  private decrementPoolOpenedVehicleTank(pool: MutableFinitePool, tankKey: string): void {
    const prev = pool.openedVehicleTanks.get(tankKey);
    if (!prev || prev.opened <= 0) {
      return;
    }
    pool.openedVehicleTanks.set(tankKey, {
      opened: prev.opened === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, prev.opened - 1),
      peeledOpened: addBoundedBinCount(prev.peeledOpened, 1),
      ...(prev.ownerPeeledAfterOpen ? { ownerPeeledAfterOpen: { ...prev.ownerPeeledAfterOpen } } : {}),
    });
  }

  private resolvePoolTankFillerMode(fit: VehicleFittingPlan): 'none' | 'immediate' | 'coverGated' {
    const partVessel = this.index.registry.items.get(fit.part)?.vessel;
    if (!(partVessel && partVessel.capacityMicrolitres > 0)) {
      return 'none';
    }
    if (tankHasImmediateMountedFiller(fit)) {
      return 'immediate';
    }
    return tankHasAnyMountedFiller(fit) ? 'coverGated' : 'none';
  }

  private computePoolVehiclePeelBranchCounts(params: {
    readonly pool: MutableFinitePool;
    readonly vIdx: number;
    readonly vCount: number;
    readonly curCount: number;
    readonly plan: readonly VehicleFittingPlan[];
    readonly fit: VehicleFittingPlan;
    readonly cone: RelevanceCone;
    readonly tankKey: string;
    readonly tankFillerMode: 'none' | 'immediate' | 'coverGated';
    readonly totalOvCopies: number;
  }): { readonly emptyOpenedCopies: number; readonly unopenedPeelable: number } {
    const { pool, vIdx, vCount, curCount, plan, fit, cone, tankKey, tankFillerMode, totalOvCopies } = params;
    let openedBefore = 0;
    if (tankFillerMode === 'immediate') {
      openedBefore = curCount;
    } else if (tankFillerMode === 'coverGated') {
      openedBefore = Math.min(curCount, pool.openedVehicleTanks.get(tankKey)?.opened ?? 0);
    }
    const emptyOpenedCopies = subtractInfiniteBounded(openedBefore, totalOvCopies);
    const peelableCount =
      fit.shutCoverId !== undefined && isFittingBlockedBy(plan, fit.id, fit.shutCoverId)
        ? unshutFittingCountInPool({
            pool,
            vehicleKeys: cone.vehicleKeys,
            vIdx,
            vCount,
            plan,
            fittingId: fit.id,
            removable: fit.removable,
            shutCoverId: fit.shutCoverId,
          })
        : curCount;
    const unopenedPeelable = tankFillerMode === 'immediate' ? 0 : subtractInfiniteBounded(peelableCount, openedBefore);
    return { emptyOpenedCopies, unopenedPeelable };
  }

  private emitPoolVehiclePeelOverflowBranches(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly vIdx: number;
    readonly vCount: number;
    readonly curCount: number;
    readonly vKey: string;
    readonly plan: readonly VehicleFittingPlan[];
    readonly fit: VehicleFittingPlan;
    readonly cone: RelevanceCone;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): boolean {
    const { pool, prog, vIdx, vCount, curCount, vKey, plan, fit, cone, pushChild } = params;
    const tankKey = `${vIdx}:${fit.id}`;
    const tankFillerMode = this.resolvePoolTankFillerMode(fit);
    const isCoverGated = tankFillerMode === 'coverGated';
    const fitLiquid = fit.liquid && fit.liquid.volumeMicrolitres > EPSILON ? fit.liquid : undefined;
    const { distinctOvIndices, totalOvCopies } = this.collectDistinctPoolTankOverflowIndices(
      pool.vehicleTankOverflow,
      tankKey,
    );
    if (distinctOvIndices.length === 0 && fitLiquid === undefined && !isCoverGated) {
      return false;
    }
    const { emptyOpenedCopies, unopenedPeelable } = this.computePoolVehiclePeelBranchCounts({
      pool,
      vIdx,
      vCount,
      curCount,
      plan,
      fit,
      cone,
      tankKey,
      tankFillerMode,
      totalOvCopies,
    });
    const emitChild = (
      nextPool: MutableFinitePool,
      overflowPeelFill?: { readonly liquid: string; readonly volumeMicrolitres: number },
    ): void => {
      this.creditVehiclePeelOutputs({
        nextPool,
        vIdx,
        vCount,
        plan,
        fit,
        cone,
        ...(overflowPeelFill === undefined ? {} : { overflowPeelFill }),
      });
      pushChild({ nextProg: prog, nextPool, costDelta: 0.5 });
    };
    for (const ovIdx of distinctOvIndices) {
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, vKey, 1);
      const ovEntry = nextPool.vehicleTankOverflow[ovIdx]!;
      const fill = { liquid: ovEntry.liquid, volumeMicrolitres: ovEntry.volumeMicrolitres };
      if (ovEntry.remainingCount !== Number.POSITIVE_INFINITY) {
        ovEntry.remainingCount -= 1;
      }
      compactPoolVehicleTankOverflow(nextPool);
      debitFiniteLiquidMap(nextPool.vehicleTankLiquids, fill.liquid, fill.volumeMicrolitres);
      if (isCoverGated) {
        this.decrementPoolOpenedVehicleTank(nextPool, tankKey);
      }
      emitChild(nextPool, fill);
    }
    if (emptyOpenedCopies > 0) {
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, vKey, 1);
      if (isCoverGated) {
        this.decrementPoolOpenedVehicleTank(nextPool, tankKey);
      }
      emitChild(nextPool);
    }
    if (unopenedPeelable > 0) {
      const nextPool = cloneFinitePool(pool);
      spendStock(nextPool.stock, vKey, 1);
      emitChild(nextPool, fitLiquid);
    }
    return true;
  }

  private tryExpandSingleVehicleFittingPeel(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly vIdx: number;
    readonly vCount: number;
    readonly plan: readonly VehicleFittingPlan[];
    readonly fit: VehicleFittingPlan;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, vIdx, vCount, plan, fit, pushChild } = params;
    const vKey = `${VEHICLE_PREFIX}${vIdx}:${fit.id}`;
    const curCount = pool.stock.get(vKey) ?? 0;
    if (!(cone.vehicleKeys.has(vKey) && fit.removable && curCount >= 1)) {
      return;
    }
    const blocked = fit.blockedBy.some(
      (blockerId) => (pool.stock.get(`${VEHICLE_PREFIX}${vIdx}:${blockerId}`) ?? 0) >= curCount,
    );
    if (
      blocked ||
      (fit.qualities.length > 0 &&
        !poolMeetsQualities({
          index: this.index,
          state,
          pool,
          segments: this.segments,
          qualities: Object.fromEntries(fit.qualities),
          onPowerBindingTruncated: this.markPowerBindingTruncated,
        }))
    ) {
      return;
    }
    if (
      this.emitPoolVehiclePeelOverflowBranches({
        pool,
        prog,
        vIdx,
        vCount,
        curCount,
        vKey,
        plan,
        fit,
        cone,
        pushChild,
      })
    ) {
      return;
    }
    const nextPool = cloneFinitePool(pool);
    spendStock(nextPool.stock, vKey, 1);
    this.creditVehiclePeelOutputs({ nextPool, vIdx, vCount, plan, fit, cone });
    pushChild({ nextProg: prog, nextPool, costDelta: 0.5 });
  }

  private expandBoardingAndVehicleProducers(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, pushChild } = params;
    this.expandBoardingProducers(params);
    for (const [vIdx, veh] of this.world.vehicles.entries()) {
      const plan = cachedVehicleFittingPlan(this.index, veh);
      const vCount = this.countPoolVehiclesBySpecKey(pool, veh.specKey, veh.count);
      for (const fit of plan) {
        this.tryExpandSingleVehicleFittingPeel({ pool, prog, cone, state, vIdx, vCount, plan, fit, pushChild });
      }
    }
  }

  private countPoolVehiclesBySpecKey(pool: MutableFinitePool, specKey: string, directCount: number): number {
    return countPoolVehiclesBySpecKeyFromWorld(this.world, pool, specKey, directCount);
  }

  private appendPartialPoolTankOverflowHolders(params: {
    readonly pool: MutableFinitePool;
    readonly tankKey: string;
    readonly mounted: number;
    readonly cap: number;
    readonly targetLiquids: ReadonlyMap<string, number>;
    readonly holders: ConcreteOverflowHolder[];
    readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
  }): number {
    const { pool, tankKey, mounted, cap, targetLiquids, holders, extraHoldersForTotalCheck } = params;
    let usedCopies = 0;
    let remMounted = mounted;
    for (let i = 0; i < pool.vehicleTankOverflow.length; i += 1) {
      const e = pool.vehicleTankOverflow[i]!;
      if (e.tankKey !== tankKey || e.remainingCount <= 0) {
        continue;
      }
      usedCopies = addBoundedBinCount(usedCopies, e.remainingCount);
      const active =
        remMounted === Number.POSITIVE_INFINITY ? e.remainingCount : Math.min(e.remainingCount, remMounted);
      if (remMounted !== Number.POSITIVE_INFINITY) {
        remMounted = Math.max(0, remMounted - active);
      }
      const room = cap - e.volumeMicrolitres;
      if (active > 0 && room > EPSILON && targetLiquids.has(e.liquid)) {
        holders.push({ id: `vehTankPart:${i}`, capacity: room, count: active, accepts: [e.liquid], priority: 31 });
        extraHoldersForTotalCheck.push({ capacity: room, count: active, accepts: [e.liquid] });
      }
    }
    return usedCopies;
  }

  private appendSingleEmptyPoolTankFittingHolders(params: {
    readonly pool: MutableFinitePool;
    readonly tankKey: string;
    readonly mounted: number;
    readonly partVessel: NonNullable<ItemDef['vessel']>;
    readonly targetLiquids: ReadonlyMap<string, number>;
    readonly holders: ConcreteOverflowHolder[];
    readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
  }): void {
    const { pool, tankKey, mounted, partVessel, targetLiquids, holders, extraHoldersForTotalCheck } = params;
    const cap = partVessel.capacityMicrolitres;
    const usedCopies = this.appendPartialPoolTankOverflowHolders({
      pool,
      tankKey,
      mounted,
      cap,
      targetLiquids,
      holders,
      extraHoldersForTotalCheck,
    });
    const emptyCopies =
      mounted === Number.POSITIVE_INFINITY
        ? subtractInfiniteBounded(mounted, usedCopies)
        : Math.max(0, mounted - usedCopies);
    if (emptyCopies <= 0) {
      return;
    }
    const matchesTarget =
      partVessel.accepts === 'any' ? targetLiquids.size > 0 : partVessel.accepts.some((liq) => targetLiquids.has(liq));
    if (!matchesTarget) {
      return;
    }
    holders.push({
      id: `vehTankEmpty:${tankKey}`,
      capacity: cap,
      count: emptyCopies,
      accepts: partVessel.accepts,
      priority: 30,
    });
    extraHoldersForTotalCheck.push({ capacity: cap, count: emptyCopies, accepts: partVessel.accepts });
  }

  private appendSingleVehiclePoolTankOverflowHolders(params: {
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly vIdx: number;
    readonly vCount: number;
    readonly veh: WorldSources['vehicles'][number];
    readonly targetLiquids: ReadonlyMap<string, number>;
    readonly holders: ConcreteOverflowHolder[];
    readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
  }): void {
    const { pool, cone, vIdx, vCount, veh, targetLiquids, holders, extraHoldersForTotalCheck } = params;
    const plan = cachedVehicleFittingPlan(this.index, veh);
    for (const fit of plan) {
      const partVessel = this.index.registry.items.get(fit.part)?.vessel;
      if (!(partVessel && partVessel.capacityMicrolitres > 0)) {
        continue;
      }
      const mounted = mountedTankAccessibleCountInPool({
        pool,
        vehicleKeys: cone.vehicleKeys,
        vIdx,
        vCount,
        plan,
        fit,
      });
      if (mounted <= 0) {
        continue;
      }
      this.appendSingleEmptyPoolTankFittingHolders({
        pool,
        tankKey: `${vIdx}:${fit.id}`,
        mounted,
        partVessel,
        targetLiquids,
        holders,
        extraHoldersForTotalCheck,
      });
    }
  }

  private appendMountedPoolVehicleTankOverflowHolders(params: {
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly targetLiquids: ReadonlyMap<string, number>;
    readonly holders: ConcreteOverflowHolder[];
    readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
  }): void {
    const { pool, cone, targetLiquids, holders, extraHoldersForTotalCheck } = params;
    for (let vIdx = 0; vIdx < this.world.vehicles.length; vIdx += 1) {
      const veh = this.world.vehicles[vIdx]!;
      if (!cone.vehicleSpecs.has(veh.specKey)) {
        continue;
      }
      const vCount = this.countPoolVehiclesBySpecKey(pool, veh.specKey, veh.count);
      if (vCount <= 0) {
        continue;
      }
      this.appendSingleVehiclePoolTankOverflowHolders({
        pool,
        cone,
        vIdx,
        vCount,
        veh,
        targetLiquids,
        holders,
        extraHoldersForTotalCheck,
      });
    }
  }

  private collectStandingPoolGeneratorSinkEntries(
    pool: MutableFinitePool,
    cone: RelevanceCone,
    targetLiquids: ReadonlyMap<string, number>,
    state?: SkillClosureView,
  ): {
    readonly furnId: string;
    readonly liquid: string;
    readonly canBurnUnlimited: boolean;
    readonly finiteRoom: number;
  }[] {
    const out: {
      readonly furnId: string;
      readonly liquid: string;
      readonly canBurnUnlimited: boolean;
      readonly finiteRoom: number;
    }[] = [];
    for (const fId of cone.furniture) {
      const standing = poolFurnitureCount(pool, fId);
      if (standing <= 0) {
        continue;
      }
      const spec = resolveGeneratorHousingBurnSpec(this.index.registry, fId, state?.items);
      if (!(spec && targetLiquids.has(spec.liquid))) {
        continue;
      }
      if (spec.repairPlansTruncated && !spec.burnsWithoutService && !pool.repairedGenFurniture.has(fId)) {
        this.markPowerBindingTruncated();
      }
      const canBurnUnlimited =
        spec.canBurnMechanically && (spec.burnsWithoutService || pool.repairedGenFurniture.has(fId));
      const finiteRoom = computeGeneratorFiniteSinkRoom(pool, fId, standing, spec);
      if (canBurnUnlimited || finiteRoom > EPSILON) {
        out.push({ furnId: fId, liquid: spec.liquid, canBurnUnlimited, finiteRoom });
      }
    }
    return out;
  }

  private creditStandingPoolGeneratorOverflow(params: {
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly state?: SkillClosureView | undefined;
    readonly furnId: string;
    readonly liquid: string;
    readonly overflowMicrolitres: number;
  }): void {
    const { pool, cone, state, furnId, liquid, overflowMicrolitres } = params;
    pool.genOverflowUsed.set(furnId, addBoundedLiquid(pool.genOverflowUsed.get(furnId) ?? 0, overflowMicrolitres));
    if (!state) {
      return;
    }
    let rem = overflowMicrolitres;
    for (const mId of cone.machines) {
      if (rem <= EPSILON) {
        break;
      }
      for (const w of witnessesForFurniture(state, mId)) {
        rem = creditGeneratorWitnessNodesOverflow({ pool, witness: w, furnId, liquid, initialRem: rem });
      }
    }
  }

  private nonBurnablePoolPourCoveredWithoutLight(params: {
    readonly pool: MutableFinitePool;
    readonly vId: string;
    readonly def: ItemDef;
    readonly burnAccepts: readonly string[];
    readonly deductOneCopy: boolean;
  }): boolean {
    const { pool, vId, def, burnAccepts, deductOneCopy } = params;
    const { vessel } = def;
    if (!vessel || vessel.pour === undefined) {
      return true;
    }
    const nonBurnable = new Map<string, number>();
    for (const [liq, vol] of pool.pourableLiquids) {
      if (
        vol > EPSILON &&
        Number.isFinite(vol) &&
        !burnAccepts.includes(liq) &&
        (vessel.accepts === 'any' || vessel.accepts.includes(liq))
      ) {
        nonBurnable.set(liq, vol);
      }
    }
    if (nonBurnable.size === 0) {
      return true;
    }
    const check = unconsumedVesselCapacityCoversLiquids({
      index: this.index,
      liquidSpend: nonBurnable,
      vesselCountAfterSpend: (id) => {
        const cnt = serviceablePoolPourableVesselCount(this.index.registry, pool, id);
        if (id !== vId || !deductOneCopy || cnt === Number.POSITIVE_INFINITY) {
          return cnt;
        }
        return Math.max(0, cnt - 1);
      },
    });
    if (check.unproven) {
      this.markPowerBindingTruncated();
    }
    return check.ok;
  }

  private pushSelfEmptyPoolLiquidFuelLightBurnHolder(params: {
    readonly pool: MutableFinitePool;
    readonly vId: string;
    readonly def: ItemDef;
    readonly vessel: NonNullable<ItemDef['vessel']>;
    readonly burnAccepts: readonly string[];
    readonly extraPreSpendIgniterCycles: number;
    readonly holders: ConcreteOverflowHolder[];
    readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
  }): void {
    const { pool, vId, def, vessel, burnAccepts, extraPreSpendIgniterCycles, holders, extraHoldersForTotalCheck } =
      params;
    if (!poolLightNeedsFirestarter(def)) {
      holders.push({
        id: `lightBurnSelfEmpty:${vId}`,
        capacity: Number.POSITIVE_INFINITY,
        count: Number.POSITIVE_INFINITY,
        accepts: burnAccepts,
        priority: 4,
      });
      extraHoldersForTotalCheck.push({
        capacity: Number.POSITIVE_INFINITY,
        count: Number.POSITIVE_INFINITY,
        accepts: burnAccepts,
      });
      return;
    }
    const availCycles = addBoundedBinCount(
      availablePoolIgniterCycles(this.index, pool, vId),
      extraPreSpendIgniterCycles,
    );
    const remCycles = availCycles === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : availCycles - 1;
    if (remCycles <= 0) {
      return;
    }
    holders.push({
      id: `lightBurnSelfEmptyFire:${vId}`,
      capacity: vessel.capacityMicrolitres,
      count: remCycles,
      accepts: burnAccepts,
      priority: 4,
    });
    extraHoldersForTotalCheck.push({
      capacity: vessel.capacityMicrolitres,
      count: remCycles,
      accepts: burnAccepts,
    });
  }

  private appendSingleLiquidFuelLightBurnHolder(params: {
    readonly pool: MutableFinitePool;
    readonly vId: string;
    readonly targetLiquids: ReadonlyMap<string, number>;
    readonly spentBurnerIds: ReadonlySet<string> | undefined;
    readonly extraPreSpendIgniterCycles: number;
    readonly seen: Set<string>;
    readonly holders: ConcreteOverflowHolder[];
    readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
  }): void {
    const {
      pool,
      vId,
      targetLiquids,
      spentBurnerIds,
      extraPreSpendIgniterCycles,
      seen,
      holders,
      extraHoldersForTotalCheck,
    } = params;
    if (seen.has(vId)) {
      return;
    }
    seen.add(vId);
    const def = this.index.registry.items.get(vId);
    const vessel = def?.vessel;
    if (!(vessel && vessel.capacityMicrolitres > EPSILON && isPoolLiquidFuelLight(def))) {
      return;
    }
    const allBurnAccepts = def!.light!.liquidFuel!.accepts;
    const burnAccepts = allBurnAccepts.filter((liq) => targetLiquids.has(liq));
    if (burnAccepts.length === 0) {
      return;
    }
    const isSpent = spentBurnerIds?.has(vId) === true;
    const hasSurviving = serviceablePoolLightVesselCount(this.index, pool, vId, def) >= 1;
    if (!(isSpent || hasSurviving)) {
      if (hasPoolSelfBurnableSealedLightFill(pool, def!, vId)) {
        this.pushSelfEmptyPoolLiquidFuelLightBurnHolder({
          pool,
          vId,
          def: def!,
          vessel,
          burnAccepts,
          extraPreSpendIgniterCycles,
          holders,
          extraHoldersForTotalCheck,
        });
      }
      return;
    }
    if (
      !this.nonBurnablePoolPourCoveredWithoutLight({
        pool,
        vId,
        def: def!,
        burnAccepts: allBurnAccepts,
        deductOneCopy: !isSpent && hasSurviving,
      })
    ) {
      return;
    }
    if (!poolLightNeedsFirestarter(def)) {
      holders.push({
        id: `lightBurn:${vId}`,
        capacity: Number.POSITIVE_INFINITY,
        count: Number.POSITIVE_INFINITY,
        accepts: burnAccepts,
        priority: 5,
      });
      extraHoldersForTotalCheck.push({
        capacity: Number.POSITIVE_INFINITY,
        count: Number.POSITIVE_INFINITY,
        accepts: burnAccepts,
      });
      return;
    }
    const availCycles = addBoundedBinCount(
      availablePoolIgniterCycles(this.index, pool, isSpent ? undefined : vId),
      extraPreSpendIgniterCycles,
    );
    if (availCycles <= 0) {
      return;
    }
    holders.push({
      id: `lightBurnFire:${vId}`,
      capacity: vessel.capacityMicrolitres,
      count: availCycles,
      accepts: burnAccepts,
      priority: 5,
    });
    extraHoldersForTotalCheck.push({
      capacity: vessel.capacityMicrolitres,
      count: availCycles,
      accepts: burnAccepts,
    });
  }

  private appendPoolLiquidFuelLightBurnHolders(params: {
    readonly pool: MutableFinitePool;
    readonly targetLiquids: ReadonlyMap<string, number>;
    readonly spentBurnerIds: ReadonlySet<string> | undefined;
    readonly extraPreSpendIgniterCycles: number;
    readonly holders: ConcreteOverflowHolder[];
    readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
  }): void {
    const seen = new Set<string>();
    for (const vId of params.spentBurnerIds ?? []) {
      this.appendSingleLiquidFuelLightBurnHolder({ ...params, vId, seen });
    }
    for (const liq of params.targetLiquids.keys()) {
      for (const vId of this.index.fillableVesselsByLiquid.get(liq) ?? []) {
        this.appendSingleLiquidFuelLightBurnHolder({ ...params, vId, seen });
      }
    }
    for (const vId of this.index.anyFillableVessels) {
      this.appendSingleLiquidFuelLightBurnHolder({ ...params, vId, seen });
    }
  }

  private appendPoolSealedVesselOverflowHolders(params: {
    readonly pool: MutableFinitePool;
    readonly targetLiquids: ReadonlyMap<string, number>;
    readonly holders: ConcreteOverflowHolder[];
    readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
  }): void {
    const { pool, targetLiquids, holders, extraHoldersForTotalCheck } = params;
    for (let i = 0; i < pool.sealedFilledVessels.length; i += 1) {
      const sfv = pool.sealedFilledVessels[i]!;
      if (sfv.remainingCount <= 0 || !targetLiquids.has(sfv.liquid)) {
        continue;
      }
      const cap = this.index.registry.items.get(sfv.item)?.vessel?.capacityMicrolitres ?? 0;
      const room = cap - sfv.volumeMicrolitres;
      if (room > EPSILON) {
        holders.push({
          id: `sfv:${i}`,
          capacity: room,
          count: sfv.remainingCount,
          accepts: [sfv.liquid],
          priority: 20,
        });
        extraHoldersForTotalCheck.push({ capacity: room, count: sfv.remainingCount, accepts: [sfv.liquid] });
      }
    }
  }

  private appendPoolNonPourableOverflowHolders(
    pool: MutableFinitePool,
    targetLiquids: ReadonlyMap<string, number>,
    holders: ConcreteOverflowHolder[],
  ): void {
    const seen = new Set<string>();
    const addNonPour = (vId: string) => {
      if (seen.has(vId)) {
        return;
      }
      seen.add(vId);
      const vessel = this.index.registry.items.get(vId)?.vessel;
      if (!vessel || vessel.pour !== undefined || vessel.capacityMicrolitres <= EPSILON) {
        return;
      }
      const freeCopies = loosePoolServiceableNonSealedCopies(this.index, pool, vId);
      if (freeCopies > 0) {
        holders.push({
          id: `nonPour:${vId}`,
          capacity: vessel.capacityMicrolitres,
          count: freeCopies,
          accepts: vessel.accepts,
          priority: 10,
        });
      }
    };
    for (const liq of targetLiquids.keys()) {
      for (const vId of this.index.fillableVesselsByLiquid.get(liq) ?? []) {
        addNonPour(vId);
      }
    }
    for (const vId of this.index.anyFillableVessels) {
      addNonPour(vId);
    }
  }

  private buildPoolConcreteOverflowHolders(params: {
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly state?: SkillClosureView | undefined;
    readonly targetLiquids: ReadonlyMap<string, number>;
    readonly spentBurnerIds?: ReadonlySet<string> | undefined;
    readonly extraPreSpendIgniterCycles?: number | undefined;
  }): {
    readonly holders: ConcreteOverflowHolder[];
    readonly extraHoldersForTotalCheck: ExtraLiquidHolder[];
    readonly maxFirestarterCycles: number;
  } {
    const { pool, cone, state, targetLiquids, spentBurnerIds, extraPreSpendIgniterCycles = 0 } = params;
    const holders: ConcreteOverflowHolder[] = [];
    const extraHoldersForTotalCheck: ExtraLiquidHolder[] = [];
    for (const liq of targetLiquids.keys()) {
      const drained = pool.drainedReplenishingLiquid.get(liq) ?? 0;
      if (drained > EPSILON) {
        holders.push({ id: `drainedRepl:${liq}`, capacity: drained, count: 1, accepts: [liq], priority: 45 });
        extraHoldersForTotalCheck.push({ capacity: drained, count: 1, accepts: [liq] });
      }
    }
    for (const gen of this.collectStandingPoolGeneratorSinkEntries(pool, cone, targetLiquids, state)) {
      if (gen.canBurnUnlimited) {
        holders.push({
          id: `genBurn:${gen.furnId}`,
          capacity: Number.POSITIVE_INFINITY,
          count: 1,
          accepts: [gen.liquid],
          priority: 50,
        });
        extraHoldersForTotalCheck.push({ capacity: Number.POSITIVE_INFINITY, count: 1, accepts: [gen.liquid] });
      } else if (gen.finiteRoom > EPSILON) {
        holders.push({
          id: `genTank:${gen.furnId}`,
          capacity: gen.finiteRoom,
          count: 1,
          accepts: [gen.liquid],
          priority: 40,
        });
        extraHoldersForTotalCheck.push({ capacity: gen.finiteRoom, count: 1, accepts: [gen.liquid] });
      }
    }
    this.appendMountedPoolVehicleTankOverflowHolders({ pool, cone, targetLiquids, holders, extraHoldersForTotalCheck });
    this.appendPoolSealedVesselOverflowHolders({ pool, targetLiquids, holders, extraHoldersForTotalCheck });
    this.appendPoolNonPourableOverflowHolders(pool, targetLiquids, holders);
    this.appendPoolLiquidFuelLightBurnHolders({
      pool,
      targetLiquids,
      spentBurnerIds,
      extraPreSpendIgniterCycles,
      holders,
      extraHoldersForTotalCheck,
    });
    const maxFirestarterCycles = addBoundedBinCount(
      availablePoolIgniterCycles(this.index, pool),
      extraPreSpendIgniterCycles,
    );
    return { holders, extraHoldersForTotalCheck, maxFirestarterCycles };
  }

  private lookupPoolVehicleTankFittingCapacity(tankKey: string): number {
    const sep = tankKey.indexOf(':');
    if (sep <= 0) {
      return 0;
    }
    const vIdx = Number(tankKey.slice(0, sep));
    const fitId = tankKey.slice(sep + 1);
    const veh = this.world.vehicles[vIdx];
    if (!veh) {
      return 0;
    }
    const fit = cachedVehicleFittingPlan(this.index, veh).find((f) => f.id === fitId);
    return fit ? (this.index.registry.items.get(fit.part)?.vessel?.capacityMicrolitres ?? 0) : 0;
  }

  private applyPoolEmptyVehicleTankOverflowAllocation(params: {
    readonly target: MutableFinitePool;
    readonly tankKey: string;
    readonly liquid: string;
    readonly volumeMicrolitres: number;
    readonly copies: number;
    readonly pendingVtoAdds: VehicleTankOverflowPoolEntry[];
  }): void {
    const { target, tankKey, liquid, volumeMicrolitres, copies, pendingVtoAdds } = params;
    const cap = this.lookupPoolVehicleTankFittingCapacity(tankKey);
    if (cap <= EPSILON || copies <= 0 || volumeMicrolitres <= EPSILON) {
      return;
    }
    addPoolVehicleTankLiquid(target, liquid, volumeMicrolitres);
    let rem = volumeMicrolitres;
    const fullCopies = Math.min(copies, Math.floor((rem + EPSILON) / cap));
    if (fullCopies > 0) {
      pendingVtoAdds.push({ tankKey, liquid, volumeMicrolitres: cap, remainingCount: fullCopies });
      rem = Math.max(0, rem - fullCopies * cap);
    }
    if (rem > EPSILON && fullCopies < copies) {
      pendingVtoAdds.push({ tankKey, liquid, volumeMicrolitres: rem, remainingCount: 1 });
    }
  }

  private applyPoolPartialVehicleTankOverflowAllocation(params: {
    readonly target: MutableFinitePool;
    readonly vtoIdx: number;
    readonly volumeMicrolitres: number;
    readonly copies: number;
    readonly pendingVtoAdds: VehicleTankOverflowPoolEntry[];
  }): void {
    const { target, vtoIdx, volumeMicrolitres, copies, pendingVtoAdds } = params;
    const entry = target.vehicleTankOverflow[vtoIdx];
    if (!entry || entry.remainingCount <= 0 || copies <= 0 || volumeMicrolitres <= EPSILON) {
      return;
    }
    const cap = this.lookupPoolVehicleTankFittingCapacity(entry.tankKey);
    const room = cap - entry.volumeMicrolitres;
    if (room <= EPSILON) {
      return;
    }
    addPoolVehicleTankLiquid(target, entry.liquid, volumeMicrolitres);
    const used = entry.remainingCount === Number.POSITIVE_INFINITY ? copies : Math.min(entry.remainingCount, copies);
    if (entry.remainingCount !== Number.POSITIVE_INFINITY) {
      entry.remainingCount -= used;
    }
    let rem = volumeMicrolitres;
    const fullTops = Math.min(used, Math.floor((rem + EPSILON) / room));
    if (fullTops > 0) {
      pendingVtoAdds.push({
        tankKey: entry.tankKey,
        liquid: entry.liquid,
        volumeMicrolitres: cap,
        remainingCount: fullTops,
      });
      rem = Math.max(0, rem - fullTops * room);
    }
    if (rem > EPSILON && fullTops < used) {
      pendingVtoAdds.push({
        tankKey: entry.tankKey,
        liquid: entry.liquid,
        volumeMicrolitres: entry.volumeMicrolitres + rem,
        remainingCount: 1,
      });
    }
  }

  private applyNonBranchingPoolOverflowAlloc(params: {
    readonly branch: PoolOverflowBranchState;
    readonly cone: RelevanceCone;
    readonly state?: SkillClosureView | undefined;
    readonly alloc: ConcreteOverflowAllocation;
  }): void {
    const { branch, cone, state, alloc } = params;
    const { pool: target, pendingVtoAdds } = branch;
    if (alloc.holderId.startsWith('drainedRepl:')) {
      const liq = alloc.holderId.slice(12);
      const cur = target.drainedReplenishingLiquid.get(liq) ?? 0;
      if (cur !== Number.POSITIVE_INFINITY) {
        const rem = Math.max(0, cur - alloc.volumeMicrolitres);
        if (rem <= EPSILON) {
          target.drainedReplenishingLiquid.delete(liq);
        } else {
          target.drainedReplenishingLiquid.set(liq, rem);
        }
      }
    } else if (alloc.holderId.startsWith('pourPool:')) {
      addPoolPourableLiquid(target, alloc.liquid, alloc.volumeMicrolitres);
    } else if (alloc.holderId.startsWith('genTank:')) {
      this.creditStandingPoolGeneratorOverflow({
        pool: target,
        cone,
        state,
        furnId: alloc.holderId.slice(8),
        liquid: alloc.liquid,
        overflowMicrolitres: alloc.volumeMicrolitres,
      });
    } else if (alloc.holderId.startsWith('vehTankPart:')) {
      this.applyPoolPartialVehicleTankOverflowAllocation({
        target,
        vtoIdx: Number(alloc.holderId.slice(12)),
        volumeMicrolitres: alloc.volumeMicrolitres,
        copies: alloc.count,
        pendingVtoAdds,
      });
    } else if (alloc.holderId.startsWith('vehTankEmpty:')) {
      this.applyPoolEmptyVehicleTankOverflowAllocation({
        target,
        tankKey: alloc.holderId.slice(13),
        liquid: alloc.liquid,
        volumeMicrolitres: alloc.volumeMicrolitres,
        copies: alloc.count,
        pendingVtoAdds,
      });
    }
  }

  private dispatchSingleConcreteOverflowAllocationBranches(params: {
    readonly branches: readonly PoolOverflowBranchState[];
    readonly cone: RelevanceCone;
    readonly state?: SkillClosureView | undefined;
    readonly alloc: ConcreteOverflowAllocation;
  }): PoolOverflowBranchState[] {
    const { branches, cone, state, alloc } = params;
    if (alloc.holderId.startsWith('sfv:')) {
      const next: PoolOverflowBranchState[] = [];
      for (const branch of branches) {
        applyPoolSfvOverflowAllocationBranches({
          index: this.index,
          branch,
          alloc,
          out: next,
          onTruncated: this.markPowerBindingTruncated,
        });
      }
      return next;
    }
    if (alloc.holderId.startsWith('nonPour:')) {
      const next: PoolOverflowBranchState[] = [];
      for (const branch of branches) {
        applyPoolNonPourOverflowAllocationBranches({
          index: this.index,
          branch,
          alloc,
          out: next,
          onTruncated: this.markPowerBindingTruncated,
        });
      }
      return next;
    }
    for (const branch of branches) {
      this.applyNonBranchingPoolOverflowAlloc({ branch, cone, state, alloc });
    }
    return [...branches];
  }

  private finalizePoolOverflowBranches(
    branches: readonly PoolOverflowBranchState[],
    remDebit: number,
    touchedLiquids: ReadonlySet<string>,
  ): MutableFinitePool[] {
    const out: MutableFinitePool[] = [];
    for (const { pool, pendingSfvAdds, pendingVtoAdds } of branches) {
      if (remDebit > 0) {
        debitPoolIgniterCycles(this.index, pool, remDebit);
      }
      compactPoolSealedFilledVessels(pool);
      for (const add of pendingSfvAdds) {
        addPoolSealedFilledVessel(pool, add);
      }
      compactPoolVehicleTankOverflow(pool);
      for (const add of pendingVtoAdds) {
        addPoolVehicleTankOverflowEntry(pool, add);
      }
      for (const liq of touchedLiquids) {
        syncPoolLiquidKey(pool, liq);
      }
      out.push(pool);
    }
    return out;
  }

  private collectDistinctPoolBurnableSealedIndices(
    entries: readonly BrokenFilledVesselPoolEntry[],
    def: ItemDef,
    vId: string,
  ): number[] {
    const burnableIndices: number[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < entries.length; i += 1) {
      const sfv = entries[i]!;
      if (
        sfv.item !== vId ||
        sfv.remainingCount <= 0 ||
        sfv.volumeMicrolitres <= EPSILON ||
        !canPoolItemSelfBurnLiquid(def, sfv.liquid)
      ) {
        continue;
      }
      const sig = `${sfv.liquid}@${canonNum(sfv.volumeMicrolitres)}`;
      if (!seen.has(sig)) {
        seen.add(sig);
        burnableIndices.push(i);
      }
    }
    return burnableIndices;
  }

  private emitSelfEmptiedPoolLightChild(params: {
    readonly child: PoolOverflowBranchState;
    readonly vId: string;
    readonly sfvIdx: number;
    readonly touchedLiquids: Set<string>;
    readonly out: PoolOverflowBranchState[];
  }): void {
    const { child, vId, sfvIdx, touchedLiquids, out } = params;
    child.selfEmptiedLights.add(vId);
    const sfv = child.pool.sealedFilledVessels[sfvIdx]!;
    const origCount = sfv.remainingCount;
    const burnedLiq = sfv.liquid;
    const burnedVol = sfv.volumeMicrolitres;
    touchedLiquids.add(burnedLiq);
    if (sfv.remainingCount === Number.POSITIVE_INFINITY) {
      if (!isPoolReplenishingEmptyVessel(this.index.registry, child.pool.replenishing, vId)) {
        child.pool.freedSealedEmpty.set(vId, addBoundedBinCount(child.pool.freedSealedEmpty.get(vId) ?? 0, 1));
      }
    } else {
      sfv.remainingCount -= 1;
    }
    const matchingDonorCount = countMatchingPoolSealedEmbeddedDonors(
      child.pool.embeddedDonors,
      vId,
      burnedLiq,
      burnedVol,
    );
    applyDonorTransitionsToOverflowBranches({
      branch: child,
      matches: (d) =>
        Boolean(
          d.item === vId &&
            d.vesselFill &&
            !d.vesselFill.pourable &&
            !d.vesselFill.broken &&
            d.vesselFill.liquid === burnedLiq &&
            Math.abs(d.vesselFill.volumeMicrolitres - burnedVol) <= EPSILON,
        ),
      transitions: [{ copies: 1, nextFill: undefined }],
      nonDonorCount: computePoolFreeNonDonorCount(origCount, matchingDonorCount),
      preferNonDonorFirst: false,
      out,
      onTruncated: this.markPowerBindingTruncated,
    });
  }

  private applySelfEmptyPoolLightOverflowBranches(params: {
    readonly branches: readonly PoolOverflowBranchState[];
    readonly vId: string;
    readonly touchedLiquids: Set<string>;
  }): { readonly branches: PoolOverflowBranchState[]; readonly emptiedNow: boolean } {
    const { branches, vId, touchedLiquids } = params;
    const def = this.index.registry.items.get(vId);
    if (!def) {
      return { branches: [...branches], emptiedNow: false };
    }
    const out: PoolOverflowBranchState[] = [];
    let emptiedNow = false;
    for (const branch of branches) {
      if (branch.selfEmptiedLights.has(vId)) {
        out.push(branch);
        continue;
      }
      const burnableIndices = this.collectDistinctPoolBurnableSealedIndices(branch.pool.sealedFilledVessels, def, vId);
      if (burnableIndices.length === 0) {
        continue;
      }
      emptiedNow = true;
      for (let bIdx = 0; bIdx < burnableIndices.length; bIdx += 1) {
        const child = bIdx === burnableIndices.length - 1 ? branch : clonePoolOverflowBranch(branch);
        this.emitSelfEmptiedPoolLightChild({ child, vId, sfvIdx: burnableIndices[bIdx]!, touchedLiquids, out });
      }
    }
    return { branches: out, emptiedNow };
  }

  private applyPoolConcreteOverflowAllocationsBranches(params: {
    readonly target: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly state?: SkillClosureView | undefined;
    readonly allocations: readonly ConcreteOverflowAllocation[];
    readonly extraPreSpendIgniterCycles?: number | undefined;
  }): MutableFinitePool[] {
    const { target, cone, state, allocations, extraPreSpendIgniterCycles = 0 } = params;
    let branches: PoolOverflowBranchState[] = [
      { pool: target, pendingSfvAdds: [], pendingVtoAdds: [], selfEmptiedLights: new Set() },
    ];
    const touchedLiquids = new Set<string>();
    let fireCyclesUsed = 0;
    for (const alloc of allocations) {
      if (alloc.volumeMicrolitres <= EPSILON) {
        continue;
      }
      touchedLiquids.add(alloc.liquid);
      if (
        alloc.holderId.startsWith('genBurn:') ||
        alloc.holderId.startsWith('lightBurn:') ||
        alloc.holderId.startsWith('pourPoolInf:')
      ) {
        continue;
      }
      if (alloc.holderId.startsWith('lightBurnFire:')) {
        fireCyclesUsed = addBoundedBinCount(fireCyclesUsed, alloc.count);
        continue;
      }
      if (alloc.holderId.startsWith('lightBurnSelfEmpty:')) {
        ({ branches } = this.applySelfEmptyPoolLightOverflowBranches({
          branches,
          vId: alloc.holderId.slice(19),
          touchedLiquids,
        }));
        continue;
      }
      if (alloc.holderId.startsWith('lightBurnSelfEmptyFire:')) {
        let emptiedNow = false;
        ({ branches, emptiedNow } = this.applySelfEmptyPoolLightOverflowBranches({
          branches,
          vId: alloc.holderId.slice(23),
          touchedLiquids,
        }));
        fireCyclesUsed = addBoundedBinCount(fireCyclesUsed, addBoundedBinCount(alloc.count, emptiedNow ? 1 : 0));
        continue;
      }
      branches = this.dispatchSingleConcreteOverflowAllocationBranches({ branches, cone, state, alloc });
    }
    return this.finalizePoolOverflowBranches(
      branches,
      Math.max(0, fireCyclesUsed - extraPreSpendIgniterCycles),
      touchedLiquids,
    );
  }

  private buildPourableOverflowBranchPools(params: {
    readonly basePool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly state?: SkillClosureView | undefined;
    readonly currentPour: ReadonlyMap<string, number>;
    readonly branchPour: ReadonlyMap<string, number>;
    readonly allocations: readonly ConcreteOverflowAllocation[];
    readonly extraPreSpendIgniterCycles: number;
  }): MutableFinitePool[] {
    const { basePool, cone, state, currentPour, branchPour, allocations, extraPreSpendIgniterCycles } = params;
    const target = cloneFinitePool(basePool);
    for (const liq of currentPour.keys()) {
      const nextVol = branchPour.get(liq) ?? 0;
      if (nextVol > EPSILON) {
        target.pourableLiquids.set(liq, nextVol);
      } else {
        target.pourableLiquids.delete(liq);
      }
    }
    const pools = this.applyPoolConcreteOverflowAllocationsBranches({
      target,
      cone,
      state,
      allocations,
      extraPreSpendIgniterCycles,
    });
    for (const pool of pools) {
      for (const liq of currentPour.keys()) {
        syncPoolLiquidKey(pool, liq);
      }
    }
    return pools;
  }

  private emitPourableBranchOverflowPools(params: {
    readonly basePool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly state?: SkillClosureView | undefined;
    readonly currentPour: ReadonlyMap<string, number>;
    readonly branchPour: ReadonlyMap<string, number>;
    readonly holders: readonly ConcreteOverflowHolder[];
    readonly maxFirestarterCycles: number;
    readonly extraPreSpendIgniterCycles: number;
    readonly out: MutableFinitePool[];
  }): void {
    const {
      basePool,
      cone,
      state,
      currentPour,
      branchPour,
      holders,
      maxFirestarterCycles,
      extraPreSpendIgniterCycles,
      out,
    } = params;
    const overflowDemands = new Map<string, number>();
    for (const [liq, prevVol] of currentPour) {
      const ov = Math.max(0, prevVol - (branchPour.get(liq) ?? 0));
      if (ov > EPSILON) {
        overflowDemands.set(liq, ov);
      }
    }
    const result = findConcreteLiquidOverflowAssignments({ demands: overflowDemands, holders });
    if (result.unproven) {
      this.markPowerBindingTruncated();
    }
    if (!result.ok) {
      return;
    }
    for (const allocs of result.assignments) {
      if (countLightBurnFireCycles(allocs) <= maxFirestarterCycles) {
        for (const p of this.buildPourableOverflowBranchPools({
          basePool,
          cone,
          state,
          currentPour,
          branchPour,
          allocations: allocs,
          extraPreSpendIgniterCycles,
        })) {
          out.push(p);
        }
      }
    }
  }

  private computePoolSpentBurnerIds(
    pool: MutableFinitePool,
    spentLightPreServiceable: ReadonlyMap<string, number> | undefined,
  ): Set<string> | undefined {
    if (!spentLightPreServiceable || spentLightPreServiceable.size === 0) {
      return undefined;
    }
    const ids = new Set<string>();
    for (const [vId, preServ] of spentLightPreServiceable) {
      if (preServ <= 0) {
        continue;
      }
      const def = this.index.registry.items.get(vId);
      const postServ = serviceablePoolSelfBurnableLightCopies(this.index, pool, vId, def);
      if (preServ === Number.POSITIVE_INFINITY || postServ < preServ) {
        ids.add(vId);
      }
    }
    return ids.size > 0 ? ids : undefined;
  }

  private reconcilePoolPourableLiquidsAfterVesselSpend(params: {
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly state?: SkillClosureView | undefined;
    readonly spentLightPreServiceable?: ReadonlyMap<string, number> | undefined;
    readonly extraPreSpendIgniterCycles?: number | undefined;
  }): MutableFinitePool[] {
    const { pool, cone, state, spentLightPreServiceable, extraPreSpendIgniterCycles = 0 } = params;
    const currentPour = collectPositiveLiquids(pool.pourableLiquids);
    if (currentPour.size === 0) {
      return [pool];
    }
    const pourVesselCount = (vId: string): number => serviceablePoolPourableVesselCount(this.index.registry, pool, vId);
    const pourCheck = unconsumedVesselCapacityCoversLiquids({
      index: this.index,
      liquidSpend: currentPour,
      vesselCountAfterSpend: pourVesselCount,
    });
    if (pourCheck.unproven) {
      this.markPowerBindingTruncated();
    }
    if (pourCheck.ok) {
      return [pool];
    }
    const spentBurnerIds = this.computePoolSpentBurnerIds(pool, spentLightPreServiceable);
    const { holders, extraHoldersForTotalCheck, maxFirestarterCycles } = this.buildPoolConcreteOverflowHolders({
      pool,
      cone,
      state,
      targetLiquids: currentPour,
      spentBurnerIds,
      extraPreSpendIgniterCycles,
    });
    const totalCheck = unconsumedVesselCapacityCoversLiquids({
      index: this.index,
      liquidSpend: currentPour,
      vesselCountAfterSpend: (vId) => loosePoolServiceableNonSealedCopies(this.index, pool, vId),
      extraHolders: extraHoldersForTotalCheck,
    });
    if (totalCheck.unproven) {
      this.markPowerBindingTruncated();
    }
    if (!totalCheck.ok) {
      return [];
    }
    const pourBranches = computeVesselClampedLiquidBranches({
      index: this.index,
      currentLiquids: currentPour,
      vesselCount: pourVesselCount,
      onTruncated: this.markPowerBindingTruncated,
    });
    const out: MutableFinitePool[] = [];
    for (const branchPour of pourBranches) {
      this.emitPourableBranchOverflowPools({
        basePool: pool,
        cone,
        state,
        currentPour,
        branchPour,
        holders,
        maxFirestarterCycles,
        extraPreSpendIgniterCycles,
        out,
      });
    }
    return out;
  }

  private spendOnePoolItemClampingVessels(
    basePool: MutableFinitePool,
    cone: RelevanceCone,
    itemId: string,
    opts?: { readonly state?: SkillClosureView | undefined; readonly skipDonorBranching?: boolean | undefined },
  ): MutableFinitePool[] {
    const state = opts?.state;
    const skipDonorBranching = opts?.skipDonorBranching ?? false;
    const def = this.index.registry.items.get(itemId);
    const isVessel = def?.vessel !== undefined;
    let spentLightPreServiceable: Map<string, number> | undefined;
    let postBurnPools: MutableFinitePool[] = [basePool];
    if (isVessel) {
      if (isPoolLiquidFuelLight(def)) {
        const preServ = serviceablePoolSelfBurnableLightCopies(this.index, basePool, itemId, def);
        if (preServ > 0) {
          spentLightPreServiceable = new Map([[itemId, preServ]]);
        }
      }
      if (solidPoolVesselEligibleCount({ index: this.index, pool: basePool, def, itemId }) + EPSILON < 1) {
        return [];
      }
      postBurnPools = burnPoolSelfFuelForSolidVesselSpend({
        index: this.index,
        pool: basePool,
        def,
        itemId,
        spendCount: 1,
      }).pools;
    }
    const spent = spendPoolItemOnFrontier({
      registry: this.index.registry,
      pools: postBurnPools,
      itemId,
      amount: 1,
      trackedItemIds: [itemId],
      onTruncated: this.markPowerBindingTruncated,
      skipDonorBranching,
    });
    if (!isVessel) {
      return spent;
    }
    const out: MutableFinitePool[] = [];
    for (const p of spent) {
      out.push(
        ...this.reconcilePoolPourableLiquidsAfterVesselSpend({
          pool: p,
          cone,
          state,
          spentLightPreServiceable,
        }),
      );
    }
    return out;
  }

  private expandItemServingAndUnpack(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly itemId: string;
    readonly def: ItemDef;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, itemId, def, pushChild } = params;
    if (def.serving?.empty !== undefined && cone.items.has(def.serving.empty)) {
      for (const nextPool of this.spendOnePoolItemClampingVessels(cloneFinitePool(pool), cone, itemId)) {
        creditItemToPool({ index: this.index, pool: nextPool, itemId: def.serving.empty, count: 1, cone });
        pushChild({ nextProg: prog, nextPool, costDelta: 0.4 });
      }
    }
    if (
      def.unpack &&
      cone.items.has(def.unpack.item) &&
      poolMeetsQualities({
        index: this.index,
        state,
        pool,
        segments: this.segments,
        qualities: def.unpack.qualities,
        exclude: { item: itemId },
        onPowerBindingTruncated: this.markPowerBindingTruncated,
      })
    ) {
      for (const nextPool of this.spendOnePoolItemClampingVessels(cloneFinitePool(pool), cone, itemId)) {
        creditItemToPool({
          index: this.index,
          pool: nextPool,
          itemId: def.unpack.item,
          count: def.unpack.count,
          cone,
        });
        pushChild({ nextProg: prog, nextPool, costDelta: 0.4 });
      }
    }
  }

  private expandAtomicEmbeddedDonorOnPool(params: {
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly itemId: string;
    readonly donor: EmbeddedDonorPoolEntry;
    readonly operation: 'disassembly' | 'salvage';
    readonly skills: ReadonlyMap<string, number>;
    readonly allowAllSpill: boolean;
  }): MutableFinitePool[] {
    const { pool, cone, itemId, donor, operation, skills, allowAllSpill } = params;
    const { index } = this;
    const def = index.registry.items.get(itemId);
    if (!def) {
      return allowAllSpill ? [pool] : [];
    }
    const hasRecovery =
      operation === 'disassembly' ? Boolean(def.disassembly?.liquidRecovery) : Boolean(def.salvageLiquidRecovery);
    if (!hasRecovery) {
      return allowAllSpill ? [pool] : [];
    }
    const role = operation === 'disassembly' ? def.disassembly?.skill : def.salvageLiquidRecovery?.skill;
    const skillLevel =
      role !== undefined && claimed(index.registry.skills, role)
        ? (skills.get(role) ?? SKILL_LEVEL_MIN)
        : SKILL_LEVEL_MIN;
    const burnTimeGameSeconds = def.light?.burnTimeGameHours;
    const syntheticItem = {
      uid: 0,
      type: itemId,
      count: 1,
      condition: 1,
      craftedLiquids: donor.liquids.map((l) => ({ liquid: l.liquid, volumeMicrolitres: l.volumeMicrolitres })),
      ...(burnTimeGameSeconds === undefined || donor.burnShare >= 1
        ? {}
        : { burnRemainingGameSeconds: burnTimeGameSeconds * donor.burnShare }),
    };
    const outputs = disassemblyLiquidOutputs(index.registry, syntheticItem, skillLevel, {
      toolLevel: (q) => poolHandheldLevelForModifier(index, pool, q),
      operation,
    });
    return expandRecoveredPoolDonorLiquidStates({
      index,
      basePool: pool,
      cone,
      donorItem: itemId,
      outputs,
      allowAllSpill,
    });
  }

  private collectDistinctItemDonors(
    pool: MutableFinitePool,
    itemId: string,
  ): {
    readonly distinctDonors: { readonly idx: number; readonly donor: EmbeddedDonorPoolEntry }[];
    readonly totalDonorCount: number;
  } {
    const distinctDonors: { readonly idx: number; readonly donor: EmbeddedDonorPoolEntry }[] = [];
    const seenProfile = new Set<string>();
    let totalDonorCount = 0;
    for (let i = 0; i < pool.embeddedDonors.length; i += 1) {
      const d = pool.embeddedDonors[i]!;
      if (d.item !== itemId || d.remainingCount <= 0) {
        continue;
      }
      totalDonorCount =
        totalDonorCount === Number.POSITIVE_INFINITY || d.remainingCount === Number.POSITIVE_INFINITY
          ? Number.POSITIVE_INFINITY
          : totalDonorCount + d.remainingCount;
      const pKey = embeddedDonorProfileKey(d);
      if (!seenProfile.has(pKey)) {
        seenProfile.add(pKey);
        distinctDonors.push({ idx: i, donor: d });
      }
    }
    return { distinctDonors, totalDonorCount };
  }

  private trySelfBurnPoolFilledSealedDonor(params: {
    readonly basePool: MutableFinitePool;
    readonly donorItem: string;
    readonly def: ItemDef | undefined;
    readonly vf: EmbeddedDonorVesselFill;
  }): boolean {
    const { basePool, donorItem, def, vf } = params;
    if (!canPoolItemSelfBurnLiquid(def, vf.liquid)) {
      return false;
    }
    const needsFire = poolLightNeedsFirestarter(def);
    if (needsFire && availablePoolIgniterCycles(this.index, basePool, donorItem) < 1) {
      return false;
    }
    const match =
      basePool.sealedFilledVessels.find(
        (sfv) =>
          sfv.item === donorItem &&
          sfv.liquid === vf.liquid &&
          sfv.remainingCount > 0 &&
          Math.abs(sfv.volumeMicrolitres - vf.volumeMicrolitres) <= EPSILON,
      ) ??
      basePool.sealedFilledVessels.find(
        (sfv) => sfv.item === donorItem && sfv.liquid === vf.liquid && sfv.remainingCount > 0,
      );
    if (!match) {
      return false;
    }
    if (match.remainingCount !== Number.POSITIVE_INFINITY) {
      match.remainingCount -= 1;
    }
    compactPoolSealedFilledVessels(basePool);
    syncPoolLiquidKey(basePool, vf.liquid);
    if (needsFire) {
      debitPoolIgniterCycles(this.index, basePool, 1, donorItem);
    }
    return true;
  }

  private emitDonorLiquidRecoveryChildren(params: {
    readonly nextPool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly itemId: string;
    readonly donor: EmbeddedDonorPoolEntry;
    readonly outputs: readonly { readonly item: string; readonly count: number }[];
    readonly itemRelevant: boolean;
    readonly operation: 'disassembly' | 'salvage';
    readonly costDelta: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { nextPool, prog, cone, skills, itemId, donor, outputs, itemRelevant, operation, costDelta, pushChild } =
      params;
    const receivedPools = this.expandAtomicEmbeddedDonorOnPool({
      pool: nextPool,
      cone,
      itemId,
      donor,
      operation,
      skills,
      allowAllSpill: itemRelevant,
    });
    for (const recvPool of receivedPools) {
      for (const o of outputs) {
        creditItemToPool({ index: this.index, pool: recvPool, itemId: o.item, count: o.count, cone });
      }
      pushChild({ nextProg: prog, nextPool: recvPool, costDelta });
    }
  }

  private spendSinglePoolDonorItem(params: {
    readonly basePool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly itemId: string;
    readonly donor: EmbeddedDonorPoolEntry;
  }): MutableFinitePool[] {
    const { basePool, cone, itemId, donor } = params;
    if (donor.vesselFill && !donor.vesselFill.pourable) {
      const def = this.index.registry.items.get(itemId);
      if (!this.trySelfBurnPoolFilledSealedDonor({ basePool, donorItem: itemId, def, vf: donor.vesselFill })) {
        return [];
      }
      return spendPoolItemBranches({
        registry: this.index.registry,
        pool: basePool,
        itemId,
        amount: 1,
        onTruncated: this.markPowerBindingTruncated,
        skipDonorBranching: true,
      });
    }
    return this.spendOnePoolItemClampingVessels(basePool, cone, itemId, { skipDonorBranching: true });
  }

  private emitSingleDonorRecoveryBranch(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly itemId: string;
    readonly outputs: readonly { readonly item: string; readonly count: number }[];
    readonly itemRelevant: boolean;
    readonly hasLiquidRecovery: boolean;
    readonly operation: 'disassembly' | 'salvage';
    readonly costDelta: number;
    readonly idx: number;
    readonly donor: EmbeddedDonorPoolEntry;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const {
      pool,
      prog,
      cone,
      skills,
      itemId,
      outputs,
      itemRelevant,
      hasLiquidRecovery,
      operation,
      costDelta,
      idx,
      donor,
      pushChild,
    } = params;
    if (donor.vesselFill?.broken) {
      return;
    }
    const liqRelevant = hasLiquidRecovery && donor.liquids.some((l) => cone.liquids.has(l.liquid));
    if (!(itemRelevant || liqRelevant)) {
      return;
    }
    const basePool = cloneFinitePool(pool);
    const nextDonor = basePool.embeddedDonors[idx]!;
    if (nextDonor.remainingCount !== Number.POSITIVE_INFINITY) {
      nextDonor.remainingCount -= 1;
    }
    for (const nextPool of this.spendSinglePoolDonorItem({ basePool, cone, itemId, donor })) {
      if (!hasLiquidRecovery) {
        for (const o of outputs) {
          creditItemToPool({ index: this.index, pool: nextPool, itemId: o.item, count: o.count, cone });
        }
        pushChild({ nextProg: prog, nextPool, costDelta });
        continue;
      }
      this.emitDonorLiquidRecoveryChildren({
        nextPool,
        prog,
        cone,
        skills,
        itemId,
        donor,
        outputs,
        itemRelevant,
        operation,
        costDelta,
        pushChild,
      });
    }
  }

  private emitItemRecoveryBranches(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly skills: ReadonlyMap<string, number>;
    readonly itemId: string;
    readonly count: number;
    readonly outputs: readonly { readonly item: string; readonly count: number }[];
    readonly hasLiquidRecovery: boolean;
    readonly operation: 'disassembly' | 'salvage';
    readonly costDelta: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, itemId, count, outputs, costDelta, pushChild } = params;
    const itemRelevant = outputs.some((o) => cone.items.has(o.item));
    const { distinctDonors, totalDonorCount } = this.collectDistinctItemDonors(pool, itemId);

    const nonDonorCount =
      count === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.max(0, count - (totalDonorCount === Number.POSITIVE_INFINITY ? count : totalDonorCount));
    if (nonDonorCount > 0 && itemRelevant) {
      for (const nextPool of this.spendOnePoolItemClampingVessels(cloneFinitePool(pool), cone, itemId)) {
        for (const o of outputs) {
          creditItemToPool({ index: this.index, pool: nextPool, itemId: o.item, count: o.count, cone });
        }
        pushChild({ nextProg: prog, nextPool, costDelta });
      }
    }

    for (const { idx, donor } of distinctDonors) {
      this.emitSingleDonorRecoveryBranch({ ...params, itemRelevant, idx, donor });
    }
  }

  private expandSingleItemProducers(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly itemId: string;
    readonly count: number;
    readonly def: ItemDef;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, skills, itemId, count, def, pushChild } = params;
    this.expandItemServingAndUnpack(params);
    if (def.salvage || def.salvageLiquidRecovery) {
      this.emitItemRecoveryBranches({
        pool,
        prog,
        cone,
        skills,
        itemId,
        count,
        outputs: def.salvage ?? [],
        hasLiquidRecovery: Boolean(def.salvageLiquidRecovery),
        operation: 'salvage',
        costDelta: 0.6,
        pushChild,
      });
    }
    if (
      def.disassembly &&
      poolMeetsQualities({
        index: this.index,
        state,
        pool,
        segments: this.segments,
        qualities: def.disassembly.qualities,
        exclude: { item: itemId },
        onPowerBindingTruncated: this.markPowerBindingTruncated,
      })
    ) {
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
      this.emitItemRecoveryBranches({
        pool,
        prog,
        cone,
        skills,
        itemId,
        count,
        outputs,
        hasLiquidRecovery: Boolean(def.disassembly.liquidRecovery),
        operation: 'disassembly',
        costDelta: 0.5,
        pushChild,
      });
    }
  }

  private expandSingleUnlockedKeyedDoor(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly ukDoor: string;
    readonly cnt: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, ukDoor, cnt, pushChild } = params;
    const sep = ukDoor.indexOf('\0');
    if (sep <= 0) {
      return;
    }
    const furnId = ukDoor.slice(0, sep);
    const wantLockFurn = cone.lockedDoorFurniture.has(furnId);
    const wantLockKeyed = cone.lockedKeyedDoors.has(ukDoor);
    if (!(wantLockFurn || wantLockKeyed) || poolFurnitureCount(pool, furnId) < 1) {
      return;
    }
    const lockId = ukDoor.slice(sep + 1);
    const hasKey = (this.index.keysByLock.get(lockId) ?? []).some(
      (keyId) => this.world.replenishingItems.has(keyId) || (pool.stock.get(keyId) ?? 0) >= 1,
    );
    if (!hasKey) {
      return;
    }
    const next = cloneFinitePool(pool);
    const rem = cnt - 1;
    if (rem <= 0) {
      next.unlockedKeyedDoors.delete(ukDoor);
    } else {
      next.unlockedKeyedDoors.set(ukDoor, rem);
    }
    if (wantLockFurn) {
      addStock(next.lockedDoorFurniture, furnId, 1);
    }
    if (wantLockKeyed) {
      addStock(next.lockedKeyedDoors, ukDoor, 1);
    }
    pushChild({ nextProg: prog, nextPool: next, costDelta: 0.25 });
  }

  private expandDoorLocks(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    for (const [ukDoor, cnt] of params.pool.unlockedKeyedDoors) {
      if (cnt >= 1) {
        this.expandSingleUnlockedKeyedDoor({ ...params, ukDoor, cnt });
      }
    }
  }

  private spendRepairPlanPartsOnPool(
    pool: MutableFinitePool,
    partRequirements: readonly ServicePartRequirement[],
  ): PoolServiceRepairBranch[] {
    let branches: PoolServiceRepairBranch[] = [{ pool: cloneFinitePool(pool), spentCellBins: [] }];
    const trackedItemIds: string[] = [];
    for (const [itemId, mins] of groupRepairPartMinimums(partRequirements)) {
      trackedItemIds.push(itemId);
      mins.sort((a, b) => a - b);
      for (const minCond of mins) {
        branches = spendPoolServicePartStepUnique({
          registry: this.index.registry,
          branches,
          itemId,
          minCond,
          trackedItemIds,
          onTruncated: this.markPowerBindingTruncated,
        });
        if (branches.length === 0) {
          return [];
        }
      }
    }
    return branches;
  }

  private expandSingleGeneratorHousingRepairPlan(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly fId: string;
    readonly plan: NonNullable<NonNullable<ReturnType<typeof resolveGeneratorHousingBurnSpec>>['repairPlans']>[number];
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, state, skills, fId, plan, pushChild } = params;
    const skillsOk = Object.entries(plan.skills).every(
      ([role, lvl]) => !claimed(this.index.registry.skills, role) || (skills.get(role) ?? 0) >= lvl,
    );
    if (!skillsOk) {
      return;
    }
    for (const br of this.spendRepairPlanPartsOnPool(pool, plan.partRequirements)) {
      if (
        poolFurnitureCount(br.pool, fId) >= 1 &&
        poolMeetsQualities({
          index: this.index,
          state,
          pool: br.pool,
          segments: this.segments,
          qualities: plan.qualities,
          onPowerBindingTruncated: this.markPowerBindingTruncated,
        })
      ) {
        br.pool.repairedGenFurniture.add(fId);
        pushChild({ nextProg: prog, nextPool: br.pool, costDelta: 0.4 });
      }
    }
  }

  private expandPoolGeneratorHousingRepairActions(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, skills, pushChild } = params;
    for (const fId of cone.furniture) {
      if (pool.repairedGenFurniture.has(fId) || poolFurnitureCount(pool, fId) < 1) {
        continue;
      }
      const spec = resolveGeneratorHousingBurnSpec(this.index.registry, fId, state.items);
      if (!spec?.canBurnMechanically || spec.burnsWithoutService) {
        continue;
      }
      if (spec.repairPlansTruncated) {
        this.markPowerBindingTruncated();
      }
      for (const plan of spec.repairPlans ?? []) {
        this.expandSingleGeneratorHousingRepairPlan({ pool, prog, state, skills, fId, plan, pushChild });
      }
    }
  }

  private poolHasBlockedPourableDemand(pool: MutableFinitePool, cone: RelevanceCone): boolean {
    for (const liq of cone.liquids) {
      if (
        accessiblePoolVehicleTankLiquidForLiquid(this.index, pool, liq) > EPSILON &&
        !hasUnoccupiedPourableVesselInPool(this.index, pool, liq)
      ) {
        return true;
      }
    }
    for (const d of pool.embeddedDonors) {
      if (
        d.remainingCount > 0 &&
        d.liquids.some(
          (l) => cone.liquids.has(l.liquid) && !hasUnoccupiedPourableVesselInPool(this.index, pool, l.liquid),
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private tryOffloadSingleFinitePourableLiquid(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly otherLiq: string;
    readonly vol: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, otherLiq, vol, pushChild } = params;
    const { holders, maxFirestarterCycles } = this.buildPoolConcreteOverflowHolders({
      pool,
      cone,
      state,
      targetLiquids: new Map([[otherLiq, vol]]),
    });
    const take = Math.min(vol, maxOverflowRoomForLiquid(holders, otherLiq));
    if (take <= EPSILON) {
      return;
    }
    const result = findConcreteLiquidOverflowAssignments({ demands: new Map([[otherLiq, take]]), holders });
    if (result.unproven) {
      this.markPowerBindingTruncated();
    }
    if (!result.ok) {
      return;
    }
    for (const allocs of result.assignments) {
      if (countLightBurnFireCycles(allocs) > maxFirestarterCycles) {
        continue;
      }
      const next = cloneFinitePool(pool);
      const rem = vol - take;
      if (rem <= EPSILON) {
        next.pourableLiquids.delete(otherLiq);
      } else {
        next.pourableLiquids.set(otherLiq, rem);
      }
      for (const nextPool of this.applyPoolConcreteOverflowAllocationsBranches({
        target: next,
        cone,
        state,
        allocations: allocs,
      })) {
        syncPoolLiquidKey(nextPool, otherLiq);
        pushChild({ nextProg: prog, nextPool, costDelta: 0.25 });
      }
    }
  }

  private poolTankNeedsStandaloneDrain(params: {
    readonly cone: RelevanceCone;
    readonly vIdx: number;
    readonly fitId: string;
    readonly plan: readonly VehicleFittingPlan[];
    readonly fit: VehicleFittingPlan;
    readonly partVessel: NonNullable<ItemDef['vessel']>;
    readonly occupiedLiquid: string;
  }): boolean {
    const { cone, vIdx, fitId, plan, fit, partVessel, occupiedLiquid } = params;
    const req = cone.requiredReceivableVehicleTank;
    if (req !== undefined && req.vIdx === vIdx && req.fitId === fitId && occupiedLiquid !== req.liquid) {
      return true;
    }
    for (const liq of cone.liquids) {
      if (liq !== occupiedLiquid && (partVessel.accepts === 'any' || partVessel.accepts.includes(liq))) {
        return true;
      }
    }
    if (fit.removable && cone.items.has(fit.part)) {
      return true;
    }
    for (const o of fit.fillerOwners ?? []) {
      const oFit = plan.find((f) => f.id === o.ownerId);
      if (
        oFit?.removable &&
        (cone.items.has(oFit.part) || cone.vehicleBlockerKeys.has(`${VEHICLE_PREFIX}${vIdx}:${o.ownerId}`))
      ) {
        return true;
      }
    }
    return false;
  }

  private isDrainablePoolVehicleTankEntry(
    pool: MutableFinitePool,
    cone: RelevanceCone,
    e: VehicleTankOverflowPoolEntry,
  ): boolean {
    if (!(e.remainingCount > 0 && Number.isFinite(e.remainingCount) && e.volumeMicrolitres > EPSILON)) {
      return false;
    }
    if (!cone.liquids.has(e.liquid)) {
      return false;
    }
    const sep = e.tankKey.indexOf(':');
    if (sep <= 0) {
      return false;
    }
    const vIdx = Number(e.tankKey.slice(0, sep));
    const fitId = e.tankKey.slice(sep + 1);
    const veh = this.world.vehicles[vIdx];
    if (!(veh && cone.vehicleSpecs.has(veh.specKey))) {
      return false;
    }
    const vCount = this.countPoolVehiclesBySpecKey(pool, veh.specKey, veh.count);
    if (vCount <= 0) {
      return false;
    }
    const plan = cachedVehicleFittingPlan(this.index, veh);
    const fit = plan.find((f) => f.id === fitId);
    const partVessel = fit ? this.index.registry.items.get(fit.part)?.vessel : undefined;
    if (!(fit && partVessel && partVessel.capacityMicrolitres > 0)) {
      return false;
    }
    if (mountedTankAccessibleCountInPool({ pool, vehicleKeys: cone.vehicleKeys, vIdx, vCount, plan, fit }) <= 0) {
      return false;
    }
    return this.poolTankNeedsStandaloneDrain({
      cone,
      vIdx,
      fitId,
      plan,
      fit,
      partVessel,
      occupiedLiquid: e.liquid,
    });
  }

  private computeLoosePoolPourableRoomForLiquid(pool: MutableFinitePool, liquid: string, maxNeeded: number): number {
    if (maxNeeded <= EPSILON) {
      return 0;
    }
    const compatible = [...(this.index.fillableVesselsByLiquid.get(liquid) ?? []), ...this.index.anyFillableVessels];
    for (const candId of compatible) {
      if (serviceablePoolPourableVesselCount(this.index.registry, pool, candId) === Number.POSITIVE_INFINITY) {
        return maxNeeded;
      }
    }
    const testAdd = (delta: number): boolean => {
      const demand = new Map<string, number>(pool.pourableLiquids);
      demand.set(liquid, addBoundedLiquid(demand.get(liquid) ?? 0, delta));
      const res = unconsumedVesselCapacityCoversLiquids({
        index: this.index,
        liquidSpend: demand,
        vesselCountAfterSpend: (vId) => serviceablePoolPourableVesselCount(this.index.registry, pool, vId),
      });
      if (res.unproven) {
        this.markPowerBindingTruncated();
      }
      return res.ok;
    };
    if (testAdd(maxNeeded)) {
      return maxNeeded;
    }
    if (maxNeeded < 1 || !testAdd(1)) {
      return 0;
    }
    let lo = 1;
    let hi = Math.floor(maxNeeded) - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (testAdd(mid)) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return lo;
  }

  private expandPoolVehicleTankDrainToLoose(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, pushChild } = params;
    if (pool.vehicleTankOverflow.length === 0) {
      return;
    }
    const seen = new Set<string>();
    for (let i = 0; i < pool.vehicleTankOverflow.length; i += 1) {
      const e = pool.vehicleTankOverflow[i]!;
      if (!this.isDrainablePoolVehicleTankEntry(pool, cone, e)) {
        continue;
      }
      const sig = `${e.tankKey}\0${e.liquid}@${canonNum(e.volumeMicrolitres)}`;
      if (seen.has(sig)) {
        continue;
      }
      seen.add(sig);
      const take = this.computeLoosePoolPourableRoomForLiquid(pool, e.liquid, e.volumeMicrolitres);
      if (take <= EPSILON) {
        continue;
      }
      const next = cloneFinitePool(pool);
      const entry = next.vehicleTankOverflow[i]!;
      entry.remainingCount -= 1;
      const leftVol = Math.max(0, e.volumeMicrolitres - take);
      if (leftVol > EPSILON) {
        addPoolVehicleTankOverflowEntry(next, {
          tankKey: e.tankKey,
          liquid: e.liquid,
          volumeMicrolitres: leftVol,
          remainingCount: 1,
        });
      }
      compactPoolVehicleTankOverflow(next);
      debitFiniteLiquidMap(next.vehicleTankLiquids, e.liquid, take);
      addPoolPourableLiquid(next, e.liquid, take);
      syncPoolLiquidKey(next, e.liquid);
      pushChild({ nextProg: prog, nextPool: next, costDelta: 0.25 });
    }
  }

  private expandBlockedFinitePourableOffloads(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, pushChild } = params;
    const hasBlocked = this.poolHasBlockedPourableDemand(pool, cone);
    const hasBlockedDrainableTank = pool.vehicleTankOverflow.some(
      (e) =>
        this.isDrainablePoolVehicleTankEntry(pool, cone, e) &&
        this.computeLoosePoolPourableRoomForLiquid(pool, e.liquid, e.volumeMicrolitres) < e.volumeMicrolitres - EPSILON,
    );
    for (const [otherLiq, vol] of pool.pourableLiquids) {
      if (
        vol > EPSILON &&
        Number.isFinite(vol) &&
        (hasBlocked || (pool.drainedReplenishingLiquid.get(otherLiq) ?? 0) > EPSILON || hasBlockedDrainableTank)
      ) {
        this.tryOffloadSingleFinitePourableLiquid({ pool, prog, cone, state, otherLiq, vol, pushChild });
      }
    }
  }

  private minNeededPoolPourableCopiesOfSelf(pool: MutableFinitePool, selfId: string, selfCount: number): number {
    if (selfCount <= 0 || pool.pourableLiquids.size === 0) {
      return 0;
    }
    const coversWith = (capSelf: number): boolean => {
      const res = unconsumedVesselCapacityCoversLiquids({
        index: this.index,
        liquidSpend: pool.pourableLiquids,
        vesselCountAfterSpend: (vId) =>
          vId === selfId ? capSelf : serviceablePoolPourableVesselCount(this.index.registry, pool, vId),
      });
      if (res.unproven) {
        this.markPowerBindingTruncated();
      }
      return res.ok;
    };
    if (coversWith(0)) {
      return 0;
    }
    let lo = 1;
    let hi = selfCount;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (coversWith(mid)) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }
    return lo;
  }

  private computeOrdinaryPoolPourableRoomForReplenishingDrain(params: {
    readonly pool: MutableFinitePool;
    readonly selfId: string;
    readonly liquid: string;
    readonly volumeMicrolitres: number;
  }): { readonly infinite: boolean; readonly finiteRoom: number } {
    const { pool, selfId, liquid, volumeMicrolitres } = params;
    const compatible = [...(this.index.fillableVesselsByLiquid.get(liquid) ?? []), ...this.index.anyFillableVessels];
    for (const candId of compatible) {
      if (
        candId !== selfId &&
        serviceablePoolPourableVesselCount(this.index.registry, pool, candId) === Number.POSITIVE_INFINITY
      ) {
        return { infinite: true, finiteRoom: 0 };
      }
    }
    const selfCount = serviceablePoolPourableVesselCount(this.index.registry, pool, selfId);
    const selfCap = Number.isFinite(selfCount) ? this.minNeededPoolPourableCopiesOfSelf(pool, selfId, selfCount) : 0;
    const testAdd = (delta: number): boolean => {
      const demand = new Map<string, number>(pool.pourableLiquids);
      demand.set(liquid, addBoundedLiquid(demand.get(liquid) ?? 0, delta));
      const res = unconsumedVesselCapacityCoversLiquids({
        index: this.index,
        liquidSpend: demand,
        vesselCountAfterSpend: (vId) =>
          vId === selfId ? selfCap : serviceablePoolPourableVesselCount(this.index.registry, pool, vId),
      });
      if (res.unproven) {
        this.markPowerBindingTruncated();
      }
      return res.ok;
    };
    if (testAdd(volumeMicrolitres)) {
      return { infinite: false, finiteRoom: volumeMicrolitres };
    }
    if (volumeMicrolitres < 1 || !testAdd(1)) {
      return { infinite: false, finiteRoom: 0 };
    }
    let lo = 1;
    let hi = Math.floor(volumeMicrolitres) - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (testAdd(mid)) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return { infinite: false, finiteRoom: lo };
  }

  private poolAllocationsUseOnlyUnboundedHolders(
    allocs: readonly ConcreteOverflowAllocation[],
    holders: readonly ConcreteOverflowHolder[],
  ): boolean {
    if (allocs.length === 0) {
      return false;
    }
    const byId = new Map<string, ConcreteOverflowHolder>();
    for (const h of holders) {
      byId.set(h.id, h);
    }
    return allocs.every(
      (a) =>
        a.holderId.startsWith('genBurn:') ||
        a.holderId.startsWith('lightBurn:') ||
        a.holderId.startsWith('pourPoolInf:') ||
        byId.get(a.holderId)?.count === Number.POSITIVE_INFINITY,
    );
  }

  private appendPoolReplenishingPourRoomHolder(params: {
    readonly pool: MutableFinitePool;
    readonly vId: string;
    readonly entry: { readonly liquid: string; readonly volumeMicrolitres: number };
    readonly holders: ConcreteOverflowHolder[];
  }): void {
    const { pool, vId, entry, holders } = params;
    const pourRoom = this.computeOrdinaryPoolPourableRoomForReplenishingDrain({
      pool,
      selfId: vId,
      liquid: entry.liquid,
      volumeMicrolitres: entry.volumeMicrolitres,
    });
    if (pourRoom.infinite) {
      holders.push({
        id: `pourPoolInf:${entry.liquid}`,
        capacity: Number.POSITIVE_INFINITY,
        count: 1,
        accepts: [entry.liquid],
        priority: 15,
      });
    } else if (pourRoom.finiteRoom > EPSILON) {
      holders.push({
        id: `pourPool:${entry.liquid}`,
        capacity: pourRoom.finiteRoom,
        count: 1,
        accepts: [entry.liquid],
        priority: 15,
      });
    }
  }

  private tryOffloadReplenishingPourableEntry(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly vId: string;
    readonly entry: { readonly liquid: string; readonly volumeMicrolitres: number };
    readonly seenReplDrain: Set<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, vId, entry, seenReplDrain, pushChild } = params;
    const key = `${vId}\0${entry.liquid}\0${entry.volumeMicrolitres}`;
    if (
      seenReplDrain.has(key) ||
      entry.volumeMicrolitres <= EPSILON ||
      !pool.infinitePourableLiquids.has(entry.liquid) ||
      ((pool.extraEmptyVessels.get(vId) ?? 0) === Number.POSITIVE_INFINITY &&
        (pool.extraServiceableEmptyVessels.get(vId) ?? 0) === Number.POSITIVE_INFINITY)
    ) {
      return;
    }
    seenReplDrain.add(key);
    const demands = new Map([[entry.liquid, entry.volumeMicrolitres]]);
    const { holders, maxFirestarterCycles } = this.buildPoolConcreteOverflowHolders({
      pool,
      cone,
      state,
      targetLiquids: demands,
    });
    this.appendPoolReplenishingPourRoomHolder({ pool, vId, entry, holders });
    const result = findConcreteLiquidOverflowAssignments({
      demands,
      holders,
      allowFiniteAlternativesToUnbounded: false,
    });
    if (result.unproven) {
      this.markPowerBindingTruncated();
    }
    if (!result.ok) {
      return;
    }
    for (const allocs of result.assignments) {
      if (countLightBurnFireCycles(allocs) > maxFirestarterCycles) {
        continue;
      }
      const next = cloneFinitePool(pool);
      if (this.poolAllocationsUseOnlyUnboundedHolders(allocs, holders)) {
        next.extraEmptyVessels.set(vId, Number.POSITIVE_INFINITY);
        next.extraServiceableEmptyVessels.set(vId, Number.POSITIVE_INFINITY);
      } else {
        addStock(next.extraEmptyVessels, vId, 1);
        addStock(next.extraServiceableEmptyVessels, vId, 1);
      }
      for (const nextPool of this.applyPoolConcreteOverflowAllocationsBranches({
        target: next,
        cone,
        state,
        allocations: allocs,
      })) {
        pushChild({ nextProg: prog, nextPool, costDelta: 0.25 });
      }
    }
  }

  private tryClaimDrainedPoolReplenishingEntry(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly vId: string;
    readonly entry: { readonly liquid: string; readonly volumeMicrolitres: number };
    readonly seenClaim: Set<string>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, vId, entry, seenClaim, pushChild } = params;
    const drained = pool.drainedReplenishingLiquid.get(entry.liquid) ?? 0;
    if (!Number.isFinite(drained) || drained + EPSILON < entry.volumeMicrolitres) {
      return;
    }
    const key = `${vId}\0${entry.liquid}\0${entry.volumeMicrolitres}`;
    if (seenClaim.has(key)) {
      return;
    }
    seenClaim.add(key);
    const next = cloneFinitePool(pool);
    const rem = Math.max(0, drained - entry.volumeMicrolitres);
    if (rem <= EPSILON) {
      next.drainedReplenishingLiquid.delete(entry.liquid);
    } else {
      next.drainedReplenishingLiquid.set(entry.liquid, rem);
    }
    addStock(next.extraEmptyVessels, vId, 1);
    addStock(next.extraServiceableEmptyVessels, vId, 1);
    pushChild({ nextProg: prog, nextPool: next, costDelta: 0.1 });
  }

  private expandReplenishingPourableDrainOffloads(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, pushChild } = params;
    if (!pool.replenishing) {
      return;
    }
    const seenReplDrain = new Set<string>();
    const seenClaim = new Set<string>();
    for (const vId of cone.items) {
      if (
        isPoolReplenishingEmptyVessel(this.index.registry, pool.replenishing, vId) &&
        isPoolReplenishingServiceableEmptyVessel(this.index.registry, pool.replenishing, vId)
      ) {
        continue;
      }
      for (const entry of effectivePoolReplenishingFilledPourableEntries(
        this.index.registry,
        this.world,
        pool.replenishing,
        vId,
      )) {
        this.tryOffloadReplenishingPourableEntry({ pool, prog, cone, state, vId, entry, seenReplDrain, pushChild });
        this.tryClaimDrainedPoolReplenishingEntry({ pool, prog, vId, entry, seenClaim, pushChild });
      }
    }
  }

  private expandPoolPourableOffloadActions(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    this.expandBlockedFinitePourableOffloads(params);
    this.expandPoolVehicleTankDrainToLoose(params);
    this.expandReplenishingPourableDrainOffloads(params);
  }

  private expandNonCraftProducers(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, skills, pushChild } = params;
    const { index } = this;
    for (const fId of cone.furniture) {
      const def = index.registry.furniture.get(fId);
      if (!def) {
        continue;
      }
      this.expandFurnitureTakeApartAndRuin({ pool, prog, cone, state, skills, fId, def, pushChild });
      this.expandFurnitureHousingSlots({ pool, prog, cone, state, skills, fId, pushChild });
    }
    this.expandConditionalBlockerRemovals({ pool, prog, cone, state, skills, pushChild });
    this.expandPoolGeneratorHousingRepairActions({ pool, prog, cone, state, skills, pushChild });
    this.expandPoolPourableOffloadActions({ pool, prog, cone, state, pushChild });
    this.expandDoorLocks({ pool, prog, cone, pushChild });
    this.expandBoardingAndVehicleProducers({ pool, prog, cone, state, skills, pushChild });
    for (const itemId of cone.items) {
      const count = pool.stock.get(itemId) ?? 0;
      const def = count >= 1 ? index.registry.items.get(itemId) : undefined;
      if (def) {
        this.expandSingleItemProducers({ pool, prog, cone, state, skills, itemId, count, def, pushChild });
      }
    }
  }

  private applyRecipeResultToPool(pool: MutableFinitePool, cone: RelevanceCone, recipe: RecipeDef, runs: number): void {
    if (isRepairRecipe(recipe)) {
      return;
    }
    if ('item' in recipe.result) {
      creditItemToPool({
        index: this.index,
        pool,
        itemId: recipe.result.item,
        count: recipe.result.count * runs,
        cone,
      });
    } else if ('entity' in recipe.result && cone.furniture.has(recipe.result.entity)) {
      addStock(pool.stock, `${FURN_REM_PREFIX}${recipe.result.entity}`, runs);
      addStock(pool.stock, `${PROD_FURN_PREFIX}${recipe.result.entity}`, runs);
    } else if ('block' in recipe.result && cone.blocks.has(recipe.result.block)) {
      addStock(pool.stock, `${BLOCK_PREFIX}${recipe.result.block}`, runs);
    }
  }

  private debitRecipeLiquidsOnPools(params: {
    readonly pools: readonly MutableFinitePool[];
    readonly cone: RelevanceCone;
    readonly liquids: ReadonlyMap<string, number>;
    readonly multiplier: number;
  }): MutableFinitePool[] {
    const { pools, cone, liquids, multiplier } = params;
    const scaledLiquids = new Map<string, number>();
    for (const [liq, vol] of liquids) {
      if (vol * multiplier > EPSILON) {
        scaledLiquids.set(liq, vol * multiplier);
      }
    }
    const out: MutableFinitePool[] = [];
    for (const p of pools) {
      if (
        !canDrawPoolCraftingLiquids({
          index: this.index,
          pool: p,
          liquidSpend: scaledLiquids,
          onTruncated: this.markPowerBindingTruncated,
        })
      ) {
        continue;
      }
      for (const nextPool of debitPoolCraftingLiquidsBranches({
        index: this.index,
        pool: p,
        cone,
        liquidSpend: scaledLiquids,
        onTruncated: this.markPowerBindingTruncated,
      })) {
        out.push(nextPool);
      }
    }
    return out;
  }

  private collectPreSpendLightAndIgniterBudget(
    basePool: MutableFinitePool,
    inputs: AggregatedInputs,
    multiplier: number,
  ): {
    readonly spentLightPreServiceable: Map<string, number>;
    readonly remExtraIgniterCycles: number;
  } {
    const spentLightPreServiceable = new Map<string, number>();
    let remExtraIgniterCycles = 0;
    for (const [id, cnt] of inputs.items) {
      const amount = cnt * multiplier;
      if (amount <= EPSILON) {
        continue;
      }
      const def = this.index.registry.items.get(id);
      if (def?.vessel && isPoolLiquidFuelLight(def) && !spentLightPreServiceable.has(id)) {
        const preServ = serviceablePoolSelfBurnableLightCopies(this.index, basePool, id, def);
        if (preServ > 0) {
          spentLightPreServiceable.set(id, preServ);
        }
      }
      remExtraIgniterCycles = addPreSpendIgniterCyclesForInput({
        basePool,
        id,
        def,
        amount,
        curExtra: remExtraIgniterCycles,
      });
    }
    return { spentLightPreServiceable, remExtraIgniterCycles };
  }

  private spendRecipeItemsOnPoolFrontier(params: {
    readonly basePool: MutableFinitePool;
    readonly inputs: AggregatedInputs;
    readonly multiplier: number;
    readonly initialExtraIgniterCycles: number;
  }): {
    readonly pools: MutableFinitePool[];
    readonly spentVessel: boolean;
    readonly remExtraIgniterCycles: number;
  } {
    const { basePool, inputs, multiplier, initialExtraIgniterCycles } = params;
    let pools: MutableFinitePool[] = [cloneFinitePool(basePool)];
    const trackedItemIds: string[] = [];
    let spentVessel = false;
    let remExtraIgniterCycles = initialExtraIgniterCycles;
    for (const [id, cnt] of inputs.items) {
      const def = this.index.registry.items.get(id);
      const amount = cnt * multiplier;
      if (def?.vessel !== undefined && amount > EPSILON) {
        spentVessel = true;
        const { pools: eligiblePools, maxBurned } = filterAndBurnSolidVesselPools({
          index: this.index,
          pools,
          def,
          id,
          amount,
          extraIgniterCycles: remExtraIgniterCycles,
        });
        pools = eligiblePools;
        remExtraIgniterCycles = decrementExtraIgniterBudget(def, maxBurned, remExtraIgniterCycles);
        if (pools.length === 0) {
          return { pools: [], spentVessel, remExtraIgniterCycles };
        }
      }
      if (!trackedItemIds.includes(id)) {
        trackedItemIds.push(id);
      }
      pools = spendPoolItemOnFrontier({
        registry: this.index.registry,
        pools,
        itemId: id,
        amount,
        trackedItemIds,
        onTruncated: this.markPowerBindingTruncated,
      });
      if (pools.length === 0) {
        return { pools: [], spentVessel, remExtraIgniterCycles };
      }
    }
    return { pools, spentVessel, remExtraIgniterCycles };
  }

  private spendRecipeInputsFromPoolBranches(params: {
    readonly basePool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly inputs: AggregatedInputs;
    readonly multiplier?: number | undefined;
    readonly state?: SkillClosureView | undefined;
  }): MutableFinitePool[] {
    const { basePool, cone, inputs, multiplier = 1, state } = params;
    const { spentLightPreServiceable, remExtraIgniterCycles: initialExtraIgniterCycles } =
      this.collectPreSpendLightAndIgniterBudget(basePool, inputs, multiplier);
    const {
      pools: itemSpentPools,
      spentVessel,
      remExtraIgniterCycles,
    } = this.spendRecipeItemsOnPoolFrontier({ basePool, inputs, multiplier, initialExtraIgniterCycles });
    if (itemSpentPools.length === 0) {
      return [];
    }
    const pools = spentVessel
      ? itemSpentPools.flatMap((p) =>
          this.reconcilePoolPourableLiquidsAfterVesselSpend({
            pool: p,
            cone,
            state,
            spentLightPreServiceable,
            extraPreSpendIgniterCycles: remExtraIgniterCycles,
          }),
        )
      : itemSpentPools;
    if (inputs.liquids.size === 0) {
      return pools;
    }
    return this.debitRecipeLiquidsOnPools({ pools, cone, liquids: inputs.liquids, multiplier });
  }

  private copyPoolContents(dst: MutableFinitePool, src: MutableFinitePool): void {
    const replaceMap = <V>(target: Map<string, V>, from: ReadonlyMap<string, V>): void => {
      target.clear();
      for (const [k, v] of from) {
        target.set(k, v);
      }
    };
    replaceMap(dst.stock, src.stock);
    replaceMap(dst.liquids, src.liquids);
    replaceMap(dst.pourableLiquids, src.pourableLiquids);
    dst.infinitePourableLiquids.clear();
    for (const liq of src.infinitePourableLiquids) {
      dst.infinitePourableLiquids.add(liq);
    }
    replaceMap(dst.vehicleTankLiquids, src.vehicleTankLiquids);
    dst.vehicleTankOverflow.length = 0;
    dst.vehicleTankOverflow.push(...src.vehicleTankOverflow.map((e) => ({ ...e })));
    dst.openedVehicleTanks.clear();
    for (const [k, v] of src.openedVehicleTanks) {
      dst.openedVehicleTanks.set(k, cloneOpenedVehicleTankState(v));
    }
    dst.sealedFilledVessels.length = 0;
    dst.sealedFilledVessels.push(...src.sealedFilledVessels);
    replaceMap(dst.freedSealedEmpty, src.freedSealedEmpty);
    replaceMap(dst.extraEmptyVessels, src.extraEmptyVessels);
    replaceMap(dst.extraServiceableEmptyVessels, src.extraServiceableEmptyVessels);
    replaceMap(dst.drainedReplenishingLiquid, src.drainedReplenishingLiquid);
    dst.usedIgniterCycles.clear();
    for (const [k, v] of src.usedIgniterCycles) {
      dst.usedIgniterCycles.set(k, { ...v });
    }
    replaceMap(dst.genOverflowUsed, src.genOverflowUsed);
    replaceMap(dst.damagedItems, src.damagedItems);
    replaceMap(dst.pristineItems, src.pristineItems);
    replaceMap(dst.consumableCells, src.consumableCells);
    dst.embeddedDonors.length = 0;
    dst.embeddedDonors.push(...src.embeddedDonors);
    dst.brokenFilledVessels.length = 0;
    dst.brokenFilledVessels.push(...src.brokenFilledVessels);
    replaceMap(dst.powerGenFuel, src.powerGenFuel);
  }

  private spendRecipeInputsFromPool(params: {
    readonly pool: MutableFinitePool;
    readonly cone: RelevanceCone;
    readonly inputs: AggregatedInputs;
    readonly multiplier?: number | undefined;
    readonly state?: SkillClosureView | undefined;
  }): boolean {
    const { pool, cone, inputs, multiplier = 1, state } = params;
    const branches = this.spendRecipeInputsFromPoolBranches({ basePool: pool, cone, inputs, multiplier, state });
    const [chosen] = branches;
    if (!chosen) {
      return false;
    }
    this.copyPoolContents(pool, chosen);
    return true;
  }

  private spendOperatingPlanCellDrains(pool: MutableFinitePool, op: OperatingCostPlan): boolean {
    for (const drain of op.cellDrains) {
      const cDef = this.index.registry.items.get(drain.itemId)?.consumable;
      const keepZero = Boolean(cDef?.rechargeable) || this.index.furnitureAcceptingPart.has(drain.itemId);
      const mpc = cDef?.rechargeable?.microjoulesPerCharge;
      const baseEnergy =
        mpc === undefined
          ? undefined
          : (drain.fromEnergyMicrojoules ??
            quantizeBatteryMicrojoules(this.index.registry, drain.itemId, drain.fromCharge)!);
      const toEnergyMicrojoules =
        baseEnergy === undefined
          ? undefined
          : drawBatteryMicrojoules(this.index.registry, drain.itemId, baseEnergy, drain.drain);
      const toCharge =
        toEnergyMicrojoules !== undefined && mpc !== undefined
          ? toEnergyMicrojoules / mpc
          : Math.max(0, drain.fromCharge - drain.drain);
      if (
        !replaceCellCharge({
          pool,
          itemId: drain.itemId,
          fromCharge: drain.fromCharge,
          toCharge,
          fromEnergyMicrojoules: drain.fromEnergyMicrojoules,
          toEnergyMicrojoules,
          condition: drain.condition,
          maxCondition: drain.maxCondition,
          maxInclusive: drain.maxInclusive,
          conditionSupport: drain.conditionSupport,
          keepZero,
        })
      ) {
        return false;
      }
    }
    return true;
  }

  private emitRecipeMacroBatchTransition(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly recipe: RecipeDef;
    readonly inputs: AggregatedInputs;
    readonly awards: readonly PracticeAward[];
    readonly skills: ReadonlyMap<string, number>;
    readonly costDelta: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, state, recipe, inputs, awards, skills, costDelta, pushChild } = params;
    for (const itemId of inputs.items.keys()) {
      if (poolItemSpendHasAmbiguousBins(pool, itemId)) {
        return;
      }
    }
    const runsNeeded = this.runsNeededForNextLevel(prog, awards, cone.roles);
    const extraRuns = runsNeeded >= 2 ? this.affordableUnpoweredBatchRuns(pool, inputs, recipe, runsNeeded) : 0;
    if (extraRuns < 2) {
      return;
    }
    const batchPool = cloneFinitePool(pool);
    if (!this.spendRecipeInputsFromPool({ pool: batchPool, cone, inputs, multiplier: extraRuns, state })) {
      return;
    }
    if (isRepairRecipe(recipe) && !repairTargetPresentInPool(batchPool, recipe)) {
      return;
    }
    const stillOperable = resolveOperatingCostPlans({
      index: this.index,
      recipe,
      postSpendPool: batchPool,
      state,
      segments: this.segments,
      skills,
      onPowerBindingTruncated: this.markPowerBindingTruncated,
    }).some(isZeroRecurringUnpoweredPlan);
    if (!stillOperable) {
      return;
    }
    this.applyRecipeResultToPool(batchPool, cone, recipe, extraRuns);
    const scaledAwards = awards.map((a) => ({ ...a, amount: a.amount * extraRuns }));
    pushChild({
      nextProg: this.stepProg(prog, scaledAwards, cone.roles),
      nextPool: batchPool,
      costDelta: costDelta * extraRuns,
    });
  }

  private collectUnlockableBrokenVesselIndices(
    basePool: MutableFinitePool,
    itemId: string,
    slotCondition: number,
    nextHigh: number,
  ): (number | undefined)[] {
    if (!(slotCondition <= 0 && nextHigh > 0)) {
      return [undefined];
    }
    const indices: (number | undefined)[] = [];
    for (let i = 0; i < basePool.brokenFilledVessels.length; i += 1) {
      const bfv = basePool.brokenFilledVessels[i]!;
      if (bfv.item === itemId && bfv.remainingCount > 0) {
        indices.push(i);
      }
    }
    if (indices.length === 0) {
      return [undefined];
    }
    const totalBroken = countBrokenPoolItemCopies(basePool, itemId);
    const brokenFilled = sumBrokenFilledVesselCount(basePool, itemId);
    const hasBrokenEmptyAlternative =
      totalBroken === Number.POSITIVE_INFINITY ? brokenFilled !== Number.POSITIVE_INFINITY : totalBroken > brokenFilled;
    if (hasBrokenEmptyAlternative) {
      indices.push(-1);
    }
    return indices;
  }

  private emitSlotServiceRepairBranches(params: {
    readonly basePool: MutableFinitePool;
    readonly itemId: string;
    readonly slot: DamagedItemSlot;
    readonly ceiling: number;
    readonly gain: number;
    readonly nextProg: ProgSnapshot;
    readonly costDelta: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): boolean {
    const { basePool, itemId, slot, ceiling, gain, nextProg, costDelta, pushChild } = params;
    const prevInc = slotMaxInclusive(slot);
    const matchingCells = (basePool.consumableCells.get(itemId) ?? []).filter(
      (b) =>
        b.count > 0 &&
        poolCellBinCondMatches({
          bin: b,
          condition: slot.condition,
          maxCondition: slot.maxCondition,
          maxInclusive: prevInc,
          conditionSupport: slot.conditionSupport,
        }),
    );
    const cellKeys: (string | undefined)[] =
      matchingCells.length > 0 ? matchingCells.map((c) => poolCellBinIdentityKey(c)) : [undefined];
    const { nextHigh } = repairedPoolConditionBounds({
      low: slot.condition,
      high: slotUpperCondition(slot),
      maxInc: prevInc,
      support: slot.conditionSupport,
      ceiling,
      gain,
    });
    const brokenVesselIndices = this.collectUnlockableBrokenVesselIndices(basePool, itemId, slot.condition, nextHigh);
    let emitted = false;
    for (const targetCellKey of cellKeys) {
      for (const targetBrokenVesselIdx of brokenVesselIndices) {
        const childPool = cloneFinitePool(basePool);
        if (
          repairSingleDamagedItemSlot({
            index: this.index,
            pool: childPool,
            itemId,
            slot,
            ceiling,
            gain,
            targetCellKey,
            targetBrokenVesselIdx,
          })
        ) {
          pushChild({ nextProg, nextPool: childPool, costDelta });
          emitted = true;
        }
      }
    }
    return emitted;
  }

  private emitServiceConditionItemRepairBranches(params: {
    readonly basePool: MutableFinitePool;
    readonly recipe: RecipeDef;
    readonly itemId: string;
    readonly givesUsefulPractice: boolean;
    readonly nextProg: ProgSnapshot;
    readonly skills: ReadonlyMap<string, number>;
    readonly costDelta: number;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): boolean {
    const { basePool, recipe, itemId, givesUsefulPractice, nextProg, skills, costDelta, pushChild } = params;
    const { repair } = recipe;
    if (!repair) {
      return false;
    }
    const ceiling = safeRepairCeiling(this.index, recipe);
    const repairSkillLevel = claimed(this.index.registry.skills, repair.skill)
      ? (skills.get(repair.skill) ?? SKILL_LEVEL_MIN)
      : SKILL_LEVEL_MIN;
    const gain = repair.amount + repair.perSkill * skillEffectLevel(repairSkillLevel);
    if (gain <= EPSILON) {
      return false;
    }
    const qualifying = (basePool.damagedItems.get(itemId) ?? []).filter(
      (s) =>
        s.count > 0 &&
        (givesUsefulPractice
          ? (s.minRepairCondition ?? s.condition) < ceiling
          : damagedSlotCanImproveUpper(s, ceiling)),
    );
    let emitted = false;
    for (const slot of qualifying) {
      if (
        this.emitSlotServiceRepairBranches({
          basePool,
          itemId,
          slot,
          ceiling,
          gain,
          nextProg,
          costDelta,
          pushChild,
        })
      ) {
        emitted = true;
      }
    }
    return emitted;
  }

  private serviceConditionRepairTarget(recipe: RecipeDef, cone: RelevanceCone): string | undefined {
    if (
      !isRepairRecipe(recipe) ||
      recipe.repair?.entity !== undefined ||
      recipe.repair?.block !== undefined ||
      !('item' in recipe.result)
    ) {
      return undefined;
    }
    return cone.serviceConditionItems.has(recipe.result.item) ? recipe.result.item : undefined;
  }

  private prepareOperatingTransitionPool(op: OperatingCostPlan, recipe: RecipeDef): MutableFinitePool | undefined {
    const nextPool = cloneFinitePool(op.postServicePool);
    if (!this.spendOperatingPlanCellDrains(nextPool, op)) {
      return undefined;
    }
    if (isRepairRecipe(recipe) && !repairTargetPresentInPool(nextPool, recipe)) {
      return undefined;
    }
    return nextPool;
  }

  private emitRecipeOperatingTransition(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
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
      readonly costDelta: number;
    }) => void;
  }): void {
    const {
      pool,
      prog,
      cone,
      state,
      recipe,
      inputs,
      op,
      awards,
      givesUsefulPractice,
      recurringRepair,
      skills,
      pushChild,
    } = params;
    const nextPool = this.prepareOperatingTransitionPool(op, recipe);
    if (!nextPool) {
      return;
    }
    const nextProg = givesUsefulPractice ? this.stepProg(prog, awards, cone.roles) : prog;
    const costDelta = [...inputs.items.values()].reduce((s, c) => s + c, 0) + inputs.liquids.size + 1;
    const serviceRepairItemId = this.serviceConditionRepairTarget(recipe, cone);
    if (serviceRepairItemId !== undefined) {
      this.emitServiceConditionItemRepairBranches({
        basePool: nextPool,
        recipe,
        itemId: serviceRepairItemId,
        givesUsefulPractice,
        nextProg,
        skills,
        costDelta,
        pushChild,
      });
      if (!(givesUsefulPractice && recurringRepair)) {
        return;
      }
    } else if (
      isRepairRecipe(recipe) &&
      !recurringRepair &&
      !consumeOneFiniteRepairTarget(this.index, nextPool, recipe, skills)
    ) {
      return;
    }
    const zeroRecurringOpCost = op.machineWitnessResult === undefined && op.cellDrains.length === 0;
    const creditRuns =
      !isRepairRecipe(recipe) && allRecipeInputsInfinite(this.index, pool, inputs) && zeroRecurringOpCost
        ? Number.POSITIVE_INFINITY
        : 1;
    if (creditRuns === Number.POSITIVE_INFINITY) {
      creditPoolInfiniteReplenishingDrains(this.index.registry, nextPool, inputs.liquids);
    }
    this.applyRecipeResultToPool(nextPool, cone, recipe, creditRuns);
    pushChild({ nextProg, nextPool, costDelta });

    if (
      givesUsefulPractice &&
      isZeroRecurringUnpoweredPlan(op) &&
      (!isRepairRecipe(recipe) || recurringRepair) &&
      !prog.charState
    ) {
      this.emitRecipeMacroBatchTransition({
        pool,
        prog,
        cone,
        state,
        recipe,
        inputs,
        awards,
        skills,
        costDelta,
        pushChild,
      });
    }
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
    if (cone.drainRecipes.has(recipe)) {
      return { relevant: true, givesUsefulPractice: false };
    }
    if (isRepairRecipe(recipe)) {
      const relevant =
        recipe.repair?.entity === undefined &&
        recipe.repair?.block === undefined &&
        'item' in recipe.result &&
        cone.serviceConditionItems.has(recipe.result.item);
      return { relevant, givesUsefulPractice: false };
    }
    if ('item' in recipe.result) {
      const liq = this.index.initialLiquidByVessel.get(recipe.result.item);
      const relevant = cone.items.has(recipe.result.item) || (liq !== undefined && cone.liquids.has(liq));
      return { relevant, givesUsefulPractice: false };
    }
    if ('entity' in recipe.result) {
      return { relevant: cone.furniture.has(recipe.result.entity), givesUsefulPractice: false };
    }
    return {
      relevant: 'block' in recipe.result && cone.blocks.has(recipe.result.block),
      givesUsefulPractice: false,
    };
  }

  private expandSingleRecipeActions(params: {
    readonly recipe: RecipeDef;
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { recipe, pool, prog, cone, state, replenishing, skills, pushChild } = params;
    const { index, world } = this;
    if (
      !(
        recipeKnownAt(recipe, state.unconditionalNonSkillKnowledge, pool.learnedRecipes, skills) &&
        recipeSkillsMetAt(index.registry, recipe, skills)
      )
    ) {
      return;
    }
    const awards = recipeAwardsFor(index.registry, recipe);
    const { relevant, givesUsefulPractice } = this.isRecipeActionRelevant(recipe, awards, prog, cone);
    if (!relevant) {
      return;
    }
    const recurringRepair =
      !isRepairRecipe(recipe) ||
      hasRecurringRepairWear({
        index,
        world,
        state,
        replenishingItems: replenishing.items,
        replenishingFactoryFullCells: replenishing.factoryFullCells,
        recipe,
      });

    for (const inputs of enumerateSatisfiableRecipeInputs(index.registry, recipe, replenishing, pool)) {
      const postSpends = this.spendRecipeInputsFromPoolBranches({ basePool: pool, cone, inputs, multiplier: 1, state });
      for (const postSpend of postSpends) {
        if (isRepairRecipe(recipe) && !repairTargetPresentInPool(postSpend, recipe)) {
          continue;
        }
        const opPlans = resolveOperatingCostPlans({
          index,
          recipe,
          postSpendPool: postSpend,
          state,
          segments: this.segments,
          skills,
          onPowerBindingTruncated: this.markPowerBindingTruncated,
        });
        for (const op of opPlans) {
          this.emitRecipeOperatingTransition({
            pool,
            prog,
            cone,
            state,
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

  private expandRecipeActions(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly skills: ReadonlyMap<string, number>;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
    readonly recipeFilter?: ReadonlySet<RecipeDef> | undefined;
  }): void {
    for (const recipe of params.recipeFilter ?? params.cone.recipes) {
      this.expandSingleRecipeActions({ ...params, recipe });
    }
  }

  private collectReservedItemsForBatch(recipe: RecipeDef): Set<string> {
    const reserved = new Set<string>();
    for (const q of Object.keys(recipe.qualities)) {
      for (const e of this.index.itemsByQuality.get(q) ?? []) {
        reserved.add(e.item);
      }
    }
    if (
      isRepairRecipe(recipe) &&
      recipe.repair?.entity === undefined &&
      recipe.repair?.block === undefined &&
      'item' in recipe.result
    ) {
      reserved.add(recipe.result.item);
    }
    return reserved;
  }

  private affordableUnpoweredBatchRuns(
    pool: MutableFinitePool,
    inputs: AggregatedInputs,
    recipe: RecipeDef,
    maxRuns: number,
  ): number {
    const reserved = this.collectReservedItemsForBatch(recipe);
    let affordable = maxRuns;
    for (const [id, cnt] of inputs.items) {
      const def = this.index.registry.items.get(id);
      const have =
        def?.vessel === undefined
          ? (pool.stock.get(id) ?? 0)
          : solidPoolVesselEligibleCount({ index: this.index, pool, def, itemId: id });
      if (have !== Number.POSITIVE_INFINITY) {
        const reserve = reserved.has(id) ? 1 : 0;
        affordable = Math.min(affordable, Math.floor(Math.max(0, have - reserve) / cnt));
      }
    }
    for (const [id, vol] of inputs.liquids) {
      const have = pool.liquids.get(id) ?? 0;
      if (have !== Number.POSITIVE_INFINITY) {
        affordable = Math.min(affordable, Math.floor(have / vol));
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
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, ammo, spentCase, runs, awards, pushChild } = params;
    const branches = expandPoolSolidSpendDonorDrops({
      pools: [cloneFinitePool(pool)],
      itemId: ammo,
      amount: runs,
      onTruncated: this.markPowerBindingTruncated,
    });
    const scaledAwards = runs === 1 ? awards : awards.map((a) => ({ ...a, amount: a.amount * runs }));
    const nextProg = this.stepProg(prog, scaledAwards, cone.roles);
    for (const nextPool of branches) {
      if (!spendPoolItem(nextPool, ammo, runs)) {
        continue;
      }
      creditItemToPool({ index: this.index, pool: nextPool, itemId: spentCase, count: runs, cone });
      pushChild({
        nextProg,
        nextPool,
        costDelta: runs,
      });
    }
  }

  private expandSingleAmmoShots(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly ammo: string;
    readonly have: number;
    readonly spentCase: string;
    readonly awards: readonly PracticeAward[];
    readonly practiceUseful: boolean;
    readonly emittedPureShot: { value: boolean };
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, ammo, have, spentCase, awards, practiceUseful, emittedPureShot, pushChild } = params;
    const runsNeeded = practiceUseful ? this.runsNeededForNextLevel(prog, awards, cone.roles) : 1;
    if (practiceUseful && cone.pureShotAmmo.has(ammo) && !prog.charState) {
      if (emittedPureShot.value) {
        return;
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
      return;
    }
    this.emitShotTransition({ pool, prog, cone, ammo, spentCase, runs: 1, awards, pushChild });
    if (!practiceUseful || prog.charState) {
      return;
    }
    const batchRuns = Math.min(have, runsNeeded);
    if (batchRuns >= 2) {
      this.emitShotTransition({ pool, prog, cone, ammo, spentCase, runs: batchRuns, awards, pushChild });
    }
  }

  private expandCalibreShots(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly calibre: string;
    readonly awards: readonly PracticeAward[];
    readonly practiceUseful: boolean;
    readonly replenishingItems: ReadonlySet<string>;
    readonly emittedPureShot: { value: boolean };
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, calibre, replenishingItems } = params;
    const spentCase = spentCaseId(calibre);
    for (const ammo of this.index.ammoByCalibre.get(calibre) ?? []) {
      const have = pool.stock.get(ammo) ?? 0;
      if (replenishingItems.has(ammo) || have < 1) {
        continue;
      }
      this.expandSingleAmmoShots({ ...params, ammo, have, spentCase });
    }
  }

  private expandFirearmShots(params: {
    readonly pool: MutableFinitePool;
    readonly prog: ProgSnapshot;
    readonly cone: RelevanceCone;
    readonly replenishing: ReplenishingPool;
    readonly pushChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => void;
  }): void {
    const { pool, prog, cone, replenishing, pushChild } = params;
    const emittedPureShot = { value: false };
    const allCalibres = new Set<string>([...cone.shotCalibres.keys(), ...cone.caseProductionCalibres]);
    const sortedCalibres = [...allCalibres].sort(
      (cA, cB) =>
        (cone.shotCalibres.get(cB)?.size ?? 0) - (cone.shotCalibres.get(cA)?.size ?? 0) || compareCodeUnits(cA, cB),
    );
    for (const calibre of sortedCalibres) {
      const guns = this.index.firearmsByCalibre.get(calibre) ?? [];
      const hasAnyGun = guns.some((g) => (pool.stock.get(g) ?? 0) >= 1);
      if (!hasAnyGun) {
        continue;
      }
      const hasLongGun = guns.some((g) => this.index.longGuns.has(g) && (pool.stock.get(g) ?? 0) >= 1);
      const awards = this.eligibleShotAwardsForCalibre(cone, calibre, hasLongGun);
      const practiceUseful = awards.some(
        (a) =>
          cone.roles.includes(a.role) &&
          a.amount > 0 &&
          (prog.levels.get(a.role) ?? 0) < Math.min(SKILL_LEVEL_MAX, a.tier),
      );
      const caseUseful = cone.caseProductionCalibres.has(calibre);
      if (!(practiceUseful || caseUseful)) {
        continue;
      }
      this.expandCalibreShots({
        pool,
        prog,
        cone,
        calibre,
        awards,
        practiceUseful,
        replenishingItems: replenishing.items,
        emittedPureShot,
        pushChild,
      });
    }
  }

  // ---- Sound Optimistic Feasibility Filter ----

  private noteNestedMax(outer: Map<string, Map<number, number>>, k1: string, k2: number, val: number): void {
    let m = outer.get(k1);
    if (!m) {
      m = new Map();
      outer.set(k1, m);
    }
    m.set(k2, Math.max(m.get(k2) ?? 0, val));
  }

  private noteMapMax(map: Map<string, number>, key: string, val: number): void {
    map.set(key, Math.max(map.get(key) ?? 0, val));
  }

  private addNestedSum(outer: Map<string, Map<number, number>>, k1: string, k2: number, delta: number): void {
    if (delta <= 0) {
      return;
    }
    let m = outer.get(k1);
    if (!m) {
      m = new Map();
      outer.set(k1, m);
    }
    m.set(k2, this.addCapped(m.get(k2) ?? 0, delta));
  }

  private pushCappedEntry(
    map: Map<string, { readonly val: number; readonly cap: number }[]>,
    key: string,
    val: number,
    cap: number,
  ): void {
    if (val <= 0 || cap <= 0) {
      return;
    }
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push({ val, cap });
  }

  private pushNestedCappedEntry(params: {
    readonly outer: Map<string, Map<number, { readonly val: number; readonly cap: number }[]>>;
    readonly k1: string;
    readonly k2: number;
    readonly val: number;
    readonly cap: number;
  }): void {
    const { outer, k1, k2, val, cap } = params;
    if (val <= 0 || cap <= 0) {
      return;
    }
    let m = outer.get(k1);
    if (!m) {
      m = new Map();
      outer.set(k1, m);
    }
    let list = m.get(k2);
    if (!list) {
      list = [];
      m.set(k2, list);
    }
    list.push({ val, cap });
  }

  private boundedTopDrawsSum(
    entries: readonly { readonly val: number; readonly cap: number }[],
    draws: number,
    maxCap = MAX_FINITE_STOCK,
  ): number {
    if (entries.length === 0 || draws <= 0) {
      return 0;
    }
    if (draws === Number.POSITIVE_INFINITY) {
      return entries.some((e) => e.val > 0 && e.cap > 0) ? Number.POSITIVE_INFINITY : 0;
    }
    const sorted = [...entries].sort((a, b) => b.val - a.val);
    let rem = draws;
    let total = 0;
    for (const { val, cap } of sorted) {
      if (rem <= 0 || val <= 0) {
        break;
      }
      const take = Math.min(rem, cap);
      if (take <= 0) {
        continue;
      }
      total = this.addCapped(total, scaleRollAmount(val, take), maxCap);
      rem -= take;
    }
    return total;
  }

  private collectVariantLiquids(variant: PlacementVariantDelta, cone: RelevanceCone): Map<string, number> {
    const liq = new Map<string, number>();
    for (const l of variant.liquids) {
      if (cone.liquids.has(l.liquid)) {
        addStock(liq, l.liquid, l.volumeMicrolitres, MAX_LIQUID_STOCK);
      }
    }
    for (const emb of variant.embeddedDonors) {
      for (const l of emb.donor.liquids) {
        if (cone.liquids.has(l.liquid)) {
          addStock(liq, l.liquid, scaleRollAmount(l.volumeMicrolitres, emb.donor.count), MAX_LIQUID_STOCK);
        }
      }
    }
    for (const bfv of variant.brokenFilledVessels ?? []) {
      if (cone.liquids.has(bfv.liquid)) {
        addStock(liq, bfv.liquid, scaleRollAmount(bfv.volumeMicrolitres, bfv.count), MAX_LIQUID_STOCK);
      }
    }
    return liq;
  }

  private collectVariantStockTotals(variant: PlacementVariantDelta, cone: RelevanceCone) {
    const item = new Map<string, number>();
    const furn = new Map<string, number>();
    const board = new Map<string, number>();
    const rolls = new Map<string, number>();
    for (const e of variant.items) {
      if (cone.items.has(e.item)) {
        addStock(item, e.item, e.count);
      }
    }
    for (const f of [...variant.removableFurniture, ...variant.fixedFurniture]) {
      if (cone.furniture.has(f.furniture)) {
        addStock(furn, f.furniture, f.count);
      }
    }
    for (const b of variant.boardings) {
      if (cone.boardings.has(b.boarding)) {
        addStock(board, b.boarding, b.count);
      }
    }
    for (const r of variant.lootRolls) {
      if (cone.lootBudgets.has(r.budgetId)) {
        addStock(rolls, r.budgetId, r.rolls);
      }
    }
    return { item, furn, board, rolls };
  }

  private collectVariantDamagedTotals(variant: PlacementVariantDelta, cone: RelevanceCone) {
    const dmgItem = new Map<string, Map<number, number>>();
    const dmgFurn = new Map<string, Map<number, number>>();
    for (const d of variant.damagedItems) {
      if (cone.damagedItems.has(d.item)) {
        this.addNestedSum(dmgItem, d.item, d.condition, d.count);
      }
    }
    for (const d of variant.damagedFurniture) {
      if (cone.damagedFurniture.has(d.furniture)) {
        this.addNestedSum(dmgFurn, d.furniture, d.wear, d.count);
      }
    }
    return { dmgItem, dmgFurn };
  }

  private collectVariantVehicleTotals(
    vehicles: PlacementVariantDelta['vehicles'],
    cone: RelevanceCone,
  ): Map<string, number> {
    const out = new Map<string, number>();
    for (const ve of vehicles) {
      if (!(ve.count > 0 && cone.vehicleSpecs.has(ve.specKey))) {
        continue;
      }
      const vIdx = this.world.vehicleIdxBySpecKey.get(ve.specKey);
      if (vIdx === undefined) {
        continue;
      }
      for (const fit of cachedVehicleFittingPlan(this.index, this.world.vehicles[vIdx]!)) {
        const vKey = `${VEHICLE_PREFIX}${vIdx}:${fit.id}`;
        if (fit.removable && cone.vehicleKeys.has(vKey)) {
          addStock(out, vKey, ve.count);
        }
      }
    }
    return out;
  }

  private collectVariantWorldTotals(variant: PlacementVariantDelta, cone: RelevanceCone) {
    const blocks = new Set<string>();
    const vehicles = this.collectVariantVehicleTotals(variant.vehicles, cone);
    const actors = new Map<string, number>();
    const childGroups = new Map<string, number>();
    for (const b of variant.blocks) {
      if (cone.blocks.has(b)) {
        blocks.add(b);
      }
    }
    for (const a of variant.actorTypes) {
      if (cone.actorDamageIds.has(a.actor) && !this.world.replenishingActors.has(a.actor)) {
        addStock(actors, a.actor, a.count);
      }
    }
    for (const c of variant.childGroups) {
      if (cone.choiceGroups.has(c)) {
        addStock(childGroups, c, this.world.placementChoiceGroups.get(c)?.initialCount ?? 1);
      }
    }
    return { blocks, vehicles, actors, childGroups };
  }

  private collectVariantSummedTotals(variant: PlacementVariantDelta, cone: RelevanceCone) {
    const liq = this.collectVariantLiquids(variant, cone);
    const { item, furn, board, rolls } = this.collectVariantStockTotals(variant, cone);
    const { dmgItem, dmgFurn } = this.collectVariantDamagedTotals(variant, cone);
    const { blocks, vehicles, actors, childGroups } = this.collectVariantWorldTotals(variant, cone);
    return { item, liq, furn, board, rolls, dmgItem, dmgFurn, blocks, vehicles, actors, childGroups };
  }

  private pushCappedMapEntries(
    target: Map<string, { readonly val: number; readonly cap: number }[]>,
    source: ReadonlyMap<string, number>,
    variantCap: number,
  ): void {
    for (const [k, v] of source) {
      this.pushCappedEntry(target, k, v, variantCap);
    }
  }

  private relaxVariantIntoMaps(params: {
    readonly variant: PlacementVariantDelta;
    readonly variantCap: number;
    readonly cone: RelevanceCone;
    readonly maxMaps: {
      readonly item: Map<string, { readonly val: number; readonly cap: number }[]>;
      readonly liq: Map<string, { readonly val: number; readonly cap: number }[]>;
      readonly furn: Map<string, { readonly val: number; readonly cap: number }[]>;
      readonly board: Map<string, { readonly val: number; readonly cap: number }[]>;
      readonly rolls: Map<string, { readonly val: number; readonly cap: number }[]>;
      readonly dmgItem: Map<string, Map<number, { readonly val: number; readonly cap: number }[]>>;
      readonly dmgFurn: Map<string, Map<number, { readonly val: number; readonly cap: number }[]>>;
      readonly blocks: Set<string>;
      readonly vehicles: Map<string, { readonly val: number; readonly cap: number }[]>;
      readonly actors: Map<string, { readonly val: number; readonly cap: number }[]>;
      readonly childGroups: Map<string, { readonly val: number; readonly cap: number }[]>;
    };
  }): void {
    const { variant, variantCap, cone, maxMaps } = params;
    if (variantCap <= 0) {
      return;
    }
    const sums = this.collectVariantSummedTotals(variant, cone);
    this.pushCappedMapEntries(maxMaps.item, sums.item, variantCap);
    this.pushCappedMapEntries(maxMaps.liq, sums.liq, variantCap);
    this.pushCappedMapEntries(maxMaps.furn, sums.furn, variantCap);
    this.pushCappedMapEntries(maxMaps.board, sums.board, variantCap);
    this.pushCappedMapEntries(maxMaps.rolls, sums.rolls, variantCap);
    for (const [item, condMap] of sums.dmgItem) {
      for (const [cond, cnt] of condMap) {
        this.pushNestedCappedEntry({ outer: maxMaps.dmgItem, k1: item, k2: cond, val: cnt, cap: variantCap });
      }
    }
    for (const [fId, wearMap] of sums.dmgFurn) {
      for (const [wear, cnt] of wearMap) {
        this.pushNestedCappedEntry({ outer: maxMaps.dmgFurn, k1: fId, k2: wear, val: cnt, cap: variantCap });
      }
    }
    for (const b of sums.blocks) {
      maxMaps.blocks.add(b);
    }
    this.pushCappedMapEntries(maxMaps.vehicles, sums.vehicles, variantCap);
    this.pushCappedMapEntries(maxMaps.actors, sums.actors, variantCap);
    this.pushCappedMapEntries(maxMaps.childGroups, sums.childGroups, variantCap);
  }

  private flushChoiceGroupDamagedMaxes(params: {
    readonly dmgItem: ReadonlyMap<
      string,
      ReadonlyMap<number, readonly { readonly val: number; readonly cap: number }[]>
    >;
    readonly dmgFurn: ReadonlyMap<
      string,
      ReadonlyMap<number, readonly { readonly val: number; readonly cap: number }[]>
    >;
    readonly count: number;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
    readonly optDamagedFurn: Map<string, DamagedFurnitureSlot[]>;
  }): void {
    const { dmgItem, dmgFurn, count, optDamagedItems, optDamagedFurn } = params;
    for (const [item, condMap] of dmgItem) {
      for (const [cond, entries] of condMap) {
        addDamagedItemSlot(optDamagedItems, item, {
          count: this.boundedTopDrawsSum(entries, count),
          condition: cond,
        });
      }
    }
    for (const [fId, wearMap] of dmgFurn) {
      const def = this.index.registry.furniture.get(fId);
      if (!def || def.breach.durability <= 0) {
        continue;
      }
      for (const [wear, entries] of wearMap) {
        addDamagedFurnitureSlot({
          map: optDamagedFurn,
          furnitureId: fId,
          count: this.boundedTopDrawsSum(entries, count),
          damage: wear * def.breach.durability,
          durability: def.breach.durability,
        });
      }
    }
  }

  private flushChoiceGroupRelaxedMaxes(params: {
    readonly maxMaps: {
      readonly item: ReadonlyMap<string, readonly { readonly val: number; readonly cap: number }[]>;
      readonly liq: ReadonlyMap<string, readonly { readonly val: number; readonly cap: number }[]>;
      readonly furn: ReadonlyMap<string, readonly { readonly val: number; readonly cap: number }[]>;
      readonly board: ReadonlyMap<string, readonly { readonly val: number; readonly cap: number }[]>;
      readonly rolls: ReadonlyMap<string, readonly { readonly val: number; readonly cap: number }[]>;
      readonly dmgItem: ReadonlyMap<
        string,
        ReadonlyMap<number, readonly { readonly val: number; readonly cap: number }[]>
      >;
      readonly dmgFurn: ReadonlyMap<
        string,
        ReadonlyMap<number, readonly { readonly val: number; readonly cap: number }[]>
      >;
      readonly blocks: ReadonlySet<string>;
      readonly vehicles: ReadonlyMap<string, readonly { readonly val: number; readonly cap: number }[]>;
      readonly actors: ReadonlyMap<string, readonly { readonly val: number; readonly cap: number }[]>;
      readonly childGroups: ReadonlyMap<string, readonly { readonly val: number; readonly cap: number }[]>;
    };
    readonly count: number;
    readonly groupQueue: string[];
    readonly optStock: Map<string, number>;
    readonly optLiquids: Map<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
    readonly optDamagedFurn: Map<string, DamagedFurnitureSlot[]>;
  }): void {
    const { maxMaps, count, groupQueue, optStock, optLiquids, optDamagedItems, optDamagedFurn } = params;
    for (const [k, entries] of maxMaps.item) {
      addStock(optStock, k, this.boundedTopDrawsSum(entries, count));
    }
    for (const [k, entries] of maxMaps.liq) {
      addStock(optLiquids, k, this.boundedTopDrawsSum(entries, count, MAX_LIQUID_STOCK), MAX_LIQUID_STOCK);
    }
    for (const [k, entries] of maxMaps.furn) {
      addStock(optStock, `${FURN_REM_PREFIX}${k}`, this.boundedTopDrawsSum(entries, count));
    }
    for (const [k, entries] of maxMaps.board) {
      addStock(optStock, `${BOARDING_PREFIX}${k}`, this.boundedTopDrawsSum(entries, count));
    }
    for (const [k, entries] of maxMaps.rolls) {
      addStock(optStock, `${LOOT_PREFIX}${k}`, this.boundedTopDrawsSum(entries, count));
    }
    for (const b of maxMaps.blocks) {
      optStock.set(`${BLOCK_PREFIX}${b}`, Number.POSITIVE_INFINITY);
    }
    for (const [k, entries] of maxMaps.vehicles) {
      addStock(optStock, k, this.boundedTopDrawsSum(entries, count));
    }
    for (const [k, entries] of maxMaps.actors) {
      addStock(optStock, `${ACTOR_DMG_PREFIX}${k}`, this.boundedTopDrawsSum(entries, count));
    }
    for (const [c, entries] of maxMaps.childGroups) {
      const draws = this.boundedTopDrawsSum(entries, count);
      if (draws > 0) {
        addStock(optStock, `${CHOICE_PREFIX}${c}`, draws);
        groupQueue.push(c);
      }
    }
    this.flushChoiceGroupDamagedMaxes({
      dmgItem: maxMaps.dmgItem,
      dmgFurn: maxMaps.dmgFurn,
      count,
      optDamagedItems,
      optDamagedFurn,
    });
  }

  private relaxSingleChoiceGroup(params: {
    readonly gId: string;
    readonly count: number;
    readonly cone: RelevanceCone;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
    readonly groupQueue: string[];
    readonly optStock: Map<string, number>;
    readonly optLiquids: Map<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
    readonly optDamagedFurn: Map<string, DamagedFurnitureSlot[]>;
  }): void {
    const { gId, count, cone, prunedGroups, groupQueue, optStock, optLiquids, optDamagedItems, optDamagedFurn } =
      params;
    const group = this.world.placementChoiceGroups.get(gId);
    const maxMaps = {
      item: new Map<string, { readonly val: number; readonly cap: number }[]>(),
      liq: new Map<string, { readonly val: number; readonly cap: number }[]>(),
      furn: new Map<string, { readonly val: number; readonly cap: number }[]>(),
      board: new Map<string, { readonly val: number; readonly cap: number }[]>(),
      rolls: new Map<string, { readonly val: number; readonly cap: number }[]>(),
      dmgItem: new Map<string, Map<number, { readonly val: number; readonly cap: number }[]>>(),
      dmgFurn: new Map<string, Map<number, { readonly val: number; readonly cap: number }[]>>(),
      blocks: new Set<string>(),
      vehicles: new Map<string, { readonly val: number; readonly cap: number }[]>(),
      actors: new Map<string, { readonly val: number; readonly cap: number }[]>(),
      childGroups: new Map<string, { readonly val: number; readonly cap: number }[]>(),
    };
    for (const { variantIdx, variant } of prunedGroups.get(gId) ?? []) {
      const variantCap = group?.variantCaps ? (group.variantCaps[variantIdx] ?? count) : count;
      this.relaxVariantIntoMaps({ variant, variantCap, cone, maxMaps });
    }
    this.flushChoiceGroupRelaxedMaxes({
      maxMaps,
      count,
      groupQueue,
      optStock,
      optLiquids,
      optDamagedItems,
      optDamagedFurn,
    });
  }

  private relaxAllChoiceGroups(params: {
    readonly cone: RelevanceCone;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
    readonly optStock: Map<string, number>;
    readonly optLiquids: Map<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
    readonly optDamagedFurn: Map<string, DamagedFurnitureSlot[]>;
  }): void {
    const { cone, optStock } = params;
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
      this.relaxSingleChoiceGroup({ ...params, gId, count, groupQueue });
    }
  }

  private propagateOptionSubRolls(params: {
    readonly subRolls: LootRollOption['subRolls'];
    readonly rolls: number;
    readonly forceInfinite: boolean;
    readonly cone: RelevanceCone;
    readonly budgetRolls: Map<string, number>;
  }): boolean {
    const { subRolls, rolls, forceInfinite, cone, budgetRolls } = params;
    let grew = false;
    for (const sub of subRolls) {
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
    return grew;
  }

  private propagateOptimisticBudgetRollsRound(params: {
    readonly cone: RelevanceCone;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly budgetRolls: Map<string, number>;
    readonly forceInfinite: boolean;
  }): boolean {
    const { cone, prunedBudgets, budgetRolls, forceInfinite } = params;
    let grew = false;
    for (const [bId, rolls] of [...budgetRolls.entries()]) {
      if (rolls <= 0) {
        continue;
      }
      for (const opt of prunedBudgets.get(bId) ?? []) {
        if (this.propagateOptionSubRolls({ subRolls: opt.subRolls, rolls, forceInfinite, cone, budgetRolls })) {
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
      const grew = this.propagateOptimisticBudgetRollsRound({
        cone,
        prunedBudgets,
        budgetRolls,
        forceInfinite: round >= cone.lootBudgets.size,
      });
      if (!grew) {
        break;
      }
    }
    return budgetRolls;
  }

  private collectLootOptionLiquids(opt: LootRollOption, cone: RelevanceCone): Map<string, number> {
    const sumLiq = new Map<string, number>();
    for (const l of opt.liquids) {
      if (cone.liquids.has(l.liquid)) {
        addStock(sumLiq, l.liquid, l.volumeMicrolitres, MAX_LIQUID_STOCK);
      }
    }
    for (const emb of opt.embeddedDonors ?? []) {
      for (const l of emb.donor.liquids) {
        if (cone.liquids.has(l.liquid)) {
          addStock(sumLiq, l.liquid, scaleRollAmount(l.volumeMicrolitres, emb.donor.count), MAX_LIQUID_STOCK);
        }
      }
    }
    for (const bfv of opt.brokenFilledVessels ?? []) {
      if (cone.liquids.has(bfv.liquid)) {
        addStock(sumLiq, bfv.liquid, scaleRollAmount(bfv.volumeMicrolitres, bfv.count), MAX_LIQUID_STOCK);
      }
    }
    return sumLiq;
  }

  private collectLootOptionNonLiquidTotals(opt: LootRollOption, cone: RelevanceCone) {
    const sumItem = new Map<string, number>();
    const sumDmg = new Map<string, Map<number, number>>();
    const sumActors = new Map<string, number>();
    for (const e of opt.items) {
      if (cone.items.has(e.item)) {
        addStock(sumItem, e.item, e.count);
      }
    }
    for (const d of opt.damagedItems) {
      if (cone.damagedItems.has(d.item)) {
        this.addNestedSum(sumDmg, d.item, d.condition, d.count);
      }
    }
    for (const actorId of opt.actorTypes ?? []) {
      if (cone.actorDamageIds.has(actorId) && !this.world.replenishingActors.has(actorId)) {
        addStock(sumActors, actorId, 1);
      }
    }
    return { sumItem, sumDmg, sumActors };
  }

  private recordLootOptionIntoMaxes(params: {
    readonly opt: LootRollOption;
    readonly cone: RelevanceCone;
    readonly maxItem: Map<string, number>;
    readonly maxLiq: Map<string, number>;
    readonly maxDmg: Map<string, Map<number, number>>;
    readonly maxActors: Map<string, number>;
  }): void {
    const { opt, cone, maxItem, maxLiq, maxDmg, maxActors } = params;
    const sumLiq = this.collectLootOptionLiquids(opt, cone);
    const { sumItem, sumDmg, sumActors } = this.collectLootOptionNonLiquidTotals(opt, cone);
    for (const [k, v] of sumItem) {
      this.noteMapMax(maxItem, k, v);
    }
    for (const [k, v] of sumLiq) {
      this.noteMapMax(maxLiq, k, v);
    }
    for (const [item, condMap] of sumDmg) {
      for (const [cond, cnt] of condMap) {
        this.noteNestedMax(maxDmg, item, cond, cnt);
      }
    }
    for (const [k, v] of sumActors) {
      this.noteMapMax(maxActors, k, v);
    }
  }

  private relaxSingleLootBudget(params: {
    readonly options: readonly LootRollOption[];
    readonly rolls: number;
    readonly cone: RelevanceCone;
    readonly optStock: Map<string, number>;
    readonly optLiquids: Map<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
  }): void {
    const { options, rolls, cone, optStock, optLiquids, optDamagedItems } = params;
    const maxItem = new Map<string, number>();
    const maxLiq = new Map<string, number>();
    const maxDmg = new Map<string, Map<number, number>>();
    const maxActors = new Map<string, number>();
    for (const opt of options) {
      this.recordLootOptionIntoMaxes({ opt, cone, maxItem, maxLiq, maxDmg, maxActors });
    }
    for (const [k, v] of maxItem) {
      addStock(optStock, k, scaleRollAmount(v, rolls));
    }
    for (const [k, v] of maxLiq) {
      addStock(optLiquids, k, scaleRollAmount(v, rolls), MAX_LIQUID_STOCK);
    }
    for (const [k, v] of maxActors) {
      addStock(optStock, `${ACTOR_DMG_PREFIX}${k}`, scaleRollAmount(v, rolls));
    }
    for (const [item, condMap] of maxDmg) {
      for (const [cond, cnt] of condMap) {
        addDamagedItemSlot(optDamagedItems, item, { count: scaleRollAmount(cnt, rolls), condition: cond });
      }
    }
  }

  private addStartPoolLiquidExtrasToOptimistic(
    cone: RelevanceCone,
    startPool: MutableFinitePool,
    optLiquids: Map<string, number>,
  ): void {
    for (const donor of startPool.embeddedDonors) {
      if (donor.remainingCount <= 0) {
        continue;
      }
      for (const l of donor.liquids) {
        if (cone.liquids.has(l.liquid)) {
          addStock(optLiquids, l.liquid, scaleRollAmount(l.volumeMicrolitres, donor.remainingCount), MAX_LIQUID_STOCK);
        }
      }
    }
    for (const bfv of startPool.brokenFilledVessels) {
      if (bfv.remainingCount > 0 && cone.liquids.has(bfv.liquid)) {
        addStock(optLiquids, bfv.liquid, scaleRollAmount(bfv.volumeMicrolitres, bfv.remainingCount), MAX_LIQUID_STOCK);
      }
    }
  }

  private relaxAllLootBudgets(params: {
    readonly cone: RelevanceCone;
    readonly startPool: MutableFinitePool;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly optStock: Map<string, number>;
    readonly optLiquids: Map<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
  }): void {
    const { cone, startPool, prunedBudgets, optStock, optLiquids, optDamagedItems } = params;
    const budgetRolls = this.propagateOptimisticBudgetRolls(cone, prunedBudgets, optStock);
    for (const [bId, rolls] of budgetRolls) {
      if (rolls > 0) {
        this.relaxSingleLootBudget({
          options: prunedBudgets.get(bId) ?? [],
          rolls,
          cone,
          optStock,
          optLiquids,
          optDamagedItems,
        });
      }
    }
    this.addStartPoolLiquidExtrasToOptimistic(cone, startPool, optLiquids);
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

  private hasActiveFiniteDamagePath(
    recipe: RecipeDef,
    state: SkillClosureView,
    replenishing: ReplenishingPool,
  ): boolean {
    const { index, world } = this;
    const ceiling = safeRepairCeiling(index, recipe);
    if (recipe.repair?.entity !== undefined) {
      const def = index.registry.furniture.get(recipe.repair.entity);
      const mat = def ? index.registry.furnitureMaterials.get(def.material) : undefined;
      if (!(def && mat && def.breach.durability > 0)) {
        return false;
      }
      const repairFloor = damageAtCondition(ceiling, def.breach.durability);
      return collectWorldBlowSources({
        index,
        world,
        state,
        replenishingItems: replenishing.items,
        replenishingFactoryFullCells: replenishing.factoryFullCells,
        includeCutTools: false,
      }).some((s) =>
        blowSourceProducesRepairableDamage({
          source: s,
          resistance: mat.resistance,
          minimumStrength: def.breach.minimumStrength,
          durability: def.breach.durability,
          repairFloor,
        }),
      );
    }
    if (recipe.repair?.block !== undefined) {
      return blockDamagePathStatus({
        index,
        world,
        state,
        replenishingItems: replenishing.items,
        replenishingFactoryFullCells: replenishing.factoryFullCells,
        blockId: recipe.repair.block,
        ceiling,
      }).any;
    }
    if (!('item' in recipe.result)) {
      return false;
    }
    const def = index.registry.items.get(recipe.result.item);
    if (!def) {
      return false;
    }
    return (
      wearableWearStatus(index, world, def).any ||
      attachmentWearStatus({ index, world, state, replenishingItems: replenishing.items, def, ceiling }).any
    );
  }

  private sumFiniteFurnitureRepairRuns(
    slots: readonly DamagedFurnitureSlot[],
    ceiling: number,
    minGain: number,
  ): number {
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

  private sumFiniteItemRepairRuns(slots: readonly DamagedItemSlot[], ceiling: number, minGain: number): number {
    let cap = 0;
    for (const s of slots) {
      if (s.count <= 0 || !(s.condition < ceiling)) {
        continue;
      }
      if (s.count === Number.POSITIVE_INFINITY) {
        return Number.POSITIVE_INFINITY;
      }
      cap = this.addCapped(cap, s.count * Math.max(1, Math.ceil((ceiling - s.condition) / minGain)));
    }
    return cap;
  }

  private optimisticRepairCap(params: {
    readonly recipe: RecipeDef;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly optDamagedItems: ReadonlyMap<string, readonly DamagedItemSlot[]>;
    readonly optDamagedFurn: ReadonlyMap<string, readonly DamagedFurnitureSlot[]>;
  }): number {
    const { recipe, state, replenishing, optDamagedItems, optDamagedFurn } = params;
    const { index, world } = this;
    if (
      !isRepairRecipe(recipe) ||
      hasRecurringRepairWear({
        index,
        world,
        state,
        replenishingItems: replenishing.items,
        replenishingFactoryFullCells: replenishing.factoryFullCells,
        recipe,
      }) ||
      this.hasActiveFiniteDamagePath(recipe, state, replenishing)
    ) {
      return Number.POSITIVE_INFINITY;
    }
    const { repair } = recipe;
    const minGain = repair ? repair.amount + repair.perSkill * skillEffectLevel(SKILL_LEVEL_MIN) : 0;
    if (!repair || minGain <= EPSILON) {
      return 0;
    }
    const ceiling = safeRepairCeiling(index, recipe);
    if (repair.entity !== undefined) {
      return this.sumFiniteFurnitureRepairRuns(optDamagedFurn.get(repair.entity) ?? [], ceiling, minGain);
    }
    if (repair.block === undefined && 'item' in recipe.result) {
      return this.sumFiniteItemRepairRuns(optDamagedItems.get(recipe.result.item) ?? [], ceiling, minGain);
    }
    return 0;
  }

  private addCapped(a: number, b: number, cap = MAX_FINITE_STOCK): number {
    return a === Number.POSITIVE_INFINITY || b === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Math.min(cap, a + b);
  }

  private recipeFilledLiquidVolume(recipe: RecipeDef, liq: string): number {
    if (!('item' in recipe.result)) {
      return 0;
    }
    const vDef = this.index.registry.items.get(recipe.result.item)?.vessel;
    if (vDef?.initialContents.kind === 'filled' && vDef.initialContents.liquid === liq) {
      return recipe.result.count * vDef.initialContents.volumeMicrolitres;
    }
    return 0;
  }

  private optimisticFurnAndSlotItemYield(
    fId: string,
    def: NonNullable<ReturnType<Registry['furniture']['get']>>,
    itemId: string,
  ): number {
    let per = this.optimisticFurnItemYield(def, itemId);
    for (const slot of this.index.partBlueprintByFurniture.get(fId)?.slots ?? []) {
      if (slot.initial?.item === itemId || slot.failed?.item === itemId) {
        per += 1;
      }
    }
    return per;
  }

  private optimisticFurnitureItemCount(
    id: string,
    cone: RelevanceCone,
    optDestructibleFurnCount: (fId: string) => number,
  ): number {
    let total = 0;
    for (const fId of cone.furniture) {
      const fCnt = optDestructibleFurnCount(fId);
      const def = fCnt > 0 ? this.index.registry.furniture.get(fId) : undefined;
      if (!def) {
        continue;
      }
      const per = this.optimisticFurnAndSlotItemYield(fId, def, id);
      if (per > 0) {
        total = this.addCapped(total, scaleRollAmount(per, fCnt));
      }
    }
    return total;
  }

  private optimisticWorldSourceItemCount(params: {
    readonly id: string;
    readonly cone: RelevanceCone;
    readonly optStock: ReadonlyMap<string, number>;
    readonly optDestructibleFurnCount: (fId: string) => number;
  }): number {
    const { id, cone, optStock, optDestructibleFurnCount } = params;
    const { registry } = this.index;
    let total = this.optimisticFurnitureItemCount(id, cone, optDestructibleFurnCount);
    for (const key of this.vehiclePartKeysByItem.get(id) ?? []) {
      total = this.addCapped(total, optStock.get(key) ?? 0);
    }
    for (const bId of cone.boardings) {
      const bCnt = optStock.get(`${BOARDING_PREFIX}${bId}`) ?? 0;
      const per = bCnt > 0 ? this.optimisticWorkItemYield(registry.boardings.get(bId)?.takeApart, id) : 0;
      if (per > 0) {
        total = this.addCapped(total, bCnt * per);
      }
    }
    return total;
  }

  private optimisticSpentCaseCount(id: string, cone: RelevanceCone, optItemCount: (id: string) => number): number {
    const caseCal = this.index.calibreBySpentCase.get(id);
    if (caseCal === undefined || !cone.caseProductionCalibres.has(caseCal)) {
      return 0;
    }
    const guns = this.index.firearmsByCalibre.get(caseCal) ?? [];
    if (!guns.some((g) => optItemCount(g) >= 1)) {
      return 0;
    }
    let total = 0;
    for (const ammo of this.index.ammoByCalibre.get(caseCal) ?? []) {
      total = this.addCapped(total, optItemCount(ammo));
    }
    return total;
  }

  private optimisticDerivedAndRecipeItemCount(params: {
    readonly id: string;
    readonly cone: RelevanceCone;
    readonly recipesByItem: ReadonlyMap<string, readonly RecipeDef[]>;
    readonly optItemCount: (id: string) => number;
    readonly optRecipeRuns: (recipe: RecipeDef) => number;
  }): number {
    const { id, cone, recipesByItem, optItemCount, optRecipeRuns } = params;
    let total = 0;
    for (const der of this.index.itemDeriversByOutput.get(id) ?? []) {
      if (der.source !== id && cone.items.has(der.source)) {
        total = this.addCapped(total, scaleRollAmount(der.count, optItemCount(der.source)));
      }
    }
    total = this.addCapped(total, this.optimisticSpentCaseCount(id, cone, optItemCount));
    for (const r of recipesByItem.get(id) ?? []) {
      if ('item' in r.result) {
        total = this.addCapped(total, scaleRollAmount(r.result.count, optRecipeRuns(r)));
      }
    }
    return total;
  }

  private optimisticLiquidVolume(params: {
    readonly liq: string;
    readonly replenishingLiquids: ReadonlySet<string>;
    readonly optStock: ReadonlyMap<string, number>;
    readonly optLiquids: ReadonlyMap<string, number>;
    readonly recipesByLiq: ReadonlyMap<string, readonly RecipeDef[]>;
    readonly liqMemo: Map<string, number>;
    readonly visiting: Set<string>;
    readonly optRecipeRuns: (recipe: RecipeDef) => number;
  }): number {
    const { liq, replenishingLiquids, optStock, optLiquids, recipesByLiq, liqMemo, visiting, optRecipeRuns } = params;
    if (replenishingLiquids.has(liq)) {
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
    for (const entry of this.vehicleLiquidKeysByLiquid.get(liq) ?? []) {
      const cnt = optStock.get(entry.key) ?? 0;
      if (cnt > 0) {
        total = this.addCapped(total, scaleRollAmount(entry.volumeMicrolitres, cnt), MAX_LIQUID_STOCK);
      }
    }
    for (const r of recipesByLiq.get(liq) ?? []) {
      const perRun = this.recipeFilledLiquidVolume(r, liq);
      if (perRun > 0) {
        total = this.addCapped(total, scaleRollAmount(perRun, optRecipeRuns(r)), MAX_LIQUID_STOCK);
      }
    }
    visiting.delete(vKey);
    liqMemo.set(liq, total);
    return total;
  }

  private optimisticStationRuns(params: {
    readonly recipe: RecipeDef;
    readonly state: SkillClosureView;
    readonly maxSkills: ReadonlyMap<string, number>;
    readonly optStandingFurnCount: (fId: string) => number;
  }): number {
    const { recipe, state, maxSkills, optStandingFurnCount } = params;
    if (typeof recipe.workstation !== 'string') {
      return Number.POSITIVE_INFINITY;
    }
    const { index } = this;
    const { registry } = index;
    // Continuous single-craft cover is not an upper bound on repeated sequential practice across independent
    // stations, renewable solar days, or recharged batteries; only prune when no station can complete even one run.
    for (const fId of index.furnitureByWorkstation.get(recipe.workstation) ?? []) {
      const def = registry.furniture.get(fId);
      if (!def?.workstation || optStandingFurnCount(fId) < 1) {
        continue;
      }
      if (!isMachine(def) || state.power.unprovenTargets.has(fId)) {
        return Number.POSITIVE_INFINITY;
      }
      const minDur = recipeWorkDurationSeconds(registry, recipe, maxSkills, def.workstation.workFactorBonus);
      const cover = state.power.maxCoverGameSecondsByFurniture.get(fId) ?? 0;
      if (minDur <= EPSILON ? cover > EPSILON : cover >= minDur - EPSILON) {
        return Number.POSITIVE_INFINITY;
      }
    }
    return 0;
  }

  private createOptimisticEvaluator(params: {
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly optStock: ReadonlyMap<string, number>;
    readonly optLiquids: ReadonlyMap<string, number>;
    readonly optDamagedItems: ReadonlyMap<string, readonly DamagedItemSlot[]>;
    readonly optDamagedFurn: ReadonlyMap<string, readonly DamagedFurnitureSlot[]>;
  }): {
    readonly optItemCount: (id: string) => number;
    readonly optRecipeRuns: (recipe: RecipeDef) => number;
  } {
    const { cone, state, replenishing, optStock, optLiquids, optDamagedItems, optDamagedFurn } = params;
    const { index } = this;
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

    const optDestructibleFurnCount = (fId: string): number => {
      const cached = furnMemo.get(fId);
      if (cached !== undefined) {
        return cached;
      }
      const vKey = `f:${fId}`;
      if (visiting.has(vKey)) {
        return Number.POSITIVE_INFINITY;
      }
      visiting.add(vKey);
      let total = (optStock.get(`${FURN_REM_PREFIX}${fId}`) ?? 0) + (optStock.get(`${FURN_FIXED_PREFIX}${fId}`) ?? 0);
      for (const r of recipesByFurn.get(fId) ?? []) {
        total = this.addCapped(total, optRecipeRuns(r));
      }
      visiting.delete(vKey);
      furnMemo.set(fId, total);
      return total;
    };

    const optStandingFurnCount = (fId: string): number =>
      this.addCapped(optDestructibleFurnCount(fId), optStock.get(`${FURN_ESS_PREFIX}${fId}`) ?? 0);

    const optLiqVol = (liq: string): number =>
      this.optimisticLiquidVolume({
        liq,
        replenishingLiquids: replenishing.liquids,
        optStock,
        optLiquids,
        recipesByLiq,
        liqMemo,
        visiting,
        optRecipeRuns,
      });

    const optIndirectItemCount = (id: string): number =>
      this.addCapped(
        this.optimisticWorldSourceItemCount({ id, cone, optStock, optDestructibleFurnCount }),
        this.optimisticDerivedAndRecipeItemCount({ id, cone, recipesByItem, optItemCount, optRecipeRuns }),
      );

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
      const total = this.addCapped(optStock.get(id) ?? 0, optIndirectItemCount(id));
      visiting.delete(vKey);
      itemMemo.set(id, total);
      return total;
    };

    const optStationRuns = (recipe: RecipeDef): number =>
      this.optimisticStationRuns({ recipe, state, maxSkills, optStandingFurnCount });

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
          gRuns = this.addCapped(gRuns, r);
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
          replenishing,
          optDamagedItems,
          optDamagedFurn,
        }),
      );
      return Math.max(0, maxRuns);
    };

    return { optItemCount, optRecipeRuns };
  }

  private optimisticTrainingRecipePractice(params: {
    readonly cone: RelevanceCone;
    readonly role: string;
    readonly curStateLvl: number;
    readonly need: number;
    readonly optRecipeRuns: (recipe: RecipeDef) => number;
  }): number {
    const { cone, role, curStateLvl, need, optRecipeRuns } = params;
    let optPractice = 0;
    for (const recipe of cone.trainingRecipes) {
      for (const a of recipeAwardsFor(this.index.registry, recipe)) {
        if (a.role === role && a.amount > 0 && curStateLvl < Math.min(SKILL_LEVEL_MAX, a.tier)) {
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

  private optimisticSingleCalibrePractice(params: {
    readonly cal: string;
    readonly entry: { readonly awards: readonly PracticeAward[]; readonly requireLongGun: boolean };
    readonly role: string;
    readonly curStateLvl: number;
    readonly optItemCount: (id: string) => number;
  }): number {
    const { cal, entry, role, curStateLvl, optItemCount } = params;
    const perShot = entry.awards
      .filter((a) => a.role === role && a.amount > 0 && curStateLvl < Math.min(SKILL_LEVEL_MAX, a.tier))
      .reduce((s, a) => s + this.effectivePracticeGain(a.amount), 0);
    const guns = (this.index.firearmsByCalibre.get(cal) ?? []).filter(
      (g) => !entry.requireLongGun || this.index.longGuns.has(g),
    );
    if (!(perShot > 0 && guns.some((g) => optItemCount(g) >= 1))) {
      return 0;
    }
    let total = 0;
    for (const ammo of this.index.ammoByCalibre.get(cal) ?? []) {
      const added = scaleRollAmount(perShot, optItemCount(ammo));
      total = added === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : total + added;
    }
    return total;
  }

  private optimisticRolePractice(params: {
    readonly cone: RelevanceCone;
    readonly role: string;
    readonly curStateLvl: number;
    readonly need: number;
    readonly optItemCount: (id: string) => number;
    readonly optRecipeRuns: (recipe: RecipeDef) => number;
  }): number {
    const { cone, role, curStateLvl, need, optItemCount, optRecipeRuns } = params;
    for (const r of cone.repeatableRecipes) {
      if (
        recipeAwardsFor(this.index.registry, r).some((a) => a.role === role && a.amount > 0 && curStateLvl < a.tier)
      ) {
        return Number.POSITIVE_INFINITY;
      }
    }
    let optPractice = this.optimisticTrainingRecipePractice({ cone, role, curStateLvl, need, optRecipeRuns });
    if (optPractice >= need - EPSILON) {
      return optPractice;
    }
    for (const [cal, byRole] of cone.shotCalibres) {
      const entry = byRole.get(role);
      if (!entry) {
        continue;
      }
      const added = this.optimisticSingleCalibrePractice({ cal, entry, role, curStateLvl, optItemCount });
      optPractice = added === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : optPractice + added;
      if (optPractice >= need - EPSILON) {
        return optPractice;
      }
    }
    return optPractice;
  }

  private isRoleOptimisticallyFeasible(params: {
    readonly cone: RelevanceCone;
    readonly role: string;
    readonly initLvl: number;
    readonly initPractice: number;
    readonly curStateLvl: number;
    readonly optItemCount: (id: string) => number;
    readonly optRecipeRuns: (recipe: RecipeDef) => number;
  }): boolean {
    const { cone, role, initLvl, initPractice, curStateLvl, optItemCount, optRecipeRuns } = params;
    // Every cut level k in [initLvl .. curStateLvl] requires activities with tier > k to supply at least
    // sum_{lvl=k}^{curStateLvl} thresholdAt(lvl) (minus initPractice at k === initLvl), because tier-capped
    // activities at tier <= k discard excess practice and cannot advance the character past level k.
    let suffixNeed = 0;
    for (let cutLvl = curStateLvl; cutLvl >= initLvl; cutLvl -= 1) {
      suffixNeed += this.thresholdAt(cutLvl);
      const need = cutLvl === initLvl ? suffixNeed - initPractice : suffixNeed;
      if (
        need > EPSILON &&
        this.optimisticRolePractice({ cone, role, curStateLvl: cutLvl, need, optItemCount, optRecipeRuns }) <
          need - EPSILON
      ) {
        return false;
      }
    }
    return true;
  }

  private addOptimisticHousingSlotDamagedItem(
    optDamagedItems: Map<string, DamagedItemSlot[]>,
    part: { readonly item: string; readonly condition: readonly [number, number] },
    furnCount: number,
  ): void {
    const [lo, hi] = part.condition;
    const maxInc = lo === hi;
    if (lo < 1 || !maxInc) {
      addDamagedItemSlot(optDamagedItems, part.item, {
        count: furnCount,
        condition: lo,
        maxCondition: hi,
        maxInclusive: maxInc,
      });
    }
  }

  private addOptimisticBlueprintDamagedItems(
    bp: NonNullable<ReturnType<StaticReachabilityIndex['partBlueprintByFurniture']['get']>>,
    furnCount: number,
    optDamagedItems: Map<string, DamagedItemSlot[]>,
  ): void {
    const among = bp.failure?.among ?? [];
    for (const slot of bp.slots) {
      if (slot.initial && !(among.length === 1 && among[0] === slot.id)) {
        this.addOptimisticHousingSlotDamagedItem(optDamagedItems, slot.initial, furnCount);
      }
      if (slot.failed && among.includes(slot.id)) {
        this.addOptimisticHousingSlotDamagedItem(optDamagedItems, slot.failed, furnCount);
      }
    }
  }

  private addOptimisticHousingDamagedItems(params: {
    readonly cone: RelevanceCone;
    readonly optStock: ReadonlyMap<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
  }): void {
    const { cone, optStock, optDamagedItems } = params;
    for (const fId of cone.furniture) {
      const bp = this.index.partBlueprintByFurniture.get(fId);
      const furnCount =
        (optStock.get(`${FURN_REM_PREFIX}${fId}`) ?? 0) + (optStock.get(`${FURN_FIXED_PREFIX}${fId}`) ?? 0);
      if (bp && furnCount > 0) {
        this.addOptimisticBlueprintDamagedItems(bp, furnCount, optDamagedItems);
      }
    }
  }

  private addOptimisticVehicleDamagedItems(
    optStock: ReadonlyMap<string, number>,
    optDamagedItems: Map<string, DamagedItemSlot[]>,
  ): void {
    for (const [vIdx, veh] of this.world.vehicles.entries()) {
      for (const fit of cachedVehicleFittingPlan(this.index, veh)) {
        if (!fit.removable || (fit.conditionMin >= 1 && fit.conditionMaxInclusive)) {
          continue;
        }
        const cnt = optStock.get(`${VEHICLE_PREFIX}${vIdx}:${fit.id}`) ?? 0;
        if (cnt > 0) {
          addDamagedItemSlot(optDamagedItems, fit.part, {
            count: cnt,
            condition: fit.conditionMin,
            maxCondition: fit.conditionMax,
            maxInclusive: fit.conditionMaxInclusive,
            conditionSupport: fit.conditionSupport,
          });
        }
      }
    }
  }

  private addOptimisticHousingAndVehicleDamagedItems(params: {
    readonly cone: RelevanceCone;
    readonly optStock: ReadonlyMap<string, number>;
    readonly optDamagedItems: Map<string, DamagedItemSlot[]>;
  }): void {
    this.addOptimisticHousingDamagedItems(params);
    this.addOptimisticVehicleDamagedItems(params.optStock, params.optDamagedItems);
  }

  private pruneImpossibleRolesInCone(params: {
    readonly cone: RelevanceCone;
    readonly startPool: MutableFinitePool;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
    readonly initialProg: ProgSnapshot;
    readonly prevLevels: ReadonlyMap<string, number>;
  }): void {
    const { cone, startPool, state, replenishing, prunedBudgets, prunedGroups, initialProg, prevLevels } = params;
    const optStock = new Map(startPool.stock);
    const optLiquids = new Map(startPool.liquids);
    const optDamagedItems = new Map<string, DamagedItemSlot[]>(
      [...startPool.damagedItems].map(([k, l]) => [k, l.map((s) => ({ ...s }))]),
    );
    const optDamagedFurn = new Map<string, DamagedFurnitureSlot[]>(
      [...startPool.damagedFurniture].map(([k, l]) => [k, l.map((s) => ({ ...s }))]),
    );

    this.relaxAllChoiceGroups({ cone, prunedGroups, optStock, optLiquids, optDamagedItems, optDamagedFurn });
    this.relaxAllLootBudgets({ cone, startPool, prunedBudgets, optStock, optLiquids, optDamagedItems });
    this.addOptimisticHousingAndVehicleDamagedItems({ cone, optStock, optDamagedItems });
    const { optItemCount, optRecipeRuns } = this.createOptimisticEvaluator({
      cone,
      state,
      replenishing,
      optStock,
      optLiquids,
      optDamagedItems,
      optDamagedFurn,
    });

    for (const role of cone.roles) {
      const curStateLvl = prevLevels.get(role) ?? 0;
      const goalLvl = cone.goalLevels.get(role) ?? curStateLvl;
      const skillId = claimed(this.index.registry.skills, role)?.id;
      const hasWaiting = skillId !== undefined && (initialProg.charState?.waitingPractice[skillId]?.length ?? 0) > 0;
      if (curStateLvl >= goalLvl || hasWaiting) {
        continue;
      }
      if (
        !this.isRoleOptimisticallyFeasible({
          cone,
          role,
          initLvl: initialProg.levels.get(role) ?? 0,
          initPractice: initialProg.practice.get(role) ?? 0,
          curStateLvl,
          optItemCount,
          optRecipeRuns,
        })
      ) {
        cone.goalLevels.set(role, curStateLvl);
      }
    }
  }

  // ---- Deficit-Driven Sound Witness Fast Path & Bounded Exact Forward Component Search ----

  private recordSupplyStep(
    suppliers: Map<string, WitnessSupplyStep[]>,
    targetKey: string,
    step: WitnessSupplyStep,
  ): void {
    const list = suppliers.get(targetKey);
    if (list) {
      list.push(step);
    } else {
      suppliers.set(targetKey, [step]);
    }
  }

  private addBudgetOptionExtraSuppliers(
    cone: RelevanceCone,
    option: LootRollOption,
    step: WitnessSupplyStep,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    for (const d of option.damagedItems) {
      if (cone.damagedItems.has(d.item)) {
        addSup(`dmgItem:${d.item}`, step);
      }
    }
    for (const actorId of option.actorTypes ?? []) {
      if (cone.actorDamageIds.has(actorId)) {
        addSup(`actor:${actorId}`, step);
      }
    }
    for (const sub of option.subRolls) {
      if (cone.lootBudgets.has(sub.budgetId)) {
        addSup(`budget:${sub.budgetId}`, step);
      }
    }
  }

  private addDonorAndBrokenVesselLiquidSuppliers(params: {
    readonly cone: RelevanceCone;
    readonly embeddedDonors:
      | readonly { readonly donor: { readonly liquids: readonly { readonly liquid: string }[] } }[]
      | undefined;
    readonly brokenFilledVessels: readonly BrokenFilledVesselEntry[] | undefined;
    readonly step: WitnessSupplyStep;
    readonly addSup: (k: string, s: WitnessSupplyStep) => void;
  }): void {
    const { cone, embeddedDonors, brokenFilledVessels, step, addSup } = params;
    for (const emb of embeddedDonors ?? []) {
      for (const l of emb.donor.liquids) {
        if (cone.liquids.has(l.liquid)) {
          addSup(`liq:${l.liquid}`, step);
        }
      }
    }
    for (const bfv of brokenFilledVessels ?? []) {
      if (cone.liquids.has(bfv.liquid)) {
        addSup(`liq:${bfv.liquid}`, step);
      }
    }
  }

  private addSingleBudgetOptionSuppliers(
    cone: RelevanceCone,
    budgetId: string,
    option: LootRollOption,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    const step: WitnessSupplyStep = { kind: 'budget', budgetId, option };
    for (const e of option.items) {
      if (cone.items.has(e.item)) {
        addSup(`item:${e.item}`, step);
      }
    }
    for (const l of option.liquids) {
      if (cone.liquids.has(l.liquid)) {
        addSup(`liq:${l.liquid}`, step);
      }
    }
    this.addDonorAndBrokenVesselLiquidSuppliers({
      cone,
      embeddedDonors: option.embeddedDonors,
      brokenFilledVessels: option.brokenFilledVessels,
      step,
      addSup,
    });
    this.addBudgetOptionExtraSuppliers(cone, option, step, addSup);
  }

  private addBudgetSuppliers(
    cone: RelevanceCone,
    prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    for (const [budgetId, options] of prunedBudgets) {
      for (const option of options) {
        this.addSingleBudgetOptionSuppliers(cone, budgetId, option, addSup);
      }
    }
  }

  private addChoiceVariantResourceSuppliers(
    cone: RelevanceCone,
    v: PlacementVariantDelta,
    step: WitnessSupplyStep,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    for (const e of v.items) {
      if (cone.items.has(e.item)) {
        addSup(`item:${e.item}`, step);
      }
    }
    for (const l of v.liquids) {
      if (cone.liquids.has(l.liquid)) {
        addSup(`liq:${l.liquid}`, step);
      }
    }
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
  }

  private addChoiceVariantVehicleSuppliers(
    cone: RelevanceCone,
    vehicles: PlacementVariantDelta['vehicles'],
    step: WitnessSupplyStep,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    for (const ve of vehicles) {
      if (!(ve.count > 0 && cone.vehicleSpecs.has(ve.specKey))) {
        continue;
      }
      const vIdx = this.world.vehicleIdxBySpecKey.get(ve.specKey);
      if (vIdx === undefined) {
        continue;
      }
      for (const fit of cachedVehicleFittingPlan(this.index, this.world.vehicles[vIdx]!)) {
        if (fit.removable && cone.vehicleKeys.has(`${VEHICLE_PREFIX}${vIdx}:${fit.id}`)) {
          addSup(`veh:${vIdx}:${fit.id}`, step);
        }
      }
    }
  }

  private addChoiceVariantWorldSuppliers(
    cone: RelevanceCone,
    v: PlacementVariantDelta,
    step: WitnessSupplyStep,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    for (const b of v.blocks) {
      if (cone.blocks.has(b)) {
        addSup(`block:${b}`, step);
      }
    }
    this.addChoiceVariantVehicleSuppliers(cone, v.vehicles, step, addSup);
    for (const a of v.actorTypes) {
      if (cone.actorDamageIds.has(a.actor)) {
        addSup(`actor:${a.actor}`, step);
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

  private addChoiceVariantExtraSuppliers(
    cone: RelevanceCone,
    v: PlacementVariantDelta,
    step: WitnessSupplyStep,
    addSup: (k: string, s: WitnessSupplyStep) => void,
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
    this.addDonorAndBrokenVesselLiquidSuppliers({
      cone,
      embeddedDonors: v.embeddedDonors,
      brokenFilledVessels: v.brokenFilledVessels,
      step,
      addSup,
    });
    this.addChoiceVariantWorldSuppliers(cone, v, step, addSup);
  }

  private addChoiceVariantSuppliers(
    cone: RelevanceCone,
    prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    for (const [groupId, variants] of prunedGroups) {
      for (const pv of variants) {
        const v = pv.variant;
        const step: WitnessSupplyStep = { kind: 'choice', groupId, variantIdx: pv.variantIdx, variant: v };
        this.addChoiceVariantResourceSuppliers(cone, v, step, addSup);
        this.addChoiceVariantExtraSuppliers(cone, v, step, addSup);
      }
    }
  }

  private addHousingSlotItemAndDamageSup(params: {
    readonly cone: RelevanceCone;
    readonly part: { readonly item: string; readonly condition: readonly [number, number] };
    readonly step: WitnessSupplyStep;
    readonly addSup: (k: string, s: WitnessSupplyStep) => void;
  }): void {
    const { cone, part, step, addSup } = params;
    if (cone.items.has(part.item)) {
      addSup(`item:${part.item}`, step);
    }
    if (cone.damagedItems.has(part.item) && part.condition[0] < 1) {
      addSup(`dmgItem:${part.item}`, step);
    }
  }

  private addFurnitureSlotSupplySteps(
    cone: RelevanceCone,
    fId: string,
    step: WitnessSupplyStep,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    const bp = this.index.partBlueprintByFurniture.get(fId);
    const among = bp?.failure?.among ?? [];
    for (const s of bp?.slots ?? []) {
      if (s.initial && !(among.length === 1 && among[0] === s.id)) {
        this.addHousingSlotItemAndDamageSup({ cone, part: s.initial, step, addSup });
      }
      if (s.failed && among.includes(s.id)) {
        this.addHousingSlotItemAndDamageSup({ cone, part: s.failed, step, addSup });
      }
    }
  }

  private addSingleFurnitureSupplySteps(
    cone: RelevanceCone,
    fId: string,
    def: NonNullable<ReturnType<Registry['furniture']['get']>>,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    const step: WitnessSupplyStep = { kind: 'furn', furnId: fId };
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
    this.addFurnitureSlotSupplySteps(cone, fId, step, addSup);
  }

  private addEmbeddedDonorLiquidSupplySteps(
    cone: RelevanceCone,
    itemId: string,
    step: WitnessSupplyStep,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    for (const donor of this.world.embeddedCraftedDonors.get(itemId) ?? []) {
      for (const l of donor.liquids) {
        if (cone.liquids.has(l.liquid)) {
          addSup(`liq:${l.liquid}`, step);
        }
      }
    }
  }

  private addSingleItemSupplySteps(
    cone: RelevanceCone,
    itemId: string,
    def: ItemDef,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    const step: WitnessSupplyStep = { kind: 'item', itemId };
    for (const outId of [def.serving?.empty, def.unpack?.item]) {
      if (outId !== undefined && cone.items.has(outId)) {
        addSup(`item:${outId}`, step);
      }
    }
    for (const row of [...(def.salvage ?? []), ...(def.disassembly?.yields ?? [])]) {
      if (cone.items.has(row.item)) {
        addSup(`item:${row.item}`, step);
      }
    }
    this.addEmbeddedDonorLiquidSupplySteps(cone, itemId, step, addSup);
  }

  private addBoardingSupplySteps(cone: RelevanceCone, addSup: (k: string, s: WitnessSupplyStep) => void): void {
    const { registry } = this.index;
    for (const bId of cone.boardings) {
      const step: WitnessSupplyStep = { kind: 'boarding', boardingId: bId };
      for (const y of registry.boardings.get(bId)?.takeApart?.yields ?? []) {
        if (cone.items.has(y.item)) {
          addSup(`item:${y.item}`, step);
        }
      }
    }
  }

  private addSingleVehicleFittingSupplySteps(params: {
    readonly cone: RelevanceCone;
    readonly vIdx: number;
    readonly plan: readonly VehicleFittingPlan[];
    readonly fit: VehicleFittingPlan;
    readonly addSup: (k: string, s: WitnessSupplyStep) => void;
  }): void {
    const { cone, vIdx, plan, fit, addSup } = params;
    const step: WitnessSupplyStep = { kind: 'vehicle', vIdx, fitId: fit.id };
    addSup(`vpeel:${vIdx}:${fit.id}`, step);
    if (cone.items.has(fit.part)) {
      addSup(`item:${fit.part}`, step);
    }
    if (cone.damagedItems.has(fit.part) && fit.conditionMin < 1) {
      addSup(`dmgItem:${fit.part}`, step);
    }
    if (
      fit.liquid &&
      fit.liquid.volumeMicrolitres > EPSILON &&
      !tankHasImmediateMountedFiller(fit) &&
      cone.liquids.has(fit.liquid.liquid)
    ) {
      addSup(`liq:${fit.liquid.liquid}`, step);
    }
    const unlocks = vehicleCoverGatedUnlocks(this.index, plan, fit.id);
    for (const entry of unlocks.items) {
      if (cone.items.has(entry.item)) {
        addSup(`item:${entry.item}`, step);
      }
    }
    for (const liq of unlocks.liquids) {
      if (cone.liquids.has(liq.liquid)) {
        addSup(`liq:${liq.liquid}`, step);
      }
    }
  }

  private addVehicleSupplySteps(cone: RelevanceCone, addSup: (k: string, s: WitnessSupplyStep) => void): void {
    for (const [vIdx, veh] of this.world.vehicles.entries()) {
      const plan = cachedVehicleFittingPlan(this.index, veh);
      for (const fit of plan) {
        if (fit.removable && cone.vehicleKeys.has(`${VEHICLE_PREFIX}${vIdx}:${fit.id}`)) {
          this.addSingleVehicleFittingSupplySteps({ cone, vIdx, plan, fit, addSup });
        }
      }
    }
  }

  private addWorldSupplySteps(cone: RelevanceCone, addSup: (k: string, s: WitnessSupplyStep) => void): void {
    const { registry } = this.index;
    for (const fId of cone.furniture) {
      const def = registry.furniture.get(fId);
      if (def) {
        this.addSingleFurnitureSupplySteps(cone, fId, def, addSup);
      }
    }
    for (const itemId of cone.items) {
      const def = registry.items.get(itemId);
      if (def) {
        this.addSingleItemSupplySteps(cone, itemId, def, addSup);
      }
    }
    this.addBoardingSupplySteps(cone, addSup);
    this.addVehicleSupplySteps(cone, addSup);
  }

  private addRepairRecipeLiquidSuppliers(
    cone: RelevanceCone,
    recipe: RecipeDef,
    step: WitnessSupplyStep,
    addSup: (k: string, s: WitnessSupplyStep) => void,
  ): void {
    if (recipe.repair?.entity !== undefined || recipe.repair?.block !== undefined || !('item' in recipe.result)) {
      return;
    }
    for (const bfv of this.world.brokenFilledVessels.get(recipe.result.item) ?? []) {
      if (bfv.count > 0 && cone.liquids.has(bfv.liquid)) {
        addSup(`liq:${bfv.liquid}`, step);
      }
    }
  }

  private addRecipeSupplySteps(cone: RelevanceCone, addSup: (k: string, s: WitnessSupplyStep) => void): void {
    for (const r of cone.recipes) {
      const step: WitnessSupplyStep = { kind: 'recipe', recipe: r };
      if (isRepairRecipe(r)) {
        this.addRepairRecipeLiquidSuppliers(cone, r, step, addSup);
        continue;
      }
      if ('item' in r.result) {
        if (cone.items.has(r.result.item)) {
          addSup(`item:${r.result.item}`, step);
        }
        const liq = this.index.initialLiquidByVessel.get(r.result.item);
        if (liq !== undefined && cone.liquids.has(liq)) {
          addSup(`liq:${liq}`, step);
        }
      } else if ('entity' in r.result && cone.furniture.has(r.result.entity)) {
        addSup(`furn:${r.result.entity}`, step);
      }
    }
  }

  private addChargerSupplySteps(cone: RelevanceCone, addSup: (k: string, s: WitnessSupplyStep) => void): void {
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

  private addRecipeAndChargerSupplySteps(cone: RelevanceCone, addSup: (k: string, s: WitnessSupplyStep) => void): void {
    this.addRecipeSupplySteps(cone, addSup);
    this.addChargerSupplySteps(cone, addSup);
    for (const calibre of cone.caseProductionCalibres) {
      const sc = spentCaseId(calibre);
      if (cone.items.has(sc)) {
        addSup(`item:${sc}`, { kind: 'shot', calibre });
      }
    }
  }

  private buildConeSupplyGraph(params: {
    readonly cone: RelevanceCone;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
  }): Map<string, WitnessSupplyStep[]> {
    const { cone, prunedBudgets, prunedGroups } = params;
    const suppliers = new Map<string, WitnessSupplyStep[]>();
    const addSup = (k: string, s: WitnessSupplyStep) => this.recordSupplyStep(suppliers, k, s);
    this.addBudgetSuppliers(cone, prunedBudgets, addSup);
    this.addChoiceVariantSuppliers(cone, prunedGroups, addSup);
    this.addWorldSupplySteps(cone, addSup);
    this.addRecipeAndChargerSupplySteps(cone, addSup);
    return suppliers;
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

  private enqueueFurnSupplyPrereqs(cone: RelevanceCone, furnId: string, enqueue: (k: string) => void): void {
    enqueue(`furn:${furnId}`);
    this.enqueueQualityItems(cone, this.index.registry.furniture.get(furnId)?.takeApart?.yield?.qualities, enqueue);
    for (const slot of this.index.partBlueprintByFurniture.get(furnId)?.slots ?? []) {
      this.enqueueQualityItems(cone, slot.service.qualities, enqueue);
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

  private enqueueRecipeSupplyPrereqs(params: {
    readonly recipe: RecipeDef;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly curPool: MutableFinitePool;
    readonly enqueue: (k: string) => void;
  }): void {
    const { recipe, cone, state, curPool, enqueue } = params;
    this.enqueueRecipeComponentPrereqs(recipe, curPool, enqueue);
    if (typeof recipe.workstation === 'string') {
      for (const fId of this.index.furnitureByWorkstation.get(recipe.workstation) ?? []) {
        if (cone.furniture.has(fId) && poolFurnitureCount(curPool, fId) < 1) {
          enqueue(`furn:${fId}`);
        }
      }
    }
    for (const [q, lvl] of Object.entries(recipe.qualities)) {
      if (
        !poolMeetsQualities({
          index: this.index,
          state,
          pool: curPool,
          segments: this.segments,
          qualities: { [q]: lvl },
          onPowerBindingTruncated: this.markPowerBindingTruncated,
        })
      ) {
        this.enqueueQualityItems(cone, { [q]: lvl }, enqueue);
      }
    }
  }

  private enqueueChargerSupplyPrereqs(
    curPool: MutableFinitePool,
    chargerId: string,
    cellId: string,
    enqueue: (k: string) => void,
  ): void {
    if (poolFurnitureCount(curPool, chargerId) < 1) {
      enqueue(`furn:${chargerId}`);
    }
    if ((curPool.stock.get(cellId) ?? 0) < 1) {
      enqueue(`item:${cellId}`);
    }
  }

  private enqueueShotSupplyPrereqs(
    cone: RelevanceCone,
    curPool: MutableFinitePool,
    calibre: string,
    enqueue: (k: string) => void,
  ): void {
    for (const gun of this.index.firearmsByCalibre.get(calibre) ?? []) {
      if (cone.items.has(gun) && (curPool.stock.get(gun) ?? 0) < 1) {
        enqueue(`item:${gun}`);
      }
    }
    for (const ammo of this.index.ammoByCalibre.get(calibre) ?? []) {
      if (cone.items.has(ammo) && (curPool.stock.get(ammo) ?? 0) < 1) {
        enqueue(`item:${ammo}`);
      }
    }
  }

  private enqueueVehicleSupplyPrereqs(params: {
    readonly cone: RelevanceCone;
    readonly curPool: MutableFinitePool;
    readonly vIdx: number;
    readonly fitId: string;
    readonly enqueue: (k: string) => void;
  }): void {
    const { cone, curPool, vIdx, fitId, enqueue } = params;
    const veh = this.world.vehicles[vIdx];
    if (!veh) {
      return;
    }
    const plan = cachedVehicleFittingPlan(this.index, veh);
    const seen = new Set<string>();
    const visitFit = (id: string) => {
      if (seen.has(id)) {
        return;
      }
      seen.add(id);
      const myRem = curPool.stock.get(`${VEHICLE_PREFIX}${vIdx}:${id}`) ?? 0;
      if (myRem < 1) {
        enqueue(`veh:${vIdx}:${id}`);
      }
      const fit = plan.find((f) => f.id === id);
      if (!fit) {
        return;
      }
      if (fit.qualities.length > 0) {
        this.enqueueQualityItems(cone, Object.fromEntries(fit.qualities), enqueue);
      }
      this.enqueueVehicleFitBlockers({ curPool, vIdx, myRem, blockedBy: fit.blockedBy, enqueue, visitFit });
    };
    visitFit(fitId);
  }

  private enqueueVehicleFitBlockers(params: {
    readonly curPool: MutableFinitePool;
    readonly vIdx: number;
    readonly myRem: number;
    readonly blockedBy: readonly string[];
    readonly enqueue: (k: string) => void;
    readonly visitFit: (id: string) => void;
  }): void {
    const { curPool, vIdx, myRem, blockedBy, enqueue, visitFit } = params;
    for (const blId of blockedBy) {
      if (myRem >= 1 && (curPool.stock.get(`${VEHICLE_PREFIX}${vIdx}:${blId}`) ?? 0) >= myRem) {
        enqueue(`vpeel:${vIdx}:${blId}`);
      }
      visitFit(blId);
    }
  }

  private enqueueSupplyPrereqs(params: {
    readonly step: WitnessSupplyStep;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly curPool: MutableFinitePool;
    readonly enqueue: (k: string) => void;
  }): void {
    const { step: s, cone, state, curPool, enqueue } = params;
    const { registry } = this.index;
    switch (s.kind) {
      case 'budget':
        enqueue(`budget:${s.budgetId}`);
        return;
      case 'choice':
        enqueue(`choice:${s.groupId}`);
        return;
      case 'furn':
        this.enqueueFurnSupplyPrereqs(cone, s.furnId, enqueue);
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
        this.enqueueChargerSupplyPrereqs(curPool, s.chargerId, s.cellId, enqueue);
        return;
      case 'recipe':
        this.enqueueRecipeSupplyPrereqs({ recipe: s.recipe, cone, state, curPool, enqueue });
        return;
      case 'shot':
        this.enqueueShotSupplyPrereqs(cone, curPool, s.calibre, enqueue);
        return;
      case 'vehicle':
        this.enqueueVehicleSupplyPrereqs({ cone, curPool, vIdx: s.vIdx, fitId: s.fitId, enqueue });
        return;
      default:
        return;
    }
  }

  private tryImmediateSupplyAction(params: {
    readonly step: WitnessSupplyStep;
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly neededUnits: number;
    readonly makeChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => SearchNode;
  }): SearchNode | undefined {
    const { step: s, cur, cone, neededUnits, makeChild } = params;
    if (s.kind === 'budget') {
      const bKey = `${LOOT_PREFIX}${s.budgetId}`;
      const have = cur.pool.stock.get(bKey) ?? 0;
      if (have < 1) {
        return undefined;
      }
      const rolls = Math.min(have, Math.max(1, neededUnits));
      const nextPool = cloneFinitePool(cur.pool);
      spendStock(nextPool.stock, bKey, rolls);
      applyLootOptionToPool({ index: this.index, world: this.world, pool: nextPool, option: s.option, rolls, cone });
      return makeChild({ nextProg: cur.prog, nextPool, costDelta: 0.1 * rolls });
    }
    if (s.kind === 'choice') {
      const gKey = `${CHOICE_PREFIX}${s.groupId}`;
      const have = cur.pool.stock.get(gKey) ?? 0;
      if (have < 1) {
        return undefined;
      }
      const group = this.world.placementChoiceGroups.get(s.groupId);
      const cap = choiceVariantRemainingCap(cur.pool, group, s.variantIdx);
      if (cap < 1) {
        return undefined;
      }
      const picks = Math.min(have, cap, Math.max(1, neededUnits));
      const nextPool = cloneFinitePool(cur.pool);
      spendStock(nextPool.stock, gKey, picks);
      applyVariantDeltaToPool({
        index: this.index,
        world: this.world,
        pool: nextPool,
        groupId: s.groupId,
        variantIdx: s.variantIdx,
        variant: s.variant,
        count: picks,
        cone,
      });
      return makeChild({ nextProg: cur.prog, nextPool, costDelta: 0.1 * picks });
    }
    return undefined;
  }

  private recordGainedConeStockOutputs(params: {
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
    for (const vKey of cone.vehicleKeys) {
      if ((nextPool.stock.get(vKey) ?? 0) < (curPool.stock.get(vKey) ?? 0)) {
        out.push({ key: `vpeel:${vKey.slice(VEHICLE_PREFIX.length)}`, node });
      }
    }
  }

  private recordGainedConeFurnAndChargeOutputs(params: {
    readonly curPool: MutableFinitePool;
    readonly nextPool: MutableFinitePool;
    readonly node: SearchNode;
    readonly cone: RelevanceCone;
    readonly out: { readonly key: string; readonly node: SearchNode }[];
  }): void {
    const { curPool, nextPool, node, cone, out } = params;
    for (const fId of cone.furniture) {
      if (poolFurnitureCount(nextPool, fId) > poolFurnitureCount(curPool, fId)) {
        out.push({ key: `furn:${fId}`, node });
      }
    }
    for (const cId of cone.consumables) {
      const [prevBin] = curPool.consumableCells.get(cId) ?? [];
      const [nextBin] = nextPool.consumableCells.get(cId) ?? [];
      const gained = nextBin !== undefined && (prevBin === undefined || compareCellBinCharge(nextBin, prevBin) > 0);
      if (gained) {
        out.push({ key: `charge:${cId}`, node });
      }
    }
  }

  private recordGainedConeDamagedOutputs(params: {
    readonly curPool: MutableFinitePool;
    readonly nextPool: MutableFinitePool;
    readonly node: SearchNode;
    readonly cone: RelevanceCone;
    readonly out: { readonly key: string; readonly node: SearchNode }[];
  }): void {
    const { curPool, nextPool, node, cone, out } = params;
    for (const id of cone.damagedItems) {
      if (totalDamagedItemCount(nextPool, id) > totalDamagedItemCount(curPool, id)) {
        out.push({ key: `dmgItem:${id}`, node });
      }
    }
    for (const id of cone.damagedFurniture) {
      if (totalDamagedFurnitureCount(nextPool, id) > totalDamagedFurnitureCount(curPool, id)) {
        out.push({ key: `dmgFurn:${id}`, node });
      }
    }
    for (const id of cone.damagedBlocks) {
      if (totalDamagedBlockCount(nextPool, id) > totalDamagedBlockCount(curPool, id)) {
        out.push({ key: `dmgBlock:${id}`, node });
      }
    }
  }

  private recordGainedConeOutputs(params: {
    readonly curPool: MutableFinitePool;
    readonly nextPool: MutableFinitePool;
    readonly node: SearchNode;
    readonly cone: RelevanceCone;
    readonly out: { readonly key: string; readonly node: SearchNode }[];
  }): void {
    this.recordGainedConeStockOutputs(params);
    this.recordGainedConeFurnAndChargeOutputs(params);
    this.recordGainedConeDamagedOutputs(params);
  }

  private collectReadyWitnessProducers(params: {
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly makeChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => SearchNode;
  }): { readonly key: string; readonly node: SearchNode }[] {
    const { cur, cone, state, replenishing, currentSkills, makeChild } = params;
    const out: { readonly key: string; readonly node: SearchNode }[] = [];
    const collect = (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => {
      this.recordGainedConeOutputs({
        curPool: cur.pool,
        nextPool: child.nextPool,
        node: makeChild(child),
        cone,
        out,
      });
    };
    this.expandNonCraftProducers({
      pool: cur.pool,
      prog: cur.prog,
      cone,
      state,
      skills: currentSkills,
      pushChild: collect,
    });
    this.expandFiniteChargerTransitions({
      pool: cur.pool,
      prog: cur.prog,
      cone,
      state,
      skills: currentSkills,
      pushChild: collect,
    });
    this.expandFiniteDamageTransitions({
      pool: cur.pool,
      prog: cur.prog,
      cone,
      state,
      replenishing,
      pushChild: collect,
    });
    this.expandRecipeActions({
      pool: cur.pool,
      prog: cur.prog,
      cone,
      state,
      replenishing,
      skills: currentSkills,
      pushChild: collect,
    });
    if (cone.caseProductionCalibres.size > 0) {
      this.expandFirearmShots({ pool: cur.pool, prog: cur.prog, cone, replenishing, pushChild: collect });
    }
    return out;
  }

  private collectGroupComponentDeficit(
    group: RecipeDef['components'][number],
    curPool: MutableFinitePool,
    cone: RelevanceCone,
    replenishing: ReplenishingPool,
  ): { readonly targets: string[]; readonly need: number } | undefined {
    const replPourable = replenishing.pourableLiquids ?? replenishing.liquids;
    const satisfied = group.some((a) =>
      'item' in a
        ? isItemReplenishingAsSolidComponent(this.index.registry, replenishing, a.item) ||
          (curPool.stock.get(a.item) ?? 0) >= a.count
        : replPourable.has(a.liquid) || (curPool.liquids.get(a.liquid) ?? 0) >= a.volumeMicrolitres,
    );
    if (satisfied) {
      return undefined;
    }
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

  private collectMissingQualityTargets(cone: RelevanceCone, quality: string, level: number): string[] {
    const targets: string[] = [];
    for (const e of this.index.itemsByQuality.get(quality) ?? []) {
      if (e.level < level || !cone.items.has(e.item)) {
        continue;
      }
      targets.push(`item:${e.item}`);
      const slot = this.index.registry.items.get(e.item)?.consumableSlot;
      for (const cId of slot?.accepts ?? []) {
        if (cone.consumables.has(cId)) {
          targets.push(`item:${cId}`, `charge:${cId}`);
        }
      }
    }
    return targets;
  }

  private collectRepairTargetDeficit(params: {
    readonly recipe: RecipeDef;
    readonly curPool: MutableFinitePool;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
  }): { readonly targets: string[]; readonly need: number } | undefined {
    const { recipe, curPool, state, replenishing } = params;
    if (
      !isRepairRecipe(recipe) ||
      hasRecurringRepairWear({
        index: this.index,
        world: this.world,
        state,
        replenishingItems: replenishing.items,
        replenishingFactoryFullCells: replenishing.factoryFullCells,
        recipe,
      })
    ) {
      return undefined;
    }
    if (recipe.repair?.entity !== undefined) {
      return totalDamagedFurnitureCount(curPool, recipe.repair.entity) < 1
        ? { targets: [`dmgFurn:${recipe.repair.entity}`], need: 1 }
        : undefined;
    }
    if (recipe.repair?.block !== undefined) {
      return totalDamagedBlockCount(curPool, recipe.repair.block) < 1
        ? { targets: [`dmgBlock:${recipe.repair.block}`], need: 1 }
        : undefined;
    }
    if ('item' in recipe.result && totalDamagedItemCount(curPool, recipe.result.item) < 1) {
      return { targets: [`dmgItem:${recipe.result.item}`], need: 1 };
    }
    return undefined;
  }

  private collectRecipeWitnessDeficits(params: {
    readonly recipe: RecipeDef;
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly currentSkills: ReadonlyMap<string, number>;
  }): { readonly targets: string[]; readonly need: number }[] {
    const { recipe, cur, cone, state, replenishing, currentSkills } = params;
    const deficits: { readonly targets: string[]; readonly need: number }[] = [];
    if (!recipeKnownAt(recipe, state.unconditionalNonSkillKnowledge, cur.pool.learnedRecipes, currentSkills)) {
      const books = cone.conditionalBookRecipes.get(recipe.id) ?? [];
      deficits.push({ targets: books.map((b) => `item:${b}`), need: 1 });
    }
    for (const group of recipe.components) {
      const deficit = this.collectGroupComponentDeficit(group, cur.pool, cone, replenishing);
      if (deficit) {
        deficits.push(deficit);
      }
    }
    if (typeof recipe.workstation === 'string') {
      const providers = this.index.furnitureByWorkstation.get(recipe.workstation) ?? [];
      if (
        !providers.some((fId) =>
          poolWorkstationActive({
            index: this.index,
            state,
            pool: cur.pool,
            segments: this.segments,
            furnitureId: fId,
            onPowerBindingTruncated: this.markPowerBindingTruncated,
          }),
        )
      ) {
        const targets = providers.filter((f) => cone.furniture.has(f)).map((f) => `furn:${f}`);
        deficits.push({ targets, need: 1 });
      }
    }
    for (const [q, lvl] of Object.entries(recipe.qualities)) {
      if (
        !poolMeetsQualities({
          index: this.index,
          state,
          pool: cur.pool,
          segments: this.segments,
          qualities: { [q]: lvl },
          onPowerBindingTruncated: this.markPowerBindingTruncated,
        })
      ) {
        deficits.push({ targets: this.collectMissingQualityTargets(cone, q, lvl), need: 1 });
      }
    }
    const repairDeficit = this.collectRepairTargetDeficit({
      recipe,
      curPool: cur.pool,
      state,
      replenishing,
    });
    if (repairDeficit) {
      deficits.push(repairDeficit);
    }
    if (!recipeSkillsMetAt(this.index.registry, recipe, currentSkills)) {
      return [];
    }
    return deficits;
  }

  private materializeWitnessTarget(params: {
    readonly targetKeys: readonly string[];
    readonly neededUnits: number;
    readonly suppliers: ReadonlyMap<string, readonly WitnessSupplyStep[]>;
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly producerCache: { items?: { readonly key: string; readonly node: SearchNode }[] | undefined };
    readonly makeChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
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
    const queue = [...targetKeys];
    const enqueue = (k: string) => {
      if (!visitedTargets.has(k)) {
        visitedTargets.add(k);
        queue.push(k);
      }
    };
    while (queue.length > 0) {
      const target = queue.shift()!;
      const steps = suppliers.get(target);
      if (steps) {
        for (const step of steps) {
          const immediate = this.tryImmediateSupplyAction({ step, cur, cone, neededUnits, makeChild });
          if (immediate) {
            return immediate;
          }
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
      for (const step of steps ?? []) {
        this.enqueueSupplyPrereqs({ step, cone, state, curPool: cur.pool, enqueue });
      }
    }
    return undefined;
  }

  private isRecipeWitnessDeficitCandidate(params: {
    readonly recipe: RecipeDef;
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly isUsefulAward: (a: PracticeAward) => boolean;
  }): boolean {
    const { recipe, cur, cone, state, currentSkills, isUsefulAward } = params;
    const knownNow = recipeKnownAt(
      recipe,
      state.unconditionalNonSkillKnowledge,
      cur.pool.learnedRecipes,
      currentSkills,
    );
    const bookable = !knownNow && (cone.conditionalBookRecipes.get(recipe.id)?.length ?? 0) > 0;
    return (
      (knownNow || bookable) &&
      recipeSkillsMetAt(this.index.registry, recipe, currentSkills) &&
      recipeAwardsFor(this.index.registry, recipe).some(isUsefulAward)
    );
  }

  private pickRecipeWitnessDeficitStep(params: {
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly isUsefulAward: (a: PracticeAward) => boolean;
    readonly materializeTarget: (targetKeys: readonly string[], neededUnits: number) => SearchNode | undefined;
  }): SearchNode | undefined {
    const { cur, cone, state, replenishing, currentSkills, isUsefulAward, materializeTarget } = params;
    for (const recipe of cone.trainingRecipes) {
      if (!this.isRecipeWitnessDeficitCandidate({ recipe, cur, cone, state, currentSkills, isUsefulAward })) {
        continue;
      }
      const deficits = this.collectRecipeWitnessDeficits({ recipe, cur, cone, state, replenishing, currentSkills });
      const step = materializeFirstWitnessDeficit(deficits, materializeTarget);
      if (step) {
        return step;
      }
    }
    return undefined;
  }

  private tryMaterializeCalibreShotDeficit(params: {
    readonly cal: string;
    readonly entry: { readonly awards: readonly PracticeAward[]; readonly requireLongGun: boolean };
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly replenishingItems: ReadonlySet<string>;
    readonly isUsefulAward: (a: PracticeAward) => boolean;
    readonly materializeTarget: (targetKeys: readonly string[], neededUnits: number) => SearchNode | undefined;
  }): SearchNode | undefined {
    const { cal, entry, cur, cone, replenishingItems, isUsefulAward, materializeTarget } = params;
    if (!entry.awards.some(isUsefulAward)) {
      return undefined;
    }
    const allGuns = (this.index.firearmsByCalibre.get(cal) ?? []).filter(
      (g) => !entry.requireLongGun || this.index.longGuns.has(g),
    );
    const ammos = (this.index.ammoByCalibre.get(cal) ?? []).filter(
      (a) => cone.items.has(a) && !replenishingItems.has(a),
    );
    const hasGun = allGuns.some((g) => (cur.pool.stock.get(g) ?? 0) >= 1);
    const hasAmmo = ammos.some((a) => (cur.pool.stock.get(a) ?? 0) >= 1);
    const gunStep = hasGun
      ? undefined
      : materializeTarget(
          allGuns.filter((g) => cone.items.has(g)).map((g) => `item:${g}`),
          1,
        );
    const ammoStep = hasAmmo
      ? undefined
      : materializeTarget(
          ammos.map((a) => `item:${a}`),
          this.runsNeededForNextLevel(cur.prog, entry.awards, cone.roles),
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
    for (const [cal, byRole] of cone.shotCalibres) {
      for (const entry of byRole.values()) {
        const step = this.tryMaterializeCalibreShotDeficit({
          cal,
          entry,
          cur,
          cone,
          replenishingItems,
          isUsefulAward,
          materializeTarget,
        });
        if (step) {
          return step;
        }
      }
    }
    return undefined;
  }

  private pickWitnessDeficitStep(params: {
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly materializeTarget: (targetKeys: readonly string[], neededUnits: number) => SearchNode | undefined;
  }): SearchNode | undefined {
    const { cur, cone, state, replenishing, currentSkills, materializeTarget } = params;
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
      this.pickRecipeWitnessDeficitStep({
        cur,
        cone,
        state,
        replenishing,
        currentSkills,
        isUsefulAward,
        materializeTarget,
      }) ??
      this.pickShotWitnessDeficitStep({
        cur,
        cone,
        replenishingItems: replenishing.items,
        isUsefulAward,
        materializeTarget,
      })
    );
  }

  private pickBestWitnessTrainingStep(params: {
    readonly cur: SearchNode;
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly makeChild: (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => SearchNode;
  }): SearchNode | undefined {
    const { cur, cone, state, replenishing, currentSkills, makeChild } = params;
    let bestTrain: SearchNode | undefined;
    let bestTrainScore = -1;
    const considerTrain = (child: {
      readonly nextProg: ProgSnapshot;
      readonly nextPool: MutableFinitePool;
      readonly costDelta: number;
    }) => {
      const cand = makeChild(child);
      const levelDelta = cand.priorityKey[0] - cur.priorityKey[0];
      const progDelta = cand.priorityKey[1] - cur.priorityKey[1];
      if (levelDelta <= 0 && progDelta <= EPSILON) {
        return;
      }
      const score = levelDelta * 1_000_000 + (progDelta * 10_000) / (child.costDelta + 0.5);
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

  private runSoundWitness(params: {
    readonly cone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
    readonly startNode: SearchNode;
    readonly floorLevels: ReadonlyMap<string, number>;
    readonly reachedAllGoals: (prog: ProgSnapshot) => boolean;
    readonly isValidRaising: (prog: ProgSnapshot) => boolean;
  }): SearchNode | undefined {
    const {
      cone,
      state,
      replenishing,
      prunedBudgets,
      prunedGroups,
      startNode,
      floorLevels,
      reachedAllGoals,
      isValidRaising,
    } = params;
    const suppliers = this.buildConeSupplyGraph({ cone, prunedBudgets, prunedGroups });
    const projKeys = buildProjectedKeys(cone, this.index, this.world);
    const seenKeys = new Set<string>();
    let cur = startNode;
    let bestRaised: SearchNode | undefined;

    for (let stepIdx = 0; stepIdx < 256; stepIdx += 1) {
      if (isValidRaising(cur.prog) && (!bestRaised || compareNodePriority(cur, bestRaised) < 0)) {
        bestRaised = cur;
      }
      if (reachedAllGoals(cur.prog)) {
        return cur;
      }
      const key = `${progKeyFor(cur.prog, projKeys.roles, this.index.registry)}||${extractNumericPoolVector(cur.pool, projKeys).join(',')}|${discretePoolExtrasKey(cur.pool, projKeys)}`;
      if (seenKeys.has(key)) {
        break;
      }
      seenKeys.add(key);

      const currentSkills = this.mergedSkillsAt(cur.prog);
      const makeChild = (child: {
        readonly nextProg: ProgSnapshot;
        readonly nextPool: MutableFinitePool;
        readonly costDelta: number;
      }): SearchNode => {
        this.normalizeSearchPool({ pool: child.nextPool, cone, state, prunedBudgets, prunedGroups });
        const finalProg = this.applyDynamicRepeatableRecipesToProg({
          prog: child.nextProg,
          pool: child.nextPool,
          cone,
          state,
        });
        return {
          prog: finalProg,
          pool: child.nextPool,
          finiteCost: cur.finiteCost + child.costDelta,
          priorityKey: this.nodePriority(finalProg, cone, floorLevels, cur.finiteCost + child.costDelta),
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
    readonly replenishing: ReplenishingPool;
    readonly prunedBudgets: ReadonlyMap<string, readonly LootRollOption[]>;
    readonly prunedGroups: ReadonlyMap<string, readonly PrunedChoiceVariant[]>;
    readonly startNode: SearchNode;
    readonly floorLevels: ReadonlyMap<string, number>;
    readonly witness: SearchNode | undefined;
    readonly reachedAllGoals: (prog: ProgSnapshot) => boolean;
    readonly isValidRaising: (prog: ProgSnapshot) => boolean;
  }): { readonly winner: SearchNode | undefined; readonly exhausted: boolean; readonly reachedAll: boolean } {
    const {
      cone,
      state,
      replenishing,
      prunedBudgets,
      prunedGroups,
      startNode,
      floorLevels,
      witness,
      reachedAllGoals,
      isValidRaising,
    } = params;
    const projKeys = buildProjectedKeys(cone, this.index, this.world);
    const queue = createPriorityQueue<SearchNode>(compareNodePriority);
    const visited = new Set<string>();
    const byPoolFrontier = new Map<string, ProgSnapshot[]>();
    const byProgFrontier = new Map<string, number[][]>();
    const emit = (node: SearchNode) => this.admitSearchNode({ node, projKeys, visited, queue });

    emit(startNode);
    let bestRaisedNode: SearchNode | undefined = witness && isValidRaising(witness.prog) ? witness : undefined;
    let expanded = 0;
    this.powerBindingTruncated = cone.truncated;

    while (queue.size() > 0) {
      const current = queue.pop()!;
      if (!this.checkAndUpdateParetoFrontiers({ current, projKeys, byPoolFrontier, byProgFrontier })) {
        continue;
      }
      if (isValidRaising(current.prog) && (!bestRaisedNode || compareNodePriority(current, bestRaisedNode) < 0)) {
        bestRaisedNode = current;
      }
      if (reachedAllGoals(current.prog)) {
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
        floorLevels,
        emit,
      });
    }
    return { winner: bestRaisedNode, exhausted: this.powerBindingTruncated, reachedAll: false };
  }

  private buildPrunedConeSources(cone: RelevanceCone): {
    readonly prunedBudgets: Map<string, readonly LootRollOption[]>;
    readonly prunedGroups: Map<string, readonly PrunedChoiceVariant[]>;
  } {
    const prunedBudgets = new Map<string, readonly LootRollOption[]>();
    for (const bId of cone.lootBudgets) {
      const budget = this.world.lootRollBudgets.get(bId);
      if (budget) {
        prunedBudgets.set(bId, pruneLootOptionsForCone(budget, cone));
      }
    }
    const prunedGroups = new Map<string, readonly PrunedChoiceVariant[]>();
    for (const gId of cone.choiceGroups) {
      const group = this.world.placementChoiceGroups.get(gId);
      if (group) {
        prunedGroups.set(gId, pruneVariantsForCone(group, cone, this.world));
      }
    }
    return { prunedBudgets, prunedGroups };
  }

  private applyWinnerLevels(winner: SearchNode, cone: RelevanceCone, state: SkillClosureView): boolean {
    let raised = false;
    const entry = { cone, winner };
    for (const role of cone.roles) {
      const next = winner.prog.levels.get(role) ?? SKILL_LEVEL_MIN;
      const cur = state.skills.get(role) ?? SKILL_LEVEL_MIN;
      if (next > cur) {
        state.skills.set(role, next);
        this.winnerByRole.set(role, entry);
        raised = true;
      } else if (next >= cur && next > (this.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN)) {
        this.winnerByRole.set(role, entry);
      }
    }
    return raised;
  }

  private recordExhaustedConeRoles(cone: RelevanceCone, state: SkillClosureView): void {
    for (const role of cone.roles) {
      if ((state.skills.get(role) ?? SKILL_LEVEL_MIN) < (cone.goalLevels.get(role) ?? SKILL_LEVEL_MIN)) {
        this.unprovenRoles.add(role);
      }
    }
  }

  private searchComponent(cone: RelevanceCone, state: SkillClosureView, replenishing: ReplenishingPool): boolean {
    const prevLevels = new Map<string, number>();
    for (const role of cone.roles) {
      prevLevels.set(role, state.skills.get(role) ?? SKILL_LEVEL_MIN);
    }
    if (cone.roles.every((role) => (prevLevels.get(role) ?? 0) >= (cone.goalLevels.get(role) ?? 0))) {
      return false;
    }

    const { prunedBudgets, prunedGroups } = this.buildPrunedConeSources(cone);
    const startPool = projectPoolForCone({ basePool: this.basePool, cone, index: this.index, state, replenishing });
    this.normalizeSearchPool({ pool: startPool, cone, state, prunedBudgets, prunedGroups });

    const floorProg = this.snapshotProgAtFloor(cone.roles);
    const floorLevels = new Map(floorProg.levels);
    const initialProg = this.applyDynamicRepeatableRecipesToProg({ prog: floorProg, pool: startPool, cone, state });

    this.pruneImpossibleRolesInCone({
      cone,
      startPool,
      state,
      replenishing,
      prunedBudgets,
      prunedGroups,
      initialProg,
      prevLevels,
    });

    const reachedAllGoals = (prog: ProgSnapshot): boolean =>
      cone.roles.every((role) => (prog.levels.get(role) ?? 0) >= (cone.goalLevels.get(role) ?? 0));
    const isValidRaising = (prog: ProgSnapshot): boolean =>
      cone.roles.every((role) => (prog.levels.get(role) ?? 0) >= (prevLevels.get(role) ?? 0)) &&
      cone.roles.some((role) => (prog.levels.get(role) ?? 0) > (prevLevels.get(role) ?? 0));

    if (cone.roles.every((role) => (prevLevels.get(role) ?? 0) >= (cone.goalLevels.get(role) ?? 0))) {
      return false;
    }

    const startNode: SearchNode = {
      prog: initialProg,
      pool: startPool,
      finiteCost: 0,
      priorityKey: this.nodePriority(initialProg, cone, floorLevels, 0),
    };
    if (reachedAllGoals(initialProg)) {
      return this.applyWinnerLevels(startNode, cone, state);
    }

    const witness = this.runSoundWitness({
      cone,
      state,
      replenishing,
      prunedBudgets,
      prunedGroups,
      startNode,
      floorLevels,
      reachedAllGoals,
      isValidRaising,
    });
    if (witness && reachedAllGoals(witness.prog)) {
      return this.applyWinnerLevels(witness, cone, state);
    }

    const outcome = this.runExactComponentSearch({
      cone,
      state,
      replenishing,
      prunedBudgets,
      prunedGroups,
      startNode,
      floorLevels,
      witness,
      reachedAllGoals,
      isValidRaising,
    });
    const raised = outcome.winner ? this.applyWinnerLevels(outcome.winner, cone, state) : false;
    // Record exhaustion independently of partial progress so an incomplete search never loses its unproven status.
    if (outcome.exhausted) {
      this.recordExhaustedConeRoles(cone, state);
    }
    return raised;
  }

  private overlayConeStockIntoPool(target: MutableFinitePool, cone: RelevanceCone, src: MutableFinitePool): void {
    const syncKey = (k: string) => {
      const v = src.stock.get(k);
      if (v !== undefined && v > 0) {
        target.stock.set(k, v);
      } else {
        target.stock.delete(k);
      }
    };
    for (const id of cone.items) {
      syncKey(id);
    }
    for (const fId of cone.furniture) {
      syncKey(`${FURN_REM_PREFIX}${fId}`);
      syncKey(`${FURN_FIXED_PREFIX}${fId}`);
      syncKey(`${FURN_ESS_PREFIX}${fId}`);
      syncKey(`${PROD_FURN_PREFIX}${fId}`);
      const bp = this.index.partBlueprintByFurniture.get(fId);
      for (const slot of bp?.slots ?? []) {
        syncKey(`${SLOT_PREFIX}${fId}:${slot.id}`);
      }
      if ((bp?.failure?.among.length ?? 0) >= 2) {
        syncKey(`${HOUSING_FAIL_PREFIX}${fId}`);
        syncKey(`${HOUSING_INTACT_PREFIX}${fId}`);
      }
    }
    for (const bId of cone.blocks) {
      syncKey(`${BLOCK_PREFIX}${bId}`);
    }
    for (const bId of cone.boardings) {
      syncKey(`${BOARDING_PREFIX}${bId}`);
    }
    for (const vKey of cone.vehicleKeys) {
      syncKey(vKey);
    }
    for (const bId of cone.lootBudgets) {
      syncKey(`${LOOT_PREFIX}${bId}`);
    }
    for (const gId of cone.choiceGroups) {
      syncKey(`${CHOICE_PREFIX}${gId}`);
    }
    for (const aId of cone.actorDamageIds) {
      syncKey(`${ACTOR_DMG_PREFIX}${aId}`);
    }
  }

  private overlayFixedKeyedDoorCapsIntoPool(
    target: MutableFinitePool,
    cone: RelevanceCone,
    src: MutableFinitePool,
  ): void {
    for (const k of new Set([...target.fixedKeyedDoorCaps.keys(), ...src.fixedKeyedDoorCaps.keys()])) {
      if (!isDoorKeyRelevantToCone(k, cone)) {
        continue;
      }
      const v = src.fixedKeyedDoorCaps.get(k);
      if (v !== undefined && v > 0) {
        target.fixedKeyedDoorCaps.set(k, v);
      } else {
        target.fixedKeyedDoorCaps.delete(k);
      }
    }
  }

  private overlayConeExtrasIntoPool(target: MutableFinitePool, cone: RelevanceCone, src: MutableFinitePool): void {
    syncPositiveMapKeys(target.pourableLiquids, src.pourableLiquids, cone.liquids);
    for (const liq of cone.liquids) {
      if (src.infinitePourableLiquids.has(liq)) {
        target.infinitePourableLiquids.add(liq);
      } else {
        target.infinitePourableLiquids.delete(liq);
      }
    }
    const touchedTankLiquids = overlayVehicleTankOverflowIntoPool(target, cone, src);
    overlaySealedFilledVesselsIntoPool(target, cone, src);
    syncPositiveMapKeys(target.freedSealedEmpty, src.freedSealedEmpty, cone.items);
    syncPositiveMapKeys(target.extraEmptyVessels, src.extraEmptyVessels, cone.items);
    syncPositiveMapKeys(target.extraServiceableEmptyVessels, src.extraServiceableEmptyVessels, cone.items);
    for (const [liq, v] of src.drainedReplenishingLiquid) {
      if (v > EPSILON) {
        target.drainedReplenishingLiquid.set(liq, v);
      }
    }
    for (const id of cone.items) {
      const v = src.usedIgniterCycles.get(id);
      if (v && v.used > 0) {
        target.usedIgniterCycles.set(id, { ...v });
      } else {
        target.usedIgniterCycles.delete(id);
      }
    }
    addAllToSet(target.repairedBrokenFilled, src.repairedBrokenFilled);
    addAllToSet(target.recoveredEmbeddedLiquids, src.recoveredEmbeddedLiquids);
    syncPositiveMapKeys(target.lockedDoorFurniture, src.lockedDoorFurniture, cone.lockedDoorFurniture);
    syncPositiveMapKeys(target.lockedKeyedDoors, src.lockedKeyedDoors, cone.lockedKeyedDoors);
    syncPositiveMapKeys(target.unlockedKeyedDoors, src.unlockedKeyedDoors, cone.unlockedKeyedDoors);
    this.overlayFixedKeyedDoorCapsIntoPool(target, cone, src);
    for (const liq of new Set([...cone.liquids, ...touchedTankLiquids])) {
      syncPoolLiquidKey(target, liq);
    }
    syncPoolBinMap(target.consumableCells, src.consumableCells, cone.consumables);
    syncPoolBinMap(target.damagedItems, src.damagedItems, cone.damagedItems);
    syncPositiveMapKeys(target.pristineItems, src.pristineItems, cone.damagedItems, 0);
    syncPoolBinMap(target.damagedFurniture, src.damagedFurniture, cone.damagedFurniture);
    syncPoolBinMap(target.damagedBlocks, src.damagedBlocks, cone.damagedBlocks);
    syncDefinedMapKeys(target.powerGenFuel, src.powerGenFuel, cone.powerGenIds);
    syncDefinedMapKeys(target.powerBatWh, src.powerBatWh, cone.powerBatIds);
    addAllToSet(target.repairedPowerNodes, src.repairedPowerNodes);
    addAllToSet(target.repairedGenFurniture, src.repairedGenFurniture);
    syncPositiveMapKeys(target.genOverflowUsed, src.genOverflowUsed, cone.furniture);
    for (const [ck, cnt] of src.committedChoiceCounts) {
      target.committedChoiceCounts.set(ck, cnt);
    }
    mergeMaxPositiveNumberMap(target.removedBlockers, src.removedBlockers);
    mergeMaxPositiveNumberMap(target.unlockedConditionals, src.unlockedConditionals);
    addAllToSet(target.learnedRecipes, src.learnedRecipes);
    overlayEmbeddedDonorsIntoPool(target, cone, src);
    overlayBrokenFilledVesselsIntoPool(target, cone, src);
  }

  private poolToResidualSnapshot(pool: MutableFinitePool): ResidualWorldPoolSnapshot {
    const items = new Map<string, number>();
    const removableFurniture = new Map<string, number>();
    const fixedFurniture = new Map<string, number>();
    const essentialFurniture = new Map<string, number>();
    const producedFurniture = new Map<string, number>();
    const housingSlots = new Map<string, number>();
    const housingFailBudgets = new Map<string, number>();
    const housingIntactBudgets = new Map<string, number>();
    const blocks = new Map<string, number>();
    const boardings = new Map<string, number>();
    const vehicleFittings = new Map<string, number>();
    const actorDamage = new Map<string, number>();
    const rolls = new Map<string, number>();
    const pendingGroupCounts = new Map<string, number>();

    const prefixedTargets: readonly (readonly [string, Map<string, number>])[] = [
      [FURN_REM_PREFIX, removableFurniture],
      [FURN_FIXED_PREFIX, fixedFurniture],
      [FURN_ESS_PREFIX, essentialFurniture],
      [PROD_FURN_PREFIX, producedFurniture],
      [SLOT_PREFIX, housingSlots],
      [HOUSING_FAIL_PREFIX, housingFailBudgets],
      [HOUSING_INTACT_PREFIX, housingIntactBudgets],
      [BLOCK_PREFIX, blocks],
      [BOARDING_PREFIX, boardings],
      [VEHICLE_PREFIX, vehicleFittings],
      [ACTOR_DMG_PREFIX, actorDamage],
      [LOOT_PREFIX, rolls],
      [CHOICE_PREFIX, pendingGroupCounts],
    ];

    for (const [k, v] of pool.stock) {
      if (v <= 0) {
        continue;
      }
      if (!k.startsWith('~')) {
        items.set(k, v);
        continue;
      }
      const match = prefixedTargets.find(([prefix]) => k.startsWith(prefix));
      if (match) {
        match[1].set(k.slice(match[0].length), v);
      }
    }

    return {
      items,
      pristineItems: new Map(pool.pristineItems),
      liquids: new Map(pool.liquids),
      pourableLiquids: new Map(pool.pourableLiquids),
      infinitePourableLiquids: new Set(pool.infinitePourableLiquids),
      vehicleTankLiquids: new Map(pool.vehicleTankLiquids),
      vehicleTankOverflow: pool.vehicleTankOverflow.map((e) => ({ ...e })),
      openedVehicleTanks: new Map([...pool.openedVehicleTanks].map(([k, v]) => [k, cloneOpenedVehicleTankState(v)])),
      sealedFilledVessels: pool.sealedFilledVessels.map((b) => ({ ...b })),
      freedSealedEmpty: new Map(pool.freedSealedEmpty),
      extraEmptyVessels: new Map(pool.extraEmptyVessels),
      extraServiceableEmptyVessels: new Map(pool.extraServiceableEmptyVessels),
      drainedReplenishingLiquid: new Map(pool.drainedReplenishingLiquid),
      usedIgniterCycles: new Map(
        [...pool.usedIgniterCycles.entries()].filter(([, v]) => v.used > 0).map(([k, v]) => [k, v.used]),
      ),
      repairedBrokenFilled: new Set(pool.repairedBrokenFilled),
      recoveredEmbeddedLiquids: new Set(pool.recoveredEmbeddedLiquids),
      lockedDoorFurniture: new Map(pool.lockedDoorFurniture),
      lockedKeyedDoors: new Map(pool.lockedKeyedDoors),
      unlockedKeyedDoors: new Map(pool.unlockedKeyedDoors),
      fixedKeyedDoorCaps: new Map(pool.fixedKeyedDoorCaps),
      removableFurniture,
      fixedFurniture,
      essentialFurniture,
      producedFurniture,
      housingSlots,
      housingFailBudgets,
      housingIntactBudgets,
      blocks,
      boardings,
      vehicleFittings,
      actorDamage,
      consumableCells: new Map([...pool.consumableCells].map(([k, list]) => [k, list.map((b) => ({ ...b }))])),
      powerGenFuel: new Map(pool.powerGenFuel),
      powerBatWh: new Map(pool.powerBatWh),
      repairedPowerNodes: new Set(pool.repairedPowerNodes),
      repairedGenFurniture: new Set(pool.repairedGenFurniture),
      genOverflowUsed: new Map(pool.genOverflowUsed),
      rolls,
      pendingGroupCounts,
      committedChoiceCounts: new Map(pool.committedChoiceCounts),
      removedBlockers: new Map(pool.removedBlockers),
      unlockedConditionals: new Map(pool.unlockedConditionals),
      embeddedDonors: pool.embeddedDonors.map((d) => ({
        ...d,
        ...(d.vesselFill ? { vesselFill: { ...d.vesselFill } } : {}),
      })),
      brokenFilledVessels: pool.brokenFilledVessels.map((b) => ({ ...b })),
      damagedItems: new Map([...pool.damagedItems].map(([k, list]) => [k, list.map((s) => ({ ...s }))])),
      damagedFurniture: new Map([...pool.damagedFurniture].map(([k, list]) => [k, list.map((s) => ({ ...s }))])),
      damagedBlocks: new Map([...pool.damagedBlocks].map(([k, list]) => [k, list.map((s) => ({ ...s }))])),
      learnedRecipes: new Set(pool.learnedRecipes),
    };
  }

  private buildResidualSnapshotFromOverlays(
    overlays: readonly { readonly cone: RelevanceCone; readonly pool: MutableFinitePool }[],
  ): ResidualWorldPoolSnapshot {
    const merged = cloneFinitePool(this.basePool);
    for (const { cone, pool } of overlays) {
      this.overlayConeStockIntoPool(merged, cone, pool);
      this.overlayConeExtrasIntoPool(merged, cone, pool);
    }
    return this.poolToResidualSnapshot(merged);
  }

  private collectDisjointCachedWinners(
    relevantFiniteRoles: ReadonlySet<string>,
  ): { readonly cone: RelevanceCone; readonly winner: SearchNode }[] | undefined {
    const uniqueEntries: { readonly cone: RelevanceCone; readonly winner: SearchNode }[] = [];
    for (const role of relevantFiniteRoles) {
      const entry = this.winnerByRole.get(role);
      if (entry && !uniqueEntries.includes(entry)) {
        uniqueEntries.push(entry);
      }
    }
    if (uniqueEntries.length === 0) {
      return undefined;
    }
    for (let i = 0; i < uniqueEntries.length; i += 1) {
      for (let j = i + 1; j < uniqueEntries.length; j += 1) {
        if (conesShareResource(uniqueEntries[i]!.cone, uniqueEntries[j]!.cone, this.repeatableFloor, this.index)) {
          return undefined;
        }
      }
    }
    return uniqueEntries;
  }

  private mergeWinnerSkillsAndLearned(
    entries: readonly { readonly cone: RelevanceCone; readonly winner: SearchNode }[],
  ): { readonly achievedSkills: Map<string, number>; readonly learnedRecipes: Set<string> } {
    const achievedSkills = new Map(this.repeatableFloor);
    const learnedRecipes = new Set<string>();
    for (const { cone, winner } of entries) {
      for (const role of cone.roles) {
        achievedSkills.set(role, Math.max(achievedSkills.get(role) ?? 0, winner.prog.levels.get(role) ?? 0));
      }
      addAllToSet(learnedRecipes, winner.pool.learnedRecipes);
    }
    return { achievedSkills, learnedRecipes };
  }

  private tryCachedWinnersForRecipe(params: {
    readonly recipe: RecipeDef;
    readonly state: SkillClosureView;
    readonly relevantFiniteRoles: ReadonlySet<string>;
    readonly checkExecutionWitness: (exec: {
      readonly skills: ReadonlyMap<string, number>;
      readonly poolSnapshot: ResidualWorldPoolSnapshot;
      readonly learnedRecipes: ReadonlySet<string>;
    }) => { readonly feasible: boolean; readonly unproven: boolean };
  }): boolean {
    const { recipe, state, relevantFiniteRoles, checkExecutionWitness } = params;
    const uniqueEntries = this.collectDisjointCachedWinners(relevantFiniteRoles);
    if (!uniqueEntries) {
      return false;
    }
    const { achievedSkills, learnedRecipes } = this.mergeWinnerSkillsAndLearned(uniqueEntries);
    if (!recipeSkillsMetAt(this.index.registry, recipe, achievedSkills)) {
      return false;
    }
    const knownBySkillOrBook =
      recipeKnownAt(recipe, state.unconditionalNonSkillKnowledge, learnedRecipes, achievedSkills) ||
      (state.allowBooks && (this.index.booksByRecipe.get(recipe.id) ?? []).some((b) => state.items.has(b)));
    if (!knownBySkillOrBook) {
      return false;
    }
    const poolSnapshot = this.buildResidualSnapshotFromOverlays(
      uniqueEntries.map(({ cone, winner }) => ({ cone, pool: winner.pool })),
    );
    return checkExecutionWitness({ skills: achievedSkills, poolSnapshot, learnedRecipes }).feasible;
  }

  private buildCoupledRecipeCone(params: {
    readonly recipe: RecipeDef;
    readonly state: SkillClosureView;
    readonly executableRecipes: readonly RecipeDef[];
    readonly replenishing: ReplenishingPool;
    readonly relevantFiniteRoles: ReadonlySet<string>;
    readonly requiredWorkstationFurnitureId?: string | undefined;
    readonly requiredToolItem?: string | undefined;
    readonly requiredCoexistingItem?: string | undefined;
  }): RelevanceCone | undefined {
    const {
      recipe,
      state,
      executableRecipes,
      replenishing,
      relevantFiniteRoles,
      requiredWorkstationFurnitureId,
      requiredToolItem,
      requiredCoexistingItem,
    } = params;
    const allCones = this.buildRoleCones(state, executableRecipes, replenishing);
    const selected = allCones.filter((c) => c.roles.some((r) => relevantFiniteRoles.has(r)));
    if (selected.length === 0) {
      return undefined;
    }
    const jointCone = emptyCone([]);
    for (const c of selected) {
      mergeCones(jointCone, c);
    }
    jointCone.goalLevels.clear();
    for (const role of relevantFiniteRoles) {
      const target = state.skills.get(role) ?? SKILL_LEVEL_MIN;
      jointCone.goalLevels.set(role, Math.max(jointCone.goalLevels.get(role) ?? 0, target));
    }
    const rev = buildReverseSourceMaps(this.index, this.world, state, executableRecipes);
    const ctx: ConeBuildCtx = { index: this.index, world: this.world, state, executableRecipes, replenishing, ...rev };
    populateBackwardCone(ctx, jointCone, {
      recipe,
      requiredWorkstationFurnitureId,
      requiredToolItem,
      requiredCoexistingItem,
    });
    return jointCone;
  }

  private canCheckCoupledNodeExecution(params: {
    readonly recipe: RecipeDef;
    readonly state: SkillClosureView;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly learnedRecipes: ReadonlySet<string>;
    readonly hasReachableBook: boolean;
  }): boolean {
    const { recipe, state, currentSkills, learnedRecipes, hasReachableBook } = params;
    let aboveFloor = false;
    for (const [role, lvl] of currentSkills) {
      if (lvl > (this.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN)) {
        aboveFloor = true;
        break;
      }
    }
    if (!(aboveFloor && recipeSkillsMetAt(this.index.registry, recipe, currentSkills))) {
      return false;
    }
    return (
      recipeKnownAt(recipe, state.unconditionalNonSkillKnowledge, learnedRecipes, currentSkills) || hasReachableBook
    );
  }

  private evaluateCoupledSearchNode(params: {
    readonly recipe: RecipeDef;
    readonly jointCone: RelevanceCone;
    readonly state: SkillClosureView;
    readonly current: SearchNode;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly curSkillSig: string;
    readonly prevCheckedSig: string;
    readonly hasReachableBook: boolean;
    readonly projKeys: ProjectedKeys;
    readonly checkedExecKeys: Set<string>;
    readonly checkExecutionWitness: (exec: {
      readonly skills: ReadonlyMap<string, number>;
      readonly poolSnapshot: ResidualWorldPoolSnapshot;
      readonly learnedRecipes: ReadonlySet<string>;
    }) => { readonly feasible: boolean; readonly unproven: boolean };
  }): { readonly feasible: boolean; readonly unproven: boolean; readonly nextCheckedSig: string } {
    const {
      recipe,
      jointCone,
      state,
      current,
      currentSkills,
      curSkillSig,
      prevCheckedSig,
      hasReachableBook,
      projKeys,
      checkedExecKeys,
      checkExecutionWitness,
    } = params;
    if (
      curSkillSig === prevCheckedSig ||
      !this.canCheckCoupledNodeExecution({
        recipe,
        state,
        currentSkills,
        learnedRecipes: current.pool.learnedRecipes,
        hasReachableBook,
      })
    ) {
      return { feasible: false, unproven: false, nextCheckedSig: prevCheckedSig };
    }
    const execKey = `${curSkillSig}|${extractNumericPoolVector(current.pool, projKeys).join(',')}|${discretePoolExtrasKey(current.pool, projKeys)}`;
    if (checkedExecKeys.has(execKey)) {
      return { feasible: false, unproven: false, nextCheckedSig: curSkillSig };
    }
    checkedExecKeys.add(execKey);
    const poolSnapshot = this.buildResidualSnapshotFromOverlays([{ cone: jointCone, pool: current.pool }]);
    const res = checkExecutionWitness({
      skills: currentSkills,
      poolSnapshot,
      learnedRecipes: current.pool.learnedRecipes,
    });
    return { feasible: res.feasible, unproven: res.unproven, nextCheckedSig: curSkillSig };
  }

  private searchCoupledRecipeWitness(params: {
    readonly recipe: RecipeDef;
    readonly jointCone: RelevanceCone;
    readonly relevantFiniteRoles: ReadonlySet<string>;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly checkExecutionWitness: (exec: {
      readonly skills: ReadonlyMap<string, number>;
      readonly poolSnapshot: ResidualWorldPoolSnapshot;
      readonly learnedRecipes: ReadonlySet<string>;
    }) => { readonly feasible: boolean; readonly unproven: boolean };
  }): { readonly feasible: boolean; readonly unproven: boolean } {
    const { recipe, jointCone, relevantFiniteRoles, state, replenishing, checkExecutionWitness } = params;
    const { prunedBudgets, prunedGroups } = this.buildPrunedConeSources(jointCone);
    const startPool = projectPoolForCone({
      basePool: this.basePool,
      cone: jointCone,
      index: this.index,
      state,
      replenishing,
    });
    this.normalizeSearchPool({ pool: startPool, cone: jointCone, state, prunedBudgets, prunedGroups });

    const floorProg = this.snapshotProgAtFloor(jointCone.roles);
    const floorLevels = new Map(floorProg.levels);
    const initialProg = this.applyDynamicRepeatableRecipesToProg({
      prog: floorProg,
      pool: startPool,
      cone: jointCone,
      state,
    });
    const startNode: SearchNode = {
      prog: initialProg,
      pool: startPool,
      finiteCost: 0,
      priorityKey: this.nodePriority(initialProg, jointCone, floorLevels, 0),
    };

    const relevantRoles = [...relevantFiniteRoles].sort(compareCodeUnits);
    const projKeys = buildProjectedKeys(jointCone, this.index, this.world);
    const queue = createPriorityQueue<SearchNode>(compareNodePriority);
    const visited = new Set<string>();
    const checkedExecKeys = new Set<string>();
    const byPoolFrontier = new Map<string, ProgSnapshot[]>();
    const byProgFrontier = new Map<string, number[][]>();
    const lastCheckedSig = new WeakMap<SearchNode, string>();
    let activeParentCheckedSig = '';
    const emit = (node: SearchNode) => {
      lastCheckedSig.set(node, activeParentCheckedSig);
      this.admitSearchNode({ node, projKeys, visited, queue });
    };
    const hasReachableBook =
      state.allowBooks && (this.index.booksByRecipe.get(recipe.id) ?? []).some((b) => state.items.has(b));

    emit(startNode);
    let expanded = 0;
    let anyChildUnproven = false;
    this.powerBindingTruncated = jointCone.truncated;

    while (queue.size() > 0) {
      const current = queue.pop()!;
      if (!this.checkAndUpdateParetoFrontiers({ current, projKeys, byPoolFrontier, byProgFrontier })) {
        continue;
      }
      const currentSkills = this.mergedSkillsAt(current.prog);
      const curSkillSig = relevantRoles.map((r) => `${r}=${currentSkills.get(r) ?? SKILL_LEVEL_MIN}`).join(',');
      const evalRes = this.evaluateCoupledSearchNode({
        recipe,
        jointCone,
        state,
        current,
        currentSkills,
        curSkillSig,
        prevCheckedSig: lastCheckedSig.get(current) ?? '',
        hasReachableBook,
        projKeys,
        checkedExecKeys,
        checkExecutionWitness,
      });
      if (evalRes.feasible) {
        return { feasible: true, unproven: false };
      }
      anyChildUnproven = anyChildUnproven || evalRes.unproven;
      if (
        relevantRoles.every(
          (r) => (currentSkills.get(r) ?? SKILL_LEVEL_MIN) >= (jointCone.goalLevels.get(r) ?? SKILL_LEVEL_MIN),
        )
      ) {
        continue;
      }
      if (expanded >= MAX_SKILL_SEARCH_STATES) {
        return { feasible: false, unproven: true };
      }
      expanded += 1;
      activeParentCheckedSig = evalRes.nextCheckedSig;
      this.expandSearchState({
        node: current,
        cone: jointCone,
        state,
        replenishing,
        prunedBudgets,
        prunedGroups,
        floorLevels,
        emit,
      });
    }
    return { feasible: false, unproven: anyChildUnproven || this.powerBindingTruncated };
  }

  /**
   * Verifies that `recipe` has a joint skill-training + execution witness sharing a single residual world pool:
   * first attempts the cached disjoint component training winners on `basePool` in O(1), falling back to a
   * bounded joint-cone search over training + recipe resources whenever the default training trajectory conflicts.
   */
  verifyRecipeWithTraining(params: {
    readonly recipe: RecipeDef;
    readonly state: SkillClosureView;
    readonly executableRecipes: readonly RecipeDef[];
    readonly replenishing: ReplenishingPool;
    readonly relevantFiniteRoles: ReadonlySet<string>;
    readonly requiredWorkstationFurnitureId?: string | undefined;
    readonly requiredToolItem?: string | undefined;
    readonly requiredCoexistingItem?: string | undefined;
    readonly checkExecutionWitness: (exec: {
      readonly skills: ReadonlyMap<string, number>;
      readonly poolSnapshot: ResidualWorldPoolSnapshot;
      readonly learnedRecipes: ReadonlySet<string>;
    }) => { readonly feasible: boolean; readonly unproven: boolean };
  }): { readonly feasible: boolean; readonly unproven: boolean } {
    const {
      recipe,
      state,
      executableRecipes,
      replenishing,
      relevantFiniteRoles,
      requiredWorkstationFurnitureId,
      requiredToolItem,
      requiredCoexistingItem,
      checkExecutionWitness,
    } = params;
    if (this.tryCachedWinnersForRecipe({ recipe, state, relevantFiniteRoles, checkExecutionWitness })) {
      return { feasible: true, unproven: false };
    }
    const jointCone = this.buildCoupledRecipeCone({
      recipe,
      state,
      executableRecipes,
      replenishing,
      relevantFiniteRoles,
      requiredWorkstationFurnitureId,
      requiredToolItem,
      requiredCoexistingItem,
    });
    if (!jointCone) {
      return { feasible: false, unproven: false };
    }
    return this.searchCoupledRecipeWitness({
      recipe,
      jointCone,
      relevantFiniteRoles,
      state,
      replenishing,
      checkExecutionWitness,
    });
  }

  private skillsRecordMetAt(
    requiredSkills: Readonly<Record<string, number>>,
    currentSkills: ReadonlyMap<string, number>,
  ): boolean {
    for (const [role, reqLvl] of Object.entries(requiredSkills)) {
      if (claimed(this.index.registry.skills, role) && (currentSkills.get(role) ?? SKILL_LEVEL_MIN) < reqLvl) {
        return false;
      }
    }
    return true;
  }

  private tryCachedWinnersForService(params: {
    readonly requiredSkills: Readonly<Record<string, number>>;
    readonly relevantFiniteRoles: ReadonlySet<string>;
    readonly checkExecutionWitness: (exec: {
      readonly skills: ReadonlyMap<string, number>;
      readonly poolSnapshot: ResidualWorldPoolSnapshot;
    }) => { readonly feasible: boolean; readonly unproven: boolean };
  }): boolean {
    const { requiredSkills, relevantFiniteRoles, checkExecutionWitness } = params;
    const uniqueEntries = this.collectDisjointCachedWinners(relevantFiniteRoles);
    if (!uniqueEntries) {
      return false;
    }
    const { achievedSkills } = this.mergeWinnerSkillsAndLearned(uniqueEntries);
    if (!this.skillsRecordMetAt(requiredSkills, achievedSkills)) {
      return false;
    }
    const poolSnapshot = this.buildResidualSnapshotFromOverlays(
      uniqueEntries.map(({ cone, winner }) => ({ cone, pool: winner.pool })),
    );
    return checkExecutionWitness({ skills: achievedSkills, poolSnapshot }).feasible;
  }

  private buildCoupledServiceCone(params: {
    readonly requiredSkills: Readonly<Record<string, number>>;
    readonly state: SkillClosureView;
    readonly executableRecipes: readonly RecipeDef[];
    readonly replenishing: ReplenishingPool;
    readonly relevantFiniteRoles: ReadonlySet<string>;
    readonly target: SkillServiceTarget;
  }): RelevanceCone | undefined {
    const { requiredSkills, state, executableRecipes, replenishing, relevantFiniteRoles, target } = params;
    const allCones = this.buildRoleCones(state, executableRecipes, replenishing);
    const selected = allCones.filter((c) => c.roles.some((r) => relevantFiniteRoles.has(r)));
    if (selected.length === 0) {
      return undefined;
    }
    const jointCone = emptyCone([]);
    for (const c of selected) {
      mergeCones(jointCone, c);
    }
    jointCone.goalLevels.clear();
    for (const role of relevantFiniteRoles) {
      const cap = state.skills.get(role) ?? SKILL_LEVEL_MIN;
      const req = requiredSkills[role];
      const goal = req === undefined ? cap : Math.min(cap, req);
      jointCone.goalLevels.set(role, Math.max(jointCone.goalLevels.get(role) ?? 0, goal));
    }
    const rev = buildReverseSourceMaps(this.index, this.world, state, executableRecipes);
    const ctx: ConeBuildCtx = { index: this.index, world: this.world, state, executableRecipes, replenishing, ...rev };
    populateBackwardCone(ctx, jointCone, undefined, target);
    return jointCone;
  }

  private evaluateCoupledServiceNode(params: {
    readonly requiredSkills: Readonly<Record<string, number>>;
    readonly jointCone: RelevanceCone;
    readonly current: SearchNode;
    readonly currentSkills: ReadonlyMap<string, number>;
    readonly curSkillSig: string;
    readonly prevCheckedSig: string;
    readonly projKeys: ProjectedKeys;
    readonly checkedExecKeys: Set<string>;
    readonly checkExecutionWitness: (exec: {
      readonly skills: ReadonlyMap<string, number>;
      readonly poolSnapshot: ResidualWorldPoolSnapshot;
    }) => { readonly feasible: boolean; readonly unproven: boolean };
  }): { readonly feasible: boolean; readonly unproven: boolean; readonly nextCheckedSig: string } {
    const {
      requiredSkills,
      jointCone,
      current,
      currentSkills,
      curSkillSig,
      prevCheckedSig,
      projKeys,
      checkedExecKeys,
      checkExecutionWitness,
    } = params;
    let aboveFloor = false;
    for (const [role, lvl] of currentSkills) {
      if (lvl > (this.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN)) {
        aboveFloor = true;
        break;
      }
    }
    if (curSkillSig === prevCheckedSig || !aboveFloor || !this.skillsRecordMetAt(requiredSkills, currentSkills)) {
      return { feasible: false, unproven: false, nextCheckedSig: prevCheckedSig };
    }
    const execKey = `${curSkillSig}|${extractNumericPoolVector(current.pool, projKeys).join(',')}|${discretePoolExtrasKey(current.pool, projKeys)}`;
    if (checkedExecKeys.has(execKey)) {
      return { feasible: false, unproven: false, nextCheckedSig: curSkillSig };
    }
    checkedExecKeys.add(execKey);
    const poolSnapshot = this.buildResidualSnapshotFromOverlays([{ cone: jointCone, pool: current.pool }]);
    const res = checkExecutionWitness({ skills: currentSkills, poolSnapshot });
    return { feasible: res.feasible, unproven: res.unproven, nextCheckedSig: curSkillSig };
  }

  private searchCoupledServiceWitness(params: {
    readonly requiredSkills: Readonly<Record<string, number>>;
    readonly jointCone: RelevanceCone;
    readonly relevantFiniteRoles: ReadonlySet<string>;
    readonly state: SkillClosureView;
    readonly replenishing: ReplenishingPool;
    readonly checkExecutionWitness: (exec: {
      readonly skills: ReadonlyMap<string, number>;
      readonly poolSnapshot: ResidualWorldPoolSnapshot;
    }) => { readonly feasible: boolean; readonly unproven: boolean };
  }): { readonly feasible: boolean; readonly unproven: boolean } {
    const { requiredSkills, jointCone, relevantFiniteRoles, state, replenishing, checkExecutionWitness } = params;
    const { prunedBudgets, prunedGroups } = this.buildPrunedConeSources(jointCone);
    const startPool = projectPoolForCone({
      basePool: this.basePool,
      cone: jointCone,
      index: this.index,
      state,
      replenishing,
    });
    this.normalizeSearchPool({ pool: startPool, cone: jointCone, state, prunedBudgets, prunedGroups });

    const floorProg = this.snapshotProgAtFloor(jointCone.roles);
    const floorLevels = new Map(floorProg.levels);
    const initialProg = this.applyDynamicRepeatableRecipesToProg({
      prog: floorProg,
      pool: startPool,
      cone: jointCone,
      state,
    });
    const startNode: SearchNode = {
      prog: initialProg,
      pool: startPool,
      finiteCost: 0,
      priorityKey: this.nodePriority(initialProg, jointCone, floorLevels, 0),
    };

    const relevantRoles = [...relevantFiniteRoles].sort(compareCodeUnits);
    const projKeys = buildProjectedKeys(jointCone, this.index, this.world);
    const queue = createPriorityQueue<SearchNode>(compareNodePriority);
    const visited = new Set<string>();
    const checkedExecKeys = new Set<string>();
    const byPoolFrontier = new Map<string, ProgSnapshot[]>();
    const byProgFrontier = new Map<string, number[][]>();
    const lastCheckedSig = new WeakMap<SearchNode, string>();
    let activeParentCheckedSig = '';
    const emit = (node: SearchNode) => {
      lastCheckedSig.set(node, activeParentCheckedSig);
      this.admitSearchNode({ node, projKeys, visited, queue });
    };

    emit(startNode);
    let expanded = 0;
    let anyChildUnproven = false;
    this.powerBindingTruncated = jointCone.truncated;

    while (queue.size() > 0) {
      const current = queue.pop()!;
      if (!this.checkAndUpdateParetoFrontiers({ current, projKeys, byPoolFrontier, byProgFrontier })) {
        continue;
      }
      const currentSkills = this.mergedSkillsAt(current.prog);
      const curSkillSig = relevantRoles.map((r) => `${r}=${currentSkills.get(r) ?? SKILL_LEVEL_MIN}`).join(',');
      const evalRes = this.evaluateCoupledServiceNode({
        requiredSkills,
        jointCone,
        current,
        currentSkills,
        curSkillSig,
        prevCheckedSig: lastCheckedSig.get(current) ?? '',
        projKeys,
        checkedExecKeys,
        checkExecutionWitness,
      });
      if (evalRes.feasible) {
        return { feasible: true, unproven: false };
      }
      anyChildUnproven = anyChildUnproven || evalRes.unproven;
      if (
        relevantRoles.every(
          (r) => (currentSkills.get(r) ?? SKILL_LEVEL_MIN) >= (jointCone.goalLevels.get(r) ?? SKILL_LEVEL_MIN),
        )
      ) {
        continue;
      }
      if (expanded >= MAX_SKILL_SEARCH_STATES) {
        return { feasible: false, unproven: true };
      }
      expanded += 1;
      activeParentCheckedSig = evalRes.nextCheckedSig;
      this.expandSearchState({
        node: current,
        cone: jointCone,
        state,
        replenishing,
        prunedBudgets,
        prunedGroups,
        floorLevels,
        emit,
      });
    }
    return { feasible: false, unproven: anyChildUnproven || this.powerBindingTruncated };
  }

  /**
   * Verifies that a service or installation target requiring finite trained skills shares a single
   * residual world pool with the training trajectory that raised those skills.
   */
  verifyServiceWithTraining(params: {
    readonly requiredSkills: Readonly<Record<string, number>>;
    readonly state: SkillClosureView;
    readonly executableRecipes: readonly RecipeDef[];
    readonly replenishing: ReplenishingPool;
    readonly relevantFiniteRoles: ReadonlySet<string>;
    readonly target: SkillServiceTarget;
    readonly checkExecutionWitness: (exec: {
      readonly skills: ReadonlyMap<string, number>;
      readonly poolSnapshot: ResidualWorldPoolSnapshot;
    }) => { readonly feasible: boolean; readonly unproven: boolean };
  }): { readonly feasible: boolean; readonly unproven: boolean } {
    const {
      requiredSkills,
      state,
      executableRecipes,
      replenishing,
      relevantFiniteRoles,
      target,
      checkExecutionWitness,
    } = params;
    if (this.tryCachedWinnersForService({ requiredSkills, relevantFiniteRoles, checkExecutionWitness })) {
      return { feasible: true, unproven: false };
    }
    const jointCone = this.buildCoupledServiceCone({
      requiredSkills,
      state,
      executableRecipes,
      replenishing,
      relevantFiniteRoles,
      target,
    });
    if (!jointCone) {
      return { feasible: false, unproven: false };
    }
    return this.searchCoupledServiceWitness({
      requiredSkills,
      jointCone,
      relevantFiniteRoles,
      state,
      replenishing,
      checkExecutionWitness,
    });
  }

  /**
   * Advances skills monotonically forward using currently executable activities and fresh cone searches from
   * `(repeatableFloor, basePool)`. Writes updated levels into `state.skills` and returns true iff any skill rose.
   */
  advance(state: SkillClosureView, executableRecipes: readonly RecipeDef[], replenishing: ReplenishingPool): boolean {
    this.unprovenRoles.clear();
    const floorRaised = this.applyRepeatableActivities(state, executableRecipes, replenishing);
    if (floorRaised) {
      for (const [role, entry] of [...this.winnerByRole]) {
        const floorLvl = this.repeatableFloor.get(role) ?? SKILL_LEVEL_MIN;
        if ((entry.winner.prog.levels.get(role) ?? SKILL_LEVEL_MIN) <= floorLvl) {
          this.winnerByRole.delete(role);
        }
      }
    }
    let anyLevelRaised = floorRaised;
    for (const cone of this.buildRoleCones(state, executableRecipes, replenishing)) {
      if (this.searchComponent(cone, state, replenishing)) {
        anyLevelRaised = true;
      }
    }
    return anyLevelRaised;
  }
}
