/**
 * Whether the car may move where a part job would put it: down onto its belly as it loses its wheels, or up as it takes
 * one. See `packages/deadvox/docs/vehicles.md`, "A car without wheels".
 */
import { actionText } from './actionText.ts';
import { bodyInTheWay } from './blockEntities.ts';
import type { Registry } from './content.ts';
import { boxWithin, type ConvexPiece, type ConvexSource, convexPiece, type TurnedBox } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import type { Inventory } from './inventory.ts';
import { type Body, bodyOverlapsPieces } from './physics.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { type GroundAt, restingFrame } from './vehicleLie.ts';
import {
  applyPose,
  bodyPoseOf,
  carriedPose,
  composePoses,
  IDENTITY_POSE,
  invertPose,
  type ParkedPlacement,
  type RigidPose,
} from './vehiclePose.ts';
import { buildFramePose, livePartBoxes } from './vehicleProjection.ts';

type Fittings = VehicleInstance['fittings'];
type SolidAt = (x: number, y: number, z: number) => boolean;

/** What a car moving under a job meets. Cells are blocks of the world; all else is metres. */
export interface SettleSurroundings {
  /** Terrain and furniture. */
  readonly solid: SolidAt;
  /** The terrain's surface, with its slopes. */
  readonly ground: GroundAt;
  /** Whether the column over the block (`x`, `z`) is there to be read. */
  readonly loaded: (x: number, z: number) => boolean;
  readonly otherBuildOverlaps: (piece: ConvexPiece, exceptVehicleId: number, margin: number) => boolean;
  /** The player's body; undefined while it sits in a seat. */
  readonly player: () => Body | undefined;
  readonly others: () => Iterable<Body>;
}

export interface Settling {
  /** Why the job may not go on. */
  readonly refusal?: string;
  /** Where the car is carried to as the job ends, when it moves. */
  readonly carried?: RigidPose;
  /** The cells on and under the car as it stands and will lie, where a part taken off must not be laid. */
  readonly keepClear?: SolidAt;
}

/** How deep a part may reach into a solid cell or another build and still count as touching it. */
const TOUCHING = 0.03;
/** How far above the car a body or a thing is still on it. */
const ON_IT = 0.05;
/** The farthest any corner moves between the poses the way there is tried at. */
const SWEEP_STEP = 0.1;
/** How far under the car's lowest point a thing still lies under it. */
const UNDER_IT = 0.75;

const rolls = (registry: Registry, type: string | undefined): boolean => {
  const capabilities = type === undefined ? undefined : registry.items.get(type)?.vehicle?.capabilities;
  return capabilities?.some((capability) => capability === 'wheel' || capability === 'track') === true;
};

const wheelsOf = (registry: Registry, fittings: Fittings): Fittings =>
  fittings.filter(({ item }) => rolls(registry, item.type));

/** Where the build's wheels sit or can sit, in the vehicle frame. */
const hubsOf = (registry: Registry, vehicle: VehicleInstance, after: Fittings): readonly Readonly<Vec3>[] => {
  const hubSites = vehicle.sites.filter(({ service }) => {
    const capability = service && registry.vehicleMounts.get(service.mount)?.capability;
    return capability === 'wheel' || capability === 'track';
  });
  const wheels = [...wheelsOf(registry, vehicle.fittings), ...wheelsOf(registry, after)];
  return [...new Map([...wheels, ...hubSites].map(({ at }) => [at.join(), at])).values()];
};

const sourcesOf = (registry: Registry, vehicle: VehicleInstance, fittings: Fittings): readonly ConvexSource[] => {
  const boxes = livePartBoxes(registry, { ...vehicle, fittings }, new Map());
  return fittings.flatMap(({ id }) => boxes.get(id)!.pieces);
};

const posed = (sources: readonly ConvexSource[], frame: RigidPose): ConvexPiece[] =>
  sources.map(({ faces, vertices }) =>
    convexPiece({ faces, vertices: vertices.map((vertex) => applyPose(frame, vertex)) }),
  );

function* cellsUnder({ bounds }: ConvexPiece, blockSize: number): Generator<Vec3> {
  const [low, high] = [bounds.min, bounds.max].map((corner) => corner.map((value) => value / blockSize));
  for (let x = Math.floor(low![0]!); x < Math.ceil(high![0]!); x++) {
    for (let y = Math.floor(low![1]!); y < Math.ceil(high![1]!); y++) {
      for (let z = Math.floor(low![2]!); z < Math.ceil(high![2]!); z++) {
        yield [x, y, z];
      }
    }
  }
}

const cellBox = (cell: Readonly<Vec3>, blockSize: number): TurnedBox => ({
  centre: cell.map((value) => (value + 0.5) * blockSize) as Vec3,
  half: [blockSize / 2, blockSize / 2, blockSize / 2],
  yaw: 0,
});

/** The cells in the columns the pieces cover, from under the car's lowest point to just above what each column holds. */
const shadowOf = (pieces: readonly ConvexPiece[], blockSize: number, into: Map<string, Vec3>): void => {
  if (pieces.length === 0) {
    return;
  }
  const lowest = Math.min(...pieces.map(({ bounds }) => bounds.min[1]));
  const highest = Math.max(...pieces.map(({ bounds }) => bounds.max[1]));
  const floor = Math.floor((lowest - UNDER_IT) / blockSize);
  const tops = new Map<string, readonly [number, number, number]>();
  for (const piece of pieces) {
    const { min, max } = piece.bounds;
    for (let x = Math.floor(min[0] / blockSize); x * blockSize < max[0]; x++) {
      for (let z = Math.floor(min[2] / blockSize); z * blockSize < max[2]; z++) {
        const column: TurnedBox = {
          centre: [(x + 0.5) * blockSize, (lowest + highest) / 2, (z + 0.5) * blockSize],
          half: [blockSize / 2, highest - lowest, blockSize / 2],
          yaw: 0,
        };
        if (!boxWithin(column, piece, -ON_IT)) {
          continue;
        }
        const top = Math.floor((max[1] + ON_IT) / blockSize);
        const key = `${x},${z}`;
        tops.set(key, [x, z, Math.max(tops.get(key)?.[2] ?? top, top)]);
      }
    }
  }
  for (const [x, z, top] of tops.values()) {
    for (let y = floor; y <= top; y++) {
      into.set(`${x},${y},${z}`, [x, y, z]);
    }
  }
};

/** A frame part of the way from `a` to `b`. */
const between = (a: RigidPose, b: RigidPose, share: number): RigidPose => {
  const origin: ParkedPlacement = { position: [0, 0, 0], yaw: 0 };
  const [from, to] = [bodyPoseOf(origin, a), bodyPoseOf(origin, b)];
  const dot = (['x', 'y', 'z', 'w'] as const).reduce((sum, key) => sum + from.rotation[key] * to.rotation[key], 0);
  const sign = dot < 0 ? -1 : 1;
  const mix = (start: number, end: number) => start + (end - start) * share;
  const [x, y, z, w] = (['x', 'y', 'z', 'w'] as const).map((key) =>
    mix(from.rotation[key], to.rotation[key] * sign),
  ) as [number, number, number, number];
  const length = Math.sqrt(x * x + y * y + z * z + w * w);
  return carriedPose(origin, {
    position: {
      x: mix(from.position.x, to.position.x),
      y: mix(from.position.y, to.position.y),
      z: mix(from.position.z, to.position.z),
    },
    rotation: { x: x / length, y: y / length, z: z / length, w: w / length },
  });
};

interface Way {
  readonly sources: readonly ConvexSource[];
  readonly from: RigidPose;
  readonly to: RigidPose;
}

const stepsOf = ({ sources, from, to }: Way): number => {
  let farthest = 0;
  for (const { vertices } of sources) {
    for (const vertex of vertices) {
      const [a, b] = [applyPose(from, vertex), applyPose(to, vertex)];
      farthest = Math.max(farthest, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
  }
  return Math.max(1, Math.ceil(farthest / SWEEP_STEP));
};

/** The solid cells the pieces reach into. */
function* solidCells(pieces: readonly ConvexPiece[], solid: SolidAt, blockSize: number): Generator<Vec3> {
  for (const piece of pieces) {
    for (const cell of cellsUnder(piece, blockSize)) {
      if (solid(...cell) && boxWithin(cellBox(cell, blockSize), piece, -TOUCHING)) {
        yield cell;
      }
    }
  }
}

/** Whether a body is in the pieces, or with `standingOn` also just on top of them. */
const meets = (
  body: Body,
  pieces: readonly ConvexPiece[],
  { standingOn, blockSize }: { standingOn: boolean; blockSize: number },
): boolean => {
  const [x, y, z] = body.pos;
  return (
    bodyOverlapsPieces(body, pieces, blockSize) ||
    (standingOn && bodyOverlapsPieces({ ...body, pos: [x, y - ON_IT / blockSize, z] }, pieces, blockSize))
  );
};

/** Who or what is in the space the car moves through, or on or in it where it is. */
const inTheWay = (
  registry: Registry,
  around: SettleSurroundings,
  way: Way,
  { vehicleId, blockSize }: { vehicleId: number; blockSize: number },
): string | undefined => {
  const messages = actionText(registry).vehicleParts.inTheWay;
  const { solid } = around;
  const steps = stepsOf(way);
  const piecesAt = (step: number) =>
    posed(way.sources, step === steps ? way.to : between(way.from, way.to, step / steps));
  // Ground the car is in where it starts, as a bare hub on the earth, is not in the way of its leaving.
  const startedIn = new Set(
    [...solidCells(piecesAt(0), solid, blockSize)]
      .filter(([x, y, z]) => !solid(x, y + 1, z))
      .map((cell) => cell.join()),
  );
  for (let step = 0; step <= steps; step++) {
    const pieces = piecesAt(step);
    const body = bodyInTheWay(
      (standing) => meets(standing, pieces, { standingOn: step === 0, blockSize }),
      around.player(),
      around.others(),
    );
    if (body) {
      return messages[body];
    }
    const blocked =
      pieces.some((piece) => around.otherBuildOverlaps(piece, vehicleId, -TOUCHING)) ||
      [...solidCells(pieces, solid, blockSize)].some((cell) => !startedIn.has(cell.join()));
    if (blocked) {
      return messages.other;
    }
  }
  return undefined;
};

/** How a job that leaves build `vehicleId` with `after` for fittings moves it, or why it may not. */
export const planSettling = (
  inventory: Inventory,
  around: SettleSurroundings,
  { vehicleId, after, blockSize }: { vehicleId: number; after: Fittings; blockSize: number },
): Settling => {
  const { registry, vehicles } = inventory;
  const vehicle = vehicles.get(vehicleId)!;
  const [had, has] = [wheelsOf(registry, vehicle.fittings).length, wheelsOf(registry, after).length];
  const hubs = hubsOf(registry, vehicle, after);
  // A wheel taken off is laid clear of the car as it will lie without any, so it is not in the way of the last one.
  const bare = after.filter(({ item }) => !rolls(registry, item.type));
  if (hubs.length === 0 || after.length === 0 || (has === had && has > 0)) {
    return {};
  }
  const taking = has < had;
  const lies = has === 0 || taking;
  const sources = sourcesOf(registry, vehicle, taking ? bare : after);
  const tried: Tried = {
    vehicleId,
    blockSize,
    frame: buildFramePose(vehicles, blockSize, vehicleId),
    standing: sourcesOf(registry, vehicle, vehicle.fittings),
    sources,
    onWheels: had > 0 && !taking,
    resting: () =>
      restingFrame(
        { solid: lies ? sources : sourcesOf(registry, vehicle, wheelsOf(registry, after)), hubs },
        tried.frame,
        { ground: around.ground, blockSize, onlyRaise: !lies },
      ),
  };
  // A car with a wheel left stays as it stands. Where its part may not lie is worked out only as the part is laid.
  if (taking && has > 0) {
    let cells: Cells | undefined;
    return {
      keepClear: (x, y, z) => {
        cells ??= coveredAt(tried, tried.resting());
        return cells.has(`${x},${y},${z}`);
      },
    };
  }
  return movedTo(inventory, around, tried);
};

type Cells = ReadonlyMap<string, Vec3>;

/** A car a job would move, and what it is moved with. */
interface Tried {
  readonly vehicleId: number;
  readonly blockSize: number;
  readonly frame: RigidPose;
  /** The solid parts of the car as it stands, and as it will move. */
  readonly standing: readonly ConvexSource[];
  readonly sources: readonly ConvexSource[];
  /** It takes a wheel while it already stands on one. */
  readonly onWheels: boolean;
  readonly resting: () => RigidPose | undefined;
}

/** The cells on and under the car as it stands, and as it will at `next`. */
const coveredAt = ({ standing, sources, frame, blockSize }: Tried, next: RigidPose | undefined): Cells => {
  const cells = new Map<string, Vec3>();
  shadowOf(posed(standing, frame), blockSize, cells);
  if (next) {
    shadowOf(posed(sources, next), blockSize, cells);
  }
  return cells;
};

const movedTo = (inventory: Inventory, around: SettleSurroundings, tried: Tried): Settling => {
  const { registry, vehicles } = inventory;
  const { vehicleId, blockSize, frame, sources } = tried;
  const next = tried.resting();
  if (!next) {
    // A car already on a wheel is held as it is, wherever its other hubs hang.
    return tried.onWheels ? {} : { refusal: coreMessage(registry, 'carGroundWontHold') };
  }
  const cells = coveredAt(tried, next);
  const keepClear: SolidAt = (x, y, z) => cells.has(`${x},${y},${z}`);
  if (next === frame) {
    return { keepClear };
  }
  if ([...cells.values()].some(([x, , z]) => !around.loaded(x, z))) {
    return { refusal: coreMessage(registry, 'carGroundWontHold') };
  }
  if ([...cells.values()].some((cell) => inventory.pileAt(cell))) {
    return { refusal: coreMessage(registry, 'carClearFirst') };
  }
  const refusal = inTheWay(registry, around, { sources, from: frame, to: next }, { vehicleId, blockSize });
  if (refusal) {
    return { refusal };
  }
  const moved = composePoses(next, invertPose(frame));
  return { carried: composePoses(moved, vehicles.carried(vehicleId)?.pose ?? IDENTITY_POSE), keepClear };
};
