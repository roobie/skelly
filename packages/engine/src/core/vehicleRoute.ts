import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import { boxRelation, boxSource, type ConvexPiece, convexPiece, transformSource } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import { coverOf, edgesOfFaces, reachesInto } from './passageClearance.ts';
import type { SolidAt } from './raycast.ts';
import type { VehicleInstance, VehicleInstances } from './vehicleInstances.ts';
import { applyPose, boundsOf, boxCorners, type RigidPose } from './vehiclePose.ts';
import { buildFramePose, cellsOfBox, fittingPosesOf, livePartBoxes } from './vehicleProjection.ts';
import { seatPlaceOf } from './vehicleSeat.ts';

/**
 * An opening's authored clear volume where the build has it: `box` is given along `axes`, the normal out of the
 * vehicle, the opening's up and the third direction across both, from `origin` in the vehicle frame
 * (`packages/skelly-assets/docs/decisions/0028-vehicle-openings.md`).
 */
export interface OpeningVolume {
  readonly origin: Readonly<Vec3>;
  readonly axes: readonly [Readonly<Vec3>, Readonly<Vec3>, Readonly<Vec3>];
  readonly box: ModelBox;
}

/** One opening on the way to a seat. */
export interface RouteOpening {
  readonly volume: OpeningVolume;
  /**
   * The fittings that shut it, which all stand open for it to be passed; none for a side open by design, or one whose
   * doors are all gone.
   */
  readonly closures: readonly string[];
  /** A hatch is passed from above, a door from the side. */
  readonly hatch: boolean;
}

/** A horizontal direction to get away from an opening by. */
export interface RouteSide {
  /** The horizontal unit direction a body leaves by; zero where the opening has none. */
  readonly outward: Readonly<Vec3>;
  /** The horizontal unit direction across `outward`. */
  readonly span: Readonly<Vec3>;
  /** Half the passage's length along `span`: how far from its middle a body may leave it. */
  readonly halfSpan: number;
}

/** How a body passes between a seat and the outside, in the build's frame and in the world where it stands now. */
export interface SeatRoute {
  /** The unit direction the outermost opening faces, out of the build, which is the side a body gets in from. */
  readonly facing: Readonly<Vec3>;
  /** The build the route belongs to. */
  readonly vehicleId: number;
  /** The openings passed, outermost first. */
  readonly openings: readonly RouteOpening[];
  /** The corners of the outermost opening, in world metres. */
  readonly passage: readonly Readonly<Vec3>[];
  /** The middle of `passage`. */
  readonly centre: Readonly<Vec3>;
  /**
   * The outermost opening faces more up or down than sideways: a body leaving by it climbs out, or drops out, and crosses
   * the build to its edge.
   */
  readonly overOrUnder: boolean;
  /**
   * The sides a body may get out by: the one the opening faces; where it faces up or down, the step-off direction a hatch
   * is authored with, or any side of a door.
   */
  readonly sides: readonly RouteSide[];
}

/** Why a seat has no route: it is not there, or content gives it no way in that the build still has whole. */
export type NoRoute = 'noSeat' | 'noDoor';

/** Slack for float error, which keeps shapes touching along a face from counting as overlapping. */
const TOUCH_METRES = 1e-3;

const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const turnedBy = ({ rotation: r }: RigidPose, [x, y, z]: Readonly<Vec3>): Vec3 => [
  r[0] * x + r[1] * y + r[2] * z,
  r[3] * x + r[4] * y + r[5] * z,
  r[6] * x + r[7] * y + r[8] * z,
];

/** The corners of a volume in the vehicle frame. */
export const volumeCorners = ({ origin, axes, box }: OpeningVolume): Vec3[] =>
  boxCorners(box).map(
    (corner) =>
      [0, 1, 2].map((i) => origin[i]! + corner.reduce((sum, along, a) => sum + along * axes[a]![i]!, 0)) as Vec3,
  );

interface PlacedOpening extends RouteOpening {
  /** The direction out of the vehicle a body leaves by, in the vehicle frame. */
  readonly leaveBy: Readonly<Vec3>;
}

/**
 * The opening `opening` of the fitting `owner` as the build stands, or undefined when the build no longer has it: the
 * owner is gone or is another part, or a part that cannot open stands where a door did. A mount may take such a part,
 * and it would read as a door with no way to work it. A door that is gone leaves its opening to be passed.
 */
const placedOpening = (
  registry: Registry,
  vehicle: VehicleInstance,
  poses: ReadonlyMap<string, RigidPose>,
  { owner, opening }: { readonly owner: string; readonly opening: string },
): PlacedOpening | undefined => {
  const fitting = vehicle.fittings.find(({ id }) => id === owner);
  const model = registry.models.get(registry.items.get(fitting?.item.type ?? '')?.model ?? '');
  const authored = model?.openings?.find(({ id }) => id === opening);
  const closures = fitting?.openings?.[opening];
  if (!(fitting && authored) || closures === undefined) {
    return undefined;
  }
  const doors = (closures ?? []).flatMap((closure) => vehicle.fittings.filter(({ id }) => id === closure));
  if (!doors.every(({ item }) => registry.items.get(item.type)?.vehicle?.opening !== undefined)) {
    return undefined;
  }
  const placed = ([x, y, z]: Readonly<Vec3>): Vec3 => [fitting.mirror ? -x : x, y, z];
  const pose = poses.get(owner)!;
  const { position, normal, up } = authored.frame;
  const [n, u] = [placed(normal), placed(up)];
  const across: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  const at = placed(position);
  return {
    volume: {
      origin: applyPose(pose, [fitting.at[0] + at[0], fitting.at[1] + at[1], fitting.at[2] + at[2]]),
      axes: [turnedBy(pose, n), turnedBy(pose, u), turnedBy(pose, across)],
      box: authored.envelope,
    },
    closures: doors.map(({ id }) => id),
    hatch: Math.abs(n[1]) > Math.abs(n[0]) + Math.abs(n[2]),
    leaveBy: turnedBy(pose, authored.exit ? placed(authored.exit) : n),
  };
};

/** One opening of one of a seat's ways in, under the names content gives it. */
export interface SeatOpening extends RouteOpening {
  readonly owner: string;
  readonly opening: string;
  /** The way that passes it; a seat names each opening once, so it has one. */
  readonly way: number;
}

const waysOf = (vehicle: VehicleInstance, fittingId: string) =>
  vehicle.fittings.find(({ id }) => id === fittingId)?.wayIn ?? [];

/** Every opening of seat `fittingId`'s ways in that the build still has whole, placed in the vehicle frame. */
export const seatOpenings = (registry: Registry, vehicle: VehicleInstance, fittingId: string): SeatOpening[] => {
  const poses = fittingPosesOf(registry, vehicle, new Map());
  return waysOf(vehicle, fittingId).flatMap((steps, way) =>
    steps.flatMap((step): SeatOpening[] => {
      const placed = placedOpening(registry, vehicle, poses, step);
      if (!placed) {
        return [];
      }
      const { volume, closures, hatch } = placed;
      return [{ owner: step.owner, opening: step.opening, way, volume, closures, hatch }];
    }),
  );
};

/** Which way to or from which seat is asked for, with any part held partway along its swing by `clocks`. */
interface RouteQuery {
  readonly vehicleId: number;
  readonly fittingId: string;
  /** Which of the seat's ways in. */
  readonly way: number;
  readonly clocks?: ReadonlyMap<string, number>;
}

/**
 * How the seat `fittingId` of build `vehicleId` is passed to and from by one of its ways in, as content says: through
 * the openings of that way, the way out going through the outermost.
 */
export const seatRoute = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId, way, clocks = new Map() }: RouteQuery,
): SeatRoute | NoRoute => {
  const vehicle = vehicles.get(vehicleId);
  if (!(vehicle && seatPlaceOf(registry, vehicle, fittingId))) {
    return 'noSeat';
  }
  const steps = waysOf(vehicle, fittingId)[way] ?? [];
  const poses = fittingPosesOf(registry, vehicle, clocks);
  const openings = steps.map((step) => placedOpening(registry, vehicle, poses, step));
  const [outermost] = openings;
  if (!outermost || openings.includes(undefined)) {
    return 'noDoor';
  }
  const frame = buildFramePose(vehicles, blockSize, vehicleId);
  const passage = volumeCorners(outermost.volume).map((corner) => applyPose(frame, corner));
  const bounds = boundsOf(passage);
  const level = ([x, , z]: Readonly<Vec3>): Vec3 => {
    const length = Math.hypot(x, z);
    // A direction straight up or down has no horizontal part to leave by.
    return length > 0 ? [x / length, 0, z / length] : [0, 0, 0];
  };
  const sideTowards = (toward: Readonly<Vec3>): RouteSide => {
    const outward = level(toward);
    const span: Vec3 = [outward[2], 0, -outward[0]];
    const along = passage.map(([x, , z]) => x * span[0] + z * span[2]);
    return { outward, span, halfSpan: (Math.max(...along) - Math.min(...along)) / 2 };
  };
  const leaveBy = turnedBy(frame, outermost.leaveBy);
  // Where the opening itself faces, which a hatch's step-off direction does not say.
  const [facing, openingUp, openingAcross] = outermost.volume.axes.map((axis) => turnedBy(frame, axis));
  const steep = ([x, y, z]: Readonly<Vec3>): boolean => Math.abs(y) > Math.hypot(x, z);
  const overOrUnder = steep(facing!);
  const reversed = ([a, b, c]: Readonly<Vec3>): Vec3 => [-a, -b, -c];
  // A steep opening's up and third axes lie near level, so either way along each is a side.
  const sidesOfSteep = (): RouteSide[] =>
    outermost.hatch && !steep(leaveBy)
      ? [sideTowards(leaveBy)]
      : [openingUp!, reversed(openingUp!), openingAcross!, reversed(openingAcross!)].map(sideTowards);
  return {
    vehicleId,
    openings: (openings as PlacedOpening[]).map(({ volume, closures, hatch }) => ({ volume, closures, hatch })),
    passage,
    centre: [0, 1, 2].map((axis) => (bounds.min[axis]! + bounds.max[axis]!) / 2) as unknown as Vec3,
    overOrUnder,
    sides: overOrUnder ? sidesOfSteep() : [sideTowards(facing!)],
    facing: facing!,
  };
};

/** An opening of a build as it stands: everything about it that only a change of the build can change. */
export interface OpeningStanding {
  /** Something of the build or its stowed kit stands in the opening. */
  readonly fitted: boolean;
  /** The cells the opening reaches, in blocks. */
  readonly cells: readonly Vec3[];
  /** The opening's volume as a piece in world metres. */
  readonly piece: ConvexPiece;
}

/** What else an opening is checked against, which may change at any time. */
interface PassageWorld {
  readonly vehicleId: number;
  /** Terrain and furniture, whole cells in blocks. */
  readonly solid: SolidAt;
  /** Whether a piece in metres overlaps a piece of any vehicle but the one named. */
  readonly otherBuildOverlaps: (piece: ConvexPiece, exceptVehicleId: number) => boolean;
}

/**
 * Whether anything of the build, its stowed kit or the world stands anywhere in an opening's volume, vehicles by their
 * convex pieces. The author declares only what is clear, so nothing there is let be: the whole volume, less a float
 * margin, must be free.
 */
export const openingBlocked = (
  { fitted, cells, piece }: OpeningStanding,
  { vehicleId, solid, otherBuildOverlaps }: PassageWorld,
): boolean => fitted || cells.some(([x, y, z]) => solid(x, y, z)) || otherBuildOverlaps(piece, vehicleId);

/**
 * Whether every vertex lies past one face of the volume, all in the opening's own axes: such a shape reaches nothing of
 * it, so its cover need not be worked out. A vertex on an end of the passage still counts as in it, as the cover takes
 * it, while one on a side only touches.
 */
const beyondVolume = (vertices: readonly Readonly<Vec3>[], low: Readonly<Vec3>, high: Readonly<Vec3>): boolean =>
  vertices.every(([depth]) => depth < low[0]) ||
  vertices.every(([depth]) => depth > high[0]) ||
  ([1, 2] as const).some(
    (axis) =>
      vertices.every((vertex) => vertex[axis] <= low[axis]) || vertices.every((vertex) => vertex[axis] >= high[axis]),
  );

/** The opening `volume` of a build with its parts held at `clocks`. */
export const openingStanding = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  {
    vehicleId,
    volume,
    clocks,
  }: { readonly vehicleId: number; readonly volume: OpeningVolume; readonly clocks: ReadonlyMap<string, number> },
): OpeningStanding => {
  const { origin, axes, box } = volume;
  const inset = (values: Readonly<Vec3>, sign: 1 | -1): Vec3 =>
    values.map((value) => value + sign * TOUCH_METRES) as Vec3;
  const [low, high] = [inset(box.min, 1), inset(box.max, -1)];
  // Everything in the opening's own axes, so a volume off the build's axes is judged as any other.
  const fitted = [...livePartBoxes(registry, vehicles.get(vehicleId)!, clocks).values()].some(({ pieces }) =>
    pieces.some(({ vertices, faces }) => {
      const own = vertices.map((vertex): Vec3 => {
        const from: Vec3 = [vertex[0] - origin[0], vertex[1] - origin[1], vertex[2] - origin[2]];
        return [dot(from, axes[0]), dot(from, axes[1]), dot(from, axes[2])];
      });
      if (beyondVolume(own, low, high)) {
        return false;
      }
      const cover = coverOf(own, { depth: 0, slab: [low[0], high[0]], across: [1, 2], edges: edgesOfFaces(faces) });
      return reachesInto(cover, { min: [low[1], low[2]], max: [high[1], high[2]] });
    }),
  );
  const frame = buildFramePose(vehicles, blockSize, vehicleId);
  const inWorld = transformSource(boxSource({ min: low, max: high }), (corner) =>
    applyPose(frame, [0, 1, 2].map((i) => origin[i]! + dot(corner, [axes[0][i]!, axes[1][i]!, axes[2][i]!])) as Vec3),
  );
  const piece = convexPiece(inWorld);
  const half = blockSize / 2;
  // A turned volume fills only part of the box along the world's axes that holds it.
  const cells = [...cellsOfBox(piece.bounds, blockSize)].filter(([x, y, z]) => {
    const centre: Vec3 = [x * blockSize + half, y * blockSize + half, z * blockSize + half];
    return boxRelation({ centre, half: [half, half, half], yaw: 0 }, piece) === 'penetrating';
  });
  return { fitted, cells, piece };
};
