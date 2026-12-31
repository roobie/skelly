import { claimed, fuelLeftGameMilliseconds, type Inventory } from '@skelly/engine/inventory';
import { countText, fillText } from '@skelly/engine/text';
import type { BlockEntity } from '@skelly/engine/world';
import type { PowerControlPanel } from './powerControlPanel.ts';

const fireText = (inventory: Inventory) => claimed(inventory.registry.ui, 'interface')!.screenText.fire;

const fuelLeft = (entity: BlockEntity, inventory: Inventory): number => {
  const at = inventory.foodClock();
  return at === undefined ? 0 : fuelLeftGameMilliseconds(inventory, entity, at);
};

/** A heat source's state in the world, where its fuel is only roughly known. */
export const fireHint = (entity: BlockEntity, inventory: Inventory): string | undefined => {
  if (!inventory.entities.defOf(entity).heatSource) {
    return undefined;
  }
  const text = fireText(inventory);
  const minutes = countText(Math.ceil(fuelLeft(entity, inventory) / 60_000));
  if (entity.fire?.lit) {
    return fillText(text.lit, { minutes });
  }
  return minutes === countText(0) ? text.out : fillText(text.outFuelled, { minutes });
};

/** An opened heat source's state, timed exactly, and its Light or Put out. */
export const fireControlPanel = (entity: BlockEntity, inventory: Inventory): PowerControlPanel | undefined => {
  if (!(entity.searched && inventory.entities.defOf(entity).heatSource)) {
    return undefined;
  }
  const text = fireText(inventory);
  const lit = entity.fire?.lit === true;
  const left = fuelLeft(entity, inventory);
  const seconds = Math.ceil(left / 1000);
  const time = { minutes: countText(Math.floor(seconds / 60)), seconds: countText(seconds % 60) };
  const out = left === 0 ? text.out : fillText(text.outExact, time);
  return {
    kind: 'meta',
    status: lit ? fillText(text.litExact, time) : out,
    label: lit ? text.putOut : text.light,
    payload: { kind: 'furniture.fire', entityUid: entity.uid, lit: !lit },
  };
};
