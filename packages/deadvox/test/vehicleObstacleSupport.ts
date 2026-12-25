/** A moving car among furniture, doors and parked builds of one world, as the session holds them. */
import type { Registry } from '@skelly/engine/content';
import type { Facing } from '@skelly/engine/internal/core/templates.ts';
import { type BodyPose, carModelOf, carriedPose, parkedPlacementOf, VehicleObstacles } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { createRuntime, scale } from './snapshotTestSupport.ts';
import { type Driven, driveCar, flat, poseOfPlacement } from './vehicleRapierSupport.ts';
import { GROUND_BLOCK, type ParkedCar } from './vehicleTestSupport.ts';

/** The block row standing on the ground. */
export const FLOOR = GROUND_BLOCK + 1;

export const obstacleScene = (registry: Registry, blueprint = 'saloon') => {
  const { inventory } = createRuntime(undefined, false, undefined, { registry });
  const park = (of: string, origin: Vec3): number =>
    inventory.registerVehicle({ placementKey: `obstacle.${of}.${origin.join()}`, blueprint: of, origin, facing: 'n' });
  let left = 0;
  const carOf = (id: number): ParkedCar => {
    const vehicle = inventory.vehicles.get(id)!;
    return {
      blueprint: vehicle.blueprint!,
      vehicle,
      model: carModelOf(registry, vehicle),
      placement: parkedPlacementOf(vehicle, scale.blockSize),
    };
  };
  // The moving build is the port's build 1.
  const car = carOf(park(blueprint, [0, FLOOR, 0]));
  const obstacles = new VehicleObstacles({
    registry,
    entities: inventory.entities,
    vehicles: inventory.vehicles,
    blockSize: scale.blockSize,
  });
  const everywhere = { min: [-50, -10, -50] as Vec3, max: [60, 20, 60] as Vec3 };
  return {
    inventory,
    /** The shapes of everything that would be in the way. */
    standing: () => obstacles.near({ pieces: everywhere, builds: everywhere }, 1).obstacles,
    entities: inventory.entities,
    car,
    obstacles,
    /** A piece of furniture standing with its lowest corner at `pos`. */
    add: (type: string, pos: Vec3, facing: Facing = 'n') => {
      const [w, h, d] = registry.furniture.get(type)!.size;
      const size: Vec3 = facing === 'n' || facing === 's' ? [w, h, d] : [d, h, w];
      const entity = inventory.entities.add({ type, pos, size, facing });
      if (!entity) {
        throw new Error(`No room for ${type} at ${pos.join()}`);
      }
      return entity;
    },
    /** A second build left at rest at `pose`, standing or, when `passable`, not yet. */
    leave: (of: string, pose: BodyPose, { passable = false } = {}): number => {
      left += 1;
      const id = park(of, [0, FLOOR, 40 * left]);
      const carried = carriedPose(parkedPlacementOf(inventory.vehicles.get(id)!, scale.blockSize), pose);
      inventory.vehicles.carry(id, { pose: carried, moving: false });
      if (!passable) {
        // Standing is what `vehicle-standing` does once nobody is in its cells.
        inventory.vehicles.settle((waiting) => waiting === id);
      }
      return id;
    },
    /** The scene's car on the port over flat ground, at `pose`. */
    drive: (pose: BodyPose = poseOfPlacement(car.placement), source = flat()): Driven =>
      driveCar(car, source, { registry, pose, obstacles }),
  };
};
