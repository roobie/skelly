import { chargeOfRecipe, claimed, type Inventory, processDurationMs } from '@skelly/engine/inventory';
import { countText, fillText } from '@skelly/engine/text';
import type { BlockEntity } from '@skelly/engine/world';
import type { PowerControlPanel } from './powerControlPanel.ts';

const processText = (inventory: Inventory) => claimed(inventory.registry.ui, 'interface')!.screenText.process;

const clockParts = (milliseconds: number) => {
  const wholeGameSeconds = Math.ceil(milliseconds / 1000);
  return {
    gameMinutes: countText(Math.floor(wholeGameSeconds / 60)),
    gameSeconds: countText(wholeGameSeconds % 60),
  };
};

/** A fired processor in the world, where its time left is not told. */
export const processHint = (entity: BlockEntity, inventory: Inventory): string | undefined =>
  entity.process ? processText(inventory).hint : undefined;

/** The recipes of this processor the character knows, as charge, result and time. */
const knownCharges = (entity: BlockEntity, inventory: Inventory, known: ReadonlySet<string>) =>
  [...inventory.registry.recipes.values()].filter(
    (recipe) => recipe.kind === 'process' && recipe.processor === entity.type && known.has(recipe.id),
  );

/**
 * An opened processor: what it can fire, how long is left, and Fire or Abort firing, each saying what it costs. A
 * chamber holding exactly one of those results reads finished.
 */
export const processControlPanel = (
  entity: BlockEntity,
  inventory: Inventory,
  known: ReadonlySet<string>,
): PowerControlPanel | undefined => {
  const spec = inventory.entities.defOf(entity).processor;
  if (!(entity.searched && spec)) {
    return undefined;
  }
  const text = processText(inventory);
  const { registry } = inventory;
  const name = (item: string) => registry.items.get(item)!.name;
  const recipes = knownCharges(entity, inventory, known);
  const lines = recipes.map((recipe) => {
    const result = recipe.result as { item: string; count: number };
    const charge = [...chargeOfRecipe(recipe)]
      .map(([item, count]) => fillText(text.part, { count: countText(count), name: name(item) }))
      .join(', ');
    return fillText(text.charge, {
      charge,
      result: fillText(text.part, { count: countText(result.count), name: name(result.item) }),
      ...clockParts(processDurationMs(recipe)),
    });
  });
  const firing = entity.process;
  const chamber = entity.pockets?.[spec.pocket] ?? [];
  const finished = recipes.some((recipe) => {
    const result = recipe.result as { item: string; count: number };
    return (
      chamber.every(({ item }) => item.type === result.item) &&
      chamber.reduce((sum, { item }) => sum + item.count, 0) === result.count
    );
  });
  const left = firing && Math.max(0, firing.doneAtGameMilliseconds - (inventory.foodClock() ?? 0));
  const idle = finished ? text.finished : undefined;
  const status = left === undefined ? idle : fillText(text.firing, clockParts(left));
  return {
    kind: 'meta',
    ...(status === undefined ? {} : { status }),
    lines,
    label: firing ? text.abort : text.fire,
    consequence: firing ? text.abortDetail : text.fireDetail,
    payload: { kind: 'furniture.process', entityUid: entity.uid, fire: !firing },
  };
};
