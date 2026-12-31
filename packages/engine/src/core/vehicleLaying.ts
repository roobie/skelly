/**
 * Where everything a part job on a vehicle moves comes to lie: the part that leaves, the things in the way of the car
 * or of its new wheel, and what rested on them. Worked out on the world as the job will leave it, moving nothing, so
 * Start, going on and the end ask one question. See `packages/deadvox/docs/vehicles.md`, "A car without wheels".
 */
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import { type PileMove, pilesWhere, planVehicleRemovalPiles } from './furnitureMove.ts';
import type { Inventory } from './inventory.ts';
import type { SolidAt } from './raycast.ts';
import type { VehicleInstance, VehicleInstances } from './vehicleInstances.ts';
import { KeptGeometry, shapeKey } from './vehicleKept.ts';
import { VehicleOccupancy } from './vehicleOccupancy.ts';
import { VehicleParts } from './vehicleParts.ts';
import type { RigidPose } from './vehiclePose.ts';
import { blockingBoxes } from './vehicleProjection.ts';

export interface LayingWorld {
  /** Holds the piles and the furniture. */
  readonly inventory: Inventory;
  /** Terrain; furniture may be in it, vehicles are not. */
  readonly solid: SolidAt;
  /** The lowest row anything falls to. */
  readonly floorY: number;
  readonly blockSize: number;
  readonly feet: Vec3 | undefined;
  /** Whether the player can pick up what lies in a cell. */
  readonly reachable: (pos: Readonly<Vec3>) => boolean;
  /** Told of each box before the piles resting on it are looked for. */
  readonly readBox?: (pos: Readonly<Vec3>, size: Readonly<Vec3>) => void;
}

export interface LayingJob {
  readonly vehicleId: number;
  /** The fittings the job leaves the build with. */
  readonly after: VehicleInstance['fittings'];
  /** Where the car is carried as the job ends, when it moves. */
  readonly carried?: RigidPose | undefined;
  /** The cells on and under the car, where nothing is laid. */
  readonly keepClear?: SolidAt | undefined;
}

/** Whether a part of this type is one the car stands on. */
export const rolls = (registry: Registry, type: string | undefined): boolean => {
  const capabilities = type === undefined ? undefined : registry.items.get(type)?.vehicle?.capabilities;
  return capabilities?.some((capability) => capability === 'wheel' || capability === 'track') === true;
};

interface CellBox {
  readonly pos: Vec3;
  readonly size: Vec3;
}

/** The boxes of cells a fitted part blocks. */
const cellBoxes = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  { vehicleId, fittingId }: { vehicleId: number; fittingId: string },
): CellBox[] =>
  blockingBoxes(
    VehicleParts.of(registry, vehicles, blockSize)
      .partsOf(vehicleId)
      .find((part) => part.fittingId === fittingId)!,
  ).map(({ min, max }) => {
    const pos = min.map((value) => Math.floor(value / blockSize)) as Vec3;
    return { pos, size: max.map((value, axis) => Math.ceil(value / blockSize) - pos[axis]!) as Vec3 };
  });

const inBoxes =
  (boxes: readonly CellBox[]): SolidAt =>
  (x, y, z) =>
    boxes.some(({ pos, size }) =>
      [x, y, z].every((value, axis) => value >= pos[axis]! && value < pos[axis]! + size[axis]!),
    );

export interface Laying {
  /** The moves of the piles, and of the part that comes off, or why there is nowhere to lay them. */
  readonly plan: PileMove[] | string;
  /** The spare being fitted lies among what is in the way, so the plan is that spare's and no other's. */
  readonly spareInWay: boolean;
}

/** Every cell of the columns `cells` stand in, and whatever `also` covers. */
const columnsOf = (cells: readonly Readonly<Vec3>[], also: SolidAt | undefined): SolidAt => {
  const columns = new Set(cells.map(([x, , z]) => `${x},${z}`));
  return (x, y, z) => columns.has(`${x},${z}`) || also?.(x, y, z) === true;
};

/** The build as the job leaves it, alone, and the cells it then fills; `kept` carries them on to the next judgement. */
const leftBehind = (
  { inventory, blockSize }: LayingWorld,
  { vehicleId, after, carried }: LayingJob,
  kept: KeptGeometry,
) => {
  const { registry, vehicles } = inventory;
  const key = `left:${shapeKey(registry, after)}:${JSON.stringify(carried)}:${blockSize}`;
  return kept.get(vehicles, vehicleId, key, () => {
    const only = vehicles.alone(vehicleId, after, carried);
    return { only, left: VehicleOccupancy.of(registry, only, blockSize) };
  });
};

export const planLaying = (world: LayingWorld, job: LayingJob, kept = new KeptGeometry()): Laying => {
  const { vehicleId, after, carried, keepClear } = job;
  const { inventory, blockSize, readBox } = world;
  const { registry, vehicles } = inventory;
  const had = vehicles.get(vehicleId)!.fittings;
  const taken = had.find(({ id }) => !after.some((fitting) => fitting.id === id));
  const fitted = after.find(({ id }) => !had.some((fitting) => fitting.id === id));
  const standing = VehicleOccupancy.of(registry, vehicles, blockSize);
  // The last part out ends the build, which then fills nothing.
  const { only, left } = after.length === 0 ? {} : leftBehind(world, job, kept);
  const terrainSolid: SolidAt = (x, y, z) =>
    world.solid(x, y, z) || standing.isSolidExcept(vehicleId, x, y, z) || left?.isSolid(x, y, z) === true;
  // A car that moves is cleared of all on and under it; one that stays, only of what lies where its new wheel goes.
  const wheelPlace =
    only && rolls(registry, fitted?.item.type)
      ? inBoxes(cellBoxes(registry, only, blockSize, { vehicleId, fittingId: fitted!.id }))
      : undefined;
  const inWayAt = carried && left ? keepClear : wheelPlace;
  const boxes = taken ? cellBoxes(registry, vehicles, blockSize, { vehicleId, fittingId: taken.id }) : [];
  for (const { pos, size } of boxes) {
    readBox?.(pos, size);
  }
  const inWay = inWayAt ? pilesWhere(inventory, inWayAt) : [];
  const spareInWay = inWay.some(({ items }) => items.some(({ item }) => item.uid === fitted?.item.uid));
  // A cargo space, a whole load in one piece, comes off clear of the finished vehicle, never on or under it.
  const clear =
    left && taken && registry.items.get(taken.item.type)?.vehicle?.cargoSpace
      ? columnsOf(left.cellsOf(vehicleId), keepClear)
      : keepClear;
  const plan = planVehicleRemovalPiles(
    {
      inventory,
      terrainSolid,
      minY: world.floorY,
      feet: world.feet,
      reachable: world.reachable,
      keepClear: clear,
    },
    boxes,
    { part: taken?.item, inWay, gone: fitted?.item },
  );
  if (plan === 'noGround') {
    return { plan: coreMessage(registry, 'noLanding'), spareInWay };
  }
  return { plan: plan ?? coreMessage(registry, 'noGroundRoom'), spareInWay };
};
