import type { ReplayActionPayload } from '@skelly/engine/input';
import { claimed, type Inventory } from '@skelly/engine/inventory';
import type { BlockEntity, SitePower } from '@skelly/engine/world';

export interface PowerControlPanel {
  /** Meta: an opened appliance surface keeps its switch inspectable without replacing container interaction. */
  readonly kind: 'meta';
  /**
   * What the consumer receives, or why it receives nothing, apart from the switch the button shows. Absent where the
   * piece's own panel owns its status, as a charger's does, so its surface reads one status.
   */
  readonly status?: string;
  readonly label: string;
  readonly payload: ReplayActionPayload;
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
  const { powerControl, consumerSupply } = claimed(inventory.registry.ui, 'interface')!.screenText;
  const ownStatus = inventory.registry.furniture.get(entity.type)?.charger !== undefined;
  return {
    kind: 'meta',
    ...(ownStatus ? {} : { status: consumerSupply[control.supply] }),
    label: control.enabled ? powerControl.off : powerControl.on,
    payload: { kind: 'power.set', entityUid: entity.uid, enabled: !control.enabled },
  };
};
