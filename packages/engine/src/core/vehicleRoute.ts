import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { VehicleInstance, VehicleInstances } from './vehicleInstances.ts';
import { applyPose, boundsOf, boxCorners, poseBox, type RigidPose } from './vehiclePose.ts';
import { buildFramePose, cellsOfBox, placedFittings, projectBuild, shutPartBoxes } from './vehicleProjection.ts';
import { type SeatPlace, seatDoorOf, seatPlaceOf } from './vehicleSeat.ts';

/** How a body passes between a seat and the outside, in world metres and the build's frame where it stands now. */
export interface SeatRoute {
  /** The build the route belongs to. */
  readonly vehicleId: number;
  /** The fitting whose opening is passed; undefined for a seat in an open cab, which has none. */
  readonly opening: string | undefined;
  /** The opening's closed footprint: the passage, which the host and the world must leave clear. */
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

const overlaps = (a: ModelBox, b: ModelBox): boolean =>
  [0, 1, 2].every((axis) => a.min[axis]! < b.max[axis]! - TOUCH_METRES && b.min[axis]! < a.max[axis]! - TOUCH_METRES);

/** A direction of the vehicle frame turned into the world and flattened to the horizontal plane. */
const horizontal = ({ rotation: r }: RigidPose, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const [wx, wz] = [r[0] * x + r[1] * y + r[2] * z, r[6] * x + r[7] * y + r[8] * z];
  const length = Math.hypot(wx, wz);
  return [wx / length, 0, wz / length];
};

/** Something of the build sits above the seat's hips, so the seat is under cover and has to be reached by an opening. */
const roofedOver = (registry: Registry, vehicle: VehicleInstance, seat: SeatPlace): boolean =>
  placedFittings(registry, vehicle).some(
    ({ id, collision }) =>
      id !== seat.fittingId &&
      collision.some(
        ({ min, max }) =>
          min[1] > seat.hips[1] &&
          min[0] < seat.hips[0] &&
          seat.hips[0] < max[0] &&
          min[2] < seat.hips[2] &&
          seat.hips[2] < max[2],
      ),
  );

/**
 * How the seat `fittingId` of build `vehicleId` is passed to and from. The seat's own door gives the opening; its closed
 * footprint is the passage, wherever the door stands now, and the way out goes through it at the side the seat lies on.
 * A seat under cover with no door of its own has none, however many other doors the build has, and so has a seat with
 * no fitting left to go by. A seat in the open has the side it sits on as its way.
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
  if (opening === undefined ? roofedOver(registry, vehicle, seat) : closed.length === 0) {
    return 'noDoor';
  }
  // A seat in the open has no footprint; its way is the point its hips rest at.
  const bounds = closed.length > 0 ? boundsOf(closed.flatMap(boxCorners)) : { min: hips, max: hips };
  const middle = [0, 1, 2].map((axis) => (bounds.min[axis]! + bounds.max[axis]!) / 2) as Vec3;
  const length = (axis: number): number => bounds.max[axis]! - bounds.min[axis]!;
  // A panel is passed through its thin way along the build's length or width; a hatch in the roof, or a body in the
  // open, is left by the side of the seat.
  const thinnest = [1, 2].reduce((best, axis) => (length(axis) < length(best) ? axis : best), 0);
  const through = thinnest === 2 ? 2 : 0;
  const side = Math.sign(middle[through]! - hips[through]!) || Math.sign(hips[through]!) || 1;
  return {
    vehicleId,
    opening,
    passage: closed.map((box) => poseBox(frame, box)),
    centre: applyPose(frame, middle),
    outward: horizontal(frame, through === 0 ? [side, 0, 0] : [0, 0, side]),
    span: horizontal(frame, through === 0 ? [0, 0, 1] : [1, 0, 0]),
    halfSpan: length(through === 0 ? 2 : 0) / 2,
  };
};

/** What the passage of a route is checked against besides the build: the world's solids, outside the build itself. */
interface PassageWorld {
  readonly route: SeatRoute;
  readonly solidExceptVehicle: (vehicleId: number, x: number, y: number, z: number) => boolean;
}

/**
 * Whether the passage is blocked: a part that has moved into it, a swung panel, or kit stowed in it still overlaps it,
 * or the world beside the build, which `solidExceptVehicle` reads in blocks, fills a cell it reaches. What stands in
 * it when the build is shut is the frame the opening is cut in, which is the passage itself and never blocks it.
 */
export const passageBlocked = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { route: { vehicleId, passage }, solidExceptVehicle }: PassageWorld,
): boolean => {
  const vehicle = vehicles.get(vehicleId);
  if (!vehicle) {
    return true;
  }
  const frame = buildFramePose(vehicles, blockSize, vehicleId);
  const inPassage = (box: ModelBox): boolean => passage.some((opening) => overlaps(opening, box));
  const framed = new Set(
    [...shutPartBoxes(registry, vehicle)].flatMap(([id, boxes]) =>
      boxes.some((box) => inPassage(poseBox(frame, box))) ? [id] : [],
    ),
  );
  const host = projectBuild(registry, vehicles, blockSize, vehicleId).some(
    ({ fittingId, boxes, stowed }) =>
      (!framed.has(fittingId) && boxes.some(inPassage)) || stowed.some((kit) => kit.boxes.some(inPassage)),
  );
  return (
    host ||
    passage.some((opening) => {
      const inset = (values: Readonly<Vec3>, sign: 1 | -1): Vec3 =>
        values.map((value) => value + sign * TOUCH_METRES) as Vec3;
      const cells = cellsOfBox({ min: inset(opening.min, 1), max: inset(opening.max, -1) }, blockSize);
      return [...cells].some(([x, y, z]) => solidExceptVehicle(vehicleId, x, y, z));
    })
  );
};
