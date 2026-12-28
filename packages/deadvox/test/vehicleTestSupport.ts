import { buildRegistry, type Registry } from '@skelly/engine/content';
import { worldGravity } from '@skelly/engine/sim';
import {
  type CarModel,
  carModelOf,
  type DriveInput,
  type DriveRange,
  drivesAWheel,
  IDLE_INPUT,
  type ParkedPlacement,
  parkedPlacementOf,
  type VehicleInstance,
} from '@skelly/engine/vehicles';
import { MESH_REACH } from '@skelly/engine/world';
import { ColliderDesc, Cylinder, Ray, RigidBodyDesc, ShapeType, TriMeshFlags, World } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { type TerrainSpec, windowRange, windowTiles } from '../src/vehicleMotion/terrainColliders.ts';
import {
  type BlockWindow,
  patchOf,
  pieceColliders,
  type TerrainPatch,
  type TerrainSource,
  voxelColliderDesc,
} from '../src/vehicleMotion/terrainSurfaces.ts';
import { vehicleTrackSources } from './baseContentFiles.ts';
import { createRuntime, registry, scale } from './snapshotTestSupport.ts';
import type { VehicleBench } from './vehicleBench.ts';

// biome-ignore-start lint/style/useNamingConvention: the seam's bindings are handed to the physics under their own names.
export const api = { World, RigidBodyDesc, ColliderDesc, ShapeType, TriMeshFlags, Ray, Cylinder };
// biome-ignore-end lint/style/useNamingConvention: see above.

export const GROUND_BLOCK = 10;

export type Ground = (x: number, z: number) => number;

/** The fixture's ground block, by runtime id, which raises slopes as long as any block may. */
export const SOIL = 1;
/** The fixture's block with a hard edge, whose one-block rises stay square steps. */
export const HARD = 2;
/** The fixture's block types: open air, the soil and the hard block. */
export const FIXTURE_BLOCKS = [{ solid: false }, { solid: true, rampLength: MESH_REACH }, { solid: true }] as const;

/** Terrain of `block` reaching `ground(x, z)` in each column, from the bottom of the world up. */
export const sourceOf = (ground: Ground, block = SOIL): TerrainSource & { fire: (changed: BlockWindow) => void } => {
  const watchers = new Set<(changed: BlockWindow) => void>();
  return {
    blockSize: scale.blockSize,
    minBlockY: 0,
    blocks: FIXTURE_BLOCKS,
    blockAt: (x, y, z) => (y <= ground(x, z) ? block : 0),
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

/** Every piece of the window around `centre`, built afresh. */
export const windowPatches = (source: TerrainSource, { centre, reach }: TerrainSpec): TerrainPatch[] =>
  windowTiles(source, windowRange(source, centre, reach)).map((box) => patchOf(source, box));

/** The colliders `patches` make together, as the game builds them: their voxel cells in one collider, and each piece's own. */
export const colliderDescsOf = (patches: readonly TerrainPatch[]): InstanceType<typeof ColliderDesc>[] => {
  const cells = patches.flatMap((patch) => [...patch.cells]);
  const voxels = cells.length === 0 ? [] : [voxelColliderDesc(api, Int32Array.from(cells), scale.blockSize)];
  return [...voxels, ...patches.flatMap((patch) => pieceColliders(api, patch))];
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

/** The content the vehicle track's start mod loads: the base stack and the pack's own cars. */
export const vehicleTrackRegistry = (): Registry => {
  const { registry: built, issues } = buildRegistry(vehicleTrackSources());
  if (issues.length > 0) {
    throw new Error(`Vehicle track content has issues: ${JSON.stringify(issues)}`);
  }
  return built;
};

let shared: Registry | undefined;

/** `vehicleTrackRegistry`, built once, for callers that only read it: building it validates the whole pack stack. */
export const sharedRegistry = (): Registry => {
  shared ??= vehicleTrackRegistry();
  return shared;
};

/** The gravity content states, as the bench's world takes it. */
export const GRAVITY = worldGravity(sharedRegistry());

/** Every parked build of `content`, read as a car; `filter` picks by property. */
export const parkedCars = (content: Registry = registry): ParkedCar[] => {
  const { inventory } = createRuntime(undefined, false, undefined, { registry: content });
  return [...content.vehicleBlueprints.keys()].map((blueprint) => {
    const id = inventory.registerVehicle({
      placementKey: `parked.${blueprint}`,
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

/** Whether the build's drive turns a wheel. */
export const drivesWheels = ({ wheels }: CarModel): boolean => drivesAWheel(wheels.map(({ leg }) => leg));

/** The ranges a build drives in: the high one, and the low one where a part of it has one. */
export const rangesOf = ({ model }: Pick<ParkedCar, 'model'>): readonly DriveRange[] =>
  model.drive?.lowRange === undefined ? ['high'] : ['high', 'low'];

const LOW_RANGE_SETTLE_SECONDS = 1;

/**
 * Brings the car just set down to rest on the brake and asks for its low range. A drive takes it only near a
 * standstill, and a wheel still in the air spins up as the wheels of a car at speed do.
 */
export const settleInLow = (bench: Pick<VehicleBench, 'driveInput' | 'step'>): void => {
  const braked = { ...IDLE_INPUT, brake: 1 };
  bench.driveInput = braked;
  for (let tick = 0; tick < LOW_RANGE_SETTLE_SECONDS / STEP_SECONDS; tick++) {
    bench.step();
  }
  bench.driveInput = { ...braked, changeRange: true };
  bench.step();
  bench.driveInput = braked;
};

/** Parked builds whose driver shifts the gearbox, read from the shipped content by that property rather than by id. */
export const handShiftedCars = (): ParkedCar[] =>
  parkedCars().filter(({ model }) => model.drive?.gearbox?.shift === 'manual');

/** Parked builds that have wheels, read from the shipped content by that property rather than by id. */
export const wheeledCars = (count: number): ParkedCar[] =>
  parkedCars()
    .filter(({ model }) => model.wheels.length >= 3)
    .slice(0, count);
