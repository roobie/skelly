import type { ItemDef, Registry } from './content.ts';
import type { Item, ItemState } from './items.ts';

/** Mechanism precision, not a preservation tuning value. */
export const FOOD_EXPOSURE_DENOMINATOR = 1_000_000;

export interface FoodExposure {
  gameMilliseconds: number;
  remainder: number;
  settledAtGameMilliseconds: number;
}

export const foodMillisecondsAt = (calendarSeconds: number): number => {
  const value = Math.round(calendarSeconds * 1000);
  if (!Number.isSafeInteger(value) || calendarSeconds < 0) {
    throw new Error('Invalid food calendar timestamp');
  }
  return value;
};

/** A filled vessel owns the history of its serving, not that of its empty shell. */
export const servingDef = (registry: Registry, def: ItemDef): ItemDef => {
  const serving = def.serving ? registry.items.get(def.serving.food) : def;
  if (!serving) {
    throw new Error('Missing food serving');
  }
  return serving;
};

/** Whether an item owns food exposure: either directly perishable food or a filled vessel of one. */
export const isPerishableDef = (registry: Registry, def: ItemDef): boolean =>
  servingDef(registry, def).food?.rotsAfterGameHours !== undefined;

export const initialFoodExposure = (registry: Registry, def: ItemDef, madeAt: number): FoodExposure | undefined =>
  isPerishableDef(registry, def)
    ? { gameMilliseconds: 0, remainder: 0, settledAtGameMilliseconds: foodMillisecondsAt(madeAt) }
    : undefined;

export const assertFoodExposure = (registry: Registry, item: Item | ItemState, at?: number): void => {
  const def = registry.items.get(item.type);
  if (!def) {
    throw new Error('Unknown food item');
  }
  const perishable = isPerishableDef(registry, def);
  const state = item.foodExposure;
  if (perishable !== (state !== undefined)) {
    throw new Error('Missing or unexpected food exposure');
  }
  if (
    state &&
    (!Number.isSafeInteger(state.gameMilliseconds) ||
      state.gameMilliseconds < 0 ||
      !Number.isSafeInteger(state.remainder) ||
      state.remainder < 0 ||
      state.remainder >= FOOD_EXPOSURE_DENOMINATOR ||
      !Number.isSafeInteger(state.settledAtGameMilliseconds) ||
      state.settledAtGameMilliseconds < 0 ||
      (at !== undefined && state.settledAtGameMilliseconds !== at))
  ) {
    throw new Error('Invalid food exposure');
  }
};

/** A content rate, a fraction of the usual one, in whole parts of the denominator. */
export const foodRateParts = (fraction: number): number => Math.round(fraction * FOOD_EXPOSURE_DENOMINATOR);

/**
 * Pure projection over one span at one rate, in parts of `FOOD_EXPOSURE_DENOMINATOR` per elapsed millisecond; the
 * whole denominator is ordinary ambient aging. Absence from the loaded world does not pause aging. The product is
 * exact so partitioned spans sum to one span.
 */
export const projectFoodExposure = (
  state: FoodExposure,
  at: number,
  rate = FOOD_EXPOSURE_DENOMINATOR,
): FoodExposure => {
  if (!Number.isSafeInteger(at) || at < state.settledAtGameMilliseconds) {
    throw new Error('Food exposure cannot run backwards');
  }
  if (!Number.isSafeInteger(rate) || rate < 0) {
    throw new Error('Invalid food exposure rate');
  }
  const parts = BigInt(state.remainder) + BigInt(at - state.settledAtGameMilliseconds) * BigInt(rate);
  const denominator = BigInt(FOOD_EXPOSURE_DENOMINATOR);
  const gameMilliseconds = state.gameMilliseconds + Number(parts / denominator);
  if (!Number.isSafeInteger(gameMilliseconds)) {
    throw new Error('Food exposure overflow');
  }
  return { gameMilliseconds, remainder: Number(parts % denominator), settledAtGameMilliseconds: at };
};

export const sameFoodExposure = (a: FoodExposure | undefined, b: FoodExposure | undefined): boolean =>
  a === undefined || b === undefined
    ? a === b
    : a.gameMilliseconds === b.gameMilliseconds && a.remainder === b.remainder;

/** Compares at the later watermark, assuming ambient aging since the earlier one. */
export const equalFoodExposure = (a: Item, b: Item): boolean => {
  if (!(a.foodExposure && b.foodExposure)) {
    return a.foodExposure === b.foodExposure;
  }
  const at = Math.max(a.foodExposure.settledAtGameMilliseconds, b.foodExposure.settledAtGameMilliseconds);
  return sameFoodExposure(projectFoodExposure(a.foodExposure, at), projectFoodExposure(b.foodExposure, at));
};

export const settleFoodExposure = (item: Item, at: number, rate = FOOD_EXPOSURE_DENOMINATOR): void => {
  if (item.foodExposure) {
    item.foodExposure = projectFoodExposure(item.foodExposure, at, rate);
  }
};

/** How much of its keeping time food has used, at its exposure now (`inventory.ts`, `Inventory.currentFood`). */
export const spoilage = (def: ItemDef, exposure: FoodExposure | undefined): number | undefined => {
  const rotsAfter = def.food?.rotsAfterGameHours;
  if (rotsAfter === undefined) {
    return undefined;
  }
  if (!exposure) {
    throw new Error('Perishable food has no exposure');
  }
  return (exposure.gameMilliseconds + exposure.remainder / FOOD_EXPOSURE_DENOMINATOR) / (rotsAfter * 1000);
};

export const isRotten = (def: ItemDef, exposure: FoodExposure | undefined): boolean =>
  (spoilage(def, exposure) ?? 0) >= 1;

export const freshnessWord = (def: ItemDef, exposure: FoodExposure | undefined): string | undefined => {
  const used = spoilage(def, exposure);
  if (used === undefined) {
    return undefined;
  }
  if (used >= 1) {
    return 'rotten';
  }
  return used >= def.food!.goingOffFraction! ? 'going off' : 'fresh';
};
