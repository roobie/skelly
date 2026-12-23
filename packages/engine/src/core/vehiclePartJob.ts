// The vehicle side of part service (`packages/deadvox/docs/holdout.md`, "Supplies and progression"): the vehicle hosts
// the job, and its site or the add-on's part says what fits and what the work takes.
import { actionText } from './actionText.ts';
import { claimed } from './capabilities.ts';
import type { Character } from './character.ts';
import { coreMessage } from './coreText.ts';
import { equipmentRefusal, toolSkillStatus } from './crafting.ts';
import type { Inventory, VehicleTransfer } from './inventory.ts';
import type { Item } from './items.ts';
import { type PartHosts, type PartJob, type PlannedVehicleSite, startSpareRefusal } from './partService.ts';
import type { ReachSnapshot } from './reach.ts';

/** Why the vehicle itself can't take the work now: it stands, the hands are free for it and it is in reach. */
const vehicleRefusal = (
  inventory: Inventory,
  { site, spare }: PartJob<PlannedVehicleSite>,
  work: Item | undefined,
): string | undefined => {
  const { registry, vehicles } = inventory;
  const vehicle = vehicles.get(site.vehicleId);
  if (!vehicle) {
    return coreMessage(registry, 'gone');
  }
  if (!vehicles.stands(site.vehicleId)) {
    return actionText(registry).vehicleParts.stillMoving;
  }
  if (!inventory.handsFreeBut(spare)) {
    return claimed(registry.ui, 'interface')!.furnitureMoveMessages.handsFull;
  }
  // One job per vehicle: before Start none, and once begun its own.
  if (vehicle.work !== work) {
    return coreMessage(registry, 'workUnfinished');
  }
  return inventory.canReachVehicle(site.vehicleId) ? undefined : coreMessage(registry, 'tooFar');
};

/** The part the job moves: a fit's spare, held by the job once begun, or what a removal's site still has fitted. */
const movedPart = (
  inventory: Inventory,
  { site, operation, spare }: PartJob<PlannedVehicleSite>,
  work: Item | undefined,
): Item | undefined => {
  if (operation === 'remove') {
    return inventory.vehicles.get(site.vehicleId)?.fittings.find(({ id }) => id === site.target.id)?.item;
  }
  return work ? work.work?.components[0] : spare;
};

/** Why a part job on a vehicle can't run now, at Start, at each resume and at completion alike. */
const partServiceRefusal = (
  inventory: Inventory,
  job: PartJob<PlannedVehicleSite>,
  context: { snapshot: ReachSnapshot; character: Character; work?: Item },
): string | undefined => {
  const { registry, vehicles } = inventory;
  const { vehicleId, target } = job.site;
  const blocked = vehicleRefusal(inventory, job, context.work);
  if (blocked) {
    return blocked;
  }
  const { fittings } = vehicles.get(vehicleId)!;
  const fitted = fittings.find(({ id }) => id === target.id);
  if (job.operation === 'remove' ? fitted?.item.type !== job.part : fitted !== undefined) {
    return coreMessage(registry, 'gone');
  }
  if (job.operation === 'remove' && fittings.some(({ supportedBy }) => supportedBy.includes(target.id))) {
    return coreMessage(registry, 'partSupportsOthers');
  }
  if (job.operation === 'fit' && !context.work) {
    const held = startSpareRefusal(inventory, job, context.snapshot);
    if (held) {
      return held;
    }
  }
  const item = movedPart(inventory, job, context.work);
  if (!item) {
    return coreMessage(registry, 'gone');
  }
  const placement = inventory.vehiclePlacementRefusal(vehicleId, target, item.uid);
  if (placement) {
    return placement;
  }
  const { qualities } = inventory.vehiclePlacementService(vehicleId, target, item.uid)!;
  const status = toolSkillStatus({ skills: {}, qualities: { ...qualities } }, context.snapshot, context.character);
  return equipmentRefusal(registry, status)?.reason;
};

/**
 * The vehicle host. `transfer` moves the part for the player, settling what a removal disturbs
 * (`vehicleRemoval.ts`, `completeVehicleRemoval`).
 */
export const vehiclePartHosts = (
  inventory: Inventory,
  transfer: (request: VehicleTransfer) => string | undefined,
): PartHosts<PlannedVehicleSite> => ({
  takes: ({ vehicleId }) => {
    const vehicle = inventory.vehicles.get(vehicleId);
    return Boolean(
      vehicle && !vehicle.work && inventory.vehicles.stands(vehicleId) && inventory.canReachVehicle(vehicleId),
    );
  },
  hold: ({ vehicleId }, work) => inventory.vehicles.hostWork(vehicleId, work),
  hosted: (work, { site, operation, part }) => {
    const at = inventory.locate(work);
    return at?.kind === 'vehicleWork' && site.kind === 'vehicle'
      ? { site: { ...site, vehicleId: at.vehicleId }, operation, part }
      : undefined;
  },
  refusal: (job, context) => partServiceRefusal(inventory, job, context),
  finish: (work, { site, operation, components }, feet) => {
    const at = inventory.locate(work);
    if (!(at?.kind === 'vehicleWork' && site.kind === 'vehicle')) {
      throw new Error('A vehicle part job lives on its vehicle');
    }
    const { vehicleId } = at;
    const { id: fittingId, ...placement } = site.target;
    const item =
      operation === 'fit'
        ? components[0]
        : inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)?.item;
    const move = { vehicleId, fittingId, placement, workUid: work.uid };
    const refusal = item
      ? transfer(
          operation === 'fit'
            ? { ...move, kind: 'install', itemUid: item.uid }
            : { ...move, kind: 'remove', itemUid: item.uid, output: { kind: 'pile', pos: feet } },
        )
      : coreMessage(inventory.registry, 'gone');
    if (refusal) {
      throw new Error(refusal);
    }
  },
});
