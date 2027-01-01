// The one owner of a fired processor's batch: firing it, giving it up, and finishing what is due
// (`packages/deadvox/docs/processors.md`, "Firing").

import type { BlockEntity } from './blockEntities.ts';
import { type CraftCharacter, skillEffectLevel } from './character.ts';
import type { RecipeDef } from './content.ts';
import { burnsOutAt, igniterRefusal, spendIgnition } from './heat.ts';
import type { Inventory } from './inventory.ts';
import { type Item, isEmpty } from './items.ts';
import { chamberLayout, chargedRecipe, processDoneAt, processDurationMs } from './processRules.ts';
import { recipeSkillRequirements } from './recipeSkills.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';

export type FireProcessRefusal =
  | 'gone'
  | 'ruined'
  | 'tooFar'
  | 'notSearched'
  | 'reserved'
  | 'firing'
  | 'notACharge'
  | 'recipeUnknown'
  | 'skillTooLow'
  | 'chargeInUse'
  | 'needsFirestarter'
  | 'firestarterSpent'
  | 'notLit'
  | 'noCalendar';

export type AbortProcessRefusal = 'gone' | 'tooFar' | 'notFiring';

/** Why nothing can be done at the piece at all: it is not a processor standing within reach. */
const pieceRefusal = (inventory: Inventory, entity: BlockEntity): 'gone' | 'tooFar' | undefined => {
  if (!(inventory.entities.stands(entity) && inventory.entities.defOf(entity).processor)) {
    return 'gone';
  }
  return inventory.canReachEntity(entity) ? undefined : 'tooFar';
};

const stateRefusal = (inventory: Inventory, entity: BlockEntity): FireProcessRefusal | undefined => {
  if (inventory.entities.ruinedStanding(entity)) {
    return 'ruined';
  }
  if (!entity.searched) {
    return 'notSearched';
  }
  if (inventory.entities.useRefusal(entity)) {
    return 'reserved';
  }
  return entity.process ? 'firing' : undefined;
};

/** Whether unfinished work names one of these items as what it repairs, so destroying it would strand the work. */
const namedByWork = (inventory: Inventory, items: readonly Item[]): boolean => {
  const uids = new Set(items.map(({ uid }) => uid));
  return Array.from(inventory.items()).some(
    ({ item }) =>
      item.work?.kind === 'craft' && item.work.repairTarget?.kind === 'item' && uids.has(item.work.repairTarget.uid),
  );
};

const knowledgeRefusal = (
  inventory: Inventory,
  recipe: RecipeDef,
  character: CraftCharacter,
): 'recipeUnknown' | 'skillTooLow' | undefined => {
  if (!character.knownRecipes.has(recipe.id)) {
    return 'recipeUnknown';
  }
  const short = recipeSkillRequirements(inventory.registry, recipe).some(
    ({ skill, level }) => skillEffectLevel(character.skills[skill] ?? SKILL_LEVEL_MIN) < level,
  );
  return short ? 'skillTooLow' : undefined;
};

const chamberItems = (inventory: Inventory, entity: BlockEntity): Item[] =>
  (entity.pockets?.[inventory.entities.defOf(entity).processor!.pocket] ?? []).map(({ item }) => item);

const chargeRefusal = (
  inventory: Inventory,
  entity: BlockEntity,
  character: CraftCharacter,
): { readonly recipe: RecipeDef } | FireProcessRefusal => {
  const items = chamberItems(inventory, entity);
  const recipe = chargedRecipe(inventory.registry, entity.type, items);
  if (!(recipe && items.every((item) => !item.work && isEmpty(item)))) {
    return 'notACharge';
  }
  return (
    knowledgeRefusal(inventory, recipe, character) ??
    (namedByWork(inventory, items) ? 'chargeInUse' : undefined) ?? { recipe }
  );
};

const heldIgniter = (inventory: Inventory): Item | 'needsFirestarter' | 'firestarterSpent' => {
  const held = [inventory.hands.right, inventory.hands.left];
  const igniter = held.find((item) => igniterRefusal(inventory.registry, item) === undefined);
  if (igniter) {
    return igniter;
  }
  return held.some((item) => igniterRefusal(inventory.registry, item) === 'spent')
    ? 'firestarterSpent'
    : 'needsFirestarter';
};

type Batch = { readonly doneAtGameMilliseconds: number } | { readonly leftGameMilliseconds: number };

/** A batch that burns its own charge: its finishing instant is fixed here, for one ignition. */
const selfBurning = (inventory: Inventory, recipe: RecipeDef): (() => Batch) | FireProcessRefusal => {
  const igniter = heldIgniter(inventory);
  if (typeof igniter === 'string') {
    return igniter;
  }
  const now = inventory.foodClock();
  const doneAtGameMilliseconds = now === undefined ? undefined : processDoneAt(recipe, now);
  if (doneAtGameMilliseconds === undefined) {
    return 'noCalendar';
  }
  return () => {
    spendIgnition(inventory.registry, igniter);
    return { doneAtGameMilliseconds };
  };
};

/**
 * A batch fed by the piece's own firebox, which must be burning. Lighting stays the firebox's own action, so a batch
 * is fired and later relit by the same control, and firing spends no ignition.
 */
const fed = (entity: BlockEntity, recipe: RecipeDef): (() => Batch) | FireProcessRefusal =>
  entity.fire?.lit ? () => ({ leftGameMilliseconds: processDurationMs(recipe) }) : 'notLit';

/** Fires the charge lying in the chamber. A refusal changes nothing. */
export const fireProcessor = (
  inventory: Inventory,
  entity: BlockEntity,
  character: CraftCharacter,
): FireProcessRefusal | undefined => {
  inventory.settleStanding();
  const refusal = pieceRefusal(inventory, entity) ?? stateRefusal(inventory, entity);
  if (refusal) {
    return refusal;
  }
  const charge = chargeRefusal(inventory, entity, character);
  if (typeof charge === 'string') {
    return charge;
  }
  const { processor, heatSource } = inventory.entities.defOf(entity);
  const start = heatSource ? fed(entity, charge.recipe) : selfBurning(inventory, charge.recipe);
  if (typeof start === 'string') {
    return start;
  }
  const batch = start();
  const inputs = inventory.takeChamber(entity, processor!.pocket);
  entity.process = { recipe: charge.recipe.id, ...batch, inputs };
  return undefined;
};

/** Gives a firing up: the charge is lost and nothing is made. */
export const abortProcessor = (inventory: Inventory, entity: BlockEntity): AbortProcessRefusal | undefined => {
  inventory.settleStanding();
  const refusal = pieceRefusal(inventory, entity) ?? (entity.process ? undefined : 'notFiring');
  if (refusal) {
    return refusal;
  }
  entity.process = undefined;
  inventory.entities.contentsChanged(entity);
  inventory.version += 1;
  return undefined;
};

/**
 * When this batch finishes if nothing changes, or undefined for a fed one whose fire is out or will go out first. A
 * reading only: it burns no fuel, so asking in the middle of another change is safe.
 */
const doneInstant = (inventory: Inventory, entity: BlockEntity): number | undefined => {
  const { process, fire } = entity;
  if (process!.doneAtGameMilliseconds !== undefined) {
    return process!.doneAtGameMilliseconds;
  }
  if (!fire?.lit) {
    return undefined;
  }
  const done = fire.atGameMilliseconds + process!.leftGameMilliseconds!;
  return done <= burnsOutAt(inventory, entity)! ? done : undefined;
};

/** How long a batch still has to go: for a fed one, of burning. */
export const processLeftGameMilliseconds = (inventory: Inventory, entity: BlockEntity, now: number): number => {
  const { process, fire } = entity;
  if (process!.doneAtGameMilliseconds !== undefined) {
    return Math.max(0, process!.doneAtGameMilliseconds - now);
  }
  const burned = fire?.lit ? Math.max(0, Math.min(now, burnsOutAt(inventory, entity)!) - fire.atGameMilliseconds) : 0;
  return Math.max(0, process!.leftGameMilliseconds! - burned);
};

/** The charge goes and the result lies in the chamber, made when the firing finished, however late that is seen. */
const finish = (inventory: Inventory, entity: BlockEntity, doneAtGameMilliseconds: number): void => {
  const { registry } = inventory;
  const furniture = inventory.entities.defOf(entity);
  const { recipe } = entity.process!;
  const result = registry.recipes.get(recipe)!.result as { item: string; count: number };
  const outputs = inventory.factory.createMany(registry, result.item, result.count, {
    madeAt: doneAtGameMilliseconds / 1000,
  });
  // Content validation proved the whole result lies in the empty chamber, which nothing else could enter.
  const placed = chamberLayout(registry, furniture, outputs)!;
  entity.process = undefined;
  inventory.fillChamber(entity, furniture.processor!.pocket, placed);
};

/** Refuses a restored game with a batch already due, or with more left to go than its recipe takes. */
export const assertProcessesPending = (inventory: Inventory): void => {
  const now = inventory.foodClock()!;
  for (const entity of inventory.entities.processing()) {
    const { recipe, doneAtGameMilliseconds, leftGameMilliseconds } = entity.process!;
    const done = doneInstant(inventory, entity);
    const left = leftGameMilliseconds ?? doneAtGameMilliseconds - now;
    const due = done !== undefined && done <= now;
    if (due || left > processDurationMs(inventory.registry.recipes.get(recipe)!)) {
      throw new Error('Invalid saved firing time');
    }
  }
};

/**
 * Makes a live inventory finish due batches, earliest first: when asked, and before it makes any new item, so that
 * what is made meanwhile gets the same identity however late the batch is noticed. Planning copies are never bound.
 */
export const bindProcesses = (inventory: Inventory): void => {
  let draining = false;
  const settle = (): void => {
    const at = inventory.foodClock();
    if (draining || at === undefined) {
      return;
    }
    draining = true;
    try {
      const due = [...inventory.entities.processing()]
        .flatMap((entity) => {
          const done = doneInstant(inventory, entity);
          return done !== undefined && done <= at ? [{ entity, done }] : [];
        })
        .sort((a, b) => a.done - b.done || a.entity.uid - b.entity.uid);
      for (const { entity, done } of due) {
        finish(inventory, entity, done);
      }
    } finally {
      draining = false;
    }
  };
  inventory.settleProcesses = settle;
  inventory.factory.beforeAllocate = settle;
};
