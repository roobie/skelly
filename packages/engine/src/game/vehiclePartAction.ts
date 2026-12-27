import type { ModelBox } from '@skelly/thing-core/schema';
import { actionText } from '../core/actionText.ts';
import { bodyInTheWay } from '../core/blockEntities.ts';
import { boxWithin, type ConvexPiece, type TurnedBox } from '../core/convexQuery.ts';
import type { Vec3 } from '../core/coords.ts';
import type { HandlingQueue, JobValue } from '../core/handling.ts';
import type { Inventory } from '../core/inventory.ts';
import { bodyOverlapsPieces } from '../core/physics.ts';
import type { SolidAt } from '../core/raycast.ts';
import type { VehicleInstances } from '../core/vehicleInstances.ts';
import { type VehicleOpeningPlan, vehicleOpeningPlan } from '../core/vehicleOpening.ts';
import type { VehicleParts } from '../core/vehicleParts.ts';
import { type Swing, vehiclePartHullsAt, vehiclePartSweep } from '../core/vehicleProjection.ts';
import { type DoorActionOptions, heardSwing } from './doorAction.ts';
import type { SeatDoorway } from './playerSeat.ts';

export const VEHICLE_PART_ACTION = 'vehicle.part';

/** A part's handling as its job carries it: worked from the seat through `doorway`, or as any part in reach is. */
export const vehiclePartJob = (vehicleId: number, fittingId: string, doorway?: SeatDoorway) => ({
  vehicleId,
  fittingId,
  ...(doorway && { doorway: { seat: doorway.seat, owner: doorway.owner, opening: doorway.opening } }),
});

/** The doorway a job was queued from, or none for one that was not queued from a seat. */
const doorwayOfJob = (vehicleId: number, value: JobValue | undefined): SeatDoorway | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const { seat, owner, opening } = (value ?? {}) as Partial<Record<'seat' | 'owner' | 'opening', JobValue>>;
  if (typeof seat !== 'string' || typeof owner !== 'string' || typeof opening !== 'string') {
    throw new Error('Invalid vehicle part doorway');
  }
  return { vehicleId, seat, owner, opening };
};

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
  /** What a swing meets: terrain, walls and furniture, whole cells in blocks... */
  readonly solid: SolidAt;
  /** ...and whether a piece in metres comes within `margin` of a piece of any vehicle but the one whose part swings. */
  readonly otherBuildOverlaps: (piece: ConvexPiece, exceptVehicleId: number, margin: number) => boolean;
  /** The parts that shut a doorway of the occupied seat, or none where the player no longer sits to work it. */
  readonly seatClosures: (at: SeatDoorway) => readonly string[] | undefined;
}

/** Whether a piece in metres strictly overlaps a solid cell, in blocks of `blockSize`, or comes within `margin` of it. */
const touchesSolid = (piece: ConvexPiece, solid: SolidAt, blockSize: number, margin: number): boolean => {
  const low = piece.bounds.min.map((value) => (value - margin) / blockSize);
  const high = piece.bounds.max.map((value) => (value + margin) / blockSize);
  for (let x = Math.floor(low[0]!); x < Math.ceil(high[0]!); x++) {
    for (let y = Math.floor(low[1]!); y < Math.ceil(high[1]!); y++) {
      for (let z = Math.floor(low[2]!); z < Math.ceil(high[2]!); z++) {
        const cell: TurnedBox = {
          centre: [x + 0.5, y + 0.5, z + 0.5].map((value) => value * blockSize) as Vec3,
          half: [blockSize / 2, blockSize / 2, blockSize / 2],
          yaw: 0,
        };
        if (solid(x, y, z) && boxWithin(cell, piece, margin)) {
          return true;
        }
      }
    }
  }
  return false;
};

/** The middle of a part's boxes in world metres, where it is heard. */
const centreOf = (boxes: readonly ModelBox[]): Vec3 =>
  [0, 1, 2].map(
    (axis) => (Math.min(...boxes.map(({ min }) => min[axis]!)) + Math.max(...boxes.map(({ max }) => max[axis]!))) / 2,
  ) as Vec3;

/** What decides whether a part can swing. */
export type VehiclePartWorld = Pick<
  VehiclePartActionOptions,
  'inventory' | 'blockSize' | 'solid' | 'otherBuildOverlaps' | 'seatClosures' | 'player' | 'others'
>;

type VehiclePartVerdict =
  | Extract<VehicleOpeningPlan, { readonly ok: true }>
  | { readonly ok: false; readonly reason: string; readonly struck: boolean };

/**
 * Whether the part can be opened or shut as things stand, or why not; `struck` when something is where it would go.
 * The one answer the operation acts on. Opening sweeps the swing and refuses on anything it meets; shutting refuses
 * while a body stands where the shut part goes, as a building's door does. Handling queued from a seat through
 * `doorway` holds only while the player still sits there and the part still shuts that doorway.
 */
export const judgeVehiclePart = (
  { inventory, blockSize, solid, otherBuildOverlaps, seatClosures, player, others }: VehiclePartWorld,
  vehicleId: number,
  fittingId: string,
  doorway?: SeatDoorway,
): VehiclePartVerdict => {
  const plan = vehicleOpeningPlan(inventory, vehicleId, fittingId);
  if (!plan.ok) {
    return { ...plan, struck: false };
  }
  const { registry, vehicles } = inventory;
  if (doorway && !seatClosures(doorway)?.includes(fittingId)) {
    return { ok: false, reason: actionText(registry).common.gone, struck: false };
  }
  // What a part is solid with is its pieces, the swing's as the shut part's, as for every body that meets them.
  const part = { vehicleId, fittingId };
  const shut = (): Swing => {
    const pieces = vehiclePartHullsAt(registry, vehicles, blockSize, { ...part, clock: 0 });
    return (meets) => pieces.some((piece) => meets(piece, 0));
  };
  const goes = plan.opening ? vehiclePartSweep(registry, vehicles, blockSize, part) : shut();
  const body = bodyInTheWay(
    (standing) => goes((piece, margin) => bodyOverlapsPieces(standing, [piece], blockSize, margin)),
    player(),
    others(),
  );
  const met =
    plan.opening &&
    goes(
      (piece, margin) => touchesSolid(piece, solid, blockSize, margin) || otherBuildOverlaps(piece, vehicleId, margin),
    );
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
    const verdict = judgeVehiclePart(options, vehicleId, fittingId, doorwayOfJob(vehicleId, params.doorway));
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
