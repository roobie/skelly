import { BlockEntities } from '../core/blockEntities.ts';
import { worldOpaque, worldSolid } from '../core/collision.ts';
import type { Registry } from '../core/content.ts';
import type { Vec3 } from '../core/coords.ts';
import { Inventory } from '../core/inventory.ts';
import type { SolidAt } from '../core/raycast.ts';
import type { LayoutVehicle } from '../core/schema.ts';
import type { SkyBounds } from '../core/skylight.ts';
import type { TerrainRead } from '../core/terrainRead.ts';
import { VehicleOccupancy } from '../core/vehicleOccupancy.ts';
import { VehicleParts } from '../core/vehicleParts.ts';
import { blockingBoxes, cellsOfBox, projectVehicleParts, vehiclePartSwing } from '../core/vehicleProjection.ts';
import { restedOrigin } from '../core/vehicleSettling.ts';

export type { LayoutVehicle } from '../core/schema.ts';

export const layoutVehiclePlacements = (vehicles: readonly LayoutVehicle[], blockSize: number) =>
  vehicles.map(({ position, ...vehicle }) => ({
    ...vehicle,
    origin: position.map((value) => value / blockSize) as Vec3,
  }));

/** A build a state placed, and the cell layer its floor is in as it was parked. */
interface Placed {
  readonly vehicleId: number;
  readonly floor: number;
  readonly byHand: readonly string[];
}

/**
 * Whether anything is near enough the open part to be in its swing. A part turns or slides no further from where it
 * stands open than its own size, and looking at the swing itself costs a loading frame too much to do for every part of
 * a site full of wrecks.
 */
const crowded = (
  inventory: Inventory,
  { vehicleId, floor }: Placed,
  fittingId: string,
  { blockSize, walls }: { blockSize: number; walls: SolidAt },
): boolean => {
  const parts = VehicleParts.of(inventory.registry, inventory.vehicles, blockSize);
  const boxes = blockingBoxes(parts.partsOf(vehicleId).find((part) => part.fittingId === fittingId)!);
  const axes = [0, 1, 2] as const;
  const min = axes.map((axis) => Math.min(...boxes.map((box) => box.min[axis]))) as Vec3;
  const max = axes.map((axis) => Math.max(...boxes.map((box) => box.max[axis]))) as Vec3;
  const reach = Math.hypot(...axes.map((axis) => max[axis] - min[axis]));
  const around = {
    min: min.map((value) => value - reach) as Vec3,
    max: max.map((value) => value + reach) as Vec3,
  };
  for (const cell of cellsOfBox(around, blockSize)) {
    if (cell[1] >= floor && walls(...cell)) {
      return true;
    }
  }
  return parts.near(around.min, around.max).some((other) => other !== vehicleId);
};

/**
 * Shuts each part a state stood open whose swing has no room: a wall, a fixture or another vehicle is in it. What is
 * under the floor the build was parked on is its own footing, which a car on its belly reaches.
 */
const shutWhereNoRoom = (inventory: Inventory, placed: readonly Placed[], blockSize: number, walls: SolidAt): void => {
  const { registry, vehicles } = inventory;
  const blocked = (build: Placed, fittingId: string): boolean =>
    crowded(inventory, build, fittingId, { blockSize, walls }) &&
    vehiclePartSwing(registry, vehicles, blockSize, { vehicleId: build.vehicleId, fittingId }).some(
      (cell) =>
        cell[1] >= build.floor &&
        (walls(...cell) || VehicleOccupancy.of(registry, vehicles, blockSize).isSolidExcept(build.vehicleId, ...cell)),
    );
  for (const build of placed) {
    const { vehicleId, byHand } = build;
    const shut = vehicles
      .get(vehicleId)!
      .fittings.filter(({ id, open }) => open && !byHand.includes(id) && blocked(build, id))
      .map(({ id }) => id);
    if (shut.length > 0) {
      vehicles.keepShut(registry, vehicleId, shut);
    }
  }
};

/** Builds each parked vehicle not yet built. `walls` is what of the site a part standing open must not swing into. */
export const registerLayoutVehicles = (
  inventory: Inventory,
  vehicles: readonly LayoutVehicle[],
  blockSize: number,
  walls: SolidAt = () => false,
): void => {
  const drawn: Placed[] = [];
  for (const vehicle of layoutVehiclePlacements(vehicles, blockSize)) {
    const { wear, liquids, open, removed, state, ...placement } = vehicle;
    const { placementKey } = placement;
    // A build whose last part left has ended, so its placement stays empty rather than being built anew.
    if (inventory.vehicles.hasEnded(placementKey)) {
      continue;
    }
    const stands = inventory.vehicles.idForPlacementKey(placementKey) !== undefined;
    const vehicleId = inventory.registerVehicle(
      placement,
      removed,
      { ...(state && { state }), ...(wear && { wear }), ...(liquids && { liquids }), ...(open && { open }) },
      (build) => restedOrigin(inventory.registry, build, blockSize),
    );
    if (state && !stands) {
      drawn.push({ vehicleId, floor: Math.floor(placement.origin[1]), byHand: open ?? [] });
    }
  }
  shutWhereNoRoom(inventory, drawn, blockSize, walls);
};

/**
 * Each parked vehicle's whole envelope in blocks, as a sky field box, so it shades wherever the layout parks it. A
 * vehicle with no parts blocks nothing and gets no box. The world seed builds each vehicle as the session will.
 */
export const layoutVehicleSkyBoxes = (
  registry: Registry,
  vehicles: readonly LayoutVehicle[],
  blockSize: number,
  seed: number,
): SkyBounds[] => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, seed));
  registerLayoutVehicles(inventory, vehicles, blockSize);
  return [...inventory.vehicles.records].flatMap(([vehicleId, vehicle]) => {
    const boxes = projectVehicleParts(registry, vehicleId, vehicle, blockSize).flatMap(blockingBoxes);
    if (boxes.length === 0) {
      return [];
    }
    const axes = [0, 1, 2] as const;
    return {
      min: axes.map((axis) => Math.floor(Math.min(...boxes.map((box) => box.min[axis])) / blockSize)) as Vec3,
      max: axes.map((axis) => Math.ceil(Math.max(...boxes.map((box) => box.max[axis])) / blockSize)) as Vec3,
    };
  });
};

/**
 * Solid and sight queries that count the site's parked vehicles, for callers that run without a session
 * (benchmarks): a session derives the same rule from its own inventory, so both agree on where a vehicle stands.
 */
export const layoutVehicleQueries = ({
  world,
  registry,
  entities,
  vehicles,
  blockSize,
}: {
  world: TerrainRead;
  registry: Registry;
  entities: BlockEntities;
  vehicles: readonly LayoutVehicle[];
  blockSize: number;
}): { isSolid: SolidAt; isOpaque: SolidAt } => {
  const inventory = new Inventory(registry, undefined, entities);
  registerLayoutVehicles(inventory, vehicles, blockSize);
  const parked = { vehicles: inventory.vehicles, blockSize };
  return {
    isSolid: worldSolid(world, registry, entities, parked),
    isOpaque: worldOpaque(world, registry, entities, parked),
  };
};
