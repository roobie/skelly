import type { Registry } from '@skelly/engine/content';
import { simRate } from '@skelly/engine/sim';
import {
  BLOCK_FOOTSTEP_FAMILY,
  type EngineSoundState,
  type VehicleSoundState,
  type VehicleVoices,
  voicesOfParts,
  type WheelSoundState,
} from '@skelly/engine/sound';
import { placedFittings, type VehicleInstance } from '@skelly/engine/vehicles';
import { MathUtils, Vector3 } from 'three';
import type { CarModel } from './carModel.ts';
import type { DriveInput, WheelPose } from './driveInput.ts';
import { forwardOf, placementOf } from './poseTrail.ts';
import type { CarPose } from './spikeWorld.ts';
import type { TerrainSource } from './terrainSurfaces.ts';

const { clamp } = MathUtils;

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
 * Stand-in for the driveline's engine speed (#2255). Five gears of fixed top speeds, tall enough that an engine cruises
 * low in its range and shifts early: each gear runs from the low share to the high share of the voice's own range,
 * the throttle pushes the revs up a little, and the engine revs with the throttle while the car stands.
 */
const STAND_IN_GEAR_TOP_SPEEDS = [6, 12, 19, 28, 40] as const;
const STAND_IN_SHARE_LOW = 0.2;
const STAND_IN_SHARE_HIGH = 0.5;
const STAND_IN_THROTTLE_PUSH = 0.1;
const STAND_IN_NEUTRAL_REV = 0.4;

const standInSpeedShare = (speed: number): number => {
  const found = STAND_IN_GEAR_TOP_SPEEDS.findIndex((limit) => speed <= limit);
  const gear = found < 0 ? STAND_IN_GEAR_TOP_SPEEDS.length - 1 : found;
  const top = STAND_IN_GEAR_TOP_SPEEDS[gear]!;
  const bottom = gear > 0 ? STAND_IN_GEAR_TOP_SPEEDS[gear - 1]! : 0;
  const run = clamp((speed - bottom) / (top - bottom), 0, 1);
  const low = gear > 0 ? STAND_IN_SHARE_LOW : 0;
  return low + (STAND_IN_SHARE_HIGH - low) * run;
};

/** The engine's state from the car's speed and the throttle, within `voice`'s own speed range. */
const standInEngine = (
  voice: VehicleVoices['engine'],
  speed: number,
  { throttle }: Pick<DriveInput, 'throttle'>,
): EngineSoundState => {
  const share = Math.max(standInSpeedShare(speed) + throttle * STAND_IN_THROTTLE_PUSH, throttle * STAND_IN_NEUTRAL_REV);
  const idle = voice?.idleSimRpm ?? 0;
  return { revolutionRate: simRate(idle + share * ((voice?.redlineSimRpm ?? 0) - idle)), load: throttle };
};

/**
 * Stand-in for the tyre model's slip at each contact (#2255): how far the car points off the way it travels, plus a
 * locked wheel under the brake or the handbrake.
 */
const SIDESLIP_TO_SLIP = 4;
const BRAKE_LOCK_SLIP = 0.6;

const standInSlip = (
  sideslip: number,
  { brake, handbrake }: Pick<DriveInput, 'brake' | 'handbrake'>,
  steered: boolean,
): number => {
  const locked = handbrake && !steered ? 1 : brake * BRAKE_LOCK_SLIP;
  return clamp(Math.max(sideslip * SIDESLIP_TO_SLIP, locked), 0, 1);
};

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
  readonly voices: VehicleVoices;
  readonly pose: CarPose;
  readonly wheelPoses: readonly WheelPose[];
  readonly input: DriveInput;
  readonly source: Pick<TerrainSource, 'blockAt' | 'blockSize'>;
  readonly blocks: readonly GroundBlock[];
}

/** The plain sound state of the car as the drive spike has it: measured contact and ground, stand-in engine speed and slip. */
export const spikeSoundState = ({
  car,
  voices,
  pose,
  wheelPoses,
  input,
  source,
  blocks,
}: SpikeSoundInputs): VehicleSoundState => {
  const { position, rotation } = placementOf(pose);
  const nose = forwardOf(rotation);
  // The sine of the angle between where the car points and where it goes, which is the share of its speed it moves sideways.
  const sideslip = pose.speed > 0 ? Math.abs(nose.x * Math.cos(pose.heading) - nose.z * Math.sin(pose.heading)) : 0;
  const wheels = car.wheels.map(({ axle, steered }, index): WheelSoundState => {
    const contact = wheelPoses[index]?.inContact ?? false;
    const at = new Vector3(...axle).applyQuaternion(rotation).add(position);
    return {
      contact,
      rollSpeed: pose.speed,
      slip: standInSlip(sideslip, input, steered),
      ground: contact ? groundUnder(source, blocks, at) : undefined,
    };
  });
  return { engine: standInEngine(voices.engine, pose.speed, input), wheels };
};
