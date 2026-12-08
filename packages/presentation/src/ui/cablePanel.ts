import type { ReplayActionPayload } from '@skelly/engine/input';
import { claimed, type Inventory } from '@skelly/engine/inventory';
import { fillText } from '@skelly/engine/text';
import type { BlockEntity, CableView, SitePower } from '@skelly/engine/world';

export interface CableAction {
  readonly label: string;
  readonly payload: ReplayActionPayload;
  /** Why the action is refused now, shown in its place. */
  readonly reason?: string | undefined;
}

export interface CableLine {
  readonly label: string;
  readonly takeUp: CableAction;
}

export interface CablePanel {
  readonly lines: readonly CableLine[];
  readonly actions: readonly CableAction[];
}

/**
 * A powered piece's cables and what the player can do with one there: pay out a carried cable, connect the one being
 * paid out, or take one up. Absent for a piece without power, or with no cable at it and none to work.
 */
export const cablePanel = (
  entity: BlockEntity,
  power: SitePower | undefined,
  inventory: Inventory,
): CablePanel | undefined => {
  const { registry } = inventory;
  if (!(power && registry.furniture.get(entity.type)?.power) || entity.carried) {
    return undefined;
  }
  const text = claimed(registry.ui, 'interface')!.screenText.cable;
  const pieceName = (piece: BlockEntity) => registry.furniture.get(piece.type)!.name;
  const label = ({ host, connected, other, live }: CableView): string => {
    if (!connected) {
      return text.paidOut;
    }
    const far = host === entity ? other : host;
    if (!far) {
      return text.loose;
    }
    return fillText(live ? text.to : text.short, { piece: pieceName(far) });
  };
  const lines = power.cablesAt(entity).map((cable) => ({
    label: label(cable),
    takeUp: {
      label: text.takeUp,
      payload: { kind: 'cable.take-up', entityUid: entity.uid, itemUid: cable.item.uid } as const,
    },
  }));
  const actions: CableAction[] = [];
  const paying = power.payingOut();
  if (paying && paying.host !== entity) {
    actions.push({
      label: text.connect,
      payload: { kind: 'cable.connect', entityUid: entity.uid },
      reason: power.connectRefusal(entity),
    });
  }
  const carried = inventory.carriedTree();
  const carriedCable = [...carried].find(({ item }) => registry.items.get(item.type)?.cable)?.item;
  if (carriedCable && !paying) {
    actions.push({
      // Mid-sentence, the cable's name reads in lower case, as a refusal names an item.
      label: fillText(text.payOut, { item: registry.items.get(carriedCable.type)!.name.toLowerCase() }),
      payload: { kind: 'cable.pay-out', entityUid: entity.uid, itemUid: carriedCable.uid },
      reason: power.payOutRefusal(entity),
    });
  }
  return lines.length > 0 || actions.length > 0 ? { lines, actions } : undefined;
};
