// Condition thresholds, damage path eligibility, and exact rational repair-opportunity bounds.

import { damageResponse } from '../body.ts';
import { claimed } from '../capabilities.ts';
import type { RecipeDef, Registry } from '../content.ts';
import { bitLength, type Rational, rat, ratCompare, ratDiv, ratFromNumber, ratMul, ZERO_RAT } from '../exactLinear.ts';
import { damageAtCondition, repairCeiling } from '../items.ts';
import {
  compareThreshold,
  type OperationMint,
  repairOpportunityStock,
  stockKey,
  type Threshold,
  ZERO_INCLUSIVE,
  ZERO_STRICT,
} from './contract.ts';

/** `repairCeiling` with a safe `1` fallback when a partial fixture registry omits `inventory.player`. */
export const safeRepairCeiling = (registry: Registry, recipe?: RecipeDef): number =>
  claimed(registry.inventory, 'player') ? repairCeiling(registry, recipe) : 1;

const ratSub = (left: Rational, right: Rational): Rational => {
  const num = left.num * right.den - right.num * left.den;
  return num === 0n ? ZERO_RAT : rat(num, left.den * right.den);
};

const ratCeil = (q: Rational): bigint => (q.num <= 0n ? 0n : (q.num + q.den - 1n) / q.den);

/** Binary64 ULP spacing at positive finite `scale`: `2^(max(-1074, floor(log2(scale)) - 52))`. */
export const ulpRational = (scale: number): Rational => {
  if (!Number.isFinite(scale) || scale <= 0) {
    return { num: 1n, den: 1n << 1074n };
  }
  const r = ratFromNumber(scale)!;
  let e = bitLength(r.num) - bitLength(r.den);
  const atOrAbove = e >= 0 ? r.num >= r.den << BigInt(e) : r.num << BigInt(-e) >= r.den;
  if (!atOrAbove) {
    e -= 1;
  }
  const exp = Math.max(-1074, e - 52);
  return exp >= 0 ? { num: 1n << BigInt(exp), den: 1n } : { num: 1n, den: 1n << BigInt(-exp) };
};

/**
 * Exact repair-opportunity upper bound for gap `phi` with minimum gain `a` and scale `ceilingOrDurability`.
 * Returns `'unbounded'` (category (iii)) whenever `a <= 2q`, including sub-ULP gains such as `Number.MIN_VALUE`.
 */
export const repairOpportunitiesForGap = (
  gap: Rational,
  minGain: number,
  ceilingOrDurability: number,
): bigint | 'unbounded' => {
  if (gap.num <= 0n) {
    return 0n;
  }
  const a = ratFromNumber(minGain);
  if (!a || a.num <= 0n) {
    return 'unbounded';
  }
  const q = ulpRational(ceilingOrDurability);
  if (ratCompare(a, ratMul({ num: 2n, den: 1n }, q)) <= 0n) {
    return 'unbounded';
  }
  return ratCeil(ratDiv(gap, ratSub(a, q)));
};

export const itemRepairGap = (initialCondition: number, ceiling: number): Rational => {
  const cRat = ratFromNumber(ceiling);
  const initRat = ratFromNumber(initialCondition);
  if (!(cRat && initRat)) {
    return ZERO_RAT;
  }
  const diff = ratSub(cRat, initRat);
  return diff.num > 0n ? diff : ZERO_RAT;
};

export const entityOrBlockRepairGap = (initialDamage: number, ceiling: number, durability: number): Rational => {
  const initRat = ratFromNumber(initialDamage);
  const floorRat = ratFromNumber(damageAtCondition(ceiling, durability));
  if (!(initRat && floorRat)) {
    return ZERO_RAT;
  }
  const diff = ratSub(initRat, floorRat);
  return diff.num > 0n ? diff : ZERO_RAT;
};

export interface RepairOppEffects {
  readonly mints: OperationMint[];
  readonly unlocksUnbounded: string[];
}

const collectRepairEffects = (
  registry: Registry,
  itemId: string,
  gapForRecipe: (recipe: RecipeDef, ceiling: number) => Rational | undefined,
): RepairOppEffects => {
  const mints: OperationMint[] = [];
  const unlocksUnbounded: string[] = [];
  for (const recipe of registry.recipes.values()) {
    if (!recipe.repair || recipe.repair.entity || recipe.repair.block || !('item' in recipe.result)) {
      continue;
    }
    if (recipe.result.item !== itemId) {
      continue;
    }
    const ceiling = safeRepairCeiling(registry, recipe);
    const gap = gapForRecipe(recipe, ceiling);
    if (!gap || gap.num <= 0n) {
      continue;
    }
    const opps = repairOpportunitiesForGap(gap, Math.min(1, recipe.repair.amount), ceiling);
    const stock = repairOpportunityStock(itemId, recipe.id);
    if (opps === 'unbounded') {
      unlocksUnbounded.push(stockKey(stock));
    } else if (opps > 0n) {
      mints.push({ stock, amount: { num: opps, den: 1n } });
    }
  }
  return { mints, unlocksUnbounded };
};

export const itemRepairOpportunityEffects = (
  registry: Registry,
  itemId: string,
  minCondition: number,
): RepairOppEffects =>
  collectRepairEffects(registry, itemId, (_recipe, ceiling) =>
    minCondition < ceiling ? itemRepairGap(minCondition, ceiling) : undefined,
  );

export const gapRepairOpportunityEffects = (registry: Registry, itemId: string, gap: Rational): RepairOppEffects =>
  collectRepairEffects(registry, itemId, () => gap);

const addThreshold = (map: Map<string, Threshold[]>, itemType: string, threshold: Threshold): void => {
  let list = map.get(itemType);
  if (!list) {
    list = [ZERO_INCLUSIVE];
    map.set(itemType, list);
  }
  if (!list.some((existing) => existing.value === threshold.value && existing.strict === threshold.strict)) {
    list.push(threshold);
  }
};

const addHousingThresholds = (registry: Registry, map: Map<string, Threshold[]>): void => {
  for (const furniture of registry.furniture.values()) {
    for (const req of furniture.power?.requires ?? []) {
      for (const accepted of req.parts) {
        addThreshold(map, accepted, ZERO_STRICT);
        if (req.minimum !== undefined && req.minimum > 0) {
          addThreshold(map, accepted, { value: req.minimum, strict: false });
        }
      }
    }
  }
};

/** Collects only the condition thresholds content queries for each item type, sorted ascending. */
export const collectItemThresholds = (
  registry: Registry,
  extraRetainedItems?: ReadonlySet<string>,
): Map<string, readonly Threshold[]> => {
  const map = new Map<string, Threshold[]>();
  for (const def of registry.items.values()) {
    addThreshold(map, def.id, ZERO_INCLUSIVE);
    const needsStrict =
      def.tool !== undefined ||
      def.weapon?.melee !== undefined ||
      def.firearm !== undefined ||
      def.ammo !== undefined ||
      def.vessel !== undefined ||
      extraRetainedItems?.has(def.id);
    if (needsStrict) {
      addThreshold(map, def.id, ZERO_STRICT);
    }
  }
  for (const recipe of registry.recipes.values()) {
    if (recipe.repair && 'item' in recipe.result) {
      const target = recipe.result.item;
      addThreshold(map, target, ZERO_STRICT);
      addThreshold(map, target, { value: safeRepairCeiling(registry, recipe), strict: false });
      addThreshold(map, target, { value: 1, strict: false });
    }
  }
  addHousingThresholds(registry, map);
  for (const list of map.values()) {
    list.sort(compareThreshold);
  }
  return map;
};

/** Whether environmental landing (`Sim.land` -> `wearOnPlayerHit`) can wear a worn copy with no actor present. */
export const itemWornByEnvironmentalImpact = (registry: Registry, itemType: string): boolean => {
  const wearable = registry.items.get(itemType)?.wearable;
  const body = claimed(registry.body, 'player');
  if (!(wearable && body) || (wearable.wearPerDamage ?? 0) <= 0) {
    return false;
  }
  const { damagePerSquaredSpeed, damageSpread, regions, kind } = body.landing;
  if (damagePerSquaredSpeed <= 0 || damageSpread.max <= 0) {
    return false;
  }
  if (wearable.imperviousTo?.includes(kind) || damageResponse(body.outerWearMultiplier, kind) <= 0) {
    return false;
  }
  return regions.some(({ region, weight }) => weight > 0 && body.coverage[region].includes(wearable.slot));
};

/** Whether a hostile attack of any kind in `hostileDamageKinds` can wear `itemType` via `wearOnPlayerHit`. */
export const itemWornByHostileAttack = (
  registry: Registry,
  itemType: string,
  hostileDamageKinds: ReadonlySet<string>,
): boolean => {
  const wearable = registry.items.get(itemType)?.wearable;
  const body = claimed(registry.body, 'player');
  if (!(wearable && body) || (wearable.wearPerDamage ?? 0) <= 0) {
    return false;
  }
  if (!Object.values(body.coverage).some((slots) => slots.includes(wearable.slot))) {
    return false;
  }
  for (const kind of hostileDamageKinds) {
    if (!wearable.imperviousTo?.includes(kind) && damageResponse(body.outerWearMultiplier, kind) > 0) {
      return true;
    }
  }
  return false;
};

export const meleeWeaponWearsOnContact = (registry: Registry, itemType: string): boolean =>
  (registry.items.get(itemType)?.weapon?.melee?.wearPerHit ?? 0) > 0;
