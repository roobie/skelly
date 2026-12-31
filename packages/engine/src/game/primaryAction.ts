// Item-driven hand-action dispatch (issue #27, BR ruling). Keep capability selection
// pure so hand bindings, unsupported items, and empty-hand fists are testable without the game loop.

import { dominantSide, offSide } from '../core/character.ts';
import type { HandSide, Inventory } from '../core/inventory.ts';
import { defOf, type Item, takesBothHands } from '../core/items.ts';
import { type PrimaryItemAction, primaryActionForItemType } from '../core/primaryAction.ts';
import { openingTargetForHand } from './canOpening.ts';
import { type MeleeReadinessInput, shouldEnterMeleeReady } from './melee.ts';

export type PrimaryActionSelection =
  | {
      kind:
        | 'cast'
        | 'melee'
        | 'light'
        | 'ignite'
        | 'firearm'
        | 'key'
        | 'bar'
        | 'cable'
        | 'remote'
        | 'unpack'
        | 'open-can'
        | 'sharpen'
        | 'continue-work'
        | 'pin'
        | 'read'
        | 'use'
        | 'magazine';
      hand: HandSide;
      item: Item;
    }
  | { kind: 'fists'; hand?: HandSide }
  | { kind: 'none'; item: Item }
  | { kind: 'noop' };

export interface PrimaryMeleeDispatch {
  readonly kind: 'swing';
  readonly hand?: HandSide;
}

/** The selected primary action dispatches a swing only from en-garde. */
export const primaryMeleeAction = (
  action: PrimaryActionSelection,
  readiness: MeleeReadinessInput,
): PrimaryMeleeDispatch | undefined =>
  (action.kind === 'melee' || action.kind === 'fists') && shouldEnterMeleeReady(readiness)
    ? { kind: 'swing', ...(action.hand === undefined ? {} : { hand: action.hand }) }
    : undefined;

export const ignitionTargetForHand = (inventory: Inventory, hand: HandSide): Item | undefined => {
  const otherHand: HandSide = hand === 'right' ? 'left' : 'right';
  const target = inventory.hands[otherHand];
  if (!target || target.on) {
    return undefined;
  }
  return defOf(inventory.registry, target.type).light?.burning?.ignition === 'firestarter' ? target : undefined;
};

const pairedAction = (
  own: PrimaryItemAction,
  inventory: Inventory,
  hand: HandSide,
  selectedAction?: string,
): PrimaryItemAction => {
  if (selectedAction === 'sharpen') {
    return 'sharpen';
  }
  if (selectedAction === 'continue-work') {
    return 'continue-work';
  }
  return selectedAction === 'open-can' || (own === 'none' && openingTargetForHand(inventory, hand)) ? 'open-can' : own;
};

/** Empty dominant fists alternate only with both hands free; a reserved support slot never punches. */
export const selectPrimaryAction = (
  inventory: Inventory,
  hand: HandSide = dominantSide(inventory.character),
  selectedAction?: string,
): PrimaryActionSelection => {
  const { registry, hands, character } = inventory;
  const item = hands[hand];
  if (!item) {
    if (hand !== dominantSide(character)) {
      return { kind: 'noop' };
    }
    const otherHeld = hands[offSide(character)];
    if (otherHeld && takesBothHands(registry, otherHeld)) {
      return { kind: 'noop' };
    }
    return otherHeld ? { kind: 'fists', hand } : { kind: 'fists' };
  }

  const own = primaryActionForItemType(registry, item.type);
  const kind = pairedAction(own, inventory, hand, selectedAction);
  if (kind === 'melee' && item.condition <= 0) {
    return { kind: 'none', item };
  }
  return kind === 'none' ? { kind: 'none', item } : { kind, hand, item };
};
