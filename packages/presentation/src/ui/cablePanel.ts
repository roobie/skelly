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
  readonly remote: (CableAction & { status: string }) | undefined;
}

export interface CablePanel {
  readonly lines: readonly CableLine[];
  readonly actions: readonly CableAction[];
}

/**
 * The cable panel of each powered piece in view: its cables and what the player can do with one there, pay out a
 * carried cable, connect the one being paid out, or take one up. A panel is absent for a piece without power, or with
 * no cable at it and none to work. What the player carries and pays out is read once, when the panels are made, so a
 * frame that draws many pieces walks the carried tree once.
 */
export const cablePanels = (
  power: SitePower | undefined,
  inventory: Inventory,
): ((entity: BlockEntity) => CablePanel | undefined) => {
  const { registry } = inventory;
  if (!power) {
    return () => undefined;
  }
  const { cable: text, powerControl, consumerSupply } = claimed(registry.ui, 'interface')!.screenText;
  const paying = power.payingOut();
  const carriedCable = paying
    ? undefined
    : [...inventory.carriedTree()].find(({ item }) => registry.items.get(item.type)?.cable)?.item;
  const pieceName = (piece: BlockEntity) => registry.furniture.get(piece.type)!.name;
  return (entity) => {
    if (!registry.furniture.get(entity.type)?.power || entity.carried) {
      return;
    }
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
    const remoteSwitch = ({ item }: CableView): CableLine['remote'] => {
      const remote = power.remoteControl(entity, item.uid);
      if (!remote?.control.supply) {
        return undefined;
      }
      const { control, far } = remote;
      return {
        status: consumerSupply[remote.control.supply],
        label: control.enabled ? powerControl.off : powerControl.on,
        payload: {
          kind: 'cable.set',
          entityUid: entity.uid,
          itemUid: item.uid,
          farUid: far.uid,
          enabled: !control.enabled,
        },
        reason: inventory.entities.useRefusal(entity) ?? inventory.entities.useRefusal(far),
      };
    };
    const lines = power.cablesAt(entity).map((cable) => ({
      label: label(cable),
      remote: remoteSwitch(cable),
      takeUp: {
        label: text.takeUp,
        payload: { kind: 'cable.take-up', entityUid: entity.uid, itemUid: cable.item.uid } as const,
        reason: power.takeUpRefusal(entity, cable.item.uid),
      },
    }));
    const actions: CableAction[] = [];
    if (paying && paying.host !== entity) {
      actions.push({
        label: text.connect,
        payload: { kind: 'cable.connect', entityUid: entity.uid },
        reason: power.connectRefusal(entity),
      });
    }
    if (carriedCable) {
      actions.push({
        // Mid-sentence, the cable's name reads in lower case, as a refusal names an item.
        label: fillText(text.payOut, { item: registry.items.get(carriedCable.type)!.name.toLowerCase() }),
        payload: { kind: 'cable.pay-out', entityUid: entity.uid, itemUid: carriedCable.uid },
        reason: power.payOutRefusal(entity),
      });
    }
    return lines.length > 0 || actions.length > 0 ? { lines, actions } : undefined;
  };
};
