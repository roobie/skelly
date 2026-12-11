import { batteryCapacityMicrojoules } from './consumable.ts';
import type { Registry } from './content.ts';
import { defOf, type Item } from './items.ts';
import type { Rng } from './random.ts';

/**
 * Sets how full an item starts, as a share of its own capacity, on whatever the item stores its level in. The
 * share keeps the author free of each holder's units, as condition does for wear.
 */
export const setInitialFill = (registry: Registry, item: Item, fill: number): void => {
  const def = defOf(registry, item.type);
  if (def.vessel) {
    const contents = def.vessel.initialContents;
    if (contents.kind === 'empty') {
      if (fill > 0) {
        throw new Error('an empty vessel has no liquid to fill it with');
      }
      return;
    }
    const volumeMicrolitres = Math.round(fill * def.vessel.capacityMicrolitres);
    item.liquidContents = volumeMicrolitres === 0 ? { kind: 'empty' } : { ...contents, volumeMicrolitres };
    return;
  }
  const microjoules = batteryCapacityMicrojoules(registry, item.type);
  if (microjoules !== undefined) {
    item.batteryMicrojoules = Math.floor(fill * microjoules);
    return;
  }
  const capacity = def.consumable?.capacity ?? def.igniter?.capacity;
  if (capacity === undefined) {
    throw new Error('item holds no charge, fuel or liquid to fill');
  }
  item.charges = fill * capacity;
};

/** Whether a vessel leaves its factory holding liquid, so a fill can be drawn for it. */
export const holdsFactoryLiquid = (registry: Registry, type: string): boolean =>
  registry.items.get(type)?.vessel?.initialContents.kind === 'filled';

/**
 * Sets a vessel's starting fill from a spread of shares of its capacity, inclusive: each whole microlitre in the rounded
 * range is equally likely, as a magazine's drawn load is.
 */
export const drawInitialFill = (
  registry: Registry,
  item: Item,
  [low, high]: readonly [number, number],
  rng: Rng,
): void => {
  const capacity = defOf(registry, item.type).vessel?.capacityMicrolitres;
  if (capacity === undefined) {
    throw new Error('only a vessel has a fill to draw');
  }
  setInitialFill(registry, item, rng.int(Math.round(low * capacity), Math.round(high * capacity)) / capacity);
};

/**
 * The stream id a load-out's drawn fill comes from: the vehicle's placement, the fitting and the slot, so each stowed
 * vessel draws apart from every other and a build's other fittings never shift it.
 */
export const loadOutFillStreamId = (placementKey: string, fittingId: string, slot: string): string =>
  `load-out-fill:${JSON.stringify([placementKey, fittingId, slot])}`;
