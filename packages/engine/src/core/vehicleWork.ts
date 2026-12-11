// Service work keeps item ownership in Inventory until its terminal atomic transfer.

import { coreMessage } from './coreText.ts';
import type { Inventory, Location, Target, VehicleTransfer } from './inventory.ts';
import type { VehicleWorkHooks } from './longAction.ts';
import type { VehicleWorkPlacement, VehicleWorkTarget } from './vehicleInstances.ts';

export interface VehicleWorkOptions {
  transfer: (request: VehicleTransfer) => string | undefined;
  /** Resolves the ordinary output owner when a removal completes. */
  output: () => Target;
  /** Available tool qualities are derived by the interaction/reach owner. */
  quality: (name: string) => number;
}

type WorkKind = 'install' | 'remove';
interface WorkTarget {
  placement: VehicleWorkPlacement;
  vehicleId: number;
  fittingId: string;
  itemUid: number;
}

const sourceRefusal = (
  inventory: Inventory,
  kind: WorkKind,
  { vehicleId, fittingId, itemUid }: WorkTarget,
): string | undefined => {
  const item = inventory.itemByUid(itemUid);
  const location = item && inventory.locate(item);
  if (!(item && location) || (kind === 'install' && location.kind === 'vehicle')) {
    return coreMessage(inventory.registry, 'gone');
  }
  const held = kind === 'install' ? inventory.fittingSourceRefusal(item) : undefined;
  if (held) {
    return held;
  }
  // Refused before work starts as well as at the transfer, so no work time is spent on a part that can't come off.
  if (
    kind === 'remove' &&
    inventory.vehicles.get(vehicleId)?.fittings.some(({ supportedBy }) => supportedBy.includes(fittingId))
  ) {
    return coreMessage(inventory.registry, 'partSupportsOthers');
  }
  if (kind === 'install' && !reachableSource(inventory, location)) {
    return coreMessage(inventory.registry, 'tooFar');
  }
  return undefined;
};

const reachableSource = (inventory: Inventory, location: Location): boolean => {
  switch (location.kind) {
    case 'hand':
    case 'worn':
      return true;
    case 'pocket': {
      const owner = inventory.locate(location.owner);
      return owner !== undefined && reachableSource(inventory, owner);
    }
    case 'pile':
      return inventory.canReach(location.pile.pos);
    case 'furniture':
      return inventory.canReachEntity(location.entity);
    case 'vehicle':
      return inventory.canReachVehicle(location.vehicleId);
    case 'bodyWorn':
    case 'bodyCarry': {
      const body = inventory.deadBodies.get(location.bodyId);
      return body?.searched === true && inventory.canReachDeadBody(body);
    }
    case 'face':
    case 'actorWorn':
    case 'actorCarry':
    case 'buried':
    case 'pendingPile':
    case 'slot':
    case 'work':
    case 'pieceWork':
    case 'housing':
    case 'cable':
      return false;
    default: {
      const unhandled: never = location;
      throw new Error(`Unknown item location ${JSON.stringify(unhandled)}`);
    }
  }
};

/** Why the selected site cannot take or give up this exact part, before tools are considered. */
const siteRefusal = (
  inventory: Inventory,
  { vehicleId, fittingId, itemUid, placement }: WorkTarget,
): string | undefined => {
  const refusal = inventory.vehiclePlacementRefusal(vehicleId, { ...placement, id: fittingId }, itemUid);
  if (refusal) {
    return refusal;
  }
  return inventory.canReachVehicle(vehicleId) ? undefined : coreMessage(inventory.registry, 'tooFar');
};

const serviceRefusal = (inventory: Inventory, options: VehicleWorkOptions, target: WorkTarget): string | undefined => {
  const refusal = siteRefusal(inventory, target);
  if (refusal) {
    return refusal;
  }
  const service = inventory.vehiclePlacementService(
    target.vehicleId,
    { ...target.placement, id: target.fittingId },
    target.itemUid,
  )!;
  const missing = Object.entries(service.qualities).find(([quality, level]) => options.quality(quality) < level);
  return missing ? coreMessage(inventory.registry, 'toolNotInReach', { quality: missing[0] }) : undefined;
};

/**
 * Native long-action hooks for one selected vehicle service operation. The descriptor itself
 * contains no output object or closure; see `longAction.ts`, `VehicleWorkHooks`.
 */
export const vehicleWorkHooks = (inventory: Inventory, options: VehicleWorkOptions): VehicleWorkHooks => {
  const validate = (kind: WorkKind, vehicleId: number, placement: VehicleWorkTarget, itemUid: number) => {
    const target = { vehicleId, fittingId: placement.id, itemUid, placement };
    return serviceRefusal(inventory, options, target) ?? sourceRefusal(inventory, kind, target);
  };
  return {
    validate,
    finish: (kind, vehicleId, placement, itemUid) =>
      validate(kind, vehicleId, placement, itemUid) ??
      options.transfer({
        kind,
        vehicleId,
        fittingId: placement.id,
        itemUid,
        placement,
        ...(kind === 'remove' ? { output: options.output() } : {}),
      }),
  };
};
