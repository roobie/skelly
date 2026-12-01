import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import { isLongGun, slingFitted } from './firearmFitting.ts';
import { defOf, type Item, type ItemState } from './items.ts';
import type { WornItems } from './itemTree.ts';
import type { WearSlot } from './schema.ts';

export const wornSlotOf = (registry: Registry, item: Pick<Item, 'type'>): WearSlot | undefined => {
  const def = defOf(registry, item.type);
  return isLongGun(def) ? claimed(registry.wearSlots, 'slungLongGun')?.id : def.wearable?.slot;
};
// Persistence checks eligibility, not whether the character can perform an equip action now.

export const wornOccupancyIssue = (
  registry: Registry,
  slot: WearSlot,
  item: Pick<Item | ItemState, 'type' | 'slots'>,
): string | undefined => {
  const definition = registry.wearSlots.get(slot);
  if (!definition) {
    return 'unknown wear slot';
  }
  const def = registry.items.get(item.type);
  if (!def) {
    return 'unknown worn item';
  }
  if (definition.capability?.includes('slungLongGun')) {
    if (!isLongGun(def) || def.wearable) {
      return 'not a slung long gun';
    }
    return slingFitted(item) ? undefined : 'needsSling';
  }
  return !isLongGun(def) && def.wearable?.slot === slot ? undefined : 'wrong wear slot';
};
export const validateWornState = (
  registry: Registry,
  worn: WornItems<Pick<Item | ItemState, 'type' | 'slots'>>,
): void => {
  for (const [slot, item] of Object.entries(worn)) {
    if (!registry.wearSlots.has(slot)) {
      throw new Error(`Invalid worn slot "${slot}": unknown wear slot`);
    }
    const issue = item && wornOccupancyIssue(registry, slot, item);
    if (issue) {
      throw new Error(`Invalid worn slot "${slot}": ${issue}`);
    }
  }
};
