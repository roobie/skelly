import type { Registry } from '@skelly/engine/content';
import { simPerMinute } from '@skelly/engine/sim';
import {
  BLOCK_FOOTSTEP_FAMILY,
  type EngineSoundState,
  type VehicleSoundState,
  type VehicleVoices,
  voicesOfParts,
  type WheelSoundState,
} from '@skelly/engine/sound';
import type { DriveInput } from '@skelly/engine/vehicles';
import { type DriveReading, placedFittings, type VehicleInstance } from '@skelly/engine/vehicles';
import { Vector3 } from 'three';
import type { CarModel } from './carModel.ts';
import type { WheelPose } from './driveInput.ts';
import { placementOf } from './poseTrail.ts';
import type { CarPose } from './spikeWorld.ts';
import type { TerrainSource } from './terrainSurfaces.ts';

/** What a wheel's ground reads of a block: whether it bears the wheel, and the footstep event that names its sound. */
type GroundBlock = Pick<Registry['blocks'][number], 'solid' | 'footsteps'>;

/** The voices of the parts `vehicle` is built from, with the wheels indexed like `car.wheels`. */
export const voicesOfCar = (
  registry: Registry,
  vehicle: VehicleInstance,
  car: Pick<CarModel, 'wheels'>,
): VehicleVoices => {
  const partOf = new Map(placedFittings(registry, vehicle).map(({ id, part }) => [id, part]));
  return voicesOfParts(
    registry,
    [...partOf.values()],
    car.wheels.map(({ fittingId }) => (fittingId === undefined ? undefined : partOf.get(fittingId))),
  );
};

/**
 * The engine's state from the driveline's own engine speed, which is in revolutions per sim minute where a voice's
 * range is a rate per sim second; a car without a powertrain has none, so it stands still. A stalled engine does not
 * run, so it has no state to sound, whatever the throttle.
 */
const engineOf = (
  reading: DriveReading | undefined,
  { throttle }: Pick<DriveInput, 'throttle'>,
): EngineSoundState | undefined =>
  reading?.stalled ? undefined : { revolutionRate: simPerMinute(reading?.revs ?? 0), load: throttle };

/** What a wheel is heard slipping by when its contact model states no slip (`WheelPose`, `slip`): a tyre that grips. */
const NO_SLIP = 0;

/** How far the ground is searched under a wheel, so a wheel in a dip still finds its footing. */
const GROUND_PROBE_BLOCKS = 3;

/** The footstep event of the first solid block at or below `point`, which names how the ground under a wheel sounds. */
const groundUnder = (
  source: Pick<TerrainSource, 'blockAt' | 'blockSize'>,
  blocks: readonly GroundBlock[],
  point: Vector3,
): string | undefined => {
  const { blockSize } = source;
  const [x, z] = [Math.floor(point.x / blockSize), Math.floor(point.z / blockSize)];
  const top = Math.floor(point.y / blockSize);
  for (let y = top; y > top - GROUND_PROBE_BLOCKS; y--) {
    const block = blocks[source.blockAt(x, y, z)];
    if (block?.solid) {
      return block.footsteps?.[BLOCK_FOOTSTEP_FAMILY];
    }
  }
  return undefined;
};

/** What the spike measures of the car and its ground this frame. */
export interface SpikeSoundInputs {
  readonly car: Pick<CarModel, 'wheels'>;
  readonly pose: CarPose;
  readonly drive: DriveReading | undefined;
  readonly wheelPoses: readonly WheelPose[];
  readonly input: DriveInput;
  readonly source: Pick<TerrainSource, 'blockAt' | 'blockSize'>;
  readonly blocks: readonly GroundBlock[];
}

/** The plain sound state of the car as the drive spike has it: the contact model's contact and slip, the ground and the driveline's engine speed. */
export const spikeSoundState = ({
  car,
  pose,
  drive,
  wheelPoses,
  input,
  source,
  blocks,
}: SpikeSoundInputs): VehicleSoundState => {
  const { position, rotation } = placementOf(pose);
  const wheels = car.wheels.map(({ axle }, index): WheelSoundState => {
    const contact = wheelPoses[index]?.inContact ?? false;
    const at = new Vector3(...axle).applyQuaternion(rotation).add(position);
    return {
      contact,
      rollSpeed: pose.speed,
      slip: wheelPoses[index]?.slip ?? NO_SLIP,
      ground: contact ? groundUnder(source, blocks, at) : undefined,
    };
  });
  return { engine: engineOf(drive, input), wheels };
};
