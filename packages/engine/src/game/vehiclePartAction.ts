import type { ModelBox } from '@skelly/thing-core/schema';
import { actionText } from '../core/actionText.ts';
import { bodyInTheWay } from '../core/blockEntities.ts';
import type { Vec3 } from '../core/coords.ts';
import type { HandlingQueue } from '../core/handling.ts';
import type { Inventory } from '../core/inventory.ts';
import { bodyOverlapsBlock } from '../core/physics.ts';
import type { VehicleInstances } from '../core/vehicleInstances.ts';
import { type VehicleOpeningPlan, vehicleOpeningPlan } from '../core/vehicleOpening.ts';
import type { VehicleParts } from '../core/vehicleParts.ts';
import { vehiclePartCellsAt, vehiclePartSwing } from '../core/vehicleProjection.ts';
import { type DoorActionOptions, heardSwing } from './doorAction.ts';

export const VEHICLE_PART_ACTION = 'vehicle.part';

/**
 * Whether the part is being opened or shut at sim second `time`: its handling is queued or under way, or it has
 * completed and the part is still swinging to where it is saved. Until then it is neither settled open nor settled
 * shut; the swing is the clock the drawing reads too.
 */
export const partOperating = (
  { queue, vehicles }: { queue: Pick<HandlingQueue, 'jobs'>; vehicles: Pick<VehicleInstances, 'swingingAt'> },
  vehicleId: number,
  fittingId: string,
  time: number,
): boolean =>
  vehicles.swingingAt(vehicleId, fittingId, time) ||
  queue.jobs.some(
    (job) =>
      job.kind === 'action' &&
      job.jobType === VEHICLE_PART_ACTION &&
      job.params.vehicleId === vehicleId &&
      job.params.fittingId === fittingId,
  );

export interface VehiclePartActionOptions extends Pick<DoorActionOptions, 'player' | 'others' | 'playWorldSound'> {
  readonly queue: HandlingQueue;
  readonly inventory: Inventory;
  readonly parts: Pick<VehicleParts, 'partsOf'>;
  readonly blockSize: number;
  /** What a swing meets: terrain, walls and furniture, and every vehicle but the one whose part swings. */
  readonly solidExceptVehicle: (vehicleId: number, x: number, y: number, z: number) => boolean;
}

/** The middle of a part's boxes in world metres, where it is heard. */
const centreOf = (boxes: readonly ModelBox[]): Vec3 =>
  [0, 1, 2].map(
    (axis) => (Math.min(...boxes.map(({ min }) => min[axis]!)) + Math.max(...boxes.map(({ max }) => max[axis]!))) / 2,
  ) as Vec3;

/** What decides whether a part can swing. */
export type VehiclePartWorld = Pick<
  VehiclePartActionOptions,
  'inventory' | 'blockSize' | 'solidExceptVehicle' | 'player' | 'others'
>;

type VehiclePartVerdict =
  | Extract<VehicleOpeningPlan, { readonly ok: true }>
  | { readonly ok: false; readonly reason: string; readonly struck: boolean };

/**
 * Whether the part can be opened or shut as things stand, or why not; `struck` when something is where it would go.
 * The one answer the operation acts on and a seated driver's choice of door asks. Opening sweeps the swing and refuses
 * on anything it meets; shutting refuses while a body stands where the shut part goes, as a building's door does.
 */
export const judgeVehiclePart = (
  { inventory, blockSize, solidExceptVehicle, player, others }: VehiclePartWorld,
  vehicleId: number,
  fittingId: string,
): VehiclePartVerdict => {
  const plan = vehicleOpeningPlan(inventory, vehicleId, fittingId);
  if (!plan.ok) {
    return { ...plan, struck: false };
  }
  const { registry, vehicles } = inventory;
  const cells = plan.opening
    ? vehiclePartSwing(registry, vehicles, blockSize, { vehicleId, fittingId })
    : vehiclePartCellsAt(registry, vehicles, blockSize, { vehicleId, fittingId, clock: 0 });
  const body = bodyInTheWay((standing) => cells.some((cell) => bodyOverlapsBlock(standing, cell)), player(), others());
  const met = plan.opening && cells.some(([x, y, z]) => solidExceptVehicle(vehicleId, x, y, z));
  const blocker = body ?? (met ? 'other' : undefined);
  return blocker ? { ok: false, reason: actionText(registry).vehicleParts.inTheWay[blocker], struck: true } : plan;
};

/**
 * Opens or shuts one vehicle part once its handling is done, judging it again, so a part that left, fell out of reach
 * or was blocked meanwhile refuses.
 */
export const registerVehiclePartAction = (options: VehiclePartActionOptions): void => {
  const { queue, inventory, parts, playWorldSound } = options;
  queue.registerAction(VEHICLE_PART_ACTION, (params) => {
    const { vehicleId, fittingId } = params;
    if (typeof vehicleId !== 'number' || !Number.isSafeInteger(vehicleId) || typeof fittingId !== 'string') {
      throw new Error('Invalid vehicle part target');
    }
    const verdict = judgeVehiclePart(options, vehicleId, fittingId);
    if (!(verdict.ok || verdict.struck)) {
      return verdict.reason;
    }
    // Heard where the part stands before it moves.
    const at = centreOf(parts.partsOf(vehicleId).find((part) => part.fittingId === fittingId)!.boxes);
    if (!verdict.ok) {
      return heardSwing(playWorldSound, at, { refusal: verdict.reason });
    }
    inventory.vehicles.swingOpen(
      inventory.registry,
      vehicleId,
      { fittingId, open: verdict.opening },
      inventory.simTimestamp(),
    );
    return heardSwing(playWorldSound, at, { sound: verdict.sound });
  });
};
