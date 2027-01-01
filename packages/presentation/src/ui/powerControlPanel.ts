import type { ReplayActionPayload } from '@skelly/engine/input';
import { claimed, type Inventory } from '@skelly/engine/inventory';
import { countText, fillText } from '@skelly/engine/text';
import type { BlockEntity, SitePower } from '@skelly/engine/world';

export interface PowerControlPanel {
  /** Meta: an opened appliance surface keeps its switch inspectable without replacing container interaction. */
  readonly kind: 'meta';
  /**
   * What the consumer receives, or why it receives nothing, apart from the switch the button shows. Absent where the
   * piece's own panel owns its status, as a charger's does, so its surface reads one status.
   */
  readonly status?: string;
  /** What the status means for what the piece holds, on hover or focus. */
  readonly detail?: string;
  /** Plain lines shown under the status. */
  readonly lines?: readonly string[];
  /** What pressing the button costs, on the button's own hover, focus and description. */
  readonly consequence?: string;
  /** A second control of the same piece, drawn first: the fire a fed processor runs on. */
  readonly fire?: PowerControlPanel | undefined;
  /** The button, absent where pressing it could do nothing: both or neither. */
  readonly label?: string;
  readonly payload?: ReplayActionPayload;
}

/** An opened consumer's switch and supply; sources and switches are worked in the world instead. */
export const powerControlPanel = (
  entity: BlockEntity,
  power: SitePower | undefined,
  inventory: Inventory,
): PowerControlPanel | undefined => {
  const control = power?.control(entity);
  if (!(entity.searched && control?.supply)) {
    return undefined;
  }
  const { powerControl, consumerSupply, coldStore } = claimed(inventory.registry.ui, 'interface')!.screenText;
  const def = inventory.registry.furniture.get(entity.type);
  const ownStatus = def?.charger !== undefined;
  return {
    kind: 'meta',
    ...(ownStatus ? {} : { status: consumerSupply[control.supply] }),
    ...(def?.coldFoodRate === undefined
      ? {}
      : { detail: fillText(coldStore.detail, { percent: countText(def.coldFoodRate * 100) }) }),
    label: control.enabled ? powerControl.off : powerControl.on,
    payload: { kind: 'power.set', entityUid: entity.uid, enabled: !control.enabled },
  };
};
