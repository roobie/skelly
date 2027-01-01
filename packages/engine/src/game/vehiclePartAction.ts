import type { ModelBox } from '@skelly/thing-core/schema';
import { actionText } from '../core/actionText.ts';
import { type BlockingBox, bodyInTheWay } from '../core/blockEntities.ts';
import { boxSource, type ConvexPiece, convexPiece } from '../core/convexQuery.ts';
import type { Vec3 } from '../core/coords.ts';
import type { HandlingQueue, JobValue } from '../core/handling.ts';
import type { Inventory } from '../core/inventory.ts';
import { type Body, bodyOverlapsPieces } from '../core/physics.ts';
import type { SlopeAt } from '../core/rampGround.ts';
import type { SolidAt } from '../core/raycast.ts';
import type { VehicleInstances } from '../core/vehicleInstances.ts';
import { rampPieces } from '../core/vehicleLie.ts';
import { mergeBoxes } from '../core/vehicleObstacles.ts';
import { type VehicleOpeningPlan, vehicleOpeningPlan } from '../core/vehicleOpening.ts';
import type { VehicleParts } from '../core/vehicleParts.ts';
import { vehiclePartHullsAt, vehiclePartSweep } from '../core/vehicleProjection.ts';
import { type DoorActionOptions, heardSwing } from './doorAction.ts';
import type { SeatDoorway } from './playerSeat.ts';
import type { VehicleMotion } from './vehicleMotion.ts';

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
  /** What a swing meets: terrain, walls and furniture, whole cells in blocks, */
  readonly solid: SolidAt;
  /** the ramps over them, */
  readonly slope: SlopeAt;
  /**
   * and what else stands within a box of world metres: the doors and sashes swung out of their cells, and every vehicle
   * but the one whose part swings.
   */
  readonly standingPieces: (bounds: ModelBox, exceptVehicleId: number) => readonly ConvexPiece[];
  /** The parts that shut a doorway of the occupied seat, or none where the player no longer sits to work it. */
  readonly seatClosures: (at: SeatDoorway) => readonly string[] | undefined;
  /** Makes the change once it is judged; see `VehicleMotion.swingOpening`. */
  readonly swing: VehicleMotion['swingOpening'];
}

/**
 * The ground, walls and furniture cells within a box of world metres, as solids: cells joined into as few boxes as
 * they make, so a wall is one face and not a row of seams a part could seem to be pressed into, and the ramps.
 */
const groundPieces = (
  { solid, slope, blockSize }: Pick<VehiclePartActionOptions, 'solid' | 'slope' | 'blockSize'>,
  { min, max }: ModelBox,
): ConvexPiece[] => {
  const [low, high] = [min.map((value) => value / blockSize), max.map((value) => value / blockSize)];
  const cells: BlockingBox[] = [];
  const ramps: ConvexPiece[] = [];
  for (let x = Math.floor(low[0]!); x < Math.ceil(high[0]!); x++) {
    for (let y = Math.floor(low[1]!); y < Math.ceil(high[1]!); y++) {
      for (let z = Math.floor(low[2]!); z < Math.ceil(high[2]!); z++) {
        if (solid(x, y, z)) {
          cells.push({ pos: [x, y, z], size: [1, 1, 1] });
        }
        const ramp = slope(x, y, z);
        if (ramp) {
          ramps.push(...rampPieces([x, y, z], ramp, blockSize));
        }
      }
    }
  }
  const boxes = mergeBoxes(cells).map(({ pos, size }) =>
    convexPiece(
      boxSource({
        min: pos.map((value) => value * blockSize) as Vec3,
        max: pos.map((value, axis) => (value + size[axis]!) * blockSize) as Vec3,
      }),
    ),
  );
  return [...boxes, ...ramps];
};

/** The middle of a part's boxes in world metres, where it is heard. */
const centreOf = (boxes: readonly ModelBox[]): Vec3 =>
  [0, 1, 2].map(
    (axis) => (Math.min(...boxes.map(({ min }) => min[axis]!)) + Math.max(...boxes.map(({ max }) => max[axis]!))) / 2,
  ) as Vec3;

/**
 * Whether a body stands where the part shuts, which is all that a body can refuse of shutting a parked car's part.
 * The part is looked at once, for however many bodies are asked after.
 */
export const shutPlaceHolds = (
  registry: Inventory['registry'],
  vehicles: VehicleInstances,
  blockSize: number,
  part: { readonly vehicleId: number; readonly fittingId: string },
): ((body: Body) => boolean) => {
  const pieces = vehiclePartHullsAt(registry, vehicles, blockSize, { ...part, clock: 0 });
  return (body) => bodyOverlapsPieces(body, pieces, blockSize);
};

/** What decides whether a part can swing. */
export type VehiclePartWorld = Pick<
  VehiclePartActionOptions,
  'inventory' | 'blockSize' | 'solid' | 'slope' | 'standingPieces' | 'seatClosures' | 'player' | 'others'
>;

type VehiclePartVerdict =
  | Extract<VehicleOpeningPlan, { readonly ok: true }>
  | { readonly ok: false; readonly reason: string; readonly struck: boolean };

/**
 * Whether the part can be opened or shut as things stand, or why not; `struck` when something is where it would go.
 * The one answer the operation acts on. The whole way between shut and open is looked along, either way: anything
 * solid the part would have to pass through refuses, and what it already rests against it may only draw off. A body
 * anywhere on the way refuses too, but for shutting a parked car's part, which only a body where it shuts refuses.
 * Handling queued from a seat through `doorway` holds only while the player still sits there and the part still shuts
 * that doorway, and only such handling works a car under way, judged where the car is now.
 */
export const judgeVehiclePart = (
  world: VehiclePartWorld,
  vehicleId: number,
  fittingId: string,
  doorway?: SeatDoorway,
): VehiclePartVerdict => {
  const { inventory, blockSize, standingPieces, seatClosures, player, others } = world;
  const ofSeat = doorway !== undefined && seatClosures(doorway)?.includes(fittingId) === true;
  const plan = vehicleOpeningPlan(inventory, vehicleId, fittingId, { onTheMove: ofSeat });
  if (!plan.ok) {
    return { ...plan, struck: false };
  }
  const { registry, vehicles } = inventory;
  if (doorway && !ofSeat) {
    return { ok: false, reason: actionText(registry).common.gone, struck: false };
  }
  // What a part is solid with is its pieces, as for every body that meets them.
  const sweep = vehiclePartSweep(registry, vehicles, blockSize, { vehicleId, fittingId });
  // A player who gets out lands against the open door or in its path, so shutting a parked part asks only where it shuts.
  const inTheWay =
    plan.opening || vehicles.carried(vehicleId)?.moving
      ? (standing: Body) => sweep.meets((piece, margin) => bodyOverlapsPieces(standing, [piece], blockSize, margin))
      : shutPlaceHolds(registry, vehicles, blockSize, { vehicleId, fittingId });
  const body = bodyInTheWay(inTheWay, player(), others());
  const blocker =
    body ??
    (sweep.passes([...groundPieces(world, sweep.bounds), ...standingPieces(sweep.bounds, vehicleId)], plan.opening)
      ? undefined
      : 'other');
  return blocker ? { ok: false, reason: actionText(registry).vehicleParts.inTheWay[blocker], struck: true } : plan;
};

/**
 * Opens or shuts one vehicle part once its handling is done, judging it again, so a part that left, fell out of reach
 * or was blocked meanwhile refuses.
 */
export const registerVehiclePartAction = (options: VehiclePartActionOptions): void => {
  const { queue, inventory, parts, playWorldSound, swing } = options;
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
    const refused = swing(vehicleId, { fittingId, open: verdict.opening }, inventory.simTimestamp());
    if (refused) {
      const { stillMoving, inTheWay } = actionText(inventory.registry).vehicleParts;
      const refusal = refused === 'inTheWay' ? inTheWay.other : stillMoving;
      return heardSwing(playWorldSound, at, { refusal });
    }
    return heardSwing(playWorldSound, at, { sound: verdict.sound });
  });
};
