import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { VehicleInstance, VehicleInstances } from './vehicleInstances.ts';
import { applyPose, poseBox, type RigidPose } from './vehiclePose.ts';
import { buildFramePose, cellsOfBox, livePartBoxes, shutPartBoxes } from './vehicleProjection.ts';
import { hasOpeningWayIn, openingShapeOf, openSideOf, seatDoorOf, seatPlaceOf } from './vehicleSeat.ts';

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

/** How far into the opening's depth a box must reach to be in the way: less is the rim a swung panel hangs from. */
const INTRUSION_SHARE = 1 / 2;

/**
 * Whether `box` reaches into the passage `opening` by at least `share` of its depth, so a panel across only half of it
 * still stops a body that must pass, while a swung panel that merely grazes the rim, or a hinge, does not. Whether what
 * reaches in leaves a way past is `leavesNoGap`'s question.
 */
const reachesInto = (opening: ModelBox, box: ModelBox, share: number): boolean => {
  const overlap = (axis: number): number =>
    Math.min(opening.max[axis]!, box.max[axis]!) - Math.max(opening.min[axis]!, box.min[axis]!);
  const length = (axis: number): number => opening.max[axis]! - opening.min[axis]!;
  const depth = [1, 2].reduce((best, axis) => (length(axis) < length(best) ? axis : best), 0);
  return (
    [0, 1, 2].every((axis) => overlap(axis) > TOUCH_METRES) && overlap(depth) >= length(depth) * share - TOUCH_METRES
  );
};

/** A direction of the vehicle frame turned into the world and flattened to the horizontal plane. */
const horizontal = ({ rotation: r }: RigidPose, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const [wx, wz] = [r[0] * x + r[1] * y + r[2] * z, r[6] * x + r[7] * y + r[8] * z];
  const length = Math.hypot(wx, wz);
  return [wx / length, 0, wz / length];
};

/**
 * The route of a seat in a build with no opening at all: the column beside the seat is the passage, and it is a way only
 * where nothing of the build stands across it. A sealed cab with no door has no way, so it is `noDoor` as a seat with a
 * door removed is.
 */
const openSideRoute = (
  registry: Registry,
  vehicle: VehicleInstance,
  { vehicleId, fittingId }: { readonly vehicleId: number; readonly fittingId: string },
  frame: RigidPose,
): SeatRoute | NoRoute => {
  const { column, side } = openSideOf(registry, vehicle, fittingId)!;
  const route: SeatRoute = {
    vehicleId,
    opening: undefined,
    footprint: column,
    along: 2,
    passage: [poseBox(frame, column)],
    centre: applyPose(frame, [0, 1, 2].map((axis) => (column.min[axis]! + column.max[axis]!) / 2) as unknown as Vec3),
    outward: horizontal(frame, [side, 0, 0]),
    span: horizontal(frame, [0, 0, 1]),
    halfSpan: (column.max[2]! - column.min[2]!) / 2,
  };
  return leavesNoGap(route, hostObstructions(registry, vehicle, route), Number.POSITIVE_INFINITY) ? 'noDoor' : route;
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
  const { bounds, middle, through } = openingShapeOf(shutPartBoxes(registry, vehicle).get(opening) ?? [])!;
  // A panel is passed through its thin way along the build's length or width; a hatch in the roof is left by the side
  // of the seat.
  const side = Math.sign(middle[through]! - hips[through]!) || Math.sign(hips[through]!) || 1;
  return {
    vehicleId,
    opening,
    footprint: bounds,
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

/** How much of the opening's length a free strip must span to count as a way past where the body is wider than that. */
const PASSABLE_SHARE = 1 / 3;

/** The longest stretch of `[from, to]` that none of `spans` covers. */
const longestFree = (from: number, to: number, spans: readonly (readonly [number, number])[]): number => {
  let free = from;
  let longest = 0;
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    longest = Math.max(longest, start - free);
    free = Math.max(free, end);
  }
  return Math.max(longest, to - free);
};

/**
 * Whether `boxes`, which reach into the footprint at any depth, leave no way past: a strip as wide as the body, or half
 * a third of the opening where that is narrower, that is free for half the opening's height. A hinge or latch at the rim narrows
 * the opening and is not what shuts it.
 */
const leavesNoGap = (
  { footprint, along }: Pick<SeatRoute, 'footprint' | 'along'>,
  boxes: readonly ModelBox[],
  bodyMetres: number,
): boolean => {
  const [lo, hi] = [footprint.min[along]!, footprint.max[along]!];
  const wide = Math.min(bodyMetres, (hi - lo) * PASSABLE_SHARE);
  const tall = (footprint.max[1]! - footprint.min[1]!) / 2;
  const edges = [...new Set([lo, hi, ...boxes.flatMap((box) => [box.min[along]!, box.max[along]!])])]
    .filter((edge) => lo <= edge && edge <= hi)
    .sort((a, b) => a - b);
  const passable = edges.some((from, i) =>
    edges.slice(i + 1).some((to) => {
      if (to - from < wide - TOUCH_METRES) {
        return false;
      }
      const covering = boxes
        .filter((box) => box.min[along]! < to - TOUCH_METRES && box.max[along]! > from + TOUCH_METRES)
        .map((box): [number, number] => [box.min[1]!, box.max[1]!]);
      return longestFree(footprint.min[1]!, footprint.max[1]!, covering) >= tall - TOUCH_METRES;
    }),
  );
  return boxes.length > 0 && !passable;
};

/**
 * The boxes of the build that stand in the route's footprint. Past an opening, a box that stands where it does shut is
 * the frame the opening is cut in, and its own hinges and latches, which touch the passage and never block it; the
 * opening's moved panel is judged as any other box. A seat's open side has no frame: whatever of the build stands in it
 * is in the way.
 */
const hostObstructions = (
  registry: Registry,
  vehicle: VehicleInstance,
  { opening, footprint }: Pick<SeatRoute, 'opening' | 'footprint'>,
): ModelBox[] => {
  const shut = shutPartBoxes(registry, vehicle);
  return [...livePartBoxes(registry, vehicle)]
    .flatMap(([id, { boxes, kit }]) => [
      ...boxes.filter((box) => opening === undefined || !standsShut(box, shut.get(id) ?? [])),
      ...kit,
    ])
    .filter((box) => reachesInto(footprint, box, opening === undefined ? 0 : INTRUSION_SHARE));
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
  const { vehicleId, passage } = route;
  const vehicle = vehicles.get(vehicleId);
  if (!vehicle) {
    return true;
  }
  return (
    leavesNoGap(route, hostObstructions(registry, vehicle, route), bodyMetres) ||
    passage.some((opening) => {
      const inset = (values: Readonly<Vec3>, sign: 1 | -1): Vec3 =>
        values.map((value) => value + sign * TOUCH_METRES) as Vec3;
      const cells = cellsOfBox({ min: inset(opening.min, 1), max: inset(opening.max, -1) }, blockSize);
      return [...cells].some(([x, y, z]) => solidExceptVehicle(vehicleId, x, y, z));
    })
  );
};
