import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { Item } from './items.ts';
import type { Rect } from './site.ts';
import type { SkyBlocker } from './skylight.ts';
import { stowedMasses } from './stowage.ts';
import {
  type AssembledVehicle,
  assembledVehicle,
  loadVehicleBlueprint,
  type PlacedFitting,
  placeFitting,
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
  sweepClocks,
} from './vehiclePose.ts';

interface VehicleFittingTransform {
  /** The fitting model's origin in world metres. */
  readonly position: Vec3;
  /** Rotation about world up, from the content vehicle frame. */
  readonly yaw: number;
  /** Content reflection remains a reflection after the vehicle turns. */
  readonly mirror: boolean;
}

export interface VehiclePartProjection {
  readonly vehicleId: number;
  readonly fittingId: string;
  readonly item: Item;
  readonly model: string | undefined;
  readonly transform: VehicleFittingTransform;
  /**
   * How far the part stands moved from where it is built, in world metres: its own motion and what it rests on
   * (`vehiclePose.ts`, `fittingPoses`). Applied after `transform`; identity for a part at rest.
   */
  readonly pose: RigidPose;
  /**
   * Baked collision boxes in world metres, each the bounds of its box as the part stands posed, so an open door
   * blocks where it stands open; picking, occupancy, sight and sound share these.
   */
  readonly boxes: readonly ModelBox[];
}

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

/** A blueprint's collision boxes parked at `position` with `facing`, in world metres, turned as a placed build's are. */
export const parkedBoxes = (registry: Registry, { blueprint, position, facing }: Parked): ModelBox[] => {
  const yaw = yawForFacing(facing);
  return loadVehicleBlueprint(registry, blueprint).fittings.flatMap(({ collision }) =>
    collision.map((box) =>
      boundsOf(
        boxCorners(box).map((corner): Vec3 => {
          const [x, z] = turned(yaw, corner);
          return [position[0] + x, position[1] + corner[1], position[2] + z];
        }),
      ),
    ),
  );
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

/** The vehicle frame in world metres, as a rigid move, so a pose in the vehicle frame can be carried into the world. */
const vehicleFramePose = (frame: VehicleFittingTransform): RigidPose => {
  const [cos, sin] = [Math.round(Math.cos(frame.yaw)), Math.round(Math.sin(frame.yaw))];
  return { rotation: [cos, 0, sin, 0, 1, 0, -sin, 0, cos], translation: frame.position };
};

/** Where a build is placed: its vehicle frame in world metres, before anything carries it. */
const placedFrame = (vehicle: VehicleInstance, blockSize: number): VehicleFittingTransform => ({
  position: vehicle.origin.map((value) => value * blockSize) as Vec3,
  yaw: yawForFacing(vehicle.facing),
  mirror: false,
});

/**
 * A stored build's frame in world metres where it is: where it is placed, then carried wherever its mover has taken it.
 * A point given in the vehicle frame lands through this where the build's cells and picks put it.
 */
export const buildFramePose = (vehicles: VehicleInstances, blockSize: number, vehicleId: number): RigidPose => {
  const vehicle = vehicles.get(vehicleId);
  if (!vehicle) {
    throw new Error(`Unknown vehicle ${vehicleId}`);
  }
  const placed = vehicleFramePose(placedFrame(vehicle, blockSize));
  const carried = vehicles.carried(vehicleId)?.pose;
  return carried ? composePoses(carried, placed) : placed;
};

/** A vehicle's fittings placed in its own frame, and that frame in the world, from which any pose of its parts is read. */
interface VehicleRig {
  readonly vehicle: VehicleInstance;
  readonly placed: readonly PlacedFitting[];
  readonly frame: VehicleFittingTransform;
  /** The world's cell size in metres, the grain every obstruction is counted in. */
  readonly blockSize: number;
  /** The move that carries the build away from its placement (`vehicleInstances.ts`, `CarriedVehicle`), if one does. */
  readonly carried: RigidPose | undefined;
}

/** Each of the build's fittings with its part's model, collision and capabilities resolved. */
export const placedFittings = (registry: Registry, vehicle: VehicleInstance): readonly PlacedFitting[] =>
  vehicle.fittings.map((fitting) =>
    placeFitting(registry, {
      id: fitting.id,
      at: fitting.at,
      ...(fitting.mirror ? { mirror: true } : {}),
      supportedBy: fitting.supportedBy,
      ...(fitting.drive ? { drive: fitting.drive } : {}),
      part: fitting.item.type,
      ...(fitting.item.cargo ? { cargo: fitting.item.cargo } : {}),
    }),
  );

/** The build as one rigid body at rest, as it stands now: its fittings and the kit stowed in them. */
export const assembledBuild = (registry: Registry, vehicle: VehicleInstance): AssembledVehicle =>
  assembledVehicle(
    vehicle.blueprint ?? vehicle.placementKey,
    placedFittings(registry, vehicle),
    vehicle.fittings.flatMap((fitting) => stowedMasses(registry, fitting)),
  );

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
  frame: placedFrame(vehicle, blockSize),
});

/** One part held part of the way along its motion: `clock` 0 shut, 1 open. */
interface PartClock {
  readonly fittingId: string;
  readonly clock: number;
}

/** Where a fitting stands as saved: shut or at its stop. */
export const savedClock = ({ open }: Pick<VehicleInstance['fittings'][number], 'open'>): number => (open ? 1 : 0);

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
 * One fitting's collision in world metres, as it stands at `pose` in the vehicle frame and the build stands where it
 * is placed or carried.
 */
const worldBoxes = ({ placed, frame, carried }: VehicleRig, index: number, pose: RigidPose): readonly ModelBox[] =>
  placed[index]!.collision.map((box) => {
    const parked = transformBox(frame, poseBox(pose, box));
    return carried ? poseBox(carried, parked) : parked;
  });

/** The rig of a build where it is: where it is placed, or where what carries it has taken it. */
const rigBuild = (registry: Registry, vehicles: VehicleInstances, blockSize: number, vehicleId: number): VehicleRig => {
  const vehicle = vehicles.get(vehicleId);
  if (!vehicle) {
    throw new Error(`Unknown vehicle ${vehicleId}`);
  }
  return rigVehicle(registry, vehicle, blockSize, vehicles.carried(vehicleId)?.pose);
};

/** Projects only occupied fittings: vacant service sites have neither a model nor a part pick shape. */
const partsOfRig = (registry: Registry, vehicleId: number, rig: VehicleRig): readonly VehiclePartProjection[] => {
  const { vehicle, blockSize, carried } = rig;
  const toWorld = vehicleFramePose(rig.frame);
  const poses = posesOf(rig);
  return vehicle.fittings.map((fitting, index) => {
    const pose = poses.get(fitting.id)!;
    const moved = inWorld(toWorld, pose);
    return {
      vehicleId,
      fittingId: fitting.id,
      item: fitting.item,
      model: registry.items.get(fitting.item.type)?.model,
      transform: vehicleFittingTransform(vehicle, fitting, blockSize),
      pose: carried ? composePoses(carried, moved) : moved,
      boxes: worldBoxes(rig, index, pose),
    };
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

function* partsOfBuilds(
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  standing: boolean,
): IterableIterator<VehiclePartProjection> {
  for (const [vehicleId] of vehicles.records) {
    if (vehicles.stands(vehicleId) === standing) {
      yield* projectBuild(registry, vehicles, blockSize, vehicleId);
    }
  }
}

/**
 * The parts of every build that stands, where it is placed or carried to. These block cells, and they change only
 * with the collection's revision.
 */
export const standingParts = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
): IterableIterator<VehiclePartProjection> => partsOfBuilds(registry, vehicles, blockSize, true);

/**
 * The parts of every build that does not stand, where it is: one that moves, or one that stopped where a body is.
 * They block no cell, so only what follows a build live asks.
 */
export const passableParts = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
): IterableIterator<VehiclePartProjection> => partsOfBuilds(registry, vehicles, blockSize, false);

/** The cells a stored build blocks where it is, or would once it stands there. */
export const buildCells = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  vehicleId: number,
): readonly Vec3[] =>
  projectBuild(registry, vehicles, blockSize, vehicleId).flatMap(({ boxes }) =>
    boxes.flatMap((box) => [...cellsOfBox(box, blockSize)]),
  );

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
  const toWorld = vehicleFramePose(rig.frame);
  return new Map([...posesOf(rig, held)].map(([id, pose]) => [id, inWorld(toWorld, pose)]));
};

/**
 * The cells the part in `fittingId` and what it carries take up at each of `clocks`, and between each clock and the
 * next: the bounds holding a box at both, so a swing looked at in steps still covers the cells it passes.
 */
const swungCells = (rig: VehicleRig, fittingId: string, clocks: readonly number[]): Vec3[] => {
  const swung = carriedWith(rig.placed, fittingId);
  const indices = rig.placed.flatMap(({ id }, index) => (swung.has(id) ? [index] : []));
  const cells = new Map<string, Vec3>();
  let previous: readonly ModelBox[] | undefined;
  for (const clock of clocks) {
    const poses = posesOf(rig, heldAt({ fittingId, clock }));
    const boxes = indices.flatMap((index) => worldBoxes(rig, index, poses.get(rig.placed[index]!.id)!));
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

/** One part of a stored build. */
interface BuildPart {
  readonly vehicleId: number;
  readonly fittingId: string;
}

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
  const motion = rig.placed.find(({ id }) => id === fittingId)?.motion;
  if (!motion) {
    throw new Error(`Vehicle fitting ${fittingId} does not move`);
  }
  // The swung corners where the motion's stages are given: shut, and without whatever carries the part.
  const rest = posesOf(rig, heldAt({ fittingId, clock: 0 }));
  const uncarried = invertPose(rest.get(fittingId)!);
  const swung = carriedWith(rig.placed, fittingId);
  const points = rig.placed.flatMap(({ id, collision }) =>
    swung.has(id)
      ? collision.flatMap((box) =>
          boxCorners(box).map((corner) => applyPose(composePoses(uncarried, rest.get(id)!), corner)),
        )
      : [],
  );
  return swungCells(rig, fittingId, sweepClocks(motion, points, blockSize));
};

const cellsOfBox = function* ({ min, max }: ModelBox, blockSize: number): IterableIterator<Vec3> {
  for (let y = Math.floor(min[1] / blockSize); y < Math.ceil(max[1] / blockSize); y += 1) {
    for (let z = Math.floor(min[2] / blockSize); z < Math.ceil(max[2] / blockSize); z += 1) {
      for (let x = Math.floor(min[0] / blockSize); x < Math.ceil(max[0] / blockSize); x += 1) {
        yield [x, y, z];
      }
    }
  }
};

export const vehiclePartAt = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  cell: Readonly<Vec3>,
): VehiclePartProjection | undefined => {
  for (const part of standingParts(registry, vehicles, blockSize)) {
    if (
      part.boxes.some(({ min, max }) =>
        cell.every(
          (value, axis) => value >= Math.floor(min[axis]! / blockSize) && value < Math.ceil(max[axis]! / blockSize),
        ),
      )
    ) {
      return part;
    }
  }
  return undefined;
};

/** Physical cells derived from the same occupied fitting boxes as rendering and picking. */
export function* vehicleCells(
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
): IterableIterator<Vec3> {
  for (const { boxes } of standingParts(registry, vehicles, blockSize)) {
    for (const box of boxes) {
      yield* cellsOfBox(box, blockSize);
    }
  }
}

/** Derived physical cells from the same occupied fitting boxes as rendering and picking. */
export type VehicleObstructionChannel = 'sight' | 'light' | 'sound' | 'combat';

interface OccupiedVehicleCell {
  readonly at: Readonly<Vec3>;
  readonly owners: Set<number>;
  strength: number;
}

/** A warmed cell query over one channel; its key is the collection revision, never a stale part snapshot. */
export class VehicleOccupancy {
  /** Each occupied cell's owners, and the largest share of the channel its parts stop there. */
  private readonly cells = new Map<number, Map<number, Map<number, OccupiedVehicleCell>>>();
  // Preserve first-claim order for blocker runs independently of the numeric lookup index.
  private readonly orderedCells: OccupiedVehicleCell[] = [];
  private seenVersion = -1;
  private runs: { version: number; boxes: readonly SkyBlocker[] } = { version: -1, boxes: [] };

  private readonly registry: Registry;
  private readonly vehicles: VehicleInstances;
  private readonly blockSize: number;
  private readonly channel: VehicleObstructionChannel | undefined;

  constructor(registry: Registry, vehicles: VehicleInstances, blockSize: number, channel?: VehicleObstructionChannel) {
    this.registry = registry;
    this.vehicles = vehicles;
    this.blockSize = blockSize;
    this.channel = channel;
  }

  /** The vehicle collection's revision, which every answer here follows. */
  get version(): number {
    return this.vehicles.version;
  }

  isSolid(x: number, y: number, z: number): boolean {
    this.rebuild();
    return this.cells.get(x)?.get(y)?.has(z) ?? false;
  }

  /**
   * The occupied cells as vertical runs of one strength, one box per unbroken run in a column, in blocks; a run's
   * shade is the share of the channel its cells stop.
   */
  boxes(): readonly SkyBlocker[] {
    this.rebuild();
    if (this.runs.version !== this.seenVersion) {
      const columns = new Map<string, { y: number; strength: number }[]>();
      for (const {
        at: [x, y, z],
        strength,
      } of this.orderedCells) {
        const column = `${x},${z}`;
        const heights = columns.get(column);
        if (heights) {
          heights.push({ y, strength });
        } else {
          columns.set(column, [{ y, strength }]);
        }
      }
      const boxes: SkyBlocker[] = [];
      for (const [column, heights] of columns) {
        const [x, z] = column.split(',').map(Number) as [number, number];
        heights.sort((a, b) => a.y - b.y);
        let start = 0;
        for (let at = 1; at <= heights.length; at++) {
          const [previous, next] = [heights[at - 1]!, heights[at]];
          if (next?.y !== previous.y + 1 || next.strength !== previous.strength) {
            boxes.push({
              min: [x, heights[start]!.y, z],
              max: [x + 1, previous.y + 1, z + 1],
              shade: previous.strength,
            });
            start = at;
          }
        }
      }
      this.runs = { version: this.seenVersion, boxes };
    }
    return this.runs.boxes;
  }

  /** Solid because of some vehicle other than this one, so a car's own body can be ignored without ignoring its neighbours. */
  isSolidExcept(vehicleId: number, x: number, y: number, z: number): boolean {
    this.rebuild();
    const owners = this.cells.get(x)?.get(y)?.get(z)?.owners;
    return owners !== undefined && [...owners].some((owner) => owner !== vehicleId);
  }

  /** Solid because of this vehicle, whatever else shares the cell. */
  isSolidFor(vehicleId: number, x: number, y: number, z: number): boolean {
    this.rebuild();
    return this.cells.get(x)?.get(y)?.get(z)?.owners.has(vehicleId) ?? false;
  }

  private rebuild(): void {
    if (this.seenVersion === this.vehicles.version) {
      return;
    }
    this.cells.clear();
    this.orderedCells.length = 0;
    for (const part of standingParts(this.registry, this.vehicles, this.blockSize)) {
      const strength = this.shareOf(part);
      if (strength > 0) {
        this.claimCells(part.vehicleId, part.boxes, strength);
      }
    }
    this.seenVersion = this.vehicles.version;
  }

  /** How much of the channel a part stops: all of it with no channel, its content share or flag otherwise. */
  shareOf(part: VehiclePartProjection): number {
    return this.channel ? Number(this.registry.items.get(part.item.type)?.vehicle?.obstruction[this.channel] ?? 0) : 1;
  }

  private claimCells(vehicleId: number, boxes: readonly ModelBox[], strength: number): void {
    for (const box of boxes) {
      for (const [x, y, z] of cellsOfBox(box, this.blockSize)) {
        let ys = this.cells.get(x);
        if (!ys) {
          ys = new Map();
          this.cells.set(x, ys);
        }
        let zs = ys.get(y);
        if (!zs) {
          zs = new Map();
          ys.set(y, zs);
        }
        const cell = zs.get(z);
        if (cell) {
          cell.owners.add(vehicleId);
          cell.strength = Math.max(cell.strength, strength);
        } else {
          const claimed: OccupiedVehicleCell = { at: [x, y, z], owners: new Set([vehicleId]), strength };
          zs.set(z, claimed);
          this.orderedCells.push(claimed);
        }
      }
    }
  }
}
