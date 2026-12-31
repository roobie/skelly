import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import {
  type ConvexPiece,
  type ConvexSource,
  convexPiece,
  leastOverlapAxes,
  neverPressesDeeper,
  piecesOverlap,
  transformSource,
} from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import type { Item } from './items.ts';
import type { Rect } from './site.ts';
import { looseBodies, type StowedBody, seatedBoxes, seatedPieces, stowedBodies } from './stowage.ts';
import {
  type AssembledVehicle,
  assembledVehicle,
  loadVehicleBlueprint,
  type MassBody,
  type PlacedFitting,
  placedAsBuilt,
} from './vehicleBlueprint.ts';
import type { VehicleInstance, VehicleInstances } from './vehicleInstances.ts';
import {
  applyPose,
  boundsOf,
  boxCorners,
  carriedWith,
  composePoses,
  fittingPoses,
  invertPose,
  poseBox,
  type RigidPose,
  samePose,
  sweepClocks,
  sweepReach,
} from './vehiclePose.ts';

interface VehicleFittingTransform {
  /** The fitting model's origin in world metres. */
  readonly position: Vec3;
  /** Rotation about world up, from the content vehicle frame. */
  readonly yaw: number;
  /** Content reflection remains a reflection after the vehicle turns. */
  readonly mirror: boolean;
}

/** Kit seated in one of a part's stowage slots. */
export interface StowedKitProjection {
  readonly slot: string;
  readonly item: Item;
  /** Its model's body boxes in world metres, seated in the slot and posed with the part holding it. */
  readonly boxes: readonly ModelBox[];
  /** Its model's convex pieces, posed as `boxes` are. */
  readonly hulls: readonly ConvexPiece[];
  /** What it is aimed at and outlined by, in world metres as `boxes` are (`stowage.ts`, `StowedBody.aim`). */
  readonly aimBoxes: readonly ModelBox[];
  /** `aimBoxes` before posing, in its part's `boxFrame`. */
  readonly ownAimBoxes: readonly ModelBox[];
}

/** A stretch of a part's pieces, or of its kit's in `slot`, starting at piece `first` of them. */
export interface HullRun {
  readonly slot: string | undefined;
  readonly first: number;
  /** In world metres, holding every vertex of the stretch, and perhaps more. */
  readonly bounds: ModelBox;
  /** The pieces themselves, as `hulls` of the part or the kit holds them. */
  readonly hulls: () => readonly ConvexPiece[];
}

export interface VehiclePartProjection {
  readonly vehicleId: number;
  readonly fittingId: string;
  readonly item: Item;
  /** What it is drawn from; a reservation has none. */
  readonly model: string | undefined;
  /** The room a reservation marks out, in world metres and posed as `boxes` are. It is no part of what blocks. */
  readonly reserved?: ModelBox;
  readonly transform: VehicleFittingTransform;
  /**
   * How far the part stands moved from where it is built, in world metres: its own motion and what it rests on
   * (`vehiclePose.ts`, `fittingPoses`). Applied after `transform`; identity for a part at rest.
   */
  readonly pose: RigidPose;
  /**
   * The part's own baked collision boxes in world metres, each the bounds of its box as the part stands posed, so an
   * open door blocks where it stands open. What the part blocks with includes its kit (`blockingBoxes`).
   */
  readonly boxes: readonly ModelBox[];
  /** Carries `ownBoxes` to world metres, where the part stands. */
  readonly boxFrame: RigidPose;
  /** `boxes` before posing: a turned box keeps its shape only here (`vehiclePartRay.ts`). */
  readonly ownBoxes: readonly ModelBox[];
  /**
   * The convex pieces its model bakes, in world metres, posed, reflected and carried as `boxes` are. None for a part
   * exported without pieces, which has only its boxes.
   */
  readonly hulls: readonly ConvexPiece[];
  /**
   * A box in world metres holding every vertex of `hulls` and of its kit's, found without preparing them; absent where
   * there are none. It may be looser than the pieces' own bounds, and says nothing of the collision boxes.
   */
  readonly pieceBounds: ModelBox | undefined;
  /** The kit seated in its stowage slots, which blocks and is picked as its own. */
  readonly stowed: readonly StowedKitProjection[];
}

/**
 * Everything a part blocks with, in world metres: its own boxes and its kit's, since a spare in an open carrier is as
 * solid as the carrier. Occupancy on every channel, a build's bounds and reach read these.
 */
export const blockingBoxes = ({ boxes, stowed }: VehiclePartProjection): readonly ModelBox[] =>
  stowed.length === 0 ? boxes : [...boxes, ...stowed.flatMap((kit) => kit.boxes)];

/**
 * One convex piece of a build, named by where it comes from, so the same piece keeps its name as the build is
 * projected again: the build and the fitting, the kit's slot when the piece is the kit's, and its place in the model's list.
 */
export interface HullId {
  readonly vehicleId: number;
  readonly fittingId: string;
  readonly slot: string | undefined;
  readonly piece: number;
}

export interface PlacedHull {
  readonly id: HullId;
  readonly piece: ConvexPiece;
}

/** What a part is solid with, as `blockingBoxes` reads it: its own pieces and its kit's. */
export const blockingHulls = ({
  vehicleId,
  fittingId,
  hulls,
  stowed,
}: VehiclePartProjection): readonly PlacedHull[] => [
  ...hulls.map((piece, index) => ({ id: { vehicleId, fittingId, slot: undefined, piece: index }, piece })),
  ...stowed.flatMap(({ slot, hulls: kit }) =>
    kit.map((piece, index) => ({ id: { vehicleId, fittingId, slot, piece: index }, piece })),
  ),
];

/** The part in `fittingId`, or the kit in its `slot` when one is named, among a build's projected parts. */
export const projectedPiece = (
  parts: readonly VehiclePartProjection[],
  fittingId: string,
  slot?: string,
): VehiclePartProjection | StowedKitProjection | undefined => {
  const part = parts.find((candidate) => candidate.fittingId === fittingId);
  return slot === undefined ? part : part?.stowed.find((kit) => kit.slot === slot);
};

/** Facing north puts the vehicle frame's forward, +z, on world +x. */
export const yawForFacing = (facing: VehicleInstance['facing']): number =>
  ({ n: Math.PI / 2, e: Math.PI, s: -Math.PI / 2, w: 0 })[facing];

/** The facings in the order a clockwise quarter turn seen from above steps them, which is the reverse of n, e, s, w. */
const CLOCKWISE_FACINGS: readonly VehicleInstance['facing'][] = ['n', 'w', 's', 'e'];

/** A facing carried by quarter turns clockwise seen from above, as a template's turn carries what stands on it. */
export const turnedFacing = (facing: VehicleInstance['facing'], quarterTurns: number): VehicleInstance['facing'] =>
  CLOCKWISE_FACINGS[(CLOCKWISE_FACINGS.indexOf(facing) + quarterTurns) % 4]!;

/** A facing's yaw is a whole quarter turn, so its basis is exact and box edges stay on block boundaries. */
const turned = (yaw: number, [x, , z]: Readonly<Vec3>): [number, number] => {
  const [cos, sin] = [Math.round(Math.cos(yaw)), Math.round(Math.sin(yaw))];
  return [cos * x + sin * z, cos * z - sin * x];
};

interface Parked {
  readonly blueprint: string;
  readonly position: Readonly<Vec3>;
  readonly facing: VehicleInstance['facing'];
}

/**
 * A blueprint's collision boxes parked at `position` with `facing`, in world metres, turned as a placed build's are: its
 * parts' and the kit it is built with, since that kit blocks as the build will (`blockingBoxes`).
 */
export const parkedBoxes = (registry: Registry, { blueprint, position, facing }: Parked): ModelBox[] => {
  const yaw = yawForFacing(facing);
  const kit = registry.vehicleBlueprints
    .get(blueprint)!
    .fittings.flatMap(({ at, mirror, part, stowed = {} }) =>
      Object.entries(stowed).flatMap(([slot, type]) =>
        seatedBoxes(registry, { at, mirror, item: { type: part } }, { slot, type }),
      ),
    );
  return [...loadVehicleBlueprint(registry, blueprint).fittings.flatMap(({ collision }) => collision), ...kit].map(
    (box) =>
      boundsOf(
        boxCorners(box).map((corner): Vec3 => {
          const [x, z] = turned(yaw, corner);
          return [position[0] + x, position[1] + corner[1], position[2] + z];
        }),
      ),
  );
};

/** What rounding in a box's corners may add to a whole number of cells. */
const ROOM_SLACK_CELLS = 1e-6;

/**
 * The room a blueprint parked with `facing` takes, in cells of `blockSize`, standing on the room's floor: its size, and
 * where from the room's lowest corner the vehicle is parked so that its collision lies centred in it.
 */
export const parkedRoom = (
  registry: Registry,
  { blueprint, facing }: Pick<Parked, 'blueprint' | 'facing'>,
  blockSize: number,
): { size: Vec3; at: Vec3 } => {
  const boxes = parkedBoxes(registry, { blueprint, facing, position: [0, 0, 0] });
  const span = ([0, 1, 2] as const).map((axis) => ({
    low: axis === 1 ? 0 : Math.min(...boxes.map(({ min }) => min[axis])) / blockSize,
    high: Math.max(...boxes.map(({ max }) => max[axis])) / blockSize,
  }));
  const size = span.map(({ low, high }) => Math.ceil(high - low - ROOM_SLACK_CELLS)) as Vec3;
  const [x, , z] = span.map(({ low, high }, axis) => (size[axis]! - low - high) / 2);
  return { size, at: [x!, 0, z!] };
};

/** The ground a parked blueprint covers, in metres: the bounds of its collision. A site keeps it clear of what it grows or
 * builds. */
export const parkedOutline = (registry: Registry, vehicle: Parked): Rect => {
  const boxes = parkedBoxes(registry, vehicle);
  return {
    x0: Math.min(...boxes.map(({ min }) => min[0])),
    z0: Math.min(...boxes.map(({ min }) => min[2])),
    x1: Math.max(...boxes.map(({ max }) => max[0])),
    z1: Math.max(...boxes.map(({ max }) => max[2])),
  };
};

const transformPoint = ({ position, yaw, mirror }: VehicleFittingTransform, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const [worldX, worldZ] = turned(yaw, [mirror ? -x : x, y, z]);
  return [position[0] + worldX, position[1] + y, position[2] + worldZ];
};

const transformBox = (transform: VehicleFittingTransform, box: ModelBox): ModelBox =>
  boundsOf(boxCorners(box).map((corner) => transformPoint(transform, corner)));

/** The one placement contract for occupied part render models, pick boxes and spatial consumers. */
const vehicleFittingTransform = (
  vehicle: VehicleInstance,
  fitting: Pick<VehicleInstance['fittings'][number], 'at' | 'mirror'>,
  blockSize: number,
): VehicleFittingTransform => {
  const yaw = yawForFacing(vehicle.facing);
  const [x, z] = turned(yaw, fitting.at);
  return {
    position: [
      vehicle.origin[0] * blockSize + x,
      vehicle.origin[1] * blockSize + fitting.at[1],
      vehicle.origin[2] * blockSize + z,
    ],
    yaw,
    mirror: fitting.mirror === true,
  };
};

/**
 * A placement in the world as a rigid move, mirroring apart, so a pose in the vehicle or a fitting frame can be carried
 * into the world.
 */
export const transformPose = (frame: VehicleFittingTransform): RigidPose => {
  const [cos, sin] = [Math.round(Math.cos(frame.yaw)), Math.round(Math.sin(frame.yaw))];
  return { rotation: [cos, 0, sin, 0, 1, 0, -sin, 0, cos], translation: frame.position };
};

/** Where a build is placed: its vehicle frame in world metres, before anything carries it. */
const placedFrame = (vehicle: VehicleInstance, blockSize: number): VehicleFittingTransform => ({
  position: vehicle.origin.map((value) => value * blockSize) as Vec3,
  yaw: yawForFacing(vehicle.facing),
  mirror: false,
});

/** A build's vehicle frame in world metres where it is placed. */
export const placedPose = (vehicle: VehicleInstance, blockSize: number): RigidPose =>
  transformPose(placedFrame(vehicle, blockSize));

/**
 * A stored build's frame in world metres where it is: where it is placed, then carried wherever its mover has taken it.
 * A point given in the vehicle frame lands through this where the build's cells and picks put it.
 */
export const buildFramePose = (vehicles: VehicleInstances, blockSize: number, vehicleId: number): RigidPose => {
  const vehicle = vehicles.get(vehicleId);
  if (!vehicle) {
    throw new Error(`Unknown vehicle ${vehicleId}`);
  }
  const placed = transformPose(placedFrame(vehicle, blockSize));
  const carried = vehicles.carried(vehicleId)?.pose;
  return carried ? composePoses(carried, placed) : placed;
};

/** A vehicle's fittings placed in its own frame, and that frame in the world, from which any pose of its parts is read. */
interface VehicleRig {
  readonly vehicle: VehicleInstance;
  readonly placed: readonly PlacedFitting[];
  /** Each placed fitting's kit, seated as its part stands at rest. */
  readonly stowed: readonly (readonly StowedBody[])[];
  readonly frame: VehicleFittingTransform;
  /** The world's cell size in metres, the grain every obstruction is counted in. */
  readonly blockSize: number;
  /** The move that carries the build away from its placement (`vehicleInstances.ts`, `CarriedVehicle`), if one does. */
  readonly carried: RigidPose | undefined;
}

type Fitting = VehicleInstance['fittings'][number];

/** A fitting's own pieces where they were last wanted: in world metres, for the stance its build then had. */
interface WorldPieces {
  readonly frame: VehicleFittingTransform;
  readonly carried: RigidPose | undefined;
  readonly pose: RigidPose;
  /** By run (`setOfSources`); a run not yet asked for is absent. */
  readonly runs: (ConvexPiece[] | undefined)[];
}

/**
 * A fitting's shape, worked out once for every reader of its build. A rebuild keeps the objects of the fittings it
 * leaves alone, so only what it changed is worked out again, and an ended build's shapes go with its fittings. A part's
 * `type` and `cargo` are changed in place, so they are compared on every read. Kit is left out: what a slot holds changes
 * in place, down to what it weighs.
 *
 * What depends on the build's place (`world`) is held apart from what does not, so a driven build keeps the latter.
 */
interface FittingShape {
  readonly registry: Registry;
  readonly item: Item;
  readonly type: string;
  readonly cargo: Item['cargo'];
  readonly placed: PlacedFitting;
  /** Its own collision in the vehicle frame, at the pose it was last wanted in. */
  held?: { readonly pose: RigidPose; readonly boxes: readonly ModelBox[]; readonly pieces: readonly ConvexSource[] };
  world?: WorldPieces;
}

const shapes = new WeakMap<Fitting, FittingShape>();

const shapeOf = (registry: Registry, fitting: Fitting): FittingShape => {
  const { item } = fitting;
  const known = shapes.get(fitting);
  if (known?.registry === registry && known.item === item && known.type === item.type && known.cargo === item.cargo) {
    return known;
  }
  const shape: FittingShape = {
    registry,
    item,
    type: item.type,
    cargo: item.cargo,
    placed: placedAsBuilt(registry, {
      id: fitting.id,
      at: fitting.at,
      ...(fitting.mirror ? { mirror: true } : {}),
      supportedBy: fitting.supportedBy,
      ...(fitting.drive ? { drive: fitting.drive } : {}),
      part: item.type,
      ...(item.cargo ? { cargo: item.cargo } : {}),
    }),
  };
  shapes.set(fitting, shape);
  return shape;
};

/** Each of the build's fittings with its part's model, collision and capabilities resolved. */
export const placedFittings = (registry: Registry, vehicle: VehicleInstance): readonly PlacedFitting[] =>
  vehicle.fittings.map((fitting) => shapeOf(registry, fitting).placed);

/**
 * The build as one rigid body at rest, as it stands now: its fittings, what they hold, and the `aboard` masses its
 * caller knows to ride in it.
 */
export const assembledBuild = (
  registry: Registry,
  vehicle: VehicleInstance,
  aboard: readonly MassBody[] = [],
): AssembledVehicle => {
  const placed = placedFittings(registry, vehicle);
  return assembledVehicle(vehicle.blueprint ?? vehicle.placementKey, placed, [
    ...vehicle.fittings.flatMap((fitting, index) => [
      ...stowedBodies(registry, fitting),
      ...looseBodies(registry, fitting, placed[index]!),
    ]),
    ...aboard,
  ]);
};

const rigVehicle = (
  registry: Registry,
  vehicle: VehicleInstance,
  blockSize: number,
  carried?: RigidPose,
): VehicleRig => ({
  vehicle,
  blockSize,
  carried,
  placed: placedFittings(registry, vehicle),
  stowed: vehicle.fittings.map((fitting) => stowedBodies(registry, fitting)),
  frame: placedFrame(vehicle, blockSize),
});

/** One part held part of the way along its motion: `clock` 0 shut, 1 open. */
interface PartClock {
  readonly fittingId: string;
  readonly clock: number;
}

/** Where a fitting stands as saved: shut or at its stop. */
export const savedClock = ({ open }: Pick<VehicleInstance['fittings'][number], 'open'>): number => (open ? 1 : 0);

/** A fitting's own collision in the vehicle frame with its part at `pose`. */
const heldShape = (shape: FittingShape, pose: RigidPose): NonNullable<FittingShape['held']> => {
  if (!(shape.held && samePose(shape.held.pose, pose))) {
    const { collision, pieces } = shape.placed;
    shape.held = {
      pose,
      boxes: collision.map((box) => poseBox(pose, box)),
      pieces: posedSources(pieces, pose),
    };
  }
  return shape.held;
};

const posedSources = (pieces: readonly ConvexSource[], pose: RigidPose): ConvexSource[] =>
  pieces.map((piece) => transformSource(piece, (vertex) => applyPose(pose, vertex)));

/** A fitting's own collision, and the kit stowed in it, in the vehicle frame. */
export interface PartBoxes {
  readonly boxes: readonly ModelBox[];
  readonly kit: readonly ModelBox[];
  /** The convex pieces of the fitting and then of its kit as posed: what a body meets. */
  readonly pieces: readonly ConvexSource[];
}

/** Each fitting's pose in the vehicle frame, every part standing as it is saved but those `clocks` holds partway. */
export const fittingPosesOf = (
  registry: Registry,
  vehicle: VehicleInstance,
  clocks: ReadonlyMap<string, number>,
): ReadonlyMap<string, RigidPose> => posesOf(rigVehicle(registry, vehicle, 1), clocks);

/**
 * Each fitting's collision and its kit's in the vehicle frame, by id: what is where. Every part stands as it is saved
 * but those `clocks` holds partway.
 */
export const livePartBoxes = (
  registry: Registry,
  vehicle: VehicleInstance,
  clocks: ReadonlyMap<string, number>,
): ReadonlyMap<string, PartBoxes> => {
  const rig = rigVehicle(registry, vehicle, 1);
  const poses = posesOf(rig, clocks);
  return new Map(
    vehicle.fittings.map((fitting, index) => {
      const pose = poses.get(fitting.id)!;
      const own = heldShape(shapeOf(registry, fitting), pose);
      const kit = rig.stowed[index]!;
      return [
        fitting.id,
        {
          boxes: own.boxes,
          kit: kit.flatMap(({ collision }) => collision.map((box) => poseBox(pose, box))),
          pieces:
            kit.length === 0 ? own.pieces : [...own.pieces, ...kit.flatMap(({ pieces }) => posedSources(pieces, pose))],
        },
      ] as const;
    }),
  );
};

/** Each fitting's pose in the vehicle frame, every part standing as it is saved but those `held` partway, by id. */
const posesOf = (
  { vehicle, placed }: VehicleRig,
  held: ReadonlyMap<string, number> = new Map(),
): ReadonlyMap<string, RigidPose> =>
  fittingPoses(
    placed.map(({ id, supportedBy, motion }, index) => ({
      id,
      supportedBy,
      motion,
      clock: held.get(id) ?? savedClock(vehicle.fittings[index]!),
    })),
  );

const heldAt = ({ fittingId, clock }: PartClock): ReadonlyMap<string, number> => new Map([[fittingId, clock]]);

/** A pose in the vehicle frame as the same move made in world metres. */
const inWorld = (toWorld: RigidPose, pose: RigidPose): RigidPose =>
  composePoses(composePoses(toWorld, pose), invertPose(toWorld));

/**
 * Boxes of the vehicle frame, a part's or its kit's, in world metres, as the part stands at `pose` in the vehicle
 * frame and the build stands where it is placed or carried.
 */
const worldBoxes = ({ frame, carried }: VehicleRig, boxes: readonly ModelBox[], pose: RigidPose): readonly ModelBox[] =>
  boxes.map((box) => {
    const parked = transformBox(frame, poseBox(pose, box));
    return carried ? poseBox(carried, parked) : parked;
  });

/**
 * Pieces of the vehicle frame in world metres, the part standing at `pose` in the vehicle frame and the build where it
 * is placed or carried. Every move is a rotation, so winding stays outward; mirroring was done when the piece was placed.
 */
const worldHulls = ({ frame, carried }: VehicleRig, pieces: readonly ConvexSource[], pose: RigidPose): ConvexPiece[] =>
  pieces.map((piece) =>
    convexPiece(
      transformSource(piece, (vertex) => {
        const parked = transformPoint(frame, applyPose(pose, vertex));
        return carried ? applyPose(carried, parked) : parked;
      }),
    ),
  );

/** How many pieces in a row are prepared together. */
const RUN_PIECES = 16;

/** A stretch of a set of placed pieces in their order, and the box holding it where the set was placed. */
interface SourceRun {
  readonly sources: readonly ConvexSource[];
  readonly bounds: ModelBox;
}

/** A set of placed pieces in runs, and the box holding them all where the set was placed; absent for an empty set. */
interface SourceSet {
  readonly runs: readonly SourceRun[];
  readonly bounds: ModelBox | undefined;
}

/** By the array: placed geometry is never changed in place. */
const sourceSets = new WeakMap<readonly ConvexSource[], SourceSet>();

const setOfSources = (pieces: readonly ConvexSource[]): SourceSet => {
  let held = sourceSets.get(pieces);
  if (!held) {
    const runs = Array.from({ length: Math.ceil(pieces.length / RUN_PIECES) }, (_, run) => {
      const sources = pieces.slice(run * RUN_PIECES, (run + 1) * RUN_PIECES);
      const min: Vec3 = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
      const max: Vec3 = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
      for (const { vertices } of sources) {
        for (const vertex of vertices) {
          for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis]!, vertex[axis]!);
            max[axis] = Math.max(max[axis]!, vertex[axis]!);
          }
        }
      }
      return { sources, bounds: { min, max } };
    });
    const bounds = runs.length === 0 ? undefined : boundsOf(runs.flatMap((run) => boxCorners(run.bounds)));
    held = { runs, bounds };
    sourceSets.set(pieces, held);
  }
  return held;
};

/**
 * The world box of each set of pieces, moved as `worldHulls` moves them: a rigid move of a box's corners holds all it
 * carries. One box a set is moved, so the runs' own are moved only for a build a query comes near.
 */
const worldPieceBounds = (
  rig: VehicleRig,
  sets: readonly (readonly ConvexSource[])[],
  pose: RigidPose,
): ModelBox | undefined => {
  const boxes = worldBoxes(
    rig,
    sets.flatMap((pieces) => setOfSources(pieces).bounds ?? []),
    pose,
  );
  return boxes.length === 0 ? undefined : boundsOf(boxes.flatMap(boxCorners));
};

/** One set of pieces as its part stands, prepared run by run as each is first read. */
interface PosedPieces {
  readonly all: () => ConvexPiece[];
  readonly runs: (slot: string | undefined) => HullRun[];
}

/**
 * `worldHulls`, made on the first read: a shipped vehicle bakes thousands of pieces, and a carried one is projected
 * every step, while the cell projections read only its boxes. `made` says where the prepared runs are kept.
 */
const posedPieces = (
  rig: VehicleRig,
  pieces: readonly ConvexSource[],
  pose: RigidPose,
  made: () => (ConvexPiece[] | undefined)[],
): PosedPieces => {
  let kept: (ConvexPiece[] | undefined)[] | undefined;
  let all: ConvexPiece[] | undefined;
  const runAt = ({ sources }: SourceRun, at: number): ConvexPiece[] => {
    kept ??= made();
    kept[at] ??= worldHulls(rig, sources, pose);
    return kept[at]!;
  };
  return {
    all: () => {
      all ??= setOfSources(pieces).runs.flatMap(runAt);
      return all;
    },
    runs: (slot) =>
      setOfSources(pieces).runs.map((run, at) => ({
        slot,
        first: at * RUN_PIECES,
        bounds: worldBoxes(rig, [run.bounds], pose)[0]!,
        hulls: () => runAt(run, at),
      })),
  };
};

const posedKitPieces = (rig: VehicleRig, pieces: readonly ConvexSource[], pose: RigidPose): PosedPieces => {
  const made: (ConvexPiece[] | undefined)[] = [];
  return posedPieces(rig, pieces, pose, () => made);
};

const sameStance = (held: WorldPieces, { frame, carried }: VehicleRig, pose: RigidPose): boolean =>
  held.frame.yaw === frame.yaw &&
  held.frame.position.every((value, axis) => value === frame.position[axis]) &&
  (held.carried && carried ? samePose(held.carried, carried) : held.carried === carried) &&
  samePose(held.pose, pose);

/** `posedPieces` of a fitting's own, kept while its build's stance and its pose are what they were. */
const posedOwnPieces = (rig: VehicleRig, shape: FittingShape, pose: RigidPose): PosedPieces =>
  posedPieces(rig, shape.placed.pieces, pose, () => {
    if (!(shape.world && sameStance(shape.world, rig, pose))) {
      const { frame, carried } = rig;
      shape.world = { frame, carried, pose, runs: [] };
    }
    return shape.world.runs;
  });

/** A fitting's own collision and its kit's, in the vehicle frame with the part at rest: what moves with the part. */
const heldBy = ({ placed, stowed }: VehicleRig, index: number): readonly ModelBox[] => [
  ...placed[index]!.collision,
  ...stowed[index]!.flatMap(({ collision }) => collision),
];

/** The rig of a build where it is: where it is placed, or where what carries it has taken it. */
const rigBuild = (registry: Registry, vehicles: VehicleInstances, blockSize: number, vehicleId: number): VehicleRig => {
  const vehicle = vehicles.get(vehicleId);
  if (!vehicle) {
    throw new Error(`Unknown vehicle ${vehicleId}`);
  }
  return rigVehicle(registry, vehicle, blockSize, vehicles.carried(vehicleId)?.pose);
};

/** Each projected part's runs, held beside it: functions on it would make two projections of one build differ. */
const runsByPart = new WeakMap<VehiclePartProjection, () => HullRun[]>();

/**
 * A projected part's `hulls`, then each kit's in slot order, in stretches that are prepared only when read. It takes
 * only the very objects a projection returned: a copy of one has no runs, and throws.
 */
export const hullRunsOf = (part: VehiclePartProjection): readonly HullRun[] => runsByPart.get(part)!();

/** Projects only occupied fittings: vacant service sites have neither a model nor a part pick shape. */
const partsOfRig = (registry: Registry, vehicleId: number, rig: VehicleRig): readonly VehiclePartProjection[] => {
  const { vehicle, blockSize, carried } = rig;
  const toWorld = transformPose(rig.frame);
  const poses = posesOf(rig);
  return vehicle.fittings.map((fitting, index) => {
    const pose = poses.get(fitting.id)!;
    const moved = inWorld(toWorld, pose);
    const posed = carried ? composePoses(carried, moved) : moved;
    const shape = shapeOf(registry, fitting);
    const own = posedOwnPieces(rig, shape, pose);
    const kit = rig.stowed[index]!.map((body) => ({ body, pieces: posedKitPieces(rig, body.pieces, pose) }));
    const { reserved } = rig.placed[index]!;
    const part: VehiclePartProjection = {
      vehicleId,
      fittingId: fitting.id,
      item: fitting.item,
      model: reserved ? undefined : registry.items.get(fitting.item.type)?.model,
      ...(reserved ? { reserved: worldBoxes(rig, [reserved], pose)[0]! } : {}),
      transform: vehicleFittingTransform(vehicle, fitting, blockSize),
      pose: posed,
      boxes: worldBoxes(rig, rig.placed[index]!.collision, pose),
      boxFrame: composePoses(posed, toWorld),
      ownBoxes: rig.placed[index]!.collision,
      get hulls() {
        return own.all();
      },
      get pieceBounds() {
        return worldPieceBounds(rig, [shape.placed.pieces, ...rig.stowed[index]!.map(({ pieces }) => pieces)], pose);
      },
      stowed: kit.map(({ body: { slot, item, collision, aim }, pieces }) => ({
        slot,
        item,
        boxes: worldBoxes(rig, collision, pose),
        aimBoxes: worldBoxes(rig, aim, pose),
        ownAimBoxes: aim,
        get hulls() {
          return pieces.all();
        },
      })),
    };
    runsByPart.set(part, () => [...own.runs(undefined), ...kit.flatMap(({ body, pieces }) => pieces.runs(body.slot))]);
    return part;
  });
};

/**
 * A build's parts where it is placed, whatever carries it: for a build no store holds yet, and for the drawing, whose
 * meshes are built at the placement and moved from there.
 */
export const projectVehicleParts = (
  registry: Registry,
  vehicleId: number,
  vehicle: VehicleInstance,
  blockSize: number,
): readonly VehiclePartProjection[] => partsOfRig(registry, vehicleId, rigVehicle(registry, vehicle, blockSize));

/** A stored build's parts where it is, which is what blocks, is picked and is worked on. */
export const projectBuild = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  vehicleId: number,
): readonly VehiclePartProjection[] =>
  partsOfRig(registry, vehicleId, rigBuild(registry, vehicles, blockSize, vehicleId));

/**
 * Each fitting's pose in world metres, as `VehiclePartProjection.pose`, with the parts in `held` partway along their
 * motion and the rest as saved, so a part can be drawn swinging while the vehicle itself stands shut or open.
 */
export const vehiclePartPoses = (
  registry: Registry,
  vehicle: VehicleInstance,
  blockSize: number,
  held: ReadonlyMap<string, number>,
): ReadonlyMap<string, RigidPose> => {
  const rig = rigVehicle(registry, vehicle, blockSize);
  const toWorld = transformPose(rig.frame);
  return new Map([...posesOf(rig, held)].map(([id, pose]) => [id, inWorld(toWorld, pose)]));
};

/** The fittings that move with the part in `fittingId`, itself included, as places in the rig. */
const swungWith = ({ placed }: VehicleRig, fittingId: string): readonly number[] => {
  const swung = carriedWith(placed, fittingId);
  return placed.flatMap(({ id }, index) => (swung.has(id) ? [index] : []));
};

/**
 * The cells the part in `fittingId` and what it carries, kit included, take up at each of `clocks`, and between each
 * clock and the next: the bounds holding a box at both, so a swing looked at in steps still covers the cells it passes.
 */
const swungCells = (rig: VehicleRig, fittingId: string, clocks: readonly number[]): Vec3[] => {
  const indices = swungWith(rig, fittingId);
  const cells = new Map<string, Vec3>();
  let previous: readonly ModelBox[] | undefined;
  for (const clock of clocks) {
    const poses = posesOf(rig, heldAt({ fittingId, clock }));
    const boxes = indices.flatMap((index) => worldBoxes(rig, heldBy(rig, index), poses.get(rig.placed[index]!.id)!));
    boxes.forEach((box, at) => {
      const held = previous ? boundsOf([...boxCorners(previous[at]!), ...boxCorners(box)]) : box;
      for (const cell of cellsOfBox(held, rig.blockSize)) {
        cells.set(cell.join(','), cell);
      }
    });
    previous = boxes;
  }
  return [...cells.values()];
};

/** A fitting's own pieces and its kit's, in the vehicle frame with the part at rest, as `heldBy` gives boxes. */
const heldPiecesOf = ({ placed, stowed }: VehicleRig, index: number): readonly ConvexSource[] => [
  ...placed[index]!.pieces,
  ...stowed[index]!.flatMap(({ pieces }) => pieces),
];

/** The pieces the part in `fittingId` and what it carries have at each of `clocks`, in world metres. */
const swungHulls = (rig: VehicleRig, fittingId: string, clocks: readonly number[]): ConvexPiece[] => {
  const indices = swungWith(rig, fittingId);
  return clocks.flatMap((clock) => {
    const poses = posesOf(rig, heldAt({ fittingId, clock }));
    return indices.flatMap((index) => worldHulls(rig, heldPiecesOf(rig, index), poses.get(rig.placed[index]!.id)!));
  });
};

/** One part of a stored build. */
interface BuildPart {
  readonly vehicleId: number;
  readonly fittingId: string;
}

/**
 * The convex pieces a part and what it carries have partway along its motion, the rest of the vehicle as saved and the
 * build where it is. Only the pieces are what the part is solid with, as `vehiclePartCellsAt` gives its cells.
 */
export const vehiclePartHullsAt = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId, clock }: BuildPart & PartClock,
): readonly ConvexPiece[] => swungHulls(rigBuild(registry, vehicles, blockSize, vehicleId), fittingId, [clock]);

/** Whether a piece in world metres comes within `margin` metres of what is asked after. */
export type PieceMeets = (piece: ConvexPiece, margin: number) => boolean;

/** Whether anything a part and what it carries pass through as it opens meets what `meets` asks after. */
export type Swing = (meets: PieceMeets) => boolean;

/** Travel in metres between two looks at which a swing that still comes near something is taken to meet it. */
const SWING_GRAIN = 0.04;

/** A part's way between shut and open, the build where it is. */
export interface PartSweep {
  /** Whether anything it passes through meets what `meets` asks after, whichever way it goes. */
  readonly meets: Swing;
  /** A box in world metres holding all of it on the way. */
  readonly bounds: ModelBox;
  /**
   * Whether it gets to its stop, or back to rest, past `fixed`: clear of each, or drawing out of one it starts against
   * without ever pressing further in, and clear of them all where it ends.
   */
  readonly passes: (fixed: readonly ConvexPiece[], opening: boolean) => boolean;
}

/** The cosine of half the angle of the turn from one pose to another. */
const halfTurnCos = ({ rotation: a }: RigidPose, { rotation: b }: RigidPose): number =>
  Math.sqrt(Math.max(0, 1 + a.reduce((trace, value, at) => trace + value * b[at]!, 0))) / 2;

const boundsMeet = (a: ModelBox, b: ModelBox): boolean =>
  [0, 1, 2].every((axis) => a.min[axis]! <= b.max[axis]! && a.max[axis]! >= b.min[axis]!);

const grownBounds = (boxes: readonly ModelBox[], by: number): ModelBox => {
  const { min, max } = boundsOf(boxes.flatMap(boxCorners));
  return { min: min.map((value) => value - by) as Vec3, max: max.map((value) => value + by) as Vec3 };
};

/**
 * The swing of a part's pieces from rest to its stop. A stretch of the swing is looked at in its middle, where no point
 * of a piece is further than half the stretch's travel from anywhere it goes, so pieces that come no nearer than that
 * pass nothing. A stretch that does come nearer is halved until it is short, so nothing is missed. The margin counts
 * along each axis by itself, so a part is refused a few centimetres before its drawn shape would be, most beside a
 * corner.
 *
 * A part already against something, as a door the solver left resting on a wall, comes that near from the start. It
 * passes such a piece only where each stretch draws it off along one of the ways it was least pressed in.
 */
export const vehiclePartSweep = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId }: BuildPart,
): PartSweep => {
  const rig = rigBuild(registry, vehicles, blockSize, vehicleId);
  const clocks = swingClocks(rig, fittingId, (index) => heldPiecesOf(rig, index).flatMap(({ vertices }) => vertices));
  const looks = new Map<number, readonly ConvexPiece[]>();
  const lookAt = (clock: number): readonly ConvexPiece[] => {
    let pieces = looks.get(clock);
    if (!pieces) {
      pieces = swungHulls(rig, fittingId, [clock]);
      looks.set(clock, pieces);
    }
    return pieces;
  };
  const meetsBetween = (meets: PieceMeets, from: number, to: number, travel: number): boolean => {
    const middle = (from + to) / 2;
    const margin = travel / 2;
    if (!lookAt(middle).some((piece) => meets(piece, margin))) {
      return false;
    }
    return (
      travel <= SWING_GRAIN || meetsBetween(meets, from, middle, margin) || meetsBetween(meets, middle, to, margin)
    );
  };
  const turnOf = (from: number, to: number): number => {
    const [a, b] = [from, to].map((clock) => posesOf(rig, heldAt({ fittingId, clock })).get(fittingId)!);
    return halfTurnCos(a!, b!);
  };
  /** Whether the piece `at` of the swing gets along `path` past `obstacle`. */
  const pieceGetsPast = (at: number, obstacle: ConvexPiece, path: readonly number[]): boolean => {
    const end = path.at(-1)!;
    // The ways it is drawing off along, while it has not yet come clear.
    let drawing: readonly Readonly<Vec3>[] | undefined = leastOverlapAxes(lookAt(path[0]!)[at]!, obstacle);
    const between = (from: number, to: number, travel: number): boolean => {
      const middle = (from + to) / 2;
      const piece = lookAt(middle)[at]!;
      if (!piecesOverlap(piece, obstacle, travel / 2)) {
        drawing = undefined;
        return true;
      }
      if (drawing) {
        const stretch = [lookAt(from)[at]!, piece, lookAt(to)[at]!] as const;
        const cos = turnOf(from, to);
        const held = drawing.filter((axis) => neverPressesDeeper(stretch, axis, cos));
        if (held.length > 0) {
          drawing = held;
          return true;
        }
      }
      return travel > SWING_GRAIN && between(from, middle, travel / 2) && between(middle, to, travel / 2);
    };
    return (
      path.slice(1).every((to, step) => between(path[step]!, to, rig.blockSize)) &&
      !(drawing && piecesOverlap(lookAt(end)[at]!, obstacle))
    );
  };
  // `swingClocks` cuts the swing so that no point travels further than a block between two clocks, and between each
  // stage and the next, so one stretch turns or slides one way.
  let reaches: readonly ModelBox[] | undefined;
  /** Where each piece gets to on the way, in world metres. */
  const reachOf = (): readonly ModelBox[] => {
    reaches ??= lookAt(0).map((_, at) =>
      grownBounds(
        clocks.map((clock) => lookAt(clock)[at]!.bounds),
        rig.blockSize,
      ),
    );
    return reaches;
  };
  return {
    meets: (meets) => clocks.slice(1).some((to, at) => meetsBetween(meets, clocks[at]!, to, rig.blockSize)),
    get bounds() {
      return grownBounds(reachOf(), 0);
    },
    passes: (fixed, opening) => {
      const path = opening ? clocks : [...clocks].reverse();
      return fixed.every((obstacle) =>
        reachOf().every((reach, at) => !boundsMeet(reach, obstacle.bounds) || pieceGetsPast(at, obstacle, path)),
      );
    },
  };
};

/**
 * The cells a part and what it carries take up partway along its motion, the rest of the vehicle as saved and the
 * build where it is.
 */
export const vehiclePartCellsAt = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId, clock }: BuildPart & PartClock,
): readonly Vec3[] => swungCells(rigBuild(registry, vehicles, blockSize, vehicleId), fittingId, [clock]);

/**
 * The cells a part and what it carries pass through as it opens from rest to its stop, the build where it is. It is
 * looked at often enough that no point of it moves more than a cell between looks, so the spacing is the world's own
 * grain.
 */
export const vehiclePartSwing = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId }: BuildPart,
): readonly Vec3[] => {
  const rig = rigBuild(registry, vehicles, blockSize, vehicleId);
  const corners = (index: number): readonly Readonly<Vec3>[] => heldBy(rig, index).flatMap(boxCorners);
  return swungCells(rig, fittingId, swingClocks(rig, fittingId, corners));
};

/** The boxes a part and what it carries have partway along its motion, in world metres. */
export const vehiclePartBoxesAt = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId, clock }: BuildPart & PartClock,
): readonly ModelBox[] => {
  const rig = rigBuild(registry, vehicles, blockSize, vehicleId);
  const poses = posesOf(rig, heldAt({ fittingId, clock }));
  return swungWith(rig, fittingId).flatMap((index) =>
    worldBoxes(rig, heldBy(rig, index), poses.get(rig.placed[index]!.id)!),
  );
};

/**
 * A box in world metres holding all a shut part and what it carries pass through as it opens, found from the motion's
 * stages alone: cheap beside the swing itself, and never smaller.
 */
export const vehiclePartReach = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId }: BuildPart,
): ModelBox => {
  const rig = rigBuild(registry, vehicles, blockSize, vehicleId);
  const { motion, points } = swingPoints(rig, fittingId, (index) => heldBy(rig, index).flatMap(boxCorners));
  const reach = sweepReach(motion, points);
  const shut = boundsOf(
    vehiclePartBoxesAt(registry, vehicles, blockSize, { vehicleId, fittingId, clock: 0 }).flatMap(boxCorners),
  );
  return {
    min: shut.min.map((value) => value - reach) as Vec3,
    max: shut.max.map((value) => value + reach) as Vec3,
  };
};

/**
 * The motion of the part in `fittingId` and the points `pointsOf` gives of what swings with it, where the motion's
 * stages are given: shut, and without whatever carries the part.
 */
const swingPoints = (rig: VehicleRig, fittingId: string, pointsOf: (index: number) => readonly Readonly<Vec3>[]) => {
  const motion = rig.placed.find(({ id }) => id === fittingId)?.motion;
  if (!motion) {
    throw new Error(`Vehicle fitting ${fittingId} does not move`);
  }
  const rest = posesOf(rig, heldAt({ fittingId, clock: 0 }));
  const uncarried = invertPose(rest.get(fittingId)!);
  const points = swungWith(rig, fittingId).flatMap((index) =>
    pointsOf(index).map((point) => applyPose(composePoses(uncarried, rest.get(rig.placed[index]!.id)!), point)),
  );
  return { motion, points };
};

/**
 * The clocks a part's opening is looked at, so no point `pointsOf` gives of a swung fitting, in the vehicle frame with
 * the part at rest, moves more than a block between two.
 */
const swingClocks = (
  rig: VehicleRig,
  fittingId: string,
  pointsOf: (index: number) => readonly Readonly<Vec3>[],
): readonly number[] => {
  const { motion, points } = swingPoints(rig, fittingId, pointsOf);
  return sweepClocks(motion, points, rig.blockSize);
};

/**
 * The cells an item of type `type` would block seated in slot `slot` of a part, the part as it stands and the build where
 * it is, as the projection places kit that is there.
 */
export const seatedKitCells = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId, slot, type }: BuildPart & { readonly slot: string; readonly type: string },
): readonly Vec3[] => {
  const rig = rigBuild(registry, vehicles, blockSize, vehicleId);
  const fitting = rig.vehicle.fittings.find(({ id }) => id === fittingId);
  if (!fitting) {
    throw new Error(`Unknown vehicle fitting ${vehicleId}/${fittingId}`);
  }
  const boxes = worldBoxes(rig, seatedBoxes(registry, fitting, { slot, type }), posesOf(rig).get(fittingId)!);
  const cells = new Map<string, Vec3>();
  for (const box of boxes) {
    for (const cell of cellsOfBox(box, blockSize)) {
      cells.set(cell.join(','), cell);
    }
  }
  return [...cells.values()];
};

/** The convex pieces an item of type `type` would have seated in slot `slot` of a part, as `seatedKitCells` places its cells. */
export const seatedKitHulls = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId, slot, type }: BuildPart & { readonly slot: string; readonly type: string },
): readonly ConvexPiece[] => {
  const rig = rigBuild(registry, vehicles, blockSize, vehicleId);
  const fitting = rig.vehicle.fittings.find(({ id }) => id === fittingId);
  if (!fitting) {
    throw new Error(`Unknown vehicle fitting ${vehicleId}/${fittingId}`);
  }
  return worldHulls(rig, seatedPieces(registry, fitting, { slot, type }), posesOf(rig).get(fittingId)!);
};

/** The cells of `blockSize` a box in world metres reaches into. */
export const cellsOfBox = function* ({ min, max }: ModelBox, blockSize: number): IterableIterator<Vec3> {
  for (let y = Math.floor(min[1] / blockSize); y < Math.ceil(max[1] / blockSize); y += 1) {
    for (let z = Math.floor(min[2] / blockSize); z < Math.ceil(max[2] / blockSize); z += 1) {
      for (let x = Math.floor(min[0] / blockSize); x < Math.ceil(max[0] / blockSize); x += 1) {
        yield [x, y, z];
      }
    }
  }
};
