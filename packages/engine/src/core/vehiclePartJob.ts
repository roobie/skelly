// The vehicle side of part service (`packages/deadvox/docs/holdout.md`, "Supplies and progression"): the vehicle hosts
// the job, and its site or the add-on's part says what fits and what the work takes.
import type { ModelBox } from '@skelly/thing-core/schema';
import { actionText } from './actionText.ts';
import { claimed } from './capabilities.ts';
import { roomBoxes, sizedAs } from './cargoSpace.ts';
import type { Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import { equipmentRefusal, toolSkillStatus } from './crafting.ts';
import type { Inventory, VehicleTransfer } from './inventory.ts';
import type { Item } from './items.ts';
import {
  type PartHosts,
  type PartJob,
  type PartJobContext,
  type PlannedVehicleSite,
  startSpareRefusal,
} from './partService.ts';
import { needsLiftingGear, placeFitting } from './vehicleBlueprint.ts';
import { copyVehicleWorkPlacement, shutBehind, siteWiring, type VehicleInstance } from './vehicleInstances.ts';
import type { Settling } from './vehicleSettling.ts';

/** How a job that leaves build `vehicleId` with `after` for fittings moves it (`vehicleSettling.ts`, `planSettling`). */
export type SettleJob = (vehicleId: number, after: VehicleInstance['fittings'], ending?: boolean) => Settling;
/** The refusal for a body standing in `boxes` of build `vehicleId` (`vehicleSettling.ts`, `somebodyInRoom`). */
export type OccupiedRoom = (vehicleId: number, boxes: readonly ModelBox[]) => string | undefined;

/** The fittings the job leaves the build with. */
const fittingsAfter = (
  inventory: Inventory,
  { site, operation }: Pick<PartJob<PlannedVehicleSite>, 'site' | 'operation'>,
  item: Item,
): VehicleInstance['fittings'] => {
  const vehicle = inventory.vehicles.get(site.vehicleId)!;
  const { id, ...placement } = site.target;
  if (operation === 'remove') {
    return vehicle.fittings.filter((fitting) => fitting.id !== id);
  }
  const wired = vehicle.sites.find((entry) => entry.id === id);
  return [
    ...vehicle.fittings,
    {
      id,
      ...copyVehicleWorkPlacement(placement),
      ...(wired ? siteWiring(wired) : {}),
      item: sizedAs(item, placement.cargo),
    },
  ];
};

/** Why the room a fit marks out is taken: a part with no size of its own has collision, which settling answers for. */
const roomRefusal = (
  { registry }: Inventory,
  { vehicleId, target }: PlannedVehicleSite,
  part: string,
  occupied: OccupiedRoom | undefined,
): string | undefined => {
  const { cargo } = target;
  return cargo && occupied?.(vehicleId, roomBoxes(placeFitting(registry, { ...target, part, cargo })));
};

/** Why the vehicle itself can't take the work now: it stands, the hands are free for it and it is in reach. */
const vehicleRefusal = (
  inventory: Inventory,
  { site, spare, part }: PartJob<PlannedVehicleSite>,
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
  const reached = inventory.jobSiteReach(site.vehicleId, site.target, part);
  return reached === 'reached' ? undefined : coreMessage(registry, reached === 'shut' ? 'shutAway' : 'tooFar');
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

/** Why the site does not hold what the job expects there, or what rests on it keeps it on. */
const siteRefusal = (inventory: Inventory, job: PartJob<PlannedVehicleSite>): string | undefined => {
  const { registry, vehicles } = inventory;
  const { vehicleId, target } = job.site;
  const { fittings } = vehicles.get(vehicleId)!;
  const fitted = fittings.find(({ id }) => id === target.id);
  if (job.operation === 'remove' ? fitted?.item.type !== job.part : fitted !== undefined) {
    return coreMessage(registry, 'gone');
  }
  // Only a fit marks out a size; a held removal that named one could not be loaded again.
  if (job.operation === 'remove' && target.cargo) {
    return coreMessage(registry, 'partDoesNotFit');
  }
  return job.operation === 'remove' && fittings.some(({ supportedBy }) => supportedBy.includes(target.id))
    ? coreMessage(registry, 'partSupportsOthers')
    : undefined;
};

/** Why a shut cover keeps the site out of reach. An empty site is no fitting, so the build's own site says what lies over it. */
const coverRefusal = (inventory: Inventory, { site }: PartJob<PlannedVehicleSite>): string | undefined => {
  const vehicle = inventory.vehicles.get(site.vehicleId)!;
  const behind = vehicle.sites.find(({ id }) => id === site.target.id)?.behind;
  return shutBehind(vehicle, behind) ? coreMessage(inventory.registry, 'shutAway') : undefined;
};

const ofRunningEngine: ReadonlySet<string> = new Set(['power', 'engine_accessory', 'exhaust']);

/**
 * Why nothing the player clears away would help: the engine turns the part, or hands cannot lift it. Said before what
 * rests on the place or covers it.
 */
const handsOffRefusal = (
  { registry, vehicles }: Inventory,
  { vehicleId, target }: PlannedVehicleSite,
  item: Item | undefined,
): string | undefined => {
  // A running engine is worked by its links, and by what bolts onto it or carries its fumes, which have none.
  const turning =
    vehicles.driven(vehicleId)?.powertrain?.running &&
    (vehicles.get(vehicleId)!.sites.some(({ id, drive }) => id === target.id && drive !== undefined) ||
      registry.items
        .get(item?.type ?? '')
        ?.vehicle?.capabilities.some((capability) => ofRunningEngine.has(capability)));
  if (turning) {
    return coreMessage(registry, 'engineRunning');
  }
  return item && needsLiftingGear(registry, item.type) ? coreMessage(registry, 'partNeedsLifting') : undefined;
};

/** Why a part job on a vehicle can't run now, at Start, at each resume and at completion alike. */
const partServiceRefusal = (
  inventory: Inventory,
  job: PartJob<PlannedVehicleSite>,
  context: PartJobContext,
  { settle, occupied }: { settle: SettleJob | undefined; occupied: OccupiedRoom | undefined },
): string | undefined => {
  const { registry } = inventory;
  const { vehicleId, target } = job.site;
  const unworkable = vehicleRefusal(inventory, job, context.work);
  if (unworkable) {
    return unworkable;
  }
  const item = movedPart(inventory, job, context.work);
  const blocked =
    handsOffRefusal(inventory, job.site, item) ?? siteRefusal(inventory, job) ?? coverRefusal(inventory, job);
  if (blocked) {
    return blocked;
  }
  if (job.operation === 'fit' && !context.work) {
    const held = startSpareRefusal(inventory, job, context.snapshot);
    if (held) {
      return held;
    }
  }
  if (!item) {
    return coreMessage(registry, 'gone');
  }
  const placement = inventory.vehiclePlacementRefusal(vehicleId, target, item.uid);
  if (placement) {
    return placement;
  }
  const { qualities } = inventory.vehicleAskedService(vehicleId, target, item.uid)!;
  const status = toolSkillStatus({ skills: {}, qualities: { ...qualities } }, context.snapshot, context.character);
  // Whether somebody is in the room and whether the car may move are asked before the job, at each resume and, by
  // `finish`, as it ends; a job under way is not held up by somebody passing.
  const unequipped = equipmentRefusal(registry, status)?.reason;
  if (unequipped || context.running) {
    return unequipped;
  }
  return (
    roomRefusal(inventory, job.site, item.type, occupied) ??
    (settle &&
      judgedOnce(context.judged, settle, vehicleId, {
        after: fittingsAfter(inventory, job, item),
        spare: job.operation === 'fit' ? pileOf(inventory, item) : undefined,
      }))
  );
};

/** The cell of the pile the item lies in; undefined when it lies in none. */
const pileOf = (inventory: Inventory, item: Item): Readonly<Vec3> | undefined => {
  const at = inventory.locate(item);
  return at?.kind === 'pile' ? at.pile.pos : undefined;
};

/**
 * The settling refusal, which parts of one type at one place share. A spare frees the room it lies in and may itself
 * be in the way, so where the answer may hang on that, spares in different piles are judged apart.
 */
const judgedOnce = (
  judged: PartJobContext['judged'],
  settle: SettleJob,
  vehicleId: number,
  { after, spare }: { after: Parameters<SettleJob>[1]; spare: Readonly<Vec3> | undefined },
): string | undefined => {
  if (!judged) {
    return settle(vehicleId, after).refusal;
  }
  const key = `${vehicleId} ${after.map(({ id, item }) => `${id}:${item.type}`).join()}`;
  const ofSpare = `${key} ${spare?.join() ?? ''}`;
  for (const at of [key, ofSpare]) {
    if (judged.has(at)) {
      return judged.get(at);
    }
  }
  const { refusal, laid } = settle(vehicleId, after);
  judged.set(laid ? ofSpare : key, refusal);
  return refusal;
};

/** The transfer that ends a part job: a fit, or with `output` a removal landing there. */
const partMove = (
  move: Omit<VehicleTransfer, 'kind' | 'output' | 'carried' | 'keepClear'>,
  moved: Settling | undefined,
  output: VehicleTransfer['output'],
): VehicleTransfer => {
  const moving = {
    ...move,
    ...(moved?.carried ? { carried: moved.carried } : {}),
    ...(moved?.keepClear ? { keepClear: moved.keepClear } : {}),
  };
  return output ? { ...moving, kind: 'remove', output } : { ...moving, kind: 'install' };
};

/**
 * The vehicle host. `transfer` moves the part for the player, laying what that disturbs
 * (`vehicleRemoval.ts`, `completeVehiclePart`). `settle` moves the car itself; with none, as in a world with no
 * ground to read, it stays where it is. `occupied` says who stands where a fit would mark out room.
 */
export const vehiclePartHosts = (
  inventory: Inventory,
  transfer: (request: VehicleTransfer) => string | undefined,
  settle?: SettleJob,
  occupied?: OccupiedRoom,
): PartHosts<PlannedVehicleSite> => ({
  takes: ({ vehicleId, target }, part) => {
    const vehicle = inventory.vehicles.get(vehicleId);
    return Boolean(
      vehicle &&
        !vehicle.work &&
        inventory.vehicles.stands(vehicleId) &&
        inventory.jobSiteReach(vehicleId, target, part) === 'reached',
    );
  },
  hold: ({ vehicleId }, work) => inventory.vehicles.hostWork(vehicleId, work),
  hosted: (work, { site, operation, part }) => {
    const at = inventory.locate(work);
    return at?.kind === 'vehicleWork' && site.kind === 'vehicle'
      ? { site: { ...site, vehicleId: at.vehicleId }, operation, part }
      : undefined;
  },
  refusal: (job, context) => partServiceRefusal(inventory, job, context, { settle, occupied }),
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
    if (!item) {
      throw new Error(coreMessage(inventory.registry, 'gone'));
    }
    const after = fittingsAfter(inventory, { site: { ...site, vehicleId }, operation }, item);
    const taken = roomRefusal(inventory, { ...site, vehicleId }, item.type, occupied);
    const moved = taken ? undefined : settle?.(vehicleId, after, true);
    const move = { vehicleId, fittingId, placement, workUid: work.uid, itemUid: item.uid };
    const refusal =
      taken ??
      moved?.refusal ??
      transfer(partMove(move, moved, operation === 'fit' ? undefined : { kind: 'pile', pos: feet }));
    if (refusal) {
      throw new Error(refusal);
    }
  },
});
