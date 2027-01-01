// What a processor's recipe may take and give, shared by content validation and the running processor.

import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import { isPerishableDef } from './food.ts';
import { burnGameMilliseconds } from './heat.ts';
import { containerRefusal } from './holders.ts';
import { findSpot, type Item, ItemFactory, itemStackLimit, type Placed } from './items.ts';
import { itemHasFittedSlots, magazineSpec } from './magazine.ts';

/**
 * Whether items of this kind only lie there. A charge leaves the game's ordinary walkers for its whole firing, so
 * nothing in it may hold contents, run on its own or change with time.
 */
export const inertMaterial = (registry: Registry, def: ItemDef): boolean =>
  !(
    def.workInProgress ||
    def.container ||
    def.vessel ||
    def.light ||
    def.igniter ||
    def.explosive ||
    def.trap ||
    def.firearm ||
    def.ammo ||
    def.consumable ||
    def.consumableSlot ||
    def.vehicle ||
    def.cable ||
    def.remote ||
    def.paperMap ||
    def.unpack ||
    def.food ||
    def.serving ||
    magazineSpec(registry, def.id) ||
    itemHasFittedSlots(registry, def.id) ||
    isPerishableDef(registry, def)
  );

/** How long the batch burns. */
export const processDurationMs = (recipe: RecipeDef): number => burnGameMilliseconds(recipe.timeGameMinutes);

/** Each type a process recipe takes, with how many. */
export const chargeOfRecipe = (recipe: RecipeDef): Map<string, number> =>
  new Map(
    recipe.components.flatMap((group) => group.flatMap((part) => ('item' in part ? [[part.item, part.count]] : []))),
  );

/** The recipe of this processor that takes exactly what these items come to, however they are stacked. */
export const chargedRecipe = (registry: Registry, processor: string, items: readonly Item[]): RecipeDef | undefined => {
  const held = new Map<string, number>();
  for (const { type, count } of items) {
    held.set(type, (held.get(type) ?? 0) + count);
  }
  return [...registry.recipes.values()].find((recipe) => {
    if (recipe.kind !== 'process' || recipe.processor !== processor) {
      return false;
    }
    const charge = chargeOfRecipe(recipe);
    return charge.size === held.size && [...charge].every(([type, count]) => held.get(type) === count);
  });
};

/** When a batch fired now finishes, or undefined where that is no instant the game can keep. */
export const processDoneAt = (recipe: RecipeDef, nowGameMilliseconds: number): number | undefined => {
  const done = nowGameMilliseconds + processDurationMs(recipe);
  return Number.isSafeInteger(done) && done > nowGameMilliseconds ? done : undefined;
};

/** Whether a saved finish is one firing this recipe could still be waiting for. */
export const processPending = (recipe: RecipeDef, doneAt: number, nowGameMilliseconds: number): boolean =>
  doneAt > nowGameMilliseconds && doneAt - nowGameMilliseconds <= processDurationMs(recipe);

/**
 * Where these items would lie in the processor's empty chamber, within everything the chamber accepts and can hold, or
 * undefined where they don't all fit.
 */
export const chamberLayout = (
  registry: Registry,
  furniture: FurnitureDef,
  items: readonly Item[],
): Placed[] | undefined => {
  const pocket = furniture.container?.pockets[furniture.processor?.pocket ?? -1];
  if (!pocket?.grid) {
    return undefined;
  }
  const [w, h] = pocket.grid;
  const placed: Placed[] = [];
  for (const item of items) {
    const held = placed.map((entry) => entry.item);
    if (containerRefusal(registry, furniture.container, item, { held, count: item.count, leaving: [] })) {
      return undefined;
    }
    const spot = findSpot(registry, { size: { w, h }, placed }, item);
    if (!spot) {
      return undefined;
    }
    placed.push({ item, ...spot });
  }
  return placed;
};

/** Whether this many of a type, made new, lie in the empty chamber together. */
export const chamberTakes = (
  registry: Registry,
  furniture: FurnitureDef,
  stacks: Iterable<readonly [type: string, count: number]>,
): boolean => {
  const made = [...stacks];
  const [w, h] = furniture.container?.pockets[furniture.processor?.pocket ?? -1]?.grid ?? [0, 0];
  // Each stack takes a cell at least, so a count no chamber could hold is refused before anything that size is made.
  const stacked = made.reduce(
    (sum, [type, count]) => sum + Math.ceil(count / itemStackLimit(registry.items.get(type)!)),
    0,
  );
  if (stacked > w * h) {
    return false;
  }
  const factory = new ItemFactory();
  const items = made.flatMap(([type, count]) => factory.createMany(registry, type, count));
  return chamberLayout(registry, furniture, items) !== undefined;
};
