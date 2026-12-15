import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { coverOf, hasRoomFor, type Point2 } from './passageClearance.ts';
import type { VehicleInstance, VehicleInstances } from './vehicleInstances.ts';
import { applyPose, poseBox, type RigidPose } from './vehiclePose.ts';
import { buildFramePose, cellsOfBox, livePartBoxes, shutPartBoxes } from './vehicleProjection.ts';
import { hasOpeningWayIn, openingShapeOf, openSideOf, seatDoorOf, seatPlaceOf } from './vehicleSeat.ts';

/** How a body passes between a seat and the outside, in world metres and the build's frame where it stands now. */
export interface SeatRoute {
  /** The build the route belongs to. */
  readonly vehicleId: number;
  /** The fitting whose opening is passed; undefined for a seat in a build with no opening, which has none. */
  readonly opening: string | undefined;
  /**
   * The opening's closed footprint in the vehicle frame, or for a seat in a build with no opening the column beside the
   * seat: what the host must leave a body room to pass through.
   */
  readonly footprint: ModelBox;
  /** The vehicle-frame axis a body crosses the footprint by: its thinnest. */
  readonly depth: 0 | 1 | 2;
  /** The vehicle-frame horizontal axis along the opening. */
  readonly along: 0 | 2;
  /** The footprint in world metres: what the world must leave clear. */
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

/** How big a body is where it passes an aperture: wide to either side, and as tall as it must stand clear. */
export interface PassingBody {
  readonly widthMetres: number;
  readonly heightMetres: number;
}

/**
 * How deep into an opening's footprint the build's frame may step, measured along the way through, for a box standing
 * as it does shut to be the rim the opening is cut in: pillars, sills and roof edges step into the footprint's faces so
 * the door sits flush. A box that reaches deeper stands in the passage.
 */
const FRAME_RIM_METRES = 0.1;

/** How far `box` reaches into `footprint` along `depth`, or at most 0 when it does not reach into it at all. */
const depthInto = (footprint: ModelBox, box: ModelBox, depth: number): number =>
  Math.min(footprint.max[depth]!, box.max[depth]!) - Math.max(footprint.min[depth]!, box.min[depth]!);

/** Whether `box`'s bounds reach into `footprint` on every axis. */
const reachesInto = (footprint: ModelBox, box: ModelBox): boolean =>
  [0, 1, 2].every((axis) => depthInto(footprint, box, axis) > TOUCH_METRES);

/** A direction of the vehicle frame turned into the world and flattened to the horizontal plane. */
const horizontal = ({ rotation: r }: RigidPose, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const [wx, wz] = [r[0] * x + r[1] * y + r[2] * z, r[6] * x + r[7] * y + r[8] * z];
  const length = Math.hypot(wx, wz);
  return [wx / length, 0, wz / length];
};

/**
 * The route of a seat in a build with no opening at all: the column beside the seat is the passage. Whether it is a way
 * is `passageBlocked`'s question, as for a door, so a sealed cab and a nearly sealed one are refused alike.
 */
const openSideRoute = (
  registry: Registry,
  vehicle: VehicleInstance,
  { vehicleId, fittingId }: { readonly vehicleId: number; readonly fittingId: string },
  frame: RigidPose,
): SeatRoute => {
  const { column, side } = openSideOf(registry, vehicle, fittingId)!;
  return {
    vehicleId,
    opening: undefined,
    footprint: column,
    depth: 0,
    along: 2,
    passage: [poseBox(frame, column)],
    centre: applyPose(frame, [0, 1, 2].map((axis) => (column.min[axis]! + column.max[axis]!) / 2) as unknown as Vec3),
    outward: horizontal(frame, [side, 0, 0]),
    span: horizontal(frame, [0, 0, 1]),
    halfSpan: (column.max[2]! - column.min[2]!) / 2,
  };
};

/**
 * How the seat `fittingId` of build `vehicleId` is passed to and from. The seat's own door gives the opening; its closed
 * footprint is the passage, wherever the door stands now, and the way out goes through it at the side the seat lies on.
 * A seat with no door of its own has none, however many other ways in the build has, and so has a seat with no fitting
 * left to go by. Only a build with no way in at all is open to its seats, and then only where its side beside the seat
 * stands open.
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
  if (opening === undefined) {
    return hasOpeningWayIn(registry, vehicle)
      ? 'noDoor'
      : openSideRoute(registry, vehicle, { vehicleId, fittingId }, frame);
  }
  const { bounds, middle, through, thin } = openingShapeOf(shutPartBoxes(registry, vehicle).get(opening) ?? [])!;
  // A panel is passed through its thin way along the build's length or width; a hatch in the roof is left by the side
  // of the seat.
  const side = Math.sign(middle[through]! - hips[through]!) || Math.sign(hips[through]!) || 1;
  return {
    vehicleId,
    opening,
    footprint: bounds,
    depth: thin,
    along: through === 0 ? 2 : 0,
    passage: [poseBox(frame, bounds)],
    centre: applyPose(frame, middle),
    outward: horizontal(frame, through === 0 ? [side, 0, 0] : [0, 0, side]),
    span: horizontal(frame, through === 0 ? [0, 0, 1] : [1, 0, 0]),
    halfSpan: (bounds.max[through === 0 ? 2 : 0]! - bounds.min[through === 0 ? 2 : 0]!) / 2,
  };
};

/** What the passage of a route is checked against besides the build: the world's solids, outside the build itself. */
interface PassageWorld {
  readonly route: SeatRoute;
  /** The body that passes. */
  readonly body: PassingBody;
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
 * The plane a body crosses a route's footprint in, seen along the footprint's depth: the opening's length and its
 * height, or for a hatch in the roof, which a body leaves by its side, the horizontal plane. And the room a body needs
 * there.
 */
const crossingOf = (
  { depth, along }: Pick<SeatRoute, 'depth' | 'along'>,
  { widthMetres, heightMetres }: PassingBody,
): { across: readonly [number, number]; size: Point2 } =>
  depth === 1
    ? { across: [0, 2], size: [widthMetres, widthMetres] }
    : { across: [along, 1], size: [widthMetres, heightMetres] };

/**
 * Whether a body has no room to pass `route` for what of the build stands in its footprint: the real shapes of the
 * boxes, however far into the depth they reach and however they are turned, are seen along the depth, and a body's
 * rectangle must fit in what they leave free.
 */
const leavesNoRoom = (
  route: SeatRoute,
  obstructions: readonly (readonly Readonly<Vec3>[])[],
  body: PassingBody,
): boolean => {
  const { footprint, depth } = route;
  const { across, size } = crossingOf(route, body);
  const covers = obstructions.map((corners) =>
    coverOf(corners, { depth, slab: [footprint.min[depth]!, footprint.max[depth]!], across }),
  );
  return !hasRoomFor(
    {
      min: [footprint.min[across[0]]!, footprint.min[across[1]]!],
      max: [footprint.max[across[0]]!, footprint.max[across[1]]!],
    },
    size,
    covers.filter((cover) => cover.length > 0),
  );
};

/**
 * The corners of the boxes of the build that stand in the route's footprint. Past an opening, a box standing where it
 * does shut is let be when it is the opening's own hinges and latches, or the rim of the frame the opening is cut in:
 * it steps no deeper into the footprint than the rim, whatever its part and however far it reaches beyond. A box that
 * reaches deeper stands in the passage, so a panel fixed across a doorway blocks it. The opening's moved panel is judged
 * as any other box. A seat's open side has no opening, so whatever of the build stands in it is in the way.
 */
const hostObstructions = (
  registry: Registry,
  vehicle: VehicleInstance,
  { opening, footprint, depth }: Pick<SeatRoute, 'opening' | 'footprint' | 'depth'>,
): (readonly Readonly<Vec3>[])[] => {
  const shut = shutPartBoxes(registry, vehicle);
  const isFrame = (id: string, box: ModelBox): boolean =>
    opening !== undefined &&
    standsShut(box, shut.get(id) ?? []) &&
    (id === opening || depthInto(footprint, box, depth) <= FRAME_RIM_METRES);
  return [...livePartBoxes(registry, vehicle)].flatMap(([id, { boxes, kit, corners }]) =>
    [...boxes, ...kit].flatMap((box, index) =>
      reachesInto(footprint, box) && !(index < boxes.length && isFrame(id, box)) ? [corners[index]!] : [],
    ),
  );
};

/**
 * Whether the passage is blocked: a box that has moved into it from where its part stands shut, such as a swung panel,
 * kit stowed in it, or the world beside the build, which `solidExceptVehicle` reads in blocks, fills a cell it reaches.
 * What stands where it does shut is let be only as the opening's own hinges and latches or its frame; see
 * `hostObstructions`.
 */
export const passageBlocked = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { route, solidExceptVehicle, body }: PassageWorld,
): boolean => {
  const { vehicleId, passage } = route;
  const vehicle = vehicles.get(vehicleId);
  if (!vehicle) {
    return true;
  }
  return (
    leavesNoRoom(route, hostObstructions(registry, vehicle, route), body) ||
    passage.some((opening) => {
      const inset = (values: Readonly<Vec3>, sign: 1 | -1): Vec3 =>
        values.map((value) => value + sign * TOUCH_METRES) as Vec3;
      const cells = cellsOfBox({ min: inset(opening.min, 1), max: inset(opening.max, -1) }, blockSize);
      return [...cells].some(([x, y, z]) => solidExceptVehicle(vehicleId, x, y, z));
    })
  );
};
