import { buildRegistry, type Registry } from '@skelly/engine/content';
import type { VehicleInstance } from '@skelly/engine/vehicles';
import { ColliderDesc, Cylinder, JointData, Ray, RigidBodyDesc, World } from '../src/core/rapier.ts';
import {
  type CarModel,
  carModelOf,
  type ParkedPlacement,
  parkedPlacementOf,
} from '../src/debug/driveSpike/carModel.ts';
import type { DriveInput } from '../src/debug/driveSpike/driveInput.ts';
import type { BlockWindow, TerrainSource } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { driveSpikeSources } from './baseContentFiles.ts';
import { createRuntime, registry, scale } from './snapshotTestSupport.ts';

// biome-ignore-start lint/style/useNamingConvention: the seam's bindings are handed to the spike world under their own names.
export const api = { World, RigidBodyDesc, ColliderDesc, Ray, JointData, Cylinder };
// biome-ignore-end lint/style/useNamingConvention: see above.

export const GROUND_BLOCK = 10;

export type Ground = (x: number, z: number) => number;

/** Terrain whose solid blocks reach `ground(x, z)` in each column, from the bottom of the world up. */
export const sourceOf = (ground: Ground): TerrainSource & { fire: (changed: BlockWindow) => void } => {
  const watchers = new Set<(changed: BlockWindow) => void>();
  return {
    blockSize: scale.blockSize,
    minBlockY: 0,
    solid: (x, y, z) => y <= ground(x, z),
    watch: (changed) => {
      watchers.add(changed);
      return () => watchers.delete(changed);
    },
    fire: (changed) => {
      for (const watcher of watchers) {
        watcher(changed);
      }
    },
  };
};

export const FLAT: Ground = () => GROUND_BLOCK;
/** Rises along x and, at a different pitch, along z, so a transposed axis or a half-block offset moves the heights. */
export const TERRACED: Ground = (x, z) => GROUND_BLOCK + Math.floor(x / 8) + Math.floor(z / 10);

/** A throttle and brake that bring a car to `target` and hold it there; never let go, which a model may take as parking. */
export const cruise = (speed: number, target: number): Pick<DriveInput, 'throttle' | 'brake'> => {
  const tooFast = speed > target + 1;
  return { throttle: tooFast ? 0 : Math.min(1, Math.max(0.01, target - speed + 0.4)), brake: tooFast ? 0.3 : 0 };
};

export interface ParkedCar {
  readonly blueprint: string;
  readonly vehicle: VehicleInstance;
  readonly model: CarModel;
  readonly placement: ParkedPlacement;
}

/** The content the drive spike's start mod loads: the base stack and the pack's own cars. */
export const driveSpikeRegistry = (): Registry => {
  const { registry: built, issues } = buildRegistry(driveSpikeSources());
  if (issues.length > 0) {
    throw new Error(`Drive spike content has issues: ${JSON.stringify(issues)}`);
  }
  return built;
};

/** Every parked build of `content`, read as a car; `filter` picks by property. */
export const parkedCars = (content: Registry = registry): ParkedCar[] => {
  const { inventory } = createRuntime(undefined, false, undefined, { registry: content });
  return [...content.vehicleBlueprints.keys()].map((blueprint) => {
    const id = inventory.registerVehicle({
      placementKey: `spike.${blueprint}`,
      blueprint,
      origin: [0, GROUND_BLOCK + 1, 0],
      facing: 'n',
    });
    const vehicle = inventory.vehicles.get(id)!;
    return {
      blueprint,
      vehicle,
      model: carModelOf(content, vehicle),
      placement: parkedPlacementOf(vehicle, scale.blockSize),
    };
  });
};

/** How far apart along the car two wheels' axle points may lie and still count as one axle. */
const SAME_AXLE_METRES = 0.05;

/** The car's wheels grouped into axles by where they sit along it, front axle first, each as indices into its wheels. */
export const axlesOf = ({ wheels }: CarModel): number[][] => {
  const axles: { z: number; wheels: number[] }[] = [];
  wheels.forEach(({ axle: [, , z] }, index) => {
    const axle = axles.find((each) => Math.abs(each.z - z) <= SAME_AXLE_METRES);
    if (axle) {
      axle.wheels.push(index);
    } else {
      axles.push({ z, wheels: [index] });
    }
  });
  return axles.sort((a, b) => b.z - a.z).map((axle) => axle.wheels);
};

/** Parked builds that have wheels, read from the shipped content by that property rather than by id. */
export const wheeledCars = (count: number): ParkedCar[] =>
  parkedCars()
    .filter(({ model }) => model.wheels.length >= 3)
    .slice(0, count);
