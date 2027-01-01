// Which vessels fill from liquid in the terrain, and what one step of filling admits into one.

import type { Registry } from './content.ts';
import { coreMessage } from './coreText.ts';
import type { Inventory } from './inventory.ts';
import { defOf, type Item } from './items.ts';
import { type LiquidTransferRefusal, planLiquidReceive, vesselAccepts } from './liquids.ts';
import { primaryActionForItemType } from './primaryAction.ts';

/** A vessel that pours and whose hand use nothing else claims. */
export const isTerrainReceiver = (registry: Registry, itemType: string): boolean =>
  registry.items.get(itemType)?.vessel?.pour !== undefined && primaryActionForItemType(registry, itemType) === 'none';

/** Whether a vessel of this type can ever be filled with `liquid` from the terrain. */
export const fillsWith = (registry: Registry, itemType: string, liquid: string): boolean => {
  const vessel = registry.items.get(itemType)?.vessel;
  return Boolean(vessel && isTerrainReceiver(registry, itemType) && vesselAccepts(vessel, liquid));
};

export type TerrainFillStep =
  | { readonly ok: false; readonly refusal: string }
  | { readonly ok: true; readonly volumeMicrolitres: number; readonly durationSimSeconds: number };

const receiveRefusal = (registry: Registry, item: Item, liquid: string, reason: LiquidTransferRefusal): string => {
  if (reason === 'unserviceable') {
    return coreMessage(registry, item.on ? 'stillLit' : 'broken');
  }
  if (reason === 'incompatible-liquid') {
    // A vessel that takes the liquid refuses it only for what it already holds.
    return vesselAccepts(defOf(registry, item.type).vessel!, liquid)
      ? coreMessage(registry, 'liquidMixed')
      : coreMessage(registry, 'liquidWrongKind', { liquid: registry.liquids.get(liquid)!.name.toLowerCase() });
  }
  return coreMessage(registry, 'liquidTransferRefused');
};

/** The next step of filling `item`: one increment, or what room or `limitMicrolitres` leaves of it. */
export const planTerrainFill = (
  inventory: Inventory,
  item: Item,
  liquid: string,
  limitMicrolitres?: number,
): TerrainFillStep => {
  const { registry } = inventory;
  if (item.count !== 1 || !isTerrainReceiver(registry, item.type)) {
    return { ok: false, refusal: coreMessage(registry, 'liquidTransferRefused') };
  }
  const { incrementMicrolitres, microlitresPerSimSecond } = defOf(registry, item.type).vessel!.pour!;
  const asked = Math.min(incrementMicrolitres, limitMicrolitres ?? incrementMicrolitres);
  const plan = planLiquidReceive(registry, item, liquid, asked);
  if (!plan.ok) {
    return { ok: false, refusal: receiveRefusal(registry, item, liquid, plan.reason) };
  }
  if (plan.accepted === 0) {
    return { ok: false, refusal: coreMessage(registry, 'liquidReceiverFull') };
  }
  const receipt = inventory.planLiquidReceipts([{ liquid, volumeMicrolitres: plan.accepted }], {
    receivers: [{ liquid, uid: item.uid }],
  });
  return receipt.ok
    ? { ok: true, volumeMicrolitres: plan.accepted, durationSimSeconds: plan.accepted / microlitresPerSimSecond }
    : { ok: false, refusal: coreMessage(registry, 'liquidTransferRefused') };
};
