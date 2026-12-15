import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { VehicleInstances } from './vehicleInstances.ts';
import { applyPose, poseBox, type RigidPose } from './vehiclePose.ts';
import { buildFramePose, cellsOfBox, livePartBoxes, shutPartBoxes } from './vehicleProjection.ts';
import { hasOpeningWayIn, openingShapeOf, seatDoorOf, seatPlaceOf } from './vehicleSeat.ts';

/** How a body passes between a seat and the outside, in world metres and the build's frame where it stands now. */
export interface SeatRoute {
  /** The build the route belongs to. */
  readonly vehicleId: number;
  /** The fitting whose opening is passed; undefined for a seat in an open cab, which has none. */
  readonly opening: string | undefined;
  /** The opening's closed footprint in the vehicle frame, a point for a seat in the open: what the host must leave clear. */
  readonly footprint: ModelBox;
  /** The vehicle-frame horizontal axis along the opening. */
  readonly along: 0 | 2;
  /** The footprint in world metres, or none for a seat in the open: what the world must leave clear. */
  readonly passage: readonly ModelBox[];
  /** The middle of the opening, horizontal part first. */
  readonly centre: Readonly<Vec3>;
  /** The horizontal unit direction from the seat out through the opening. */
  readonly outward: Readonly<Vec3>;
  /** The horizontal unit direction along the opening. */
  readonly span: Readonly<Vec3>;
  /** Half the opening's length along `span`: how far from its middle a body may leave it. */
  readonly halfSpan: number;
}

/** Why a seat has no route: it is not there, or it is shut in with no opening to pass. */
export type NoRoute = 'noSeat' | 'noDoor';

/** Slack that keeps boxes touching along a face, or a footprint on a cell's edge, from counting as overlapping. */
const TOUCH_METRES = 1e-3;

/**
 * Whether `box` crosses the passage `opening` through its whole thickness, which a body passing through cannot go
 * round. A part that stands flush with the opening's skin, or a swung panel whose bounds only reach in at its hinge, is
 * not in the way.
 */
const crosses = (opening: ModelBox, box: ModelBox): boolean => {
  const overlap = (axis: number): number =>
    Math.min(opening.max[axis]!, box.max[axis]!) - Math.max(opening.min[axis]!, box.min[axis]!);
  const length = (axis: number): number => opening.max[axis]! - opening.min[axis]!;
  const thin = [1, 2].reduce((best, axis) => (length(axis) < length(best) ? axis : best), 0);
  return [0, 1, 2].every((axis) => overlap(axis) > TOUCH_METRES) && overlap(thin) >= length(thin) - TOUCH_METRES;
};

/** A direction of the vehicle frame turned into the world and flattened to the horizontal plane. */
const horizontal = ({ rotation: r }: RigidPose, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const [wx, wz] = [r[0] * x + r[1] * y + r[2] * z, r[6] * x + r[7] * y + r[8] * z];
  const length = Math.hypot(wx, wz);
  return [wx / length, 0, wz / length];
};

/**
 * How the seat `fittingId` of build `vehicleId` is passed to and from. The seat's own door gives the opening; its closed
 * footprint is the passage, wherever the door stands now, and the way out goes through it at the side the seat lies on.
 * A seat with no door of its own has none, however many other ways in the build has, and so has a seat with no fitting
 * left to go by. Only a build with no way in at all is open to its seats, which have the side they sit on as their way.
 */
export const seatRoute = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId }: { readonly vehicleId: number; readonly fittingId: string },
): SeatRoute | NoRoute => {
  const vehicle = vehicles.get(vehicleId);
  const seat = vehicle && seatPlaceOf(registry, vehicle, fittingId);
  if (!(vehicle && seat)) {
    return 'noSeat';
  }
  const frame = buildFramePose(vehicles, blockSize, vehicleId);
  const { hips } = seat;
  const opening = seatDoorOf(registry, vehicle, fittingId);
  const closed = (opening !== undefined && shutPartBoxes(registry, vehicle).get(opening)) || [];
  // A seat in the open has no footprint; its way is the point its hips rest at.
  const shape = openingShapeOf(closed) ?? { bounds: { min: hips, max: hips }, middle: hips, through: 0 as const };
  if (opening === undefined && hasOpeningWayIn(registry, vehicle)) {
    return 'noDoor';
  }
  const { bounds, middle, through } = shape;
  // A panel is passed through its thin way along the build's length or width; a hatch in the roof, or a body in the
  // open, is left by the side of the seat.
  const side = Math.sign(middle[through]! - hips[through]!) || Math.sign(hips[through]!) || 1;
  return {
    vehicleId,
    opening,
    footprint: bounds,
    along: through === 0 ? 2 : 0,
    passage: closed.length > 0 ? [poseBox(frame, bounds)] : [],
    centre: applyPose(frame, middle),
    outward: horizontal(frame, through === 0 ? [side, 0, 0] : [0, 0, side]),
    span: horizontal(frame, through === 0 ? [0, 0, 1] : [1, 0, 0]),
    halfSpan: (bounds.max[through === 0 ? 2 : 0]! - bounds.min[through === 0 ? 2 : 0]!) / 2,
  };
};

/** What the passage of a route is checked against besides the build: the world's solids, outside the build itself. */
interface PassageWorld {
  readonly route: SeatRoute;
  /** How wide the body is that passes, in metres. */
  readonly bodyMetres: number;
  readonly solidExceptVehicle: (vehicleId: number, x: number, y: number, z: number) => boolean;
}

/** Whether a box of a part stands where the same part has it with every part shut, so it is the build's own frame. */
const standsShut = (box: ModelBox, shut: readonly ModelBox[]): boolean =>
  shut.some((other) =>
    [0, 1, 2].every(
      (axis) =>
        Math.abs(other.min[axis]! - box.min[axis]!) < TOUCH_METRES &&
        Math.abs(other.max[axis]! - box.max[axis]!) < TOUCH_METRES,
    ),
  );

/**
 * Whether `boxes`, which stand in the footprint, leave no stretch along the opening a body `bodyMetres` wide can pass
 * by, or half the opening where that is narrower than the body: a hinge or latch at the rim is not what shuts it.
 */
const leavesNoGap = (
  { footprint, along }: Pick<SeatRoute, 'footprint' | 'along'>,
  boxes: readonly ModelBox[],
  bodyMetres: number,
): boolean => {
  let free = footprint.min[along]!;
  let widest = 0;
  for (const { min, max } of [...boxes].sort((a, b) => a.min[along]! - b.min[along]!)) {
    widest = Math.max(widest, min[along]! - free);
    free = Math.max(free, max[along]!);
  }
  widest = Math.max(widest, footprint.max[along]! - free);
  const length = footprint.max[along]! - footprint.min[along]!;
  return boxes.length > 0 && widest < Math.min(bodyMetres, length / 2);
};

/**
 * Whether the passage is blocked: a box that has moved into it from where its part stands shut, such as a swung panel,
 * kit stowed in it, or the world beside the build, which `solidExceptVehicle` reads in blocks, fills a cell it reaches.
 * A box that stands where it does shut is the frame the opening is cut in, and the opening's own hinges and latches,
 * which touch the passage and never block it; the opening's moved panel is judged as any other box.
 */
export const passageBlocked = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { route, solidExceptVehicle, bodyMetres }: PassageWorld,
): boolean => {
  const { vehicleId, footprint, passage } = route;
  const vehicle = vehicles.get(vehicleId);
  if (!vehicle) {
    return true;
  }
  const shut = shutPartBoxes(registry, vehicle);
  const obstructions = [...livePartBoxes(registry, vehicle)]
    .flatMap(([id, { boxes, kit }]) => [...boxes.filter((box) => !standsShut(box, shut.get(id) ?? [])), ...kit])
    .filter((box) => crosses(footprint, box));
  return (
    leavesNoGap(route, obstructions, bodyMetres) ||
    passage.some((opening) => {
      const inset = (values: Readonly<Vec3>, sign: 1 | -1): Vec3 =>
        values.map((value) => value + sign * TOUCH_METRES) as Vec3;
      const cells = cellsOfBox({ min: inset(opening.min, 1), max: inset(opening.max, -1) }, blockSize);
      return [...cells].some(([x, y, z]) => solidExceptVehicle(vehicleId, x, y, z));
    })
  );
};
