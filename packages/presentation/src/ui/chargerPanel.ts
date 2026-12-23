import type { FurnitureDef, ScreenText } from '@skelly/engine/content';
import type { ReplayActionPayload } from '@skelly/engine/input';
import { batteryCharge, chargerCells, claimed, type Item } from '@skelly/engine/inventory';
import type { ReachSnapshot } from '@skelly/engine/sim';
import { decimalText, fillText } from '@skelly/engine/text';
import type { BlockEntity, SitePower } from '@skelly/engine/world';

export interface ChargerPanel {
  /** Meta: an opened surface makes service and remaining powered work inspectable without a permanent HUD. */
  readonly kind: 'meta';
  readonly status: string;
  readonly remaining?: string;
  readonly actions: readonly { label: string; payload: ReplayActionPayload }[];
}

const loadActions = (
  entity: BlockEntity,
  def: FurnitureDef,
  reach: ReachSnapshot,
  text: ScreenText['charger'],
): ChargerPanel['actions'] => {
  const { inventory } = reach.player;
  const cells = chargerCells(def);
  return reach.entries
    .filter(({ item }) => cells.includes(item.type))
    .map(({ item }) => ({
      label: fillText(text.load, { name: inventory.name(item) }),
      payload: {
        kind: 'inventory.move',
        itemUid: item.uid,
        count: 1,
        target: { kind: 'furniture', entityUid: entity.uid, pocket: def.charger!.pocket },
      },
    }));
};

/** A cell that cannot charge (a state that bypassed admission) can only be taken out. */
const cellActions = (
  entity: BlockEntity,
  cell: { item: Item; chargeable: boolean },
  reach: ReachSnapshot,
  text: ScreenText['charger'],
): ChargerPanel['actions'] => [
  ...(cell.chargeable
    ? [{ label: text.start, payload: { kind: 'charger.start', entityUid: entity.uid } } as const]
    : []),
  { label: text.collect, payload: { kind: 'inventory.to-hands', itemUid: cell.item.uid, feet: reach.feet } },
];

export const chargerPanel = (
  entity: BlockEntity,
  power: SitePower | undefined,
  reach: ReachSnapshot,
): ChargerPanel | undefined => {
  const id = power?.chargerId(entity);
  const { inventory } = reach.player;
  const def = inventory.entities.defOf(entity);
  const spec = def.charger;
  if (!(id && power?.chargers && spec && entity.searched)) {
    return undefined;
  }
  const supply = power.control(entity)?.supply;
  if (!supply) {
    return undefined;
  }
  const { charger: text, consumerSupply } = claimed(inventory.registry.ui, 'interface')!.screenText;
  const battery = entity.pockets?.[spec.pocket]?.[0]?.item;
  const active = entity.charging !== undefined;
  const charge = battery && batteryCharge(inventory.registry, battery);
  const full = charge !== undefined && charge.energy === charge.capacity;
  const remaining = power.chargers.remainingGameMilliseconds(id);
  let actions: ChargerPanel['actions'];
  if (active) {
    actions = [{ label: text.stop, payload: { kind: 'charger.stop', entityUid: entity.uid } }];
  } else if (battery) {
    actions = cellActions(entity, { item: battery, chargeable: charge !== undefined && !full }, reach, text);
  } else {
    actions = loadActions(entity, def, reach, text);
  }
  const supplied = { ...consumerSupply, powered: text.running, idle: text.idle };
  return {
    kind: 'meta',
    // A full cell waits to be collected, whatever the supply.
    status: full ? text.ready : supplied[supply],
    ...(active && remaining !== undefined
      ? { remaining: fillText(text.remaining, { gameSeconds: decimalText(remaining / 1000) }) }
      : {}),
    actions,
  };
};
