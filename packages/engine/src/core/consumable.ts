// A consumable is what a device's consumable slot draws down: a battery, a gas cartridge. Its fill is in its own
// units; a rechargeable one also holds electric energy, which chargers move.

import type { FurnitureDef, Registry } from './content.ts';
import type { Item, ItemState } from './items.ts';

/** The slot id a device keeps its consumable under. */
export const CONSUMABLE_SLOT = 'consumable';

export const consumableFields = (item: ItemState): Pick<ItemState, 'charges' | 'batteryMicrojoules'> => ({
  ...(item.charges === undefined ? {} : { charges: item.charges }),
  ...(item.batteryMicrojoules === undefined ? {} : { batteryMicrojoules: item.batteryMicrojoules }),
});

export const consumableCharge = (registry: Registry, item: Item): number => {
  const consumable = registry.items.get(item.type)!.consumable!;
  return item.batteryMicrojoules !== undefined && consumable.rechargeable
    ? item.batteryMicrojoules / consumable.rechargeable.microjoulesPerCharge
    : (item.charges ?? consumable.capacity);
};

/** Draws `amount` of fill from `item`, never below empty; a rechargeable one gives up its energy to match. */
export const drawConsumable = (registry: Registry, item: Item, amount: number): void => {
  const { rechargeable } = registry.items.get(item.type)!.consumable!;
  if (rechargeable) {
    item.batteryMicrojoules = Math.max(
      0,
      batteryEnergy(registry, item) - Math.ceil(amount * rechargeable.microjoulesPerCharge),
    );
    item.charges = undefined;
  } else {
    item.charges = Math.max(0, consumableCharge(registry, item) - amount);
  }
};

/** Whether a consumable of `consumableType` fits the slot of a device of `deviceType`. */
export const consumableFits = (registry: Registry, deviceType: string, consumableType: string): boolean =>
  registry.items.get(deviceType)?.consumableSlot?.accepts.includes(consumableType) === true &&
  registry.items.get(consumableType)?.consumable !== undefined;

export const batteryCapacityMicrojoules = (registry: Registry, type: string): number | undefined => {
  const consumable = registry.items.get(type)?.consumable;
  return consumable?.rechargeable && consumable.capacity * consumable.rechargeable.microjoulesPerCharge;
};

/**
 * Quantizes a raw charge value of `itemType` to integer microjoules for rechargeable cells,
 * matching `batteryEnergy`. Returns `undefined` for non-rechargeable items.
 */
export const quantizeBatteryMicrojoules = (
  registry: Registry,
  itemType: string,
  rawCharge: number,
): number | undefined => {
  const consumable = registry.items.get(itemType)?.consumable;
  if (!consumable?.rechargeable) {
    return undefined;
  }
  const mpc = consumable.rechargeable.microjoulesPerCharge;
  const cap = consumable.capacity * mpc;
  return Math.max(0, Math.min(cap, Math.floor(Math.max(0, rawCharge) * mpc)));
};

/**
 * Quantizes an authored fill share in `[0, 1]` of a rechargeable cell to integer microjoules,
 * matching `fill.ts`, `setInitialFill` (`Math.floor(fill * batteryCapacityMicrojoules)`).
 */
export const quantizeBatteryFillShare = (
  registry: Registry,
  itemType: string,
  fillShare: number,
): number | undefined => {
  const cap = batteryCapacityMicrojoules(registry, itemType);
  if (cap === undefined) {
    return undefined;
  }
  return Math.max(0, Math.min(cap, Math.floor(Math.max(0, fillShare) * cap)));
};

/**
 * Quantizes an authored fixed-loot `charge` share in `[0, 1]` of a rechargeable cell to integer microjoules,
 * matching `inventory.ts`, `rolledItem` (`charges = charge * capacity`) followed by `batteryEnergy`.
 */
export const quantizeFixedLootBatteryCharge = (
  registry: Registry,
  itemType: string,
  chargeShare: number,
): number | undefined => {
  const consumable = registry.items.get(itemType)?.consumable;
  if (!consumable?.rechargeable) {
    return undefined;
  }
  const clamped = Math.max(0, Math.min(1, chargeShare));
  return quantizeBatteryMicrojoules(registry, itemType, clamped * consumable.capacity);
};

/** Remaining integer microjoules of a rechargeable cell after drawing `amount`, matching `drawConsumable`. */
export const drawBatteryMicrojoules = (
  registry: Registry,
  itemType: string,
  currentMicrojoules: number,
  amount: number,
): number => {
  const mpc = registry.items.get(itemType)?.consumable?.rechargeable?.microjoulesPerCharge;
  if (mpc === undefined) {
    return 0;
  }
  return Math.max(0, currentMicrojoules - Math.ceil(Math.max(0, amount) * mpc));
};

/**
 * Simulates `steps` sequential spends of `amountPerStep` from a rechargeable cell at `currentMicrojoules`,
 * rounding each step up to integer microjoules via `drawConsumable` semantics.
 */
export const drawBatteryMicrojoulesSteps = (params: {
  readonly registry: Registry;
  readonly itemType: string;
  readonly currentMicrojoules: number;
  readonly amountPerStep: number;
  readonly steps: number;
}): { readonly covered: boolean; readonly remainingMicrojoules: number } => {
  const { registry, itemType, currentMicrojoules, amountPerStep, steps } = params;
  if (steps <= 0 || amountPerStep <= 0) {
    return { covered: true, remainingMicrojoules: currentMicrojoules };
  }
  const mpc = registry.items.get(itemType)?.consumable?.rechargeable?.microjoulesPerCharge;
  if (mpc === undefined) {
    return { covered: false, remainingMicrojoules: 0 };
  }
  const stepCost = Math.ceil(amountPerStep * mpc);
  const beforeLast = currentMicrojoules - (steps - 1) * stepCost;
  if (beforeLast <= 0 || !batteryMicrojoulesCovers(registry, itemType, beforeLast, amountPerStep)) {
    return { covered: false, remainingMicrojoules: 0 };
  }
  return { covered: true, remainingMicrojoules: Math.max(0, beforeLast - stepCost) };
};

/** Whether a rechargeable cell at `energyMicrojoules` covers `amount` of draw, matching `consumableCovers`. */
export const batteryMicrojoulesCovers = (
  registry: Registry,
  itemType: string,
  energyMicrojoules: number,
  amount: number,
): boolean => {
  if (amount <= 0) {
    return true;
  }
  const mpc = registry.items.get(itemType)?.consumable?.rechargeable?.microjoulesPerCharge;
  if (mpc === undefined || energyMicrojoules <= 0) {
    return false;
  }
  return energyMicrojoules / mpc >= amount * (1 - 1e-12);
};

export const batteryEnergy = (
  registry: Registry,
  item: Pick<Item, 'type' | 'charges' | 'batteryMicrojoules'>,
): number => {
  const consumable = registry.items.get(item.type)?.consumable;
  if (!consumable?.rechargeable) {
    throw new Error('Battery is not rechargeable');
  }
  return (
    item.batteryMicrojoules ??
    Math.floor((item.charges ?? consumable.capacity) * consumable.rechargeable.microjoulesPerCharge)
  );
};

/** Energy and capacity of a rechargeable item; undefined for any other, so a stray item in a charger cannot throw. */
export const batteryCharge = (
  registry: Registry,
  item: Item,
): { readonly energy: number; readonly capacity: number } | undefined => {
  const capacity = batteryCapacityMicrojoules(registry, item.type);
  return capacity === undefined ? undefined : { energy: batteryEnergy(registry, item), capacity };
};

/** A charger takes what its container admits, so the pocket's admission and the charger's cells cannot disagree. */
export const chargerCells = (furniture: FurnitureDef): readonly string[] => furniture.container?.accepts ?? [];

export const assertBatteryEnergy = (registry: Registry, item: ItemState): void => {
  if (item.batteryMicrojoules === undefined) {
    return;
  }
  const capacity = batteryCapacityMicrojoules(registry, item.type);
  if (
    capacity === undefined ||
    item.charges !== undefined ||
    !Number.isSafeInteger(item.batteryMicrojoules) ||
    item.batteryMicrojoules < 0 ||
    item.batteryMicrojoules > capacity
  ) {
    throw new Error('Invalid saved battery energy');
  }
};
