import type { ModelBox } from '@skelly/thing-core/schema';
import { actionText } from '../core/actionText.ts';
import { bodyInTheWay } from '../core/blockEntities.ts';
import { boxRelation, type ConvexPiece, type TurnedBox } from '../core/convexQuery.ts';
import type { Vec3 } from '../core/coords.ts';
import type { HandlingQueue } from '../core/handling.ts';
import type { Inventory } from '../core/inventory.ts';
import { bodyOverlapsPieces } from '../core/physics.ts';
import type { SolidAt } from '../core/raycast.ts';
import { vehicleOpeningPlan } from '../core/vehicleOpening.ts';
import type { VehicleParts } from '../core/vehicleParts.ts';
import { vehiclePartHullsAt, vehiclePartSwingHulls } from '../core/vehicleProjection.ts';
import { type DoorActionOptions, heardSwing } from './doorAction.ts';

export const VEHICLE_PART_ACTION = 'vehicle.part';

export interface VehiclePartActionOptions extends Pick<DoorActionOptions, 'player' | 'others' | 'playWorldSound'> {
  readonly queue: HandlingQueue;
  readonly inventory: Inventory;
  readonly parts: Pick<VehicleParts, 'partsOf'>;
  readonly blockSize: number;
  /** What a swing meets: terrain, walls and furniture, whole cells in blocks... */
  readonly solid: SolidAt;
  /** ...and whether a piece in metres overlaps a piece of any vehicle but the one whose part swings. */
  readonly otherBuildOverlaps: (piece: ConvexPiece, exceptVehicleId: number) => boolean;
}

/** Whether a piece in metres strictly overlaps a solid cell, in blocks of `blockSize`. */
const touchesSolid = (piece: ConvexPiece, solid: SolidAt, blockSize: number): boolean => {
  const [low, high] = [piece.bounds.min, piece.bounds.max].map((corner) => corner.map((value) => value / blockSize));
  for (let x = Math.floor(low![0]!); x < Math.ceil(high![0]!); x++) {
    for (let y = Math.floor(low![1]!); y < Math.ceil(high![1]!); y++) {
      for (let z = Math.floor(low![2]!); z < Math.ceil(high![2]!); z++) {
        const cell: TurnedBox = {
          centre: [x + 0.5, y + 0.5, z + 0.5].map((value) => value * blockSize) as Vec3,
          half: [blockSize / 2, blockSize / 2, blockSize / 2],
          yaw: 0,
        };
        if (solid(x, y, z) && boxRelation(cell, piece) === 'penetrating') {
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

/**
 * Opens or shuts one vehicle part once its handling is done, replanning it as the router did, so a part that left or
 * fell out of reach meanwhile refuses. Opening sweeps the swing and refuses on anything it meets; shutting refuses
 * while a body stands where the shut part goes, as a building's door does.
 */
export const registerVehiclePartAction = ({
  queue,
  inventory,
  parts,
  blockSize,
  solid,
  otherBuildOverlaps,
  player,
  others,
  playWorldSound,
}: VehiclePartActionOptions): void => {
  const inTheWay = (vehicleId: number, fittingId: string, opening: boolean): 'player' | 'other' | undefined => {
    const { registry, vehicles } = inventory;
    // What a part is solid with is its pieces, the swing's as the shut part's, as for every body that meets them.
    const part = { vehicleId, fittingId };
    const hulls = opening
      ? vehiclePartSwingHulls(registry, vehicles, blockSize, part)
      : vehiclePartHullsAt(registry, vehicles, blockSize, { ...part, clock: 0 });
    const body = bodyInTheWay((standing) => bodyOverlapsPieces(standing, hulls, blockSize), player(), others());
    const struck =
      opening && hulls.some((piece) => touchesSolid(piece, solid, blockSize) || otherBuildOverlaps(piece, vehicleId));
    return body ?? (struck ? 'other' : undefined);
  };
  queue.registerAction(VEHICLE_PART_ACTION, (params) => {
    const { vehicleId, fittingId } = params;
    if (typeof vehicleId !== 'number' || !Number.isSafeInteger(vehicleId) || typeof fittingId !== 'string') {
      throw new Error('Invalid vehicle part target');
    }
    const plan = vehicleOpeningPlan(inventory, vehicleId, fittingId);
    if (!plan.ok) {
      return plan.reason;
    }
    // Heard where the part stands before it moves.
    const at = centreOf(parts.partsOf(vehicleId).find((part) => part.fittingId === fittingId)!.boxes);
    const blocker = inTheWay(vehicleId, fittingId, plan.opening);
    if (blocker) {
      return heardSwing(playWorldSound, at, { refusal: actionText(inventory.registry).vehicleParts.inTheWay[blocker] });
    }
    inventory.vehicles.setOpen(inventory.registry, vehicleId, fittingId, plan.opening);
    return heardSwing(playWorldSound, at, { sound: plan.sound });
  });
};
