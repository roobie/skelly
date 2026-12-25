import { BlockEntities } from '../core/blockEntities.ts';
import { worldOpaque, worldSolid } from '../core/collision.ts';
import type { Registry } from '../core/content.ts';
import type { Vec3 } from '../core/coords.ts';
import { Inventory } from '../core/inventory.ts';
import type { SolidAt } from '../core/raycast.ts';
import type { LayoutVehicle } from '../core/schema.ts';
import type { SkyBounds } from '../core/skylight.ts';
import type { TerrainRead } from '../core/terrainRead.ts';
import { blockingBoxes, projectVehicleParts } from '../core/vehicleProjection.ts';

export type { LayoutVehicle } from '../core/schema.ts';

export const layoutVehiclePlacements = (vehicles: readonly LayoutVehicle[], blockSize: number) =>
  vehicles.map(({ position, ...vehicle }) => ({
    ...vehicle,
    origin: position.map((value) => value / blockSize) as Vec3,
  }));

export const registerLayoutVehicles = (
  inventory: Inventory,
  vehicles: readonly LayoutVehicle[],
  blockSize: number,
): void => {
  for (const { wear, liquids, charge, open, removed, ...placement } of layoutVehiclePlacements(vehicles, blockSize)) {
    // A build whose last part left has ended, so its placement stays empty rather than being built anew.
    if (!inventory.vehicles.hasEnded(placement.placementKey)) {
      inventory.registerVehicle(placement, removed, {
        ...(wear && { wear }),
        ...(liquids && { liquids }),
        ...(charge && { charge }),
        ...(open && { open }),
      });
    }
  }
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
